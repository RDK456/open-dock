//! The window switcher widget: the PC's open app windows, and bringing one to the front.

/// One open window. `id` is its handle, only ever handed back to `focus`, which checks it is still listed.
#[derive(Clone, Debug, serde::Serialize)]
pub(super) struct OpenWindow {
    pub id: u64,
    /// The program file without ".exe", lower case, like the app dial's names.
    pub app: String,
    pub title: String,
    #[serde(skip)]
    pub path: String,
}

/// App windows a person would Alt+Tab to, front-most first, at most `limit`.
pub(super) fn list(limit: usize) -> Vec<OpenWindow> {
    #[cfg(windows)]
    {
        imp::list(limit)
    }
    #[cfg(not(windows))]
    {
        let _ = limit;
        Vec::new()
    }
}

/// Restores and focuses a listed window; false when it is gone.
pub(super) fn focus(id: u64) -> bool {
    #[cfg(windows)]
    {
        imp::list(usize::MAX).iter().any(|window| window.id == id) && imp::focus(id)
    }
    #[cfg(not(windows))]
    {
        let _ = id;
        false
    }
}

#[cfg(windows)]
mod imp {
    use super::OpenWindow;
    use windows::core::BOOL;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::System::Threading::{
        AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GetForegroundWindow, GetWindow, GetWindowLongW, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindow, GWL_EXSTYLE, GW_OWNER, SW_RESTORE, WS_EX_TOOLWINDOW,
    };

    fn path(pid: u32) -> Option<String> {
        // SAFETY: the handle is closed below; the buffer outlives the call and its length is passed with it.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buffer = [0u16; 1024];
            let mut len = buffer.len() as u32;
            let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, windows::core::PWSTR(buffer.as_mut_ptr()), &mut len).is_ok();
            let _ = CloseHandle(process);
            ok.then(|| String::from_utf16_lossy(&buffer[..len as usize]))
        }
    }

    /// A Store (packaged) app's id, like "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App". Its .exe has only a plain
    /// icon; the shell finds the real one through this id.
    fn package_id(pid: u32) -> Option<String> {
        use windows::Win32::Storage::Packaging::Appx::GetApplicationUserModelId;
        // SAFETY: the handle is closed below; the buffer outlives the call and its length is passed with it.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buffer = [0u16; 512];
            let mut len = buffer.len() as u32;
            let ok = GetApplicationUserModelId(process, &mut len, Some(windows::core::PWSTR(buffer.as_mut_ptr()))).is_ok();
            let _ = CloseHandle(process);
            ok.then(|| String::from_utf16_lossy(&buffer[..len.saturating_sub(1) as usize]))
        }
    }

    unsafe extern "system" fn collect(window: HWND, found: LPARAM) -> BOOL {
        // SAFETY: `found` is the Vec that `list` passes in and keeps alive for the whole EnumWindows call.
        let found = unsafe { &mut *(found.0 as *mut Vec<HWND>) };
        found.push(window);
        BOOL(1)
    }

    pub fn list(limit: usize) -> Vec<OpenWindow> {
        let mut handles: Vec<HWND> = Vec::new();
        // SAFETY: the callback only pushes into `handles`, which outlives the call.
        unsafe {
            let _ = EnumWindows(Some(collect), LPARAM(&mut handles as *mut Vec<HWND> as isize));
        }
        let me = std::process::id();
        let mut out = Vec::new();
        for window in handles {
            if out.len() >= limit {
                break;
            }
            // SAFETY: plain queries on a window handle; a window that closed meanwhile just fails them.
            unsafe {
                if !IsWindowVisible(window).as_bool() || GetWindow(window, GW_OWNER).is_ok_and(|owner| !owner.is_invalid()) {
                    continue;
                }
                if GetWindowLongW(window, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 {
                    continue;
                }
                // Suspended Store apps and windows on other virtual desktops are "cloaked": listed but not shown.
                let mut cloaked = 0u32;
                if DwmGetWindowAttribute(window, DWMWA_CLOAKED, &mut cloaked as *mut u32 as *mut _, 4).is_ok() && cloaked != 0 {
                    continue;
                }
                let length = GetWindowTextLengthW(window);
                if length <= 0 {
                    continue;
                }
                let mut text = vec![0u16; length as usize + 1];
                let copied = GetWindowTextW(window, &mut text);
                let title = String::from_utf16_lossy(&text[..copied.max(0) as usize]);
                let mut pid = 0;
                GetWindowThreadProcessId(window, Some(&mut pid));
                if pid == 0 || pid == me {
                    continue;
                }
                let path = path(pid).unwrap_or_default();
                let app = std::path::Path::new(&path).file_stem().map(|stem| stem.to_string_lossy().to_lowercase()).unwrap_or_default();
                // The taskbar and desktop are windows too.
                if app.is_empty() || (app == "explorer" && (title == "Program Manager" || title.is_empty())) {
                    continue;
                }
                // A Store app's icon comes from its Start entry, not its .exe.
                let path = package_id(pid).filter(|id| !id.is_empty()).map(|id| format!("{}{id}", crate::win_apps::SHELL_PREFIX)).unwrap_or(path);
                out.push(OpenWindow { id: window.0 as usize as u64, app, title, path });
            }
        }
        out
    }

    pub fn focus(id: u64) -> bool {
        let window = HWND(id as usize as *mut _);
        // SAFETY: `id` came from `list` a moment ago; Windows rejects a handle that has since closed.
        unsafe {
            if IsIconic(window).as_bool() {
                let _ = ShowWindow(window, SW_RESTORE);
            }
            // Windows only lets the app in front hand focus on, so borrow its input queue for the switch.
            let front = GetWindowThreadProcessId(GetForegroundWindow(), None);
            let mine = GetCurrentThreadId();
            let joined = front != 0 && front != mine && AttachThreadInput(mine, front, true).as_bool();
            let _ = BringWindowToTop(window);
            let ok = SetForegroundWindow(window).as_bool();
            if joined {
                let _ = AttachThreadInput(mine, front, false);
            }
            ok
        }
    }
}

#[cfg(test)]
mod tests {
    /// Needs a desktop with windows open: cargo test live_windows -- --ignored --nocapture
    #[test]
    #[ignore]
    fn live_windows() {
        let windows = super::list(24);
        for window in &windows {
            println!("{} {} {:?}", window.id, window.app, window.title);
        }
        assert!(windows.iter().all(|window| !window.app.is_empty() && !window.title.is_empty()));
    }
}
