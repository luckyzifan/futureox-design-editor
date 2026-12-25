#[cfg(test)]
use std::sync::Mutex;
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const RESERVE_BYTES: usize = 256 * 1024;
const WAL_HEADER_BYTES: u64 = 32;
const WAL_INDEX_VERSION: u32 = 3_007_000;

fn reserve_path(database: &Path) -> PathBuf {
    let mut name = std::ffi::OsString::from(".");
    name.push(database.file_name().expect("validated workspace filename"));
    name.push(".reopen-space-v1");
    database.with_file_name(name)
}

fn reserve_staging_path(database: &Path) -> PathBuf {
    let mut name = std::ffi::OsString::from(".");
    name.push(database.file_name().expect("validated workspace filename"));
    name.push(".reopen-space-v1.tmp");
    database.with_file_name(name)
}

pub(super) fn clean_staging(database: &Path) {
    let staging = reserve_staging_path(database);
    if fs::symlink_metadata(&staging)
        .ok()
        .is_some_and(|meta| meta.is_file() && !meta.file_type().is_symlink())
    {
        let _ = fs::remove_file(&staging);
    }
}

fn sibling(database: &Path, suffix: &str) -> PathBuf {
    let mut name =
        std::ffi::OsString::from(database.file_name().expect("validated workspace filename"));
    name.push(suffix);
    database.with_file_name(name)
}

const RESERVE_MARKER_PREFIX: &[u8] = b"Futureox SQLite workspace reopen reserve v1\n";
const RESERVE_DIGEST_HEX_LEN: usize = 64;
const RESERVE_MARKER_LEN: usize = RESERVE_MARKER_PREFIX.len() + RESERVE_DIGEST_HEX_LEN + 1;

fn marker_with(digest: &str) -> String {
    format!("Futureox SQLite workspace reopen reserve v1\n{digest}\n")
}

fn marker(database: &Path) -> String {
    let digest = crate::hash(database.as_os_str().as_encoded_bytes());
    marker_with(&digest)
}

/// Marker written by pre-fix x86 SHA-NI builds (#2907/#3272). Accepted only
/// for existing reserves so an upgrade can keep using them; new reserves use
/// the canonical marker.
fn legacy_marker(database: &Path) -> String {
    let digest = crate::legacy_hash(database.as_os_str().as_encoded_bytes());
    marker_with(&digest)
}

fn canonical_database_path(database: &Path) -> Option<PathBuf> {
    let parent = database.parent()?;
    let file_name = database.file_name()?;
    let canonical = fs::canonicalize(parent).ok()?.join(file_name);
    (canonical != database).then_some(canonical)
}

fn is_relocated_reserve_bytes(bytes: &[u8]) -> bool {
    if bytes.len() != RESERVE_BYTES {
        return false;
    }
    let marker_start = RESERVE_BYTES - RESERVE_MARKER_LEN;
    let digest_start = marker_start + RESERVE_MARKER_PREFIX.len();
    let digest_end = RESERVE_BYTES - 1;
    bytes[..marker_start].iter().all(|&byte| byte == 0)
        && &bytes[marker_start..digest_start] == RESERVE_MARKER_PREFIX
        && bytes[digest_start..digest_end]
            .iter()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        && bytes[digest_end] == b'\n'
}

fn same_reserve_entry(path: &Path, file: &fs::File, opened: &fs::Metadata) -> bool {
    let Ok(current) = fs::symlink_metadata(path) else {
        return false;
    };
    if !regular_reserve(&current) {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let _ = file;
        opened.dev() == current.dev() && opened.ino() == current.ino()
    }
    #[cfg(windows)]
    {
        let _ = (opened, current);
        let Some(opened_handle) = file
            .try_clone()
            .ok()
            .and_then(|cloned| same_file::Handle::from_file(cloned).ok())
        else {
            return false;
        };
        let Some(current_handle) = same_file::Handle::from_path(path).ok() else {
            return false;
        };
        opened_handle == current_handle
    }
}

#[cfg(test)]
static FORCED_FULL: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

#[cfg(test)]
pub(super) fn force_volume_full_for_test(database: &Path, enabled: bool) {
    let mut volumes = FORCED_FULL.lock().unwrap_or_else(|e| e.into_inner());
    if enabled {
        if !volumes.iter().any(|path| path == database) {
            volumes.push(database.to_path_buf());
        }
    } else {
        volumes.retain(|path| path != database);
    }
}

fn forced_full(database: &Path) -> bool {
    #[cfg(test)]
    {
        FORCED_FULL
            .lock()
            .ok()
            .is_some_and(|volumes| volumes.iter().any(|path| path == database))
    }
    #[cfg(not(test))]
    {
        let _ = database;
        false
    }
}

fn enough_for_reserve(database: &Path) -> bool {
    if forced_full(database) {
        return false;
    }
    let Some(parent) = database.parent() else {
        return false;
    };
    matches!(
        fs2::available_space(parent),
        Ok(bytes) if bytes >= 2 * RESERVE_BYTES as u64
    )
}

/// `Some(true)` only when this volume is known to have no free bytes.
fn volume_exhausted(database: &Path) -> Option<bool> {
    if forced_full(database) {
        return Some(true);
    }
    let parent = database.parent()?;
    match fs2::available_space(parent) {
        Ok(0) => Some(true),
        Ok(_) => Some(false),
        Err(_) => None,
    }
}

fn stage_reserve(database: &Path, staging: &Path) -> bool {
    let mut bytes = vec![0; RESERVE_BYTES];
    let canonical = canonical_database_path(database);
    let marker = marker(canonical.as_deref().unwrap_or(database));
    bytes[RESERVE_BYTES - marker.len()..].copy_from_slice(marker.as_bytes());
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let Ok(mut file) = options.open(staging) else {
        return false;
    };
    let written = {
        use std::io::Write;
        file.write_all(&bytes).and_then(|()| file.sync_all())
    };
    drop(file);
    if written.is_err() {
        let _ = fs::remove_file(staging);
        return false;
    }
    true
}

pub(super) fn replenish(database: &Path) -> bool {
    let path = reserve_path(database);
    if verified_reserve(database, &path) {
        clean_staging(database);
        return true;
    }
    if !enough_for_reserve(database) {
        return false;
    }
    // A copied or moved profile directory carries a valid Futureox reserve
    // whose footer hashes the previous directory path (#6688). Refresh only an
    // unlocked, strictly verified relocated reserve; never touch foreign files,
    // damaged markers, symlinks, or a reserve held by a live writer.
    let relocated_lock = match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Ok(metadata) if regular_reserve(&metadata) => {
            let Ok(mut existing) = crate::storage::open_read_no_follow(&path) else {
                return false;
            };
            if existing.try_lock().is_err() {
                return false;
            }
            if !verified_relocated_reserve_handle(&path, Some(&mut existing)) {
                return false;
            }
            Some(existing)
        }
        _ => return false,
    };
    clean_staging(database);
    let staging = reserve_staging_path(database);
    if !matches!(
        fs::symlink_metadata(&staging),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound
    ) {
        return false;
    }
    // Atomic creation stages fully allocated bytes in a database-specific temp
    // before publishing at an absent target or replacing a verified unlocked
    // relocated reserve. Foreign targets are never replaced, and an interrupted
    // staging file is cleaned on reopen.
    if !stage_reserve(database, &staging) {
        return false;
    }
    let published = match relocated_lock {
        None => {
            let result = crate::storage::publish_new_file(&staging, &path);
            // A successful Windows move fallback consumes the staging file.
            let _ = fs::remove_file(&staging);
            result
        }
        Some(existing) => {
            let still_same = existing
                .metadata()
                .ok()
                .is_some_and(|opened| same_reserve_entry(&path, &existing, &opened));
            if !still_same {
                let _ = fs::remove_file(&staging);
                return false;
            }
            #[cfg(unix)]
            {
                let result = fs::rename(&staging, &path);
                drop(existing);
                if result.is_err() {
                    let _ = fs::remove_file(&staging);
                }
                result
            }
            #[cfg(not(unix))]
            {
                drop(existing);
                let result = fs::remove_file(&path)
                    .and_then(|()| crate::storage::publish_new_file(&staging, &path));
                let _ = fs::remove_file(&staging);
                result
            }
        }
    };
    if published.is_err() {
        return false;
    }
    if let Some(parent) = database.parent() {
        let _ = crate::storage::sync_directory(parent);
    }
    verified_reserve(database, &path)
}

fn regular_reserve(metadata: &fs::Metadata) -> bool {
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() != RESERVE_BYTES as u64
    {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() != 1 {
            return false;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}

fn verified_reserve(database: &Path, path: &Path) -> bool {
    verified_reserve_handle(database, path, None)
}

/// Windows byte-range locks make the locked range unreadable through other
/// handles (ERROR_LOCK_VIOLATION), while Unix flock stays advisory. A caller
/// that already holds the lock passes its handle so the marker is read through
/// the locking handle itself.
fn verified_reserve_handle(database: &Path, path: &Path, reuse: Option<&mut fs::File>) -> bool {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return false;
    };
    if !regular_reserve(&metadata) {
        return false;
    }
    let mut owned;
    let file: &mut fs::File = match reuse {
        Some(file) => file,
        None => {
            owned = match crate::storage::open_read_no_follow(path) {
                Ok(file) => file,
                Err(_) => return false,
            };
            &mut owned
        }
    };
    let Ok(opened) = file.metadata() else {
        return false;
    };
    if !regular_reserve(&opened) {
        return false;
    }
    let marker_bytes = marker(database);
    let mut footer = vec![0; marker_bytes.len()];
    if file.seek(SeekFrom::End(-(footer.len() as i64))).is_err()
        || file.read_exact(&mut footer).is_err()
    {
        return false;
    }
    let canonical = canonical_database_path(database);
    let marker_matches = footer == marker_bytes.as_bytes()
        || footer == legacy_marker(database).as_bytes()
        || canonical.as_ref().is_some_and(|canon| {
            footer == marker(canon).as_bytes() || footer == legacy_marker(canon).as_bytes()
        });
    marker_matches && same_reserve_entry(path, file, &opened)
}

/// Strictly verify a Futureox reopen reserve written for another directory path
/// (e.g. a copied or moved profile). Every leading byte must be zero and the
/// footer must carry the exact v1 prefix, 64 lowercase hex digits, and newline.
fn verified_relocated_reserve_handle(path: &Path, reuse: Option<&mut fs::File>) -> bool {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return false;
    };
    if !regular_reserve(&metadata) {
        return false;
    }
    let mut owned;
    let file: &mut fs::File = match reuse {
        Some(file) => file,
        None => {
            owned = match crate::storage::open_read_no_follow(path) {
                Ok(file) => file,
                Err(_) => return false,
            };
            &mut owned
        }
    };
    let Ok(opened) = file.metadata() else {
        return false;
    };
    if !regular_reserve(&opened) {
        return false;
    }
    let mut bytes = vec![0; RESERVE_BYTES];
    if file.seek(SeekFrom::Start(0)).is_err() || file.read_exact(&mut bytes).is_err() {
        return false;
    }
    is_relocated_reserve_bytes(&bytes) && same_reserve_entry(path, file, &opened)
}

fn verified_any_reserve_handle(
    database: &Path,
    path: &Path,
    mut reuse: Option<&mut fs::File>,
) -> bool {
    if verified_reserve_handle(database, path, reuse.as_deref_mut()) {
        return true;
    }
    verified_relocated_reserve_handle(path, reuse)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ReserveRelease {
    Released,
    Busy,
    Absent,
}

fn try_release(database: &Path) -> ReserveRelease {
    let path = reserve_path(database);
    if !verified_any_reserve_handle(database, &path, None) {
        return ReserveRelease::Absent;
    }
    let Ok(file) = crate::storage::open_read_no_follow(&path) else {
        return ReserveRelease::Absent;
    };
    // A live writer holds a shared lock for the whole time its commits can
    // still sit in the WAL. Unlinking that file would spend the only bytes
    // a crash replay can use.
    if file.try_lock().is_err() {
        return ReserveRelease::Busy;
    }
    // Windows refuses reads of a locked range from any other handle.
    #[cfg(windows)]
    let (file, verified) = {
        let mut file = file;
        let verified = verified_any_reserve_handle(database, &path, Some(&mut file));
        (file, verified)
    };
    #[cfg(not(windows))]
    let verified = verified_any_reserve_handle(database, &path, None);
    if !verified {
        return ReserveRelease::Absent;
    }
    drop(file);
    match fs::remove_file(&path) {
        Ok(()) => ReserveRelease::Released,
        Err(_) => ReserveRelease::Absent,
    }
}

/// None when the volume has space or cannot be measured. Otherwise records
/// whether a verified reservation was released, is still held by a live
/// writer, or is already gone.
pub(super) fn release_if_full(database: &Path) -> Option<ReserveRelease> {
    match volume_exhausted(database) {
        Some(true) => Some(try_release(database)),
        _ => None,
    }
}

/// Hold this database's reopen reserve until the store is dropped. Crash
/// recovery can unlink it only after this process no longer needs it.
pub(super) fn acquire(database: &Path) -> Option<fs::File> {
    hold_shared(database).or_else(|| {
        replenish(database);
        hold_shared(database)
    })
}

pub(super) fn still_held(database: &Path, held: &fs::File) -> bool {
    let path = reserve_path(database);
    let (Ok(opened), Ok(current)) = (held.metadata(), fs::symlink_metadata(&path)) else {
        return false;
    };
    if !regular_reserve(&opened) || !regular_reserve(&current) {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if opened.dev() != current.dev() || opened.ino() != current.ino() {
            return false;
        }
    }
    #[cfg(windows)]
    {
        let Some(opened_handle) = held
            .try_clone()
            .ok()
            .and_then(|cloned| same_file::Handle::from_file(cloned).ok())
        else {
            return false;
        };
        let Some(current_handle) = same_file::Handle::from_path(&path).ok() else {
            return false;
        };
        if opened_handle != current_handle {
            return false;
        }
    }
    true
}

fn hold_shared(database: &Path) -> Option<fs::File> {
    let path = reserve_path(database);
    if !verified_reserve(database, &path) {
        return None;
    }
    let file = crate::storage::open_read_no_follow(&path).ok()?;
    if file.try_lock_shared().is_err() || !verified_reserve(database, &path) {
        return None;
    }
    Some(file)
}

const WAL_HEADER_LEN: usize = 32;
const WAL_FRAME_HEADER_BYTES: usize = 24;
const WAL_VERSION: u32 = 3_007_000;
const WAL_MAGIC_LE: u32 = 0x377f_0682;
const WAL_MAGIC_BE: u32 = 0x377f_0683;
const SHM_HEADER_BYTES: usize = 136;
const SHM_PAGE_BYTES: usize = 32_768;

#[derive(Clone, Copy)]
struct WalHeader {
    big_end_cksum: bool,
    page_size: u32,
    salt: (u32, u32),
    header_cksum: (u32, u32),
}

#[derive(Clone, Copy)]
struct ShmHeader {
    big_end_cksum: bool,
    page_size: u32,
    mx_frame: u32,
    n_page: u32,
    frame_cksum: (u32, u32),
    salt: (u32, u32),
    backfill: u32,
}

fn parse_wal_header(header: &[u8; WAL_HEADER_LEN]) -> Option<WalHeader> {
    let magic = u32::from_be_bytes(header[0..4].try_into().ok()?);
    let big_end_cksum = match magic {
        WAL_MAGIC_LE => false,
        WAL_MAGIC_BE => true,
        _ => return None,
    };
    if u32::from_be_bytes(header[4..8].try_into().ok()?) != WAL_VERSION {
        return None;
    }
    let page_size = u32::from_be_bytes(header[8..12].try_into().ok()?);
    if !(512..=65536).contains(&page_size) || !page_size.is_power_of_two() {
        return None;
    }
    let salt = (
        u32::from_be_bytes(header[16..20].try_into().ok()?),
        u32::from_be_bytes(header[20..24].try_into().ok()?),
    );
    let stored = (
        u32::from_be_bytes(header[24..28].try_into().ok()?),
        u32::from_be_bytes(header[28..32].try_into().ok()?),
    );
    let computed = wal_checksum(&header[..24], big_end_cksum, 0, 0)?;
    if computed != stored {
        return None;
    }
    Some(WalHeader {
        big_end_cksum,
        page_size,
        salt,
        header_cksum: computed,
    })
}

fn read_shm_header(path: &Path) -> Option<ShmHeader> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() < SHM_PAGE_BYTES as u64
    {
        return None;
    }
    let mut file = crate::storage::open_read_no_follow(path).ok()?;
    let mut header = [0u8; SHM_HEADER_BYTES];
    file.read_exact(&mut header).ok()?;
    if header[..48] != header[48..96] || header[12] != 1 {
        return None;
    }
    let (sum_a, sum_b) = wal_index_checksum(&header[..40])?;
    let stored_a = u32::from_ne_bytes(header[40..44].try_into().ok()?);
    let stored_b = u32::from_ne_bytes(header[44..48].try_into().ok()?);
    if sum_a != stored_a || sum_b != stored_b {
        return None;
    }
    let version = u32::from_ne_bytes(header[0..4].try_into().ok()?);
    if version != WAL_INDEX_VERSION {
        return None;
    }
    let page_size = u32::from(u16::from_ne_bytes(header[14..16].try_into().ok()?));
    let page_size = if page_size == 1 { 65536 } else { page_size };
    Some(ShmHeader {
        big_end_cksum: header[13] != 0,
        page_size,
        mx_frame: u32::from_ne_bytes(header[16..20].try_into().ok()?),
        n_page: u32::from_ne_bytes(header[20..24].try_into().ok()?),
        frame_cksum: (
            u32::from_ne_bytes(header[24..28].try_into().ok()?),
            u32::from_ne_bytes(header[28..32].try_into().ok()?),
        ),
        salt: (
            u32::from_ne_bytes(header[32..36].try_into().ok()?),
            u32::from_ne_bytes(header[36..40].try_into().ok()?),
        ),
        backfill: u32::from_ne_bytes(header[96..100].try_into().ok()?),
    })
}

fn wal_checksum(bytes: &[u8], big_end: bool, mut sum_a: u32, mut sum_b: u32) -> Option<(u32, u32)> {
    if bytes.len() % 8 != 0 {
        return None;
    }
    for chunk in bytes.chunks_exact(8) {
        let (word_a, word_b) = if big_end {
            (
                u32::from_be_bytes(chunk[0..4].try_into().ok()?),
                u32::from_be_bytes(chunk[4..8].try_into().ok()?),
            )
        } else {
            (
                u32::from_le_bytes(chunk[0..4].try_into().ok()?),
                u32::from_le_bytes(chunk[4..8].try_into().ok()?),
            )
        };
        sum_a = sum_a.wrapping_add(word_a).wrapping_add(sum_b);
        sum_b = sum_b.wrapping_add(word_b).wrapping_add(sum_a);
    }
    Some((sum_a, sum_b))
}

fn read_wal_header(file: &mut fs::File) -> Option<WalHeader> {
    let mut header = [0u8; WAL_HEADER_LEN];
    file.read_exact(&mut header).ok()?;
    parse_wal_header(&header)
}

/// The WAL index and WAL agree on generation and page size, and the index
/// header is intact. Used to decide whether SQLite needs a writable open to
/// rebuild a missing, truncated, zero-byte, or corrupt `-shm`.
pub(super) fn wal_index_usable(database: &Path) -> bool {
    let Some(shm) = read_shm_header(&sibling(database, "-shm")) else {
        return false;
    };
    let wal = sibling(database, "-wal");
    let Ok(metadata) = fs::symlink_metadata(&wal) else {
        return false;
    };
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() < WAL_HEADER_LEN as u64
    {
        return false;
    }
    let Ok(mut file) = crate::storage::open_read_no_follow(&wal) else {
        return false;
    };
    let Some(header) = read_wal_header(&mut file) else {
        return false;
    };
    header.big_end_cksum == shm.big_end_cksum
        && header.page_size == shm.page_size
        && header.salt == shm.salt
}

fn wal_tail_matches_shm(wal: &Path, shm: &ShmHeader) -> bool {
    let Ok(metadata) = fs::symlink_metadata(wal) else {
        return false;
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return false;
    }
    let Ok(mut file) = crate::storage::open_read_no_follow(wal) else {
        return false;
    };
    let Some(header) = read_wal_header(&mut file) else {
        return false;
    };
    if header.big_end_cksum != shm.big_end_cksum
        || header.page_size != shm.page_size
        || header.salt != shm.salt
    {
        return false;
    }
    let Some(frame_size) = shm.page_size.checked_add(WAL_FRAME_HEADER_BYTES as u32) else {
        return false;
    };
    let Some(expected_len) = u64::from(shm.mx_frame)
        .checked_mul(u64::from(frame_size))
        .and_then(|bytes| bytes.checked_add(WAL_HEADER_BYTES))
    else {
        return false;
    };
    if metadata.len() != expected_len || shm.mx_frame == 0 {
        return false;
    }
    let mut frame = vec![0u8; frame_size as usize];
    let mut checksum = header.header_cksum;
    let mut last_db_size = 0u32;
    for frame_index in 1..=shm.mx_frame {
        if file.read_exact(&mut frame).is_err() {
            return false;
        }
        let frame_salt = (
            u32::from_be_bytes(frame[8..12].try_into().ok().unwrap()),
            u32::from_be_bytes(frame[12..16].try_into().ok().unwrap()),
        );
        if frame_salt != header.salt {
            return false;
        }
        let stored = (
            u32::from_be_bytes(frame[16..20].try_into().ok().unwrap()),
            u32::from_be_bytes(frame[20..24].try_into().ok().unwrap()),
        );
        let Some(next) = wal_checksum(&frame[..8], header.big_end_cksum, checksum.0, checksum.1)
            .and_then(|next| {
                wal_checksum(
                    &frame[WAL_FRAME_HEADER_BYTES..],
                    header.big_end_cksum,
                    next.0,
                    next.1,
                )
            })
        else {
            return false;
        };
        if next != stored {
            return false;
        }
        checksum = next;
        if frame_index == shm.mx_frame {
            last_db_size = u32::from_be_bytes(frame[4..8].try_into().ok().unwrap());
        }
    }
    checksum == shm.frame_cksum && last_db_size != 0 && last_db_size == shm.n_page
}

/// True when every committed WAL frame is already in the main database, so a
/// read of that file cannot hide a newer commit. A missing or header-only WAL
/// has no frames. A larger WAL is safe only when both index headers agree,
/// `nBackfill` covers `mxFrame`, and the WAL generation, page size, exact
/// frame tail, and final frame checksum match that index.
pub(super) fn wal_checkpointed(database: &Path) -> bool {
    let wal = sibling(database, "-wal");
    match fs::symlink_metadata(&wal) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => false,
        Ok(metadata) if metadata.len() <= WAL_HEADER_BYTES => true,
        Ok(_) => {
            let Some(shm) = read_shm_header(&sibling(database, "-shm")) else {
                return false;
            };
            shm.backfill >= shm.mx_frame && wal_tail_matches_shm(&wal, &shm)
        }
        Err(_) => false,
    }
}

fn wal_index_checksum(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() != 40 {
        return None;
    }
    let mut sum_a = 0u32;
    let mut sum_b = 0u32;
    let mut offset = 0;
    while offset + 8 <= bytes.len() {
        let word_a = u32::from_ne_bytes(bytes[offset..offset + 4].try_into().ok()?);
        let word_b = u32::from_ne_bytes(bytes[offset + 4..offset + 8].try_into().ok()?);
        sum_a = sum_a.wrapping_add(word_a).wrapping_add(sum_b);
        sum_b = sum_b.wrapping_add(word_b).wrapping_add(sum_a);
        offset += 8;
    }
    Some((sum_a, sum_b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_workspace_reopen_releases_only_its_own_complete_reserve() {
        let directory =
            std::env::temp_dir().join(format!("futureox-reserve-{}", crate::unique_id()));
        fs::create_dir(&directory).unwrap();
        let database = directory.join("workspace.sqlite3");
        let reserve = reserve_path(&database);
        // A regular file with the correct size still needs this database's marker.
        fs::write(&reserve, vec![7; RESERVE_BYTES]).unwrap();
        replenish(&database);
        assert_eq!(try_release(&database), ReserveRelease::Absent);
        assert_eq!(fs::read(&reserve).unwrap(), vec![7; RESERVE_BYTES]);
        fs::remove_file(&reserve).unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let original = directory.join("original");
            fs::write(&original, vec![8; RESERVE_BYTES]).unwrap();
            symlink(&original, &reserve).unwrap();
            replenish(&database);
            assert_eq!(try_release(&database), ReserveRelease::Absent);
            assert_eq!(fs::read(&original).unwrap(), vec![8; RESERVE_BYTES]);
            assert!(
                fs::symlink_metadata(&reserve)
                    .unwrap()
                    .file_type()
                    .is_symlink()
            );
            fs::remove_file(&reserve).unwrap();
        }

        replenish(&database);
        assert_eq!(fs::metadata(&reserve).unwrap().len(), RESERVE_BYTES as u64);
        let held = hold_shared(&database).expect("verified reservation can be held");
        assert_eq!(try_release(&database), ReserveRelease::Busy);
        assert!(reserve.exists());
        drop(held);
        assert_eq!(try_release(&database), ReserveRelease::Released);
        assert!(!reserve.exists());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn legacy_x86_shani_reserve_marker_is_verified_without_rewrite() {
        let directory =
            std::env::temp_dir().join(format!("futureox-reserve-legacy-{}", crate::unique_id()));
        fs::create_dir(&directory).unwrap();
        let database = directory.join("workspace.sqlite3");
        let reserve = reserve_path(&database);
        let legacy = format!(
            "Futureox SQLite workspace reopen reserve v1\n{}\n",
            crate::legacy_hash(database.as_os_str().as_encoded_bytes())
        );
        let mut bytes = vec![0; RESERVE_BYTES];
        bytes[RESERVE_BYTES - legacy.len()..].copy_from_slice(legacy.as_bytes());
        fs::write(&reserve, &bytes).unwrap();
        assert!(verified_reserve(&database, &reserve));
        assert!(replenish(&database), "a verified legacy reserve is reused");
        assert_eq!(fs::read(&reserve).unwrap(), bytes);
        let held = hold_shared(&database).expect("legacy reservation can be held");
        assert_eq!(try_release(&database), ReserveRelease::Busy);
        drop(held);
        assert_eq!(try_release(&database), ReserveRelease::Released);

        let mut damaged = bytes;
        damaged[RESERVE_BYTES - legacy.len() + 1] ^= 1;
        fs::write(&reserve, &damaged).unwrap();
        assert!(!verified_reserve(&database, &reserve));
        assert!(!replenish(&database));
        assert_eq!(fs::read(&reserve).unwrap(), damaged);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn reserve_publishes_without_hard_links_and_never_replaces_a_target() {
        let directory =
            std::env::temp_dir().join(format!("futureox-reserve-link-{}", crate::unique_id()));
        fs::create_dir(&directory).unwrap();
        let database = directory.join("workspace.sqlite3");
        let reserve = reserve_path(&database);
        crate::storage::force_hard_link_failure_for_test(&reserve, true);
        // An occupied destination is never replaced, with or without links.
        fs::write(&reserve, b"occupied").unwrap();
        assert!(!replenish(&database));
        assert_eq!(fs::read(&reserve).unwrap(), b"occupied");
        fs::remove_file(&reserve).unwrap();

        let published = replenish(&database);
        // Linux hard links are the only publish path, so an unavailable link
        // fails closed; Windows publishes through the move fallback.
        #[cfg(windows)]
        {
            assert!(published);
            assert!(verified_reserve(&database, &reserve));
            assert!(!reserve_staging_path(&database).exists());
            let held = hold_shared(&database).expect("verified reservation can be held");
            assert_eq!(try_release(&database), ReserveRelease::Busy);
            drop(held);
            assert_eq!(try_release(&database), ReserveRelease::Released);
        }
        #[cfg(not(windows))]
        {
            assert!(!published);
            assert!(!reserve.exists());
            assert!(!reserve_staging_path(&database).exists());
        }
        crate::storage::force_hard_link_failure_for_test(&reserve, false);
        fs::remove_dir_all(directory).unwrap();
    }

    fn synthetic_wal(
        page_size: u32,
        salt: (u32, u32),
        frames: &[(u32, u32)],
    ) -> (Vec<u8>, (u32, u32)) {
        let mut header = [0u8; WAL_HEADER_LEN];
        header[0..4].copy_from_slice(&WAL_MAGIC_LE.to_be_bytes());
        header[4..8].copy_from_slice(&WAL_VERSION.to_be_bytes());
        header[8..12].copy_from_slice(&page_size.to_be_bytes());
        header[16..20].copy_from_slice(&salt.0.to_be_bytes());
        header[20..24].copy_from_slice(&salt.1.to_be_bytes());
        let mut checksum = wal_checksum(&header[..24], false, 0, 0).unwrap();
        header[24..28].copy_from_slice(&checksum.0.to_be_bytes());
        header[28..32].copy_from_slice(&checksum.1.to_be_bytes());
        let mut wal = header.to_vec();
        for (index, (page_number, db_size)) in frames.iter().enumerate() {
            let mut frame = vec![0u8; WAL_FRAME_HEADER_BYTES + page_size as usize];
            frame[0..4].copy_from_slice(&page_number.to_be_bytes());
            frame[4..8].copy_from_slice(&db_size.to_be_bytes());
            frame[8..12].copy_from_slice(&salt.0.to_be_bytes());
            frame[12..16].copy_from_slice(&salt.1.to_be_bytes());
            for (offset, byte) in frame[WAL_FRAME_HEADER_BYTES..].iter_mut().enumerate() {
                *byte = ((offset + index * 31) % 251) as u8;
            }
            checksum = wal_checksum(&frame[..8], false, checksum.0, checksum.1).unwrap();
            checksum = wal_checksum(
                &frame[WAL_FRAME_HEADER_BYTES..],
                false,
                checksum.0,
                checksum.1,
            )
            .unwrap();
            frame[16..20].copy_from_slice(&checksum.0.to_be_bytes());
            frame[20..24].copy_from_slice(&checksum.1.to_be_bytes());
            wal.extend_from_slice(&frame);
        }
        (wal, checksum)
    }

    fn index_header(
        page_size: u32,
        salt: (u32, u32),
        mx_frame: u32,
        n_page: u32,
        frame_cksum: (u32, u32),
        backfill: u32,
    ) -> Vec<u8> {
        let mut header = vec![0u8; SHM_PAGE_BYTES];
        header[..4].copy_from_slice(&WAL_INDEX_VERSION.to_ne_bytes());
        header[12] = 1;
        header[14..16].copy_from_slice(&(page_size as u16).to_ne_bytes());
        header[16..20].copy_from_slice(&mx_frame.to_ne_bytes());
        header[20..24].copy_from_slice(&n_page.to_ne_bytes());
        header[24..28].copy_from_slice(&frame_cksum.0.to_ne_bytes());
        header[28..32].copy_from_slice(&frame_cksum.1.to_ne_bytes());
        header[32..36].copy_from_slice(&salt.0.to_ne_bytes());
        header[36..40].copy_from_slice(&salt.1.to_ne_bytes());
        let (sum_a, sum_b) = wal_index_checksum(&header[..40]).unwrap();
        header[40..44].copy_from_slice(&sum_a.to_ne_bytes());
        header[44..48].copy_from_slice(&sum_b.to_ne_bytes());
        header.copy_within(0..48, 48);
        header[96..100].copy_from_slice(&backfill.to_ne_bytes());
        header
    }

    #[test]
    fn wal_frames_are_checkpointed_only_when_the_index_matches_wal_tail() {
        let directory =
            std::env::temp_dir().join(format!("futureox-wal-index-{}", crate::unique_id()));
        fs::create_dir(&directory).unwrap();
        let database = directory.join("workspace.sqlite3");
        fs::write(&database, b"sqlite").unwrap();
        assert!(wal_checkpointed(&database));
        let wal = sibling(&database, "-wal");
        let shm = sibling(&database, "-shm");
        let page_size = 512;
        let salt = (0x1122_3344, 0x5566_7788);
        let frames = [(1, 0), (2, 2), (2, 2)];
        let (wal_bytes, frame_cksum) = synthetic_wal(page_size, salt, &frames);
        fs::write(&wal, &wal_bytes).unwrap();
        assert!(
            !wal_checkpointed(&database),
            "missing -shm must fail closed"
        );
        fs::write(&shm, index_header(page_size, salt, 3, 2, frame_cksum, 3)).unwrap();
        assert!(wal_checkpointed(&database));
        assert!(wal_index_usable(&database));
        // Backfill must cover mxFrame.
        fs::write(&shm, index_header(page_size, salt, 3, 2, frame_cksum, 2)).unwrap();
        assert!(!wal_checkpointed(&database));
        // WAL generation salt must match the index.
        let wrong_salt = (salt.0 ^ 1, salt.1);
        fs::write(
            &shm,
            index_header(page_size, wrong_salt, 3, 2, frame_cksum, 3),
        )
        .unwrap();
        assert!(!wal_checkpointed(&database));
        assert!(!wal_index_usable(&database));
        // The tail frame checksum must match the index.
        fs::write(
            &shm,
            index_header(page_size, salt, 3, 2, (frame_cksum.0 ^ 1, frame_cksum.1), 3),
        )
        .unwrap();
        assert!(!wal_checkpointed(&database));
        // A WAL with more frames than mxFrame is not checkpointed at mxFrame.
        let (longer, _) = synthetic_wal(page_size, salt, &frames);
        let extra_start = WAL_HEADER_LEN + 2 * (WAL_FRAME_HEADER_BYTES + page_size as usize);
        let extra_frame = longer[extra_start..].to_vec();
        let mut extended = longer;
        extended.extend_from_slice(&extra_frame);
        let (short_wal, short_cksum) = synthetic_wal(page_size, salt, &frames[..2]);
        fs::write(&wal, &extended).unwrap();
        fs::write(&shm, index_header(page_size, salt, 2, 2, short_cksum, 2)).unwrap();
        assert!(!wal_checkpointed(&database));
        // Truncating the tail frame must also fail closed.
        fs::write(&wal, &short_wal[..short_wal.len() - 1]).unwrap();
        assert!(!wal_checkpointed(&database));
        fs::write(&shm, index_header(page_size, salt, 3, 2, frame_cksum, 3)).unwrap();
        let mut torn = index_header(page_size, salt, 3, 2, frame_cksum, 3);
        torn[50] ^= 1;
        fs::write(&shm, torn).unwrap();
        assert!(!wal_checkpointed(&database));
        // A header-only WAL contains no committed frames.
        fs::write(&wal, vec![1; WAL_HEADER_LEN]).unwrap();
        assert!(wal_checkpointed(&database));
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn zero_or_truncated_shm_is_not_a_usable_wal_index() {
        let directory =
            std::env::temp_dir().join(format!("futureox-wal-shm-{}", crate::unique_id()));
        fs::create_dir(&directory).unwrap();
        let database = directory.join("workspace.sqlite3");
        fs::write(&database, b"sqlite").unwrap();
        let page_size = 512;
        let salt = (7, 9);
        let (wal_bytes, _) = synthetic_wal(page_size, salt, &[(1, 1)]);
        fs::write(sibling(&database, "-wal"), wal_bytes).unwrap();
        let shm = sibling(&database, "-shm");
        let valid = index_header(page_size, salt, 1, 1, (0, 0), 1);
        for bytes in [
            Vec::new(),
            vec![0; 64],
            vec![0; 135],
            vec![0; 136],
            valid[..SHM_HEADER_BYTES].to_vec(),
            valid[..SHM_PAGE_BYTES - 1].to_vec(),
        ] {
            fs::write(&shm, bytes).unwrap();
            assert!(!wal_index_usable(&database));
        }
        fs::write(&shm, &valid).unwrap();
        assert!(wal_index_usable(&database));
        let directory = sibling(&database, "-shm");
        fs::remove_file(&directory).unwrap();
        assert!(!wal_index_usable(&database));
        fs::remove_dir_all(directory.parent().unwrap()).unwrap();
    }

    #[test]
    fn copied_profile_relocated_reserve_is_refreshed_and_foreign_or_locked_files_stay_protected() {
        let root = std::env::temp_dir().join(format!("futureox-reserve-copy-{}", crate::unique_id()));
        let src_dir = root.join("orig");
        let dst_dir = root.join("copy");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();
        let src_db = src_dir.join("workspace-v1.sqlite3");
        let dst_db = dst_dir.join("workspace-v1.sqlite3");
        fs::write(&src_db, b"sqlite").unwrap();
        fs::write(&dst_db, b"sqlite").unwrap();

        assert!(replenish(&src_db));
        let src_reserve = reserve_path(&src_db);
        let dst_reserve = reserve_path(&dst_db);
        let original_bytes = fs::read(&src_reserve).unwrap();
        fs::write(&dst_reserve, &original_bytes).unwrap();

        // A live writer holding a shared lock on the relocated reserve blocks
        // both refresh and release (fail closed).
        let locked = crate::storage::open_read_no_follow(&dst_reserve).unwrap();
        locked.try_lock_shared().unwrap();
        assert!(!replenish(&dst_db));
        assert_eq!(try_release(&dst_db), ReserveRelease::Busy);
        assert_eq!(fs::read(&dst_reserve).unwrap(), original_bytes);
        drop(locked);

        // Once unlocked, an intact relocated Futureox reserve refreshes to the
        // copied database path and acquires cleanly.
        let held = acquire(&dst_db).expect("relocated reserve should refresh and acquire");
        assert!(verified_reserve(&dst_db, &dst_reserve));
        assert_ne!(fs::read(&dst_reserve).unwrap(), original_bytes);
        assert_eq!(
            fs::read(&src_reserve).unwrap(),
            original_bytes,
            "source profile reserve must remain untouched"
        );
        drop(held);

        // An unlocked relocated reserve on a full volume can still be released.
        fs::write(&dst_reserve, &original_bytes).unwrap();
        assert_eq!(try_release(&dst_db), ReserveRelease::Released);
        assert!(!dst_reserve.exists());

        // Strict negative controls: non-zero padding, corrupted prefix, invalid
        // hex digest, or corrupted newline are never replaced or released.
        let mut nonzero_pad = original_bytes.clone();
        nonzero_pad[0] = 1;
        let mut bad_prefix = original_bytes.clone();
        bad_prefix[RESERVE_BYTES - RESERVE_MARKER_LEN] = b'X';
        let mut bad_hex = original_bytes.clone();
        bad_hex[RESERVE_BYTES - 2] = b'Z';
        let mut bad_newline = original_bytes.clone();
        bad_newline[RESERVE_BYTES - 1] ^= 1;
        for (label, bytes) in [
            ("nonzero_pad", nonzero_pad),
            ("bad_prefix", bad_prefix),
            ("bad_hex", bad_hex),
            ("bad_newline", bad_newline),
        ] {
            fs::write(&dst_reserve, &bytes).unwrap();
            assert!(!replenish(&dst_db), "{label} must not be replaced");
            assert_eq!(try_release(&dst_db), ReserveRelease::Absent, "{label}");
            assert_eq!(fs::read(&dst_reserve).unwrap(), bytes, "{label} bytes intact");
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let alias_dir = root.join("alias");
            symlink(&src_dir, &alias_dir).unwrap();
            let alias_db = alias_dir.join("workspace-v1.sqlite3");
            assert!(verified_reserve(&alias_db, &reserve_path(&alias_db)));
            let held_alias = acquire(&alias_db).expect("canonical symlink alias shares reserve");
            assert_eq!(fs::read(&src_reserve).unwrap(), original_bytes);
            drop(held_alias);
        }

        fs::remove_dir_all(root).unwrap();
    }
}
