//! Smart dock: turns the phones to the page that fits what is happening on this PC. A page carries the moment it is
//! for (`DeckPage::moment`), so each deck brings its own: a game, something playing, or nobody at the PC. Pages picked
//! by hand in an app are learned too. When the moment ends, a phone goes back to the page it was on before, and a page
//! picked by hand is left alone until the next moment. The PC being off is the phone's to notice (screen-power.tsx).
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, OnceLock};

use tokio::sync::watch;

use super::{app_target_matches, AppState, DeckConfig, ForegroundApp};

const IDLE_SECS: u64 = 5 * 60;
/// A page picked by hand counts once it has stayed this long with the same app, so swiping past pages teaches nothing.
const PICK_MS: i64 = 10_000;
const PICKS_TO_LEARN: u8 = 3;
const BROWSERS: &[&str] = &["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc", "zen", "waterfox", "librewolf", "chromium"];

#[derive(Clone, Debug, PartialEq)]
pub enum Want {
    Moment(&'static str),
    /// A page learned for the app in front.
    Page(String),
}

/// A page on a phone: its profile and its id.
pub type Place = (String, String);

/// What is happening on the PC now.
#[derive(Default)]
struct Facts<'a> {
    /// The program in front, lower case without ".exe".
    front: Option<&'a str>,
    game: bool,
    idle: bool,
    /// The app that is playing, lower case.
    playing: Option<String>,
    learned: Option<String>,
}

/// The pages that fit, best first; each phone shows the first one its deck has.
fn wanted(facts: &Facts) -> Vec<Want> {
    let media = facts.playing.is_some().then_some(Want::Moment("media"));
    if facts.game {
        return vec![Want::Moment("game")];
    }
    if facts.idle {
        return vec![media.unwrap_or(Want::Moment("idle"))];
    }
    let page = facts.learned.clone().map(Want::Page);
    // In the player or a browser while it plays, the player page comes first; elsewhere music is the background.
    let at_player = facts.front.is_some_and(|front| BROWSERS.contains(&front) || facts.playing.as_ref().is_some_and(|app| app.contains(front)));
    (if at_player { [media, page] } else { [page, media] }).into_iter().flatten().collect()
}

/// Waits out short gaps (the next song, an Alt+Tab from a game) before a change counts.
#[derive(Default)]
struct Settle {
    shown: Vec<Want>,
    pending: Option<(Vec<Want>, i64)>,
}

impl Settle {
    fn step(&mut self, next: Vec<Want>, now_ms: i64) -> bool {
        if next == self.shown {
            self.pending = None;
            return false;
        }
        let since = match &self.pending {
            Some((pending, since)) if *pending == next => *since,
            _ => {
                self.pending = Some((next.clone(), now_ms));
                now_ms
            }
        };
        let leaves = |moment: &'static str| self.shown.contains(&Want::Moment(moment)) && !next.contains(&Want::Moment(moment));
        let wait = if leaves("idle") {
            0
        } else if next.contains(&Want::Moment("game")) {
            1_500
        } else if leaves("game") {
            8_000
        } else if leaves("media") {
            15_000
        } else {
            2_000
        };
        if now_ms - since < wait {
            return false;
        }
        self.shown = next;
        self.pending = None;
        true
    }
}

/// How often each page was picked by hand in each app.
type Learned = HashMap<String, HashMap<String, u8>>;

/// A pick also halves the app's other pages, so a changed habit wins after a few picks.
fn learn(learned: &mut Learned, app: &str, page: &str) {
    let pages = learned.entry(app.to_owned()).or_default();
    pages.retain(|id, count| {
        if id != page {
            *count /= 2;
        }
        *count > 0
    });
    let count = pages.entry(page.to_owned()).or_insert(0);
    *count = (*count + 1).min(8);
}

fn predict(learned: &Learned, app: &str) -> Option<String> {
    learned.get(app)?.iter().filter(|(_, count)| **count >= PICKS_TO_LEARN).max_by_key(|(_, count)| **count).map(|(page, _)| page.clone())
}

/// Where a phone (or a shared deck) was before the moment began, and what it was last told.
#[derive(Default)]
struct Scope {
    home: Option<Place>,
    seen: Vec<Want>,
}

fn is_smart(config: &DeckConfig, place: &Place) -> bool {
    config.profiles.iter().filter(|profile| profile.id == place.0).flat_map(|profile| &profile.pages).any(|page| page.id == place.1 && page.moment.is_some())
}

fn exists(config: &DeckConfig, place: &Place) -> bool {
    config.profiles.iter().any(|profile| profile.id == place.0 && profile.pages.iter().any(|page| page.id == place.1))
}

fn target(config: &DeckConfig, wanted: &[Want], now: &Place) -> Option<Place> {
    wanted.iter().find_map(|want| {
        // The profile on screen first, so a moment with a page in both stays where the phone is.
        let here = config.profiles.iter().filter(|profile| profile.id == now.0);
        here.chain(&config.profiles).find_map(|profile| {
            let page = profile.pages.iter().find(|page| match want {
                Want::Moment(moment) => page.moment.as_deref() == Some(moment),
                Want::Page(id) => page.id == *id,
            })?;
            Some((profile.id.clone(), page.id.clone()))
        })
    })
}

/// The ordinary page to go back to when nothing says which one was open, as after Open Dock restarts.
fn usual(config: &DeckConfig, now: &Place) -> Option<Place> {
    let profile = config.profiles.iter().find(|profile| profile.id == now.0)?;
    let ordinary = || profile.pages.iter().filter(|page| page.moment.is_none());
    let page = ordinary().find(|page| page.id == profile.default_page_id).or_else(|| ordinary().next())?;
    Some((profile.id.clone(), page.id.clone()))
}

/// The page to turn to, if any, when `wanted` changes. `scope` is None the first time a phone is seen.
fn decide(config: &DeckConfig, wanted: &[Want], scope: Option<Scope>, now: &Place) -> (Option<Place>, Scope) {
    let first = scope.is_none();
    let mut scope = scope.unwrap_or_default();
    // A phone that reconnects is where its user left it.
    if !first && scope.seen == wanted {
        return (None, scope);
    }
    scope.seen = wanted.to_vec();
    // Left on a smart page by a run that ended: that is not where anyone chose to be.
    let before = || if first && is_smart(config, now) { usual(config, now) } else { Some(now.clone()) };
    let next = match target(config, wanted, now) {
        Some(next) => {
            if scope.home.is_none() && (first || next != *now) {
                scope.home = before();
            }
            Some(next)
        }
        None => scope.home.take().or_else(|| if first { before() } else { None }),
    };
    (next.filter(|next| next != now && exists(config, next)), scope)
}

#[derive(Default)]
struct Brain {
    settle: Settle,
    /// None until read from disk.
    learned: Option<Learned>,
    front: Option<String>,
    /// A page picked by hand: the app in front, the page, and when.
    pick: Option<(String, String, i64)>,
    scopes: HashMap<String, Scope>,
}

fn brain() -> MutexGuard<'static, Brain> {
    static BRAIN: OnceLock<Mutex<Brain>> = OnceLock::new();
    BRAIN.get_or_init(Default::default).lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn updates() -> &'static watch::Sender<Vec<Want>> {
    static UPDATES: OnceLock<watch::Sender<Vec<Want>>> = OnceLock::new();
    UPDATES.get_or_init(|| watch::channel(Vec::new()).0)
}

pub fn subscribe() -> watch::Receiver<Vec<Want>> {
    updates().subscribe()
}

/// The page a phone should turn to now, if it should. `scope` is the phone, or the deck when phones share a page.
pub fn follow(config: &DeckConfig, scope: &str, wanted: &[Want], now: &Place) -> Option<Place> {
    let mut brain = brain();
    let was = brain.scopes.remove(scope);
    if !config.smart_dock {
        return None;
    }
    let (next, scope_now) = decide(config, wanted, was, now);
    brain.scopes.insert(scope.to_owned(), scope_now);
    next
}

/// A page picked by hand on a phone: it stays when the moment ends, and counts towards this app's page.
pub fn picked(config: &DeckConfig, scope: &str, page: &str) {
    if !config.smart_dock {
        return;
    }
    let mut brain = brain();
    if let Some(scope) = brain.scopes.get_mut(scope) {
        scope.home = None;
    }
    brain.pick = brain.front.clone().map(|front| (front, page.to_owned(), chrono::Utc::now().timestamp_millis()));
}

fn learned_path(state: &AppState) -> Option<std::path::PathBuf> {
    Some(state.config_dir.read().ok()?.as_ref()?.join("smart-dock.json"))
}

fn save(state: &AppState, learned: &Learned) {
    let saved = learned_path(state).zip(serde_json::to_vec(learned).ok()).map(|(path, json)| std::fs::write(path, json));
    if !matches!(saved, Some(Ok(()))) {
        eprintln!("Could not save what Smart dock learned");
    }
}

/// Forgets which pages go with which apps.
#[tauri::command]
pub fn forget_smart_dock(state: tauri::State<'_, std::sync::Arc<AppState>>) {
    let mut brain = brain();
    brain.pick = None;
    brain.learned = Some(Learned::new());
    save(&state, &Learned::new());
}

/// One look at the PC, from the loop that watches the app in front.
pub(super) fn tick(state: &AppState, foreground: Option<&ForegroundApp>, game: bool) {
    let smart = state.deck_config.read().is_ok_and(|deck| deck.smart_dock) || state.device_decks.read().is_ok_and(|decks| decks.values().any(|deck| deck.smart_dock));
    let mut brain = brain();
    if !smart {
        if !brain.settle.shown.is_empty() {
            brain.settle = Settle::default();
            updates().send_replace(Vec::new());
        }
        return;
    }
    // An app given a profile of its own keeps it.
    let assigned = foreground.is_some_and(|front| {
        state.deck_config.read().is_ok_and(|deck| deck.profiles.iter().any(|profile| profile.auto_switch_enabled && profile.auto_switch_apps.iter().any(|app| app_target_matches(app, front))))
    });
    // u64::MAX: this system can't tell.
    let idle = (IDLE_SECS..u64::MAX).contains(&super::claude::idle_seconds());
    // Nothing known in front, or Open Dock itself, where the deck may be being edited: leave the page alone.
    if assigned || (foreground.is_none() && !idle) {
        return;
    }
    let front = foreground.and_then(|front| std::path::Path::new(&front.path).file_stem()).map(|stem| stem.to_string_lossy().to_lowercase());
    brain.front = front.clone();
    let now = chrono::Utc::now().timestamp_millis();
    if brain.learned.is_none() {
        brain.learned = Some(learned_path(state).and_then(|path| std::fs::read(path).ok()).and_then(|json| serde_json::from_slice(&json).ok()).unwrap_or_default());
    }
    match brain.pick.take() {
        Some((app, page, at)) if front.as_deref() == Some(app.as_str()) && !game && !idle => {
            if now - at < PICK_MS {
                brain.pick = Some((app, page, at));
            } else if let Some(learned) = brain.learned.as_mut() {
                learn(learned, &app, &page);
                save(state, learned);
            }
        }
        _ => {}
    }
    let playing = {
        let media = state.media_state.borrow();
        (media.playback_state == super::PlaybackState::Playing && media.title.as_ref().is_some_and(|title| !title.trim().is_empty()))
            .then(|| media.source_app_id.clone().unwrap_or_default().to_lowercase())
    };
    let learned = front.as_deref().and_then(|front| predict(brain.learned.as_ref()?, front));
    let next = wanted(&Facts { front: front.as_deref(), game, idle, playing, learned });
    if brain.settle.step(next, now) {
        updates().send_replace(brain.settle.shown.clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GAME: Want = Want::Moment("game");
    const MEDIA: Want = Want::Moment("media");
    const IDLE: Want = Want::Moment("idle");

    #[test]
    fn the_best_page_for_each_moment() {
        let code = || Facts { front: Some("code"), learned: Some("p-code".into()), ..Facts::default() };
        assert_eq!(wanted(&Facts { game: true, idle: true, playing: Some("spotify.exe".into()), ..code() }), [GAME]);
        assert_eq!(wanted(&Facts { idle: true, ..code() }), [IDLE]);
        // A film plays on with nobody touching the PC.
        assert_eq!(wanted(&Facts { idle: true, playing: Some("chrome".into()), ..code() }), [MEDIA]);
        assert_eq!(wanted(&Facts { playing: Some("spotify.exe".into()), ..code() }), [Want::Page("p-code".into()), MEDIA]);
        assert_eq!(wanted(&Facts { front: Some("spotify"), playing: Some("spotify.exe".into()), ..code() })[0], MEDIA);
        // Firefox reports itself as a number, so a browser in front counts as the player.
        assert_eq!(wanted(&Facts { front: Some("firefox"), playing: Some("308046b0af4a39cb".into()), ..code() })[0], MEDIA);
        assert!(wanted(&Facts { front: Some("explorer"), ..Facts::default() }).is_empty());
    }

    #[test]
    fn short_gaps_change_nothing() {
        let mut settle = Settle::default();
        assert!(!settle.step(vec![GAME], 0));
        assert!(settle.step(vec![GAME], 1_500));
        // Alt+Tab and back.
        assert!(!settle.step(vec![], 2_000));
        assert!(!settle.step(vec![], 9_900));
        assert!(!settle.step(vec![GAME], 10_000));
        assert!(!settle.step(vec![], 11_000));
        assert!(settle.step(vec![], 19_000));
        // The gap between two songs.
        settle.step(vec![MEDIA], 20_000);
        assert!(settle.step(vec![MEDIA], 22_000));
        assert!(!settle.step(vec![], 23_000));
        assert!(!settle.step(vec![MEDIA], 30_000));
        // Coming back to the PC counts at once.
        settle.step(vec![IDLE], 31_000);
        assert!(settle.step(vec![IDLE], 46_000));
        assert!(settle.step(vec![], 46_700));
    }

    #[test]
    fn learns_after_three_picks_and_changes_its_mind() {
        let mut learned = Learned::new();
        learn(&mut learned, "code", "a");
        learn(&mut learned, "code", "a");
        assert_eq!(predict(&learned, "code"), None);
        learn(&mut learned, "code", "a");
        assert_eq!(predict(&learned, "code").as_deref(), Some("a"));
        assert_eq!(predict(&learned, "chrome"), None);
        for _ in 0..3 {
            learn(&mut learned, "code", "b");
        }
        assert_eq!(predict(&learned, "code").as_deref(), Some("b"));
    }

    fn deck() -> DeckConfig {
        let mut deck = super::super::default_deck_config();
        let profile = deck.profiles[0].id.clone();
        super::super::set_smart_dock(&mut deck, &profile, true, "s").unwrap();
        deck
    }

    #[test]
    fn goes_to_the_page_and_back_home() {
        let deck = deck();
        let at = |page: &str| (deck.profiles[0].id.clone(), page.to_owned());
        let page = |moment: &str| at(&deck.profiles[0].pages.iter().find(|page| page.moment.as_deref() == Some(moment)).unwrap().id);
        let home = at("main");
        let (next, scope) = decide(&deck, &[GAME], None, &home);
        assert_eq!(next, Some(page("game")));
        // Straight from one moment to another still remembers the first page.
        let (next, scope) = decide(&deck, &[MEDIA], Some(scope), &page("game"));
        assert_eq!(next, Some(page("media")));
        // Reconnecting mid-moment moves nothing.
        let (next, scope) = decide(&deck, &[MEDIA], Some(scope), &home);
        assert_eq!(next, None);
        let (next, scope) = decide(&deck, &[], Some(scope), &page("media"));
        assert_eq!(next, Some(home.clone()));
        // A page picked by hand clears `home`, so the end of the moment leaves it there.
        let (_, mut scope) = decide(&deck, &[GAME], Some(scope), &home);
        scope.home = None;
        assert_eq!(decide(&deck, &[], Some(scope), &page("idle")).0, None);
        // Open Dock restarted while a smart page was showing.
        assert_eq!(decide(&deck, &[], None, &page("game")).0, Some(home.clone()));
        let (next, scope) = decide(&deck, &[GAME], None, &page("game"));
        assert_eq!((next, scope.home), (None, Some(home.clone())));
        // Nothing to show for a page that was deleted.
        assert_eq!(decide(&deck, &[Want::Page("gone".into())], None, &home).0, None);
    }

    #[test]
    fn turning_on_adds_each_page_once() {
        let mut deck = deck();
        let profile = deck.profiles[0].id.clone();
        assert!(deck.smart_dock);
        assert_eq!(deck.profiles[0].pages.iter().filter_map(|page| page.moment.as_deref()).collect::<Vec<_>>(), ["game", "media", "idle"]);
        assert_eq!(deck.profiles[0].active_page_id, "main");
        super::super::set_smart_dock(&mut deck, &profile, false, "t").unwrap();
        super::super::set_smart_dock(&mut deck, &profile, true, "u").unwrap();
        assert_eq!(deck.profiles[0].pages.iter().filter(|page| page.moment.is_some()).count(), 3);
        // The deck's file keeps the moments.
        let saved: DeckConfig = serde_json::from_str(&serde_json::to_string(&deck).unwrap()).unwrap();
        assert!(saved.smart_dock && saved.profiles[0].pages.iter().any(|page| page.moment.as_deref() == Some("idle")));
        // No room for three more pages: refused.
        let mut full = super::super::default_deck_config();
        for at in 0..6 {
            super::super::add_template_page(&mut full, &profile, "night", &format!("n{at}")).unwrap();
        }
        assert!(super::super::set_smart_dock(&mut full, &profile, true, "v").is_err());
    }
}
