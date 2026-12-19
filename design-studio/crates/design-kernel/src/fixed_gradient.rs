//! Portable linear-paint coordinates on the renderer's eighth-pixel sample grid.
//! Coefficients retain up to 52 fractional bits; products and sums are signed
//! 64-bit integers on both CPU and GPU. This avoids shader contraction changing
//! a gradient's final RGBA8 rounding decision.
use crate::{
    math::{Point, Rect, Transform},
    scene::Paint,
    spatial::PaintProjection,
};
use serde::Serialize;

#[derive(Clone, Serialize)]
pub struct FixedGradient {
    pub bits: u32,
    /// Four exactly representable u16 words per signed coefficient, low first.
    pub words: [[u16; 4]; 3],
    /// Decoded coefficients; pure functions of `words`, kept for per-pixel
    /// evaluation without reassembling the wire words on every sample.
    #[serde(skip)]
    values: [i64; 3],
    /// Square of device coordinates where the original `inverse.point` finite
    /// gate is guaranteed to pass without evaluating the unused affine point.
    #[serde(skip)]
    inverse_limit: f64,
}

/// Device-coordinate magnitude at which the affine inverse point is guaranteed
/// finite without evaluating it. Every product and partial sum stays below
/// 3/64 of `f64::MAX` (plus rounding); non-finite coefficients never certify
/// a point and always force the original gate.
pub(crate) fn inverse_device_limit(inverse: Transform) -> f64 {
    let mut scale = 0_f64;
    for coefficient in inverse.0 {
        if !coefficient.is_finite() {
            return f64::NAN;
        }
        scale = scale.max(coefficient.abs());
    }
    if scale == 0. {
        return f64::MAX;
    }
    ((f64::MAX / 64.) / scale).min(f64::MAX)
}

impl FixedGradient {
    pub fn new(
        paint: &Paint,
        inverse: Transform,
        size: [f64; 2],
        bounds: Rect,
    ) -> Result<Option<Self>, String> {
        if paint.kind != "linear"
            || paint.stops.is_empty()
            || paint
                .spread_method
                .is_some_and(|spread| spread != crate::scene::GradientSpread::Pad)
        {
            return Ok(None);
        }
        if [
            i64::from(bounds.x),
            i64::from(bounds.y),
            i64::from(bounds.x) + i64::from(bounds.w),
            i64::from(bounds.y) + i64::from(bounds.h),
        ]
        .into_iter()
        .any(|v| v.unsigned_abs() > 32768)
        {
            // Fixed-point coordinates are an optional precision fast path.
            // Valid distant/small imported gradients use the general sampler.
            return Ok(None);
        }
        let m = inverse.0;
        let (a, b, offset) = if let Some(transform) = paint.transform {
            let t = transform.inverse()?.0;
            (t[0], t[2], t[4])
        } else {
            let (sin, cos) = paint.angle.to_radians().sin_cos();
            let norm = cos.abs() + sin.abs();
            (cos / norm, sin / norm, 0.5 - (cos + sin) / norm * 0.5)
        };
        let values = [
            m[0] / size[0] * a + m[1] / size[1] * b,
            m[2] / size[0] * a + m[3] / size[1] * b,
            m[4] / size[0] * a + m[5] / size[1] * b + offset,
        ];
        if values.iter().any(|v| !v.is_finite()) {
            return Err("Invalid linear paint coordinates".into());
        }
        for bits in (24..=52).rev() {
            let scale = (1_u64 << bits) as f64;
            if values
                .iter()
                .any(|v| (v * scale).abs() >= (1_u64 << 61) as f64)
            {
                continue;
            }
            let fixed = values.map(|v| (v * scale).round_ties_even() as i64);
            let bound = (u128::from(fixed[0].unsigned_abs()) + u128::from(fixed[1].unsigned_abs()))
                * 32768
                * 8
                + u128::from(fixed[2].unsigned_abs()) * 8;
            if bound >= 1_u128 << 61 {
                continue;
            }
            let error = (values[0] - fixed[0] as f64 / scale).abs() * 32768.
                + (values[1] - fixed[1] as f64 / scale).abs() * 32768.
                + (values[2] - fixed[2] as f64 / scale).abs();
            if error > 1e-8 {
                continue;
            }
            return Ok(Some(Self {
                bits,
                words: fixed
                    .map(|v| std::array::from_fn(|i| ((v as u64 >> (i * 16)) & 65535) as u16)),
                values: fixed,
                inverse_limit: inverse_device_limit(inverse),
            }));
        }
        Ok(None)
    }
    fn numerator(&self, point: Point) -> i64 {
        let x = (point.x * 8.).round_ties_even() as i64;
        let y = (point.y * 8.).round_ties_even() as i64;
        self.values[0] * x + self.values[1] * y + self.values[2] * 8
    }
    pub(crate) fn unclamped(&self, point: Point) -> f64 {
        self.numerator(point) as f64 / (1_i64 << (self.bits + 3)) as f64
    }
    /// Fixed gradients sample `device` directly; the affine inverse point and
    /// projected local point only served the original finite gate. Skip that
    /// unused mapping only inside the certified square; everywhere else
    /// (non-finite inputs included) run the unchanged gate.
    #[inline]
    pub(crate) fn gated_parameter(
        &self,
        device: Point,
        inverse: &Transform,
        projection: Option<&PaintProjection>,
    ) -> Option<f32> {
        let certified = projection.is_none()
            && device.x.abs() <= self.inverse_limit
            && device.y.abs() <= self.inverse_limit;
        if !certified {
            let point = inverse.point(device);
            let local = projection.map_or(point, |projection| projection.point(point));
            if !local.finite() {
                return None;
            }
        }
        Some(self.parameter(device))
    }
    pub fn parameter(&self, point: Point) -> f32 {
        let value = self.numerator(point);
        let denominator = 1_i64 << (self.bits + 3);
        let value = value.clamp(0, denominator) as u64;
        if value == 0 {
            return 0.;
        }
        let mut top = 63 - value.leading_zeros();
        let mut mantissa = if top <= 23 {
            value << (23 - top)
        } else {
            let shift = top - 23;
            let q = value >> shift;
            let remainder = value & ((1_u64 << shift) - 1);
            let halfway = 1_u64 << (shift - 1);
            q + u64::from(remainder > halfway || (remainder == halfway && q & 1 != 0))
        };
        if mantissa == 1 << 24 {
            mantissa >>= 1;
            top += 1;
        }
        f32::from_bits(
            ((top as i32 - (self.bits + 3) as i32 + 127) as u32) << 23
                | (mantissa as u32 & 0x7fffff),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::Rect;

    fn paint(value: serde_json::Value) -> Paint {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn cached_coefficients_match_word_decoding_and_keep_the_wire_shape() {
        let paints = [
            paint(
                serde_json::json!({"kind":"linear","color":"#000000","angle":0.,
                "stops":[{"offset":0,"color":"#000000"},{"offset":1,"color":"#ffffff"}]}),
            ),
            paint(
                serde_json::json!({"kind":"linear","color":"#000000","angle":37.5,
                "stops":[{"offset":0,"color":"#ff0000"},{"offset":1,"color":"#0000ff"}]}),
            ),
            paint(serde_json::json!({"kind":"linear","color":"#000000",
                "transform":[0.8,0.25,-0.35,1.15,12.375,-9.625],
                "stops":[{"offset":0,"color":"#000000"},{"offset":1,"color":"#ffffff"}]})),
        ];
        let matrices = [
            Transform::default(),
            Transform([1.15, 0.2, -0.15, 0.9, 31.5, -17.25]),
            Transform([0.75, -0.3, 0.4, 1.4, -120.125, 73.875]),
        ];
        let bounds = [Rect::new(0, 0, 512, 512), Rect::new(-40, 17, 300, 211)];
        for paint in &paints {
            for matrix in &matrices {
                for bounds in bounds {
                    let Some(fixed) = FixedGradient::new(
                        paint,
                        matrix.inverse_composed(bounds).unwrap(),
                        [317.5, 271.25],
                        bounds,
                    )
                    .unwrap() else {
                        continue;
                    };
                    let decoded = fixed.words.map(|words| {
                        words
                            .into_iter()
                            .enumerate()
                            .fold(0_u64, |v, (i, w)| v | (u64::from(w) << (i * 16)))
                            as i64
                    });
                    assert_eq!(fixed.values, decoded);
                    let serialized = serde_json::to_value(&fixed).unwrap();
                    assert!(serialized.get("values").is_none());
                    assert!(serialized.get("words").is_some());
                    for y in (bounds.y - 1..bounds.bottom() + 1).step_by(7) {
                        for x in (bounds.x - 1..bounds.right() + 1).step_by(5) {
                            for (ox, oy) in [(0., 0.), (0.125, -0.375), (0.625, 0.875)] {
                                let point = Point::new(f64::from(x) + ox, f64::from(y) + oy);
                                let xi = (point.x * 8.).round_ties_even() as i64;
                                let yi = (point.y * 8.).round_ties_even() as i64;
                                let expected = decoded[0] * xi + decoded[1] * yi + decoded[2] * 8;
                                assert_eq!(fixed.numerator(point), expected, "{x},{y}");
                                assert_eq!(
                                    fixed.unclamped(point).to_bits(),
                                    (expected as f64 / (1_i64 << (fixed.bits + 3)) as f64)
                                        .to_bits()
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn nonfinite_inverse_coefficients_never_certify_the_affine_gate() {
        let paint = paint(serde_json::json!({
            "kind": "linear", "color": "#000000", "angle": 0.,
            "stops": [
                {"offset": 0, "color": "#000000"},
                {"offset": 1, "color": "#ffffff"}
            ]
        }));
        let bounds = Rect::new(0, 0, 31, 23);
        let mut gradient = FixedGradient::new(&paint, Transform::default(), [31., 23.], bounds)
            .unwrap()
            .unwrap();
        assert_eq!(
            gradient.gated_parameter(Point::new(3.25, 4.5), &Transform::default(), None),
            Some(gradient.parameter(Point::new(3.25, 4.5)))
        );
        for inverse in [
            Transform([f64::NAN, 0., 0., 1., 0., 0.]),
            Transform([f64::INFINITY, 0., 0., 1., 0., 0.]),
            Transform([0., 0., 0., f64::NEG_INFINITY, 0., 0.]),
        ] {
            gradient.inverse_limit = inverse_device_limit(inverse);
            assert!(gradient.inverse_limit.is_nan());
            for device in [
                Point::new(0., 0.),
                Point::new(3.25, 4.5),
                Point::new(-32768., 32768.),
            ] {
                // The original inverse point is non-finite here, so the gate
                // must reject even though `parameter(device)` alone is finite.
                assert!(gradient.parameter(device).is_finite());
                assert_eq!(
                    gradient.gated_parameter(device, &inverse, None),
                    None,
                    "{inverse:?} at {device:?}"
                );
            }
        }
    }
}
