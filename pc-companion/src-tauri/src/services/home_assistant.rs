//! Home Assistant over its REST API with a long-lived access token. The phone sees only the entities its tiles list,
//! read every 3 s, and can switch only those listed on a tile with control on. The address and token stay here.
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{clip, fetch_json, lines, publish, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    /// http://homeassistant.local:8123
    pub url: String,
    pub token: String,
}

const MAX_ENTITIES: usize = 200;

/// Entity ids a tile lists: "domain.object_id", lowercase letters, digits and underscores.
pub fn entity_ok(id: &str) -> bool {
    id.split_once('.').is_some_and(|(domain, object)| {
        let part = |part: &str| !part.is_empty() && part.len() <= 120 && part.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_');
        part(domain) && part(object)
    })
}

/// One entity from /api/states, as a tile shows it.
pub fn entity(state: &Value) -> Option<Value> {
    let id = state.get("entity_id")?.as_str()?;
    let attributes = state.get("attributes").cloned().unwrap_or(Value::Null);
    let text = |key: &str| attributes.get(key).and_then(Value::as_str).map(|text| clip(text, 80));
    Some(json!({
        "id": id,
        "state": clip(state.get("state").and_then(Value::as_str).unwrap_or("unknown"), 60),
        "name": text("friendly_name").unwrap_or_else(|| id.to_owned()),
        "unit": text("unit_of_measurement"),
        "deviceClass": text("device_class"),
        "icon": text("icon"),
        "brightness": attributes.get("brightness").and_then(Value::as_u64),
        "switchable": service_for(id, "").is_some(),
        "changed": state.get("last_changed").and_then(Value::as_str),
    }))
}

/// The service a tap calls for an entity in `state`: toggles most, presses buttons, runs scenes and scripts. A lock
/// or a vacuum needs a known state, so a failed read never unlocks a door.
pub fn service_for(id: &str, state: &str) -> Option<(&'static str, &'static str)> {
    let known = !matches!(state, "" | "unknown" | "unavailable");
    Some(match id.split('.').next()? {
        "light" | "switch" | "fan" | "input_boolean" | "automation" | "siren" | "humidifier" | "group" => ("homeassistant", "toggle"),
        "cover" => ("cover", "toggle"),
        "media_player" => ("media_player", "media_play_pause"),
        "scene" => ("scene", "turn_on"),
        "script" => ("script", "turn_on"),
        "button" => ("button", "press"),
        "input_button" => ("input_button", "press"),
        "lock" if known || state.is_empty() => ("lock", if state == "locked" { "unlock" } else { "lock" }),
        "vacuum" if known || state.is_empty() => ("vacuum", if state == "cleaning" { "return_to_base" } else { "start" }),
        _ => return None,
    })
}

fn base(settings: &Settings) -> Option<String> {
    let url = settings.url.trim().trim_end_matches('/');
    (url.starts_with("http://") || url.starts_with("https://")).then(|| url.to_owned())
}

pub async fn run(mut ctx: Ctx) {
    let settings = ctx.config.home_assistant.clone();
    let Some(base) = base(&settings).filter(|_| !settings.token.trim().is_empty()) else {
        publish("home_assistant", json!({ "error": "Set up Home Assistant in Settings › Services" }));
        return std::future::pending().await;
    };
    let auth = format!("Bearer {}", settings.token.trim());
    let mut error: Option<String> = None;
    loop {
        let mut ids: Vec<String> = ctx.tiles().iter().flat_map(|tile| lines(&tile.target)).filter(|id| entity_ok(id)).collect();
        ids.dedup();
        ids.truncate(MAX_ENTITIES);
        let states = fetch_json(super::http().get(format!("{base}/api/states")).header("Authorization", &auth)).await;
        let out = match &states {
            Ok(Value::Array(all)) => {
                let entities: Vec<Value> = ids.iter().map(|id| all.iter().find(|state| state.get("entity_id").and_then(Value::as_str) == Some(id)).and_then(entity).unwrap_or_else(|| json!({ "id": id, "name": id, "state": "unknown" }))).collect();
                json!({ "entities": entities, "error": error })
            }
            Ok(_) => json!({ "entities": [], "error": "Home Assistant sent an answer Open Dock can't read" }),
            Err(kind) => json!({ "entities": [], "error": match *kind { "auth" => "Home Assistant refused the token", "unreachable" | "timeout" => "Home Assistant doesn't answer", _ => "Couldn't read Home Assistant" } }),
        };
        publish("home_assistant", out.clone());
        let Some(action) = ctx.sleep(Duration::from_secs(3)).await else { continue };
        let Some(id) = action.id.filter(|id| entity_ok(id) && action.action == "toggle") else { continue };
        if !super::allowed(&ctx.tiles(), "home_assistant", Some(&id)) {
            continue;
        }
        let state = out["entities"].as_array().and_then(|list| list.iter().find(|entity| entity["id"] == id.as_str())).and_then(|entity| entity["state"].as_str()).unwrap_or("unknown");
        // Locks and vacuums act on a fresh state only (see service_for).
        let fresh = if id.starts_with("lock.") || id.starts_with("vacuum.") { state } else { "" };
        let Some((domain, service)) = service_for(&id, fresh) else {
            error = Some("Home Assistant doesn't report this entity's state".into());
            continue;
        };
        let request = super::http().post(format!("{base}/api/services/{domain}/{service}")).header("Authorization", &auth).header("Content-Type", "application/json").body(json!({ "entity_id": id }).to_string());
        error = request.send().await.and_then(reqwest::Response::error_for_status).err().map(|failure| format!("Home Assistant refused it ({})", super::error_kind(&failure)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entities() {
        assert!(entity_ok("light.desk_lamp"));
        assert!(!entity_ok("light"));
        assert!(!entity_ok("light.Desk"));
        assert!(!entity_ok("light.desk/../x"));
        let state = json!({"entity_id":"sensor.temp","state":"21.5","attributes":{"friendly_name":"Office","unit_of_measurement":"°C","device_class":"temperature"},"last_changed":"2026-12-01T10:00:00Z"});
        let out = entity(&state).unwrap();
        assert_eq!(out["name"], "Office");
        assert_eq!(out["unit"], "°C");
        assert_eq!(out["switchable"], false);
        assert_eq!(entity(&json!({"entity_id":"light.a","state":"on","attributes":{}})).unwrap()["switchable"], true);
    }

    #[test]
    fn services() {
        assert_eq!(service_for("light.a", ""), Some(("homeassistant", "toggle")));
        assert_eq!(service_for("scene.movie", ""), Some(("scene", "turn_on")));
        assert_eq!(service_for("lock.door", "locked"), Some(("lock", "unlock")));
        assert_eq!(service_for("lock.door", "unlocked"), Some(("lock", "lock")));
        assert_eq!(service_for("lock.door", "unavailable"), None);
        assert_eq!(service_for("vacuum.robo", "cleaning"), Some(("vacuum", "return_to_base")));
        assert_eq!(service_for("sensor.temp", ""), None);
    }
}
