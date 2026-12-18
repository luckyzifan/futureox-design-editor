#include "platform_shm.h"
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <sys/mman.h>
#include <unistd.h>
#if defined(__APPLE__)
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

size_t futureox_host_perf_core_count(void) {
    SYSTEM_INFO info;
    GetSystemInfo(&info);
    return info.dwNumberOfProcessors > 0 ? (size_t)info.dwNumberOfProcessors : 0u;
}

#else // POSIX (macOS / Linux)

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
