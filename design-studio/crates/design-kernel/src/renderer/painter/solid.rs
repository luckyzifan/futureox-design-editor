use super::{Coverage, Pixel};

/// The caller has already validated a solid paint without a second mask.
/// Keep coverage and normal source-over identical at antialiased edges.
#[inline]
pub(super) fn shade_normal_row(
    mask: &(impl Coverage + Sync),
    y: i32,
    origin_x: i32,
    row: &mut [Pixel],
    color: Pixel,
) -> usize {
    if let Some(masks) = mask.row_slice(y, origin_x, row.len()) {
        return crate::native_accel::shade_solid_normal_masked(row, masks, color);
    }
    let mut shaded = 0;
    for (i, dst) in row.iter_mut().enumerate() {
        let alpha = mask.at(origin_x + i as i32, y);
        if alpha <= 0. {
            continue;
        }
        *dst = dst.over_normal(color.opacity(alpha));
        shaded += 1;
    }
    shaded
}

pub(super) fn fill_opaque_row(
    mask: &(impl Coverage + Sync),
    y: i32,
    origin_x: i32,
    row: &mut [Pixel],
    src: Pixel,
) -> usize {
    if let Some(masks) = mask.row_slice(y, origin_x, row.len()) {
        return crate::native_accel::fill_opaque_solid_masked(row, masks, src);
    }
    let mut x = 0usize;
    let mut shaded = 0usize;
    while x < row.len() {
        let coverage = mask.at(origin_x + x as i32, y);
        if coverage <= 0. {
            x += 1;
            continue;
        }
        if coverage == 1. {
            let start = x;
            x += 1;
            while x < row.len() && mask.at(origin_x + x as i32, y) == 1. {
                x += 1;
            }
            row[start..x].fill(src);
            shaded += x - start;
        } else {
            row[x] = crate::blend::over_mode(
                row[x],
                src.opacity(coverage),
                crate::blend::BlendMode::Normal,
            );
            shaded += 1;
            x += 1;
        }
    }
    shaded
}

#[cfg(test)]
mod tests {
    use super::{Pixel, shade_normal_row};
    use crate::{math::Rect, raster::Mask};

    #[test]
    fn normal_solid_rows_preserve_fractional_coverage_and_extended_channels() {
        let coverage = [0., 0.125, 0.5, 0.75, 1., 1., 0.25, 0.];
        let mask = Mask {
            rect: Rect::new(-3, 12, coverage.len() as u32, 1),
            data: coverage.to_vec(),
        };
        for color in [
            Pixel([0., 0., 0., 0.]),
            Pixel([0.35, 0.2, 0.15, 0.55]),
            Pixel([1.25, -0.01, 0.5, 1.]),
        ] {
            for dst in [
                Pixel([0., 0., 0., 0.]),
                Pixel([0.1, 0.2, 0.3, 0.75]),
                Pixel([2., -0.125, 0.4, 1.]),
            ] {
                let mut row = [dst; 8];
                assert_eq!(shade_normal_row(&mask, 12, -3, &mut row, color), 6);
                for (actual, a) in row.into_iter().zip(coverage) {
                    let s = color.0.map(|v| v * a);
                    let expected = if s[3] <= 0. {
                        dst.0
                    } else if dst.0[3] <= 0. {
                        s
                    } else {
                        std::array::from_fn(|i| s[i] + dst.0[i] * (1. - s[3]))
                    };
                    assert_eq!(actual.0.map(f32::to_bits), expected.map(f32::to_bits));
                }
            }
        }
    }
}
