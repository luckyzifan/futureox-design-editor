//! Certified binary64 intervals for an exact tent's linear interior. All final
//! acceptance is binary32 bit equality; uncertain pixels use RationalKernel.
//! TwoSum tracks the rounding discarded by each compensated prefix update.
use crate::{
    blend::{Pixel, Surface},
    math::Rect,
    rational_filter::{Q64Prefix, RationalKernel, round_certified_dyadic},
};
#[derive(Clone, Copy, Default)]
struct Prefix {
    hi: f64,
    lo: f64,
    error: f64,
}
fn two_sum(a: f64, b: f64) -> (f64, f64) {
    let s = a + b;
    let v = s - a;
    (s, (a - (s - v)) + (b - v))
}
// TAOCP 4.2.2 / Dekker FastTwoSum: exact when |a| >= |b| (or a == 0).
fn fast_two_sum(a: f64, b: f64) -> (f64, f64) {
    let s = a + b;
    (s, b - (s - a))
}
impl Prefix {
    fn add(mut self, value: f64) -> Self {
        let (s, e) = two_sum(self.hi, value);
        let (t, f) = two_sum(self.lo, e);
        // Because (self.hi, self.lo) is non-overlapping, Sterbenz's lemma
        // guarantees either s == 0 or |s| >= |t| here.
        let (hi, lo) = fast_two_sum(s, t);
        self.hi = hi;
        self.lo = lo;
        self.error = (self.error + f.abs()).next_up();
        self
    }
    fn difference(self, other: Self) -> Interval {
        let mut d = self.add(-other.hi).add(-other.lo);
        d.error = (d.error + other.error).next_up();
        Interval::point(d.hi)
            .plus(Interval::point(d.lo))
            .plus(Interval {
                lo: -d.error,
                hi: d.error,
            })
    }
}
#[derive(Clone, Copy)]
struct Interval {
    lo: f64,
    hi: f64,
}
impl Interval {
    fn point(v: f64) -> Self {
        Self { lo: v, hi: v }
    }
    fn plus(self, b: Self) -> Self {
        Self {
            lo: (self.lo + b.lo).next_down(),
            hi: (self.hi + b.hi).next_up(),
        }
    }
    fn minus(self, b: Self) -> Self {
        self.plus(Self {
            lo: -b.hi,
            hi: -b.lo,
        })
    }
    fn times(self, b: Self) -> Self {
        if self.lo >= 0. && b.lo >= 0. {
            return Self {
                lo: (self.lo * b.lo).next_down(),
                hi: (self.hi * b.hi).next_up(),
            };
        }
        if b.lo >= 0. {
            return Self {
                lo: (self.lo * if self.lo >= 0. { b.lo } else { b.hi }).next_down(),
                hi: (self.hi * if self.hi >= 0. { b.hi } else { b.lo }).next_up(),
            };
        }
        if self.lo >= 0. {
            return Self {
                lo: (b.lo * if b.lo >= 0. { self.lo } else { self.hi }).next_down(),
                hi: (b.hi * if b.hi >= 0. { self.hi } else { self.lo }).next_up(),
            };
        }
        let p = [
            self.lo * b.lo,
            self.lo * b.hi,
            self.hi * b.lo,
            self.hi * b.hi,
        ];
        Self {
            lo: p.into_iter().fold(f64::INFINITY, f64::min).next_down(),
            hi: p.into_iter().fold(f64::NEG_INFINITY, f64::max).next_up(),
        }
    }
    fn over(self, b: Self) -> Self {
        debug_assert!(b.lo > 0.);
        Self {
            lo: (self.lo / if self.lo >= 0. { b.hi } else { b.lo }).next_down(),
            hi: (self.hi / if self.hi >= 0. { b.lo } else { b.hi }).next_up(),
        }
    }
    fn rounded(self) -> Option<f32> {
        let lo = self.lo as f32;
        let hi = self.hi as f32;
        (self.lo.is_finite() && self.hi.is_finite() && lo.to_bits() == hi.to_bits()).then_some(lo)
    }
}
/// Consumes `current` instead of cloning it again. Shadow admission keeps one
/// live source plus the pass output.
pub fn blur_owned(
    mut current: Surface,
    radius: f64,
    clamp_edges: bool,
    kernel: &RationalKernel,
) -> Result<Surface, String> {
    if !radius.is_finite() || radius <= 0. {
        return Err("Exact blur radius must be positive and finite".into());
    }
    if current.rect.empty() {
        return Ok(current);
    }
    // Transparent-boundary shadows are the wide export. The Q64 line prefix is
    // the same enclosure as the GPU certificate: accepted pixels are exact
    // binary32, and a declined pixel still uses RationalKernel::convolve.
    // Clamped edges keep the general evaluator so their repeated border
    // samples stay on the path already compared with direct convolution.
    if !clamp_edges {
        if let Some(plan) = kernel.q64_prefix(radius) {
            return blur_q64_prefix(current, kernel, &plan);
        }
    }
    let reach = kernel.reach() as i32;
    let interior = (radius.floor() as i32 - 1).max(0);
    let one = Interval::point(1.);
    let r = Interval::point(radius);
    let square = r.times(r);
    let (center, boundary): (Interval, Vec<(i32, Interval)>) = if radius <= 1. {
        let center = one.minus(r.over(Interval::point(3.)));
        let boundary = (1..=reach)
            .map(|d| {
                let weight = if d == 1 {
                    r.over(Interval::point(6.))
                } else {
                    Interval::point(0.)
                };
                (d, weight)
            })
            .collect();
        (center, boundary)
    } else {
        let center = r.minus(one.over(Interval::point(3.))).over(square);
        let boundary = (interior + 1..=reach)
            .map(|d| {
                let a = r.plus(one).minus(Interval::point(f64::from(d)));
                let a = Interval {
                    lo: a.lo.max(0.),
                    hi: a.hi.max(0.),
                };
                let b = r.minus(Interval::point(f64::from(d)));
                let b = Interval {
                    lo: b.lo.max(0.),
                    hi: b.hi.max(0.),
                };
                (
                    d,
                    a.times(a)
                        .times(a)
                        .minus(b.times(b).times(b).times(Interval::point(2.)))
                        .over(square.times(Interval::point(6.))),
                )
            })
            .collect();
        (center, boundary)
    };
    let _taps = current.reserve_scratch::<f32>((reach * 2 + 1) as usize)?;
    let mut taps = vec![0.; (reach * 2 + 1) as usize];
    for horizontal in [true, false] {
        let Rect { x, y, w, h } = current.rect;
        let (lines, len) = if horizontal {
            (h as i32, w as i32)
        } else {
            (w as i32, h as i32)
        };
        // Clamp extension is explicit geometry, only O(line + radius) metadata.
        let pad = if clamp_edges { reach } else { 0 };
        let start = -pad;
        let end = len + pad;
        let _prefix = current.reserve_scratch::<[Prefix; 4]>((end - start + 1) as usize * 2)?;
        let mut sums = vec![[Prefix::default(); 4]; (end - start + 1) as usize];
        let mut moments = sums.clone();
        let mut left_samples = vec![Pixel::default(); boundary.len()];
        let mut right_samples = vec![Pixel::default(); boundary.len()];
        let mut out = current.new_like(current.rect)?;
        for line in 0..lines {
            crate::render_cancellation::checkpoint()?;
            let sample = |at: i32| {
                let at = if clamp_edges {
                    at.clamp(0, len - 1)
                } else {
                    at
                };
                if horizontal {
                    current.at(x + at, y + line)
                } else {
                    current.at(x + line, y + at)
                }
            };
            for at in start..end {
                let v = sample(at);
                let i = (at - start) as usize;
                for c in 0..4 {
                    sums[i + 1][c] = sums[i][c].add(f64::from(v.0[c]));
                    moments[i + 1][c] = moments[i][c].add(f64::from(v.0[c]) * f64::from(at));
                }
            }
            for at in 0..len {
                let lo = (at - interior).max(start);
                let hi = (at + interior + 1).min(end);
                let mid = (at - start) as usize;
                let center_sample = sample(at);
                let coordinate = Interval::point(f64::from(at));
                for ((left, right), &(d, _)) in left_samples
                    .iter_mut()
                    .zip(&mut right_samples)
                    .zip(&boundary)
                {
                    *left = sample(at - d);
                    *right = sample(at + d);
                }
                let mut output = [0.; 4];
                for c in 0..4 {
                    let mut value = Interval::point(f64::from(center_sample.0[c])).times(center);
                    if interior > 0 {
                        let ls = sums[mid][c].difference(sums[(lo - start) as usize][c]);
                        let lm = moments[mid][c].difference(moments[(lo - start) as usize][c]);
                        let rs = sums[(hi - start) as usize][c].difference(sums[mid + 1][c]);
                        let rm = moments[(hi - start) as usize][c].difference(moments[mid + 1][c]);
                        value = value.plus(
                            r.minus(coordinate)
                                .times(ls)
                                .plus(lm)
                                .plus(r.plus(coordinate).times(rs))
                                .minus(rm)
                                .over(square),
                        );
                    }
                    for ((left, right), &(_, weight)) in
                        left_samples.iter().zip(&right_samples).zip(&boundary)
                    {
                        value = value.plus(
                            Interval::point(f64::from(left.0[c]))
                                .plus(Interval::point(f64::from(right.0[c])))
                                .times(weight),
                        );
                    }
                    output[c] = if let Some(value) = value.rounded() {
                        value
                    } else {
                        for (i, v) in taps.iter_mut().enumerate() {
                            *v = sample(at + i as i32 - reach).0[c];
                        }
                        kernel.convolve(&taps)?
                    };
                }
                let index = if horizontal {
                    line as usize * w as usize + at as usize
                } else {
                    at as usize * w as usize + line as usize
                };
                out.pixels[index] = Pixel(output);
            }
        }
        current = out;
    }
    Ok(current)
}

struct ChannelScratch {
    values: Vec<i128>,
    sums: Vec<i128>,
    moments: Vec<i128>,
    first_nonzero: usize,
    last_nonzero: usize,
}

#[derive(Clone, Copy)]
struct ChannelPlan {
    mode: ChannelMode,
    minimum: u32,
    span: u32,
}

#[derive(Clone, Copy)]
enum ChannelMode {
    Constant(f32),
    Slow,
    Prefix,
}

fn scaled_sample(value: f32, minimum: u32) -> i128 {
    let bits = value.to_bits();
    let exponent = (bits >> 23) & 255;
    let mantissa = (bits & 0x7f_ffff) | if exponent == 0 { 0 } else { 0x80_0000 };
    if mantissa == 0 {
        return 0;
    }
    let magnitude = i128::from(mantissa) << (exponent.max(1) - minimum);
    if bits >> 31 == 0 {
        magnitude
    } else {
        -magnitude
    }
}

fn prepare_channel(
    line: &[Pixel],
    channel: usize,
    bound: u32,
    scratch: &mut ChannelScratch,
) -> ChannelPlan {
    scratch.values.clear();
    scratch.sums.clear();
    scratch.moments.clear();
    scratch.first_nonzero = usize::MAX;
    scratch.last_nonzero = usize::MAX;
    let mut minimum = 255u32;
    let mut maximum = 0u32;
    let mut first = None;
    let mut uniform = true;
    for (index, pixel) in line.iter().enumerate() {
        let bits = pixel.0[channel].to_bits();
        if !pixel.0[channel].is_finite() {
            return ChannelPlan {
                mode: ChannelMode::Slow,
                minimum: 0,
                span: 0,
            };
        }
        if first.is_none() {
            first = Some(bits);
        } else if first != Some(bits) {
            uniform = false;
        }
        if bits & 0x7fff_ffff != 0 {
            let exponent = ((bits >> 23) & 255).max(1);
            minimum = minimum.min(exponent);
            maximum = maximum.max(exponent);
            if scratch.first_nonzero == usize::MAX {
                scratch.first_nonzero = index;
            }
            scratch.last_nonzero = index;
        }
    }
    // Outside this line is transparent. A line of zeros stays zero. Any other
    // constant still changes at the border, so it has to be filtered.
    if uniform && f32::from_bits(first.unwrap_or(0)) == 0. {
        return ChannelPlan {
            mode: ChannelMode::Constant(0.),
            minimum: 0,
            span: 0,
        };
    }
    if maximum == 0 {
        return ChannelPlan {
            mode: ChannelMode::Slow,
            minimum: 0,
            span: 0,
        };
    }
    let span = maximum - minimum;
    if span > 40 || 24 + span + bound > 123 {
        return ChannelPlan {
            mode: ChannelMode::Slow,
            minimum,
            span,
        };
    }
    scratch.values.reserve(line.len());
    scratch.sums.resize(line.len() + 1, 0);
    scratch.moments.resize(line.len() + 1, 0);
    let mut alive = true;
    for (index, pixel) in line.iter().enumerate() {
        let value = scaled_sample(pixel.0[channel], minimum);
        scratch.values.push(value);
        let Some(sum) = scratch.sums[index].checked_add(value) else {
            alive = false;
            break;
        };
        let Some(product) = value.checked_mul(index as i128) else {
            alive = false;
            break;
        };
        let Some(moment) = scratch.moments[index].checked_add(product) else {
            alive = false;
            break;
        };
        scratch.sums[index + 1] = sum;
        scratch.moments[index + 1] = moment;
    }
    if !alive {
        return ChannelPlan {
            mode: ChannelMode::Slow,
            minimum,
            span,
        };
    }
    ChannelPlan {
        mode: ChannelMode::Prefix,
        minimum,
        span,
    }
}

fn prefix_bits(
    scratch: &ChannelScratch,
    x: usize,
    plan: &Q64Prefix,
    minimum: u32,
    error: Option<i128>,
) -> Option<u32> {
    let reach = plan.weights.len() - 1;
    let interior = plan.interior;
    let lo = x.saturating_sub(interior);
    let hi = (x + interior + 1).min(scratch.values.len());
    let left = scratch.sums[x].checked_sub(scratch.sums[lo])?;
    let right = scratch.sums[hi].checked_sub(scratch.sums[x + 1])?;
    let left_moment = scratch.moments[x].checked_sub(scratch.moments[lo])?;
    let right_moment = scratch.moments[hi].checked_sub(scratch.moments[x + 1])?;
    let distances = left
        .checked_mul(x as i128)?
        .checked_sub(left_moment)?
        .checked_add(right_moment)?
        .checked_sub(right.checked_mul(x as i128)?)?;
    let mut numerator = scratch.values[x]
        .checked_mul(plan.center)?
        .checked_add(left.checked_add(right)?.checked_mul(plan.intercept)?)?
        .checked_sub(distances.checked_mul(plan.slope)?)?;
    for distance in interior + 1..=reach {
        let left_sample = x
            .checked_sub(distance)
            .and_then(|index| scratch.values.get(index).copied())
            .unwrap_or(0);
        let right_sample = scratch.values.get(x + distance).copied().unwrap_or(0);
        let weight = i128::try_from(*plan.weights.get(distance)?).ok()?;
        numerator =
            numerator.checked_add(left_sample.checked_add(right_sample)?.checked_mul(weight)?)?;
    }
    let error = error?;
    let quantum = minimum as i32 - 214;
    let low = round_certified_dyadic(numerator.checked_sub(error)?, quantum);
    let high = round_certified_dyadic(numerator.checked_add(error)?, quantum);
    (low == high && low & 0x7f80_0000 != 0x7f80_0000).then_some(low)
}

fn blur_q64_prefix(
    mut current: Surface,
    kernel: &RationalKernel,
    plan: &Q64Prefix,
) -> Result<Surface, String> {
    let reach = kernel.reach();
    let interior = plan.interior;
    let width = (interior * interior + 7 * interior + 1 + 2 * (reach - interior)) as i128;
    let _taps = current.reserve_scratch::<f32>(reach * 2 + 1)?;
    let mut taps = vec![0.; reach * 2 + 1];
    for horizontal in [true, false] {
        let Rect { x, y, w, h } = current.rect;
        let (lines, len) = if horizontal {
            (h as i32, w as i32)
        } else {
            (w as i32, h as i32)
        };
        let len_usize = len.max(0) as usize;
        let words = len_usize
            .checked_mul(3)
            .and_then(|n| n.checked_add(2))
            .and_then(|n| n.checked_mul(4))
            .ok_or("Q64 scratch size overflow")?;
        let _prefix = current.reserve_scratch::<i128>(words)?;
        let _line = current.reserve_scratch::<Pixel>(len_usize)?;
        // Exact capacities avoid an uncharged amortized growth across axes.
        // Their leases outlive all four channel buffers for this pass.
        let mut scratch: [ChannelScratch; 4] = std::array::from_fn(|_| ChannelScratch {
            values: Vec::with_capacity(len_usize),
            sums: Vec::with_capacity(len_usize + 1),
            moments: Vec::with_capacity(len_usize + 1),
            first_nonzero: usize::MAX,
            last_nonzero: usize::MAX,
        });
        let mut line = vec![Pixel::default(); len_usize];
        let mut out = current.new_like(current.rect)?;
        for line_index in 0..lines {
            crate::render_cancellation::checkpoint()?;
            // Consecutive scanlines of a mask often have the same coverage.
            // The input buffer still holds the preceding line. Compare the bits
            // before overwriting it, including signed zero and extended RGB.
            let mut repeated = line_index != 0;
            for (at, slot) in line.iter_mut().enumerate() {
                let pixel = if horizontal {
                    current.at(x + at as i32, y + line_index)
                } else {
                    current.at(x + line_index, y + at as i32)
                };
                if repeated && slot.0.map(f32::to_bits) != pixel.0.map(f32::to_bits) {
                    repeated = false;
                }
                *slot = pixel;
            }
            if repeated {
                let i = line_index as usize;
                if horizontal {
                    let start = i * len_usize;
                    out.pixels.copy_within(start - len_usize..start, start);
                } else {
                    for row in out.pixels.chunks_exact_mut(w as usize) {
                        row[i] = row[i - 1];
                    }
                }
                continue;
            }
            let plans = [
                prepare_channel(&line, 0, plan.bound, &mut scratch[0]),
                prepare_channel(&line, 1, plan.bound, &mut scratch[1]),
                prepare_channel(&line, 2, plan.bound, &mut scratch[2]),
                prepare_channel(&line, 3, plan.bound, &mut scratch[3]),
            ];
            // A zero-only window has exact rational result +0. Restrict this
            // shortcut to finite, fully prepared channels. Slow channels still
            // go through convolve, including its non-finite rejection.
            let support = scratch.each_ref().map(|channel| {
                let (first, last) = if channel.last_nonzero == usize::MAX {
                    (0, 0)
                } else {
                    (channel.first_nonzero, channel.last_nonzero)
                };
                first.saturating_sub(reach)..=last.saturating_add(reach)
            });
            let errors = plans.map(|channel| {
                (0xff_ffff_i128)
                    .checked_shl(channel.span)
                    .and_then(|value| value.checked_mul(width))
            });
            for at in 0..len_usize {
                let mut output = [0.; 4];
                for channel in 0..4 {
                    output[channel] = match plans[channel].mode {
                        ChannelMode::Constant(value) => value,
                        ChannelMode::Prefix if !support[channel].contains(&at) => 0.,
                        ChannelMode::Prefix => {
                            if let Some(bits) = prefix_bits(
                                &scratch[channel],
                                at,
                                plan,
                                plans[channel].minimum,
                                errors[channel],
                            ) {
                                f32::from_bits(bits)
                            } else {
                                for (index, tap) in taps.iter_mut().enumerate() {
                                    let sample_at = at as i32 + index as i32 - reach as i32;
                                    *tap = if sample_at < 0 || sample_at >= len {
                                        0.
                                    } else {
                                        line[sample_at as usize].0[channel]
                                    };
                                }
                                kernel.convolve(&taps)?
                            }
                        }
                        ChannelMode::Slow => {
                            for (index, tap) in taps.iter_mut().enumerate() {
                                let sample_at = at as i32 + index as i32 - reach as i32;
                                *tap = if sample_at < 0 || sample_at >= len {
                                    0.
                                } else {
                                    line[sample_at as usize].0[channel]
                                };
                            }
                            kernel.convolve(&taps)?
                        }
                    };
                }
                let index = if horizontal {
                    line_index as usize * w as usize + at
                } else {
                    at * w as usize + line_index as usize
                };
                out.pixels[index] = Pixel(output);
            }
        }
        current = out;
    }
    Ok(current)
}

#[cfg(test)]
mod q64_cpu_boundary_tests {
    use super::*;

    #[test]
    fn repeated_mask_lines_and_empty_windows_match_direct_convolution() {
        let radius = 32.25;
        let kernel = RationalKernel::tent(radius).unwrap();
        let reach = kernel.reach() as i32;
        let rect = Rect::new(-7, 3, 84, 9);
        let mut source = Surface::new(rect).unwrap();
        for y in 2..8 {
            for x in 39..45 {
                source.pixels[y * 84 + x] = Pixel([0.25, -0.5, 2., 1.]);
            }
        }
        source.pixels[5 * 84 + 42].0[0] = 0.25_f32.next_up();
        source.pixels[6 * 84 + 41].0[2] = -0.;
        let actual = blur_owned(source.try_clone().unwrap(), radius, false, &kernel).unwrap();
        let mut taps = vec![0.; 2 * reach as usize + 1];
        for horizontal in [true, false] {
            let mut out = source.new_like(rect).unwrap();
            for (index, result) in out.pixels.iter_mut().enumerate() {
                let x = rect.x + (index % 84) as i32;
                let y = rect.y + (index / 84) as i32;
                for channel in 0..4 {
                    for (tap, d) in taps.iter_mut().zip(-reach..=reach) {
                        *tap = if horizontal {
                            source.at(x + d, y)
                        } else {
                            source.at(x, y + d)
                        }
                        .0[channel];
                    }
                    result.0[channel] = kernel.convolve(&taps).unwrap();
                }
            }
            source = out;
        }
        for (a, b) in actual.pixels.iter().zip(&source.pixels) {
            assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
        }
    }

    #[test]
    fn nonzero_at_line_start_keeps_prefix_support_through_the_last_sample() {
        let radius = 32.25;
        let kernel = RationalKernel::tent(radius).unwrap();
        let reach = kernel.reach() as i32;
        let rect = Rect::new(0, 0, 40, 3);
        let mut source = Surface::new(rect).unwrap();
        source.pixels[0] = Pixel([0.5, -0.25, 0.75, 1.]);
        source.pixels[20] = Pixel([0.25, 0.5, 1., 1.]);
        source.pixels[2 * 40 + 39] = Pixel([-0.5, 0.25, 0.125, 1.]);
        let actual = blur_owned(source.try_clone().unwrap(), radius, false, &kernel).unwrap();
        let mut taps = vec![0.; 2 * reach as usize + 1];
        let mut expected = source.try_clone().unwrap();
        for horizontal in [true, false] {
            let mut out = expected.new_like(rect).unwrap();
            for (index, result) in out.pixels.iter_mut().enumerate() {
                let x = (index % 40) as i32;
                let y = (index / 40) as i32;
                for channel in 0..4 {
                    for (tap, d) in taps.iter_mut().zip(-reach..=reach) {
                        *tap = if horizontal {
                            expected.at(x + d, y)
                        } else {
                            expected.at(x, y + d)
                        }
                        .0[channel];
                    }
                    result.0[channel] = kernel.convolve(&taps).unwrap();
                }
            }
            expected = out;
        }
        for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
        }
    }

    #[test]
    fn nonfinite_channels_retain_the_rational_rejection() {
        for value in [f32::INFINITY, f32::NEG_INFINITY, f32::NAN] {
            let mut source = Surface::new(Rect::new(0, 0, 32, 3)).unwrap();
            source.pixels[48] = Pixel([value, 0., 0., 1.]);
            let kernel = RationalKernel::tent(64.).unwrap();
            assert!(
                blur_owned(source, 64., false, &kernel).is_err(),
                "a nonfinite sample must not become finite prefix output"
            );
        }
    }

    #[test]
    fn q64_rows_cannot_bypass_the_compositing_scratch_ledger() {
        let width = 1024usize;
        let plane = width * std::mem::size_of::<Pixel>();
        let budget = crate::memory::Budget::new(2 * plane + 16);
        let mut source = Surface::new_in(Rect::new(0, 0, width as u32, 1), &budget).unwrap();
        for (i, pixel) in source.pixels.iter_mut().enumerate() {
            *pixel = Pixel([if i % 2 == 0 { 0.35 } else { 0.25 }, 1., -0.5, 0.125]);
        }
        let kernel = RationalKernel::tent(64.).unwrap();
        assert!(
            blur_owned(source, 64., false, &kernel).is_err(),
            "two planes leave no room for line and prefix storage"
        );
        assert_eq!(budget.usage().live_bytes, 0);
    }

    #[test]
    fn fast_two_sum_prefix_and_signed_interval_enclosures_match_reference() {
        // Verify FastTwoSum renormalization in Prefix::add against full 3x TwoSum
        // across catastrophic cancellation, exact zero cancellation, and tiny tails.
        let sequences: &[&[f64]] = &[
            &[1.0, 2.0_f64.powi(-53), -1.0 + 2.0_f64.powi(-53), 1e-20],
            &[2.0, 2.0_f64.powi(-52), -2.0 + 2.0_f64.powi(-52), -2.0_f64.powi(-52)],
            &[1e12, 1e-4, -1e12, 3.5e-4, -4.5e-4],
            &[1.0, -1.0, f64::MIN_POSITIVE, -f64::MIN_POSITIVE, 0.25],
            &[0.3, 0.6, -0.9, 1e-16, -1e-16, 12345.6789, -12345.6789],
        ];
        for seq in sequences {
            let mut fast = Prefix::default();
            let mut full = Prefix::default();
            for &v in *seq {
                fast = fast.add(v);
                let (s, e) = two_sum(full.hi, v);
                let (t, f) = two_sum(full.lo, e);
                let (hi, lo) = two_sum(s, t);
                full.hi = hi;
                full.lo = lo;
                full.error = (full.error + f.abs()).next_up();
                assert_eq!(fast.hi.to_bits(), full.hi.to_bits(), "seq={seq:?} v={v}");
                assert_eq!(fast.lo.to_bits(), full.lo.to_bits(), "seq={seq:?} v={v}");
                assert_eq!(
                    fast.error.to_bits(),
                    full.error.to_bits(),
                    "seq={seq:?} v={v}"
                );
            }
        }
        // Verify Interval::times and Interval::over strictly enclose all corner
        // products/quotients and that direct over() is at least as tight as reciprocal multiply.
        let intervals = [
            Interval { lo: 0.25, hi: 1.5 },
            Interval { lo: -2.0, hi: 3.0 },
            Interval { lo: -4.5, hi: -0.5 },
            Interval { lo: 0.0, hi: 0.0 },
            Interval { lo: -1e-12, hi: 1e-12 },
        ];
        let divisors = [
            Interval { lo: 0.3, hi: 0.3 },
            Interval { lo: 1.0, hi: 7.0 },
            Interval { lo: 1024.0, hi: 1025.0 },
        ];
        for a in intervals {
            for b in intervals {
                let prod = a.times(b);
                for x in [a.lo, a.hi] {
                    for y in [b.lo, b.hi] {
                        let exact = x * y;
                        assert!(prod.lo <= exact && exact <= prod.hi);
                    }
                }
            }
            for d in divisors {
                let direct = a.over(d);
                let via_recip = a.times(Interval {
                    lo: (1. / d.hi).next_down(),
                    hi: (1. / d.lo).next_up(),
                });
                assert!(direct.hi - direct.lo <= via_recip.hi - via_recip.lo);
                for x in [a.lo, a.hi] {
                    for y in [d.lo, d.hi] {
                        let q = x / y;
                        assert!(direct.lo <= q && q <= direct.hi);
                    }
                }
            }
        }
    }

    #[test]
    fn empty_axis_surfaces_succeed_without_panicking_under_clamp_edges() {
        for rect in [Rect::new(0, 0, 0, 2), Rect::new(0, 0, 2, 0), Rect::new(4, -3, 0, 0)] {
            for radius in [0.5, 32.0, 64.0] {
                let kernel = RationalKernel::tent(radius).unwrap();
                for clamp_edges in [false, true] {
                    let surface = Surface::new(rect).unwrap();
                    let out = blur_owned(surface, radius, clamp_edges, &kernel)
                        .expect("empty-axis surface must succeed without panicking");
                    assert_eq!(out.rect, rect);
                    assert!(out.pixels.is_empty());
                }
            }
        }
    }

    #[test]
    fn sub_unit_radius_matches_direct_rational_convolution_bit_for_bit() {
        let rect = Rect::new(-2, 3, 7, 5);
        let mut base = Surface::new(rect).unwrap();
        for (i, pixel) in base.pixels.iter_mut().enumerate() {
            *pixel = Pixel([
                ((i * 19 + 3) % 256) as f32 / 255.,
                ((i * 41 + 11) % 256) as f32 / 255.,
                if i % 3 == 0 { -0.25 } else { 1.5 },
                1.,
            ]);
        }
        for radius in [0.25, 0.5, 0.99, 1.0, 1.5] {
            let kernel = RationalKernel::tent(radius).unwrap();
            let reach = kernel.reach() as i32;
            for clamp_edges in [false, true] {
                let actual =
                    blur_owned(base.try_clone().unwrap(), radius, clamp_edges, &kernel).unwrap();
                let mut expected = base.try_clone().unwrap();
                let mut taps = vec![0.; 2 * reach as usize + 1];
                for horizontal in [true, false] {
                    let mut out = expected.new_like(rect).unwrap();
                    for (index, result) in out.pixels.iter_mut().enumerate() {
                        let px = rect.x + (index % rect.w as usize) as i32;
                        let py = rect.y + (index / rect.w as usize) as i32;
                        for channel in 0..4 {
                            for (tap, d) in taps.iter_mut().zip(-reach..=reach) {
                                let (mut sx, mut sy) = if horizontal {
                                    (px + d, py)
                                } else {
                                    (px, py + d)
                                };
                                if clamp_edges {
                                    sx = sx.clamp(rect.x, rect.x + rect.w as i32 - 1);
                                    sy = sy.clamp(rect.y, rect.y + rect.h as i32 - 1);
                                }
                                *tap = expected.at(sx, sy).0[channel];
                            }
                            result.0[channel] = kernel.convolve(&taps).unwrap();
                        }
                    }
                    expected = out;
                }
                for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
                    assert_eq!(
                        a.0.map(f32::to_bits),
                        b.0.map(f32::to_bits),
                        "radius={radius} clamp_edges={clamp_edges}"
                    );
                }
            }
        }
    }
}
