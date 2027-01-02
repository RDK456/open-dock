//! Recorded macros: the keys and clicks made on this PC between Record and Stop, played back with their timing.
//! Recording starts only from Open Dock's own window, skips that window, and stops by itself after 5 minutes.

use serde::{Deserialize, Serialize};

pub(crate) const MAX_EVENTS: usize = 2_000;
const MAX_WAIT: u32 = 60_000;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum MouseButton {
    Left,
    Right,
    Middle,
}

/// One thing that happened, `wait` milliseconds after the one before it.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum MacroEvent {
    Key { wait: u32, code: u16, #[serde(default)] extended: bool, down: bool },
    Click { wait: u32, button: MouseButton, x: i32, y: i32, down: bool },
    Wheel { wait: u32, x: i32, y: i32, turn: i32 },
}

impl MacroEvent {
    fn wait(&self) -> u32 {
        match self {
            MacroEvent::Key { wait, .. } | MacroEvent::Click { wait, .. } | MacroEvent::Wheel { wait, .. } => *wait,
        }
    }
}

pub(crate) fn validate(events: &[MacroEvent]) -> Result<(), String> {
    if events.len() > MAX_EVENTS {
        return Err("A macro can hold up to 2000 key presses and clicks".into());
    }
    if events.iter().any(|event| event.wait() > MAX_WAIT || matches!(event, MacroEvent::Key { code, .. } if !(1..255).contains(code))) {
        return Err("This macro is damaged. Record it again".into());
    }
    Ok(())
}

#[cfg(windows)]
mod windows_input {
    use super::{MacroEvent, MouseButton, MAX_EVENTS, MAX_WAIT};
    use std::{
        sync::{atomic::{AtomicBool, AtomicU32, Ordering}, mpsc, Mutex},
        time::{Duration, Instant},
    };
    use windows::Win32::{
        Foundation::{LPARAM, LRESULT, POINT, WPARAM},
        System::Threading::{GetCurrentProcessId, GetCurrentThreadId},
        UI::{
            Input::KeyboardAndMouse::{MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT, VIRTUAL_KEY},
            WindowsAndMessaging::{CallNextHookEx, DispatchMessageW, GetAncestor, GA_ROOT, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, KillTimer, PostThreadMessageW, SetCursorPos, SetTimer, SetWindowsHookExW, UnhookWindowsHookEx, WindowFromPoint, KBDLLHOOKSTRUCT, LLKHF_EXTENDED, LLKHF_INJECTED, LLKHF_UP, LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEWHEEL, WM_QUIT, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_TIMER},
        },
    };

    const LONGEST: u32 = 5 * 60 * 1000;

    struct Tape {
        events: Vec<MacroEvent>,
        last: Instant,
    }

    static TAPE: Mutex<Option<Tape>> = Mutex::new(None);
    /// The recording thread, 0 when nothing is recorded.
    static RECORDER: AtomicU32 = AtomicU32::new(0);

    fn ours(window: windows::Win32::Foundation::HWND) -> bool {
        let mut pid = 0;
        unsafe {
            // The web view inside Open Dock's window belongs to a process of its own, so ask about the whole window.
            GetWindowThreadProcessId(GetAncestor(window, GA_ROOT), Some(&mut pid));
            pid == GetCurrentProcessId()
        }
    }

    fn write(event: impl FnOnce(u32) -> MacroEvent) {
        if let Ok(mut tape) = TAPE.lock() {
            if let Some(tape) = tape.as_mut().filter(|tape| tape.events.len() < MAX_EVENTS) {
                let wait = if tape.events.is_empty() { 0 } else { (tape.last.elapsed().as_millis() as u32).min(MAX_WAIT) };
                tape.last = Instant::now();
                tape.events.push(event(wait));
            }
        }
    }

    unsafe extern "system" fn on_key(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
        if code >= 0 {
            let key = &*(data.0 as *const KBDLLHOOKSTRUCT);
            if !key.flags.contains(LLKHF_INJECTED) && !ours(GetForegroundWindow()) {
                write(|wait| MacroEvent::Key { wait, code: key.vkCode as u16, extended: key.flags.contains(LLKHF_EXTENDED), down: !key.flags.contains(LLKHF_UP) });
            }
        }
        CallNextHookEx(None, code, message, data)
    }

    unsafe extern "system" fn on_mouse(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
        if code >= 0 {
            let mouse = &*(data.0 as *const MSLLHOOKSTRUCT);
            let POINT { x, y } = mouse.pt;
            let button = match message.0 as u32 {
                WM_LBUTTONDOWN => Some((MouseButton::Left, true)),
                WM_LBUTTONUP => Some((MouseButton::Left, false)),
                WM_RBUTTONDOWN => Some((MouseButton::Right, true)),
                WM_RBUTTONUP => Some((MouseButton::Right, false)),
                WM_MBUTTONDOWN => Some((MouseButton::Middle, true)),
                WM_MBUTTONUP => Some((MouseButton::Middle, false)),
                _ => None,
            };
            let wheel = message.0 as u32 == WM_MOUSEWHEEL;
            if (button.is_some() || wheel) && mouse.flags & LLMHF_INJECTED == 0 && !ours(WindowFromPoint(mouse.pt)) {
                match button {
                    Some((button, down)) => write(|wait| MacroEvent::Click { wait, button, x, y, down }),
                    None => write(|wait| MacroEvent::Wheel { wait, x, y, turn: i32::from((mouse.mouseData >> 16) as i16) }),
                }
            }
        }
        CallNextHookEx(None, code, message, data)
    }

    pub(crate) fn start() -> Result<(), String> {
        if RECORDER.load(Ordering::SeqCst) != 0 {
            return Err("A macro is already being recorded".into());
        }
        *TAPE.lock().map_err(|_| "Could not start recording")? = Some(Tape { events: Vec::new(), last: Instant::now() });
        let (ready, started) = mpsc::channel();
        std::thread::spawn(move || unsafe {
            let (keys, mouse) = (SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), None, 0), SetWindowsHookExW(WH_MOUSE_LL, Some(on_mouse), None, 0));
            let listening = keys.is_ok() && mouse.is_ok();
            if listening {
                RECORDER.store(GetCurrentThreadId(), Ordering::SeqCst);
                let timer = SetTimer(None, 0, LONGEST, None);
                let _ = ready.send(true);
                let mut message = MSG::default();
                while GetMessageW(&mut message, None, 0, 0).as_bool() && message.message != WM_TIMER {
                    DispatchMessageW(&message);
                }
                let _ = KillTimer(None, timer);
            } else {
                let _ = ready.send(false);
            }
            for hook in [keys, mouse].into_iter().flatten() {
                let _ = UnhookWindowsHookEx(hook);
            }
            RECORDER.store(0, Ordering::SeqCst);
        });
        if started.recv_timeout(Duration::from_secs(3)).unwrap_or(false) { Ok(()) } else { Err("Windows did not let Open Dock record".into()) }
    }

    /// Ends the recording and hands it over.
    pub(crate) fn stop() -> Vec<MacroEvent> {
        let thread = RECORDER.load(Ordering::SeqCst);
        if thread != 0 {
            unsafe {
                let _ = PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
        TAPE.lock().ok().and_then(|mut tape| tape.take()).map(|tape| super::tidy(tape.events)).unwrap_or_default()
    }

    pub(crate) fn recorded() -> Option<usize> {
        if RECORDER.load(Ordering::SeqCst) == 0 {
            return None;
        }
        TAPE.lock().ok().and_then(|tape| tape.as_ref().map(|tape| tape.events.len()))
    }

    fn send(event: &MacroEvent) {
        let mouse = |flags, data: i32| INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dwFlags: flags, mouseData: data as u32, ..Default::default() } } };
        unsafe {
            let input = match *event {
                MacroEvent::Key { code, extended, down, .. } => {
                    let mut flags = KEYBD_EVENT_FLAGS::default();
                    if extended {
                        flags |= KEYEVENTF_EXTENDEDKEY;
                    }
                    if !down {
                        flags |= KEYEVENTF_KEYUP;
                    }
                    let scan = MapVirtualKeyW(u32::from(code), MAPVK_VK_TO_VSC) as u16;
                    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(code), wScan: scan, dwFlags: flags, ..Default::default() } } }
                }
                MacroEvent::Click { button, x, y, down, .. } => {
                    let _ = SetCursorPos(x, y);
                    mouse(match (button, down) {
                        (MouseButton::Left, true) => MOUSEEVENTF_LEFTDOWN,
                        (MouseButton::Left, false) => MOUSEEVENTF_LEFTUP,
                        (MouseButton::Right, true) => MOUSEEVENTF_RIGHTDOWN,
                        (MouseButton::Right, false) => MOUSEEVENTF_RIGHTUP,
                        (MouseButton::Middle, true) => MOUSEEVENTF_MIDDLEDOWN,
                        (MouseButton::Middle, false) => MOUSEEVENTF_MIDDLEUP,
                    }, 0)
                }
                MacroEvent::Wheel { x, y, turn, .. } => {
                    let _ = SetCursorPos(x, y);
                    mouse(MOUSEEVENTF_WHEEL, turn)
                }
            };
            SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
        }
    }

    static PLAYING: AtomicBool = AtomicBool::new(false);
    static HALT: AtomicBool = AtomicBool::new(false);

    /// Plays on a thread of its own, so the phone's connection never waits for it. Pressed again while it plays, it stops.
    pub(crate) fn play(events: Vec<MacroEvent>) {
        if PLAYING.swap(true, Ordering::SeqCst) {
            HALT.store(true, Ordering::SeqCst);
            return;
        }
        HALT.store(false, Ordering::SeqCst);
        std::thread::spawn(move || {
            let mut held: Vec<MacroEvent> = Vec::new();
            for event in &events {
                let until = Instant::now() + Duration::from_millis(u64::from(event.wait()));
                while Instant::now() < until && !HALT.load(Ordering::SeqCst) {
                    std::thread::sleep((until - Instant::now()).min(Duration::from_millis(30)));
                }
                if HALT.load(Ordering::SeqCst) {
                    break;
                }
                send(event);
                super::track(&mut held, event);
            }
            // Nothing may stay held down after a macro that was stopped or cut short.
            held.iter().filter_map(super::release).for_each(|event| send(&event));
            PLAYING.store(false, Ordering::SeqCst);
        });
    }
}

#[cfg(windows)]
pub(crate) use windows_input::play;

/// Keeps `held` to the keys and buttons that are down after `event`.
#[cfg_attr(not(windows), allow(dead_code))]
fn track(held: &mut Vec<MacroEvent>, event: &MacroEvent) {
    let same = |other: &MacroEvent| match (other, event) {
        (MacroEvent::Key { code: a, .. }, MacroEvent::Key { code: b, .. }) => a == b,
        (MacroEvent::Click { button: a, .. }, MacroEvent::Click { button: b, .. }) => a == b,
        _ => false,
    };
    held.retain(|other| !same(other));
    if matches!(event, MacroEvent::Key { down: true, .. } | MacroEvent::Click { down: true, .. }) {
        held.push(event.clone());
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn release(event: &MacroEvent) -> Option<MacroEvent> {
    match *event {
        MacroEvent::Key { code, extended, .. } => Some(MacroEvent::Key { wait: 0, code, extended, down: false }),
        MacroEvent::Click { button, x, y, .. } => Some(MacroEvent::Click { wait: 0, button, x, y, down: false }),
        MacroEvent::Wheel { .. } => None,
    }
}

/// Drops releases whose press was not recorded (the click that started the recording, a key held from before).
#[cfg_attr(not(windows), allow(dead_code))]
fn tidy(events: Vec<MacroEvent>) -> Vec<MacroEvent> {
    let mut held = Vec::new();
    let mut kept: Vec<MacroEvent> = Vec::with_capacity(events.len());
    for event in events {
        let before = held.len();
        track(&mut held, &event);
        let release = matches!(event, MacroEvent::Key { down: false, .. } | MacroEvent::Click { down: false, .. });
        if !(release && held.len() == before) {
            kept.push(event);
        }
    }
    kept
}

#[tauri::command]
pub(crate) async fn macro_start() -> Result<(), String> {
    #[cfg(windows)]
    return windows_input::start();
    #[cfg(not(windows))]
    Err("Recording macros works on Windows only".into())
}

/// How many events are recorded so far; None once recording has ended.
#[tauri::command]
pub(crate) fn macro_progress() -> Option<usize> {
    #[cfg(windows)]
    return windows_input::recorded();
    #[cfg(not(windows))]
    None
}

#[tauri::command]
pub(crate) async fn macro_stop() -> Vec<MacroEvent> {
    #[cfg(windows)]
    return windows_input::stop();
    #[cfg(not(windows))]
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(code: u16, down: bool) -> MacroEvent {
        MacroEvent::Key { wait: 10, code, extended: false, down }
    }

    #[test]
    fn a_release_without_its_press_is_left_out_and_held_keys_are_let_go() {
        assert_eq!(tidy(vec![key(1, false), key(65, true), key(65, false), key(66, false)]), [key(65, true), key(65, false)]);
        let mut held = Vec::new();
        for event in [key(17, true), key(17, true), key(67, true), key(67, false)] {
            track(&mut held, &event);
        }
        assert_eq!(held.iter().filter_map(release).collect::<Vec<_>>(), [MacroEvent::Key { wait: 0, code: 17, extended: false, down: false }]);
    }

    /// Starts and stops the recorder, then plays F24 (a key nothing uses): `cargo test --lib macro_live -- --ignored --nocapture`.
    #[cfg(windows)]
    #[test]
    #[ignore = "listens to this PC's keyboard for a moment and presses F24"]
    fn macro_live() {
        use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
        let pause = |ms| std::thread::sleep(std::time::Duration::from_millis(ms));
        windows_input::start().unwrap();
        assert!(windows_input::start().is_err(), "one recording at a time");
        assert!(windows_input::recorded().is_some());
        windows_input::stop();
        pause(300);
        assert!(windows_input::recorded().is_none(), "the recorder has let go of the keyboard");
        let down = || unsafe { GetAsyncKeyState(0x87) } < 0;
        // No release in the macro: the player must let go of the key by itself.
        play(vec![key(0x87, true), MacroEvent::Key { wait: 400, code: 0x86, extended: false, down: false }]);
        pause(200);
        assert!(down(), "F24 is held");
        pause(600);
        assert!(!down(), "F24 was let go");
    }

    #[test]
    fn damaged_macros_are_refused() {
        assert!(validate(&[key(65, true)]).is_ok());
        assert!(validate(&[key(0, true)]).is_err());
        assert!(validate(&[MacroEvent::Wheel { wait: 60_001, x: 0, y: 0, turn: 120 }]).is_err());
        assert!(validate(&vec![key(65, true); 2001]).is_err());
    }
}
