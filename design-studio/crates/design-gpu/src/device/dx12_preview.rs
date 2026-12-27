//! Direct DX12 preview resolve. The default path, ordinary byte display,
//! software rasterization, float output and exports keep their own policies.
use super::super::{Frame, Rect, Surface, readback_pool};
use futureox_design_kernel::memory::GpuMemoryCategory;
use futureox_design_native_accel::windows_pipeline::{PREVIEW_LIMIT, Q12Pipeline};

impl super::super::pso_cache::Dx12Artifacts {
    fn preview_pipeline(&self, device: &wgpu::Device) -> Result<&Q12Pipeline, String> {
        if let Some((pipeline, _)) = self.preview.get() {
            return Ok(pipeline);
        }
        let compiled = self.compiler.q12_pipeline(
            device,
            |key| self.disk.load(key).ok().flatten(),
            |key, bytes| {
                let _ = self.disk.store(key, bytes);
            },
        )?;
        Ok(&self.preview.get_or_init(|| compiled).0)
    }
}

impl Frame<'_> {
    pub(in super::super) fn dx12_preview(
        &mut self,
        output: Surface,
        region: Rect,
    ) -> Result<Vec<u8>, String> {
        let gpu = self.gpu;
        let cache = gpu
            .dx12_artifacts
            .as_ref()
            .ok_or("DX12 preview requires host pipeline caching")?;
        if gpu.compile_budget.is_some()
            || gpu.timings.is_some()
            || std::env::var("FUTUREOX_CUDA_PREVIEW").as_deref() == Ok("1")
        {
            return Err("Incompatible DX12 preview policy".into());
        }
        let stride = readback_pool::readback_stride(region.w, 4);
        let bytes = u64::from(stride) * u64::from(region.h);
        if region.empty()
            || region != output.rect.intersect(region)
            || region.x != output.rect.x
            || region.y != output.rect.y
            || bytes > PREVIEW_LIMIT.min(gpu.staging_band_limit(stride))
            || gpu.texture_pool_limit() == 0
            || gpu.ledger.would_exceed(bytes * 2)
        {
            return Err("DX12 preview exceeds readback budget".into());
        }
        let pipeline = cache.preview_pipeline(&gpu.device)?;
        self.submit();
        gpu.check_errors()?;
        let batch = gpu.begin_readback(&[region], 4)?;
        let extent = wgpu::Extent3d {
            width: region.w,
            height: region.h,
            depth_or_array_layers: 1,
        };
        // Guarding the private UAV separately leaves the staging pool's
        // existing allocation and mapping lifecycle intact.
        gpu.ledger.alloc(GpuMemoryCategory::Buffer, bytes);
        let result = (|| -> Result<Vec<u8>, String> {
            pipeline.submit(
                &gpu.device,
                &gpu.queue,
                &self.textures[output.id].texture,
                extent,
                batch.staging.buffer(),
            )?;
            self.submissions += 2;
            let mapped = gpu.map_readback(&batch)?;
            gpu.check_errors()?;
            mapped.slot(0)
        })();
        gpu.ledger.free(GpuMemoryCategory::Buffer, bytes);
        result
    }
}

#[cfg(test)]
#[tokio::test]
#[ignore = "private empty cache, FXC sidecar and real Windows DX12 hardware"]
async fn native_q12_cache_resolves_and_recovers() {
    use super::super::NativeGpu;
    assert!(matches!(
        std::env::var("FUTUREOX_DX12_Q12_PREVIEW").as_deref(),
        Ok("1" | "graphics")
    ));
    let (width, height) = (1025, 257);
    let rect = Rect::new(-3, 11, width, height);
    let input: Vec<_> = (0..width * height)
        .flat_map(|i| [i as u8, !(i as u8), (i * 73) as u8, (i >> 8) as u8])
        .collect();
    let expected = futureox_design_native_accel::preview_q12::resolve_owned(input.clone()).unwrap();
    let gpu = NativeGpu::new_for_render_process(wgpu::Backends::DX12)
        .await
        .unwrap();
    eprintln!("DX12 {:?}", gpu.description().device_type);
    let cache = gpu.dx12_artifacts.as_ref().unwrap();
    let mut frame = Frame::new(&gpu, &[], None, false, false);
    let surface = frame.acquire(rect).unwrap();
    gpu.queue.write_texture(
        frame.textures[surface.id].texture.as_image_copy(),
        &input,
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(width * 4),
            rows_per_image: Some(height),
        },
        wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
    );
    assert!(
        frame
            .windows_readback(surface, rect, false)
            .unwrap()
            .is_none()
    );
    let before = gpu.ledger.usage().total_bytes();
    for _ in 0..2 {
        let (bytes, linear) = frame
            .windows_readback(surface, rect, true)
            .unwrap()
            .unwrap();
        assert!(linear.is_none() && bytes == expected);
        assert_eq!(before, gpu.ledger.usage().total_bytes());
    }
    let hit = cache.preview.get().unwrap().1;
    eprintln!("native PSO hit {hit}");
    let mut times = [Vec::new(), Vec::new()];
    for path in [0, 1, 1, 0, 1, 0, 0, 1] {
        let start = std::time::Instant::now();
        let bytes = if path == 0 {
            let raw = frame.read_surface_rect(surface, rect).unwrap();
            futureox_design_native_accel::preview_q12::resolve_owned(raw).unwrap()
        } else {
            frame.dx12_preview(surface, rect).unwrap()
        };
        times[path].push(start.elapsed().as_micros());
        assert!(bytes == expected);
    }
    eprintln!("q12-preview us {times:?}");
    assert_eq!(
        hit,
        std::env::var("FUTUREOX_TEST_PSO_HIT").as_deref() == Ok("1")
    );
    gpu.check_errors().unwrap();
}
