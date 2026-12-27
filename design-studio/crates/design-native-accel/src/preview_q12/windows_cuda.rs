//! One synchronized stream and at most 16 MiB of reusable scratch per renderer.
use std::{ffi::c_void, ptr::NonNull};

unsafe extern "C" {
    fn futureox_preview_open(count: u32) -> *mut c_void;
    fn futureox_preview_run(handle: *mut c_void, bytes: *mut u8, count: u32) -> i32;
    fn futureox_preview_close(handle: *mut c_void);
}

struct Allocation(NonNull<c_void>, usize);
// SAFETY: no outstanding kernels or transfers at return. CUDA streams and
// allocations may be released on another thread. Dispatch verifies the device.
unsafe impl Send for Allocation {}

impl Drop for Allocation {
    fn drop(&mut self) {
        // SAFETY: this is the unique owner of a successfully opened workspace.
        unsafe { futureox_preview_close(self.0.as_ptr()) }
    }
}

#[derive(Default)]
pub struct WindowsWorkspace(Option<Allocation>);

impl WindowsWorkspace {
    pub fn resident_bytes(&self) -> u64 {
        self.0.as_ref().map_or(0, |a| a.1 as u64)
    }

    pub fn growth(&self, bytes: usize) -> u64 {
        if (1048576..=16777216).contains(&bytes) && super::requested() {
            (bytes as u64).saturating_sub(self.resident_bytes())
        } else {
            0
        }
    }

    pub fn clear(&mut self) {
        self.0 = None;
    }

    pub fn resolve_owned(&mut self, bytes: Vec<u8>) -> Result<Vec<u8>, &'static str> {
        if !(1048576..=16777216).contains(&bytes.len()) || !super::requested() {
            return super::resolve_owned(bytes);
        }
        self.convert(bytes)
    }

    fn convert(&mut self, mut bytes: Vec<u8>) -> Result<Vec<u8>, &'static str> {
        if bytes.is_empty() || bytes.len() > 16777216 || !bytes.len().is_multiple_of(4) {
            return Err("Invalid CUDA preview size");
        }
        // A Q12 pixel with alpha 255 is already resolved. Keep both
        // opaque margins on the host. Still validate the requested CUDA
        // device once, even for a fully opaque first frame.
        let span = transfer_span(&bytes);
        let capacity = span.len().max(4);
        if self.0.as_ref().is_none_or(|a| a.1 < capacity) {
            self.clear();
            // SAFETY: the count is in [1, 4194304]. Null means no ownership.
            let handle = NonNull::new(unsafe { futureox_preview_open((capacity / 4) as u32) })
                .ok_or("CUDA preview allocation failed")?;
            self.0 = Some(Allocation(handle, capacity));
        }
        if span.is_empty() {
            return Ok(bytes);
        }
        let ptr = self.0.as_ref().unwrap().0.as_ptr();
        let active = &mut bytes[span];
        let count = (active.len() / 4) as u32;
        // SAFETY: the exclusive vector covers count pixels. Synchronization
        // precedes every return and failures discard both allocations.
        if unsafe { futureox_preview_run(ptr, active.as_mut_ptr(), count) } != 0 {
            self.clear();
            return Err("CUDA preview conversion failed");
        }
        Ok(bytes)
    }
}

fn transfer_span(bytes: &[u8]) -> std::ops::Range<usize> {
    if crate::CpuFeatures::detect().has(crate::cpu_features::X86_AVX2) {
        // SAFETY: the host feature detector checks CPUID and XGETBV.
        return unsafe { vector_span(bytes) };
    }
    scalar_span(bytes)
}

fn scalar_span(bytes: &[u8]) -> std::ops::Range<usize> {
    let pixels = bytes.chunks_exact(4);
    let Some(first) = pixels.clone().position(|pixel| pixel[3] != 255) else {
        return 0..0;
    };
    let last = pixels.rev().position(|pixel| pixel[3] != 255).unwrap();
    4 * first..bytes.len() - 4 * last
}

#[target_feature(enable = "avx2")]
unsafe fn vector_span(bytes: &[u8]) -> std::ops::Range<usize> {
    use std::arch::x86_64::*;
    let high = _mm256_set1_epi32(0xff00_0000u32 as i32);
    let opaque = |block: &[u8; 32]| {
        // SAFETY: one complete unaligned block of eight pixels.
        let pixels = unsafe { _mm256_loadu_si256(block.as_ptr().cast()) };
        _mm256_testc_si256(pixels, high) != 0
    };
    let (blocks, _) = bytes.as_chunks::<32>();
    let first = blocks.iter().take_while(|block| opaque(block)).count() * 32;
    let (_, blocks) = bytes[first..].as_rchunks::<32>();
    let last = bytes.len()
        - blocks
            .iter()
            .rev()
            .take_while(|block| opaque(block))
            .count()
            * 32;
    let span = scalar_span(&bytes[first..last]);
    if span.is_empty() {
        0..0
    } else {
        first + span.start..first + span.end
    }
}

#[test]
fn opaque_includes_every_alpha_and_tail() {
    for count in 1..=35 {
        let mut pixels = vec![255; count * 4 + 1];
        let bytes = &mut pixels[1..];
        for i in 0..count {
            bytes[i * 4] = 0;
            assert!(transfer_span(bytes).is_empty());
            bytes[i * 4 + 3] = 254;
            assert_eq!(transfer_span(bytes), 4 * i..4 * (i + 1));
            bytes[3] = 0;
            assert_eq!(transfer_span(bytes), 0..4 * (i + 1));
            bytes[3] = 255;
            bytes[i * 4 + 3] = 255;
        }
    }
}

#[test]
#[ignore = "Windows x64 CUDA hardware and AVX2; measure transfers including 4K bands"]
fn measure_preview_crossover() {
    use super::{futureox_cpp_simd_preview_q12_rgba8, scalar, windows_avx2};
    use std::time::Instant;
    let mut gpu = WindowsWorkspace::default();
    assert!(super::requested());
    for (width, height) in [
        (512, 512),
        (1280, 720),
        (1920, 1080),
        (2560, 1440),
        (2048, 2048),
        (3840, 2160),
    ] {
        for solid in [false, true] {
            let n = width * height;
            let input: Vec<_> = (0..n)
                .flat_map(|p| {
                    let mut c = (p as u32).wrapping_mul(0x9e37_79b9).to_le_bytes();
                    if solid {
                        c[3] = 255;
                    }
                    c
                })
                .collect();
            let mut expected = input.clone();
            scalar(&mut expected);
            let mut us = [vec![], vec![], vec![]];
            for round in 0..13 {
                for path in 0..3 {
                    let id = (round + path) % 3;
                    let mut parts: Vec<_> = input.chunks(16 << 20).map(|s| s.to_vec()).collect();
                    let start = Instant::now();
                    for part in &mut parts {
                        match id {
                            // SAFETY: complete owned 4-byte pixels.
                            0 => unsafe {
                                futureox_cpp_simd_preview_q12_rgba8(
                                    part.as_mut_ptr(),
                                    part.len() / 4,
                                )
                            },
                            1 => assert!(windows_avx2::try_resolve(part)),
                            _ => *part = gpu.convert(std::mem::take(part)).unwrap(),
                        }
                    }
                    if round != 0 {
                        us[id].push(start.elapsed().as_micros());
                    }
                    assert!(parts.iter().flatten().eq(expected.iter()));
                    assert!(gpu.resident_bytes() <= 16 << 20);
                }
            }
            eprintln!("q12 {width} {height} {solid} {us:?}");
        }
    }
}

#[test]
fn reusable_preview_is_exact_and_bounded() {
    let mut pool = WindowsWorkspace::default();
    for count in [65536, 65535, 1048576, 262144, 17] {
        let mut src: Vec<_> = (0..count)
            .flat_map(|i| [i as u8, !(i as u8), 37, (i >> 8) as u8])
            .collect();
        let ptr = src.as_ptr();
        let mut expected = src.clone();
        super::scalar(&mut expected);
        src = pool.convert(src).unwrap();
        assert!(src == expected);
        assert_eq!(src.as_ptr(), ptr);
    }
    assert_eq!(pool.resident_bytes(), 4194304 - 256 * 4);
    assert!(pool.convert(vec![1; 7]).is_err());
    assert!(pool.convert(vec![1; 16777220]).is_err());
    pool.clear();
    assert_eq!(pool.resident_bytes(), 0);
}
