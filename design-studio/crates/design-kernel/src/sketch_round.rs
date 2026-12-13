//! Device-space coverage for Ghent's ordinary rectangle fills.
//!
//! Keep the analytic path for editing, clipping, strokes and vector export.
//! Quartz's fill in Sketch has a different footprint even on aligned pixels.
//! Reconstruct its cubic coverage edge only for native rectangles with a
//! matching receipt. The rasterizers and their correlated samples are shared.
use crate::{
    math::{Point, Transform},
    path::Contour,
    scene::{Document, Node},
};

#[path = "sketch_round_mask.rs"]
mod rotated;
pub(crate) use rotated::{STENCIL, paint_p3_stencil};

pub(crate) const RECEIPT: &str = "sketchSourceRoundedFill";
/// A native classic rounded fill whose archive omitted `style.corners`. It
/// changes device coverage only; export keeps omitting the style object.
pub(crate) const IMPLICIT_RECEIPT: &str = "sketchSourceRoundedFillImplicit";

pub(crate) fn has_implicit_receipt(doc: &Document, node: &Node) -> bool {
    crate::interop::sketch_binding(doc, node, IMPLICIT_RECEIPT)
        .and_then(|value| value.parse::<f64>().ok())
        .is_some_and(|radius| radius.is_finite() && radius > 0. && node.radii == [radius; 4])
        && node.smoothing == 0.
        && !node.auto_corners
        && node.corner_style.is_none()
        && node.corner_styles.is_none()
}

pub(crate) fn has_receipt(doc: &Document, node: &Node) -> bool {
    crate::interop::sketch_binding(doc, node, RECEIPT) == Some("true")
        || has_implicit_receipt(doc, node)
}

// For a unit quadrant the two cubic control coordinates are 1 - kappa.
// The largest absolute second control difference on a subcurve [a,b]
// occurs at the end closest to either axis. Its value scales with (b-a)^2.
// The 0.16 cutoff was measured against CGContext flatness 0.6 and 238420.
const CONTROL: f64 = 1. - 4. * (std::f64::consts::SQRT_2 - 1.) / 3.;
fn x(t: f64) -> f64 {
    (3. * CONTROL * (1. - t) + t) * t * t
}

fn quadrant(r: f64, a: f64, b: f64, samples: &mut Vec<Point>) {
    let delta = b - a;
    let difference = r * delta * delta * (CONTROL + (1. - 3. * CONTROL) * a.min(1. - b));
    if difference <= 0.16 {
        samples.push(Point::new(r * x(b), r * x(1. - b)));
        return;
    }
    let mid = (a + b) / 2.;
    quadrant(r, a, mid, samples);
    quadrant(r, mid, b, samples);
}

/// Integral of clamp(x, 0, 1). Measure the exact area inside each partial
/// pixel instead of sampling a nearly horizontal chord at eight heights.
fn integral(x: f64) -> f64 {
    if x <= 0. {
        0.
    } else if x >= 1. {
        x - 0.5
    } else {
        x * x * 0.5
    }
}

fn bar(dst: &mut Vec<Contour>, x: f64, right: f64, y: f64, bottom: f64) {
    if x >= right || y >= bottom {
        return;
    }
    dst.push(Contour {
        points: vec![
            Point::new(x, y),
            Point::new(right, y),
            Point::new(right, bottom),
            Point::new(x, bottom),
        ],
        closed: true,
    });
}

// Fractional-width pixel bars and one solid span per row preserve the
// coverage in both area rasterizers. Only the perimeter costs storage.
fn coverage(samples: &[Point], bounds: [f64; 4], r: usize) -> Vec<Contour> {
    let [left, top, right, bottom] = bounds;
    let mut dst = Vec::new();
    bar(&mut dst, left, right, top + r as f64, bottom - r as f64);
    let mut row = vec![0.; r];
    for y in 0..r {
        let y = y as f64;
        let mut spans = Vec::new();
        let mut lo = r;
        let mut hi = 0;
        for pair in samples.windows(2) {
            let [a, b] = [pair[0], pair[1]];
            let bottom = (y + 1.).min(a.y);
            let top = y.max(b.y);
            if top >= bottom {
                continue;
            }
            let at = |h: f64| a.x + (h - a.y) / (b.y - a.y) * (b.x - a.x);
            let (x0, x1) = (at(bottom), at(top));
            lo = lo.min(x0.floor() as usize);
            hi = hi.max((x1.ceil() as usize).min(r));
            spans.push((x0, x1, bottom - top));
        }
        for (i, dst) in row.iter_mut().enumerate().take(hi).skip(lo) {
            let x = i as f64 + 1.;
            *dst = spans
                .iter()
                .map(|&(a, b, h)| {
                    if b <= x - 1. {
                        h
                    } else if a >= x {
                        0.
                    } else if b - a <= 1e-12 {
                        h * (x - a).clamp(0., 1.)
                    } else {
                        h * (integral(x - a) - integral(x - b)) / (b - a)
                    }
                })
                .sum::<f64>()
                .clamp(0., 1.);
        }
        for py in [top + y, bottom - 1. - y] {
            // Combine the innermost partial pixels with the solid interior.
            let inset = if hi > lo {
                hi as f64 - row[hi - 1]
            } else {
                hi as f64
            };
            bar(&mut dst, left + inset, right - inset, py, py + 1.);
            for (i, &alpha) in row.iter().enumerate().take(hi.saturating_sub(1)).skip(lo) {
                let x = i as f64 + 1.;
                bar(&mut dst, left + x - alpha, left + x, py, py + 1.);
                bar(&mut dst, right - x, right - x + alpha, py, py + 1.);
            }
        }
    }
    dst
}

pub(crate) fn fill(doc: &Document, n: &Node, matrix: Transform) -> Option<Vec<Contour>> {
    if let Some(stencil) = rotated::fill(n, matrix) {
        return Some(stencil);
    }
    let radius = n.radii[0];
    let [a, b, c, d, left, top] = matrix.0;
    if n.kind != "rectangle"
        || radius <= 0.
        || n.radii != [radius; 4]
        || n.smoothing != 0.
        || n.corner_style.is_some()
        || n.corner_styles.is_some()
        || n.derived_path.is_some()
        || n.network.is_some()
        || n.vector_geometry.is_some()
        || n.mask
        || n.clip
        || !n.strokes.is_empty()
        || !n.effects.is_empty()
        || a <= 0.
        || a != d
        || b != 0.
        || c != 0.
        || !has_receipt(doc, n)
    {
        return None;
    }
    let width = n.width * a;
    let height = n.height * a;
    let r = (a * radius).min(0.5 * width.min(height));
    // Stay inside the measured device domain. Larger and affine shapes use
    // the original full-precision geometry including the clipped path guard.
    if !(1. ..=128.).contains(&r) {
        return None;
    }
    let right = left + width;
    let bottom = top + height;
    if [left, top, right, bottom, r]
        .iter()
        .any(|v| !v.is_finite() || v.fract() != 0.)
    {
        return None;
    }
    let mut samples = vec![Point::new(0., r)];
    quadrant(r, 0., 1., &mut samples);
    Some(coverage(&samples, [left, top, right, bottom], r as usize))
}
