//! Sketch stores a start flag on each frame. Only FD's extra flow identity,
//! name and order need userInfo. The native flags always decide membership.
use super::{BTreeSet, Document, Value, sketch_id};
use crate::prototype::{Flow, Prototype};
use serde_json::json;

pub(super) fn ids(doc: &Document) -> BTreeSet<String> {
    let Some(proto) = &doc.prototype else {
        return BTreeSet::new();
    };
    proto
        .start_node
        .iter()
        .chain(proto.flows.iter().flatten().map(|f| &f.start_node))
        .cloned()
        .collect()
}

pub(super) fn write_names(doc: &Document, archive: &mut Value) {
    if let Some(proto) = &doc.prototype
        && let Some(flows) = proto.flows.as_ref().filter(|f| !f.is_empty())
    {
        archive["userInfo"]["com.futureox.design-kernel"]["prototypeStarts"] = json!({
            "startNode": proto.start_node, "flows": flows
        });
    }
}

pub(super) fn read(doc: &Document, archive: &Value, homes: &[String]) -> Prototype {
    let mut proto = Prototype::default();
    if homes.is_empty() {
        return proto;
    }
    let mut remaining: BTreeSet<&str> = homes
        .iter()
        .map(String::as_str)
        .filter(|id| doc.nodes.contains_key(*id))
        .collect();
    let mut used = BTreeSet::new();
    let mut flows = Vec::new();
    if let Some(data) = archive.pointer("/userInfo/com.futureox.design-kernel/prototypeStarts") {
        proto.start_node = data
            .get("startNode")
            .and_then(Value::as_str)
            .filter(|id| remaining.contains(*id))
            .map(str::to_owned);
        for saved in data
            .get("flows")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Ok(flow) = serde_json::from_value::<Flow>(saved.clone()) else {
                continue;
            };
            if !remaining.contains(flow.start_node.as_str())
                || !doc
                    .nodes
                    .get(&flow.start_node)
                    .is_some_and(|n| n.kind == "frame" && n.instance_origin.is_none())
                || flow.id.trim().is_empty()
                || flow.id.len() > 128
                || flow.name.trim().is_empty()
                || flow.name.chars().count() > 200
                || !used.insert(flow.id.clone())
            {
                continue;
            }
            remaining.remove(flow.start_node.as_str());
            flows.push(flow);
        }
        if let Some(id) = &proto.start_node {
            remaining.remove(id.as_str());
        }
    }
    for home in homes {
        if !remaining.remove(home.as_str()) {
            continue;
        }
        // Preserve the historical single start and its schema floor. Additional
        // native flags use the same flow model as authored FD prototypes.
        if proto.start_node.is_none() && flows.is_empty() {
            proto.start_node = Some(home.clone());
            continue;
        }
        let n = &doc.nodes[home];
        if n.kind != "frame" || n.instance_origin.is_some() {
            continue;
        }
        let mut id = format!("sketch-flow-{}", sketch_id(home));
        let mut suffix = 0;
        while !used.insert(id.clone()) {
            suffix += 1;
            id = format!("sketch-flow-{}-{suffix}", sketch_id(home));
        }
        let mut name: String = n.name.trim().chars().take(200).collect();
        if name.is_empty() {
            name = format!("Flow {}", flows.len() + 2);
        }
        flows.push(Flow {
            id,
            name,
            start_node: home.clone(),
            description: None,
        });
    }
    if !flows.is_empty() {
        proto.flows = Some(flows);
    }
    proto
}
