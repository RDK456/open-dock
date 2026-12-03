//! Pushed values: data sent to this PC from scripts, CI, Home Assistant or cron jobs with
//! `POST /push/<key>` (any JSON, at most 64 KB), shown by the phone's Pushed value and Custom HTML tiles and read by
//! rules. `DELETE /push/<key>` removes one and `GET /push` lists them. Every call needs the key from Settings ›
//! Productivity as `Authorization: Bearer <key>`. Values are kept in push.json next to the settings.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

pub const MAX_BYTES: usize = 64 * 1024;
const MAX_ITEMS: usize = 200;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Item {
    pub value: Value,
    /// Unix ms.
    pub at: i64,
}

#[derive(Default)]
struct Store {
    path: Option<PathBuf>,
    items: BTreeMap<String, Item>,
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(Default::default)
}

/// Letters, digits, "-", "_" and ".", up to 64.
pub fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// Loads push.json the first time the settings folder is known.
pub fn open(path: PathBuf) {
    let mut store = store().lock().unwrap_or_else(|poison| poison.into_inner());
    if store.path.as_ref() == Some(&path) {
        return;
    }
    store.items = std::fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<BTreeMap<String, Item>>(&bytes).ok()).unwrap_or_default();
    store.items.retain(|key, _| valid_key(key));
    store.path = Some(path);
}

fn save(store: &Store) {
    if let Some(path) = &store.path {
        if let Ok(bytes) = serde_json::to_vec(&store.items) {
            let _ = std::fs::write(path, bytes);
        }
    }
}

pub fn set(key: &str, value: Value) -> Result<(), &'static str> {
    if !valid_key(key) {
        return Err("Keys are letters, digits, - _ and . (up to 64)");
    }
    if serde_json::to_vec(&value).map_or(true, |bytes| bytes.len() > MAX_BYTES) {
        return Err("Values are at most 64 KB");
    }
    let mut store = store().lock().unwrap_or_else(|poison| poison.into_inner());
    if !store.items.contains_key(key) && store.items.len() >= MAX_ITEMS {
        return Err("Too many values: delete some first");
    }
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
    store.items.insert(key.to_owned(), Item { value, at });
    save(&store);
    Ok(())
}

pub fn remove(key: &str) -> bool {
    let mut store = store().lock().unwrap_or_else(|poison| poison.into_inner());
    let removed = store.items.remove(key).is_some();
    if removed {
        save(&store);
    }
    removed
}

pub fn get(key: &str) -> Option<Item> {
    store().lock().ok()?.items.get(key).cloned()
}

pub fn all() -> BTreeMap<String, Item> {
    store().lock().map(|store| store.items.clone()).unwrap_or_default()
}

/// A rule's test on a pushed value: "> 5", ">= 5", "< 5", "<= 5", "= on", "!= off" (text compares ignore case), or a
/// bare text to equal. A number inside {"value": n} counts as n.
pub fn compare(value: &Value, test: &str) -> bool {
    let value = value.get("value").unwrap_or(value);
    let test = test.trim();
    let (op, operand) = ["<=", ">=", "!=", "<", ">", "="].iter().find_map(|op| test.strip_prefix(op).map(|rest| (*op, rest.trim()))).unwrap_or(("=", test));
    let number = value.as_f64().or_else(|| value.as_str().and_then(|text| text.trim().parse().ok()));
    let text = match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    };
    match (op, number, operand.parse::<f64>().ok()) {
        (">", Some(a), Some(b)) => a > b,
        (">=", Some(a), Some(b)) => a >= b,
        ("<", Some(a), Some(b)) => a < b,
        ("<=", Some(a), Some(b)) => a <= b,
        ("=", Some(a), Some(b)) => a == b,
        ("!=", Some(a), Some(b)) => a != b,
        ("=", _, _) => text.eq_ignore_ascii_case(operand),
        ("!=", _, _) => !text.eq_ignore_ascii_case(operand),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keys() {
        assert!(valid_key("ci.build-status_1"));
        assert!(!valid_key("") && !valid_key("a/b") && !valid_key(&"a".repeat(65)));
    }

    #[test]
    fn comparisons() {
        assert!(compare(&json!(7), "> 5"));
        assert!(compare(&json!("7.5"), ">=7.5"));
        assert!(compare(&json!({ "value": 3 }), "<4"));
        assert!(compare(&json!("ON"), "on"));
        assert!(compare(&json!("idle"), "!= busy"));
        assert!(!compare(&json!("busy"), "> 3"));
        assert!(compare(&json!(true), "= true"));
    }

    #[test]
    fn set_get_remove_and_limits() {
        assert!(set("bad key", json!(1)).is_err());
        assert!(set("big", json!("x".repeat(MAX_BYTES))).is_err());
        set("test.value", json!({ "value": 42 })).unwrap();
        assert_eq!(get("test.value").unwrap().value, json!({ "value": 42 }));
        assert!(remove("test.value") && get("test.value").is_none());
    }
}
