//! GitHub: your pull requests, reviews asked of you and unread notifications through the GitHub CLI (gh) every 3
//! minutes; a repository's workflows and recent runs, with Run for a tile that allows control; and star counts of
//! public repositories from api.github.com (no sign-in), with the change since yesterday and over a week.
use std::collections::BTreeMap;
use std::time::Duration;

use serde_json::{json, Value};

use super::{clip, data_path, lines, now_ms, publish, run_tool, Ctx};

const QUERY: &str = "query { viewer { login pullRequests(states: OPEN, first: 8, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { number title isDraft reviewDecision updatedAt repository { nameWithOwner } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } } } search(query: \"is:pr is:open archived:false review-requested:@me\", type: ISSUE, first: 8) { nodes { ... on PullRequest { number title isDraft updatedAt author { login } repository { nameWithOwner } } } } }";

fn str_at<'a>(value: &'a Value, path: &[&str]) -> Option<&'a str> {
    path.iter().try_fold(value, |value, key| value.get(key)).and_then(Value::as_str)
}

fn pr(node: &Value, author: Option<&str>, ci: Option<&str>, review: Option<&str>) -> Value {
    json!({
        "repo": str_at(node, &["repository", "nameWithOwner"]).unwrap_or_default(),
        "number": node.get("number").and_then(Value::as_u64).unwrap_or(0),
        "title": clip(node.get("title").and_then(Value::as_str).unwrap_or_default(), 200),
        "author": author,
        "draft": node.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
        "review": review,
        "ci": ci,
        "updated": str_at(node, &["updatedAt"]).unwrap_or_default(),
    })
}

/// The GraphQL answer as the tile gets it: {user, mine: [...], reviews: [...]}.
pub fn parse_prs(answer: &Value) -> Option<Value> {
    let data = answer.get("data")?;
    let viewer = data.get("viewer")?;
    let mine: Vec<Value> = viewer.pointer("/pullRequests/nodes")?.as_array()?.iter().map(|node| {
        let ci = node.pointer("/commits/nodes/0/commit/statusCheckRollup/state").and_then(Value::as_str);
        pr(node, None, ci, node.get("reviewDecision").and_then(Value::as_str))
    }).collect();
    let reviews: Vec<Value> = data.pointer("/search/nodes").and_then(Value::as_array).map(|nodes| {
        nodes.iter().filter(|node| node.get("number").is_some()).map(|node| pr(node, str_at(node, &["author", "login"]), None, None)).collect()
    }).unwrap_or_default();
    Some(json!({ "user": viewer.get("login"), "mine": mine, "reviews": reviews }))
}

/// A repository as `owner/name` (also pasted as a github.com link), or None.
pub fn repo_name(text: &str) -> Option<String> {
    let mut text = text.trim().trim_end_matches('/');
    for prefix in ["https://github.com/", "http://github.com/", "github.com/"] {
        if let Some(rest) = text.strip_prefix(prefix) {
            text = rest;
        }
    }
    let text = text.strip_suffix(".git").unwrap_or(text);
    let (owner, name) = text.split_once('/')?;
    let part_ok = |part: &str| !part.is_empty() && part.len() <= 100 && part != "." && part != ".." && part.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    (part_ok(owner) && part_ok(name) && !owner.contains('.')).then(|| format!("{owner}/{name}"))
}

/// A workflow file name gh can run (`ci.yml`), or a workflow id.
fn workflow_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 100 && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

async fn gh(args: &[&str]) -> Result<Value, String> {
    let text = run_tool("gh", args, Duration::from_secs(20)).await.map_err(|error| if error == "missing" { "Install the GitHub CLI (gh) and run gh auth login".to_owned() } else { clip(&error, 120) })?;
    serde_json::from_str(&text).map_err(|_| "GitHub sent an answer Open Dock can't read".to_owned())
}

async fn workflows(repo: &str) -> Value {
    let list = gh(&["workflow", "list", "--repo", repo, "--json", "name,path,state", "--limit", "12"]).await;
    let runs = gh(&["run", "list", "--repo", repo, "--json", "databaseId,workflowName,displayTitle,status,conclusion,headBranch,createdAt,event", "--limit", "8"]).await;
    match (list, runs) {
        (Ok(list), Ok(runs)) => json!({ "repo": repo, "workflows": list.as_array().map(|items| items.iter().map(|item| json!({
            "name": item.get("name"), "file": item.get("path").and_then(Value::as_str).and_then(|path| path.rsplit('/').next()), "active": item.get("state").and_then(Value::as_str) == Some("active"),
        })).collect::<Vec<_>>()), "runs": runs }),
        (Err(error), _) | (_, Err(error)) => json!({ "repo": repo, "error": error }),
    }
}

pub async fn run(mut ctx: Ctx) {
    let mut last: Option<u64> = None;
    let mut status: Option<String> = None;
    loop {
        let tiles = ctx.tiles();
        if last.is_none_or(|at| now_ms() - at >= 180_000) {
            let mut out = match gh(&["api", "graphql", "-f", &format!("query={QUERY}")]).await {
                Ok(answer) => parse_prs(&answer).unwrap_or_else(|| json!({ "error": "GitHub sent an answer Open Dock can't read" })),
                Err(error) => json!({ "error": error }),
            };
            if out.get("error").is_none() {
                out["notifications"] = gh(&["api", "notifications?per_page=50"]).await.ok().and_then(|list| list.as_array().map(Vec::len)).unwrap_or(0).into();
            }
            let mut repos = BTreeMap::new();
            for repo in tiles.iter().filter(|tile| tile.style == "workflows").flat_map(|tile| lines(&tile.target)).filter_map(|line| repo_name(&line)).take(4) {
                repos.insert(repo.clone(), workflows(&repo).await);
            }
            out["workflowRepos"] = json!(repos);
            out["updated"] = now_ms().into();
            out["status"] = status.clone().into();
            publish("github", out);
            last = Some(now_ms());
        }
        if let Some(action) = ctx.sleep(Duration::from_secs(10)).await {
            // Run a workflow: "owner/repo:file.yml", on a workflows tile with control that lists the repository.
            let Some((repo, file)) = action.id.as_deref().and_then(|id| id.split_once(':')) else { continue };
            let Some(repo) = repo_name(repo) else { continue };
            if action.action != "run" || !workflow_ok(file) || !super::allowed(&ctx.tiles(), "github", Some(&repo)) {
                continue;
            }
            status = Some(match run_tool("gh", &["workflow", "run", file, "--repo", &repo], Duration::from_secs(20)).await {
                Ok(_) => format!("Started {file}"),
                Err(_) => format!("GitHub refused {file}; check gh's account on the PC"),
            });
            last = None;
        }
    }
}

// --- Stars -------------------------------------------------------------------------------------------------------

const MAX_REPOS: usize = 8;
const HISTORY_DAYS: u64 = 15;

// shortcut: days are UTC days, not local ones; switch to local days if "today" reads wrong far from UTC.
fn day() -> u64 {
    now_ms() / 86_400_000
}

type History = BTreeMap<String, BTreeMap<u64, u64>>;

/// The change since yesterday's count, and since the newest count at least 7 days old (with how many days ago).
pub fn changes(days: &BTreeMap<u64, u64>, today: u64, stars: u64) -> (Option<i64>, Option<i64>, Option<u64>) {
    let day = days.get(&(today - 1)).map(|old| stars as i64 - *old as i64);
    let week = days.range(..=today.saturating_sub(7)).next_back().map(|(when, old)| (stars as i64 - *old as i64, today - when));
    (day, week.map(|(delta, _)| delta), week.map(|(_, ago)| ago))
}

fn record(history: &mut History, repo: &str, today: u64, stars: u64) {
    history.entry(repo.to_owned()).or_default().insert(today, stars);
    for days in history.values_mut() {
        days.retain(|when, _| today - when <= HISTORY_DAYS);
    }
    history.retain(|_, days| !days.is_empty());
}

pub async fn run_stars(mut ctx: Ctx) {
    let path = data_path(&ctx.state, "github-stars.json");
    let mut history: History = path.as_ref().and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    // repo -> (stars, error, next read at)
    let mut read: BTreeMap<String, (Option<u64>, Option<&'static str>, u64, u64)> = BTreeMap::new();
    loop {
        let mut wanted: Vec<String> = Vec::new();
        for repo in ctx.tiles().iter().flat_map(|tile| lines(&tile.target)) {
            match repo_name(&repo) {
                Some(repo) if !wanted.iter().any(|known| known.eq_ignore_ascii_case(&repo)) => wanted.push(repo),
                _ => {}
            }
        }
        let now = now_ms();
        for repo in wanted.iter().take(MAX_REPOS) {
            let entry = read.entry(repo.clone()).or_insert((None, None, 0, 0));
            if entry.2 > now {
                continue;
            }
            // 8 repositories every 20 minutes stays well under GitHub's 60 requests an hour without a token.
            let request = super::http().get(format!("https://api.github.com/repos/{repo}")).header("Accept", "application/vnd.github+json");
            match super::fetch_json(request).await {
                Ok(answer) if answer.get("private") == Some(&Value::Bool(false)) => {
                    if let Some(stars) = answer.get("stargazers_count").and_then(Value::as_u64) {
                        *entry = (Some(stars), None, now + 20 * 60_000, 0);
                        record(&mut history, repo, day(), stars);
                        if let Some(path) = &path {
                            let _ = std::fs::write(path, serde_json::to_vec(&history).unwrap_or_default());
                        }
                    }
                }
                Ok(_) => *entry = (None, Some("notFound"), now + 20 * 60_000, 0),
                Err(kind) => {
                    let failures = entry.3 + 1;
                    let wait = if kind == "rateLimited" { 15 * 60_000 } else { (60_000u64 << failures.min(5)).min(20 * 60_000) };
                    *entry = (entry.0, Some(kind), now + wait, failures);
                }
            }
        }
        let repos: Vec<Value> = wanted.iter().enumerate().map(|(index, repo)| {
            if index >= MAX_REPOS {
                return json!({ "repo": repo, "error": "tooMany" });
            }
            let (stars, error, _, _) = read.get(repo).cloned().unwrap_or((None, None, 0, 0));
            let (today, week, week_days) = stars.and_then(|stars| history.get(repo).map(|days| changes(days, day(), stars))).unwrap_or((None, None, None));
            json!({ "repo": repo, "stars": stars, "today": today, "week": week, "weekDays": week_days, "error": error })
        }).collect();
        publish("github_stars", json!({ "repos": repos }));
        ctx.sleep(Duration::from_secs(30)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_pull_requests() {
        let answer: Value = serde_json::from_str(r#"{"data":{"viewer":{"login":"ada","pullRequests":{"nodes":[
            {"number":7,"title":"Fix it","isDraft":false,"reviewDecision":"APPROVED","updatedAt":"2026-12-01T10:00:00Z","repository":{"nameWithOwner":"ada/x"},
             "commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"SUCCESS"}}}]}},
            {"number":8,"title":"Draft","isDraft":true,"reviewDecision":null,"updatedAt":"2026-12-01T10:00:00Z","repository":{"nameWithOwner":"ada/y"},
             "commits":{"nodes":[{"commit":{"statusCheckRollup":null}}]}}]}},
            "search":{"nodes":[{"number":3,"title":"Review me","isDraft":false,"updatedAt":"2026-12-02T10:00:00Z","author":{"login":"bob"},"repository":{"nameWithOwner":"bob/z"}},{}]}}}"#).unwrap();
        let out = parse_prs(&answer).unwrap();
        assert_eq!(out["user"], "ada");
        assert_eq!(out["mine"][0]["ci"], "SUCCESS");
        assert_eq!(out["mine"][0]["review"], "APPROVED");
        assert_eq!(out["mine"][1]["ci"], Value::Null);
        assert_eq!(out["mine"][1]["draft"], true);
        assert_eq!(out["reviews"].as_array().unwrap().len(), 1);
        assert_eq!(out["reviews"][0]["author"], "bob");
        assert!(parse_prs(&json!({"errors": []})).is_none());
    }

    #[test]
    fn repository_names() {
        assert_eq!(repo_name("https://github.com/ersinkoc/phonebox/").as_deref(), Some("ersinkoc/phonebox"));
        assert_eq!(repo_name(" tauri-apps/tauri.git ").as_deref(), Some("tauri-apps/tauri"));
        assert_eq!(repo_name("a/.."), None);
        assert_eq!(repo_name("a/b/c"), None);
        assert_eq!(repo_name("no-slash"), None);
        assert_eq!(repo_name("a/b?x=1"), None);
        assert!(workflow_ok("ci.yml") && !workflow_ok("../x") && !workflow_ok("a b"));
    }

    #[test]
    fn star_changes() {
        let mut history = History::new();
        record(&mut history, "a/b", 100, 50);
        record(&mut history, "a/b", 107, 60);
        record(&mut history, "a/b", 109, 70);
        let days = &history["a/b"];
        assert_eq!(changes(days, 110, 75), (Some(5), Some(25), Some(10)));
        assert_eq!(changes(days, 108, 61), (Some(1), Some(11), Some(8)));
        record(&mut history, "a/b", 130, 80);
        assert_eq!(history["a/b"].len(), 1, "counts older than 15 days go");
    }
}
