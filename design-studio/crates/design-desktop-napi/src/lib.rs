//! In-process Node-API v8 native addon for Futureox Design Electron desktop.
//!
//! Eliminates `design-render` subprocess JSON-line framing and base64 chunking,
//! provides zero-copy RGBA8 `Buffer` output (with automatic V8-Sandbox copy
//! fallback in Electron), and on macOS exposes zero-readback Metal `IOSurface`
//! presentation for Electron 44's `sharedTexture` → `VideoFrame` path.

mod dxgi_stub;
#[cfg(target_os = "macos")]
mod iosurface_metal;
mod napi_helpers;
mod napi_sys;
mod poll;
pub mod session;

use crate::napi_helpers::*;
use crate::napi_sys::*;
use std::ffi::c_void;
use std::ptr;

unsafe extern "C" fn env_cleanup(_arg: *mut c_void) {
    session::destroy_all_sessions();
}

unsafe extern "C" fn js_addon_info(env: napi_env, _info: napi_callback_info) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let obj = unsafe { create_object(env) }?;
        unsafe {
            set_named_property(env, obj, "abi", create_string(env, "napi-v8")?)?;
            set_named_property(env, obj, "platform", create_string(env, std::env::consts::OS)?)?;
            set_named_property(env, obj, "arch", create_string(env, std::env::consts::ARCH)?)?;
            set_named_property(
                env,
                obj,
                "sharedTextureSupported",
                create_bool(env, cfg!(target_os = "macos"))?,
            )?;
        }
        Ok(obj)
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

unsafe extern "C" fn js_create_session(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<1>(env, info) }?;
        let options_json = unsafe { get_optional_string(env, &argv[..argc], 0) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:createSession",
                move || session::create_session(options_json),
                |env, created| {
                    let obj = create_object(env)?;
                    set_named_property(env, obj, "sessionId", create_f64(env, created.session_id as f64)?)?;
                    set_named_property(env, obj, "backend", create_string(env, &created.backend)?)?;
                    let adapter_val = match created.adapter {
                        Some(adapter) => {
                            let val = serde_json::to_value(adapter)
                                .map_err(|e| NapiError::new(e.to_string()))?;
                            json_to_napi(env, &val)?
                        }
                        None => get_null(env)?,
                    };
                    set_named_property(env, obj, "adapter", adapter_val)?;
                    Ok(obj)
                },
            )
        }
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

unsafe extern "C" fn js_load_document(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<3>(env, info) }?;
        if argc < 2 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "loadDocument requires (sessionId, documentJson, fontBuffer?)",
            ));
        }
        let session_id = unsafe { get_u64_id(env, argv[0], "sessionId") }?;
        let document_json = unsafe { get_string(env, argv[1]) }?;
        let font_bytes = unsafe { get_optional_bytes(env, &argv[..argc], 2) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:loadDocument",
                move || session::load_document(session_id, document_json, font_bytes),
                |env, ()| {
                    let obj = create_object(env)?;
                    set_named_property(env, obj, "ok", create_bool(env, true)?)?;
                    Ok(obj)
                },
            )
        }
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

unsafe extern "C" fn js_render_frame(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<3>(env, info) }?;
        if argc < 2 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "renderFrame requires (sessionId, optionsJson, pan?)",
            ));
        }
        let session_id = unsafe { get_u64_id(env, argv[0], "sessionId") }?;
        let options_json = unsafe { get_string(env, argv[1]) }?;
        let pan = unsafe { get_f64_or_default(env, &argv[..argc], 2, 0.0) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:renderFrame",
                move || session::render_frame(session_id, options_json, pan),
                |env, frame| {
                    let obj = create_object(env)?;
                    set_named_property(env, obj, "width", create_u32(env, frame.width)?)?;
                    set_named_property(env, obj, "height", create_u32(env, frame.height)?)?;
                    set_named_property(env, obj, "rgba", create_owned_buffer(env, frame.rgba)?)?;
                    set_named_property(env, obj, "encoding", create_string(env, "rgba8")?)?;
                    set_named_property(env, obj, "stats", json_to_napi(env, &frame.stats)?)?;
                    Ok(obj)
                },
            )
        }
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

unsafe extern "C" fn js_render_shared_texture(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<3>(env, info) }?;
        if argc < 2 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "renderSharedTexture requires (sessionId, optionsJson, pan?)",
            ));
        }
        let session_id = unsafe { get_u64_id(env, argv[0], "sessionId") }?;
        let options_json = unsafe { get_string(env, argv[1]) }?;
        let pan = unsafe { get_f64_or_default(env, &argv[..argc], 2, 0.0) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:renderSharedTexture",
                move || session::render_shared_texture(session_id, options_json, pan),
                |env, out| {
                    let obj = create_object(env)?;
                    set_named_property(env, obj, "width", create_u32(env, out.width)?)?;
                    set_named_property(env, obj, "height", create_u32(env, out.height)?)?;
                    set_named_property(
                        env,
                        obj,
                        "pixelFormat",
                        create_string(env, out.pixel_format)?,
                    )?;
                    set_named_property(
                        env,
                        obj,
                        "ioSurface",
                        create_buffer_copy(env, &out.io_surface_bytes)?,
                    )?;
                    set_named_property(
                        env,
                        obj,
                        "handleId",
                        create_f64(env, out.handle_id as f64)?,
                    )?;
                    set_named_property(env, obj, "stats", json_to_napi(env, &out.stats)?)?;
                    Ok(obj)
                },
            )
        }
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

unsafe extern "C" fn js_release_shared_texture(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<2>(env, info) }?;
        if argc < 2 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "releaseSharedTexture requires (sessionId, handleId)",
            ));
        }
        let session_id = unsafe { get_u64_id(env, argv[0], "sessionId") }?;
        let handle_id = unsafe { get_u64_id(env, argv[1], "handleId") }?;
        let released = session::release_shared_texture(session_id, handle_id);
        unsafe { create_bool(env, released) }
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

unsafe extern "C" fn js_stats(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<1>(env, info) }?;
        if argc < 1 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "stats requires (sessionId)",
            ));
        }
        let session_id = unsafe { get_u64_id(env, argv[0], "sessionId") }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:stats",
                move || session::session_stats(session_id),
                |env, value| json_to_napi(env, &value),
            )
        }
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

unsafe extern "C" fn js_destroy_session(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<1>(env, info) }?;
        if argc < 1 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "destroySession requires (sessionId)",
            ));
        }
        let session_id = unsafe { get_u64_id(env, argv[0], "sessionId") }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:destroySession",
                move || session::destroy_session(session_id),
                |env, ()| {
                    let obj = create_object(env)?;
                    set_named_property(env, obj, "ok", create_bool(env, true)?)?;
                    Ok(obj)
                },
            )
        }
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

unsafe extern "C" fn js_decode_forma_binary(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<1>(env, info) }?;
        if argc < 1 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "decodeFormaBinary requires (buffer)",
            ));
        }
        let bytes = unsafe { get_bytes(env, argv[0]) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:decodeFormaBinary",
                move || {
                    futureox_design_kernel::binfmt::decode_authored_json(&bytes)
                        .map_err(NapiError::new)
                },
                |env, json_str| create_string(env, &json_str),
            )
        }
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

unsafe extern "C" fn js_encode_forma_binary(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<1>(env, info) }?;
        if argc < 1 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "encodeFormaBinary requires (docJson)",
            ));
        }
        let doc_json = unsafe { get_string(env, argv[0]) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:encodeFormaBinary",
                move || {
                    futureox_design_kernel::binfmt::encode_authored_json(&doc_json)
                        .map_err(NapiError::new)
                },
                |env, bytes| create_owned_buffer(env, bytes),
            )
        }
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

unsafe extern "C" fn js_render_cpu_rgba(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<2>(env, info) }?;
        if argc < 2 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "renderCpuRgba requires (docJson, optionsJson)",
            ));
        }
        let doc_json = unsafe { get_string(env, argv[0]) }?;
        let options_json = unsafe { get_string(env, argv[1]) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:renderCpuRgba",
                move || session::render_cpu_rgba(doc_json, options_json),
                |env, (width, height, rgba)| {
                    let obj = create_object(env)?;
                    set_named_property(env, obj, "width", create_u32(env, width)?)?;
                    set_named_property(env, obj, "height", create_u32(env, height)?)?;
                    set_named_property(env, obj, "rgba", create_owned_buffer(env, rgba)?)?;
                    Ok(obj)
                },
            )
        }
    })();
    match res {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

/// Standard Node-API v8 module initializer resolved by Node 24 and Electron 44.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(
    env: napi_env,
    exports: napi_value,
) -> napi_value {
    let init = (|| -> Result<napi_value, NapiError> {
        unsafe {
            napi_add_env_cleanup_hook(env, Some(env_cleanup), ptr::null_mut());
            export_function(env, exports, "addonInfo", js_addon_info)?;
            export_function(env, exports, "createSession", js_create_session)?;
            export_function(env, exports, "loadDocument", js_load_document)?;
            export_function(env, exports, "renderFrame", js_render_frame)?;
            export_function(env, exports, "renderSharedTexture", js_render_shared_texture)?;
            export_function(
                env,
                exports,
                "releaseSharedTexture",
                js_release_shared_texture,
            )?;
            export_function(env, exports, "stats", js_stats)?;
            export_function(env, exports, "destroySession", js_destroy_session)?;
            export_function(env, exports, "decodeFormaBinary", js_decode_forma_binary)?;
            export_function(env, exports, "encodeFormaBinary", js_encode_forma_binary)?;
            export_function(env, exports, "renderCpuRgba", js_render_cpu_rgba)?;
        }
        Ok(exports)
    })();
    match init {
        Ok(v) => v,
        Err(err) => unsafe { throw_error(env, &err) },
    }
}

#[cfg(test)]
mod tests {
    use super::session;
    use serde_json::json;

    fn sample_doc() -> String {
        json!({
            "schemaVersion": 1,
            "id": "napi-test",
            "name": "napi-test",
            "pages": [{"id": "p", "name": "Page", "children": ["a", "b"], "background": "#ffffff"}],
            "nodes": {
                "a": {
                    "id": "a",
                    "kind": "rectangle",
                    "width": 64,
                    "height": 48,
                    "fills": [{"kind": "solid", "color": "#3777e8"}]
                },
                "b": {
                    "id": "b",
                    "kind": "rectangle",
                    "width": 32,
                    "height": 32,
                    "transform": [1, 0, 0, 1, 16, 8],
                    "fills": [{"kind": "solid", "color": "#ff3300", "opacity": 0.5}]
                }
            }
        })
        .to_string()
    }

    #[test]
    fn cpu_session_renders_and_cleans_up() {
        let created = session::create_session(Some(r#"{"cpuOnly":true}"#.into())).unwrap();
        assert_eq!(created.backend, "cpu");
        session::load_document(created.session_id, sample_doc(), None).unwrap();
        let opts = json!({
            "pageId": "p",
            "width": 64,
            "height": 48,
            "view": {"x": 0, "y": 0, "zoom": 1}
        })
        .to_string();
        let frame = session::render_frame(created.session_id, opts.clone(), 0.0).unwrap();
        assert_eq!(frame.width, 64);
        assert_eq!(frame.height, 48);
        assert_eq!(frame.rgba.len(), 64 * 48 * 4);
        let (_, _, direct_rgba) = session::render_cpu_rgba(sample_doc(), opts).unwrap();
        assert_eq!(frame.rgba, direct_rgba);
        let stats = session::session_stats(created.session_id).unwrap();
        assert_eq!(stats["frames"], 1);
        session::destroy_session(created.session_id).unwrap();
    }

    #[test]
    fn forma_binary_roundtrip_matches_authored_json() {
        let doc = sample_doc();
        let encoded = futureox_design_kernel::binfmt::encode_authored_json(&doc).unwrap();
        let decoded = futureox_design_kernel::binfmt::decode_authored_json(&encoded).unwrap();
        let a: serde_json::Value = serde_json::from_str(&doc).unwrap();
        let b: serde_json::Value = serde_json::from_str(&decoded).unwrap();
        assert_eq!(a["id"], b["id"]);
        assert_eq!(a["pages"], b["pages"]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn metal_shared_texture_pool_recycles_and_releases_cleanly() {
        let created = session::create_session(Some(r#"{"backend":"metal"}"#.into())).unwrap();
        assert_eq!(created.backend.to_ascii_lowercase(), "metal");
        session::load_document(created.session_id, sample_doc(), None).unwrap();
        let opts = json!({
            "pageId": "p",
            "width": 96,
            "height": 64,
            "transparent": true,
            "view": {"x": 0, "y": 0, "zoom": 1}
        })
        .to_string();
        let first = session::render_shared_texture(created.session_id, opts.clone(), 0.0).unwrap();
        assert_eq!(first.width, 96);
        assert_eq!(first.height, 64);
        assert_ne!(u64::from_ne_bytes(first.io_surface_bytes), 0);
        assert_eq!(
            session::session_shared_pool_counts(created.session_id),
            Some((1, 0))
        );
        assert!(session::release_shared_texture(
            created.session_id,
            first.handle_id
        ));
        assert!(!session::release_shared_texture(
            created.session_id,
            first.handle_id
        ));
        assert_eq!(
            session::session_shared_pool_counts(created.session_id),
            Some((0, 1))
        );
        // Second render at identical dimensions reuses the exact idle slot!
        let second = session::render_shared_texture(created.session_id, opts, 0.0).unwrap();
        assert_eq!(second.io_surface_bytes, first.io_surface_bytes);
        assert!(session::release_shared_texture(
            created.session_id,
            second.handle_id
        ));
        // Resize evicts old idle slot and allocates new dimensions cleanly.
        let resized_opts = json!({
            "pageId": "p",
            "width": 128,
            "height": 96,
            "view": {"x": 0, "y": 0, "zoom": 1}
        })
        .to_string();
        let resized = session::render_shared_texture(created.session_id, resized_opts, 0.0).unwrap();
        assert_eq!(resized.width, 128);
        assert_eq!(resized.height, 96);
        assert_eq!(
            session::session_shared_pool_counts(created.session_id),
            Some((1, 0))
        );
        assert!(session::release_shared_texture(
            created.session_id,
            resized.handle_id
        ));
        session::destroy_session(created.session_id).unwrap();
    }
}
