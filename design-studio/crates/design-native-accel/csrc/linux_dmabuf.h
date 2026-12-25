// Cross-process zero-VFS Linux `dma-buf` / sealed `memfd` shared frame slot
// (`dmabuf://<fd>`) for Futureox Design (`futureox-design-native-accel`).
#ifndef FUTUREOX_LINUX_DMABUF_H
#define FUTUREOX_LINUX_DMABUF_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Create a shrink-sealed anonymous `memfd` frame slot of `byte_capacity` bytes
// for host allocation & roundtrip verification.
void* futureox_linux_dmabuf_create_memfd(size_t byte_capacity);

// Import an inherited `dma-buf` or `memfd` file descriptor (`fd >= 3`),
// validate its size via `fstat` / `SEEK_END`, and map it `MAP_SHARED` read/write.
void* futureox_linux_dmabuf_import_fd(int inherited_fd);

size_t futureox_linux_dmabuf_capacity(const void* slot_handle);
int futureox_linux_dmabuf_fd(const void* slot_handle);

int futureox_linux_dmabuf_write(
    void* slot_handle,
    const uint8_t* src_rgba,
    size_t byte_len
);

int futureox_linux_dmabuf_read(
    const void* slot_handle,
    uint8_t* dst_rgba,
    size_t byte_len
);

void futureox_linux_dmabuf_destroy(void* slot_handle);

// Phase 3B zero-copy Linux DMA-BUF surface descriptor & Vulkan external-memory
// (`VK_KHR_external_memory_fd` / `VK_EXT_external_memory_dma_buf`) runtime probe.
typedef struct FutureoxLinuxDmaBufDescriptor {
    int fd;
    uint32_t width;
    uint32_t height;
    uint32_t drm_fourcc;
    uint32_t stride;
    uint32_t offset;
    uint32_t is_kernel_dmabuf;
    uint64_t modifier;
} FutureoxLinuxDmaBufDescriptor;

// Populate a validated zero-copy DMA-BUF descriptor from an imported or created
// Linux frame slot. Returns 0 on success, negative error code on invalid geometry.
int futureox_linux_dmabuf_describe(
    const void* slot_handle,
    uint32_t width,
    uint32_t height,
    uint32_t drm_fourcc,
    uint32_t stride,
    uint64_t modifier,
    FutureoxLinuxDmaBufDescriptor* out_desc
);

// Dynamically probe `libvulkan.so.1` via `dlopen` for `vkGetInstanceProcAddr`
// availability so the host can confirm Vulkan DMA-BUF export readiness with zero
// static libvulkan link dependency. Returns 1 if available, 0 otherwise.
int futureox_linux_vulkan_dmabuf_probe(void);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_LINUX_DMABUF_H
