//! Authoritative per-side rectangular and container border geometry (Figma
//! Individual Strokes: `[top, right, bottom, left]`).
//!
//! Supported on `rectangle`, `frame`, and `section` nodes (including component
//! masters, component sets, and instances) without an explicit vector network.
//! Produces pre-aligned positive-winding closed contours (with negative-winding
//! inner hole contours where all four sides surround an interior opening) for
//! CPU rasterization, WebGPU coverage, PNG/SVG/PDF export, hit-testing, and
//! outline conversion.

use crate::{
    boolean::{self, Operation},
    math::{Point, Rect, Transform},
    path::{Command, Contour, Path, SmoothCoverageBias},
    scene::{CornerStyle, Document, Node, Stroke},
};

pub const INDIVIDUAL_STROKE_SCHEMA: u32 = 38;

pub fn supports_node_kind(kind: &str) -> bool {
    matches!(kind, "rectangle" | "frame" | "section")
}

pub fn supports_node(node: &Node) -> bool {
    supports_node_kind(&node.kind) && node.network.is_none()
}

pub fn validate_node(node: &Node, schema_version: u32) -> Result<(), String> {
    if schema_version < INDIVIDUAL_STROKE_SCHEMA && node.strokes.iter().any(|s| s.side_weights.is_some()) {
        return Err("Individual stroke weights require document schema 38".into());
    }
    let Some(weights) = node.stroke_weights.as_deref() else {
        return Ok(());
    };
    if schema_version < INDIVIDUAL_STROKE_SCHEMA {
        return Err("Individual stroke weights require document schema 38".into());
    }
    if !supports_node(node) {
        return Err(
            "Individual stroke weights require a rectangle, frame, or section without a vector network"
                .into(),
        );
    }
    if weights
        .iter()
        .any(|w| !w.is_finite() || !(0. ..=10000.).contains(w))
    {
        return Err("Invalid individual stroke weights".into());
    }
    Ok(())
}

pub fn requires_schema38(doc: &Document) -> bool {
    let has_binding = |key: &str| key.starts_with("strokeWeights.");
    let has_sides = |stroke: &Stroke| stroke.side_weights.is_some();
    doc.design_system.as_ref().is_some_and(|system| {
        system.styles.values().any(|style| style.strokes.iter().any(has_sides))
    }) || doc.animations.iter().flat_map(|clip| &clip.tracks)
        .flat_map(|track| &track.keyframes).any(|frame| frame.value.strokes.iter().any(has_sides))
    || doc.nodes.values().any(|node| {
        node.stroke_weights.is_some() || node.strokes.iter().any(has_sides)
            || node.bindings.keys().any(|k| has_binding(k))
            || node.instance.as_ref().is_some_and(|instance| {
                instance.overrides.values().any(|ov| {
                    ov.contains_key("strokeWeights")
                        || ov.get("strokes").and_then(|v| v.as_array())
                            .is_some_and(|items| items.iter().any(|s| s.get("sideWeights").is_some()))
                        || ov
                            .get("bindings")
                            .and_then(|b| b.as_object())
                            .is_some_and(|b| b.keys().any(|k| has_binding(k)))
                })
            })
    })
}

pub fn active_weights(node: &Node) -> Option<[f64; 4]> {
    supports_node(node)
        .then(|| node.stroke_weights.as_deref().copied())
        .flatten()
}

/// A per-border setting takes precedence on rectangular shapes. If a path
/// is edited into a non-rectangle Sketch reverts to the uniform width.
pub fn weights_for(node: &Node, stroke: &Stroke) -> Option<[f64; 4]> {
    if !supports_node(node) {
        return None;
    }
    stroke.side_weights.as_deref().or(node.stroke_weights.as_deref()).copied()
}

pub fn stroke_has_ink(node: &Node, stroke: &Stroke) -> bool {
    if !stroke.visible {
        return false;
    }
    match weights_for(node, stroke) {
        Some(ws) => ws.iter().any(|w| *w > 0.),
        None => stroke.width > 0.,
    }
}

pub fn node_has_visible_stroke(node: &Node) -> bool {
    node.strokes.iter().any(|s| stroke_has_ink(node, s))
}

pub fn node_max_stroke_width(node: &Node, stroke: &Stroke) -> f64 {
    match weights_for(node, stroke) {
        Some(ws) => ws.into_iter().fold(0., f64::max),
        None => crate::stroke::maximum_width(stroke),
    }
}

#[derive(Clone, Debug)]
enum CornerSeg {
    Line(Point, Point),
    Arc {
        center: Point,
        radius: Point,
        start: f64,
        sweep: f64,
    },
    Cubic {
        start_pt: Point,
        c1: Point,
        c2: Point,
        end_pt: Point,
        bias: Option<SmoothCoverageBias>,
    },
}

#[derive(Clone, Debug)]
struct CornerPiece {
    entry: Point,
    exit: Point,
    segs: Vec<CornerSeg>,
}

impl CornerPiece {
    fn sharp(p: Point) -> Self {
        Self {
            entry: p,
            exit: p,
            segs: Vec::new(),
        }
    }

    fn emit_forward(
        &self,
        path: &mut Path,
        biases: &mut Vec<Option<SmoothCoverageBias>>,
        with_bias: bool,
    ) {
        for seg in &self.segs {
            match *seg {
                CornerSeg::Line(_, end) => {
                    path.commands.push(Command::Line(end));
                    biases.push(None);
                }
                CornerSeg::Arc {
                    center,
                    radius,
                    start,
                    sweep,
                    ..
                } => {
                    path.commands.push(Command::Arc {
                        center,
                        radius,
                        start,
                        sweep,
                    });
                    biases.push(None);
                }
                CornerSeg::Cubic {
                    c1, c2, end_pt, bias, ..
                } => {
                    path.commands.push(Command::Cubic(c1, c2, end_pt));
                    biases.push(if with_bias { bias } else { None });
                }
            }
        }
    }

    fn emit_reverse(&self, path: &mut Path, biases: &mut Vec<Option<SmoothCoverageBias>>) {
        for seg in self.segs.iter().rev() {
            match *seg {
                CornerSeg::Line(start, _) => {
                    path.commands.push(Command::Line(start));
                    biases.push(None);
                }
                CornerSeg::Arc {
                    center,
                    radius,
                    start,
                    sweep,
                    ..
                } => {
                    path.commands.push(Command::Arc {
                        center,
                        radius,
                        start: start + sweep,
                        sweep: -sweep,
                    });
                    biases.push(None);
                }
                CornerSeg::Cubic {
                    start_pt, c1, c2, ..
                } => {
                    path.commands.push(Command::Cubic(c2, c1, start_pt));
                    biases.push(None);
                }
            }
        }
    }
}

fn build_box_corners(
    box_rect: [f64; 4],
    corner_radii: [(f64, f64); 4],
    smoothing: f64,
    bevel_sharp: [Option<(Point, Point)>; 4],
    styles: [Option<CornerStyle>; 4],
) -> [CornerPiece; 4] {
    let [x0, y0, x1, y1] = box_rect;
    let bw = (x1 - x0).max(0.);
    let bh = (y1 - y0).max(0.);

    // Fit horizontal and vertical corner radii independently so adjacent
    // elliptical corners never cross on narrow boxes.
    let mut fitted = [(0., 0.); 4];
    for i in 0..4 {
        let (rx, ry) = corner_radii[i];
        let rx = rx.max(0.);
        let ry = ry.max(0.);
        if rx <= 1e-9 || ry <= 1e-9 || bw <= 1e-9 || bh <= 1e-9 {
            fitted[i] = (0., 0.);
            continue;
        }
        let h_other = match i {
            0 => 1,
            1 => 0,
            2 => 3,
            _ => 2,
        };
        let v_other = 3 - i;
        let other_rx = corner_radii[h_other].0.max(0.);
        let other_ry = corner_radii[v_other].1.max(0.);
        let limit_x = bw * rx / (rx + other_rx);
        let limit_y = bh * ry / (ry + other_ry);
        let scale = (limit_x / rx).min(limit_y / ry).min(1.);
        fitted[i] = (rx * scale, ry * scale);
    }

    std::array::from_fn(|i| {
        let style = styles[i];
        let (rx, ry) = fitted[i];
        let sharp_pt = match i {
            0 => Point::new(x0, y0),
            1 => Point::new(x1, y0),
            2 => Point::new(x1, y1),
            _ => Point::new(x0, y1),
        };
        if rx <= 1e-9 || ry <= 1e-9 {
            if let Some((a, b)) = bevel_sharp[i] {
                if (a - b).length() > 1e-9 {
                    return CornerPiece {
                        entry: a,
                        exit: b,
                        segs: vec![CornerSeg::Line(a, b)],
                    };
                }
            }
            return CornerPiece::sharp(sharp_pt);
        }

        if smoothing <= 0. || style.is_some() {
            let (entry, exit, center) = match i {
                0 => (
                    Point::new(x0, y0 + ry),
                    Point::new(x0 + rx, y0),
                    Point::new(x0 + rx, y0 + ry),
                ),
                1 => (
                    Point::new(x1 - rx, y0),
                    Point::new(x1, y0 + ry),
                    Point::new(x1 - rx, y0 + ry),
                ),
                2 => (
                    Point::new(x1, y1 - ry),
                    Point::new(x1 - rx, y1),
                    Point::new(x1 - rx, y1 - ry),
                ),
                _ => (
                    Point::new(x0 + rx, y1),
                    Point::new(x0, y1 - ry),
                    Point::new(x0 + rx, y1 - ry),
                ),
            };
            let start = std::f64::consts::PI + i as f64 * std::f64::consts::FRAC_PI_2;
            let sweep = std::f64::consts::FRAC_PI_2;
            let radius = Point::new(rx, ry);
            let segs = match style {
                Some(CornerStyle::Angled) => vec![CornerSeg::Line(entry, exit)],
                Some(CornerStyle::InsideSquare) => vec![
                    CornerSeg::Line(entry, center), CornerSeg::Line(center, exit),
                ],
                Some(CornerStyle::InsideArc) => vec![CornerSeg::Arc {
                    center: sharp_pt, radius, start: start - sweep, sweep: -sweep,
                }],
                None => vec![CornerSeg::Arc { center, radius, start, sweep }],
            };
            return CornerPiece { entry, exit, segs };
        }

        // Smooth corner construction matching `crate::rounded::rectangle`
        // generalized cleanly to (rx, ry). When rx == ry, coordinates and
        // coverage bias are bit-identical to `rounded::rectangle`.
        let h_other = match i {
            0 => 1,
            1 => 0,
            2 => 3,
            _ => 2,
        };
        let v_other = 3 - i;
        let limit_factor_x = bw / (rx + fitted[h_other].0).max(1e-12);
        let limit_factor_y = bh / (ry + fitted[v_other].1).max(1e-12);
        let limit_factor = limit_factor_x.min(limit_factor_y);
        let s = smoothing.clamp(0., 1.).min((limit_factor - 1.).max(0.));
        let consumed = 1. + s;
        let theta = s * std::f64::consts::FRAC_PI_4;
        let (sin, cos) = theta.sin_cos();
        let d = sin * sin / (1. + cos);
        let c = sin * cos / (1. + cos);
        let end = 1. - sin;
        let b = (consumed - end - c) / 3.;
        let a = 2. * b;
        let k = 4. / 3. * ((std::f64::consts::FRAC_PI_2 - 2. * theta) / 4.).tan();
        let unit = [
            Point::new(0., consumed),
            Point::new(0., consumed - a),
            Point::new(0., end + c),
            Point::new(d, end),
            Point::new(d + k * sin, end - k * cos),
            Point::new(end - k * cos, d + k * sin),
            Point::new(end, d),
            Point::new(end + c, 0.),
            Point::new(consumed - a, 0.),
            Point::new(consumed, 0.),
        ];
        let map_pt = |u: Point| match i {
            0 => Point::new(x0 + u.x * rx, y0 + u.y * ry),
            1 => Point::new(x1 - u.y * rx, y0 + u.x * ry),
            2 => Point::new(x1 - u.x * rx, y1 - u.y * ry),
            _ => Point::new(x0 + u.y * rx, y1 - u.x * ry),
        };
        let p = unit.map(map_pt);
        let mut segs = Vec::with_capacity(3);
        let mut prev = p[0];
        if s > 0. {
            segs.push(CornerSeg::Cubic {
                start_pt: prev,
                c1: p[1],
                c2: p[2],
                end_pt: p[3],
                bias: Some(SmoothCoverageBias::Shoulder(s)),
            });
            prev = p[3];
        }
        if s < 1. {
            segs.push(CornerSeg::Cubic {
                start_pt: prev,
                c1: p[4],
                c2: p[5],
                end_pt: p[6],
                bias: Some(SmoothCoverageBias::Arc(s)),
            });
            prev = p[6];
        }
        if s > 0. {
            segs.push(CornerSeg::Cubic {
                start_pt: prev,
                c1: p[7],
                c2: p[8],
                end_pt: p[9],
                bias: Some(SmoothCoverageBias::Shoulder(s)),
            });
        }
        CornerPiece {
            entry: p[0],
            exit: p[9],
            segs,
        }
    })
}

pub(crate) fn cut_corner_path(w: f64, h: f64, radii: [f64; 4],
    styles: [Option<CornerStyle>; 4], smoothing: f64) -> Path {
    let corners = build_box_corners([0., 0., w, h], radii.map(|r| (r,r)), smoothing, [None; 4], styles);
    let mut path = Path::default();
    let mut bias = Vec::new();
    path.commands.push(Command::Move(corners[0].entry));
    for (i, corner) in corners.iter().enumerate() {
        if i != 0 { push_line_if_distinct(&mut path, &mut bias, corners[i-1].exit, corner.entry); }
        corner.emit_forward(&mut path, &mut bias, false);
    }
    path.commands.push(Command::Close);
    path
}

fn push_line_if_distinct(
    path: &mut Path,
    biases: &mut Vec<Option<SmoothCoverageBias>>,
    from: Point,
    to: Point,
) {
    if (to - from).length() > 1e-10 {
        path.commands.push(Command::Line(to));
        biases.push(None);
    }
}

/// Construct the exact vector `Path` for a solid individual-stroke band on a
/// rectangular/container box `(width, height)` with corner `radii` and
/// `smoothing`.
pub fn band_path(
    width: f64,
    height: f64,
    radii: [f64; 4],
    smoothing: f64,
    weights: [f64; 4],
    align: &str,
    join: &str,
    dilation: f64,
) -> Path {
    styled_band_path(width, height, radii, smoothing, weights, align, join, dilation, None)
}

pub(crate) fn styled_band_path(
    width: f64, height: f64, radii: [f64;4], smoothing: f64, weights: [f64;4],
    align: &str, join: &str, dilation: f64, style: Option<CornerStyle>,
) -> Path {
    if width <= 0. || height <= 0. {
        return Path::default();
    }
    let active = weights.map(|w| w > 0.);
    if !active.iter().any(|&a| a) {
        return Path::default();
    }
    let dil = dilation.max(0.);
    let mut out = [0.; 4];
    let mut inn = [0.; 4];
    for side in 0..4 {
        let w = weights[side].max(0.);
        if w <= 0. {
            continue;
        }
        match align {
            "inside" => {
                out[side] = dil;
                inn[side] = w + dil;
            }
            "outside" => {
                out[side] = w + dil;
                inn[side] = dil;
            }
            _ => {
                out[side] = w * 0.5 + dil;
                inn[side] = w * 0.5 + dil;
            }
        }
    }

    let out_box = [
        -out[3],
        -out[0],
        width + out[1],
        height + out[2],
    ];
    let in_box = [
        inn[3],
        inn[0],
        width - inn[1],
        height - inn[2],
    ];

    let base_r = crate::rounded::fitted_radii(width, height, radii);
    let corner_sides: [(usize, usize); 4] = [
        (0, 3), // TL: Top, Left
        (0, 1), // TR: Top, Right
        (2, 1), // BR: Bottom, Right
        (2, 3), // BL: Bottom, Left
    ];

    let mut out_radii = [(0., 0.); 4];
    let mut bevel_sharp: [Option<(Point, Point)>; 4] = [None, None, None, None];
    for c in 0..4 {
        let (h_side, v_side) = corner_sides[c];
        let oy = out[h_side];
        let ox = out[v_side];
        if base_r[c] > 0. {
            out_radii[c] = (base_r[c] + ox, base_r[c] + oy);
        } else if ox > 0. && oy > 0. {
            if join == "round" {
                out_radii[c] = (ox, oy);
            } else if join == "bevel" {
                let pts = match c {
                    0 => (Point::new(out_box[0], 0.), Point::new(0., out_box[1])),
                    1 => (Point::new(width, out_box[1]), Point::new(out_box[2], 0.)),
                    2 => (
                        Point::new(out_box[2], height),
                        Point::new(width, out_box[3]),
                    ),
                    _ => (
                        Point::new(0., out_box[3]),
                        Point::new(out_box[0], height),
                    ),
                };
                bevel_sharp[c] = Some(pts);
            }
        }
    }

    let outer = build_box_corners(out_box, out_radii, smoothing, bevel_sharp, [style; 4]);
    let outer_matches_fill = align == "inside" && dil == 0. && smoothing > 0.;

    // When the inner opening collapses along either axis, the entire outer
    // silhouette is covered by border ink.
    if in_box[0] >= in_box[2] - 1e-9 || in_box[1] >= in_box[3] - 1e-9 {
        let mut path = Path::default();
        let mut biases = Vec::new();
        for (idx, corner) in outer.iter().enumerate() {
            if idx == 0 {
                path.commands.push(Command::Move(corner.entry));
                biases.push(None);
            } else {
                push_line_if_distinct(&mut path, &mut biases, outer[idx - 1].exit, corner.entry);
            }
            corner.emit_forward(&mut path, &mut biases, outer_matches_fill);
        }
        path.commands.push(Command::Close);
        biases.push(None);
        if outer_matches_fill && biases.iter().any(Option::is_some) {
            path.coverage_bias = biases;
            path.coverage_center = Some(Point::new(width * 0.5, height * 0.5));
        }
        return path;
    }

    let in_radii: [(f64, f64); 4] = std::array::from_fn(|c| {
        let (h_side, v_side) = corner_sides[c];
        let rx = (base_r[c] - inn[v_side]).max(0.);
        let ry = (base_r[c] - inn[h_side]).max(0.);
        if rx <= 1e-9 || ry <= 1e-9 {
            (0., 0.)
        } else {
            (rx, ry)
        }
    });
    let inner = build_box_corners(in_box, in_radii, smoothing, [None; 4], [style; 4]);

    let mut path = Path::default();
    let mut biases = Vec::new();

    if active == [true, true, true, true] {
        for (idx, corner) in outer.iter().enumerate() {
            if idx == 0 {
                path.commands.push(Command::Move(corner.entry));
                biases.push(None);
            } else {
                push_line_if_distinct(&mut path, &mut biases, outer[idx - 1].exit, corner.entry);
            }
            corner.emit_forward(&mut path, &mut biases, outer_matches_fill);
        }
        path.commands.push(Command::Close);
        biases.push(None);

        // Inner contour in opposite (CCW) order: 0.exit -> 0.rev -> 3.exit -> 3.rev -> 2.exit -> 2.rev -> 1.exit -> 1.rev -> Close
        path.commands.push(Command::Move(inner[0].exit));
        biases.push(None);
        inner[0].emit_reverse(&mut path, &mut biases);
        for &prev_c in &[3usize, 2, 1] {
            let from = inner[(prev_c + 1) % 4].entry;
            push_line_if_distinct(&mut path, &mut biases, from, inner[prev_c].exit);
            inner[prev_c].emit_reverse(&mut path, &mut biases);
        }
        path.commands.push(Command::Close);
        biases.push(None);

        if outer_matches_fill && biases.iter().any(Option::is_some) {
            path.coverage_bias = biases;
            path.coverage_center = Some(Point::new(width * 0.5, height * 0.5));
        }
        return path;
    }

    // 1, 2, or 3 active sides: emit one closed simple contour per maximal
    // contiguous active edge run around [Top=0, Right=1, Bottom=2, Left=3],
    // free of zero-width coincident edges on inactive sides.
    for start_edge in 0..4 {
        if !active[start_edge] || active[(start_edge + 3) % 4] {
            continue;
        }
        let mut edges = Vec::with_capacity(3);
        let mut e = start_edge;
        while active[e] && edges.len() < 4 {
            edges.push(e);
            e = (e + 1) % 4;
        }
        let first_corner = edges[0];
        let last_corner = (*edges.last().expect("nonempty run") + 1) % 4;

        path.commands.push(Command::Move(outer[first_corner].entry));
        biases.push(None);
        outer[first_corner].emit_forward(&mut path, &mut biases, outer_matches_fill);

        let mut prev_c = first_corner;
        for &edge in &edges {
            let next_c = (edge + 1) % 4;
            push_line_if_distinct(&mut path, &mut biases, outer[prev_c].exit, outer[next_c].entry);
            outer[next_c].emit_forward(&mut path, &mut biases, outer_matches_fill);
            prev_c = next_c;
        }

        // Cross from outer end cap to inner end cap, then walk inner corners in reverse.
        push_line_if_distinct(
            &mut path,
            &mut biases,
            outer[last_corner].exit,
            inner[last_corner].exit,
        );
        inner[last_corner].emit_reverse(&mut path, &mut biases);

        let mut cur_c = last_corner;
        for &edge in edges.iter().rev() {
            let prev_in_c = edge;
            push_line_if_distinct(
                &mut path,
                &mut biases,
                inner[cur_c].entry,
                inner[prev_in_c].exit,
            );
            inner[prev_in_c].emit_reverse(&mut path, &mut biases);
            cur_c = prev_in_c;
        }

        path.commands.push(Command::Close);
        biases.push(None);
    }

    if outer_matches_fill && biases.iter().any(Option::is_some) {
        path.coverage_bias = biases;
        path.coverage_center = Some(Point::new(width * 0.5, height * 0.5));
    }
    path
}

fn dashed_band_contours(
    width: f64,
    height: f64,
    radii: [f64; 4],
    smoothing: f64,
    weights: [f64; 4],
    stroke: &Stroke,
    tolerance: f64,
    dilation: f64,
    band: Vec<Contour>,
    style: Option<CornerStyle>,
) -> Result<Vec<Contour>, String> {
    if band.is_empty() {
        return Ok(Vec::new());
    }
    let active = weights.map(|w| w > 0.);
    let max_w = weights.into_iter().fold(0., f64::max);
    let mid_shift: [f64; 4] = std::array::from_fn(|side| {
        let w = weights[side].max(0.);
        match stroke.align.as_str() {
            "inside" => -w * 0.5,
            "outside" => w * 0.5,
            _ => 0.,
        }
    });
    let mid_box = [
        -mid_shift[3],
        -mid_shift[0],
        width + mid_shift[1],
        height + mid_shift[2],
    ];
    let base_r = crate::rounded::fitted_radii(width, height, radii);
    let corner_sides: [(usize, usize); 4] = [(0, 3), (0, 1), (2, 1), (2, 3)];
    let mid_radii: [(f64, f64); 4] = std::array::from_fn(|c| {
        let (h_side, v_side) = corner_sides[c];
        (
            (base_r[c] + mid_shift[v_side]).max(0.),
            (base_r[c] + mid_shift[h_side]).max(0.),
        )
    });
    let mid_corners = build_box_corners(mid_box, mid_radii, smoothing, [None; 4], [style; 4]);

    let mut guide = Path::default();
    let mut dummy = Vec::new();
    if active == [true, true, true, true] {
        for (idx, corner) in mid_corners.iter().enumerate() {
            if idx == 0 {
                guide.commands.push(Command::Move(corner.entry));
            } else {
                push_line_if_distinct(&mut guide, &mut dummy, mid_corners[idx - 1].exit, corner.entry);
            }
            corner.emit_forward(&mut guide, &mut dummy, false);
        }
        guide.commands.push(Command::Close);
    } else {
        for start_edge in 0..4 {
            if !active[start_edge] || active[(start_edge + 3) % 4] {
                continue;
            }
            let mut edges = Vec::with_capacity(3);
            let mut e = start_edge;
            while active[e] && edges.len() < 4 {
                edges.push(e);
                e = (e + 1) % 4;
            }
            let first_c = edges[0];
            guide.commands.push(Command::Move(mid_corners[first_c].entry));
            mid_corners[first_c].emit_forward(&mut guide, &mut dummy, false);
            let mut prev_c = first_c;
            for &edge in &edges {
                let next_c = (edge + 1) % 4;
                push_line_if_distinct(
                    &mut guide,
                    &mut dummy,
                    mid_corners[prev_c].exit,
                    mid_corners[next_c].entry,
                );
                mid_corners[next_c].emit_forward(&mut guide, &mut dummy, false);
                prev_c = next_c;
            }
        }
    }

    let flat_guide = guide.flatten(Transform::default(), tolerance.clamp(1e-4, 1.))?;
    let mut carrier = stroke.clone();
    carrier.align = "center".into();
    carrier.width = (max_w * 2. + 2.).min(10000.);
    carrier.width_profile.clear();
    carrier.start_marker = crate::stroke::Marker::None;
    carrier.end_marker = crate::stroke::Marker::None;
    let dash_mask = crate::stroke::expand(&flat_guide, &carrier, tolerance.max(1e-4), dilation)?;
    if dash_mask.is_empty() {
        return Ok(Vec::new());
    }
    let mask_union = boolean::boolean(
        &dash_mask.into_iter().map(|c| vec![c]).collect::<Vec<_>>(),
        Operation::Union,
    )?;
    boolean::boolean_with_rules(&[band, mask_union], Operation::Intersect, &[false, false])
}

/// Expand a node's individual stroke in local design coordinates when
/// `node` owns active `stroke_weights`. Returns `Ok(None)` for nodes using
/// standard uniform `stroke.width`.
pub fn expand_node_stroke(
    node: &Node,
    stroke: &Stroke,
    tolerance: f64,
    dilation: f64,
) -> Result<Option<Vec<Contour>>, String> {
    let Some(weights) = weights_for(node, stroke) else {
        return Ok(None);
    };
    crate::stroke::validate(stroke)?;
    if !tolerance.is_finite()
        || tolerance <= 0.
        || !dilation.is_finite()
        || !(0. ..=1000.).contains(&dilation)
    {
        return Err("Invalid stroke expansion tolerance".into());
    }
    let path = styled_band_path(
        node.width,
        node.height,
        node.radii,
        node.smoothing,
        weights,
        &stroke.align,
        &stroke.join,
        dilation,
        node.corner_style,
    );
    if path.commands.is_empty() {
        return Ok(Some(Vec::new()));
    }
    let contours = path.flatten(Transform::default(), tolerance)?;
    let pattern = crate::stroke::pattern(&stroke.dash)?;
    if pattern.is_empty() {
        return Ok(Some(contours));
    }
    Ok(Some(dashed_band_contours(
        node.width,
        node.height,
        node.radii,
        node.smoothing,
        weights,
        stroke,
        tolerance,
        dilation,
        contours, node.corner_style,
    )?))
}

/// Device-space contour preparation for `geometry_snapshot::prepare_node_geometry_supported`.
pub(crate) fn device_outline(
    node: &Node, s: &Stroke, matrix: Transform, scale: f64, compatible: bool,
    weights: [f64; 4],
) -> Result<Vec<Contour>, String> {
    if crate::stroke::pattern(&s.dash)?.is_empty() {
        let path = styled_band_path(
            node.width, node.height, node.radii, node.smoothing, weights, &s.align, &s.join, 0., node.corner_style,
        );
        let guard = Rect::new(-16_000_000, -16_000_000, 32_000_000, 32_000_000);
        let tolerance = if compatible { 0.0001220703125 } else { 0.015625 };
        return path.flatten_for_fill(matrix, tolerance, guard, compatible);
    }
    let local_tol = (0.0625 / scale.max(1e-6)).clamp(1e-4, 1.);
    let mut local = expand_node_stroke(node, s, local_tol, 0.)?.unwrap_or_default();
    for c in &mut local {
        for p in &mut c.points {
            *p = matrix.point(*p);
        }
    }
    Ok(local)
}

/// Device-space guarded outline for `hit_test_device` so extreme-zoom clicks on
/// rounded individual-stroke rectangles never flatten distant corners at full density.
pub(crate) fn device_hit_outline(
    node: &Node,
    stroke: &Stroke,
    point: Point,
    matrix: Transform,
    tolerance: f64,
    device_error: f64,
    local_error: f64,
) -> Result<Option<Vec<Contour>>, String> {
    let Some(weights) = weights_for(node, stroke) else {
        return Ok(None);
    };
    crate::stroke::validate(stroke)?;
    if crate::stroke::pattern(&stroke.dash)?.is_empty() {
        let path = styled_band_path(
            node.width,
            node.height,
            node.radii,
            node.smoothing,
            weights,
            &stroke.align,
            &stroke.join,
            0.,
            node.corner_style,
        );
        if path.commands.is_empty() {
            return Ok(Some(Vec::new()));
        }
        let pad = Point::new(tolerance + device_error, tolerance + device_error);
        let contours = path.flatten_for_box(matrix, device_error, point - pad, point + pad)?;
        return Ok(Some(contours));
    }
    let Some(mut outline) = expand_node_stroke(node, stroke, local_error, 0.)? else {
        return Ok(None);
    };
    for contour in &mut outline {
        for p in &mut contour.points {
            *p = matrix.point(*p);
        }
    }
    Ok(Some(outline))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::path::{area, winding};

    #[test]
    fn bottom_only_1px_unrounded_divider_emits_exact_horizontal_band() {
        let p_in = band_path(200., 48., [0.; 4], 0., [0., 0., 1., 0.], "inside", "miter", 0.);
        let cs_in = p_in.flatten(Transform::default(), 0.01).unwrap();
        assert_eq!(cs_in.len(), 1);
        assert_eq!(cs_in[0].points.len(), 4);
        assert!((area(&cs_in[0].points) - 200.).abs() < 1e-9);
        assert_eq!(winding(Point::new(100., 47.5), &cs_in), 1);
        assert_eq!(winding(Point::new(100., 46.5), &cs_in), 0);
        assert_eq!(winding(Point::new(100., 0.5), &cs_in), 0);
        assert_eq!(winding(Point::new(0.5, 24.), &cs_in), 0);
        assert_eq!(winding(Point::new(199.5, 24.), &cs_in), 0);

        let p_out = band_path(200., 48., [0.; 4], 0., [0., 0., 1., 0.], "outside", "miter", 0.);
        let cs_out = p_out.flatten(Transform::default(), 0.01).unwrap();
        assert_eq!(cs_out.len(), 1);
        assert_eq!(cs_out[0].points.len(), 4);
        assert!((area(&cs_out[0].points) - 200.).abs() < 1e-9);
        assert_eq!(winding(Point::new(100., 48.5), &cs_out), 1);
        assert_eq!(winding(Point::new(100., 47.5), &cs_out), 0);

        let p_ctr = band_path(200., 48., [0.; 4], 0., [0., 0., 1., 0.], "center", "miter", 0.);
        let cs_ctr = p_ctr.flatten(Transform::default(), 0.01).unwrap();
        assert_eq!(cs_ctr.len(), 1);
        assert_eq!(cs_ctr[0].points.len(), 4);
        assert!((area(&cs_ctr[0].points) - 200.).abs() < 1e-9);
        assert_eq!(winding(Point::new(100., 48.0), &cs_ctr), 1);
        assert_eq!(winding(Point::new(100., 47.0), &cs_ctr), 0);
        assert_eq!(winding(Point::new(100., 49.0), &cs_ctr), 0);
    }

    #[test]
    fn custom_four_side_rounded_ring_respects_inside_center_and_outside() {
        let weights = [2., 6., 10., 4.];
        let radii = [12., 12., 12., 12.];
        for (align, top_hit, right_hit, bottom_hit, left_hit, center_miss) in [
            (
                "inside",
                Point::new(50., 1.),
                Point::new(97., 40.),
                Point::new(50., 75.),
                Point::new(2., 40.),
                Point::new(50., 40.),
            ),
            (
                "center",
                Point::new(50., 0.),
                Point::new(100., 40.),
                Point::new(50., 80.),
                Point::new(0., 40.),
                Point::new(50., 40.),
            ),
            (
                "outside",
                Point::new(50., -1.),
                Point::new(103., 40.),
                Point::new(50., 85.),
                Point::new(-2., 40.),
                Point::new(50., 40.),
            ),
        ] {
            let p = band_path(100., 80., radii, 0.6, weights, align, "round", 0.);
            let cs = p.flatten(Transform::default(), 0.02).unwrap();
            assert_eq!(cs.len(), 2, "expected outer + inner hole for {align}");
            assert!(area(&cs[0].points) > 0.);
            assert!(area(&cs[1].points) < 0.);
            assert_eq!(winding(top_hit, &cs), 1, "{align} top");
            assert_eq!(winding(right_hit, &cs), 1, "{align} right");
            assert_eq!(winding(bottom_hit, &cs), 1, "{align} bottom");
            assert_eq!(winding(left_hit, &cs), 1, "{align} left");
            assert_eq!(winding(center_miss, &cs), 0, "{align} interior");
        }
    }

    #[test]
    fn all_zero_weights_emit_empty_path() {
        let p = band_path(100., 80., [8.; 4], 0., [0., 0., 0., 0.], "inside", "miter", 0.);
        assert!(p.commands.is_empty());
    }
}
