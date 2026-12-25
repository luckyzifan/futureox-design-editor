use crate::digest_hex;
use crate::{BackendError, MAX_PATH_BYTES, Result, document_byte_limit, hash, validate_hash};
use serde::Serialize;
use serde_json::{Value, value::RawValue};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

fn skip_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Serialize)]
pub struct OpenedDocument {
    pub document: Value,
    pub hash: String,
    pub path: PathBuf,
    /// Host file mode or an immutable/locked flag. Not a field of the document.
    #[serde(default, skip_serializing_if = "skip_false")]
    pub readonly: bool,
    /// Write was denied while the mode bit still looks writable.
    #[serde(default, skip_serializing_if = "skip_false")]
    pub immutable: bool,
    /// Another process holds this file's advisory lock.
    #[serde(default, rename = "externalLock", skip_serializing_if = "skip_false")]
    pub external_lock: bool,
}

#[derive(Debug, Serialize)]
pub struct OpenedRawDocument {
    pub document: Box<RawValue>,
    pub hash: String,
    pub path: PathBuf,
    #[serde(default, skip_serializing_if = "skip_false")]
    pub readonly: bool,
    #[serde(default, skip_serializing_if = "skip_false")]
    pub immutable: bool,
    #[serde(default, rename = "externalLock", skip_serializing_if = "skip_false")]
    pub external_lock: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct TargetState {
    pub hash: Option<String>,
    pub path: PathBuf,
}

#[derive(Debug, Serialize)]
pub struct SavedDocument {
    pub hash: String,
    pub path: PathBuf,
    /// Replacement has committed. A durability warning is not a failed save.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

pub fn open(path: &Path) -> Result<OpenedDocument> {
    let path = document_path(path)?;
    let bytes = read_bounded(&path, document_byte_limit())?;
    let document: Value = if bytes.starts_with(&futureox_design_kernel::binfmt::MAGIC) {
        futureox_design_kernel::binfmt::decode_value(&bytes)
            .map_err(|e| BackendError::new("INVALID_DOCUMENT", e.to_string()))?
    } else {
        serde_json::from_slice(&bytes)
            .map_err(|e| BackendError::new("INVALID_DOCUMENT", e.to_string()))?
    };
    crate::exact_json_value_len(
        &document,
        document_byte_limit(),
        futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
    )?;
    crate::validate_document(&document)?;
    Ok(OpenedDocument {
        document,
        hash: hash(&bytes),
        path,
        readonly: false,
        immutable: false,
        external_lock: false,
    })
}

/// Zero-`Value` `.fd` open path: decodes portable binary directly to validated
/// canonical JSON bytes via `binfmt::decode_to_validated_json_bytes` (or
/// validates plain JSON with `sonic-rs` without constructing a `serde_json::Value` DOM).
pub fn open_raw(path: &Path) -> Result<OpenedRawDocument> {
    let path = document_path(path)?;
    let limit = document_byte_limit();
    let bytes = read_bounded(&path, limit)?;
    let raw_json = if bytes.starts_with(&futureox_design_kernel::binfmt::MAGIC) {
        let json_bytes = futureox_design_kernel::binfmt::decode_to_validated_json_bytes(
            &bytes,
            limit,
            false,
            crate::validate_parsed_document,
            |e| BackendError::new("INVALID_DOCUMENT", e.to_string()),
            || {
                BackendError::new(
                    futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
                    "Document exceeds byte limit",
                )
            },
        )?;
        String::from_utf8(json_bytes)
            .map_err(|e| BackendError::new("INVALID_DOCUMENT", e.to_string()))?
    } else {
        let text = std::str::from_utf8(&bytes)
            .map_err(|e| BackendError::new("INVALID_DOCUMENT", e.to_string()))?;
        crate::validate_document_str(text)?;
        text.to_owned()
    };
    let document = RawValue::from_string(raw_json)
        .map_err(|e| BackendError::new("INVALID_DOCUMENT", e.to_string()))?;
    Ok(OpenedRawDocument {
        document,
        hash: hash(&bytes),
        path,
        readonly: false,
        immutable: false,
        external_lock: false,
        warning: None,
    })
}

pub fn stat(path: &Path) -> Result<TargetState> {
    let path = document_path(path)?;
    Ok(TargetState {
        hash: file_hash(&path, document_byte_limit())?,
        path,
    })
}

pub fn save(path: &Path, document: &Value, expected_hash: Option<&str>) -> Result<SavedDocument> {
    save_guarded(path, document, expected_hash, || Ok(()))
}

pub(crate) fn save_guarded(
    path: &Path,
    document: &Value,
    expected_hash: Option<&str>,
    authorize: impl Fn() -> Result<()>,
) -> Result<SavedDocument> {
    validate_hash(expected_hash)?;
    authorize()?;
    let path = document_path(path)?;
    crate::exact_json_value_len(
        document,
        document_byte_limit(),
        futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
    )?;
    crate::validate_document(document)?;
    let bytes = futureox_design_kernel::binfmt::encode_value(document)
        .map_err(|error| BackendError::new("INVALID_DOCUMENT", error.to_string()))?;
    if bytes.len() > document_byte_limit() {
        return Err(BackendError::new(
            futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
            "Encoded document exceeds byte limit",
        ));
    }
    let warning = atomic_write_guarded(
        &path,
        &bytes,
        expected_hash,
        document_byte_limit(),
        || Ok(()),
        sync_directory,
        authorize,
        |file, payload| file.write_all(payload),
    )?;
    Ok(SavedDocument {
        hash: hash(&bytes),
        path,
        warning,
    })
}

/// Save raw authored JSON directly from an IPC frame without materializing an
/// intermediate `serde_json::Value` `BTreeMap` tree.
pub(crate) fn save_raw_guarded(
    path: &Path,
    raw_document: &serde_json::value::RawValue,
    expected_hash: Option<&str>,
    authorize: impl Fn() -> Result<()>,
) -> Result<SavedDocument> {
    validate_hash(expected_hash)?;
    authorize()?;
    let path = document_path(path)?;
    let raw = raw_document.get();
    let limit = document_byte_limit();
    let bytes = futureox_design_kernel::binfmt::encode_json_str_validated(
        raw,
        limit,
        crate::validate_parsed_document,
        |error| BackendError::new("INVALID_DOCUMENT", error),
        || {
            BackendError::new(
                futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
                "JSON byte limit exceeded",
            )
        },
    )?;
    let warning = atomic_write_guarded(
        &path,
        &bytes,
        expected_hash,
        limit,
        || Ok(()),
        sync_directory,
        authorize,
        |file, payload| file.write_all(payload),
    )?;
    Ok(SavedDocument {
        hash: hash(&bytes),
        path,
        warning,
    })
}

pub(crate) fn document_path(path: &Path) -> Result<PathBuf> {
    if path
        .extension()
        .and_then(|s| s.to_str())
        .is_none_or(|s| !s.eq_ignore_ascii_case("fd"))
    {
        return Err(BackendError::new("INVALID_PATH", "Choose a .fd file"));
    }
    normalized_path(path)
}

pub(crate) fn normalized_path(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute() || path.as_os_str().len() > MAX_PATH_BYTES {
        return Err(BackendError::new(
            "INVALID_PATH",
            "An absolute, bounded path from a native dialog is required",
        ));
    }
    let name = path
        .file_name()
        .ok_or_else(|| BackendError::new("INVALID_PATH", "A file name is required"))?;
    let parent = path
        .parent()
        .ok_or_else(|| BackendError::new("INVALID_PATH", "A parent directory is required"))?
        .canonicalize()
        .map_err(|e| BackendError::io("Cannot resolve parent directory", e))?;
    if !parent.is_dir() {
        return Err(BackendError::new(
            "INVALID_PATH",
            "Parent must be a directory",
        ));
    }
    let path = parent.join(name);
    #[cfg(windows)]
    let path = normalize_long_path(&path);
    checked_metadata(&path)?;
    Ok(path)
}

pub(crate) fn checked_metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            Err(BackendError::new(
                "INVALID_PATH",
                "Symbolic links and non-regular files are not supported",
            ))
        }
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(BackendError::io("Cannot inspect file", error)),
    }
}

pub(crate) fn read_bounded(path: &Path, limit: usize) -> Result<Vec<u8>> {
    let metadata = checked_metadata(path)?
        .ok_or_else(|| BackendError::new("NOT_FOUND", "File does not exist"))?;
    if metadata.len() > limit as u64 {
        return Err(BackendError::new(
            futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
            "File exceeds the supported byte limit",
        ));
    }
    let file = open_read_no_follow(path).map_err(|e| BackendError::io("Cannot open file", e))?;
    let opened = file
        .metadata()
        .map_err(|e| BackendError::io("Cannot inspect opened file", e))?;
    if !opened.is_file() || opened.file_type().is_symlink() {
        return Err(BackendError::new(
            "INVALID_PATH",
            "Only regular files are supported",
        ));
    }
    let capacity = usize::try_from(opened.len().min(limit as u64)).unwrap_or(0);
    let mut bytes = Vec::with_capacity(capacity);
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| BackendError::io("Cannot read file", e))?;
    if bytes.len() > limit {
        return Err(BackendError::new(
            futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
            "File grew beyond the supported byte limit",
        ));
    }
    // Detect a concurrent symlink substitution before exposing loaded data.
    checked_metadata(path)?;
    Ok(bytes)
}

pub(crate) fn apply_no_follow(options: &mut OpenOptions) {
    // Native desktop ABI flags. No unsafe code or extra libc dependency is
    // needed. NONBLOCK prevents a raced regular-file→FIFO swap from hanging.
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NOFOLLOW: i32 = 0o400000;
        const O_NONBLOCK: i32 = 0o4000;
        options.custom_flags(O_NOFOLLOW | O_NONBLOCK);
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NOFOLLOW: i32 = 0x100;
        const O_NONBLOCK: i32 = 0x4;
        options.custom_flags(O_NOFOLLOW | O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
}

pub(crate) fn open_read_no_follow(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    apply_no_follow(&mut options);
    options.open(path)
}

pub(crate) fn open_read_write_no_follow(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    apply_no_follow(&mut options);
    options.open(path)
}

pub(crate) fn file_hash(path: &Path, limit: usize) -> Result<Option<String>> {
    if checked_metadata(path)?.is_none() {
        return Ok(None);
    }
    let file = open_read_no_follow(path).map_err(|e| BackendError::io("Cannot hash file", e))?;
    let metadata = file
        .metadata()
        .map_err(|e| BackendError::io("Cannot inspect file", e))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(BackendError::new(
            "INVALID_PATH",
            "Only regular files are supported",
        ));
    }
    if metadata.len() > limit as u64 {
        return Err(BackendError::new(
            futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
            "File exceeds the available document working-memory allowance",
        ));
    }
    let mut reader = file.take(limit as u64 + 1);
    let mut digest = futureox_design_kernel::native_accel::Sha256Stream::new();
    let mut length = 0usize;
    let mut chunk = [0u8; 64 * 1024];
    loop {
        let count = reader
            .read(&mut chunk)
            .map_err(|e| BackendError::io("Cannot hash file", e))?;
        if count == 0 {
            break;
        }
        length = length.saturating_add(count);
        if length > limit {
            return Err(BackendError::new(
                futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
                "File grew beyond the admitted allowance",
            ));
        }
        digest.update(&chunk[..count]);
    }
    checked_metadata(path)?;
    Ok(Some(digest_hex(&digest.finalize()[..])))
}

fn check_expected(path: &Path, expected: Option<&str>, limit: usize) -> Result<()> {
    let actual = file_hash(path, limit)?;
    if actual.as_deref() != expected {
        return Err(BackendError::new(
            "CONFLICT",
            "The file changed outside this window. Keep your edits and reopen it or save a copy.",
        ));
    }
    Ok(())
}

struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) {
        // Only the unique temporary file created by this operation is removed.
        let _ = fs::remove_file(&self.0);
    }
}

fn create_temporary(path: PathBuf) -> Result<(File, Temporary)> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options
        .open(&path)
        .map_err(|e| BackendError::io("Cannot create temporary file; original retained", e))?;
    // Arm cleanup only after create_new succeeds; a colliding file isn't ours.
    Ok((file, Temporary(path)))
}

pub(crate) fn sync_directory(parent: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        File::open(parent)?.sync_all()
    }
    // Windows directories open for flushing only with FILE_FLAG_BACKUP_SEMANTICS
    // and write access; a read-only handle fails FlushFileBuffers with access denied.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
        OpenOptions::new()
            .write(true)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(parent)?
            .sync_all()
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = parent;
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "directory flush is unavailable on this platform",
        ))
    }
}

/// Bound on replacement attempts. Windows antivirus, Search, and Explorer
/// previews briefly hold a destination open, failing MoveFileEx with a sharing
/// or access violation even though the same call succeeds moments later.
const REPLACE_ATTEMPTS: usize = 6;

fn transient_replace_error(error: &io::Error) -> bool {
    #[cfg(windows)]
    {
        const ERROR_ACCESS_DENIED: i32 = 5;
        const ERROR_SHARING_VIOLATION: i32 = 32;
        const ERROR_LOCK_VIOLATION: i32 = 33;
        return matches!(
            error.raw_os_error(),
            Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)
        ) || error.kind() == io::ErrorKind::PermissionDenied;
    }
    #[cfg(not(windows))]
    {
        let _ = error;
        false
    }
}

fn replace_backoff(attempt: usize) {
    let millis = (1u64 << attempt.min(4)).min(32);
    std::thread::sleep(std::time::Duration::from_millis(millis));
}

fn rename_with_retry_inner<R>(
    temporary: &Path,
    target: &Path,
    mut rename: R,
    mut backoff: impl FnMut(usize),
) -> std::result::Result<(), (usize, io::Error)>
where
    R: FnMut(&Path, &Path) -> io::Result<()>,
{
    let mut attempt = 1;
    loop {
        match rename(temporary, target) {
            Ok(()) => return Ok(()),
            Err(error) if attempt < REPLACE_ATTEMPTS && transient_replace_error(&error) => {
                backoff(attempt);
                attempt += 1;
            }
            Err(error) => return Err((attempt, error)),
        }
    }
}

/// Retry only transient Windows sharing/access rename failures caused by
/// scanners or indexers; non-transient errors return unchanged immediately.
pub(crate) fn rename_with_retry(from: &Path, to: &Path) -> io::Result<()> {
    rename_with_retry_inner(from, to, |a, b| fs::rename(a, b), replace_backoff)
        .map_err(|(_, error)| error)
}

fn replace_file(temporary: &Path, target: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        replace_file_with(temporary, target, |a, b| fs::rename(a, b), replace_backoff)
    }
    #[cfg(not(windows))]
    {
        fs::rename(temporary, target)
            .map_err(|error| BackendError::io("Cannot replace file; original retained", error))
    }
}

#[cfg(any(windows, test))]
fn replace_file_with<R>(
    temporary: &Path,
    target: &Path,
    rename: R,
    backoff: impl FnMut(usize),
) -> Result<()>
where
    R: FnMut(&Path, &Path) -> io::Result<()>,
{
    rename_with_retry_inner(temporary, target, rename, backoff).map_err(|(attempt, error)| {
        BackendError::io(
            &format!("Cannot replace file after {attempt} attempt(s); original retained"),
            error,
        )
    })
}

#[cfg(test)]
static FORCED_LINK_FAILURE: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

/// Stands in for volumes (exFAT, FAT32, SMB shares) that cannot create links.
#[cfg(test)]
pub(crate) fn force_hard_link_failure_for_test(path: &Path, enabled: bool) {
    let mut paths = FORCED_LINK_FAILURE
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if enabled {
        if !paths.iter().any(|forced| forced == path) {
            paths.push(path.to_path_buf());
        }
    } else {
        paths.retain(|forced| forced != path);
    }
}

fn link_temporary(temporary: &Path, path: &Path) -> io::Result<()> {
    #[cfg(test)]
    if FORCED_LINK_FAILURE
        .lock()
        .ok()
        .is_some_and(|paths| paths.iter().any(|forced| forced == path))
    {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "hard links are unavailable on this volume",
        ));
    }
    fs::hard_link(temporary, path)
}

/// Publish a fully-written temporary file at a destination that must not
/// already exist. Windows can fall back to a same-directory move without
/// replace or copy permissions when a hard link is unavailable.
pub(crate) fn publish_new_file(temporary: &Path, path: &Path) -> io::Result<()> {
    match link_temporary(temporary, path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(error),
        Err(_error) => {
            #[cfg(windows)]
            {
                rename_with_retry_inner(temporary, path, move_new_windows, replace_backoff)
                    .map_err(|(_, error)| error)
            }
            #[cfg(not(windows))]
            {
                Err(_error)
            }
        }
    }
}

#[cfg(windows)]
fn move_new_windows(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    if [from, to]
        .iter()
        .any(|path| path.as_os_str().encode_wide().any(|unit| unit == 0))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid file path",
        ));
    }
    // The Windows implementation uses a same-volume move without overwrite.
    // Keep the temporary file on error for retries and caller-owned cleanup.
    let mut staged = tempfile::TempPath::try_from_path(normalize_long_path(from))?;
    staged.disable_cleanup(true);
    staged
        .persist_noclobber(normalize_long_path(to))
        .map_err(|error| error.error)
}

/// `\\?\` normalization for absolute local paths on Windows.
///
/// Windows resolves paths longer than `MAX_PATH` only through extended-length
/// prefixes (`\\?\` for drive paths and `\\?\UNC\` for network shares).
/// Relative, drive-relative, and already-verbatim paths are returned unchanged.
pub(crate) fn normalize_long_path(path: &Path) -> PathBuf {
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !path.has_root()
            || path
                .components()
                .any(|part| matches!(part, Component::ParentDir))
        {
            return path.to_path_buf();
        }
        let mut components = path.components();
        let prefix = components.next();
        let append = |normalized: &mut std::ffi::OsString,
                      components: &mut std::path::Components<'_>| {
            for component in components {
                if let Component::Normal(part) = component {
                    normalized.push(r"\");
                    normalized.push(part);
                }
            }
        };
        match prefix {
            Some(Component::Prefix(prefix)) => match prefix.kind() {
                Prefix::Verbatim(_)
                | Prefix::VerbatimUNC(_, _)
                | Prefix::VerbatimDisk(_)
                | Prefix::DeviceNS(_) => path.to_path_buf(),
                Prefix::UNC(server, share) => {
                    let mut normalized = std::ffi::OsString::from(r"\\?\UNC");
                    normalized.push(r"\");
                    normalized.push(server);
                    normalized.push(r"\");
                    normalized.push(share);
                    append(&mut normalized, &mut components);
                    PathBuf::from(normalized)
                }
                Prefix::Disk(_) => {
                    let mut normalized = std::ffi::OsString::from(r"\\?\");
                    normalized.push(prefix.as_os_str());
                    append(&mut normalized, &mut components);
                    PathBuf::from(normalized)
                }
            },
            _ => path.to_path_buf(),
        }
    }
}

/// For an existing target: check hash, write+sync same-directory temporary file,
/// check hash again, then replace via std::fs::rename (replace-existing on Windows
/// as well). Never remove the original as a rename workaround. Missing targets
/// use a hard link as an atomic create-if-absent, so a racing create is preserved.
/// Hash check + replacement is not an OS-wide CAS against unrelated writers.
pub(crate) fn atomic_write(
    path: &Path,
    bytes: &[u8],
    expected: Option<&str>,
    limit: usize,
) -> Result<Option<String>> {
    atomic_write_with_hooks(
        path,
        bytes,
        expected,
        limit,
        || Ok(()),
        sync_directory,
        |file, payload| file.write_all(payload),
    )
}

fn atomic_write_with_hooks(
    path: &Path,
    bytes: &[u8],
    expected: Option<&str>,
    limit: usize,
    before_commit: impl FnOnce() -> Result<()>,
    sync_directory: impl FnOnce(&Path) -> std::io::Result<()>,
    write_payload: impl FnOnce(&mut File, &[u8]) -> std::io::Result<()>,
) -> Result<Option<String>> {
    atomic_write_guarded(
        path,
        bytes,
        expected,
        limit,
        before_commit,
        sync_directory,
        || Ok(()),
        write_payload,
    )
}

fn atomic_write_guarded(
    path: &Path,
    bytes: &[u8],
    expected: Option<&str>,
    limit: usize,
    before_commit: impl FnOnce() -> Result<()>,
    sync_directory: impl FnOnce(&Path) -> std::io::Result<()>,
    authorize: impl Fn() -> Result<()>,
    write_payload: impl FnOnce(&mut File, &[u8]) -> std::io::Result<()>,
) -> Result<Option<String>> {
    authorize()?;
    check_expected(path, expected, limit)?;
    let previous = checked_metadata(path)?;
    if previous
        .as_ref()
        .is_some_and(|m| m.permissions().readonly())
    {
        return Err(BackendError::new(
            "READ_ONLY",
            "The selected file is read-only",
        ));
    }
    let parent = path
        .parent()
        .ok_or_else(|| BackendError::new("INVALID_PATH", "Missing parent directory"))?;
    let temporary_path = parent.join(format!(".fd-write-{}.tmp", crate::unique_id()));
    let (mut file, temporary) = create_temporary(temporary_path)?;
    write_payload(&mut file, bytes)
        .map_err(|e| BackendError::io("Cannot write temporary file; original retained", e))?;
    if let Some(metadata) = previous {
        file.set_permissions(metadata.permissions()).map_err(|e| {
            BackendError::io("Cannot retain file permissions; original retained", e)
        })?;
    }
    file.sync_all()
        .map_err(|e| BackendError::io("Cannot sync temporary file; original retained", e))?;
    drop(file); // Windows must not retain our write handle during replacement.
    before_commit()?;
    check_expected(path, expected, limit)?;
    authorize()?;
    if expected.is_some() {
        replace_file(&temporary.0, path)?;
    } else {
        publish_new_file(&temporary.0, path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                BackendError::new(
                    "CONFLICT",
                    "A file appeared at the selected destination. Save to another name.",
                )
            } else {
                BackendError::io("Cannot create file atomically; destination retained", e)
            }
        })?;
    }
    // Once committed, do not return a failure that implies the old hash is valid.
    if let Err(error) = sync_directory(parent) {
        return Ok(Some(format!(
            "File saved, but directory durability could not be confirmed: {error}"
        )));
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_path_normalisation_is_idempotent_and_leaves_relative_paths_alone() {
        let relative = Path::new("relative").join("file.fd");
        assert_eq!(
            normalize_long_path(&relative),
            relative,
            "a relative path cannot take the prefix"
        );
        let local = std::env::temp_dir().join("futureox-long-path.fd");
        let normalized = normalize_long_path(&local);
        assert_eq!(
            normalize_long_path(&normalized),
            normalized,
            "an extended path stays as it is"
        );
        #[cfg(windows)]
        {
            let text = normalized.to_string_lossy();
            assert!(text.starts_with(r"\\?\"), "{text}");
            assert_eq!(
                normalize_long_path(Path::new(r"\\?\C:\tmp\file.fd")),
                Path::new(r"\\?\C:\tmp\file.fd")
            );
            assert_eq!(
                normalize_long_path(Path::new(r"\\server\share\dir\file.fd")),
                Path::new(r"\\?\UNC\server\share\dir\file.fd")
            );
            let with_parent = Path::new(r"C:\dir\..\file.fd");
            assert_eq!(normalize_long_path(with_parent), with_parent);
        }
        #[cfg(not(windows))]
        assert_eq!(normalized, local);
    }

    #[test]
    fn replace_refusal_keeps_the_original_and_names_the_attempts() {
        let root = std::env::temp_dir().join(format!("forma-replace-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        let temporary = root.join("temporary");
        let target = root.join("target.fd");
        fs::write(&temporary, b"payload").unwrap();
        fs::write(&target, b"original").unwrap();
        let mut attempts = 0;
        let error = replace_file_with(
            &temporary,
            &target,
            |_, _| {
                attempts += 1;
                Err(io::Error::from(io::ErrorKind::NotFound))
            },
            |_| panic!("a non-transient error is never retried"),
        )
        .unwrap_err();
        assert_eq!(attempts, 1);
        assert!(
            error.message.contains("after 1 attempt(s)"),
            "{}",
            error.message
        );
        assert_eq!(
            fs::read(&target).unwrap(),
            b"original",
            "the original is never removed"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn replace_retries_a_transient_sharing_violation() {
        let root = std::env::temp_dir().join(format!("forma-retry-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        let temporary = root.join("temporary");
        let target = root.join("target.fd");
        fs::write(&temporary, b"payload").unwrap();
        fs::write(&target, b"original").unwrap();
        let mut attempts = 0;
        let mut backoffs = Vec::new();
        replace_file_with(
            &temporary,
            &target,
            |temporary, target| {
                attempts += 1;
                if attempts < 3 {
                    return Err(io::Error::from_raw_os_error(32));
                }
                fs::rename(temporary, target)
            },
            |attempt| backoffs.push(attempt),
        )
        .unwrap();
        assert_eq!(attempts, 3);
        assert_eq!(backoffs, vec![1, 2]);
        assert_eq!(fs::read(&target).unwrap(), b"payload");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn publish_new_file_creates_once_and_preserves_a_racing_target() {
        let root = std::env::temp_dir().join(format!("forma-publish-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        let temp = root.join("temp");
        let destination = root.join("destination.fd");
        fs::write(&temp, b"payload").unwrap();
        publish_new_file(&temp, &destination).unwrap();
        assert_eq!(fs::read(&destination).unwrap(), b"payload");
        let second = root.join("second");
        fs::write(&second, b"other").unwrap();
        assert_eq!(
            publish_new_file(&second, &destination).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read(&destination).unwrap(), b"payload");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn publish_new_file_falls_back_when_the_volume_cannot_link() {
        let root =
            std::env::temp_dir().join(format!("forma-publish-link-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        let temp = root.join("temp");
        let destination = root.join("destination.fd");
        fs::write(&temp, b"payload").unwrap();
        force_hard_link_failure_for_test(&destination, true);
        let published = publish_new_file(&temp, &destination);
        #[cfg(windows)]
        {
            published.unwrap();
            assert_eq!(fs::read(&destination).unwrap(), b"payload");
            let second = root.join("second");
            fs::write(&second, b"other").unwrap();
            assert!(publish_new_file(&second, &destination).is_err());
            assert_eq!(fs::read(&destination).unwrap(), b"payload");
            assert_eq!(fs::read(&second).unwrap(), b"other");
        }
        #[cfg(not(windows))]
        {
            assert!(published.is_err());
            assert!(!destination.exists());
        }
        force_hard_link_failure_for_test(&destination, false);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn windows_move_publication_leaves_existing_files_and_unused_source_intact() {
        let root = std::env::temp_dir().join(format!("forma-move-new-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        let source = root.join("source");
        let destination = root.join("destination.fd");
        fs::write(&source, b"complete file").unwrap();
        fs::write(&destination, b"existing file").unwrap();
        assert_eq!(
            move_new_windows(&source, &destination).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read(&source).unwrap(), b"complete file");
        assert_eq!(fs::read(&destination).unwrap(), b"existing file");
        fs::remove_file(&destination).unwrap();
        move_new_windows(&source, &destination).unwrap();
        assert_eq!(fs::read(&destination).unwrap(), b"complete file");
        assert!(!source.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rename_with_retry_replaces_a_destination() {
        let root = std::env::temp_dir().join(format!("forma-rename-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        let from = root.join("from");
        let to = root.join("to");
        fs::write(&from, b"new").unwrap();
        fs::write(&to, b"old").unwrap();
        rename_with_retry(&from, &to).unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"new");
        assert!(!from.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn sync_directory_flushes_a_windows_directory_handle() {
        let root = std::env::temp_dir().join(format!("forma-dirsync-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        sync_directory(&root).unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn write_failure_before_replace_preserves_original_and_removes_temporary() {
        let root = std::env::temp_dir().join(format!("forma-atomic-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("original.fd");
        fs::write(&path, b"original").unwrap();
        let result = atomic_write_with_hooks(
            &path,
            b"replacement",
            Some(&hash(b"original")),
            100,
            || {
                Err(BackendError::new(
                    "IO_ERROR",
                    "Injected full-disk/write interruption before rename",
                ))
            },
            sync_directory,
            |file, payload| file.write_all(payload),
        );
        assert_eq!(result.unwrap_err().code, "IO_ERROR");
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn modification_during_write_is_detected_before_replace() {
        let root = std::env::temp_dir().join(format!("forma-race-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("original.fd");
        fs::write(&path, b"original").unwrap();
        let result = atomic_write_with_hooks(
            &path,
            b"replacement",
            Some(&hash(b"original")),
            100,
            || {
                fs::write(&path, b"external").unwrap();
                Ok(())
            },
            sync_directory,
            |file, payload| file.write_all(payload),
        );
        assert_eq!(result.unwrap_err().code, "CONFLICT");
        assert_eq!(fs::read(&path).unwrap(), b"external");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn committed_file_returns_warning_if_directory_sync_fails() {
        let root = std::env::temp_dir().join(format!("forma-sync-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("original.fd");
        fs::write(&path, b"original").unwrap();
        let result = atomic_write_with_hooks(
            &path,
            b"replacement",
            Some(&hash(b"original")),
            100,
            || Ok(()),
            |_| Err(std::io::Error::other("injected directory sync failure")),
            |file, payload| file.write_all(payload),
        );
        assert!(result.unwrap().unwrap().contains("File saved"));
        assert_eq!(
            file_hash(&path, 100).unwrap().as_deref(),
            Some(hash(b"replacement").as_str())
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn autosave_recovery_storage_full_preserves_original_and_is_not_saved() {
        let root = std::env::temp_dir().join(format!("forma-nospace-test-{}", crate::unique_id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("original.fd");
        fs::write(&path, b"original").unwrap();
        let result = atomic_write_with_hooks(
            &path,
            b"replacement-that-must-not-land",
            Some(&hash(b"original")),
            100,
            || Ok(()),
            sync_directory,
            |file, bytes| {
                let prefix = bytes.len().min(4);
                file.write_all(&bytes[..prefix])?;
                Err(std::io::Error::new(
                    std::io::ErrorKind::StorageFull,
                    "no space left on device",
                ))
            },
        );
        let error = result.unwrap_err();
        assert_eq!(error.code, "WORKSPACE_STORAGE_FULL");
        assert!(error.message.contains("not written"));
        assert!(error.message.contains("unchanged"));
        assert!(error.message.contains("original retained"));
        assert!(!error.message.contains("File saved"));
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_temp_create_does_not_remove_a_colliding_file() {
        let path =
            std::env::temp_dir().join(format!("forma-collision-test-{}", crate::unique_id()));
        fs::write(&path, b"not ours").unwrap();
        assert!(create_temporary(path.clone()).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"not ours");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn open_raw_matches_open_and_streams_without_value_dom_on_binary_fd() {
        let root = std::env::temp_dir().join(format!("forma-open-raw-test-{}", crate::unique_id()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("sample.fd");
        let mut nodes = serde_json::Map::new();
        let mut children = Vec::new();
        for i in 0..400 {
            let id = format!("00000000-0000-4000-8000-{i:012}");
            children.push(serde_json::json!(id));
            nodes.insert(
                id.clone(),
                serde_json::json!({
                    "id": id,
                    "kind": "rectangle",
                    "name": format!("Rect {i}"),
                    "width": 40.0,
                    "height": 20.0,
                    "transform": [1, 0, 0, 1, (i as f64) * 5.0, 0.0],
                    "fills": [{"kind": "solid", "color": "#2468ce"}]
                }),
            );
        }
        let doc = serde_json::json!({
            "schemaVersion": 38,
            "id": "11111111-1111-4111-8111-111111111111",
            "name": "OpenRaw",
            "pages": [{"id": "22222222-2222-4222-8222-222222222222", "name": "P1", "background": "#ffffff", "children": children}],
            "nodes": nodes
        });
        save(&path, &doc, None).unwrap();

        let t_old = std::time::Instant::now();
        let opened_val = open(&path).unwrap();
        let old_ms = t_old.elapsed().as_secs_f64() * 1000.0;

        let t_new = std::time::Instant::now();
        let opened_raw = open_raw(&path).unwrap();
        let new_ms = t_new.elapsed().as_secs_f64() * 1000.0;

        let parsed_raw: Value = serde_json::from_str(opened_raw.document.get()).unwrap();
        assert_eq!(parsed_raw, opened_val.document);
        assert_eq!(opened_raw.hash, opened_val.hash);
        assert_eq!(opened_raw.path, opened_val.path);

        // Verify protocol::handle_request uses raw_result (zero Value DOM).
        let backend = crate::Backend::new(&root.join("recovery")).unwrap();
        let req = crate::protocol::parse_frame(
            &serde_json::to_vec(&serde_json::json!({
                "id": "open-1",
                "method": "open",
                "params": { "path": path }
            }))
            .unwrap(),
        )
        .unwrap();
        let resp = crate::protocol::handle_request(&backend, req, &std::sync::atomic::AtomicBool::new(false));
        assert!(resp.error.is_none(), "{:?}", resp.error);
        assert!(resp.result.is_none(), "production open response must stream via raw_result");
        assert!(resp.raw_result.is_some());
        let wire = serde_json::to_vec(&resp).unwrap();
        let wire_val: Value = serde_json::from_slice(&wire).unwrap();
        assert_eq!(wire_val["result"]["document"], opened_val.document);
        eprintln!("BENCH_OPEN_RAW_400_NODES old_ms={old_ms:.3} new_ms={new_ms:.3} speedup={:.2}x", old_ms / new_ms.max(0.001));
        fs::remove_dir_all(root).unwrap();
    }
}
