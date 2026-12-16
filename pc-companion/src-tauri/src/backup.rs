//! One-file backup of the decks on this PC (the shared deck and each phone's own), and restoring it.

use std::{fs, io::{Read, Write}, path::Path, sync::Arc};

/// The files a backup holds. Nothing else is read from or written to the config folder, so keys stay out.
fn deck_file(name: &str) -> bool {
    name == "deck-config.json"
        || name.strip_prefix("device-decks/").and_then(|rest| rest.strip_suffix(".json")).is_some_and(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c)))
}

fn write(config_dir: &Path, file: &Path) -> Result<(), String> {
    let failed = |_| "Could not write the backup file".to_owned();
    let mut names = vec!["deck-config.json".to_owned()];
    for entry in fs::read_dir(config_dir.join("device-decks")).into_iter().flatten().flatten() {
        let name = format!("device-decks/{}", entry.file_name().to_string_lossy());
        if deck_file(&name) {
            names.push(name);
        }
    }
    let mut zip = zip::ZipWriter::new(fs::File::create(file).map_err(failed)?);
    for name in names {
        let Ok(body) = fs::read(config_dir.join(&name)) else { continue };
        zip.start_file(name, zip::write::SimpleFileOptions::default()).map_err(|_| "Could not write the backup file".to_owned())?;
        zip.write_all(&body).map_err(failed)?;
    }
    zip.finish().map_err(|_| "Could not write the backup file".to_owned())?;
    Ok(())
}

/// Checks the whole backup first and only then writes it, so a bad file changes nothing. Returns how many decks.
fn read(file: &Path, config_dir: &Path) -> Result<usize, String> {
    let bad = || "That is not an Open Dock backup".to_owned();
    let mut zip = zip::ZipArchive::new(fs::File::open(file).map_err(|_| bad())?).map_err(|_| bad())?;
    let mut decks = Vec::new();
    for index in 0..zip.len() {
        let entry = zip.by_index(index).map_err(|_| bad())?;
        let name = entry.name().to_owned();
        if !deck_file(&name) || decks.len() >= 256 {
            return Err(bad());
        }
        let mut body = String::new();
        entry.take(64 * 1024 * 1024).read_to_string(&mut body).map_err(|_| bad())?;
        serde_json::from_str::<super::DeckConfig>(&body).map_err(|_| bad())?;
        decks.push((name, body));
    }
    if decks.is_empty() {
        return Err(bad());
    }
    let failed = |_| "Could not restore the backup".to_owned();
    fs::create_dir_all(config_dir.join("device-decks")).map_err(failed)?;
    for (name, body) in &decks {
        let target = config_dir.join(name);
        let temp = target.with_extension("restoring");
        fs::write(&temp, body).map_err(failed)?;
        fs::rename(&temp, &target).map_err(failed)?;
    }
    Ok(decks.len())
}

fn config_dir(state: &super::AppState) -> Result<std::path::PathBuf, String> {
    state.config_dir.read().ok().and_then(|dir| dir.clone()).ok_or_else(|| "Open Dock is still starting".to_owned())
}

/// Asks where to save and writes the backup there. False when the dialog was cancelled.
#[tauri::command]
pub async fn backup_setup(app: tauri::AppHandle, state: tauri::State<'_, Arc<super::AppState>>) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let dir = config_dir(&state)?;
    let Some(file) = app.dialog().file().add_filter("Open Dock backup", &["zip"]).set_file_name("open-dock-backup.zip").blocking_save_file() else { return Ok(false) };
    write(&dir, &file.into_path().map_err(|_| "Choose a file on this PC".to_owned())?)?;
    Ok(true)
}

/// Asks for a backup, restores it and restarts Open Dock so it loads the decks. False when the dialog was cancelled.
#[tauri::command]
pub async fn restore_setup(app: tauri::AppHandle, state: tauri::State<'_, Arc<super::AppState>>) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let dir = config_dir(&state)?;
    let Some(file) = app.dialog().file().add_filter("Open Dock backup", &["zip"]).blocking_pick_file() else { return Ok(false) };
    read(&file.into_path().map_err(|_| "Choose a file on this PC".to_owned())?, &dir)?;
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("opendock-backup-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("device-decks")).unwrap();
        dir
    }

    fn deck() -> String {
        serde_json::to_string(&super::super::default_deck_config()).unwrap()
    }

    #[test]
    fn a_backup_restores_the_shared_deck_and_each_phones_deck() {
        let (from, to) = (fresh("from"), fresh("to"));
        std::fs::write(from.join("deck-config.json"), deck()).unwrap();
        std::fs::write(from.join("device-decks/pixel.json"), deck()).unwrap();
        std::fs::write(from.join("pairing-token"), "secret").unwrap();
        let file = from.join("backup.zip");
        write(&from, &file).unwrap();
        assert_eq!(read(&file, &to).unwrap(), 2);
        assert_eq!(std::fs::read_to_string(to.join("deck-config.json")).unwrap(), deck());
        assert!(to.join("device-decks/pixel.json").exists());
        assert!(!to.join("pairing-token").exists());
    }

    #[test]
    fn a_damaged_or_hostile_backup_changes_nothing() {
        use std::io::Write;
        let to = fresh("bad");
        std::fs::write(to.join("deck-config.json"), "mine").unwrap();
        for (name, body) in [("deck-config.json", "not a deck".to_owned()), ("../escape.json", deck()), ("device-decks/../../x.json", deck())] {
            let file = to.join("in.zip");
            let mut zip = zip::ZipWriter::new(std::fs::File::create(&file).unwrap());
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
            zip.finish().unwrap();
            assert!(read(&file, &to).is_err(), "{name}");
            assert_eq!(std::fs::read_to_string(to.join("deck-config.json")).unwrap(), "mine");
        }
    }
}
