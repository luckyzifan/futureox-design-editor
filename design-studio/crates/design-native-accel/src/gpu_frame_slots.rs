//! Audited safe wrappers around Windows NT/DXGI named shared-memory sections
//! (`dxgi-shm://<Local\name>`) and Linux `dma-buf` / sealed `memfd` descriptors
//! (`dmabuf://<fd>`), pairing symmetrically with `AppleIoSurfaceSlot` on macOS/iOS.
//!
//! Descriptor validation (`validate_dxgi_shm_name` and `parse_dmabuf_fd`) is
//! compiled and unit-tested on every target so malformed URIs fail closed
//! deterministically across all platforms (`AGENTS.md` Rule 2 & Rule 3).

/// Validate a Windows `Local\<identifier>` shared-memory section name.
/// Rejects Global/session-escaping prefixes, path traversal, NULs, and wildcards.
pub fn validate_dxgi_shm_name(raw: &str) -> Result<&str, String> {
    let Some(suffix) = raw.strip_prefix("Local\\") else {
        return Err("DXGI shared frame slot must reside in the Local\\ namespace".into());
    };
    if suffix.is_empty() || suffix.len() > 128 {
        return Err("DXGI shared frame slot name length must be 1..=128".into());
    }
    if !suffix
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err("DXGI shared frame slot name contains disallowed characters".into());
    }
    Ok(raw)
}

/// Validate and parse a Linux inherited `dma-buf` / `memfd` descriptor (`fd >= 3`).
/// Rejects stdio descriptors (`0`, `1`, `2`), leading zeros, signs, and non-digits.
pub fn parse_dmabuf_fd(raw: &str) -> Result<i32, String> {
    if raw.is_empty()
        || raw.len() > 9
        || raw.starts_with('0')
        || !raw.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("Invalid dma-buf frame slot file descriptor".into());
    }
    let fd: i32 = raw
        .parse()
        .map_err(|_| "dma-buf frame slot FD out of i32 range".to_string())?;
    if fd < 3 {
        return Err("dma-buf frame slot refuses stdio file descriptors (0..=2)".into());
    }
    Ok(fd)
}

#[cfg(windows)]
mod win_imp {
    use super::validate_dxgi_shm_name;
    use std::ffi::c_void;
    use std::ptr::NonNull;

    unsafe extern "C" {
        fn futureox_win_dxgi_shm_create(
            wide_name: *const u16,
            byte_capacity: usize,
            out_actual_capacity: *mut usize,
        ) -> *mut c_void;
        fn futureox_win_dxgi_shm_open(
            wide_name: *const u16,
            out_actual_capacity: *mut usize,
        ) -> *mut c_void;
        fn futureox_win_dxgi_shm_write(
            slot_handle: *mut c_void,
            src_rgba: *const u8,
            byte_len: usize,
        ) -> i32;
        fn futureox_win_dxgi_shm_read(
            slot_handle: *const c_void,
            dst_rgba: *mut u8,
            byte_len: usize,
        ) -> i32;
        fn futureox_win_dxgi_shm_destroy(slot_handle: *mut c_void);
    }

    pub struct WinDxgiSharedSlot {
        handle: NonNull<c_void>,
        name: String,
        capacity: usize,
    }

    // SAFETY: Owns an independent `MapViewOfFile` address range and section handle;
    // mutable writes require `&mut self` and synchronize via `MemoryBarrier()`.
    unsafe impl Send for WinDxgiSharedSlot {}
    unsafe impl Sync for WinDxgiSharedSlot {}

    impl WinDxgiSharedSlot {
        fn encode_wide(name: &str) -> Result<Vec<u16>, String> {
            validate_dxgi_shm_name(name)?;
            let mut wide: Vec<u16> = name.encode_utf16().collect();
            wide.push(0);
            Ok(wide)
        }

        pub fn create(name: &str, byte_capacity: usize) -> Result<Self, String> {
            if byte_capacity == 0 {
                return Err("DXGI shared frame slot capacity must be non-zero".into());
            }
            let wide = Self::encode_wide(name)?;
            let mut actual = 0_usize;
            // SAFETY: `wide` is NUL-terminated UTF-16 and `actual` is a valid stack local.
            let raw =
                unsafe { futureox_win_dxgi_shm_create(wide.as_ptr(), byte_capacity, &mut actual) };
            let handle = NonNull::new(raw)
                .ok_or_else(|| "Failed to create Windows DXGI shared frame section".to_string())?;
            Ok(Self {
                handle,
                name: name.to_owned(),
                capacity: actual,
            })
        }

        pub fn open(name: &str) -> Result<Self, String> {
            let wide = Self::encode_wide(name)?;
            let mut actual = 0_usize;
            // SAFETY: `wide` is NUL-terminated UTF-16 and `actual` is a valid stack local.
            let raw = unsafe { futureox_win_dxgi_shm_open(wide.as_ptr(), &mut actual) };
            let handle = NonNull::new(raw).ok_or_else(|| {
                "Windows DXGI shared frame section could not be opened".to_string()
            })?;
            Ok(Self {
                handle,
                name: name.to_owned(),
                capacity: actual,
            })
        }

        #[inline]
        pub fn name(&self) -> &str {
            &self.name
        }

        #[inline]
        pub fn capacity(&self) -> usize {
            self.capacity
        }

        pub fn write_rgba8(&mut self, rgba: &[u8]) -> Result<(), String> {
            if rgba.is_empty() || rgba.len() > self.capacity {
                return Err("RGBA frame exceeds Windows DXGI shared slot capacity".into());
            }
            // SAFETY: `self.handle` is live and `rgba` is valid for `rgba.len()` reads.
            let rc = unsafe {
                futureox_win_dxgi_shm_write(self.handle.as_ptr(), rgba.as_ptr(), rgba.len())
            };
            if rc == 0 {
                Ok(())
            } else {
                Err("Windows DXGI shared frame write failed".into())
            }
        }

        pub fn read_rgba8(&self, dst: &mut [u8]) -> Result<(), String> {
            if dst.is_empty() || dst.len() > self.capacity {
                return Err("Destination slice exceeds Windows DXGI shared slot capacity".into());
            }
            // SAFETY: `self.handle` is live and `dst` is valid for `dst.len()` writes.
            let rc = unsafe {
                futureox_win_dxgi_shm_read(self.handle.as_ptr(), dst.as_mut_ptr(), dst.len())
            };
            if rc == 0 {
                Ok(())
            } else {
                Err("Windows DXGI shared frame read failed".into())
            }
        }
    }

    impl Drop for WinDxgiSharedSlot {
        fn drop(&mut self) {
            // SAFETY: `self.handle` was allocated by `futureox_win_dxgi_shm_create/open`.
            unsafe {
                futureox_win_dxgi_shm_destroy(self.handle.as_ptr());
            }
        }
    }
}

#[cfg(windows)]
pub use win_imp::WinDxgiSharedSlot;

#[cfg(any(target_os = "linux", target_os = "android"))]
mod linux_imp {
    use std::ffi::c_void;
    use std::ptr::NonNull;

    unsafe extern "C" {
        fn futureox_linux_dmabuf_create_memfd(
            byte_capacity: usize,
            out_fd: *mut i32,
            out_actual_capacity: *mut usize,
        ) -> *mut c_void;
        fn futureox_linux_dmabuf_import_fd(
            inherited_fd: i32,
            out_fd: *mut i32,
            out_actual_capacity: *mut usize,
        ) -> *mut c_void;
        fn futureox_linux_dmabuf_write(
            slot_handle: *mut c_void,
            src_rgba: *const u8,
            byte_len: usize,
        ) -> i32;
        fn futureox_linux_dmabuf_read(
            slot_handle: *const c_void,
            dst_rgba: *mut u8,
            byte_len: usize,
        ) -> i32;
        fn futureox_linux_dmabuf_destroy(slot_handle: *mut c_void);
    }

    pub struct LinuxDmaBufSlot {
        handle: NonNull<c_void>,
        fd: i32,
        capacity: usize,
    }

    // SAFETY: Owns a duplicated `CLOEXEC` descriptor and private `MAP_SHARED` VMA;
    // writes require `&mut self` and synchronize via `DMA_BUF_IOCTL_SYNC` + C11 release fence.
    unsafe impl Send for LinuxDmaBufSlot {}
    unsafe impl Sync for LinuxDmaBufSlot {}

    impl LinuxDmaBufSlot {
        pub fn create_sealed_memfd(byte_capacity: usize) -> Result<Self, String> {
            if byte_capacity == 0 {
                return Err("dma-buf/memfd slot capacity must be non-zero".into());
            }
            let mut fd = -1_i32;
            let mut actual = 0_usize;
            // SAFETY: `fd` and `actual` are valid stack locals.
            let raw =
                unsafe { futureox_linux_dmabuf_create_memfd(byte_capacity, &mut fd, &mut actual) };
            let handle = NonNull::new(raw)
                .ok_or_else(|| "Failed to allocate Linux sealed memfd frame slot".to_string())?;
            Ok(Self {
                handle,
                fd,
                capacity: actual,
            })
        }

        pub fn import_fd(inherited_fd: i32) -> Result<Self, String> {
            if inherited_fd < 3 {
                return Err("dma-buf frame slot refuses stdio file descriptors (0..=2)".into());
            }
            let mut fd = -1_i32;
            let mut actual = 0_usize;
            // SAFETY: `fd` and `actual` are valid stack locals; C layer validates `fstat` and `dup`s FD.
            let raw =
                unsafe { futureox_linux_dmabuf_import_fd(inherited_fd, &mut fd, &mut actual) };
            let handle = NonNull::new(raw)
                .ok_or_else(|| "Linux dma-buf frame descriptor could not be mapped".to_string())?;
            Ok(Self {
                handle,
                fd,
                capacity: actual,
            })
        }

        #[inline]
        pub fn raw_fd(&self) -> i32 {
            self.fd
        }

        #[inline]
        pub fn capacity(&self) -> usize {
            self.capacity
        }

        pub fn write_rgba8(&mut self, rgba: &[u8]) -> Result<(), String> {
            if rgba.is_empty() || rgba.len() > self.capacity {
                return Err("RGBA frame exceeds Linux dma-buf slot capacity".into());
            }
            // SAFETY: `self.handle` is live and `rgba` is valid for `rgba.len()` reads.
            let rc = unsafe {
                futureox_linux_dmabuf_write(self.handle.as_ptr(), rgba.as_ptr(), rgba.len())
            };
            if rc == 0 {
                Ok(())
            } else {
                Err("Linux dma-buf frame write failed".into())
            }
        }

        pub fn read_rgba8(&self, dst: &mut [u8]) -> Result<(), String> {
            if dst.is_empty() || dst.len() > self.capacity {
                return Err("Destination slice exceeds Linux dma-buf slot capacity".into());
            }
            // SAFETY: `self.handle` is live and `dst` is valid for `dst.len()` writes.
            let rc = unsafe {
                futureox_linux_dmabuf_read(self.handle.as_ptr(), dst.as_mut_ptr(), dst.len())
            };
            if rc == 0 {
                Ok(())
            } else {
                Err("Linux dma-buf frame read failed".into())
            }
        }
    }

    impl Drop for LinuxDmaBufSlot {
        fn drop(&mut self) {
            // SAFETY: `self.handle` was returned by `futureox_linux_dmabuf_*`.
            unsafe {
                futureox_linux_dmabuf_destroy(self.handle.as_ptr());
            }
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
pub use linux_imp::LinuxDmaBufSlot;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dxgi_and_dmabuf_descriptors_fail_closed_on_traversal_wildcards_and_stdio_fds() {
        assert_eq!(
            validate_dxgi_shm_name("Local\\futureox_frame_slot-01").unwrap(),
            "Local\\futureox_frame_slot-01"
        );
        for bad in [
            "",
            "Local\\",
            "Global\\futureox_slot",
            "Local\\../escape",
            "Local\\slot*wildcard",
            "Local\\slot with space",
        ] {
            assert!(validate_dxgi_shm_name(bad).is_err(), "must reject {bad:?}");
        }

        assert_eq!(parse_dmabuf_fd("3").unwrap(), 3);
        assert_eq!(parse_dmabuf_fd("42").unwrap(), 42);
        for bad in ["", "0", "1", "2", "03", "-4", "+4", "fd3", "9999999999"] {
            assert!(parse_dmabuf_fd(bad).is_err(), "must reject {bad:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn win_dxgi_shared_slot_roundtrips_cross_handle_rgba_bytes() {
        let name = format!("Local\\futureox_dxgi_test_{}", std::process::id());
        let mut host = WinDxgiSharedSlot::create(&name, 65536).unwrap();
        let guest = WinDxgiSharedSlot::open(&name).unwrap();
        assert!(guest.capacity() >= 65536);
        let payload: Vec<u8> = (0..4096).map(|i| ((i * 37 + 11) & 0xFF) as u8).collect();
        host.write_rgba8(&payload).unwrap();
        let mut out = vec![0_u8; payload.len()];
        guest.read_rgba8(&mut out).unwrap();
        assert_eq!(out, payload);
    }

    #[cfg(any(target_os = "linux", target_os = "android"))]
    #[test]
    fn linux_dmabuf_memfd_slot_roundtrips_cross_fd_rgba_bytes() {
        let mut host = LinuxDmaBufSlot::create_sealed_memfd(65536).unwrap();
        let guest = LinuxDmaBufSlot::import_fd(host.raw_fd()).unwrap();
        assert_ne!(
            guest.raw_fd(),
            host.raw_fd(),
            "import must own its duplicated descriptor"
        );
        assert_eq!(guest.capacity(), 65536);
        let payload: Vec<u8> = (0..4096).map(|i| ((i * 53 + 7) & 0xFF) as u8).collect();
        host.write_rgba8(&payload).unwrap();
        let mut out = vec![0_u8; payload.len()];
        guest.read_rgba8(&mut out).unwrap();
        assert_eq!(out, payload);
    }
}
