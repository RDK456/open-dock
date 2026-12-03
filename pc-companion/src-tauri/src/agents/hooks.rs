//! Permission hooks for Codex (hooks.json PermissionRequest), Cursor (beforeShellExecution / beforeMCPExecution) and
//! Pi / Gentle Shell (an extension file). Each posts to this PC's connection server with the Claude hook's key and
//! waits for the phone; no answer lets the agent ask on the PC as usual. Installing a hook is its switch.
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use serde_json::{json, Value};

use super::sessions::{codex_home, pi_agent_dir};
use super::{home, str_of, AppState};
use crate::claude::{self, Answer};

const CODEX_PATH: &str = "/codex-hook";
const CURSOR_PATH: &str = "/cursor-hook";
const PI_PATH: &str = "/pi-hook";
const CURSOR_EVENTS: &[&str] = &["beforeShellExecution", "beforeMCPExecution"];
const PI_FILE: &str = "open-dock-approvals.ts";
const PI_MARKER: &str = "// open-dock:pi-approvals";
const DENIED: &str = "Denied from the Open Dock phone.";

fn url(path: &str) -> String {
    format!("http://127.0.0.1:{}{path}", crate::PORT)
}

fn timeout(state: &AppState) -> u64 {
    claude::wait_of(state).as_secs().clamp(10, 3600)
}

fn curl(path: &str, key: &str, windows: bool) -> String {
    let program = if windows { "curl.exe" } else { "curl" };
    format!("{program} -s --noproxy 127.0.0.1 --max-time 3600 -X POST {} -H \"Content-Type: application/json\" -H \"Authorization: Bearer {key}\" --data-binary \"@-\"", url(path))
}

/// Cursor runs hook commands through PowerShell on Windows, where curl's quoting differs; this reads the event as
/// UTF-8 and prints the answer, and never fails the hook.
fn cursor_command(key: &str, windows: bool) -> String {
    if !windows {
        return format!("{} || true", curl(CURSOR_PATH, key, false));
    }
    format!(
        "$ProgressPreference = 'SilentlyContinue'; try {{ $b = ''; if ([Console]::IsInputRedirected) {{ $b = (New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding $false))).ReadToEnd() }}; \
         $r = Invoke-WebRequest -UseBasicParsing -Method Post -Uri '{}' -Headers @{{ Authorization = 'Bearer {key}' }} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($b)) -TimeoutSec 3600; [Console]::Out.Write($r.Content) }} catch {{ }}; exit 0",
        url(CURSOR_PATH)
    )
}

fn ours(command: Option<&str>, path: &str) -> bool {
    // The path must end there: /codex-hook-audit is someone else's hook.
    command.is_some_and(|command| command.contains("http://127.0.0.1:") && (command.contains(&format!("{path}'")) || command.contains(&format!("{path} "))))
}

fn read_json(path: &Path) -> Result<Option<(String, Value)>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) if text.trim().is_empty() => Ok(Some((text, json!({})))),
        Ok(text) => serde_json::from_str(&text).map(|value| Some((text, value))).map_err(|_| format!("{} has a JSON error; fix it, then try again", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

/// Written beside it and moved over; the old file is kept as .bak first.
fn save(path: &Path, old: Option<&str>, text: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    if let Some(old) = old.filter(|old| !old.trim().is_empty()) {
        std::fs::write(path.with_extension("json.open-dock.bak"), old).map_err(|error| error.to_string())?;
    }
    let temp = path.with_extension("open-dock-tmp");
    std::fs::write(&temp, text).map_err(|error| error.to_string())?;
    std::fs::rename(&temp, path).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        error.to_string()
    })
}

// ---------------------------------------------------------------- Codex

fn codex_file() -> PathBuf {
    codex_home().join("hooks.json")
}

/// Adds or removes Open Dock's PermissionRequest group in Codex's hooks.json, keeping everything else.
pub(super) fn codex_rewrite(root: &mut Value, install: Option<(&str, u64)>, windows: bool) -> Result<(), String> {
    let object = root.as_object_mut().ok_or("Codex's hooks.json isn't a JSON object")?;
    let hooks = object.entry("hooks").or_insert_with(|| json!({})).as_object_mut().ok_or("\"hooks\" in Codex's hooks.json isn't a JSON object")?;
    let list = hooks.entry("PermissionRequest").or_insert_with(|| json!([])).as_array_mut().ok_or("hooks.PermissionRequest in Codex's hooks.json isn't a list")?;
    list.retain(|group| !group.get("hooks").and_then(Value::as_array).is_some_and(|hooks| hooks.iter().any(|hook| ours(str_of(hook, "command"), CODEX_PATH))));
    if let Some((key, seconds)) = install {
        list.push(json!({ "matcher": "*", "hooks": [{ "type": "command", "command": curl(CODEX_PATH, key, windows), "timeout": seconds + 15 }] }));
    }
    if list.is_empty() {
        hooks.remove("PermissionRequest");
    }
    if hooks.is_empty() {
        object.remove("hooks");
    }
    Ok(())
}

fn codex_installed() -> bool {
    read_json(&codex_file()).ok().flatten().is_some_and(|(_, root)| {
        root.pointer("/hooks/PermissionRequest").and_then(Value::as_array).into_iter().flatten().filter_map(|group| group.get("hooks")?.as_array()).flatten().any(|hook| ours(str_of(hook, "command"), CODEX_PATH))
    })
}

fn codex_set(install: Option<(&str, u64)>) -> Result<(), String> {
    let path = codex_file();
    let read = read_json(&path)?;
    if install.is_none() && read.is_none() {
        return Ok(());
    }
    let (old, mut root) = read.map_or((None, json!({})), |(text, root)| (Some(text), root));
    codex_rewrite(&mut root, install, cfg!(windows))?;
    save(&path, old.as_deref(), &serde_json::to_string_pretty(&root).map_err(|error| error.to_string())?)
}

// ---------------------------------------------------------------- Cursor

fn cursor_file() -> PathBuf {
    home().join(".cursor").join("hooks.json")
}

pub(super) fn cursor_rewrite(root: &mut Value, install: Option<(&str, u64)>, windows: bool) -> Result<(), String> {
    let object = root.as_object_mut().ok_or("Cursor's hooks.json isn't a JSON object")?;
    let hooks = object.entry("hooks").or_insert_with(|| json!({})).as_object_mut().ok_or("\"hooks\" in Cursor's hooks.json isn't a JSON object")?;
    for event in CURSOR_EVENTS {
        let list = hooks.entry(*event).or_insert_with(|| json!([])).as_array_mut().ok_or_else(|| format!("hooks.{event} in Cursor's hooks.json isn't a list"))?;
        list.retain(|hook| !ours(str_of(hook, "command"), CURSOR_PATH));
        if let Some((key, seconds)) = install {
            list.push(json!({ "command": cursor_command(key, windows), "timeout": seconds + 15 }));
        }
        if list.is_empty() {
            hooks.remove(*event);
        }
    }
    if hooks.is_empty() {
        object.remove("hooks");
    } else if !object.contains_key("version") {
        object.insert("version".into(), json!(1));
    }
    Ok(())
}

fn cursor_installed() -> bool {
    read_json(&cursor_file()).ok().flatten().is_some_and(|(_, root)| {
        CURSOR_EVENTS.iter().all(|event| root.pointer(&format!("/hooks/{event}")).and_then(Value::as_array).is_some_and(|list| list.iter().any(|hook| ours(str_of(hook, "command"), CURSOR_PATH))))
    })
}

fn cursor_set(install: Option<(&str, u64)>) -> Result<(), String> {
    let path = cursor_file();
    let read = read_json(&path)?;
    if install.is_none() && read.is_none() {
        return Ok(());
    }
    let (old, mut root) = read.map_or((None, json!({})), |(text, root)| (Some(text), root));
    cursor_rewrite(&mut root, install, cfg!(windows))?;
    save(&path, old.as_deref(), &serde_json::to_string_pretty(&root).map_err(|error| error.to_string())?)
}

/// Cursor's event in Claude Code's permission shape: a shell command as Bash, an MCP call as mcp__server__tool.
pub(super) fn cursor_request(input: &Value) -> Option<Value> {
    let cwd = str_of(input, "cwd").filter(|cwd| !cwd.is_empty()).or_else(|| input.get("workspace_roots")?.as_array()?.first()?.as_str()).unwrap_or_default();
    let (tool, tool_input) = match str_of(input, "hook_event_name")? {
        "beforeShellExecution" => ("Bash".to_owned(), json!({ "command": str_of(input, "command").filter(|command| !command.is_empty())? })),
        "beforeMCPExecution" => {
            let tool_input = match input.get("tool_input") {
                Some(object @ Value::Object(_)) => object.clone(),
                Some(Value::String(text)) => serde_json::from_str::<Value>(text).ok().filter(Value::is_object).unwrap_or_else(|| json!({ "input": text })),
                _ => json!({}),
            };
            (format!("mcp__{}__{}", str_of(input, "mcp_server_name").unwrap_or("mcp"), str_of(input, "tool_name").unwrap_or("tool")), tool_input)
        }
        _ => return None,
    };
    Some(json!({ "cwd": cwd, "session_id": str_of(input, "conversation_id").unwrap_or_default(), "tool_name": tool, "tool_input": tool_input }))
}

// ---------------------------------------------------------------- Pi and Gentle Shell

/// (agent id, label, agent folder): Pi's and Gentle Shell's, or just Gentle Shell's when they are the same folder.
fn pi_targets() -> Vec<(&'static str, &'static str, PathBuf)> {
    let pi = pi_agent_dir();
    let shell = home().join(".gentle-shell").join("agent");
    let same = pi.canonicalize().ok().zip(shell.canonicalize().ok()).is_some_and(|(a, b)| a == b);
    let mut list = vec![("gentle-shell", "Gentle Shell", shell)];
    if !same {
        list.insert(0, ("pi", "Pi", pi));
    }
    list
}

fn pi_file(dir: &Path) -> PathBuf {
    dir.join("extensions").join(PI_FILE)
}

fn pi_installed_at(path: &Path) -> bool {
    std::fs::read_to_string(path).is_ok_and(|text| text.contains(PI_MARKER) && text.contains(PI_PATH))
}

pub(super) fn pi_extension(key: &str, seconds: u64, agent: &str) -> String {
    format!(
        r#"{PI_MARKER}
// Asks the Open Dock phone before bash, write and edit run. Written by Open Dock; turning the hook off deletes it.
const OPEN_DOCK_ENDPOINT = "{endpoint}";
const OPEN_DOCK_KEY = "{key}";
const OPEN_DOCK_AGENT = "{agent}";
const OPEN_DOCK_TIMEOUT_MS = {timeout} * 1000;
const OPEN_DOCK_TOOLS: Record<string, string> = {{ bash: "Bash", write: "Write", edit: "Edit" }};

import http from "node:http";

function askOpenDock(body: string, signal: AbortSignal): Promise<any> {{
  return new Promise((resolve, reject) => {{
    const target = new URL(OPEN_DOCK_ENDPOINT);
    const req = http.request({{
      host: target.hostname,
      port: target.port,
      path: target.pathname,
      method: "POST",
      headers: {{ "content-type": "application/json", "content-length": Buffer.byteLength(body), authorization: "Bearer " + OPEN_DOCK_KEY }},
      agent: new http.Agent(),
      signal,
    }}, (res) => {{
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {{ raw += chunk; }});
      res.on("end", () => {{ try {{ resolve(raw ? JSON.parse(raw) : {{}}); }} catch (e) {{ reject(e); }} }});
      res.on("error", reject);
    }});
    req.on("error", reject);
    req.end(body);
  }});
}}

export default function (pi: any) {{
  pi.on("tool_call", async (event: any, ctx: any) => {{
    const tool = Object.hasOwn(OPEN_DOCK_TOOLS, event.toolName) ? OPEN_DOCK_TOOLS[event.toolName] : undefined;
    if (!tool) return;
    let answer: any;
    try {{
      const signal = AbortSignal.any([AbortSignal.timeout(OPEN_DOCK_TIMEOUT_MS), ctx?.signal].filter(Boolean));
      answer = await askOpenDock(JSON.stringify({{ agent: OPEN_DOCK_AGENT, session_id: "", cwd: process.cwd(), tool_name: tool, tool_input: event.input }}), signal);
    }} catch {{
      return; // no answer: the call goes on as usual
    }}
    if (answer?.block === true) return {{ block: true, reason: answer.reason ?? "{DENIED}" }};
  }});
}}
"#,
        endpoint = url(PI_PATH),
        timeout = seconds + 5,
    )
}

fn pi_set(id: &str, install: Option<(&str, u64)>) -> Result<(), String> {
    let (agent, label, dir) = pi_targets().into_iter().find(|target| target.0 == id).ok_or("Unknown agent")?;
    let path = pi_file(&dir);
    let Some((key, seconds)) = install else {
        if pi_installed_at(&path) {
            std::fs::remove_file(&path).map_err(|error| error.to_string())?;
        }
        return Ok(());
    };
    if !dir.is_dir() {
        return Err(format!("{label} isn't set up on this PC (no {})", dir.display()));
    }
    if path.exists() && !pi_installed_at(&path) {
        return Err(format!("{} isn't Open Dock's extension; move it away to install the hook", path.display()));
    }
    let folder = path.parent().ok_or("No folder")?;
    std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    let temp = folder.join(format!(".{PI_FILE}.tmp"));
    std::fs::write(&temp, pi_extension(key, seconds, agent)).map_err(|error| error.to_string())?;
    std::fs::rename(&temp, &path).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        error.to_string()
    })
}

// ---------------------------------------------------------------- commands

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookStatus {
    pub id: &'static str,
    pub name: &'static str,
    /// The agent's folder exists on this PC.
    pub present: bool,
    pub installed: bool,
    pub path: String,
}

#[tauri::command]
pub fn get_agent_hooks() -> Vec<HookStatus> {
    let mut list = vec![
        HookStatus { id: "codex", name: "Codex", present: codex_home().is_dir(), installed: codex_installed(), path: codex_file().display().to_string() },
        HookStatus { id: "cursor", name: "Cursor", present: home().join(".cursor").is_dir(), installed: cursor_installed(), path: cursor_file().display().to_string() },
    ];
    for (id, name, dir) in pi_targets() {
        let path = pi_file(&dir);
        list.push(HookStatus { id, name, present: dir.is_dir(), installed: pi_installed_at(&path), path: path.display().to_string() });
    }
    list
}

fn set(state: &AppState, id: &str, enabled: bool) -> Result<(), String> {
    let key = if enabled { Some(claude::hook_key(state).ok_or("Couldn't save the hook key")?) } else { None };
    let install = key.as_deref().map(|key| (key, timeout(state)));
    match id {
        "codex" => codex_set(install),
        "cursor" => cursor_set(install),
        "pi" | "gentle-shell" => pi_set(id, install),
        _ => Err("Unknown agent".into()),
    }
}

#[tauri::command]
pub fn set_agent_hook(state: tauri::State<'_, Arc<AppState>>, id: String, enabled: bool) -> Result<(), String> {
    set(&state, &id, enabled)
}

/// Rewrites the hooks that are on, so a new key, port or wait reaches each agent.
pub fn refresh_hooks(state: &AppState) {
    for hook in get_agent_hooks().into_iter().filter(|hook| hook.installed) {
        let _ = set(state, hook.id, true);
    }
}

// ---------------------------------------------------------------- endpoints

fn permission_output(answer: Option<Answer>) -> Response {
    let decision = match answer {
        Some(Answer::Allow) => json!({ "behavior": "allow" }),
        Some(Answer::Deny) => json!({ "behavior": "deny", "message": DENIED }),
        _ => return StatusCode::OK.into_response(),
    };
    axum::Json(json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision } })).into_response()
}

fn parse(state: &AppState, peer: SocketAddr, headers: &HeaderMap, body: &str) -> Result<Value, Response> {
    if !claude::authorized(state, peer, headers) {
        return Err(StatusCode::UNAUTHORIZED.into_response());
    }
    serde_json::from_str::<Value>(body).ok().filter(Value::is_object).ok_or_else(|| StatusCode::BAD_REQUEST.into_response())
}

/// POST /codex-hook: Codex's PermissionRequest hook, already in Claude Code's shape.
pub async fn codex_hook(State(state): State<Arc<AppState>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, body: String) -> Response {
    let input = match parse(&state, peer, &headers, &body) { Ok(input) => input, Err(response) => return response };
    permission_output(claude::ask_agent_permission(&state, "codex", &input).await)
}

/// POST /cursor-hook: Cursor's beforeShellExecution / beforeMCPExecution.
pub async fn cursor_hook(State(state): State<Arc<AppState>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, body: String) -> Response {
    let input = match parse(&state, peer, &headers, &body) { Ok(input) => input, Err(response) => return response };
    let Some(request) = cursor_request(&input) else { return StatusCode::OK.into_response() };
    match claude::ask_agent_permission(&state, "cursor", &request).await {
        Some(Answer::Allow) => axum::Json(json!({ "permission": "allow" })).into_response(),
        Some(Answer::Deny) => axum::Json(json!({ "permission": "deny", "user_message": DENIED, "agent_message": "The user denied this from the Open Dock phone." })).into_response(),
        _ => StatusCode::OK.into_response(),
    }
}

/// POST /pi-hook: Pi's or Gentle Shell's extension before bash, write or edit.
pub async fn pi_hook(State(state): State<Arc<AppState>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, body: String) -> Response {
    let input = match parse(&state, peer, &headers, &body) { Ok(input) => input, Err(response) => return response };
    let agent = if str_of(&input, "agent") == Some("gentle-shell") { "gentle-shell" } else { "pi" };
    match claude::ask_agent_permission(&state, agent, &input).await {
        Some(Answer::Deny) => axum::Json(json!({ "block": true, "reason": DENIED })).into_response(),
        _ => axum::Json(json!({})).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_file_rewrite() {
        let mut root = json!({ "hooks": { "PermissionRequest": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "audit" }] }], "Stop": [] }, "other": 1 });
        codex_rewrite(&mut root, Some(("k", 590)), true).unwrap();
        let list = root.pointer("/hooks/PermissionRequest").unwrap().as_array().unwrap();
        assert_eq!(list.len(), 2);
        let command = list[1].pointer("/hooks/0/command").unwrap().as_str().unwrap();
        assert!(command.starts_with("curl.exe") && command.contains("Bearer k") && command.contains("/codex-hook "));
        assert_eq!(list[1].pointer("/hooks/0/timeout"), Some(&json!(605)));
        codex_rewrite(&mut root, Some(("k2", 590)), true).unwrap();
        assert_eq!(root.pointer("/hooks/PermissionRequest").unwrap().as_array().unwrap().len(), 2);
        codex_rewrite(&mut root, None, true).unwrap();
        assert_eq!(root, json!({ "hooks": { "PermissionRequest": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "audit" }] }], "Stop": [] }, "other": 1 }));
        assert!(codex_rewrite(&mut json!({ "hooks": [] }), None, true).is_err());
    }

    #[test]
    fn cursor_file_rewrite_and_input() {
        let mut root = json!({});
        cursor_rewrite(&mut root, Some(("k", 60)), true).unwrap();
        assert_eq!(root["version"], json!(1));
        let command = root.pointer("/hooks/beforeShellExecution/0/command").unwrap().as_str().unwrap();
        assert!(command.contains("Invoke-WebRequest") && command.contains("/cursor-hook'"));
        cursor_rewrite(&mut root, Some(("k", 60)), false).unwrap();
        assert!(root.pointer("/hooks/beforeMCPExecution/0/command").unwrap().as_str().unwrap().ends_with("|| true"));
        assert_eq!(root.pointer("/hooks/beforeMCPExecution").unwrap().as_array().unwrap().len(), 1);
        cursor_rewrite(&mut root, None, false).unwrap();
        assert!(root.get("hooks").is_none());
        let shell = cursor_request(&json!({ "hook_event_name": "beforeShellExecution", "command": "ls", "conversation_id": "c1", "workspace_roots": ["/w"] })).unwrap();
        assert_eq!(shell, json!({ "cwd": "/w", "session_id": "c1", "tool_name": "Bash", "tool_input": { "command": "ls" } }));
        let mcp = cursor_request(&json!({ "hook_event_name": "beforeMCPExecution", "mcp_server_name": "gh", "tool_name": "issue", "tool_input": "{\"a\":1}" })).unwrap();
        assert_eq!((mcp["tool_name"].as_str(), &mcp["tool_input"]), (Some("mcp__gh__issue"), &json!({ "a": 1 })));
        assert!(cursor_request(&json!({ "hook_event_name": "afterFileEdit" })).is_none());
    }

    #[test]
    fn pi_extension_text() {
        let text = pi_extension("key", 60, "gentle-shell");
        assert!(text.starts_with(PI_MARKER) && text.contains(PI_PATH) && text.contains("OPEN_DOCK_AGENT = \"gentle-shell\"") && text.contains("= 65 * 1000"));
    }
}
