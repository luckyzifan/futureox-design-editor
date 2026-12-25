//! Safe Rust helpers over the minimal Node-API v8 C-ABI in [`crate::napi_sys`].
//!
//! Includes zero-copy external `Buffer` transfer with automatic V8-Sandbox
//! fallback (`NAPI_NO_EXTERNAL_BUFFERS_ALLOWED` in Electron 21+), structured
//! errors (`err.code`), and libuv async worker thread execution with panic
//! isolation across the C ABI boundary.

use crate::napi_sys::*;
use std::ffi::{CString, c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;

#[derive(Clone, Debug)]
pub struct NapiError {
    pub code: Option<String>,
    pub message: String,
}

impl NapiError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            code: None,
            message: message.into(),
        }
    }

    pub fn with_code(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: Some(code.into()),
            message: message.into(),
        }
    }
}

impl From<String> for NapiError {
    fn from(message: String) -> Self {
        Self::new(message)
    }
}

impl From<&str> for NapiError {
    fn from(message: &str) -> Self {
        Self::new(message)
    }
}

pub fn check(status: napi_status, context: &str) -> Result<(), NapiError> {
    if status == NAPI_OK {
        Ok(())
    } else {
        Err(NapiError::new(format!(
            "Node-API call {context} failed with status {status}"
        )))
    }
}

pub unsafe fn get_undefined(env: napi_env) -> Result<napi_value, NapiError> {
    let mut out = ptr::null_mut();
    check(unsafe { napi_get_undefined(env, &mut out) }, "napi_get_undefined")?;
    Ok(out)
}

pub unsafe fn get_null(env: napi_env) -> Result<napi_value, NapiError> {
    let mut out = ptr::null_mut();
    check(unsafe { napi_get_null(env, &mut out) }, "napi_get_null")?;
    Ok(out)
}

pub unsafe fn create_bool(env: napi_env, value: bool) -> Result<napi_value, NapiError> {
    let mut out = ptr::null_mut();
    check(
        unsafe { napi_get_boolean(env, value, &mut out) },
        "napi_get_boolean",
    )?;
    Ok(out)
}

pub unsafe fn create_u32(env: napi_env, value: u32) -> Result<napi_value, NapiError> {
    let mut out = ptr::null_mut();
    check(
        unsafe { napi_create_uint32(env, value, &mut out) },
        "napi_create_uint32",
    )?;
    Ok(out)
}

pub unsafe fn create_f64(env: napi_env, value: f64) -> Result<napi_value, NapiError> {
    let mut out = ptr::null_mut();
    check(
        unsafe { napi_create_double(env, value, &mut out) },
        "napi_create_double",
    )?;
    Ok(out)
}

pub unsafe fn create_string(env: napi_env, value: &str) -> Result<napi_value, NapiError> {
    let mut out = ptr::null_mut();
    check(
        unsafe {
            napi_create_string_utf8(env, value.as_ptr().cast::<c_char>(), value.len(), &mut out)
        },
        "napi_create_string_utf8",
    )?;
    Ok(out)
}

pub unsafe fn create_object(env: napi_env) -> Result<napi_value, NapiError> {
    let mut out = ptr::null_mut();
    check(unsafe { napi_create_object(env, &mut out) }, "napi_create_object")?;
    Ok(out)
}

pub unsafe fn set_named_property(
    env: napi_env,
    object: napi_value,
    name: &str,
    value: napi_value,
) -> Result<(), NapiError> {
    let cname = CString::new(name).map_err(|_| NapiError::new("Invalid property name"))?;
    check(
        unsafe { napi_set_named_property(env, object, cname.as_ptr(), value) },
        "napi_set_named_property",
    )
}

pub unsafe fn export_function(
    env: napi_env,
    exports: napi_value,
    name: &str,
    cb: unsafe extern "C" fn(napi_env, napi_callback_info) -> napi_value,
) -> Result<(), NapiError> {
    let mut func = ptr::null_mut();
    check(
        unsafe {
            napi_create_function(
                env,
                name.as_ptr().cast::<c_char>(),
                name.len(),
                Some(cb),
                ptr::null_mut(),
                &mut func,
            )
        },
        "napi_create_function",
    )?;
    unsafe { set_named_property(env, exports, name, func) }
}

pub unsafe fn get_cb_args<const N: usize>(
    env: napi_env,
    info: napi_callback_info,
) -> Result<(usize, [napi_value; N]), NapiError> {
    let mut argc = N;
    let mut argv = [ptr::null_mut(); N];
    check(
        unsafe {
            napi_get_cb_info(
                env,
                info,
                &mut argc,
                argv.as_mut_ptr(),
                ptr::null_mut(),
                ptr::null_mut(),
            )
        },
        "napi_get_cb_info",
    )?;
    Ok((argc.min(N), argv))
}

pub unsafe fn value_type(env: napi_env, value: napi_value) -> Result<napi_valuetype, NapiError> {
    let mut ty = NAPI_UNDEFINED;
    check(unsafe { napi_typeof(env, value, &mut ty) }, "napi_typeof")?;
    Ok(ty)
}

pub unsafe fn is_null_or_undefined(env: napi_env, value: napi_value) -> Result<bool, NapiError> {
    if value.is_null() {
        return Ok(true);
    }
    let ty = unsafe { value_type(env, value) }?;
    Ok(ty == NAPI_UNDEFINED || ty == NAPI_NULL)
}

pub unsafe fn get_string(env: napi_env, value: napi_value) -> Result<String, NapiError> {
    let mut len = 0usize;
    check(
        unsafe { napi_get_value_string_utf8(env, value, ptr::null_mut(), 0, &mut len) },
        "napi_get_value_string_utf8(len)",
    )?;
    let mut buf = vec![0u8; len + 1];
    let mut written = 0usize;
    check(
        unsafe {
            napi_get_value_string_utf8(
                env,
                value,
                buf.as_mut_ptr().cast::<c_char>(),
                buf.len(),
                &mut written,
            )
        },
        "napi_get_value_string_utf8(copy)",
    )?;
    buf.truncate(written);
    String::from_utf8(buf).map_err(|_| NapiError::new("Expected valid UTF-8 string"))
}

pub unsafe fn get_optional_string(
    env: napi_env,
    argv: &[napi_value],
    index: usize,
) -> Result<Option<String>, NapiError> {
    let Some(&value) = argv.get(index) else {
        return Ok(None);
    };
    if unsafe { is_null_or_undefined(env, value) }? {
        return Ok(None);
    }
    Ok(Some(unsafe { get_string(env, value) }?))
}

pub unsafe fn get_u64_id(env: napi_env, value: napi_value, label: &str) -> Result<u64, NapiError> {
    let mut raw = 0f64;
    check(
        unsafe { napi_get_value_double(env, value, &mut raw) },
        "napi_get_value_double",
    )?;
    if !raw.is_finite() || raw < 0.0 || raw.fract() != 0.0 || raw > (1u64 << 53) as f64 {
        return Err(NapiError::with_code(
            "INVALID_ARGUMENT",
            format!("Invalid {label}"),
        ));
    }
    Ok(raw as u64)
}

pub unsafe fn get_f64_or_default(
    env: napi_env,
    argv: &[napi_value],
    index: usize,
    default: f64,
) -> Result<f64, NapiError> {
    let Some(&value) = argv.get(index) else {
        return Ok(default);
    };
    if unsafe { is_null_or_undefined(env, value) }? {
        return Ok(default);
    }
    let mut raw = 0f64;
    check(
        unsafe { napi_get_value_double(env, value, &mut raw) },
        "napi_get_value_double",
    )?;
    if !raw.is_finite() {
        return Err(NapiError::with_code(
            "INVALID_ARGUMENT",
            "Expected a finite number",
        ));
    }
    Ok(raw)
}

pub unsafe fn get_bytes(env: napi_env, value: napi_value) -> Result<Vec<u8>, NapiError> {
    let mut is_buf = false;
    check(
        unsafe { napi_is_buffer(env, value, &mut is_buf) },
        "napi_is_buffer",
    )?;
    if is_buf {
        let mut ptr_data = ptr::null_mut();
        let mut len = 0usize;
        check(
            unsafe { napi_get_buffer_info(env, value, &mut ptr_data, &mut len) },
            "napi_get_buffer_info",
        )?;
        if len == 0 {
            return Ok(Vec::new());
        }
        let slice = unsafe { std::slice::from_raw_parts(ptr_data.cast::<u8>(), len) };
        return Ok(slice.to_vec());
    }
    let mut is_ta = false;
    check(
        unsafe { napi_is_typedarray(env, value, &mut is_ta) },
        "napi_is_typedarray",
    )?;
    if is_ta {
        let mut ty = 0;
        let mut len = 0usize;
        let mut ptr_data = ptr::null_mut();
        let mut ab = ptr::null_mut();
        let mut offset = 0usize;
        check(
            unsafe {
                napi_get_typedarray_info(
                    env,
                    value,
                    &mut ty,
                    &mut len,
                    &mut ptr_data,
                    &mut ab,
                    &mut offset,
                )
            },
            "napi_get_typedarray_info",
        )?;
        // napi_uint8_array = 1, napi_uint8_clamped_array = 2
        if ty != 1 && ty != 2 {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "Expected Buffer or Uint8Array",
            ));
        }
        if len == 0 {
            return Ok(Vec::new());
        }
        let slice = unsafe { std::slice::from_raw_parts(ptr_data.cast::<u8>(), len) };
        return Ok(slice.to_vec());
    }
    Err(NapiError::with_code(
        "INVALID_ARGUMENT",
        "Expected Buffer or Uint8Array",
    ))
}

pub unsafe fn get_optional_bytes(
    env: napi_env,
    argv: &[napi_value],
    index: usize,
) -> Result<Option<Vec<u8>>, NapiError> {
    let Some(&value) = argv.get(index) else {
        return Ok(None);
    };
    if unsafe { is_null_or_undefined(env, value) }? {
        return Ok(None);
    }
    Ok(Some(unsafe { get_bytes(env, value) }?))
}

pub unsafe fn get_string_array(
    env: napi_env,
    value: napi_value,
    max_len: usize,
) -> Result<Vec<String>, NapiError> {
    let mut is_arr = false;
    check(
        unsafe { napi_is_array(env, value, &mut is_arr) },
        "napi_is_array",
    )?;
    if !is_arr {
        return Err(NapiError::with_code(
            "INVALID_ARGUMENT",
            "Expected an array of strings",
        ));
    }
    let mut len = 0u32;
    check(
        unsafe { napi_get_array_length(env, value, &mut len) },
        "napi_get_array_length",
    )?;
    if (len as usize) > max_len {
        return Err(NapiError::with_code(
            "INVALID_ARGUMENT",
            "String array exceeds budget",
        ));
    }
    let mut out = Vec::with_capacity(len as usize);
    for i in 0..len {
        let mut elem = ptr::null_mut();
        check(
            unsafe { napi_get_element(env, value, i, &mut elem) },
            "napi_get_element",
        )?;
        out.push(unsafe { get_string(env, elem) }?);
    }
    Ok(out)
}

pub unsafe fn get_f64_typedarray(
    env: napi_env,
    value: napi_value,
    max_elements: usize,
) -> Result<Vec<f64>, NapiError> {
    let mut is_ta = false;
    check(
        unsafe { napi_is_typedarray(env, value, &mut is_ta) },
        "napi_is_typedarray",
    )?;
    if !is_ta {
        return Err(NapiError::with_code(
            "INVALID_ARGUMENT",
            "Expected Float64Array",
        ));
    }
    let mut ty = 0;
    let mut len = 0usize;
    let mut ptr_data = ptr::null_mut();
    let mut ab = ptr::null_mut();
    let mut offset = 0usize;
    check(
        unsafe {
            napi_get_typedarray_info(
                env,
                value,
                &mut ty,
                &mut len,
                &mut ptr_data,
                &mut ab,
                &mut offset,
            )
        },
        "napi_get_typedarray_info",
    )?;
    // napi_float64_array == 8 in Node-API v8.
    if ty != 8 {
        return Err(NapiError::with_code(
            "INVALID_ARGUMENT",
            "Expected Float64Array",
        ));
    }
    if len > max_elements {
        return Err(NapiError::with_code(
            "INVALID_ARGUMENT",
            "Float64Array exceeds budget",
        ));
    }
    if len == 0 {
        return Ok(Vec::new());
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr_data.cast::<f64>(), len) };
    if slice.iter().any(|v| !v.is_finite()) {
        return Err(NapiError::with_code(
            "INVALID_ARGUMENT",
            "Float64Array contains non-finite values",
        ));
    }
    Ok(slice.to_vec())
}

pub unsafe fn create_buffer_copy(env: napi_env, bytes: &[u8]) -> Result<napi_value, NapiError> {
    let mut out = ptr::null_mut();
    let mut out_data = ptr::null_mut();
    let ptr_src = if bytes.is_empty() {
        ptr::null()
    } else {
        bytes.as_ptr().cast::<c_void>()
    };
    check(
        unsafe {
            napi_create_buffer_copy(env, bytes.len(), ptr_src, &mut out_data, &mut out)
        },
        "napi_create_buffer_copy",
    )?;
    Ok(out)
}

struct OwnedBytes {
    buf: Box<[u8]>,
}

unsafe extern "C" fn finalize_owned_bytes(
    _env: napi_env,
    _finalize_data: *mut c_void,
    finalize_hint: *mut c_void,
) {
    if !finalize_hint.is_null() {
        drop(unsafe { Box::from_raw(finalize_hint.cast::<OwnedBytes>()) });
    }
}

/// Transfer Rust `Vec<u8>` ownership to a Node `Buffer` without copying when
/// supported by the runtime (Node 24). When V8 Sandbox forbids external buffers
/// (`NAPI_NO_EXTERNAL_BUFFERS_ALLOWED`, e.g. Electron 44), cleanly reclaims the
/// Rust allocation and copies once into V8's sandboxed Buffer memory.
pub unsafe fn create_owned_buffer(env: napi_env, data: Vec<u8>) -> Result<napi_value, NapiError> {
    if data.is_empty() {
        return unsafe { create_buffer_copy(env, &[]) };
    }
    let len = data.len();
    let mut owned = Box::new(OwnedBytes {
        buf: data.into_boxed_slice(),
    });
    let data_ptr = owned.buf.as_mut_ptr().cast::<c_void>();
    let hint_ptr = Box::into_raw(owned).cast::<c_void>();
    let mut out = ptr::null_mut();
    let status = unsafe {
        napi_create_external_buffer(
            env,
            len,
            data_ptr,
            Some(finalize_owned_bytes),
            hint_ptr,
            &mut out,
        )
    };
    if status == NAPI_OK {
        return Ok(out);
    }
    // External buffer creation failed (for example Electron's V8 Sandbox returns
    // NAPI_NO_EXTERNAL_BUFFERS_ALLOWED = 22). Reclaim `owned` and copy once.
    let reclaimed = unsafe { Box::from_raw(hint_ptr.cast::<OwnedBytes>()) };
    if status == NAPI_NO_EXTERNAL_BUFFERS_ALLOWED || status == NAPI_GENERIC_FAILURE {
        return unsafe { create_buffer_copy(env, &reclaimed.buf) };
    }
    check(status, "napi_create_external_buffer")?;
    Ok(out)
}

pub unsafe fn create_js_error(env: napi_env, err: &NapiError) -> napi_value {
    let code_val = match &err.code {
        Some(code) => unsafe { create_string(env, code) }.unwrap_or(ptr::null_mut()),
        None => ptr::null_mut(),
    };
    let msg_val = unsafe { create_string(env, &err.message) }.unwrap_or(ptr::null_mut());
    let mut js_err = ptr::null_mut();
    let status = unsafe { napi_create_error(env, code_val, msg_val, &mut js_err) };
    if status == NAPI_OK {
        js_err
    } else {
        msg_val
    }
}

pub unsafe fn throw_error(env: napi_env, err: &NapiError) -> napi_value {
    let code = err.code.as_deref().and_then(|c| CString::new(c).ok());
    let msg = CString::new(err.message.replace('\0', " "))
        .unwrap_or_else(|_| CString::new("Native addon error").expect("valid cstr"));
    unsafe {
        napi_throw_error(
            env,
            code.as_ref().map_or(ptr::null(), |c| c.as_ptr()),
            msg.as_ptr(),
        );
    }
    ptr::null_mut()
}

pub unsafe fn json_to_napi(
    env: napi_env,
    value: &serde_json::Value,
) -> Result<napi_value, NapiError> {
    match value {
        serde_json::Value::Null => unsafe { get_null(env) },
        serde_json::Value::Bool(b) => unsafe { create_bool(env, *b) },
        serde_json::Value::Number(n) => {
            if let Some(u) = n.as_u64() {
                if u <= u32::MAX as u64 {
                    return unsafe { create_u32(env, u as u32) };
                }
            }
            unsafe { create_f64(env, n.as_f64().unwrap_or(0.0)) }
        }
        serde_json::Value::String(s) => unsafe { create_string(env, s) },
        serde_json::Value::Array(items) => {
            let mut arr = ptr::null_mut();
            check(
                unsafe { napi_create_array_with_length(env, items.len(), &mut arr) },
                "napi_create_array_with_length",
            )?;
            for (idx, item) in items.iter().enumerate() {
                let js_item = unsafe { json_to_napi(env, item) }?;
                check(
                    unsafe { napi_set_element(env, arr, idx as u32, js_item) },
                    "napi_set_element",
                )?;
            }
            Ok(arr)
        }
        serde_json::Value::Object(map) => {
            let obj = unsafe { create_object(env) }?;
            for (k, v) in map {
                let js_val = unsafe { json_to_napi(env, v) }?;
                unsafe { set_named_property(env, obj, k, js_val) }?;
            }
            Ok(obj)
        }
    }
}

struct AsyncJob<T, F, C>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, NapiError> + Send + 'static,
    C: FnOnce(napi_env, T) -> Result<napi_value, NapiError> + 'static,
{
    work: napi_async_work,
    deferred: napi_deferred,
    execute_fn: Option<F>,
    convert_fn: Option<C>,
    result: Option<Result<T, NapiError>>,
}

unsafe extern "C" fn async_execute<T, F, C>(_env: napi_env, data: *mut c_void)
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, NapiError> + Send + 'static,
    C: FnOnce(napi_env, T) -> Result<napi_value, NapiError> + 'static,
{
    let job = unsafe { &mut *data.cast::<AsyncJob<T, F, C>>() };
    if let Some(work_fn) = job.execute_fn.take() {
        let outcome = match catch_unwind(AssertUnwindSafe(work_fn)) {
            Ok(res) => res,
            Err(_) => Err(NapiError::with_code(
                "NATIVE_PANIC",
                "Native addon worker panicked",
            )),
        };
        job.result = Some(outcome);
    }
}

unsafe extern "C" fn async_complete<T, F, C>(
    env: napi_env,
    status: napi_status,
    data: *mut c_void,
) where
    T: Send + 'static,
    F: FnOnce() -> Result<T, NapiError> + Send + 'static,
    C: FnOnce(napi_env, T) -> Result<napi_value, NapiError> + 'static,
{
    let mut job = unsafe { Box::from_raw(data.cast::<AsyncJob<T, F, C>>()) };
    let deferred = job.deferred;
    let work = job.work;
    if status == NAPI_CANCELLED {
        let err = unsafe { create_js_error(env, &NapiError::with_code("CANCELLED", "Async work cancelled")) };
        unsafe { napi_reject_deferred(env, deferred, err) };
    } else if status != NAPI_OK {
        let err = unsafe {
            create_js_error(
                env,
                &NapiError::new(format!("Async work failed with status {status}")),
            )
        };
        unsafe { napi_reject_deferred(env, deferred, err) };
    } else {
        match job.result.take() {
            Some(Ok(value)) => {
                let convert = job.convert_fn.take();
                match convert.map(|f| f(env, value)) {
                    Some(Ok(js_val)) => unsafe {
                        napi_resolve_deferred(env, deferred, js_val);
                    },
                    Some(Err(err)) => {
                        let js_err = unsafe { create_js_error(env, &err) };
                        unsafe { napi_reject_deferred(env, deferred, js_err) };
                    }
                    None => {
                        let undef = unsafe { get_undefined(env) }.unwrap_or(ptr::null_mut());
                        unsafe { napi_resolve_deferred(env, deferred, undef) };
                    }
                }
            }
            Some(Err(err)) => {
                let js_err = unsafe { create_js_error(env, &err) };
                unsafe { napi_reject_deferred(env, deferred, js_err) };
            }
            None => {
                let js_err = unsafe {
                    create_js_error(env, &NapiError::new("Async work produced no result"))
                };
                unsafe { napi_reject_deferred(env, deferred, js_err) };
            }
        }
    }
    if !work.is_null() {
        unsafe { napi_delete_async_work(env, work) };
    }
}

/// Queue `work_fn` on libuv's worker thread pool and return a JS Promise that
/// converts the result on the JS main thread via `convert_fn`.
pub unsafe fn queue_async_promise<T, F, C>(
    env: napi_env,
    resource_name: &str,
    work_fn: F,
    convert_fn: C,
) -> Result<napi_value, NapiError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, NapiError> + Send + 'static,
    C: FnOnce(napi_env, T) -> Result<napi_value, NapiError> + 'static,
{
    let mut deferred = ptr::null_mut();
    let mut promise = ptr::null_mut();
    check(
        unsafe { napi_create_promise(env, &mut deferred, &mut promise) },
        "napi_create_promise",
    )?;
    let name_val = unsafe { create_string(env, resource_name) }?;
    let job = Box::new(AsyncJob {
        work: ptr::null_mut(),
        deferred,
        execute_fn: Some(work_fn),
        convert_fn: Some(convert_fn),
        result: None,
    });
    let job_ptr = Box::into_raw(job);
    let mut work = ptr::null_mut();
    let create_status = unsafe {
        napi_create_async_work(
            env,
            ptr::null_mut(),
            name_val,
            Some(async_execute::<T, F, C>),
            Some(async_complete::<T, F, C>),
            job_ptr.cast::<c_void>(),
            &mut work,
        )
    };
    if create_status != NAPI_OK {
        drop(unsafe { Box::from_raw(job_ptr) });
        return Err(NapiError::new(format!(
            "napi_create_async_work failed with status {create_status}"
        )));
    }
    unsafe {
        (*job_ptr).work = work;
    }
    let queue_status = unsafe { napi_queue_async_work(env, work) };
    if queue_status != NAPI_OK {
        unsafe { napi_delete_async_work(env, work) };
        drop(unsafe { Box::from_raw(job_ptr) });
        return Err(NapiError::new(format!(
            "napi_queue_async_work failed with status {queue_status}"
        )));
    }
    Ok(promise)
}
