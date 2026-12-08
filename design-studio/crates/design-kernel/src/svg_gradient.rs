//! Portable SVG 1.1/2 color-interpolation has no Oklab or Oklch operator.
//! Approximate only explicitly requested straight, bounded sRGB gradients.
//! Error refers to each unpremultiplied encoded channel before rasterization.
use crate::{
    color::{ColorSpace, parse, srgb_encode},
    gradient_color::{Ramp, cones_to_rgb, lab_to_cones, perceptual_rgb},
    scene::{GradientInterpolation, Paint, Stop},
};
use std::array::from_fn;

type Triple = [f64; 3];
pub const CHANNEL_ERROR: f64 = 0.5 / 255.;
pub const MAX_STOPS: usize = 4096;

#[derive(Clone, Copy, Debug, serde::Serialize)]
pub struct SvgStop {
    pub offset: f64,
    pub rgb: Triple,
    pub alpha: f64,
}

fn decode(s: &Stop) -> Result<SvgStop, String> {
    let (profile, mut rgb, alpha) = parse(&s.color, ColorSpace::Srgb)?;
    if profile != ColorSpace::Srgb || rgb.iter().any(|c| !(0. ..=1.).contains(c)) {
        return Err("Compatible SVG requires bounded sRGB stops".into());
    }
    // Undo the f32 pixel conversion of the hex parser at original knots.
    if s.color.starts_with('#') {
        rgb = rgb.map(|x| (x * 255.).round() / 255.);
    }
    Ok(SvgStop {
        offset: s.offset + 0.0,
        rgb,
        alpha,
    })
}

// Bound a linear map using the absolute values of its actual coefficients.
fn absolute(f: impl Fn(Triple) -> Triple, x: Triple) -> Triple {
    let basis = [f([1., 0., 0.]), f([0., 1., 0.]), f([0., 0., 1.])];
    from_fn(|i| (0..3).map(|j| x[j] * basis[j][i].abs()).sum())
}

fn encode(x: f64) -> f64 {
    srgb_encode(x.clamp(0., 1.))
}
const KNEE: f64 = 0.0031308;

// An upper bound on |g(f(t))-lerp(g(f(a)),g(f(b)))|. Here f is a
// linear-light channel and g is the clipped sRGB transfer function.
// The raw curve differs from its chord by at most raw_error. Bound the
// effect of this difference using max |g'| over the expanded chord.
fn encoded_error(start: f64, end: f64, raw_error: f64) -> f64 {
    let (a, b) = (start.min(end), start.max(end));
    let low = a - raw_error;
    if low >= 1. || b + raw_error <= 0. {
        return 0.;
    }
    let slope = if low <= KNEE {
        12.92
    } else {
        (1.055 / 2.4) * low.powf(1. / 2.4 - 1.)
    };
    let raw = raw_error * slope;
    if b == a {
        return raw;
    }
    // g of the chord is piecewise constant, linear or concave. Its
    // deviation from the encoded chord has extrema only at the breakpoints
    // and where g' equals the slope of the encoded chord.
    let (ga, gb) = (encode(a), encode(b));
    let secant = (gb - ga) / (b - a);
    let stationary = if secant > 0. {
        (secant * 2.4 / 1.055).powf(1. / (1. / 2.4 - 1.))
    } else {
        0.
    };
    let transfer = [0., KNEE, 1., stationary]
        .into_iter()
        .filter(|x| a < *x && *x < b)
        .map(|x| (encode(x) - (ga + (gb - ga) * ((x - a) / (b - a)))).abs())
        .fold(0_f64, f64::max);
    raw + transfer
}

struct Segment {
    a: Triple,
    delta: Triple,
    polar: bool,
    curvature: Triple,
    start: SvgStop,
    end: SvgStop,
}
#[derive(Clone, Copy)]
struct Knot {
    t: f64,
    linear: Triple,
    stop: SvgStop,
}

impl Segment {
    fn new(a: Triple, b: Triple, polar: bool, start: SvgStop, end: SvgStop) -> Self {
        let delta: Triple = from_fn(|i| b[i] - a[i]);
        let mut bounds: Triple = from_fn(|i| a[i].abs().max(b[i].abs()));
        let mut first = delta.map(f64::abs);
        let mut second = [0.; 3];
        if polar {
            // Differentiate C cos(h) and C sin(h) twice. L, C and h are
            // affine on this interval after the sampler's hue adjustment.
            let (c, dc, dh) = (bounds[1], first[1], first[2]);
            bounds[2] = c;
            first[1] = dc + c * dh;
            first[2] = first[1];
            second[1] = 2. * dc * dh + c * dh * dh;
            second[2] = second[1];
        }
        let u = absolute(lab_to_cones, bounds);
        let v = absolute(lab_to_cones, first);
        let w = absolute(lab_to_cones, second);
        // |(u³)''| <= 6 |u| |u'|² + 3 |u|² |u''|.
        let curvature = absolute(
            cones_to_rgb,
            from_fn(|i| 6. * u[i] * v[i] * v[i] + 3. * u[i] * u[i] * w[i]),
        );
        Self {
            a,
            delta,
            polar,
            curvature,
            start,
            end,
        }
    }
    fn knot(&self, t: f64) -> Knot {
        let linear = perceptual_rgb(from_fn(|i| self.a[i] + t * self.delta[i]), self.polar);
        let stop = if t == 0. {
            self.start
        } else if t == 1. {
            self.end
        } else {
            SvgStop {
                offset: self.start.offset + t * (self.end.offset - self.start.offset),
                rgb: linear.map(encode),
                alpha: self.start.alpha + t * (self.end.alpha - self.start.alpha),
            }
        };
        Knot { t, linear, stop }
    }
    fn append(&self, l: Knot, r: Knot, out: &mut Vec<SvgStop>, depth: u32) -> Result<(), String> {
        // Linear interpolation remainder <= max |f''| (b-a)^2 / 8.
        // Allow for the original endpoint color, numerical roundoff, and
        // the less-than-3e-8 jump between the two sRGB transfer branches.
        let h = (r.t - l.t).powi(2) / 8.;
        let within = (0..3).all(|i| {
            let endpoint = (l.stop.rgb[i] - encode(l.linear[i]))
                .abs()
                .max((r.stop.rgb[i] - encode(r.linear[i])).abs());
            encoded_error(l.linear[i], r.linear[i], self.curvature[i] * h) + endpoint + 1e-5
                <= CHANNEL_ERROR
        });
        if out.len() >= MAX_STOPS {
            return Err("Compatible SVG exceeds the stop budget".into());
        }
        if within {
            out.push(r.stop);
            return Ok(());
        }
        let m = self.knot((l.t + r.t) * 0.5);
        if depth >= 20 || m.stop.offset <= l.stop.offset || m.stop.offset >= r.stop.offset {
            return Err("Cannot bound the SVG interpolation error".into());
        }
        self.append(l, m, out, depth + 1)?;
        self.append(m, r, out, depth + 1)
    }
}

pub fn stops(paint: &Paint) -> Result<Vec<SvgStop>, String> {
    if !matches!(paint.kind.as_str(), "linear" | "radial")
        || !matches!(
            paint.color_interpolation,
            Some(GradientInterpolation::Oklab | GradientInterpolation::Oklch)
        )
        || paint.blend != "normal"
        || !(2..=64).contains(&paint.stops.len())
        || paint.stops.iter().any(|s| !(0. ..=1.).contains(&s.offset))
    {
        return Err("Unsupported compatible SVG gradient".into());
    }
    let originals = crate::gradient_color::sorted_stops(&paint.stops)
        .into_iter()
        .map(decode)
        .collect::<Result<Vec<_>, _>>()?;
    let ramp = Ramp::new(paint, None)?.ok_or("Missing SVG interpolation")?;
    let polar = paint.color_interpolation == Some(GradientInterpolation::Oklch);
    let mut out = vec![originals[0]];
    for (i, pair) in originals.windows(2).enumerate() {
        let (start, end) = (pair[0], pair[1]);
        if start.offset == end.offset {
            // Coincident authored stops are a step, never a zero-length
            // interpolation interval or an opportunity to erase a knot.
            if out.len() >= MAX_STOPS {
                return Err("Compatible SVG exceeds the stop budget".into());
            }
            out.push(end);
            continue;
        }
        if end.offset - start.offset < 1e-7 {
            return Err("SVG gradient knots cannot be separated safely".into());
        }
        let (a, b) = ramp.endpoints(i, i + 1);
        let s = Segment::new(a, b, polar, start, end);
        s.append(s.knot(0.), s.knot(1.), &mut out, 0)?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn paint(a: &str, b: &str, mode: &str) -> Paint {
        serde_json::from_value(
            json!({"kind":"linear","color":"#000000","colorInterpolation":mode,
            "stops":[{"offset":0,"color":a},{"offset":1,"color":b}]}),
        )
        .unwrap()
    }

    #[test]
    fn portable_svg_segments_follow_the_kernel_including_neutral_and_clipped_turns() {
        let mut cases = vec![
            ("#ff0000".into(), "#0000ff".into()),
            ("#000000".into(), "#ffffff".into()),
            ("#888888".into(), "#0066cc".into()),
            ("#cc0006".into(), "#cc0800".into()),
            (
                "color(srgb 1 0 0 / 0)".into(),
                "color(srgb 0.214123456789 0.75 0.3 / 0.7)".into(),
            ),
        ];
        let mut seed = 17u32;
        let mut random = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            format!("#{:06x}", seed & 0xffffff)
        };
        for _ in 0..128 {
            cases.push((random(), random()));
        }
        for mode in ["oklab", "oklch"] {
            let mut max = 0_f64;
            for (a, b) in &cases {
                let p = paint(a, b, mode);
                let ramp = Ramp::new(&p, None).unwrap().unwrap();
                let knots = stops(&p).unwrap();
                let mut i = 1;
                for k in 0..=4096 {
                    let t = f64::from(k) / 4096.;
                    while knots[i].offset < t {
                        i += 1;
                    }
                    let (l, r) = (knots[i - 1], knots[i]);
                    let at = (t - l.offset) / (r.offset - l.offset);
                    let alpha = l.alpha + (r.alpha - l.alpha) * at;
                    let expected = ramp.sample(0, 1, t as f32).0;
                    assert!((f64::from(expected[3]) - alpha).abs() < 1e-6);
                    for c in 0..3 {
                        let channel = (l.rgb[c] + at * (r.rgb[c] - l.rgb[c])) * alpha;
                        max = max.max((channel - f64::from(expected[c])).abs());
                    }
                }
            }
            eprintln!(
                "{mode} maximum sampled premultiplied channel error: {} / 255",
                max * 255.
            );
            assert!(max <= CHANNEL_ERROR);
        }
    }

    #[test]
    fn portable_svg_preserves_coincident_stops_and_rejects_uncertifiable_inputs() {
        let mut p = paint("#ff0000", "#0000ff", "oklch");
        p.stops[0].offset = 0.5;
        p.stops.insert(
            1,
            Stop {
                offset: 0.5,
                color: "color(srgb 0.123456789 0 1 / 0)".into(),
            },
        );
        let generated = stops(&p).unwrap();
        assert_eq!(generated[0].offset, generated[1].offset);
        assert_eq!(generated[1].alpha, 0.);
        assert_eq!(generated[1].rgb[0], 0.123456789);
        p.stops[1].offset += 1e-10;
        assert!(stops(&p).is_err());
        p.stops[1].offset = 0.6;
        for color in [
            "color(display-p3 0 1 0)",
            "color(srgb 1.1 0 0)",
            "color(srgb 0 -0.1 1)",
        ] {
            p.stops[1].color = color.into();
            assert!(stops(&p).is_err());
        }
    }
}
