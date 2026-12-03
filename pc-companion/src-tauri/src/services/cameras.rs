//! IP cameras for the camera tile. Their addresses carry passwords, so they stay on this PC: the phone gets pictures
//! and one of a few fixed states. An RTSP camera goes through ffmpeg (a couple of JPEG frames a second, at most 1280
//! wide); an http(s) address is read as a JPEG snapshot each second. A camera is pulled only while a tile shows it.
use std::collections::HashMap;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::AsyncReadExt;

use super::{lines, now_ms, publish, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Camera {
    pub name: String,
    /// rtsp://user:pass@host/stream, or an http(s) JPEG snapshot address.
    pub url: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub cameras: Vec<Camera>,
    /// Pictures a second, 1 or 2.
    pub fps: u8,
}

const MAX_FRAME: usize = 1_000_000;

/// Splits a byte stream of back-to-back JPEGs (ffmpeg's image2pipe) into whole images.
#[derive(Default)]
pub struct Splitter {
    buffer: Vec<u8>,
}

impl Splitter {
    /// Adds bytes; returns the newest whole image they completed, if any.
    pub fn push(&mut self, bytes: &[u8]) -> Option<Vec<u8>> {
        self.buffer.extend_from_slice(bytes);
        let mut newest = None;
        loop {
            let Some(start) = self.buffer.windows(2).position(|pair| pair == [0xff, 0xd8]) else {
                // A trailing 0xff may be half of the next picture's start marker.
                let keep = self.buffer.last() == Some(&0xff);
                self.buffer.clear();
                if keep {
                    self.buffer.push(0xff);
                }
                break;
            };
            let Some(end) = self.buffer[start + 2..].windows(2).position(|pair| pair == [0xff, 0xd9]).map(|end| start + 2 + end + 2) else {
                self.buffer.drain(..start);
                if self.buffer.len() > MAX_FRAME {
                    self.buffer.clear();
                }
                break;
            };
            newest = Some(self.buffer[start..end].to_vec());
            self.buffer.drain(..end);
        }
        newest
    }
}

fn jpeg_url(bytes: &[u8]) -> String {
    format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

type Frames = std::sync::Arc<std::sync::Mutex<HashMap<String, (String, Option<String>, u64)>>>;

async fn pull(camera: Camera, fps: u8, frames: Frames) {
    let set = |state: &str, image: Option<String>| {
        if let Ok(mut all) = frames.lock() {
            let entry = all.entry(camera.name.clone()).or_insert((String::new(), None, 0));
            entry.0 = state.to_owned();
            if image.is_some() {
                entry.1 = image;
                entry.2 = now_ms();
            }
        }
    };
    loop {
        if camera.url.starts_with("http://") || camera.url.starts_with("https://") {
            match super::http().get(&camera.url).send().await.and_then(reqwest::Response::error_for_status) {
                Ok(response) => match response.bytes().await {
                    Ok(bytes) if bytes.len() <= MAX_FRAME && bytes.starts_with(&[0xff, 0xd8]) => set("live", Some(jpeg_url(&bytes))),
                    _ => set("badPicture", None),
                },
                Err(error) => set(if super::error_kind(&error) == "auth" { "auth" } else { "unreachable" }, None),
            }
            tokio::time::sleep(Duration::from_millis(1000 / u64::from(fps))).await;
            continue;
        }
        let rate = fps.to_string();
        let mut command = tokio::process::Command::new("ffmpeg");
        command
            .args(["-nostdin", "-loglevel", "error", "-rtsp_transport", "tcp", "-i", &camera.url, "-vf", &format!("fps={rate},scale='min(1280,iw)':-2"), "-q:v", "7", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"])
            .stdout(std::process::Stdio::piped())
            // ffmpeg's messages can hold the address and its password: they go nowhere.
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let Ok(mut child) = command.spawn() else {
            set("noFfmpeg", None);
            tokio::time::sleep(Duration::from_secs(30)).await;
            continue;
        };
        set("connecting", None);
        let mut stdout = child.stdout.take();
        let mut splitter = Splitter::default();
        let mut chunk = vec![0; 64 * 1024];
        while let Some(out) = stdout.as_mut() {
            match tokio::time::timeout(Duration::from_secs(15), out.read(&mut chunk)).await {
                Ok(Ok(read)) if read > 0 => {
                    if let Some(image) = splitter.push(&chunk[..read]) {
                        set("live", Some(jpeg_url(&image)));
                    }
                }
                _ => break,
            }
        }
        let _ = child.kill().await;
        set("unreachable", None);
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

pub async fn run(mut ctx: Ctx) {
    let settings = ctx.config.cameras.clone();
    let fps = settings.fps.clamp(1, 2);
    let frames: Frames = Default::default();
    let mut running: HashMap<String, tokio::task::JoinHandle<()>> = HashMap::new();
    loop {
        let wanted: Vec<String> = ctx.tiles().iter().flat_map(|tile| lines(&tile.target)).collect();
        let shown: Vec<&Camera> = settings.cameras.iter().filter(|camera| !camera.name.is_empty() && (wanted.is_empty() || wanted.iter().any(|name| name.eq_ignore_ascii_case(&camera.name)))).take(4).collect();
        running.retain(|name, task| {
            let keep = shown.iter().any(|camera| &camera.name == name);
            if !keep {
                task.abort();
            }
            keep
        });
        for camera in &shown {
            running.entry(camera.name.clone()).or_insert_with(|| tokio::spawn(pull((*camera).clone(), fps, frames.clone())));
        }
        let list: Vec<_> = frames.lock().map(|all| shown.iter().map(|camera| {
            let (state, image, at) = all.get(&camera.name).cloned().unwrap_or(("connecting".into(), None, 0));
            json!({ "name": camera.name, "state": state, "image": image, "at": at })
        }).collect()).unwrap_or_default();
        publish("camera", json!({ "cameras": list, "names": settings.cameras.iter().map(|camera| &camera.name).collect::<Vec<_>>() }));
        if ctx.sleep(Duration::from_millis(500 / u64::from(fps))).await.is_none() && running.is_empty() {
            ctx.sleep(Duration::from_secs(5)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_back_to_back_jpegs() {
        let one = [0xff, 0xd8, 1, 2, 0xff, 0xd9];
        let two = [0xff, 0xd8, 3, 0xff, 0xd9];
        let mut splitter = Splitter::default();
        assert_eq!(splitter.push(&[0, 0xff, 0xd8, 1]), None);
        assert_eq!(splitter.push(&[2, 0xff, 0xd9, 0xff]), Some(one.to_vec()));
        assert_eq!(splitter.push(&[0xd8, 3, 0xff, 0xd9]), Some(two.to_vec()));
        let mut both = one.to_vec();
        both.extend_from_slice(&two);
        assert_eq!(splitter.push(&both), Some(two.to_vec()), "the newest whole picture wins");
        assert_eq!(splitter.push(&[7, 7, 7]), None);
    }
}
