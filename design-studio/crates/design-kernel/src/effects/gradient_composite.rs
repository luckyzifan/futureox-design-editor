use super::Surface;

/// Gradient-modulated blur compositing (the decoded two-tier shader
/// semantics, CPU side): `blurred` and `sharp` are the same layer's two
/// renders; each pixel blends by the gradient-projected strength using the
/// tier weight curves.  `inverse` maps device pixels back to node space.
pub fn gradient_blur_composite(
    target: &mut Surface,
    blurred: &Surface,
    inverse: &crate::math::Transform,
    params: &crate::scene::GradientBlurParameters,
) {
    gradient_blur_composite_at(
        target,
        blurred,
        inverse,
        params,
        crate::math::Point::default(),
    );
}

/// Captured backdrop pixels can have a fractional world-space origin.
pub fn gradient_blur_composite_at(
    target: &mut Surface,
    blurred: &Surface,
    inverse: &crate::math::Transform,
    params: &crate::scene::GradientBlurParameters,
    origin: crate::math::Point,
) {
    let field = crate::gradient_blur::CompositeField::new(inverse, params);
    if field.composite_native(target, blurred, origin) {
        return;
    }
    for y in target.rect.y..target.rect.bottom() {
        for x in target.rect.x..target.rect.right() {
            let (ti, bi) = match (target.rect.index(x, y), blurred.rect.index(x, y)) {
                (Some(a), Some(b)) => (a, b),
                _ => continue,
            };
            target.pixels[ti].0 = field.composite(
                target.pixels[ti].0,
                blurred.pixels[bi].0,
                (x as f32 + 0.5) + origin.x as f32,
                (y as f32 + 0.5) + origin.y as f32,
            );
        }
    }
}

/// Background-blur progressive mode: `start` and `end` are the backdrop
/// filtered at the two authored radii (`radius * count`). `t` is the same
/// clamped segment projection as the layer-blur composite. The layer-blur
/// weight curve is not used here; it saturates both ends onto the larger
/// radius.
pub fn gradient_endpoint_mix_at(
    start: &mut Surface,
    end: &Surface,
    inverse: &crate::math::Transform,
    params: &crate::scene::GradientBlurParameters,
    origin: crate::math::Point,
) {
    let field = crate::gradient_blur::CompositeField::new(inverse, params);
    if field.endpoint_native(start, end, origin) {
        return;
    }
    for y in start.rect.y..start.rect.bottom() {
        for x in start.rect.x..start.rect.right() {
            let (si, ei) = match (start.rect.index(x, y), end.rect.index(x, y)) {
                (Some(a), Some(b)) => (a, b),
                _ => continue,
            };
            let px = (x as f32 + 0.5) + origin.x as f32;
            let py = (y as f32 + 0.5) + origin.y as f32;
            let t = field
                .a
                .mul_add(px, field.b.mul_add(py, field.c))
                .clamp(0., 1.);
            let left = start.pixels[si].0;
            let right = end.pixels[ei].0;
            start.pixels[si].0 =
                std::array::from_fn(|channel| left[channel] + (right[channel] - left[channel]) * t);
        }
    }
}
