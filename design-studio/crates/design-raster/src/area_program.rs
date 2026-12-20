#![allow(clippy::cloned_ref_to_slice_refs)]
//! Shared scanline interval geometry for analytic GPU coverage. This contains
//! no rendered pixels, colours or CPU-generated coverage masks. GPU consumers
//! intersect each pixel with these intervals using the binary64 coverage ALU.
use crate::{coverage, math::Rect, path::Contour, raster};

pub const MAX_FLOATS: usize = 2_000_000;
pub struct AreaProgram {
    pub rect: Rect,
    pub data: Vec<f32>,
}

use crate::raster::validate_points;
pub use crate::raster::{clip_bounds, clipped_rect};

fn interval_header(height: u32, samples: u32) -> Result<usize, String> {
    let size = 4 + u64::from(height) * u64::from(samples) * 4;
    if size > MAX_FLOATS as u64 {
        return Err("Interval header budget exceeded".into());
    }
    Ok(size as usize)
}

fn sample_row_full(rect: Rect, left: f64, right: f64) -> bool {
    left <= f64::from(rect.x) + 0.125 && right >= f64::from(rect.right()) - 0.125
}

fn endpoint(x: f64, origin: i32) -> (f32, f32, [f32; 4]) {
    let floor = x.floor();
    let up = f64::from(x - floor >= 0.5);
    // Nearest-integer subtraction is exact (Sterbenz), including tiny negative
    // coordinates. A naive fraction x-floor(x) can round 1-epsilon to 1 and
    // erase a thin interval next to zero. Preserve signed remainders instead.
    let remainder = x - (floor + up);
    let bits = remainder.to_bits();
    (
        (floor - f64::from(origin)) as f32,
        up as f32,
        std::array::from_fn(|i| ((bits >> (i * 16)) & 65535) as f32),
    )
}
fn spans_bits_equal(a: &[f32], b: &[f32]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits())
}

/// Trim guaranteed-empty leading/trailing pixel rows (e.g. from conservative
/// `expand(1)` bounds) and deduplicate consecutive bit-identical sub-row span
/// slices. Every pixel inside the original crop evaluates to the exact same
/// binary64 coverage; per-path work and float budgets were already enforced.
fn compact_interval_program(rect: Rect, mut data: Vec<f32>, samples: u32) -> AreaProgram {
    if rect.empty() || data.len() < 4 || (data[0] != 0. && data[0] != 3.) {
        return AreaProgram { rect, data };
    }
    let samples = samples as usize;
    let row_floats = samples * 4;
    let height = rect.h as usize;
    let header = 4 + height * row_floats;
    if data.len() < header {
        return AreaProgram { rect, data };
    }
    if data.len() == header {
        return AreaProgram {
            rect: Rect::default(),
            data: vec![2., 0., 0., 0.],
        };
    }
    let mut first_row = None;
    let mut last_row = 0usize;
    for y in 0..height {
        let base = 4 + y * row_floats;
        if (0..samples).any(|s| data[base + s * 4 + 1] > 0.) {
            if first_row.is_none() {
                first_row = Some(y);
            }
            last_row = y;
        }
    }
    let Some(first_row) = first_row else {
        return AreaProgram {
            rect: Rect::default(),
            data: vec![2., 0., 0., 0.],
        };
    };
    let new_height = last_row - first_row + 1;
    // Eight-sample area spans are emitted monotonically in header order.
    // Move their trimmed headers first, then compact behind the read cursor.
    // The four-phase sample emitter visits phases in Y order, so it must
    // retain the general reordered copy below.
    if samples == 8 {
        let new_header = 4 + new_height * row_floats;
        let first = 4 + first_row * row_floats;
        if first_row > 0 {
            data.copy_within(first..first + new_header - 4, 4);
        }
        data[3] = new_height as f32;
        let mut written = new_header;
        let mut previous = None;
        for h in (4..new_header).step_by(4) {
            let len = data[h + 1] as usize * 12;
            if len == 0 {
                previous = None;
                continue;
            }
            let start = data[h] as usize * 4;
            debug_assert!(written <= start);
            if let Some(offset) = previous
                && spans_bits_equal(&data[offset..written], &data[start..start + len])
            {
                data[h] = (offset / 4) as f32;
            } else {
                if written != start {
                    data.copy_within(start..start + len, written);
                    data[h] = (written / 4) as f32;
                }
                previous = Some(written);
                written += len;
            }
        }
        if written < data.len() {
            data.truncate(written);
            data.shrink_to_fit();
        }
        return AreaProgram {
            rect: Rect::new(rect.x, rect.y + first_row as i32, rect.w, new_height as u32),
            data,
        };
    }
    let mut kept_span_floats = 0usize;
    let mut prev: Option<(usize, usize)> = None;
    let mut deduped = false;
    for r in (first_row * samples)..((last_row + 1) * samples) {
        let hdr = 4 + r * 4;
        let count = data[hdr + 1] as usize;
        if count == 0 {
            prev = None;
            continue;
        }
        let start = data[hdr] as usize * 4;
        let len = count * 12;
        if let Some((ps, pl)) = prev
            && spans_bits_equal(&data[ps..ps + pl], &data[start..start + len])
        {
            deduped = true;
        } else {
            kept_span_floats += len;
            prev = Some((start, len));
        }
    }
    if first_row == 0 && new_height == height && !deduped {
        return AreaProgram { rect, data };
    }
    let new_header = 4 + new_height * row_floats;
    let mut out = Vec::with_capacity(new_header + kept_span_floats);
    out.resize(new_header, 0.);
    out[..4].copy_from_slice(&[data[0], 1., rect.w as f32, new_height as f32]);
    let mut prev_out: Option<(f32, usize, usize)> = None;
    for (dst_r, src_r) in ((first_row * samples)..((last_row + 1) * samples)).enumerate() {
        let src_hdr = 4 + src_r * 4;
        let count = data[src_hdr + 1] as usize;
        if count == 0 {
            prev_out = None;
            continue;
        }
        let start = data[src_hdr] as usize * 4;
        let len = count * 12;
        let dst_hdr = 4 + dst_r * 4;
        let first_vec4 = if let Some((prev_vec4, ps, pl)) = prev_out
            && spans_bits_equal(&data[ps..ps + pl], &data[start..start + len])
        {
            prev_vec4
        } else {
            let vec4 = (out.len() / 4) as f32;
            out.extend_from_slice(&data[start..start + len]);
            prev_out = Some((vec4, start, len));
            vec4
        };
        out[dst_hdr] = first_vec4;
        out[dst_hdr + 1] = data[src_hdr + 1];
        out[dst_hdr + 2] = data[src_hdr + 2];
    }
    AreaProgram {
        rect: Rect::new(rect.x, rect.y + first_row as i32, rect.w, new_height as u32),
        data: out,
    }
}

pub enum RectangleCompile {
    Empty,
    Encoded(Rect),
    NotRectangle,
}

fn encode_rectangle_words(bounds: [f64; 4], rect: Rect, kind: f32) -> [f32; 28] {
    let (lx, lu, lb) = endpoint(bounds[0].max(f64::from(rect.x)), rect.x);
    let (rx, ru, rb) = endpoint(bounds[2].min(f64::from(rect.right())), rect.x);
    let (ty, tu, tb) = endpoint(bounds[1].max(f64::from(rect.y)), rect.y);
    let (by, bu, bb) = endpoint(bounds[3].min(f64::from(rect.bottom())), rect.y);
    [
        kind,
        0.,
        rect.w as f32,
        rect.h as f32,
        lx,
        rx,
        lu,
        ru,
        ty,
        by,
        tu,
        bu,
        lb[0],
        lb[1],
        lb[2],
        lb[3],
        rb[0],
        rb[1],
        rb[2],
        rb[3],
        tb[0],
        tb[1],
        tb[2],
        tb[3],
        bb[0],
        bb[1],
        bb[2],
        bb[3],
    ]
}

fn initial_program_buffer(header: usize, rect_h: u32, samples: usize) -> Vec<f32> {
    let slack = (rect_h as usize)
        .min(128)
        .saturating_mul(samples.saturating_mul(12));
    let mut data = Vec::with_capacity(header.saturating_add(slack).min(MAX_FLOATS));
    data.resize(header, 0.);
    data
}

impl AreaProgram {
    /// Compile an axis-aligned rectangle directly into a caller-provided
    /// 28-float buffer with zero heap allocations, reusing the exact clipping
    /// and endpoint encoding of [`AreaProgram::compile`].
    pub fn compile_rectangle_into(
        contours: &[Contour],
        limit: Rect,
        out: &mut [f32; 28],
    ) -> Result<RectangleCompile, String> {
        let rect = clipped_rect(contours, limit)?;
        if rect.empty() {
            return Ok(RectangleCompile::Empty);
        }
        let Some(bounds) = coverage::rectangle(contours) else {
            return Ok(RectangleCompile::NotRectangle);
        };
        *out = encode_rectangle_words(bounds, rect, 1.);
        Ok(RectangleCompile::Encoded(rect))
    }

    pub fn compile_crop(
        contours: &[Contour],
        rect: Rect,
        even_odd: bool,
        samples: bool,
    ) -> Result<Self, String> {
        Self::compile_crop_with(
            &mut raster::RasterWorkspace::default(),
            contours,
            rect,
            even_odd,
            samples,
        )
    }

    pub fn compile_crop_with(
        workspace: &mut raster::RasterWorkspace,
        contours: &[Contour],
        rect: Rect,
        even_odd: bool,
        samples: bool,
    ) -> Result<Self, String> {
        validate_points(contours)?;
        clip_bounds(rect, rect)?;
        let program = if samples {
            Self::samples_at_rect_with(workspace, contours, rect, even_odd)?
        } else {
            Self::area_at_rect_with(workspace, contours, rect, even_odd)?
        };
        Ok(compact_interval_program(
            program.rect,
            program.data,
            if samples { 4 } else { 8 },
        ))
    }
    /// Four correlated coverage samples, sharing the CPU's continuous f64
    /// crossing positions. GPU consumers classify each requested sample.
    pub fn compile_samples(
        contours: &[Contour],
        limit: Rect,
        even_odd: bool,
    ) -> Result<Self, String> {
        let rect = clipped_rect(contours, limit)?;
        Self::samples_at_rect_with(
            &mut raster::RasterWorkspace::default(),
            contours,
            rect,
            even_odd,
        )
    }
    #[cfg(test)]
    fn samples_at_rect(contours: &[Contour], rect: Rect, even_odd: bool) -> Result<Self, String> {
        Self::samples_at_rect_with(
            &mut raster::RasterWorkspace::default(),
            contours,
            rect,
            even_odd,
        )
    }
    #[cfg(test)]
    fn area_at_rect(contours: &[Contour], rect: Rect, even_odd: bool) -> Result<Self, String> {
        Self::area_at_rect_with(
            &mut raster::RasterWorkspace::default(),
            contours,
            rect,
            even_odd,
        )
    }
    fn samples_at_rect_with(
        workspace: &mut raster::RasterWorkspace,
        contours: &[Contour],
        rect: Rect,
        even_odd: bool,
    ) -> Result<Self, String> {
        if rect.empty() {
            return Ok(Self {
                rect,
                data: vec![2., 0., 0., 0.],
            });
        }
        if let Some(bounds) = coverage::rectangle(contours) {
            return Ok(Self {
                rect,
                data: encode_rectangle_words(bounds, rect, 4.).to_vec(),
            });
        }
        let header = interval_header(rect.h, 4)?;
        let mut data = initial_program_buffer(header, rect.h, 4);
        data[..4].copy_from_slice(&[3., 1., rect.w as f32, rect.h as f32]);
        let complete = raster::visit_sample_spans_with(
            workspace,
            contours,
            rect,
            even_odd,
            None,
            |row, left, right| {
                let left = left.max(f64::from(rect.x));
                let right = right.min(f64::from(rect.right()));
                if right <= left {
                    return true;
                }
                if data.len() + 12 > MAX_FLOATS {
                    return false;
                }
                let header = 4 + row as usize * 4;
                if data[header + 1] == 0. {
                    data[header] = (data.len() / 4) as f32;
                }
                data[header + 1] += 1.;
                if data[header + 1] == 1. && sample_row_full(rect, left, right) {
                    data[header + 2] = 1.;
                }
                let (l, lu, lb) = endpoint(left, rect.x);
                let (r, ru, rb) = endpoint(right, rect.x);
                data.extend_from_slice(&[
                    l, r, lu, ru, lb[0], lb[1], lb[2], lb[3], rb[0], rb[1], rb[2], rb[3],
                ]);
                true
            },
        )?;
        if !complete {
            crate::render_cancellation::checkpoint()?;
            return Err("Sample interval program budget exceeded".into());
        }
        Ok(Self { rect, data })
    }
    pub fn compile(contours: &[Contour], limit: Rect, even_odd: bool) -> Result<Self, String> {
        let rect = clipped_rect(contours, limit)?;
        Self::area_at_rect_with(
            &mut raster::RasterWorkspace::default(),
            contours,
            rect,
            even_odd,
        )
    }
    fn area_at_rect_with(
        workspace: &mut raster::RasterWorkspace,
        contours: &[Contour],
        rect: Rect,
        even_odd: bool,
    ) -> Result<Self, String> {
        if rect.empty() {
            return Ok(Self {
                rect,
                data: vec![2., 0., 0., 0.],
            });
        }
        if let Some(bounds) = coverage::rectangle(contours) {
            return Ok(Self {
                rect,
                data: encode_rectangle_words(bounds, rect, 1.).to_vec(),
            });
        }
        let header = interval_header(rect.h, 8)?;
        let mut data = initial_program_buffer(header, rect.h, 8);
        data[..4].copy_from_slice(&[0., 1., rect.w as f32, rect.h as f32]);
        let complete =
            raster::visit_spans_with(workspace, contours, rect, even_odd, |row, left, right| {
                if data.len() + 12 > MAX_FLOATS {
                    return false;
                }
                let header = 4 + row as usize * 4;
                if data[header + 1] == 0. {
                    data[header] = (data.len() / 4) as f32;
                }
                data[header + 1] += 1.;
                let (l, lu, lb) = endpoint(left, rect.x);
                let (r, ru, rb) = endpoint(right, rect.x);
                data.extend_from_slice(&[
                    l, r, lu, ru, lb[0], lb[1], lb[2], lb[3], rb[0], rb[1], rb[2], rb[3],
                ]);
                true
            })?;
        if !complete {
            crate::render_cancellation::checkpoint()?;
            return Err("Analytic scanline interval budget exceeded".into());
        }
        Ok(Self { rect, data })
    }
}

#[cfg(test)]
mod work_budget_tests {
    use super::*;
    use crate::math::Point;
    fn check_scanline_work(cs: &[Contour], rect: Rect, samples: u32) -> Result<(), String> {
        raster::check_work(cs, rect, samples, 8_000_000)
    }
    use crate::raster::check_work as check_scanline_work_limit;

    #[test]
    fn degenerate_retraced_edges_cannot_bypass_scanline_work_budget() {
        let contour = Contour {
            points: (0..512)
                .map(|i| Point::new(5., if i % 2 == 0 { 0. } else { 4096. }))
                .collect(),
            closed: true,
        };
        assert!(
            AreaProgram::compile(&[contour.clone()], Rect::new(0, 0, 16, 4096), false).is_err()
        );
        assert!(
            AreaProgram::compile_samples(&[contour], Rect::new(0, 0, 16, 4096), false).is_err()
        );
        let boundary = Contour {
            points: (0..1000)
                .map(|i| Point::new(5., if i % 2 == 0 { 0. } else { 1001. }))
                .collect(),
            closed: true,
        };
        assert!(check_scanline_work(&[boundary.clone()], Rect::new(0, 0, 16, 1000), 8).is_ok());
        assert!(check_scanline_work(&[boundary], Rect::new(0, 0, 16, 1001), 8).is_err());
        let typical = Contour {
            points: (0..64)
                .map(|i| {
                    let angle = i as f64 * std::f64::consts::TAU / 64.;
                    let radius = if i % 2 == 0 { 20. } else { 10. };
                    Point::new(32. + radius * angle.cos(), 32. + radius * angle.sin())
                })
                .collect(),
            closed: true,
        };
        assert!(
            AreaProgram::compile(&[typical.clone()], Rect::new(0, 0, 64, 64), false)
                .expect("ordinary complex contour remains supported")
                .data
                .len()
                > 4
        );
        assert!(
            AreaProgram::compile_samples(&[typical], Rect::new(0, 0, 64, 64), true)
                .expect("ordinary sampled contour remains supported")
                .data
                .len()
                > 4
        );
        let small = Contour {
            points: vec![Point::new(1., 0.), Point::new(1., 8.), Point::new(1., 0.)],
            closed: true,
        };
        assert!(AreaProgram::compile(&[small], Rect::new(0, 0, 16, 16), false).is_ok());
    }

    #[test]
    fn tiny_edges_are_budgeted_for_the_actual_four_sample_scan() {
        let sy = crate::sampling::SAMPLE_OFFSETS[0].1;
        let epsilon = 2.0_f64.powi(-50);
        let contour = Contour {
            points: vec![
                Point::new(1., sy - epsilon),
                Point::new(2., sy + epsilon),
                Point::new(3., sy - epsilon),
            ],
            closed: true,
        };
        let rect = Rect::new(0, 0, 4, 1);
        let mut spans = Vec::new();
        assert!(
            raster::visit_sample_spans(&[contour.clone()], rect, false, None, |row, l, r| {
                spans.push((row, l, r));
                true
            })
            .unwrap()
        );
        assert_eq!(spans, vec![(0, 1.5, 2.5)]);
        // Two sub-epsilon edges really cross the sample. A zero-visit budget
        // must reject them, although the eight-sample raster skips such edges.
        assert!(check_scanline_work_limit(&[contour.clone()], rect, 4, 0).is_err());
        assert!(check_scanline_work_limit(&[contour.clone()], rect, 8, 0).is_ok());
        let program = AreaProgram::compile_samples(&[contour], rect, false).unwrap();
        let base = program.data[4] as usize * 4;
        let remainder = |offset| {
            let bits = (0..4).fold(0_u64, |bits, i| {
                bits | ((program.data[offset + i] as u64) << (16 * i))
            });
            f64::from_bits(bits)
        };
        // Packed f32 words preserve binary64 crossing remainders, not rounded
        // f32 edge coordinates. Compare with the actual scanner above.
        let left = f64::from(program.rect.x)
            + f64::from(program.data[base])
            + f64::from(program.data[base + 2])
            + remainder(base + 4);
        let right = f64::from(program.rect.x)
            + f64::from(program.data[base + 1])
            + f64::from(program.data[base + 3])
            + remainder(base + 8);
        assert_eq!((left, right), (spans[0].1, spans[0].2));
    }

    #[test]
    fn public_compile_checks_limit_arithmetic_and_disjoint_extremes() {
        let contours = [Contour {
            points: vec![
                Point::new(10., 0.),
                Point::new(12., 0.),
                Point::new(11., 2.),
            ],
            closed: true,
        }];
        assert!(interval_header(u32::MAX, 8).is_err());
        assert!(interval_header(u32::MAX, 4).is_err());
        assert_eq!(interval_header(1, 8).unwrap(), 36);
        for compile in [AreaProgram::compile, AreaProgram::compile_samples] {
            for limit in [
                Rect::new(i32::MAX, 0, 1, 1),
                Rect::new(0, i32::MAX, 1, 1),
                Rect::new(0, 0, u32::MAX, 1),
            ] {
                let result = std::panic::catch_unwind(|| compile(&contours, limit, false));
                assert!(result.is_ok(), "invalid public limit must not panic");
                assert!(result.unwrap().is_err());
            }
            for x in [i32::MIN, i32::MAX - 1] {
                let result =
                    std::panic::catch_unwind(|| compile(&contours, Rect::new(x, 0, 1, 1), false));
                assert!(
                    result.is_ok(),
                    "disjoint valid limit must not overflow subtraction"
                );
                assert!(result.unwrap().unwrap().rect.empty());
            }
            assert!(
                !compile(&contours, Rect::new(0, 0, 16, 16), false)
                    .unwrap()
                    .rect
                    .empty()
            );
        }
    }

    #[test]
    fn finite_edges_with_overflowing_interpolation_fail_closed() {
        for points in [
            vec![
                Point::new(-1e308, 0.),
                Point::new(1e308, 1.),
                Point::new(0., 2.),
            ],
            vec![
                Point::new(0., -1e308),
                Point::new(1., 1e308),
                Point::new(2., 0.),
            ],
            vec![
                Point::new(0., -1e200),
                Point::new(1e200, 1e200),
                Point::new(0., 2.),
            ],
        ] {
            assert!(points.iter().all(|p| p.finite()));
            let contours = [Contour {
                points,
                closed: true,
            }];
            assert!(AreaProgram::compile(&contours, Rect::new(0, 0, 16, 2), false).is_err());
            assert!(
                AreaProgram::compile_samples(&contours, Rect::new(0, 0, 16, 2), false).is_err()
            );
        }
        // Huge axis-aligned rectangles do not interpolate edges; clipping
        // them to a small valid viewport remains a safe supported fast path.
        let rectangle = [Contour {
            points: vec![
                Point::new(-1e308, -1e308),
                Point::new(1e308, -1e308),
                Point::new(1e308, 1e308),
                Point::new(-1e308, 1e308),
            ],
            closed: true,
        }];
        for compile in [AreaProgram::compile, AreaProgram::compile_samples] {
            let result = compile(&rectangle, Rect::new(0, 0, 16, 16), false).unwrap();
            assert!(result.data.iter().all(|x| x.is_finite()));
        }
    }

    #[test]
    fn full_row_marker_is_conservative() {
        let rect = Rect::new(10, 20, 4, 3);
        assert!(sample_row_full(rect, 10.125, 13.875));
        assert!(!sample_row_full(
            rect,
            f64::from_bits(10.125_f64.to_bits() + 1),
            13.875
        ));
        assert!(!sample_row_full(
            rect,
            10.125,
            f64::from_bits(13.875_f64.to_bits() - 1)
        ));

        let covering = Contour {
            points: vec![
                Point::new(-10., -10.),
                Point::new(20., -10.),
                Point::new(20., 20.),
                Point::new(5., 30.),
                Point::new(-10., 20.),
            ],
            closed: true,
        };
        let program =
            AreaProgram::compile_samples(&[covering], Rect::new(0, 0, 10, 10), false).unwrap();
        assert!(
            program
                .data
                .chunks_exact(4)
                .skip(1)
                .any(|record| record[2] == 1.)
        );
        assert!(
            program
                .data
                .chunks_exact(4)
                .skip(1)
                .any(|record| record[2] == 0.)
        );

        let partial = Contour {
            points: vec![Point::new(0., 0.), Point::new(10., 0.), Point::new(0., 10.)],
            closed: true,
        };
        let program =
            AreaProgram::compile_samples(&[partial], Rect::new(0, 0, 10, 10), false).unwrap();
        assert!(
            program
                .data
                .chunks_exact(4)
                .skip(1)
                .any(|record| record[2] == 0.)
        );
    }

    #[test]
    fn nonfinite_contours_are_rejected_before_geometry_conversion() {
        for invalid in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let contour = Contour {
                points: vec![
                    Point::new(0., 0.),
                    Point::new(invalid, 1.),
                    Point::new(2., 2.),
                ],
                closed: true,
            };
            assert!(
                AreaProgram::compile(&[contour.clone()], Rect::new(0, 0, 16, 16), false).is_err()
            );
            assert!(
                AreaProgram::compile_samples(&[contour], Rect::new(0, 0, 16, 16), false).is_err()
            );
        }
    }

    fn decode_subrow_bits(
        program: &AreaProgram,
        samples: u32,
        world_y: i32,
        subrow: u32,
    ) -> Option<(u32, Vec<u32>)> {
        if program.rect.empty() || program.data.len() < 4 || program.data[0] == 2. {
            return None;
        }
        if world_y < program.rect.y || world_y >= program.rect.bottom() {
            return None;
        }
        let local_y = (world_y - program.rect.y) as usize;
        let hdr = 4 + (local_y * samples as usize + subrow as usize) * 4;
        let count = program.data[hdr + 1] as usize;
        if count == 0 {
            return None;
        }
        let first = program.data[hdr] as usize * 4;
        let header_end = 4 + program.rect.h as usize * samples as usize * 4;
        assert!(first >= header_end, "span offset must follow header");
        assert!(
            first + count * 12 <= program.data.len(),
            "span slice in bounds"
        );
        let full_flag = program.data[hdr + 2].to_bits();
        let bits = program.data[first..first + count * 12]
            .iter()
            .map(|v| v.to_bits())
            .collect();
        Some((full_flag, bits))
    }

    #[test]
    fn compile_crop_trims_empty_rows_and_preserves_bit_exact_spans() {
        // Non-rectangular polygon with padded empty rows above and below.
        let contours = [Contour {
            points: vec![
                Point::new(4.25, 6.5),
                Point::new(26.75, 8.125),
                Point::new(21.5, 20.375),
                Point::new(7.125, 18.25),
            ],
            closed: true,
        }];
        let crop = Rect::new(0, 0, 32, 32);
        for samples in [false, true] {
            let count = if samples { 4 } else { 8 };
            for even_odd in [false, true] {
                let raw = if samples {
                    AreaProgram::samples_at_rect(&contours, crop, even_odd).unwrap()
                } else {
                    AreaProgram::area_at_rect(&contours, crop, even_odd).unwrap()
                };
                let compact =
                    AreaProgram::compile_crop(&contours, crop, even_odd, samples).unwrap();
                assert!(compact.rect.y > crop.y, "leading empty rows should trim");
                assert!(compact.rect.h < crop.h, "trailing empty rows should trim");
                assert_eq!(compact.rect.x, crop.x);
                assert_eq!(compact.rect.w, crop.w);
                assert_eq!(compact.data[2], compact.rect.w as f32);
                assert_eq!(compact.data[3], compact.rect.h as f32);
                assert!(compact.data.len() < raw.data.len());
                for y in crop.y..crop.bottom() {
                    for s in 0..count {
                        assert_eq!(
                            decode_subrow_bits(&compact, count, y, s),
                            decode_subrow_bits(&raw, count, y, s),
                            "mismatch at y={y} s={s} samples={samples} even_odd={even_odd}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn compile_crop_deduplicates_consecutive_identical_subrows_preserving_bit_exact_spans() {
        // L-shaped polygon (not an axis-aligned rectangle) with long vertical shafts
        // whose consecutive sub-rows produce bit-identical interval slices.
        let contours = [Contour {
            points: vec![
                Point::new(2.3, 0.),
                Point::new(10.7, 0.),
                Point::new(10.7, 12.),
                Point::new(18.4, 12.),
                Point::new(18.4, 24.),
                Point::new(2.3, 24.),
            ],
            closed: true,
        }];
        let crop = Rect::new(0, 0, 24, 24);
        for samples in [false, true] {
            let count = if samples { 4 } else { 8 };
            let raw = if samples {
                AreaProgram::samples_at_rect(&contours, crop, false).unwrap()
            } else {
                AreaProgram::area_at_rect(&contours, crop, false).unwrap()
            };
            let compact = AreaProgram::compile_crop(&contours, crop, false, samples).unwrap();
            assert_eq!(compact.rect, crop, "no empty rows to trim");
            assert!(
                compact.data.len() < raw.data.len(),
                "consecutive identical sub-rows should share span storage"
            );
            // Adjacent identical sub-rows point at the exact same span block.
            assert_eq!(compact.data[4], compact.data[8]);
            for y in crop.y..crop.bottom() {
                for s in 0..count {
                    assert_eq!(
                        decode_subrow_bits(&compact, count, y, s),
                        decode_subrow_bits(&raw, count, y, s),
                        "mismatch at y={y} s={s} samples={samples}"
                    );
                }
            }
        }
    }

    #[test]
    fn compact_multi_span_rows_preserve_gaps_phase_and_signed_remainders() {
        for i in 0..16 {
            let dx = i as f64 / 23.0;
            let polygons = [0., 7., 15.].map(|x| Contour {
                closed: true,
                points: [(0., 0.), (4., 0.), (4., 6.), (2., 7.), (3., 10.), (0., 10.)]
                    .map(|(u, v)| Point::new(x + u - 0.125 + dx, v + dx))
                    .to_vec(),
            });
            let clip = Rect::new(-2, -3, 26, 16);
            for even_odd in [true, false] {
                let raw = AreaProgram::area_at_rect(&polygons, clip, even_odd).unwrap();
                let compact = AreaProgram::compile_crop(&polygons, clip, even_odd, false).unwrap();
                for y in clip.y..clip.bottom() {
                    for sub in 0..8 {
                        assert_eq!(
                            decode_subrow_bits(&raw, 8, y, sub),
                            decode_subrow_bits(&compact, 8, y, sub)
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn compile_crop_collapses_empty_intervals_and_preserves_budget_rejection() {
        // Disjoint triangle produces zero spans inside crop and collapses to kind=2.
        let disjoint = [Contour {
            points: vec![
                Point::new(40., 40.),
                Point::new(45., 40.),
                Point::new(42., 45.),
            ],
            closed: true,
        }];
        for samples in [false, true] {
            let compact =
                AreaProgram::compile_crop(&disjoint, Rect::new(0, 0, 16, 16), false, samples)
                    .unwrap();
            assert!(compact.rect.empty());
            assert_eq!(compact.data, vec![2., 0., 0., 0.]);
        }
        // Compaction runs strictly after per-path scanline work and MAX_FLOATS admission.
        let retraced = [Contour {
            points: (0..512)
                .map(|i| Point::new(5., if i % 2 == 0 { 0. } else { 4096. }))
                .collect(),
            closed: true,
        }];
        for samples in [false, true] {
            assert!(
                AreaProgram::compile_crop(&retraced, Rect::new(0, 0, 16, 4096), false, samples)
                    .is_err()
            );
        }
    }
}

#[cfg(test)]
mod display_fallback_tests {
    use super::*;
    use crate::math::Point;
    /// A display-only analytic path with a bounded four-sample fallback: the
    /// eight-row program is over budget while the four-sample program (the
    /// export-profile layout) fits the same admission limit.
    #[test]
    fn dense_combs_exceed_the_eight_row_interval_budget_but_fit_four_samples() {
        let contours: Vec<Contour> = (0..110)
            .map(|i| Contour {
                points: vec![
                    Point::new(f64::from(i * 3), 0.),
                    Point::new(f64::from(i * 3 + 2), 0.),
                    Point::new(f64::from(i * 3 + 2), 200.),
                    Point::new(f64::from(i * 3), 200.),
                ],
                closed: true,
            })
            .collect();
        let rect = Rect::new(0, 0, 330, 200);
        assert_eq!(
            AreaProgram::compile_crop(&contours, rect, false, false)
                .map(|_| ())
                .unwrap_err(),
            "Analytic scanline interval budget exceeded"
        );
        let sampled = AreaProgram::compile_crop(&contours, rect, false, true).unwrap();
        assert_eq!(sampled.data[0], 3.);
        assert!(sampled.data.len() <= MAX_FLOATS);
    }
}
