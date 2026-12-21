//! Interactive vector tools retain authored cubic segments; no raster preview geometry.
use crate::{
    math::Point,
    scene::{Edge, Network, Vertex},
};
use serde::{Deserialize, Serialize};
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub network: Network,
    pub point: Point,
    pub action: String,
    #[serde(default)]
    pub edge: Option<String>,
    #[serde(default)]
    pub delta: Point,
    #[serde(default)]
    pub parameter: Option<f64>,
    #[serde(default)]
    pub nonce: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultData {
    pub network: Network,
    pub edge: String,
    pub parameter: f64,
    pub distance: f64,
}
fn controls_indexed(
    vertices: &std::collections::HashMap<&str, Point>,
    e: &Edge,
) -> Result<[Point; 4], String> {
    let a = *vertices.get(e.from.as_str()).ok_or("Missing vertex")?;
    let b = *vertices.get(e.to.as_str()).ok_or("Missing vertex")?;
    Ok(
        match crate::vector_geometry::edge_cubic_controls(a, b, e.c1, e.c2) {
            Some((c1, c2)) => [a, c1, c2, b],
            None => [a, a.lerp(b, 1. / 3.), a.lerp(b, 2. / 3.), b],
        },
    )
}
#[cfg(test)]
fn controls(g: &Network, e: &Edge) -> Result<[Point; 4], String> {
    let vertices: std::collections::HashMap<&str, Point> = g
        .vertices
        .iter()
        .map(|v| (v.id.as_str(), Point::new(v.x, v.y)))
        .collect();
    controls_indexed(&vertices, e)
}
fn cubic_hull_distance_lower_bound(c: [Point; 4], p: Point) -> f64 {
    let mut min_x = c[0].x;
    let mut max_x = c[0].x;
    let mut min_y = c[0].y;
    let mut max_y = c[0].y;
    for q in &c[1..] {
        min_x = min_x.min(q.x);
        max_x = max_x.max(q.x);
        min_y = min_y.min(q.y);
        max_y = max_y.max(q.y);
    }
    let dx = if p.x < min_x {
        min_x - p.x
    } else if p.x > max_x {
        p.x - max_x
    } else {
        0.
    };
    let dy = if p.y < min_y {
        min_y - p.y
    } else if p.y > max_y {
        p.y - max_y
    } else {
        0.
    };
    dx.hypot(dy)
}
fn path_control_hull_contains(path: &crate::path::Path, p: Point) -> bool {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut include = |q: Point| {
        min_x = min_x.min(q.x);
        min_y = min_y.min(q.y);
        max_x = max_x.max(q.x);
        max_y = max_y.max(q.y);
    };
    for cmd in &path.commands {
        match *cmd {
            crate::path::Command::Move(a) | crate::path::Command::Line(a) => include(a),
            crate::path::Command::Quad(a, b) => {
                include(a);
                include(b);
            }
            crate::path::Command::Cubic(a, b, c) => {
                include(a);
                include(b);
                include(c);
            }
            crate::path::Command::Arc { center, radius, .. } => {
                include(Point::new(
                    center.x - radius.x.abs(),
                    center.y - radius.y.abs(),
                ));
                include(Point::new(
                    center.x + radius.x.abs(),
                    center.y + radius.y.abs(),
                ));
            }
            crate::path::Command::SmoothCorner(sc) => {
                include(Point::new(
                    sc.center.x - sc.radius.abs(),
                    sc.center.y - sc.radius.abs(),
                ));
                include(Point::new(
                    sc.center.x + sc.radius.abs(),
                    sc.center.y + sc.radius.abs(),
                ));
            }
            crate::path::Command::Close => {}
        }
    }
    min_x.is_finite() && p.x >= min_x && p.x <= max_x && p.y >= min_y && p.y <= max_y
}
fn at(c: [Point; 4], t: f64) -> Point {
    let s = 1. - t;
    c[0] * (s * s * s) + c[1] * (3. * s * s * t) + c[2] * (3. * s * t * t) + c[3] * (t * t * t)
}
fn nearest(c: [Point; 4], p: Point) -> (f64, f64) {
    let mut t = 0.;
    let mut best = f64::INFINITY;
    for i in 0..=64 {
        let x = i as f64 / 64.;
        let d = (at(c, x) - p).length();
        if d < best {
            best = d;
            t = x
        }
    }
    let mut lo = (t - 1. / 64.).max(0.);
    let mut hi = (t + 1. / 64.).min(1.);
    for _ in 0..32 {
        let a = lo + (hi - lo) / 3.;
        let b = hi - (hi - lo) / 3.;
        if (at(c, a) - p).length() < (at(c, b) - p).length() {
            hi = b
        } else {
            lo = a
        }
    }
    t = (lo + hi) / 2.;
    (t, (at(c, t) - p).length())
}
pub fn apply(mut r: Request) -> Result<ResultData, String> {
    if !r.point.finite()
        || !r.delta.finite()
        || r.network.edges.len() > 10000
        || r.network.vertices.len() > 10000
        || r.network.edges.is_empty()
        || r.nonce.len() > 100
    {
        return Err("Invalid vector tool input".into());
    }
    r.network.paths()?;
    let (i, nearest_t, distance, c) = {
        let vertices: std::collections::HashMap<&str, Point> = r
            .network
            .vertices
            .iter()
            .map(|v| (v.id.as_str(), Point::new(v.x, v.y)))
            .collect();
        let mut chosen: Option<(usize, f64, f64, [Point; 4])> = None;
        for (i, e) in r.network.edges.iter().enumerate() {
            if r.edge.as_ref().is_some_and(|id| id != &e.id) {
                continue;
            }
            let c = controls_indexed(&vertices, e)?;
            if let Some((_, _, best, _)) = chosen
                && cubic_hull_distance_lower_bound(c, r.point) >= best
            {
                continue;
            }
            let (t, d) = nearest(c, r.point);
            if chosen.is_none_or(|(_, _, best, _)| d < best) {
                chosen = Some((i, t, d, c))
            }
        }
        chosen.ok_or("No vector segment")?
    };
    let parameter = r.parameter.unwrap_or(nearest_t);
    if !parameter.is_finite() || !(0. ..=1.).contains(&parameter) {
        return Err("Invalid curve parameter".into());
    }
    let e = r.network.edges[i].clone();
    match r.action.as_str() {
        "nearest" => {}
        "bend" => {
            // Moving both controls by `delta / (3 t (1-t))` moves B(t) exactly.
            // Near an endpoint that factor explodes (33x at t=0.01); keep the
            // bent point inside the middle of the span so handle motion stays
            // proportional to the pointer.
            let t = parameter.clamp(0.1, 0.9);
            let shift = r.delta * (1. / (3. * t * (1. - t)));
            let edge = &mut r.network.edges[i];
            edge.c1 = Some(c[1] + shift);
            edge.c2 = Some(c[2] + shift);
            let edited = edge.clone();
            let modes = r.network.curve_modes.clone().unwrap_or_default();
            for (vertex, point) in [
                (edited.from.as_str(), edited.c1),
                (edited.to.as_str(), edited.c2),
            ] {
                let Some(mode) = modes.get(vertex) else {
                    continue;
                };
                let mirrored_mode = matches!(
                    mode,
                    crate::scene::CurveMode::Mirrored | crate::scene::CurveMode::Asymmetric
                );
                if !mirrored_mode {
                    continue;
                }
                let asymmetric = matches!(mode, crate::scene::CurveMode::Asymmetric);
                let Some(at) = r
                    .network
                    .vertices
                    .iter()
                    .find(|v| v.id == vertex)
                    .map(|v| Point::new(v.x, v.y))
                else {
                    continue;
                };
                let Some(point) = point else { continue };
                let mirrored = Point::new(at.x * 2. - point.x, at.y * 2. - point.y);
                // A branch hub (degree 3+) has no unique sister handle.
                // Mirroring the first sibling would silently bend an unrelated
                // branch, so constrain mirroring to ordinary degree-2 anchors.
                let mut degree = 0usize;
                let mut other = None;
                for (index, candidate) in r.network.edges.iter().enumerate() {
                    if candidate.from == vertex {
                        degree += 1;
                        if candidate.id != edited.id {
                            other = Some((index, "c1"));
                        }
                    }
                    if candidate.to == vertex {
                        degree += 1;
                        if candidate.id != edited.id {
                            other = Some((index, "c2"));
                        }
                    }
                }
                if degree > 2 {
                    continue;
                }
                let Some((other, other_control)) = other else {
                    continue;
                };
                let other_edge = &r.network.edges[other];
                let existing = if other_control == "c1" {
                    other_edge.c1
                } else {
                    other_edge.c2
                };
                let value = if asymmetric {
                    let length = existing.map_or(0., |handle| (handle - at).length());
                    let direction = mirrored - at;
                    let span = direction.length();
                    if span <= 1e-12 {
                        existing
                    } else {
                        Some(at + direction * (length / span))
                    }
                } else {
                    Some(mirrored)
                };
                if let Some(value) = value {
                    if other_control == "c1" {
                        r.network.edges[other].c1 = Some(value);
                    } else {
                        r.network.edges[other].c2 = Some(value);
                    }
                }
            }
        }
        "cut" => {
            if !(0.000001..0.999999).contains(&parameter) {
                return Err("Cut inside a segment".into());
            }
            let t = parameter;
            let a = c[0].lerp(c[1], t);
            let b = c[1].lerp(c[2], t);
            let d = c[2].lerp(c[3], t);
            let ab = a.lerp(b, t);
            let bd = b.lerp(d, t);
            let mid = ab.lerp(bd, t);
            let v1 = format!("{}:a", r.nonce);
            let v2 = format!("{}:b", r.nonce);
            let edge = format!("{}:edge", r.nonce);
            if r.nonce.is_empty()
                || r.network.vertices.iter().any(|v| v.id == v1 || v.id == v2)
                || r.network.edges.iter().any(|e| e.id == edge)
            {
                return Err("Cut identity collision".into());
            }
            r.network.vertices.extend([
                Vertex {
                    id: v1.clone(),
                    x: mid.x,
                    y: mid.y,
                },
                Vertex {
                    id: v2.clone(),
                    x: mid.x,
                    y: mid.y,
                },
            ]);
            let curve = e.c1.is_some() || e.c2.is_some();
            r.network.edges[i] = Edge {
                id: e.id.clone(),
                from: e.from,
                to: v1,
                c1: curve.then_some(a),
                c2: curve.then_some(ab),
            };
            r.network.edges.push(Edge {
                id: edge,
                from: v2,
                to: e.to,
                c1: curve.then_some(bd),
                c2: curve.then_some(d),
            });
        }
        _ => return Err("Unknown vector tool action".into()),
    }
    if r.action != "nearest" {
        r.network.paths()?;
    }
    Ok(ResultData {
        network: r.network,
        edge: e.id,
        parameter,
        distance,
    })
}

fn cross(a: Point, b: Point) -> f64 {
    a.x * b.y - a.y * b.x
}

fn cubic_at(c: [Point; 4], t: f64) -> Point {
    let u = 1. - t;
    let a = u * u * u;
    let b = 3. * u * u * t;
    let c0 = 3. * u * t * t;
    let d = t * t * t;
    Point::new(
        a * c[0].x + b * c[1].x + c0 * c[2].x + d * c[3].x,
        a * c[0].y + b * c[1].y + c0 * c[2].y + d * c[3].y,
    )
}

fn split_cubic(c: [Point; 4], t: f64) -> ([Point; 4], [Point; 4]) {
    let p01 = c[0].lerp(c[1], t);
    let p12 = c[1].lerp(c[2], t);
    let p23 = c[2].lerp(c[3], t);
    let p012 = p01.lerp(p12, t);
    let p123 = p12.lerp(p23, t);
    let p = p012.lerp(p123, t);
    ([c[0], p01, p012, p], [p, p123, p23, c[3]])
}

/// Intersection parameter on two segments. Endpoints are excluded so shared
/// vertices never create zero-length edges.
fn segment_intersection(a: Point, b: Point, c: Point, d: Point) -> Option<(f64, f64, Point)> {
    let r = Point::new(b.x - a.x, b.y - a.y);
    let s = Point::new(d.x - c.x, d.y - c.y);
    let denominator = cross(r, s);
    if denominator.abs() <= 1e-12 {
        return None;
    }
    let q = Point::new(c.x - a.x, c.y - a.y);
    let t = cross(q, s) / denominator;
    let u = cross(q, r) / denominator;
    if !(1e-9..=1. - 1e-9).contains(&t) || !(1e-9..=1. - 1e-9).contains(&u) {
        return None;
    }
    Some((t, u, Point::new(a.x + r.x * t, a.y + r.y * t)))
}

/// Split every pair of crossing cubic edges into a shared planar vertex. The
/// authored control handles are retained exactly through de Casteljau.
fn split_crossings(mut network: Network) -> Result<Network, String> {
    const STEP: usize = 16;
    if network.edges.len() < 2 || network.edges.len() > 1024 {
        return Ok(network);
    }
    let vertices: std::collections::HashMap<&str, Point> = network
        .vertices
        .iter()
        .map(|vertex| (vertex.id.as_str(), Point::new(vertex.x, vertex.y)))
        .collect();
    let curves = network
        .edges
        .iter()
        .map(|edge| controls_indexed(&vertices, edge))
        .collect::<Result<Vec<_>, _>>()?;
    let boxes = curves
        .iter()
        .map(|curve| {
            let mut min = curve[0];
            let mut max = curve[0];
            for point in &curve[1..] {
                min = Point::new(min.x.min(point.x), min.y.min(point.y));
                max = Point::new(max.x.max(point.x), max.y.max(point.y));
            }
            (min, max)
        })
        .collect::<Vec<_>>();
    let mut splits: std::collections::BTreeMap<usize, Vec<(f64, String)>> =
        std::collections::BTreeMap::new();
    let mut intersection_ids: std::collections::HashMap<(i64, i64), String> =
        std::collections::HashMap::new();
    let mut used: std::collections::HashSet<String> = network
        .vertices
        .iter()
        .map(|vertex| vertex.id.clone())
        .collect();
    used.extend(network.edges.iter().map(|edge| edge.id.clone()));
    let mut next_vertex = 0usize;
    let vertex_at = |point: Point,
                     network: &mut Network,
                     intersection_ids: &mut std::collections::HashMap<(i64, i64), String>,
                     used: &mut std::collections::HashSet<String>,
                     next_vertex: &mut usize|
     -> String {
        let key = (
            (point.x * 1_000_000.).round() as i64,
            (point.y * 1_000_000.).round() as i64,
        );
        if let Some(id) = intersection_ids.get(&key) {
            return id.clone();
        }
        let id = loop {
            let candidate = format!("paint-split-{}", *next_vertex);
            *next_vertex += 1;
            if used.insert(candidate.clone()) {
                break candidate;
            }
        };
        network.vertices.push(Vertex {
            id: id.clone(),
            x: point.x,
            y: point.y,
        });
        intersection_ids.insert(key, id.clone());
        id
    };
    for left in 0..curves.len() {
        for right in left + 1..curves.len() {
            if network.edges[left].from == network.edges[right].from
                || network.edges[left].from == network.edges[right].to
                || network.edges[left].to == network.edges[right].from
                || network.edges[left].to == network.edges[right].to
            {
                continue;
            }
            if boxes[left].0.x > boxes[right].1.x
                || boxes[right].0.x > boxes[left].1.x
                || boxes[left].0.y > boxes[right].1.y
                || boxes[right].0.y > boxes[left].1.y
            {
                continue;
            }
            let straight = network.edges[left].c1.is_none()
                && network.edges[left].c2.is_none()
                && network.edges[right].c1.is_none()
                && network.edges[right].c2.is_none();
            let hit = if straight {
                segment_intersection(
                    curves[left][0],
                    curves[left][3],
                    curves[right][0],
                    curves[right][3],
                )
                .map(|(t, u, point)| (t, u, point))
            } else {
                let mut found = None;
                for a in 0..STEP {
                    let a0 = a as f64 / STEP as f64;
                    let a1 = (a + 1) as f64 / STEP as f64;
                    let p0 = cubic_at(curves[left], a0);
                    let p1 = cubic_at(curves[left], a1);
                    for b in 0..STEP {
                        let b0 = b as f64 / STEP as f64;
                        let b1 = (b + 1) as f64 / STEP as f64;
                        let q0 = cubic_at(curves[right], b0);
                        let q1 = cubic_at(curves[right], b1);
                        if let Some((local_a, local_b, point)) =
                            segment_intersection(p0, p1, q0, q1)
                        {
                            found =
                                Some((a0 + local_a * (a1 - a0), b0 + local_b * (b1 - b0), point));
                            break;
                        }
                    }
                    if found.is_some() {
                        break;
                    }
                }
                found
            };
            let Some((t_left, t_right, point)) = hit else {
                continue;
            };
            if !point.finite() {
                continue;
            }
            let left_id = vertex_at(
                point,
                &mut network,
                &mut intersection_ids,
                &mut used,
                &mut next_vertex,
            );
            let right_id = vertex_at(
                point,
                &mut network,
                &mut intersection_ids,
                &mut used,
                &mut next_vertex,
            );
            splits.entry(left).or_default().push((t_left, left_id));
            splits.entry(right).or_default().push((t_right, right_id));
        }
    }
    if splits.is_empty() {
        return Ok(network);
    }
    let mut edges =
        Vec::with_capacity(network.edges.len() + splits.values().map(Vec::len).sum::<usize>());
    let mut next_edge = 0usize;
    for (index, edge) in network.edges.iter().enumerate() {
        let Some(planned) = splits.get(&index) else {
            edges.push(edge.clone());
            continue;
        };
        let mut planned = planned.clone();
        planned.sort_by(|a, b| a.0.total_cmp(&b.0));
        planned.dedup_by(|a, b| (a.0 - b.0).abs() <= 1e-9);
        let straight = edge.c1.is_none() && edge.c2.is_none();
        let mut curve = curves[index];
        let mut from = edge.from.clone();
        let mut start_t = 0f64;
        let mut first = true;
        for (t, vertex) in planned {
            let local = ((t - start_t) / (1. - start_t)).clamp(0., 1.);
            let (left, right) = split_cubic(curve, local);
            let (c1, c2) = if straight {
                (None, None)
            } else {
                (Some(left[1]), Some(left[2]))
            };
            let id = if first {
                first = false;
                edge.id.clone()
            } else {
                loop {
                    let candidate = format!("paint-split-edge-{next_edge}");
                    next_edge += 1;
                    if used.insert(candidate.clone()) {
                        break candidate;
                    }
                }
            };
            edges.push(Edge {
                id,
                from: from.clone(),
                to: vertex.clone(),
                c1,
                c2,
            });
            curve = right;
            from = vertex;
            start_t = t;
        }
        let (c1, c2) = if straight {
            (None, None)
        } else {
            (Some(curve[1]), Some(curve[2]))
        };
        edges.push(Edge {
            id: {
                let id = loop {
                    let candidate = format!("paint-split-edge-{next_edge}");
                    next_edge += 1;
                    if used.insert(candidate.clone()) {
                        break candidate;
                    }
                };
                id
            },
            from,
            to: edge.to.clone(),
            c1,
            c2,
        });
    }
    network.edges = edges;
    Ok(network)
}

pub fn fill_region(
    mut network: Network,
    point: Point,
    initially_filled: bool,
) -> Result<Network, String> {
    if !point.finite() || network.edges.len() > 10000 || network.vertices.len() > 10000 {
        return Err("Invalid fill selection".into());
    }
    // Crossing strokes only form faces when the arrangement has vertices at
    // every intersection. A paint-bucket click on an X otherwise produced a
    // self-intersecting six-edge loop instead of four quadrants.
    network = split_crossings(network)?;
    let faces = network.faces()?;
    let mut hits = Vec::new();
    for (key, path) in &faces {
        if !path_control_hull_contains(path, point) {
            continue;
        }
        let contours = path.flatten(crate::math::Transform::default(), 0.01)?;
        if crate::path::winding(point, &contours) != 0 {
            hits.push((
                key.clone(),
                contours
                    .iter()
                    .map(|c| crate::path::area(&c.points).abs())
                    .sum::<f64>(),
            ))
        }
    }
    hits.sort_by(|a, b| a.1.total_cmp(&b.1));
    let key = hits
        .first()
        .map(|h| h.0.clone())
        .ok_or("Click a closed vector region")?;
    let mut selected = network.filled_faces.take().unwrap_or_else(|| {
        if initially_filled {
            faces.iter().map(|f| f.0.clone()).collect()
        } else {
            vec![]
        }
    });
    let same = |a: &Vec<String>, b: &Vec<String>| {
        let mut a = a.clone();
        let mut b = b.clone();
        a.sort();
        b.sort();
        a == b
    };
    let clicked_selected = selected.iter().any(|face| same(face, &key));
    if clicked_selected {
        selected.retain(|face| !same(face, &key));
        // Even-odd and non-zero rings nest a hole inside the clicked face.
        // Clearing the outer ring must clear its hole too, or the hole turns
        // into a filled island.
        if let Some((_, path)) = faces.iter().find(|(face, _)| same(face, &key)) {
            let contours = path.flatten(crate::math::Transform::default(), 0.01)?;
            selected.retain(|face| {
                let Some((_, nested)) = faces.iter().find(|(candidate, _)| same(candidate, face))
                else {
                    return true;
                };
                let Ok(points) = nested.flatten(crate::math::Transform::default(), 0.01) else {
                    return true;
                };
                let Some(point) = points.first().and_then(|c| c.points.first()).copied() else {
                    return true;
                };
                crate::path::winding(point, &contours) == 0
            });
        }
    } else {
        selected.push(key)
    }
    network.filled_faces = Some(selected);
    Ok(network)
}

/// Translate selected vertices and their incident control points exactly once.
pub fn translate_vertices(
    mut network: Network,
    ids: &[String],
    delta: Point,
) -> Result<Network, String> {
    use std::collections::HashSet;
    if !delta.finite()
        || ids.len() > 10000
        || network.vertices.len() > 10000
        || network.edges.len() > 10000
    {
        return Err("Invalid vertex translation".into());
    }
    let selected: HashSet<_> = ids.iter().map(String::as_str).collect();
    if selected
        .iter()
        .any(|id| !network.vertices.iter().any(|v| v.id == *id))
    {
        return Err("Unknown selected vertex".into());
    }
    for v in &mut network.vertices {
        if selected.contains(v.id.as_str()) {
            v.x += delta.x;
            v.y += delta.y
        }
    }
    for e in &mut network.edges {
        if selected.contains(e.from.as_str())
            && let Some(p) = &mut e.c1
        {
            *p = *p + delta
        }
        if selected.contains(e.to.as_str())
            && let Some(p) = &mut e.c2
        {
            *p = *p + delta
        }
    }
    if network
        .vertices
        .iter()
        .any(|v| !v.x.is_finite() || !v.y.is_finite() || v.x.abs() > 1e7 || v.y.abs() > 1e7)
        || network
            .edges
            .iter()
            .flat_map(|e| [e.c1, e.c2])
            .flatten()
            .any(|p| !p.finite() || p.x.abs() > 1e7 || p.y.abs() > 1e7)
    {
        return Err("Vertex translation exceeds coordinate budget".into());
    }
    network.paths()?;
    Ok(network)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn request(action: &str) -> Request {
        Request {
            network: Network {
                vertices: vec![
                    Vertex {
                        id: "a".into(),
                        x: 0.,
                        y: 0.,
                    },
                    Vertex {
                        id: "b".into(),
                        x: 100.,
                        y: 0.,
                    },
                ],
                edges: vec![Edge {
                    id: "e".into(),
                    from: "a".into(),
                    to: "b".into(),
                    c1: None,
                    c2: None,
                }],
                filled_faces: None,
                curve_modes: None,
                fill_rule: "evenodd".into(),
            },
            point: Point::new(50., 0.),
            action: action.into(),
            edge: None,
            delta: Point::new(0., 30.),
            parameter: Some(0.5),
            nonce: "cut".into(),
        }
    }
    #[test]
    fn bend_moves_point_and_retains_endpoints() {
        let out = apply(request("bend")).unwrap();
        let c = controls(&out.network, &out.network.edges[0]).unwrap();
        assert!((at(c, 0.5) - Point::new(50., 30.)).length() < 1e-9);
        assert_eq!(c[0], Point::new(0., 0.));
        assert_eq!(c[3], Point::new(100., 0.));
    }
    #[test]
    fn bend_near_an_endpoint_bounds_handle_amplification() {
        let mut r = request("bend");
        r.parameter = Some(0.0);
        r.delta = Point::new(0., 30.);
        let out = apply(r).unwrap();
        let c = controls(&out.network, &out.network.edges[0]).unwrap();
        // The bent point stays at 10% of the span and moves by the pointer
        // delta; handles move at most ~3.7x the pointer instead of 33x.
        assert!((at(c, 0.1) - Point::new(10., 30.)).length() < 1e-9);
        assert!((c[1].y - c[0].y) <= 30. * 4.);
    }
    #[test]
    fn bend_does_not_mirror_an_unrelated_branch_at_a_hub() {
        let mut r = request("bend");
        r.edge = Some("e1".into());
        r.network = Network {
            vertices: vec![
                Vertex {
                    id: "h".into(),
                    x: 0.,
                    y: 0.,
                },
                Vertex {
                    id: "a".into(),
                    x: 100.,
                    y: 0.,
                },
                Vertex {
                    id: "b".into(),
                    x: -50.,
                    y: 80.,
                },
                Vertex {
                    id: "c".into(),
                    x: -50.,
                    y: -80.,
                },
            ],
            edges: vec![
                Edge {
                    id: "e1".into(),
                    from: "h".into(),
                    to: "a".into(),
                    c1: Some(Point::new(30., 0.)),
                    c2: Some(Point::new(70., 40.)),
                },
                Edge {
                    id: "e2".into(),
                    from: "b".into(),
                    to: "h".into(),
                    c1: None,
                    c2: Some(Point::new(-20., 30.)),
                },
                Edge {
                    id: "e3".into(),
                    from: "c".into(),
                    to: "h".into(),
                    c1: None,
                    c2: Some(Point::new(-20., -30.)),
                },
            ],
            filled_faces: None,
            curve_modes: Some(Box::new(std::collections::BTreeMap::from([(
                "h".into(),
                crate::scene::CurveMode::Mirrored,
            )]))),
            fill_rule: "evenodd".into(),
        };
        let out = apply(r).unwrap();
        let edge = |id: &str| out.network.edges.iter().find(|e| e.id == id).unwrap();
        assert_ne!(edge("e1").c1, Some(Point::new(30., 0.)));
        assert_eq!(edge("e2").c2, Some(Point::new(-20., 30.)));
        assert_eq!(edge("e3").c2, Some(Point::new(-20., -30.)));
    }
    #[test]
    fn bend_mirrors_the_unique_sister_handle_at_a_degree_two_anchor() {
        let mut r = request("bend");
        r.network = Network {
            vertices: vec![
                Vertex {
                    id: "z".into(),
                    x: -100.,
                    y: 0.,
                },
                Vertex {
                    id: "a".into(),
                    x: 0.,
                    y: 0.,
                },
                Vertex {
                    id: "b".into(),
                    x: 100.,
                    y: 0.,
                },
            ],
            edges: vec![
                Edge {
                    id: "e0".into(),
                    from: "z".into(),
                    to: "a".into(),
                    c1: None,
                    c2: Some(Point::new(-30., 0.)),
                },
                Edge {
                    id: "e".into(),
                    from: "a".into(),
                    to: "b".into(),
                    c1: Some(Point::new(30., 0.)),
                    c2: None,
                },
            ],
            filled_faces: None,
            curve_modes: Some(Box::new(std::collections::BTreeMap::from([(
                "a".into(),
                crate::scene::CurveMode::Mirrored,
            )]))),
            fill_rule: "evenodd".into(),
        };
        r.edge = Some("e".into());
        r.delta = Point::new(0., 30.);
        let out = apply(r).unwrap();
        let edited = out.network.edges.iter().find(|e| e.id == "e").unwrap();
        let sister = out.network.edges.iter().find(|e| e.id == "e0").unwrap();
        let c1 = edited.c1.unwrap();
        assert_eq!(sister.c2, Some(Point::new(-c1.x, -c1.y)));
    }
    #[test]
    fn cut_cubic_retains_the_curve_exactly() {
        let mut r = request("cut");
        r.network.edges[0].c1 = Some(Point::new(10., 80.));
        r.network.edges[0].c2 = Some(Point::new(80., -40.));
        let original = controls(&r.network, &r.network.edges[0]).unwrap();
        let out = apply(r).unwrap();
        assert_eq!(out.network.vertices.len(), 4);
        let a = controls(&out.network, &out.network.edges[0]).unwrap();
        let b = controls(&out.network, &out.network.edges[1]).unwrap();
        for i in 0..=100 {
            let t = i as f64 / 100.;
            let p = if t <= 0.5 {
                at(a, t * 2.)
            } else {
                at(b, (t - 0.5) * 2.)
            };
            assert!((p - at(original, t)).length() < 1e-10)
        }
    }
}
