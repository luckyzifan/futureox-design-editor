//! A cached canonical image belongs to one verified delta head. It is
//! consumed on lookup and only returned to the LRU after a durable write.
use super::{
    AssetKind, BTreeMap, Entry, Result, StagedRevision, Value, WorkspaceDelta, blocks, hash,
    invalid,
};
use crate::workspace_snapshot::Asset;
mod overflow;
use futureox_design_kernel::native_accel::Sha256Stream;
use serde::Deserialize;
use serde_json::value::RawValue;
use std::{ops::Range, sync::Arc};

const STRIDE: usize = 256 * 1024;
type Pointers = BTreeMap<String, (String, AssetKind)>;
type Span = Range<usize>;
#[derive(Deserialize)]
struct Envelope<'a> {
    #[serde(borrow)]
    document: &'a RawValue,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Root<'a> {
    #[serde(borrow)]
    name: &'a RawValue,
    #[serde(borrow)]
    schema_version: &'a RawValue,
    #[serde(borrow)]
    pages: &'a RawValue,
    #[serde(borrow)]
    nodes: BTreeMap<&'a str, &'a RawValue>,
}
struct Image {
    bytes: Arc<Vec<u8>>,
    body: Span,
    fields: [Span; 3],
    rows: Vec<([u8; 36], Span)>,
    equal_width: Option<Vec<Span>>,
    backing: Option<overflow::Backing>,
}
impl Image {
    fn new(bytes: Arc<Vec<u8>>, envelope: bool) -> Option<Self> {
        let origin = bytes.as_ptr() as usize;
        let locate = |v: &RawValue| {
            let start = v.get().as_ptr() as usize - origin;
            start..start + v.get().len()
        };
        let body = if envelope {
            locate(serde_json::from_slice::<Envelope>(&bytes).ok()?.document)
        } else {
            0..bytes.len()
        };
        let root = serde_json::from_slice::<Root>(&bytes[body.clone()]).ok()?;
        let mut rows = Vec::with_capacity(root.nodes.len());
        for (key, value) in root.nodes {
            rows.push((key.as_bytes().try_into().ok()?, locate(value)));
        }
        let fields = [
            locate(root.name),
            locate(root.schema_version),
            locate(root.pages),
        ];
        Some(Self {
            bytes,
            body,
            rows,
            equal_width: None,
            backing: None,
            fields,
        })
    }
    fn charge(&self) -> usize {
        self.bytes.capacity() + self.rows.capacity() * std::mem::size_of::<([u8; 36], Span)>()
    }
    fn patch(
        &mut self,
        document: &Value,
        delta: &WorkspaceDelta,
        private: Option<&Pointers>,
    ) -> Result<Option<usize>> {
        let mut edits = Vec::new();
        let mut push = |range: &Span, value: &Value| -> Result<()> {
            let bytes = crate::bounded_json(
                value,
                crate::document_byte_limit(),
                futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
            )?;
            if self.bytes[range.clone()] != bytes {
                edits.push((range.clone(), bytes));
            }
            Ok(())
        };
        if delta.name.is_some() {
            push(&self.fields[0], &document["name"])?;
        }
        if delta.schema_version.is_some() {
            push(&self.fields[1], &document["schemaVersion"])?;
        }
        if delta.pages.is_some() {
            push(&self.fields[2], &document["pages"])?;
        }
        for key in delta.nodes.keys() {
            let row = self
                .rows
                .binary_search_by(|(id, _)| id.as_slice().cmp(key.as_bytes()))
                .map_err(|_| invalid("Missing cached node"))?;
            let node = &document["nodes"][key];
            let mut extracted = None;
            if let Some(pointers) = private.filter(|p| !p.is_empty()) {
                let prefix = format!("/nodes/{key}/");
                for (pointer, _) in pointers.range(prefix.clone()..) {
                    if !pointer.starts_with(&prefix) {
                        break;
                    }
                    let local = extracted.get_or_insert_with(|| node.clone());
                    let slot = local
                        .pointer_mut(&pointer[prefix.len() - 1..])
                        .filter(|v| v.is_string())
                        .ok_or_else(|| invalid("Asset changed outside workspace delta"))?;
                    *slot = Value::Null;
                }
            }
            push(&self.rows[row].1, extracted.as_ref().unwrap_or(node))?;
        }
        self.equal_width = None;
        if edits.is_empty() {
            if private.is_some() {
                self.equal_width = Some(Vec::new());
            }
            return Ok(None);
        }
        edits.sort_by_key(|(r, _)| r.start);
        let first = edits[0].0.start - self.body.start;
        let mut shift = 0isize;
        let mut shifts = Vec::new();
        let mut prior = self.body.start;
        for (span, bytes) in &edits {
            if span.start < prior || span.end > self.body.end {
                return Err(invalid("Overlapping cached JSON fields"));
            }
            prior = span.end;
            let delta = bytes.len() as isize - span.len() as isize;
            if delta != 0 {
                shift += delta;
                shifts.push((span.end, shift));
            }
        }
        let size = self
            .bytes
            .len()
            .checked_add_signed(shift)
            .filter(|n| *n <= crate::workspace_snapshot::snapshot_byte_limit())
            .ok_or_else(|| {
                crate::BackendError::new(
                    futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
                    "Edited snapshot exceeds its allowance",
                )
            })?;
        if shifts.is_empty() {
            if private.is_some() {
                self.equal_width = Some(edits.iter().map(|(r, _)| r.clone()).collect());
            }
            if let Some(backing) = &mut self.backing {
                // The cache slot was removed before staging. Failed optional
                // cache writes cannot publish changes or damage SQLite.
                if !backing.update(&edits) {
                    self.backing = None;
                }
            }
            let bytes = Arc::make_mut(&mut self.bytes);
            for (span, data) in edits {
                bytes[span].copy_from_slice(&data);
            }
        } else {
            let dirty = edits[0].0.start;
            // The common single-row edit only shifts the tail. A parked
            // image owns its rehydrated bytes and can reuse that allocation.
            if let [(range, replacement)] = edits.as_slice()
                && let Some(bytes) = Arc::get_mut(&mut self.bytes)
            {
                bytes
                    .try_reserve_exact(size.saturating_sub(bytes.len()))
                    .map_err(|_| invalid("Edited snapshot allocation failed"))?;
                bytes.splice(range.clone(), replacement.iter().copied());
            } else {
                // Merge disjoint spans in one pass even for mixed growth and shrinkage.
                let mut next = Vec::with_capacity(size);
                let mut start = 0;
                for (span, data) in edits {
                    next.extend_from_slice(&self.bytes[start..span.start]);
                    next.extend_from_slice(&data);
                    start = span.end;
                }
                next.extend_from_slice(&self.bytes[start..]);
                self.bytes = Arc::new(next);
            }
            let translate = |point: usize| -> Result<usize> {
                let i = shifts.partition_point(|(end, _)| *end <= point);
                point
                    .checked_add_signed(if i == 0 { 0 } else { shifts[i - 1].1 })
                    .ok_or_else(|| invalid("Invalid cached JSON span"))
            };
            for r in self
                .fields
                .iter_mut()
                .chain(self.rows.iter_mut().map(|(_, s)| s))
                .chain(std::iter::once(&mut self.body))
            {
                *r = translate(r.start)?..translate(r.end)?;
            }
            if let Some(backing) = &mut self.backing
                && !backing.rewrite_suffix(dirty, &self.bytes)
            {
                self.backing = None;
            }
        }
        Ok(Some(first))
    }
}

pub(super) struct Cache {
    private: Image,
    layout: blocks::Layout,
    public: Option<Image>,
    checkpoints: Vec<Sha256Stream>,
    digest: String,
    #[cfg(test)]
    pub(super) last_prefix: usize,
}
impl Cache {
    fn eligible(bytes: usize) -> bool {
        (STRIDE..=crate::document_byte_limit()).contains(&bytes)
    }
    pub(super) fn seed(
        staged: &StagedRevision,
        public: Option<Vec<u8>>,
        size: usize,
    ) -> Option<Self> {
        if !Self::eligible(size) {
            return None;
        }
        let private = Image::new(staged.snapshot.encoded(), true)?;
        let public = if staged.snapshot.assets.is_empty() {
            None
        } else {
            Some(Image::new(Arc::new(public?), false)?)
        };
        let mut cache = Self {
            private,
            layout: staged.snapshot.layout(),
            public,
            checkpoints: Vec::new(),
            digest: String::new(),
            #[cfg(test)]
            last_prefix: 0,
        };
        cache.refresh(0);
        (cache.digest == staged.digest).then_some(cache)
    }
    pub(super) fn charge(&self) -> usize {
        self.private.charge()
            + self.layout.charge()
            + self.public.as_ref().map_or(0, Image::charge)
            + self.checkpoints.capacity() * std::mem::size_of::<Sha256Stream>()
            + self.digest.capacity()
            + std::mem::size_of::<Self>()
    }
    fn refresh(&mut self, first: usize) {
        let image = self.public.as_ref().unwrap_or(&self.private);
        let body = &image.bytes[image.body.clone()];
        let checkpoint = (first / STRIDE).min(self.checkpoints.len());
        #[cfg(test)]
        {
            self.last_prefix = checkpoint * STRIDE;
        }
        let mut state = if checkpoint == 0 {
            Sha256Stream::new()
        } else {
            self.checkpoints[checkpoint - 1].clone()
        };
        self.checkpoints.truncate(checkpoint);
        for segment in body[checkpoint * STRIDE..].chunks(STRIDE) {
            state.update(segment);
            if segment.len() == STRIDE {
                self.checkpoints.push(state.clone());
            }
        }
        self.digest = crate::digest_hex(&state.finalize()[..]);
    }
    pub(super) fn handles(&self, entry: &Entry, delta: &WorkspaceDelta) -> bool {
        entry.hash == self.digest && delta.deleted_nodes.is_none() && delta.upserted_nodes.is_none()
    }
    pub(super) fn apply(
        &mut self,
        schema: i64,
        document: &Value,
        delta: &WorkspaceDelta,
        pointers: &Pointers,
    ) -> Result<(StagedRevision, usize)> {
        crate::validate_document(document)?;
        let changed = self.private.patch(document, delta, Some(pointers))?;
        let first = if let Some(public) = &mut self.public {
            public.patch(document, delta, None)?
        } else {
            changed
        };
        let len = self.public.as_ref().unwrap_or(&self.private).body.len();
        futureox_design_kernel::capacity::check_document_bytes(len)
            .map_err(|_| invalid("Workspace projection exceeds document allowance"))?;
        if let Some(offset) = first {
            self.refresh(offset);
        }
        let mut assets = BTreeMap::new();
        for (digest, kind) in pointers.values() {
            assets.entry(digest.clone()).or_insert_with(|| Asset {
                hash: digest.clone(),
                kind: *kind,
                value: String::new(),
            });
        }
        let snapshot = if let Some(spans) = self.private.equal_width.take() {
            self.layout
                .publish_image(self.private.bytes.clone(), assets, &spans)
        } else {
            let snapshot =
                blocks::Snapshot::from_shared(schema, self.private.bytes.clone(), assets);
            self.layout = snapshot.layout();
            snapshot
        };
        Ok((
            StagedRevision {
                id: document["id"]
                    .as_str()
                    .ok_or_else(|| invalid("Missing document ID"))?
                    .into(),
                name: document["name"]
                    .as_str()
                    .ok_or_else(|| invalid("Missing document name"))?
                    .into(),
                digest: self.digest.clone(),
                snapshot,
            },
            len,
        ))
    }
}
pub(super) fn cold(
    schema: i64,
    document: &mut Value,
    delta: &WorkspaceDelta,
    pointer_assets: &Pointers,
    verified_assets: &std::collections::BTreeSet<(String, AssetKind)>,
    previous_bytes: Option<usize>,
) -> Result<(StagedRevision, usize, Pointers, Option<Vec<u8>>)> {
    let mut touched_node_segments = std::collections::HashSet::new();
    for node_id in delta.nodes.keys() {
        touched_node_segments.insert(crate::workspace_snapshot::segment(node_id).into_owned());
    }
    if let Some(upserted) = &delta.upserted_nodes {
        for node_id in upserted.keys() {
            touched_node_segments.insert(crate::workspace_snapshot::segment(node_id).into_owned());
        }
    }
    if let Some(deleted) = &delta.deleted_nodes {
        for node_id in deleted {
            touched_node_segments.insert(crate::workspace_snapshot::segment(node_id).into_owned());
        }
    }
    let mut public = None;
    let (staged, doc_bytes, next_pointers) =
        if !crate::workspace_snapshot::has_resource_paths(document) {
            let (snapshot, digest, doc_bytes) =
                crate::workspace_snapshot::encode_plain_with_digest(document)?;
            let id = document["id"]
                .as_str()
                .ok_or_else(|| invalid("Missing document ID"))?
                .into();
            let name = document["name"]
                .as_str()
                .ok_or_else(|| invalid("Missing document name"))?
                .into();
            (
                StagedRevision {
                    id,
                    name,
                    digest,
                    snapshot: blocks::Snapshot::encode(schema, snapshot),
                },
                doc_bytes,
                BTreeMap::new(),
            )
        } else {
            let (doc_bytes, digest) =
                if previous_bytes.is_none_or(Cache::eligible) && !verified_assets.is_empty() {
                    let bytes = crate::document_bytes(document)?;
                    let info = (bytes.len(), hash(&bytes));
                    public = Some(bytes);
                    info
                } else {
                    crate::document_digest_and_bytes(document)?
                };
            let (staged, next_pointers) = StagedRevision::from_in_place_with_known(
                schema,
                document,
                digest,
                pointer_assets,
                verified_assets,
                |pointer| {
                    !pointer
                        .strip_prefix("/nodes/")
                        .and_then(|rest| rest.split('/').next())
                        .is_some_and(|seg| touched_node_segments.contains(seg))
                },
            )?;
            (staged, doc_bytes, next_pointers)
        };
    Ok((staged, doc_bytes, next_pointers, public))
}
