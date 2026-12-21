//! Schema 10 metadata-only revisions. Trash/undelete/restore keep a tiny
//! private marker and point at an existing immutable snapshot revision, so a
//! deleted-state change never copies the document bytes or block directory.
use super::{Entry, MAX_REVISION, Result, Sqlite, Transaction, corrupt, db, migration_step, now};
use crate::workspace_snapshot::snapshot_byte_limit;
use sqlx::{Row, SqliteConnection, SqlitePool};
use std::collections::BTreeSet;

const MARKER: &[u8; 4] = b"FXR1";
const MARKER_LEN: usize = 12;
const MAX_REFERENCE_HOPS: usize = 64;

pub(crate) fn marker_source(bytes: &[u8]) -> Result<Option<i64>> {
    if !bytes.starts_with(MARKER) {
        return Ok(None);
    }
    if bytes.len() != MARKER_LEN {
        return Err(corrupt("Invalid workspace snapshot reference marker"));
    }
    let raw = u64::from_le_bytes(
        bytes[4..MARKER_LEN]
            .try_into()
            .map_err(|_| corrupt("Invalid workspace snapshot reference marker"))?,
    );
    let source = i64::try_from(raw)
        .ok()
        .filter(|revision| (1..=MAX_REVISION).contains(revision))
        .ok_or_else(|| corrupt("Invalid workspace snapshot reference marker"))?;
    Ok(Some(source))
}

fn marker(source_revision: i64) -> Result<[u8; MARKER_LEN]> {
    if !(1..=MAX_REVISION).contains(&source_revision) {
        return Err(corrupt("Invalid workspace snapshot reference target"));
    }
    let mut bytes = [0u8; MARKER_LEN];
    bytes[..4].copy_from_slice(MARKER);
    bytes[4..].copy_from_slice(&(source_revision as u64).to_le_bytes());
    Ok(bytes)
}

pub(crate) async fn migrate(connection: &mut SqliteConnection) -> Result<()> {
    for statement in [
        "CREATE TABLE IF NOT EXISTS revision_snapshot_refs(
            document_id TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK(revision>0),
            source_revision INTEGER NOT NULL CHECK(source_revision>0 AND source_revision<>revision),
            PRIMARY KEY(document_id,revision),
            FOREIGN KEY(document_id,revision) REFERENCES revisions(document_id,revision) ON DELETE CASCADE,
            FOREIGN KEY(document_id,source_revision) REFERENCES revisions(document_id,revision)
        ) WITHOUT ROWID",
        "CREATE INDEX IF NOT EXISTS revision_snapshot_refs_source
            ON revision_snapshot_refs(document_id,source_revision)",
        "PRAGMA user_version=10",
    ] {
        sqlx::query(statement)
            .execute(&mut *connection)
            .await
            .map_err(migration_step)?;
    }
    Ok(())
}

pub(crate) async fn inspect(pool: &SqlitePool) -> Result<()> {
    sqlx::query("SELECT document_id,revision,source_revision FROM revision_snapshot_refs LIMIT 0")
        .execute(pool)
        .await
        .map_err(|_| corrupt("Required snapshot reference schema is missing"))?;
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM sqlite_master WHERE type='index' AND name='revision_snapshot_refs_source'",
    )
    .fetch_one(pool)
    .await
    .map_err(db)?;
    if count != 1 {
        return Err(corrupt("Snapshot reference lookup index is missing"));
    }
    Ok(())
}

/// Follow metadata-only revisions to the concrete revision that physically
/// owns the snapshot bytes. Fails closed on cycles, missing rows or dangling
/// reference rows.
pub(crate) async fn root_revision(
    connection: &mut SqliteConnection,
    id: &str,
    revision: i64,
) -> Result<i64> {
    let mut current = revision;
    let mut seen = BTreeSet::new();
    loop {
        if !seen.insert(current) || seen.len() > MAX_REFERENCE_HOPS {
            return Err(corrupt("Workspace snapshot reference cycle"));
        }
        let next: Option<i64> = sqlx::query_scalar(
            "SELECT source_revision FROM revision_snapshot_refs WHERE document_id=? AND revision=?",
        )
        .bind(id)
        .bind(current)
        .fetch_optional(&mut *connection)
        .await
        .map_err(db)?;
        let Some(source) = next else {
            let row = sqlx::query(
                "SELECT CASE WHEN length(snapshot)<=? THEN snapshot ELSE NULL END AS snapshot, encoding
                 FROM revisions WHERE document_id=? AND revision=?",
            )
            .bind(snapshot_byte_limit() as i64)
            .bind(id)
            .bind(current)
            .fetch_optional(&mut *connection)
            .await
            .map_err(db)?
            .ok_or_else(|| corrupt("Workspace snapshot reference is missing"))?;
            let bytes = super::blocks::snapshot_row(&row)?.0;
            if marker_source(&bytes)?.is_some() {
                return Err(corrupt("Workspace snapshot reference is missing"));
            }
            return Ok(current);
        };
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM revisions WHERE document_id=? AND revision=?)",
        )
        .bind(id)
        .bind(source)
        .fetch_one(&mut *connection)
        .await
        .map_err(db)?;
        if !exists {
            return Err(corrupt("Workspace snapshot reference is missing"));
        }
        current = source;
    }
}

/// Resolve a marker row's snapshot through its reference table. The table row
/// must match the marker bytes exactly; a chain is walked defensively even
/// though writers always point directly at a concrete revision.
pub(crate) async fn resolve_marker(
    connection: &mut SqliteConnection,
    id: &str,
    revision: i64,
    source_revision: i64,
) -> Result<(Vec<u8>, i64, i64)> {
    let mut current = revision;
    let mut expected_source = Some(source_revision);
    let mut seen = BTreeSet::new();
    loop {
        if !seen.insert(current) || seen.len() > MAX_REFERENCE_HOPS {
            return Err(corrupt("Workspace snapshot reference cycle"));
        }
        let stored: Option<i64> = sqlx::query_scalar(
            "SELECT source_revision FROM revision_snapshot_refs WHERE document_id=? AND revision=?",
        )
        .bind(id)
        .bind(current)
        .fetch_optional(&mut *connection)
        .await
        .map_err(db)?;
        let stored = stored.ok_or_else(|| corrupt("Workspace snapshot reference is missing"))?;
        if let Some(expected) = expected_source
            && stored != expected
        {
            return Err(corrupt("Workspace snapshot reference mismatch"));
        }
        let row = sqlx::query(
            "SELECT document_id,revision,name,hash,updated_at,deleted,encoding,
             CASE WHEN length(snapshot)<=? THEN snapshot ELSE NULL END AS snapshot
             FROM revisions WHERE document_id=? AND revision=?",
        )
        .bind(snapshot_byte_limit() as i64)
        .bind(id)
        .bind(stored)
        .fetch_optional(&mut *connection)
        .await
        .map_err(db)?
        .ok_or_else(|| corrupt("Workspace snapshot reference is missing"))?;
        let bytes = super::blocks::snapshot_row(&row)?.0;
        if let Some(next) = marker_source(&bytes)? {
            current = stored;
            expected_source = Some(next);
            continue;
        }
        return Ok((bytes, row.try_get("encoding").map_err(db)?, stored));
    }
}

pub(crate) async fn write_metadata_revision(
    tx: &mut Transaction<'_, Sqlite>,
    id: &str,
    expected: i64,
    source_revision: i64,
    name: &str,
    hash: &str,
    deleted: bool,
    mutation: &str,
    request_hash: &str,
) -> Result<Entry> {
    let revision = expected
        .checked_add(1)
        .filter(|revision| *revision <= MAX_REVISION)
        .ok_or_else(|| {
            crate::BackendError::new("WORKSPACE_FULL", "Document revision capacity reached")
        })?;
    if source_revision >= revision {
        return Err(corrupt(
            "Workspace snapshot reference must point to an older revision",
        ));
    }
    let source = sqlx::query("SELECT name,hash FROM revisions WHERE document_id=? AND revision=?")
        .bind(id)
        .bind(source_revision)
        .fetch_optional(&mut **tx)
        .await
        .map_err(db)?
        .ok_or_else(|| corrupt("Workspace snapshot reference is missing"))?;
    let source_name: String = source.try_get("name").map_err(db)?;
    let source_hash: String = source.try_get("hash").map_err(db)?;
    if source_name != name || source_hash != hash {
        return Err(corrupt("Workspace snapshot metadata mismatch"));
    }
    let updated_at = now()?;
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
        return Err(super::conflict());
    }
    let marker = marker(source_revision)?;
    sqlx::query(
        "INSERT INTO revisions(document_id,revision,name,hash,snapshot,updated_at,deleted,encoding)
         VALUES(?,?,?,?,?,?,?,2)",
    )
    .bind(id)
    .bind(revision)
    .bind(name)
    .bind(hash)
    .bind(marker.as_slice())
    .bind(updated_at)
    .bind(deleted)
    .execute(&mut **tx)
    .await
    .map_err(db)?;
    sqlx::query(
        "INSERT INTO revision_snapshot_refs(document_id,revision,source_revision) VALUES(?,?,?)",
    )
    .bind(id)
    .bind(revision)
    .bind(source_revision)
    .execute(&mut **tx)
    .await
    .map_err(db)?;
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
    Ok(Entry {
        id: id.to_owned(),
        name: name.to_owned(),
        revision,
        hash: hash.to_owned(),
        updated_at,
        deleted,
    })
}
