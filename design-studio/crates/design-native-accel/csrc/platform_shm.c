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

void* futureox_shm_map_handle_rw(intptr_t os_file_handle, size_t length) {
    if (length == 0 || os_file_handle == 0 ||
        (HANDLE)os_file_handle == INVALID_HANDLE_VALUE) {
        return NULL;
    }
    const uint64_t len64 = (uint64_t)length;
    const DWORD max_high = (DWORD)(len64 >> 32);
    const DWORD max_low = (DWORD)(len64 & 0xFFFFFFFFULL);
    HANDLE mapping = CreateFileMappingW(
        (HANDLE)os_file_handle,
        NULL,
        PAGE_READWRITE,
        max_high,
        max_low,
        NULL
    );
    if (mapping == NULL) {
        return NULL;
    }
    void* view = MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, length);
    // Win32 retains the section reference until UnmapViewOfFile.
    CloseHandle(mapping);
    return view;
}

void futureox_shm_unmap_rw(void* addr, size_t length) {
    (void)length;
    if (addr != NULL) {
        UnmapViewOfFile(addr);
    }
}

size_t futureox_os_page_size(void) {
    SYSTEM_INFO info;
    GetSystemInfo(&info);
    return info.dwPageSize > 0 ? (size_t)info.dwPageSize : 4096u;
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

#include <sys/mman.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <sys/sysctl.h>
#elif defined(__linux__)
#include <sched.h>
#include <stdio.h>
#endif

void* futureox_shm_map_fd_rw(int fd, size_t length) {
    if (fd < 0 || length == 0) {
        return NULL;
    }
    void* mapped = mmap(NULL, length, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (mapped == MAP_FAILED) {
        return NULL;
    }
    return mapped;
}

void futureox_shm_unmap_rw(void* addr, size_t length) {
    if (addr != NULL && length > 0) {
        (void)munmap(addr, length);
    }
}

size_t futureox_os_page_size(void) {
    const long ps = sysconf(_SC_PAGESIZE);
    return ps > 0 ? (size_t)ps : 4096u;
}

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
