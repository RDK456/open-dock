//! Automation rules (Settings › Productivity): checked every two seconds; when a rule's condition starts to hold it
//! switches the phones to a page or pushes a value. A "while active" push is removed again when the condition ends.
//! The Rules tile lists which rules hold now and pauses them all for an hour.
use chrono::{Datelike, NaiveDateTime, NaiveTime, Timelike};
use serde::{Deserialize, Serialize};

use super::ics::Event;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Rule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    /// app-in-front, process-running, time, cpu-above, idle, push, calendar-event, calendar-soon.
    pub when: String,
    /// App or process names ("zoom|teams"), a time window ("22:00-07:00"), a push key, or words in an event's title.
    #[serde(rename = "match")]
    pub matches: String,
    /// CPU percent, idle minutes, minutes before an event, or a push test ("> 80", "= on").
    pub value: String,
    /// "mon,tue,wed"; empty is every day.
    pub days: String,
    /// The condition has to hold this long first (the CPU rule waits 15 s unless set).
    pub for_sec: u32,
    /// page or push.
    pub then: String,
    pub page: String,
    pub key: String,
    pub push_value: String,
    pub while_active: bool,
}

impl Default for Rule {
    fn default() -> Self {
        Self { id: String::new(), name: String::new(), enabled: true, when: "app-in-front".into(), matches: String::new(), value: String::new(), days: String::new(), for_sec: 0, then: "page".into(), page: String::new(), key: String::new(), push_value: String::new(), while_active: true }
    }
}

/// What a rule can look at, gathered once per check.
#[derive(Default)]
pub struct Facts {
    pub now: Option<NaiveDateTime>,
    pub now_ms: i64,
    /// The program in front, lower case without ".exe".
    pub front: Option<String>,
    pub processes: Vec<String>,
    pub cpu: f32,
    pub idle_secs: u64,
    pub events: Vec<Event>,
}

fn names(list: &str) -> Vec<String> {
    list.split(['|', ',']).map(|name| name.trim().trim_end_matches(".exe").to_ascii_lowercase()).filter(|name| !name.is_empty()).collect()
}

fn time_of(text: &str) -> Option<u32> {
    let (h, m) = text.trim().split_once(':')?;
    let (h, m): (u32, u32) = (h.trim().parse().ok()?, m.trim().parse().ok()?);
    (h <= 24 && m < 60 && h * 60 + m <= 1440).then_some(h * 60 + m)
}

/// "22:00-07:00" (may wrap past midnight) or "08:30" (that minute).
pub fn in_window(window: &str, time: NaiveTime) -> bool {
    let minute = time.hour() * 60 + time.minute();
    match window.split_once('-') {
        Some((from, to)) => match (time_of(from), time_of(to)) {
            (Some(from), Some(to)) if from <= to => (from..to).contains(&minute),
            (Some(from), Some(to)) => minute >= from || minute < to,
            _ => false,
        },
        None => time_of(window) == Some(minute),
    }
}

pub fn on_day(days: &str, now: NaiveDateTime) -> bool {
    let today = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"][now.weekday().num_days_from_monday() as usize];
    let list = names(days);
    list.is_empty() || list.iter().any(|day| day.starts_with(today))
}

/// Whether the rule's condition holds, and what makes it hold.
pub fn check(rule: &Rule, facts: &Facts) -> Option<String> {
    if let Some(now) = facts.now {
        if !on_day(&rule.days, now) {
            return None;
        }
    }
    let wanted = names(&rule.matches);
    let number = rule.value.trim().parse::<f64>().ok();
    match rule.when.as_str() {
        "app-in-front" => facts.front.as_ref().filter(|front| wanted.iter().any(|name| front.contains(name.as_str()))).cloned(),
        "process-running" => wanted.into_iter().find(|name| facts.processes.iter().any(|process| process == name)),
        "time" => facts.now.filter(|now| in_window(&rule.matches, now.time())).map(|_| rule.matches.trim().to_owned()),
        "cpu-above" => (f64::from(facts.cpu) >= number.unwrap_or(90.0)).then(|| format!("CPU {:.0}%", facts.cpu)),
        "idle" => (facts.idle_secs as f64 >= number.unwrap_or(10.0) * 60.0).then(|| format!("Idle {} min", facts.idle_secs / 60)),
        "push" => super::push::get(rule.matches.trim()).filter(|item| rule.value.trim().is_empty() || super::push::compare(&item.value, &rule.value)).map(|item| match item.value {
            serde_json::Value::String(text) => text,
            other => other.to_string(),
        }),
        "calendar-event" | "calendar-soon" => {
            let soon = rule.when == "calendar-soon";
            let lead = (number.unwrap_or(10.0).clamp(1.0, 120.0) * 60_000.0) as i64;
            facts.events.iter().find(|event| {
                !event.all_day
                    && (wanted.is_empty() || wanted.iter().any(|word| event.title.to_ascii_lowercase().contains(word.as_str())))
                    && if soon { event.start > facts.now_ms && event.start - facts.now_ms <= lead } else { event.start <= facts.now_ms && facts.now_ms < event.end }
            }).map(|event| event.title.clone())
        }
        _ => None,
    }
}

/// One rule's progress between checks.
#[derive(Clone, Debug, Default)]
pub struct Progress {
    pub since: Option<i64>,
    pub active: bool,
    pub detail: String,
}

pub enum Change {
    Started,
    Ended,
}

/// Moves a rule on by one check: it starts once its condition has held `for_sec`, and ends when it stops holding.
pub fn step(rule: &Rule, progress: &mut Progress, holds: Option<String>, now_ms: i64) -> Option<Change> {
    let wait = i64::from(if rule.for_sec == 0 && rule.when == "cpu-above" { 15 } else { rule.for_sec }) * 1000;
    match holds {
        Some(detail) => {
            progress.detail = detail;
            let since = *progress.since.get_or_insert(now_ms);
            if !progress.active && now_ms - since >= wait {
                progress.active = true;
                return Some(Change::Started);
            }
            None
        }
        None => {
            progress.since = None;
            if std::mem::take(&mut progress.active) {
                return Some(Change::Ended);
            }
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    #[test]
    fn windows_and_days() {
        assert!(in_window("22:00-07:00", at("2026-12-03 23:30").time()));
        assert!(in_window("22:00-07:00", at("2026-12-03 06:59").time()));
        assert!(!in_window("22:00-07:00", at("2026-12-03 07:00").time()));
        assert!(in_window("09:00-17:00", at("2026-12-03 09:00").time()));
        assert!(in_window("08:30", at("2026-12-03 08:30").time()));
        assert!(!in_window("25:00-26:00", at("2026-12-03 08:30").time()));
        // 3 December 2026 is a Thursday.
        assert!(on_day("mon, thu", at("2026-12-03 10:00")));
        assert!(!on_day("sat|sun", at("2026-12-03 10:00")));
        assert!(on_day("", at("2026-12-03 10:00")));
    }

    #[test]
    fn conditions() {
        let facts = Facts {
            now: Some(at("2026-12-03 10:00")),
            now_ms: 1_000_000,
            front: Some("zoom".into()),
            processes: vec!["obs64".into()],
            cpu: 95.0,
            idle_secs: 700,
            events: vec![Event { title: "Design review".into(), start: 1_300_000, end: 2_000_000, all_day: false, location: None, calendar: String::new(), color: String::new() }],
        };
        let rule = |when: &str, matches: &str, value: &str| Rule { when: when.into(), matches: matches.into(), value: value.into(), ..Rule::default() };
        assert_eq!(check(&rule("app-in-front", "Teams|Zoom.exe", ""), &facts).as_deref(), Some("zoom"));
        assert_eq!(check(&rule("process-running", "obs64.exe", ""), &facts).as_deref(), Some("obs64"));
        assert!(check(&rule("cpu-above", "", "96"), &facts).is_none());
        assert!(check(&rule("idle", "", "10"), &facts).is_some());
        assert_eq!(check(&rule("calendar-soon", "review", "5"), &facts).as_deref(), Some("Design review"));
        assert!(check(&rule("calendar-event", "", ""), &facts).is_none());
        assert!(check(&Rule { days: "sat".into(), ..rule("app-in-front", "zoom", "") }, &facts).is_none());
    }

    #[test]
    fn waits_then_starts_and_ends() {
        let rule = Rule { when: "cpu-above".into(), ..Rule::default() };
        let mut progress = Progress::default();
        assert!(step(&rule, &mut progress, Some("CPU 99%".into()), 0).is_none());
        assert!(step(&rule, &mut progress, Some("CPU 99%".into()), 14_000).is_none());
        assert!(matches!(step(&rule, &mut progress, Some("CPU 99%".into()), 15_000), Some(Change::Started)));
        assert!(step(&rule, &mut progress, Some("CPU 99%".into()), 16_000).is_none());
        assert!(matches!(step(&rule, &mut progress, None, 17_000), Some(Change::Ended)));
        assert!(step(&rule, &mut progress, None, 18_000).is_none());
    }
}
