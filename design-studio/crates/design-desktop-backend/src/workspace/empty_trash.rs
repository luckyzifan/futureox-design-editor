use super::{
    Result, Value, WorkspaceStore, db, entry, fs, json, now, validate_id, write_lock::authorize_trash_write,
};

const EMPTY_TRASH_BATCH: i64 = 128;

impl WorkspaceStore {
    /// Permanently delete every trashed document and compact the SQLite file.
    /// Returns the deleted heads plus the file size before/after compaction.
    pub async fn empty_trash(&self) -> Result<Value> {
        self.empty_trash_with_session(None).await
    }

    /// Session-authorized empty trash. Every trashed document is checked
    /// against the local write lock inside the deleting transaction, so a
    /// locked document rejects the whole operation atomically before any row
    /// is removed. Deletion is batched with a fixed LIMIT to bound SQL memory.
    pub async fn empty_trash_with_session(&self, session: Option<&str>) -> Result<Value> {
        if let Some(session) = session {
            validate_id(session)?;
        }
        self.require_reopen_reserve().await?;
        self.delta_head.lock().await.clear();
        let before = fs::metadata(&self.database).map(|m| m.len()).unwrap_or(0);
        let time = now()?;
        let mut tx = self.begin_immediate().await?;
        let mut documents = Vec::new();
        loop {
            let rows = sqlx::query(
                "SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted \
                 FROM revisions r JOIN documents d ON d.id=r.document_id AND d.head_revision=r.revision \
                 WHERE r.deleted=1 ORDER BY r.updated_at DESC, r.document_id ASC LIMIT ?",
            )
            .bind(EMPTY_TRASH_BATCH)
            .fetch_all(&mut *tx)
            .await
            .map_err(db)?;
            if rows.is_empty() {
                break;
            }
            for row in &rows {
                let head = entry(row)?;
                authorize_trash_write(&mut tx, &head.id, session, time).await?;
                Self::delete_document_rows(&mut tx, &head.id, self.schema_version).await?;
                documents.push(head);
            }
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
}
