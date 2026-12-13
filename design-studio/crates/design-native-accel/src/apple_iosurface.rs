//! Audited safe wrapper around Apple `IOSurface.framework` (macOS & iOS/iPadOS)
//! for cross-process GPU-shareable RGBA8 frame slots.

#[cfg(any(target_os = "macos", target_os = "ios"))]
mod imp {
    use std::ffi::c_void;
    use std::ptr::NonNull;

    unsafe extern "C" {
        fn futureox_iosurface_create_rgba8(
            width: u32,
            height: u32,
            out_surface_id: *mut u32,
            out_bytes_per_row: *mut usize,
            out_alloc_size: *mut usize,
        ) -> *mut c_void;
        fn futureox_iosurface_lookup_rgba8(
            surface_id: u32,
            out_width: *mut u32,
            out_height: *mut u32,
            out_bytes_per_row: *mut usize,
            out_alloc_size: *mut usize,
        ) -> *mut c_void;
        fn futureox_iosurface_write_linear_rgba8(
            surface_handle: *mut c_void,
            src_rgba: *const u8,
            byte_len: usize,
        ) -> i32;
        fn futureox_iosurface_read_linear_rgba8(
            surface_handle: *mut c_void,
            dst_rgba: *mut u8,
            byte_len: usize,
        ) -> i32;
        fn futureox_iosurface_destroy(surface_handle: *mut c_void);
    }

    pub struct AppleIoSurfaceSlot {
        handle: NonNull<c_void>,
        surface_id: u32,
        width: u32,
        height: u32,
        bytes_per_row: usize,
        alloc_size: usize,
    }

    // SAFETY: `IOSurfaceRef` is a thread-safe kernel-backed CoreFoundation object
    // with internal lock/seed synchronization (`IOSurfaceLock`/`IOSurfaceUnlock`).
    unsafe impl Send for AppleIoSurfaceSlot {}
    unsafe impl Sync for AppleIoSurfaceSlot {}

    impl AppleIoSurfaceSlot {
        pub fn create_rgba8(width: u32, height: u32) -> Result<Self, String> {
            if width == 0 || height == 0 || width > 16384 || height > 16384 {
                return Err("IOSurface dimensions must be within 1..=16384".into());
            }
            let mut surface_id = 0_u32;
            let mut bytes_per_row = 0_usize;
            let mut alloc_size = 0_usize;
            // SAFETY: Output pointers are valid stack locals; returned handle is owned.
            let raw = unsafe {
                futureox_iosurface_create_rgba8(
                    width,
                    height,
                    &mut surface_id,
                    &mut bytes_per_row,
                    &mut alloc_size,
                )
            };
            let handle = NonNull::new(raw)
                .ok_or_else(|| "Failed to allocate RGBA8 IOSurface".to_string())?;
            Ok(Self {
                handle,
                surface_id,
                width,
                height,
                bytes_per_row,
                alloc_size,
            })
        }

        pub fn lookup_rgba8(surface_id: u32) -> Result<Self, String> {
            if surface_id == 0 {
                return Err("IOSurface ID must be non-zero".into());
            }
            let mut width = 0_u32;
            let mut height = 0_u32;
            let mut bytes_per_row = 0_usize;
            let mut alloc_size = 0_usize;
            // SAFETY: Output pointers are valid stack locals; returned handle is retained.
            let raw = unsafe {
                futureox_iosurface_lookup_rgba8(
                    surface_id,
                    &mut width,
                    &mut height,
                    &mut bytes_per_row,
                    &mut alloc_size,
                )
            };
            let handle = NonNull::new(raw).ok_or_else(|| {
                format!("IOSurface ID {surface_id} could not be opened or is not RGBA8")
            })?;
            Ok(Self {
                handle,
                surface_id,
                width,
                height,
                bytes_per_row,
                alloc_size,
            })
        }

        #[inline]
        pub fn surface_id(&self) -> u32 {
            self.surface_id
        }

        #[inline]
        pub fn width(&self) -> u32 {
            self.width
        }

        #[inline]
        pub fn height(&self) -> u32 {
            self.height
        }

        #[inline]
        pub fn bytes_per_row(&self) -> usize {
            self.bytes_per_row
        }

        #[inline]
        pub fn alloc_size(&self) -> usize {
            self.alloc_size
        }

        /// Logical tightly-packed RGBA8 capacity (`width * height * 4`).
        #[inline]
        pub fn logical_capacity(&self) -> usize {
            (self.width as usize) * (self.height as usize) * 4
        }

        pub fn write_linear_rgba8(&mut self, rgba: &[u8]) -> Result<(), String> {
            if rgba.is_empty() || rgba.len() > self.logical_capacity() {
                return Err("RGBA frame does not fit IOSurface logical capacity".into());
            }
            // SAFETY: `self.handle` is live and `rgba` is valid for `rgba.len()` reads.
            let rc = unsafe {
                futureox_iosurface_write_linear_rgba8(
                    self.handle.as_ptr(),
                    rgba.as_ptr(),
                    rgba.len(),
                )
            };
            if rc == 0 {
                Ok(())
            } else {
                Err("IOSurface write lock/copy failed".into())
            }
        }

        pub fn read_linear_rgba8(&self, dst: &mut [u8]) -> Result<(), String> {
            if dst.is_empty() || dst.len() > self.logical_capacity() {
                return Err("Destination slice exceeds IOSurface logical capacity".into());
            }
            // SAFETY: `self.handle` is live and `dst` is valid for `dst.len()` writes.
            let rc = unsafe {
                futureox_iosurface_read_linear_rgba8(
                    self.handle.as_ptr(),
                    dst.as_mut_ptr(),
                    dst.len(),
                )
            };
            if rc == 0 {
                Ok(())
            } else {
                Err("IOSurface read lock/copy failed".into())
            }
        }
    }

    impl Drop for AppleIoSurfaceSlot {
        fn drop(&mut self) {
            // SAFETY: `self.handle` was retained by `IOSurfaceCreate` or `IOSurfaceLookup`.
            unsafe {
                futureox_iosurface_destroy(self.handle.as_ptr());
            }
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub use imp::AppleIoSurfaceSlot;

#[cfg(all(test, any(target_os = "macos", target_os = "ios")))]
mod tests {
    use super::AppleIoSurfaceSlot;

    #[test]
    fn iosurface_cross_handle_lookup_roundtrips_unaligned_and_full_rgba_frames() {
        // Width 37 -> 148 bytes/row logical, padded to 192 bytes/row in IOSurface!
        let mut producer = AppleIoSurfaceSlot::create_rgba8(37, 19).expect("create IOSurface");
        assert!(producer.surface_id() != 0);
        assert!(producer.bytes_per_row() >= 37 * 4);
        assert_eq!(producer.bytes_per_row() % 64, 0);

        let consumer =
            AppleIoSurfaceSlot::lookup_rgba8(producer.surface_id()).expect("lookup IOSurface");
        assert_eq!(consumer.width(), 37);
        assert_eq!(consumer.height(), 19);

        let payload: Vec<u8> = (0..producer.logical_capacity())
            .map(|i| ((i * 73 + 19) & 0xFF) as u8)
            .collect();
        producer.write_linear_rgba8(&payload).expect("write");

        let mut readback = vec![0_u8; payload.len()];
        consumer
            .read_linear_rgba8(&mut readback)
            .expect("cross-handle read");
        assert_eq!(readback, payload);

        assert!(AppleIoSurfaceSlot::lookup_rgba8(0).is_err());
        assert!(producer.write_linear_rgba8(&[]).is_err());
        let oversized = vec![0_u8; producer.logical_capacity() + 4];
        assert!(producer.write_linear_rgba8(&oversized).is_err());
    }
}
