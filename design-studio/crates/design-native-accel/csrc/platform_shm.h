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

#if defined(__APPLE__) || defined(_WIN32)
// Read-only OS memory query: Mach free + inactive bytes on Apple platforms,
// or available physical bytes via GlobalMemoryStatusEx on Windows; 0 when unavailable.
uint64_t futureox_host_available_memory_bytes(void);
#endif

// Returns detected physical performance-core count:
// - macOS/iOS: P-cores via `hw.perflevel0.physicalcpu`, falling back to
//   `hw.physicalcpu` then online logical processors.
// - Linux: unique physical cores at the highest positive `cpu_capacity` from
//   sysfs (`cpu_capacity` + `topology/core_id` / `topology/physical_package_id`),
//   honoring `sched_getaffinity` when available and bounding the scan to 512
//   CPUs; falls back to online logical processors when sysfs is unavailable
//   or yields no cores. This avoids oversubscribing worker pools on ARM
//   big.LITTLE and x86 hybrid hosts.
// - Windows: physical cores at the highest processor `EfficiencyClass` from
//   `GetLogicalProcessorInformationEx(RelationProcessorCore, ...)` (higher
//   class = more performance), falling back to `GetSystemInfo` logical count.
// Returns 0 if unavailable. Read-only, bounded and free of diagnostics.
size_t futureox_host_perf_core_count(void);

// Pure helper used by Linux topology detection and unit tests. Given per-CPU
// capacity, package and core-id arrays of `count` entries, returns the number
// of distinct (package_id, core_id) pairs whose capacity equals the highest
// positive capacity present. `package_ids` may be NULL (treated as package 0);
// NULL `capacities`/`core_ids` or `count == 0` return 0. Performs no allocation.
size_t futureox_count_unique_highest_capacity_cores(
    const int32_t* capacities,
    const int32_t* package_ids,
    const int32_t* core_ids,
    size_t count
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_PLATFORM_SHM_H
