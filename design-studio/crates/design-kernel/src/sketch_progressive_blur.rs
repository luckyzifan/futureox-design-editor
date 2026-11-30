//! Sketch-style variable-radius blur. The strength field is evaluated in
//! layer space. Three or four fractional boxes per axis approximate a Gaussian
//! with the requested local variance. The existing two-end Figma filter is
//! separate.
//!
//! A separable stack uses each pixel's radius on an image that was already
//! blurred with its neighbors' radii. That matches a per-pixel Gaussian while
//! the radius changes slowly. A steep radial field does not: the kernel at a
//! pixel has to be gathered from the sharp source at that pixel's own radius.
//! Those ramps blend a short stack of constant-radius plates. Gentle ramps
//! and every linear ramp stay on the separable stack.

use crate::{
    blend::{Pixel, Surface},
    math::{Point, Rect, Transform},
    scene::{BlurRampShape, GradientBlurParameters},
};

/// A hard rectangular source has no curved, textured, or stroked coverage
/// to rephase when the very smallest foreground filters retain its edge.
pub(crate) fn sharp_linear_layer(node: &crate::scene::Node) -> bool {
    if node.kind != "rectangle"
        || node.mask
        || node.blend != "normal"
        || !node.children.is_empty()
        || node.radii.iter().any(|&radius| radius != 0.)
        || node.strokes.iter().any(|stroke| stroke.visible)
        || node
            .fills
            .iter()
            .any(|fill| fill.visible && (fill.kind != "solid" || fill.blend != "normal"))
    {
        return false;
    }
    let mut effects = node.effects.iter().filter(|effect| effect.visible);
    effects.next().is_some_and(|effect| {
        effect.kind == "gaussian-blur"
            && effect
                .sketch_ramp()
                .and_then(|ramp| ramp.sketch.as_ref())
                .is_some_and(|ramp| ramp.shape == BlurRampShape::Linear)
    }) && effects.next().is_none()
}

pub fn layer_edges_on_pixels([width, height]: [f64; 2], matrix: Transform) -> bool {
    let [a, b, c, d, x, y] = matrix.0;
    b == 0.
        && c == 0.
        && a > 0.
        && d > 0.
        && [x, y, x + a * width, y + d * height]
            .iter()
            .all(|value| value.is_finite() && value.fract() == 0.)
}

/// A rotated rectangular lens samples the backdrop inside its own capture
/// rectangle. Extend its edge texels into the screen-aligned allocation so
/// separable screen-space filters do not see unrelated pixels in its corners.
#[derive(Clone, Copy)]
pub(crate) struct RotatedBackdrop {
    inverse: Transform,
    world: Transform,
    inset: [f64; 2],
    size: [f64; 2],
    density: [f64; 2],
}

impl RotatedBackdrop {
    pub(crate) fn for_node(
        doc: &crate::scene::Document,
        node: &crate::scene::Node,
        effect: &crate::scene::Effect,
        world: Transform,
    ) -> Option<Self> {
        (effect.radius > 0.)
            .then(|| Self::for_capture(doc, node, effect, world))
            .flatten()
    }

    pub(crate) fn for_color_only(
        doc: &crate::scene::Document,
        node: &crate::scene::Node,
        effect: &crate::scene::Effect,
        world: Transform,
    ) -> Option<Self> {
        (effect.radius == 0.
            && effect
                .color_controls
                .as_ref()
                .is_some_and(|controls| !controls.is_identity()))
        .then(|| Self::for_capture(doc, node, effect, world))
        .flatten()
    }

    fn for_capture(
        doc: &crate::scene::Document,
        node: &crate::scene::Node,
        effect: &crate::scene::Effect,
        world: Transform,
    ) -> Option<Self> {
        if node.kind != "rectangle"
            || node.mask
            || node.passes_backdrop()
            || effect.kind != "background-blur"
            || effect.sketch_ramp().is_none()
            || node.effects.iter().any(|e| {
                e.visible
                    && matches!(
                        e.kind.as_str(),
                        "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur"
                    )
            })
        {
            return None;
        }
        let [a, b, c, d, _, _] = world.0;
        let [sx, sy] = [a.hypot(b), c.hypot(d)];
        if !(sx.is_finite() && sy.is_finite() && sx > 0. && sy > 0.) {
            return None;
        }
        let axis = [a / sx, b / sx, c / sy, d / sy];
        let size = [node.width, node.height];
        // Right-angle rotations use the same screen capture; sheared lenses
        // have no orthogonal edge texels to extend.
        if axis.iter().any(|v| v.abs() <= 1e-8)
            || (axis[0] * axis[2] + axis[1] * axis[3]).abs() > 1e-6
            || size.iter().any(|v| !v.is_finite() || *v <= 0.)
        {
            return None;
        }
        // An opaque normal fill already hides the backdrop. Keep the
        // established antialiasing for that paint's outside edge.
        if node.fills.iter().any(|p| {
            p.visible
                && p.kind == "solid"
                && p.blend == "normal"
                && p.opacity == 1.
                && crate::color::pixel(doc.color_management, &p.color, 1.)
                    .is_ok_and(|c| c.0[3] == 1.)
        }) {
            return None;
        }
        let inverse = world.inverse().ok()?;
        Some(Self {
            inverse,
            world,
            size,
            density: [sx, sy],
            inset: [(0.5 / sx).min(size[0] / 2.), (0.5 / sy).min(size[1] / 2.)],
        })
    }

    // The color-only effect reads the rotated capture at its own texel phase.
    // Reconstruct that sample directly to avoid a second full-sized surface.
    pub(crate) fn sample_color_only(self, point: Point, backdrop: &Surface) -> Pixel {
        let local = self.inverse.point(point);
        let grid = [
            local.x * self.density[0] - 0.5,
            local.y * self.density[1] - 0.5,
        ];
        let cell = grid.map(f64::floor);
        let phase = [grid[0] - cell[0], grid[1] - cell[1]];
        let sample = |x: f64, y: f64| {
            let local_x = ((cell[0] + x + 0.5) / self.density[0])
                .clamp(self.inset[0], self.size[0] - self.inset[0]);
            let local_y = ((cell[1] + y + 0.5) / self.density[1])
                .clamp(self.inset[1], self.size[1] - self.inset[1]);
            let world = self.world.point(Point::new(local_x, local_y));
            backdrop.sample_linear(world.x, world.y)
        };
        let top = sample(0., 0.).interpolate(sample(1., 0.), phase[0] as f32, false);
        let bottom = sample(0., 1.).interpolate(sample(1., 1.), phase[0] as f32, false);
        top.interpolate(bottom, phase[1] as f32, false)
    }

    pub(crate) fn limits(self) -> [f64; 4] {
        [
            self.inset[0],
            self.inset[1],
            self.size[0] - self.inset[0],
            self.size[1] - self.inset[1],
        ]
    }

    #[inline]
    pub(crate) fn sample(self, point: Point) -> Point {
        let p = self.inverse.point(point);
        let x = p.x.clamp(self.inset[0], self.size[0] - self.inset[0]);
        let y = p.y.clamp(self.inset[1], self.size[1] - self.inset[1]);
        let [a, b, c, d, _, _] = self.world.0;
        Point::new(
            point.x + (a * (x - p.x) + c * (y - p.y)),
            point.y + (b * (x - p.x) + d * (y - p.y)),
        )
    }
}

struct Field {
    along: [f32; 3],
    across: [f32; 3],
    radial: bool,
    stops: Vec<[f32; 2]>,
}

impl Field {
    fn new(
        params: &GradientBlurParameters,
        matrix: Transform,
        bounds: Rect,
    ) -> Result<Self, String> {
        let ramp = params.sketch.as_ref().ok_or("Missing Sketch blur ramp")?;
        let inverse = matrix.inverse_composed(bounds)?.0;
        let [x, y] = params.start;
        let dx = params.end[0] - x;
        let dy = params.end[1] - y;
        let length_squared = dx * dx + dy * dy;
        let ratio = if ramp.ellipse == 0. { 1. } else { ramp.ellipse };
        let row = |a: f64, b: f64| {
            [
                (a * inverse[0] + b * inverse[1]) as f32,
                (a * inverse[2] + b * inverse[3]) as f32,
                (a * (inverse[4] - x) + b * (inverse[5] - y)) as f32,
            ]
        };
        let (along, across) = if length_squared > 0. {
            (
                row(dx / length_squared, dy / length_squared),
                row(-dy / length_squared / ratio, dx / length_squared / ratio),
            )
        } else {
            ([0.; 3], [0.; 3])
        };
        if !along.iter().chain(&across).all(|value| value.is_finite()) {
            return Err("Sketch blur ramp transform exceeds the precision limit".into());
        }
        Ok(Self {
            along,
            across,
            radial: ramp.shape == BlurRampShape::Radial,
            stops: ramp
                .stops
                .iter()
                .map(|stop| [stop.offset as f32, stop.strength as f32])
                .collect(),
        })
    }

    fn strength(&self, x: f32, y: f32) -> f32 {
        let project = |[a, b, c]: [f32; 3]| a.mul_add(x, b.mul_add(y, c));
        let along = project(self.along);
        let position = if self.radial {
            let across = project(self.across);
            (along * along + across * across).sqrt()
        } else {
            along
        }
        .clamp(0., 1.);
        let after = self.stops.partition_point(|stop| stop[0] <= position);
        if after == 0 {
            return self.stops[0][1];
        }
        let [low, strength] = self.stops[after - 1];
        let Some(&[high, end]) = self.stops.get(after) else {
            return strength;
        };
        strength + (end - strength) * ((position - low) / (high - low))
    }

    /// Intrinsic maximum per-device-pixel sigma slope across this ramp's stops,
    /// independent of any crop rectangle or capture origin.
    fn intrinsic_sigma_slope(&self, sigma: f32) -> f32 {
        if !self.radial || self.stops.len() < 2 || !(sigma > 0.) {
            return 0.;
        }
        let max_stop_slope = self
            .stops
            .windows(2)
            .filter_map(|pair| {
                let span = pair[1][0] - pair[0][0];
                (span > 1e-6).then(|| ((pair[1][1] - pair[0][1]) / span).abs())
            })
            .fold(0f32, f32::max);
        if max_stop_slope == 0. {
            return 0.;
        }
        let [a0, a1, _] = self.along.map(f64::from);
        let [b0, b1, _] = self.across.map(f64::from);
        let s1 = a0 * a0 + a1 * a1 + b0 * b0 + b1 * b1;
        let det = a0 * b1 - a1 * b0;
        let disc = (s1 * s1 - 4. * det * det).max(0.).sqrt();
        let max_singular = (0.5 * (s1 + disc)).sqrt() as f32;
        sigma * max_stop_slope * max_singular
    }
}

/// Values for the matching GPU box pass. Keep the coordinates in physical
/// pixels, including any fractional origin of a backdrop capture.
pub fn uniforms(
    params: &GradientBlurParameters,
    matrix: Transform,
    bounds: Rect,
) -> Result<Vec<f32>, String> {
    let field = Field::new(params, matrix, bounds)?;
    let mut values = Vec::with_capacity(8 + field.stops.len() * 2);
    values.extend_from_slice(&field.along);
    values.push(f32::from(field.radial));
    values.extend_from_slice(&field.across);
    values.push(field.stops.len() as f32);
    values.extend(field.stops.into_iter().flatten());
    Ok(values)
}

fn box_radius(sigma: f32, boxes: usize) -> (usize, f32) {
    let boxes = boxes.max(1) as f32;
    let variance = sigma * sigma / boxes;
    // The integer box [-r,r] has variance r(r+1)/3. Include the two
    // neighbouring taps fractionally, solving for this pass's variance.
    let radius = (((12. * variance + 1.).sqrt() - 1.) * 0.5).floor();
    let weight = 2. * radius + 1.;
    let edge = radius + 1.;
    let fraction = if edge * edge == variance {
        0.
    } else {
        weight * (variance - radius * edge / 3.) / (2. * (edge * edge - variance))
    };
    (radius as usize, fraction.clamp(0., 1.))
}

fn variable_ramp(radial: bool, stops: usize) -> bool {
    radial || stops > 2
}

/// Local box count. A zero stop must not force the strong end of the same
/// ramp back onto three boxes: the kernel width follows the radius at the
/// sample, and a fourth box is identity wherever that radius is still small.
fn local_box_count(variable: bool, local_sigma: f32) -> usize {
    if variable && local_sigma >= 4. { 4 } else { 3 }
}

/// Whole-image passes. Four boxes run when any sample on this ramp reaches
/// four device pixels; the sharp samples skip that extra pair.
pub fn scheduled_boxes(params: &GradientBlurParameters, sigma: f64) -> usize {
    let Some(ramp) = params.sketch.as_ref() else {
        return 3;
    };
    if !(sigma.is_finite() && sigma > 0.) {
        return 3;
    }
    // f32 matches the sample used by each device pixel and by the WGSL pair.
    let sigma = sigma as f32;
    let max_strength = ramp
        .stops
        .iter()
        .map(|stop| stop.strength as f32)
        .fold(0., f32::max);
    if variable_ramp(ramp.shape == BlurRampShape::Radial, ramp.stops.len())
        && sigma * max_strength >= 4.
    {
        4
    } else {
        3
    }
}

/// Furthest device tap of one axis at the strongest stop, summed across the
/// scheduled boxes. Capture padding must cover this or the outer samples
/// repeat the frame edge.
pub fn read_reach(params: &GradientBlurParameters, sigma: f64) -> i32 {
    let boxes = scheduled_boxes(params, sigma);
    let max_strength = params
        .sketch
        .as_ref()
        .map(|ramp| {
            ramp.stops
                .iter()
                .map(|stop| stop.strength)
                .fold(0., f64::max)
        })
        .unwrap_or(1.);
    let local = (sigma * max_strength) as f32;
    if !local.is_finite() || local <= 0. {
        return 0;
    }
    let (radius, _) = box_radius(local, boxes);
    boxes as i32 * (radius as i32 + 1)
}

// Sketch keeps the sharp centre of a small progressive backdrop kernel. Its
// weight fades over roughly 0.7–1.5 device pixels of local authored radius.
// The backdrop sigma already includes the radius calibration in Effect.
const SHARP_BACKDROP_SIGMA: f32 = 0.7 * std::f32::consts::SQRT_2 * 0.75;
const FULL_BACKDROP_SIGMA: f32 = 1.5 * std::f32::consts::SQRT_2 * 0.75;

/// Constant-radius plates from 0 through `sigma_max`. Spacing doubles from 2
/// because a one-code Gaussian residual does not need a plate at every pixel
/// of radius, and each constant-radius plate runs in O(1) per pixel via
/// prefix sums on the exact device grid so crops and tiles remain seam-free.
fn plate_sigmas(sigma_max: f32) -> Vec<f32> {
    if !(sigma_max > 0.) {
        return vec![0.];
    }
    let mut levels = vec![0.];
    if sigma_max < 2. {
        levels.push(sigma_max);
        return levels;
    }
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
    levels
}

struct PlateScratch {
    prefix: Vec<[f64; 4]>,
    original: Vec<[f32; 4]>,
}

fn blur_uniform_plate(
    source: &Surface,
    out: &mut Surface,
    scratch: &mut PlateScratch,
    sigma: f32,
    clamp_edges: bool,
    byte: bool,
) -> Result<(), String> {
    out.pixels.copy_from_slice(&source.pixels);
    if !(sigma > 0.) || out.rect.empty() {
        return Ok(());
    }
    let boxes = if sigma >= 4. { 4 } else { 3 };
    let (r, edge) = box_radius(sigma, boxes);
    let f = f64::from(edge);
    let divisor = (2 * r + 1) as f64 + 2. * f;
    let [w, h] = [out.rect.w as usize, out.rect.h as usize];
    let prefix = &mut scratch.prefix;
    let original = &mut scratch.original;
    for pass in 0..2 * boxes {
        let horizontal = pass % 2 == 0;
        let (lines, length) = if horizontal { (h, w) } else { (w, h) };
        for line in 0..lines {
            crate::render_cancellation::checkpoint()?;
            if horizontal {
                let row = &out.pixels[line * w..(line + 1) * w];
                for i in 0..w {
                    let pixel = row[i].0;
                    original[i] = pixel;
                    prefix[i + 1] = std::array::from_fn(|c| prefix[i][c] + f64::from(pixel[c]));
                }
            } else {
                for i in 0..h {
                    let pixel = out.pixels[i * w + line].0;
                    original[i] = pixel;
                    prefix[i + 1] = std::array::from_fn(|c| prefix[i][c] + f64::from(pixel[c]));
                }
            }
            let sample = |i: i64| -> [f32; 4] {
                if clamp_edges || (0..length as i64).contains(&i) {
                    original[i.clamp(0, length as i64 - 1) as usize]
                } else {
                    [0.; 4]
                }
            };
            let interior_start = (r + 1).min(length);
            let interior_end = length.saturating_sub(r + 1).max(interior_start);
            let edge_pixel = |i: usize| -> Pixel {
                let left = i as i64 - r as i64;
                let right = (i + r) as i64;
                let a = prefix[left.max(0) as usize];
                let b = prefix[(right + 1).min(length as i64) as usize];
                let l = sample(left - 1);
                let hi = sample(right + 1);
                let left_pad = if clamp_edges {
                    (-left).max(0) as f64
                } else {
                    0.
                };
                let right_pad = if clamp_edges {
                    (right + 1 - length as i64).max(0) as f64
                } else {
                    0.
                };
                Pixel(std::array::from_fn(|c| {
                    ((b[c] - a[c]
                        + (left_pad + f) * f64::from(l[c])
                        + (right_pad + f) * f64::from(hi[c]))
                        / divisor) as f32
                }))
            };
            for i in 0..interior_start {
                let offset = if horizontal { line * w + i } else { i * w + line };
                out.pixels[offset] = edge_pixel(i);
            }
            if horizontal {
                let row = &mut out.pixels[line * w..(line + 1) * w];
                for (i, dst) in row
                    .iter_mut()
                    .enumerate()
                    .take(interior_end)
                    .skip(interior_start)
                {
                    let a = prefix[i - r];
                    let b = prefix[i + r + 1];
                    let l = original[i - r - 1];
                    let hi = original[i + r + 1];
                    *dst = Pixel(std::array::from_fn(|c| {
                        ((b[c] - a[c] + f * f64::from(l[c]) + f * f64::from(hi[c])) / divisor)
                            as f32
                    }));
                }
            } else {
                for i in interior_start..interior_end {
                    let a = prefix[i - r];
                    let b = prefix[i + r + 1];
                    let l = original[i - r - 1];
                    let hi = original[i + r + 1];
                    out.pixels[i * w + line] = Pixel(std::array::from_fn(|c| {
                        ((b[c] - a[c] + f * f64::from(l[c]) + f * f64::from(hi[c])) / divisor)
                            as f32
                    }));
                }
            }
            for i in interior_end..length {
                let offset = if horizontal { line * w + i } else { i * w + line };
                out.pixels[offset] = edge_pixel(i);
            }
        }
        if byte {
            out.quantize_rgba8();
        }
    }
    Ok(())
}

fn lerp4(left: [f32; 4], right: [f32; 4], t: f32) -> [f32; 4] {
    std::array::from_fn(|channel| left[channel] * (1. - t) + right[channel] * t)
}

#[allow(clippy::too_many_arguments)]
fn apply_radial_plates(
    mut output: Surface,
    original: &Surface,
    origin: Point,
    sigma: f32,
    clamp_edges: bool,
    byte: bool,
    field: &Field,
    sharp_start: f32,
    sharp_end: f32,
) -> Result<Surface, String> {
    let strongest = field.stops.iter().map(|stop| stop[1]).fold(0f32, f32::max);
    let levels = plate_sigmas(sigma * strongest);
    let (w, h) = (output.rect.w as usize, output.rect.h as usize);
    let max_line = w.max(h);
    let _prefix = output.reserve_scratch::<[f64; 4]>(max_line + 1)?;
    let _line = output.reserve_scratch::<[f32; 4]>(max_line)?;
    let mut scratch = PlateScratch {
        prefix: vec![[0.; 4]; max_line + 1],
        original: vec![[0.; 4]; max_line],
    };
    let mut prev = original.try_clone()?;
    let mut current = original.new_like(original.rect)?;
    let mut prev_sigma = 0f32;
    for &level in levels.iter().skip(1) {
        blur_uniform_plate(
            original,
            &mut current,
            &mut scratch,
            level,
            clamp_edges,
            byte,
        )?;
        for y in 0..h {
            for x in 0..w {
                let wx = output.rect.x as f32 + x as f32 + 0.5 + origin.x as f32;
                let wy = output.rect.y as f32 + y as f32 + 0.5 + origin.y as f32;
                let local = sigma * field.strength(wx, wy);
                if local > prev_sigma && local <= level + 1e-4 {
                    let t = if level <= prev_sigma {
                        1.
                    } else {
                        ((local - prev_sigma) / (level - prev_sigma)).clamp(0., 1.)
                    };
                    let index = y * w + x;
                    output.pixels[index] =
                        Pixel(lerp4(prev.pixels[index].0, current.pixels[index].0, t));
                }
            }
        }
        std::mem::swap(&mut prev, &mut current);
        prev_sigma = level;
    }
    if sharp_end > sharp_start {
        for y in 0..h {
            for x in 0..w {
                let wx = output.rect.x as f32 + x as f32 + 0.5 + origin.x as f32;
                let wy = output.rect.y as f32 + y as f32 + 0.5 + origin.y as f32;
                let local = sigma * field.strength(wx, wy);
                if local < sharp_end {
                    let weight = ((local - sharp_start) / (sharp_end - sharp_start)).max(0.);
                    let index = y * w + x;
                    output.pixels[index] = Pixel(lerp4(
                        original.pixels[index].0,
                        output.pixels[index].0,
                        weight,
                    ));
                }
            }
        }
    }
    if byte {
        output.quantize_rgba8();
    }
    Ok(output)
}

pub(crate) fn apply(
    source: Surface,
    params: &GradientBlurParameters,
    matrix: Transform,
    origin: Point,
    sigma: f64,
    clamp_edges: bool,
    byte: bool,
    sharp_layer: bool,
) -> Result<Surface, String> {
    apply_with_boxes(
        source,
        params,
        matrix,
        origin,
        sigma,
        clamp_edges,
        byte,
        sharp_layer,
        None,
        None,
        false,
    )
}

#[allow(clippy::too_many_arguments)]
fn apply_with_boxes(
    mut source: Surface,
    params: &GradientBlurParameters,
    matrix: Transform,
    origin: Point,
    sigma: f64,
    clamp_edges: bool,
    byte: bool,
    sharp_layer: bool,
    boxes_override: Option<usize>,
    uniform_sigma: Option<f32>,
    suppress_sharp: bool,
) -> Result<Surface, String> {
    if !sigma.is_finite() || !(0. ..=512.).contains(&sigma) {
        return Err("Sketch progressive blur sigma must be in [0,512]".into());
    }
    if source.rect.empty() || sigma == 0. {
        return Ok(source);
    }
    let guard = Rect::new(
        source.rect.x + origin.x.floor() as i32,
        source.rect.y + origin.y.floor() as i32,
        source.rect.w + 1,
        source.rect.h + 1,
    );
    let field = Field::new(params, matrix, guard)?;
    let sigma = sigma as f32;
    // Radial and multi-stop ramps change the radius inside one kernel.
    // Three fractional boxes leave a flat-top residual wherever the local
    // radius is at least four device pixels. A fourth box removes that
    // residual. A sharp stop on the same ramp used to pin every sample to
    // three boxes, including the strong end. The extra pair is now scheduled
    // from the strongest stop and is an identity tap where the local radius
    // is still below four. Two-end linear ramps keep three boxes.
    let variable = variable_ramp(field.radial, field.stops.len());
    let forced = boxes_override.is_some();
    let strongest = field.stops.iter().map(|stop| stop[1]).fold(0f32, f32::max);
    let boxes = boxes_override
        .unwrap_or_else(|| {
            let level = uniform_sigma.unwrap_or(sigma * strongest);
            if variable && level >= 4. { 4 } else { 3 }
        })
        .max(1);
    // Rotated and sheared captures require a separate sharp sampling phase.
    let axis_aligned_backdrop = clamp_edges && matrix.0[1] == 0. && matrix.0[2] == 0.;
    let (sharp_start, sharp_end) = if suppress_sharp {
        (0., 0.)
    } else if axis_aligned_backdrop {
        (SHARP_BACKDROP_SIGMA, FULL_BACKDROP_SIGMA)
    } else if sharp_layer && !clamp_edges && !field.radial {
        // The layer blur sigma is already in authored device-pixel units.
        (0.7, 1.5)
    } else {
        (0., 0.)
    };
    // Steep radial fields gather each pixel from the sharp source at that
    // pixel's radius. A separable stack mixes neighboring radii and leaves
    // an interior residual against the per-pixel Gaussian. Gentle radials
    // already match that Gaussian, so they keep the stack. Eligibility uses
    // only the ramp's intrinsic world slope so crops and tiles match full renders.
    if uniform_sigma.is_none()
        && !forced
        && field.radial
        && sigma * strongest >= 4.
        && field.intrinsic_sigma_slope(sigma) > 0.35
    {
        let original = source.try_clone()?;
        return apply_radial_plates(
            source,
            &original,
            origin,
            sigma,
            clamp_edges,
            byte,
            &field,
            sharp_start,
            sharp_end,
        );
    }
    let sharp = field
        .stops
        .iter()
        .any(|stop| sigma * stop[1] < sharp_end)
        .then(|| source.try_clone())
        .transpose()?;
    let [w, h] = [source.rect.w as usize, source.rect.h as usize];
    let max_line = w.max(h);
    let _prefix = source.reserve_scratch::<[f64; 4]>(max_line + 1)?;
    let _line = source.reserve_scratch::<[f32; 4]>(max_line)?;
    let mut prefix = vec![[0.; 4]; max_line + 1];
    let mut original = vec![[0.; 4]; max_line];
    for pass in 0..2 * boxes {
        let horizontal = pass % 2 == 0;
        let sharp = if pass + 1 == 2 * boxes {
            sharp.as_ref()
        } else {
            None
        };
        let (lines, length) = if horizontal { (h, w) } else { (w, h) };
        for line in 0..lines {
            crate::render_cancellation::checkpoint()?;
            let index = |i: usize| {
                if horizontal {
                    line * w + i
                } else {
                    i * w + line
                }
            };
            // An axis pass only reads this line. Keep its fractional taps
            // before overwriting it so the sharp capture can occupy the
            // second surface without adding a third full-size allocation.
            for i in 0..length {
                let pixel = source.pixels[index(i)].0;
                original[i] = pixel;
                prefix[i + 1] = std::array::from_fn(|c| prefix[i][c] + f64::from(pixel[c]));
            }
            let sample = |i: i64| -> [f32; 4] {
                if clamp_edges || (0..length as i64).contains(&i) {
                    original[i.clamp(0, length as i64 - 1) as usize]
                } else {
                    [0.; 4]
                }
            };
            let box_index = pass / 2;
            for i in 0..length {
                let (x, y) = if horizontal { (i, line) } else { (line, i) };
                let x = (source.rect.x as f32 + x as f32 + 0.5) + origin.x as f32;
                let y = (source.rect.y as f32 + y as f32 + 0.5) + origin.y as f32;
                let local_sigma = uniform_sigma.unwrap_or_else(|| sigma * field.strength(x, y));
                let pixel_boxes = if forced {
                    boxes
                } else {
                    local_box_count(variable, local_sigma)
                };
                // The fourth pair is scheduled for the strong end. Samples
                // whose own radius is still on the three-box calibration
                // copy through, so a sharp stop does not pick up that pair.
                let mut filtered = if box_index >= pixel_boxes {
                    original[i]
                } else {
                    let (r, edge) = box_radius(local_sigma, pixel_boxes);
                    let left = i as i64 - r as i64;
                    let right = (i + r) as i64;
                    let a = prefix[left.max(0) as usize];
                    let b = prefix[(right + 1).min(length as i64) as usize];
                    let l = sample(left - 1);
                    let h = sample(right + 1);
                    let left_pad = if clamp_edges {
                        (-left).max(0) as f64
                    } else {
                        0.
                    };
                    let right_pad = if clamp_edges {
                        (right + 1 - length as i64).max(0) as f64
                    } else {
                        0.
                    };
                    let f = f64::from(edge);
                    let divisor = (2 * r + 1) as f64 + 2. * f;
                    std::array::from_fn(|c| {
                        ((b[c] - a[c]
                            + (left_pad + f) * f64::from(l[c])
                            + (right_pad + f) * f64::from(h[c]))
                            / divisor) as f32
                    })
                };
                let offset = index(i);
                if let Some(sharp) = sharp.filter(|_| local_sigma < sharp_end) {
                    let weight = ((local_sigma - sharp_start) / (sharp_end - sharp_start)).max(0.);
                    filtered = std::array::from_fn(|c| {
                        sharp.pixels[offset].0[c] * (1. - weight) + filtered[c] * weight
                    });
                }
                source.pixels[offset] = Pixel(filtered);
            }
        }
        if byte {
            source.quantize_rgba8();
        }
    }
    Ok(source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn stripes(width: usize, height: usize) -> Surface {
        let mut surface = Surface::new(Rect::new(0, 0, width as u32, height as u32)).unwrap();
        for y in 0..height {
            for x in 0..width {
                surface.pixels[y * width + x] = Pixel(if x / 6 % 2 == 0 {
                    [0.1, 0.25, 0.8, 1.]
                } else {
                    [0.9, 0.85, 0.1, 1.]
                });
            }
        }
        surface
    }

    /// Separable variable Gaussian evaluated directly. It is an independent
    /// 2D kernel at every pixel, not the three/four box stack under test.
    fn gaussian_oracle(
        source: &Surface,
        params: &GradientBlurParameters,
        sigma: f64,
    ) -> Vec<[f32; 4]> {
        let [w, h] = [source.rect.w as usize, source.rect.h as usize];
        let field = Field::new(params, Transform::default(), source.rect).unwrap();
        let mut out = vec![[0.; 4]; w * h];
        for y in 0..h {
            for x in 0..w {
                let local = sigma as f32 * field.strength(x as f32 + 0.5, y as f32 + 0.5);
                let reach = (3. * local).ceil() as i32;
                let mut sum = [0f64; 4];
                let mut mass = 0f64;
                for dy in -reach..=reach {
                    for dx in -reach..=reach {
                        let weight = (-0.5 * (f64::from(dx * dx + dy * dy))
                            / f64::from(local).powi(2))
                        .exp();
                        if weight < 1e-12 {
                            continue;
                        }
                        let sx = (x as i32 + dx).clamp(0, w as i32 - 1) as usize;
                        let sy = (y as i32 + dy).clamp(0, h as i32 - 1) as usize;
                        let pixel = source.pixels[sy * w + sx].0;
                        for c in 0..4 {
                            sum[c] += f64::from(pixel[c]) * weight;
                        }
                        mass += weight;
                    }
                }
                out[y * w + x] = sum.map(|value| (value / mass) as f32);
            }
        }
        out
    }

    fn error(actual: &Surface, expected: &[[f32; 4]], radius: i32) -> (f64, i32, f64) {
        let w = actual.rect.w as usize;
        let [x0, y0] = [radius as usize, radius as usize];
        let [x1, y1] = [
            w - radius as usize,
            actual.rect.h as usize - radius as usize,
        ];
        let (mut sum, mut max, mut count) = (0f64, 0i32, 0usize);
        for y in y0..y1 {
            for x in x0..x1 {
                let i = y * w + x;
                for c in 0..4 {
                    let delta =
                        ((actual.pixels[i].0[c] - expected[i][c]).abs() * 255.).round() as i32;
                    sum += f64::from(delta);
                    max = max.max(delta);
                    count += 1;
                }
            }
        }
        (sum / count as f64, max, sum / count as f64)
    }

    #[test]
    fn radial_and_multi_stop_kernels_gain_from_a_fourth_box() {
        let source = stripes(192, 144);
        let params: GradientBlurParameters = serde_json::from_value(json!({
            "start":[96.,72.],"end":[192.,72.],"startCount":1,"endCount":1,"smooth":true,
            "sketch":{"shape":"radial","ellipse":1.5,"stops":[
                {"offset":0.,"strength":0.6},{"offset":0.4,"strength":1.},{"offset":1.,"strength":0.7}
            ]}
        })).unwrap();
        let sigma = 12.;
        let expected = gaussian_oracle(&source, &params, sigma);
        let mut results = Vec::new();
        for boxes in [3, 4] {
            let filtered = apply_with_boxes(
                source.try_clone().unwrap(),
                &params,
                Transform::default(),
                Point::default(),
                sigma,
                true,
                false,
                false,
                Some(boxes),
                None,
                false,
            )
            .unwrap();
            let (mean, max, _) = error(&filtered, &expected, (3. * sigma).ceil() as i32 + 1);
            println!("KERNEL\tradial\tboxes={boxes}\tmean={mean:.3}\tmax={max}");
            results.push((boxes, mean, max));
        }
        let three = results.iter().find(|r| r.0 == 3).unwrap();
        let four = results.iter().find(|r| r.0 == 4).unwrap();
        assert!(
            four.1 < three.1,
            "four-box mean {four:?} must beat three-box {three:?}"
        );
        assert!(
            four.2 <= three.2,
            "four-box max {four:?} must not exceed three-box {three:?}"
        );
        // The shipped selection takes the fourth box at this radius.
        let production = apply(
            source,
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
        )
        .unwrap();
        let override_four = apply_with_boxes(
            stripes(192, 144),
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
            Some(4),
            None,
            false,
        )
        .unwrap();
        assert_eq!(
            production.pixels, override_four.pixels,
            "production must select four boxes"
        );
    }

    fn pixel_gap(
        actual: &Surface,
        expected: &[[f32; 4]],
        field: &Field,
        sigma: f32,
        inset: usize,
    ) -> (f64, i32, usize) {
        let w = actual.rect.w as usize;
        let h = actual.rect.h as usize;
        let mut sum = 0f64;
        let mut max = 0i32;
        let mut over16 = 0usize;
        let mut count = 0usize;
        for y in inset..h.saturating_sub(inset) {
            for x in inset..w.saturating_sub(inset) {
                // The backdrop sharp fade is a separate Sketch calibration.
                // Score the radius gather above that fade.
                let local = sigma * field.strength(x as f32 + 0.5, y as f32 + 0.5);
                if local < 2. {
                    continue;
                }
                let i = y * w + x;
                let mut pixel = 0i32;
                for c in 0..4 {
                    let delta =
                        ((actual.pixels[i].0[c] - expected[i][c]).abs() * 255.).round() as i32;
                    pixel = pixel.max(delta);
                }
                sum += f64::from(pixel);
                max = max.max(pixel);
                over16 += usize::from(pixel > 16);
                count += 1;
            }
        }
        assert!(
            count > 0,
            "the steep interior has no samples above the sharp fade"
        );
        (sum / count as f64, max, over16)
    }

    #[test]
    fn steep_radial_plates_shrink_the_gaussian_residual() {
        let source = stripes(120, 90);
        let mut params = ramp(
            "radial",
            0.5,
            &[[0., 0.], [0.35, 1.], [0.7, 0.15], [1., 0.8]],
        );
        params.start = [60., 45.];
        params.end = [108., 45.];
        let sigma = 8.;
        let expected = gaussian_oracle(&source, &params, sigma);
        let field = Field::new(&params, Transform::default(), source.rect).unwrap();
        let inset = (3. * sigma).ceil() as usize + 1;
        let separable = apply_with_boxes(
            source.try_clone().unwrap(),
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
            Some(4),
            None,
            false,
        )
        .unwrap();
        let started = std::time::Instant::now();
        let production = apply(
            source.try_clone().unwrap(),
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
        )
        .unwrap();
        let plate_time = started.elapsed();
        let separable_started = std::time::Instant::now();
        let _again = apply_with_boxes(
            source,
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
            Some(4),
            None,
            false,
        )
        .unwrap();
        let separable_time = separable_started.elapsed();
        let plates = pixel_gap(&production, &expected, &field, sigma as f32, inset);
        let stack = pixel_gap(&separable, &expected, &field, sigma as f32, inset);
        println!(
            "STEEP\tplates mean={:.3} max={} over16={} time={plate_time:?}\tstack mean={:.3} max={} over16={} time={separable_time:?}",
            plates.0, plates.1, plates.2, stack.0, stack.1, stack.2
        );
        assert!(
            plates.2 < stack.2,
            "plates {plates:?} must cut stack over16 {stack:?}"
        );
        assert!(
            plates.1 <= stack.1,
            "plates max {plates:?} must not exceed stack {stack:?}"
        );
        assert!(
            plates.0 < stack.0,
            "plates mean {plates:?} must beat stack {stack:?}"
        );
        assert!(
            plate_time.as_secs_f64() < separable_time.as_secs_f64() * 4.
                || plate_time.as_millis() < 2_000,
            "plate gather {plate_time:?} regressed past 4× the stack {separable_time:?}"
        );
        let wide = stripes(256, 192);
        let mut wide_params = params.clone();
        wide_params.start = [128., 96.];
        wide_params.end = [230., 96.];
        let wide_plate = std::time::Instant::now();
        let _wide_plate = apply(
            wide.try_clone().unwrap(),
            &wide_params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
        )
        .unwrap();
        let wide_plate = wide_plate.elapsed();
        let wide_stack = std::time::Instant::now();
        let _wide_stack = apply_with_boxes(
            wide,
            &wide_params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
            Some(4),
            None,
            false,
        )
        .unwrap();
        let wide_stack = wide_stack.elapsed();
        println!(
            "STEEP256\tplates={wide_plate:?}\tstack={wide_stack:?}\tratio={:.2}",
            wide_plate.as_secs_f64() / wide_stack.as_secs_f64()
        );
        assert!(
            wide_plate.as_secs_f64() < wide_stack.as_secs_f64() * 4.,
            "256×192 plate gather {wide_plate:?} regressed past 4× the stack {wide_stack:?}"
        );
    }

    fn ramp(shape: &str, ellipse: f64, stops: &[[f64; 2]]) -> GradientBlurParameters {
        let stops = stops
            .iter()
            .map(|stop| json!({"offset": stop[0], "strength": stop[1]}))
            .collect::<Vec<_>>();
        serde_json::from_value(json!({
            "start":[0., 24.], "end":[192., 24.], "startCount":1, "endCount":1, "smooth":true,
            "sketch":{"shape": shape, "ellipse": ellipse, "stops": stops}
        }))
        .unwrap()
    }

    #[test]
    fn a_sharp_stop_does_not_keep_the_strong_end_on_three_boxes() {
        let params = ramp("linear", 0., &[[0., 1.], [0.7, 1.], [1., 0.]]);
        let sigma = 12.;
        assert_eq!(
            scheduled_boxes(&params, sigma),
            4,
            "the strong stop schedules the fourth box"
        );
        let source = stripes(192, 48);
        let production = apply(
            source.try_clone().unwrap(),
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
        )
        .unwrap();
        let four = apply_with_boxes(
            source.try_clone().unwrap(),
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
            Some(4),
            None,
            false,
        )
        .unwrap();
        let three = apply_with_boxes(
            source,
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
            Some(3),
            None,
            false,
        )
        .unwrap();
        // Strength stays 1 until x=134. Stay a full stack left of that edge
        // so the plateau and its taps never see the sharp stop.
        let reach = read_reach(&params, sigma).max(0) as usize;
        let plateau_end = (0.7 * 192.) as usize;
        assert!(
            plateau_end > reach + 16,
            "reach {reach} swallows the plateau"
        );
        let mut matched_four = true;
        let mut differed_from_three = false;
        for y in 0..48 {
            for x in 8..(plateau_end - reach) {
                let i = y * 192 + x;
                if production.pixels[i] != four.pixels[i] {
                    matched_four = false;
                }
                if production.pixels[i] != three.pixels[i] {
                    differed_from_three = true;
                }
            }
        }
        assert!(matched_four, "the strong plateau must use the fourth box");
        assert!(
            differed_from_three,
            "three boxes still leave a kernel residual on that plateau"
        );
        let linear = ramp("linear", 0., &[[0., 0.], [1., 1.]]);
        assert_eq!(
            scheduled_boxes(&linear, sigma),
            3,
            "two-end linear ramps stay on three boxes"
        );
    }

    #[test]
    fn ellipse_zero_is_a_circle_and_a_ratio_scales_the_perpendicular_radius() {
        let circle = |ellipse: f64| {
            let params = ramp("radial", ellipse, &[[0., 0.], [1., 1.]]);
            // Center the disk on (96, 24) with a 48px primary radius.
            let mut params = params;
            params.start = [96., 24.];
            params.end = [144., 24.];
            Field::new(&params, Transform::default(), Rect::new(0, 0, 192, 48)).unwrap()
        };
        let round = circle(0.);
        let explicit = circle(1.);
        for point in [[96.5, 24.5], [144.5, 24.5], [96.5, 48.5], [120.5, 36.5]] {
            let a = round.strength(point[0], point[1]);
            let b = explicit.strength(point[0], point[1]);
            assert!(
                (a - b).abs() < 1e-5,
                "ellipse 0 must match a circle at {point:?}: {a} {b}"
            );
        }
        // Primary radius 48. Ratio 0.5 puts position 1 at 24px on the cross axis.
        let flat = circle(0.5);
        assert!(
            flat.strength(96., 24.) < 1e-5,
            "the center stays at the first stop"
        );
        assert!(
            (flat.strength(144., 24.) - 1.).abs() < 1e-4,
            "the primary end is position 1"
        );
        assert!(
            (flat.strength(96., 48.) - 1.).abs() < 1e-4,
            "half the primary radius is the flat edge"
        );
        assert!(
            (flat.strength(96., 36.) - 0.5).abs() < 1e-4,
            "the halfway cross sample is position 0.5"
        );
    }

    #[test]
    fn the_radius_field_is_sampled_at_pixel_centers() {
        let params = ramp("linear", 0., &[[0., 0.], [1., 1.]]);
        let field = Field::new(&params, Transform::default(), Rect::new(0, 0, 192, 48)).unwrap();
        // from x=0 to x=192. A corner sample is 0; the first pixel center is 0.5/192.
        assert!(field.strength(0., 24.5) < 1e-6);
        assert!((field.strength(0.5, 24.5) - 0.5 / 192.).abs() < 1e-5);
    }

    #[test]
    fn four_box_capture_reaches_past_the_three_sigma_pad() {
        let effect: crate::scene::Effect = serde_json::from_value(json!({
            "kind":"background-blur","color":"#000000","radius":16,"sketchBackdrop":true,
            "gradientBlur":{
                "start":[96.,72.],"end":[192.,72.],"startCount":1,"endCount":1,"smooth":true,
                "sketch":{"shape":"radial","ellipse":0.65,"stops":[
                    {"offset":0,"strength":0},{"offset":0.4,"strength":1},{"offset":1,"strength":0.2}
                ]}
            }
        })).unwrap();
        let sigma = effect.sketch_backdrop_sigma(1.);
        let reach = read_reach(effect.sketch_ramp().unwrap(), sigma);
        let old = 3. * sigma + 3.;
        assert!(
            f64::from(reach) + 3. > old,
            "reach {reach} sigma {sigma} still fits the old pad {old}"
        );
        assert!(effect.backdrop_outset(1.) >= f64::from(reach) + 3.);
        assert!(effect.backdrop_outset(1.) > old);
        let linear = ramp("linear", 0., &[[0., 0.], [1., 1.]]);
        let mut uniform = effect.clone();
        uniform.gradient_blur = Some(linear);
        let uniform_sigma = uniform.sketch_backdrop_sigma(1.);
        assert_eq!(uniform.backdrop_outset(1.), 3. * uniform_sigma + 3.);
        assert_eq!(
            scheduled_boxes(uniform.gradient_blur.as_ref().unwrap(), uniform_sigma),
            3
        );
    }

    #[test]
    fn steep_radial_plates_are_invariant_across_arbitrary_crops() {
        let [w, h] = [192usize, 160usize];
        let mut full_source = Surface::new(Rect::new(0, 0, w as u32, h as u32)).unwrap();
        for y in 0..h {
            for x in 0..w {
                full_source.pixels[y * w + x] = Pixel([
                    ((x * 17 + y * 5) % 251) as f32 / 250.,
                    ((x * 3 + y * 29) % 241) as f32 / 240.,
                    (((x ^ y) * 11) % 239) as f32 / 238.,
                    if (x + y * 2) % 7 == 0 { 0.45 } else { 1. },
                ]);
            }
        }
        let mut params = ramp(
            "radial",
            0.55,
            &[[0., 0.], [0.32, 1.], [0.68, 0.12], [1., 0.85]],
        );
        params.start = [91., 77.];
        params.end = [143., 77.];
        let sigma = 8.5;
        let reach = read_reach(&params, sigma) + 3;
        let (sin, cos) = 19_f64.to_radians().sin_cos();
        let matrix = Transform([cos, sin, -sin, cos, 12., -6.]);
        let full = apply(
            full_source.try_clone().unwrap(),
            &params,
            matrix,
            Point::default(),
            sigma,
            false,
            true,
            true,
        )
        .unwrap();
        for crop in [
            Rect::new(43, 41, 41, 31),
            Rect::new(67, 53, 19, 23),
            Rect::new(83, 47, 53, 47),
        ] {
            let capture_rect = crop.expand(reach).intersect(full_source.rect);
            assert_eq!(
                capture_rect,
                crop.expand(reach),
                "test crop {crop:?} must have full halo {reach} inside {w}x{h}"
            );
            let mut sub_source = Surface::new(capture_rect).unwrap();
            for y in capture_rect.y..capture_rect.bottom() {
                for x in capture_rect.x..capture_rect.right() {
                    let idx = sub_source.rect.index(x, y).unwrap();
                    sub_source.pixels[idx] = full_source.at(x, y);
                }
            }
            let filtered = apply(
                sub_source,
                &params,
                matrix,
                Point::default(),
                sigma,
                false,
                true,
                true,
            )
            .unwrap();
            assert_eq!(
                filtered.rgba8(crop),
                full.rgba8(crop),
                "crop {crop:?} diverged from full progressive radial render"
            );
        }
        let shift = [143i32, -89i32];
        let mut shifted_source = Surface::new(Rect::new(
            full_source.rect.x - shift[0],
            full_source.rect.y - shift[1],
            full_source.rect.w,
            full_source.rect.h,
        ))
        .unwrap();
        shifted_source.pixels.copy_from_slice(&full_source.pixels);
        let shifted = apply(
            shifted_source,
            &params,
            matrix,
            Point::new(f64::from(shift[0]), f64::from(shift[1])),
            sigma,
            false,
            true,
            true,
        )
        .unwrap();
        assert_eq!(shifted.pixels, full.pixels);
    }
}
