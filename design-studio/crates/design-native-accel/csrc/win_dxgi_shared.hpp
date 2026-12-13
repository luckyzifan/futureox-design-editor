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
    size_t byte_capacity,
    size_t* out_actual_capacity
);

void* futureox_win_dxgi_shm_open(
    const uint16_t* wide_name,
    size_t* out_actual_capacity
);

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

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_WIN_DXGI_SHARED_HPP
