//! Connections › Connect: takes what this PC is already signed in to (gh, Docker, Steam, OBS), so nothing
//! has to be typed. Only an app's own CLI or config file is read, never another app's sign-in tokens or cookies.
//! Where a service has no local sign-in, its official key page opens (or, for Plex, its sign-in page).
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

use super::{config, fetch_json, http, open_url, run_tool, secret, set_services_config, steam, Config};
use crate::AppState;

const LIMIT: Duration = Duration::from_secs(8);

#[derive(Serialize)]
pub struct Found {
    service: &'static str,
    note: String,
}

/// The account that signed in to Steam last (or the only one), from config/loginusers.vdf.
fn steam_user(text: &str) -> Option<(String, String)> {
    let doc = steam::Vdf::parse(text)?;
    let users: Vec<_> = doc.get("users")?.children.iter().filter(|(id, _)| id.len() == 17 && id.bytes().all(|byte| byte.is_ascii_digit())).collect();
    let (id, node) = users.iter().find(|(_, node)| node.text("MostRecent") == Some("1")).or(users.first())?;
    Some((id.clone(), node.text("PersonaName").unwrap_or(id).to_owned()))
}

/// (port, password, server switched on) from obs-websocket's own config.json.
fn obs_server(text: &str) -> Option<(u16, String, bool)> {
    let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let port = value["server_port"].as_u64().and_then(|port| u16::try_from(port).ok()).filter(|port| *port > 0).unwrap_or(4455);
    let password = if value["auth_required"] == false { String::new() } else { value["server_password"].as_str().unwrap_or_default().to_owned() };
    Some((port, password, value["server_enabled"] != false))
}

fn obs_file() -> Option<String> {
    let home = crate::agents::home();
    let base: PathBuf = if cfg!(windows) { std::env::var_os("APPDATA")?.into() } else if cfg!(target_os = "macos") { home.join("Library/Application Support") } else { home.join(".config") };
    std::fs::read_to_string(base.join("obs-studio/plugin_config/obs-websocket/config.json")).ok()
}

/// What can be connected on this PC with no typing: puts it into `config` and says what was taken.
async fn take(service: &str, config: &mut Config) -> Option<String> {
    match service {
        "github" => {
            let user = run_tool("gh", &["api", "user", "--jq", ".login"], LIMIT).await.ok()?;
            config.github.enabled = true;
            Some(format!("Signed in to gh as {}", user.trim()))
        }
        "docker" => {
            for tool in ["docker", "podman"] {
                if run_tool(tool, &["--version"], LIMIT).await.is_ok() {
                    config.docker.enabled = true;
                    return Some(format!("{tool} found on this PC"));
                }
            }
            None
        }
        "steam" => {
            let root = steam::root().await;
            let text = std::fs::read_to_string(root.join("config").join("loginusers.vdf")).ok()?;
            let (id, name) = steam_user(&text)?;
            config.steam.enabled = true;
            config.steam.steam_id = id;
            Some(if config.steam.api_key.is_empty() { format!("{name}: games connected; friends also need a Web API key") } else { format!("Signed in to Steam as {name}") })
        }
        "obs" => {
            let (port, password, on) = obs_server(&obs_file()?)?;
            config.obs.enabled = true;
            config.obs.port = port;
            config.obs.password = password;
            Some(if on { "Port and password taken from OBS".into() } else { "Taken from OBS; turn on its server in Tools › WebSocket Server Settings".into() })
        }
        _ => None,
    }
}

const LOCAL: [&str; 4] = ["github", "docker", "steam", "obs"];

#[tauri::command]
pub async fn detect_services() -> Vec<Found> {
    let mut found = Vec::new();
    let mut scratch = Config::default();
    for service in LOCAL {
        if let Some(note) = take(service, &mut scratch).await {
            found.push(Found { service, note });
        }
    }
    found
}

#[tauri::command]
pub async fn connect_service(state: tauri::State<'_, Arc<AppState>>, service: String) -> Result<String, String> {
    let mut next = config(&state);
    let note = take(&service, &mut next).await.ok_or("Nothing to take from this PC for that service")?;
    set_services_config(state, next)?;
    Ok(note)
}

/// The official page that gets what a service needs; only these addresses can be opened.
#[tauri::command]
pub fn open_setup_page(state: tauri::State<'_, Arc<AppState>>, service: String) -> Result<(), String> {
    let url = match service.as_str() {
        "github" => "https://cli.github.com/".to_owned(),
        "docker" => "https://docs.docker.com/get-started/get-docker/".to_owned(),
        "steam" => "https://steamcommunity.com/dev/apikey".to_owned(),
        "discord" => "https://discord.com/developers/applications".to_owned(),
        // Slack fills the new app in from this manifest; install it and copy the user token (xoxp-).
        "slack" => "https://api.slack.com/apps?new_app=1&manifest_json=%7B%22display_information%22%3A%7B%22name%22%3A%22Open%20Dock%22%7D%2C%22oauth_config%22%3A%7B%22scopes%22%3A%7B%22user%22%3A%5B%22search%3Aread%22%2C%22channels%3Aread%22%2C%22groups%3Aread%22%2C%22im%3Aread%22%2C%22mpim%3Aread%22%2C%22users%3Aread%22%5D%7D%7D%7D".to_owned(),
        "spotify" => "https://developer.spotify.com/dashboard".to_owned(),
        "homeAssistant" => {
            let url = config(&state).home_assistant.url;
            let base = if url.trim().is_empty() { "http://homeassistant.local:8123" } else { url.trim() };
            format!("{}/profile/security", base.trim_end_matches('/'))
        }
        _ => return Err("No setup page for that service".into()),
    };
    open_url(&url).then_some(()).ok_or_else(|| "Couldn't open the browser".into())
}

/// Plex's own sign-in (a PIN approved in the browser); the token is saved with the audio settings on this PC.
#[tauri::command]
pub async fn plex_sign_in(state: tauri::State<'_, Arc<AppState>>) -> Result<(), String> {
    let client = secret(&state, "plex-client-id").ok_or("Settings folder isn't ready yet")?;
    let ask = |request: reqwest::RequestBuilder| request.header("Accept", "application/json").header("X-Plex-Product", "Open Dock").header("X-Plex-Client-Identifier", &client);
    let pin = fetch_json(ask(http().post("https://plex.tv/api/v2/pins?strong=true"))).await.map_err(|_| "Plex didn't answer")?;
    let (Some(id), Some(code)) = (pin["id"].as_u64(), pin["code"].as_str().filter(|code| code.bytes().all(|byte| byte.is_ascii_alphanumeric()))) else { return Err("Plex didn't answer".into()) };
    if !open_url(&format!("https://app.plex.tv/auth#?clientID={client}&code={code}&context%5Bdevice%5D%5Bproduct%5D=Open%20Dock")) {
        return Err("Couldn't open the browser".into());
    }
    for _ in 0..90 {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let answer = fetch_json(ask(http().get(format!("https://plex.tv/api/v2/pins/{id}")))).await.unwrap_or(json!(null));
        if let Some(token) = answer["authToken"].as_str().filter(|token| !token.is_empty()) {
            let mut settings = crate::audio_deck::settings();
            settings.plex_token = token.to_owned();
            // A Plex server on this PC needs no address typed.
            if settings.plex_url.is_empty() && fetch_json(http().get("http://127.0.0.1:32400/identity").header("Accept", "application/json")).await.is_ok() {
                settings.plex_url = "http://127.0.0.1:32400".into();
            }
            return crate::audio_deck::save(settings);
        }
    }
    Err("Plex sign-in timed out".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_signed_in_steam_account_and_obs_server() {
        let vdf = r#""users" { "76561198000000001" { "PersonaName" "Old" "MostRecent" "0" } "76561198000000002" { "PersonaName" "Now" "MostRecent" "1" } }"#;
        assert_eq!(steam_user(vdf), Some(("76561198000000002".into(), "Now".into())));
        assert_eq!(steam_user(r#""users" { }"#), None);
        assert_eq!(obs_server(r#"{"server_enabled":true,"server_port":4460,"server_password":"pw","auth_required":true}"#), Some((4460, "pw".into(), true)));
        assert_eq!(obs_server(r#"{"server_enabled":false,"auth_required":false,"server_password":"pw"}"#), Some((4455, String::new(), false)));
        assert_eq!(obs_server("not json"), None);
    }
}
