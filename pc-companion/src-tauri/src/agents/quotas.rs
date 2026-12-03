//! AI quotas for the phone's quota designs: Codex (its session logs, or with Live on the account-wide reading from its
//! CLI's app-server), CodexBar (every provider it knows, plus its cost overview), Grok (cli-chat-proxy.grok.com with
//! the Grok CLI's own sign-in) and Antigravity (its running language server on this PC, or its CLI's /usage).
//! Sign-ins are only read, never refreshed: each CLI renews its own. Claude's own reading lives in claude.rs.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::sessions::{codex_home, grok_home, read_tail};
use super::{f64_of, home, stamp, str_of, Prefs};
use crate::claude::{iso_ms, now_ms};

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limit {
    pub label: String,
    pub percent: f64,
    /// When it resets (ms) and how long its window is (s), for the pace mark.
    pub resets_at: Option<u64>,
    pub window_sec: Option<u64>,
    pub severity: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset_description: Option<String>,
    /// CodexBar's pace: used minus expected, the expected share, and whether it lasts to the reset.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delta_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pace_on_track: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub plan: String,
    pub limits: Vec<Limit>,
    pub extra: Option<String>,
    pub updated_at: Option<u64>,
    pub error: Option<String>,
    /// "local", "codex-app-server" or "codexbar".
    pub source: &'static str,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    pub id: String,
    pub name: String,
    pub tokens: u64,
    pub cost: f64,
    pub currency_code: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCost {
    pub model_name: String,
    pub provider_name: String,
    pub cost: f64,
    pub tokens: u64,
}

/// CodexBar's cost over one rolling window, in its most common currency.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub total_tokens: u64,
    pub total_cost: f64,
    pub currency_code: String,
    pub window_days: u32,
    pub updated_at: u64,
    pub subscriptions: Vec<Cost>,
    pub top_models: Vec<ModelCost>,
}

pub(super) fn severity(percent: f64) -> &'static str {
    if percent >= 95.0 { "critical" } else if percent >= 80.0 { "warning" } else { "normal" }
}

fn fail(id: &str, name: &str, error: &str) -> Provider {
    Provider { id: id.into(), name: name.into(), plan: name.into(), error: Some(error.into()), source: "local", ..Provider::default() }
}

fn capital(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

fn hours_label(minutes: f64, key: &str) -> String {
    match minutes {
        m if m == 300.0 => "5-hour".into(),
        m if m == 10080.0 => "Weekly".into(),
        m if m >= 1440.0 => format!("{}-day", trim_number(m / 1440.0)),
        m if m > 0.0 => format!("{}-hour", trim_number(m / 60.0)),
        _ => key.into(),
    }
}

fn trim_number(value: f64) -> String {
    let text = format!("{value:.1}");
    text.trim_end_matches(".0").to_owned()
}

// ---------------------------------------------------------------- Codex

/// A Codex rate-limit block (the session log's snake_case or the app-server's camelCase) as a provider.
pub(super) fn parse_codex(rate: &Value, camel: bool, fallback_reset_base: Option<u64>) -> Provider {
    let key = |snake: &'static str, camel_name: &'static str| if camel { camel_name } else { snake };
    let mut limits = Vec::new();
    for name in ["primary", "secondary"] {
        let window = rate.get(name).unwrap_or(&Value::Null);
        let Some(percent) = f64_of(window, key("used_percent", "usedPercent")) else { continue };
        let percent = percent.max(0.0);
        let minutes = f64_of(window, key("window_minutes", "windowDurationMins")).unwrap_or(0.0);
        let resets = f64_of(window, key("resets_at", "resetsAt")).filter(|at| (0.0..=253_402_300_799.0).contains(at)).map(|at| (at * 1000.0) as u64)
            .or_else(|| fallback_reset_base.zip(f64_of(window, "resets_in_seconds")).map(|(base, seconds)| base + (seconds * 1000.0) as u64));
        limits.push(Limit { label: hours_label(minutes, name), percent, resets_at: resets, window_sec: (minutes > 0.0 && minutes <= 525_600.0).then_some((minutes * 60.0) as u64), severity: severity(percent), ..Limit::default() });
    }
    let credits = rate.get("credits").unwrap_or(&Value::Null);
    let balance = str_of(credits, "balance").and_then(|text| text.parse::<f64>().ok()).filter(|value| value.is_finite());
    let has = credits.get(key("has_credits", "hasCredits")).and_then(Value::as_bool);
    let mut extra = if credits.get("unlimited").and_then(Value::as_bool) == Some(true) {
        Some("Credits: unlimited".to_owned())
    } else if has == Some(false) {
        Some("Credits not enabled".to_owned())
    } else {
        balance.filter(|_| camel || has == Some(true)).map(|value| format!("Credits: {}", group(value)))
    };
    let reached = limits.iter().any(|limit| limit.percent >= 100.0)
        || rate.get(key("rate_limit_reached_type", "rateLimitReachedType")).is_some_and(Value::is_string)
        || rate.get(key("spend_control_reached", "spendControlReached")).and_then(Value::as_bool) == Some(true);
    if reached {
        extra = Some(extra.map_or("Limit reached".into(), |extra| format!("Limit reached · {extra}")));
    }
    let plan = str_of(rate, key("plan_type", "planType")).map(|plan| capital(plan.replace('_', " ").trim())).filter(|plan| !plan.is_empty()).unwrap_or_else(|| "Codex".into());
    Provider { id: "codex".into(), name: "Codex".into(), plan, limits, extra, source: if camel { "codex-app-server" } else { "local" }, ..Provider::default() }
}

/// "12345.6" → "12,345.6".
fn group(value: f64) -> String {
    let text = trim_number((value * 100.0).round() / 100.0);
    let text = if text.contains('.') { format!("{:.2}", value).trim_end_matches('0').trim_end_matches('.').to_owned() } else { text };
    let (whole, fraction) = text.split_once('.').map_or((text.as_str(), None), |(whole, fraction)| (whole, Some(fraction)));
    let digits: Vec<char> = whole.chars().collect();
    let mut out = String::new();
    for (index, digit) in digits.iter().enumerate() {
        if index > 0 && (digits.len() - index) % 3 == 0 && *digit != '-' && digits[index - 1] != '-' {
            out.push(',');
        }
        out.push(*digit);
    }
    fraction.map_or(out.clone(), |fraction| format!("{out}.{fraction}"))
}

/// The newest rate limits Codex wrote into its five most recent session logs.
fn codex_local(root: &Path) -> Option<Provider> {
    if !root.is_dir() {
        return None;
    }
    let mut files = Vec::new();
    collect(root, 6, &mut files);
    files.sort_by(|a, b| b.1.cmp(&a.1));
    for (path, modified) in files.into_iter().take(5) {
        let text = read_tail(&path, 1 << 20).unwrap_or_default();
        // Whole lines only: the last one may be half written.
        let line = text.lines().rev().filter(|line| line.contains("\"rate_limits\"") && line.contains("\"primary\"")).find_map(|line| serde_json::from_str::<Value>(line).ok());
        let Some(rate) = line.and_then(|root| root.get("payload")?.get("rate_limits").filter(|rate| rate.is_object()).cloned()) else { continue };
        let mut provider = parse_codex(&rate, false, Some(modified));
        provider.updated_at = Some(modified);
        return Some(provider);
    }
    Some(fail("codex", "Codex", "No quota data in recent sessions"))
}

fn collect(dir: &Path, depth: usize, out: &mut Vec<(PathBuf, u64)>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() && depth > 0 {
            collect(&path, depth - 1, out);
        } else if path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("rollout-")) {
            if let Some((modified, _, _)) = stamp(&path) {
                out.push((path, modified));
            }
        }
    }
}

/// A program on PATH (with .exe on Windows).
pub(super) fn which(name: &str) -> Option<PathBuf> {
    let file = if cfg!(windows) { format!("{name}.exe") } else { name.to_owned() };
    std::env::split_paths(&std::env::var_os("PATH")?).map(|dir| dir.join(&file)).find(|path| path.is_file())
}

/// How to start the Codex CLI: codex.exe on PATH, or npm's shim folder's bundled native codex.exe (or Node with its
/// codex.js), never through cmd.exe. A codex.cmd counts only beside node_modules/@openai/codex.
pub(super) fn find_codex(path_env: Option<&std::ffi::OsStr>, windows: bool, arm: bool) -> Option<(PathBuf, Vec<String>)> {
    let dirs: Vec<PathBuf> = path_env.map(|paths| std::env::split_paths(paths).collect()).unwrap_or_default();
    if !windows {
        return dirs.iter().map(|dir| dir.join("codex")).find(|path| path.is_file()).map(|path| (path, Vec::new()));
    }
    if let Some(exe) = dirs.iter().map(|dir| dir.join("codex.exe")).find(|path| path.is_file()) {
        return Some((exe, Vec::new()));
    }
    let dir = dirs.iter().find(|dir| dir.join("codex.cmd").is_file() && dir.join("node_modules").join("@openai").join("codex").is_dir())?;
    let (arch, triple) = if arm { ("arm64", "aarch64-pc-windows-msvc") } else { ("x64", "x86_64-pc-windows-msvc") };
    let openai = dir.join("node_modules").join("@openai");
    let native = [
        openai.join("codex").join("vendor").join(triple).join("codex").join("codex.exe"),
        openai.join(format!("codex-win32-{arch}")).join("vendor").join(triple).join("codex").join("codex.exe"),
        openai.join("codex").join("node_modules").join("@openai").join(format!("codex-win32-{arch}")).join("vendor").join(triple).join("codex").join("codex.exe"),
    ];
    if let Some(exe) = native.into_iter().find(|path| path.is_file()) {
        return Some((exe, Vec::new()));
    }
    let script = openai.join("codex").join("bin").join("codex.js");
    let node = Some(dir.join("node.exe")).filter(|node| node.is_file()).or_else(|| dirs.iter().map(|dir| dir.join("node.exe")).find(|path| path.is_file()))?;
    script.is_file().then(|| (node, vec![script.to_string_lossy().into_owned()]))
}

fn command(program: &Path) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(program);
    command.current_dir(std::env::temp_dir()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command
}

/// Runs a tool to the end (or kills it at `timeout`): exit success and its output.
pub(super) async fn run(mut command: tokio::process::Command, timeout: Duration) -> Option<(bool, String)> {
    let child = command.spawn().ok()?;
    let output = tokio::time::timeout(timeout, child.wait_with_output()).await.ok()?.ok()?;
    Some((output.status.success(), String::from_utf8_lossy(&output.stdout).into_owned()))
}

/// The result of JSON-RPC request `id`, skipping the server's own requests and notifications.
async fn rpc_result(lines: &mut tokio::io::Lines<BufReader<tokio::process::ChildStdout>>, id: i64) -> Result<Value, String> {
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(root) = serde_json::from_str::<Value>(&line) else { continue };
        // Requests and notifications from the server may reuse an id.
        if root.get("method").is_some() || root.get("id").and_then(Value::as_i64) != Some(id) {
            continue;
        }
        if root.get("error").is_some_and(|error| !error.is_null()) {
            return Err("Codex app-server refused the request".to_owned());
        }
        if let Some(result) = root.get("result") {
            return result.is_object().then(|| result.clone()).ok_or_else(|| "Codex app-server answered oddly".to_owned());
        }
    }
    Err("Codex app-server exited before answering".to_owned())
}

/// The account-wide quota through `codex app-server` (JSON-RPC over stdio): no thread or turn is created.
async fn codex_live() -> Result<Provider, String> {
    let (program, args) = find_codex(std::env::var_os("PATH").as_deref(), cfg!(windows), cfg!(target_arch = "aarch64")).ok_or("Codex CLI is not installed")?;
    let mut command = command(&program);
    command.args(&args).arg("app-server").stdin(Stdio::piped());
    let mut child = command.spawn().map_err(|_| "Could not start Codex app-server")?;
    let result = tokio::time::timeout(Duration::from_secs(15), async {
        let mut input = child.stdin.take().ok_or("no stdin")?;
        let mut lines = BufReader::new(child.stdout.take().ok_or("no stdout")?).lines();
        let send = |message: Value| format!("{message}\n");
        input.write_all(send(json!({ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "open-dock", "title": "Open Dock", "version": env!("CARGO_PKG_VERSION") } } })).as_bytes()).await.map_err(|error| error.to_string())?;
        rpc_result(&mut lines, 1).await?;
        input.write_all(send(json!({ "method": "initialized" })).as_bytes()).await.map_err(|error| error.to_string())?;
        input.write_all(send(json!({ "id": 2, "method": "account/rateLimits/read", "params": { "excludeResetCreditDetails": true, "supportsLunaReserve": false } })).as_bytes()).await.map_err(|error| error.to_string())?;
        rpc_result(&mut lines, 2).await
    }).await;
    let _ = child.kill().await;
    let result = result.map_err(|_| "Codex quota request timed out".to_owned())??;
    parse_codex_live(&result, now_ms())
}

pub(super) fn parse_codex_live(result: &Value, now: u64) -> Result<Provider, String> {
    let rate = result.pointer("/rateLimitsByLimitId/codex").filter(|rate| rate.is_object()).or_else(|| result.get("rateLimits")).unwrap_or(&Value::Null);
    let mut provider = parse_codex(rate, true, None);
    if provider.limits.is_empty() {
        return Err("Codex returned no measured quota limits".into());
    }
    if result.get("ordinaryUsageAllowed").and_then(Value::as_bool) == Some(false) && !provider.extra.as_deref().unwrap_or_default().starts_with("Limit reached") {
        provider.extra = Some(provider.extra.map_or("Limit reached".into(), |extra| format!("Limit reached · {extra}")));
    }
    provider.updated_at = Some(now);
    Ok(provider)
}

// ---------------------------------------------------------------- CodexBar

const FRESH_EXTERNAL_MS: u64 = 600_000;
const HOLD_MS: u64 = 6 * 3_600_000;

fn codexbar_name(id: &str) -> String {
    let known = [("claude", "Claude"), ("codex", "Codex"), ("antigravity", "Antigravity"), ("cursor", "Cursor"), ("copilot", "Copilot"), ("gemini", "Gemini"), ("windsurf", "Windsurf"), ("zai", "z.ai"), ("openrouter", "OpenRouter"), ("alibaba", "Alibaba Coding Plan"), ("alibabatokenplan", "Alibaba Token Plan"), ("deepseek", "DeepSeek"), ("perplexity", "Perplexity"), ("warp", "Warp"), ("kimi", "Kimi"), ("longcat", "LongCat"), ("minimax", "MiniMax"), ("moonshot", "Moonshot"), ("amp", "Amp"), ("augment", "Augment"), ("factory", "Factory"), ("jetbrains", "JetBrains AI"), ("kilo", "Kilo"), ("kiro", "Kiro"), ("ollama", "Ollama"), ("opencode", "OpenCode"), ("opencodego", "OpenCode Go"), ("opencodex", "OpenCodex"), ("synthetic", "Synthetic"), ("vertexai", "Vertex AI"), ("abacus", "Abacus"), ("grok", "Grok")];
    known.iter().find(|(key, _)| key.eq_ignore_ascii_case(id)).map(|(_, name)| (*name).to_owned()).unwrap_or_else(|| capital(id))
}

/// `codexbar usage --json`: one provider per entry.
pub(super) fn parse_codexbar(text: &str, ok: bool) -> Result<Vec<Provider>, String> {
    let root: Value = serde_json::from_str(text).map_err(|_| "CodexBar's answer wasn't JSON")?;
    let items = root.as_array().ok_or("Expected a CodexBar provider array")?;
    let mut providers: Vec<Provider> = Vec::new();
    for item in items {
        let Some(raw) = str_of(item, "provider").map(str::trim).filter(|raw| !raw.is_empty() && !raw.eq_ignore_ascii_case("cli")) else { continue };
        let id = raw.to_lowercase();
        if providers.iter().any(|provider| provider.id == id) {
            continue;
        }
        let name = codexbar_name(raw);
        let usage = item.get("usage").unwrap_or(&Value::Null);
        let pace = item.get("pace").unwrap_or(&Value::Null);
        let labels = item.get("rateWindowLabels").unwrap_or(&Value::Null);
        let error = item.get("error").unwrap_or(&Value::Null);
        let mut message = error.as_str().or_else(|| str_of(error, "message")).map(str::to_owned);
        if error.is_object() && message.is_none() {
            message = Some("CodexBar provider unavailable".into());
        }
        let mut limits = Vec::new();
        let mut add = |window: &Value, key: &str, pace: &Value| {
            if window.get("isSyntheticPlaceholder").and_then(Value::as_bool) == Some(true) {
                return;
            }
            let Some(percent) = f64_of(window, "usedPercent") else { return };
            let percent = percent.max(0.0);
            let minutes = f64_of(window, "windowMinutes").unwrap_or(0.0);
            let label = str_of(labels, key).map(str::to_owned).unwrap_or_else(|| if matches!(key, "primary" | "secondary" | "tertiary") {
                match minutes {
                    m if m == 300.0 => "5-hour session".into(),
                    m if m == 10080.0 => "Weekly".into(),
                    m if m > 0.0 => format!("{}-hour", trim_number(m / 60.0)),
                    _ => match key { "primary" => "Primary limit", "secondary" => "Secondary limit", _ => "Additional limit" }.into(),
                }
            } else { key.to_owned() });
            limits.push(Limit {
                label,
                percent,
                resets_at: str_of(window, "resetsAt").and_then(iso_ms),
                window_sec: (minutes > 0.0 && minutes <= 525_600.0).then_some((minutes * 60.0) as u64),
                severity: severity(percent),
                reset_description: str_of(window, "resetDescription").map(str::trim).filter(|text| !text.is_empty()).map(str::to_owned),
                delta_percent: f64_of(pace, "deltaPercent"),
                expected_percent: f64_of(pace, "expectedUsedPercent"),
                pace_on_track: pace.get("willLastToReset").and_then(Value::as_bool),
            });
        };
        for key in ["primary", "secondary", "tertiary"] {
            add(usage.get(key).unwrap_or(&Value::Null), key, pace.get(key).unwrap_or(&Value::Null));
        }
        for window in usage.get("extraRateWindows").and_then(Value::as_array).into_iter().flatten() {
            add(window.get("window").unwrap_or(&Value::Null), str_of(window, "title").unwrap_or("Additional limit"), &Value::Null);
        }
        let plan = str_of(usage, "loginMethod").or_else(|| usage.pointer("/planObservation/rawPlan").and_then(Value::as_str)).map(str::to_owned).unwrap_or_else(|| name.clone());
        let credits = item.pointer("/credits/remaining").and_then(Value::as_f64);
        let error = message.or_else(|| limits.is_empty().then(|| "CodexBar returned no measured limits".to_owned()));
        providers.push(Provider {
            id,
            name,
            plan,
            limits,
            extra: credits.map(|credits| format!("Credits: {}", trim_number((credits * 100.0).round() / 100.0))),
            updated_at: str_of(usage, "updatedAt").and_then(iso_ms).or_else(|| str_of(item, "updatedAt").and_then(iso_ms)).or(Some(now_ms())),
            error,
            source: "codexbar",
        });
    }
    if !ok && providers.is_empty() {
        return Err("CodexBar failed".into());
    }
    Ok(providers)
}

/// A healthy earlier reading that may still be shown (up to 6 hours, without windows that have reset since).
pub(super) fn held(previous: Option<&Provider>, now: u64) -> Option<Provider> {
    let previous = previous.filter(|provider| provider.error.is_none() && !provider.limits.is_empty())?;
    if now.saturating_sub(previous.updated_at?) > HOLD_MS {
        return None;
    }
    let limits: Vec<Limit> = previous.limits.iter().filter(|limit| limit.resets_at.is_none_or(|at| at > now)).cloned().collect();
    (!limits.is_empty()).then(|| Provider { limits, ..previous.clone() })
}

/// Merges a CodexBar poll into the last one: a failed or empty provider keeps its last good limits.
pub(super) fn merge(previous: &[Provider], latest: Vec<Provider>, now: u64) -> Vec<Provider> {
    let mut list = Vec::new();
    for provider in &latest {
        let old = previous.iter().find(|old| old.id == provider.id);
        if provider.error.is_none() && !provider.limits.is_empty() {
            list.push(provider.clone());
        } else if let Some(kept) = held(old, now) {
            list.push(kept);
        } else if let (true, Some(old)) = (provider.limits.is_empty(), old) {
            list.push(Provider { error: Some(provider.error.clone().unwrap_or_else(|| "CodexBar returned no data".into())), ..old.clone() });
        } else {
            list.push(provider.clone());
        }
    }
    for old in previous.iter().filter(|old| latest.iter().all(|provider| provider.id != old.id)) {
        list.push(Provider { limits: Vec::new(), error: Some("CodexBar omitted this provider".into()), ..old.clone() });
    }
    list
}

/// A reading on this PC against CodexBar's: fresh CodexBar wins for ten minutes.
pub(super) fn select(local: Option<&Provider>, external: Option<&Provider>, now: u64) -> Option<Provider> {
    if let Some(external) = external.filter(|external| external.error.is_none() && !external.limits.is_empty() && external.updated_at.is_some_and(|at| now.saturating_sub(at) <= FRESH_EXTERNAL_MS)) {
        return Some(external.clone());
    }
    if let Some(local) = local.filter(|local| local.error.is_none() && !local.limits.is_empty()) {
        return Some(local.clone());
    }
    if let Some(kept) = held(external, now) {
        return Some(kept);
    }
    if let Some(external) = external {
        return Some(Provider { error: Some(external.error.clone().unwrap_or_else(|| "CodexBar data is stale".into())), ..external.clone() });
    }
    local.cloned()
}

/// A window whose reset has passed started over: the old reading no longer applies.
pub(super) fn rolled(mut provider: Provider, now: u64) -> Provider {
    if !provider.limits.iter().any(|limit| limit.resets_at.is_some_and(|at| at <= now)) {
        return provider;
    }
    for limit in &mut provider.limits {
        if limit.resets_at.is_some_and(|at| at <= now) {
            *limit = Limit { label: std::mem::take(&mut limit.label), window_sec: limit.window_sec, severity: "normal", ..Limit::default() };
        }
    }
    const REACHED: &str = "Limit reached";
    if provider.source != "codex-app-server" && !provider.limits.iter().any(|limit| limit.percent >= 100.0) {
        if let Some(extra) = provider.extra.clone().filter(|extra| extra.starts_with(REACHED)) {
            provider.extra = extra.strip_prefix(REACHED).map(|rest| rest.trim_start_matches(" · ")).filter(|rest| !rest.is_empty()).map(str::to_owned);
        }
    }
    provider
}

/// `codexbar cost --days 30 --format json`: cost and tokens per provider and model over one window.
pub(super) fn parse_cost(text: &str, ok: bool, now: u64) -> Result<Option<Overview>, String> {
    let root: Value = serde_json::from_str(text).map_err(|_| "CodexBar's cost answer wasn't JSON")?;
    let items: Vec<(&Value, String)> = root.as_array().ok_or("Expected a CodexBar cost array")?.iter()
        .filter_map(|item| Some((item, str_of(item, "provider").map(str::trim).filter(|raw| !raw.is_empty() && !raw.eq_ignore_ascii_case("cli"))?.to_owned())))
        .collect();
    let has_data = |item: &Value| {
        let totals = item.get("totals").unwrap_or(&Value::Null);
        f64_of(item, "last30DaysCostUSD").or(f64_of(totals, "totalCost")).unwrap_or(0.0) > 0.0
            || f64_of(item, "last30DaysTokens").or(f64_of(totals, "totalTokens")).unwrap_or(0.0) > 0.0
            || item.get("daily").and_then(Value::as_array).is_some_and(|daily| !daily.is_empty())
    };
    let history = |item: &Value| f64_of(item, "historyDays").filter(|days| *days >= 1.0).map(|days| days as u32);
    // One window for all: the shortest any provider with data covers, at most 30 days.
    let window = items.iter().filter(|(item, _)| has_data(item)).map(|(item, _)| history(item).unwrap_or(30).min(30)).min().unwrap_or(30);
    let mut subs: Vec<Cost> = Vec::new();
    let mut models: HashMap<(String, String, String), ModelCost> = HashMap::new();
    for (item, raw) in &items {
        let id = raw.to_lowercase();
        let name = codexbar_name(raw);
        let currency = str_of(item, "currencyCode").map(|code| code.trim().to_uppercase()).filter(|code| !code.is_empty()).unwrap_or_else(|| "USD".into());
        let totals = item.get("totals").unwrap_or(&Value::Null);
        let days: Vec<(u64, f64, u64, &Value)> = item.get("daily").and_then(Value::as_array).into_iter().flatten()
            .filter_map(|day| Some((iso_ms(&format!("{}T00:00:00Z", str_of(day, "date")?.get(..10)?))? / 86_400_000, f64_of(day, "totalCost").unwrap_or(0.0), f64_of(day, "totalTokens").unwrap_or(0.0) as u64, day.get("modelBreakdowns").unwrap_or(&Value::Null))))
            .collect();
        let anchor = str_of(item, "updatedAt").and_then(iso_ms).map(|at| at / 86_400_000).or_else(|| days.iter().map(|day| day.0).max()).unwrap_or(now / 86_400_000);
        let in_window: Vec<_> = days.iter().filter(|day| day.0 + u64::from(window) > anchor && day.0 <= anchor).collect();
        let (day_cost, day_tokens) = in_window.iter().fold((0.0, 0u64), |(cost, tokens), day| (cost + day.1, tokens + day.2));
        let has_days = !in_window.is_empty();
        let (cost, tokens) = match history(item) {
            days if days == Some(window) || (days.is_none() && window == 30) => (
                f64_of(item, "last30DaysCostUSD").or(f64_of(totals, "totalCost")).or(has_days.then_some(day_cost)),
                f64_of(item, "last30DaysTokens").or(f64_of(totals, "totalTokens")).map(|tokens| tokens as u64).or(has_days.then_some(day_tokens)),
            ),
            Some(days) if days > 30 && window == 30 => (f64_of(item, "last30DaysCostUSD").or(has_days.then_some(day_cost)), f64_of(item, "last30DaysTokens").map(|tokens| tokens as u64).or(has_days.then_some(day_tokens))),
            _ if has_days => (Some(day_cost), Some(day_tokens)),
            _ => continue,
        };
        if cost.is_none() && tokens.is_none() {
            continue;
        }
        let (cost, tokens) = (cost.unwrap_or(0.0).max(0.0), tokens.unwrap_or(0));
        if cost <= 0.0 && tokens == 0 && !has_days {
            continue;
        }
        subs.push(Cost { id: id.clone(), name: name.clone(), tokens, cost, currency_code: currency.clone() });
        for day in &in_window {
            for model in day.3.as_array().into_iter().flatten() {
                let Some(model_name) = str_of(model, "modelName").map(str::trim).filter(|name| !name.is_empty()) else { continue };
                let entry = models.entry((id.clone(), model_name.to_lowercase(), currency.clone())).or_insert_with(|| ModelCost { model_name: model_name.to_owned(), provider_name: name.clone(), cost: 0.0, tokens: 0 });
                entry.cost += f64_of(model, "cost").unwrap_or(0.0).max(0.0);
                entry.tokens += f64_of(model, "totalTokens").unwrap_or(0.0).max(0.0) as u64;
            }
        }
    }
    if subs.is_empty() {
        return if ok { Ok(None) } else { Err("CodexBar cost failed".into()) };
    }
    // The currency most providers report, USD on a tie, then the larger spend.
    let mut currencies: Vec<(String, usize, f64)> = Vec::new();
    for sub in &subs {
        match currencies.iter_mut().find(|entry| entry.0 == sub.currency_code) {
            Some(entry) => { entry.1 += 1; entry.2 += sub.cost; }
            None => currencies.push((sub.currency_code.clone(), 1, sub.cost)),
        }
    }
    currencies.sort_by(|a, b| b.1.cmp(&a.1).then((b.0 == "USD").cmp(&(a.0 == "USD"))).then(b.2.total_cmp(&a.2)));
    let currency = currencies[0].0.clone();
    let same = |code: &str| code == currency;
    subs.sort_by(|a, b| same(&b.currency_code).cmp(&same(&a.currency_code)).then(b.cost.total_cmp(&a.cost)).then(b.tokens.cmp(&a.tokens)));
    let mut top: Vec<ModelCost> = models.into_iter().filter(|((_, _, code), _)| same(code)).map(|(_, model)| model).collect();
    top.sort_by(|a, b| b.cost.total_cmp(&a.cost).then(b.tokens.cmp(&a.tokens)));
    top.truncate(6);
    Ok(Some(Overview {
        total_tokens: subs.iter().filter(|sub| same(&sub.currency_code)).map(|sub| sub.tokens).sum(),
        total_cost: subs.iter().filter(|sub| same(&sub.currency_code)).map(|sub| sub.cost).sum(),
        currency_code: currency.clone(),
        window_days: window,
        updated_at: now,
        subscriptions: subs,
        top_models: top,
    }))
}

// ---------------------------------------------------------------- Grok

const GROK_BILLING: &str = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const GROK_SETTINGS: &str = "https://cli-chat-proxy.grok.com/v1/settings";

/// The Grok CLI's sign-in: Ok((token, plan)), or Err(true) when every sign-in has expired, Err(false) for none.
pub(super) fn grok_auth(text: &str, now: u64) -> Result<(String, String), bool> {
    let root: Value = serde_json::from_str(text).map_err(|_| false)?;
    let (mut preferred, mut legacy, mut expired) = (None, None, false);
    for (name, entry) in root.as_object().ok_or(false)? {
        let place = if name.starts_with("https://auth.x.ai::") { 1 } else if name == "https://accounts.x.ai/sign-in" { 2 } else { continue };
        let Some(token) = str_of(entry, "key").filter(|token| !token.is_empty() && !token.starts_with("xai-") && !token.to_lowercase().contains("cookie:") && !token.contains(';')) else { continue };
        let Some(expires) = str_of(entry, "expires_at").or(str_of(entry, "expiresAt")).and_then(iso_ms) else { continue };
        if expires < now + 60_000 {
            expired = true;
            continue;
        }
        let mode = str_of(entry, "auth_mode").or(str_of(entry, "authMode")).map(str::trim).unwrap_or_default();
        let plan = if mode.eq_ignore_ascii_case("oidc") { "SuperGrok".to_owned() } else if mode.is_empty() { "Grok".to_owned() } else { mode.to_owned() };
        match place {
            1 if preferred.is_none() => preferred = Some((token.to_owned(), plan)),
            2 if legacy.is_none() => legacy = Some((token.to_owned(), plan)),
            _ => {}
        }
    }
    preferred.or(legacy).ok_or(expired)
}

pub(super) fn grok_plan_name(raw: Option<&str>) -> Option<String> {
    let raw = raw.filter(|raw| !raw.trim().is_empty())?;
    let compact: String = raw.chars().filter(|ch| ch.is_alphabetic()).collect::<String>().to_lowercase();
    Some(match compact.as_str() {
        "supergrokheavy" | "heavy" => "SuperGrok Heavy".into(),
        "supergrok" => "SuperGrok".into(),
        _ => raw.trim().into(),
    })
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct GrokReading {
    percent: Option<f64>,
    resets_at: Option<u64>,
    window_sec: Option<u64>,
    label: &'static str,
    tier: Option<String>,
    extra: Option<String>,
    prepaid: bool,
}

pub(super) fn grok_credits(text: &str, now: u64) -> Option<GrokReading> {
    let root: Value = serde_json::from_str(text).ok()?;
    let config = root.get("config").filter(|config| config.is_object())?;
    let raw = f64_of(config, "creditUsagePercent");
    let percent = raw.or_else(|| {
        let cap = config.get("onDemandCap").and_then(|cap| f64_of(cap, "val")).filter(|cap| *cap > 0.0)?;
        Some(config.get("onDemandUsed").and_then(|used| f64_of(used, "val"))? / cap * 100.0)
    });
    let current_end = config.get("currentPeriod").and_then(|period| str_of(period, "end")).and_then(iso_ms);
    let end = current_end.or_else(|| str_of(config, "billingPeriodEnd").and_then(iso_ms));
    // The start that belongs to the end used: mixing the two periods would invent a length.
    let start = if current_end.is_some() { config.get("currentPeriod").and_then(|period| str_of(period, "start")).and_then(iso_ms) } else { str_of(config, "billingPeriodStart").and_then(iso_ms) };
    let window = match (start, end) {
        (Some(start), Some(end)) if end > start && start <= now && (end - start) / 60_000 > 0 => Some((end - start) / 60_000 * 60),
        _ => None,
    };
    let prepaid = config.get("prepaidBalance").filter(|balance| balance.is_object()).and_then(|balance| match balance.get("val") {
        None => balance.as_object().is_some_and(|fields| fields.is_empty()).then_some(0.0),
        Some(Value::Number(number)) => number.as_u64().map(|cents| cents as f64).or_else(|| number.as_f64().filter(|value| *value >= 0.0 && (value - value.round()).abs() < 0.001).map(f64::round)).map(|cents| cents / 100.0),
        Some(Value::String(text)) => text.parse::<u64>().ok().map(|cents| cents as f64 / 100.0),
        _ => None,
    });
    if percent.is_none() && end.is_none() && prepaid.is_none() {
        return None;
    }
    let tier = grok_plan_name(str_of(config, "subscriptionTier").or(str_of(config, "subscription_tier")).or(str_of(&root, "subscriptionTier")).or(str_of(&root, "subscription_tier")));
    let mut products: Vec<(String, f64)> = Vec::new();
    if let (Some(reported), Some(list)) = (raw, config.get("productUsage").and_then(Value::as_array)) {
        let parsed: Option<Vec<(String, f64)>> = list.iter().map(|item| {
            let name = str_of(item, "product").map(str::trim).filter(|name| !name.is_empty())?;
            let share = f64_of(item, "usagePercent").filter(|share| *share >= 0.0)?;
            let name = match name { "GrokBuild" => "Grok Build", "GrokChat" => "Grok Chat", "GrokImagine" => "Grok Imagine", "GrokAppBuilder" => "Grok App Builder", other => other };
            Some((name.to_owned(), share))
        }).collect();
        if let Some(parsed) = parsed.filter(|parsed| (parsed.iter().map(|item| item.1).sum::<f64>() - reported).abs() <= 1.0) {
            products = parsed.into_iter().filter(|item| item.1 > 0.0).collect();
            products.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        }
    }
    let mut parts = Vec::new();
    if !products.is_empty() {
        parts.push(products.iter().map(|(name, share)| format!("{name} {}%", trim_number(*share))).collect::<Vec<_>>().join(" · "));
    }
    if let Some(usd) = prepaid {
        parts.push(format!("Prepaid ${usd:.2}"));
    }
    let days = window.map(|seconds| seconds as f64 / 86_400.0);
    Some(GrokReading {
        percent: percent.map(|share| share.clamp(0.0, 100.0)),
        resets_at: end,
        window_sec: window,
        label: match days { Some(days) if (6.0..=8.0).contains(&days) => "Weekly", Some(days) if (27.0..=32.0).contains(&days) => "Monthly", _ => "Credits" },
        tier,
        extra: (!parts.is_empty()).then(|| parts.join(" · ")),
        prepaid: prepaid.is_some(),
    })
}

#[derive(Default)]
struct Grok {
    provider: Option<Provider>,
    next_at: u64,
    failures: u32,
    offline: u32,
    refused: Option<(u64, u64)>,
    plan: Option<(u64, u64, String)>,
}

fn fingerprint(token: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    token.hash(&mut hasher);
    hasher.finish()
}

impl Grok {
    fn keep(&mut self, plan: &str, error: String) {
        self.provider = Some(match self.provider.take().filter(|provider| !provider.limits.is_empty()) {
            Some(previous) => Provider { plan: plan.into(), error: Some(error), ..previous },
            None => Provider { id: "grok".into(), name: "Grok".into(), plan: plan.into(), error: Some(error), source: "local", ..Provider::default() },
        });
    }

    async fn tick(&mut self, client: &reqwest::Client, now: u64) {
        self.next_at = self.next_at.min(now + 3_605_000);
        if now < self.next_at {
            return;
        }
        let path = grok_home().join("auth.json");
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            // The CLI may be rewriting it; read again next pass.
            Err(_) => return,
        };
        if text.trim().is_empty() {
            self.provider = None;
            self.next_at = now + 180_000;
            return;
        }
        let (token, fallback) = match grok_auth(&text, now) {
            Ok(sign_in) => sign_in,
            Err(expired) => {
                let plan = self.provider.as_ref().map(|provider| provider.plan.clone()).unwrap_or_else(|| "Grok".into());
                self.keep(&plan, if expired { "Token expired; it will refresh when Grok runs" } else { "Not signed in to Grok" }.into());
                self.next_at = now + 60_000;
                return;
            }
        };
        let print = fingerprint(&token);
        const REFUSED: &str = "Grok did not accept the sign-in; it will refresh when Grok runs";
        if self.refused.is_some_and(|(seen, at)| seen == print && now.saturating_sub(at) < 1_800_000) {
            self.keep(&fallback, REFUSED.into());
            self.next_at = now + 60_000;
            return;
        }
        let response = client.get(GROK_BILLING).bearer_auth(&token).header("x-xai-token-auth", "xai-grok-cli").header("accept", "application/json").send().await;
        let backoff = |failures: u32| (60_000u64 << failures.clamp(1, 10).saturating_sub(1)).min(15 * 60_000);
        self.next_at = match response {
            Err(error) if error.is_connect() || error.is_timeout() => {
                self.offline += 1;
                if self.offline > 3 || self.provider.as_ref().is_none_or(|provider| provider.limits.is_empty()) {
                    self.keep(&fallback, "Could not reach Grok".into());
                }
                if self.offline <= 3 { now + 30_000 } else { self.failures += 1; now + backoff(self.failures) }
            }
            Err(_) => {
                self.keep(&fallback, "Could not fetch quota".into());
                self.offline = 0;
                self.failures += 1;
                now + backoff(self.failures)
            }
            Ok(response) => {
                self.offline = 0;
                let status = response.status().as_u16();
                if status == 429 || status == 503 {
                    let after = response.headers().get("retry-after").and_then(|value| value.to_str().ok()?.parse::<u64>().ok()).unwrap_or(300).min(3600);
                    self.keep(&fallback, "Grok is limiting quota checks; showing the last reading".into());
                    now + after * 1000
                } else if status == 401 {
                    self.keep(&fallback, REFUSED.into());
                    self.refused = Some((print, now));
                    now + 60_000
                } else if !response.status().is_success() {
                    self.keep(&fallback, format!("Could not fetch quota (HTTP {status})"));
                    self.failures += 1;
                    now + backoff(self.failures)
                } else {
                    match grok_credits(&response.text().await.unwrap_or_default(), now) {
                        None => {
                            self.keep(&fallback, "Grok sent a quota reply this version doesn't recognize".into());
                            now + 900_000
                        }
                        Some(reading) => {
                            let plan = self.plan(client, &token, print, now).await.or(reading.tier.clone()).unwrap_or(fallback);
                            let limits: Vec<Limit> = reading.percent.map(|percent| Limit { label: reading.label.into(), percent, resets_at: reading.resets_at, window_sec: reading.window_sec, severity: "normal", ..Limit::default() }).into_iter().collect();
                            let error = (limits.is_empty() && !reading.prepaid).then(|| "Grok did not report a usage percent".to_owned());
                            self.provider = Some(Provider { id: "grok".into(), name: "Grok".into(), plan, limits, extra: reading.extra, updated_at: Some(now), error, source: "local" });
                            self.failures = 0;
                            now + 180_000
                        }
                    }
                }
            }
        };
    }

    /// The plan's display name from Grok's settings, kept six hours per sign-in.
    async fn plan(&mut self, client: &reqwest::Client, token: &str, print: u64, now: u64) -> Option<String> {
        if let Some((seen, at, plan)) = &self.plan {
            if *seen == print && now.saturating_sub(*at) < 6 * 3_600_000 {
                return Some(plan.clone());
            }
        }
        let response = client.get(GROK_SETTINGS).bearer_auth(token).header("x-xai-token-auth", "xai-grok-cli").header("accept", "application/json").timeout(Duration::from_secs(2)).send().await.ok()?;
        let root: Value = serde_json::from_str(&response.error_for_status().ok()?.text().await.ok()?).ok()?;
        let plan = grok_plan_name(str_of(&root, "subscription_tier_display").or(str_of(&root, "subscriptionTierDisplay")))?;
        self.plan = Some((print, now, plan.clone()));
        Some(plan)
    }
}

// ---------------------------------------------------------------- Antigravity

/// The value of `--name value`, `--name=value` (quoted or not) in a command line; the last one wins.
fn flag(args: &[String], names: &[&str]) -> Option<String> {
    for name in names {
        let mut found = None;
        for (index, arg) in args.iter().enumerate() {
            let Some(rest) = arg.strip_prefix("--") else { continue };
            let (key, value) = match rest.split_once('=') {
                Some((key, value)) => (key, Some(value.to_owned())),
                None => (rest, args.get(index + 1).filter(|next| !next.starts_with("--")).cloned()),
            };
            if key.eq_ignore_ascii_case(name) {
                found = value.or(found);
            }
        }
        if found.is_some() {
            return found;
        }
    }
    None
}

/// A command line split into its arguments, honouring quotes.
pub(super) fn split_args(line: &str) -> Vec<String> {
    let (mut args, mut current, mut quote, mut any) = (Vec::new(), String::new(), None, false);
    for ch in line.chars() {
        match (quote, ch) {
            (Some(open), _) if ch == open => quote = None,
            (Some(_), _) => current.push(ch),
            (None, '"' | '\'') => { quote = Some(ch); any = true; }
            (None, ch) if ch.is_whitespace() => if any || !current.is_empty() { args.push(std::mem::take(&mut current)); any = false; },
            (None, ch) => current.push(ch),
        }
    }
    if any || !current.is_empty() {
        args.push(current);
    }
    args
}

/// The language server's local endpoints from its command line: (scheme, port, CSRF token).
pub(super) fn agy_endpoints(line: &str) -> Vec<(&'static str, u16, String)> {
    let args = split_args(line);
    let mut out = Vec::new();
    let hub = flag(&args, &["hub-port", "hub_port", "port"]);
    let csrf = if hub.is_none() { flag(&args, &["extension_server_csrf_token", "csrf_token", "csrfToken"]) } else { flag(&args, &["csrf_token", "csrfToken"]) };
    if let (Some(port), Some(csrf)) = (hub.or_else(|| flag(&args, &["extension_server_port"])).and_then(|port| port.parse::<u16>().ok()).filter(|port| *port > 0), csrf.filter(|csrf| !csrf.trim().is_empty())) {
        out.push(("http", port, csrf));
    }
    let csrf = flag(&args, &["csrf_token", "csrfToken", "extension_server_csrf_token"]);
    // shortcut: a port of 0 (picked at start) needs the process's listening sockets, which PhoneBox reads; upgrade if
    // Antigravity starts that way by default.
    if let (Some(port), Some(csrf)) = (flag(&args, &["https_server_port", "https-server-port"]).and_then(|port| port.parse::<u16>().ok()).filter(|port| *port > 0), csrf.filter(|csrf| !csrf.trim().is_empty())) {
        out.push(("https", port, csrf));
    }
    out
}

pub(super) fn agy_limits(root: &Value) -> Vec<Limit> {
    let mut response = root.get("response").filter(|value| value.is_object()).unwrap_or(root);
    if let Some(command) = root.get("command") {
        if str_of(root, "status") != Some("SUCCESS") || str_of(command, "name") != Some("usage") {
            return Vec::new();
        }
        response = command.get("data").unwrap_or(&Value::Null);
    }
    let groups = response.get("groups").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut list = Vec::new();
    for group in &groups {
        let name = str_of(group, "displayName").or(str_of(group, "name")).unwrap_or_default();
        let lower = name.to_lowercase();
        let prefix = if lower.contains("gemini") { "Gemini" } else if lower.contains("claude") || lower.contains("gpt") { "Claude/GPT" } else { name };
        for bucket in group.get("buckets").and_then(Value::as_array).into_iter().flatten() {
            let id = str_of(bucket, "bucketId").or(str_of(bucket, "id")).unwrap_or_default();
            let window = str_of(bucket, "window").unwrap_or_default();
            let (label, window_sec) = if window == "5h" || id.to_lowercase().contains("5h") {
                (if groups.len() > 1 { format!("5-hour ({prefix})") } else { "5-hour session".into() }, Some(5 * 3600))
            } else if window == "weekly" || id.to_lowercase().contains("weekly") {
                (if groups.len() > 1 { format!("Weekly ({prefix})") } else { "Weekly".into() }, Some(7 * 86_400))
            } else {
                (str_of(bucket, "displayName").or(str_of(bucket, "name")).unwrap_or(id).to_owned(), None)
            };
            let Some(remaining) = bucket.get("remaining").and_then(|remaining| f64_of(remaining, "remainingFraction")).or(f64_of(bucket, "remainingFraction")).or(f64_of(bucket, "remaining_fraction")).filter(|fraction| (0.0..=1.0).contains(fraction)) else { continue };
            let used = ((1.0 - remaining) * 1000.0).round() / 10.0;
            list.push(Limit { label, percent: used, resets_at: str_of(bucket, "resetTime").or(str_of(bucket, "reset_time")).and_then(iso_ms), window_sec, severity: severity(used), ..Limit::default() });
        }
    }
    let other = |limit: &Limit| u8::from(limit.label.contains("Claude") || limit.label.contains("GPT"));
    list.sort_by(|a, b| other(a).cmp(&other(b)).then(a.window_sec.unwrap_or(u64::MAX).cmp(&b.window_sec.unwrap_or(u64::MAX))));
    list
}

pub(super) fn agy_legacy_limits(root: &Value) -> Vec<Limit> {
    root.pointer("/userStatus/cascadeModelConfigData/clientModelConfigs").and_then(Value::as_array).into_iter().flatten().filter_map(|model| {
        let label = str_of(model, "label").filter(|label| !label.trim().is_empty())?;
        let quota = model.get("quotaInfo")?;
        let remaining = f64_of(quota, "remainingFraction").filter(|fraction| (0.0..=1.0).contains(fraction))?;
        let percent = ((1.0 - remaining) * 1000.0).round() / 10.0;
        Some(Limit { label: label.into(), percent, resets_at: str_of(quota, "resetTime").and_then(iso_ms), severity: severity(percent), ..Limit::default() })
    }).collect()
}

pub(super) fn agy_plan(root: &Value) -> Option<String> {
    let user = root.get("userStatus").filter(|value| value.is_object()).unwrap_or(root);
    user.pointer("/planStatus/planInfo/planName").and_then(Value::as_str).or_else(|| user.pointer("/userTier/name").and_then(Value::as_str)).filter(|name| !name.trim().is_empty()).map(str::to_owned)
}

pub(super) fn agy_auth_prompt(text: &str, allow_json: bool) -> bool {
    if text.trim().is_empty() || (!allow_json && text.trim_start().starts_with('{')) {
        return false;
    }
    let lower = text.to_lowercase();
    ["authentication required", "please visit the url to log in", "waiting for authentication", "paste the authorization code"].iter().any(|phrase| lower.contains(phrase))
}

const AGY_NAMES: &[&str] = &["agy", "language_server", "language-server", "antigravity", "antigravity ide", "language_server_macos", "language_server_macos_arm", "language_server_linux", "language_server_windows_x64", "language_server_linux_x64", "language_server_linux_arm"];

fn agy_running() -> Vec<(&'static str, u16, String)> {
    let mut system = sysinfo::System::new();
    system.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, sysinfo::ProcessRefreshKind::nothing().with_cmd(sysinfo::UpdateKind::Always));
    let mut out = Vec::new();
    for process in system.processes().values() {
        let name = process.name().to_string_lossy().to_lowercase();
        let name = name.trim_end_matches(".exe");
        if !AGY_NAMES.contains(&name) {
            continue;
        }
        let line = process.cmd().iter().map(|arg| { let arg = arg.to_string_lossy(); if arg.contains(' ') { format!("\"{arg}\"") } else { arg.into_owned() } }).collect::<Vec<_>>().join(" ");
        if name != "agy" && !line.to_lowercase().contains("antigravity") {
            continue;
        }
        for endpoint in agy_endpoints(&line) {
            if !out.contains(&endpoint) {
                out.push(endpoint);
            }
        }
    }
    out.truncate(8);
    out
}

/// Asks each running language server on this PC (only 127.0.0.1, with its own CSRF token) for its quota.
async fn agy_from_server(endpoints: &[(&'static str, u16, String)]) -> Option<Provider> {
    // Its HTTPS port has a self-signed certificate; only 127.0.0.1 is ever asked.
    let client = reqwest::Client::builder().no_proxy().danger_accept_invalid_certs(true).redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(3)).build().ok()?;
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    for (scheme, port, csrf) in endpoints {
        if std::time::Instant::now() > deadline {
            break;
        }
        let post = |method: &str| client.post(format!("{scheme}://127.0.0.1:{port}/exa.language_server_pb.LanguageServerService/{method}")).header("X-Codeium-Csrf-Token", csrf.as_str()).header("Connect-Protocol-Version", "1").header("content-type", "application/json").body("{}").send();
        let read = |response: Result<reqwest::Response, reqwest::Error>| async move { serde_json::from_str::<Value>(&response.ok()?.error_for_status().ok()?.text().await.ok()?).ok() };
        let summary = read(post("RetrieveUserQuotaSummary").await).await;
        let mut limits = summary.as_ref().map(agy_limits).unwrap_or_default();
        let status = read(post("GetUserStatus").await).await;
        if limits.is_empty() {
            limits = status.as_ref().map(agy_legacy_limits).unwrap_or_default();
        }
        if !limits.is_empty() {
            let plan = status.as_ref().and_then(agy_plan).unwrap_or_else(|| "Antigravity".into());
            return Some(Provider { id: "antigravity".into(), name: "Antigravity".into(), plan, limits, updated_at: Some(now_ms()), source: "local", ..Provider::default() });
        }
    }
    None
}

fn find_agy() -> Option<PathBuf> {
    which("agy").or_else(|| {
        let mut candidates = vec![home().join(".gemini").join("bin").join(if cfg!(windows) { "agy.exe" } else { "agy" })];
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            candidates.push(PathBuf::from(local).join("agy").join("bin").join("agy.exe"));
        }
        candidates.into_iter().find(|path| path.is_file())
    })
}

/// The agy CLI's /usage: Ok(provider), or Err(true) when it wants a sign-in, Err(false) otherwise.
async fn agy_from_cli(path: &Path) -> Result<Provider, bool> {
    let start = |args: &[&str]| {
        let mut command = command(path);
        command.args(args).env("AGY_CLI_DISABLE_AUTO_UPDATE", "true").env("BROWSER", "false")
            // As if over SSH, so a missing sign-in prints its prompt instead of opening a browser on this PC.
            .env("SSH_CONNECTION", "127.0.0.1 1 127.0.0.1 22").env("SSH_CLIENT", "127.0.0.1 1 22");
        command
    };
    let (ok, version) = run(start(&["--version"]), Duration::from_secs(3)).await.ok_or(false)?;
    if agy_auth_prompt(&version, false) {
        return Err(true);
    }
    let parts: Vec<u32> = version.trim().trim_start_matches('v').split('.').map_while(|part| part.trim().parse().ok()).collect();
    if !ok || parts.len() < 2 || parts < vec![1, 1, 11] {
        return Err(false);
    }
    let (ok, output) = run(start(&["-p", "/usage", "--output-format", "json", "--print-timeout", "15s"]), Duration::from_secs(20)).await.ok_or(false)?;
    if agy_auth_prompt(&output, !ok) {
        return Err(true);
    }
    let root: Value = serde_json::from_str(&output).map_err(|_| false)?;
    let limits = agy_limits(&root);
    if limits.is_empty() {
        return Err(str_of(&root, "status") != Some("SUCCESS") && agy_auth_prompt(&output, true));
    }
    Ok(Provider { id: "antigravity".into(), name: "Antigravity".into(), plan: "Antigravity".into(), limits, updated_at: Some(now_ms()), source: "local", ..Provider::default() })
}

#[derive(Default)]
struct Antigravity {
    provider: Option<Provider>,
    next_at: u64,
    cli_failed_at: u64,
    needs_sign_in: bool,
}

impl Antigravity {
    async fn tick(&mut self, now: u64) {
        if now < self.next_at {
            return;
        }
        let endpoints = tokio::task::spawn_blocking(agy_running).await.unwrap_or_default();
        if let Some(provider) = if endpoints.is_empty() { None } else { agy_from_server(&endpoints).await } {
            self.provider = Some(provider);
            self.cli_failed_at = 0;
            self.needs_sign_in = false;
            self.next_at = now + 60_000;
            return;
        }
        self.next_at = now + 30_000;
        let cli = find_agy();
        match &cli {
            None => { self.cli_failed_at = 0; self.needs_sign_in = false; }
            // A CLI that gave nothing is asked again after 30 minutes.
            Some(path) if self.cli_failed_at == 0 || now.saturating_sub(self.cli_failed_at) >= 30 * 60_000 => match agy_from_cli(path).await {
                Ok(provider) => {
                    self.provider = Some(provider);
                    self.cli_failed_at = 0;
                    self.needs_sign_in = false;
                    self.next_at = now + 60_000;
                    return;
                }
                Err(sign_in) => { self.cli_failed_at = now.max(1); self.needs_sign_in = sign_in; }
            },
            Some(_) => {}
        }
        if endpoints.is_empty() && cli.is_none() {
            self.provider = self.provider.take().filter(|provider| !provider.limits.is_empty()).map(|provider| Provider { error: Some("Antigravity process not running".into()), ..provider });
            return;
        }
        let error = if self.needs_sign_in { "Not signed in to Antigravity CLI" } else { "Could not read local Antigravity quotas" };
        self.provider = Some(match self.provider.take().filter(|provider| !provider.limits.is_empty()) {
            Some(cached) => Provider { error: Some(error.into()), ..cached },
            None => fail("antigravity", "Antigravity", error),
        });
    }
}

// ---------------------------------------------------------------- the schedule

#[derive(Default)]
pub struct Quotas {
    codex: Option<Provider>,
    codex_next: u64,
    live: Option<Provider>,
    live_error: Option<String>,
    live_next: u64,
    live_failures: u32,
    external: Vec<Provider>,
    codexbar_next: u64,
    cost: Option<Overview>,
    cost_next: u64,
    grok: Grok,
    antigravity: Antigravity,
    client: Option<reqwest::Client>,
}

impl Quotas {
    pub async fn tick(&mut self, prefs: &Prefs) {
        let now = now_ms();
        if prefs.quota("codex") && now >= self.codex_next {
            self.codex_next = now + 30_000;
            let root = codex_home().join("sessions");
            self.codex = tokio::task::spawn_blocking(move || codex_local(&root)).await.ok().flatten();
        }
        // Live Codex: every 3 minutes; on failure 2, 4, 8, 16 then 30 minutes. A fresh CodexBar reading stands in.
        if prefs.quota("codex") && prefs.codex_live && now >= self.live_next {
            let fresh_bar = self.external.iter().any(|provider| provider.id == "codex" && provider.error.is_none() && !provider.limits.is_empty() && provider.updated_at.is_some_and(|at| now.saturating_sub(at) <= 600_000));
            if fresh_bar {
                self.live_error = None;
                self.live_next = now + 60_000;
            } else {
                match codex_live().await {
                    Ok(provider) => { self.live = Some(provider); self.live_error = None; self.live_failures = 0; self.live_next = now + 180_000; }
                    Err(error) => {
                        self.live = None;
                        self.live_error = Some(if error.contains("not installed") { error } else { "Live Codex quota unavailable".into() });
                        self.live_failures += 1;
                        self.live_next = now + (120_000u64 << self.live_failures.clamp(1, 5) - 1).min(1_800_000);
                    }
                }
            }
        } else if !prefs.codex_live {
            (self.live, self.live_error, self.live_failures, self.live_next) = (None, None, 0, 0);
        }
        if prefs.quota("codexbar") && now >= self.codexbar_next {
            match which("codexbar") {
                None => {
                    for provider in &mut self.external {
                        provider.error = Some("CodexBar is not installed".into());
                    }
                    self.codexbar_next = now + 180_000;
                }
                Some(path) => {
                    let mut command = command(&path);
                    command.args(["usage", "--json"]);
                    match run(command, Duration::from_secs(25)).await.ok_or_else(|| "CodexBar timed out".to_owned()).and_then(|(ok, text)| parse_codexbar(&text, ok)) {
                        Ok(latest) => { self.external = merge(&self.external, latest, now_ms()); self.codexbar_next = now + 180_000; }
                        Err(_) => {
                            // Last good limits stay; only an empty provider shows the error.
                            for provider in self.external.iter_mut().filter(|provider| provider.limits.is_empty()) {
                                provider.error = Some("CodexBar refresh failed".into());
                            }
                            self.codexbar_next = now + 60_000;
                        }
                    }
                }
            }
        } else if !prefs.quota("codexbar") {
            self.external.clear();
            self.codexbar_next = 0;
        }
        if prefs.cost && now >= self.cost_next {
            let latest = match which("codexbar") {
                Some(path) => {
                    let mut command = command(&path);
                    command.args(["cost", "--days", "30", "--format", "json"]);
                    run(command, Duration::from_secs(25)).await.and_then(|(ok, text)| parse_cost(&text, ok, now).ok().flatten())
                }
                None => None,
            };
            let got = latest.is_some();
            if got {
                self.cost = latest;
            } else if self.cost.as_ref().is_some_and(|cost| now.saturating_sub(cost.updated_at) > 3_600_000) {
                self.cost = None;
            }
            self.cost_next = now + if got { 1_200_000 } else { 300_000 };
        } else if !prefs.cost {
            self.cost = None;
            self.cost_next = 0;
        }
        if prefs.quota("grok") {
            let client = self.client.get_or_insert_with(|| reqwest::Client::builder().timeout(Duration::from_secs(20)).user_agent("Open Dock").build().unwrap_or_default()).clone();
            self.grok.tick(&client, now).await;
        } else {
            self.grok = Grok::default();
        }
        if prefs.quota("antigravity") {
            self.antigravity.tick(now).await;
        } else {
            self.antigravity = Antigravity::default();
        }
    }

    fn codex_view(&self, prefs: &Prefs, now: u64) -> Option<Provider> {
        let external = self.external.iter().find(|provider| provider.id == "codex");
        if !prefs.codex_live {
            return select(self.codex.as_ref(), external, now);
        }
        let fresh = self.live.as_ref().filter(|live| live.error.is_none() && !live.limits.is_empty() && live.updated_at.is_some_and(|at| now.saturating_sub(at) <= 360_000));
        let selected = select(fresh.or(self.codex.as_ref()), external, now);
        if selected.as_ref().is_some_and(|provider| provider.source != "local") {
            return selected;
        }
        let error = self.live_error.clone().or_else(|| (self.live.is_some() && fresh.is_none()).then(|| "Live Codex quota is stale".to_owned()));
        match (error, selected) {
            (None, selected) => selected,
            (Some(error), Some(provider)) if !provider.limits.is_empty() => Some(Provider { error: Some(format!("{error}; showing local session snapshot")), ..provider }),
            (Some(error), Some(provider)) => Some(Provider { error: Some(error), ..provider }),
            (Some(error), None) => Some(fail("codex", "Codex", &error)),
        }
    }

    /// What the phone shows, in a fixed order: Codex, Antigravity, Grok, then CodexBar's other providers.
    pub fn snapshot(&self, prefs: &Prefs, now: u64) -> Vec<Provider> {
        let bar = |id: &str| self.external.iter().find(|provider| provider.id == id);
        let mut list = Vec::new();
        if prefs.quota("codex") || bar("codex").is_some() {
            list.extend(self.codex_view(prefs, now));
        }
        list.extend(select(self.antigravity.provider.as_ref(), bar("antigravity"), now));
        let fresh_bar = bar("grok").is_some_and(|provider| provider.error.is_none() && !provider.limits.is_empty() && provider.updated_at.is_some_and(|at| now.saturating_sub(at) <= FRESH_EXTERNAL_MS));
        // A prepaid-only Grok reading (a balance, no limits) is a reading too.
        let grok = self.grok.provider.as_ref();
        list.extend(if !fresh_bar && grok.is_some_and(|provider| provider.error.is_none() && provider.limits.is_empty() && provider.extra.is_some()) { grok.cloned() } else { select(grok, bar("grok"), now) });
        list.extend(self.external.iter().filter(|provider| !matches!(provider.id.as_str(), "codex" | "antigravity" | "grok")).filter_map(|provider| select(None, Some(provider), now)));
        list.into_iter().map(|provider| rolled(provider, now)).collect()
    }

    pub fn overview(&self, prefs: &Prefs, now: u64) -> Option<Overview> {
        self.cost.clone().filter(|cost| prefs.cost && now.saturating_sub(cost.updated_at) <= 3_600_000)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_log_and_live() {
        let rate = json!({ "primary": { "used_percent": 42.0, "window_minutes": 300, "resets_at": 1_800_000_000 }, "secondary": { "used_percent": 100.0, "window_minutes": 10080, "resets_in_seconds": 60 }, "credits": { "has_credits": true, "balance": "1234.5" }, "plan_type": "pro" });
        let provider = parse_codex(&rate, false, Some(1_000));
        assert_eq!(provider.plan, "Pro");
        assert_eq!(provider.limits[0].label, "5-hour");
        assert_eq!(provider.limits[0].resets_at, Some(1_800_000_000_000));
        assert_eq!(provider.limits[1].resets_at, Some(61_000));
        assert_eq!(provider.limits[1].severity, "critical");
        assert_eq!(provider.extra.as_deref(), Some("Limit reached · Credits: 1,234.5"));
        let live = json!({ "rateLimitsByLimitId": { "codex": { "primary": { "usedPercent": 10, "windowDurationMins": 2880 }, "planType": "team_plus" } }, "ordinaryUsageAllowed": false });
        let provider = parse_codex_live(&live, 5).unwrap();
        assert_eq!((provider.plan.as_str(), provider.limits[0].label.as_str(), provider.source), ("Team plus", "2-day", "codex-app-server"));
        assert_eq!(provider.extra.as_deref(), Some("Limit reached"));
        assert!(parse_codex_live(&json!({}), 5).is_err());
    }

    #[test]
    fn codex_cli_discovery() {
        let dir = std::env::temp_dir().join(format!("od-codexcli-{}", rand::random::<u32>()));
        let vendor = dir.join("node_modules").join("@openai").join("codex").join("vendor").join("x86_64-pc-windows-msvc").join("codex");
        std::fs::create_dir_all(&vendor).unwrap();
        std::fs::write(dir.join("codex.cmd"), "").unwrap();
        // the POSIX script npm writes beside the shim is never picked
        std::fs::write(dir.join("codex"), "").unwrap();
        assert!(find_codex(Some(dir.as_os_str()), true, false).is_none());
        std::fs::write(vendor.join("codex.exe"), "").unwrap();
        assert_eq!(find_codex(Some(dir.as_os_str()), true, false).unwrap().0, vendor.join("codex.exe"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn codexbar_usage_merge_and_select() {
        let text = r#"[{"provider":"cli"},{"provider":"cursor","usage":{"primary":{"usedPercent":81,"windowMinutes":300,"resetsAt":"2099-01-01T00:00:00Z"},"loginMethod":"Pro"},"pace":{"primary":{"deltaPercent":5,"willLastToReset":false}}},{"provider":"copilot","error":{"message":"no session"}}]"#;
        let list = parse_codexbar(text, true).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].name.as_str(), list[0].plan.as_str(), list[0].limits[0].label.as_str(), list[0].limits[0].severity), ("Cursor", "Pro", "5-hour session", "warning"));
        assert_eq!(list[0].limits[0].pace_on_track, Some(false));
        assert_eq!(list[1].error.as_deref(), Some("no session"));
        let now = list[0].updated_at.unwrap();
        let failed = vec![Provider { id: "cursor".into(), error: Some("cookie".into()), source: "codexbar", ..Provider::default() }];
        let merged = merge(&list, failed, now + 1000);
        assert!(merged[0].error.is_none() && !merged[0].limits.is_empty());
        assert_eq!(merged.iter().find(|provider| provider.id == "copilot").unwrap().error.as_deref(), Some("CodexBar omitted this provider"));
        let local = Provider { id: "cursor".into(), limits: vec![Limit { percent: 1.0, ..Limit::default() }], ..Provider::default() };
        assert_eq!(select(Some(&local), Some(&list[0]), now).unwrap().limits[0].percent, 81.0);
        assert_eq!(select(Some(&local), Some(&list[0]), now + FRESH_EXTERNAL_MS + 1).unwrap().limits[0].percent, 1.0);
        assert!(parse_codexbar("[]", false).is_err());
    }

    #[test]
    fn rolled_windows_start_over() {
        let provider = Provider { extra: Some("Limit reached · Credits: 5".into()), limits: vec![Limit { label: "5-hour".into(), percent: 100.0, resets_at: Some(10), window_sec: Some(18000), severity: "critical", ..Limit::default() }], ..Provider::default() };
        let rolled = rolled(provider, 20);
        assert_eq!((rolled.limits[0].percent, rolled.limits[0].resets_at, rolled.limits[0].severity), (0.0, None, "normal"));
        assert_eq!(rolled.extra.as_deref(), Some("Credits: 5"));
    }

    #[test]
    fn codexbar_cost() {
        let text = r#"[{"provider":"claude","last30DaysCostUSD":12.5,"last30DaysTokens":1000,"daily":[{"date":"2026-12-01","totalCost":12.5,"totalTokens":1000,"modelBreakdowns":[{"modelName":"opus","cost":10,"totalTokens":800}]}],"updatedAt":"2026-12-02T00:00:00Z"},{"provider":"codex","last30DaysCostUSD":3,"last30DaysTokens":50},{"provider":"kimi","currencyCode":"cny","last30DaysCostUSD":99,"last30DaysTokens":5}]"#;
        let overview = parse_cost(text, true, 0).unwrap().unwrap();
        assert_eq!((overview.currency_code.as_str(), overview.total_cost, overview.total_tokens, overview.window_days), ("USD", 15.5, 1050, 30));
        assert_eq!(overview.subscriptions[0].name, "Claude");
        assert_eq!(overview.subscriptions.last().unwrap().currency_code, "CNY");
        assert_eq!(overview.top_models[0].model_name, "opus");
        assert_eq!(parse_cost("[]", true, 0).unwrap(), None);
    }

    #[test]
    fn grok_sign_in_and_credits() {
        let now = iso_ms("2026-12-03T00:00:00Z").unwrap();
        let auth = r#"{"https://accounts.x.ai/sign-in":{"key":"legacy","expires_at":"2027-01-01T00:00:00Z"},"https://auth.x.ai::abc":{"key":"tok","expires_at":"2027-01-01T00:00:00Z","auth_mode":"oidc"},"other":{"key":"x"}}"#;
        assert_eq!(grok_auth(auth, now).unwrap(), ("tok".into(), "SuperGrok".into()));
        assert_eq!(grok_auth(r#"{"https://auth.x.ai::a":{"key":"t","expires_at":"2026-12-03T00:00:30Z"}}"#, now), Err(true));
        assert_eq!(grok_auth(r#"{"https://auth.x.ai::a":{"key":"xai-apikey","expires_at":"2027-01-01T00:00:00Z"}}"#, now), Err(false));
        let billing = r#"{"config":{"creditUsagePercent":30,"currentPeriod":{"start":"2026-12-01T00:00:00Z","end":"2026-12-08T00:00:00Z"},"productUsage":[{"product":"GrokBuild","usagePercent":20},{"product":"GrokChat","usagePercent":10}],"prepaidBalance":{"val":1250},"subscriptionTier":"SuperGrok Heavy"}}"#;
        let reading = grok_credits(billing, now).unwrap();
        assert_eq!((reading.percent, reading.label, reading.window_sec), (Some(30.0), "Weekly", Some(7 * 86_400)));
        assert_eq!(reading.extra.as_deref(), Some("Grok Build 20% · Grok Chat 10% · Prepaid $12.50"));
        assert_eq!(reading.tier.as_deref(), Some("SuperGrok Heavy"));
        assert!(grok_credits(r#"{"config":{}}"#, now).is_none());
        let capped = grok_credits(r#"{"config":{"onDemandCap":{"val":200},"onDemandUsed":{"val":50}}}"#, now).unwrap();
        assert_eq!(capped.percent, Some(25.0));
    }

    #[test]
    fn antigravity_parsing() {
        let line = r#"C:\agy\language_server_windows_x64.exe --extension_server_port 5123 --csrf_token "abc def" --https_server_port=6000 --app antigravity"#;
        assert_eq!(agy_endpoints(line), vec![("http", 5123, "abc def".to_owned()), ("https", 6000, "abc def".to_owned())]);
        let usage = json!({ "status": "SUCCESS", "command": { "name": "usage", "data": { "groups": [
            { "displayName": "Claude and GPT", "buckets": [{ "window": "5h", "remaining": { "remainingFraction": 0.25 } }] },
            { "displayName": "Gemini Pro", "buckets": [{ "bucketId": "weekly-x", "remainingFraction": 0.5, "resetTime": "2026-12-08T00:00:00Z" }, { "window": "5h", "remainingFraction": 0.9 }] } ] } } });
        let limits = agy_limits(&usage);
        assert_eq!(limits.iter().map(|limit| limit.label.as_str()).collect::<Vec<_>>(), ["5-hour (Gemini)", "Weekly (Gemini)", "5-hour (Claude/GPT)"]);
        assert_eq!(limits[2].percent, 75.0);
        assert!(agy_limits(&json!({ "status": "FAILED", "command": { "name": "usage" } })).is_empty());
        let status = json!({ "userStatus": { "planStatus": { "planInfo": { "planName": "Pro" } }, "cascadeModelConfigData": { "clientModelConfigs": [{ "label": "Gemini 3", "quotaInfo": { "remainingFraction": 0.1 } }] } } });
        assert_eq!(agy_plan(&status).as_deref(), Some("Pro"));
        assert_eq!(agy_legacy_limits(&status)[0].severity, "warning");
        assert!(agy_auth_prompt("Please visit the URL to log in", false));
        assert!(!agy_auth_prompt("{\"x\":\"Authentication required\"}", false));
    }
}
