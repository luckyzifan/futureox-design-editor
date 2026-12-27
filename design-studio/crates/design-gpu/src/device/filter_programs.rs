//! Defer filter modules and the sliding box pipeline on Windows DX12
//! and integrated Vulkan. Keep eager validation on other targets.
use super::{NativeGpu, OnceCell};

pub(super) const SLIDE_SOURCE: &str =
    include_str!("../../../design-gpu-packet/shaders/slide-blur.wgsl");

pub(super) enum Filter {
    Source(String),
    Ready(wgpu::ShaderModule),
}

impl Filter {
    pub(super) fn new(device: &wgpu::Device, source: String, defer: bool) -> Self {
        if defer {
            Self::Source(source)
        } else {
            Self::Ready(Self::compile(device, &source))
        }
    }

    fn compile(device: &wgpu::Device, source: &str) -> wgpu::ShaderModule {
        device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Exact rational filter program"),
            source: wgpu::ShaderSource::Wgsl(source.into()),
        })
    }

    pub(super) fn module(&self, device: &wgpu::Device) -> wgpu::ShaderModule {
        match self {
            Self::Source(source) => Self::compile(device, source),
            Self::Ready(module) => module.clone(),
        }
    }
}

pub(super) struct Slides {
    pub scanline: wgpu::ComputePipeline,
    pub tiled: Option<[wgpu::ComputePipeline; 2]>,
}

impl Slides {
    pub(super) fn new(
        device: &wgpu::Device,
        layout: &wgpu::BindGroupLayout,
        cache: Option<&wgpu::PipelineCache>,
        defer: bool,
    ) -> OnceCell<Self> {
        let slot = OnceCell::new();
        if !defer {
            slot.get_or_init(|| Self::build(device, layout, cache));
        }
        slot
    }

    fn build(
        device: &wgpu::Device,
        layout: &wgpu::BindGroupLayout,
        cache: Option<&wgpu::PipelineCache>,
    ) -> Self {
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Integer sliding box blur"),
            source: wgpu::ShaderSource::Wgsl(SLIDE_SOURCE.into()),
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Sliding box"),
            bind_group_layouts: &[Some(layout)],
            immediate_size: 0,
        });
        let pipeline = |label, entry_point| {
            device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some(label),
                layout: Some(&pipeline_layout),
                module: &module,
                entry_point: Some(entry_point),
                compilation_options: Default::default(),
                cache,
            })
        };
        // FXC can exhaust its deadline on the tiled variants. The scanline
        // kernel supports every radius with the same integer taps and mean.
        Self {
            scanline: pipeline("Sliding box", "slideBox"),
            tiled: (!cfg!(windows)).then(|| {
                [
                    pipeline("Sliding box 16x16 shared", "slideBoxTiled"),
                    pipeline("Sliding box 16x16 prefix", "slideBoxTiledPrefix"),
                ]
            }),
        }
    }
}

impl NativeGpu {
    pub(super) fn build_float_filter(&self) -> (wgpu::RenderPipeline, bool) {
        use super::{FLOAT_PAINT_OPTIONS, VectorPipelineOptions, vector_pipeline_stages};
        let module = self.float_filter_module.module(&self.device);
        let (fragment, disk_entry) = self.filter_fragment();
        let pipeline = vector_pipeline_stages(
            &self.device,
            &module,
            fragment.as_ref(),
            &self.float_filter_layout,
            VectorPipelineOptions {
                cache: self.pso_handle(),
                ..FLOAT_PAINT_OPTIONS
            },
        );
        (pipeline, disk_entry)
    }

    pub(super) fn float_filter_pipeline(&self) -> Result<&wgpu::RenderPipeline, String> {
        if let Some(pipeline) = self.float_filter.get() {
            return Ok(pipeline);
        }
        let started = self.begin_lazy_compile()?;
        let (pipeline, _) = self.build_float_filter();
        self.finish_lazy_compile("float_filter", started);
        self.check_errors()?;
        Ok(self.float_filter.get_or_init(|| pipeline))
    }

    pub(super) fn slide_pipelines(&self) -> Result<&Slides, String> {
        if let Some(pipelines) = self.slides.get() {
            return Ok(pipelines);
        }
        let started = self.begin_lazy_compile()?;
        let pipelines = Slides::build(&self.device, &self.slide_layout, self.pso_handle());
        self.finish_lazy_compile("slide_box", started);
        self.check_errors()?;
        Ok(self.slides.get_or_init(|| pipelines))
    }
}

#[cfg(all(windows, test))]
#[tokio::test]
#[ignore = "requires a physical Windows adapter with DX12 and Vulkan"]
async fn filters_cache_success_only_and_wrap_the_uniform_arena() {
    use super::{Frame, UNIFORM_BYTES};
    use futureox_design_kernel::math::Rect;
    let preference = std::env::var("CORE_GPU_PREFERENCE").unwrap();
    for api in [wgpu::Backends::VULKAN, wgpu::Backends::DX12] {
        let mut gpu = NativeGpu::new(api).await.unwrap();
        assert_eq!(
            gpu.description.device_type.to_lowercase(),
            format!("{preference}gpu")
        );
        let deferred = api == wgpu::Backends::DX12 || preference == "integrated";
        assert_eq!(gpu.slides.get().is_none(), deferred);
        assert_eq!(
            matches!(gpu.float_filter_module, Filter::Source(_)),
            deferred
        );
        gpu.compile_budget = Some(std::time::Duration::ZERO);
        assert_eq!(gpu.slide_pipelines().is_err(), deferred);
        assert!(gpu.float_filter_pipeline().is_err());
        assert_eq!(gpu.slides.get().is_none(), deferred);
        assert!(gpu.float_filter.get().is_none());
        gpu.compile_budget = None;
        let rect = Rect::new(0, 0, 11, 9);
        let pixels = [17, 47, 110, 255].repeat((rect.w * rect.h) as usize);
        {
            let mut frame = Frame::new(&gpu, &[], None, false, false);
            let mut current = frame.upload(rect, &pixels).unwrap();
            assert_eq!(frame.uniform.as_ref().unwrap().size(), 128 * 1024);
            for i in 0..=UNIFORM_BYTES / 1024 {
                let next = frame
                    .slide_uniform_box(current, rect, 2., (i % 2) as f32, true)
                    .unwrap();
                frame.release(&[current]);
                current = next;
            }
            assert!(frame.submissions > 0);
            assert_eq!(frame.read_surface_rect(current, rect).unwrap(), pixels);
        }
        assert!(gpu.float_filter.get().is_none());
        gpu.float_filter_pipeline().unwrap();
        gpu.compile_budget = Some(std::time::Duration::ZERO);
        assert!(gpu.slide_pipelines().unwrap().tiled.is_none());
        gpu.float_filter_pipeline().unwrap();
        gpu.check_errors().unwrap();
    }
}
