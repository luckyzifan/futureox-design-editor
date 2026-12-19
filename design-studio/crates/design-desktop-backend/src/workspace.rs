//! The desktop's durable document store. Editing remains in Rust/WASM; one
//! SQLite transaction publishes a validated snapshot, revision and retry receipt.
use crate::workspace_snapshot::Kind as AssetKind;
use crate::{
    BackendError, MAX_PATH_BYTES, Result, document_digest, document_digest_and_bytes,
    document_hash, hash,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{
    Row, Sqlite, SqlitePool, Transaction,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::Mutex as AsyncMutex;

#[path = "workspace_reserve.rs"]
mod reserve;

pub const SCHEMA_VERSION: i64 = 8;
pub const MAX_DOCUMENTS: i64 = 10_000;
/// Host-owned default retention cap for automatic (non-milestone) revisions per document.
pub const MAX_AUTO_REVISIONS: i64 = 50;
/// Host-owned upper bound for named milestone revisions preserved per document.
pub const MAX_MILESTONE_REVISIONS: i64 = 100;
const MAX_AUTO_REVISIONS_CEILING: i64 = 1_000;
const MAX_MILESTONE_REVISIONS_CEILING: i64 = 500;
const MAX_REVISION: i64 = 9_007_199_254_740_991;
const HISTORY_PAGE: i64 = 1000;
const FIRST_REVISIONS: &str = "SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted,m.title AS milestone_title,m.note AS milestone_note FROM revisions r LEFT JOIN revision_milestones m ON m.document_id=r.document_id AND m.revision=r.revision WHERE r.document_id=? ORDER BY r.revision DESC LIMIT ?";
const EARLIER_REVISIONS: &str = "SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted,m.title AS milestone_title,m.note AS milestone_note FROM revisions r LEFT JOIN revision_milestones m ON m.document_id=r.document_id AND m.revision=r.revision WHERE r.document_id=? AND r.revision<? ORDER BY r.revision DESC LIMIT ?";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetentionPolicy {
    pub max_auto_revisions: i64,
    pub max_milestone_revisions: i64,
}

impl Default for RetentionPolicy {
    fn default() -> Self {
        Self {
            max_auto_revisions: MAX_AUTO_REVISIONS,
            max_milestone_revisions: MAX_MILESTONE_REVISIONS,
        }
    }
}

impl RetentionPolicy {
    pub fn validate(self) -> Result<Self> {
        if !(1..=MAX_AUTO_REVISIONS_CEILING).contains(&self.max_auto_revisions)
            || !(1..=MAX_MILESTONE_REVISIONS_CEILING).contains(&self.max_milestone_revisions)
        {
            return Err(invalid("Invalid workspace revision retention policy"));
        }
        Ok(self)
    }
}
// Optional, store-local metadata only. Never retain document snapshot BLOBs.
const MAX_HEADS_CACHE_BYTES: usize = 4 * 1024 * 1024;
// Single-slot active delta base cache; validated against live SQLite head metadata
// before reuse and cleared on full commit, trash, restore, or close.
const MAX_DELTA_HEAD_CACHE_BYTES: usize = 128 * 1024 * 1024;
/// Live local window presence expires after this long without an observe poll.
const PRESENCE_TTL_MS: i64 = 15_000;
/// Unchanged idle polls coalesce their durable heartbeat inside this interval.
const PRESENCE_REFRESH_MS: i64 = 5_000;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceDelta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema_version: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<Vec<Value>>,
    pub nodes: BTreeMap<String, NodeDelta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upserted_nodes: Option<BTreeMap<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_nodes: Option<Vec<String>>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NodeDelta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    transform: Option<[f64; 6]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    opacity: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    children: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    locked: Option<bool>,
}
impl WorkspaceDelta {
    fn apply(&self, document: &mut Value) -> Result<()> {
        let upserted_len = self.upserted_nodes.as_ref().map_or(0, BTreeMap::len);
        let deleted_len = self.deleted_nodes.as_ref().map_or(0, Vec::len);
        let total_node_ops = self
            .nodes
            .len()
            .saturating_add(upserted_len)
            .saturating_add(deleted_len);
        let empty = self.name.is_none()
            && self.schema_version.is_none()
            && self.pages.is_none()
            && total_node_ops == 0;
        if total_node_ops > 512 || empty {
            return Err(invalid("Invalid workspace delta"));
        }
        if let Some(name) = &self.name {
            document["name"] = json!(name);
        }
        if let Some(schema_version) = self.schema_version {
            document["schemaVersion"] = json!(schema_version);
        }
        if let Some(pages) = &self.pages {
            document["pages"] = Value::Array(pages.clone());
        }
        let nodes = document
            .get_mut("nodes")
            .and_then(Value::as_object_mut)
            .ok_or_else(|| corrupt("Missing workspace nodes"))?;
        if let Some(deleted) = &self.deleted_nodes {
            for id in deleted {
                if nodes.remove(id).is_none() {
                    return Err(invalid("Workspace delta deleted node missing"));
                }
            }
        }
        if let Some(upserted) = &self.upserted_nodes {
            for (id, next_node) in upserted {
                if !next_node.is_object()
                    || next_node.get("id").and_then(Value::as_str) != Some(id.as_str())
                {
                    return Err(invalid("Invalid workspace delta upserted node"));
                }
                nodes.insert(id.clone(), next_node.clone());
            }
        }
        for (id, delta) in &self.nodes {
            let node = nodes
                .get_mut(id)
                .and_then(Value::as_object_mut)
                .ok_or_else(|| invalid("Workspace delta node missing"))?;
            if let Some(name) = &delta.name {
                node.insert("name".into(), json!(name));
            }
            if let Some(transform) = delta.transform {
                node.insert("transform".into(), json!(transform));
            }
            if let Some(opacity) = delta.opacity {
                node.insert("opacity".into(), json!(opacity));
            }
            if let Some(visible) = delta.visible {
                node.insert("visible".into(), json!(visible));
            }
            if let Some(children) = &delta.children {
                node.insert("children".into(), json!(children));
            }
            if let Some(width) = delta.width {
                node.insert("width".into(), json!(width));
            }
            if let Some(height) = delta.height {
                node.insert("height".into(), json!(height));
            }
            if let Some(locked) = delta.locked {
                node.insert("locked".into(), json!(locked));
            }
        }
        Ok(())
    }
}

struct StagedRevision {
    id: String,
    name: String,
    digest: String,
    snapshot: crate::workspace_snapshot::Encoded,
}
impl StagedRevision {
    fn new(document: &Value, digest: String) -> Result<Self> {
        #[cfg(test)]
        lifetime_tests::before_encode(document);
        Ok(Self {
            id: document["id"]
                .as_str()
                .ok_or_else(|| invalid("Missing document ID"))?
                .into(),
            name: document["name"]
                .as_str()
                .ok_or_else(|| invalid("Missing document name"))?
                .into(),
            digest,
            snapshot: crate::workspace_snapshot::encode(document)?,
        })
    }
    fn from_owned(document: Value, digest: String) -> Result<Self> {
        #[cfg(test)]
        lifetime_tests::before_encode(&document);
        let id = document["id"]
            .as_str()
            .ok_or_else(|| invalid("Missing document ID"))?
            .into();
        let name = document["name"]
            .as_str()
            .ok_or_else(|| invalid("Missing document name"))?
            .into();
        Ok(Self {
            id,
            name,
            digest,
            snapshot: crate::workspace_snapshot::encode_owned_with_known(
                document,
                &BTreeMap::new(),
                |_| false,
            )?,
        })
    }
    fn from_in_place_with_known(
        document: &mut Value,
        digest: String,
        known_pointers: &BTreeMap<String, (String, AssetKind)>,
        verified_assets: &BTreeSet<(String, AssetKind)>,
        can_reuse_pointer: impl Fn(&str) -> bool,
    ) -> Result<(Self, BTreeMap<String, (String, AssetKind)>)> {
        let id = document["id"]
            .as_str()
            .ok_or_else(|| invalid("Missing document ID"))?
            .into();
        let name = document["name"]
            .as_str()
            .ok_or_else(|| invalid("Missing document name"))?
            .into();
        let (snapshot, next_pointers) = crate::workspace_snapshot::encode_in_place_with_known(
            document,
            known_pointers,
            verified_assets,
            can_reuse_pointer,
        )?;
        Ok((
            Self {
                id,
                name,
                digest,
                snapshot,
            },
            next_pointers,
        ))
    }
}

fn sqlite_result_code(error: &sqlx::Error) -> Option<i32> {
    error
        .as_database_error()
        .and_then(|e| e.code())
        .and_then(|code| code.parse::<i32>().ok())
}
fn sqlite_primary(error: &sqlx::Error) -> Option<i32> {
    // SQLite extended result codes retain the primary code in the low byte.
    sqlite_result_code(error).map(|code| code & 0xff)
}
fn preflight_connect(error: sqlx::Error) -> BackendError {
    // A read-only directory is SQLITE_READONLY_DIRECTORY (1544), whose primary
    // code is still 8. That is a refused open, not a damaged database. A
    // read-only mount can report SQLITE_CANTOPEN (14). A missing or unwritable
    // WAL shared-memory file can report SQLITE_IOERR_SHMOPEN or SHMSIZE.
    const SQLITE_IOERR_SHMOPEN: i32 = 4618;
    const SQLITE_IOERR_SHMSIZE: i32 = 4874;
    match sqlite_result_code(&error) {
        Some(SQLITE_IOERR_SHMOPEN | SQLITE_IOERR_SHMSIZE) => workspace_open_rejected(error),
        Some(code) if matches!(code & 0xff, 8 | 13) => db(error),
        Some(code) if code & 0xff == 14 => workspace_open_rejected(error),
        _ => corrupt(&error.to_string()),
    }
}
fn workspace_open_rejected(error: sqlx::Error) -> BackendError {
    BackendError::new(
        "WORKSPACE_WRITE_FAILED",
        format!(
            "Local document storage could not be opened; this change was not written and the last committed revision is unchanged: {error}"
        ),
    )
}
fn db(error: sqlx::Error) -> BackendError {
    // Contention is retryable; preserve the same mutationId after an uncertain
    // response so a committed receipt is replayed instead of duplicating edits.
    // SQLITE_FULL proves the statement rolled back, so it is not that uncertainty.
    let primary = sqlite_primary(&error);
    let (code, message) = if matches!(&error, sqlx::Error::PoolTimedOut)
        || matches!(primary, Some(5 | 6))
    {
        (
            "WORKSPACE_BUSY",
            format!("Local document transaction failed: {error}"),
        )
    } else if primary == Some(13) {
        (
            "WORKSPACE_STORAGE_FULL",
            format!(
                "Local document storage is full; this change was not written and the last committed revision is unchanged: {error}"
            ),
        )
    } else if matches!(primary, Some(8 | 14)) {
        // A readonly or unopenable write target is a known rejection. Generic
        // I/O errors keep the existing outcome-reconciliation path.
        (
            "WORKSPACE_WRITE_FAILED",
            format!(
                "Local document storage could not be written; this change was not written and the last committed revision is unchanged: {error}"
            ),
        )
    } else {
        (
            "WORKSPACE_ERROR",
            format!("Local document transaction failed: {error}"),
        )
    };
    BackendError::new(code, message)
}
/// The reopen reserve, checkpoint, and read-only replay all assume committed
/// frames sit in a WAL, so a volume that refuses WAL is refused explicitly
/// rather than run in rollback-journal mode with different recovery rules.
pub(crate) fn journal_unavailable() -> BackendError {
    BackendError::new(
        "WORKSPACE_JOURNAL_UNAVAILABLE",
        "This location cannot provide the write-ahead journal the local document library requires. Move the library to a local disk and reopen it.",
    )
}
/// Read-side performance pragmas applied to every pooled connection. A bounded
/// 256 MiB memory map lets SQLite serve hot pages without a read syscall per
/// page, and an in-memory temp store keeps sort/scratch work off disk. Neither
/// changes durability: `synchronous=FULL` and the WAL remain authoritative.
async fn performance_pragmas(
    connection: &mut sqlx::SqliteConnection,
) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("PRAGMA mmap_size=268435456")
        .execute(&mut *connection)
        .await?;
    sqlx::query("PRAGMA temp_store=MEMORY")
        .execute(&mut *connection)
        .await?;
    Ok(())
}
fn migration_failure(error: BackendError) -> BackendError {
    match error.code {
        "WORKSPACE_STORAGE_FULL"
        | "WORKSPACE_WRITE_FAILED"
        | "WORKSPACE_BUSY"
        | "WORKSPACE_FUTURE_SCHEMA"
        | "WORKSPACE_MIGRATION" => error,
        _ => BackendError::new(
            "WORKSPACE_MIGRATION",
            format!(
                "Workspace upgrade did not finish; the previous schema and documents are unchanged. {}",
                error.message
            ),
        ),
    }
}
fn migration_step(error: sqlx::Error) -> BackendError {
    migration_failure(db(error))
}
fn invalid(message: &str) -> BackendError {
    BackendError::new("INVALID_REQUEST", message)
}
fn is_read_only_fs_error(error: &std::io::Error) -> bool {
    #[cfg(unix)]
    {
        // EROFS; Windows raw code 30 is ERROR_BAD_UNIT, not a read-only filesystem.
        error.raw_os_error() == Some(30)
    }
    #[cfg(not(unix))]
    {
        let _ = error;
        false
    }
}
fn corrupt(message: &str) -> BackendError {
    BackendError::new("WORKSPACE_CORRUPT", message)
}
fn not_found() -> BackendError {
    BackendError::new(
        "WORKSPACE_NOT_FOUND",
        "Local document or revision does not exist",
    )
}
fn no_reopen_reserve() -> BackendError {
    BackendError::new(
        "WORKSPACE_STORAGE_FULL",
        "Local document storage has no reopen reserve; this change was not written and the last committed revision is unchanged",
    )
}
fn reserve_poisoned() -> BackendError {
    BackendError::new(
        "WORKSPACE_ERROR",
        "Reopen reserve lock failed; this change was not written and the last committed revision is unchanged",
    )
}
fn conflict() -> BackendError {
    BackendError::new(
        "WORKSPACE_CONFLICT",
        "The local document changed. Keep the current edits and reopen or save a copy.",
    )
}
fn validate_id(id: &str) -> Result<()> {
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
    {
        return Err(invalid("Document ID must be a UUID"));
    }
    Ok(())
}
fn validate_mutation(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err(invalid(
            "mutationId must contain 1–128 ASCII letters, digits, hyphens or underscores",
        ));
    }
    Ok(())
}
fn validate_revision(revision: i64) -> Result<()> {
    if !(1..=MAX_REVISION).contains(&revision) {
        return Err(invalid(
            "Revision must be a positive JavaScript-safe integer",
        ));
    }
    Ok(())
}
fn now() -> Result<i64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| BackendError::new("IO_ERROR", "System clock is before the Unix epoch"))?
        .as_millis()
        .try_into()
        .map_err(|_| BackendError::new("IO_ERROR", "System clock is out of range"))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub name: String,
    pub revision: i64,
    pub hash: String,
    pub updated_at: i64,
    pub deleted: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RevisionEntry {
    #[serde(flatten)]
    pub entry: Entry,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub milestone_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub milestone_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_milestone: Option<bool>,
}
#[derive(Debug, Serialize)]
pub struct Opened {
    #[serde(flatten)]
    pub entry: Entry,
    pub document: Value,
}
fn entry(row: &sqlx::sqlite::SqliteRow) -> Result<Entry> {
    Ok(Entry {
        id: row.try_get("document_id").map_err(db)?,
        name: row.try_get("name").map_err(db)?,
        revision: row.try_get("revision").map_err(db)?,
        hash: row.try_get("hash").map_err(db)?,
        updated_at: row.try_get("updated_at").map_err(db)?,
        deleted: row.try_get("deleted").map_err(db)?,
    })
}
fn revision_entry(row: &sqlx::sqlite::SqliteRow) -> Result<RevisionEntry> {
    let base = entry(row)?;
    let milestone_title: Option<String> = row.try_get("milestone_title").map_err(db)?;
    let milestone_note: Option<String> = row.try_get("milestone_note").map_err(db)?;
    let is_milestone = milestone_title.is_some().then_some(true);
    let milestone_note = milestone_note.filter(|note| !note.is_empty());
    Ok(RevisionEntry {
        entry: base,
        milestone_title,
        milestone_note,
        is_milestone,
    })
}
fn validate_milestone_fields(title: &str, note: Option<&str>) -> Result<(String, String)> {
    let trimmed_title = title.trim();
    if trimmed_title.chars().count() > 200 {
        return Err(invalid("Milestone title must be at most 200 characters"));
    }
    let trimmed_note = note.unwrap_or("").trim();
    if trimmed_note.chars().count() > 2000 {
        return Err(invalid("Milestone note must be at most 2000 characters"));
    }
    Ok((trimmed_title.to_owned(), trimmed_note.to_owned()))
}
async fn opened(
    connection: &mut sqlx::SqliteConnection,
    row: &sqlx::sqlite::SqliteRow,
) -> Result<Opened> {
    opened_with_assets(connection, row).await.map(|(o, _)| o)
}

async fn opened_with_assets(
    connection: &mut sqlx::SqliteConnection,
    row: &sqlx::sqlite::SqliteRow,
) -> Result<(Opened, BTreeSet<(String, AssetKind)>)> {
    let entry = entry(row)?;
    let bytes: Option<Vec<u8>> = row.try_get("snapshot").map_err(db)?;
    let bytes = bytes.ok_or_else(|| {
        BackendError::new(
            futureox_design_foundation::error_codes::DOCUMENT_RESOURCE_LIMIT,
            "Snapshot exceeds this session's working-memory allowance; stored bytes retained",
        )
    })?;
    let encoding: i64 = row.try_get("encoding").map_err(db)?;
    let (document, verified_assets) = crate::workspace_snapshot::decode_with_verified_assets(
        connection,
        &bytes,
        encoding,
        &entry.id,
        entry.revision,
    )
    .await?;
    // Canonical re-hash + Document::deserialize validation run on the blocking
    // pool, off the SQLite driver thread. The owned tree moves in and back out.
    let (document, restored_hash) = tokio::task::spawn_blocking(move || {
        let restored_hash = document_hash(&document, "WORKSPACE_CORRUPT");
        (document, restored_hash)
    })
    .await
    .map_err(|_| corrupt("Document snapshot failed validation; stored bytes retained"))?;
    let restored_hash = restored_hash
        .map_err(|_| corrupt("Document snapshot failed validation; stored bytes retained"))?;
    if restored_hash != entry.hash {
        return Err(corrupt(
            "Document snapshot hash/size mismatch; stored bytes retained",
        ));
    }
    if document["id"].as_str() != Some(entry.id.as_str())
        || document["name"].as_str() != Some(entry.name.as_str())
    {
        return Err(corrupt(
            "Document snapshot metadata mismatch; stored bytes retained",
        ));
    }
    Ok((Opened { entry, document }, verified_assets))
}

async fn opened_for_delta(
    connection: &mut sqlx::SqliteConnection,
    row: &sqlx::sqlite::SqliteRow,
) -> Result<(
    Opened,
    BTreeSet<(String, AssetKind)>,
    BTreeMap<String, (String, AssetKind)>,
)> {
    let entry = entry(row)?;
    let bytes: Option<Vec<u8>> = row.try_get("snapshot").map_err(db)?;
    let bytes = bytes.ok_or_else(|| {
        BackendError::new(
            futureox_design_foundation::error_codes::DOCUMENT_RESOURCE_LIMIT,
            "Snapshot exceeds this session's working-memory allowance; stored bytes retained",
        )
    })?;
    let encoding: i64 = row.try_get("encoding").map_err(db)?;
    let (document, verified_assets, pointer_assets) =
        crate::workspace_snapshot::decode_with_pointer_assets(
            connection,
            &bytes,
            encoding,
            &entry.id,
            entry.revision,
        )
        .await?;
    let (document, restored_hash) = tokio::task::spawn_blocking(move || {
        let restored_hash =
            crate::bounded_json_hash(&document, crate::document_byte_limit(), "WORKSPACE_CORRUPT");
        (document, restored_hash)
    })
    .await
    .map_err(|_| corrupt("Document snapshot failed validation; stored bytes retained"))?;
    let (_, restored_hash) = restored_hash
        .map_err(|_| corrupt("Document snapshot failed validation; stored bytes retained"))?;
    if restored_hash != entry.hash {
        return Err(corrupt(
            "Document snapshot hash/size mismatch; stored bytes retained",
        ));
    }
    if document["id"].as_str() != Some(entry.id.as_str())
        || document["name"].as_str() != Some(entry.name.as_str())
    {
        return Err(corrupt(
            "Document snapshot metadata mismatch; stored bytes retained",
        ));
    }
    Ok((Opened { entry, document }, verified_assets, pointer_assets))
}

pub(crate) fn prepare_database_file(path: &Path) -> Result<()> {
    if !path.is_absolute() || path.as_os_str().len() > MAX_PATH_BYTES {
        return Err(invalid(
            "Workspace requires a bounded absolute app-owned path",
        ));
    }
    let parent = path
        .parent()
        .ok_or_else(|| invalid("Workspace parent is missing"))?;
    if !crate::workspace_path::is_canonical_directory(parent)
        .map_err(|e| BackendError::io("Cannot resolve workspace parent", e))?
    {
        return Err(invalid("Workspace parent must be a canonical directory"));
    }
    // SQLite may create journal/WAL files; never follow pre-existing leaf links.
    for candidate in [
        path.to_path_buf(),
        path.with_file_name(format!(
            "{}-wal",
            path.file_name().unwrap().to_string_lossy()
        )),
        path.with_file_name(format!(
            "{}-shm",
            path.file_name().unwrap().to_string_lossy()
        )),
        path.with_file_name(format!(
            "{}-journal",
            path.file_name().unwrap().to_string_lossy()
        )),
    ] {
        match fs::symlink_metadata(&candidate) {
            Ok(metadata) if !metadata.is_file() || metadata.file_type().is_symlink() => {
                return Err(invalid(
                    "Workspace database and journals must be regular files",
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(BackendError::io("Cannot inspect workspace file", error)),
        }
    }
    let mut create = fs::OpenOptions::new();
    create.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        create.mode(0o600);
    }
    let write_denied = |context: &str, error: std::io::Error| {
        if matches!(
            error.kind(),
            std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem
        ) || is_read_only_fs_error(&error)
        {
            BackendError::new(
                "WORKSPACE_WRITE_FAILED",
                format!(
                    "{context}; this change was not written and the last committed revision is unchanged: {error}"
                ),
            )
        } else {
            BackendError::io(context, error)
        }
    };
    match create.open(path) {
        Ok(file) => {
            file.sync_all()
                .map_err(|e| write_denied("Cannot sync workspace file", e))?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(write_denied("Cannot create private workspace", error)),
    }
    Ok(())
}

/// True only when a crashed writer left a hot rollback journal or an unindexed
/// WAL (`-wal` without `-shm`) and the main database header is not an unrelated
/// or future-schema file. Allowing a writable preflight in that narrow case
/// lets SQLite roll back the hot journal or rebuild `-shm` instead of failing
/// permanently under `SQLITE_OPEN_READONLY`.
fn needs_writable_journal_recovery(path: &Path) -> Result<bool> {
    const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
    const ROLLBACK_JOURNAL_MAGIC: [u8; 8] = [0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7];
    let file_name = match path.file_name() {
        Some(name) => name.to_string_lossy(),
        None => return Ok(false),
    };
    let journal = path.with_file_name(format!("{file_name}-journal"));
    let wal = path.with_file_name(format!("{file_name}-wal"));
    let shm = path.with_file_name(format!("{file_name}-shm"));
    let has_journal = fs::symlink_metadata(&journal)
        .ok()
        .is_some_and(|m| m.is_file() && !m.file_type().is_symlink());
    let has_unindexed_wal = fs::symlink_metadata(&wal)
        .ok()
        .is_some_and(|m| m.is_file() && !m.file_type().is_symlink())
        && !shm.exists();
    if !has_journal && !has_unindexed_wal {
        return Ok(false);
    }
    let mut db_file = crate::storage::open_read_no_follow(path)
        .map_err(|e| BackendError::io("Cannot inspect workspace header", e))?;
    let mut header = [0u8; 100];
    let mut read_len = 0usize;
    while read_len < header.len() {
        match std::io::Read::read(&mut db_file, &mut header[read_len..]) {
            Ok(0) => break,
            Ok(n) => read_len += n,
            Err(error) => return Err(BackendError::io("Cannot read workspace header", error)),
        }
    }
    if read_len == 0 {
        return Ok(true);
    }
    if read_len >= 100 && &header[..16] == SQLITE_MAGIC {
        let user_version = i32::from_be_bytes(header[60..64].try_into().unwrap()) as i64;
        if !(0..=SCHEMA_VERSION).contains(&user_version) {
            return Err(BackendError::new(
                "WORKSPACE_FUTURE_SCHEMA",
                "Unsupported workspace schema; database retained",
            ));
        }
        return Ok(true);
    }
    if has_journal && let Ok(mut jf) = crate::storage::open_read_no_follow(&journal) {
        let mut jmagic = [0u8; 8];
        if std::io::Read::read_exact(&mut jf, &mut jmagic).is_ok()
            && jmagic == ROLLBACK_JOURNAL_MAGIC
        {
            return Ok(true);
        }
    }
    Ok(false)
}

#[path = "workspace_preflight.rs"]
mod preflight;

enum StartupMode {
    Writable,
    ReadOnly,
    Immutable,
}

struct CachedDeltaHead {
    opened: Opened,
    verified_assets: BTreeSet<(String, AssetKind)>,
    pointer_assets: BTreeMap<String, (String, AssetKind)>,
}

struct DeltaHeadSlot {
    id: String,
    bytes: usize,
    head: CachedDeltaHead,
}

#[derive(Default)]
struct DeltaHeadCache {
    entries: Vec<DeltaHeadSlot>,
    bytes: usize,
    #[cfg(test)]
    hits: usize,
    #[cfg(test)]
    misses: usize,
    #[cfg(test)]
    evictions: usize,
}
impl DeltaHeadCache {
    fn take(&mut self, id: &str) -> Option<CachedDeltaHead> {
        if let Some(index) = self.entries.iter().position(|slot| slot.id == id) {
            let slot = self.entries.remove(index);
            self.bytes -= slot.bytes;
            #[cfg(test)]
            {
                self.hits += 1;
            }
            Some(slot.head)
        } else {
            #[cfg(test)]
            {
                self.misses += 1;
            }
            None
        }
    }
    fn insert(&mut self, id: String, bytes: usize, head: CachedDeltaHead, limit: usize) {
        if let Some(index) = self.entries.iter().position(|slot| slot.id == id) {
            let old = self.entries.remove(index);
            self.bytes -= old.bytes;
        }
        if bytes > limit {
            return;
        }
        self.entries.push(DeltaHeadSlot { id, bytes, head });
        self.bytes += bytes;
        while self.bytes > limit {
            let evicted = self.entries.remove(0);
            self.bytes -= evicted.bytes;
            #[cfg(test)]
            {
                self.evictions += 1;
            }
        }
    }
    fn clear(&mut self) {
        self.entries.clear();
        self.bytes = 0;
    }
}

pub struct WorkspaceStore {
    /// Replaced when a failed full-disk transaction leaves sqlx's depth stuck.
    /// Callers clone the current pool; they do not keep this lock across I/O.
    pool: AsyncMutex<SqlitePool>,
    database: PathBuf,
    heads_cache: Mutex<HeadsCache>,
    /// Multiple recently edited documents stay delta-resident within the
    /// shared encoded byte budget; each entry is revalidated against SQLite
    /// head metadata before reuse and all are cleared on full replacement.
    delta_head: AsyncMutex<DeltaHeadCache>,
    /// A checkpointed database opened without a reopen reserve. Reads return
    /// the last committed revision. Writes fail instead of extending a WAL
    /// that the next crash could not replay.
    read_only: bool,
    reserve: Mutex<Option<fs::File>>,
    retention: Mutex<RetentionPolicy>,
}

#[derive(Default)]
struct HeadsCache {
    snapshot: Option<Arc<HeadsSnapshot>>,
    #[cfg(test)]
    work: ObserveWork,
}
struct HeadsSnapshot {
    entries: Vec<Entry>,
    hash: String,
}
impl HeadsSnapshot {
    fn retained_bytes(entries: &Vec<Entry>, hash: &String) -> Option<usize> {
        let bytes = std::mem::size_of::<Self>()
            .checked_add(2 * std::mem::size_of::<usize>())?
            .checked_add(
                entries
                    .capacity()
                    .checked_mul(std::mem::size_of::<Entry>())?,
            )?
            .checked_add(hash.capacity())?;
        entries.iter().try_fold(bytes, |bytes, entry| {
            bytes
                .checked_add(entry.id.capacity())?
                .checked_add(entry.name.capacity())?
                .checked_add(entry.hash.capacity())
        })
    }
}
#[cfg(test)]
#[derive(Clone, Debug, Default, Serialize)]
struct ObserveWork {
    list_queries: usize,
    list_rows: usize,
    cache_hits: usize,
    serializations: usize,
    hash_calls: usize,
    serialized_bytes: usize,
    cache_bytes: usize,
}
// Test-only count of full integrity scans, per test thread.
#[cfg(test)]
thread_local! {
    static INTEGRITY_SCANS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

impl WorkspaceStore {
    /// The app chooses this path; it is never accepted from authored documents.
    /// Opening a corrupt, unrelated or future-version DB does not repair/reset it.
    pub async fn open(path: &Path) -> Result<Self> {
        // Filesystem metadata, creation and fsync must not block a Tokio worker,
        // including callers other than the desktop executable.
        let owned_path = path.to_path_buf();
        tokio::task::spawn_blocking(move || prepare_database_file(&owned_path))
            .await
            .map_err(|error| {
                BackendError::new(
                    "WORKSPACE_ERROR",
                    format!("Database preflight task failed: {error}"),
                )
            })??;
        // Decide whether the reopen reserve can be spent before SQLite tries to
        // create a WAL. A full volume with no reserve must not block on a write
        // that cannot replay an uncheckpointed journal.
        let database = path.to_path_buf();
        let released = tokio::task::spawn_blocking(move || reserve::release_if_full(&database))
            .await
            .ok()
            .flatten();
        match released {
            // A live writer still holds the reserve. Do not read around it:
            // its WAL may contain a commit this process cannot see.
            Some(reserve::ReserveRelease::Busy) => Err(BackendError::new(
                "WORKSPACE_STORAGE_FULL",
                "Local document storage is full and another window holds the reopen reserve. This process did not write, and the last committed revision is unchanged.",
            )),
            Some(reserve::ReserveRelease::Absent) => Self::open_exhausted(path).await,
            Some(reserve::ReserveRelease::Released) | None => {
                match Self::open_prepared(path, StartupMode::Writable).await {
                    Ok(store) => store.finish_writable().await,
                    Err(error)
                        if released.is_some()
                            && matches!(
                                error.code,
                                "WORKSPACE_WRITE_FAILED" | "WORKSPACE_STORAGE_FULL"
                            ) =>
                    {
                        // The reclaimed reserve was not enough for a writable
                        // replay. A fully backfilled database can still be read.
                        match Self::open_exhausted(path).await {
                            Ok(store) => Ok(store),
                            Err(_) => {
                                Err(BackendError::new("WORKSPACE_STORAGE_FULL", error.message))
                            }
                        }
                    }
                    Err(error) => Err(error),
                }
            }
        }
    }

    async fn finish_writable(self) -> Result<Self> {
        // Fold acknowledged commits into the main file while this process can
        // still use the reserve if the checkpoint itself is interrupted.
        let _ = self.fold_wal().await;
        let database = self.database.clone();
        let held = tokio::task::spawn_blocking(move || reserve::acquire(&database))
            .await
            .ok()
            .flatten();
        if let Ok(mut reserve) = self.reserve.lock() {
            *reserve = held;
        }
        Ok(self)
    }

    async fn open_exhausted(path: &Path) -> Result<Self> {
        let database = path.to_path_buf();
        let checkpointed =
            tokio::task::spawn_blocking(move || reserve::wal_checkpointed(&database))
                .await
                .unwrap_or(false);
        if !checkpointed {
            return Err(BackendError::new(
                "WORKSPACE_STORAGE_FULL",
                "Local document storage is full and the reopen reserve is exhausted, so the latest journal was not applied. Free space and reopen to recover the last committed revision. The database was not modified.",
            ));
        }
        // The main file already contains every committed frame. Immutable mode
        // does not create a WAL or shared-memory file, so this still works
        // when the volume has no free bytes.
        match Self::open_prepared(path, StartupMode::Immutable).await {
            Ok(store) => Ok(store),
            Err(_) => match Self::open_prepared(path, StartupMode::ReadOnly).await {
                Ok(store) => Ok(store),
                Err(_) => Err(BackendError::new(
                    "WORKSPACE_STORAGE_FULL",
                    "Local document storage is full and the reopen reserve is exhausted. Free space and reopen to recover the last committed revision. The database was not modified.",
                )),
            },
        }
    }

    async fn open_prepared(path: &Path, mode: StartupMode) -> Result<Self> {
        // SQLite needs the extended path on Windows. Keep the input spelling
        // for the reserve marker so workspaces from earlier builds still reopen.
        let options = SqliteConnectOptions::new()
            .filename(crate::storage::normalize_long_path(path))
            .create_if_missing(false)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(2));
        if matches!(mode, StartupMode::Immutable) {
            return Self::open_immutable(path, options).await;
        }
        if matches!(mode, StartupMode::Writable) {
            let clean_db = path.to_path_buf();
            let _ = tokio::task::spawn_blocking(move || reserve::clean_staging(&clean_db)).await;
        }
        // Read-only preflight precedes journal-mode changes, including future DBs.
        let ro_result = Self::preflight(
            options.clone().read_only(true),
            matches!(mode, StartupMode::Writable),
        )
        .await;
        let version = match ro_result {
            Ok(version) => version,
            Err(ro_error) if matches!(mode, StartupMode::Writable) => {
                let check_path = path.to_path_buf();
                let recover = tokio::task::spawn_blocking(move || {
                    needs_writable_journal_recovery(&check_path)
                })
                .await
                .map_err(|error| {
                    BackendError::new(
                        "WORKSPACE_ERROR",
                        format!("Workspace journal recovery check failed: {error}"),
                    )
                })??;
                if !recover {
                    return Err(ro_error);
                }
                let rw_result = Self::preflight(options.clone(), false).await;
                match rw_result {
                    Ok(version) => version,
                    Err(rw_error)
                        if matches!(
                            rw_error.code,
                            "WORKSPACE_STORAGE_FULL"
                                | "WORKSPACE_FUTURE_SCHEMA"
                                | "WORKSPACE_CORRUPT"
                        ) =>
                    {
                        return Err(rw_error);
                    }
                    Err(_) => return Err(ro_error),
                }
            }
            Err(error) => return Err(error),
        };
        if matches!(mode, StartupMode::ReadOnly) {
            return Self::finish_readonly(path, options.read_only(true), version).await;
        }
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .min_connections(1)
            .acquire_timeout(Duration::from_secs(5))
            .after_connect(|connection, _| {
                Box::pin(async move {
                    sqlx::query("PRAGMA synchronous=FULL")
                        .execute(&mut *connection)
                        .await?;
                    sqlx::query("PRAGMA wal_autocheckpoint=1000")
                        .execute(&mut *connection)
                        .await?;
                    performance_pragmas(connection).await?;
                    // No product-size ceiling. SQLite's own representable-page
                    // limit and actual disk errors remain authoritative; failed
                    // writes roll back under the existing immediate transaction.
                    Ok(())
                })
            })
            .connect_with(options)
            .await
            .map_err(db)?;
        let setup = async {
            Self::migrate(&pool).await?;
            let journal: String = sqlx::query_scalar("PRAGMA journal_mode=WAL")
                .fetch_one(&pool)
                .await
                .map_err(db)?;
            if !journal.eq_ignore_ascii_case("wal") {
                return Err(journal_unavailable());
            }
            Ok(())
        }
        .await;
        if let Err(error) = setup {
            pool.close().await;
            return Err(error);
        }
        Ok(Self {
            pool: AsyncMutex::new(pool),
            database: path.to_path_buf(),
            heads_cache: Mutex::new(HeadsCache::default()),
            delta_head: AsyncMutex::new(DeltaHeadCache::default()),
            read_only: false,
            reserve: Mutex::new(None),
            retention: Mutex::new(RetentionPolicy::default()),
        })
    }
    async fn open_immutable(path: &Path, options: SqliteConnectOptions) -> Result<Self> {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .min_connections(1)
            .acquire_timeout(Duration::from_secs(5))
            .after_connect(|connection, _| {
                Box::pin(async move { performance_pragmas(connection).await })
            })
            .connect_with(options.immutable(true))
            .await
            .map_err(db)?;
        let version = match Self::inspect(&pool).await {
            Ok(version) => version,
            Err(error) => {
                pool.close().await;
                return Err(error);
            }
        };
        Self::readonly_store(path, pool, version).await
    }
    async fn finish_readonly(
        path: &Path,
        options: SqliteConnectOptions,
        version: i64,
    ) -> Result<Self> {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .min_connections(1)
            .acquire_timeout(Duration::from_secs(5))
            .after_connect(|connection, _| {
                Box::pin(async move { performance_pragmas(connection).await })
            })
            .connect_with(options)
            .await
            .map_err(db)?;
        match Self::readonly_store(path, pool, version).await {
            Ok(store) => Ok(store),
            Err(error) => Err(error),
        }
    }
    async fn readonly_store(path: &Path, pool: SqlitePool, version: i64) -> Result<Self> {
        if version != SCHEMA_VERSION {
            pool.close().await;
            return Err(BackendError::new(
                "WORKSPACE_STORAGE_FULL",
                "Workspace upgrade did not finish; the previous schema and documents are unchanged. Free space and reopen to retry the upgrade.",
            ));
        }
        Ok(Self {
            pool: AsyncMutex::new(pool),
            database: path.to_path_buf(),
            heads_cache: Mutex::new(HeadsCache::default()),
            delta_head: AsyncMutex::new(DeltaHeadCache::default()),
            read_only: true,
            reserve: Mutex::new(None),
            retention: Mutex::new(RetentionPolicy::default()),
        })
    }
    async fn inspect(pool: &SqlitePool) -> Result<i64> {
        #[cfg(test)]
        INTEGRITY_SCANS.with(|scans| scans.set(scans.get() + 1));
        let check: String = sqlx::query_scalar("PRAGMA quick_check")
            .fetch_one(pool)
            .await
            .map_err(preflight_connect)?;
        if check != "ok" {
            return Err(corrupt(&check));
        }
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(pool)
            .await
            .map_err(db)?;
        if !(0..=SCHEMA_VERSION).contains(&version) {
            return Err(BackendError::new(
                "WORKSPACE_FUTURE_SCHEMA",
                "Unsupported workspace schema; database retained",
            ));
        }
        if version == 0 {
            let count: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
            )
            .fetch_one(pool)
            .await
            .map_err(db)?;
            if count != 0 {
                return Err(corrupt("Unversioned nonempty database retained"));
            }
        } else {
            // Metadata is checked at startup; snapshot hashes/validation on read.
            sqlx::query("SELECT d.id,d.head_revision,r.document_id,r.revision,r.name,r.hash,length(r.snapshot),r.updated_at,r.deleted,m.mutation_id,m.request_hash,m.document_id,m.revision FROM documents d LEFT JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision LEFT JOIN mutations m ON m.document_id=d.id LIMIT 1").fetch_optional(pool).await.map_err(|_| corrupt("Required workspace schema is missing or changed"))?;
            if version >= 2 {
                sqlx::query("SELECT r.encoding,a.hash,a.kind,length(a.value),a.byte_length,ra.asset_hash FROM revisions r LEFT JOIN revision_assets ra ON ra.document_id=r.document_id AND ra.revision=r.revision LEFT JOIN assets a ON a.hash=ra.asset_hash LIMIT 1").fetch_optional(pool).await.map_err(|_|corrupt("Required resource schema is missing or changed"))?;
            }
            if version >= 3 {
                sqlx::query("SELECT id,document_id,payload,updated_at FROM local_sessions LIMIT 1")
                    .fetch_optional(pool)
                    .await
                    .map_err(|_| corrupt("Required local session schema is missing"))?;
            }
            if version >= 4 {
                crate::automation::inspect(pool).await?;
            }
            if version >= 5 {
                crate::automation::inspect_edits(pool).await?;
            }
            if version >= 7 {
                sqlx::query("SELECT document_id,revision,title,note,created_at FROM revision_milestones LIMIT 1")
                    .fetch_optional(pool)
                    .await
                    .map_err(|_| corrupt("Required revision milestone schema is missing"))?;
            }
            let broken: i64 = sqlx::query_scalar("SELECT count(*) FROM documents d LEFT JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE r.revision IS NULL").fetch_one(pool).await.map_err(db)?;
            if broken != 0 {
                return Err(corrupt("Workspace head references a missing revision"));
            }
            if version >= 8 {
                sqlx::query("SELECT mutation_id,request_hash,document_id,revision,purged_at FROM purge_receipts LIMIT 1")
                    .fetch_optional(pool)
                    .await
                    .map_err(|_| corrupt("Required purge receipt schema is missing"))?;
            }
            if sqlx::query("PRAGMA foreign_key_check")
                .fetch_optional(pool)
                .await
                .map_err(db)?
                .is_some()
            {
                return Err(corrupt("Workspace foreign-key integrity failed"));
            }
        }
        Ok(version)
    }
    async fn migrate(pool: &SqlitePool) -> Result<()> {
        if Self::inspect(pool).await? == SCHEMA_VERSION {
            return Ok(());
        }
        let mut tx = pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(migration_step)?;
        // Recheck under the writer lock: a second process may have just migrated.
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut *tx)
            .await
            .map_err(migration_step)?;
        if version == 0 {
            for sql in [
                "CREATE TABLE documents(id TEXT PRIMARY KEY,head_revision INTEGER NOT NULL CHECK(head_revision>0))",
                "CREATE TABLE revisions(document_id TEXT NOT NULL REFERENCES documents(id),revision INTEGER NOT NULL CHECK(revision>0),name TEXT NOT NULL,hash TEXT NOT NULL CHECK(length(hash)=64),snapshot BLOB NOT NULL,updated_at INTEGER NOT NULL,deleted INTEGER NOT NULL CHECK(deleted IN(0,1)),PRIMARY KEY(document_id,revision))",
                "CREATE TABLE mutations(mutation_id TEXT PRIMARY KEY,request_hash TEXT NOT NULL CHECK(length(request_hash)=64),document_id TEXT NOT NULL,revision INTEGER NOT NULL,FOREIGN KEY(document_id,revision) REFERENCES revisions(document_id,revision))",
                "PRAGMA user_version=1",
            ] {
                sqlx::query(sql)
                    .execute(&mut *tx)
                    .await
                    .map_err(migration_step)?;
            }
        } else if !(1..=SCHEMA_VERSION).contains(&version) {
            return Err(BackendError::new(
                "WORKSPACE_FUTURE_SCHEMA",
                "Workspace schema changed during migration; database retained",
            ));
        }
        if version < 2 {
            for sql in [
                "ALTER TABLE revisions ADD COLUMN encoding INTEGER NOT NULL DEFAULT 1 CHECK(encoding IN(1,2))",
                "CREATE TABLE assets(hash TEXT PRIMARY KEY CHECK(length(hash)=64),kind TEXT NOT NULL CHECK(kind IN('font','image')),value BLOB NOT NULL,byte_length INTEGER NOT NULL CHECK(byte_length>=0 AND byte_length<=33554432))",
                "CREATE TABLE revision_assets(document_id TEXT NOT NULL,revision INTEGER NOT NULL,asset_hash TEXT NOT NULL REFERENCES assets(hash),PRIMARY KEY(document_id,revision,asset_hash),FOREIGN KEY(document_id,revision) REFERENCES revisions(document_id,revision))",
                "PRAGMA user_version=2",
            ] {
                sqlx::query(sql)
                    .execute(&mut *tx)
                    .await
                    .map_err(migration_step)?;
            }
        }
        if version < 3 {
            sqlx::query("CREATE TABLE local_sessions(id TEXT PRIMARY KEY,document_id TEXT NOT NULL,payload BLOB NOT NULL CHECK(length(payload)<=262144),updated_at INTEGER NOT NULL)").execute(&mut *tx).await.map_err(migration_step)?;
            sqlx::query(
                "CREATE INDEX local_sessions_document ON local_sessions(document_id,updated_at)",
            )
            .execute(&mut *tx)
            .await
            .map_err(migration_step)?;
            sqlx::query("PRAGMA user_version=3")
                .execute(&mut *tx)
                .await
                .map_err(migration_step)?;
        }
        if version < 4 {
            crate::automation::migrate(&mut tx)
                .await
                .map_err(migration_step)?;
            sqlx::query("PRAGMA user_version=4")
                .execute(&mut *tx)
                .await
                .map_err(migration_step)?;
        }
        if version < 5 {
            crate::automation::migrate_edits(&mut tx)
                .await
                .map_err(migration_step)?;
            sqlx::query("PRAGMA user_version=5")
                .execute(&mut *tx)
                .await
                .map_err(migration_step)?;
        }
        if version < 6 {
            for sql in [
                "CREATE TABLE assets_v6(hash TEXT PRIMARY KEY CHECK(length(hash)=64),kind TEXT NOT NULL CHECK(kind IN('font','image')),value BLOB NOT NULL,byte_length INTEGER NOT NULL CHECK(byte_length>=0 AND byte_length=length(value)))",
                "INSERT INTO assets_v6 SELECT hash,kind,value,byte_length FROM assets",
                "CREATE TABLE revision_assets_v6(document_id TEXT NOT NULL,revision INTEGER NOT NULL,asset_hash TEXT NOT NULL REFERENCES assets_v6(hash),PRIMARY KEY(document_id,revision,asset_hash),FOREIGN KEY(document_id,revision) REFERENCES revisions(document_id,revision))",
                "INSERT INTO revision_assets_v6 SELECT document_id,revision,asset_hash FROM revision_assets",
                "DROP TABLE revision_assets",
                "DROP TABLE assets",
                "ALTER TABLE assets_v6 RENAME TO assets",
                "ALTER TABLE revision_assets_v6 RENAME TO revision_assets",
                "PRAGMA user_version=6",
            ] {
                sqlx::query(sql)
                    .execute(&mut *tx)
                    .await
                    .map_err(migration_step)?;
            }
        }
        if version < 7 {
            for sql in [
                "CREATE TABLE IF NOT EXISTS revision_milestones(document_id TEXT NOT NULL,revision INTEGER NOT NULL,title TEXT NOT NULL CHECK(length(title)>0 AND length(title)<=200),note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=2000),created_at INTEGER NOT NULL,PRIMARY KEY(document_id,revision),FOREIGN KEY(document_id,revision) REFERENCES revisions(document_id,revision))",
                "PRAGMA user_version=7",
            ] {
                sqlx::query(sql)
                    .execute(&mut *tx)
                    .await
                    .map_err(migration_step)?;
            }
        }
        if version < 8 {
            sqlx::query("CREATE TABLE IF NOT EXISTS purge_receipts(mutation_id TEXT PRIMARY KEY,request_hash TEXT NOT NULL CHECK(length(request_hash)=64),document_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),name TEXT NOT NULL,hash TEXT NOT NULL CHECK(length(hash)=64),updated_at INTEGER NOT NULL,purged_at INTEGER NOT NULL)").execute(&mut *tx).await.map_err(migration_step)?;
            sqlx::query("PRAGMA user_version=8")
                .execute(&mut *tx)
                .await
                .map_err(migration_step)?;
        }
        if sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(&mut *tx)
            .await
            .map_err(migration_step)?
            .is_some()
        {
            return Err(BackendError::new(
                "WORKSPACE_MIGRATION",
                "Workspace upgrade did not finish; foreign-key integrity failed and the previous schema and documents are unchanged.",
            ));
        }
        tx.commit().await.map_err(migration_step)
    }
    pub(crate) async fn automation_pool(&self) -> SqlitePool {
        self.sqlite().await
    }
    async fn sqlite(&self) -> SqlitePool {
        self.pool.lock().await.clone()
    }
    /// A full disk can leave sqlx's worker depth above zero after ROLLBACK
    /// itself fails. The next `BEGIN IMMEDIATE` then reports a nested
    /// transaction instead of storage full, and the live window cannot save
    /// again. Replace that connection and retry the begin once.
    pub(crate) async fn begin_immediate(&self) -> Result<Transaction<'static, Sqlite>> {
        let started = self.sqlite().await.begin_with("BEGIN IMMEDIATE").await;
        match started {
            Ok(tx) => Ok(tx),
            Err(error)
                if matches!(error, sqlx::Error::InvalidSavePointStatement)
                    || error
                        .as_database_error()
                        .is_some_and(|e| e.message().contains("within a transaction")) =>
            {
                self.reconnect_writable().await?;
                self.sqlite()
                    .await
                    .begin_with("BEGIN IMMEDIATE")
                    .await
                    .map_err(db)
            }
            Err(error) => Err(db(error)),
        }
    }
    async fn reconnect_writable(&self) -> Result<()> {
        if self.read_only {
            return Err(no_reopen_reserve());
        }
        let options = SqliteConnectOptions::new()
            .filename(crate::storage::normalize_long_path(&self.database))
            .create_if_missing(false)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(2));
        let fresh = SqlitePoolOptions::new()
            .max_connections(1)
            .min_connections(1)
            .acquire_timeout(Duration::from_secs(5))
            .after_connect(|connection, _| {
                Box::pin(async move {
                    sqlx::query("PRAGMA synchronous=FULL")
                        .execute(&mut *connection)
                        .await?;
                    sqlx::query("PRAGMA wal_autocheckpoint=1000")
                        .execute(&mut *connection)
                        .await?;
                    performance_pragmas(connection).await?;
                    Ok(())
                })
            })
            .connect_with(options)
            .await
            .map_err(db)?;
        let journal: String = sqlx::query_scalar("PRAGMA journal_mode=WAL")
            .fetch_one(&fresh)
            .await
            .map_err(db)?;
        if !journal.eq_ignore_ascii_case("wal") {
            fresh.close().await;
            return Err(journal_unavailable());
        }
        let old = {
            let mut slot = self.pool.lock().await;
            std::mem::replace(&mut *slot, fresh)
        };
        old.close().await;
        Ok(())
    }
    pub async fn close(&self) {
        self.delta_head.lock().await.clear();
        if !self.read_only {
            let _ = self.fold_wal().await;
        }
        self.sqlite().await.close().await;
    }
    async fn fold_wal(&self) -> Result<()> {
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&self.sqlite().await)
            .await
            .map_err(db)?;
        Ok(())
    }
    /// A durable mutation is acknowledged only when a crash can still reach it.
    /// The held reserve is that crash space. Creating it is filesystem work, so
    /// it stays off the Tokio worker.
    pub(crate) async fn require_reopen_reserve(&self) -> Result<()> {
        if self.read_only {
            return Err(no_reopen_reserve());
        }
        let cloned = self
            .reserve
            .lock()
            .map_err(|_| reserve_poisoned())?
            .as_ref()
            .and_then(|file| file.try_clone().ok());
        if let Some(held) = cloned {
            let database = self.database.clone();
            let valid = tokio::task::spawn_blocking(move || reserve::still_held(&database, &held))
                .await
                .unwrap_or(false);
            if valid {
                return Ok(());
            }
            if let Ok(mut slot) = self.reserve.lock() {
                *slot = None;
            }
        }
        let database = self.database.clone();
        let held = tokio::task::spawn_blocking(move || reserve::acquire(&database))
            .await
            .map_err(|error| {
                BackendError::new(
                    "WORKSPACE_ERROR",
                    format!("Reopen reserve task failed: {error}"),
                )
            })?;
        let mut slot = self.reserve.lock().map_err(|_| reserve_poisoned())?;
        if slot.is_none() {
            *slot = held;
        }
        if slot.is_some() {
            Ok(())
        } else {
            Err(no_reopen_reserve())
        }
    }
    pub async fn list(&self, include_deleted: bool) -> Result<Value> {
        self.list_limited(include_deleted, None).await
    }

    pub(crate) async fn list_limited(
        &self,
        include_deleted: bool,
        limit: Option<i64>,
    ) -> Result<Value> {
        let limit = limit.unwrap_or(10_000);
        if !(1..=10_000).contains(&limit) {
            return Err(invalid("Invalid workspace list limit"));
        }
        Ok(json!({"documents":self.list_entries(include_deleted, limit).await?}))
    }
    async fn list_entries(&self, include_deleted: bool, limit: i64) -> Result<Vec<Entry>> {
        let rows = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM documents d JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE (? OR r.deleted=0) ORDER BY r.updated_at DESC,d.id LIMIT ?")
            .bind(include_deleted).bind(limit).fetch_all(&self.sqlite().await).await.map_err(db)?;
        rows.iter().map(entry).collect()
    }
    fn observe_heads(
        &self,
        entries: Vec<Entry>,
        view_hash: &str,
    ) -> Result<(String, Option<Value>)> {
        // The complete ordered SELECT is still authoritative on every poll. Entry
        // equality covers every serialized field, including name, time and deleted.
        // This works with other processes and older writers without a schema change
        // or treating presence-only data_version changes as document changes.
        let snapshot = self
            .heads_cache
            .lock()
            .ok()
            .and_then(|cache| cache.snapshot.clone());
        let cached_hash = snapshot
            .as_ref()
            .filter(|snapshot| snapshot.entries == entries)
            .map(|snapshot| snapshot.hash.clone());
        drop(snapshot);
        if let Some(hash) = cached_hash {
            #[cfg(test)]
            if let Ok(mut cache) = self.heads_cache.lock() {
                cache.work.cache_hits += 1;
            }
            let documents = (hash != view_hash).then(|| json!(entries));
            return Ok((hash, documents));
        }

        // Preserve the existing Value representation (and its object-key order),
        // byte limit and content hash; directly serializing Vec<Entry> is different.
        let mut documents = json!({"documents":&entries});
        let bytes = crate::bounded_json(&documents, 32 * 1024 * 1024, "WORKSPACE_ERROR")?;
        let hash = hash(&bytes);
        let response = (hash != view_hash).then(|| documents["documents"].take());
        let retained_bytes = HeadsSnapshot::retained_bytes(&entries, &hash);
        let snapshot = retained_bytes
            .filter(|bytes| *bytes <= MAX_HEADS_CACHE_BYTES)
            .map(|_| {
                Arc::new(HeadsSnapshot {
                    entries,
                    hash: hash.clone(),
                })
            });
        // No mutex is held over SQL, JSON construction or hashing. Concurrent
        // publication may replace a newer snapshot with an older one, but each
        // entries/hash pair stays intact and the next exact comparison is safe.
        // A poisoned optional cache is bypassed rather than changing API behavior.
        if let Ok(mut cache) = self.heads_cache.lock() {
            #[cfg(test)]
            {
                cache.work.serializations += 1;
                cache.work.hash_calls += 1;
                cache.work.serialized_bytes += bytes.len();
                cache.work.cache_bytes = retained_bytes
                    .filter(|bytes| *bytes <= MAX_HEADS_CACHE_BYTES)
                    .unwrap_or(0);
            }
            let retired = std::mem::replace(&mut cache.snapshot, snapshot);
            drop(cache);
            drop(retired);
        }
        Ok((hash, response))
    }
    pub async fn read(&self, id: &str, revision: Option<i64>) -> Result<Opened> {
        validate_id(id)?;
        if let Some(revision) = revision {
            validate_revision(revision)?;
        }
        let mut connection = self.sqlite().await.acquire().await.map_err(db)?;
        let row = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted,r.encoding,CASE WHEN length(r.snapshot)<=? THEN r.snapshot ELSE NULL END AS snapshot FROM revisions r JOIN documents d ON d.id=r.document_id WHERE r.document_id=? AND r.revision=COALESCE(?,d.head_revision)")
            .bind(crate::workspace_snapshot::snapshot_byte_limit() as i64).bind(id).bind(revision).fetch_optional(&mut *connection).await.map_err(db)?.ok_or_else(not_found)?;
        opened(&mut connection, &row).await
    }

    pub async fn head_metadata(&self, id: &str) -> Result<Option<Entry>> {
        validate_id(id)?;
        let row = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted
            FROM documents d JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE d.id=?")
            .bind(id).fetch_optional(&self.sqlite().await).await.map_err(db)?;
        row.as_ref().map(entry).transpose()
    }

    /// Confirm an already admitted, immutable head without reading its blob.
    pub async fn unchanged_head(
        &self,
        id: &str,
        revision: i64,
        digest: &str,
    ) -> Result<Option<Entry>> {
        validate_revision(revision)?;
        if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(invalid("Invalid workspace digest"));
        }
        Ok(self
            .head_metadata(id)
            .await?
            .filter(|entry| entry.revision == revision && entry.hash == digest && !entry.deleted))
    }
    pub async fn revisions(&self, id: &str, before_revision: Option<i64>) -> Result<Value> {
        validate_id(id)?;
        if let Some(revision) = before_revision {
            validate_revision(revision)?;
        }
        if sqlx::query_scalar::<_, i64>("SELECT head_revision FROM documents WHERE id=?")
            .bind(id)
            .fetch_optional(&self.sqlite().await)
            .await
            .map_err(db)?
            .is_none()
        {
            return Err(not_found());
        }
        let query = match before_revision {
            Some(revision) => sqlx::query(EARLIER_REVISIONS).bind(id).bind(revision),
            None => sqlx::query(FIRST_REVISIONS).bind(id),
        };
        let rows = query
            .bind(HISTORY_PAGE + 1)
            .fetch_all(&self.sqlite().await)
            .await
            .map_err(db)?;
        let has_more = rows.len() > HISTORY_PAGE as usize;
        let entries = rows
            .iter()
            .take(HISTORY_PAGE as usize)
            .map(revision_entry)
            .collect::<Result<Vec<_>>>()?;
        Ok(
            json!({"revisions":entries,"hasMore":has_more,"nextBeforeRevision":if has_more {entries.last().map(|e|e.entry.revision)} else {None}}),
        )
    }
    /// Configure host-owned revision retention bounds for this workspace store.
    pub fn set_retention_policy(&self, policy: RetentionPolicy) -> Result<()> {
        let validated = policy.validate()?;
        let mut slot = self
            .retention
            .lock()
            .map_err(|_| BackendError::new("WORKSPACE_ERROR", "Retention policy lock failed"))?;
        *slot = validated;
        Ok(())
    }
    pub fn retention_policy(&self) -> RetentionPolicy {
        self.retention
            .lock()
            .map(|guard| *guard)
            .unwrap_or_default()
    }
    /// Atomically prune oldest non-milestone revisions beyond `policy.max_auto_revisions`,
    /// preserving `head_revision` and all named milestones while maintaining FK & asset integrity.
    async fn prune_excess_revisions(
        tx: &mut Transaction<'_, Sqlite>,
        id: &str,
        head_revision: i64,
        policy: RetentionPolicy,
    ) -> Result<()> {
        let keep_auto = policy.max_auto_revisions.max(1);
        let stale: Vec<i64> = sqlx::query_scalar(
            "SELECT r.revision \
             FROM revisions r \
             LEFT JOIN revision_milestones m \
               ON m.document_id = r.document_id AND m.revision = r.revision \
             WHERE r.document_id = ? AND m.revision IS NULL \
             ORDER BY r.revision DESC \
             LIMIT -1 OFFSET ?",
        )
        .bind(id)
        .bind(keep_auto)
        .fetch_all(&mut **tx)
        .await
        .map_err(db)?;
        let to_prune: Vec<i64> = stale
            .into_iter()
            .filter(|&rev| rev != head_revision)
            .collect();
        if to_prune.is_empty() {
            return Ok(());
        }
        let mut candidate_assets = BTreeSet::<String>::new();
        for rev in &to_prune {
            let hashes: Vec<String> = sqlx::query_scalar(
                "SELECT asset_hash FROM revision_assets WHERE document_id=? AND revision=?",
            )
            .bind(id)
            .bind(rev)
            .fetch_all(&mut **tx)
            .await
            .map_err(db)?;
            candidate_assets.extend(hashes);
            sqlx::query("DELETE FROM mutations WHERE document_id=? AND revision=?")
                .bind(id)
                .bind(rev)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
            sqlx::query("DELETE FROM revision_assets WHERE document_id=? AND revision=?")
                .bind(id)
                .bind(rev)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
            sqlx::query("DELETE FROM revisions WHERE document_id=? AND revision=?")
                .bind(id)
                .bind(rev)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
        }
        for asset_hash in candidate_assets {
            sqlx::query(
                "DELETE FROM assets WHERE hash=? AND NOT EXISTS (SELECT 1 FROM revision_assets WHERE asset_hash=?)",
            )
            .bind(&asset_hash)
            .bind(&asset_hash)
            .execute(&mut **tx)
            .await
            .map_err(db)?;
        }
        Ok(())
    }
    async fn replay(
        tx: &mut Transaction<'_, Sqlite>,
        mutation: &str,
        request_hash: &str,
        request_payload: &[u8],
    ) -> Result<Option<Opened>> {
        let row = sqlx::query("SELECT m.request_hash,r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted,r.encoding,CASE WHEN length(r.snapshot)<=? THEN r.snapshot ELSE NULL END AS snapshot FROM mutations m JOIN revisions r ON r.document_id=m.document_id AND r.revision=m.revision WHERE m.mutation_id=?").bind(crate::workspace_snapshot::snapshot_byte_limit() as i64).bind(mutation).fetch_optional(&mut **tx).await.map_err(db)?;
        match row {
            Some(row) => {
                let stored: String = row.try_get("request_hash").map_err(db)?;
                // Receipts written by pre-fix x86 SHA-NI builds carry the legacy
                // digest of the same request; changed content matches neither.
                if stored != request_hash && stored != crate::legacy_hash(request_payload) {
                    return Err(BackendError::new(
                        "WORKSPACE_MUTATION_CONFLICT",
                        "mutationId was already used for different content; retry the identical request or choose a new mutationId",
                    ));
                }
                opened(tx, &row).await.map(Some)
            }
            None => Ok(None),
        }
    }
    async fn head_with_assets(
        tx: &mut Transaction<'_, Sqlite>,
        id: &str,
        expected: Option<i64>,
    ) -> Result<(Option<Opened>, BTreeSet<(String, AssetKind)>)> {
        let row = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted,r.encoding,CASE WHEN length(r.snapshot)<=? THEN r.snapshot ELSE NULL END AS snapshot FROM documents d JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE d.id=?").bind(crate::workspace_snapshot::snapshot_byte_limit() as i64).bind(id).fetch_optional(&mut **tx).await.map_err(db)?;
        let (result, verified) = match row {
            Some(row) => {
                let (opened_doc, verified) = opened_with_assets(tx, &row).await?;
                (Some(opened_doc), verified)
            }
            None => (None, BTreeSet::new()),
        };
        if result.as_ref().map(|r| r.entry.revision) != expected {
            return Err(conflict());
        }
        Ok((result, verified))
    }
    async fn head_for_delta(
        tx: &mut Transaction<'_, Sqlite>,
        id: &str,
        expected: i64,
    ) -> Result<(
        Opened,
        BTreeSet<(String, AssetKind)>,
        BTreeMap<String, (String, AssetKind)>,
    )> {
        let row = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted,r.encoding,CASE WHEN length(r.snapshot)<=? THEN r.snapshot ELSE NULL END AS snapshot FROM documents d JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE d.id=?").bind(crate::workspace_snapshot::snapshot_byte_limit() as i64).bind(id).fetch_optional(&mut **tx).await.map_err(db)?;
        let Some(row) = row else {
            return Err(conflict());
        };
        let (opened_doc, verified, pointer_assets) = opened_for_delta(tx, &row).await?;
        if opened_doc.entry.revision != expected {
            return Err(conflict());
        }
        Ok((opened_doc, verified, pointer_assets))
    }
    async fn write_revision(
        tx: &mut Transaction<'_, Sqlite>,
        staged: StagedRevision,
        expected: Option<i64>,
        deleted: bool,
        mutation: &str,
        request_hash: &str,
        verified_assets: &BTreeSet<(String, AssetKind)>,
    ) -> Result<Entry> {
        let StagedRevision {
            id,
            name,
            digest,
            snapshot: encoded,
        } = staged;
        let (id, name) = (id.as_str(), name.as_str());
        let revision = expected
            .unwrap_or(0)
            .checked_add(1)
            .filter(|n| *n <= MAX_REVISION)
            .ok_or_else(|| {
                BackendError::new("WORKSPACE_FULL", "Document revision capacity reached")
            })?;
        let entry = Entry {
            id: id.into(),
            name: name.into(),
            revision,
            hash: digest,
            updated_at: now()?,
            deleted,
        };
        if expected.is_none() {
            let count: i64 = sqlx::query_scalar("SELECT count(*) FROM documents")
                .fetch_one(&mut **tx)
                .await
                .map_err(db)?;
            if count >= MAX_DOCUMENTS {
                return Err(BackendError::new(
                    "WORKSPACE_FULL",
                    "Local document capacity reached; existing documents retained",
                ));
            }
            sqlx::query("INSERT INTO documents(id,head_revision) VALUES(?,?)")
                .bind(id)
                .bind(revision)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
        } else {
            let changed =
                sqlx::query("UPDATE documents SET head_revision=? WHERE id=? AND head_revision=?")
                    .bind(revision)
                    .bind(id)
                    .bind(expected)
                    .execute(&mut **tx)
                    .await
                    .map_err(db)?
                    .rows_affected();
            if changed != 1 {
                return Err(conflict());
            }
        }
        for asset in encoded.assets.values() {
            if verified_assets.contains(&(asset.hash.clone(), asset.kind)) {
                continue;
            }
            let inserted = sqlx::query("INSERT INTO assets(hash,kind,value,byte_length) VALUES(?,?,?,?) ON CONFLICT(hash) DO NOTHING")
                .bind(&asset.hash).bind(asset.kind.label()).bind(asset.value.as_bytes()).bind(asset.value.len() as i64).execute(&mut **tx).await.map_err(db)?.rows_affected();
            if inserted == 0 {
                crate::workspace_snapshot::checked_asset(tx, &asset.hash, asset.kind).await?;
            }
        }
        sqlx::query("INSERT INTO revisions(document_id,revision,name,hash,snapshot,updated_at,deleted,encoding) VALUES(?,?,?,?,?,?,?,2)")
            .bind(id).bind(revision).bind(name).bind(&entry.hash).bind(&encoded.bytes).bind(entry.updated_at).bind(deleted).execute(&mut **tx).await.map_err(db)?;
        for asset in encoded.assets.values() {
            sqlx::query(
                "INSERT INTO revision_assets(document_id,revision,asset_hash) VALUES(?,?,?)",
            )
            .bind(id)
            .bind(revision)
            .bind(&asset.hash)
            .execute(&mut **tx)
            .await
            .map_err(db)?;
        }
        sqlx::query(
            "INSERT INTO mutations(mutation_id,request_hash,document_id,revision) VALUES(?,?,?,?)",
        )
        .bind(mutation)
        .bind(request_hash)
        .bind(id)
        .bind(revision)
        .execute(&mut **tx)
        .await
        .map_err(db)?;
        Ok(entry)
    }
    /// Identify the SQLite revision for an already committed mutation. Cloud
    /// adoption uses this receipt to recover the exact local write on restart.
    pub async fn mutation_revision(&self, id: &str, mutation: &str) -> Result<Option<i64>> {
        validate_id(id)?;
        validate_mutation(mutation)?;
        sqlx::query_scalar("SELECT revision FROM mutations WHERE mutation_id=? AND document_id=?")
            .bind(mutation)
            .bind(id)
            .fetch_optional(&self.sqlite().await)
            .await
            .map_err(db)
    }

    pub async fn commit(
        &self,
        document: &Value,
        expected: Option<i64>,
        mutation: &str,
    ) -> Result<Entry> {
        self.commit_owned(document.clone(), expected, mutation)
            .await
    }

    /// Production commit path. The document arrives owned (parsed once from the
    /// raw RPC params), so validation/hashing and snapshot encoding move to the
    /// blocking pool without a second tree clone on the SQLite driver thread.
    pub(crate) async fn commit_owned(
        &self,
        document: Value,
        expected: Option<i64>,
        mutation: &str,
    ) -> Result<Entry> {
        validate_mutation(mutation)?;
        if let Some(revision) = expected {
            validate_revision(revision)?;
        }
        // Document::deserialize validation + canonical SHA-256 run off the
        // single SQLite driver thread. The owned tree moves in and back out.
        let (digest, document) = tokio::task::spawn_blocking(move || -> Result<(String, Value)> {
            let digest = document_digest(&document)?;
            Ok((digest, document))
        })
        .await
        .map_err(|e| {
            BackendError::new(
                "WORKSPACE_ERROR",
                format!("Document validation task failed: {e}"),
            )
        })??;
        let id = document["id"]
            .as_str()
            .ok_or_else(|| invalid("Missing document ID"))?
            .to_owned();
        let request_payload = serde_json::to_vec(&json!(["commit", expected, &digest])).unwrap();
        let request_hash = hash(&request_payload);
        self.require_reopen_reserve().await?;
        self.delta_head.lock().await.clear();
        let mut tx = self.sqlite().await.begin().await.map_err(db)?;
        if let Some(replayed) =
            Self::replay(&mut tx, mutation, &request_hash, &request_payload).await?
        {
            tx.commit().await.map_err(db)?;
            return Ok(replayed.entry);
        }
        let (old, verified_assets) = Self::head_with_assets(&mut tx, &id, expected).await?;
        #[cfg(test)]
        let old = lifetime_tests::TrackedHead::new(old);
        if old.as_ref().is_some_and(|r| r.entry.deleted) {
            return Err(BackendError::new(
                "WORKSPACE_DELETED",
                "Restore this deleted document before editing it",
            ));
        }
        let head = old.as_ref().map(|opened| opened.entry.clone());
        drop(old);
        tx.commit().await.map_err(db)?;
        // Expensive snapshot preparation runs after releasing the read
        // transaction. Publication rechecks the admitted head under the writer.
        // The production path encodes on the blocking pool; the scoped unit
        // ownership probe keeps encoding on its own thread so it can observe the
        // exact old-head release ordering.
        #[cfg(not(test))]
        let staged =
            tokio::task::spawn_blocking(move || StagedRevision::from_owned(document, digest))
                .await
                .map_err(|e| {
                    BackendError::new(
                        "WORKSPACE_ERROR",
                        format!("Snapshot encode task failed: {e}"),
                    )
                })??;
        #[cfg(test)]
        let staged = StagedRevision::from_owned(document, digest)?;
        self.publish_staged(
            staged,
            head,
            expected,
            mutation,
            &request_hash,
            &request_payload,
            &verified_assets,
        )
        .await
    }

    pub async fn commit_delta(
        &self,
        id: &str,
        expected: i64,
        mutation: &str,
        delta: WorkspaceDelta,
    ) -> Result<Entry> {
        validate_id(id)?;
        validate_revision(expected)?;
        validate_mutation(mutation)?;
        let request_payload = serde_json::to_vec(&json!(["workspace-delta", id, expected, &delta]))
            .map_err(|error| invalid(&error.to_string()))?;
        let request_hash = hash(&request_payload);
        self.require_reopen_reserve().await?;
        let cached_head = self.delta_head.lock().await.take(id);
        let mut tx = self.sqlite().await.begin().await.map_err(db)?;
        if let Some(replayed) =
            Self::replay(&mut tx, mutation, &request_hash, &request_payload).await?
        {
            tx.commit().await.map_err(db)?;
            return Ok(replayed.entry);
        }
        let head_meta = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted
            FROM documents d JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE d.id=?")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db)?
            .as_ref()
            .map(entry)
            .transpose()?;
        let (base, verified_assets, pointer_assets) = match (cached_head, head_meta) {
            (Some(cached), Some(current))
                if cached.opened.entry == current
                    && current.revision == expected
                    && !current.deleted =>
            {
                (cached.opened, cached.verified_assets, cached.pointer_assets)
            }
            _ => Self::head_for_delta(&mut tx, id, expected).await?,
        };
        if base.entry.deleted {
            return Err(BackendError::new(
                "WORKSPACE_DELETED",
                "Restore this deleted document before editing it",
            ));
        }
        tx.commit().await.map_err(db)?;
        // Delta application, canonical hashing and in-place snapshot encoding
        // are CPU-heavy; run them on the blocking pool, off the SQLite driver
        // thread. The owned base document moves in and back out for the cache.
        let (staged, base_entry, base_document, doc_bytes, next_pointers, verified_assets) =
            tokio::task::spawn_blocking(move || {
                let mut base = base;
                let mut touched_node_segments = std::collections::HashSet::new();
                for node_id in delta.nodes.keys() {
                    touched_node_segments
                        .insert(crate::workspace_snapshot::segment(node_id).into_owned());
                }
                if let Some(upserted) = &delta.upserted_nodes {
                    for node_id in upserted.keys() {
                        touched_node_segments
                            .insert(crate::workspace_snapshot::segment(node_id).into_owned());
                    }
                }
                if let Some(deleted) = &delta.deleted_nodes {
                    for node_id in deleted {
                        touched_node_segments
                            .insert(crate::workspace_snapshot::segment(node_id).into_owned());
                    }
                }
                delta.apply(&mut base.document)?;
                let (staged, doc_bytes, next_pointers) =
                    if !crate::workspace_snapshot::has_resource_paths(&base.document) {
                        let (snapshot, digest, doc_bytes) =
                            crate::workspace_snapshot::encode_plain_with_digest(&base.document)?;
                        let id = base.document["id"]
                            .as_str()
                            .ok_or_else(|| invalid("Missing document ID"))?
                            .into();
                        let name = base.document["name"]
                            .as_str()
                            .ok_or_else(|| invalid("Missing document name"))?
                            .into();
                        (
                            StagedRevision {
                                id,
                                name,
                                digest,
                                snapshot,
                            },
                            doc_bytes,
                            BTreeMap::new(),
                        )
                    } else {
                        let (doc_bytes, digest) = document_digest_and_bytes(&base.document)?;
                        let (staged, next_pointers) = StagedRevision::from_in_place_with_known(
                            &mut base.document,
                            digest,
                            &pointer_assets,
                            &verified_assets,
                            |pointer| {
                                !pointer
                                    .strip_prefix("/nodes/")
                                    .and_then(|rest| rest.split('/').next())
                                    .is_some_and(|seg| touched_node_segments.contains(seg))
                            },
                        )?;
                        (staged, doc_bytes, next_pointers)
                    };
                Ok::<_, BackendError>((
                    staged,
                    base.entry,
                    base.document,
                    doc_bytes,
                    next_pointers,
                    verified_assets,
                ))
            })
            .await
            .map_err(|e| {
                BackendError::new("WORKSPACE_ERROR", format!("Delta encode task failed: {e}"))
            })??;
        let committed = self
            .publish_staged(
                staged,
                Some(base_entry),
                Some(expected),
                mutation,
                &request_hash,
                &request_payload,
                &verified_assets,
            )
            .await?;
        let mut verified_assets = verified_assets;
        for (asset_hash, kind) in next_pointers.values() {
            verified_assets.insert((asset_hash.clone(), *kind));
        }
        self.delta_head.lock().await.insert(
            committed.id.clone(),
            doc_bytes,
            CachedDeltaHead {
                opened: Opened {
                    entry: committed.clone(),
                    document: base_document,
                },
                verified_assets,
                pointer_assets: next_pointers,
            },
            MAX_DELTA_HEAD_CACHE_BYTES,
        );
        Ok(committed)
    }

    async fn publish_staged(
        &self,
        staged: StagedRevision,
        admitted: Option<Entry>,
        expected: Option<i64>,
        mutation: &str,
        request_hash: &str,
        request_payload: &[u8],
        verified_assets: &BTreeSet<(String, AssetKind)>,
    ) -> Result<Entry> {
        let mut tx = self.begin_immediate().await?;
        if let Some(replayed) =
            Self::replay(&mut tx, mutation, request_hash, request_payload).await?
        {
            tx.commit().await.map_err(db)?;
            return Ok(replayed.entry);
        }
        let current = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted
            FROM documents d JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE d.id=?")
            .bind(&staged.id).fetch_optional(&mut *tx).await.map_err(db)?;
        if current.as_ref().map(entry).transpose()? != admitted {
            return Err(conflict());
        }
        let entry = Self::write_revision(
            &mut tx,
            staged,
            expected,
            false,
            mutation,
            request_hash,
            verified_assets,
        )
        .await?;
        Self::prune_excess_revisions(&mut tx, &entry.id, entry.revision, self.retention_policy())
            .await?;
        tx.commit().await.map_err(db)?;
        Ok(entry)
    }
    /// Attach, update, or clear (when title is blank) a named milestone label on an existing revision.
    pub async fn label_revision(
        &self,
        id: &str,
        revision: i64,
        title: &str,
        note: Option<&str>,
    ) -> Result<Value> {
        validate_id(id)?;
        validate_revision(revision)?;
        let (clean_title, clean_note) = validate_milestone_fields(title, note)?;
        self.require_reopen_reserve().await?;
        let policy = self.retention_policy();
        let mut tx = self.begin_immediate().await?;
        let exists: Option<i64> =
            sqlx::query_scalar("SELECT revision FROM revisions WHERE document_id=? AND revision=?")
                .bind(id)
                .bind(revision)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db)?;
        if exists.is_none() {
            return Err(not_found());
        }
        if clean_title.is_empty() {
            sqlx::query("DELETE FROM revision_milestones WHERE document_id=? AND revision=?")
                .bind(id)
                .bind(revision)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
            tx.commit().await.map_err(db)?;
            return Ok(json!({
                "id": id,
                "revision": revision,
                "isMilestone": false,
            }));
        }
        let already_labeled: Option<i64> = sqlx::query_scalar(
            "SELECT revision FROM revision_milestones WHERE document_id=? AND revision=?",
        )
        .bind(id)
        .bind(revision)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db)?;
        if already_labeled.is_none() {
            let count: i64 =
                sqlx::query_scalar("SELECT count(*) FROM revision_milestones WHERE document_id=?")
                    .bind(id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(db)?;
            if count >= policy.max_milestone_revisions {
                return Err(BackendError::new(
                    "WORKSPACE_MILESTONE_LIMIT",
                    format!(
                        "Document reached the limit of {} named milestones; remove or edit an older milestone first",
                        policy.max_milestone_revisions
                    ),
                ));
            }
        }
        let created_at = now()?;
        sqlx::query(
            "INSERT INTO revision_milestones(document_id,revision,title,note,created_at) VALUES(?,?,?,?,?) \
             ON CONFLICT(document_id,revision) DO UPDATE SET title=excluded.title,note=excluded.note",
        )
        .bind(id)
        .bind(revision)
        .bind(&clean_title)
        .bind(&clean_note)
        .bind(created_at)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(json!({
            "id": id,
            "revision": revision,
            "milestoneTitle": clean_title,
            "milestoneNote": if clean_note.is_empty() { Value::Null } else { json!(clean_note) },
            "isMilestone": true,
            "createdAt": created_at,
        }))
    }
    /// Commit a new revision and atomically mark it as a named milestone in one transaction.
    pub async fn create_milestone(
        &self,
        document: &Value,
        expected: Option<i64>,
        mutation: &str,
        title: &str,
        note: Option<&str>,
    ) -> Result<Entry> {
        validate_mutation(mutation)?;
        if let Some(revision) = expected {
            validate_revision(revision)?;
        }
        let (clean_title, clean_note) = validate_milestone_fields(title, note)?;
        if clean_title.is_empty() {
            return Err(invalid("Milestone title cannot be empty"));
        }
        let digest = document_digest(document)?;
        let id = document["id"]
            .as_str()
            .ok_or_else(|| invalid("Missing document ID"))?;
        let request_payload = serde_json::to_vec(&json!([
            "milestone",
            expected,
            &digest,
            &clean_title,
            &clean_note
        ]))
        .unwrap();
        let request_hash = hash(&request_payload);
        self.require_reopen_reserve().await?;
        self.delta_head.lock().await.clear();
        let mut tx = self.sqlite().await.begin().await.map_err(db)?;
        if let Some(replayed) =
            Self::replay(&mut tx, mutation, &request_hash, &request_payload).await?
        {
            tx.commit().await.map_err(db)?;
            return Ok(replayed.entry);
        }
        let (old, verified_assets) = Self::head_with_assets(&mut tx, id, expected).await?;
        if old.as_ref().is_some_and(|r| r.entry.deleted) {
            return Err(BackendError::new(
                "WORKSPACE_DELETED",
                "Restore this deleted document before editing it",
            ));
        }
        let head = old.as_ref().map(|opened| opened.entry.clone());
        drop(old);
        tx.commit().await.map_err(db)?;
        let staged = StagedRevision::new(document, digest)?;
        let policy = self.retention_policy();
        let mut tx = self.begin_immediate().await?;
        if let Some(replayed) =
            Self::replay(&mut tx, mutation, &request_hash, &request_payload).await?
        {
            tx.commit().await.map_err(db)?;
            return Ok(replayed.entry);
        }
        let current = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted
            FROM documents d JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE d.id=?")
            .bind(&staged.id).fetch_optional(&mut *tx).await.map_err(db)?;
        if current.as_ref().map(entry).transpose()? != head {
            return Err(conflict());
        }
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM revision_milestones WHERE document_id=?")
                .bind(&staged.id)
                .fetch_one(&mut *tx)
                .await
                .map_err(db)?;
        if count >= policy.max_milestone_revisions {
            return Err(BackendError::new(
                "WORKSPACE_MILESTONE_LIMIT",
                format!(
                    "Document reached the limit of {} named milestones; remove or edit an older milestone first",
                    policy.max_milestone_revisions
                ),
            ));
        }
        let committed = Self::write_revision(
            &mut tx,
            staged,
            expected,
            false,
            mutation,
            &request_hash,
            &verified_assets,
        )
        .await?;
        sqlx::query(
            "INSERT INTO revision_milestones(document_id,revision,title,note,created_at) VALUES(?,?,?,?,?)",
        )
        .bind(&committed.id)
        .bind(committed.revision)
        .bind(&clean_title)
        .bind(&clean_note)
        .bind(committed.updated_at)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        Self::prune_excess_revisions(&mut tx, &committed.id, committed.revision, policy).await?;
        tx.commit().await.map_err(db)?;
        Ok(committed)
    }
    /// Branch any historical revision into a brand-new independent document without modifying the source.
    pub async fn duplicate_revision(
        &self,
        source_id: &str,
        revision: i64,
        new_id: &str,
        new_name: &str,
        mutation: &str,
    ) -> Result<Opened> {
        validate_id(source_id)?;
        validate_revision(revision)?;
        validate_id(new_id)?;
        validate_mutation(mutation)?;
        if source_id == new_id {
            return Err(invalid(
                "Duplicate target ID must differ from source document ID",
            ));
        }
        let trimmed_name = new_name.trim();
        if trimmed_name.is_empty() || trimmed_name.chars().count() > 200 {
            return Err(invalid("Duplicate document name must be 1–200 characters"));
        }
        self.require_reopen_reserve().await?;
        let request_payload = serde_json::to_vec(&json!([
            "duplicate-revision",
            source_id,
            revision,
            new_id,
            trimmed_name
        ]))
        .unwrap();
        let request_hash = hash(&request_payload);
        let mut tx = self.begin_immediate().await?;
        if let Some(replayed) =
            Self::replay(&mut tx, mutation, &request_hash, &request_payload).await?
        {
            tx.commit().await.map_err(db)?;
            return Ok(replayed);
        }
        let row = sqlx::query("SELECT document_id,revision,name,hash,updated_at,deleted,encoding,CASE WHEN length(snapshot)<=? THEN snapshot ELSE NULL END AS snapshot FROM revisions WHERE document_id=? AND revision=?")
            .bind(crate::workspace_snapshot::snapshot_byte_limit() as i64)
            .bind(source_id)
            .bind(revision)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db)?
            .ok_or_else(not_found)?;
        let (mut source, verified_assets) = opened_with_assets(&mut tx, &row).await?;
        source.document["id"] = json!(new_id);
        source.document["name"] = json!(trimmed_name);
        let digest = document_digest(&source.document)?;
        #[cfg(test)]
        lifetime_tests::before_encode(&source.document);
        let (staged, _) = StagedRevision::from_in_place_with_known(
            &mut source.document,
            digest,
            &BTreeMap::new(),
            &verified_assets,
            |_| false,
        )?;
        let committed = Self::write_revision(
            &mut tx,
            staged,
            None,
            false,
            mutation,
            &request_hash,
            &verified_assets,
        )
        .await?;
        tx.commit().await.map_err(db)?;
        let _ = self.fold_wal().await;
        Ok(Opened {
            entry: committed,
            document: source.document,
        })
    }
    pub async fn trash(
        &self,
        id: &str,
        expected: i64,
        mutation: &str,
        deleted: bool,
    ) -> Result<Entry> {
        validate_id(id)?;
        validate_revision(expected)?;
        validate_mutation(mutation)?;
        self.require_reopen_reserve().await?;
        self.delta_head.lock().await.clear();
        let request_payload = serde_json::to_vec(&json!(["trash", id, expected, deleted])).unwrap();
        let request_hash = hash(&request_payload);
        let mut tx = self.begin_immediate().await?;
        if let Some(replayed) =
            Self::replay(&mut tx, mutation, &request_hash, &request_payload).await?
        {
            tx.commit().await.map_err(db)?;
            return Ok(replayed.entry);
        }
        let (old, verified_assets) = Self::head_with_assets(&mut tx, id, Some(expected)).await?;
        let old = old.ok_or_else(not_found)?;
        // Snapshot re-encoding for the trash/undelete revision runs on the
        // blocking pool, off the SQLite driver thread.
        let staged = tokio::task::spawn_blocking(move || {
            StagedRevision::from_owned(old.document, old.entry.hash)
        })
        .await
        .map_err(|e| {
            BackendError::new(
                "WORKSPACE_ERROR",
                format!("Snapshot encode task failed: {e}"),
            )
        })??;
        let entry = Self::write_revision(
            &mut tx,
            staged,
            Some(expected),
            deleted,
            mutation,
            &request_hash,
            &verified_assets,
        )
        .await?;
        Self::prune_excess_revisions(&mut tx, &entry.id, entry.revision, self.retention_policy())
            .await?;
        tx.commit().await.map_err(db)?;
        Ok(entry)
    }
    /// Permanently remove a trashed document, every revision, its mutation
    /// receipts and unreferenced assets. An active document must be trashed
    /// first so a stray request cannot destroy history without that step.
    pub async fn purge(&self, id: &str, expected: i64, mutation: &str) -> Result<Entry> {
        validate_id(id)?;
        validate_revision(expected)?;
        validate_mutation(mutation)?;
        self.require_reopen_reserve().await?;
        self.delta_head.lock().await.clear();
        let request_payload = serde_json::to_vec(&json!(["purge", id, expected])).unwrap();
        let request_hash = hash(&request_payload);
        let mut tx = self.begin_immediate().await?;
        if let Some(entry) =
            Self::replay_purge(&mut tx, mutation, &request_hash, &request_payload).await?
        {
            tx.commit().await.map_err(db)?;
            return Ok(entry);
        }
        let row = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM documents d JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE d.id=?")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db)?
            .ok_or_else(not_found)?;
        let head = entry(&row)?;
        if head.revision != expected {
            return Err(conflict());
        }
        if !head.deleted {
            return Err(BackendError::new(
                "WORKSPACE_NOT_TRASHED",
                "Move the document to the trash before deleting it permanently",
            ));
        }
        Self::delete_document_rows(&mut tx, id).await?;
        sqlx::query("INSERT INTO purge_receipts(mutation_id,request_hash,document_id,revision,name,hash,updated_at,purged_at) VALUES(?,?,?,?,?,?,?,?)")
            .bind(mutation)
            .bind(&request_hash)
            .bind(&head.id)
            .bind(head.revision)
            .bind(&head.name)
            .bind(&head.hash)
            .bind(head.updated_at)
            .bind(now()?)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)?;
        let _ = self.fold_wal().await;
        Ok(head)
    }

    /// Permanently delete every trashed document and compact the SQLite file.
    /// Returns the deleted heads plus the file size before/after compaction.
    pub async fn empty_trash(&self) -> Result<Value> {
        self.require_reopen_reserve().await?;
        self.delta_head.lock().await.clear();
        let before = fs::metadata(&self.database).map(|m| m.len()).unwrap_or(0);
        let mut tx = self.begin_immediate().await?;
        let rows = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM documents d JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE r.deleted=1 ORDER BY r.updated_at DESC")
            .fetch_all(&mut *tx)
            .await
            .map_err(db)?;
        let mut documents = Vec::with_capacity(rows.len());
        for row in &rows {
            let head = entry(row)?;
            Self::delete_document_rows(&mut tx, &head.id).await?;
            documents.push(head);
        }
        tx.commit().await.map_err(db)?;
        let _ = self.fold_wal().await;
        // VACUUM must run outside a transaction. Only an explicit user action
        // pays this cost; ordinary commits stay incremental.
        sqlx::query("VACUUM")
            .execute(&self.sqlite().await)
            .await
            .map_err(db)?;
        let _ = self.fold_wal().await;
        let after = fs::metadata(&self.database).map(|m| m.len()).unwrap_or(0);
        Ok(json!({
            "documents": documents,
            "reclaimedBytes": before.saturating_sub(after),
            "bytesBefore": before,
            "bytesAfter": after,
        }))
    }

    async fn delete_document_rows(tx: &mut Transaction<'_, Sqlite>, id: &str) -> Result<()> {
        let candidate_assets: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT asset_hash FROM revision_assets WHERE document_id=?",
        )
        .bind(id)
        .fetch_all(&mut **tx)
        .await
        .map_err(db)?;
        for sql in [
            "DELETE FROM revision_milestones WHERE document_id=?",
            "DELETE FROM mutations WHERE document_id=?",
            "DELETE FROM revision_assets WHERE document_id=?",
            "DELETE FROM revisions WHERE document_id=?",
            "DELETE FROM local_sessions WHERE document_id=?",
            "DELETE FROM documents WHERE id=?",
        ] {
            sqlx::query(sql)
                .bind(id)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
        }
        for asset_hash in candidate_assets {
            sqlx::query(
                "DELETE FROM assets WHERE hash=? AND NOT EXISTS (SELECT 1 FROM revision_assets WHERE asset_hash=?)",
            )
            .bind(&asset_hash)
            .bind(&asset_hash)
            .execute(&mut **tx)
            .await
            .map_err(db)?;
        }
        Ok(())
    }

    async fn replay_purge(
        tx: &mut Transaction<'_, Sqlite>,
        mutation: &str,
        request_hash: &str,
        request_payload: &[u8],
    ) -> Result<Option<Entry>> {
        let row = sqlx::query("SELECT request_hash,document_id,revision,name,hash,updated_at FROM purge_receipts WHERE mutation_id=?")
            .bind(mutation)
            .fetch_optional(&mut **tx)
            .await
            .map_err(db)?;
        let Some(row) = row else { return Ok(None) };
        let stored: String = row.try_get("request_hash").map_err(db)?;
        if stored != request_hash && stored != crate::legacy_hash(request_payload) {
            return Err(BackendError::new(
                "WORKSPACE_MUTATION_CONFLICT",
                "mutationId was already used for different content; retry the identical request or choose a new mutationId",
            ));
        }
        Ok(Some(Entry {
            id: row.try_get("document_id").map_err(db)?,
            name: row.try_get("name").map_err(db)?,
            revision: row.try_get("revision").map_err(db)?,
            hash: row.try_get("hash").map_err(db)?,
            updated_at: row.try_get("updated_at").map_err(db)?,
            deleted: true,
        }))
    }

    pub async fn restore(
        &self,
        id: &str,
        revision: i64,
        expected: i64,
        mutation: &str,
    ) -> Result<Opened> {
        validate_id(id)?;
        validate_revision(revision)?;
        validate_revision(expected)?;
        validate_mutation(mutation)?;
        self.require_reopen_reserve().await?;
        self.delta_head.lock().await.clear();
        let request_payload =
            serde_json::to_vec(&json!(["restore", id, revision, expected])).unwrap();
        let request_hash = hash(&request_payload);
        let mut tx = self.begin_immediate().await?;
        if let Some(replayed) =
            Self::replay(&mut tx, mutation, &request_hash, &request_payload).await?
        {
            tx.commit().await.map_err(db)?;
            return Ok(replayed);
        }
        let (head_doc, mut verified_assets) =
            Self::head_with_assets(&mut tx, id, Some(expected)).await?;
        head_doc.ok_or_else(not_found)?;
        let row = sqlx::query("SELECT document_id,revision,name,hash,updated_at,deleted,encoding,CASE WHEN length(snapshot)<=? THEN snapshot ELSE NULL END AS snapshot FROM revisions WHERE document_id=? AND revision=?")
            .bind(crate::workspace_snapshot::snapshot_byte_limit() as i64).bind(id)
            .bind(revision)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db)?
            .ok_or_else(not_found)?;
        let (source, source_assets) = opened_with_assets(&mut tx, &row).await?;
        verified_assets.extend(source_assets);
        // Re-encode the restored revision in place on the blocking pool; the owned
        // source document moves in and back out for the reply without a tree clone.
        let (staged, source_document, verified_assets) = tokio::task::spawn_blocking(move || {
            let mut source = source;
            #[cfg(test)]
            lifetime_tests::before_encode(&source.document);
            let digest = source.entry.hash.clone();
            let (staged, _) = StagedRevision::from_in_place_with_known(
                &mut source.document,
                digest,
                &BTreeMap::new(),
                &verified_assets,
                |_| false,
            )?;
            Ok::<_, BackendError>((staged, source.document, verified_assets))
        })
        .await
        .map_err(|e| {
            BackendError::new(
                "WORKSPACE_ERROR",
                format!("Snapshot encode task failed: {e}"),
            )
        })??;
        let entry = Self::write_revision(
            &mut tx,
            staged,
            Some(expected),
            false,
            mutation,
            &request_hash,
            &verified_assets,
        )
        .await?;
        Self::prune_excess_revisions(&mut tx, &entry.id, entry.revision, self.retention_policy())
            .await?;
        tx.commit().await.map_err(db)?;
        let _ = self.fold_wal().await;
        Ok(Opened {
            entry,
            document: source_document,
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalPresence {
    pub id: String,
    pub name: String,
    pub document_id: String,
    pub page_id: String,
    pub view: [f64; 3],
    pub cursor: Option<[f64; 2]>,
    pub selection: Vec<String>,
    /// Set only by the workspace store. Callers cannot grant themselves the lease.
    #[serde(default, skip_serializing_if = "is_false")]
    pub writing: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}
impl WorkspaceStore {
    /// Return the authoritative peers/lease for an unchanged, still-fresh
    /// presence row without opening a write transaction. Any stale row, window
    /// limit, missing/expired heartbeat, changed payload or changed lease falls
    /// back to the serialized IMMEDIATE transaction path.
    async fn unchanged_presence(
        &self,
        presence: &LocalPresence,
        time: i64,
    ) -> Result<Option<(Vec<LocalPresence>, bool)>> {
        let rows =
            sqlx::query("SELECT id,document_id,payload,updated_at FROM local_sessions ORDER BY id")
                .fetch_all(&self.sqlite().await)
                .await
                .map_err(db)?;
        let cutoff = time - PRESENCE_TTL_MS;
        let refresh_after = time - PRESENCE_REFRESH_MS;
        let mut own: Option<(Vec<u8>, i64)> = None;
        let mut others = 0usize;
        let mut peer_bytes = Vec::new();
        for row in &rows {
            let updated_at: i64 = row.try_get("updated_at").map_err(db)?;
            if updated_at < cutoff {
                // Let the write path delete expired rows before granting a lease.
                return Ok(None);
            }
            let id: String = row.try_get("id").map_err(db)?;
            if id == presence.id {
                let payload: Vec<u8> = row.try_get("payload").map_err(db)?;
                own = Some((payload, updated_at));
                continue;
            }
            others += 1;
            let document_id: String = row.try_get("document_id").map_err(db)?;
            if document_id == presence.document_id {
                peer_bytes.push(row.try_get::<Vec<u8>, _>("payload").map_err(db)?);
            }
        }
        let Some((own_payload, own_updated_at)) = own else {
            return Ok(None);
        };
        if others >= 64 || own_updated_at < refresh_after {
            return Ok(None);
        }
        let peers = peer_bytes
            .iter()
            .map(|bytes| {
                serde_json::from_slice::<LocalPresence>(bytes)
                    .map_err(|_| corrupt("Invalid local session"))
            })
            .collect::<Result<Vec<_>>>()?;
        let writable = !peers.iter().any(|peer| peer.writing);
        let mut desired = presence.clone();
        desired.writing = writable;
        let bytes = crate::bounded_json(&desired, 256 * 1024, "INVALID_REQUEST")?;
        if bytes != own_payload {
            return Ok(None);
        }
        Ok(Some((peers, writable)))
    }

    /// A local subscription: no cloud endpoint, credentials or shared global DB.
    pub async fn observe(
        &self,
        control: futureox_design_kernel::protocol::Envelope,
        presence: LocalPresence,
    ) -> Result<Value> {
        use futureox_design_kernel::protocol::Envelope;
        let Envelope::Subscribe {
            view_name,
            view_hash,
        } = control
        else {
            return Err(invalid("Expected a subscription"));
        };
        if view_name != "workspace" || view_hash.len() > 128 {
            return Err(invalid("Unknown local view"));
        }
        for id in [&presence.id, &presence.document_id, &presence.page_id] {
            validate_id(id)?
        }
        if presence.name.is_empty()
            || presence.name.len() > 200
            || presence.selection.len() > 1000
            || presence
                .view
                .iter()
                .any(|n| !n.is_finite() || n.abs() > 1e9)
            || !(0.001..=1000.).contains(&presence.view[2])
            || presence
                .cursor
                .is_some_and(|p| p.iter().any(|n| !n.is_finite() || n.abs() > 1e9))
        {
            return Err(invalid("Invalid local presence"));
        }
        for id in &presence.selection {
            validate_id(id)?
        }
        let session = u64::from(
            u32::from_str_radix(&presence.id[..8], 16).map_err(|_| invalid("Invalid session"))?,
        );
        // Presence is not a document revision. When a crash could not replay a
        // new WAL frame, keep the document list readable and skip the write.
        let mut presence = presence;
        presence.writing = false;
        let (peers, writable) = if self.require_reopen_reserve().await.is_ok() {
            let time = now()?;
            // Idle polls resend the same presence. Keep the SQLite heartbeat
            // fresh without opening an IMMEDIATE write transaction (and its
            // synchronous=FULL WAL commit) on every unchanged poll.
            if let Some(unchanged) = self.unchanged_presence(&presence, time).await? {
                unchanged
            } else {
                let mut tx = self.begin_immediate().await?;
                sqlx::query("DELETE FROM local_sessions WHERE updated_at < ?")
                    .bind(time - PRESENCE_TTL_MS)
                    .execute(&mut *tx)
                    .await
                    .map_err(db)?;
                let count: i64 =
                    sqlx::query_scalar("SELECT count(*) FROM local_sessions WHERE id != ?")
                        .bind(&presence.id)
                        .fetch_one(&mut *tx)
                        .await
                        .map_err(db)?;
                if count >= 64 {
                    return Err(invalid("Local window limit reached"));
                }
                let others = sqlx::query(
                    "SELECT payload FROM local_sessions WHERE id!=? AND document_id=? ORDER BY id",
                )
                .bind(&presence.id)
                .bind(&presence.document_id)
                .fetch_all(&mut *tx)
                .await
                .map_err(db)?;
                let peers = others
                    .iter()
                    .map(|row| {
                        let bytes: Vec<u8> = row.try_get("payload").map_err(db)?;
                        serde_json::from_slice::<LocalPresence>(&bytes)
                            .map_err(|_| corrupt("Invalid local session"))
                    })
                    .collect::<Result<Vec<_>>>()?;
                if !peers.iter().any(|peer| peer.writing) {
                    presence.writing = true;
                }
                let bytes = crate::bounded_json(&presence, 256 * 1024, "INVALID_REQUEST")?;
                sqlx::query("INSERT INTO local_sessions(id,document_id,payload,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET document_id=excluded.document_id,payload=excluded.payload,updated_at=excluded.updated_at").bind(&presence.id).bind(&presence.document_id).bind(bytes).bind(time).execute(&mut *tx).await.map_err(db)?;
                tx.commit().await.map_err(db)?;
                (peers, presence.writing)
            }
        } else {
            (Vec::new(), true)
        };
        let entries = self.list_entries(false, 10_000).await?;
        #[cfg(test)]
        if let Ok(mut cache) = self.heads_cache.lock() {
            cache.work.list_queries += 1;
            cache.work.list_rows += entries.len();
        }
        let (hash, documents) = self.observe_heads(entries, &view_hash)?;
        let changed = hash != view_hash;
        // Bind the existing presence/control envelope vocabulary to actual local data.
        Ok(
            json!({"viewHash":hash,"changed":changed,"control":Envelope::ViewLoaded{view_name},"presenceControl":Envelope::Presence{session},"peers":peers,"documents":documents,"writable":writable}),
        )
    }

    /// Reject a write when another live window holds this document.
    /// The editing window passes its host session id. A missing session is
    /// allowed only while no other window has published a presence row.
    pub async fn authorize_document_write(&self, id: &str, session: Option<&str>) -> Result<()> {
        validate_id(id)?;
        if let Some(session) = session {
            validate_id(session)?;
        }
        let time = now()?;
        let rows = sqlx::query(
            "SELECT id, payload FROM local_sessions WHERE document_id=? AND updated_at>=?",
        )
        .bind(id)
        .bind(time - 15000)
        .fetch_all(&self.sqlite().await)
        .await
        .map_err(db)?;
        if rows.is_empty() {
            return Ok(());
        }
        let mut writer = None;
        let mut ids = Vec::with_capacity(rows.len());
        for row in &rows {
            let sid: String = row.try_get("id").map_err(db)?;
            let payload: Vec<u8> = row.try_get("payload").map_err(db)?;
            let presence = serde_json::from_slice::<LocalPresence>(&payload)
                .map_err(|_| corrupt("Invalid local session"))?;
            if presence.writing {
                writer = Some(sid.clone());
            }
            ids.push(sid);
        }
        let allowed = match (writer.as_deref(), session) {
            (Some(writer), Some(session)) if writer == session => true,
            (None, Some(session)) if ids.len() == 1 && ids[0] == session => true,
            _ => false,
        };
        if allowed {
            Ok(())
        } else {
            Err(BackendError::new(
                "WORKSPACE_LOCKED",
                "Another local window has this design open. Close it, reload, or take over editing before writing.",
            ))
        }
    }

    /// Move the write lease to the window that already has this document open.
    pub async fn claim_write(&self, document_id: &str, session_id: &str) -> Result<bool> {
        validate_id(document_id)?;
        validate_id(session_id)?;
        let time = now()?;
        let mut tx = self.begin_immediate().await?;
        let row = sqlx::query(
            "SELECT payload FROM local_sessions WHERE id=? AND document_id=? AND updated_at>=?",
        )
        .bind(session_id)
        .bind(document_id)
        .bind(time - 15000)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db)?;
        let Some(row) = row else {
            return Err(invalid("This window is not viewing that design"));
        };
        let payload: Vec<u8> = row.try_get("payload").map_err(db)?;
        let mut presence = serde_json::from_slice::<LocalPresence>(&payload)
            .map_err(|_| corrupt("Invalid local session"))?;
        let others =
            sqlx::query("SELECT id, payload FROM local_sessions WHERE document_id=? AND id!=?")
                .bind(document_id)
                .bind(session_id)
                .fetch_all(&mut *tx)
                .await
                .map_err(db)?;
        for other in &others {
            let id: String = other.try_get("id").map_err(db)?;
            let bytes: Vec<u8> = other.try_get("payload").map_err(db)?;
            let mut peer = serde_json::from_slice::<LocalPresence>(&bytes)
                .map_err(|_| corrupt("Invalid local session"))?;
            if !peer.writing {
                continue;
            }
            peer.writing = false;
            let updated = crate::bounded_json(&peer, 256 * 1024, "INVALID_REQUEST")?;
            sqlx::query("UPDATE local_sessions SET payload=? WHERE id=?")
                .bind(updated)
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
        }
        presence.writing = true;
        let bytes = crate::bounded_json(&presence, 256 * 1024, "INVALID_REQUEST")?;
        sqlx::query("UPDATE local_sessions SET payload=?, updated_at=? WHERE id=?")
            .bind(bytes)
            .bind(time)
            .bind(session_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(true)
    }
    pub async fn leave_session(&self, id: &str) -> Result<()> {
        validate_id(id)?;
        self.require_reopen_reserve().await?;
        sqlx::query("DELETE FROM local_sessions WHERE id=?")
            .bind(id)
            .execute(&self.sqlite().await)
            .await
            .map_err(db)?;
        Ok(())
    }
}

#[cfg(test)]
mod autosave_recovery_tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    const ID: &str = "10000000-0000-0000-0000-0000000000a1";

    fn document(name: &str) -> Value {
        json!({
            "schemaVersion": 6,
            "id": ID,
            "name": name,
            "pages": [{
                "id": "10000000-0000-0000-0000-0000000000a2",
                "name": "Page",
                "background": "#ffffff",
                "children": []
            }],
            "nodes": {}
        })
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn deep_host_directory_opens_a_workspace_database() {
        let test_root =
            std::env::temp_dir().join(format!("futureox-workspace-deep-{}", crate::unique_id()));
        fs::create_dir(&test_root).unwrap();
        let base = test_root.canonicalize().unwrap();
        let mut root = PathBuf::from(base.to_string_lossy().strip_prefix(r"\\?\").unwrap());
        while root.as_os_str().len() <= 260 {
            root.push("futureox-workspace-deep-segment");
        }
        let extended = crate::storage::normalize_long_path(&root);
        fs::create_dir_all(&extended).unwrap();
        let db = root.join("workspace.sqlite3");
        assert!(db.as_os_str().len() > 260);
        let store = WorkspaceStore::open(&db).await.unwrap();
        let saved = store
            .commit(&document("deep"), None, "deep-create")
            .await
            .unwrap();
        store.close().await;
        let reopened = WorkspaceStore::open(&db).await.unwrap();
        assert_eq!(
            reopened.read(ID, None).await.unwrap().entry.hash,
            saved.hash
        );
        reopened.close().await;
        fs::remove_dir_all(test_root).unwrap();
    }

    #[tokio::test]
    async fn autosave_recovery_sqlite_storage_full_keeps_last_commit() {
        static N: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "futureox-sqlite-full-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let db = root.join("workspace.sqlite3");
        let store = WorkspaceStore::open(&db).await.unwrap();
        let saved = store
            .commit(&document("consistent"), None, "create-full")
            .await
            .unwrap();
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&store.sqlite().await)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE page_fill(payload BLOB NOT NULL)")
            .execute(&store.sqlite().await)
            .await
            .unwrap();
        let mode: String = sqlx::query_scalar("PRAGMA journal_mode=DELETE")
            .fetch_one(&store.sqlite().await)
            .await
            .unwrap();
        let pages_before: i64 = sqlx::query_scalar("PRAGMA page_count")
            .fetch_one(&store.sqlite().await)
            .await
            .unwrap();
        // Clamp to the current file. Further page allocation is SQLITE_FULL.
        let applied: i64 = sqlx::query_scalar("PRAGMA max_page_count=1")
            .fetch_one(&store.sqlite().await)
            .await
            .unwrap();
        let mut fills = 0u32;
        let mut fill_error = String::new();
        loop {
            match sqlx::query("INSERT INTO page_fill(payload) VALUES (zeroblob(32))")
                .execute(&store.sqlite().await)
                .await
            {
                Ok(_) => {
                    fills += 1;
                    if fills > 20000 {
                        break;
                    }
                }
                Err(error) => {
                    fill_error = error.to_string();
                    break;
                }
            }
        }
        let mut bulky = document("must-not-commit");
        bulky["pages"][0]["name"] = json!("p".repeat(9000));
        let error = store
            .commit(&bulky, Some(saved.revision), "edit-full")
            .await;
        eprintln!(
            "MEASURE sqlite_storage_full journal_mode={mode} pages_before={pages_before} max_page_count={applied} fill_rows={fills} fill_error={fill_error} status={}",
            error
                .as_ref()
                .map(|entry| format!("ok revision={}", entry.revision))
                .unwrap_or_else(|error| format!("error {}: {}", error.code, error.message))
        );
        let error = error.expect_err("a full database must not report the new revision as saved");
        assert_eq!(error.code, "WORKSPACE_STORAGE_FULL");
        assert_ne!(error.code, "WORKSPACE_MIGRATION");
        assert!(!error.message.contains("saved"));
        assert!(error.message.contains("not written") || error.message.contains("unchanged"));
        let current = store.read(ID, None).await.unwrap();
        assert_eq!(current.entry.revision, saved.revision);
        assert_eq!(current.entry.hash, saved.hash);
        assert_eq!(current.document["name"], "consistent");
        store.close().await;
        let reopened = WorkspaceStore::open(&db).await.unwrap();
        let current = reopened.read(ID, None).await.unwrap();
        assert_eq!(current.entry.revision, saved.revision);
        assert_eq!(current.document, document("consistent"));
        reopened.close().await;
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn autosave_recovery_sqlite_readonly_is_not_saved() {
        static N: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "futureox-sqlite-ro-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let db = root.join("workspace.sqlite3");
        let store = WorkspaceStore::open(&db).await.unwrap();
        let saved = store
            .commit(&document("consistent"), None, "create-ro")
            .await
            .unwrap();
        store.close().await;
        let mut paths = vec![db.clone()];
        for suffix in ["-wal", "-shm", "-journal"] {
            let extra = PathBuf::from(format!("{}{suffix}", db.display()));
            if extra.exists() {
                paths.push(extra);
            }
        }
        let saved_permissions: Vec<_> = paths
            .iter()
            .map(|path| (path.clone(), fs::metadata(path).unwrap().permissions()))
            .collect();
        for path in &paths {
            let mut readonly = fs::metadata(path).unwrap().permissions();
            readonly.set_readonly(true);
            fs::set_permissions(path, readonly).unwrap();
        }
        let opened = WorkspaceStore::open(&db).await;
        let error = match opened {
            Ok(store) => {
                let error = store
                    .commit(
                        &document("must-not-commit"),
                        Some(saved.revision),
                        "edit-ro",
                    )
                    .await
                    .expect_err("a read-only database must not report the edit as saved");
                store.close().await;
                error
            }
            Err(error) => error,
        };
        eprintln!(
            "MEASURE sqlite_readonly status=error {}: {}",
            error.code, error.message
        );
        for (path, permissions) in &saved_permissions {
            fs::set_permissions(path, permissions.clone()).unwrap();
        }
        assert_eq!(error.code, "WORKSPACE_WRITE_FAILED");
        assert_ne!(error.code, "WORKSPACE_STORAGE_FULL");
        assert_ne!(error.code, "WORKSPACE_MIGRATION");
        assert_ne!(error.code, "WORKSPACE_CORRUPT");
        assert!(error.message.contains("not written"));
        assert!(error.message.contains("unchanged"));
        assert!(!error.message.contains("saved"));
        let reopened = WorkspaceStore::open(&db).await.unwrap();
        let current = reopened.read(ID, None).await.unwrap();
        assert_eq!(current.entry.revision, saved.revision);
        assert_eq!(current.entry.hash, saved.hash);
        assert_eq!(current.document, document("consistent"));
        reopened.close().await;
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn autosave_recovery_readonly_directory_is_not_corrupt() {
        use std::os::unix::fs::PermissionsExt;
        static N: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "futureox-sqlite-rodir-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let db = root.join("workspace.sqlite3");
        let original = root.join("original-import.fig");
        let original_bytes = b"user-import-bytes-must-stay";
        fs::write(&original, original_bytes).unwrap();
        let store = WorkspaceStore::open(&db).await.unwrap();
        let saved = store
            .commit(&document("consistent"), None, "create-rodir")
            .await
            .unwrap();
        store.close().await;
        let before = fs::read(&db).unwrap();
        let mode = fs::metadata(&root).unwrap().permissions().mode();
        struct RestoreMode(PathBuf, u32);
        impl Drop for RestoreMode {
            fn drop(&mut self) {
                let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(self.1));
            }
        }
        let _restore = RestoreMode(root.clone(), mode);
        fs::set_permissions(&root, fs::Permissions::from_mode(0o555)).unwrap();
        let error = match WorkspaceStore::open(&db).await {
            Ok(store) => {
                let error = store
                    .commit(
                        &document("must-not-commit"),
                        Some(saved.revision),
                        "edit-rodir",
                    )
                    .await
                    .expect_err("a read-only directory must not report the edit as saved");
                store.close().await;
                error
            }
            Err(error) => error,
        };
        eprintln!(
            "MEASURE readonly_directory status=error {}: {}",
            error.code, error.message
        );
        assert_eq!(error.code, "WORKSPACE_WRITE_FAILED");
        assert!(error.message.contains("not written"));
        assert!(error.message.contains("unchanged"));
        assert!(!error.message.contains("saved"));
        let extended = error
            .message
            .split("code: ")
            .nth(1)
            .and_then(|value| value.split(')').next())
            .and_then(|value| value.parse::<i32>().ok());
        assert_eq!(
            extended.map(|code| code & 0xff),
            Some(8),
            "{}",
            error.message
        );
        assert_eq!(fs::read(&original).unwrap(), original_bytes);
        assert_eq!(fs::read(&db).unwrap(), before);
        drop(_restore);
        let reopened = WorkspaceStore::open(&db).await.unwrap();
        let current = reopened.read(ID, None).await.unwrap();
        assert_eq!(current.entry.revision, saved.revision);
        assert_eq!(current.entry.hash, saved.hash);
        assert_eq!(current.document, document("consistent"));
        assert_eq!(fs::read(&original).unwrap(), original_bytes);
        reopened.close().await;
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn autosave_recovery_exhausted_reserve_reopens_checkpoint_and_refuses_writes() {
        static N: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "futureox-reserve-exhausted-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let db = root.join("workspace.sqlite3");
        let store = WorkspaceStore::open(&db).await.unwrap();
        let saved = store
            .commit(&document("consistent"), None, "create-exhausted")
            .await
            .unwrap();
        store.close().await;
        let before = fs::read(&db).unwrap();
        let reserve = root.join(".workspace.sqlite3.reopen-space-v1");
        assert!(reserve.is_file(), "a healthy open keeps a reopen reserve");
        fs::remove_file(&reserve).unwrap();
        assert!(
            super::reserve::wal_checkpointed(&db),
            "acknowledged commit must be in the main database before the reserve can be spent"
        );
        let _guard = FullVolume::new(&db);
        set_sqlite_readonly(&db, true);
        let reopened = WorkspaceStore::open(&db)
            .await
            .expect("a checkpointed database reopens after the reserve is exhausted");
        let current = reopened.read(ID, None).await.unwrap();
        assert_eq!(current.entry.revision, saved.revision);
        assert_eq!(current.entry.hash, saved.hash);
        assert_eq!(current.document, document("consistent"));
        let error = reopened
            .commit(
                &document("must-not-commit"),
                Some(saved.revision),
                "edit-exhausted",
            )
            .await
            .expect_err("an exhausted reserve must not report a new revision as saved");
        eprintln!(
            "MEASURE exhausted_reserve status=error {}: {}",
            error.code, error.message
        );
        assert_eq!(error.code, "WORKSPACE_STORAGE_FULL");
        assert!(error.message.contains("not written"));
        assert!(error.message.contains("unchanged"));
        assert!(!error.message.contains("saved"));
        assert_eq!(fs::read(&db).unwrap(), before);
        reopened.close().await;
        drop(_guard);
        set_sqlite_readonly(&db, false);
        let restored = WorkspaceStore::open(&db).await.unwrap();
        let rewritten = restored
            .commit(
                &document("after-space"),
                Some(saved.revision),
                "edit-after-space",
            )
            .await
            .expect("free space and a new reserve accept the next commit");
        assert_eq!(rewritten.revision, saved.revision + 1);
        assert_eq!(
            restored.read(ID, None).await.unwrap().document["name"],
            "after-space"
        );
        restored.close().await;
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn autosave_recovery_uncheckpointed_journal_without_reserve_is_not_applied() {
        static N: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "futureox-reserve-journal-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let db = root.join("workspace.sqlite3");
        let store = WorkspaceStore::open(&db).await.unwrap();
        let saved = store
            .commit(&document("consistent"), None, "create-journal")
            .await
            .unwrap();
        store.close().await;
        let before = fs::read(&db).unwrap();
        fs::remove_file(root.join(".workspace.sqlite3.reopen-space-v1")).unwrap();
        // A crash can leave bytes after the last backfilled frame. Those bytes
        // are not safe to ignore, and applying them needs free space.
        fs::write(root.join("workspace.sqlite3-wal"), vec![9; 64]).unwrap();
        assert!(!super::reserve::wal_checkpointed(&db));
        let _guard = FullVolume::new(&db);
        set_sqlite_readonly(&db, true);
        let error = match WorkspaceStore::open(&db).await {
            Err(error) => error,
            Ok(_) => panic!("an uncheckpointed journal must not reopen as the older snapshot"),
        };
        eprintln!(
            "MEASURE uncheckpointed_journal status=error {}: {}",
            error.code, error.message
        );
        assert_eq!(error.code, "WORKSPACE_STORAGE_FULL");
        assert!(error.message.contains("not applied"));
        assert!(error.message.contains("not modified"));
        assert!(!error.message.contains("saved"));
        assert_eq!(fs::read(&db).unwrap(), before);
        assert_eq!(
            fs::read(root.join("workspace.sqlite3-wal")).unwrap(),
            vec![9; 64]
        );
        drop(_guard);
        set_sqlite_readonly(&db, false);
        fs::remove_file(root.join("workspace.sqlite3-wal")).unwrap();
        let restored = WorkspaceStore::open(&db).await.unwrap();
        assert_eq!(
            restored.read(ID, None).await.unwrap().entry.hash,
            saved.hash
        );
        assert_eq!(
            restored.read(ID, None).await.unwrap().document,
            document("consistent")
        );
        restored.close().await;
        let _ = fs::remove_dir_all(&root);
    }

    struct FullVolume(PathBuf);
    impl FullVolume {
        fn new(database: &Path) -> Self {
            super::reserve::force_volume_full_for_test(database, true);
            Self(database.to_path_buf())
        }
    }
    impl Drop for FullVolume {
        fn drop(&mut self) {
            super::reserve::force_volume_full_for_test(&self.0, false);
        }
    }
    fn set_sqlite_readonly(database: &Path, readonly: bool) {
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let path = if suffix.is_empty() {
                database.to_path_buf()
            } else {
                PathBuf::from(format!("{}{suffix}", database.display()))
            };
            let Ok(metadata) = fs::metadata(&path) else {
                continue;
            };
            let mut permissions = metadata.permissions();
            permissions.set_readonly(readonly);
            fs::set_permissions(&path, permissions).unwrap();
        }
    }

    #[tokio::test]
    async fn issue_2165_bounded_revision_pruning_preserves_milestones_and_asset_integrity() {
        static N: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "futureox-ws-prune-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let db = root.join("workspace.sqlite3");
        let store = WorkspaceStore::open(&db).await.unwrap();
        store
            .set_retention_policy(RetentionPolicy {
                max_auto_revisions: 3,
                max_milestone_revisions: 2,
            })
            .unwrap();

        let doc_with_image = |name: &str, payload: &str| {
            use base64::Engine as _;
            let page_id = "10000000-0000-4000-8000-000000000011";
            let node_id = "10000000-0000-4000-8000-000000000022";
            let mut png_bytes = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut png_bytes, 32, 32);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                let mut writer = encoder.write_header().unwrap();
                let seed = payload.as_bytes();
                let pixels: Vec<u8> = (0..(32 * 32 * 4))
                    .map(|i| {
                        let s = u32::from(seed[i % seed.len()]);
                        (((i as u32)
                            .wrapping_mul(1_103_515_245)
                            .wrapping_add(s * 12_345))
                            >> 16) as u8
                    })
                    .collect();
                writer.write_image_data(&pixels).unwrap();
            }
            let uri = format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(&png_bytes)
            );
            json!({
                "schemaVersion": 10,
                "id": ID,
                "name": name,
                "pages": [{ "id": page_id, "name": "Page 1", "children": [node_id], "background": "#ffffff" }],
                "nodes": {
                    node_id: {
                        "id": node_id,
                        "kind": "rectangle",
                        "name": name,
                        "width": 100,
                        "height": 100,
                        "transform": [1, 0, 0, 1, 0, 0],
                        "fills": [{ "id": "f1", "kind": "image", "color": "#000000", "image": uri, "visible": true, "opacity": 1, "blend": "normal", "stops": [], "angle": 0, "fit": "cover" }]
                    }
                }
            })
        };

        // r1: auto revision with unique asset A1 (will be pruned once >3 auto revisions exist).
        let r1 = store
            .commit(&doc_with_image("Auto 1", "QUFBQUFBQUFBQUFB"), None, "m1")
            .await
            .unwrap();
        assert_eq!(r1.revision, 1);

        // r2: named milestone with asset M2 (MUST survive auto pruning!).
        let r2 = store
            .create_milestone(
                &doc_with_image("Milestone 2", "TU1NTU1NTU1NTU1N"),
                Some(1),
                "m2",
                "Design v1.0",
                Some("Initial baseline"),
            )
            .await
            .unwrap();
        assert_eq!(r2.revision, 2);

        // r3, r4, r5: three newer auto revisions -> r1 must be pruned, r2 milestone retained, r3/r4/r5 retained!
        let r3 = store
            .commit(&doc_with_image("Auto 3", "QTMzMzMzMzMzMzMz"), Some(2), "m3")
            .await
            .unwrap();
        let r4 = store
            .commit(&doc_with_image("Auto 4", "QTQ0NDQ0NDQ0NDQ0"), Some(3), "m4")
            .await
            .unwrap();
        let r5 = store
            .commit(&doc_with_image("Auto 5", "QTU1NTU1NTU1NTU1"), Some(4), "m5")
            .await
            .unwrap();
        assert_eq!((r3.revision, r4.revision, r5.revision), (3, 4, 5));

        let listed = store.revisions(ID, None).await.unwrap();
        let rev_nums: Vec<i64> = listed["revisions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["revision"].as_i64().unwrap())
            .collect();
        assert_eq!(
            rev_nums,
            vec![5, 4, 3, 2],
            "r1 auto must be pruned while milestone r2 and newest 3 auto revisions remain"
        );
        let milestone_row = listed["revisions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["revision"] == 2)
            .unwrap();
        assert_eq!(milestone_row["milestoneTitle"], "Design v1.0");
        assert_eq!(milestone_row["milestoneNote"], "Initial baseline");
        assert_eq!(milestone_row["isMilestone"], true);

        // r1 must no longer exist and its unreferenced asset must be garbage collected.
        assert!(store.read(ID, Some(1)).await.is_err());
        let milestone_loaded = store.read(ID, Some(2)).await.unwrap();
        assert_eq!(milestone_loaded.entry.name, "Milestone 2");

        // Orphan asset from r1 must be deleted; 4 live assets (r2..r5) remain intact.
        let asset_count: i64 = sqlx::query_scalar("SELECT count(*) FROM assets")
            .fetch_one(&store.sqlite().await)
            .await
            .unwrap();
        assert_eq!(
            asset_count, 4,
            "pruned r1's unreferenced asset should be reclaimed atomically"
        );
        let fk_check = sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(&store.sqlite().await)
            .await
            .unwrap();
        assert!(
            fk_check.is_none(),
            "foreign_key_check must stay clean after pruning"
        );

        // Editing an existing revision's milestone label and enforcing milestone cap.
        let labeled = store
            .label_revision(ID, 4, "Review Copy", Some("QA checked"))
            .await
            .unwrap();
        assert_eq!(labeled["milestoneTitle"], "Review Copy");
        let cap_err = store
            .label_revision(ID, 5, "Third Milestone", None)
            .await
            .unwrap_err();
        assert_eq!(cap_err.code, "WORKSPACE_MILESTONE_LIMIT");

        // Branching historical milestone r2 into a brand-new independent document.
        let copy_id = "20000000-0000-4000-8000-000000000002";
        let branched = store
            .duplicate_revision(ID, 2, copy_id, "Milestone 2 (Copy)", "dup-r2")
            .await
            .unwrap();
        assert_eq!(branched.entry.id, copy_id);
        assert_eq!(branched.entry.revision, 1);
        assert_eq!(branched.entry.name, "Milestone 2 (Copy)");
        // Original document head remains untouched at r5.
        assert_eq!(store.read(ID, None).await.unwrap().entry.revision, 5);

        store.close().await;
        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
#[path = "workspace_observe_tests.rs"]
mod observe_tests;

#[cfg(test)]
#[path = "workspace_lifetime_tests.rs"]
mod lifetime_tests;

#[cfg(test)]
#[path = "workspace_open_tests.rs"]
mod open_tests;
