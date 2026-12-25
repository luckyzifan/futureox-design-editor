//! Native execution of our vector scene and shared WGSL, without a browser.
//! wgpu supplies device access; geometry, coverage and compositing remain ours.
#![forbid(unsafe_code)]
// wgpu-hal's linked DXC is only supported on x86_64-pc-windows-msvc. The build
// scripts gate the feature by target; direct Cargo callers fail closed too.
#[cfg(all(
    feature = "static-dxc",
    not(all(target_os = "windows", target_env = "msvc", target_arch = "x86_64"))
))]
compile_error!("The static-dxc feature is supported only on x86_64-pc-windows-msvc");
/// The `render` role entry point of the native multi-call binary. The
/// executable shell (`main.rs`) owns the allocator and role dispatch.
pub mod bin_entry;
mod compositor;
pub mod compute_lane;
mod device;
#[doc(hidden)]
pub mod dx12_shader;
mod exact_node_witness;
/// Opt-in (host-created) frame slot used by the FRS1 serve transport.
pub mod frame_shm;
mod mask_key;
pub mod present;
pub mod serve_protocol;
mod shadow_optics;
pub mod tile_cache;
pub mod tiled_host;
pub mod zero_copy_surface;

pub use device::{AdapterDescription, NativeGpu, PipelineCacheFactory, RenderedFrame};
pub use present::{SurfaceRenderInfo, SurfaceRenderStats};
pub use tile_cache::{
    DesktopAdmission, DesktopDraw, DesktopPrepare, DesktopRoute, DesktopServeFrame, TileCache,
    TileCacheStats,
};
pub use tiled_host::{TiledFrameHost, TiledHostStats};
pub use wgpu::Backends;

/// Encode straight-alpha RGBA8 with an explicit sRGB PNG tag.
pub fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    futureox_design_kernel::export::validate_size(width, height)?;
    if rgba.len() != width as usize * height as usize * 4 {
        return Err("RGBA length does not match dimensions".into());
    }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
        encoder
            .write_header()
            .map_err(|e| e.to_string())?
            .write_image_data(rgba)
            .map_err(|e| e.to_string())?;
    }
    Ok(bytes)
}
