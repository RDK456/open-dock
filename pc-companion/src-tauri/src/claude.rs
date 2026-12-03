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
            let session = slot.get_or_insert_with(|| Session { id: id.to_owned(), project: String::new(), status, ask: None, updated: 0 });
            session.status = status;
            session.ask = ask;
            session.updated = now();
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

fn settings_path() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(PathBuf::from(home).join(".claude").join("settings.json"))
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
    fn an_answer_reaches_its_prompt_once() {
        let (sender, mut answer) = oneshot::channel();
        hub().pending.lock().unwrap().insert("a1".into(), sender);
        assert!(decide("a1", true));
        assert_eq!(answer.try_recv(), Ok(true));
        assert!(!decide("a1", false), "a prompt is answered once");
    }
}
