//! The Windows sound system for the audio deck: every speaker and microphone with its volume, mute, left/right
//! channels and live peak, every app's audio sessions, the default device per role, and loopback capture of what an
//! output plays (spectrum bars and listening on the phone). Other platforms report no audio.
use serde::Serialize;

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Device {
    pub(crate) id: String,
    pub(crate) name: String,
    /// "output" or "input".
    pub(crate) direction: &'static str,
    pub(crate) volume: u8,
    pub(crate) muted: bool,
    pub(crate) peak: f32,
    /// Left and right channel levels when the device has two or more channels.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) channels: Option<[u8; 2]>,
    /// Roles (0 console, 1 multimedia, 2 communications) this device is the default for.
    pub(crate) default_for: Vec<u8>,
}

/// One app's sessions on the default output, together: the loudest peak, the first session's volume and mute.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppAudio {
    pub(crate) app: String,
    pub(crate) volume: u8,
    pub(crate) muted: bool,
    pub(crate) peak: f32,
    pub(crate) active: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
pub(crate) struct Audio {
    pub(crate) available: bool,
    pub(crate) devices: Vec<Device>,
    pub(crate) apps: Vec<AppAudio>,
}

pub(crate) fn percent(scalar: f32) -> u8 {
    (scalar * 100.0).round().clamp(0.0, 100.0) as u8
}

#[cfg(windows)]
mod imp {
    use super::{percent, AppAudio, Audio, Device};
    use crate::app_volume::imp::{name_of, path, with_com};
    use windows::core::{Interface, GUID};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Media::Audio::Endpoints::{IAudioEndpointVolume, IAudioMeterInformation};
    use windows::Win32::Media::Audio::{
        eCapture, eCommunications, eConsole, eMultimedia, eRender, AudioSessionStateActive, EDataFlow, IAudioSessionControl2,
        IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL, STGM_READ};

    fn enumerator() -> windows::core::Result<IMMDeviceEnumerator> {
        // SAFETY: a plain COM call.
        unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
    }

    fn id_of(device: &IMMDevice) -> Option<String> {
        // SAFETY: the id string is copied before its memory is freed.
        unsafe {
            let raw = device.GetId().ok()?;
            let text = raw.to_string().ok();
            CoTaskMemFree(Some(raw.0 as _));
            text
        }
    }

    pub(super) fn device(id: &str) -> Option<IMMDevice> {
        let wide: Vec<u16> = id.encode_utf16().chain(Some(0)).collect();
        // SAFETY: the wide string outlives the call.
        unsafe { enumerator().ok()?.GetDevice(windows::core::PCWSTR(wide.as_ptr())).ok() }
    }

    fn list(flow: EDataFlow, direction: &'static str, out: &mut Vec<Device>) -> Option<()> {
        // SAFETY: plain COM calls on interfaces owned here.
        unsafe {
            let devices = enumerator().ok()?;
            let defaults: Vec<Option<String>> = [eConsole, eMultimedia, eCommunications]
                .iter()
                .map(|role| devices.GetDefaultAudioEndpoint(flow, *role).ok().and_then(|device| id_of(&device)))
                .collect();
            let collection = devices.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE).ok()?;
            for index in 0..collection.GetCount().ok()? {
                let Ok(device) = collection.Item(index) else { continue };
                let Some(id) = id_of(&device) else { continue };
                let Ok(volume) = device.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None) else { continue };
                let name = device.OpenPropertyStore(STGM_READ).ok()
                    .and_then(|store| store.GetValue(&PKEY_Device_FriendlyName).ok())
                    .map(|value| value.to_string())
                    .unwrap_or_else(|| if direction == "output" { "Speakers".into() } else { "Microphone".into() });
                let peak = device.Activate::<IAudioMeterInformation>(CLSCTX_ALL, None).ok().and_then(|meter| meter.GetPeakValue().ok()).unwrap_or(0.0);
                let channels = (volume.GetChannelCount().unwrap_or(0) >= 2)
                    .then(|| Some([percent(volume.GetChannelVolumeLevelScalar(0).ok()?), percent(volume.GetChannelVolumeLevelScalar(1).ok()?)]))
                    .flatten();
                let default_for = defaults.iter().enumerate().filter(|(_, default)| default.as_deref() == Some(id.as_str())).map(|(role, _)| role as u8).collect();
                out.push(Device {
                    id,
                    name,
                    direction,
                    volume: percent(volume.GetMasterVolumeLevelScalar().unwrap_or(0.0)),
                    muted: volume.GetMute().map(|muted| muted.as_bool()).unwrap_or(false),
                    peak,
                    channels,
                    default_for,
                });
            }
            Some(())
        }
    }

    /// Every session of every app on the default output: (app name, volume control, peak, active).
    pub(super) fn sessions() -> Vec<(String, ISimpleAudioVolume, f32, bool)> {
        // SAFETY: plain COM calls on interfaces owned here.
        unsafe {
            let read = || -> windows::core::Result<Vec<(String, ISimpleAudioVolume, f32, bool)>> {
                let manager: IAudioSessionManager2 = enumerator()?.GetDefaultAudioEndpoint(eRender, eConsole)?.Activate(CLSCTX_ALL, None)?;
                let list = manager.GetSessionEnumerator()?;
                let mut out = Vec::new();
                let own = std::process::id();
                for index in 0..list.GetCount()? {
                    let Ok(control) = list.GetSession(index) else { continue };
                    let Ok(control2) = control.cast::<IAudioSessionControl2>() else { continue };
                    let Ok(pid) = control2.GetProcessId() else { continue };
                    // The system sounds session (pid 0) and Open Dock's own sounds stay out of the mixer.
                    if pid == 0 || pid == own {
                        continue;
                    }
                    let Some(name) = path(pid).as_deref().and_then(name_of) else { continue };
                    let Ok(volume) = control.cast::<ISimpleAudioVolume>() else { continue };
                    let peak = control.cast::<IAudioMeterInformation>().ok().and_then(|meter| meter.GetPeakValue().ok()).unwrap_or(0.0);
                    let active = control.GetState().is_ok_and(|state| state == AudioSessionStateActive);
                    out.push((name, volume, peak, active));
                }
                Ok(out)
            };
            read().unwrap_or_default()
        }
    }

    pub(super) fn read() -> Audio {
        with_com(|| {
            let mut devices = Vec::new();
            let available = list(eRender, "output", &mut devices).is_some() && list(eCapture, "input", &mut devices).is_some();
            let mut apps: Vec<AppAudio> = Vec::new();
            for (app, volume, peak, active) in sessions() {
                if let Some(known) = apps.iter_mut().find(|known| known.app == app) {
                    known.peak = known.peak.max(peak);
                    known.active |= active;
                    continue;
                }
                // SAFETY: COM calls on a live interface.
                let (level, muted) = unsafe { (volume.GetMasterVolume().unwrap_or(0.0), volume.GetMute().map(|m| m.as_bool()).unwrap_or(false)) };
                apps.push(AppAudio { app, volume: percent(level), muted, peak, active });
            }
            apps.sort_by(|a, b| a.app.cmp(&b.app));
            Audio { available, devices, apps }
        })
    }

    pub(super) fn set_device(id: &str, volume: Option<u8>, muted: Option<bool>, channel: Option<u32>) -> bool {
        with_com(|| {
            let Some(endpoint) = device(id).and_then(|device| unsafe { device.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None) }.ok()) else { return false };
            // SAFETY: COM calls on a live interface.
            unsafe {
                if let Some(level) = volume {
                    let scalar = level.min(100) as f32 / 100.0;
                    let set = match channel {
                        Some(channel) => endpoint.SetChannelVolumeLevelScalar(channel, scalar, std::ptr::null()),
                        None => endpoint.SetMasterVolumeLevelScalar(scalar, std::ptr::null()),
                    };
                    if set.is_err() {
                        return false;
                    }
                }
                muted.is_none_or(|muted| endpoint.SetMute(muted, std::ptr::null()).is_ok())
            }
        })
    }

    pub(super) fn set_app(app: &str, volume: Option<u8>, muted: Option<bool>) -> bool {
        with_com(|| {
            let mut found = false;
            for (_, control, _, _) in sessions().into_iter().filter(|(name, ..)| name == app) {
                // SAFETY: COM calls on a live interface.
                unsafe {
                    found |= volume.is_none_or(|level| control.SetMasterVolume(level.min(100) as f32 / 100.0, std::ptr::null()).is_ok())
                        && muted.is_none_or(|muted| control.SetMute(muted, std::ptr::null()).is_ok());
                }
            }
            found
        })
    }

    /// Makes a device the default for one role, or every role (None). The IPolicyConfig call Sound settings use.
    pub(super) fn set_default(id: &str, role: Option<u8>) -> bool {
        const CLSID_POLICY_CONFIG: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
        const IID_POLICY_CONFIG: GUID = GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);
        type SetDefaultEndpoint = unsafe extern "system" fn(*mut std::ffi::c_void, windows::core::PCWSTR, windows::Win32::Media::Audio::ERole) -> windows::core::HRESULT;
        let roles = match role {
            Some(0) => vec![eConsole],
            Some(1) => vec![eMultimedia],
            Some(2) => vec![eCommunications],
            _ => vec![eConsole, eMultimedia, eCommunications],
        };
        let wide: Vec<u16> = id.encode_utf16().chain(Some(0)).collect();
        with_com(|| unsafe {
            // SAFETY: the object is created, queried and released here; SetDefaultEndpoint is vtable slot 13.
            let Ok(unknown) = CoCreateInstance::<_, windows::core::IUnknown>(&CLSID_POLICY_CONFIG, None, CLSCTX_ALL) else { return false };
            let mut raw = std::ptr::null_mut();
            if unknown.query(&IID_POLICY_CONFIG, &mut raw).is_err() || raw.is_null() {
                return false;
            }
            let config = windows::core::IUnknown::from_raw(raw);
            let vtable = *(raw as *const *const usize);
            let set: SetDefaultEndpoint = std::mem::transmute(*vtable.add(13));
            roles.into_iter().all(|role| set(config.as_raw(), windows::core::PCWSTR(wide.as_ptr()), role).is_ok())
        })
    }
}

/// The speakers, microphones and app sessions right now.
pub(crate) fn read() -> Audio {
    #[cfg(windows)]
    return imp::read();
    #[cfg(not(windows))]
    Audio::default()
}

/// Sets a device's volume (whole, or channel 0 left / 1 right) and mute.
pub(crate) fn set_device(id: &str, volume: Option<u8>, muted: Option<bool>, channel: Option<u32>) -> bool {
    #[cfg(windows)]
    return imp::set_device(id, volume, muted, channel);
    #[cfg(not(windows))]
    {
        let _ = (id, volume, muted, channel);
        false
    }
}

/// Sets every session of an app.
pub(crate) fn set_app(app: &str, volume: Option<u8>, muted: Option<bool>) -> bool {
    #[cfg(windows)]
    return imp::set_app(app, volume, muted);
    #[cfg(not(windows))]
    {
        let _ = (app, volume, muted);
        false
    }
}

pub(crate) fn set_default(id: &str, role: Option<u8>) -> bool {
    #[cfg(windows)]
    return imp::set_default(id, role);
    #[cfg(not(windows))]
    {
        let _ = (id, role);
        false
    }
}

/// Loopback capture of an output ("" is the default), handing interleaved stereo f32 frames to `sink` until it
/// returns false. Fails when the device can't be opened or plays a format other than 32-bit float.
pub(crate) fn capture(device: &str, mut sink: impl FnMut(&[f32], u32) -> bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Media::Audio::{
            eConsole, eRender, IAudioCaptureClient, IAudioClient, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK,
        };
        use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL};
        crate::app_volume::imp::with_com(|| unsafe {
            // SAFETY: COM calls on interfaces owned here; the mix format is freed after Initialize copied it, and each
            // buffer is read within its GetBuffer/ReleaseBuffer pair at the length Windows gave.
            let endpoint = if device.is_empty() {
                let devices: windows::Win32::Media::Audio::IMMDeviceEnumerator =
                    CoCreateInstance(&windows::Win32::Media::Audio::MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
                devices.GetDefaultAudioEndpoint(eRender, eConsole).map_err(|e| e.to_string())?
            } else {
                imp::device(device).ok_or("That output is unavailable")?
            };
            let client: IAudioClient = endpoint.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
            let format = client.GetMixFormat().map_err(|e| e.to_string())?;
            let (channels, rate, bits) = ((*format).nChannels as usize, (*format).nSamplesPerSec, (*format).wBitsPerSample);
            let init = client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 2_000_000, 0, format, None);
            CoTaskMemFree(Some(format as _));
            init.map_err(|e| e.to_string())?;
            if bits != 32 || channels == 0 {
                return Err("The output plays a format other than 32-bit float".into());
            }
            let capture: IAudioCaptureClient = client.GetService().map_err(|e| e.to_string())?;
            client.Start().map_err(|e| e.to_string())?;
            let mut stereo = Vec::new();
            let result = loop {
                std::thread::sleep(std::time::Duration::from_millis(15));
                let mut alive = true;
                while capture.GetNextPacketSize().unwrap_or(0) > 0 {
                    let (mut data, mut frames, mut flags) = (std::ptr::null_mut(), 0u32, 0u32);
                    if capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None).is_err() {
                        break;
                    }
                    stereo.clear();
                    let samples = std::slice::from_raw_parts(data as *const f32, frames as usize * channels);
                    for frame in samples.chunks_exact(channels) {
                        let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
                        let left = if silent { 0.0 } else { frame[0] };
                        stereo.extend_from_slice(&[left, if silent { 0.0 } else { *frame.get(1).unwrap_or(&left) }]);
                    }
                    let _ = capture.ReleaseBuffer(frames);
                    alive &= sink(&stereo, rate);
                }
                // An idle output sends no packets; the sink still hears from us so it can stop.
                if !alive || !sink(&[], rate) {
                    break Ok(());
                }
            };
            let _ = client.Stop();
            result
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (device, &mut sink);
        Err("Capturing PC audio is only on Windows".into())
    }
}
