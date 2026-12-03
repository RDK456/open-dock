//! This PC's own controls for the productivity tiles: power plans, virtual desktops, lock and displays off, power,
//! window layouts, display profiles, presentation keys, Windows services, batteries, processes, memory and disks.
use serde::Serialize;
use serde_json::{json, Value};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Runs a program from System32 (or the PATH elsewhere) with a time limit; its output, or None when it fails.
pub fn run(program: &str, args: &[&str], timeout: Duration) -> Option<String> {
    let mut command = Command::new(program);
    command.args(args).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().ok()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < timeout => std::thread::sleep(Duration::from_millis(30)),
            _ => {
                let _ = child.kill();
                return None;
            }
        }
    }
    let output = child.wait_with_output().ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

// --- Power plans -----------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Plan {
    pub id: String,
    pub name: String,
    pub active: bool,
}

/// `powercfg /list`: "Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *", in any language.
pub fn parse_plans(text: &str) -> Vec<Plan> {
    text.lines().filter_map(|line| {
        let after = line.split_once(':')?.1.trim_start();
        let id = after.get(..36)?;
        let valid = id.char_indices().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() });
        let rest = &after[36..];
        let name = rest.split_once('(').and_then(|(_, tail)| tail.rsplit_once(')')).map(|(name, _)| name.trim().to_owned())?;
        valid.then(|| Plan { id: id.to_ascii_lowercase(), name, active: rest.trim_end().ends_with('*') })
    }).collect()
}

pub fn plans() -> Vec<Plan> {
    run("powercfg.exe", &["/list"], Duration::from_secs(5)).map(|text| parse_plans(&text)).unwrap_or_default()
}

pub fn set_plan(id: &str) -> Result<(), String> {
    if !plans().iter().any(|plan| plan.id == id) {
        return Err("That power plan is gone".into());
    }
    run("powercfg.exe", &["/setactive", id], Duration::from_secs(5)).map(|_| ()).ok_or_else(|| "Couldn't switch the power plan".into())
}

// --- Windows services --------------------------------------------------------------------------------------------

/// `sc.exe query NAME`: "        STATE              : 4  RUNNING" → "Running".
pub fn parse_service_state(text: &str) -> Option<&'static str> {
    let line = text.lines().find(|line| line.trim_start().starts_with("STATE"))?;
    let code: u32 = line.split_once(':')?.1.split_whitespace().next()?.parse().ok()?;
    Some(match code {
        1 => "Stopped",
        2 => "Starting",
        3 => "Stopping",
        4 => "Running",
        5 => "Resuming",
        6 => "Pausing",
        7 => "Paused",
        _ => return None,
    })
}

pub fn service_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 256 && name.chars().all(|c| c.is_ascii_alphanumeric() || "_-.$ ".contains(c))
}

pub fn service_state(name: &str) -> String {
    if !service_ok(name) {
        return "Unavailable".into();
    }
    run("sc.exe", &["query", name], Duration::from_secs(5)).and_then(|text| parse_service_state(&text)).unwrap_or("Unavailable").into()
}

/// Starts, stops or restarts a service and waits (up to 12 s per step) for it to get there. Needs Open Dock to run
/// with the rights the service asks for.
pub fn service(name: &str, op: &str) -> Result<(), String> {
    if !service_ok(name) || !["start", "stop", "restart"].contains(&op) {
        return Err("Unknown service".into());
    }
    let wait = |want: &str| {
        let until = Instant::now() + Duration::from_secs(12);
        while Instant::now() < until {
            if service_state(name) == want {
                return true;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        false
    };
    if op != "start" {
        if service_state(name) != "Stopped" {
            let _ = run("sc.exe", &["stop", name], Duration::from_secs(5));
        }
        if !wait("Stopped") {
            return Err("The service didn't stop (Open Dock may need to run as administrator)".into());
        }
        if op == "stop" {
            return Ok(());
        }
    }
    if service_state(name) != "Running" {
        let _ = run("sc.exe", &["start", name], Duration::from_secs(5));
    }
    if wait("Running") { Ok(()) } else { Err("The service didn't start (Open Dock may need to run as administrator)".into()) }
}

// --- Virtual desktops ----------------------------------------------------------------------------------------------

/// Explorer's registry values: all desktops' ids (16 bytes each) and the current one's. Returns (index, count).
pub fn desktop_position(ids: &[u8], current: &[u8]) -> Option<(usize, usize)> {
    if ids.is_empty() || ids.len() % 16 != 0 || current.len() != 16 {
        return None;
    }
    let index = ids.chunks(16).position(|id| id == current)?;
    Some((index, ids.len() / 16))
}

#[cfg(windows)]
fn registry_binary(path: &str, name: &str) -> Option<Vec<u8>> {
    use windows::core::HSTRING;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_BINARY};
    let (path, name) = (HSTRING::from(path), HSTRING::from(name));
    let mut size = 0u32;
    // SAFETY: first call asks only for the size; the second writes at most `size` bytes into the buffer.
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, &path, &name, RRF_RT_REG_BINARY, None, None, Some(&mut size)).ok().ok()?;
        let mut data = vec![0u8; size as usize];
        RegGetValueW(HKEY_CURRENT_USER, &path, &name, RRF_RT_REG_BINARY, None, Some(data.as_mut_ptr().cast()), Some(&mut size)).ok().ok()?;
        data.truncate(size as usize);
        Some(data)
    }
}

/// Which virtual desktop is showing, and how many there are (Windows 10 and 11).
pub fn desktops() -> Value {
    #[cfg(windows)]
    {
        let key = r"Software\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops";
        let ids = registry_binary(key, "VirtualDesktopIDs");
        let current = registry_binary(key, "CurrentVirtualDesktop");
        if let (Some(ids), Some(current)) = (ids, current) {
            if let Some((index, count)) = desktop_position(&ids, &current) {
                return json!({ "index": index, "count": count });
            }
        }
        // One desktop: Windows writes no current id until a second exists.
        json!({ "index": 0, "count": 1 })
    }
    #[cfg(not(windows))]
    json!({ "index": 0, "count": 1 })
}

/// Moves `steps` desktops left (negative) or right with Ctrl+Win+arrow.
pub fn switch_desktop(steps: i64) -> Result<(), String> {
    let key = if steps < 0 { "LEFT" } else { "RIGHT" };
    for _ in 0..steps.unsigned_abs().min(20) {
        super::super::run_action(super::super::ClientAction::Hotkey { keys: vec!["CTRL".into(), "META".into(), key.into()] })?;
        std::thread::sleep(Duration::from_millis(120));
    }
    Ok(())
}

// --- Lock, displays off, power ------------------------------------------------------------------------------------

pub fn displays_off() -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, HWND_BROADCAST, SC_MONITORPOWER, WM_SYSCOMMAND};
        // Posted, not sent: a hung window must not hang this call. 2 = power off.
        // SAFETY: a broadcast system command with plain integer arguments.
        unsafe { PostMessageW(Some(HWND_BROADCAST), WM_SYSCOMMAND, WPARAM(SC_MONITORPOWER as usize), LPARAM(2)) }.map_err(|error| error.to_string())
    }
    #[cfg(not(windows))]
    Err("Not on this PC".into())
}

/// A power action the phone armed by holding its button: a one-time code good for 10 seconds.
pub struct PowerLease {
    armed: Mutex<Option<(String, String, Instant)>>,
}

impl PowerLease {
    pub const fn new() -> Self {
        Self { armed: Mutex::new(None) }
    }
    pub fn arm(&self, what: &str) -> String {
        use rand::RngCore;
        let mut bytes = [0u8; 12];
        rand::rng().fill_bytes(&mut bytes);
        let lease: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        *self.armed.lock().unwrap_or_else(|poison| poison.into_inner()) = Some((what.to_owned(), lease.clone(), Instant::now()));
        lease
    }
    /// True once for the armed action and its code, within 10 s.
    pub fn consume(&self, what: &str, lease: &str) -> bool {
        let taken = self.armed.lock().unwrap_or_else(|poison| poison.into_inner()).take();
        taken.is_some_and(|(armed, code, at)| armed == what && code == lease && at.elapsed() < Duration::from_secs(10))
    }
}

// --- Window layouts --------------------------------------------------------------------------------------------------

/// Places the front-most window of `app` (program name without ".exe") left, right, centre or maximized on its screen.
pub fn layout(app: &str, place: &str) -> Result<(), String> {
    let app = app.trim().trim_end_matches(".exe").to_ascii_lowercase();
    let window = super::super::open_windows::list(64).into_iter().find(|window| window.app == app).ok_or("That app has no open window")?;
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
        use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, ShowWindow, SWP_NOACTIVATE, SWP_NOZORDER, SW_MAXIMIZE, SW_RESTORE};
        let handle = HWND(window.id as usize as *mut _);
        // SAFETY: the handle was listed a moment ago; Windows rejects one that has since closed.
        unsafe {
            if place == "max" {
                let _ = ShowWindow(handle, SW_MAXIMIZE);
                return Ok(());
            }
            let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
            if !GetMonitorInfoW(MonitorFromWindow(handle, MONITOR_DEFAULTTONEAREST), &mut info).as_bool() {
                return Err("Couldn't find the window's screen".into());
            }
            let area = info.rcWork;
            let (w, h) = (area.right - area.left, area.bottom - area.top);
            let (x, y, width, height) = match place {
                "left" => (area.left, area.top, w / 2, h),
                "right" => (area.left + w / 2, area.top, w - w / 2, h),
                "center" => (area.left + w / 8, area.top + h / 8, w * 3 / 4, h * 3 / 4),
                "top" => (area.left, area.top, w, h / 2),
                "bottom" => (area.left, area.top + h / 2, w, h - h / 2),
                _ => return Err("Unknown layout".into()),
            };
            let _ = ShowWindow(handle, SW_RESTORE);
            SetWindowPos(handle, None, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE).map_err(|error| error.to_string())
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, place);
        Err("Not on this PC".into())
    }
}

// --- Display profiles --------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize, Serialize)]
#[serde(default)]
pub struct DisplayMode {
    pub width: u32,
    pub height: u32,
    /// Refresh rate; 0 keeps the current one.
    pub hz: u32,
}

/// Sets a display ("\\.\DISPLAY1") to a resolution and refresh rate.
pub fn display_mode(device: &str, mode: &DisplayMode) -> Result<(), String> {
    if !(320..=16384).contains(&mode.width) || !(200..=16384).contains(&mode.height) || mode.hz > 1000 {
        return Err("That resolution isn't valid".into());
    }
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Win32::Graphics::Gdi::{ChangeDisplaySettingsExW, EnumDisplaySettingsW, CDS_TYPE, DEVMODEW, DISP_CHANGE_SUCCESSFUL, DM_DISPLAYFREQUENCY, DM_PELSHEIGHT, DM_PELSWIDTH, ENUM_CURRENT_SETTINGS};
        let name = HSTRING::from(device);
        let mut current = DEVMODEW { dmSize: std::mem::size_of::<DEVMODEW>() as u16, ..Default::default() };
        // SAFETY: `current` is a DEVMODEW sized as Windows expects; the name is a valid wide string.
        unsafe {
            if !EnumDisplaySettingsW(&name, ENUM_CURRENT_SETTINGS, &mut current).as_bool() {
                return Err("That display isn't connected".into());
            }
            current.dmPelsWidth = mode.width;
            current.dmPelsHeight = mode.height;
            current.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT;
            if mode.hz > 0 {
                current.dmDisplayFrequency = mode.hz;
                current.dmFields |= DM_DISPLAYFREQUENCY;
            }
            let result = ChangeDisplaySettingsExW(&name, Some(&current), None, CDS_TYPE(0), None);
            if result == DISP_CHANGE_SUCCESSFUL { Ok(()) } else { Err("The display didn't accept that mode".into()) }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = device;
        Err("Not on this PC".into())
    }
}

// --- Single keys (presentation remote) ------------------------------------------------------------------------------

pub fn press(key: &str) -> Result<(), String> {
    use enigo::{Direction, Enigo, Keyboard, Settings};
    let key = match key {
        "B" => enigo::Key::Unicode('b'),
        other => super::super::parse_key(other)?,
    };
    let mut enigo = Enigo::new(&Settings::default()).map_err(|error| error.to_string())?;
    enigo.key(key, Direction::Click).map_err(|error| error.to_string())
}

/// Brings PowerPoint, LibreOffice Impress or Keynote forward and sends the slide key.
pub fn presentation(op: &str) -> Result<(), String> {
    let key = match op {
        "start" => "F5",
        "next" => "RIGHT",
        "prev" => "LEFT",
        "end" => "ESCAPE",
        "blank" => "B",
        _ => return Err("Unknown control".into()),
    };
    let window = super::super::open_windows::list(64).into_iter().find(|window| ["powerpnt", "soffice", "simpress", "keynote"].contains(&window.app.as_str()));
    if let Some(window) = window {
        super::super::open_windows::focus(window.id);
        std::thread::sleep(Duration::from_millis(150));
    }
    press(key)
}

// --- Batteries --------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Battery {
    pub name: String,
    pub level: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub charging: Option<bool>,
    pub kind: &'static str,
}

/// Guesses what a device is from its name, for the tile's icon.
pub fn battery_kind(name: &str) -> &'static str {
    let name = name.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| name.contains(word));
    if has(&["mouse", "mx master", "g pro", "deathadder", "viper", "basilisk"]) { "mouse" }
    else if has(&["keyboard", "keys", "mx mechanical", "k380", "k8"]) { "keyboard" }
    else if has(&["controller", "gamepad", "xbox", "dualsense", "dualshock", "joy-con", "8bitdo"]) { "controller" }
    else if has(&["buds", "airpods", "headphone", "headset", "wh-", "wf-", "earbuds", "bose", "jabra", "arctis", "beats"]) { "headphones" }
    else if has(&["pen", "stylus"]) { "pen" }
    else { "device" }
}

/// The lines the battery script prints: "level<TAB>name" for devices, "pc<TAB>level<TAB>charging" for this PC.
pub fn parse_batteries(text: &str) -> Vec<Battery> {
    let mut out: Vec<Battery> = Vec::new();
    for line in text.lines() {
        let parts: Vec<&str> = line.trim_end_matches('\r').split('\t').collect();
        let battery = match parts.as_slice() {
            ["pc", level, charging] => level.trim().parse::<u8>().ok().filter(|l| *l <= 100).map(|level| Battery { name: "This PC".into(), level, charging: Some(charging.trim() == "1"), kind: "laptop" }),
            [level, name] if !name.trim().is_empty() => level.trim().parse::<u8>().ok().filter(|l| *l <= 100).map(|level| Battery { name: name.trim().into(), level, charging: None, kind: battery_kind(name) }),
            _ => None,
        };
        // A Bluetooth device shows up once per profile (hands-free, stereo): one row each.
        if let Some(battery) = battery.filter(|b| !out.iter().any(|seen| seen.name == b.name)) {
            out.push(battery);
        }
    }
    out
}

const BATTERY_SCRIPT: &str = "$ErrorActionPreference='SilentlyContinue';\
$b=Get-CimInstance Win32_Battery|Select-Object -First 1;if($b){\"pc`t$($b.EstimatedChargeRemaining)`t$([int]($b.BatteryStatus -in 2,6,7,8,9))\"};\
Get-PnpDevice -PresentOnly -Class Bluetooth,HIDClass,AudioEndpoint,Media|ForEach-Object{$d=(Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2').Data;if($d -ne $null){\"$d`t$($_.FriendlyName)\"}}";

/// This PC's battery and the Bluetooth devices that report theirs. Slow (a few seconds), so callers cache it.
pub fn batteries() -> Vec<Battery> {
    #[cfg(windows)]
    return run("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", BATTERY_SCRIPT], Duration::from_secs(20)).map(|text| parse_batteries(&text)).unwrap_or_default();
    #[cfg(not(windows))]
    Vec::new()
}

// --- Processes, memory and disks ------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct App {
    pub name: String,
    /// Percent of the whole CPU.
    pub cpu: f32,
    /// Bytes.
    pub memory: u64,
    pub count: usize,
}

/// Processes grouped by program name, heaviest first by "cpu" or "memory".
pub fn group_apps(processes: impl Iterator<Item = (String, f32, u64)>, sort: &str, limit: usize) -> Vec<App> {
    let mut apps: Vec<App> = Vec::new();
    for (name, cpu, memory) in processes {
        let name = name.trim_end_matches(".exe").to_owned();
        if name.is_empty() || name.eq_ignore_ascii_case("idle") || name.eq_ignore_ascii_case("system idle process") {
            continue;
        }
        match apps.iter_mut().find(|app| app.name.eq_ignore_ascii_case(&name)) {
            Some(app) => {
                app.cpu += cpu;
                app.memory += memory;
                app.count += 1;
            }
            None => apps.push(App { name, cpu, memory, count: 1 }),
        }
    }
    if sort == "memory" {
        apps.sort_by(|a, b| b.memory.cmp(&a.memory));
    } else {
        apps.sort_by(|a, b| b.cpu.total_cmp(&a.cpu).then(b.memory.cmp(&a.memory)));
    }
    apps.truncate(limit);
    apps
}

/// Samples CPU over a moment, so a fresh System gives real percentages.
pub fn processes(sort: &str) -> Vec<App> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    let mut system = System::new();
    let kind = ProcessRefreshKind::nothing().with_cpu().with_memory();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL.max(Duration::from_millis(400)));
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get()) as f32;
    group_apps(system.processes().values().map(|process| (process.name().to_string_lossy().into_owned(), process.cpu_usage() / cores, process.memory())), sort, 12)
}

/// Ends every process of a program. Never Open Dock itself or Windows' own core processes.
pub fn end_app(name: &str) -> Result<usize, String> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    const PROTECTED: &[&str] = &["system", "csrss", "wininit", "winlogon", "smss", "services", "lsass", "dwm", "explorer", "svchost", "registry", "fontdrvhost", "open-dock-pc"];
    let name = name.trim().trim_end_matches(".exe");
    if name.is_empty() || PROTECTED.iter().any(|p| p.eq_ignore_ascii_case(name)) {
        return Err("That one can't be ended from the phone".into());
    }
    let mut system = System::new();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let own = std::process::id();
    let ended = system.processes().values()
        .filter(|process| process.pid().as_u32() != own && process.name().to_string_lossy().trim_end_matches(".exe").eq_ignore_ascii_case(name))
        .filter(|process| process.kill())
        .count();
    if ended == 0 { Err("Nothing to end".into()) } else { Ok(ended) }
}

pub fn meters() -> Value {
    use sysinfo::{Disks, System};
    let mut system = System::new();
    system.refresh_memory();
    let disks: Vec<Value> = Disks::new_with_refreshed_list().list().iter()
        .filter(|disk| disk.total_space() > 0)
        .map(|disk| json!({ "name": disk.name().to_string_lossy(), "mount": disk.mount_point().to_string_lossy(), "used": disk.total_space() - disk.available_space(), "total": disk.total_space() }))
        .collect();
    json!({
        "ram": { "used": system.used_memory(), "total": system.total_memory() },
        "swap": { "used": system.used_swap(), "total": system.total_swap() },
        "disks": disks,
        "uptime": System::uptime(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn power_plans() {
        let text = "\r\nExisting Power Schemes (* Active)\r\n-----------------------------------\r\nPower Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *\r\nPower Scheme GUID: 8C5E7FDA-E8BF-4A96-9A85-A6E23A8C635C  (High performance (custom))\r\nGUID du mode de gestion: a1841308-3541-4fab-bc81-f71556f20b4a  (Économie d’énergie)\r\nPower Scheme GUID: not-a-guid  (Broken)\r\n";
        assert_eq!(parse_plans(text), vec![
            Plan { id: "381b4222-f694-41f0-9685-ff5bb260df2e".into(), name: "Balanced".into(), active: true },
            Plan { id: "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c".into(), name: "High performance (custom)".into(), active: false },
            Plan { id: "a1841308-3541-4fab-bc81-f71556f20b4a".into(), name: "Économie d’énergie".into(), active: false },
        ]);
    }

    #[test]
    fn service_states() {
        let text = "\r\nSERVICE_NAME: Spooler\r\n        TYPE               : 110  WIN32_OWN_PROCESS\r\n        STATE              : 4  RUNNING\r\n                                (STOPPABLE, NOT_PAUSABLE)\r\n";
        assert_eq!(parse_service_state(text), Some("Running"));
        assert_eq!(parse_service_state("        STATE              : 1  STOPPED"), Some("Stopped"));
        assert_eq!(parse_service_state("[SC] EnumQueryServicesStatus:OpenService FAILED 1060"), None);
        assert!(service_ok("MySQL80") && !service_ok("a&b") && !service_ok(""));
    }

    #[test]
    fn virtual_desktops() {
        let ids: Vec<u8> = (0..48).collect();
        assert_eq!(desktop_position(&ids, &ids[16..32]), Some((1, 3)));
        assert_eq!(desktop_position(&ids, &[9; 16]), None);
        assert_eq!(desktop_position(&ids[..20], &ids[..16]), None);
    }

    #[test]
    fn batteries_from_the_script() {
        let text = "pc\t87\t1\r\n64\tWH-1000XM4 Hands-Free AG\r\n64\tWH-1000XM4 Hands-Free AG\r\n30\tMX Master 3S\r\n\tnameless\r\n150\tBroken\r\nxx\tAlso broken\r\n";
        assert_eq!(parse_batteries(text), vec![
            Battery { name: "This PC".into(), level: 87, charging: Some(true), kind: "laptop" },
            Battery { name: "WH-1000XM4 Hands-Free AG".into(), level: 64, charging: None, kind: "headphones" },
            Battery { name: "MX Master 3S".into(), level: 30, charging: None, kind: "mouse" },
        ]);
    }

    #[test]
    fn apps_grouped_and_sorted() {
        let list = vec![("chrome.exe".into(), 5.0, 100), ("Chrome.exe".into(), 3.0, 300), ("code.exe".into(), 10.0, 50), ("Idle".into(), 90.0, 0)].into_iter();
        let apps = group_apps(list, "cpu", 5);
        assert_eq!(apps.iter().map(|a| (a.name.as_str(), a.count)).collect::<Vec<_>>(), vec![("code", 1), ("chrome", 2)]);
        let list = vec![("a".into(), 1.0, 10), ("b".into(), 0.0, 20)].into_iter();
        assert_eq!(group_apps(list, "memory", 1)[0].name, "b");
    }

    #[test]
    fn power_lease_is_single_use_and_bound() {
        let lease = PowerLease::new();
        let code = lease.arm("sleep");
        assert!(!lease.consume("shutdown", &code));
        let code = lease.arm("sleep");
        assert!(lease.consume("sleep", &code));
        assert!(!lease.consume("sleep", &code));
    }
}
