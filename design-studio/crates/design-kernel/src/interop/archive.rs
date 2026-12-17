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

fn checked_archive(
    bytes: &[u8],
    limits: ArchiveLimits,
) -> Result<zip::ZipArchive<std::io::Cursor<&[u8]>>> {
    if bytes.len() > limits.input {
        return Err(archive_limit("input bytes"));
    }
    let has_zip64_pre_eocd = |limit: usize| {
        let start = limit.saturating_sub(4096);
        bytes[start..limit]
            .windows(4)
            .any(|sig| sig == b"PK\x06\x06" || sig == b"PK\x06\x07")
    };
    let end = crate::sketch::archive::find_zip_eocd(bytes);
    let archive = match zip::ZipArchive::new(std::io::Cursor::new(bytes)) {
        Ok(archive) => archive,
        Err(e) => {
            if has_zip64_pre_eocd(end.unwrap_or(bytes.len())) {
                return Err(Error::Unsupported(
                    "ZIP64 archives with malformed or unsupported trailers are not supported"
                        .into(),
                ));
            }
            return Err(Error::NotAZip(e.to_string()));
        }
    };
    let end = match end {
        Some(pos) => pos,
        None => {
            return Err(if has_zip64_pre_eocd(bytes.len()) {
                Error::Unsupported(
                    "ZIP64 archives with malformed or unsupported trailers are not supported"
                        .into(),
                )
            } else {
                Error::NotAZip("missing ZIP end record".into())
            });
        }
    };
    let directory_start = usize::try_from(archive.central_directory_start())
        .map_err(|_| Error::NotAZip("invalid central directory offset".into()))?;
    let mut at = directory_start;
    // zip deduplicates central-directory names. Count original records so
    // ambiguous duplicates cannot silently overwrite each other. Both ZIP32
    // and valid bounded ZIP64 archives are admitted; never extract to disk.
    let mut records = 0;
    while bytes.get(at..at.saturating_add(4)) == Some(b"PK\x01\x02") {
        let header = bytes
            .get(at..at.saturating_add(46))
            .ok_or_else(|| Error::NotAZip("truncated central directory".into()))?;
        let length = |offset| u16::from_le_bytes([header[offset], header[offset + 1]]) as usize;
        at = at
            .checked_add(46 + length(28) + length(30) + length(32))
            .filter(|end_pos| *end_pos <= bytes.len())
            .ok_or_else(|| Error::NotAZip("truncated central entry".into()))?;
        records += 1;
        if records > limits.entries {
            return Err(archive_limit("entry count"));
        }
    }
    if at == end && bytes.get(at..at.saturating_add(4)) == Some(b"PK\x05\x06") {
        if records == 0 && end > 0 && has_zip64_pre_eocd(end) {
            return Err(Error::Unsupported(
                "ZIP64 archives with malformed or unsupported trailers are not supported".into(),
            ));
        }
    } else {
        match crate::sketch::archive::verify_zip64_trailer(bytes, at, end, records) {
            Ok(true) => {}
            Err(()) => {
                return Err(Error::Unsupported(
                    "ZIP64 archives with malformed or unsupported trailers are not supported"
                        .into(),
                ));
            }
            Ok(false) => {
                if has_zip64_pre_eocd(end) {
                    return Err(Error::Unsupported(
                        "ZIP64 archives with malformed or unsupported trailers are not supported"
                            .into(),
                    ));
                }
                return Err(Error::Unsupported(
                    "non-ZIP32 or unsupported central directory trailer".into(),
                ));
            }
        }
    }
    if records != archive.len() {
        return Err(Error::NotAZip(
            "duplicate central directory identity".into(),
        ));
    }
    Ok(archive)
}

pub(super) fn read_zip(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>> {
    read_zip_bounded(bytes, archive_limits())
}

pub(super) fn read_fig_zip(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>> {
    read_zip_bounded_filtered_inner(bytes, archive_limits(), None, true)
}

pub(super) fn read_zip_bounded(
    bytes: &[u8],
    limits: ArchiveLimits,
) -> Result<BTreeMap<String, Vec<u8>>> {
    read_zip_bounded_filtered_inner(bytes, limits, None, false)
}

/// `only` expands just those members. Every other member stays compressed and
/// does not spend the expanded-byte budget. A requested member still uses the
/// same per-entry and total ceilings; exceeding one is an error, not a skip.
pub(super) fn read_zip_bounded_filtered(
    bytes: &[u8],
    limits: ArchiveLimits,
    only: Option<&BTreeSet<String>>,
) -> Result<BTreeMap<String, Vec<u8>>> {
    read_zip_bounded_filtered_inner(bytes, limits, only, false)
}

fn read_zip_bounded_filtered_inner(
    bytes: &[u8],
    limits: ArchiveLimits,
    only: Option<&BTreeSet<String>>,
    fig_compat: bool,
) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut archive = checked_archive(bytes, limits)?;
    let mut out = BTreeMap::new();
    let mut names = std::collections::BTreeSet::new();
    let mut total = 0u64;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| Error::Io(e.to_string()))?;
        let raw_name = file
            .name()
            .map_err(|e| Error::Io(e.to_string()))?
            .into_owned();
        let is_dir = file.is_dir() || raw_name.ends_with('/') || raw_name.ends_with('\\');
        if file
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err(Error::NotAZip("archive symlink".into()));
        }
        let Some(name) = crate::sketch::archive::normalize_archive_path(&raw_name, is_dir)
            .map_err(|()| Error::NotAZip(format!("unsafe/duplicate archive path: {raw_name}")))?
        else {
            continue;
        };
        if !names.insert(name.clone()) {
            return Err(Error::NotAZip(format!(
                "unsafe/duplicate archive path: {raw_name}"
            )));
        }
        if is_dir {
            continue;
        }
        if only.is_some_and(|wanted| !wanted.contains(&name) && !wanted.contains(&raw_name)) {
            continue;
        }
        let declared = file.size();
        let remaining = limits.total.saturating_sub(total);
        let entry_limit =
            if name == "document.json" || (fig_compat && name.eq_ignore_ascii_case("canvas.fig")) {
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
    let mut archive = checked_archive(bytes, limits)?;
    let mut members = Vec::new();
    let mut names = BTreeSet::new();
    for i in 0..archive.len() {
        let file = archive.by_index(i).map_err(|e| Error::Io(e.to_string()))?;
        let raw_name = file
            .name()
            .map_err(|e| Error::Io(e.to_string()))?
            .into_owned();
        let is_dir = file.is_dir() || raw_name.ends_with('/') || raw_name.ends_with('\\');
        if file
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err(Error::NotAZip("archive symlink".into()));
        }
        let Some(name) = crate::sketch::archive::normalize_archive_path(&raw_name, is_dir)
            .map_err(|()| Error::NotAZip(format!("unsafe/duplicate archive path: {raw_name}")))?
        else {
            continue;
        };
        if !names.insert(name.clone()) {
            return Err(Error::NotAZip(format!(
                "unsafe/duplicate archive path: {raw_name}"
            )));
        }
        if is_dir {
            continue;
        }
        members.push(ZipMember {
            name,
            size: file.size(),
        });
    }
    Ok(members)
}

#[cfg(test)]
pub(super) fn write_zip(entries: &[(String, Vec<u8>)]) -> Result<Vec<u8>> {
    write_zip_with(entries, None)
}

pub(super) fn write_sketch_zip(entries: &[(String, Vec<u8>)]) -> Result<Vec<u8>> {
    write_zip_with(entries, Some("images/"))
}

fn write_zip_with(entries: &[(String, Vec<u8>)], stored_prefix: Option<&str>) -> Result<Vec<u8>> {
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
        for (name, data) in entries {
            let method = if stored_prefix.is_some_and(|prefix| name.starts_with(prefix)) {
                zip::CompressionMethod::Stored
            } else {
                zip::CompressionMethod::Deflated
            };
            let options = zip::write::SimpleFileOptions::default().compression_method(method);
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
