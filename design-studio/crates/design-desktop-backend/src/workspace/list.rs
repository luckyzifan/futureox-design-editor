//! Document-library listing. Reads keyset pages ordered by
//! `(updated_at DESC, id ASC)` from the head metadata covering index so a
//! large library never needs a full materialized scan for the Home UI.
use super::identity::validate_id;
use super::{Entry, Result, WorkspaceStore, db, entry, invalid};
use serde_json::{Value, json};

const LIST_DEFAULT_LIMIT: i64 = 10_000;
const LIST_MAX_LIMIT: i64 = 10_000;
const LIST_ACTIVE: &str = "SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM documents d CROSS JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE r.deleted=0 ORDER BY r.updated_at DESC,d.id LIMIT ?";
const LIST_ALL: &str = "SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM documents d CROSS JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE 1=1 ORDER BY r.updated_at DESC,d.id LIMIT ?";
const LIST_DELETED: &str = "SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM documents d CROSS JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE r.deleted=1 ORDER BY r.updated_at DESC,d.id LIMIT ?";
const LIST_ACTIVE_AFTER: &str = "SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM documents d CROSS JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE r.deleted=0 AND (r.updated_at<? OR (r.updated_at=? AND d.id>?)) ORDER BY r.updated_at DESC,d.id LIMIT ?";
const LIST_ALL_AFTER: &str = "SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM documents d CROSS JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE 1=1 AND (r.updated_at<? OR (r.updated_at=? AND d.id>?)) ORDER BY r.updated_at DESC,d.id LIMIT ?";
const LIST_DELETED_AFTER: &str = "SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM documents d CROSS JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE r.deleted=1 AND (r.updated_at<? OR (r.updated_at=? AND d.id>?)) ORDER BY r.updated_at DESC,d.id LIMIT ?";

pub(crate) struct ListRequest {
    pub include_deleted: bool,
    pub limit: Option<i64>,
    pub before_updated_at: Option<i64>,
    pub before_id: Option<String>,
    pub deleted_only: bool,
}

impl WorkspaceStore {
    pub async fn list(&self, include_deleted: bool) -> Result<Value> {
        let page = self.list_limited(include_deleted, None).await?;
        Ok(json!({ "documents": page["documents"].clone() }))
    }

    pub(crate) async fn list_limited(
        &self,
        include_deleted: bool,
        limit: Option<i64>,
    ) -> Result<Value> {
        self.list_request(ListRequest {
            include_deleted,
            limit,
            before_updated_at: None,
            before_id: None,
            deleted_only: false,
        })
        .await
    }

    pub(crate) async fn list_request(&self, request: ListRequest) -> Result<Value> {
        let limit = request.limit.unwrap_or(LIST_DEFAULT_LIMIT);
        if !(1..=LIST_MAX_LIMIT).contains(&limit) {
            return Err(invalid("Invalid workspace list limit"));
        }
        if request.before_updated_at.is_some() != request.before_id.is_some() {
            return Err(invalid(
                "Workspace list cursor requires both updatedAt and id",
            ));
        }
        if let Some(updated_at) = request.before_updated_at
            && updated_at < 0
        {
            return Err(invalid("Invalid workspace list cursor timestamp"));
        }
        if let Some(id) = &request.before_id {
            validate_id(id)?;
        }
        let cursor = request.before_updated_at.is_some();
        let sql = match (request.deleted_only, request.include_deleted, cursor) {
            (true, _, false) => LIST_DELETED,
            (true, _, true) => LIST_DELETED_AFTER,
            (false, true, false) => LIST_ALL,
            (false, true, true) => LIST_ALL_AFTER,
            (false, false, false) => LIST_ACTIVE,
            (false, false, true) => LIST_ACTIVE_AFTER,
        };
        let mut query = sqlx::query(sql);
        if let (Some(updated_at), Some(id)) =
            (request.before_updated_at, request.before_id.as_deref())
        {
            query = query.bind(updated_at).bind(updated_at).bind(id);
        }
        let rows = query
            .bind(limit.saturating_add(1))
            .fetch_all(&self.sqlite().await)
            .await
            .map_err(db)?;
        let has_more = rows.len() > limit as usize;
        let entries = rows
            .iter()
            .take(limit as usize)
            .map(entry)
            .collect::<Result<Vec<Entry>>>()?;
        let next = has_more.then(|| entries.last()).flatten();
        Ok(json!({
            "documents": entries,
            "hasMore": has_more,
            "nextBeforeUpdatedAt": next.map(|entry| entry.updated_at),
            "nextBeforeId": next.map(|entry| entry.id.clone()),
        }))
    }

    pub(super) async fn list_entries(
        &self,
        include_deleted: bool,
        limit: i64,
    ) -> Result<Vec<Entry>> {
        // Drive from compact `documents` (one row per project) into the covering
        // metadata index on `revisions`, avoiding scanning all historical rows.
        let rows = sqlx::query("SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM documents d CROSS JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision WHERE (? OR r.deleted=0) ORDER BY r.updated_at DESC,d.id LIMIT ?")
            .bind(include_deleted).bind(limit).fetch_all(&self.sqlite().await).await.map_err(db)?;
        rows.iter().map(entry).collect()
    }
}
