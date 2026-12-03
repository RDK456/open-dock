//! Slack: your unread mentions and direct messages, with the user token of your own Slack app (search:read,
//! channels/groups/im/mpim:read, users:read). Each minute: two searches, up to 10 name lookups and 20 read marks.
//! The phone gets the kind, sender and conversation names, and the text only when "Show message text" is on.
use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{clip, now_ms, publish, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    /// xoxp-… user token.
    pub token: String,
    pub show_text: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub channel: String,
    pub ts: f64,
    pub kind: &'static str,
    pub user: Option<String>,
    pub conversation: Option<String>,
    pub text: String,
}

/// One search match as an item; None for your own messages and anything malformed.
pub fn item(found: &Value, me: &str) -> Option<Item> {
    let channel = found.pointer("/channel/id")?.as_str()?.to_owned();
    let ts: f64 = found["ts"].as_str()?.parse().ok()?;
    let user = found["user"].as_str().map(str::to_owned);
    if user.as_deref() == Some(me) {
        return None;
    }
    let im = found.pointer("/channel/is_im") == Some(&Value::Bool(true)) || found["type"] == "im";
    let mpim = found.pointer("/channel/is_mpim") == Some(&Value::Bool(true));
    let name = found.pointer("/channel/name").and_then(Value::as_str).map(|name| clip(name, 60));
    Some(Item {
        channel,
        ts,
        kind: if im || mpim { "dm" } else { "mention" },
        user,
        conversation: if im { None } else if mpim { Some(name.unwrap_or_else(|| "group".into()).trim_start_matches("mpdm-").replace("--", ", ").trim_end_matches("-1").to_owned()) } else { Some(format!("#{}", name.unwrap_or_default())) },
        text: found["text"].as_str().unwrap_or_default().to_owned(),
    })
}

/// Slack's markup as plain text: <@U123> to a name, <#C1|general> to #general, <https://x|label> to the label.
pub fn plain(text: &str, names: &HashMap<String, String>) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find('<') {
        out.push_str(&rest[..start]);
        let Some(end) = rest[start..].find('>') else {
            rest = "";
            break;
        };
        let inner = &rest[start + 1..start + end];
        let (target, label) = inner.split_once('|').map_or((inner, None), |(target, label)| (target, Some(label)));
        out.push_str(&match target.chars().next() {
            Some('@') => format!("@{}", label.map(str::to_owned).or_else(|| names.get(&target[1..]).cloned()).unwrap_or_else(|| "someone".into())),
            Some('#') => format!("#{}", label.unwrap_or("channel")),
            Some('!') => format!("@{}", target[1..].split('^').next().unwrap_or_default()),
            _ => label.unwrap_or(target).to_owned(),
        });
        rest = &rest[start + end + 1..];
    }
    out.push_str(rest);
    clip(&out.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">"), 300)
}

async fn call(method: &str, query: &[(&str, &str)], token: &str) -> Result<Value, String> {
    let query: String = query.iter().map(|(key, value)| format!("{key}={}", value.bytes().map(|byte| if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) { (byte as char).to_string() } else { format!("%{byte:02X}") }).collect::<String>())).collect::<Vec<_>>().join("&");
    let answer = super::fetch_json(super::http().get(format!("https://slack.com/api/{method}?{query}")).header("Authorization", format!("Bearer {token}"))).await.map_err(str::to_owned)?;
    if answer["ok"] != true {
        return Err(answer["error"].as_str().unwrap_or("error").to_owned());
    }
    Ok(answer)
}

pub async fn run(mut ctx: Ctx) {
    let settings = ctx.config.slack.clone();
    let token = settings.token.trim().to_owned();
    if !token.starts_with("xox") {
        publish("slack", json!({ "connected": false, "error": "Add a Slack user token in Settings › Services" }));
        return std::future::pending().await;
    }
    let mut me: Option<(String, String)> = None;
    let mut names: HashMap<String, String> = HashMap::new();
    let mut read_marks: HashMap<String, (f64, u64)> = HashMap::new();
    loop {
        let poll = async {
            if me.is_none() {
                let auth = call("auth.test", &[], &token).await?;
                me = Some((auth["user_id"].as_str().unwrap_or_default().to_owned(), auth["user"].as_str().unwrap_or_default().to_owned()));
            }
            let (my_id, _) = me.clone().unwrap_or_default();
            let mut found: Vec<Item> = Vec::new();
            let mut capped = false;
            for query in ["to:me".to_owned(), format!("<@{my_id}>")] {
                let answer = call("search.messages", &[("query", &query), ("sort", "timestamp"), ("sort_dir", "desc"), ("count", "50")], &token).await?;
                let matches = answer.pointer("/messages/matches").and_then(Value::as_array).cloned().unwrap_or_default();
                capped |= matches.len() >= 50;
                for item in matches.iter().filter_map(|found| item(found, &my_id)) {
                    if !found.iter().any(|known| known.channel == item.channel && known.ts == item.ts) {
                        found.push(item);
                    }
                }
            }
            // Read marks: the conversations least recently checked first, 20 a poll; each kept 10 minutes.
            let mut channels: Vec<&str> = found.iter().map(|item| item.channel.as_str()).collect();
            channels.dedup();
            channels.sort_by_key(|channel| read_marks.get(*channel).map_or(0, |mark| mark.1));
            for channel in channels.into_iter().filter(|channel| read_marks.get(*channel).is_none_or(|mark| now_ms() - mark.1 > 600_000)).take(20).map(str::to_owned).collect::<Vec<_>>() {
                if let Ok(info) = call("conversations.info", &[("channel", &channel)], &token).await {
                    let mark = info.pointer("/channel/last_read").and_then(Value::as_str).and_then(|ts| ts.parse().ok()).unwrap_or(0.0);
                    read_marks.insert(channel, (mark, now_ms()));
                }
            }
            let unread: Vec<Item> = found.into_iter().filter(|item| read_marks.get(&item.channel).is_none_or(|mark| item.ts > mark.0)).collect();
            for user in unread.iter().filter_map(|item| item.user.clone()).filter(|user| !names.contains_key(user)).take(10).collect::<Vec<_>>() {
                if let Ok(info) = call("users.info", &[("user", &user)], &token).await {
                    let profile = &info["user"];
                    let name = [profile.pointer("/profile/display_name"), profile.get("real_name"), profile.get("name")].into_iter().flatten().filter_map(Value::as_str).find(|name| !name.trim().is_empty()).unwrap_or("…");
                    names.insert(user, clip(name, 40));
                }
            }
            let items: Vec<Value> = unread.iter().take(30).map(|item| {
                let sender = item.user.as_ref().and_then(|user| names.get(user)).cloned().unwrap_or_else(|| "…".into());
                json!({ "kind": item.kind, "sender": sender, "conversation": item.conversation.clone().unwrap_or_else(|| sender.clone()), "at": (item.ts * 1000.0) as u64, "text": settings.show_text.then(|| plain(&item.text, &names)) })
            }).collect();
            Ok::<Value, String>(json!({ "connected": true, "count": unread.len(), "capped": capped, "items": items, "updated": now_ms() }))
        };
        let out = poll.await.unwrap_or_else(|error| {
            let shown = match error.as_str() {
                "invalid_auth" | "not_authed" | "token_revoked" | "auth" => "Slack refused the token",
                "missing_scope" => "The Slack token lacks search:read or another scope",
                "rateLimited" | "ratelimited" => "Slack asks to wait a little",
                _ => "Couldn't reach Slack",
            };
            json!({ "connected": false, "error": shown, "updated": now_ms() })
        });
        publish("slack", out);
        if ctx.sleep(Duration::from_secs(60)).await.is_some_and(|action| action.action == "refresh") {
            read_marks.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_matches() {
        let dm = json!({ "ts": "1700000000.000100", "user": "U2", "type": "im", "channel": { "id": "D1", "is_im": true }, "text": "hi" });
        let item = item(&dm, "U1").unwrap();
        assert_eq!(item.kind, "dm");
        assert_eq!(item.conversation, None);
        let mention = json!({ "ts": "1700000001.0", "user": "U3", "channel": { "id": "C1", "name": "general" }, "text": "hey <@U1>" });
        assert_eq!(super::item(&mention, "U1").unwrap().conversation.as_deref(), Some("#general"));
        let mine = json!({ "ts": "1.0", "user": "U1", "channel": { "id": "C1" } });
        assert!(super::item(&mine, "U1").is_none());
        let group = json!({ "ts": "1.0", "user": "U2", "channel": { "id": "G1", "is_mpim": true, "name": "mpdm-ada--bob-1" } });
        assert_eq!(super::item(&group, "U1").unwrap().conversation.as_deref(), Some("ada, bob"));
    }

    #[test]
    fn plain_text() {
        let names: HashMap<String, String> = [("U1".to_owned(), "Ada".to_owned())].into();
        assert_eq!(plain("hey <@U1> see <#C1|general> and <https://x.y|docs> &amp; <!here>", &names), "hey @Ada see #general and docs & @here");
        assert_eq!(plain("<@U9> broken <", &names), "@someone broken");
    }
}
