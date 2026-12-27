//! Measured SDR linear-gradient source arithmetic.
//!
//! The lookup is paint data, not a rasterized color image: CPU, WebGPU and
//! WebGL independently sample it and apply the same dither mathematics. The
//! only sine table belongs to `texture_noise`; this module does not duplicate
//! it. Radial/angular/diamond gradients and managed/HDR interpolation are not
//! established by these controls. Callers retain their constant-fill shortcut.
//!
//! Full PNG validation additionally requires the ordered four-pass export
//! accumulator. A source color here must not be mistaken for an export pixel.
#![forbid(unsafe_code)]

use crate::figma_sampling::{
    GRADIENT_LUT_WIDTH, GradientStop, fraction_q8, gradient_lut, sample_q8,
};
use crate::texture_noise::{self, SineMode};
use crate::{
    math::{Point, Rect, Transform},
    scene::{Node, Paint},
};
use std::fmt;

/// Exact normalized axis and diagonal matrices can encode the same scalar gradient.
/// Keep authored matrices intact; only the sampling plan reads this value.
pub(crate) fn canonical_angle(paint: &Paint) -> Option<f64> {
    match paint.transform {
        None if paint.angle.is_finite() && paint.angle.rem_euclid(45.) == 0. => Some(paint.angle),
        Some(m) if m.0 == [1., 0., 0., 1., 0., 0.] => Some(0.),
        Some(m) if m.0 == [0., 1., -1., 0., 1., 0.] => Some(90.),
        Some(m) if paint.kind == "linear" => {
            // The stored matrix maps gradient (t, s) to node (u, v). For
            // u = t + c*s + x and v = t - c*s - x, t is exactly (u + v)/2.
            // The perpendicular handle does not affect a linear gradient.
            let [a, b, c, d, x, y] = m.0;
            (a == 1. && b == 1. && c == -d && x == -y && x.is_finite() && m.inverse().is_ok())
                .then_some(45.)
        }
        _ => None,
    }
}
/// The diagonal/axis mapping is established by offset and two-axis controls.
/// Other paint transforms retain their existing coordinate implementation.
pub fn supported(paint: &Paint, matrix: Transform) -> bool {
    paint.kind == "linear"
        && paint.opacity.is_finite()
        && (0. ..=1.).contains(&paint.opacity)
        && paint
            .spread_method
            .is_none_or(|spread| spread == crate::scene::GradientSpread::Pad)
        && paint.color_interpolation.is_none()
        && paint.blend == "normal"
        && canonical_angle(paint).is_some()
        && paint.constant_color().is_none()
        && !paint.stops.is_empty()
        && paint
            .stops
            .iter()
            .all(|stop| stop.offset.is_finite() && (0. ..=1.).contains(&stop.offset))
        && matrix.0.iter().all(|v| v.is_finite())
        && matrix.0[1] == 0.
        && matrix.0[2] == 0.
        && matrix.0[0] > 0.
        && matrix.0[3] > 0.
}

/// The measured device export blends a single partially opaque gradient on
/// this leaf directly into its backdrop, with one UNORM quantization.
pub(crate) fn direct_partial_leaf(
    node: &Node,
    matrix: Transform,
    profile: crate::fidelity::RasterProfile,
) -> bool {
    if !profile.is_device_export()
        || node.kind != "rectangle"
        || node.opacity != 1.
        || !matches!(node.blend.as_str(), "normal" | "pass-through")
        || node.mask
        || node.boolean_operation.is_some()
        || !node.children.is_empty()
        || node.effects.iter().any(|effect| effect.visible)
        || crate::individual_stroke::node_has_visible_stroke(node)
    {
        return false;
    }
    let mut visible = node.fills.iter().filter(|paint| paint.visible);
    let Some(paint) = visible.next() else {
        return false;
    };
    visible.next().is_none() && paint.opacity > 0. && paint.opacity < 1. && supported(paint, matrix)
}

pub fn from_paint(paint: &Paint) -> Result<LinearGradient, String> {
    let mut stops = paint
        .stops
        .iter()
        .map(|stop| {
            Ok(GradientStop {
                offset: stop.offset as f32,
                color: crate::color::unmanaged_straight(&stop.color)?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    stops.sort_by(|a, b| a.offset.total_cmp(&b.offset));
    LinearGradient::new(&stops).map_err(|e| e.to_string())
}

pub struct Coordinates {
    inverse: Transform,
    size: [f32; 2],
    direction: u32,
    sample: [f64; 2],
    software: bool,
}
impl Coordinates {
    pub fn new(
        rect: Rect,
        matrix: Transform,
        size: [f64; 2],
        paint: &Paint,
        sample: usize,
    ) -> Result<Self, String> {
        Self::with_raster(rect, matrix, size, paint, sample, false)
    }

    pub fn with_raster(
        rect: Rect,
        matrix: Transform,
        size: [f64; 2],
        paint: &Paint,
        sample: usize,
        software: bool,
    ) -> Result<Self, String> {
        let size_f32 = size.map(|v| v as f32);
        if !supported(paint, matrix)
            || size
                .iter()
                .any(|v| !v.is_finite() || *v <= 0. || *v > 10_000_000.)
            || size_f32.iter().any(|v| !v.is_finite() || *v <= 0.0_f32)
        {
            return Err("Unsupported measured gradient coordinates".into());
        }
        let &(x, y) = crate::fidelity::SAMPLE_OFFSETS
            .get(sample)
            .ok_or("Invalid gradient sample")?;
        Ok(Self {
            inverse: matrix.inverse_composed(rect)?,
            size: size_f32,
            direction: (canonical_angle(paint)
                .ok_or("Unsupported gradient transform")?
                .rem_euclid(360.)
                / 45.) as u32,
            sample: [x, y],
            software,
        })
    }
    pub fn at(&self, x: i32, y: i32) -> Result<[f32; 4], String> {
        let q = self.inverse.point(Point::new(
            f64::from(x) + self.sample[0],
            f64::from(y) + self.sample[1],
        ));
        let u = q.x as f32 / self.size[0];
        let v = q.y as f32 / self.size[1];
        let t = match self.direction {
            0 => u,
            1 => (u + v) * 0.5,
            2 => v,
            3 => ((1. - u) + v) * 0.5,
            4 => 1. - u,
            5 => ((1. - u) + (1. - v)) * 0.5,
            6 => 1. - v,
            _ => (u + (1. - v)) * 0.5,
        };
        if !t.is_finite() {
            return Err("Non-finite gradient parameter".into());
        }
        let noise = reduced_dither_offset(x, y, self.software);
        Ok([t, noise, 0., 0.])
    }

    /// Exact dense parameter grid for the measured axis/diagonal linear
    /// gradients. `supported` constrains the matrix to a positive diagonal
    /// affine inverse, so `u` is a pure column value and `v` a pure row value.
    /// Precomputing them (and the dither phases) removes the per-pixel f64
    /// affine hit and f32 division without changing any operation order:
    /// `m[0] * px` is nonzero for every sample, so adding `m[2] * py` (±0)
    /// leaves the same bits before the translation. Anything outside that
    /// proven domain falls back to the original per-pixel sampler.
    fn dense_field(&self, rect: Rect) -> Result<Option<Vec<f32>>, String> {
        let Some(right) = rect.checked_right() else {
            return Ok(None);
        };
        let Some(bottom) = rect.checked_bottom() else {
            return Ok(None);
        };
        let Some(pixels) = (rect.w as usize).checked_mul(rect.h as usize) else {
            return Ok(None);
        };
        let Some(count) = pixels.checked_mul(4) else {
            return Ok(None);
        };
        if count > 16_777_216 {
            return Ok(None);
        }
        if pixels == 0 {
            return Ok(Some(Vec::new()));
        }
        let m = self.inverse.0;
        if m[1] != 0.0 || m[2] != 0.0 {
            return Ok(None);
        }
        let mut u_values = Vec::new();
        u_values
            .try_reserve_exact(rect.w as usize)
            .map_err(|_| "Parameter field allocation failed".to_string())?;
        let mut x_phases: Vec<u32> = Vec::new();
        x_phases
            .try_reserve_exact(rect.w as usize)
            .map_err(|_| "Parameter field allocation failed".to_string())?;
        for x in rect.x..right {
            let px = f64::from(x) + self.sample[0];
            let x_part = m[0] * px;
            if x_part == 0.0 || !x_part.is_finite() {
                return Ok(None);
            }
            let qx = x_part + m[4];
            let u = qx as f32 / self.size[0];
            if !u.is_finite() {
                return Ok(None);
            }
            u_values.push(u);
            x_phases.push(x.rem_euclid(DITHER_PHASE) as u32);
        }
        let mut v_values = Vec::new();
        v_values
            .try_reserve_exact(rect.h as usize)
            .map_err(|_| "Parameter field allocation failed".to_string())?;
        let mut y_phases: Vec<u32> = Vec::new();
        y_phases
            .try_reserve_exact(rect.h as usize)
            .map_err(|_| "Parameter field allocation failed".to_string())?;
        for y in rect.y..bottom {
            let py = f64::from(y) + self.sample[1];
            let y_part = m[3] * py;
            if y_part == 0.0 || !y_part.is_finite() {
                return Ok(None);
            }
            let qy = y_part + m[5];
            let v = qy as f32 / self.size[1];
            if !v.is_finite() {
                return Ok(None);
            }
            v_values.push(v);
            y_phases.push(y.rem_euclid(DITHER_PHASE) as u32);
        }
        let table = dither_table(self.software);
        let direction = self.direction;
        #[cfg(not(target_arch = "wasm32"))]
        {
            return futureox_design_native_accel::figma_gradient_dense_field(
                rect.w as usize,
                rect.h as usize,
                direction,
                &u_values,
                &v_values,
                &x_phases,
                &y_phases,
                table,
                DITHER_PHASE_SIDE,
            )
            .map(Some)
            .map_err(str::to_string);
        }
        #[cfg(target_arch = "wasm32")]
        {
            let values = crate::sampling::parameter_grid(rect, |x, y| {
                let col = (x - rect.x) as usize;
                let row = (y - rect.y) as usize;
                let u = u_values[col];
                let v = v_values[row];
                let t = match direction {
                    0 => u,
                    1 => (u + v) * 0.5,
                    2 => v,
                    3 => ((1. - u) + v) * 0.5,
                    4 => 1. - u,
                    5 => ((1. - u) + (1. - v)) * 0.5,
                    6 => 1. - v,
                    _ => (u + (1. - v)) * 0.5,
                };
                let noise =
                    table[y_phases[row] as usize * DITHER_PHASE_SIDE + x_phases[col] as usize];
                Ok([t, noise, 0., 0.])
            })?;
            Ok(Some(values))
        }
    }
}

pub fn field(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    paint: &Paint,
    sample: usize,
) -> Result<Vec<f32>, String> {
    field_with_raster(rect, matrix, size, paint, sample, false)
}

pub fn field_with_raster(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    paint: &Paint,
    sample: usize,
    software: bool,
) -> Result<Vec<f32>, String> {
    let coordinates = Coordinates::with_raster(rect, matrix, size, paint, sample, software)?;
    if let Some(values) = coordinates.dense_field(rect)? {
        return Ok(values);
    }
    crate::sampling::parameter_grid(rect, |x, y| coordinates.at(x, y))
}

#[derive(Clone, Debug, PartialEq)]
pub enum Error {
    InvalidInput(&'static str),
    Lookup(String),
    Sine(texture_noise::Error),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(stage) => write!(f, "invalid linear-gradient input: {stage}"),
            Self::Lookup(message) => f.write_str(message),
            Self::Sine(error) => error.fmt(f),
        }
    }
}
impl std::error::Error for Error {}

/// Straight SDR stops, interpolated and premultiplied into the measured
/// 1024-by-2 high/low-byte lookup. One instance can be reused across passes.
#[derive(Clone, Debug)]
pub struct LinearGradient {
    lookup: Vec<u8>,
}

impl LinearGradient {
    pub fn new(stops: &[GradientStop]) -> Result<Self, Error> {
        Ok(Self {
            lookup: gradient_lut(stops).map_err(Error::Lookup)?,
        })
    }

    /// Upload these 8192 bytes as a 1024-by-2 RGBA8 lookup. Each rendering
    /// backend performs its own sampling; do not upload CPU-painted pixels.
    pub fn lookup_bytes(&self) -> &[u8] {
        &self.lookup
    }

    /// Sample the authored linear parameter, already evaluated in binary32.
    /// For a horizontal export control, t=(source_x+sample_x)/(2*output_width).
    /// No half-texel correction is added to t. Addressing clamps at the ends.
    pub fn sample(&self, t: f32) -> Result<[f32; 4], Error> {
        self.sample_with_raster(t, false)
    }

    pub fn sample_with_raster(&self, t: f32, software: bool) -> Result<[f32; 4], Error> {
        if !t.is_finite() {
            return Err(Error::InvalidInput("linear parameter"));
        }
        // Keep multiply and subtract separate: shader contraction of this
        // coordinate expression is not part of the measured contract.
        let scaled = t.clamp(0.0, 1.0) * GRADIENT_LUT_WIDTH as f32;
        let coordinate = (scaled - 0.5).clamp(0.0, (GRADIENT_LUT_WIDTH - 1) as f32);
        let left = coordinate.floor() as usize;
        let right = (left + 1).min(GRADIENT_LUT_WIDTH - 1);
        let wx = fraction_q8(coordinate - left as f32);
        let pixel = |row: usize, column: usize| -> [u8; 4] {
            let offset = (row * GRADIENT_LUT_WIDTH + column) * 4;
            self.lookup[offset..offset + 4].try_into().unwrap()
        };
        // v=.25+.5/256 on a two-row texture gives Q8 vertical weight exactly1.
        let sample = if software {
            crate::software_raster::sample_q8
        } else {
            sample_q8
        };
        Ok(sample(
            [
                pixel(0, left),
                pixel(0, right),
                pixel(1, left),
                pixel(1, right),
            ],
            wx,
            1,
        ))
    }

    /// Return one source-frame float RGBA value. `source_pixel` is the integer
    /// export-viewport pixel; dither uses its center and does not follow the
    /// geometry jitter. The caller encodes this source value into RGBA8.
    pub fn paint(&self, t: f32, opacity: f32, source_pixel: [u32; 2]) -> Result<[f32; 4], Error> {
        if !opacity.is_finite() || !(0.0..=1.0).contains(&opacity) {
            return Err(Error::InvalidInput("opacity"));
        }
        let color = self.sample(t)?.map(|component| component * opacity);
        if color[3] == 0.0 {
            return Ok(color);
        }
        let offset = dither_offset(source_pixel)?;
        let mut result = color.map(|component| (component + offset).abs().min(1.0));
        if color[3] == 1.0 {
            result[3] = 1.0;
        }
        Ok(result)
    }
}

/// Center-coordinate hash, evaluated with the independently measured sine
/// primitive. The dot product rounds x*12.9898 before fusing y*78.233 with it.
/// Positive pixel centers keep these inputs on the exact Q19 sine nodes;
/// off-grid phases return an error rather than silently interpolate.
pub fn noise_at_pixel(pixel: [u32; 2]) -> Result<f32, Error> {
    // Binary32 must represent the pixel center, including its half fraction.
    if pixel.iter().any(|value| *value >= 8_388_608) {
        return Err(Error::InvalidInput("source pixel center"));
    }
    let x = pixel[0] as f32 + 0.5;
    let y = pixel[1] as f32 + 0.5;
    let argument = y.mul_add(78.233_f32, x * 12.9898_f32);
    let wave = texture_noise::sine(argument, SineMode::RequireGridNode)
        .map_err(Error::Sine)?
        .value;
    let scrambled = wave * 43_758.547_f32;
    Ok(scrambled - scrambled.floor())
}

/// This authored binary32 amplitude is 0.007843, not the rational 2/255.
pub fn dither_offset(pixel: [u32; 2]) -> Result<f32, Error> {
    Ok((noise_at_pixel(pixel)? - 0.5) * 0.007843_f32)
}

/// Explicit software-export dither, with separately rounded dot products.
/// The authored amplitude, pixel-center coordinates and alpha lock stay the
/// same as the legacy path. Only the specified scalar arithmetic changes.
pub fn software_dither_offset(pixel: [u32; 2]) -> Result<f32, Error> {
    // Binary32 must represent the pixel center, including its half fraction.
    if pixel.iter().any(|value| *value >= 8_388_608) {
        return Err(Error::InvalidInput("source pixel center"));
    }
    let x = pixel[0] as f32 + 0.5;
    let y = pixel[1] as f32 + 0.5;
    let argument = x * 12.9898_f32 + y * 78.233_f32;
    let wave = crate::software_raster::trigonometry::sin(argument);
    let scrambled = wave * 43_758.547_f32;
    Ok(((scrambled - scrambled.floor()) - 0.5) * 0.007843_f32)
}

const DITHER_PHASE: i32 = 512;
const DITHER_PHASE_SIDE: usize = 512;
const DITHER_PHASE_LEN: usize = DITHER_PHASE_SIDE * DITHER_PHASE_SIDE;

fn dither_table(software: bool) -> &'static [f32] {
    static NATIVE: std::sync::OnceLock<Vec<f32>> = std::sync::OnceLock::new();
    static SOFTWARE: std::sync::OnceLock<Vec<f32>> = std::sync::OnceLock::new();
    let cell = if software { &SOFTWARE } else { &NATIVE };
    cell.get_or_init(|| {
        let mut table = Vec::with_capacity(DITHER_PHASE_LEN);
        for y in 0..DITHER_PHASE as u32 {
            for x in 0..DITHER_PHASE as u32 {
                table.push(if software {
                    software_dither_offset([x, y])
                        .expect("512-phase dither coordinate is representable")
                } else {
                    dither_offset([x, y]).expect("512-phase dither coordinate is representable")
                });
            }
        }
        table
    })
}

/// Exact dither value at pixel coordinates reduced modulo 512 with Euclidean
/// remainder. Each table entry is computed by the scalar functions above, so
/// negative coordinates and both raster modes keep their bit patterns.
pub(crate) fn reduced_dither_offset(x: i32, y: i32, software: bool) -> f32 {
    let x = x.rem_euclid(DITHER_PHASE) as usize;
    let y = y.rem_euclid(DITHER_PHASE) as usize;
    dither_table(software)[y * DITHER_PHASE_SIDE + x]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dense_gradient_field_matches_per_pixel_reference_bits_exactly() {
        let make_paint = |angle: f64| -> Paint {
            serde_json::from_value(serde_json::json!({
                "kind": "linear",
                "color": "#000000",
                "angle": angle,
                "stops": [
                    {"offset": 0, "color": "#000000"},
                    {"offset": 1, "color": "#ffffff"}
                ]
            }))
            .unwrap()
        };
        let sizes = [[317.5, 271.25], [1., 1.]];
        let matrices = [
            Transform::default(),
            Transform([1.25, 0., 0., 0.75, 12.5, -7.25]),
            Transform([1., 0., 0., 1., 0.375, 0.125]),
            Transform([0.001, 0., 0., 0.0005, -150000., 90000.]),
        ];
        let rects = [
            Rect::new(0, 0, 253, 177),
            Rect::new(-37, -91, 61, 53),
            Rect::new(1_000_000, -2_000_000, 7, 5),
            Rect::new(0, 0, 0, 9),
        ];
        for angle in (0..8).map(|step| f64::from(step) * 45.) {
            let paint = make_paint(angle);
            for size in sizes {
                for matrix in matrices {
                    for rect in rects {
                        for sample in 0..4 {
                            for software in [false, true] {
                                let coordinates = Coordinates::with_raster(
                                    rect, matrix, size, &paint, sample, software,
                                )
                                .unwrap();
                                let reference = crate::sampling::parameter_grid(rect, |x, y| {
                                    coordinates.at(x, y)
                                })
                                .unwrap();
                                let actual =
                                    field_with_raster(rect, matrix, size, &paint, sample, software)
                                        .unwrap();
                                assert_eq!(actual.len(), reference.len());
                                for (i, (a, b)) in actual.iter().zip(reference.iter()).enumerate() {
                                    assert_eq!(
                                        a.to_bits(),
                                        b.to_bits(),
                                        "angle={angle} size={size:?} rect={rect:?} sample={sample} software={software} index={i}: {a} {b}"
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn reduced_dither_lut_is_bit_exact_over_all_512x512_phases() {
        for y in 0..DITHER_PHASE {
            for x in 0..DITHER_PHASE {
                let phase = [x as u32, y as u32];
                let native = dither_offset(phase).unwrap();
                let software = software_dither_offset(phase).unwrap();
                for (sx, sy) in [
                    (x, y),
                    (x - DITHER_PHASE, y),
                    (x, y - DITHER_PHASE * 2),
                    (x - DITHER_PHASE * 3, y - DITHER_PHASE * 4),
                ] {
                    assert_eq!(
                        reduced_dither_offset(sx, sy, false).to_bits(),
                        native.to_bits(),
                        "native ({sx}, {sy})"
                    );
                    assert_eq!(
                        reduced_dither_offset(sx, sy, true).to_bits(),
                        software.to_bits(),
                        "software ({sx}, {sy})"
                    );
                }
            }
        }
        for (x, y) in [(i32::MIN, i32::MAX), (-1, -1), (-511, -513)] {
            let [rx, ry] = [x.rem_euclid(512) as u32, y.rem_euclid(512) as u32];
            let phase = [rx, ry];
            assert_eq!(
                reduced_dither_offset(x, y, false).to_bits(),
                dither_offset(phase).unwrap().to_bits()
            );
            assert_eq!(
                reduced_dither_offset(x, y, true).to_bits(),
                software_dither_offset(phase).unwrap().to_bits()
            );
        }
    }

    #[test]
    fn subnormal_f32_size_bad_opacity_stops_and_dither_bound_fail_closed() {
        let valid_paint: Paint = serde_json::from_value(serde_json::json!({
            "kind": "linear",
            "color": "#000000",
            "opacity": 0.75,
            "angle": 45.0,
            "stops": [
                {"offset": 0.0, "color": "#000000"},
                {"offset": 1.0, "color": "#ffffff"}
            ]
        }))
        .unwrap();
        assert!(supported(&valid_paint, Transform::default()));

        // Positive f64 sizes that underflow to 0.0_f32 or overflow to +Inf_f32 must fail closed.
        for bad_size in [[1e-46, 10.0], [10.0, 1e-46], [f64::MAX, 10.0], [10.0, f64::MAX]] {
            assert!(
                Coordinates::with_raster(
                    Rect::new(0, 0, 4, 4),
                    Transform::default(),
                    bad_size,
                    &valid_paint,
                    0,
                    false,
                )
                .is_err(),
                "expected Err for bad_size={bad_size:?}"
            );
        }

        // Non-finite or out-of-range opacity and stop offsets must be rejected by supported().
        for bad_opacity in [f64::NAN, f64::INFINITY, -0.01, 1.01] {
            let mut p = valid_paint.clone();
            p.opacity = bad_opacity;
            assert!(
                !supported(&p, Transform::default()),
                "expected unsupported for opacity={bad_opacity:?}"
            );
        }
        for bad_offset in [f64::NAN, f64::NEG_INFINITY, -0.1, 1.1] {
            let mut p = valid_paint.clone();
            p.stops[0].offset = bad_offset;
            assert!(
                !supported(&p, Transform::default()),
                "expected unsupported for stop offset={bad_offset:?}"
            );
        }

        // software_dither_offset must reject coordinates >= 2^23 and accept 2^23 - 1.
        assert!(software_dither_offset([8_388_608, 0]).is_err());
        assert!(software_dither_offset([0, 8_388_608]).is_err());
        assert!(software_dither_offset([8_388_607, 8_388_607]).is_ok());
    }
}
