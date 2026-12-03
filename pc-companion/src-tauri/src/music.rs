//! Spotify (queue, favourites, playlists) and Plex (queue, playlists) for the Music widgets, as PhoneBox does them.
//! Spotify signs in on this PC with the user's own Client ID (PKCE, no secret); Plex uses a server address and token
//! saved here. Phones get tracks as { id, name, artist, image } and nothing else from either service.
use crate::audio_deck::{settings, Settings};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::Duration;

pub(crate) const SPOTIFY_REDIRECT: &str = "http://127.0.0.1:39421/spotify/callback";

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64)
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn client() -> reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| reqwest::Client::builder().timeout(Duration::from_secs(8)).build().unwrap_or_default()).clone()
}

/// Runs async work from a blocking thread (the socket handler calls these through spawn_blocking).
fn block<F: std::future::Future>(work: F) -> F::Output {
    tokio::runtime::Handle::current().block_on(work)
}

fn encode(text: &str) -> String {
    text.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn base64url(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

// ---------------------------------------------------------------- Spotify

/// A Spotify URI the deck may play: a track, episode, playlist or album.
pub(crate) fn spotify_uri(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("spotify:") else { return false };
    let Some((kind, id)) = rest.split_once(':') else { return false };
    ["track", "episode", "playlist", "album"].contains(&kind) && id.len() == 22 && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Only covers on Spotify's own image server reach the phone, which loads them itself.
fn cover_url(url: &str) -> bool {
    url.len() <= 200 && url.strip_prefix("https://i.scdn.co/image/").is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// What the phone gets for a track or episode: its URI, name, artists or show, and the smallest cover 64 px or wider.
pub(crate) fn track_of(item: &Value) -> Value {
    if item.is_null() {
        return Value::Null;
    }
    let artist = match item["artists"].as_array() {
        Some(artists) => artists.iter().filter_map(|a| a["name"].as_str()).filter(|n| !n.is_empty()).collect::<Vec<_>>().join(", "),
        None => item["show"]["name"].as_str().unwrap_or_default().to_string(),
    };
    let images = item["album"]["images"].as_array().or_else(|| item["images"].as_array()).cloned().unwrap_or_default();
    let image = images.iter()
        .filter_map(|image| Some((image["url"].as_str().filter(|url| cover_url(url))?, image["width"].as_u64().unwrap_or(0))))
        .min_by_key(|(_, width)| if *width >= 64 { *width } else { u64::MAX })
        .map(|(url, _)| url);
    json!({ "id": item["uri"], "name": item["name"], "artist": artist, "image": image })
}

/// The playing context a track can start inside (Spotify takes an offset only in a playlist or album).
fn context_uri(value: &Value) -> Option<String> {
    value.as_str().filter(|uri| spotify_uri(uri) && (uri.starts_with("spotify:playlist:") || uri.starts_with("spotify:album:"))).map(str::to_string)
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Token {
    client_id: String,
    access: String,
    refresh: String,
    /// When the access token runs out (ms since the epoch).
    expires: u64,
}

static TOKEN_PATH: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);
static PENDING: Mutex<Option<(String, String, String, u64)>> = Mutex::new(None);
/// The last snapshot and its playing context, kept 3 s.
static SPOTIFY_CACHE: Mutex<Option<(u64, Value, Option<String>)>> = Mutex::new(None);

pub(crate) fn init(config_dir: &std::path::Path) {
    *lock(&TOKEN_PATH) = Some(config_dir.join("spotify.json"));
}

fn read_token() -> Option<Token> {
    let path = lock(&TOKEN_PATH).clone()?;
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn write_token(token: Option<&Token>) {
    let Some(path) = lock(&TOKEN_PATH).clone() else { return };
    match token {
        Some(token) => {
            let _ = std::fs::write(&path, serde_json::to_vec(token).unwrap_or_default());
        }
        None => {
            let _ = std::fs::remove_file(path);
        }
    }
    *lock(&SPOTIFY_CACHE) = None;
}

pub(crate) fn spotify_connected() -> bool {
    read_token().is_some_and(|token| token.client_id == settings().spotify_client_id)
}

/// The sign-in page to open in the browser. Needs a Client ID whose redirect URI is SPOTIFY_REDIRECT.
pub(crate) fn spotify_begin() -> Result<String, String> {
    use sha2::Digest;
    let client = settings().spotify_client_id;
    if client.is_empty() || client.len() > 128 {
        return Err("Save a Spotify Client ID first".into());
    }
    let state = base64url(&rand::random::<[u8; 32]>());
    let verifier = base64url(&rand::random::<[u8; 64]>());
    let challenge = base64url(&sha2::Sha256::digest(verifier.as_bytes()));
    *lock(&PENDING) = Some((state.clone(), verifier, client.clone(), now() + 600_000));
    let scope = "user-read-playback-state user-read-currently-playing user-modify-playback-state user-library-modify";
    Ok(format!(
        "https://accounts.spotify.com/authorize?client_id={}&response_type=code&redirect_uri={}&state={}&code_challenge_method=S256&code_challenge={}&scope={}",
        encode(&client), encode(SPOTIFY_REDIRECT), state, challenge, encode(scope)
    ))
}

async fn token_request(fields: &[(&str, &str)]) -> Result<(String, Option<String>, u64), String> {
    let body = fields.iter().map(|(key, value)| format!("{key}={}", encode(value))).collect::<Vec<_>>().join("&");
    let response = client().post("https://accounts.spotify.com/api/token")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send().await.map_err(|_| "Spotify is unavailable")?;
    let ok = response.status().is_success();
    let value: Value = serde_json::from_str(&response.text().await.unwrap_or_default()).unwrap_or_default();
    let access = value["access_token"].as_str().filter(|_| ok).ok_or("Spotify refused the sign-in")?;
    Ok((access.to_string(), value["refresh_token"].as_str().map(str::to_string), now() + value["expires_in"].as_u64().unwrap_or(3600) * 1000))
}

/// GET /spotify/callback: finishes the sign-in started on this PC.
pub(crate) async fn spotify_callback(axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>) -> axum::response::Html<&'static str> {
    let pending = lock(&PENDING).take();
    let done = async {
        let (state, verifier, client_id, until) = pending.ok_or(())?;
        if query.get("state") != Some(&state) || now() > until {
            return Err(());
        }
        let code = query.get("code").ok_or(())?;
        let (access, refresh, expires) = token_request(&[
            ("client_id", &client_id), ("grant_type", "authorization_code"), ("code", code), ("redirect_uri", SPOTIFY_REDIRECT), ("code_verifier", &verifier),
        ]).await.map_err(|_| ())?;
        write_token(Some(&Token { client_id, access, refresh: refresh.unwrap_or_default(), expires }));
        Ok(())
    }.await;
    axum::response::Html(if done.is_ok() { "<p style=\"font-family:sans-serif\">Spotify is connected to Open Dock. You can close this tab.</p>" } else { "<p style=\"font-family:sans-serif\">Spotify did not connect. Start again from Open Dock.</p>" })
}

pub(crate) fn spotify_disconnect() {
    write_token(None);
}

async fn access() -> Result<String, String> {
    let client_id = settings().spotify_client_id;
    let token = read_token().filter(|token| token.client_id == client_id).ok_or("Connect Spotify in Open Dock on the PC")?;
    if token.expires > now() + 60_000 {
        return Ok(token.access);
    }
    let (access, refresh, expires) = token_request(&[("grant_type", "refresh_token"), ("refresh_token", &token.refresh), ("client_id", &client_id)]).await?;
    write_token(Some(&Token { client_id, access: access.clone(), refresh: refresh.unwrap_or(token.refresh), expires }));
    Ok(access)
}

async fn spotify(method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, String> {
    let access = access().await?;
    let mut request = client().request(method, format!("https://api.spotify.com/v1/{path}")).bearer_auth(access);
    if let Some(body) = body {
        request = request.header("Content-Type", "application/json").body(body.to_string());
    }
    let response = request.send().await.map_err(|_| "Spotify is unavailable")?;
    let status = response.status();
    if status.as_u16() == 404 {
        return Err("No active Spotify device; start Spotify first".into());
    }
    if !status.is_success() {
        return Err(format!("Spotify returned HTTP {}", status.as_u16()));
    }
    let text = response.text().await.unwrap_or_default();
    Ok(if text.trim().is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or_default() })
}

async fn spotify_read() -> (Value, Option<String>) {
    let read = async {
        // Episodes too: without additional_types a playing episode comes back empty.
        let playing = spotify(reqwest::Method::GET, "me/player/currently-playing?additional_types=track,episode", None).await?;
        let queue = spotify(reqwest::Method::GET, "me/player/queue?additional_types=track,episode", None).await?;
        let list: Vec<Value> = queue["queue"].as_array().map(|items| items.iter().take(30).map(track_of).collect()).unwrap_or_default();
        Ok::<_, String>((json!({ "connected": true, "current": track_of(&playing["item"]), "playing": playing["is_playing"], "queue": list }), context_uri(&playing["context"]["uri"])))
    };
    read.await.unwrap_or_else(|error| (json!({ "connected": false, "error": error }), None))
}

pub(crate) fn spotify_snapshot() -> Value {
    if let Some((at, value, _)) = lock(&SPOTIFY_CACHE).clone() {
        if now() - at < 3000 {
            return value;
        }
    }
    let (value, context) = block(spotify_read());
    *lock(&SPOTIFY_CACHE) = Some((now(), value.clone(), context));
    value
}

fn device_query(device: &str) -> String {
    if device.is_empty() { String::new() } else { format!("?device_id={}", encode(device)) }
}

pub(crate) fn spotify_play_uri(uri: &str, device: &str) -> Result<(), String> {
    if !spotify_uri(uri) {
        return Err("Configure a Spotify playlist URI on the PC".into());
    }
    let body = if uri.starts_with("spotify:track:") || uri.starts_with("spotify:episode:") { json!({ "uris": [uri] }) } else { json!({ "context_uri": uri }) };
    block(spotify(reqwest::Method::PUT, &format!("me/player/play{}", device_query(device)), Some(body)))?;
    *lock(&SPOTIFY_CACHE) = None;
    Ok(())
}

/// "favorite" saves what plays to the library; "play-queued" starts a queued track, inside the playing playlist or
/// album when it is part of it, so the tracks after it keep coming from there.
pub(crate) fn spotify_act(action: &str, id: &str) -> Result<(), String> {
    let device = settings().spotify_device;
    let state = spotify_snapshot();
    let context = lock(&SPOTIFY_CACHE).as_ref().and_then(|(_, _, context)| context.clone());
    match action {
        "favorite" => {
            let uri = state["current"]["id"].as_str().filter(|uri| spotify_uri(uri)).ok_or("No Spotify item is playing")?;
            block(spotify(reqwest::Method::PUT, &format!("me/library?uris={}", encode(uri)), None))?;
        }
        "play-queued" => {
            let queued = state["queue"].as_array().is_some_and(|queue| queue.iter().any(|track| track["id"] == id));
            if !spotify_uri(id) || !queued {
                return Err("That queue item is no longer available".into());
            }
            let in_context = match context.filter(|_| id.starts_with("spotify:track:")) {
                Some(context) => block(async {
                    let started = spotify(reqwest::Method::PUT, &format!("me/player/play{}", device_query(&device)), Some(json!({ "context_uri": context, "offset": { "uri": id } }))).await;
                    if started.is_err() {
                        return false;
                    }
                    // Spotify answers 204 to an offset it can't find and then plays nothing: look a few times.
                    for _ in 0..4 {
                        tokio::time::sleep(Duration::from_millis(300)).await;
                        if let Ok(now) = spotify(reqwest::Method::GET, "me/player/currently-playing?additional_types=track,episode", None).await {
                            if now["item"]["uri"] == id || now["item"]["linked_from"]["uri"] == id {
                                return true;
                            }
                        }
                    }
                    false
                }),
                None => false,
            };
            if !in_context {
                block(spotify(reqwest::Method::PUT, &format!("me/player/play{}", device_query(&device)), Some(json!({ "uris": [id] }))))?;
            }
        }
        _ => return Err("Unknown Spotify control".into()),
    }
    *lock(&SPOTIFY_CACHE) = None;
    Ok(())
}

// ---------------------------------------------------------------- Plex

/// An attribute of the first `<Timeline … type="music" …>` element in a player's timeline poll.
pub(crate) fn music_timeline(xml: &str) -> Option<std::collections::HashMap<String, String>> {
    xml.split("<Timeline").skip(1).map(|rest| attributes(&rest[..rest.find('>').unwrap_or(rest.len())])).find(|attrs| attrs.get("type").map(String::as_str) == Some("music"))
}

fn attributes(tag: &str) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    let mut rest = tag;
    while let Some(equals) = rest.find("=\"") {
        let name = rest[..equals].trim().rsplit(char::is_whitespace).next().unwrap_or_default().to_string();
        let after = &rest[equals + 2..];
        let Some(end) = after.find('"') else { break };
        let value = after[..end].replace("&amp;", "&").replace("&quot;", "\"").replace("&lt;", "<").replace("&gt;", ">").replace("&apos;", "'");
        out.insert(name, value);
        rest = &after[end + 1..];
    }
    out
}

fn digits(text: &str) -> bool {
    !text.is_empty() && text.len() <= 20 && text.bytes().all(|b| b.is_ascii_digit())
}

fn metadata_key(key: &str) -> bool {
    key.strip_prefix("/library/metadata/").is_some_and(digits)
}

static PLEX_CLIENT_ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
static COMMAND: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
/// The last queue read: when, its value, and queue item id to metadata key.
static PLEX_CACHE: Mutex<Option<(u64, Value, Vec<(String, String)>)>> = Mutex::new(None);

async fn plex_get(settings: &Settings, url: String, server: bool, post: bool) -> Result<String, String> {
    let id = PLEX_CLIENT_ID.get_or_init(|| format!("open-dock-{:016x}", rand::random::<u64>()));
    let mut request = if post { client().post(url) } else { client().get(url) }
        .header("Accept", "application/json")
        .header("X-Plex-Client-Identifier", id.as_str())
        .header("X-Plex-Product", "Open Dock");
    if server {
        request = request.header("X-Plex-Token", settings.plex_token.as_str());
    }
    let response = request.send().await.map_err(|_| if server { "The Plex server is unavailable" } else { "The Plex player is unavailable" })?;
    if response.status().as_u16() == 401 {
        return Err("Plex refused the token".into());
    }
    if !response.status().is_success() {
        return Err(format!("Plex returned HTTP {}", response.status().as_u16()));
    }
    response.text().await.map_err(|e| e.to_string())
}

fn container(text: &str) -> Value {
    serde_json::from_str::<Value>(text).map(|value| value["MediaContainer"].clone()).unwrap_or_default()
}

fn plex_track(item: &Value) -> Value {
    json!({ "id": item["playQueueItemID"].as_u64().map(|n| n.to_string()).or_else(|| item["playQueueItemID"].as_str().map(str::to_string)), "name": item["title"], "artist": item["grandparentTitle"].as_str().or(item["originalTitle"].as_str()) })
}

fn text_of(value: &Value) -> Option<String> {
    value.as_str().map(str::to_string).or_else(|| value.as_u64().map(|n| n.to_string()))
}

async fn plex_read(settings: &Settings) -> Result<(Value, Vec<(String, String)>), String> {
    if settings.plex_url.is_empty() || settings.plex_token.is_empty() {
        return Err("Set the Plex server and token in Open Dock on the PC".into());
    }
    let command = COMMAND.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let poll = plex_get(settings, format!("{}/player/timeline/poll?wait=0&commandID={command}", settings.plex_player.trim_end_matches('/')), false, false).await?;
    let timeline = music_timeline(&poll);
    let state = timeline.as_ref().and_then(|t| t.get("state")).cloned().unwrap_or_default();
    let playing = state == "playing";
    let idle = |error: Option<&str>| json!({ "connected": true, "playing": playing, "current": null, "queue": [], "error": error });
    let Some(timeline) = timeline.filter(|_| ["playing", "paused", "buffering"].contains(&state.as_str())) else { return Ok((idle(None), Vec::new())) };
    let identity = container(&plex_get(settings, format!("{}/identity", settings.plex_url.trim_end_matches('/')), true, false).await?);
    if timeline.get("machineIdentifier") != text_of(&identity["machineIdentifier"]).as_ref() {
        return Ok((idle(Some("The player is playing from another Plex server")), Vec::new()));
    }
    let Some(queue_id) = timeline.get("playQueueID").filter(|id| digits(id)) else { return Ok((idle(None), Vec::new())) };
    let queue = container(&plex_get(settings, format!("{}/playQueues/{queue_id}", settings.plex_url.trim_end_matches('/')), true, false).await?);
    let items: Vec<&Value> = queue["Metadata"].as_array().map(|items| items.iter().filter(|item| text_of(&item["playQueueItemID"]).is_some_and(|id| digits(&id)) && item["key"].as_str().is_some_and(metadata_key)).collect()).unwrap_or_default();
    let at = items.iter().position(|item| text_of(&item["playQueueItemID"]).as_ref() == timeline.get("playQueueItemID"));
    let next: Vec<&Value> = at.map(|at| items.iter().skip(at + 1).take(30).copied().collect()).unwrap_or_default();
    let keys = next.iter().filter_map(|item| Some((text_of(&item["playQueueItemID"])?, item["key"].as_str()?.to_string()))).collect();
    Ok((json!({ "connected": true, "playing": playing, "current": at.map(|at| plex_track(items[at])), "queue": next.iter().map(|item| plex_track(item)).collect::<Vec<_>>() }), keys))
}

pub(crate) fn plex_snapshot() -> Value {
    if let Some((at, value, _)) = lock(&PLEX_CACHE).clone() {
        if now() - at < 5000 {
            return value;
        }
    }
    let settings = settings();
    let (value, keys) = block(plex_read(&settings)).unwrap_or_else(|error| (json!({ "connected": false, "error": error }), Vec::new()));
    *lock(&PLEX_CACHE) = Some((now(), value.clone(), keys));
    value
}

async fn plex_command(settings: &Settings, path_and_query: &str) -> Result<(), String> {
    let command = COMMAND.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    plex_get(settings, format!("{}/player/playback/{path_and_query}&commandID={command}", settings.plex_player.trim_end_matches('/')), false, false).await
        .map(|_| ())
        .map_err(|_| "The Plex player refused the command".into())
}

/// Starts a queued track ("play-queued") on the Plex player.
pub(crate) fn plex_act(action: &str, id: &str) -> Result<(), String> {
    if action != "play-queued" || !digits(id) {
        return Err("That queue item is no longer available".into());
    }
    plex_snapshot();
    let key = lock(&PLEX_CACHE).as_ref().and_then(|(_, _, keys)| keys.iter().find(|(item, _)| item == id).map(|(_, key)| key.clone())).ok_or("That queue item is no longer available")?;
    let settings = settings();
    block(plex_command(&settings, &format!("skipTo?type=music&key={}&playQueueItemID={id}", encode(&key))))?;
    *lock(&PLEX_CACHE) = None;
    Ok(())
}

/// Makes a play queue from a server playlist and starts it on the player.
pub(crate) fn plex_play_playlist(settings: &Settings, playlist: &str) -> Result<(), String> {
    if !digits(playlist) {
        return Err("Choose a Plex playlist on the PC".into());
    }
    if settings.plex_url.is_empty() || settings.plex_token.is_empty() {
        return Err("Set the Plex server and token in Open Dock on the PC".into());
    }
    let server = settings.plex_url.trim_end_matches('/');
    block(async {
        let identity = container(&plex_get(settings, format!("{server}/identity"), true, false).await?);
        let machine = text_of(&identity["machineIdentifier"]).ok_or("The Plex server answered oddly")?;
        let made = container(&plex_get(settings, format!("{server}/playQueues?type=audio&playlistID={playlist}&shuffle=0&continuous=0&repeat=0"), true, true).await?);
        let queue = text_of(&made["playQueueID"]).filter(|id| digits(id)).ok_or("The Plex server answered oddly")?;
        let key = text_of(&made["playQueueSelectedMetadataItemID"]).filter(|id| digits(id)).map(|id| format!("/library/metadata/{id}"))
            .or_else(|| made["Metadata"][0]["key"].as_str().map(str::to_string))
            .filter(|key| metadata_key(key))
            .ok_or("The Plex server answered oddly")?;
        // The address fields come from the configured server, never from the player or the phone.
        let (scheme, rest) = server.split_once("://").ok_or("Set the Plex server address")?;
        let host_port = rest.split('/').next().unwrap_or_default();
        let (host, port) = host_port.rsplit_once(':').filter(|(_, port)| digits(port)).map_or((host_port, if scheme == "https" { "443" } else { "80" }), |(h, p)| (h, p));
        plex_command(settings, &format!(
            "playMedia?type=music&machineIdentifier={}&protocol={scheme}&address={}&port={port}&key={}&containerKey={}&offset=0",
            encode(&machine), encode(host), encode(&key), encode(&format!("/playQueues/{queue}?own=1"))
        )).await
    })?;
    *lock(&PLEX_CACHE) = None;
    Ok(())
}

/// The server's audio playlists, for the PC app's picker: [{ id, name }].
pub(crate) async fn plex_playlists() -> Result<Vec<Value>, String> {
    let settings = settings();
    if settings.plex_url.is_empty() || settings.plex_token.is_empty() {
        return Ok(Vec::new());
    }
    let list = container(&plex_get(&settings, format!("{}/playlists?playlistType=audio", settings.plex_url.trim_end_matches('/')), true, false).await?);
    Ok(list["Metadata"].as_array().map(|items| items.iter().filter_map(|item| Some(json!({ "id": text_of(&item["ratingKey"]).filter(|id| digits(id))?, "name": item["title"] }))).take(500).collect()).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spotify_tracks_pass_on_only_safe_fields() {
        let item = json!({ "uri": "spotify:track:4uLU6hMCjMI75M1A2tKUQC", "name": "Song", "artists": [{ "name": "A" }, { "name": "B" }],
            "album": { "images": [{ "url": "https://i.scdn.co/image/big", "width": 640 }, { "url": "https://i.scdn.co/image/small", "width": 64 }, { "url": "https://evil.example/x", "width": 100 }] }, "secret": 1 });
        let track = track_of(&item);
        assert_eq!(track, json!({ "id": "spotify:track:4uLU6hMCjMI75M1A2tKUQC", "name": "Song", "artist": "A, B", "image": "https://i.scdn.co/image/small" }));
        let episode = track_of(&json!({ "uri": "spotify:episode:4uLU6hMCjMI75M1A2tKUQC", "name": "E", "show": { "name": "Pod" } }));
        assert_eq!(episode["artist"], "Pod");
        assert!(track_of(&Value::Null).is_null());
    }

    #[test]
    fn spotify_uris_and_contexts() {
        assert!(spotify_uri("spotify:playlist:37i9dQZF1DXcBWIGoYBM5M"));
        assert!(!spotify_uri("spotify:artist:37i9dQZF1DXcBWIGoYBM5M") && !spotify_uri("spotify:track:short"));
        assert_eq!(context_uri(&json!("spotify:album:37i9dQZF1DXcBWIGoYBM5M")).as_deref(), Some("spotify:album:37i9dQZF1DXcBWIGoYBM5M"));
        assert_eq!(context_uri(&json!("spotify:track:37i9dQZF1DXcBWIGoYBM5M")), None, "only playlists and albums take an offset");
    }

    #[test]
    fn plex_timeline_finds_the_music_line() {
        let xml = r#"<?xml version="1.0"?><MediaContainer><Timeline type="video" state="stopped"/>
            <Timeline type="music" state="playing" machineIdentifier="abc" playQueueID="12" playQueueItemID="34" title="A &amp; B"/></MediaContainer>"#;
        let music = music_timeline(xml).unwrap();
        assert_eq!(music["state"], "playing");
        assert_eq!(music["playQueueItemID"], "34");
        assert_eq!(music["title"], "A & B");
        assert!(music_timeline("<MediaContainer/>").is_none());
        assert!(metadata_key("/library/metadata/123") && !metadata_key("/library/metadata/../x"));
    }
}
