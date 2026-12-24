use super::Pdf;
use crate::{
    font::{Fonts, Glyph},
    scene::Node,
};
use std::{collections::HashMap, fmt::Write as _};

/// A single CID can render several source characters. ToUnicode can encode
/// only one per CID, so preserve the others on the affected occurrences.
pub(super) fn aliased_glyph_sources(
    pdf: &Pdf,
    fonts: &Fonts,
    node: &Node,
    glyphs: &[Glyph],
) -> HashMap<usize, char> {
    // Shaping publishes UTF-16 offsets, not Rust string byte offsets.
    let source_utf16: Vec<u16> = node.text.encode_utf16().collect();
    let mut faces = HashMap::new();
    let mut candidates = HashMap::new();
    for (index, glyph) in glyphs.iter().enumerate() {
        let Some(source) = source_utf16.get(glyph.cluster..glyph.cluster_end) else {
            continue;
        };
        let Some(fi) = pdf.fonts.get(&glyph.font_id) else {
            continue;
        };
        let Some(mapped) = pdf.font_records[*fi].to_unicode.get(&glyph.id) else {
            continue;
        };
        if mapped.encode_utf16().eq(source.iter().copied()) {
            continue;
        }
        let mut scalar = char::decode_utf16(source.iter().copied());
        let Some(Ok(ch)) = scalar.next() else {
            continue;
        };
        if ch.is_control() || scalar.next().is_some() {
            continue;
        }
        let face = faces.entry(glyph.font_id.as_str()).or_insert_with(|| {
            fonts
                .bytes(&glyph.font_id)
                .ok()
                .and_then(|bytes| ttf_parser::Face::parse(bytes, 0).ok())
        });
        // This is a cmap alias, not a substitution, shaping effect, cluster
        // composition, or a generated list marker with no authored source.
        if face.as_ref().and_then(|f| f.glyph_index(ch)) == Some(ttf_parser::GlyphId(glyph.id)) {
            candidates.insert(glyph.cluster, Some((index, ch)));
        }
    }
    if !candidates.is_empty() {
        for (index, glyph) in glyphs.iter().enumerate() {
            if let Some(entry) = candidates.get_mut(&glyph.cluster)
                && entry.is_some_and(|(original, _)| original != index)
            {
                *entry = None;
            }
        }
    }
    candidates.into_values().flatten().collect()
}

/// Convert shaping UTF-16 cluster offsets to a UTF-8 source slice. Glyph
/// clusters use UTF-16 code units, while Rust strings index UTF-8 bytes.
pub(super) fn utf16_slice(text: &str, start: usize, end: usize) -> Option<&str> {
    if start >= end {
        return None;
    }
    let (mut units, mut from, mut to) = (0usize, None, None);
    for (byte, ch) in text.char_indices() {
        if units == start {
            from = Some(byte);
        }
        if units == end {
            to = Some(byte);
            break;
        }
        units += ch.len_utf16();
    }
    if from.is_none() && units == start {
        from = Some(text.len());
    }
    if to.is_none() && units == end {
        to = Some(text.len());
    }
    let (from, to) = (from?, to?);
    (from < to).then(|| text.get(from..to)).flatten()
}

/// ActualText is a PDF text string; a UTF-16BE byte-order mark is required.
pub(super) fn begin_actual_text(out: &mut String, source: char) {
    out.push_str("/Span << /ActualText <FEFF");
    for unit in source.encode_utf16(&mut [0; 2]) {
        let _ = write!(out, "{unit:04X}");
    }
    out.push_str("> >> BDC\n");
}
