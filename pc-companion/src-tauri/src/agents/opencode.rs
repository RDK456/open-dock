//! OpenCode: its sessions from its local service (GET /api/session) and, with Approvals on, its permission requests
//! and questions as phone cards answered through the same service. The service's address and password come from its
//! service.json; the password only ever goes to that loopback address.
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::task::JoinHandle;

use super::{folder_name, home, label, prefs, str_of, u64_of, AgentSession, AppState};
use crate::claude::{self, Answer, Choice};

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Service {
    url: String,
    password: String,
}

fn service_path() -> Option<PathBuf> {
    let home = home();
    let mut candidates = Vec::new();
    if let Some(xdg) = std::env::var_os("XDG_STATE_HOME").filter(|xdg| !xdg.is_empty()) {
        candidates.push(PathBuf::from(xdg).join("opencode").join("service.json"));
    }
    candidates.push(home.join(".local").join("state").join("opencode").join("service.json"));
    if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            candidates.push(PathBuf::from(local).join("opencode").join("service.json"));
        }
    }
    if cfg!(target_os = "macos") {
        candidates.push(home.join("Library").join("Application Support").join("opencode").join("service.json"));
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// service.json, only when its address is plain http on this PC.
pub(super) fn parse_service(text: &str) -> Option<Service> {
    let root: Value = serde_json::from_str(text).ok()?;
    let url = str_of(&root, "url")?.trim_end_matches('/').to_owned();
    let password = str_of(&root, "password").filter(|password| !password.is_empty())?.to_owned();
    let parsed = reqwest::Url::parse(&url).ok()?;
    let loopback = matches!(parsed.host_str(), Some("127.0.0.1" | "localhost" | "::1" | "[::1]"));
    (parsed.scheme() == "http" && loopback).then_some(Service { url, password })
}

fn service() -> Option<Service> {
    // shortcut: OpenCode inside WSL distros isn't looked for; add \\wsl.localhost discovery if someone asks.
    parse_service(&std::fs::read_to_string(service_path()?).ok()?)
}

async fn get(client: &reqwest::Client, service: &Service, path: &str) -> Result<Option<Value>, ()> {
    let response = client.get(format!("{}{path}", service.url)).basic_auth("opencode", Some(&service.password)).send().await.map_err(|_| ())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(());
    }
    serde_json::from_str::<Value>(&response.text().await.map_err(|_| ())?).map(Some).map_err(|_| ())
}

fn data(root: &Value) -> Option<&Vec<Value>> {
    root.get("data")?.as_array()
}

/// The service's sessions updated in the last three hours.
pub(super) fn parse_sessions(root: &Value, now: u64, titles: bool) -> Vec<AgentSession> {
    let cutoff = now.saturating_sub(3 * 3_600_000);
    let mut list: Vec<AgentSession> = data(root).into_iter().flatten().filter_map(|entry| {
        let id = str_of(entry, "id")?;
        let time = entry.get("time").unwrap_or(&Value::Null);
        let updated = u64_of(time, "updated").filter(|updated| *updated >= cutoff)?;
        let (busy_at, idle_at, compacting_at) = (u64_of(time, "busy"), u64_of(time, "idle"), u64_of(time, "compacting"));
        let last_work = match (compacting_at, busy_at) { (Some(c), Some(b)) if c > b => Some(c), (Some(c), None) => Some(c), (_, b) => b };
        let busy = last_work.is_some_and(|work| idle_at.is_none_or(|idle| work > idle));
        let directory = entry.get("location").and_then(|location| str_of(location, "directory")).unwrap_or_default();
        let project = Some(folder_name(directory)).filter(|name| !name.is_empty()).unwrap_or_else(|| "opencode".into());
        let tokens = entry.get("tokens").unwrap_or(&Value::Null);
        let cache = tokens.get("cache").unwrap_or(&Value::Null);
        let (input, output, read, write) = (u64_of(tokens, "input").unwrap_or(0), u64_of(tokens, "output").unwrap_or(0), u64_of(cache, "read").unwrap_or(0), u64_of(cache, "write").unwrap_or(0));
        let title = label(str_of(entry, "title"), 120);
        let short: String = id.chars().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect();
        Some(AgentSession {
            id: format!("opencode:{id}"),
            tool: "opencode",
            name: if titles { title.clone().unwrap_or(short) } else { short },
            project: claude::clip(&project, 60),
            status: if busy { "busy" } else { "idle" },
            since: updated,
            started_at: u64_of(time, "created").unwrap_or(updated),
            model: entry.get("model").and_then(|model| label(str_of(model, "id"), 80)),
            total_tokens: Some(input + output + read + write),
            input_tokens: Some(input),
            output_tokens: Some(output),
            cached_input_tokens: Some(read),
            reasoning_tokens: Some(u64_of(tokens, "reasoning").unwrap_or(0)),
            turn_started_at: busy.then_some(busy_at).flatten(),
            outcome: if busy { None } else { match str_of(entry, "outcome") { Some("succeeded") => Some("completed"), Some("interrupted") => Some("aborted"), Some("failed") => Some("failed"), _ => None } },
            title: titles.then_some(title).flatten(),
            ..AgentSession::default()
        })
    }).collect();
    list.sort_by(|a, b| b.since.cmp(&a.since));
    list.truncate(50);
    list
}

pub async fn sessions(client: &reqwest::Client, titles: bool) -> Vec<AgentSession> {
    let Some(service) = service() else { return Vec::new() };
    match get(client, &service, "/api/session").await {
        Ok(Some(root)) => parse_sessions(&root, crate::claude::now_ms(), titles),
        _ => Vec::new(),
    }
}

// ---------------------------------------------------------------- approvals

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Permission {
    id: String,
    session_id: String,
    action: String,
    resources: Vec<String>,
    message: Option<String>,
    directory: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Field {
    key: String,
    title: Option<String>,
    description: Option<String>,
    custom: bool,
    /// (value, label, description)
    options: Vec<(String, String, Option<String>)>,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Form {
    id: String,
    session_id: String,
    fields: Vec<Field>,
    directory: Option<String>,
}

pub(super) fn parse_permissions(root: &Value, directory: Option<&str>) -> Option<Vec<Permission>> {
    Some(data(root)?.iter().filter_map(|entry| {
        let strings = |name: &str| entry.get(name).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();
        Some(Permission {
            id: str_of(entry, "id")?.to_owned(),
            session_id: str_of(entry, "sessionID")?.to_owned(),
            action: str_of(entry, "action").unwrap_or_default().to_owned(),
            resources: strings("resources"),
            message: str_of(entry, "message").map(str::to_owned),
            directory: directory.map(str::to_owned),
        })
    }).collect())
}

pub(super) fn parse_forms(root: &Value, directory: Option<&str>) -> Option<Vec<Form>> {
    Some(data(root)?.iter().filter_map(|entry| {
        let fields = entry.get("fields").and_then(Value::as_array).into_iter().flatten().filter_map(|field| Some(Field {
            key: str_of(field, "key")?.to_owned(),
            title: str_of(field, "title").map(str::to_owned),
            description: str_of(field, "description").map(str::to_owned),
            custom: field.get("custom").and_then(Value::as_bool) == Some(true),
            options: field.get("options").and_then(Value::as_array).into_iter().flatten().filter_map(|option| {
                let value = str_of(option, "value").filter(|value| !value.is_empty())?;
                Some((value.to_owned(), str_of(option, "label").unwrap_or(value).to_owned(), str_of(option, "description").map(str::to_owned)))
            }).collect(),
        })).collect();
        Some(Form { id: str_of(entry, "id")?.to_owned(), session_id: str_of(entry, "sessionID")?.to_owned(), fields, directory: directory.map(str::to_owned) })
    }).collect())
}

pub(super) fn tool_title(action: &str) -> String {
    match action {
        "shell" => "Run a command".into(),
        "edit" => "Edit a file".into(),
        "read" => "Read a file".into(),
        "glob" => "Search for files".into(),
        "grep" => "Search file contents".into(),
        "webfetch" => "Fetch a web page".into(),
        "websearch" => "Search the web".into(),
        "subagent" => "Run a subagent".into(),
        "skill" => "Use a skill".into(),
        "question" => "OpenCode has a question".into(),
        "external_directory" => "Open a folder outside the project".into(),
        "execute" => "Use Code Mode".into(),
        // an MCP tool: <server>_<tool>
        action if action.contains('_') => format!("Use {}", action.replace('_', " › ")),
        action => format!("Use {action}"),
    }
}

pub(super) fn high_risk(action: &str) -> bool {
    !matches!(action, "read" | "glob" | "grep" | "webfetch" | "websearch" | "skill" | "question")
}

pub(super) fn detail(permission: &Permission) -> String {
    let message = permission.message.as_deref().filter(|message| !message.is_empty()).map(|message| format!("{message}\n\n")).unwrap_or_default();
    format!("{message}{}", permission.resources.join("\n")).trim_end().to_owned()
}

pub(super) fn form_detail(form: &Form) -> String {
    const NONE: &str = "OpenCode is asking something; answer it on the PC if the phone shows no answers.";
    if let [field] = form.fields.as_slice() {
        return field.description.clone().filter(|text| !text.is_empty()).or_else(|| field.title.clone().filter(|text| !text.is_empty())).unwrap_or_else(|| NONE.into());
    }
    let text = form.fields.iter().map(|field| {
        let mut part = format!("{}{}", field.title.as_deref().filter(|title| !title.is_empty()).map(|title| format!("{title}: ")).unwrap_or_default(), field.description.as_deref().unwrap_or_default());
        for (_, label, description) in &field.options {
            part.push_str(&format!("\n  • {label}{}", description.as_deref().filter(|text| !text.is_empty()).map(|text| format!(" — {text}")).unwrap_or_default()));
        }
        if field.custom {
            part.push_str("\n  (you can also type your own answer)");
        }
        part
    }).collect::<Vec<_>>().join("\n\n");
    if text.is_empty() { NONE.into() } else { text }
}

fn project(directory: Option<&str>) -> String {
    Some(folder_name(directory.unwrap_or_default())).filter(|name| !name.is_empty()).unwrap_or_else(|| "opencode".into())
}

async fn reply(client: &reqwest::Client, service: &Service, path: String, body: Value) {
    let _ = client.post(format!("{}{path}", service.url)).basic_auth("opencode", Some(&service.password)).json(&body).send().await;
}

fn escape(text: &str) -> String {
    text.bytes().map(|byte| if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) { (byte as char).to_string() } else { format!("%{byte:02X}") }).collect()
}

async fn offer_permission(state: Arc<AppState>, client: reqwest::Client, service: Service, request: Permission) {
    let wait = claude::wait_of(&state);
    let ask = claude::agent_card(&request.action, Some(tool_title(&request.action)), "permission", detail(&request), high_risk(&request.action), wait);
    let answer = claude::ask_agent(&format!("opencode:{}", request.session_id), &project(request.directory.as_deref()), ask, wait).await;
    // shortcut: no "Always" (OpenCode's save patterns); the phone card has Allow / Deny only.
    let decision = match answer { Some(Answer::Allow) => "once", Some(Answer::Deny) => "reject", _ => return };
    reply(&client, &service, format!("/api/session/{}/permission/{}/reply", escape(&request.session_id), escape(&request.id)), json!({ "decision": decision })).await;
}

async fn offer_form(state: Arc<AppState>, client: reqwest::Client, service: Service, form: Form) {
    let wait = claude::wait_of(&state);
    let single = (form.fields.len() == 1).then(|| form.fields[0].clone());
    let title = single.as_ref().and_then(|field| field.title.clone()).filter(|title| !title.is_empty()).unwrap_or_else(|| "OpenCode has a question".into());
    let mut ask = claude::agent_card("question", Some(title), "question", form_detail(&form), false, wait);
    if let Some(field) = &single {
        ask.choices = field.options.iter().map(|(_, label, description)| Choice { label: label.clone(), description: description.clone() }).collect();
        ask.typed = field.custom;
    }
    let answer = claude::ask_agent(&format!("opencode:{}", form.session_id), &project(form.directory.as_deref()), ask, wait).await;
    let (Some(field), Some(Answer::Text(text))) = (single, answer) else { return };
    // A picked choice goes back as its value; typed text as itself.
    let value = field.options.iter().find(|(_, label, _)| *label == text).map(|(value, _, _)| value.clone()).unwrap_or(text);
    reply(&client, &service, format!("/api/session/{}/form/{}/reply", escape(&form.session_id), escape(&form.id)), json!({ "answer": serde_json::Map::from_iter([(field.key, Value::String(value))]) })).await;
}

/// Reads OpenCode's queues every second while Approvals is on and a phone is connected; each new request becomes a
/// card, and a card whose request has gone (answered at the PC) is withdrawn.
pub async fn approvals(state: Arc<AppState>) {
    let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(4)).no_proxy().build() else { return };
    let mut offered: HashMap<String, JoinHandle<()>> = HashMap::new();
    let mut directories: Vec<Option<String>> = vec![None];
    let mut directories_at = 0u64;
    let mut ended: HashSet<String> = HashSet::new();
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        offered.retain(|id, task| {
            if task.is_finished() {
                ended.insert(id.clone());
            }
            !task.is_finished()
        });
        let service = service();
        let on = prefs(&state).opencode_approvals && claude::phone_ready(&state);
        let Some(service) = service.filter(|_| on) else {
            offered.drain().for_each(|(_, task)| task.abort());
            continue;
        };
        let now = claude::now_ms();
        if now >= directories_at {
            directories_at = now + 30_000;
            if let Ok(Some(root)) = get(&client, &service, "/api/session").await {
                let mut found: Vec<Option<String>> = vec![None];
                for entry in data(&root).into_iter().flatten() {
                    if let Some(directory) = entry.get("location").and_then(|location| str_of(location, "directory")).filter(|directory| !directory.is_empty()) {
                        if !found.contains(&Some(directory.to_owned())) && found.len() <= 12 {
                            found.push(Some(directory.to_owned()));
                        }
                    }
                }
                directories = found;
            }
        }
        let (mut live, mut unread) = (HashMap::new(), false);
        let mut forms = HashMap::new();
        for directory in &directories {
            let query = directory.as_deref().map(|directory| format!("?location%5Bdirectory%5D={}", escape(directory))).unwrap_or_default();
            match get(&client, &service, &format!("/api/permission/request{query}")).await {
                Ok(Some(root)) => match parse_permissions(&root, directory.as_deref()) {
                    Some(list) => list.into_iter().for_each(|request| { live.entry(format!("p:{}", request.id)).or_insert(request); }),
                    None => unread = true,
                },
                Ok(None) => {}
                Err(()) => unread = true,
            }
            match get(&client, &service, &format!("/api/form{query}")).await {
                Ok(Some(root)) => match parse_forms(&root, directory.as_deref()) {
                    Some(list) => list.into_iter().for_each(|form| { forms.entry(format!("f:{}", form.id)).or_insert(form); }),
                    None => unread = true,
                },
                Ok(None) => {}
                Err(()) => unread = true,
            }
        }
        // A failed read isn't an empty queue: cards stay until a read shows their request gone.
        if !unread {
            offered.retain(|id, task| {
                let keep = live.contains_key(id) || forms.contains_key(id);
                if !keep {
                    task.abort();
                }
                keep
            });
            ended.retain(|id| live.contains_key(id) || forms.contains_key(id));
        }
        for (id, request) in live {
            if offered.len() >= 8 || offered.contains_key(&id) || ended.contains(&id) {
                continue;
            }
            offered.insert(id, tokio::spawn(offer_permission(state.clone(), client.clone(), service.clone(), request)));
        }
        for (id, form) in forms {
            if offered.len() >= 8 || offered.contains_key(&id) || ended.contains(&id) {
                continue;
            }
            offered.insert(id, tokio::spawn(offer_form(state.clone(), client.clone(), service.clone(), form)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_file() {
        assert_eq!(parse_service(r#"{"url":"http://127.0.0.1:4096/","password":"pw"}"#).unwrap().url, "http://127.0.0.1:4096");
        assert!(parse_service(r#"{"url":"http://evil.example:4096","password":"pw"}"#).is_none());
        assert!(parse_service(r#"{"url":"https://127.0.0.1:4096","password":"pw"}"#).is_none());
        assert!(parse_service(r#"{"url":"http://127.0.0.1:4096"}"#).is_none());
    }

    #[test]
    fn session_list() {
        let now = 10 * 3_600_000;
        let root = json!({ "data": [
            { "id": "ses_abcdefghij", "title": "Fix it", "time": { "created": now - 5000, "updated": now - 1000, "busy": now - 2000, "idle": now - 3000 }, "location": { "directory": "C:\\code\\Deck" }, "tokens": { "input": 10, "output": 5, "cache": { "read": 3, "write": 2 } }, "model": { "id": "gpt-5" } },
            { "id": "ses_old", "time": { "updated": 1 } },
            { "id": "ses_done", "outcome": "interrupted", "time": { "updated": now - 500, "busy": 1, "idle": 2 } }
        ] });
        let list = parse_sessions(&root, now, false);
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].status, list[0].outcome, list[0].project.as_str()), ("idle", Some("aborted"), "opencode"));
        let busy = &list[1];
        assert_eq!((busy.status, busy.name.as_str(), busy.project.as_str(), busy.total_tokens, busy.turn_started_at), ("busy", "efghij", "Deck", Some(20), Some(now - 2000)));
        assert!(busy.title.is_none());
        assert_eq!(parse_sessions(&root, now, true)[1].name, "Fix it");
    }

    #[test]
    fn queues() {
        let root = json!({ "data": [{ "id": "per_1", "sessionID": "ses_1", "action": "shell", "resources": ["rm -rf build"], "message": "Clean" }, { "id": "x" }] });
        let list = parse_permissions(&root, Some("/p")).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(detail(&list[0]), "Clean\n\nrm -rf build");
        assert!(high_risk("shell") && !high_risk("read"));
        assert_eq!(tool_title("github_create_issue"), "Use github › create › issue");
        assert!(parse_permissions(&json!({}), None).is_none());
        let forms = parse_forms(&json!({ "data": [{ "id": "f1", "sessionID": "s", "fields": [{ "key": "k", "title": "Pick", "options": [{ "value": "a", "label": "A" }, { "value": "" }] }] }] }), None).unwrap();
        assert_eq!(forms[0].fields[0].options.len(), 1);
        assert_eq!(form_detail(&forms[0]), "Pick");
        assert_eq!(escape("a b/c"), "a%20b%2Fc");
    }
}
