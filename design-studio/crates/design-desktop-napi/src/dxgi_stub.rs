//! Windows DXGI `ntHandle` shared-texture contract & non-macOS fail-closed stub.
//!
//! ## Windows DXGI `ntHandle` Contract (Future PR)
//! Electron 44 `sharedTexture.importSharedTexture` on Windows accepts:
//! - `handle: { ntHandle: Buffer }` (8-byte `HANDLE` pointer on x64/arm64,
//!   process-local `ID3D11Texture2D` / `ID3D12Resource` shared NT handle created
//!   with `D3D12_HEAP_FLAG_SHARED` + `CreateSharedHandle`)
//! - `pixelFormat: 'bgra' | 'rgba' | 'rgbaf16'` (no keyed mutex required for
//!   RGBA/BGRA/RGBAF16; the native GPU queue must signal a fence and complete
//!   the copy before handing the `ntHandle` to Electron)
//! - Lifetime: the native ring pool retains the `ID3D12Resource` + `HANDLE`
//!   until JS invokes `releaseSharedTexture(sessionId, handleId)` from
//!   `allReferencesReleased` / `finally`, calling `CloseHandle` only on drop.
//!
//! Non-macOS targets currently fail closed with `SHARED_TEXTURE_UNSUPPORTED`
//! so hosts never silently substitute degraded pixels or compile unsound stubs.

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
        Err((
            SHARED_TEXTURE_UNSUPPORTED_CODE.to_owned(),
            "Zero-readback sharedTexture presentation is currently implemented on macOS Metal only"
                .to_owned(),
        ))
    }

    pub fn release(&self, _handle_id: u64) -> bool {
        false
    }

    pub fn clear_all(&self) {}

    pub fn in_flight_count(&self) -> usize {
        0
    }
}
