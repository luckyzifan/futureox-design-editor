//! ZIP32 admission and member reads for converted documents and local libraries.
use super::{Error, Result};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashSet};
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

fn malformed_zip64() -> Error {
    Error::Unsupported(
        "ZIP64 archives with malformed or unsupported trailers are not supported".into(),
    )
}

fn checked_archive(
    bytes: &[u8],
    limits: ArchiveLimits,
) -> Result<zip::ZipArchive<std::io::Cursor<&[u8]>>> {
    if bytes.len() > limits.input {
        return Err(archive_limit("input bytes"));
    }
    use crate::sketch::archive;
    let end = archive::find_zip_eocd(bytes);
    let zip_archive = match zip::ZipArchive::new(std::io::Cursor::new(bytes)) {
        Ok(archive) => archive,
        Err(e) => {
            if archive::has_zip64_pre_eocd(bytes, end) {
                return Err(malformed_zip64());
            }
            return Err(Error::NotAZip(e.to_string()));
        }
    };
    let end = match end {
        Some(pos) => pos,
        None => {
            return Err(if archive::has_zip64_pre_eocd(bytes, None) {
                malformed_zip64()
            } else {
                Error::NotAZip("missing ZIP end record".into())
            });
        }
    };
    // zip deduplicates central-directory names. Count original records so
    // ambiguous duplicates cannot silently overwrite each other. Both ZIP32
    // and valid bounded ZIP64 archives are admitted; never extract to disk.
    let archive::CentralDirectory { at, count: records } =
        archive::count_central_directory_records(
            bytes,
            zip_archive.central_directory_start(),
            limits.entries,
        )
        .map_err(|error| match error {
            archive::CentralDirectoryError::OffsetOverflow => {
                Error::NotAZip("invalid central directory offset".into())
            }
            archive::CentralDirectoryError::SizeOverflow
            | archive::CentralDirectoryError::TruncatedEntry => {
                Error::NotAZip("truncated central entry".into())
            }
            archive::CentralDirectoryError::TruncatedDirectory => {
                Error::NotAZip("truncated central directory".into())
            }
            archive::CentralDirectoryError::TooMany => archive_limit("entry count"),
        })?;
    if at == end && bytes.get(at..at.saturating_add(4)) == Some(b"PK\x05\x06") {
        if archive::has_zip64_eocd_markers(bytes, end) {
            return Err(malformed_zip64());
        }
    } else {
        match archive::verify_zip64_trailer(bytes, at, end, records) {
            Ok(true) => {}
            Err(()) => return Err(malformed_zip64()),
            Ok(false) => {
                if archive::has_zip64_pre_eocd(bytes, Some(end)) {
                    return Err(malformed_zip64());
                }
                return Err(Error::Unsupported(
                    "non-ZIP32 or unsupported central directory trailer".into(),
                ));
            }
        }
    }
    if records != zip_archive.len() {
        return Err(Error::NotAZip(
            "duplicate central directory identity".into(),
        ));
    }
    Ok(zip_archive)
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

/// Admission shared by every archive walk: a member may not be a symlink, its
/// path must normalize to one safe identity, and that identity may not repeat.
/// `Ok(None)` skips a directory entry or one the path normalizer drops; the
/// admitted name is returned with the raw archive spelling for name filters.
fn admitted_member(
    file: &mut zip::read::ZipFile<'_, std::io::Cursor<&[u8]>>,
    names: &mut HashSet<String>,
) -> Result<Option<(String, String)>> {
    let raw_name = file
        .name()
        .map_err(|e| Error::Io(e.to_string()))?
        .into_owned();
    let is_dir = file.is_dir() || raw_name.ends_with('/') || raw_name.ends_with('\\');
    match crate::sketch::archive::admit_archive_member(&raw_name, is_dir, file.unix_mode(), names) {
        Ok(Some(name)) => Ok(Some((name, raw_name))),
        Ok(None) => Ok(None),
        Err(crate::sketch::archive::ArchiveMemberError::Symlink) => {
            Err(Error::NotAZip("archive symlink".into()))
        }
        Err(crate::sketch::archive::ArchiveMemberError::SpecialFile) => {
            Err(Error::NotAZip("archive special file".into()))
        }
        Err(crate::sketch::archive::ArchiveMemberError::UnsafeOrDuplicatePath) => Err(
            Error::NotAZip(format!("unsafe/duplicate archive path: {raw_name}")),
        ),
    }
}

pub(super) fn fig_archive_markers(files: &BTreeMap<String, Vec<u8>>) -> bool {
    files
        .keys()
        .any(|name| name.eq_ignore_ascii_case("canvas.fig"))
}

pub(super) fn is_fig_archive(bytes: &[u8]) -> bool {
    matches!(read_fig_zip(bytes), Ok(files) if fig_archive_markers(&files))
}

fn read_zip_bounded_filtered_inner(
    bytes: &[u8],
    limits: ArchiveLimits,
    only: Option<&BTreeSet<String>>,
    fig_compat: bool,
) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut archive = checked_archive(bytes, limits)?;
    let mut out = BTreeMap::new();
    let mut names = HashSet::new();
    let mut total = 0u64;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| Error::Io(e.to_string()))?;
        let Some((name, raw_name)) = admitted_member(&mut file, &mut names)? else {
            continue;
        };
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
    let mut names = HashSet::new();
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| Error::Io(e.to_string()))?;
        let Some((name, _)) = admitted_member(&mut file, &mut names)? else {
            continue;
        };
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
