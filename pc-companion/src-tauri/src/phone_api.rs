//! What a paired phone can ask for over plain HTTP, without the deck's WebSocket: files from the share sheet and
//! the Quick Settings tiles. Every request carries the pairing key as a bearer token.

use super::{remote, AppState, ClientAction, MediaCommand};
use axum::{body::Body, extract::{Query, State}, http::{HeaderMap, StatusCode}, response::{IntoResponse, Response}};
use futures_util::StreamExt;
use std::{path::{Path, PathBuf}, sync::Arc};
use tokio::io::AsyncWriteExt;

/// "Find my phone": every connected phone listens here and rings when something is sent.
pub fn rings() -> &'static tokio::sync::broadcast::Sender<String> {
    static RINGS: std::sync::OnceLock<tokio::sync::broadcast::Sender<String>> = std::sync::OnceLock::new();
    RINGS.get_or_init(|| tokio::sync::broadcast::channel(4).0)
}

/// Rings every connected phone and says how many there were.
#[tauri::command]
pub fn ring_phones() -> usize {
    rings().send(r#"{"type":"ring"}"#.to_owned()).unwrap_or(0)
}

/// A notification from the phone, shown under Connections on this PC.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    key: String,
    app: String,
    title: String,
    text: String,
    #[serde(default)]
    can_reply: bool,
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Reply {
    key: String,
    text: String,
}

// Kept in memory only: notifications are private, so nothing is written to disk.
#[derive(Default)]
struct Inbox {
    notes: Vec<Note>,
    replies: Vec<Reply>,
}

impl Inbox {
    fn add(&mut self, note: Note) {
        self.notes.retain(|old| old.key != note.key);
        self.notes.insert(0, note);
        self.notes.truncate(50);
    }

    fn reply(&mut self, key: &str, text: &str) -> bool {
        let text = text.trim();
        if text.is_empty() || !self.notes.iter().any(|note| note.key == key && note.can_reply) {
            return false;
        }
        self.replies.push(Reply { key: key.to_owned(), text: text.to_owned() });
        true
    }

    fn take_replies(&mut self) -> Vec<Reply> {
        std::mem::take(&mut self.replies)
    }
}

fn inbox() -> std::sync::MutexGuard<'static, Inbox> {
    static INBOX: std::sync::OnceLock<std::sync::Mutex<Inbox>> = std::sync::OnceLock::new();
    INBOX.get_or_init(Default::default).lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// POST /phone/notification with a [`Note`] as JSON.
pub async fn notification(State(state): State<Arc<AppState>>, headers: HeaderMap, axum::Json(note): axum::Json<Note>) -> Response {
    if !paired(&state, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    inbox().add(note);
    StatusCode::NO_CONTENT.into_response()
}

/// GET /phone/replies waits up to 25 seconds for something typed on the PC, so the phone does not poll in a loop.
pub async fn replies(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    if !paired(&state, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    for _ in 0..50 {
        let waiting = inbox().take_replies();
        if !waiting.is_empty() {
            return axum::Json(waiting).into_response();
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    axum::Json(Vec::<Reply>::new()).into_response()
}

/// GET /phone/keys: the first keys of the shared deck's open page, for the phone's home-screen widget. Names only.
pub async fn keys(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    if !paired(&state, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(deck) = super::read_deck(&state, "") else { return StatusCode::SERVICE_UNAVAILABLE.into_response() };
    let page = deck.profiles.iter().find(|profile| profile.id == deck.active_profile_id).and_then(|profile| profile.pages.iter().find(|page| page.id == profile.active_page_id));
    let keys: Vec<serde_json::Value> = page.into_iter().flat_map(|page| &page.buttons)
        .filter(|button| !matches!(button.action, super::DeckAction::OpenFolder { .. } | super::DeckAction::SelectPage { .. } | super::DeckAction::SelectProfile { .. }))
        .take(6)
        .map(|button| serde_json::json!({ "id": button.id, "label": button.label }))
        .collect();
    axum::Json(keys).into_response()
}

#[derive(serde::Deserialize)]
pub struct KeyQuery {
    id: String,
}

/// POST /phone/key?id=: presses one of those keys.
pub async fn key(State(state): State<Arc<AppState>>, headers: HeaderMap, Query(query): Query<KeyQuery>) -> Response {
    if !paired(&state, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(deck) = super::read_deck(&state, "") else { return StatusCode::SERVICE_UNAVAILABLE.into_response() };
    let done = tokio::task::spawn_blocking(move || {
        super::invoke_button(&state, "", deck.revision, &query.id, false, false, &mut String::new(), &mut String::new())
    }).await;
    match done {
        Ok(Ok(_)) => StatusCode::NO_CONTENT.into_response(),
        _ => StatusCode::UNPROCESSABLE_ENTITY.into_response(),
    }
}

#[tauri::command]
pub fn phone_notifications() -> Vec<Note> {
    inbox().notes.clone()
}

#[tauri::command]
pub fn phone_reply(key: String, text: String) -> Result<(), String> {
    if inbox().reply(&key, &text) { Ok(()) } else { Err("That notification can't be replied to any more.".into()) }
}

#[tauri::command]
pub fn clear_phone_notifications() {
    inbox().notes.clear();
}

const MAX_FILE: u64 = 2 * 1024 * 1024 * 1024;

fn allowed(header: Option<&str>, key: &str) -> bool {
    let Some(given) = header.and_then(|value| value.strip_prefix("Bearer ")) else { return false };
    // Compares every byte, so the time taken says nothing about how much of the key was right.
    !key.is_empty() && given.len() == key.len() && given.bytes().zip(key.bytes()).fold(0, |diff, (a, b)| diff | (a ^ b)) == 0
}

fn paired(state: &AppState, headers: &HeaderMap) -> bool {
    let key = state.token.read().map(|key| key.clone()).unwrap_or_default();
    allowed(headers.get("authorization").and_then(|value| value.to_str().ok()), &key)
}

/// The last part of the name a phone sent, without anything Windows refuses or treats specially.
fn safe_name(sent: &str) -> String {
    let last = sent.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = last.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).take(180).collect();
    let clean = clean.trim_matches([' ', '.']);
    if clean.is_empty() {
        return "file".into();
    }
    let stem = clean.split('.').next().unwrap_or_default().to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.ends_with(|c: char| c.is_ascii_digit()));
    if device { format!("_{clean}") } else { clean.to_owned() }
}

fn free_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem, format!(".{extension}")),
        _ => (name, String::new()),
    };
    (2..).map(|n| dir.join(format!("{stem} ({n}){extension}"))).find(|path| !path.exists()).unwrap()
}

#[derive(serde::Deserialize)]
pub struct FileQuery {
    name: String,
}

/// POST /phone/file?name=photo.jpg saves the body into Downloads/Open Dock.
pub async fn file(State(state): State<Arc<AppState>>, Query(query): Query<FileQuery>, headers: HeaderMap, body: Body) -> Response {
    if !paired(&state, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) else { return StatusCode::INTERNAL_SERVER_ERROR.into_response() };
    let dir = PathBuf::from(home).join("Downloads").join("Open Dock");
    if tokio::fs::create_dir_all(&dir).await.is_err() {
        return StatusCode::INSUFFICIENT_STORAGE.into_response();
    }
    // Written under a temporary name, so a transfer that stops half way never looks finished.
    let part = dir.join(format!(".{:016x}.part", rand::random::<u64>()));
    let Ok(mut out) = tokio::fs::File::create(&part).await else { return StatusCode::INSUFFICIENT_STORAGE.into_response() };
    let mut stream = body.into_data_stream();
    let mut size = 0u64;
    let mut failed = None;
    while let Some(chunk) = stream.next().await {
        let Ok(chunk) = chunk else { failed = Some(StatusCode::BAD_REQUEST); break };
        size += chunk.len() as u64;
        if size > MAX_FILE {
            failed = Some(StatusCode::PAYLOAD_TOO_LARGE);
            break;
        }
        if out.write_all(&chunk).await.is_err() {
            failed = Some(StatusCode::INSUFFICIENT_STORAGE);
            break;
        }
    }
    if failed.is_none() && out.flush().await.is_err() {
        failed = Some(StatusCode::INSUFFICIENT_STORAGE);
    }
    drop(out);
    let target = free_path(&dir, &safe_name(&query.name));
    if failed.is_none() && tokio::fs::rename(&part, &target).await.is_err() {
        failed = Some(StatusCode::INSUFFICIENT_STORAGE);
    }
    if let Some(status) = failed {
        let _ = tokio::fs::remove_file(&part).await;
        return status.into_response();
    }
    StatusCode::CREATED.into_response()
}

#[derive(serde::Deserialize)]
pub struct ActionQuery {
    run: String,
}

/// POST /phone/action?run=lock|mute|mic|mic_off|mic_on, for the phone's Quick Settings tiles.
pub async fn action(State(state): State<Arc<AppState>>, Query(query): Query<ActionQuery>, headers: HeaderMap) -> Response {
    if !paired(&state, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let run: fn() -> Result<(), String> = match query.run.as_str() {
        "lock" => || remote::run_system_command(remote::SystemCommand::Lock),
        "mute" => || super::run_action(ClientAction::Media { command: MediaCommand::Mute }),
        "mic" => || remote::run_system_command(remote::SystemCommand::MicMute),
        "mic_off" => || super::app_volume::set_mic_muted(true),
        "mic_on" => || super::app_volume::set_mic_muted(false),
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    match tokio::task::spawn_blocking(run).await {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(key: &str, text: &str) -> Note {
        Note { key: key.into(), app: "Chat".into(), title: "Asha".into(), text: text.into(), can_reply: true }
    }

    #[test]
    fn an_updated_notification_replaces_itself_and_the_list_is_capped() {
        let mut inbox = Inbox::default();
        inbox.add(note("a", "hi"));
        inbox.add(note("a", "hi again"));
        assert_eq!(inbox.notes.len(), 1);
        assert_eq!(inbox.notes[0].text, "hi again");
        for n in 0..80 {
            inbox.add(note(&n.to_string(), "x"));
        }
        assert_eq!(inbox.notes.len(), 50);
        assert_eq!(inbox.notes[0].key, "79");
    }

    #[test]
    fn a_reply_is_handed_over_once_and_only_for_a_known_notification() {
        let mut inbox = Inbox::default();
        inbox.add(note("a", "hi"));
        assert!(!inbox.reply("unknown", "nope"));
        assert!(!inbox.reply("a", "   "));
        assert!(inbox.reply("a", "on my way"));
        assert_eq!(inbox.take_replies(), vec![Reply { key: "a".into(), text: "on my way".into() }]);
        assert!(inbox.take_replies().is_empty());
    }

    #[test]
    fn only_the_pairing_key_is_allowed() {
        assert!(allowed(Some("Bearer secret"), "secret"));
        assert!(!allowed(Some("Bearer wrong"), "secret"));
        assert!(!allowed(Some("secret"), "secret"));
        assert!(!allowed(None, "secret"));
        assert!(!allowed(Some("Bearer "), ""));
    }

    #[test]
    fn a_name_from_the_phone_stays_inside_the_folder() {
        assert_eq!(safe_name("photo 1.jpg"), "photo 1.jpg");
        assert_eq!(safe_name("..\\..\\evil.exe"), "evil.exe");
        assert_eq!(safe_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_name("C:\\x\\a:b?.txt"), "a_b_.txt");
        assert_eq!(safe_name(".."), "file");
        assert_eq!(safe_name("CON.txt"), "_CON.txt");
        assert_eq!(safe_name(""), "file");
    }

    #[test]
    fn a_taken_name_gets_a_number() {
        let dir = std::env::temp_dir().join(format!("opendock-drop-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), b"old").unwrap();
        assert_eq!(free_path(&dir, "a.txt"), dir.join("a (2).txt"));
        assert_eq!(free_path(&dir, "b.txt"), dir.join("b.txt"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
