//! Minimal zero-dependency Node-API v8 C ABI bindings.
//!
//! - On Unix (`macos`, `linux`), binds directly to host-exported `napi_*` symbols
//!   (with `-undefined dynamic_lookup` on macOS cdylibs).
//! - On Windows, resolves the same `napi_*` symbols dynamically from the active
//!   host executable (`GetModuleHandleW(NULL)`) so compilation succeeds without a
//!   bundled `node.lib`.
//! - Binary outputs use `napi_create_buffer_copy` rather than external buffers so
//!   buffers always live inside Electron's V8 Sandbox heap.

#![allow(non_camel_case_types, dead_code)]

use std::ffi::{CStr, CString, c_char, c_void};
use std::ptr;

pub type NapiEnv = *mut c_void;
pub type NapiValue = *mut c_void;
pub type NapiCallbackInfo = *mut c_void;
pub type NapiStatus = i32;
pub type NapiCallback = unsafe extern "C" fn(NapiEnv, NapiCallbackInfo) -> NapiValue;

pub const NAPI_OK: NapiStatus = 0;
pub const NAPI_AUTO_LENGTH: usize = usize::MAX;

#[cfg(unix)]
unsafe extern "C" {
    fn napi_create_function(
        env: NapiEnv,
        utf8name: *const c_char,
        length: usize,
        cb: NapiCallback,
        data: *mut c_void,
        result: *mut NapiValue,
    ) -> NapiStatus;
    fn napi_set_named_property(
        env: NapiEnv,
        object: NapiValue,
        utf8name: *const c_char,
        value: NapiValue,
    ) -> NapiStatus;
    fn napi_get_cb_info(
        env: NapiEnv,
        cbinfo: NapiCallbackInfo,
        argc: *mut usize,
        argv: *mut NapiValue,
        this_arg: *mut NapiValue,
        data: *mut *mut c_void,
    ) -> NapiStatus;
    fn napi_get_value_string_utf8(
        env: NapiEnv,
        value: NapiValue,
        buf: *mut c_char,
        bufsize: usize,
        result: *mut usize,
    ) -> NapiStatus;
    fn napi_is_arraybuffer(env: NapiEnv, value: NapiValue, result: *mut bool) -> NapiStatus;
    fn napi_get_arraybuffer_info(
        env: NapiEnv,
        value: NapiValue,
        data: *mut *mut c_void,
        byte_length: *mut usize,
    ) -> NapiStatus;
    fn napi_get_value_uint32(env: NapiEnv, value: NapiValue, result: *mut u32) -> NapiStatus;
    fn napi_create_string_utf8(
        env: NapiEnv,
        str_ptr: *const c_char,
        length: usize,
        result: *mut NapiValue,
    ) -> NapiStatus;
    fn napi_create_uint32(env: NapiEnv, value: u32, result: *mut NapiValue) -> NapiStatus;
    fn napi_get_boolean(env: NapiEnv, value: bool, result: *mut NapiValue) -> NapiStatus;
    fn napi_create_buffer_copy(
        env: NapiEnv,
        length: usize,
        data: *const c_void,
        result_data: *mut *mut c_void,
        result: *mut NapiValue,
    ) -> NapiStatus;
    fn napi_throw_error(env: NapiEnv, code: *const c_char, msg: *const c_char) -> NapiStatus;
}

#[cfg(target_os = "windows")]
mod win_napi {
    use super::*;
    use std::sync::OnceLock;

    unsafe extern "system" {
        fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const c_char) -> *const c_void;
    }

    pub struct NapiTable {
        pub create_function: unsafe extern "C" fn(
            NapiEnv,
            *const c_char,
            usize,
            NapiCallback,
            *mut c_void,
            *mut NapiValue,
        ) -> NapiStatus,
        pub set_named_property:
            unsafe extern "C" fn(NapiEnv, NapiValue, *const c_char, NapiValue) -> NapiStatus,
        pub get_cb_info: unsafe extern "C" fn(
            NapiEnv,
            NapiCallbackInfo,
            *mut usize,
            *mut NapiValue,
            *mut NapiValue,
            *mut *mut c_void,
        ) -> NapiStatus,
        pub get_value_string_utf8:
            unsafe extern "C" fn(NapiEnv, NapiValue, *mut c_char, usize, *mut usize) -> NapiStatus,
        pub is_arraybuffer: unsafe extern "C" fn(NapiEnv, NapiValue, *mut bool) -> NapiStatus,
        pub get_arraybuffer_info:
            unsafe extern "C" fn(NapiEnv, NapiValue, *mut *mut c_void, *mut usize) -> NapiStatus,
        pub get_value_uint32: unsafe extern "C" fn(NapiEnv, NapiValue, *mut u32) -> NapiStatus,
        pub create_string_utf8:
            unsafe extern "C" fn(NapiEnv, *const c_char, usize, *mut NapiValue) -> NapiStatus,
        pub create_uint32: unsafe extern "C" fn(NapiEnv, u32, *mut NapiValue) -> NapiStatus,
        pub get_boolean: unsafe extern "C" fn(NapiEnv, bool, *mut NapiValue) -> NapiStatus,
        pub create_buffer_copy: unsafe extern "C" fn(
            NapiEnv,
            usize,
            *const c_void,
            *mut *mut c_void,
            *mut NapiValue,
        ) -> NapiStatus,
        pub throw_error: unsafe extern "C" fn(NapiEnv, *const c_char, *const c_char) -> NapiStatus,
    }

    unsafe impl Sync for NapiTable {}
    unsafe impl Send for NapiTable {}

    static TABLE: OnceLock<Option<NapiTable>> = OnceLock::new();

    unsafe fn sym<T>(module: *mut c_void, name: &[u8]) -> Option<T> {
        let ptr = unsafe { GetProcAddress(module, name.as_ptr().cast()) };
        if ptr.is_null() {
            None
        } else {
            Some(unsafe { std::mem::transmute_copy(&ptr) })
        }
    }

    pub fn table() -> Option<&'static NapiTable> {
        TABLE
            .get_or_init(|| unsafe {
                let host = GetModuleHandleW(ptr::null());
                if host.is_null() {
                    return None;
                }
                Some(NapiTable {
                    create_function: sym(host, b"napi_create_function\0")?,
                    set_named_property: sym(host, b"napi_set_named_property\0")?,
                    get_cb_info: sym(host, b"napi_get_cb_info\0")?,
                    get_value_string_utf8: sym(host, b"napi_get_value_string_utf8\0")?,
                    is_arraybuffer: sym(host, b"napi_is_arraybuffer\0")?,
                    get_arraybuffer_info: sym(host, b"napi_get_arraybuffer_info\0")?,
                    get_value_uint32: sym(host, b"napi_get_value_uint32\0")?,
                    create_string_utf8: sym(host, b"napi_create_string_utf8\0")?,
                    create_uint32: sym(host, b"napi_create_uint32\0")?,
                    get_boolean: sym(host, b"napi_get_boolean\0")?,
                    create_buffer_copy: sym(host, b"napi_create_buffer_copy\0")?,
                    throw_error: sym(host, b"napi_throw_error\0")?,
                })
            })
            .as_ref()
    }
}

pub unsafe fn export_fn(
    env: NapiEnv,
    exports: NapiValue,
    name: &'static CStr,
    cb: NapiCallback,
) -> bool {
    let mut func: NapiValue = ptr::null_mut();
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_create_function(
                env,
                name.as_ptr(),
                NAPI_AUTO_LENGTH,
                cb,
                ptr::null_mut(),
                &mut func,
            )
        }
        #[cfg(target_os = "windows")]
        match win_napi::table() {
            Some(t) => unsafe {
                (t.create_function)(
                    env,
                    name.as_ptr(),
                    NAPI_AUTO_LENGTH,
                    cb,
                    ptr::null_mut(),
                    &mut func,
                )
            },
            None => return false,
        }
    };
    if status != NAPI_OK {
        return false;
    }
    let set_status = {
        #[cfg(unix)]
        unsafe {
            napi_set_named_property(env, exports, name.as_ptr(), func)
        }
        #[cfg(target_os = "windows")]
        match win_napi::table() {
            Some(t) => unsafe { (t.set_named_property)(env, exports, name.as_ptr(), func) },
            None => return false,
        }
    };
    set_status == NAPI_OK
}

pub unsafe fn get_args<const N: usize>(
    env: NapiEnv,
    info: NapiCallbackInfo,
) -> Option<[NapiValue; N]> {
    let mut argc = N;
    let mut argv = [ptr::null_mut(); N];
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_get_cb_info(
                env,
                info,
                &mut argc,
                argv.as_mut_ptr(),
                ptr::null_mut(),
                ptr::null_mut(),
            )
        }
        #[cfg(target_os = "windows")]
        match win_napi::table() {
            Some(t) => unsafe {
                (t.get_cb_info)(
                    env,
                    info,
                    &mut argc,
                    argv.as_mut_ptr(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                )
            },
            None => return None,
        }
    };
    if status != NAPI_OK || argc < N {
        return None;
    }
    Some(argv)
}

pub unsafe fn read_u32(env: NapiEnv, value: NapiValue) -> Option<u32> {
    let mut out = 0u32;
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_get_value_uint32(env, value, &mut out)
        }
        #[cfg(target_os = "windows")]
        match win_napi::table() {
            Some(t) => unsafe { (t.get_value_uint32)(env, value, &mut out) },
            None => return None,
        }
    };
    (status == NAPI_OK).then_some(out)
}

/// Borrow a regular (not shared) ArrayBuffer only for this synchronous
/// callback. The caller must not re-enter JS or retain the view; check the
/// host byte budget before constructing a Rust slice.
pub unsafe fn with_arraybuffer<T>(
    env: NapiEnv,
    value: NapiValue,
    limit: usize,
    f: impl FnOnce(&[u8]) -> T,
) -> Option<T> {
    let mut is_arraybuffer = false;
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_is_arraybuffer(env, value, &mut is_arraybuffer)
        }
        #[cfg(target_os = "windows")]
        unsafe {
            (win_napi::table()?.is_arraybuffer)(env, value, &mut is_arraybuffer)
        }
    };
    if status != NAPI_OK || !is_arraybuffer {
        return None;
    }
    let mut data: *mut c_void = ptr::null_mut();
    let mut len = 0usize;
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_get_arraybuffer_info(env, value, &mut data, &mut len)
        }
        #[cfg(target_os = "windows")]
        unsafe {
            (win_napi::table()?.get_arraybuffer_info)(env, value, &mut data, &mut len)
        }
    };
    if status != NAPI_OK || data.is_null() || len == 0 || len > limit || len > isize::MAX as usize {
        return None;
    }
    // Node-API guarantees lifetime through the current callback; no N-API
    // calls or JS re-entry occur while this view is borrowed.
    Some(f(unsafe {
        std::slice::from_raw_parts(data.cast::<u8>(), len)
    }))
}

pub unsafe fn read_string(env: NapiEnv, value: NapiValue) -> Option<String> {
    let mut len = 0usize;
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_get_value_string_utf8(env, value, ptr::null_mut(), 0, &mut len)
        }
        #[cfg(target_os = "windows")]
        match win_napi::table() {
            Some(t) => unsafe {
                (t.get_value_string_utf8)(env, value, ptr::null_mut(), 0, &mut len)
            },
            None => return None,
        }
    };
    if status != NAPI_OK {
        return None;
    }
    let mut buf = vec![0u8; len + 1];
    let mut copied = 0usize;
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_get_value_string_utf8(
                env,
                value,
                buf.as_mut_ptr().cast::<c_char>(),
                buf.len(),
                &mut copied,
            )
        }
        #[cfg(target_os = "windows")]
        match win_napi::table() {
            Some(t) => unsafe {
                (t.get_value_string_utf8)(
                    env,
                    value,
                    buf.as_mut_ptr().cast::<c_char>(),
                    buf.len(),
                    &mut copied,
                )
            },
            None => return None,
        }
    };
    if status != NAPI_OK {
        return None;
    }
    buf.truncate(copied);
    String::from_utf8(buf).ok()
}

pub unsafe fn create_string(env: NapiEnv, text: &str) -> NapiValue {
    let mut out: NapiValue = ptr::null_mut();
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_create_string_utf8(env, text.as_ptr().cast::<c_char>(), text.len(), &mut out)
        }
        #[cfg(target_os = "windows")]
        match win_napi::table() {
            Some(t) => unsafe {
                (t.create_string_utf8)(env, text.as_ptr().cast::<c_char>(), text.len(), &mut out)
            },
            None => return ptr::null_mut(),
        }
    };
    if status == NAPI_OK {
        out
    } else {
        ptr::null_mut()
    }
}

pub unsafe fn create_u32(env: NapiEnv, value: u32) -> NapiValue {
    let mut out: NapiValue = ptr::null_mut();
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_create_uint32(env, value, &mut out)
        }
        #[cfg(target_os = "windows")]
        match win_napi::table() {
            Some(t) => unsafe { (t.create_uint32)(env, value, &mut out) },
            None => return ptr::null_mut(),
        }
    };
    if status == NAPI_OK {
        out
    } else {
        ptr::null_mut()
    }
}

pub unsafe fn create_bool(env: NapiEnv, value: bool) -> NapiValue {
    let mut out: NapiValue = ptr::null_mut();
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_get_boolean(env, value, &mut out)
        }
        #[cfg(target_os = "windows")]
        match win_napi::table() {
            Some(t) => unsafe { (t.get_boolean)(env, value, &mut out) },
            None => return ptr::null_mut(),
        }
    };
    if status == NAPI_OK {
        out
    } else {
        ptr::null_mut()
    }
}

pub unsafe fn create_buffer_copy(env: NapiEnv, bytes: &[u8]) -> NapiValue {
    let mut out: NapiValue = ptr::null_mut();
    let mut copied_ptr: *mut c_void = ptr::null_mut();
    let status = {
        #[cfg(unix)]
        unsafe {
            napi_create_buffer_copy(
                env,
                bytes.len(),
                bytes.as_ptr().cast::<c_void>(),
                &mut copied_ptr,
                &mut out,
            )
        }
        #[cfg(target_os = "windows")]
        match win_napi::table() {
            Some(t) => unsafe {
                (t.create_buffer_copy)(
                    env,
                    bytes.len(),
                    bytes.as_ptr().cast::<c_void>(),
                    &mut copied_ptr,
                    &mut out,
                )
            },
            None => return ptr::null_mut(),
        }
    };
    if status == NAPI_OK {
        out
    } else {
        ptr::null_mut()
    }
}

pub unsafe fn throw_error(env: NapiEnv, code: &str, message: &str) -> NapiValue {
    let c_code = CString::new(code).unwrap_or_else(|_| CString::new("NAPI_ERROR").unwrap());
    let c_msg =
        CString::new(message).unwrap_or_else(|_| CString::new("Native kernel error").unwrap());
    #[cfg(unix)]
    unsafe {
        let _ = napi_throw_error(env, c_code.as_ptr(), c_msg.as_ptr());
    }
    #[cfg(target_os = "windows")]
    if let Some(t) = win_napi::table() {
        unsafe {
            let _ = (t.throw_error)(env, c_code.as_ptr(), c_msg.as_ptr());
        }
    }
    ptr::null_mut()
}
