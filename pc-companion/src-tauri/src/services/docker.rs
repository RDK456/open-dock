//! Docker (or Podman) containers: `ps -a` every 5 s and `stats` every 15 s while a tile shows them. Start, stop and
//! restart only for a tile with control on, and only containers the last list had.
use std::collections::HashMap;
use std::time::Duration;

use serde_json::{json, Value};

use super::{clip, now_ms, publish, run_tool, Ctx};

/// docker's `--format "{{json .}}"` prints one object a line; podman's `--format json` one array.
fn objects(raw: &str) -> Vec<Value> {
    let raw = raw.trim();
    if raw.starts_with('[') {
        return serde_json::from_str::<Vec<Value>>(raw).unwrap_or_default();
    }
    raw.lines().filter_map(|line| serde_json::from_str(line.trim()).ok()).collect()
}

fn text<'a>(item: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| match item.get(key) {
        Some(Value::String(text)) if !text.is_empty() => Some(text.as_str()),
        Some(Value::Array(list)) => list.first().and_then(Value::as_str),
        _ => None,
    })
}

fn short(id: &str) -> String {
    id.chars().take(12).collect()
}

/// Short id -> (CPU %, memory used) from `stats --no-stream`.
pub fn parse_stats(raw: &str) -> HashMap<String, (f64, String)> {
    objects(raw).iter().filter_map(|item| {
        let id = short(text(item, &["ID", "id", "ContainerID", "Container"])?);
        let cpu = text(item, &["CPUPerc", "cpu_percent"]).and_then(|cpu| cpu.trim_end_matches('%').trim().parse().ok()).or_else(|| item.get("CPU").and_then(Value::as_f64)).unwrap_or(0.0);
        let mem = text(item, &["MemUsage", "mem_usage"]).map(|mem| mem.split('/').next().unwrap_or_default().trim().to_owned()).filter(|mem| mem != "--" && mem != "0B").unwrap_or_default();
        Some((id, (cpu, mem)))
    }).collect()
}

/// The containers, running first, then by name; Podman's pod infra containers left out.
pub fn parse_containers(raw: &str, stats: &HashMap<String, (f64, String)>) -> Vec<Value> {
    let mut list: Vec<Value> = objects(raw).iter().filter(|item| item.get("IsInfra") != Some(&Value::Bool(true))).filter_map(|item| {
        let id = short(text(item, &["ID", "Id", "id"])?);
        let name = text(item, &["Names", "Name"]).unwrap_or(&id).trim_start_matches('/').to_owned();
        let image = text(item, &["Image"]).unwrap_or_default();
        let image = image.split('@').next().unwrap_or_default().trim_start_matches("docker.io/").trim_start_matches("library/");
        let state = text(item, &["State"]).unwrap_or_default().to_lowercase();
        let health = text(item, &["HealthStatus", "Health"]).filter(|health| !health.eq_ignore_ascii_case("none"));
        let project = text(item, &["Labels"]).and_then(|labels| labels.split(',').find_map(|label| label.strip_prefix("com.docker.compose.project="))).or_else(|| item.pointer("/Labels/com.docker.compose.project").and_then(Value::as_str));
        let stat = stats.get(&id);
        Some(json!({
            "id": id, "name": clip(&name, 80), "image": clip(image, 80), "state": state, "status": clip(text(item, &["Status"]).unwrap_or(&state), 80),
            "health": health, "project": project, "cpu": stat.map(|stat| stat.0), "mem": stat.map(|stat| stat.1.clone()).filter(|mem| !mem.is_empty()),
        }))
    }).collect();
    list.sort_by_key(|item| (item["state"] != "running", item["name"].as_str().unwrap_or_default().to_lowercase()));
    list
}

pub async fn run(mut ctx: Ctx) {
    let mut cli = "docker";
    let mut stats = HashMap::new();
    let mut stats_at = 0;
    let mut error: Option<String> = None;
    loop {
        let format = if cli == "podman" { "json" } else { "{{json .}}" };
        let containers = match run_tool(cli, &["ps", "-a", "--format", format], Duration::from_secs(20)).await {
            Ok(raw) => {
                if now_ms() - stats_at > 15_000 {
                    stats_at = now_ms();
                    if let Ok(raw) = run_tool(cli, &["stats", "--no-stream", "--format", format], Duration::from_secs(20)).await {
                        stats = parse_stats(&raw);
                    }
                }
                let list = parse_containers(&raw, &stats);
                json!({ "available": true, "containers": list, "error": error, "updated": now_ms() })
            }
            Err(failure) if failure == "missing" && cli == "docker" => {
                cli = "podman";
                continue;
            }
            Err(failure) => json!({ "available": false, "error": if failure == "missing" { "Docker isn't installed on the PC".to_owned() } else { clip(&failure, 120) }, "containers": [] }),
        };
        publish("docker", containers.clone());
        if let Some(action) = ctx.sleep(Duration::from_secs(5)).await {
            let known = containers["containers"].as_array().is_some_and(|list| list.iter().any(|item| item["id"].as_str() == action.id.as_deref()));
            if ["start", "stop", "restart"].contains(&action.action.as_str()) && known {
                let id = action.id.unwrap_or_default();
                error = run_tool(cli, &[action.action.as_str(), id.as_str()], Duration::from_secs(30)).await.err().map(|failure| clip(&failure, 120));
                stats_at = 0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_docker_lines_and_podman_arrays() {
        let stats = parse_stats("{\"ID\":\"0123456789abcdef\",\"CPUPerc\":\"1.50%\",\"MemUsage\":\"20MiB / 1GiB\"}\n{\"ID\":\"bbb\",\"CPUPerc\":\"0%\",\"MemUsage\":\"-- / --\"}");
        assert_eq!(stats["0123456789ab"], (1.5, "20MiB".to_owned()));
        assert_eq!(stats["bbb"].1, "");
        let docker = "{\"ID\":\"0123456789abcdef\",\"Names\":\"web\",\"Image\":\"docker.io/library/nginx:1\",\"State\":\"running\",\"Status\":\"Up 2 hours (healthy)\",\"Labels\":\"a=b,com.docker.compose.project=site\"}\n{\"ID\":\"ccc\",\"Names\":\"db\",\"Image\":\"postgres\",\"State\":\"exited\",\"Status\":\"Exited (0)\"}\nnot json";
        let list = parse_containers(docker, &stats);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["name"], "web");
        assert_eq!(list[0]["image"], "nginx:1");
        assert_eq!(list[0]["project"], "site");
        assert_eq!(list[0]["cpu"], 1.5);
        assert_eq!(list[1]["state"], "exited");
        let podman = r#"[{"Id":"ddd","Names":["/app"],"Image":"quay.io/x/app","State":"Running","Status":"","IsInfra":false},{"Id":"eee","Names":["infra"],"IsInfra":true}]"#;
        let list = parse_containers(podman, &HashMap::new());
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["name"], "app");
        assert_eq!(list[0]["state"], "running");
        assert_eq!(list[0]["status"], "running");
    }
}
