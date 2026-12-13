//! Region-based Shape Builder. Geometry uses the same cubic intersection graph
//! and 0.001 world-unit tolerance as live curve Booleans, with explicit stroke
//! outline expansion, zero-width open divider curves, >16 shape support, and
//! authoritative analytic cubic segment hit-testing.
use crate::{
    boolean, curve_boolean,
    math::{Point, Transform},
    path::{Command, Path},
    scene::{Network, Node, Paint},
    stroke,
};
use base64::Engine;
use flo_curves::{Coord2, bezier::path::*};
use image::ImageDecoder;
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet},
    sync::atomic::{AtomicU64, Ordering},
};

pub const MAX_SOURCE_SHAPES: usize = 64;
pub const MAX_SOURCE_SEGMENTS: usize = 16_384;
pub const MAX_REGIONS: usize = 512;
pub const MAX_OUTPUT_SEGMENTS: usize = 16_384;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StyleSource {
    pub node: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke: Option<usize>,
    pub order: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub id: String,
    pub sources: Vec<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_source: Option<StyleSource>,
    #[serde(default)]
    pub bounds: [f64; 4],
    pub network: Network,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    #[serde(default)]
    pub nodes: Vec<Node>,
    #[serde(default)]
    pub region_ids: Vec<String>,
    #[serde(default)]
    pub mode: Mode,
    #[serde(default)]
    pub cache_id: Option<u64>,
    #[serde(default)]
    pub regions: Vec<Region>,
    #[serde(default)]
    pub a: Option<Point>,
    #[serde(default)]
    pub b: Option<Point>,
}

#[derive(Default, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Partition,
    Merge,
    Erase,
    Pick,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    pub regions: Vec<Region>,
    pub networks: Vec<Network>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub image_sizes: BTreeMap<String, [u32; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_id: Option<u64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hit_region_ids: Vec<String>,
}

#[derive(Clone)]
struct ClosedOperand {
    curves: Vec<SimpleBezierPath>,
    evenodd: bool,
    style: StyleSource,
}

#[derive(Clone)]
struct CubicPoly {
    x: [f64; 4],
    y: [f64; 4],
    bounds: [f64; 4],
}

#[derive(Clone)]
struct CachedRegion {
    id: String,
    bounds: [f64; 4],
    curves: Vec<CubicPoly>,
}

static NEXT_CACHE_ID: AtomicU64 = AtomicU64::new(1);

thread_local! {
    // Bounded 2-slot LRU for active canvas + dialog preview picking. Pure
    // immutable cubic polynomials only; no document ownership or mutable refs.
    static PICK_CACHE: RefCell<Vec<(u64, Vec<CachedRegion>)>> = const { RefCell::new(Vec::new()) };
}

fn cache_regions(regions: &[Region]) -> Result<u64, String> {
    let mut prepared = Vec::with_capacity(regions.len());
    for region in regions {
        prepared.push(compile_region(region)?);
    }
    let id = NEXT_CACHE_ID.fetch_add(1, Ordering::Relaxed);
    PICK_CACHE.with(|slot| {
        let mut entries = slot.borrow_mut();
        if entries.len() >= 2 {
            entries.remove(0);
        }
        entries.push((id, prepared));
    });
    Ok(id)
}

fn poly_coeffs(a: f64, b: f64, c: f64, d: f64) -> [f64; 4] {
    [-a + 3. * b - 3. * c + d, 3. * a - 6. * b + 3. * c, -3. * a + 3. * b, a]
}

fn poly_eval(p: &[f64; 4], t: f64) -> f64 {
    ((p[0] * t + p[1]) * t + p[2]) * t + p[3]
}

fn poly_turns(p: &[f64; 4]) -> Vec<f64> {
    let a = 3. * p[0];
    let b = 2. * p[1];
    let c = p[2];
    let scale = a.abs().max(b.abs()).max(c.abs()).max(1.);
    if a.abs() < scale * 1e-14 {
        if b.abs() < scale * 1e-14 {
            return Vec::new();
        }
        let r = -c / b;
        return if r > 0. && r < 1. { vec![r] } else { Vec::new() };
    }
    let d = b * b - 4. * a * c;
    if d < 0. {
        return Vec::new();
    }
    let sign = if b == 0. { 1. } else { b.signum() };
    let q = -0.5 * (b + sign * d.sqrt());
    let mut roots = if q == 0. { vec![-b / (2. * a)] } else { vec![q / a, c / q] };
    roots.retain(|t| *t > 0. && *t < 1.);
    roots.sort_by(f64::total_cmp);
    roots.dedup_by(|x, y| (*x - *y).abs() <= 1e-12);
    roots
}

fn poly_roots(p: &[f64; 4]) -> Vec<f64> {
    let mut stops = vec![0.];
    stops.extend(poly_turns(p));
    stops.push(1.);
    let epsilon = p.iter().fold(1_f64, |m, v| m.max(v.abs())) * 1e-12;
    let mut out = Vec::new();
    for &t in &stops {
        if poly_eval(p, t).abs() <= epsilon {
            out.push(t);
        }
    }
    for pair in stops.windows(2) {
        let (mut lo, mut hi) = (pair[0], pair[1]);
        let (mut l, mut h) = (poly_eval(p, lo), poly_eval(p, hi));
        if l == 0. || h == 0. || (l < 0.) == (h < 0.) {
            continue;
        }
        for _ in 0..48 {
            let mid = (lo + hi) * 0.5;
            let m = poly_eval(p, mid);
            if (m < 0.) == (l < 0.) {
                lo = mid;
                l = m;
            } else {
                hi = mid;
                h = m;
            }
            let _ = h;
        }
        out.push((lo + hi) * 0.5);
    }
    out.sort_by(f64::total_cmp);
    let mut deduped: Vec<f64> = Vec::with_capacity(out.len());
    for t in out {
        if deduped.last().is_none_or(|prev| t - *prev > 1e-10) {
            deduped.push(t);
        }
    }
    deduped
}

fn network_hull_bounds(network: &Network) -> [f64; 4] {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for v in &network.vertices {
        min_x = min_x.min(v.x);
        min_y = min_y.min(v.y);
        max_x = max_x.max(v.x);
        max_y = max_y.max(v.y);
    }
    for e in &network.edges {
        for p in [e.c1, e.c2].into_iter().flatten() {
            min_x = min_x.min(p.x);
            min_y = min_y.min(p.y);
            max_x = max_x.max(p.x);
            max_y = max_y.max(p.y);
        }
    }
    if !min_x.is_finite() {
        [0., 0., 0., 0.]
    } else {
        [min_x, min_y, max_x, max_y]
    }
}

fn compile_region(region: &Region) -> Result<CachedRegion, String> {
    let vertices: BTreeMap<&str, Point> = region
        .network
        .vertices
        .iter()
        .map(|v| (v.id.as_str(), Point::new(v.x, v.y)))
        .collect();
    let mut curves = Vec::with_capacity(region.network.edges.len());
    for edge in &region.network.edges {
        let a = *vertices
            .get(edge.from.as_str())
            .ok_or("Invalid Shape Builder preview edge")?;
        let d = *vertices
            .get(edge.to.as_str())
            .ok_or("Invalid Shape Builder preview edge")?;
        let b = edge.c1.unwrap_or(a);
        let c = edge.c2.unwrap_or(d);
        let min_x = a.x.min(b.x).min(c.x).min(d.x);
        let min_y = a.y.min(b.y).min(c.y).min(d.y);
        let max_x = a.x.max(b.x).max(c.x).max(d.x);
        let max_y = a.y.max(b.y).max(c.y).max(d.y);
        curves.push(CubicPoly {
            x: poly_coeffs(a.x, b.x, c.x, d.x),
            y: poly_coeffs(a.y, b.y, c.y, d.y),
            bounds: [min_x, min_y, max_x, max_y],
        });
    }
    let bounds = if region.bounds != [0., 0., 0., 0.] {
        region.bounds
    } else {
        network_hull_bounds(&region.network)
    };
    Ok(CachedRegion {
        id: region.id.clone(),
        bounds,
        curves,
    })
}

fn cubic_contains(curves: &[CubicPoly], p: Point, checks: &mut usize) -> Result<bool, String> {
    let mut crossings = 0usize;
    for c in curves {
        *checks += 1;
        if *checks > 250_000 {
            return Err("拖动路径过于复杂，请缩短拖动距离".into());
        }
        // Ray cast along +X: skip curves strictly below, above, or strictly left of p.
        if p.y < c.bounds[1] || p.y > c.bounds[3] || c.bounds[2] < p.x {
            continue;
        }
        let mut stops = vec![0.];
        stops.extend(poly_turns(&c.y));
        stops.push(1.);
        for pair in stops.windows(2) {
            let (mut lo, mut hi) = (pair[0], pair[1]);
            let y0 = poly_eval(&c.y, lo);
            let y1 = poly_eval(&c.y, hi);
            if !((y0 <= p.y && y1 > p.y) || (y1 <= p.y && y0 > p.y)) {
                continue;
            }
            let rising = y0 < y1;
            for _ in 0..48 {
                let mid = (lo + hi) * 0.5;
                if (poly_eval(&c.y, mid) < p.y) == rising {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            if poly_eval(&c.x, (lo + hi) * 0.5) > p.x {
                crossings += 1;
            }
        }
    }
    Ok(crossings % 2 == 1)
}

fn pick_compiled_regions(regions: &[CachedRegion], a: Point, b: Point) -> Result<Vec<String>, String> {
    if ![a.x, a.y, b.x, b.y].iter().all(|v| v.is_finite()) {
        return Err("Invalid Shape Builder pointer coordinates".into());
    }
    let seg_bounds = [a.x.min(b.x), a.y.min(b.y), a.x.max(b.x), a.y.max(b.y)];
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let length2 = dx * dx + dy * dy;
    let mut checks = 0usize;
    let mut selected = Vec::new();
    for region in regions {
        if seg_bounds[2] < region.bounds[0]
            || seg_bounds[0] > region.bounds[2]
            || seg_bounds[3] < region.bounds[1]
            || seg_bounds[1] > region.bounds[3]
        {
            continue;
        }
        let mut cuts = vec![0., 1.];
        if length2 > 1e-20 {
            for c in &region.curves {
                checks += 1;
                if checks > 250_000 {
                    return Err("拖动路径过于复杂，请缩短拖动距离".into());
                }
                if seg_bounds[2] < c.bounds[0]
                    || seg_bounds[0] > c.bounds[2]
                    || seg_bounds[3] < c.bounds[1]
                    || seg_bounds[1] > c.bounds[3]
                {
                    continue;
                }
                let p = [
                    c.x[0] * dy - c.y[0] * dx,
                    c.x[1] * dy - c.y[1] * dx,
                    c.x[2] * dy - c.y[2] * dx,
                    (c.x[3] - a.x) * dy - (c.y[3] - a.y) * dx,
                ];
                for t in poly_roots(&p) {
                    let u = ((poly_eval(&c.x, t) - a.x) * dx + (poly_eval(&c.y, t) - a.y) * dy)
                        / length2;
                    if u > 0. && u < 1. {
                        cuts.push(u);
                    }
                }
                if cuts.len() > 2048 {
                    return Err("拖动交点过多，请缩短拖动距离".into());
                }
            }
        }
        cuts.sort_by(f64::total_cmp);
        let hit = if length2 <= 1e-20 {
            cubic_contains(&region.curves, a, &mut checks)?
        } else {
            let mut inside = false;
            for pair in cuts.windows(2) {
                if pair[1] - pair[0] <= 1e-12 {
                    continue;
                }
                let t = (pair[0] + pair[1]) * 0.5;
                let mid = Point::new(a.x + dx * t, a.y + dy * t);
                if mid.x >= region.bounds[0]
                    && mid.x <= region.bounds[2]
                    && mid.y >= region.bounds[1]
                    && mid.y <= region.bounds[3]
                    && cubic_contains(&region.curves, mid, &mut checks)?
                {
                    inside = true;
                    break;
                }
            }
            inside
        };
        if hit {
            selected.push(region.id.clone());
        }
    }
    Ok(selected)
}

pub fn pick_regions(regions: &[Region], a: Point, b: Point) -> Result<Vec<String>, String> {
    let compiled = regions
        .iter()
        .map(compile_region)
        .collect::<Result<Vec<_>, _>>()?;
    pick_compiled_regions(&compiled, a, b)
}

fn components(mut paths: Vec<SimpleBezierPath>) -> Vec<Vec<SimpleBezierPath>> {
    // Stable ordering independent of graph traversal. Control-hull bounds are
    // used only for ordering; region membership uses analytic cubic ray casts.
    let key = |p: &SimpleBezierPath| {
        let mut x = p.0.0;
        let mut y = p.0.1;
        for (a, b, c) in &p.1 {
            for q in [a, b, c] {
                x = x.min(q.0);
                y = y.min(q.1);
            }
        }
        (x, y)
    };
    paths.sort_by(|a, b| {
        let a = key(a);
        let b = key(b);
        a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1))
    });
    let nesting: Vec<Vec<usize>> = paths
        .iter()
        .enumerate()
        .map(|(i, p)| {
            paths
                .iter()
                .enumerate()
                .filter_map(|(j, q)| (i != j && path_contains_point(q, &p.0)).then_some(j))
                .collect()
        })
        .collect();
    let mut result = Vec::new();
    for i in 0..paths.len() {
        if nesting[i].len() % 2 != 0 {
            continue;
        }
        let mut component = vec![paths[i].clone()];
        for j in 0..paths.len() {
            if nesting[j].len() == nesting[i].len() + 1 && nesting[j].contains(&i) {
                component.push(paths[j].clone());
            }
        }
        result.push(component);
    }
    result
}

fn open_and_closed_curves(
    path: &Path,
    m: Transform,
) -> Result<(Vec<SimpleBezierPath>, Vec<SimpleBezierPath>), String> {
    let mut closed = Vec::new();
    let mut open = Vec::new();
    let mut parts = Vec::new();
    let mut start = Point::default();
    let mut pen = start;
    let c = |p: Point| {
        let p = m.point(p);
        Coord2(p.x, p.y)
    };
    for cmd in &path.commands {
        match *cmd {
            Command::Move(p) => {
                if !parts.is_empty() {
                    open.push((c(start), std::mem::take(&mut parts)));
                }
                start = p;
                pen = p;
            }
            Command::Line(p) => {
                if (p - pen).length() > 1e-10 {
                    parts.push((c(pen.lerp(p, 1. / 3.)), c(pen.lerp(p, 2. / 3.)), c(p)));
                }
                pen = p;
            }
            Command::Quad(q, p) => {
                parts.push((c(pen.lerp(q, 2. / 3.)), c(p.lerp(q, 2. / 3.)), c(p)));
                pen = p;
            }
            Command::Cubic(a, b, p) => {
                parts.push((c(a), c(b), c(p)));
                pen = p;
            }
            Command::Arc {
                center,
                radius,
                start: a,
                sweep,
            } => {
                let pieces = crate::path::rational_arc(
                    center,
                    radius,
                    a,
                    sweep,
                    std::f64::consts::FRAC_PI_4,
                )?;
                if pieces.is_empty() {
                    let end = center + Point::new(radius.x * a.cos(), radius.y * a.sin());
                    parts.push((c(end), c(end), c(end)));
                    pen = end;
                }
                for (from, piece) in pieces {
                    let (b1, b2, end) = piece.to_cubic(from);
                    parts.push((c(b1), c(b2), c(end)));
                    pen = end;
                }
            }
            Command::SmoothCorner(corner) => {
                for p in corner.legacy_points() {
                    parts.push((c(pen.lerp(p, 1. / 3.)), c(pen.lerp(p, 2. / 3.)), c(p)));
                    pen = p;
                }
            }
            Command::Close => {
                if (pen - start).length() > 1e-10 {
                    parts.push((
                        c(pen.lerp(start, 1. / 3.)),
                        c(pen.lerp(start, 2. / 3.)),
                        c(start),
                    ));
                }
                if !parts.is_empty() {
                    closed.push((c(start), std::mem::take(&mut parts)));
                }
                pen = start;
            }
        }
    }
    if !parts.is_empty() {
        open.push((c(start), parts));
    }
    Ok((closed, open))
}

fn check_curves_bounds(paths: &[SimpleBezierPath], bounds: &mut [f64; 4]) -> Result<usize, String> {
    let mut edges = 0usize;
    for (start, segments) in paths {
        edges += segments.len();
        for q in std::iter::once(start).chain(segments.iter().flat_map(|(a, b, c)| [a, b, c])) {
            if !q.0.is_finite() || !q.1.is_finite() || q.0.abs() > 1e8 || q.1.abs() > 1e8 {
                return Err("Shape Builder coordinates exceed finite geometry limits".into());
            }
            bounds[0] = bounds[0].min(q.0);
            bounds[1] = bounds[1].min(q.1);
            bounds[2] = bounds[2].max(q.0);
            bounds[3] = bounds[3].max(q.1);
        }
    }
    Ok(edges)
}

fn expand_node_stroke(
    node: &Node,
    fill_path: &Path,
    stroke_path: &Path,
    s: &crate::scene::Stroke,
) -> Result<Vec<SimpleBezierPath>, String> {
    if node.kind == "ellipse"
        && node.width > 0.
        && (node.width - node.height).abs() <= 1e-9
        && node.arc.is_none()
        && node.path_offset == 0.
        && node.network.is_none()
        && node.vector_geometry.is_none()
        && s.align == "center"
        && s.width >= node.width
        && s.width_profile.is_empty()
        && s.dash.is_empty()
        && s.start_marker.is_none()
        && s.end_marker.is_none()
    {
        let center = Point::new(node.width * 0.5, node.height * 0.5);
        let radius = (node.width + s.width) * 0.5;
        let mut disk = Path::default();
        disk.commands.extend([
            Command::Move(Point::new(center.x + radius, center.y)),
            Command::Arc {
                center,
                radius: Point::new(radius, radius),
                start: 0.,
                sweep: std::f64::consts::TAU,
            },
            Command::Close,
        ]);
        return curve_boolean::curves(&disk, node.transform);
    }
    let scale = (node.transform.0[0].hypot(node.transform.0[1]))
        .max(node.transform.0[2].hypot(node.transform.0[3]))
        .max(1.);
    let tol = (0.005 / scale).clamp(1e-4, 0.005);
    let stroke_flat = stroke_path.flatten(Transform::default(), tol)?;
    if fill_path.commands.is_empty() || s.align == "center" {
        let outlines = stroke::expand(&stroke_flat, s, tol, 0.)?;
        if outlines.is_empty() {
            return Ok(Vec::new());
        }
        let unioned = boolean::boolean(
            &outlines.into_iter().map(|c| vec![c]).collect::<Vec<_>>(),
            boolean::Operation::Union,
        )?;
        let mut outline_path = Path::default();
        for contour in unioned {
            if contour.points.len() >= 3 {
                outline_path
                    .commands
                    .extend(Path::polygon(&contour.points, true).commands);
            }
        }
        if outline_path.commands.is_empty() {
            return Ok(Vec::new());
        }
        return curve_boolean::curves(&outline_path, node.transform);
    }
    let (closed_flat, open_flat): (Vec<_>, Vec<_>) =
        stroke_flat.into_iter().partition(|c| c.closed);
    let mut combined = Vec::new();
    if !closed_flat.is_empty() {
        let outlines = stroke::expand(&closed_flat, s, tol, 0.)?;
        if !outlines.is_empty() {
            let unioned = boolean::boolean(
                &outlines.into_iter().map(|c| vec![c]).collect::<Vec<_>>(),
                boolean::Operation::Union,
            )?;
            let mut closed_path = Path::default();
            for contour in unioned {
                if contour.points.len() >= 3 {
                    closed_path
                        .commands
                        .extend(Path::polygon(&contour.points, true).commands);
                }
            }
            if !closed_path.commands.is_empty() {
                let clipped = curve_boolean::combine(
                    &[
                        (closed_path, node.transform, false),
                        (fill_path.clone(), node.transform, node.fill_even_odd()),
                    ],
                    if s.align == "inside" {
                        boolean::Operation::Intersect
                    } else {
                        boolean::Operation::Subtract
                    },
                )?;
                combined.extend(curve_boolean::curves(&clipped.paths()?.0, Transform::default())?);
            }
        }
    }
    if !open_flat.is_empty() {
        let outlines = stroke::expand(&open_flat, s, tol, 0.)?;
        if !outlines.is_empty() {
            let unioned = boolean::boolean(
                &outlines.into_iter().map(|c| vec![c]).collect::<Vec<_>>(),
                boolean::Operation::Union,
            )?;
            let mut open_path = Path::default();
            for contour in unioned {
                if contour.points.len() >= 3 {
                    open_path
                        .commands
                        .extend(Path::polygon(&contour.points, true).commands);
                }
            }
            if !open_path.commands.is_empty() {
                combined.extend(curve_boolean::curves(&open_path, node.transform)?);
            }
        }
    }
    Ok(combined)
}

fn line_seg(a: Coord2, b: Coord2) -> (Coord2, Coord2, Coord2) {
    (
        Coord2(a.0 + (b.0 - a.0) / 3., a.1 + (b.1 - a.1) / 3.),
        Coord2(a.0 + (b.0 - a.0) * 2. / 3., a.1 + (b.1 - a.1) * 2. / 3.),
        b,
    )
}

fn point_inside_closed(operands: &[ClosedOperand], pt: Coord2) -> bool {
    operands.iter().any(|op| {
        let crossings = op
            .curves
            .iter()
            .filter(|path| path_contains_point(*path, &pt))
            .count();
        crossings % 2 == 1
    })
}

fn segment_hits_closed(operands: &[CachedRegion], a: Point, b: Point) -> bool {
    pick_compiled_regions(operands, a, b).is_ok_and(|hits| !hits.is_empty())
}

fn start_tangent(curve: &SimpleBezierPath) -> (f64, f64) {
    let p0 = curve.0;
    for &(c1, c2, end) in &curve.1 {
        for q in [c1, c2, end] {
            let (dx, dy) = (q.0 - p0.0, q.1 - p0.1);
            let len = dx.hypot(dy);
            if len > 1e-9 {
                return (dx / len, dy / len);
            }
        }
    }
    (1., 0.)
}

fn end_tangent(curve: &SimpleBezierPath) -> (f64, f64) {
    let mut prev = curve.0;
    let mut chain = Vec::with_capacity(curve.1.len());
    for &(c1, c2, end) in &curve.1 {
        chain.push((prev, c1, c2, end));
        prev = end;
    }
    for (p0, c1, c2, end) in chain.into_iter().rev() {
        for q in [c2, c1, p0] {
            let (dx, dy) = (end.0 - q.0, end.1 - q.1);
            let len = dx.hypot(dy);
            if len > 1e-9 {
                return (dx / len, dy / len);
            }
        }
    }
    (1., 0.)
}

fn ray_box_exit(origin: Coord2, dir: (f64, f64), frame: [f64; 4]) -> Coord2 {
    let mut t = f64::INFINITY;
    if dir.0 > 1e-12 {
        t = t.min((frame[2] - origin.0) / dir.0);
    } else if dir.0 < -1e-12 {
        t = t.min((frame[0] - origin.0) / dir.0);
    }
    if dir.1 > 1e-12 {
        t = t.min((frame[3] - origin.1) / dir.1);
    } else if dir.1 < -1e-12 {
        t = t.min((frame[1] - origin.1) / dir.1);
    }
    let t = if t.is_finite() && t > 0. { t } else { 100. };
    Coord2(origin.0 + dir.0 * t, origin.1 + dir.1 * t)
}

fn perimeter_parameter(pt: Coord2, frame: [f64; 4]) -> f64 {
    let [x0, y0, x1, y1] = frame;
    let w = x1 - x0;
    let h = y1 - y0;
    let eps = 1e-6;
    if (pt.1 - y0).abs() <= eps {
        (pt.0 - x0).clamp(0., w)
    } else if (pt.0 - x1).abs() <= eps {
        w + (pt.1 - y0).clamp(0., h)
    } else if (pt.1 - y1).abs() <= eps {
        w + h + (x1 - pt.0).clamp(0., w)
    } else {
        2. * w + h + (y1 - pt.1).clamp(0., h)
    }
}

fn perimeter_walk_cw(from: Coord2, to: Coord2, frame: [f64; 4]) -> Vec<Coord2> {
    let [x0, y0, x1, y1] = frame;
    let w = x1 - x0;
    let h = y1 - y0;
    let total = 2. * (w + h);
    let s0 = perimeter_parameter(from, frame);
    let mut s1 = perimeter_parameter(to, frame);
    if s1 <= s0 + 1e-7 {
        s1 += total;
    }
    let corners = [
        (w, Coord2(x1, y0)),
        (w + h, Coord2(x1, y1)),
        (2. * w + h, Coord2(x0, y1)),
        (total, Coord2(x0, y0)),
        (total + w, Coord2(x1, y0)),
        (total + w + h, Coord2(x1, y1)),
        (total + 2. * w + h, Coord2(x0, y1)),
        (2. * total, Coord2(x0, y0)),
    ];
    let mut pts = Vec::new();
    for (pos, corner) in corners {
        if pos > s0 + 1e-7 && pos < s1 - 1e-7 {
            pts.push(corner);
        }
    }
    pts.push(to);
    pts
}

fn close_open_divider(
    curve: &SimpleBezierPath,
    closed_operands: &[ClosedOperand],
    compiled_closed: &[CachedRegion],
    world_box: [f64; 4],
    idx: usize,
) -> Option<SimpleBezierPath> {
    if curve.1.is_empty() {
        return None;
    }
    let p0 = curve.0;
    let p1 = curve.1.last()?.2;
    let t0 = start_tangent(curve);
    let t1 = end_tangent(curve);
    let q0 = if !point_inside_closed(closed_operands, p0) {
        p0
    } else {
        let ext = Coord2(p0.0 - t0.0 * 0.05, p0.1 - t0.1 * 0.05);
        if !point_inside_closed(closed_operands, ext) {
            ext
        } else {
            return None;
        }
    };
    let q1 = if !point_inside_closed(closed_operands, p1) {
        p1
    } else {
        let ext = Coord2(p1.0 + t1.0 * 0.05, p1.1 + t1.1 * 0.05);
        if !point_inside_closed(closed_operands, ext) {
            ext
        } else {
            return None;
        }
    };
    let mut frame = world_box;
    for q in [q0, q1] {
        frame[0] = frame[0].min(q.0);
        frame[1] = frame[1].min(q.1);
        frame[2] = frame[2].max(q.0);
        frame[3] = frame[3].max(q.1);
    }
    let span = (frame[2] - frame[0]).max(frame[3] - frame[1]).max(100.);
    let margin = span * 0.5 + 32. + (idx as f64) * 13.;
    let outer = [
        frame[0] - margin,
        frame[1] - margin,
        frame[2] + margin,
        frame[3] + margin,
    ];
    let candidate_dirs = |primary: (f64, f64)| -> [(f64, f64); 9] {
        let s = std::f64::consts::FRAC_1_SQRT_2;
        [
            primary,
            (1., 0.),
            (-1., 0.),
            (0., 1.),
            (0., -1.),
            (s, s),
            (-s, s),
            (s, -s),
            (-s, -s),
        ]
    };
    let escape = |origin: Coord2, preferred: (f64, f64)| -> Option<Coord2> {
        for dir in candidate_dirs(preferred) {
            let probe = Coord2(origin.0 + dir.0 * 0.02, origin.1 + dir.1 * 0.02);
            if point_inside_closed(closed_operands, probe) {
                continue;
            }
            let target = ray_box_exit(probe, dir, outer);
            if !segment_hits_closed(
                compiled_closed,
                Point::new(probe.0, probe.1),
                Point::new(target.0, target.1),
            ) {
                return Some(target);
            }
        }
        None
    };
    let f1 = escape(q1, t1)?;
    let f0 = escape(q0, (-t0.0, -t0.1))?;
    let mut segments = Vec::with_capacity(curve.1.len() + 8);
    if (q0.0 - p0.0).hypot(q0.1 - p0.1) > 1e-9 {
        segments.push(line_seg(q0, p0));
    }
    segments.extend_from_slice(&curve.1);
    let mut cursor = p1;
    if (q1.0 - cursor.0).hypot(q1.1 - cursor.1) > 1e-9 {
        segments.push(line_seg(cursor, q1));
        cursor = q1;
    }
    segments.push(line_seg(cursor, f1));
    cursor = f1;
    for corner in perimeter_walk_cw(f1, f0, outer) {
        if (corner.0 - cursor.0).hypot(corner.1 - cursor.1) > 1e-9 {
            segments.push(line_seg(cursor, corner));
            cursor = corner;
        }
    }
    if (q0.0 - cursor.0).hypot(q0.1 - cursor.1) > 1e-9 {
        segments.push(line_seg(cursor, q0));
    }
    Some((q0, segments))
}

fn inspect_paint_image_size(paint: &Paint) -> Option<[u32; 2]> {
    if paint.kind != "image" || paint.transform.is_some() || paint.fit == "stretch" {
        return None;
    }
    let uri = paint.image.as_deref()?;
    let (_, b64) = uri.split_once(',')?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    let reader = image::ImageReader::new(std::io::Cursor::new(&bytes))
        .with_guessed_format()
        .ok()?;
    let mut decoder = reader.into_decoder().ok()?;
    let (w, h) = decoder.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let swapped = decoder
        .orientation()
        .ok()
        .is_some_and(|o| matches!(o.to_exif(), 5..=8));
    Some(if swapped { [h, w] } else { [w, h] })
}

fn push_unique_warning(warnings: &mut Vec<String>, message: &str) {
    if !warnings.iter().any(|existing| existing == message) {
        warnings.push(message.to_string());
    }
}

pub fn partition_detailed(
    nodes: &[Node],
) -> Result<(Vec<Region>, Vec<String>, BTreeMap<String, [u32; 2]>), String> {
    if nodes.is_empty() || nodes.len() > MAX_SOURCE_SHAPES {
        return Err("Shape Builder requires 1–64 shapes".into());
    }
    let mut warnings = Vec::new();
    let mut image_sizes = BTreeMap::new();
    let mut extracted = Vec::with_capacity(nodes.len());
    let mut world_box = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    let mut total_edges = 0usize;

    for (node_idx, n) in nodes.iter().enumerate() {
        if !n.width.is_finite() || !n.height.is_finite() || n.width < 0. || n.height < 0. {
            return Err("Shape Builder requires positive finite dimensions".into());
        }
        let allow_zero_axis = matches!(n.kind.as_str(), "line" | "vector");
        if (!allow_zero_axis && (n.width <= 0. || n.height <= 0.))
            || (allow_zero_axis && n.width <= 0. && n.height <= 0. && n.network.is_none() && n.vector_geometry.is_none())
        {
            return Err("Shape Builder requires positive finite dimensions".into());
        }
        if n.locked || n.mask || n.mask_type.is_some() || !n.children.is_empty() || !n.visible {
            return Err("Shape Builder requires visible, unlocked, unmasked leaf shapes".into());
        }
        if !matches!(
            n.kind.as_str(),
            "rectangle" | "ellipse" | "polygon" | "star" | "vector" | "line"
        ) || n.boolean_operation.is_some()
        {
            return Err("Shape Builder requires shapes, lines, or vectors".into());
        }
        if n.repeat.is_some() {
            return Err("Bake repeat transforms before Shape Builder".into());
        }
        if n.vector_brush.is_some() {
            return Err("Bake vector brushes before Shape Builder".into());
        }
        if n.transform.0.iter().any(|v| !v.is_finite())
            || (n.transform.0[0] * n.transform.0[3] - n.transform.0[1] * n.transform.0[2]).abs()
                < 1e-12
        {
            return Err("Shape Builder requires finite, invertible transforms".into());
        }
        n.validate_strokes()?;
        if n.path_offset != 0. {
            push_unique_warning(&mut warnings, "路径偏移已烘焙为闭合区域轮廓");
        }
        if n.effects.iter().any(|e| e.visible) {
            push_unique_warning(
                &mut warnings,
                "模糊或阴影等图层效果无法在分割区域间无损保留，应用后将省略效果",
            );
        }
        for (fill_idx, paint) in n.fills.iter().enumerate() {
            if paint.visible
                && paint.kind == "image"
                && paint.tile.as_ref().is_some_and(|t| t.mode != "none")
            {
                push_unique_warning(&mut warnings, "图案平铺填充将按生成区域的局部边界重新对齐");
            }
            if let Some(dim) = inspect_paint_image_size(paint) {
                image_sizes.insert(format!("f:{node_idx}:{fill_idx}"), dim);
            }
        }
        for (stroke_idx, st) in n.strokes.iter().enumerate() {
            if let Some(dim) = inspect_paint_image_size(&st.paint) {
                image_sizes.insert(format!("s:{node_idx}:{stroke_idx}"), dim);
            }
        }

        let (fill_path, stroke_path) = n.paths()?;
        let (closed_fill, _) = open_and_closed_curves(&fill_path, n.transform)?;
        let (_, open_stroke) = open_and_closed_curves(&stroke_path, n.transform)?;
        let closed_fill = if n.kind == "line" { Vec::new() } else { closed_fill };
        total_edges += check_curves_bounds(&closed_fill, &mut world_box)?;
        total_edges += check_curves_bounds(&open_stroke, &mut world_box)?;
        extracted.push((fill_path, stroke_path, closed_fill, open_stroke));
    }

    let any_closed_shape = nodes
        .iter()
        .zip(extracted.iter())
        .any(|(n, (_, _, closed_fill, _))| !closed_fill.is_empty() && n.kind != "line");

    let mut closed_operands: Vec<ClosedOperand> = Vec::new();
    let mut open_dividers: Vec<SimpleBezierPath> = Vec::new();
    let mut next_order = 0usize;

    for (node_idx, (n, (fill_path, stroke_path, closed_fill, open_stroke))) in
        nodes.iter().zip(extracted.into_iter()).enumerate()
    {
        let visible_fill = n.fills.iter().any(|p| p.visible && p.opacity > 0.);
        let visible_strokes: Vec<(usize, &crate::scene::Stroke)> = n
            .strokes
            .iter()
            .enumerate()
            .filter(|(_, s)| s.visible && s.width > 0. && s.paint.visible && s.paint.opacity > 0.)
            .collect();

        if !closed_fill.is_empty() {
            // Unstyled synthetic shapes in unit tests have empty `fills` and `strokes`.
            if visible_fill || (n.fills.is_empty() && visible_strokes.is_empty()) {
                closed_operands.push(ClosedOperand {
                    curves: closed_fill,
                    evenodd: n.fill_even_odd(),
                    style: StyleSource {
                        node: node_idx,
                        stroke: None,
                        order: next_order,
                    },
                });
                next_order += 1;
            }
            for (stroke_idx, s) in &visible_strokes {
                let expanded = expand_node_stroke(n, &fill_path, &stroke_path, s)?;
                total_edges += check_curves_bounds(&expanded, &mut world_box)?;
                if !expanded.is_empty() {
                    push_unique_warning(&mut warnings, "可见描边已展开为闭合区域轮廓");
                    closed_operands.push(ClosedOperand {
                        curves: expanded,
                        evenodd: false,
                        style: StyleSource {
                            node: node_idx,
                            stroke: Some(*stroke_idx),
                            order: next_order,
                        },
                    });
                    next_order += 1;
                }
            }
            if !open_stroke.is_empty() {
                open_dividers.extend(open_stroke);
            }
        } else if !open_stroke.is_empty() {
            if any_closed_shape {
                if !visible_strokes.is_empty() {
                    push_unique_warning(
                        &mut warnings,
                        "开放路径已作为无宽度分割线切分闭合区域，其描边宽度不会保留在结果中",
                    );
                }
                open_dividers.extend(open_stroke);
            } else if !visible_strokes.is_empty() {
                for (stroke_idx, s) in &visible_strokes {
                    let expanded = expand_node_stroke(n, &fill_path, &stroke_path, s)?;
                    total_edges += check_curves_bounds(&expanded, &mut world_box)?;
                    if !expanded.is_empty() {
                        push_unique_warning(&mut warnings, "可见描边已展开为闭合区域轮廓");
                        closed_operands.push(ClosedOperand {
                            curves: expanded,
                            evenodd: false,
                            style: StyleSource {
                                node: node_idx,
                                stroke: Some(*stroke_idx),
                                order: next_order,
                            },
                        });
                        next_order += 1;
                    }
                }
            } else {
                return Err("Shape Builder input has no closed filled region".into());
            }
        } else {
            return Err("Shape Builder input has no closed filled region".into());
        }
    }

    if closed_operands.is_empty() {
        return Err("Shape Builder input has no closed filled region".into());
    }
    if total_edges > MAX_SOURCE_SEGMENTS {
        return Err(format!(
            "Shape Builder exceeds {MAX_SOURCE_SEGMENTS} source segments"
        ));
    }

    let mut divider_loops = Vec::new();
    if !open_dividers.is_empty() {
        let compiled_closed = closed_operands
            .iter()
            .enumerate()
            .map(|(idx, op)| {
                let net = curve_boolean::network(op.curves.clone());
                compile_region(&Region {
                    id: idx.to_string(),
                    sources: vec![op.style.node],
                    style_source: Some(op.style),
                    bounds: network_hull_bounds(&net),
                    network: net,
                })
            })
            .collect::<Result<Vec<_>, _>>()?;
        for (idx, divider) in open_dividers.iter().enumerate() {
            if let Some(loop_path) =
                close_open_divider(divider, &closed_operands, &compiled_closed, world_box, idx)
            {
                divider_loops.push(loop_path);
            } else {
                push_unique_warning(&mut warnings, "未贯穿闭合形状的悬空开放路径未产生区域切分");
            }
        }
    }

    let painted_count = closed_operands.len();
    let mut graph = GraphPath::new();
    for (i, op) in closed_operands.iter().enumerate() {
        let signed = !op.evenodd && op.curves.len() > 1;
        let mut operand = GraphPath::from_merged_paths(op.curves.iter().map(|p| {
            let label = if signed && matches!(PathDirection::from(p), PathDirection::Anticlockwise)
            {
                i + painted_count + divider_loops.len()
            } else {
                i
            };
            (p, PathLabel(label as u32))
        }));
        operand.self_collide(0.001);
        graph = if i == 0 {
            graph.merge(operand)
        } else {
            graph.collide(operand, 0.001)
        };
    }
    for (k, loop_path) in divider_loops.iter().enumerate() {
        let label = painted_count + k;
        let mut cutter = GraphPath::from_merged_paths(std::iter::once((loop_path, PathLabel(label as u32))));
        cutter.self_collide(0.001);
        graph = graph.collide(cutter, 0.001);
    }
    graph.round(0.001);

    let signed_offset = painted_count + divider_loops.len();
    let membership = |counts: &[i32]| -> (Vec<u32>, Vec<u32>) {
        let mut painted = Vec::new();
        for (i, op) in closed_operands.iter().enumerate() {
            let w = i64::from(counts.get(i).copied().unwrap_or(0))
                - i64::from(counts.get(i + signed_offset).copied().unwrap_or(0));
            let active = if op.evenodd { w.abs() % 2 != 0 } else { w != 0 };
            if active {
                painted.push(i as u32);
            }
        }
        if painted.is_empty() {
            return (painted, Vec::new());
        }
        let mut cuts = Vec::new();
        for k in 0..divider_loops.len() {
            let w = counts.get(painted_count + k).copied().unwrap_or(0);
            if w.abs() % 2 != 0 {
                cuts.push(k as u32);
            }
        }
        (painted, cuts)
    };

    let masks: RefCell<BTreeSet<(Vec<u32>, Vec<u32>)>> = RefCell::new(BTreeSet::new());
    graph.set_edge_kinds_by_ray_casting(|counts| {
        let key = membership(counts);
        let inside = !key.0.is_empty();
        if inside {
            masks.borrow_mut().insert(key);
        }
        inside
    });

    let mut ordered_masks: Vec<(Vec<u32>, Vec<u32>)> = masks.into_inner().into_iter().collect();
    if ordered_masks.len() > MAX_REGIONS {
        return Err(format!("Shape Builder exceeds {MAX_REGIONS} regions"));
    }

    let mask_label = |painted: &[u32]| -> (Option<u128>, String) {
        if painted.iter().all(|&i| i < 128) {
            let bits = painted.iter().fold(0_u128, |acc, &i| acc | (1_u128 << i));
            (Some(bits), bits.to_string())
        } else {
            (
                None,
                format!(
                    "m{}",
                    painted
                        .iter()
                        .map(u32::to_string)
                        .collect::<Vec<_>>()
                        .join("_")
                ),
            )
        }
    };
    ordered_masks.sort_by(|a, b| {
        let (ab, al) = mask_label(&a.0);
        let (bb, bl) = mask_label(&b.0);
        match (ab, bb) {
            (Some(x), Some(y)) => x.cmp(&y).then_with(|| a.1.cmp(&b.1)),
            _ => al.cmp(&bl).then_with(|| a.1.cmp(&b.1)),
        }
    });

    let mut component_counters: BTreeMap<String, usize> = BTreeMap::new();
    let mut regions = Vec::new();
    let mut output_edges = 0usize;

    for key in ordered_masks {
        let mut region_graph = graph.clone();
        region_graph.reset_edge_kinds();
        region_graph.set_edge_kinds_by_ray_casting(|counts| membership(counts) == key);
        region_graph.heal_exterior_gaps();
        let paths: Vec<SimpleBezierPath> = region_graph.exterior_paths();
        let (_, base_label) = mask_label(&key.0);
        let mut node_sources: Vec<usize> = key
            .0
            .iter()
            .map(|&op_idx| closed_operands[op_idx as usize].style.node)
            .collect();
        node_sources.sort_unstable();
        node_sources.dedup();
        let top_style = key
            .0
            .iter()
            .map(|&op_idx| closed_operands[op_idx as usize].style)
            .max_by_key(|s| s.order);

        for paths in components(paths) {
            output_edges += paths.iter().map(|p| p.1.len()).sum::<usize>();
            if regions.len() >= MAX_REGIONS || output_edges > MAX_OUTPUT_SEGMENTS {
                return Err("Shape Builder region output budget exceeded".into());
            }
            let component = {
                let entry = component_counters.entry(base_label.clone()).or_insert(0);
                let current = *entry;
                *entry += 1;
                current
            };
            let network = curve_boolean::network(paths);
            let bounds = network_hull_bounds(&network);
            regions.push(Region {
                id: format!("{base_label}:{component}"),
                sources: node_sources.clone(),
                style_source: top_style,
                bounds,
                network,
            });
        }
    }
    if regions.is_empty() {
        return Err("Shape Builder found no nondegenerate regions".into());
    }
    Ok((regions, warnings, image_sizes))
}

pub fn partition(nodes: &[Node]) -> Result<Vec<Region>, String> {
    Ok(partition_detailed(nodes)?.0)
}

fn union_networks(networks: &[&Network]) -> Result<Network, String> {
    let mut current: Vec<(Path, Transform, bool)> = networks
        .iter()
        .map(|net| Ok((net.paths()?.0, Transform::default(), true)))
        .collect::<Result<Vec<_>, String>>()?;
    while current.len() > 64 {
        let mut next = Vec::with_capacity(current.len().div_ceil(64));
        for chunk in current.chunks(64) {
            if chunk.len() == 1 {
                next.push(chunk[0].clone());
            } else {
                let merged = curve_boolean::combine(chunk, boolean::Operation::Union)?;
                next.push((merged.paths()?.0, Transform::default(), true));
            }
        }
        current = next;
    }
    if current.len() == 1 {
        return Ok(curve_boolean::combine(&current, boolean::Operation::Union)?);
    }
    curve_boolean::combine(&current, boolean::Operation::Union)
}

pub fn execute(request: Request) -> Result<Response, String> {
    if request.mode == Mode::Pick {
        let a = request.a.ok_or("Missing Shape Builder pick start point")?;
        let b = request.b.unwrap_or(a);
        let hit_region_ids = if let Some(id) = request.cache_id {
            let cached = PICK_CACHE.with(|slot| {
                slot.borrow()
                    .iter()
                    .find(|(cid, _)| *cid == id)
                    .map(|(_, regions)| regions.clone())
            });
            if let Some(compiled) = cached {
                pick_compiled_regions(&compiled, a, b)?
            } else if !request.regions.is_empty() {
                pick_regions(&request.regions, a, b)?
            } else {
                return Err("Shape Builder pick cache expired; refresh preview".into());
            }
        } else {
            pick_regions(&request.regions, a, b)?
        };
        return Ok(Response {
            regions: Vec::new(),
            networks: Vec::new(),
            warnings: Vec::new(),
            image_sizes: BTreeMap::new(),
            cache_id: request.cache_id,
            hit_region_ids,
        });
    }

    let (regions, warnings, image_sizes) = partition_detailed(&request.nodes)?;
    if request.mode == Mode::Partition {
        let cache_id = cache_regions(&regions)?;
        return Ok(Response {
            regions,
            networks: Vec::new(),
            warnings,
            image_sizes,
            cache_id: Some(cache_id),
            hit_region_ids: Vec::new(),
        });
    }
    let selected: BTreeSet<_> = request.region_ids.iter().collect();
    if selected.is_empty()
        || selected
            .iter()
            .any(|id| !regions.iter().any(|r| &r.id == *id))
    {
        return Err("Select valid Shape Builder region IDs from the current geometry".into());
    }
    let mut networks = regions
        .iter()
        .filter(|r| !selected.contains(&r.id))
        .map(|r| r.network.clone())
        .collect::<Vec<_>>();
    if request.mode == Mode::Merge {
        let chosen: Vec<&Network> = regions
            .iter()
            .filter(|r| selected.contains(&r.id))
            .map(|r| &r.network)
            .collect();
        networks.push(union_networks(&chosen)?);
    }
    Ok(Response {
        regions,
        networks,
        warnings,
        image_sizes,
        cache_id: None,
        hit_region_ids: Vec::new(),
    })
}

pub fn json(json: &str) -> Result<String, String> {
    let request =
        serde_json::from_str(json).map_err(|e| format!("Invalid Shape Builder request: {e}"))?;
    serde_json::to_string(&execute(request)?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(id: &str, x: f64, y: f64, w: f64, h: f64) -> Node {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "kind": "rectangle",
            "width": w,
            "height": h,
            "transform": [1, 0, 0, 1, x, y]
        }))
        .unwrap()
    }

    #[test]
    fn overlap_regions_merge_erase() {
        let nodes = vec![rect("a", 0., 0., 100., 100.), rect("b", 50., 0., 100., 100.)];
        let regions = partition(&nodes).unwrap();
        assert_eq!(regions.len(), 3);
        assert_eq!(
            regions.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            vec!["1:0", "2:0", "3:0"]
        );
        let merged = execute(Request {
            nodes: nodes.clone(),
            region_ids: vec!["1:0".into(), "3:0".into()],
            mode: Mode::Merge,
            cache_id: None,
            regions: vec![],
            a: None,
            b: None,
        })
        .unwrap();
        assert_eq!(merged.networks.len(), 2);
        let erased = execute(Request {
            nodes,
            region_ids: vec!["3:0".into()],
            mode: Mode::Erase,
            cache_id: None,
            regions: vec![],
            a: None,
            b: None,
        })
        .unwrap();
        assert_eq!(erased.networks.len(), 2);
    }

    #[test]
    fn disconnected_cells_are_individual_regions() {
        let nodes = vec![rect("a", 0., 0., 100., 100.), rect("b", 40., -10., 20., 120.)];
        let r = partition(&nodes).unwrap();
        assert_eq!(r.iter().filter(|r| r.sources == vec![0]).count(), 2);
    }

    #[test]
    fn holes_are_attached_to_region() {
        let r = partition(&[rect("a", 0., 0., 100., 100.), rect("b", 25., 25., 50., 50.)]).unwrap();
        assert_eq!(r.len(), 2);
        let outer = &r.iter().find(|r| r.sources == vec![0]).unwrap().network;
        let curves =
            curve_boolean::curves(&outer.paths().unwrap().0, Transform::default()).unwrap();
        assert_eq!(curves.len(), 2);
        assert_eq!(
            curves
                .iter()
                .filter(|p| path_contains_point(*p, &flo_curves::Coord2(50., 50.)))
                .count()
                % 2,
            0
        );
    }

    #[test]
    fn cubic_controls_and_transforms_are_preserved() {
        let mut a = rect("ellipse", 0., 0., 100., 100.);
        a.kind = "ellipse".into();
        a.transform = Transform([1., 0.2, 0.3, 1., 10., 20.]);
        let regions = partition(&[a, rect("b", 50., 0., 100., 150.)]).unwrap();
        assert!(regions
            .iter()
            .any(|r| r.network.edges.iter().any(|e| e.c1.is_some() && e.c2.is_some())));
        assert!(regions
            .iter()
            .all(|r| r.network.vertices.iter().all(|p| p.x.is_finite() && p.y.is_finite())));
    }

    #[test]
    fn reject_unsafe_and_degenerate_inputs() {
        let mut a = rect("a", 0., 0., 100., 100.);
        a.locked = true;
        assert!(partition(&[a.clone()]).is_err());
        a.locked = false;
        a.mask = true;
        assert!(partition(&[a.clone()]).is_err());
        a.mask = false;
        a.transform = Transform([0.; 6]);
        assert!(partition(&[a]).is_err());
        assert!(partition(&[rect("zero", 0., 0., 0., 0.)]).is_err());
    }

    #[test]
    fn admits_visible_strokes_with_distinct_style_sources() {
        let stroked: Node = serde_json::from_value(serde_json::json!({
            "id": "ring",
            "kind": "ellipse",
            "width": 100.0,
            "height": 100.0,
            "transform": [1, 0, 0, 1, 0, 0],
            "fills": [{ "id": "f0", "kind": "solid", "color": "#3b82f6", "opacity": 1.0, "visible": true, "angle": 0.0, "stops": [], "fit": "cover", "blend": "normal" }],
            "strokes": [{
                "id": "s0",
                "visible": true,
                "width": 12.0,
                "align": "outside",
                "cap": "round",
                "join": "round",
                "dash": "",
                "paint": { "id": "p0", "kind": "solid", "color": "#111827", "opacity": 1.0, "visible": true, "angle": 0.0, "stops": [], "fit": "cover", "blend": "normal" }
            }]
        }))
        .unwrap();
        let (regions, warnings, _) = partition_detailed(&[stroked]).unwrap();
        assert_eq!(regions.len(), 2);
        assert!(warnings.iter().any(|w| w.contains("可见描边")));
        assert!(
            regions.iter().any(|r| r.style_source.is_some_and(|s| s.stroke.is_none())),
            "regions={:?}",
            regions.iter().map(|r| (&r.id, &r.sources, r.style_source, r.bounds)).collect::<Vec<_>>()
        );
        assert!(regions.iter().any(|r| r.style_source.is_some_and(|s| s.stroke == Some(0))));
    }

    #[test]
    fn open_divider_lines_split_closed_shapes_into_quadrants() {
        let circle: Node = serde_json::from_value(serde_json::json!({
            "id": "circle",
            "kind": "ellipse",
            "width": 100.0,
            "height": 100.0,
            "transform": [1, 0, 0, 1, 0, 0]
        }))
        .unwrap();
        let hline: Node = serde_json::from_value(serde_json::json!({
            "id": "hline",
            "kind": "line",
            "width": 120.0,
            "height": 0.0,
            "transform": [1, 0, 0, 1, -10.0, 50.0]
        }))
        .unwrap();
        let vline: Node = serde_json::from_value(serde_json::json!({
            "id": "vline",
            "kind": "line",
            "width": 0.0,
            "height": 120.0,
            "transform": [1, 0, 0, 1, 50.0, -10.0]
        }))
        .unwrap();
        let regions = partition(&[circle, hline, vline]).unwrap();
        assert_eq!(regions.len(), 4);
        assert!(regions.iter().all(|r| r.sources == vec![0]));
    }

    #[test]
    fn supports_more_than_16_shapes_and_cached_cubic_picking() {
        let nodes: Vec<Node> = (0..24)
            .map(|i| rect(&format!("r{i}"), (i as f64) * 15., (i % 3) as f64 * 10., 40., 40.))
            .collect();
        let res = execute(Request {
            nodes,
            region_ids: vec![],
            mode: Mode::Partition,
            cache_id: None,
            regions: vec![],
            a: None,
            b: None,
        })
        .unwrap();
        assert!(res.regions.len() > 24);
        assert!(res.cache_id.is_some());
        let picked = execute(Request {
            nodes: vec![],
            region_ids: vec![],
            mode: Mode::Pick,
            cache_id: res.cache_id,
            regions: vec![],
            a: Some(Point::new(5., 5.)),
            b: Some(Point::new(300., 25.)),
        })
        .unwrap();
        assert!(!picked.hit_region_ids.is_empty());
    }
}

#[cfg(test)]
mod precision_tests {
    use super::*;
    use flo_curves::bezier::{BezierCurve, Curve};

    fn shape(kind: &str) -> Node {
        serde_json::from_value(serde_json::json!({
            "id": "shape",
            "kind": kind,
            "width": 123.456,
            "height": 78.912,
            "transform": [1.2, 0.3, -0.2, 0.9, 12.345, 67.891]
        }))
        .unwrap()
    }

    #[test]
    fn single_cubic_boundary_deviation_at_3200_percent_is_subpixel() {
        let n = shape("ellipse");
        let original = curve_boolean::curves(&n.paths().unwrap().0, n.transform).unwrap();
        let result = partition(&[n]).unwrap();
        let output =
            curve_boolean::curves(&result[0].network.paths().unwrap().0, Transform::default())
                .unwrap();
        let mut maximum: f64 = 0.;
        for p in &output {
            for c in path_to_curves::<_, Curve<_>>(p) {
                for i in 0..=32 {
                    let q = c.point_at_pos(i as f64 / 32.);
                    let distance = original
                        .iter()
                        .map(|o| path_closest_point(o, &q).2)
                        .fold(f64::INFINITY, f64::min);
                    maximum = maximum.max(distance);
                }
            }
        }
        assert!(
            maximum * 32. < 0.1,
            "3200% boundary error {} px",
            maximum * 32.
        );
    }

    #[test]
    fn repeated_partition_has_stable_component_ids_and_geometry() {
        let mut b = shape("rectangle");
        b.id = "second".into();
        b.transform.0[4] += 30.;
        let nodes = vec![shape("ellipse"), b];
        assert_eq!(
            serde_json::to_string(&partition(&nodes).unwrap()).unwrap(),
            serde_json::to_string(&partition(&nodes).unwrap()).unwrap()
        );
    }
}
