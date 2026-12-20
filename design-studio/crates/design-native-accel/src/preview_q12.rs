//! Minified pixel preview only. Host selects this accelerator at launch.
//! No driver or CUDA library is needed by a normal desktop or WASM build.
#[cfg(all(
    feature = "cuda-preview",
    target_arch = "x86_64",
    any(target_os = "linux", target_os = "windows")
))]
mod cuda {
    unsafe extern "C" {
        fn futureox_cuda_preview_q12(src: *const u8, dst: *mut u8, count: u32) -> i32;
    }
    pub(super) fn run(bytes: &mut [u8]) -> Result<(), &'static str> {
        if bytes.is_empty() || bytes.len() > 16 * 1024 * 1024 || !bytes.len().is_multiple_of(4) {
            return Err("Invalid CUDA preview size");
        }
        let mut result = Vec::new();
        result
            .try_reserve_exact(bytes.len())
            .map_err(|_| "CUDA preview allocation failed")?;
        result.resize(bytes.len(), 0);
        // SAFETY: count is bounded and both arrays have exactly count * 4
        // bytes. The stream finishes before the function returns. Never
        // expose partially copied output after a driver or launch failure.
        let status = unsafe {
            futureox_cuda_preview_q12(
                bytes.as_ptr(),
                result.as_mut_ptr(),
                (bytes.len() / 4) as u32,
            )
        };
        if status != 0 {
            return Err("CUDA preview conversion failed");
        }
        bytes.copy_from_slice(&result);
        Ok(())
    }

    #[test]
    fn exhaustive_alpha_and_channel_pairs_on_cuda() {
        let mut src = Vec::new();
        for a in 0..=255u8 {
            for v in 0..=255u8 {
                src.extend([v, 255 - v, v.rotate_left(1), a]);
            }
        }
        let mut reference = src.clone();
        super::scalar(&mut reference);
        run(&mut src).unwrap();
        assert!(src == reference);
    }
}

#[cfg(all(not(target_arch = "wasm32"), target_arch = "aarch64"))]
unsafe extern "C" {
    fn futureox_cpp_simd_preview_q12_rgba8(rgba: *mut u8, pixel_count: usize);
}

fn scalar(bytes: &mut [u8]) {
    for p in bytes.chunks_exact_mut(4) {
        let alpha = u32::from(p[3]);
        for channel in &mut p[..3] {
            *channel = if alpha == 0 {
                0
            } else {
                ((u32::from(*channel) * 510 + alpha) / (alpha * 2)).min(255) as u8
            };
        }
    }
}

pub fn resolve(bytes: &mut [u8]) -> Result<(), &'static str> {
    if !bytes.len().is_multiple_of(4) {
        return Err("Invalid Q12 preview length");
    }
    #[cfg(not(target_arch = "wasm32"))]
    if (1048576..=16777216).contains(&bytes.len()) {
        static CUDA: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        if *CUDA.get_or_init(|| std::env::var("FUTUREOX_CUDA_PREVIEW").as_deref() == Ok("1")) {
            #[cfg(all(
                feature = "cuda-preview",
                target_arch = "x86_64",
                any(target_os = "linux", target_os = "windows")
            ))]
            return cuda::run(bytes);
            #[cfg(not(all(
                feature = "cuda-preview",
                target_arch = "x86_64",
                any(target_os = "linux", target_os = "windows")
            )))]
            return Err("CUDA preview was requested but is unavailable in this build");
        }
    }
    #[cfg(all(not(target_arch = "wasm32"), target_arch = "aarch64"))]
    if bytes.len() >= 32 {
        // SAFETY: `bytes.len()` is a multiple of 4 and the native kernel writes
        // exactly `bytes.len() / 4` RGBA8 pixels in place without allocating.
        unsafe {
            futureox_cpp_simd_preview_q12_rgba8(bytes.as_mut_ptr(), bytes.len() / 4);
        }
        return Ok(());
    }
    scalar(bytes);
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn exact_preview_bytes_and_rejected_tail() {
        let mut pixels = [36, 72, 108, 136, 255, 95, 20, 0, 129, 250, 255, 1];
        let original = pixels;
        assert!(super::resolve(&mut pixels[..11]).is_err());
        assert_eq!(pixels, original);
        super::resolve(&mut pixels).unwrap();
        assert_eq!(pixels, [68, 135, 203, 136, 0, 0, 0, 0, 255, 255, 255, 1]);
    }

    #[test]
    fn native_preview_matches_scalar_for_all_65536_pairs_and_tails() {
        let mut all = Vec::with_capacity(256 * 256 * 4);
        for alpha in 0..=255u8 {
            for channel in 0..=255u8 {
                all.extend([channel, 255 - channel, channel.rotate_left(1), alpha]);
            }
        }
        let mut expected = all.clone();
        super::scalar(&mut expected);
        let mut actual = all.clone();
        super::resolve(&mut actual).unwrap();
        assert_eq!(actual, expected);

        for pixels in 0..=40usize {
            let mut source: Vec<u8> = (0..pixels * 4)
                .map(|index| ((index * 37 + 11) & 0xFF) as u8)
                .collect();
            let mut reference = source.clone();
            super::scalar(&mut reference);
            super::resolve(&mut source).unwrap();
            assert_eq!(source, reference, "pixel_count={pixels}");
        }
    }
}
