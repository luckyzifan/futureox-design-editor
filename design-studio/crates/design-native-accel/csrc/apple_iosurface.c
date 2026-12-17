#include "apple_iosurface.h"

#if defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#include <IOSurface/IOSurfaceRef.h>
#include <mach/kern_return.h>
#include <stdatomic.h>
#include <string.h>

static size_t align64(size_t value) {
    return (value + 63u) & ~(size_t)63u;
}

static CFNumberRef make_cf_i64(int64_t val) {
    return CFNumberCreate(kCFAllocatorDefault, kCFNumberSInt64Type, &val);
}

void* futureox_iosurface_create_rgba8(
    uint32_t width,
    uint32_t height,
    uint32_t* out_surface_id,
    size_t* out_bytes_per_row,
    size_t* out_alloc_size
) {
    if (width == 0u || height == 0u || width > 16384u || height > 16384u ||
        out_surface_id == NULL || out_bytes_per_row == NULL || out_alloc_size == NULL) {
        return NULL;
    }
    const size_t row_raw = (size_t)width * 4u;
    const size_t bpr = align64(row_raw);
    const size_t total = bpr * (size_t)height;

    CFMutableDictionaryRef props = CFDictionaryCreateMutable(
        kCFAllocatorDefault,
        6,
        &kCFTypeDictionaryKeyCallBacks,
        &kCFTypeDictionaryValueCallBacks
    );
    if (props == NULL) {
        return NULL;
    }

    CFNumberRef n_width = make_cf_i64((int64_t)width);
    CFNumberRef n_height = make_cf_i64((int64_t)height);
    CFNumberRef n_bpe = make_cf_i64(4);
    CFNumberRef n_bpr = make_cf_i64((int64_t)bpr);
    CFNumberRef n_alloc = make_cf_i64((int64_t)total);
    // 'RGBA' four-char pixel format (0x52474241)
    CFNumberRef n_fmt = make_cf_i64(0x52474241LL);

    if (!n_width || !n_height || !n_bpe || !n_bpr || !n_alloc || !n_fmt) {
        if (n_width) CFRelease(n_width);
        if (n_height) CFRelease(n_height);
        if (n_bpe) CFRelease(n_bpe);
        if (n_bpr) CFRelease(n_bpr);
        if (n_alloc) CFRelease(n_alloc);
        if (n_fmt) CFRelease(n_fmt);
        CFRelease(props);
        return NULL;
    }

    CFDictionarySetValue(props, kIOSurfaceWidth, n_width);
    CFDictionarySetValue(props, kIOSurfaceHeight, n_height);
    CFDictionarySetValue(props, kIOSurfaceBytesPerElement, n_bpe);
    CFDictionarySetValue(props, kIOSurfaceBytesPerRow, n_bpr);
    CFDictionarySetValue(props, kIOSurfaceAllocSize, n_alloc);
    CFDictionarySetValue(props, kIOSurfacePixelFormat, n_fmt);

    IOSurfaceRef surface = IOSurfaceCreate(props);

    CFRelease(n_width);
    CFRelease(n_height);
    CFRelease(n_bpe);
    CFRelease(n_bpr);
    CFRelease(n_alloc);
    CFRelease(n_fmt);
    CFRelease(props);

    if (surface == NULL) {
        return NULL;
    }
    const IOSurfaceID sid = IOSurfaceGetID(surface);
    if (sid == 0u) {
        CFRelease(surface);
        return NULL;
    }
    *out_surface_id = (uint32_t)sid;
    *out_bytes_per_row = IOSurfaceGetBytesPerRow(surface);
    *out_alloc_size = IOSurfaceGetAllocSize(surface);
    return (void*)surface;
}

void* futureox_iosurface_lookup_rgba8(
    uint32_t surface_id,
    uint32_t* out_width,
    uint32_t* out_height,
    size_t* out_bytes_per_row,
    size_t* out_alloc_size
) {
    if (surface_id == 0u || out_width == NULL || out_height == NULL ||
        out_bytes_per_row == NULL || out_alloc_size == NULL) {
        return NULL;
    }
    IOSurfaceRef surface = IOSurfaceLookup((IOSurfaceID)surface_id);
    if (surface == NULL) {
        return NULL;
    }
    const size_t w = IOSurfaceGetWidth(surface);
    const size_t h = IOSurfaceGetHeight(surface);
    const size_t bpe = IOSurfaceGetBytesPerElement(surface);
    const size_t bpr = IOSurfaceGetBytesPerRow(surface);
    const size_t alloc_sz = IOSurfaceGetAllocSize(surface);
    const uint32_t fmt = IOSurfaceGetPixelFormat(surface);
    // Refuse non-'RGBA' 4-byte surfaces (for example BGRA) instead of swapping
    // channels on write/read while accepting the handle.
    if (w == 0u || h == 0u || w > 16384u || h > 16384u || bpe != 4u ||
        fmt != 0x52474241u || bpr < w * 4u || alloc_sz < bpr * h) {
        CFRelease(surface);
        return NULL;
    }
    *out_width = (uint32_t)w;
    *out_height = (uint32_t)h;
    *out_bytes_per_row = bpr;
    *out_alloc_size = alloc_sz;
    return (void*)surface;
}

int futureox_iosurface_write_linear_rgba8(
    void* surface_handle,
    const uint8_t* src_rgba,
    size_t byte_len
) {
    if (surface_handle == NULL || src_rgba == NULL || byte_len == 0u) {
        return -1;
    }
    IOSurfaceRef surface = (IOSurfaceRef)surface_handle;
    const size_t w = IOSurfaceGetWidth(surface);
    const size_t h = IOSurfaceGetHeight(surface);
    const size_t bpr = IOSurfaceGetBytesPerRow(surface);
    const size_t row_bytes = w * 4u;
    const size_t logical_cap = row_bytes * h;
    if (row_bytes == 0u || bpr < row_bytes || byte_len > logical_cap) {
        return -1;
    }
    uint32_t seed = 0u;
    if (IOSurfaceLock(surface, 0, &seed) != KERN_SUCCESS) {
        return -2;
    }
    uint8_t* base = (uint8_t*)IOSurfaceGetBaseAddress(surface);
    if (base == NULL) {
        IOSurfaceUnlock(surface, 0, &seed);
        return -2;
    }
    if (bpr == row_bytes) {
        memcpy(base, src_rgba, byte_len);
    } else {
        const size_t full_rows = byte_len / row_bytes;
        const size_t rem = byte_len % row_bytes;
        for (size_t r = 0; r < full_rows; ++r) {
            memcpy(base + r * bpr, src_rgba + r * row_bytes, row_bytes);
        }
        if (rem > 0u) {
            memcpy(base + full_rows * bpr, src_rgba + full_rows * row_bytes, rem);
        }
    }
    atomic_thread_fence(memory_order_release);
    if (IOSurfaceUnlock(surface, 0, &seed) != KERN_SUCCESS) {
        return -2;
    }
    return 0;
}

int futureox_iosurface_read_linear_rgba8(
    void* surface_handle,
    uint8_t* dst_rgba,
    size_t byte_len
) {
    if (surface_handle == NULL || dst_rgba == NULL || byte_len == 0u) {
        return -1;
    }
    IOSurfaceRef surface = (IOSurfaceRef)surface_handle;
    const size_t w = IOSurfaceGetWidth(surface);
    const size_t h = IOSurfaceGetHeight(surface);
    const size_t bpr = IOSurfaceGetBytesPerRow(surface);
    const size_t row_bytes = w * 4u;
    const size_t logical_cap = row_bytes * h;
    if (row_bytes == 0u || bpr < row_bytes || byte_len > logical_cap) {
        return -1;
    }
    uint32_t seed = 0u;
    if (IOSurfaceLock(surface, kIOSurfaceLockReadOnly, &seed) != KERN_SUCCESS) {
        return -2;
    }
    atomic_thread_fence(memory_order_acquire);
    const uint8_t* base = (const uint8_t*)IOSurfaceGetBaseAddress(surface);
    if (base == NULL) {
        IOSurfaceUnlock(surface, kIOSurfaceLockReadOnly, &seed);
        return -2;
    }
    if (bpr == row_bytes) {
        memcpy(dst_rgba, base, byte_len);
    } else {
        const size_t full_rows = byte_len / row_bytes;
        const size_t rem = byte_len % row_bytes;
        for (size_t r = 0; r < full_rows; ++r) {
            memcpy(dst_rgba + r * row_bytes, base + r * bpr, row_bytes);
        }
        if (rem > 0u) {
            memcpy(dst_rgba + full_rows * row_bytes, base + full_rows * bpr, rem);
        }
    }
    if (IOSurfaceUnlock(surface, kIOSurfaceLockReadOnly, &seed) != KERN_SUCCESS) {
        return -2;
    }
    return 0;
}

void futureox_iosurface_destroy(void* surface_handle) {
    if (surface_handle != NULL) {
        CFRelease((IOSurfaceRef)surface_handle);
    }
}
#endif // __APPLE__
