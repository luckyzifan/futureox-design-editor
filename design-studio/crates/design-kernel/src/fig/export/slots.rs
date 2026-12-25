//! Figma 2026 filled Slot wire encoding: slot content stays attached to its
//! instance as `isSlotContent` children with a `SLOT_CONTENT_ID` reference.
use super::{Error, FigExporter, Node, guid_json};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

fn slot_export_error() -> Error {
    Error::Unsupported("FIG export cannot preserve populated slot contents without their main component slot definition".into())
}

pub(super) fn mark_slot_content(m: &mut Map<String, Value>, def_gid: (u32, u32)) {
    m.insert("isSlotContent".into(), json!(true));
    m.insert(
        "componentPropRefs".into(),
        json!([{
            "defID": guid_json(def_gid),
            "componentPropNodeField": "SLOT_CONTENT_ID",
        }]),
    );
}

pub(super) fn append_slot_assignments(
    exporter: &FigExporter<'_>,
    m: &mut Map<String, Value>,
    component_id: &str,
    slot_contents: &BTreeMap<String, Vec<String>>,
) -> Result<(), Error> {
    if slot_contents.is_empty() {
        return Ok(());
    }
    let Some(comp) = exporter
        .doc
        .nodes
        .get(component_id)
        .and_then(|node| node.component.as_ref())
    else {
        return Err(slot_export_error());
    };
    let mut additions = Vec::new();
    for slot_id in comp.slots.keys() {
        if !slot_contents
            .get(slot_id)
            .is_some_and(|roots| !roots.is_empty())
        {
            continue;
        }
        let Some(&slot_gid) = exporter
            .slot_guids
            .get(&(component_id.to_owned(), slot_id.clone()))
        else {
            return Err(slot_export_error());
        };
        additions.push(json!({ "defID": guid_json(slot_gid), "value": {} }));
    }
    if additions.is_empty() {
        return Ok(());
    }
    if let Some(Value::Array(existing)) = m.get_mut("componentPropAssignments") {
        existing.extend(additions);
    } else {
        m.insert(
            "componentPropAssignments".into(),
            Value::Array(additions),
        );
    }
    Ok(())
}

pub(super) fn encode_instance_slot_children(
    exporter: &mut FigExporter<'_>,
    parent_guid: (u32, u32),
    node: &Node,
    out: &mut Vec<Value>,
) -> Result<(), Error> {
    let Some(instance) = node.instance.as_ref() else {
        return Ok(());
    };
    if instance.slot_contents.is_empty() {
        return Ok(());
    }
    let planned: Vec<((u32, u32), Vec<String>)> = {
        let Some(comp) = exporter
            .doc
            .nodes
            .get(&instance.component_id)
            .and_then(|master| master.component.as_ref())
        else {
            return Err(slot_export_error());
        };
        let mut planned = Vec::new();
        for (slot_id, roots) in &instance.slot_contents {
            if roots.is_empty() {
                continue;
            }
            if !comp.slots.contains_key(slot_id) {
                return Err(slot_export_error());
            }
            let Some(&slot_gid) = exporter
                .slot_guids
                .get(&(instance.component_id.clone(), slot_id.clone()))
            else {
                return Err(slot_export_error());
            };
            planned.push((slot_gid, roots.clone()));
        }
        planned
    };
    let mut position = 0usize;
    for (slot_gid, roots) in planned {
        for root_id in roots {
            if !exporter.doc.nodes.contains_key(&root_id) {
                return Err(slot_export_error());
            }
            exporter.encode_node_tree(
                &root_id,
                parent_guid,
                position,
                Some(node),
                None,
                out,
                Some(slot_gid),
            )?;
            position += 1;
        }
    }
    Ok(())
}
