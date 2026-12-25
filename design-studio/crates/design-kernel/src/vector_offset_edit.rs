use crate::{
    boolean::{Operation, boolean_with_rules},
    bounds::{Bounds, paths_bounds},
    math::{Point, Transform},
    path::{Command, Contour, Path},
    scene::Node,
    stroke::outline,
    vector_geometry::VectorGeometry,
};
use serde::Serialize;

#[cfg_attr(not(any(target_arch = "wasm32", test)), allow(dead_code))]
#[derive(Serialize)]
pub(crate) struct PreparedOffset {
    bounds: Bounds,
    geometry: VectorGeometry,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OffsetJoin {
    Round,
    Square,
    #[cfg(target_arch = "wasm32")]
    Miter,
    Bevel,
}

impl OffsetJoin {
    #[cfg(target_arch = "wasm32")]
    pub(crate) fn parse(value: &str) -> Result<Self, String> {
        match value {
            "round" => Ok(Self::Round),
            "square" => Ok(Self::Square),
            "miter" => Ok(Self::Miter),
            "bevel" => Ok(Self::Bevel),
            _ => Err("Invalid path offset join".into()),
        }
    }

    fn mitered(self) -> bool {
        #[cfg(target_arch = "wasm32")]
        {
            matches!(self, Self::Square | Self::Miter)
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            matches!(self, Self::Square)
        }
    }
}

/// Offset open contours along their unit normal while keeping them open paths
/// (never collapsing a 2-vertex line into a closed capsule). Exterior corners
/// join with a round arc, miter, square (miter-compatible legacy alias), or
/// bevel; interior corners trim to their offset-line intersection when valid.
pub(crate) fn offset_open_contours(
    lines: &[Contour],
    amount: f64,
    join: OffsetJoin,
    tolerance: f64,
) -> Result<Path, String> {
    if amount < 0. {
        return Err("Open paths require a positive offset".into());
    }
    let mut path = Path::default();
    let miter_limit = 4.0;
    for contour in lines {
        let mut pts = contour.points.clone();
        pts.dedup_by(|a, b| (*a - *b).length() < 1e-10);
        if pts.len() < 2 {
            continue;
        }
        struct Seg {
            a: Point,
            b: Point,
            u: Point,
            len: f64,
        }
        let mut segs: Vec<Seg> = Vec::with_capacity(pts.len() - 1);
        for pair in pts.windows(2) {
            let d = pair[1] - pair[0];
            let len = d.length();
            if len < 1e-10 {
                continue;
            }
            let u = d * (1. / len);
            let n = u.normal();
            segs.push(Seg {
                a: pair[0] + n * amount,
                b: pair[1] + n * amount,
                u,
                len,
            });
        }
        if segs.is_empty() {
            continue;
        }
        let mut out = Vec::with_capacity(segs.len() * 2 + 2);
        out.push(segs[0].a);
        for i in 1..segs.len() {
            let prev = &segs[i - 1];
            let next = &segs[i];
            let pivot = pts[i];
            let cross = prev.u.cross(next.u);
            let dot = prev.u.dot(next.u);
            if cross.abs() < 1e-9 && dot > 0. {
                out.push((prev.b + next.a) * 0.5);
                continue;
            }
            if cross.abs() < 1e-9 && dot < 0. {
                // 180-degree reversal: cap around pivot.
                if join.mitered() {
                    let ext = prev.u * amount.abs();
                    out.push(prev.b + ext);
                    out.push(next.a + ext);
                } else if join == OffsetJoin::Round {
                    let r = amount.abs();
                    let start_angle = (prev.b.y - pivot.y).atan2(prev.b.x - pivot.x);
                    let sweep = if amount >= 0. {
                        -std::f64::consts::PI
                    } else {
                        std::f64::consts::PI
                    };
                    let steps = (((r * sweep.abs()) / tolerance.max(1e-4)).sqrt().ceil() as usize)
                        .clamp(2, 64);
                    out.push(prev.b);
                    for s in 1..steps {
                        let a = start_angle + sweep * (s as f64 / steps as f64);
                        out.push(pivot + Point::new(a.cos(), a.sin()) * r);
                    }
                    out.push(next.a);
                } else {
                    out.push(prev.b);
                    out.push(next.a);
                }
                continue;
            }
            let diff = next.a - prev.b;
            let t = diff.cross(next.u) / cross;
            let s = diff.cross(prev.u) / cross;
            if cross * amount < 0. {
                // Exterior (convex) corner on the offset side.
                if join.mitered() {
                    let inter = prev.b + prev.u * t;
                    if t >= 0.
                        && s <= 0.
                        && inter.finite()
                        && (inter - pivot).length() <= amount.abs() * miter_limit
                    {
                        out.push(inter);
                    } else {
                        out.push(prev.b);
                        out.push(next.a);
                    }
                } else if join == OffsetJoin::Round {
                    let r = amount.abs();
                    let start_angle = (prev.b.y - pivot.y).atan2(prev.b.x - pivot.x);
                    let sweep = cross.atan2(dot);
                    let sagitta_steps = if r > 1e-9 && sweep.abs() > 1e-6 {
                        let cos_half = (1. - tolerance / r).clamp(-1., 1.);
                        let max_step = (2. * cos_half.acos()).max(1e-3);
                        (sweep.abs() / max_step).ceil() as usize
                    } else {
                        1
                    };
                    let steps = sagitta_steps.clamp(1, 64);
                    out.push(prev.b);
                    for step in 1..steps {
                        let a = start_angle + sweep * (step as f64 / steps as f64);
                        out.push(pivot + Point::new(a.cos(), a.sin()) * r);
                    }
                    out.push(next.a);
                } else {
                    out.push(prev.b);
                    out.push(next.a);
                }
            } else {
                // Interior (concave) corner on the offset side.
                let inter = prev.b + prev.u * t;
                if t <= 0.
                    && s >= 0.
                    && -t <= prev.len + 1e-6
                    && s <= next.len + 1e-6
                    && inter.finite()
                {
                    out.push(inter);
                } else {
                    out.push(prev.b);
                    out.push(next.a);
                }
            }
        }
        out.push(segs[segs.len() - 1].b);
        out.dedup_by(|a, b| (*a - *b).length() < 1e-9);
        if out.len() >= 2 {
            path.commands.push(Command::Move(out[0]));
            for &p in &out[1..] {
                path.commands.push(Command::Line(p));
            }
        }
    }
    Ok(path)
}

#[cfg_attr(not(any(target_arch = "wasm32", test)), allow(dead_code))]
fn joined_paths(source: &Node, amount: f64, join: OffsetJoin) -> Result<(Path, Path), String> {
    const TOLERANCE: f64 = 0.005;
    let (fill, stroke) = source.paths()?;
    let contours = fill.flatten(Transform::default(), TOLERANCE)?;
    let lines = stroke.flatten(Transform::default(), TOLERANCE)?;
    if contours.is_empty() {
        let open = offset_open_contours(&lines, amount, join, TOLERANCE)?;
        return Ok((Path::default(), open));
    }
    let stroke_join = if join == OffsetJoin::Bevel {
        "bevel"
    } else {
        "miter"
    };
    let outline = outline(&lines, amount.abs() * 2., "square", stroke_join, TOLERANCE)?;
    let operation = if amount > 0. {
        Operation::Union
    } else {
        Operation::Subtract
    };
    let offset_contours = boolean_with_rules(
        &[contours, outline],
        operation,
        &[source.fill_even_odd(), false],
    )?;
    let mut path = Path::default();
    for contour in offset_contours {
        path.commands
            .extend(Path::polygon(&contour.points, true).commands);
    }
    Ok((path.clone(), path))
}

#[cfg_attr(not(any(target_arch = "wasm32", test)), allow(dead_code))]
pub(crate) fn prepare_join(
    source: &Node,
    amount: f64,
    join: OffsetJoin,
) -> Result<PreparedOffset, String> {
    if !amount.is_finite() || amount == 0. || amount.abs() > 10000. {
        return Err("Invalid path offset".into());
    }
    if source.vector_brush.is_some()
        || source.dynamic_stroke.is_some()
        || !source.children.is_empty()
    {
        return Err("Offset requires independent path geometry".into());
    }
    let mut probe = source.clone();
    probe.path_offset = 0.;
    let (mut fill, mut stroke) = match join {
        OffsetJoin::Round => {
            // Use the existing round offset geometry and its export tolerances.
            probe.path_offset = amount;
            probe.paths()?
        }
        OffsetJoin::Square | OffsetJoin::Bevel => joined_paths(&probe, amount, join)?,
        #[cfg(target_arch = "wasm32")]
        OffsetJoin::Miter => joined_paths(&probe, amount, join)?,
    };
    let is_open = fill.commands.is_empty();
    let bounds = paths_bounds(&fill, &stroke, Transform::default())
        .filter(|bounds| {
            if is_open {
                bounds.width > 0. || bounds.height > 0.
            } else {
                bounds.width > 0. && bounds.height > 0.
            }
        })
        .ok_or("Offset leaves no path")?;
    for path in [&mut fill, &mut stroke] {
        for command in &mut path.commands {
            match command {
                Command::Move(point) | Command::Line(point) => {
                    point.x -= bounds.x;
                    point.y -= bounds.y;
                }
                Command::Close => {}
                _ => return Err("Unexpected offset geometry".into()),
            }
        }
    }
    let rule = if probe.fill_even_odd() {
        "evenodd"
    } else {
        "nonzero"
    };
    Ok(PreparedOffset {
        bounds,
        geometry: VectorGeometry::from_paths(&fill, &stroke, rule)?,
    })
}

#[cfg_attr(not(any(target_arch = "wasm32", test)), allow(dead_code))]
pub(crate) fn prepare(source: &Node, amount: f64, square: bool) -> Result<PreparedOffset, String> {
    prepare_join(
        source,
        amount,
        if square {
            OffsetJoin::Square
        } else {
            OffsetJoin::Round
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_offset_joins_fit_the_rectangle_and_only_round_adds_arc_samples() {
        let mut source = crate::facet::sample_node("offset", "rectangle");
        source.width = 100.;
        source.height = 90.;
        let round = prepare(&source, 5., false).unwrap();
        let square = prepare(&source, 5., true).unwrap();
        assert!(round.geometry.fill.len() > square.geometry.fill.len());
        for result in [round, square] {
            let Bounds {
                x,
                y,
                width,
                height,
            } = result.bounds;
            for (actual, expected) in [x, y, width, height]
                .into_iter()
                .zip([-5., -5., 110., 100.])
            {
                assert!((actual - expected).abs() < 1e-6);
            }
        }
        let inset = prepare(&source, -5., true).unwrap().bounds;
        assert!((inset.width - 90.).abs() < 1e-6);
        assert!((inset.height - 80.).abs() < 1e-6);
        assert!(prepare(&source, -100., true).is_err());
    }

    #[test]
    fn open_path_offset_rejects_negative_and_produces_parallel_open_path_2658() {
        let mut line = crate::facet::sample_node("open-line", "line");
        line.width = 100.;
        line.height = 0.;
        // Negative offset on open path fails closed in prepare AND in Document::validate.
        assert!(prepare(&line, -5., false).is_err());
        assert!(prepare(&line, -5., true).is_err());
        let bad_doc = serde_json::json!({
            "schemaVersion": 19,
            "id": "bad-open-offset",
            "name": "bad-open-offset",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["l"]}],
            "nodes": {
                "l": {
                    "id": "l", "kind": "line", "width": 100, "height": 10,
                    "pathOffset": -10,
                    "strokes": [{"visible": true, "width": 2, "paint": {"kind": "solid", "color": "#000000"}}]
                }
            }
        });
        let err = crate::validate_document_json(&bad_doc.to_string()).unwrap_err();
        assert!(
            err.contains("Open paths require a positive offset"),
            "{err}"
        );

        // Positive offset on a 2-vertex horizontal line stays a 2-vertex open parallel path
        // (NOT a 108-vertex closed round capsule).
        let mut positive = line.clone();
        positive.path_offset = 10.;
        let (fill, stroke) = positive.paths().unwrap();
        assert!(
            fill.commands.is_empty(),
            "open path offset must stay open (no closed fill)"
        );
        assert_eq!(
            stroke.commands.len(),
            2,
            "2-vertex line stays 2 commands: {:?}",
            stroke.commands
        );
        let prepared_round = prepare(&line, 10., false).unwrap();
        let prepared_square = prepare(&line, 10., true).unwrap();
        assert!(prepared_round.geometry.fill.is_empty());
        assert!(prepared_square.geometry.fill.is_empty());
        assert_eq!(prepared_round.geometry.stroke.as_ref().unwrap().len(), 2);
        assert_eq!(prepared_square.geometry.stroke.as_ref().unwrap().len(), 2);
        assert!((prepared_round.bounds.width - 100.).abs() < 1e-6);
    }
}
