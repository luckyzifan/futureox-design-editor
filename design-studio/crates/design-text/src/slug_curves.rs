//! GPU-ready quadratic Bézier curve extraction and Eric Lengyel's Slug
//! horizontal/vertical band acceleration tables.
//!
//! Consumes unhinted glyph outlines directly from `skrifa::PathSink` (or
//! caller-supplied vector path commands), preserves native TrueType quadratic
//! curves losslessly, adaptively flattens CFF/OpenType cubics into $C^0$
//! midpoint-exact quadratics within a configurable design-unit error bound, and
//! packs band-sorted curve indices ready for GPU storage buffer upload.

use skrifa::PathSink;
use std::fmt;

/// Default maximum cubic-to-quadratic approximation error in font design units.
pub const DEFAULT_CUBIC_TOLERANCE: f32 = 0.05;
/// Hard ceiling on recursive de Casteljau splits per cubic segment (2^8 = 256).
const MAX_CUBIC_SUBDIV_DEPTH: u8 = 8;
/// Default safety ceiling on curves extracted from a single glyph or path.
pub const DEFAULT_MAX_CURVES: usize = 65_536;
/// Maximum horizontal or vertical bands per glyph table (Lengyel Slug layout).
pub const MAX_SLUG_BANDS: usize = 16;
/// Exact cubic-to-midpoint-quadratic residual factor: `sqrt(3) / 36`.
const CUBIC_QUAD_ERROR_FACTOR: f32 = 0.048_112_522;
/// Eric Lengyel's 16-bit quadratic root-eligibility lookup constant.
pub const SLUG_ROOT_MASK: u32 = 0x2E74;

/// Structured error returned when extracting Slug quadratic curves or bands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SlugCurveError {
    /// Outline contained no drawable non-degenerate curves.
    EmptyOutline,
    /// Encountered a `NaN` or infinite coordinate.
    NonFiniteCoordinate,
    /// Curve count exceeded the configured bounded budget.
    CurveBudgetExceeded { count: usize, limit: usize },
}

impl fmt::Display for SlugCurveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            Self::EmptyOutline => f.write_str("slug outline has no drawable curves"),
            Self::NonFiniteCoordinate => f.write_str("slug outline contains non-finite coordinates"),
            Self::CurveBudgetExceeded { count, limit } => {
                write!(f, "slug curve count {count} exceeds limit {limit}")
            }
        }
    }
}

impl std::error::Error for SlugCurveError {}

/// One quadratic Bézier curve segment `(p0, p1, p2)` in glyph/local coordinates.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SlugQuadraticCurve {
    pub p0: [f32; 2],
    pub p1: [f32; 2],
    pub p2: [f32; 2],
}

impl SlugQuadraticCurve {
    /// Tight X-axis control-point interval `[min_x, max_x]`.
    #[inline]
    pub fn bounds_x(&self) -> (f32, f32) {
        let min_x = self.p0[0].min(self.p1[0]).min(self.p2[0]);
        let max_x = self.p0[0].max(self.p1[0]).max(self.p2[0]);
        (min_x, max_x)
    }

    /// Tight Y-axis control-point interval `[min_y, max_y]`.
    #[inline]
    pub fn bounds_y(&self) -> (f32, f32) {
        let min_y = self.p0[1].min(self.p1[1]).min(self.p2[1]);
        let max_y = self.p0[1].max(self.p1[1]).max(self.p2[1]);
        (min_y, max_y)
    }

    /// Maximum X coordinate among the three control points (used for horizontal-band early exit).
    #[inline]
    pub fn max_x(&self) -> f32 {
        self.p0[0].max(self.p1[0]).max(self.p2[0])
    }

    /// Maximum Y coordinate among the three control points (used for vertical-band early exit).
    #[inline]
    pub fn max_y(&self) -> f32 {
        self.p0[1].max(self.p1[1]).max(self.p2[1])
    }

    /// True if the curve lies strictly on a single horizontal scanline.
    #[inline]
    pub fn is_horizontal(&self) -> bool {
        self.p0[1] == self.p1[1] && self.p1[1] == self.p2[1]
    }

    /// True if the curve lies strictly on a single vertical scanline.
    #[inline]
    pub fn is_vertical(&self) -> bool {
        self.p0[0] == self.p1[0] && self.p1[0] == self.p2[0]
    }

    /// Packs the quadratic curve into two RGBA32F GPU texture texels:
    /// `[p0.x, p0.y, p1.x, p1.y]` and `[p2.x, p2.y, 0.0, 0.0]`.
    #[inline]
    pub fn to_gpu_texels(&self) -> [[f32; 4]; 2] {
        [
            [self.p0[0], self.p0[1], self.p1[0], self.p1[1]],
            [self.p2[0], self.p2[1], 0.0, 0.0],
        ]
    }
}

/// GPU-ready band descriptor indexing into `SlugGlyphBandTable::band_curve_indices`.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SlugBandHeader {
    pub offset: u32,
    pub count: u32,
}

/// Complete horizontal and vertical Slug band acceleration table for one glyph or path.
#[derive(Clone, Debug, PartialEq)]
pub struct SlugGlyphBandTable {
    /// Tight control-point bounding box `[min_x, min_y, max_x, max_y]`.
    pub bounds: [f32; 4],
    /// Extracted quadratic curves referenced by `band_curve_indices`.
    pub curves: Vec<SlugQuadraticCurve>,
    /// Horizontal bands partitioning `[min_y, max_y]`, each sorted by descending `max_x`.
    pub h_bands: Vec<SlugBandHeader>,
    /// Vertical bands partitioning `[min_x, max_x]`, each sorted by descending `max_y`.
    pub v_bands: Vec<SlugBandHeader>,
    /// Flat packed curve indices referenced by `h_bands` and `v_bands`.
    pub band_curve_indices: Vec<u32>,
    /// Affine mapper `band = clamp(floor(y * h_band_scale + h_band_offset), 0, h_bands.len() - 1)`.
    pub h_band_scale: f32,
    pub h_band_offset: f32,
    /// Affine mapper `band = clamp(floor(x * v_band_scale + v_band_offset), 0, v_bands.len() - 1)`.
    pub v_band_scale: f32,
    pub v_band_offset: f32,
}

impl SlugGlyphBandTable {
    /// Builds horizontal and vertical Slug band tables from an existing curve list.
    pub fn from_curves(
        curves: Vec<SlugQuadraticCurve>,
        max_bands: usize,
    ) -> Result<Self, SlugCurveError> {
        if curves.is_empty() {
            return Err(SlugCurveError::EmptyOutline);
        }
        let mut min_x = f32::INFINITY;
        let mut min_y = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        for c in &curves {
            for p in [c.p0, c.p1, c.p2] {
                if !p[0].is_finite() || !p[1].is_finite() {
                    return Err(SlugCurveError::NonFiniteCoordinate);
                }
                min_x = min_x.min(p[0]);
                min_y = min_y.min(p[1]);
                max_x = max_x.max(p[0]);
                max_y = max_y.max(p[1]);
            }
        }
        let band_cap = max_bands.clamp(1, MAX_SLUG_BANDS);
        let target_bands = (curves.len().div_ceil(4)).clamp(1, band_cap);
        let (h_count, h_band_scale, h_band_offset, y_slack) =
            compute_band_axis(min_y, max_y, target_bands);
        let (v_count, v_band_scale, v_band_offset, x_slack) =
            compute_band_axis(min_x, max_x, target_bands);

        let mut h_buckets: Vec<Vec<u32>> = vec![Vec::new(); h_count];
        let mut v_buckets: Vec<Vec<u32>> = vec![Vec::new(); v_count];

        for (idx, curve) in curves.iter().enumerate() {
            let idx_u32 = idx as u32;
            if !curve.is_horizontal() {
                let (cy0, cy1) = curve.bounds_y();
                let b0 = band_index(
                    (f64::from(cy0) - f64::from(y_slack)).max(f64::from(min_y)) as f32,
                    h_band_scale,
                    h_band_offset,
                    h_count,
                );
                let b1 = band_index(
                    (f64::from(cy1) + f64::from(y_slack)).min(f64::from(max_y)) as f32,
                    h_band_scale,
                    h_band_offset,
                    h_count,
                );
                for bucket in &mut h_buckets[b0..=b1] {
                    bucket.push(idx_u32);
                }
            }
            if !curve.is_vertical() {
                let (cx0, cx1) = curve.bounds_x();
                let b0 = band_index(
                    (f64::from(cx0) - f64::from(x_slack)).max(f64::from(min_x)) as f32,
                    v_band_scale,
                    v_band_offset,
                    v_count,
                );
                let b1 = band_index(
                    (f64::from(cx1) + f64::from(x_slack)).min(f64::from(max_x)) as f32,
                    v_band_scale,
                    v_band_offset,
                    v_count,
                );
                for bucket in &mut v_buckets[b0..=b1] {
                    bucket.push(idx_u32);
                }
            }
        }

        let total_indices: usize = h_buckets.iter().map(Vec::len).sum::<usize>()
            + v_buckets.iter().map(Vec::len).sum::<usize>();
        let mut band_curve_indices = Vec::with_capacity(total_indices);
        let mut h_bands = Vec::with_capacity(h_count);
        let mut v_bands = Vec::with_capacity(v_count);

        for mut bucket in h_buckets {
            bucket.sort_by(|&a, &b| {
                curves[b as usize]
                    .max_x()
                    .total_cmp(&curves[a as usize].max_x())
                    .then_with(|| a.cmp(&b))
            });
            let offset = band_curve_indices.len() as u32;
            let count = bucket.len() as u32;
            band_curve_indices.extend_from_slice(&bucket);
            h_bands.push(SlugBandHeader { offset, count });
        }

        for mut bucket in v_buckets {
            bucket.sort_by(|&a, &b| {
                curves[b as usize]
                    .max_y()
                    .total_cmp(&curves[a as usize].max_y())
                    .then_with(|| a.cmp(&b))
            });
            let offset = band_curve_indices.len() as u32;
            let count = bucket.len() as u32;
            band_curve_indices.extend_from_slice(&bucket);
            v_bands.push(SlugBandHeader { offset, count });
        }

        Ok(Self {
            bounds: [min_x, min_y, max_x, max_y],
            curves,
            h_bands,
            v_bands,
            band_curve_indices,
            h_band_scale,
            h_band_offset,
            v_band_scale,
            v_band_offset,
        })
    }

    /// Exhaustive unbanded CPU reference winding evaluation along the `+X` ray
    /// using Eric Lengyel's `0x2E74` root-eligibility bitmask.
    pub fn eval_winding_exhaustive(&self, x: f32, y: f32) -> i32 {
        if !x.is_finite() || !y.is_finite() {
            return 0;
        }
        let mut winding = 0i32;
        for curve in &self.curves {
            winding += eval_horizontal_ray_winding(curve, x, y);
        }
        winding
    }

    /// Band-accelerated CPU horizontal `+X` ray winding evaluation with descending
    /// `max_x` early exit. Returns `(winding, curves_tested)`.
    pub fn eval_winding_banded(&self, x: f32, y: f32) -> (i32, usize) {
        if !x.is_finite()
            || !y.is_finite()
            || y < self.bounds[1]
            || y > self.bounds[3]
            || x > self.bounds[2]
        {
            return (0, 0);
        }
        let b = band_index(y, self.h_band_scale, self.h_band_offset, self.h_bands.len());
        let band = self.h_bands[b];
        let start = band.offset as usize;
        let end = start + band.count as usize;
        let mut winding = 0i32;
        let mut tested = 0usize;
        for &curve_idx in &self.band_curve_indices[start..end] {
            let curve = &self.curves[curve_idx as usize];
            if curve.max_x() < x {
                break;
            }
            tested += 1;
            winding += eval_horizontal_ray_winding(curve, x, y);
        }
        (winding, tested)
    }

    /// Band-accelerated CPU vertical `+Y` ray winding evaluation with descending
    /// `max_y` early exit. Returns `(winding, curves_tested)`.
    pub fn eval_winding_vertical_banded(&self, x: f32, y: f32) -> (i32, usize) {
        if !x.is_finite()
            || !y.is_finite()
            || x < self.bounds[0]
            || x > self.bounds[2]
            || y > self.bounds[3]
        {
            return (0, 0);
        }
        let b = band_index(x, self.v_band_scale, self.v_band_offset, self.v_bands.len());
        let band = self.v_bands[b];
        let start = band.offset as usize;
        let end = start + band.count as usize;
        let mut winding = 0i32;
        let mut tested = 0usize;
        for &curve_idx in &self.band_curve_indices[start..end] {
            let curve = &self.curves[curve_idx as usize];
            if curve.max_y() < y {
                break;
            }
            tested += 1;
            winding += eval_vertical_ray_winding(curve, x, y);
        }
        (winding, tested)
    }
}

/// Streaming outline collector implementing `skrifa::PathSink` that converts any
/// TrueType/CFF/vector contour into GPU-ready quadratic Bézier segments.
#[derive(Clone, Debug)]
pub struct SlugCurveSink {
    cubic_tolerance: f32,
    max_curves: usize,
    curves: Vec<SlugQuadraticCurve>,
    start: Option<[f32; 2]>,
    current: Option<[f32; 2]>,
    error: Option<SlugCurveError>,
}

impl Default for SlugCurveSink {
    fn default() -> Self {
        Self::new(DEFAULT_CUBIC_TOLERANCE)
    }
}

impl SlugCurveSink {
    /// Creates a new curve collector with the specified cubic-to-quadratic tolerance.
    pub fn new(cubic_tolerance: f32) -> Self {
        let tolerance = if cubic_tolerance.is_finite() && cubic_tolerance > 0.0 {
            cubic_tolerance
        } else {
            DEFAULT_CUBIC_TOLERANCE
        };
        Self {
            cubic_tolerance: tolerance,
            max_curves: DEFAULT_MAX_CURVES,
            curves: Vec::new(),
            start: None,
            current: None,
            error: None,
        }
    }

    /// Sets an explicit bounded ceiling on emitted curves.
    pub fn with_max_curves(mut self, max_curves: usize) -> Self {
        self.max_curves = max_curves.max(1);
        self
    }

    /// Returns the curves collected so far.
    pub fn curves(&self) -> &[SlugQuadraticCurve] {
        &self.curves
    }

    /// Finishes collection, closing any open subpath and validating errors.
    pub fn finish_curves(mut self) -> Result<Vec<SlugQuadraticCurve>, SlugCurveError> {
        self.push_close();
        if let Some(err) = self.error {
            return Err(err);
        }
        if self.curves.is_empty() {
            return Err(SlugCurveError::EmptyOutline);
        }
        Ok(self.curves)
    }

    /// Finishes collection and compiles horizontal & vertical Slug band tables.
    pub fn finish_band_table(
        self,
        max_bands: usize,
    ) -> Result<SlugGlyphBandTable, SlugCurveError> {
        let curves = self.finish_curves()?;
        SlugGlyphBandTable::from_curves(curves, max_bands)
    }

    /// Starts a new contour at `(x, y)`.
    pub fn push_move(&mut self, x: f32, y: f32) {
        if self.error.is_some() {
            return;
        }
        if !x.is_finite() || !y.is_finite() {
            self.error = Some(SlugCurveError::NonFiniteCoordinate);
            return;
        }
        if self.current.is_some() && self.start.is_some() {
            self.push_close();
        }
        self.start = Some([x, y]);
        self.current = Some([x, y]);
    }

    /// Appends a line segment as a degenerate exact quadratic Bézier curve.
    pub fn push_line(&mut self, x: f32, y: f32) {
        if self.error.is_some() {
            return;
        }
        if !x.is_finite() || !y.is_finite() {
            self.error = Some(SlugCurveError::NonFiniteCoordinate);
            return;
        }
        let Some(p0) = self.current else {
            self.push_move(x, y);
            return;
        };
        let p2 = [x, y];
        if (f64::from(p2[0]) - f64::from(p0[0])).abs() > 1e-7
            || (f64::from(p2[1]) - f64::from(p0[1])).abs() > 1e-7
        {
            let p1 = midpoint(p0, p2);
            self.emit_curve(SlugQuadraticCurve { p0, p1, p2 });
        }
        self.current = Some(p2);
    }

    /// Appends a native quadratic Bézier curve losslessly.
    pub fn push_quad(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
        if self.error.is_some() {
            return;
        }
        if !cx0.is_finite() || !cy0.is_finite() || !x.is_finite() || !y.is_finite() {
            self.error = Some(SlugCurveError::NonFiniteCoordinate);
            return;
        }
        let Some(p0) = self.current else {
            self.push_move(x, y);
            return;
        };
        let p1 = [cx0, cy0];
        let p2 = [x, y];
        if (f64::from(p2[0]) - f64::from(p0[0])).abs() > 1e-7
            || (f64::from(p2[1]) - f64::from(p0[1])).abs() > 1e-7
            || (f64::from(p1[0]) - f64::from(p0[0])).abs() > 1e-7
            || (f64::from(p1[1]) - f64::from(p0[1])).abs() > 1e-7
        {
            self.emit_curve(SlugQuadraticCurve { p0, p1, p2 });
        }
        self.current = Some(p2);
    }

    /// Appends a cubic Bézier curve via adaptive midpoint de Casteljau subdivision.
    pub fn push_cubic(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        if self.error.is_some() {
            return;
        }
        if ![cx0, cy0, cx1, cy1, x, y].into_iter().all(f32::is_finite) {
            self.error = Some(SlugCurveError::NonFiniteCoordinate);
            return;
        }
        let Some(p0) = self.current else {
            self.push_move(x, y);
            return;
        };
        let p1 = [cx0, cy0];
        let p2 = [cx1, cy1];
        let p3 = [x, y];
        self.subdivide_cubic(p0, p1, p2, p3, 0);
        self.current = Some(p3);
    }

    /// Explicitly closes the active subpath back to its starting point.
    pub fn push_close(&mut self) {
        if self.error.is_some() {
            return;
        }
        if let (Some(cur), Some(start)) = (self.current, self.start) {
            if (f64::from(cur[0]) - f64::from(start[0])).abs() > 1e-7
                || (f64::from(cur[1]) - f64::from(start[1])).abs() > 1e-7
            {
                let p1 = midpoint(cur, start);
                self.emit_curve(SlugQuadraticCurve {
                    p0: cur,
                    p1,
                    p2: start,
                });
            }
        }
        self.current = None;
        self.start = None;
    }

    fn emit_curve(&mut self, curve: SlugQuadraticCurve) {
        if self.error.is_some() {
            return;
        }
        if ![curve.p0, curve.p1, curve.p2]
            .into_iter()
            .all(|p| p[0].is_finite() && p[1].is_finite())
        {
            self.error = Some(SlugCurveError::NonFiniteCoordinate);
            return;
        }
        let next = self.curves.len() + 1;
        if next > self.max_curves {
            self.error = Some(SlugCurveError::CurveBudgetExceeded {
                count: next,
                limit: self.max_curves,
            });
            return;
        }
        self.curves.push(curve);
    }

    fn subdivide_cubic(
        &mut self,
        p0: [f32; 2],
        p1: [f32; 2],
        p2: [f32; 2],
        p3: [f32; 2],
        depth: u8,
    ) {
        if self.error.is_some() {
            return;
        }
        let dx =
            f64::from(p3[0]) - 3.0 * f64::from(p2[0]) + 3.0 * f64::from(p1[0]) - f64::from(p0[0]);
        let dy =
            f64::from(p3[1]) - 3.0 * f64::from(p2[1]) + 3.0 * f64::from(p1[1]) - f64::from(p0[1]);
        let max_err = f64::from(CUBIC_QUAD_ERROR_FACTOR) * dx.hypot(dy);
        if max_err <= f64::from(self.cubic_tolerance) || depth >= MAX_CUBIC_SUBDIV_DEPTH {
            let q1 = [
                (0.75 * (f64::from(p1[0]) + f64::from(p2[0]))
                    - 0.25 * (f64::from(p0[0]) + f64::from(p3[0]))) as f32,
                (0.75 * (f64::from(p1[1]) + f64::from(p2[1]))
                    - 0.25 * (f64::from(p0[1]) + f64::from(p3[1]))) as f32,
            ];
            if !q1[0].is_finite() || !q1[1].is_finite() {
                self.error = Some(SlugCurveError::NonFiniteCoordinate);
                return;
            }
            if (f64::from(p3[0]) - f64::from(p0[0])).abs() > 1e-7
                || (f64::from(p3[1]) - f64::from(p0[1])).abs() > 1e-7
                || (f64::from(q1[0]) - f64::from(p0[0])).abs() > 1e-7
                || (f64::from(q1[1]) - f64::from(p0[1])).abs() > 1e-7
            {
                self.emit_curve(SlugQuadraticCurve { p0, p1: q1, p2: p3 });
            }
            return;
        }
        // de Casteljau midpoint split preserves exact shared midpoint `m` (C^0 watertight).
        let p01 = midpoint(p0, p1);
        let p12 = midpoint(p1, p2);
        let p23 = midpoint(p2, p3);
        let p012 = midpoint(p01, p12);
        let p123 = midpoint(p12, p23);
        let m = midpoint(p012, p123);
        self.subdivide_cubic(p0, p01, p012, m, depth + 1);
        self.subdivide_cubic(m, p123, p23, p3, depth + 1);
    }
}

impl PathSink for SlugCurveSink {
    fn move_to(&mut self, x: f32, y: f32) {
        self.push_move(x, y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.push_line(x, y);
    }
    fn quad_to(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
        self.push_quad(cx0, cy0, x, y);
    }
    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        self.push_cubic(cx0, cy0, cx1, cy1, x, y);
    }
    fn close(&mut self) {
        self.push_close();
    }
}

/// Extracts one glyph's unhinted quadratic curves and Slug band table directly
/// from a parsed `ShapingFace`.
pub fn extract_glyph_slug_table(
    face: &crate::ShapingFace,
    glyph_id: crate::GlyphId16,
    cubic_tolerance: f32,
    max_bands: usize,
) -> Result<SlugGlyphBandTable, SlugCurveError> {
    let mut sink = SlugCurveSink::new(cubic_tolerance);
    if face.outline_glyph(glyph_id, &mut sink).is_none() {
        return Err(SlugCurveError::EmptyOutline);
    }
    sink.finish_band_table(max_bands)
}

fn compute_band_axis(min_v: f32, max_v: f32, target_bands: usize) -> (usize, f32, f32, f32) {
    let span_f64 = f64::from(max_v) - f64::from(min_v);
    if !span_f64.is_finite() || span_f64 <= 0.0 || target_bands <= 1 {
        return (1, 0.0, 0.0, 0.0);
    }
    let scale_f64 = target_bands as f64 / span_f64;
    let offset_f64 = -f64::from(min_v) * scale_f64;
    let scale = scale_f64 as f32;
    let offset = offset_f64 as f32;
    let min_mapped = f64::from(min_v) * f64::from(scale) + f64::from(offset);
    let max_mapped = f64::from(max_v) * f64::from(scale) + f64::from(offset);
    // Small boundary slack ensures curves touching a band divider are never missed
    // under IEEE-754 rounding of `floor(coord * scale + offset)`.
    let slack = (span_f64.max(1.0) * 1e-5) as f32;
    if !scale.is_finite()
        || scale <= 0.0
        || !offset.is_finite()
        || !min_mapped.is_finite()
        || !max_mapped.is_finite()
        || !slack.is_finite()
    {
        return (1, 0.0, 0.0, 0.0);
    }
    (target_bands, scale, offset, slack)
}

#[inline]
fn midpoint(a: [f32; 2], b: [f32; 2]) -> [f32; 2] {
    [
        (0.5 * (f64::from(a[0]) + f64::from(b[0]))) as f32,
        (0.5 * (f64::from(a[1]) + f64::from(b[1]))) as f32,
    ]
}

#[inline]
fn band_index(coord: f32, scale: f32, offset: f32, count: usize) -> usize {
    if count <= 1 || !coord.is_finite() || !scale.is_finite() || !offset.is_finite() {
        return 0;
    }
    let idx = (f64::from(coord) * f64::from(scale) + f64::from(offset)).floor();
    if !idx.is_finite() || idx <= 0.0 {
        0
    } else if idx >= (count - 1) as f64 {
        count - 1
    } else {
        idx as usize
    }
}

/// Computes Lengyel's 2-bit root-eligibility code for a quadratic curve shifted
/// so the sample coordinate lies at `0`.
/// Bit 0 (`0x1`): downward root `t1` is eligible; Bit 1 (`0x2`): upward root `t2`.
#[inline]
pub fn slug_root_code(v0: f32, v1: f32, v2: f32) -> u32 {
    slug_root_code_f64(f64::from(v0), f64::from(v1), f64::from(v2))
}

#[inline]
fn slug_root_code_f64(v0: f64, v1: f64, v2: f64) -> u32 {
    let shift = ((v0 > 0.0) as u32) | (((v1 > 0.0) as u32) << 1) | (((v2 > 0.0) as u32) << 2);
    (SLUG_ROOT_MASK >> (shift * 2)) & 0x3
}

/// Solves `a*t^2 - 2*b*t + c = 0` using the cancellation-free Citardauq form
/// in binary64 precision so nearly-linear segments at large font-unit scales
/// (~1000..4000 UPEM) never lose precision from dividing by tiny `a`.
#[inline]
fn solve_quad_roots_f64(v0: f64, v1: f64, v2: f64) -> Option<(f64, f64)> {
    let a = v0 - 2.0 * v1 + v2;
    let b = v0 - v1;
    let c = v0;
    let scale = v0.abs() + 2.0 * v1.abs() + v2.abs();
    if a.abs() <= 1e-7 * scale.max(1.0) {
        let denom = 2.0 * b;
        if denom.abs() <= 1e-12 * scale.max(1.0) {
            return None;
        }
        let t = c / denom;
        return t.is_finite().then_some((t, t));
    }
    let disc = b * b - a * c;
    if disc < 0.0 || !disc.is_finite() {
        return None;
    }
    let sqrt_d = disc.sqrt();
    // Citardauq avoids catastrophic cancellation in `b - sqrt_d` (when b >= 0)
    // and `b + sqrt_d` (when b < 0), while keeping t1 = downward, t2 = upward.
    let (t1, t2) = if b >= 0.0 {
        let q = b + sqrt_d;
        let t1 = if q > 0.0 { c / q } else { 0.0 };
        let t2 = q / a;
        (t1, t2)
    } else {
        let q = b - sqrt_d;
        let t1 = q / a;
        let t2 = if q < 0.0 { c / q } else { 0.0 };
        (t1, t2)
    };
    (t1.is_finite() && t2.is_finite()).then_some((t1, t2))
}

#[cfg(test)]
#[inline]
fn eval_quad_1d(p0: f32, p1: f32, p2: f32, t: f32) -> f32 {
    let u = 1.0 - t;
    u * u * p0 + 2.0 * u * t * p1 + t * t * p2
}

#[inline]
fn eval_quad_1d_f64(p0: f64, p1: f64, p2: f64, t: f64) -> f64 {
    let u = 1.0 - t;
    u * u * p0 + 2.0 * u * t * p1 + t * t * p2
}

#[inline]
fn eval_horizontal_ray_winding(curve: &SlugQuadraticCurve, x: f32, y: f32) -> i32 {
    let y0 = f64::from(curve.p0[1]) - f64::from(y);
    let y1 = f64::from(curve.p1[1]) - f64::from(y);
    let y2 = f64::from(curve.p2[1]) - f64::from(y);
    let code = slug_root_code_f64(y0, y1, y2);
    if code == 0 {
        return 0;
    }
    let Some((t1, t2)) = solve_quad_roots_f64(y0, y1, y2) else {
        return 0;
    };
    let x0 = f64::from(curve.p0[0]) - f64::from(x);
    let x1 = f64::from(curve.p1[0]) - f64::from(x);
    let x2 = f64::from(curve.p2[0]) - f64::from(x);
    let mut delta = 0i32;
    if (code & 1) != 0 && eval_quad_1d_f64(x0, x1, x2, t1) > 0.0 {
        delta -= 1;
    }
    if (code & 2) != 0 && eval_quad_1d_f64(x0, x1, x2, t2) > 0.0 {
        delta += 1;
    }
    delta
}

#[inline]
fn eval_vertical_ray_winding(curve: &SlugQuadraticCurve, x: f32, y: f32) -> i32 {
    let x0 = f64::from(curve.p0[0]) - f64::from(x);
    let x1 = f64::from(curve.p1[0]) - f64::from(x);
    let x2 = f64::from(curve.p2[0]) - f64::from(x);
    let code = slug_root_code_f64(x0, x1, x2);
    if code == 0 {
        return 0;
    }
    let Some((t1, t2)) = solve_quad_roots_f64(x0, x1, x2) else {
        return 0;
    };
    let y0 = f64::from(curve.p0[1]) - f64::from(y);
    let y1 = f64::from(curve.p1[1]) - f64::from(y);
    let y2 = f64::from(curve.p2[1]) - f64::from(y);
    let mut delta = 0i32;
    // Swapping (x, y) reverses 2D orientation, so signs invert to match horizontal winding.
    if (code & 1) != 0 && eval_quad_1d_f64(y0, y1, y2, t1) > 0.0 {
        delta += 1;
    }
    if (code & 2) != 0 && eval_quad_1d_f64(y0, y1, y2, t2) > 0.0 {
        delta -= 1;
    }
    delta
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ShapingFace;
    use std::sync::Arc;

    #[test]
    fn slug_band_tables_match_exhaustive_winding_on_bundled_lato_glyphs() {
        let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-client/public/fonts/lato/Lato-Regular.ttf");
        let raw = std::fs::read(font_path).expect("bundled Lato-Regular.ttf");
        let face = ShapingFace::parse(Arc::new(raw), 0, &[]).expect("valid Lato face");

        let mut total_exhaustive_curves = 0usize;
        let mut total_banded_curves = 0usize;

        for ch in ['A', 'B', 'g', 'S', '@', '&'] {
            let gid = face.glyph_index(ch).expect("glyph index");
            let table =
                extract_glyph_slug_table(&face, gid, DEFAULT_CUBIC_TOLERANCE, MAX_SLUG_BANDS)
                    .expect("valid glyph band table");
            assert!(!table.curves.is_empty());
            assert!(!table.h_bands.is_empty());
            assert!(!table.v_bands.is_empty());

            let [min_x, min_y, max_x, max_y] = table.bounds;
            let w = (max_x - min_x).max(1.0);
            let h = (max_y - min_y).max(1.0);

            // Sample an irrational-offset 48x48 grid to avoid exact curve tangents.
            for gy in 0..48 {
                let y = min_y + ((gy as f32 + 0.371) / 48.0) * h;
                for gx in 0..48 {
                    let x = min_x + ((gx as f32 + 0.619) / 48.0) * w;
                    let expected = table.eval_winding_exhaustive(x, y);
                    let (banded_h, tested_h) = table.eval_winding_banded(x, y);
                    let (banded_v, _tested_v) = table.eval_winding_vertical_banded(x, y);
                    assert_eq!(
                        banded_h, expected,
                        "horizontal band mismatch for '{ch}' at ({x}, {y})"
                    );
                    assert_eq!(
                        banded_v, expected,
                        "vertical band mismatch for '{ch}' at ({x}, {y})"
                    );
                    total_exhaustive_curves += table.curves.len();
                    total_banded_curves += tested_h;
                }
            }
        }

        // Banding + descending max_x early exit must cut average curve evaluations materially.
        assert!(
            total_banded_curves * 3 < total_exhaustive_curves,
            "expected >=3x reduction in curve evaluations, got banded={total_banded_curves} vs exhaustive={total_exhaustive_curves}"
        );
    }

    #[test]
    fn cubic_de_casteljau_flattening_bounds_error_and_matches_winding() {
        // Approximate a unit circle of radius 100 using 4 cubic Bézier arcs.
        let r = 100.0_f32;
        let k = 0.552_284_75_f32 * r;
        let mut sink = SlugCurveSink::new(0.05);
        sink.push_move(r, 0.0);
        sink.push_cubic(r, k, k, r, 0.0, r);
        sink.push_cubic(-k, r, -r, k, -r, 0.0);
        sink.push_cubic(-r, -k, -k, -r, 0.0, -r);
        sink.push_cubic(k, -r, r, -k, r, 0.0);
        sink.push_close();

        let table = sink.finish_band_table(8).expect("valid cubic circle table");
        assert!(table.curves.len() >= 8);

        // Every quadratic midpoint lies within 0.06 units of the true circle radius 100.
        for c in &table.curves {
            let mx = eval_quad_1d(c.p0[0], c.p1[0], c.p2[0], 0.5);
            let my = eval_quad_1d(c.p0[1], c.p1[1], c.p2[1], 0.5);
            let dist = mx.hypot(my);
            assert!(
                (dist - r).abs() < 0.1,
                "quadratic approximation deviated from circle: radius={dist}"
            );
        }

        // Interior center has winding +1; exterior has winding 0 on all three evaluators.
        assert_eq!(table.eval_winding_exhaustive(0.13, -0.27), 1);
        assert_eq!(table.eval_winding_banded(0.13, -0.27).0, 1);
        assert_eq!(table.eval_winding_vertical_banded(0.13, -0.27).0, 1);
        assert_eq!(table.eval_winding_exhaustive(120.0, 120.0), 0);
        assert_eq!(table.eval_winding_banded(120.0, 120.0).0, 0);
        assert_eq!(table.eval_winding_vertical_banded(120.0, 120.0).0, 0);
    }

    #[test]
    fn slug_sink_fails_closed_on_empty_non_finite_and_budget_overflow() {
        let empty = SlugCurveSink::default().finish_band_table(4);
        assert_eq!(empty, Err(SlugCurveError::EmptyOutline));

        let mut bad = SlugCurveSink::default();
        bad.push_move(0.0, 0.0);
        bad.push_line(f32::NAN, 10.0);
        assert_eq!(bad.finish_curves(), Err(SlugCurveError::NonFiniteCoordinate));

        let mut bounded = SlugCurveSink::default().with_max_curves(2);
        bounded.push_move(0.0, 0.0);
        bounded.push_line(10.0, 0.0);
        bounded.push_line(10.0, 10.0);
        bounded.push_line(0.0, 10.0);
        bounded.push_close();
        assert_eq!(
            bounded.finish_curves(),
            Err(SlugCurveError::CurveBudgetExceeded { count: 3, limit: 2 })
        );
    }

    #[test]
    fn extreme_finite_coordinates_keep_finite_bands_and_non_finite_queries_early_exit() {
        // Tiny finite height (1e-39) must not produce +inf scale or NaN offset.
        let tiny_curves = (0..8)
            .map(|i| {
                let x = i as f32;
                SlugQuadraticCurve {
                    p0: [x, 0.0],
                    p1: [x + 0.5, 0.5e-39],
                    p2: [x + 1.0, 1e-39],
                }
            })
            .collect();
        let tiny_table = SlugGlyphBandTable::from_curves(tiny_curves, 8).unwrap();
        assert!(tiny_table.h_band_scale.is_finite());
        assert!(tiny_table.h_band_offset.is_finite());
        assert!(tiny_table.v_band_scale.is_finite());
        assert!(tiny_table.v_band_offset.is_finite());
        assert_eq!(tiny_table.h_bands.len(), 1);

        // Huge finite span (±2e38) must keep finite non-zero band scale and non-empty upper bands.
        let huge_curves = vec![
            SlugQuadraticCurve {
                p0: [-2e38, -2e38],
                p1: [0.0, -2e38],
                p2: [2e38, -2e38],
            },
            SlugQuadraticCurve {
                p0: [2e38, -2e38],
                p1: [2e38, 0.0],
                p2: [2e38, 2e38],
            },
            SlugQuadraticCurve {
                p0: [2e38, 2e38],
                p1: [0.0, 2e38],
                p2: [-2e38, 2e38],
            },
            SlugQuadraticCurve {
                p0: [-2e38, 2e38],
                p1: [-2e38, 0.0],
                p2: [-2e38, -2e38],
            },
            SlugQuadraticCurve {
                p0: [-1e38, -1e38],
                p1: [0.0, 0.0],
                p2: [1e38, 1e38],
            },
            SlugQuadraticCurve {
                p0: [1e38, 1e38],
                p1: [1e38, 1.5e38],
                p2: [1e38, 2e38],
            },
        ];
        let huge_table = SlugGlyphBandTable::from_curves(huge_curves, 4).unwrap();
        assert!(huge_table.h_band_scale.is_finite() && huge_table.h_band_scale > 0.0);
        assert!(huge_table.h_band_offset.is_finite());
        assert!(huge_table.h_bands.last().unwrap().count > 0);
        assert_eq!(
            huge_table.eval_winding_banded(0.0, 0.0).0,
            huge_table.eval_winding_exhaustive(0.0, 0.0)
        );

        // Non-finite query coordinates must exit immediately without scanning any curves.
        for (qx, qy) in [
            (f32::NAN, f32::NAN),
            (f32::NAN, 0.0),
            (0.0, f32::NAN),
            (f32::INFINITY, 0.0),
            (0.0, f32::NEG_INFINITY),
        ] {
            assert_eq!(huge_table.eval_winding_banded(qx, qy), (0, 0));
            assert_eq!(huge_table.eval_winding_vertical_banded(qx, qy), (0, 0));
            assert_eq!(huge_table.eval_winding_exhaustive(qx, qy), 0);
        }
    }

    #[test]
    fn cubic_with_large_finite_coordinates_never_emits_non_finite_control_points() {
        let mut sink = SlugCurveSink::default();
        sink.push_move(0.0, 0.0);
        sink.push_cubic(2e38, 0.0, 2e38, 2e38, 0.0, 2e38);
        sink.push_close();
        let curves = sink
            .finish_curves()
            .expect("representable large finite cubic must stay finite");
        assert!(!curves.is_empty());
        for c in &curves {
            for p in [c.p0, c.p1, c.p2] {
                assert!(p[0].is_finite() && p[1].is_finite(), "non-finite curve {c:?}");
            }
        }

        // Control points whose quadratic projection exceeds f32::MAX must fail closed.
        let mut overflow = SlugCurveSink::default();
        overflow.push_move(-3.4e38, 0.0);
        overflow.push_cubic(3.4e38, 0.0, 3.4e38, 1.0, -3.4e38, 1.0);
        overflow.push_close();
        match overflow.finish_curves() {
            Ok(curves) => {
                for c in &curves {
                    for p in [c.p0, c.p1, c.p2] {
                        assert!(p[0].is_finite() && p[1].is_finite(), "non-finite {c:?}");
                    }
                }
            }
            Err(err) => assert_eq!(err, SlugCurveError::NonFiniteCoordinate),
        }
    }
}
