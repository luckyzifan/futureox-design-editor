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

pub(super) fn expanded_byte_limit(encoded_bytes: usize) -> usize {
    addressable_bytes(RATIO_FLOOR.max((encoded_bytes as u64).saturating_mul(MAX_RATIO)))
}

pub fn safe_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && !path.starts_with('/')
        && !path.contains(['\\', ':', '\0'])
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != "..")
}

fn has_zip64_trailer(bytes: &[u8]) -> bool {
    let window_start = bytes.len().saturating_sub(22 + 20 + u16::MAX as usize);
    let tail = &bytes[window_start..];
    tail.windows(4)
        .any(|sig| sig == b"PK\x06\x06" || sig == b"PK\x06\x07")
}

// zip 2.x indexes files by decoded name, hiding duplicate central records.
// Count the bounded ZIP32 records before trusting that deduplicated index.
fn central_record_count(bytes: &[u8], start: u64) -> Result<usize> {
    let mut at = usize::try_from(start).map_err(|_| Error::Limit("directory offset"))?;
    let mut count = 0;
    while bytes.get(at..at.saturating_add(4)) == Some(b"PK\x01\x02") {
        let header = bytes
            .get(at..at.checked_add(46).ok_or(Error::Limit("directory size"))?)
            .ok_or_else(|| Error::Invalid("truncated central directory".into()))?;
        let length = |offset| u16::from_le_bytes([header[offset], header[offset + 1]]) as usize;
        at = at
            .checked_add(46 + length(28) + length(30) + length(32))
            .ok_or(Error::Limit("directory size"))?;
        if at > bytes.len() {
            return Err(Error::Invalid("truncated central entry".into()));
        }
        count += 1;
        if count > MAX_ENTRIES {
            return Err(Error::Limit("archive entries"));
        }
    }
    if bytes.get(at..at.saturating_add(4)) == Some(b"PK\x06\x06")
        || bytes.get(at..at.saturating_add(4)) == Some(b"PK\x06\x07")
    {
        return Err(Error::Unsupported(
            "ZIP64 Sketch archives are not supported (ZIP32 required)".into(),
        ));
    }
    if bytes.get(at..at.saturating_add(4)) != Some(b"PK\x05\x06") {
        return Err(Error::Unsupported(
            "non-ZIP32 or unsupported central directory trailer".into(),
        ));
    }
    Ok(count)
}

pub fn read(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>> {
    check_input_len(bytes.len())?;
    if crate::sketch::legacy_sqlite::is_sqlite_header(bytes) {
        return crate::sketch::legacy_sqlite::read_sqlite_sketch(bytes);
    }
    if has_zip64_trailer(bytes) {
        return Err(Error::Unsupported(
            "ZIP64 Sketch archives are not supported (ZIP32 required)".into(),
        ));
    }
    let mut zip =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| Error::Archive(e.to_string()))?;
    if central_record_count(bytes, zip.central_directory_start())? != zip.len() {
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
        let name = file
            .name()
            .map_err(|e| Error::Archive(e.to_string()))?
            .into_owned();
        let path = name.strip_suffix('/').unwrap_or(&name);
        if !safe_path(path) || !names.insert(path.to_owned()) {
            return Err(Error::Invalid(format!(
                "unsafe/duplicate archive path: {name}"
            )));
        }
        if file.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000) {
            return Err(Error::Invalid("archive symlink".into()));
        }
        if file.is_dir() {
            continue;
        }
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
        let mut data = Vec::new();
        file.by_ref()
            .take(limit + 1)
            .read_to_end(&mut data)
            .map_err(|e| Error::Archive(e.to_string()))?;
        if data.len() as u64 != size {
            return Err(Error::Invalid("entry length mismatch".into()));
        }
        files.insert(name, data);
    }
    Ok(files)
}

pub(crate) fn write(files: &BTreeMap<String, Vec<u8>>) -> Result<Vec<u8>> {
    if files.len() > MAX_ENTRIES {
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
    for (name, data) in files {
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
        let use_deflate = name.ends_with(".json") && data.len() > RATIO_FLOOR as usize && {
            let probe = miniz_oxide::deflate::compress_to_vec(data, 6);
            (data.len() as u64) <= (probe.len().max(1) as u64).saturating_mul(MAX_RATIO - 20)
        };
        writer
            .start_file(name, if use_deflate { deflated } else { stored })
            .map_err(|e| Error::Archive(e.to_string()))?;
        writer
            .write_all(data)
            .map_err(|e| Error::Archive(e.to_string()))?;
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
}
