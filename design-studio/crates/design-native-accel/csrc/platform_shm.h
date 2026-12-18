// Cross-platform zero-syscall memory-mapped frame slot C11 bridge
// (`futureox-design-native-accel`), backing `design-gpu::frame_shm::FrameShm`
// without introducing `unsafe` into `#![forbid(unsafe_code)]` crates.
//
// - macOS / Linux: POSIX `mmap(..., PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0)`
// - Windows: Win32 `CreateFileMappingW` + `MapViewOfFile`
#ifndef FUTUREOX_PLATFORM_SHM_H
#define FUTUREOX_PLATFORM_SHM_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque read/write mapped frame slot. The C object owns the mapping, its
// capacity and unmapping; Rust callers hold only a lifetime-checked handle.
typedef struct FutureoxMappedFrame FutureoxMappedFrame;

#if defined(_WIN32)
FutureoxMappedFrame* futureox_mapped_frame_map_handle_rw(
    intptr_t os_file_handle,
    size_t length
);
#else
FutureoxMappedFrame* futureox_mapped_frame_map_fd_rw(int fd, size_t length);
#endif

void futureox_mapped_frame_destroy(FutureoxMappedFrame* frame);
size_t futureox_mapped_frame_capacity(const FutureoxMappedFrame* frame);
int futureox_mapped_frame_write(
    FutureoxMappedFrame* frame,
    size_t offset,
    const uint8_t* src,
    size_t len
);
int futureox_mapped_frame_read(
    const FutureoxMappedFrame* frame,
    size_t offset,
    uint8_t* dst,
    size_t len
);

// Read-only immutable file mapping. Returns NULL on failure with the OS error
// preserved for `io::Error::last_os_error`.
#if defined(_WIN32)
void* futureox_readonly_map_handle(intptr_t os_file_handle, size_t length);
#else
void* futureox_readonly_map_fd(int fd, size_t length);
#endif
void futureox_readonly_unmap(void* addr, size_t length);

// Bounds-checked shared-memory write with release fence. Returns 1 on success,
// 0 if arguments or bounds are invalid.
int futureox_shm_write_bytes(
    void* base,
    size_t capacity,
    size_t offset,
    const uint8_t* src,
    size_t len
);

// Bounds-checked shared-memory read with acquire fence. Returns 1 on success,
// 0 if arguments or bounds are invalid.
int futureox_shm_read_bytes(
    const void* base,
    size_t capacity,
    size_t offset,
    uint8_t* dst,
    size_t len
);

// Returns OS virtual memory page granularity in bytes (e.g. 16384 on Apple
// Silicon macOS, 4096 on x86_64 Linux/Windows).
size_t futureox_os_page_size(void);

// Returns detected physical performance-core count (Apple Silicon P-cores via
// `hw.perflevel0.physicalcpu`, Intel macOS physical cores via `hw.physicalcpu`,
// POSIX online processors on Linux/Unix, or 0 if unavailable).
size_t futureox_host_perf_core_count(void);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_PLATFORM_SHM_H
