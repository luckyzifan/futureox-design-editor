#include "pixels.h"
#include "image_row_simd.hpp"

int __cdecl futureox_expand_rgba8(
    const uint8_t* source, size_t source_bytes, uint32_t channels,
    uint8_t* destination, size_t destination_bytes) {
    if (channels < 1 || channels > 3 || source_bytes % channels != 0 ||
        destination_bytes % 4 != 0 || source_bytes / channels != destination_bytes / 4) {
        return 0;
    }
    if (source_bytes == 0) return 1;
    if (!source || !destination) return 0;
    const auto in = reinterpret_cast<uintptr_t>(source);
    const auto out = reinterpret_cast<uintptr_t>(destination);
    if (in > UINTPTR_MAX - source_bytes || out > UINTPTR_MAX - destination_bytes ||
        (in < out + destination_bytes && out < in + source_bytes)) return 0;
    const size_t pixels = destination_bytes / 4;
    switch (channels) {
        case 1: futureox_cpp_simd_gray8_to_rgba8(source, destination, pixels); break;
        case 2: futureox_cpp_simd_ga8_to_rgba8(source, destination, pixels); break;
        case 3: futureox_cpp_simd_rgb8_to_rgba8(source, destination, pixels); break;
    }
    return 1;
}
