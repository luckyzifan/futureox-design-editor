//! Eight Windows x86/x64 preview pixels per iteration. This operation uses
//! integer half-up rounding. Ordinary byte display and HDR use other rules.
#[cfg(target_arch = "x86")]
use std::arch::x86::*;
#[cfg(target_arch = "x86_64")]
use std::arch::x86_64::*;

// floor((510*c + a)/(2*a)) == floor((255*c + floor(a/2))/a).
// Clamp c to a before multiplying. For 1 <= a <= 255 the maximum
// numerator is 65152. Rounding the Q24 reciprocal up adds strictly less
// than 65152/2^24 < 1/255 to the quotient, too little to cross the next
// integer boundary. The quotient stays below 256, so the product fits
// in u32. A zero alpha selects a zero multiplier.
const SCALE: [i32; 256] = {
    let mut table = [0; 256];
    let mut a = 1;
    while a < table.len() {
        table[a] = (1u32 << 24).div_ceil(a as u32) as i32;
        a += 1;
    }
    table
};

pub(super) fn try_resolve(bytes: &mut [u8]) -> bool {
    if bytes.len() < 32 || !crate::CpuFeatures::detect().has(crate::cpu_features::X86_AVX2) {
        return false;
    }
    // SAFETY: the shared detector checks CPUID and XGETBV before publishing AVX2.
    unsafe { convert(bytes) }
    true
}

#[target_feature(enable = "avx2")]
unsafe fn convert(bytes: &mut [u8]) {
    let (blocks, tail) = bytes.as_chunks_mut::<32>();
    let high = _mm256_set1_epi32(0xff00_0000u32 as i32);
    let low = _mm256_set1_epi32(255);
    for block in blocks {
        // SAFETY: one complete 32-byte block. The gather index is an
        // unsigned byte extracted from each dword, within the 256 entries.
        let pixel = unsafe { _mm256_loadu_si256(block.as_ptr().cast()) };
        if _mm256_testc_si256(pixel, high) != 0 {
            continue;
        }
        let a = _mm256_srli_epi32::<24>(pixel);
        let m = unsafe { _mm256_i32gather_epi32::<4>(SCALE.as_ptr(), a) };
        let half = _mm256_srli_epi32::<1>(a);
        let channel = |v| {
            let c = _mm256_min_epu32(_mm256_and_si256(v, low), a);
            let n = _mm256_add_epi32(_mm256_sub_epi32(_mm256_slli_epi32::<8>(c), c), half);
            _mm256_srli_epi32::<24>(_mm256_mullo_epi32(n, m))
        };
        let rg = _mm256_or_si256(
            channel(pixel),
            _mm256_slli_epi32::<8>(channel(_mm256_srli_epi32::<8>(pixel))),
        );
        let ba = _mm256_or_si256(
            _mm256_slli_epi32::<16>(channel(_mm256_srli_epi32::<16>(pixel))),
            _mm256_and_si256(pixel, high),
        );
        // SAFETY: same exclusively borrowed full block, unaligned store.
        unsafe { _mm256_storeu_si256(block.as_mut_ptr().cast(), _mm256_or_si256(rg, ba)) };
    }
    super::scalar(tail);
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "manual, alternating Windows x86/x64 preview measurement"]
    fn compare_windows_preview() {
        use super::super::{futureox_cpp_simd_preview_q12_rgba8, scalar};
        use std::time::Instant;
        assert!(crate::CpuFeatures::detect().has(crate::cpu_features::X86_AVX2));
        let paths = if cfg!(all(feature = "cuda-preview", target_arch = "x86_64")) {
            3
        } else {
            2
        };
        for (count, opaque) in [
            (512 * 512, false),
            (1920 * 1080, false),
            (1920 * 1080, true),
        ] {
            let input: Vec<u8> = (0..count)
                .flat_map(|i: u32| {
                    let mut p = i.wrapping_mul(0x9e37_79b9).to_le_bytes();
                    if opaque {
                        p[3] = 255;
                    }
                    p
                })
                .collect();
            let mut expected = input.clone();
            scalar(&mut expected);
            let mut times = vec![Vec::new(); paths];
            for round in 0..=12 {
                for k in 0..paths {
                    let id = if round % 2 == 0 { k } else { paths - k - 1 };
                    let mut frame = input.clone();
                    let start = Instant::now();
                    match id {
                        // SAFETY: complete, writable RGBA pixels, original SSE2 dispatch.
                        0 => unsafe {
                            futureox_cpp_simd_preview_q12_rgba8(frame.as_mut_ptr(), count as usize)
                        },
                        1 => assert!(super::try_resolve(&mut frame)),
                        #[cfg(all(feature = "cuda-preview", target_arch = "x86_64"))]
                        2 => frame = super::super::cuda::convert(&frame).unwrap(),
                        _ => unreachable!(),
                    }
                    let micros = start.elapsed().as_micros();
                    assert!(frame == expected);
                    if round > 0 {
                        times[id].push(micros);
                    }
                }
            }
            for (name, mut values) in ["previous", "avx2", "cuda"].iter().zip(times) {
                values.sort_unstable();
                eprintln!("pixels={count} opaque={opaque} {name} us={values:?}");
            }
        }
    }

    #[test]
    fn every_pair_at_unaligned_offsets_and_every_tail() {
        if !crate::CpuFeatures::detect().has(crate::cpu_features::X86_AVX2) {
            return;
        }
        let mut bytes = vec![0x8d; 31];
        for c in 0..=255u8 {
            for a in 0..=255u8 {
                bytes.extend([c, !c, c.rotate_left(3), a]);
            }
        }
        bytes.extend([0xff; 32]);
        for tail in 0..8 {
            let mut frame = bytes.clone();
            frame.extend_from_slice(&[39, 91, 140, 157].repeat(tail));
            let end = frame.len();
            frame.extend([0xab; 9]);
            let mut expected = frame.clone();
            super::super::scalar(&mut expected[31..end]);
            assert!(super::try_resolve(&mut frame[31..end]));
            assert!(frame == expected, "tail {tail}");
        }
    }
}
