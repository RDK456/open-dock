//! Claude Code on the phone. Claude Code's HTTP hooks post its sessions' events to POST /claude-hook on the
//! connection server (this PC only, with a key of their own kept apart from the pairing key, since Claude's
//! settings file may be shared). The phone's Claude widget shows each session and answers permission prompts:
//! the hook waits for the phone while Claude Code shows its own prompt too, and whichever answers first wins.
//! Opt-in extras (Prefs): answer Claude's questions, reply when a turn ends (the Stop hook's "block" decision becomes
//! Claude's next instruction), and read a session's recent conversation on the phone.
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{oneshot, watch};

use super::AppState;

/// Claude Code's hook gives up after 600 s; the phone gets a little less so the reply still lands.
const WAIT_FOR_PHONE: Duration = Duration::from_secs(590);
const HOOK_PATH: &str = "/claude-hook";
const EVENTS: &[&str] = &["SessionStart", "UserPromptSubmit", "PermissionRequest", "PostToolUse", "Stop", "SessionEnd"];
/// Hooks that may wait for the phone get Claude Code's longest time; the rest only report.
const WAITING_EVENTS: &[&str] = &["PermissionRequest", "Stop"];
const MAX_DETAIL: usize = 3000;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub label: String,
    pub description: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub id: String,
    /// The tool's own name, and a title saying what it wants ("Run a command").
    pub tool: String,
    pub title: String,
    /// What it touches: the command, the file and the text it writes, the address; for a question, its text.
    pub detail: String,
    /// The description Claude gave the step, if any.
    pub note: Option<String>,
    /// "permission" (Allow / Deny), "question" (pick a choice) or "reply" (Claude finished; type what's next).
    pub kind: &'static str,
    pub choices: Vec<Choice>,
    /// A field for typed text: always on a reply, on a question only with Typed answers on.
    pub typed: bool,
    /// Anything but a known read-only tool: the phone asks for a firmer press.
    pub high_risk: bool,
    /// When the PC stops waiting (ms since 1970).
    pub expires_at: u64,
}

/// The phone's answer: Allow / Deny for a permission, the text (a choice's label or what was typed) for a question or
/// a reply, or Done to let it go without one.
#[derive(Clone, Debug, PartialEq)]
pub enum Answer {
    Allow,
    Deny,
    Text(String),
    Done,
}

/// The phone extras, each off until turned on in the PC app, since each shares chat text or lets the phone steer Claude.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    /// The phone may open a session's recent messages and steps, read from its transcript on this PC.
    pub share_conversation: bool,
    /// Each session's title, which Claude Code often draws from your first prompt.
    pub share_titles: bool,
    /// A turn's end puts a reply card on the phone; a typed reply is Claude's next instruction.
    pub reply_on_stop: bool,
    /// A single-choice AskUserQuestion is answered on the phone.
    pub answer_questions: bool,
    /// With answer_questions, a field for a typed answer too.
    pub typed_answers: bool,
    /// Only use the phone when this PC has had no input for a minute.
    pub only_when_away: bool,
    /// How long the phone has to answer, in seconds (Claude Code asks on the PC meanwhile); 0 = the default.
    pub timeout_sec: u64,
}

impl Prefs {
    fn wait(&self) -> Duration {
        if self.timeout_sec == 0 { WAIT_FOR_PHONE } else { Duration::from_secs(self.timeout_sec.clamp(10, WAIT_FOR_PHONE.as_secs())) }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    /// Which agent: "claude", or the one whose hook or queue opened this row ("codex", "cursor", "pi", "opencode").
    pub tool: &'static str,
    pub project: String,
    /// "working", "waiting" (a permission prompt is open) or "done" (Claude finished its turn).
    pub status: &'static str,
    pub ask: Option<Ask>,
    pub updated: u64,
    /// When the session started, its current turn started and its status last changed (seconds).
    pub started_at: u64,
    pub turn_started_at: Option<u64>,
    pub since: u64,
    #[serde(flatten)]
    pub stats: Stats,
}

/// What a session's transcript says: its model and tokens. Counted on this PC; the phone gets numbers only.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub model: Option<String>,
    pub total_tokens: Option<u64>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cached_input_tokens: Option<u64>,
    /// Tokens in the context at the last reply, and the context window they fill.
    pub last_input_tokens: Option<u64>,
    pub context_window: Option<u64>,
    pub last_tool: Option<String>,
    /// The chat's title (the one you gave it, or Claude Code's summary); sent only with Share titles on.
    pub title: Option<String>,
}

struct Pending {
    session_id: String,
    /// The tool and detail of a permission or question, so its PostToolUse can withdraw it; empty for a reply.
    tool: String,
    detail: String,
    sender: oneshot::Sender<Answer>,
}

struct Hub {
    sessions: watch::Sender<Vec<Session>>,
    pending: Mutex<HashMap<String, Pending>>,
    /// Each session's transcript, for the conversation view.
    transcripts: Mutex<HashMap<String, PathBuf>>,
}

fn hub() -> &'static Hub {
    static HUB: OnceLock<Hub> = OnceLock::new();
    HUB.get_or_init(|| Hub { sessions: watch::channel(Vec::new()).0, pending: Mutex::new(HashMap::new()), transcripts: Mutex::new(HashMap::new()) })
}

/// Phones follow this to redraw their Claude widgets.
pub fn subscribe() -> watch::Receiver<Vec<Session>> {
    hub().sessions.subscribe()
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or_default()
}

/// Rows opened by another agent carry its name before a colon; Claude Code's own ids are UUIDs.
fn tool_of(id: &str) -> &'static str {
    match id.split_once(':').map(|(tool, _)| tool) {
        Some("codex") => "codex",
        Some("cursor") => "cursor",
        Some("pi") => "pi",
        Some("gentle-shell") => "gentle-shell",
        Some("opencode") => "opencode",
        _ => "claude",
    }
}

/// Changes one session (`None` when it isn't listed; leave `None` to drop it). Finished sessions older than an
/// hour drop off, and at most 8 are kept, newest first.
fn update(id: &str, change: impl FnOnce(&mut Option<Session>)) {
    hub().sessions.send_modify(|sessions| {
        let mut slot = sessions.iter().position(|session| session.id == id).map(|index| sessions.remove(index));
        change(&mut slot);
        sessions.extend(slot);
        let cutoff = now().saturating_sub(3600);
        sessions.retain(|session| session.status != "done" || session.updated >= cutoff);
        sessions.sort_by(|a, b| b.updated.cmp(&a.updated));
        sessions.truncate(8);
    });
}

/// Sets a session's status, adding it if new; `None` as the status removes it.
fn set(id: &str, project: &str, status: Option<&'static str>, ask: Option<Ask>) {
    update(id, |slot| match status {
        None => *slot = None,
        Some(status) => {
            let at = now();
            let session = slot.get_or_insert_with(|| Session { id: id.to_owned(), tool: tool_of(id), project: String::new(), status, ask: None, updated: 0, started_at: at, turn_started_at: None, since: at, stats: Stats::default() });
            if session.status != status {
                session.since = at;
            }
            match status {
                "working" if session.turn_started_at.is_none() => session.turn_started_at = Some(at),
                "done" => session.turn_started_at = None,
                _ => {}
            }
            session.status = status;
            session.ask = ask;
            session.updated = at;
            if !project.is_empty() {
                session.project = project.to_owned();
            }
        }
    });
}

/// The phone's answer to an open card. False when the card is already gone.
pub fn decide(ask_id: &str, answer: Answer) -> bool {
    let entry = hub().pending.lock().ok().and_then(|mut pending| pending.remove(ask_id));
    entry.is_some_and(|entry| entry.sender.send(answer).is_ok())
}

/// "Approve Claude" or "deny Claude", against the open cards as (id, kind, high risk). None when it is some other command.
fn voice_choice<'a>(said: &str, open: &[(&'a str, &str, bool)]) -> Option<Result<(&'a str, bool), &'static str>> {
    let words: String = said.to_lowercase().chars().filter(|c| c.is_alphanumeric() || c.is_whitespace()).collect();
    let allow = match words.split_whitespace().collect::<Vec<_>>().as_slice() {
        ["approve" | "allow", "claude"] => true,
        ["deny", "claude"] => false,
        _ => return None,
    };
    let permissions: Vec<_> = open.iter().filter(|(_, kind, _)| *kind == "permission").collect();
    Some(match permissions.as_slice() {
        [] => Err("Claude isn't asking for permission right now"),
        [(_, _, true)] if allow => Err("That one can change things. Read it and tap Allow"),
        [(id, _, _)] => Ok((*id, allow)),
        _ => Err("Claude is asking more than one thing. Answer on the cards"),
    })
}

/// A spoken answer to Claude's permission card; None when the words are not one.
pub(crate) fn voice(said: &str) -> Option<Result<String, String>> {
    let asks: Vec<Ask> = hub().sessions.borrow().iter().filter_map(|session| session.ask.clone()).collect();
    let open: Vec<(&str, &str, bool)> = asks.iter().map(|ask| (ask.id.as_str(), ask.kind, ask.high_risk)).collect();
    Some(match voice_choice(said, &open)? {
        Ok((id, allow)) if decide(id, if allow { Answer::Allow } else { Answer::Deny }) => Ok(if allow { "Approved" } else { "Denied" }.to_owned()),
        Ok(_) => Err("That question is already gone".to_owned()),
        Err(reason) => Err(reason.to_owned()),
    })
}

/// Withdraws a session's open cards once Claude Code has gone on without them (someone answered at the PC):
/// with `tool`, only the card of that same request; `keep_reply` leaves a reply card up. Dropping the sender ends
/// the waiting hook with no decision.
fn withdraw(session_id: &str, tool: Option<(&str, &str)>, keep_reply: bool) {
    if let Ok(mut pending) = hub().pending.lock() {
        pending.retain(|_, entry| {
            entry.session_id != session_id
                || (keep_reply && entry.tool.is_empty())
                || tool.is_some_and(|(name, detail)| entry.tool != name || entry.detail != detail)
        });
    }
}

/// Clears an open card when its request ends for any reason (answered, timed out, withdrawn, or Claude Code hung
/// up because someone answered at the PC), putting the session back in `after`.
struct OpenAsk {
    ask_id: String,
    session_id: String,
    after: &'static str,
}

impl Drop for OpenAsk {
    fn drop(&mut self) {
        if let Ok(mut pending) = hub().pending.lock() {
            pending.remove(&self.ask_id);
        }
        let (ask_id, after) = (self.ask_id.clone(), self.after);
        update(&self.session_id, |slot| {
            if let Some(session) = slot.as_mut().filter(|session| session.ask.as_ref().is_some_and(|ask| ask.id == ask_id)) {
                if session.status != after {
                    session.since = now();
                }
                session.status = after;
                session.ask = None;
                session.updated = now();
            }
        });
    }
}

/// Puts a card on the phone and waits for its answer, or None (timed out, withdrawn, or Claude Code hung up).
async fn ask_phone(session_id: &str, project: &str, status: &'static str, after: &'static str, ask: Ask, tool: String, wait: Duration) -> Option<Answer> {
    let (sender, answer) = oneshot::channel();
    let detail = if ask.kind == "reply" { String::new() } else { ask.detail.clone() };
    if let Ok(mut pending) = hub().pending.lock() {
        pending.insert(ask.id.clone(), Pending { session_id: session_id.to_owned(), tool, detail, sender });
    }
    let _open = OpenAsk { ask_id: ask.id.clone(), session_id: session_id.to_owned(), after };
    set(session_id, project, Some(status), Some(ask));
    tokio::time::timeout(wait, answer).await.ok()?.ok()
}

fn new_ask(tool: &str, kind: &'static str, detail: String, wait: Duration) -> Ask {
    Ask {
        id: format!("{:016x}", rand::random::<u64>()),
        tool: clip(tool, 60),
        title: title_of(tool),
        detail,
        note: None,
        kind,
        choices: Vec::new(),
        typed: kind == "reply",
        high_risk: kind == "permission" && high_risk(tool),
        expires_at: now_ms() + wait.as_millis() as u64,
    }
}

/// Fail-closed: only the known read-only tools are low risk; anything else, including tools Claude Code adds later
/// and every MCP tool, counts as a write.
fn high_risk(tool: &str) -> bool {
    !matches!(tool, "Read" | "Glob" | "Grep" | "LS" | "WebFetch" | "WebSearch" | "TodoWrite" | "AskUserQuestion")
}

fn title_of(tool: &str) -> String {
    match tool {
        "Bash" | "PowerShell" => "Run a command".to_owned(),
        "Edit" | "MultiEdit" => "Edit a file".to_owned(),
        "Write" => "Write a file".to_owned(),
        "NotebookEdit" => "Edit a notebook".to_owned(),
        "WebFetch" => "Fetch a web page".to_owned(),
        "WebSearch" => "Search the web".to_owned(),
        "Read" => "Read a file".to_owned(),
        "AskUserQuestion" => "Claude has a question".to_owned(),
        "" => "Claude finished: reply".to_owned(),
        _ => match tool.strip_prefix("mcp__") {
            Some(rest) => clip(&format!("Use {}", rest.replace("__", " › ")), 80),
            None => clip(&format!("Use {tool}"), 80),
        },
    }
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max { text.to_owned() } else { format!("{}…", text.chars().take(max).collect::<String>()) }
}

fn head(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.split('\n').collect();
    let mut shown = all.iter().take(lines).copied().collect::<Vec<_>>().join("\n");
    if all.len() > lines {
        shown.push_str(&format!("\n… ({} more lines)", all.len() - lines));
    }
    shown
}

/// The full card text: the whole command, the file plus the first lines it writes (never what an edit removes),
/// the address or query; otherwise the input as JSON.
fn detail_of(tool: &str, input: &Value) -> String {
    let field = |name: &str| input.get(name).and_then(Value::as_str);
    let file = field("file_path").or(field("notebook_path")).or(field("path"));
    let mut text = match tool {
        "Bash" | "PowerShell" => field("command").map(str::to_owned),
        "Edit" | "MultiEdit" | "Read" | "NotebookEdit" => file.map(str::to_owned),
        "Write" => file.map(|file| format!("{file}\n\n{}", head(field("content").unwrap_or_default(), 12))),
        "WebFetch" => field("url").map(str::to_owned),
        "WebSearch" => field("query").map(str::to_owned),
        _ => None,
    };
    if matches!(tool, "Edit" | "MultiEdit") {
        let mut added: Vec<&str> = field("new_string").into_iter().collect();
        for edit in input.get("edits").and_then(Value::as_array).into_iter().flatten() {
            added.extend(edit.get("new_string").and_then(Value::as_str));
        }
        if let (Some(text), false) = (text.as_mut(), added.is_empty()) {
            text.push_str(&format!("\n\n{}", head(&added.join("\n\n"), 12)));
        }
    }
    cut(&text.unwrap_or_else(|| serde_json::to_string_pretty(input).unwrap_or_default()), MAX_DETAIL)
}

/// The questions and their choices as plain text: "Header: Question" and one line per choice.
fn question_text(input: &Value) -> String {
    let mut out = String::new();
    for question in input.get("questions").and_then(Value::as_array).into_iter().flatten() {
        let text = |name: &str| question.get(name).and_then(Value::as_str).unwrap_or_default();
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        if !text("header").is_empty() {
            out.push_str(&format!("{}: ", text("header")));
        }
        out.push_str(text("question"));
        if question.get("multiSelect").and_then(Value::as_bool) == Some(true) {
            out.push_str("  (more than one can be picked)");
        }
        for option in question.get("options").and_then(Value::as_array).into_iter().flatten() {
            let label = option.get("label").and_then(Value::as_str).unwrap_or_default();
            if label.is_empty() {
                continue;
            }
            let description = option.get("description").and_then(Value::as_str).filter(|text| !text.is_empty());
            out.push_str(&format!("\n  • {label}{}", description.map(|text| format!(" — {text}")).unwrap_or_default()));
        }
    }
    if out.is_empty() {
        out = "Claude is asking something; answer it in the terminal on your PC.".to_owned();
    }
    cut(&out, MAX_DETAIL)
}

/// The one question the phone can answer: only "questions", holding exactly one single-choice question with a text,
/// an optional header and up to 10 distinct labelled options. Anything else stays a text card, answered on the PC.
fn answerable(input: &Value) -> Option<(String, Vec<Choice>)> {
    let only = |object: &Value, names: &[&str]| object.as_object().is_some_and(|fields| fields.keys().all(|key| names.contains(&key.as_str())));
    if !only(input, &["questions"]) {
        return None;
    }
    let [question] = input.get("questions")?.as_array()?.as_slice() else { return None };
    if !only(question, &["question", "header", "options", "multiSelect"]) || question.get("multiSelect").is_some_and(|multi| multi != &Value::Bool(false)) {
        return None;
    }
    if question.get("header").is_some_and(|header| !header.is_string()) {
        return None;
    }
    let text = question.get("question")?.as_str().filter(|text| !text.is_empty())?.to_owned();
    let options = question.get("options")?.as_array().filter(|options| (1..=10).contains(&options.len()))?;
    let mut choices: Vec<Choice> = Vec::new();
    for option in options {
        let label = option.get("label")?.as_str().filter(|label| !label.is_empty() && label.chars().count() <= 200)?;
        if !only(option, &["label", "description"]) || choices.iter().any(|choice| choice.label == label) {
            return None;
        }
        let description = match option.get("description") {
            None => None,
            Some(Value::String(text)) if text.chars().count() <= 1000 => Some(text.clone()).filter(|text| !text.is_empty()),
            Some(_) => return None,
        };
        choices.push(Choice { label: label.to_owned(), description });
    }
    (question_text(input).chars().count() <= MAX_DETAIL).then_some((text, choices))
}

/// Seconds since this PC last had keyboard or mouse input.
pub(crate) fn idle_seconds() -> u64 {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::SystemInformation::GetTickCount;
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
        let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        if GetLastInputInfo(&mut info).as_bool() {
            return u64::from(GetTickCount().wrapping_sub(info.dwTime)) / 1000;
        }
    }
    // shortcut: other systems always count as away; add their idle check if Open Dock ships there.
    u64::MAX
}

fn prefs_path(state: &AppState) -> Option<PathBuf> {
    state.config_dir.read().ok()?.as_ref().map(|dir| dir.join("claude-phone.json"))
}

pub fn prefs(state: &AppState) -> Prefs {
    prefs_path(state).and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

#[tauri::command]
pub fn get_claude_prefs(state: tauri::State<'_, Arc<AppState>>) -> Prefs {
    prefs(&state)
}

#[tauri::command]
pub fn set_claude_prefs(state: tauri::State<'_, Arc<AppState>>, prefs: Prefs) -> Result<(), String> {
    let path = prefs_path(&state).ok_or("Settings folder isn't ready yet")?;
    std::fs::write(path, serde_json::to_vec_pretty(&prefs).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    // Titles come and go with their switch.
    let share_titles = prefs.share_titles;
    hub().sessions.send_modify(|sessions| if !share_titles { sessions.iter_mut().for_each(|session| session.stats.title = None) });
    Ok(())
}

pub(crate) fn clip(text: &str, max: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max { flat } else { format!("{}…", flat.chars().take(max - 1).collect::<String>()) }
}

pub(crate) fn project_of(cwd: &str) -> String {
    let name = Path::new(cwd.trim_end_matches(['/', '\\'])).file_name().and_then(|name| name.to_str()).unwrap_or(cwd);
    clip(name, 60)
}

fn key_path(state: &AppState) -> Option<PathBuf> {
    state.config_dir.read().ok()?.as_ref().map(|dir| dir.join("claude-hook-key"))
}

/// The hooks' key, made once and kept beside the app's other settings.
pub(crate) fn hook_key(state: &AppState) -> Option<String> {
    let path = key_path(state)?;
    if let Ok(saved) = std::fs::read_to_string(&path) {
        let saved = saved.trim();
        if saved.len() == 64 && saved.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Some(saved.to_owned());
        }
    }
    let mut secret = [0u8; 32];
    rand::rng().fill_bytes(&mut secret);
    let key: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
    std::fs::write(&path, &key).ok()?;
    Some(key)
}

/// A hook call from this PC carrying the hooks' key (Claude Code's, and the other agents' that share it).
pub(crate) fn authorized(state: &AppState, peer: SocketAddr, headers: &HeaderMap) -> bool {
    let bearer = headers.get("authorization").and_then(|value| value.to_str().ok()).and_then(|value| value.strip_prefix("Bearer "));
    let key = hook_key(state);
    peer.ip().is_loopback() && key.is_some() && bearer == key.as_deref()
}

/// The time a card waits on the phone (Claude Code's setting, which the other agents' hooks share).
pub(crate) fn wait_of(state: &AppState) -> Duration {
    prefs(state).wait()
}

/// Whether a card may go to the phone now: a phone is connected and, with Only when I'm away, the PC is idle.
pub(crate) fn phone_ready(state: &AppState) -> bool {
    state.active_devices.load(std::sync::atomic::Ordering::Relaxed) > 0 && (!prefs(state).only_when_away || idle_seconds() >= 60)
}

/// A card for another agent; `kind` is "permission" or "question".
pub(crate) fn agent_card(tool: &str, title: Option<String>, kind: &'static str, detail: String, high_risk: bool, wait: Duration) -> Ask {
    let mut ask = new_ask(tool, kind, cut(&detail, MAX_DETAIL), wait);
    if let Some(title) = title {
        ask.title = clip(&title, 80);
    }
    ask.high_risk = kind == "permission" && high_risk;
    ask.typed = false;
    ask
}

/// Shows another agent's card in a row of its own (`session_id` is "<agent>:<id>") and waits for the answer; the
/// row goes once the card ends.
pub(crate) async fn ask_agent(session_id: &str, project: &str, ask: Ask, wait: Duration) -> Option<Answer> {
    let answer = ask_phone(session_id, project, "waiting", "done", ask, String::new(), wait).await;
    set(session_id, "", None, None);
    answer
}

/// A permission request in Claude Code's shape (tool_name, tool_input, cwd, session_id) from another agent's hook
/// (Codex, Cursor, Pi): a card with the same detail and risk rules as Claude Code's. None without an answer.
pub(crate) async fn ask_agent_permission(state: &AppState, agent: &'static str, input: &Value) -> Option<Answer> {
    if !phone_ready(state) {
        return None;
    }
    let text = |name: &str| input.get(name).and_then(Value::as_str).unwrap_or_default();
    let tool = if text("tool_name").is_empty() { "a tool" } else { text("tool_name") };
    let tool_input = input.get("tool_input").cloned().unwrap_or(Value::Null);
    let wait = wait_of(state);
    let mut ask = new_ask(tool, "permission", detail_of(tool, &tool_input), wait);
    ask.note = tool_input.get("description").and_then(Value::as_str).map(|note| cut(note, 300));
    let id = if text("session_id").is_empty() || text("session_id").len() > 80 { format!("{:08x}", rand::random::<u32>()) } else { text("session_id").to_owned() };
    ask_agent(&format!("{agent}:{id}"), &project_of(text("cwd")), ask, wait).await
}

/// POST /claude-hook: one Claude Code hook event.
pub async fn handle(State(state): State<Arc<AppState>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, body: String) -> Response {
    if !authorized(&state, peer, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Ok(input) = serde_json::from_str::<Value>(&body) else { return StatusCode::BAD_REQUEST.into_response() };
    let text = |name: &str| input.get(name).and_then(Value::as_str).unwrap_or_default();
    let session_id = text("session_id");
    if session_id.is_empty() || session_id.len() > 100 {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let project = project_of(text("cwd"));
    let settings = prefs(&state);
    // The model and tokens, read from the session's transcript off the async threads.
    if let Some(path) = transcript(text("transcript_path")) {
        if let Ok(mut transcripts) = hub().transcripts.lock() {
            transcripts.insert(session_id.to_owned(), path.clone());
        }
        let (id, share_titles) = (session_id.to_owned(), settings.share_titles);
        tokio::task::spawn_blocking(move || {
            let mut stats = read_stats(&path);
            if !share_titles {
                stats.title = None;
            }
            update(&id, |slot| if let Some(session) = slot.as_mut() { session.stats = stats; });
        });
    }
    let phone = state.active_devices.load(std::sync::atomic::Ordering::Relaxed) > 0 && (!settings.only_when_away || idle_seconds() >= 60);
    let input_of = || input.get("tool_input").cloned().unwrap_or(Value::Null);
    match text("hook_event_name") {
        "SessionStart" => set(session_id, &project, Some("done"), None),
        "UserPromptSubmit" => {
            withdraw(session_id, None, false);
            set(session_id, &project, Some("working"), None);
        }
        "PostToolUse" => {
            let tool = text("tool_name");
            let input = input_of();
            let detail = if tool == "AskUserQuestion" { question_text(&input) } else { detail_of(tool, &input) };
            withdraw(session_id, Some((tool, &detail)), true);
        }
        "SessionEnd" => {
            withdraw(session_id, None, false);
            if let Ok(mut transcripts) = hub().transcripts.lock() {
                transcripts.remove(session_id);
            }
            set(session_id, "", None, None);
        }
        "Stop" => {
            withdraw(session_id, None, false);
            set(session_id, &project, Some("done"), None);
            if !(settings.reply_on_stop && phone) {
                return StatusCode::OK.into_response();
            }
            let wait = settings.wait();
            let last = if settings.share_conversation { text("last_assistant_message").trim() } else { "" };
            let detail = if last.is_empty() { "Claude Code finished its turn. Type what it should do next, or let this card go.".to_owned() } else { cut(last, MAX_DETAIL) };
            let ask = new_ask("", "reply", detail, wait);
            if let Some(Answer::Text(reply)) = ask_phone(session_id, &project, "done", "done", ask, String::new(), wait).await {
                // Checked again: the switch may have gone off while the card waited.
                if prefs(&state).reply_on_stop && !reply.trim().is_empty() {
                    set(session_id, &project, Some("working"), None);
                    return axum::Json(json!({ "decision": "block", "reason": reply })).into_response();
                }
            }
        }
        "PermissionRequest" => {
            // With no phone connected nobody can answer here; Claude Code's own prompt carries on.
            if !phone {
                return StatusCode::OK.into_response();
            }
            let tool = text("tool_name").to_owned();
            let input = input_of();
            let wait = settings.wait();
            let respond = |decision: Value| axum::Json(json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision } })).into_response();
            if tool == "AskUserQuestion" {
                let mut ask = new_ask(&tool, "question", question_text(&input), wait);
                let question = settings.answer_questions.then(|| answerable(&input)).flatten();
                if let Some((_, choices)) = &question {
                    ask.choices = choices.clone();
                    ask.typed = settings.typed_answers;
                }
                let answer = ask_phone(session_id, &project, "waiting", "working", ask, tool.clone(), wait).await;
                if let (Some((text, choices)), Some(Answer::Text(answer))) = (question, answer) {
                    let now = prefs(&state);
                    let allowed = now.answer_questions && (now.typed_answers || choices.iter().any(|choice| choice.label == answer));
                    if allowed && !answer.trim().is_empty() {
                        let mut updated = input.clone();
                        updated["answers"] = json!({ text: answer });
                        return respond(json!({ "behavior": "allow", "updatedInput": updated }));
                    }
                }
                // A question isn't a permission: anything else leaves it to the PC.
                return StatusCode::OK.into_response();
            }
            let mut ask = new_ask(&tool, "permission", detail_of(&tool, &input), wait);
            ask.note = input.get("description").and_then(Value::as_str).map(|note| cut(note, 300));
            match ask_phone(session_id, &project, "waiting", "working", ask, tool, wait).await {
                Some(Answer::Allow) => return respond(json!({ "behavior": "allow" })),
                Some(Answer::Deny) => return respond(json!({ "behavior": "deny", "message": "Denied from the Open Dock phone." })),
                _ => {}
            }
        }
        _ => {}
    }
    StatusCode::OK.into_response()
}

fn claude_dir() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(PathBuf::from(home).join(".claude"))
}

/// A transcript path from a hook, only when it is a .jsonl file inside Claude Code's own projects folder.
fn transcript(path: &str) -> Option<PathBuf> {
    if path.is_empty() || path.len() > 1000 || !path.ends_with(".jsonl") {
        return None;
    }
    let root = claude_dir()?.join("projects").canonicalize().ok()?;
    let file = Path::new(path).canonicalize().ok()?;
    file.starts_with(&root).then_some(file)
}

/// "claude-opus-5-5" → "Opus 5.5", "claude-sonnet-4-5-20250929" → "Sonnet 4.5".
fn model_name(id: &str) -> String {
    let mut parts = id.trim_start_matches("claude-").split('-');
    let family = parts.next().unwrap_or(id);
    let family = family.get(..1).map(|first| first.to_uppercase() + &family[1..]).unwrap_or_default();
    let version: Vec<&str> = parts.take_while(|part| part.len() < 8 && part.bytes().all(|byte| byte.is_ascii_digit())).collect();
    clip(&if version.is_empty() { family } else { format!("{family} {}", version.join(".")) }, 40)
}

/// Totals over the transcript's replies (each counted once, though Claude Code writes a reply over several lines),
/// plus the model, context and tool of the last reply in the main conversation (not a subagent's).
fn stats_of(lines: impl Iterator<Item = String>, one_million: bool) -> Stats {
    let mut seen = std::collections::HashSet::new();
    let mut stats = Stats::default();
    let (mut input, mut output, mut cached, mut created) = (0u64, 0u64, 0u64, 0u64);
    let (mut custom_title, mut summary_title) = (None, None);
    for line in lines {
        if line.contains("\"custom-title\"") || line.contains("\"summary\"") {
            if let Ok(entry) = serde_json::from_str::<Value>(&line) {
                let text = |name: &str| entry.get(name).and_then(Value::as_str).filter(|text| !text.trim().is_empty()).map(|text| clip(text, 80));
                match entry.get("type").and_then(Value::as_str) {
                    Some("custom-title") => custom_title = text("customTitle").or(custom_title),
                    Some("summary") => summary_title = text("summary").or(summary_title),
                    _ => {}
                }
            }
        }
        if !line.contains("\"usage\"") && !line.contains("\"tool_use\"") {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(message) = entry.get("message").filter(|_| entry.get("type").and_then(Value::as_str) == Some("assistant")) else { continue };
        let main = entry.get("isSidechain").and_then(Value::as_bool) != Some(true);
        if main {
            if let Some(tool) = message.get("content").and_then(Value::as_array).and_then(|content| content.iter().rev().find(|block| block.get("type").and_then(Value::as_str) == Some("tool_use"))) {
                stats.last_tool = tool.get("name").and_then(Value::as_str).map(|name| clip(name, 60));
            }
        }
        let Some(usage) = message.get("usage") else { continue };
        let count = |name: &str| usage.get(name).and_then(Value::as_u64).unwrap_or_default();
        let id = message.get("id").and_then(Value::as_str).unwrap_or_default().to_owned();
        if id.is_empty() || seen.insert(id) {
            input += count("input_tokens");
            output += count("output_tokens");
            cached += count("cache_read_input_tokens");
            created += count("cache_creation_input_tokens");
        }
        let model = message.get("model").and_then(Value::as_str).unwrap_or_default();
        if main && !model.is_empty() && model != "<synthetic>" {
            stats.model = Some(model_name(model));
            stats.last_input_tokens = Some(count("input_tokens") + count("cache_read_input_tokens") + count("cache_creation_input_tokens"));
        }
    }
    stats.title = custom_title.or(summary_title);
    if seen.is_empty() && input + output == 0 {
        return Stats { last_tool: stats.last_tool, title: stats.title, ..Stats::default() };
    }
    stats.input_tokens = Some(input + created);
    stats.output_tokens = Some(output);
    stats.cached_input_tokens = Some(cached);
    stats.total_tokens = Some(input + created + cached + output);
    // shortcut: the window is guessed from the model setting and the size reached; upgrade if Claude Code reports it.
    stats.context_window = stats.last_input_tokens.map(|used| if one_million || used > 200_000 { 1_000_000 } else { 200_000 });
    stats
}

fn read_stats(path: &Path) -> Stats {
    use std::io::{BufRead, Read, Seek, SeekFrom};
    let Ok(mut file) = std::fs::File::open(path) else { return Stats::default() };
    // shortcut: a very long session is read from its last 16 MB only, so its totals start there.
    const TAIL: u64 = 16 << 20;
    let size = file.metadata().map(|meta| meta.len()).unwrap_or_default();
    if size > TAIL && file.seek(SeekFrom::Start(size - TAIL)).is_err() {
        return Stats::default();
    }
    let one_million = settings_path().and_then(|settings| read_settings(&settings).ok())
        .and_then(|settings| settings.get("model").and_then(Value::as_str).map(|model| model.contains("[1m]")))
        .unwrap_or(false);
    let reader = std::io::BufReader::new(file.take(TAIL));
    stats_of(reader.lines().map_while(Result::ok), one_million)
}

// ---------------------------------------------------------------- plan usage
// The same endpoint as Claude Code's /usage, asked with Claude Code's own sign-in, which is only read, never
// refreshed (Claude Code renews it itself). It is rate limited per account and shared with Claude Code, so it is
// asked at most every 3 minutes, only while the phone feature is on and a phone is connected, and it backs off on
// 429 and 401. The token goes to api.anthropic.com only; the phone gets the percentages.

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limit {
    pub label: String,
    pub percent: f64,
    /// When it resets (ms since 1970) and how long the window is (s), for the pace mark.
    pub resets_at: Option<u64>,
    pub window_sec: Option<u64>,
    pub severity: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub plan: Option<String>,
    pub limits: Vec<Limit>,
    pub extra: Option<String>,
    pub error: Option<String>,
    /// ms since 1970 of the last good reading.
    pub updated_at: Option<u64>,
}

fn usage_hub() -> &'static watch::Sender<Usage> {
    static USAGE: OnceLock<watch::Sender<Usage>> = OnceLock::new();
    USAGE.get_or_init(|| watch::channel(Usage::default()).0)
}

/// Phones follow this for the plan usage; the first call starts the poller.
pub fn subscribe_usage(state: &Arc<AppState>) -> watch::Receiver<Usage> {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| { tokio::spawn(poll_usage(state.clone())); });
    usage_hub().subscribe()
}

/// "2026-12-03T14:05:00.5+00:00" (UTC offsets only) → ms since 1970.
pub(crate) fn iso_ms(text: &str) -> Option<u64> {
    let number = |range: std::ops::Range<usize>| text.get(range)?.parse::<i64>().ok();
    let (year, month, day) = (number(0..4)?, number(5..7)?, number(8..10)?);
    let (hour, minute, second) = (number(11..13)?, number(14..16)?, number(17..19)?);
    let rest = text.get(19..).unwrap_or_default();
    let offset = rest.find(['+', '-']).and_then(|at| {
        let sign = if rest[at..].starts_with('-') { -1 } else { 1 };
        Some(sign * (rest.get(at + 1..at + 3)?.parse::<i64>().ok()? * 60 + rest.get(at + 4..at + 6)?.parse::<i64>().ok()?))
    }).unwrap_or(0);
    // days from civil (Howard Hinnant)
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    let seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offset * 60;
    u64::try_from(seconds).ok().map(|seconds| seconds * 1000)
}

fn reset_ms(value: Option<&Value>) -> Option<u64> {
    match value? {
        Value::String(text) => iso_ms(text),
        Value::Number(number) => number.as_u64().map(|seconds| if seconds > 10_000_000_000 { seconds } else { seconds * 1000 }),
        _ => None,
    }
}

fn parse_usage(root: &Value) -> (Vec<Limit>, Option<String>) {
    let number = |value: &Value, name: &str| value.get(name).and_then(Value::as_f64);
    let mut limits = Vec::new();
    for item in root.get("limits").and_then(Value::as_array).into_iter().flatten() {
        let kind = item.get("kind").and_then(Value::as_str).unwrap_or("Limit");
        let model = item.pointer("/scope/model/display_name").and_then(Value::as_str);
        let (label, window) = match kind {
            "session" => ("5-hour session".to_owned(), Some(5 * 3600)),
            "weekly_all" => ("Weekly".to_owned(), Some(7 * 86_400)),
            "weekly_scoped" => (format!("Weekly · {}", model.unwrap_or("model")), Some(7 * 86_400)),
            other => (clip(other, 40), None),
        };
        let severity = item.get("severity").and_then(Value::as_str).unwrap_or("normal");
        limits.push(Limit { label, percent: number(item, "percent").unwrap_or_default(), resets_at: reset_ms(item.get("resets_at")), window_sec: window, severity: clip(severity, 20) });
    }
    if limits.is_empty() {
        for (key, label, window) in [("five_hour", "5-hour session", 5 * 3600), ("seven_day", "Weekly", 7 * 86_400), ("seven_day_opus", "Weekly · Opus", 7 * 86_400), ("seven_day_sonnet", "Weekly · Sonnet", 7 * 86_400)] {
            if let Some(item) = root.get(key).filter(|item| item.is_object()) {
                limits.push(Limit { label: label.to_owned(), percent: number(item, "utilization").unwrap_or_default(), resets_at: reset_ms(item.get("resets_at")), window_sec: Some(window), severity: "normal".to_owned() });
            }
        }
    }
    let extra = root.get("extra_usage").filter(|extra| extra.get("is_enabled").and_then(Value::as_bool) == Some(true))
        .map(|extra| format!("Extra usage on · {:.0}%", number(extra, "utilization").unwrap_or_default()));
    (limits, extra)
}

/// Claude Code's sign-in: the access token, its expiry (ms) and the plan's name.
fn sign_in() -> Option<(String, u64, Option<String>)> {
    let text = std::fs::read_to_string(claude_dir()?.join(".credentials.json")).ok()?;
    let root: Value = serde_json::from_str(&text).ok()?;
    let oauth = root.get("claudeAiOauth")?;
    let token = oauth.get("accessToken").and_then(Value::as_str).filter(|token| !token.is_empty())?.to_owned();
    let expires = oauth.get("expiresAt").and_then(Value::as_u64).unwrap_or(u64::MAX);
    let plan = oauth.get("subscriptionType").and_then(Value::as_str).map(|plan| {
        let mut name = plan.get(..1).map(|first| first.to_uppercase() + &plan[1..]).unwrap_or_default();
        let tier = oauth.get("rateLimitTier").and_then(Value::as_str).unwrap_or_default();
        for size in ["20x", "5x"] {
            if tier.contains(size) {
                name = format!("{name} {size}");
                break;
            }
        }
        clip(&name, 24)
    });
    Some((token, expires, plan))
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis() as u64).unwrap_or_default()
}

async fn poll_usage(state: Arc<AppState>) {
    let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(20)).user_agent("Open Dock").build() else { return };
    let mut next_at = 0u64;
    let mut refused: Option<u64> = None;
    loop {
        tokio::time::sleep(Duration::from_secs(15)).await;
        let now = now_ms();
        if now < next_at || state.active_devices.load(std::sync::atomic::Ordering::Relaxed) == 0 || !claude_hooks_enabled() {
            continue;
        }
        let Some((token, expires, plan)) = sign_in() else {
            usage_hub().send_modify(|usage| usage.error = Some("No Claude Code sign-in on this PC. Run claude to sign in.".into()));
            next_at = now + 60_000;
            continue;
        };
        let fingerprint = {
            use std::hash::{Hash, Hasher};
            let mut hasher = std::collections::hash_map::DefaultHasher::new();
            token.hash(&mut hasher);
            hasher.finish()
        };
        // An expired or refused token waits for Claude Code to renew it; it is never sent again as is.
        if expires.saturating_sub(60_000) < now || refused == Some(fingerprint) {
            next_at = now + 60_000;
            continue;
        }
        let response = client.get("https://api.anthropic.com/api/oauth/usage").bearer_auth(&token).header("anthropic-beta", "oauth-2025-04-20").send().await;
        let (wait, error) = match response {
            Err(_) => (60, Some("Can't reach Anthropic".to_owned())),
            Ok(response) if response.status().as_u16() == 429 || response.status().as_u16() == 503 => {
                let after = response.headers().get("retry-after").and_then(|value| value.to_str().ok()?.parse::<u64>().ok()).unwrap_or(300);
                (after.clamp(300, 3600), Some("Anthropic asked to wait; showing the last reading".to_owned()))
            }
            Ok(response) if response.status().as_u16() == 401 => {
                refused = Some(fingerprint);
                (1800, Some("Claude Code's sign-in was refused; run claude to sign in again".to_owned()))
            }
            Ok(response) if !response.status().is_success() => (600, Some(format!("Couldn't read usage (HTTP {})", response.status().as_u16()))),
            Ok(response) => match response.json::<Value>().await {
                Ok(root) => {
                    let (limits, extra) = parse_usage(&root);
                    usage_hub().send_replace(Usage { plan: plan.clone(), limits, extra, error: None, updated_at: Some(now) });
                    (180, None)
                }
                Err(_) => (600, Some("Anthropic's answer wasn't understood".to_owned())),
            },
        };
        next_at = now + wait * 1000;
        if error.is_some() {
            usage_hub().send_modify(|usage| {
                usage.error = error;
                usage.plan = plan;
            });
        }
    }
}

fn settings_path() -> Option<PathBuf> {
    Some(claude_dir()?.join("settings.json"))
}

fn ours(entry: &Value) -> bool {
    entry.get("hooks").and_then(Value::as_array).is_some_and(|hooks| {
        hooks.iter().any(|hook| hook.get("url").and_then(Value::as_str).is_some_and(|url| url.starts_with("http://127.0.0.1:") && url.ends_with(HOOK_PATH)))
    })
}

/// Adds or removes Open Dock's hooks in Claude Code's user settings, keeping everything else in the file.
fn rewrite(settings: &mut Value, key: Option<&str>) -> Result<(), String> {
    let root = settings.as_object_mut().ok_or("Claude Code's settings file isn't a JSON object")?;
    let hooks = root.entry("hooks").or_insert_with(|| json!({}));
    let hooks = hooks.as_object_mut().ok_or("Claude Code's hooks setting isn't a JSON object")?;
    for event in EVENTS {
        let list = hooks.entry(*event).or_insert_with(|| json!([]));
        let list = list.as_array_mut().ok_or("A Claude Code hook list isn't a JSON array")?;
        list.retain(|entry| !ours(entry));
        if let Some(key) = key {
            let timeout = if WAITING_EVENTS.contains(event) { 600 } else { 5 };
            list.push(json!({ "hooks": [{ "type": "http", "url": format!("http://127.0.0.1:{}{HOOK_PATH}", super::PORT), "timeout": timeout, "headers": { "Authorization": format!("Bearer {key}") } }] }));
        }
        if list.is_empty() {
            hooks.remove(*event);
        }
    }
    if hooks.is_empty() {
        root.remove("hooks");
    }
    Ok(())
}

fn read_settings(path: &Path) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(text) if text.trim().is_empty() => Ok(json!({})),
        Ok(text) => serde_json::from_str(&text).map_err(|_| "Claude Code's settings file has a JSON error; fix it, then try again".to_owned()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub fn claude_hooks_enabled() -> bool {
    settings_path().and_then(|path| read_settings(&path).ok()).is_some_and(|settings| {
        settings.get("hooks").and_then(Value::as_object).is_some_and(|hooks| hooks.values().filter_map(Value::as_array).flatten().any(ours))
    })
}

/// Rewrites Open Dock's hooks when they are on, so a newer version's events and timeouts reach Claude Code.
pub fn refresh_hooks(state: &AppState) {
    if !claude_hooks_enabled() {
        return;
    }
    let (Some(path), Some(key)) = (settings_path(), hook_key(state)) else { return };
    let Ok(mut settings) = read_settings(&path) else { return };
    let before = settings.clone();
    if rewrite(&mut settings, Some(&key)).is_ok() && settings != before {
        let _ = save_settings(&path, &settings);
    }
}

fn save_settings(path: &Path, settings: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    // Written beside it and moved over, so a crash can't leave Claude Code with half a settings file.
    let text = serde_json::to_string_pretty(settings).map_err(|error| error.to_string())?;
    let temp = path.with_extension("json.opendock-tmp");
    std::fs::write(&temp, text).map_err(|error| error.to_string())?;
    std::fs::rename(&temp, path).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_claude_hooks(state: tauri::State<'_, Arc<AppState>>, enabled: bool) -> Result<(), String> {
    let path = settings_path().ok_or("Couldn't find your user folder")?;
    let mut settings = read_settings(&path)?;
    let key = if enabled { Some(hook_key(&state).ok_or("Couldn't save the hook key")?) } else { None };
    rewrite(&mut settings, key.as_deref())?;
    save_settings(&path, &settings)
}

// ---------------------------------------------------------------- conversation
// The end of a session's chat for the phone: its last messages and tool steps. Read only with Share conversation on,
// and only for a session the hooks reported, so an id can't open some other file. A step names only a file, the
// program a command starts with, or a web host; never a whole command line.

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Message {
    pub role: &'static str,
    pub text: String,
    pub at: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Step {
    pub tool: String,
    pub detail: Option<String>,
    pub at: u64,
    pub running: bool,
}

const MAX_MESSAGES: usize = 30;
const MAX_STEPS: usize = 12;
const MAX_TEXT: usize = 4000;

/// The reply to the phone's request for one session's conversation.
pub fn conversation(state: &AppState, session_id: &str) -> Value {
    if !prefs(state).share_conversation {
        return json!({ "enabled": false });
    }
    let path = hub().transcripts.lock().ok().and_then(|transcripts| transcripts.get(session_id).cloned());
    // shortcut: read whole on each ask (the phone asks every few seconds while the sheet is open); cache if it shows.
    let (messages, steps) = path.map(|path| read_conversation(&path)).unwrap_or_default();
    json!({ "enabled": true, "messages": messages, "steps": steps })
}

fn read_conversation(path: &Path) -> (Vec<Message>, Vec<Step>) {
    use std::io::{Read, Seek, SeekFrom};
    const TAIL: u64 = 4 << 20;
    let Ok(mut file) = std::fs::File::open(path) else { return Default::default() };
    let size = file.metadata().map(|meta| meta.len()).unwrap_or_default();
    let start = size.saturating_sub(TAIL);
    let mut bytes = Vec::new();
    if file.seek(SeekFrom::Start(start)).is_err() || file.take(TAIL).read_to_end(&mut bytes).is_err() {
        return Default::default();
    }
    let text = String::from_utf8_lossy(&bytes);
    // A seek cuts the first line.
    parse_conversation(text.split('\n').skip(usize::from(start > 0)))
}

fn clean(text: &str) -> Option<String> {
    let mut text = text.to_owned();
    while let (Some(open), Some(close)) = (text.find("<system-reminder>"), text.find("</system-reminder>")) {
        if close < open {
            break;
        }
        text.replace_range(open..close + "</system-reminder>".len(), "");
    }
    let text = text.trim();
    let marker = ["<local-command", "<command-", "<task-notification", "[Request interrupted"].iter().any(|start| text.starts_with(start));
    (!text.is_empty() && !marker).then(|| cut(text, MAX_TEXT))
}

fn parse_conversation<'a>(lines: impl Iterator<Item = &'a str>) -> (Vec<Message>, Vec<Step>) {
    let mut messages: Vec<Message> = Vec::new();
    let mut steps: Vec<(String, Step)> = Vec::new();
    let mut pending = std::collections::HashSet::new();
    for line in lines {
        if line.is_empty() || line.len() > 2 << 20 || !(line.contains("\"user\"") || line.contains("\"assistant\"")) {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(line) else { continue };
        let kind = entry.get("type").and_then(Value::as_str).unwrap_or_default();
        let user = kind == "user";
        if !(user || kind == "assistant") || entry.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let meta = entry.get("isMeta").and_then(Value::as_bool) == Some(true);
        let at = entry.get("timestamp").and_then(Value::as_str).and_then(iso_ms).unwrap_or_default();
        let Some(content) = entry.get("message").and_then(|message| message.get("content")) else { continue };
        let mut add = |role: &'static str, text: &str, pending: &mut std::collections::HashSet<String>| {
            let Some(text) = clean(text) else { return };
            if role == "user" {
                // A new message ends the turn before it, whatever it left unanswered.
                pending.clear();
                messages.push(Message { role, text, at });
            } else if let Some(last) = messages.last_mut().filter(|last| last.role == "assistant") {
                // Claude Code writes each block of one reply as its own record: show them as one message.
                last.text = cut(&format!("{}\n\n{text}", last.text), MAX_TEXT);
            } else {
                messages.push(Message { role, text, at });
            }
        };
        if let Some(text) = content.as_str() {
            if user && !meta {
                add("user", text, &mut pending);
            }
            continue;
        }
        for block in content.as_array().into_iter().flatten() {
            let field = |name: &str| block.get(name).and_then(Value::as_str).unwrap_or_default();
            match (field("type"), user) {
                ("text", true) if !meta => add("user", field("text"), &mut pending),
                ("text", false) => add("assistant", field("text"), &mut pending),
                ("image", true) if !meta => add("user", "[image]", &mut pending),
                ("tool_use", false) if !field("name").is_empty() => {
                    let id = if field("id").is_empty() { format!("{:x}", rand::random::<u64>()) } else { field("id").to_owned() };
                    let tool = clip(field("name"), 60);
                    let detail = step_detail(&tool, block.get("input").unwrap_or(&Value::Null));
                    pending.insert(id.clone());
                    steps.push((id, Step { tool, detail, at, running: false }));
                }
                ("tool_result", true) => {
                    pending.remove(field("tool_use_id"));
                }
                _ => {}
            }
        }
    }
    let messages = messages.split_off(messages.len().saturating_sub(MAX_MESSAGES));
    let steps = steps.split_off(steps.len().saturating_sub(MAX_STEPS));
    (messages, steps.into_iter().map(|(id, step)| Step { running: pending.contains(&id), ..step }).collect())
}

/// Only what says what a step touched: a file name, the program a command starts with, a web host.
fn step_detail(tool: &str, input: &Value) -> Option<String> {
    let field = |name: &str| input.get(name).and_then(Value::as_str);
    match tool {
        "Edit" | "MultiEdit" | "Write" | "Read" | "NotebookEdit" => {
            let file = field("file_path").or(field("notebook_path"))?;
            Path::new(file.trim_end_matches(['/', '\\'])).file_name().and_then(|name| name.to_str()).map(str::to_owned)
        }
        "Bash" | "PowerShell" => program(field("command")?),
        "WebFetch" => {
            let rest = field("url")?.split_once("://")?.1;
            let host = rest.split(['/', '?', '#']).next()?.rsplit('@').next()?;
            (!host.is_empty()).then(|| host.to_owned())
        }
        _ => None,
    }
}

/// The program a command line starts, past a leading cd, subshell, assignment or wrapper; never its arguments. Read
/// with quotes in mind, so a quoted `;` doesn't start a new command and nothing inside quotes comes out. When it
/// can't tell (an unclosed quote, a `$( )` or backtick) the answer is None.
#[allow(unused_assignments)] // the last end_word! resets state nothing reads again
fn program(command: &str) -> Option<String> {
    const SKIPPED: &[&str] = &["cd", "export", "set", "unset", "source", "for", "if", "while", "do", "then", "else", "time", "sudo", "env", "rtk"];
    const SKIP_SEGMENT: &[&str] = &["cd", "export", "set", "unset", "source", "for", "if", "while"];
    // Each word: its text, whether it had no quote or escape at all, and how much of it came before the first one.
    let mut segments: Vec<Vec<(String, bool, usize)>> = vec![Vec::new()];
    let (mut word, mut plain, mut prefix, mut in_word, mut quote) = (String::new(), true, 0usize, false, None::<char>);
    let mut chars = command.chars().peekable();
    macro_rules! end_word {
        () => {{
            if in_word {
                let length = word.chars().count();
                segments.last_mut().unwrap().push((std::mem::take(&mut word), plain, if plain { length } else { prefix }));
            }
            word.clear();
            plain = true;
            prefix = 0;
            in_word = false;
        }};
    }
    while let Some(c) = chars.next() {
        if let Some(open) = quote {
            if c == open {
                quote = None;
            } else if c == '\\' && open == '"' {
                word.extend(chars.next());
            } else if open == '"' && (c == '`' || (c == '$' && matches!(chars.peek(), Some('(' | '{')))) {
                return None;
            } else {
                word.push(c);
            }
            continue;
        }
        let taint = |word: &String, plain: &mut bool, prefix: &mut usize| if *plain { *prefix = word.chars().count(); *plain = false; };
        match c {
            '\'' | '"' => { taint(&word, &mut plain, &mut prefix); quote = Some(c); in_word = true; }
            '\\' => { taint(&word, &mut plain, &mut prefix); in_word = true; word.extend(chars.next()); }
            '`' => return None,
            '$' if matches!(chars.peek(), Some('(' | '{')) => return None,
            '$' => { taint(&word, &mut plain, &mut prefix); in_word = true; word.push(c); }
            '(' if in_word && word.ends_with('=') => return None,
            ' ' | '\t' | '(' | ')' | '{' | '}' => end_word!(),
            ';' | '&' | '|' | '\n' => {
                end_word!();
                if !segments.last().unwrap().is_empty() {
                    segments.push(Vec::new());
                }
            }
            _ => { word.push(c); in_word = true; }
        }
    }
    if quote.is_some() {
        return None;
    }
    end_word!();
    for segment in segments {
        for (word, plain, prefix) in segment {
            let assignment = word.find('=').is_some_and(|eq| eq > 0 && eq < prefix && !word.starts_with(|c: char| c.is_ascii_digit()) && word[..eq].chars().all(|c| c.is_alphanumeric() || c == '_'));
            if assignment {
                continue;
            }
            if SKIPPED.contains(&word.as_str()) {
                if SKIP_SEGMENT.contains(&word.as_str()) {
                    break;
                }
                continue;
            }
            if word.starts_with('-') || !plain || word.is_empty() || word.chars().count() > 40 || !word.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '/')) {
                return None;
            }
            return Some(Path::new(&word).file_name().and_then(|name| name.to_str()).unwrap_or(&word).to_owned());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hooks_go_in_and_out_without_touching_the_rest() {
        let mut settings = json!({ "model": "opus", "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "notify" }] }] } });
        rewrite(&mut settings, Some("k")).unwrap();
        assert_eq!(settings["hooks"]["Stop"].as_array().unwrap().len(), 2);
        assert_eq!(settings["hooks"]["PermissionRequest"][0]["hooks"][0]["timeout"], 600);
        rewrite(&mut settings, Some("k")).unwrap();
        assert_eq!(settings["hooks"]["Stop"].as_array().unwrap().len(), 2, "turning on twice adds nothing");
        rewrite(&mut settings, None).unwrap();
        assert_eq!(settings, json!({ "model": "opus", "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "notify" }] }] } }));
        let mut empty = json!({});
        rewrite(&mut empty, Some("k")).unwrap();
        rewrite(&mut empty, None).unwrap();
        assert_eq!(empty, json!({}));
    }

    #[test]
    fn projects_read_as_their_folder() {
        assert_eq!(project_of("/home/me/open-dock/"), "open-dock");
    }

    #[test]
    fn transcripts_give_model_and_tokens() {
        let lines = [
            r#"{"type":"user","message":{"role":"user","content":"hi"}}"#,
            r#"{"type":"assistant","message":{"id":"m1","model":"claude-opus-5-5","usage":{"input_tokens":10,"cache_read_input_tokens":1000,"cache_creation_input_tokens":50,"output_tokens":5},"content":[{"type":"tool_use","name":"Bash"}]}}"#,
            r#"{"type":"assistant","message":{"id":"m1","model":"claude-opus-5-5","usage":{"input_tokens":10,"cache_read_input_tokens":1000,"cache_creation_input_tokens":50,"output_tokens":5},"content":[{"type":"text","text":"x"}]}}"#,
            r#"{"type":"assistant","isSidechain":true,"message":{"id":"m2","model":"claude-haiku-4-5-20251001","usage":{"input_tokens":1,"output_tokens":1},"content":[]}}"#,
        ];
        let stats = stats_of(lines.iter().map(|line| line.to_string()), false);
        assert_eq!(stats.model.as_deref(), Some("Opus 5.5"));
        assert_eq!(stats.last_tool.as_deref(), Some("Bash"));
        assert_eq!(stats.output_tokens, Some(6), "a reply split over lines counts once");
        assert_eq!(stats.last_input_tokens, Some(1060));
        assert_eq!(stats.context_window, Some(200_000));
        assert_eq!(model_name("claude-sonnet-4-5-20250929"), "Sonnet 4.5");
    }

    #[test]
    fn usage_reads_both_formats() {
        assert_eq!(iso_ms("1970-01-02T00:00:00Z"), Some(86_400_000));
        assert_eq!(iso_ms("2026-12-03T14:05:00.5+01:00"), Some(1_796_303_100_000));
        let (limits, extra) = parse_usage(&json!({ "five_hour": { "utilization": 12.5, "resets_at": "1970-01-02T00:00:00+00:00" }, "seven_day": { "utilization": 40.0 }, "extra_usage": { "is_enabled": true, "utilization": 3.0 } }));
        assert_eq!(limits.len(), 2);
        assert_eq!((limits[0].label.as_str(), limits[0].percent, limits[0].resets_at), ("5-hour session", 12.5, Some(86_400_000)));
        assert_eq!(extra.as_deref(), Some("Extra usage on · 3%"));
        let (limits, _) = parse_usage(&json!({ "limits": [{ "kind": "weekly_scoped", "percent": 70, "scope": { "model": { "display_name": "Opus" } }, "severity": "warning" }] }));
        assert_eq!((limits[0].label.as_str(), limits[0].severity.as_str()), ("Weekly · Opus", "warning"));
    }

    #[test]
    fn a_voice_answer_needs_the_words_and_exactly_one_safe_prompt() {
        let safe = [("a", "permission", false)];
        assert_eq!(voice_choice("Approve Claude.", &safe), Some(Ok(("a", true))));
        assert_eq!(voice_choice("deny claude", &safe), Some(Ok(("a", false))));
        assert_eq!(voice_choice("open spotify", &safe), None);
        assert!(matches!(voice_choice("approve claude", &[]), Some(Err(_))));
        assert!(matches!(voice_choice("approve claude", &[("a", "permission", false), ("b", "permission", false)]), Some(Err(_))));
        assert!(matches!(voice_choice("approve claude", &[("a", "permission", true)]), Some(Err(_))));
        assert_eq!(voice_choice("deny claude", &[("a", "permission", true)]), Some(Ok(("a", false))));
        assert!(matches!(voice_choice("approve claude", &[("q", "question", false)]), Some(Err(_))));
    }

    #[test]
    fn an_answer_reaches_its_prompt_once() {
        let (sender, mut answer) = oneshot::channel();
        hub().pending.lock().unwrap().insert("a1".into(), Pending { session_id: "s".into(), tool: "Bash".into(), detail: "ls".into(), sender });
        assert!(decide("a1", Answer::Allow));
        assert_eq!(answer.try_recv(), Ok(Answer::Allow));
        assert!(!decide("a1", Answer::Deny), "a prompt is answered once");
    }

    #[test]
    fn going_on_at_the_pc_withdraws_only_its_own_card() {
        let mut add = |id: &str, tool: &str, detail: &str| {
            let (sender, answer) = oneshot::channel();
            hub().pending.lock().unwrap().insert(id.into(), Pending { session_id: "w".into(), tool: tool.into(), detail: detail.into(), sender });
            answer
        };
        let (mut ls, mut rm, mut reply) = (add("w1", "Bash", "ls"), add("w2", "Bash", "rm x"), add("w3", "", ""));
        withdraw("w", Some(("Bash", "ls")), true);
        assert!(ls.try_recv().is_err() && !decide("w1", Answer::Allow));
        withdraw("w", None, true);
        assert!(!decide("w2", Answer::Allow), "Stop withdraws every permission");
        assert!(decide("w3", Answer::Done), "but keeps the reply card");
        let _ = (rm.try_recv(), reply.try_recv());
    }

    #[test]
    fn only_a_clear_question_gets_buttons() {
        let one = json!({ "questions": [{ "question": "Which?", "header": "Pick", "multiSelect": false, "options": [{ "label": "A", "description": "first" }, { "label": "B" }] }] });
        let (text, choices) = answerable(&one).unwrap();
        assert_eq!((text.as_str(), choices.len(), choices[0].description.as_deref()), ("Which?", 2, Some("first")));
        assert!(question_text(&one).starts_with("Pick: Which?\n  • A — first"));
        assert!(answerable(&json!({ "questions": [{ "question": "x", "multiSelect": true, "options": [{ "label": "A" }] }] })).is_none());
        assert!(answerable(&json!({ "questions": [{ "question": "x", "options": [{ "label": "A" }, { "label": "A" }] }] })).is_none());
        assert!(answerable(&json!({ "questions": [{ "question": "x", "options": [{ "label": "A", "extra": 1 }] }] })).is_none());
        assert!(high_risk("Bash") && high_risk("mcp__x__y") && !high_risk("Read"));
        assert_eq!(title_of("mcp__github__create_issue"), "Use github › create_issue");
    }

    #[test]
    fn cards_show_what_a_step_writes() {
        let edit = detail_of("Edit", &json!({ "file_path": "/a/b.rs", "old_string": "secret old", "new_string": "fn x() {}" }));
        assert_eq!(edit, "/a/b.rs\n\nfn x() {}");
        assert!(detail_of("Write", &json!({ "file_path": "f", "content": "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n13\n14" })).ends_with("… (2 more lines)"));
    }

    #[test]
    fn conversations_read_messages_and_steps() {
        let lines = [
            r#"{"type":"user","timestamp":"1970-01-01T00:00:01Z","message":{"content":"fix it<system-reminder>x</system-reminder>"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"On it."}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"cd app && FOO=1 npm test -- --secret"}}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1"}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Done."},{"type":"tool_use","id":"t2","name":"Edit","input":{"file_path":"C:/code/main.rs"}}]}}"#,
            r#"{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"sub"}]}}"#,
            r#"{"type":"user","isMeta":true,"message":{"content":"meta"}}"#,
        ];
        let (messages, steps) = parse_conversation(lines.into_iter());
        assert_eq!(messages.iter().map(|message| (message.role, message.text.as_str())).collect::<Vec<_>>(), [("user", "fix it"), ("assistant", "On it.\n\nDone.")]);
        assert_eq!(messages[0].at, 1000);
        assert_eq!(steps.iter().map(|step| (step.detail.as_deref(), step.running)).collect::<Vec<_>>(), [(Some("npm"), false), (Some("main.rs"), true)]);
    }

    #[test]
    fn a_step_names_only_its_program() {
        assert_eq!(program("git status").as_deref(), Some("git"));
        assert_eq!(program("sudo /usr/bin/apt install x").as_deref(), Some("apt"));
        assert_eq!(program("cd \"a; secret ok\" && ls").as_deref(), Some("ls"));
        assert_eq!(program("\"secret\" arg"), None);
        assert_eq!(program("echo $(cat key)"), None);
        assert_eq!(program("time -f x ls"), None);
        assert_eq!(program("A=(x y) ls"), None);
        assert_eq!(step_detail("WebFetch", &json!({ "url": "https://user@docs.rs/path?q=1" })).as_deref(), Some("docs.rs"));
    }
}
