#if defined(__linux__) && !defined(_GNU_SOURCE)
// Expose sched_getaffinity / cpu_set_t on glibc and musl for topology queries.
#define _GNU_SOURCE
#endif

#include "platform_shm.h"
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601
#endif
#include <windows.h>
#else
#include <sys/mman.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <mach/mach.h>
#include <sys/sysctl.h>
#endif
#endif

struct FutureoxMappedFrame {
    void* base;
    size_t capacity;
};

static void* futureox_shm_map_platform(intptr_t os_handle, size_t length) {
#if defined(_WIN32)
    if (length == 0 || os_handle == 0 || (HANDLE)os_handle == INVALID_HANDLE_VALUE) {
        return NULL;
    }
    const uint64_t len64 = (uint64_t)length;
    HANDLE mapping = CreateFileMappingW(
        (HANDLE)os_handle,
        NULL,
        PAGE_READWRITE,
        (DWORD)(len64 >> 32),
        (DWORD)(len64 & 0xFFFFFFFFULL),
        NULL
    );
    if (mapping == NULL) {
        return NULL;
    }
    void* view = MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, length);
    // Win32 retains the section reference until UnmapViewOfFile.
    CloseHandle(mapping);
    return view;
#else
    if (os_handle < 0 || length == 0) {
        return NULL;
    }
    void* mapped = mmap(
        NULL,
        length,
        PROT_READ | PROT_WRITE,
        MAP_SHARED,
        (int)os_handle,
        0
    );
    return mapped == MAP_FAILED ? NULL : mapped;
#endif
}

static void futureox_shm_unmap_platform(void* base, size_t length) {
#if defined(_WIN32)
    (void)length;
    if (base != NULL) {
        UnmapViewOfFile(base);
    }
#else
    if (base != NULL && length > 0) {
        (void)munmap(base, length);
    }
#endif
}

#if defined(_WIN32)
void* futureox_readonly_map_handle(intptr_t os_file_handle, size_t length) {
    if (os_file_handle == 0 || (HANDLE)os_file_handle == INVALID_HANDLE_VALUE) {
        return NULL;
    }
    const uint64_t len64 = (uint64_t)length;
    HANDLE mapping = CreateFileMappingW(
        (HANDLE)os_file_handle,
        NULL,
        PAGE_READONLY,
        (DWORD)(len64 >> 32),
        (DWORD)(len64 & 0xFFFFFFFFULL),
        NULL
    );
    if (mapping == NULL) {
        return NULL;
    }
    void* view = MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, length);
    const DWORD saved_error = view == NULL ? GetLastError() : 0u;
    CloseHandle(mapping);
    if (view == NULL) {
        SetLastError(saved_error);
    }
    return view;
}

void futureox_readonly_unmap(void* addr, size_t length) {
    (void)length;
    if (addr != NULL) {
        UnmapViewOfFile(addr);
    }
}
#else
void* futureox_readonly_map_fd(int fd, size_t length) {
    if (fd < 0) {
        return NULL;
    }
    void* mapped = mmap(NULL, length, PROT_READ, MAP_PRIVATE, fd, 0);
    return mapped == MAP_FAILED ? NULL : mapped;
}

void futureox_readonly_unmap(void* addr, size_t length) {
    if (addr != NULL && length > 0) {
        (void)munmap(addr, length);
    }
}
#endif

static FutureoxMappedFrame* futureox_mapped_frame_wrap(void* base, size_t length) {
    if (base == NULL) {
        return NULL;
    }
    FutureoxMappedFrame* frame = (FutureoxMappedFrame*)malloc(sizeof(FutureoxMappedFrame));
    if (frame == NULL) {
        futureox_shm_unmap_platform(base, length);
        return NULL;
    }
    frame->base = base;
    frame->capacity = length;
    return frame;
}

#if defined(_WIN32)
FutureoxMappedFrame* futureox_mapped_frame_map_handle_rw(
    intptr_t os_file_handle,
    size_t length
) {
    return futureox_mapped_frame_wrap(
        futureox_shm_map_platform(os_file_handle, length),
        length
    );
}
#else
FutureoxMappedFrame* futureox_mapped_frame_map_fd_rw(int fd, size_t length) {
    return futureox_mapped_frame_wrap(futureox_shm_map_platform(fd, length), length);
}
#endif

void futureox_mapped_frame_destroy(FutureoxMappedFrame* frame) {
    if (frame == NULL) {
        return;
    }
    futureox_shm_unmap_platform(frame->base, frame->capacity);
    free(frame);
}

size_t futureox_mapped_frame_capacity(const FutureoxMappedFrame* frame) {
    return frame == NULL ? 0u : frame->capacity;
}

int futureox_mapped_frame_write(
    FutureoxMappedFrame* frame,
    size_t offset,
    const uint8_t* src,
    size_t len
) {
    if (frame == NULL) {
        return 0;
    }
    return futureox_shm_write_bytes(frame->base, frame->capacity, offset, src, len);
}

int futureox_mapped_frame_read(
    const FutureoxMappedFrame* frame,
    size_t offset,
    uint8_t* dst,
    size_t len
) {
    if (frame == NULL) {
        return 0;
    }
    return futureox_shm_read_bytes(frame->base, frame->capacity, offset, dst, len);
}

#if defined(_WIN32)
size_t futureox_os_page_size(void) {
    SYSTEM_INFO info;
    GetSystemInfo(&info);
    return info.dwPageSize > 0 ? (size_t)info.dwPageSize : 4096u;
}

uint64_t futureox_host_available_memory_bytes(void) {
    MEMORYSTATUSEX status;
    memset(&status, 0, sizeof(status));
    status.dwLength = sizeof(status);
    if (!GlobalMemoryStatusEx(&status)) {
        return 0;
    }
    return (uint64_t)status.ullAvailPhys;
}

static size_t futureox_windows_logical_core_count(void) {
    SYSTEM_INFO info;
    GetSystemInfo(&info);
    return info.dwNumberOfProcessors > 0 ? (size_t)info.dwNumberOfProcessors : 0u;
}

size_t futureox_host_perf_core_count(void) {
    DWORD needed = 0;
    (void)GetLogicalProcessorInformationEx(RelationProcessorCore, NULL, &needed);
    // Bound the OS-provided buffer to a sane upper limit (1 MiB) and fail
    // closed to the logical processor fallback if enumeration is unavailable.
    if (needed > 0 && needed <= (1u << 20)) {
        SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX* buffer =
            (SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX*)malloc((size_t)needed);
        if (buffer != NULL) {
            if (GetLogicalProcessorInformationEx(RelationProcessorCore, buffer, &needed)) {
                size_t best_count = 0;
                BYTE best_class = 0;
                int have_core = 0;
                DWORD offset = 0;
                while (offset + sizeof(SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX) <= needed) {
                    const SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX* info =
                        (const SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX*)(
                            (const uint8_t*)buffer + offset);
                    if (info->Size < sizeof(SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX) ||
                        info->Size > needed - offset) {
                        break;
                    }
                    if (info->Relationship == RelationProcessorCore) {
                        // Higher EfficiencyClass means greater performance
                        // (P-cores on x86 hybrid / big cores); 0 is used for
                        // homogeneous systems or efficiency cores.
                        const BYTE efficiency = info->Processor.EfficiencyClass;
                        if (!have_core || efficiency > best_class) {
                            best_class = efficiency;
                            best_count = 1;
                            have_core = 1;
                        } else if (efficiency == best_class) {
                            ++best_count;
                        }
                    }
                    offset += info->Size;
                }
                free(buffer);
                if (have_core && best_count > 0) {
                    return best_count;
                }
            } else {
                free(buffer);
            }
        }
    }
    return futureox_windows_logical_core_count();
}

#else // POSIX (macOS / Linux)

#if defined(__linux__)
#include <sched.h>
#include <stdio.h>
#endif

size_t futureox_os_page_size(void) {
    const long ps = sysconf(_SC_PAGESIZE);
    return ps > 0 ? (size_t)ps : 4096u;
}

#if defined(__APPLE__)
uint64_t futureox_host_available_memory_bytes(void) {
    vm_size_t page_size = 0;
    if (host_page_size(mach_host_self(), &page_size) != KERN_SUCCESS ||
        page_size == 0 || page_size > (vm_size_t)UINT32_MAX) {
        return 0;
    }
    vm_statistics64_data_t stats;
    mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
    if (host_statistics64(
            mach_host_self(),
            HOST_VM_INFO64,
            (host_info64_t)&stats,
            &count) != KERN_SUCCESS) {
        return 0;
    }
    // Match vm_stat's free + inactive accounting exactly; speculative,
    // purgeable and compressor queues are deliberately excluded.
    const uint64_t pages =
        (uint64_t)stats.free_count + (uint64_t)stats.inactive_count;
    const uint64_t scale = (uint64_t)page_size;
    if (pages > UINT64_MAX / scale) {
        return 0;
    }
    return pages * scale;
}
#endif

#if defined(__linux__)
#define FUTUREOX_LINUX_MAX_CPU_SCAN 512
#define FUTUREOX_LINUX_TOPOLOGY_PATH_MAX 128

static int futureox_linux_read_int_file(const char* path, int32_t* out) {
    FILE* file = fopen(path, "r");
    if (file == NULL) {
        return 0;
    }
    char buffer[32];
    const size_t bytes = fread(buffer, 1, sizeof(buffer) - 1u, file);
    (void)fclose(file);
    if (bytes == 0u) {
        return 0;
    }
    buffer[bytes] = '\0';
    char* end = NULL;
    const long value = strtol(buffer, &end, 10);
    if (end == buffer || value < 0 || value > INT32_MAX) {
        return 0;
    }
    *out = (int32_t)value;
    return 1;
}

static int futureox_linux_read_cpu_int(int cpu, const char* suffix, int32_t* out) {
    char path[FUTUREOX_LINUX_TOPOLOGY_PATH_MAX];
    const int written = snprintf(
        path, sizeof(path), "/sys/devices/system/cpu/cpu%d/%s", cpu, suffix);
    if (written <= 0 || (size_t)written >= sizeof(path)) {
        return 0;
    }
    return futureox_linux_read_int_file(path, out);
}
#endif

size_t futureox_host_perf_core_count(void) {
#if defined(__linux__)
    int32_t capacities[FUTUREOX_LINUX_MAX_CPU_SCAN];
    int32_t packages[FUTUREOX_LINUX_MAX_CPU_SCAN];
    int32_t cores[FUTUREOX_LINUX_MAX_CPU_SCAN];
    size_t count = 0u;
#if defined(CPU_SETSIZE)
    cpu_set_t affinity;
    const int affinity_valid = sched_getaffinity(0, sizeof(affinity), &affinity) == 0;
#endif
    for (int cpu = 0; cpu < FUTUREOX_LINUX_MAX_CPU_SCAN; ++cpu) {
#if defined(CPU_SETSIZE)
        if (affinity_valid) {
            if (cpu >= CPU_SETSIZE || !CPU_ISSET(cpu, &affinity)) {
                continue;
            }
        }
#endif
        int32_t capacity = 0;
        if (!futureox_linux_read_cpu_int(cpu, "cpu_capacity", &capacity) || capacity <= 0) {
            continue;
        }
        int32_t package = 0;
        (void)futureox_linux_read_cpu_int(cpu, "topology/physical_package_id", &package);
        int32_t core = 0;
        if (!futureox_linux_read_cpu_int(cpu, "topology/core_id", &core)) {
            continue;
        }
        capacities[count] = capacity;
        packages[count] = package;
        cores[count] = core;
        ++count;
    }
    const size_t selected = futureox_count_unique_highest_capacity_cores(
        capacities, packages, cores, count);
    if (selected > 0u) {
        return selected;
    }
#elif defined(__APPLE__)
    int32_t count = 0;
    size_t len = sizeof(count);
    if (sysctlbyname("hw.perflevel0.physicalcpu", &count, &len, NULL, 0) == 0 && count > 0) {
        return (size_t)count;
    }
    count = 0;
    len = sizeof(count);
    if (sysctlbyname("hw.physicalcpu", &count, &len, NULL, 0) == 0 && count > 0) {
        return (size_t)count;
    }
#endif
    const long online = sysconf(_SC_NPROCESSORS_ONLN);
    return online > 0 ? (size_t)online : 0u;
}

#endif

size_t futureox_count_unique_highest_capacity_cores(
    const int32_t* capacities,
    const int32_t* package_ids,
    const int32_t* core_ids,
    size_t count
) {
    if (capacities == NULL || core_ids == NULL || count == 0u) {
        return 0u;
    }
    int32_t highest = 0;
    for (size_t i = 0; i < count; ++i) {
        if (capacities[i] > highest && capacities[i] > 0) {
            highest = capacities[i];
        }
    }
    if (highest <= 0) {
        return 0u;
    }
    size_t unique = 0u;
    for (size_t i = 0; i < count; ++i) {
        if (capacities[i] != highest) {
            continue;
        }
        const int32_t package_i = package_ids != NULL ? package_ids[i] : 0;
        int duplicate = 0;
        for (size_t j = 0; j < i; ++j) {
            if (capacities[j] != highest) {
                continue;
            }
            const int32_t package_j = package_ids != NULL ? package_ids[j] : 0;
            if (package_j == package_i && core_ids[j] == core_ids[i]) {
                duplicate = 1;
                break;
            }
        }
        if (!duplicate) {
            ++unique;
        }
    }
    return unique;
}

static inline void futureox_release_fence(void) {
#if defined(_MSC_VER) && !defined(__clang__)
    MemoryBarrier();
#else
    __atomic_thread_fence(__ATOMIC_RELEASE);
#endif
}

static inline void futureox_acquire_fence(void) {
#if defined(_MSC_VER) && !defined(__clang__)
    MemoryBarrier();
#else
    __atomic_thread_fence(__ATOMIC_ACQUIRE);
#endif
}

int futureox_shm_write_bytes(
    void* base,
    size_t capacity,
    size_t offset,
    const uint8_t* src,
    size_t len
) {
    if (base == NULL || offset > capacity || len > capacity - offset) {
        return 0;
    }
    if (len > 0) {
        if (src == NULL) {
            return 0;
        }
        memcpy((uint8_t*)base + offset, src, len);
    }
    futureox_release_fence();
    return 1;
}

int futureox_shm_read_bytes(
    const void* base,
    size_t capacity,
    size_t offset,
    uint8_t* dst,
    size_t len
) {
    if (base == NULL || offset > capacity || len > capacity - offset) {
        return 0;
    }
    futureox_acquire_fence();
    if (len > 0) {
        if (dst == NULL) {
            return 0;
        }
        memcpy(dst, (const uint8_t*)base + offset, len);
    }
    return 1;
}
