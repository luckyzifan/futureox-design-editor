//! Storage layout under the existing v2 asset envelope. Every revision
//! independently addresses immutable blocks; no delta chain to replay or pin.
use super::{BackendError, Entry, Result, corrupt, db, hash, migration_step};
use crate::workspace_snapshot::{Asset, Encoded, snapshot_byte_limit};
use serde_json::Value;
use sqlx::{Row, SqliteConnection, SqlitePool};
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

const MAGIC: &[u8; 4] = b"FXB1";
const HEADER: usize = 16;
const THRESHOLD: usize = 1024 * 1024;
const MIN_BLOCK: usize = 64 * 1024;
const MAX_BLOCK: usize = 256 * 1024;
const READ_BATCH: i64 = 16;

// A rolling Gear boundary resynchronizes after variable-length edits. It
// selects cuts only. Every block still has a full content digest and every
// restored document passes the existing whole-document verification.
const GEAR: [u64; 256] = {
    let mut words = [0; 256];
    let mut n = 0;
    let mut state = 0x8422_2325_cbf2_9ce4_u64;
    while n < words.len() {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        words[n] = state;
        n += 1;
    }
    words
};

fn boundary(data: &[u8]) -> usize {
    if data.len() <= MIN_BLOCK {
        return data.len();
    }
    let last = data.len().min(MAX_BLOCK);
    let mut fingerprint = 0_u64;
    for (offset, &byte) in data[MIN_BLOCK - 64..last].iter().enumerate() {
        fingerprint = (fingerprint << 1).wrapping_add(GEAR[usize::from(byte)]);
        if offset >= 63 && fingerprint >> 48 == 0 {
            return MIN_BLOCK + offset - 63;
        }
    }
    last
}

/// A warm document may bypass decoding, but never proof of the stored base.
/// Retain only the ordered block identities, charged to the delta LRU.
pub(super) struct Directory {
    header: [u8; HEADER],
    digests: Vec<String>,
}

impl Directory {
    pub(super) fn bytes(&self) -> usize {
        std::mem::size_of::<Self>()
            + self.digests.capacity() * std::mem::size_of::<String>()
            + self.digests.iter().map(String::capacity).sum::<usize>()
    }

    async fn verify(
        &self,
        connection: &mut SqliteConnection,
        id: &str,
        revision: i64,
        incoming: &[(Range<usize>, String)],
    ) -> Result<()> {
        let valid: bool = sqlx::query_scalar(
            "SELECT encoding=2 AND snapshot=? FROM revisions WHERE document_id=? AND revision=?",
        )
        .bind(self.header.as_slice())
        .bind(id)
        .bind(revision)
        .fetch_one(&mut *connection)
        .await
        .map_err(db)?;
        let rows = sqlx::query(
            "SELECT r.ordinal,CASE WHEN length(r.digest)=64 THEN r.digest END AS digest
            FROM revision_blocks r JOIN snapshot_blocks b USING(document_id,digest)
            WHERE r.document_id=? AND r.revision=? ORDER BY r.ordinal LIMIT ?",
        )
        .bind(id)
        .bind(revision)
        .bind(self.digests.len() as i64 + 1)
        .fetch_all(&mut *connection)
        .await
        .map_err(db)?;
        if !valid || rows.len() != self.digests.len() {
            return Err(corrupt("Cached workspace block directory changed"));
        }
        let mut checked: BTreeSet<&str> = incoming.iter().map(|(_, key)| key.as_str()).collect();
        for (index, (row, expected)) in rows.iter().zip(&self.digests).enumerate() {
            let digest: Option<&str> = row.try_get("digest").map_err(db)?;
            if row.try_get::<i64, _>("ordinal").map_err(db)? != index as i64
                || digest != Some(expected.as_str())
            {
                return Err(corrupt("Cached workspace block identity changed"));
            }
            // Shared payloads get exact byte comparison during publish below.
            // Validate a departing payload here even though it will not be
            // referenced by the candidate. Both checks run under one lock.
            if checked.insert(expected) {
                let bytes: Option<Vec<u8>> = sqlx::query_scalar(
                    "SELECT CASE WHEN length(payload) BETWEEN 1 AND ? THEN payload END
                     FROM snapshot_blocks WHERE document_id=? AND digest=?",
                )
                .bind(MAX_BLOCK as i64)
                .bind(id)
                .bind(expected)
                .fetch_one(&mut *connection)
                .await
                .map_err(db)?;
                if !bytes.is_some_and(|b| hash(&b) == *expected) {
                    return Err(corrupt("Cached workspace block payload changed"));
                }
            }
        }
        Ok(())
    }
}

pub(super) fn overlaps(changed: &[Range<usize>], target: &Range<usize>) -> bool {
    let i = changed.partition_point(|v| v.end <= target.start);
    changed.get(i).is_some_and(|v| v.start < target.end)
}

#[derive(Clone)]
pub(super) struct Layout {
    header: [u8; HEADER],
    blocks: Vec<(Range<usize>, String)>,
    ranges: Vec<super::node_ranges::Group>,
}
impl Layout {
    pub(super) fn charge(&self) -> usize {
        self.blocks.capacity() * std::mem::size_of::<(Range<usize>, String)>()
            + self.blocks.iter().map(|(_, h)| h.capacity()).sum::<usize>()
            + self.ranges.capacity() * std::mem::size_of::<super::node_ranges::Group>()
            + self
                .ranges
                .iter()
                .map(super::node_ranges::Group::retained)
                .sum::<usize>()
    }
    // Equal-width edits preserve the prior bounds. Keep every unchanged
    // block and range checksum, including the suffix after the last edit.
    pub(super) fn publish_image(
        &mut self,
        bytes: std::sync::Arc<Vec<u8>>,
        assets: BTreeMap<String, Asset>,
        changed: &[Range<usize>],
    ) -> Snapshot {
        for (range, digest) in &mut self.blocks {
            if overlaps(changed, range) {
                *digest = hash(&bytes[range.clone()]);
            }
        }
        for range in &mut self.ranges {
            range.refresh(&self.blocks, &bytes, changed);
        }
        Snapshot {
            bytes,
            assets,
            header: self.header,
            blocks: self.blocks.clone(),
            ranges: self.ranges.clone(),
            previous: None,
        }
    }
}
pub(super) struct Snapshot {
    pub(super) previous: Option<Directory>,
    pub(super) assets: BTreeMap<String, Asset>,
    bytes: std::sync::Arc<Vec<u8>>,
    header: [u8; HEADER],
    blocks: Vec<(Range<usize>, String)>,
    ranges: Vec<super::node_ranges::Group>,
}

impl Snapshot {
    pub(super) fn encode(schema: i64, Encoded { bytes, assets }: Encoded) -> Self {
        Self::from_shared(schema, std::sync::Arc::new(bytes), assets)
    }
    pub(super) fn layout(&self) -> Layout {
        Layout {
            header: self.header,
            blocks: self.blocks.clone(),
            ranges: self.ranges.clone(),
        }
    }
    pub(super) fn encoded(&self) -> std::sync::Arc<Vec<u8>> {
        self.bytes.clone()
    }
    pub(super) fn from_shared(
        schema: i64,
        bytes: std::sync::Arc<Vec<u8>>,
        assets: BTreeMap<String, Asset>,
    ) -> Self {
        let mut blocks = Vec::new();
        let mut header = [0; HEADER];
        if schema == super::SCHEMA_VERSION && bytes.len() >= THRESHOLD {
            let mut start = 0;
            while start < bytes.len() {
                let end = start + boundary(&bytes[start..]);
                blocks.push((start..end, hash(&bytes[start..end])));
                start = end;
            }
            header[..4].copy_from_slice(MAGIC);
            header[4..12].copy_from_slice(&(bytes.len() as u64).to_le_bytes());
            header[12..].copy_from_slice(&(blocks.len() as u32).to_le_bytes());
        }
        Self {
            previous: None,
            ranges: super::node_ranges::index(&bytes, &blocks).unwrap_or_default(),
            assets,
            bytes,
            header,
            blocks,
        }
    }
}

impl Snapshot {
    pub(super) fn directory(&self) -> Option<Directory> {
        (!self.blocks.is_empty()).then(|| Directory {
            header: self.header,
            digests: self
                .blocks
                .iter()
                .map(|(_, digest)| digest.clone())
                .collect(),
        })
    }
    pub(super) fn inline(&self) -> &[u8] {
        if self.blocks.is_empty() {
            &self.bytes
        } else {
            &self.header
        }
    }

    /// Caller holds the very same IMMEDIATE transaction that validates the
    /// base revision, updates the head and stores the retry receipt.
    pub(super) async fn publish(
        &self,
        connection: &mut SqliteConnection,
        id: &str,
        revision: i64,
        document_hash: &str,
        is_new_document: bool,
    ) -> Result<()> {
        if let Some(previous) = &self.previous {
            previous
                .verify(connection, id, revision - 1, &self.blocks)
                .await?;
        }
        let mut verified = BTreeMap::<&str, &[u8]>::new();
        for (range, digest) in &self.blocks {
            let bytes = &self.bytes[range.clone()];
            // The writer lock is held throughout. A repeated block in this
            // snapshot only needs a slice comparison, not another BLOB bind.
            let same = if let Some(previous) = verified.get(digest.as_str()) {
                *previous == bytes
            } else if is_new_document {
                // Brand-new document (revision 1): no prior blocks exist for `id`;
                // PRIMARY KEY(document_id, digest) still enforces uniqueness fail-closed.
                sqlx::query(
                    "INSERT INTO snapshot_blocks(document_id,digest,payload) VALUES(?,?,?)",
                )
                .bind(id)
                .bind(digest)
                .bind(bytes)
                .execute(&mut *connection)
                .await
                .map_err(db)?;
                verified.insert(digest, bytes);
                true
            } else {
                // Check first: the steady state is a small edit to a large
                // document. Bind unchanged payloads just once without running
                // INSERT or materializing a second copy in the application.
                let identical: Option<bool> = sqlx::query_scalar(
                    "SELECT payload=? FROM snapshot_blocks WHERE document_id=? AND digest=?",
                )
                .bind(bytes)
                .bind(id)
                .bind(digest)
                .fetch_optional(&mut *connection)
                .await
                .map_err(db)?;
                if identical.is_none() {
                    sqlx::query(
                        "INSERT INTO snapshot_blocks(document_id,digest,payload) VALUES(?,?,?)",
                    )
                    .bind(id)
                    .bind(digest)
                    .bind(bytes)
                    .execute(&mut *connection)
                    .await
                    .map_err(db)?;
                }
                verified.insert(digest, bytes);
                identical != Some(false)
            };
            if !same {
                return Err(corrupt("Workspace snapshot block content mismatch"));
            }
        }
        for (chunk_idx, chunk) in self.blocks.chunks(64).enumerate() {
            let base_ordinal = chunk_idx * 64;
            let mut qb = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
                "INSERT INTO revision_blocks(document_id,revision,ordinal,digest) ",
            );
            qb.push_values(chunk.iter().enumerate(), |mut b, (offset, (_, digest))| {
                b.push_bind(id)
                    .push_bind(revision)
                    .push_bind((base_ordinal + offset) as i64)
                    .push_bind(digest.as_str());
            });
            qb.build().execute(&mut *connection).await.map_err(db)?;
        }
        super::node_ranges::Group::publish_batch(
            &self.ranges,
            connection,
            id,
            revision,
            document_hash,
        )
        .await?;
        Ok(())
    }
}

pub(super) async fn migrate(connection: &mut SqliteConnection) -> Result<()> {
    for statement in [
        "CREATE TABLE IF NOT EXISTS snapshot_blocks(
            document_id TEXT NOT NULL REFERENCES documents(id),digest TEXT NOT NULL CHECK(length(digest)=64),
            payload BLOB NOT NULL CHECK(typeof(payload)='blob' AND length(payload) BETWEEN 1 AND 262144),
            PRIMARY KEY(document_id,digest)) WITHOUT ROWID",
        "CREATE TABLE IF NOT EXISTS revision_blocks(
            document_id TEXT NOT NULL,revision INTEGER NOT NULL,ordinal INTEGER NOT NULL CHECK(ordinal>=0),
            digest TEXT NOT NULL,PRIMARY KEY(document_id,revision,ordinal),
            FOREIGN KEY(document_id,revision) REFERENCES revisions(document_id,revision) ON DELETE CASCADE,
            FOREIGN KEY(document_id,digest) REFERENCES snapshot_blocks(document_id,digest)) WITHOUT ROWID",
        "CREATE INDEX IF NOT EXISTS block_owners ON revision_blocks(document_id,digest)",
        "CREATE TRIGGER IF NOT EXISTS retire_snapshot_block AFTER DELETE ON revision_blocks
            BEGIN DELETE FROM snapshot_blocks WHERE document_id=OLD.document_id AND digest=OLD.digest
            AND NOT EXISTS(SELECT 1 FROM revision_blocks WHERE document_id=OLD.document_id AND digest=OLD.digest); END",
        "PRAGMA user_version=9",
    ] {
        sqlx::query(statement).execute(&mut *connection).await.map_err(migration_step)?;
    }
    Ok(())
}

pub(super) async fn inspect(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "SELECT b.document_id,b.digest,length(b.payload),r.revision,r.ordinal
        FROM revision_blocks r JOIN snapshot_blocks b USING(document_id,digest) LIMIT 0",
    )
    .execute(pool)
    .await
    .map_err(|_| corrupt("Required snapshot block schema is missing"))?;
    let count:i64=sqlx::query_scalar("SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name='retire_snapshot_block' AND tbl_name='revision_blocks'")
        .fetch_one(pool).await.map_err(db)?;
    if count != 1 {
        return Err(corrupt("Snapshot block retention trigger is missing"));
    }
    Ok(())
}

// Transfer a bounded window of verified bytes to a blocking parser. EOF is
// signaled by dropping the sender, including on SQL errors and cancellation.
struct Reader {
    input: tokio::sync::mpsc::Receiver<Vec<u8>>,
    current: std::io::Cursor<Vec<u8>>,
}
impl std::io::Read for Reader {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if out.is_empty() {
            return Ok(0);
        }
        loop {
            let read = self.current.read(out)?;
            if read > 0 {
                return Ok(read);
            }
            let Some(next) = self.input.blocking_recv() else {
                return Ok(0);
            };
            self.current = std::io::Cursor::new(next);
        }
    }
}

/// Only the private binary marker selects the block layout. JSON strings,
/// attached files and unknown authored fields cannot select another reader.
pub(super) fn dimensions(header: &[u8]) -> Result<Option<(usize, usize)>> {
    if !header.starts_with(MAGIC) {
        return Ok(None);
    }
    let invalid = || corrupt("Invalid workspace snapshot block directory");
    if header.len() != HEADER {
        return Err(invalid());
    }
    let size = u64::from_le_bytes(header[4..12].try_into().map_err(|_| invalid())?);
    if size > snapshot_byte_limit() as u64 {
        return Err(crate::BackendError::new(
            futureox_design_foundation::error_codes::DOCUMENT_RESOURCE_LIMIT,
            "Snapshot exceeds this session's working-memory allowance; stored bytes retained",
        ));
    }
    let size = size as usize;
    let count = u32::from_le_bytes(header[12..].try_into().map_err(|_| invalid())?) as usize;
    if size < THRESHOLD || count < size.div_ceil(MAX_BLOCK) || count > size.div_ceil(MIN_BLOCK) {
        return Err(invalid());
    }
    Ok(Some((size, count)))
}

pub(crate) async fn decode<T: serde::de::DeserializeOwned + Send + 'static>(
    connection: &mut SqliteConnection,
    header: &[u8],
    id: &str,
    revision: i64,
) -> Result<Option<T>> {
    let Some((size, count)) = dimensions(header)? else {
        return Ok(None);
    };
    let invalid = || corrupt("Invalid workspace snapshot block directory");
    let (sender, input) = tokio::sync::mpsc::channel(2);
    let parsed = tokio::task::spawn_blocking(move || {
        let reader = Reader {
            input,
            current: std::io::Cursor::new(Vec::new()),
        };
        serde_json::from_reader::<_, T>(std::io::BufReader::with_capacity(MIN_BLOCK, reader))
    });
    let mut received = 0usize;
    let mut next = 0;
    // Limit both the size of each SQLite result row and the number of rows
    // retained across awaits. Do not allocate an untrusted header's full size.
    loop {
        let rows = sqlx::query(
            "SELECT r.ordinal,CASE WHEN length(r.digest)=64 THEN r.digest END AS digest,
            CASE WHEN length(b.payload) BETWEEN 1 AND ? THEN b.payload END AS payload
            FROM revision_blocks r LEFT JOIN snapshot_blocks b USING(document_id,digest)
            WHERE r.document_id=? AND r.revision=? AND r.ordinal>=? ORDER BY r.ordinal LIMIT ?",
        )
        .bind(MAX_BLOCK as i64)
        .bind(id)
        .bind(revision)
        .bind(next as i64)
        .bind(READ_BATCH)
        .fetch_all(&mut *connection)
        .await
        .map_err(db)?;
        for row in &rows {
            let ordinal: i64 = row.try_get("ordinal").map_err(db)?;
            let digest: Option<&str> = row.try_get("digest").map_err(db)?;
            let payload: Option<Vec<u8>> = row.try_get("payload").map_err(db)?;
            let payload = payload.ok_or_else(invalid)?;
            if ordinal != next as i64
                || next >= count
                || payload.len() > size - received
                || (next + 1 < count && payload.len() < MIN_BLOCK)
                || digest != Some(hash(&payload).as_str())
            {
                return Err(invalid());
            }
            received += payload.len();
            sender.send(payload).await.map_err(|_| invalid())?;
            next += 1;
        }
        if rows.len() < READ_BATCH as usize {
            break;
        }
    }
    drop(sender);
    if next != count || received != size {
        return Err(invalid());
    }
    let decoded = parsed
        .await
        .map_err(|_| invalid())?
        .map_err(|_| invalid())?;
    Ok(Some(decoded))
}

pub(super) fn verify_snapshot(entry: &Entry, document: &Value, restored_hash: &str) -> Result<()> {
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
    Ok(())
}

pub(super) fn snapshot_row(row: &sqlx::sqlite::SqliteRow) -> Result<(Vec<u8>, i64)> {
    let bytes: Option<Vec<u8>> = row.try_get("snapshot").map_err(db)?;
    let bytes = bytes.ok_or_else(|| {
        BackendError::new(
            futureox_design_foundation::error_codes::DOCUMENT_RESOURCE_LIMIT,
            "Snapshot exceeds this session's working-memory allowance; stored bytes retained",
        )
    })?;
    let encoding: i64 = row.try_get("encoding").map_err(db)?;
    Ok((bytes, encoding))
}

#[cfg(test)]
mod tests;
