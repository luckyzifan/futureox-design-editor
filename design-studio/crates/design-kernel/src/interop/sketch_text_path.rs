use super::{Node, SKETCH_SOURCE_BITMAP, SKETCH_SOURCE_HOTSPOT, sketch_binding};
use crate::math::{Point, Transform};
use crate::path::{Command, Path};
use crate::scene::{Document, Edge, Network, Vertex};
use crate::text_path::{Baseline, TextPath};

/// Binding marking Sketch text layers with `automaticallyDrawOnUnderlyingPath: true`.
/// Value is `"attached"` once bound to an underlying sibling's `node.text_path`, or
/// `"true"` if preserved without a drawable sibling.
pub(super) const SKETCH_TEXT_ON_UNDERLYING_PATH: &str = "sketch-auto-draw-on-underlying-path";

const ELLIPSE_KAPPA: f64 = 0.5522847498307936;

fn is_path_carrier(doc: &Document, node: &Node) -> bool {
    if !node.visible {
        return false;
    }
    if sketch_binding(doc, node, SKETCH_SOURCE_BITMAP) == Some("true")
        || sketch_binding(doc, node, SKETCH_SOURCE_HOTSPOT) == Some("true")
    {
        return false;
    }
    matches!(
        node.kind.as_str(),
        "vector" | "path" | "ellipse" | "rectangle" | "polygon" | "star" | "line"
    )
}

fn find_underlying_shape<'a>(doc: &'a Document, text_id: &str) -> Option<&'a Node> {
    let search = |siblings: &[String]| -> Option<&'a Node> {
        let idx = siblings.iter().position(|id| id == text_id)?;
        siblings[..idx]
            .iter()
            .rev()
            .filter_map(|id| doc.nodes.get(id))
            .find(|candidate| is_path_carrier(doc, candidate))
    };
    for page in &doc.pages {
        if let Some(found) = search(&page.children) {
            return Some(found);
        }
    }
    for parent in doc.nodes.values() {
        if let Some(found) = search(&parent.children) {
            return Some(found);
        }
    }
    None
}

fn clockwise_ellipse_network(w: f64, h: f64) -> Option<Network> {
    if !w.is_finite() || !h.is_finite() || w <= 0. || h <= 0. {
        return None;
    }
    let rx = w * 0.5;
    let ry = h * 0.5;
    let kx = rx * ELLIPSE_KAPPA;
    let ky = ry * ELLIPSE_KAPPA;
    // Start at 9 o'clock and sweep clockwise (9 -> 12 -> 3 -> 6) in Y-down
    // coordinates so glyphs stand upright along the outside top arc.
    Some(Network {
        filled_faces: None,
        curve_modes: None,
        vertices: vec![
            Vertex {
                id: "v0".into(),
                x: 0.,
                y: ry,
            },
            Vertex {
                id: "v1".into(),
                x: rx,
                y: 0.,
            },
            Vertex {
                id: "v2".into(),
                x: w,
                y: ry,
            },
            Vertex {
                id: "v3".into(),
                x: rx,
                y: h,
            },
        ],
        edges: vec![
            Edge {
                id: "e0".into(),
                from: "v0".into(),
                to: "v1".into(),
                c1: Some(Point::new(0., ry - ky)),
                c2: Some(Point::new(rx - kx, 0.)),
            },
            Edge {
                id: "e1".into(),
                from: "v1".into(),
                to: "v2".into(),
                c1: Some(Point::new(rx + kx, 0.)),
                c2: Some(Point::new(w, ry - ky)),
            },
            Edge {
                id: "e2".into(),
                from: "v2".into(),
                to: "v3".into(),
                c1: Some(Point::new(w, ry + ky)),
                c2: Some(Point::new(rx + kx, h)),
            },
            Edge {
                id: "e3".into(),
                from: "v3".into(),
                to: "v0".into(),
                c1: Some(Point::new(rx - kx, h)),
                c2: Some(Point::new(0., ry + ky)),
            },
        ],
        fill_rule: "nonzero".into(),
    })
}

fn first_contour_network(path: &Path) -> Option<Network> {
    let mut vertices: Vec<Vertex> = Vec::new();
    let mut edges: Vec<Edge> = Vec::new();
    let mut started = false;
    let mut prev: Option<usize> = None;
    let push_vertex = |vertices: &mut Vec<Vertex>, p: Point| -> usize {
        let id = vertices.len();
        vertices.push(Vertex {
            id: format!("v{id}"),
            x: p.x,
            y: p.y,
        });
        id
    };
    for command in &path.commands {
        match *command {
            Command::Move(p) => {
                if started {
                    break;
                }
                started = true;
                prev = Some(push_vertex(&mut vertices, p));
            }
            Command::Line(p) => {
                let from = prev?;
                let to = push_vertex(&mut vertices, p);
                edges.push(Edge {
                    id: format!("e{}", edges.len()),
                    from: format!("v{from}"),
                    to: format!("v{to}"),
                    c1: None,
                    c2: None,
                });
                prev = Some(to);
            }
            Command::Quad(q, p) => {
                let from = prev?;
                let a = vertices[from].point();
                let to = push_vertex(&mut vertices, p);
                edges.push(Edge {
                    id: format!("e{}", edges.len()),
                    from: format!("v{from}"),
                    to: format!("v{to}"),
                    c1: Some(a.lerp(q, 2. / 3.)),
                    c2: Some(p.lerp(q, 2. / 3.)),
                });
                prev = Some(to);
            }
            Command::Cubic(c1, c2, p) => {
                let from = prev?;
                let to = push_vertex(&mut vertices, p);
                edges.push(Edge {
                    id: format!("e{}", edges.len()),
                    from: format!("v{from}"),
                    to: format!("v{to}"),
                    c1: Some(c1),
                    c2: Some(c2),
                });
                prev = Some(to);
            }
            Command::Close => {
                if let Some(from) = prev
                    && from != 0
                {
                    let last = vertices[from].point();
                    let first = vertices[0].point();
                    if (last - first).length() <= 1e-9 && !edges.is_empty() {
                        vertices.pop();
                        if let Some(last_edge) = edges.last_mut() {
                            last_edge.to = "v0".into();
                        }
                    } else {
                        edges.push(Edge {
                            id: format!("e{}", edges.len()),
                            from: format!("v{from}"),
                            to: "v0".into(),
                            c1: None,
                            c2: None,
                        });
                    }
                }
                break;
            }
            _ => return None,
        }
        if vertices.len() > 10_000 || edges.len() > 10_000 {
            return None;
        }
    }
    if vertices.len() < 2 || edges.is_empty() {
        return None;
    }
    Some(Network {
        filled_faces: None,
        curve_modes: None,
        vertices,
        edges,
        fill_rule: "nonzero".into(),
    })
}

fn transform_network(network: &mut Network, matrix: Transform) -> bool {
    for v in &mut network.vertices {
        let p = matrix.point(v.point());
        if !p.x.is_finite() || !p.y.is_finite() || p.x.abs() > 1e7 || p.y.abs() > 1e7 {
            return false;
        }
        v.x = p.x;
        v.y = p.y;
    }
    for e in &mut network.edges {
        for ctrl in [&mut e.c1, &mut e.c2].into_iter().flatten() {
            let p = matrix.point(*ctrl);
            if !p.x.is_finite() || !p.y.is_finite() || p.x.abs() > 1e7 || p.y.abs() > 1e7 {
                return false;
            }
            *ctrl = p;
        }
    }
    true
}

fn underlying_text_path(text: &Node, shape: &Node) -> Option<TextPath> {
    let rel = text.transform.inverse().ok()?.concat(shape.transform);
    let mut network = if shape.kind == "ellipse" && shape.network.is_none() && shape.arc.is_none() {
        clockwise_ellipse_network(shape.width, shape.height)?
    } else if let Some(net) = shape.network.as_deref() {
        let mut cloned = net.clone();
        cloned.filled_faces = None;
        cloned.curve_modes = None;
        cloned
    } else {
        let (fill, stroke) = shape.paths().ok()?;
        let source = if !stroke.commands.is_empty() {
            &stroke
        } else {
            &fill
        };
        first_contour_network(source)?
    };
    if !transform_network(&mut network, rel) {
        return None;
    }
    // Sketch shifts text along the underlying path according to horizontal
    // displacement of the text frame relative to the shape frame.
    let offset = (text.transform.0[4] - shape.transform.0[4]).clamp(0., 1e7);
    let candidate = TextPath {
        network,
        offset,
        normal: 0.,
        reverse: false,
    };
    Baseline::new(&candidate).ok()?;
    Some(candidate)
}

/// Bind imported Sketch `automaticallyDrawOnUnderlyingPath: true` text layers
/// to their underlying sibling path in the same parent container.
pub(super) fn attach_underlying_paths(doc: &mut Document) -> bool {
    let targets: Vec<String> = doc
        .nodes
        .values()
        .filter(|n| {
            n.kind == "text"
                && n.text_path.is_none()
                && n.bindings
                    .get(SKETCH_TEXT_ON_UNDERLYING_PATH)
                    .is_some_and(|v| v == "true")
        })
        .map(|n| n.id.clone())
        .collect();
    let mut attached = Vec::new();
    for id in targets {
        let Some(text) = doc.nodes.get(&id) else {
            continue;
        };
        let Some(shape) = find_underlying_shape(doc, &id) else {
            continue;
        };
        if let Some(tp) = underlying_text_path(text, shape) {
            attached.push((id, tp));
        }
    }
    let any = !attached.is_empty();
    for (id, tp) in attached {
        if let Some(node) = doc.nodes.get_mut(&id) {
            node.text_path = Some(Box::new(tp));
            node.bindings
                .insert(SKETCH_TEXT_ON_UNDERLYING_PATH.into(), "attached".into());
        }
    }
    any
}

/// Sketch has no standalone per-text path field; it can only represent text on
/// an underlying sibling shape via `automaticallyDrawOnUnderlyingPath: true`.
pub(super) fn can_export_on_underlying_path(doc: &Document, node: &Node) -> bool {
    if node.kind != "text" {
        return false;
    }
    let Some(tp) = node.text_path.as_deref() else {
        return false;
    };
    let Some(shape) = find_underlying_shape(doc, &node.id) else {
        return false;
    };
    if matches!(
        sketch_binding(doc, node, SKETCH_TEXT_ON_UNDERLYING_PATH),
        Some("attached" | "true")
    ) {
        return true;
    }
    underlying_text_path(node, shape).is_some_and(|expected| expected.network == tp.network)
}
