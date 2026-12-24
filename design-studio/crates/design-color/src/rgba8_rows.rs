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
    // Hacker's Delight §4-1 branchless unsigned range check:
    // `a > 1/512` (0x3b00_0000) and `!a.is_nan()` iff
    // `bits.wrapping_sub(0x3b00_0001) < (0x7f80_0001 - 0x3b00_0001)`.
    // Simultaneously OR-reduce `bits ^ 0x3f80_0000` to classify all-opaque blocks
    // in one branchless pass with zero FP comparisons.
    const BLOCK: usize = 16;
    const CLEAR_NEXT_BITS: u32 = 0x3b00_0001; // next_up(1.0 / 512.0)
    const VISIBLE_SPAN: u32 = 0x7f80_0001 - CLEAR_NEXT_BITS; // includes +Inf, excludes NaN
    const ONE_BITS: u32 = 0x3f80_0000;
    let mut blocks = pixels.chunks_exact(BLOCK);
    let mut bytes = dest.chunks_exact_mut(4 * BLOCK);
    for (block, out) in blocks.by_ref().zip(bytes.by_ref()) {
        let mut any_visible = false;
        let mut non_opaque = 0u32;
        for pixel in block {
            let bits = pixel.0[3].to_bits();
            any_visible |= bits.wrapping_sub(CLEAR_NEXT_BITS) < VISIBLE_SPAN;
            non_opaque |= bits ^ ONE_BITS;
        }
        if !any_visible {
            out.fill(0);
        } else if non_opaque == 0 {
            encode_opaque(block, out);
        } else {
            encode_dense(block, out);
        }
    }
    encode_dense(blocks.remainder(), bytes.into_remainder());
}

#[inline(always)]
fn encode_opaque(pixels: &[Pixel], dest: &mut [u8]) {
    for (pixel, slot) in pixels.iter().zip(dest.chunks_exact_mut(4)) {
        let [r, g, b, _] = pixel.0;
        slot[0] = channel(r);
        slot[1] = channel(g);
        slot[2] = channel(b);
        slot[3] = 255;
    }
}

#[inline(always)]
fn encode_dense(pixels: &[Pixel], dest: &mut [u8]) {
    for (pixel, slot) in pixels.iter().zip(dest.chunks_exact_mut(4)) {
        let [r, g, b, a] = pixel.0;
        let alpha = channel(a);
        let rgb = if alpha == 0 {
            [0.; 3]
        } else if a.to_bits() == 0x3f80_0000 {
            [r, g, b]
        } else {
            [r / a, g / a, b / a]
        };
        slot[0] = channel(rgb[0]);
        slot[1] = channel(rgb[1]);
        slot[2] = channel(rgb[2]);
        slot[3] = alpha;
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
    fn transparent_blocks_preserve_a_single_visible_pixel_at_every_offset() {
        for clear in [0., -0., -1., 1.0 / 512.0, f32::NAN, f32::NEG_INFINITY] {
            let empty = Pixel([f32::INFINITY, 1., f32::NAN, clear]);
            let mut pixels = vec![empty; 65];
            check(&pixels);
            for offset in 0..pixels.len() {
                pixels[offset] = Pixel([0.5, 0.25, 0., 0.5]);
                check(&pixels);
                pixels[offset] = empty;
            }
        }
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
