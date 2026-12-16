//! Short alerts shown on connected phones: a build finishing, a download landing, the GPU running hot.

use super::{phone_api, AppState};
use axum::{extract::{ConnectInfo, Query, State}, http::{HeaderMap, StatusCode}};
use serde_json::{json, Value};
use std::{collections::HashMap, path::PathBuf, sync::Arc, time::{Duration, Instant}};

fn alert(level: &str, text: &str) -> Option<Value> {
    let text: String = text.trim().chars().take(200).collect();
    if text.is_empty() || !["success", "error", "info"].contains(&level) {
        return None;
    }
    Some(json!({ "type": "alert", "level": level, "text": text }))
}

fn send(level: &str, text: &str) {
    if let Some(message) = alert(level, text) {
        let _ = phone_api::rings().send(message.to_string());
    }
}

#[derive(serde::Deserialize)]
pub struct AlertQuery {
    #[serde(default)]
    level: String,
    text: String,
}

/// POST /alert?level=success&text=Tests%20passed from a script on this PC. The header keeps web pages from calling it.
pub async fn handle(ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>, headers: HeaderMap, Query(query): Query<AlertQuery>, State(_): State<Arc<AppState>>) -> StatusCode {
    if !peer.ip().is_loopback() || !headers.contains_key("x-open-dock") {
        return StatusCode::UNAUTHORIZED;
    }
    let level = if query.level.is_empty() { "info" } else { &query.level };
    let Some(message) = alert(level, &query.text) else { return StatusCode::BAD_REQUEST };
    let _ = phone_api::rings().send(message.to_string());
    StatusCode::NO_CONTENT
}

#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct Prefs {
    #[serde(default)]
    downloads: bool,
    #[serde(default)]
    gpu: bool,
}

fn prefs_path(state: &AppState) -> Option<PathBuf> {
    Some(state.config_dir.read().ok()?.clone()?.join("phone-alerts.json"))
}

fn prefs(state: &AppState) -> Prefs {
    prefs_path(state).and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

#[tauri::command]
pub fn get_phone_alerts(state: tauri::State<'_, Arc<AppState>>) -> Prefs {
    prefs(&state)
}

#[tauri::command]
pub fn set_phone_alerts(state: tauri::State<'_, Arc<AppState>>, prefs: Prefs) -> Result<(), String> {
    let path = prefs_path(&state).ok_or("Open Dock is still starting")?;
    std::fs::write(path, serde_json::to_vec(&prefs).unwrap_or_default()).map_err(|_| "Could not save that".to_owned())
}

fn finished_download(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !(lower.starts_with('.') || lower == "desktop.ini" || [".crdownload", ".part", ".tmp", ".download", ".opdownload", ".partial"].iter().any(|end| lower.ends_with(end)))
}

const HOT: u32 = 85;
const COOL: u32 = 75;

#[derive(Default)]
struct Heat {
    alerted: bool,
}

impl Heat {
    /// True when the phones should hear about it: once per hot spell.
    fn check(&mut self, celsius: u32, _now: Instant) -> bool {
        if celsius < COOL {
            self.alerted = false;
        }
        if celsius >= HOT && !self.alerted {
            self.alerted = true;
            return true;
        }
        false
    }
}

fn gpu_temperature() -> Option<u32> {
    #[cfg(windows)]
    {
        static NVML: std::sync::OnceLock<Option<nvml_wrapper::Nvml>> = std::sync::OnceLock::new();
        let nvml = NVML.get_or_init(|| nvml_wrapper::Nvml::init().ok()).as_ref()?;
        nvml.device_by_index(0).ok()?.temperature(nvml_wrapper::enum_wrappers::device::TemperatureSensor::Gpu).ok()
    }
    #[cfg(not(windows))]
    None
}

fn downloads() -> HashMap<String, u64> {
    let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) else { return HashMap::new() };
    let mut files = HashMap::new();
    for entry in std::fs::read_dir(PathBuf::from(home).join("Downloads")).into_iter().flatten().flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if meta.is_file() && finished_download(&name) {
            files.insert(name, meta.len());
        }
    }
    files
}

/// Looks at the Downloads folder and the GPU every 5 seconds, only for the alerts that are switched on.
pub fn watch(state: Arc<AppState>) {
    std::thread::spawn(move || {
        let mut heat = Heat::default();
        // Name to size for files already reported, and new files waiting for their size to stop changing.
        let mut known: Option<HashMap<String, u64>> = None;
        let mut growing: HashMap<String, u64> = HashMap::new();
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let on = prefs(&state);
            if on.gpu {
                if let Some(celsius) = gpu_temperature() {
                    if heat.check(celsius, Instant::now()) {
                        send("error", &format!("GPU is at {celsius}°C"));
                    }
                }
            }
            if !on.downloads {
                known = None;
                growing.clear();
                continue;
            }
            let now = downloads();
            let Some(seen) = known.as_mut() else {
                known = Some(now);
                continue;
            };
            for (name, size) in &now {
                if seen.contains_key(name) {
                    continue;
                }
                if *size > 0 && growing.get(name) == Some(size) {
                    send("success", &format!("Downloaded {name}"));
                    seen.insert(name.clone(), *size);
                    growing.remove(name);
                } else {
                    growing.insert(name.clone(), *size);
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn only_finished_files_count_as_downloads() {
        assert!(finished_download("setup.exe"));
        assert!(finished_download("photo.JPG"));
        for name in ["setup.exe.crdownload", "film.mkv.part", "x.tmp", "a.download", ".hidden", "desktop.ini", "b.opdownload"] {
            assert!(!finished_download(name), "{name}");
        }
    }

    #[test]
    fn a_hot_gpu_alerts_once_and_again_only_after_it_cooled() {
        let mut heat = Heat::default();
        let start = Instant::now();
        assert!(!heat.check(70, start));
        assert!(heat.check(88, start));
        assert!(!heat.check(90, start + Duration::from_secs(30)));
        assert!(!heat.check(72, start + Duration::from_secs(700)));
        assert!(heat.check(87, start + Duration::from_secs(730)));
    }

    #[test]
    fn an_alert_from_a_script_is_checked() {
        assert_eq!(alert("success", "Tests passed").unwrap()["level"], "success");
        assert!(alert("purple", "x").is_none());
        assert!(alert("error", "  ").is_none());
    }
}
