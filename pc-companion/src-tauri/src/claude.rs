//! Claude Code on the phone. Claude Code's HTTP hooks post its sessions' events to POST /claude-hook on the
//! connection server (this PC only, with a key of their own kept apart from the pairing key, since Claude's
//! settings file may be shared). The phone's Claude widget shows each session and answers permission prompts:
//! the hook waits for the phone while Claude Code shows its own prompt too, and whichever answers first wins.
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use rand::RngCore;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::{oneshot, watch};

use super::AppState;

/// Claude Code's hook gives up after 600 s; the phone gets a little less so the reply still lands.
const WAIT_FOR_PHONE: Duration = Duration::from_secs(590);
const HOOK_PATH: &str = "/claude-hook";
const EVENTS: &[&str] = &["SessionStart", "UserPromptSubmit", "PermissionRequest", "Stop", "SessionEnd"];

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub id: String,
    pub tool: String,
    pub detail: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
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
}

struct Hub {
    sessions: watch::Sender<Vec<Session>>,
    pending: Mutex<HashMap<String, oneshot::Sender<bool>>>,
}

fn hub() -> &'static Hub {
    static HUB: OnceLock<Hub> = OnceLock::new();
    HUB.get_or_init(|| Hub { sessions: watch::channel(Vec::new()).0, pending: Mutex::new(HashMap::new()) })
}

/// Phones follow this to redraw their Claude widgets.
pub fn subscribe() -> watch::Receiver<Vec<Session>> {
    hub().sessions.subscribe()
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or_default()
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
            let session = slot.get_or_insert_with(|| Session { id: id.to_owned(), project: String::new(), status, ask: None, updated: 0, started_at: at, turn_started_at: None, since: at, stats: Stats::default() });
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

/// The phone's answer to a permission prompt. False when the prompt is already gone.
pub fn decide(ask_id: &str, allow: bool) -> bool {
    let sender = hub().pending.lock().ok().and_then(|mut pending| pending.remove(ask_id));
    sender.is_some_and(|sender| sender.send(allow).is_ok())
}

/// Clears an open prompt when its request ends for any reason (answered, timed out, or Claude Code hung up
/// because someone answered at the PC).
struct OpenAsk {
    ask_id: String,
    session_id: String,
}

impl Drop for OpenAsk {
    fn drop(&mut self) {
        if let Ok(mut pending) = hub().pending.lock() {
            pending.remove(&self.ask_id);
        }
        let ask_id = self.ask_id.clone();
        update(&self.session_id, |slot| {
            if let Some(session) = slot.as_mut().filter(|session| session.ask.as_ref().is_some_and(|ask| ask.id == ask_id)) {
                session.status = "working";
                session.ask = None;
                session.updated = now();
            }
        });
    }
}

fn clip(text: &str, max: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max { flat } else { format!("{}…", flat.chars().take(max - 1).collect::<String>()) }
}

/// One line saying what Claude wants to do: the command, the file, or the address.
fn summary(tool: &str, input: &Value) -> String {
    let field = |name: &str| input.get(name).and_then(Value::as_str);
    let file = |path: &str| Path::new(path).file_name().and_then(|name| name.to_str()).unwrap_or(path).to_owned();
    let text = match tool {
        "Bash" | "PowerShell" => field("command").map(str::to_owned),
        "Edit" | "Write" | "Read" | "MultiEdit" | "NotebookEdit" => field("file_path").or(field("notebook_path")).map(file),
        "WebFetch" => field("url").map(str::to_owned),
        "WebSearch" => field("query").map(str::to_owned),
        _ => input.as_object().and_then(|fields| fields.values().find_map(Value::as_str)).map(str::to_owned),
    };
    clip(&text.unwrap_or_default(), 160)
}

fn project_of(cwd: &str) -> String {
    let name = Path::new(cwd.trim_end_matches(['/', '\\'])).file_name().and_then(|name| name.to_str()).unwrap_or(cwd);
    clip(name, 60)
}

fn key_path(state: &AppState) -> Option<PathBuf> {
    state.config_dir.read().ok()?.as_ref().map(|dir| dir.join("claude-hook-key"))
}

/// The hooks' key, made once and kept beside the app's other settings.
fn hook_key(state: &AppState) -> Option<String> {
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

/// POST /claude-hook: one Claude Code hook event.
pub async fn handle(State(state): State<Arc<AppState>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, body: String) -> Response {
    let bearer = headers.get("authorization").and_then(|value| value.to_str().ok()).and_then(|value| value.strip_prefix("Bearer "));
    let key = hook_key(&state);
    if !peer.ip().is_loopback() || key.is_none() || bearer != key.as_deref() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Ok(input) = serde_json::from_str::<Value>(&body) else { return StatusCode::BAD_REQUEST.into_response() };
    let text = |name: &str| input.get(name).and_then(Value::as_str).unwrap_or_default();
    let session_id = text("session_id");
    if session_id.is_empty() || session_id.len() > 100 {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let project = project_of(text("cwd"));
    // The model and tokens, read from the session's transcript off the async threads.
    if let Some(path) = transcript(text("transcript_path")) {
        let id = session_id.to_owned();
        tokio::task::spawn_blocking(move || {
            let stats = read_stats(&path);
            update(&id, |slot| if let Some(session) = slot.as_mut() { session.stats = stats; });
        });
    }
    match text("hook_event_name") {
        "SessionStart" | "Stop" => set(session_id, &project, Some("done"), None),
        "UserPromptSubmit" => set(session_id, &project, Some("working"), None),
        "SessionEnd" => set(session_id, "", None, None),
        "PermissionRequest" => {
            // With no phone connected nobody can answer here; Claude Code's own prompt carries on.
            if state.active_devices.load(std::sync::atomic::Ordering::Relaxed) == 0 {
                return StatusCode::OK.into_response();
            }
            let tool = clip(text("tool_name"), 60);
            let ask = Ask { id: format!("{:016x}", rand::random::<u64>()), detail: summary(&tool, input.get("tool_input").unwrap_or(&Value::Null)), tool };
            let (sender, answer) = oneshot::channel();
            if let Ok(mut pending) = hub().pending.lock() {
                pending.insert(ask.id.clone(), sender);
            }
            let _open = OpenAsk { ask_id: ask.id.clone(), session_id: session_id.to_owned() };
            set(session_id, &project, Some("waiting"), Some(ask));
            if let Ok(Ok(allow)) = tokio::time::timeout(WAIT_FOR_PHONE, answer).await {
                let decision = if allow { json!({ "behavior": "allow" }) } else { json!({ "behavior": "deny", "message": "Denied from the Open Dock phone." }) };
                return axum::Json(json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision } })).into_response();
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
    for line in lines {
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
    if seen.is_empty() && input + output == 0 {
        return Stats { last_tool: stats.last_tool, ..Stats::default() };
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
fn iso_ms(text: &str) -> Option<u64> {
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

fn now_ms() -> u64 {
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
            let timeout = if *event == "PermissionRequest" { 600 } else { 5 };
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

#[tauri::command]
pub fn set_claude_hooks(state: tauri::State<'_, Arc<AppState>>, enabled: bool) -> Result<(), String> {
    let path = settings_path().ok_or("Couldn't find your user folder")?;
    let mut settings = read_settings(&path)?;
    let key = if enabled { Some(hook_key(&state).ok_or("Couldn't save the hook key")?) } else { None };
    rewrite(&mut settings, key.as_deref())?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    // Written beside it and moved over, so a crash can't leave Claude Code with half a settings file.
    let text = serde_json::to_string_pretty(&settings).map_err(|error| error.to_string())?;
    let temp = path.with_extension("json.opendock-tmp");
    std::fs::write(&temp, text).map_err(|error| error.to_string())?;
    std::fs::rename(&temp, &path).map_err(|error| error.to_string())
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
    fn prompts_read_as_one_short_line() {
        assert_eq!(summary("Bash", &json!({ "command": "npm   test\n--watch" })), "npm test --watch");
        assert_eq!(summary("Edit", &json!({ "file_path": "C:\\code\\app\\main.rs" })), "main.rs");
        assert_eq!(project_of("/home/me/open-dock/"), "open-dock");
        assert!(summary("Bash", &json!({ "command": "x".repeat(400) })).chars().count() <= 160);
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
    fn an_answer_reaches_its_prompt_once() {
        let (sender, mut answer) = oneshot::channel();
        hub().pending.lock().unwrap().insert("a1".into(), sender);
        assert!(decide("a1", true));
        assert_eq!(answer.try_recv(), Ok(true));
        assert!(!decide("a1", false), "a prompt is answered once");
    }
}
