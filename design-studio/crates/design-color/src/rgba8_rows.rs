use super::Pixel;

#[inline(always)]
fn channel(v: f32) -> u8 {
    // Rust's saturating cast also maps NaN to zero. Round after the f32
    // multiply, with no reciprocal or fused multiply-add.
    (v * 255.).round() as u8
}

#[inline(always)]
pub(super) fn encode_straight_row(pixels: &[Pixel], dest: &mut [u8]) {
    debug_assert_eq!(dest.len(), pixels.len() * 4);
    // Transparent strips are common outside artwork. Inspect only alpha
    // and skip all three divisions and conversions when the whole row clears.
    if pixels.len() >= 16
        && pixels[0].0[3] == 0.
        && pixels[pixels.len() - 1].0[3] == 0.
        && pixels.iter().all(|p| p.0[3] == 0.)
    {
        dest.fill(0);
        return;
    }
    for (pixel, slot) in pixels.iter().zip(dest.chunks_exact_mut(4)) {
        let [r, g, b, a] = pixel.0;
        let alpha = channel(a);
        let rgb = if alpha == 0 {
            [0.; 3]
        } else if a == 1. {
            [r, g, b]
        } else {
            [r / a, g / a, b / a]
        };
        slot.copy_from_slice(&[channel(rgb[0]), channel(rgb[1]), channel(rgb[2]), alpha]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{blend::Surface, math::Rect};

    fn check(row: &[Pixel]) {
        let mut dst = vec![0xa5; row.len() * 4 + 2];
        let end = dst.len() - 1;
        encode_straight_row(row, &mut dst[1..end]);
        assert_eq!([dst[0], dst[end]], [0xa5; 2]);
        for (i, pixel) in row.iter().enumerate() {
            assert_eq!(
                &dst[i * 4 + 1..i * 4 + 5],
                &pixel.straight_rgba8(),
                "pixel {i}: {pixel:?}"
            );
        }
    }

    #[test]
    fn all_half_steps_special_values_and_unaligned_tails() {
        let mut row = Vec::new();
        for n in 0..255 {
            let tie = (n as f32 + 0.5) / 255.;
            for bits in tie.to_bits() - 2..=tie.to_bits() + 2 {
                let v = f32::from_bits(bits);
                for a in [0., 1., 0.5, v, 0.0001, 0.95, 1.5, -0.1] {
                    row.push(Pixel([v * a, 0.1 * a, (1. - v) * a, a]));
                }
            }
        }
        for a in [
            0.,
            -0.,
            1.,
            f32::INFINITY,
            f32::NAN,
            f32::from_bits(0x7f800001),
        ] {
            row.push(Pixel([f32::NAN, f32::NEG_INFINITY, f32::INFINITY, a]));
        }
        let mut seed = 0x593aa001u32;
        for _ in 0..262147 {
            row.push(Pixel(std::array::from_fn(|_| {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                f32::from_bits(seed)
            })));
        }
        check(&row);
        for offset in 0..4 {
            for len in 0..=17 {
                check(&row[offset..offset + len]);
            }
        }
        check(&[Pixel([0.25, 0.5, 1., 1.]); 17]);
        let mut transparent = [Pixel([1., f32::NAN, -1., -0.]); 33];
        check(&transparent);
        transparent[16] = Pixel([0.25, 0.125, 0.5, 0.5]);
        check(&transparent);
    }

    #[test]
    fn production_crop_matches_scalar_including_outside_and_stride() {
        let mut surface = Surface::new(Rect::new(-2, 3, 17, 7)).unwrap();
        for (i, pixel) in surface.pixels.iter_mut().enumerate() {
            let a = (i % 9) as f32 / 8.;
            *pixel = Pixel([a * 0.2, a * 0.5, a, a]);
        }
        for crop in [
            surface.rect,
            Rect::new(-1, 4, 13, 3),
            Rect::new(-4, 1, 10, 8),
        ] {
            let mut bytes = Vec::new();
            for y in crop.y..crop.bottom() {
                for x in crop.x..crop.right() {
                    bytes.extend(surface.at(x, y).straight_rgba8());
                }
            }
            assert_eq!(surface.rgba8(crop), bytes);
        }
    }
}
