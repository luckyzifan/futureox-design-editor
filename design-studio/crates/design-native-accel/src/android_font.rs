//! Zero-copy Android NDK / Linux fontconfig system font path resolvers and
//! TTC face index resolution. On Android 10+ (API 29+), dynamically queries
//! `libandroid.so`'s `AFontMatcher` so the Rust kernel can `mmap`
//! `/system/fonts/*.ttf` / `*.ttc` directly without copying multi-megabyte CJK
//! font blobs across JNI `byte[]` arrays. On Linux, dynamically queries
//! `libfontconfig.so.1` for the same host-owned path handoff; callers still
//! verify the path and OpenType name table before installing a face.

use std::path::PathBuf;
use unicode_segmentation::UnicodeSegmentation;

#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
const FONT_MATCH_PATH_CAP: usize = 1024;
#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
const ANDROID_SAMPLE_UTF16_LIMIT: usize = 32;

#[cfg(not(target_arch = "wasm32"))]
use std::ffi::{CString, c_char};

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_android_match_system_font_run(
        family_utf8: *const c_char,
        weight: u16,
        italic: i32,
        sample_utf16: *const u16,
        sample_len: usize,
        out_path: *mut c_char,
        out_path_cap: usize,
        out_ttc_index: *mut u32,
        out_matched_utf16: *mut u32,
    ) -> usize;
    fn futureox_linux_match_system_font(
        family_utf8: *const c_char,
        weight: u16,
        italic: i32,
        out_path: *mut c_char,
        out_path_cap: usize,
        out_ttc_index: *mut u32,
    ) -> usize;
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AndroidSystemFontMatch {
    pub path: PathBuf,
    pub ttc_index: u32,
    /// NDK `runLengthOut`: UTF-16 code units covered by the selected font from
    /// the start of the clamped sample, never exceeding its length.
    pub matched_utf16_len: u32,
}

/// Complete extended grapheme clusters that fit in `max_units` UTF-16 code
/// units. A trailing surrogate pair, combining mark, variation selector or
/// ZWJ emoji sequence is never split across the truncation boundary.
#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
pub(crate) fn utf16_grapheme_prefix(sample_text: &str, max_units: usize) -> Vec<u16> {
    let mut out = Vec::new();
    if max_units == 0 {
        return out;
    }
    for grapheme in sample_text.graphemes(true) {
        let count = grapheme.encode_utf16().count();
        if count == 0 {
            continue;
        }
        if out.len() + count > max_units {
            break;
        }
        out.extend(grapheme.encode_utf16());
    }
    out
}

/// Resolve an Android system font file path, TTC collection index and NDK
/// matched-run length for a generic/system family (`"sans-serif"`, `"serif"`,
/// `"monospace"`), CSS weight (`100..=900`), italic style, and representative
/// text sample (e.g. U+6C38 or `"A"`). Returns `None` on non-Android platforms
/// or pre-API-29 devices.
pub fn android_match_system_font(
    family: &str,
    weight: u16,
    italic: bool,
    sample_text: &str,
) -> Option<AndroidSystemFontMatch> {
    if family.is_empty() || family.len() >= 128 || sample_text.is_empty() {
        return None;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let c_family = CString::new(family).ok()?;
        let utf16 = utf16_grapheme_prefix(sample_text, ANDROID_SAMPLE_UTF16_LIMIT);
        if utf16.is_empty() {
            return None;
        }
        let mut path_buf = [0_u8; FONT_MATCH_PATH_CAP];
        let mut ttc_index = 0_u32;
        let mut matched_utf16 = 0_u32;
        // SAFETY: `c_family` is NUL-terminated, `utf16` is live for `utf16.len()`,
        // `path_buf` has `FONT_MATCH_PATH_CAP` writable bytes, and the two out
        // pointers reference stack storage.
        let written = unsafe {
            futureox_android_match_system_font_run(
                c_family.as_ptr(),
                weight.clamp(1, 1000),
                i32::from(italic),
                utf16.as_ptr(),
                utf16.len(),
                path_buf.as_mut_ptr().cast::<c_char>(),
                path_buf.len(),
                &mut ttc_index,
                &mut matched_utf16,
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
        Some(AndroidSystemFontMatch {
            path,
            ttc_index,
            matched_utf16_len: matched_utf16.min(utf16.len() as u32),
        })
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (weight, italic);
        None
    }
}

/// Backwards-compatible file/index wrapper around [`android_match_system_font`].
pub fn android_match_system_font_file(
    family: &str,
    weight: u16,
    italic: bool,
    sample_text: &str,
) -> Option<(PathBuf, u32)> {
    android_match_system_font(family, weight, italic, sample_text)
        .map(|matched| (matched.path, matched.ttc_index))
}

/// Resolve a Linux family/style through dynamically loaded fontconfig.
/// Linux-only; other hosts compile the C stub and return `None`.
pub fn linux_match_system_font_file(
    family: &str,
    weight: u16,
    italic: bool,
) -> Option<(PathBuf, u32)> {
    if family.is_empty() || family.len() >= 128 {
        return None;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let c_family = CString::new(family).ok()?;
        let mut path_buf = [0_u8; FONT_MATCH_PATH_CAP];
        let mut ttc_index = 0_u32;
        // SAFETY: `c_family` is NUL-terminated, `path_buf` has
        // `FONT_MATCH_PATH_CAP` writable bytes, and `ttc_index` is valid.
        let written = unsafe {
            futureox_linux_match_system_font(
                c_family.as_ptr(),
                weight.clamp(1, 1000),
                i32::from(italic),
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
        Some((path, ttc_index))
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
    fn android_sample_truncation_keeps_complete_grapheme_clusters_and_surrogates() {
        // The historical bug cut after 31 ASCII chars plus the high surrogate
        // of a 2-unit emoji, producing an unpaired D83D code unit.
        let sample = format!("{}😀", "a".repeat(31));
        let units = utf16_grapheme_prefix(&sample, 32);
        assert_eq!(units.len(), 31);
        assert!(String::from_utf16(&units).is_ok());

        let sample = format!("{}😀", "a".repeat(30));
        let units = utf16_grapheme_prefix(&sample, 32);
        assert_eq!(units.len(), 32);
        assert_eq!(String::from_utf16(&units).unwrap(), sample);

        // A combining cluster that does not fit is dropped whole.
        let sample = format!("{}e\u{0301}", "a".repeat(31));
        let units = utf16_grapheme_prefix(&sample, 32);
        assert_eq!(String::from_utf16(&units).unwrap(), "a".repeat(31));

        // A ZWJ family emoji is one extended grapheme cluster (11 UTF-16 units).
        let family = "👨\u{200d}👩\u{200d}👧\u{200d}👦";
        let sample = format!("{}👨\u{200d}👩\u{200d}👧\u{200d}👦", "x".repeat(21));
        let units = utf16_grapheme_prefix(&sample, 32);
        assert_eq!(units.len(), 32);
        assert_eq!(String::from_utf16(&units).unwrap(), sample);
        let sample = format!("{}👨\u{200d}👩\u{200d}👧\u{200d}👦", "x".repeat(22));
        let units = utf16_grapheme_prefix(&sample, 32);
        assert_eq!(String::from_utf16(&units).unwrap(), "x".repeat(22));
        assert!(utf16_grapheme_prefix(family, 0).is_empty());
    }

    #[test]
    fn android_font_matcher_rejects_invalid_inputs_and_returns_cleanly_off_android() {
        assert!(android_match_system_font_file("", 400, false, "A").is_none());
        assert!(android_match_system_font_file("sans-serif", 400, false, "").is_none());
        #[cfg(not(target_os = "android"))]
        assert!(android_match_system_font_file("sans-serif", 400, false, "永A").is_none());
        #[cfg(not(target_os = "linux"))]
        assert!(linux_match_system_font_file("DejaVu Sans", 400, false).is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_fontconfig_match_stays_under_trusted_roots_when_available() {
        if let Some((path, _index)) = linux_match_system_font_file("DejaVu Sans", 400, false) {
            let canonical = path.canonicalize().unwrap();
            assert!(canonical.is_absolute());
            assert!(
                [
                    "/usr/share/fonts",
                    "/usr/local/share/fonts",
                    "/run/host/fonts",
                    "/run/host/user-fonts",
                ]
                .iter()
                .any(|root| canonical.starts_with(root)),
                "fontconfig path {} escaped fixed roots",
                canonical.display()
            );
        }
    }
}
