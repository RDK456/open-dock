//! Guest phones: a second pairing key that opens a connection which can only control media, and a log of what phones did.

use super::{AppState, ClientAction, MediaCommand};
use axum::extract::ws::{Message, WebSocket};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::Arc, time::Duration};

fn file(state: &AppState, name: &str) -> Option<PathBuf> {
    Some(state.config_dir.read().ok()?.clone()?.join(name))
}

pub(super) fn saved_key(state: &AppState) -> Option<String> {
    let key = std::fs::read_to_string(file(state, "guest-key")?).ok()?;
    Some(key.trim().to_owned())
}

fn matches_key(saved: Option<&str>, given: &str) -> bool {
    let Some(saved) = saved.filter(|key| key.len() == 64) else { return false };
    given.len() == saved.len() && given.bytes().zip(saved.bytes()).fold(0, |diff, (a, b)| diff | (a ^ b)) == 0
}

pub(super) fn is_guest(state: &AppState, token: &str) -> bool {
    matches_key(saved_key(state).as_deref(), token)
}

/// The only things a guest connection does. Anything else it sends is dropped.
fn command(message: &Value) -> Option<MediaCommand> {
    match message["type"].as_str()? {
        "invoke_media_command" => serde_json::from_value(message["command"].clone()).ok(),
        "invoke_button" => {
            let id = message["buttonId"].as_str()?;
            super::default_deck_config().profiles[0].pages[0].buttons.iter().find(|button| button.id == id).and_then(|button| match &button.action {
                super::DeckAction::Media { command } => Some(command.clone()),
                _ => None,
            })
        }
        _ => None,
    }
}

async fn send(socket: &mut WebSocket, message: Value) -> bool {
    socket.send(Message::Text(message.to_string().into())).await.is_ok()
}

/// A guest's whole connection: the six media keys and whether something is playing. No deck, clipboard, screens or files.
pub(super) async fn serve(mut socket: WebSocket, state: Arc<AppState>, protocol: u32) {
    let (mut profile, mut page) = (String::new(), String::new());
    let deck = super::device_deck_snapshot(protocol, &super::default_deck_config(), false, &mut profile, &mut page);
    if !send(&mut socket, json!({ "type": "ready", "name": super::pc_name(&state), "encryption": true })).await || !send(&mut socket, deck).await {
        return;
    }
    let key = saved_key(&state);
    let mut tick = tokio::time::interval(Duration::from_secs(2));
    loop {
        let message = tokio::select! {
            _ = tick.tick() => {
                // Turning guest access off, or making a new code, ends the visit.
                if saved_key(&state) != key {
                    return;
                }
                let playback = super::current_playback_state().await;
                if !send(&mut socket, json!({ "type": "playback_state", "state": playback })).await {
                    return;
                }
                continue;
            }
            message = socket.recv() => message,
        };
        let text = match message {
            Some(Ok(Message::Text(text))) => text,
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
            _ => return,
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
        let Some(id) = value["requestId"].as_str().map(str::to_owned) else { continue };
        let ok = saved_key(&state) == key && command(&value).is_some_and(|command| super::run_action(ClientAction::Media { command }).is_ok());
        if ok {
            note(&state, "Guest", "media control");
        }
        if !send(&mut socket, json!({ "type": "action_result", "requestId": id, "ok": ok, "reason": "control_failed" })).await {
            return;
        }
    }
}

fn append(path: &Path, line: &str, limit: usize) {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK.lock();
    let mut text = std::fs::read_to_string(path).unwrap_or_default();
    text.push_str(line);
    text.push('\n');
    if text.len() > limit {
        let from = (text.len() - limit..text.len()).find(|at| text.as_bytes()[at - 1] == b'\n').unwrap_or(text.len());
        text.drain(..from);
    }
    let _ = std::fs::write(path, text);
}

fn note(state: &AppState, who: &str, what: &str) {
    let Some(path) = file(state, "phone-actions.log") else { return };
    let clean = |text: &str| text.replace(['\t', '\r', '\n'], " ");
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |t| t.as_secs());
    let line = format!("{at}\t{}\t{}", clean(who), clean(what));
    std::thread::spawn(move || append(&path, &line, 128 * 1024));
}

/// Logs a key press by the phone's name and the key's label, never what the key types or opens.
pub(super) fn note_button(state: &AppState, device_id: &str, button_id: &str) {
    let who = state.known_devices.read().ok().and_then(|known| known.get(device_id).cloned()).unwrap_or_else(|| "Phone".to_owned());
    let label = super::device_config(state, device_id).and_then(|deck| {
        deck.profiles.iter().flat_map(|profile| &profile.pages).flat_map(|page| &page.buttons).find(|button| button.id == button_id).map(|button| button.label.clone())
    });
    note(state, &who, label.as_deref().unwrap_or("a key"));
}

#[tauri::command]
pub fn guest_key(state: tauri::State<'_, Arc<AppState>>) -> Option<String> {
    saved_key(&state)
}

#[tauri::command]
pub fn set_guest_access(state: tauri::State<'_, Arc<AppState>>, on: bool) -> Result<Option<String>, String> {
    let path = file(&state, "guest-key").ok_or("Open Dock is still starting")?;
    if !on {
        return match std::fs::remove_file(&path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err("Could not turn guest access off".into()),
            _ => Ok(None),
        };
    }
    let key = super::create_pairing_key();
    super::save_pairing_key(&path, &key)?;
    Ok(Some(key))
}

/// The newest things phones did, newest first: unix seconds, phone, action, separated by tabs.
#[tauri::command]
pub fn phone_actions(state: tauri::State<'_, Arc<AppState>>) -> Vec<String> {
    let text = file(&state, "phone-actions.log").and_then(|path| std::fs::read_to_string(path).ok()).unwrap_or_default();
    text.lines().rev().take(100).map(str::to_owned).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allowed(json: &str) -> bool {
        command(&serde_json::from_str(json).unwrap()).is_some()
    }

    #[test]
    fn a_guest_can_only_control_media() {
        assert!(allowed(r#"{"type":"invoke_media_command","requestId":"a","command":"play_pause"}"#));
        assert!(allowed(r#"{"type":"invoke_button","requestId":"a","revision":1,"buttonId":"mute"}"#));
        for message in [
            r#"{"type":"invoke_button","requestId":"a","revision":1,"buttonId":"open-terminal"}"#,
            r#"{"type":"edit_button","requestId":"a"}"#,
            r#"{"type":"clipboard_subscribe","on":true}"#,
            r#"{"type":"pointer","event":{}}"#,
            r#"{"type":"list_windows","requestId":"a"}"#,
            r#"{"type":"invoke_media_command","requestId":"a","command":"format_disk"}"#,
        ] {
            assert!(!allowed(message), "{message}");
        }
    }

    #[test]
    fn a_guest_key_must_be_set_and_match() {
        let key = "a".repeat(64);
        assert!(matches_key(Some(&key), &key));
        assert!(!matches_key(None, &key));
        assert!(!matches_key(None, ""));
        assert!(!matches_key(Some(""), ""));
        assert!(!matches_key(Some(&key), &"b".repeat(64)));
    }

    #[test]
    fn the_log_keeps_the_newest_lines() {
        let path = std::env::temp_dir().join(format!("opendock-audit-{}.log", std::process::id()));
        let _ = std::fs::remove_file(&path);
        for n in 0..30 {
            append(&path, &format!("line {n}"), 200);
        }
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.len() < 400 && text.ends_with("line 29\n") && !text.contains("line 0\n"));
        std::fs::remove_file(&path).unwrap();
    }
}
