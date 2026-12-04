//! Steam: friends' presence and what they play from Steam's Web API (your key and SteamID stay here) every minute,
//! with an activity list of who came online, went offline or started a game; and the games installed on this PC from
//! Steam's library files, newest played first, with download state. A library tile with control on starts a game.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{clip, fetch_json, now_ms, publish, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub api_key: String,
    /// The 17-digit SteamID64 (or a profile's custom name).
    pub steam_id: String,
}

// --- VDF (Valve's KeyValues text) ----------------------------------------------------------------------------------

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Vdf {
    pub value: Option<String>,
    pub children: Vec<(String, Vdf)>,
}

impl Vdf {
    pub fn get(&self, key: &str) -> Option<&Vdf> {
        self.children.iter().find(|(name, _)| name.eq_ignore_ascii_case(key)).map(|(_, node)| node)
    }
    pub fn text(&self, key: &str) -> Option<&str> {
        self.get(key)?.value.as_deref()
    }
    pub fn number(&self, key: &str) -> i64 {
        self.text(key).and_then(|text| text.parse().ok()).unwrap_or(0)
    }

    /// Parses a file; `None` when it is cut short (Steam still writing it).
    pub fn parse(text: &str) -> Option<Vdf> {
        let mut stack: Vec<(String, Vdf)> = vec![(String::new(), Vdf::default())];
        let mut key: Option<String> = None;
        let mut chars = text.chars().peekable();
        while let Some(c) = chars.next() {
            match c {
                c if c.is_whitespace() => {}
                '/' if chars.peek() == Some(&'/') => {
                    for c in chars.by_ref() {
                        if c == '\n' {
                            break;
                        }
                    }
                }
                '{' => stack.push((key.take()?, Vdf::default())),
                '}' => {
                    if key.is_some() || stack.len() < 2 {
                        return None;
                    }
                    let (name, block) = stack.pop()?;
                    stack.last_mut()?.1.children.push((name, block));
                }
                _ => {
                    let mut token = String::new();
                    if c == '"' {
                        let mut closed = false;
                        while let Some(c) = chars.next() {
                            match c {
                                '"' => {
                                    closed = true;
                                    break;
                                }
                                '\\' => token.push(match chars.next()? {
                                    'n' => '\n',
                                    't' => '\t',
                                    other => other,
                                }),
                                other => token.push(other),
                            }
                        }
                        if !closed {
                            return None;
                        }
                    } else {
                        token.push(c);
                        while let Some(&c) = chars.peek() {
                            if c.is_whitespace() || "{}\"".contains(c) {
                                break;
                            }
                            token.push(c);
                            chars.next();
                        }
                        // A platform condition ("[$WIN32]"), not a key or a value.
                        if token.starts_with('[') && token.ends_with(']') {
                            continue;
                        }
                    }
                    match key.take() {
                        None => key = Some(token),
                        Some(name) => stack.last_mut()?.1.children.push((name, Vdf { value: Some(token), children: Vec::new() })),
                    }
                }
            }
        }
        (stack.len() == 1 && key.is_none()).then(|| stack.pop().map(|(_, root)| root)).flatten()
    }
}

/// A manifest's StateFlags as the tile shows them, with the download's progress.
pub fn state_of(flags: i64, to_download: i64, downloaded: i64) -> (&'static str, Option<f64>) {
    let progress = (to_download > 0).then(|| ((downloaded as f64 / to_download as f64).clamp(0.0, 1.0) * 1000.0).round() / 1000.0);
    let busy = (1 << 8) | (1 << 10) | (0x7f << 16);
    if flags & ((1 << 9) | (1 << 23)) != 0 {
        ("paused", progress)
    } else if flags & busy != 0 {
        ("updating", progress)
    } else if flags & (1 << 1) != 0 || flags & (1 << 2) == 0 {
        ("update", progress)
    } else {
        ("ready", None)
    }
}

const TOOLS: &[&str] = &["228980", "1070560", "1391110", "1628350", "1493710", "2180100", "1826330"];

/// One appmanifest_*.acf as a game, or None for a tool, a runtime or a broken file.
pub fn manifest(text: &str) -> Option<Value> {
    let root = Vdf::parse(text)?;
    let app = root.get("AppState")?;
    let id = app.text("appid").filter(|id| !id.is_empty() && id.len() <= 10 && id.bytes().all(|byte| byte.is_ascii_digit()))?;
    if TOOLS.contains(&id) {
        return None;
    }
    let name = app.text("name").filter(|name| !name.trim().is_empty()).map(str::to_owned).unwrap_or_else(|| format!("App {id}"));
    if ["Proton ", "Steam Linux Runtime", "Steamworks "].iter().any(|prefix| name.starts_with(prefix)) {
        return None;
    }
    let (state, progress) = state_of(app.number("StateFlags"), app.number("BytesToDownload"), app.number("BytesDownloaded"));
    Some(json!({
        "id": id, "name": clip(&name, 100), "lastPlayed": app.number("LastPlayed"), "sizeGb": (app.number("SizeOnDisk") as f64 / 1e8).round() / 10.0,
        "state": state, "progress": progress, "cover": format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{id}/header.jpg"),
    }))
}

/// Every library folder: Steam's own first, then those libraryfolders.vdf lists (old and new layout).
pub fn library_folders(root: &Path, vdf: &str) -> Vec<PathBuf> {
    let mut folders = vec![root.to_path_buf()];
    if let Some(list) = Vdf::parse(vdf).as_ref().and_then(|doc| doc.get("libraryfolders")) {
        for (_, node) in &list.children {
            if let Some(path) = node.text("path").or(node.value.as_deref()).filter(|path| path.contains(['\\', '/'])) {
                let path = PathBuf::from(path.replace("\\\\", "\\"));
                if !folders.contains(&path) {
                    folders.push(path);
                }
            }
        }
    }
    folders
}

async fn steam_registry(name: &str) -> Option<String> {
    let out = super::run_tool("reg", &["query", r"HKCU\Software\Valve\Steam", "/v", name], Duration::from_secs(5)).await.ok()?;
    let line = out.lines().find(|line| line.trim_start().starts_with(name))?;
    let value = line.split("REG_").nth(1)?.split_once(char::is_whitespace)?.1.trim();
    Some(value.to_owned())
}

/// Steam's folder: the registry's SteamPath, else the usual place.
pub async fn root() -> PathBuf {
    steam_registry("SteamPath").await.map(|path| PathBuf::from(path.replace('/', "\\"))).unwrap_or_else(|| PathBuf::from(r"C:\Program Files (x86)\Steam"))
}

async fn library() -> Value {
    let root = root().await;
    let running = steam_registry("RunningAppID").await.and_then(|id| i64::from_str_radix(id.trim_start_matches("0x"), 16).ok()).filter(|id| *id > 0);
    let root_for_scan = root.clone();
    let games = tokio::task::spawn_blocking(move || {
        let vdf = std::fs::read_to_string(root_for_scan.join("steamapps").join("libraryfolders.vdf")).unwrap_or_default();
        let mut games: Vec<Value> = Vec::new();
        for folder in library_folders(&root_for_scan, &vdf) {
            let Ok(entries) = std::fs::read_dir(folder.join("steamapps")) else { continue };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with("appmanifest_") && name.ends_with(".acf") && entry.metadata().is_ok_and(|meta| meta.len() < 256 * 1024) {
                    if let Some(game) = std::fs::read_to_string(entry.path()).ok().and_then(|text| manifest(&text)) {
                        if !games.iter().any(|known| known["id"] == game["id"]) {
                            games.push(game);
                        }
                    }
                }
            }
        }
        games.sort_by_key(|game| (-game["lastPlayed"].as_i64().unwrap_or(0), game["name"].as_str().unwrap_or_default().to_lowercase()));
        games.truncate(60);
        games
    }).await.unwrap_or_default();
    json!({ "found": root.join("steamapps").exists(), "running": running.map(|id| id.to_string()), "games": games })
}

// --- Friends -------------------------------------------------------------------------------------------------------

/// A friend from GetPlayerSummaries.
pub fn friend(player: &Value) -> Option<Value> {
    Some(json!({
        "id": player.get("steamid")?.as_str()?,
        "name": clip(player.get("personaname").and_then(Value::as_str).unwrap_or("?"), 60),
        "state": player.get("personastate").and_then(Value::as_i64),
        "game": player.get("gameextrainfo").and_then(Value::as_str).map(|game| clip(game, 80)),
        "gameId": player.get("gameid").and_then(Value::as_str),
        "avatar": player.get("avatarmedium").and_then(Value::as_str).filter(|url| url.starts_with("https://avatars.") && url.contains(".steamstatic.com/")),
        "lastLogoff": player.get("lastlogoff").and_then(Value::as_i64),
    }))
}

/// Adds what changed since the last read: "playing" a new game, "online", "offline". Newest first, at most 20.
pub fn record_activity(friends: &[Value], last: &mut HashMap<String, (i64, Option<String>)>, activity: &mut Vec<Value>, now: u64) {
    let baseline = !last.is_empty();
    for friend in friends {
        let (Some(id), Some(state)) = (friend["id"].as_str(), friend["state"].as_i64()) else { continue };
        let game = friend["game"].as_str().map(str::to_owned);
        if baseline {
            if let Some((was, had)) = last.get(id) {
                let kind = if game.is_some() && game != *had { Some("playing") } else if *was == 0 && state > 0 { Some("online") } else if *was > 0 && state == 0 { Some("offline") } else { None };
                if let Some(kind) = kind {
                    activity.insert(0, json!({ "id": id, "name": friend["name"], "avatar": friend["avatar"], "kind": kind, "game": game, "at": now }));
                    activity.truncate(20);
                }
            }
        }
        last.insert(id.to_owned(), (state, game));
    }
}

/// Playing first, then online (by state), then offline; by name inside each.
fn order(friends: &mut [Value]) {
    friends.sort_by_key(|friend| {
        let state = friend["state"].as_i64().unwrap_or(0);
        let rank = if friend["game"].is_string() { 0 } else if state > 0 { 1 } else { 2 };
        (rank, friend["name"].as_str().unwrap_or_default().to_lowercase())
    });
}

async fn api(method: &str, query: &str, key: &str) -> Result<Value, &'static str> {
    fetch_json(super::http().get(format!("https://api.steampowered.com/{method}?key={key}&{query}"))).await
}

async fn friends(settings: &Settings, steam_id: &str, last: &mut HashMap<String, (i64, Option<String>)>, activity: &mut Vec<Value>) -> Result<Value, &'static str> {
    let key = settings.api_key.trim();
    let list = api("ISteamUser/GetFriendList/v1/", &format!("steamid={steam_id}&relationship=friend"), key).await?;
    let ids: Vec<&str> = list.pointer("/friendslist/friends").and_then(Value::as_array).map(|items| items.iter().filter_map(|item| item["steamid"].as_str()).collect()).unwrap_or_default();
    let mut all = Vec::new();
    for chunk in ids.chunks(100) {
        let answer = api("ISteamUser/GetPlayerSummaries/v2/", &format!("steamids={}", chunk.join(",")), key).await?;
        all.extend(answer.pointer("/response/players").and_then(Value::as_array).into_iter().flatten().filter_map(friend));
    }
    record_activity(&all, last, activity, now_ms());
    order(&mut all);
    let online = all.iter().filter(|friend| friend["state"].as_i64().unwrap_or(0) > 0).count();
    all.truncate(60);
    Ok(json!({ "connected": true, "total": ids.len(), "online": online, "friends": all, "activity": activity, "updated": now_ms() }))
}

/// A SteamID64, or the id a profile's custom name resolves to.
async fn resolve(settings: &Settings) -> Result<String, &'static str> {
    let id = settings.steam_id.trim().trim_end_matches('/').rsplit('/').next().unwrap_or_default();
    if id.len() == 17 && id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Ok(id.to_owned());
    }
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || "_-".contains(c)) {
        return Err("steamId");
    }
    let answer = api("ISteamUser/ResolveVanityURL/v1/", &format!("vanityurl={id}"), settings.api_key.trim()).await?;
    answer.pointer("/response/steamid").and_then(Value::as_str).map(str::to_owned).ok_or("steamId")
}

pub async fn run(mut ctx: Ctx) {
    let settings = ctx.config.steam.clone();
    let mut last = HashMap::new();
    let mut activity = Vec::new();
    let mut steam_id: Option<String> = None;
    let (mut friends_at, mut library_at) = (0, 0);
    loop {
        let tiles = ctx.tiles();
        let now = now_ms();
        if tiles.iter().any(|tile| tile.face == "steam") && now - friends_at >= 60_000 {
            friends_at = now;
            let out = if settings.api_key.trim().is_empty() {
                json!({ "connected": false, "error": "Add your Steam Web API key in Connections" })
            } else {
                if steam_id.is_none() {
                    steam_id = resolve(&settings).await.ok();
                }
                match &steam_id {
                    None => json!({ "connected": false, "error": "Steam doesn't know that SteamID or profile name" }),
                    Some(id) => friends(&settings, id, &mut last, &mut activity).await.unwrap_or_else(|kind| json!({ "connected": false, "error": match kind { "auth" => "Steam refused the API key", "rateLimited" => "Steam asks to wait a little", _ => "Couldn't reach Steam" } })),
                }
            };
            publish("steam", out);
        }
        if tiles.iter().any(|tile| tile.face == "steam_library") && now - library_at >= 30_000 {
            library_at = now;
            let mut out = library().await;
            out["friends"] = super::hub().snapshots.lock().ok().and_then(|all| all.get("steam").and_then(|steam| steam.get("friends").cloned())).unwrap_or(Value::Null);
            publish("steam_library", out);
        }
        if let Some(action) = ctx.sleep(Duration::from_secs(5)).await {
            let id = action.id.unwrap_or_default();
            let installed = super::hub().snapshots.lock().ok().is_some_and(|all| all.get("steam_library").and_then(|library| library["games"].as_array().cloned()).unwrap_or_default().iter().any(|game| game["id"] == id.as_str()));
            if action.face == "steam_library" && action.action == "launch" && installed {
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    let _ = std::process::Command::new("rundll32.exe").args(["url.dll,FileProtocolHandler", &format!("steam://rungameid/{id}")]).creation_flags(0x0800_0000).spawn();
                }
                library_at = 0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST: &str = r#""AppState"
{
	"appid"		"620"
	"name"		"Portal 2"
	"StateFlags"		"4"
	"LastPlayed"		"1700000000"
	"SizeOnDisk"		"12345678901"
	"UserConfig" { "language" "english" }
}"#;

    #[test]
    fn reads_manifests() {
        let game = manifest(MANIFEST).unwrap();
        assert_eq!(game["id"], "620");
        assert_eq!(game["name"], "Portal 2");
        assert_eq!(game["state"], "ready");
        assert_eq!(game["sizeGb"], 12.3);
        assert!(manifest(&MANIFEST.replace("620", "228980")).is_none(), "Steamworks redistributables are not games");
        assert!(manifest(&MANIFEST[..60]).is_none(), "a file Steam is still writing");
        assert_eq!(state_of(1 << 20 | 1 << 2, 100, 25), ("updating", Some(0.25)));
        assert_eq!(state_of(1 << 9, 0, 0), ("paused", None));
        assert_eq!(state_of(6, 0, 0), ("update", None));
    }

    #[test]
    fn reads_library_folders() {
        let new = r#""libraryfolders" { "0" { "path" "C:\\Program Files (x86)\\Steam" } "1" { "path" "D:\\Games\\Steam" "apps" { "620" "1" } } }"#;
        let folders = library_folders(Path::new(r"C:\Program Files (x86)\Steam"), new);
        assert_eq!(folders, vec![PathBuf::from(r"C:\Program Files (x86)\Steam"), PathBuf::from(r"D:\Games\Steam")]);
        let old = r#""LibraryFolders" { "TimeNextStatsReport" "1" "1" "E:\\SteamLibrary" }"#;
        assert_eq!(library_folders(Path::new("C:/S"), old).len(), 2);
        assert!(Vdf::parse(r#""a" { "b" "c" // comment
            [$WIN32] }"#).is_some());
    }

    #[test]
    fn friend_activity() {
        let mut last = HashMap::new();
        let mut activity = Vec::new();
        let ada = |state: i64, game: Option<&str>| friend(&json!({ "steamid": "1", "personaname": "Ada", "personastate": state, "gameextrainfo": game, "avatarmedium": "https://evil.example/x.jpg" })).unwrap();
        assert_eq!(ada(1, None)["avatar"], Value::Null, "only Steam's own avatar addresses");
        record_activity(&[ada(0, None)], &mut last, &mut activity, 1);
        assert!(activity.is_empty(), "the first read is the baseline");
        record_activity(&[ada(1, None)], &mut last, &mut activity, 2);
        record_activity(&[ada(1, Some("Portal 2"))], &mut last, &mut activity, 3);
        record_activity(&[ada(0, None)], &mut last, &mut activity, 4);
        let kinds: Vec<&str> = activity.iter().map(|event| event["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, vec!["offline", "playing", "online"]);
        let mut list = vec![ada(0, None), friend(&json!({ "steamid": "2", "personaname": "Bob", "personastate": 1, "gameextrainfo": "Dota 2" })).unwrap()];
        order(&mut list);
        assert_eq!(list[0]["name"], "Bob");
    }
}
