//! Zero-readback GPU surface presentation hook for in-process hosts.
//!
//! Keeps `design-gpu` 100% `#![forbid(unsafe_code)]`: callers receive the live
//! composited `wgpu::Texture` alongside `&wgpu::Device` and `&wgpu::Queue`
//! after composition work is submitted, without performing `map_async` CPU
//! readback. Platform-specific shared-texture interop (for example macOS
//! Metal `IOSurface` blits) lives outside `design-gpu` in the native host crate.

use crate::device::NativeGpu;
use futureox_design_kernel::gpu::GpuScene;
use serde::Serialize;
use std::time::Instant;

/// Format and alpha metadata describing the live composited GPU output texture.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct SurfaceRenderInfo {
    pub width: u32,
    pub height: u32,
    pub floating: bool,
    pub software_raster: bool,
    pub software_straight_resolved: bool,
    pub straight_bytes: bool,
    pub has_color_management: bool,
}

/// Timings and submission counters for one zero-readback surface render.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct SurfaceRenderStats {
    pub width: u32,
    pub height: u32,
    pub draw_calls: usize,
    pub submissions: usize,
    pub passes: usize,
    pub peak_texture_bytes: u64,
    pub render_ms: f64,
    pub encode_ms: f64,
    /// Subset of encode_ms spent compiling guarded subregions.
    pub crop_compile_ms: f64,
    /// Optional GPU timestamp spans. Missing if any pass was unmeasured.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_ms: Option<f64>,
    pub present_ms: f64,
}

impl NativeGpu {
    /// Observe the same device error boundary as a fresh surface composition
    /// when presenting an already completed, immutable native surface.
    pub fn validate_surface_replay(&self) -> Result<(), String> {
        self.check_public_errors()
    }

    /// Underlying `wgpu::Device` owned by this native GPU context.
    pub fn device(&self) -> &wgpu::Device {
        &self.device
    }

    /// Underlying `wgpu::Queue` owned by this native GPU context.
    pub fn queue(&self) -> &wgpu::Queue {
        &self.queue
    }

    /// Compose `scene` on the GPU, flush and submit its command encoder, and
    /// invoke `on_surface` with the live composited `wgpu::Texture` without
    /// triggering a CPU `map_async` readback.
    ///
    /// The composited output texture stays pinned for the duration of
    /// `on_surface` and is only returned to the internal texture pool after
    /// `on_surface` returns.
    pub fn render_to_surface<T, F>(
        &mut self,
        scene: &GpuScene,
        on_surface: F,
    ) -> Result<(T, SurfaceRenderStats), String>
    where
        F: FnOnce(
            &wgpu::Device,
            &wgpu::Queue,
            &wgpu::Texture,
            SurfaceRenderInfo,
        ) -> Result<T, String>,
    {
        self.check_public_errors()?;
        let started = Instant::now();
        self.curve_upload_bytes.set(0);
        self.uniform_upload_bytes.set(0);
        self.instance_upload_bytes.set(0);
        if scene.version != 7 {
            return Err("Unsupported GPU command version".into());
        }
        let (mut frame, output, width, height) = self.compose(scene)?;
        let gpu_ms = frame.submit_surface();
        let encode_ms = started.elapsed().as_secs_f64() * 1000.;
        let present_started = Instant::now();
        let straight_bytes = scene.presentation.as_ref().is_some_and(|preview| {
            scene.color_management.is_none() && (scene.float_compositing || preview.scale < 1.)
        });
        let info = SurfaceRenderInfo {
            width,
            height,
            floating: frame.textures[output.id].floating,
            software_raster: frame.software_raster,
            software_straight_resolved: frame.software_straight_resolved,
            straight_bytes,
            has_color_management: frame.color.is_some(),
        };
        let result = on_surface(
            &frame.gpu.device,
            &frame.gpu.queue,
            &frame.textures[output.id].texture,
            info,
        );
        let stats = frame.stats();
        drop(frame);
        self.check_public_errors()?;
        let value = result?;
        let present_ms = present_started.elapsed().as_secs_f64() * 1000.;
        let render_ms = started.elapsed().as_secs_f64() * 1000.;
        self.last_passes.set(stats.passes);
        Ok((
            value,
            SurfaceRenderStats {
                width,
                height,
                draw_calls: stats.draw_calls,
                submissions: stats.submissions,
                passes: stats.passes,
                peak_texture_bytes: stats.peak_texture_bytes,
                render_ms,
                encode_ms,
                crop_compile_ms: 0.,
                gpu_ms,
                present_ms,
            },
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surface_render_info_and_stats_serialize_cleanly() {
        let info = SurfaceRenderInfo {
            width: 1440,
            height: 960,
            floating: false,
            software_raster: false,
            software_straight_resolved: false,
            straight_bytes: false,
            has_color_management: false,
        };
        let json = serde_json::to_value(info).unwrap();
        assert_eq!(json["width"], 1440);
        assert_eq!(json["height"], 960);
        assert_eq!(json["floating"], false);

        let stats = SurfaceRenderStats {
            width: 1440,
            height: 960,
            draw_calls: 12,
            submissions: 1,
            passes: 3,
            peak_texture_bytes: 1440 * 960 * 4,
            render_ms: 1.5,
            encode_ms: 0.9,
            crop_compile_ms: 0.,
            gpu_ms: None,
            present_ms: 0.6,
        };
        let stats_json = serde_json::to_value(stats).unwrap();
        assert_eq!(stats_json["submissions"], 1);
        assert_eq!(stats_json["passes"], 3);
        assert!(stats_json.get("gpu_ms").is_none());
    }
}
