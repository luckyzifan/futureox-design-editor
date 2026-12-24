#pragma once
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif
#ifdef futureox_pixels_EXPORTS
#define FUTUREOX_PIXELS __declspec(dllexport)
#else
#define FUTUREOX_PIXELS __declspec(dllimport)
#endif

// Expand packed Gray, GrayAlpha or RGB pixels to straight RGBA8.
// Return 1 on success, 0 on invalid lengths, overlap or missing buffers.
// Each nonempty buffer must be live for its specified byte length.
FUTUREOX_PIXELS int __cdecl futureox_expand_rgba8(
    const uint8_t* source, size_t source_bytes, uint32_t channels,
    uint8_t* destination, size_t destination_bytes);

#ifdef __cplusplus
}
#endif
