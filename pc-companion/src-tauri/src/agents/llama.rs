//! llama-swap: its version, loaded models and today's activity every minute, and the requests in flight from its
//! /api/events stream. Only the address set in the PC app is ever asked.
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use super::{f64_of, prefs, str_of, u64_of, AppState};
use crate::claude::{iso_ms, now_ms};

const MAX_BODY: usize = 1 << 20;
const MAX_LINE: usize = 64 * 1024;
const PAGE: u32 = 999;
const MAX_PAGES: u32 = 20;
const MAX_INFLIGHT_AGE_MS: u64 = 3_600_000;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inflight {
    pub id: String,
    pub model: String,
    pub elapsed_ms: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub connected: bool,
    pub error: Option<String>,
    pub version: Option<String>,
    pub loaded_models: Vec<String>,
    pub gen_tps: Option<f64>,
    pub today_requests: Option<u64>,
    pub today_input_tokens: Option<u64>,
    pub today_output_tokens: Option<u64>,
    pub last_request_at: Option<u64>,
    pub inflight: usize,
    pub inflight_requests: Vec<Inflight>,
}

/// In-flight requests by id: (model, first seen ms).
#[derive(Default)]
struct Live {
    url: String,
    requests: HashMap<String, (String, u64)>,
}

fn live() -> &'static Mutex<Live> {
    static LIVE: OnceLock<Mutex<Live>> = OnceLock::new();
    LIVE.get_or_init(Mutex::default)
}

/// The base address, only http(s) with a host; empty or anything else means off.
pub(super) fn base(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    (matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some()).then(|| parsed.as_str().trim_end_matches('/').to_owned())
}

/// One /api/events payload ("inflight" snapshot, upsert or remove) applied to the list.
pub(super) fn apply(requests: &mut HashMap<String, (String, u64)>, payload: &str, now: u64) {
    let Ok(root) = serde_json::from_str::<Value>(payload) else { return };
    let id_of = |value: &Value| value.as_str().map(str::to_owned).or_else(|| value.as_i64().map(|id| id.to_string()));
    let entry = |value: &Value| -> Option<(String, String, u64)> {
        let id = id_of(value.get("id")?)?;
        // A present but malformed number drops the entry; a missing one counts as 0.
        let number = |name: &str| match value.get(name) { None => Some(0), Some(number) => number.as_u64() };
        let elapsed = number("elapsed_ms")?;
        number("resp_bytes")?;
        Some((id, str_of(value, "model").unwrap_or_default().to_owned(), elapsed))
    };
    let add = |requests: &mut HashMap<String, (String, u64)>, (id, model, elapsed): (String, String, u64)| {
        let seen = requests.get(&id).map_or(now.saturating_sub(elapsed), |old| old.1);
        requests.insert(id, (model, seen));
    };
    match str_of(&root, "operation") {
        Some("snapshot") => {
            let Some(list) = root.get("requests").and_then(Value::as_array) else { return };
            requests.clear();
            list.iter().filter_map(entry).for_each(|item| add(requests, item));
        }
        Some("upsert") => {
            if let Some(item) = root.get("request").and_then(entry) {
                add(requests, item);
            }
        }
        Some("remove") => {
            if let Some(id) = root.get("id").and_then(id_of) {
                requests.remove(&id);
            }
        }
        _ => {}
    }
}

/// An SSE line's event, when it is an "inflight" one: its data (a JSON string or object) as text.
pub(super) fn sse_inflight(line: &str) -> Option<String> {
    let payload = line.strip_prefix("data:")?.trim_start();
    let root: Value = serde_json::from_str(payload).ok()?;
    if str_of(&root, "type") != Some("inflight") {
        return None;
    }
    match root.get("data")? {
        Value::String(text) => Some(text.clone()),
        object @ Value::Object(_) => Some(object.to_string()),
        _ => None,
    }
}

fn inflight_now(url: &str, now: u64) -> Vec<Inflight> {
    let Ok(mut live) = live().lock() else { return Vec::new() };
    if live.url != url {
        return Vec::new();
    }
    live.requests.retain(|_, (_, seen)| now.saturating_sub(*seen) <= MAX_INFLIGHT_AGE_MS);
    let mut list: Vec<Inflight> = live.requests.iter().map(|(id, (model, seen))| Inflight { id: id.clone(), model: model.clone(), elapsed_ms: now.saturating_sub(*seen) }).collect();
    list.sort_by(|a, b| b.elapsed_ms.cmp(&a.elapsed_ms));
    list
}

/// Follows /api/events while an address is set and a phone is connected; reconnects with 1–30 s backoff.
pub async fn events(state: Arc<AppState>) {
    let Ok(client) = reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none()).user_agent("Open Dock").build() else { return };
    let mut backoff = 1u64;
    loop {
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        let url = base(&prefs(&state).llama_swap_url);
        if let Ok(mut live) = live().lock() {
            if Some(&live.url) != url.as_ref() {
                *live = Live { url: url.clone().unwrap_or_default(), requests: HashMap::new() };
            }
        }
        let Some(url) = url.filter(|_| super::phones(&state)) else { backoff = 2; continue };
        let ok = stream(&state, &client, &url).await;
        if let Ok(mut live) = live().lock() {
            live.requests.clear();
        }
        backoff = if ok { 1 } else { (backoff * 2).clamp(1, 30) };
    }
}

async fn stream(state: &AppState, client: &reqwest::Client, url: &str) -> bool {
    let response = client.get(format!("{url}/api/events")).header("accept", "text/event-stream").send().await;
    let Ok(mut response) = response else { return false };
    let event_stream = response.headers().get("content-type").and_then(|value| value.to_str().ok()).is_some_and(|value| value.starts_with("text/event-stream"));
    if !response.status().is_success() || !event_stream {
        return false;
    }
    let (mut line, mut oversized) = (Vec::new(), false);
    // A stream lives ten minutes at most, then reconnects (llama-swap resends its snapshot).
    let end = tokio::time::Instant::now() + Duration::from_secs(600);
    loop {
        let chunk = match tokio::time::timeout_at(end, response.chunk()).await {
            Ok(Ok(Some(chunk))) => chunk,
            Ok(Ok(None)) | Err(_) => return true,
            Ok(Err(_)) => return false,
        };
        if base(&prefs(state).llama_swap_url).as_deref() != Some(url) || !super::phones(state) {
            return true;
        }
        for byte in chunk {
            if byte != b'\n' {
                if line.len() >= MAX_LINE {
                    oversized = true;
                    line.clear();
                } else if !oversized {
                    line.push(byte);
                }
                continue;
            }
            if !oversized {
                if let Some(payload) = sse_inflight(String::from_utf8_lossy(&line).trim_end_matches('\r')) {
                    if let Ok(mut live) = live().lock() {
                        apply(&mut live.requests, &payload, now_ms());
                    }
                }
            }
            line.clear();
            oversized = false;
        }
    }
}

/// Local midnight today (ms), for "today" in llama-swap's activity.
fn local_midnight(now: u64) -> u64 {
    let offset = utc_offset_minutes() * 60_000;
    let local = now as i64 + offset;
    (local - local.rem_euclid(86_400_000) - offset).max(0) as u64
}

#[cfg(windows)]
fn utc_offset_minutes() -> i64 {
    use windows::Win32::System::Time::{GetTimeZoneInformation, TIME_ZONE_INFORMATION};
    let mut info = TIME_ZONE_INFORMATION::default();
    // 2 = daylight time is in effect.
    let mode = unsafe { GetTimeZoneInformation(&mut info) };
    -i64::from(info.Bias + if mode == 2 { info.DaylightBias } else { info.StandardBias })
}

#[cfg(not(windows))]
fn utc_offset_minutes() -> i64 {
    // shortcut: "today" is the UTC day off Windows; read the local zone if a macOS user notices.
    0
}

fn iso(ms: u64) -> String {
    let (days, rest) = ((ms / 86_400_000) as i64, ms % 86_400_000);
    // civil from days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60)
}

#[derive(Default, Debug, PartialEq)]
pub(super) struct Activity {
    requests: Option<u64>,
    input: Option<u64>,
    output: Option<u64>,
    last: Option<u64>,
    tps: Option<f64>,
}

/// Today's rows, newest first, page by page until one older than `day` (or the reported total) is reached.
pub(super) fn activity(pages: &[Value], day: u64) -> Activity {
    let mut out = Activity::default();
    let Some(first) = pages.first() else { return out };
    let total = u64_of(first, "total");
    let (mut input, mut output, mut in_day, mut seen) = (0u64, 0u64, 0u64, 0u64);
    let (mut newest_read, mut older, mut complete, mut done) = (false, false, true, false);
    let mut ids = std::collections::HashSet::new();
    let newest = first.get("data").and_then(Value::as_array).into_iter().flatten().filter_map(|row| u64_of(row, "id")).max();
    for (index, page) in pages.iter().enumerate() {
        let Some(rows) = page.get("data").and_then(Value::as_array) else { complete = false; break };
        let mut skipped = 0;
        for row in rows {
            if !row.is_object() || u64_of(row, "id").is_some_and(|id| (index > 0 && Some(id) > newest) || !ids.insert(id)) {
                skipped += 1;
                continue;
            }
            let tokens = row.get("tokens").unwrap_or(&Value::Null);
            if !newest_read {
                newest_read = true;
                out.tps = f64_of(tokens, "tokens_per_second");
            }
            if let Some(at) = str_of(row, "timestamp").and_then(iso_ms) {
                out.last = out.last.max(Some(at));
                if at < day {
                    older = true;
                    break;
                }
            }
            in_day += 1;
            input += u64_of(tokens, "input_tokens").unwrap_or(0);
            output += u64_of(tokens, "output_tokens").unwrap_or(0);
        }
        if older {
            done = true;
            break;
        }
        seen += rows.len() as u64 - skipped;
        match total {
            Some(expected) if seen >= expected => { done = true; break; }
            Some(_) if rows.is_empty() => { complete = false; break; }
            None if rows.is_empty() => { done = true; break; }
            _ => {}
        }
    }
    // Pages ran out (a failed read or the page cap) before today's rows did.
    complete &= done;
    out.requests = if older { complete.then_some(in_day) } else { total.or(complete.then_some(in_day)) };
    out.input = complete.then_some(input);
    out.output = complete.then_some(output);
    out
}

pub(super) fn loaded(models: Option<&Value>) -> Vec<String> {
    models.and_then(|models| models.get("data")?.as_array()).into_iter().flatten()
        .filter(|model| model.pointer("/status/value").and_then(Value::as_str) == Some("loaded"))
        .filter_map(|model| str_of(model, "id").map(str::to_owned))
        .collect()
}

#[derive(Default)]
pub struct Poller {
    url: String,
    next_at: u64,
    snapshot: Option<Snapshot>,
    client: Option<reqwest::Client>,
}

impl Poller {
    async fn get(&self, client: &reqwest::Client, path: &str) -> Option<Value> {
        let mut response = client.get(format!("{}/{path}", self.url)).send().await.ok()?.error_for_status().ok()?;
        if response.content_length().is_some_and(|length| length as usize > MAX_BODY) {
            return None;
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if body.len() + chunk.len() > MAX_BODY {
                return None;
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&body).ok()
    }

    async fn refresh(&self, client: &reqwest::Client) -> Snapshot {
        let Some(version) = self.get(client, "api/version").await else {
            return Snapshot { error: Some("offline".into()), ..Snapshot::default() };
        };
        let models = self.get(client, "v1/models").await;
        let now = now_ms();
        let day = local_midnight(now);
        let start = escape(&iso(day));
        let mut pages = Vec::new();
        for page in 1..=MAX_PAGES {
            let Some(body) = self.get(client, &format!("api/metrics/activity?start={start}&limit={PAGE}&page={page}")).await else { break };
            let rows = body.get("data").and_then(Value::as_array).map_or(0, Vec::len);
            let oldest = body.get("data").and_then(Value::as_array).and_then(|rows| rows.last()).and_then(|row| str_of(row, "timestamp")).and_then(iso_ms);
            pages.push(body);
            let total = u64_of(&pages[0], "total");
            let seen: usize = pages.iter().map(|page| page.get("data").and_then(Value::as_array).map_or(0, Vec::len)).sum();
            if rows == 0 || oldest.is_some_and(|at| at < day) || total.is_some_and(|total| seen as u64 >= total) {
                break;
            }
        }
        let mut today = activity(&pages, day);
        if today.last.is_none() && (today.requests == Some(0) || pages.is_empty()) {
            if let Some(newest) = self.get(client, "api/metrics/activity?limit=1&page=1").await {
                if let Some(row) = newest.get("data").and_then(Value::as_array).and_then(|rows| rows.first()) {
                    today.tps = row.get("tokens").and_then(|tokens| f64_of(tokens, "tokens_per_second"));
                    today.last = str_of(row, "timestamp").and_then(iso_ms);
                }
            }
        }
        Snapshot {
            connected: true,
            error: None,
            version: str_of(&version, "version").map(str::to_owned),
            loaded_models: loaded(models.as_ref()),
            gen_tps: today.tps,
            today_requests: today.requests,
            today_input_tokens: today.input,
            today_output_tokens: today.output,
            last_request_at: today.last,
            ..Snapshot::default()
        }
    }

    /// Asks again every minute; the requests in flight are current on every call.
    pub async fn tick(&mut self, prefs: &super::Prefs) -> Option<Snapshot> {
        let Some(url) = base(&prefs.llama_swap_url) else {
            *self = Poller { client: self.client.take(), ..Poller::default() };
            return None;
        };
        if url != self.url {
            (self.url, self.next_at, self.snapshot) = (url, 0, None);
        }
        let now = now_ms();
        if now >= self.next_at {
            self.next_at = now + 60_000;
            let client = self.client.get_or_insert_with(|| reqwest::Client::builder().timeout(Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none()).user_agent("Open Dock").build().unwrap_or_default()).clone();
            self.snapshot = Some(self.refresh(&client).await);
        }
        let mut snapshot = self.snapshot.clone()?;
        if snapshot.connected {
            snapshot.inflight_requests = inflight_now(&self.url, now_ms());
            snapshot.inflight = snapshot.inflight_requests.len();
        }
        Some(snapshot)
    }
}

fn escape(text: &str) -> String {
    text.bytes().map(|byte| if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) { (byte as char).to_string() } else { format!("%{byte:02X}") }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn address() {
        assert_eq!(base(" http://box:8080/ ").as_deref(), Some("http://box:8080"));
        assert!(base("ftp://box").is_none() && base("").is_none());
    }

    #[test]
    fn inflight_events() {
        let mut requests = HashMap::new();
        apply(&mut requests, r#"{"operation":"snapshot","requests":[{"id":1,"model":"qwen","elapsed_ms":500},{"id":"bad","elapsed_ms":"x"}]}"#, 10_000);
        assert_eq!(requests.get("1"), Some(&("qwen".to_owned(), 9_500)));
        apply(&mut requests, r#"{"operation":"upsert","request":{"id":"2","model":"llama"}}"#, 11_000);
        apply(&mut requests, r#"{"operation":"upsert","request":{"id":1,"model":"qwen","elapsed_ms":1500}}"#, 11_000);
        assert_eq!(requests.get("1").unwrap().1, 9_500);
        apply(&mut requests, r#"{"operation":"remove","id":2}"#, 12_000);
        assert_eq!(requests.len(), 1);
        assert_eq!(sse_inflight(r#"data: {"type":"inflight","data":"{\"operation\":\"remove\",\"id\":1}"}"#).as_deref(), Some(r#"{"operation":"remove","id":1}"#));
        assert!(sse_inflight(r#"data: {"type":"logs","data":"x"}"#).is_none());
    }

    #[test]
    fn today() {
        let day = iso_ms("2026-12-03T00:00:00Z").unwrap();
        assert_eq!(iso(day), "2026-12-03T00:00:00Z");
        let page = json!({ "total": 3, "data": [
            { "id": 3, "timestamp": "2026-12-03T10:00:00Z", "tokens": { "input_tokens": 10, "output_tokens": 20, "tokens_per_second": 42.5 } },
            { "id": 2, "timestamp": "2026-12-03T09:00:00Z", "tokens": { "input_tokens": 1, "output_tokens": 2 } },
            { "id": 1, "timestamp": "2026-12-02T23:00:00Z", "tokens": { "input_tokens": 100 } } ] });
        let result = activity(&[page], day);
        assert_eq!(result, Activity { requests: Some(2), input: Some(11), output: Some(22), last: iso_ms("2026-12-03T10:00:00Z"), tps: Some(42.5) });
        assert_eq!(loaded(Some(&json!({ "data": [{ "id": "a", "status": { "value": "loaded" } }, { "id": "b" }] }))), ["a"]);
        assert_eq!(local_midnight(day + 5) % 60_000, 0);
    }
}
