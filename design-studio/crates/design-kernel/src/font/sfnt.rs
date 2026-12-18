//! Shared OpenType `name` table extraction and lossless TTC/OTC -> single-face
//! SFNT relocation. Shared by `design-kernel` and `design-desktop-backend` so
//! both lanes apply identical container validation, checksum adjustment, and
//! MacRoman fallback rules.
use std::ops::Range;

pub const MAX_COLLECTION_BYTES: usize = 128 * 1024 * 1024;
pub const MAX_COLLECTION_FACES: u32 = 64;
pub const MAX_SFNT_TABLES: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CollectionError {
    Invalid(&'static str),
    Unsupported(&'static str),
    TooLarge(&'static str),
}

impl CollectionError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Invalid(_) => "FONT_INVALID",
            Self::Unsupported(_) => "FONT_COLLECTION_UNSUPPORTED",
            Self::TooLarge(_) => "FONT_TOO_LARGE",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::Invalid(msg) | Self::Unsupported(msg) | Self::TooLarge(msg) => msg,
        }
    }
}

pub(crate) fn checked_face_name(value: &str) -> Option<&str> {
    let text = value.trim();
    (!text.is_empty() && !text.chars().any(char::is_control) && text.chars().count() <= 200)
        .then_some(text)
}

/// Printable ASCII Macintosh Roman. Unicode name records stay preferred;
/// this only recovers faces such as macOS Helvetica that have no Unicode name.
pub fn ascii_mac_roman_name(name: ttf_parser::name::Name<'_>) -> Option<&str> {
    if name.platform_id != ttf_parser::PlatformId::Macintosh
        || name.encoding_id != 0
        || !name.name.iter().all(|byte| matches!(*byte, b' '..=b'~'))
    {
        return None;
    }
    checked_face_name(std::str::from_utf8(name.name).ok()?)
}

/// Extract a validated OpenType `name` table value across candidate `name_id`s,
/// preferring Unicode English (`0x0409`), then any Unicode record, then
/// MacRoman English (`0`), then any printable ASCII MacRoman record.
pub fn face_name_value(face: &ttf_parser::Face<'_>, ids: &[u16]) -> Option<String> {
    for id in ids {
        let mut fallback = None;
        for name in face.names().into_iter().filter(|name| name.name_id == *id) {
            let Some(text) = name.to_string() else {
                continue;
            };
            let Some(text) = checked_face_name(&text) else {
                continue;
            };
            if name.language_id == 0x0409 {
                return Some(text.into());
            }
            if fallback.is_none() {
                fallback = Some(text.into());
            }
        }
        if fallback.is_some() {
            return fallback;
        }
    }
    for id in ids {
        let mut fallback = None;
        for name in face.names().into_iter().filter(|name| name.name_id == *id) {
            let Some(text) = ascii_mac_roman_name(name) else {
                continue;
            };
            if name.language_id == 0 {
                return Some(text.into());
            }
            if fallback.is_none() {
                fallback = Some(text.into());
            }
        }
        if fallback.is_some() {
            return fallback;
        }
    }
    None
}

/// One validated OpenType variation axis. At most 16 axes are reported; tags
/// must be four ASCII alphanumerics and all bounds finite.
#[derive(Clone, Debug, PartialEq)]
pub struct VariationAxis {
    pub tag: String,
    pub min: f32,
    pub default: f32,
    pub max: f32,
}

pub fn variation_axes(face: &ttf_parser::Face<'_>) -> Vec<VariationAxis> {
    let mut axes = Vec::new();
    for axis in face.variation_axes() {
        if axes.len() >= 16 {
            break;
        }
        let tag = axis.tag.to_string();
        if tag.len() != 4
            || !tag.chars().all(|c| c.is_ascii_alphanumeric())
            || ![axis.min_value, axis.def_value, axis.max_value]
                .iter()
                .all(|value| value.is_finite())
        {
            continue;
        }
        axes.push(VariationAxis {
            tag,
            min: axis.min_value,
            default: axis.def_value,
            max: axis.max_value,
        });
    }
    axes
}

fn range(bytes: &[u8], offset: usize, len: usize) -> Result<Range<usize>, CollectionError> {
    let end = offset
        .checked_add(len)
        .ok_or(CollectionError::Invalid("Font offset overflow"))?;
    if end > bytes.len() {
        return Err(CollectionError::Invalid(
            "Font table points outside the source file",
        ));
    }
    Ok(offset..end)
}

fn u16_at(bytes: &[u8], offset: usize) -> Result<u16, CollectionError> {
    let r = range(bytes, offset, 2)?;
    Ok(u16::from_be_bytes([bytes[r.start], bytes[r.start + 1]]))
}

fn u32_at(bytes: &[u8], offset: usize) -> Result<u32, CollectionError> {
    let r = range(bytes, offset, 4)?;
    Ok(u32::from_be_bytes([
        bytes[r.start],
        bytes[r.start + 1],
        bytes[r.start + 2],
        bytes[r.start + 3],
    ]))
}

pub fn sfnt_checksum(bytes: &[u8]) -> u32 {
    bytes.chunks(4).fold(0u32, |sum, chunk| {
        let mut word = [0u8; 4];
        word[..chunk.len()].copy_from_slice(chunk);
        sum.wrapping_add(u32::from_be_bytes(word))
    })
}

pub fn collection_face_count(bytes: &[u8]) -> Result<u32, CollectionError> {
    if !bytes.starts_with(b"ttcf") {
        return Ok(1);
    }
    if bytes.len() > MAX_COLLECTION_BYTES {
        return Err(CollectionError::TooLarge(
            "Collection exceeds the 128 MiB source budget",
        ));
    }
    let version = u32_at(bytes, 4)?;
    if ![0x0001_0000, 0x0002_0000].contains(&version) {
        return Err(CollectionError::Unsupported(
            "Unsupported font collection version",
        ));
    }
    let count = u32_at(bytes, 8)?;
    if !(1..=MAX_COLLECTION_FACES).contains(&count) {
        return Err(CollectionError::Unsupported(
            "Collection must contain between 1 and 64 faces",
        ));
    }
    let end = 12 + count as usize * 4;
    range(bytes, 12, count as usize * 4)?;
    if version == 0x0002_0000 {
        range(bytes, end, 12)?;
        if [end, end + 4, end + 8]
            .into_iter()
            .any(|offset| u32_at(bytes, offset).is_ok_and(|value| value != 0))
        {
            return Err(CollectionError::Unsupported(
                "Signed font collections cannot be extracted without invalidating their signature",
            ));
        }
    }
    Ok(count)
}

pub struct Table {
    pub tag: [u8; 4],
    pub source: Range<usize>,
}

pub struct CollectionPlan {
    pub version: [u8; 4],
    pub tables: Vec<Table>,
    pub length: usize,
}

pub fn plan_ttc_face_sfnt(
    bytes: &[u8],
    index: u32,
    max_font_bytes: usize,
) -> Result<CollectionPlan, CollectionError> {
    let count = collection_face_count(bytes)?;
    if !bytes.starts_with(b"ttcf") || index >= count {
        return Err(CollectionError::Invalid(
            "A valid source collection face index is required",
        ));
    }
    let offset = u32_at(bytes, 12 + index as usize * 4)? as usize;
    let collection_header = 12
        + count as usize * 4
        + if u32_at(bytes, 4)? == 0x0002_0000 {
            12
        } else {
            0
        };
    if offset < collection_header || !offset.is_multiple_of(4) {
        return Err(CollectionError::Invalid(
            "Invalid collection face directory offset",
        ));
    }
    let version = u32_at(bytes, offset)?;
    if ![0x0001_0000, 0x4f54_544f, 0x7472_7565].contains(&version) {
        return Err(CollectionError::Unsupported(
            "Unsupported sfnt outline format",
        ));
    }
    let table_count = u16_at(bytes, offset + 4)? as usize;
    if table_count == 0 || table_count > MAX_SFNT_TABLES {
        return Err(CollectionError::Invalid(
            "Font exceeds the 256 table budget",
        ));
    }
    range(bytes, offset, 12 + table_count * 16)?;
    let mut length = 12 + table_count * 16;
    let mut tables = Vec::with_capacity(table_count);
    let mut has_head = false;
    for i in 0..table_count {
        let record = offset + 12 + i * 16;
        let tag: [u8; 4] = [
            bytes[record],
            bytes[record + 1],
            bytes[record + 2],
            bytes[record + 3],
        ];
        if tag == *b"DSIG" {
            return Err(CollectionError::Unsupported(
                "Signed font faces cannot be extracted without invalidating their signature",
            ));
        }
        let source_offset = u32_at(bytes, record + 8)? as usize;
        let source_length = u32_at(bytes, record + 12)? as usize;
        if !source_offset.is_multiple_of(4) || source_offset < collection_header {
            return Err(CollectionError::Invalid(
                "Invalid font table alignment or header overlap",
            ));
        }
        let source = range(bytes, source_offset, source_length)?;
        if source.start < offset + 12 + table_count * 16 && offset < source.end {
            return Err(CollectionError::Invalid(
                "Font table overlaps its face directory",
            ));
        }
        if tag == *b"head" {
            if source_length < 54 {
                return Err(CollectionError::Invalid("Font head table is truncated"));
            }
            has_head = true;
        }
        length = length
            .checked_add(
                source_length
                    .checked_add(3)
                    .ok_or(CollectionError::Invalid("Font table length overflow"))?
                    & !3,
            )
            .filter(|len| *len <= max_font_bytes)
            .ok_or(CollectionError::TooLarge(
                "Extracted font exceeds the 20 MiB resource budget",
            ))?;
        tables.push(Table { tag, source });
    }
    tables.sort_by_key(|table| table.tag);
    if !has_head || tables.windows(2).any(|pair| pair[0].tag == pair[1].tag) {
        return Err(CollectionError::Invalid(
            "Font requires one head and unique table tags",
        ));
    }
    Ok(CollectionPlan {
        version: version.to_be_bytes(),
        tables,
        length,
    })
}

pub fn extract_ttc_face_sfnt_bounded(
    bytes: &[u8],
    index: u32,
    max_font_bytes: usize,
) -> Result<Vec<u8>, CollectionError> {
    let plan = plan_ttc_face_sfnt(bytes, index, max_font_bytes)?;
    let count = plan.tables.len();
    let mut output = vec![0u8; plan.length];
    output[..4].copy_from_slice(&plan.version);
    output[4..6].copy_from_slice(&(count as u16).to_be_bytes());
    let selector = (usize::BITS - 1 - count.leading_zeros()) as u16;
    let search_range = (1u16 << selector) * 16;
    output[6..8].copy_from_slice(&search_range.to_be_bytes());
    output[8..10].copy_from_slice(&selector.to_be_bytes());
    output[10..12].copy_from_slice(&((count as u16) * 16 - search_range).to_be_bytes());
    let mut destination = 12 + count * 16;
    let mut head = None;
    for (i, table) in plan.tables.iter().enumerate() {
        let len = table.source.len();
        output[destination..destination + len].copy_from_slice(&bytes[table.source.clone()]);
        if table.tag == *b"head" {
            output[destination + 8..destination + 12].fill(0);
            head = Some(destination);
        }
        let sum = sfnt_checksum(&output[destination..destination + len]);
        let record = 12 + i * 16;
        output[record..record + 4].copy_from_slice(&table.tag);
        output[record + 4..record + 8].copy_from_slice(&sum.to_be_bytes());
        output[record + 8..record + 12].copy_from_slice(&(destination as u32).to_be_bytes());
        output[record + 12..record + 16].copy_from_slice(&(len as u32).to_be_bytes());
        destination += (len + 3) & !3;
    }
    let adjustment = 0xb1b0_afbau32.wrapping_sub(sfnt_checksum(&output));
    let head = head.ok_or(CollectionError::Invalid("Missing font head"))?;
    output[head + 8..head + 12].copy_from_slice(&adjustment.to_be_bytes());
    ttf_parser::Face::parse(&output, 0)
        .map_err(|_| CollectionError::Invalid("Extracted font failed validation"))?;
    Ok(output)
}
