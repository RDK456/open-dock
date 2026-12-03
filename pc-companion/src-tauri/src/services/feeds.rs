//! RSS and Atom feeds set up on the PC (private feeds carry keys in their addresses, so they stay here). Each one is
//! read at most every 15 minutes while a tile shows feeds; the phone gets titles, the feed's name and times, and a
//! tile with control on opens an article in this PC's browser by its id.
use std::collections::HashMap;
use std::time::Duration;

use quick_xml::events::Event;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::Digest;

use super::{clip, lines, now_ms, publish, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Feed {
    pub name: String,
    pub url: String,
    pub category: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub feeds: Vec<Feed>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub title: String,
    pub link: Option<String>,
    pub published: u64,
}

/// Days since 1970-01-01 for a civil date (Howard Hinnant's algorithm).
fn days(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year - era * 400;
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

/// RFC 3339 ("2026-12-01T10:00:00Z", "+05:30") or RFC 822/2822 ("Tue, 01 Dec 2026 10:00:00 GMT") as unix ms.
pub fn parse_date(text: &str) -> Option<u64> {
    let text = text.trim();
    let (date, time, zone);
    if text.len() >= 10 && text.as_bytes().get(4) == Some(&b'-') {
        let (day_part, rest) = text.split_at(10);
        let mut parts = day_part.split('-').map(|part| part.parse::<i64>().ok());
        date = (parts.next()??, parts.next()??, parts.next()??);
        let rest = rest.trim_start_matches(['T', 't', ' ']);
        let split = rest.find(['Z', 'z', '+', '-']).unwrap_or(rest.len());
        time = rest[..split].split('.').next().unwrap_or_default().to_owned();
        zone = rest[split..].to_owned();
    } else {
        let words: Vec<&str> = text.split_whitespace().filter(|word| !word.ends_with(',')).collect();
        const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
        let month = MONTHS.iter().position(|name| words.get(1).is_some_and(|word| word.to_lowercase().starts_with(name)))? as i64 + 1;
        let mut year: i64 = words.get(2)?.parse().ok()?;
        if year < 100 {
            year += 2000;
        }
        date = (year, month, words.first()?.parse().ok()?);
        time = words.get(3).copied().unwrap_or("00:00").to_owned();
        zone = words.get(4).copied().unwrap_or("Z").to_owned();
    }
    let mut clock = time.split(':').map(|part| part.parse::<i64>().unwrap_or(0));
    let seconds = clock.next().unwrap_or(0) * 3600 + clock.next().unwrap_or(0) * 60 + clock.next().unwrap_or(0);
    let offset = match zone.as_str() {
        "" | "Z" | "z" | "GMT" | "UT" | "UTC" => 0,
        "EDT" => -4 * 3600,
        "EST" | "CDT" => -5 * 3600,
        "CST" | "MDT" => -6 * 3600,
        "MST" | "PDT" => -7 * 3600,
        "PST" => -8 * 3600,
        signed if signed.len() >= 5 && (signed.starts_with('+') || signed.starts_with('-')) => {
            let digits: String = signed[1..].chars().filter(char::is_ascii_digit).collect();
            let value = digits.get(..2)?.parse::<i64>().ok()? * 3600 + digits.get(2..4).and_then(|minutes| minutes.parse::<i64>().ok()).unwrap_or(0) * 60;
            if signed.starts_with('-') { -value } else { value }
        }
        _ => 0,
    };
    let (year, month, day) = date;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let unix = days(year, month, day) * 86_400 + seconds - offset;
    u64::try_from(unix).ok().map(|seconds| seconds * 1000)
}

/// RSS 2.0, RSS 1.0 (RDF) and Atom items. No DTDs, no entities beyond XML's own; titles become plain text.
pub fn parse(xml: &str) -> Vec<Entry> {
    let mut reader = quick_xml::Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut entries = Vec::new();
    let mut current: Option<(String, Option<String>, u64)> = None;
    let mut field = String::new();
    let mut text = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(tag)) | Ok(Event::Empty(tag)) => {
                let name = tag.local_name().as_ref().to_lowercase();
                if name == "item" || name == "entry" {
                    current = Some((String::new(), None, 0));
                } else if let Some(entry) = current.as_mut() {
                    if name == "link" {
                        let attribute = |key: &str| tag.attributes().flatten().find(|attribute| attribute.key.as_ref() == key).and_then(|attribute| attribute.normalized_value(quick_xml::XmlVersion::Implicit1_0).ok().map(|value| value.into_owned()));
                        if let Some(href) = attribute("href") {
                            if attribute("rel").is_none_or(|rel| rel == "alternate") && entry.1.is_none() {
                                entry.1 = Some(href);
                            }
                        }
                    }
                    field = name;
                    text.clear();
                }
            }
            Ok(Event::Text(value)) => text.push_str(&value.xml10_content()),
            Ok(Event::GeneralRef(value)) => match value.resolve_char_ref() {
                Ok(Some(c)) => text.push(c),
                _ => text.push_str(match value.as_ref() {
                    "amp" => "&",
                    "lt" => "<",
                    "gt" => ">",
                    "quot" => "\"",
                    "apos" => "'",
                    _ => "",
                }),
            },
            Ok(Event::CData(value)) => text.push_str(value.as_ref()),
            Ok(Event::End(tag)) => {
                let name = tag.local_name().as_ref().to_lowercase();
                if name == "item" || name == "entry" {
                    if let Some((title, link, published)) = current.take() {
                        if !title.is_empty() {
                            entries.push(Entry { title, link, published });
                        }
                    }
                } else if let Some(entry) = current.as_mut() {
                    match name.as_str() {
                        "title" => entry.0 = clip(&strip_tags(&text), 200),
                        "link" if entry.1.is_none() && !text.trim().is_empty() => entry.1 = Some(text.trim().to_owned()),
                        "pubdate" | "published" | "updated" | "date" if entry.2 == 0 => entry.2 = parse_date(&text).unwrap_or(0),
                        _ => {}
                    }
                    if name == field {
                        text.clear();
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        if entries.len() >= 100 {
            break;
        }
    }
    entries
}

fn strip_tags(text: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for c in text.chars() {
        match c {
            '<' => inside = true,
            '>' => inside = false,
            c if !inside => out.push(c),
            _ => {}
        }
    }
    out
}

fn id_of(source: &str, entry: &Entry) -> String {
    let digest = sha2::Sha256::digest(format!("{source}\n{}\n{}", entry.link.as_deref().unwrap_or_default(), entry.title));
    digest.iter().take(8).map(|byte| format!("{byte:02x}")).collect()
}

pub async fn run(mut ctx: Ctx) {
    let feeds: Vec<Feed> = ctx.config.feeds.feeds.iter().filter(|feed| feed.url.starts_with("https://") || feed.url.starts_with("http://")).take(20).cloned().collect();
    // feed url -> (entries, read at, error)
    let mut cache: HashMap<String, (Vec<Entry>, u64, Option<&'static str>)> = HashMap::new();
    let mut links: HashMap<String, String> = HashMap::new();
    loop {
        for feed in &feeds {
            if cache.get(&feed.url).is_some_and(|(_, at, _)| now_ms() - at < 15 * 60_000) {
                continue;
            }
            let read = async {
                let response = super::http().get(&feed.url).send().await.and_then(reqwest::Response::error_for_status).map_err(|error| super::error_kind(&error))?;
                let bytes = response.bytes().await.map_err(|error| super::error_kind(&error))?;
                if bytes.len() > 4 << 20 {
                    return Err("tooBig");
                }
                Ok(parse(&String::from_utf8_lossy(&bytes)))
            };
            let at = now_ms();
            match read.await {
                Ok(entries) => drop(cache.insert(feed.url.clone(), (entries, at, None))),
                Err(kind) => {
                    let old = cache.remove(&feed.url).map(|entry| entry.0).unwrap_or_default();
                    cache.insert(feed.url.clone(), (old, at, Some(kind)));
                }
            }
        }
        let wanted: Vec<String> = ctx.tiles().iter().flat_map(|tile| lines(&tile.target)).map(|name| name.to_lowercase()).collect();
        let mut items = Vec::new();
        let mut errors = Vec::new();
        links.clear();
        for feed in &feeds {
            let source = if feed.name.is_empty() { feed.url.split('/').nth(2).unwrap_or("Feed").to_owned() } else { feed.name.clone() };
            if !wanted.is_empty() && !wanted.contains(&source.to_lowercase()) && !wanted.contains(&feed.category.to_lowercase()) {
                continue;
            }
            let Some((entries, _, error)) = cache.get(&feed.url) else { continue };
            if let Some(error) = error {
                errors.push(format!("{source}: {error}"));
            }
            for entry in entries {
                let id = id_of(&source, entry);
                if let Some(link) = &entry.link {
                    links.insert(id.clone(), link.clone());
                }
                items.push(json!({ "id": id, "title": entry.title, "source": source, "category": feed.category, "published": entry.published, "openable": entry.link.as_ref().is_some_and(|link| link.starts_with("http")) }));
            }
        }
        items.sort_by_key(|item| std::cmp::Reverse(item["published"].as_u64().unwrap_or(0)));
        items.truncate(60);
        publish("feeds", json!({ "items": items, "errors": errors, "updated": now_ms(), "canOpen": ctx.tiles().iter().any(|tile| tile.control) }));
        if let Some(action) = ctx.sleep(Duration::from_secs(60)).await {
            if let Some(link) = action.id.as_ref().filter(|_| action.action == "open").and_then(|id| links.get(id)) {
                super::open_url(link);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(parse_date("1970-01-02T00:00:00Z"), Some(86_400_000));
        assert_eq!(parse_date("2026-12-01T10:00:00+05:30"), parse_date("2026-12-01T04:30:00Z"));
        assert_eq!(parse_date("Tue, 01 Dec 2026 10:00:00 GMT"), parse_date("2026-12-01T10:00:00Z"));
        assert_eq!(parse_date("Tue, 01 Dec 2026 10:00:00 -0500"), parse_date("2026-12-01T15:00:00.123Z"));
        assert_eq!(parse_date("01 Dec 2026 10:00 PST"), parse_date("2026-12-01T18:00:00Z"));
        assert_eq!(parse_date("nonsense"), None);
    }

    #[test]
    fn rss_and_atom() {
        let rss = r#"<?xml version="1.0"?><rss><channel><title>Site</title><item><title><![CDATA[Big <b>news</b>]]></title><link>https://a.example/1</link><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate></item><item><title>Tom &amp; Jerry</title><link>https://a.example/2</link></item></channel></rss>"#;
        let items = parse(rss);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Big news");
        assert_eq!(items[0].link.as_deref(), Some("https://a.example/1"));
        assert!(items[0].published > 0);
        assert_eq!(items[1].title, "Tom & Jerry");
        let atom = r#"<feed xmlns="http://www.w3.org/2005/Atom"><title>Blog</title><entry><title>Post</title><link rel="edit" href="https://b.example/edit"/><link href="https://b.example/post"/><updated>2026-12-01T10:00:00Z</updated></entry></feed>"#;
        let items = parse(atom);
        assert_eq!(items[0].link.as_deref(), Some("https://b.example/post"));
        assert_eq!(items[0].published, parse_date("2026-12-01T10:00:00Z").unwrap());
        assert!(parse("<rss><item><title>cut").is_empty());
        let rdf = r#"<rdf:RDF xmlns:rdf="x" xmlns:dc="y"><item><title>R</title><link>https://c.example</link><dc:date>2026-12-01T10:00:00Z</dc:date></item></rdf:RDF>"#;
        assert!(parse(rdf)[0].published > 0);
    }
}
