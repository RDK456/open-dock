//! The other AI coding agents on the phone: Codex, Cursor, OpenCode, Pi (and Gentle Shell), Grok and Antigravity
//! sessions, their quotas (and CodexBar's), llama-swap, and permission cards from Codex's, Cursor's and Pi's hooks and
//! OpenCode's queue. Every part is off until turned on in the PC app, and nothing is read while no phone is connected.
//! Sign-ins are only read, never refreshed, and each goes only to its own provider (or to the agent's own service on
//! this PC).
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::watch;

use super::AppState;

pub mod hooks;
mod llama;
mod opencode;
mod quotas;
mod sessions;

pub use hooks::{codex_hook, cursor_hook, pi_hook, refresh_hooks};

/// One running session of another agent, as the phone's AI sessions design shows it. Times are ms since 1970.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub id: String,
    pub tool: &'static str,
    pub name: String,
    pub project: String,
    /// "busy", "waiting" or "idle".
    pub status: &'static str,
    pub since: u64,
    pub started_at: u64,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub total_tokens: Option<u64>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cached_input_tokens: Option<u64>,
    pub reasoning_tokens: Option<u64>,
    pub last_input_tokens: Option<u64>,
    pub context_window: Option<u64>,
    pub turn_started_at: Option<u64>,
    /// How the last turn ended: "completed", "aborted" or "failed".
    pub outcome: Option<&'static str>,
    pub last_tool: Option<String>,
    /// Only with Share titles on.
    pub title: Option<String>,
}

/// The switches, each off until turned on in the PC app.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    /// Agents whose sessions the phone shows: codex, cursor, opencode, pi, gentle-shell, grok, antigravity.
    pub sessions: Vec<String>,
    /// Chat titles of OpenCode, Pi and Antigravity sessions, which often come from your first prompt.
    pub share_titles: bool,
    /// Quotas the phone shows: codex, codexbar, grok, antigravity.
    pub quotas: Vec<String>,
    /// Codex's account-wide quota from its CLI's app-server, not only the last session's log.
    pub codex_live: bool,
    /// CodexBar's 30-day cost overview.
    pub cost: bool,
    /// OpenCode's permission requests and questions as phone cards.
    pub opencode_approvals: bool,
    /// The llama-swap server; empty polls nothing.
    pub llama_swap_url: String,
}

impl Prefs {
    pub fn session(&self, tool: &str) -> bool {
        self.sessions.iter().any(|on| on == tool)
    }
    pub fn quota(&self, id: &str) -> bool {
        self.quotas.iter().any(|on| on == id)
    }
}

/// Everything the phone gets in one message.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub sessions: Vec<AgentSession>,
    pub quotas: Vec<quotas::Provider>,
    pub cost: Option<quotas::Overview>,
    pub llama: Option<llama::Snapshot>,
}

fn hub() -> &'static watch::Sender<View> {
    static HUB: OnceLock<watch::Sender<View>> = OnceLock::new();
    HUB.get_or_init(|| watch::channel(View::default()).0)
}

/// Phones follow this; the first call starts the readers.
pub fn subscribe(state: &Arc<AppState>) -> watch::Receiver<View> {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        tokio::spawn(poll(state.clone()));
        tokio::spawn(opencode::approvals(state.clone()));
        tokio::spawn(llama::events(state.clone()));
    });
    hub().subscribe()
}

fn prefs_path(state: &AppState) -> Option<PathBuf> {
    state.config_dir.read().ok()?.as_ref().map(|dir| dir.join("ai-agents.json"))
}

pub fn prefs(state: &AppState) -> Prefs {
    prefs_path(state).and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

#[tauri::command]
pub fn get_agent_prefs(state: tauri::State<'_, Arc<AppState>>) -> Prefs {
    prefs(&state)
}

#[tauri::command]
pub fn set_agent_prefs(state: tauri::State<'_, Arc<AppState>>, prefs: Prefs) -> Result<(), String> {
    let path = prefs_path(&state).ok_or("Settings folder isn't ready yet")?;
    std::fs::write(path, serde_json::to_vec_pretty(&prefs).map_err(|error| error.to_string())?).map_err(|error| error.to_string())
}

fn phones(state: &AppState) -> bool {
    state.active_devices.load(std::sync::atomic::Ordering::Relaxed) > 0
}

async fn poll(state: Arc<AppState>) {
    let readers = Arc::new(Mutex::new(sessions::Readers::default()));
    let mut quotas = quotas::Quotas::default();
    let mut llama = llama::Poller::default();
    let client = reqwest::Client::builder().timeout(Duration::from_secs(5)).no_proxy().user_agent("Open Dock").build().ok();
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if !phones(&state) {
            continue;
        }
        let prefs = prefs(&state);
        let reader = readers.clone();
        let read_prefs = prefs.clone();
        let mut list = tokio::task::spawn_blocking(move || reader.lock().map(|mut readers| readers.read(&read_prefs)).unwrap_or_default()).await.unwrap_or_default();
        if let (true, Some(client)) = (prefs.session("opencode"), &client) {
            list.extend(opencode::sessions(client, prefs.share_titles).await);
        }
        list.sort_by(|a, b| b.since.cmp(&a.since));
        list.truncate(60);
        quotas.tick(&prefs).await;
        let llama_view = llama.tick(&prefs).await;
        let view = View { sessions: list, quotas: quotas.snapshot(&prefs, now()), cost: quotas.overview(&prefs, now()), llama: llama_view };
        hub().send_if_modified(|old| if *old == view { false } else { *old = view; true });
    }
}

fn now() -> u64 {
    crate::claude::now_ms()
}

pub(crate) fn home() -> PathBuf {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap_or_default()
}

/// A file's write time (ms), length and creation time (ms, or the write time where the system has none).
pub(crate) fn stamp(path: &Path) -> Option<(u64, u64, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let ms = |time: std::io::Result<std::time::SystemTime>| time.ok()?.duration_since(std::time::UNIX_EPOCH).ok().map(|since| since.as_millis() as u64);
    let modified = ms(meta.modified())?;
    Some((modified, meta.len(), ms(meta.created()).unwrap_or(modified)))
}

pub(crate) fn str_of<'a>(value: &'a Value, name: &str) -> Option<&'a str> {
    value.get(name).and_then(Value::as_str)
}

pub(crate) fn u64_of(value: &Value, name: &str) -> Option<u64> {
    value.get(name).and_then(Value::as_u64)
}

pub(crate) fn f64_of(value: &Value, name: &str) -> Option<f64> {
    value.get(name).and_then(Value::as_f64).filter(|number| number.is_finite())
}

/// The last folder of a path, either slash.
pub(crate) fn folder_name(path: &str) -> String {
    path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or_default().to_owned()
}

/// A name from a file (model, tool, folder) cut to `max` characters, or None when it is empty or carries control
/// or formatting characters.
pub(crate) fn label(raw: Option<&str>, max: usize) -> Option<String> {
    let raw = raw?.trim();
    if raw.is_empty() || raw.chars().any(|ch| ch.is_control() || matches!(ch, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{FEFF}')) {
        return None;
    }
    Some(raw.chars().take(max).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helpers() {
        assert_eq!(folder_name("C:\\code\\Deck\\"), "Deck");
        assert_eq!(folder_name("/home/me/app"), "app");
        assert_eq!(label(Some(" gpt-5 "), 80).as_deref(), Some("gpt-5"));
        assert_eq!(label(Some("a\u{202E}b"), 80), None);
        let prefs = Prefs { sessions: vec!["codex".into()], ..Prefs::default() };
        assert!(prefs.session("codex") && !prefs.session("cursor"));
    }
}
