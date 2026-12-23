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
    y_stops: Vec<f64>,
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
    // Bounded 4-slot LRU for active canvas + dialog preview picking. Pure
    // immutable cubic polynomials only; no document ownership or mutable refs.
    static PICK_CACHE: RefCell<Vec<(u64, Vec<CachedRegion>)>> = const { RefCell::new(Vec::new()) };
}

fn cache_and_compile_regions(regions: &[Region]) -> Result<(u64, Vec<CachedRegion>), String> {
    let mut prepared = Vec::with_capacity(regions.len());
    for region in regions {
        prepared.push(compile_region(region)?);
    }
    let id = NEXT_CACHE_ID.fetch_add(1, Ordering::Relaxed);
    PICK_CACHE.with(|slot| {
        let mut entries = slot.borrow_mut();
        if entries.len() >= 4 {
            entries.remove(0);
        }
        entries.push((id, prepared.clone()));
    });
    Ok((id, prepared))
}

fn cache_regions(regions: &[Region]) -> Result<u64, String> {
    Ok(cache_and_compile_regions(regions)?.0)
}

fn poly_coeffs(a: f64, b: f64, c: f64, d: f64) -> [f64; 4] {
    [
        -a + 3. * b - 3. * c + d,
        3. * a - 6. * b + 3. * c,
        -3. * a + 3. * b,
        a,
    ]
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
        return if r > 0. && r < 1. {
            vec![r]
        } else {
            Vec::new()
        };
    }
    let d = b * b - 4. * a * c;
    if d < 0. {
        return Vec::new();
    }
    let sign = if b == 0. { 1. } else { b.signum() };
    let q = -0.5 * (b + sign * d.sqrt());
    let mut roots = if q == 0. {
        vec![-b / (2. * a)]
    } else {
        vec![q / a, c / q]
    };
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
        let (b, c) =
            crate::vector_geometry::edge_cubic_controls(a, d, edge.c1, edge.c2).unwrap_or((a, d));
        let min_x = a.x.min(b.x).min(c.x).min(d.x);
        let min_y = a.y.min(b.y).min(c.y).min(d.y);
        let max_x = a.x.max(b.x).max(c.x).max(d.x);
        let max_y = a.y.max(b.y).max(c.y).max(d.y);
        let y = poly_coeffs(a.y, b.y, c.y, d.y);
        let mut y_stops = vec![0.];
        y_stops.extend(poly_turns(&y));
        y_stops.push(1.);
        curves.push(CubicPoly {
            x: poly_coeffs(a.x, b.x, c.x, d.x),
            y,
            y_stops,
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
        for pair in c.y_stops.windows(2) {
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

fn pick_compiled_regions(
    regions: &[CachedRegion],
    a: Point,
    b: Point,
) -> Result<Vec<String>, String> {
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
                combined.extend(curve_boolean::curves(
                    &clipped.paths()?.0,
                    Transform::default(),
                )?);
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

fn reverse_bezier_path(curve: &SimpleBezierPath) -> SimpleBezierPath {
    if curve.1.is_empty() {
        return curve.clone();
    }
    let mut prev = curve.0;
    let mut segments = Vec::with_capacity(curve.1.len());
    for &(c1, c2, end) in &curve.1 {
        segments.push((prev, c1, c2, end));
        prev = end;
    }
    let start = prev;
    let reversed = segments
        .into_iter()
        .rev()
        .map(|(p0, c1, c2, _end)| (c2, c1, p0))
        .collect();
    (start, reversed)
}

fn straight_escape_ray(
    origin: Coord2,
    preferred: (f64, f64),
    closed_operands: &[ClosedOperand],
    compiled_closed: &[CachedRegion],
    outer: [f64; 4],
) -> Option<Coord2> {
    let mut dirs = Vec::with_capacity(37);
    dirs.push(preferred);
    for step in 0..36 {
        let angle = (step as f64) * (std::f64::consts::TAU / 36.0);
        dirs.push((angle.cos(), angle.sin()));
    }
    for dir in dirs {
        let len = dir.0.hypot(dir.1);
        if len <= 1e-12 {
            continue;
        }
        let dir = (dir.0 / len, dir.1 / len);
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
}

/// Bounded free-space grid over the padded scene box used only when straight
/// escape rays fail (concave bays or enclosed holes such as a donut interior).
struct FreeSpaceGrid {
    nx: usize,
    ny: usize,
    x0: f64,
    y0: f64,
    dx: f64,
    dy: f64,
    free: Vec<bool>,
    component: Vec<i32>,
}

impl FreeSpaceGrid {
    fn build(
        world_box: [f64; 4],
        closed_operands: &[ClosedOperand],
        compiled_closed: &[CachedRegion],
    ) -> Self {
        let w = (world_box[2] - world_box[0]).max(10.0);
        let h = (world_box[3] - world_box[1]).max(10.0);
        let pad = w.max(h) * 0.15 + 8.0;
        let x0 = world_box[0] - pad;
        let y0 = world_box[1] - pad;
        let x1 = world_box[2] + pad;
        let y1 = world_box[3] + pad;
        let nx = 40usize;
        let ny = 40usize;
        let dx = (x1 - x0) / (nx - 1) as f64;
        let dy = (y1 - y0) / (ny - 1) as f64;
        let mut free = vec![false; nx * ny];
        for iy in 0..ny {
            for ix in 0..nx {
                let pt = Coord2(x0 + ix as f64 * dx, y0 + iy as f64 * dy);
                free[iy * nx + ix] = !point_inside_closed(closed_operands, pt);
            }
        }
        let mut component = vec![-1i32; nx * ny];
        let mut queue = std::collections::VecDeque::new();
        // Component 0 is always the exterior (all border cells).
        for ix in 0..nx {
            for iy in [0, ny - 1] {
                let idx = iy * nx + ix;
                if free[idx] && component[idx] == -1 {
                    component[idx] = 0;
                    queue.push_back(idx);
                }
            }
        }
        for iy in 1..ny - 1 {
            for ix in [0, nx - 1] {
                let idx = iy * nx + ix;
                if free[idx] && component[idx] == -1 {
                    component[idx] = 0;
                    queue.push_back(idx);
                }
            }
        }
        let flood = |start_queue: &mut std::collections::VecDeque<usize>,
                     comp_id: i32,
                     component: &mut [i32]| {
            while let Some(cur) = start_queue.pop_front() {
                let cx = cur % nx;
                let cy = cur / nx;
                let a = Point::new(x0 + cx as f64 * dx, y0 + cy as f64 * dy);
                for (ox, oy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                    let nx_i = cx as isize + ox;
                    let ny_i = cy as isize + oy;
                    if nx_i < 0 || ny_i < 0 || nx_i >= nx as isize || ny_i >= ny as isize {
                        continue;
                    }
                    let nidx = ny_i as usize * nx + nx_i as usize;
                    if !free[nidx] || component[nidx] != -1 {
                        continue;
                    }
                    let b = Point::new(x0 + nx_i as f64 * dx, y0 + ny_i as f64 * dy);
                    if !segment_hits_closed(compiled_closed, a, b) {
                        component[nidx] = comp_id;
                        start_queue.push_back(nidx);
                    }
                }
            }
        };
        flood(&mut queue, 0, &mut component);
        let mut next_comp = 1i32;
        for idx in 0..(nx * ny) {
            if free[idx] && component[idx] == -1 {
                component[idx] = next_comp;
                queue.push_back(idx);
                flood(&mut queue, next_comp, &mut component);
                next_comp += 1;
            }
        }
        Self {
            nx,
            ny,
            x0,
            y0,
            dx,
            dy,
            free,
            component,
        }
    }

    fn cell_coord(&self, idx: usize) -> Coord2 {
        let ix = idx % self.nx;
        let iy = idx / self.nx;
        Coord2(self.x0 + ix as f64 * self.dx, self.y0 + iy as f64 * self.dy)
    }

    fn nearest_visible_cell(
        &self,
        origin: Coord2,
        compiled_closed: &[CachedRegion],
    ) -> Option<usize> {
        let gx = ((origin.0 - self.x0) / self.dx)
            .round()
            .clamp(0.0, (self.nx - 1) as f64) as usize;
        let gy = ((origin.1 - self.y0) / self.dy)
            .round()
            .clamp(0.0, (self.ny - 1) as f64) as usize;
        let p0 = Point::new(origin.0, origin.1);
        let mut best: Option<(usize, f64)> = None;
        for radius in 0..=6usize {
            let x_lo = gx.saturating_sub(radius);
            let x_hi = (gx + radius).min(self.nx - 1);
            let y_lo = gy.saturating_sub(radius);
            let y_hi = (gy + radius).min(self.ny - 1);
            for iy in y_lo..=y_hi {
                for ix in x_lo..=x_hi {
                    let idx = iy * self.nx + ix;
                    if !self.free[idx] || self.component[idx] < 0 {
                        continue;
                    }
                    let c = self.cell_coord(idx);
                    let dist = (c.0 - origin.0).hypot(c.1 - origin.1);
                    if best.is_some_and(|(_, bd)| dist >= bd) {
                        continue;
                    }
                    if !segment_hits_closed(compiled_closed, p0, Point::new(c.0, c.1)) {
                        best = Some((idx, dist));
                    }
                }
            }
            if best.is_some() {
                break;
            }
        }
        best.map(|(idx, _)| idx)
    }

    fn shortcut_polyline(mut pts: Vec<Coord2>, compiled_closed: &[CachedRegion]) -> Vec<Coord2> {
        if pts.len() <= 2 {
            return pts;
        }
        let mut out = Vec::with_capacity(pts.len());
        let mut i = 0usize;
        out.push(pts[0]);
        while i + 1 < pts.len() {
            let mut next = i + 1;
            for j in (i + 2..pts.len()).rev() {
                if !segment_hits_closed(
                    compiled_closed,
                    Point::new(pts[i].0, pts[i].1),
                    Point::new(pts[j].0, pts[j].1),
                ) {
                    next = j;
                    break;
                }
            }
            out.push(pts[next]);
            i = next;
        }
        pts.clear();
        out
    }

    fn path_between_cells(
        &self,
        start_cell: usize,
        goal_pred: impl Fn(usize) -> bool,
        compiled_closed: &[CachedRegion],
    ) -> Option<Vec<Coord2>> {
        let n = self.nx * self.ny;
        let comp = self.component[start_cell];
        let mut prev = vec![usize::MAX; n];
        let mut visited = vec![false; n];
        let mut queue = std::collections::VecDeque::new();
        visited[start_cell] = true;
        queue.push_back(start_cell);
        let mut goal = None;
        while let Some(cur) = queue.pop_front() {
            if goal_pred(cur) {
                goal = Some(cur);
                break;
            }
            let cx = cur % self.nx;
            let cy = cur / self.nx;
            let a = self.cell_coord(cur);
            for (ox, oy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                let nx_i = cx as isize + ox;
                let ny_i = cy as isize + oy;
                if nx_i < 0 || ny_i < 0 || nx_i >= self.nx as isize || ny_i >= self.ny as isize {
                    continue;
                }
                let nidx = ny_i as usize * self.nx + nx_i as usize;
                if visited[nidx] || self.component[nidx] != comp {
                    continue;
                }
                let b = self.cell_coord(nidx);
                if !segment_hits_closed(compiled_closed, Point::new(a.0, a.1), Point::new(b.0, b.1))
                {
                    visited[nidx] = true;
                    prev[nidx] = cur;
                    queue.push_back(nidx);
                }
            }
        }
        let mut cur = goal?;
        let mut path = vec![self.cell_coord(cur)];
        while cur != start_cell {
            cur = prev[cur];
            if cur == usize::MAX {
                return None;
            }
            path.push(self.cell_coord(cur));
        }
        path.reverse();
        Some(path)
    }

    fn free_path(
        &self,
        from: Coord2,
        to: Coord2,
        compiled_closed: &[CachedRegion],
    ) -> Option<Vec<Coord2>> {
        if !segment_hits_closed(
            compiled_closed,
            Point::new(from.0, from.1),
            Point::new(to.0, to.1),
        ) {
            return Some(vec![from, to]);
        }
        let c0 = self.nearest_visible_cell(from, compiled_closed)?;
        let c1 = self.nearest_visible_cell(to, compiled_closed)?;
        if self.component[c0] != self.component[c1] {
            return None;
        }
        let mut pts = vec![from];
        pts.extend(self.path_between_cells(c0, |idx| idx == c1, compiled_closed)?);
        pts.push(to);
        Some(Self::shortcut_polyline(pts, compiled_closed))
    }

    fn escape_to_outer(
        &self,
        origin: Coord2,
        closed_operands: &[ClosedOperand],
        compiled_closed: &[CachedRegion],
        outer: [f64; 4],
    ) -> Option<Vec<Coord2>> {
        let start = self.nearest_visible_cell(origin, compiled_closed)?;
        if self.component[start] != 0 {
            return None;
        }
        let is_border = |idx: usize| {
            let ix = idx % self.nx;
            let iy = idx / self.nx;
            ix == 0 || iy == 0 || ix + 1 == self.nx || iy + 1 == self.ny
        };
        let mut pts = vec![origin];
        pts.extend(self.path_between_cells(start, is_border, compiled_closed)?);
        let border_pt = *pts.last()?;
        let preferred = if (border_pt.0 - self.x0).abs() <= self.dx * 0.5 {
            (-1.0, 0.0)
        } else if (border_pt.0 - (self.x0 + (self.nx - 1) as f64 * self.dx)).abs() <= self.dx * 0.5
        {
            (1.0, 0.0)
        } else if (border_pt.1 - self.y0).abs() <= self.dy * 0.5 {
            (0.0, -1.0)
        } else {
            (0.0, 1.0)
        };
        let exit = straight_escape_ray(
            border_pt,
            preferred,
            closed_operands,
            compiled_closed,
            outer,
        )?;
        pts.push(exit);
        Some(Self::shortcut_polyline(pts, compiled_closed))
    }
}

enum DividerEnd {
    Exterior(Vec<Coord2>), // polyline starting at endpoint and ending on `outer`
    Hole(i32),             // enclosed hole component ID (> 0)
}

struct ClassifiedDivider {
    curve: SimpleBezierPath,
    q0: Coord2,
    q1: Coord2,
    end0: DividerEnd,
    outer: [f64; 4],
}

fn push_polyline_segments(
    segments: &mut Vec<(Coord2, Coord2, Coord2)>,
    cursor: &mut Coord2,
    pts: &[Coord2],
) {
    for &pt in pts {
        if (pt.0 - cursor.0).hypot(pt.1 - cursor.1) > 1e-9 {
            segments.push(line_seg(*cursor, pt));
            *cursor = pt;
        }
    }
}

fn close_open_dividers(
    open_dividers: &[SimpleBezierPath],
    closed_operands: &[ClosedOperand],
    compiled_closed: &[CachedRegion],
    world_box: [f64; 4],
) -> (Vec<SimpleBezierPath>, bool) {
    let mut loops = Vec::new();
    let mut had_unsplit = false;
    let mut grid: Option<FreeSpaceGrid> = None;
    let mut bridges_to_hole: BTreeMap<i32, Vec<ClassifiedDivider>> = BTreeMap::new();
    let mut hole_to_hole: BTreeMap<(i32, i32), Vec<ClassifiedDivider>> = BTreeMap::new();

    for (idx, curve) in open_dividers.iter().enumerate() {
        if curve.1.is_empty() {
            had_unsplit = true;
            continue;
        }
        let p0 = curve.0;
        let p1 = match curve.1.last() {
            Some(seg) => seg.2,
            None => {
                had_unsplit = true;
                continue;
            }
        };
        let t0 = start_tangent(curve);
        let t1 = end_tangent(curve);
        let q0 = if !point_inside_closed(closed_operands, p0) {
            p0
        } else {
            let ext = Coord2(p0.0 - t0.0 * 0.05, p0.1 - t0.1 * 0.05);
            if !point_inside_closed(closed_operands, ext) {
                ext
            } else {
                had_unsplit = true;
                continue;
            }
        };
        let q1 = if !point_inside_closed(closed_operands, p1) {
            p1
        } else {
            let ext = Coord2(p1.0 + t1.0 * 0.05, p1.1 + t1.1 * 0.05);
            if !point_inside_closed(closed_operands, ext) {
                ext
            } else {
                had_unsplit = true;
                continue;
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

        let mut classify = |origin: Coord2, preferred: (f64, f64)| -> Option<DividerEnd> {
            if let Some(exit) =
                straight_escape_ray(origin, preferred, closed_operands, compiled_closed, outer)
            {
                return Some(DividerEnd::Exterior(vec![origin, exit]));
            }
            let g = grid.get_or_insert_with(|| {
                FreeSpaceGrid::build(world_box, closed_operands, compiled_closed)
            });
            if let Some(path) = g.escape_to_outer(origin, closed_operands, compiled_closed, outer) {
                return Some(DividerEnd::Exterior(path));
            }
            let cell = g.nearest_visible_cell(origin, compiled_closed)?;
            let comp = g.component[cell];
            if comp > 0 {
                Some(DividerEnd::Hole(comp))
            } else {
                None
            }
        };

        let Some(end0) = classify(q0, (-t0.0, -t0.1)) else {
            had_unsplit = true;
            continue;
        };
        let Some(end1) = classify(q1, t1) else {
            had_unsplit = true;
            continue;
        };

        match (end0, end1) {
            (DividerEnd::Exterior(path0), DividerEnd::Exterior(path1)) => {
                let mut segments =
                    Vec::with_capacity(curve.1.len() + path0.len() + path1.len() + 6);
                let mut cursor = q0;
                push_polyline_segments(&mut segments, &mut cursor, &[p0]);
                segments.extend_from_slice(&curve.1);
                cursor = p1;
                push_polyline_segments(&mut segments, &mut cursor, &path1);
                let f1 = *path1.last().unwrap();
                let f0 = *path0.last().unwrap();
                let walk = perimeter_walk_cw(f1, f0, outer);
                push_polyline_segments(&mut segments, &mut cursor, &walk);
                let rev0: Vec<Coord2> = path0.iter().copied().rev().collect();
                push_polyline_segments(&mut segments, &mut cursor, &rev0);
                loops.push((q0, segments));
            }
            (DividerEnd::Hole(h0), DividerEnd::Hole(h1)) if h0 == h1 => {
                let g = grid.get_or_insert_with(|| {
                    FreeSpaceGrid::build(world_box, closed_operands, compiled_closed)
                });
                if let Some(bridge) = g.free_path(q1, q0, compiled_closed) {
                    let mut segments = Vec::with_capacity(curve.1.len() + bridge.len() + 2);
                    let mut cursor = q0;
                    push_polyline_segments(&mut segments, &mut cursor, &[p0]);
                    segments.extend_from_slice(&curve.1);
                    cursor = p1;
                    push_polyline_segments(&mut segments, &mut cursor, &bridge);
                    loops.push((q0, segments));
                } else {
                    had_unsplit = true;
                }
            }
            (DividerEnd::Exterior(path_out), DividerEnd::Hole(h)) => {
                bridges_to_hole
                    .entry(h)
                    .or_default()
                    .push(ClassifiedDivider {
                        curve: curve.clone(),
                        q0,
                        q1,
                        end0: DividerEnd::Exterior(path_out),
                        outer,
                    });
            }
            (DividerEnd::Hole(h), DividerEnd::Exterior(path_out)) => {
                // Orient consistently: start outside (`q0`), end inside hole (`q1`).
                bridges_to_hole
                    .entry(h)
                    .or_default()
                    .push(ClassifiedDivider {
                        curve: reverse_bezier_path(curve),
                        q0: q1,
                        q1: q0,
                        end0: DividerEnd::Exterior(path_out),
                        outer,
                    });
            }
            (DividerEnd::Hole(h0), DividerEnd::Hole(h1)) => {
                let (key, item) = if h0 < h1 {
                    (
                        (h0, h1),
                        ClassifiedDivider {
                            curve: curve.clone(),
                            q0,
                            q1,
                            end0: DividerEnd::Hole(h0),
                            outer,
                        },
                    )
                } else {
                    (
                        (h1, h0),
                        ClassifiedDivider {
                            curve: reverse_bezier_path(curve),
                            q0: q1,
                            q1: q0,
                            end0: DividerEnd::Hole(h1),
                            outer,
                        },
                    )
                };
                hole_to_hole.entry(key).or_default().push(item);
            }
        }
    }

    // Pair radial spokes entering the same enclosed hole (e.g. donut interior)
    // so N >= 2 spokes split the ring cleanly into N slices with zero phantom cuts.
    for (_hole, items) in bridges_to_hole {
        if items.len() < 2 {
            // A single radial spoke into an enclosed ring hole cannot disconnect
            // an annulus into two regions without a second cut.
            had_unsplit = true;
            continue;
        }
        let g = grid.get_or_insert_with(|| {
            FreeSpaceGrid::build(world_box, closed_operands, compiled_closed)
        });
        let base = &items[0];
        let DividerEnd::Exterior(base_out) = &base.end0 else {
            continue;
        };
        let mut combined_outer = base.outer;
        for other in &items[1..] {
            combined_outer[0] = combined_outer[0].min(other.outer[0]);
            combined_outer[1] = combined_outer[1].min(other.outer[1]);
            combined_outer[2] = combined_outer[2].max(other.outer[2]);
            combined_outer[3] = combined_outer[3].max(other.outer[3]);
        }
        let extend_to_outer = |path: &[Coord2]| -> Option<Vec<Coord2>> {
            let mut extended = path.to_vec();
            let last = *extended.last()?;
            let prev = if extended.len() >= 2 {
                extended[extended.len() - 2]
            } else {
                Coord2(last.0 - 1.0, last.1)
            };
            let dir = (last.0 - prev.0, last.1 - prev.1);
            let len = dir.0.hypot(dir.1).max(1e-9);
            let exit = ray_box_exit(last, (dir.0 / len, dir.1 / len), combined_outer);
            if (exit.0 - last.0).hypot(exit.1 - last.1) > 1e-9 {
                extended.push(exit);
            }
            Some(extended)
        };
        let Some(base_ext) = extend_to_outer(base_out) else {
            had_unsplit = true;
            continue;
        };
        for other in &items[1..] {
            let DividerEnd::Exterior(other_out) = &other.end0 else {
                continue;
            };
            let Some(other_ext) = extend_to_outer(other_out) else {
                had_unsplit = true;
                continue;
            };
            let Some(hole_bridge) = g.free_path(base.q1, other.q1, compiled_closed) else {
                had_unsplit = true;
                continue;
            };
            let rev_other = reverse_bezier_path(&other.curve);
            let mut segments = Vec::with_capacity(
                base.curve.1.len()
                    + rev_other.1.len()
                    + hole_bridge.len()
                    + base_ext.len()
                    + other_ext.len()
                    + 8,
            );
            let mut cursor = base.q0;
            push_polyline_segments(&mut segments, &mut cursor, &[base.curve.0]);
            segments.extend_from_slice(&base.curve.1);
            cursor = base.curve.1.last().unwrap().2;
            push_polyline_segments(&mut segments, &mut cursor, &hole_bridge);
            push_polyline_segments(&mut segments, &mut cursor, &[rev_other.0]);
            segments.extend_from_slice(&rev_other.1);
            cursor = rev_other.1.last().unwrap().2;
            push_polyline_segments(&mut segments, &mut cursor, &other_ext);
            let f_other = *other_ext.last().unwrap();
            let f_base = *base_ext.last().unwrap();
            let walk = perimeter_walk_cw(f_other, f_base, combined_outer);
            push_polyline_segments(&mut segments, &mut cursor, &walk);
            let rev_base_ext: Vec<Coord2> = base_ext.iter().copied().rev().collect();
            push_polyline_segments(&mut segments, &mut cursor, &rev_base_ext);
            loops.push((base.q0, segments));
        }
    }

    // Pair dividers bridging the same two distinct holes.
    for (_pair, items) in hole_to_hole {
        if items.len() < 2 {
            had_unsplit = true;
            continue;
        }
        let g = grid.get_or_insert_with(|| {
            FreeSpaceGrid::build(world_box, closed_operands, compiled_closed)
        });
        let base = &items[0];
        for other in &items[1..] {
            let (Some(bridge1), Some(bridge0)) = (
                g.free_path(base.q1, other.q1, compiled_closed),
                g.free_path(other.q0, base.q0, compiled_closed),
            ) else {
                had_unsplit = true;
                continue;
            };
            let rev_other = reverse_bezier_path(&other.curve);
            let mut segments = Vec::with_capacity(
                base.curve.1.len() + rev_other.1.len() + bridge1.len() + bridge0.len() + 4,
            );
            let mut cursor = base.q0;
            push_polyline_segments(&mut segments, &mut cursor, &[base.curve.0]);
            segments.extend_from_slice(&base.curve.1);
            cursor = base.curve.1.last().unwrap().2;
            push_polyline_segments(&mut segments, &mut cursor, &bridge1);
            push_polyline_segments(&mut segments, &mut cursor, &[rev_other.0]);
            segments.extend_from_slice(&rev_other.1);
            cursor = rev_other.1.last().unwrap().2;
            push_polyline_segments(&mut segments, &mut cursor, &bridge0);
            loops.push((base.q0, segments));
        }
    }

    (loops, had_unsplit)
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
    if nodes.is_empty() || nodes.len() > crate::capacity::shape_builder_sources_limit() {
        return Err(format!(
            "Shape Builder requires 1–{} shapes",
            crate::capacity::shape_builder_sources_limit()
        ));
    }
    let mut warnings = Vec::new();
    let mut image_sizes = BTreeMap::new();
    let mut extracted = Vec::with_capacity(nodes.len());
    let mut world_box = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut total_edges = 0usize;

    for (node_idx, n) in nodes.iter().enumerate() {
        if !n.width.is_finite() || !n.height.is_finite() || n.width < 0. || n.height < 0. {
            return Err("Shape Builder requires positive finite dimensions".into());
        }
        let allow_zero_axis = matches!(n.kind.as_str(), "line" | "vector");
        if (!allow_zero_axis && (n.width <= 0. || n.height <= 0.))
            || (allow_zero_axis
                && n.width <= 0.
                && n.height <= 0.
                && n.network.is_none()
                && n.vector_geometry.is_none())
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
        let closed_fill = if n.kind == "line" {
            Vec::new()
        } else {
            closed_fill
        };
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
            // Stroked-only closed shapes (no visible fill, e.g. wireframe circle + bisecting line)
            // still enclose a selectable and splittable interior area.
            if visible_fill || !visible_strokes.is_empty() || n.fills.is_empty() {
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
    let source_segment_limit = crate::capacity::shape_builder_segments_limit();
    if total_edges > source_segment_limit {
        return Err(format!(
            "Shape Builder exceeds {source_segment_limit} source segments"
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
        let (closed_loops, had_unsplit) = close_open_dividers(
            &open_dividers,
            &closed_operands,
            &compiled_closed,
            world_box,
        );
        divider_loops.extend(closed_loops);
        if had_unsplit {
            push_unique_warning(&mut warnings, "未贯穿闭合形状的悬空开放路径未产生区域切分");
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
        let mut cutter =
            GraphPath::from_merged_paths(std::iter::once((loop_path, PathLabel(label as u32))));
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
    let region_limit = crate::capacity::shape_builder_regions_limit();
    if ordered_masks.len() > region_limit {
        return Err(format!("Shape Builder exceeds {region_limit} regions"));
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
            if regions.len() >= region_limit || output_edges > crate::capacity::shape_builder_segments_limit() {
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
        let (hit_region_ids, resolved_cache_id) = if let Some(id) = request.cache_id {
            let cached = PICK_CACHE
                .with(|slot| {
                    let slot = slot.borrow();
                    let (_, regions) = slot.iter().find(|(cid, _)| *cid == id)?;
                    Some(pick_compiled_regions(regions, a, b))
                })
                .transpose()?;
            if let Some(hits) = cached {
                (hits, Some(id))
            } else if !request.regions.is_empty() {
                let (new_id, compiled) = cache_and_compile_regions(&request.regions)?;
                (pick_compiled_regions(&compiled, a, b)?, Some(new_id))
            } else {
                return Err("Shape Builder pick cache expired; refresh preview".into());
            }
        } else if !request.regions.is_empty() {
            let (new_id, compiled) = cache_and_compile_regions(&request.regions)?;
            (pick_compiled_regions(&compiled, a, b)?, Some(new_id))
        } else {
            (Vec::new(), None)
        };
        return Ok(Response {
            regions: Vec::new(),
            networks: Vec::new(),
            warnings: Vec::new(),
            image_sizes: BTreeMap::new(),
            cache_id: resolved_cache_id,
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
        let nodes = vec![
            rect("a", 0., 0., 100., 100.),
            rect("b", 50., 0., 100., 100.),
        ];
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
        let nodes = vec![
            rect("a", 0., 0., 100., 100.),
            rect("b", 40., -10., 20., 120.),
        ];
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
        assert!(regions.iter().any(|r| {
            r.network
                .edges
                .iter()
                .any(|e| e.c1.is_some() && e.c2.is_some())
        }));
        assert!(regions.iter().all(|r| {
            r.network
                .vertices
                .iter()
                .all(|p| p.x.is_finite() && p.y.is_finite())
        }));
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
            regions
                .iter()
                .any(|r| r.style_source.is_some_and(|s| s.stroke.is_none())),
            "regions={:?}",
            regions
                .iter()
                .map(|r| (&r.id, &r.sources, r.style_source, r.bounds))
                .collect::<Vec<_>>()
        );
        assert!(
            regions
                .iter()
                .any(|r| r.style_source.is_some_and(|s| s.stroke == Some(0)))
        );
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
            .map(|i| {
                rect(
                    &format!("r{i}"),
                    (i as f64) * 15.,
                    (i % 3) as f64 * 10.,
                    40.,
                    40.,
                )
            })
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

    #[test]
    fn pick_repopulates_cache_when_regions_are_supplied_after_eviction() {
        let nodes = vec![rect("a", 500., 500., 100., 100.)];
        let regions = partition(&nodes).unwrap();
        let picked = execute(Request {
            nodes: vec![],
            region_ids: vec![],
            mode: Mode::Pick,
            cache_id: Some(999_999),
            regions: regions.clone(),
            a: Some(Point::new(525., 550.)),
            b: Some(Point::new(525., 550.)),
        })
        .unwrap();
        assert_eq!(picked.hit_region_ids, vec!["1:0".to_string()]);
        assert!(picked.cache_id.is_some());
        assert_ne!(picked.cache_id, Some(999_999));

        // Subsequent pick using the newly issued cache_id succeeds without resending regions.
        let cached_pick = execute(Request {
            nodes: vec![],
            region_ids: vec![],
            mode: Mode::Pick,
            cache_id: picked.cache_id,
            regions: vec![],
            a: Some(Point::new(525., 550.)),
            b: Some(Point::new(525., 550.)),
        })
        .unwrap();
        assert_eq!(cached_pick.hit_region_ids, vec!["1:0".to_string()]);
    }

    #[test]
    fn stroked_only_closed_circle_keeps_selectable_interior_regions() {
        let stroked_circle: Node = serde_json::from_value(serde_json::json!({
            "id": "circle",
            "kind": "ellipse",
            "width": 100.0,
            "height": 100.0,
            "transform": [1, 0, 0, 1, 0, 0],
            "fills": [],
            "strokes": [{
                "id": "s0",
                "visible": true,
                "width": 2.0,
                "align": "center",
                "cap": "round",
                "join": "round",
                "dash": "",
                "paint": { "id": "p0", "kind": "solid", "color": "#111827", "opacity": 1.0, "visible": true, "angle": 0.0, "stops": [], "fit": "cover", "blend": "normal" }
            }]
        }))
        .unwrap();
        let divider: Node = serde_json::from_value(serde_json::json!({
            "id": "line",
            "kind": "line",
            "width": 120.0,
            "height": 0.0,
            "transform": [1, 0, 0, 1, -10.0, 50.0]
        }))
        .unwrap();
        let (regions, _, _) = partition_detailed(&[stroked_circle, divider]).unwrap();
        let top = pick_regions(&regions, Point::new(50., 25.), Point::new(50., 25.)).unwrap();
        let bottom = pick_regions(&regions, Point::new(50., 75.), Point::new(50., 75.)).unwrap();
        assert_eq!(
            top.len(),
            1,
            "top interior of stroked circle must be selectable"
        );
        assert_eq!(
            bottom.len(),
            1,
            "bottom interior of stroked circle must be selectable"
        );
        assert_ne!(
            top[0], bottom[0],
            "bisecting line must split stroked circle interior"
        );
    }

    #[test]
    fn radial_spokes_entering_donut_hole_split_ring_without_warnings() {
        let donut: Node = serde_json::from_value(serde_json::json!({
            "id": "donut",
            "kind": "vector",
            "width": 100.0,
            "height": 100.0,
            "transform": [1, 0, 0, 1, 0, 0],
            "fills": [{ "id": "f0", "kind": "solid", "color": "#3b82f6", "opacity": 1.0, "visible": true, "angle": 0.0, "stops": [], "fit": "cover", "blend": "normal" }],
            "network": {
                "vertices": [
                    {"id": "o0", "x": 0.0, "y": 0.0},
                    {"id": "o1", "x": 100.0, "y": 0.0},
                    {"id": "o2", "x": 100.0, "y": 100.0},
                    {"id": "o3", "x": 0.0, "y": 100.0},
                    {"id": "i0", "x": 25.0, "y": 25.0},
                    {"id": "i1", "x": 75.0, "y": 25.0},
                    {"id": "i2", "x": 75.0, "y": 75.0},
                    {"id": "i3", "x": 25.0, "y": 75.0}
                ],
                "edges": [
                    {"id": "oe0", "from": "o0", "to": "o1"},
                    {"id": "oe1", "from": "o1", "to": "o2"},
                    {"id": "oe2", "from": "o2", "to": "o3"},
                    {"id": "oe3", "from": "o3", "to": "o0"},
                    {"id": "ie0", "from": "i0", "to": "i1"},
                    {"id": "ie1", "from": "i1", "to": "i2"},
                    {"id": "ie2", "from": "i2", "to": "i3"},
                    {"id": "ie3", "from": "i3", "to": "i0"}
                ],
                "fillRule": "evenodd"
            }
        }))
        .unwrap();
        let spoke_top: Node = serde_json::from_value(serde_json::json!({
            "id": "spoke_top",
            "kind": "line",
            "width": 0.0,
            "height": 60.0,
            "transform": [1, 0, 0, 1, 50.0, -10.0]
        }))
        .unwrap();
        let spoke_right: Node = serde_json::from_value(serde_json::json!({
            "id": "spoke_right",
            "kind": "line",
            "width": 60.0,
            "height": 0.0,
            "transform": [1, 0, 0, 1, 50.0, 50.0]
        }))
        .unwrap();
        let (regions, warnings, _) = partition_detailed(&[donut, spoke_top, spoke_right]).unwrap();
        assert!(
            !warnings.iter().any(|w| w.contains("悬空开放路径")),
            "radial spokes into donut hole must not warn: {warnings:?}"
        );
        assert_eq!(
            regions.len(),
            2,
            "two radial spokes must split donut into 2 slices"
        );
        let top_right = pick_regions(&regions, Point::new(85., 15.), Point::new(85., 15.)).unwrap();
        let bottom_left =
            pick_regions(&regions, Point::new(15., 85.), Point::new(15., 85.)).unwrap();
        assert_eq!(top_right.len(), 1);
        assert_eq!(bottom_left.len(), 1);
        assert_ne!(top_right[0], bottom_left[0]);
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

    #[test]
    fn r5_4582_stroke_only_closed_shape_interior_keeps_unfilled_style() {
        let mut ring = shape("ellipse");
        ring.fills.clear();
        ring.strokes = vec![
            serde_json::from_value(serde_json::json!({
                "paint": { "kind": "solid", "color": "#ff0000" },
                "width": 10.0,
                "align": "center"
            }))
            .unwrap(),
        ];
        let regions = partition(&[ring]).unwrap();
        let interior = regions
            .iter()
            .find(|r| r.style_source.as_ref().is_some_and(|s| s.stroke.is_none()))
            .expect("hollow interior region must exist with stroke: None");
        assert_eq!(interior.style_source.as_ref().unwrap().node, 0);
        let stroke_ring = regions
            .iter()
            .find(|r| r.style_source.as_ref().is_some_and(|s| s.stroke == Some(0)))
            .expect("expanded stroke ring must keep stroke: Some(0)");
        assert!(stroke_ring.bounds[2] > 0.0);
    }
}
