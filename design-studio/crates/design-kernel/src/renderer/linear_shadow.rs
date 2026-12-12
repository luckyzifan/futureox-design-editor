use crate::{
    blend::{Pixel, Surface},
    effects,
};

/// A whole-pixel translation samples one alpha at its texel center. The
/// general bilinear evaluator also checks zero-weight neighbors for nonfinite
/// inputs, so only use this path after validating the entire alpha plane.
pub(super) fn color(
    shape: &Surface,
    alpha: &Surface,
    paint: Pixel,
    dx: f64,
    dy: f64,
    inner: bool,
) -> Result<Surface, String> {
    if inner
        || shape.rect != alpha.rect
        || dx.fract() != 0.
        || dy.fract() != 0.
        || !alpha.pixels.iter().all(|p| p.0[3].is_finite())
    {
        return effects::color_shadow_linear(shape, alpha, paint, dx, dy, inner);
    }

    let rect = shape.rect;
    let mut out = shape.new_like(rect)?;
    // Multiplying by +0 preserves the sign of negative extended-range paint.
    out.pixels.fill(paint.opacity(0.));
    if dx.abs() >= f64::from(rect.w) || dy.abs() >= f64::from(rect.h) {
        return Ok(out);
    }

    let width = rect.w as usize;
    let count = width - dx.abs() as usize;
    let src_x = (-dx).max(0.) as usize;
    let dst_x = dx.max(0.) as usize;
    let src_rows = alpha
        .pixels
        .chunks_exact(width)
        .skip((-dy).max(0.) as usize);
    let dst_rows = out.pixels.chunks_exact_mut(width).skip(dy.max(0.) as usize);
    for (src, dst) in src_rows.zip(dst_rows) {
        for (sample, pixel) in src[src_x..src_x + count]
            .iter()
            .zip(&mut dst[dst_x..dst_x + count])
        {
            let a = sample.0[3];
            // bilinear_finite canonicalizes signed zero before interpolation.
            *pixel = paint.opacity(if a == 0. { 0. } else { a });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{math::Rect, memory::Budget};

    #[test]
    fn translated_alpha_matches_the_full_linear_sampler_bit_for_bit() {
        let rect = Rect::new(-13, 9, 11, 7);
        let mut shape = Surface::new(rect).unwrap();
        let mut alpha = Surface::new(rect).unwrap();
        let values = [0., -0., f32::from_bits(1), 0.125, 0.375, 1., 1.25];
        for (i, pixel) in alpha.pixels.iter_mut().enumerate() {
            pixel.0[3] = values[(i * 3) % values.len()];
            shape.pixels[i].0[3] = (i % 11) as f32 / 10.;
        }
        let paint = Pixel([-0.25, 0.125, 1.5, 0.75]);
        for dx in [-12., -10., -2., -0.75, 0., 1., 10., 11.] {
            for dy in [-7., -6., -1., 0., 0.25, 2., 6., 9.] {
                for inner in [false, true] {
                    let expected =
                        effects::color_shadow_linear(&shape, &alpha, paint, dx, dy, inner).unwrap();
                    let actual = color(&shape, &alpha, paint, dx, dy, inner).unwrap();
                    assert_eq!(actual.rect, expected.rect);
                    assert_eq!(actual.pixels.len(), expected.pixels.len());
                    for (i, (a, b)) in actual.pixels.iter().zip(&expected.pixels).enumerate() {
                        assert_eq!(
                            a.0.map(f32::to_bits),
                            b.0.map(f32::to_bits),
                            "dx={dx} dy={dy} inner={inner} at {i}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn zero_weight_nonfinite_neighbors_and_allocation_errors_remain_visible() {
        let rect = Rect::new(0, 0, 2, 2);
        let mut alpha = Surface::new(rect).unwrap();
        let paint = Pixel([1.; 4]);
        for value in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            alpha.pixels[3].0[3] = value;
            let out = color(&alpha, &alpha, paint, 0., 0., false).unwrap();
            assert!(out.pixels[0].0[3].is_nan());
        }
        let budget = Budget::new(4 * std::mem::size_of::<Pixel>());
        let shape = Surface::new_in(rect, &budget).unwrap();
        assert!(color(&shape, &shape, paint, 0., 1., false).is_err());
        drop(shape);
        assert_eq!(budget.usage().live_bytes, 0);
    }
}
