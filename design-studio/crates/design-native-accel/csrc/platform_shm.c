#include "platform_shm.h"
#include <string.h>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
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

size_t futureox_host_perf_core_count(void) {
    SYSTEM_INFO info;
    GetSystemInfo(&info);
    return info.dwNumberOfProcessors > 0 ? (size_t)info.dwNumberOfProcessors : 0u;
}

#else // POSIX (macOS / Linux)

#include <sys/mman.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <sys/sysctl.h>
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

size_t futureox_host_perf_core_count(void) {
#if defined(__APPLE__)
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
