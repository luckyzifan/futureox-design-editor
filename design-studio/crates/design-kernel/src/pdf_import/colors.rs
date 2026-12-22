use super::{Paint, clamp_unit};

pub(super) fn rgb_from_gray(v: f64) -> [f64; 3] {
    [v, v, v]
}

pub(super) fn rgb_from_cmyk(c: f64, m: f64, y: f64, k: f64) -> [f64; 3] {
    let (c, m, y, k) = (clamp_unit(c), clamp_unit(m), clamp_unit(y), clamp_unit(k));
    [
        (1. - c) * (1. - k),
        (1. - m) * (1. - k),
        (1. - y) * (1. - k),
    ]
}

pub(super) fn color_hex(rgb: [f64; 3]) -> String {
    let bytes = rgb.map(|c| (clamp_unit(c) * 255.).round() as u8);
    format!("#{:02x}{:02x}{:02x}", bytes[0], bytes[1], bytes[2])
}

pub(super) fn solid_paint(color: [f64; 3], opacity: f64) -> Paint {
    Paint {
        color: color_hex(color),
        opacity: clamp_unit(opacity),
        ..Paint::blank("solid")
    }
}

pub(super) fn data_uri(mime: &str, bytes: &[u8]) -> String {
    crate::data_uri::encode_base64(mime, bytes)
}
