//! Bounded property commits against the native projection. The delta
//! cannot add IDs, remove fields or change ownership, pages or topology.
use super::super::{HistoryTransition, Session, check_cancel, commit, issue, rebuild_index, scene};
use super::{Projection, branch_index, equal, json_stream, raw_object, read_window};
use crate::Result;
use futureox_design_kernel::{capacity, large_json, scene::Node};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::atomic::AtomicBool};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Delta {
    working_document_id: String,
    node_id: String,
    set: BTreeMap<String, Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Batch {
    working_document_id: String,
    edits: Vec<Change>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Change {
    node_id: String,
    set: BTreeMap<String, Value>,
}

pub(super) fn apply(
    s: &mut Session,
    part: usize,
    root: usize,
    text: &str,
    cancel: &AtomicBool,
) -> Result<Value> {
    capacity::check_document_bytes(text.len()).map_err(issue)?;
    large_json::validate_fragment(text.as_bytes()).map_err(issue)?;
    let (kind, raw): (String, &serde_json::value::RawValue) =
        serde_json::from_str(text).map_err(issue)?;
    let batch = match kind.as_str() {
        "futureox.large-properties.v1" => {
            let delta: Delta = serde_json::from_str(raw.get()).map_err(issue)?;
            Batch {
                working_document_id: delta.working_document_id,
                edits: vec![Change {
                    node_id: delta.node_id,
                    set: delta.set,
                }],
            }
        }
        "futureox.large-properties.v2" => serde_json::from_str(raw.get()).map_err(issue)?,
        _ => return Err(issue("Invalid working-set property delta")),
    };
    if !(1..=128).contains(&batch.edits.len()) {
        return Err(issue("Invalid working-set property batch size"));
    }
    // The native session lock fences the working set throughout the edit.
    let mut projection = s
        .projection
        .take()
        .ok_or_else(|| issue("Reload the canvas working set"))?;
    let result = apply_to_projection(s, &mut projection, part, root, batch, cancel);
    s.projection = Some(projection);
    result
}

fn changed_node(slot: &Node, delta: &Change) -> Result<Node> {
    if delta.set.is_empty() {
        return Err(issue("Empty working-set property edit"));
    }
    let mut candidate = slot.clone();
    for (field, value) in &delta.set {
        match field.as_str() {
            "name" => {
                candidate.name = value
                    .as_str()
                    .ok_or_else(|| issue("Invalid node name"))?
                    .into()
            }
            "transform" => {
                candidate.transform = serde_json::from_value(value.clone()).map_err(issue)?
            }
            "width" => candidate.width = value.as_f64().ok_or_else(|| issue("Invalid width"))?,
            "height" => candidate.height = value.as_f64().ok_or_else(|| issue("Invalid height"))?,
            "opacity" => {
                candidate.opacity = value.as_f64().ok_or_else(|| issue("Invalid opacity"))?
            }
            "visible" => {
                candidate.visible = value.as_bool().ok_or_else(|| issue("Invalid visibility"))?
            }
            "locked" => candidate.locked = value.as_bool().ok_or_else(|| issue("Invalid lock"))?,
            _ => return Err(issue("Invalid working-set property")),
        }
    }

    Ok(candidate)
}

fn apply_to_projection(
    s: &mut Session,
    projection: &mut Projection,
    part: usize,
    root: usize,
    batch: Batch,
    cancel: &AtomicBool,
) -> Result<Value> {
    if projection.document.id != batch.working_document_id {
        return Err(issue("Working-set identity changed"));
    }
    let mut replacements = BTreeMap::new();
    let mut removed = 0usize;
    let mut added = 0usize;
    for edit in &batch.edits {
        check_cancel(cancel).map_err(issue)?;
        let current = projection
            .document
            .nodes
            .get(&edit.node_id)
            .ok_or_else(|| issue("Edited node is outside the active working set"))?;
        let candidate = changed_node(current, edit)?;
        removed = removed
            .checked_add(scene::serialized_size(current)?)
            .ok_or_else(|| issue("Invalid projection size"))?;
        added = added
            .checked_add(scene::serialized_size(&candidate)?)
            .ok_or_else(|| issue("Invalid projection size"))?;
        if replacements
            .insert(edit.node_id.clone(), candidate)
            .is_some()
        {
            return Err(issue("Duplicate working-set node"));
        }
    }
    let encoded_bytes = projection
        .encoded_bytes
        .checked_sub(removed)
        .and_then(|rest| rest.checked_add(added))
        .filter(|size| *size <= json_stream::limit())
        .ok_or_else(|| issue("Canvas working set exceeds the session allowance"))?;
    capacity::check_document_bytes(encoded_bytes).map_err(issue)?;

    // All identities and values are checked. Swap only touched records, then
    // either publish one durable history entry or restore every old record.
    for (id, candidate) in &mut replacements {
        let slot = projection
            .document
            .nodes
            .get_mut(id)
            .expect("checked working-set node");
        std::mem::swap(slot, candidate);
    }
    let result = persist_delta(
        s,
        part,
        root,
        &projection.document,
        &replacements,
        &batch.edits,
        cancel,
    );
    match result {
        Ok((key, mut receipt)) => {
            receipt["key"] = json!(key);
            projection.encoded_bytes = encoded_bytes;
            projection.key = key;
            projection.revision = s.revision;
            Ok(receipt)
        }
        Err(error) => {
            for (id, previous) in replacements {
                projection.document.nodes.insert(id, previous);
            }
            Err(error)
        }
    }
}

fn persist_delta(
    s: &mut Session,
    p: usize,
    root: usize,
    document: &futureox_design_kernel::scene::Document,
    previous: &BTreeMap<String, Node>,
    changes: &[Change],
    cancel: &AtomicBool,
) -> Result<(String, Value)> {
    document.validate().map_err(issue)?;
    check_cancel(cancel).map_err(issue)?;
    let source = &s.parts[p].index;
    let root_id = &source.entries[root].id;
    let map = source.json_nodes(&s.directory)?;
    let mut edits = Vec::new();
    let mut names = Vec::new();
    let mut replace_branch = None;
    let mut records = source.records(&s.directory)?;
    for change in changes {
        check_cancel(cancel).map_err(issue)?;
        let id = &change.node_id;
        let old = &previous[id];
        let after = document
            .nodes
            .get(id)
            .ok_or_else(|| issue("Missing projected node"))?;
        let ordinal = source
            .json_node(map, id)?
            .ok_or_else(|| issue("Working node left source scope"))?;
        let record = records.entry(ordinal)?;
        let start = edits.len();
        for (key, value) in &change.set {
            if let Some(field) = record.fields.iter().find(|field| &field.key == key) {
                edits.push((field.value, serde_json::to_vec(value).map_err(issue)?));
            }
        }
        if edits.len() - start != change.set.len() {
            edits.truncate(start);
            let before = serde_json::to_value(old).map_err(issue)?;
            let after = serde_json::to_value(after).map_err(issue)?;
            if equal(Some(&before), Some(&after)) {
                continue;
            }
            let raw = read_window(s, p, record.span, json_stream::limit() as u64)?;
            edits.push((record.span, raw_object(&raw, &before, &after)?));
            replace_branch = Some(ordinal);
        } else if old.name != after.name {
            names.push((ordinal, after.name.chars().take(160).collect()));
        }
    }
    drop(records);
    if edits.is_empty() {
        return Err(issue("Working-set delta contains no changes"));
    }
    edits.sort_by_key(|(span, _)| std::cmp::Reverse(span.start));
    if edits.windows(2).any(|pair| pair[0].0.start < pair[1].0.end) {
        return Err(issue("Overlapping property edits"));
    }
    let mut next = s.state.clone();
    for (span, bytes) in &edits {
        if bytes.len() as u64 > super::MAX_FRAGMENT_BYTES {
            json_stream::splice(
                &mut next.changes[p],
                *span,
                bytes.clone(),
                s.parts[p].base_bytes,
                cancel,
            )?;
        } else {
            next.changes[p]
                .replace(*span, bytes.clone(), s.parts[p].base_bytes)
                .map_err(issue)?;
        }
    }
    if let Some(ordinal) = replace_branch {
        // An omitted default adds a JSON field. Only a single replacement
        // may reuse the existing branch splice. Mixed structural splices
        // require re-indexing the new stream before publishing anything.
        let index = if edits.len() == 1 && edits[0].1.len() as u64 <= super::MAX_FRAGMENT_BYTES {
            branch_index(s, p, ordinal, &edits[0].1)?
        } else {
            rebuild_index(s, p, &next.changes[p], cancel)?
        };
        let new_map = index.json_nodes(&s.directory)?;
        let position = index
            .json_node(new_map, root_id)?
            .ok_or_else(|| issue("Working-set root was lost"))?;
        let key = format!("{p}:{position}");
        check_cancel(cancel).map_err(issue)?;
        let receipt = commit(
            s,
            next,
            HistoryTransition::PushEdit,
            Some((p, index)),
            cancel,
        )?;
        return Ok((key, receipt));
    }
    let position = source
        .json_node(map, root_id)?
        .filter(|position| *position == root)
        .ok_or_else(|| issue("Source canvas identity changed"))?;
    let plan = s.parts[p].index.prepare_scalars(&edits, names, cancel)?;
    let key = format!("{p}:{position}");
    check_cancel(cancel).map_err(issue)?;
    let receipt = commit(s, next, HistoryTransition::PushEdit, None, cancel)?;
    plan.install(&mut s.parts[p].index);
    Ok((key, receipt))
}
