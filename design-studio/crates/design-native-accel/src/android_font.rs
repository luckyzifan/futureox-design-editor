//! Zero-copy Android NDK system font path + TTC face index resolver.
//! On Android 10+ (API 29+), dynamically queries `libandroid.so`'s `AFontMatcher`
//! so the Rust kernel can `mmap` `/system/fonts/*.ttf` / `*.ttc` directly without
//! copying multi-megabyte CJK font blobs across JNI `byte[]` arrays.

use std::path::PathBuf;

#[cfg(not(target_arch = "wasm32"))]
use std::ffi::{CString, c_char};

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_android_match_system_font(
        family_utf8: *const c_char,
        weight: u16,
        italic: i32,
        sample_utf16: *const u16,
        sample_len: usize,
        out_path: *mut c_char,
        out_path_cap: usize,
        out_ttc_index: *mut u32,
    ) -> usize;
}

/// Resolve an Android system font file path and TTC collection index for a
/// generic/system family (`"sans-serif"`, `"serif"`, `"monospace"`), CSS weight
/// (`100..=900`), italic style, and representative text sample (e.g. `"永"` or `"A"`).
/// Returns `None` on non-Android platforms or pre-API-29 devices.
pub fn android_match_system_font_file(
    family: &str,
    weight: u16,
    italic: bool,
    sample_text: &str,
) -> Option<(PathBuf, u32)> {
    if family.is_empty() || family.len() >= 128 || sample_text.is_empty() {
        return None;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let c_family = CString::new(family).ok()?;
        let utf16: Vec<u16> = sample_text.encode_utf16().take(32).collect();
        if utf16.is_empty() {
            return None;
        }
        let mut path_buf = [0_u8; 512];
        let mut ttc_index = 0_u32;
        // SAFETY: `c_family` is NUL-terminated, `utf16` is live for `utf16.len()`,
        // and `path_buf` has 512 writable bytes.
        let written = unsafe {
            futureox_android_match_system_font(
                c_family.as_ptr(),
                weight.clamp(1, 1000),
                i32::from(italic),
                utf16.as_ptr(),
                utf16.len(),
                path_buf.as_mut_ptr().cast::<c_char>(),
                path_buf.len(),
                &mut ttc_index,
            )
        };
        if written == 0 || written >= path_buf.len() {
            return None;
        }
        let path_str = std::str::from_utf8(&path_buf[..written]).ok()?;
        let path = PathBuf::from(path_str);
        if !path.is_absolute() {
            return None;
        }
        return Some((path, ttc_index));
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (weight, italic);
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn android_font_matcher_rejects_invalid_inputs_and_returns_cleanly_off_android() {
        assert!(android_match_system_font_file("", 400, false, "A").is_none());
        assert!(android_match_system_font_file("sans-serif", 400, false, "").is_none());
        #[cfg(not(target_os = "android"))]
        assert!(android_match_system_font_file("sans-serif", 400, false, "永A").is_none());
    }
}
