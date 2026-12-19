#ifndef FUTUREOX_APPLE_IOSURFACE_H
#define FUTUREOX_APPLE_IOSURFACE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque owned RGBA8 IOSurface slot. The C object retains the IOSurfaceRef and
// stores its validated geometry; Rust callers hold only an opaque handle.
typedef struct FutureoxIoSurfaceSlot FutureoxIoSurfaceSlot;

// Create a cross-process GPU-shareable 64-byte-row-aligned RGBA8 IOSurface
// (`1..=16384` width/height). Returns an owned slot or NULL on error.
FutureoxIoSurfaceSlot* futureox_iosurface_slot_create_rgba8(
    uint32_t width,
    uint32_t height
);

// Look up an existing cross-process RGBA8 IOSurface by global `IOSurfaceID`.
// Fails closed (returns NULL) if the ID does not exist or is not 4-byte-per-pixel.
FutureoxIoSurfaceSlot* futureox_iosurface_slot_lookup_rgba8(uint32_t surface_id);

uint32_t futureox_iosurface_slot_surface_id(const FutureoxIoSurfaceSlot* slot);
uint32_t futureox_iosurface_slot_width(const FutureoxIoSurfaceSlot* slot);
uint32_t futureox_iosurface_slot_height(const FutureoxIoSurfaceSlot* slot);
size_t futureox_iosurface_slot_bytes_per_row(const FutureoxIoSurfaceSlot* slot);
size_t futureox_iosurface_slot_alloc_size(const FutureoxIoSurfaceSlot* slot);

// Lock the IOSurface for CPU write, copy `byte_len` linear RGBA8 bytes into
// strided rows starting at row 0 (packing `width * 4` bytes per row, plus any
// partial final row), and unlock with release ordering. Returns 0 on success.
int futureox_iosurface_slot_write_linear_rgba8(
    FutureoxIoSurfaceSlot* slot,
    const uint8_t* src_rgba,
    size_t byte_len
);

// Lock the IOSurface read-only, unpack `byte_len` linear RGBA8 bytes from
// strided rows starting at row 0 into `dst_rgba`, and unlock. Returns 0 on success.
int futureox_iosurface_slot_read_linear_rgba8(
    const FutureoxIoSurfaceSlot* slot,
    uint8_t* dst_rgba,
    size_t byte_len
);

// Release the retained IOSurfaceRef and slot allocation.
void futureox_iosurface_slot_destroy(FutureoxIoSurfaceSlot* slot);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_APPLE_IOSURFACE_H
