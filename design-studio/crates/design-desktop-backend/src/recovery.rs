use crate::{
    BackendError, MAX_PATH_BYTES, MAX_RECOVERIES, Result, bounded_json, document_byte_limit,
    document_bytes, hash, hash_matches_or_legacy, storage, validate_hash,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const RECOVERY_DIRECTORY_ENTRIES: usize = 256;

fn recovery_byte_limit() -> usize {
    document_byte_limit().saturating_add(64 * 1024)
}

const MAX_RECOVERY_LIMIT: usize = 64;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryEntry {
    pub recovery_id: String,
    pub document_id: String,
    pub name: String,
    pub updated_at: u64,
    /// Monotonic per-recovery write counter. Wall-clock `updated_at` only has
    /// millisecond resolution, so two writes in the same millisecond tie and a
    /// crash-after-sync-before-rename temp could be mistaken for an older
    /// leftover. A single recovery id has one sequential writer, so this
    /// counter orders a genuine newer temp above the published snapshot even
    /// when their timestamps tie. Legacy records default to 0 and fall back to
    /// `updated_at` ordering.
    #[serde(default)]
    pub sequence: u64,
    pub hash: String,
    pub source_path: Option<String>,
    pub source_hash: Option<String>,
    // Runtime durability warnings are not trusted disk metadata. In particular,
    // don't let many tampered envelopes amplify a bounded list response.
    #[serde(default, skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryRecordRaw<'a> {
    recovery_id: String,
    document_id: String,
    name: String,
    updated_at: u64,
    #[serde(default)]
    sequence: u64,
    hash: String,
    source_path: Option<String>,
    source_hash: Option<String>,
    #[serde(borrow)]
    document: &'a serde_json::value::RawValue,
}

impl<'a> RecoveryRecordRaw<'a> {
    fn into_parts(self) -> (RecoveryEntry, &'a serde_json::value::RawValue) {
        (
            RecoveryEntry {
                recovery_id: self.recovery_id,
                document_id: self.document_id,
                name: self.name,
                updated_at: self.updated_at,
                sequence: self.sequence,
                hash: self.hash,
                source_path: self.source_path,
                source_hash: self.source_hash,
                warning: None,
            },
            self.document,
        )
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryRecord {
    #[serde(flatten)]
    pub entry: RecoveryEntry,
    pub document: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryIssue {
    pub recovery_id: String,
    pub message: String,
}

#[derive(Debug, Serialize)]
pub struct RecoveryList {
    pub entries: Vec<RecoveryEntry>,
    pub issues: Vec<RecoveryIssue>,
}

pub(crate) struct RecoveryStore {
    root: PathBuf,
    limit: AtomicUsize,
}

impl RecoveryStore {
    pub fn new(path: &Path) -> Result<Self> {
        if !path.is_absolute() || path.as_os_str().len() > MAX_PATH_BYTES {
            return Err(BackendError::new(
                "INVALID_PATH",
                "Recovery directory must be an absolute app-owned path",
            ));
        }
        // Recovery files inherit this root; a host directory beyond MAX_PATH
        // takes effect only with the extended-length prefix.
        let path = &crate::storage::normalize_long_path(path);
        match fs::symlink_metadata(path) {
            Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
                return Err(BackendError::new(
                    "INVALID_PATH",
                    "Recovery root must be a real directory",
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir_all(path)
                    .map_err(|e| BackendError::io("Cannot create app recovery directory", e))?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|e| {
                        BackendError::io("Cannot make recovery directory private", e)
                    })?;
                }
            }
            Err(error) => return Err(BackendError::io("Cannot inspect recovery directory", error)),
        }
        let store = Self {
            root: path
                .canonicalize()
                .map_err(|e| BackendError::io("Cannot resolve recovery directory", e))?,
            limit: AtomicUsize::new(MAX_RECOVERIES),
        };
        // A crash after the temporary snapshot was synced, and before rename,
        // leaves the bytes beside the last published recovery file.
        store.publish_synced_temps()?;
        Ok(store)
    }

    pub fn set_limit(&self, limit: usize) {
        self.limit
            .store(limit.clamp(1, MAX_RECOVERY_LIMIT), Ordering::Relaxed);
    }

    pub fn limit(&self) -> usize {
        self.limit.load(Ordering::Relaxed)
    }

    fn check_entry_metadata(
        &self,
        entry: &RecoveryEntry,
        doc_id: Option<&str>,
        doc_name: Option<&str>,
        hash_ok: bool,
    ) -> Result<()> {
        validate_hash(entry.source_hash.as_deref())?;
        // Reject a record whose id cannot name a recovery file before any rename.
        self.path(&entry.recovery_id)?;
        if !hash_ok
            || doc_id != Some(entry.document_id.as_str())
            || doc_name != Some(entry.name.as_str())
            || entry
                .source_path
                .as_deref()
                .is_some_and(|p| !Path::new(p).is_absolute() || p.len() > MAX_PATH_BYTES)
        {
            return Err(BackendError::new(
                "INVALID_RECOVERY",
                "Recovery metadata/hash mismatch; snapshot retained unchanged",
            ));
        }
        Ok(())
    }

    fn validated_record(&self, bytes: &[u8]) -> Result<RecoveryRecord> {
        let raw: RecoveryRecordRaw<'_> = serde_json::from_slice(bytes).map_err(|e| {
            BackendError::new(
                "INVALID_RECOVERY",
                format!("Recovery snapshot is damaged; retained unchanged: {e}"),
            )
        })?;
        let (entry, raw_doc) = raw.into_parts();
        let doc_str = raw_doc.get();
        let document: Value = serde_json::from_str(doc_str).map_err(|e| {
            BackendError::new(
                "INVALID_RECOVERY",
                format!("Recovery snapshot is damaged; retained unchanged: {e}"),
            )
        })?;
        // Records written by RecoveryStore store canonical compact JSON, so
        // hashing the raw slice directly skips re-serializing `document`.
        let hash_ok = if doc_str.len() <= document_byte_limit()
            && hash_matches_or_legacy(doc_str.as_bytes(), &entry.hash)
        {
            crate::validate_document(&document)?;
            true
        } else {
            let canonical = document_bytes(&document)?;
            hash_matches_or_legacy(&canonical, &entry.hash)
        };
        self.check_entry_metadata(
            &entry,
            document["id"].as_str(),
            document["name"].as_str(),
            hash_ok,
        )?;
        Ok(RecoveryRecord { entry, document })
    }

    /// Validate a recovery snapshot and return only its metadata entry without
    /// materializing a `serde_json::Value` tree on the canonical fast path.
    fn validated_entry(&self, bytes: &[u8]) -> Result<RecoveryEntry> {
        let raw: RecoveryRecordRaw<'_> = serde_json::from_slice(bytes).map_err(|e| {
            BackendError::new(
                "INVALID_RECOVERY",
                format!("Recovery snapshot is damaged; retained unchanged: {e}"),
            )
        })?;
        let (entry, raw_doc) = raw.into_parts();
        let doc_str = raw_doc.get();
        if doc_str.len() <= document_byte_limit()
            && hash_matches_or_legacy(doc_str.as_bytes(), &entry.hash)
        {
            let doc = crate::validate_document_str(doc_str)?;
            self.check_entry_metadata(
                &entry,
                Some(doc.id.as_str()),
                Some(doc.name.as_str()),
                true,
            )?;
            return Ok(entry);
        }
        // Non-canonical JSON (e.g., pretty-printed) or hash mismatch: fall back
        // to full canonicalization so behavior and error classification stay exact.
        self.validated_record(bytes).map(|record| record.entry)
    }

    fn read_entry(&self, id: &str) -> Result<RecoveryEntry> {
        let bytes = storage::read_bounded(&self.path(id)?, recovery_byte_limit())?;
        let entry = self.validated_entry(&bytes)?;
        if entry.recovery_id != id {
            return Err(BackendError::new(
                "INVALID_RECOVERY",
                "Recovery metadata/hash mismatch; snapshot retained unchanged",
            ));
        }
        Ok(entry)
    }

    fn read_temporary_entry(&self, path: &Path) -> Result<Option<RecoveryEntry>> {
        if !path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with(".fd-write-") && name.ends_with(".tmp"))
        {
            return Ok(None);
        }
        let bytes = match storage::read_bounded(path, recovery_byte_limit()) {
            Ok(bytes) => bytes,
            Err(error)
                if matches!(
                    error.code,
                    "INVALID_PATH"
                        | "NOT_FOUND"
                        | futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE
                ) =>
            {
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        Ok(self.validated_entry(&bytes).ok())
    }

    /// Publish only a fully parsed temporary snapshot. Partial temps stay on disk
    /// and never replace a newer published snapshot or the import they name.
    fn publish_synced_temps(&self) -> Result<()> {
        let directory = fs::read_dir(&self.root)
            .map_err(|e| BackendError::io("Cannot list recovery directory", e))?;
        for item in directory.take(RECOVERY_DIRECTORY_ENTRIES) {
            let item = item.map_err(|e| BackendError::io("Cannot inspect recovery entry", e))?;
            let path = item.path();
            let Ok(Some(record_entry)) = self.read_temporary_entry(&path) else {
                continue;
            };
            let dest = self.path(&record_entry.recovery_id)?;
            match self.read_entry(&record_entry.recovery_id) {
                Ok(existing) => {
                    // Prefer the monotonic write counter; it stays correct when
                    // two writes share a millisecond. Equal counters (legacy
                    // records, or a stale leftover) fall back to wall-clock time
                    // so an older temp never replaces a newer published snapshot.
                    let newer = if record_entry.sequence != existing.sequence {
                        record_entry.sequence > existing.sequence
                    } else {
                        record_entry.updated_at > existing.updated_at
                    };
                    if !newer {
                        // A superseded older/duplicate temp is already covered by the
                        // validated newer published snapshot; remove it so stale temps
                        // cannot leak and exhaust RECOVERY_DIRECTORY_ENTRIES.
                        let _ = fs::remove_file(&path);
                        let _ = storage::sync_directory(&self.root);
                        continue;
                    }
                }
                Err(error) if error.code == "NOT_FOUND" || error.code == "INVALID_RECOVERY" => {}
                Err(_) => continue,
            }
            if storage::checked_metadata(&dest)?.is_none() && self.files()?.len() >= self.limit() {
                continue;
            }
            if storage::rename_with_retry(&path, &dest).is_err() {
                continue;
            }
            // The temporary snapshot was already synced. Make the rename durable
            // before the next crash, without turning a published file into an error.
            let _ = storage::sync_directory(&self.root);
        }
        Ok(())
    }

    fn path(&self, id: &str) -> Result<PathBuf> {
        if id.is_empty()
            || id.len() > 80
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        {
            return Err(BackendError::new(
                "INVALID_REQUEST",
                "Recovery ID must contain 1–80 ASCII letters, digits, hyphens or underscores",
            ));
        }
        Ok(self.root.join(format!("{id}.recovery.json")))
    }

    fn directory_entries(&self) -> Result<Vec<fs::DirEntry>> {
        let entries = fs::read_dir(&self.root)
            .map_err(|e| BackendError::io("Cannot list recovery directory", e))?
            .take(RECOVERY_DIRECTORY_ENTRIES + 1)
            .collect::<std::io::Result<Vec<_>>>()
            .map_err(|e| BackendError::io("Cannot inspect recovery entry", e))?;
        // A private recovery directory contains at most 16 published snapshots
        // and some interrupted writes. Keep reads and discard preflight bounded.
        if entries.len() > RECOVERY_DIRECTORY_ENTRIES {
            return Err(BackendError::new(
                "RECOVERY_LIMIT",
                "Recovery directory contains too many files; existing files were retained",
            ));
        }
        Ok(entries)
    }

    fn files(&self) -> Result<Vec<(String, PathBuf)>> {
        let mut files = Vec::new();
        for item in self.directory_entries()? {
            let name = item.file_name();
            let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".recovery.json")) else {
                continue;
            };
            files.push((id.to_owned(), item.path()));
            if files.len() > MAX_RECOVERY_LIMIT {
                return Err(BackendError::new(
                    "RECOVERY_LIMIT",
                    "Recovery snapshot limit exceeded; existing snapshots were retained",
                ));
            }
        }
        Ok(files)
    }

    pub fn write(
        &self,
        id: &str,
        document: &Value,
        source_path: Option<&str>,
        source_hash: Option<&str>,
    ) -> Result<RecoveryEntry> {
        let path = self.path(id)?;
        validate_hash(source_hash)?;
        if source_path.is_some_and(|p| !Path::new(p).is_absolute() || p.len() > MAX_PATH_BYTES) {
            return Err(BackendError::new(
                "INVALID_PATH",
                "Recovery source path must be absolute and bounded",
            ));
        }
        let bytes = document_bytes(document)?;
        let old_bytes = match storage::read_bounded(&path, recovery_byte_limit()) {
            Ok(bytes) => Some(bytes),
            Err(error) if error.code == "NOT_FOUND" => None,
            Err(error) => return Err(error),
        };
        let old = old_bytes.as_deref().map(hash);
        let prior_sequence = if let Some(previous) = old_bytes.as_deref() {
            // Do not silently overwrite a corrupt recovery copy with new data.
            let entry = self.validated_entry(previous)?;
            if entry.recovery_id != id {
                return Err(BackendError::new(
                    "INVALID_RECOVERY",
                    "Recovery metadata/hash mismatch; snapshot retained unchanged",
                ));
            }
            entry.sequence
        } else {
            if self.files()?.len() >= self.limit() {
                return Err(BackendError::new(
                    "RECOVERY_LIMIT",
                    format!(
                        "{} recovery snapshots are retained. Explicitly restore or discard one before creating another.",
                        self.limit()
                    ),
                ));
            }
            0
        };
        drop(old_bytes);
        let mut entry = RecoveryEntry {
            recovery_id: id.to_owned(),
            document_id: document["id"].as_str().unwrap_or_default().to_owned(),
            name: document["name"].as_str().unwrap_or_default().to_owned(),
            updated_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| BackendError::new("IO_ERROR", "System clock is before Unix epoch"))?
                .as_millis()
                .try_into()
                .map_err(|_| BackendError::new("IO_ERROR", "System clock is out of range"))?,
            sequence: prior_sequence.saturating_add(1),
            hash: hash(&bytes),
            source_path: source_path.map(str::to_owned),
            source_hash: source_hash.map(str::to_owned),
            warning: None,
        };
        // Reuse the already-serialized canonical JSON bytes via RawValue instead
        // of traversing and re-serializing `document` a second time.
        let raw_doc = serde_json::value::RawValue::from_string(
            String::from_utf8(bytes)
                .map_err(|e| BackendError::new("INVALID_DOCUMENT", e.to_string()))?,
        )
        .map_err(|e| BackendError::new("INVALID_DOCUMENT", e.to_string()))?;
        #[derive(Serialize)]
        struct RecordRef<'a> {
            #[serde(flatten)]
            entry: &'a RecoveryEntry,
            document: &'a serde_json::value::RawValue,
        }
        let record = bounded_json(
            &RecordRef {
                entry: &entry,
                document: &raw_doc,
            },
            recovery_byte_limit(),
            futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
        )?;
        entry.warning =
            storage::atomic_write(&path, &record, old.as_deref(), recovery_byte_limit())?;
        Ok(entry)
    }

    pub fn read(&self, id: &str) -> Result<RecoveryRecord> {
        let bytes = storage::read_bounded(&self.path(id)?, recovery_byte_limit())?;
        let record = self.validated_record(&bytes)?;
        if record.entry.recovery_id != id {
            return Err(BackendError::new(
                "INVALID_RECOVERY",
                "Recovery metadata/hash mismatch; snapshot retained unchanged",
            ));
        }
        Ok(record)
    }

    pub fn list(&self) -> Result<RecoveryList> {
        let mut list = RecoveryList {
            entries: Vec::new(),
            issues: Vec::new(),
        };
        for (id, _) in self.files()? {
            match self.read_entry(&id) {
                Ok(entry) => list.entries.push(entry),
                Err(error) => list.issues.push(RecoveryIssue {
                    recovery_id: id,
                    message: error.to_string(),
                }),
            }
        }
        list.entries.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then_with(|| a.recovery_id.cmp(&b.recovery_id))
        });
        list.issues
            .sort_by(|a, b| a.recovery_id.cmp(&b.recovery_id));
        Ok(list)
    }

    /// Called only after explicit discard or a confirmed successful save. Reading
    /// a snapshot never deletes it or writes to its original sourcePath.
    pub fn remove(&self, id: &str) -> Result<bool> {
        let path = self.path(id)?;
        if storage::checked_metadata(&path)?.is_none() {
            return Ok(false);
        }
        let mut pending = Vec::new();
        for item in self.directory_entries()? {
            let candidate = item.path();
            if self
                .read_temporary_entry(&candidate)?
                .is_some_and(|entry| entry.recovery_id == id)
            {
                pending.push(candidate);
            }
        }
        // Clear the interrupted writes before removing the published snapshot.
        // On failure the last published copy stays available. If the process
        // stops mid-discard, no older temp can replace a successfully removed
        // snapshot after the next startup.
        for candidate in &pending {
            fs::remove_file(candidate)
                .map_err(|e| BackendError::io("Cannot remove interrupted recovery snapshot", e))?;
        }
        if !pending.is_empty() {
            storage::sync_directory(&self.root).map_err(|e| {
                BackendError::io("Cannot sync interrupted recovery snapshot removal", e)
            })?;
        }
        fs::remove_file(path)
            .map_err(|e| BackendError::io("Cannot remove selected recovery snapshot", e))?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn publish_synced_temps_removes_superseded_stale_temp_files() {
        let root = std::env::temp_dir().join(format!(
            "futureox-recovery-stale-cleanup-{}",
            crate::unique_id()
        ));
        let store = RecoveryStore::new(&root).unwrap();
        let doc_old = json!({
            "schemaVersion": 1,
            "id": "10000000-0000-4000-8000-000000000001",
            "name": "Old",
            "pages": [{"id": "10000000-0000-4000-8000-000000000002", "name": "P", "children": [], "background": "#ffffff"}],
            "nodes": {}
        });
        let doc_new = json!({
            "schemaVersion": 1,
            "id": "10000000-0000-4000-8000-000000000001",
            "name": "New",
            "pages": [{"id": "10000000-0000-4000-8000-000000000002", "name": "P", "children": [], "background": "#ffffff"}],
            "nodes": {}
        });
        store.write("session-clean", &doc_old, None, None).unwrap();
        let old_bytes = fs::read(root.join("session-clean.recovery.json")).unwrap();
        store.write("session-clean", &doc_new, None, None).unwrap();
        for i in 0..5 {
            fs::write(root.join(format!(".fd-write-stale-{i}.tmp")), &old_bytes).unwrap();
        }
        drop(store);

        let reopened = RecoveryStore::new(&root).unwrap();
        assert_eq!(
            reopened.read("session-clean").unwrap().document["name"],
            "New"
        );
        for i in 0..5 {
            assert!(
                !root.join(format!(".fd-write-stale-{i}.tmp")).exists(),
                "stale temp {i} must be deleted instead of leaking"
            );
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn exact_json_value_len_matches_count_bounded_json_across_edge_cases() {
        let mut control_str = String::new();
        for b in 0u8..=0x20 {
            control_str.push(b as char);
        }
        control_str.push_str(r#"\"/hello 世界 🚀"#);
        let value = json!({
            "a": null,
            "b": true,
            "c": false,
            "d": 0,
            "e": -42,
            "f": 18446744073709551615u64,
            "g": -0.0,
            "h": std::f64::consts::PI,
            "i": control_str,
            "j": [],
            "k": {},
            "l": [1, "plain-ascii-longer-than-32-bytes-0123456789abcdef", {"nested": control_str}]
        });
        let expected = crate::count_bounded_json(&value, 1_000_000, "TOO_LARGE").unwrap();
        let actual = crate::exact_json_value_len(&value, 1_000_000, "TOO_LARGE").unwrap();
        assert_eq!(actual, expected);
        assert_eq!(
            crate::exact_json_value_len(&value, expected, "TOO_LARGE").unwrap(),
            expected
        );
        let err = crate::exact_json_value_len(&value, expected - 1, "TOO_LARGE").unwrap_err();
        assert_eq!(err.code, "TOO_LARGE");
    }

    #[test]
    fn validated_entry_and_raw_write_preserve_hash_and_pretty_printed_fallback() {
        let root =
            std::env::temp_dir().join(format!("futureox-recovery-parity-{}", crate::unique_id()));
        let store = RecoveryStore::new(&root).unwrap();
        let doc1 = json!({
            "schemaVersion": 1,
            "id": "10000000-0000-4000-8000-000000000011",
            "name": "Doc One",
            "pages": [{"id": "10000000-0000-4000-8000-000000000012", "name": "P", "children": [], "background": "#ffffff"}],
            "nodes": {}
        });
        let e1 = store.write("rec-1", &doc1, None, None).unwrap();
        assert_eq!(e1.sequence, 1);
        let expected_hash = crate::hash(&crate::document_bytes(&doc1).unwrap());
        assert_eq!(e1.hash, expected_hash);

        let e2 = store.write("rec-1", &doc1, None, None).unwrap();
        assert_eq!(e2.sequence, 2);
        let listed = store.list().unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].sequence, 2);
        assert!(listed.issues.is_empty());

        // Pretty-print the recovery JSON on disk to exercise the non-canonical fallback.
        let rec_path = root.join("rec-1.recovery.json");
        let parsed: Value = serde_json::from_slice(&fs::read(&rec_path).unwrap()).unwrap();
        fs::write(&rec_path, serde_json::to_vec_pretty(&parsed).unwrap()).unwrap();
        let listed_pretty = store.list().unwrap();
        assert_eq!(listed_pretty.entries.len(), 1);
        assert_eq!(listed_pretty.entries[0].sequence, 2);
        let read_pretty = store.read("rec-1").unwrap();
        assert_eq!(read_pretty.document, doc1);

        // Tamper document name without updating hash -> must fail closed as INVALID_RECOVERY.
        let mut tampered = parsed;
        tampered["document"]["name"] = json!("Tampered");
        fs::write(&rec_path, serde_json::to_vec(&tampered).unwrap()).unwrap();
        assert_eq!(store.read("rec-1").unwrap_err().code, "INVALID_RECOVERY");
        assert_eq!(
            store.read_entry("rec-1").unwrap_err().code,
            "INVALID_RECOVERY"
        );

        let _ = fs::remove_dir_all(&root);
    }
}
