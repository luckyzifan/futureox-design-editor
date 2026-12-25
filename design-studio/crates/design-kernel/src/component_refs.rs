//! Remaps component-internal node references (connector endpoints and pattern
//! fill/stroke `sourceNodeId`) from template IDs to generated instance IDs.
use crate::scene::{Document, DocumentNodes, Node};
use std::collections::BTreeMap;

pub(crate) struct Scope {
    id_map: BTreeMap<String, String>,
    local_nodes: Vec<String>,
}

impl Scope {
    pub(crate) fn new(template_root_id: &str, generated_root_id: &str) -> Self {
        let mut id_map = BTreeMap::new();
        id_map.insert(template_root_id.to_owned(), generated_root_id.to_owned());
        Self {
            id_map,
            local_nodes: Vec::new(),
        }
    }
}

pub(crate) fn record_layer(scopes: &mut [Scope], template_id: &str, generated_id: &str) {
    if let Some(scope) = scopes.last_mut() {
        scope
            .id_map
            .insert(template_id.to_owned(), generated_id.to_owned());
        scope.local_nodes.push(generated_id.to_owned());
    }
}

pub(crate) fn record_nested(
    scopes: &mut [Scope],
    source: &Document,
    template_nested_id: &str,
    generated_nested_id: &str,
    output: &DocumentNodes,
) {
    let Some(scope) = scopes.last_mut() else {
        return;
    };
    scope
        .id_map
        .insert(template_nested_id.to_owned(), generated_nested_id.to_owned());
    let Some(template_nested) = source.nodes.get(template_nested_id) else {
        return;
    };
    if template_nested.children.is_empty() {
        return;
    }
    let Some(generated_nested) = output.get(generated_nested_id) else {
        return;
    };
    let generated_prefix = generated_nested
        .instance_origin
        .as_ref()
        .map(|origin| format!("{}/", origin.key));
    let mut generated_by_rel_key: BTreeMap<String, String> = BTreeMap::new();
    let mut gen_stack: Vec<&str> = generated_nested.children.iter().map(String::as_str).collect();
    let mut gen_seen = 0usize;
    while let Some(gid) = gen_stack.pop() {
        gen_seen += 1;
        if gen_seen > 20_000 {
            break;
        }
        let Some(gnode) = output.get(gid) else {
            continue;
        };
        if let Some(origin) = gnode.instance_origin.as_ref() {
            let rel = match generated_prefix.as_deref() {
                Some(prefix) => origin.key.strip_prefix(prefix).unwrap_or(origin.key.as_str()),
                None => origin.key.as_str(),
            };
            generated_by_rel_key
                .entry(rel.to_owned())
                .or_insert_with(|| gid.to_owned());
        }
        gen_stack.extend(gnode.children.iter().map(String::as_str));
    }
    if generated_by_rel_key.is_empty() {
        return;
    }
    let mut src_stack: Vec<&str> = template_nested.children.iter().map(String::as_str).collect();
    let mut src_seen = 0usize;
    while let Some(sid) = src_stack.pop() {
        src_seen += 1;
        if src_seen > 20_000 {
            break;
        }
        let Some(snode) = source.nodes.get(sid) else {
            continue;
        };
        if let Some(origin) = snode.instance_origin.as_ref()
            && let Some(mapped) = generated_by_rel_key.get(origin.key.as_str())
        {
            scope.id_map.insert(sid.to_owned(), mapped.clone());
        }
        src_stack.extend(snode.children.iter().map(String::as_str));
    }
}

fn node_has_remappable_ref(node: &Node, id_map: &BTreeMap<String, String>) -> bool {
    if let Some(conn) = node.connector.as_ref() {
        for ep in [&conn.from, &conn.to] {
            if ep
                .node_id
                .as_deref()
                .is_some_and(|id| id_map.get(id).is_some_and(|mapped| mapped != id))
            {
                return true;
            }
        }
    }
    if node.fills.iter().any(|paint| {
        paint
            .source_node_id
            .as_deref()
            .is_some_and(|id| id_map.get(id).is_some_and(|mapped| mapped != id))
    }) {
        return true;
    }
    node.strokes.iter().any(|stroke| {
        stroke
            .paint
            .source_node_id
            .as_deref()
            .is_some_and(|id| id_map.get(id).is_some_and(|mapped| mapped != id))
    })
}

fn remap_node_refs(node: &mut Node, id_map: &BTreeMap<String, String>) {
    if let Some(conn) = node.connector.as_mut() {
        for ep in [&mut conn.from, &mut conn.to] {
            if let Some(target) = ep.node_id.as_mut()
                && let Some(mapped) = id_map.get(target.as_str())
            {
                *target = mapped.clone();
            }
        }
    }
    for paint in &mut node.fills {
        if let Some(src) = paint.source_node_id.as_mut()
            && let Some(mapped) = id_map.get(src.as_str())
        {
            *src = mapped.clone();
        }
    }
    for stroke in &mut node.strokes {
        if let Some(src) = stroke.paint.source_node_id.as_mut()
            && let Some(mapped) = id_map.get(src.as_str())
        {
            *src = mapped.clone();
        }
    }
}

pub(crate) fn finish_scope(
    scopes: &mut Vec<Scope>,
    root: &mut Node,
    output: &mut DocumentNodes,
    remaining_bytes: &mut Option<usize>,
) -> Result<(), String> {
    let Some(scope) = scopes.pop() else {
        return Ok(());
    };
    if scope.id_map.is_empty() {
        return Ok(());
    }
    if node_has_remappable_ref(root, &scope.id_map) {
        remap_node_refs(root, &scope.id_map);
    }
    let limit = crate::capacity::document_byte_limit();
    for id in &scope.local_nodes {
        let Some(node) = output.get_mut(id) else {
            continue;
        };
        if !node_has_remappable_ref(node, &scope.id_map) {
            continue;
        }
        let before_bytes = if remaining_bytes.is_some() {
            Some(crate::components::encoded_len(node, limit)?)
        } else {
            None
        };
        remap_node_refs(node, &scope.id_map);
        if let (Some(rem), Some(before)) = (remaining_bytes.as_mut(), before_bytes) {
            let after = crate::components::encoded_len(node, limit)?;
            if after > before {
                *rem = rem.checked_sub(after - before).ok_or(
                    "Expanded component document exceeds this session's resource allowance",
                )?;
            } else {
                *rem = rem.saturating_add(before - after);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::scene::Document;
    use serde_json::json;

    #[test]
    fn issue_6925_connectors_resolve_is_isolated_per_page() {
        let raw = json!({
            "schemaVersion": 12,
            "id": "d-conn-page",
            "name": "cross-page-connector-isolation",
            "pages": [
                {"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["box_p1"]},
                {"id": "p2", "name": "Page 2", "background": "#ffffff", "children": ["conn_p2"]}
            ],
            "nodes": {
                "box_p1": {
                    "id": "box_p1",
                    "kind": "rectangle",
                    "name": "BoxP1",
                    "transform": [1.0, 0.0, 0.0, 1.0, 500.0, 500.0],
                    "width": 100.0,
                    "height": 60.0
                },
                "conn_p2": {
                    "id": "conn_p2",
                    "kind": "vector",
                    "name": "ConnP2",
                    "width": 10.0,
                    "height": 10.0,
                    "strokes": [{"paint": {"kind": "solid", "color": "#dc2626"}, "width": 2.0}],
                    "connector": {
                        "from": {"point": {"x": 20.0, "y": 30.0}, "nodeId": "box_p1", "anchor": {"x": 1.0, "y": 0.5}},
                        "to": {"point": {"x": 120.0, "y": 30.0}},
                        "style": "straight"
                    }
                }
            }
        });
        let mut doc: Document = serde_json::from_value(raw).unwrap();
        crate::connectors::resolve(&mut doc).unwrap();
        let conn = doc.nodes["conn_p2"].connector.as_ref().unwrap();
        // Must NOT jump to page 1's box_p1 at (600, 530); must keep its page-2 fallback point (20, 30).
        assert!((conn.from.point.x - 20.0).abs() < 1e-6);
        assert!((conn.from.point.y - 30.0).abs() < 1e-6);
    }

    #[test]
    fn issue_6925_instance_expansion_remaps_connector_and_pattern_source_ids() {
        let raw = json!({
            "schemaVersion": 14,
            "id": "d-comp-refs",
            "name": "comp-internal-refs",
            "pages": [
                {"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["master"]},
                {"id": "p2", "name": "Page 2", "background": "#ffffff", "children": ["inst"]}
            ],
            "nodes": {
                "master": {
                    "id": "master",
                    "kind": "frame",
                    "name": "Master",
                    "transform": [1.0, 0.0, 0.0, 1.0, 40.0, 40.0],
                    "width": 240.0,
                    "height": 100.0,
                    "component": {"variants": {}, "properties": {}},
                    "children": ["tile", "pat_box", "link"]
                },
                "tile": {
                    "id": "tile",
                    "kind": "rectangle",
                    "name": "Tile",
                    "componentKey": "tile",
                    "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 20.0],
                    "width": 40.0,
                    "height": 40.0,
                    "fills": [{"kind": "solid", "color": "#f59e0b"}]
                },
                "pat_box": {
                    "id": "pat_box",
                    "kind": "rectangle",
                    "name": "PatBox",
                    "componentKey": "pat_box",
                    "transform": [1.0, 0.0, 0.0, 1.0, 140.0, 20.0],
                    "width": 60.0,
                    "height": 60.0,
                    "fills": [{"kind": "pattern", "color": "#ffffff", "sourceNodeId": "tile"}],
                    "strokes": [{"paint": {"kind": "pattern", "color": "#ffffff", "sourceNodeId": "tile"}, "width": 2.0}]
                },
                "link": {
                    "id": "link",
                    "kind": "vector",
                    "name": "Link",
                    "componentKey": "link",
                    "width": 10.0,
                    "height": 10.0,
                    "strokes": [{"paint": {"kind": "solid", "color": "#dc2626"}, "width": 2.0}],
                    "connector": {
                        "from": {"point": {"x": 100.0, "y": 80.0}, "nodeId": "tile", "anchor": {"x": 1.0, "y": 0.5}},
                        "to": {"point": {"x": 180.0, "y": 90.0}, "nodeId": "pat_box", "anchor": {"x": 0.0, "y": 0.5}},
                        "style": "straight"
                    }
                },
                "inst": {
                    "id": "inst",
                    "kind": "frame",
                    "name": "Inst",
                    "transform": [1.0, 0.0, 0.0, 1.0, 400.0, 200.0],
                    "width": 240.0,
                    "height": 100.0,
                    "instance": {"componentId": "master", "overrides": {}, "propertyValues": {}},
                    "children": []
                }
            }
        });
        let mut doc: Document = serde_json::from_value(raw).unwrap();
        crate::components::resolve(&mut doc).unwrap();
        crate::connectors::resolve(&mut doc).unwrap();
        let inst_children = doc.nodes["inst"].children.clone();
        assert_eq!(inst_children.len(), 3);
        let gen_tile = &inst_children[0];
        let gen_pat_box = &inst_children[1];
        let gen_link = &inst_children[2];
        assert_eq!(doc.nodes[gen_pat_box].fills[0].source_node_id.as_deref(), Some(gen_tile.as_str()));
        assert_eq!(doc.nodes[gen_pat_box].strokes[0].paint.source_node_id.as_deref(), Some(gen_tile.as_str()));
        let conn = doc.nodes[gen_link].connector.as_ref().unwrap();
        assert_eq!(conn.from.node_id.as_deref(), Some(gen_tile.as_str()));
        assert_eq!(conn.to.node_id.as_deref(), Some(gen_pat_box.as_str()));
        // Resolved at Page 2 instance coordinates: tile right = 400+20+40=460, y=200+20+20=240; pat_box left = 400+140=540, y=200+20+30=250.
        assert!((conn.from.point.x - 460.0).abs() < 1e-6);
        assert!((conn.from.point.y - 240.0).abs() < 1e-6);
        assert!((conn.to.point.x - 540.0).abs() < 1e-6);
        assert!((conn.to.point.y - 250.0).abs() < 1e-6);
    }
}

