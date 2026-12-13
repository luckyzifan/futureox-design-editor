//! Advisory locks and host read-only classification for portable `.fd` files.
//!
//! The lock lives in a sibling file so replacing the document with an atomic
//! rename does not drop it. `flock` is advisory: tools that never lock the
//! sibling are reported by metadata and content checks instead.

use crate::storage::{self, OpenedDocument};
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

impl FileSessions {
    pub fn new() -> Self {
        Self {
            open: HashMap::new(),
        }
    }

    pub fn admit(&mut self, mut opened: OpenedDocument) -> Result<OpenedDocument> {
        let path = opened.path.clone();
        let meta = storage::checked_metadata(&path)?
            .ok_or_else(|| BackendError::new("NOT_FOUND", "File does not exist"))?;
        let (readonly, immutable) = classify(&path, &meta)?;
        if let Some(session) = self.open.get_mut(&path) {
            session.hash = opened.hash.clone();
            session.len = meta.len();
            session.modified = meta.modified().ok();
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
                    Err(LockFail::Io(error)) => {
                        return Err(BackendError::io("Cannot lock the design file", error));
                    }
                }
            }
            opened.readonly = session.readonly || session.external_lock;
            opened.immutable = session.immutable;
            opened.external_lock = session.external_lock;
            return Ok(opened);
        }
        let mut session = Session {
            lock_file: None,
            exclusive: false,
            readonly,
            immutable,
            external_lock: false,
            hash: opened.hash.clone(),
            len: meta.len(),
            modified: meta.modified().ok(),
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
                Err(LockFail::Io(error)) => {
                    return Err(BackendError::io("Cannot lock the design file", error));
                }
            }
        }
        opened.readonly = session.readonly || session.external_lock;
        opened.immutable = session.immutable;
        opened.external_lock = session.external_lock;
        self.open.insert(path, session);
        Ok(opened)
    }

    pub fn write_gate(&self, path: &Path) -> Result<()> {
        let path = storage::document_path(path)?;
        match self.open.get(&path) {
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

    pub fn note_saved(&mut self, path: &Path, hash: &str) -> Result<()> {
        let path = storage::document_path(path)?;
        let meta = storage::checked_metadata(&path)?;
        if let Some(session) = self.open.get_mut(&path) {
            session.hash = hash.to_string();
            if let Some(meta) = meta {
                session.len = meta.len();
                session.modified = meta.modified().ok();
            }
            return Ok(());
        }
        let mut session = Session {
            lock_file: None,
            exclusive: false,
            readonly: false,
            immutable: false,
            external_lock: false,
            hash: hash.to_string(),
            len: meta.as_ref().map(|m| m.len()).unwrap_or(0),
            modified: meta.as_ref().and_then(|m| m.modified().ok()),
        };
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
            Err(LockFail::Io(_)) => {}
        }
        self.open.insert(path, session);
        Ok(())
    }

    pub fn release(&mut self, path: &Path) -> Result<()> {
        let path = storage::document_path(path)?;
        self.open.remove(&path);
        Ok(())
    }

    pub fn poll(&mut self, path: &Path) -> Result<FileAccess> {
        let path = storage::document_path(path)?;
        let meta = storage::checked_metadata(&path)?
            .ok_or_else(|| BackendError::new("NOT_FOUND", "File does not exist"))?;
        let (mode_readonly, immutable) = classify(&path, &meta)?;
        let session = self
            .open
            .get_mut(&path)
            .ok_or_else(|| BackendError::new("NOT_FOUND", "That file is not open in this window"))?;
        if mode_readonly {
            session.readonly = true;
            session.immutable = immutable;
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
                Err(LockFail::Io(_)) => {}
            }
        }
        let same_meta = session.len == meta.len() && session.modified == meta.modified().ok();
        let hash = if same_meta {
            session.hash.clone()
        } else {
            storage::file_hash(&path, document_byte_limit())?
                .unwrap_or_else(|| session.hash.clone())
        };
        let changed = hash != session.hash;
        if mode_readonly {
            session.immutable = immutable;
        }
        Ok(FileAccess {
            readonly: session.readonly || session.external_lock,
            immutable: session.immutable,
            external_lock: session.external_lock,
            hash,
            changed,
        })
    }
}

enum LockFail {
    Busy,
    Denied,
    Io(std::io::Error),
}

fn lock_busy(error: &std::io::Error) -> bool {
    error.kind() == ErrorKind::WouldBlock || matches!(error.raw_os_error(), Some(11 | 35))
}

fn try_exclusive(path: &Path) -> std::result::Result<File, LockFail> {
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = match options.open(lock_path(path)) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::PermissionDenied => return Err(LockFail::Denied),
        Err(error) => return Err(LockFail::Io(error)),
    };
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
    if meta.permissions().readonly() {
        return Ok((true, false));
    }
    match OpenOptions::new().read(true).write(true).open(path) {
        Ok(_) => Ok((false, false)),
        Err(error) if error.kind() == ErrorKind::PermissionDenied => Ok((true, true)),
        Err(error) => Err(BackendError::io(
            "Cannot check whether the file is writable",
            error,
        )),
    }
}
