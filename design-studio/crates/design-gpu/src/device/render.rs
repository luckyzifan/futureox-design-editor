//! Shared native scene checks, command limits and render/readback entry points.
use super::{
    Frame, ImageDomain, MAX_SCENE_CURVE_WORDS, NativeGpu, RenderedFrame, SCENE_WORK_BUDGET_ERROR,
    Surface,
};
use futureox_design_kernel::gpu::GpuScene;
use std::time::Instant;

impl NativeGpu {
    /// Synchronous, bounded native render. Invoke from a bounded blocking worker
    /// in an async host; the CLI and integration tests use one worker at a time.
    /// No CPU rasterization or silent fallback occurs in this function.
    pub fn render(&mut self, scene: &GpuScene) -> Result<RenderedFrame, String> {
        self.check_errors()?;
        let started = Instant::now();
        self.curve_upload_bytes.set(0);
        self.uniform_upload_bytes.set(0);
        self.instance_upload_bytes.set(0);
        if scene.version != 7 {
            return Err("Unsupported GPU command version".into());
        }
        let (frame, output, width, height) = self.compose(scene)?;
        let passes = frame.stats().passes;
        let encode_ms = started.elapsed().as_secs_f64() * 1000.;
        let wait_started = Instant::now();
        let readback = frame.readback(
            output,
            width,
            height,
            scene.presentation.as_ref().is_some_and(|preview| {
                scene.color_management.is_none() && (scene.float_compositing || preview.scale < 1.)
            }),
        );
        self.check_errors()?;
        let mut result = readback?;
        result.render_ms = started.elapsed().as_secs_f64() * 1000.;
        result.encode_ms = encode_ms;
        result.readback_ms = wait_started.elapsed().as_secs_f64() * 1000.;
        self.last_passes.set(passes);
        if std::env::var_os("DESIGN_GPU_UPLOAD_TRACE").is_some() {
            eprintln!(
                "gpu_upload curve_bytes={} uniform_bytes={} instance_bytes={} encode_ms={encode_ms:.3} readback_ms={:.3} submissions={} draws={}",
                self.curve_upload_bytes.get(),
                self.uniform_upload_bytes.get(),
                self.instance_upload_bytes.get(),
                result.readback_ms,
                result.submissions,
                result.draw_calls,
            );
        }
        Ok(result)
    }

    /// Compose a scene into a live surface without reading it back. Used by the
    /// tile cache, which copies sub-rects out of the composited extent before
    /// presenting. Accepts the cropped command version 8 in addition to 7;
    /// the uncropped public [`Self::render`] keeps rejecting version 8.
    pub(crate) fn compose<'a>(
        &'a mut self,
        scene: &GpuScene,
    ) -> Result<(Frame<'a>, Surface, u32, u32), String> {
        let limit = futureox_design_kernel::capacity::gpu_commands_limit();
        self.compose_with_command_limit(scene, limit, 0)
    }

    pub(crate) fn compose_with_command_limit<'a>(
        &'a mut self,
        scene: &GpuScene,
        command_limit: usize,
        reserved_bytes: u64,
    ) -> Result<(Frame<'a>, Surface, u32, u32), String> {
        self.check_errors()?;
        if scene.version != 7 && scene.version != 8 {
            return Err("Unsupported GPU command version".into());
        }
        if scene.nodes.len() > futureox_design_kernel::capacity::gpu_scene_nodes_limit()
            || scene.curves.len() > MAX_SCENE_CURVE_WORDS
        {
            return Err(SCENE_WORK_BUDGET_ERROR.into());
        }
        let domain = ImageDomain {
            color: scene.color_management,
            floating: scene.float_compositing,
        };
        if self.image_domain != Some(domain) {
            self.clear_image_cache();
            self.image_domain = Some(domain);
        }
        let mips = self.image_mips;
        let atlas = self.image_atlas;
        let mut decoder = self.images.borrow_mut();
        decoder.set_color_settings(scene.color_management);
        let mut frame = Frame::new(
            self,
            &scene.curves,
            scene.color_management,
            scene.float_compositing,
            scene.software_raster,
        );
        frame.bytes += reserved_bytes;
        // Only the host-owned IOSurface assembly path reserves an output
        // canvas. Exact readback, software rendering and exports stay serial.
        frame.motion_crop = cfg!(target_os = "macos") && reserved_bytes > 0
            && std::env::var("CORE_NATIVE_NAVIGATION").as_deref() == Ok("1");
        frame.command_limit =
            command_limit.min(futureox_design_kernel::capacity::gpu_commands_limit());
        frame.software_straight_resolved =
            scene.software_raster && scene.resolve.is_some() && scene.presentation.is_none();
        let (output, width, height) =
            crate::compositor::render(&mut frame, scene, &mut decoder, mips, atlas)?;
        frame.flush_all_pending();
        Ok((frame, output, width, height))
    }
}
