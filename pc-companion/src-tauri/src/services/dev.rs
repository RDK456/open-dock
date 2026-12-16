//! Dev tile: servers listening on this PC (hold to stop one) and git repositories (hold to push one).

use std::time::Duration;

use serde_json::{json, Value};

use super::{clip, lines, publish, run_tool, Ctx};

/// Programs a developer starts and stops all day. Anything else that listens on a port is never offered.
const RUNTIMES: [&str; 12] = ["node", "bun", "deno", "python", "pythonw", "ruby", "php", "java", "dotnet", "go", "vite", "hugo"];

/// (port, pid, program) for each dev server, from `netstat -ano -p tcp` and `tasklist /fo csv /nh`.
fn servers(netstat: &str, tasks: &str) -> Vec<(u16, u32, String)> {
    let names: std::collections::HashMap<u32, String> = tasks.lines().filter_map(|line| {
        let mut fields = line.trim().trim_matches('"').split("\",\"");
        let name = fields.next()?.to_lowercase();
        Some((fields.next()?.parse().ok()?, name.trim_end_matches(".exe").to_owned()))
    }).collect();
    let mut found: Vec<(u16, u32, String)> = netstat.lines().filter_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        let ["TCP", local, _, "LISTENING", pid] = fields[..] else { return None };
        let pid: u32 = pid.parse().ok()?;
        let name = names.get(&pid).filter(|name| RUNTIMES.contains(&name.as_str()))?;
        Some((local.rsplit(':').next()?.parse().ok()?, pid, name.clone()))
    }).collect();
    found.sort();
    found.dedup();
    found
}

/// (branch, commits not pushed, files changed) from `git status --porcelain --branch`.
fn branch_state(status: &str) -> (String, u32, usize) {
    let head = status.lines().next().unwrap_or_default().trim_start_matches("## ");
    let branch = head.split("...").next().unwrap_or_default().split(' ').next().unwrap_or_default().to_owned();
    let ahead = head.split_once("ahead ").and_then(|(_, rest)| rest.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()).unwrap_or(0);
    (branch, ahead, status.lines().skip(1).filter(|line| !line.is_empty()).count())
}

const WAIT: Duration = Duration::from_secs(15);

async fn state(ctx: &Ctx, error: &Option<String>) -> Value {
    let found = match run_tool("netstat", &["-ano", "-p", "tcp"], WAIT).await {
        Ok(netstat) => servers(&netstat, &run_tool("tasklist", &["/fo", "csv", "/nh"], WAIT).await.unwrap_or_default()),
        Err(_) => Vec::new(),
    };
    let mut folders: Vec<String> = ctx.tiles().iter().filter(|tile| tile.face == "dev").flat_map(|tile| lines(&tile.target)).collect();
    folders.sort();
    folders.dedup();
    folders.truncate(12);
    let mut repos = Vec::new();
    for folder in folders {
        if !std::path::Path::new(&folder).is_absolute() {
            continue;
        }
        if let Ok(status) = run_tool("git", &["--no-optional-locks", "-C", &folder, "status", "--porcelain", "--branch"], WAIT).await {
            let (branch, ahead, changed) = branch_state(&status);
            let name = folder.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or_default().to_owned();
            repos.push(json!({ "id": folder, "name": name, "branch": clip(&branch, 80), "ahead": ahead, "changed": changed }));
        }
    }
    let ports: Vec<Value> = found.into_iter().map(|(port, pid, program)| json!({ "id": pid.to_string(), "port": port, "program": program })).collect();
    json!({ "ports": ports, "repos": repos, "error": error })
}

fn listed(snapshot: &Value, list: &str, id: &str) -> bool {
    snapshot[list].as_array().is_some_and(|items| items.iter().any(|item| item["id"].as_str() == Some(id)))
}

pub async fn run(mut ctx: Ctx) {
    let mut error: Option<String> = None;
    loop {
        let snapshot = state(&ctx, &error).await;
        publish("dev", snapshot.clone());
        if let Some(action) = ctx.sleep(Duration::from_secs(8)).await {
            let id = action.id.unwrap_or_default();
            // Only a server or a repository the tile just showed.
            let result = match action.action.as_str() {
                "kill" if listed(&snapshot, "ports", &id) => Some(run_tool("taskkill", &["/PID", &id, "/T", "/F"], WAIT).await),
                "push" if listed(&snapshot, "repos", &id) => Some(run_tool("git", &["-C", &id, "push"], Duration::from_secs(90)).await),
                _ => None,
            };
            if let Some(result) = result {
                error = result.err().map(|failure| clip(&failure, 160));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_dev_servers_and_nothing_else() {
        let netstat = "  Proto  Local Address          Foreign Address        State           PID\r
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1000\r
  TCP    0.0.0.0:5173           0.0.0.0:0              LISTENING       4242\r
  TCP    [::]:5173              [::]:0                 LISTENING       4242\r
  TCP    127.0.0.1:8000         0.0.0.0:0              LISTENING       5151\r
  TCP    127.0.0.1:6463         0.0.0.0:0              LISTENING       7777\r
  TCP    10.0.0.2:51000         1.2.3.4:443            ESTABLISHED     4242\r
";
        let tasks = "\"svchost.exe\",\"1000\",\"Services\",\"0\",\"9,000 K\"\r
\"node.exe\",\"4242\",\"Console\",\"1\",\"90,000 K\"\r
\"python.exe\",\"5151\",\"Console\",\"1\",\"40,000 K\"\r
\"Discord.exe\",\"7777\",\"Console\",\"1\",\"400,000 K\"\r
";
        assert_eq!(servers(netstat, tasks), vec![(5173, 4242, "node".to_owned()), (8000, 5151, "python".to_owned())]);
    }

    #[test]
    fn reads_branch_and_commits_waiting_to_be_pushed() {
        assert_eq!(branch_state("## main...origin/main [ahead 3, behind 1]\n M a.txt\n"), ("main".to_owned(), 3, 1));
        assert_eq!(branch_state("## dev...origin/dev\n"), ("dev".to_owned(), 0, 0));
        assert_eq!(branch_state("## scratch\n?? x\n?? y\n"), ("scratch".to_owned(), 0, 2));
    }
}
