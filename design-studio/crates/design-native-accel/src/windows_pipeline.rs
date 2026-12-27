//! Windows sidecar pipeline artifacts. Only device-generated data and
//! validated built-in shaders enter this cache. Never accept policy or
//! shader bytes from a render request.
use sha2::{Digest, Sha256};
use std::ptr::{null, null_mut};
use windows_sys::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};

const LIMIT: usize = 8 << 20;

mod dx_fragment;
pub use dx_fragment::preview::{PREVIEW_LIMIT, Q12Pipeline};
pub use dx_fragment::{Dx12Fragments, Fragment};

// Use current-user DPAPI integrity protection with a different context
// for each cache key. Missing, stale or damaged artifacts are cold misses.
fn protect(bytes: &[u8], key: &str, encode: bool) -> Option<Vec<u8>> {
    if bytes.is_empty() || bytes.len() > LIMIT || key.len() != 64 {
        return None;
    }
    let blob = |data: &[u8]| CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr().cast_mut(),
    };
    let input = blob(bytes);
    let context = blob(key.as_bytes());
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: The input and entropy are borrowed read-only for one synchronous
    // system call. No prompts are permitted. A successful call transfers one
    // LocalAlloc buffer to us; copy it before releasing it with LocalFree.
    unsafe {
        let ok = if encode {
            CryptProtectData(
                &input,
                null(),
                &context,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                &context,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 || out.pbData.is_null() {
            return None;
        }
        let len = out.cbData as usize;
        let result = (1..=LIMIT)
            .contains(&len)
            .then(|| std::slice::from_raw_parts(out.pbData, len).to_vec());
        windows_sys::Win32::Foundation::LocalFree(out.pbData.cast());
        result
    }
}

pub fn vulkan_cache(
    device: &wgpu::Device,
    key: &str,
    sealed: Option<&[u8]>,
) -> Option<(wgpu::PipelineCache, Option<[u8; 32]>)> {
    if !device.features().contains(wgpu::Features::PIPELINE_CACHE) {
        return None;
    }
    let data = sealed.and_then(|blob| protect(blob, key, false));
    // SAFETY: Only pass data returned by PipelineCache::get_data on this
    // user's host, authenticated for the same device, driver and shader key.
    // wgpu additionally verifies its own header and Vulkan cache UUID.
    let cache = unsafe {
        device.create_pipeline_cache(&wgpu::PipelineCacheDescriptor {
            label: Some("Windows Vulkan pipelines"),
            data: data.as_deref(),
            fallback: true,
        })
    };
    Some((cache, data.map(|bytes| Sha256::digest(bytes).into())))
}

pub fn changed_vulkan_cache(
    cache: &wgpu::PipelineCache,
    key: &str,
    initial: Option<[u8; 32]>,
) -> Option<Vec<u8>> {
    let data = cache.get_data()?;
    if data.len() > LIMIT
        || initial.is_some_and(|hash| hash == <[u8; 32]>::from(Sha256::digest(&data)))
    {
        return None;
    }
    protect(&data, key, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_modified_cross_key_and_unsealed_blobs() {
        let key = "a".repeat(64);
        let mut sealed = protect(b"sample", &key, true).unwrap();
        assert_eq!(protect(&sealed, &key, false).unwrap(), b"sample");
        assert!(protect(&sealed, &"b".repeat(64), false).is_none());
        *sealed.last_mut().unwrap() ^= 1;
        assert!(protect(&sealed, &key, false).is_none());
        assert!(protect(b"plain", &key, false).is_none());
        assert!(protect(&[], &key, true).is_none());
    }
}
