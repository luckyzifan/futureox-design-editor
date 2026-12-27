use crate::sketch::{Error, Result};
use std::collections::{BTreeMap, HashSet};
use std::io::{Cursor, Read, Write};

pub const MAX_ENTRIES: usize = 4096;
/// Archive admission derives from the trusted process memory budget instead
/// of fixed caps: bigger hosts admit bigger single-page archives and
/// CORE_DOCUMENT_MEMORY_BYTES overrides everything. The zip-bomb ratio guard
/// and the encoded-input floor still apply, and capacity's document
/// admission (budget/16 serialized reserve) remains the final word, so these
/// are windows, not walls. Floors keep tiny pinned test budgets from
/// admitting nothing; ceilings stay inside WASM addressability.
pub(crate) fn entry_bytes_for(memory: u64) -> u64 {
    (memory / 8).clamp(4 * 1024 * 1024, 1024 * 1024 * 1024)
}
pub fn max_entry_bytes() -> u64 {
    entry_bytes_for(crate::capacity::memory_budget_bytes())
}
/// document.json legitimately carries inline MSFontData: 24 MiB of bounded
/// font bytes base64 needs 32 MiB before metadata, so it keeps a wider
/// window than ordinary entries.
pub fn max_document_bytes() -> u64 {
    (crate::capacity::memory_budget_bytes() / 4).clamp(16 * 1024 * 1024, 2 * 1024 * 1024 * 1024)
}
pub(super) fn entry_limit(name: &str) -> u64 {
    if name == "document.json" {
        max_document_bytes()
    } else {
        max_entry_bytes()
    }
}
/// Encoded input floor matches frontend import-input-policy.ts
/// IMPORT_INPUT_MAX_BYTES; the process memory budget can widen it.
/// `2^32` is a legal `u64` ceiling and not a `usize` on wasm32. A truncating
/// cast becomes 0, so every sketch archive is rejected as `archive input`
/// when the host pins the address ceiling.
pub fn addressable_bytes(limit: u64) -> usize {
    usize::try_from(limit).unwrap_or(usize::MAX)
}
pub fn max_input_bytes() -> usize {
    addressable_bytes(
        crate::capacity::memory_budget_bytes()
            .clamp(1024 * 1024 * 1024, crate::capacity::WASM_ADDRESS_BYTES),
    )
}
pub(crate) fn total_bytes_for(memory: u64) -> u64 {
    memory.clamp(16 * 1024 * 1024, crate::capacity::WASM_ADDRESS_BYTES)
}
pub fn max_total_bytes() -> u64 {
    total_bytes_for(crate::capacity::memory_budget_bytes())
}

pub(super) fn check_input_len(len: usize) -> Result<()> {
    if len > max_input_bytes() {
        return Err(Error::Limit("archive input"));
    }
    Ok(())
}
const MAX_RATIO: u64 = 200;
const RATIO_FLOOR: u64 = 4096;

#[cfg(feature = "sketch-legacy-plist")]
pub(super) fn expanded_byte_limit(encoded_bytes: usize) -> usize {
    addressable_bytes(RATIO_FLOOR.max((encoded_bytes as u64).saturating_mul(MAX_RATIO)))
}

fn has_drive_prefix(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn is_disallowed_path_char(ch: char) -> bool {
    ch.is_control()
        || matches!(
            ch,
            '\u{061C}'
                | '\u{200E}'
                | '\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2066}'..='\u{2069}'
        )
}

pub fn safe_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && !path.starts_with('/')
        && !path.contains(['\\', '\0'])
        && !path.chars().any(is_disallowed_path_char)
        && !has_drive_prefix(path)
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != "..")
}

/// Normalize third-party ZIP entry paths (Windows `\` separators and leading `./`
/// from tools like `zip -r out.sketch .`) into canonical POSIX archive paths.
/// Returns `Ok(None)` only for benign root directory entries (`.` / `./`) when
/// `is_dir` is true; returns `Err(())` for unsafe paths (drive letters, leading
/// `/`, `..`, NUL, control/bidi chars, over-long paths, or empty segments).
pub fn normalize_archive_path(raw: &str, is_dir: bool) -> std::result::Result<Option<String>, ()> {
    if raw.len() > 1024 || raw.chars().any(is_disallowed_path_char) {
        return Err(());
    }
    let replaced = raw.contains('\\').then(|| raw.replace('\\', "/"));
    let normalized = replaced.as_deref().unwrap_or(raw);
    if normalized.starts_with('/') || has_drive_prefix(normalized) {
        return Err(());
    }
    let mut trimmed = normalized;
    while let Some(rest) = trimmed.strip_prefix("./") {
        trimmed = rest;
    }
    let trimmed = trimmed.strip_suffix('/').unwrap_or(trimmed);
    if is_dir && (trimmed.is_empty() || trimmed == ".") {
        return Ok(None);
    }
    if !safe_path(trimmed) {
        return Err(());
    }
    Ok(Some(trimmed.to_owned()))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchiveMemberError {
    Symlink,
    SpecialFile,
    UnsafeOrDuplicatePath,
}

/// Shared ZIP member admission for both the native Sketch adapter and the
/// kernel interop reader: reject symlinks and special Unix file types (FIFO,
/// device nodes, sockets), normalize benign `./` and Windows separators,
/// reject unsafe paths, and reject colliding normalized identities.
/// Returns the admitted normalized name for regular files, `Ok(None)` for
/// ignored directories or root entries.
pub fn admit_archive_member(
    raw_name: &str,
    is_dir: bool,
    unix_mode: Option<u32>,
    names: &mut HashSet<String>,
) -> std::result::Result<Option<String>, ArchiveMemberError> {
    if let Some(mode) = unix_mode {
        match mode & 0o170000 {
            0o120000 => return Err(ArchiveMemberError::Symlink),
            0 | 0o100000 => {}
            0o040000 if is_dir => {}
            _ => return Err(ArchiveMemberError::SpecialFile),
        }
    }
    let Some(name) = normalize_archive_path(raw_name, is_dir)
        .map_err(|()| ArchiveMemberError::UnsafeOrDuplicatePath)?
    else {
        return Ok(None);
    };
    if !names.insert(name.clone()) {
        return Err(ArchiveMemberError::UnsafeOrDuplicatePath);
    }
    if is_dir {
        return Ok(None);
    }
    Ok(Some(name))
}

/// Locate the ZIP32 End of Central Directory record (`PK\x05\x06`) whose
/// trailing comment extends exactly to the end of `bytes`. Never scans inside
/// the ZIP32 archive comment.
pub fn find_zip_eocd(bytes: &[u8]) -> Option<usize> {
    if bytes.len() < 22 {
        return None;
    }
    let start = bytes.len().saturating_sub(22 + u16::MAX as usize);
    let end_limit = bytes.len() - 22;
    memchr::memmem::rfind_iter(&bytes[start..=end_limit + 3], b"PK\x05\x06")
        .map(|at| start + at)
        .find(|&at| {
            at <= end_limit
                && at + 22 + u16::from_le_bytes([bytes[at + 20], bytes[at + 21]]) as usize
                    == bytes.len()
        })
}

pub fn has_zip64_pre_eocd(bytes: &[u8], eocd: Option<usize>) -> bool {
    let limit = eocd.unwrap_or(bytes.len());
    let window_start = limit.saturating_sub(4096);
    let window = &bytes[window_start..limit];
    memchr::memmem::find(window, b"PK\x06\x06").is_some()
        || memchr::memmem::find(window, b"PK\x06\x07").is_some()
}

/// Structurally inspect a ZIP32 EOCD at `eocd` for ZIP64 sentinel values or an
/// immediately preceding 20-byte ZIP64 EOCD locator (`PK\x06\x07` at `eocd - 20`).
/// Unlike `has_zip64_pre_eocd`, never raw-scans arbitrary archive preambles.
pub fn has_zip64_eocd_markers(bytes: &[u8], eocd: usize) -> bool {
    let Some(rec) = bytes.get(eocd..eocd.saturating_add(22)) else {
        return false;
    };
    if &rec[0..4] != b"PK\x05\x06" {
        return false;
    }
    let disk = u16::from_le_bytes([rec[4], rec[5]]);
    let cd_disk = u16::from_le_bytes([rec[6], rec[7]]);
    let disk_entries = u16::from_le_bytes([rec[8], rec[9]]);
    let total_entries = u16::from_le_bytes([rec[10], rec[11]]);
    let cd_size = u32::from_le_bytes([rec[12], rec[13], rec[14], rec[15]]);
    let cd_offset = u32::from_le_bytes([rec[16], rec[17], rec[18], rec[19]]);
    let has_sentinel = disk == u16::MAX
        || cd_disk == u16::MAX
        || disk_entries == u16::MAX
        || total_entries == u16::MAX
        || cd_size == u32::MAX
        || cd_offset == u32::MAX;
    let has_locator = eocd
        .checked_sub(20)
        .and_then(|loc| bytes.get(loc..loc + 4))
        == Some(b"PK\x06\x07");
    has_sentinel || has_locator
}

fn malformed_zip64() -> Error {
    Error::Unsupported(
        "ZIP64 Sketch archives with malformed or unsupported trailers are not supported".into(),
    )
}

/// Central-directory scan result: the position after the last record and the
/// number of original records (including duplicate names).
pub struct CentralDirectory {
    pub at: usize,
    pub count: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CentralDirectoryError {
    OffsetOverflow,
    SizeOverflow,
    TruncatedDirectory,
    TruncatedEntry,
    TooMany,
}

/// Count bounded central-directory records before trusting a deduplicated ZIP
/// index. Shared by Sketch archive admission and kernel archive admission.
pub fn count_central_directory_records(
    bytes: &[u8],
    start: u64,
    max_entries: usize,
) -> std::result::Result<CentralDirectory, CentralDirectoryError> {
    let mut at = usize::try_from(start).map_err(|_| CentralDirectoryError::OffsetOverflow)?;
    if at > bytes.len() {
        return Err(CentralDirectoryError::TruncatedDirectory);
    }
    let mut count = 0;
    while bytes.get(at..at.saturating_add(4)) == Some(b"PK\x01\x02") {
        let header_end = at
            .checked_add(46)
            .ok_or(CentralDirectoryError::SizeOverflow)?;
        let header = bytes
            .get(at..header_end)
            .ok_or(CentralDirectoryError::TruncatedDirectory)?;
        let length = |offset| u16::from_le_bytes([header[offset], header[offset + 1]]) as usize;
        at = at
            .checked_add(46 + length(28) + length(30) + length(32))
            .ok_or(CentralDirectoryError::SizeOverflow)?;
        if at > bytes.len() {
            return Err(CentralDirectoryError::TruncatedEntry);
        }
        count += 1;
        if count > max_entries {
            return Err(CentralDirectoryError::TooMany);
        }
    }
    Ok(CentralDirectory { at, count })
}

/// Verify a ZIP64 EOCD + locator trailer between the end of the central
/// directory (`at`) and the ZIP32 EOCD (`eocd`). Returns `Ok(true)` when a
/// structurally valid ZIP64 trailer matches `records`, `Ok(false)` when no
/// ZIP64 signature is present at `at`, and `Err(())` when a malformed ZIP64
/// trailer is present.
pub fn verify_zip64_trailer(
    bytes: &[u8],
    at: usize,
    eocd: usize,
    records: usize,
) -> std::result::Result<bool, ()> {
    let sig = bytes.get(at..at.saturating_add(4));
    if sig != Some(b"PK\x06\x06") {
        if sig == Some(b"PK\x06\x07") {
            return Err(());
        }
        return Ok(false);
    }
    if at.checked_add(56).is_none_or(|min_end| min_end > eocd) {
        return Err(());
    }
    let record_size = u64::from_le_bytes(bytes[at + 4..at + 12].try_into().unwrap());
    if record_size < 44 {
        return Err(());
    }
    let record_total = usize::try_from(record_size)
        .ok()
        .and_then(|sz| sz.checked_add(12))
        .and_then(|total| at.checked_add(total))
        .ok_or(())?;
    let expected_locator = eocd.checked_sub(20).ok_or(())?;
    if record_total != expected_locator
        || bytes.get(expected_locator..expected_locator + 4) != Some(b"PK\x06\x07")
    {
        return Err(());
    }
    let disk_number = u32::from_le_bytes(bytes[at + 16..at + 20].try_into().unwrap());
    let cd_start_disk = u32::from_le_bytes(bytes[at + 20..at + 24].try_into().unwrap());
    let entries_on_disk = u64::from_le_bytes(bytes[at + 24..at + 32].try_into().unwrap());
    let total_entries = u64::from_le_bytes(bytes[at + 32..at + 40].try_into().unwrap());
    let cd_size = u64::from_le_bytes(bytes[at + 40..at + 48].try_into().unwrap());
    let cd_offset = u64::from_le_bytes(bytes[at + 48..at + 56].try_into().unwrap());
    if disk_number != 0
        || cd_start_disk != 0
        || entries_on_disk != records as u64
        || total_entries != records as u64
        || cd_offset.checked_add(cd_size) != Some(at as u64)
        || (records == 0 && cd_size != 0)
        || (records > 0 && cd_size < (records as u64).saturating_mul(46))
    {
        return Err(());
    }
    let disk_with_eocd64 =
        u32::from_le_bytes(bytes[expected_locator + 4..expected_locator + 8].try_into().unwrap());
    let eocd64_offset =
        u64::from_le_bytes(bytes[expected_locator + 8..expected_locator + 16].try_into().unwrap());
    let total_disks = u32::from_le_bytes(
        bytes[expected_locator + 16..expected_locator + 20]
            .try_into()
            .unwrap(),
    );
    if disk_with_eocd64 != 0 || eocd64_offset != at as u64 || total_disks != 1 {
        return Err(());
    }
    Ok(true)
}

// zip 2.x/9.x indexes files by decoded name, hiding duplicate central records.
// Count the bounded central-directory records (ZIP32 or valid ZIP64) before
// trusting that deduplicated index.
fn central_record_count(bytes: &[u8], start: u64, eocd: usize) -> Result<usize> {
    let CentralDirectory { at, count } = count_central_directory_records(bytes, start, MAX_ENTRIES)
        .map_err(|error| match error {
            CentralDirectoryError::OffsetOverflow => Error::Limit("directory offset"),
            CentralDirectoryError::SizeOverflow => Error::Limit("directory size"),
            CentralDirectoryError::TruncatedDirectory => {
                Error::Invalid("truncated central directory".into())
            }
            CentralDirectoryError::TruncatedEntry => {
                Error::Invalid("truncated central entry".into())
            }
            CentralDirectoryError::TooMany => Error::Limit("archive entries"),
        })?;
    if at == eocd && bytes.get(at..at.saturating_add(4)) == Some(b"PK\x05\x06") {
        if has_zip64_eocd_markers(bytes, eocd) {
            return Err(malformed_zip64());
        }
        return Ok(count);
    }
    match verify_zip64_trailer(bytes, at, eocd, count) {
        Ok(true) => Ok(count),
        Err(()) => Err(malformed_zip64()),
        Ok(false) => {
            if has_zip64_pre_eocd(bytes, Some(eocd)) {
                Err(malformed_zip64())
            } else {
                Err(Error::Unsupported(
                    "non-ZIP32 or unsupported central directory trailer".into(),
                ))
            }
        }
    }
}

pub fn read(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>> {
    check_input_len(bytes.len())?;
    if crate::sketch::legacy_sqlite::is_sqlite_header(bytes) {
        return crate::sketch::legacy_sqlite::read_sqlite_sketch(bytes);
    }
    let eocd = find_zip_eocd(bytes);
    let mut zip = match zip::ZipArchive::new(Cursor::new(bytes)) {
        Ok(archive) => archive,
        Err(e) => {
            if has_zip64_pre_eocd(bytes, eocd) {
                return Err(malformed_zip64());
            }
            return Err(Error::Archive(e.to_string()));
        }
    };
    let eocd = match eocd {
        Some(pos) => pos,
        None => {
            return Err(if has_zip64_pre_eocd(bytes, None) {
                malformed_zip64()
            } else {
                Error::Invalid("missing ZIP end record".into())
            });
        }
    };
    if central_record_count(bytes, zip.central_directory_start(), eocd)? != zip.len() {
        return Err(Error::Ambiguous(
            "duplicate central directory identity".into(),
        ));
    }
    if zip.len() > MAX_ENTRIES {
        return Err(Error::Limit("archive entries"));
    }
    let mut files = BTreeMap::new();
    let mut names = HashSet::new();
    let mut total = 0u64;
    for index in 0..zip.len() {
        let mut file = zip
            .by_index(index)
            .map_err(|e| Error::Archive(e.to_string()))?;
        let raw_name = file
            .name()
            .map_err(|e| Error::Archive(e.to_string()))?
            .into_owned();
        let is_dir = file.is_dir() || raw_name.ends_with('/') || raw_name.ends_with('\\');
        let Some(name) = admit_archive_member(&raw_name, is_dir, file.unix_mode(), &mut names)
            .map_err(|error| {
                let reason = match error {
                    ArchiveMemberError::Symlink => "archive symlink".into(),
                    ArchiveMemberError::SpecialFile => "archive special file".into(),
                    ArchiveMemberError::UnsafeOrDuplicatePath => {
                        format!("unsafe/duplicate archive path: {raw_name}")
                    }
                };
                Error::Invalid(reason)
            })?
        else {
            continue;
        };
        let size = file.size();
        let limit = entry_limit(&name);
        if size > limit {
            return Err(Error::Limit("entry bytes"));
        }
        if size > RATIO_FLOOR && size > file.compressed_size().max(1).saturating_mul(MAX_RATIO) {
            return Err(Error::Limit("compression ratio"));
        }
        total = total.checked_add(size).ok_or(Error::Limit("total bytes"))?;
        if total > max_total_bytes() {
            return Err(Error::Limit("total bytes"));
        }
        // `size` already passed the entry, ratio and total gates above, so
        // reserving it stays inside the admitted budget and avoids regrowing
        // the buffer repeatedly while inflating.
        let mut data = Vec::new();
        let reserve = usize::try_from(size).map_err(|_| Error::Limit("entry bytes"))?;
        data.try_reserve_exact(reserve)
            .map_err(|_| Error::Limit("entry bytes"))?;
        file.by_ref()
            .take(size + 1)
            .read_to_end(&mut data)
            .map_err(|e| Error::Archive(e.to_string()))?;
        if data.len() as u64 != size {
            return Err(Error::Invalid("entry length mismatch".into()));
        }
        files.insert(name, data);
    }
    Ok(files)
}

pub(crate) fn write_with_overrides(
    base: &BTreeMap<String, Vec<u8>>,
    overrides: &BTreeMap<String, Vec<u8>>,
) -> Result<Vec<u8>> {
    let mut names: Vec<&str> = base
        .keys()
        .map(String::as_str)
        .chain(overrides.keys().map(String::as_str))
        .collect();
    names.sort_unstable();
    names.dedup();
    if names.len() > MAX_ENTRIES {
        return Err(Error::Limit("archive entries"));
    }
    let mut total = 0u64;
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    // Deflate JSON entries while keeping already-compressed binary media Stored,
    // so a valid <64 MiB archive never balloons past the save ceiling on resave.
    // Guard against exceeding our own MAX_RATIO zip-bomb gate on synthetic JSON.
    let stored =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let deflated = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for name in names {
        let data = overrides
            .get(name)
            .or_else(|| base.get(name))
            .expect("union contains name");
        if !safe_path(name) {
            return Err(Error::Invalid("unsafe archive path".into()));
        }
        if data.len() as u64 > entry_limit(name) {
            return Err(Error::Limit("entry bytes"));
        }
        total += data.len() as u64;
        if total > max_total_bytes() {
            return Err(Error::Limit("total bytes"));
        }
        if name.ends_with(".json") && data.len() > RATIO_FLOOR as usize {
            // Compress once through the ZIP writer's prepared-file path and
            // inspect its actual compressed size instead of deflating twice.
            let prepared = zip::write::PreparedZipFile::from_data(name, deflated, data)
                .map_err(|e| Error::Archive(e.to_string()))?;
            if (data.len() as u64)
                <= prepared
                    .compressed_size()
                    .max(1)
                    .saturating_mul(MAX_RATIO - 20)
            {
                writer
                    .add_prepared_file(prepared)
                    .map_err(|e| Error::Archive(e.to_string()))?;
            } else {
                writer
                    .start_file(name, stored)
                    .map_err(|e| Error::Archive(e.to_string()))?;
                writer
                    .write_all(data)
                    .map_err(|e| Error::Archive(e.to_string()))?;
            }
        } else {
            writer
                .start_file(name, stored)
                .map_err(|e| Error::Archive(e.to_string()))?;
            writer
                .write_all(data)
                .map_err(|e| Error::Archive(e.to_string()))?;
        }
    }
    let bytes = writer
        .finish()
        .map_err(|e| Error::Archive(e.to_string()))?
        .into_inner();
    if bytes.len() as u64 > max_total_bytes() {
        return Err(Error::Limit("archive output"));
    }
    Ok(bytes)
}

#[cfg(test)]
mod input_policy_tests {
    use super::*;

    #[test]
    fn compressed_input_admission_boundaries_without_allocation() {
        for len in [
            0,
            32 * 1024 * 1024 - 1,
            32 * 1024 * 1024,
            1024 * 1024 * 1024 - 1,
            max_input_bytes(),
        ] {
            assert!(check_input_len(len).is_ok(), "admission rejected {len}");
        }
        if let Some(over) = max_input_bytes().checked_add(1) {
            assert!(matches!(
                check_input_len(over),
                Err(Error::Limit("archive input"))
            ));
        }
        if max_input_bytes() < usize::MAX {
            assert!(matches!(
                check_input_len(usize::MAX),
                Err(Error::Limit("archive input"))
            ));
        }
        // wasm32 cannot hold 2^32. A truncating cast is 0 and rejects every archive.
        assert_eq!(u32::try_from(1u64 << 32).unwrap_or(u32::MAX), u32::MAX);
        assert!(addressable_bytes(1u64 << 32) > 4096);
        assert!(max_input_bytes() > 4096);
        // Admission is not proof that an archive is valid or can be expanded.
        assert!(read(&[]).is_err());
    }

    #[test]
    fn limits_derive_from_the_process_memory_budget() {
        let budget = crate::capacity::memory_budget_bytes();
        assert_eq!(
            max_input_bytes() as u64,
            budget.clamp(1_073_741_824, crate::capacity::WASM_ADDRESS_BYTES)
        );
        assert_eq!(max_total_bytes(), total_bytes_for(budget));
        assert_eq!(max_entry_bytes(), entry_bytes_for(budget));
        assert_eq!(
            max_document_bytes(),
            (budget / 4).clamp(16_777_216, 2_147_483_648)
        );
        assert_eq!(MAX_ENTRIES, 4096);
        assert_eq!(MAX_RATIO, 200);
        // document.json keeps its wider window at every budget.
        assert!(entry_limit("document.json") >= entry_limit("pages/x.json"));
    }

    #[test]
    fn draw_playground_measurements_fit_a_desktop_budget() {
        // Issue #1362: 79,541,074 byte file, 79,508,274 expanded bytes,
        // canvas.fig 23,620,394, 113 images summing to 50,351,225.
        // Every member is under the 64 MiB per-entry inflate ceiling. The
        // total exceeds a fixed 64 MiB gate and fits a 4 GiB working budget.
        let desktop = 4 * 1024 * 1024 * 1024;
        assert!(total_bytes_for(desktop) >= 79_508_274);
        assert!(entry_bytes_for(desktop) >= 23_620_394);
        assert!(23_620_394 <= 64 * 1024 * 1024);
        assert!(50_351_225 <= 64 * 1024 * 1024);
        assert!(total_bytes_for(64 * 1024 * 1024) < 79_508_274);
    }

    #[test]
    fn issue_8211_zip64_validation_special_files_control_bidi_and_zip32_preamble() {
        // 1. Control & bidi chars rejected by safe_path / normalize_archive_path.
        for bad in [
            "pages/a\nb.json",
            "pages/a\x01b.json",
            "pages/\u{202e}gnp.json",
            "pages/\u{2066}doc.json",
            "pages/\x7f.json",
        ] {
            assert!(!safe_path(bad), "safe_path must reject {bad:?}");
            assert!(
                normalize_archive_path(bad, false).is_err(),
                "normalize_archive_path must reject {bad:?}"
            );
        }
        assert!(safe_path("pages/normal-1_2:3.json"));

        // 2. Special Unix modes rejected by admit_archive_member; regular files & dirs admitted.
        let mut names = HashSet::new();
        for special_mode in [0o010644, 0o020600, 0o060600, 0o140755] {
            assert_eq!(
                admit_archive_member("document.json", false, Some(special_mode), &mut names),
                Err(ArchiveMemberError::SpecialFile),
                "mode {special_mode:#o} must be rejected"
            );
        }
        assert_eq!(
            admit_archive_member("link", false, Some(0o120777), &mut names),
            Err(ArchiveMemberError::Symlink)
        );
        assert_eq!(
            admit_archive_member("dir_as_file", false, Some(0o040755), &mut names),
            Err(ArchiveMemberError::SpecialFile)
        );
        assert_eq!(
            admit_archive_member("pages/", true, Some(0o040755), &mut names),
            Ok(None)
        );
        assert_eq!(
            admit_archive_member("document.json", false, Some(0o100644), &mut names),
            Ok(Some("document.json".into()))
        );

        // 3. count_central_directory_records fails closed when start > bytes.len().
        assert_eq!(
            count_central_directory_records(b"short", 100, MAX_ENTRIES).err(),
            Some(CentralDirectoryError::TruncatedDirectory)
        );

        // 4. verify_zip64_trailer validates all single-disk EOCD64 + locator fields.
        let build_zip64 = |disk: u32,
                           cd_disk: u32,
                           disk_entries: u64,
                           total_entries: u64,
                           cd_size: u64,
                           cd_offset: u64,
                           loc_disk: u32,
                           loc_eocd64_off: u64,
                           loc_total_disks: u32| {
            let at = 16usize;
            let eocd = at + 56 + 20;
            let mut buf = vec![0u8; eocd + 22];
            buf[at..at + 4].copy_from_slice(b"PK\x06\x06");
            buf[at + 4..at + 12].copy_from_slice(&44u64.to_le_bytes());
            buf[at + 16..at + 20].copy_from_slice(&disk.to_le_bytes());
            buf[at + 20..at + 24].copy_from_slice(&cd_disk.to_le_bytes());
            buf[at + 24..at + 32].copy_from_slice(&disk_entries.to_le_bytes());
            buf[at + 32..at + 40].copy_from_slice(&total_entries.to_le_bytes());
            buf[at + 40..at + 48].copy_from_slice(&cd_size.to_le_bytes());
            buf[at + 48..at + 56].copy_from_slice(&cd_offset.to_le_bytes());
            let loc = at + 56;
            buf[loc..loc + 4].copy_from_slice(b"PK\x06\x07");
            buf[loc + 4..loc + 8].copy_from_slice(&loc_disk.to_le_bytes());
            buf[loc + 8..loc + 16].copy_from_slice(&loc_eocd64_off.to_le_bytes());
            buf[loc + 16..loc + 20].copy_from_slice(&loc_total_disks.to_le_bytes());
            buf[eocd..eocd + 4].copy_from_slice(b"PK\x05\x06");
            (buf, at, eocd)
        };
        let (good, at, eocd) = build_zip64(0, 0, 0, 0, 0, 16, 0, 16, 1);
        assert_eq!(verify_zip64_trailer(&good, at, eocd, 0), Ok(true));
        // Multi-disk EOCD64, mismatched entries_on_disk, bad cd_offset, garbage locator fields all fail.
        for bad in [
            build_zip64(1, 0, 0, 0, 0, 16, 0, 16, 1),
            build_zip64(0, 1, 0, 0, 0, 16, 0, 16, 1),
            build_zip64(0, 0, 1, 0, 0, 16, 0, 16, 1),
            build_zip64(0, 0, 0, 0, 8, 8, 0, 16, 1),
            build_zip64(0, 0, 0, 0, 0, 0, 0, 16, 1),
            build_zip64(0, 0, 0, 0, 0, 16, 1, 16, 1),
            build_zip64(0, 0, 0, 0, 0, 16, 0, 0, 1),
            build_zip64(0, 0, 0, 0, 0, 16, 0, 16, 2),
        ] {
            assert_eq!(verify_zip64_trailer(&bad.0, bad.1, bad.2, 0), Err(()));
        }

        // 5. Valid empty ZIP32 archive with benign `PK\x06\x06` preamble is accepted.
        let mut with_preamble = b"preamble PK\x06\x06 header".to_vec();
        let empty_zip = zip::ZipWriter::new(Cursor::new(Vec::new()))
            .finish()
            .unwrap()
            .into_inner();
        with_preamble.extend_from_slice(&empty_zip);
        let files = read(&with_preamble).expect("valid ZIP32 with PK\\x06\\x06 preamble must load");
        assert!(files.is_empty());

        // Negative control: empty EOCD immediately preceded by a malformed ZIP64 locator fails.
        let mut bad_loc = vec![0u8; 20];
        bad_loc[0..4].copy_from_slice(b"PK\x06\x07");
        bad_loc.extend_from_slice(&empty_zip);
        assert!(matches!(read(&bad_loc), Err(Error::Unsupported(_))));
    }
}
