//! Shared OpenType `name` table extraction and lossless TTC/OTC -> single-face
//! SFNT relocation. Shared by `design-kernel` and `design-desktop-backend` so
//! both lanes apply identical container validation, checksum adjustment, and
//! MacRoman fallback rules.
use std::collections::BTreeSet;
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

pub fn checked_face_name(value: &str) -> Option<&str> {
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
    // Work around `ttf-parser 0.25.1` parsing OpenType `name` table Format 1
    // with `langTagCount`/`langTagRecord` before `NameRecord[count]`.
    if let Some(table) = face
        .raw_face()
        .table(ttf_parser::Tag::from_bytes(b"name"))
        && read_be_u16(table, 0) == Some(1)
    {
        let records = name_table_records(table, Some(ids))?;
        return pick_name_table_value(&records, ids, false)
            .or_else(|| pick_name_table_value(&records, ids, true));
    }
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

/// Normalize family and style names for portable font matching.
pub fn compact_font_name(value: &str) -> String {
    value
        .chars()
        .filter(|c| !matches!(c, ' ' | '_' | '-' | '\u{00a0}'))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

pub fn face_name_key_set(
    family: Option<String>,
    style: Option<String>,
    postscript: Option<String>,
) -> BTreeSet<String> {
    let mut keys = BTreeSet::new();
    for name in family.iter().chain(postscript.iter()) {
        let key = compact_font_name(name);
        if !key.is_empty() {
            keys.insert(key);
        }
    }
    if let (Some(family), Some(style)) = (&family, &style) {
        // compact_font_name strips spaces, so "{family} {style}" and
        // "{family}{style}" normalize to the same key; format once.
        let key = compact_font_name(&format!("{family}{style}"));
        if !key.is_empty() {
            keys.insert(key);
        }
    }
    keys
}

struct NameTableRecord {
    language: u16,
    name_id: u16,
    unicode: Option<String>,
    mac_roman: Option<String>,
}

fn read_be_u16(data: &[u8], offset: usize) -> Option<u16> {
    let bytes = data.get(offset..offset + 2)?;
    Some(u16::from_be_bytes([bytes[0], bytes[1]]))
}

/// Unicode names use the same platforms as ttf-parser 0.25 `Name::to_string`:
/// Unicode, plus Windows symbol and BMP. An unpaired surrogate drops the
/// whole record. An odd trailing byte is ignored.
fn unicode_name_string(platform: u16, encoding: u16, raw: &[u8]) -> Option<String> {
    let unicode = platform == 0 || (platform == 3 && (encoding == 0 || encoding == 1));
    if !unicode {
        return None;
    }
    let units = raw
        .chunks_exact(2)
        .map(|pair| u16::from_be_bytes([pair[0], pair[1]]));
    char::decode_utf16(units).collect::<Result<String, _>>().ok()
}

fn mac_roman_name_string(platform: u16, encoding: u16, raw: &[u8]) -> Option<String> {
    if platform != 1 || encoding != 0 || !raw.iter().all(|byte| matches!(*byte, b' '..=b'~')) {
        return None;
    }
    checked_face_name(std::str::from_utf8(raw).ok()?).map(str::to_owned)
}

/// Parse OpenType `name` table Format 0 and Format 1 records per specification.
/// In both Format 0 and Format 1, `NameRecord[count]` begins at byte offset 6;
/// Format 1 places `langTagCount` and `LangTagRecord[langTagCount]` immediately
/// after `NameRecord[count]`, followed by string storage at `storageOffset`.
fn name_table_records(table: &[u8], filter_ids: Option<&[u16]>) -> Option<Vec<NameTableRecord>> {
    let version = read_be_u16(table, 0)?;
    let count = usize::from(read_be_u16(table, 2)?);
    let storage_offset = usize::from(read_be_u16(table, 4)?);
    let records_start = 6usize;
    let records_end = records_start.checked_add(count.checked_mul(12)?)?;
    if records_end > table.len() {
        return None;
    }
    let header_end = match version {
        0 => records_end,
        1 => {
            let lang_tag_count = usize::from(read_be_u16(table, records_end)?);
            let end = records_end
                .checked_add(2)?
                .checked_add(lang_tag_count.checked_mul(4)?)?;
            if end > table.len() {
                return None;
            }
            end
        }
        _ => return None,
    };
    let storage_at = header_end.max(storage_offset);
    if storage_at > table.len() {
        return None;
    }
    let storage = &table[storage_at..];
    let mut records = Vec::with_capacity(count.min(64));
    for index in 0..count {
        let at = records_start + index * 12;
        let platform = read_be_u16(table, at)?;
        if platform > 4 {
            break;
        }
        let encoding = read_be_u16(table, at + 2)?;
        let language = read_be_u16(table, at + 4)?;
        let name_id = read_be_u16(table, at + 6)?;
        let length = usize::from(read_be_u16(table, at + 8)?);
        let offset = usize::from(read_be_u16(table, at + 10)?);
        let Some(end) = offset.checked_add(length) else {
            break;
        };
        let Some(raw) = storage.get(offset..end) else {
            break;
        };
        let needed = match filter_ids {
            Some(ids) => ids.contains(&name_id),
            None => matches!(name_id, 1 | 2 | 6 | 16 | 17),
        };
        if !needed {
            continue;
        }
        records.push(NameTableRecord {
            language,
            name_id,
            unicode: unicode_name_string(platform, encoding, raw),
            mac_roman: mac_roman_name_string(platform, encoding, raw),
        });
    }
    Some(records)
}

fn pick_name_table_value(
    records: &[NameTableRecord],
    ids: &[u16],
    mac_roman: bool,
) -> Option<String> {
    for id in ids {
        let mut fallback = None;
        for record in records.iter().filter(|record| record.name_id == *id) {
            let text = if mac_roman {
                record.mac_roman.as_deref()
            } else {
                record.unicode.as_deref().and_then(checked_face_name)
            };
            let Some(text) = text else { continue };
            if (!mac_roman && record.language == 0x0409) || (mac_roman && record.language == 0) {
                return Some(text.to_owned());
            }
            if fallback.is_none() {
                fallback = Some(text.to_owned());
            }
        }
        if let Some(fallback) = fallback {
            return Some(fallback);
        }
    }
    None
}

/// Family, style and PostScript keys from a raw `name` table. Used when the
/// file name does not contain the Sketch source name. Must agree with
/// `face_name_keys` for every face ttf-parser can open.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn name_keys_from_name_table(table: &[u8]) -> BTreeSet<String> {
    let Some(records) = name_table_records(table, None) else {
        return BTreeSet::new();
    };
    let family_ids = [
        ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
        ttf_parser::name_id::FAMILY,
    ];
    let style_ids = [
        ttf_parser::name_id::TYPOGRAPHIC_SUBFAMILY,
        ttf_parser::name_id::SUBFAMILY,
    ];
    let postscript_ids = [ttf_parser::name_id::POST_SCRIPT_NAME];
    face_name_key_set(
        pick_name_table_value(&records, &family_ids, false)
            .or_else(|| pick_name_table_value(&records, &family_ids, true)),
        pick_name_table_value(&records, &style_ids, false)
            .or_else(|| pick_name_table_value(&records, &style_ids, true)),
        pick_name_table_value(&records, &postscript_ids, false)
            .or_else(|| pick_name_table_value(&records, &postscript_ids, true)),
    )
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn mac_roman_name_table_accepts_printable_ascii_and_keeps_unicode_priority() {
        assert_eq!(
            mac_roman_name_string(1, 0, b"Helvetica"),
            Some("Helvetica".to_owned())
        );
        assert_eq!(mac_roman_name_string(1, 1, b"Helvetica"), None);
        assert_eq!(mac_roman_name_string(3, 1, b"Helvetica"), None);
        assert_eq!(mac_roman_name_string(1, 0, b""), None);
        assert_eq!(mac_roman_name_string(1, 0, b"   "), None);
        assert_eq!(mac_roman_name_string(1, 0, b"Helv\x00etica"), None);
        assert_eq!(mac_roman_name_string(1, 0, b"Helv\x1fetica"), None);
        assert_eq!(mac_roman_name_string(1, 0, b"Helv\x7fetica"), None);
        assert_eq!(mac_roman_name_string(1, 0, b"Helv\x8eetica"), None);
        assert_eq!(
            mac_roman_name_string(1, 0, &[b'A'; 200])
                .as_ref()
                .map(String::len),
            Some(200)
        );
        assert_eq!(mac_roman_name_string(1, 0, &[b'A'; 201]), None);

        let records = vec![
            NameTableRecord {
                language: 1,
                name_id: ttf_parser::name_id::FAMILY,
                unicode: None,
                mac_roman: Some("Helvetica-French".to_owned()),
            },
            NameTableRecord {
                language: 0,
                name_id: ttf_parser::name_id::FAMILY,
                unicode: None,
                mac_roman: Some("Helvetica".to_owned()),
            },
        ];
        assert_eq!(
            pick_name_table_value(&records, &[ttf_parser::name_id::FAMILY], true).as_deref(),
            Some("Helvetica")
        );
    }

    pub(crate) fn build_name_table(
        version: u16,
        entries: &[(u16, u16, u16, u16, Vec<u8>)],
        lang_tags: &[&str],
    ) -> Vec<u8> {
        let mut storage = Vec::new();
        let mut encoded_records = Vec::with_capacity(entries.len());
        for (platform, encoding, language, name_id, raw) in entries {
            let offset = storage.len() as u16;
            storage.extend_from_slice(raw);
            encoded_records.push((
                *platform,
                *encoding,
                *language,
                *name_id,
                raw.len() as u16,
                offset,
            ));
        }
        let mut encoded_tags = Vec::with_capacity(lang_tags.len());
        for tag in lang_tags {
            let raw: Vec<u8> = tag.encode_utf16().flat_map(u16::to_be_bytes).collect();
            let offset = storage.len() as u16;
            storage.extend_from_slice(&raw);
            encoded_tags.push((raw.len() as u16, offset));
        }
        let header_len = 6
            + encoded_records.len() * 12
            + if version == 1 {
                2 + encoded_tags.len() * 4
            } else {
                0
            };
        let mut table = Vec::with_capacity(header_len + storage.len());
        table.extend_from_slice(&version.to_be_bytes());
        table.extend_from_slice(&(encoded_records.len() as u16).to_be_bytes());
        table.extend_from_slice(&(header_len as u16).to_be_bytes());
        for (platform, encoding, language, name_id, length, offset) in encoded_records {
            table.extend_from_slice(&platform.to_be_bytes());
            table.extend_from_slice(&encoding.to_be_bytes());
            table.extend_from_slice(&language.to_be_bytes());
            table.extend_from_slice(&name_id.to_be_bytes());
            table.extend_from_slice(&length.to_be_bytes());
            table.extend_from_slice(&offset.to_be_bytes());
        }
        if version == 1 {
            table.extend_from_slice(&(encoded_tags.len() as u16).to_be_bytes());
            for (length, offset) in encoded_tags {
                table.extend_from_slice(&length.to_be_bytes());
                table.extend_from_slice(&offset.to_be_bytes());
            }
        }
        table.extend_from_slice(&storage);
        table
    }

    pub(crate) fn build_minimal_ttf_with_name_table(name_table: Vec<u8>) -> Vec<u8> {
        let mut head = vec![0u8; 54];
        head[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        head[12..16].copy_from_slice(&0x5F0F_3CF5u32.to_be_bytes());
        head[18..20].copy_from_slice(&1000u16.to_be_bytes());
        let mut hhea = vec![0u8; 36];
        hhea[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        hhea[34..36].copy_from_slice(&1u16.to_be_bytes());
        let mut maxp = vec![0u8; 6];
        maxp[0..4].copy_from_slice(&0x0000_5000u32.to_be_bytes());
        maxp[4..6].copy_from_slice(&1u16.to_be_bytes());
        let mut tables: Vec<([u8; 4], Vec<u8>)> = vec![
            (*b"head", head),
            (*b"hhea", hhea),
            (*b"maxp", maxp),
            (*b"name", name_table),
        ];
        tables.sort_by_key(|(tag, _)| *tag);
        let count = tables.len();
        let mut offset = 12 + count * 16;
        let total = tables
            .iter()
            .fold(offset, |acc, (_, data)| acc + ((data.len() + 3) & !3));
        let mut font = vec![0u8; total];
        font[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        font[4..6].copy_from_slice(&(count as u16).to_be_bytes());
        font[6..8].copy_from_slice(&64u16.to_be_bytes());
        font[8..10].copy_from_slice(&2u16.to_be_bytes());
        font[10..12].copy_from_slice(&0u16.to_be_bytes());
        let mut head_offset = 0usize;
        for (i, (tag, data)) in tables.into_iter().enumerate() {
            if tag == *b"head" {
                head_offset = offset;
            }
            let len = data.len();
            font[offset..offset + len].copy_from_slice(&data);
            let sum = sfnt_checksum(&font[offset..offset + len]);
            let rec = 12 + i * 16;
            font[rec..rec + 4].copy_from_slice(&tag);
            font[rec + 4..rec + 8].copy_from_slice(&sum.to_be_bytes());
            font[rec + 8..rec + 12].copy_from_slice(&(offset as u32).to_be_bytes());
            font[rec + 12..rec + 16].copy_from_slice(&(len as u32).to_be_bytes());
            offset += (len + 3) & !3;
        }
        let adjustment = 0xb1b0_afbau32.wrapping_sub(sfnt_checksum(&font));
        font[head_offset + 8..head_offset + 12].copy_from_slice(&adjustment.to_be_bytes());
        font
    }

    fn utf16be(s: &str) -> Vec<u8> {
        s.encode_utf16().flat_map(u16::to_be_bytes).collect()
    }

    #[test]
    fn issue_7990_format_1_name_table_parses_identically_to_format_0() {
        let entries = vec![
            (3, 1, 0x0409, ttf_parser::name_id::FAMILY, utf16be("FutureoxSans")),
            (3, 1, 0x0409, ttf_parser::name_id::SUBFAMILY, utf16be("Regular")),
            (3, 1, 0x0409, ttf_parser::name_id::FULL_NAME, utf16be("FutureoxSans Regular")),
            (3, 1, 0x0409, ttf_parser::name_id::POST_SCRIPT_NAME, utf16be("FutureoxSans-Regular")),
        ];
        let format0_table = build_name_table(0, &entries, &[]);
        let format1_empty_tags = build_name_table(1, &entries, &[]);
        let format1_with_tags = build_name_table(1, &entries, &["en-US", "zh-Hans"]);

        let expected_keys: BTreeSet<String> = ["futureoxsans", "futureoxsansregular"]
            .into_iter()
            .map(str::to_owned)
            .collect();
        #[cfg(not(target_arch = "wasm32"))]
        {
            assert_eq!(name_keys_from_name_table(&format0_table), expected_keys);
            assert_eq!(name_keys_from_name_table(&format1_empty_tags), expected_keys);
            assert_eq!(name_keys_from_name_table(&format1_with_tags), expected_keys);
        }

        for table in [format0_table, format1_empty_tags, format1_with_tags] {
            let ttf = build_minimal_ttf_with_name_table(table);
            let face = ttf_parser::Face::parse(&ttf, 0).expect("minimal ttf parses");
            assert_eq!(
                face_name_value(&face, &[ttf_parser::name_id::FAMILY]).as_deref(),
                Some("FutureoxSans")
            );
            assert_eq!(
                face_name_value(&face, &[ttf_parser::name_id::SUBFAMILY]).as_deref(),
                Some("Regular")
            );
            assert_eq!(
                face_name_value(&face, &[ttf_parser::name_id::FULL_NAME]).as_deref(),
                Some("FutureoxSans Regular")
            );
            assert_eq!(
                face_name_value(&face, &[ttf_parser::name_id::POST_SCRIPT_NAME]).as_deref(),
                Some("FutureoxSans-Regular")
            );
        }

        // Format 1 with MacRoman-only record and language-tag ID (>= 0x8000) still resolves.
        let mac_entries = vec![
            (1, 0, 0, ttf_parser::name_id::FAMILY, b"FutureoxMac".to_vec()),
            (3, 1, 0x8000, ttf_parser::name_id::SUBFAMILY, utf16be("Bold")),
        ];
        let mac_ttf =
            build_minimal_ttf_with_name_table(build_name_table(1, &mac_entries, &["en-US"]));
        let mac_face = ttf_parser::Face::parse(&mac_ttf, 0).unwrap();
        assert_eq!(
            face_name_value(&mac_face, &[ttf_parser::name_id::FAMILY]).as_deref(),
            Some("FutureoxMac")
        );
        assert_eq!(
            face_name_value(&mac_face, &[ttf_parser::name_id::SUBFAMILY]).as_deref(),
            Some("Bold")
        );

        // Truncated Format 1 (missing langTagCount) and unknown version 2 fail closed.
        let mut truncated = build_name_table(1, &entries, &["en-US"]);
        truncated.truncate(6 + entries.len() * 12);
        assert!(name_table_records(&truncated, None).is_none());
        let bad_version = build_name_table(2, &entries, &[]);
        assert!(name_table_records(&bad_version, None).is_none());
    }
}
