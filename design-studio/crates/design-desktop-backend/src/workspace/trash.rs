//! Trash, permanent deletion and history restore. Schema 10 adds metadata-only
//! revisions for trash/undelete/restore that reference an existing verified
//! snapshot instead of encoding another full document copy.
use super::identity::{validate_id, validate_mutation, validate_revision};
use super::{
    BTreeMap, Entry, Opened, Result, SCHEMA_VERSION, StagedRevision, WorkspaceStore, db, entry,
    not_found, snapshot_refs,
};
use crate::BackendError;
use serde_json::{Value, json};
use sqlx::{Row, Sqlite as SqlxSqlite, Transaction as SqlxTransaction};
use std::fs;

impl WorkspaceStore {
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
        let request_hash = crate::hash(&request_payload);
        let mut tx = self.begin_immediate().await?;
        if let Some(replayed) =
            Self::replay(&mut tx, mutation, &request_hash, &request_payload).await?
        {
            tx.commit().await.map_err(db)?;
            return Ok(replayed.entry);
        }
        if self.schema_version == SCHEMA_VERSION {
            let (old, _verified_assets) =
                Self::head_with_assets(&mut tx, id, Some(expected)).await?;
            let old = old.ok_or_else(not_found)?;
            let source = snapshot_refs::root_revision(&mut tx, id, old.entry.revision).await?;
            let entry = snapshot_refs::write_metadata_revision(
                &mut tx,
                id,
                expected,
                source,
                &old.entry.name,
                &old.entry.hash,
                deleted,
                mutation,
                &request_hash,
            )
            .await?;
            Self::prune_excess_revisions(
                &mut tx,
                &entry.id,
                entry.revision,
                self.retention_policy(),
                self.schema_version,
            )
            .await?;
            tx.commit().await.map_err(db)?;
            return Ok(entry);
        }
        let (old, verified_assets) = Self::head_with_assets(&mut tx, id, Some(expected)).await?;
        let old = old.ok_or_else(not_found)?;
        // Snapshot re-encoding for legacy schema trash/undelete revisions runs on
        // the blocking pool, off the SQLite driver thread.
        let schema = self.schema_version;
        let staged = tokio::task::spawn_blocking(move || {
            StagedRevision::from_owned(schema, old.document, old.entry.hash)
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
        Self::prune_excess_revisions(
            &mut tx,
            &entry.id,
            entry.revision,
            self.retention_policy(),
            self.schema_version,
        )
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
        let request_hash = crate::hash(&request_payload);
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
            return Err(super::conflict());
        }
        if !head.deleted {
            return Err(BackendError::new(
                "WORKSPACE_NOT_TRASHED",
                "Move the document to the trash before deleting it permanently",
            ));
        }
        Self::delete_document_rows(&mut tx, id, self.schema_version).await?;
        sqlx::query("INSERT INTO purge_receipts(mutation_id,request_hash,document_id,revision,name,hash,updated_at,purged_at) VALUES(?,?,?,?,?,?,?,?)")
            .bind(mutation)
            .bind(&request_hash)
            .bind(&head.id)
            .bind(head.revision)
            .bind(&head.name)
            .bind(&head.hash)
            .bind(head.updated_at)
            .bind(super::now()?)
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
        let rows = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM revisions r JOIN documents d ON d.id=r.document_id AND d.head_revision=r.revision WHERE r.deleted=1 ORDER BY r.updated_at DESC")
            .fetch_all(&mut *tx)
            .await
            .map_err(db)?;
        let mut documents = Vec::with_capacity(rows.len());
        for row in &rows {
            let head = entry(row)?;
            Self::delete_document_rows(&mut tx, &head.id, self.schema_version).await?;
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

    async fn replay_purge(
        tx: &mut SqlxTransaction<'_, SqlxSqlite>,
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
        let request_hash = crate::hash(&request_payload);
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
        let (source, source_assets) = super::opened_with_assets(&mut tx, &row).await?;
        if self.schema_version == SCHEMA_VERSION {
            let source_revision = snapshot_refs::root_revision(&mut tx, id, revision).await?;
            let entry = snapshot_refs::write_metadata_revision(
                &mut tx,
                id,
                expected,
                source_revision,
                &source.entry.name,
                &source.entry.hash,
                false,
                mutation,
                &request_hash,
            )
            .await?;
            Self::prune_excess_revisions(
                &mut tx,
                &entry.id,
                entry.revision,
                self.retention_policy(),
                self.schema_version,
            )
            .await?;
            tx.commit().await.map_err(db)?;
            let _ = self.fold_wal().await;
            return Ok(Opened {
                entry,
                document: source.document,
            });
        }
        verified_assets.extend(source_assets);
        // Re-encode the restored revision in place on the blocking pool; the owned
        // source document moves in and back out for the reply without a tree clone.
        let schema = self.schema_version;
        let (staged, source_document, verified_assets) = tokio::task::spawn_blocking(move || {
            let mut source = source;
            #[cfg(test)]
            super::lifetime_tests::before_encode(&source.document);
            let digest = source.entry.hash.clone();
            let (staged, _) = StagedRevision::from_in_place_with_known(
                schema,
                &mut source.document,
                digest,
                None,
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
        Self::prune_excess_revisions(
            &mut tx,
            &entry.id,
            entry.revision,
            self.retention_policy(),
            self.schema_version,
        )
        .await?;
        tx.commit().await.map_err(db)?;
        let _ = self.fold_wal().await;
        Ok(Opened {
            entry,
            document: source_document,
        })
    }
}
