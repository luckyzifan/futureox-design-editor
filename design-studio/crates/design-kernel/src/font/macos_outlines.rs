//! In-process macOS CoreText outline bridge via `futureox-design-native-accel`.
//! Only fixed glyph selectors cross the C ABI; no font files or text leave the process.
use crate::font_glyph_cache::Command;

pub(super) fn available() -> bool {
    futureox_design_native_accel::macos_pingfang_available()
}

pub(super) fn outline(display: bool, glyph: u16, units: i32) -> Option<(Vec<Command>, f64)> {
    futureox_design_native_accel::macos_pingfang_outline(display, glyph, units)
}
