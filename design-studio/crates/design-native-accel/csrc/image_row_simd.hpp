// C++17 multi-architecture byte-row expansion kernels for
// `futureox-design-native-accel` (`image_row_simd.cpp`).
//
// Every kernel converts tightly packed 8-bit PNG channel rows into straight
// RGBA8 bytes without arithmetic or rounding:
//   - RGB8 (3 bytes/pixel) -> RGBA8 (alpha 0xFF)
//   - GrayscaleAlpha8 (2 bytes/pixel) -> RGBA8 (G,G,G,A)
//   - Grayscale8 (1 byte/pixel) -> RGBA8 (G,G,G,0xFF)
//
// All pointers may carry 1-byte alignment. AArch64 assembly dispatch handles
// full 16-pixel vectors when available; C++ NEON/SSSE3/SSE2/scalar fallbacks
// process the remaining vectors and scalar tail with byte-identical output.
// The Rust reference in `design-model/src/image_rows.rs` remains the WASM and
// differential oracle implementation.
#ifndef FUTUREOX_IMAGE_ROW_SIMD_HPP
#define FUTUREOX_IMAGE_ROW_SIMD_HPP

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void futureox_cpp_simd_rgb8_to_rgba8(
    const uint8_t* src,
    uint8_t* dst,
    size_t pixel_count
);

void futureox_cpp_simd_ga8_to_rgba8(
    const uint8_t* src,
    uint8_t* dst,
    size_t pixel_count
);

void futureox_cpp_simd_gray8_to_rgba8(
    const uint8_t* src,
    uint8_t* dst,
    size_t pixel_count
);

// Convert big-endian 16-bit PNG samples to host-order `uint16_t` words.
void futureox_cpp_simd_u16be_to_native(
    const uint8_t* src,
    uint16_t* dst,
    size_t sample_count
);

// Expand each 8-bit PNG RGBA byte into its 16-bit big-endian `(v * 257)`
// representation by duplicating the byte: `[v] -> [v, v]`.
void futureox_cpp_simd_rgba8_to_rgba16be(
    const uint8_t* src,
    uint8_t* dst,
    size_t byte_count
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_IMAGE_ROW_SIMD_HPP
