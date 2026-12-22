#ifndef FUTUREOX_MOBILE_FFI_H
#define FUTUREOX_MOBILE_FFI_H

#include <stddef.h>
#include <stdint.h>

#if defined(__cplusplus)
#define FUTUREOX_ABI_ASSERT(cond, msg) static_assert(cond, msg)
#define FUTUREOX_ABI_ALIGNOF(type) alignof(type)
#elif defined(__STDC_VERSION__) && __STDC_VERSION__ >= 201112L
#define FUTUREOX_ABI_ASSERT(cond, msg) _Static_assert(cond, msg)
#define FUTUREOX_ABI_ALIGNOF(type) _Alignof(type)
#else
#define FUTUREOX_ABI_ASSERT(cond, msg)
#define FUTUREOX_ABI_ALIGNOF(type) 1
#endif

#ifdef __cplusplus
extern "C" {
#endif

// ABI layout & pointer alignment contract:
// - Every struct pointer, opaque `FutureoxMobileSession*` handle, and `double*`
//   buffer passed across this ABI must satisfy the natural C alignment of the
//   pointed-to type (`alignof(T)` in C/C++, `align_of::<T>()` in Rust).
//   Misaligned pointers are rejected fail-closed with
//   FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT (futureox_mobile_session_create
//   returns NULL for a misaligned policy, node_count returns 0, destroy is a
//   no-op).
// - The static assertions below pin struct sizes, alignments and offsets;
//   Rust `#[repr(C)]` const assertions in src/lib.rs and runtime pointer
//   checks mirror them, and the JNI bridge validates direct-buffer alignment
//   before calling into Rust.
// - NATIVE-ACCEL shared outline command ABI lives in futureox-design-native-accel.

// Canonical status codes returned by all `futureox_mobile_*` C-ABI functions.
// Fail-closed: negative codes indicate rejected inputs, policy bounds, or panics;
// no partial mutation occurs when status != FUTUREOX_MOBILE_OK.
enum {
    FUTUREOX_MOBILE_OK = 0,
    FUTUREOX_MOBILE_ERR_NULL_POINTER = -1,
    FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT = -2,
    FUTUREOX_MOBILE_ERR_BUDGET_EXCEEDED = -3,
    FUTUREOX_MOBILE_ERR_DOCUMENT_INVALID = -4,
    FUTUREOX_MOBILE_ERR_RENDER_FAILED = -5,
    FUTUREOX_MOBILE_ERR_UNSUPPORTED_PLATFORM = -6,
    FUTUREOX_MOBILE_ERR_INTERNAL_PANIC = -99
};

// Touch / Stylus phase tags (`FutureoxTouchSample.phase`).
enum {
    FUTUREOX_TOUCH_BEGAN = 0,
    FUTUREOX_TOUCH_MOVED = 1,
    FUTUREOX_TOUCH_ENDED = 2,
    FUTUREOX_TOUCH_CANCELLED = 3,
    FUTUREOX_TOUCH_PREDICTED = 4
};

// Input device tags (`FutureoxTouchSample.tool_kind`).
enum {
    FUTUREOX_TOOL_TOUCH = 0,
    FUTUREOX_TOOL_STYLUS = 1,
    FUTUREOX_TOOL_MOUSE = 2
};

// Opaque host-owned engine session handle.
typedef struct FutureoxMobileSession FutureoxMobileSession;

// Host-supplied immutable execution & memory policy (never derived from document).
typedef struct FutureoxMobileHostPolicy {
    uint64_t max_document_bytes;
    uint64_t max_frame_pixels;
    uint32_t max_touch_batch;
    uint32_t flags;
} FutureoxMobileHostPolicy;

// Viewport camera in world/device space (32 bytes).
typedef struct FutureoxMobileCamera {
    double x;
    double y;
    double zoom;
    uint32_t viewport_width;
    uint32_t viewport_height;
} FutureoxMobileCamera;

// Cache-line-sized (64-byte) touch & 240Hz Apple Pencil / Android Stylus sample.
typedef struct FutureoxTouchSample {
    double x;
    double y;
    double timestamp_ms;
    float pressure;
    float altitude_rad;
    float azimuth_rad;
    float roll_rad;
    uint32_t pointer_id;
    uint8_t phase;
    uint8_t tool_kind;
    uint16_t modifiers;
    float radius_x;
    float radius_y;
    uint32_t reserved[2];
} FutureoxTouchSample;

// Cross-language ABI layout contract shared with Rust `#[repr(C)]`,
// Kotlin direct-buffer offsets and Swift C-module import. Keeping these
// compile-time checks in the C header catches any padding/alignment drift on
// arm64, x86_64 and 32-bit ABIs before data crosses the FFI boundary.
FUTUREOX_ABI_ASSERT(sizeof(FutureoxMobileHostPolicy) == 24, "HostPolicy size must be 24");
FUTUREOX_ABI_ASSERT(FUTUREOX_ABI_ALIGNOF(FutureoxMobileHostPolicy) == FUTUREOX_ABI_ALIGNOF(uint64_t), "HostPolicy alignment must match uint64_t");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxMobileHostPolicy, max_document_bytes) == 0, "HostPolicy offset 0");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxMobileHostPolicy, max_frame_pixels) == 8, "HostPolicy offset 8");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxMobileHostPolicy, max_touch_batch) == 16, "HostPolicy offset 16");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxMobileHostPolicy, flags) == 20, "HostPolicy offset 20");

FUTUREOX_ABI_ASSERT(sizeof(FutureoxMobileCamera) == 32, "Camera size must be 32");
FUTUREOX_ABI_ASSERT(FUTUREOX_ABI_ALIGNOF(FutureoxMobileCamera) == FUTUREOX_ABI_ALIGNOF(double), "Camera alignment must match double");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxMobileCamera, x) == 0, "Camera offset 0");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxMobileCamera, y) == 8, "Camera offset 8");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxMobileCamera, zoom) == 16, "Camera offset 16");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxMobileCamera, viewport_width) == 24, "Camera offset 24");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxMobileCamera, viewport_height) == 28, "Camera offset 28");

FUTUREOX_ABI_ASSERT(sizeof(FutureoxTouchSample) == 64, "TouchSample size must be 64");
FUTUREOX_ABI_ASSERT(FUTUREOX_ABI_ALIGNOF(FutureoxTouchSample) == FUTUREOX_ABI_ALIGNOF(double), "TouchSample alignment must match double");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, x) == 0, "TouchSample offset 0");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, y) == 8, "TouchSample offset 8");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, timestamp_ms) == 16, "TouchSample offset 16");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, pressure) == 24, "TouchSample offset 24");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, altitude_rad) == 28, "TouchSample offset 28");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, azimuth_rad) == 32, "TouchSample offset 32");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, roll_rad) == 36, "TouchSample offset 36");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, pointer_id) == 40, "TouchSample offset 40");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, phase) == 44, "TouchSample offset 44");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, tool_kind) == 45, "TouchSample offset 45");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, modifiers) == 46, "TouchSample offset 46");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, radius_x) == 48, "TouchSample offset 48");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, radius_y) == 52, "TouchSample offset 52");
FUTUREOX_ABI_ASSERT(offsetof(FutureoxTouchSample, reserved) == 56, "TouchSample offset 56");

// Create a host-governed mobile session. Pass NULL `policy` for conservative mobile defaults
// (32 MiB document JSON cap, 16 MP frame cap, 256 coalesced touch samples/batch).
FutureoxMobileSession* futureox_mobile_session_create(const FutureoxMobileHostPolicy* policy);

// Destroy a mobile session created by `futureox_mobile_session_create`.
void futureox_mobile_session_destroy(FutureoxMobileSession* session);

// Validate and adopt a UTF-8 design document atomically under the host's byte budget.
int32_t futureox_mobile_session_load_document(
    FutureoxMobileSession* session,
    const uint8_t* utf8_ptr,
    size_t utf8_len
);

// Return the number of admitted nodes in the active document (or 0 if empty/null).
uint32_t futureox_mobile_session_node_count(const FutureoxMobileSession* session);

// Update the session's active viewport camera (fail-closed on NaN/Inf or <=0 zoom).
int32_t futureox_mobile_session_set_camera(
    FutureoxMobileSession* session,
    const FutureoxMobileCamera* camera
);

// Deterministic anchor-preserving pinch-zoom + two-finger pan camera transform.
// Keeps world point under `(focal_device_x, focal_device_y)` stationary at 0-ULP f64 precision.
int32_t futureox_mobile_pinch_camera(
    const FutureoxMobileCamera* current,
    double focal_device_x,
    double focal_device_y,
    double pan_dx,
    double pan_dy,
    double scale_factor,
    double min_zoom,
    double max_zoom,
    FutureoxMobileCamera* out_next
);

// Ingest a batch of 120Hz/240Hz coalesced & predicted touch/stylus samples.
// `samples` must be aligned to `alignof(FutureoxTouchSample)`; optional output
// pointers must be NULL or aligned to `alignof(double)`.
// Committed samples (`BEGAN`/`MOVED`/`ENDED`) advance stroke length; `PREDICTED`
// samples update transient preview tip only without mutating committed state.
int32_t futureox_mobile_session_ingest_touches(
    FutureoxMobileSession* session,
    const FutureoxTouchSample* samples,
    size_t sample_count,
    double* out_committed_arclength,
    double* out_predicted_tip_xy
);

// Zero-JSON binary smart-guide world snap over `[x, y, w, h]` `f64` rectangles.
// All non-NULL `double*` inputs/output must be aligned to `alignof(double)`.
// Writes 30 IEEE-754 `f64` words into `out_packet30` matching the Web TypedArray ABI.
int32_t futureox_mobile_snap_guides_f64(
    const double* moving_rect4,
    const double* parent_rect4_or_null,
    const double* sibling_rects4,
    size_t sibling_rect_count,
    double threshold,
    double* out_packet30
);

// Render the active page at the session camera into caller-owned straight RGBA8 memory
// (`dst_len >= viewport_width * viewport_height * 4`).
int32_t futureox_mobile_session_render_rgba8(
    FutureoxMobileSession* session,
    uint8_t* dst_rgba,
    size_t dst_len
);

// Render the active page directly into a cross-process Apple `IOSurfaceID` on macOS/iOS
// with zero temporary files. Returns `FUTUREOX_MOBILE_ERR_UNSUPPORTED_PLATFORM` elsewhere.
int32_t futureox_mobile_session_render_iosurface(
    FutureoxMobileSession* session,
    uint32_t iosurface_id
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_MOBILE_FFI_H
