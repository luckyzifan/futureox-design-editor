//! Bounded FIG geometry decoding shared by native import and the web worker.
//! Binary floats are decoded at their source precision, then all coordinate
//! arithmetic uses f64. No decimal cleanup or f32 re-quantization is applied.
use crate::{
    math::Point,
    path::{Command, Path},
    scene::{CurveMode, Edge, Network, Vertex},
    vector_geometry::{CornerSource, MAX_COMMANDS, VectorGeometry},
};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};

/// Convert one parametric arc into at most quarter-circle cubics.
pub(crate) fn arc_to_cubics(
    center: Point,
    radius: Point,
    start: f64,
    sweep: f64,
    out: &mut Vec<Command>,
) {
    let steps = (sweep.abs() / std::f64::consts::FRAC_PI_2).ceil().max(1.) as usize;
    for step in 0..steps {
        let a = start + sweep * step as f64 / steps as f64;
        let b = start + sweep * (step + 1) as f64 / steps as f64;
        let k = 4. / 3. * ((b - a) / 4.).tan();
        let p = |t: f64| Point::new(center.x + radius.x * t.cos(), center.y + radius.y * t.sin());
        let tangent = |t: f64| Point::new(-radius.x * t.sin(), radius.y * t.cos());
        out.push(Command::Cubic(
            p(a) + tangent(a) * k,
            p(b) - tangent(b) * k,
            p(b),
        ));
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}
impl Reader<'_> {
    fn word(&mut self) -> Result<u32, String> {
        let end = self
            .at
            .checked_add(4)
            .ok_or("FIG geometry offset overflow")?;
        let bytes = self
            .bytes
            .get(self.at..end)
            .ok_or("Truncated FIG geometry")?;
        self.at = end;
        Ok(u32::from_le_bytes(bytes.try_into().unwrap()))
    }
    fn scalar(&mut self, context: &'static str) -> Result<f64, String> {
        let value = f32::from_bits(self.word()?) as f64;
        if !value.is_finite() {
            let kind = if value.is_nan() { "NaN" } else { "Infinity" };
            Err(format!("Nonfinite FIG coordinate ({kind}) in {context}"))
        } else {
            Ok(value)
        }
    }
    fn point(&mut self, sx: f64, sy: f64, context: &'static str) -> Result<Point, String> {
        let p = Point::new(self.scalar(context)? * sx, self.scalar(context)? * sy);
        if !p.finite() || p.x.abs() > 1e7 || p.y.abs() > 1e7 {
            Err("FIG coordinate exceeds geometry allowance".into())
        } else {
            Ok(p)
        }
    }
}

pub(crate) fn is_nonfinite_coordinate_error(err: &str) -> bool {
    err.starts_with("Nonfinite FIG coordinate")
}

fn sanitize_fig_object_type(object_type: &str) -> &str {
    if !object_type.is_empty()
        && object_type.len() <= 32
        && object_type
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
    {
        object_type
    } else {
        "UNKNOWN"
    }
}

/// Format a strictly content-free, diagnosable refusal for non-finite FIG
/// coordinates, naming only the schema object type, field, and coordinate kind.
pub(crate) fn format_nonfinite_error(object_type: &str, field: &str, err: &str) -> String {
    let safe_type = sanitize_fig_object_type(object_type);
    let detail = err
        .strip_prefix("Nonfinite FIG coordinate")
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match detail {
        Some(detail) => format!(
            "Nonfinite FIG coordinate: objectType={safe_type} field={field} {detail}; re-export or flatten the offending vector in Figma before importing"
        ),
        None => format!(
            "Nonfinite FIG coordinate: objectType={safe_type} field={field}; re-export or flatten the offending vector in Figma before importing"
        ),
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Decoded {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub network: Option<Network>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vector_geometry: Option<std::sync::Arc<VectorGeometry>>,
    pub vertex_styles: Vec<u32>,
    pub region_styles: Vec<u32>,
    pub region_windings: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corner_skip: Option<String>,
    /// FIG vertex style `strokeCap`, when every styled vertex agrees on a line cap.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_cap: Option<String>,
    /// FIG open-path start vertex `strokeCap` marker (in `Network::paths` stroke order).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_stroke_cap: Option<String>,
    /// FIG open-path end vertex `strokeCap` marker (in `Network::paths` stroke order).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_stroke_cap: Option<String>,
    /// FIG vertex style `strokeJoin`, when every styled vertex agrees.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_join: Option<String>,
    /// FIG vertex style `handleMirroring` translated to anchor curve modes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub curve_modes: Option<BTreeMap<String, CurveMode>>,
}

/// Visible FIG mask indices in descending source order. Each reader scopes
/// the range from a mask to the next visible mask or the parent's end.
pub fn mask_suffixes(flags: &[u8]) -> Result<Vec<u32>, String> {
    if flags.len() > u32::MAX as usize || flags.iter().any(|v| *v > 1) {
        return Err("Invalid FIG mask flags".into());
    }
    Ok(flags
        .iter()
        .enumerate()
        .rev()
        .filter_map(|(i, v)| (*v == 1).then_some(i as u32))
        .collect())
}

fn uniform_style(ids: &[u32], values: &HashMap<u32, String>) -> Option<String> {
    let mut chosen: Option<&str> = None;
    for id in ids {
        if *id == 0 {
            continue;
        }
        let Some(value) = values.get(id) else {
            continue;
        };
        if chosen.is_some_and(|previous| previous != value) {
            return None;
        }
        chosen = Some(value);
    }
    chosen.map(str::to_string)
}

fn is_line_cap(cap: &str) -> bool {
    matches!(cap, "NONE" | "ROUND" | "SQUARE")
}

/// Find the `(start_vertex_index, end_vertex_index)` of a single connected open chain
/// Fast stack-buffered `v{n}` / `e{n}` identifier formatter (avoids `core::fmt`).
#[inline]
fn indexed_id(prefix: u8, mut n: usize) -> String {
    let mut buf = [0u8; 24];
    let mut pos = buf.len();
    loop {
        pos -= 1;
        buf[pos] = b'0' + (n % 10) as u8;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    pos -= 1;
    buf[pos] = prefix;
    let mut out = String::with_capacity(buf.len() - pos);
    for &b in &buf[pos..] {
        out.push(b as char);
    }
    out
}

/// in the exact traversal order produced by `Network::paths()`.
pub(crate) fn single_open_chain_endpoints(network: &Network) -> Option<(usize, usize)> {
    let nv = network.vertices.len();
    let ne = network.edges.len();
    if nv < 2 || ne == 0 {
        return None;
    }
    let mut degree = vec![0usize; nv];
    // At most 2 incident edges per vertex in a valid open chain: (edge_index, other_vertex).
    let mut adj = vec![[(usize::MAX, 0usize); 2]; nv];
    let mut edges_idx = Vec::with_capacity(ne);
    for (ei, e) in network.edges.iter().enumerate() {
        let a = e.from.strip_prefix('v')?.parse::<usize>().ok()?;
        let b = e.to.strip_prefix('v')?.parse::<usize>().ok()?;
        if a >= nv || b >= nv {
            return None;
        }
        if degree[a] >= 2 || degree[b] >= 2 {
            return None;
        }
        adj[a][degree[a]] = (ei, b);
        degree[a] += 1;
        adj[b][degree[b]] = (ei, a);
        degree[b] += 1;
        edges_idx.push((a, b));
    }
    let deg1_count = degree.iter().filter(|&&d| d == 1).count();
    if deg1_count != 2 {
        return None;
    }
    // Match `Network::paths()` (`scene.rs`): first edge whose `from` has degree != 2,
    // else first edge whose `to` has degree != 2.
    let start = edges_idx
        .iter()
        .find_map(|&(a, _)| (degree[a] != 2).then_some(a))
        .or_else(|| {
            edges_idx
                .iter()
                .find_map(|&(_, b)| (degree[b] != 2).then_some(b))
        })?;
    // Verify the chain reaches the other degree-1 vertex using all edges in O(E).
    let mut used = vec![false; ne];
    let mut cur = start;
    let mut steps = 0usize;
    loop {
        let mut next = None;
        for &(ei, other) in &adj[cur][..degree[cur]] {
            if !used[ei] {
                next = Some((ei, other));
                break;
            }
        }
        let Some((ei, other)) = next else { break };
        used[ei] = true;
        cur = other;
        steps += 1;
    }
    if steps != ne || cur == start || degree[cur] != 1 {
        return None;
    }
    Some((start, cur))
}

struct ResolvedCaps {
    stroke_cap: Option<String>,
    start_stroke_cap: Option<String>,
    end_stroke_cap: Option<String>,
    conflict: bool,
}

fn resolve_vertex_caps(
    network: &Network,
    vertex_styles: &[u32],
    caps: &HashMap<u32, String>,
) -> ResolvedCaps {
    if caps.is_empty() {
        return ResolvedCaps {
            stroke_cap: None,
            start_stroke_cap: None,
            end_stroke_cap: None,
            conflict: false,
        };
    }
    if let Some((start_v, end_v)) = single_open_chain_endpoints(network) {
        let cap_at = |idx: usize| -> Option<&str> {
            let sid = *vertex_styles.get(idx)?;
            if sid == 0 {
                return None;
            }
            caps.get(&sid).map(String::as_str)
        };
        let c_start = cap_at(start_v);
        let c_end = cap_at(end_v);
        let start_marker = c_start.filter(|c| !is_line_cap(c)).map(str::to_string);
        let end_marker = c_end.filter(|c| !is_line_cap(c)).map(str::to_string);
        // Line cap applies to the stroke if endpoints carry a line cap (ROUND/SQUARE).
        let line_caps: Vec<&str> = [c_start, c_end]
            .into_iter()
            .flatten()
            .filter(|c| matches!(*c, "ROUND" | "SQUARE"))
            .collect();
        let line_cap = if line_caps.is_empty() {
            None
        } else if line_caps.iter().all(|c| *c == line_caps[0]) {
            Some(line_caps[0].to_string())
        } else {
            return ResolvedCaps {
                stroke_cap: None,
                start_stroke_cap: None,
                end_stroke_cap: None,
                conflict: true,
            };
        };
        if start_marker.is_some()
            || end_marker.is_some()
            || line_cap.is_some()
            || matches!(c_start, Some("NONE"))
            || matches!(c_end, Some("NONE"))
        {
            return ResolvedCaps {
                stroke_cap: line_cap,
                start_stroke_cap: start_marker,
                end_stroke_cap: end_marker,
                conflict: false,
            };
        }
    }
    let uniform = uniform_style(vertex_styles, caps);
    let conflict = uniform.is_none();
    ResolvedCaps {
        stroke_cap: uniform,
        start_stroke_cap: None,
        end_stroke_cap: None,
        conflict,
    }
}

fn is_straight_edge(a: Point, b: Point, c1: Option<Point>, c2: Option<Point>) -> bool {
    if c1.is_none() && c2.is_none() {
        return true;
    }
    let ab = b - a;
    let len_sq = ab.x * ab.x + ab.y * ab.y;
    if len_sq <= 1e-12 {
        return true;
    }
    let len = len_sq.sqrt();
    let on_segment = |p: Point| {
        let ap = p - a;
        let cross = (ap.x * ab.y - ap.y * ab.x).abs() / len;
        let t = (ap.x * ab.x + ap.y * ab.y) / len_sq;
        cross <= 1e-4 && (-1e-4..=1. + 1e-4).contains(&t)
    };
    c1.is_none_or(on_segment) && c2.is_none_or(on_segment)
}

#[derive(Clone, Copy)]
struct ContourSeg {
    from: usize,
    to: usize,
    c1: Option<Point>,
    c2: Option<Point>,
    straight: bool,
}

struct RoundedContour {
    closed: bool,
    commands: Vec<Command>,
}

/// Decompose `network` into simple contours and fillet every degree-2 straight-to-straight
/// corner with `vertex_radii[v] > 0`. Works on open polylines, closed loops, multi-contour
/// networks, and mixed straight+curved contours (leaving curved incident edges untouched).
fn round_contours_internal(
    network: &Network,
    vertex_radii: &[f64],
) -> Result<Option<(Vec<RoundedContour>, bool)>, String> {
    let nv = network.vertices.len();
    if nv < 2 || network.edges.is_empty() || vertex_radii.len() != nv {
        return Ok(None);
    }
    let mut index_by_id = HashMap::with_capacity(nv);
    for (i, v) in network.vertices.iter().enumerate() {
        index_by_id.insert(v.id.as_str(), i);
    }
    let mut degree = vec![0usize; nv];
    let mut incident: Vec<Vec<(usize, usize, bool)>> = vec![Vec::new(); nv];
    let mut edge_endpoints = Vec::with_capacity(network.edges.len());
    for (ei, e) in network.edges.iter().enumerate() {
        let Some(&a) = index_by_id.get(e.from.as_str()) else {
            return Err("Missing vector vertex".into());
        };
        let Some(&b) = index_by_id.get(e.to.as_str()) else {
            return Err("Missing vector vertex".into());
        };
        degree[a] += 1;
        degree[b] += 1;
        incident[a].push((ei, b, false));
        incident[b].push((ei, a, true));
        edge_endpoints.push((a, b));
    }
    // Extract chains matching `Network::paths()` start ordering: degree != 2 first, then cycles.
    let mut used = vec![false; network.edges.len()];
    let mut starts: Vec<(usize, usize, bool)> = Vec::new();
    for (ei, &(a, _)) in edge_endpoints.iter().enumerate() {
        if degree[a] != 2 {
            starts.push((a, ei, false));
        }
    }
    for (ei, &(_, b)) in edge_endpoints.iter().enumerate() {
        if degree[b] != 2 {
            starts.push((b, ei, true));
        }
    }
    for (ei, &(a, _)) in edge_endpoints.iter().enumerate() {
        starts.push((a, ei, false));
    }
    let mut contours: Vec<(Vec<ContourSeg>, bool)> = Vec::new();
    for (start_v, first_ei, first_rev) in starts {
        if used[first_ei] {
            continue;
        }
        let mut segs = Vec::new();
        let mut cur_ei = first_ei;
        let mut cur_rev = first_rev;
        let mut cur_v = start_v;
        loop {
            if used[cur_ei] {
                break;
            }
            used[cur_ei] = true;
            let e = &network.edges[cur_ei];
            let (a, b) = edge_endpoints[cur_ei];
            let (from, to, c1, c2) = if cur_rev {
                (b, a, e.c2, e.c1)
            } else {
                (a, b, e.c1, e.c2)
            };
            let pa = network.vertices[from].point();
            let pb = network.vertices[to].point();
            let straight = is_straight_edge(pa, pb, c1, c2);
            segs.push(ContourSeg {
                from,
                to,
                c1: (!straight).then_some(c1).flatten(),
                c2: (!straight).then_some(c2).flatten(),
                straight,
            });
            cur_v = to;
            if cur_v == start_v || degree[cur_v] != 2 {
                break;
            }
            let next = incident[cur_v]
                .iter()
                .find(|&&(ei, _, _)| !used[ei])
                .copied();
            let Some((next_ei, _, next_rev)) = next else {
                break;
            };
            cur_ei = next_ei;
            cur_rev = next_rev;
        }
        if !segs.is_empty() {
            let closed = cur_v == start_v && segs.len() >= 2;
            contours.push((segs, closed));
        }
    }
    if contours.is_empty() {
        return Ok(None);
    }

    let mut any_rounded = false;
    let mut out = Vec::with_capacity(contours.len());
    for (segs, closed) in contours {
        let m = segs.len();
        // Corner `i` is the junction between incoming segment `prev` and outgoing segment `i`.
        // For closed contours: i in 0..m (prev = (i + m - 1) % m).
        // For open contours: i in 1..m (prev = i - 1); vertex 0 and final vertex m are endpoints.
        let mut fillet: Vec<Option<(Point, Point, Point, Point)>> = vec![None; m];
        // Precompute desired tangent distances and clamp per-edge so adjacent fillets never overlap.
        let mut desired_d = vec![0.0f64; m];
        let mut corner_geom: Vec<Option<(Point, Point, Point, f64)>> = vec![None; m]; // (pv, u_in, u_out, theta)
        let mut edge_len = vec![0.0f64; m];
        for (i, s) in segs.iter().enumerate() {
            let pa = network.vertices[s.from].point();
            let pb = network.vertices[s.to].point();
            edge_len[i] = (pb - pa).length();
        }
        let start_corner = if closed { 0 } else { 1 };
        for i in start_corner..m {
            let prev = if i == 0 { m - 1 } else { i - 1 };
            let v_idx = segs[i].from;
            let r = vertex_radii[v_idx];
            if r <= 1e-6 || degree[v_idx] != 2 || !segs[prev].straight || !segs[i].straight {
                continue;
            }
            if edge_len[prev] <= 1e-6 || edge_len[i] <= 1e-6 {
                continue;
            }
            let pv = network.vertices[v_idx].point();
            let p_prev = network.vertices[segs[prev].from].point();
            let p_next = network.vertices[segs[i].to].point();
            let u_in = (p_prev - pv) * (1.0 / edge_len[prev]);
            let u_out = (p_next - pv) * (1.0 / edge_len[i]);
            let cross = (u_in.x * u_out.y - u_in.y * u_out.x).abs();
            if cross <= 1e-6 {
                continue;
            }
            let dot = (u_in.x * u_out.x + u_in.y * u_out.y).clamp(-1.0, 1.0);
            let theta = dot.acos();
            let half_tan = (theta * 0.5).tan();
            if !half_tan.is_finite() || half_tan <= 1e-6 {
                continue;
            }
            desired_d[i] = r / half_tan;
            corner_geom[i] = Some((pv, u_in, u_out, theta));
        }
        // Per-edge available length cap: if both endpoints of edge `e` are rounded, cap each
        // side proportionally (or half length) so `d_start + d_end <= edge_len[e]`.
        let mut edge_start_cap = edge_len.clone();
        let mut edge_end_cap = edge_len.clone();
        for e in 0..m {
            let c_start = (closed || e > 0)
                .then_some(e)
                .filter(|&ci| corner_geom[ci].is_some());
            let c_end = if e + 1 < m {
                Some(e + 1).filter(|&ci| corner_geom[ci].is_some())
            } else if closed {
                Some(0).filter(|&ci| corner_geom[ci].is_some())
            } else {
                None
            };
            if let (Some(a), Some(b)) = (c_start, c_end) {
                let sum = desired_d[a] + desired_d[b];
                if sum > edge_len[e] && sum > 1e-12 {
                    let scale = edge_len[e] / sum;
                    edge_start_cap[e] = desired_d[a] * scale;
                    edge_end_cap[e] = desired_d[b] * scale;
                }
            }
        }
        for i in start_corner..m {
            let Some((pv, u_in, u_out, theta)) = corner_geom[i] else {
                continue;
            };
            let prev = if i == 0 { m - 1 } else { i - 1 };
            let d = desired_d[i].min(edge_end_cap[prev]).min(edge_start_cap[i]);
            if d <= 1e-6 {
                continue;
            }
            let r_eff = d * (theta * 0.5).tan();
            let p_in = pv + u_in * d;
            let p_out = pv + u_out * d;
            let sweep = std::f64::consts::PI - theta;
            let k = r_eff * (4.0 / 3.0) * (sweep * 0.25).tan();
            let c1 = p_in - u_in * k;
            let c2 = p_out - u_out * k;
            fillet[i] = Some((p_in, c1, c2, p_out));
            any_rounded = true;
        }

        let mut cmds = Vec::new();
        let start_pt = if let Some((_, _, _, p_out)) = fillet[0] {
            p_out
        } else {
            network.vertices[segs[0].from].point()
        };
        cmds.push(Command::Move(start_pt));
        for (i, s) in segs.iter().enumerate() {
            let next_corner = if i + 1 < m {
                Some(i + 1)
            } else if closed {
                Some(0)
            } else {
                None
            };
            if let Some(ci) = next_corner
                && let Some((p_in, c1, c2, p_out)) = fillet[ci]
            {
                cmds.push(Command::Line(p_in));
                cmds.push(Command::Cubic(c1, c2, p_out));
            } else {
                let pa = network.vertices[s.from].point();
                let pb = network.vertices[s.to].point();
                if s.straight {
                    cmds.push(Command::Line(pb));
                } else {
                    cmds.push(Command::Cubic(s.c1.unwrap_or(pa), s.c2.unwrap_or(pb), pb));
                }
            }
        }
        if closed {
            cmds.push(Command::Close);
        }
        out.push(RoundedContour {
            closed,
            commands: cmds,
        });
    }
    Ok(Some((out, any_rounded)))
}

/// Round straight-to-straight corners on any editable `Network` (open, closed, multi-contour,
/// or mixed curved+straight), returning a `VectorGeometry` with aligned fill & stroke paths.
pub(crate) fn round_network_contours(
    network: &Network,
    vertex_radii: &[f64],
) -> Result<Option<VectorGeometry>, String> {
    let Some((contours, any_rounded)) = round_contours_internal(network, vertex_radii)? else {
        return Ok(None);
    };
    if !any_rounded {
        return Ok(None);
    }
    let mut fill = Path::default();
    let mut stroke = Path::default();
    let has_filled_faces = network.filled_faces.as_ref().is_none_or(|f| !f.is_empty());
    for c in contours {
        if c.closed && has_filled_faces {
            fill.commands.extend(c.commands.iter().cloned());
        }
        stroke.commands.extend(c.commands);
    }
    Ok(Some(VectorGeometry::from_paths(
        &fill,
        &stroke,
        &network.fill_rule,
    )?))
}

/// Round straight-to-straight corners on a `Path` (used by compound and dense
/// Boolean operations whose resolved geometry is stored as `VectorGeometry`).
pub(crate) fn round_path_uniform(path: &Path, radius: f64) -> Option<Path> {
    if !radius.is_finite() || radius <= 1e-6 || path.commands.is_empty() {
        return None;
    }
    #[derive(Clone, Copy)]
    enum SubSeg {
        Line(Point, Point),
        Cubic(Point, Point, Point, Point),
    }
    impl SubSeg {
        fn start(self) -> Point {
            match self {
                Self::Line(a, _) | Self::Cubic(a, _, _, _) => a,
            }
        }
        fn end(self) -> Point {
            match self {
                Self::Line(_, b) | Self::Cubic(_, _, _, b) => b,
            }
        }
        fn straight(self) -> bool {
            matches!(self, Self::Line(_, _))
        }
    }
    let mut subpaths: Vec<(Vec<SubSeg>, bool)> = Vec::new();
    let mut cur_segs: Vec<SubSeg> = Vec::new();
    let mut start = Point::new(0., 0.);
    let mut pen = Point::new(0., 0.);
    let mut has_pen = false;
    for cmd in &path.commands {
        match *cmd {
            Command::Move(p) => {
                if !cur_segs.is_empty() {
                    subpaths.push((std::mem::take(&mut cur_segs), false));
                }
                start = p;
                pen = p;
                has_pen = true;
            }
            Command::Line(p) if has_pen => {
                if (p - pen).length() > 1e-7 {
                    cur_segs.push(SubSeg::Line(pen, p));
                    pen = p;
                }
            }
            Command::Quad(q, p) if has_pen => {
                let c1 = pen + (q - pen) * (2. / 3.);
                let c2 = p + (q - p) * (2. / 3.);
                cur_segs.push(SubSeg::Cubic(pen, c1, c2, p));
                pen = p;
            }
            Command::Cubic(c1, c2, p) if has_pen => {
                cur_segs.push(SubSeg::Cubic(pen, c1, c2, p));
                pen = p;
            }
            Command::Close if has_pen => {
                if (start - pen).length() > 1e-7 {
                    cur_segs.push(SubSeg::Line(pen, start));
                }
                if !cur_segs.is_empty() {
                    subpaths.push((std::mem::take(&mut cur_segs), true));
                }
                pen = start;
            }
            _ => {}
        }
    }
    if !cur_segs.is_empty() {
        subpaths.push((cur_segs, false));
    }
    let mut any_rounded = false;
    let mut out = Path::default();
    for (segs, closed) in subpaths {
        let m = segs.len();
        if m == 0 {
            continue;
        }
        let edge_len: Vec<f64> = segs
            .iter()
            .map(|s| {
                if s.straight() {
                    (s.end() - s.start()).length()
                } else {
                    0.
                }
            })
            .collect();
        let mut desired_d = vec![0.0_f64; m];
        let mut corner_geom: Vec<Option<(Point, Point, Point, f64)>> = vec![None; m];
        let mut fillet: Vec<Option<(Point, Point, Point, Point)>> = vec![None; m];
        let start_corner = if closed { 0 } else { 1 };
        for i in start_corner..m {
            let prev = if i == 0 { m - 1 } else { i - 1 };
            if !segs[prev].straight() || !segs[i].straight() {
                continue;
            }
            let len_in = edge_len[prev];
            let len_out = edge_len[i];
            if len_in <= 1e-6 || len_out <= 1e-6 {
                continue;
            }
            let pv = segs[i].start();
            let u_in = (segs[prev].start() - pv) * (1. / len_in);
            let u_out = (segs[i].end() - pv) * (1. / len_out);
            let dot = (u_in.x * u_out.x + u_in.y * u_out.y).clamp(-1., 1.);
            let theta = dot.acos();
            if theta < 1e-3 || (std::f64::consts::PI - theta) < 1e-3 {
                continue;
            }
            let half_tan = (theta * 0.5).tan();
            if half_tan <= 1e-6 {
                continue;
            }
            desired_d[i] = radius / half_tan;
            corner_geom[i] = Some((pv, u_in, u_out, theta));
        }
        let mut edge_start_cap = edge_len.clone();
        let mut edge_end_cap = edge_len.clone();
        for e in 0..m {
            let c_start = (closed || e > 0)
                .then_some(e)
                .filter(|&ci| corner_geom[ci].is_some());
            let c_end = if e + 1 < m {
                Some(e + 1).filter(|&ci| corner_geom[ci].is_some())
            } else if closed {
                Some(0).filter(|&ci| corner_geom[ci].is_some())
            } else {
                None
            };
            if let (Some(a), Some(b)) = (c_start, c_end) {
                let sum = desired_d[a] + desired_d[b];
                if sum > edge_len[e] && sum > 1e-12 {
                    let scale = edge_len[e] / sum;
                    edge_start_cap[e] = desired_d[a] * scale;
                    edge_end_cap[e] = desired_d[b] * scale;
                }
            }
        }
        for i in start_corner..m {
            let Some((pv, u_in, u_out, theta)) = corner_geom[i] else {
                continue;
            };
            let prev = if i == 0 { m - 1 } else { i - 1 };
            let d = desired_d[i].min(edge_end_cap[prev]).min(edge_start_cap[i]);
            if d <= 1e-6 {
                continue;
            }
            let r_eff = d * (theta * 0.5).tan();
            let p_in = pv + u_in * d;
            let p_out = pv + u_out * d;
            let sweep = std::f64::consts::PI - theta;
            let k = r_eff * (4.0 / 3.0) * (sweep * 0.25).tan();
            fillet[i] = Some((p_in, p_in - u_in * k, p_out - u_out * k, p_out));
            any_rounded = true;
        }
        let start_pt = fillet[0].map_or_else(|| segs[0].start(), |(_, _, _, p_out)| p_out);
        out.commands.push(Command::Move(start_pt));
        for (i, s) in segs.iter().enumerate() {
            let next_corner = if i + 1 < m {
                Some(i + 1)
            } else if closed {
                Some(0)
            } else {
                None
            };
            if let Some(ci) = next_corner
                && let Some((p_in, c1, c2, p_out)) = fillet[ci]
            {
                out.commands.push(Command::Line(p_in));
                out.commands.push(Command::Cubic(c1, c2, p_out));
            } else {
                match *s {
                    SubSeg::Line(_, pb) => out.commands.push(Command::Line(pb)),
                    SubSeg::Cubic(_, c1, c2, pb) => out.commands.push(Command::Cubic(c1, c2, pb)),
                }
            }
        }
        if closed {
            out.commands.push(Command::Close);
        }
    }
    any_rounded.then_some(out)
}

/// Round straight-to-straight corners of a resolved `Network` (such as a live Boolean
/// operation result) back into a `Network` so any document schema version renders it.
pub(crate) fn round_network_to_network(
    network: &Network,
    radius: f64,
) -> Result<Option<Network>, String> {
    if !radius.is_finite() || radius <= 1e-6 || network.vertices.is_empty() {
        return Ok(None);
    }
    let radii = vec![radius; network.vertices.len()];
    let Some((contours, any_rounded)) = round_contours_internal(network, &radii)? else {
        return Ok(None);
    };
    if !any_rounded {
        return Ok(None);
    }
    let mut vertices: Vec<Vertex> = Vec::new();
    let mut edges: Vec<Edge> = Vec::new();
    for contour in contours {
        let mut first_v: Option<usize> = None;
        let mut prev_v: Option<usize> = None;
        let mut prev_pt = Point::new(0., 0.);
        let cmds = &contour.commands;
        for (idx, cmd) in cmds.iter().enumerate() {
            match cmd {
                &Command::Move(p) => {
                    let vi = vertices.len();
                    vertices.push(Vertex {
                        id: format!("v{vi}"),
                        x: p.x,
                        y: p.y,
                    });
                    first_v = Some(vi);
                    prev_v = Some(vi);
                    prev_pt = p;
                }
                &Command::Line(p) => {
                    if (p - prev_pt).length() <= 1e-7 {
                        continue;
                    }
                    let closing = contour.closed
                        && matches!(cmds.get(idx + 1), Some(Command::Close))
                        && first_v.is_some_and(|fi| {
                            (Point::new(vertices[fi].x, vertices[fi].y) - p).length() <= 1e-6
                        });
                    let to = if closing {
                        first_v.unwrap()
                    } else {
                        let vi = vertices.len();
                        vertices.push(Vertex {
                            id: format!("v{vi}"),
                            x: p.x,
                            y: p.y,
                        });
                        vi
                    };
                    if let Some(from) = prev_v
                        && from != to
                    {
                        let ei = edges.len();
                        edges.push(Edge {
                            id: format!("e{ei}"),
                            from: format!("v{from}"),
                            to: format!("v{to}"),
                            c1: None,
                            c2: None,
                        });
                    }
                    prev_v = Some(to);
                    prev_pt = p;
                }
                &Command::Cubic(c1, c2, p) => {
                    let closing = contour.closed
                        && matches!(cmds.get(idx + 1), Some(Command::Close))
                        && first_v.is_some_and(|fi| {
                            (Point::new(vertices[fi].x, vertices[fi].y) - p).length() <= 1e-6
                        });
                    let to = if closing {
                        first_v.unwrap()
                    } else {
                        let vi = vertices.len();
                        vertices.push(Vertex {
                            id: format!("v{vi}"),
                            x: p.x,
                            y: p.y,
                        });
                        vi
                    };
                    if let Some(from) = prev_v
                        && from != to
                    {
                        let ei = edges.len();
                        edges.push(Edge {
                            id: format!("e{ei}"),
                            from: format!("v{from}"),
                            to: format!("v{to}"),
                            c1: Some(c1),
                            c2: Some(c2),
                        });
                    }
                    prev_v = Some(to);
                    prev_pt = p;
                }
                Command::Close => {
                    if let (Some(from), Some(to)) = (prev_v, first_v)
                        && from != to
                    {
                        let ei = edges.len();
                        edges.push(Edge {
                            id: format!("e{ei}"),
                            from: format!("v{from}"),
                            to: format!("v{to}"),
                            c1: None,
                            c2: None,
                        });
                    }
                }
                Command::Quad(_, _) | Command::Arc { .. } | Command::SmoothCorner(_) => {
                    return Ok(None);
                }
            }
        }
    }
    if vertices.len() > 10000 || edges.len() > 20000 {
        return Ok(None);
    }
    Ok(Some(Network {
        filled_faces: None,
        curve_modes: None,
        vertices,
        edges,
        fill_rule: network.fill_rule.clone(),
    }))
}

fn collect_curve_modes(
    network: &Network,
    vertex_styles: &[u32],
    mirroring: &HashMap<u32, String>,
) -> Option<BTreeMap<String, CurveMode>> {
    if mirroring.is_empty() {
        return None;
    }
    let mut curved_vertex = vec![false; network.vertices.len()];
    for e in &network.edges {
        if e.c1.is_some() || e.c2.is_some() {
            if let Some(a) = e
                .from
                .strip_prefix('v')
                .and_then(|s| s.parse::<usize>().ok())
                && a < curved_vertex.len()
            {
                curved_vertex[a] = true;
            }
            if let Some(b) = e.to.strip_prefix('v').and_then(|s| s.parse::<usize>().ok())
                && b < curved_vertex.len()
            {
                curved_vertex[b] = true;
            }
        }
    }
    let mut modes = BTreeMap::new();
    for (i, &sid) in vertex_styles.iter().enumerate() {
        if sid == 0 || i >= network.vertices.len() {
            continue;
        }
        let Some(kind) = mirroring.get(&sid) else {
            continue;
        };
        let mode = match kind.as_str() {
            "ANGLE_AND_LENGTH" => CurveMode::Mirrored,
            "ANGLE" => CurveMode::Asymmetric,
            "NONE" => {
                if curved_vertex[i] {
                    CurveMode::Independent
                } else {
                    CurveMode::Straight
                }
            }
            _ => continue,
        };
        modes.insert(network.vertices[i].id.clone(), mode);
    }
    (!modes.is_empty()).then_some(modes)
}

/// Bake known circular corners on closed, open, multi-contour, or mixed curved+straight
/// contours. Handle mirroring is preserved in `curve_modes` when an editable network is kept.
/// Per-vertex `strokeCap` resolves open-path start/end markers in stroke traversal order.
pub fn round_network(
    decoded: &mut Decoded,
    radius: f64,
    smoothing: f64,
    styles: &serde_json::Value,
) -> Result<bool, String> {
    if !radius.is_finite() || radius < 0. || !smoothing.is_finite() {
        return Err("Invalid FIG corner radius".into());
    }
    let mut overrides = HashMap::new();
    let mut caps = HashMap::new();
    let mut joins = HashMap::new();
    let mut mirroring = HashMap::new();
    if let Some(styles) = styles.as_array() {
        for style in styles {
            let Some(map) = style.as_object() else {
                decoded.corner_skip = Some("style-shape".into());
                return Ok(false);
            };
            if map.keys().any(|key| {
                !matches!(
                    key.as_str(),
                    "styleID"
                        | "cornerRadius"
                        | "cornerSmoothing"
                        | "handleMirroring"
                        | "strokeCap"
                        | "strokeJoin"
                        | "futureoxStrokeCap"
                )
            }) {
                decoded.corner_skip = Some("paint-style".into());
                return Ok(false);
            }
            let Some(id) = style
                .get("styleID")
                .and_then(serde_json::Value::as_u64)
                .and_then(|n| u32::try_from(n).ok())
            else {
                decoded.corner_skip = Some("style-id".into());
                return Ok(false);
            };
            let r = style
                .get("cornerRadius")
                .and_then(serde_json::Value::as_f64)
                .unwrap_or(radius);
            if !r.is_finite() || r < 0. {
                return Err("Invalid FIG vertex radius".into());
            }
            if overrides.insert(id, r).is_some() {
                decoded.corner_skip = Some("duplicate-style".into());
                return Ok(false);
            }
            if let Some(cap) = style
                .get("futureoxStrokeCap")
                .and_then(serde_json::Value::as_str)
                .or_else(|| style.get("strokeCap").and_then(serde_json::Value::as_str))
            {
                caps.insert(id, cap.to_string());
            }
            if let Some(join) = style.get("strokeJoin").and_then(serde_json::Value::as_str) {
                joins.insert(id, join.to_string());
            }
            if let Some(m) = style
                .get("handleMirroring")
                .and_then(serde_json::Value::as_str)
            {
                mirroring.insert(id, m.to_string());
            }
        }
    }
    let Some(network) = decoded.network.as_ref() else {
        decoded.corner_skip = Some("no-network".into());
        return Ok(false);
    };
    let mut vertex_radii = Vec::with_capacity(decoded.vertex_styles.len());
    for style in &decoded.vertex_styles {
        let r = if *style == 0 {
            radius
        } else {
            let Some(r) = overrides.get(style) else {
                decoded.corner_skip = Some("missing-style".into());
                return Ok(false);
            };
            *r
        };
        vertex_radii.push(r);
    }
    let resolved_caps = resolve_vertex_caps(network, &decoded.vertex_styles, &caps);
    let resolved_join = uniform_style(&decoded.vertex_styles, &joins);
    let curve_modes = collect_curve_modes(network, &decoded.vertex_styles, &mirroring);
    let region_styled = decoded.region_styles.iter().any(|id| *id != 0);
    let straight_loop = network.vertices.len() >= 3
        && network.vertices.len() == network.edges.len()
        && network
            .edges
            .iter()
            .all(|edge| edge.c1.is_none() && edge.c2.is_none());
    let any_radius = vertex_radii.iter().any(|r| *r > 0.);
    if !region_styled && !any_radius {
        if resolved_caps.conflict || (!joins.is_empty() && resolved_join.is_none()) {
            decoded.corner_skip = Some("mixed-stroke-style".into());
            return Ok(false);
        }
        decoded.stroke_cap = resolved_caps.stroke_cap;
        decoded.start_stroke_cap = resolved_caps.start_stroke_cap;
        decoded.end_stroke_cap = resolved_caps.end_stroke_cap;
        decoded.stroke_join = resolved_join;
        decoded.curve_modes = curve_modes;
        decoded.vertex_styles.fill(0);
        return Ok(true);
    }
    if region_styled {
        decoded.corner_skip = Some("region-style".into());
        return Ok(false);
    }
    if straight_loop {
        let vertex_smoothings = vec![smoothing.clamp(0., 1.); vertex_radii.len()];
        if let Some(mut geometry) = corner_geometry(network, &vertex_radii, &vertex_smoothings)? {
            geometry.corner_source = Some(
                CornerSource {
                    network: network.clone(),
                    radii: vertex_radii,
                    smoothing: smoothing.clamp(0., 1.),
                    smoothings: None,
                    scale: [1., 1.],
                }
                .into(),
            );
            decoded.vector_geometry = Some(geometry.into());
            decoded.network = None;
            decoded.stroke_cap = resolved_caps.stroke_cap;
            decoded.start_stroke_cap = resolved_caps.start_stroke_cap;
            decoded.end_stroke_cap = resolved_caps.end_stroke_cap;
            decoded.stroke_join = resolved_join;
            decoded.vertex_styles.fill(0);
            return Ok(true);
        }
    }
    if let Some(geometry) = round_network_contours(network, &vertex_radii)? {
        decoded.vector_geometry = Some(geometry.into());
        decoded.network = None;
        decoded.stroke_cap = resolved_caps.stroke_cap;
        decoded.start_stroke_cap = resolved_caps.start_stroke_cap;
        decoded.end_stroke_cap = resolved_caps.end_stroke_cap;
        decoded.stroke_join = resolved_join;
        decoded.vertex_styles.fill(0);
        return Ok(true);
    }
    decoded.corner_skip = Some("contour".into());
    Ok(false)
}

/// Build render curves for a closed contour that mixes straight filleted
/// corners with authored cubic edges/handles. Rounded corners are only applied
/// where both incident edges are straight; other segments retain their exact
/// handles. This lets per-point corner radii and point-mode edits coexist.
fn mixed_corner_geometry(
    network: &Network,
    vertex_radii: &[f64],
    vertex_smoothings: &[f64],
) -> Result<Option<VectorGeometry>, String> {
    let n = network.vertices.len();
    if n < 3
        || network.edges.len() != n
        || vertex_radii.len() != n
        || vertex_smoothings.len() != n
        || vertex_radii
            .iter()
            .any(|r| !r.is_finite() || !(0. ..=1e7).contains(r))
    {
        return Ok(None);
    }
    if vertex_smoothings
        .iter()
        .any(|s| !s.is_finite() || !(0. ..=1.).contains(s))
    {
        return Err("Invalid polygon corner smoothing".into());
    }
    if let Some(faces) = &network.filled_faces {
        if faces.len() != 1
            || faces[0].len() != n
            || faces[0]
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != n
        {
            return Ok(None);
        }
    }
    for (i, edge) in network.edges.iter().enumerate() {
        let next = (i + 1) % n;
        if edge.from != network.vertices[i].id || edge.to != network.vertices[next].id {
            return Ok(None);
        }
        for handle in [edge.c1, edge.c2].into_iter().flatten() {
            if !handle.x.is_finite() || !handle.y.is_finite() {
                return Ok(None);
            }
        }
    }
    let mut segments: Vec<(Point, Option<Point>, Option<Point>)> = Vec::with_capacity(n * 2);
    for i in 0..n {
        let prev = (i + n - 1) % n;
        let next = (i + 1) % n;
        let at = network.vertices[i].point();
        let outgoing = &network.edges[i];
        let before = network.vertices[prev].point();
        let after = network.vertices[next].point();
        let prev_edge = &network.edges[prev];
        let straight_prev = prev_edge.c1.is_none() && prev_edge.c2.is_none();
        let straight_next = outgoing.c1.is_none() && outgoing.c2.is_none();
        let radius = vertex_radii[i];
        let smoothing = vertex_smoothings[i].clamp(0., 1.);
        let straight_segment = || {
            let (c1, c2) =
                match crate::vector_geometry::edge_cubic_controls(at, after, outgoing.c1, outgoing.c2)
                {
                    Some((c1, c2)) => (Some(c1), Some(c2)),
                    None => (None, None),
                };
            (at, c1, c2)
        };
        if radius <= 1e-6 || !straight_prev || !straight_next {
            segments.push(straight_segment());
            continue;
        }
        let l1 = (before.x - at.x).hypot(before.y - at.y);
        let l2 = (after.x - at.x).hypot(after.y - at.y);
        if l1 <= 1e-9 || l2 <= 1e-9 {
            segments.push(straight_segment());
            continue;
        }
        let u = Point::new((before.x - at.x) / l1, (before.y - at.y) / l1);
        let v = Point::new((after.x - at.x) / l2, (after.y - at.y) / l2);
        let cross = u.x * v.y - u.y * v.x;
        let half = (u.x * v.x + u.y * v.y).clamp(-1., 1.).acos() / 2.;
        let bisector = (u.x + v.x).hypot(u.y + v.y);
        if !half.is_finite() || half.sin() < 1e-12 || bisector < 1e-12 || cross.abs() < 1e-12 {
            segments.push(straight_segment());
            continue;
        }
        let spread = 1. + smoothing;
        let distance = (radius * spread / half.tan()).min(l1 / 2.).min(l2 / 2.);
        if !distance.is_finite() || distance <= 1e-9 {
            segments.push(straight_segment());
            continue;
        }
        let effective = distance * half.tan() / spread;
        let entry = Point::new(at.x + u.x * distance, at.y + u.y * distance);
        let exit = Point::new(at.x + v.x * distance, at.y + v.y * distance);
        let reach = effective * spread / half.sin();
        let center = Point::new(
            at.x + (u.x + v.x) / bisector * reach,
            at.y + (u.y + v.y) / bisector * reach,
        );
        let sweep = -(std::f64::consts::PI - 2. * half).copysign(cross);
        let k = (4. / 3.) * (sweep.abs() / 4.).tan() * effective * spread;
        let sign = sweep.signum();
        let unit_tangent = |point: Point| {
            let dx = point.x - center.x;
            let dy = point.y - center.y;
            let tx = -dy * sign;
            let ty = dx * sign;
            let len = tx.hypot(ty).max(1e-12);
            Point::new(tx / len * k, ty / len * k)
        };
        let tin = unit_tangent(entry);
        let tout = unit_tangent(exit);
        let c1 = Point::new(entry.x + tin.x, entry.y + tin.y);
        let c2 = Point::new(exit.x - tout.x, exit.y - tout.y);
        segments.push((entry, Some(c1), Some(c2)));
        segments.push((exit, None, None));
    }
    let total = segments.len();
    if total < 3 {
        return Ok(None);
    }
    let mut cleaned: Vec<(Point, Option<Point>, Option<Point>)> = Vec::with_capacity(total);
    for i in 0..total {
        let (point, c1, c2) = segments[i];
        let next_point = segments[(i + 1) % total].0;
        if c1.is_none()
            && c2.is_none()
            && (next_point.x - point.x).hypot(next_point.y - point.y) < 1e-9
        {
            continue;
        }
        cleaned.push((point, c1, c2));
    }
    if cleaned.len() < 3 {
        return Ok(None);
    }
    let mut path = Path::default();
    path.commands.push(Command::Move(cleaned[0].0));
    let count = cleaned.len();
    for (i, (_, c1, c2)) in cleaned.iter().enumerate() {
        let next = cleaned[(i + 1) % count].0;
        match (c1, c2) {
            (Some(c1), Some(c2)) => path.commands.push(Command::Cubic(*c1, *c2, next)),
            _ => path.commands.push(Command::Line(next)),
        }
    }
    path.commands.push(Command::Close);
    Ok(Some(VectorGeometry::from_paths(
        &path,
        &path,
        &network.fill_rule,
    )?))
}

pub(crate) fn corner_geometry(
    network: &Network,
    vertex_radii: &[f64],
    vertex_smoothings: &[f64],
) -> Result<Option<VectorGeometry>, String> {
    if network.vertices.len() < 3
        || network.vertices.len() != network.edges.len()
        || vertex_radii.len() != network.vertices.len()
        || vertex_smoothings.len() != network.vertices.len()
    {
        return Ok(None);
    }
    if vertex_smoothings.iter().any(|s| !s.is_finite() || !(0. ..=1.).contains(s)) {
        return Err("Invalid polygon corner smoothing".into());
    }
    if network
        .edges
        .iter()
        .any(|edge| edge.c1.is_some() || edge.c2.is_some())
    {
        return mixed_corner_geometry(network, vertex_radii, vertex_smoothings);
    }
    let mut corners = std::collections::HashMap::new();
    for ((vertex, r), s) in network.vertices.iter().zip(vertex_radii).zip(vertex_smoothings) {
        if corners
            .insert((vertex.x.to_bits(), vertex.y.to_bits()), (*r, *s))
            .is_some()
        {
            return Ok(None);
        }
    }
    if let Some(faces) = &network.filled_faces {
        if faces.len() != 1
            || faces[0].len() != network.edges.len()
            || faces[0]
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != network.edges.len()
        {
            return Ok(None);
        }
    }
    let (fill, _) = network.paths()?;
    let mut points = Vec::new();
    let mut closed = false;
    for command in &fill.commands {
        match command {
            Command::Move(p) if points.is_empty() => points.push(*p),
            Command::Line(p) if !closed => points.push(*p),
            Command::Close if !closed => closed = true,
            _ => return Ok(None),
        }
    }
    if points.first() == points.last() {
        points.pop();
    }
    if !closed || points.len() != network.vertices.len() {
        return Ok(None);
    }
    let radii: Option<Vec<_>> = points
        .iter()
        .map(|p| corners.get(&(p.x.to_bits(), p.y.to_bits())).map(|(radius, _)| *radius))
        .collect();
    let Some(radii) = radii else { return Ok(None) };
    let smoothings: Option<Vec<_>> = points
        .iter()
        .map(|p| corners.get(&(p.x.to_bits(), p.y.to_bits())).map(|(_, smoothing)| *smoothing))
        .collect();
    let Some(smoothings) = smoothings else { return Ok(None) };
    let circular = crate::authoring_shapes::rounded_polygon_radii_smoothed_per_vertex(
        &points,
        &radii,
        &smoothings,
    )?;
    // Native Figma circular vector corners export as cubic Beziers (the
    // quarter-circle control length is radius * 4/3*tan(pi/8)). Convert only
    // these imported corner commands explicitly; generic native Arc encoding
    // retains its existing refusal to approximate parametric authored arcs.
    let mut path = Path::default();
    for command in circular.commands {
        match command {
            Command::Arc {
                center,
                radius,
                start,
                sweep,
            } => arc_to_cubics(center, radius, start, sweep, &mut path.commands),
            command => path.commands.push(command),
        }
    }
    Ok(Some(VectorGeometry::from_paths(
        &path,
        &path,
        &network.fill_rule,
    )?))
}
#[inline]
fn emit_indexed(
    path: &mut Path,
    edge: &Edge,
    a_idx: usize,
    b_idx: usize,
    reverse: bool,
    points: &[Vertex],
    mov: bool,
) {
    let (a, b, c1, c2) = if reverse {
        (points[b_idx].point(), points[a_idx].point(), edge.c2, edge.c1)
    } else {
        (points[a_idx].point(), points[b_idx].point(), edge.c1, edge.c2)
    };
    if mov {
        path.commands.push(Command::Move(a));
    }
    path.commands.push(if c1.is_some() || c2.is_some() {
        Command::Cubic(c1.unwrap_or(a), c2.unwrap_or(b), b)
    } else {
        Command::Line(b)
    });
}

enum RegionWalk {
    Closed { reverse: bool, coincident_closure: bool },
    Open,
}

/// An explicitly recorded open region suppresses implicit fill. Use the same
/// walk check as the decoder so a closed or disconnected region cannot be
/// substituted when face derivation yields no loops.
pub(crate) fn open_region_indices(
    net: &Network,
    vertices: &HashMap<&str, u32>,
    edges: &HashMap<&str, u32>,
) -> Option<Vec<u32>> {
    let [region] = net.filled_faces.as_deref()? else { return None };
    if region.is_empty() || region.len() > net.edges.len().min(MAX_COMMANDS) {
        return None;
    }
    let indices: Vec<_> = region
        .iter()
        .map(|id| edges.get(id.as_str()).map(|&i| i as usize))
        .collect::<Option<_>>()?;
    let endpoints: Vec<_> = net
        .edges
        .iter()
        .map(|e| Some((*vertices.get(e.from.as_str())? as usize, *vertices.get(e.to.as_str())? as usize)))
        .collect::<Option<_>>()?;
    match validate_region_walk(&net.vertices, &endpoints, &indices).ok()? {
        RegionWalk::Open => Some(indices.into_iter().map(|i| i as u32).collect()),
        RegionWalk::Closed { .. } => None,
    }
}

fn validate_region_walk(
    vertices: &[Vertex],
    edge_endpoints: &[(usize, usize)],
    edges: &[usize],
) -> Result<RegionWalk, String> {
    if edges.is_empty() {
        return Err("Empty FIG region loop".into());
    }
    for reverse in [false, true] {
        let (first_a, first_b) = edge_endpoints[edges[0]];
        let start = if reverse { first_b } else { first_a };
        let mut at = start;
        let mut valid = true;
        for (i, &index) in edges.iter().enumerate() {
            let (ea, eb) = edge_endpoints[index];
            let rev = if i == 0 {
                reverse
            } else if ea == at {
                false
            } else if eb == at {
                true
            } else {
                valid = false;
                break;
            };
            at = if rev { ea } else { eb };
        }
        if valid && (at == start || vertices[start].point() == vertices[at].point()) {
            // A native region can close at distinct, exactly coincident
            // vertices. Keep its fill explicit instead of merging editable
            // endpoints and accidentally changing the open stroke's caps.
            return Ok(RegionWalk::Closed {
                reverse,
                coincident_closure: at != start,
            });
        }
        if valid {
            // Native stroke-only vectors (for example a two-edge check mark)
            // also carry region records. An open walk has no filled face; keep
            // every source edge in the network/stroke without inventing a
            // closing segment or snapping its distinct endpoints together.
            return Ok(RegionWalk::Open);
        }
    }
    Err("FIG region loop is not connected and closed".into())
}

fn append_region_path(
    fill: &mut Path,
    network: &Network,
    edge_endpoints: &[(usize, usize)],
    edges: &[usize],
    reverse: bool,
) {
    let (first_a, first_b) = edge_endpoints[edges[0]];
    let mut at = if reverse { first_b } else { first_a };
    fill.commands.reserve(edges.len() + 2);
    for (i, &index) in edges.iter().enumerate() {
        let (ea, eb) = edge_endpoints[index];
        let rev = if i == 0 {
            reverse
        } else if ea == at {
            false
        } else {
            true
        };
        emit_indexed(
            fill,
            &network.edges[index],
            ea,
            eb,
            rev,
            &network.vertices,
            i == 0,
        );
        at = if rev { ea } else { eb };
    }
    fill.commands.push(Command::Close);
}
pub fn decode_network(bytes: &[u8], sx: f64, sy: f64) -> Result<Decoded, String> {
    decode_network_geometry(bytes, sx, sy, false)
}

/// Keep the original strokes when the caller imports each independently
/// authored fill through its own baked contour and winding.
pub fn decode_network_stroke(bytes: &[u8], sx: f64, sy: f64) -> Result<Decoded, String> {
    decode_network_geometry(bytes, sx, sy, true)
}

fn decode_network_geometry(
    bytes: &[u8],
    sx: f64,
    sy: f64,
    stroke_only: bool,
) -> Result<Decoded, String> {
    if bytes.len() > 16 * 1024 * 1024 || ![sx, sy].iter().all(|s| s.is_finite() && *s > 0.) {
        return Err("Invalid FIG geometry input/scale".into());
    }
    let mut reader = Reader { bytes, at: 0 };
    let nv = reader.word()? as usize;
    let ne = reader.word()? as usize;
    let nr = reader.word()? as usize;
    let minimum = nv
        .checked_mul(12)
        .and_then(|n| ne.checked_mul(28).and_then(|e| n.checked_add(e)))
        .and_then(|n| nr.checked_mul(8).and_then(|r| n.checked_add(r)))
        .and_then(|n| n.checked_add(12))
        .ok_or("FIG record count overflow")?;
    if nv > MAX_COMMANDS || ne > MAX_COMMANDS || nr > 10000 || minimum > bytes.len() {
        return Err("Invalid FIG geometry record counts".into());
    }
    let mut network = Network {
        vertices: Vec::with_capacity(nv),
        edges: Vec::with_capacity(ne),
        fill_rule: "nonzero".into(),
        filled_faces: None,
        curve_modes: None,
    };
    let mut vertex_styles = Vec::with_capacity(nv);
    let mut region_styles = Vec::with_capacity(nr);
    let mut region_windings = Vec::with_capacity(nr);
    for i in 0..nv {
        vertex_styles.push(reader.word()?);
        let p = reader.point(sx, sy, "vectorNetworkBlob vertex coordinate")?;
        network.vertices.push(Vertex {
            id: indexed_id(b'v', i),
            x: p.x,
            y: p.y,
        });
    }
    let mut edge_endpoints = Vec::with_capacity(ne);
    for i in 0..ne {
        let _style = reader.word()?;
        let a = reader.word()? as usize;
        let ta = reader.point(sx, sy, "vectorNetworkBlob edge tangent")?;
        let b = reader.word()? as usize;
        let tb = reader.point(sx, sy, "vectorNetworkBlob edge tangent")?;
        if a >= nv || b >= nv {
            return Err("FIG segment endpoint is missing".into());
        }
        edge_endpoints.push((a, b));
        let curved = ta.x != 0. || ta.y != 0. || tb.x != 0. || tb.y != 0.;
        network.edges.push(Edge {
            id: indexed_id(b'e', i),
            from: network.vertices[a].id.clone(),
            to: network.vertices[b].id.clone(),
            c1: curved.then(|| network.vertices[a].point() + ta),
            c2: curved.then(|| network.vertices[b].point() + tb),
        });
    }
    let mut faces = Vec::new();
    let mut closed_loops: Vec<(Vec<usize>, bool)> = Vec::new();
    let mut rule = None;
    let mut region_edges = 0usize;
    let mut explicit_fill = false;
    let oversized = nv > 10000 || ne > 20000;
    let keep_faces = !stroke_only && !oversized;
    for _ in 0..nr {
        let style = reader.word()?;
        region_styles.push(style >> 1);
        let current = if style & 1 == 1 { "nonzero" } else { "evenodd" };
        region_windings.push(current);
        if !stroke_only && rule.is_some_and(|old| old != current) {
            return Err("Mixed FIG region winding requires separate paint geometry".into());
        }
        rule = Some(current);
        let count = reader.word()? as usize;
        if count > 10000 {
            return Err("FIG region loop allowance exceeded".into());
        }
        for _ in 0..count {
            let count = reader.word()? as usize;
            region_edges = region_edges
                .checked_add(count)
                .ok_or("FIG loop count overflow")?;
            if count > ne
                || region_edges > MAX_COMMANDS
                || count.saturating_mul(4) > bytes.len().saturating_sub(reader.at)
            {
                return Err("Invalid FIG region edge count".into());
            }
            let mut indices = Vec::with_capacity(count);
            for _ in 0..count {
                let i = reader.word()? as usize;
                if i >= ne {
                    return Err("FIG region edge is missing".into());
                }
                indices.push(i);
            }
            let walk = validate_region_walk(&network.vertices, &edge_endpoints, &indices)?;
            if let RegionWalk::Closed {
                reverse,
                coincident_closure,
            } = walk
            {
                explicit_fill |= coincident_closure;
                if !stroke_only {
                    if keep_faces && !explicit_fill {
                        faces.push(
                            indices
                                .iter()
                                .map(|&i| network.edges[i].id.clone())
                                .collect(),
                        );
                    }
                    closed_loops.push((indices, reverse));
                }
            } else if keep_faces && !explicit_fill {
                faces.push(
                    indices
                        .iter()
                        .map(|&i| network.edges[i].id.clone())
                        .collect(),
                );
            }
        }
    }
    if reader.at != bytes.len() {
        return Err("Trailing FIG network bytes".into());
    }
    if let Some(rule) = rule {
        network.fill_rule = rule.into();
        network.filled_faces = Some(faces);
    }
    if !oversized && !explicit_fill && !stroke_only {
        return Ok(Decoded {
            network: Some(network),
            vector_geometry: None,
            vertex_styles,
            region_styles,
            region_windings,
            corner_skip: None,
            stroke_cap: None,
            start_stroke_cap: None,
            end_stroke_cap: None,
            stroke_join: None,
            curve_modes: None,
        });
    }
    let mut fill = Path::default();
    if !stroke_only {
        for (indices, reverse) in &closed_loops {
            append_region_path(&mut fill, &network, &edge_endpoints, indices, *reverse);
        }
    }
    // Large, nonbranching contours have a linear render representation. Branch
    // topology remains explicitly rejected until its source workset is admitted.
    let mut degree = vec![0u8; nv];
    for &(a, b) in &edge_endpoints {
        degree[a] = degree[a].saturating_add(1);
        degree[b] = degree[b].saturating_add(1);
    }
    if oversized && degree.iter().any(|d| *d > 2) {
        return Err("Large branched FIG topology requires a smaller editing workset".into());
    }
    let faces = network.filled_faces.take();
    let (automatic, stroke) = network.paths()?;
    let geometry = VectorGeometry::from_paths(
        if nr == 0 && !stroke_only {
            &automatic
        } else {
            &fill
        },
        &stroke,
        if stroke_only {
            "nonzero"
        } else {
            &network.fill_rule
        },
    )?;
    drop(faces);
    Ok(Decoded {
        network: None,
        vector_geometry: Some(geometry.into()),
        vertex_styles,
        region_styles,
        region_windings,
        corner_skip: None,
        stroke_cap: None,
        start_stroke_cap: None,
        end_stroke_cap: None,
        stroke_join: None,
        curve_modes: None,
    })
}

/// FIG fill/stroke commands use byte opcodes followed by little-endian f32.
/// Truncation and unknown opcodes fail before publishing any partial path.
pub fn decode_commands(bytes: &[u8]) -> Result<Path, String> {
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("FIG commands exceed byte allowance".into());
    }
    let mut reader = Reader { bytes, at: 0 };
    let mut path = Path::default();
    let mut open = false;
    while reader.at < bytes.len() {
        let op = bytes[reader.at];
        reader.at += 1;
        if path.commands.len() >= MAX_COMMANDS {
            return Err("FIG commands exceed count allowance".into());
        }
        let command = match op {
            0 if open => {
                open = false;
                Command::Close
            }
            1 => {
                open = true;
                Command::Move(reader.point(1., 1., "commandsBlob move command")?)
            }
            2 if open => Command::Line(reader.point(1., 1., "commandsBlob line command")?),
            3 if open => Command::Quad(
                reader.point(1., 1., "commandsBlob quad command")?,
                reader.point(1., 1., "commandsBlob quad command")?,
            ),
            4 if open => Command::Cubic(
                reader.point(1., 1., "commandsBlob cubic command")?,
                reader.point(1., 1., "commandsBlob cubic command")?,
                reader.point(1., 1., "commandsBlob cubic command")?,
            ),
            _ => return Err("Invalid FIG path opcode or contour sequence".into()),
        };
        path.commands.push(command);
    }
    Ok(path)
}

/// A FIG fillGeometry carrier is an area, unlike the editable stroke network.
/// Its command stream may leave subpaths implicitly closed. Make those closes
/// explicit for the shared render-geometry contract without touching any point
/// or changing the separately decoded stroke's caps/joins.
pub fn decode_fill_commands(bytes: &[u8]) -> Result<Path, String> {
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("FIG commands exceed byte allowance".into());
    }
    let mut reader = Reader { bytes, at: 0 };
    let mut path = Path::default();
    let mut open = false;
    let mut raw_commands = 0usize;
    let mut fill_overflow = false;
    while reader.at < bytes.len() {
        if raw_commands >= MAX_COMMANDS {
            return Err("FIG commands exceed count allowance".into());
        }
        let op = bytes[reader.at];
        reader.at += 1;
        let command = match op {
            0 if open => Command::Close,
            1 => Command::Move(reader.point(1., 1., "commandsBlob move command")?),
            2 if open => Command::Line(reader.point(1., 1., "commandsBlob line command")?),
            3 if open => Command::Quad(
                reader.point(1., 1., "commandsBlob quad command")?,
                reader.point(1., 1., "commandsBlob quad command")?,
            ),
            4 if open => Command::Cubic(
                reader.point(1., 1., "commandsBlob cubic command")?,
                reader.point(1., 1., "commandsBlob cubic command")?,
                reader.point(1., 1., "commandsBlob cubic command")?,
            ),
            _ => return Err("Invalid FIG path opcode or contour sequence".into()),
        };
        raw_commands += 1;
        if matches!(command, Command::Move(_)) && open {
            path.commands.push(Command::Close);
        }
        match command {
            Command::Move(_) => open = true,
            Command::Close => open = false,
            _ => {}
        }
        path.commands.push(command);
        fill_overflow |= path.commands.len() > MAX_COMMANDS;
    }
    if fill_overflow {
        return Err("FIG fill commands exceed count allowance".into());
    }
    if open {
        path.commands.push(Command::Close);
    }
    if path.commands.len() > MAX_COMMANDS {
        return Err("FIG fill commands exceed count allowance".into());
    }
    Ok(path)
}
