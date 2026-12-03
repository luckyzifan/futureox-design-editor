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

fn coverage(points: &[Point], mut span: impl FnMut(i32, i32, i32, f64)) {
    let top = points.iter().map(|p| p.y.floor() as i32).min().unwrap();
    let bottom = points.iter().map(|p| p.y.ceil() as i32).max().unwrap();
    let mut rows = vec![Vec::new(); (bottom - top) as usize];
    for (&a, &b) in points.iter().zip(points.iter().cycle().skip(1)) {
        edge(&mut rows, top, a, b);
    }
    for (i, row) in rows.iter_mut().enumerate() {
        row.sort_unstable_by_key(|(col, _)| *col);
        let y = top + i as i32;
        let (mut from, mut weight) = (0, 0f64);
        for &(col, change) in row.iter() {
            let amount = weight.abs();
            if col > from && amount > 1e-10 {
                span(y, from, col, amount.min(1.));
            }
            weight += change;
            from = col;
        }
    }
}

fn outline(node: &Node, matrix: Transform) -> Option<Vec<Point>> {
    if !node.mask
        || node.mask_type.is_some()
        || node.kind != "rectangle"
        || node.bindings.get(STENCIL).map(String::as_str) != Some("true")
        || !node.visible
        || node.opacity != 1.
        || !node.children.is_empty()
        || node.radii != [node.radii[0]; 4]
        || node.corner_style.is_some()
        || node.corner_styles.is_some()
        || node.smoothing != 0.
        || node.network.is_some()
        || node.vector_geometry.is_some()
        || node.derived_path.is_some()
        || !node.effects.is_empty()
        || !node.strokes.is_empty()
        || !matches!(node.fills.as_slice(), [p] if p.kind == "solid" && p.color == "#ffffff"
            && p.visible && p.opacity == 1. && p.blend == "normal")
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
    Some(points)
}

pub(super) fn fill(node: &Node, matrix: Transform) -> Option<Vec<Contour>> {
    let points = outline(node, matrix)?;
    let mut out = Vec::new();
    coverage(&points, |y, from, to, amount| {
        let y = f64::from(y);
        if amount >= 1. - 1e-10 {
            bar(&mut out, f64::from(from), f64::from(to), y, y + 1.);
        } else {
            for x in from..to {
                bar(&mut out, f64::from(x), f64::from(x) + amount, y, y + 1.);
            }
        }
    });
    Some(out)
}

/// An encoded P3 export retains 2×2 source pixels, each carrying four
/// independent sample planes. Match the device-space footprint, then
/// integrate the area in each sample's quadrant. Colors and the rest of
/// the compositing graph keep their original sample coordinates and f32
/// precision. Only the kernel-owned white alpha stencil uses this path.
pub(crate) fn paint_p3_stencil(
    node: &Node,
    source: Transform,
    dst: &mut [crate::blend::Surface; 4],
) -> bool {
    let device = Transform(source.0.map(|v| v * 0.5));
    let Some(mut points) = outline(node, device) else {
        return false;
    };
    for p in &mut points {
        *p = *p * 4.;
    }
    let mut phases = [usize::MAX; 4];
    for (phase, (x, y)) in crate::fidelity::SAMPLE_OFFSETS.iter().copied().enumerate() {
        phases[usize::from(x >= 0.5) + 2 * usize::from(y >= 0.5)] = phase;
    }
    if phases.contains(&usize::MAX) {
        return false;
    }
    coverage(&points, |y, from, to, amount| {
        for x in from..to {
            let phase = phases[(x.rem_euclid(2) + 2 * y.rem_euclid(2)) as usize];
            let plane = &mut dst[phase];
            if let Some(i) = plane.rect.index(x.div_euclid(2), y.div_euclid(2)) {
                plane.pixels[i] = crate::blend::Pixel([amount as f32; 4]);
            }
        }
    });
    true
}
