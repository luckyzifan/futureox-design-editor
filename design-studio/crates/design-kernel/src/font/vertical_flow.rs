use super::{Glyph, Node, TextStyle};

/// Ideographic / CJK scripts eligible for inter-character justification when a
/// wrapped line has no expandable word spaces.
pub(super) fn is_cjk_justifiable(c: char) -> bool {
    upright_in_vertical(c) || matches!(c as u32, 0x20000..=0x323AF)
}
/// Whether vertical wrapping engages for a node: mirrors the `layout`
/// budget predicate (wrap requested, no text path, a positive finite height
/// acting as the column-height budget).
pub(super) fn vertical_wrap_engaged(style: &TextStyle, node: &Node) -> bool {
    style.writing_mode == "vertical"
        && style.wrap
        && node.text_path.is_none()
        && node.height.is_finite()
        && node.height > 0.
}
/// Flow-direction position of a glyph's leading boundary in vertical
/// writing: upright glyphs measure from the top of their em cell, rotated
/// runs from the run's shared top.
pub(super) fn flow_start(glyph: &Glyph) -> f64 {
    if glyph.path_transform.is_some() {
        glyph.y
    } else {
        glyph.y - glyph.size
    }
}
/// Flow-direction position after a glyph's advance.
pub(super) fn flow_end(glyph: &Glyph) -> f64 {
    if glyph.path_transform.is_some() {
        glyph.y + glyph.advance
    } else {
        glyph.y - glyph.size + glyph.advance
    }
}
/// Scripts and punctuation that stay upright in vertical writing; everything
/// else rotates. Ranges follow the conventional CJK vertical repertoire.
pub(super) fn upright_in_vertical(c: char) -> bool {
    matches!(c as u32,
        0x2E80..=0x303F          // CJK radicals, CJK punctuation
        | 0x3041..=0x30FF        // kana
        | 0x31F0..=0x31FF        // kana supplements
        | 0x3400..=0x4DBF        // CJK ext A
        | 0x4E00..=0x9FFF        // CJK unified
        | 0xF900..=0xFAFF        // CJK compat
        | 0x1100..=0x11FF        // Hangul jamo
        | 0x3130..=0x318F        // Hangul compat jamo
        | 0xA960..=0xA97F        // Hangul ext A
        | 0xAC00..=0xD7A3        // Hangul syllables
        | 0xFF00..=0xFF60        // fullwidth forms
        | 0x2018 | 0x2019 | 0x201C | 0x201D
        | 0x2025 | 0x2026        // ellipses
    )
}
