#ifndef FUTUREOX_ANDROID_FONT_NDK_H
#define FUTUREOX_ANDROID_FONT_NDK_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Dynamically resolves Android API 29+ NDK `AFontMatcher` symbols from
// `libandroid.so` (safe on API 21+ without link-time symbol failure) and matches
// a system font file path (e.g. `/system/fonts/NotoSansCJK-Regular.ttc`) plus
// its TTC collection index so Rust can `mmap` it directly with zero Java copies.
// Returns the UTF-8 byte length written to `out_path` (> 0) on success, or 0 if
// unavailable / unsupported on the current OS.
size_t futureox_android_match_system_font(
    const char* family_utf8,
    uint16_t weight,
    int italic,
    const uint16_t* sample_utf16,
    size_t sample_len,
    char* out_path,
    size_t out_path_cap,
    uint32_t* out_ttc_index
);

// Same match with the NDK `runLengthOut` value. `out_matched_utf16` reports how
// many UTF-16 code units the selected font covers from the start of the sample
// (clamped to `sample_len`), so callers can advance to the remaining text
// instead of re-matching an unsupported code point or splitting a surrogate.
size_t futureox_android_match_system_font_run(
    const char* family_utf8,
    uint16_t weight,
    int italic,
    const uint16_t* sample_utf16,
    size_t sample_len,
    char* out_path,
    size_t out_path_cap,
    uint32_t* out_ttc_index,
    uint32_t* out_matched_utf16
);

// Dynamically resolves Linux `libfontconfig.so.1` symbols (no link-time
// dependency) and matches a family/style pattern to a local font file path and
// TTC index. Callers still verify the file sits under trusted host font roots
// and that the face's OpenType name table contains the requested family.
// Returns the UTF-8 byte length written to `out_path` (> 0) on success, or 0 on
// non-Linux hosts / unavailable fontconfig / invalid input.
size_t futureox_linux_match_system_font(
    const char* family_utf8,
    uint16_t weight,
    int italic,
    char* out_path,
    size_t out_path_cap,
    uint32_t* out_ttc_index
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_ANDROID_FONT_NDK_H
