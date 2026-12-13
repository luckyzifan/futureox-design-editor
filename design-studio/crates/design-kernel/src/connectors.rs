//! Attached connector geometry is resolved with the document's layout in Rust.
use crate::{
    math::{Point, Transform},
    scene::{Document, Edge, Network, Vertex},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Endpoint {
    pub point: Point,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<Point>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Connector {
    pub from: Endpoint,
    pub to: Endpoint,
    pub style: String,
}
pub fn validate(doc: &Document) -> Result<(), String> {
    for n in doc.nodes.values() {
        if let Some(c) = &n.connector {
            if doc.schema_version < 10
                || n.kind != "vector"
                || !matches!(c.style.as_str(), "straight" | "elbow")
                || !n.children.is_empty()
            {
                return Err("Invalid connector".into());
            }
            for e in [&c.from, &c.to] {
                if !e.point.finite() || e.point.x.abs() > 1e7 || e.point.y.abs() > 1e7 {
                    return Err("Invalid connector point".into());
                }
                if let Some(id) = &e.node_id
                    && (id == &n.id
                        || doc
                            .nodes
                            .get(id)
                            .is_none_or(|n| n.connector.is_some() || n.kind == "slice")
                        || e.anchor.is_none_or(|p| {
                            !p.finite() || !(0. ..=1.).contains(&p.x) || !(0. ..=1.).contains(&p.y)
                        }))
                {
                    return Err("Invalid connector attachment".into());
                }
            }
        }
    }
    Ok(())
}
fn exit_horizontal(e: &Endpoint, transforms: &BTreeMap<String, Transform>) -> bool {
    let Some(p) = e.anchor else {
        return true;
    };
    let local_horizontal = p.x == 0. || p.x == 1.;
    let Some(m) = e.node_id.as_ref().and_then(|id| transforms.get(id)) else {
        return local_horizontal;
    };
    // Compute the world-space outward normal perpendicular to the anchored edge:
    // local left/right edges have tangent (c, d) -> normal (d, -c);
    // local top/bottom edges have tangent (a, b) -> normal (-b, a).
    let [a, b, c, d, _, _] = m.0;
    let (nx, ny) = if local_horizontal { (d, -c) } else { (-b, a) };
    if nx.hypot(ny) <= 1e-12 {
        return local_horizontal;
    }
    nx.abs() >= ny.abs()
}

pub fn resolve(doc: &mut Document) -> Result<(), String> {
    if !doc.nodes.values().any(|n| n.connector.is_some()) {
        return Ok(());
    }
    // Only the endpoints named by a connector and each connector's parent
    // transform are read, so one traversal records exactly those instead of
    // keeping a world transform and a parent key for every node.
    let mut endpoints = BTreeSet::new();
    for n in doc.nodes.values() {
        if let Some(c) = &n.connector {
            for e in [&c.from, &c.to] {
                if let Some(id) = &e.node_id {
                    endpoints.insert(id.clone());
                }
            }
        }
    }
    let mut transforms: BTreeMap<String, Transform> = BTreeMap::new();
    let mut parent_world: BTreeMap<String, Transform> = BTreeMap::new();
    fn visit(
        doc: &Document,
        id: &str,
        parent: Transform,
        endpoints: &BTreeSet<String>,
        transforms: &mut BTreeMap<String, Transform>,
        parent_world: &mut BTreeMap<String, Transform>,
    ) {
        let n = &doc.nodes[id];
        let world = parent.concat(n.transform);
        if n.connector.is_some() {
            parent_world.insert(id.into(), parent);
        }
        if endpoints.contains(id) {
            transforms.insert(id.into(), world);
        }
        for child in &n.children {
            visit(doc, child, world, endpoints, transforms, parent_world)
        }
    }
    for p in &doc.pages {
        for id in &p.children {
            visit(doc, id, Transform::default(), &endpoints, &mut transforms, &mut parent_world)
        }
    }
    let ids: Vec<_> = doc
        .nodes
        .values()
        .filter(|n| n.connector.is_some())
        .map(|n| n.id.clone())
        .collect();
    for id in ids {
        let c = doc.nodes[&id].connector.as_ref().unwrap().clone();
        let endpoint = |e: &Endpoint| -> Point {
            if let Some(n) = e.node_id.as_ref().and_then(|id| doc.nodes.get(id)) {
                let a = e.anchor.unwrap();
                transforms[&n.id].point(Point::new(n.width * a.x, n.height * a.y))
            } else {
                e.point
            }
        };
        let a = endpoint(&c.from);
        let b = endpoint(&c.to);
        let mut points = vec![a];
        if c.style == "elbow" {
            let horizontal = |e: &Endpoint| exit_horizontal(e, &transforms);
            match (horizontal(&c.from), horizontal(&c.to)) {
                (true, true) => {
                    let x = (a.x + b.x) / 2.;
                    points.extend([Point::new(x, a.y), Point::new(x, b.y)]);
                }
                (false, false) => {
                    let y = (a.y + b.y) / 2.;
                    points.extend([Point::new(a.x, y), Point::new(b.x, y)]);
                }
                (true, false) => points.push(Point::new(b.x, a.y)),
                (false, true) => points.push(Point::new(a.x, b.y)),
            }
        }
        points.push(b);
        points.dedup_by(|a, b| (*a - *b).length() < 1e-9);
        if points.len() < 2 {
            points.push(Point::new(a.x + 0.01, a.y))
        }
        let parent = parent_world.get(&id).copied().unwrap_or_default();
        let local = parent.inverse()?;
        let mut points: Vec<_> = points.into_iter().map(|p| local.point(p)).collect();
        let x = points.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
        let y = points.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
        let width = (points.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max) - x).max(0.01);
        let height = (points.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max) - y).max(0.01);
        for p in &mut points {
            p.x -= x;
            p.y -= y
        }
        let n = doc.nodes.get_mut(&id).unwrap();
        n.transform = Transform([1., 0., 0., 1., x, y]);
        n.width = width;
        n.height = height;
        n.network = Some((Network {
            vertices: points
                .iter()
                .enumerate()
                .map(|(i, p)| Vertex {
                    id: format!("v{i}"),
                    x: p.x,
                    y: p.y,
                })
                .collect(),
            edges: (0..points.len() - 1)
                .map(|i| Edge {
                    id: format!("e{i}"),
                    from: format!("v{i}"),
                    to: format!("v{}", i + 1),
                    c1: None,
                    c2: None,
                })
                .collect(),
            fill_rule: "nonzero".into(),
            filled_faces: None,
            curve_modes: None,
        }).into());
        let binding = n.connector.as_mut().unwrap();
        binding.from.point = a;
        binding.to.point = b;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The previous implementation: a world transform for every node plus a
    /// child-to-parent key for every child. Kept as the reference the indexed
    /// traversal must reproduce exactly.
    fn resolve_full(doc: &mut Document) -> Result<(), String> {
        if !doc.nodes.values().any(|n| n.connector.is_some()) {
            return Ok(());
        }
        let mut transforms = BTreeMap::new();
        fn visit(doc: &Document, id: &str, parent: Transform, out: &mut BTreeMap<String, Transform>) {
            let n = &doc.nodes[id];
            let world = parent.concat(n.transform);
            out.insert(id.into(), world);
            for id in &n.children {
                visit(doc, id, world, out)
            }
        }
        for p in &doc.pages {
            for id in &p.children {
                visit(doc, id, Transform::default(), &mut transforms)
            }
        }
        let mut parents = BTreeMap::new();
        for n in doc.nodes.values() {
            for id in &n.children {
                parents.insert(id.clone(), n.id.clone());
            }
        }
        let ids: Vec<_> = doc
            .nodes
            .values()
            .filter(|n| n.connector.is_some())
            .map(|n| n.id.clone())
            .collect();
        for id in ids {
            let c = doc.nodes[&id].connector.as_ref().unwrap().clone();
            let endpoint = |e: &Endpoint| -> Point {
                if let Some(n) = e.node_id.as_ref().and_then(|id| doc.nodes.get(id)) {
                    let a = e.anchor.unwrap();
                    transforms[&n.id].point(Point::new(n.width * a.x, n.height * a.y))
                } else {
                    e.point
                }
            };
            let a = endpoint(&c.from);
            let b = endpoint(&c.to);
            let parent = parents.get(&id).map(|p| transforms[p]).unwrap_or_default();
            let mut points = vec![a];
            if c.style == "elbow" {
                let horizontal = |e: &Endpoint| exit_horizontal(e, &transforms);
                match (horizontal(&c.from), horizontal(&c.to)) {
                    (true, true) => {
                        let x = (a.x + b.x) / 2.;
                        points.extend([Point::new(x, a.y), Point::new(x, b.y)]);
                    }
                    (false, false) => {
                        let y = (a.y + b.y) / 2.;
                        points.extend([Point::new(a.x, y), Point::new(b.x, y)]);
                    }
                    (true, false) => points.push(Point::new(b.x, a.y)),
                    (false, true) => points.push(Point::new(a.x, b.y)),
                }
            }
            points.push(b);
            points.dedup_by(|a, b| (*a - *b).length() < 1e-9);
            if points.len() < 2 {
                points.push(Point::new(a.x + 0.01, a.y))
            }
            let local = parent.inverse()?;
            let mut points: Vec<_> = points.into_iter().map(|p| local.point(p)).collect();
            let x = points.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
            let y = points.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
            let width = (points.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max) - x).max(0.01);
            let height = (points.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max) - y).max(0.01);
            for p in &mut points {
                p.x -= x;
                p.y -= y
            }
            let n = doc.nodes.get_mut(&id).unwrap();
            n.transform = Transform([1., 0., 0., 1., x, y]);
            n.width = width;
            n.height = height;
            n.network = Some((Network {
                vertices: points
                    .iter()
                    .enumerate()
                    .map(|(i, p)| Vertex { id: format!("v{i}"), x: p.x, y: p.y })
                    .collect(),
                edges: (0..points.len() - 1)
                    .map(|i| Edge {
                        id: format!("e{i}"),
                        from: format!("v{i}"),
                        to: format!("v{}", i + 1),
                        c1: None,
                        c2: None,
                    })
                    .collect(),
                fill_rule: "nonzero".into(),
                filled_faces: None,
                curve_modes: None,
            })
            .into());
            let binding = n.connector.as_mut().unwrap();
            binding.from.point = a;
            binding.to.point = b;
        }
        Ok(())
    }

    /// `depth` nested groups with scaled, rotated and optionally mirrored
    /// transforms; `leaves` rects at the bottom plus root-level rects. One
    /// connector sits inside the innermost group, one at the root, one with a
    /// free endpoint and one naming a node that does not exist.
    fn document(depth: usize, leaves: usize, flip: bool) -> Document {
        use serde_json::{Map, json};
        let mut nodes = Map::new();
        let mut childs: Vec<String> = Vec::new();
        for i in 0..leaves {
            let id = format!("leaf{i}");
            nodes.insert(id.clone(), json!({
                "id": id, "kind": "rectangle",
                "width": 10. + i as f64, "height": 20. + i as f64,
                "transform": [1., 0., 0., 1., i as f64 * 3.5, -(i as f64) * 1.25],
            }));
            childs.push(id);
        }
        // The elbow connector lives inside the innermost group, so its parent
        // transform is not the identity.
        childs.push("group_link".into());
        let mut root = String::new();
        for i in 0..depth {
            let id = format!("group{i}");
            let scale = if flip && i % 2 == 0 { -1. } else { 1. };
            nodes.insert(id.clone(), json!({
                "id": id, "kind": "group", "width": 100., "height": 100.,
                "transform": [scale, 0.25, 0.125, scale, 2.5 * i as f64, -1.5 * i as f64],
                "children": childs,
            }));
            childs = vec![id.clone()];
            root = id;
        }
        nodes.insert("root_a".into(), json!({"id":"root_a","kind":"rectangle","width":40.,"height":30.,"transform":[1.,0.,0.,1.,7.,9.]}));
        nodes.insert("root_b".into(), json!({"id":"root_b","kind":"rectangle","width":12.,"height":8.,"transform":[2.,0.,0.,2.,-4.,3.]}));
        nodes.insert("deep_link".into(), json!({"id":"deep_link","kind":"vector","width":1.,"height":1.,"connector":{"from":{"point":{"x":1.,"y":2.},"nodeId":"leaf0","anchor":{"x":1.,"y":0.5}},"to":{"point":{"x":0.,"y":0.},"nodeId":format!("leaf{}",leaves-1),"anchor":{"x":0.,"y":1.}},"style":"elbow"}}));
        nodes.insert("group_link".into(), json!({"id":"group_link","kind":"vector","width":1.,"height":1.,"connector":{"from":{"point":{"x":0.,"y":0.},"nodeId":"root_a","anchor":{"x":0.5,"y":0.5}},"to":{"point":{"x":3.,"y":4.},"nodeId":"leaf0","anchor":{"x":0.,"y":0.}},"style":"straight"}}));
        nodes.insert("free_link".into(), json!({"id":"free_link","kind":"vector","width":1.,"height":1.,"connector":{"from":{"point":{"x":5.,"y":6.}},"to":{"point":{"x":-7.,"y":8.},"nodeId":"root_b","anchor":{"x":1.,"y":1.}},"style":"elbow"}}));
        nodes.insert("missing_link".into(), json!({"id":"missing_link","kind":"vector","width":1.,"height":1.,"connector":{"from":{"point":{"x":5.,"y":6.},"nodeId":"absent","anchor":{"x":0.,"y":0.}},"to":{"point":{"x":9.,"y":9.}},"style":"straight"}}));
        let doc = json!({
            "schemaVersion": 10, "id": "d", "name": "connectors",
            "pages": [{"id":"p","name":"P","background":"#ffffff","children":[root,"root_a","root_b","missing_link","deep_link","free_link"]}],
            "nodes": nodes,
        });
        serde_json::from_value(doc).expect("valid connector document")
    }

    #[test]
    fn indexed_traversal_matches_the_full_document_resolve() {
        for (depth, leaves, flip) in [(1, 1, false), (2, 4, true), (7, 9, false), (31, 3, true)] {
            let mut indexed = document(depth, leaves, flip);
            let mut full = indexed.clone();
            resolve(&mut indexed).unwrap();
            resolve_full(&mut full).unwrap();
            assert_eq!(indexed, full, "depth {depth} leaves {leaves} flip {flip}");
        }
    }

    #[test]
    fn resolves_a_nested_connector_against_its_parent_transform() {
        let mut doc = document(4, 2, false);
        resolve(&mut doc).unwrap();
        let link = &doc.nodes["group_link"];
        // The resolved connector frame is a translation only.
        assert!(link.transform.0[0] == 1. && link.transform.0[1] == 0.);
        assert!(link.transform.0[2] == 0. && link.transform.0[3] == 1.);
        assert!(link.network.as_ref().is_some_and(|n| n.vertices.len() >= 2));
        for id in ["deep_link", "group_link", "free_link", "missing_link"] {
            let c = doc.nodes[id].connector.as_ref().unwrap();
            assert!(c.from.point.finite() && c.to.point.finite(), "{id}");
        }
    }

    #[test]
    fn rotated_target_elbow_exits_along_world_normal() {
        use serde_json::json;
        // 90-degree clockwise rotated box: local right edge anchor (1, 0.5)
        // faces downward in world space (0, +1), so the elbow must exit vertically!
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 10,
            "id": "d",
            "name": "rotated-elbow",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["rot", "target", "link"]}],
            "nodes": {
                "rot": {
                    "id": "rot",
                    "kind": "rectangle",
                    "width": 100.0,
                    "height": 40.0,
                    "transform": [0.0, 1.0, -1.0, 0.0, 100.0, 0.0]
                },
                "target": {
                    "id": "target",
                    "kind": "rectangle",
                    "width": 60.0,
                    "height": 40.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 200.0, 180.0]
                },
                "link": {
                    "id": "link",
                    "kind": "vector",
                    "width": 1.0,
                    "height": 1.0,
                    "connector": {
                        "from": {"point": {"x": 80.0, "y": 100.0}, "nodeId": "rot", "anchor": {"x": 1.0, "y": 0.5}},
                        "to": {"point": {"x": 200.0, "y": 200.0}, "nodeId": "target", "anchor": {"x": 0.0, "y": 0.5}},
                        "style": "elbow"
                    }
                }
            }
        }))
        .unwrap();
        resolve(&mut doc).unwrap();
        let link = &doc.nodes["link"];
        let verts = &link.network.as_ref().unwrap().vertices;
        assert!(verts.len() >= 3, "expected orthogonal bend: {verts:?}");
        // First segment leaves `rot` vertically (same x, different y).
        assert!(
            (verts[0].x - verts[1].x).abs() < 1e-6 && (verts[1].y - verts[0].y).abs() > 1.0,
            "90-deg rotated anchor (1, 0.5) must exit vertically: {verts:?}"
        );
    }
}
