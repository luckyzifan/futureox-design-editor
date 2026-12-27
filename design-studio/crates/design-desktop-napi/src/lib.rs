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
        let (handle_kind, probe_ready) = crate::dxgi_stub::platform_shared_surface_probe();
        unsafe {
            set_named_property(env, obj, "abi", create_string(env, "napi-v8")?)?;
            set_named_property(
                env,
                obj,
                "platform",
                create_string(env, std::env::consts::OS)?,
            )?;
            set_named_property(
                env,
                obj,
                "arch",
                create_string(env, std::env::consts::ARCH)?,
            )?;
            set_named_property(
                env,
                obj,
                "sharedTextureSupported",
                create_bool(env, cfg!(target_os = "macos"))?,
            )?;
            set_named_property(
                env,
                obj,
                "sharedSurfaceHandleKind",
                create_string(env, handle_kind)?,
            )?;
            set_named_property(
                env,
                obj,
                "sharedSurfaceProbeReady",
                create_bool(env, probe_ready)?,
            )?;
            set_named_property(
                env,
                obj,
                "directSurfaceEnabled",
                create_bool(env, crate::dxgi_stub::direct_surface_env_enabled())?,
            )?;
            set_named_property(
                env,
                obj,
                "mslTileBlendEnabled",
                create_bool(env, crate::dxgi_stub::msl_tile_blend_env_enabled())?,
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
                    set_named_property(
                        env,
                        obj,
                        "sessionId",
                        create_f64(env, created.session_id as f64)?,
                    )?;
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

unsafe extern "C" fn js_decode_forma_binary(env: napi_env, info: napi_callback_info) -> napi_value {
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

unsafe extern "C" fn js_encode_forma_binary(env: napi_env, info: napi_callback_info) -> napi_value {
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

unsafe extern "C" fn js_apply_document_patch(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<2>(env, info) }?;
        if argc < 2 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "applyDocumentPatch requires (sessionId, patchJson)",
            ));
        }
        let session_id = unsafe { get_u64_id(env, argv[0], "sessionId") }?;
        let patch_json = unsafe { get_string(env, argv[1]) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:applyDocumentPatch",
                move || session::apply_document_patch(session_id, patch_json),
                |env, out| {
                    let obj = create_object(env)?;
                    set_named_property(env, obj, "ok", create_bool(env, true)?)?;
                    set_named_property(env, obj, "full", create_bool(env, out.full)?)?;
                    if let Some(t) = out.translation_only {
                        set_named_property(env, obj, "translationOnly", create_bool(env, t)?)?;
                    }
                    if let Some(bounds) = out.bounds {
                        set_named_property(
                            env,
                            obj,
                            "bounds",
                            json_to_napi(env, &serde_json::json!(bounds))?,
                        )?;
                    }
                    if let Some(rects) = out.rects {
                        set_named_property(
                            env,
                            obj,
                            "rects",
                            json_to_napi(env, &serde_json::json!(rects))?,
                        )?;
                    }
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

unsafe extern "C" fn js_apply_interaction_transforms(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<2>(env, info) }?;
        if argc < 2 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "applyInteractionTransforms requires (sessionId, transformsJson)",
            ));
        }
        let session_id = unsafe { get_u64_id(env, argv[0], "sessionId") }?;
        let transforms_json = unsafe { get_string(env, argv[1]) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:applyInteractionTransforms",
                move || session::apply_interaction_transforms(session_id, transforms_json),
                |env, retained| {
                    let obj = create_object(env)?;
                    set_named_property(env, obj, "ok", create_bool(env, true)?)?;
                    set_named_property(env, obj, "retained", create_bool(env, retained)?)?;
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

unsafe extern "C" fn js_apply_interaction_transforms_binary(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<3>(env, info) }?;
        if argc < 3 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "applyInteractionTransformsBinary requires (sessionId, nodeIds, matricesFloat64)",
            ));
        }
        let session_id = unsafe { get_u64_id(env, argv[0], "sessionId") }?;
        let node_ids_newline = match unsafe { value_type(env, argv[1]) }? {
            NAPI_STRING => unsafe { get_string(env, argv[1]) }?,
            _ => unsafe { get_string_array(env, argv[1], 4096) }?.join("\n"),
        };
        let matrices = unsafe { get_f64_typedarray(env, argv[2], 4096 * 6) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:applyInteractionTransformsBinary",
                move || {
                    session::apply_interaction_transforms_binary(
                        session_id,
                        node_ids_newline,
                        matrices,
                    )
                },
                |env, retained| {
                    let obj = create_object(env)?;
                    set_named_property(env, obj, "ok", create_bool(env, true)?)?;
                    set_named_property(env, obj, "retained", create_bool(env, retained)?)?;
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

unsafe extern "C" fn js_compile_gpu_packet(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = (|| -> Result<napi_value, NapiError> {
        let (argc, argv) = unsafe { get_cb_args::<2>(env, info) }?;
        if argc < 2 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "compileGpuPacket requires (sessionId, optionsJson)",
            ));
        }
        let session_id = unsafe { get_u64_id(env, argv[0], "sessionId") }?;
        let options_json = unsafe { get_string(env, argv[1]) }?;
        unsafe {
            queue_async_promise(
                env,
                "futureox:compileGpuPacket",
                move || session::compile_gpu_packet(session_id, options_json),
                |env, packet| create_owned_buffer(env, packet),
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
pub unsafe extern "C" fn napi_register_module_v1(env: napi_env, exports: napi_value) -> napi_value {
    let init = (|| -> Result<napi_value, NapiError> {
        unsafe {
            napi_add_env_cleanup_hook(env, Some(env_cleanup), ptr::null_mut());
            export_function(env, exports, "addonInfo", js_addon_info)?;
            export_function(env, exports, "createSession", js_create_session)?;
            export_function(env, exports, "loadDocument", js_load_document)?;
            export_function(env, exports, "applyDocumentPatch", js_apply_document_patch)?;
            export_function(
                env,
                exports,
                "applyInteractionTransforms",
                js_apply_interaction_transforms,
            )?;
            export_function(
                env,
                exports,
                "applyInteractionTransformsBinary",
                js_apply_interaction_transforms_binary,
            )?;
            export_function(env, exports, "compileGpuPacket", js_compile_gpu_packet)?;
            export_function(env, exports, "renderFrame", js_render_frame)?;
            export_function(
                env,
                exports,
                "renderSharedTexture",
                js_render_shared_texture,
            )?;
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
    fn incremental_patch_binary_transforms_and_gpu_packet_match_full_reload_and_accelerate() {
        let n = 1500usize;
        let mut children = Vec::with_capacity(n);
        let mut nodes = serde_json::Map::new();
        for i in 0..n {
            let id = format!("n{i}");
            let x = ((i % 50) * 12) as f64;
            let y = ((i / 50) * 12) as f64;
            children.push(json!(id));
            nodes.insert(
                id.clone(),
                json!({
                    "id": id,
                    "kind": "rectangle",
                    "width": 10,
                    "height": 10,
                    "transform": [1, 0, 0, 1, x, y],
                    "fills": [{"kind": "solid", "color": if i == 0 { "#ff3300" } else { "#3777e8" }}]
                }),
            );
        }
        let mut doc_val = json!({
            "schemaVersion": 1,
            "id": "napi-bench",
            "name": "napi-bench",
            "pages": [{"id": "p", "name": "Page", "children": children, "background": "#ffffff"}],
            "nodes": nodes
        });
        let initial_json = doc_val.to_string();
        let opts = json!({
            "pageId": "p",
            "width": 64,
            "height": 64,
            "view": {"x": 0, "y": 0, "zoom": 1}
        })
        .to_string();

        let inc_sess = session::create_session(Some(r#"{"cpuOnly":true}"#.into())).unwrap();
        let full_sess = session::create_session(Some(r#"{"cpuOnly":true}"#.into())).unwrap();
        session::load_document(inc_sess.session_id, initial_json.clone(), None).unwrap();
        session::load_document(full_sess.session_id, initial_json, None).unwrap();

        // Warm GPU packet compilation works in-process on session worker thread.
        let packet = session::compile_gpu_packet(inc_sess.session_id, opts.clone()).unwrap();
        assert!(!packet.is_empty());

        let steps = 20usize;
        let t_full = std::time::Instant::now();
        for step in 1..=steps {
            doc_val["nodes"]["n0"]["transform"] = json!([1, 0, 0, 1, (step * 2) as f64, 4.0]);
            session::load_document(full_sess.session_id, doc_val.to_string(), None).unwrap();
        }
        let full_ms = t_full.elapsed().as_secs_f64() * 1000.0;

        let t_inc = std::time::Instant::now();
        for step in 1..=steps {
            let retained = session::apply_interaction_transforms_binary(
                inc_sess.session_id,
                "n0".into(),
                vec![1.0, 0.0, 0.0, 1.0, (step * 2) as f64, 4.0],
            )
            .unwrap();
            assert!(retained, "leaf drag must stay on retained pose path");
        }
        let inc_ms = t_inc.elapsed().as_secs_f64() * 1000.0;
        eprintln!(
            "BENCH_NAPI_INCREMENTAL_PATCH_VS_RELOAD nodes={n} steps={steps} full_reload_ms={full_ms:.3} inc_binary_ms={inc_ms:.3} speedup={:.2}x",
            full_ms / inc_ms.max(0.001)
        );

        let full_frame = session::render_frame(full_sess.session_id, opts.clone(), 0.0).unwrap();
        let inc_frame = session::render_frame(inc_sess.session_id, opts.clone(), 0.0).unwrap();
        assert_eq!(
            full_frame.rgba, inc_frame.rgba,
            "binary interaction transforms must match full reload pixel-for-pixel"
        );

        // Also verify JSON document patch updates fill color pixel-identically!
        let mut patched_node = doc_val["nodes"]["n0"].clone();
        patched_node["fills"] = json!([{"kind": "solid", "color": "#00cc44"}]);
        doc_val["nodes"]["n0"] = patched_node.clone();
        let patch_out = session::apply_document_patch(
            inc_sess.session_id,
            json!({"nodes": {"n0": patched_node}}).to_string(),
        )
        .unwrap();
        assert!(!patch_out.full || patch_out.bounds.is_some());
        session::load_document(full_sess.session_id, doc_val.to_string(), None).unwrap();
        let full_after = session::render_frame(full_sess.session_id, opts.clone(), 0.0).unwrap();
        let inc_after = session::render_frame(inc_sess.session_id, opts, 0.0).unwrap();
        assert_eq!(
            full_after.rgba, inc_after.rgba,
            "incremental patch must match full reload pixel-for-pixel"
        );

        // Verify JSON interaction transforms helper works too.
        assert!(
            session::apply_interaction_transforms(
                inc_sess.session_id,
                json!({"n0": [1, 0, 0, 1, 22, 6]}).to_string(),
            )
            .unwrap()
        );

        session::destroy_session(inc_sess.session_id).unwrap();
        session::destroy_session(full_sess.session_id).unwrap();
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
        let second = session::render_shared_texture(created.session_id, opts.clone(), 0.0).unwrap();
        assert_eq!(first.stats["scene_compiles"], 1);
        let released = first.stats["released_scratch_bytes"].as_u64().unwrap();
        if std::env::var("CORE_NATIVE_NAVIGATION").as_deref() == Ok("1") {
            assert!(released > 0);
        } else {
            assert_eq!(released, 0);
        }
        assert_eq!(second.stats["released_scratch_bytes"], 0);
        assert_eq!(second.stats["scene_reuses"], 1);
        assert_eq!(second.stats["scene_compiles"], 0);
        assert_eq!(second.stats["submissions"], 0);
        assert_ne!(first.handle_id, second.handle_id);
        assert!(!session::release_shared_texture(
            created.session_id,
            first.handle_id
        ));
        assert_eq!(second.io_surface_bytes, first.io_surface_bytes);
        assert!(session::release_shared_texture(
            created.session_id,
            second.handle_id
        ));
        // The first readback after a shared copy must re-upload its uniforms
        // and instances. A stale CPU mirror makes the new buffers draw zeroes.
        let exact = session::render_frame(created.session_id, opts.clone(), 0.0).unwrap();
        assert!(exact.rgba.chunks_exact(4).any(|pixel| pixel[3] != 0));
        let moved = session::render_shared_texture(created.session_id, opts.clone(), 3.0).unwrap();
        assert_eq!(moved.stats["scene_compiles"], 1);
        let pending =
            session::render_shared_texture(created.session_id, opts.clone(), 3.0).unwrap();
        assert_ne!(pending.io_surface_bytes, moved.io_surface_bytes);
        assert_eq!(pending.stats["scene_compiles"], 1);
        assert!(session::release_shared_texture(
            created.session_id,
            moved.handle_id
        ));
        assert!(session::release_shared_texture(
            created.session_id,
            pending.handle_id
        ));
        session::load_document(created.session_id, sample_doc(), None).unwrap();
        let new_owner = session::render_shared_texture(created.session_id, opts, 3.0).unwrap();
        assert_eq!(new_owner.stats["scene_compiles"], 1);
        assert!(session::release_shared_texture(
            created.session_id,
            new_owner.handle_id
        ));
        // Resize evicts old idle slot and allocates new dimensions cleanly.
        let resized_opts = json!({
            "pageId": "p",
            "width": 128,
            "height": 96,
            "view": {"x": 0, "y": 0, "zoom": 1}
        })
        .to_string();
        let resized =
            session::render_shared_texture(created.session_id, resized_opts, 0.0).unwrap();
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
        assert_eq!(
            session::retired_shared_pool_counts(created.session_id),
            None
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn metal_focus_retains_only_compatible_late_releases() {
        let id = session::create_session(Some(r#"{"backend":"metal"}"#.into()))
            .unwrap()
            .session_id;
        session::load_document(id, sample_doc(), None).unwrap();
        let frame = |width| {
            json!({
                "pageId": "p", "width": width, "height": 64,
                "view": {"x": 0, "y": 0, "zoom": 1}
            })
            .to_string()
        };
        let wide = session::render_shared_texture(id, frame(160), 0.).unwrap();
        let focus = session::render_shared_texture(id, frame(96), 0.).unwrap();
        assert_eq!(session::session_shared_pool_counts(id), Some((2, 0)));
        assert!(crate::iosurface_metal::probe_cf_retain_release(
            wide.io_surface_bytes
        ));
        assert!(session::release_shared_texture(id, wide.handle_id));
        let navigation = std::env::var("CORE_NATIVE_NAVIGATION").as_deref() == Ok("1");
        assert_eq!(
            session::session_shared_pool_counts(id),
            Some((1, usize::from(!navigation)))
        );
        assert!(session::release_shared_texture(id, focus.handle_id));
        let again = session::render_shared_texture(id, frame(96), 0.).unwrap();
        assert_eq!(again.stats["scene_compiles"], 0);
        assert_eq!(again.stats["submissions"], 0);
        assert!(session::release_shared_texture(id, again.handle_id));
        session::destroy_session(id).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn issue_7419_destroy_session_clears_idle_and_preserves_in_flight_until_released() {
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

        // Allocate two slots: release `first` so it becomes `idle`, keep `second` `in_flight`.
        let first = session::render_shared_texture(created.session_id, opts.clone(), 0.0).unwrap();
        let second = session::render_shared_texture(created.session_id, opts, 0.0).unwrap();
        assert_ne!(first.handle_id, second.handle_id);
        assert_eq!(
            session::session_shared_pool_counts(created.session_id),
            Some((2, 0))
        );
        assert!(session::release_shared_texture(
            created.session_id,
            first.handle_id
        ));
        assert_eq!(
            session::session_shared_pool_counts(created.session_id),
            Some((1, 1))
        );

        // Destroying the session must immediately drop `idle` (1 -> 0) while
        // preserving the unreleased `in_flight` IOSurfaceRef in the decoupled
        // retired store so any late CFRetain/importSharedTexture never UAFs.
        session::destroy_session(created.session_id).unwrap();
        assert_eq!(
            session::session_shared_pool_counts(created.session_id),
            None
        );
        assert_eq!(
            session::retired_shared_pool_counts(created.session_id),
            Some((1, 0))
        );
        assert!(
            crate::iosurface_metal::probe_cf_retain_release(second.io_surface_bytes),
            "in-flight IOSurfaceRef must remain valid for CFRetain after destroy_session"
        );

        // Once JS/Electron invokes `releaseSharedTexture` (`allReferencesReleased`),
        // the detached lease frees cleanly and the retired store prunes to 0 leaks.
        assert!(session::release_shared_texture(
            created.session_id,
            second.handle_id
        ));
        assert!(!session::release_shared_texture(
            created.session_id,
            second.handle_id
        ));
        assert_eq!(
            session::retired_shared_pool_counts(created.session_id),
            None
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn issue_7419_multiple_in_flight_handles_and_idempotent_destroy_release_cleanly() {
        let created = session::create_session(Some(r#"{"backend":"metal"}"#.into())).unwrap();
        session::load_document(created.session_id, sample_doc(), None).unwrap();
        let opts = json!({
            "pageId": "p",
            "width": 64,
            "height": 64,
            "transparent": true,
            "view": {"x": 0, "y": 0, "zoom": 1}
        })
        .to_string();

        let idle_candidate =
            session::render_shared_texture(created.session_id, opts.clone(), 0.0).unwrap();
        let h1 = session::render_shared_texture(created.session_id, opts.clone(), 0.0).unwrap();
        let h2 = session::render_shared_texture(created.session_id, opts.clone(), 0.0).unwrap();
        let h3 = session::render_shared_texture(created.session_id, opts, 0.0).unwrap();
        assert!(session::release_shared_texture(
            created.session_id,
            idle_candidate.handle_id
        ));
        assert_eq!(
            session::session_shared_pool_counts(created.session_id),
            Some((3, 1))
        );

        session::destroy_session(created.session_id).unwrap();
        // Repeated destroy_session must be idempotent and never prematurely free retired leases.
        session::destroy_session(created.session_id).unwrap();
        assert_eq!(
            session::retired_shared_pool_counts(created.session_id),
            Some((3, 0))
        );

        for tex in [&h1, &h2, &h3] {
            assert!(crate::iosurface_metal::probe_cf_retain_release(
                tex.io_surface_bytes
            ));
        }

        assert!(session::release_shared_texture(
            created.session_id,
            h2.handle_id
        ));
        assert_eq!(
            session::retired_shared_pool_counts(created.session_id),
            Some((2, 0))
        );
        assert!(session::release_shared_texture(
            created.session_id,
            h1.handle_id
        ));
        assert_eq!(
            session::retired_shared_pool_counts(created.session_id),
            Some((1, 0))
        );
        assert!(session::release_shared_texture(
            created.session_id,
            h3.handle_id
        ));
        assert_eq!(
            session::retired_shared_pool_counts(created.session_id),
            None
        );
    }
}
