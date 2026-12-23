//! Portable spatial filters with explicit sigma/angle semantics. Existing
//! `blur` retains its historical tent/radius contract. Motion uses a normalized
//! Gaussian along the transformed local direction, with full-float weights and
//! the shared single-round bilinear sampler (including transparent neighbours).
use crate::{
    blend::{Pixel, Surface},
    math::{Point, Rect, Transform},
    scene::{Document, Effect, Node},
};

pub const MAX_SIGMA: f64 = 512.;
pub const MAX_LARGE_SIGMA: f64 = 1e6;
#[derive(Clone, Copy, Debug)]
struct Tap {
    x: i32,
    y: i32,
    fx: f32,
    fy: f32,
    weight: f32,
}
pub struct MotionKernel {
    taps: Vec<Tap>,
    total: f32,
}

fn direction_bounded(
    radius: f64,
    angle: f64,
    matrix: Transform,
    max_sigma: f64,
) -> Result<([f64; 2], f64), String> {
    if !radius.is_finite()
        || radius < 0.
        || !angle.is_finite()
        || angle.abs() > 1e7
        || matrix.0.iter().any(|v| !v.is_finite())
    {
        return Err("Invalid motion blur parameters".into());
    }
    let (sin, cos) = match angle.rem_euclid(360.) {
        0. => (0., 1.),
        90. => (1., 0.),
        180. => (0., -1.),
        270. => (-1., 0.),
        _ => angle.to_radians().sin_cos(),
    };
    let x = matrix.0[0] * cos + matrix.0[2] * sin;
    let y = matrix.0[1] * cos + matrix.0[3] * sin;
    let sigma = radius * x.hypot(y);
    if !sigma.is_finite() || sigma > max_sigma {
        return Err(if max_sigma == MAX_SIGMA {
            "Motion blur sigma exceeds 512 device pixels".into()
        } else {
            "Motion blur sigma exceeds supported device pixel limit".into()
        });
    }
    Ok(([x, y], sigma))
}

fn direction(radius: f64, angle: f64, matrix: Transform) -> Result<([f64; 2], f64), String> {
    direction_bounded(radius, angle, matrix, MAX_SIGMA)
}

pub fn motion_sigma(radius: f64, angle: f64, matrix: Transform) -> Result<f64, String> {
    direction_bounded(radius, angle, matrix, MAX_LARGE_SIGMA).map(|(_, sigma)| sigma)
}

fn axis(value: f64) -> (i32, f32) {
    let mut integer = value.floor() as i32;
    let mut fraction = (value - f64::from(integer)) as f32;
    if fraction == 1. {
        integer += 1;
        fraction = 0.;
    }
    (integer, fraction)
}

fn sample(input: &Surface, x: i32, y: i32, tap: Tap) -> Pixel {
    let (x, y) = (x + tap.x, y + tap.y);
    let pixels = [
        input.at(x, y),
        input.at(x + 1, y),
        input.at(x, y + 1),
        input.at(x + 1, y + 1),
    ];
    Pixel(std::array::from_fn(|channel| {
        crate::sampling::bilinear(pixels.map(|p| p.0[channel]), tap.fx, tap.fy)
    }))
}

impl MotionKernel {
    pub fn new(radius: f64, angle: f64, matrix: Transform) -> Result<Self, String> {
        let ([x, y], sigma) = direction(radius, angle, matrix)?;
        if sigma == 0. {
            return Ok(Self {
                taps: vec![Tap {
                    x: 0,
                    y: 0,
                    fx: 0.,
                    fy: 0.,
                    weight: 1.,
                }],
                total: 1.,
            });
        }
        let length = x.hypot(y);
        let reach = (3. * sigma).ceil() as i32;
        let mut taps = Vec::with_capacity((2 * reach + 1) as usize);
        let mut total = 0_f32;
        for i in -reach..=reach {
            let weight = (-0.5 * (f64::from(i) / sigma).powi(2)).exp() as f32;
            if weight == 0. {
                continue;
            }
            let (dx, fx) = axis(f64::from(i) * x / length);
            let (dy, fy) = axis(f64::from(i) * y / length);
            total += weight;
            taps.push(Tap {
                x: dx,
                y: dy,
                fx,
                fy,
                weight,
            });
        }
        Ok(Self { taps, total })
    }
    /// A bounded 256-wide metadata texture: header then two texels per tap.
    pub fn encoded(&self) -> Vec<f32> {
        let len = (4 + self.taps.len() * 8).div_ceil(1024) * 1024;
        let mut out = vec![0.; len];
        out[0] = self.taps.len() as f32;
        out[1] = self.total;
        for (i, t) in self.taps.iter().enumerate() {
            let offset = 4 + i * 8;
            out[offset..offset + 5]
                .copy_from_slice(&[t.x as f32, t.y as f32, t.fx, t.fy, t.weight]);
        }
        out
    }
    pub fn apply(&self, input: &Surface) -> Result<Surface, String> {
        if self.taps.len() == 1 && self.taps[0].x == 0 && self.taps[0].y == 0 {
            return input.try_clone();
        }
        let _scratch = input.reserve_scratch::<Tap>(self.taps.len())?;
        let rect = input.rect;
        let mut out = input.new_like(rect)?;
        crate::scanline_parallel::map_rows(&mut out.pixels, rect.w as usize, |local, row| {
            crate::render_cancellation::checkpoint()?;
            let y = rect.y + local as i32;
            for (offset, dst) in row.iter_mut().enumerate() {
                let x = rect.x + offset as i32;
                let mut sum = [0_f32; 4];
                for tap in &self.taps {
                    let value = sample(input, x, y, *tap);
                    for (out, channel) in sum.iter_mut().zip(value.0) {
                        *out += channel * tap.weight;
                    }
                }
                *dst = Pixel(sum.map(|v| v / self.total));
            }
            Ok::<(), String>(())
        })?;
        Ok(out)
    }
}

fn sketch_effect<'a>(doc: &Document, node: &'a Node, matrix: Transform) -> Option<&'a Effect> {
    if matrix.0[1] != 0.
        || matrix.0[2] != 0.
        || doc.color_management.is_some()
        || node.kind != "rectangle"
        || node.mask
        || !node.render_children().is_empty()
        || node.strokes.iter().any(|stroke| stroke.visible)
    {
        return None;
    }
    let mut visible = node.effects.iter().filter(|effect| effect.visible);
    let effect = visible
        .next()
        .filter(|effect| effect.kind == "motion-blur")?;
    (visible.next().is_none()
        && crate::interop::sketch_binding(doc, node, "sketchSourceBlur").is_some())
    .then_some(effect)
}

pub(crate) fn sketch_output(doc: &Document, node: &Node, matrix: Transform) -> Option<Rect> {
    let effect = sketch_effect(doc, node, matrix)?;
    let ([x, y], _) =
        direction_bounded(effect.radius, effect.motion_angle, matrix, MAX_LARGE_SIGMA).ok()?;
    let low = matrix.point(Point::new(0., 0.));
    let high = matrix.point(Point::new(node.width, node.height));
    let dx = (3. * effect.radius * x.abs()).ceil();
    let dy = (3. * effect.radius * y.abs()).ceil();
    Some(Rect::from_points(
        [
            Point::new(low.x.min(high.x) - dx, low.y.min(high.y) - dy),
            Point::new(low.x.max(high.x) + dx, low.y.max(high.y) + dy),
        ]
        .into_iter(),
    ))
}

pub(crate) fn read_outset(doc: &Document, node: &Node, matrix: Transform, scale: f64) -> f64 {
    let mut outset = node.effect_outset(scale)
        + crate::sketch_shadow_optics::rotated_spread_extra_outset(node, matrix, scale);
    if let Some((fx, rotated)) = node.backdrop_effect().and_then(|fx| {
        crate::sketch_progressive_blur::RotatedBackdrop::for_node(doc, node, fx, matrix)
            .map(|rotated| (fx, rotated))
    }) {
        outset = outset.max(rotated.world_outset(fx));
    }
    let Some(effect) = sketch_effect(doc, node, matrix).filter(|effect| effect.radius >= 0.5)
    else {
        return outset;
    };
    let Ok((_, sigma)) =
        direction_bounded(effect.radius, effect.motion_angle, matrix, MAX_LARGE_SIGMA)
    else {
        return outset;
    };
    let (last, _) = terminal_stride(sigma * sigma);
    outset.max(4. * last)
}

pub(crate) fn world_read_outset(doc: &Document, node: &Node, matrix: Transform, scale: f64) -> f64 {
    let mut outset = node.effect_outset(scale)
        + crate::sketch_shadow_optics::rotated_spread_extra_outset(node, matrix, scale);
    if let Some((fx, rotated)) = node.backdrop_effect().and_then(|fx| {
        crate::sketch_progressive_blur::RotatedBackdrop::for_node(doc, node, fx, matrix)
            .map(|rotated| (fx, rotated))
    }) {
        outset = outset.max(rotated.world_outset(fx));
    }
    // This index is reused across cameras. A linear bound encloses all
    // terminal-stride changes as the device scale crosses a power of two.
    sketch_effect(doc, node, matrix)
        .filter(|effect| effect.radius >= 0.5)
        .map_or(outset, |effect| outset.max(7. * effect.radius * scale + 2.))
}

/// One node's conservative device-pixel support for an in-place pan repair.
pub(crate) fn pan_edge_halo(doc: &Document, zoom: f64, include_backdrop: bool) -> Option<i32> {
    if doc.color_management.is_some() || !zoom.is_finite() || zoom <= 0. {
        return None;
    }
    let parents = crate::render_index::Parents::new(doc);
    let mut worlds: std::collections::HashMap<&str, Transform> =
        std::collections::HashMap::with_capacity(doc.nodes.len());
    for id in doc.nodes.keys() {
        if worlds.contains_key(id.as_str()) {
            continue;
        }
        let mut chain = Vec::new();
        let mut cursor = Some(id.as_str());
        while let Some(at) = cursor {
            if worlds.contains_key(at) {
                break;
            }
            chain.push(at);
            if chain.len() > doc.nodes.len() {
                return None;
            }
            cursor = parents.parent_of(at);
        }
        let mut base = cursor
            .and_then(|at| worlds.get(at).copied())
            .unwrap_or_default();
        for at in chain.into_iter().rev() {
            let Some(node) = doc.nodes.get(at) else {
                return None;
            };
            base = base.concat(node.transform);
            worlds.insert(at, base);
        }
    }
    let mut halo = 1.0f64;
    for (id, node) in &doc.nodes {
        if !node.visible {
            continue;
        }
        let world = *worlds.get(id.as_str())?;
        let device = Transform([zoom, 0., 0., zoom, 0., 0.]).concat(world);
        let scale = device.max_scale();
        if !scale.is_finite() || scale < 0. {
            return None;
        }
        let mut outset = node.effect_outset(scale)
            + crate::sketch_shadow_optics::rotated_spread_extra_outset(node, device, scale);
        if let Some((fx, rotated)) = node.backdrop_effect().and_then(|fx| {
            crate::sketch_progressive_blur::RotatedBackdrop::for_node(doc, node, fx, device)
                .map(|rotated| (fx, rotated))
        }) && (include_backdrop || !fx.sketch_backdrop)
        {
            outset = outset.max(rotated.world_outset(fx));
        }
        if !include_backdrop {
            for effect in &node.effects {
                if effect.visible && effect.sketch_backdrop {
                    outset -= effect.backdrop_outset(scale);
                }
            }
        }
        if !outset.is_finite() || outset > 256. {
            return None;
        }
        halo = halo.max(outset.max(0.));
    }
    let halo = halo.ceil() as i32;
    (1..=256).contains(&halo).then_some(halo)
}

pub(crate) enum MotionFilter {
    Standard(MotionKernel),
    Cascade(CascadeMotion),
    Sketch(SketchMotion, Rect),
}

impl MotionFilter {
    pub(crate) fn for_effect(
        doc: &Document,
        node: &Node,
        effect: &Effect,
        matrix: Transform,
        analytic: bool,
    ) -> Result<Self, String> {
        if let Some(clip) = analytic.then(|| sketch_output(doc, node, matrix)).flatten() {
            return Ok(Self::Sketch(
                SketchMotion::new(effect.radius, effect.motion_angle, matrix)?,
                clip,
            ));
        }
        let sigma = motion_sigma(effect.radius, effect.motion_angle, matrix)?;
        if sigma > MAX_SIGMA {
            return CascadeMotion::new(effect.radius, effect.motion_angle, matrix)
                .map(Self::Cascade);
        }
        MotionKernel::new(effect.radius, effect.motion_angle, matrix).map(Self::Standard)
    }

    pub(crate) fn apply(&self, input: &Surface) -> Result<Surface, String> {
        match self {
            Self::Standard(kernel) => kernel.apply(input),
            Self::Cascade(kernel) => kernel.apply(input),
            Self::Sketch(kernel, clip) => kernel.apply(input, *clip),
        }
    }
}

/// Multi-pass dyadic 5-tap directional binomial Gaussian cascade for large
/// device sigmas (`sigma > 512`), keeping O(log sigma) work, exact variance
/// `sigma^2`, zero perpendicular blur, and CPU/GPU shader parity via mode 61
/// (`u(9).w = 3.0`).
pub struct CascadeMotion {
    passes: Vec<CascadeMotionPass>,
}

struct CascadeMotionPass {
    taps: [Tap; 4],
    weights: [f32; 3],
    reach_x: i32,
    reach_y: i32,
}

impl CascadeMotion {
    pub fn new(radius: f64, angle: f64, matrix: Transform) -> Result<Self, String> {
        let ([x, y], sigma) = direction_bounded(radius, angle, matrix, MAX_LARGE_SIGMA)?;
        let mut passes = Vec::new();
        if sigma == 0. {
            return Ok(Self { passes });
        }
        let length = x.hypot(y);
        let (ux, uy) = (x / length, y / length);
        let mut push = |stride: f64, center: f64, near: f64, far: f64| {
            let taps = [-1., 1., -2., 2.].map(|index| {
                let (dx, fx) = axis(ux * stride * index);
                let (dy, fy) = axis(uy * stride * index);
                Tap {
                    x: dx,
                    y: dy,
                    fx,
                    fy,
                    weight: 0.,
                }
            });
            passes.push(CascadeMotionPass {
                taps,
                weights: [center as f32, near as f32, far as f32],
                reach_x: (2. * stride * ux.abs()).ceil() as i32 + 1,
                reach_y: (2. * stride * uy.abs()).ceil() as i32 + 1,
            });
        };
        let target = sigma * sigma;
        let mut stride = 1.;
        let mut variance = 0.;
        while target > variance + stride * stride {
            push(stride, 0.375, 0.25, 0.0625);
            variance += stride * stride;
            stride *= 2.;
        }
        let r = ((target - variance) / (stride * stride)).clamp(0., 1.);
        if r > 1e-12 {
            let near = ((1. + 8. * r).sqrt() - 1.) / 8.;
            let far = near * near;
            let center = 1. - 2. * near - 2. * far;
            push(stride, center, near, far);
        }
        Ok(Self { passes })
    }

    pub fn uniforms(&self) -> impl Iterator<Item = [f32; 20]> + '_ {
        self.passes.iter().map(|pass| {
            let [center, near, far] = pass.weights;
            let mut values = [0.; 20];
            values[..4].copy_from_slice(&[center, near, far, 3.]);
            for (target, tap) in values[4..].chunks_exact_mut(4).zip(&pass.taps) {
                target.copy_from_slice(&[tap.x as f32, tap.y as f32, tap.fx, tap.fy]);
            }
            values
        })
    }

    pub fn apply(&self, input: &Surface) -> Result<Surface, String> {
        if self.passes.is_empty() || input.rect.empty() {
            return input.try_clone();
        }
        let rect = input.rect;
        let mut min_x = i32::MAX;
        let mut min_y = i32::MAX;
        let mut max_x = i32::MIN;
        let mut max_y = i32::MIN;
        for y in rect.y..rect.bottom() {
            let row_start = rect.index(rect.x, y).unwrap();
            let row = &input.pixels[row_start..row_start + rect.w as usize];
            for (dx, px) in row.iter().enumerate() {
                if px.0 != [0., 0., 0., 0.] {
                    let x = rect.x + dx as i32;
                    min_x = min_x.min(x);
                    max_x = max_x.max(x);
                    min_y = min_y.min(y);
                    max_y = max_y.max(y);
                }
            }
        }
        if min_x > max_x {
            return input.try_clone();
        }
        let mut current = None;
        for pass in &self.passes {
            let source = current.as_ref().unwrap_or(input);
            let mut output = source.new_like(rect)?;
            min_x = (min_x - pass.reach_x).max(rect.x);
            max_x = (max_x + pass.reach_x).min(rect.right() - 1);
            min_y = (min_y - pass.reach_y).max(rect.y);
            max_y = (max_y + pass.reach_y).min(rect.bottom() - 1);
            let [center, near, far] = pass.weights;
            let stride = rect.w as usize;
            let start = (min_y - rect.y) as usize * stride;
            let end = (max_y - rect.y + 1) as usize * stride;
            crate::scanline_parallel::map_rows(
                &mut output.pixels[start..end],
                stride,
                |local, row| {
                    crate::render_cancellation::checkpoint()?;
                    let y = min_y + local as i32;
                    for x in min_x..=max_x {
                        let base = source.at(x, y);
                        let [left, right, far_left, far_right] =
                            pass.taps.map(|tap| sample(source, x, y, tap));
                        let channels = std::array::from_fn(|c| {
                            (base.0[c] * center + (left.0[c] + right.0[c]) * near)
                                + (far_left.0[c] + far_right.0[c]) * far
                        });
                        row[(x - rect.x) as usize] = Pixel(channels);
                    }
                    Ok::<(), String>(())
                },
            )?;
            current = Some(output);
        }
        current.map_or_else(|| input.try_clone(), Ok)
    }
}

pub struct SketchMotion {
    passes: Vec<SketchMotionPass>,
}

struct SketchMotionPass {
    taps: [Tap; 4],
    weights: [f32; 3],
    intermediate: bool,
}

fn terminal_stride(target: f64) -> (f64, f64) {
    let mut stride = 1.;
    let mut variance = 0.;
    while target > variance + stride * stride + 1. / 12. {
        variance += stride * stride;
        stride *= 2.;
    }
    (stride, variance)
}

impl SketchMotion {
    pub fn new(radius: f64, angle: f64, matrix: Transform) -> Result<Self, String> {
        let ([x, y], sigma) = direction_bounded(radius, angle, matrix, MAX_LARGE_SIGMA)?;
        let mut passes = Vec::new();
        if radius < 0.5 || sigma == 0. {
            return Ok(Self { passes });
        }
        let length = x.hypot(y);
        let mut stride = 1.;
        let target = sigma * sigma;
        let (last_stride, variance) = terminal_stride(target);
        let mut push = |stride: f64, center: f64, side: f64, intermediate| {
            let taps = [-1., 1., -2., 2.].map(|index| {
                let (x, fx) = axis(x / length * stride * index);
                let (y, fy) = axis(y / length * stride * index);
                Tap {
                    x,
                    y,
                    fx,
                    fy,
                    weight: 0.,
                }
            });
            passes.push(SketchMotionPass {
                taps,
                weights: [center as f32, side as f32, (side * side) as f32],
                intermediate,
            });
        };
        // The full stages are five-tap binomial kernels. Each adds the
        // square of its stride before the last stage supplies the remainder.
        while stride < last_stride {
            push(stride, 0.375, 0.25, true);
            stride *= 2.;
        }
        let side = if stride == 1. {
            3. * target / 13.
        } else {
            (target - variance - 1. / 12.) / (4. * stride * stride)
        };
        // Sketch's last motion stage is not renormalized to unit mass. Native
        // Sketch 2025.1.3 (203472) exports of a solid interior read 247..255
        // over device sigma 0.5..12, at both scales and every angle, while the
        // gaussian and zoom paths stay at 255. The deficit is a function of the
        // terminal stage's share `t` of the variance budget and follows
        // `t * (1 - t) / 8` of a level for 180 of the 181 sampled device
        // sigmas. A least-squares fit of the three terminal weights puts all of
        // it on the centre weight; the near and far taps stay within 8-bit
        // measurement noise of the unit mass cascade, so the shape, strides and
        // clip are unchanged. The one open sample is the single-stage boundary
        // (device sigma 1, where `t` folds from 1 back to 0): it reads 255 here
        // against 253 natively.
        let share = ((target - variance) / (stride * stride)).clamp(0., 1.);
        let mass = 1. - share * (1. - share) / 8.;
        push(stride, mass - 2. * side - 2. * side * side, side, false);
        Ok(Self { passes })
    }

    pub fn uniforms(&self) -> impl Iterator<Item = [f32; 20]> + '_ {
        self.passes.iter().map(|pass| {
            let [center, near, far] = pass.weights;
            let mut values = [0.; 20];
            values[..4].copy_from_slice(&[
                center,
                near,
                far,
                if pass.intermediate { 2. } else { 1. },
            ]);
            for (target, tap) in values[4..].chunks_exact_mut(4).zip(&pass.taps) {
                target.copy_from_slice(&[tap.x as f32, tap.y as f32, tap.fx, tap.fy]);
            }
            values
        })
    }

    fn apply(&self, input: &Surface, clip: Rect) -> Result<Surface, String> {
        let rect = input.rect;
        let mut current = None;
        for pass in &self.passes {
            let source = current.as_ref().unwrap_or(input);
            let mut output = source.new_like(rect)?;
            let [center, near, far] = pass.weights;
            let write = if pass.intermediate {
                rect
            } else {
                rect.intersect(clip)
            };
            if write.w > 0 && write.h > 0 {
                let stride = rect.w as usize;
                let start = (write.y - rect.y) as usize * stride;
                let end = (write.bottom() - rect.y) as usize * stride;
                crate::scanline_parallel::map_rows(
                    &mut output.pixels[start..end],
                    stride,
                    |local, row| {
                        crate::render_cancellation::checkpoint()?;
                        let y = write.y + local as i32;
                        for x in write.x..write.right() {
                            let base = source.at(x, y);
                            let [left, right, far_left, far_right] =
                                pass.taps.map(|tap| sample(source, x, y, tap));
                            let channels = std::array::from_fn(|c| {
                                let value = base.0[c] * center
                                    + (left.0[c] + right.0[c]) * near
                                    + (far_left.0[c] + far_right.0[c]) * far;
                                if pass.intermediate {
                                    half_toward_zero(value)
                                } else {
                                    value
                                }
                            });
                            row[(x - rect.x) as usize] = Pixel(channels);
                        }
                        Ok::<(), String>(())
                    },
                )?;
            }
            current = Some(output);
        }
        current.map_or_else(|| input.try_clone(), Ok)
    }
}

fn half_toward_zero(value: f32) -> f32 {
    let rounded = half::f16::from_f32(value);
    if rounded.to_f32().abs() > value.abs() {
        half::f16::from_bits(rounded.to_bits() - 1).to_f32()
    } else {
        rounded.to_f32()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::Rect;
    #[test]
    fn identity_preserves_hdr_and_sign_bits() {
        let mut input = Surface::new(Rect::new(0, 0, 3, 2)).unwrap();
        input.pixels.fill(Pixel([4., -0.25, -0., 0.5]));
        let out = MotionKernel::new(0., 37., Transform::default())
            .unwrap()
            .apply(&input)
            .unwrap();
        assert_eq!(
            out.pixels
                .iter()
                .map(|p| p.0.map(f32::to_bits))
                .collect::<Vec<_>>(),
            input
                .pixels
                .iter()
                .map(|p| p.0.map(f32::to_bits))
                .collect::<Vec<_>>()
        );
    }
    #[test]
    fn direction_follows_the_local_transform_and_keeps_finite_support() {
        let mut input = Surface::new(Rect::new(-20, -20, 41, 41)).unwrap();
        input.pixels[input.rect.index(0, 0).unwrap()] = Pixel([4., -0.25, 1., 1.]);
        let a = MotionKernel::new(2., 0., Transform::default())
            .unwrap()
            .apply(&input)
            .unwrap();
        let b = MotionKernel::new(2., 0., Transform([0., 1., -1., 0., 0., 0.]))
            .unwrap()
            .apply(&input)
            .unwrap();
        assert!(a.at(2, 0).0[3] > 0. && a.at(0, 2).0[3] == 0.);
        assert!(b.at(0, 2).0[3] > 0. && b.at(2, 0).0[3] == 0.);
        assert!(a.at(0, 0).0[1] < 0.);
        assert_eq!(a.at(8, 0), Pixel::default());
        assert!((a.pixels.iter().map(|p| p.0[3]).sum::<f32>() - 1.).abs() < 1e-6);
    }

    #[test]
    fn issue_2637_motion_blur_succeeds_above_512_device_pixels_without_perpendicular_bleed() {
        let mut input = Surface::new(Rect::new(0, 0, 128, 32)).unwrap();
        for x in 56..72 {
            input.pixels[input.rect.index(x, 16).unwrap()] = Pixel([1., 0., 0., 1.]);
        }
        let cascade = CascadeMotion::new(260., 0., Transform([2., 0., 0., 2., 0., 0.]))
            .expect("sigma=520 (>512) must build CascadeMotion");
        assert!(cascade.passes.len() >= 10);
        let out = cascade.apply(&input).expect("cascade apply must succeed");
        // Smoothly smeared horizontally along y=16, strictly zero on adjacent rows y=15,17.
        assert!(out.at(10, 16).0[3] > 0.0 && out.at(118, 16).0[3] > 0.0);
        assert_eq!(out.at(64, 15).0[3], 0.0, "zero perpendicular bleed above");
        assert_eq!(out.at(64, 17).0[3], 0.0, "zero perpendicular bleed below");

        // Full Engine::render at radius=1000, zoom=2 (sigma=2000) must also succeed.
        let doc_json = serde_json::json!({
            "schemaVersion": 25,
            "id": "motion-large-2637",
            "name": "motion-large-2637",
            "pages": [{ "id": "p", "name": "p", "children": ["r"], "background": "#ffffff" }],
            "nodes": {
                "r": {
                    "id": "r",
                    "kind": "rectangle",
                    "width": 40.0,
                    "height": 20.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 40.0, 20.0],
                    "fills": [{ "kind": "solid", "color": "#ff0000", "opacity": 1.0 }],
                    "effects": [{
                        "kind": "motion-blur",
                        "visible": true,
                        "color": "#000000",
                        "radius": 1000.0,
                        "motionAngle": 0.0
                    }]
                }
            }
        })
        .to_string();
        let mut engine = crate::Engine::new();
        engine.load_document(&doc_json).unwrap();
        let opts: crate::RenderOptions = serde_json::from_value(serde_json::json!({
            "pageId": "p",
            "width": 200,
            "height": 120,
            "view": { "x": 0.0, "y": 0.0, "zoom": 2.0 },
            "transparent": false,
            "grid": false,
            "rasterProfile": "analytic"
        }))
        .unwrap();
        let rgba = engine
            .render(&opts)
            .expect("Engine::render must not fail for motion blur sigma=2000");
        assert_eq!(rgba.len(), 200 * 120 * 4);
    }

    #[test]
    fn sketch_motion_terminal_stage_keeps_the_measured_native_mass_deficit() {
        // Native Sketch 2025.1.3 (203472) interiors of a solid box: device
        // sigma 0.5 reads 249, sigma 2 and 3 read 249, sigma 5 and 10 read
        // 253. The terminal stage is the only one that loses mass, and a stage
        // that consumes its whole variance budget folds back to unit mass, so
        // the deficit cannot be replaced by a constant gain.
        for (radius, native) in [(0.5, 249), (2., 249), (3., 249), (5., 253), (10., 253)] {
            let motion = SketchMotion::new(radius, 0., Transform::default()).unwrap();
            let last = motion.passes.last().expect("at least one pass");
            let mass = last.weights[0] + 2. * last.weights[1] + 2. * last.weights[2];
            assert_eq!(
                (mass * 255.).round_ties_even() as u8,
                native,
                "SketchMotion(radius={radius}) terminal mass {mass} weights={:?}",
                last.weights
            );
            let mut input = Surface::new(Rect::new(0, 0, 256, 32)).unwrap();
            input.pixels.fill(Pixel([1., 1., 1., 1.]));
            let out = motion.apply(&input, input.rect).unwrap();
            let centre = out.at(128, 16);
            assert_eq!(
                (centre.0[3] * 255.).round_ties_even() as u8,
                native,
                "SketchMotion(radius={radius}) eroded opaque interior: {centre:?}"
            );
            assert!(
                (centre.0[0] - centre.0[3]).abs() < 1e-6,
                "premultiplied white keeps rgb equal to alpha: {centre:?}"
            );
        }
    }
}

#[cfg(test)]
mod parallel_parity_tests {
    use super::*;
    use crate::blend::{Pixel, Surface};

    fn bits(surface: &Surface) -> Vec<[u32; 4]> {
        surface
            .pixels
            .iter()
            .map(|p| p.0.map(f32::to_bits))
            .collect()
    }

    fn field(rect: Rect) -> Surface {
        let mut input = Surface::new(rect).unwrap();
        for y in rect.y..rect.bottom() {
            for x in rect.x..rect.right() {
                let fx = x as f32;
                let fy = y as f32;
                input.pixels[rect.index(x, y).unwrap()] = Pixel([
                    ((fx * 13.).sin() + 1.) * 0.4,
                    ((fy * 7.).cos() + 1.) * 0.3,
                    (fx + fy) / 2048.,
                    1.,
                ]);
            }
        }
        input
    }

    #[test]
    fn motion_and_sketch_kernels_match_forced_serial_bits_above_pool_threshold() {
        let rect = Rect::new(0, 0, 512, 512);
        let input = field(rect);
        let standard = MotionKernel::new(1.5, 23., Transform::default()).unwrap();
        let parallel = standard.apply(&input).unwrap();
        let serial = {
            let _force = crate::scanline_parallel::ForceSerial::new();
            standard.apply(&input).unwrap()
        };
        assert_eq!(
            bits(&parallel),
            bits(&serial),
            "MotionKernel parallel parity"
        );

        let sketch = SketchMotion::new(3., 31., Transform::default()).unwrap();
        let parallel = sketch.apply(&input, rect).unwrap();
        let serial = {
            let _force = crate::scanline_parallel::ForceSerial::new();
            sketch.apply(&input, rect).unwrap()
        };
        assert_eq!(
            bits(&parallel),
            bits(&serial),
            "SketchMotion parallel parity"
        );
    }
}
