//! MQTT: a small 3.1.1 client (also used for Bambu printers) and the MQTT tile's service. Subscriptions turn the
//! messages of a topic into one value under a fixed key (at most one update a second each); actions publish a payload
//! set here. The phone gets keys and values only: never the broker, the login or a topic, and it sends an action's id.
use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use super::{clip, lines, now_ms, publish, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Subscription {
    pub key: String,
    pub topic: String,
    /// A field of a JSON message ("temperature", "sensor.temp", "list.0"); empty for the whole message.
    pub field: String,
    pub title: String,
    pub unit: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Publish {
    pub id: String,
    pub name: String,
    /// "button" (sends `payload`), "toggle" (`payload` when off, `payload_off` when on, by `state_key`) or "slider"
    /// (`payload` with {value} replaced by a number from `min` to `max`).
    pub kind: String,
    pub topic: String,
    pub payload: String,
    pub payload_off: String,
    pub state_key: String,
    pub min: f64,
    pub max: f64,
    pub qos: u8,
    pub retain: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub tls: bool,
    pub username: String,
    pub password: String,
    pub subscriptions: Vec<Subscription>,
    pub actions: Vec<Publish>,
}

// --- The protocol ------------------------------------------------------------------------------------------------

pub trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

fn put_str(out: &mut Vec<u8>, text: &str) {
    out.extend_from_slice(&(text.len() as u16).to_be_bytes());
    out.extend_from_slice(text.as_bytes());
}

/// A packet: its type and flags byte, the remaining length, then `body`.
pub fn packet(head: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![head];
    let mut length = body.len();
    loop {
        let mut byte = (length % 128) as u8;
        length /= 128;
        if length > 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if length == 0 {
            break;
        }
    }
    out.extend_from_slice(body);
    out
}

pub fn connect_packet(client_id: &str, username: &str, password: &str, keep_alive: u16) -> Vec<u8> {
    let mut body = Vec::new();
    put_str(&mut body, "MQTT");
    body.push(4);
    let mut flags = 0x02; // clean session
    if !username.is_empty() {
        flags |= 0x80;
    }
    if !password.is_empty() {
        flags |= 0x40;
    }
    body.push(flags);
    body.extend_from_slice(&keep_alive.to_be_bytes());
    put_str(&mut body, client_id);
    if !username.is_empty() {
        put_str(&mut body, username);
    }
    if !password.is_empty() {
        put_str(&mut body, password);
    }
    packet(0x10, &body)
}

pub fn subscribe_packet(id: u16, topics: &[&str]) -> Vec<u8> {
    let mut body = id.to_be_bytes().to_vec();
    for topic in topics {
        put_str(&mut body, topic);
        body.push(0);
    }
    packet(0x82, &body)
}

pub fn publish_packet(topic: &str, payload: &[u8], qos: u8, retain: bool, id: u16) -> Vec<u8> {
    let mut body = Vec::new();
    put_str(&mut body, topic);
    if qos > 0 {
        body.extend_from_slice(&id.to_be_bytes());
    }
    body.extend_from_slice(payload);
    packet(0x30 | (qos.min(1) << 1) | u8::from(retain), &body)
}

pub enum Incoming {
    ConnAck(u8),
    Publish { topic: String, payload: Vec<u8>, ack: Option<u16> },
    Other,
}

/// Reads one packet (up to 4 MB).
pub async fn read_packet(stream: &mut (impl AsyncRead + Unpin + ?Sized)) -> std::io::Result<Incoming> {
    let head = stream.read_u8().await?;
    let mut length = 0usize;
    for shift in 0..4 {
        let byte = stream.read_u8().await?;
        length |= ((byte & 0x7f) as usize) << (7 * shift);
        if byte & 0x80 == 0 {
            break;
        }
    }
    if length > 4 << 20 {
        return Err(std::io::Error::other("packet too big"));
    }
    let mut body = vec![0; length];
    stream.read_exact(&mut body).await?;
    Ok(parse_packet(head, &body))
}

pub fn parse_packet(head: u8, body: &[u8]) -> Incoming {
    match head >> 4 {
        2 if body.len() >= 2 => Incoming::ConnAck(body[1]),
        3 if body.len() >= 2 => {
            let qos = (head >> 1) & 3;
            let length = u16::from_be_bytes([body[0], body[1]]) as usize;
            let Some(topic) = body.get(2..2 + length) else { return Incoming::Other };
            let mut rest = 2 + length;
            let ack = if qos > 0 && body.len() >= rest + 2 {
                rest += 2;
                Some(u16::from_be_bytes([body[rest - 2], body[rest - 1]]))
            } else {
                None
            };
            Incoming::Publish { topic: String::from_utf8_lossy(topic).into_owned(), payload: body.get(rest..).unwrap_or_default().to_vec(), ack }
        }
        _ => Incoming::Other,
    }
}

/// Whether `topic` matches a filter with + and # wildcards.
pub fn matches(filter: &str, topic: &str) -> bool {
    let mut levels = topic.split('/');
    for part in filter.split('/') {
        match (part, levels.next()) {
            ("#", _) => return true,
            ("+", Some(_)) => {}
            (part, Some(level)) if part == level => {}
            _ => return false,
        }
    }
    levels.next().is_none()
}

/// Logs in and waits for the broker's answer.
pub async fn connect(stream: &mut (impl Stream + ?Sized), client_id: &str, username: &str, password: &str) -> Result<(), &'static str> {
    stream.write_all(&connect_packet(client_id, username, password, 60)).await.map_err(|_| "unreachable")?;
    match tokio::time::timeout(Duration::from_secs(10), read_packet(stream)).await {
        Ok(Ok(Incoming::ConnAck(0))) => Ok(()),
        Ok(Ok(Incoming::ConnAck(4 | 5))) => Err("auth"),
        Ok(Ok(_)) => Err("refused"),
        Ok(Err(_)) => Err("unreachable"),
        Err(_) => Err("timeout"),
    }
}

/// A TCP connection, through TLS when asked (`insecure` for printers with their own certificates).
pub async fn open(host: &str, port: u16, tls: bool, insecure: bool) -> Result<Box<dyn Stream>, &'static str> {
    let tcp = tokio::time::timeout(Duration::from_secs(10), tokio::net::TcpStream::connect((host, port))).await.map_err(|_| "timeout")?.map_err(|_| "unreachable")?;
    if !tls {
        return Ok(Box::new(tcp));
    }
    let config = super::bambu::tls_config(insecure).ok_or("tls")?;
    let name = rustls::pki_types::ServerName::try_from(host.to_owned()).map_err(|_| "tls")?;
    let stream = tokio_rustls::TlsConnector::from(std::sync::Arc::new(config)).connect(name, tcp).await.map_err(|_| "tls")?;
    Ok(Box::new(stream))
}

// --- Values ------------------------------------------------------------------------------------------------------

/// The value a message gives for a subscription: a field of its JSON, or the whole text (a number when it is one).
pub fn value_of(payload: &[u8], field: &str) -> Option<Value> {
    let text = String::from_utf8_lossy(payload);
    let parsed: Option<Value> = serde_json::from_str(&text).ok();
    if field.is_empty() {
        return Some(match parsed {
            Some(value @ (Value::Number(_) | Value::Bool(_))) => value,
            _ => Value::String(clip(&text, 200)),
        });
    }
    let mut value = parsed?;
    for part in field.split('.') {
        value = match value {
            Value::Array(list) => list.into_iter().nth(part.parse().ok()?)?,
            Value::Object(mut map) => map.remove(part)?,
            _ => return None,
        };
    }
    Some(match value {
        Value::String(text) => Value::String(clip(&text, 200)),
        other => other,
    })
}

/// Whether a stored value reads as "on" (a toggle's state).
pub fn is_on(value: &Value) -> Option<bool> {
    match value {
        Value::Bool(on) => Some(*on),
        Value::Number(number) => Some(number.as_f64().unwrap_or(0.0) != 0.0),
        Value::String(text) => match text.trim().to_lowercase().as_str() {
            "on" | "true" | "1" | "yes" | "open" | "unlocked" | "home" => Some(true),
            "off" | "false" | "0" | "no" | "closed" | "locked" | "away" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

/// What an action publishes: a button its payload, a toggle the opposite of its state (unknown state: nothing), a
/// slider its payload with the number in place of {value} (a number outside the range: nothing).
pub fn payload_for(action: &Publish, state: Option<&Value>, value: Option<f64>) -> Option<String> {
    match action.kind.as_str() {
        "slider" => {
            let number = value.filter(|number| number.is_finite() && *number >= action.min && *number <= action.max)?;
            let text = if number.fract() == 0.0 { format!("{number:.0}") } else { format!("{number}") };
            Some(action.payload.replace("{value}", &text))
        }
        "toggle" => Some(if is_on(state?)? { action.payload_off.clone() } else { action.payload.clone() }),
        _ => Some(action.payload.clone()),
    }
}

fn key_ok(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn topic_ok(topic: &str, wildcards: bool) -> bool {
    !topic.is_empty() && topic.len() <= 256 && (wildcards || !topic.contains(['+', '#'])) && !topic.contains('\0')
}

pub async fn run(mut ctx: Ctx) {
    let settings = ctx.config.mqtt.clone();
    let port = if settings.port == 0 { if settings.tls { 8883 } else { 1883 } } else { settings.port };
    let subscriptions: Vec<Subscription> = settings.subscriptions.iter().filter(|sub| key_ok(&sub.key) && topic_ok(&sub.topic, true)).cloned().collect();
    let actions: Vec<Publish> = settings.actions.iter().filter(|action| key_ok(&action.id) && topic_ok(&action.topic, false)).cloned().collect();
    let mut values: BTreeMap<String, (Value, u64)> = BTreeMap::new();
    let mut wait = 5;
    loop {
        let show = |values: &BTreeMap<String, (Value, u64)>, state: &str, tiles: &[super::Want]| {
            let listed: Vec<String> = tiles.iter().flat_map(|tile| lines(&tile.target)).collect();
            let shown = |key: &str| listed.is_empty() || listed.iter().any(|item| item == key);
            json!({
                "state": state,
                "values": subscriptions.iter().filter(|sub| shown(&sub.key)).map(|sub| json!({ "key": sub.key, "title": if sub.title.is_empty() { &sub.key } else { &sub.title }, "unit": sub.unit, "value": values.get(&sub.key).map(|value| &value.0), "at": values.get(&sub.key).map(|value| value.1) })).collect::<Vec<_>>(),
                "actions": actions.iter().filter(|action| shown(&action.id)).map(|action| json!({ "id": action.id, "name": if action.name.is_empty() { &action.id } else { &action.name }, "kind": action.kind, "min": action.min, "max": action.max, "on": values.get(&action.state_key).and_then(|value| is_on(&value.0)) })).collect::<Vec<_>>(),
            })
        };
        publish("mqtt", show(&values, "connecting", &ctx.tiles()));
        let mut stream = match open(&settings.host, port, settings.tls, false).await {
            Ok(stream) => stream,
            Err(kind) => {
                publish("mqtt", show(&values, kind, &ctx.tiles()));
                ctx.sleep(Duration::from_secs(wait)).await;
                wait = (wait * 2).min(60);
                continue;
            }
        };
        let client_id = format!("opendock-{:08x}", rand::random::<u32>());
        if let Err(kind) = connect(&mut stream, &client_id, &settings.username, &settings.password).await {
            publish("mqtt", show(&values, kind, &ctx.tiles()));
            ctx.sleep(Duration::from_secs(wait)).await;
            wait = (wait * 2).min(60);
            continue;
        }
        wait = 5;
        let topics: Vec<&str> = subscriptions.iter().map(|sub| sub.topic.as_str()).collect();
        if !topics.is_empty() && stream.write_all(&subscribe_packet(1, &topics)).await.is_err() {
            continue;
        }
        publish("mqtt", show(&values, "connected", &ctx.tiles()));
        let (mut reader, mut writer) = tokio::io::split(stream);
        let mut ping = tokio::time::interval(Duration::from_secs(30));
        let mut written: BTreeMap<String, u64> = BTreeMap::new();
        let mut packet_id = 1u16;
        loop {
            tokio::select! {
                incoming = read_packet(&mut reader) => {
                    let Ok(incoming) = incoming else { break };
                    if let Incoming::Publish { topic, payload, ack } = incoming {
                        if let Some(id) = ack {
                            let _ = writer.write_all(&packet(0x40, &id.to_be_bytes())).await;
                        }
                        for sub in subscriptions.iter().filter(|sub| matches(&sub.topic, &topic)) {
                            if let Some(value) = value_of(&payload, &sub.field) {
                                values.insert(sub.key.clone(), (value, now_ms()));
                            }
                        }
                        // A chatty topic is one update a second.
                        let now = now_ms();
                        if written.get("").is_none_or(|at| now - at >= 1000) {
                            written.insert(String::new(), now);
                            publish("mqtt", show(&values, "connected", &ctx.tiles()));
                        }
                    }
                }
                _ = ping.tick() => {
                    publish("mqtt", show(&values, "connected", &ctx.tiles()));
                    if writer.write_all(&[0xc0, 0]).await.is_err() { break; }
                }
                action = ctx.actions.recv() => {
                    let Some(action) = action else { break };
                    let Some(publish_action) = actions.iter().find(|item| Some(&item.id) == action.id.as_ref()) else { continue };
                    if action.action != "publish" || !super::allowed(&ctx.tiles(), "mqtt", Some(&publish_action.id)) { continue; }
                    let Some(payload) = payload_for(publish_action, values.get(&publish_action.state_key).map(|value| &value.0), action.value) else { continue };
                    packet_id = packet_id.wrapping_add(1).max(2);
                    if writer.write_all(&publish_packet(&publish_action.topic, payload.as_bytes(), publish_action.qos, publish_action.retain, packet_id)).await.is_err() { break; }
                }
            }
        }
        publish("mqtt", show(&values, "unreachable", &ctx.tiles()));
        ctx.sleep(Duration::from_secs(wait)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packets_round_trip() {
        let connect = connect_packet("od", "user", "pw", 60);
        assert_eq!(connect[0], 0x10);
        assert_eq!(&connect[2..8], b"\x00\x04MQTT");
        assert_eq!(connect[9], 0xc2);
        let long = packet(0x30, &[0; 300]);
        assert_eq!(&long[..3], &[0x30, 0xac, 0x02]);
        let publish = publish_packet("a/b", b"hi", 1, true, 7);
        assert_eq!(publish[0], 0x33);
        match parse_packet(publish[0], &publish[2..]) {
            Incoming::Publish { topic, payload, ack } => {
                assert_eq!(topic, "a/b");
                assert_eq!(payload, b"hi");
                assert_eq!(ack, Some(7));
            }
            _ => panic!("not a publish"),
        }
        assert!(matches!(parse_packet(0x20, &[0, 5]), Incoming::ConnAck(5)));
        assert_eq!(subscribe_packet(1, &["x/#"]), vec![0x82, 8, 0, 1, 0, 3, b'x', b'/', b'#', 0]);
    }

    #[test]
    fn wildcards() {
        assert!(matches("home/+/temp", "home/office/temp"));
        assert!(!matches("home/+/temp", "home/office/hum"));
        assert!(matches("home/#", "home/a/b/c"));
        assert!(matches("#", "x"));
        assert!(!matches("home/a", "home/a/b"));
        assert!(!matches("home/a/b", "home/a"));
    }

    #[test]
    fn values_and_payloads() {
        assert_eq!(value_of(b"21.5", ""), Some(json!(21.5)));
        assert_eq!(value_of(b"hello", ""), Some(json!("hello")));
        assert_eq!(value_of(br#"{"sensor":{"temp":20}}"#, "sensor.temp"), Some(json!(20)));
        assert_eq!(value_of(br#"{"list":[1,2]}"#, "list.1"), Some(json!(2)));
        assert_eq!(value_of(b"plain", "field"), None);
        let toggle = Publish { kind: "toggle".into(), payload: "ON".into(), payload_off: "OFF".into(), ..Default::default() };
        assert_eq!(payload_for(&toggle, Some(&json!("on")), None).as_deref(), Some("OFF"));
        assert_eq!(payload_for(&toggle, Some(&json!(0)), None).as_deref(), Some("ON"));
        assert_eq!(payload_for(&toggle, Some(&json!("maybe")), None), None);
        assert_eq!(payload_for(&toggle, None, None), None);
        let slider = Publish { kind: "slider".into(), payload: r#"{"brightness":{value}}"#.into(), min: 0.0, max: 100.0, ..Default::default() };
        assert_eq!(payload_for(&slider, None, Some(40.0)).as_deref(), Some(r#"{"brightness":40}"#));
        assert_eq!(payload_for(&slider, None, Some(140.0)), None);
        assert!(key_ok("living.temp") && !key_ok("a b"));
        assert!(topic_ok("a/+", true) && !topic_ok("a/+", false));
    }
}
