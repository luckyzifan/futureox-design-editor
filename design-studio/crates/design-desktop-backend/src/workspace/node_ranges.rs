//! A derived, sparse B-tree for point and batched lookups in immutable
//! revisions. No duplicated node bodies. All offsets are local to the
//! canonical envelope, never user-provided JSON pointers or file offsets.
use super::{
    Entry, Result, WorkspaceStore, corrupt, db, entry, hash, invalid, migration_step, not_found,
    validate_id, validate_node_id, validate_revision,
};
use crate::workspace_snapshot::{self, Kind};
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use sqlx::{Row, SqliteConnection};
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

const GROUP: usize = 128;
const RANGE_BYTES: usize = 192 * 1024;
const MAX_REFS: usize = 256 * 1024;
const CREATE: &str = "CREATE TABLE IF NOT EXISTS revision_node_ranges(
    document_id TEXT NOT NULL, revision INTEGER NOT NULL, first_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL, in_block INTEGER NOT NULL, byte_count INTEGER NOT NULL,
    asset_refs BLOB NOT NULL, proof TEXT NOT NULL,
    PRIMARY KEY(document_id,revision,first_id),
    FOREIGN KEY(document_id,revision) REFERENCES revisions(document_id,revision) ON DELETE CASCADE
) WITHOUT ROWID";

pub(super) async fn ensure(conn: &mut SqliteConnection) -> Result<()> {
    sqlx::query(CREATE)
        .execute(conn)
        .await
        .map_err(migration_step)?;
    Ok(())
}

#[derive(Deserialize)]
struct Envelope {
    document: Nodes,
    resources: Vec<Reference>,
}
#[derive(Deserialize)]
struct Nodes {
    #[serde(deserialize_with = "ranges")]
    nodes: Vec<Span>,
}
struct Span {
    first: String,
    start: usize,
    end: usize,
    refs: Vec<(String, String)>,
}

// Borrow individual canonical node values from the encoded envelope.
// Only group boundaries survive the scan, with no second complete key map.
fn ranges<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Vec<Span>, D::Error> {
    struct Groups;
    impl<'de> serde::de::Visitor<'de> for Groups {
        type Value = Vec<Span>;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("ordered authored nodes")
        }
        fn visit_map<A: serde::de::MapAccess<'de>>(
            self,
            mut map: A,
        ) -> std::result::Result<Self::Value, A::Error> {
            let mut spans: Vec<Span> = Vec::new();
            let mut prior = None;
            let mut count = 0;
            while let Some((key, raw)) = map.next_entry::<&'de str, &'de RawValue>()? {
                if prior.is_some_and(|old: &str| old >= key) {
                    return Err(serde::de::Error::custom("Unordered node keys"));
                }
                prior = Some(key);
                let start = raw.get().as_ptr() as usize;
                let end = start + raw.get().len();
                if let Some(span) = spans.last_mut()
                    && count < GROUP
                    && end - span.start <= RANGE_BYTES
                {
                    span.end = end;
                    count += 1;
                } else {
                    spans.push(Span {
                        first: key.to_owned(),
                        start,
                        end,
                        refs: Vec::new(),
                    });
                    count = 1;
                }
            }
            Ok(spans)
        }
    }
    deserializer.deserialize_map(Groups)
}
#[derive(Deserialize)]
struct Reference {
    pointer: String,
    hash: String,
    kind: Kind,
}

#[derive(Clone)]
pub(super) struct Group {
    first: String,
    ordinal: usize,
    skip: usize,
    size: usize,
    assets: Vec<u8>,
    data_hash: String,
}

// This is an optional accelerator. Unsupported historical layouts and
// noncanonical ordering keep the independent full verification path.
pub(super) fn index(bytes: &[u8], blocks: &[(Range<usize>, String)]) -> Option<Vec<Group>> {
    if blocks.is_empty() {
        return None;
    }
    let envelope: Envelope = serde_json::from_slice(bytes).ok()?;
    let mut spans = envelope.document.nodes;
    for r in envelope.resources {
        if let Some(tail) = r.pointer.strip_prefix("/nodes/") {
            let (id, _) = tail.split_once('/')?;
            if r.kind != Kind::Image {
                return None;
            }
            let i = spans
                .partition_point(|s| s.first.as_str() <= id)
                .checked_sub(1)?;
            spans[i].refs.push((r.pointer, r.hash));
        }
    }
    let mut groups = Vec::with_capacity(spans.len());
    let origin = bytes.as_ptr() as usize;
    for span in spans {
        let first = span.first;
        let start = span.start.checked_sub(origin)?;
        let end = span.end.checked_sub(origin)?;
        let assets = serde_json::to_vec(&span.refs).ok()?;
        if assets.len() > MAX_REFS {
            return None;
        }
        let ordinal = blocks.partition_point(|(range, _)| range.end <= start);
        let skip = start.checked_sub(blocks.get(ordinal)?.0.start)?;
        groups.push(Group {
            first,
            ordinal,
            skip,
            size: end - start,
            assets,
            data_hash: hash(bytes.get(start..end)?),
        });
    }
    Some(groups)
}

impl Group {
    pub(super) fn retained(&self) -> usize {
        self.first.capacity() + self.assets.capacity() + self.data_hash.capacity()
    }
    pub(super) fn refresh(
        &mut self,
        blocks: &[(Range<usize>, String)],
        bytes: &[u8],
        changed: &[Range<usize>],
    ) {
        let start = blocks[self.ordinal].0.start + self.skip;
        let span = start..start + self.size;
        if super::blocks::overlaps(changed, &span) {
            self.data_hash = hash(&bytes[span]);
        }
    }

    fn proof(&self, id: &str, revision: i64, document_hash: &str) -> String {
        let mut digest = futureox_design_kernel::native_accel::Sha256Stream::new();
        for part in [
            id.as_bytes(),
            &revision.to_le_bytes(),
            document_hash.as_bytes(),
            self.first.as_bytes(),
            &(self.ordinal as u64).to_le_bytes(),
            &(self.skip as u64).to_le_bytes(),
            &(self.size as u64).to_le_bytes(),
            self.data_hash.as_bytes(),
            &self.assets,
        ] {
            digest.update(part);
        }
        crate::digest_hex(&digest.finalize()[..])
    }
    pub(super) async fn publish_batch(
        groups: &[Group],
        conn: &mut SqliteConnection,
        id: &str,
        revision: i64,
        document_hash: &str,
    ) -> Result<()> {
        for chunk in groups.chunks(32) {
            let mut qb = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
                "INSERT INTO revision_node_ranges(document_id,revision,first_id,ordinal,in_block,byte_count,asset_refs,proof) ",
            );
            qb.push_values(chunk, |mut b, group| {
                b.push_bind(id)
                    .push_bind(revision)
                    .push_bind(&group.first)
                    .push_bind(group.ordinal as i64)
                    .push_bind(group.skip as i64)
                    .push_bind(group.size as i64)
                    .push_bind(&group.assets)
                    .push_bind(group.proof(id, revision, document_hash));
            });
            qb.build().execute(&mut *conn).await.map_err(db)?;
        }
        Ok(())
    }
}

fn damaged() -> crate::BackendError {
    corrupt("Invalid workspace node range")
}

async fn read_group(
    conn: &mut SqliteConnection,
    revision: &Entry,
    block_count: usize,
    row: &sqlx::sqlite::SqliteRow,
    requested: &BTreeSet<String>,
    out: &mut serde_json::Map<String, Value>,
    remaining: &mut usize,
) -> Result<()> {
    let first: String = row.try_get("first_id").map_err(db)?;
    validate_node_id(&first).map_err(|_| damaged())?;
    let number = |name: &str| {
        usize::try_from(row.try_get::<i64, _>(name).map_err(db)?).map_err(|_| damaged())
    };
    let size = number("byte_count")?;
    let ordinal = number("ordinal")?;
    let skip = number("in_block")?;
    let assets = row
        .try_get::<Option<Vec<u8>>, _>("asset_refs")
        .map_err(db)?
        .ok_or_else(damaged)?;
    if size == 0
        || size > crate::document_byte_limit()
        || skip >= 256 * 1024
        || ordinal >= block_count
    {
        return Err(damaged());
    }
    let prefix = format!("{{\"{}\":", first);
    let mut body = prefix.as_bytes().to_vec();
    let end = prefix.len() + size;
    body.try_reserve(size + 1).map_err(|_| damaged())?;
    let mut next = ordinal;
    while body.len() < end {
        if next >= block_count {
            return Err(damaged());
        }
        let part=sqlx::query("SELECT r.digest, CASE WHEN length(b.payload) BETWEEN 1 AND 262144 THEN b.payload END AS payload
            FROM revision_blocks r JOIN snapshot_blocks b USING(document_id,digest)
            WHERE r.document_id=? AND r.revision=? AND r.ordinal=? AND length(r.digest)=64")
            .bind(&revision.id).bind(revision.revision).bind(next as i64).fetch_optional(&mut *conn).await.map_err(db)?.ok_or_else(damaged)?;
        let block = part
            .try_get::<Option<Vec<u8>>, _>("payload")
            .map_err(db)?
            .ok_or_else(damaged)?;
        if hash(&block) != part.try_get::<&str, _>("digest").map_err(db)? {
            return Err(damaged());
        }
        let offset = if next == ordinal { skip } else { 0 };
        if offset >= block.len() {
            return Err(damaged());
        }
        let take = (block.len() - offset).min(end - body.len());
        if body.len() + take < end && block.len() < 64 * 1024 {
            return Err(damaged());
        }
        body.extend_from_slice(&block[offset..offset + take]);
        next += 1;
    }
    let group = Group {
        first,
        ordinal,
        skip,
        size,
        assets,
        data_hash: hash(&body[prefix.len()..]),
    };
    if group.proof(&revision.id, revision.revision, &revision.hash)
        != row.try_get::<&str, _>("proof").map_err(db)?
    {
        return Err(damaged());
    }
    // The span starts at the first value and ends at the final value,
    // retaining the canonical keys and separators of intervening records.
    body.push(b'}');
    let rows: BTreeMap<String, &RawValue> = serde_json::from_slice(&body).map_err(|_| damaged())?;
    let mut selected = serde_json::Map::new();
    for (id, raw) in rows {
        if !requested.contains(&id) {
            continue;
        }
        *remaining = remaining.checked_sub(raw.get().len()).ok_or_else(damaged)?;
        let node: Value = serde_json::from_str(raw.get()).map_err(|_| damaged())?;
        if node.get("id").and_then(Value::as_str) != Some(&id) {
            return Err(damaged());
        }
        selected.insert(id, node);
    }
    let references: Vec<(String, String)> =
        serde_json::from_slice(&group.assets).map_err(|_| damaged())?;
    if !references.is_empty() {
        let mut partial = json!({});
        partial["nodes"] = Value::Object(selected);
        let allowed = workspace_snapshot::resource_paths(&partial);
        for (pointer, digest) in references {
            let key = pointer
                .strip_prefix("/nodes/")
                .and_then(|v| v.split_once('/'))
                .ok_or_else(damaged)?
                .0;
            if !requested.contains(key) {
                continue;
            }
            if allowed.get(&pointer) != Some(&Kind::Image) {
                return Err(damaged());
            }
            let slot = partial
                .pointer_mut(&pointer)
                .filter(|v| v.is_null())
                .ok_or_else(damaged)?;
            let present:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM revision_assets WHERE document_id=? AND revision=? AND asset_hash=?)")
                .bind(&revision.id).bind(revision.revision).bind(&digest).fetch_one(&mut *conn).await.map_err(db)?;
            if !present {
                return Err(damaged());
            }
            let asset = workspace_snapshot::checked_asset(conn, &digest, Kind::Image).await?;
            *remaining = remaining.checked_sub(asset.len()).ok_or_else(damaged)?;
            *slot = Value::String(asset);
        }
        let Value::Object(nodes) = partial["nodes"].take() else {
            return Err(damaged());
        };
        selected = nodes;
    }
    out.extend(selected);
    Ok(())
}

impl WorkspaceStore {
    /// Read-only projection. Never adopt a partial view as a document or use
    /// it to admit writes. Full open/restore always revalidates every block.
    pub async fn read_nodes(
        &self,
        id: &str,
        revision: i64,
        node_ids: Vec<String>,
    ) -> Result<Value> {
        validate_id(id)?;
        validate_revision(revision)?;
        if !(1..=128).contains(&node_ids.len()) {
            return Err(invalid("Expected 1 to 128 node IDs"));
        }
        let mut requested = BTreeSet::new();
        for node in node_ids {
            validate_node_id(&node)?;
            if !requested.insert(node) {
                return Err(invalid("Duplicate node ID"));
            }
        }
        let mut tx = self.sqlite().await.begin().await.map_err(db)?;
        let row=sqlx::query("SELECT document_id,revision,name,hash,updated_at,deleted,encoding,
            CASE WHEN length(snapshot)<=? THEN snapshot END AS snapshot FROM revisions WHERE document_id=? AND revision=?")
            .bind(workspace_snapshot::snapshot_byte_limit() as i64).bind(id).bind(revision)
            .fetch_optional(&mut *tx).await.map_err(db)?.ok_or_else(not_found)?;
        let e = entry(&row)?;
        let indexed: bool = if self.schema_version == super::SCHEMA_VERSION && !self.read_only {
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM revision_node_ranges WHERE document_id=? AND revision=?)")
                .bind(id).bind(revision).fetch_one(&mut *tx).await.map_err(db)?
        } else {
            false
        };
        let mut out = serde_json::Map::new();
        if indexed {
            let (header, encoding) = super::blocks::snapshot_row(&row)?;
            if encoding != 2 {
                return Err(damaged());
            }
            let (_, block_count) = super::blocks::dimensions(&header)?.ok_or_else(damaged)?;
            let mut remaining = crate::document_byte_limit();
            for node in &requested {
                if out.contains_key(node) {
                    continue;
                }
                let range=sqlx::query("SELECT CASE WHEN length(first_id) BETWEEN 1 AND 128 THEN first_id END AS first_id,ordinal,in_block,byte_count,CASE WHEN length(asset_refs)<=? THEN asset_refs END AS asset_refs,CASE WHEN length(proof)=64 THEN proof END AS proof
                    FROM revision_node_ranges WHERE document_id=? AND revision=? AND first_id<=? ORDER BY first_id DESC LIMIT 1")
                    .bind(MAX_REFS as i64).bind(id).bind(revision).bind(node).fetch_optional(&mut *tx).await.map_err(db)?.ok_or_else(not_found)?;
                read_group(
                    &mut tx,
                    &e,
                    block_count,
                    &range,
                    &requested,
                    &mut out,
                    &mut remaining,
                )
                .await?;
                if !out.contains_key(node) {
                    return Err(not_found());
                }
            }
        } else {
            let mut opened = super::opened(&mut tx, &row).await?;
            let nodes = opened
                .document
                .get_mut("nodes")
                .and_then(Value::as_object_mut)
                .ok_or_else(damaged)?;
            for key in requested {
                out.insert(key.clone(), nodes.remove(&key).ok_or_else(not_found)?);
            }
        }
        tx.commit().await.map_err(db)?;
        let mut result = serde_json::to_value(e).map_err(|_| damaged())?;
        result["nodes"] = Value::Object(out);
        Ok(result)
    }
}
