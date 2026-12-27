use serde::{Deserialize, Serialize};
use std::ops::{Add, Mul, Sub};

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}
impl Point {
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }
    pub fn dot(self, b: Self) -> f64 {
        self.x * b.x + self.y * b.y
    }
    pub fn cross(self, b: Self) -> f64 {
        self.x * b.y - self.y * b.x
    }
    pub fn length(self) -> f64 {
        self.x.hypot(self.y)
    }
    pub fn lerp(self, b: Self, t: f64) -> Self {
        self + (b - self) * t
    }
    pub fn normal(self) -> Self {
        if !self.finite() {
            return Self::default();
        }
        let l = self.length();
        if !l.is_finite() || l < 1e-15 {
            Self::default()
        } else {
            Self::new(-self.y / l, self.x / l)
        }
    }
    pub fn finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }
}
impl Add for Point {
    type Output = Self;
    fn add(self, b: Self) -> Self {
        Self::new(self.x + b.x, self.y + b.y)
    }
}
impl Sub for Point {
    type Output = Self;
    fn sub(self, b: Self) -> Self {
        Self::new(self.x - b.x, self.y - b.y)
    }
}
impl Mul<f64> for Point {
    type Output = Self;
    fn mul(self, k: f64) -> Self {
        Self::new(self.x * k, self.y * k)
    }
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub struct Transform(pub [f64; 6]);
impl Default for Transform {
    fn default() -> Self {
        Self([1., 0., 0., 1., 0., 0.])
    }
}
impl Transform {
    pub fn point(self, p: Point) -> Point {
        let m = self.0;
        Point::new(
            m[0] * p.x + m[2] * p.y + m[4],
            m[1] * p.x + m[3] * p.y + m[5],
        )
    }
    pub fn concat(self, b: Self) -> Self {
        let a = self.0;
        let b = b.0;
        Self([
            a[0] * b[0] + a[2] * b[1],
            a[1] * b[0] + a[3] * b[1],
            a[0] * b[2] + a[2] * b[3],
            a[1] * b[2] + a[3] * b[3],
            a[0] * b[4] + a[2] * b[5] + a[4],
            a[1] * b[4] + a[3] * b[5] + a[5],
        ])
    }
    pub fn inverse(self) -> Result<Self, String> {
        let m = self.0;
        if m.iter().any(|v| !v.is_finite()) {
            return Err("Singular transform".into());
        }
        let d = m[0] * m[3] - m[1] * m[2];
        if !d.is_finite() || d.abs() < 1e-12 {
            return Err("Singular transform".into());
        }
        let inv = Self([
            m[3] / d,
            -m[1] / d,
            -m[2] / d,
            m[0] / d,
            (m[2] * m[5] - m[3] * m[4]) / d,
            (m[1] * m[4] - m[0] * m[5]) / d,
        ]);
        if inv.0.iter().any(|v| !v.is_finite()) {
            return Err("Singular transform".into());
        }
        Ok(inv)
    }
    /// Recover a CPU device-to-local inverse after composition shrinks the
    /// determinant below the authored-transform threshold. `samples` encloses
    /// every point evaluated by the caller, including subpixel sample offsets.
    /// Authored validation and GPU callers retain `inverse` and its limits.
    #[inline]
    pub fn inverse_composed(self, samples: Rect) -> Result<Self, String> {
        let m = self.0;
        if m.iter().any(|v| !v.is_finite()) {
            return Err("Nonfinite composed transform".into());
        }
        // Keep established CPU coordinates and pixels bit-for-bit unchanged.
        if let Ok(inverse) = self.inverse() {
            return if inverse.0.iter().all(|v| v.is_finite()) {
                Ok(inverse)
            } else {
                Err("Composed inverse exceeds precision budget".into())
            };
        }
        self.inverse_composed_fallback(samples)
    }
    // Keep the unusual recovery arithmetic and its stack off ordinary paints.
    #[cold]
    fn inverse_composed_fallback(self, samples: Rect) -> Result<Self, String> {
        let m = self.0;
        let sx = m[0].abs().max(m[1].abs());
        let sy = m[2].abs().max(m[3].abs());
        if sx == 0. || sy == 0. {
            return Err("Singular transform".into());
        }
        // Independent column scales retain well-oriented anisotropy. A fixed
        // determinant cutoff after normalization would reject valid axes.
        let a = [[m[0], m[2]], [m[1], m[3]]];
        let n = [[m[0] / sx, m[2] / sy], [m[1] / sx, m[3] / sy]];
        let det = n[0][0] * n[1][1] - n[0][1] * n[1][0];
        if det == 0. || !det.is_finite() {
            return Err("Singular transform".into());
        }
        let normalized = [
            [n[1][1] / det, -n[0][1] / det],
            [-n[1][0] / det, n[0][0] / det],
        ];
        let b = [
            [normalized[0][0] / sx, normalized[0][1] / sx],
            [normalized[1][0] / sy, normalized[1][1] / sy],
        ];
        let t = [m[4], m[5]];
        let q = [
            -(b[0][0] * t[0] + b[0][1] * t[1]),
            -(b[1][0] * t[0] + b[1][1] * t[1]),
        ];
        let inverse = Self([b[0][0], b[1][0], b[0][1], b[1][1], q[0], q[1]]);
        let failure = || "Composed inverse exceeds precision budget".to_string();
        if normalized.iter().flatten().any(|v| !v.is_finite())
            || inverse.0.iter().any(|v| !v.is_finite())
        {
            return Err(failure());
        }
        let mut device_residual = [[0.; 2]; 2];
        for (left, right) in [(n, normalized), (normalized, n), (a, b)] {
            for i in 0..2 {
                for j in 0..2 {
                    let residual =
                        left[i][0] * right[0][j] + left[i][1] * right[1][j] - f64::from(i == j);
                    if !residual.is_finite() || residual.abs() > 64. * f64::EPSILON {
                        return Err(failure());
                    }
                    device_residual[i][j] = residual;
                }
            }
        }
        // Check both orders only in normalized coordinates: inverse*A in the
        // original local units can amplify harmless skinny-axis roundoff.
        let bound = [
            f64::from(samples.x),
            f64::from(samples.y),
            f64::from(samples.x) + f64::from(samples.w),
            f64::from(samples.y) + f64::from(samples.h),
        ]
        .into_iter()
        .map(f64::abs)
        .fold(0., f64::max);
        let local_bound = [
            bound * (b[0][0].abs() + b[0][1].abs()) + q[0].abs(),
            bound * (b[1][0].abs() + b[1][1].abs()) + q[1].abs(),
        ];
        if local_bound.iter().any(|v| !v.is_finite()) {
            return Err(failure());
        }
        for i in 0..2 {
            let extent =
                a[i][0].abs() * local_bound[0] + a[i][1].abs() * local_bound[1] + t[i].abs();
            let translation_residual = a[i][0] * q[0] + a[i][1] * q[1] + t[i];
            // Conservative arithmetic check on the stored composed matrix and
            // actual sampling rectangle, using the strictest fill tolerance.
            // This does not prove authored composition or color discontinuities.
            let error = bound * (device_residual[i][0].abs() + device_residual[i][1].abs())
                + translation_residual.abs()
                + 32. * f64::EPSILON * extent;
            if !extent.is_finite()
                || !translation_residual.is_finite()
                || !error.is_finite()
                || error >= 1. / 8192.
            {
                return Err(failure());
            }
        }
        Ok(inverse)
    }
    pub fn max_scale(self) -> f64 {
        let [a, b, c, d, _, _] = self.0;
        if !a.is_finite() || !b.is_finite() || !c.is_finite() || !d.is_finite() {
            return 0.;
        }
        let m = a.abs().max(b.abs()).max(c.abs()).max(d.abs());
        if m == 0. {
            return 0.;
        }
        let (a, b, c, d) = (a / m, b / m, c / m, d / m);
        let s = a * a + b * b + c * c + d * d;
        let det = a * d - b * c;
        let scale = m * ((s + (s * s - 4. * det * det).max(0.).sqrt()) * 0.5).sqrt();
        if scale.is_finite() { scale } else { f64::MAX }
    }
    /// Canvas-space shadow offset. Figma/Sketch keep the light direction in
    /// world space, so rotation and flips must not rotate or mirror it. The
    /// unrotated axis-aligned case keeps the historical projection consistently
    /// across horizontal and vertical flips.
    pub fn shadow_offset(self, x: f64, y: f64) -> Point {
        let [a, b, c, d, _, _] = self.0;
        if !x.is_finite()
            || !y.is_finite()
            || !a.is_finite()
            || !b.is_finite()
            || !c.is_finite()
            || !d.is_finite()
        {
            return Point::default();
        }
        if b == 0. && c == 0. && a != 0. && d != 0. {
            let p = Point::new(a.abs() * x, d.abs() * y);
            return if p.finite() { p } else { Point::default() };
        }
        let m = a.abs().max(b.abs()).max(c.abs()).max(d.abs());
        if m == 0. {
            return Point::default();
        }
        let determinant = (a / m) * (d / m) - (b / m) * (c / m);
        let scale = m * determinant.abs().sqrt();
        if !scale.is_finite() || scale == 0. {
            Point::default()
        } else {
            let p = Point::new(x * scale, y * scale);
            if p.finite() { p } else { Point::default() }
        }
    }
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}
impl Rect {
    pub fn new(x: i32, y: i32, w: u32, h: u32) -> Self {
        Self { x, y, w, h }
    }
    pub fn right(self) -> i32 {
        self.checked_right().expect("Invalid rectangle right edge")
    }
    pub fn bottom(self) -> i32 {
        self.checked_bottom()
            .expect("Invalid rectangle bottom edge")
    }
    pub fn checked_right(self) -> Option<i32> {
        i32::try_from(i64::from(self.x) + i64::from(self.w)).ok()
    }
    pub fn checked_bottom(self) -> Option<i32> {
        i32::try_from(i64::from(self.y) + i64::from(self.h)).ok()
    }
    pub fn checked_intersect(self, b: Self) -> Option<Self> {
        let x = self.x.max(b.x);
        let y = self.y.max(b.y);
        Some(Self::new(
            x,
            y,
            u32::try_from(
                (i64::from(self.checked_right()?.min(b.checked_right()?)) - i64::from(x)).max(0),
            )
            .ok()?,
            u32::try_from(
                (i64::from(self.checked_bottom()?.min(b.checked_bottom()?)) - i64::from(y)).max(0),
            )
            .ok()?,
        ))
    }
    pub fn intersect(self, b: Self) -> Self {
        self.checked_intersect(b)
            .expect("Invalid rectangle intersection")
    }
    pub fn checked_union(self, b: Self) -> Option<Self> {
        if self.empty() {
            return (b.checked_right().is_some() && b.checked_bottom().is_some()).then_some(b);
        }
        if b.empty() {
            return (self.checked_right().is_some() && self.checked_bottom().is_some())
                .then_some(self);
        }
        let x = self.x.min(b.x);
        let y = self.y.min(b.y);
        let right = self.checked_right()?.max(b.checked_right()?);
        let bottom = self.checked_bottom()?.max(b.checked_bottom()?);
        Some(Self::new(
            x,
            y,
            u32::try_from(i64::from(right) - i64::from(x)).ok()?,
            u32::try_from(i64::from(bottom) - i64::from(y)).ok()?,
        ))
    }
    pub fn union(self, b: Self) -> Self {
        self.checked_union(b).expect("Invalid rectangle union")
    }
    pub fn expand(self, n: i32) -> Self {
        let min = i64::from(i32::MIN);
        let max = i64::from(i32::MAX);
        let delta = i64::from(n);
        let x0 = (i64::from(self.x) - delta).clamp(min, max);
        let y0 = (i64::from(self.y) - delta).clamp(min, max);
        let x1 = (i64::from(self.x) + i64::from(self.w) + delta).clamp(min, max);
        let y1 = (i64::from(self.y) + i64::from(self.h) + delta).clamp(min, max);
        Self::new(
            x0 as i32,
            y0 as i32,
            (x1 - x0).max(0) as u32,
            (y1 - y0).max(0) as u32,
        )
    }
    pub fn empty(self) -> bool {
        self.w == 0 || self.h == 0
    }
    pub fn pixels(self) -> usize {
        self.w as usize * self.h as usize
    }
    pub fn index(self, x: i32, y: i32) -> Option<usize> {
        let right = self.checked_right()?;
        let bottom = self.checked_bottom()?;
        if x >= self.x && x < right && y >= self.y && y < bottom {
            let dy = usize::try_from(y.abs_diff(self.y)).ok()?;
            let dx = usize::try_from(x.abs_diff(self.x)).ok()?;
            let stride = usize::try_from(self.w).ok()?;
            dy.checked_mul(stride)?.checked_add(dx)
        } else {
            None
        }
    }
    pub fn from_points(ps: impl Iterator<Item = Point>) -> Self {
        let mut min = Point::new(f64::INFINITY, f64::INFINITY);
        let mut max = Point::new(f64::NEG_INFINITY, f64::NEG_INFINITY);
        for p in ps {
            if !p.finite() {
                return Self::default();
            }
            min.x = min.x.min(p.x);
            min.y = min.y.min(p.y);
            max.x = max.x.max(p.x);
            max.y = max.y.max(p.y);
        }
        if !min.finite() || !max.finite() {
            return Self::default();
        }
        // Conservative finite device bounds avoid integer overflow before viewport clipping.
        let bound = 536_870_912.;
        min.x = min.x.clamp(-bound, bound);
        min.y = min.y.clamp(-bound, bound);
        max.x = max.x.clamp(-bound, bound);
        max.y = max.y.clamp(-bound, bound);
        let x = min.x.floor() as i32;
        let y = min.y.floor() as i32;
        Self::new(
            x,
            y,
            (max.x.ceil() as i32 - x).max(1) as u32,
            (max.y.ceil() as i32 - y).max(1) as u32,
        )
    }
}

#[cfg(test)]
mod rect_tests {
    use super::*;

    #[test]
    fn expand_avoids_i32_overflow_and_preserves_shrink_semantics() {
        let base = Rect::new(0, 0, 100, 100);
        let big = base.expand(i32::MAX / 2);
        assert!(!big.empty());
        assert_eq!(big.x, -(i32::MAX / 2));
        assert_eq!(big.y, -(i32::MAX / 2));
        assert_eq!(big.checked_right(), Some(100 + i32::MAX / 2));
        assert_eq!(big.checked_bottom(), Some(100 + i32::MAX / 2));
        assert_eq!(big.checked_intersect(base), Some(base));

        let max_exp = base.expand(i32::MAX);
        assert!(!max_exp.empty());
        assert_eq!(max_exp.checked_right(), Some(i32::MAX));
        assert_eq!(max_exp.checked_bottom(), Some(i32::MAX));
        assert_eq!(max_exp.checked_intersect(base), Some(base));

        let min_shrink = base.expand(i32::MIN);
        assert!(min_shrink.empty());
        assert!(min_shrink.checked_right().is_some());
        assert!(min_shrink.checked_bottom().is_some());

        assert_eq!(Rect::new(10, 20, 100, 50).expand(-2), Rect::new(12, 22, 96, 46));
        assert_eq!(Rect::new(10, 20, 10, 10).expand(-20), Rect::new(30, 40, 0, 0));
    }

    #[test]
    fn union_handles_wide_valid_i32_spans_without_overflow() {
        let left = Rect::new(-1_500_000_000, 0, 10, 10);
        let right = Rect::new(1_500_000_000, 0, 10, 10);
        assert!(left.checked_right().is_some());
        assert!(right.checked_right().is_some());

        let u = left.union(right);
        assert_eq!(u.x, -1_500_000_000);
        assert_eq!(u.w, 3_000_000_010);
        assert_eq!(u.checked_right(), Some(1_500_000_010));
        assert_eq!(u.checked_bottom(), Some(10));
        assert_eq!(u.checked_intersect(left), Some(left));
        assert_eq!(u.checked_intersect(right), Some(right));
        assert_eq!(u.index(-1_500_000_000, 0), Some(0));
        assert_eq!(u.index(1_500_000_009, 0), Some(3_000_000_009));
        assert_eq!(u.index(1_500_000_010, 0), None);

        let full_span = Rect::new(i32::MIN, i32::MIN, 1, 1)
            .checked_union(Rect::new(i32::MAX - 1, i32::MAX - 1, 1, 1))
            .unwrap();
        assert_eq!(full_span.w, u32::MAX);
        assert_eq!(full_span.h, u32::MAX);
        assert_eq!(full_span.checked_right(), Some(i32::MAX));
        assert_eq!(full_span.checked_bottom(), Some(i32::MAX));
    }

    #[test]
    fn from_points_fails_closed_on_nan_and_infinity() {
        assert_eq!(
            Rect::from_points([Point::new(10.0, 20.0), Point::new(f64::NAN, f64::NAN)].into_iter()),
            Rect::default()
        );
        assert_eq!(
            Rect::from_points([Point::new(10.0, 20.0), Point::new(30.0, f64::NAN)].into_iter()),
            Rect::default()
        );
        assert_eq!(
            Rect::from_points([Point::new(f64::NAN, 0.0), Point::new(10.0, 20.0)].into_iter()),
            Rect::default()
        );
        assert_eq!(
            Rect::from_points(
                [Point::new(10.0, 20.0), Point::new(f64::INFINITY, 20.0)].into_iter()
            ),
            Rect::default()
        );
        assert_eq!(
            Rect::from_points(
                [Point::new(10.0, 20.0), Point::new(10.0, f64::NEG_INFINITY)].into_iter()
            ),
            Rect::default()
        );
        assert_eq!(
            Rect::from_points([Point::new(10.0, 20.0)].into_iter()),
            Rect::new(10, 20, 1, 1)
        );
    }

    #[test]
    fn issue_8211_nonfinite_transforms_flips_max_scale_point_normal_and_rect_union() {
        // 1. Transform::inverse fails closed on NaN entries and overflowing translation.
        assert!(Transform([1., 0., 0., 1., f64::NAN, 0.]).inverse().is_err());
        assert!(Transform([1e-6, 0., 0., 1e-6, 1e305, 0.]).inverse().is_err());
        assert!(Transform([2., 0., 0., 4., 10., -20.]).inverse().is_ok());

        // 2. Transform::shadow_offset is symmetric across flips and rejects NaN.
        assert_eq!(
            Transform([2., 0., 0., 8., 0., 0.]).shadow_offset(10., 10.),
            Point::new(20., 80.)
        );
        assert_eq!(
            Transform([-2., 0., 0., 8., 0., 0.]).shadow_offset(10., 10.),
            Point::new(20., 80.)
        );
        assert_eq!(
            Transform([2., 0., 0., -8., 0., 0.]).shadow_offset(10., 10.),
            Point::new(20., 80.)
        );
        assert_eq!(
            Transform([-2., 0., 0., -8., 0., 0.]).shadow_offset(10., 10.),
            Point::new(20., 80.)
        );
        assert_eq!(
            Transform([2., 0., 0., 8., 0., 0.]).shadow_offset(f64::NAN, 10.),
            Point::default()
        );
        assert_eq!(
            Transform([f64::NAN, 0., 0., 8., 0., 0.]).shadow_offset(10., 10.),
            Point::default()
        );

        // 3. Transform::max_scale avoids overflow on 1e200 and returns finite on NaN.
        let big_scale = Transform([1e200, 0., 0., 1e200, 0., 0.]).max_scale();
        assert!(big_scale.is_finite() && (big_scale - 1e200).abs() <= 1e188);
        let tiny_scale = Transform([1e-200, 0., 0., 1e-200, 0., 0.]).max_scale();
        assert!(tiny_scale.is_finite() && (tiny_scale - 1e-200).abs() <= 1e-212);
        assert_eq!(Transform([f64::NAN, 0., 0., 1., 0., 0.]).max_scale(), 0.);

        // 4. Point::normal fails closed on NaN/Inf.
        assert_eq!(Point::new(f64::NAN, 1.0).normal(), Point::default());
        assert_eq!(Point::new(f64::INFINITY, 1.0).normal(), Point::default());
        assert_eq!(Point::new(0.0, 2.0).normal(), Point::new(-1.0, 0.0));

        // 5. Rect::union agrees with checked_union even when one operand is empty.
        let empty = Rect::new(0, 0, 0, 0);
        let invalid = Rect::new(i32::MAX, 0, 10, 10);
        assert_eq!(empty.checked_union(invalid), None);
        assert!(std::panic::catch_unwind(|| empty.union(invalid)).is_err());
        assert!(std::panic::catch_unwind(|| invalid.union(empty)).is_err());
        let valid = Rect::new(10, 20, 30, 40);
        assert_eq!(empty.union(valid), valid);
        assert_eq!(valid.union(empty), valid);
    }
}
