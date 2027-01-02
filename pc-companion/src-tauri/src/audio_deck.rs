//! The audio deck: what the phone's Audio and Music widgets read and do. Mixer, device volume and balance, meters,
//! spectrum bars, emergency mute, mics off, push to talk, audio profiles, ducking, app routing, listening to PC
//! audio, the music sleep timer, and pads (radio, sounds, MIDI, OSC, playlists) configured on this PC.
//! Behaviour follows PhoneBox's Control Deck; phones only name things configured here, never paths or commands.
use crate::audio_win::{self, Audio};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ---------------------------------------------------------------- settings (kept on this PC, edited in the PC app)

/// A pad: something configured on this PC that a phone can start by id.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Pad {
    pub(crate) id: String,
    /// "radio", "sound", "midi", "osc", "playlist", "plex_playlist" or "route".
    pub(crate) kind: String,
    pub(crate) label: String,
    /// Stream URL, sound file, MIDI bytes ("B0 07 {value}"), OSC address, Spotify URI, Plex playlist id, or app name.
    pub(crate) target: String,
    /// Output device id (sound, route), MIDI port number, or OSC "host:port".
    pub(crate) device: String,
    /// Volume for sounds and radio, the {value} for MIDI and OSC.
    pub(crate) value: u8,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Level {
    /// "device" or "app".
    pub(crate) kind: String,
    pub(crate) id: String,
    pub(crate) volume: u8,
    pub(crate) muted: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Profile {
    pub(crate) id: String,
    pub(crate) label: String,
    /// "output:0".."input:2" (role 0 console, 1 multimedia, 2 communications) to a device id.
    pub(crate) defaults: HashMap<String, String>,
    pub(crate) levels: Vec<Level>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Settings {
    pub(crate) pads: Vec<Pad>,
    pub(crate) profiles: Vec<Profile>,
    /// Phones may listen to this PC's sound (off until turned on here).
    pub(crate) allow_listening: bool,
    /// Windows' Do Not Disturb goes on while a game is in front (off until turned on here).
    pub(crate) quiet_games: bool,
    /// The output listening captures; "" is the default output.
    pub(crate) listen_device: String,
    /// SoundVolumeView.exe, which app routing uses (Windows has no public call to route one app).
    pub(crate) sound_volume_view: String,
    pub(crate) spotify_client_id: String,
    /// The Spotify device playlists start on; "" lets Spotify choose.
    pub(crate) spotify_device: String,
    pub(crate) plex_url: String,
    pub(crate) plex_token: String,
    pub(crate) plex_player: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            pads: Vec::new(),
            profiles: Vec::new(),
            allow_listening: false,
            quiet_games: false,
            listen_device: String::new(),
            sound_volume_view: String::new(),
            spotify_client_id: String::new(),
            spotify_device: String::new(),
            plex_url: String::new(),
            plex_token: String::new(),
            plex_player: "http://127.0.0.1:32500".into(),
        }
    }
}

const PAD_KINDS: &[&str] = &["radio", "sound", "midi", "osc", "playlist", "plex_playlist", "route"];

fn plain(text: &str, max: usize) -> bool {
    text.len() <= max && !text.chars().any(char::is_control)
}

pub(crate) fn validate(settings: &Settings) -> Result<(), String> {
    if settings.pads.len() > 200 || settings.profiles.len() > 50 {
        return Err("Too many pads or profiles".into());
    }
    let mut ids = HashSet::new();
    for pad in &settings.pads {
        if !crate::valid_id(&pad.id) || !ids.insert(pad.id.as_str()) || !PAD_KINDS.contains(&pad.kind.as_str()) {
            return Err(format!("Pad \"{}\" has a bad id or kind", pad.label));
        }
        if !plain(&pad.label, 60) || !plain(&pad.target, 2048) || !plain(&pad.device, 512) || pad.value > 127 && pad.kind != "sound" && pad.kind != "radio" {
            return Err(format!("Pad \"{}\" has a bad field", pad.label));
        }
        let checked = match pad.kind.as_str() {
            "radio" => web_url(&pad.target).then_some(()).ok_or("Radio needs an http(s) stream address"),
            "sound" => (web_url(&pad.target) || std::path::Path::new(&pad.target).is_absolute()).then_some(()).ok_or("Sound needs a file or web address"),
            "midi" => midi_message(&pad.target, pad.value.min(127)).map(|_| ()).map_err(|_| "Use MIDI bytes like B0 07 {value}"),
            "osc" => osc_packet(&pad.target, 0.0).map(|_| ()).map_err(|_| "Use an OSC address like /mixer/fader1"),
            "playlist" => crate::music::spotify_uri(&pad.target).then_some(()).ok_or("Use a Spotify URI like spotify:playlist:…"),
            "plex_playlist" => (!pad.target.is_empty() && pad.target.bytes().all(|b| b.is_ascii_digit())).then_some(()).ok_or("Choose a Plex playlist"),
            _ => crate::app_volume::valid_name(&pad.target).then_some(()).ok_or("Name the app as its program, like spotify"),
        };
        checked.map_err(|reason| format!("{}: {reason}", pad.label))?;
    }
    for profile in &settings.profiles {
        if !crate::valid_id(&profile.id) || !plain(&profile.label, 60) || profile.levels.len() > 200 {
            return Err("A profile has a bad field".into());
        }
    }
    if !plain(&settings.spotify_client_id, 128) || !plain(&settings.plex_token, 256) || !plain(&settings.sound_volume_view, 1024) {
        return Err("A setting is too long".into());
    }
    for url in [&settings.plex_url, &settings.plex_player] {
        if !url.is_empty() && !web_url(url) {
            return Err("Plex addresses start with http:// or https://".into());
        }
    }
    Ok(())
}

fn web_url(text: &str) -> bool {
    text.len() <= 2048 && (text.starts_with("http://") || text.starts_with("https://")) && !text.contains(char::is_whitespace)
}

static PATH: Mutex<Option<PathBuf>> = Mutex::new(None);
static SETTINGS: Mutex<Option<Settings>> = Mutex::new(None);

pub(crate) fn init(config_dir: &std::path::Path) {
    *lock(&PATH) = Some(config_dir.join("audio-deck.json"));
    let saved = std::fs::read_to_string(config_dir.join("audio-deck.json")).ok().and_then(|text| serde_json::from_str::<Settings>(&text).ok());
    *lock(&SETTINGS) = Some(saved.filter(|settings| validate(settings).is_ok()).unwrap_or_default());
    std::thread::spawn(ticker);
}

pub(crate) fn settings() -> Settings {
    lock(&SETTINGS).clone().unwrap_or_default()
}

pub(crate) fn save(settings: Settings) -> Result<(), String> {
    validate(&settings)?;
    let path = lock(&PATH).clone().ok_or("Not ready")?;
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, serde_json::to_vec_pretty(&settings).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&temporary, &path).map_err(|e| e.to_string())?;
    // Pads that are gone stop playing.
    let kept: HashSet<String> = settings.pads.iter().map(|pad| pad.id.clone()).collect();
    for id in playback::playing() {
        if !kept.contains(&id) {
            playback::stop(Some(&id));
        }
    }
    *lock(&SETTINGS) = Some(settings);
    Ok(())
}

// ---------------------------------------------------------------- state

#[derive(Default)]
struct State {
    /// Ducking on, and how loud apps stay (percent of their level) while the microphone hears you.
    duck: Option<u8>,
    /// App to (its own level, the level ducking set).
    ducked: HashMap<String, (u8, u8)>,
    /// Sleep timers: player id to when it pauses (ms since the epoch).
    sleep: HashMap<String, u64>,
    /// The fade in the last 30 s of a sleep timer: player id to app to (original, applied); original None once the
    /// user moved the slider (the timer leaves that app alone).
    fades: HashMap<String, HashMap<String, (Option<u8>, u8)>>,
    /// Microphones panic could not mute; retried until the mute lands.
    panic_pending: HashSet<String>,
    /// Microphones panic or "Mics off" closed while open: "Mics on" opens these, and only these.
    mics_to_reopen: HashSet<String>,
    leases: Leases,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

fn with_state<T>(work: impl FnOnce(&mut State) -> T) -> T {
    let mut guard = lock(&STATE);
    work(guard.get_or_insert_with(State::default))
}

/// One reading serves every phone for 100 ms.
fn audio() -> Audio {
    static CACHE: Mutex<Option<(u64, Audio)>> = Mutex::new(None);
    let mut cache = lock(&CACHE);
    if let Some((at, kept)) = cache.as_ref() {
        if now().saturating_sub(*at) < 100 {
            return kept.clone();
        }
    }
    let fresh = audio_win::read();
    *cache = Some((now(), fresh.clone()));
    fresh
}

fn fresh_audio() -> Audio {
    audio_win::read()
}

// ---------------------------------------------------------------- push to talk

/// Holds share one original mute state per microphone; a hold lasts 3 s past its last renewal and 60 s at most.
#[derive(Default)]
struct Leases {
    held: HashMap<String, (String, u64, u64)>,
    original: HashMap<String, bool>,
}

impl Leases {
    fn begin(&mut self, device: &str, at: u64, read: impl Fn(&str) -> Option<bool>, write: &impl Fn(&str, bool) -> bool) -> Option<String> {
        self.sweep(at, false, write);
        if self.held.len() >= 32 {
            return None;
        }
        if !self.original.contains_key(device) {
            self.original.insert(device.to_string(), read(device)?);
        }
        if !write(device, false) {
            self.restore(device, write);
            return None;
        }
        let id = format!("{:032x}", rand::random::<u128>());
        self.held.insert(id.clone(), (device.to_string(), at, at + 3000));
        Some(id)
    }

    fn renew(&mut self, id: &str, at: u64, write: &impl Fn(&str, bool) -> bool) -> bool {
        self.sweep(at, false, write);
        match self.held.get_mut(id) {
            Some((_, started, expires)) if at - *started < 60_000 => {
                *expires = (at + 3000).min(*started + 60_000);
                true
            }
            _ => false,
        }
    }

    fn end(&mut self, id: &str, write: &impl Fn(&str, bool) -> bool) -> bool {
        let Some((device, ..)) = self.held.remove(id) else { return false };
        self.restore(&device, write);
        true
    }

    fn sweep(&mut self, at: u64, all: bool, write: &impl Fn(&str, bool) -> bool) {
        self.held.retain(|_, (_, _, expires)| !all && *expires > at);
        for device in self.original.keys().cloned().collect::<Vec<_>>() {
            self.restore(&device, write);
        }
    }

    /// Drops every hold without restoring anything; returns each held microphone's mute state from before its hold.
    fn abandon_all(&mut self) -> HashMap<String, bool> {
        self.held.clear();
        std::mem::take(&mut self.original)
    }

    fn restore(&mut self, device: &str, write: &impl Fn(&str, bool) -> bool) {
        if self.held.values().any(|(held, ..)| held == device) {
            return;
        }
        if let Some(original) = self.original.get(device).copied() {
            if write(device, original) {
                self.original.remove(device);
            }
        }
    }
}

fn mic_muted(id: &str) -> Option<bool> {
    fresh_audio().devices.into_iter().find(|device| device.id == id && device.direction == "input").map(|device| device.muted)
}

fn write_mute(id: &str, muted: bool) -> bool {
    audio_win::set_device(id, None, Some(muted), None)
}

fn retry_panic_mutes(state: &mut State) {
    state.panic_pending.retain(|id| !write_mute(id, true));
}

// ---------------------------------------------------------------- the phone's reads

/// What every audio and music widget reads: devices, apps, pads, profiles and the deck's own state.
pub(crate) fn snapshot() -> Value {
    let audio = audio();
    let settings = settings();
    let playing = playback::playing();
    let (player, shuffle, repeat) = crate::system_media::player_modes();
    let (ducking, sleep, mics_to_unmute) = with_state(|state| {
        let present: HashSet<&str> = audio.devices.iter().filter(|d| d.direction == "input").map(|d| d.id.as_str()).collect();
        (state.duck, state.sleep.iter().map(|(player, at)| json!({ "player": player, "at": at })).collect::<Vec<_>>(), state.mics_to_reopen.iter().filter(|id| present.contains(id.as_str())).count())
    });
    json!({
        "available": audio.available,
        "devices": audio.devices,
        "apps": audio.apps,
        "pads": settings.pads.iter().map(|pad| json!({ "id": pad.id, "kind": pad.kind, "label": pad.label, "playing": playing.contains(&pad.id) })).collect::<Vec<_>>(),
        "profiles": settings.profiles.iter().map(|profile| json!({ "id": profile.id, "label": profile.label })).collect::<Vec<_>>(),
        "ducking": ducking,
        "sleep": sleep,
        "micsToUnmute": mics_to_unmute,
        "allowListening": settings.allow_listening,
        "player": player,
        "shuffle": shuffle,
        "repeat": repeat,
        "routing": !settings.sound_volume_view.is_empty(),
    })
}

/// A phone's request to change something. `Ok` carries extra reply fields (a push-to-talk lease, mic and camera state).
pub(crate) fn act(kind: &str, id: &str, op: &str, value: Option<i64>, muted: Option<bool>, lease: Option<&str>) -> Result<Value, String> {
    if id.len() > 2048 || op.len() > 64 || lease.is_some_and(|lease| lease.len() > 64) {
        return Err("Invalid control request".into());
    }
    let level = value.map(|value| value.clamp(0, 100) as u8);
    let unavailable = || "This control is unavailable on the selected device".to_string();
    match kind {
        "device" => {
            if value.is_none() && muted.is_none() {
                return Err("Choose a volume or mute state".into());
            }
            if !audio().devices.iter().any(|device| device.id == id) || value.is_some_and(|value| !(0..=100).contains(&value)) {
                return Err("Audio device is unavailable".into());
            }
            let channel = match op { "left" => Some(0), "right" => Some(1), _ => None };
            if !audio_win::set_device(id, level, muted, channel) {
                return Err(unavailable());
            }
            // The user's own mute choice ends a pending panic mute and what "Mics on" would do for this microphone.
            if muted.is_some() {
                with_state(|state| {
                    state.panic_pending.remove(id);
                    state.mics_to_reopen.remove(id);
                });
            }
        }
        "app" => {
            if value.is_none() && muted.is_none() {
                return Err("Choose a volume or mute state".into());
            }
            if !crate::app_volume::valid_name(id) || !audio_win::set_app(id, level, muted) {
                return Err("Application audio session ended".into());
            }
        }
        "default" => {
            let role = match op { "" | "all" => None, "console" => Some(0), "media" => Some(1), "communications" => Some(2), _ => return Err("Unknown audio role".into()) };
            if !audio().devices.iter().any(|device| device.id == id) || !audio_win::set_default(id, role) {
                return Err(unavailable());
            }
        }
        "ptt" => {
            return with_state(|state| {
                retry_panic_mutes(state);
                let at = now();
                if op == "begin" {
                    // A microphone panic could not mute stays closed to push to talk until the mute lands.
                    let lease = if state.panic_pending.contains(id) { None } else { state.leases.begin(id, at, mic_muted, &write_mute) };
                    return lease.map(|lease| json!({ "lease": lease })).ok_or_else(|| "Microphone is unavailable".to_string());
                }
                let lease = lease.unwrap_or_default();
                let ok = match op { "renew" => state.leases.renew(lease, at, &write_mute), "end" => state.leases.end(lease, &write_mute), _ => false };
                if ok { Ok(json!({})) } else { Err(unavailable()) }
            });
        }
        "duck" => with_state(|state| state.duck = (op != "off").then(|| level.unwrap_or(25))),
        "sleep" => {
            if level.is_some_and(|minutes| minutes > 0) && crate::system_media::player_modes().0.as_deref() != Some(id) {
                return Err("Select an active media player".into());
            }
            with_state(|state| {
                restore_fade(state, id);
                match value {
                    Some(minutes) if minutes > 0 => {
                        state.sleep.insert(id.to_string(), now() + minutes.clamp(1, 360) as u64 * 60_000);
                    }
                    _ => {
                        state.sleep.remove(id);
                    }
                }
            });
        }
        "panic" => return panic(true),
        "mics-off" => return panic(false),
        "mics-on" => return mics_on(),
        "profile" => return apply_profile(id).map(|_| json!({})),
        "pad" => return pad(id, op, value),
        "sound-stop" => playback::stop(None),
        "shuffle" => {
            if !crate::system_media::set_shuffle(op == "on") {
                return Err("This player has no shuffle".into());
            }
        }
        "repeat" => {
            if !["none", "track", "list"].contains(&op) || !crate::system_media::set_repeat(op) {
                return Err("This player has no repeat".into());
            }
        }
        _ => return Err("Unknown control action".into()),
    }
    Ok(json!({}))
}

/// Emergency mute (`outputs`: every speaker and microphone) or "Mics off, camera off" (microphones only, then the
/// OBS virtual camera). Microphones that were open are remembered for "Mics on".
fn panic(outputs: bool) -> Result<Value, String> {
    let audio = fresh_audio();
    let targets: Vec<_> = audio.devices.iter().filter(|device| outputs || device.direction == "input").collect();
    if !outputs && targets.is_empty() {
        return Ok(json!({ "ok": false, "error": "No microphone could be muted · Camera not turned off: OBS is not connected", "mics": "unavailable", "camera": "not-connected" }));
    }
    if !audio.available || targets.is_empty() {
        return Err("Audio is unavailable".into());
    }
    let all = with_state(|state| {
        // Held across the mutes: a hold beginning in between would save the open state and reopen it later.
        let held = state.leases.abandon_all();
        let mut all = true;
        for device in &targets {
            let input = device.direction == "input";
            let open_at_rest = held.get(&device.id).map_or(!device.muted, |muted_before| !muted_before);
            if input && open_at_rest {
                state.mics_to_reopen.insert(device.id.clone());
            }
            let muted_now = write_mute(&device.id, true);
            if muted_now {
                state.panic_pending.remove(&device.id);
            } else if input {
                state.panic_pending.insert(device.id.clone());
            }
            all &= muted_now;
        }
        all
    });
    if outputs {
        return if all { Ok(json!({})) } else { Err("This control is unavailable on the selected device".into()) };
    }
    // shortcut: Open Dock has no OBS connection yet, so the camera step always reports "not connected" (and the tap
    // as not fully done, as PhoneBox does without OBS); stop the virtual camera here once OBS lands (group C).
    let text = if all { "Microphones muted" } else { "A microphone could not be muted; retrying" };
    Ok(json!({ "ok": false, "error": format!("{text} · Camera not turned off: OBS is not connected"), "mics": if all { "muted" } else { "pending" }, "camera": "not-connected" }))
}

/// Opens the microphones panic or "Mics off" closed while they were open, and no other.
fn mics_on() -> Result<Value, String> {
    let audio = fresh_audio();
    if !audio.available {
        return Err("Audio is unavailable".into());
    }
    with_state(|state| {
        let mics: Vec<String> = audio.devices.iter().filter(|d| d.direction == "input" && state.mics_to_reopen.contains(&d.id)).map(|d| d.id.clone()).collect();
        state.mics_to_reopen.retain(|id| mics.contains(id));
        if mics.is_empty() {
            return Err("No microphone muted by Open Dock to unmute".into());
        }
        let mut all = true;
        for id in mics {
            state.panic_pending.remove(&id);
            let opened = write_mute(&id, false);
            if opened {
                state.mics_to_reopen.remove(&id);
                // A talk key held now would otherwise close it again when released.
                if let Some(original) = state.leases.original.get_mut(&id) {
                    *original = false;
                }
            }
            all &= opened;
        }
        if all { Ok(json!({ "mics": "unmuted" })) } else { Err("A microphone could not be unmuted".into()) }
    })
}

// ---------------------------------------------------------------- profiles

/// The current defaults and levels as a new profile, for the PC app to name and save.
pub(crate) fn capture_profile() -> Result<Profile, String> {
    let audio = fresh_audio();
    if !audio.available {
        return Err("Audio is unavailable".into());
    }
    let mut defaults = HashMap::new();
    for device in &audio.devices {
        for role in &device.default_for {
            defaults.insert(format!("{}:{role}", device.direction), device.id.clone());
        }
    }
    let levels = audio.devices.iter().map(|d| Level { kind: "device".into(), id: d.id.clone(), volume: d.volume, muted: d.muted })
        .chain(audio.apps.iter().map(|a| Level { kind: "app".into(), id: a.app.clone(), volume: a.volume, muted: a.muted }))
        .collect();
    Ok(Profile { id: format!("profile-{:012x}", rand::random::<u64>() >> 16), label: "Audio profile".into(), defaults, levels })
}

#[cfg(windows)]
pub(crate) fn quiet_games() -> bool {
    settings().quiet_games
}

/// An audio profile named "Game" is applied when a game comes to the front.
pub(crate) fn game_started() {
    let Some(profile) = settings().profiles.into_iter().find(|profile| profile.label.trim().eq_ignore_ascii_case("game")) else { return };
    std::thread::spawn(move || {
        let _ = apply_profile(&profile.id);
    });
}

fn apply_profile(id: &str) -> Result<(), String> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _gate = lock(&ONE_AT_A_TIME);
    let profile = settings().profiles.into_iter().find(|profile| profile.id == id).ok_or("No such profile")?;
    let before = fresh_audio();
    for level in &profile.levels {
        if level.kind == "device" && !before.devices.iter().any(|d| d.id == level.id) || level.volume > 100 {
            return Err("A profile's audio target is unavailable; refresh the profile on the PC".into());
        }
    }
    let mut roles = Vec::new();
    for (key, device) in &profile.defaults {
        let (direction, role) = key.split_once(':').and_then(|(d, r)| Some((d, r.parse::<u8>().ok().filter(|r| *r <= 2)?))).ok_or("A profile's default device is unavailable")?;
        if !before.devices.iter().any(|d| d.id == *device && d.direction == direction) {
            return Err("A profile's default device is unavailable".into());
        }
        roles.push((device, role));
    }
    for level in &profile.levels {
        if level.kind == "app" {
            // An app that isn't playing now has nothing to set.
            if before.apps.iter().any(|app| app.app == level.id) && !audio_win::set_app(&level.id, Some(level.volume), Some(level.muted)) {
                return Err("An application level could not be restored".into());
            }
        } else if !audio_win::set_device(&level.id, Some(level.volume), Some(level.muted), None) {
            return Err("Profile could not be applied completely".into());
        }
    }
    for (device, role) in roles {
        if !audio_win::set_default(device, Some(role)) {
            return Err("A profile's audio role could not be restored".into());
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- pads

fn pad(id: &str, op: &str, value: Option<i64>) -> Result<Value, String> {
    let settings = settings();
    let pad = settings.pads.iter().find(|pad| pad.id == id).ok_or("Choose a configured control on the PC")?;
    match pad.kind.as_str() {
        "sound" if op == "stop" => playback::stop(Some(id)),
        "sound" => playback::play(id, &pad.target, &pad.device, pad.value.min(100))?,
        "radio" => {
            // A tap on a playing station stops it.
            if op == "stop" || op == "toggle" && playback::playing().contains(&pad.id) {
                playback::stop(Some(id));
            } else {
                for radio in settings.pads.iter().filter(|other| other.kind == "radio" && other.id != pad.id) {
                    playback::stop(Some(&radio.id));
                }
                if crate::system_media::player_modes().0.is_some() {
                    pause_chosen_player();
                }
                playback::play(id, &pad.target, "", pad.value.min(100))?;
            }
        }
        "midi" => {
            let port: u32 = pad.device.parse().map_err(|_| "Choose a MIDI output port")?;
            let packed = midi_message(&pad.target, value.map_or(pad.value, |v| v.clamp(0, 127) as u8))?;
            midi::send(port, packed)?;
        }
        "osc" => send_osc(&pad.device, &pad.target, value.map_or(pad.value as f32, |v| v as f32))?,
        "playlist" => {
            crate::music::spotify_play_uri(&pad.target, &settings.spotify_device)?;
            stop_radios(&settings);
        }
        "plex_playlist" => {
            crate::music::plex_play_playlist(&settings, &pad.target)?;
            stop_radios(&settings);
        }
        _ => route(&settings, pad)?,
    }
    Ok(json!({}))
}

fn stop_radios(settings: &Settings) {
    for radio in settings.pads.iter().filter(|pad| pad.kind == "radio") {
        playback::stop(Some(&radio.id));
    }
}

fn pause_chosen_player() {
    if let (Some(player), ..) = crate::system_media::player_modes() {
        crate::system_media::pause_player(&player);
    }
}

/// Sends one app's sound to an output with SoundVolumeView (/SetAppDefault), as PhoneBox does on Windows.
fn route(settings: &Settings, pad: &Pad) -> Result<(), String> {
    let tool = std::path::Path::new(&settings.sound_volume_view);
    if settings.sound_volume_view.is_empty() || !tool.is_file() {
        return Err("Choose SoundVolumeView on the PC to use application routing".into());
    }
    if !audio().devices.iter().any(|device| device.id == pad.device && device.direction == "output") {
        return Err("Choose an application and an active output device".into());
    }
    let status = crate::quiet(&mut std::process::Command::new(tool))
        .args(["/SetAppDefault", &pad.device, "all", &pad.target])
        .status()
        .map_err(|_| "The application routing request failed")?;
    if status.success() { Ok(()) } else { Err("The application routing request failed".into()) }
}

/// MIDI wire-order bytes ("B0 07 {value}"), packed for midiOutShortMsg. System messages and SysEx are refused.
pub(crate) fn midi_message(message: &str, value: u8) -> Result<u32, String> {
    if value > 127 {
        return Err("MIDI values run 0 to 127".into());
    }
    let pieces: Vec<&str> = message.split([' ', ',', ':']).filter(|piece| !piece.is_empty()).collect();
    if !(2..=3).contains(&pieces.len()) {
        return Err("Use MIDI wire-order bytes, e.g. B0 07 {value}".into());
    }
    let bytes = pieces.iter()
        .map(|piece| if *piece == "{value}" { Ok(value) } else { u8::from_str_radix(piece, 16).map_err(|_| "Invalid MIDI byte".to_string()) })
        .collect::<Result<Vec<u8>, String>>()?;
    if !(0x80..0xF0).contains(&bytes[0]) || bytes[1..].iter().any(|byte| *byte > 127) {
        return Err("Invalid MIDI channel message".into());
    }
    let length = if matches!(bytes[0] & 0xF0, 0xC0 | 0xD0) { 2 } else { 3 };
    if bytes.len() != length {
        return Err("Wrong MIDI message length".into());
    }
    Ok(bytes[0] as u32 | (bytes[1] as u32) << 8 | bytes.get(2).map_or(0, |byte| (*byte as u32) << 16))
}

/// An OSC message with one float argument.
pub(crate) fn osc_packet(address: &str, value: f32) -> Result<Vec<u8>, String> {
    if !address.starts_with('/') || address.len() > 256 || address.bytes().any(|b| !(33..=126).contains(&b)) {
        return Err("Invalid OSC address".into());
    }
    let padded = |text: &str| {
        let mut bytes = text.as_bytes().to_vec();
        bytes.resize((text.len() + 4) / 4 * 4, 0);
        bytes
    };
    let mut packet = padded(address);
    packet.extend(padded(",f"));
    packet.extend(value.to_be_bytes());
    Ok(packet)
}

fn send_osc(endpoint: &str, address: &str, value: f32) -> Result<(), String> {
    use std::net::ToSocketAddrs;
    let target = endpoint.to_socket_addrs().ok().and_then(|mut addresses| addresses.next()).ok_or("Configure an OSC host and port")?;
    let socket = std::net::UdpSocket::bind(if target.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }).map_err(|e| e.to_string())?;
    socket.send_to(&osc_packet(address, value)?, target).map(|_| ()).map_err(|e| e.to_string())
}

/// MIDI output ports by number, for the PC app.
pub(crate) fn midi_ports() -> Vec<String> {
    midi::ports()
}

mod midi {
    #[cfg(windows)]
    pub(super) fn send(port: u32, message: u32) -> Result<(), String> {
        use windows::Win32::Media::Audio::{midiOutClose, midiOutOpen, midiOutShortMsg, HMIDIOUT, CALLBACK_NULL};
        // SAFETY: the handle is opened, used and closed here.
        unsafe {
            let mut handle = HMIDIOUT::default();
            if midiOutOpen(&mut handle, port, None, None, CALLBACK_NULL) != 0 {
                return Err("The MIDI port is unavailable".into());
            }
            let sent = midiOutShortMsg(handle, message);
            midiOutClose(handle);
            if sent == 0 { Ok(()) } else { Err("The MIDI port refused the message".into()) }
        }
    }

    #[cfg(windows)]
    pub(super) fn ports() -> Vec<String> {
        use windows::Win32::Media::Audio::{midiOutGetDevCapsW, midiOutGetNumDevs, MIDIOUTCAPSW};
        // SAFETY: the caps struct is ours and its size is passed with it.
        unsafe {
            (0..midiOutGetNumDevs()).map(|port| {
                let mut caps = MIDIOUTCAPSW::default();
                midiOutGetDevCapsW(port as usize, &mut caps, std::mem::size_of::<MIDIOUTCAPSW>() as u32);
                let name = caps.szPname;
                String::from_utf16_lossy(&name[..name.iter().position(|c| *c == 0).unwrap_or(name.len())])
            }).collect()
        }
    }

    #[cfg(not(windows))]
    pub(super) fn send(_port: u32, _message: u32) -> Result<(), String> {
        Err("MIDI is only on Windows".into())
    }

    #[cfg(not(windows))]
    pub(super) fn ports() -> Vec<String> {
        Vec::new()
    }
}

/// Sounds and radio streams played on this PC (Windows' own media player, which also plays HLS).
mod playback {
    #[cfg(windows)]
    use windows::Media::Playback::{MediaPlaybackState, MediaPlayer};
    #[cfg(windows)]
    static PLAYERS: std::sync::Mutex<Vec<(String, MediaPlayer)>> = std::sync::Mutex::new(Vec::new());

    #[cfg(windows)]
    pub(super) fn play(id: &str, source: &str, device: &str, volume: u8) -> Result<(), String> {
        use windows::core::HSTRING;
        use windows::Devices::Enumeration::DeviceInformation;
        use windows::Foundation::Uri;
        use windows::Media::Core::MediaSource;
        stop(Some(id));
        let fail = |_| "Radio stream or sound is unavailable".to_string();
        let player = MediaPlayer::new().map_err(fail)?;
        let uri = if super::web_url(source) {
            Uri::CreateUri(&HSTRING::from(source)).map_err(fail)?
        } else {
            let path = std::path::Path::new(source);
            if !path.is_file() {
                return Err("The sound file is missing".into());
            }
            let path = path.canonicalize().map_err(|_| "The sound file is missing")?;
            let text = path.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/");
            Uri::CreateUri(&HSTRING::from(format!("file:///{text}"))).map_err(fail)?
        };
        player.SetSource(&MediaSource::CreateFromUri(&uri).map_err(fail)?).map_err(fail)?;
        player.SetVolume(volume as f64 / 100.0).map_err(fail)?;
        if !device.is_empty() {
            // WinRT names the same endpoint by its device interface path.
            let path = format!(r"\\?\SWD#MMDEVAPI#{device}#{{e6327cad-dcec-4949-ae8a-991e976a79d2}}");
            let info = DeviceInformation::CreateFromIdAsync(&HSTRING::from(path)).and_then(|op| op.join()).map_err(|_| "Selected audio output device is unavailable")?;
            player.SetAudioDevice(&info).map_err(fail)?;
        }
        player.Play().map_err(fail)?;
        super::lock(&PLAYERS).push((id.to_string(), player));
        Ok(())
    }

    #[cfg(windows)]
    pub(super) fn stop(id: Option<&str>) {
        super::lock(&PLAYERS).retain(|(key, player)| {
            let keep = id.is_some_and(|id| id != key);
            if !keep {
                let _ = player.Pause();
                let _ = player.Close();
            }
            keep
        });
    }

    /// Pads playing now; finished sounds are let go.
    #[cfg(windows)]
    pub(super) fn playing() -> Vec<String> {
        let mut players = super::lock(&PLAYERS);
        players.retain(|(_, player)| {
            let session = player.PlaybackSession().ok();
            let state = session.as_ref().and_then(|session| session.PlaybackState().ok());
            let ended = state == Some(MediaPlaybackState::Paused)
                && session.as_ref().is_some_and(|s| s.Position().ok().zip(s.NaturalDuration().ok()).is_some_and(|(at, length)| length.Duration > 0 && at.Duration >= length.Duration));
            let alive = matches!(state, Some(MediaPlaybackState::Playing | MediaPlaybackState::Opening | MediaPlaybackState::Buffering)) && !ended;
            if !alive {
                let _ = player.Close();
            }
            alive
        });
        players.iter().map(|(id, _)| id.clone()).collect()
    }

    #[cfg(not(windows))]
    pub(super) fn play(_id: &str, _source: &str, _device: &str, _volume: u8) -> Result<(), String> {
        Err("Playing sounds is only on Windows".into())
    }
    #[cfg(not(windows))]
    pub(super) fn stop(_id: Option<&str>) {}
    #[cfg(not(windows))]
    pub(super) fn playing() -> Vec<String> {
        Vec::new()
    }
}

// ---------------------------------------------------------------- the 250 ms tick: ducking, sleep timers, holds

fn ticker() {
    loop {
        std::thread::sleep(std::time::Duration::from_millis(250));
        with_state(|state| {
            retry_panic_mutes(state);
            state.leases.sweep(now(), false, &write_mute);
        });
        tick_sleep();
        tick_duck();
    }
}

fn tick_duck() {
    let Some(percent) = with_state(|state| state.duck) else {
        restore_ducking();
        return;
    };
    let audio = audio();
    // The microphone hears you: an open input above the speech threshold.
    if !audio.devices.iter().any(|d| d.direction == "input" && !d.muted && d.peak > 0.035) {
        restore_ducking();
        return;
    }
    with_state(|state| {
        for app in &audio.apps {
            let fading = state.fades.values().any(|fade| fade.contains_key(&app.app));
            if fading || state.ducked.contains_key(&app.app) {
                continue;
            }
            let applied = (app.volume as f32 * percent as f32 / 100.0).round() as u8;
            if audio_win::set_app(&app.app, Some(applied), None) {
                state.ducked.insert(app.app.clone(), (app.volume, applied));
            }
        }
    });
}

fn restore_ducking() {
    with_state(|state| {
        if state.ducked.is_empty() {
            return;
        }
        let audio = fresh_audio();
        for (app, (original, applied)) in state.ducked.drain() {
            // A level the user changed meanwhile is theirs.
            if audio.apps.iter().any(|a| a.app == app && a.volume == applied) {
                audio_win::set_app(&app, Some(original), None);
            }
        }
    });
}

/// Whether a media player id ("Spotify.exe", "SpotifyAB.SpotifyMusic_…!Spotify") is this app.
pub(crate) fn player_is_app(player: &str, app: &str) -> bool {
    let clean = |text: &str| text.strip_suffix(".exe").or_else(|| text.strip_suffix(".EXE")).unwrap_or(text).to_lowercase();
    let name = clean(app);
    name.len() > 2 && (clean(player) == name || player.split_once('!').is_some_and(|(_, tail)| clean(tail) == name))
}

/// The fade in the last 30 s: the level that leaves `remaining` ms, from `original`.
pub(crate) fn faded(original: u8, remaining: u64) -> u8 {
    (original as f64 * (remaining as f64 / 30_000.0).clamp(0.0, 1.0)).round() as u8
}

fn restore_fade(state: &mut State, player: &str) {
    let Some(saved) = state.fades.remove(player) else { return };
    let audio = fresh_audio();
    for (app, (original, applied)) in saved {
        if let Some(original) = original {
            if audio.apps.iter().any(|a| a.app == app && a.volume == applied) {
                audio_win::set_app(&app, Some(original), None);
            }
        }
    }
}

fn tick_sleep() {
    let timers: Vec<(String, u64)> = with_state(|state| state.sleep.iter().map(|(p, at)| (p.clone(), *at)).collect());
    for (player, deadline) in timers {
        let remaining = deadline.saturating_sub(now());
        if remaining <= 30_000 {
            let audio = fresh_audio();
            with_state(|state| {
                if state.sleep.get(&player) != Some(&deadline) {
                    return;
                }
                let saved = state.fades.entry(player.clone()).or_default();
                for app in audio.apps.iter().filter(|app| player_is_app(&player, &app.app)) {
                    // Ducking gives its level back first; the fade reads it on the next tick.
                    if let Some((original, applied)) = state.ducked.remove(&app.app) {
                        if app.volume == applied && audio_win::set_app(&app.app, Some(original), None) {
                            saved.entry(app.app.clone()).or_insert((Some(original), original));
                            continue;
                        }
                    }
                    let level = *saved.entry(app.app.clone()).or_insert((Some(app.volume), app.volume));
                    let Some(original) = level.0 else { continue };
                    if app.volume != level.1 {
                        // A manual volume change takes the app back from the timer.
                        saved.insert(app.app.clone(), (None, app.volume));
                        continue;
                    }
                    let volume = faded(original, remaining);
                    if audio_win::set_app(&app.app, Some(volume), None) {
                        saved.insert(app.app.clone(), (Some(original), volume));
                    }
                }
            });
        }
        if remaining == 0 {
            crate::system_media::pause_player(&player);
            with_state(|state| {
                if state.sleep.get(&player) == Some(&deadline) {
                    state.sleep.remove(&player);
                    restore_fade(state, &player);
                }
            });
        }
    }
}

// ---------------------------------------------------------------- spectrum bars

const BANDS: usize = 48;
const FFT_SIZE: usize = 2048;

/// Band levels (0–100) of the last FFT_SIZE mono samples: Hann window, FFT, the loudest bin in each of 48 log-spaced
/// bands from 40 Hz to 16 kHz, in dB with a 3 dB/octave treble lift, from -66 to -6 dB.
pub(crate) fn analyze(samples: &[f32], rate: u32) -> Vec<u8> {
    let n = FFT_SIZE;
    let mut re: Vec<f64> = (0..n).map(|i| {
        let window = 0.5 * (1.0 - (2.0 * std::f64::consts::PI * i as f64 / (n - 1) as f64).cos());
        samples.get(i).filter(|s| s.is_finite()).map_or(0.0, |s| *s as f64 * window)
    }).collect();
    let mut im = vec![0.0; n];
    fft(&mut re, &mut im);
    let bin_hz = rate as f64 / n as f64;
    let top = 16_000f64.min(rate as f64 / 2.0 * 0.95);
    (0..BANDS).map(|band| {
        let lo = 40.0 * (top / 40.0).powf(band as f64 / BANDS as f64);
        let hi = 40.0 * (top / 40.0).powf((band + 1) as f64 / BANDS as f64);
        let i0 = ((lo / bin_hz).floor() as usize).max(1);
        let i1 = (((hi / bin_hz).ceil() as usize).saturating_sub(1)).min(n / 2 - 1).max(i0);
        let peak = (i0..=i1).map(|i| (re[i] * re[i] + im[i] * im[i]).sqrt()).fold(0.0, f64::max);
        let amp = peak * 4.0 / n as f64;
        let db = 20.0 * (amp + 1e-9).log10() + 3.0 * ((lo * hi).sqrt() / 1000.0).log2();
        (((db + 66.0) / 60.0).clamp(0.0, 1.0) * 100.0).round() as u8
    }).collect()
}

/// In-place radix-2 FFT; the length is a power of two.
fn fft(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let angle = -2.0 * std::f64::consts::PI / len as f64;
        let (wr, wi) = (angle.cos(), angle.sin());
        for start in (0..n).step_by(len) {
            let (mut cr, mut ci) = (1.0, 0.0);
            for k in 0..len / 2 {
                let (a, b) = (start + k, start + k + len / 2);
                let tr = re[b] * cr - im[b] * ci;
                let ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
                (cr, ci) = (cr * wr - ci * wi, cr * wi + ci * wr);
            }
        }
        len <<= 1;
    }
}

struct Spectrum {
    wanted_until: u64,
    running: bool,
    bands: Vec<u8>,
}

static SPECTRUM: Mutex<Spectrum> = Mutex::new(Spectrum { wanted_until: 0, running: false, bands: Vec::new() });

/// The latest bands. Asking keeps the capture running for 5 s; nothing is captured while no phone shows the bars.
// shortcut: loopback on outputs with a software volume (HDMI) captures after the volume, so bars sit low at a low
// slider; PhoneBox boosts by the master dB. Add that gain if users report flat bars on monitors.
pub(crate) fn spectrum() -> Vec<u8> {
    let mut spectrum = lock(&SPECTRUM);
    spectrum.wanted_until = now() + 5000;
    if !spectrum.running {
        spectrum.running = true;
        std::thread::spawn(|| {
            let mut ring = vec![0f32; FFT_SIZE];
            let mut at = 0;
            let mut last = 0;
            let result = audio_win::capture("", |frames, rate| {
                for pair in frames.chunks_exact(2) {
                    ring[at] = (pair[0] + pair[1]) / 2.0;
                    at = (at + 1) % FFT_SIZE;
                }
                let mut spectrum = lock(&SPECTRUM);
                if now() - last >= 33 {
                    last = now();
                    let ordered: Vec<f32> = ring[at..].iter().chain(&ring[..at]).copied().collect();
                    // Nothing playing: an idle output sends no packets, so the bars fall to zero.
                    spectrum.bands = if frames.is_empty() { vec![0; BANDS] } else { analyze(&ordered, rate) };
                }
                now() < spectrum.wanted_until
            });
            let mut spectrum = lock(&SPECTRUM);
            spectrum.running = false;
            if result.is_err() {
                spectrum.bands.clear();
            }
        });
    }
    spectrum.bands.clone()
}

// ---------------------------------------------------------------- listen to PC audio

static TICKETS: Mutex<Vec<(String, u64)>> = Mutex::new(Vec::new());
static LISTENERS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A one-use ticket for the /listen stream, good for 30 s. Only while listening is allowed on this PC.
pub(crate) fn listen_ticket() -> Result<String, String> {
    if !settings().allow_listening {
        return Err("Turn on listening in Open Dock on the PC".into());
    }
    let ticket = format!("{:032x}", rand::random::<u128>());
    let mut tickets = lock(&TICKETS);
    tickets.retain(|(_, until)| *until > now());
    tickets.push((ticket.clone(), now() + 30_000));
    Ok(ticket)
}

fn take_ticket(ticket: &str) -> bool {
    let mut tickets = lock(&TICKETS);
    let before = tickets.len();
    tickets.retain(|(known, until)| known != ticket || *until <= now());
    before != tickets.len()
}

/// A WAV header for an endless 16-bit stereo stream.
pub(crate) fn wav_header(rate: u32) -> Vec<u8> {
    let mut header = Vec::with_capacity(44);
    header.extend(b"RIFF");
    header.extend(u32::MAX.to_le_bytes());
    header.extend(b"WAVEfmt ");
    header.extend(16u32.to_le_bytes());
    header.extend(1u16.to_le_bytes());
    header.extend(2u16.to_le_bytes());
    header.extend(rate.to_le_bytes());
    header.extend((rate * 4).to_le_bytes());
    header.extend(4u16.to_le_bytes());
    header.extend(16u16.to_le_bytes());
    header.extend(b"data");
    header.extend((u32::MAX - 36).to_le_bytes());
    header
}

/// GET /listen?ticket=…: this PC's sound as an endless WAV. Ends when listening is turned off or the phone stops reading.
pub(crate) async fn listen(axum::extract::Query(query): axum::extract::Query<HashMap<String, String>>) -> axum::response::Response {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;
    let ticket = query.get("ticket").map(String::as_str).unwrap_or_default();
    if !settings().allow_listening || !take_ticket(ticket) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if LISTENERS.fetch_add(1, std::sync::atomic::Ordering::SeqCst) >= 2 {
        LISTENERS.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    let device = settings().listen_device;
    let (sender, receiver) = tokio::sync::mpsc::channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        let mut started = false;
        let mut checked = now();
        let _ = audio_win::capture(&device, |frames, rate| {
            if !started {
                started = true;
                if sender.blocking_send(wav_header(rate)).is_err() {
                    return false;
                }
            }
            if now() - checked > 1000 {
                checked = now();
                let current = settings();
                if !current.allow_listening || current.listen_device != device {
                    return false;
                }
            }
            if frames.is_empty() {
                return !sender.is_closed();
            }
            let pcm: Vec<u8> = frames.iter().flat_map(|s| ((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes()).collect();
            // A phone that falls behind loses a chunk instead of holding the capture.
            !matches!(sender.try_send(pcm), Err(tokio::sync::mpsc::error::TrySendError::Closed(_)))
        });
        LISTENERS.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    });
    let stream = futures_util::stream::unfold(receiver, |mut receiver| async move {
        receiver.recv().await.map(|chunk| (Ok::<_, std::io::Error>(axum::body::Bytes::from(chunk)), receiver))
    });
    ([(axum::http::header::CONTENT_TYPE, "audio/wav"), (axum::http::header::CACHE_CONTROL, "no-store")], axum::body::Body::from_stream(stream)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn midi_messages_pack_in_wire_order() {
        assert_eq!(midi_message("B0 07 {value}", 100), Ok(0xB0 | 0x07 << 8 | 100 << 16));
        assert_eq!(midi_message("C1,05", 0), Ok(0xC1 | 0x05 << 8));
        assert!(midi_message("F0 01 02", 0).is_err(), "system messages are refused");
        assert!(midi_message("B0 07", 0).is_err(), "a control change needs three bytes");
        assert!(midi_message("C0 05 06", 0).is_err(), "a program change has two");
        assert!(midi_message("90 80 10", 0).is_err(), "data bytes stay under 128");
        assert!(midi_message("B0 07 {value}", 128).is_err());
    }

    #[test]
    fn osc_packets_are_padded_big_endian() {
        let packet = osc_packet("/a", 1.0).unwrap();
        assert_eq!(packet, [b'/', b'a', 0, 0, b',', b'f', 0, 0, 0x3f, 0x80, 0, 0]);
        assert_eq!(osc_packet("/abc", 0.0).unwrap().len(), 8 + 4 + 4, "a 4-byte address gets 4 zero bytes");
        assert!(osc_packet("a", 0.0).is_err() && osc_packet("/a b", 0.0).is_err());
    }

    #[test]
    fn holds_share_one_original_and_restore_it() {
        use std::cell::RefCell;
        let muted = RefCell::new(true);
        let read = |_: &str| Some(*muted.borrow());
        let write = |_: &str, value: bool| { *muted.borrow_mut() = value; true };
        let mut leases = Leases::default();
        let a = leases.begin("mic", 0, read, &write).unwrap();
        let b = leases.begin("mic", 10, read, &write).unwrap();
        assert!(!*muted.borrow(), "held open");
        assert!(leases.end(&a, &write) && !*muted.borrow(), "another hold keeps it open");
        assert!(leases.renew(&b, 2000, &write));
        leases.sweep(5001, false, &write);
        assert!(*muted.borrow(), "an expired hold restores the mute");
        let c = leases.begin("mic", 6000, read, &write).unwrap();
        assert!(!leases.renew(&c, 66_000, &write), "a hold ends after 60 s");
        let held = leases.begin("mic", 70_000, read, &write).map(|_| leases.abandon_all()).unwrap();
        assert_eq!(held.get("mic"), Some(&true), "abandoning reports the state from before the hold");
    }

    #[test]
    fn sleep_fades_over_the_last_30_seconds() {
        assert_eq!(faded(80, 30_000), 80);
        assert_eq!(faded(80, 15_000), 40);
        assert_eq!(faded(80, 0), 0);
        assert!(player_is_app("Spotify.exe", "spotify") && player_is_app("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify", "spotify"));
        assert!(!player_is_app("chrome", "ch"), "names of two letters match nothing");
    }

    #[test]
    fn spectrum_finds_a_tone_in_its_band() {
        let rate = 48_000;
        let tone: Vec<f32> = (0..FFT_SIZE).map(|i| (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / rate as f32).sin() * 0.5).collect();
        let bands = analyze(&tone, rate);
        assert_eq!(bands.len(), BANDS);
        let loudest = bands.iter().enumerate().max_by_key(|(_, level)| **level).unwrap().0;
        let lo = 40.0 * (16_000f64 / 40.0).powf(loudest as f64 / BANDS as f64);
        let hi = 40.0 * (16_000f64 / 40.0).powf((loudest + 1) as f64 / BANDS as f64);
        assert!(lo <= 1000.0 * 1.05 && hi >= 1000.0 * 0.95, "1 kHz lands in band {loudest} ({lo:.0}–{hi:.0} Hz)");
        assert!(analyze(&vec![0.0; FFT_SIZE], rate).iter().all(|level| *level == 0));
    }

    #[test]
    fn wav_header_is_44_bytes_of_pcm16_stereo() {
        let header = wav_header(48_000);
        assert_eq!(header.len(), 44);
        assert_eq!(&header[22..24], &2u16.to_le_bytes());
        assert_eq!(&header[24..28], &48_000u32.to_le_bytes());
    }

    #[test]
    fn settings_refuse_bad_pads() {
        let pad = |kind: &str, target: &str| Settings { pads: vec![Pad { id: "p1".into(), kind: kind.into(), label: "P".into(), target: target.into(), ..Pad::default() }], ..Settings::default() };
        assert!(validate(&pad("radio", "https://stream.example/live.mp3")).is_ok());
        assert!(validate(&pad("radio", "file:///c:/x.mp3")).is_err());
        assert!(validate(&pad("midi", "B0 07 {value}")).is_ok());
        assert!(validate(&pad("osc", "/fader")).is_ok());
        assert!(validate(&pad("playlist", "spotify:playlist:37i9dQZF1DXcBWIGoYBM5M")).is_ok());
        assert!(validate(&pad("playlist", "spotify:artist:37i9dQZF1DXcBWIGoYBM5M")).is_err());
        assert!(validate(&pad("plex_playlist", "123")).is_ok() && validate(&pad("plex_playlist", "12a")).is_err());
        assert!(validate(&pad("route", "spotify")).is_ok() && validate(&pad("route", "a/b")).is_err());
        assert!(validate(&pad("shell", "x")).is_err());
    }
}

#[cfg(test)]
mod live {
    /// Reads this PC's devices, apps, modes, MIDI ports and one spectrum frame: `cargo test live_audio_deck -- --ignored --nocapture`. Changes nothing.
    #[test]
    #[ignore]
    fn live_audio_deck() {
        let audio = crate::audio_win::read();
        for device in &audio.devices {
            println!("{} {:?} vol {} muted {} peak {:.3} ch {:?} default {:?}", device.direction, device.name, device.volume, device.muted, device.peak, device.channels, device.default_for);
        }
        for app in &audio.apps {
            println!("app {} vol {} muted {} peak {:.3} active {}", app.app, app.volume, app.muted, app.peak, app.active);
        }
        println!("modes {:?}", crate::system_media::player_modes());
        println!("midi {:?}", super::midi_ports());
        let mut frames = 0;
        let result = crate::audio_win::capture("", |chunk, rate| { frames += chunk.len() / 2; println!("rate {rate}"); frames < 4800 });
        println!("loopback {result:?}, {frames} frames");
    }
}
