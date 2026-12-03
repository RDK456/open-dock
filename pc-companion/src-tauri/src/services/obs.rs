//! OBS Studio through obs-websocket 5 (built into OBS 28+; Tools › WebSocket Server Settings). One connection while a
//! tile shows OBS: the stream, recording, replay buffer and virtual camera, scenes, the current scene's sources, the
//! audio mixer and transitions, read every 2 s in one batch. A tile with control on runs the buttons.
use std::time::Duration;

use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use tokio_tungstenite::tungstenite::Message;

use super::{clip, publish, Action, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub port: u16,
    pub password: String,
}

/// obs-websocket's login answer: base64(sha256(base64(sha256(password + salt)) + challenge)).
pub fn auth(password: &str, salt: &str, challenge: &str) -> String {
    let b64 = base64::engine::general_purpose::STANDARD;
    let secret = b64.encode(sha2::Sha256::digest(format!("{password}{salt}")));
    b64.encode(sha2::Sha256::digest(format!("{secret}{challenge}")))
}

const POLL: &[&str] = &["GetStreamStatus", "GetRecordStatus", "GetSceneList", "GetInputList", "GetReplayBufferStatus", "GetVirtualCamStatus", "GetSceneTransitionList", "GetCurrentSceneTransition", "GetStudioModeEnabled"];

fn data<'a>(results: &'a [Value], request: &str) -> Option<&'a Value> {
    results.iter().find(|result| result["requestType"] == request && result.pointer("/requestStatus/result") == Some(&Value::Bool(true))).map(|result| &result["responseData"])
}

/// The tile's state from one batch of POLL answers, plus the mixer and sources asked for after it.
pub fn parse_state(results: &[Value], mixer: &[(String, Option<bool>, Option<f64>)], sources: &[Value]) -> Value {
    let stream = data(results, "GetStreamStatus");
    let record = data(results, "GetRecordStatus");
    let scenes = data(results, "GetSceneList");
    let replay = data(results, "GetReplayBufferStatus");
    let camera = data(results, "GetVirtualCamStatus");
    let transitions = data(results, "GetSceneTransitionList");
    let flag = |value: Option<&Value>, key: &str| value.and_then(|value| value.get(key)).and_then(Value::as_bool).unwrap_or(false);
    let millis = |value: Option<&Value>| value.and_then(|value| value.get("outputDuration")).and_then(Value::as_u64).unwrap_or(0);
    // OBS lists scenes bottom to top; the tile shows them as OBS's dock does.
    let mut scene_names: Vec<String> = scenes.and_then(|scenes| scenes["scenes"].as_array()).map(|list| list.iter().filter_map(|scene| scene["sceneName"].as_str()).map(|name| clip(name, 80)).collect()).unwrap_or_default();
    scene_names.reverse();
    json!({
        "connected": true,
        "streaming": flag(stream, "outputActive"), "streamMs": millis(stream),
        "recording": flag(record, "outputActive"), "recordPaused": flag(record, "outputPaused"), "recordMs": millis(record),
        "replayAvailable": replay.is_some(), "replayActive": flag(replay, "outputActive"),
        "cameraAvailable": camera.is_some(), "camera": flag(camera, "outputActive"),
        "studioMode": flag(data(results, "GetStudioModeEnabled"), "studioModeEnabled"),
        "scene": scenes.and_then(|scenes| scenes["currentProgramSceneName"].as_str()),
        "scenes": scene_names,
        "transition": transitions.and_then(|value| value["currentSceneTransitionName"].as_str()),
        "transitions": transitions.and_then(|value| value["transitions"].as_array()).map(|list| list.iter().filter_map(|item| item["transitionName"].as_str()).collect::<Vec<_>>()).unwrap_or_default(),
        "duration": data(results, "GetCurrentSceneTransition").and_then(|value| value["transitionDuration"].as_u64()),
        "inputs": mixer.iter().map(|(name, muted, volume)| json!({ "id": name, "muted": muted, "volume": volume.map(|volume| (volume * 100.0).round()) })).collect::<Vec<_>>(),
        "sources": sources,
    })
}

/// The request a button sends, checked against what OBS reported last (`state`); None when it doesn't apply.
pub fn request_for(action: &Action, state: &Value) -> Option<(&'static str, Value)> {
    let id = action.id.as_deref().unwrap_or_default();
    let listed = |key: &str, field: &str| state[key].as_array().is_some_and(|list| list.iter().any(|item| item.get(field).map_or(item.as_str() == Some(id), |value| value.as_str() == Some(id) || value.as_i64().map(|n| n.to_string()).as_deref() == Some(id))));
    Some(match action.action.as_str() {
        "record" => ("ToggleRecord", Value::Null),
        "pause" if state["recording"] == true => ("ToggleRecordPause", Value::Null),
        "stream" => ("ToggleStream", Value::Null),
        "replay" if state["replayAvailable"] == true => ("ToggleReplayBuffer", Value::Null),
        "save-replay" if state["replayActive"] == true => ("SaveReplayBuffer", Value::Null),
        "camera" if state["cameraAvailable"] == true => ("ToggleVirtualCam", Value::Null),
        "scene" if listed("scenes", "") => ("SetCurrentProgramScene", json!({ "sceneName": id })),
        "transition" if listed("transitions", "") => ("SetCurrentSceneTransition", json!({ "transitionName": id })),
        "duration" => ("SetCurrentSceneTransitionDuration", json!({ "transitionDuration": action.value.filter(|ms| (50.0..=10_000.0).contains(ms))? as u64 })),
        "studio-transition" if state["studioMode"] == true => ("TriggerStudioModeTransition", Value::Null),
        "mute" if listed("inputs", "id") => ("ToggleInputMute", json!({ "inputName": id })),
        "volume" if listed("inputs", "id") => ("SetInputVolume", json!({ "inputName": id, "inputVolumeMul": action.value.filter(|volume| (0.0..=100.0).contains(volume))? / 100.0 })),
        "source" if listed("sources", "id") => {
            let item = state["sources"].as_array()?.iter().find(|item| item["id"].as_i64().map(|n| n.to_string()).as_deref() == Some(id))?;
            ("SetSceneItemEnabled", json!({ "sceneName": state["scene"], "sceneItemId": item["id"], "sceneItemEnabled": item["enabled"] != true }))
        }
        _ => return None,
    })
}

type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

struct Obs {
    socket: Socket,
    next: u64,
}

impl Obs {
    async fn open(settings: &Settings) -> Result<Self, &'static str> {
        let port = if settings.port == 0 { 4455 } else { settings.port };
        let (mut socket, _) = tokio::time::timeout(Duration::from_secs(5), tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}"))).await.map_err(|_| "timeout")?.map_err(|_| "notRunning")?;
        let hello = Self::receive_op(&mut socket, 0).await?;
        let mut identify = json!({ "rpcVersion": 1, "eventSubscriptions": 0 });
        if let Some(challenge) = hello.pointer("/authentication/challenge").and_then(Value::as_str) {
            let salt = hello.pointer("/authentication/salt").and_then(Value::as_str).unwrap_or_default();
            if settings.password.is_empty() {
                return Err("password");
            }
            identify["authentication"] = auth(&settings.password, salt, challenge).into();
        }
        socket.send(Message::Text(json!({ "op": 1, "d": identify }).to_string().into())).await.map_err(|_| "notRunning")?;
        Self::receive_op(&mut socket, 2).await.map_err(|kind| if kind == "closed" { "password" } else { kind })?;
        Ok(Self { socket, next: 0 })
    }

    async fn receive_op(socket: &mut Socket, op: u64) -> Result<Value, &'static str> {
        loop {
            let message = tokio::time::timeout(Duration::from_secs(10), socket.next()).await.map_err(|_| "timeout")?.ok_or("closed")?.map_err(|_| "closed")?;
            if let Message::Text(text) = message {
                let value: Value = serde_json::from_str(&text).map_err(|_| "badAnswer")?;
                if value["op"].as_u64() == Some(op) {
                    return Ok(value["d"].clone());
                }
            } else if let Message::Close(_) = message {
                return Err("closed");
            }
        }
    }

    /// Sends requests in one batch and returns their answers in order.
    async fn batch(&mut self, requests: Vec<(&str, Value)>) -> Result<Vec<Value>, &'static str> {
        self.next += 1;
        let id = self.next.to_string();
        let list: Vec<Value> = requests.into_iter().map(|(kind, data)| if data.is_null() { json!({ "requestType": kind }) } else { json!({ "requestType": kind, "requestData": data }) }).collect();
        self.socket.send(Message::Text(json!({ "op": 8, "d": { "requestId": id, "requests": list } }).to_string().into())).await.map_err(|_| "closed")?;
        loop {
            let answer = Self::receive_op(&mut self.socket, 9).await?;
            if answer["requestId"].as_str() == Some(&id) {
                return Ok(answer["results"].as_array().cloned().unwrap_or_default());
            }
        }
    }

    async fn state(&mut self) -> Result<Value, &'static str> {
        let results = self.batch(POLL.iter().map(|kind| (*kind, Value::Null)).collect()).await?;
        // Audio inputs: those that answer a mute question.
        let inputs: Vec<String> = data(&results, "GetInputList").and_then(|value| value["inputs"].as_array()).map(|list| list.iter().filter_map(|input| input["inputName"].as_str()).take(24).map(str::to_owned).collect()).unwrap_or_default();
        let mut asks: Vec<(&str, Value)> = Vec::new();
        for name in &inputs {
            asks.push(("GetInputMute", json!({ "inputName": name })));
            asks.push(("GetInputVolume", json!({ "inputName": name })));
        }
        let scene = data(&results, "GetSceneList").and_then(|value| value["currentProgramSceneName"].as_str()).map(str::to_owned);
        if let Some(scene) = &scene {
            asks.push(("GetSceneItemList", json!({ "sceneName": scene })));
        }
        let more = if asks.is_empty() { Vec::new() } else { self.batch(asks).await? };
        let ok = |result: &Value| result.pointer("/requestStatus/result") == Some(&Value::Bool(true));
        let mixer: Vec<(String, Option<bool>, Option<f64>)> = inputs.iter().enumerate().filter_map(|(index, name)| {
            let mute = more.get(index * 2).filter(|result| ok(result))?;
            let volume = more.get(index * 2 + 1).filter(|result| ok(result));
            Some((clip(name, 80), mute.pointer("/responseData/inputMuted").and_then(Value::as_bool), volume.and_then(|volume| volume.pointer("/responseData/inputVolumeMul")).and_then(Value::as_f64)))
        }).collect();
        let sources: Vec<Value> = more.last().filter(|result| scene.is_some() && result["requestType"] == "GetSceneItemList" && ok(result)).and_then(|result| result.pointer("/responseData/sceneItems")).and_then(Value::as_array).map(|items| {
            items.iter().rev().map(|item| json!({ "id": item["sceneItemId"], "name": clip(item["sourceName"].as_str().unwrap_or_default(), 80), "enabled": item["sceneItemEnabled"] })).collect()
        }).unwrap_or_default();
        Ok(parse_state(&results, &mixer, &sources))
    }
}

pub async fn run(mut ctx: Ctx) {
    let settings = ctx.config.obs.clone();
    let mut wait = 3;
    loop {
        let mut obs = match Obs::open(&settings).await {
            Ok(obs) => obs,
            Err(kind) => {
                publish("obs", json!({ "connected": false, "error": kind }));
                ctx.sleep(Duration::from_secs(wait)).await;
                wait = (wait * 2).min(30);
                continue;
            }
        };
        wait = 3;
        let mut state: Value;
        loop {
            match obs.state().await {
                Ok(next) => {
                    state = next;
                    publish("obs", state.clone());
                }
                Err(_) => break,
            }
            if let Some(action) = ctx.sleep(Duration::from_secs(2)).await {
                if let Some(request) = request_for(&action, &state) {
                    if obs.batch(vec![request]).await.is_err() {
                        break;
                    }
                }
            }
        }
        publish("obs", json!({ "connected": false, "error": "closed" }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_answer() {
        // worked out by hand: base64(sha256(base64(sha256(password + salt)) + challenge))
        assert_eq!(auth("supersecretpassword", "lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=", "+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY="), "1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4=");
    }

    fn ok(kind: &str, data: Value) -> Value {
        json!({ "requestType": kind, "requestStatus": { "result": true, "code": 100 }, "responseData": data })
    }

    #[test]
    fn reads_state_and_checks_buttons() {
        let results = vec![
            ok("GetStreamStatus", json!({ "outputActive": true, "outputDuration": 61000 })),
            ok("GetRecordStatus", json!({ "outputActive": false, "outputPaused": false, "outputDuration": 0 })),
            ok("GetSceneList", json!({ "currentProgramSceneName": "Game", "scenes": [{ "sceneName": "BRB" }, { "sceneName": "Game" }] })),
            json!({ "requestType": "GetReplayBufferStatus", "requestStatus": { "result": false, "code": 604 } }),
            ok("GetSceneTransitionList", json!({ "currentSceneTransitionName": "Fade", "transitions": [{ "transitionName": "Cut" }, { "transitionName": "Fade" }] })),
        ];
        let state = parse_state(&results, &[("Mic".into(), Some(false), Some(0.5))], &[json!({ "id": 3, "name": "Cam", "enabled": true })]);
        assert_eq!(state["streaming"], true);
        assert_eq!(state["streamMs"], 61000);
        assert_eq!(state["scenes"], json!(["Game", "BRB"]));
        assert_eq!(state["replayAvailable"], false);
        assert_eq!(state["inputs"][0]["volume"], 50.0);
        let press = |action: &str, id: Option<&str>, value: Option<f64>| request_for(&Action { face: "obs".into(), action: action.into(), id: id.map(str::to_owned), value }, &state).map(|request| request.0);
        assert_eq!(press("scene", Some("BRB"), None), Some("SetCurrentProgramScene"));
        assert_eq!(press("scene", Some("Nope"), None), None);
        assert_eq!(press("save-replay", None, None), None);
        assert_eq!(press("pause", None, None), None);
        assert_eq!(press("mute", Some("Mic"), None), Some("ToggleInputMute"));
        assert_eq!(press("volume", Some("Mic"), Some(101.0)), None);
        assert_eq!(press("duration", None, Some(300.0)), Some("SetCurrentSceneTransitionDuration"));
        let source = request_for(&Action { face: "obs".into(), action: "source".into(), id: Some("3".into()), value: None }, &state).unwrap();
        assert_eq!(source.1["sceneItemEnabled"], false);
        assert_eq!(source.1["sceneName"], "Game");
    }
}
