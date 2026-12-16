//! How often each deck key is pressed, for the "which keys do I never use" list in Settings.

use std::{collections::HashMap, path::Path, sync::{Arc, Mutex}};

static LOCK: Mutex<()> = Mutex::new(());

fn load(path: &Path) -> HashMap<String, u64> {
    std::fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn bump(path: &Path, id: &str) {
    let _guard = LOCK.lock();
    let mut counts = load(path);
    *counts.entry(id.to_owned()).or_default() += 1;
    let temp = path.with_extension("tmp");
    if std::fs::write(&temp, serde_json::to_vec(&counts).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&temp, path);
    }
}

pub(super) fn record(state: &super::AppState, id: &str) {
    let Some(dir) = state.config_dir.read().ok().and_then(|dir| dir.clone()) else { return };
    let id = id.to_owned();
    // Off the socket task: a key press never waits for the disk.
    std::thread::spawn(move || bump(&dir.join("key-usage.json"), &id));
}

#[derive(serde::Serialize)]
pub struct KeyUse {
    label: String,
    page: String,
    presses: u64,
}

/// Every key on the shared deck with its press count, least used first.
#[tauri::command]
pub fn key_usage(state: tauri::State<'_, Arc<super::AppState>>) -> Vec<KeyUse> {
    let Some(dir) = state.config_dir.read().ok().and_then(|dir| dir.clone()) else { return Vec::new() };
    let counts = load(&dir.join("key-usage.json"));
    let mut decks: Vec<super::DeckConfig> = super::get_deck_config(&state).into_iter().collect();
    if let Ok(phones) = state.device_decks.read() {
        decks.extend(phones.values().cloned());
    }
    let mut seen = std::collections::HashSet::new();
    let mut keys = Vec::new();
    for deck in &decks {
        for profile in &deck.profiles {
            for page in &profile.pages {
                for button in &page.buttons {
                    if seen.insert(button.id.clone()) {
                        keys.push(KeyUse { label: button.label.clone(), page: page.name.clone(), presses: counts.get(&button.id).copied().unwrap_or(0) });
                    }
                }
            }
        }
    }
    keys.sort_by_key(|key| key.presses);
    keys
}

#[cfg(test)]
mod tests {
    #[test]
    fn presses_add_up_across_saves() {
        let path = std::env::temp_dir().join(format!("opendock-usage-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&path);
        super::bump(&path, "mute");
        super::bump(&path, "mute");
        super::bump(&path, "lock");
        let counts = super::load(&path);
        assert_eq!((counts["mute"], counts["lock"]), (2, 1));
        std::fs::remove_file(&path).unwrap();
    }
}
