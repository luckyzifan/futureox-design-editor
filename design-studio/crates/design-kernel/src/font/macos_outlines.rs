//! In-process macOS CoreText outline bridge via `futureox-design-native-accel`.
//! Only fixed glyph selectors cross the C ABI; no font files or text leave the process.
use crate::font_glyph_cache::Command;

pub(super) fn available() -> bool {
    futureox_design_native_accel::macos_pingfang_available()
}

pub(super) fn outline(display: bool, glyph: u16, units: i32) -> Option<(Vec<Command>, f64)> {
    let (segments, advance) =
        futureox_design_native_accel::macos_pingfang_outline(display, glyph, units)?;
    let commands = segments
        .into_iter()
        .map(|seg| match seg {
            futureox_design_native_accel::OutlineSegment::Move(x, y) => Command::Move(x, y),
            futureox_design_native_accel::OutlineSegment::Line(x, y) => Command::Line(x, y),
            futureox_design_native_accel::OutlineSegment::Quad(a, b, x, y) => {
                Command::Quad(a, b, x, y)
            }
            futureox_design_native_accel::OutlineSegment::Cubic(a, b, c, d, x, y) => {
                Command::Cubic(a, b, c, d, x, y)
            }
            futureox_design_native_accel::OutlineSegment::Close => Command::Close,
        })
        .collect();
    Some((commands, advance))
}
