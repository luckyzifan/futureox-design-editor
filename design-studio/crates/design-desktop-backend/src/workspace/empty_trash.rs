use super::{
    Result, Value, WorkspaceStore, db, entry, fs, json, now, validate_id, write_lock::authorize_trash_write,
};

const EMPTY_TRASH_BATCH: i64 = 128;

#[cfg(test)]
thread_local! {
    static FORCE_VACUUM_FAILURE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
#[cfg(test)]
fn force_vacuum_failure_for_test(enabled: bool) {
    FORCE_VACUUM_FAILURE.with(|value| value.set(enabled));
}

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
        // pays this cost; ordinary commits stay incremental. Deletion is
        // already durably committed, so a compaction failure is reported as a
        // space-reclamation warning instead of pretending nothing was written.
        #[cfg(test)]
        let vacuum_result = if FORCE_VACUUM_FAILURE.with(|value| value.get()) {
            Err(sqlx::Error::Protocol("forced VACUUM failure".into()))
        } else {
            sqlx::query("VACUUM")
                .execute(&self.sqlite().await)
                .await
        };
        #[cfg(not(test))]
        let vacuum_result = sqlx::query("VACUUM")
            .execute(&self.sqlite().await)
            .await;
        let warning = vacuum_result.err().map(|error| {
            let error = db(error);
            format!(
                "Permanently deleted documents, but database compaction failed ({}); the deletions remain committed.",
                error.code
            )
        });
        let _ = self.fold_wal().await;
        let after = fs::metadata(&self.database).map(|m| m.len()).unwrap_or(0);
        let mut result = json!({
            "documents": documents,
            "reclaimedBytes": before.saturating_sub(after),
            "bytesBefore": before,
            "bytesAfter": after,
        });
        if let Some(warning) = warning {
            result["warning"] = json!(warning);
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "10000000-0000-0000-0000-0000000000b1";

    struct ForcedVacuumFailure;
    impl ForcedVacuumFailure {
        fn new() -> Self {
            force_vacuum_failure_for_test(true);
            Self
        }
    }
    impl Drop for ForcedVacuumFailure {
        fn drop(&mut self) {
            force_vacuum_failure_for_test(false);
        }
    }

    fn document() -> Value {
        json!({
            "schemaVersion": 6,
            "id": ID,
            "name": "Trash compaction",
            "pages": [{
                "id": "10000000-0000-0000-0000-0000000000b2",
                "name": "Page",
                "background": "#ffffff",
                "children": []
            }],
            "nodes": {}
        })
    }

    #[tokio::test]
    async fn vacuum_failure_after_commit_returns_warning_and_keeps_deletions() {
        let directory = std::env::temp_dir().join(format!(
            "futureox-empty-trash-{}",
            crate::unique_id()
        ));
        fs::create_dir(&directory).unwrap();
        let database = directory.join("workspace.sqlite3");
        let store = WorkspaceStore::open(&database).await.unwrap();
        store.commit(&document(), None, "create").await.unwrap();
        store.trash(ID, 1, "trash", true).await.unwrap();
        let _forced = ForcedVacuumFailure::new();
        let result = store
            .empty_trash()
            .await
            .expect("committed deletion must not be reported as an error");
        assert_eq!(result["documents"].as_array().unwrap().len(), 1);
        assert_eq!(result["documents"][0]["id"], json!(ID));
        let warning = result["warning"].as_str().expect("compaction warning");
        assert!(warning.contains("compaction failed"), "{warning}");
        assert!(warning.contains("committed"), "{warning}");
        assert!(!warning.contains("not written"), "{warning}");
        assert!(
            store.list(true).await.unwrap()["documents"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        store.close().await;
        let reopened = WorkspaceStore::open(&database).await.unwrap();
        assert!(
            reopened.list(true).await.unwrap()["documents"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        reopened.close().await;
        fs::remove_dir_all(directory).unwrap();
    }
}
