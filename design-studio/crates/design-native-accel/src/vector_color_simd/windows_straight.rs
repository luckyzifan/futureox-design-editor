//! Exact straight RGBA32F to RGBA8. Leave the portable baseline unchanged.
#[cfg(target_arch = "x86")]
use std::arch::x86::*;
#[cfg(target_arch = "x86_64")]
use std::arch::x86_64::*;
use std::mem::MaybeUninit;

pub(super) fn convert(src: &[f32], dst: &mut [MaybeUninit<u8>]) -> Option<usize> {
    if src.len() < 32 || !crate::CpuFeatures::detect().has(crate::cpu_features::X86_AVX2) {
        return Some(0);
    }
    // SAFETY: CPUID + XGETBV verified by CpuFeatures. Only full blocks are used.
    unsafe { blocks(src, dst) }
}

#[target_feature(enable = "avx2")]
unsafe fn blocks(src: &[f32], dst: &mut [MaybeUninit<u8>]) -> Option<usize> {
    let exp = _mm256_set1_epi32(0x7f800000);
    let order = _mm256_setr_epi32(0, 4, 1, 5, 2, 6, 3, 7);
    let mut used = 0;
    for (input, output) in src
        .as_chunks::<32>()
        .0
        .iter()
        .zip(dst.as_chunks_mut::<32>().0)
    {
        let mut invalid = _mm256_setzero_si256();
        // Keep all four conversions in the AVX2 function even at opt-level 1.
        // A closure here generates four calls and vzeroupper per block.
        macro_rules! quantize {
            ($group:expr) => {{
                let v: &[f32; 8] = $group;
                // SAFETY: each group contains eight initialized f32 channels.
                let v = unsafe { _mm256_loadu_ps(v.as_ptr()) };
                let bits = _mm256_and_si256(_mm256_castps_si256(v), exp);
                invalid = _mm256_or_si256(invalid, _mm256_cmpeq_epi32(bits, exp));
                let unit = _mm256_min_ps(_mm256_max_ps(v, _mm256_setzero_ps()), _mm256_set1_ps(1.));
                let scaled = _mm256_mul_ps(unit, _mm256_set1_ps(255.));
                // Compare the residual. Adding 0.5 could round the predecessor
                // of a tie up to the next integer before truncation.
                let base = _mm256_cvttps_epi32(scaled);
                let frac = _mm256_sub_ps(scaled, _mm256_cvtepi32_ps(base));
                let up = _mm256_cmp_ps::<_CMP_GE_OQ>(frac, _mm256_set1_ps(0.5));
                _mm256_sub_epi32(base, _mm256_castps_si256(up))
            }};
        }
        let groups = input.as_chunks::<8>().0;
        let a = quantize!(&groups[0]);
        let b = quantize!(&groups[1]);
        let c = quantize!(&groups[2]);
        let d = quantize!(&groups[3]);
        if _mm256_movemask_epi8(invalid) != 0 {
            return None;
        }
        let packed = _mm256_packus_epi16(_mm256_packs_epi32(a, b), _mm256_packs_epi32(c, d));
        // SAFETY: exclusive 32-byte block. Undo the 128-bit lane partition.
        unsafe {
            _mm256_storeu_si256(
                output.as_mut_ptr().cast(),
                _mm256_permutevar8x32_epi32(packed, order),
            )
        };
        used += 32;
    }
    Some(used)
}

#[test]
fn straight_readback_matches_all_ties_tails_and_rejects_invalid_lanes() {
    let mut src = vec![-0., f32::MIN, f32::MAX];
    for i in 0..255 {
        let v = (i as f32 + 0.5) / 255.;
        src.extend([v.next_down(), v, v.next_up()]);
    }
    for offset in 0..32 {
        let mut dst = vec![37; offset];
        let input = &src[offset..];
        super::append_straight_rgba8(input, &mut dst).unwrap();
        assert_eq!(
            &dst[offset..],
            super::scalar_f32_straight_rgba8(input).unwrap()
        );
        for invalid in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let mut bad = input.to_vec();
            bad[32 + offset] = invalid;
            let before = dst.clone();
            assert!(super::append_straight_rgba8(&bad, &mut dst).is_none());
            assert_eq!(before, dst);
        }
    }
}
