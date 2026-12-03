//! Running sessions of the other agents, read from their own files on this PC (read only): Codex's rollouts, Cursor's
//! agent transcripts, Grok's session folders, Pi's (and Gentle Shell's) session logs and Antigravity's transcripts.
//! Model names, token counts, states and tool names leave this PC; prompts and replies never do. Titles only with
//! Share titles on.
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::Value;

use super::{folder_name, home, label, stamp, str_of, u64_of, AgentSession, Prefs};
use crate::claude::{iso_ms, now_ms};

const WINDOW_MS: u64 = 3 * 3600 * 1000;
const BUSY_MS: u64 = 3 * 60 * 1000;
const DISCOVERY: Duration = Duration::from_secs(30);
/// A Codex rollout line longer than this is skipped unread: the lines read here are small; the long ones are base
/// instructions and tool output.
const MAX_LINE: usize = 4 << 20;
const MAX_TITLE: usize = 80;

/// What each reader remembers between passes, so a file is only read again when it changed (and an appended log only
/// from where it was left).
#[derive(Default)]
pub struct Readers {
    found: HashMap<(&'static str, PathBuf), (Instant, Vec<PathBuf>)>,
    codex: HashMap<PathBuf, (u64, u64, String, CodexDetails)>,
    cursor_roles: HashMap<PathBuf, (u64, u64, Option<String>)>,
    cursor_names: Option<(Instant, HashMap<String, String>)>,
    grok: HashMap<PathBuf, (String, GrokParsed)>,
    pi: HashMap<PathBuf, (u64, u64, bool, PiDetails)>,
    agy: HashMap<PathBuf, (u64, u64, AgyDetails)>,
    system: Option<sysinfo::System>,
}

impl Readers {
    /// Every enabled agent's sessions (OpenCode's come from its service, read elsewhere).
    pub fn read(&mut self, prefs: &Prefs) -> Vec<AgentSession> {
        let mut list = Vec::new();
        if prefs.session("codex") {
            list.extend(self.codex(&codex_home().join("sessions")));
        }
        if prefs.session("cursor") {
            list.extend(self.cursor(&home().join(".cursor").join("projects")));
        }
        if prefs.session("grok") {
            list.extend(self.grok(&grok_home()));
        }
        if prefs.session("pi") {
            list.extend(self.pi(&pi_agent_dir().join("sessions"), "pi", prefs.share_titles));
        }
        if prefs.session("gentle-shell") {
            let root = home().join(".gentle-shell").join("agent").join("sessions");
            if !prefs.session("pi") || root != pi_agent_dir().join("sessions") {
                list.extend(self.pi(&root, "gentle-shell", prefs.share_titles));
            }
        }
        if prefs.session("antigravity") {
            list.extend(self.antigravity(&home(), prefs.share_titles));
        }
        // A switch turned off forgets what its reader kept.
        if !prefs.session("codex") { self.codex.clear(); }
        if !prefs.session("pi") && !prefs.session("gentle-shell") { self.pi.clear(); }
        if !prefs.session("antigravity") { self.agy.clear(); }
        list
    }

    /// The recent files under `root` (rescanned every 30 s), kept per reader.
    fn discover(&mut self, kind: &'static str, root: &Path, keep: impl Fn(&Path) -> bool, depth: usize) -> Vec<PathBuf> {
        let key = (kind, root.to_path_buf());
        if let Some((at, files)) = self.found.get(&key) {
            if at.elapsed() < DISCOVERY {
                return files.clone();
            }
        }
        let cutoff = now_ms().saturating_sub(WINDOW_MS);
        let mut files = Vec::new();
        walk(root, depth, &|path| keep(path) && stamp(path).is_some_and(|(at, _, _)| at > cutoff), &mut files);
        self.found.insert(key, (Instant::now(), files.clone()));
        files
    }

    // ------------------------------------------------------------ Codex
    pub(super) fn codex(&mut self, root: &Path) -> Vec<AgentSession> {
        let files = self.discover("codex", root, |path| file_name(path).starts_with("rollout-") && file_name(path).ends_with(".jsonl"), 6);
        let now = now_ms();
        let mut out = Vec::new();
        let live: HashSet<&PathBuf> = files.iter().collect();
        self.codex.retain(|path, _| live.contains(path));
        for path in &files {
            let Some((modified, len, created)) = stamp(path).filter(|(at, _, _)| *at > now.saturating_sub(WINDOW_MS)) else { continue };
            let cached = self.codex.remove(path);
            let (details, cwd) = match cached {
                Some((at, size, cwd, details)) if at == modified && size == len => (details, cwd),
                // Appended: read on from where the last pass stopped.
                Some((_, size, cwd, details)) if len > size && !cwd.is_empty() => (codex_details(path, details), cwd),
                _ => (codex_details(path, CodexDetails::default()), codex_cwd(path)),
            };
            let name = file_name(path);
            let stem = name.trim_end_matches(".jsonl");
            let id: String = stem.chars().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect();
            let project = folder_name(&cwd);
            let status = if details.lifecycle.as_deref() == Some("task_started") && now.saturating_sub(modified) < BUSY_MS { "busy" } else { "idle" };
            out.push(AgentSession {
                id: format!("codex:{name}"),
                tool: "codex",
                name: format!("{}-{}", project.to_lowercase(), id.chars().take(4).collect::<String>()),
                project,
                status,
                since: details.last_activity.unwrap_or(modified),
                started_at: created,
                model: details.model.clone(),
                effort: details.effort.clone(),
                total_tokens: details.total,
                input_tokens: details.input,
                output_tokens: details.output,
                cached_input_tokens: details.cached,
                reasoning_tokens: details.reasoning,
                last_input_tokens: details.last_input,
                context_window: details.context,
                turn_started_at: details.turn_started,
                outcome: match details.lifecycle.as_deref() { Some("task_complete") => Some("completed"), Some("turn_aborted") => Some("aborted"), _ => None },
                last_tool: details.last_tool.clone(),
                title: None,
            });
            self.codex.insert(path.clone(), (modified, len, cwd, details));
        }
        out
    }

    // ------------------------------------------------------------ Cursor
    pub(super) fn cursor(&mut self, root: &Path) -> Vec<AgentSession> {
        let files = self.discover("cursor", root, |path| {
            let text = path.to_string_lossy().replace('\\', "/");
            text.ends_with(".jsonl")
                && path.parent().and_then(Path::parent).and_then(Path::file_name).is_some_and(|name| name.eq_ignore_ascii_case("agent-transcripts"))
                && !text.to_lowercase().contains("/.agent-data-cleanup-")
        }, 5);
        let names = self.cursor_names();
        let now = now_ms();
        let live: HashSet<&PathBuf> = files.iter().collect();
        self.cursor_roles.retain(|path, _| live.contains(path));
        let mut out = Vec::new();
        for path in &files {
            let Some((modified, len, created)) = stamp(path).filter(|(at, _, _)| *at > now.saturating_sub(WINDOW_MS)) else { continue };
            let Some(id) = path.parent().and_then(Path::file_name).and_then(|name| name.to_str()).filter(|id| !id.trim().is_empty()) else { continue };
            let slug = path.parent().and_then(Path::parent).and_then(Path::parent).and_then(Path::file_name).and_then(|name| name.to_str()).unwrap_or_default();
            let project = names.get(&slug.to_lowercase()).filter(|name| !name.is_empty()).cloned().unwrap_or_else(|| cursor_fallback(slug));
            let role = match self.cursor_roles.get(path) {
                Some((at, size, role)) if *at == modified && *size == len => role.clone(),
                _ => {
                    let role = cursor_last_role(path);
                    self.cursor_roles.insert(path.clone(), (modified, len, role.clone()));
                    role
                }
            };
            // A recent assistant message means the turn finished; a recent user message means a reply is coming.
            let status = if now.saturating_sub(modified) < BUSY_MS && role.as_deref() != Some("assistant") { "busy" } else { "idle" };
            out.push(AgentSession {
                id: format!("cursor:{id}"),
                tool: "cursor",
                name: format!("{}-{}", project.to_lowercase(), id.chars().take(4).collect::<String>()),
                project,
                status,
                since: modified,
                started_at: created,
                ..AgentSession::default()
            });
        }
        out
    }

    /// Cursor project folder slugs to workspace folder names, from Cursor's workspaceStorage (re-read every minute).
    fn cursor_names(&mut self) -> HashMap<String, String> {
        if let Some((at, map)) = &self.cursor_names {
            if at.elapsed() < Duration::from_secs(60) {
                return map.clone();
            }
        }
        let mut roots = Vec::new();
        if let Some(appdata) = std::env::var_os("APPDATA") {
            roots.push(PathBuf::from(appdata).join("Cursor").join("User").join("workspaceStorage"));
        }
        roots.push(home().join("Library").join("Application Support").join("Cursor").join("User").join("workspaceStorage"));
        roots.push(home().join(".config").join("Cursor").join("User").join("workspaceStorage"));
        let mut map = HashMap::new();
        for root in roots {
            for dir in std::fs::read_dir(root).into_iter().flatten().flatten() {
                let Ok(text) = std::fs::read_to_string(dir.path().join("workspace.json")) else { continue };
                let Some(folder) = serde_json::from_str::<Value>(&text).ok().and_then(|json| str_of(&json, "folder").map(str::to_owned)) else { continue };
                let local = cursor_local_path(&folder);
                let slug = cursor_slug(&local);
                if !slug.is_empty() {
                    map.insert(slug.to_lowercase(), folder_name(&local));
                }
            }
        }
        self.cursor_names = Some((Instant::now(), map.clone()));
        map
    }

    // ------------------------------------------------------------ Grok
    pub(super) fn grok(&mut self, home: &Path) -> Vec<AgentSession> {
        let root = home.join("sessions");
        let key = ("grok", root.clone());
        let cutoff = now_ms().saturating_sub(WINDOW_MS);
        let dirs = match self.found.get(&key) {
            Some((at, dirs)) if at.elapsed() < DISCOVERY => dirs.clone(),
            _ => {
                let mut dirs = Vec::new();
                for project in std::fs::read_dir(&root).into_iter().flatten().flatten() {
                    for session in std::fs::read_dir(project.path()).into_iter().flatten().flatten() {
                        if grok_newest(&session.path()).is_some_and(|at| at > cutoff) {
                            dirs.push(session.path());
                        }
                    }
                }
                self.found.insert(key, (Instant::now(), dirs.clone()));
                dirs
            }
        };
        let live = grok_active(&home.join("active_sessions.json"));
        let mut recent: Vec<(PathBuf, String, u64)> = dirs.into_iter().filter_map(|dir| {
            let id = file_name(&dir);
            let newest = grok_newest(&dir).filter(|at| *at > cutoff)?;
            grok_id(&id).then_some((dir, id, newest))
        }).collect();
        recent.sort_by(|a, b| b.2.cmp(&a.2));
        recent.truncate(50);
        self.grok.retain(|dir, _| recent.iter().any(|(shown, _, _)| shown == dir));
        let mut out = Vec::new();
        for (dir, id, newest) in recent {
            let stamp_now = ["summary.json", "usage.json", "signals.json"].iter().map(|name| stamp(&dir.join(name)).map(|(at, len, _)| format!("{at}:{len}")).unwrap_or_else(|| "-".into())).collect::<Vec<_>>().join("|");
            let parsed = match self.grok.get(&dir) {
                Some((seen, parsed)) if *seen == stamp_now => parsed.clone(),
                _ => {
                    let parsed = grok_parse(&dir);
                    self.grok.insert(dir.clone(), (stamp_now, parsed.clone()));
                    parsed
                }
            };
            let pid = live.get(&id).filter(|(pid, start)| *pid > 0 && self.same_process(*pid, *start)).map(|(pid, _)| *pid);
            let tail = grok_tail(&read_tail(&dir.join("events.jsonl"), 256 << 10).unwrap_or_default());
            out.push(grok_session(parsed, tail, &id, pid.is_some(), newest, now_ms()));
        }
        out
    }

    /// Whether a process with this id still runs and started when the session file says (in microseconds).
    fn same_process(&mut self, pid: u32, start_micros: u64) -> bool {
        let system = self.system.get_or_insert_with(sysinfo::System::new);
        let id = sysinfo::Pid::from_u32(pid);
        system.refresh_processes_specifics(sysinfo::ProcessesToUpdate::Some(&[id]), true, sysinfo::ProcessRefreshKind::nothing());
        let Some(process) = system.process(id) else { return false };
        if start_micros < 1_000_000_000_000_000 {
            return true;
        }
        (process.start_time() as i64 - (start_micros / 1_000_000) as i64).abs() <= 2
    }

    // ------------------------------------------------------------ Pi and Gentle Shell
    pub(super) fn pi(&mut self, root: &Path, tool: &'static str, titles: bool) -> Vec<AgentSession> {
        let files = self.discover(tool, root, |path| path.extension().is_some_and(|ext| ext == "jsonl"), 4);
        let windows = pi_context_windows(&root.parent().unwrap_or(root).join("models-store.json"));
        let now = now_ms();
        let mut out = Vec::new();
        for path in &files {
            let Some((modified, len, created)) = stamp(path).filter(|(at, _, _)| *at > now.saturating_sub(WINDOW_MS)) else { continue };
            let cached = self.pi.remove(path);
            let details = match cached {
                Some((at, size, with_titles, details)) if at == modified && size == len && with_titles == titles => Some(details),
                Some((_, size, with_titles, details)) if len > size && with_titles == titles => pi_details(path, Some(details), titles),
                _ => pi_details(path, None, titles),
            };
            let Some(details) = details else { continue };
            self.pi.insert(path.clone(), (modified, len, titles, details.clone()));
            if let Some(session) = pi_session(&details, path, tool, modified, created, &windows, titles, now) {
                out.push(session);
            }
        }
        out
    }

    // ------------------------------------------------------------ Antigravity
    pub(super) fn antigravity(&mut self, home: &Path, titles: bool) -> Vec<AgentSession> {
        let app = home.join(".gemini").join("antigravity");
        let cli = home.join(".gemini").join("antigravity-cli");
        let now = now_ms();
        let mut candidates = Vec::new();
        for (root, is_cli) in [(&app, false), (&cli, true)] {
            for conv in std::fs::read_dir(root.join("brain")).into_iter().flatten().flatten() {
                let id = file_name(&conv.path());
                if id.trim().is_empty() || id.starts_with('.') {
                    continue;
                }
                let transcript = conv.path().join(".system_generated").join("logs").join("transcript.jsonl");
                if let Some((at, _, _)) = stamp(&transcript).filter(|(at, _, _)| *at > now.saturating_sub(WINDOW_MS)) {
                    candidates.push((at, transcript, root.clone(), id, is_cli));
                }
            }
        }
        candidates.sort_by(|a, b| b.0.cmp(&a.0));
        let projects = agy_cli_projects(&cli.join("history.jsonl"));
        let live: HashSet<&PathBuf> = candidates.iter().map(|candidate| &candidate.1).collect();
        self.agy.retain(|path, _| live.contains(path));
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for (_, transcript, root, id, is_cli) in &candidates {
            let Some((modified, len, created)) = stamp(transcript) else { continue };
            let chunk0 = transcript.parent().unwrap_or(transcript).join("chunks").join("transcript").join("00000000.jsonl");
            let prior = chunk0.exists() && first_line(transcript) != first_line(&chunk0);
            let Some(header) = agy_header(if prior { &chunk0 } else { transcript }) else { continue };
            if !header.0 {
                continue;
            }
            let (archived, title) = std::fs::read(root.join("annotations").join(format!("{id}.pbtxt"))).map(|bytes| pbtxt_annotation(&String::from_utf8_lossy(&bytes[..bytes.len().min(64 << 10)]), titles)).unwrap_or((false, None));
            if archived {
                continue;
            }
            let details = match self.agy.remove(transcript) {
                Some((at, size, details)) if at == modified && size == len && details.prior == prior => details,
                Some((_, size, details)) if len > size && details.prior == prior => agy_details(transcript, Some(details), prior),
                _ => agy_details(transcript, None, prior),
            };
            self.agy.insert(transcript.clone(), (modified, len, details.clone()));
            let project = if *is_cli { projects.get(id).cloned().unwrap_or_else(|| "Antigravity".into()) } else { "Antigravity".into() };
            let started = header.1.unwrap_or(created);
            let busy = details.in_flight && now.saturating_sub(modified) < BUSY_MS;
            let tokens = details.tokens_complete && (details.input.is_some() || details.output.is_some() || details.cached.is_some());
            let (input, output, cached) = (details.input.unwrap_or_default(), details.output.unwrap_or_default(), details.cached.unwrap_or_default());
            if !seen.insert(id.clone()) {
                continue;
            }
            out.push(AgentSession {
                id: format!("antigravity:{id}"),
                tool: "antigravity",
                name: format!("{}-{}", project.to_lowercase(), id.chars().take(4).collect::<String>()),
                title: title.filter(|title| titles && *title != project),
                project,
                status: if busy { "busy" } else { "idle" },
                since: started.max(details.last_activity.unwrap_or(modified)),
                started_at: started,
                model: details.model.clone(),
                total_tokens: tokens.then_some(input + output + cached),
                input_tokens: tokens.then_some(input),
                output_tokens: tokens.then_some(output),
                cached_input_tokens: tokens.then_some(cached),
                turn_started_at: if busy { details.turn_started } else { None },
                outcome: if busy { None } else { details.outcome },
                last_tool: details.last_tool.clone(),
                ..AgentSession::default()
            });
        }
        out.sort_by(|a, b| b.since.cmp(&a.since));
        out.truncate(50);
        out
    }
}

pub(super) fn codex_home() -> PathBuf {
    std::env::var_os("CODEX_HOME").filter(|dir| !dir.is_empty()).map(PathBuf::from).unwrap_or_else(|| home().join(".codex"))
}

pub(super) fn grok_home() -> PathBuf {
    std::env::var_os("GROK_HOME").filter(|dir| !dir.to_string_lossy().trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| home().join(".grok"))
}

/// PI_CODING_AGENT_DIR (with ~ for the home folder), or ~/.pi/agent.
pub(super) fn pi_agent_dir() -> PathBuf {
    match std::env::var("PI_CODING_AGENT_DIR") {
        Ok(dir) if !dir.trim().is_empty() => match dir.strip_prefix('~') {
            Some(rest) if rest.trim_start_matches(['/', '\\']).is_empty() => home(),
            Some(rest) => home().join(rest.trim_start_matches(['/', '\\'])),
            None => PathBuf::from(dir),
        },
        _ => home().join(".pi").join("agent"),
    }
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

fn walk(dir: &Path, depth: usize, keep: &dyn Fn(&Path) -> bool, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        match entry.file_type() {
            Ok(kind) if kind.is_dir() && depth > 0 => walk(&path, depth - 1, keep, out),
            Ok(kind) if kind.is_file() && keep(&path) => out.push(path),
            _ => {}
        }
    }
}

/// The last `max` bytes of a file, from its first whole line when the read starts mid-file.
pub(super) fn read_tail(path: &Path, max: u64) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(max);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(max).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Some(if start > 0 { text.split_once('\n').map(|(_, rest)| rest.to_owned()).unwrap_or_default() } else { text.trim_start_matches('\u{feff}').to_owned() })
}

/// The first line of a file (up to 4 MB), or None while it is still being written.
fn first_line(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut line = Vec::new();
    BufReader::new(file.take(4 << 20)).read_until(b'\n', &mut line).ok()?;
    (line.last() == Some(&b'\n')).then(|| String::from_utf8_lossy(&line).trim().trim_start_matches('\u{feff}').to_owned())
}

/// Calls `each` for every whole line from `offset`; returns the offset after the last whole line.
fn each_line(path: &Path, offset: u64, mut each: impl FnMut(&str)) -> u64 {
    let Ok(mut file) = File::open(path) else { return offset };
    if file.seek(SeekFrom::Start(offset)).is_err() {
        return offset;
    }
    let mut reader = BufReader::new(file);
    let mut line = Vec::new();
    let mut at = offset;
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            Ok(read) if line.last() == Some(&b'\n') => {
                at += read as u64;
                if line.len() <= MAX_LINE {
                    each(String::from_utf8_lossy(&line).trim().trim_start_matches('\u{feff}'));
                }
            }
            // A line still being written: read again next time.
            Ok(_) => break,
        }
    }
    at
}

// ---------------------------------------------------------------- Codex

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct CodexDetails {
    model: Option<String>,
    effort: Option<String>,
    total: Option<u64>,
    input: Option<u64>,
    output: Option<u64>,
    cached: Option<u64>,
    reasoning: Option<u64>,
    last_input: Option<u64>,
    context: Option<u64>,
    last_activity: Option<u64>,
    turn_started: Option<u64>,
    lifecycle: Option<String>,
    last_tool: Option<String>,
    offset: u64,
}

/// The project folder from a rollout's first record; "" while that record is still being written.
fn codex_cwd(path: &Path) -> String {
    first_line(path).and_then(|line| serde_json::from_str::<Value>(&line).ok()).and_then(|root| root.get("payload").and_then(|payload| str_of(payload, "cwd")).map(str::to_owned)).unwrap_or_default()
}

fn codex_details(path: &Path, mut details: CodexDetails) -> CodexDetails {
    details.offset = each_line(path, details.offset, |line| codex_line(&mut details, line));
    details
}

pub(super) fn codex_line(details: &mut CodexDetails, line: &str) {
    if !["\"event_msg\"", "\"turn_context\"", "\"custom_tool_call\"", "\"function_call\""].iter().any(|marker| line.contains(marker)) {
        return;
    }
    let Ok(root) = serde_json::from_str::<Value>(line) else { return };
    let Some(payload) = root.get("payload") else { return };
    let event = str_of(payload, "type");
    let at = str_of(&root, "timestamp").and_then(iso_ms);
    match str_of(&root, "type") {
        Some("event_msg") => {
            if event != Some("token_count") {
                details.last_activity = at;
            }
            if let Some(info) = payload.get("info").filter(|info| event == Some("token_count") && info.is_object()) {
                let total = info.get("total_token_usage").unwrap_or(&Value::Null);
                let last = info.get("last_token_usage").unwrap_or(&Value::Null);
                details.total = u64_of(total, "total_tokens").or(details.total);
                details.input = u64_of(total, "input_tokens").or(details.input);
                details.output = u64_of(total, "output_tokens").or(details.output);
                details.cached = u64_of(total, "cached_input_tokens").or(details.cached);
                details.reasoning = u64_of(total, "reasoning_output_tokens").or(details.reasoning);
                details.last_input = u64_of(last, "input_tokens").or(details.last_input);
                details.context = u64_of(info, "model_context_window").or(details.context);
            }
            if let Some(kind @ ("task_started" | "task_complete" | "turn_aborted")) = event {
                details.lifecycle = Some(kind.to_owned());
                if kind == "task_started" {
                    details.turn_started = at;
                }
            }
        }
        Some("turn_context") => {
            details.model = str_of(payload, "model").map(str::to_owned).or(details.model.take());
            details.effort = str_of(payload, "effort").map(str::to_owned).or(details.effort.take());
        }
        Some("response_item") if matches!(event, Some("function_call" | "custom_tool_call")) => {
            details.last_tool = str_of(payload, "name").map(str::to_owned).or(details.last_tool.take());
        }
        _ => {}
    }
}

// ---------------------------------------------------------------- Cursor

/// The local path of a workspace folder URI: file:///c%3A/x → c:/x; vscode-remote://wsl%2Bdistro/home/x → /home/x.
fn cursor_local_path(folder: &str) -> String {
    let decode = |text: &str| -> String {
        let bytes = text.as_bytes();
        let mut out = Vec::with_capacity(bytes.len());
        let mut index = 0;
        while index < bytes.len() {
            if bytes[index] == b'%' && index + 2 < bytes.len() {
                if let Ok(value) = u8::from_str_radix(&text[index + 1..index + 3], 16) {
                    out.push(value);
                    index += 3;
                    continue;
                }
            }
            out.push(bytes[index]);
            index += 1;
        }
        String::from_utf8_lossy(&out).into_owned()
    };
    if let Some(rest) = folder.strip_prefix("vscode-remote://") {
        return rest.find('/').map(|at| decode(&rest[at..])).unwrap_or_default();
    }
    let Some(rest) = folder.strip_prefix("file://") else { return folder.to_owned() };
    let path = decode(rest);
    // "/c:/Users" is a Windows drive path.
    match path.as_bytes() {
        [b'/', drive, b':', ..] if drive.is_ascii_alphabetic() => path[1..].to_owned(),
        _ => path,
    }
}

/// Cursor's projects folder name for a workspace path: "C:/Users/x" → "C-Users-x".
pub(super) fn cursor_slug(path: &str) -> String {
    path.replace('\\', "/").trim_end_matches('/').trim_start_matches('/').replace('/', "-").replace(':', "")
}

pub(super) fn cursor_fallback(slug: &str) -> String {
    if slug.trim().is_empty() || slug.bytes().all(|byte| byte.is_ascii_digit()) {
        return "Cursor".into();
    }
    slug.split('-').filter(|part| !part.is_empty()).last().unwrap_or("Cursor").to_owned()
}

/// The role of a transcript's last record (its text is parsed here and never kept).
pub(super) fn cursor_last_role(path: &Path) -> Option<String> {
    let mut take = 8192u64;
    loop {
        let text = read_tail(path, take)?;
        let len = std::fs::metadata(path).ok()?.len();
        let role = text.lines().filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok()).filter_map(|record| str_of(&record, "role").map(str::to_owned)).last();
        if role.is_some() || take >= len || take >= 1 << 20 {
            return role;
        }
        take = (take * 2).min(1 << 20);
    }
}

// ---------------------------------------------------------------- Grok

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct GrokParsed {
    project: String,
    since: u64,
    started_at: u64,
    model: Option<String>,
    effort: Option<String>,
    total: Option<u64>,
    input: Option<u64>,
    output: Option<u64>,
    cached: Option<u64>,
    reasoning: Option<u64>,
    last_input: Option<u64>,
    context: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct GrokTail {
    open: bool,
    waiting: bool,
    outcome: Option<String>,
    last_tool: Option<String>,
    turn_started: Option<u64>,
}

fn grok_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
}

/// A short ASCII label (model id, effort), or None for anything that isn't one.
fn grok_label(value: Option<&str>, max: usize) -> Option<String> {
    value.filter(|value| !value.is_empty() && value.len() <= max && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.:".contains(&byte))).map(str::to_owned)
}

fn grok_newest(dir: &Path) -> Option<u64> {
    ["signals.json", "usage.json", "summary.json", "events.jsonl"].iter().filter_map(|name| stamp(&dir.join(name)).map(|(at, _, _)| at)).max()
}

fn read_json(path: &Path) -> Value {
    std::fs::metadata(path).ok().filter(|meta| meta.len() <= 4 << 20).and_then(|_| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null)
}

fn grok_active(path: &Path) -> HashMap<String, (u32, u64)> {
    let mut map = HashMap::new();
    for row in read_json(path).as_array().into_iter().flatten() {
        let Some(id) = str_of(row, "session_id").filter(|id| grok_id(id)) else { continue };
        let pid = u64_of(row, "pid").and_then(|pid| u32::try_from(pid).ok()).unwrap_or(0);
        map.insert(id.to_owned(), (pid, u64_of(row, "pid_start").unwrap_or(0)));
    }
    map
}

fn grok_parse(dir: &Path) -> GrokParsed {
    let summary = read_json(&dir.join("summary.json"));
    let usage = read_json(&dir.join("usage.json"));
    let signals = read_json(&dir.join("signals.json"));
    let session = usage.get("session").filter(|session| session.is_object()).unwrap_or(&Value::Null);
    let mut cwd = summary.get("info").and_then(|info| str_of(info, "cwd")).unwrap_or_default().to_owned();
    if cwd.is_empty() {
        cwd = dir.parent().map(file_name).map(|name| cursor_local_path(&format!("file://{name}"))).unwrap_or_default();
    }
    let last_turn = usage.get("turns").and_then(Value::as_array).and_then(|turns| turns.last()).unwrap_or(&Value::Null);
    let mut project = folder_name(&cwd).chars().filter(|ch| !ch.is_control()).take(100).collect::<String>();
    if project.is_empty() || project == "." || project == ".." {
        project = "grok".into();
    }
    GrokParsed {
        project,
        since: str_of(&summary, "last_active_at").and_then(iso_ms).or(str_of(&usage, "updatedAt").and_then(iso_ms)).unwrap_or(0),
        started_at: str_of(&summary, "created_at").and_then(iso_ms).unwrap_or(0),
        model: grok_label(str_of(session, "primaryModelId").or(str_of(&summary, "current_model_id")).or(str_of(&signals, "primaryModelId")), 64),
        effort: grok_label(str_of(&summary, "reasoning_effort"), 16),
        total: u64_of(session, "totalTokens"),
        input: u64_of(session, "inputTokens"),
        output: u64_of(session, "outputTokens"),
        cached: u64_of(session, "cachedReadTokens"),
        reasoning: u64_of(session, "reasoningTokens"),
        last_input: u64_of(last_turn, "inputTokens"),
        context: u64_of(&signals, "contextWindowTokens"),
    }
}

/// The turn state from the end of events.jsonl: open, waiting on a permission prompt, its outcome, last tool.
pub(super) fn grok_tail(text: &str) -> GrokTail {
    // Only whole lines: the text after the last newline may still be being written.
    let whole = text.rfind('\n').map(|end| &text[..end]).unwrap_or("");
    let (mut seq, mut start, mut end, mut phase_at) = (0, None, None, None);
    let mut tail = GrokTail::default();
    let mut phase = None;
    for line in whole.lines() {
        if !["\"turn_started\"", "\"turn_ended\"", "\"phase_changed\"", "\"tool_started\"", "\"tool_completed\""].iter().any(|marker| line.contains(marker)) {
            continue;
        }
        let Ok(root) = serde_json::from_str::<Value>(line) else { continue };
        let kind = str_of(&root, "type").unwrap_or_default();
        if !matches!(kind, "turn_started" | "turn_ended" | "phase_changed" | "tool_started" | "tool_completed") {
            continue;
        }
        seq += 1;
        let at = str_of(&root, "ts").and_then(iso_ms);
        match kind {
            "turn_started" => {
                start = Some(seq);
                tail.turn_started = at.or(tail.turn_started);
            }
            "turn_ended" => {
                end = Some(seq);
                tail.outcome = str_of(&root, "outcome").map(str::to_owned);
            }
            "phase_changed" => {
                phase_at = Some(seq);
                phase = str_of(&root, "phase").map(str::to_owned);
            }
            _ => tail.last_tool = str_of(&root, "tool_name").map(str::to_owned).or(tail.last_tool.take()),
        }
    }
    let after_end = |at: Option<i32>| at.is_some_and(|at| end.is_none_or(|end| at > end));
    tail.open = after_end(start) || after_end(phase_at) || (seq > 0 && end.is_none() && start.is_none());
    tail.waiting = tail.open && phase.as_deref() == Some("permission_prompt") && phase_at == Some(seq);
    tail
}

pub(super) fn grok_session(parsed: GrokParsed, tail: GrokTail, id: &str, running: bool, newest: u64, now: u64) -> AgentSession {
    let waiting = tail.open && tail.waiting && running;
    let status = if waiting { "waiting" } else if tail.open && now.saturating_sub(newest) < BUSY_MS { "busy" } else { "idle" };
    AgentSession {
        id: format!("grok:{id}"),
        tool: "grok",
        name: format!("{}-{}", parsed.project.to_lowercase(), &id[..4]),
        project: parsed.project,
        status,
        since: if parsed.since > 0 { parsed.since } else { newest },
        started_at: parsed.started_at,
        model: parsed.model,
        effort: parsed.effort,
        total_tokens: parsed.total,
        input_tokens: parsed.input,
        output_tokens: parsed.output,
        cached_input_tokens: parsed.cached,
        reasoning_tokens: parsed.reasoning,
        last_input_tokens: parsed.last_input,
        context_window: parsed.context,
        turn_started_at: if tail.open { tail.turn_started } else { None },
        outcome: if tail.open { None } else {
            match tail.outcome.as_deref() {
                Some("completed") => Some("completed"),
                Some("cancelled" | "canceled" | "aborted") => Some("aborted"),
                Some("failed" | "error") => Some("failed"),
                _ => None,
            }
        },
        last_tool: grok_label(tail.last_tool.as_deref(), 64),
        title: None,
    }
}

// ---------------------------------------------------------------- Pi

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct PiDetails {
    id: Option<String>,
    cwd: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    has_usage: bool,
    tokens_complete: bool,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    reasoning: u64,
    last_input: u64,
    turn_open: bool,
    turn_closed: bool,
    outcome: Option<&'static str>,
    turn_started: Option<u64>,
    last_activity: Option<u64>,
    last_tool: Option<String>,
    title: Option<String>,
    offset: u64,
}

const PI_MAX_READ: u64 = 2 << 20;

fn pi_details(path: &Path, previous: Option<PiDetails>, titles: bool) -> Option<PiDetails> {
    let len = std::fs::metadata(path).ok()?.len();
    let fresh = previous.is_none();
    let mut details = previous.unwrap_or(PiDetails { tokens_complete: true, ..PiDetails::default() });
    if !titles {
        details.title = None;
    }
    let mut start = details.offset.min(len);
    // shortcut: a jump past 2 MB of new text starts at a whole line and counts no tokens; PhoneBox also recovers the
    // state of the record the jump cut. Upgrade if busy/idle reads wrong after a huge tool result.
    if len - start > PI_MAX_READ {
        start = len - PI_MAX_READ;
        details.tokens_complete = false;
        if fresh {
            if let Some(header) = first_line(path).and_then(|line| serde_json::from_str::<Value>(&line).ok()) {
                details.id = str_of(&header, "id").map(str::to_owned);
                details.cwd = str_of(&header, "cwd").map(str::to_owned);
            }
        }
        let mut file = File::open(path).ok()?;
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut skip = Vec::new();
        BufReader::new(file).read_until(b'\n', &mut skip).ok()?;
        start += skip.len() as u64;
    }
    let end = each_line(path, start, |line| pi_line(&mut details, line, titles));
    if end == start && fresh && details.cwd.is_none() {
        return None;
    }
    details.offset = end;
    Some(details)
}

fn pi_closed(stop: Option<&str>) -> Option<&'static str> {
    match stop? {
        "stop" => Some("completed"),
        "aborted" => Some("aborted"),
        "length" | "error" => Some("failed"),
        _ => None,
    }
}

pub(super) fn pi_line(details: &mut PiDetails, line: &str, titles: bool) {
    if line.is_empty() {
        return;
    }
    let Ok(root) = serde_json::from_str::<Value>(line) else { return };
    let message = root.get("message").filter(|message| message.is_object()).unwrap_or(&Value::Null);
    let kind = str_of(&root, "type");
    // A failed turn that Pi retries (it edits or compacts the context) is open again.
    if details.turn_closed && details.outcome == Some("failed") && matches!(kind, Some("context_edit" | "compaction")) {
        details.turn_open = true;
        details.turn_closed = false;
        details.outcome = None;
        return;
    }
    let meta = |name: &str| label(str_of(&root, name), 80);
    match kind {
        Some("session") => {
            details.id = str_of(&root, "id").map(str::to_owned).or(details.id.take());
            details.cwd = str_of(&root, "cwd").map(str::to_owned).or(details.cwd.take());
        }
        Some("model_change") => {
            details.provider = meta("provider").or(details.provider.take());
            details.model = meta("modelId").or(details.model.take());
        }
        Some("thinking_level_change") => details.effort = meta("thinkingLevel").or(details.effort.take()),
        Some("session_info") if titles => details.title = str_of(&root, "name").map(str::to_owned).or(details.title.take()),
        Some("message") => {
            let at = root.get("timestamp").or(message.get("timestamp")).and_then(|value| value.as_str().and_then(iso_ms).or(value.as_u64()));
            match str_of(message, "role") {
                Some("assistant") => {
                    let field = |name: &str| label(str_of(message, name), 80);
                    details.model = field("model").or(details.model.take());
                    details.provider = field("provider").or(details.provider.take());
                    details.effort = field("thinkingLevel").or(details.effort.take());
                    if let Some(usage) = message.get("usage").filter(|usage| usage.is_object()) {
                        let count = |name: &str| u64_of(usage, name).unwrap_or(0);
                        details.has_usage = true;
                        details.input += count("input");
                        details.output += count("output");
                        details.cache_read += count("cacheRead");
                        details.cache_write += count("cacheWrite");
                        details.reasoning += count("reasoning");
                        let request = count("input") + count("cacheRead") + count("cacheWrite");
                        if request > 0 {
                            details.last_input = request;
                        }
                    }
                    match pi_closed(str_of(message, "stopReason")) {
                        Some(outcome) => {
                            details.turn_open = false;
                            details.turn_closed = true;
                            details.outcome = Some(outcome);
                        }
                        // "toolUse" (or nothing yet): the turn goes on.
                        None => {
                            details.turn_open = true;
                            details.outcome = None;
                        }
                    }
                    for block in message.get("content").and_then(Value::as_array).into_iter().flatten() {
                        if str_of(block, "type") == Some("toolCall") {
                            details.last_tool = label(str_of(block, "name"), 80).or(details.last_tool.take());
                        }
                    }
                }
                Some(role @ ("user" | "toolResult")) => {
                    details.turn_open = true;
                    details.turn_closed = false;
                    details.outcome = None;
                    if role == "user" {
                        details.turn_started = at.or(details.turn_started);
                    }
                }
                _ => {}
            }
            details.last_activity = at.or(details.last_activity);
        }
        _ => {}
    }
}

/// Context windows per provider and model, from Pi's models-store.json.
fn pi_context_windows(path: &Path) -> HashMap<(String, String), u64> {
    let mut map = HashMap::new();
    if let Some(providers) = read_json(path).as_object() {
        for (provider, value) in providers {
            for model in value.get("models").and_then(Value::as_array).into_iter().flatten() {
                if let (Some(id), Some(window)) = (str_of(model, "id"), u64_of(model, "contextWindow").filter(|window| *window > 0)) {
                    map.insert((provider.to_lowercase(), id.to_lowercase()), window);
                }
            }
        }
    }
    map
}

#[allow(clippy::too_many_arguments)]
fn pi_session(details: &PiDetails, path: &Path, tool: &'static str, modified: u64, created: u64, windows: &HashMap<(String, String), u64>, titles: bool, now: u64) -> Option<AgentSession> {
    let cwd = details.cwd.as_deref().filter(|cwd| !cwd.is_empty())?;
    let project = label(Some(&folder_name(cwd)), 100).unwrap_or_else(|| tool.to_owned());
    let stem = path.file_stem().map(|stem| stem.to_string_lossy().into_owned());
    let id = label(details.id.as_deref(), 80).or_else(|| label(stem.as_deref(), 80)).unwrap_or_else(|| tool.to_owned());
    let short: String = id.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    let last = details.last_activity.unwrap_or(modified);
    let open = details.turn_open && now.saturating_sub(last) <= 30 * 60 * 1000;
    let usage = details.has_usage && details.tokens_complete;
    let input = usage && (details.input > 0 || details.cache_read > 0 || details.cache_write > 0);
    let window = windows.get(&(details.provider.clone().unwrap_or_default().to_lowercase(), details.model.clone().unwrap_or_default().to_lowercase())).copied();
    Some(AgentSession {
        id: format!("{tool}:{id}"),
        tool,
        name: format!("{}-{short}", project.to_lowercase()),
        project,
        status: if open { "busy" } else { "idle" },
        since: last,
        started_at: created,
        model: details.model.clone(),
        effort: details.effort.clone(),
        total_tokens: usage.then_some(details.input + details.cache_read + details.cache_write + details.output),
        input_tokens: input.then_some(details.input + details.cache_write),
        output_tokens: usage.then_some(details.output),
        cached_input_tokens: usage.then_some(details.cache_read),
        reasoning_tokens: (usage && details.reasoning > 0).then_some(details.reasoning),
        last_input_tokens: (details.last_input > 0).then_some(details.last_input),
        context_window: window,
        turn_started_at: if open { details.turn_started } else { None },
        outcome: if open || !details.turn_closed { None } else { details.outcome },
        last_tool: details.last_tool.clone(),
        title: if titles { details.title.as_deref().and_then(|title| clean_title(title)) } else { None },
    })
}

pub(super) fn clean_title(title: &str) -> Option<String> {
    let flat: String = title.chars().filter(|ch| !ch.is_control()).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
    (!flat.is_empty()).then(|| flat.chars().take(MAX_TITLE).collect())
}

// ---------------------------------------------------------------- Antigravity

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct AgyDetails {
    model: Option<String>,
    input: Option<u64>,
    output: Option<u64>,
    cached: Option<u64>,
    last_activity: Option<u64>,
    turn_started: Option<u64>,
    in_flight: bool,
    outcome: Option<&'static str>,
    last_tool: Option<String>,
    offset: u64,
    tokens_complete: bool,
    prior: bool,
}

/// Whether the transcript starts with something the user typed (not an agent of its own), and when.
fn agy_header(path: &Path) -> Option<(bool, Option<u64>)> {
    let root: Value = serde_json::from_str(&first_line(path)?).ok()?;
    Some((str_of(&root, "type") == Some("USER_INPUT") || str_of(&root, "source") == Some("USER_EXPLICIT"), str_of(&root, "created_at").and_then(iso_ms)))
}

fn agy_details(path: &Path, previous: Option<AgyDetails>, prior: bool) -> AgyDetails {
    let len = std::fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
    let had = previous.is_some();
    let mut details = previous.unwrap_or_default();
    let mut start = details.offset.min(len);
    let jumped = len - start > PI_MAX_READ;
    details.tokens_complete = !prior && !jumped && (if had { details.tokens_complete } else { start == 0 });
    if jumped {
        start = len - PI_MAX_READ;
        if let Ok(mut file) = File::open(path) {
            let mut skip = Vec::new();
            if file.seek(SeekFrom::Start(start)).is_ok() && BufReader::new(file).read_until(b'\n', &mut skip).is_ok() {
                start += skip.len() as u64;
            }
        }
    }
    if !details.tokens_complete {
        (details.input, details.output, details.cached) = (None, None, None);
    }
    details.prior = prior;
    let mut parsed = false;
    let end = each_line(path, start, |line| {
        parsed |= agy_line(&mut details, line);
    });
    details.offset = end;
    // Text after the last newline is a record still being written: the turn goes on.
    if end < len || (jumped && !parsed) {
        details.in_flight = true;
        details.outcome = None;
    }
    details
}

pub(super) fn agy_line(details: &mut AgyDetails, line: &str) -> bool {
    let Ok(record) = serde_json::from_str::<Value>(line) else { return false };
    let at = str_of(&record, "created_at").and_then(iso_ms);
    match str_of(&record, "type") {
        Some("USER_INPUT") => {
            details.in_flight = true;
            details.outcome = None;
            details.turn_started = at.or(details.turn_started);
        }
        Some("PLANNER_RESPONSE") => {
            details.model = label(str_of(&record, "model"), 80).or(details.model.take());
            let calls = record.get("tool_calls").and_then(Value::as_array).filter(|calls| !calls.is_empty());
            for call in calls.into_iter().flatten() {
                if let Some(name) = label(str_of(call, "name"), 80) {
                    details.last_tool = Some(name);
                }
            }
            if details.tokens_complete {
                let (input, output, cached) = (u64_of(&record, "input_tokens"), u64_of(&record, "output_tokens"), u64_of(&record, "cache_read_tokens"));
                if input.is_some() || output.is_some() || cached.is_some() {
                    details.input = Some(details.input.unwrap_or(0) + input.unwrap_or(0));
                    details.output = Some(details.output.unwrap_or(0) + output.unwrap_or(0));
                    details.cached = Some(details.cached.unwrap_or(0) + cached.unwrap_or(0));
                }
            }
            // A failed response ends the turn, even with tool calls in it.
            (details.in_flight, details.outcome) = match str_of(&record, "status") {
                Some("ERROR") => (false, Some("failed")),
                Some("RUNNING") => (true, None),
                _ if calls.is_some() => (true, None),
                _ => (false, Some("completed")),
            };
        }
        Some("ERROR_MESSAGE") => {
            details.in_flight = false;
            details.outcome = Some("failed");
        }
        _ => {}
    }
    details.last_activity = at.or(details.last_activity);
    true
}

/// Antigravity CLI conversations to their workspace folder names, from the end of its history.jsonl.
fn agy_cli_projects(path: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in read_tail(path, 256 << 10).unwrap_or_default().lines() {
        let Ok(root) = serde_json::from_str::<Value>(line) else { continue };
        if let (Some(id), Some(workspace)) = (str_of(&root, "conversationId").filter(|id| !id.trim().is_empty()), str_of(&root, "workspace").filter(|dir| !dir.trim().is_empty())) {
            if let Some(folder) = label(Some(&folder_name(&workspace.replace('\\', "/"))), 100) {
                map.insert(id.to_owned(), folder);
            }
        }
    }
    map
}

/// `archived` and `title` at the top level of an annotation (protobuf text format).
pub(super) fn pbtxt_annotation(text: &str, read_title: bool) -> (bool, Option<String>) {
    let chars: Vec<char> = text.trim_start_matches('\u{feff}').chars().collect();
    let (mut index, mut depth) = (0, 0usize);
    let (mut archived, mut title) = (false, None);
    let skip_space = |index: &mut usize| {
        while *index < chars.len() {
            if chars[*index].is_whitespace() {
                *index += 1;
            } else if chars[*index] == '#' {
                while *index < chars.len() && chars[*index] != '\n' {
                    *index += 1;
                }
            } else {
                break;
            }
        }
    };
    // A quoted string from `index` (at its quote), with the usual escapes; octal and hex escapes are bytes.
    let quoted = |index: &mut usize| -> String {
        let quote = chars[*index];
        *index += 1;
        let mut bytes = Vec::new();
        while *index < chars.len() {
            let ch = chars[*index];
            *index += 1;
            if ch == quote {
                break;
            }
            if ch != '\\' || *index >= chars.len() {
                let mut buffer = [0u8; 4];
                bytes.extend_from_slice(ch.encode_utf8(&mut buffer).as_bytes());
                continue;
            }
            let escape = chars[*index];
            *index += 1;
            let digits = |index: &mut usize, radix: u32, max: usize, mut value: u32| {
                let mut count = 0;
                while count < max && *index < chars.len() && chars[*index].is_digit(radix) {
                    value = value * radix + chars[*index].to_digit(radix).unwrap_or(0);
                    *index += 1;
                    count += 1;
                }
                value
            };
            match escape {
                'n' => bytes.push(b'\n'),
                't' => bytes.push(b'\t'),
                'r' => bytes.push(b'\r'),
                'x' | 'X' => bytes.push(digits(index, 16, 2, 0) as u8),
                '0'..='7' => bytes.push(digits(index, 8, 2, escape.to_digit(8).unwrap_or(0)) as u8),
                'u' | 'U' => {
                    let value = digits(index, 16, if escape == 'u' { 4 } else { 8 }, 0);
                    if let Some(ch) = char::from_u32(value) {
                        let mut buffer = [0u8; 4];
                        bytes.extend_from_slice(ch.encode_utf8(&mut buffer).as_bytes());
                    }
                }
                other => {
                    let mut buffer = [0u8; 4];
                    bytes.extend_from_slice(other.encode_utf8(&mut buffer).as_bytes());
                }
            }
        }
        String::from_utf8_lossy(&bytes).into_owned()
    };
    while index < chars.len() {
        skip_space(&mut index);
        if index >= chars.len() {
            break;
        }
        let ch = chars[index];
        if ch == '{' {
            depth += 1;
            index += 1;
        } else if ch == '}' {
            depth = depth.saturating_sub(1);
            index += 1;
        } else if ch == '"' || ch == '\'' {
            quoted(&mut index);
        } else if depth == 0 && (ch.is_alphabetic() || ch == '_') {
            let start = index;
            while index < chars.len() && (chars[index].is_alphanumeric() || chars[index] == '_') {
                index += 1;
            }
            let key: String = chars[start..index].iter().collect();
            skip_space(&mut index);
            if index < chars.len() && chars[index] == ':' {
                index += 1;
                skip_space(&mut index);
                if index < chars.len() && chars[index] == '{' {
                    depth += 1;
                    index += 1;
                } else if key == "archived" {
                    let start = index;
                    while index < chars.len() && (chars[index].is_alphanumeric() || chars[index] == '_') {
                        index += 1;
                    }
                    match chars[start..index].iter().collect::<String>().to_lowercase().as_str() {
                        "true" | "1" => archived = true,
                        "false" | "0" => archived = false,
                        _ => {}
                    }
                } else if key == "title" {
                    // Adjacent quoted strings join, as in the format itself.
                    let mut text = String::new();
                    while index < chars.len() && (chars[index] == '"' || chars[index] == '\'') {
                        text.push_str(&quoted(&mut index));
                        skip_space(&mut index);
                    }
                    if read_title {
                        title = clean_title(&text).or(title);
                    }
                }
            }
        } else {
            index += 1;
        }
    }
    (archived, title)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_lines() {
        let mut details = CodexDetails::default();
        for line in [
            r#"{"timestamp":"2026-12-03T10:00:00Z","type":"turn_context","payload":{"model":"gpt-5-codex","effort":"high"}}"#,
            r#"{"timestamp":"2026-12-03T10:00:01Z","type":"event_msg","payload":{"type":"task_started"}}"#,
            r#"{"timestamp":"2026-12-03T10:00:02Z","type":"response_item","payload":{"type":"function_call","name":"shell"}}"#,
            r#"{"timestamp":"2026-12-03T10:00:03Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":20,"reasoning_output_tokens":5,"total_tokens":120},"last_token_usage":{"input_tokens":60},"model_context_window":272000}}}"#,
        ] {
            codex_line(&mut details, line);
        }
        assert_eq!(details.model.as_deref(), Some("gpt-5-codex"));
        assert_eq!(details.effort.as_deref(), Some("high"));
        assert_eq!(details.lifecycle.as_deref(), Some("task_started"));
        assert_eq!(details.turn_started, iso_ms("2026-12-03T10:00:01Z"));
        assert_eq!((details.total, details.cached, details.last_input, details.context), (Some(120), Some(40), Some(60), Some(272000)));
        assert_eq!(details.last_tool.as_deref(), Some("shell"));
        // token counts are not activity
        assert_eq!(details.last_activity, iso_ms("2026-12-03T10:00:01Z"));
        codex_line(&mut details, r#"{"timestamp":"2026-12-03T10:00:09Z","type":"event_msg","payload":{"type":"task_complete"}}"#);
        assert_eq!(details.lifecycle.as_deref(), Some("task_complete"));
    }

    #[test]
    fn codex_reads_appended_lines_only() {
        let dir = std::env::temp_dir().join(format!("od-codex-{}", rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("rollout-2026-12-03T10-00-00-0123abcd.jsonl");
        std::fs::write(&file, "{\"type\":\"session_meta\",\"payload\":{\"cwd\":\"C:\\\\code\\\\Deck\"}}\n{\"timestamp\":\"2026-12-03T10:00:01Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n{\"type\":\"event_msg\"").unwrap();
        assert_eq!(codex_cwd(&file), "C:\\code\\Deck");
        let details = codex_details(&file, CodexDetails::default());
        assert_eq!(details.lifecycle.as_deref(), Some("task_started"));
        // the half-written line is read again next time
        assert!(details.offset < std::fs::metadata(&file).unwrap().len());
        let mut readers = Readers::default();
        let sessions = readers.codex(&dir);
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].project, "Deck");
        assert_eq!(sessions[0].name, "deck-0123");
        assert_eq!(sessions[0].status, "busy");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn cursor_paths() {
        assert_eq!(cursor_local_path("file:///c%3A/Users/me/Deck"), "c:/Users/me/Deck");
        assert_eq!(cursor_local_path("vscode-remote://wsl%2Bubuntu/home/me/app"), "/home/me/app");
        assert_eq!(cursor_slug("c:/Users/me/Deck"), "c-Users-me-Deck");
        assert_eq!(cursor_slug("/home/me/app"), "home-me-app");
        assert_eq!(cursor_fallback("c-Users-me-Deck"), "Deck");
        assert_eq!(cursor_fallback("12345"), "Cursor");
    }

    #[test]
    fn cursor_role() {
        let file = std::env::temp_dir().join(format!("od-cursor-{}.jsonl", rand::random::<u32>()));
        std::fs::write(&file, "{\"role\":\"user\",\"message\":\"hi\"}\n{\"role\":\"assistant\",\"message\":\"hello\"}\n").unwrap();
        assert_eq!(cursor_last_role(&file).as_deref(), Some("assistant"));
        std::fs::remove_file(file).ok();
    }

    #[test]
    fn grok_turns() {
        let text = "{\"type\":\"turn_started\",\"ts\":\"2026-12-03T10:00:00Z\"}\n{\"type\":\"tool_started\",\"tool_name\":\"bash\"}\n{\"type\":\"phase_changed\",\"phase\":\"permission_prompt\"}\n";
        let tail = grok_tail(text);
        assert!(tail.open && tail.waiting);
        assert_eq!(tail.last_tool.as_deref(), Some("bash"));
        let id = "0123abcd-0000";
        let parsed = GrokParsed { project: "Deck".into(), ..GrokParsed::default() };
        let now = 10_000_000;
        assert_eq!(grok_session(parsed.clone(), tail.clone(), id, true, now, now).status, "waiting");
        // a waiting card without its process is not waiting on anyone
        assert_eq!(grok_session(parsed.clone(), tail, id, false, now, now).status, "busy");
        let ended = grok_tail(&format!("{text}{{\"type\":\"turn_ended\",\"outcome\":\"cancelled\"}}\n"));
        let session = grok_session(parsed, ended, id, true, now, now);
        assert_eq!((session.status, session.outcome), ("idle", Some("aborted")));
        assert!(!grok_id("../x") && grok_id("0123abcd"));
    }

    #[test]
    fn pi_turns() {
        let mut details = PiDetails { tokens_complete: true, ..PiDetails::default() };
        for line in [
            r#"{"type":"session","id":"abc123","cwd":"/home/me/deck"}"#,
            r#"{"type":"model_change","provider":"anthropic","modelId":"claude-opus"}"#,
            r#"{"type":"session_info","name":"Fix the build"}"#,
            r#"{"type":"message","timestamp":"2026-12-03T10:00:00Z","message":{"role":"user","content":"secret"}}"#,
            r#"{"type":"message","timestamp":"2026-12-03T10:00:05Z","message":{"role":"assistant","stopReason":"toolUse","usage":{"input":10,"output":5,"cacheRead":100,"cacheWrite":2},"content":[{"type":"toolCall","name":"bash"}]}}"#,
        ] {
            pi_line(&mut details, line, true);
        }
        assert!(details.turn_open);
        assert_eq!(details.last_tool.as_deref(), Some("bash"));
        assert_eq!(details.last_input, 112);
        let windows = HashMap::from([(("anthropic".to_owned(), "claude-opus".to_owned()), 200_000)]);
        let at = iso_ms("2026-12-03T10:00:05Z").unwrap();
        let session = pi_session(&details, Path::new("x.jsonl"), "pi", at, at, &windows, true, at).unwrap();
        assert_eq!((session.status, session.total_tokens, session.context_window), ("busy", Some(117), Some(200_000)));
        assert_eq!(session.title.as_deref(), Some("Fix the build"));
        assert_eq!(session.name, "deck-c123");
        pi_line(&mut details, r#"{"type":"message","message":{"role":"assistant","stopReason":"error"}}"#, true);
        assert_eq!((details.turn_open, details.outcome), (false, Some("failed")));
        pi_line(&mut details, r#"{"type":"compaction"}"#, true);
        assert!(details.turn_open);
        assert!(pi_session(&details, Path::new("x.jsonl"), "pi", at, at, &windows, false, at).unwrap().title.is_none());
    }

    #[test]
    fn antigravity_turns() {
        let mut details = AgyDetails { tokens_complete: true, ..AgyDetails::default() };
        agy_line(&mut details, r#"{"type":"USER_INPUT","created_at":"2026-12-03T10:00:00Z"}"#);
        agy_line(&mut details, r#"{"type":"PLANNER_RESPONSE","model":"gemini-3-pro","tool_calls":[{"name":"run_command"}],"input_tokens":10,"output_tokens":4,"cache_read_tokens":1}"#);
        assert!(details.in_flight);
        agy_line(&mut details, r#"{"type":"PLANNER_RESPONSE","status":"DONE","input_tokens":5}"#);
        assert_eq!((details.in_flight, details.outcome, details.input), (false, Some("completed"), Some(15)));
        assert_eq!(details.last_tool.as_deref(), Some("run_command"));
        agy_line(&mut details, r#"{"type":"PLANNER_RESPONSE","status":"ERROR","tool_calls":[{"name":"x"}]}"#);
        assert_eq!(details.outcome, Some("failed"));
    }

    #[test]
    fn annotations() {
        let text = "# note\ntitle: \"Fix \\\"the\\\" \" 'build'\nnested { archived: true }\narchived: false\n";
        assert_eq!(pbtxt_annotation(text, true), (false, Some("Fix \"the\" build".into())));
        assert_eq!(pbtxt_annotation("archived: true\ntitle: \"x\"", false), (true, None));
        assert_eq!(pbtxt_annotation("title: \"caf\\303\\251\"", true).1.as_deref(), Some("café"));
    }
}
