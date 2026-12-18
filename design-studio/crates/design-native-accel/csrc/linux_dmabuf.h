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

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_LINUX_DMABUF_H
