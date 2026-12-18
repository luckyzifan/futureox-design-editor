//! Deterministic process-local leak accounting for the mobile C ABI.
//!
//! This integration test binary owns its global allocator, so balanced
//! `create/load/render/destroy` churn is checked by live-byte accounting in
//! addition to functional tests. Native CoreFoundation/IOSurface allocations
//! are outside Rust's allocator and are exercised separately by the ASan/UBSan
//! native smoke harness.

use futureox_design_mobile_ffi::{
    FUTUREOX_MOBILE_OK, FutureoxMobileCamera, futureox_mobile_session_create,
    futureox_mobile_session_destroy, futureox_mobile_session_load_document,
    futureox_mobile_session_render_rgba8, futureox_mobile_session_set_camera,
    futureox_mobile_snap_guides_f64,
};
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicIsize, Ordering};

struct CountingAllocator;

static LIVE_BYTES: AtomicIsize = AtomicIsize::new(0);
static ALLOC_CALLS: AtomicIsize = AtomicIsize::new(0);

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // SAFETY: delegates to the system allocator with the caller's layout.
        let ptr = unsafe { System.alloc(layout) };
        if !ptr.is_null() {
            ALLOC_CALLS.fetch_add(1, Ordering::SeqCst);
            LIVE_BYTES.fetch_add(layout.size() as isize, Ordering::SeqCst);
        }
        ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: delegates to the system allocator with the caller's layout.
        unsafe { System.dealloc(ptr, layout) };
        LIVE_BYTES.fetch_sub(layout.size() as isize, Ordering::SeqCst);
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        // SAFETY: delegates to the system allocator with the caller's layout.
        let out = unsafe { System.realloc(ptr, layout, new_size) };
        if !out.is_null() {
            ALLOC_CALLS.fetch_add(1, Ordering::SeqCst);
            LIVE_BYTES.fetch_add(
                new_size as isize - layout.size() as isize,
                Ordering::SeqCst,
            );
        }
        out
    }
}

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

const SAMPLE_DOC: &str = r##"{
    "schemaVersion": 1,
    "id": "mobile-leak-accounting",
    "name": "Leak Accounting",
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

fn run_session_cycle() {
    // SAFETY: all pointers below reference live stack or heap storage for the
    // duration of each synchronous C-ABI call.
    unsafe {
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
        let cam = FutureoxMobileCamera {
            x: 0.0,
            y: 0.0,
            zoom: 1.0,
            viewport_width: 32,
            viewport_height: 24,
        };
        assert_eq!(
            futureox_mobile_session_set_camera(session, &cam),
            FUTUREOX_MOBILE_OK
        );
        let mut frame = vec![0_u8; 32 * 24 * 4];
        assert_eq!(
            futureox_mobile_session_render_rgba8(session, frame.as_mut_ptr(), frame.len()),
            FUTUREOX_MOBILE_OK
        );
        futureox_mobile_session_destroy(session);
    }
}

#[test]
fn mobile_session_churn_and_snap_queries_release_all_rust_allocations() {
    // Warm any one-time lazy global caches before taking the baseline.
    run_session_cycle();
    let siblings = vec![
        100.0_f64, 120.0, 40.0, 30.0, 200.0, 220.0, 40.0, 30.0, 300.0, 320.0, 40.0, 30.0,
    ];
    let moving = [101.5_f64, 50.0, 40.0, 30.0];
    {
        let mut packet = [0.0_f64; 30];
        // SAFETY: all pointers are valid for the declared counts.
        let rc = unsafe {
            futureox_mobile_snap_guides_f64(
                moving.as_ptr(),
                core::ptr::null(),
                siblings.as_ptr(),
                siblings.len() / 4,
                6.0,
                packet.as_mut_ptr(),
            )
        };
        assert_eq!(rc, FUTUREOX_MOBILE_OK);
    }

    // Direct hot-path allocation check: a raw gesture snap query must not
    // allocate even one temporary Vec for decoded sibling rectangles.
    let calls_before_snap = ALLOC_CALLS.load(Ordering::SeqCst);
    let mut snap_packet = [0.0_f64; 30];
    // SAFETY: all pointers are valid for the declared counts.
    let snap_rc = unsafe {
        futureox_mobile_snap_guides_f64(
            moving.as_ptr(),
            core::ptr::null(),
            siblings.as_ptr(),
            siblings.len() / 4,
            6.0,
            snap_packet.as_mut_ptr(),
        )
    };
    assert_eq!(snap_rc, FUTUREOX_MOBILE_OK);
    let calls_after_snap = ALLOC_CALLS.load(Ordering::SeqCst);
    assert_eq!(
        calls_after_snap, calls_before_snap,
        "mobile snap hot path must be allocation-free"
    );

    let baseline = LIVE_BYTES.load(Ordering::SeqCst);
    for _ in 0..32 {
        run_session_cycle();
        let mut packet = [0.0_f64; 30];
        // SAFETY: all pointers are valid for the declared counts.
        let rc = unsafe {
            futureox_mobile_snap_guides_f64(
                moving.as_ptr(),
                core::ptr::null(),
                siblings.as_ptr(),
                siblings.len() / 4,
                6.0,
                packet.as_mut_ptr(),
            )
        };
        assert_eq!(rc, FUTUREOX_MOBILE_OK);
        core::hint::black_box(packet);
    }
    let after = LIVE_BYTES.load(Ordering::SeqCst);
    assert_eq!(
        after, baseline,
        "live Rust allocation bytes drifted by {} after balanced mobile cycles",
        after - baseline
    );
}
