//! In-process Node-API v8 native kernel addon (`futureox-design-native-napi`).
//!
//! Eliminates stdio NDJSON framing and subprocess hops for trusted Electron host
//! callers while preserving exact rendering output and fail-closed admission.

mod napi_abi;
pub mod sessions;

use napi_abi::{NapiCallbackInfo, NapiEnv, NapiValue};
use sessions::BridgeError;
use std::ffi::CStr;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;

unsafe fn run_guarded(
    env: NapiEnv,
    f: impl FnOnce() -> Result<NapiValue, BridgeError>,
) -> NapiValue {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(Ok(val)) => val,
        Ok(Err(err)) => unsafe { napi_abi::throw_error(env, err.code(), &err.to_string()) },
        Err(_) => unsafe {
            napi_abi::throw_error(
                env,
                "NATIVE_PANIC",
                "Unexpected panic inside native kernel addon",
            )
        },
    }
}

unsafe extern "C" fn js_addon_info(env: NapiEnv, _info: NapiCallbackInfo) -> NapiValue {
    unsafe {
        run_guarded(env, || {
            let info = sessions::addon_info_json();
            Ok(napi_abi::create_string(env, &info))
        })
    }
}

unsafe extern "C" fn js_create_session(env: NapiEnv, _info: NapiCallbackInfo) -> NapiValue {
    unsafe {
        run_guarded(env, || {
            let handle = sessions::create_session()?;
            Ok(napi_abi::create_u32(env, handle))
        })
    }
}

unsafe extern "C" fn js_destroy_session(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    unsafe {
        run_guarded(env, || {
            let [h] = napi_abi::get_args::<1>(env, info)
                .ok_or(BridgeError::InvalidArgument("Expected (handle: number)"))?;
            let handle = napi_abi::read_u32(env, h)
                .ok_or(BridgeError::InvalidArgument("Invalid session handle"))?;
            let removed = sessions::destroy_session(handle)?;
            Ok(napi_abi::create_bool(env, removed))
        })
    }
}

unsafe extern "C" fn js_load_default_font(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    unsafe {
        run_guarded(env, || {
            let [h, data] = napi_abi::get_args::<2>(env, info).ok_or(
                BridgeError::InvalidArgument("Expected (handle: number, font: ArrayBuffer)"),
            )?;
            let handle = napi_abi::read_u32(env, h)
                .ok_or(BridgeError::InvalidArgument("Invalid session handle"))?;
            napi_abi::with_arraybuffer(
                env,
                data,
                futureox_design_kernel::capacity::host_font_bytes_limit(),
                |bytes| sessions::load_default_font(handle, bytes),
            )
            .ok_or(BridgeError::InvalidArgument(
                "Expected a non-empty, bounded, non-shared font ArrayBuffer",
            ))??;
            Ok(napi_abi::create_bool(env, true))
        })
    }
}

unsafe extern "C" fn js_load_document(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    unsafe {
        run_guarded(env, || {
            let [h, j] = napi_abi::get_args::<2>(env, info).ok_or(BridgeError::InvalidArgument(
                "Expected (handle: number, json: string)",
            ))?;
            let handle = napi_abi::read_u32(env, h)
                .ok_or(BridgeError::InvalidArgument("Invalid session handle"))?;
            let json = napi_abi::read_string(env, j)
                .ok_or(BridgeError::InvalidArgument("Expected UTF-8 document JSON"))?;
            let summary = sessions::load_document(handle, &json)?;
            Ok(napi_abi::create_string(env, &summary))
        })
    }
}

unsafe extern "C" fn js_apply_document_patch(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    unsafe {
        run_guarded(env, || {
            let [h, j] = napi_abi::get_args::<2>(env, info).ok_or(BridgeError::InvalidArgument(
                "Expected (handle: number, patchJson: string)",
            ))?;
            let handle = napi_abi::read_u32(env, h)
                .ok_or(BridgeError::InvalidArgument("Invalid session handle"))?;
            let patch_json = napi_abi::read_string(env, j)
                .ok_or(BridgeError::InvalidArgument("Expected UTF-8 patch JSON"))?;
            let damage = sessions::apply_document_patch(handle, &patch_json)?;
            Ok(napi_abi::create_string(env, &damage))
        })
    }
}

unsafe extern "C" fn js_apply_interaction_transforms(
    env: NapiEnv,
    info: NapiCallbackInfo,
) -> NapiValue {
    unsafe {
        run_guarded(env, || {
            let [h, j] = napi_abi::get_args::<2>(env, info).ok_or(BridgeError::InvalidArgument(
                "Expected (handle: number, transformsJson: string)",
            ))?;
            let handle = napi_abi::read_u32(env, h)
                .ok_or(BridgeError::InvalidArgument("Invalid session handle"))?;
            let transforms_json = napi_abi::read_string(env, j).ok_or(
                BridgeError::InvalidArgument("Expected UTF-8 transforms JSON"),
            )?;
            let retained = sessions::apply_interaction_transforms(handle, &transforms_json)?;
            Ok(napi_abi::create_bool(env, retained))
        })
    }
}

unsafe extern "C" fn js_compile_gpu_packet(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    unsafe {
        run_guarded(env, || {
            let [h, o] = napi_abi::get_args::<2>(env, info).ok_or(BridgeError::InvalidArgument(
                "Expected (handle: number, optionsJson: string)",
            ))?;
            let handle = napi_abi::read_u32(env, h)
                .ok_or(BridgeError::InvalidArgument("Invalid session handle"))?;
            let options_json = napi_abi::read_string(env, o).ok_or(
                BridgeError::InvalidArgument("Expected UTF-8 RenderOptions JSON"),
            )?;
            let packet = sessions::compile_gpu_packet(handle, &options_json)?;
            Ok(napi_abi::create_buffer_copy(env, &packet))
        })
    }
}

unsafe extern "C" fn js_render_rgba(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    unsafe {
        run_guarded(env, || {
            let [h, o] = napi_abi::get_args::<2>(env, info).ok_or(BridgeError::InvalidArgument(
                "Expected (handle: number, optionsJson: string)",
            ))?;
            let handle = napi_abi::read_u32(env, h)
                .ok_or(BridgeError::InvalidArgument("Invalid session handle"))?;
            let options_json = napi_abi::read_string(env, o).ok_or(
                BridgeError::InvalidArgument("Expected UTF-8 RenderOptions JSON"),
            )?;
            let rgba = sessions::render_rgba(handle, &options_json)?;
            Ok(napi_abi::create_buffer_copy(env, &rgba))
        })
    }
}

/// Standard Node-API v8 module registration entry point loaded by Node/Electron
/// via `process.dlopen` or `require()`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(env: NapiEnv, exports: NapiValue) -> NapiValue {
    let entries: &[(&CStr, napi_abi::NapiCallback)] = &[
        (c"addonInfo", js_addon_info),
        (c"createSession", js_create_session),
        (c"destroySession", js_destroy_session),
        (c"loadDocument", js_load_document),
        (c"loadDefaultFont", js_load_default_font),
        (c"applyDocumentPatch", js_apply_document_patch),
        (
            c"applyInteractionTransforms",
            js_apply_interaction_transforms,
        ),
        (c"compileGpuPacket", js_compile_gpu_packet),
        (c"renderRgba", js_render_rgba),
    ];
    for &(name, cb) in entries {
        if !unsafe { napi_abi::export_fn(env, exports, name, cb) } {
            return ptr::null_mut();
        }
    }
    exports
}
