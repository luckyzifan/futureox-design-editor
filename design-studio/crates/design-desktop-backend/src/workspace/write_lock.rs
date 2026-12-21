use super::{
    BackendError, LocalPresence, Result, Row, WorkspaceStore, corrupt, db, now, validate_id,
};
use sqlx::{Sqlite, Transaction, sqlite::SqliteRow};

impl WorkspaceStore {
    /// Reject a write when another live window holds this document.
    /// The editing window passes its host session id. A missing session is
    /// allowed only while no other window has published a presence row.
    pub async fn authorize_document_write(&self, id: &str, session: Option<&str>) -> Result<()> {
        validate_id(id)?;
        if let Some(session) = session {
            validate_id(session)?;
        }
        let time = now()?;
        authorize_rows(&self.sqlite().await, id, session, time).await
    }
}

pub(super) async fn authorize_trash_write(
    tx: &mut Transaction<'_, Sqlite>,
    id: &str,
    session: Option<&str>,
    time: i64,
) -> Result<()> {
    authorize_rows(&mut **tx, id, session, time).await
}

async fn authorize_rows<'e, E>(
    executor: E,
    id: &str,
    session: Option<&str>,
    time: i64,
) -> Result<()>
where
    E: sqlx::Executor<'e, Database = Sqlite>,
{
    let rows: Vec<SqliteRow> = sqlx::query(
        "SELECT id, payload FROM local_sessions WHERE document_id=? AND updated_at>=?",
    )
    .bind(id)
    .bind(time - 15000)
    .fetch_all(executor)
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
