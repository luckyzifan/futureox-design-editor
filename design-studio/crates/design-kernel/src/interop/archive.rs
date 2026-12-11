//! ZIP32 admission and member reads for converted documents and local libraries.
use super::{Error, Result};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};

/// Resource ceilings shared with the lossless Sketch archive adapter. These
/// constrain compressed input and actual decompressed bytes, not just ZIP claims.
#[derive(Clone, Copy)]
pub(super) struct ArchiveLimits {
    pub(super) input: usize,
    pub(super) entries: usize,
    pub(super) entry: u64,
    pub(super) document_entry: u64,
    pub(super) total: u64,
}

pub(super) fn archive_limits() -> ArchiveLimits {
    ArchiveLimits {
        input: crate::sketch::archive::max_input_bytes(),
        entries: crate::sketch::archive::MAX_ENTRIES,
        entry: crate::sketch::archive::max_entry_bytes(),
        document_entry: crate::sketch::archive::max_document_bytes(),
        total: crate::sketch::archive::max_total_bytes(),
    }
}

pub(super) fn archive_limit(message: &str) -> Error {
    Error::Unsupported(format!("archive resource limit: {message}"))
}

pub(super) fn read_zip(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>> {
    read_zip_bounded(bytes, archive_limits())
}

pub(super) fn read_zip_bounded(
    bytes: &[u8],
    limits: ArchiveLimits,
) -> Result<BTreeMap<String, Vec<u8>>> {
    read_zip_bounded_filtered(bytes, limits, None)
}

/// `only` expands just those members. Every other member stays compressed and
/// does not spend the expanded-byte budget. A requested member still uses the
/// same per-entry and total ceilings; exceeding one is an error, not a skip.
pub(super) fn read_zip_bounded_filtered(
    bytes: &[u8],
    limits: ArchiveLimits,
    only: Option<&BTreeSet<String>>,
) -> Result<BTreeMap<String, Vec<u8>>> {
    if bytes.len() > limits.input {
        return Err(archive_limit("input bytes"));
    }
    // Preflight the original directory before ZipArchive allocates its index.
    // ZIP32's end record has a bounded comment. Compute the physical directory
    // start from its size so ordinary prepended/self-extracting data still works.
    let zip64_window = &bytes[bytes.len().saturating_sub(22 + 20 + u16::MAX as usize)..];
    if zip64_window
        .windows(4)
        .any(|sig| sig == b"PK\x06\x06" || sig == b"PK\x06\x07")
    {
        return Err(Error::Unsupported(
            "ZIP64 archives are not supported (ZIP32 required)".into(),
        ));
    }
    let end = (bytes.len().saturating_sub(22 + u16::MAX as usize)..bytes.len().saturating_sub(21))
        .rev()
        .find(|&at| {
            bytes.get(at..at + 4) == Some(b"PK\x05\x06")
                && at + 22 + u16::from_le_bytes([bytes[at + 20], bytes[at + 21]]) as usize
                    == bytes.len()
        })
        .ok_or_else(|| Error::NotAZip("missing ZIP32 end record".into()))?;
    if u16::from_le_bytes([bytes[end + 10], bytes[end + 11]]) == u16::MAX
        || u32::from_le_bytes(bytes[end + 12..end + 16].try_into().unwrap()) == u32::MAX
        || u32::from_le_bytes(bytes[end + 16..end + 20].try_into().unwrap()) == u32::MAX
    {
        return Err(Error::Unsupported(
            "ZIP64 archives are not supported (ZIP32 required)".into(),
        ));
    }
    let directory_size = u32::from_le_bytes(bytes[end + 12..end + 16].try_into().unwrap()) as usize;
    let directory_start = end
        .checked_sub(directory_size)
        .ok_or_else(|| Error::NotAZip("invalid central directory size".into()))?;
    let mut at = directory_start;
    // zip 2.x deduplicates central-directory names. Count original records so
    // ambiguous duplicates cannot silently overwrite each other. As in the
    // strict Sketch adapter, accept ZIP32 only; never extract to the filesystem.
    let mut records = 0;
    while bytes.get(at..at.saturating_add(4)) == Some(b"PK\x01\x02") {
        let header = bytes
            .get(at..at.saturating_add(46))
            .ok_or_else(|| Error::NotAZip("truncated central directory".into()))?;
        let length = |offset| u16::from_le_bytes([header[offset], header[offset + 1]]) as usize;
        at = at
            .checked_add(46 + length(28) + length(30) + length(32))
            .filter(|end| *end <= bytes.len())
            .ok_or_else(|| Error::NotAZip("truncated central entry".into()))?;
        records += 1;
        if records > limits.entries {
            return Err(archive_limit("entry count"));
        }
    }
    if at != end || bytes.get(at..at.saturating_add(4)) != Some(b"PK\x05\x06") {
        return Err(Error::Unsupported(
            "non-ZIP32 or unsupported central directory trailer".into(),
        ));
    }
    let cursor = std::io::Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(cursor).map_err(|e| Error::NotAZip(e.to_string()))?;
    if archive.central_directory_start() != directory_start as u64 {
        return Err(Error::NotAZip(
            "inconsistent central directory offset".into(),
        ));
    }
    if records != archive.len() {
        return Err(Error::NotAZip(
            "duplicate central directory identity".into(),
        ));
    }
    let mut out = BTreeMap::new();
    let mut names = std::collections::BTreeSet::new();
    let mut total = 0u64;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| Error::Io(e.to_string()))?;
        let name = file
            .name()
            .map_err(|e| Error::Io(e.to_string()))?
            .into_owned();
        let path = name.strip_suffix('/').unwrap_or(&name);
        if !crate::sketch::archive::safe_path(path) || !names.insert(path.to_owned()) {
            return Err(Error::NotAZip(format!(
                "unsafe/duplicate archive path: {name}"
            )));
        }
        if file
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err(Error::NotAZip("archive symlink".into()));
        }
        if file.is_dir() {
            continue;
        }
        if only.is_some_and(|wanted| !wanted.contains(&name) && !wanted.contains(path)) {
            continue;
        }
        let declared = file.size();
        let remaining = limits.total.saturating_sub(total);
        let entry_limit = if name == "document.json" {
            limits.document_entry
        } else {
            limits.entry
        };
        if declared > entry_limit {
            return Err(archive_limit("entry expanded bytes"));
        }
        if declared > remaining {
            return Err(archive_limit("total expanded bytes"));
        }
        let allowed = entry_limit.min(remaining);
        // Never reserve according to untrusted metadata. Read at most the
        // remaining budget plus one sentinel byte, including when size lies.
        let mut data = Vec::new();
        file.by_ref()
            .take(allowed.saturating_add(1))
            .read_to_end(&mut data)
            .map_err(|e| Error::Io(e.to_string()))?;
        let actual = data.len() as u64;
        if actual > allowed {
            return Err(archive_limit(if remaining < entry_limit {
                "total expanded bytes"
            } else {
                "entry expanded bytes"
            }));
        }
        if actual != declared {
            return Err(Error::NotAZip("entry length mismatch".into()));
        }
        total += actual; // actual <= remaining, so this cannot overflow.
        out.insert(name, data);
    }
    Ok(out)
}

pub(super) struct ZipMember {
    pub(super) name: String,
    pub(super) size: u64,
}

/// Names and declared sizes only. The same directory checks run, and no member
/// body is expanded.
pub(super) fn sketch_zip_members(bytes: &[u8], limits: ArchiveLimits) -> Result<Vec<ZipMember>> {
    if bytes.len() > limits.input {
        return Err(archive_limit("input bytes"));
    }
    let zip64_window = &bytes[bytes.len().saturating_sub(22 + 20 + u16::MAX as usize)..];
    if zip64_window
        .windows(4)
        .any(|sig| sig == b"PK\x06\x06" || sig == b"PK\x06\x07")
    {
        return Err(Error::Unsupported(
            "ZIP64 archives are not supported (ZIP32 required)".into(),
        ));
    }
    let end = (bytes.len().saturating_sub(22 + u16::MAX as usize)..bytes.len().saturating_sub(21))
        .rev()
        .find(|&at| {
            bytes.get(at..at + 4) == Some(b"PK\x05\x06")
                && at + 22 + u16::from_le_bytes([bytes[at + 20], bytes[at + 21]]) as usize
                    == bytes.len()
        })
        .ok_or_else(|| Error::NotAZip("missing ZIP32 end record".into()))?;
    if u16::from_le_bytes([bytes[end + 10], bytes[end + 11]]) == u16::MAX
        || u32::from_le_bytes(bytes[end + 12..end + 16].try_into().unwrap()) == u32::MAX
        || u32::from_le_bytes(bytes[end + 16..end + 20].try_into().unwrap()) == u32::MAX
    {
        return Err(Error::Unsupported(
            "ZIP64 archives are not supported (ZIP32 required)".into(),
        ));
    }
    let directory_size = u32::from_le_bytes(bytes[end + 12..end + 16].try_into().unwrap()) as usize;
    let directory_start = end
        .checked_sub(directory_size)
        .ok_or_else(|| Error::NotAZip("invalid central directory size".into()))?;
    let mut at = directory_start;
    let mut records = 0;
    while bytes.get(at..at.saturating_add(4)) == Some(b"PK\x01\x02") {
        let header = bytes
            .get(at..at.saturating_add(46))
            .ok_or_else(|| Error::NotAZip("truncated central directory".into()))?;
        let length = |offset| u16::from_le_bytes([header[offset], header[offset + 1]]) as usize;
        at = at
            .checked_add(46 + length(28) + length(30) + length(32))
            .filter(|end| *end <= bytes.len())
            .ok_or_else(|| Error::NotAZip("truncated central entry".into()))?;
        records += 1;
        if records > limits.entries {
            return Err(archive_limit("entry count"));
        }
    }
    if at != end || bytes.get(at..at.saturating_add(4)) != Some(b"PK\x05\x06") {
        return Err(Error::Unsupported(
            "non-ZIP32 or unsupported central directory trailer".into(),
        ));
    }
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|e| Error::NotAZip(e.to_string()))?;
    if archive.central_directory_start() != directory_start as u64 {
        return Err(Error::NotAZip(
            "inconsistent central directory offset".into(),
        ));
    }
    if records != archive.len() {
        return Err(Error::NotAZip(
            "duplicate central directory identity".into(),
        ));
    }
    let mut members = Vec::new();
    let mut names = BTreeSet::new();
    for i in 0..archive.len() {
        let file = archive.by_index(i).map_err(|e| Error::Io(e.to_string()))?;
        let name = file
            .name()
            .map_err(|e| Error::Io(e.to_string()))?
            .into_owned();
        let path = name.strip_suffix('/').unwrap_or(&name);
        if !crate::sketch::archive::safe_path(path) || !names.insert(path.to_owned()) {
            return Err(Error::NotAZip(format!(
                "unsafe/duplicate archive path: {name}"
            )));
        }
        if file
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err(Error::NotAZip("archive symlink".into()));
        }
        if file.is_dir() {
            continue;
        }
        members.push(ZipMember {
            name,
            size: file.size(),
        });
    }
    Ok(members)
}

pub(super) fn write_zip(entries: &[(String, Vec<u8>)]) -> Result<Vec<u8>> {
    // The writer obeys the same per-entry/total expanded budgets the reader
    // enforces, so an oversized payload fails loudly at export instead of
    // producing an archive this codec (and the strict Sketch adapter) would
    // refuse to reopen.
    let limits = archive_limits();
    if entries.len() > limits.entries {
        return Err(archive_limit("entry count"));
    }
    let mut total = 0u64;
    for (name, data) in entries {
        let limit = if name == "document.json" {
            limits.document_entry
        } else {
            limits.entry
        };
        if data.len() as u64 > limit {
            return Err(archive_limit("entry expanded bytes"));
        }
        total = total.saturating_add(data.len() as u64);
        if total > limits.total {
            return Err(archive_limit("total expanded bytes"));
        }
    }
    let mut sink = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut sink);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in entries {
            zip.start_file(name.as_str(), options)
                .map_err(|e| Error::Io(e.to_string()))?;
            zip.write_all(data).map_err(|e| Error::Io(e.to_string()))?;
        }
        zip.finish().map_err(|e| Error::Io(e.to_string()))?;
    }
    Ok(sink.into_inner())
}

pub(super) fn json_part(files: &BTreeMap<String, Vec<u8>>, name: &str) -> Result<Value> {
    let data = files
        .get(name)
        .ok_or_else(|| Error::MissingPart(name.to_string()))?;
    serde_json::from_slice(data).map_err(|e| Error::MalformedJson(format!("{name}: {e}")))
}
