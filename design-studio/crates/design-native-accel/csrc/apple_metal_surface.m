#include "apple_metal_surface.h"

#if defined(__APPLE__)
#import <CoreFoundation/CoreFoundation.h>
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurfaceRef.h>
#import <Metal/Metal.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

struct FutureoxMetalIoSurfaceTarget {
    IOSurfaceRef surface;
    uint32_t surface_id;
    uint32_t width;
    uint32_t height;
    size_t bytes_per_row;
    int supports_tile_memory;
    id<MTLDevice> device;
    id<MTLCommandQueue> queue;
    id<MTLTexture> texture;
    id<MTLRenderPipelineState> tile_blend_pso;
    id<MTLCommandBuffer> pending;
    int complete;
};

typedef struct {
    float src_rgba[4];
    uint32_t blend_mode;
    uint32_t _pad[3];
} TileBlendUniform;

// Single-pass Apple Silicon MSL Tile-Memory programmable blending shader.
// Reads the destination color directly from on-chip TBDR tile memory via
// `[[color(0)]]` without spilling or resolving to an intermediate VRAM texture.
static NSString* const kMslTileBlendSource =
    @"#include <metal_stdlib>\n"
     "using namespace metal;\n"
     "struct TileBlendUniform {\n"
     "    float4 src_rgba;\n"
     "    uint blend_mode;\n"
     "    uint _pad0, _pad1, _pad2;\n"
     "};\n"
     "vertex float4 futureox_tile_vs(uint vid [[vertex_id]]) {\n"
     "    float2 pos[3] = { float2(-1.0, -1.0), float2(3.0, -1.0), float2(-1.0, 3.0) };\n"
     "    return float4(pos[vid], 0.0, 1.0);\n"
     "}\n"
     "static inline float3 apply_blend_rgb(float3 d, float3 s, uint mode) {\n"
     "    if (mode == 1u) { return d * s; }\n"
     "    if (mode == 2u) { return 1.0 - (1.0 - d) * (1.0 - s); }\n"
     "    if (mode == 3u) {\n"
     "        float3 lo = 2.0 * d * s;\n"
     "        float3 hi = 1.0 - 2.0 * (1.0 - d) * (1.0 - s);\n"
     "        return select(hi, lo, d < 0.5);\n"
     "    }\n"
     "    if (mode == 4u) { return abs(d - s); }\n"
     "    return s;\n"
     "}\n"
     "fragment float4 futureox_tile_fs(\n"
     "    constant TileBlendUniform& u [[buffer(0)]],\n"
     "    float4 dst_in [[color(0)]]\n"
     ") {\n"
     "    float sa = clamp(u.src_rgba.a, 0.0, 1.0);\n"
     "    float da = clamp(dst_in.a, 0.0, 1.0);\n"
     "    float3 s = clamp(u.src_rgba.rgb, 0.0, 1.0);\n"
     "    float3 d = clamp(dst_in.rgb, 0.0, 1.0);\n"
     "    float3 blended = apply_blend_rgb(d, s, u.blend_mode);\n"
     "    float out_a = sa + da * (1.0 - sa);\n"
     "    float3 out_pm = sa * da * blended + sa * (1.0 - da) * s + (1.0 - sa) * da * d;\n"
     "    float3 out_rgb = out_a > 1e-6 ? clamp(out_pm / out_a, 0.0, 1.0) : float3(0.0);\n"
     "    return float4(out_rgb, clamp(out_a, 0.0, 1.0));\n"
     "}\n";

// Reuse the pipeline across resize and double-buffer slots. Keep only the
// most recent device cached. Each target owns an independent reference.
static id<MTLRenderPipelineState> acquire_blend_pipeline(id<MTLDevice> device) {
    static id<MTLRenderPipelineState> cached = nil;
    @synchronized ([MTLRenderPipelineDescriptor class]) {
        id<MTLRenderPipelineState> pso = nil;
        if (cached != nil && cached.device == device) {
            return [cached retain];
        }
        {
            NSError* err = nil;
            id<MTLLibrary> lib = [device newLibraryWithSource:kMslTileBlendSource
                                                      options:nil
                                                        error:&err];
            if (lib != nil) {
                id<MTLFunction> vs = [lib newFunctionWithName:@"futureox_tile_vs"];
                id<MTLFunction> fs = [lib newFunctionWithName:@"futureox_tile_fs"];
                if (vs != nil && fs != nil) {
                    MTLRenderPipelineDescriptor* pdesc =
                        [[MTLRenderPipelineDescriptor alloc] init];
                    pdesc.vertexFunction = vs;
                    pdesc.fragmentFunction = fs;
                    pdesc.colorAttachments[0].pixelFormat = MTLPixelFormatRGBA8Unorm;
                    pso = [device newRenderPipelineStateWithDescriptor:pdesc error:&err];
                    [pdesc release];
                }
                if (vs != nil) [vs release];
                if (fs != nil) [fs release];
                [lib release];
            }
        }

        if (pso != nil) {
            [cached release];
            cached = [pso retain];
        }
        return pso;
    }
}

static size_t align64(size_t value) {
    return (value + 63u) & ~(size_t)63u;
}

static CFNumberRef make_cf_i64(int64_t val) {
    return CFNumberCreate(kCFAllocatorDefault, kCFNumberSInt64Type, &val);
}

FutureoxMetalIoSurfaceTarget* futureox_metal_iosurface_create_rgba8(
    uint32_t width,
    uint32_t height
) {
    if (width == 0u || height == 0u || width > 16384u || height > 16384u ||
        align64((size_t)width * 4u) * (size_t)height > 128u * 1024u * 1024u) {
        return NULL;
    }
    @autoreleasepool {
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        if (device == nil) {
            return NULL;
        }
        id<MTLCommandQueue> queue = [device newCommandQueue];
        if (queue == nil) {
            [device release];
            return NULL;
        }

        const size_t bpr = align64((size_t)width * 4u);
        const size_t total = bpr * (size_t)height;
        CFMutableDictionaryRef props = CFDictionaryCreateMutable(
            kCFAllocatorDefault,
            6,
            &kCFTypeDictionaryKeyCallBacks,
            &kCFTypeDictionaryValueCallBacks
        );
        if (props == NULL) {
            [queue release];
            [device release];
            return NULL;
        }
        CFNumberRef n_w = make_cf_i64((int64_t)width);
        CFNumberRef n_h = make_cf_i64((int64_t)height);
        CFNumberRef n_bpe = make_cf_i64(4);
        CFNumberRef n_bpr = make_cf_i64((int64_t)bpr);
        CFNumberRef n_alloc = make_cf_i64((int64_t)total);
        // 'RGBA' four-char pixel format (0x52474241) matching MTLPixelFormatRGBA8Unorm.
        CFNumberRef n_fmt = make_cf_i64(0x52474241LL);
        if (!n_w || !n_h || !n_bpe || !n_bpr || !n_alloc || !n_fmt) {
            if (n_w) CFRelease(n_w);
            if (n_h) CFRelease(n_h);
            if (n_bpe) CFRelease(n_bpe);
            if (n_bpr) CFRelease(n_bpr);
            if (n_alloc) CFRelease(n_alloc);
            if (n_fmt) CFRelease(n_fmt);
            CFRelease(props);
            [queue release];
            [device release];
            return NULL;
        }
        CFDictionarySetValue(props, kIOSurfaceWidth, n_w);
        CFDictionarySetValue(props, kIOSurfaceHeight, n_h);
        CFDictionarySetValue(props, kIOSurfaceBytesPerElement, n_bpe);
        CFDictionarySetValue(props, kIOSurfaceBytesPerRow, n_bpr);
        CFDictionarySetValue(props, kIOSurfaceAllocSize, n_alloc);
        CFDictionarySetValue(props, kIOSurfacePixelFormat, n_fmt);
        IOSurfaceRef surface = IOSurfaceCreate(props);
        CFRelease(n_w);
        CFRelease(n_h);
        CFRelease(n_bpe);
        CFRelease(n_bpr);
        CFRelease(n_alloc);
        CFRelease(n_fmt);
        CFRelease(props);
        if (surface == NULL) {
            [queue release];
            [device release];
            return NULL;
        }
        const IOSurfaceID sid = IOSurfaceGetID(surface);
        if (sid == 0u || IOSurfaceGetAllocSize(surface) > 128u * 1024u * 1024u ||
            IOSurfaceGetBytesPerRow(surface) < (size_t)width * 4u) {
            CFRelease(surface);
            [queue release];
            [device release];
            return NULL;
        }

        MTLTextureDescriptor* desc =
            [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                               width:width
                                                              height:height
                                                           mipmapped:NO];
        desc.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
        desc.storageMode = MTLStorageModeShared;
        id<MTLTexture> texture = [device newTextureWithDescriptor:desc
                                                        iosurface:surface
                                                            plane:0];
        if (texture == nil) {
            CFRelease(surface);
            [queue release];
            [device release];
            return NULL;
        }

        int supports_tile = 0;
        if ([device supportsFamily:MTLGPUFamilyApple4]) {
            supports_tile = 1;
        }

        id<MTLRenderPipelineState> pso = supports_tile ? acquire_blend_pipeline(device) : nil;

        FutureoxMetalIoSurfaceTarget* target =
            (FutureoxMetalIoSurfaceTarget*)calloc(1, sizeof(FutureoxMetalIoSurfaceTarget));
        if (target == NULL) {
            if (pso != nil) [pso release];
            [texture release];
            CFRelease(surface);
            [queue release];
            [device release];
            return NULL;
        }
        target->surface = surface;
        target->surface_id = (uint32_t)sid;
        target->width = width;
        target->height = height;
        target->bytes_per_row = IOSurfaceGetBytesPerRow(surface);
        target->supports_tile_memory = (supports_tile && pso != nil) ? 1 : 0;
        target->device = device;
        target->queue = queue;
        target->texture = texture;
        target->tile_blend_pso = pso;
        return target;
    }
}

uint32_t futureox_metal_iosurface_id(const FutureoxMetalIoSurfaceTarget* target) {
    return target == NULL ? 0u : target->surface_id;
}

uint32_t futureox_metal_iosurface_width(const FutureoxMetalIoSurfaceTarget* target) {
    return target == NULL ? 0u : target->width;
}

uint32_t futureox_metal_iosurface_height(const FutureoxMetalIoSurfaceTarget* target) {
    return target == NULL ? 0u : target->height;
}

size_t futureox_metal_iosurface_bytes_per_row(const FutureoxMetalIoSurfaceTarget* target) {
    return target == NULL ? 0u : target->bytes_per_row;
}

int futureox_metal_iosurface_supports_tile_memory(
    const FutureoxMetalIoSurfaceTarget* target
) {
    return target == NULL ? 0 : target->supports_tile_memory;
}

int futureox_metal_iosurface_submit_tile_blend(
    FutureoxMetalIoSurfaceTarget* target,
    const float dst_rgba[4],
    const float src_rgba[4],
    uint32_t blend_mode
) {
    if (target == NULL || dst_rgba == NULL || src_rgba == NULL ||
        !target->supports_tile_memory || target->tile_blend_pso == nil) {
        return -1;
    }
    if (target->pending != nil) return -6;
    for (int i = 0; i < 4; i++) {
        if (!isfinite(dst_rgba[i]) || !isfinite(src_rgba[i]) ||
            dst_rgba[i] < 0.f || dst_rgba[i] > 1.f ||
            src_rgba[i] < 0.f || src_rgba[i] > 1.f) return -2;
    }
    if (blend_mode > FUTUREOX_TILE_BLEND_DIFFERENCE) {
        return -2;
    }
    @autoreleasepool {
        id<MTLCommandBuffer> cmd = [target->queue commandBuffer];
        if (cmd == nil) {
            return -3;
        }
        MTLRenderPassDescriptor* pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = target->texture;
        pass.colorAttachments[0].loadAction = MTLLoadActionClear;
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        pass.colorAttachments[0].clearColor = MTLClearColorMake(
            (double)dst_rgba[0],
            (double)dst_rgba[1],
            (double)dst_rgba[2],
            (double)dst_rgba[3]
        );
        id<MTLRenderCommandEncoder> enc = [cmd renderCommandEncoderWithDescriptor:pass];
        if (enc == nil) {
            return -4;
        }
        TileBlendUniform u;
        memset(&u, 0, sizeof(u));
        memcpy(u.src_rgba, src_rgba, sizeof(u.src_rgba));
        u.blend_mode = blend_mode;
        [enc setRenderPipelineState:target->tile_blend_pso];
        [enc setFragmentBytes:&u length:sizeof(u) atIndex:0];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        [enc endEncoding];
        target->complete = 0;
        target->pending = [cmd retain];
        [cmd commit];
        return 0;
    }
}

int futureox_metal_iosurface_poll(FutureoxMetalIoSurfaceTarget* target) {
    if (target == NULL) return -1;
    if (target->pending == nil) return target->complete ? 1 : -1;
    MTLCommandBufferStatus status = target->pending.status;
    if (status != MTLCommandBufferStatusCompleted && status != MTLCommandBufferStatusError) {
        return 0;
    }
    [target->pending release];
    target->pending = nil;
    target->complete = (status == MTLCommandBufferStatusCompleted);
    return target->complete ? 1 : -5;
}

// This borrowed pointer stays inside the host process. The caller must own
// the target exclusively until Electron invokes allReferencesReleased.
const void* futureox_metal_iosurface_local_ref(
    const FutureoxMetalIoSurfaceTarget* target
) {
    return target && target->complete ? target->surface : NULL;
}

int futureox_metal_iosurface_render_tile_blend(
    FutureoxMetalIoSurfaceTarget* target,
    const float dst_rgba[4],
    const float src_rgba[4],
    uint32_t blend_mode
) {
    int rc = futureox_metal_iosurface_submit_tile_blend(target, dst_rgba, src_rgba, blend_mode);
    if (rc != 0) return rc;
    [target->pending waitUntilCompleted];
    return futureox_metal_iosurface_poll(target) == 1 ? 0 : -5;
}

int futureox_metal_iosurface_readback_rgba8(
    const FutureoxMetalIoSurfaceTarget* target,
    uint8_t* dst_rgba,
    size_t byte_len
) {
    if (target == NULL || dst_rgba == NULL || !target->complete) {
        return -1;
    }
    const size_t row_bytes = (size_t)target->width * 4u;
    const size_t expected = row_bytes * (size_t)target->height;
    if (byte_len < expected) {
        return -2;
    }
    if (IOSurfaceLock(target->surface, kIOSurfaceLockReadOnly, NULL) != kIOReturnSuccess) {
        return -3;
    }
    const uint8_t* base = (const uint8_t*)IOSurfaceGetBaseAddress(target->surface);
    if (base == NULL) {
        IOSurfaceUnlock(target->surface, kIOSurfaceLockReadOnly, NULL);
        return -4;
    }
    for (uint32_t y = 0u; y < target->height; ++y) {
        memcpy(
            dst_rgba + (size_t)y * row_bytes,
            base + (size_t)y * target->bytes_per_row,
            row_bytes
        );
    }
    return IOSurfaceUnlock(target->surface, kIOSurfaceLockReadOnly, NULL)
        == kIOReturnSuccess ? 0 : -5;
}

void futureox_metal_iosurface_destroy(FutureoxMetalIoSurfaceTarget* target) {
    if (target == NULL) {
        return;
    }
    @autoreleasepool {
        // A standard Metal command buffer retains referenced resources
        // through completion, even if its owner cancels the pending frame.
        [target->pending release];
        if (target->tile_blend_pso != nil) {
            [target->tile_blend_pso release];
            target->tile_blend_pso = nil;
        }
        if (target->texture != nil) {
            [target->texture release];
            target->texture = nil;
        }
        if (target->queue != nil) {
            [target->queue release];
            target->queue = nil;
        }
        if (target->device != nil) {
            [target->device release];
            target->device = nil;
        }
        if (target->surface != NULL) {
            CFRelease(target->surface);
            target->surface = NULL;
        }
        free(target);
    }
}
#endif
