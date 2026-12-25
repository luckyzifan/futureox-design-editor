// Cross-process zero-VFS Windows NT / DXGI named shared-memory frame slot
// (`dxgi-shm://<Local\name>`) for Futureox Design (`futureox-design-native-accel`).
//
// Maps a host-created `PAGE_READWRITE` Win32 section (`OpenFileMappingW` +
// `MapViewOfFile` + `VirtualQuery` capacity proof) with release/acquire fences
// so `design-gpu` stays `#![forbid(unsafe_code)]`.
#ifndef FUTUREOX_WIN_DXGI_SHARED_HPP
#define FUTUREOX_WIN_DXGI_SHARED_HPP

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void* futureox_win_dxgi_shm_create(
    const uint16_t* wide_name,
    size_t byte_capacity
);

void* futureox_win_dxgi_shm_open(const uint16_t* wide_name);

size_t futureox_win_dxgi_shm_capacity(const void* slot_handle);

int futureox_win_dxgi_shm_write(
    void* slot_handle,
    const uint8_t* src_rgba,
    size_t byte_len
);

int futureox_win_dxgi_shm_read(
    const void* slot_handle,
    uint8_t* dst_rgba,
    size_t byte_len
);

void futureox_win_dxgi_shm_destroy(void* slot_handle);

// Phase 3B GPU-to-GPU zero-copy DXGI / D3D12 shared texture NT handle export.
// Dynamically resolves `D3D12CreateDevice` from `d3d12.dll` (zero static import
// dependency), allocates a `D3D12_HEAP_FLAG_SHARED` RGBA8 render target, and
// exports a cross-process NT handle suitable for Electron `sharedTexture` /
// DirectComposition presentation.
typedef struct FutureoxWinD3D12SharedTextureDesc {
    uint64_t nt_handle;
    uint32_t width;
    uint32_t height;
    uint32_t dxgi_format;
    uint32_t row_pitch;
} FutureoxWinD3D12SharedTextureDesc;

void* futureox_win_d3d12_shared_texture_create(
    uint32_t width,
    uint32_t height,
    const uint16_t* wide_nt_name,
    FutureoxWinD3D12SharedTextureDesc* out_desc
);

void futureox_win_d3d12_shared_texture_destroy(void* texture_handle);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_WIN_DXGI_SHARED_HPP
