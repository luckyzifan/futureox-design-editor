//! Exact integrated-tent coefficients and correctly rounded binary32 filtering.
//!
//! Radius is the authored binary64 value, without a binary32 parameter cast.
//! A coefficient is an integer numerator / a common positive denominator.
//! Accumulation uses exact products at quantum 2^-149, then one rational RNE.
//! 44 words cover the smallest binary64 radius (denominator < 2^1077),
//! every finite binary32 sample (scaled magnitude < 2^277), and a sign bit.
use crate::{
    blend::{Pixel, Surface},
    math::Rect,
};

/// Q24 weight scale shared by the portable and exact tent filters.
pub const TENT_WEIGHT_SCALE: u32 = 1 << 24;

const WORDS: usize = 44;
const LIMBS: usize = WORDS / 2;
/// CQ48: a separate, versioned enclosure packet, never a replacement coefficient.
pub const CERTIFIED_KERNEL_MAGIC: u32 = 0x3834_5143;

/// Active-length 64-bit limb natural integer (TAOCP 4.3.1), holding up to
/// 1408 bits (identical capacity to 44 u32 words) while traversing only active
/// limbs (typically 1-2 u64 limbs for ordinary radii).
#[derive(Clone, Debug)]
struct Nat {
    limbs: [u64; LIMBS],
    len: usize,
}
impl PartialEq for Nat {
    fn eq(&self, other: &Self) -> bool {
        self.len == other.len && self.limbs[..self.len] == other.limbs[..other.len]
    }
}
impl Eq for Nat {}
impl Nat {
    const fn zero() -> Self {
        Self {
            limbs: [0; LIMBS],
            len: 0,
        }
    }
    const fn from_u64(n: u64) -> Self {
        let mut limbs = [0; LIMBS];
        limbs[0] = n;
        Self {
            limbs,
            len: if n == 0 { 0 } else { 1 },
        }
    }
    fn word_u32(&self, index: usize) -> u32 {
        (self.limbs[index / 2] >> ((index & 1) * 32)) as u32
    }
    fn high(&self) -> Option<usize> {
        (self.len > 0).then(|| {
            let top = self.len - 1;
            top * 64 + 63 - self.limbs[top].leading_zeros() as usize
        })
    }
    fn trailing(&self) -> usize {
        for (i, &v) in self.limbs[..self.len].iter().enumerate() {
            if v != 0 {
                return i * 64 + v.trailing_zeros() as usize;
            }
        }
        WORDS * 32
    }
    fn cmp(&self, b: &Self) -> std::cmp::Ordering {
        self.len.cmp(&b.len).then_with(|| {
            self.limbs[..self.len]
                .iter()
                .rev()
                .cmp(b.limbs[..b.len].iter().rev())
        })
    }
    fn mul(&self, n: u64) -> Self {
        if self.len == 0 || n == 0 {
            return Self::zero();
        }
        let mut out = Self::zero();
        let mut carry = 0_u128;
        for i in 0..self.len {
            let v = u128::from(self.limbs[i]) * u128::from(n) + carry;
            out.limbs[i] = v as u64;
            carry = v >> 64;
        }
        if carry != 0 {
            assert!(self.len < LIMBS, "proved rational-filter product capacity");
            out.limbs[self.len] = carry as u64;
            out.len = self.len + 1;
        } else {
            out.len = self.len;
        }
        out
    }
    fn shl(&self, n: usize) -> Self {
        if self.len == 0 {
            return Self::zero();
        }
        let mut out = Self::zero();
        let whole = n / 64;
        let part = n % 64;
        assert!(
            self.len + whole <= LIMBS,
            "proved rational-filter shift capacity"
        );
        if part == 0 {
            out.limbs[whole..whole + self.len].copy_from_slice(&self.limbs[..self.len]);
            out.len = self.len + whole;
            return out;
        }
        let mut carry = 0_u64;
        for i in 0..self.len {
            let v = self.limbs[i];
            out.limbs[i + whole] = (v << part) | carry;
            carry = v >> (64 - part);
        }
        if carry != 0 {
            assert!(
                self.len + whole < LIMBS,
                "proved rational-filter shift capacity"
            );
            out.limbs[self.len + whole] = carry;
            out.len = self.len + whole + 1;
        } else {
            out.len = self.len + whole;
        }
        out
    }
    fn shr(&self, n: usize) -> Self {
        let whole = n / 64;
        let part = n % 64;
        if whole >= self.len {
            return Self::zero();
        }
        let mut out = Self::zero();
        let mut new_len = self.len - whole;
        if part == 0 {
            out.limbs[..new_len].copy_from_slice(&self.limbs[whole..self.len]);
        } else {
            for i in 0..new_len {
                let mut v = self.limbs[i + whole] >> part;
                if i + whole + 1 < self.len {
                    v |= self.limbs[i + whole + 1] << (64 - part);
                }
                out.limbs[i] = v;
            }
            if new_len > 0 && out.limbs[new_len - 1] == 0 {
                new_len -= 1;
            }
        }
        out.len = new_len;
        out
    }
    fn shr1_assign(&mut self) {
        let mut carry = 0_u64;
        for limb in self.limbs[..self.len].iter_mut().rev() {
            let next_carry = *limb << 63;
            *limb = (*limb >> 1) | carry;
            carry = next_carry;
        }
        if self.len > 0 && self.limbs[self.len - 1] == 0 {
            self.len -= 1;
        }
    }
    fn add_assign(&mut self, b: &Self) {
        let max_len = self.len.max(b.len);
        let mut carry = false;
        for i in 0..max_len {
            let rhs = if i < b.len { b.limbs[i] } else { 0 };
            if i >= b.len && !carry {
                break;
            }
            let (s1, c1) = self.limbs[i].overflowing_add(rhs);
            let (s2, c2) = s1.overflowing_add(u64::from(carry));
            self.limbs[i] = s2;
            carry = c1 || c2;
        }
        if carry {
            assert!(max_len < LIMBS, "proved rational-filter sum capacity");
            self.limbs[max_len] = 1;
            self.len = max_len + 1;
        } else {
            self.len = max_len;
        }
    }
    fn sub_assign(&mut self, b: &Self) {
        let mut borrow = false;
        for i in 0..self.len {
            let rhs = if i < b.len { b.limbs[i] } else { 0 };
            if i >= b.len && !borrow {
                break;
            }
            let (v, b1) = self.limbs[i].overflowing_sub(rhs);
            let (v, b2) = v.overflowing_sub(u64::from(borrow));
            self.limbs[i] = v;
            borrow = b1 || b2;
        }
        assert!(!borrow, "proved rational-filter non-negative subtraction");
        while self.len > 0 && self.limbs[self.len - 1] == 0 {
            self.len -= 1;
        }
    }
    fn as_f64(&self) -> f64 {
        let mut value = 0.;
        for &limb in self.limbs[..self.len].iter().rev() {
            let hi = (limb >> 32) as u32;
            let lo = limb as u32;
            value = value * 4294967296. + f64::from(hi);
            value = value * 4294967296. + f64::from(lo);
        }
        value
    }
}

#[derive(Clone, Debug)]
pub struct RationalKernel {
    denominator: Nat,
    weights: Vec<Nat>,
    approximations: Vec<f64>,
    reach: usize,
    /// Every weight is one and the denominator is the tap count.
    uniform: bool,
}

/// Q64 interior plan shared with the GPU prefix. `None` keeps the general
/// rational evaluator; accepted pixels match `exact` binary32 bits.
pub struct Q64Prefix {
    pub weights: Vec<u128>,
    pub interior: usize,
    pub bound: u32,
    pub center: i128,
    pub slope: i128,
    pub intercept: i128,
}
impl RationalKernel {
    pub fn from_q24(weights: &[u32]) -> Self {
        let scale = TENT_WEIGHT_SCALE;
        Self {
            denominator: Nat::from_u64(u64::from(scale)),
            reach: weights.len().saturating_sub(1),
            weights: weights
                .iter()
                .map(|&weight| Nat::from_u64(u64::from(weight)))
                .collect(),
            approximations: weights
                .iter()
                .map(|&weight| f64::from(weight) / f64::from(scale))
                .collect(),
            uniform: false,
        }
    }
    pub fn tent(radius: f64) -> Result<Self, String> {
        if !radius.is_finite() || radius <= 0. || radius > 2048. {
            return Err("Exact blur radius must be in (0,2048]".into());
        }
        Self::tent_coefficients(radius)
    }
    /// Separate canvas candidate for large finite support. The old operator's
    /// 2048 boundary remains intact; serialized GPU packets still cap at 64 KiB.
    pub fn large_tent(radius: f64) -> Result<Self, String> {
        if !radius.is_finite() || !(2048. ..=4096.).contains(&radius) || radius == 2048. {
            return Err("Exact large blur radius must be in (2048,4096]".into());
        }
        let kernel = Self::tent_coefficients(radius)?;
        let words = (kernel.denominator.high().expect("positive denominator") + 1).div_ceil(32);
        if 4 + words * (kernel.reach() + 2) > 16384 {
            return Err("Large exact filter packet exceeds 64 KiB".into());
        }
        Ok(kernel)
    }
    fn tent_coefficients(radius: f64) -> Result<Self, String> {
        let bits = radius.to_bits();
        let exponent = ((bits >> 52) & 2047) as i32;
        let mut m = (bits & 0xfffffffffffff) | if exponent == 0 { 0 } else { 1_u64 << 52 };
        let mut e = exponent.max(1) - 1075;
        let zeros = m.trailing_zeros();
        m >>= zeros;
        e += zeros as i32;
        let k = if e >= 0 {
            m <<= e;
            0
        } else {
            (-e) as usize
        };
        let reach = radius.ceil() as usize;
        let (mut denominator, mut weights) = if radius <= 1. {
            let den = Nat::from_u64(6).shl(k);
            let mut center = den.clone();
            center.sub_assign(&Nat::from_u64(m).mul(2));
            (den, vec![center, Nat::from_u64(m)])
        } else {
            let q = 1_u64 << k;
            let den = Nat::from_u64(m).mul(m).mul(6).shl(k);
            let mut weights = Vec::with_capacity(reach + 1);
            for distance in 0..=reach {
                let d = distance as u64;
                let n = if d == 0 {
                    Nat::from_u64(6 * m - 2 * q).shl(2 * k)
                } else if (d + 1) * q <= m {
                    Nat::from_u64(6 * (m - d * q)).shl(2 * k)
                } else {
                    let a = (m + q).saturating_sub(d * q);
                    let b = m.saturating_sub(d * q);
                    let mut n = Nat::from_u64(a).mul(a).mul(a);
                    n.sub_assign(&Nat::from_u64(b).mul(b).mul(b).mul(2));
                    n
                };
                weights.push(n);
            }
            (den, weights)
        };
        let shift = weights
            .iter()
            .map(Nat::trailing)
            .chain([denominator.trailing()])
            .min()
            .unwrap_or(0);
        denominator = denominator.shr(shift);
        for w in &mut weights {
            *w = w.shr(shift);
        }
        let mut mass = weights[0].clone();
        for w in &weights[1..] {
            mass.add_assign(&w.mul(2));
        }
        if mass != denominator {
            return Err("Exact blur coefficient mass invariant".into());
        }
        let d = denominator.as_f64();
        let approximations = weights.iter().map(|n| n.as_f64() / d).collect();
        let reach = weights.len() - 1;
        Ok(Self {
            denominator,
            weights,
            approximations,
            reach,
            uniform: false,
        })
    }
    /// Uniform rational weights for each stage of the three-box Gaussian.
    pub fn uniform_box(radius: u32) -> Result<Self, String> {
        if radius > 512 {
            return Err("Box filter radius exceeds 512 pixels".into());
        }
        Self::regional_box(radius)
    }
    /// Same rational operator, restricted to native streamed display plans.
    pub fn regional_box(radius: u32) -> Result<Self, String> {
        if radius > 1024 {
            return Err("Regional box radius exceeds 1024 pixels".into());
        }
        let denominator = 2 * radius + 1;
        Ok(Self {
            denominator: Nat::from_u64(u64::from(denominator)),
            weights: Vec::new(),
            approximations: vec![1. / f64::from(denominator)],
            reach: radius as usize,
            uniform: true,
        })
    }
    /// Exact binary32 mean of one window of this box, or `None` when the window
    /// needs the general evaluator: another kernel, non-finite or incomplete
    /// taps, or an exponent span whose integer sum does not fit 128 bits.
    ///
    /// A binary32 sample is a 24-bit integer times a power of two, so the
    /// window sum is one signed integer and the mean is one exact division.
    /// This is [`Self::exact`] for the unit weights without its fixed-size
    /// limbs: ties round to even, exact zero is +0 and a strictly negative
    /// mean that rounds to zero keeps its sign.
    pub(crate) fn exact_uniform_box(&self, values: &[f32]) -> Option<f32> {
        if !self.uniform || values.len() != self.reach() * 2 + 1 {
            return None;
        }
        let (mut low, mut high) = (u32::MAX, 0);
        for value in values {
            let bits = value.to_bits();
            let exponent = (bits >> 23) & 255;
            if exponent == 255 {
                return None;
            }
            if bits & 0x7fff_ffff != 0 {
                low = low.min(exponent.max(1));
                high = high.max(exponent.max(1));
            }
        }
        if high == 0 {
            return Some(0.);
        }
        let span = high - low;
        // Every term is below 2^24 · 2^span, so the sum stays inside 128 bits
        // only while taps · (2^24 - 1) · 2^span does. One term of span 104
        // already leaves 128 bits, and a wider span must not reach a shift.
        if span > 103 || u128::from(values.len() as u32) * 0xff_ffff > (i128::MAX as u128) >> span {
            return None;
        }
        let mut sum = 0_i128;
        for value in values {
            let bits = value.to_bits();
            let exponent = (bits >> 23) & 255;
            let mantissa =
                i128::from((bits & 0x7f_ffff) | if exponent == 0 { 0 } else { 0x80_0000 });
            if mantissa == 0 {
                continue;
            }
            let term = mantissa << (exponent.max(1) - low);
            if bits >> 31 == 0 {
                sum += term;
            } else {
                sum -= term;
            }
        }
        let mean = round_dyadic_quotient(sum, low as i32 - 150, values.len() as u32);
        #[cfg(any(test, feature = "test-support"))]
        INTEGER_MEANS.with(|hits| hits.set(hits.get() + 1));
        Some(mean)
    }
    pub fn reach(&self) -> usize {
        self.reach
    }
    fn coefficient(&self, index: usize) -> &Nat {
        const UNIT: Nat = Nat::from_u64(1);
        if self.uniform {
            &UNIT
        } else {
            &self.weights[index]
        }
    }
    fn approximation(&self, index: usize) -> f64 {
        if self.uniform {
            self.approximations[0]
        } else {
            self.approximations[index]
        }
    }
    /// Packed u32 words, each encoded as one little-endian RGBA8 texel. Header:
    /// coefficient words, accumulator words, radius reach, reserved; denominator
    /// then symmetric coefficients from center outward. Fits a 16384-wide row (the portable WebGPU texture limit).
    pub fn encoded(&self) -> Vec<u8> {
        let high = self.denominator.high().expect("positive denominator");
        let cw = (high + 1).div_ceil(32);
        let aw = (high + 1 + 277 + 1).div_ceil(32);
        let mut data = vec![cw as u32, aw as u32, self.reach() as u32, 0];
        for w in 0..cw {
            data.push(self.denominator.word_u32(w));
        }
        for index in 0..=self.reach {
            let coeff = self.coefficient(index);
            for w in 0..cw {
                data.push(coeff.word_u32(w));
            }
        }
        assert!(
            data.len() <= 16384 && aw <= WORDS,
            "proved coefficient packet capacity"
        );
        data.into_iter().flat_map(u32::to_le_bytes).collect()
    }
    fn certified_weights(&self) -> Vec<u64> {
        self.certified_weights_at(48)
            .into_iter()
            .map(|v| v as u64)
            .collect()
    }
    fn certified_weights_at(&self, precision: u32) -> Vec<u128> {
        let den_u128 = (self.denominator.len <= 2).then(|| {
            u128::from(self.denominator.limbs[0]) | (u128::from(self.denominator.limbs[1]) << 64)
        });
        let mut compute = |weight: &Nat| {
            let Some(wh) = weight.high() else {
                return 0_u128;
            };
            // Exact hardware u128 division whenever shifted numerator and
            // denominator fit 128 bits (covers ordinary radii without bit loops).
            if let Some(d128) = den_u128 {
                if wh + precision as usize <= 127 {
                    let w128 = u128::from(weight.limbs[0]) | (u128::from(weight.limbs[1]) << 64);
                    let quotient = (w128 << precision) / d128;
                    assert!(quotient <= 1_u128 << precision, "coefficient is in [0,1]");
                    return quotient;
                }
            }
            // Integer long division is essential: a binary64 approximation
            // followed by floor is not an outward coefficient enclosure.
            let mut remainder = weight.shl(precision as usize);
            let mut divisor = self.denominator.shl(precision as usize);
            let mut quotient = 0_u128;
            for bit in (0..=precision).rev() {
                if !remainder.cmp(&divisor).is_lt() {
                    remainder.sub_assign(&divisor);
                    quotient |= 1_u128 << bit;
                }
                if bit > 0 {
                    divisor.shr1_assign();
                }
            }
            assert!(quotient <= 1_u128 << precision, "coefficient is in [0,1]");
            quotient
        };
        if self.uniform {
            return vec![compute(self.coefficient(0)); self.reach + 1];
        }
        self.weights.iter().map(&mut compute).collect()
    }
    /// Separate RGBA8 packet: [CQ48, reach, 48, 0], then the low/high u32
    /// words of floor(weight * 2^48), or Q64 when header[3] is 64, from the
    /// center outwards. Shifting Q64 by 16 recovers the identical Q48 floor.
    /// The upper endpoint is q+1, including exactly representable coefficients.
    pub fn certified_encoded(&self) -> Vec<u8> {
        self.certified_packet(None).0
    }
    /// Bound the exact signed intermediates of the proposed Q64 prefix.
    /// This is tied to complete actual packet bytes, never a radius-only hint.
    pub fn certified_prefix_plan(&self, interior: usize, bytes: &[u8]) -> Option<u32> {
        let (expected, bound) = self.certified_packet(Some(interior));
        (expected == bytes).then_some(bound).flatten()
    }
    /// Same admission as [`Self::certified_prefix_plan`], with the coefficients
    /// retained for a line prefix. The radius still selects the kernel; this
    /// does not widen the 2048 tent limit or the Q64 interior proof.
    pub fn q64_prefix(&self, radius: f64) -> Option<Q64Prefix> {
        if !radius.is_finite() || radius < 8. {
            return None;
        }
        let interior = radius.floor() as usize - 1;
        if self.reach() != radius.ceil() as usize {
            return None;
        }
        let wide = self.reach() >= 3 && self.coefficient(0).cmp(&self.denominator).is_lt();
        if !wide {
            return None;
        }
        let weights = self.certified_weights_at(64);
        let bound = Self::certified_prefix_bound(&weights, interior)?;
        let slope = weights[1].checked_sub(weights[2])?;
        let intercept = weights[1].checked_add(slope)?;
        Some(Q64Prefix {
            center: i128::try_from(weights[0]).ok()?,
            slope: i128::try_from(slope).ok()?,
            intercept: i128::try_from(intercept).ok()?,
            weights,
            interior,
            bound,
        })
    }
    fn certified_prefix_bound(weights: &[u128], interior: usize) -> Option<u32> {
        let reach = weights.len().checked_sub(1)?;
        if !(7..=511).contains(&interior) || reach < interior || reach - interior > 4 {
            return None;
        }
        let slope = weights[1].checked_sub(weights[2])?;
        let intercept = weights[1].checked_add(slope)?;
        for (d, &actual) in weights.iter().enumerate().take(interior + 1).skip(1) {
            let approximate = intercept.checked_sub(slope.checked_mul(d as u128)?)?;
            if actual.abs_diff(approximate) > (d + 2) as u128 {
                return None;
            }
        }
        let bits = |value: u128| 128 - value.leading_zeros();
        let tails = weights
            .iter()
            .skip(interior + 1)
            .try_fold(0_u128, |sum, value| sum.checked_add(*value))?
            .checked_mul(2)?;
        let width = (interior * interior + 7 * interior + 1 + 2 * (reach - interior)) as u128;
        // Five absolute terms: center, interior sum, distance moment, tails,
        // and enclosure width. Three extra bits dominate their total, even
        // with arbitrary mixed signs and cancellation in the real samples.
        let bound = [
            bits(weights[0]),
            bits(intercept) + bits(2 * interior as u128),
            bits(slope) + bits((interior * (interior + 1)) as u128),
            bits(tails),
            bits(width),
        ]
        .into_iter()
        .max()?
        .checked_add(3)?;
        (bound <= 120).then_some(bound)
    }
    fn certified_packet(&self, interior: Option<usize>) -> (Vec<u8>, Option<u32>) {
        // The old Q48 certificate is recovered exactly by discarding 16 low
        // bits. Prefix filtering uses the full Q64 coefficient to avoid a
        // radius-squared enclosure error at high zoom. A unit coefficient
        // (box radius zero) keeps the original packet because 2^64 needs 65 bits.
        let wide = self.reach() >= 3 && self.coefficient(0).cmp(&self.denominator).is_lt();
        let precision = if wide { 64 } else { 48 };
        let mut words = vec![
            CERTIFIED_KERNEL_MAGIC,
            self.reach() as u32,
            48,
            if wide { 64 } else { 0 },
        ];
        let weights = self.certified_weights_at(precision);
        let bound = if wide {
            interior.and_then(|n| Self::certified_prefix_bound(&weights, n))
        } else {
            None
        };
        for weight in weights {
            words.push(weight as u32);
            words.push((weight >> 32) as u32);
        }
        (
            words.into_iter().flat_map(u32::to_le_bytes).collect(),
            bound,
        )
    }
    /// Portable reference for the Q48 GPU certificate. No floating-point
    /// arithmetic participates in acceptance. None means use the exact path.
    ///
    /// With tap_bits=ceil(log2(taps)), a 24-bit mantissa, q+1 <= 2^48+1,
    /// and exponent span <=min(40,51-tap_bits), each product is <2^73.
    /// The absolute sum of all intermediate terms is <2^124. Signed i128 (and the
    /// shader's four u32 limbs) therefore cannot overflow, including severe
    /// cancellation. Each exact coefficient lies in [q,q+1]*2^-48.
    /// Signed endpoint accumulation preserves this enclosure. Accept only
    /// when both dyadic endpoints round to the same binary32 bits.
    pub fn certified_convolve(&self, values: &[f32]) -> Result<Option<f32>, String> {
        if values.len() != self.reach() * 2 + 1 || values.iter().any(|v| !v.is_finite()) {
            return Err("Certified filter requires finite values and complete taps".into());
        }
        if values.iter().all(|v| v.to_bits() == values[0].to_bits()) {
            return Ok(Some(if values[0] == 0. { 0. } else { values[0] }));
        }
        let mut min_exponent = 255;
        let mut max_exponent = 0;
        for value in values {
            let bits = value.to_bits();
            if bits & 0x7fff_ffff != 0 {
                let exponent = ((bits >> 23) & 255).max(1);
                min_exponent = min_exponent.min(exponent);
                max_exponent = max_exponent.max(exponent);
            }
        }
        if max_exponent == 0 {
            return Ok(Some(0.));
        }
        let tap_bits = usize::BITS - (self.reach() * 2).leading_zeros();
        if max_exponent - min_exponent > 40.min(51 - tap_bits) {
            return Ok(None);
        }
        let weights = self.certified_weights();
        let (mut lower, mut upper) = (0_i128, 0_i128);
        for (index, value) in values.iter().enumerate() {
            let bits = value.to_bits();
            let exponent = (bits >> 23) & 255;
            let mantissa =
                u128::from((bits & 0x7f_ffff) | if exponent == 0 { 0 } else { 0x80_0000 });
            if mantissa == 0 {
                continue;
            }
            let shift = exponent.max(1) - min_exponent;
            let weight = u128::from(weights[index.abs_diff(self.reach())]);
            let low = ((mantissa * weight) << shift) as i128;
            let high = ((mantissa * (weight + 1)) << shift) as i128;
            if bits >> 31 == 0 {
                lower += low;
                upper += high;
            } else {
                lower -= high;
                upper -= low;
            }
        }
        let quantum = min_exponent as i32 - 198;
        let lo = round_certified_dyadic(lower, quantum);
        let hi = round_certified_dyadic(upper, quantum);
        Ok((lo == hi && lo & 0x7f80_0000 != 0x7f80_0000).then(|| f32::from_bits(lo)))
    }
    fn exact(&self, values: &[f32]) -> f32 {
        let mut pos = Nat::zero();
        let mut neg = Nat::zero();
        for (i, &v) in values.iter().enumerate() {
            let bits = v.to_bits();
            let e = (bits >> 23) & 255;
            let m = (bits & 0x7fffff) | if e == 0 { 0 } else { 0x800000 };
            if m == 0 {
                continue;
            }
            let p = self.coefficient(i.abs_diff(self.reach()))
                .mul(u64::from(m))
                .shl(e.max(1) as usize - 1);
            if bits >> 31 == 0 {
                pos.add_assign(&p);
            } else {
                neg.add_assign(&p);
            }
        }
        let (negative, mut sum) = match pos.cmp(&neg) {
            std::cmp::Ordering::Equal => return 0.,
            std::cmp::Ordering::Greater => {
                pos.sub_assign(&neg);
                (false, pos)
            }
            std::cmp::Ordering::Less => {
                neg.sub_assign(&pos);
                (true, neg)
            }
        };
        let Some(top) = sum.high() else {
            return 0.;
        };
        let dh = self.denominator.high().expect("positive denominator");
        let mut h = top as i32 - dh as i32;
        if h >= 0 && sum.cmp(&self.denominator.shl(h as usize)).is_lt() {
            h -= 1;
        }
        let shift = (h - 23).max(0) as usize;
        let mut divisor = self.denominator.shl(shift + 23);
        let mut quotient = 0_u32;
        for i in (0..24).rev() {
            if !sum.cmp(&divisor).is_lt() {
                sum.sub_assign(&divisor);
                quotient |= 1 << i;
            }
            if i > 0 {
                divisor.shr1_assign();
            }
        }
        let doubled = sum.shl(1);
        let order = doubled.cmp(&divisor);
        quotient += u32::from(order.is_gt() || (order.is_eq() && quotient & 1 != 0));
        let mut exponent = (h - 22).max(0) as u32;
        if quotient >= 0x1000000 {
            quotient >>= 1;
            exponent += 1;
        }
        if exponent == 0 && quotient >= 0x800000 {
            exponent = 1;
        }
        f32::from_bits((u32::from(negative) << 31) | (exponent << 23) | (quotient & 0x7fffff))
    }
    pub fn convolve(&self, values: &[f32]) -> Result<f32, String> {
        if values.len() != self.reach() * 2 + 1 || values.iter().any(|v| !v.is_finite()) {
            return Err("Exact filter requires finite values and complete taps".into());
        }
        if values.iter().all(|v| v.to_bits() == values[0].to_bits()) {
            return Ok(if values[0] == 0. { 0. } else { values[0] });
        }
        // Conservative binary64 certificate. Coefficient conversion uses at
        // most 44 limb steps, division, products and <=1025 additions. Bound
        // absolute error by 4096 eps * taps * max|sample|. Nonfinite estimates,
        // cancellation and all rounding-boundary intervals take exact division.
        let mut candidate = 0.;
        let mut magnitude = 0_f64;
        for (i, &v) in values.iter().enumerate() {
            candidate += f64::from(v) * self.approximation(i.abs_diff(self.reach()));
            magnitude = magnitude.max(f64::from(v).abs());
        }
        let error = 4096. * f64::EPSILON * values.len() as f64 * magnitude;
        let lo = (candidate - error) as f32;
        let hi = (candidate + error) as f32;
        if candidate.is_finite() && lo.to_bits() == hi.to_bits() {
            return Ok(lo);
        }
        // A box has one exact answer for every window its integer sum keeps,
        // so only the others reach the limb-by-limb division.
        if let Some(mean) = self.exact_uniform_box(values) {
            return Ok(mean);
        }
        Ok(self.exact(values))
    }
}

#[cfg(any(test, feature = "test-support"))]
std::thread_local! {
    static INTEGER_MEANS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}
/// Windows a uniform box answered with its integer mean. Test-only.
#[cfg(any(test, feature = "test-support"))]
/// Exact uniform-box dispatches performed by the current process.
pub fn integer_means() -> usize {
    INTEGER_MEANS.with(std::cell::Cell::get)
}

/// Round `numerator · 2^quantum / divisor` to binary32 without native float
/// arithmetic. Ties round to even. Exact zero is +0; a strictly negative value
/// rounding to zero remains -0. `divisor` is positive and `quantum` is at
/// least -149, which keeps every shifted operand below 2^128.
fn round_dyadic_quotient(numerator: i128, quantum: i32, divisor: u32) -> f32 {
    if numerator == 0 {
        return 0.;
    }
    let negative = numerator < 0;
    let magnitude = numerator.unsigned_abs();
    // |numerator / divisor| lies in [2^h, 2^(h+1)), so |value| lies in
    // [2^(h+quantum), 2^(h+quantum+1)).
    let top = i32::try_from(127 - magnitude.leading_zeros()).unwrap();
    let divisor_top = i32::try_from(31 - divisor.leading_zeros()).unwrap();
    let mut h = top - divisor_top;
    // Compare with divisor · 2^h without letting the product leave 128 bits.
    let below = if h >= 0 {
        magnitude >> h < u128::from(divisor)
    } else {
        magnitude << -h < u128::from(divisor)
    };
    if below {
        h -= 1;
    }
    let (scale, unit) = if h + quantum >= -126 {
        (23 - h, h + quantum - 23)
    } else {
        (quantum + 149, -149)
    };
    let (dividend, divisor) = if scale >= 0 {
        (magnitude << scale, u128::from(divisor))
    } else {
        (magnitude, u128::from(divisor) << -scale)
    };
    let mut quotient = u32::try_from(dividend / divisor).expect("quotient fits 24 bits");
    let doubled = (dividend % divisor) << 1;
    quotient += u32::from(doubled > divisor || (doubled == divisor && quotient & 1 != 0));
    let bits = if unit == -149 {
        // A subnormal count of 2^-149, or the smallest normal when it rounds up.
        quotient
    } else {
        let mut exponent = (unit + 150) as u32;
        if quotient >= 0x100_0000 {
            quotient >>= 1;
            exponent += 1;
        }
        (exponent << 23) | quotient & 0x7f_ffff
    };
    f32::from_bits(bits | u32::from(negative) << 31)
}

/// Round an exact signed integer * 2^quantum without native float operations.
/// Exact zero is +0; a strictly negative value rounding to zero remains -0.
pub fn round_certified_dyadic(value: i128, quantum: i32) -> u32 {
    if value == 0 {
        return 0;
    }
    let negative = value < 0;
    let magnitude = value.unsigned_abs();
    let top = 127 - magnitude.leading_zeros() as i32;
    let exponent = top + quantum;
    let unit = (exponent - 23).max(-149);
    let shift = unit - quantum;
    let mut mantissa = if shift <= 0 {
        magnitude << -shift
    } else if shift >= 128 {
        0
    } else {
        let quotient = magnitude >> shift;
        let remainder = magnitude & ((1_u128 << shift) - 1);
        let half = 1_u128 << (shift - 1);
        quotient + u128::from(remainder > half || (remainder == half && quotient & 1 != 0))
    };
    let mut raw_exponent = if exponent >= -126 {
        (exponent + 127) as u32
    } else {
        0
    };
    if mantissa >= 0x100_0000 {
        mantissa >>= 1;
        raw_exponent += 1;
    }
    if raw_exponent == 0 && mantissa >= 0x80_0000 {
        raw_exponent = 1;
    }
    let sign = u32::from(negative) << 31;
    if raw_exponent >= 255 {
        return sign | 0x7f80_0000;
    }
    sign | (raw_exponent << 23) | (mantissa as u32 & 0x7f_ffff)
}

pub fn blur(input: &Surface, radius: f64, clamp_edges: bool) -> Result<Surface, String> {
    blur_owned(input.try_clone()?, radius, clamp_edges)
}

pub fn blur_owned(mut current: Surface, radius: f64, clamp_edges: bool) -> Result<Surface, String> {
    if radius <= 0. {
        return Ok(current);
    }
    let kernel = RationalKernel::tent(radius)?;
    // Measured crossover: direct convolution wins at r=16; certified prefix
    // wins at r=32 and r=64 on both 64x64 and 256x256 varying HDR inputs.
    // Dispatch changes cost only: both paths require the same exact RNE.
    if radius >= 32. {
        return crate::certified_filter::blur_owned(current, radius, clamp_edges, &kernel);
    }
    let _scratch = current.reserve_scratch::<f32>(kernel.reach() * 2 + 1)?;
    let mut values = vec![0.; kernel.reach() * 2 + 1];
    for horizontal in [true, false] {
        let Rect { x, y, w, h } = current.rect;
        let mut out = current.new_like(current.rect)?;
        for py in y..y + h as i32 {
            crate::render_cancellation::checkpoint()?;
            for px in x..x + w as i32 {
                let mut channels = [0.; 4];
                for (channel, value) in channels.iter_mut().enumerate() {
                    for (i, v) in values.iter_mut().enumerate() {
                        let delta = i as i32 - kernel.reach() as i32;
                        let (mut sx, mut sy) = if horizontal {
                            (px + delta, py)
                        } else {
                            (px, py + delta)
                        };
                        if clamp_edges {
                            sx = sx.clamp(x, x + w as i32 - 1);
                            sy = sy.clamp(y, y + h as i32 - 1);
                        }
                        *v = current.at(sx, sy).0[channel];
                    }
                    *value = kernel.convolve(&values)?;
                }
                out.pixels[current.rect.index(px, py).expect("in-bounds filter output")] =
                    Pixel(channels);
            }
        }
        current = out;
    }
    Ok(current)
}

#[cfg(test)]
mod large_tent_tests {
    use super::*;
    #[test]
    fn large_tent_packets_keep_mass_and_bounded_certificate() {
        for radius in [512.0000000000001, 1024., 1224.3035888671875, 2048.] {
            let kernel = RationalKernel::tent(radius).unwrap();
            assert!(kernel.encoded().len() / 4 <= 16384);
            assert_eq!(kernel.reach(), radius.ceil() as usize);
            let constant = vec![0.25; kernel.reach() * 2 + 1];
            assert_eq!(kernel.exact(&constant).to_bits(), 0.25_f32.to_bits());
            assert_eq!(
                kernel
                    .certified_convolve(&constant)
                    .unwrap()
                    .unwrap()
                    .to_bits(),
                0.25_f32.to_bits()
            );
            let values: Vec<f32> = (0..constant.len())
                .map(|i| {
                    f32::from_bits(((110 + i as u32 % 17) << 23) | (i as u32 * 7919 & 0x7fffff))
                })
                .collect();
            if let Some(actual) = kernel.certified_convolve(&values).unwrap() {
                assert_eq!(actual.to_bits(), kernel.exact(&values).to_bits());
            }
        }
        assert!(RationalKernel::tent(2048.0001).is_err());
    }
}

#[cfg(test)]
mod certified_prefix_interval_tests {
    use super::*;
    // Independent CPU model of the GPU enclosure. Its accepted bits are
    // compared with the general 44-word exact convolution, including borders.
    fn prefix(
        kernel: &RationalKernel,
        radius: f64,
        line: &[f32],
        x: usize,
        q: &[u128],
        bound: u32,
    ) -> Option<u32> {
        let interior = radius.floor() as usize - 1;
        let exponents = line
            .iter()
            .filter(|v| v.to_bits() & 0x7fff_ffff != 0)
            .map(|v| ((v.to_bits() >> 23) & 255).max(1))
            .collect::<Vec<_>>();
        if line.iter().any(|v| !v.is_finite()) {
            return None;
        }
        if exponents.is_empty() {
            return Some(0);
        }
        let minimum = *exponents.iter().min()?;
        let maximum = *exponents.iter().max()?;
        let span = maximum - minimum;
        if span > 40 || 24 + span + bound > 123 {
            return None;
        }
        let slope = q[1].checked_sub(q[2])?;
        let intercept = q[1] + slope;
        for (d, &actual) in q.iter().enumerate().take(interior + 1).skip(1) {
            let approximate = intercept.checked_sub(slope * d as u128)?;
            if actual.abs_diff(approximate) > (d + 2) as u128 {
                return None;
            }
        }
        let values = line
            .iter()
            .map(|v| {
                let bits = v.to_bits();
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
            })
            .collect::<Vec<_>>();
        let mut sums = vec![0_i128; values.len() + 1];
        let mut moments = sums.clone();
        for (i, &v) in values.iter().enumerate() {
            sums[i + 1] = sums[i] + v;
            moments[i + 1] = moments[i] + v * i as i128;
        }
        let lo = x.saturating_sub(interior);
        let hi = (x + interior + 1).min(values.len());
        let left = sums[x] - sums[lo];
        let right = sums[hi] - sums[x + 1];
        let distances = left * x as i128 - (moments[x] - moments[lo])
            + (moments[hi] - moments[x + 1])
            - right * x as i128;
        let mut n = values[x] * q[0] as i128 + (left + right) * intercept as i128
            - distances * slope as i128;
        for (d, &weight) in q.iter().enumerate().skip(interior + 1) {
            let a = x
                .checked_sub(d)
                .and_then(|i| values.get(i))
                .copied()
                .unwrap_or(0);
            let b = values.get(x + d).copied().unwrap_or(0);
            n += (a + b) * weight as i128;
        }
        let maximum = (0xff_ffff_i128) << span;
        let error = maximum
            * (interior * interior + 7 * interior + 1 + 2 * (kernel.reach() - interior)) as i128;
        let low = round_certified_dyadic(n - error, minimum as i32 - 214);
        let high = round_certified_dyadic(n + error, minimum as i32 - 214);
        (low == high && low & 0x7f80_0000 != 0x7f80_0000).then_some(low)
    }
    #[test]
    fn q64_prefix_acceptance_matches_full_rational_bits_for_signed_hdr_subnormal_and_border_inputs()
    {
        let mut accepted = 0;
        let mut declined = 0;
        let mut seed = 0x57851392_u32;
        for radius in [
            8.,
            8.872759199349778,
            17.062998120031647,
            17.5,
            31.999999999999996,
            32.,
            33.75523176884158,
            63.25,
            128.1927301,
            511.99999999,
            512.,
        ] {
            let kernel = RationalKernel::tent(radius).unwrap();
            let q = kernel.certified_weights_at(64);
            let bound = kernel
                .certified_prefix_plan(radius.floor() as usize - 1, &kernel.certified_encoded())
                .unwrap();
            for shape in 0..8 {
                let line = (0..97)
                    .map(|i| {
                        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                        match shape {
                            0 => 0.,
                            1 => 0.25,
                            2 => (i % 7) as f32 / 7.,
                            3 => f32::from_bits((seed & 0x807f_ffff) | ((117 + seed % 9) << 23)),
                            4 => f32::from_bits((seed & 0x807f_ffff) | ((220 + seed % 6) << 23)),
                            5 => f32::from_bits(seed & 0x807f_ffff),
                            6 => {
                                if i == 47 {
                                    f32::MAX
                                } else {
                                    f32::from_bits(1)
                                }
                            }
                            _ => {
                                if i == 47 {
                                    f32::NAN
                                } else {
                                    1.
                                }
                            }
                        }
                    })
                    .collect::<Vec<_>>();
                for clamp in [false, true] {
                    let reach = kernel.reach();
                    let pad = if clamp { reach } else { 0 };
                    let extended = (0..line.len() + pad * 2)
                        .map(|i| line[i.saturating_sub(pad).min(line.len() - 1)])
                        .collect::<Vec<_>>();
                    for x in [0, 1, 8, 19, 47, 48, 80, 95, 96] {
                        match prefix(&kernel, radius, &extended, x + pad, &q, bound) {
                            None => declined += 1,
                            Some(bits) => {
                                let taps = (0..reach * 2 + 1)
                                    .map(|i| {
                                        let at = x as isize + i as isize - reach as isize;
                                        if clamp {
                                            line[at.clamp(0, line.len() as isize - 1) as usize]
                                        } else {
                                            usize::try_from(at)
                                                .ok()
                                                .and_then(|i| line.get(i))
                                                .copied()
                                                .unwrap_or(0.)
                                        }
                                    })
                                    .collect::<Vec<_>>();
                                assert_eq!(
                                    bits,
                                    kernel.exact(&taps).to_bits(),
                                    "r={radius} shape={shape} x={x} clamp={clamp}"
                                );
                                accepted += 1;
                            }
                        }
                    }
                }
            }
        }
        assert!(accepted > 400, "actual certified cases {accepted}");
        assert!(declined > 200, "actual declined cases {declined}");
    }
}

#[cfg(test)]
mod large_canvas_tent_tests {
    use super::*;
    #[test]
    fn separate_large_kernel_keeps_legacy_boundary_and_exact_normalization() {
        for radius in [2048.000000000001, 2240., 2240.125, 3072., 4096.] {
            assert!(RationalKernel::tent(radius).is_err());
            let k = RationalKernel::large_tent(radius).unwrap();
            assert_eq!(k.reach(), radius.ceil() as usize);
            assert_eq!(
                k.convolve(&vec![1.; 2 * k.reach() + 1]).unwrap().to_bits(),
                1_f32.to_bits()
            );
            let mut impulse = vec![0.; 2 * k.reach() + 1];
            impulse[k.reach()] = 1.;
            let expected = ((3. * radius - 1.) / (3. * radius * radius)) as f32;
            assert_eq!(k.convolve(&impulse).unwrap().to_bits(), expected.to_bits());
        }
        assert_eq!(
            RationalKernel::large_tent(4095.9999999999995).unwrap_err(),
            "Large exact filter packet exceeds 64 KiB"
        );
        for radius in [0., 512., 2048., 4096.0001, f64::NAN, f64::INFINITY] {
            assert!(RationalKernel::large_tent(radius).is_err());
        }
    }
}

#[cfg(test)]
mod uniform_box_tests {
    use super::RationalKernel;

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }
    }

    /// Sample classes placed around binary32 rounding boundaries: byte values,
    /// coarse and full mantissas in the binades below 1, signed byte values,
    /// arbitrary finite words, signed subnormals next to zero, and full
    /// mantissas above 2.
    fn sample(rng: &mut Rng, kind: usize) -> f32 {
        match kind {
            0 => (rng.next() % 256) as f32 / 255.,
            1 => f32::from_bits(0x3f00_0000 | (rng.next() & 0x007f_0000) as u32),
            2 => {
                let value = (rng.next() % 256) as f32 / 255.;
                if rng.next() & 1 == 0 { value } else { -value }
            }
            3 => f32::from_bits(0x3f00_0000 | (rng.next() & 0x00ff_ffff) as u32),
            4 => loop {
                let value = f32::from_bits((rng.next() & 0xffff_ffff) as u32);
                if value.is_finite() {
                    return value;
                }
            },
            5 => f32::from_bits(((rng.next() & 0x0000_01ff) | (rng.next() & 1) << 31) as u32),
            _ => f32::from_bits(((rng.next() & 0x807f_ffff) | 0x4000_0000) as u32),
        }
    }

    /// Whether the exact mean is a binary32 midpoint. The mean of a window
    /// whose exponents span at most 26 binades is exact in binary64 before the
    /// division, so an exact division lands on the midpoint itself.
    fn is_midpoint(window: &[f32]) -> bool {
        let units = window
            .iter()
            .filter(|v| v.to_bits() & 0x7fff_ffff != 0)
            .map(|v| ((v.to_bits() >> 23) & 255).max(1))
            .collect::<Vec<_>>();
        let Some(span) = units
            .iter()
            .max()
            .zip(units.iter().min())
            .map(|(high, low)| high - low)
        else {
            return false;
        };
        if span > 26 {
            return false;
        }
        let center =
            (window.iter().map(|v| f64::from(*v)).sum::<f64>() / window.len() as f64).abs();
        // A midpoint rounds to either neighbour, so step below it first.
        let near = center as f32;
        let lower = if f64::from(near) > center {
            f32::from_bits(near.to_bits() - 1)
        } else {
            near
        };
        let upper = f32::from_bits(lower.to_bits() + 1);
        (f64::from(lower) + f64::from(upper)) / 2. == center
    }

    fn assert_same(kernel: &RationalKernel, window: &[f32]) -> f32 {
        let mean = kernel
            .exact_uniform_box(window)
            .expect("uniform box with finite taps");
        // `convolve` takes the integer mean itself, so the limb-by-limb
        // evaluator is the reference that stays independent of it.
        assert_eq!(mean.to_bits(), kernel.exact(window).to_bits(), "{window:?}");
        assert_eq!(mean.to_bits(), kernel.convolve(window).unwrap().to_bits());
        mean
    }

    #[test]
    fn integer_mean_matches_the_general_evaluator_on_random_windows() {
        let mut rng = Rng(0x1b87_3593_8c4c_9a15);
        let (mut answered, mut declined) = (0_usize, 0_usize);
        for radius in [0_u32, 1, 2, 3, 5, 9, 17, 63, 255, 512] {
            let kernel = RationalKernel::uniform_box(radius).unwrap();
            for trial in 0..8_000 {
                let kind = trial % 8;
                let values: Vec<f32> = (0..kernel.reach() * 2 + 1)
                    .map(|_| sample(&mut rng, kind))
                    .collect();
                if kernel.exact_uniform_box(&values).is_some() {
                    assert_same(&kernel, &values);
                    answered += 1;
                } else {
                    // Declined windows keep the binary64 certificate and the
                    // limb-by-limb division, which agree with `exact` as well.
                    assert_eq!(
                        kernel.convolve(&values).unwrap().to_bits(),
                        kernel.exact(&values).to_bits(),
                        "{values:?}"
                    );
                    declined += 1;
                }
            }
        }
        assert!(
            answered > 60_000,
            "only {answered} windows took the integer mean"
        );
        assert!(declined > 1_000, "only {declined} windows were declined");
    }

    #[test]
    fn integer_mean_matches_the_general_evaluator_on_exhaustive_small_windows() {
        let pool = [
            -2.,
            -1.5,
            -1.,
            -0.5,
            -0.,
            0.,
            0.5,
            1.,
            1.5,
            2.,
            f32::from_bits(1),
            f32::from_bits(0x8000_0001),
        ];
        let (mut compared, mut answered) = (0_usize, 0_usize);
        for (radius, pool) in [(1_u32, &pool[..]), (2, &pool[..10]), (3, &pool[..6])] {
            let kernel = RationalKernel::uniform_box(radius).unwrap();
            let taps = radius as usize * 2 + 1;
            let mut window = vec![0_f32; taps];
            for code in 0..pool.len().pow(taps as u32) {
                let mut digits = code;
                for tap in &mut window {
                    *tap = pool[digits % pool.len()];
                    digits /= pool.len();
                }
                // A window that reaches from a subnormal to 2 spans more
                // binades than the integer sum keeps. It stays declined.
                if let Some(mean) = kernel.exact_uniform_box(&window) {
                    assert_eq!(
                        mean.to_bits(),
                        kernel.exact(&window).to_bits(),
                        "{window:?}"
                    );
                    answered += 1;
                }
                compared += 1;
            }
        }
        assert_eq!(compared, 12_usize.pow(3) + 10_usize.pow(5) + 6_usize.pow(7));
        assert!(
            answered > 300_000,
            "only {answered} windows took the integer mean"
        );
    }

    /// Windows of one sample below the binade of the others. With `o` odd and
    /// `o = 2^25 (mod taps)` the mean `((taps - 1) · 2^25 + o) / (taps · 2^25)`
    /// is an odd multiple of `2^-25`: exactly between two binary32 values.
    fn midpoint_windows(taps: usize, count: usize) -> Vec<Vec<f32>> {
        let mut windows = Vec::new();
        for o in (1_u64..1 << 23).step_by(2).map(|odd| odd + (1 << 23)) {
            if !((taps as u64 - 1) * (1 << 25) + o).is_multiple_of(taps as u64) {
                continue;
            }
            let mut window = vec![1.; taps];
            *window.last_mut().unwrap() = f32::from_bits((125 << 23) | (o as u32 - 0x80_0000));
            assert!(is_midpoint(&window), "{window:?}");
            windows.push(window);
            if windows.len() == count {
                break;
            }
        }
        assert_eq!(windows.len(), count, "no midpoints for {taps} taps");
        windows
    }

    #[test]
    fn integer_mean_rounds_exact_midpoints_to_even_like_the_general_evaluator() {
        for taps in [3_usize, 5, 9, 19, 51, 511] {
            let kernel = RationalKernel::uniform_box(taps as u32 / 2).unwrap();
            for window in midpoint_windows(taps, 8) {
                let mean = assert_same(&kernel, &window);
                // The two neighbours have adjacent mantissas, so the even one
                // is the one the exact evaluator returns.
                assert_eq!(mean.to_bits() & 1, 0, "{window:?}");
                let negative: Vec<f32> = window.iter().map(|v| -v).collect();
                assert_eq!(assert_same(&kernel, &negative).to_bits(), (-mean).to_bits());
            }
        }
    }

    #[test]
    fn integer_mean_declines_what_needs_the_general_evaluator() {
        let ones = vec![1.; 19];
        // Another kernel, an incomplete window and a non-finite tap.
        assert!(
            RationalKernel::tent(4.)
                .unwrap()
                .exact_uniform_box(&ones)
                .is_none()
        );
        let kernel = RationalKernel::uniform_box(9).unwrap();
        assert!(kernel.exact_uniform_box(&ones[..18]).is_none());
        assert!(kernel.exact_uniform_box(&[1.; 20]).is_none());
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let window: Vec<f32> = ones.iter().copied().chain([bad]).collect();
            assert!(kernel.exact_uniform_box(&window).is_none());
            assert!(kernel.convolve(&window).is_err());
        }
        // An exponent span whose integer sum would not fit 128 bits. The
        // largest radius has 2,049 taps of 24 significant bits.
        let wide = RationalKernel::regional_box(1024).unwrap();
        let low = f32::from_bits(0x037f_ffff);
        for (span, answered) in [(91_u32, true), (92, false)] {
            let high = f32::from_bits(0x037f_ffff + (span << 23));
            let window: Vec<f32> = [high].into_iter().chain([low; 2048]).collect();
            assert_eq!(
                wide.exact_uniform_box(&window).is_some(),
                answered,
                "span {span}"
            );
            if let Some(mean) = wide.exact_uniform_box(&window) {
                assert_eq!(mean.to_bits(), wide.exact(&window).to_bits(), "span {span}");
            }
        }
        // One small sample next to zeros: the quotient stays below the binade
        // of its sample.
        let tiny = vec![0.; 18]
            .into_iter()
            .chain([f32::from_bits(0x037f_0000)])
            .collect::<Vec<_>>();
        assert_same(&kernel, &tiny);
    }

    #[test]
    fn active_limb_nat_and_u128_certified_weights_match_long_division_oracle() {
        use super::Nat;
        // Cross-limb arithmetic and shifts across 64-bit boundaries.
        let mut a = Nat::from_u64(u64::MAX).shl(64);
        a.add_assign(&Nat::from_u64(0xdead_beef_cafe_babe));
        assert_eq!(a.len, 2);
        assert_eq!(a.high(), Some(127));
        assert_eq!(a.word_u32(0), 0xcafe_babe);
        assert_eq!(a.word_u32(1), 0xdead_beef);
        assert_eq!(a.word_u32(2), u32::MAX);
        assert_eq!(a.word_u32(3), u32::MAX);
        let doubled = a.shl(1);
        let mut halved = doubled.clone();
        halved.shr1_assign();
        assert_eq!(halved, a);
        let mut diff = doubled.clone();
        diff.sub_assign(&a);
        assert_eq!(diff, a);

        // Verify u128 fast path in certified_weights_at matches explicit Nat long division.
        for radius in [0.5, 1.0, 4.0, 12.25, 32.5, 64.0, 128.125] {
            let kernel = RationalKernel::tent(radius).unwrap();
            for precision in [48_u32, 64] {
                if precision == 64 && !(kernel.reach() >= 3 && kernel.coefficient(0).cmp(&kernel.denominator).is_lt()) {
                    continue;
                }
                let fast = kernel.certified_weights_at(precision);
                for (i, &got) in fast.iter().enumerate() {
                    let mut rem = kernel.coefficient(i).shl(precision as usize);
                    let mut div = kernel.denominator.shl(precision as usize);
                    let mut expected = 0_u128;
                    for bit in (0..=precision).rev() {
                        if !rem.cmp(&div).is_lt() {
                            rem.sub_assign(&div);
                            expected |= 1_u128 << bit;
                        }
                        if bit > 0 {
                            div = div.shr(1);
                        }
                    }
                    assert_eq!(got, expected, "radius={radius} precision={precision} tap={i}");
                }
            }
        }
    }
}
