//! Advisory locks and host read-only classification for portable `.fd` files.
//!
//! The lock lives in a sibling file so replacing the document with an atomic
//! rename does not drop it. `flock` is advisory: tools that never lock the
//! sibling are reported by metadata and content checks instead.

use crate::storage::{self, OpenedDocument, OpenedRawDocument};
use crate::{BackendError, Result, document_byte_limit};
use fs2::FileExt;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::ErrorKind,
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileAccess {
    pub readonly: bool,
    pub immutable: bool,
    pub external_lock: bool,
    pub hash: String,
    pub changed: bool,
}

struct Session {
    ref_count: usize,
    lock_file: Option<File>,
    exclusive: bool,
    readonly: bool,
    immutable: bool,
    external_lock: bool,
    hash: String,
    len: u64,
    modified: Option<SystemTime>,
}

pub struct FileSessions {
    open: HashMap<PathBuf, Session>,
}

pub(crate) struct PreparedAdmit {
    len: u64,
    modified: Option<SystemTime>,
    readonly: bool,
    immutable: bool,
}

pub(crate) struct PreparedPoll {
    pub(crate) path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
    mode_readonly: bool,
    immutable: bool,
}

pub(crate) struct PollSnapshot {
    readonly: bool,
    immutable: bool,
    external_lock: bool,
    hash: String,
    same_meta: bool,
}

impl PollSnapshot {
    pub(crate) fn finish(self, path: &Path) -> Result<FileAccess> {
        let hash = if self.same_meta {
            self.hash.clone()
        } else {
            storage::file_hash(path, document_byte_limit())?.unwrap_or_else(|| self.hash.clone())
        };
        let changed = hash != self.hash;
        Ok(FileAccess {
            readonly: self.readonly || self.external_lock,
            immutable: self.immutable,
            external_lock: self.external_lock,
            hash,
            changed,
        })
    }
}

pub(crate) fn prepare_admit(path: &Path) -> Result<PreparedAdmit> {
    ensure_safe_directory(path)?;
    ensure_safe_lock_path(path)?;
    let meta = storage::checked_metadata(path)?
        .ok_or_else(|| BackendError::new("NOT_FOUND", "File does not exist"))?;
    let (readonly, immutable) = classify(path, &meta)?;
    Ok(PreparedAdmit {
        len: meta.len(),
        modified: meta.modified().ok(),
        readonly,
        immutable,
    })
}

pub(crate) fn prepare_poll(path: &Path) -> Result<PreparedPoll> {
    let path = storage::document_path(path)?;
    ensure_safe_directory(&path)?;
    ensure_safe_lock_path(&path)?;
    let meta = storage::checked_metadata(&path)?
        .ok_or_else(|| BackendError::new("NOT_FOUND", "File does not exist"))?;
    let (mode_readonly, immutable) = classify(&path, &meta)?;
    Ok(PreparedPoll {
        path,
        len: meta.len(),
        modified: meta.modified().ok(),
        mode_readonly,
        immutable,
    })
}

fn invalid_path_error() -> BackendError {
    BackendError::new(
        "INVALID_PATH",
        "Symbolic links and non-regular files are not supported",
    )
}

fn ensure_safe_directory(path: &Path) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| BackendError::new("INVALID_PATH", "A parent directory is required"))?;
    for ancestor in parent.ancestors() {
        #[cfg(target_os = "macos")]
        if ancestor == Path::new("/var") || ancestor == Path::new("/tmp") {
            continue;
        }
        let metadata = fs::symlink_metadata(ancestor).map_err(|error| {
            BackendError::io("Cannot inspect the design file directory", error)
        })?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(invalid_path_error());
        }
    }
    Ok(())
}

fn ensure_safe_lock_path(path: &Path) -> Result<()> {
    storage::checked_metadata(&lock_path(path))?;
    Ok(())
}

impl FileSessions {
    pub fn new() -> Self {
        Self {
            open: HashMap::new(),
        }
    }

    pub(crate) fn admit_prepared(
        &mut self,
        mut opened: OpenedDocument,
        prepared: PreparedAdmit,
    ) -> Result<OpenedDocument> {
        let (readonly, immutable, external_lock) =
            self.admit_path_session(opened.path.clone(), &opened.hash, prepared)?;
        opened.readonly = readonly;
        opened.immutable = immutable;
        opened.external_lock = external_lock;
        Ok(opened)
    }

    pub(crate) fn admit_prepared_raw(
        &mut self,
        mut opened: OpenedRawDocument,
        prepared: PreparedAdmit,
    ) -> Result<OpenedRawDocument> {
        let (readonly, immutable, external_lock) =
            self.admit_path_session(opened.path.clone(), &opened.hash, prepared)?;
        opened.readonly = readonly;
        opened.immutable = immutable;
        opened.external_lock = external_lock;
        Ok(opened)
    }

    fn admit_path_session(
        &mut self,
        path: PathBuf,
        hash: &str,
        prepared: PreparedAdmit,
    ) -> Result<(bool, bool, bool)> {
        let PreparedAdmit {
            len,
            modified,
            readonly,
            immutable,
        } = prepared;
        if let Some(session) = self.open.get_mut(&path) {
            session.ref_count = session.ref_count.saturating_add(1);
            session.hash = hash.to_owned();
            session.len = len;
            session.modified = modified;
            session.immutable = immutable;
            if readonly {
                session.readonly = true;
                session.exclusive = false;
                session.external_lock = false;
                session.lock_file = None;
            } else if !session.exclusive {
                match try_exclusive(&path) {
                    Ok(file) => {
                        session.lock_file = Some(file);
                        session.exclusive = true;
                        session.external_lock = false;
                        session.readonly = false;
                        session.immutable = false;
                    }
                    Err(LockFail::Busy) => {
                        session.external_lock = true;
                        session.readonly = true;
                    }
                    Err(LockFail::Denied) => {
                        session.readonly = true;
                        session.immutable = true;
                    }
                    Err(LockFail::Unsafe) => return Err(invalid_path_error()),
                    Err(LockFail::Io(error)) => {
                        return Err(BackendError::io("Cannot lock the design file", error));
                    }
                }
            }
            return Ok((
                session.readonly || session.external_lock,
                session.immutable,
                session.external_lock,
            ));
        }
        let mut session = Session {
            ref_count: 1,
            lock_file: None,
            exclusive: false,
            readonly,
            immutable,
            external_lock: false,
            hash: hash.to_owned(),
            len,
            modified,
        };
        if !readonly {
            match try_exclusive(&path) {
                Ok(file) => {
                    session.lock_file = Some(file);
                    session.exclusive = true;
                }
                Err(LockFail::Busy) => {
                    session.external_lock = true;
                    session.readonly = true;
                }
                Err(LockFail::Denied) => {
                    session.readonly = true;
                    session.immutable = true;
                }
                Err(LockFail::Unsafe) => return Err(invalid_path_error()),
                Err(LockFail::Io(error)) => {
                    return Err(BackendError::io("Cannot lock the design file", error));
                }
            }
        }
        let flags = (
            session.readonly || session.external_lock,
            session.immutable,
            session.external_lock,
        );
        self.open.insert(path, session);
        Ok(flags)
    }

    pub(crate) fn write_gate_normalized(&self, path: &Path) -> Result<()> {
        match self.open.get(path) {
            Some(session) if session.external_lock => Err(BackendError::new(
                "FILE_LOCKED",
                "Another window already has this file open for editing",
            )),
            Some(session) if session.exclusive && !session.readonly => Ok(()),
            Some(_) => Err(BackendError::new(
                "READ_ONLY",
                "The selected file is read-only",
            )),
            None => Ok(()),
        }
    }

    /// Acquire the destination's advisory lock before a save, including Save As
    /// and export copies to a path this process has never opened. Holding the
    /// lock across the atomic replace prevents clobbering another process's file.
    /// Returns the lock file for a new path; an already-open session retains its
    /// own exclusive lock after the write gate accepts it.
    pub(crate) fn begin_save(&mut self, path: &Path) -> Result<Option<File>> {
        if self.open.contains_key(path) {
            self.write_gate_normalized(path)?;
            return Ok(None);
        }
        match try_exclusive(path) {
            Ok(file) => Ok(Some(file)),
            Err(LockFail::Busy) => Err(BackendError::new(
                "FILE_LOCKED",
                "Another window already has this file open for editing",
            )),
            Err(LockFail::Denied) => Err(BackendError::new(
                "READ_ONLY",
                "The selected file is read-only",
            )),
            Err(LockFail::Unsafe) => Err(invalid_path_error()),
            Err(LockFail::Io(error)) => Err(BackendError::io("Cannot lock the design file", error)),
        }
    }

    pub(crate) fn note_saved_prepared(
        &mut self,
        path: PathBuf,
        meta: Option<fs::Metadata>,
        hash: &str,
    ) -> Result<()> {
        self.note_saved_prepared_with_lock(path, meta, hash, None, false)
    }

    pub(crate) fn note_saved_prepared_with_lock(
        &mut self,
        path: PathBuf,
        meta: Option<fs::Metadata>,
        hash: &str,
        held_lock: Option<File>,
        retain_handle: bool,
    ) -> Result<()> {
        if let Some(session) = self.open.get_mut(&path) {
            if retain_handle {
                session.ref_count = session.ref_count.saturating_add(1);
            }
            session.hash = hash.to_string();
            if let Some(meta) = meta {
                session.len = meta.len();
                session.modified = meta.modified().ok();
            }
            return Ok(());
        }
        // A host Save As creates a live file handle. Plain writes establish
        // the advisory lock without owning an extra open reference.
        let mut session = Session {
            ref_count: usize::from(retain_handle),
            lock_file: None,
            exclusive: false,
            readonly: false,
            immutable: false,
            external_lock: false,
            hash: hash.to_string(),
            len: meta.as_ref().map(|m| m.len()).unwrap_or(0),
            modified: meta.as_ref().and_then(|m| m.modified().ok()),
        };
        if held_lock.is_some() {
            session.lock_file = held_lock;
            session.exclusive = true;
        } else {
            match try_exclusive(&path) {
                Ok(file) => {
                    session.lock_file = Some(file);
                    session.exclusive = true;
                }
                Err(LockFail::Busy) => {
                    session.external_lock = true;
                    session.readonly = true;
                }
                Err(LockFail::Denied) => {
                    session.readonly = true;
                }
                Err(LockFail::Unsafe) => return Err(invalid_path_error()),
                Err(LockFail::Io(_)) => {}
            }
        }
        self.open.insert(path, session);
        Ok(())
    }

    pub(crate) fn release_normalized(&mut self, path: &Path) {
        if let Some(session) = self.open.get_mut(path) {
            if session.ref_count > 1 {
                session.ref_count -= 1;
                return;
            }
        }
        self.open.remove(path);
    }

    /// Read-lock fast path for `poll`: succeeds without acquiring a write lock
    /// whenever the tracked lock state already matches the filesystem state.
    pub(crate) fn poll_read_only(&self, prepared: &PreparedPoll) -> Result<Option<PollSnapshot>> {
        let session = self.open.get(&prepared.path).ok_or_else(|| {
            BackendError::new("NOT_FOUND", "That file is not open in this window")
        })?;
        let steady = if prepared.mode_readonly {
            session.readonly
                && session.immutable == prepared.immutable
                && !session.exclusive
                && !session.external_lock
                && session.lock_file.is_none()
        } else {
            session.exclusive
        };
        if !steady {
            return Ok(None);
        }
        Ok(Some(PollSnapshot {
            readonly: session.readonly,
            immutable: session.immutable,
            external_lock: session.external_lock,
            hash: session.hash.clone(),
            same_meta: session.len == prepared.len && session.modified == prepared.modified,
        }))
    }

    pub(crate) fn poll_update(&mut self, prepared: &PreparedPoll) -> Result<PollSnapshot> {
        let session = self.open.get_mut(&prepared.path).ok_or_else(|| {
            BackendError::new("NOT_FOUND", "That file is not open in this window")
        })?;
        if prepared.mode_readonly {
            session.readonly = true;
            session.immutable = prepared.immutable;
            session.exclusive = false;
            session.external_lock = false;
            session.lock_file = None;
        } else if !session.exclusive {
            match try_exclusive(&prepared.path) {
                Ok(file) => {
                    session.lock_file = Some(file);
                    session.exclusive = true;
                    session.external_lock = false;
                    session.readonly = false;
                    session.immutable = false;
                }
                Err(LockFail::Busy) => {
                    session.external_lock = true;
                    session.readonly = true;
                }
                Err(LockFail::Denied) => {
                    session.readonly = true;
                    session.immutable = true;
                }
                Err(LockFail::Unsafe) => return Err(invalid_path_error()),
                Err(LockFail::Io(_)) => {}
            }
        }
        Ok(PollSnapshot {
            readonly: session.readonly,
            immutable: session.immutable,
            external_lock: session.external_lock,
            hash: session.hash.clone(),
            same_meta: session.len == prepared.len && session.modified == prepared.modified,
        })
    }
}

enum LockFail {
    Busy,
    Denied,
    Unsafe,
    Io(std::io::Error),
}

fn lock_busy(error: &std::io::Error) -> bool {
    error.kind() == ErrorKind::WouldBlock || matches!(error.raw_os_error(), Some(11 | 35))
}

fn no_follow_error(error: &std::io::Error) -> bool {
    #[cfg(unix)]
    {
        // Linux ELOOP = 40; macOS/BSD ELOOP = 62.
        matches!(error.raw_os_error(), Some(40 | 62))
    }
    #[cfg(not(unix))]
    {
        let _ = error;
        false
    }
}

fn try_exclusive(path: &Path) -> std::result::Result<File, LockFail> {
    if ensure_safe_directory(path).is_err() {
        return Err(LockFail::Unsafe);
    }
    let lock = lock_path(path);
    match fs::symlink_metadata(&lock) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            return Err(LockFail::Unsafe);
        }
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(LockFail::Io(error)),
    }
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    storage::apply_no_follow(&mut options);
    let file = match options.open(&lock) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::PermissionDenied => return Err(LockFail::Denied),
        Err(error) if no_follow_error(&error) => return Err(LockFail::Unsafe),
        Err(error) => return Err(LockFail::Io(error)),
    };
    let opened = match file.metadata() {
        Ok(metadata) => metadata,
        Err(error) => return Err(LockFail::Io(error)),
    };
    if opened.file_type().is_symlink() || !opened.is_file() {
        return Err(LockFail::Unsafe);
    }
    match fs::symlink_metadata(&lock) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            return Err(LockFail::Unsafe);
        }
        Ok(_) => {}
        Err(error) => return Err(LockFail::Io(error)),
    }
    match file.try_lock_exclusive() {
        Ok(()) => Ok(file),
        Err(error) if lock_busy(&error) => Err(LockFail::Busy),
        Err(error) if error.kind() == ErrorKind::PermissionDenied => Err(LockFail::Denied),
        Err(error) => Err(LockFail::Io(error)),
    }
}

fn lock_path(path: &Path) -> PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    path.with_file_name(format!(".{name}.futureox-lock"))
}

/// `readonly` is the mode bit or a write denial. `immutable` is a write denial
/// while the mode bit still looks writable (macOS Locked / Linux immutable).
pub(crate) fn classify(path: &Path, meta: &fs::Metadata) -> Result<(bool, bool)> {
    ensure_safe_directory(path)?;
    if meta.permissions().readonly() {
        return Ok((true, false));
    }
    let file = match storage::open_read_write_no_follow(path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::PermissionDenied => return Ok((true, true)),
        Err(error) if no_follow_error(&error) => return Err(invalid_path_error()),
        Err(error) => {
            return Err(BackendError::io(
                "Cannot check whether the file is writable",
                error,
            ));
        }
    };
    let opened = file
        .metadata()
        .map_err(|error| BackendError::io("Cannot inspect opened file", error))?;
    if opened.file_type().is_symlink() || !opened.is_file() {
        return Err(invalid_path_error());
    }
    Ok((false, false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn r5_4580_refcounted_open_and_release_preserves_lock_across_revert() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("futureox-file-session-r5-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("doc.fd");
        fs::write(&path, b"{}").unwrap();

        let make_opened = |hash: &str| OpenedDocument {
            path: path.clone(),
            hash: hash.to_string(),
            document: serde_json::json!({}),
            readonly: false,
            immutable: false,
            external_lock: false,
        };

        let mut sessions = FileSessions::new();
        let p1 = prepare_admit(&path).unwrap();
        let o1 = sessions.admit_prepared(make_opened("h1"), p1).unwrap();
        assert!(!o1.readonly);
        assert!(!o1.external_lock);

        // Simulate Revert: open the same path a second time before releasing the old handle.
        let p2 = prepare_admit(&path).unwrap();
        let o2 = sessions.admit_prepared(make_opened("h2"), p2).unwrap();
        assert!(!o2.readonly);
        assert!(!o2.external_lock);

        // Releasing the old handle decrements ref_count from 2 -> 1 without dropping the flock.
        sessions.release_normalized(&path);
        assert!(sessions.open.contains_key(&path));
        assert!(sessions.write_gate_normalized(&path).is_ok());

        // Second release drops the session cleanly.
        sessions.release_normalized(&path);
        assert!(!sessions.open.contains_key(&path));

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn classify_and_directory_checks_refuse_symlinks() {
        use std::os::unix::fs::symlink;
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("futureox-file-session-symlink-{nanos}"));
        let real = dir.join("real");
        fs::create_dir_all(&real).unwrap();
        let target = real.join("target.fd");
        fs::write(&target, b"{}").unwrap();
        let leaf = real.join("leaf.fd");
        symlink(&target, &leaf).unwrap();

        let meta = fs::symlink_metadata(&leaf).unwrap();
        assert_eq!(classify(&leaf, &meta).unwrap_err().code, "INVALID_PATH");

        let linked_dir = dir.join("linked");
        symlink(&real, &linked_dir).unwrap();
        assert_eq!(
            prepare_admit(&linked_dir.join("target.fd"))
                .map(|_| ())
                .unwrap_err()
                .code,
            "INVALID_PATH"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_target_refuses_external_lock_and_keeps_target_intact() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("futureox-file-session-lock-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("locked.fd");
        fs::write(&path, b"original-bytes").unwrap();
        let external = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock_path(&path))
            .unwrap();
        external.try_lock_exclusive().unwrap();

        let mut sessions = FileSessions::new();
        let error = sessions.begin_save(&path).unwrap_err();
        assert_eq!(error.code, "FILE_LOCKED");
        assert_eq!(fs::read(&path).unwrap(), b"original-bytes");
        assert!(!sessions.open.contains_key(&path));

        external.unlock().unwrap();
        drop(external);
        let held = sessions.begin_save(&path).unwrap();
        assert!(held.is_some());
        let _ = fs::remove_dir_all(&dir);
    }
}
