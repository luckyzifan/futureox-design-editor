//! Bounded trusted-host native file admission, shared by inspect and editing sessions.
use crate::large_document::native_sketch::Indexed;
use crate::{BackendError, Result};
use futureox_design_kernel::sketch::{CommandEnvelope, Document, Owner, Session};
use serde::Deserialize;
use std::{
    fs::File,
    io::Read,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

const MAX_SAFE_EPOCH: u64 = 9_007_199_254_740_991;
pub(crate) const SKETCH_ARCHIVE_TOO_LARGE: &str = "SKETCH_ARCHIVE_TOO_LARGE";

pub(crate) enum Native {
    Tree(Session),
    Source(Box<Indexed>),
}

impl Native {
    pub fn owner(&self) -> &Owner {
        match self {
            Self::Tree(s) => s.owner(),
            Self::Source(s) => s.owner(),
        }
    }
    pub fn revision(&self) -> u64 {
        match self {
            Self::Tree(s) => s.revision(),
            Self::Source(s) => s.revision(),
        }
    }
    pub fn assert_current(&self, owner: &Owner, revision: u64) -> std::result::Result<(), String> {
        if self.owner() != owner || self.revision() != revision {
            return Err("Stale or foreign Sketch session".into());
        }
        Ok(())
    }
    pub fn apply(&mut self, command: CommandEnvelope) -> std::result::Result<(), String> {
        match self {
            Self::Tree(s) => s.apply(command).map(|_| ()).map_err(|e| e.to_string()),
            Self::Source(s) => s.apply(command),
        }
    }
    pub fn close(&mut self) {
        if let Self::Tree(s) = self {
            s.close();
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct InspectRequest {
    pub path: PathBuf,
    pub document_id: String,
    pub session_epoch: u64,
}
pub(crate) fn load_session(
    root: &std::path::Path,
    request: InspectRequest,
    cancel: &AtomicBool,
    failure_code: &'static str,
) -> Result<Native> {
    let failed = |message| BackendError::new(failure_code, message);
    let cancelled = || {
        if cancel.load(Ordering::Acquire) {
            Err(failed("Sketch inspection cancelled"))
        } else {
            Ok(())
        }
    };
    cancelled()?;
    let path = &request.path;
    if !path.is_absolute()
        || path
            .to_str()
            .is_none_or(|p| p.len() > 32 * 1024 || p.contains('\0'))
        || !path
            .extension()
            .and_then(|v| v.to_str())
            .is_some_and(|v| v.eq_ignore_ascii_case("sketch"))
        || request.document_id.is_empty()
        || request.document_id.len() > 128
        || request.document_id.chars().any(char::is_control)
        || request.session_epoch == 0
        || request.session_epoch > MAX_SAFE_EPOCH
    {
        return Err(failed("Invalid Sketch inspection identity or path"));
    }
    let initial = std::fs::symlink_metadata(path).map_err(|_| failed("Sketch file unavailable"))?;
    if !initial.is_file() {
        return Err(failed("Sketch file must be a regular file"));
    }
    let indexed = || {
        let owner = Owner {
            kernel_id: "sketch".into(),
            document_schema: "sketch-native-v1".into(),
            document_id: request.document_id.clone(),
            session_epoch: request.session_epoch,
        };
        Indexed::open(root, path.clone(), owner, cancel)
            .map(|v| Native::Source(Box::new(v)))
            .map_err(|e| {
                if e.code == "SOURCE_STORAGE_FULL" {
                    e
                } else {
                    BackendError::new(failure_code, e.to_string())
                }
            })
    };
    // This is a strategy threshold, never a file admission limit. Keep enough
    // space for two undo states before choosing the in-memory tree.
    let window = (futureox_design_kernel::capacity::memory_budget_bytes() / 16)
        .min(futureox_design_kernel::sketch::max_history_bytes() as u64 / 3);
    if initial.len() > window {
        return indexed();
    }
    let file = File::open(path).map_err(|_| failed("Sketch file unavailable"))?;
    let metadata = file
        .metadata()
        .map_err(|_| failed("Sketch metadata unavailable"))?;
    if !metadata.is_file() {
        return Err(failed("Sketch file must be a regular file"));
    }
    if metadata.len() > window {
        return indexed();
    }
    let capacity = usize::try_from(metadata.len()).unwrap_or(0);
    let mut bytes = Vec::with_capacity(capacity);
    file.take(window + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| failed("Sketch file read failed"))?;
    cancelled()?;
    if bytes.len() as u64 > window {
        return indexed();
    }
    if let Ok(mut archive) = zip::ZipArchive::new(std::io::Cursor::new(&bytes)) {
        let mut expanded = 0u64;
        for i in 0..archive.len() {
            cancelled()?;
            let entry = archive
                .by_index(i)
                .map_err(|_| failed("Invalid Sketch member"))?;
            expanded = expanded.saturating_add(entry.size());
            if expanded > window {
                return indexed();
            }
        }
    }
    let document = match Document::from_sketch(&bytes) {
        Ok(doc) => doc,
        Err(futureox_design_kernel::sketch::Error::Limit(
            "layer count" | "page count" | "archive entries" | "layer depth",
        )) => return indexed(),
        Err(e) => return Err(BackendError::new(failure_code, e.to_string())),
    };
    let session = Session::new(document, request.document_id, request.session_epoch)
        .map_err(|e| BackendError::new(failure_code, e.to_string()))?;
    cancelled()?;
    Ok(Native::Tree(session))
}
