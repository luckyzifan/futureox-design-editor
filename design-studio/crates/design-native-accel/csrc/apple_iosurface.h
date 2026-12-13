#ifndef FUTUREOX_APPLE_IOSURFACE_H
#define FUTUREOX_APPLE_IOSURFACE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Create a cross-process GPU-shareable 64-byte-row-aligned RGBA8 IOSurface
// (`1..=16384` width/height). Returns an opaque retained `IOSurfaceRef` handle
// on success (caller destroys via `futureox_iosurface_destroy`), or NULL on error.
void* futureox_iosurface_create_rgba8(
    uint32_t width,
    uint32_t height,
    uint32_t* out_surface_id,
    size_t* out_bytes_per_row,
    size_t* out_alloc_size
);

// Look up an existing cross-process RGBA8 IOSurface by global `IOSurfaceID`.
// Fails closed (returns NULL) if the ID does not exist or is not 4-byte-per-pixel.
void* futureox_iosurface_lookup_rgba8(
    uint32_t surface_id,
    uint32_t* out_width,
    uint32_t* out_height,
    size_t* out_bytes_per_row,
    size_t* out_alloc_size
);

// Lock the IOSurface for CPU write, copy `byte_len` linear RGBA8 bytes into
// strided rows starting at row 0 (packing `width * 4` bytes per row, plus any
// partial final row), and unlock with release ordering. Returns 0 on success.
int futureox_iosurface_write_linear_rgba8(
    void* surface_handle,
    const uint8_t* src_rgba,
    size_t byte_len
);

// Lock the IOSurface read-only, unpack `byte_len` linear RGBA8 bytes from
// strided rows starting at row 0 into `dst_rgba`, and unlock. Returns 0 on success.
int futureox_iosurface_read_linear_rgba8(
    void* surface_handle,
    uint8_t* dst_rgba,
    size_t byte_len
);

// Release a retained `IOSurfaceRef` handle returned by create/lookup.
void futureox_iosurface_destroy(void* surface_handle);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_APPLE_IOSURFACE_H
