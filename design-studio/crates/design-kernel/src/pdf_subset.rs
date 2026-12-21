//! Deterministic TrueType SFNT glyph subsetter for vector PDF export.
//!
//! Preserves original glyph IDs so PDF content streams (`<{:04x}> Tj`),
//! `/CIDToGIDMap/Identity`, `/W` advance widths and `ToUnicode` CMaps stay
//! exact while stripping unused glyph outlines (`glyf`) and non-PDF tables
//! (such as variable-font `gvar`/`fvar`/`HVAR` and shaping `GSUB`/`GPOS`).
//! Non-TrueType (CFF/OTF/TTC) or malformed fonts return `None` so callers fall
//! back safely to whole-font embedding.

use futureox_design_native_accel::sha256_digest;
use std::collections::{BTreeMap, BTreeSet};

const SFNT_TRUETYPE_1: u32 = 0x0001_0000;
const SFNT_TRUETYPE_MAC: u32 = 0x7472_7565; // 'true'
const HEAD_CHECKSUM_MAGIC: u32 = 0xB1B0_AFBA;

// TrueType composite glyph component flags (OpenType glyf specification).
const ARG_1_AND_2_ARE_WORDS: u16 = 0x0001;
const WE_HAVE_A_SCALE: u16 = 0x0008;
const MORE_COMPONENTS: u16 = 0x0020;
const WE_HAVE_AN_X_AND_Y_SCALE: u16 = 0x0040;
const WE_HAVE_A_TWO_BY_TWO: u16 = 0x0080;

pub(crate) struct SubsetFont {
    pub bytes: Vec<u8>,
    pub tag: [u8; 6],
}

impl SubsetFont {
    pub(crate) fn tag_str(&self) -> &str {
        std::str::from_utf8(&self.tag).unwrap_or("SUBSET")
    }
}

fn read_u16(data: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = data.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_be_bytes(slice))
}

fn read_i16(data: &[u8], offset: usize) -> Option<i16> {
    let slice: [u8; 2] = data.get(offset..offset + 2)?.try_into().ok()?;
    Some(i16::from_be_bytes(slice))
}

fn read_u32(data: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = data.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_be_bytes(slice))
}

fn table_checksum(data: &[u8]) -> u32 {
    let mut sum = 0u32;
    let mut chunks = data.chunks_exact(4);
    for chunk in &mut chunks {
        sum = sum.wrapping_add(u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    let rem = chunks.remainder();
    if !rem.is_empty() {
        let mut tail = [0u8; 4];
        tail[..rem.len()].copy_from_slice(rem);
        sum = sum.wrapping_add(u32::from_be_bytes(tail));
    }
    sum
}

fn glyph_range(loca: &[u8], format: i16, gid: u16) -> Option<(usize, usize)> {
    let idx = usize::from(gid);
    let (start, end) = if format == 0 {
        let a = usize::from(read_u16(loca, idx.checked_mul(2)?)?) * 2;
        let b = usize::from(read_u16(loca, (idx + 1).checked_mul(2)?)?) * 2;
        (a, b)
    } else if format == 1 {
        let a = usize::try_from(read_u32(loca, idx.checked_mul(4)?)?).ok()?;
        let b = usize::try_from(read_u32(loca, (idx + 1).checked_mul(4)?)?).ok()?;
        (a, b)
    } else {
        return None;
    };
    (start <= end).then_some((start, end))
}

fn collect_composite_components(
    glyf: &[u8],
    start: usize,
    end: usize,
    orig_num_glyphs: u16,
    kept: &mut BTreeSet<u16>,
    worklist: &mut Vec<u16>,
) -> Option<()> {
    if end.saturating_sub(start) < 10 {
        return Some(());
    }
    let num_contours = read_i16(glyf, start)?;
    if num_contours >= 0 {
        return Some(());
    }
    let mut pos = start + 10;
    loop {
        if pos + 4 > end {
            return None;
        }
        let flags = read_u16(glyf, pos)?;
        let component_gid = read_u16(glyf, pos + 2)?;
        if component_gid >= orig_num_glyphs {
            return None;
        }
        if kept.insert(component_gid) {
            worklist.push(component_gid);
        }
        pos += 4;
        pos += if (flags & ARG_1_AND_2_ARE_WORDS) != 0 {
            4
        } else {
            2
        };
        if (flags & WE_HAVE_A_SCALE) != 0 {
            pos += 2;
        } else if (flags & WE_HAVE_AN_X_AND_Y_SCALE) != 0 {
            pos += 4;
        } else if (flags & WE_HAVE_A_TWO_BY_TWO) != 0 {
            pos += 8;
        }
        if pos > end {
            return None;
        }
        if (flags & MORE_COMPONENTS) == 0 {
            break;
        }
    }
    Some(())
}

/// Builds a compact valid OpenType `cmap` table containing a Windows Unicode BMP
/// (format 4) subtable and, when supplementary-plane characters are used, a
/// Windows Unicode Full Repertoire (format 12) subtable.
fn build_minimal_cmap(kept: &BTreeSet<u16>, to_unicode: &BTreeMap<u16, String>) -> Vec<u8> {
    let mut bmp: BTreeMap<u16, u16> = BTreeMap::new();
    let mut full: BTreeMap<u32, u16> = BTreeMap::new();
    for (&gid, text) in to_unicode {
        if gid == 0 || !kept.contains(&gid) {
            continue;
        }
        let mut chars = text.chars();
        if let (Some(ch), None) = (chars.next(), chars.next()) {
            let cp = ch as u32;
            if let Ok(cp16) = u16::try_from(cp)
                && cp16 < 0xFFFF
            {
                bmp.entry(cp16).or_insert(gid);
            }
            full.entry(cp).or_insert(gid);
        }
    }

    // Build Format 4 segments using idDelta for contiguous (cp, gid) runs.
    let mut segs: Vec<(u16, u16, i16)> = Vec::new();
    for (cp, gid) in bmp {
        let delta = gid.wrapping_sub(cp) as i16;
        if let Some(last) = segs.last_mut()
            && last.1.checked_add(1) == Some(cp)
            && last.2 == delta
        {
            last.1 = cp;
        } else {
            segs.push((cp, cp, delta));
        }
    }
    segs.push((0xFFFF, 0xFFFF, 1));
    let seg_count = segs.len() as u16;
    let seg_count_x2 = seg_count * 2;
    let max_pow2 = 1u16 << (15 - seg_count.leading_zeros());
    let search_range = max_pow2 * 2;
    let entry_selector = max_pow2.trailing_zeros() as u16;
    let range_shift = seg_count_x2 - search_range;
    let fmt4_len = (16 + usize::from(seg_count) * 8) as u16;

    let mut fmt4 = Vec::with_capacity(usize::from(fmt4_len));
    fmt4.extend_from_slice(&4u16.to_be_bytes());
    fmt4.extend_from_slice(&fmt4_len.to_be_bytes());
    fmt4.extend_from_slice(&0u16.to_be_bytes()); // language
    fmt4.extend_from_slice(&seg_count_x2.to_be_bytes());
    fmt4.extend_from_slice(&search_range.to_be_bytes());
    fmt4.extend_from_slice(&entry_selector.to_be_bytes());
    fmt4.extend_from_slice(&range_shift.to_be_bytes());
    for &(_, end, _) in &segs {
        fmt4.extend_from_slice(&end.to_be_bytes());
    }
    fmt4.extend_from_slice(&0u16.to_be_bytes()); // reservedPad
    for &(start, _, _) in &segs {
        fmt4.extend_from_slice(&start.to_be_bytes());
    }
    for &(_, _, delta) in &segs {
        fmt4.extend_from_slice(&delta.to_be_bytes());
    }
    for _ in &segs {
        fmt4.extend_from_slice(&0u16.to_be_bytes()); // idRangeOffset = 0
    }

    let has_non_bmp = full.keys().any(|&cp| cp > 0xFFFF);
    let mut fmt12 = Vec::new();
    if has_non_bmp {
        let mut groups: Vec<(u32, u32, u32)> = Vec::new();
        for (cp, gid) in full {
            let gid32 = u32::from(gid);
            if let Some(last) = groups.last_mut()
                && last.1.checked_add(1) == Some(cp)
                && last.2 + (last.1 - last.0) + 1 == gid32
            {
                last.1 = cp;
            } else {
                groups.push((cp, cp, gid32));
            }
        }
        let len = (16 + groups.len() * 12) as u32;
        fmt12.extend_from_slice(&12u16.to_be_bytes());
        fmt12.extend_from_slice(&0u16.to_be_bytes());
        fmt12.extend_from_slice(&len.to_be_bytes());
        fmt12.extend_from_slice(&0u32.to_be_bytes()); // language
        fmt12.extend_from_slice(&(groups.len() as u32).to_be_bytes());
        for (start, end, start_gid) in groups {
            fmt12.extend_from_slice(&start.to_be_bytes());
            fmt12.extend_from_slice(&end.to_be_bytes());
            fmt12.extend_from_slice(&start_gid.to_be_bytes());
        }
    }

    let num_subtables: u16 = if has_non_bmp { 2 } else { 1 };
    let header_len = 4 + usize::from(num_subtables) * 8;
    let mut cmap = Vec::with_capacity(header_len + fmt4.len() + fmt12.len());
    cmap.extend_from_slice(&0u16.to_be_bytes()); // version
    cmap.extend_from_slice(&num_subtables.to_be_bytes());
    // Platform 3 (Windows), Encoding 1 (Unicode BMP)
    cmap.extend_from_slice(&3u16.to_be_bytes());
    cmap.extend_from_slice(&1u16.to_be_bytes());
    cmap.extend_from_slice(&(header_len as u32).to_be_bytes());
    if has_non_bmp {
        // Platform 3 (Windows), Encoding 10 (Unicode full repertoire)
        cmap.extend_from_slice(&3u16.to_be_bytes());
        cmap.extend_from_slice(&10u16.to_be_bytes());
        cmap.extend_from_slice(&((header_len + fmt4.len()) as u32).to_be_bytes());
    }
    cmap.extend_from_slice(&fmt4);
    cmap.extend_from_slice(&fmt12);
    cmap
}

fn deterministic_subset_tag(bytes: &[u8]) -> [u8; 6] {
    let digest = sha256_digest(bytes);
    let mut acc = u64::from_be_bytes([
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7],
    ]);
    let mut tag = [b'A'; 6];
    for slot in &mut tag {
        *slot = b'A' + (acc % 26) as u8;
        acc /= 26;
    }
    tag
}

/// Subsets a TrueType SFNT font to only `used_gids` (plus `.notdef` and
/// transitive composite components) while preserving original glyph IDs.
pub(crate) fn subset_truetype(
    bytes: &[u8],
    used_gids: &BTreeSet<u16>,
    to_unicode: &BTreeMap<u16, String>,
) -> Option<SubsetFont> {
    if bytes.len() < 12 {
        return None;
    }
    let sfnt = read_u32(bytes, 0)?;
    if sfnt != SFNT_TRUETYPE_1 && sfnt != SFNT_TRUETYPE_MAC {
        return None;
    }
    let num_tables = usize::from(read_u16(bytes, 4)?);
    if num_tables == 0 || bytes.len() < 12 + num_tables * 16 {
        return None;
    }
    let mut dir: BTreeMap<[u8; 4], &[u8]> = BTreeMap::new();
    for i in 0..num_tables {
        let rec = 12 + i * 16;
        let tag: [u8; 4] = bytes.get(rec..rec + 4)?.try_into().ok()?;
        let offset = usize::try_from(read_u32(bytes, rec + 8)?).ok()?;
        let length = usize::try_from(read_u32(bytes, rec + 12)?).ok()?;
        let end = offset.checked_add(length)?;
        let slice = bytes.get(offset..end)?;
        dir.insert(tag, slice);
    }
    if dir.contains_key(b"CFF ") || dir.contains_key(b"CFF2") {
        return None;
    }

    let head = *dir.get(b"head")?;
    let hhea = *dir.get(b"hhea")?;
    let maxp = *dir.get(b"maxp")?;
    let hmtx = *dir.get(b"hmtx")?;
    let loca = *dir.get(b"loca")?;
    let glyf = *dir.get(b"glyf")?;
    if head.len() < 54 || hhea.len() < 36 || maxp.len() < 6 {
        return None;
    }

    let orig_loca_format = read_i16(head, 50)?;
    let orig_num_glyphs = read_u16(maxp, 4)?;
    let orig_num_hmetrics = read_u16(hhea, 34)?;
    if orig_num_glyphs == 0 || orig_num_hmetrics == 0 || orig_num_hmetrics > orig_num_glyphs {
        return None;
    }
    let loca_entry_size = match orig_loca_format {
        0 => 2usize,
        1 => 4usize,
        _ => return None,
    };
    if loca.len() < (usize::from(orig_num_glyphs) + 1) * loca_entry_size {
        return None;
    }
    let min_hmtx_len =
        usize::from(orig_num_hmetrics) * 4 + usize::from(orig_num_glyphs - orig_num_hmetrics) * 2;
    if hmtx.len() < min_hmtx_len {
        return None;
    }

    // Build transitive closure over composite glyph components.
    let mut kept: BTreeSet<u16> = BTreeSet::new();
    let mut worklist: Vec<u16> = Vec::new();
    kept.insert(0);
    worklist.push(0);
    for &gid in used_gids {
        if gid >= orig_num_glyphs {
            return None;
        }
        if kept.insert(gid) {
            worklist.push(gid);
        }
    }
    while let Some(gid) = worklist.pop() {
        let (start, end) = glyph_range(loca, orig_loca_format, gid)?;
        if end > glyf.len() {
            return None;
        }
        collect_composite_components(glyf, start, end, orig_num_glyphs, &mut kept, &mut worklist)?;
    }

    let max_kept = *kept.iter().next_back()?;
    let new_num_glyphs = max_kept.checked_add(1)?;

    // Build sparse `glyf` + `loca` preserving original GIDs.
    let mut new_glyf: Vec<u8> = Vec::new();
    let mut offsets: Vec<u32> = Vec::with_capacity(usize::from(new_num_glyphs) + 1);
    for gid in 0..new_num_glyphs {
        offsets.push(u32::try_from(new_glyf.len()).ok()?);
        if kept.contains(&gid) {
            let (start, end) = glyph_range(loca, orig_loca_format, gid)?;
            if end > glyf.len() {
                return None;
            }
            if end > start {
                new_glyf.extend_from_slice(&glyf[start..end]);
                while !new_glyf.len().is_multiple_of(4) {
                    new_glyf.push(0);
                }
            }
        }
    }
    let glyf_data_len = u32::try_from(new_glyf.len()).ok()?;
    offsets.push(glyf_data_len);
    if new_glyf.is_empty() {
        // TrueType requires a non-empty glyf table even if all kept glyphs are blank.
        new_glyf.extend_from_slice(&[0, 0, 0, 0]);
    }
    let new_loca_format: i16 = if glyf_data_len <= 0x1_FFFE { 0 } else { 1 };
    let mut new_loca = Vec::with_capacity(offsets.len() * if new_loca_format == 0 { 2 } else { 4 });
    if new_loca_format == 0 {
        for off in offsets {
            new_loca.extend_from_slice(&((off / 2) as u16).to_be_bytes());
        }
    } else {
        for off in offsets {
            new_loca.extend_from_slice(&off.to_be_bytes());
        }
    }

    // Build trimmed `hmtx`, `hhea`, `maxp`, `head`.
    let last_advance = read_u16(hmtx, (usize::from(orig_num_hmetrics) - 1) * 4)?;
    let mut new_hmtx = vec![0u8; usize::from(new_num_glyphs) * 4];
    for &gid in &kept {
        let g = usize::from(gid);
        let (adv, lsb) = if gid < orig_num_hmetrics {
            (read_u16(hmtx, g * 4)?, read_i16(hmtx, g * 4 + 2)?)
        } else {
            let lsb_off =
                usize::from(orig_num_hmetrics) * 4 + (g - usize::from(orig_num_hmetrics)) * 2;
            (last_advance, read_i16(hmtx, lsb_off)?)
        };
        new_hmtx[g * 4..g * 4 + 2].copy_from_slice(&adv.to_be_bytes());
        new_hmtx[g * 4 + 2..g * 4 + 4].copy_from_slice(&lsb.to_be_bytes());
    }

    let mut new_hhea = hhea.to_vec();
    new_hhea[34..36].copy_from_slice(&new_num_glyphs.to_be_bytes());

    let mut new_maxp = maxp.to_vec();
    new_maxp[4..6].copy_from_slice(&new_num_glyphs.to_be_bytes());

    let mut new_head = head.to_vec();
    new_head[8..12].copy_from_slice(&0u32.to_be_bytes());
    new_head[50..52].copy_from_slice(&new_loca_format.to_be_bytes());

    // Compact format 3.0 `post` table (32 bytes, omits large glyph-name arrays).
    let mut new_post = vec![0u8; 32];
    new_post[0..4].copy_from_slice(&0x0003_0000u32.to_be_bytes());
    if let Some(orig_post) = dir.get(b"post")
        && orig_post.len() >= 32
    {
        new_post[4..32].copy_from_slice(&orig_post[4..32]);
    }

    let new_cmap = build_minimal_cmap(&kept, to_unicode);

    let mut out_tables: BTreeMap<[u8; 4], Vec<u8>> = BTreeMap::new();
    out_tables.insert(*b"head", new_head);
    out_tables.insert(*b"hhea", new_hhea);
    out_tables.insert(*b"maxp", new_maxp);
    out_tables.insert(*b"hmtx", new_hmtx);
    out_tables.insert(*b"loca", new_loca);
    out_tables.insert(*b"glyf", new_glyf);
    out_tables.insert(*b"post", new_post);
    out_tables.insert(*b"cmap", new_cmap);

    for tag in [*b"OS/2", *b"cvt ", *b"fpgm", *b"prep", *b"gasp"] {
        if let Some(&data) = dir.get(&tag) {
            out_tables.insert(tag, data.to_vec());
        }
    }
    if let Some(&name_data) = dir.get(b"name")
        && name_data.len() <= 65_536
    {
        out_tables.insert(*b"name", name_data.to_vec());
    }

    // Assemble SFNT header, sorted table directory, and 4-byte padded table data.
    let count = u16::try_from(out_tables.len()).ok()?;
    let max_pow2 = 1u16 << (15 - count.leading_zeros());
    let search_range = max_pow2 * 16;
    let entry_selector = max_pow2.trailing_zeros() as u16;
    let range_shift = count * 16 - search_range;

    let header_and_dir_len = 12 + usize::from(count) * 16;
    let total_table_bytes: usize = out_tables.values().map(|data| (data.len() + 3) & !3).sum();
    let mut out = Vec::with_capacity(header_and_dir_len + total_table_bytes);
    out.extend_from_slice(&SFNT_TRUETYPE_1.to_be_bytes());
    out.extend_from_slice(&count.to_be_bytes());
    out.extend_from_slice(&search_range.to_be_bytes());
    out.extend_from_slice(&entry_selector.to_be_bytes());
    out.extend_from_slice(&range_shift.to_be_bytes());

    let mut next_offset = header_and_dir_len;
    let mut head_offset = None;
    for (tag, data) in &out_tables {
        if tag == b"head" {
            head_offset = Some(next_offset);
        }
        let checksum = table_checksum(data);
        out.extend_from_slice(tag);
        out.extend_from_slice(&checksum.to_be_bytes());
        out.extend_from_slice(&(u32::try_from(next_offset).ok()?).to_be_bytes());
        out.extend_from_slice(&(u32::try_from(data.len()).ok()?).to_be_bytes());
        next_offset += (data.len() + 3) & !3;
    }
    for data in out_tables.values() {
        out.extend_from_slice(data);
        while !out.len().is_multiple_of(4) {
            out.push(0);
        }
    }

    let head_pos = head_offset?;
    let whole_checksum = table_checksum(&out);
    let adjustment = HEAD_CHECKSUM_MAGIC.wrapping_sub(whole_checksum);
    out[head_pos + 8..head_pos + 12].copy_from_slice(&adjustment.to_be_bytes());

    if out.len() >= bytes.len() {
        return None;
    }
    let parsed = ttf_parser::Face::parse(&out, 0).ok()?;
    if parsed.number_of_glyphs() != new_num_glyphs {
        return None;
    }
    let tag = deterministic_subset_tag(&out);
    Some(SubsetFont { bytes: out, tag })
}

#[cfg(test)]
mod tests {
    use super::subset_truetype;
    use std::collections::{BTreeMap, BTreeSet};

    fn noto_bytes() -> Vec<u8> {
        std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .expect("bundled NotoSansSC.ttf")
    }

    #[test]
    fn subset_noto_ascii_shrinks_dramatically_and_preserves_glyph_outlines_and_metrics() {
        let raw = noto_bytes();
        let orig = ttf_parser::Face::parse(&raw, 0).unwrap();
        let sample = "Scale Me Low Contrast";
        let mut used = BTreeSet::new();
        let mut to_unicode = BTreeMap::new();
        for ch in sample.chars() {
            let gid = orig.glyph_index(ch).expect("glyph present").0;
            used.insert(gid);
            to_unicode.insert(gid, ch.to_string());
        }
        let subset = subset_truetype(&raw, &used, &to_unicode).expect("subset succeeds");
        let subset_again = subset_truetype(&raw, &used, &to_unicode).expect("deterministic");
        assert_eq!(subset.bytes, subset_again.bytes);
        assert_eq!(subset.tag, subset_again.tag);
        assert!(
            subset.bytes.len() < 50_000,
            "raw subset must be tiny, got {} bytes",
            subset.bytes.len()
        );
        let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&subset.bytes, 6);
        assert!(
            compressed.len() < 20_000,
            "compressed subset stream must be < 20 KB, got {} bytes",
            compressed.len()
        );
        let parsed = ttf_parser::Face::parse(&subset.bytes, 0).expect("valid subset TTF");
        for &gid in &used {
            let g = ttf_parser::GlyphId(gid);
            assert_eq!(
                parsed.glyph_hor_advance(g),
                orig.glyph_hor_advance(g),
                "advance mismatch for gid {gid}"
            );
            assert_eq!(
                parsed.glyph_bounding_box(g),
                orig.glyph_bounding_box(g),
                "bbox mismatch for gid {gid}"
            );
        }
    }

    #[test]
    fn subset_noto_cjk_preserves_high_gids_and_stays_compact() {
        let raw = noto_bytes();
        let orig = ttf_parser::Face::parse(&raw, 0).unwrap();
        let sample = "中文测试设计";
        let mut used = BTreeSet::new();
        let mut to_unicode = BTreeMap::new();
        for ch in sample.chars() {
            let gid = orig.glyph_index(ch).expect("CJK glyph present").0;
            used.insert(gid);
            to_unicode.insert(gid, ch.to_string());
        }
        let subset = subset_truetype(&raw, &used, &to_unicode).expect("CJK subset succeeds");
        let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&subset.bytes, 6);
        assert!(
            compressed.len() < 30_000,
            "compressed 6-CJK-glyph subset must be < 30 KB, got {} bytes",
            compressed.len()
        );
        let parsed = ttf_parser::Face::parse(&subset.bytes, 0).expect("valid CJK subset TTF");
        for &gid in &used {
            let g = ttf_parser::GlyphId(gid);
            assert_eq!(parsed.glyph_hor_advance(g), orig.glyph_hor_advance(g));
            assert_eq!(parsed.glyph_bounding_box(g), orig.glyph_bounding_box(g));
        }
    }

    #[test]
    fn subset_rejects_non_truetype_safely() {
        assert!(
            subset_truetype(
                b"OTTO\x00\x00\x00\x00\x00\x00\x00\x00",
                &BTreeSet::new(),
                &BTreeMap::new()
            )
            .is_none()
        );
        assert!(
            subset_truetype(
                b"ttcf\x00\x01\x00\x00\x00\x00\x00\x00",
                &BTreeSet::new(),
                &BTreeMap::new()
            )
            .is_none()
        );
        assert!(subset_truetype(b"short", &BTreeSet::new(), &BTreeMap::new()).is_none());
    }
}
