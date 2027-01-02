//! Frames per second of the game in front, for the FPS widgets. Windows only.
//! Like PresentMon, it listens to the present calls that Windows traces (ETW): DXGI covers DirectX 10-12,
//! D3D9 covers old games, and the kernel's present event covers Vulkan and OpenGL. Presents are counted
//! per process; the foreground window's process is the game. The window decides the mode: a window the
//! size of its monitor is Fullscreen when Windows reports exclusive Direct3D, else Borderless; any
//! other window is Windowed. Tracing needs admin rights, which the app has when it starts with Windows.
//! Windows can refuse the trace even then (seen while EA's anti-cheat runs). A game that covers its screen is
//! then read from that screen's own count of frames shown, which needs neither rights nor the game.
use std::{
    collections::HashMap,
    path::Path,
    sync::{atomic::{AtomicU64, Ordering}, Mutex, OnceLock},
    thread::JoinHandle,
    time::{Duration, Instant},
};
use windows::{
    core::{GUID, PCWSTR, PWSTR},
    Wdk::Graphics::Direct3D::{
        D3DKMTCloseAdapter, D3DKMTOpenAdapterFromGdiDisplayName, D3DKMTQueryStatistics, D3DKMT_CLOSEADAPTER,
        D3DKMT_OPENADAPTERFROMGDIDISPLAYNAME, D3DKMT_QUERYSTATISTICS, D3DKMT_QUERYSTATISTICS_QUERY_VIDPNSOURCE,
        D3DKMT_QUERYSTATISTICS_VIDPNSOURCE,
    },
    Win32::{
        Foundation::{HWND, LUID, RECT},
        Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST},
        System::Diagnostics::Etw::{
            CloseTrace, ControlTraceW, EnableTraceEx2, OpenTraceW, ProcessTrace, StartTraceW,
            CONTROLTRACE_HANDLE, EVENT_CONTROL_CODE_ENABLE_PROVIDER, EVENT_RECORD,
            EVENT_TRACE_CONTROL_STOP, EVENT_TRACE_INDEPENDENT_SESSION_MODE, EVENT_TRACE_LOGFILEW,
            EVENT_TRACE_PROPERTIES, EVENT_TRACE_REAL_TIME_MODE, PROCESS_TRACE_MODE_EVENT_RECORD,
            PROCESS_TRACE_MODE_REAL_TIME, PROCESSTRACE_HANDLE, WNODE_FLAG_TRACED_GUID,
        },
        UI::{
            Shell::{SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN},
            WindowsAndMessaging::{GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId},
        },
    },
};

/// Tests use a name of their own: starting a trace ends the one with the same name, which is the running app's.
const SESSION: &str = if cfg!(test) { "OpenDockFpsTest" } else { "OpenDockFps" };
const DXGI: GUID = GUID::from_u128(0xCA11C036_0102_4A2D_A6AD_F03CFED5D3C9);
const D3D9: GUID = GUID::from_u128(0x783ACA0A_790E_4D7F_8451_AA850511C6B9);
const DXGKRNL: GUID = GUID::from_u128(0x802EC45A_1E99_4B83_9920_87C98277BA9D);
/// Present_Start in DXGI and D3D9, and the kernel's Present info event.
const DXGI_PRESENT: u16 = 42;
const D3D9_PRESENT: u16 = 1;
const KERNEL_PRESENT: u16 = 184;
/// The keywords those events carry. Anything wider brings several times the events.
const DXGI_EVENTS: u64 = 0x2;
const KERNEL_PRESENTS: u64 = 0x800_0000;
/// Windowed programs that present constantly but are not games.
const NOT_GAMES: &[&str] = &["explorer", "dwm", "chrome", "msedge", "firefox", "brave", "opera", "code", "claude", "discord", "spotify", "slack", "teams", "msedgewebview2", "vlc", "mpv", "obs64", "taskmgr"];
/// A windowed program that is not a known game shows an FPS only above this.
const WINDOWED_MIN_FPS: f32 = 20.0;

/// Presents since the last read, with the first and last event time (100 ns), so the rate does not
/// depend on when Windows hands the buffered events over.
#[derive(Clone, Copy, Default)]
struct Presents {
    n: u32,
    first: i64,
    last: i64,
}

impl Presents {
    fn rate(self) -> f32 {
        if self.n < 2 || self.last <= self.first {
            return 0.0;
        }
        (self.n - 1) as f32 * 1e7 / (self.last - self.first) as f32
    }
}

/// Windows hands over about a second of presents at a time and the sampler reads once a second, so a
/// read can come up empty while the game runs. The game's last rate then stands for this long.
const HOLD: Duration = Duration::from_secs(3);

/// The last rate seen: process, frames per second, when.
#[derive(Default)]
struct LastRate(Option<(u32, f32, Instant)>);

impl LastRate {
    fn steady(&mut self, pid: u32, fps: f32, now: Instant) -> f32 {
        if fps > 0.0 {
            self.0 = Some((pid, fps, now));
            return fps;
        }
        self.0.filter(|(id, _, at)| *id == pid && now.duration_since(*at) < HOLD).map_or(0.0, |(_, fps, _)| fps)
    }
}

/// Presents per process since the last read: [DXGI and D3D9, kernel].
fn counts() -> &'static Mutex<HashMap<u32, [Presents; 2]>> {
    static COUNTS: OnceLock<Mutex<HashMap<u32, [Presents; 2]>>> = OnceLock::new();
    COUNTS.get_or_init(Default::default)
}

unsafe extern "system" fn on_event(record: *mut EVENT_RECORD) {
    let header = &(*record).EventHeader;
    let (slot, wanted) = match header.ProviderId {
        id if id == DXGI => (0, DXGI_PRESENT),
        id if id == D3D9 => (0, D3D9_PRESENT),
        id if id == DXGKRNL => (1, KERNEL_PRESENT),
        _ => return,
    };
    if header.EventDescriptor.Id == wanted {
        if let Ok(mut counts) = counts().lock() {
            let at = header.TimeStamp;
            let presents = &mut counts.entry(header.ProcessId).or_default()[slot];
            if presents.n == 0 {
                presents.first = at;
            }
            presents.n += 1;
            presents.last = at;
        }
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

/// The trace session's properties, with room for its name behind them.
fn properties() -> Vec<u64> {
    let size = std::mem::size_of::<EVENT_TRACE_PROPERTIES>() + 2 * (SESSION.len() + 1);
    let mut buffer = vec![0u64; size.div_ceil(8)];
    let properties = buffer.as_mut_ptr().cast::<EVENT_TRACE_PROPERTIES>();
    unsafe {
        (*properties).Wnode.BufferSize = size as u32;
        (*properties).Wnode.Flags = WNODE_FLAG_TRACED_GUID;
        // Event times in system time (100 ns), and buffers handed over every second.
        (*properties).Wnode.ClientContext = 2;
        (*properties).FlushTimer = 1;
        // Independent: without it, another program's stuck trace of the same events empties this one too.
        (*properties).LogFileMode = EVENT_TRACE_REAL_TIME_MODE | EVENT_TRACE_INDEPENDENT_SESSION_MODE;
        (*properties).LoggerNameOffset = std::mem::size_of::<EVENT_TRACE_PROPERTIES>() as u32;
    }
    buffer
}

/// Stops our session by handle, or by name with a default handle (one left running by a crash).
fn stop_session(handle: CONTROLTRACE_HANDLE) {
    let mut buffer = properties();
    let name = wide(SESSION);
    unsafe {
        let _ = ControlTraceW(
            handle,
            PCWSTR(name.as_ptr()),
            buffer.as_mut_ptr().cast(),
            EVENT_TRACE_CONTROL_STOP,
        );
    }
}

/// The running trace's handle, 0 without one: quitting ends the app before the meter is dropped.
static RUNNING: AtomicU64 = AtomicU64::new(0);

/// Ends the trace when the app quits; Windows would keep it running otherwise.
pub(crate) fn stop_on_quit() {
    let handle = RUNNING.swap(0, Ordering::Relaxed);
    if handle != 0 {
        stop_session(CONTROLTRACE_HANDLE { Value: handle });
    }
}

/// A running trace. Dropping it stops the session.
struct Trace {
    session: CONTROLTRACE_HANDLE,
    consumer: Option<JoinHandle<()>>,
}

/// A refused trace is asked for again this often.
const RETRY: Duration = Duration::from_secs(30);

pub(super) struct FpsMeter {
    /// None while Windows refuses it.
    trace: Option<Trace>,
    tried: Instant,
    last: LastRate,
    screen: Option<Screen>,
}

/// A screen's count of the frames it showed, as of the last read.
struct Screen {
    monitor: HMONITOR,
    adapter: LUID,
    source: u32,
    seen: (u32, Instant),
}

impl Screen {
    fn open(monitor: HMONITOR) -> Option<Self> {
        unsafe {
            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
            if !GetMonitorInfoW(monitor, &mut info.monitorInfo).as_bool() {
                return None;
            }
            let mut open = D3DKMT_OPENADAPTERFROMGDIDISPLAYNAME { DeviceName: info.szDevice, ..Default::default() };
            if D3DKMTOpenAdapterFromGdiDisplayName(&mut open).is_err() {
                return None;
            }
            let _ = D3DKMTCloseAdapter(&D3DKMT_CLOSEADAPTER { hAdapter: open.hAdapter });
            let (adapter, source) = (open.AdapterLuid, open.VidPnSourceId);
            Some(Screen { monitor, adapter, source, seen: (shown(adapter, source)?, Instant::now()) })
        }
    }

    /// Frames per second since the last read.
    fn rate(&mut self) -> Option<f32> {
        let now = (shown(self.adapter, self.source)?, Instant::now());
        Some(shown_rate(std::mem::replace(&mut self.seen, now), now))
    }
}

fn shown(adapter: LUID, source: u32) -> Option<u32> {
    let mut query = D3DKMT_QUERYSTATISTICS { Type: D3DKMT_QUERYSTATISTICS_VIDPNSOURCE, AdapterLuid: adapter, ..Default::default() };
    query.Anonymous.QueryVidPnSource = D3DKMT_QUERYSTATISTICS_QUERY_VIDPNSOURCE { VidPnSourceId: source };
    unsafe { D3DKMTQueryStatistics(&query).is_ok().then(|| query.QueryResult.VidPnSourceInformation.GlobalInformation.Frame) }
}

fn shown_rate((before, from): (u32, Instant), (after, to): (u32, Instant)) -> f32 {
    let (frames, seconds) = (after.wrapping_sub(before), to.duration_since(from).as_secs_f32());
    if seconds <= 0.0 || frames as f32 / seconds > 2000.0 { 0.0 } else { frames as f32 / seconds }
}

/// What the game in front is doing.
pub(super) struct FpsReading {
    pub(super) fps: f32,
    pub(super) game: String,
    pub(super) mode: &'static str,
}

impl Trace {
    /// None when tracing is refused, which is the case without admin rights.
    fn start() -> Option<Self> {
        stop_session(CONTROLTRACE_HANDLE::default());
        counts().lock().ok()?.clear();
        let mut buffer = properties();
        let name = wide(SESSION);
        let mut session = CONTROLTRACE_HANDLE::default();
        unsafe {
            if StartTraceW(&mut session, PCWSTR(name.as_ptr()), buffer.as_mut_ptr().cast()).is_err() {
                return None;
            }
            for (provider, keywords) in [(DXGI, DXGI_EVENTS), (D3D9, 0), (DXGKRNL, KERNEL_PRESENTS)] {
                let _ = EnableTraceEx2(session, &provider, EVENT_CONTROL_CODE_ENABLE_PROVIDER.0, 4, keywords, 0, 0, None);
            }
        }
        let consumer = std::thread::spawn(|| unsafe {
            let mut name = wide(SESSION);
            let mut log = EVENT_TRACE_LOGFILEW::default();
            log.LoggerName = PWSTR(name.as_mut_ptr());
            log.Anonymous1.ProcessTraceMode = PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD;
            log.Anonymous2.EventRecordCallback = Some(on_event);
            let trace: PROCESSTRACE_HANDLE = OpenTraceW(&mut log);
            if trace.Value == u64::MAX {
                return;
            }
            let _ = ProcessTrace(&[trace], None, None);
            let _ = CloseTrace(trace);
        });
        RUNNING.store(session.Value, Ordering::Relaxed);
        Some(Trace { session, consumer: Some(consumer) })
    }
}

impl FpsMeter {
    pub(super) fn new() -> Self {
        FpsMeter { trace: Trace::start(), tried: Instant::now(), last: LastRate::default(), screen: None }
    }

    /// Windows refuses the trace, so only games that cover their screen are read.
    pub(super) fn refused(&self) -> bool {
        self.trace.is_none()
    }

    /// The frame rate of the screen that `window` covers; 0 on the first read of a screen.
    fn screen_rate(&mut self, window: HWND) -> f32 {
        let monitor = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) };
        if let Some(rate) = self.screen.as_mut().filter(|screen| screen.monitor == monitor).and_then(Screen::rate) {
            return rate;
        }
        self.screen = Screen::open(monitor);
        0.0
    }

    /// The game in front and its frame rate over the last `seconds`; None when nothing in front is a game.
    pub(super) fn read(&mut self) -> Option<FpsReading> {
        if self.trace.is_none() && self.tried.elapsed() >= RETRY {
            self.trace = Trace::start();
            self.tried = Instant::now();
        }
        let seen = std::mem::take(&mut *counts().lock().ok()?);
        let (window, pid) = foreground()?;
        let [primary, kernel] = seen.get(&pid).copied().unwrap_or_default();
        let app = crate::foreground_app()?;
        let known = crate::game_name(&app);
        let stem = Path::new(&app.path).file_stem()?.to_str()?.to_lowercase();
        let mode = window_mode(window);
        let traced = if primary.n > 0 { primary } else { kernel }.rate();
        // The screen also counts what other programs draw on it, so it stands in only for a window that covers it.
        let by_screen = self.trace.is_none() && mode != "Windowed";
        let now = if by_screen { self.screen_rate(window) } else { self.screen = None; traced };
        let fps = self.last.steady(pid, now, Instant::now());
        let game = known.is_some() || (mode != "Windowed" && !by_screen);
        if fps <= 0.0 || (!game && (fps < WINDOWED_MIN_FPS || NOT_GAMES.contains(&stem.as_str()))) {
            return None;
        }
        Some(FpsReading { fps: (fps * 10.0).round() / 10.0, game: known.unwrap_or(stem), mode })
    }
}

impl Drop for Trace {
    fn drop(&mut self) {
        RUNNING.store(0, Ordering::Relaxed);
        // A trace that already ended was taken over by another Open Dock: stopping now would end that one.
        if self.consumer.as_ref().is_some_and(|consumer| !consumer.is_finished()) {
            stop_session(self.session);
        }
        if let Some(consumer) = self.consumer.take() {
            let _ = consumer.join();
        }
    }
}

fn foreground() -> Option<(HWND, u32)> {
    unsafe {
        let window = GetForegroundWindow();
        let mut pid = 0;
        GetWindowThreadProcessId(window, Some(&mut pid));
        (!window.is_invalid() && pid != 0 && pid != std::process::id()).then_some((window, pid))
    }
}

/// "Fullscreen", "Borderless" or "Windowed", from the window's size against its monitor.
fn window_mode(window: HWND) -> &'static str {
    unsafe {
        let mut area = RECT::default();
        let mut monitor = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        let screen = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
        if GetWindowRect(window, &mut area).is_err() || !GetMonitorInfoW(screen, &mut monitor).as_bool() {
            return "Windowed";
        }
        let full = monitor.rcMonitor;
        let covers = area.left <= full.left && area.top <= full.top && area.right >= full.right && area.bottom >= full.bottom;
        match (covers, SHQueryUserNotificationState()) {
            (false, _) => "Windowed",
            (true, Ok(state)) if state == QUNS_RUNNING_D3D_FULL_SCREEN => "Fullscreen",
            _ => "Borderless",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empty_read_keeps_the_games_rate_for_a_moment() {
        let (mut last, start) = (LastRate::default(), Instant::now());
        let at = |seconds| start + Duration::from_secs(seconds);
        assert_eq!(last.steady(7, 0.0, at(0)), 0.0, "nothing seen yet");
        assert_eq!(last.steady(7, 144.0, at(1)), 144.0);
        assert_eq!(last.steady(7, 0.0, at(2)), 144.0, "one empty read");
        assert_eq!(last.steady(8, 0.0, at(2)), 0.0, "another program in front");
        assert_eq!(last.steady(7, 120.0, at(3)), 120.0);
        assert_eq!(last.steady(7, 0.0, at(6)), 0.0, "the game stopped drawing");
    }

    #[test]
    fn screen_rate_survives_a_counter_that_wraps() {
        let at = Instant::now();
        let second = at + Duration::from_secs(1);
        assert_eq!(shown_rate((100, at), (172, second)), 72.0);
        assert_eq!(shown_rate((u32::MAX - 9, at), (62, second)), 72.0);
        // A driver restart sets the counter back: that is no frame rate.
        assert_eq!(shown_rate((5000, at), (3, second)), 0.0);
        assert_eq!(shown_rate((100, at), (172, at)), 0.0);
    }

    /// Reads the game in front for 8 s from the screen's counter, as without a trace. Needs no admin rights.
    #[test]
    #[ignore]
    fn fps_screen_live() {
        let mut meter = FpsMeter { trace: None, tried: Instant::now(), last: LastRate::default(), screen: None };
        for _ in 0..9 {
            let window = foreground().map(|(window, _)| window);
            println!("{:?} in front {:?} {:?}", meter.read().map(|r| (r.fps, r.game, r.mode)), crate::foreground_app().map(|app| app.path), window.map(window_mode));
            std::thread::sleep(Duration::from_secs(1));
        }
    }

    /// Counts presents for 4 s with admin rights: `cargo test --lib fps_live -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs admin rights and a program drawing"]
    fn fps_live() {
        let mut meter = FpsMeter::new();
        assert!(!meter.refused(), "no trace session (run as admin)");
        std::thread::sleep(std::time::Duration::from_secs(4));
        let seen = counts().lock().unwrap().clone();
        let mut rows: Vec<_> = seen.into_iter().collect();
        rows.sort_by_key(|(_, count)| std::cmp::Reverse(count[0].n + count[1].n));
        for (pid, [primary, kernel]) in rows.iter().take(8) {
            println!("pid {pid}: dxgi/d3d9 {}, kernel {}", primary.n, kernel.n);
        }
        println!("{:?}", meter.read().map(|r| (r.fps, r.game, r.mode)));
        for _ in 0..12 {
            std::thread::sleep(Duration::from_secs(1));
            println!("{:?}", meter.read().map(|r| (r.fps, r.game, r.mode)));
        }
        assert!(!rows.is_empty(), "no present events seen");
    }
}
