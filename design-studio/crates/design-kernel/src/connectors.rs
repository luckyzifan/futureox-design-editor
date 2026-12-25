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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label_position: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label_background: Option<bool>,
}
pub fn validate(doc: &Document) -> Result<(), String> {
    for n in doc.nodes.values() {
        if let Some(c) = &n.connector {
            if doc.schema_version < 10
                || n.kind != "vector"
                || !matches!(c.style.as_str(), "straight" | "elbow")
                || !n.children.is_empty()
                || c.label_position
                    .is_some_and(|p| !p.is_finite() || !(0. ..=1.).contains(&p))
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

const CONNECTOR_COORDINATE_LIMIT: f64 = 1e7;

fn clamp_connector_point(point: Point) -> Result<Point, String> {
    if !point.finite() {
        return Err("Invalid connector point".into());
    }
    Ok(Point::new(
        point.x.clamp(-CONNECTOR_COORDINATE_LIMIT, CONNECTOR_COORDINATE_LIMIT),
        point.y.clamp(-CONNECTOR_COORDINATE_LIMIT, CONNECTOR_COORDINATE_LIMIT),
    ))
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
    fn visit(
        doc: &Document,
        id: &str,
        parent: Transform,
        endpoints: &BTreeSet<String>,
        transforms: &mut BTreeMap<String, Transform>,
        parent_world: &mut BTreeMap<String, Transform>,
        page_connectors: &mut Vec<String>,
    ) {
        let Some(n) = doc.nodes.get(id) else {
            return;
        };
        let world = parent.concat(n.transform);
        if n.connector.is_some() {
            parent_world.insert(id.into(), parent);
            page_connectors.push(id.into());
        }
        if endpoints.contains(id) {
            transforms.insert(id.into(), world);
        }
        for child in &n.children {
            visit(
                doc,
                child,
                world,
                endpoints,
                transforms,
                parent_world,
                page_connectors,
            )
        }
    }
    struct ResolvedConnector {
        id: String,
        from: Point,
        to: Point,
        transform: Transform,
        width: f64,
        height: f64,
        network: Network,
    }
    let mut resolved = Vec::new();
    for p in &doc.pages {
        let mut transforms: BTreeMap<String, Transform> = BTreeMap::new();
        let mut parent_world: BTreeMap<String, Transform> = BTreeMap::new();
        let mut page_connectors: Vec<String> = Vec::new();
        for id in &p.children {
            visit(
                doc,
                id,
                Transform::default(),
                &endpoints,
                &mut transforms,
                &mut parent_world,
                &mut page_connectors,
            )
        }
        for id in page_connectors {
            let c = doc.nodes[&id].connector.as_ref().unwrap().clone();
            let endpoint = |e: &Endpoint| -> Point {
                if let Some(target_id) = e.node_id.as_ref()
                    && let Some(t) = transforms.get(target_id)
                    && let Some(n) = doc.nodes.get(target_id)
                {
                    let a = e.anchor.unwrap();
                    t.point(Point::new(n.width * a.x, n.height * a.y))
                } else {
                    e.point
                }
            };
            let a = clamp_connector_point(endpoint(&c.from))?;
            let b = clamp_connector_point(endpoint(&c.to))?;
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
                let dx = if a.x <= CONNECTOR_COORDINATE_LIMIT - 0.01 {
                    0.01
                } else {
                    -0.01
                };
                points.push(Point::new(a.x + dx, a.y))
            }
            let parent = parent_world.get(&id).copied().unwrap_or_default();
            let local = parent.inverse()?;
            let mut points: Vec<_> = points.into_iter().map(|p| local.point(p)).collect();
            for p in &mut points {
                *p = clamp_connector_point(*p)?;
            }
            let x = points.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
            let y = points.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
            let width = (points.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max) - x)
                .clamp(0.01, CONNECTOR_COORDINATE_LIMIT);
            let height = (points.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max) - y)
                .clamp(0.01, CONNECTOR_COORDINATE_LIMIT);
            for p in &mut points {
                p.x = (p.x - x).clamp(0., width);
                p.y = (p.y - y).clamp(0., height);
            }
            resolved.push(ResolvedConnector {
                id,
                from: a,
                to: b,
                transform: Transform([1., 0., 0., 1., x, y]),
                width,
                height,
                network: Network {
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
                },
            });
        }
    }
    for update in resolved {
        let n = doc.nodes.get_mut(&update.id).unwrap();
        n.transform = update.transform;
        n.width = update.width;
        n.height = update.height;
        n.network = Some(update.network.into());
        let binding = n.connector.as_mut().unwrap();
        binding.from.point = update.from;
        binding.to.point = update.to;
    }
    Ok(())
}

/// Sample a point at normalized arc-length fraction `t` (0..=1) along a connector's polyline.
fn point_along_connector(network: &Network, t: f64) -> Point {
    let t = t.clamp(0.0, 1.0);
    if network.vertices.is_empty() {
        return Point::new(0., 0.);
    }
    if network.vertices.len() == 1 {
        let v = &network.vertices[0];
        return Point::new(v.x, v.y);
    }
    let mut lengths = Vec::with_capacity(network.vertices.len().saturating_sub(1));
    let mut total = 0.0;
    for pair in network.vertices.windows(2) {
        let seg = ((pair[1].x - pair[0].x).hypot(pair[1].y - pair[0].y)).max(0.0);
        lengths.push(seg);
        total += seg;
    }
    if total <= 1e-9 {
        let first = &network.vertices[0];
        let last = network.vertices.last().unwrap();
        return Point::new((first.x + last.x) * 0.5, (first.y + last.y) * 0.5);
    }
    let target = total * t;
    let mut acc = 0.0;
    for (i, seg) in lengths.iter().enumerate() {
        if acc + seg >= target || i + 1 == lengths.len() {
            let frac = if *seg > 1e-9 {
                ((target - acc) / seg).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let a = &network.vertices[i];
            let b = &network.vertices[i + 1];
            return Point::new(a.x + (b.x - a.x) * frac, a.y + (b.y - a.y) * frac);
        }
        acc += seg;
    }
    let last = network.vertices.last().unwrap();
    Point::new(last.x, last.y)
}

fn connector_label_text(n: &crate::scene::Node) -> Option<&str> {
    if n.connector.is_none() {
        return None;
    }
    let trimmed = n.text.trim();
    if trimmed.is_empty() || trimmed == "双击编辑文字" {
        return None;
    }
    Some(n.text.as_str())
}

pub fn has_connector_labels(doc: &Document) -> bool {
    doc.nodes
        .values()
        .any(|n| connector_label_text(n).is_some())
}

/// Expand connector text labels into disposable render-only pill + text children
/// on the render snapshot. Authored connectors keep `children: []` and store
/// their label characters on `node.text`.
pub fn resolve_labels(
    doc: &mut Document,
    fonts: Option<&crate::font::Fonts>,
) -> Result<(), String> {
    if !has_connector_labels(doc) {
        return Ok(());
    }
    let ids: Vec<String> = doc
        .nodes
        .values()
        .filter(|n| connector_label_text(n).is_some())
        .map(|n| n.id.clone())
        .collect();
    let mut parents: BTreeMap<String, String> = BTreeMap::new();
    for node in doc.nodes.values() {
        for child in &node.children {
            parents.insert(child.clone(), node.id.clone());
        }
    }
    let world_matrix = |doc: &Document, start: &str| -> Transform {
        let mut chain = Vec::new();
        let mut cur = Some(start);
        while let Some(nid) = cur {
            if let Some(node) = doc.nodes.get(nid) {
                chain.push(node.transform);
                cur = parents.get(nid).map(String::as_str);
            } else {
                break;
            }
        }
        let mut acc = Transform::default();
        for t in chain.into_iter().rev() {
            acc = acc.concat(t);
        }
        acc
    };
    for id in ids {
        let Some(source) = doc.nodes.get(&id).cloned() else {
            continue;
        };
        let Some(conn) = source.connector.as_ref() else {
            continue;
        };
        let world = world_matrix(doc, &id);
        let det = world.0[0] * world.0[3] - world.0[1] * world.0[2];
        let (flip_x, flip_y) = if det < -1e-9 {
            let x_neg = world.0[0] < -1e-9 || (world.0[0].abs() <= 1e-9 && world.0[1] < 0.0);
            let y_neg = world.0[3] < -1e-9 || (world.0[3].abs() <= 1e-9 && world.0[2] < 0.0);
            if x_neg && !y_neg {
                (-1.0_f64, 1.0_f64)
            } else if y_neg && !x_neg {
                (1.0_f64, -1.0_f64)
            } else {
                (-1.0_f64, 1.0_f64)
            }
        } else {
            (1.0_f64, 1.0_f64)
        };
        let anchor = if let Some(net) = source.network.as_deref() {
            point_along_connector(net, conn.label_position.unwrap_or(0.5))
        } else {
            Point::new(source.width * 0.5, source.height * 0.5)
        };
        let font_size = if source.font_size.is_finite() && source.font_size >= 6.0 && source.font_size <= 256.0 {
            source.font_size
        } else {
            14.0
        };
        let (measured_w, measured_h) = fonts
            .and_then(|f| f.measure(&source.text, font_size).ok())
            .filter(|(w, h)| w.is_finite() && h.is_finite() && *w > 0. && *h > 0.)
            .unwrap_or_else(|| {
                let mut max_chars = 1usize;
                let mut lines = 0usize;
                for line in source.text.lines() {
                    lines += 1;
                    max_chars = max_chars.max(line.chars().count());
                }
                let lines = lines.max(1) as f64;
                ((max_chars as f64 * font_size * 0.62).max(16.0), lines * font_size * 1.35)
            });
        let text_w = measured_w.ceil().max(12.0);
        let text_h = measured_h.ceil().max(font_size * 1.2);
        let pad_x = 8.0;
        let pad_y = 4.0;
        let pill_w = text_w + pad_x * 2.0;
        let pill_h = text_h + pad_y * 2.0;
        let show_bg = conn.label_background.unwrap_or(true);

        let bg_id = crate::repeat::derived_id(&format!("connector-label.v1:{id}:bg"));
        let text_id = crate::repeat::derived_id(&format!("connector-label.v1:{id}:text"));
        if doc.nodes.contains_key(&bg_id) || doc.nodes.contains_key(&text_id) {
            return Err("Connector label identifier collision".into());
        }

        let mut children = Vec::with_capacity(2);
        if show_bg {
            let mut bg = crate::facet::sample_node(&bg_id, "rectangle");
            bg.name = format!("{} label background", source.name);
            bg.transform = Transform([
                flip_x,
                0.,
                0.,
                flip_y,
                anchor.x - flip_x * pill_w * 0.5,
                anchor.y - flip_y * pill_h * 0.5,
            ]);
            bg.width = pill_w;
            bg.height = pill_h;
            bg.radii = [6.0; 4];
            bg.fills = vec![serde_json::from_value(serde_json::json!({
                "kind": "solid",
                "color": "#ffffff"
            }))
            .map_err(|e| e.to_string())?];
            let border_color = source
                .strokes
                .first()
                .filter(|s| s.visible && s.paint.kind == "solid" && !s.paint.color.is_empty())
                .map(|s| s.paint.color.as_str())
                .unwrap_or("#d4d4d4");
            bg.strokes = vec![serde_json::from_value(serde_json::json!({
                "paint": { "kind": "solid", "color": border_color, "opacity": 0.45 },
                "width": 1.0
            }))
            .map_err(|e| e.to_string())?];
            doc.nodes.insert(bg_id.clone(), bg);
            children.push(bg_id);
        }

        let mut text_node = crate::facet::sample_node(&text_id, "text");
        text_node.name = format!("{} label", source.name);
        text_node.transform = Transform([
            flip_x,
            0.,
            0.,
            flip_y,
            anchor.x - flip_x * text_w * 0.5,
            anchor.y - flip_y * text_h * 0.5,
        ]);
        text_node.width = text_w;
        text_node.height = text_h;
        text_node.text = source.text.clone();
        text_node.font_size = font_size;
        text_node.text_style = Some(Box::new(
            serde_json::from_value(serde_json::json!({
                "align": "center",
                "verticalAlign": "center",
                "wrap": false
            }))
            .map_err(|e| e.to_string())?,
        ));
        text_node.fills = vec![serde_json::from_value(serde_json::json!({
            "kind": "solid",
            "color": "#1e1e1e"
        }))
        .map_err(|e| e.to_string())?];
        text_node.strokes = Vec::new();
        doc.nodes.insert(text_id.clone(), text_node);
        children.push(text_id);

        if let Some(parent) = doc.nodes.get_mut(&id) {
            parent.children.extend(children);
        }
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

    #[test]
    fn resolve_clamps_extreme_anchor_writeback_and_geometry_to_admitted_range() {
        use serde_json::json;
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 10,
            "id": "d",
            "name": "extreme-anchor",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["target", "link"]}],
            "nodes": {
                "target": {
                    "id": "target",
                    "kind": "rectangle",
                    "width": 100.0,
                    "height": 100.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 1e7, 0.0]
                },
                "link": {
                    "id": "link",
                    "kind": "vector",
                    "width": 1.0,
                    "height": 1.0,
                    "connector": {
                        "from": {"point": {"x": 0.0, "y": 0.0}},
                        "to": {"point": {"x": 1e7, "y": 50.0}, "nodeId": "target", "anchor": {"x": 1.0, "y": 0.5}},
                        "style": "straight"
                    }
                }
            }
        }))
        .unwrap();
        validate(&doc).unwrap();
        resolve(&mut doc).unwrap();
        validate(&doc).unwrap();
        let link = &doc.nodes["link"];
        let binding = link.connector.as_ref().unwrap();
        assert_eq!(binding.to.point, Point::new(1e7, 50.0));
        assert!(link.transform.0.iter().all(|v| v.is_finite() && v.abs() <= 1e7));
        assert!(link.width.is_finite() && link.width > 0. && link.width <= 1e7);
        assert!(link.height.is_finite() && link.height > 0. && link.height <= 1e7);
        let network = link.network.as_ref().unwrap();
        assert!(network.vertices.iter().all(|v| v.x >= 0. && v.x <= 1e7 && v.y >= 0. && v.y <= 1e7));
        // Re-resolving the clamped result is idempotent and stays admitted.
        resolve(&mut doc).unwrap();
        validate(&doc).unwrap();
    }

    #[test]
    fn connector_label_resolves_pill_and_text_along_path() {
        use serde_json::json;
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 10,
            "id": "d",
            "name": "labeled-connector",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["link"]}],
            "nodes": {
                "link": {
                    "id": "link",
                    "kind": "vector",
                    "name": "Connector",
                    "text": "Yes",
                    "width": 1.0,
                    "height": 1.0,
                    "strokes": [{"paint": {"kind": "solid", "color": "#333333"}, "width": 2.0}],
                    "connector": {
                        "from": {"point": {"x": 0.0, "y": 50.0}},
                        "to": {"point": {"x": 200.0, "y": 50.0}},
                        "style": "straight",
                        "labelPosition": 0.5,
                        "labelBackground": true
                    }
                }
            }
        }))
        .unwrap();
        validate(&doc).unwrap();
        resolve(&mut doc).unwrap();
        resolve_labels(&mut doc, None).unwrap();
        let link = &doc.nodes["link"];
        assert_eq!(link.children.len(), 2, "expected pill background + text label children");
        let bg = &doc.nodes[&link.children[0]];
        let txt = &doc.nodes[&link.children[1]];
        assert_eq!(bg.kind, "rectangle");
        assert_eq!(txt.kind, "text");
        assert_eq!(txt.text, "Yes");
        // Centered at local midpoint x=100
        let txt_center_x = txt.transform.0[4] + txt.width * 0.5;
        assert!((txt_center_x - 100.0).abs() < 1.0, "expected midpoint x≈100, got {txt_center_x}");
    }

    #[test]
    fn connector_labels_resolve_through_the_renderer_layout_path() {
        use serde_json::json;
        let json = json!({
            "schemaVersion": 10,
            "id": "d",
            "name": "labeled-connector-render",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["link"]}],
            "nodes": {
                "link": {
                    "id": "link",
                    "kind": "vector",
                    "name": "Connector",
                    "text": "Yes",
                    "width": 1.0,
                    "height": 1.0,
                    "strokes": [{"paint": {"kind": "solid", "color": "#333333"}, "width": 2.0}],
                    "connector": {
                        "from": {"point": {"x": 0.0, "y": 50.0}},
                        "to": {"point": {"x": 200.0, "y": 50.0}},
                        "style": "straight"
                    }
                }
            }
        });
        let mut engine = crate::renderer::Engine::new();
        engine.load_document(&json.to_string()).unwrap();
        engine.resolve_layout().unwrap();
        let doc = engine.doc.as_ref().unwrap();
        let link = &doc.nodes["link"];
        assert_eq!(link.children.len(), 2, "renderer layout must materialize connector label children");
        assert_eq!(doc.nodes[&link.children[1]].text, "Yes");
    }

    #[test]
    fn r5_4582_connector_label_unflips_inside_horizontally_flipped_group() {
        use serde_json::json;
        let json = json!({
            "schemaVersion": 10,
            "id": "d-flip",
            "name": "flipped-connector",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["grp"]}],
            "nodes": {
                "grp": {
                    "id": "grp",
                    "kind": "group",
                    "name": "Flipped Group",
                    "transform": [-1.0, 0.0, 0.0, 1.0, 300.0, 0.0],
                    "width": 200.0,
                    "height": 100.0,
                    "children": ["link"]
                },
                "link": {
                    "id": "link",
                    "kind": "vector",
                    "name": "Connector",
                    "text": "Flow",
                    "width": 1.0,
                    "height": 1.0,
                    "strokes": [{"paint": {"kind": "solid", "color": "#333333"}, "width": 2.0}],
                    "connector": {
                        "from": {"point": {"x": 0.0, "y": 50.0}},
                        "to": {"point": {"x": 200.0, "y": 50.0}},
                        "style": "straight"
                    }
                }
            }
        });
        let mut engine = crate::renderer::Engine::new();
        engine.load_document(&json.to_string()).unwrap();
        engine.resolve_layout().unwrap();
        let doc = engine.doc.as_ref().unwrap();
        let link = &doc.nodes["link"];
        assert_eq!(link.children.len(), 2);
        let txt = &doc.nodes[&link.children[1]];
        assert_eq!(txt.transform.0[0], -1.0, "label must counter-flip horizontally under a flipped parent");
        assert_eq!(txt.transform.0[3], 1.0);
    }
}
