//! Audited zero-JSON C-ABI bridge for Native Mobile (iOS/iPadOS Swift + Metal/IOSurface,
//! Android Kotlin + C++17 JNI/NDK) and embedded native hosts.
//!
//! Enforces `AGENTS.md` invariants:
//! 1. Rendering exactness: delegates rendering to `futureox_design_kernel::Engine` without
//!    approximate shortcuts.
//! 2. Host-owned policy: byte/pixel/touch budgets come strictly from `FutureoxMobileHostPolicy`
//!    at session creation—never from document contents or untrusted payloads.
//! 3. Fail-closed & atomic: invalid pointers, non-finite floats, budget violations, and caught
//!    panics return negative status codes without mutating active session state.
#![deny(unsafe_op_in_unsafe_fn)]

use futureox_design_geometry::smart_guides;
use futureox_design_kernel::{Engine, RenderOptions, View};
use std::panic::{AssertUnwindSafe, catch_unwind};

pub const FUTUREOX_MOBILE_OK: i32 = 0;
pub const FUTUREOX_MOBILE_ERR_NULL_POINTER: i32 = -1;
pub const FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT: i32 = -2;
pub const FUTUREOX_MOBILE_ERR_BUDGET_EXCEEDED: i32 = -3;
pub const FUTUREOX_MOBILE_ERR_DOCUMENT_INVALID: i32 = -4;
pub const FUTUREOX_MOBILE_ERR_RENDER_FAILED: i32 = -5;
pub const FUTUREOX_MOBILE_ERR_UNSUPPORTED_PLATFORM: i32 = -6;
pub const FUTUREOX_MOBILE_ERR_INTERNAL_PANIC: i32 = -99;

pub const FUTUREOX_TOUCH_BEGAN: u8 = 0;
pub const FUTUREOX_TOUCH_MOVED: u8 = 1;
pub const FUTUREOX_TOUCH_ENDED: u8 = 2;
pub const FUTUREOX_TOUCH_CANCELLED: u8 = 3;
pub const FUTUREOX_TOUCH_PREDICTED: u8 = 4;

const DEFAULT_MOBILE_MAX_DOC_BYTES: u64 = 32 * 1024 * 1024;
const HARD_CEILING_MAX_DOC_BYTES: u64 = 256 * 1024 * 1024;
const DEFAULT_MOBILE_MAX_FRAME_PIXELS: u64 = 16 * 1024 * 1024;
const HARD_CEILING_MAX_FRAME_PIXELS: u64 = 64 * 1024 * 1024;
const DEFAULT_MOBILE_MAX_TOUCH_BATCH: u32 = 256;
const HARD_CEILING_MAX_TOUCH_BATCH: u32 = 4096;

#[inline]
fn ffi_guard<T>(panic_value: T, work: impl FnOnce() -> T) -> T {
    catch_unwind(AssertUnwindSafe(work)).unwrap_or(panic_value)
}

#[inline]
fn ptr_is_aligned<T>(ptr: *const T) -> bool {
    (ptr as usize) % core::mem::align_of::<T>() == 0
}

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct FutureoxMobileHostPolicy {
    pub max_document_bytes: u64,
    pub max_frame_pixels: u64,
    pub max_touch_batch: u32,
    pub flags: u32,
}

impl Default for FutureoxMobileHostPolicy {
    fn default() -> Self {
        Self {
            max_document_bytes: DEFAULT_MOBILE_MAX_DOC_BYTES,
            max_frame_pixels: DEFAULT_MOBILE_MAX_FRAME_PIXELS,
            max_touch_batch: DEFAULT_MOBILE_MAX_TOUCH_BATCH,
            flags: 0,
        }
    }
}

impl FutureoxMobileHostPolicy {
    fn validated(self) -> Option<Self> {
        if self.max_document_bytes == 0
            || self.max_document_bytes > HARD_CEILING_MAX_DOC_BYTES
            || self.max_frame_pixels == 0
            || self.max_frame_pixels > HARD_CEILING_MAX_FRAME_PIXELS
            || self.max_touch_batch == 0
            || self.max_touch_batch > HARD_CEILING_MAX_TOUCH_BATCH
        {
            return None;
        }
        Some(self)
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FutureoxMobileCamera {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
    pub viewport_width: u32,
    pub viewport_height: u32,
}

impl FutureoxMobileCamera {
    fn valid(self, max_pixels: u64) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.x.abs() <= 1e9
            && self.y.abs() <= 1e9
            && self.zoom.is_finite()
            && (1.0 / 256.0..=256.0).contains(&self.zoom)
            && self.viewport_width > 0
            && self.viewport_height > 0
            && self.viewport_width <= 16384
            && self.viewport_height <= 16384
            && u64::from(self.viewport_width) * u64::from(self.viewport_height) <= max_pixels
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct FutureoxTouchSample {
    pub x: f64,
    pub y: f64,
    pub timestamp_ms: f64,
    pub pressure: f32,
    pub altitude_rad: f32,
    pub azimuth_rad: f32,
    pub roll_rad: f32,
    pub pointer_id: u32,
    pub phase: u8,
    pub tool_kind: u8,
    pub modifiers: u16,
    pub radius_x: f32,
    pub radius_y: f32,
    pub reserved: [u32; 2],
}

// Cross-language ABI layout contract mirrored by `futureox_mobile_ffi.h`
// static assertions and the JNI/Swift wrappers. Compile-time checks catch
// alignment/padding drift. Some 32-bit ABIs align 64-bit scalars to
// four bytes, with the same wire offsets and sizes as 64-bit hosts.
const _: () = {
    assert!(core::mem::size_of::<FutureoxMobileHostPolicy>() == 24);
    assert!(core::mem::align_of::<FutureoxMobileHostPolicy>() == core::mem::align_of::<u64>());
    assert!(core::mem::offset_of!(FutureoxMobileHostPolicy, max_document_bytes) == 0);
    assert!(core::mem::offset_of!(FutureoxMobileHostPolicy, max_frame_pixels) == 8);
    assert!(core::mem::offset_of!(FutureoxMobileHostPolicy, max_touch_batch) == 16);
    assert!(core::mem::offset_of!(FutureoxMobileHostPolicy, flags) == 20);

    assert!(core::mem::size_of::<FutureoxMobileCamera>() == 32);
    assert!(core::mem::align_of::<FutureoxMobileCamera>() == core::mem::align_of::<f64>());
    assert!(core::mem::offset_of!(FutureoxMobileCamera, x) == 0);
    assert!(core::mem::offset_of!(FutureoxMobileCamera, y) == 8);
    assert!(core::mem::offset_of!(FutureoxMobileCamera, zoom) == 16);
    assert!(core::mem::offset_of!(FutureoxMobileCamera, viewport_width) == 24);
    assert!(core::mem::offset_of!(FutureoxMobileCamera, viewport_height) == 28);

    assert!(core::mem::size_of::<FutureoxTouchSample>() == 64);
    assert!(core::mem::align_of::<FutureoxTouchSample>() == core::mem::align_of::<f64>());
    assert!(core::mem::offset_of!(FutureoxTouchSample, x) == 0);
    assert!(core::mem::offset_of!(FutureoxTouchSample, y) == 8);
    assert!(core::mem::offset_of!(FutureoxTouchSample, timestamp_ms) == 16);
    assert!(core::mem::offset_of!(FutureoxTouchSample, pressure) == 24);
    assert!(core::mem::offset_of!(FutureoxTouchSample, altitude_rad) == 28);
    assert!(core::mem::offset_of!(FutureoxTouchSample, azimuth_rad) == 32);
    assert!(core::mem::offset_of!(FutureoxTouchSample, roll_rad) == 36);
    assert!(core::mem::offset_of!(FutureoxTouchSample, pointer_id) == 40);
    assert!(core::mem::offset_of!(FutureoxTouchSample, phase) == 44);
    assert!(core::mem::offset_of!(FutureoxTouchSample, tool_kind) == 45);
    assert!(core::mem::offset_of!(FutureoxTouchSample, modifiers) == 46);
    assert!(core::mem::offset_of!(FutureoxTouchSample, radius_x) == 48);
    assert!(core::mem::offset_of!(FutureoxTouchSample, radius_y) == 52);
    assert!(core::mem::offset_of!(FutureoxTouchSample, reserved) == 56);
};

impl FutureoxTouchSample {
    fn valid(&self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.timestamp_ms.is_finite()
            && self.pressure.is_finite()
            && (0.0..=1.0).contains(&self.pressure)
            && self.altitude_rad.is_finite()
            && self.azimuth_rad.is_finite()
            && self.roll_rad.is_finite()
            && self.radius_x.is_finite()
            && self.radius_y.is_finite()
            && self.radius_x >= 0.0
            && self.radius_y >= 0.0
            && self.phase <= FUTUREOX_TOUCH_PREDICTED
            && self.tool_kind <= 2
    }
}

/// Metadata the mobile bridge needs from the engine-owned document model.
/// Keeping only this summary avoids storing a second full `Document` copy.
#[derive(Clone, Debug, PartialEq, Eq)]
struct MobileDocumentSummary {
    node_count: u32,
    first_page_id: Option<String>,
}

pub struct FutureoxMobileSession {
    policy: FutureoxMobileHostPolicy,
    engine: Engine,
    document: Option<MobileDocumentSummary>,
    camera: FutureoxMobileCamera,
    last_committed_touch: Option<(u32, f64, f64)>,
    committed_arclength: f64,
    predicted_tip: [f64; 2],
}

impl FutureoxMobileSession {
    fn new(policy: FutureoxMobileHostPolicy) -> Self {
        Self {
            policy,
            engine: Engine::new(),
            document: None,
            camera: FutureoxMobileCamera {
                x: 0.0,
                y: 0.0,
                zoom: 1.0,
                viewport_width: 390,
                viewport_height: 844,
            },
            last_committed_touch: None,
            committed_arclength: 0.0,
            predicted_tip: [0.0, 0.0],
        }
    }

    fn render_current_rgba8(&mut self) -> Result<Vec<u8>, i32> {
        let Some(doc) = self.document.as_ref() else {
            return Err(FUTUREOX_MOBILE_ERR_DOCUMENT_INVALID);
        };
        let Some(page_id) = doc.first_page_id.as_ref() else {
            return Err(FUTUREOX_MOBILE_ERR_DOCUMENT_INVALID);
        };
        if !self.camera.valid(self.policy.max_frame_pixels) {
            return Err(FUTUREOX_MOBILE_ERR_BUDGET_EXCEEDED);
        }
        let options = RenderOptions {
            animation: None,
            page_id: page_id.clone(),
            width: self.camera.viewport_width,
            height: self.camera.viewport_height,
            view: View {
                x: self.camera.x,
                y: self.camera.y,
                zoom: self.camera.zoom,
            },
            transparent: false,
            grid: false,
            pixel_preview: None,
            raster_profile: Default::default(),
            interactive_effects: false,
            checkerboard: false,
        };
        self.engine
            .render(&options)
            .map_err(|_| FUTUREOX_MOBILE_ERR_RENDER_FAILED)
    }
}

fn rect_from_slice4(s: &[f64]) -> Option<smart_guides::WorldRect> {
    if s.len() != 4 || !s.iter().all(|v| v.is_finite()) || s[2] < 0.0 || s[3] < 0.0 {
        return None;
    }
    Some(smart_guides::WorldRect {
        x: s[0],
        y: s[1],
        w: s[2],
        h: s[3],
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn futureox_mobile_session_create(
    policy: *const FutureoxMobileHostPolicy,
) -> *mut FutureoxMobileSession {
    if !policy.is_null() && !ptr_is_aligned(policy) {
        return core::ptr::null_mut();
    }
    ffi_guard(core::ptr::null_mut(), || {
        let host_policy = if policy.is_null() {
            FutureoxMobileHostPolicy::default()
        } else {
            // SAFETY: Caller passed a non-null `FutureoxMobileHostPolicy` pointer.
            let raw = unsafe { *policy };
            let Some(valid) = raw.validated() else {
                return core::ptr::null_mut();
            };
            valid
        };
        Box::into_raw(Box::new(FutureoxMobileSession::new(host_policy)))
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn futureox_mobile_session_destroy(session: *mut FutureoxMobileSession) {
    if session.is_null() || !ptr_is_aligned(session as *const FutureoxMobileSession) {
        return;
    }
    ffi_guard((), || {
        // SAFETY: `session` was allocated by `Box::into_raw` in `futureox_mobile_session_create`.
        unsafe {
            drop(Box::from_raw(session));
        }
    });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn futureox_mobile_session_load_document(
    session: *mut FutureoxMobileSession,
    utf8_ptr: *const u8,
    utf8_len: usize,
) -> i32 {
    if session.is_null() || utf8_ptr.is_null() {
        return FUTUREOX_MOBILE_ERR_NULL_POINTER;
    }
    if !ptr_is_aligned(session as *const FutureoxMobileSession) {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    ffi_guard(FUTUREOX_MOBILE_ERR_INTERNAL_PANIC, || {
        // SAFETY: `session` and `utf8_ptr[..utf8_len]` are non-null caller pointers.
        let sess = unsafe { &mut *session };
        if utf8_len == 0 || (utf8_len as u64) > sess.policy.max_document_bytes {
            return FUTUREOX_MOBILE_ERR_BUDGET_EXCEEDED;
        }
        // SAFETY: `utf8_ptr` is valid for `utf8_len` bytes during this synchronous call.
        let bytes = unsafe { core::slice::from_raw_parts(utf8_ptr, utf8_len) };
        let Ok(json) = core::str::from_utf8(bytes) else {
            return FUTUREOX_MOBILE_ERR_DOCUMENT_INVALID;
        };
        // Kernel admission parses and validates once and installs the model
        // atomically: on any rejection the previous document and frame stay
        // intact. Keep only the small summary instead of a second Document.
        let Ok(summary) = sess.engine.load_document_with_summary(json) else {
            return FUTUREOX_MOBILE_ERR_DOCUMENT_INVALID;
        };
        sess.document = Some(MobileDocumentSummary {
            node_count: u32::try_from(summary.node_count).unwrap_or(u32::MAX),
            first_page_id: summary.first_page_id,
        });
        FUTUREOX_MOBILE_OK
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn futureox_mobile_session_node_count(
    session: *const FutureoxMobileSession,
) -> u32 {
    if session.is_null() || !ptr_is_aligned(session) {
        return 0;
    }
    ffi_guard(0, || {
        // SAFETY: `session` is non-null.
        let sess = unsafe { &*session };
        sess.document
            .as_ref()
            .map_or(0, |summary| summary.node_count)
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn futureox_mobile_session_set_camera(
    session: *mut FutureoxMobileSession,
    camera: *const FutureoxMobileCamera,
) -> i32 {
    if session.is_null() || camera.is_null() {
        return FUTUREOX_MOBILE_ERR_NULL_POINTER;
    }
    if !ptr_is_aligned(camera) || !ptr_is_aligned(session as *const FutureoxMobileSession) {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    ffi_guard(FUTUREOX_MOBILE_ERR_INTERNAL_PANIC, || {
        // SAFETY: Both pointers are checked non-null.
        let sess = unsafe { &mut *session };
        let cam = unsafe { *camera };
        if !cam.valid(sess.policy.max_frame_pixels) {
            return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
        }
        sess.camera = cam;
        FUTUREOX_MOBILE_OK
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn futureox_mobile_pinch_camera(
    current: *const FutureoxMobileCamera,
    focal_device_x: f64,
    focal_device_y: f64,
    pan_dx: f64,
    pan_dy: f64,
    scale_factor: f64,
    min_zoom: f64,
    max_zoom: f64,
    out_next: *mut FutureoxMobileCamera,
) -> i32 {
    if current.is_null() || out_next.is_null() {
        return FUTUREOX_MOBILE_ERR_NULL_POINTER;
    }
    if !ptr_is_aligned(current) || !ptr_is_aligned(out_next as *const FutureoxMobileCamera) {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    ffi_guard(FUTUREOX_MOBILE_ERR_INTERNAL_PANIC, || {
        // SAFETY: `current` and `out_next` are checked non-null.
        let cur = unsafe { *current };
        if ![
            focal_device_x,
            focal_device_y,
            pan_dx,
            pan_dy,
            scale_factor,
            min_zoom,
            max_zoom,
        ]
        .iter()
        .all(|v| v.is_finite())
            || scale_factor <= 0.0
            || min_zoom <= 0.0
            || max_zoom < min_zoom
            || max_zoom > 256.0
            || !cur.valid(HARD_CEILING_MAX_FRAME_PIXELS)
        {
            return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
        }
        // Device-to-world convention: `device = world * zoom + camera_xy`.
        // World anchor under focal point before pinch:
        let world_x = (focal_device_x - cur.x) / cur.zoom;
        let world_y = (focal_device_y - cur.y) / cur.zoom;
        let next_zoom = (cur.zoom * scale_factor).clamp(min_zoom, max_zoom);
        let next_x = (focal_device_x + pan_dx) - world_x * next_zoom;
        let next_y = (focal_device_y + pan_dy) - world_y * next_zoom;
        let next = FutureoxMobileCamera {
            x: next_x,
            y: next_y,
            zoom: next_zoom,
            viewport_width: cur.viewport_width,
            viewport_height: cur.viewport_height,
        };
        if !next.valid(HARD_CEILING_MAX_FRAME_PIXELS) {
            return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
        }
        unsafe {
            *out_next = next;
        }
        FUTUREOX_MOBILE_OK
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn futureox_mobile_session_ingest_touches(
    session: *mut FutureoxMobileSession,
    samples: *const FutureoxTouchSample,
    sample_count: usize,
    out_committed_arclength: *mut f64,
    out_predicted_tip_xy: *mut f64,
) -> i32 {
    if session.is_null() || (sample_count > 0 && samples.is_null()) {
        return FUTUREOX_MOBILE_ERR_NULL_POINTER;
    }
    if !ptr_is_aligned(session as *const FutureoxMobileSession)
        || (sample_count > 0 && !ptr_is_aligned(samples))
        || (!out_committed_arclength.is_null() && !ptr_is_aligned(out_committed_arclength))
        || (!out_predicted_tip_xy.is_null() && !ptr_is_aligned(out_predicted_tip_xy))
    {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    ffi_guard(FUTUREOX_MOBILE_ERR_INTERNAL_PANIC, || {
        // SAFETY: `session` is non-null; `samples` is valid for `sample_count`.
        let sess = unsafe { &mut *session };
        if sample_count > sess.policy.max_touch_batch as usize {
            return FUTUREOX_MOBILE_ERR_BUDGET_EXCEEDED;
        }
        let batch = if sample_count == 0 {
            &[][..]
        } else {
            unsafe { core::slice::from_raw_parts(samples, sample_count) }
        };
        // Validate entire batch atomically before mutating session state.
        if batch.iter().any(|s| !s.valid()) {
            return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
        }
        for s in batch {
            match s.phase {
                FUTUREOX_TOUCH_BEGAN => {
                    sess.last_committed_touch = Some((s.pointer_id, s.x, s.y));
                    sess.committed_arclength = 0.0;
                    sess.predicted_tip = [s.x, s.y];
                }
                FUTUREOX_TOUCH_MOVED | FUTUREOX_TOUCH_ENDED => {
                    if let Some((pid, px, py)) = sess.last_committed_touch
                        && pid == s.pointer_id
                    {
                        sess.committed_arclength += (s.x - px).hypot(s.y - py);
                    }
                    sess.last_committed_touch = if s.phase == FUTUREOX_TOUCH_ENDED {
                        None
                    } else {
                        Some((s.pointer_id, s.x, s.y))
                    };
                    sess.predicted_tip = [s.x, s.y];
                }
                FUTUREOX_TOUCH_CANCELLED => {
                    sess.last_committed_touch = None;
                    sess.committed_arclength = 0.0;
                }
                FUTUREOX_TOUCH_PREDICTED => {
                    // Transient 240Hz Apple Pencil / MotionPredictor lookahead:
                    // updates visual tip prediction without polluting committed stroke geometry.
                    sess.predicted_tip = [s.x, s.y];
                }
                _ => return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT,
            }
        }
        if !out_committed_arclength.is_null() {
            unsafe {
                *out_committed_arclength = sess.committed_arclength;
            }
        }
        if !out_predicted_tip_xy.is_null() {
            unsafe {
                *out_predicted_tip_xy = sess.predicted_tip[0];
                *out_predicted_tip_xy.add(1) = sess.predicted_tip[1];
            }
        }
        FUTUREOX_MOBILE_OK
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn futureox_mobile_snap_guides_f64(
    moving_rect4: *const f64,
    parent_rect4_or_null: *const f64,
    sibling_rects4: *const f64,
    sibling_rect_count: usize,
    threshold: f64,
    out_packet30: *mut f64,
) -> i32 {
    if moving_rect4.is_null()
        || out_packet30.is_null()
        || (sibling_rect_count > 0 && sibling_rects4.is_null())
    {
        return FUTUREOX_MOBILE_ERR_NULL_POINTER;
    }
    if sibling_rect_count > 65_536 || !threshold.is_finite() || threshold <= 0.0 {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    if !ptr_is_aligned(moving_rect4)
        || (!parent_rect4_or_null.is_null() && !ptr_is_aligned(parent_rect4_or_null))
        || (sibling_rect_count > 0 && !ptr_is_aligned(sibling_rects4))
        || !ptr_is_aligned(out_packet30)
    {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    ffi_guard(FUTUREOX_MOBILE_ERR_INTERNAL_PANIC, || {
        // SAFETY: Pointers and lengths validated above.
        let moving_slice = unsafe { core::slice::from_raw_parts(moving_rect4, 4) };
        let Some(moving) = rect_from_slice4(moving_slice) else {
            return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
        };
        let parent = if parent_rect4_or_null.is_null() {
            None
        } else {
            let p_slice = unsafe { core::slice::from_raw_parts(parent_rect4_or_null, 4) };
            let Some(p_rect) = rect_from_slice4(p_slice) else {
                return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
            };
            Some(p_rect)
        };
        // Stream valid rectangles straight from the caller-owned f64 buffer:
        // 120/240 Hz gesture snap queries no longer allocate a temporary
        // `Vec<WorldRect>` proportional to the sibling count.
        let sib_slice: &[f64] = if sibling_rect_count == 0 {
            &[]
        } else {
            unsafe { core::slice::from_raw_parts(sibling_rects4, sibling_rect_count * 4) }
        };
        let snap = smart_guides::snap_world_iter(
            moving,
            parent,
            sib_slice.chunks_exact(4).filter_map(rect_from_slice4),
            threshold,
        );
        let packet = smart_guides::encode_snap_packet30(&snap, None);
        unsafe {
            core::ptr::copy_nonoverlapping(packet.as_ptr(), out_packet30, 30);
        }
        FUTUREOX_MOBILE_OK
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn futureox_mobile_session_render_rgba8(
    session: *mut FutureoxMobileSession,
    dst_rgba: *mut u8,
    dst_len: usize,
) -> i32 {
    if session.is_null() || dst_rgba.is_null() {
        return FUTUREOX_MOBILE_ERR_NULL_POINTER;
    }
    if !ptr_is_aligned(session as *const FutureoxMobileSession) {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    ffi_guard(FUTUREOX_MOBILE_ERR_INTERNAL_PANIC, || {
        // SAFETY: `session` and `dst_rgba` are checked non-null.
        let sess = unsafe { &mut *session };
        let needed =
            (sess.camera.viewport_width as usize) * (sess.camera.viewport_height as usize) * 4;
        if dst_len < needed {
            return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
        }
        let rgba = match sess.render_current_rgba8() {
            Ok(bytes) => bytes,
            Err(code) => return code,
        };
        if rgba.len() != needed {
            return FUTUREOX_MOBILE_ERR_RENDER_FAILED;
        }
        unsafe {
            core::ptr::copy_nonoverlapping(rgba.as_ptr(), dst_rgba, needed);
        }
        FUTUREOX_MOBILE_OK
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn futureox_mobile_session_render_iosurface(
    session: *mut FutureoxMobileSession,
    iosurface_id: u32,
) -> i32 {
    if session.is_null() {
        return FUTUREOX_MOBILE_ERR_NULL_POINTER;
    }
    if !ptr_is_aligned(session as *const FutureoxMobileSession) {
        return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        ffi_guard(FUTUREOX_MOBILE_ERR_INTERNAL_PANIC, || {
            // SAFETY: `session` is non-null.
            let sess = unsafe { &mut *session };
            let Ok(mut slot) =
                futureox_design_native_accel::AppleIoSurfaceSlot::lookup_rgba8(iosurface_id)
            else {
                return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
            };
            if slot.width() != sess.camera.viewport_width
                || slot.height() != sess.camera.viewport_height
            {
                return FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT;
            }
            let rgba = match sess.render_current_rgba8() {
                Ok(bytes) => bytes,
                Err(code) => return code,
            };
            if slot.write_linear_rgba8(&rgba).is_err() {
                return FUTUREOX_MOBILE_ERR_RENDER_FAILED;
            }
            FUTUREOX_MOBILE_OK
        })
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    {
        let _ = iosurface_id;
        FUTUREOX_MOBILE_ERR_UNSUPPORTED_PLATFORM
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_DOC: &str = r##"{
        "schemaVersion": 1,
        "id": "mobile-doc",
        "name": "Mobile Canvas",
        "pages": [{
            "id": "p1",
            "name": "Page 1",
            "background": "#102030",
            "children": ["r1"]
        }],
        "nodes": {
            "r1": {
                "id": "r1",
                "kind": "rectangle",
                "name": "Card",
                "width": 32,
                "height": 24,
                "fills": [{"kind": "solid", "color": "#ff4080"}]
            }
        }
    }"##;

    const MULTIPAGE_DOC: &str = r##"{
        "schemaVersion": 1,
        "id": "mobile-multipage",
        "name": "Mobile Multi Page",
        "pages": [
            {
                "id": "p1",
                "name": "Page 1",
                "background": "#102030",
                "children": ["r1"]
            },
            {
                "id": "p2",
                "name": "Page 2",
                "background": "#ff00ff",
                "children": ["r2"]
            }
        ],
        "nodes": {
            "r1": {
                "id": "r1",
                "kind": "rectangle",
                "name": "Card",
                "width": 32,
                "height": 24,
                "fills": [{"kind": "solid", "color": "#ff4080"}]
            },
            "r2": {
                "id": "r2",
                "kind": "rectangle",
                "name": "Other",
                "width": 16,
                "height": 16,
                "fills": [{"kind": "solid", "color": "#00ff00"}]
            }
        }
    }"##;

    const REPLACEMENT_DOC: &str = r##"{
        "schemaVersion": 1,
        "id": "mobile-replacement",
        "name": "Replacement",
        "pages": [{
            "id": "p9",
            "name": "Only",
            "background": "#203040",
            "children": ["r9"]
        }],
        "nodes": {
            "r9": {
                "id": "r9",
                "kind": "rectangle",
                "name": "Replacement Card",
                "width": 20,
                "height": 18,
                "fills": [{"kind": "solid", "color": "#40c0ff"}]
            }
        }
    }"##;

    const INVALID_DOC: &str = r##"{
        "schemaVersion": 1,
        "id": "invalid",
        "name": "Invalid",
        "pages": [{"id": "p1", "name": "Page 1", "background": "#102030", "children": ["missing"]}],
        "nodes": {}
    }"##;

    const INVALID_IMAGE_DOC: &str = r##"{
        "schemaVersion": 1,
        "id": "invalid-image",
        "name": "Invalid Image",
        "pages": [{"id": "p1", "name": "Page 1", "background": "#102030", "children": ["r1"]}],
        "nodes": {
            "r1": {
                "id": "r1",
                "kind": "rectangle",
                "name": "Bad Image",
                "width": 32,
                "height": 24,
                "fills": [{"kind": "image", "color": "#ffffff", "image": "data:image/png;base64,!!!!"}]
            }
        }
    }"##;

    fn kernel_frame(json: &str, page_id: &str, width: u32, height: u32) -> Vec<u8> {
        let mut engine = Engine::new();
        engine.load_document(json).unwrap();
        let options = RenderOptions {
            animation: None,
            page_id: page_id.into(),
            width,
            height,
            view: View {
                x: 0.0,
                y: 0.0,
                zoom: 1.0,
            },
            transparent: false,
            grid: false,
            pixel_preview: None,
            raster_profile: Default::default(),
            interactive_effects: false,
            checkerboard: false,
        };
        engine.render(&options).unwrap()
    }

    #[test]
    fn mobile_multipage_load_renders_first_page_and_matches_kernel_bytes() {
        unsafe {
            let session = futureox_mobile_session_create(core::ptr::null());
            assert!(!session.is_null());
            assert_eq!(
                futureox_mobile_session_load_document(
                    session,
                    MULTIPAGE_DOC.as_ptr(),
                    MULTIPAGE_DOC.len()
                ),
                FUTUREOX_MOBILE_OK
            );
            assert_eq!(futureox_mobile_session_node_count(session), 2);
            let cam = FutureoxMobileCamera {
                x: 0.0,
                y: 0.0,
                zoom: 1.0,
                viewport_width: 48,
                viewport_height: 36,
            };
            assert_eq!(
                futureox_mobile_session_set_camera(session, &cam),
                FUTUREOX_MOBILE_OK
            );
            let mut rgba = vec![0_u8; 48 * 36 * 4];
            assert_eq!(
                futureox_mobile_session_render_rgba8(session, rgba.as_mut_ptr(), rgba.len()),
                FUTUREOX_MOBILE_OK
            );
            // Multi-page documents render page 1 (`p1`), byte-identical to the
            // direct kernel render of that same page.
            assert_eq!(rgba, kernel_frame(MULTIPAGE_DOC, "p1", 48, 36));
            let inside = ((10 * 48 + 10) * 4) as usize;
            assert_eq!(&rgba[inside..inside + 4], &[0xff, 0x40, 0x80, 0xff]);
            let outside = ((30 * 48 + 40) * 4) as usize;
            assert_eq!(&rgba[outside..outside + 4], &[0x10, 0x20, 0x30, 0xff]);
            futureox_mobile_session_destroy(session);
        }
    }

    #[test]
    fn mobile_rejected_load_preserves_document_summary_and_exact_frame() {
        unsafe {
            let policy = FutureoxMobileHostPolicy {
                max_document_bytes: 2048,
                max_frame_pixels: 4096,
                max_touch_batch: 16,
                flags: 0,
            };
            let session = futureox_mobile_session_create(&policy);
            assert!(!session.is_null());
            assert_eq!(
                futureox_mobile_session_load_document(
                    session,
                    MULTIPAGE_DOC.as_ptr(),
                    MULTIPAGE_DOC.len()
                ),
                FUTUREOX_MOBILE_OK
            );
            assert_eq!(futureox_mobile_session_node_count(session), 2);
            let cam = FutureoxMobileCamera {
                x: 0.0,
                y: 0.0,
                zoom: 1.0,
                viewport_width: 48,
                viewport_height: 36,
            };
            assert_eq!(
                futureox_mobile_session_set_camera(session, &cam),
                FUTUREOX_MOBILE_OK
            );
            let mut frame = vec![0_u8; 48 * 36 * 4];
            assert_eq!(
                futureox_mobile_session_render_rgba8(session, frame.as_mut_ptr(), frame.len()),
                FUTUREOX_MOBILE_OK
            );
            assert_eq!(frame, kernel_frame(MULTIPAGE_DOC, "p1", 48, 36));

            // Invalid document, malformed JSON and non-UTF-8 payloads all fail
            // closed without touching the prior summary or frame bytes.
            for bytes in [
                INVALID_DOC.as_bytes(),
                INVALID_IMAGE_DOC.as_bytes(),
                b"{not json".as_slice(),
                &[0xff, 0xfe, 0x00][..],
            ] {
                assert_eq!(
                    futureox_mobile_session_load_document(session, bytes.as_ptr(), bytes.len()),
                    FUTUREOX_MOBILE_ERR_DOCUMENT_INVALID
                );
                assert_eq!(futureox_mobile_session_node_count(session), 2);
                let mut after = vec![0_u8; frame.len()];
                assert_eq!(
                    futureox_mobile_session_render_rgba8(session, after.as_mut_ptr(), after.len()),
                    FUTUREOX_MOBILE_OK
                );
                assert_eq!(after, frame);
            }

            // Accepted replacement renders its own document with its own node
            // count; the previous model is not retained a second time.
            assert_eq!(
                futureox_mobile_session_load_document(
                    session,
                    REPLACEMENT_DOC.as_ptr(),
                    REPLACEMENT_DOC.len()
                ),
                FUTUREOX_MOBILE_OK
            );
            assert_eq!(futureox_mobile_session_node_count(session), 1);
            let mut replaced = vec![0_u8; frame.len()];
            assert_eq!(
                futureox_mobile_session_render_rgba8(
                    session,
                    replaced.as_mut_ptr(),
                    replaced.len()
                ),
                FUTUREOX_MOBILE_OK
            );
            assert_eq!(replaced, kernel_frame(REPLACEMENT_DOC, "p9", 48, 36));
            let inside = ((5 * 48 + 5) * 4) as usize;
            assert_eq!(&replaced[inside..inside + 4], &[0x40, 0xc0, 0xff, 0xff]);
            let outside = ((30 * 48 + 40) * 4) as usize;
            assert_eq!(&replaced[outside..outside + 4], &[0x20, 0x30, 0x40, 0xff]);

            // Over-budget payloads are rejected before parsing and keep the
            // replacement summary and frame byte-identical.
            let oversized = "x".repeat(4096);
            assert_eq!(
                futureox_mobile_session_load_document(session, oversized.as_ptr(), oversized.len()),
                FUTUREOX_MOBILE_ERR_BUDGET_EXCEEDED
            );
            assert_eq!(futureox_mobile_session_node_count(session), 1);
            let mut after_budget = vec![0_u8; frame.len()];
            assert_eq!(
                futureox_mobile_session_render_rgba8(
                    session,
                    after_budget.as_mut_ptr(),
                    after_budget.len()
                ),
                FUTUREOX_MOBILE_OK
            );
            assert_eq!(after_budget, replaced);
            futureox_mobile_session_destroy(session);
        }
    }

    #[test]
    fn mobile_c_abi_enforces_host_policy_renders_rgba_and_iosurface() {
        unsafe {
            // Tight 64-byte policy rejects document cleanly without partial state.
            let tight = FutureoxMobileHostPolicy {
                max_document_bytes: 64,
                max_frame_pixels: 4096,
                max_touch_batch: 16,
                flags: 0,
            };
            let s_tight = futureox_mobile_session_create(&tight);
            assert!(!s_tight.is_null());
            assert_eq!(
                futureox_mobile_session_load_document(
                    s_tight,
                    SAMPLE_DOC.as_ptr(),
                    SAMPLE_DOC.len()
                ),
                FUTUREOX_MOBILE_ERR_BUDGET_EXCEEDED
            );
            assert_eq!(futureox_mobile_session_node_count(s_tight), 0);
            futureox_mobile_session_destroy(s_tight);

            // Default mobile policy admits document, sets camera, and renders exact RGBA8.
            let session = futureox_mobile_session_create(core::ptr::null());
            assert!(!session.is_null());
            assert_eq!(
                futureox_mobile_session_load_document(
                    session,
                    SAMPLE_DOC.as_ptr(),
                    SAMPLE_DOC.len()
                ),
                FUTUREOX_MOBILE_OK
            );
            assert_eq!(futureox_mobile_session_node_count(session), 1);

            let cam = FutureoxMobileCamera {
                x: 0.0,
                y: 0.0,
                zoom: 1.0,
                viewport_width: 48,
                viewport_height: 36,
            };
            assert_eq!(
                futureox_mobile_session_set_camera(session, &cam),
                FUTUREOX_MOBILE_OK
            );

            let mut rgba = vec![0_u8; 48 * 36 * 4];
            assert_eq!(
                futureox_mobile_session_render_rgba8(session, rgba.as_mut_ptr(), rgba.len()),
                FUTUREOX_MOBILE_OK
            );
            // Inside `#ff4080` rectangle at (10, 10)
            let inside = ((10 * 48 + 10) * 4) as usize;
            assert_eq!(&rgba[inside..inside + 4], &[0xff, 0x40, 0x80, 0xff]);
            // Outside rectangle on `#102030` background at (40, 30)
            let outside = ((30 * 48 + 40) * 4) as usize;
            assert_eq!(&rgba[outside..outside + 4], &[0x10, 0x20, 0x30, 0xff]);

            #[cfg(any(target_os = "macos", target_os = "ios"))]
            {
                let surface =
                    futureox_design_native_accel::AppleIoSurfaceSlot::create_rgba8(48, 36).unwrap();
                assert_eq!(
                    futureox_mobile_session_render_iosurface(session, surface.surface_id()),
                    FUTUREOX_MOBILE_OK
                );
                let mut surface_bytes = vec![0_u8; rgba.len()];
                surface.read_linear_rgba8(&mut surface_bytes).unwrap();
                assert_eq!(surface_bytes, rgba);
            }

            futureox_mobile_session_destroy(session);
        }
    }

    #[test]
    fn mobile_pinch_camera_touch_prediction_and_binary_snap_packet_are_exact() {
        unsafe {
            let cur = FutureoxMobileCamera {
                x: 120.0,
                y: -40.0,
                zoom: 1.5,
                viewport_width: 1170,
                viewport_height: 2532,
            };
            let mut next = cur;
            let fx = 450.0;
            let fy = 900.0;
            assert_eq!(
                futureox_mobile_pinch_camera(&cur, fx, fy, 15.0, -25.0, 2.0, 0.05, 64.0, &mut next),
                FUTUREOX_MOBILE_OK
            );
            // World anchor before pinch must land at (fx + pan_dx, fy + pan_dy) after pinch!
            let wx = (fx - cur.x) / cur.zoom;
            let wy = (fy - cur.y) / cur.zoom;
            assert!(((wx * next.zoom + next.x) - (fx + 15.0)).abs() <= 1e-11);
            assert!(((wy * next.zoom + next.y) - (fy - 25.0)).abs() <= 1e-11);

            // 240Hz Apple Pencil committed vs predicted touch separation
            let session = futureox_mobile_session_create(core::ptr::null());
            let samples = [
                FutureoxTouchSample {
                    x: 10.0,
                    y: 20.0,
                    timestamp_ms: 1.0,
                    pressure: 0.4,
                    altitude_rad: 1.1,
                    azimuth_rad: 0.5,
                    roll_rad: 0.0,
                    pointer_id: 7,
                    phase: FUTUREOX_TOUCH_BEGAN,
                    tool_kind: 1,
                    modifiers: 0,
                    radius_x: 1.0,
                    radius_y: 1.0,
                    reserved: [0; 2],
                },
                FutureoxTouchSample {
                    x: 13.0,
                    y: 24.0,
                    timestamp_ms: 5.16,
                    pressure: 0.6,
                    altitude_rad: 1.1,
                    azimuth_rad: 0.5,
                    roll_rad: 0.0,
                    pointer_id: 7,
                    phase: FUTUREOX_TOUCH_MOVED,
                    tool_kind: 1,
                    modifiers: 0,
                    radius_x: 1.0,
                    radius_y: 1.0,
                    reserved: [0; 2],
                },
                FutureoxTouchSample {
                    x: 20.0,
                    y: 35.0,
                    timestamp_ms: 9.33,
                    pressure: 0.6,
                    altitude_rad: 1.1,
                    azimuth_rad: 0.5,
                    roll_rad: 0.0,
                    pointer_id: 7,
                    phase: FUTUREOX_TOUCH_PREDICTED,
                    tool_kind: 1,
                    modifiers: 0,
                    radius_x: 1.0,
                    radius_y: 1.0,
                    reserved: [0; 2],
                },
            ];
            let mut arclen = 0.0;
            let mut tip = [0.0; 2];
            assert_eq!(
                futureox_mobile_session_ingest_touches(
                    session,
                    samples.as_ptr(),
                    samples.len(),
                    &mut arclen,
                    tip.as_mut_ptr()
                ),
                FUTUREOX_MOBILE_OK
            );
            // Committed stroke length only counts (10,20)->(13,24) == 5.0; predicted tip is (20,35).
            assert!((arclen - 5.0).abs() <= 1e-12);
            assert_eq!(tip, [20.0, 35.0]);
            futureox_mobile_session_destroy(session);

            // Binary smart-guide snap packet
            let moving = [101.5_f64, 50.0, 40.0, 30.0];
            let sibling = [100.0_f64, 120.0, 40.0, 30.0];
            let mut packet = [0.0_f64; 30];
            assert_eq!(
                futureox_mobile_snap_guides_f64(
                    moving.as_ptr(),
                    core::ptr::null(),
                    sibling.as_ptr(),
                    1,
                    6.0,
                    packet.as_mut_ptr()
                ),
                FUTUREOX_MOBILE_OK
            );
            assert_eq!(packet[0], -1.5); // snaps X from 101.5 -> 100.0
            assert_eq!(packet[2], 1.0); // X-axis guide present

            // Invalid sibling rectangles are skipped without allocating a
            // filtered copy; the packet is identical to passing only valid rows.
            let mixed = [
                100.0_f64,
                120.0,
                f64::NAN,
                30.0,
                100.0,
                120.0,
                40.0,
                30.0,
                -5.0,
                10.0,
                -1.0,
                20.0,
            ];
            let mut mixed_packet = [0.0_f64; 30];
            assert_eq!(
                futureox_mobile_snap_guides_f64(
                    moving.as_ptr(),
                    core::ptr::null(),
                    mixed.as_ptr(),
                    3,
                    6.0,
                    mixed_packet.as_mut_ptr()
                ),
                FUTUREOX_MOBILE_OK
            );
            assert_eq!(mixed_packet.map(f64::to_bits), packet.map(f64::to_bits));
        }
    }

    #[test]
    fn mobile_session_create_load_render_destroy_churn_keeps_lifecycle_balanced() {
        unsafe {
            let cam = FutureoxMobileCamera {
                x: 0.0,
                y: 0.0,
                zoom: 1.0,
                viewport_width: 16,
                viewport_height: 12,
            };
            for _ in 0..12 {
                let session = futureox_mobile_session_create(core::ptr::null());
                assert!(!session.is_null());
                assert_eq!(
                    futureox_mobile_session_load_document(
                        session,
                        SAMPLE_DOC.as_ptr(),
                        SAMPLE_DOC.len()
                    ),
                    FUTUREOX_MOBILE_OK
                );
                assert_eq!(
                    futureox_mobile_session_set_camera(session, &cam),
                    FUTUREOX_MOBILE_OK
                );
                let mut frame = vec![0_u8; 16 * 12 * 4];
                assert_eq!(
                    futureox_mobile_session_render_rgba8(session, frame.as_mut_ptr(), frame.len()),
                    FUTUREOX_MOBILE_OK
                );
                // Rejected replacement keeps the session usable, then destroy
                // must release the engine, cached document and frame storage.
                assert_eq!(
                    futureox_mobile_session_load_document(
                        session,
                        INVALID_DOC.as_ptr(),
                        INVALID_DOC.len()
                    ),
                    FUTUREOX_MOBILE_ERR_DOCUMENT_INVALID
                );
                futureox_mobile_session_destroy(session);
            }
        }
    }

    #[test]
    fn ffi_guard_contains_panics_with_the_declared_fallback() {
        assert_eq!(
            ffi_guard(FUTUREOX_MOBILE_ERR_INTERNAL_PANIC, || -> i32 {
                panic!("contained")
            }),
            FUTUREOX_MOBILE_ERR_INTERNAL_PANIC
        );
        assert_eq!(ffi_guard(0_u32, || 7_u32), 7);
        assert_eq!(ffi_guard((), || ()), ());
    }
}
