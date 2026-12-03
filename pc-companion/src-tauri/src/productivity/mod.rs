//! Productivity and system tiles (info faces the PC answers): agenda from ICS feeds, top processes, memory and disks,
//! batteries, computers to wake, rules, power plans, virtual desktops, lock and displays, power, and the controls set
//! up in Settings › Productivity (productivity.json next to the deck): tasks, dev servers, scripts, services,
//! snippets, projects, window layouts, display, focus and meeting profiles, presentation keys and custom HTML.
//!
//! The phone asks with a "productivity" message ({face, op, id, value}) and gets one answer. Commands, paths, feed
//! addresses, snippet text and MACs stay on this PC: the phone only sees names and states, and runs things by id.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::extract::{Path as UrlPath, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use chrono::{NaiveDateTime, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::AppState;

mod ics;
mod push;
mod rules;
mod system;
mod tasks;
mod wol;

/// The info faces of this group and their designs (the first is the default). The phone draws them
/// (phone-app/src/productivity-widgets.tsx) and the desktop lists them (pc-companion/src/info/index.ts). Each may
/// carry up to 20 lines of `items` set on the PC: zones, checklist items, ids to show, a key, and so on.
pub const FACES: &[(&str, &[&str])] = &[
    // On the phone alone.
    ("worldclock", &["list", "cards"]),
    ("progress", &["bars", "rings"]),
    ("pomodoro", &["ring", "classic"]),
    ("focuslog", &["bars"]),
    ("water", &["glass", "compact"]),
    ("forecast", &["hourly", "daily"]),
    ("sunmoon", &["sun", "moon"]),
    ("air", &["classic", "compact"]),
    ("note", &["paper", "plain"]),
    ("checklist", &["list", "daily"]),
    ("counter", &["big", "daily"]),
    ("breathe", &["box", "relax", "even"]),
    ("label", &["heading", "banner"]),
    ("battery", &["ring", "bar"]),
    ("month", &["grid"]),
    ("stack", &["dots", "plain"]),
    ("meetingtimer", &["classic"]),
    ("prayer", &["list"]),
    ("pages", &["chips"]),
    // Answered by this PC.
    ("agenda", &["list", "next"]),
    ("processes", &["cpu", "memory"]),
    ("meters", &["bars"]),
    ("batteries", &["list", "rings"]),
    ("computers", &["list"]),
    ("rules", &["list"]),
    ("powerplans", &["list"]),
    ("desktops", &["dots"]),
    ("systemkeys", &["buttons"]),
    ("power", &["buttons"]),
    ("presentation", &["remote"]),
    ("tasks", &["list", "grid"]),
    ("devservers", &["list", "grid"]),
    ("scripts", &["list", "grid"]),
    ("services", &["list", "grid"]),
    ("snippets", &["list", "grid"]),
    ("projects", &["list", "grid"]),
    ("layouts", &["list", "grid"]),
    ("displays", &["list", "grid"]),
    ("focusmodes", &["list", "grid"]),
    ("meetings", &["list", "grid"]),
    ("html", &["plain", "clear"]),
    ("push", &["number", "gauge", "text"]),
];

pub fn styles(face: &str) -> Option<&'static [&'static str]> {
    FACES.iter().find(|(name, _)| *name == face).map(|(_, styles)| *styles)
}

// --- Settings ------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Calendar {
    pub name: String,
    /// The feed's secret address (Google's "secret address in iCal format", Outlook's published link, webcal://…).
    pub url: String,
    pub color: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Action {
    pub id: String,
    pub label: String,
    /// task, server, script, service, snippet, project, layout, display, keys, app, url, focus or meeting.
    pub kind: String,
    /// The program, service name, snippet text, folder, app, display ("\\.\DISPLAY1"), keys ("CTRL+SHIFT+M") or URL.
    pub target: String,
    /// Arguments; for a project, the editor to open it with ("code").
    pub args: String,
    pub cwd: String,
    /// Window layout: left, right, top, bottom, center or max.
    pub place: String,
    /// Display profile: the mode to set.
    pub mode: system::DisplayMode,
    /// Focus and meeting profiles: the other actions they run, in order.
    pub steps: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Computer {
    pub name: String,
    pub mac: String,
    /// A private network's broadcast address; empty is 255.255.255.255.
    pub broadcast: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct HtmlWidget {
    pub id: String,
    pub name: String,
    pub html: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub calendars: Vec<Calendar>,
    pub actions: Vec<Action>,
    pub computers: Vec<Computer>,
    pub rules: Vec<rules::Rule>,
    pub html: Vec<HtmlWidget>,
    /// Sleep, restart and shut down from the phone (held to confirm).
    pub allow_power: bool,
    /// End apps from the Top processes tile.
    pub allow_end_apps: bool,
}

fn data_path(state: &AppState, name: &str) -> Option<PathBuf> {
    state.config_dir.read().ok()?.as_ref().map(|dir| dir.join(name))
}

pub fn config(state: &AppState) -> Config {
    data_path(state, "productivity.json").and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn validate(config: &Config) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    for action in &config.actions {
        if action.id.is_empty() || action.id.len() > 64 || !ids.insert(action.id.as_str()) {
            return Err(format!("Each action needs its own id (\"{}\")", action.id));
        }
        if !["task", "server", "script", "service", "snippet", "project", "layout", "display", "keys", "app", "url", "focus", "meeting"].contains(&action.kind.as_str()) {
            return Err(format!("\"{}\" has an unknown kind \"{}\"", action.id, action.kind));
        }
    }
    if let Some(computer) = config.computers.iter().find(|c| wol::parse_mac(&c.mac).is_none()) {
        return Err(format!("{} needs a MAC address like AA:BB:CC:DD:EE:FF", computer.name));
    }
    if config.html.iter().any(|w| w.html.len() > push::MAX_BYTES) {
        return Err("A custom HTML widget is over 64 KB".into());
    }
    Ok(())
}

#[tauri::command]
pub fn get_productivity_config(state: tauri::State<'_, Arc<AppState>>) -> Config {
    config(&state)
}

#[tauri::command]
pub fn set_productivity_config(state: tauri::State<'_, Arc<AppState>>, config: Config) -> Result<(), String> {
    validate(&config)?;
    let path = data_path(&state, "productivity.json").ok_or("Settings folder isn't ready yet")?;
    std::fs::write(path, serde_json::to_vec_pretty(&config).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    calendar_cache().lock().unwrap_or_else(|p| p.into_inner()).fetched = None;
    Ok(())
}

/// Settings › Productivity: the key scripts send with pushed values.
#[tauri::command]
pub fn productivity_push_key(state: tauri::State<'_, Arc<AppState>>) -> Option<String> {
    secret(&state, "push-key")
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

// --- Calendars ------------------------------------------------------------------------------------------------------

#[derive(Default)]
struct CalendarCache {
    events: Vec<ics::Event>,
    errors: Vec<String>,
    fetched: Option<Instant>,
}

fn calendar_cache() -> &'static Mutex<CalendarCache> {
    static CACHE: OnceLock<Mutex<CalendarCache>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn local_ms(time: NaiveDateTime) -> i64 {
    // A time a DST change skips is read an hour later.
    chrono::Local.from_local_datetime(&time).earliest().or_else(|| chrono::Local.from_local_datetime(&(time + chrono::Duration::hours(1))).earliest()).map_or_else(|| time.and_utc().timestamp_millis(), |at| at.timestamp_millis())
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Fetches every feed (at most every 10 minutes); a feed that fails keeps its last events.
async fn refresh_calendars(state: &AppState, force: bool) {
    let calendars = config(state).calendars;
    {
        let cache = calendar_cache().lock().unwrap_or_else(|p| p.into_inner());
        if !force && cache.fetched.is_some_and(|at| at.elapsed() < Duration::from_secs(600)) {
            return;
        }
    }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(20)).user_agent("OpenDock").build();
    let (from, to) = (now_ms() - 86_400_000, now_ms() + 15 * 86_400_000);
    let (mut events, mut errors) = (Vec::new(), Vec::new());
    for calendar in calendars.iter().filter(|c| !c.url.trim().is_empty()) {
        let name = if calendar.name.trim().is_empty() { "Calendar".to_owned() } else { calendar.name.trim().to_owned() };
        let url = calendar.url.trim();
        let url = match url.get(..9) {
            Some(scheme) if scheme.eq_ignore_ascii_case("webcal://") => format!("https://{}", &url[9..]),
            _ => url.to_owned(),
        };
        let text = match &client {
            Ok(client) => match client.get(&url).send().await.and_then(|r| r.error_for_status()) {
                Ok(response) => response.text().await.map_err(|e| e.to_string()),
                Err(error) => Err(error.to_string()),
            },
            Err(error) => Err(error.to_string()),
        };
        match text {
            Ok(text) => events.extend(ics::parse(&text, from, to, &local_ms).into_iter().map(|mut event| {
                event.calendar = name.clone();
                event.color = calendar.color.clone();
                event
            })),
            Err(error) => {
                // The address is a secret: the error says which calendar, never where it lives.
                errors.push(format!("{name}: couldn't load ({})", error.split(" for url").next().unwrap_or("error")));
                let cache = calendar_cache().lock().unwrap_or_else(|p| p.into_inner());
                events.extend(cache.events.iter().filter(|event| event.calendar == name).cloned());
            }
        }
    }
    events.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.title.cmp(&b.title)));
    *calendar_cache().lock().unwrap_or_else(|p| p.into_inner()) = CalendarCache { events, errors, fetched: Some(Instant::now()) };
}

// --- Rules ----------------------------------------------------------------------------------------------------------

static RULES_PAUSED_UNTIL: AtomicI64 = AtomicI64::new(0);

fn rule_progress() -> &'static Mutex<HashMap<String, rules::Progress>> {
    static PROGRESS: OnceLock<Mutex<HashMap<String, rules::Progress>>> = OnceLock::new();
    PROGRESS.get_or_init(Default::default)
}

/// Sends every phone to a page of the shared deck.
fn show_page(state: &AppState, page_id: &str) {
    let profile = state.deck_config.read().ok().and_then(|deck| deck.profiles.iter().find(|profile| profile.pages.iter().any(|page| page.id == page_id)).map(|profile| profile.id.clone()));
    if let Some(profile) = profile {
        let _ = state.page_pushes.send(("*".into(), profile, page_id.to_owned()));
    }
}

fn act(state: &AppState, rule: &rules::Rule, change: &rules::Change) {
    match (rule.then.as_str(), change) {
        ("page", rules::Change::Started) => show_page(state, &rule.page),
        ("push", rules::Change::Started) => {
            let value = serde_json::from_str(&rule.push_value).unwrap_or_else(|_| Value::String(rule.push_value.clone()));
            let _ = push::set(&rule.key, value);
        }
        ("push", rules::Change::Ended) if rule.while_active => {
            push::remove(&rule.key);
        }
        // shortcut: a page switch is not undone when the rule ends; the phone stays where it was sent.
        _ => {}
    }
}

/// Checks the rules every two seconds and keeps the calendars fresh, for as long as the server runs.
pub async fn supervise(state: Arc<AppState>) {
    let mut system = sysinfo::System::new();
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if let Some(path) = data_path(&state, "push.json") {
            push::open(path);
        }
        let config = config(&state);
        if !config.calendars.is_empty() {
            refresh_calendars(&state, false).await;
        }
        let enabled: Vec<&rules::Rule> = config.rules.iter().filter(|rule| rule.enabled && !rule.id.is_empty()).collect();
        let now = now_ms();
        if enabled.is_empty() || RULES_PAUSED_UNTIL.load(Ordering::Relaxed) > now {
            rule_progress().lock().unwrap_or_else(|p| p.into_inner()).clear();
            continue;
        }
        let needs = |when: &str| enabled.iter().any(|rule| rule.when == when);
        if needs("cpu-above") {
            system.refresh_cpu_usage();
        }
        if needs("process-running") {
            system.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, sysinfo::ProcessRefreshKind::nothing());
        }
        let facts = rules::Facts {
            now: Some(chrono::Local::now().naive_local()),
            now_ms: now,
            front: if needs("app-in-front") { super::foreground_app().and_then(|app| std::path::Path::new(&app.path).file_stem().map(|stem| stem.to_string_lossy().to_ascii_lowercase())) } else { None },
            processes: system.processes().values().map(|p| p.name().to_string_lossy().trim_end_matches(".exe").to_ascii_lowercase()).collect(),
            cpu: system.global_cpu_usage(),
            idle_secs: if needs("idle") { super::claude::idle_seconds() } else { 0 },
            events: calendar_cache().lock().map(|cache| cache.events.clone()).unwrap_or_default(),
        };
        let mut progress = rule_progress().lock().unwrap_or_else(|p| p.into_inner());
        progress.retain(|id, _| enabled.iter().any(|rule| &rule.id == id));
        for rule in enabled {
            let entry = progress.entry(rule.id.clone()).or_default();
            if let Some(change) = rules::step(rule, entry, rules::check(rule, &facts), now) {
                act(&state, rule, &change);
            }
        }
    }
}

// --- The phone's questions ------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Request {
    pub face: String,
    pub op: String,
    pub id: String,
    pub value: Value,
}

/// Which configured kinds each control tile lists.
fn kinds(face: &str) -> &'static [&'static str] {
    match face {
        "tasks" => &["task"],
        "devservers" => &["server"],
        "scripts" => &["script", "app", "url"],
        "services" => &["service"],
        "snippets" => &["snippet"],
        "projects" => &["project"],
        "layouts" => &["layout"],
        "displays" => &["display"],
        "focusmodes" => &["focus"],
        "meetings" => &["meeting", "keys"],
        _ => &[],
    }
}

fn hotkey(keys: &str) -> Result<(), String> {
    let keys: Vec<String> = keys.split('+').map(|key| match key.trim().to_ascii_uppercase().as_str() {
        "CONTROL" => "CTRL".to_owned(),
        "WIN" | "CMD" | "SUPER" => "META".to_owned(),
        "ESC" => "ESCAPE".to_owned(),
        other => other.to_owned(),
    }).collect();
    if keys.len() == 1 {
        return system::press(&keys[0]);
    }
    super::run_action(super::ClientAction::Hotkey { keys })
}

fn item_state(action: &Action) -> (Option<String>, Option<String>) {
    match action.kind.as_str() {
        "task" | "server" | "script" => {
            let (state, output) = tasks::state(&action.id);
            (Some(state), (!output.is_empty()).then(|| output.lines().rev().take(12).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n")))
        }
        "service" => (Some(system::service_state(&action.target)), None),
        _ => (None, None),
    }
}

fn run(config: &Config, action: &Action, op: &str, depth: u8) -> Result<(), String> {
    match action.kind.as_str() {
        "task" | "server" | "script" if op == "stop" => tasks::stop(&action.id),
        "task" | "server" | "script" => tasks::start(&action.id, &action.target, &action.args, &action.cwd, action.kind == "server"),
        "service" => {
            let op = match op {
                "start" | "stop" | "restart" => op,
                _ if system::service_state(&action.target) == "Running" => "stop",
                _ => "start",
            };
            system::service(&action.target, op)
        }
        "snippet" => super::run_action(super::ClientAction::TypeText { text: action.target.clone() }),
        "project" if !action.args.trim().is_empty() => {
            let mut command = std::process::Command::new(if cfg!(windows) { "cmd.exe" } else { action.args.trim() });
            if cfg!(windows) {
                command.args(["/C", action.args.trim()]);
            }
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x0800_0000);
            }
            command.arg(action.target.trim()).spawn().map(|_| ()).map_err(|error| format!("Couldn't open the editor: {error}"))
        }
        "project" => super::run_action(super::ClientAction::LaunchFolder { path: action.target.clone() }),
        "layout" => system::layout(&action.target, if action.place.is_empty() { "left" } else { &action.place }),
        "display" => system::display_mode(&action.target, &action.mode),
        "keys" => hotkey(&action.target),
        "app" => super::run_action(super::ClientAction::LaunchApp { app: action.target.clone() }),
        "url" => super::run_action(super::ClientAction::OpenUrl { url: action.target.clone() }),
        "focus" | "meeting" if depth == 0 => {
            for step in &action.steps {
                if let Some(step) = config.actions.iter().find(|a| &a.id == step) {
                    run(config, step, "run", 1)?;
                    std::thread::sleep(Duration::from_millis(150));
                }
            }
            if action.target.trim().is_empty() { Ok(()) } else { hotkey(&action.target) }
        }
        _ => Err("That can't run from here".into()),
    }
}

fn power_lease() -> &'static system::PowerLease {
    static LEASE: system::PowerLease = system::PowerLease::new();
    &LEASE
}

fn batteries_cached() -> Vec<system::Battery> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<system::Battery>)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some((at, list)) = cache.lock().unwrap_or_else(|p| p.into_inner()).as_ref() {
        if at.elapsed() < Duration::from_secs(60) {
            return list.clone();
        }
    }
    let list = system::batteries();
    *cache.lock().unwrap_or_else(|p| p.into_inner()) = Some((Instant::now(), list.clone()));
    list
}

fn answer(result: Result<Value, String>) -> Value {
    match result {
        Ok(data) => json!({ "ok": true, "data": data }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

fn blocking(state: &AppState, request: &Request) -> Result<Value, String> {
    let config = config(state);
    let id = request.id.as_str();
    let done = |result: Result<(), String>| result.map(|_| Value::Null);
    match (request.face.as_str(), request.op.as_str()) {
        ("processes", "end") if config.allow_end_apps => system::end_app(id).map(|count| json!(count)),
        ("processes", "end") => Err("Turn on “End apps from the phone” in Open Dock first".into()),
        ("processes", _) => Ok(json!({ "apps": system::processes(if id == "memory" { "memory" } else { "cpu" }), "canEnd": config.allow_end_apps })),
        ("meters", _) => Ok(system::meters()),
        ("batteries", _) => Ok(json!(batteries_cached())),
        ("computers", "wake") => {
            let computer = id.parse::<usize>().ok().and_then(|index| config.computers.get(index)).ok_or("That computer is gone")?;
            done(wol::wake(&computer.mac, &computer.broadcast))
        }
        ("computers", _) => Ok(json!(config.computers.iter().enumerate().map(|(index, c)| json!({ "id": index.to_string(), "name": c.name })).collect::<Vec<_>>())),
        ("rules", "pause") => {
            let minutes = request.value.as_i64().unwrap_or(60).clamp(0, 24 * 60);
            RULES_PAUSED_UNTIL.store(if minutes == 0 { 0 } else { now_ms() + minutes * 60_000 }, Ordering::Relaxed);
            Ok(Value::Null)
        }
        ("rules", _) => {
            let progress = rule_progress().lock().map(|p| p.clone()).unwrap_or_default();
            let paused = RULES_PAUSED_UNTIL.load(Ordering::Relaxed);
            Ok(json!({
                "pausedUntil": if paused > now_ms() { Some(paused) } else { None },
                "rules": config.rules.iter().filter(|r| !r.id.is_empty()).map(|rule| {
                    let progress = progress.get(&rule.id);
                    json!({ "id": rule.id, "name": if rule.name.is_empty() { &rule.id } else { &rule.name }, "enabled": rule.enabled, "active": progress.is_some_and(|p| p.active), "detail": progress.filter(|p| p.active).map(|p| p.detail.clone()) })
                }).collect::<Vec<_>>(),
            }))
        }
        ("powerplans", "set") => done(system::set_plan(id)),
        ("powerplans", _) => Ok(json!(system::plans())),
        ("desktops", "prev") => done(system::switch_desktop(-1)),
        ("desktops", "next") => done(system::switch_desktop(1)),
        ("desktops", "go") => {
            let current = system::desktops()["index"].as_i64().unwrap_or(0);
            done(system::switch_desktop(request.value.as_i64().unwrap_or(current) - current))
        }
        ("desktops", _) => Ok(system::desktops()),
        ("systemkeys", "lock") => done(super::remote::run_system_command(super::remote::SystemCommand::Lock)),
        ("systemkeys", "displays") => done(system::displays_off()),
        ("power", op) if op == "arm" || op == "run" => {
            if !config.allow_power {
                return Err("Turn on “Power controls” in Open Dock first".into());
            }
            let command = match id {
                "sleep" => super::remote::SystemCommand::Sleep,
                "restart" => super::remote::SystemCommand::Restart,
                "shutdown" => super::remote::SystemCommand::Shutdown,
                _ => return Err("Unknown power action".into()),
            };
            if op == "arm" {
                return Ok(json!(power_lease().arm(id)));
            }
            if !power_lease().consume(id, request.value.as_str().unwrap_or("")) {
                return Err("Hold the button to confirm".into());
            }
            done(super::remote::run_system_command(command))
        }
        ("power", _) => Ok(json!({ "allowed": config.allow_power })),
        ("presentation", op) => done(system::presentation(op)),
        ("html", _) => config.html.iter().find(|w| w.id == id).map(|w| json!({ "name": w.name, "html": w.html })).ok_or_else(|| "Add this widget in Open Dock › Settings › Productivity".into()),
        ("push", _) if id.is_empty() => Ok(json!(push::all())),
        ("push", _) => Ok(json!(push::get(id))),
        (face, op) if !kinds(face).is_empty() => {
            let kinds = kinds(face);
            if op == "list" || op.is_empty() {
                return Ok(json!(config.actions.iter().filter(|a| kinds.contains(&a.kind.as_str())).map(|action| {
                    let (state, output) = item_state(action);
                    json!({ "id": action.id, "label": if action.label.is_empty() { &action.id } else { &action.label }, "kind": action.kind, "state": state, "output": output })
                }).collect::<Vec<_>>()));
            }
            let action = config.actions.iter().find(|a| a.id == id && kinds.contains(&a.kind.as_str())).ok_or("That control is gone")?;
            done(run(&config, action, op, 0))
        }
        _ => Err("Unknown tile".into()),
    }
}

pub async fn handle(state: Arc<AppState>, request: Request) -> Value {
    if request.face == "agenda" {
        refresh_calendars(&state, request.op == "refresh").await;
        let cache = calendar_cache().lock().unwrap_or_else(|p| p.into_inner());
        let now = now_ms();
        let events: Vec<&ics::Event> = cache.events.iter().filter(|e| e.end > now - 12 * 3_600_000).take(60).collect();
        return answer(Ok(json!({ "events": events, "errors": cache.errors, "configured": !config(&state).calendars.is_empty() })));
    }
    tokio::task::spawn_blocking(move || answer(blocking(&state, &request))).await.unwrap_or_else(|_| answer(Err("Failed".into())))
}

// --- Webhook API ----------------------------------------------------------------------------------------------------

fn authorized(state: &AppState, headers: &HeaderMap) -> bool {
    let Some(key) = secret(state, "push-key") else { return false };
    let given = headers.get("authorization").and_then(|value| value.to_str().ok()).and_then(|value| value.strip_prefix("Bearer ")).unwrap_or("");
    // Same length, every byte compared: no early exit to time.
    given.len() == key.len() && given.bytes().zip(key.bytes()).fold(0u8, |diff, (a, b)| diff | (a ^ b)) == 0
}

pub async fn push_list(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    if !authorized(&state, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    axum::Json(push::all()).into_response()
}

pub async fn push_set(State(state): State<Arc<AppState>>, UrlPath(key): UrlPath<String>, headers: HeaderMap, body: axum::body::Bytes) -> Response {
    if !authorized(&state, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if body.len() > push::MAX_BYTES {
        return (StatusCode::PAYLOAD_TOO_LARGE, "Values are at most 64 KB").into_response();
    }
    // JSON, or plain text as a string.
    let value = serde_json::from_slice(&body).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&body).trim().to_owned()));
    match push::set(&key, value) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, error).into_response(),
    }
}

pub async fn push_delete(State(state): State<Arc<AppState>>, UrlPath(key): UrlPath<String>, headers: HeaderMap) -> Response {
    if !authorized(&state, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if push::remove(&key) { StatusCode::NO_CONTENT.into_response() } else { StatusCode::NOT_FOUND.into_response() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_round_trip_and_checks() {
        let text = r#"{"actions":[{"id":"build","label":"Build","kind":"task","target":"cargo","args":"build"},{"id":"focus","kind":"focus","steps":["build"]}],"computers":[{"name":"NAS","mac":"AA:BB:CC:DD:EE:0F"}],"allowPower":true}"#;
        let config: Config = serde_json::from_str(text).unwrap();
        assert!(validate(&config).is_ok());
        assert!(config.allow_power && !config.allow_end_apps);
        let mut bad = config.clone();
        bad.actions[1].id = "build".into();
        assert!(validate(&bad).is_err());
        let mut bad = config.clone();
        bad.actions[0].kind = "rm-rf".into();
        assert!(validate(&bad).is_err());
        let mut bad = config;
        bad.computers[0].mac = "nope".into();
        assert!(validate(&bad).is_err());
        assert_eq!(kinds("meetings"), &["meeting", "keys"]);
    }
}
