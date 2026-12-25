#define _GNU_SOURCE
#include "linux_dmabuf.h"

#if defined(__linux__) || defined(__ANDROID__)
#include <dlfcn.h>
#include <fcntl.h>
#include <linux/dma-buf.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef MFD_CLOEXEC
#define MFD_CLOEXEC 0x0001U
#endif
#ifndef MFD_ALLOW_SEALING
#define MFD_ALLOW_SEALING 0x0002U
#endif
#ifndef F_ADD_SEALS
#define F_ADD_SEALS 1033
#endif
#ifndef F_SEAL_SHRINK
#define F_SEAL_SHRINK 0x0002
#endif

typedef struct {
    int owned_fd;
    int is_dmabuf;
    void* mapped;
    size_t capacity;
} LinuxDmaBufHandle;

static void dmabuf_cpu_sync(int fd, int is_dmabuf, uint64_t flags) {
    if (!is_dmabuf || fd < 0) {
        return;
    }
    struct dma_buf_sync sync_args;
    memset(&sync_args, 0, sizeof(sync_args));
    sync_args.flags = flags;
    (void)ioctl(fd, DMA_BUF_IOCTL_SYNC, &sync_args);
}

void* futureox_linux_dmabuf_create_memfd(size_t byte_capacity) {
    if (byte_capacity == 0) {
        return NULL;
    }
    int fd = (int)syscall(
        SYS_memfd_create,
        "futureox-frame-dmabuf",
        (unsigned int)(MFD_CLOEXEC | MFD_ALLOW_SEALING)
    );
    if (fd < 0) {
        return NULL;
    }
    if (ftruncate(fd, (off_t)byte_capacity) != 0) {
        close(fd);
        return NULL;
    }
    (void)fcntl(fd, F_ADD_SEALS, F_SEAL_SHRINK);
    void* mapped = mmap(NULL, byte_capacity, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (mapped == MAP_FAILED) {
        close(fd);
        return NULL;
    }
    LinuxDmaBufHandle* slot = (LinuxDmaBufHandle*)malloc(sizeof(LinuxDmaBufHandle));
    if (slot == NULL) {
        munmap(mapped, byte_capacity);
        close(fd);
        return NULL;
    }
    slot->owned_fd = fd;
    slot->is_dmabuf = 0;
    slot->mapped = mapped;
    slot->capacity = byte_capacity;
    return slot;
}

void* futureox_linux_dmabuf_import_fd(int inherited_fd) {
    // Refuse stdio descriptors (0, 1, 2) fail-closed.
    if (inherited_fd < 3) {
        return NULL;
    }
    struct stat st;
    memset(&st, 0, sizeof(st));
    if (fstat(inherited_fd, &st) != 0) {
        return NULL;
    }
    size_t cap = 0;
    if (st.st_size > 0) {
        cap = (size_t)st.st_size;
    } else {
        off_t end = lseek(inherited_fd, 0, SEEK_END);
        if (end <= 0) {
            return NULL;
        }
        cap = (size_t)end;
    }
    int dup_fd = fcntl(inherited_fd, F_DUPFD_CLOEXEC, 3);
    if (dup_fd < 0) {
        return NULL;
    }
    void* mapped = mmap(NULL, cap, PROT_READ | PROT_WRITE, MAP_SHARED, dup_fd, 0);
    if (mapped == MAP_FAILED) {
        close(dup_fd);
        return NULL;
    }
    struct dma_buf_sync probe;
    memset(&probe, 0, sizeof(probe));
    probe.flags = DMA_BUF_SYNC_START | DMA_BUF_SYNC_READ;
    int is_dma = (ioctl(dup_fd, DMA_BUF_IOCTL_SYNC, &probe) == 0) ? 1 : 0;
    if (is_dma) {
        probe.flags = DMA_BUF_SYNC_END | DMA_BUF_SYNC_READ;
        (void)ioctl(dup_fd, DMA_BUF_IOCTL_SYNC, &probe);
    }

    LinuxDmaBufHandle* slot = (LinuxDmaBufHandle*)malloc(sizeof(LinuxDmaBufHandle));
    if (slot == NULL) {
        munmap(mapped, cap);
        close(dup_fd);
        return NULL;
    }
    slot->owned_fd = dup_fd;
    slot->is_dmabuf = is_dma;
    slot->mapped = mapped;
    slot->capacity = cap;
    return slot;
}

size_t futureox_linux_dmabuf_capacity(const void* slot_handle) {
    if (slot_handle == NULL) {
        return 0u;
    }
    const LinuxDmaBufHandle* slot = (const LinuxDmaBufHandle*)slot_handle;
    return slot->capacity;
}

int futureox_linux_dmabuf_fd(const void* slot_handle) {
    if (slot_handle == NULL) {
        return -1;
    }
    const LinuxDmaBufHandle* slot = (const LinuxDmaBufHandle*)slot_handle;
    return slot->owned_fd;
}

int futureox_linux_dmabuf_write(
    void* slot_handle,
    const uint8_t* src_rgba,
    size_t byte_len
) {
    if (slot_handle == NULL || src_rgba == NULL || byte_len == 0) {
        return -1;
    }
    LinuxDmaBufHandle* slot = (LinuxDmaBufHandle*)slot_handle;
    if (byte_len > slot->capacity) {
        return -2;
    }
    dmabuf_cpu_sync(slot->owned_fd, slot->is_dmabuf, DMA_BUF_SYNC_START | DMA_BUF_SYNC_WRITE);
    memcpy(slot->mapped, src_rgba, byte_len);
    __atomic_thread_fence(__ATOMIC_RELEASE);
    dmabuf_cpu_sync(slot->owned_fd, slot->is_dmabuf, DMA_BUF_SYNC_END | DMA_BUF_SYNC_WRITE);
    return 0;
}

int futureox_linux_dmabuf_read(
    const void* slot_handle,
    uint8_t* dst_rgba,
    size_t byte_len
) {
    if (slot_handle == NULL || dst_rgba == NULL || byte_len == 0) {
        return -1;
    }
    const LinuxDmaBufHandle* slot = (const LinuxDmaBufHandle*)slot_handle;
    if (byte_len > slot->capacity) {
        return -2;
    }
    dmabuf_cpu_sync(slot->owned_fd, slot->is_dmabuf, DMA_BUF_SYNC_START | DMA_BUF_SYNC_READ);
    __atomic_thread_fence(__ATOMIC_ACQUIRE);
    memcpy(dst_rgba, slot->mapped, byte_len);
    dmabuf_cpu_sync(slot->owned_fd, slot->is_dmabuf, DMA_BUF_SYNC_END | DMA_BUF_SYNC_READ);
    return 0;
}

void futureox_linux_dmabuf_destroy(void* slot_handle) {
    if (slot_handle == NULL) {
        return;
    }
    LinuxDmaBufHandle* slot = (LinuxDmaBufHandle*)slot_handle;
    if (slot->mapped != NULL && slot->capacity > 0) {
        (void)munmap(slot->mapped, slot->capacity);
    }
    if (slot->owned_fd >= 0) {
        close(slot->owned_fd);
    }
    free(slot);
}

int futureox_linux_dmabuf_describe(
    const void* slot_handle,
    uint32_t width,
    uint32_t height,
    uint32_t drm_fourcc,
    uint32_t stride,
    uint64_t modifier,
    FutureoxLinuxDmaBufDescriptor* out_desc
) {
    if (slot_handle == NULL || out_desc == NULL) {
        return -1;
    }
    if (width == 0u || height == 0u || width > 16384u || height > 16384u) {
        return -2;
    }
    const uint64_t min_stride = (uint64_t)width * 4u;
    if ((uint64_t)stride < min_stride) {
        return -3;
    }
    const uint64_t required_bytes = (uint64_t)stride * (uint64_t)height;
    const LinuxDmaBufHandle* slot = (const LinuxDmaBufHandle*)slot_handle;
    // A sealed memfd is a CPU transport. It must never be advertised as an
    // importable kernel DMA-BUF. Admit only packed RGBA/BGRA planes.
    if (!slot->is_dmabuf || (drm_fourcc && drm_fourcc != 0x34324241u && drm_fourcc != 0x34325241u)) {
        return -5;
    }
    if (slot->owned_fd < 3 || required_bytes > (uint64_t)slot->capacity) {
        return -4;
    }
    out_desc->fd = slot->owned_fd;
    out_desc->width = width;
    out_desc->height = height;
    // Default to DRM_FORMAT_ABGR8888 ('AB24' = 0x34324241) when caller passes 0.
    out_desc->drm_fourcc = drm_fourcc == 0u ? 0x34324241u : drm_fourcc;
    out_desc->stride = stride;
    out_desc->offset = 0u;
    out_desc->is_kernel_dmabuf = (uint32_t)(slot->is_dmabuf ? 1u : 0u);
    out_desc->modifier = modifier;
    return 0;
}

int futureox_linux_vulkan_dmabuf_probe(void) {
    void* lib = dlopen("libvulkan.so.1", RTLD_LAZY | RTLD_LOCAL);
    if (lib == NULL) {
        return 0;
    }
    void* sym = dlsym(lib, "vkGetInstanceProcAddr");
    (void)dlclose(lib);
    return sym != NULL ? 1 : 0;
}

#endif // __linux__ || __ANDROID__
