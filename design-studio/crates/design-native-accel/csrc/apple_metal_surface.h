#ifndef FUTUREOX_APPLE_METAL_SURFACE_H
#define FUTUREOX_APPLE_METAL_SURFACE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque owned Metal GPU render target backed directly by a cross-process
// GPU-shareable IOSurface (zero CPU staging copy between Metal and Electron
// `sharedTexture` / `CALayer`).
typedef struct FutureoxMetalIoSurfaceTarget FutureoxMetalIoSurfaceTarget;

// Programmable blend modes executed directly inside Apple Silicon TBDR on-chip
// Tile Memory via MSL `[[color(0)]]` framebuffer fetch (zero intermediate copies).
enum FutureoxTileBlendMode {
    FUTUREOX_TILE_BLEND_NORMAL = 0,
    FUTUREOX_TILE_BLEND_MULTIPLY = 1,
    FUTUREOX_TILE_BLEND_SCREEN = 2,
    FUTUREOX_TILE_BLEND_OVERLAY = 3,
    FUTUREOX_TILE_BLEND_DIFFERENCE = 4,
};

FutureoxMetalIoSurfaceTarget* futureox_metal_iosurface_create_rgba8(
    uint32_t width,
    uint32_t height
);

uint32_t futureox_metal_iosurface_id(const FutureoxMetalIoSurfaceTarget* target);
uint32_t futureox_metal_iosurface_width(const FutureoxMetalIoSurfaceTarget* target);
uint32_t futureox_metal_iosurface_height(const FutureoxMetalIoSurfaceTarget* target);
size_t futureox_metal_iosurface_bytes_per_row(const FutureoxMetalIoSurfaceTarget* target);

// Returns 1 when the active Metal GPU supports Apple Silicon TBDR programmable
// tile-memory framebuffer fetch (`MTLGPUFamilyApple4+`), else 0.
int futureox_metal_iosurface_supports_tile_memory(
    const FutureoxMetalIoSurfaceTarget* target
);

// Nonblocking interactive path. Serialize calls per target. A submitted
// slot stays unavailable until poll returns 1 (ready) or a negative error.
int futureox_metal_iosurface_submit_tile_blend(
    FutureoxMetalIoSurfaceTarget* target,
    const float dst_rgba[4],
    const float src_rgba[4],
    uint32_t blend_mode
);
int futureox_metal_iosurface_poll(FutureoxMetalIoSurfaceTarget* target);
// Borrowed, process-local IOSurfaceRef. NULL before a successful poll.
const void* futureox_metal_iosurface_local_ref(const FutureoxMetalIoSurfaceTarget* target);

// Synchronous diagnostic path only.
// Execute a single-pass GPU render directly into the IOSurface-backed MTLTexture:
// clears to `dst_rgba` (straight 0..1 float RGBA) then executes an Apple Silicon
// MSL `[[color(0)]]` Tile-Memory programmable blend pass with `src_rgba` and
// `blend_mode` (no intermediate render target or CPU readback). Returns 0 on success.
int futureox_metal_iosurface_render_tile_blend(
    FutureoxMetalIoSurfaceTarget* target,
    const float dst_rgba[4],
    const float src_rgba[4],
    uint32_t blend_mode
);

// Diagnostic/test readback from the IOSurface-backed texture into tightly-packed
// RGBA8 bytes (`width * height * 4`). Returns 0 on success.
int futureox_metal_iosurface_readback_rgba8(
    const FutureoxMetalIoSurfaceTarget* target,
    uint8_t* dst_rgba,
    size_t byte_len
);

void futureox_metal_iosurface_destroy(FutureoxMetalIoSurfaceTarget* target);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_APPLE_METAL_SURFACE_H
