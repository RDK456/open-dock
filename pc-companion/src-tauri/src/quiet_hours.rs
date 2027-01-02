//! Turns on Windows' Do Not Disturb while a game is in front, and puts back what was there before.
//! Windows has no public call for this; the shell's own one is used, so any failure just leaves things as they are.

use std::{ffi::c_void, sync::Mutex};
use windows::core::{GUID, HRESULT, PCWSTR, PWSTR};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_LOCAL_SERVER, COINIT_MULTITHREADED};
use windows::core::{IUnknown, Interface};

const SETTINGS: GUID = GUID::from_u128(0xf53321fa_34f8_4b7f_b9a3_361877cb94cf);
const ISETTINGS: GUID = GUID::from_u128(0x6bff4732_81ec_4ffb_ae67_b6c1bc29631f);
const PRIORITY: &str = "Microsoft.QuietHoursProfile.PriorityOnly";
const OFF: &str = "Microsoft.QuietHoursProfile.Unrestricted";

/// The start of the shell interface: IUnknown, then the chosen profile's getter and setter.
#[repr(C)]
struct Table {
    unknown: [usize; 3],
    get: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT,
    put: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT,
}

/// The profile in use; with `set`, changes it first. Runs on a thread of its own, so COM is ours to start and stop.
fn profile(set: Option<String>) -> Option<String> {
    std::thread::spawn(move || unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()?;
        let found = (|| {
            let unknown: IUnknown = CoCreateInstance(&SETTINGS, None, CLSCTX_LOCAL_SERVER).ok()?;
            let mut raw = std::ptr::null_mut();
            unknown.query(&ISETTINGS, &mut raw).ok().ok()?;
            let settings = IUnknown::from_raw(raw);
            let table = &**(settings.as_raw() as *const *const Table);
            if let Some(id) = set {
                let id: Vec<u16> = id.encode_utf16().chain(Some(0)).collect();
                (table.put)(settings.as_raw(), PCWSTR(id.as_ptr())).ok().ok()?;
            }
            let mut text = PWSTR::null();
            (table.get)(settings.as_raw(), &mut text).ok().ok()?;
            if text.is_null() {
                return None;
            }
            let id = text.to_string().ok();
            CoTaskMemFree(Some(text.0 as *const c_void));
            id
        })();
        CoUninitialize();
        found
    })
    .join()
    .ok()
    .flatten()
}

static BEFORE: Mutex<Option<String>> = Mutex::new(None);

pub(crate) fn game_started() {
    let Ok(mut before) = BEFORE.lock() else { return };
    // Already quiet: nothing to do, and nothing to undo later.
    if before.is_none() && profile(None).as_deref() == Some(OFF) && profile(Some(PRIORITY.into())).is_some() {
        *before = Some(OFF.into());
    }
}

/// Puts the earlier setting back, unless it was changed by hand in the meantime.
pub(crate) fn game_ended() {
    let Some(before) = BEFORE.lock().ok().and_then(|mut before| before.take()) else { return };
    if profile(None).as_deref() == Some(PRIORITY) {
        profile(Some(before));
    }
}

#[cfg(test)]
mod tests {
    /// Turns Do Not Disturb on for a moment and puts it back: `cargo test --lib quiet_hours_live -- --ignored --nocapture`.
    #[test]
    #[ignore = "talks to this PC's shell"]
    fn quiet_hours_live() {
        let now = super::profile(None);
        println!("{now:?}");
        assert!(now.as_deref().is_some_and(|id| id.starts_with("Microsoft.QuietHoursProfile.")));
        super::game_started();
        let during = super::profile(None);
        super::game_ended();
        assert_ne!(during.as_deref(), Some(super::OFF));
        assert_eq!(super::profile(None), now);
    }
}
