//! Reads an Elgato Stream Deck export (.streamDeckProfile, a zip of JSON pages and key pictures) as an Open Dock
//! profile. Nothing is run or written here: the editor adds the result the way it adds any shared profile.

use base64::Engine;
use serde_json::{json, Value};
use std::{collections::{BTreeSet, HashMap}, io::Read, path::Path};

const MAX_MANIFEST: u64 = 2 * 1024 * 1024;
const MAX_PICTURE: u64 = 1024 * 1024;
const MAX_ENTRIES: usize = 5_000;
const NOT_A_PROFILE: &str = "That is not a Stream Deck profile. In Stream Deck, open Preferences › Profiles and export one.";

#[derive(serde::Serialize)]
pub(crate) struct Imported {
    profile: Value,
    /// Names of the keys Open Dock has no match for.
    skipped: Vec<String>,
}

struct Source {
    key: String,
    dir: String,
    name: String,
    actions: serde_json::Map<String, Value>,
}

/// Stream Deck's folder name for a page id: base32hex without the letter U, and a Z at the end.
fn folder_key(id: &str) -> String {
    let id = id.trim().to_lowercase();
    let hex: String = id.chars().filter(|c| *c != '-').collect();
    let Some(number) = (hex.len() == 32).then(|| u128::from_str_radix(&hex, 16).ok()).flatten() else { return id };
    let digit = |at: u32| match at {
        25 => (number << 2) & 31,
        at => (number >> (123 - 5 * at)) & 31,
    };
    (0..26).map(|at| b"0123456789abcdefghijklmnopqrstvw"[digit(at) as usize] as char).chain(Some('z')).collect()
}

/// A key's name in Open Dock for a Windows virtual-key code.
fn key_name(code: i64) -> Option<String> {
    Some(match code {
        0x30..=0x39 | 0x41..=0x5A => char::from(code as u8).to_string(),
        0x60..=0x69 => char::from(b'0' + (code - 0x60) as u8).to_string(),
        0x70..=0x87 => format!("F{}", code - 0x6F),
        0x08 => "BACKSPACE".into(),
        0x09 => "TAB".into(),
        0x0D => "ENTER".into(),
        0x1B => "ESCAPE".into(),
        0x20 => "SPACE".into(),
        0x21 => "PAGE_UP".into(),
        0x22 => "PAGE_DOWN".into(),
        0x23 => "END".into(),
        0x24 => "HOME".into(),
        0x25 => "LEFT".into(),
        0x26 => "UP".into(),
        0x27 => "RIGHT".into(),
        0x28 => "DOWN".into(),
        0x2E => "DELETE".into(),
        0xBB => "=".into(),
        0xBC => ",".into(),
        0xBD => "-".into(),
        0xBE => ".".into(),
        0xBF => "/".into(),
        _ => return None,
    })
}

fn media(command: &str) -> Value {
    json!({ "type": "media", "command": command })
}

fn hotkey(settings: &Value) -> Option<Value> {
    let key = settings["Hotkeys"].as_array()?.iter().find(|key| key["VKeyCode"].as_i64().is_some_and(|code| code > 0 && code < 256))?;
    let code = key["VKeyCode"].as_i64()?;
    let command = match code {
        0xAD => "mute",
        0xAE => "volume_down",
        0xAF => "volume_up",
        0xB0 => "next_track",
        0xB1 => "previous_track",
        0xB3 => "play_pause",
        _ => "",
    };
    if !command.is_empty() {
        return Some(media(command));
    }
    let mut keys: Vec<String> = [("KeyCtrl", "CTRL"), ("KeyOption", "ALT"), ("KeyShift", "SHIFT"), ("KeyCmd", "META")]
        .iter()
        .filter(|(held, _)| key[*held] == true)
        .map(|(_, name)| (*name).to_owned())
        .collect();
    keys.push(key_name(code)?);
    Some(json!({ "type": "hotkey", "keys": keys }))
}

/// The program of a command line such as `"C:\App\app.exe" --flag`; Open Dock starts programs without arguments.
fn program(line: &str) -> &str {
    let line = line.trim();
    line.strip_prefix('"').and_then(|rest| rest.split('"').next()).unwrap_or(line)
}

/// The Open Dock action a Stream Deck key stands for. Pages and folders are handled by the caller.
fn action(key: &Value) -> Option<Value> {
    let settings = &key["Settings"];
    let text = |name: &str| settings[name].as_str().unwrap_or_default().to_owned();
    let found = match key["UUID"].as_str()?.strip_prefix("com.elgato.streamdeck.")? {
        "system.hotkey" | "system.hotkeyswitch" => hotkey(settings)?,
        "system.website" => {
            let url = text("path").trim().to_owned();
            json!({ "type": "open_url", "url": if url.contains("://") { url } else { format!("https://{url}") } })
        }
        "system.text" => json!({ "type": "type_text", "text": text("pastedText").replace("\r\n", "\n") + if settings["isSendingEnter"] == true { "\n" } else { "" } }),
        "system.open" | "system.openapp" => {
            let line = [text("path"), text("exec"), text("app_path")].into_iter().find(|line| !line.trim().is_empty())?;
            let path = program(&line);
            let ending = Path::new(path).extension().and_then(|ending| ending.to_str()).unwrap_or_default().to_lowercase();
            if ["exe", "lnk", "app"].contains(&ending.as_str()) { json!({ "type": "launch_app", "app": path }) } else { json!({ "type": "launch_file", "path": path }) }
        }
        "system.multimedia" => media(["previous_track", "play_pause", "next_track", "play_pause", "mute", "volume_up", "volume_down"].get(settings["actionIdx"].as_u64().unwrap_or(1) as usize)?),
        "multiactions.routine" | "multiactions.routine2" => {
            let parts = key["Actions"].as_array().or(settings["Routine"].as_array())?;
            // Newer exports wrap the steps once more, as [{ "Actions": [steps] }].
            let parts: Vec<&Value> = parts.iter().flat_map(|part| part["Actions"].as_array().map_or_else(|| vec![part], |steps| steps.iter().collect())).collect();
            let steps: Option<Vec<Value>> = parts.into_iter().map(|part| match part["UUID"].as_str()? {
                "com.elgato.streamdeck.multiactions.delay" => Some(json!({ "type": "delay", "ms": part["Settings"]["delay"].as_u64().unwrap_or(1000).clamp(50, 5_000) })),
                "com.elgato.streamdeck.multiactions.routine" | "com.elgato.streamdeck.multiactions.routine2" => None,
                _ => action(part),
            }).collect();
            json!({ "type": "sequence", "steps": steps? })
        }
        _ => return None,
    };
    let checked: super::DeckAction = serde_json::from_value(found.clone()).ok()?;
    super::validate_action(&checked).ok().map(|()| found)
}

fn clip(text: &str, max: usize) -> String {
    let mut out = String::new();
    for c in text.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()) {
        if out.len() + c.len_utf8() > max {
            break;
        }
        out.push(c);
    }
    out.trim().to_owned()
}

fn unique(name: &str, taken: &mut BTreeSet<String>) -> String {
    let base = clip(name, 24);
    let base = if base.is_empty() { "Page".to_owned() } else { base };
    let mut name = base.clone();
    let mut number = 2;
    while !taken.insert(name.to_lowercase()) {
        name = format!("{} {number}", clip(&base, 20));
        number += 1;
    }
    name
}

/// What the keys of one page became.
struct Keys {
    rows: u8,
    columns: u8,
    buttons: Vec<Value>,
}

struct Reader {
    sources: Vec<Source>,
    pictures: HashMap<String, Vec<u8>>,
    /// Source pages shown as pages, in order; page `n` has the id `page-n`.
    pages: Vec<usize>,
    skipped: BTreeSet<String>,
}

impl Reader {
    fn find(&self, id: &str) -> Option<usize> {
        let (plain, folder) = (id.trim().to_lowercase(), folder_key(id));
        self.sources.iter().position(|source| source.key == plain || source.key == folder)
    }

    fn page_id(&mut self, source: usize) -> String {
        let at = self.pages.iter().position(|page| *page == source).unwrap_or_else(|| {
            self.pages.push(source);
            self.pages.len() - 1
        });
        format!("page-{at}")
    }

    /// One page's keys. With `folders`, a key that opens a child page becomes a folder; inside a folder it links to a page.
    fn keys(&mut self, source: usize, mut folders: Option<&mut Vec<Value>>) -> Keys {
        let (dir, entries) = (self.sources[source].dir.clone(), self.sources[source].actions.clone());
        let mut cells: Vec<(usize, usize, Value)> = entries.into_iter().filter_map(|(at, key)| {
            let (column, row) = at.split_once(',')?;
            Some((row.trim().parse().ok()?, column.trim().parse().ok()?, key))
        }).collect();
        cells.sort_by_key(|(row, column, _)| (*row, *column));
        // Open Dock's grid is 6 by 6 at most: a wider Stream Deck keeps its order and flows into 6 columns.
        let wide = cells.iter().any(|(row, column, _)| *row >= 6 || *column >= 6);
        let mut buttons = Vec::new();
        let (mut rows, mut columns) = (2, 3);
        let mut folder_names = BTreeSet::new();
        for (at, (row, column, key)) in cells.into_iter().enumerate() {
            let (row, column) = if wide { (at / 6, at % 6) } else { (row, column) };
            let state = &key["States"][key["State"].as_u64().unwrap_or(0) as usize];
            let title = clip(state["Title"].as_str().unwrap_or_default(), 24);
            let label = if title.is_empty() { clip(key["Name"].as_str().unwrap_or("Key"), 24) } else { title };
            let label = if label.is_empty() { "Key".to_owned() } else { label };
            let id = format!("key-{source}-{at}");
            let uuid = key["UUID"].as_str().unwrap_or_default();
            let here = self.pages.iter().position(|page| *page == source).unwrap_or(0);
            let found = match uuid {
                "com.elgato.streamdeck.profile.backtoparent" => continue,
                "com.elgato.streamdeck.profile.openchild" => {
                    let child = self.find(key["Settings"]["ProfileUUID"].as_str().unwrap_or_default());
                    match (child, folders.as_deref_mut()) {
                        (None, _) => None,
                        (Some(child), Some(list)) if !self.pages.contains(&child) && list.len() < 12 => {
                            let inside = self.keys(child, None);
                            let folder = format!("folder-{source}-{at}");
                            list.push(json!({ "id": folder, "name": unique(&label, &mut folder_names), "rows": inside.rows, "columns": inside.columns, "buttons": inside.buttons, "widgets": [] }));
                            Some(json!({ "type": "open_folder", "folderId": folder }))
                        }
                        (Some(child), _) => Some(json!({ "type": "select_page", "pageId": self.page_id(child) })),
                    }
                }
                "com.elgato.streamdeck.page.next" => self.pages.get(here + 1).map(|_| json!({ "type": "select_page", "pageId": format!("page-{}", here + 1) })),
                "com.elgato.streamdeck.page.previous" => here.checked_sub(1).map(|to| json!({ "type": "select_page", "pageId": format!("page-{to}") })),
                _ => action(&key),
            };
            let Some(found) = found.filter(|_| row < 6) else {
                self.skipped.insert(label);
                continue;
            };
            let picture = state["Image"].as_str().filter(|image| !image.is_empty()).and_then(|image| self.pictures.get(&format!("{dir}{image}").to_lowercase()));
            let mut button = json!({ "id": id, "label": label, "icon": "auto", "placement": { "row": row, "column": column, "rowSpan": 1, "columnSpan": 1 }, "action": found });
            if let Some(picture) = picture {
                button["icon"] = "image".into();
                button["appIconData"] = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(picture)).into();
            }
            buttons.push(button);
            rows = rows.max(row as u8 + 1);
            columns = columns.max(column as u8 + 1);
        }
        Keys { rows, columns, buttons }
    }
}

fn read(path: &Path) -> Result<Imported, String> {
    let bad = || NOT_A_PROFILE.to_owned();
    let file = std::fs::File::open(path).map_err(|_| "Could not open that file".to_owned())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|_| bad())?;
    if zip.len() > MAX_ENTRIES {
        return Err(bad());
    }
    let mut reader = Reader { sources: Vec::new(), pictures: HashMap::new(), pages: Vec::new(), skipped: BTreeSet::new() };
    let (mut profile_name, mut order) = (String::new(), Vec::new());
    for at in 0..zip.len() {
        let Ok(entry) = zip.by_index(at) else { continue };
        let name = entry.name().replace('\\', "/");
        let lower = name.to_lowercase();
        let limit = if lower.ends_with("manifest.json") { MAX_MANIFEST } else if lower.ends_with(".png") { MAX_PICTURE } else { continue };
        if entry.size() > limit {
            continue;
        }
        let mut body = Vec::new();
        if entry.take(limit).read_to_end(&mut body).is_err() {
            continue;
        }
        if lower.ends_with(".png") {
            // Checked, because the picture goes to phones as it is.
            if body.starts_with(b"\x89PNG\r\n\x1a\n") {
                reader.pictures.insert(lower, body);
            }
            continue;
        }
        let Ok(manifest) = serde_json::from_slice::<Value>(body.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&body)) else { continue };
        let dir = &name[..name.len() - "manifest.json".len()];
        let title = manifest["Name"].as_str().unwrap_or_default().to_owned();
        if let Some(pages) = manifest["Pages"]["Pages"].as_array() {
            order = pages.iter().filter_map(Value::as_str).map(str::to_owned).collect();
            profile_name = title.clone();
        } else if profile_name.is_empty() && dir.matches('/').count() <= 1 {
            profile_name = title.clone();
        }
        let keypad = manifest["Controllers"].as_array().and_then(|all| all.iter().find(|one| one["Type"].as_str().is_none_or(|kind| kind == "Keypad")));
        if let Some(actions) = manifest["Actions"].as_object().or(keypad.and_then(|keypad| keypad["Actions"].as_object())) {
            let folder = dir.trim_end_matches('/').rsplit('/').next().unwrap_or_default().to_lowercase();
            reader.sources.push(Source { key: folder.trim_end_matches(".sdprofile").to_owned(), dir: dir.to_owned(), name: title, actions: actions.clone() });
        }
    }
    reader.sources.sort_by(|a, b| (a.dir.matches('/').count(), &a.dir).cmp(&(b.dir.matches('/').count(), &b.dir)));
    reader.pages = order.iter().filter_map(|id| reader.find(id)).collect();
    if reader.pages.is_empty() {
        let children: Vec<usize> = reader.sources.iter().flat_map(|source| source.actions.values())
            .filter(|key| key["UUID"] == "com.elgato.streamdeck.profile.openchild")
            .filter_map(|key| reader.find(key["Settings"]["ProfileUUID"].as_str()?))
            .collect();
        reader.pages = (0..reader.sources.len()).filter(|at| !children.contains(at)).collect();
    }
    if reader.pages.is_empty() {
        return Err(bad());
    }
    let mut names = BTreeSet::new();
    let mut pages = Vec::new();
    // Grows while it runs: a folder inside a folder is added as a page of its own.
    while pages.len() < reader.pages.len().min(super::MAX_PAGES) {
        let at = pages.len();
        let source = reader.pages[at];
        let mut folders = Vec::new();
        let keys = reader.keys(source, Some(&mut folders));
        let name = if reader.sources[source].name.is_empty() || reader.sources[source].name == profile_name { format!("Page {}", at + 1) } else { reader.sources[source].name.clone() };
        pages.push(json!({ "id": format!("page-{at}"), "name": unique(&name, &mut names), "rows": keys.rows, "columns": keys.columns, "buttons": keys.buttons, "widgets": [], "folders": folders }));
    }
    let name = clip(&profile_name, 32);
    let profile = json!({ "id": "stream-deck", "name": if name.is_empty() { "Stream Deck" } else { &name }, "pages": pages, "activePageId": "page-0", "defaultPageId": "page-0", "autoSwitchApps": [], "autoSwitchEnabled": false });
    Ok(Imported { profile, skipped: reader.skipped.into_iter().collect() })
}

/// Asks for a Stream Deck export and reads it. None when the dialog was cancelled.
#[tauri::command]
pub(crate) async fn read_stream_deck_profile(app: tauri::AppHandle) -> Result<Option<Imported>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(file) = app.dialog().file().add_filter("Stream Deck profile", &["streamDeckProfile"]).blocking_pick_file() else { return Ok(None) };
    read(&file.into_path().map_err(|_| "Choose a file on this PC".to_owned())?).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn export(name: &str, files: &[(&str, Vec<u8>)]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("opendock-streamdeck-{name}-{}.zip", std::process::id()));
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (name, body) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(body).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    #[test]
    fn page_folders_are_found_by_their_scrambled_name() {
        // A real pair, from a public write-up of the format.
        assert_eq!(folder_key("85c58e9f-75f9-452f-8320-f455d80990b1"), "gn2ot7rlw52iw0p0vhatg2cgm4z");
        assert_eq!(folder_key("F1"), "f1");
    }

    #[test]
    fn a_profile_keeps_its_pages_folders_pictures_and_keys() {
        let (one, two, folder) = ("85c58e9f-75f9-452f-8320-f455d80990b1", "11111111-2222-3333-4444-555555555555", "99999999-2222-3333-4444-555555555555");
        let png = b"\x89PNG\r\n\x1a\nrest".to_vec();
        let page = |actions: Value| json!({ "Controllers": [{ "Type": "Encoder", "Actions": null }, { "Type": "Keypad", "Actions": actions }] }).to_string().into_bytes();
        let hotkey = |code: i64| json!({ "UUID": "com.elgato.streamdeck.system.hotkey", "State": 0, "States": [{ "Title": "Save\nit", "Image": "Images/a.png" }], "Settings": { "Hotkeys": [{ "KeyCtrl": true, "KeyShift": true, "VKeyCode": code }, { "VKeyCode": -1 }] } });
        let first = json!({
            "0,0": hotkey(83),
            "1,0": { "UUID": "com.elgato.streamdeck.profile.openchild", "Name": "Create Folder", "Settings": { "ProfileUUID": folder }, "States": [{}] },
            "2,0": { "UUID": "com.elgato.streamdeck.page.next", "Name": "Next Page", "States": [{}] },
            "3,1": { "UUID": "com.someone.plugin", "Name": "Fancy plugin", "States": [{}] },
            "7,3": { "UUID": "com.elgato.streamdeck.multiactions.routine", "Name": "Multi Action", "States": [{}], "Actions": [{ "Actions": [
                { "UUID": "com.elgato.streamdeck.system.text", "Settings": { "pastedText": "hi", "isSendingEnter": true } },
                { "UUID": "com.elgato.streamdeck.multiactions.delay", "Settings": { "delay": 500 } },
                { "UUID": "com.elgato.streamdeck.system.website", "Settings": { "path": "example.com" } }] }] },
        });
        let second = json!({ "0,0": { "UUID": "com.elgato.streamdeck.system.multimedia", "Name": "Multimedia", "Settings": { "actionIdx": 2 }, "States": [{}] } });
        let inside = json!({
            "0,0": { "UUID": "com.elgato.streamdeck.profile.backtoparent", "States": [{}] },
            "1,0": { "UUID": "com.elgato.streamdeck.system.open", "Name": "Open", "Settings": { "path": "\"C:\\Apps\\a b.exe\" --now" }, "States": [{}] },
        });
        let dir = |id: &str| format!("Profiles/ABC.sdProfile/Profiles/{}/", folder_key(id).to_uppercase());
        let names = [dir(one) + "manifest.json", dir(two) + "manifest.json", dir(folder) + "manifest.json", dir(one) + "Images/a.png"];
        let path = export("full", &[
            ("package.json", b"{}".to_vec()),
            ("Profiles/ABC.sdProfile/manifest.json", json!({ "Name": "Gaming", "Pages": { "Current": one, "Pages": [one, two] } }).to_string().into_bytes()),
            (&names[0], page(first)), (&names[1], page(second)), (&names[2], page(inside)), (&names[3], png),
        ]);
        let imported = read(&path).unwrap();
        let mut config = super::super::default_deck_config();
        let profile: super::super::DeckProfile = serde_json::from_value(imported.profile.clone()).unwrap();
        config.profiles.push(profile);
        super::super::validate_deck_config(&config).unwrap();
        assert_eq!(imported.skipped, ["Fancy plugin"]);
        assert_eq!(imported.profile["name"], "Gaming");
        let pages = imported.profile["pages"].as_array().unwrap();
        assert_eq!(pages.len(), 2);
        let keys = pages[0]["buttons"].as_array().unwrap();
        assert_eq!(keys[0]["label"], "Save it");
        assert_eq!(keys[0]["action"], json!({ "type": "hotkey", "keys": ["CTRL", "SHIFT", "S"] }));
        assert!(keys[0]["appIconData"].as_str().unwrap().starts_with("data:image/png;base64,iVBOR"));
        assert_eq!(keys[2]["action"], json!({ "type": "select_page", "pageId": "page-1" }));
        assert_eq!(keys[3]["action"]["steps"], json!([{ "type": "type_text", "text": "hi\n" }, { "type": "delay", "ms": 500 }, { "type": "open_url", "url": "https://example.com" }]));
        assert_eq!(pages[0]["folders"][0]["buttons"][0]["action"], json!({ "type": "launch_app", "app": "C:\\Apps\\a b.exe" }));
        assert_eq!(pages[1]["buttons"][0]["action"], json!({ "type": "media", "command": "next_track" }));
    }

    #[test]
    fn other_files_are_refused() {
        assert!(read(&export("other", &[("readme.txt", b"hi".to_vec())])).is_err());
        assert!(read(Path::new("missing.streamDeckProfile")).is_err());
    }
}
