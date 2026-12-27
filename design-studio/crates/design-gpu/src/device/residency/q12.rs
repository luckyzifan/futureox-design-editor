//! Queue-local byte preview. An in-process consumer can submit work on
//! this texture without mapping a staging buffer or crossing a process.
use super::super::{Frame, NativeGpu, Surface};
use futureox_design_kernel::gpu::GpuScene;

fn enabled() -> bool {
    std::env::var("FUTUREOX_WINDOWS_RESIDENT_Q12").as_deref() == Ok("1")
}

impl NativeGpu {
    /// Consume one minified, straight RGBA8 preview on the same queue.
    /// Submit the consumer's work in the callback, before the frame can
    /// release the texture to the pool. No CPU readback is performed here.
    pub fn with_windows_q12_preview<T>(
        &mut self,
        scene: &GpuScene,
        consume: impl FnOnce(&wgpu::Device, &wgpu::Queue, &wgpu::Texture) -> Result<T, String>,
    ) -> Result<T, String> {
        if !enabled()
            || scene.version != 7
            || scene.float_compositing
            || scene.color_management.is_some()
            || !scene
                .presentation
                .as_ref()
                .is_some_and(|p| p.scale > 0. && p.scale < 1.)
        {
            return Err("Windows resident preview requires an enabled minified byte scene".into());
        }
        self.check_public_errors()?;
        self.curve_upload_bytes.set(0);
        self.uniform_upload_bytes.set(0);
        self.instance_upload_bytes.set(0);
        let (mut frame, output, _, _) = self.compose(scene)?;
        let target = frame.resident_q12(output)?;
        frame.submit();
        frame.gpu.check_errors()?;
        let result = consume(
            &frame.gpu.device,
            &frame.gpu.queue,
            &frame.textures[target.id].texture,
        );
        let passes = frame.stats().passes;
        drop(frame);
        self.check_public_errors()?;
        self.last_passes.set(passes);
        result
    }
}

impl Frame<'_> {
    pub(crate) fn resident_q12(&mut self, source: Surface) -> Result<Surface, String> {
        let gpu = self.gpu;
        if !enabled()
            || self.floating
            || self.color.is_some()
            || self.software_straight_resolved
            || self.textures[source.id].floating
            || gpu.timings.is_some()
            || gpu.compile_budget.is_some()
            || std::env::var("FUTUREOX_CUDA_PREVIEW").as_deref() == Ok("1")
            || matches!(
                std::env::var("FUTUREOX_DX12_Q12_PREVIEW").as_deref(),
                Ok("1" | "graphics")
            )
        {
            return Err("Incompatible Windows resident preview policy".into());
        }
        let bytes = u64::from(source.rect.w) * u64::from(source.rect.h) * 4;
        if bytes == 0
            || bytes > 16 << 20
            || gpu.texture_pool_limit() == 0
            || gpu.ledger.would_exceed(bytes)
        {
            return Err("Windows resident preview exceeds working budget".into());
        }
        self.flush_all_pending();
        let target = self.acquire(source.rect)?;
        let device = &gpu.device;
        let pipeline = gpu.residency.preview_pipeline.get_or_init(|| {
            let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("Windows resident Q12"),
                source: wgpu::ShaderSource::Wgsl(include_str!("q12.wgsl").into()),
            });
            device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some("Windows resident Q12"),
                layout: None,
                module: &module,
                entry_point: Some("resolve"),
                compilation_options: Default::default(),
                cache: gpu.pso_handle(),
            })
        });
        gpu.check_errors()?;
        let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&self.textures[source.id].view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&self.textures[target.id].view),
                },
            ],
        });
        let mut pass = self
            .encoder
            .as_mut()
            .unwrap()
            .begin_compute_pass(&Default::default());
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &bind, &[]);
        pass.dispatch_workgroups(source.rect.w.div_ceil(8), source.rect.h.div_ceil(8), 1);
        self.passes += 1;
        Ok(target)
    }
}

#[cfg(test)]
#[test]
fn resident_shader_is_valid() {
    let module = naga::front::wgsl::parse_str(include_str!("q12.wgsl")).unwrap();
    naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::all(),
    )
    .validate(&module)
    .unwrap();
}

#[cfg(test)]
#[tokio::test]
#[ignore = "Windows DX12/Vulkan hardware with FUTUREOX_WINDOWS_RESIDENT_Q12=1"]
async fn resident_q12_reuses_pipeline_and_preserves_all_pairs() {
    use super::super::Rect;
    assert!(enabled());
    let (w, h) = (1025, 257);
    let rect = Rect::new(-5, 11, w, h);
    let input: Vec<_> = (0..w * h)
        .flat_map(|i| [i as u8, !(i as u8), (i * 73) as u8, (i >> 8) as u8])
        .collect();
    let expected = futureox_design_native_accel::preview_q12::resolve_owned(input.clone()).unwrap();
    for api in [wgpu::Backends::DX12, wgpu::Backends::VULKAN] {
        let mut gpu = NativeGpu::new(api).await.unwrap();
        let expected_type = match std::env::var("CORE_GPU_PREFERENCE").unwrap().as_str() {
            "discrete" => "DiscreteGpu",
            "integrated" => "IntegratedGpu",
            _ => panic!(),
        };
        assert_eq!(gpu.description().device_type, expected_type);
        let before = gpu.ledger.usage().total_bytes();
        let mut times = [vec![], vec![]];
        for path in [0, 1, 0, 1, 1, 0, 1, 0, 0, 1] {
            let mut frame = Frame::new(&gpu, &[], None, false, false);
            let surface = frame.acquire(rect).unwrap();
            gpu.queue.write_texture(
                frame.textures[surface.id].texture.as_image_copy(),
                &input,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(w * 4),
                    rows_per_image: Some(h),
                },
                wgpu::Extent3d {
                    width: w,
                    height: h,
                    depth_or_array_layers: 1,
                },
            );
            assert!(
                frame
                    .windows_readback(surface, rect, false)
                    .unwrap()
                    .is_none()
            );
            let start = std::time::Instant::now();
            let result = if path == 0 {
                futureox_design_native_accel::preview_q12::resolve_owned(
                    frame.read_surface_rect(surface, rect).unwrap(),
                )
                .unwrap()
            } else {
                frame
                    .windows_readback(surface, rect, true)
                    .unwrap()
                    .unwrap()
                    .0
            };
            times[path].push(start.elapsed().as_micros());
            assert!(result == expected);
            gpu.check_errors().unwrap();
        }
        eprintln!("resident {api:?} {expected_type} us {times:?}");
        assert!(gpu.residency.preview_pipeline.get().is_some());
        assert_eq!(before, gpu.ledger.usage().total_bytes());
        verify_surface_consumer(&mut gpu);
    }
}

#[cfg(test)]
fn verify_surface_consumer(gpu: &mut NativeGpu) {
    use futureox_design_kernel::{Engine, preview::Presentation};
    use serde_json::json;
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({
                "schemaVersion":1,"id":"preview","name":"preview",
                "pages":[{"id":"p","name":"p","background":"#ffffff","children":["r"]}],
                "nodes":{"r":{"id":"r","kind":"rectangle","width":16,"height":16,
                    "fills":[{"kind":"solid","color":"#cc6633"}]}}
            })
            .to_string(),
        )
        .unwrap();
    let options = serde_json::from_value(json!({"pageId":"p","width":16,"height":16,
        "rasterProfile":"figma","view":{"x":0,"y":0,"zoom":1}}))
    .unwrap();
    let mut scene = engine.compile_gpu(&options).unwrap();
    scene.presentation = None;
    assert!(
        gpu.with_windows_q12_preview::<()>(&scene, |_, _, _| panic!())
            .is_err()
    );
    scene.presentation = Some(Presentation {
        width: 8,
        height: 8,
        offset_x: 0.,
        offset_y: 0.,
        scale: 0.5,
        software_color_coverage: false,
    });
    let dimensions = gpu
        .with_windows_q12_preview(&scene, |device, queue, texture| {
            assert_eq!(texture.format(), wgpu::TextureFormat::Rgba8Unorm);
            let target = device.create_texture(&wgpu::TextureDescriptor {
                label: None,
                size: texture.size(),
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: texture.format(),
                usage: wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            let mut encoder = device.create_command_encoder(&Default::default());
            encoder.copy_texture_to_texture(
                texture.as_image_copy(),
                target.as_image_copy(),
                texture.size(),
            );
            queue.submit([encoder.finish()]);
            Ok((texture.width(), texture.height()))
        })
        .unwrap();
    assert_eq!(dimensions, (8, 8));
}
