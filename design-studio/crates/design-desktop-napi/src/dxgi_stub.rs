//! Cross-platform zero-copy direct surface policy & Windows DXGI / Linux
//! DMA-BUF shared-texture descriptor layer.
//!
//! Host-owned launch bits (`AGENTS.md` Rule 3):
//! - `DESIGN_GPU_DIRECT_SURFACE=1`: enables cross-platform direct shared-texture
//!   transport probing alongside Electron 44 `sharedTexture`.
//! - `DESIGN_GPU_MSL_TILE_BLEND=1`: enables Apple Silicon TBDR MSL `[[color(0)]]`
//!   tile-memory blend capability reporting on macOS.
//!
//! On Windows, `WinD3D12SharedTexture` (`futureox_design_kernel::native_accel`)
//! allocates a `D3D12_HEAP_FLAG_SHARED` RGBA8 texture with a real NT handle;
//! on Linux, `vulkan_loader_available()` probes `libvulkan.so.1` for DMA-BUF
//! capability. Until direct wgpu→DXGI/Vulkan cross-device blit synchronization
//! is active on the current driver, `SharedTexturePool::present` fails closed
//! with `SHARED_TEXTURE_UNSUPPORTED` rather than degrading pixels or leaking
//! non-kernel memfd handles.

/// Trusted host env opt-in for cross-platform direct shared-texture presentation.
pub fn direct_surface_env_enabled() -> bool {
    std::env::var("DESIGN_GPU_DIRECT_SURFACE").ok().as_deref() == Some("1")
}

/// Trusted host env opt-in for Apple Silicon TBDR MSL tile-memory blending.
pub fn msl_tile_blend_env_enabled() -> bool {
    cfg!(target_os = "macos")
        && std::env::var("DESIGN_GPU_MSL_TILE_BLEND").ok().as_deref() == Some("1")
}

/// Probe whether the current OS runtime advertises kernel-backed GPU surface
/// sharing (`IOSurface` on macOS, D3D12 shared handle on Windows, Vulkan
/// DMA-BUF loader on Linux).
pub fn platform_shared_surface_probe() -> (&'static str, bool) {
    #[cfg(target_os = "macos")]
    {
        ("ioSurface", true)
    }
    #[cfg(target_os = "windows")]
    {
        let probe = futureox_design_kernel::native_accel::zero_copy_surface::WinD3D12SharedTexture::create_rgba8(
            16, 16, None,
        )
        .is_ok();
        ("ntHandle", probe)
    }
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        let probe =
            futureox_design_kernel::native_accel::zero_copy_surface::vulkan_loader_available();
        ("nativePixmap", probe)
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "windows",
        target_os = "linux",
        target_os = "android"
    )))]
    {
        ("unsupported", false)
    }
}

#[cfg(not(target_os = "macos"))]
use futureox_design_gpu::SurfaceRenderInfo;

#[cfg(not(target_os = "macos"))]
pub const SHARED_TEXTURE_UNSUPPORTED_CODE: &str = "SHARED_TEXTURE_UNSUPPORTED";

#[cfg(not(target_os = "macos"))]
#[derive(Debug, Default)]
pub struct SharedTexturePool;

#[cfg(not(target_os = "macos"))]
#[derive(Debug)]
pub struct PresentedSharedTexture {
    pub width: u32,
    pub height: u32,
    pub pixel_format: &'static str,
    pub handle_bytes: [u8; 8],
    pub handle_id: u64,
}

#[cfg(not(target_os = "macos"))]
impl SharedTexturePool {
    pub fn new() -> Self {
        Self
    }

    pub fn present(
        &mut self,
        _device: &wgpu::Device,
        _queue: &wgpu::Queue,
        _source: &wgpu::Texture,
        _info: SurfaceRenderInfo,
    ) -> Result<PresentedSharedTexture, (String, String)> {
        let (kind, available) = platform_shared_surface_probe();
        Err((
            SHARED_TEXTURE_UNSUPPORTED_CODE.to_owned(),
            format!(
                "Direct wgpu->OS shared-texture blit unavailable for {kind} (probe={available}); using exact RGBA8 transport"
            ),
        ))
    }

    pub fn release(&self, _handle_id: u64) -> bool {
        false
    }

    pub fn shutdown(&mut self) {}

    pub fn clear_all(&self) {}

    pub fn in_flight_count(&self) -> usize {
        0
    }
}
