//! Cross-language ABI size/alignment invariants shared with
//! `include/futureox_mobile_ffi.h`, plus runtime fail-closed rejection of
//! misaligned caller pointers before any dereference can occur.

use futureox_design_mobile_ffi::{
    FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT, FUTUREOX_MOBILE_OK, FUTUREOX_TOUCH_MOVED,
    FutureoxMobileCamera, FutureoxMobileHostPolicy, FutureoxMobileSession, FutureoxTouchSample,
    futureox_mobile_pinch_camera, futureox_mobile_session_create,
    futureox_mobile_session_destroy, futureox_mobile_session_ingest_touches,
    futureox_mobile_session_load_document, futureox_mobile_session_node_count,
    futureox_mobile_session_render_rgba8, futureox_mobile_session_set_camera,
    futureox_mobile_snap_guides_f64,
};

#[test]
fn mobile_ffi_struct_layouts_match_c_header() {
    use core::mem::{align_of, offset_of, size_of};

    assert_eq!(size_of::<FutureoxMobileHostPolicy>(), 24);
    assert_eq!(align_of::<FutureoxMobileHostPolicy>(), align_of::<u64>());
    assert_eq!(offset_of!(FutureoxMobileHostPolicy, max_document_bytes), 0);
    assert_eq!(offset_of!(FutureoxMobileHostPolicy, max_frame_pixels), 8);
    assert_eq!(offset_of!(FutureoxMobileHostPolicy, max_touch_batch), 16);
    assert_eq!(offset_of!(FutureoxMobileHostPolicy, flags), 20);

    assert_eq!(size_of::<FutureoxMobileCamera>(), 32);
    assert_eq!(align_of::<FutureoxMobileCamera>(), align_of::<f64>());
    assert_eq!(offset_of!(FutureoxMobileCamera, x), 0);
    assert_eq!(offset_of!(FutureoxMobileCamera, y), 8);
    assert_eq!(offset_of!(FutureoxMobileCamera, zoom), 16);
    assert_eq!(offset_of!(FutureoxMobileCamera, viewport_width), 24);
    assert_eq!(offset_of!(FutureoxMobileCamera, viewport_height), 28);

    assert_eq!(size_of::<FutureoxTouchSample>(), 64);
    assert_eq!(align_of::<FutureoxTouchSample>(), align_of::<f64>());
    assert_eq!(offset_of!(FutureoxTouchSample, x), 0);
    assert_eq!(offset_of!(FutureoxTouchSample, y), 8);
    assert_eq!(offset_of!(FutureoxTouchSample, timestamp_ms), 16);
    assert_eq!(offset_of!(FutureoxTouchSample, pressure), 24);
    assert_eq!(offset_of!(FutureoxTouchSample, altitude_rad), 28);
    assert_eq!(offset_of!(FutureoxTouchSample, azimuth_rad), 32);
    assert_eq!(offset_of!(FutureoxTouchSample, roll_rad), 36);
    assert_eq!(offset_of!(FutureoxTouchSample, pointer_id), 40);
    assert_eq!(offset_of!(FutureoxTouchSample, phase), 44);
    assert_eq!(offset_of!(FutureoxTouchSample, tool_kind), 45);
    assert_eq!(offset_of!(FutureoxTouchSample, modifiers), 46);
    assert_eq!(offset_of!(FutureoxTouchSample, radius_x), 48);
    assert_eq!(offset_of!(FutureoxTouchSample, radius_y), 52);
    assert_eq!(offset_of!(FutureoxTouchSample, reserved), 56);
}

fn misaligned_ptr<T>(buf: &mut [u8]) -> *mut T {
    let align = core::mem::align_of::<T>();
    assert!(align > 1);
    let base = buf.as_mut_ptr() as usize;
    let offset = (1..align)
        .find(|&offset| (base + offset) % align != 0)
        .expect("buffer contains a misaligned address");
    assert!(offset + core::mem::size_of::<T>() <= buf.len());
    // SAFETY: `offset` stays inside `buf`; the pointer is never dereferenced.
    unsafe { buf.as_mut_ptr().add(offset).cast::<T>() }
}

#[test]
fn misaligned_session_handles_fail_closed_before_dereference() {
    unsafe {
        let mut session_buf = [0_u8; 64];
        let align = core::mem::align_of::<FutureoxMobileSession>();
        assert!(align > 1);
        let base = session_buf.as_mut_ptr() as usize;
        let offset = (1..align)
            .find(|&offset| (base + offset) % align != 0)
            .expect("buffer contains a misaligned address");
        let bad_session = session_buf.as_mut_ptr().add(offset).cast::<FutureoxMobileSession>();

        assert_eq!(
            futureox_mobile_session_load_document(bad_session, b"{}".as_ptr(), 2),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
        assert_eq!(futureox_mobile_session_node_count(bad_session), 0);
        let camera = FutureoxMobileCamera {
            x: 0.0,
            y: 0.0,
            zoom: 1.0,
            viewport_width: 16,
            viewport_height: 16,
        };
        assert_eq!(
            futureox_mobile_session_set_camera(bad_session, &camera),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
        assert_eq!(
            futureox_mobile_session_ingest_touches(
                bad_session,
                core::ptr::null(),
                0,
                core::ptr::null_mut(),
                core::ptr::null_mut(),
            ),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
        let mut frame = [0_u8; 16 * 16 * 4];
        assert_eq!(
            futureox_mobile_session_render_rgba8(bad_session, frame.as_mut_ptr(), frame.len()),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
        // Misaligned handles are ignored instead of dereferenced or freed.
        futureox_mobile_session_destroy(bad_session);
    }
}

#[test]
fn misaligned_ffi_pointers_fail_closed_without_mutating_state() {
    unsafe {
        let mut policy_buf = [0_u8; 512];
        let bad_policy = misaligned_ptr::<FutureoxMobileHostPolicy>(&mut policy_buf);
        assert!(futureox_mobile_session_create(bad_policy).is_null());

        let session = futureox_mobile_session_create(core::ptr::null());
        assert!(!session.is_null());

        let mut camera_buf = [0_u8; 512];
        let bad_camera = misaligned_ptr::<FutureoxMobileCamera>(&mut camera_buf);
        assert_eq!(
            futureox_mobile_session_set_camera(session, bad_camera),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );

        let camera = FutureoxMobileCamera {
            x: 0.0,
            y: 0.0,
            zoom: 1.0,
            viewport_width: 32,
            viewport_height: 24,
        };
        let mut next = camera;
        let mut next_buf = [0_u8; 512];
        let bad_next = misaligned_ptr::<FutureoxMobileCamera>(&mut next_buf);
        assert_eq!(
            futureox_mobile_pinch_camera(&camera, 0.0, 0.0, 0.0, 0.0, 2.0, 0.5, 4.0, bad_next),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
        let mut current_buf = [0_u8; 512];
        let bad_current = misaligned_ptr::<FutureoxMobileCamera>(&mut current_buf);
        assert_eq!(
            futureox_mobile_pinch_camera(
                bad_current, 0.0, 0.0, 0.0, 0.0, 2.0, 0.5, 4.0, &mut next
            ),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );

        let sample = FutureoxTouchSample {
            x: 2.0,
            y: 3.0,
            timestamp_ms: 1.0,
            pressure: 0.5,
            altitude_rad: 1.0,
            azimuth_rad: 0.0,
            roll_rad: 0.0,
            pointer_id: 1,
            phase: FUTUREOX_TOUCH_MOVED,
            tool_kind: 0,
            modifiers: 0,
            radius_x: 1.0,
            radius_y: 1.0,
            reserved: [0; 2],
        };
        let mut arc_len = 0.0_f64;
        let mut tip = [0.0_f64; 2];
        let mut out_buf = [0_u8; 512];
        let bad_out = misaligned_ptr::<f64>(&mut out_buf);
        assert_eq!(
            futureox_mobile_session_ingest_touches(
                session,
                &sample,
                1,
                bad_out,
                tip.as_mut_ptr()
            ),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
        assert_eq!(arc_len.to_bits(), 0.0_f64.to_bits());
        assert_eq!(tip, [0.0, 0.0]);

        let mut samples_buf = [0_u8; 512];
        let bad_samples = misaligned_ptr::<FutureoxTouchSample>(&mut samples_buf);
        arc_len = 7.0;
        assert_eq!(
            futureox_mobile_session_ingest_touches(
                session,
                bad_samples,
                1,
                &mut arc_len,
                tip.as_mut_ptr()
            ),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
        assert_eq!(arc_len, 7.0);
        assert_eq!(tip, [0.0, 0.0]);

        let moving = [1.0_f64, 2.0, 3.0, 4.0];
        let sibling = [0.0_f64; 4];
        let mut packet = [0.0_f64; 30];
        let mut f64_buf = [0_u8; 512];
        let bad_f64 = misaligned_ptr::<f64>(&mut f64_buf);
        assert_eq!(
            futureox_mobile_snap_guides_f64(
                bad_f64,
                core::ptr::null(),
                sibling.as_ptr(),
                1,
                6.0,
                packet.as_mut_ptr()
            ),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
        assert_eq!(
            futureox_mobile_snap_guides_f64(
                moving.as_ptr(),
                bad_f64,
                sibling.as_ptr(),
                1,
                6.0,
                packet.as_mut_ptr()
            ),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
        assert_eq!(
            futureox_mobile_snap_guides_f64(
                moving.as_ptr(),
                core::ptr::null(),
                bad_f64,
                1,
                6.0,
                packet.as_mut_ptr()
            ),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
        assert_eq!(
            futureox_mobile_snap_guides_f64(
                moving.as_ptr(),
                core::ptr::null(),
                sibling.as_ptr(),
                1,
                6.0,
                bad_f64
            ),
            FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT
        );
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

        futureox_mobile_session_destroy(session);
    }
}
