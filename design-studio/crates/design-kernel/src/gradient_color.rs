//! Sketch's Perceptual and Vibrant interpolation use straight color, with
//! alpha interpolated separately. D65 Oklab matrices from Björn Ottosson,
//! https://bottosson.github.io/posts/oklab/ . The working-space conversion
//! belongs to the existing color pipeline.
use crate::{
    blend::Pixel,
    color::{self, ColorSettings, ColorSpace},
    scene::{Document, GradientInterpolation, Paint},
};
use std::f64::consts::{PI, TAU};

fn to_lab([r, g, b]: [f64; 3]) -> [f64; 3] {
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ]
}

pub(crate) fn lab_to_cones([light, a, b]: [f64; 3]) -> [f64; 3] {
    [
        light + 0.3963377774 * a + 0.2158037573 * b,
        light - 0.1055613458 * a - 0.0638541728 * b,
        light - 0.0894841775 * a - 1.2914855480 * b,
    ]
}

pub(crate) fn cones_to_rgb([l, m, s]: [f64; 3]) -> [f64; 3] {
    [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ]
}

pub(crate) fn perceptual_rgb(mut coordinates: [f64; 3], polar: bool) -> [f64; 3] {
    if polar {
        let (sin, cos) = coordinates[2].sin_cos();
        coordinates = [coordinates[0], coordinates[1] * cos, coordinates[1] * sin];
    }
    cones_to_rgb(lab_to_cones(coordinates).map(|v| v.powi(3)))
}

#[derive(Clone)]
pub(crate) struct Ramp {
    mode: GradientInterpolation,
    colors: Vec<([f64; 3], f64)>,
    space: Option<ColorSettings>,
}

pub(crate) fn sorted_stops(stops: &[crate::scene::Stop]) -> Vec<&crate::scene::Stop> {
    let mut ordered: Vec<_> = stops.iter().collect();
    // Canonicalize -0.0 to +0.0 so stable merge-sort preserves authored step-stop order.
    ordered.sort_by(|l, r| (l.offset + 0.0).total_cmp(&(r.offset + 0.0)));
    ordered
}

impl Ramp {
    pub(crate) fn new(
        paint: &Paint,
        space: Option<ColorSettings>,
    ) -> Result<Option<Box<Self>>, String> {
        let Some(mode) = paint.color_interpolation else {
            return Ok(None);
        };
        if !matches!(
            paint.kind.as_str(),
            "linear" | "angular" | "radial" | "diamond"
        ) {
            return Ok(None);
        }
        let polar = mode == GradientInterpolation::Oklch;
        let linear_transform =
            space.map(|settings| settings.prepare_from_working(ColorSpace::LinearSrgb));
        let stops = sorted_stops(&paint.stops);
        let colors = stops
            .iter()
            .map(|stop| {
                let [r, g, b, alpha] = match space {
                    None => color::unmanaged_straight(&stop.color)?,
                    Some(settings) => settings.parse_straight(&stop.color)?,
                }
                .map(f64::from);
                let rgb = [r, g, b];
                if mode == GradientInterpolation::Rgb {
                    return Ok((rgb, alpha));
                }
                let linear = match &linear_transform {
                    Some(transform) => transform.apply(rgb),
                    None => rgb.map(color::srgb_decode),
                };
                let [l, a, b] = to_lab(linear);
                Ok((
                    if polar {
                        [l, a.hypot(b), b.atan2(a)]
                    } else {
                        [l, a, b]
                    },
                    alpha,
                ))
            })
            .collect::<Result<_, String>>()?;
        Ok(Some(Box::new(Self {
            mode,
            colors,
            space,
        })))
    }

    pub(crate) fn endpoints(&self, left: usize, right: usize) -> ([f64; 3], [f64; 3]) {
        let mut a = self.colors[left].0;
        let mut b = self.colors[right].0;
        if self.mode == GradientInterpolation::Oklch {
            // Near-neutral stops borrow the chromatic stop's hue.
            if a[1] < 0.000004 {
                a[2] = b[2];
            }
            if b[1] < 0.000004 {
                b[2] = a[2];
            }
            if b[2] - a[2] > PI {
                b[2] -= TAU;
            } else if b[2] - a[2] < -PI {
                b[2] += TAU;
            }
        }
        (a, b)
    }

    pub(crate) fn sample(&self, left: usize, right: usize, t: f32) -> Pixel {
        let t = f64::from(t);
        let (a, b) = self.endpoints(left, right);
        let (la, ra) = (self.colors[left].1, self.colors[right].1);
        let lab = std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t);
        if self.mode == GradientInterpolation::Rgb {
            let alpha = la + (ra - la) * t;
            return Pixel(
                [lab[0] * alpha, lab[1] * alpha, lab[2] * alpha, alpha].map(|n| n as f32),
            );
        }
        let linear = perceptual_rgb(lab, self.mode == GradientInterpolation::Oklch);
        let rgb = match self.space {
            None => linear.map(|x| color::srgb_encode(x.clamp(0., 1.))),
            Some(settings) => settings.linear_srgb_to_working(linear),
        };
        let alpha = la + (ra - la) * t;
        Pixel([rgb[0] * alpha, rgb[1] * alpha, rgb[2] * alpha, alpha].map(|n| n as f32))
    }
}

pub(crate) fn requires_schema38(doc: &Document) -> bool {
    let present = |p: &Paint| p.color_interpolation.is_some();
    let raw = |p: &serde_json::Value| p.get("colorInterpolation").is_some_and(|v| !v.is_null());
    let array = |v: &serde_json::Value| v.as_array().is_some_and(|a| a.iter().any(raw));
    doc.nodes.values().any(|n| {
        n.fills.iter().any(present)
            || n.strokes.iter().any(|s| present(&s.paint))
            || n.instance.as_ref().is_some_and(|i| {
                i.overrides.values().any(|o| {
                    o.get("fills").is_some_and(array)
                        || o.get("strokes")
                            .and_then(serde_json::Value::as_array)
                            .is_some_and(|strokes| {
                                strokes.iter().any(|s| s.get("paint").is_some_and(raw))
                            })
                })
            })
    }) || doc.design_system.as_ref().is_some_and(|ds| {
        ds.styles.values().any(|s| {
            raw(&s.value) || array(&s.value) || s.strokes.iter().any(|s| present(&s.paint))
        })
    }) || doc
        .animations
        .iter()
        .flat_map(|a| &a.tracks)
        .flat_map(|t| &t.keyframes)
        .any(|k| {
            k.value.fills.iter().any(present) || k.value.strokes.iter().any(|s| present(&s.paint))
        })
}

#[cfg(test)]
mod ramp_preparation_tests {
    use super::*;
    use crate::scene::{GradientInterpolation, Stop};

    #[test]
    fn prepared_linear_srgb_matches_per_stop_from_working_bits() {
        let settings = ColorSettings {
            document_space: ColorSpace::DisplayP3,
            reference_white_nits: 203.,
            peak_luminance_nits: 1000.,
            compositing_space: Some(ColorSpace::DisplayP3),
        };
        for mode in [
            GradientInterpolation::Rgb,
            GradientInterpolation::Oklab,
            GradientInterpolation::Oklch,
        ] {
            let paint = Paint {
                transform: None,
                id: "g".into(),
                kind: "linear".into(),
                color: "#000000".into(),
                opacity: 1.0,
                visible: true,
                angle: 0.0,
                stops: vec![
                    Stop {
                        offset: 0.0,
                        color: "color(display-p3 0.2 0.4 0.8)".into(),
                    },
                    Stop {
                        offset: 0.5,
                        color: "color(srgb 0.9 0.1 0.3 / 0.7)".into(),
                    },
                    Stop {
                        offset: 1.0,
                        color: "color(display-p3 0.75 -0.1 0.45)".into(),
                    },
                ],
                image: None,
                video: None,
                video_settings: None,
                fit: "cover".into(),
                blend: "normal".into(),
                adjust: None,
                tile: None,
                color_interpolation: Some(mode),
                spread_method: None,
                source_node_id: None,
                mesh: None,
                shader: None,
            };
            let ramp = Ramp::new(&paint, Some(settings)).unwrap().unwrap();
            let ordered = sorted_stops(&paint.stops);
            for (index, stop) in ordered.iter().enumerate() {
                if mode == GradientInterpolation::Rgb {
                    continue;
                }
                let [r, g, b, _] = settings.parse_straight(&stop.color).unwrap().map(f64::from);
                let rgb = [r, g, b];
                let linear = space_from(settings).from_working(rgb, ColorSpace::LinearSrgb);
                let expected = to_lab(linear);
                let actual = ramp.colors[index].0;
                let expected = if mode == GradientInterpolation::Oklch {
                    [
                        expected[0],
                        expected[1].hypot(expected[2]),
                        expected[2].atan2(expected[1]),
                    ]
                } else {
                    expected
                };
                assert_eq!(
                    actual.map(f64::to_bits),
                    expected.map(f64::to_bits),
                    "{mode:?} stop {index}"
                );
            }
        }
    }

    fn space_from(settings: ColorSettings) -> ColorSettings {
        settings
    }
}
