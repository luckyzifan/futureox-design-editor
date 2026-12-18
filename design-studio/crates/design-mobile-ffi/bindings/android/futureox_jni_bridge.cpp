// Zero-copy C++17 Android JNI bridge for `futureox-design-mobile-ffi`.
// Uses `GetDirectBufferAddress` over `java.nio.ByteBuffer.allocateDirect(...)` so
// 120Hz/240Hz touch rings, smart-guide packets, and RGBA8 surfaces cross Kotlin <-> Rust
// without `jbyteArray` GC pinning or heap copies.
//
// When building outside an Android NDK sysroot (e.g. `zig c++` cross-verification),
// defines the standard minimal C JNI vtable layout so every ABI signature compiles
// under `-std=c++17 -Wall -Wextra -Werror`.

#include "../../include/futureox_mobile_ffi.h"
#include <stddef.h>
#include <stdint.h>

#if defined(__ANDROID__) && __has_include(<jni.h>)
#include <jni.h>
#else
typedef int32_t jint;
typedef int64_t jlong;
typedef double jdouble;
typedef void* jobject;
typedef void* jclass;
#if defined(_WIN32)
#define JNICALL
#define JNIEXPORT __declspec(dllexport)
#else
#define JNICALL
#define JNIEXPORT __attribute__((visibility("default")))
#endif

struct JNIEnv_;
struct JNINativeInterface_ {
    // JNI has 4 reserved pointers + 226 function pointers (GetVersion through
    // NewDirectByteBuffer) before GetDirectBufferAddress, index 230.
    void* reserved[230];
    void* (JNICALL *GetDirectBufferAddress)(JNIEnv_* env, jobject buf);
    jlong (JNICALL *GetDirectBufferCapacity)(JNIEnv_* env, jobject buf);
};
struct JNIEnv_ {
    const JNINativeInterface_* functions;
    void* GetDirectBufferAddress(jobject buf) {
        return functions->GetDirectBufferAddress(this, buf);
    }
    jlong GetDirectBufferCapacity(jobject buf) {
        return functions->GetDirectBufferCapacity(this, buf);
    }
};
typedef JNIEnv_ JNIEnv;
#endif

extern "C" {

JNIEXPORT jlong JNICALL
Java_com_futureox_design_mobile_FutureoxNative_nativeCreateSession(
    JNIEnv* /*env*/,
    jclass /*clazz*/,
    jlong max_doc_bytes,
    jlong max_frame_pixels,
    jint max_touch_batch
) {
    if (max_doc_bytes <= 0 || max_frame_pixels <= 0 || max_touch_batch <= 0) {
        return 0;
    }
    FutureoxMobileHostPolicy policy{};
    policy.max_document_bytes = static_cast<uint64_t>(max_doc_bytes);
    policy.max_frame_pixels = static_cast<uint64_t>(max_frame_pixels);
    policy.max_touch_batch = static_cast<uint32_t>(max_touch_batch);
    policy.flags = 0u;
    FutureoxMobileSession* session = futureox_mobile_session_create(&policy);
    return static_cast<jlong>(reinterpret_cast<uintptr_t>(session));
}

JNIEXPORT void JNICALL
Java_com_futureox_design_mobile_FutureoxNative_nativeDestroySession(
    JNIEnv* /*env*/,
    jclass /*clazz*/,
    jlong session_ptr
) {
    if (session_ptr == 0) {
        return;
    }
    auto* session = reinterpret_cast<FutureoxMobileSession*>(static_cast<uintptr_t>(session_ptr));
    futureox_mobile_session_destroy(session);
}

JNIEXPORT jint JNICALL
Java_com_futureox_design_mobile_FutureoxNative_nativeLoadDocumentDirect(
    JNIEnv* env,
    jclass /*clazz*/,
    jlong session_ptr,
    jobject direct_utf8_buf,
    jint utf8_len
) {
    if (env == nullptr || session_ptr == 0 || direct_utf8_buf == nullptr || utf8_len <= 0) {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    auto* addr = static_cast<const uint8_t*>(env->GetDirectBufferAddress(direct_utf8_buf));
    const jlong cap = env->GetDirectBufferCapacity(direct_utf8_buf);
    if (addr == nullptr || cap < static_cast<jlong>(utf8_len)) {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    auto* session = reinterpret_cast<FutureoxMobileSession*>(static_cast<uintptr_t>(session_ptr));
    return futureox_mobile_session_load_document(session, addr, static_cast<size_t>(utf8_len));
}

JNIEXPORT jint JNICALL
Java_com_futureox_design_mobile_FutureoxNative_nativeSetCamera(
    JNIEnv* /*env*/,
    jclass /*clazz*/,
    jlong session_ptr,
    jdouble x,
    jdouble y,
    jdouble zoom,
    jint width,
    jint height
) {
    if (session_ptr == 0 || width <= 0 || height <= 0) {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    FutureoxMobileCamera cam{};
    cam.x = x;
    cam.y = y;
    cam.zoom = zoom;
    cam.viewport_width = static_cast<uint32_t>(width);
    cam.viewport_height = static_cast<uint32_t>(height);
    auto* session = reinterpret_cast<FutureoxMobileSession*>(static_cast<uintptr_t>(session_ptr));
    return futureox_mobile_session_set_camera(session, &cam);
}

JNIEXPORT jint JNICALL
Java_com_futureox_design_mobile_FutureoxNative_nativeIngestTouchesDirect(
    JNIEnv* env,
    jclass /*clazz*/,
    jlong session_ptr,
    jobject direct_touch_ring,
    jint sample_count,
    jobject direct_out_metrics3_f64
) {
    if (env == nullptr || session_ptr == 0 || sample_count < 0) {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    const FutureoxTouchSample* samples = nullptr;
    if (sample_count > 0) {
        if (direct_touch_ring == nullptr) {
            return FUTUREOX_MOBILE_ERR_NULL_POINTER;
        }
        samples = static_cast<const FutureoxTouchSample*>(env->GetDirectBufferAddress(direct_touch_ring));
        const jlong cap = env->GetDirectBufferCapacity(direct_touch_ring);
        // Reject an overflowing byte-count before narrowing to size_t: on
        // 32-bit Android ABIs `sample_count * 64` can wrap to a tiny value
        // and bypass the direct-buffer capacity check.
        if (static_cast<uint64_t>(sample_count) > SIZE_MAX / sizeof(FutureoxTouchSample)) {
            return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
        }
        const size_t required = static_cast<size_t>(sample_count) * sizeof(FutureoxTouchSample);
        if (samples == nullptr || cap < static_cast<jlong>(required) ||
            reinterpret_cast<uintptr_t>(samples) % alignof(FutureoxTouchSample) != 0) {
            return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
        }
    }
    double* metrics = nullptr;
    if (direct_out_metrics3_f64 != nullptr) {
        metrics = static_cast<double*>(env->GetDirectBufferAddress(direct_out_metrics3_f64));
        if (metrics == nullptr || env->GetDirectBufferCapacity(direct_out_metrics3_f64) < 24 ||
            reinterpret_cast<uintptr_t>(metrics) % alignof(double) != 0) {
            return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
        }
    }
    auto* session = reinterpret_cast<FutureoxMobileSession*>(static_cast<uintptr_t>(session_ptr));
    return futureox_mobile_session_ingest_touches(
        session,
        samples,
        static_cast<size_t>(sample_count),
        metrics != nullptr ? &metrics[0] : nullptr,
        metrics != nullptr ? &metrics[1] : nullptr
    );
}

JNIEXPORT jint JNICALL
Java_com_futureox_design_mobile_FutureoxNative_nativeRenderRgba8Direct(
    JNIEnv* env,
    jclass /*clazz*/,
    jlong session_ptr,
    jobject direct_rgba_buf
) {
    if (env == nullptr || session_ptr == 0 || direct_rgba_buf == nullptr) {
        return FUTUREOX_MOBILE_ERR_NULL_POINTER;
    }
    auto* dst = static_cast<uint8_t*>(env->GetDirectBufferAddress(direct_rgba_buf));
    const jlong cap = env->GetDirectBufferCapacity(direct_rgba_buf);
    if (dst == nullptr || cap <= 0) {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    auto* session = reinterpret_cast<FutureoxMobileSession*>(static_cast<uintptr_t>(session_ptr));
    return futureox_mobile_session_render_rgba8(session, dst, static_cast<size_t>(cap));
}

} // extern "C"
