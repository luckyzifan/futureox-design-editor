//! Native Sketch shadow spread geometry and steep radial progressive blur GPU
//! plate scheduling.
//!
//! 1. **Analytical rectangle/rounded-rectangle shadow spread**:
//!    Separable screen-aligned morphology (`morphology_alpha` / GPU mode 5)
//!    matches native Sketch only on axis-aligned sharp rectangles with integer
//!    device spread. On rounded rectangles it preserves the unspread corner
//!    arc radius while shifting the arc center by `(±spread, ±spread)` (causing
//!    diagonal protrusions of `spread * (sqrt(2) - 1)`), and on rotated shapes
//!    it dilates along screen X/Y axes instead of the layer's local axes.
//!    Native Sketch offsets a rectangle `[0, 0, w, h]` in node-local space to
//!    `[-d, -d, w + 2*d, h + 2*d]` (`d = +spread` for outer shadows,
//!    `d = -spread` for inner shadows), keeping sharp corners sharp (`r_i == 0`
//!    stays `0`) and offsetting nonzero corner radii to `(r_i + d).max(0)`.
//!
//! 2. **Steep radial progressive blur GPU plate schedule**:
//!    Computes the intrinsic radial sigma slope and constant-radius plate
//!    levels from compiled progressive-blur uniforms so hardware GPU backends
//!    (`design-gpu`) execute the same multi-plate gather as the CPU kernel
//!    without duplicating slope/level logic across crates.

use crate::{
    blend::{Pixel, Surface},
    effects::{self, BlurFilter},
    math::{Point, Transform},
    path::{Contour, Path},
    raster::{Coverage, RasterWorkspace},
    scene::{Document, Effect, Node},
};

const SHARP_BACKDROP_SIGMA: f32 = 0.7 * std::f32::consts::SQRT_2 * 0.75;
const FULL_BACKDROP_SIGMA: f32 = 1.5 * std::f32::consts::SQRT_2 * 0.75;

/// Deterministic scene key for precompiled GPU shadow-spread paths. Two shadows
/// on the same node with the same kind and spread share one compiled `GpuPath`.
pub fn spread_path_key(node_id: &str, fx: &Effect) -> String {
    format!("{}:{}:{:016x}", node_id, fx.kind, fx.spread.to_bits())
}

/// Extra axis-aligned halo beyond `|spread| * scale` needed when a rotated or
/// sheared rectangle expands locally by `+spread` along both axes. Returns
/// exact `0.0` for axis-aligned transforms or non-positive outer spreads so
/// existing axis-aligned bounds and tile plans stay bit-identical.
pub(crate) fn rotated_spread_extra_outset(node: &Node, matrix: Transform, scale: f64) -> f64 {
    if node.kind != "rectangle" || (matrix.0[1] == 0. && matrix.0[2] == 0.) {
        return 0.;
    }
    let extra_factor = std::f64::consts::SQRT_2 - 1.;
    node.effects
        .iter()
        .filter(|e| e.visible && e.kind == "shadow" && e.shadow_knockout && e.spread > 0.)
        .map(|e| e.spread * extra_factor * scale)
        .sum()
}

fn has_opaque_fill(node: &Node) -> bool {
    node.fills.iter().any(|p| {
        if !p.visible || p.opacity < 1. || p.blend != "normal" {
            return false;
        }
        match p.kind.as_str() {
            "solid" => crate::color::parse(&p.color, crate::color::ColorSpace::Srgb)
                .is_ok_and(|(_, _, a)| a >= 1. - 1e-6),
            "linear" | "radial" | "angular" | "diamond" => {
                !p.stops.is_empty()
                    && p.stops.iter().all(|s| {
                        crate::color::parse(&s.color, crate::color::ColorSpace::Srgb)
                            .is_ok_and(|(_, _, a)| a >= 1. - 1e-6)
                    })
            }
            _ => false,
        }
    })
}

/// True when `fx` is a shadow with nonzero spread on a pure filled rectangle
/// whose analytical local offset differs from screen-aligned integer box
/// morphology (i.e. rounded corners, smooth corners, rotation/shear, or
/// fractional device spread).
pub(crate) fn is_non_trivial_rect_spread(
    doc: &Document,
    node: &Node,
    fx: &Effect,
    matrix: Transform,
) -> bool {
    if !matches!(fx.kind.as_str(), "shadow" | "inner-shadow") {
        return false;
    }
    let is_sketch = fx.shadow_knockout
        || doc
            .design_system
            .as_ref()
            .is_some_and(|ds| !ds.sketch_containers.is_empty())
        || doc
            .color_management
            .is_some_and(|c| c.compositing_space.is_some());
    if !is_sketch {
        return false;
    }
    let scale = matrix.max_scale();
    if !(scale.is_finite() && scale > 0. && fx.spread.is_finite()) {
        return false;
    }
    let device_spread = fx.spread * scale;
    if device_spread.abs() < 0.5 {
        return false;
    }
    if node.kind != "rectangle"
        || !node.render_children().is_empty()
        || node.mask
        || node.clip
        || node.vector_brush.is_some()
        || node.dynamic_stroke.is_some()
        || node.path_offset != 0.
        || !(node.width.is_finite() && node.height.is_finite() && node.width > 0. && node.height > 0.)
    {
        return false;
    }
    if !has_opaque_fill(node) || node.strokes.iter().any(|s| s.visible && s.width > 0.) {
        return false;
    }
    for earlier in &node.effects {
        if !earlier.visible {
            continue;
        }
        if std::ptr::eq(earlier, fx) || matches!(earlier.kind.as_str(), "shadow" | "inner-shadow") {
            break;
        }
        if matches!(
            earlier.kind.as_str(),
            "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur" | "texture"
        ) {
            return false;
        }
    }
    let has_corners = node.radii.iter().any(|&r| r > 0.) || node.smoothing > 0.;
    let rotated_or_sheared = matrix.0[1] != 0. || matrix.0[2] != 0.;
    let fractional_spread = (device_spread - device_spread.round()).abs() > 1e-6;
    if !has_corners && !rotated_or_sheared && !fractional_spread {
        // Axis-aligned sharp rectangle with integer device spread: existing
        // separable morphology produces the identical rectangle.
        return false;
    }
    if !has_corners {
        // Imported Sketch rectangles also carry a 4-point network; verify the
        // authored outline is genuinely the `[0, 0, width, height]` rectangle
        // rather than a custom edited polygon.
        let Ok((fill, _)) = node.paths() else {
            return false;
        };
        let Ok(flat) = fill.flatten(Transform::default(), 0.015625) else {
            return false;
        };
        let Some([x0, y0, x1, y1]) = crate::coverage::rectangle(&flat) else {
            return false;
        };
        if (x0 - 0.).abs() > 1e-6
            || (y0 - 0.).abs() > 1e-6
            || (x1 - node.width).abs() > 1e-6
            || (y1 - node.height).abs() > 1e-6
        {
            return false;
        }
    }
    true
}

/// Flatten the analytical spread-offset rectangle in device space. Returns an
/// empty contour list when negative spread erodes the rectangle completely.
pub(crate) fn spread_rect_contours(
    node: &Node,
    fx: &Effect,
    matrix: Transform,
) -> Result<Vec<Contour>, String> {
    let inner = fx.kind == "inner-shadow";
    let d = if inner { -fx.spread } else { fx.spread };
    let w = node.width + 2. * d;
    let h = node.height + 2. * d;
    if !(w > 0. && h > 0.) {
        return Ok(Vec::new());
    }
    let radii = node
        .radii
        .map(|r| if r > 0. { (r + d).max(0.) } else { 0. });
    let path = Path::rectangle(w, h, radii, node.smoothing);
    let shift = Transform([1., 0., 0., 1., -d, -d]);
    path.flatten(matrix.concat(shift), 0.015625)
}

/// Build the blurred shadow-alpha surface for the 4-plane coherent CPU painter
/// when `is_non_trivial_rect_spread` applies.
#[allow(clippy::too_many_arguments)]
pub(crate) fn coherent_spread_shadow_alpha(
    doc: &Document,
    node: &Node,
    fx: &Effect,
    matrix: Transform,
    basis: &Surface,
    filter: BlurFilter,
    coverage_compatible: bool,
    compatible: bool,
) -> Result<Option<Surface>, String> {
    if !is_non_trivial_rect_spread(doc, node, fx, matrix) {
        return Ok(None);
    }
    let rect = basis.rect;
    let contours = spread_rect_contours(node, fx, matrix)?;
    let mut alpha = basis.new_like(rect)?;
    if !contours.is_empty() && !rect.empty() {
        let _guard = alpha.reserve_scratch::<f32>(rect.pixels())?;
        let mut ws = RasterWorkspace::default();
        if coverage_compatible {
            let quantize_sample = doc.color_management.is_none();
            let planes = [
                ws.sample(&contours, rect, false, Some(0), quantize_sample)?,
                ws.sample(&contours, rect, false, Some(1), quantize_sample)?,
                ws.sample(&contours, rect, false, Some(2), quantize_sample)?,
                ws.sample(&contours, rect, false, Some(3), quantize_sample)?,
            ];
            let sub = planes[0].rect();
            for y in sub.y..sub.bottom() {
                for x in sub.x..sub.right() {
                    if let Some(idx) = rect.index(x, y) {
                        if compatible {
                            let sum: u32 = planes
                                .iter()
                                .map(|m| (m.at(x, y).clamp(0., 1.) * 255.).round_ties_even() as u32)
                                .sum();
                            let a = ((sum + 2) / 4) as f32 / 255.;
                            alpha.pixels[idx] = Pixel([0., 0., 0., a]);
                        } else {
                            let a: f32 = planes.iter().map(|m| m.at(x, y) * 0.25).sum();
                            alpha.pixels[idx] = Pixel([0., 0., 0., a]);
                        }
                    }
                }
            }
        } else {
            let mask = ws.area(&contours, rect, false)?;
            for y in mask.rect.y..mask.rect.bottom() {
                for x in mask.rect.x..mask.rect.right() {
                    if let Some(idx) = rect.index(x, y) {
                        alpha.pixels[idx] = Pixel([0., 0., 0., mask.at(x, y)]);
                    }
                }
            }
        }
    }
    effects::blur_shadow_alpha(alpha, filter).map(Some)
}

/// Build the colored shadow surface for the single-plane analytic CPU painter
/// when `is_non_trivial_rect_spread` applies.
#[allow(clippy::too_many_arguments)]
pub(crate) fn single_plane_spread_shadow(
    doc: &Document,
    node: &Node,
    fx: &Effect,
    matrix: Transform,
    basis: &Surface,
    painted: Pixel,
    filter: BlurFilter,
    dx: f64,
    dy: f64,
) -> Result<Option<Surface>, String> {
    if !is_non_trivial_rect_spread(doc, node, fx, matrix) {
        return Ok(None);
    }
    let rect = basis.rect;
    let contours = spread_rect_contours(node, fx, matrix)?;
    let mut alpha = basis.new_like(rect)?;
    if !contours.is_empty() && !rect.empty() {
        let _guard = alpha.reserve_scratch::<f32>(rect.pixels())?;
        let mut ws = RasterWorkspace::default();
        let mask = ws.area(&contours, rect, false)?;
        for y in mask.rect.y..mask.rect.bottom() {
            for x in mask.rect.x..mask.rect.right() {
                if let Some(idx) = rect.index(x, y) {
                    alpha.pixels[idx] = Pixel([0., 0., 0., mask.at(x, y)]);
                }
            }
        }
    }
    let blurred = effects::blur_shadow_alpha(alpha, filter)?;
    let inner = fx.kind == "inner-shadow";
    effects::color_shadow_linear_owned_impl(basis, blurred, painted, dx, dy, inner, true).map(Some)
}

/// Schedule constant-radius Gaussian plates for steep radial progressive blurs
/// on GPU (`design-gpu`). `field` is the uniform slice returned by
/// `sketch_progressive_blur::uniforms`:
/// `[along.x, along.y, along.z, radial, across.x, across.y, across.z, stop_count, s0_pos, s0_str, ...]`.
pub fn gpu_radial_plate_schedule(
    field: &[f32],
    sigma: f32,
    clamp_edges: bool,
    preserves_sharp: bool,
) -> Option<(Vec<f32>, [f32; 2])> {
    if field.len() < 12 || field[3] <= 0.5 || !(sigma.is_finite() && sigma > 0.) {
        return None;
    }
    let stop_count = field[7] as usize;
    if stop_count < 2 || field.len() < 8 + stop_count * 2 {
        return None;
    }
    let mut strongest = 0f32;
    let mut max_stop_slope = 0f32;
    for i in 0..stop_count {
        let pos = field[8 + i * 2];
        let val = field[8 + i * 2 + 1];
        strongest = strongest.max(val);
        if i > 0 {
            let prev_pos = field[8 + (i - 1) * 2];
            let prev_val = field[8 + (i - 1) * 2 + 1];
            let span = pos - prev_pos;
            if span > 1e-6 {
                max_stop_slope = max_stop_slope.max(((val - prev_val) / span).abs());
            }
        }
    }
    let sigma_max = sigma * strongest;
    if sigma_max < 4. || max_stop_slope == 0. {
        return None;
    }
    let [a0, a1] = [f64::from(field[0]), f64::from(field[1])];
    let [b0, b1] = [f64::from(field[4]), f64::from(field[5])];
    let s1 = a0 * a0 + a1 * a1 + b0 * b0 + b1 * b1;
    let det = a0 * b1 - a1 * b0;
    let disc = (s1 * s1 - 4. * det * det).max(0.).sqrt();
    let max_singular = (0.5 * (s1 + disc)).sqrt() as f32;
    let intrinsic_slope = sigma * max_stop_slope * max_singular;
    if !(intrinsic_slope > 0.35) {
        return None;
    }
    let mut levels = vec![0.];
    if sigma_max < 2. {
        levels.push(sigma_max);
    } else {
        let mut value = 2f32;
        loop {
            if value >= sigma_max - 1e-3 {
                break;
            }
            levels.push(value);
            let next = value * 2.;
            if next >= sigma_max - 1e-3 {
                break;
            }
            value = next;
        }
        levels.push(sigma_max);
    }
    let sharp = if preserves_sharp {
        if clamp_edges {
            [SHARP_BACKDROP_SIGMA, FULL_BACKDROP_SIGMA]
        } else {
            [0.7, 1.5]
        }
    } else {
        [0., 0.]
    };
    let _ = Point::default();
    Some((levels, sharp))
}
