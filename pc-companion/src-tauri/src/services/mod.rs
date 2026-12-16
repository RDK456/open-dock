//! Services and integrations for the phone's info tiles: GitHub, Docker, Home Assistant, MQTT, Klipper and Bambu
//! printers, OBS, Steam, Discord, Slack, feeds, Immich photos, IP cameras and pushed notifications.
//!
//! Each one is off until it is set up in Connections (services.json, next to the deck). Addresses, tokens,
//! passwords and keys stay on this PC: the phone only gets what a tile shows. A service runs only while a phone is
//! connected and a tile of its face is on a deck, and a tile's buttons only work when that tile's "Allow control" is on.
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc};

use super::AppState;

mod bambu;
mod cameras;
pub mod detect;
mod discord;
mod dev;
mod docker;
mod feeds;
mod github;
mod home_assistant;
mod immich;
mod klipper;
mod mqtt;
mod obs;
mod slack;
mod steam;

// --- Settings ------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Toggle {
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    /// Pull requests, reviews, notifications and workflows through the GitHub CLI (gh) signed in on this PC.
    pub github: Toggle,
    /// Star counts read from api.github.com without a sign-in.
    pub github_stars: Toggle,
    pub docker: Toggle,
    /// Dev servers listening on this PC and the git repositories a Dev tile lists.
    pub dev: Toggle,
    pub home_assistant: home_assistant::Settings,
    pub mqtt: mqtt::Settings,
    pub klipper: klipper::Settings,
    pub bambu: bambu::Settings,
    pub obs: obs::Settings,
    pub steam: steam::Settings,
    pub discord: discord::Settings,
    pub slack: slack::Settings,
    pub feeds: feeds::Settings,
    pub immich: immich::Settings,
    pub cameras: cameras::Settings,
    /// POST /notify from scripts on this PC, shown in the phone's Notifications tile.
    pub notify: Toggle,
}

fn config_path(state: &AppState) -> Option<PathBuf> {
    state.config_dir.read().ok()?.as_ref().map(|dir| dir.join("services.json"))
}

pub fn config(state: &AppState) -> Config {
    config_path(state).and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

/// A file next to the settings that a service keeps for itself (Discord's sign-in, star history).
fn data_path(state: &AppState, name: &str) -> Option<PathBuf> {
    state.config_dir.read().ok()?.as_ref().map(|dir| dir.join(name))
}

#[tauri::command]
pub fn get_services_config(state: tauri::State<'_, Arc<AppState>>) -> Config {
    config(&state)
}

#[tauri::command]
pub fn set_services_config(state: tauri::State<'_, Arc<AppState>>, config: Config) -> Result<(), String> {
    let path = config_path(&state).ok_or("Settings folder isn't ready yet")?;
    std::fs::write(path, serde_json::to_vec_pretty(&config).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    hub().changed.notify_one();
    Ok(())
}

/// Connections › Notifications: the key scripts send to POST /notify.
#[tauri::command]
pub fn notify_key(state: tauri::State<'_, Arc<AppState>>) -> Option<String> {
    secret(&state, "notify-key")
}

/// A random 64-hex key saved under `name`, made on first use.
fn secret(state: &AppState, name: &str) -> Option<String> {
    let path = data_path(state, name)?;
    if let Ok(saved) = std::fs::read_to_string(&path) {
        let saved = saved.trim();
        if saved.len() == 64 && saved.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Some(saved.to_owned());
        }
    }
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    let key: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    std::fs::write(&path, &key).ok()?;
    Some(key)
}

// --- What the decks ask for ------------------------------------------------------------------------------------

/// One info tile of a service face on some deck: its design, what it lists, and whether its buttons may act.
#[derive(Clone, Debug, PartialEq)]
pub struct Want {
    pub face: String,
    pub style: String,
    pub target: String,
    pub control: bool,
}

/// The faces this module serves, and which service each one belongs to.
pub const FACES: &[(&str, &str)] = &[
    ("github", "github"),
    ("github_stars", "github_stars"),
    ("docker", "docker"),
    ("dev", "dev"),
    ("home_assistant", "home_assistant"),
    ("mqtt", "mqtt"),
    ("klipper", "klipper"),
    ("bambu", "bambu"),
    ("obs", "obs"),
    ("steam", "steam"),
    ("steam_library", "steam"),
    ("discord", "discord"),
    ("slack", "slack"),
    ("feeds", "feeds"),
    ("photos", "immich"),
    ("camera", "cameras"),
    ("notifications", "notify"),
];

pub fn service_of(face: &str) -> Option<&'static str> {
    FACES.iter().find(|(name, _)| *name == face).map(|(_, service)| *service)
}

/// Every service tile on the shared deck and the phones' own decks.
fn wants(state: &AppState) -> Vec<Want> {
    let mut decks: Vec<super::DeckConfig> = super::get_deck_config(state).into_iter().collect();
    if let Ok(own) = state.device_decks.read() {
        decks.extend(own.values().cloned());
    }
    let mut found = Vec::new();
    for deck in &decks {
        for profile in &deck.profiles {
            for page in &profile.pages {
                let widgets = page.widgets.iter().chain(page.folders.iter().flat_map(|folder| folder.widgets.iter()));
                for widget in widgets.filter(|widget| widget.kind == super::DeckWidgetType::Info) {
                    let Some(face) = widget.face.as_deref().filter(|face| service_of(face).is_some()) else { continue };
                    let info = widget.info.clone().unwrap_or_default();
                    let want = Want { face: face.to_owned(), style: info.style.unwrap_or_default(), target: info.target.unwrap_or_default(), control: info.control.unwrap_or(false) };
                    if !found.contains(&want) {
                        found.push(want);
                    }
                }
            }
        }
    }
    found
}

/// The lines of a tile's "target" (entity ids, repositories, names), trimmed, without blanks.
pub fn lines(target: &str) -> Vec<String> {
    target.split(['\n', ',']).map(str::trim).filter(|line| !line.is_empty()).map(str::to_owned).collect()
}

/// Whether a tile of `face` with control on lists `item` (or any item, for `None`).
pub fn allowed(wants: &[Want], face: &str, item: Option<&str>) -> bool {
    wants.iter().any(|want| want.face == face && want.control && item.is_none_or(|item| want.target.trim().is_empty() || lines(&want.target).iter().any(|line| line.eq_ignore_ascii_case(item))))
}

// --- The feed to the phones ------------------------------------------------------------------------------------

/// A button on a tile: `action` names it, `id` what it acts on (a scene, an entity, a container), `value` a number.
#[derive(Clone, Debug, Deserialize)]
pub struct Action {
    pub face: String,
    pub action: String,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub value: Option<f64>,
}

pub struct Hub {
    snapshots: Mutex<BTreeMap<String, Value>>,
    updates: broadcast::Sender<(String, Value)>,
    actions: Mutex<HashMap<&'static str, mpsc::UnboundedSender<Action>>>,
    changed: tokio::sync::Notify,
}

pub fn hub() -> &'static Hub {
    static HUB: OnceLock<Hub> = OnceLock::new();
    HUB.get_or_init(|| Hub { snapshots: Mutex::default(), updates: broadcast::channel(64).0, actions: Mutex::default(), changed: tokio::sync::Notify::new() })
}

/// Sends a face's new state to every phone (and keeps it for phones that connect later).
pub fn publish(service: &str, data: Value) {
    let hub = hub();
    if let Ok(mut snapshots) = hub.snapshots.lock() {
        if snapshots.get(service) == Some(&data) {
            return;
        }
        snapshots.insert(service.to_owned(), data.clone());
    }
    let _ = hub.updates.send((service.to_owned(), data));
}

fn clear(service: &str) {
    let hub = hub();
    let removed = hub.snapshots.lock().is_ok_and(|mut snapshots| snapshots.remove(service).is_some());
    if removed {
        let _ = hub.updates.send((service.to_owned(), Value::Null));
    }
}

/// Everything known now, for a phone that just connected: {"github": {...}, ...}.
pub fn snapshot() -> Value {
    hub().snapshots.lock().map(|snapshots| json!(*snapshots)).unwrap_or(Value::Null)
}

pub fn subscribe() -> broadcast::Receiver<(String, Value)> {
    hub().updates.subscribe()
}

/// A tile's button, from a phone. Refused unless a tile of that face allows control (each service also checks the item).
pub fn act(state: &AppState, action: Action) {
    let Some(service) = service_of(&action.face) else { return };
    if action.action.len() > 40 || action.id.as_ref().is_some_and(|id| id.len() > 300) || !allowed(&wants(state), &action.face, None) {
        return;
    }
    if let Some(sender) = hub().actions.lock().ok().and_then(|actions| actions.get(service).cloned()) {
        let _ = sender.send(action);
    }
}

// --- Running the services ----------------------------------------------------------------------------------------

/// What a running service gets: the settings it was started with, its tiles (kept current) and its buttons.
pub struct Ctx {
    pub state: Arc<AppState>,
    pub config: Config,
    pub wants: tokio::sync::watch::Receiver<Vec<Want>>,
    pub actions: mpsc::UnboundedReceiver<Action>,
}

impl Ctx {
    /// The tiles of this service now.
    pub fn tiles(&self) -> Vec<Want> {
        self.wants.borrow().clone()
    }

    /// Waits `wait`, or less when a button is pressed (returned) or the tiles change.
    pub async fn sleep(&mut self, wait: Duration) -> Option<Action> {
        tokio::select! {
            _ = tokio::time::sleep(wait) => None,
            action = self.actions.recv() => action,
            _ = self.wants.changed() => None,
        }
    }
}

fn enabled(config: &Config, service: &str) -> bool {
    match service {
        "github" => config.github.enabled,
        "github_stars" => config.github_stars.enabled,
        "docker" => config.docker.enabled,
        "dev" => config.dev.enabled,
        "home_assistant" => config.home_assistant.enabled,
        "mqtt" => config.mqtt.enabled,
        "klipper" => config.klipper.enabled,
        "bambu" => config.bambu.enabled,
        "obs" => config.obs.enabled,
        "steam" => config.steam.enabled,
        "discord" => config.discord.enabled,
        "slack" => config.slack.enabled,
        "feeds" => config.feeds.enabled,
        "immich" => config.immich.enabled,
        "cameras" => config.cameras.enabled,
        "notify" => config.notify.enabled,
        _ => false,
    }
}

async fn start(service: &'static str, ctx: Ctx) {
    match service {
        "github" => github::run(ctx).await,
        "github_stars" => github::run_stars(ctx).await,
        "docker" => docker::run(ctx).await,
        "dev" => dev::run(ctx).await,
        "home_assistant" => home_assistant::run(ctx).await,
        "mqtt" => mqtt::run(ctx).await,
        "klipper" => klipper::run(ctx).await,
        "bambu" => bambu::run(ctx).await,
        "obs" => obs::run(ctx).await,
        "steam" => steam::run(ctx).await,
        "discord" => discord::run(ctx).await,
        "slack" => slack::run(ctx).await,
        "feeds" => feeds::run(ctx).await,
        "immich" => immich::run(ctx).await,
        "cameras" => cameras::run(ctx).await,
        // Pushed notifications need no task: POST /notify publishes them.
        _ => std::future::pending().await,
    }
}

struct Running {
    task: tokio::task::JoinHandle<()>,
    config: Config,
    wants: tokio::sync::watch::Sender<Vec<Want>>,
}

/// Starts and stops the services as phones connect, tiles come and go and the settings change.
pub async fn supervise(state: Arc<AppState>) {
    let mut running: HashMap<&'static str, Running> = HashMap::new();
    let services: Vec<&'static str> = {
        let mut list: Vec<&'static str> = FACES.iter().map(|(_, service)| *service).collect();
        list.dedup();
        list
    };
    loop {
        let config = config(&state);
        let phones = state.active_devices.load(std::sync::atomic::Ordering::Relaxed) > 0;
        let all = if phones { wants(&state) } else { Vec::new() };
        for service in &services {
            let mine: Vec<Want> = all.iter().filter(|want| service_of(&want.face) == Some(*service)).cloned().collect();
            let needed = enabled(&config, service) && !mine.is_empty();
            let stale = running.get(service).is_some_and(|run| run.task.is_finished() || run.config != config);
            if stale || !needed {
                if let Some(run) = running.remove(service) {
                    run.task.abort();
                    hub().actions.lock().ok().map(|mut actions| actions.remove(service));
                }
                if !needed {
                    FACES.iter().filter(|(_, owner)| owner == service).for_each(|(face, _)| clear(face));
                }
            }
            if !needed {
                continue;
            }
            if let Some(run) = running.get(service) {
                run.wants.send_if_modified(|old| if *old == mine { false } else { *old = mine.clone(); true });
                continue;
            }
            let (wants_tx, wants_rx) = tokio::sync::watch::channel(mine);
            let (actions_tx, actions_rx) = mpsc::unbounded_channel();
            hub().actions.lock().ok().map(|mut actions| actions.insert(service, actions_tx));
            let ctx = Ctx { state: state.clone(), config: config.clone(), wants: wants_rx, actions: actions_rx };
            let task = tokio::spawn(start(service, ctx));
            running.insert(service, Running { task, config: config.clone(), wants: wants_tx });
        }
        let _ = tokio::time::timeout(Duration::from_secs(3), hub().changed.notified()).await;
    }
}

// --- Pushed notifications ----------------------------------------------------------------------------------------

#[derive(Deserialize)]
struct Note {
    #[serde(default)]
    title: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    level: String,
}

/// A pushed note, checked: some text, at most 200 + 2000 characters, level one of info, success, warning, error.
fn note(body: &str) -> Option<Value> {
    let note: Note = serde_json::from_str(body).ok()?;
    let title = clip(&note.title, 200);
    let text = clip(&note.text, 2000);
    if title.is_empty() && text.is_empty() {
        return None;
    }
    let level = if ["info", "success", "warning", "error"].contains(&note.level.as_str()) { note.level } else { "info".into() };
    Some(json!({ "title": title, "text": text, "level": level, "at": now_ms() }))
}

/// POST /notify from this PC, with `Authorization: Bearer <key>` (Connections › Notifications).
pub async fn handle_notify(State(state): State<Arc<AppState>>, ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>, headers: HeaderMap, body: String) -> Response {
    let bearer = headers.get("authorization").and_then(|value| value.to_str().ok()).and_then(|value| value.strip_prefix("Bearer "));
    if !peer.ip().is_loopback() || !config(&state).notify.enabled || secret(&state, "notify-key").as_deref() != bearer || bearer.is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(note) = note(&body) else { return StatusCode::BAD_REQUEST.into_response() };
    // Not kept in the snapshot: each note reaches the phones once, and they keep the list.
    let _ = hub().updates.send(("notify".into(), note));
    StatusCode::NO_CONTENT.into_response()
}

// --- Helpers -----------------------------------------------------------------------------------------------------

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis() as u64).unwrap_or(0)
}

/// Text on one line, at most `max` characters.
pub fn clip(text: &str, max: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max { flat } else { format!("{}…", flat.chars().take(max.saturating_sub(1)).collect::<String>()) }
}

pub fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .user_agent(concat!("OpenDock/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_default()
    })
}

/// The kind of a request's failure, safe to show on the phone (never the address or the key).
pub fn error_kind(error: &reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "timeout"
    } else if error.is_connect() {
        "unreachable"
    } else if error.status().is_some_and(|status| status == 401 || status == 403) {
        "auth"
    } else if error.status().is_some_and(|status| status == 404) {
        "notFound"
    } else if error.status().is_some_and(|status| status == 429) {
        "rateLimited"
    } else if error.is_decode() {
        "badAnswer"
    } else {
        "network"
    }
}

/// GET (or POST with a JSON body) and parse the answer as JSON.
pub async fn fetch_json(request: reqwest::RequestBuilder) -> Result<Value, &'static str> {
    let response = request.send().await.and_then(reqwest::Response::error_for_status).map_err(|error| error_kind(&error))?;
    let bytes = response.bytes().await.map_err(|error| error_kind(&error))?;
    serde_json::from_slice(&bytes).map_err(|_| "badAnswer")
}

/// Runs a command line tool without a window, with a time limit; its standard output, or the first line of its errors.
pub async fn run_tool(program: &str, args: &[&str], limit: Duration) -> Result<String, String> {
    let mut command = tokio::process::Command::new(program);
    command.args(args).kill_on_drop(true).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = tokio::time::timeout(limit, command.output()).await.map_err(|_| "timeout".to_owned())?.map_err(|error| if error.kind() == std::io::ErrorKind::NotFound { "missing".to_owned() } else { error.to_string() })?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).lines().next().unwrap_or("failed").trim().to_owned())
    }
}

/// Opens an address in this PC's browser (only http and https).
pub fn open_url(url: &str) -> bool {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("rundll32.exe").args(["url.dll,FileProtocolHandler", url]).creation_flags(0x0800_0000).spawn().is_ok()
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open").arg(url).spawn().is_ok()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        std::process::Command::new("xdg-open").arg(url).spawn().is_ok()
    }
}

/// A host that is on this network: a private, loopback or link-local address, or a name without dots or ending in
/// .local / .lan / .home / .internal. Printers and Home Assistant are reached only there unless the user typed https.
pub fn is_local_host(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local() || (v4.octets()[0] == 100 && (64..128).contains(&v4.octets()[1])),
            std::net::IpAddr::V6(v6) => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80,
        };
    }
    !host.contains('.') || [".local", ".lan", ".home", ".internal", ".home.arpa", ".ts.net"].iter().any(|suffix| host.ends_with(suffix))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn want(face: &str, target: &str, control: bool) -> Want {
        Want { face: face.into(), style: String::new(), target: target.into(), control }
    }

    #[test]
    fn control_needs_a_tile_that_allows_it() {
        let tiles = [want("home_assistant", "light.desk\nswitch.fan", true), want("docker", "", false)];
        assert!(allowed(&tiles, "home_assistant", Some("light.desk")));
        assert!(allowed(&tiles, "home_assistant", Some("SWITCH.FAN")));
        assert!(!allowed(&tiles, "home_assistant", Some("lock.door")));
        assert!(!allowed(&tiles, "docker", None));
        assert!(!allowed(&tiles, "obs", None));
    }

    #[test]
    fn notes_are_checked() {
        let note = note(r#"{"title":"Build","text":"done\nin 3 s","level":"success"}"#).unwrap();
        assert_eq!(note["title"], "Build");
        assert_eq!(note["text"], "done in 3 s");
        assert_eq!(note["level"], "success");
        assert_eq!(super::note(r#"{"title":"x","level":"<b>"}"#).unwrap()["level"], "info");
        assert!(super::note(r#"{"title":"  "}"#).is_none());
        assert!(super::note("nope").is_none());
    }

    #[test]
    fn local_hosts() {
        for host in ["192.168.1.5", "10.0.0.2", "printer", "voron.local", "100.100.1.1", "[fe80::1]", "homeassistant.lan"] {
            assert!(is_local_host(host), "{host}");
        }
        for host in ["8.8.8.8", "example.com", "100.200.0.1"] {
            assert!(!is_local_host(host), "{host}");
        }
    }

    #[test]
    fn every_face_has_a_service() {
        for (face, service) in FACES {
            assert_eq!(service_of(face), Some(*service));
        }
        assert_eq!(lines(" a/b ,\n c/d \n\n"), vec!["a/b", "c/d"]);
    }
}
