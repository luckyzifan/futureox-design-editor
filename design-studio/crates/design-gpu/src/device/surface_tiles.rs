//! Present oversized analytic SDR scenes without CPU staging or weakening the
//! existing per-scene work guard. Only the final complete surface is exported.
use super::{GpuMemoryCategory, GpuMemoryLedger, NativeGpu, SCENE_WORK_BUDGET_ERROR};
use crate::{SurfaceRenderInfo, SurfaceRenderStats, tile_cache};
use futureox_design_kernel::{Engine, RenderOptions, gpu::GpuScene, math::Rect};
use std::time::Instant;

struct Scratch(GpuMemoryLedger, u64);
impl Drop for Scratch {
    fn drop(&mut self) {
        self.0.free(GpuMemoryCategory::Texture, self.1);
    }
}

impl NativeGpu {
    /// The native motion producer has finished handing off its immutable
    /// image. Keep scene and image caches, but forget transient pass targets
    /// and uniform buffers until the next idle capture. This method can only
    /// run after all frames have dropped their borrows of the device.
    /// Counts allocation sizes, not OS residency or driver reclamation.
    pub fn release_idle_surface_scratch(&mut self) -> u64 {
        let textures = self.texture_pool.get_mut().release_idle_bytes();
        let buffers = self
            .pooled_frame_buffers
            .get_mut()
            .take()
            .map_or(0, |(uniform, instances, _)| {
                uniform.size() + instances.size()
            });
        // Delta uploads compare against the contents of those exact buffers.
        // A replacement buffer starts zeroed, even for an identical camera.
        // Discard both CPU mirrors together with the allocation they describe.
        *self.uniform_mirror.get_mut() = Vec::new();
        *self.instance_mirror.get_mut() = Vec::new();
        textures.saturating_add(buffers)
    }

    /// All crops keep the global pixel phase. They share a command allowance
    /// and the full canvas allocation is charged against every crop's budget.
    pub fn present_desktop_scene<T>(
        &mut self,
        engine: &mut Engine,
        options: &RenderOptions,
        scene: &GpuScene,
        present: impl FnOnce(
            &wgpu::Device,
            &wgpu::Queue,
            &wgpu::Texture,
            SurfaceRenderInfo,
        ) -> Result<T, String>,
    ) -> Result<(T, SurfaceRenderStats), String> {
        let Some(regions) = tile_cache::surface_partitions(scene, options)? else {
            return self.render_to_surface(scene, present);
        };
        self.check_public_errors()?;
        let start = Instant::now();
        let (width, height) = (options.width, options.height);
        let bytes = (width as u64 * height as u64)
            .checked_mul(16)
            .ok_or(SCENE_WORK_BUDGET_ERROR)?;
        if width.max(height) > self.device.limits().max_texture_dimension_2d
            || bytes > self.surface_budget_bytes
            || self.ledger.would_exceed(bytes)
        {
            self.ledger.note_rejection(bytes);
            return Err(SCENE_WORK_BUDGET_ERROR.into());
        }
        self.ledger.alloc(GpuMemoryCategory::Texture, bytes);
        let _charged = Scratch(self.ledger.clone(), bytes);
        let canvas = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Native SDR tile assembly"),
            dimension: wgpu::TextureDimension::D2,
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            format: wgpu::TextureFormat::Rgba32Float,
            usage: wgpu::TextureUsages::COPY_DST | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let mut remaining = futureox_design_kernel::capacity::gpu_commands_limit();
        let extent = Rect::new(0, 0, width, height);
        let mut stats = SurfaceRenderStats {
            width,
            height,
            draw_calls: 0,
            submissions: 0,
            passes: 0,
            peak_texture_bytes: bytes,
            render_ms: 0.,
            encode_ms: 0.,
            present_ms: 0.,
        };
        for (core, guard) in regions {
            let part = tile_cache::compile_partition_crop(engine, options, guard, Some(extent))?;
            if part.version != 8
                || !part.float_compositing
                || part.color_management.is_some()
                || part.software_raster
                || part.resolve.is_some()
                || part.presentation.is_some()
            {
                return Err(SCENE_WORK_BUDGET_ERROR.into());
            }
            let (mut frame, output, _, _) =
                self.compose_with_command_limit(&part, remaining, bytes)?;
            let src = &frame.textures[output.id];
            if core.intersect(output.rect) != core
                || !src.floating
                || src.texture.format() != canvas.format()
            {
                return Err("Incompatible native presentation crop".into());
            }
            let origin = |x, y| wgpu::Origin3d { x, y, z: 0 };
            frame
                .encoder
                .as_mut()
                .ok_or("Missing native tile encoder")?
                .copy_texture_to_texture(
                    wgpu::TexelCopyTextureInfo {
                        texture: &src.texture,
                        mip_level: 0,
                        aspect: wgpu::TextureAspect::All,
                        origin: origin(
                            (core.x - output.rect.x) as u32,
                            (core.y - output.rect.y) as u32,
                        ),
                    },
                    wgpu::TexelCopyTextureInfo {
                        texture: &canvas,
                        mip_level: 0,
                        aspect: wgpu::TextureAspect::All,
                        origin: origin(core.x as u32, core.y as u32),
                    },
                    wgpu::Extent3d {
                        width: core.w,
                        height: core.h,
                        depth_or_array_layers: 1,
                    },
                );
            frame.submit();
            let state = frame.stats();
            remaining = remaining
                .checked_sub(state.commands)
                .ok_or(SCENE_WORK_BUDGET_ERROR)?;
            stats.draw_calls += state.draw_calls;
            stats.passes += state.passes;
            stats.submissions += state.submissions;
            stats.peak_texture_bytes = stats.peak_texture_bytes.max(state.peak_texture_bytes);
        }
        self.check_public_errors()?;
        stats.encode_ms = start.elapsed().as_secs_f64() * 1000.;
        let info = SurfaceRenderInfo {
            width,
            height,
            floating: true,
            software_raster: false,
            software_straight_resolved: false,
            straight_bytes: false,
            has_color_management: false,
        };
        let handoff = Instant::now();
        let value = present(&self.device, &self.queue, &canvas, info)?;
        self.check_public_errors()?;
        stats.present_ms = handoff.elapsed().as_secs_f64() * 1000.;
        stats.render_ms = start.elapsed().as_secs_f64() * 1000.;
        self.last_passes.set(stats.passes);
        Ok((value, stats))
    }
}
