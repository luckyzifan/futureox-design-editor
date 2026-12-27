//! Minified pixel preview only. Host selects this accelerator at launch.
//! No driver or CUDA library is needed by a normal desktop or WASM build.
#[cfg(all(windows, any(target_arch = "x86", target_arch = "x86_64")))]
mod windows_avx2;
#[cfg(all(windows, target_arch = "x86_64", feature = "cuda-preview"))]
mod windows_cuda;
#[cfg(all(windows, target_arch = "x86_64", feature = "cuda-preview"))]
pub use windows_cuda::WindowsWorkspace;

#[cfg(all(
    feature = "cuda-preview",
    target_arch = "x86_64",
    any(target_os = "linux", target_os = "windows")
))]
mod cuda {
    unsafe extern "C" {
        fn futureox_cuda_preview_q12(src: *const u8, dst: *mut u8, count: u32) -> i32;
    }
    pub(super) fn convert(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
        if bytes.is_empty() || bytes.len() > 16 * 1024 * 1024 || !bytes.len().is_multiple_of(4) {
            return Err("Invalid CUDA preview size");
        }
        let mut result = Vec::new();
        result
            .try_reserve_exact(bytes.len())
            .map_err(|_| "CUDA preview allocation failed")?;
        // SAFETY: count is bounded, the input and distinct output capacity
        // cover count * 4 bytes. The stream finishes before returning.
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
        // SAFETY: success includes copying every byte back and synchronizing
        // the stream. Failed or partial copies never publish a length.
        unsafe { result.set_len(bytes.len()) };
        Ok(result)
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
        assert!(convert(&src).unwrap() == reference);
        assert!(convert(&[]).is_err());
        assert!(convert(&src[..3]).is_err());
    }
}

#[cfg(not(target_arch = "wasm32"))]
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

#[cfg(not(target_arch = "wasm32"))]
fn requested() -> bool {
    static CUDA: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *CUDA.get_or_init(|| std::env::var("FUTUREOX_CUDA_PREVIEW").as_deref() == Ok("1"))
}

fn cuda_output(bytes: &[u8]) -> Result<Option<Vec<u8>>, &'static str> {
    if !bytes.len().is_multiple_of(4) {
        return Err("Invalid Q12 preview length");
    }
    #[cfg(not(target_arch = "wasm32"))]
    if (1048576..=16777216).contains(&bytes.len()) {
        if requested() {
            #[cfg(all(
                feature = "cuda-preview",
                target_arch = "x86_64",
                any(target_os = "linux", target_os = "windows")
            ))]
            return cuda::convert(bytes).map(Some);
            #[cfg(not(all(
                feature = "cuda-preview",
                target_arch = "x86_64",
                any(target_os = "linux", target_os = "windows")
            )))]
            return Err("CUDA preview was requested but is unavailable in this build");
        }
    }
    Ok(None)
}

/// Reuse the host buffer on CPU, or transfer ownership of the completed
/// device copy without copying a second time into the input allocation.
pub fn resolve_owned(mut bytes: Vec<u8>) -> Result<Vec<u8>, &'static str> {
    if let Some(result) = cuda_output(&bytes)? {
        return Ok(result);
    }
    on_cpu(&mut bytes);
    Ok(bytes)
}

pub fn resolve(bytes: &mut [u8]) -> Result<(), &'static str> {
    if let Some(result) = cuda_output(bytes)? {
        bytes.copy_from_slice(&result);
    } else {
        on_cpu(bytes);
    }
    Ok(())
}

fn on_cpu(bytes: &mut [u8]) {
    #[cfg(all(windows, any(target_arch = "x86", target_arch = "x86_64")))]
    if windows_avx2::try_resolve(bytes) {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    if bytes.len() >= 32 {
        // SAFETY: `bytes.len()` is a multiple of 4 and the native kernel writes
        // exactly `bytes.len() / 4` RGBA8 pixels in place without allocating.
        unsafe {
            futureox_cpp_simd_preview_q12_rgba8(bytes.as_mut_ptr(), bytes.len() / 4);
        }
        return;
    }
    scalar(bytes);
}

#[cfg(test)]
mod tests {
    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    #[ignore = "run in a dedicated process with FUTUREOX_CUDA_PREVIEW=1"]
    fn requested_cuda_is_exact_or_explicitly_unavailable() {
        assert_eq!(std::env::var("FUTUREOX_CUDA_PREVIEW").as_deref(), Ok("1"));
        let mut input = vec![0u8; 1048576];
        for (i, p) in input.chunks_exact_mut(4).enumerate() {
            p.copy_from_slice(&[i as u8, !(i as u8), 37, (i >> 8) as u8]);
        }
        let result = super::resolve_owned(input.clone());
        #[cfg(feature = "cuda-preview")]
        {
            super::scalar(&mut input);
            assert!(result.unwrap() == input);
        }
        #[cfg(not(feature = "cuda-preview"))]
        {
            assert_eq!(
                result.unwrap_err(),
                "CUDA preview was requested but is unavailable in this build"
            );
            let original = input.clone();
            assert!(super::resolve(&mut input).is_err());
            assert!(input == original);
        }
    }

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
        let ptr = all.as_ptr();
        let owned = super::resolve_owned(all).unwrap();
        assert_eq!(ptr, owned.as_ptr());
        assert!(owned == expected);
        assert!(super::resolve_owned(vec![0; 3]).is_err());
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
