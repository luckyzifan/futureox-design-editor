//! Curve graph Boolean operations. Cubic segments remain cubic after clipping.
//! Uses flo_curves' Bézier clipping/intersection graph; signed winding is selected
//! per operand, including self intersections and coincident contours.
use crate::{
    boolean::Operation,
    font::Fonts,
    math::{Point, Transform},
    path::{Command, LocalPaths, Path},
    scene::{Document, Edge, Network, Node, Stroke, Vertex},
};
use flo_curves::{Coord2, bezier::path::*};

pub fn curves(path: &Path, m: Transform) -> Result<Vec<SimpleBezierPath>, String> {
    curves_with_open(path, m, None)
}

fn curves_with_open(
    path: &Path,
    m: Transform,
    mut open: Option<&mut Vec<SimpleBezierPath>>,
) -> Result<Vec<SimpleBezierPath>, String> {
    let mut closed = Vec::new();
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
                    let Some(open) = open.as_mut() else {
                        return Err("Boolean operands must be closed".into());
                    };
                    open.push((c(start), std::mem::take(&mut parts)));
                }
                start = p;
                pen = p;
            }
            Command::Line(p) => {
                parts.push((c(pen.lerp(p, 1. / 3.)), c(pen.lerp(p, 2. / 3.)), c(p)));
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
                // flo_curves only accepts polynomial cubics: the exact conic
                // decomposition happens first, the bounded `to_cubic`
                // downgrade is the final step at this engine boundary.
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
                // Preserve the pre-existing polygon approximation at the curve
                // Boolean boundary; flo_curves has no superellipse primitive.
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
        let Some(open) = open else {
            return Err("Boolean operands must be closed".into());
        };
        open.push((c(start), parts));
    }
    Ok(closed)
}
pub fn network(paths: Vec<SimpleBezierPath>) -> Network {
    let mut g = Network {
        vertices: vec![],
        edges: vec![],
        filled_faces: None,
        curve_modes: None,
        fill_rule: "evenodd".into(),
    };
    append_contours(&mut g, paths, true);
    g
}

fn append_contours(g: &mut Network, paths: Vec<SimpleBezierPath>, closed: bool) {
    for (start, segments) in paths {
        if segments.is_empty() {
            continue;
        }
        let base = g.vertices.len();
        g.vertices.push(Vertex {
            id: base.to_string(),
            x: start.0,
            y: start.1,
        });
        for (i, (a, b, p)) in segments.iter().enumerate() {
            let last =
                closed && i + 1 == segments.len() && (p.0 - start.0).hypot(p.1 - start.1) < 0.01;
            let to = if last { base } else { g.vertices.len() };
            if !last {
                g.vertices.push(Vertex {
                    id: to.to_string(),
                    x: p.0,
                    y: p.1,
                });
            }
            g.edges.push(Edge {
                id: g.edges.len().to_string(),
                from: (base + i).to_string(),
                to: to.to_string(),
                c1: Some(Point::new(a.0, a.1)),
                c2: Some(Point::new(b.0, b.1)),
            });
        }
    }
}

fn append_open_fill_contours(fill: &mut Path, outline: &Path) {
    // Sketch closes open operand contours for fill, but not for stroke.
    for contour in outline
        .commands
        .chunk_by(|_, next| !matches!(next, Command::Move(_)))
    {
        if !matches!(contour.last(), Some(Command::Close)) {
            fill.commands.extend_from_slice(contour);
            fill.commands.push(Command::Close);
        }
    }
}

// Routing must use the same source-segment unit as `combine`, not serialized
// commands: Move/Close are not edges, while arcs and smooth corners expand.
// Avoid building a second full curve graph just to select the representation.
fn source_segment_count(path: &Path) -> Result<usize, String> {
    let mut count = 0;
    let mut start = Point::default();
    let mut pen = start;
    for command in &path.commands {
        match *command {
            Command::Move(p) => {
                start = p;
                pen = p;
            }
            Command::Line(p) | Command::Quad(_, p) | Command::Cubic(_, _, p) => {
                count += 1;
                pen = p;
            }
            Command::Arc {
                center,
                radius,
                start: angle,
                sweep,
            } => {
                // Use the existing decomposition and endpoint, including its
                // degenerate zero-sweep segment and subdivision guard.
                let pieces = crate::path::rational_arc(
                    center,
                    radius,
                    angle,
                    sweep,
                    std::f64::consts::FRAC_PI_4,
                )?;
                count += pieces.len().max(1);
                pen = pieces
                    .last()
                    .map(|(_, piece)| piece.end)
                    .unwrap_or_else(|| {
                        center + Point::new(radius.x * angle.cos(), radius.y * angle.sin())
                    });
            }
            Command::SmoothCorner(corner) => {
                for point in corner.legacy_points() {
                    count += 1;
                    pen = point;
                }
            }
            Command::Close => {
                if (pen - start).length() > 1e-10 {
                    count += 1;
                }
                pen = start;
            }
        }
    }
    Ok(count)
}

pub fn combine(inputs: &[(Path, Transform, bool)], op: Operation) -> Result<Network, String> {
    if inputs.is_empty() || inputs.len() > 64 {
        return Err("Select 1–64 curve operands".into());
    }
    let paths = inputs
        .iter()
        .map(|(p, m, _)| curves(p, *m))
        .collect::<Result<Vec<_>, _>>()?;
    let edges: usize = paths.iter().flatten().map(|p| p.1.len()).sum();
    // Real native compound masks contain several thousand authored segments.
    // Keep the 64-operand and 10000-output caps; no unbounded admission.
    if edges > 8192 {
        return Err("Curve Boolean exceeds 8192 source segments; split the operation".into());
    }
    if edges == 0 {
        return Ok(network(vec![]));
    }
    Ok(network(clip_paths(&paths, inputs, op, 10000)?))
}

// Curve control hulls conservatively bound every intersection. Limit the
// sweep work as well as segment storage before admitting a dense render path.
fn admit_dense_paths(paths: &[Vec<SimpleBezierPath>]) -> Result<(), String> {
    let mut hulls = Vec::new();
    for path in paths.iter().flatten() {
        let mut from = path.0;
        for &(a, b, to) in &path.1 {
            let points = [from, a, b, to];
            let x = points.iter().map(|p| p.0).fold(f64::INFINITY, f64::min) - 0.001;
            let y = points.iter().map(|p| p.1).fold(f64::INFINITY, f64::min) - 0.001;
            let xx = points.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max) + 0.001;
            let yy = points.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max) + 0.001;
            if ![x, y, xx, yy].iter().all(|v| v.is_finite()) {
                return Err("Invalid dense Boolean bounds".into());
            }
            hulls.push([x, y, xx, yy]);
            from = to;
        }
    }
    if hulls.len() > crate::vector_geometry::MAX_COMMANDS {
        return Err("Dense Boolean input command budget exceeded".into());
    }
    // Select the sparser axis. A tall narrow contour can have thousands of
    // disjoint edges sharing x; counting only x would falsely reject it.
    let sweep_work = |axis: usize| {
        let mut starts: Vec<_> = hulls.iter().map(|h| h[axis]).collect();
        let mut ends: Vec<_> = hulls.iter().map(|h| h[axis + 2]).collect();
        starts.sort_by(f64::total_cmp);
        ends.sort_by(f64::total_cmp);
        starts
            .iter()
            .enumerate()
            .map(|(i, start)| i.saturating_sub(ends.partition_point(|end| end < start)))
            .sum::<usize>()
    };
    let work = [sweep_work(0), sweep_work(1)];
    let axis = usize::from(work[1] < work[0]);
    // At most the pair work of the former 8192-edge all-pairs ceiling.
    // Count actual 2D hull overlaps separately: parallel, disjoint segments
    // sharing one coordinate must not be mistaken for intersections.
    if work[axis] > 32_000_000 {
        return Err("Dense Boolean intersection work budget exceeded".into());
    }
    hulls.sort_by(|a, b| a[axis].total_cmp(&b[axis]));
    let other = 1 - axis;
    let mut active: Vec<[f64; 4]> = Vec::new();
    let mut overlaps = 0usize;
    for hull in hulls {
        active.retain(|old| old[axis + 2] >= hull[axis]);
        overlaps += active
            .iter()
            .filter(|old| old[other] <= hull[other + 2] && old[other + 2] >= hull[other])
            .count();
        if overlaps > 2_000_000 {
            return Err("Dense Boolean intersection work budget exceeded".into());
        }
        active.push(hull);
    }
    Ok(())
}

fn clip_paths(
    paths: &[Vec<SimpleBezierPath>],
    inputs: &[(Path, Transform, bool)],
    op: Operation,
    output_limit: usize,
) -> Result<Vec<SimpleBezierPath>, String> {
    let accuracy = 0.001;
    let mut graph = GraphPath::new();
    for (i, p) in paths.iter().enumerate() {
        // flo_curves makes every input contour clockwise. A nonzero operand
        // with several contours needs the original sign when crossings cancel.
        let signed = op == Operation::CompoundNonzero || (!inputs[i].2 && p.len() > 1);
        let mut operand = GraphPath::from_merged_paths(p.iter().map(|path| {
            let label =
                if signed && matches!(PathDirection::from(path), PathDirection::Anticlockwise) {
                    i + inputs.len()
                } else {
                    i
                };
            (path, PathLabel(label as u32))
        }));
        // Operand self-intersections are split before cross-operand clipping.
        operand.self_collide(accuracy);
        if operand.num_points() > crate::vector_geometry::MAX_COMMANDS {
            return Err("Boolean intersection graph budget exceeded".into());
        }
        graph = if i == 0 {
            graph.merge(operand)
        } else {
            graph.collide(operand, accuracy)
        };
        if graph.num_points() > crate::vector_geometry::MAX_COMMANDS {
            return Err("Boolean intersection graph budget exceeded".into());
        }
    }
    graph.round(accuracy);
    graph.set_edge_kinds_by_ray_casting(|counts| {
        let winding = |i: usize| {
            i64::from(counts.get(i).copied().unwrap_or(0))
                - i64::from(counts.get(i + inputs.len()).copied().unwrap_or(0))
        };
        let filled: Vec<_> = inputs
            .iter()
            .enumerate()
            .map(|(i, (_, _, evenodd))| {
                let w = winding(i);
                if *evenodd { w.abs() % 2 != 0 } else { w != 0 }
            })
            .collect();
        match op {
            Operation::Union => filled.iter().any(|v| *v),
            Operation::Subtract => filled[0] && !filled[1..].iter().any(|v| *v),
            Operation::Intersect => filled.iter().all(|v| *v),
            Operation::Exclude => filled.iter().filter(|v| **v).count() % 2 != 0,
            Operation::CompoundNonzero => (0..inputs.len()).map(winding).sum::<i64>() != 0,
            Operation::CompoundEvenodd => {
                counts.iter().map(|v| i64::from(*v)).sum::<i64>().abs() % 2 != 0
            }
        }
    });
    graph.heal_exterior_gaps();
    let result: Vec<SimpleBezierPath> = graph.exterior_paths();
    if result.iter().map(|p| p.1.len()).sum::<usize>() > output_limit {
        return Err("Curve Boolean output budget exceeded".into());
    }
    Ok(result)
}

fn combine_dense(
    inputs: &[(Path, Transform, bool)],
    op: Operation,
) -> Result<crate::vector_geometry::VectorGeometry, String> {
    let paths = inputs
        .iter()
        .map(|(p, m, _)| curves(p, *m))
        .collect::<Result<Vec<_>, _>>()?;
    admit_dense_paths(&paths)?;
    // Dense imported contours can have thousands of distinct segments inside
    // flo_curves' fixed 0.001 coincidence tolerance. Scale this derived work
    // space by an exact power of two; preserve authored f64 inputs and tighten
    // clipping to 2^-10 of the ordinary local tolerance, never coarsen it.
    const WORK_SCALE: f64 = 1024.;
    let scale = |p: Coord2| Coord2(p.0 * WORK_SCALE, p.1 * WORK_SCALE);
    let working: Vec<Vec<SimpleBezierPath>> = paths
        .iter()
        .map(|operand| {
            operand
                .iter()
                .map(|(start, curves)| {
                    (
                        scale(*start),
                        curves
                            .iter()
                            .map(|(a, b, to)| (scale(*a), scale(*b), scale(*to)))
                            .collect(),
                    )
                })
                .collect()
        })
        .collect();
    let result = clip_paths(&working, inputs, op, crate::vector_geometry::MAX_COMMANDS)?;
    let unscale = |p: Coord2| Point::new(p.0 / WORK_SCALE, p.1 / WORK_SCALE);
    let mut path = Path::default();
    for (start, segments) in result {
        if segments.is_empty() {
            continue;
        }
        path.commands.push(Command::Move(unscale(start)));
        for (a, b, p) in segments {
            path.commands
                .push(Command::Cubic(unscale(a), unscale(b), unscale(p)));
        }
        path.commands.push(Command::Close);
    }
    crate::vector_geometry::VectorGeometry::from_paths(&path, &path, "evenodd")
}
thread_local! {
    // Pure exact operands/results only; no document IDs, fonts, GPU resources,
    // revision authority or mutable node ownership cross this cache boundary.
    // The pre-existing cache retains its 8 MiB/1024-entry admission limits.
    static RESOLUTION_MEMO: std::cell::RefCell<crate::curve_boolean_cache::Cache> = Default::default();
}
pub fn resolve(doc: &mut Document) -> Result<(), String> {
    let fonts = if doc.nodes.values().any(|n| n.kind == "text") {
        Fonts::new().with_resources(&doc.fonts)?
    } else {
        Fonts::default()
    };
    resolve_roots(doc, &fonts, None)
}
pub fn resolve_with_fonts(doc: &mut Document, fonts: &Fonts) -> Result<(), String> {
    resolve_roots(doc, fonts, None)
}
pub(crate) fn resolve_roots(
    doc: &mut Document,
    fonts: &Fonts,
    roots: Option<&std::collections::BTreeSet<String>>,
) -> Result<(), String> {
    let roots: Vec<_> = doc
        .pages
        .iter()
        .flat_map(|page| page.children.iter())
        .filter(|id| roots.is_none_or(|roots| roots.contains(*id)))
        .cloned()
        .collect();
    resolve_subtrees_with_fonts(doc, fonts, roots)
}

pub(crate) fn resolve_subtrees(doc: &mut Document, roots: Vec<String>) -> Result<(), String> {
    let fonts = if doc.nodes.values().any(|n| n.kind == "text") {
        Fonts::new().with_resources(&doc.fonts)?
    } else {
        Fonts::default()
    };
    resolve_subtrees_with_fonts(doc, &fonts, roots)
}
fn resolve_subtrees_with_fonts(
    doc: &mut Document,
    fonts: &Fonts,
    roots: Vec<String>,
) -> Result<(), String> {
    RESOLUTION_MEMO.with(|memo| resolve_with_cache(doc, fonts, &mut memo.borrow_mut(), true, roots))
}
#[cfg(test)]
fn resolve_cached(doc: &mut Document, memoize: bool) -> Result<(), String> {
    let roots = doc
        .pages
        .iter()
        .flat_map(|page| page.children.iter().cloned())
        .collect();
    resolve_with_cache(
        doc,
        &Fonts::default(),
        &mut crate::curve_boolean_cache::Cache::default(),
        memoize,
        roots,
    )
}
/// Tie the source outline to the complete editable geometry of a flat
/// boolean. Any changed operand falls back to the ordinary boolean solver.
pub(crate) fn fig_outline_key(
    node: &crate::scene::Node,
    children: &[&crate::scene::Node],
) -> Option<String> {
    use sha2::{Digest, Sha256};
    let geometry = node.vector_geometry.as_ref()?;
    if children.is_empty()
        || children.len() > 64
        || children.iter().any(|child| {
            !child.children.is_empty()
                || child.boolean_operation.is_some()
                || child.instance.is_some()
                || child.kind == "text"
                || child.vector_brush.is_some()
                || !child.style_refs.is_empty()
                || !child.bindings.is_empty()
        })
    {
        return None;
    }
    let mut hash = Sha256::new();
    hash.update(
        serde_json::to_vec(&(
            node.width,
            node.height,
            node.radii,
            node.smoothing,
            node.boolean_operation,
            geometry,
        ))
        .ok()?,
    );
    for child in children {
        let fills = child.fills.iter().any(|p| p.visible && p.opacity > 0.);
        let strokes: Vec<_> = child
            .strokes
            .iter()
            .map(|s| {
                (
                    s.width,
                    &s.align,
                    &s.cap,
                    &s.join,
                    s.miter_limit,
                    &s.dash,
                    s.dash_offset,
                    s.center_dashes,
                    s.visible,
                    s.paint.visible,
                    s.paint.opacity > 0.,
                    &s.width_profile,
                    s.start_marker,
                    s.end_marker,
                )
            })
            .collect();
        hash.update(
            serde_json::to_vec(&(
                child.kind.as_str(),
                child.transform,
                child.width,
                child.height,
                child.visible,
                child.radii,
                child.smoothing,
                child.arc,
                child.corner_radius,
                child.points,
                child.inner_radius,
                &child.network,
                &child.vector_geometry,
                child.path_offset,
                fills,
                strokes,
            ))
            .ok()?,
        );
    }
    Some(
        hash.finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
    )
}

fn stroke_paints_area(s: &Stroke) -> bool {
    s.visible && s.paint.visible && s.paint.opacity > 0. && s.width > 0.
}

fn fig_stroke_operands(doc: &Document, node: &Node) -> bool {
    const KEY: &str = "figBooleanStrokeOperands";
    let marker = crate::interop::sketch_binding(doc, node, KEY).or_else(|| {
        let source = doc.nodes.get(&node.instance_origin.as_ref()?.source)?;
        crate::interop::sketch_binding(doc, source, KEY).filter(|value| *value == "unbaked-union")
    });
    match marker {
        Some("true") => true,
        // Older FIG unions can store just their editable stroked shapes.
        // Their outlines have area even when the operands have no fill paint.
        Some("unbaked-union") if node.boolean_operation == Some(Operation::Union) => node
            .children
            .iter()
            .filter_map(|id| doc.nodes.get(id))
            .filter(|child| child.visible)
            .all(|child| {
                child.children.is_empty()
                    && matches!(
                        child.kind.as_str(),
                        "rectangle" | "ellipse" | "vector" | "line" | "polygon" | "star"
                    )
                    && child.vector_brush.is_none()
                    && !child.fills.iter().any(|p| p.visible && p.opacity > 0.)
                    && child.strokes.iter().any(stroke_paints_area)
            }),
        _ => false,
    }
}

// Figma can combine the painted area of a stroke. Expand in local space
// before applying the operand transform.
fn stroke_operand(node: &Node) -> Result<Option<Path>, String> {
    let strokes = node.strokes.iter().filter(|s| stroke_paints_area(s));
    let mut outline = Path::default();
    for stroke in strokes {
        // The inner edge of a uniform centered stroke collapses when its
        // width reaches the diameter. Send the resulting disk to the Boolean
        // solver as one contour instead of intersecting overlapping strips.
        if node.kind == "ellipse"
            && node.width > 0.
            && node.width == node.height
            && node.arc.is_none()
            && node.path_offset == 0.
            && node.network.is_none()
            && node.vector_geometry.is_none()
            && stroke.align == "center"
            && stroke.width >= node.width
            && stroke.width_profile.is_empty()
            && stroke.dash.is_empty()
            && stroke.start_marker.is_none()
            && stroke.end_marker.is_none()
        {
            if outline.commands.len().saturating_add(3) > crate::vector_geometry::MAX_COMMANDS {
                return Err("Boolean stroke command budget exceeded".into());
            }
            let center = Point::new(node.width / 2., node.height / 2.);
            let radius = (node.width + stroke.width) / 2.;
            outline.commands.extend([
                Command::Move(Point::new(center.x + radius, center.y)),
                Command::Arc {
                    center,
                    radius: Point::new(radius, radius),
                    start: 0.,
                    sweep: std::f64::consts::TAU,
                },
                Command::Close,
            ]);
            continue;
        }
        let (fill_path, stroke_path) = node.paths()?;
        let local = stroke_path.flatten(Transform::default(), 0.005)?;
        let expanded = if stroke.align == "center" || fill_path.commands.is_empty() {
            crate::stroke::expand(&local, stroke, 0.005, 0.)?
        } else {
            let (closed_local, open_local): (Vec<_>, Vec<_>) =
                local.into_iter().partition(|c| c.closed);
            let mut combined = Vec::new();
            if !closed_local.is_empty() {
                let closed_out = crate::stroke::expand(&closed_local, stroke, 0.005, 0.)?;
                if !closed_out.is_empty() {
                    let unioned = crate::boolean::boolean(
                        &closed_out.into_iter().map(|c| vec![c]).collect::<Vec<_>>(),
                        Operation::Union,
                    )?;
                    let fill_flat = fill_path.flatten(Transform::default(), 0.005)?;
                    let clipped = crate::boolean::boolean_with_rules(
                        &[unioned, fill_flat],
                        if stroke.align == "inside" {
                            Operation::Intersect
                        } else {
                            Operation::Subtract
                        },
                        &[false, node.fill_even_odd()],
                    )?;
                    combined.extend(clipped);
                }
            }
            if !open_local.is_empty() {
                combined.extend(crate::stroke::expand(&open_local, stroke, 0.005, 0.)?);
            }
            combined
        };
        for contour in expanded {
            if outline
                .commands
                .len()
                .saturating_add(contour.points.len())
                .saturating_add(1)
                > crate::vector_geometry::MAX_COMMANDS
            {
                return Err("Boolean stroke command budget exceeded".into());
            }
            outline
                .commands
                .extend(Path::polygon(&contour.points, true).commands);
        }
    }
    Ok((!outline.commands.is_empty()).then_some(outline))
}

fn operand_zero_seams(network: &Network, transform: Transform) -> Vec<Point> {
    if !crate::stroke::has_zero_seam_edge(network) {
        return Vec::new();
    }
    let vertices: std::collections::HashMap<&str, Point> = network
        .vertices
        .iter()
        .map(|v| (v.id.as_str(), v.point()))
        .collect();
    let mut degree: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    for e in &network.edges {
        *degree.entry(e.from.as_str()).or_default() += 1;
        *degree.entry(e.to.as_str()).or_default() += 1;
    }
    let mut seams = Vec::new();
    for e in &network.edges {
        if e.from != e.to
            && e.c1.is_none()
            && e.c2.is_none()
            && degree.get(e.from.as_str()) == Some(&2)
            && degree.get(e.to.as_str()) == Some(&2)
            && let Some((a, b)) = vertices
                .get(e.from.as_str())
                .zip(vertices.get(e.to.as_str()))
            && *a == *b
        {
            seams.push(transform.point(*a));
        }
    }
    seams
}

fn preserve_zero_seams(g: &mut Network, seams: &[Point]) {
    if seams.is_empty() {
        return;
    }
    for seam in seams {
        if g.vertices.len() >= 10000 || g.edges.len() >= 20000 {
            break;
        }
        let Some(vi) = g
            .vertices
            .iter()
            .position(|v| (v.point() - *seam).length() <= 1e-3)
        else {
            continue;
        };
        let vid = g.vertices[vi].id.clone();
        let vp = g.vertices[vi].point();
        let mut incident = Vec::new();
        for (ei, e) in g.edges.iter().enumerate() {
            if e.from == vid {
                incident.push((ei, false));
            }
            if e.to == vid {
                incident.push((ei, true));
            }
        }
        if incident.len() != 2 || incident[0].0 == incident[1].0 {
            continue;
        }
        let already_zero = incident.iter().any(|&(ei, _)| {
            let e = &g.edges[ei];
            e.c1.is_none()
                && e.c2.is_none()
                && g.vertices
                    .iter()
                    .find(|v| v.id == e.from)
                    .zip(g.vertices.iter().find(|v| v.id == e.to))
                    .is_some_and(|(a, b)| a.point() == b.point())
        });
        if already_zero {
            continue;
        }
        let mut next_v = g.vertices.len();
        while g.vertices.iter().any(|v| v.id == next_v.to_string()) {
            next_v += 1;
        }
        let dup_id = next_v.to_string();
        let mut next_e = g.edges.len();
        while g.edges.iter().any(|e| e.id == next_e.to_string()) {
            next_e += 1;
        }
        let edge_id = next_e.to_string();
        g.vertices.push(Vertex {
            id: dup_id.clone(),
            x: vp.x,
            y: vp.y,
        });
        let (rewire_ei, rewire_to) = incident[1];
        if rewire_to {
            g.edges[rewire_ei].to = dup_id.clone();
        } else {
            g.edges[rewire_ei].from = dup_id.clone();
        }
        g.edges.push(Edge {
            id: edge_id,
            from: vid,
            to: dup_id,
            c1: None,
            c2: None,
        });
    }
}

fn identical_operands(inputs: &[(Path, Transform, bool)]) -> bool {
    let Some((path, transform, even)) = inputs.first() else {
        return false;
    };
    inputs
        .iter()
        .skip(1)
        .all(|(next, pose, rule)| next == path && pose == transform && rule == even)
}

fn operand_local_paths(node: &Node, fonts: &Fonts) -> Result<LocalPaths, String> {
    if node.kind == "text" {
        Ok(LocalPaths::Text(fonts.node_path_shared(node)?))
    } else {
        node.local_paths()
    }
}

fn operand_fill_even_odd(node: &Node) -> bool {
    // Text glyph outlines are rendered with the nonzero rule regardless of
    // their lack of a stored network fill rule.
    node.kind != "text" && node.fill_even_odd()
}

fn union_paths(inputs: &[(Path, Transform, bool)]) -> Result<Path, String> {
    let segments = inputs
        .iter()
        .try_fold(0usize, |count, (path, _, _)| {
            source_segment_count(path).map(|segments| count + segments)
        })
        .map_err(|error| format!("Boolean operand: {error}"))?;
    if segments > 8192 {
        Ok(combine_dense(inputs, Operation::Union)?.paths()?.0)
    } else {
        Ok(combine(inputs, Operation::Union)?.paths()?.0)
    }
}

/// Union the filled regions of nested container operands in the container's
/// local coordinate space. Results are emitted with the even-odd rule used by
/// resolved Boolean networks.
fn union_operand_geometry(
    mut inputs: Vec<(Path, Transform, bool)>,
) -> Result<(Path, bool), String> {
    while inputs.len() > 64 {
        let mut next = Vec::with_capacity(inputs.len().div_ceil(64));
        let mut iter = inputs.into_iter();
        loop {
            let chunk: Vec<_> = iter.by_ref().take(64).collect();
            if chunk.is_empty() {
                break;
            }
            if chunk.len() == 1 {
                next.extend(chunk);
            } else {
                let path = union_paths(&chunk)?;
                next.push((path, Transform::default(), true));
            }
        }
        inputs = next;
    }
    if inputs.len() == 1 {
        let (path, transform, evenodd) = inputs.pop().unwrap();
        if transform == Transform::default() {
            return Ok((path, evenodd));
        }
        let path = union_paths(&[(path, transform, evenodd)])?;
        return Ok((path, true));
    }
    let path = union_paths(&inputs)?;
    Ok((path, true))
}

fn container_operand(
    doc: &Document,
    fonts: &Fonts,
    node: &Node,
    depth: usize,
) -> Result<(Path, Transform, bool), String> {
    if depth > 64 {
        return Err("Boolean depth exceeded".into());
    }
    let mut inputs = Vec::new();
    let (own_fill, _) = operand_local_paths(node, fonts)?.into_pair();
    if !own_fill.commands.is_empty() {
        inputs.push((own_fill, Transform::default(), operand_fill_even_odd(node)));
    }
    for child_id in &node.children {
        let child = doc
            .nodes
            .get(child_id)
            .ok_or_else(|| format!("Missing boolean subtree node {child_id}"))?;
        if !child.visible {
            continue;
        }
        if child.boolean_operation.is_none() && !child.children.is_empty() {
            inputs.push(container_operand(doc, fonts, child, depth + 1)?);
        } else {
            let (mut fill, stroke) = operand_local_paths(child, fonts)?.into_pair();
            if fill.commands.is_empty()
                && child.kind != "line"
                && crate::interop::sketch_binding(doc, child, "sketchOpenPath") == Some("true")
            {
                append_open_fill_contours(&mut fill, &stroke);
            }
            inputs.push((fill, child.transform, operand_fill_even_odd(child)));
        }
    }
    if inputs.is_empty() {
        return Ok((Path::default(), node.transform, true));
    }
    if inputs.len() == 1 {
        let (path, transform, evenodd) = inputs.pop().unwrap();
        return Ok((path, node.transform.concat(transform), evenodd));
    }
    let (path, evenodd) = union_operand_geometry(inputs)?;
    Ok((path, node.transform, evenodd))
}

fn resolve_with_cache(
    doc: &mut Document,
    fonts: &Fonts,
    cache: &mut crate::curve_boolean_cache::Cache,
    memoize: bool,
    roots: Vec<String>,
) -> Result<(), String> {
    fn visit(
        doc: &mut Document,
        fonts: &Fonts,
        id: &str,
        depth: usize,
        cache: &mut crate::curve_boolean_cache::Cache,
        memoize: bool,
    ) -> Result<(), String> {
        if depth > 64 {
            return Err("Boolean depth exceeded".into());
        }
        let children = doc
            .nodes
            .get(id)
            .ok_or_else(|| format!("Missing boolean subtree node {id}"))?
            .children
            .clone();
        for child in &children {
            visit(doc, fonts, child, depth + 1, cache, memoize)?;
        }
        if let Some(op) = doc.nodes[id].boolean_operation {
            let node = &doc.nodes[id];
            if let Some(source) = crate::interop::sketch_binding(doc, node, "figBooleanOutlineKey")
                && fig_outline_key(
                    node,
                    &children.iter().map(|id| &doc.nodes[id]).collect::<Vec<_>>(),
                )
                .as_deref()
                    == Some(source)
            {
                return Ok(());
            }
            let stroke_operands = fig_stroke_operands(doc, node);
            // A stroked vector union paints its closed result and the open
            // centerlines of its operands with the parent's stroke. Open
            // centerlines stay separate unless Sketch explicitly assigns their
            // implicit closure to the fill.
            let keep_open_strokes = (op == Operation::Union || op.compound_rule().is_some())
                && node.kind == "vector"
                && !node.strokes.is_empty()
                && !stroke_operands;
            let track_zero_seams = !stroke_operands && node.strokes.iter().any(stroke_paints_area);
            let mut zero_seams = Vec::new();
            if track_zero_seams {
                for c in children.iter().filter(|c| doc.nodes[*c].visible) {
                    let child = &doc.nodes[c];
                    if let Some(net) = &child.network {
                        zero_seams.extend(operand_zero_seams(net, child.transform));
                    }
                }
            }
            let mut open_strokes = Vec::new();
            let mut open_edges = 0usize;
            let mut inputs = children
                .iter()
                .filter(|c| doc.nodes[*c].visible)
                .map(|c| {
                    let n = &doc.nodes[c];
                    if n.boolean_operation.is_none() && !n.children.is_empty() {
                        return container_operand(doc, fonts, n, 0);
                    }
                    if stroke_operands && !n.fills.iter().any(|p| p.visible && p.opacity > 0.)
                        && let Some(path) = stroke_operand(n)?
                    {
                        return Ok((path, n.transform, false));
                    }
                    let local_paths = || {
                        operand_local_paths(n, fonts).map(LocalPaths::into_pair)
                    };
                    Ok((
                        if op.compound_rule().is_some() && n.boolean_operation.is_none() {
                            let mut closed_from_repeated = false;
                            let mut fill = if let Some(network)=&n.network {
                                // Native contour traversal carries winding direction.
                                // Planar face reconstruction can reverse the inner loop.
                                let path = crate::vector_geometry::VectorGeometry::ordered_network(network, true)
                                    .and_then(|geometry| geometry.paths()).map(|paths| paths.0);
                                match path {
                                    Ok(path) => path,
                                    Err(_) if crate::interop::sketch_binding(doc, n, "sketchOpenPath") == Some("true")
                                        && network.vertices.first().zip(network.vertices.last())
                                            .is_some_and(|(first, last)| first.point() == last.point()) =>
                                    {
                                        // Some Sketch contours store their last anchor at
                                        // their first while retaining an open stroke flag.
                                        // They enclose a region in the parent compound fill.
                                        let (_, mut contour) = crate::vector_geometry::VectorGeometry::ordered_network(network, false)?.paths()?;
                                        contour.commands.push(Command::Close);
                                        closed_from_repeated = true;
                                        contour
                                    }
                                    Err(_) => local_paths()?.0,
                                }
                            } else { local_paths()?.0 };
                            if keep_open_strokes && !closed_from_repeated {
                                let (_, stroke) = local_paths()?;
                                if stroke.commands.chunk_by(|_, next| !matches!(next, Command::Move(_)))
                                    .any(|contour| !matches!(contour.last(), Some(Command::Close)))
                                {
                                    let previous = open_strokes.len();
                                    curves_with_open(&stroke, n.transform, Some(&mut open_strokes))?;
                                    open_edges += open_strokes[previous..].iter().map(|(_, segments)| segments.len()).sum::<usize>();
                                    if open_edges > 8192 { return Err("Boolean open stroke segment budget exceeded".into()); }
                                }
                            }
                            // A repeated endpoint may already have supplied an explicit
                            // fill above. Appending its stroke again cancels even-odd fill.
                            if fill.commands.is_empty() && n.kind != "line"
                                && crate::interop::sketch_binding(doc, n, "sketchOpenPath") == Some("true")
                            {
                                append_open_fill_contours(&mut fill, &local_paths()?.1);
                            }
                            fill
                        } else {
                            let (mut fill, stroke) = local_paths()?;
                            let sketch_open = op == Operation::Union && n.kind != "line"
                                && crate::interop::sketch_binding(doc, n, "sketchOpenPath") == Some("true");
                            // Network::paths already closes a chain whose last authored
                            // anchor equals its first. Re-appending that same chain to
                            // the resolved network as an open stroke also adds a second
                            // fill, cancelling its even-odd region. The union boundary
                            // already carries those edges, just as in a compound path.
                            let boundary_in_fill = sketch_open && !fill.commands.is_empty()
                                && n.network.as_ref().is_some_and(|g| {
                                    g.vertices.first().zip(g.vertices.last())
                                        .is_some_and(|(a,b)| a.point() == b.point())
                                })
                                && !stroke.commands.iter().skip(1).any(|c| matches!(c, Command::Move(_)));
                            if keep_open_strokes && !boundary_in_fill && stroke.commands.chunk_by(|_, next| !matches!(next, Command::Move(_)))
                                .any(|contour| !matches!(contour.last(), Some(Command::Close)))
                            {
                                let previous = open_strokes.len();
                                curves_with_open(&stroke, n.transform, Some(&mut open_strokes))?;
                                open_edges += open_strokes[previous..].iter().map(|(_, segments)| segments.len()).sum::<usize>();
                                if open_edges > 8192 { return Err("Boolean open stroke segment budget exceeded".into()); }
                                if n.kind == "line" {
                                    fill = Path::default();
                                }
                            }
                            if sketch_open && fill.commands.is_empty() {
                                append_open_fill_contours(&mut fill, &stroke);
                            }
                            fill
                        },
                        n.transform,
                        operand_fill_even_odd(n),
                    ))
                })
                .collect::<Result<Vec<_>, String>>()?;
            // Identical copies are the operand, or nothing. The clipper otherwise
            // leaves a fringe where coincident smooth-corner controls cancel.
            if open_strokes.is_empty() && inputs.len() > 1 && identical_operands(&inputs) {
                match op {
                    Operation::Union | Operation::Intersect => inputs.truncate(1),
                    Operation::Subtract => inputs.clear(),
                    Operation::Exclude => {
                        if inputs.len() % 2 == 0 {
                            inputs.clear();
                        } else {
                            inputs.truncate(1);
                        }
                    }
                    Operation::CompoundNonzero | Operation::CompoundEvenodd => {}
                }
            }
            if let Some(rule) = op.compound_rule() {
                if doc.schema_version < 16 {
                    return Err("Compound paths require schema 16".into());
                }
                let key = crate::curve_boolean_cache::Cache::key(&inputs, op);
                let geometry =
                    if let Some(value) = memoize.then(|| cache.get_geometry(&key)).flatten() {
                        value
                    } else {
                        let _span = crate::drag_profile::Span::boolean_solve();
                        let mut path = Path::default();
                        for (input, matrix, _) in &inputs {
                            for (start, segments) in curves(input, *matrix)? {
                                if path
                                    .commands
                                    .len()
                                    .saturating_add(segments.len())
                                    .saturating_add(2)
                                    > crate::vector_geometry::MAX_COMMANDS
                                {
                                    return Err("Compound path command budget exceeded".into());
                                }
                                path.commands
                                    .push(Command::Move(Point::new(start.0, start.1)));
                                for (a, b, to) in segments {
                                    path.commands.push(Command::Cubic(
                                        Point::new(a.0, a.1),
                                        Point::new(b.0, b.1),
                                        Point::new(to.0, to.1),
                                    ));
                                }
                                path.commands.push(Command::Close);
                            }
                        }
                        let value =
                            crate::vector_geometry::VectorGeometry::from_paths(&path, &path, rule)?;
                        if memoize {
                            cache.insert_geometry(key, &value);
                        }
                        value
                    };
                let geometry = if open_strokes.is_empty() {
                    geometry
                } else {
                    let (fill, mut stroke) = geometry.paths()?;
                    for (start, segments) in open_strokes {
                        if stroke
                            .commands
                            .len()
                            .saturating_add(segments.len())
                            .saturating_add(1)
                            > crate::vector_geometry::MAX_COMMANDS
                        {
                            return Err("Compound path command budget exceeded".into());
                        }
                        stroke
                            .commands
                            .push(Command::Move(Point::new(start.0, start.1)));
                        stroke
                            .commands
                            .extend(segments.into_iter().map(|(a, b, p)| {
                                Command::Cubic(
                                    Point::new(a.0, a.1),
                                    Point::new(b.0, b.1),
                                    Point::new(p.0, p.1),
                                )
                            }));
                    }
                    crate::vector_geometry::VectorGeometry::from_paths(
                        &fill,
                        &stroke,
                        &geometry.fill_rule,
                    )?
                };
                let node = doc.nodes.get_mut(id).unwrap();
                node.network = None;
                node.vector_geometry = Some(geometry.into());
                return Ok(());
            }
            let segments = inputs
                .iter()
                .try_fold(0usize, |count, (path, _, _)| {
                    source_segment_count(path).map(|segments| count + segments)
                })
                .map_err(|error| format!("Boolean node {id}: {error}"))?;
            if segments > 8192 {
                if doc.schema_version < 16 {
                    return Err("Dense Boolean render geometry requires schema 16".into());
                }
                let key = crate::curve_boolean_cache::Cache::key(&inputs, op);
                let geometry =
                    if let Some(value) = memoize.then(|| cache.get_geometry(&key)).flatten() {
                        value
                    } else {
                        let _span = crate::drag_profile::Span::boolean_solve();
                        let value = combine_dense(&inputs, op)
                            .map_err(|e| format!("Boolean node {id}: {e}"))?;
                        if memoize {
                            cache.insert_geometry(key, &value);
                        }
                        value
                    };
                let geometry = if open_strokes.is_empty() {
                    geometry
                } else {
                    let (fill, mut stroke) = geometry.paths()?;
                    for (start, segments) in open_strokes {
                        stroke
                            .commands
                            .push(Command::Move(Point::new(start.0, start.1)));
                        stroke
                            .commands
                            .extend(segments.into_iter().map(|(a, b, p)| {
                                Command::Cubic(
                                    Point::new(a.0, a.1),
                                    Point::new(b.0, b.1),
                                    Point::new(p.0, p.1),
                                )
                            }));
                    }
                    crate::vector_geometry::VectorGeometry::from_paths(
                        &fill,
                        &stroke,
                        &geometry.fill_rule,
                    )?
                };
                let node = doc.nodes.get_mut(id).unwrap();
                node.network = None;
                node.vector_geometry = Some(geometry.into());
                return Ok(());
            }
            let mut g = if inputs.is_empty() {
                network(vec![])
            } else {
                let key = crate::curve_boolean_cache::Cache::key(&inputs, op);
                if let Some(cached) = memoize.then(|| cache.get(&key)).flatten() {
                    cached
                } else {
                    let _span = crate::drag_profile::Span::boolean_solve();
                    let result =
                        combine(&inputs, op).map_err(|e| format!("Boolean node {id}: {e}"))?;
                    if memoize {
                        cache.insert(key, &result);
                    }
                    result
                }
            };
            if open_edges > 0 && g.vertices.len() + open_edges + open_strokes.len() > 10000 {
                return Err(format!(
                    "Boolean node {id}: vector network vertex budget exceeded"
                ));
            }
            append_contours(&mut g, open_strokes, false);
            preserve_zero_seams(&mut g, &zero_seams);
            let corner_r = doc.nodes[id].radii[0];
            if corner_r > 1e-6
                && let Some(rounded) = crate::fig_geometry::round_network_to_network(&g, corner_r)
                    .map_err(|e| format!("Boolean node {id}: {e}"))?
            {
                g = rounded;
            }
            let node = doc.nodes.get_mut(id).unwrap();
            node.vector_geometry = None;
            node.network = Some((g).into());
        }
        Ok(())
    }
    for id in roots {
        visit(doc, fonts, &id, 0, cache, memoize)?;
    }
    Ok(())
}

/// An operand pose can leave the resolved outline unchanged (for example an
/// open contour in a union). Evaluate that complete, bounded Boolean again
/// before reporting zero page damage. Never infer this from its bounds.
pub(crate) fn operand_keeps_outline(
    doc: &Document,
    parent: &str,
    operand: &str,
    pose: Transform,
) -> bool {
    let Some(group) = doc.nodes.get(parent) else {
        return false;
    };
    if group.boolean_operation.is_none()
        || group.children.len() > 32
        || !group.children.iter().any(|id| id == operand)
    {
        return false;
    }
    // The isolated pose proof below does not carry FIG source metadata.
    if fig_stroke_operands(doc, group) {
        return false;
    }
    let geometry_items = |n: &crate::scene::Node| {
        n.network
            .as_ref()
            .map_or(0, |g| g.vertices.len() + g.edges.len())
            + n.vector_geometry
                .as_ref()
                .map_or(0, |g| g.fill.len() + g.stroke.as_ref().map_or(0, Vec::len))
    };
    let mut total = geometry_items(group);
    if total > 4096 {
        return false;
    }
    let Some(page) = doc.pages.first() else {
        return false;
    };
    let mut island = Document {
        fd_compatibility: None,
        reviews: vec![],
        design_system: None,
        prototype: None,
        schema_version: doc.schema_version,
        color_management: doc.color_management,
        raster_profile: doc.raster_profile,
        id: doc.id.clone(),
        name: doc.name.clone(),
        pages: vec![crate::scene::Page {
            id: page.id.clone(),
            name: page.name.clone(),
            background: page.background.clone(),
            guides: vec![],
            variable_modes: page.variable_modes.clone(),
            children: vec![parent.to_owned()],
        }],
        nodes: Default::default(),
        fonts: Default::default(),
        animations: vec![],
    };
    for id in &group.children {
        let Some(node) = doc.nodes.get(id) else {
            return false;
        };
        if !node.children.is_empty()
            || node.kind == "text"
            || node.boolean_operation.is_some()
            || node
                .network
                .as_ref()
                .is_some_and(|net| net.edges.len() > 512)
            || node
                .vector_geometry
                .as_ref()
                .is_some_and(|geometry| geometry.fill.len() > 512)
        {
            return false;
        }
        total = total.saturating_add(geometry_items(node));
        if total > 4096 {
            return false;
        }
        let mut copy = node.clone();
        if id == operand {
            copy.transform = pose;
        }
        island.nodes.insert(id.clone(), copy);
    }
    island.nodes.insert(parent.to_owned(), group.clone());
    if resolve(&mut island).is_err() {
        return false;
    }
    let next = &island.nodes[parent];
    if next.network != group.network || next.vector_geometry != group.vector_geometry {
        return false;
    }
    // PartialEq collapses signed zero. Keep the same serialized coordinate bits
    // for the no-damage receipt as for geometry/packet identity.
    let shape = |n: &crate::scene::Node| serde_json::to_vec(&(&n.network, &n.vector_geometry)).ok();
    shape(next).is_some_and(|encoded| shape(group).as_ref() == Some(&encoded))
}
#[cfg(test)]
mod memo_tests {
    use super::*;
    #[test]
    fn union_keeps_opposite_winding_holes_in_one_operand() {
        fn rect(path: &mut Path, lo: f64, hi: f64, reverse: bool) {
            let corners = if reverse {
                [(lo, lo), (lo, hi), (hi, hi), (hi, lo)]
            } else {
                [(lo, lo), (hi, lo), (hi, hi), (lo, hi)]
            };
            for (i, (x, y)) in corners.into_iter().enumerate() {
                let p = Point::new(x, y);
                path.commands.push(if i == 0 {
                    Command::Move(p)
                } else {
                    Command::Line(p)
                });
            }
            path.commands.push(Command::Close);
        }
        for (inner_reversed, evenodd, contours) in
            [(true, false, 2), (false, false, 1), (false, true, 2)]
        {
            let mut path = Path::default();
            rect(&mut path, 0., 20., false);
            rect(&mut path, 5., 15., inner_reversed);
            let inputs = [(path, Transform::default(), evenodd)];
            let curves = [curves(&inputs[0].0, inputs[0].1).unwrap()];
            assert_eq!(
                clip_paths(&curves, &inputs, Operation::Union, 100)
                    .unwrap()
                    .len(),
                contours
            );
        }
    }
    #[test]
    fn repeated_boolean_geometry_matches_uncached_resolution() {
        let mut nodes = serde_json::Map::new();
        let mut roots = Vec::new();
        for i in 0..32 {
            let id = format!("b{i}");
            let a = format!("a{i}");
            let b = format!("c{i}");
            roots.push(id.clone());
            nodes.insert(id.clone(),serde_json::json!({"id":id,"kind":"group","width":80,"height":80,"booleanOperation": (["union","subtract","intersect","exclude"][i%4]),"children":[a,b]}));
            for (id, x) in [(a, 0.), (b, 20.125)] {
                nodes.insert(id.clone(),serde_json::json!({"id":id,"kind":"ellipse","width":48,"height":48,"transform":[1,0,0,1,x,0]}));
            }
        }
        let mut fast:Document=serde_json::from_value(serde_json::json!({"schemaVersion":5,"id":"d","name":"memo","pages":[{"id":"p","name":"p","background":"#ffffff","children":roots}],"nodes":nodes})).unwrap();
        let mut reference = fast.clone();
        resolve_cached(&mut fast, true).unwrap();
        resolve_cached(&mut reference, false).unwrap();
        assert_eq!(
            serde_json::to_vec(&fast).unwrap(),
            serde_json::to_vec(&reference).unwrap()
        );
    }
    #[test]
    fn persistent_memo_is_geometry_exact_across_material_edits() {
        let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":16,"id":"d","name":"cache","pages":[{"id":"p","name":"p","background":"#ffffff","children":["b"]}],"nodes":{
            "b":{"id":"b","kind":"vector","width":80,"height":80,"booleanOperation":"union","children":["a","c"]},
            "a":{"id":"a","kind":"ellipse","width":48,"height":48},"c":{"id":"c","kind":"ellipse","width":48,"height":48,"transform":[1,0,0,1,20.125,0]}}})).unwrap();
        RESOLUTION_MEMO.with(|memo| *memo.borrow_mut() = Default::default());
        resolve(&mut doc).unwrap();
        let initial = doc.nodes["b"].network.clone();
        doc.nodes.get_mut("a").unwrap().opacity = 0.375;
        resolve(&mut doc).unwrap();
        assert_eq!(doc.nodes["b"].network, initial);
        assert!(RESOLUTION_MEMO.with(|memo| memo.borrow().hits) > 0);
        let mut reference = doc.clone();
        doc.nodes.get_mut("c").unwrap().transform.0[4] += 7.;
        reference.nodes.get_mut("c").unwrap().transform.0[4] += 7.;
        resolve(&mut doc).unwrap();
        resolve_cached(&mut reference, false).unwrap();
        assert_eq!(doc, reference);
        assert_ne!(doc.nodes["b"].network, initial);
    }
    #[test]
    fn dense_render_boolean_retains_source_and_rejects_dense_intersection_storms() {
        use crate::vector_geometry::{Curve, VectorGeometry};
        let mut fill = vec![Curve::Move([0., 0.])];
        for side in 0..4 {
            for step in 1..=2200 {
                let t = step as f64 / 2200.;
                fill.push(Curve::Line(match side {
                    0 => [40. * t, 0.],
                    1 => [40., 40. * t],
                    2 => [40. * (1. - t), 40.],
                    _ => [0., 40. * (1. - t)],
                }));
            }
        }
        fill.push(Curve::Close);
        let geometry = VectorGeometry {
            fill_rule: "nonzero".into(),
            fill,
            stroke: None,
            corner_source: None,
        };
        let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":16,"id":"d","name":"dense","pages":[{"id":"p","name":"p","background":"#ffffff","children":["b"]}],"nodes":{
            "b":{"id":"b","kind":"vector","width":40,"height":40,"booleanOperation":"union","children":["a"]},
            "a":{"id":"a","kind":"vector","width":40,"height":40,"vectorGeometry":geometry}}})).unwrap();
        doc.validate().unwrap();
        let source = doc.nodes["a"].clone();
        resolve(&mut doc).unwrap();
        doc.validate().unwrap();
        assert_eq!(doc.nodes["a"], source);
        assert!(doc.nodes["b"].boolean_operation.is_some());
        assert!(doc.nodes["b"].vector_geometry.is_some());
        let path = doc.nodes["b"].paths().unwrap().0;
        let input = source.paths().unwrap().0;
        // Dense representation takes the same established clipping algebra as
        // a four-edge rectangle, retaining the original source independently.
        let simple = Path {
            commands: vec![
                Command::Move(Point::new(0., 0.)),
                Command::Line(Point::new(40., 0.)),
                Command::Line(Point::new(40., 40.)),
                Command::Line(Point::new(0., 40.)),
                Command::Close,
            ],
            ..Path::default()
        };
        let expected = combine(&[(simple, Transform::default(), false)], Operation::Union).unwrap();
        assert_eq!(
            path.control_bounds(Transform::default()),
            expected
                .paths()
                .unwrap()
                .0
                .control_bounds(Transform::default())
        );
        assert!(
            combine(&[(input, Transform::default(), false)], Operation::Union).is_err(),
            "point-editing path keeps its original segment limit"
        );
        let storm = vec![(
            Coord2(0., 0.),
            vec![(Coord2(0., 1.), Coord2(1., 0.), Coord2(1., 1.)); 9000],
        )];
        assert!(
            admit_dense_paths(&[storm])
                .unwrap_err()
                .contains("work budget")
        );
    }

    #[test]
    fn source_segment_count_matches_curve_expansion_and_closure() {
        use crate::path::SmoothCorner;
        let origin = Point::default();
        let explicit = Path {
            commands: vec![
                Command::Move(origin),
                Command::Line(Point::new(10., 0.)),
                Command::Line(origin),
                Command::Close,
            ],
            ..Path::default()
        };
        let implicit = Path {
            commands: vec![
                Command::Move(origin),
                Command::Line(Point::new(10., 0.)),
                Command::Close,
            ],
            ..Path::default()
        };
        assert_eq!(source_segment_count(&explicit).unwrap(), 2);
        assert_eq!(source_segment_count(&implicit).unwrap(), 2);
        let mut multiple = explicit.clone();
        multiple.commands.extend(implicit.commands.clone());
        assert_eq!(source_segment_count(&multiple).unwrap(), 4);
        let cubic = Path {
            commands: vec![
                Command::Move(origin),
                Command::Quad(Point::new(2., 3.), Point::new(5., 0.)),
                Command::Cubic(Point::new(6., 1.), Point::new(6., 2.), origin),
                Command::Close,
            ],
            ..Path::default()
        };
        let smooth = Path {
            commands: vec![
                Command::Move(origin),
                Command::SmoothCorner(SmoothCorner {
                    center: origin,
                    radius: 5.,
                    power: 4.,
                    quadrant: 1,
                }),
                Command::Close,
            ],
            ..Path::default()
        };
        let arcs = [0., std::f64::consts::FRAC_PI_2, -std::f64::consts::TAU].map(|sweep| Path {
            commands: vec![
                Command::Move(Point::new(5., 0.)),
                Command::Arc {
                    center: origin,
                    radius: Point::new(5., 5.),
                    start: 0.,
                    sweep,
                },
                Command::Close,
            ],
            ..Path::default()
        });
        for path in [explicit, implicit, multiple, cubic, smooth]
            .into_iter()
            .chain(arcs)
        {
            let actual: usize = curves(&path, Transform::default())
                .unwrap()
                .iter()
                .map(|(_, pieces)| pieces.len())
                .sum();
            assert_eq!(source_segment_count(&path).unwrap(), actual);
        }
    }

    fn legacy_ring_document(segments: usize) -> Document {
        let vertices: Vec<_> = (0..segments).map(|i| {
            let angle = std::f64::consts::TAU * i as f64 / segments as f64;
            serde_json::json!({"id": i.to_string(), "x": 100. + 100. * angle.cos(), "y": 100. + 100. * angle.sin()})
        }).collect();
        let edges: Vec<_> = (0..segments).map(|i| serde_json::json!({
            "id": i.to_string(), "from": i.to_string(), "to": ((i + 1) % segments).to_string(),
        })).collect();
        serde_json::from_value(serde_json::json!({
            "schemaVersion": 15, "id": "legacy", "name": "legacy segment limit",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["result"]}],
            "nodes": {
                "result": {"id": "result", "kind": "vector", "width": 200, "height": 200,
                    "booleanOperation": "union", "children": ["source"]},
                "source": {"id": "source", "kind": "vector", "width": 200, "height": 200,
                    "network": {"vertices": vertices, "edges": edges, "fillRule": "nonzero"}},
            },
        }))
        .unwrap()
    }

    #[test]
    fn old_schema_accepts_8191_and_8192_source_segments_despite_move_and_close() {
        for segments in [8191, 8192] {
            let mut doc = legacy_ring_document(segments);
            doc.validate().unwrap();
            let source = doc.nodes["source"].clone();
            let path = source.paths().unwrap().0;
            assert!(
                path.commands.len() > 8192,
                "this must hit the former false dense route"
            );
            assert_eq!(source_segment_count(&path).unwrap(), segments);
            resolve_cached(&mut doc, false).unwrap();
            doc.validate().unwrap();
            assert_eq!(doc.schema_version, 15);
            assert_eq!(doc.nodes["source"], source);
            assert!(doc.nodes["result"].vector_geometry.is_none());
            assert!(
                !doc.nodes["result"]
                    .network
                    .as_ref()
                    .unwrap()
                    .edges
                    .is_empty()
            );
        }
    }

    #[test]
    fn old_schema_still_rejects_8193_actual_source_segments_without_mutation() {
        let mut doc = legacy_ring_document(8193);
        doc.validate().unwrap();
        let before = doc.clone();
        assert!(
            resolve_cached(&mut doc, false)
                .unwrap_err()
                .contains("requires schema 16")
        );
        assert_eq!(doc, before);
    }

    #[test]
    fn exclude_odd_identical_overlapping_shapes_preserves_area_2684() {
        for count in [1usize, 2, 3, 4] {
            let child_ids: Vec<String> = (0..count).map(|i| format!("c{i}")).collect();
            let mut nodes = serde_json::Map::new();
            nodes.insert(
                "bool".into(),
                serde_json::json!({
                    "id": "bool", "kind": "vector", "width": 100, "height": 100,
                    "booleanOperation": "exclude", "children": child_ids,
                    "fills": [{"kind": "solid", "color": "#111111"}]
                }),
            );
            for id in &child_ids {
                nodes.insert(
                    id.clone(),
                    serde_json::json!({
                        "id": id, "kind": "rectangle", "width": 100, "height": 100,
                        "transform": [1, 0, 0, 1, 0, 0],
                        "fills": [{"kind": "solid", "color": "#ff0000"}]
                    }),
                );
            }
            let mut doc: Document = serde_json::from_value(serde_json::json!({
                "schemaVersion": 19, "id": "excl", "name": "excl",
                "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["bool"]}],
                "nodes": nodes
            }))
            .unwrap();
            resolve_cached(&mut doc, false).unwrap();
            let (fill, _) = doc.nodes["bool"].paths().unwrap();
            let area: f64 = fill
                .flatten(Transform::default(), 0.05)
                .unwrap()
                .iter()
                .map(|c| crate::path::area(&c.points).abs())
                .sum();
            if count % 2 == 1 {
                assert!(
                    (area - 10_000.).abs() < 1.0,
                    "odd count={count} identical exclude must preserve shape (area={area})"
                );
            } else {
                assert!(
                    area < 1e-3,
                    "even count={count} identical exclude must cancel (area={area})"
                );
            }
        }
    }

    #[test]
    fn subtract_rectangle_minus_text_uses_font_outline() {
        let mut fonts = Fonts::new();
        fonts
            .load(
                &std::fs::read(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
                ))
                .unwrap(),
            )
            .unwrap();
        let mut doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 16, "id": "glass", "name": "glass",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["sub"]}],
            "nodes": {
                "sub": {"id": "sub", "kind": "vector", "width": 120, "height": 100,
                    "booleanOperation": "subtract", "children": ["plate", "glyph"],
                    "fills": [{"kind": "solid", "color": "#ffffff"}]},
                "plate": {"id": "plate", "kind": "rectangle", "width": 120, "height": 100,
                    "fills": [{"kind": "solid", "color": "#ffffff"}]},
                "glyph": {"id": "glyph", "kind": "text", "text": "$", "fontSize": 64,
                    "width": 80, "height": 80, "transform": [1, 0, 0, 1, 24, 10],
                    "fills": [{"kind": "solid", "color": "#ffffff"}]},
            },
        }))
        .unwrap();
        doc.validate().unwrap();
        resolve_with_fonts(&mut doc, &fonts).unwrap();
        doc.validate().unwrap();
        let out = &doc.nodes["sub"];
        assert!(
            out.network
                .as_ref()
                .is_some_and(|net| !net.edges.is_empty()),
            "text operand must supply glyph geometry to the Boolean"
        );
        let fill = out.paths().unwrap().0;
        let output = fill.flatten(Transform::default(), 0.01).unwrap();
        let glyph = fonts.node_path_shared(&doc.nodes["glyph"]).unwrap();
        let glyph_contours = glyph.flatten(doc.nodes["glyph"].transform, 0.01).unwrap();
        let near = |p: Point, contours: &[crate::path::Contour]| {
            contours.iter().any(|c| {
                c.points
                    .iter()
                    .copied()
                    .zip(c.points.iter().copied().cycle().skip(1))
                    .take(c.points.len())
                    .any(|(a, b)| {
                        let ab = b - a;
                        let d = ab.x * ab.x + ab.y * ab.y;
                        let t = if d == 0. {
                            0.
                        } else {
                            (((p - a).x * ab.x + (p - a).y * ab.y) / d).clamp(0., 1.)
                        };
                        (p - (a + ab * t)).length() <= 0.02
                    })
            })
        };
        let filled = |p: Point, contours: &[crate::path::Contour], evenodd: bool| {
            let w = crate::path::winding(p, contours);
            if evenodd { w.abs() % 2 != 0 } else { w != 0 }
        };
        let (mut removed, mut kept) = (0usize, 0usize);
        for y in 0..50 {
            for x in 0..60 {
                let p = Point::new(x as f64 * 2. + 0.371, y as f64 * 2. + 0.619);
                if near(p, &glyph_contours) || near(p, &output) {
                    continue;
                }
                let expected = !filled(p, &glyph_contours, false);
                let actual = filled(p, &output, out.fill_even_odd());
                assert_eq!(
                    actual, expected,
                    "subtracted text fill at ({}, {})",
                    p.x, p.y
                );
                if expected {
                    kept += 1;
                } else {
                    removed += 1;
                }
            }
        }
        assert!(kept > 100, "rectangle must remain around the glyph");
        assert!(removed > 20, "glyph interior must cut the rectangle");
    }

    #[test]
    fn union_with_nested_vector_group_collects_transformed_descendants() {
        let mut nodes = serde_json::Map::new();
        let direct: Vec<String> = (0..100).map(|i| format!("v{i}")).collect();
        let nested: Vec<String> = (100..116).map(|i| format!("v{i}")).collect();
        let mut group_children = direct.clone();
        group_children.push("sub".into());
        nodes.insert(
            "group".into(),
            serde_json::json!({
                "id": "group", "kind": "group", "width": 160, "height": 140,
                "transform": [1, 0, 0, 1, 5, 7], "children": group_children
            }),
        );
        nodes.insert(
            "sub".into(),
            serde_json::json!({
                "id": "sub", "kind": "group", "width": 160, "height": 140,
                "transform": [1, 0, 0, 1, 2, 3], "children": nested
            }),
        );
        for i in 0..116usize {
            let id = format!("v{i}");
            let x = ((i % 12) * 12) as f64;
            let y = ((i / 12) * 12) as f64;
            nodes.insert(
                id.clone(),
                serde_json::json!({
                    "id": id, "kind": "vector", "width": 8, "height": 8,
                    "transform": [1, 0, 0, 1, x, y],
                    "network": {
                        "vertices": [
                            {"id": "a", "x": 0., "y": 0.},
                            {"id": "b", "x": 8., "y": 0.},
                            {"id": "c", "x": 8., "y": 8.},
                            {"id": "d", "x": 0., "y": 8.}
                        ],
                        "edges": [
                            {"id": "e1", "from": "a", "to": "b"},
                            {"id": "e2", "from": "b", "to": "c"},
                            {"id": "e3", "from": "c", "to": "d"},
                            {"id": "e4", "from": "d", "to": "a"}
                        ],
                        "fillRule": "nonzero"
                    }
                }),
            );
        }
        nodes.insert(
            "union".into(),
            serde_json::json!({
                "id": "union", "kind": "vector", "width": 160, "height": 140,
                "booleanOperation": "union", "children": ["group"],
                "fills": [{"kind": "solid", "color": "#ff0000"}]
            }),
        );
        let mut doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 16, "id": "seal", "name": "seal",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["union"]}],
            "nodes": nodes
        }))
        .unwrap();
        doc.validate().unwrap();
        resolve(&mut doc).unwrap();
        doc.validate().unwrap();
        let out = &doc.nodes["union"];
        assert!(
            out.network
                .as_ref()
                .is_some_and(|net| !net.edges.is_empty()),
            "nested group operands must contribute vector geometry"
        );
        let fill = out.paths().unwrap().0;
        let bounds = crate::bounds::path_bounds(&fill, Transform::default()).unwrap();
        assert!(
            (bounds.x - 5.).abs() < 1e-3,
            "group translation x: {bounds:?}"
        );
        assert!(
            (bounds.y - 7.).abs() < 1e-3,
            "group translation y: {bounds:?}"
        );
        assert!(
            (bounds.x + bounds.width - 147.).abs() < 1e-3,
            "nested group translation x: {bounds:?}"
        );
        assert!(
            (bounds.y + bounds.height - 126.).abs() < 1e-3,
            "nested group translation y: {bounds:?}"
        );
        let area: f64 = fill
            .flatten(Transform::default(), 0.01)
            .unwrap()
            .iter()
            .map(|c| crate::path::area(&c.points).abs())
            .sum();
        assert!(
            (area - 116. * 64.).abs() < 1.,
            "nested vector union area: {area}"
        );
    }

    #[test]
    fn nested_group_subtract_preserves_nonzero_hole_and_transform() {
        let mut doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 16, "id": "ring-group", "name": "ring-group",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["cut"]}],
            "nodes": {
                "cut": {"id": "cut", "kind": "vector", "width": 60, "height": 40,
                    "booleanOperation": "subtract", "children": ["plate", "group"]},
                "plate": {"id": "plate", "kind": "rectangle", "width": 60, "height": 40},
                "group": {"id": "group", "kind": "group", "width": 60, "height": 40,
                    "transform": [1, 0, 0, 1, 5, 5], "children": ["ring", "bar"]},
                "ring": {"id": "ring", "kind": "vector", "width": 20, "height": 20,
                    "network": {
                        "vertices": [
                            {"id": "a", "x": 0., "y": 0.}, {"id": "b", "x": 20., "y": 0.},
                            {"id": "c", "x": 20., "y": 20.}, {"id": "d", "x": 0., "y": 20.},
                            {"id": "e", "x": 6., "y": 6.}, {"id": "f", "x": 6., "y": 14.},
                            {"id": "g", "x": 14., "y": 14.}, {"id": "h", "x": 14., "y": 6.}
                        ],
                        "edges": [
                            {"id": "o1", "from": "a", "to": "b"},
                            {"id": "o2", "from": "b", "to": "c"},
                            {"id": "o3", "from": "c", "to": "d"},
                            {"id": "o4", "from": "d", "to": "a"},
                            {"id": "i1", "from": "e", "to": "f"},
                            {"id": "i2", "from": "f", "to": "g"},
                            {"id": "i3", "from": "g", "to": "h"},
                            {"id": "i4", "from": "h", "to": "e"}
                        ],
                        "fillRule": "nonzero"
                    }},
                "bar": {"id": "bar", "kind": "vector", "width": 10, "height": 10,
                    "transform": [1, 0, 0, 1, 25, 0],
                    "network": {
                        "vertices": [
                            {"id": "a", "x": 0., "y": 0.}, {"id": "b", "x": 10., "y": 0.},
                            {"id": "c", "x": 10., "y": 10.}, {"id": "d", "x": 0., "y": 10.}
                        ],
                        "edges": [
                            {"id": "e1", "from": "a", "to": "b"},
                            {"id": "e2", "from": "b", "to": "c"},
                            {"id": "e3", "from": "c", "to": "d"},
                            {"id": "e4", "from": "d", "to": "a"}
                        ],
                        "fillRule": "nonzero"
                    }}
            }
        }))
        .unwrap();
        doc.validate().unwrap();
        resolve(&mut doc).unwrap();
        doc.validate().unwrap();
        let out = &doc.nodes["cut"];
        let contours = out
            .paths()
            .unwrap()
            .0
            .flatten(Transform::default(), 0.01)
            .unwrap();
        let filled = |x: f64, y: f64| {
            let w = crate::path::winding(Point::new(x, y), &contours);
            if out.fill_even_odd() {
                w.abs() % 2 != 0
            } else {
                w != 0
            }
        };
        assert!(!filled(8., 8.), "nonzero ring band must be subtracted");
        assert!(filled(15., 15.), "the ring's nonzero hole must stay filled");
        assert!(
            !filled(34., 10.),
            "sibling vector with transform must be subtracted"
        );
        assert!(filled(2., 2.) && filled(55., 35.), "plate remainder stays");
    }
}
