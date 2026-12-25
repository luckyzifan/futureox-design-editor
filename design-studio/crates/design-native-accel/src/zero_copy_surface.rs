//! Safe Rust wrappers for Phase 3B GPU-to-GPU zero-copy direct surface handles
//! and Apple Silicon MSL Tile-Memory (`[[color(0)]]`) programmable blending:
//! - macOS/iOS: `IOSurfaceRef`-backed `MTLTexture` + TBDR MSL tile blend (`apple_metal_surface.m`)
//! - Windows: D3D12 `D3D12_HEAP_FLAG_SHARED` RGBA8 texture + NT shared handle (`win_dxgi_shared.cpp`)
//! - Linux: `DMA-BUF` / `memfd` surface descriptor + `VK_KHR_external_memory_fd` probe (`linux_dmabuf.c`)

use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum TileBlendMode {
    Normal = 0,
    Multiply = 1,
    Screen = 2,
    Overlay = 3,
    Difference = 4,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ZeroCopySurfaceError {
    InvalidDimensions,
    UnsupportedPlatform,
    AllocationFailed,
    TileMemoryUnsupported,
    RenderFailed(i32),
    ReadbackFailed(i32),
}

impl fmt::Display for ZeroCopySurfaceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDimensions => write!(f, "Zero-copy surface dimensions must be 1..=16384"),
            Self::UnsupportedPlatform => write!(f, "Zero-copy GPU surface backend unavailable"),
            Self::AllocationFailed => write!(f, "Failed to allocate GPU-shareable surface"),
            Self::TileMemoryUnsupported => {
                write!(
                    f,
                    "Active Metal GPU does not support TBDR tile-memory fetch"
                )
            }
            Self::RenderFailed(code) => write!(f, "Direct GPU tile blend pass failed ({code})"),
            Self::ReadbackFailed(code) => write!(f, "Direct GPU surface readback failed ({code})"),
        }
    }
}

impl std::error::Error for ZeroCopySurfaceError {}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WinD3D12SharedTextureDescriptor {
    pub nt_handle: u64,
    pub width: u32,
    pub height: u32,
    pub dxgi_format: u32,
    pub row_pitch: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LinuxDmaBufSurfaceDescriptor {
    pub fd: i32,
    pub width: u32,
    pub height: u32,
    pub drm_fourcc: u32,
    pub stride: u32,
    pub offset: u32,
    pub is_kernel_dmabuf: bool,
    pub modifier: u64,
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
mod apple {
    use super::{TileBlendMode, ZeroCopySurfaceError};
    use std::ffi::c_void;
    use std::ptr::NonNull;

    unsafe extern "C" {
        fn futureox_metal_iosurface_create_rgba8(width: u32, height: u32) -> *mut c_void;
        fn futureox_metal_iosurface_id(target: *const c_void) -> u32;
        fn futureox_metal_iosurface_width(target: *const c_void) -> u32;
        fn futureox_metal_iosurface_height(target: *const c_void) -> u32;
        fn futureox_metal_iosurface_bytes_per_row(target: *const c_void) -> usize;
        fn futureox_metal_iosurface_supports_tile_memory(target: *const c_void) -> i32;
        fn futureox_metal_iosurface_render_tile_blend(
            target: *mut c_void,
            dst_rgba: *const f32,
            src_rgba: *const f32,
            blend_mode: u32,
        ) -> i32;
        fn futureox_metal_iosurface_readback_rgba8(
            target: *const c_void,
            dst_rgba: *mut u8,
            byte_len: usize,
        ) -> i32;
        fn futureox_metal_iosurface_destroy(target: *mut c_void);
    }

    pub struct AppleMetalIoSurfaceTarget {
        handle: NonNull<c_void>,
    }

    // SAFETY: Metal devices, command queues, and kernel-backed IOSurfaces are
    // thread-safe across threads; mutable access serializes draw submissions.
    unsafe impl Send for AppleMetalIoSurfaceTarget {}
    unsafe impl Sync for AppleMetalIoSurfaceTarget {}

    impl AppleMetalIoSurfaceTarget {
        pub fn create_rgba8(width: u32, height: u32) -> Result<Self, ZeroCopySurfaceError> {
            if width == 0 || height == 0 || width > 16384 || height > 16384 {
                return Err(ZeroCopySurfaceError::InvalidDimensions);
            }
            // SAFETY: Validated geometry; ObjC constructor returns owned handle or NULL.
            let raw = unsafe { futureox_metal_iosurface_create_rgba8(width, height) };
            let handle = NonNull::new(raw).ok_or(ZeroCopySurfaceError::AllocationFailed)?;
            Ok(Self { handle })
        }

        pub fn surface_id(&self) -> u32 {
            // SAFETY: `self.handle` is live until Drop.
            unsafe { futureox_metal_iosurface_id(self.handle.as_ptr()) }
        }

        pub fn width(&self) -> u32 {
            // SAFETY: `self.handle` is live until Drop.
            unsafe { futureox_metal_iosurface_width(self.handle.as_ptr()) }
        }

        pub fn height(&self) -> u32 {
            // SAFETY: `self.handle` is live until Drop.
            unsafe { futureox_metal_iosurface_height(self.handle.as_ptr()) }
        }

        pub fn bytes_per_row(&self) -> usize {
            // SAFETY: `self.handle` is live until Drop.
            unsafe { futureox_metal_iosurface_bytes_per_row(self.handle.as_ptr()) }
        }

        pub fn supports_tile_memory(&self) -> bool {
            // SAFETY: `self.handle` is live until Drop.
            unsafe { futureox_metal_iosurface_supports_tile_memory(self.handle.as_ptr()) != 0 }
        }

        /// Render a single-pass Apple Silicon MSL `[[color(0)]]` Tile-Memory
        /// programmable blend directly into the IOSurface-backed MTLTexture.
        pub fn render_tile_blend(
            &mut self,
            dst_rgba: [f32; 4],
            src_rgba: [f32; 4],
            mode: TileBlendMode,
        ) -> Result<(), ZeroCopySurfaceError> {
            if !self.supports_tile_memory() {
                return Err(ZeroCopySurfaceError::TileMemoryUnsupported);
            }
            // SAFETY: `self.handle` is uniquely borrowed and arrays hold 4 f32 values.
            let rc = unsafe {
                futureox_metal_iosurface_render_tile_blend(
                    self.handle.as_ptr(),
                    dst_rgba.as_ptr(),
                    src_rgba.as_ptr(),
                    mode as u32,
                )
            };
            if rc == 0 {
                Ok(())
            } else {
                Err(ZeroCopySurfaceError::RenderFailed(rc))
            }
        }

        pub fn readback_rgba8(&self) -> Result<Vec<u8>, ZeroCopySurfaceError> {
            let len = (self.width() as usize) * (self.height() as usize) * 4;
            let mut out = vec![0u8; len];
            // SAFETY: `self.handle` is live and `out` holds `len` bytes.
            let rc = unsafe {
                futureox_metal_iosurface_readback_rgba8(
                    self.handle.as_ptr(),
                    out.as_mut_ptr(),
                    out.len(),
                )
            };
            if rc == 0 {
                Ok(out)
            } else {
                Err(ZeroCopySurfaceError::ReadbackFailed(rc))
            }
        }
    }

    impl Drop for AppleMetalIoSurfaceTarget {
        fn drop(&mut self) {
            // SAFETY: `self.handle` was allocated by `futureox_metal_iosurface_create_rgba8`.
            unsafe { futureox_metal_iosurface_destroy(self.handle.as_ptr()) };
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub use apple::AppleMetalIoSurfaceTarget;

#[cfg(target_os = "windows")]
mod windows_d3d12 {
    use super::{WinD3D12SharedTextureDescriptor, ZeroCopySurfaceError};
    use std::ffi::c_void;
    use std::ptr::NonNull;

    #[repr(C)]
    #[derive(Default)]
    struct RawDesc {
        nt_handle: u64,
        width: u32,
        height: u32,
        dxgi_format: u32,
        row_pitch: u32,
    }

    unsafe extern "C" {
        fn futureox_win_d3d12_shared_texture_create(
            width: u32,
            height: u32,
            wide_nt_name: *const u16,
            out_desc: *mut RawDesc,
        ) -> *mut c_void;
        fn futureox_win_d3d12_shared_texture_destroy(texture_handle: *mut c_void);
    }

    pub struct WinD3D12SharedTexture {
        handle: NonNull<c_void>,
        desc: WinD3D12SharedTextureDescriptor,
    }

    unsafe impl Send for WinD3D12SharedTexture {}

    impl WinD3D12SharedTexture {
        pub fn create_rgba8(
            width: u32,
            height: u32,
            nt_name: Option<&str>,
        ) -> Result<Self, ZeroCopySurfaceError> {
            if width == 0 || height == 0 || width > 16384 || height > 16384 {
                return Err(ZeroCopySurfaceError::InvalidDimensions);
            }
            let wide: Option<Vec<u16>> = nt_name.map(|s| s.encode_utf16().chain([0]).collect());
            let name_ptr = wide.as_ref().map_or(std::ptr::null(), Vec::as_ptr);
            let mut raw_desc = RawDesc::default();
            // SAFETY: Validated dimensions, optional NUL-terminated UTF-16 name, and valid out_desc.
            let raw = unsafe {
                futureox_win_d3d12_shared_texture_create(width, height, name_ptr, &mut raw_desc)
            };
            let handle = NonNull::new(raw).ok_or(ZeroCopySurfaceError::AllocationFailed)?;
            Ok(Self {
                handle,
                desc: WinD3D12SharedTextureDescriptor {
                    nt_handle: raw_desc.nt_handle,
                    width: raw_desc.width,
                    height: raw_desc.height,
                    dxgi_format: raw_desc.dxgi_format,
                    row_pitch: raw_desc.row_pitch,
                },
            })
        }

        pub fn descriptor(&self) -> WinD3D12SharedTextureDescriptor {
            self.desc
        }
    }

    impl Drop for WinD3D12SharedTexture {
        fn drop(&mut self) {
            // SAFETY: Owned handle from `futureox_win_d3d12_shared_texture_create`.
            unsafe { futureox_win_d3d12_shared_texture_destroy(self.handle.as_ptr()) };
        }
    }
}

#[cfg(target_os = "windows")]
pub use windows_d3d12::WinD3D12SharedTexture;

#[cfg(any(target_os = "linux", target_os = "android"))]
mod linux_vk {
    use super::{LinuxDmaBufSurfaceDescriptor, ZeroCopySurfaceError};
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Default)]
    struct RawLinuxDesc {
        fd: i32,
        width: u32,
        height: u32,
        drm_fourcc: u32,
        stride: u32,
        offset: u32,
        is_kernel_dmabuf: u32,
        modifier: u64,
    }

    unsafe extern "C" {
        fn futureox_linux_dmabuf_describe(
            slot_handle: *const c_void,
            width: u32,
            height: u32,
            drm_fourcc: u32,
            stride: u32,
            modifier: u64,
            out_desc: *mut RawLinuxDesc,
        ) -> i32;
        fn futureox_linux_vulkan_dmabuf_probe() -> i32;
    }

    pub fn probe_vulkan_dmabuf_available() -> bool {
        // SAFETY: Read-only dynamic dlopen/dlsym probe of libvulkan.so.1.
        unsafe { futureox_linux_vulkan_dmabuf_probe() != 0 }
    }

    pub unsafe fn describe_slot_raw(
        slot_handle: *const c_void,
        width: u32,
        height: u32,
        drm_fourcc: u32,
        stride: u32,
        modifier: u64,
    ) -> Result<LinuxDmaBufSurfaceDescriptor, ZeroCopySurfaceError> {
        let mut raw = RawLinuxDesc::default();
        // SAFETY: Caller guarantees `slot_handle` is a valid live LinuxDmaBufHandle.
        let rc = unsafe {
            futureox_linux_dmabuf_describe(
                slot_handle,
                width,
                height,
                drm_fourcc,
                stride,
                modifier,
                &mut raw,
            )
        };
        if rc != 0 {
            return Err(ZeroCopySurfaceError::InvalidDimensions);
        }
        Ok(LinuxDmaBufSurfaceDescriptor {
            fd: raw.fd,
            width: raw.width,
            height: raw.height,
            drm_fourcc: raw.drm_fourcc,
            stride: raw.stride,
            offset: raw.offset,
            is_kernel_dmabuf: raw.is_kernel_dmabuf != 0,
            modifier: raw.modifier,
        })
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
pub use linux_vk::probe_vulkan_dmabuf_available;

#[cfg(all(test, any(target_os = "macos", target_os = "ios")))]
mod tests {
    use super::{AppleMetalIoSurfaceTarget, TileBlendMode};
    use crate::AppleIoSurfaceSlot;

    #[test]
    fn apple_metal_iosurface_zero_copy_and_msl_tile_memory_blend_match_exact_math() {
        let mut target =
            AppleMetalIoSurfaceTarget::create_rgba8(32, 24).expect("create Metal IOSurface target");
        let sid = target.surface_id();
        assert_ne!(sid, 0, "IOSurface must expose a cross-process global ID");
        assert_eq!(target.width(), 32);
        assert_eq!(target.height(), 24);
        assert_eq!(target.bytes_per_row() % 64, 0);

        if !target.supports_tile_memory() {
            return;
        }

        // Cross-process lookup handle pointing to the exact same GPU IOSurface backing store!
        let consumer =
            AppleIoSurfaceSlot::lookup_rgba8(sid).expect("cross-handle IOSurface lookup");

        let cases = [
            // Multiply: (0.8, 0.4, 0.5) * (0.5, 0.5, 0.8) = (0.4, 0.2, 0.4) -> [102, 51, 102, 255]
            (
                TileBlendMode::Multiply,
                [0.8, 0.4, 0.5, 1.0],
                [0.5, 0.5, 0.8, 1.0],
                [102u8, 51, 102, 255],
            ),
            // Screen: 1 - (1 - 0.5)*(1 - 0.5) = 0.75 -> 191
            (
                TileBlendMode::Screen,
                [0.5, 0.0, 1.0, 1.0],
                [0.5, 0.5, 0.25, 1.0],
                [191u8, 128, 255, 255],
            ),
            // Overlay: d=0.25 (<0.5) => 2*0.25*0.6=0.30 (77); d=0.75 (>=0.5) => 1-2*0.25*0.4=0.80 (204)
            (
                TileBlendMode::Overlay,
                [0.25, 0.75, 0.5, 1.0],
                [0.6, 0.6, 0.5, 1.0],
                [77u8, 204, 128, 255],
            ),
            // Difference: |0.8 - 0.2| = 0.6 (153), |0.2 - 0.8| = 0.6 (153)
            (
                TileBlendMode::Difference,
                [0.8, 0.2, 0.5, 1.0],
                [0.2, 0.8, 0.5, 1.0],
                [153u8, 153, 0, 255],
            ),
        ];

        for (mode, dst, src, expected) in cases {
            target
                .render_tile_blend(dst, src, mode)
                .expect("Metal MSL [[color(0)]] tile blend pass");

            // Read directly from the SECOND independent IOSurface handle — proving
            // the Metal GPU wrote directly into the shared IOSurface with zero CPU staging!
            let mut consumer_rgba = vec![0u8; 32 * 24 * 4];
            consumer
                .read_linear_rgba8(&mut consumer_rgba)
                .expect("consumer IOSurface readback");
            let px = &consumer_rgba[0..4];
            for ch in 0..4 {
                assert!(
                    px[ch].abs_diff(expected[ch]) <= 1,
                    "mode {mode:?} channel {ch}: got {}, expected {}",
                    px[ch],
                    expected[ch]
                );
            }

            // Also verify direct target readback agrees byte-for-byte with consumer lookup.
            let direct = target.readback_rgba8().unwrap();
            assert_eq!(direct, consumer_rgba);
        }
    }
}
