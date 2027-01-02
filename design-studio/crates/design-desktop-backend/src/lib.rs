#![forbid(unsafe_code)]

//! Offline file/recovery sidecar. Only the trusted Electron main process may own
//! this process's stdin. It must authorize paths through native file dialogs and
//! expose opaque handles, never this path-based protocol, to renderer content.

mod automation;
/// The `backend` role entry point of the native multi-call binary. The
/// executable shell (`main.rs`) owns the allocator and role dispatch.
pub mod bin_entry;
pub mod catalog;
mod font_collection;
pub mod fonts;

pub(crate) use futureox_design_foundation::hex::encode_lower as digest_hex;

mod file_session;
mod large_document;
pub mod plugin_storage;
pub mod protocol;
mod recovery;
pub mod runtime;
mod sketch_file;
mod sketch_inspect;
mod sketch_preview;
mod sketch_save;
mod sketch_session;
mod storage;
pub mod workspace;
mod workspace_path;
mod workspace_snapshot;

use futureox_design_kernel::scene::Document;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{io::Write, path::Path, sync::RwLock};

pub use recovery::{RecoveryEntry, RecoveryList, RecoveryRecord};
pub use storage::{OpenedDocument, SavedDocument, TargetState};

pub use futureox_design_kernel::capacity::document_byte_limit;
pub(crate) use futureox_design_runtime::document_transport;
pub const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_RECOVERIES: usize = 16;
pub(crate) const MAX_PATH_BYTES: usize = 32 * 1024;

pub(crate) fn is_storage_full_io(error: &std::io::Error) -> bool {
    if error.kind() == std::io::ErrorKind::StorageFull {
        return true;
    }
    match error.raw_os_error() {
        #[cfg(unix)]
        Some(28) => true, // POSIX ENOSPC; Windows 28 is ERROR_OUT_OF_PAPER
        #[cfg(target_os = "macos")]
        Some(69) => true, // EDQUOT on macOS/BSD
        #[cfg(target_os = "linux")]
        Some(122) => true, // EDQUOT on Linux
        #[cfg(windows)]
        Some(39 | 112 | 129) => true, // ERROR_HANDLE_DISK_FULL | ERROR_DISK_FULL | ERROR_DISK_QUOTA_EXCEEDED
        _ => false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackendError {
    pub code: &'static str,
    pub message: String,
}

impl BackendError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        let mut message = message.into();
        if message.len() > 4096 {
            message.truncate(message.floor_char_boundary(4096));
            message.push('…');
        }
        Self { code, message }
    }

    pub(crate) fn io(context: &str, error: std::io::Error) -> Self {
        // A full volume is a storage failure, not an unknown I/O fault. The
        // desktop maps this code to the explicit "not written" notice.
        if is_storage_full_io(&error) {
            return Self::new(
                "WORKSPACE_STORAGE_FULL",
                format!(
                    "{context}. This change was not written and the last committed revision is unchanged: {error}"
                ),
            );
        }
        Self::new("IO_ERROR", format!("{context}: {error}"))
    }

    /// Machine-readable fault family so callers can distinguish storage exhaustion,
    /// CAS conflicts, permission denials, contention, migrations, and I/O errors.
    pub fn kind(&self) -> &'static str {
        match self.code {
            "WORKSPACE_STORAGE_FULL"
            | "SOURCE_STORAGE_FULL"
            | "WORKSPACE_FULL"
            | "RECOVERY_LIMIT"
            | "CATALOG_FULL"
            | "CATALOG_TOO_LARGE"
            | "PLUGIN_STORAGE_LIMIT" => "insufficient_storage",
            "WORKSPACE_CONFLICT" | "WORKSPACE_MUTATION_CONFLICT" | "CONFLICT" => "cas_conflict",
            "READ_ONLY" | "STALE_DIRECTORY" => "permission_denied",
            "WORKSPACE_BUSY" | "PLUGIN_STORAGE_BUSY" | "BUSY" => "busy",
            "WORKSPACE_MIGRATION" => "schema_migration",
            "WORKSPACE_FUTURE_SCHEMA" | "CATALOG_FUTURE_SCHEMA" => "unsupported_schema",
            "WORKSPACE_CORRUPT" | "CATALOG_CORRUPT" | "INVALID_RECOVERY" => "corrupt_storage",
            "WORKSPACE_WRITE_FAILED"
            | "SOURCE_WRITE_FAILED"
            | "IO_ERROR"
            | "WORKSPACE_ERROR"
            | "WORKSPACE_UNAVAILABLE"
            | "WORKSPACE_JOURNAL_UNAVAILABLE"
            | "CATALOG_ERROR"
            | "CATALOG_UNAVAILABLE"
            | "AUTOMATION_STORAGE_ERROR"
            | "PLUGIN_STORAGE_JOURNAL_UNAVAILABLE"
            | "PLUGIN_STORAGE_FAILED" => "io_error",
            "WORKSPACE_NOT_FOUND" | "NOT_FOUND" | "FONT_NOT_FOUND" => "not_found",
            "WORKSPACE_DELETED" => "deleted",
            futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE
            | futureox_design_foundation::error_codes::FRAME_TOO_LARGE
            | futureox_design_foundation::error_codes::DOCUMENT_RESOURCE_LIMIT
            | sketch_file::SKETCH_ARCHIVE_TOO_LARGE => "payload_too_large",
            "INVALID_REQUEST"
            | "INVALID_JSON"
            | "INVALID_DOCUMENT"
            | "INVALID_PATH"
            | "FONT_INVALID"
            | "PLUGIN_STORAGE_INVALID"
            | "UNKNOWN_METHOD" => "invalid_request",
            "CANCELLED" => "cancelled",
            _ => "operation_failed",
        }
    }

    /// HTTP-equivalent status code aligned with `kind()` for structured diagnostics.
    pub fn http_status(&self) -> u16 {
        match self.kind() {
            "insufficient_storage" => 507,
            "cas_conflict" | "deleted" => 409,
            "permission_denied" => 403,
            "busy" => 503,
            "not_found" => 404,
            "payload_too_large" => 413,
            "invalid_request" => 400,
            "unsupported_schema" => 422,
            "cancelled" => 408,
            _ => 500,
        }
    }

    /// True only when transient contention prevented execution and an identical
    /// request (preserving `mutationId` / `expectedRevision`) may be retried.
    pub fn retryable(&self) -> bool {
        matches!(self.code, "WORKSPACE_BUSY" | "PLUGIN_STORAGE_BUSY" | "BUSY")
    }

    /// Failed backend operations never claim durable persistence.
    pub fn persisted(&self) -> bool {
        false
    }
}

impl Serialize for BackendError {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut state = serializer.serialize_struct("BackendError", 6)?;
        state.serialize_field("code", &self.code)?;
        state.serialize_field("kind", &self.kind())?;
        state.serialize_field("httpStatus", &self.http_status())?;
        state.serialize_field("retryable", &self.retryable())?;
        state.serialize_field("persisted", &self.persisted())?;
        state.serialize_field("message", &self.message)?;
        state.end()
    }
}

impl std::fmt::Display for BackendError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for BackendError {}

pub type Result<T> = std::result::Result<T, BackendError>;

/// No network or renderer-provided arbitrary file access is exposed.
/// Optional SQLite workspace owns durable document revisions; the separate
/// catalog only indexes external portable files. Rust/WASM owns live editing.
/// A single instance processes requests in order. The root is chosen by main,
/// outside authored documents, and is never set by an RPC request.
pub struct Backend {
    recovery: recovery::RecoveryStore,
    catalog: Option<catalog::Catalog>,
    catalog_issue: Option<&'static str>,
    workspace: Option<workspace::WorkspaceStore>,
    workspace_issue: Option<&'static str>,
    plugin_storage: Option<plugin_storage::PluginStorage>,
    fonts: fonts::FontCatalog,
    sketch_sessions: sketch_session::Sessions,
    large_documents: large_document::Sessions,
    files: RwLock<file_session::FileSessions>,
}

fn file_sessions_poisoned() -> BackendError {
    BackendError::new("INTERNAL_ERROR", "File session lock state is unavailable")
}

impl Backend {
    pub fn new(recovery_dir: &Path) -> Result<Self> {
        Ok(Self {
            recovery: recovery::RecoveryStore::new(recovery_dir)?,
            catalog: None,
            catalog_issue: Some("NOT_INITIALIZED"),
            workspace: None,
            workspace_issue: Some("NOT_INITIALIZED"),
            plugin_storage: None,
            // The host-selected recovery directory is app-owned, so the font
            // metadata cache lives beside it. Only *.recovery.json files in
            // that directory are recovery records, so a cache file is inert.
            fonts: fonts::FontCatalog::system_with_cache(recovery_dir.join("font-catalog-v1.json")),
            sketch_sessions: sketch_session::Sessions::new(recovery_dir.to_path_buf()),
            large_documents: large_document::Sessions::new(recovery_dir.join("large-documents")),
            files: RwLock::new(file_session::FileSessions::new()),
        })
    }

    pub fn with_catalog(mut self, catalog: catalog::Catalog) -> Self {
        self.catalog = Some(catalog);
        self.catalog_issue = None;
        self
    }

    pub fn with_workspace(mut self, workspace: workspace::WorkspaceStore) -> Self {
        self.workspace = Some(workspace);
        self.workspace_issue = None;
        self
    }

    pub fn with_plugin_storage(mut self, store: plugin_storage::PluginStorage) -> Self {
        self.plugin_storage = Some(store);
        self
    }

    pub(crate) fn plugin_storage(&self) -> Result<&plugin_storage::PluginStorage> {
        self.plugin_storage.as_ref().ok_or_else(|| {
            BackendError::new("PLUGIN_STORAGE_FAILED", "Plugin storage is unavailable")
        })
    }

    pub fn with_workspace_unavailable(mut self, reason: &'static str) -> Self {
        self.workspace = None;
        self.workspace_issue = Some(match reason {
            "WORKSPACE_FUTURE_SCHEMA" => "WORKSPACE_FUTURE_SCHEMA",
            "WORKSPACE_CORRUPT" => "WORKSPACE_CORRUPT",
            "WORKSPACE_FULL" => "WORKSPACE_FULL",
            "WORKSPACE_STORAGE_FULL" => "WORKSPACE_STORAGE_FULL",
            "WORKSPACE_WRITE_FAILED" => "WORKSPACE_WRITE_FAILED",
            "WORKSPACE_MIGRATION" => "WORKSPACE_MIGRATION",
            "WORKSPACE_BUSY" => "WORKSPACE_BUSY",
            "WORKSPACE_JOURNAL_UNAVAILABLE" => "WORKSPACE_JOURNAL_UNAVAILABLE",
            _ => "WORKSPACE_ERROR",
        });
        self
    }

    pub(crate) fn workspace_unavailable(&self) -> BackendError {
        let reason = self.workspace_issue.unwrap_or("WORKSPACE_ERROR");
        if reason == "WORKSPACE_STORAGE_FULL" {
            return BackendError::new(
                reason,
                "Local workspace storage is full. Free space and reopen the workspace to recover the last committed revision. The database is retained.",
            );
        }
        if reason == "WORKSPACE_JOURNAL_UNAVAILABLE" {
            return workspace::journal_unavailable();
        }
        BackendError::new(
            "WORKSPACE_UNAVAILABLE",
            format!(
                "Local workspace unavailable ({reason}). Database retained; portable files and recovery remain available.",
            ),
        )
    }

    pub(crate) fn workspace(&self) -> Result<&workspace::WorkspaceStore> {
        self.workspace
            .as_ref()
            .ok_or_else(|| self.workspace_unavailable())
    }

    pub async fn close_stores(&self) {
        if let Some(store) = &self.plugin_storage {
            store.close().await;
        }
        if let Some(workspace) = &self.workspace {
            workspace.close().await;
        }
        if let Some(catalog) = &self.catalog {
            catalog.close().await;
        }
    }

    /// Metadata failure must not disable portable file or recovery operations.
    /// Keep only an allowlisted code, never a database/native-path diagnostic.
    pub fn with_catalog_unavailable(mut self, reason: &'static str) -> Self {
        self.catalog = None;
        self.catalog_issue = Some(match reason {
            "CATALOG_FUTURE_SCHEMA" => "CATALOG_FUTURE_SCHEMA",
            "CATALOG_CORRUPT" => "CATALOG_CORRUPT",
            "CATALOG_TOO_LARGE" => "CATALOG_TOO_LARGE",
            _ => "CATALOG_ERROR",
        });
        self
    }

    pub(crate) fn catalog_unavailable(&self) -> BackendError {
        BackendError::new(
            "CATALOG_UNAVAILABLE",
            format!(
                "Local catalog unavailable ({}). Portable files and recovery remain available; catalog data was not reset.",
                self.catalog_issue.unwrap_or("CATALOG_ERROR")
            ),
        )
    }

    pub(crate) fn catalog(&self) -> Result<&catalog::Catalog> {
        self.catalog
            .as_ref()
            .ok_or_else(|| self.catalog_unavailable())
    }

    pub fn open(&self, path: &Path) -> Result<OpenedDocument> {
        let opened = storage::open(path)?;
        let prepared = file_session::prepare_admit(&opened.path)?;
        self.files
            .write()
            .map_err(|_| file_sessions_poisoned())?
            .admit_prepared(opened, prepared)
    }

    pub fn open_raw(&self, path: &Path) -> Result<storage::OpenedRawDocument> {
        let opened = storage::open_raw(path)?;
        let prepared = file_session::prepare_admit(&opened.path)?;
        self.files
            .write()
            .map_err(|_| file_sessions_poisoned())?
            .admit_prepared_raw(opened, prepared)
    }

    pub fn file_write_gate(&self, path: &Path) -> Result<()> {
        let normalized = storage::document_path(path)?;
        self.files
            .read()
            .map_err(|_| file_sessions_poisoned())?
            .write_gate_normalized(&normalized)
    }

    /// Lock the save destination (including Save As / export copy targets) before
    /// writing, failing closed when another process already holds its lock.
    pub fn begin_file_save(&self, path: &Path) -> Result<Option<std::fs::File>> {
        let normalized = storage::document_path(path)?;
        self.files
            .write()
            .map_err(|_| file_sessions_poisoned())?
            .begin_save(&normalized)
    }

    pub fn note_file_saved(&self, path: &Path, hash: &str) -> Result<()> {
        let normalized = storage::document_path(path)?;
        let meta = storage::checked_metadata(&normalized)?;
        self.files
            .write()
            .map_err(|_| file_sessions_poisoned())?
            .note_saved_prepared(normalized, meta, hash)
    }

    pub fn note_file_saved_with_lock(
        &self,
        path: &Path,
        hash: &str,
        lock: Option<std::fs::File>,
    ) -> Result<()> {
        self.finish_file_save(path, hash, lock, false)
    }

    fn finish_file_save(
        &self,
        path: &Path,
        hash: &str,
        lock: Option<std::fs::File>,
        retain_handle: bool,
    ) -> Result<()> {
        let normalized = storage::document_path(path)?;
        let meta = storage::checked_metadata(&normalized)?;
        self.files
            .write()
            .map_err(|_| file_sessions_poisoned())?
            .note_saved_prepared_with_lock(normalized, meta, hash, lock, retain_handle)
    }

    pub fn release_file(&self, path: &Path) -> Result<()> {
        let normalized = storage::document_path(path)?;
        self.files
            .write()
            .map_err(|_| file_sessions_poisoned())?
            .release_normalized(&normalized);
        Ok(())
    }

    pub fn poll_file(&self, path: &Path) -> Result<file_session::FileAccess> {
        let prepared = file_session::prepare_poll(path)?;
        let snapshot = {
            let guard = self.files.read().map_err(|_| file_sessions_poisoned())?;
            guard.poll_read_only(&prepared)?
        };
        let snapshot = match snapshot {
            Some(snapshot) => snapshot,
            None => self
                .files
                .write()
                .map_err(|_| file_sessions_poisoned())?
                .poll_update(&prepared)?,
        };
        // Compute full-file SHA-256 (when metadata changed) completely outside
        // the `files` lock so large-file hashing never stalls other file gates.
        snapshot.finish(&prepared.path)
    }

    pub fn stat(&self, path: &Path) -> Result<TargetState> {
        storage::stat(path)
    }

    pub fn save(
        &self,
        path: &Path,
        document: &Value,
        expected_hash: Option<&str>,
    ) -> Result<SavedDocument> {
        let held_lock = self.begin_file_save(path)?;
        let saved = storage::save(path, document, expected_hash)?;
        self.note_file_saved_with_lock(&saved.path, &saved.hash, held_lock)?;
        Ok(saved)
    }

    pub fn recovery_write(
        &self,
        id: &str,
        document: &Value,
        source_path: Option<&str>,
        source_hash: Option<&str>,
    ) -> Result<RecoveryEntry> {
        self.recovery.write(id, document, source_path, source_hash)
    }

    pub fn recovery_list(&self) -> Result<RecoveryList> {
        self.recovery.list()
    }

    pub fn recovery_read(&self, id: &str) -> Result<RecoveryRecord> {
        self.recovery.read(id)
    }

    pub fn recovery_remove(&self, id: &str) -> Result<bool> {
        self.recovery.remove(id)
    }

    pub fn recovery_set_limit(&self, limit: usize) -> Result<usize> {
        if !(1..=64).contains(&limit) {
            return Err(BackendError::new(
                "INVALID_REQUEST",
                "Recovery snapshot limit must be between 1 and 64",
            ));
        }
        self.recovery.set_limit(limit);
        Ok(self.recovery.limit())
    }

    pub fn recovery_limit(&self) -> usize {
        self.recovery.limit()
    }
}

pub(crate) fn hash(bytes: &[u8]) -> String {
    futureox_design_kernel::native_accel::sha256_hex(bytes)
}

/// Digest persisted by pre-fix x86 SHA-NI builds (#2907/#3272). Only used to
/// accept existing records for read/migration; new metadata always uses `hash`.
pub(crate) fn legacy_hash(bytes: &[u8]) -> String {
    futureox_design_kernel::native_accel::legacy_sha256_hex(bytes)
}

/// True when `stored` matches either the canonical SHA-256 or the pre-fix x86
/// SHA-NI digest of `bytes`. Real content changes match neither.
pub(crate) fn hash_matches_or_legacy(bytes: &[u8], stored: &str) -> bool {
    hash(bytes) == stored || legacy_hash(bytes) == stored
}

pub(crate) fn unique_id() -> String {
    use std::{
        collections::hash_map::RandomState,
        hash::BuildHasher,
        sync::{
            LazyLock,
            atomic::{AtomicU64, Ordering},
        },
        time::SystemTime,
    };
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    static RANDOM: LazyLock<RandomState> = LazyLock::new(RandomState::new);
    let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    // A collision is harmless: create_new refuses it and never removes it. This
    // is a temporary-file name, not a renderer capability or security token.
    format!(
        "{pid}-{sequence}-{:016x}",
        RANDOM.hash_one((pid, sequence, SystemTime::now()))
    )
}

pub(crate) fn validate_hash(value: Option<&str>) -> Result<()> {
    if value.is_some_and(|s| s.len() != 64 || !s.bytes().all(|c| c.is_ascii_hexdigit())) {
        return Err(BackendError::new(
            "INVALID_REQUEST",
            "Expected a SHA-256 hexadecimal hash or null",
        ));
    }
    Ok(())
}

/// Opaque document node identities may be short native import keys (for
/// example "fig-1-2") as well as UUIDs. They are never resolved as paths:
/// bound length and reject traversal or non-identifier shapes fail closed.
pub(crate) fn valid_document_node_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value != "."
        && value != ".."
        && !value.contains("..")
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-'))
}

pub(crate) fn validate_parsed_document(document: &Document) -> Result<()> {
    use futureox_design_foundation::id::is_uuid_shaped as uuid;
    let mut pages = std::collections::HashSet::new();
    if !uuid(&document.id)
        || document.nodes.keys().any(|id| !valid_document_node_id(id))
        || document
            .pages
            .iter()
            .any(|page| !uuid(&page.id) || !pages.insert(&page.id))
    {
        return Err(BackendError::new(
            "INVALID_DOCUMENT",
            "Desktop documents require a UUID document ID, unique UUID page IDs and bounded node IDs",
        ));
    }
    document
        .validate()
        .map_err(|e| BackendError::new("INVALID_DOCUMENT", e))
}

pub(crate) fn validate_document(value: &Value) -> Result<()> {
    // Deserialize by reference; don't clone a potentially large JSON tree.
    let document = Document::deserialize(value)
        .map_err(|e| BackendError::new("INVALID_DOCUMENT", e.to_string()))?;
    validate_parsed_document(&document)
}

pub(crate) fn validate_document_str(raw: &str) -> Result<Document> {
    let document: Document = futureox_design_kernel::scene_store::parse_json_str(raw)
        .map_err(|e| BackendError::new("INVALID_DOCUMENT", e.to_string()))?;
    validate_parsed_document(&document)?;
    Ok(document)
}

/// Check the serialized byte budget while writing, rather than after allocating
/// an unbounded output. Preserve authored JSON fields that the kernel ignores.
pub(crate) fn document_bytes(value: &Value) -> Result<Vec<u8>> {
    let bytes = bounded_json(
        value,
        document_byte_limit(),
        futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
    )?;
    validate_document(value)?;
    Ok(bytes)
}

/// Same canonical JSON digest as document_bytes without retaining a second
/// copy of the serialized author snapshot.
pub(crate) fn document_digest(value: &Value) -> Result<String> {
    document_hash(
        value,
        futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
    )
}

pub(crate) fn document_digest_and_bytes(value: &Value) -> Result<(usize, String)> {
    let (bytes, digest) = bounded_json_hash(
        value,
        document_byte_limit(),
        futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
    )?;
    validate_document(value)?;
    Ok((bytes, digest))
}

/// Validate and hash a document within the exact byte budget without allocating
/// a discarded multi-megabyte JSON buffer.
pub(crate) fn document_hash(value: &Value, limit_code: &'static str) -> Result<String> {
    let (_, digest) = bounded_json_hash(value, document_byte_limit(), limit_code)?;
    validate_document(value)?;
    Ok(digest)
}

/// Compute the exact compact JSON serialized length of `value` using SIMD
/// plain-ASCII prefix scanning without copying bytes into a serialization buffer.
pub(crate) fn exact_json_value_len(
    value: &Value,
    limit: usize,
    code: &'static str,
) -> Result<usize> {
    struct NumLen(usize);
    impl Write for NumLen {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0 += buf.len();
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    fn add_str(s: &str, len: &mut usize, limit: usize) -> bool {
        let bytes = s.as_bytes();
        let base = bytes.len().saturating_add(2);
        if base > limit.saturating_sub(*len) {
            return false;
        }
        let mut extra = 0usize;
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] >= 0x20 && bytes[i] < 0x80 && bytes[i] != b'"' && bytes[i] != b'\\' {
                i += futureox_design_kernel::native_accel::json_plain_ascii_prefix(&bytes[i..]);
                if i >= bytes.len() {
                    break;
                }
            }
            let b = bytes[i];
            if b < 0x20 {
                extra += match b {
                    b'\x08' | b'\x09' | b'\x0a' | b'\x0c' | b'\x0d' => 1,
                    _ => 5,
                };
            } else if b == b'"' || b == b'\\' {
                extra += 1;
            }
            i += 1;
        }
        let total = base.saturating_add(extra);
        if total > limit.saturating_sub(*len) {
            return false;
        }
        *len += total;
        true
    }
    fn add_value(value: &Value, len: &mut usize, limit: usize) -> bool {
        match value {
            Value::Null | Value::Bool(true) => {
                if 4 > limit.saturating_sub(*len) {
                    return false;
                }
                *len += 4;
                true
            }
            Value::Bool(false) => {
                if 5 > limit.saturating_sub(*len) {
                    return false;
                }
                *len += 5;
                true
            }
            Value::Number(n) => {
                let mut c = NumLen(0);
                if serde_json::to_writer(&mut c, n).is_err() || c.0 > limit.saturating_sub(*len) {
                    return false;
                }
                *len += c.0;
                true
            }
            Value::String(s) => add_str(s, len, limit),
            Value::Array(items) => {
                let overhead = 2usize.saturating_add(items.len().saturating_sub(1));
                if overhead > limit.saturating_sub(*len) {
                    return false;
                }
                *len += overhead;
                for item in items {
                    if !add_value(item, len, limit) {
                        return false;
                    }
                }
                true
            }
            Value::Object(map) => {
                let overhead = 2usize
                    .saturating_add(map.len().saturating_sub(1))
                    .saturating_add(map.len());
                if overhead > limit.saturating_sub(*len) {
                    return false;
                }
                *len += overhead;
                for (k, v) in map {
                    if !add_str(k, len, limit) || !add_value(v, len, limit) {
                        return false;
                    }
                }
                true
            }
        }
    }
    let mut len = 0usize;
    if !add_value(value, &mut len, limit) {
        return Err(BackendError::new(code, "JSON byte limit exceeded"));
    }
    Ok(len)
}

pub(crate) fn count_bounded_json(
    value: &impl Serialize,
    limit: usize,
    code: &'static str,
) -> Result<usize> {
    struct CountWriter {
        len: usize,
        limit: usize,
        exceeded: bool,
    }
    impl Write for CountWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            if buf.len() > self.limit.saturating_sub(self.len) {
                self.exceeded = true;
                return Err(std::io::Error::other("JSON byte limit exceeded"));
            }
            self.len += buf.len();
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut writer = CountWriter {
        len: 0,
        limit,
        exceeded: false,
    };
    let ser_res = {
        let mut buffered = std::io::BufWriter::with_capacity(16 * 1024, &mut writer);
        serde_json::to_writer(&mut buffered, value)
            .map_err(std::io::Error::other)
            .and_then(|()| buffered.flush())
    };
    if let Err(error) = ser_res {
        return Err(BackendError::new(
            if writer.exceeded {
                code
            } else {
                "INVALID_DOCUMENT"
            },
            error.to_string(),
        ));
    }
    Ok(writer.len)
}

pub(crate) fn bounded_json_hash(
    value: &impl Serialize,
    limit: usize,
    code: &'static str,
) -> Result<(usize, String)> {
    struct HashLimitWriter {
        len: usize,
        limit: usize,
        exceeded: bool,
        hasher: futureox_design_kernel::native_accel::Sha256Stream,
    }
    impl Write for HashLimitWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            if buf.len() > self.limit.saturating_sub(self.len) {
                self.exceeded = true;
                return Err(std::io::Error::other("JSON byte limit exceeded"));
            }
            self.len += buf.len();
            self.hasher.update(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut writer = HashLimitWriter {
        len: 0,
        limit,
        exceeded: false,
        hasher: futureox_design_kernel::native_accel::Sha256Stream::new(),
    };
    let ser_res = {
        let mut buffered = std::io::BufWriter::with_capacity(16 * 1024, &mut writer);
        serde_json::to_writer(&mut buffered, value)
            .map_err(std::io::Error::other)
            .and_then(|()| buffered.flush())
    };
    if let Err(error) = ser_res {
        return Err(BackendError::new(
            if writer.exceeded {
                code
            } else {
                "INVALID_DOCUMENT"
            },
            error.to_string(),
        ));
    }
    Ok((writer.len, digest_hex(&writer.hasher.finalize()[..])))
}

struct BoundedWriter {
    bytes: Vec<u8>,
    limit: usize,
    exceeded: bool,
}
impl BoundedWriter {
    fn new(limit: usize, capacity: usize) -> Self {
        Self {
            bytes: Vec::with_capacity(capacity),
            limit,
            exceeded: false,
        }
    }
}
impl Write for BoundedWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if buf.len() > self.limit.saturating_sub(self.bytes.len()) {
            self.exceeded = true;
            return Err(std::io::Error::other("JSON byte limit exceeded"));
        }
        if self.bytes.capacity().saturating_sub(self.bytes.len()) < buf.len() {
            let target_extra = self.bytes.len().max(16 * 1024).max(buf.len());
            let clamped_extra = target_extra.min(self.limit.saturating_sub(self.bytes.len()));
            self.bytes
                .try_reserve(clamped_extra)
                .map_err(|_| std::io::Error::other("Document allocation failed"))?;
        }
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

pub(crate) fn bounded_json(
    value: &impl Serialize,
    limit: usize,
    code: &'static str,
) -> Result<Vec<u8>> {
    let mut writer = BoundedWriter::new(limit, 0);
    let ser_res = {
        let mut buffered = std::io::BufWriter::with_capacity(16 * 1024, &mut writer);
        serde_json::to_writer(&mut buffered, value)
            .map_err(std::io::Error::other)
            .and_then(|()| buffered.flush())
    };
    if let Err(error) = ser_res {
        return Err(BackendError::new(
            if writer.exceeded {
                code
            } else {
                "INVALID_DOCUMENT"
            },
            error.to_string(),
        ));
    }
    Ok(writer.bytes)
}

/// Serialize a framed JSON envelope once, hashing the exact embedded value
/// bytes and enforcing separate embedded and total byte limits.
#[cfg(test)]
pub(crate) fn bounded_json_framed_with_hash(
    prefix: &[u8],
    value: &impl Serialize,
    suffix: &[u8],
    embedded_limit: usize,
    limit: usize,
    code: &'static str,
) -> Result<(Vec<u8>, String, usize)> {
    if prefix.len() > limit {
        return Err(BackendError::new(code, "JSON byte limit exceeded"));
    }
    let mut writer = BoundedWriter::new(limit, prefix.len().min(limit));
    writer.bytes.extend_from_slice(prefix);
    let embedded_start = writer.bytes.len();
    let ser_res = {
        let mut buffered = std::io::BufWriter::with_capacity(16 * 1024, &mut writer);
        serde_json::to_writer(&mut buffered, value)
            .map_err(std::io::Error::other)
            .and_then(|()| buffered.flush())
    };
    if let Err(error) = ser_res {
        return Err(BackendError::new(
            if writer.exceeded {
                code
            } else {
                "INVALID_DOCUMENT"
            },
            error.to_string(),
        ));
    }
    let embedded_end = writer.bytes.len();
    let embedded_len = embedded_end - embedded_start;
    if embedded_len > embedded_limit {
        return Err(BackendError::new(code, "JSON byte limit exceeded"));
    }
    writer.write_all(suffix).map_err(|error| {
        BackendError::new(
            if writer.exceeded {
                code
            } else {
                "INVALID_DOCUMENT"
            },
            error.to_string(),
        )
    })?;
    let digest = digest_hex(&futureox_design_kernel::native_accel::sha256_digest(
        &writer.bytes[embedded_start..embedded_end],
    ));
    Ok((writer.bytes, digest, embedded_len))
}

#[cfg(test)]
mod lock_safety_tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;

    fn sample_doc(name: &str) -> Value {
        json!({
            "schemaVersion": 6,
            "id": "10000000-0000-0000-0000-000000000001",
            "name": name,
            "pages": [{
                "id": "10000000-0000-0000-0000-000000000002",
                "name": "Page",
                "background": "#ffffff",
                "children": []
            }],
            "nodes": {}
        })
    }

    #[test]
    fn poisoned_file_sessions_lock_fails_closed_across_all_operations() {
        let root = std::env::temp_dir().join(format!("fo-files-poison-{}", unique_id()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let backend = Arc::new(Backend::new(&root.join("recovery")).unwrap());
        let path = root.join("doc.fd");
        backend.save(&path, &sample_doc("initial"), None).unwrap();
        backend.open(&path).unwrap();

        let poison_target = Arc::clone(&backend);
        let _ = std::thread::spawn(move || {
            let _guard = poison_target.files.write().unwrap();
            panic!("inject file_sessions lock poison");
        })
        .join();

        assert_eq!(
            backend.file_write_gate(&path).unwrap_err().code,
            "INTERNAL_ERROR"
        );
        assert_eq!(backend.poll_file(&path).unwrap_err().code, "INTERNAL_ERROR");
        assert_eq!(
            backend
                .note_file_saved(&path, &"0".repeat(64))
                .unwrap_err()
                .code,
            "INTERNAL_ERROR"
        );
        assert_eq!(
            backend.release_file(&path).unwrap_err().code,
            "INTERNAL_ERROR"
        );
        assert_eq!(backend.open(&path).unwrap_err().code, "INTERNAL_ERROR");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn externally_locked_save_as_target_fails_closed_without_overwrite() {
        use fs2::FileExt;
        use std::fs::OpenOptions;
        let root = std::env::temp_dir().join(format!("fo-files-locked-save-{}", unique_id()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let backend = Backend::new(&root.join("recovery")).unwrap();
        let path = root.join("target.fd");
        std::fs::write(&path, b"original-bytes").unwrap();
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join(".target.fd.futureox-lock"))
            .unwrap();
        lock.try_lock_exclusive().unwrap();
        let error = backend
            .save(&path, &sample_doc("overwrite"), None)
            .unwrap_err();
        assert_eq!(error.code, "FILE_LOCKED");
        assert_eq!(std::fs::read(&path).unwrap(), b"original-bytes");
        lock.unlock().unwrap();
        drop(lock);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn concurrent_file_write_gate_and_poll_stay_consistent_across_threads() {
        let root = std::env::temp_dir().join(format!("fo-files-conc-{}", unique_id()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let backend = Arc::new(Backend::new(&root.join("recovery")).unwrap());
        let path_a = root.join("a.fd");
        let path_b = root.join("b.fd");
        backend.save(&path_a, &sample_doc("a"), None).unwrap();
        backend.save(&path_b, &sample_doc("b"), None).unwrap();
        backend.open(&path_a).unwrap();
        backend.open(&path_b).unwrap();

        // Externally modify `a.fd` so polling `a.fd` triggers full-file hashing
        // outside the `files` lock while another thread polls/gates `b.fd`.
        let modified = serde_json::to_vec(&sample_doc("a-modified-externally")).unwrap();
        std::fs::write(&path_a, modified).unwrap();

        std::thread::scope(|s| {
            let ba = Arc::clone(&backend);
            let pa = path_a.clone();
            let h1 = s.spawn(move || {
                let access = ba.poll_file(&pa).unwrap();
                assert!(access.changed);
                assert!(!access.readonly);
            });
            let bb = Arc::clone(&backend);
            let pb = path_b.clone();
            let h2 = s.spawn(move || {
                for _ in 0..50 {
                    bb.file_write_gate(&pb).unwrap();
                    let access = bb.poll_file(&pb).unwrap();
                    assert!(!access.changed);
                    assert!(!access.readonly);
                }
            });
            h1.join().unwrap();
            h2.join().unwrap();
        });
        let _ = std::fs::remove_dir_all(&root);
    }
}
