//! The colour of the app in front, for the phone's page tint.

use std::sync::Mutex;

/// The average of an icon's colourful, opaque pixels as `#rrggbb`; None for a grey icon.
fn colour(rgba: &[u8]) -> Option<String> {
    let mut sum = [0u64; 3];
    let mut count = 0u64;
    for pixel in rgba.chunks_exact(4) {
        let (max, min) = (*pixel[..3].iter().max()?, *pixel[..3].iter().min()?);
        if pixel[3] >= 128 && max - min >= 48 {
            for (total, value) in sum.iter_mut().zip(pixel) {
                *total += u64::from(*value);
            }
            count += 1;
        }
    }
    (count > 0).then(|| format!("#{:02x}{:02x}{:02x}", sum[0] / count, sum[1] / count, sum[2] / count))
}

#[cfg(windows)]
fn of_program(path: &str) -> Option<String> {
    let bytes = super::win_icon::app_icon_png(path, 256 * 1024).ok()?;
    let mut reader = png::Decoder::new(bytes.as_slice()).read_info().ok()?;
    let mut pixels = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut pixels).ok()?;
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return None;
    }
    colour(&pixels[..info.buffer_size()])
}

#[cfg(not(windows))]
fn of_program(_path: &str) -> Option<String> {
    None
}

/// Tells connected phones the colour of the app in front, when that app changes.
pub fn follow(path: &str) {
    static LAST: Mutex<String> = Mutex::new(String::new());
    let Ok(mut last) = LAST.lock() else { return };
    if *last == path {
        return;
    }
    path.clone_into(&mut last);
    let message = serde_json::json!({ "type": "app_tint", "color": of_program(path) });
    let _ = super::phone_api::rings().send(message.to_string());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_colourful_pixels_and_ignores_clear_and_grey_ones() {
        let pixels = [30u8, 215, 96, 255, 255, 255, 255, 255, 0, 0, 0, 255, 250, 0, 0, 0];
        assert_eq!(colour(&pixels).as_deref(), Some("#1ed760"));
        assert_eq!(colour(&[128, 128, 128, 255, 0, 0, 0, 0]), None);
    }
}
