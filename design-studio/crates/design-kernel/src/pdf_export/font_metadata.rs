use std::collections::BTreeMap;
use std::fmt::Write as _;

/// Emit a standard Adobe ToUnicode CMap mapping 2-byte big-endian glyph IDs
/// to UTF-16BE Unicode sequences (chunked at 100 entries per `beginbfchar`).
pub(super) fn encode_to_unicode_cmap(entries: &BTreeMap<u16, String>) -> Vec<u8> {
    let mut out = String::from(
        "/CIDInit /ProcSet findresource begin\n\
         12 dict begin\n\
         begincmap\n\
         /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n\
         /CMapName /Adobe-Identity-UCS def\n\
         /CMapType 2 def\n\
         1 begincodespacerange\n\
         <0000> <FFFF>\n\
         endcodespacerange\n",
    );
    let pairs: Vec<(u16, &str)> = entries
        .iter()
        .filter(|(_, s)| !s.is_empty())
        .map(|(&gid, s)| (gid, s.as_str()))
        .collect();
    for chunk in pairs.chunks(100) {
        let _ = writeln!(out, "{} beginbfchar", chunk.len());
        for &(gid, text) in chunk {
            let _ = write!(out, "<{:04X}> <", gid);
            for unit in text.encode_utf16() {
                let _ = write!(out, "{:04X}", unit);
            }
            out.push_str(">\n");
        }
        out.push_str("endbfchar\n");
    }
    out.push_str(
        "endcmap\n\
         CMapName currentdict /CMap defineresource pop\n\
         end\n\
         end\n",
    );
    out.into_bytes()
}

/// PostScript name of a face sanitized into a PDF name token; falls back to
/// a stable name derived from the font resource id.
pub(super) fn postscript_name(face: &ttf_parser::Face, id: &str) -> String {
    let raw = crate::font::face_name_value(face, &[ttf_parser::name::name_id::POST_SCRIPT_NAME])
        .unwrap_or_else(|| format!("Font{id}"));
    let sanitized: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.'))
        .collect();
    if sanitized.is_empty() {
        format!(
            "Font{}",
            id.chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
        )
    } else {
        sanitized
    }
}
