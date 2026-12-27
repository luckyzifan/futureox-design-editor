#![cfg(all(windows, target_arch = "x86_64", feature = "cuda-preview"))]
use futureox_design_native_accel::preview_q12::WindowsWorkspace;
use std::time::Instant;

// Measure only dispatch, transfers and synchronization on an already
// initialized workspace. Prepare and validate every pixel outside timing.
#[test]
#[ignore = "Requires Windows CUDA hardware and FUTUREOX_CUDA_PREVIEW=1"]
fn sparse_transfer() {
    assert_eq!(std::env::var("FUTUREOX_CUDA_PREVIEW").as_deref(), Ok("1"));
    for (width, height) in [(1920, 1080), (3840, 2160)] {
        let mut input = vec![255u8; width * height * 4];
        let mut expected = input.clone();
        for i in width * height * 7 / 16..width * height * 9 / 16 {
            input[i * 4..i * 4 + 4].copy_from_slice(&[3, 17, 32, 51]);
            expected[i * 4..i * 4 + 4].copy_from_slice(&[15, 85, 160, 51]);
        }
        let mut gpu = WindowsWorkspace::default();
        let mut times = Vec::new();
        for round in 0..13 {
            let mut parts: Vec<_> = input.chunks(16 << 20).map(|s| s.to_vec()).collect();
            let start = Instant::now();
            for part in &mut parts {
                *part = gpu.resolve_owned(std::mem::take(part)).unwrap();
            }
            let us = start.elapsed().as_micros();
            if round != 0 {
                times.push(us);
            }
            assert!(parts.iter().flatten().eq(expected.iter()));
            assert!((1..=16 << 20).contains(&gpu.resident_bytes()));
        }
        eprintln!("sparse {width} {height} {} {times:?}", gpu.resident_bytes());
    }
}
