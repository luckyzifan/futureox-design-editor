//! Layer color controls, distinct from Figma image-paint adjustments.
//! Saturation -> contrast -> brightness -> hue, in the current working space.
//! The Core Image basis/ordering is recorded by coreimage-color-probe.swift.
//! RGB may remain negative or above reference white; alpha is never adjusted.
use crate::blend::{Pixel, Surface};
use crate::color::{ColorSettings, ColorSpace};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ColorControls {
    /// None operates in working pixels. Sketch bitmap controls use encoded
    /// document RGB; keeping this explicit prevents a global color change.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub space: Option<crate::color::ColorSpace>,
    pub brightness: f64,
    pub contrast: f64,
    pub saturation: f64,
    /// Radians, matching CIHueAdjust and the Sketch archive.
    pub hue: f64,
}
impl Default for ColorControls {
    fn default() -> Self {
        Self {
            space: None,
            brightness: 0.,
            contrast: 1.,
            saturation: 1.,
            hue: 0.,
        }
    }
}
impl ColorControls {
    pub fn validate(&self) -> bool {
        self.space.is_none_or(|s| {
            matches!(
                s,
                crate::color::ColorSpace::Srgb | crate::color::ColorSpace::DisplayP3
            )
        }) && self.brightness.is_finite()
            && (-1. ..=1.).contains(&self.brightness)
            && self.contrast.is_finite()
            && (0. ..=4.).contains(&self.contrast)
            && self.saturation.is_finite()
            && (0. ..=4.).contains(&self.saturation)
            && self.hue.is_finite()
            && self.hue.abs() <= 1e7
    }
    pub fn is_identity(&self) -> bool {
        self.brightness == 0. && self.contrast == 1. && self.saturation == 1. && self.hue == 0.
    }
    /// Three rows of (R,G,B,bias), uploaded verbatim to both GPU backends.
    /// Multiplying bias by the source alpha evaluates straight-color controls
    /// directly on premultiplied pixels, without dividing tiny alpha values.
    pub fn matrix(&self) -> [f32; 12] {
        self.matrix_with_luma([0.2125, 0.7154, 0.0721])
    }
    fn matrix_with_luma(&self, luma: [f32; 3]) -> [f32; 12] {
        if self.is_identity() {
            return [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0.];
        }
        let saturation = self.saturation as f32;
        let contrast = self.contrast as f32;
        let bias = self.brightness as f32 + 0.5 * (1. - contrast);
        let mut controls = [[0_f32; 4]; 3];
        for row in 0..3 {
            for col in 0..3 {
                controls[row][col] = ((1. - saturation) * luma[col]
                    + if row == col { saturation } else { 0. })
                    * contrast;
            }
            controls[row][3] = bias;
        }
        if self.hue == 0. {
            return std::array::from_fn(|i| controls[i / 4][i % 4]);
        }
        let (sin, cos) = (self.hue as f32).sin_cos();
        // These are the native CIHueAdjust coefficients, not the rounded
        // SVG hueRotate matrix (whose green-row sine coefficients differ).
        let sine = [
            [-0.2125, -0.7154, 0.9279],
            [0.1404, 0.1404, -0.2846],
            [-0.7875, 0.7154, 0.0721],
        ];
        let hue: [[f32; 3]; 3] = std::array::from_fn(|row| {
            std::array::from_fn(|col| {
                luma[col]
                    + ((if row == col { 1. } else { 0. }) - luma[col]) * cos
                    + sine[row][col] * sin
            })
        });
        std::array::from_fn(|i| {
            let (row, col) = (i / 4, i % 4);
            (hue[row][0] * controls[0][col] + hue[row][1] * controls[1][col])
                + hue[row][2] * controls[2][col]
        })
    }
    pub fn uniforms(&self, managed: bool, encoded_p3: bool) -> [f32; 40] {
        let mut result = [0_f32; 40];
        result[..12].copy_from_slice(&self.matrix());
        let Some(space) = self.space.filter(|_| managed) else {
            return result;
        };
        if encoded_p3 && space == ColorSpace::DisplayP3 {
            return result;
        }
        result[12] = 1.;
        result[13] = f32::from(encoded_p3);
        let settings = ColorSettings::default();
        let working = if encoded_p3 {
            ColorSpace::LinearP3
        } else {
            ColorSpace::LinearSrgb
        };
        let control = if space == ColorSpace::DisplayP3 {
            ColorSpace::LinearP3
        } else {
            ColorSpace::LinearSrgb
        };
        let to_working = settings.prepare_to_working(working);
        let from_control = settings.prepare_from_working(control);
        let to_control = settings.prepare_to_working(control);
        let from_working = settings.prepare_from_working(working);
        for col in 0..3 {
            let basis = std::array::from_fn(|i| f64::from(i == col));
            let pre = from_control.apply(to_working.apply(basis));
            let post = from_working.apply(to_control.apply(basis));
            for row in 0..3 {
                result[16 + row * 4 + col] = pre[row] as f32;
                result[28 + row * 4 + col] = post[row] as f32;
            }
        }
        result
    }
    fn uses_sketch_glass_tone(&self, _managed: bool, sketch_glass: bool) -> bool {
        // Sketch applies its glass tone controls in the document's encoded
        // color space, including Display P3 archives that carry color
        // management. The managed/Display P3 branches must not switch to the
        // generic full-brightness Rec.709 pipeline.
        sketch_glass && self.contrast == 1. && self.hue == 0.
    }
    fn sketch_glass_adjustment(&self) -> ([f32; 12], f32) {
        // Sketch 2026.4.2 custom glass clamps half of the authored brightness
        // offset in encoded RGB before applying Rec. 601 saturation.
        let saturation = Self {
            brightness: 0.,
            ..*self
        };
        (
            saturation.matrix_with_luma([0.299, 0.587, 0.114]),
            self.brightness as f32 * 0.5,
        )
    }
    pub fn backdrop_uniforms(
        &self,
        managed: bool,
        encoded_p3: bool,
        sketch_glass: bool,
    ) -> [f32; 40] {
        if !self.uses_sketch_glass_tone(managed, sketch_glass) {
            return self.uniforms(managed, encoded_p3);
        }
        let (matrix, brightness) = self.sketch_glass_adjustment();
        let mut result = [0.; 40];
        result[..12].copy_from_slice(&matrix);
        result[14] = 1.; // Clamp the adjusted SDR sample.
        result[15] = brightness; // Offset and clamp before the saturation matrix.
        result
    }
    pub fn apply_backdrop(
        &self,
        surface: &mut Surface,
        settings: Option<ColorSettings>,
        sketch_glass: bool,
    ) {
        if !self.uses_sketch_glass_tone(settings.is_some(), sketch_glass) {
            return self.apply(surface, settings);
        }
        if self.is_identity() {
            return;
        }
        let (matrix, brightness) = self.sketch_glass_adjustment();
        for pixel in &mut surface.pixels {
            let alpha = pixel.0[3];
            if alpha == 0. {
                continue;
            }
            if brightness != 0. {
                let offset = brightness * alpha;
                for channel in &mut pixel.0[..3] {
                    *channel = (*channel + offset).clamp(0., alpha.max(0.));
                }
            }
            let mut adjusted = apply_matrix(*pixel, &matrix);
            let alpha = alpha.clamp(0., 1.);
            for channel in &mut adjusted.0[..3] {
                *channel = channel.clamp(0., alpha);
            }
            adjusted.0[3] = alpha;
            *pixel = adjusted;
        }
    }
    pub fn apply(&self, surface: &mut Surface, settings: Option<ColorSettings>) {
        if self.is_identity() {
            return;
        }
        let matrix = self.matrix();
        let conversion = settings
            .zip(self.space)
            .filter(|(settings, space)| settings.compositing_space != Some(*space))
            .map(|(settings, space)| {
                (
                    settings.prepare_from_working(space),
                    settings.prepare_to_working(space),
                )
            });
        let Some((from_working, to_working)) = &conversion else {
            futureox_design_native_accel::pixel_simd::color_matrix_pixels_3x4(
                &mut surface.pixels,
                &matrix,
            );
            return;
        };
        for pixel in &mut surface.pixels {
            let alpha = pixel.0[3];
            if alpha == 0. {
                continue;
            }
            let input =
                from_working.apply([0, 1, 2].map(|i| f64::from(pixel.0[i]) / f64::from(alpha)));
            let encoded = apply_matrix(
                Pixel([input[0] as f32, input[1] as f32, input[2] as f32, 1.]),
                &matrix,
            );
            let output = to_working.apply([0, 1, 2].map(|i| f64::from(encoded.0[i])));
            *pixel = Pixel([
                output[0] as f32 * alpha,
                output[1] as f32 * alpha,
                output[2] as f32 * alpha,
                alpha,
            ]);
        }
    }
}

pub fn apply_matrix(pixel: Pixel, matrix: &[f32; 12]) -> Pixel {
    let p = pixel.0;
    if p[3] == 0. {
        return pixel;
    }
    Pixel(std::array::from_fn(|i| {
        if i == 3 {
            p[3]
        } else {
            let row = &matrix[i * 4..i * 4 + 4];
            ((p[0] * row[0] + p[1] * row[1]) + p[2] * row[2]) + p[3] * row[3]
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_coreimage_color_vectors() {
        let oracle: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../testing/fixtures/design/coreimage-color-controls-vectors.json"
        ))
        .unwrap();
        for case in oracle["results"].as_array().unwrap() {
            let p: Vec<f64> = serde_json::from_value(case["parameters"].clone()).unwrap();
            let control = ColorControls {
                saturation: p[0],
                brightness: p[1],
                contrast: p[2],
                hue: p[3],
                ..Default::default()
            };
            for (input, expected) in oracle["input"]
                .as_array()
                .unwrap()
                .iter()
                .zip(case["pixels"].as_array().unwrap())
            {
                let input: [f32; 4] = serde_json::from_value(input.clone()).unwrap();
                let expected: [f32; 4] = serde_json::from_value(expected.clone()).unwrap();
                let result = apply_matrix(Pixel(input), &control.matrix()).0;
                for i in 0..4 {
                    assert!(
                        (result[i] - expected[i]).abs() <= 2e-6,
                        "{p:?} {input:?}: {result:?} != {expected:?}"
                    );
                }
                assert_eq!(result[3].to_bits(), input[3].to_bits());
            }
        }
    }
    #[test]
    fn bounds_and_identity() {
        assert!(ColorControls::default().validate());
        for value in [f64::NAN, f64::INFINITY, -0.1, 4.1] {
            assert!(
                !ColorControls {
                    saturation: value,
                    ..Default::default()
                }
                .validate()
            );
        }
        let p = Pixel([2., -0.25, 0.5, 1.]);
        assert_eq!(apply_matrix(p, &ColorControls::default().matrix()), p);
    }
    #[test]
    fn converted_space_matches_legacy_to_working_bits() {
        let settings = ColorSettings::default();
        for space in [
            crate::color::ColorSpace::Srgb,
            crate::color::ColorSpace::DisplayP3,
        ] {
            let control = ColorControls {
                space: Some(space),
                brightness: 0.05,
                contrast: 1.1,
                saturation: 0.9,
                hue: 0.2,
            };
            let mut actual = Surface::new(crate::math::Rect::new(0, 0, 4, 3)).unwrap();
            for (i, pixel) in actual.pixels.iter_mut().enumerate() {
                let v = (i % 17) as f32 / 16.;
                *pixel = Pixel([
                    v * 0.8,
                    v * 0.6,
                    v * 0.4,
                    if i % 5 == 0 {
                        0.
                    } else if i % 3 == 0 {
                        0.5
                    } else {
                        1.
                    },
                ]);
            }
            let mut expected = Surface::new(crate::math::Rect::new(0, 0, 4, 3)).unwrap();
            expected.pixels.clone_from_slice(&actual.pixels);
            control.apply(&mut actual, Some(settings));
            let matrix = control.matrix();
            let from = settings.prepare_from_working(space);
            for pixel in &mut expected.pixels {
                let alpha = pixel.0[3];
                if alpha == 0. {
                    continue;
                }
                let input = from.apply([0, 1, 2].map(|i| f64::from(pixel.0[i]) / f64::from(alpha)));
                let encoded = apply_matrix(
                    Pixel([input[0] as f32, input[1] as f32, input[2] as f32, 1.]),
                    &matrix,
                );
                let output = settings.to_working([0, 1, 2].map(|i| f64::from(encoded.0[i])), space);
                *pixel = Pixel([
                    output[0] as f32 * alpha,
                    output[1] as f32 * alpha,
                    output[2] as f32 * alpha,
                    alpha,
                ]);
            }
            for (a, e) in actual.pixels.iter().zip(&expected.pixels) {
                assert_eq!(a.0.map(f32::to_bits), e.0.map(f32::to_bits));
            }
        }
    }
    #[test]
    fn sketch_glass_tone_keeps_half_brightness_and_rec601_in_managed_p3() {
        let controls = ColorControls {
            space: Some(crate::color::ColorSpace::DisplayP3),
            brightness: 0.4,
            contrast: 1.,
            saturation: 1.5,
            hue: 0.,
        };
        for (managed, encoded_p3) in [(false, false), (true, false), (true, true)] {
            let uniforms = controls.backdrop_uniforms(managed, encoded_p3, true);
            assert_eq!(uniforms[12], 0., "tone path must not add a working-space matrix");
            assert_eq!(uniforms[14], 1., "Sketch tone clamps SDR samples");
            assert!((uniforms[15] - 0.2).abs() < 1e-7, "half brightness offset");
            // Rec.601 saturation at 1.5: row 0 green weight (0.587 - 0.299)*0.5.
            let expected_g = ((1. - 1.5) * 0.587) as f32;
            assert!((uniforms[1] - expected_g).abs() < 1e-6, "{uniforms:?}");
        }
        let mut surface = Surface::new(crate::math::Rect::new(0, 0, 1, 1)).unwrap();
        surface.pixels[0] = Pixel([0.25, 0.375, 0.5, 1.]);
        controls.apply_backdrop(&mut surface, Some(ColorSettings::default()), true);
        let (matrix, brightness) = controls.sketch_glass_adjustment();
        assert!((brightness - 0.2).abs() < 1e-7);
        let shifted = Pixel([
            0.25 + brightness,
            0.375 + brightness,
            0.5 + brightness,
            1.,
        ]);
        let expected = apply_matrix(shifted, &matrix);
        for channel in 0..3 {
            assert!(
                (surface.pixels[0].0[channel] - expected.0[channel]).abs() < 1e-6,
                "channel {channel}: {:?} != {:?}",
                surface.pixels[0],
                expected
            );
        }
    }
    #[test]
    fn native_simd_color_controls_match_scalar_apply_matrix_bits() {
        let control = ColorControls {
            brightness: 0.17,
            contrast: 1.12,
            saturation: 0.83,
            hue: 0.31,
            ..Default::default()
        };
        let mut actual = Surface::new(crate::math::Rect::new(0, 0, 37, 5)).unwrap();
        for (i, pixel) in actual.pixels.iter_mut().enumerate() {
            let a = match i % 9 {
                0 => 0.0,
                1 => -0.0,
                2 => 1.0,
                _ => ((i * 7) % 29) as f32 / 29.0,
            };
            *pixel = Pixel([
                ((i * 5) % 23) as f32 / 23.0,
                ((i * 11) % 31) as f32 / 31.0 - 0.25,
                ((i * 13) % 37) as f32 / 37.0,
                a,
            ]);
        }
        actual.pixels[4] = Pixel([1.5, -0.75, f32::NAN, 0.0]);
        let expected: Vec<_> = actual
            .pixels
            .iter()
            .map(|pixel| apply_matrix(*pixel, &control.matrix()))
            .collect();
        control.apply(&mut actual, None);
        for (a, e) in actual.pixels.iter().zip(&expected) {
            for c in 0..4 {
                if a.0[c].is_nan() && e.0[c].is_nan() {
                    continue;
                }
                assert_eq!(
                    a.0[c].to_bits(),
                    e.0[c].to_bits(),
                    "channel {c}: {a:?} != {e:?}"
                );
            }
        }
    }
}
