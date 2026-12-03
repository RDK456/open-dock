//! Discord through the desktop app's local IPC (the pipe rich presence uses). Needs your own Discord application
//! (client id + secret) and a one-time Authorize in Discord. Reads your voice channel (who is in it, who speaks), mute
//! and deafen, the voice channels you can join, Discord's notifications (pings) and, with Chat on, the voice channel's
//! messages. A tile with control on mutes, deafens, joins and leaves. Only the token exchange goes to discord.com;
//! the sign-in is kept in discord-token.json next to the settings.
use std::collections::{HashSet, VecDeque};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use super::{clip, data_path, now_ms, publish, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub client_id: String,
    pub client_secret: String,
    /// Read the voice channel's chat (asks Discord for messages.read).
    pub chat: bool,
    /// Send the text of pings to the phone, not only who and where.
    pub notification_text: bool,
}

const SCOPES: &[&str] = &["rpc", "rpc.voice.read", "rpc.voice.write", "rpc.notifications.read"];

/// One IPC frame: opcode and length (little endian), then JSON.
pub fn frame(op: u32, body: &Value) -> Vec<u8> {
    let text = body.to_string();
    let mut out = Vec::with_capacity(8 + text.len());
    out.extend_from_slice(&op.to_le_bytes());
    out.extend_from_slice(&(text.len() as u32).to_le_bytes());
    out.extend_from_slice(text.as_bytes());
    out
}

async fn read_frame(stream: &mut (impl AsyncRead + Unpin)) -> std::io::Result<(u32, Value)> {
    let op = stream.read_u32_le().await?;
    let length = stream.read_u32_le().await? as usize;
    if length > 8 << 20 {
        return Err(std::io::Error::other("frame too big"));
    }
    let mut body = vec![0; length];
    stream.read_exact(&mut body).await?;
    Ok((op, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

fn avatar(user: &Value) -> Option<String> {
    let (id, hash) = (user["id"].as_str()?, user["avatar"].as_str()?);
    (id.bytes().all(|byte| byte.is_ascii_digit()) && hash.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')).then(|| format!("https://cdn.discordapp.com/avatars/{id}/{hash}.png?size=64"))
}

/// The people in a voice channel, from its voice_states.
pub fn members(channel: &Value, speaking: &HashSet<String>) -> Vec<Value> {
    channel["voice_states"].as_array().map(|states| states.iter().filter_map(|state| {
        let user = &state["user"];
        let id = user["id"].as_str()?;
        let name = state["nick"].as_str().or(user["global_name"].as_str()).or(user["username"].as_str()).unwrap_or("?");
        let voice = &state["voice_state"];
        Some(json!({
            "id": id, "name": clip(name, 40), "avatar": avatar(user), "speaking": speaking.contains(id),
            "muted": voice["mute"] == true || voice["self_mute"] == true, "deafened": voice["deaf"] == true || voice["self_deaf"] == true,
        }))
    }).collect()).unwrap_or_default()
}

/// A ping from NOTIFICATION_CREATE: who and where, the text only when asked for.
pub fn notification(data: &Value, with_text: bool, now: u64) -> Value {
    json!({ "at": now, "title": clip(data["title"].as_str().unwrap_or("Discord"), 100), "body": if with_text { Some(clip(data["body"].as_str().unwrap_or_default(), 300)) } else { None } })
}

/// A chat message from MESSAGE_CREATE or GET_CHANNEL.
pub fn message(data: &Value) -> Option<Value> {
    let id = data["id"].as_str()?;
    let author = &data["author"];
    Some(json!({ "id": id, "author": clip(data["nick"].as_str().or(author["global_name"].as_str()).or(author["username"].as_str()).unwrap_or("?"), 40), "avatar": avatar(author), "bot": author["bot"] == true, "text": clip(data["content"].as_str().unwrap_or_default(), 500), "at": data["timestamp"].as_str() }))
}

/// The urlencoded body of a token request.
fn form(fields: &[(&str, &str)]) -> String {
    fields.iter().map(|(key, value)| format!("{key}={}", value.bytes().map(|byte| if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) { (byte as char).to_string() } else { format!("%{byte:02X}") }).collect::<String>())).collect::<Vec<_>>().join("&")
}

#[derive(Default, Deserialize, Serialize)]
struct Token {
    client_id: String,
    access: String,
    refresh: String,
    expires: u64,
}

struct Ipc<S> {
    stream: S,
    nonce: u64,
    events: VecDeque<(String, Value)>,
}

impl<S: AsyncRead + AsyncWrite + Unpin> Ipc<S> {
    /// Sends a command and waits for its answer; events that arrive meanwhile are queued.
    async fn call(&mut self, cmd: &str, args: Value, evt: Option<&str>) -> Result<Value, String> {
        self.nonce += 1;
        let nonce = self.nonce.to_string();
        let mut body = json!({ "cmd": cmd, "args": args, "nonce": nonce });
        if let Some(evt) = evt {
            body["evt"] = evt.into();
        }
        self.stream.write_all(&frame(1, &body)).await.map_err(|_| "closed".to_owned())?;
        // AUTHORIZE waits for the user's click in Discord.
        let limit = if cmd == "AUTHORIZE" { 300 } else { 15 };
        loop {
            let (op, value) = tokio::time::timeout(Duration::from_secs(limit), read_frame(&mut self.stream)).await.map_err(|_| "timeout".to_owned())?.map_err(|_| "closed".to_owned())?;
            if op == 2 {
                return Err(clip(value["message"].as_str().unwrap_or("closed"), 120));
            }
            if value["nonce"].as_str() == Some(&nonce) {
                if value["evt"] == "ERROR" {
                    return Err(clip(value["data"]["message"].as_str().unwrap_or("Discord refused it"), 120));
                }
                return Ok(value["data"].clone());
            }
            if let Some(evt) = value["evt"].as_str() {
                self.events.push_back((evt.to_owned(), value["data"].clone()));
            }
        }
    }
}

async fn token_request(fields: &[(&str, &str)]) -> Result<Value, &'static str> {
    super::fetch_json(super::http().post("https://discord.com/api/oauth2/token").header("Content-Type", "application/x-www-form-urlencoded").body(form(fields))).await
}

#[cfg(windows)]
async fn open_pipe() -> Option<tokio::net::windows::named_pipe::NamedPipeClient> {
    (0..10).find_map(|index| tokio::net::windows::named_pipe::ClientOptions::new().open(format!(r"\\.\pipe\discord-ipc-{index}")).ok())
}

#[cfg(not(windows))]
async fn open_pipe() -> Option<tokio::net::UnixStream> {
    let dir = std::env::var("XDG_RUNTIME_DIR").or_else(|_| std::env::var("TMPDIR")).unwrap_or_else(|_| "/tmp".into());
    for index in 0..10 {
        if let Ok(stream) = tokio::net::UnixStream::connect(format!("{}/discord-ipc-{index}", dir.trim_end_matches('/'))).await {
            return Some(stream);
        }
    }
    None
}

async fn session(ctx: &mut Ctx, settings: &Settings) -> Result<(), String> {
    let stream = open_pipe().await.ok_or("notRunning")?;
    let mut ipc = Ipc { stream, nonce: 0, events: VecDeque::new() };
    ipc.stream.write_all(&frame(0, &json!({ "v": 1, "client_id": settings.client_id.trim() }))).await.map_err(|_| "closed")?;
    let (op, ready) = tokio::time::timeout(Duration::from_secs(10), read_frame(&mut ipc.stream)).await.map_err(|_| "timeout")?.map_err(|_| "closed")?;
    if op == 2 || ready["evt"] != "READY" {
        return Err("Discord refused the client id".into());
    }
    // Sign in: the saved token, refreshed when old, or Authorize in Discord.
    let path = data_path(&ctx.state, "discord-token.json");
    let mut token: Token = path.as_ref().and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).filter(|token: &Token| token.client_id == settings.client_id.trim()).unwrap_or_default();
    let (id, secret) = (settings.client_id.trim().to_owned(), settings.client_secret.trim().to_owned());
    let mut scopes: Vec<&str> = SCOPES.to_vec();
    if settings.chat {
        scopes.push("messages.read");
    }
    if !token.refresh.is_empty() && token.expires < now_ms() + 86_400_000 {
        if let Ok(answer) = token_request(&[("client_id", &id), ("client_secret", &secret), ("grant_type", "refresh_token"), ("refresh_token", &token.refresh)]).await {
            token.access = answer["access_token"].as_str().unwrap_or_default().to_owned();
            token.refresh = answer["refresh_token"].as_str().unwrap_or(&token.refresh).to_owned();
            token.expires = now_ms() + answer["expires_in"].as_u64().unwrap_or(0) * 1000;
        } else {
            token.access.clear();
        }
    }
    if token.access.is_empty() {
        publish("discord", json!({ "connected": false, "error": "Approve Open Dock in Discord on the PC" }));
        let code = ipc.call("AUTHORIZE", json!({ "client_id": id, "scopes": scopes }), None).await?;
        let code = code["code"].as_str().ok_or("Discord didn't approve")?.to_owned();
        let answer = token_request(&[("client_id", &id), ("client_secret", &secret), ("grant_type", "authorization_code"), ("code", &code), ("redirect_uri", "http://127.0.0.1")]).await.map_err(|_| "Discord refused the client secret")?;
        token = Token { client_id: id.clone(), access: answer["access_token"].as_str().unwrap_or_default().to_owned(), refresh: answer["refresh_token"].as_str().unwrap_or_default().to_owned(), expires: now_ms() + answer["expires_in"].as_u64().unwrap_or(0) * 1000 };
    }
    if let Some(path) = &path {
        let _ = std::fs::write(path, serde_json::to_vec(&token).unwrap_or_default());
    }
    let auth = ipc.call("AUTHENTICATE", json!({ "access_token": token.access }), None).await.inspect_err(|_| {
        if let Some(path) = &path {
            let _ = std::fs::remove_file(path);
        }
    })?;
    let user = auth["user"]["global_name"].as_str().or(auth["user"]["username"].as_str()).map(|name| clip(name, 40));
    for evt in ["VOICE_SETTINGS_UPDATE", "VOICE_CHANNEL_SELECT", "NOTIFICATION_CREATE"] {
        ipc.call("SUBSCRIBE", json!({}), Some(evt)).await?;
    }
    let mut notes: VecDeque<Value> = VecDeque::new();
    let mut speaking: HashSet<String> = HashSet::new();
    let mut messages: VecDeque<Value> = VecDeque::new();
    let mut followed: Option<String> = None;
    let mut channels = Vec::new();
    let mut channels_at = 0;
    loop {
        let voice = ipc.call("GET_VOICE_SETTINGS", json!({}), None).await?;
        let channel = ipc.call("GET_SELECTED_VOICE_CHANNEL", json!({}), None).await?;
        let channel_id = channel["id"].as_str().map(str::to_owned);
        if channel_id != followed {
            // Speaking and chat follow the channel you are in.
            for evt in ["SPEAKING_START", "SPEAKING_STOP"].iter().chain(settings.chat.then_some(&"MESSAGE_CREATE")) {
                if let Some(old) = &followed {
                    let _ = ipc.call("UNSUBSCRIBE", json!({ "channel_id": old }), Some(evt)).await;
                }
                if let Some(new) = &channel_id {
                    let _ = ipc.call("SUBSCRIBE", json!({ "channel_id": new }), Some(evt)).await;
                }
            }
            speaking.clear();
            messages.clear();
            if let (Some(_), true) = (&channel_id, settings.chat) {
                messages.extend(channel["messages"].as_array().into_iter().flatten().rev().take(30).collect::<Vec<_>>().into_iter().rev().filter_map(message));
            }
            followed = channel_id.clone();
        }
        if now_ms() - channels_at > 120_000 {
            channels_at = now_ms();
            channels.clear();
            let guilds = ipc.call("GET_GUILDS", json!({}), None).await?;
            for guild in guilds["guilds"].as_array().into_iter().flatten().take(10) {
                let Some(guild_id) = guild["id"].as_str() else { continue };
                if let Ok(list) = ipc.call("GET_CHANNELS", json!({ "guild_id": guild_id }), None).await {
                    channels.extend(list["channels"].as_array().into_iter().flatten().filter(|item| item["type"] == 2 || item["type"] == 13).map(|item| json!({ "id": item["id"], "name": clip(item["name"].as_str().unwrap_or_default(), 60), "guild": clip(guild["name"].as_str().unwrap_or_default(), 60) })));
                }
            }
            channels.truncate(60);
        }
        while let Some((evt, data)) = ipc.events.pop_front() {
            match evt.as_str() {
                "NOTIFICATION_CREATE" => {
                    notes.push_front(notification(&data, settings.notification_text, now_ms()));
                    notes.truncate(20);
                }
                "SPEAKING_START" => {
                    data["user_id"].as_str().map(|id| speaking.insert(id.to_owned()));
                }
                "SPEAKING_STOP" => {
                    data["user_id"].as_str().map(|id| speaking.remove(id));
                }
                "MESSAGE_CREATE" if data["channel_id"].as_str() == followed.as_deref() => {
                    if let Some(item) = message(&data["message"]) {
                        messages.push_back(item);
                        while messages.len() > 30 {
                            messages.pop_front();
                        }
                    }
                }
                _ => {}
            }
        }
        publish("discord", json!({
            "connected": true, "user": user, "muted": voice["mute"] == true, "deafened": voice["deaf"] == true, "inputMode": voice["mode"]["type"],
            "channel": channel_id.as_ref().map(|id| json!({ "id": id, "name": clip(channel["name"].as_str().unwrap_or("Call"), 60), "guild": channel["guild_id"] })),
            "members": members(&channel, &speaking), "channels": channels, "notifications": notes, "messages": messages, "chat": settings.chat,
        }));
        // Speaking changes quickly: look again soon while in a call.
        let wait = if channel_id.is_some() { 1 } else { 5 };
        let Some(action) = ctx.sleep(Duration::from_secs(wait)).await else { continue };
        let target = action.id.clone().unwrap_or_default();
        match action.action.as_str() {
            "mute" => drop(ipc.call("SET_VOICE_SETTINGS", json!({ "mute": voice["mute"] != true }), None).await),
            "deafen" => drop(ipc.call("SET_VOICE_SETTINGS", json!({ "deaf": voice["deaf"] != true }), None).await),
            "leave" => drop(ipc.call("SELECT_VOICE_CHANNEL", json!({ "channel_id": Value::Null }), None).await),
            "join" if channels.iter().any(|item| item["id"] == target.as_str()) => drop(ipc.call("SELECT_VOICE_CHANNEL", json!({ "channel_id": target, "force": true }), None).await),
            "clear" => notes.clear(),
            _ => {}
        }
    }
}

pub async fn run(mut ctx: Ctx) {
    let settings = ctx.config.discord.clone();
    if settings.client_id.trim().is_empty() || settings.client_secret.trim().is_empty() {
        publish("discord", json!({ "connected": false, "error": "Add your Discord application in Settings › Services" }));
        return std::future::pending().await;
    }
    let mut wait = 5;
    loop {
        let error = session(&mut ctx, &settings).await.err().unwrap_or_default();
        let shown = if error == "notRunning" { "Discord isn't running on the PC".to_owned() } else { error };
        publish("discord", json!({ "connected": false, "error": shown }));
        ctx.sleep(Duration::from_secs(wait)).await;
        wait = (wait * 2).min(30);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn frames_round_trip() {
        let bytes = frame(1, &json!({ "cmd": "X" }));
        assert_eq!(&bytes[..4], &[1, 0, 0, 0]);
        let (op, value) = read_frame(&mut bytes.as_slice()).await.unwrap();
        assert_eq!((op, value["cmd"].as_str()), (1, Some("X")));
    }

    #[test]
    fn reads_people_pings_and_messages() {
        let channel = json!({ "voice_states": [
            { "nick": "Ada L", "user": { "id": "1", "username": "ada", "avatar": "abc" }, "voice_state": { "self_mute": true } },
            { "user": { "id": "2", "username": "bob", "avatar": "../x" }, "voice_state": {} },
        ] });
        let speaking: HashSet<String> = ["2".to_owned()].into();
        let list = members(&channel, &speaking);
        assert_eq!(list[0]["name"], "Ada L");
        assert_eq!(list[0]["muted"], true);
        assert_eq!(list[0]["avatar"], "https://cdn.discordapp.com/avatars/1/abc.png?size=64");
        assert_eq!(list[1]["avatar"], Value::Null);
        assert_eq!(list[1]["speaking"], true);
        let ping = json!({ "title": "Bob (#general)", "body": "secret" });
        assert_eq!(notification(&ping, false, 1)["body"], Value::Null);
        assert_eq!(notification(&ping, true, 1)["body"], "secret");
        assert_eq!(message(&json!({ "id": "9", "author": { "username": "bob", "bot": true }, "content": "hi\nthere" })).unwrap()["text"], "hi there");
        assert_eq!(form(&[("a", "x y&z"), ("b", "http://127.0.0.1")]), "a=x%20y%26z&b=http%3A%2F%2F127.0.0.1");
    }
}
