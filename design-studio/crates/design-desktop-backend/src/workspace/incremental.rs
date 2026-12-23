//! A cached canonical image belongs to one verified delta head. It is
//! consumed on lookup and only returned to the LRU after a durable write.
use super::{
    AssetKind, BTreeMap, Entry, Result, StagedRevision, Value, WorkspaceDelta, blocks, invalid,
};
use crate::workspace_snapshot::Asset;
mod overflow;
use futureox_design_kernel::native_accel::Sha256Stream;
use serde::Deserialize;
use serde_json::value::RawValue;
use std::{ops::Range, sync::Arc};

const STRIDE: usize = crate::workspace_snapshot::CHECKPOINT_STRIDE;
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
struct NodeLayout {
    open: usize,
    close: usize,
}
struct StructuralChecks {
    layout: NodeLayout,
    deleted: Vec<bool>,
    touched_present: Vec<bool>,
    inserted: Vec<String>,
}
struct PlannedInsert {
    key: [u8; 36],
    offset: usize,
    len: usize,
}
struct PlannedEdit {
    span: Span,
    data: Vec<u8>,
    inserts: Vec<PlannedInsert>,
}
struct StructuralPlan {
    edits: Vec<(Span, Vec<u8>)>,
    inserts: Vec<Vec<PlannedInsert>>,
    deleted: Vec<bool>,
}
struct Insertion {
    key: [u8; 36],
    value: Vec<u8>,
}
fn append_token(data: &mut Vec<u8>, inserts: &mut Vec<PlannedInsert>, token: &Insertion) {
    data.push(b'"');
    data.extend_from_slice(&token.key);
    data.extend_from_slice(b"\":");
    let offset = data.len();
    data.extend_from_slice(&token.value);
    inserts.push(PlannedInsert {
        key: token.key,
        offset,
        len: token.value.len(),
    });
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
    fn apply_edits(
        &mut self,
        mut edits: Vec<(Span, Vec<u8>)>,
        private: bool,
    ) -> Result<(Option<usize>, Vec<usize>)> {
        edits.sort_by_key(|(r, _)| (r.start, r.end));
        if edits.is_empty() {
            if private {
                self.equal_width = Some(Vec::new());
            }
            return Ok((None, Vec::new()));
        }
        let mut shifts = Vec::new();
        let mut destinations = Vec::with_capacity(edits.len());
        let mut shift = 0isize;
        let mut prior = self.body.start;
        for (span, bytes) in &edits {
            if span.start > span.end || span.start < prior || span.end > self.body.end {
                return Err(invalid("Overlapping cached JSON fields"));
            }
            prior = span.end;
            let destination = span
                .start
                .checked_add_signed(shift)
                .ok_or_else(|| invalid("Invalid cached JSON span"))?;
            destinations.push(destination);
            let delta = bytes.len() as isize - span.len() as isize;
            if delta != 0 {
                shift = shift
                    .checked_add(delta)
                    .ok_or_else(|| invalid("Invalid cached JSON span"))?;
                shifts.push((span.end, shift, span.start == span.end));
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
        let first = edits[0]
            .0
            .start
            .checked_sub(self.body.start)
            .ok_or_else(|| invalid("Invalid cached JSON span"))?;
        if shifts.is_empty() {
            if private {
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
            for (span, data) in &edits {
                bytes[span.clone()].copy_from_slice(data);
            }
            return Ok((Some(first), destinations));
        }
        let dirty = edits[0].0.start;
        let grows = shifts.iter().all(|(_, value, _)| *value >= 0);
        let shrinks = shifts.iter().all(|(_, value, _)| *value <= 0);
        let old_len = self.bytes.len();
        let mut in_place = false;
        if grows || shrinks {
            // Validate every destination before mutating; in-place growth also
            // falls back to the single-allocation path when reserve fails.
            for (index, (span, data)) in edits.iter().enumerate() {
                let destination = destinations[index];
                let replacement_end = destination
                    .checked_add(data.len())
                    .ok_or_else(|| invalid("Invalid cached JSON span"))?;
                let next_start = edits.get(index + 1).map_or(old_len, |(next, _)| next.start);
                let gap_len = next_start
                    .checked_sub(span.end)
                    .ok_or_else(|| invalid("Invalid cached JSON span"))?;
                let gap_end = replacement_end
                    .checked_add(gap_len)
                    .ok_or_else(|| invalid("Invalid cached JSON span"))?;
                let expected_end = edits
                    .get(index + 1)
                    .map_or(size, |_| destinations[index + 1]);
                if gap_end != expected_end || gap_end > size {
                    return Err(invalid("Invalid cached JSON span"));
                }
            }
            if let Some(bytes) = Arc::get_mut(&mut self.bytes) {
                if grows {
                    let extra = size
                        .checked_sub(old_len)
                        .ok_or_else(|| invalid("Invalid cached JSON span"))?;
                    if bytes.try_reserve_exact(extra).is_ok() {
                        bytes.resize(size, 0);
                        for index in (0..edits.len()).rev() {
                            let (span, data) = &edits[index];
                            let edit_dst = destinations[index];
                            let gap_dst = edit_dst + data.len();
                            let gap_src_end =
                                edits.get(index + 1).map_or(old_len, |(next, _)| next.start);
                            bytes.copy_within(span.end..gap_src_end, gap_dst);
                            bytes[edit_dst..gap_dst].copy_from_slice(data);
                        }
                        in_place = true;
                    }
                } else {
                    for index in 0..edits.len() {
                        let (span, data) = &edits[index];
                        let edit_dst = destinations[index];
                        let gap_dst = edit_dst + data.len();
                        let gap_src_end =
                            edits.get(index + 1).map_or(old_len, |(next, _)| next.start);
                        bytes[edit_dst..gap_dst].copy_from_slice(data);
                        bytes.copy_within(span.end..gap_src_end, gap_dst);
                    }
                    bytes.truncate(size);
                    in_place = true;
                }
            }
        }
        if !in_place {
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
        let translate = |point: usize, end: bool| -> Result<usize> {
            let index = if end {
                let mut index = shifts.partition_point(|(at, _, _)| *at < point);
                while index < shifts.len() && shifts[index].0 == point && !shifts[index].2 {
                    index += 1;
                }
                index
            } else {
                shifts.partition_point(|(at, _, _)| *at <= point)
            };
            point
                .checked_add_signed(if index == 0 { 0 } else { shifts[index - 1].1 })
                .ok_or_else(|| invalid("Invalid cached JSON span"))
        };
        for r in self
            .fields
            .iter_mut()
            .chain(self.rows.iter_mut().map(|(_, s)| s))
        {
            let start = translate(r.start, false)?;
            let end = translate(r.end, true)?;
            *r = start..end;
        }
        let body_end = self
            .body
            .end
            .checked_add_signed(shift)
            .filter(|end| *end <= self.bytes.len())
            .ok_or_else(|| invalid("Invalid cached JSON span"))?;
        self.body = self.body.start..body_end;
        if let Some(backing) = &mut self.backing
            && !backing.rewrite_suffix(dirty, &self.bytes)
        {
            self.backing = None;
        }
        Ok((Some(first), destinations))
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
        let (first, _) = self.apply_edits(edits, private.is_some())?;
        Ok(first)
    }
    fn nodes_layout(&self) -> Option<NodeLayout> {
        let bytes = self.bytes.as_slice();
        let body = &self.body;
        if self.rows.is_empty() {
            let root: BTreeMap<&str, &RawValue> =
                serde_json::from_slice(&bytes[body.clone()]).ok()?;
            let nodes = root.get("nodes")?;
            let raw: &str = nodes.get();
            if raw != "{}" {
                return None;
            }
            let open = (raw.as_ptr() as usize).checked_sub(bytes.as_ptr() as usize)?;
            if open < body.start || open + 1 >= body.end {
                return None;
            }
            if bytes.get(open) != Some(&b'{') || bytes.get(open + 1) != Some(&b'}') {
                return None;
            }
            return Some(NodeLayout {
                open,
                close: open + 1,
            });
        }
        let mut previous_key: Option<&[u8; 36]> = None;
        let mut previous_end: Option<usize> = None;
        let mut open = None;
        for (key, span) in &self.rows {
            if span.start > span.end || span.start < body.start || span.end > body.end {
                return None;
            }
            if let Some(previous) = previous_key
                && previous >= key
            {
                return None;
            }
            previous_key = Some(key);
            let name_start = span.start.checked_sub(39)?;
            if name_start < body.start {
                return None;
            }
            if bytes.get(name_start) != Some(&b'"')
                || bytes.get(name_start + 37) != Some(&b'"')
                || bytes.get(name_start + 38) != Some(&b':')
                || bytes.get(name_start + 1..name_start + 37)? != key.as_slice()
            {
                return None;
            }
            if let Some(previous_end) = previous_end {
                if name_start != previous_end + 1 || bytes.get(previous_end) != Some(&b',') {
                    return None;
                }
            } else {
                if name_start == 0 || bytes.get(name_start - 1) != Some(&b'{') {
                    return None;
                }
                open = Some(name_start - 1);
            }
            previous_end = Some(span.end);
        }
        let close = previous_end?;
        if bytes.get(close) != Some(&b'}') {
            return None;
        }
        Some(NodeLayout { open: open?, close })
    }
    fn structural_layout(
        &self,
        document: &Value,
        delta: &WorkspaceDelta,
    ) -> Option<StructuralChecks> {
        if !crate::workspace_snapshot::resource_paths(document).is_empty() {
            return None;
        }
        let layout = self.nodes_layout()?;
        let nodes = document.get("nodes")?.as_object()?;
        let deleted_ids: std::collections::BTreeSet<&str> = delta
            .deleted_nodes
            .iter()
            .flatten()
            .map(String::as_str)
            .collect();
        let upserted_ids: std::collections::BTreeSet<&str> = delta
            .upserted_nodes
            .as_ref()
            .map(|map| map.keys().map(String::as_str).collect())
            .unwrap_or_default();
        let node_ids: std::collections::BTreeSet<&str> =
            delta.nodes.keys().map(String::as_str).collect();
        let find_row = |id: &str| -> Option<usize> {
            self.rows
                .binary_search_by(|(key, _)| key.as_slice().cmp(id.as_bytes()))
                .ok()
        };
        for id in &deleted_ids {
            find_row(id)?;
        }
        let mut deleted = vec![false; self.rows.len()];
        let mut touched_present = vec![false; self.rows.len()];
        for (index, (key, _)) in self.rows.iter().enumerate() {
            let id = std::str::from_utf8(key).ok()?;
            if !deleted_ids.contains(id) && !upserted_ids.contains(id) && !node_ids.contains(id) {
                continue;
            }
            if nodes.contains_key(id) {
                touched_present[index] = true;
            } else if deleted_ids.contains(id)
                && !upserted_ids.contains(id)
                && !node_ids.contains(id)
            {
                deleted[index] = true;
            } else {
                return None;
            }
        }
        let mut inserted = Vec::new();
        for id in &upserted_ids {
            if nodes.get(*id).is_none() {
                return None;
            }
            if find_row(id).is_none() {
                if id.len() != 36 || !crate::valid_document_node_id(id) {
                    return None;
                }
                inserted.push((*id).to_owned());
            }
        }
        for id in &node_ids {
            if find_row(id).is_none() && !upserted_ids.contains(*id) {
                return None;
            }
            if nodes.get(*id).is_none() {
                return None;
            }
        }
        Some(StructuralChecks {
            layout,
            deleted,
            touched_present,
            inserted,
        })
    }
    fn structural_plan(
        &self,
        document: &Value,
        delta: &WorkspaceDelta,
    ) -> Result<Option<StructuralPlan>> {
        let Some(checks) = self.structural_layout(document, delta) else {
            return Ok(None);
        };
        let nodes = document
            .get("nodes")
            .and_then(Value::as_object)
            .ok_or_else(|| invalid("Missing cached node"))?;
        let mut plans: Vec<PlannedEdit> = Vec::new();
        let push = |plans: &mut Vec<PlannedEdit>, range: &Span, value: &Value| -> Result<()> {
            let bytes = crate::bounded_json(
                value,
                crate::document_byte_limit(),
                futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
            )?;
            if self.bytes[range.clone()] != bytes {
                plans.push(PlannedEdit {
                    span: range.clone(),
                    data: bytes,
                    inserts: Vec::new(),
                });
            }
            Ok(())
        };
        if delta.name.is_some() {
            push(&mut plans, &self.fields[0], &document["name"])?;
        }
        if delta.schema_version.is_some() {
            push(&mut plans, &self.fields[1], &document["schemaVersion"])?;
        }
        if delta.pages.is_some() {
            push(&mut plans, &self.fields[2], &document["pages"])?;
        }
        for (index, (key, span)) in self.rows.iter().enumerate() {
            if checks.deleted[index] || !checks.touched_present[index] {
                continue;
            }
            let id = std::str::from_utf8(key).map_err(|_| invalid("Missing cached node"))?;
            let node = nodes
                .get(id)
                .ok_or_else(|| invalid("Missing cached node"))?;
            push(&mut plans, span, node)?;
        }
        let mut insertions: Vec<Insertion> = Vec::with_capacity(checks.inserted.len());
        for id in &checks.inserted {
            let node = nodes
                .get(id)
                .ok_or_else(|| invalid("Missing cached node"))?;
            let bytes = crate::bounded_json(
                node,
                crate::document_byte_limit(),
                futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
            )?;
            let key: [u8; 36] = id
                .as_bytes()
                .try_into()
                .map_err(|_| invalid("Missing cached node"))?;
            insertions.push(Insertion { key, value: bytes });
        }
        insertions.sort_by_key(|insertion| insertion.key);
        let anchors: Vec<usize> = (0..self.rows.len())
            .filter(|index| !checks.deleted[*index])
            .collect();
        let layout = checks.layout;
        let mut position = 0usize;
        for gap in 0..=anchors.len() {
            let left = gap.checked_sub(1).map(|index| anchors[index]);
            let right = anchors.get(gap).copied();
            let start = position;
            if let Some(right) = right {
                while position < insertions.len() && insertions[position].key < self.rows[right].0 {
                    position += 1;
                }
            } else {
                position = insertions.len();
            }
            let tokens = &insertions[start..position];
            let old_start = left.map_or(0, |index| index + 1);
            let old_end = right.unwrap_or(self.rows.len());
            if tokens.is_empty() && old_start >= old_end {
                continue;
            }
            let span_start = left.map_or(layout.open + 1, |index| self.rows[index].1.end);
            let span_end = right.map_or(layout.close, |index| self.rows[index].1.start - 39);
            if span_start > span_end || span_start < self.body.start || span_end > self.body.end {
                return Err(invalid("Invalid cached JSON span"));
            }
            let mut data = Vec::new();
            let mut inserts = Vec::new();
            let left_exists = left.is_some();
            let right_exists = right.is_some();
            if left_exists {
                if tokens.is_empty() {
                    if right_exists {
                        data.push(b',');
                    }
                } else {
                    data.push(b',');
                    for (index, token) in tokens.iter().enumerate() {
                        if index > 0 {
                            data.push(b',');
                        }
                        append_token(&mut data, &mut inserts, token);
                    }
                    if right_exists {
                        data.push(b',');
                    }
                }
            } else if right_exists {
                if !tokens.is_empty() {
                    for (index, token) in tokens.iter().enumerate() {
                        if index > 0 {
                            data.push(b',');
                        }
                        append_token(&mut data, &mut inserts, token);
                    }
                    data.push(b',');
                }
            } else {
                for (index, token) in tokens.iter().enumerate() {
                    if index > 0 {
                        data.push(b',');
                    }
                    append_token(&mut data, &mut inserts, token);
                }
            }
            plans.push(PlannedEdit {
                span: span_start..span_end,
                data,
                inserts,
            });
        }
        if position != insertions.len() {
            return Ok(None);
        }
        plans.sort_by_key(|plan| (plan.span.start, plan.span.end));
        let mut edits = Vec::with_capacity(plans.len());
        let mut insert_metadata = Vec::with_capacity(plans.len());
        for plan in plans {
            edits.push((plan.span, plan.data));
            insert_metadata.push(plan.inserts);
        }
        Ok(Some(StructuralPlan {
            edits,
            inserts: insert_metadata,
            deleted: checks.deleted,
        }))
    }
    fn patch_structural(&mut self, plan: StructuralPlan) -> Result<Option<usize>> {
        self.equal_width = None;
        let old_len = self.rows.len();
        let (first, destinations) = self.apply_edits(plan.edits, true)?;
        if self.rows.len() != old_len {
            return Err(invalid("Missing cached node"));
        }
        let mut inserted = Vec::new();
        for (index, metadata) in plan.inserts.iter().enumerate() {
            let destination = *destinations
                .get(index)
                .ok_or_else(|| invalid("Missing cached node"))?;
            for meta in metadata {
                let start = destination
                    .checked_add(meta.offset)
                    .ok_or_else(|| invalid("Invalid cached JSON span"))?;
                let end = start
                    .checked_add(meta.len)
                    .ok_or_else(|| invalid("Invalid cached JSON span"))?;
                if end > self.bytes.len() {
                    return Err(invalid("Invalid cached JSON span"));
                }
                inserted.push((meta.key, start..end));
            }
        }
        inserted.sort_by(|left, right| left.0.cmp(&right.0));
        let deleted_count = plan.deleted.iter().filter(|deleted| **deleted).count();
        let mut final_rows = Vec::with_capacity(old_len - deleted_count + inserted.len());
        let mut inserted = inserted.into_iter().peekable();
        for (index, (key, span)) in self.rows.drain(..).enumerate() {
            if plan.deleted.get(index).copied().unwrap_or(false) {
                continue;
            }
            while let Some((inserted_key, _)) = inserted.peek() {
                if inserted_key < &key {
                    final_rows.push(inserted.next().unwrap());
                } else {
                    break;
                }
            }
            if let Some((inserted_key, _)) = inserted.peek()
                && inserted_key == &key
            {
                return Err(invalid("Missing cached node"));
            }
            final_rows.push((key, span));
        }
        final_rows.extend(inserted);
        self.rows = final_rows;
        Ok(first)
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
    #[cfg(test)]
    pub(super) last_structural: bool,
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
        let body_len = public
            .as_ref()
            .map_or(private.body.len(), |image| image.body.len());
        let expected_checkpoints = body_len / STRIDE;
        let checkpoints =
            if !staged.checkpoints.is_empty() && staged.checkpoints.len() == expected_checkpoints {
                staged.checkpoints.clone()
            } else {
                Vec::new()
            };
        let mut cache = Self {
            private,
            layout: staged.snapshot.layout(),
            public,
            checkpoints,
            digest: staged.digest.clone(),
            #[cfg(test)]
            last_prefix: 0,
            #[cfg(test)]
            last_structural: false,
        };
        if cache.checkpoints.len() != expected_checkpoints || expected_checkpoints == 0 {
            cache.checkpoints.clear();
            cache.refresh(0);
            (cache.digest == staged.digest).then_some(cache)
        } else {
            Some(cache)
        }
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
    pub(super) fn handles(&self, entry: &Entry, delta: &WorkspaceDelta, document: &Value) -> bool {
        if entry.hash != self.digest {
            return false;
        }
        if delta.deleted_nodes.is_none() && delta.upserted_nodes.is_none() {
            return true;
        }
        self.public.is_none() && self.private.structural_layout(document, delta).is_some()
    }
    pub(super) fn apply(
        &mut self,
        schema: i64,
        document: &Value,
        delta: &WorkspaceDelta,
        pointers: &Pointers,
    ) -> Result<(StagedRevision, usize)> {
        crate::validate_document(document)?;
        let structural = delta.deleted_nodes.is_some() || delta.upserted_nodes.is_some();
        #[cfg(test)]
        {
            self.last_structural = structural;
        }
        let changed = if structural {
            if self.public.is_some() || !pointers.is_empty() {
                return Err(invalid("Missing cached node"));
            }
            let plan = self
                .private
                .structural_plan(document, delta)?
                .ok_or_else(|| invalid("Missing cached node"))?;
            self.private.patch_structural(plan)?
        } else {
            self.private.patch(document, delta, Some(pointers))?
        };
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
                checkpoints: Vec::new(),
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
    let paths = crate::workspace_snapshot::resource_paths(document);
    let (staged, doc_bytes, next_pointers) = if paths.is_empty() {
        let (snapshot, digest, doc_bytes, checkpoints) =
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
                checkpoints,
            },
            doc_bytes,
            BTreeMap::new(),
        )
    } else {
        let (doc_bytes, digest, checkpoints) = if previous_bytes.is_none_or(Cache::eligible)
            && !verified_assets.is_empty()
        {
            let bytes = crate::document_bytes(document)?;
            let (digest, checkpoints) = crate::workspace_snapshot::hash_with_checkpoints(&bytes);
            let len = bytes.len();
            public = Some(bytes);
            (len, digest, checkpoints)
        } else {
            let (len, digest) = crate::document_digest_and_bytes(document)?;
            (len, digest, Vec::new())
        };
        let (mut staged, next_pointers) = StagedRevision::from_in_place_with_known(
            schema,
            document,
            digest,
            Some(paths),
            pointer_assets,
            verified_assets,
            |pointer| {
                !pointer
                    .strip_prefix("/nodes/")
                    .and_then(|rest| rest.split('/').next())
                    .is_some_and(|seg| touched_node_segments.contains(seg))
            },
        )?;
        staged.checkpoints = checkpoints;
        (staged, doc_bytes, next_pointers)
    };
    Ok((staged, doc_bytes, next_pointers, public))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    struct Rng(u32);
    impl Rng {
        fn next(&mut self) -> u32 {
            self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            self.0
        }
    }

    fn marker(index: u8) -> Vec<u8> {
        vec![0xf0, 0xed, index, 0xfa, 0xfb]
    }

    fn find_span(bytes: &[u8], needle: &[u8]) -> Span {
        let start = bytes
            .windows(needle.len())
            .position(|window| window == needle)
            .expect("preserved marker bytes");
        start..start + needle.len()
    }

    #[test]
    fn randomized_multi_span_edits_match_reference_for_unique_and_shared_bytes() {
        let mut rng = Rng(0x2468_ace1);
        let gaps = [
            (0usize, 6usize),
            (11, 24),
            (29, 50),
            (55, 82),
            (87, 106),
            (111, 139),
            (144, 165),
        ];
        let field_markers = [marker(0), marker(1), marker(2)];
        let row_markers = [marker(3), marker(4), marker(5)];
        let field_ranges = [6..11, 24..29, 50..55];
        let row_ranges = [82..87, 106..111, 139..144];
        let keys: [[u8; 36]; 3] = [[b'a'; 36], [b'b'; 36], [b'c'; 36]];
        let mut saw_grow = false;
        let mut saw_shrink = false;
        let mut saw_mixed = false;
        for trial in 0..160u32 {
            let ln = 165usize;
            let mut base = Vec::with_capacity(ln);
            for _ in 0..ln {
                base.push((rng.next() % 64 + 0x20) as u8);
            }
            for (range, bytes) in field_ranges.iter().zip(&field_markers) {
                base[range.clone()].copy_from_slice(bytes);
            }
            for (range, bytes) in row_ranges.iter().zip(&row_markers) {
                base[range.clone()].copy_from_slice(bytes);
            }
            let mut edits: Vec<(Span, Vec<u8>)> = Vec::new();
            for (gap_start, gap_end) in gaps {
                if rng.next() % 3 == 0 {
                    continue;
                }
                let start = gap_start + (rng.next() as usize % (gap_end - gap_start + 1));
                let remaining = gap_end - start;
                let old_len = if remaining == 0 {
                    0
                } else {
                    rng.next() as usize % (remaining + 1)
                };
                let mut new_len = rng.next() as usize % 8;
                if old_len == 0 && new_len == 0 {
                    new_len = 1;
                }
                let data: Vec<u8> = (0..new_len)
                    .map(|_| (rng.next() % 64 + 0x20) as u8)
                    .collect();
                edits.push((start..start + old_len, data));
            }
            if edits.is_empty() {
                edits.push((0..0, vec![b'a']));
            }
            let mut sorted = edits.clone();
            sorted.sort_by_key(|(range, _)| (range.start, range.end));
            let mut reference = Vec::new();
            let mut cursor = 0;
            let mut cumulative = 0isize;
            let mut all_nonneg = true;
            let mut all_nonpos = true;
            for (range, data) in &sorted {
                reference.extend_from_slice(&base[cursor..range.start]);
                reference.extend_from_slice(data);
                cursor = range.end;
                let delta = data.len() as isize - range.len() as isize;
                if delta != 0 {
                    cumulative += delta;
                    all_nonneg &= cumulative >= 0;
                    all_nonpos &= cumulative <= 0;
                }
            }
            reference.extend_from_slice(&base[cursor..]);
            if all_nonneg && !all_nonpos {
                saw_grow = true;
            } else if all_nonpos && !all_nonneg {
                saw_shrink = true;
            } else if !all_nonneg && !all_nonpos {
                saw_mixed = true;
            }
            let mut rows = Vec::new();
            for (key, range) in keys.iter().zip(&row_ranges) {
                rows.push((*key, range.clone()));
            }
            let base_shared = base.clone();
            let unique = Arc::new(base);
            let mut image = Image {
                bytes: unique,
                body: 0..ln,
                fields: field_ranges.clone(),
                rows: rows.clone(),
                equal_width: None,
                backing: None,
            };
            let (first, destinations) = image.apply_edits(edits.clone(), true).unwrap();
            assert_eq!(first, Some(sorted[0].0.start), "trial {trial}");
            let mut expected_destinations = Vec::new();
            let mut shift = 0isize;
            for (range, data) in &sorted {
                expected_destinations.push((range.start as isize + shift) as usize);
                shift += data.len() as isize - range.len() as isize;
            }
            assert_eq!(destinations, expected_destinations, "trial {trial}");
            assert_eq!(
                image.bytes.as_slice(),
                reference.as_slice(),
                "trial {trial}"
            );
            assert_eq!(image.body, 0..reference.len(), "trial {trial}");
            for (range, bytes) in image.fields.iter().zip(&field_markers) {
                assert_eq!(&reference[range.clone()], bytes.as_slice(), "trial {trial}");
                assert_eq!(range, &find_span(&reference, bytes), "trial {trial}");
            }
            for ((_, range), bytes) in image.rows.iter().zip(&row_markers) {
                assert_eq!(range, &find_span(&reference, bytes), "trial {trial}");
            }
            // Shared backing forces the allocate fallback and reversed edit order
            // verifies the in-place sort.
            let shared = Arc::new(base_shared);
            let mut shared_image = Image {
                bytes: shared.clone(),
                body: 0..ln,
                fields: field_ranges.clone(),
                rows,
                equal_width: None,
                backing: None,
            };
            let reversed: Vec<_> = edits.into_iter().rev().collect();
            let (second_first, second_destinations) =
                shared_image.apply_edits(reversed, true).unwrap();
            assert_eq!(second_first, first, "trial {trial}");
            assert_eq!(second_destinations, destinations, "trial {trial}");
            assert_eq!(
                shared_image.bytes.as_slice(),
                reference.as_slice(),
                "trial {trial}"
            );
            assert_eq!(shared_image.body, 0..reference.len(), "trial {trial}");
            assert_eq!(shared_image.fields, image.fields, "trial {trial}");
            assert_eq!(shared_image.rows, image.rows, "trial {trial}");
            drop(shared);
        }
        let equal_base = Arc::new(vec![b'a'; 40]);
        let mut equal = Image {
            bytes: equal_base,
            body: 0..40,
            fields: [30..32, 33..35, 36..38],
            rows: Vec::new(),
            equal_width: None,
            backing: None,
        };
        equal
            .apply_edits(vec![(3..5, vec![b'X'; 2]), (10..13, vec![b'Y'; 3])], true)
            .unwrap();
        assert_eq!(&equal.bytes[3..5], b"XX");
        assert_eq!(&equal.bytes[10..13], b"YYY");
        assert_eq!(equal.equal_width, Some(vec![3..5, 10..13]));
        assert!(saw_grow && saw_shrink && saw_mixed);
    }
}
