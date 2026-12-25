//! Bounded least-squares cubic fitting with chord-length parameters and optional
//! Newton refinement. No graphics or curve-fitting library is used. Pressure is
//! simplified separately in arc-length space so spatial simplification cannot
//! discard a pressure extremum on an otherwise straight path.
use crate::{
    math::Point,
    scene::{Edge, Network, Vertex},
    stroke::WidthPoint,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Sample {
    pub x: f64,
    pub y: f64,
    pub pressure: f64,
}
impl Sample {
    fn point(self) -> Point {
        Point::new(self.x, self.y)
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub samples: Vec<Sample>,
    pub tolerance: f64,
    pub pressure_tolerance: f64,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fitted {
    pub network: Network,
    pub width_profile: Vec<WidthPoint>,
    pub origin: Point,
    pub width: f64,
    pub height: f64,
    pub dot_pressure: Option<f64>,
    pub input_samples: usize,
}
#[derive(Clone, Copy, Debug)]
struct Cubic {
    a: Point,
    b: Point,
    c: Point,
    d: Point,
}
impl Cubic {
    fn at(self, t: f64) -> Point {
        let s = 1. - t;
        self.a * (s * s * s)
            + self.b * (3. * s * s * t)
            + self.c * (3. * s * t * t)
            + self.d * (t * t * t)
    }
    fn derivative(self, t: f64) -> Point {
        let s = 1. - t;
        (self.b - self.a) * (3. * s * s)
            + (self.c - self.b) * (6. * s * t)
            + (self.d - self.c) * (3. * t * t)
    }
    fn second(self, t: f64) -> Point {
        (self.c - self.b * 2. + self.a) * (6. * (1. - t))
            + (self.d - self.c * 2. + self.b) * (6. * t)
    }
}
fn unit(p: Point) -> Point {
    p * (1. / p.length().max(1e-12))
}
fn parameters_into(ps: &[Point], values: &mut Vec<f64>) -> f64 {
    values.clear();
    values.push(0.);
    let mut at = 0.;
    for pair in ps.windows(2) {
        at += (pair[1] - pair[0]).length();
        values.push(at);
    }
    for v in values.iter_mut() {
        *v /= at.max(1e-12);
    }
    at
}
fn fit(ps: &[Point], u: &[f64], start: Point, end: Point, length: f64) -> Cubic {
    let a = ps[0];
    let d = ps[ps.len() - 1];
    let (mut c00, mut c01, mut c11, mut x0, mut x1) = (0., 0., 0., 0., 0.);
    for (p, t) in ps.iter().zip(u) {
        let s = 1. - t;
        let b0 = s * s * s;
        let b1 = 3. * s * s * t;
        let b2 = 3. * s * t * t;
        let b3 = t * t * t;
        let v0 = start * b1;
        let v1 = end * b2;
        let residual = *p - a * (b0 + b1) - d * (b2 + b3);
        c00 += v0.dot(v0);
        c01 += v0.dot(v1);
        c11 += v1.dot(v1);
        x0 += v0.dot(residual);
        x1 += v1.dot(residual);
    }
    let det = c00 * c11 - c01 * c01;
    let (mut alpha, mut beta) = if det.abs() > 1e-12 {
        ((x0 * c11 - x1 * c01) / det, (c00 * x1 - c01 * x0) / det)
    } else {
        (0., 0.)
    };
    if alpha < length * 1e-6
        || beta < length * 1e-6
        || alpha > length
        || beta > length
        || !alpha.is_finite()
        || !beta.is_finite()
    {
        alpha = (d - a).length() / 3.;
        if alpha < 1e-12 {
            alpha = length / 3.;
        }
        beta = alpha;
    }
    Cubic {
        a,
        b: a + start * alpha,
        c: d + end * beta,
        d,
    }
}
fn error(ps: &[Point], u: &[f64], curve: Cubic) -> (f64, usize) {
    let mut max = 0.;
    let mut split = ps.len() / 2;
    for i in 1..ps.len() - 1 {
        let delta = curve.at(u[i]) - ps[i];
        let e = delta.dot(delta);
        if e > max {
            max = e;
            split = i;
        }
    }
    (max, split)
}
fn curves(ps: &[Point], tolerance: f64) -> Result<Vec<Cubic>, String> {
    // Preserve hard turns before fitting; smooth recursive splits share tangents.
    let mut cuts = vec![0];
    for i in 1..ps.len() - 1 {
        if unit(ps[i] - ps[i - 1]).dot(unit(ps[i + 1] - ps[i])) < 0.25 {
            cuts.push(i);
        }
    }
    cuts.push(ps.len() - 1);
    if cuts.len() > 1025 {
        return Err("Freehand corner budget exceeded".into());
    }
    let mut result = Vec::new();
    let mut work = 0;
    // Reuse the split stack and chord/Newton buffers across every corner
    // segment and recursive refinement instead of allocating per node.
    let mut stack = Vec::new();
    let mut u = Vec::new();
    let mut next = Vec::new();
    for cut in cuts.windows(2) {
        stack.clear();
        stack.push((
            cut[0],
            cut[1],
            unit(ps[cut[0] + 1] - ps[cut[0]]),
            unit(ps[cut[1] - 1] - ps[cut[1]]),
            0,
        ));
        while let Some((lo, hi, start, end, depth)) = stack.pop() {
            let range = &ps[lo..=hi];
            let length = parameters_into(range, &mut u);
            let mut curve = fit(range, &u, start, end, length);
            let (mut max, mut split) = error(range, &u, curve);
            for _ in 0..4 {
                work += range.len();
                if work > 4_000_000 {
                    return Err("Freehand fitting work budget exceeded".into());
                }
                if max <= tolerance * tolerance || range.len() == 2 {
                    break;
                }
                next.clear();
                next.reserve(range.len());
                for (i, (p, t)) in range.iter().zip(&u).enumerate() {
                    let value = if i == 0 {
                        0.
                    } else if i == range.len() - 1 {
                        1.
                    } else {
                        let delta = curve.at(*t) - *p;
                        let derivative = curve.derivative(*t);
                        let denom = derivative.dot(derivative) + delta.dot(curve.second(*t));
                        if denom.abs() < 1e-12 {
                            *t
                        } else {
                            (*t - delta.dot(derivative) / denom).clamp(0., 1.)
                        }
                    };
                    next.push(value);
                }
                if next.windows(2).any(|p| p[1] <= p[0]) {
                    break;
                }
                let candidate = fit(range, &next, start, end, length);
                let (e, at) = error(range, &next, candidate);
                if e >= max {
                    break;
                }
                std::mem::swap(&mut u, &mut next);
                curve = candidate;
                max = e;
                split = at;
            }
            if max <= tolerance * tolerance || range.len() == 2 {
                result.push(curve);
                if result.len() > 1024 {
                    return Err("Freehand curve budget exceeded".into());
                }
            } else {
                if depth >= 32 {
                    return Err("Freehand fitting depth exceeded".into());
                }
                let at = lo + split;
                let tangent = unit(ps[at + 1] - ps[at - 1]);
                let tangent = if tangent.length() < 1e-10 {
                    unit(ps[at + 1] - ps[at])
                } else {
                    tangent
                };
                stack.push((at, hi, tangent, end, depth + 1));
                stack.push((lo, at, start, tangent * -1., depth + 1));
            }
        }
    }
    Ok(result)
}
fn profile(samples: &[Sample], ts: &[f64], tolerance: f64) -> Result<Vec<WidthPoint>, String> {
    let mut keep = vec![false; samples.len()];
    keep[0] = true;
    keep[samples.len() - 1] = true;
    let mut stack = vec![(0, samples.len() - 1)];
    let mut count = 2;
    let mut work = 0;
    while let Some((lo, hi)) = stack.pop() {
        let mut max = tolerance;
        let mut split = None;
        for i in lo + 1..hi {
            work += 1;
            if work > 4_000_000 {
                return Err("Pressure fitting work budget exceeded".into());
            }
            let t = (ts[i] - ts[lo]) / (ts[hi] - ts[lo]).max(1e-12);
            let expected = samples[lo].pressure + (samples[hi].pressure - samples[lo].pressure) * t;
            let e = (samples[i].pressure - expected).abs();
            if e > max {
                max = e;
                split = Some(i);
            }
        }
        if let Some(at) = split {
            count += 1;
            if count > 512 {
                return Err("Pressure profile exceeds 512 controls; increase smoothing".into());
            }
            keep[at] = true;
            stack.push((lo, at));
            stack.push((at, hi));
        }
    }
    let mut out: Vec<WidthPoint> = Vec::new();
    for (i, s) in samples.iter().enumerate().filter(|(i, _)| keep[*i]) {
        let p = WidthPoint {
            position: ts[i],
            left: s.pressure * 2.,
            right: s.pressure * 2.,
        };
        if let Some(prev) = out.last_mut()
            && p.position - prev.position < 1e-6
        {
            // Pixel-deduped samples can collapse below the normalized arc-length
            // resolution on long strokes. Merge them (keeping peak pressure like
            // push_dedup) instead of failing the whole stroke; preserve the 1.0
            // endpoint when the final sample is the one being merged.
            prev.left = prev.left.max(p.left);
            prev.right = prev.right.max(p.right);
            if i + 1 == samples.len() {
                prev.position = p.position;
            }
            continue;
        }
        out.push(p);
    }
    Ok(out)
}
fn valid_sample(s: Sample) -> bool {
    s.point().finite()
        && s.x.abs() <= 1e7
        && s.y.abs() <= 1e7
        && s.pressure.is_finite()
        && (0. ..=1.).contains(&s.pressure)
}
fn push_dedup(samples: &mut Vec<Sample>, s: Sample) {
    if let Some(last) = samples.last_mut()
        && (last.point() - s.point()).length() < 1e-6
    {
        last.pressure = last.pressure.max(s.pressure);
    } else {
        samples.push(s);
    }
}
struct CoreFit {
    curves: Vec<Cubic>,
    origin: Point,
    width: f64,
    height: f64,
    dot_pressure: Option<f64>,
    width_profile: Vec<WidthPoint>,
}
fn fit_core(
    samples: &[Sample],
    tolerance: f64,
    pressure_tolerance: f64,
) -> Result<CoreFit, String> {
    if samples.len() == 1 {
        return Ok(CoreFit {
            curves: Vec::new(),
            origin: samples[0].point(),
            width: 1.,
            height: 1.,
            dot_pressure: Some(samples[0].pressure),
            width_profile: Vec::new(),
        });
    }
    let ps: Vec<Point> = samples.iter().map(|s| s.point()).collect();
    let curves = curves(&ps, tolerance)?;
    let start = ps[0];
    let mut path = crate::path::Path::default();
    path.commands.reserve(curves.len() + 1);
    path.commands.push(crate::path::Command::Move(start));
    path.commands.extend(
        curves
            .iter()
            .map(|c| crate::path::Command::Cubic(c.b, c.c, c.d)),
    );
    let bounds = crate::bounds::path_bounds(&path, crate::math::Transform::default())
        .ok_or("Empty fitted path")?;
    let min = Point::new(bounds.x, bounds.y);
    let max = Point::new(bounds.x + bounds.width, bounds.y + bounds.height);
    let mut ts = Vec::new();
    parameters_into(&ps, &mut ts);
    let width_profile = profile(samples, &ts, pressure_tolerance)?;
    Ok(CoreFit {
        curves,
        origin: min,
        width: (max.x - min.x).max(1.),
        height: (max.y - min.y).max(1.),
        dot_pressure: None,
        width_profile,
    })
}

pub fn fit_samples(request: Request) -> Result<Fitted, String> {
    if request.samples.is_empty()
        || request.samples.len() > 8192
        || !request.tolerance.is_finite()
        || !(0.01..=20.).contains(&request.tolerance)
        || !request.pressure_tolerance.is_finite()
        || !(0.001..=0.2).contains(&request.pressure_tolerance)
        || request.samples.iter().any(|s| !valid_sample(*s))
    {
        return Err("Invalid freehand samples or fitting tolerance".into());
    }
    let input_samples = request.samples.len();
    let mut samples: Vec<Sample> = Vec::with_capacity(request.samples.len());
    for s in request.samples {
        push_dedup(&mut samples, s);
    }
    let core = fit_core(&samples, request.tolerance, request.pressure_tolerance)?;
    let mut network = Network {
        vertices: Vec::new(),
        edges: Vec::new(),
        filled_faces: None,
        curve_modes: None,
        fill_rule: "nonzero".into(),
    };
    if core.dot_pressure.is_none() {
        let start = samples[0].point();
        network.vertices.reserve(core.curves.len() + 1);
        network.edges.reserve(core.curves.len());
        network.vertices.push(Vertex {
            id: "v0".into(),
            x: start.x - core.origin.x,
            y: start.y - core.origin.y,
        });
        for (i, c) in core.curves.iter().enumerate() {
            let id = format!("v{}", i + 1);
            network.vertices.push(Vertex {
                id: id.clone(),
                x: c.d.x - core.origin.x,
                y: c.d.y - core.origin.y,
            });
            network.edges.push(Edge {
                id: format!("e{i}"),
                from: format!("v{i}"),
                to: id,
                c1: Some(c.b - core.origin),
                c2: Some(c.c - core.origin),
            });
        }
    }
    Ok(Fitted {
        network,
        width_profile: core.width_profile,
        origin: core.origin,
        width: core.width,
        height: core.height,
        dot_pressure: core.dot_pressure,
        input_samples,
    })
}
pub fn fit_json(json: &str) -> Result<String, String> {
    let request = serde_json::from_str(json).map_err(|e| format!("{e}"))?;
    serde_json::to_string(&fit_samples(request)?).map_err(|e| format!("{e}"))
}

/// Binary flat-array freehand fitting entry point avoiding JSON serialization
/// and string formatting on high-rate pointermove events.
///
/// Input `triples`: `[x0, y0, pressure0, x1, y1, pressure1, ...]`.
/// Output layout (`f64` words):
/// - `[0..8]`: `[origin.x, origin.y, width, height, dot_pressure_or_nan, input_samples, edge_count, width_profile_count]`
/// - If `edge_count > 0`:
///   - `[8..10]`: `[v0.x, v0.y]`
///   - `edge_count * 6` words: `[c1.x, c1.y, c2.x, c2.y, to.x, to.y]` per cubic segment `i` (`v{i} -> v{i+1}`)
///   - `width_profile_count * 3` words: `[position, left, right]`
pub fn fit_packed(
    triples: &[f64],
    tolerance: f64,
    pressure_tolerance: f64,
) -> Result<Vec<f64>, String> {
    if triples.is_empty() || !triples.len().is_multiple_of(3) {
        return Err("Invalid freehand samples or fitting tolerance".into());
    }
    let input_samples = triples.len() / 3;
    if input_samples > 8192
        || !tolerance.is_finite()
        || !(0.01..=20.).contains(&tolerance)
        || !pressure_tolerance.is_finite()
        || !(0.001..=0.2).contains(&pressure_tolerance)
    {
        return Err("Invalid freehand samples or fitting tolerance".into());
    }
    let mut samples = Vec::with_capacity(input_samples);
    for chunk in triples.chunks_exact(3) {
        let s = Sample {
            x: chunk[0],
            y: chunk[1],
            pressure: chunk[2],
        };
        if !valid_sample(s) {
            return Err("Invalid freehand samples or fitting tolerance".into());
        }
        push_dedup(&mut samples, s);
    }
    let core = fit_core(&samples, tolerance, pressure_tolerance)?;
    let edge_count = core.curves.len();
    let wp_count = core.width_profile.len();
    let mut out = Vec::with_capacity(
        8 + if edge_count > 0 {
            2 + edge_count * 6 + wp_count * 3
        } else {
            0
        },
    );
    out.extend_from_slice(&[
        core.origin.x,
        core.origin.y,
        core.width,
        core.height,
        core.dot_pressure.unwrap_or(f64::NAN),
        input_samples as f64,
        edge_count as f64,
        wp_count as f64,
    ]);
    if edge_count > 0 {
        let start = samples[0].point();
        out.extend_from_slice(&[start.x - core.origin.x, start.y - core.origin.y]);
        for c in &core.curves {
            out.extend_from_slice(&[
                c.b.x - core.origin.x,
                c.b.y - core.origin.y,
                c.c.x - core.origin.x,
                c.c.y - core.origin.y,
                c.d.x - core.origin.x,
                c.d.y - core.origin.y,
            ]);
        }
        for wp in &core.width_profile {
            out.extend_from_slice(&[wp.position, wp.left, wp.right]);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod packed_tests {
    use super::*;

    #[test]
    fn fit_packed_matches_fit_json_bit_for_bit() {
        let samples: Vec<Sample> = (0..120)
            .map(|i| {
                let t = i as f64 * 0.08;
                Sample {
                    x: t * 18.0 + (t * 1.7).sin() * 12.0,
                    y: (t * 0.9).cos() * 24.0,
                    pressure: (0.25 + 0.65 * (t * 2.3).sin().abs()).clamp(0.0, 1.0),
                }
            })
            .collect();
        let triples: Vec<f64> = samples
            .iter()
            .flat_map(|s| [s.x, s.y, s.pressure])
            .collect();
        let expected = fit_samples(Request {
            samples,
            tolerance: 0.8,
            pressure_tolerance: 0.015,
        })
        .unwrap();
        let packed = fit_packed(&triples, 0.8, 0.015).unwrap();
        assert_eq!(packed[0].to_bits(), expected.origin.x.to_bits());
        assert_eq!(packed[1].to_bits(), expected.origin.y.to_bits());
        assert_eq!(packed[2].to_bits(), expected.width.to_bits());
        assert_eq!(packed[3].to_bits(), expected.height.to_bits());
        assert!(packed[4].is_nan());
        assert_eq!(packed[5] as usize, expected.input_samples);
        assert_eq!(packed[6] as usize, expected.network.edges.len());
        assert_eq!(packed[7] as usize, expected.width_profile.len());
    }

    #[test]
    fn monotonic_straight_projection_fits_single_edge_and_preserves_pressure_peaks() {
        let cases = [
            // Retracted horizontal pullback: (0,0) -> (50,0) -> (70,0)
            vec![
                Sample { x: 0.0, y: 0.0, pressure: 0.5 },
                Sample { x: 50.0, y: 0.0, pressure: 0.5 },
                Sample { x: 70.0, y: 0.0, pressure: 0.5 },
            ],
            // Short marker straight line after pullback retraction: (0,0) -> (15,0) -> (25,0)
            vec![
                Sample { x: 0.0, y: 0.0, pressure: 0.5 },
                Sample { x: 15.0, y: 0.0, pressure: 0.5 },
                Sample { x: 25.0, y: 0.0, pressure: 0.5 },
            ],
            // Diagonal line with interior pressure peak
            vec![
                Sample { x: 10.0, y: 20.0, pressure: 0.2 },
                Sample { x: 45.0, y: 36.5, pressure: 0.9 },
                Sample { x: 80.0, y: 53.0, pressure: 0.5 },
            ],
            // Reverse-direction straight line
            vec![
                Sample { x: 100.0, y: 0.0, pressure: 0.3 },
                Sample { x: 40.0, y: 0.0, pressure: 0.8 },
                Sample { x: 0.0, y: 0.0, pressure: 0.4 },
            ],
        ];
        for samples in cases {
            let start = samples[0];
            let end = *samples.last().unwrap();
            let peak = samples
                .iter()
                .map(|s| s.pressure)
                .fold(0.0_f64, f64::max);
            let triples: Vec<f64> = samples
                .iter()
                .flat_map(|s| [s.x, s.y, s.pressure])
                .collect();
            let fitted = fit_samples(Request {
                samples,
                tolerance: 0.8,
                pressure_tolerance: 0.015,
            })
            .unwrap();
            let packed = fit_packed(&triples, 0.8, 0.015).unwrap();
            assert_eq!(fitted.network.edges.len(), 1);
            assert_eq!(fitted.network.vertices.len(), 2);
            assert_eq!(packed[6] as usize, 1);
            assert!((fitted.network.vertices[0].x + fitted.origin.x - start.x).abs() < 1e-9);
            assert!((fitted.network.vertices[0].y + fitted.origin.y - start.y).abs() < 1e-9);
            assert!((fitted.network.vertices[1].x + fitted.origin.x - end.x).abs() < 1e-9);
            assert!((fitted.network.vertices[1].y + fitted.origin.y - end.y).abs() < 1e-9);
            let max_left = fitted
                .width_profile
                .iter()
                .map(|w| w.left)
                .fold(0.0_f64, f64::max);
            assert!((max_left - peak * 2.0).abs() < 1e-9);
        }

        // Intentional 180-degree freehand reversals still split at hard corners.
        let folded = fit_samples(Request {
            samples: vec![
                Sample { x: 0.0, y: 0.0, pressure: 0.5 },
                Sample { x: 70.0, y: 0.0, pressure: 0.5 },
                Sample { x: 50.0, y: 0.0, pressure: 0.5 },
                Sample { x: 70.0, y: 0.0, pressure: 0.5 },
            ],
            tolerance: 0.8,
            pressure_tolerance: 0.015,
        })
        .unwrap();
        assert_eq!(folded.network.edges.len(), 3);
    }
}
