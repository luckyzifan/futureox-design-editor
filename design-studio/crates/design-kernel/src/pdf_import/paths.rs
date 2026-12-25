use super::{Obj, Point, Segment, Subpath, Transform};

pub(super) fn rectangle_subpath(x0: f64, y0: f64, x1: f64, y1: f64) -> Subpath {
    Subpath {
        start: Point::new(x0, y0),
        segments: vec![
            Segment::Line(Point::new(x1, y0)),
            Segment::Line(Point::new(x1, y1)),
            Segment::Line(Point::new(x0, y1)),
        ],
        closed: true,
    }
}

pub(super) fn format_dash(dash: &[f64]) -> String {
    if dash.is_empty() || dash.iter().all(|v| *v <= 0.) {
        return String::new();
    }
    let mut out = String::new();
    for (idx, &v) in dash.iter().enumerate() {
        let piece = if (v - v.round()).abs() < 1e-6 {
            format!("{}", v.round() as i64)
        } else {
            let s = format!("{v:.4}");
            s.trim_end_matches('0').trim_end_matches('.').to_string()
        };
        let extra = if idx == 0 {
            piece.len()
        } else {
            piece.len() + 2
        };
        if out.len() + extra > 960 {
            break;
        }
        if idx > 0 {
            out.push_str(", ");
        }
        out.push_str(&piece);
    }
    out
}

pub(super) fn parse_dash_operands(items: &[Obj], phase: f64) -> (Vec<f64>, f64) {
    let mut values = Vec::new();
    for item in items.iter().take(64) {
        let Some(v) = item.number() else {
            return (Vec::new(), 0.);
        };
        if !v.is_finite() || v < 0. {
            return (Vec::new(), 0.);
        }
        let clamped = if v > 0. && v < 1e-6 { 0. } else { v.min(1e7) };
        values.push(clamped);
    }
    if values.is_empty() || values.iter().all(|v| *v == 0.) {
        (Vec::new(), 0.)
    } else {
        let offset = if phase.is_finite() {
            phase.clamp(-1e7, 1e7)
        } else {
            0.
        };
        (values, offset)
    }
}

pub(super) fn clip_rect(subpaths: &[Subpath], ctm: Transform, flip: Transform) -> Option<[f64; 4]> {
    if subpaths.len() != 1 {
        return None;
    }
    let sp = &subpaths[0];
    let total = flip.concat(ctm);
    let mut pts = Vec::with_capacity(sp.segments.len() + 1);
    let start = total.point(sp.start);
    if !start.finite() {
        return None;
    }
    pts.push(start);
    for seg in &sp.segments {
        match seg {
            Segment::Line(p) => {
                let q = total.point(*p);
                if !q.finite() {
                    return None;
                }
                if pts
                    .last()
                    .is_none_or(|prev| (prev.x - q.x).abs() > 1e-5 || (prev.y - q.y).abs() > 1e-5)
                {
                    pts.push(q);
                }
            }
            Segment::Cubic { .. } => return None,
        }
    }
    if pts.len() > 1
        && (pts.first().unwrap().x - pts.last().unwrap().x).abs() <= 1e-5
        && (pts.first().unwrap().y - pts.last().unwrap().y).abs() <= 1e-5
    {
        pts.pop();
    }
    if pts.len() != 4 {
        return None;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in &pts {
        min_x = min_x.min(p.x);
        min_y = min_y.min(p.y);
        max_x = max_x.max(p.x);
        max_y = max_y.max(p.y);
    }
    if max_x - min_x <= 1e-5 || max_y - min_y <= 1e-5 {
        return None;
    }
    // Every consecutive edge must be strictly axis-aligned (either dx ≈ 0 or dy ≈ 0).
    for i in 0..4 {
        let a = pts[i];
        let b = pts[(i + 1) % 4];
        let horiz = (a.y - b.y).abs() <= 1e-3 && (a.x - b.x).abs() > 1e-5;
        let vert = (a.x - b.x).abs() <= 1e-3 && (a.y - b.y).abs() > 1e-5;
        if !horiz && !vert {
            return None;
        }
    }
    Some([min_x, min_y, max_x, max_y])
}

pub(super) fn rect_covers(outer: [f64; 4], inner: [f64; 4]) -> bool {
    const EPS: f64 = 1e-2;
    outer[0] <= inner[0] + EPS
        && outer[1] <= inner[1] + EPS
        && outer[2] >= inner[2] - EPS
        && outer[3] >= inner[3] - EPS
}
