//! Exact fast path for FXC's first analytic rectangle. The general interval
//! evaluator retains all paths not proven to have a short binary fraction.
use super::Compositor;
use crate::device::Surface;
use futureox_design_kernel::{gpu::AreaPath, math::Rect};

impl Compositor<'_, '_, '_> {
    pub(super) fn area_mask(
        &mut self,
        rect: Rect,
        area: &AreaPath,
        sample: usize,
    ) -> Result<Surface, String> {
        let bounds = if cfg!(windows)
            && !self.frame.byte_targets()
            && self.frame.gpu.description().shader_compiler.as_deref() == Some("fxc")
            && area.count == 7
        {
            (area.first as usize)
                .checked_mul(4)
                .and_then(|start| self.scene.curves.get(start..))
                .and_then(|words| words.get(..28))
                .and_then(|words| rectangle(words, rect))
        } else {
            None
        };
        self.frame.run(31., rect, &[], |u| {
            if let Some(bounds) = bounds {
                u[36..40].copy_from_slice(&bounds);
                u[40] = 1.;
            } else {
                u[36] = area.first as f32;
                u[38] = if sample < 4 { sample as f32 + 1. } else { 0. };
            }
        })
    }
}

// A kind-1 rectangle stores the integer floor, nearest-integer adjustment
// and the binary64 remainder in four little-endian 16-bit words per edge.
// Check the remainder *before* adding it to a coordinate: even tiny negative
// remainders must not disappear when added to an integer.
fn edge(floor: f32, up: f32, words: &[f32], limit: u32) -> Option<f32> {
    if floor.fract() != 0. || !matches!(up, 0. | 1.) {
        return None;
    }
    let mut bits = 0u64;
    for (i, &word) in words.iter().enumerate() {
        if word as u16 as f32 != word {
            return None;
        }
        bits |= (word as u64) << (16 * i);
    }
    let remainder = f64::from_bits(bits);
    if !(-0.5..0.5).contains(&remainder)
        || (remainder * 4096.).fract() != 0.
        || (remainder < 0.) != (up == 1.)
    {
        return None;
    }
    let position = f64::from(floor) + f64::from(up) + remainder;
    let packed = position as f32;
    (position >= 0. && position <= f64::from(limit) && f64::from(packed) == position)
        .then_some(packed)
}

fn rectangle(words: &[f32], rect: Rect) -> Option<[f32; 4]> {
    // Adding the origin to a fragment centre and subtracting it again is exact.
    if words.len() != 28
        || words[..4] != [1., 0., rect.w as f32, rect.h as f32]
        || rect.x.unsigned_abs() > 1 << 20
        || rect.y.unsigned_abs() > 1 << 20
        || rect.w > 16384
        || rect.h > 16384
    {
        return None;
    }
    let x = edge(words[4], words[6], &words[12..16], rect.w)?;
    let right = edge(words[5], words[7], &words[16..20], rect.w)?;
    let y = edge(words[8], words[10], &words[20..24], rect.h)?;
    let bottom = edge(words[9], words[11], &words[24..28], rect.h)?;
    (x < right && y < bottom).then_some([x, y, right, bottom])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_scalar_rectangle_words_are_admitted() {
        let rect = Rect::new(-30, 20, 88, 89);
        let mut data = [0.; 28];
        data[..12].copy_from_slice(&[1., 0., 88., 89., 0., 87., 1., 0., 0., 88., 0., 0.]);
        data[15] = 0xbfe0u16 as f32; // -0.5
        data[27] = 0x3fd0u16 as f32; // +0.25
        assert_eq!(rectangle(&data, rect), Some([0.5, 0., 87., 88.25]));
        for (at, word) in [
            (0, 4.),
            (0, 0.),
            (2, 0.),
            (4, 88.),
            (15, 65536.),
            (24, 1.),
            (23, 1.),
        ] {
            let mut other = data;
            other[at] = word;
            assert_eq!(rectangle(&other, rect), None);
        }
        assert!(rectangle(&data[..27], rect).is_none());
        assert!(rectangle(&data, Rect::new(i32::MIN, 0, 88, 89)).is_none());
    }

    #[test]
    fn thin_and_subpixel_boundaries_keep_their_signed_remainder() {
        assert_eq!(edge(1., 1., &[0., 0., 0., 0xbfe0u16 as f32], 2), Some(1.5));
        assert_eq!(edge(1., 1., &[1., 0., 0., 32768.], 2), None);
        assert_eq!(edge(1., 0., &[1., 0., 0., 0.], 2), None);
        assert_eq!(
            edge(0., 0., &[0., 0., 0., 0x3f30u16 as f32], 1),
            Some(1. / 4096.)
        );
        assert_eq!(edge(8192., 0., &[0., 0., 0., 0x3f30u16 as f32], 9000), None);
    }
}
