//! Deterministic Gabor-kernel displacement field for GRAIN-class textures.
//! Reference generator (fidelity corpus markers-2026-10-11/gabor-generator.py):
//! Hann-windowed kernels on a jittered half-size grid, uniform orientations,
//! carrier wavelength 2.2 noise sizes, output displacement std = radius/4.
//! Coordinates are normalized by the authored noise size, so the field scales
//! exactly with noise_size. The deterministic constants are a kernel-local
//! SplitMix64 hash; this reproduces the statistical fingerprint of the
//! reference textures, not any vendor's exact bytes.

// Kernel grid spacing, carrier wavelength and envelope widths, in noise sizes.
const SPACING: f64 = 0.5;
const CARRIER: f64 = 2.2;
const SIGMA_ALONG: f64 = 0.625;
const SIGMA_ACROSS: f64 = 0.5625;
/// Hann window radius in units of normalized envelope distance.
const SUPPORT: f64 = 3.0;
const AMPLITUDE_STD: f64 = 0.45;

/// In-expectation std of the raw dense sum. Independent mean-zero kernels on
/// a jittered grid make Campbell's shot-noise variance exact:
/// density · E[a²] · E[cos²] · ∫∫W², with ∫∫W² over the elliptical Hann
/// support equal to σ_along·σ_across·(9/2π)·(3π²/4 − 4).
fn field_std() -> f64 {
    let envelope = SIGMA_ALONG
        * SIGMA_ACROSS
        * (9. / (2. * std::f64::consts::PI))
        * (3. * std::f64::consts::PI * std::f64::consts::PI / 4. - 4.);
    (envelope / (SPACING * SPACING) * AMPLITUDE_STD * AMPLITUDE_STD * 0.5).sqrt()
}

/// `field_std()` depends only on this module's constants, so one evaluation
/// serves every displacement call.
static FIELD_STD: std::sync::LazyLock<f64> = std::sync::LazyLock::new(field_std);

/// The Hann support lies inside the disc of radius `SUPPORT·SIGMA_ALONG`, the
/// larger of the two envelope half-widths. The 1e-9 keeps this bound clear of
/// the rounding in the exact `rr >= SUPPORT` test it replaces, so a rejected
/// cell is one the exact test rejects too.
const CELL_REACH: f64 = SUPPORT * SIGMA_ALONG * (1. + 1e-9);
const CELL_REACH_SQ: f64 = CELL_REACH * CELL_REACH;

const fn mix(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^ (x >> 31)
}

const SLOT_HASH: [u64; 6] = [mix(0), mix(1), mix(2), mix(3), mix(4), mix(5)];

fn uniform_hash(key: u64, slot: u64) -> f64 {
    let h = mix(key ^ slot);
    ((h >> 11) as f64) * (1. / 9_007_199_254_740_992.)
}

/// A kernel's point-independent parameters depend only on the lattice cell and
/// channel. Recomputing the hash, orientation, log/sqrt and three cosines for
/// every sample was the dominant cost of the dense field; caching the exact
/// same evaluated f64 bits keeps every sum bit-identical.
#[derive(Clone, Copy)]
struct Kernel {
    channel: u64,
    i: i64,
    j: i64,
    valid: bool,
    center: [f64; 2],
    u0: f64,
    u1: f64,
    amplitude: f64,
    phase: f64,
}

impl Kernel {
    const EMPTY: Self = Self {
        channel: 0,
        i: 0,
        j: 0,
        valid: false,
        center: [0.; 2],
        u0: 0.,
        u1: 0.,
        amplitude: 0.,
        phase: 0.,
    };
}

/// Collision-free 2D toroidal L1 kernel cache (`2 channels x 16 x 16 = 512`
/// slots, ~36 KiB). Since `reach = 5` spans an `11 x 11` lattice window and
/// `11 <= 16`, every cell in the active support window maps to a unique slot
/// with zero intra-window hash collisions across both channels.
const TOROIDAL_SIDE: usize = 16;
const KERNEL_CACHE_SLOTS: usize = 2 * TOROIDAL_SIDE * TOROIDAL_SIDE;
type KernelCache = [Kernel; KERNEL_CACHE_SLOTS];

thread_local! {
    static KERNEL_CACHE: std::cell::RefCell<KernelCache> =
        const { std::cell::RefCell::new([Kernel::EMPTY; KERNEL_CACHE_SLOTS]) };
}

#[inline(always)]
fn cached_kernel(
    cache: &mut KernelCache,
    channel_key: u64,
    channel_hash: u64,
    i: i64,
    j: i64,
) -> Kernel {
    let slot = (((channel_key as usize) & 1) << 8)
        | (((i as usize) & (TOROIDAL_SIDE - 1)) << 4)
        | ((j as usize) & (TOROIDAL_SIDE - 1));
    let cached = cache[slot];
    if cached.valid && cached.channel == channel_key && cached.i == i && cached.j == j {
        return cached;
    }
    let key = mix(i as u64) ^ mix(j as u64).rotate_left(21) ^ channel_hash;
    let center = [
        (i as f64 + uniform_hash(key, SLOT_HASH[0])) * SPACING,
        (j as f64 + uniform_hash(key, SLOT_HASH[1])) * SPACING,
    ];
    let theta = uniform_hash(key, SLOT_HASH[2]) * std::f64::consts::PI;
    let (u1, u0) = theta.sin_cos();
    let radius = (-2. * uniform_hash(key, SLOT_HASH[3]).max(f64::MIN_POSITIVE).ln()).sqrt();
    let amplitude =
        AMPLITUDE_STD * radius * (std::f64::consts::TAU * uniform_hash(key, SLOT_HASH[4])).cos();
    let phase = std::f64::consts::TAU * uniform_hash(key, SLOT_HASH[5]);
    let kernel = Kernel {
        channel: channel_key,
        i,
        j,
        valid: true,
        center,
        u0,
        u1,
        amplitude,
        phase,
    };
    cache[slot] = kernel;
    kernel
}

const SUPPORT_SQ: f64 = SUPPORT * SUPPORT;

#[inline(always)]
fn add_kernel(sum: &mut f64, kernel: Kernel, point: [f64; 2]) {
    let d0 = point[0] - kernel.center[0];
    let d1 = point[1] - kernel.center[1];
    // Stage-1 reject: Euclidean distance beyond the support disc's outer bound
    // provably clears `rr >= SUPPORT` without computing rotation, divisions, or sqrt.
    if d0 * d0 + d1 * d1 > CELL_REACH_SQ {
        return;
    }
    let along = d0 * kernel.u0 + d1 * kernel.u1;
    let across = d1 * kernel.u0 - d0 * kernel.u1;
    let rr_sq = (along / SIGMA_ALONG).powi(2) + (across / SIGMA_ACROSS).powi(2);
    // Stage-2 reject: `sqrt` is IEEE-monotone, so `rr_sq >= 9.0` guarantees `rr >= 3.0`.
    if rr_sq >= SUPPORT_SQ {
        return;
    }
    let rr = rr_sq.sqrt();
    if rr >= SUPPORT {
        return;
    }
    let window = 0.5 * (1. + (std::f64::consts::PI * rr / SUPPORT).cos());
    *sum +=
        kernel.amplitude * (std::f64::consts::TAU / CARRIER * along + kernel.phase).cos() * window;
}

/// Maximum normalized coordinate whose lattice cell index stays strictly inside
/// the non-overflowing `i64` range for `base ± reach` and `i + 1`.
const MAX_FIELD_COORD: f64 = (i64::MAX / 4) as f64 * SPACING;

#[inline]
fn valid_field_point(point: [f64; 2]) -> bool {
    point
        .iter()
        .all(|v| v.is_finite() && v.abs() <= MAX_FIELD_COORD)
}

/// Raw field in noise-size units; std is `field_std()` in expectation.
pub fn field(point: [f64; 2], channel: usize) -> f64 {
    if !valid_field_point(point) {
        return f64::NAN;
    }
    let base = [
        (point[0] / SPACING).floor() as i64,
        (point[1] / SPACING).floor() as i64,
    ];
    // Envelope support plus the half-cell center jitter, in grid cells.
    let reach = ((SUPPORT * SIGMA_ALONG + SPACING) / SPACING).ceil() as i64;
    let channel_key = channel as u64;
    let channel_hash = mix(channel_key).rotate_left(42);
    KERNEL_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        let mut sum = 0.;
        for di in -reach..=reach {
            let Some(i) = base[0].checked_add(di) else {
                continue;
            };
            let Some(i_next) = i.checked_add(1) else {
                continue;
            };
            let dx = (point[0] - i_next as f64 * SPACING)
                .max(i as f64 * SPACING - point[0])
                .max(0.);
            let dx_sq = dx * dx;
            if dx_sq > CELL_REACH_SQ {
                continue;
            }
            for dj in -reach..=reach {
                let Some(j) = base[1].checked_add(dj) else {
                    continue;
                };
                let Some(j_next) = j.checked_add(1) else {
                    continue;
                };
                let dy = (point[1] - j_next as f64 * SPACING)
                    .max(j as f64 * SPACING - point[1])
                    .max(0.);
                if dx_sq + dy * dy > CELL_REACH_SQ {
                    continue;
                }
                let kernel = cached_kernel(&mut cache, channel_key, channel_hash, i, j);
                add_kernel(&mut sum, kernel, point);
            }
        }
        sum
    })
}

fn field_pair(point: [f64; 2]) -> [f64; 2] {
    if !valid_field_point(point) {
        return [f64::NAN; 2];
    }
    let base = [
        (point[0] / SPACING).floor() as i64,
        (point[1] / SPACING).floor() as i64,
    ];
    let reach = ((SUPPORT * SIGMA_ALONG + SPACING) / SPACING).ceil() as i64;
    let channel_hashes = [mix(0).rotate_left(42), mix(1).rotate_left(42)];
    KERNEL_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        let mut sums = [0.; 2];
        for di in -reach..=reach {
            let Some(i) = base[0].checked_add(di) else {
                continue;
            };
            let Some(i_next) = i.checked_add(1) else {
                continue;
            };
            let dx = (point[0] - i_next as f64 * SPACING)
                .max(i as f64 * SPACING - point[0])
                .max(0.);
            let dx_sq = dx * dx;
            if dx_sq > CELL_REACH_SQ {
                continue;
            }
            for dj in -reach..=reach {
                let Some(j) = base[1].checked_add(dj) else {
                    continue;
                };
                let Some(j_next) = j.checked_add(1) else {
                    continue;
                };
                let dy = (point[1] - j_next as f64 * SPACING)
                    .max(j as f64 * SPACING - point[1])
                    .max(0.);
                if dx_sq + dy * dy > CELL_REACH_SQ {
                    continue;
                }
                let k0 = cached_kernel(&mut cache, 0, channel_hashes[0], i, j);
                add_kernel(&mut sums[0], k0, point);
                let k1 = cached_kernel(&mut cache, 1, channel_hashes[1], i, j);
                add_kernel(&mut sums[1], k1, point);
            }
        }
        sums
    })
}

/// GRAIN displacement in node units for the node-centered coordinate `q`.
/// Each output channel is an independent field; std per channel is radius/4.
pub fn displacement(q: [f64; 2], noise_size: [f64; 2], radius: f64) -> Result<[f64; 2], String> {
    if q.iter().any(|v| !v.is_finite())
        || noise_size.iter().any(|v| !v.is_finite() || *v <= 0.)
        || !radius.is_finite()
        || radius < 0.
    {
        return Err("Invalid Gabor noise coordinate/size/radius".into());
    }
    if radius == 0. {
        return Ok([0.; 2]);
    }
    let scale = radius / 4. / *FIELD_STD;
    let p = [q[0] / noise_size[0], q[1] / noise_size[1]];
    if !valid_field_point(p) {
        return Err("Nonfinite Gabor noise displacement".into());
    }
    let field = field_pair(p);
    let out = [field[0] * scale, field[1] * scale];
    if out.iter().any(|v| !v.is_finite()) {
        return Err("Nonfinite Gabor noise displacement".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid(size: usize, noise_size: f64, radius: f64) -> Vec<f64> {
        let mut out = Vec::with_capacity(size * size);
        for y in 0..size {
            for x in 0..size {
                out.push(
                    displacement([x as f64 + 0.5, y as f64 + 0.5], [noise_size; 2], radius)
                        .unwrap()[0],
                );
            }
        }
        out
    }
    fn mean_std(v: &[f64]) -> (f64, f64) {
        let mean = v.iter().sum::<f64>() / v.len() as f64;
        let var = v.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / v.len() as f64;
        (mean, var.sqrt())
    }
    /// Directional autocorrelation at an integer (dx, dy) lag, normalized.
    fn autocorrelation(v: &[f64], size: usize, dx: usize, dy: usize) -> f64 {
        let (mean, std) = mean_std(v);
        let mut sum = 0.;
        let mut count = 0;
        for y in 0..size - dy {
            for x in 0..size - dx {
                sum += (v[y * size + x] - mean) * (v[(y + dy) * size + x + dx] - mean);
                count += 1;
            }
        }
        sum / count as f64 / (std * std)
    }

    fn reference_uniform(i: i64, j: i64, channel: u64, slot: u64) -> f64 {
        let h = mix(mix(i as u64)
            ^ mix(j as u64).rotate_left(21)
            ^ mix(channel).rotate_left(42)
            ^ mix(slot));
        ((h >> 11) as f64) * (1. / 9_007_199_254_740_992.)
    }
    fn reference_field(point: [f64; 2], channel: usize) -> f64 {
        let base = [
            (point[0] / SPACING).floor() as i64,
            (point[1] / SPACING).floor() as i64,
        ];
        let reach = ((SUPPORT * SIGMA_ALONG + SPACING) / SPACING).ceil() as i64;
        let mut sum = 0.;
        for di in -reach..=reach {
            for dj in -reach..=reach {
                let (i, j) = (base[0] + di, base[1] + dj);
                let c = [
                    (i as f64 + reference_uniform(i, j, channel as u64, 0)) * SPACING,
                    (j as f64 + reference_uniform(i, j, channel as u64, 1)) * SPACING,
                ];
                let d = [point[0] - c[0], point[1] - c[1]];
                let theta = reference_uniform(i, j, channel as u64, 2) * std::f64::consts::PI;
                let (u1, u0) = theta.sin_cos();
                let along = d[0] * u0 + d[1] * u1;
                let across = d[1] * u0 - d[0] * u1;
                let rr = ((along / SIGMA_ALONG).powi(2) + (across / SIGMA_ACROSS).powi(2)).sqrt();
                if rr >= SUPPORT {
                    continue;
                }
                let window = 0.5 * (1. + (std::f64::consts::PI * rr / SUPPORT).cos());
                let radius = (-2.
                    * reference_uniform(i, j, channel as u64, 3)
                        .max(f64::MIN_POSITIVE)
                        .ln())
                .sqrt();
                let amplitude = AMPLITUDE_STD
                    * radius
                    * (std::f64::consts::TAU * reference_uniform(i, j, channel as u64, 4)).cos();
                let phase = std::f64::consts::TAU * reference_uniform(i, j, channel as u64, 5);
                sum += amplitude * (std::f64::consts::TAU / CARRIER * along + phase).cos() * window;
            }
        }
        sum
    }

    #[test]
    fn hoisted_kernel_hashes_match_scalar_reference_bit_for_bit() {
        for channel in [0usize, 1, 3] {
            for y in -4..=4 {
                for x in -4..=4 {
                    let point = [x as f64 * 0.3 + 0.11, y as f64 * 0.29 - 1.7];
                    assert_eq!(
                        field(point, channel).to_bits(),
                        reference_field(point, channel).to_bits(),
                        "channel={channel} point={point:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn cached_kernels_match_scalar_reference_after_eviction_and_channel_switches() {
        let mut points = Vec::new();
        let mut seed = 0x9e37_79b9_7f4a_7c15u64;
        for _ in 0..80 {
            seed = mix(seed);
            let x = (seed >> 11) as f64 / (1u64 << 53) as f64 * 200. - 100.;
            seed = mix(seed);
            let y = (seed >> 11) as f64 / (1u64 << 53) as f64 * 200. - 100.;
            points.push([x, y]);
        }
        // Spread over far more than the cache capacity, then revisit in the
        // opposite channel order so both misses and reused entries are checked.
        for channel in [0usize, 1] {
            for &point in &points {
                assert_eq!(
                    field(point, channel).to_bits(),
                    reference_field(point, channel).to_bits(),
                    "channel={channel} point={point:?}"
                );
            }
        }
        for &point in points.iter().step_by(7) {
            for channel in [1usize, 0] {
                assert_eq!(
                    field(point, channel).to_bits(),
                    reference_field(point, channel).to_bits(),
                    "channel={channel} point={point:?}"
                );
            }
        }
    }

    #[test]
    fn fused_field_pair_and_displacement_match_independent_channels_bit_for_bit() {
        let points = [
            [0., 0.],
            [13.25, -7.5],
            [-1.75, 24.125],
            [0.31, -0.29],
            [99.5, 100.25],
        ];
        for point in points {
            let pair = field_pair(point);
            assert_eq!(pair[0].to_bits(), field(point, 0).to_bits(), "{point:?}");
            assert_eq!(pair[1].to_bits(), field(point, 1).to_bits(), "{point:?}");
        }
        for (q, size, radius) in [
            ([13.25, -7.5], [8., 16.], 64.),
            ([-42.75, 18.5], [3.5, 9.25], 17.125),
            ([0.125, 0.25], [1., 2.], 4.),
        ] {
            let scale = radius / 4. / *FIELD_STD;
            let p = [q[0] / size[0], q[1] / size[1]];
            let expected = [field(p, 0) * scale, field(p, 1) * scale];
            let actual = displacement(q, size, radius).unwrap();
            assert_eq!(actual.map(f64::to_bits), expected.map(f64::to_bits));
        }
    }

    #[test]
    fn same_parameters_produce_identical_bits() {
        let a = displacement([13.25, -7.5], [8., 16.], 64.).unwrap();
        let b = displacement([13.25, -7.5], [8., 16.], 64.).unwrap();
        assert_eq!(a.map(f64::to_bits), b.map(f64::to_bits));
        assert_eq!(displacement([1., 2.], [8., 8.], 0.).unwrap(), [0.; 2]);
        assert!(displacement([0.; 2], [0., 8.], 1.).is_err());
        assert!(displacement([0.; 2], [8., 8.], -1.).is_err());
        assert!(displacement([f64::NAN, 0.], [8., 8.], 1.).is_err());
    }

    #[test]
    fn amplitude_law_and_noise_size_scaling_hold() {
        let (_, std64) = mean_std(&grid(128, 8., 64.));
        assert!((std64 / 16. - 1.).abs() < 0.15, "std {std64} vs radius/4");
        let p = [37.25, 11.5];
        let a = displacement(p, [8., 8.], 64.).unwrap();
        let b = displacement(p, [8., 8.], 32.).unwrap();
        assert!((a[0] / b[0] - 2.).abs() < 1e-12 && (a[1] / b[1] - 2.).abs() < 1e-12);
        // Doubling the noise size is exactly a coordinate rescale.
        let wide = displacement([p[0] * 2., p[1] * 2.], [16., 16.], 64.).unwrap();
        assert_eq!(a.map(f64::to_bits), wide.map(f64::to_bits));
    }

    #[test]
    fn spectrum_is_narrowband_at_the_carrier_wavelength() {
        let size = 128;
        let v = grid(size, 8., 64.);
        let (mean, _) = mean_std(&v);
        // Radial power of the 2D spectrum. The carrier at noise size 8 is a
        // ring of radius 128/17.6 ≈ 7.3 bins; a 1D row projection would
        // smear that ring down to DC and is not a valid narrowband check.
        let mut f: Vec<(f64, f64)> = v.iter().map(|x| (x - mean, 0.)).collect();
        fft2(&mut f, size);
        let mut radial = [0f64; 16];
        for y in 0..size {
            for x in 0..size {
                let fx = x.min(size - x) as f64;
                let fy = y.min(size - y) as f64;
                let r = (fx * fx + fy * fy).sqrt();
                let bin = r.round() as usize;
                if (1..16).contains(&bin) {
                    let (re, im) = f[y * size + x];
                    radial[bin] += re * re + im * im;
                }
            }
        }
        let total: f64 = radial[1..].iter().sum();
        let peak = (1..16)
            .max_by(|&a, &b| radial[a].total_cmp(&radial[b]))
            .unwrap();
        assert!((5..=9).contains(&peak), "peak ring {peak}, carrier ~7.3");
        let band: f64 = radial[4..=11].iter().sum();
        assert!(band / total > 0.6, "narrowband share {}", band / total);
        let low: f64 = radial[1..=2].iter().sum();
        assert!(low / total < 0.1, "low-frequency share {}", low / total);
    }

    fn fft2(f: &mut [(f64, f64)], size: usize) {
        let pass = |f: &mut [(f64, f64)], stride: usize, offset: usize| {
            let mut row: Vec<(f64, f64)> = (0..size).map(|i| f[offset + i * stride]).collect();
            fft(&mut row);
            for (i, v) in row.into_iter().enumerate() {
                f[offset + i * stride] = v;
            }
        };
        for y in 0..size {
            pass(f, 1, y * size);
        }
        for x in 0..size {
            pass(f, size, x);
        }
    }
    fn fft(v: &mut [(f64, f64)]) {
        let n = v.len();
        let mut j = 0;
        for i in 1..n {
            let mut bit = n >> 1;
            while j & bit != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j |= bit;
            if i < j {
                v.swap(i, j);
            }
        }
        let mut len = 2;
        while len <= n {
            let half = len / 2;
            let step = -std::f64::consts::TAU / len as f64;
            for base in (0..n).step_by(len) {
                for k in 0..half {
                    let (s, c) = (step * k as f64).sin_cos();
                    let (ar, ai) = v[base + k];
                    let (br, bi) = v[base + k + half];
                    let (tr, ti) = (br * c - bi * s, br * s + bi * c);
                    v[base + k] = (ar + tr, ai + ti);
                    v[base + k + half] = (ar - tr, ai - ti);
                }
            }
            len *= 2;
        }
    }

    #[test]
    fn radial_autocorrelation_matches_the_gabor_fingerprint() {
        let size = 128;
        let v = grid(size, 8., 64.);
        // Fingerprint targets for noise size 8 (reference generator):
        // smooth core, first zero crossing near 0.8-1.0 sizes, shallow
        // negative lobe near 1.25 sizes, no long-range correlation.
        let lags: Vec<f64> = (0..=16).map(|l| autocorrelation(&v, size, l, 0)).collect();
        assert!(lags[1] > 0.85, "{}", lags[1]);
        assert!(lags[5] > 0.1, "{}", lags[5]);
        assert!(lags[6] > lags[7] && lags[7] > lags[8], "{lags:?}");
        let zero = (6..=10).find(|&l| lags[l] < 0.);
        assert!(zero.is_some(), "no zero crossing in 6..=10 px: {lags:?}");
        let lobe = lags[8..=13].iter().copied().fold(0_f64, f64::min);
        assert!((-0.35..-0.02).contains(&lobe), "negative lobe {lobe}");
        assert!(lags[16].abs() < 0.2, "long-range {}", lags[16]);
    }

    #[test]
    fn field_is_statistically_isotropic() {
        let size = 128;
        let v = grid(size, 8., 64.);
        for lag in [2, 4, 6, 8] {
            let x = autocorrelation(&v, size, lag, 0);
            let y = autocorrelation(&v, size, 0, lag);
            assert!((x - y).abs() < 0.08, "lag {lag}: x {x} vs y {y}");
        }
        // The two displacement channels are independent draws of one model.
        let a = grid(size, 8., 64.);
        let b: Vec<f64> = (0..size * size)
            .map(|i| {
                displacement(
                    [(i % size) as f64 + 0.5, (i / size) as f64 + 0.5],
                    [8., 8.],
                    64.,
                )
                .unwrap()[1]
            })
            .collect();
        assert!(a.iter().zip(&b).any(|(x, y)| x.to_bits() != y.to_bits()));
        let (_, sa) = mean_std(&a);
        let (_, sb) = mean_std(&b);
        assert!((sa / sb - 1.).abs() < 0.1, "{sa} vs {sb}");
    }

    #[test]
    fn extreme_scaled_coordinates_fail_closed_without_integer_overflow() {
        assert_eq!(
            displacement([1e308, 0.0], [0.5, 1.0], 10.0),
            Err("Nonfinite Gabor noise displacement".into())
        );
        assert_eq!(
            displacement([-1e308, 0.0], [0.5, 1.0], 10.0),
            Err("Nonfinite Gabor noise displacement".into())
        );
        assert_eq!(
            displacement([0.0, 1e20], [1.0, 1.0], 10.0),
            Err("Nonfinite Gabor noise displacement".into())
        );
        assert!(field([-1e20, 0.0], 0).is_nan());
        assert!(field([1e20, 0.0], 1).is_nan());
        assert!(field([f64::INFINITY, 0.0], 0).is_nan());
        assert!(field([f64::NAN, 0.0], 0).is_nan());
        // Negative control: normal finite coordinates still succeed.
        assert!(field([12.5, -4.25], 0).is_finite());
        assert!(displacement([12.5, -4.25], [8.0, 8.0], 10.0).is_ok());
    }
}
