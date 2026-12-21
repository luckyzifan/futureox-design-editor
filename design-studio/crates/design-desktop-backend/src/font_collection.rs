//! Lossless table relocation from TTC/OTC to a single sfnt face.
//! Delegates container validation and relocation to `futureox_design_kernel::font::sfnt`
//! so native and kernel font lanes stay byte-identical.
use crate::{BackendError, Result};
use futureox_design_kernel::font::sfnt::{self, CollectionError};

pub use sfnt::{CollectionPlan as Plan, MAX_COLLECTION_BYTES};

fn map_error(error: CollectionError) -> BackendError {
    BackendError::new(error.code(), error.message())
}

#[cfg(test)]
fn u16_at(bytes: &[u8], offset: usize) -> Result<u16> {
    let end = offset
        .checked_add(2)
        .filter(|end| *end <= bytes.len())
        .ok_or_else(|| BackendError::new("FONT_INVALID", "Font table points outside the source file"))?;
    Ok(u16::from_be_bytes([bytes[offset], bytes[end - 1]]))
}

#[cfg(test)]
fn u32_at(bytes: &[u8], offset: usize) -> Result<u32> {
    let end = offset
        .checked_add(4)
        .filter(|end| *end <= bytes.len())
        .ok_or_else(|| BackendError::new("FONT_INVALID", "Font table points outside the source file"))?;
    Ok(u32::from_be_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[end - 1],
    ]))
}

#[cfg(test)]
pub(crate) fn checksum(bytes: &[u8]) -> u32 {
    sfnt::sfnt_checksum(bytes)
}

pub fn face_count(bytes: &[u8]) -> Result<u32> {
    sfnt::collection_face_count(bytes).map_err(map_error)
}

pub fn plan(bytes: &[u8], index: u32) -> Result<Plan> {
    sfnt::plan_ttc_face_sfnt(bytes, index, super::fonts::max_font_bytes()).map_err(map_error)
}

pub fn extract(bytes: &[u8], index: u32) -> Result<Vec<u8>> {
    sfnt::extract_ttc_face_sfnt_bounded(bytes, index, super::fonts::max_font_bytes())
        .map_err(map_error)
}

#[cfg(test)]
pub(crate) fn two_face_fixture() -> Vec<u8> {
    let source = std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf"),
    )
    .unwrap();
    let count = u16_at(&source, 4).unwrap() as usize;
    let directory_length = 12 + count * 16;
    let mut collection = vec![0u8; 20];
    collection[..4].copy_from_slice(b"ttcf");
    collection[4..8].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    collection[8..12].copy_from_slice(&2u32.to_be_bytes());
    collection[12..16].copy_from_slice(&20u32.to_be_bytes());
    collection.extend_from_slice(&source);
    // Collection head adjustment is unused. Zeroing it also makes its existing
    // directory checksum (calculated with zero adjustment) correct in the TTC.
    for i in 0..count {
        let record = 12 + i * 16;
        if &source[record..record + 4] == b"head" {
            let offset = u32_at(&source, record + 8).unwrap() as usize + 20;
            collection[offset + 8..offset + 12].fill(0);
        }
    }
    collection.resize((collection.len() + 3) & !3, 0);
    let second = collection.len();
    collection[16..20].copy_from_slice(&(second as u32).to_be_bytes());
    collection.extend_from_slice(&source[..directory_length]);
    for dir in [20, second] {
        for i in 0..count {
            let source_offset = u32_at(&source, 12 + i * 16 + 8).unwrap() + 20;
            collection[dir + 12 + i * 16 + 8..dir + 12 + i * 16 + 12]
                .copy_from_slice(&source_offset.to_be_bytes());
        }
    }
    // Give face 1 independent naming and horizontal metrics, while sharing the
    // other tables. This catches accidentally importing collection face zero.
    let glyph = ttf_parser::Face::parse(&source, 0)
        .unwrap()
        .glyph_index('A')
        .unwrap()
        .0 as usize;
    for i in 0..count {
        let record = 12 + i * 16;
        let tag = &source[record..record + 4];
        if tag != b"name" && tag != b"hmtx" {
            continue;
        }
        let offset = u32_at(&source, record + 8).unwrap() as usize;
        let len = u32_at(&source, record + 12).unwrap() as usize;
        let mut table = source[offset..offset + len].to_vec();
        if tag == b"name" {
            for n in 0..table.len().saturating_sub(7) {
                if &table[n..n + 8] == b"\0N\0o\0t\0o" {
                    table[n + 1] = b'M';
                }
            }
        } else {
            let advance = u16_at(&table, glyph * 4).unwrap() + 7;
            table[glyph * 4..glyph * 4 + 2].copy_from_slice(&advance.to_be_bytes());
        }
        let offset = collection.len();
        collection.extend_from_slice(&table);
        collection.resize((collection.len() + 3) & !3, 0);
        collection[second + record + 4..second + record + 8]
            .copy_from_slice(&checksum(&table).to_be_bytes());
        collection[second + record + 8..second + record + 12]
            .copy_from_slice(&(offset as u32).to_be_bytes());
    }
    collection
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn two_faces_keep_all_table_data_metrics_and_load_in_existing_kernel() {
        let collection = two_face_fixture();
        let mut widths = Vec::new();
        for index in 0..2 {
            let original = ttf_parser::Face::parse(&collection, index).unwrap();
            let extracted = extract(&collection, index).unwrap();
            assert_eq!(checksum(&extracted), 0xb1b0_afba);
            let face = ttf_parser::Face::parse(&extracted, 0).unwrap();
            assert_eq!(original.number_of_glyphs(), face.number_of_glyphs());
            assert_eq!(original.units_per_em(), face.units_per_em());
            for ch in ['A', '中', '文', 'a'] {
                assert_eq!(original.glyph_index(ch), face.glyph_index(ch));
                let id = face.glyph_index(ch).unwrap();
                assert_eq!(original.glyph_hor_advance(id), face.glyph_hor_advance(id));
                assert_eq!(original.glyph_bounding_box(id), face.glyph_bounding_box(id));
            }
            widths.push(
                face.glyph_hor_advance(face.glyph_index('A').unwrap())
                    .unwrap(),
            );
            for table in plan(&collection, index).unwrap().tables {
                let output = face
                    .raw_face()
                    .table(ttf_parser::Tag::from_bytes(&table.tag))
                    .unwrap();
                let source = &collection[table.source];
                if table.tag == *b"head" {
                    assert_eq!(&source[..8], &output[..8]);
                    assert_eq!(&source[12..], &output[12..]);
                } else {
                    assert_eq!(source, output, "table {:?}", table.tag);
                }
            }
            let mut engine = futureox_design_kernel::renderer::Engine::new();
            engine.load_font(&extracted).unwrap();
        }
        assert_eq!(widths[1], widths[0] + 7);
    }
    #[test]
    fn malformed_offsets_counts_and_signatures_are_rejected() {
        let original = two_face_fixture();
        let mut bad = original.clone();
        bad[12..16].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(extract(&bad, 0).is_err());
        let mut bad = original.clone();
        bad[8..12].copy_from_slice(&65u32.to_be_bytes());
        assert!(extract(&bad, 0).is_err());
        let mut bad = original.clone();
        bad[20 + 12 + 8..20 + 12 + 12].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(extract(&bad, 0).is_err());
        let mut bad = original.clone();
        bad[20 + 12..20 + 16].copy_from_slice(b"DSIG");
        assert_eq!(
            extract(&bad, 0).unwrap_err().code,
            "FONT_COLLECTION_UNSUPPORTED"
        );
        let mut bad = original.clone();
        bad[4..8].copy_from_slice(&0x0002_0000u32.to_be_bytes());
        bad[20..24].copy_from_slice(b"DSIG");
        assert_eq!(
            extract(&bad, 0).unwrap_err().code,
            "FONT_COLLECTION_UNSUPPORTED"
        );
        assert!(extract(&original, 2).is_err());
    }
}
