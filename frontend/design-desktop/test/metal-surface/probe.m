// Local test producer for the pinned Electron ABI. This addon is built in
// private scratch only, never loaded by the shipped renderer or the preload.
#include "apple_metal_surface.h"
#include <IOSurface/IOSurfaceRef.h>
#include <node_api.h>
#include <stdlib.h>

typedef struct { FutureoxMetalIoSurfaceTarget *target; } Slot;

static napi_value fail(napi_env env) {
    napi_throw_error(env, NULL, "METAL_SURFACE_PROBE_FAILED");
    return NULL;
}

static void free_slot(napi_env env, void *data, void *hint) {
    (void)env;
    (void)hint;
    Slot *slot = data;
    futureox_metal_iosurface_destroy(slot->target);
    free(slot);
}

static napi_value create(napi_env env, napi_callback_info info) {
    (void)info;
    Slot *slot = calloc(1, sizeof(*slot));
    if (!slot) return fail(env);
    // Deliberately unaligned geometry exercises the IOSurface row stride.
    slot->target = futureox_metal_iosurface_create_rgba8(65, 37);
    const float dst[] = {1, 1, 0, 1}, src[] = {1, 0, 1, 1};
    napi_value result;
    if (!slot->target ||
        futureox_metal_iosurface_local_ref(slot->target) != NULL ||
        futureox_metal_iosurface_submit_tile_blend(slot->target, dst, src, FUTUREOX_TILE_BLEND_MULTIPLY) ||
        futureox_metal_iosurface_submit_tile_blend(slot->target, dst, src, FUTUREOX_TILE_BLEND_SCREEN) != -6 ||
        napi_create_external(env, slot, free_slot, NULL, &result) != napi_ok) {
        free_slot(env, slot, NULL);
        return fail(env);
    }
    return result;
}

static Slot *get_slot(napi_env env, napi_callback_info info) {
    napi_value arg;
    size_t count = 1;
    void *slot = NULL;
    if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) != napi_ok ||
        count != 1 || napi_get_value_external(env, arg, &slot) != napi_ok) return NULL;
    return slot;
}

static napi_value poll_ready(napi_env env, napi_callback_info info) {
    Slot *slot = get_slot(env, info);
    if (!slot || !slot->target) return fail(env);
    int status = futureox_metal_iosurface_poll(slot->target);
    napi_value out;
    if (status < 0) return fail(env);
    if (!status) {
        napi_get_null(env, &out);
        return out;
    }
    const void *surface = futureox_metal_iosurface_local_ref(slot->target);
    napi_value handle, size;
    if (!surface ||
        napi_create_buffer_copy(env, sizeof(surface), &surface, NULL, &handle) != napi_ok ||
        napi_create_double(env, IOSurfaceGetAllocSize((IOSurfaceRef)surface), &size) != napi_ok ||
        napi_create_object(env, &out) != napi_ok ||
        napi_set_named_property(env, out, "ioSurface", handle) != napi_ok ||
        napi_set_named_property(env, out, "allocationBytes", size) != napi_ok) return fail(env);
    return out;
}

static napi_value release(napi_env env, napi_callback_info info) {
    Slot *slot = get_slot(env, info);
    if (!slot || !slot->target) return fail(env);
    futureox_metal_iosurface_destroy(slot->target);
    slot->target = NULL;
    napi_value result;
    napi_get_undefined(env, &result);
    return result;
}

NAPI_MODULE_INIT() {
    const napi_property_descriptor methods[] = {
        {"create", NULL, create, NULL, NULL, NULL, napi_default, NULL},
        {"poll", NULL, poll_ready, NULL, NULL, NULL, napi_default, NULL},
        {"release", NULL, release, NULL, NULL, NULL, napi_default, NULL},
    };
    if (napi_define_properties(env, exports, 3, methods) != napi_ok) return fail(env);
    return exports;
}
