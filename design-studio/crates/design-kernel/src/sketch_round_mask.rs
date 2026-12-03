//! The private stencil of a rotated, solid Sketch shape mask. The
//! authored paths, vector output and non-Sketch raster profiles keep their
//! original geometry. This computes only the mask's device-pixel coverage.
use super::{CONTROL, Contour, Node, Point, Transform, bar, integral};

pub(crate) const STENCIL: &str = "sketchRotatedMaskCoverage";

fn quarter([a, b, c, d]: [Point; 4], out: &mut Vec<Point>) {
    // The aligned quadrant uses the same second-control difference
    // (CGContext flatness 0.6). Evaluate it in both rotated device axes.
    let ab = b - a;
    let bc = c - b;
    let cd = d - c;
    let (u, v) = (bc - ab, cd - bc);
    if u.x.abs().max(u.y.abs()).max(v.x.abs()).max(v.y.abs()) <= 0.16 {
        out.push(d);
        return;
    }
    let ab = a.lerp(b, 0.5);
    let bc = b.lerp(c, 0.5);
    let cd = c.lerp(d, 0.5);
    let left = ab.lerp(bc, 0.5);
    let right = bc.lerp(cd, 0.5);
    let mid = left.lerp(right, 0.5);
    quarter([a, ab, left, mid], out);
    quarter([mid, right, cd, d], out);
}

/// One oriented crossing contributes the exact integral of its covered
/// fraction in each boundary pixel. Past the last partial pixel, the
/// contribution stays constant until the opposite edge crosses the row.
fn edge(rows: &mut [Vec<(i32, f64)>], top: i32, a: Point, b: Point) {
    let (a, b, sign) = if b.y >= a.y { (a, b, 1.) } else { (b, a, -1.) };
    if a.y == b.y {
        return;
    }
    for y in a.y.floor() as i32..b.y.ceil() as i32 {
        let row = &mut rows[(y - top) as usize];
        let low = a.y.max(f64::from(y));
        let high = b.y.min(f64::from(y) + 1.);
        let h = sign * (high - low);
        let x = |v| a.x + (b.x - a.x) * ((v - a.y) / (b.y - a.y));
        let (u, v) = (x(low), x(high));
        let (left, right) = (u.min(v), u.max(v));
        let mut prev = 0.;
        let end = right.ceil() as i32;
        for col in left.floor() as i32..end {
            let x = f64::from(col) + 1.;
            let area = if right - left <= 1e-10 {
                (x - left).clamp(0., 1.)
            } else {
                (integral(x - left) - integral(x - right)) / (right - left)
            };
            row.push((col, h * (area - prev)));
            prev = area;
        }
        row.push((end, h * (1. - prev)));
    }
}

fn coverage(points: &[Point]) -> Vec<Contour> {
    let top = points.iter().map(|p| p.y.floor() as i32).min().unwrap();
    let bottom = points.iter().map(|p| p.y.ceil() as i32).max().unwrap();
    let mut rows = vec![Vec::new(); (bottom - top) as usize];
    for (&a, &b) in points.iter().zip(points.iter().cycle().skip(1)) {
        edge(&mut rows, top, a, b);
    }
    let mut out = Vec::new();
    for (i, row) in rows.iter_mut().enumerate() {
        row.sort_unstable_by_key(|(col, _)| *col);
        let y = f64::from(top) + i as f64;
        let (mut from, mut weight) = (0, 0f64);
        for &(col, change) in row.iter() {
            let amount = weight.abs();
            if amount >= 1. - 1e-10 {
                bar(&mut out, f64::from(from), f64::from(col), y, y + 1.);
            } else if amount > 1e-10 {
                for x in from..col {
                    bar(&mut out, f64::from(x), f64::from(x) + amount, y, y + 1.);
                }
            }
            weight += change;
            from = col;
        }
    }
    out
}

pub(super) fn fill(node: &Node, matrix: Transform) -> Option<Vec<Contour>> {
    if !node.mask
        || node.mask_type.is_some()
        || node.kind != "rectangle"
        || node.bindings.get(STENCIL).map(String::as_str) != Some("true")
    {
        return None;
    }
    let [a, b, c, d, x, y] = matrix.0;
    let scale = a.hypot(b);
    let w = node.width;
    let h = node.height;
    let r = node.radii[0].min(0.5 * w.min(h));
    // Only rigid rotations at the measured device sizes. Shear, unequal
    // scaling and large drawings retain their analytic geometry. Bound
    // the device coordinates before converting row indices to integers.
    if !matrix.0.iter().all(|v| v.is_finite())
        || scale <= 0.
        || b == 0.
        || c == 0.
        || (a - d).abs().max((b + c).abs()) > 1e-10 * scale
        || !(1. ..=48.).contains(&(scale * r))
        || w.max(h) * scale > 384.
        || x.abs().max(y.abs()) > 65536.
    {
        return None;
    }
    let v = CONTROL * r;
    let arcs = [
        [(0., r), (0., v), (v, 0.), (r, 0.)],
        [(w - r, 0.), (w - v, 0.), (w, v), (w, r)],
        [(w, h - r), (w, h - v), (w - v, h), (w - r, h)],
        [(r, h), (v, h), (0., h - v), (0., h - r)],
    ];
    let mut points = Vec::new();
    for arc in arcs {
        let p = arc.map(|(x, y)| matrix.point(Point::new(x, y)));
        points.push(p[0]);
        quarter(p, &mut points);
    }
    Some(coverage(&points))
}
