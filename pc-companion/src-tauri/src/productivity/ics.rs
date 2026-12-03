//! A small iCalendar (ICS) reader for the Agenda tile: VEVENTs and the common recurrence rules (DAILY / WEEKLY /
//! MONTHLY / YEARLY with INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY, BYMONTH, BYSETPOS, WKST), EXDATE, moved or
//! cancelled occurrences (RECURRENCE-ID) and cancelled events.
use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, Weekday};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub title: String,
    /// Unix ms.
    pub start: i64,
    pub end: i64,
    pub all_day: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    pub calendar: String,
    pub color: String,
}

/// Turns a wall-clock time of this PC into unix ms (tests pass a fixed offset).
pub type Local<'a> = &'a dyn Fn(NaiveDateTime) -> i64;

struct Prop {
    name: String,
    params: HashMap<String, String>,
    value: String,
}

fn unfold(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for raw in text.replace("\r\n", "\n").split('\n') {
        if let Some(rest) = raw.strip_prefix([' ', '\t']) {
            if let Some(last) = lines.last_mut() {
                last.push_str(rest);
                continue;
            }
        }
        if !raw.is_empty() {
            lines.push(raw.to_owned());
        }
    }
    lines
}

fn parse_line(line: &str) -> Option<Prop> {
    // NAME;PARAM=VALUE;PARAM="VA:LUE":value — the first colon outside quotes ends the name part
    let mut quoted = false;
    let colon = line.char_indices().find(|&(_, c)| {
        if c == '"' {
            quoted = !quoted;
        }
        c == ':' && !quoted
    })?.0;
    if colon == 0 {
        return None;
    }
    let mut head = line[..colon].split(';');
    let name = head.next()?.to_ascii_uppercase();
    let params = head.filter_map(|part| part.split_once('=')).map(|(key, value)| (key.to_ascii_uppercase(), value.trim_matches('"').to_owned())).collect();
    Some(Prop { name, params, value: line[colon + 1..].to_owned() })
}

/// TEXT escapes (\\ \; \, \n), read left to right so "\\n" stays a backslash and an "n".
fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('n' | 'N') => out.push(' '),
            Some(next @ ('\\' | ',' | ';')) => out.push(next),
            Some(next) => {
                out.push('\\');
                out.push(next);
            }
            None => out.push('\\'),
        }
    }
    out.trim().to_owned()
}

/// A DTSTART-style value: its wall-clock time, whether it is UTC ("…Z") and whether it is a date (all day).
/// shortcut: a TZID is read as this PC's own zone (no time zone database here); pull in chrono-tz if feeds in other zones matter.
fn when(prop: &Prop) -> Option<(NaiveDateTime, bool, bool)> {
    let value = prop.value.trim();
    if value.len() == 8 || prop.params.get("VALUE").is_some_and(|kind| kind == "DATE") {
        let date = NaiveDate::parse_from_str(value.get(..8)?, "%Y%m%d").ok()?;
        return Some((date.and_time(NaiveTime::MIN), false, true));
    }
    let utc = value.ends_with('Z') || prop.params.get("TZID").is_some_and(|zone| ["UTC", "GMT", "Etc/UTC", "Etc/GMT", "Z"].contains(&zone.as_str()));
    let time = NaiveDateTime::parse_from_str(value.trim_end_matches('Z'), "%Y%m%dT%H%M%S").ok()?;
    Some((time, utc, false))
}

fn ms(time: NaiveDateTime, utc: bool, local: Local) -> i64 {
    if utc { time.and_utc().timestamp_millis() } else { local(time) }
}

/// P1DT2H30M, PT45M, P1W, -PT15M.
fn duration(value: &str) -> Option<Duration> {
    let (negative, rest) = match value.strip_prefix('-') { Some(rest) => (true, rest), None => (false, value.strip_prefix('+').unwrap_or(value)) };
    let rest = rest.strip_prefix('P')?;
    let (mut total, mut number, mut in_time) = (0i64, String::new(), false);
    for c in rest.chars() {
        if c.is_ascii_digit() {
            number.push(c);
            continue;
        }
        if c == 'T' && number.is_empty() {
            in_time = true;
            continue;
        }
        let n: i64 = number.parse().ok()?;
        number.clear();
        total = total.checked_add(n.checked_mul(match (c, in_time) {
            ('W', false) => 604_800,
            ('D', false) => 86_400,
            ('H', true) => 3_600,
            ('M', true) => 60,
            ('S', true) => 1,
            _ => return None,
        })?)?;
    }
    if !number.is_empty() {
        return None;
    }
    Duration::try_seconds(if negative { -total } else { total })
}

fn weekday(code: &str) -> Option<Weekday> {
    Some(match code {
        "MO" => Weekday::Mon,
        "TU" => Weekday::Tue,
        "WE" => Weekday::Wed,
        "TH" => Weekday::Thu,
        "FR" => Weekday::Fri,
        "SA" => Weekday::Sat,
        "SU" => Weekday::Sun,
        _ => return None,
    })
}

/// "2MO", "-1FR", "SU".
fn by_day(part: &str) -> Option<(i32, Weekday)> {
    let part = part.trim().to_ascii_uppercase();
    let split = part.len().checked_sub(2)?;
    let nth = if split == 0 { 0 } else { part[..split].parse().ok()? };
    Some((nth, weekday(&part[split..])?))
}

fn days_in_month(year: i32, month: u32) -> u32 {
    let next = if month == 12 { NaiveDate::from_ymd_opt(year + 1, 1, 1) } else { NaiveDate::from_ymd_opt(year, month + 1, 1) };
    next.and_then(|next| next.pred_opt()).map_or(28, |last| last.day())
}

fn matches_month_day(date: NaiveDate, days: &[i32]) -> bool {
    let day = date.day() as i32;
    days.contains(&day) || days.contains(&(day - days_in_month(date.year(), date.month()) as i32 - 1))
}

/// The days of month `month0` (months since year 0, so arithmetic never leaves the calendar) a monthly rule picks.
fn month_days(first: NaiveDateTime, month0: i64, by_day: &[(i32, Weekday)], by_month_day: &[i32]) -> Vec<NaiveDateTime> {
    let (Ok(year), month) = (i32::try_from(month0.div_euclid(12)), (month0.rem_euclid(12) + 1) as u32) else { return Vec::new() };
    let Some(start) = NaiveDate::from_ymd_opt(year, month, 1) else { return Vec::new() };
    let days = days_in_month(year, month);
    let in_month = |day: i32| if day > 0 { day } else { days as i32 + day + 1 };
    let at = |date: NaiveDate| date.and_time(first.time());
    let mut out = Vec::new();
    if !by_day.is_empty() {
        for &(nth, day) in by_day {
            let all: Vec<NaiveDate> = (0..days).filter_map(|offset| start.checked_add_signed(Duration::days(offset.into()))).filter(|date| date.weekday() == day).collect();
            let picked: Vec<NaiveDate> = match nth {
                0 => all,
                n if n > 0 => all.get(n as usize - 1).copied().into_iter().collect(),
                n => all.len().checked_sub(n.unsigned_abs() as usize).and_then(|index| all.get(index)).copied().into_iter().collect(),
            };
            out.extend(picked.into_iter().filter(|date| by_month_day.is_empty() || by_month_day.iter().any(|&md| in_month(md) == date.day() as i32)).map(at));
        }
        return out;
    }
    let wanted = if by_month_day.is_empty() { vec![first.day() as i32] } else { by_month_day.to_vec() };
    for md in wanted {
        let day = in_month(md);
        if (1..=days as i32).contains(&day) {
            out.extend(NaiveDate::from_ymd_opt(year, month, day as u32).map(at));
        }
    }
    out
}

fn year_days(first: NaiveDateTime, year: i32, by_day: &[(i32, Weekday)], by_month_day: &[i32]) -> Vec<NaiveDateTime> {
    let Some(start) = NaiveDate::from_ymd_opt(year, 1, 1) else { return Vec::new() };
    let days = if NaiveDate::from_ymd_opt(year, 2, 29).is_some() { 366 } else { 365 };
    (0..days)
        .filter_map(|offset| Some((offset, start.checked_add_signed(Duration::days(offset))?)))
        .filter(|&(offset, date)| {
            (by_month_day.is_empty() || matches_month_day(date, by_month_day))
                && (by_day.is_empty()
                    || by_day.iter().any(|&(nth, day)| day == date.weekday() && (nth == 0 || nth as i64 == offset / 7 + 1 || nth as i64 == -((days - 1 - offset) / 7 + 1))))
        })
        .map(|(_, date)| date.and_time(first.time()))
        .collect()
}

/// Occurrence starts of a recurring event, in the event's wall-clock time, up to `to_ms`.
fn expand(first: NaiveDateTime, rule: &str, to_unix: &dyn Fn(NaiveDateTime) -> i64, from_ms: i64, to_ms: i64) -> Vec<NaiveDateTime> {
    let mut parts: HashMap<String, String> = HashMap::new();
    for part in rule.split(';') {
        if let Some((key, value)) = part.split_once('=') {
            // A repeated part makes the rule ambiguous: keep the first occurrence only.
            if parts.insert(key.trim().to_ascii_uppercase(), value.trim().to_owned()).is_some() {
                return vec![first];
            }
        }
    }
    let get = |key: &str| parts.get(key).map(String::as_str);
    let numbers = |key: &str| get(key).map(|list| list.split(',').filter_map(|n| n.trim().parse::<i32>().ok()).filter(|&n| n != 0).collect()).unwrap_or_else(Vec::new);
    let freq = get("FREQ").unwrap_or("").to_ascii_uppercase();
    let interval = get("INTERVAL").and_then(|n| n.parse::<i64>().ok()).filter(|&n| n > 0).unwrap_or(1);
    let count = get("COUNT").and_then(|n| n.parse::<usize>().ok()).unwrap_or(usize::MAX);
    let until = get("UNTIL").and_then(|value| when(&Prop { name: "UNTIL".into(), params: HashMap::new(), value: value.to_owned() })).map(|(time, utc, _)| if utc { time.and_utc().timestamp_millis() } else { to_unix(time) });
    let by_day: Vec<(i32, Weekday)> = get("BYDAY").map(|list| list.split(',').filter_map(by_day).collect()).unwrap_or_default();
    let by_month_day = numbers("BYMONTHDAY");
    let by_month: Vec<i32> = numbers("BYMONTH").into_iter().filter(|m| (1..=12).contains(m)).collect();
    let by_set_pos = numbers("BYSETPOS");
    let wkst = get("WKST").and_then(|day| weekday(&day.to_ascii_uppercase())).unwrap_or(Weekday::Mon);
    let year_filters = (!by_day.is_empty() || !by_month_day.is_empty()) && get("BYWEEKNO").is_none() && get("BYYEARDAY").is_none();

    // Without COUNT, skip the periods long before the window (a daily stand-up that started years ago).
    let first_ms = to_unix(first);
    let mut skip = 0i64;
    if count == usize::MAX && from_ms > first_ms {
        let days = (from_ms - first_ms) / 86_400_000;
        let period = match freq.as_str() { "DAILY" => 1, "WEEKLY" => 7, "MONTHLY" => 31, "YEARLY" => 366, _ => i64::MAX / 4 };
        skip = (days / period.saturating_mul(interval)).saturating_sub(2).max(0);
    }
    let first_month0 = first.year() as i64 * 12 + first.month0() as i64;
    let week_start = first.date() - Duration::days(((first.weekday().num_days_from_monday() + 7 - wkst.num_days_from_monday()) % 7).into());
    let mut out = Vec::new();
    let mut emitted = 0usize;
    for period in skip..skip + 3000 {
        let Some(n) = period.checked_mul(interval) else { break };
        let mut set: Vec<NaiveDateTime> = match freq.as_str() {
            // BYDAY limits a daily rule to those weekdays ("every weekday").
            "DAILY" => Duration::try_days(n).and_then(|step| first.checked_add_signed(step)).into_iter().filter(|day| by_day.is_empty() || by_day.iter().any(|&(_, wd)| wd == day.weekday())).collect(),
            "WEEKLY" => {
                if by_day.is_empty() {
                    Duration::try_weeks(n).and_then(|step| first.checked_add_signed(step)).into_iter().collect()
                } else {
                    by_day.iter().filter_map(|&(_, day)| {
                        let offset = (day.num_days_from_monday() + 7 - wkst.num_days_from_monday()) % 7;
                        week_start.checked_add_signed(Duration::try_weeks(n)? + Duration::days(offset.into())).map(|date| date.and_time(first.time()))
                    }).collect()
                }
            }
            "MONTHLY" => month_days(first, first_month0 + n, &by_day, &by_month_day),
            // BYMONTH picks days within those months: "second Sunday of May".
            "YEARLY" if !by_month.is_empty() => by_month.iter().flat_map(|&m| month_days(first, (first.year() as i64 + n) * 12 + m as i64 - 1, &by_day, &by_month_day)).collect(),
            "YEARLY" if year_filters => i32::try_from(first.year() as i64 + n).map(|year| year_days(first, year, &by_day, &by_month_day)).unwrap_or_default(),
            // 29 February repeats only in leap years (RFC 5545 skips the invalid date).
            "YEARLY" => i32::try_from(first.year() as i64 + n).ok().and_then(|year| first.date().with_year(year)).map(|date| date.and_time(first.time())).into_iter().collect(),
            _ if period == 0 => vec![first],
            _ => break,
        };
        if !by_month.is_empty() && ["DAILY", "WEEKLY", "MONTHLY"].contains(&freq.as_str()) {
            set.retain(|date| by_month.contains(&(date.month() as i32)));
        }
        if !by_month_day.is_empty() && freq == "DAILY" {
            set.retain(|date| matches_month_day(date.date(), &by_month_day));
        }
        set.sort();
        set.dedup();
        // BYSETPOS picks from each period's set: "the last weekday of the month" is BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1.
        if !by_set_pos.is_empty() {
            let all = std::mem::take(&mut set);
            let mut picks: Vec<usize> = by_set_pos.iter().filter_map(|&p| if p > 0 { Some(p as usize - 1) } else { all.len().checked_sub(p.unsigned_abs() as usize) }).filter(|&i| i < all.len()).collect();
            picks.sort();
            picks.dedup();
            set = picks.into_iter().map(|i| all[i]).collect();
        }
        for time in set {
            if time < first {
                continue;
            }
            let at = to_unix(time);
            if until.is_some_and(|until| at > until) || at >= to_ms {
                return out;
            }
            emitted += 1;
            if emitted > count {
                return out;
            }
            out.push(time);
        }
    }
    out
}

/// Events of the feed that overlap `from_ms..to_ms`, sorted by start.
pub fn parse(text: &str, from_ms: i64, to_ms: i64, local: Local) -> Vec<Event> {
    let mut events: Vec<Vec<Prop>> = Vec::new();
    let mut current: Option<Vec<Prop>> = None;
    let mut nested = 0;
    for line in unfold(text) {
        if line.eq_ignore_ascii_case("BEGIN:VEVENT") {
            current = Some(Vec::new());
            nested = 0;
        } else if line.eq_ignore_ascii_case("END:VEVENT") {
            events.extend(current.take());
        } else if let Some(props) = current.as_mut() {
            // A VALARM inside has its own DURATION and other event-like properties.
            let upper = line.to_ascii_uppercase();
            if upper.starts_with("BEGIN:") {
                nested += 1;
            } else if upper.starts_with("END:") {
                nested = (nested - 1).max(0);
            } else if nested == 0 {
                props.extend(parse_line(&line));
            }
        }
    }
    let find = |event: &'_ Vec<Prop>, name: &str| event.iter().position(|prop| prop.name == name).map(|index| index);
    // Moved or cancelled occurrences of recurring events: UID and original start.
    let mut overrides: HashSet<(String, i64)> = HashSet::new();
    for event in &events {
        if let (Some(rid), Some(uid)) = (find(event, "RECURRENCE-ID"), find(event, "UID")) {
            if let Some((time, utc, _)) = when(&event[rid]) {
                overrides.insert((event[uid].value.clone(), ms(time, utc, local)));
            }
        }
    }
    let mut out = Vec::new();
    for event in &events {
        let prop = |name: &str| find(event, name).map(|index| &event[index]);
        if prop("STATUS").is_some_and(|status| status.value.trim().eq_ignore_ascii_case("CANCELLED")) {
            continue;
        }
        let Some((start, utc, all_day)) = prop("DTSTART").and_then(when) else { continue };
        let to_unix = |time: NaiveDateTime| ms(time, utc, local);
        let start_ms = to_unix(start);
        let end_ms = match (prop("DTEND").and_then(when), prop("DURATION").and_then(|d| duration(d.value.trim()))) {
            (Some((end, end_utc, _)), _) => ms(end, end_utc, local),
            (None, Some(length)) => start_ms.saturating_add(length.num_milliseconds()),
            _ if all_day => to_unix(start + Duration::days(1)),
            _ => start_ms,
        };
        let length = (end_ms - start_ms).max(0);
        let title = prop("SUMMARY").map(|p| unescape(&p.value)).filter(|t| !t.is_empty()).unwrap_or_else(|| "(no title)".into());
        let location = prop("LOCATION").map(|p| unescape(&p.value)).filter(|l| !l.is_empty());
        let uid = prop("UID").map(|p| p.value.clone()).unwrap_or_default();
        let starts: Vec<i64> = match prop("RRULE") {
            Some(rule) if prop("RECURRENCE-ID").is_none() => {
                let excluded: HashSet<i64> = event.iter().filter(|p| p.name == "EXDATE")
                    .flat_map(|p| p.value.split(',').filter_map(|value| when(&Prop { name: "EXDATE".into(), params: p.params.clone(), value: value.to_owned() })).map(|(time, utc, _)| ms(time, utc, local)).collect::<Vec<_>>())
                    .collect();
                expand(start, &rule.value, &to_unix, from_ms.saturating_sub(length), to_ms)
                    .into_iter()
                    .map(to_unix)
                    .filter(|at| !excluded.contains(at) && !overrides.contains(&(uid.clone(), *at)))
                    .collect()
            }
            _ => vec![start_ms],
        };
        for at in starts {
            let end = at.saturating_add(length);
            if (end <= from_ms && !(length == 0 && at >= from_ms)) || at >= to_ms {
                continue;
            }
            out.push(Event { title: title.clone(), start: at, end, all_day, location: location.clone(), calendar: String::new(), color: String::new() });
        }
    }
    out.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.title.cmp(&b.title)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(time: NaiveDateTime) -> i64 {
        time.and_utc().timestamp_millis()
    }
    fn at(text: &str) -> i64 {
        utc(NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap())
    }
    fn titles_and_starts(events: &[Event]) -> Vec<(String, i64)> {
        events.iter().map(|e| (e.title.clone(), e.start)).collect()
    }

    const FEED: &str = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Stand-up\\, daily\r\nDTSTART:20261130T090000Z\r\nDURATION:PT15M\r\nRRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR\r\nEXDATE:20261202T090000Z\r\nBEGIN:VALARM\r\nDURATION:PT1H\r\nEND:VALARM\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:a\r\nRECURRENCE-ID:20261203T090000Z\r\nSUMMARY:Stand-up (moved)\r\nDTSTART:20261203T100000Z\r\nDTEND:20261203T101500Z\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:b\r\nSUMMARY:Off\r\nDTSTART;VALUE=DATE:20261204\r\nLOCATION:Ho\r\n me\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:c\r\nSTATUS:CANCELLED\r\nSUMMARY:Gone\r\nDTSTART:20261201T120000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    #[test]
    fn daily_weekdays_with_exdate_override_cancel_and_all_day() {
        let events = parse(FEED, at("2026-11-30 00:00"), at("2026-12-08 00:00"), &utc);
        assert_eq!(titles_and_starts(&events), vec![
            ("Stand-up, daily".into(), at("2026-11-30 09:00")),
            ("Stand-up, daily".into(), at("2026-12-01 09:00")),
            ("Stand-up (moved)".into(), at("2026-12-03 10:00")),
            ("Off".into(), at("2026-12-04 00:00")),
            ("Stand-up, daily".into(), at("2026-12-04 09:00")),
            ("Stand-up, daily".into(), at("2026-12-07 09:00")),
        ]);
        assert_eq!(events[0].end - events[0].start, 15 * 60_000, "VALARM's DURATION is not the event's");
        let off = events.iter().find(|e| e.title == "Off").unwrap();
        assert!(off.all_day);
        assert_eq!(off.end - off.start, 86_400_000);
        assert_eq!(off.location.as_deref(), Some("Home"), "folded lines are joined");
    }

    #[test]
    fn monthly_yearly_setpos_count_until() {
        let feed = |rule: &str, start: &str| format!("BEGIN:VEVENT\nSUMMARY:x\nDTSTART:{start}\nRRULE:{rule}\nEND:VEVENT\n");
        let starts = |rule: &str, start: &str, from: &str, to: &str| parse(&feed(rule, start), at(from), at(to), &utc).into_iter().map(|e| e.start).collect::<Vec<_>>();
        // Last weekday of the month.
        assert_eq!(starts("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", "20260130T100000", "2026-01-01 00:00", "2026-04-01 00:00"),
            vec![at("2026-01-30 10:00"), at("2026-02-27 10:00"), at("2026-03-31 10:00")]);
        // Second Sunday of May.
        assert_eq!(starts("FREQ=YEARLY;BYMONTH=5;BYDAY=2SU", "20250511T080000", "2026-01-01 00:00", "2028-01-01 00:00"),
            vec![at("2026-05-10 08:00"), at("2027-05-09 08:00")]);
        // Leap-day birthdays only in leap years.
        assert_eq!(starts("FREQ=YEARLY", "20240229T000000", "2024-01-01 00:00", "2029-01-01 00:00"), vec![at("2024-02-29 00:00"), at("2028-02-29 00:00")]);
        // COUNT counts from the first occurrence, even before the window.
        assert_eq!(starts("FREQ=WEEKLY;COUNT=3", "20261101T100000", "2026-11-10 00:00", "2027-01-01 00:00"), vec![at("2026-11-15 10:00")]);
        // UNTIL is inclusive; INTERVAL steps weeks; BYDAY picks days in each week.
        assert_eq!(starts("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20261217T100000Z", "20261130T100000", "2026-11-01 00:00", "2027-01-01 00:00"),
            vec![at("2026-11-30 10:00"), at("2026-12-03 10:00"), at("2026-12-14 10:00"), at("2026-12-17 10:00")]);
        // The 31st only in months that have one.
        assert_eq!(starts("FREQ=MONTHLY", "20260131T100000", "2026-01-01 00:00", "2026-06-01 00:00"), vec![at("2026-01-31 10:00"), at("2026-03-31 10:00"), at("2026-05-31 10:00")]);
        // Years-old daily events are fast-forwarded to the window.
        assert_eq!(starts("FREQ=DAILY", "20100101T080000", "2026-12-03 00:00", "2026-12-05 00:00"), vec![at("2026-12-03 08:00"), at("2026-12-04 08:00")]);
    }

    #[test]
    fn local_times_use_the_pc_zone() {
        let plus_two = |time: NaiveDateTime| utc(time) - 2 * 3_600_000;
        let events = parse("BEGIN:VEVENT\nSUMMARY:Local\nDTSTART;TZID=Europe/Berlin:20261203T100000\nDTEND;TZID=Europe/Berlin:20261203T110000\nEND:VEVENT\n", 0, i64::MAX, &plus_two);
        assert_eq!(events[0].start, at("2026-12-03 08:00"));
        assert_eq!(events[0].end - events[0].start, 3_600_000);
    }

    #[test]
    fn durations_and_escapes() {
        assert_eq!(duration("P1DT2H30M").unwrap().num_minutes(), 24 * 60 + 150);
        assert_eq!(duration("-PT15M").unwrap().num_minutes(), -15);
        assert_eq!(duration("P2W").unwrap().num_days(), 14);
        assert!(duration("PT").is_none() || duration("PT").unwrap().is_zero());
        assert!(duration("P1H").is_none());
        assert_eq!(unescape("a\\\\nb\\;c\\nd"), "a\\nb;c d");
        assert!(parse("garbage", 0, i64::MAX, &utc).is_empty());
    }
}
