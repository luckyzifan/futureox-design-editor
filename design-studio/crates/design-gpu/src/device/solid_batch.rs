//! Windows compiles only the solid batch variants a byte frame uses.
//! The four-target FXC program alone can take seconds. Float draws never
//! use these pipelines, even when they contain solid paint operations.
use super::{
    NativeGpu, OnceCell, VectorPipelineOptions, create_planes_entry, create_vector_pipeline,
};

#[derive(Clone, Copy)]
pub(super) enum Kind {
    Paint,
    Over,
    Planes,
}

pub(super) struct Programs {
    module: wgpu::ShaderModule,
    layout: wgpu::PipelineLayout,
    pipelines: [OnceCell<wgpu::RenderPipeline>; 3],
}

impl Programs {
    pub(super) fn new(
        device: &wgpu::Device,
        module: wgpu::ShaderModule,
        layout: wgpu::PipelineLayout,
        cache: Option<&wgpu::PipelineCache>,
    ) -> Self {
        let programs = Self {
            module,
            layout,
            pipelines: std::array::from_fn(|_| OnceCell::new()),
        };
        if !cfg!(windows) {
            for kind in [Kind::Paint, Kind::Over, Kind::Planes] {
                programs.pipelines[kind as usize]
                    .get_or_init(|| programs.build(device, kind, cache));
            }
        }
        programs
    }

    fn build(
        &self,
        device: &wgpu::Device,
        kind: Kind,
        cache: Option<&wgpu::PipelineCache>,
    ) -> wgpu::RenderPipeline {
        if matches!(kind, Kind::Planes) {
            return create_planes_entry(
                device,
                (&self.module, None),
                &self.layout,
                "solidQuad",
                "solidPlanesFragment",
                true,
                None,
                cache,
            );
        }
        create_vector_pipeline(
            device,
            &self.module,
            &self.layout,
            VectorPipelineOptions {
                solid: true,
                over: matches!(kind, Kind::Over),
                format: wgpu::TextureFormat::Rgba8Unorm,
                area: false,
                exact_mode: None,
                cache,
            },
        )
    }
}

impl NativeGpu {
    pub(super) fn solid_pipeline(&self, kind: Kind) -> Result<&wgpu::RenderPipeline, String> {
        let slot = &self.solids.pipelines[kind as usize];
        if let Some(pipeline) = slot.get() {
            return Ok(pipeline);
        }
        let started = self.begin_lazy_compile()?;
        let pipeline = self.solids.build(&self.device, kind, self.pso_handle());
        let label = match kind {
            Kind::Paint => "solid_paint",
            Kind::Over => "solid_over",
            Kind::Planes => "solid_planes",
        };
        self.finish_lazy_compile(label, started);
        self.check_errors()?;
        Ok(slot.get_or_init(|| pipeline))
    }
}
