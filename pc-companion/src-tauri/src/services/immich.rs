//! Photo frame from Immich: the still images of an album (or the whole library), one shown at a time, the next every
//! `interval` seconds, in shuffled order. The PC fetches Immich's preview-size picture with the API key and sends the
//! JPEG to the phone; the server address and the key stay here. Errors name neither.
use std::time::Duration;

use base64::Engine;
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{now_ms, publish, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub url: String,
    pub api_key: String,
    /// An album id; empty for the whole library.
    pub album: String,
    /// Seconds per photo (10 to 3600; 0 means 60).
    pub interval: u64,
}

const MAX_PHOTOS: usize = 2000;
const MAX_IMAGE: usize = 1_500_000;

fn uuid_ok(text: &str) -> bool {
    text.len() == 36 && text.chars().enumerate().all(|(index, c)| if [8, 13, 18, 23].contains(&index) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// The ids of a search page's still images (no videos, nothing in the trash), and whether another page follows.
pub fn page(answer: &Value) -> Option<(Vec<String>, bool)> {
    let found = answer.pointer("/assets/items")?.as_array()?;
    let ids = found.iter().filter(|asset| asset["type"] == "IMAGE" && asset["isTrashed"] != true).filter_map(|asset| asset["id"].as_str()).filter(|id| uuid_ok(id)).map(str::to_owned).collect();
    let more = answer.pointer("/assets/nextPage").and_then(Value::as_str).is_some_and(|next| !next.is_empty());
    Some((ids, more))
}

/// The address as a base: plain http(s), no login, query or fragment.
pub fn server(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches('/');
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    (!rest.is_empty() && !rest.contains(['@', '?', '#'])).then(|| url.to_owned())
}

pub async fn run(mut ctx: Ctx) {
    let settings = ctx.config.immich.clone();
    let key = settings.api_key.trim().to_owned();
    let Some(base) = server(&settings.url).filter(|_| !key.is_empty() && key.chars().all(|c| c.is_ascii_graphic())) else {
        publish("photos", json!({ "error": "Set up Immich in Settings › Services" }));
        return std::future::pending().await;
    };
    let album = settings.album.trim().to_owned();
    let every = if settings.interval == 0 { 60 } else { settings.interval.clamp(10, 3600) };
    let mut photos: Vec<String> = Vec::new();
    let mut listed_at = 0;
    let mut next = 0;
    loop {
        if photos.is_empty() || now_ms() - listed_at > 3_600_000 {
            listed_at = now_ms();
            let mut found = Vec::new();
            for number in 1..=10 {
                let mut body = json!({ "type": "IMAGE", "size": 250, "page": number });
                if uuid_ok(&album) {
                    body["albumIds"] = json!([album]);
                }
                let request = super::http().post(format!("{base}/api/search/metadata")).header("x-api-key", &key).header("Content-Type", "application/json").body(body.to_string());
                match super::fetch_json(request).await.map(|answer| page(&answer)) {
                    Ok(Some((ids, more))) => {
                        found.extend(ids);
                        if !more || found.len() >= MAX_PHOTOS {
                            break;
                        }
                    }
                    Ok(None) => {
                        publish("photos", json!({ "error": "That doesn't look like an Immich server" }));
                        break;
                    }
                    Err(kind) => {
                        publish("photos", json!({ "error": match kind { "auth" => "Immich refused the API key", "notFound" => "Immich couldn't read that album", "unreachable" | "timeout" => "The Immich server can't be reached", _ => "Couldn't read Immich" } }));
                        break;
                    }
                }
            }
            found.truncate(MAX_PHOTOS);
            found.shuffle(&mut rand::rng());
            if !found.is_empty() {
                photos = found;
                next = 0;
            }
        }
        if let Some(id) = photos.get(next % photos.len().max(1)).cloned() {
            next += 1;
            let request = super::http().get(format!("{base}/api/assets/{id}/thumbnail?size=preview")).header("x-api-key", &key);
            if let Ok(response) = request.send().await.and_then(reqwest::Response::error_for_status) {
                let kind = response.headers().get("content-type").and_then(|value| value.to_str().ok()).unwrap_or("image/jpeg").to_owned();
                if let Ok(bytes) = response.bytes().await {
                    if bytes.len() <= MAX_IMAGE && kind.starts_with("image/") {
                        publish("photos", json!({ "image": format!("data:{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)), "count": photos.len(), "at": now_ms(), "every": every }));
                    }
                }
            }
        }
        // A tap on the tile shows the next photo now.
        let wait = if photos.is_empty() { 300 } else { every };
        let _ = ctx.sleep(Duration::from_secs(wait)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_pages_and_addresses() {
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        let answer = json!({ "assets": { "items": [
            { "id": id, "type": "IMAGE" }, { "id": id.replace('0', "1"), "type": "VIDEO" },
            { "id": "../../x", "type": "IMAGE" }, { "id": id.replace('f', "e"), "type": "IMAGE", "isTrashed": true },
        ], "nextPage": "2" } });
        assert_eq!(page(&answer), Some((vec![id.to_owned()], true)));
        assert_eq!(page(&json!({ "assets": { "items": [], "nextPage": null } })), Some((vec![], false)));
        assert_eq!(page(&json!([])), None);
        assert_eq!(server(" http://192.168.1.10:2283/ ").as_deref(), Some("http://192.168.1.10:2283"));
        assert_eq!(server("ftp://x"), None);
        assert_eq!(server("http://user:pw@x"), None);
    }
}
