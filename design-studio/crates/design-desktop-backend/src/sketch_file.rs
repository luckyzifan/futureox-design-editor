//! Bounded trusted-host native file admission, shared by inspect and editing sessions.
use crate::{BackendError, Result};
use futureox_design_kernel::sketch::{Document, Session};
use serde::Deserialize;
use std::{
    fs::File,
    io::Read,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};
const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_SAFE_EPOCH: u64 = 9_007_199_254_740_991;
pub(crate) const SKETCH_ARCHIVE_TOO_LARGE: &str = "SKETCH_ARCHIVE_TOO_LARGE";

fn archive_too_large() -> BackendError {
    BackendError::new(
        SKETCH_ARCHIVE_TOO_LARGE,
        format!(
            "Native Sketch mode supports files up to {} MiB. Use Open large JSON / Sketch… in the editor to open this file on demand.",
            MAX_ARCHIVE_BYTES / (1024 * 1024)
        ),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct InspectRequest {
    pub path: PathBuf,
    pub document_id: String,
    pub session_epoch: u64,
}
pub(crate) fn load_session(
    request: InspectRequest,
    cancel: &AtomicBool,
    failure_code: &'static str,
) -> Result<Session> {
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
        || request.session_epoch == 0
        || request.session_epoch > MAX_SAFE_EPOCH
    {
        return Err(failed("Invalid Sketch inspection identity or path"));
    }
    let initial = std::fs::symlink_metadata(path).map_err(|_| failed("Sketch file unavailable"))?;
    if !initial.is_file() {
        return Err(failed("Sketch file must be a regular file"));
    }
    if initial.len() > MAX_ARCHIVE_BYTES {
        return Err(archive_too_large());
    }
    let file = File::open(path).map_err(|_| failed("Sketch file unavailable"))?;
    let metadata = file
        .metadata()
        .map_err(|_| failed("Sketch metadata unavailable"))?;
    if !metadata.is_file() {
        return Err(failed("Sketch file must be a regular file"));
    }
    if metadata.len() > MAX_ARCHIVE_BYTES {
        return Err(archive_too_large());
    }
    let mut bytes = Vec::new();
    file.take(MAX_ARCHIVE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| failed("Sketch file read failed"))?;
    if bytes.len() as u64 > MAX_ARCHIVE_BYTES {
        return Err(archive_too_large());
    }
    cancelled()?;
    let document = Document::from_sketch(&bytes)
        .map_err(|error| BackendError::new(failure_code, error.to_string()))?;
    let session = Session::new(document, request.document_id, request.session_epoch)
        .map_err(|error| BackendError::new(failure_code, error.to_string()))?;
    cancelled()?;
    Ok(session)
}
