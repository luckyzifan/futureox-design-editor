use super::{Result, SCHEMA_VERSION, Sqlite, Transaction, WorkspaceStore, db};

impl WorkspaceStore {
    pub(super) async fn delete_document_rows(
        tx: &mut Transaction<'_, Sqlite>,
        id: &str,
        schema_version: i64,
    ) -> Result<()> {
        let candidate_assets: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT asset_hash FROM revision_assets WHERE document_id=?",
        )
        .bind(id)
        .fetch_all(&mut **tx)
        .await
        .map_err(db)?;
        if schema_version >= SCHEMA_VERSION {
            sqlx::query("DELETE FROM revision_snapshot_refs WHERE document_id=?")
                .bind(id)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
        }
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
        for chunk in candidate_assets.chunks(128) {
            let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
                "DELETE FROM assets WHERE hash IN (",
            );
            {
                let mut hashes = query.separated(", ");
                for hash in chunk {
                    hashes.push_bind(hash);
                }
            }
            query.push(
                ") AND NOT EXISTS (SELECT 1 FROM revision_assets WHERE asset_hash=assets.hash)",
            );
            query.build().execute(&mut **tx).await.map_err(db)?;
        }
        Ok(())
    }
}
