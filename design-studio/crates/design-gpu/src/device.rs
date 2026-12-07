use futureox_design_kernel::{
    gpu::{BYTE_VECTOR_SHADER, GpuScene, SOLID_BATCH_SHADER, VECTOR_SHADER, exact_filter_shader},
    math::Rect,
    memory::{GpuMemoryCategory, GpuMemoryLedger},
};
use serde::Serialize;
use std::{cell::OnceCell, collections::HashMap};
use std::{
    num::NonZeroU64,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const UNIFORM_BYTES: u64 = 4 * 1024 * 1024;
pub(crate) const MAX_COMMANDS: usize = 262_144;
pub(crate) const MAX_SCENE_NODES: usize = 20_000;
pub(crate) const MAX_SCENE_CURVE_WORDS: usize = 2_000_000;
pub(crate) const SCENE_WORK_BUDGET_ERROR: &str = "GPU scene work budget exceeded";
const MAX_SURFACES: u64 = 256 * 1024 * 1024;
const MAX_INSTANCES: usize = 20_000 * 20;
/// Live staging budget for one batched readback. A group of dirty tiles
/// allocates at most this many blob bytes; a larger run is split into
/// successive groups instead of growing host memory with the viewport.
pub(crate) const MAX_READBACK_BATCH_BYTES: u64 = 32 * 1024 * 1024;
// Bound native command-buffer work independently of uniform memory. Mobile
// and Metal watchdogs must not receive a frame's thousands of layer passes as
// one uninterrupted submission. Ordered queue submissions preserve sampling.
const COMMANDS_PER_SUBMISSION: usize = 128;
// Native mode values are internal command codes. Mode 98 is the largest
// currently emitted by the compositor (Sketch layer Gaussian).
const MAX_FLOAT_PAINT_MODE: usize = 98;

#[derive(Serialize, Debug)]
pub struct AdapterDescription {
    pub name: String,
    pub backend: String,
    pub device_type: String,
}
#[derive(Serialize, Debug)]
pub struct RenderedFrame {
    pub width: u32,
    pub height: u32,
    #[serde(skip)]
    pub rgba: Vec<u8>,
    /// Premultiplied extended linear sRGB, present for managed scenes.
    #[serde(skip)]
    pub linear: Option<Vec<f32>>,
    pub draw_calls: usize,
    pub submissions: usize,
    pub peak_texture_bytes: u64,
    pub render_ms: f64,
    pub encode_ms: f64,
    pub readback_ms: f64,
}
pub struct NativeGpu {
    device: wgpu::Device,
    queue: wgpu::Queue,
    layout: wgpu::BindGroupLayout,
    solid_layout: wgpu::BindGroupLayout,
    float_paint: FloatPaintPipelines,
    float_filter_module: wgpu::ShaderModule,
    float_filter_layout: wgpu::PipelineLayout,
    float_filter: OnceCell<wgpu::RenderPipeline>,
    byte_motion: wgpu::RenderPipeline,
    byte_zoom: wgpu::RenderPipeline,
    area: wgpu::RenderPipeline,
    byte_area: wgpu::RenderPipeline,
    paint: wgpu::RenderPipeline,
    over: wgpu::RenderPipeline,
    solid: wgpu::RenderPipeline,
    solid_over: wgpu::RenderPipeline,
    /// One solid batch writing all four coherent sample planes as MRT targets.
    solid_planes: wgpu::RenderPipeline,
    /// Identical seed content for all four coherent sample planes in one pass.
    planes_paint: wgpu::RenderPipeline,
    slide_layout: wgpu::BindGroupLayout,
    slide_box: wgpu::ComputePipeline,
    errors: Arc<Mutex<Vec<String>>>,
    description: AdapterDescription,
    /// Persistent CPU-side asset decoder so repeated compositions reuse
    /// decoded assets (and materialized mip levels) instead of re-decoding
    /// every frame. Color-settings changes clear it inside `Images`. Behind a
    /// `RefCell` because the frame keeps a shared borrow of the device.
    images: std::cell::RefCell<futureox_design_kernel::paint::Images>,
    image_mips: bool,
    image_atlas: bool,
    /// Device-resident decoded images, the safe-wgpu equivalent of Sketch's
    /// IOSurface-backed asset residency: an unchanged image keeps its GPU
    /// texture across compositions instead of paying a CPU→GPU upload every
    /// frame. Bounded by PERSISTENT_IMAGE_BYTES with LRU eviction; entries
    /// the current compose samples are pinned.
    image_textures: std::cell::RefCell<HashMap<String, ResidentImage>>,
    image_texture_bytes: std::cell::Cell<u64>,
    image_generation: std::cell::Cell<u64>,
    image_domain: Option<ImageDomain>,
    ledger: GpuMemoryLedger,
    /// Render-pass count of the last public [`Self::render`], for draw/pass
    /// evidence in hardware tests and benchmarks.
    last_passes: std::cell::Cell<usize>,
    /// Diagnostic switch for the sampled-interval-program instances. Off
    /// keeps the historical whole-pixel rectangle batch, so byte-parity gates
    /// can render the same scene with the widened batch disabled.
    instanced_area_batch: std::cell::Cell<bool>,
    pooled_frame_buffers: std::cell::RefCell<Option<(wgpu::Buffer, wgpu::Buffer, Vec<u8>)>>,
    /// Analytic segments kept across composes. Pan and drag reuse the same
    /// storage allocation; only words whose IEEE bits changed are written.
    resident_curves: std::cell::RefCell<Option<ResidentWords>>,
    /// Last bytes visible to subsequent draws in the pooled uniform and
    /// instance buffers. A later submission writes the differing span.
    uniform_mirror: std::cell::RefCell<Vec<u8>>,
    instance_mirror: std::cell::RefCell<Vec<u32>>,
    curve_upload_bytes: std::cell::Cell<usize>,
    uniform_upload_bytes: std::cell::Cell<usize>,
    instance_upload_bytes: std::cell::Cell<usize>,
}

struct ResidentWords {
    buffer: wgpu::Buffer,
    capacity: usize,
    words: Vec<u32>,
}

enum FloatPaintPipelines {
    Generic(wgpu::RenderPipeline),
    Metal {
        module: wgpu::ShaderModule,
        layout: wgpu::PipelineLayout,
        by_mode: Box<[OnceCell<wgpu::RenderPipeline>; MAX_FLOAT_PAINT_MODE + 1]>,
    },
}

fn float_paint_mode(raw: f32) -> Result<usize, String> {
    let mode = raw as usize;
    if mode > MAX_FLOAT_PAINT_MODE || raw != mode as f32 {
        return Err("Unsupported native float compositor mode".into());
    }
    Ok(mode)
}

struct VectorPipelineOptions {
    solid: bool,
    over: bool,
    format: wgpu::TextureFormat,
    area: bool,
    exact_mode: Option<f64>,
}

const FLOAT_PAINT_OPTIONS: VectorPipelineOptions = VectorPipelineOptions {
    solid: false,
    over: false,
    format: wgpu::TextureFormat::Rgba32Float,
    area: false,
    exact_mode: None,
};

fn create_vector_pipeline(
    device: &wgpu::Device,
    module: &wgpu::ShaderModule,
    layout: &wgpu::PipelineLayout,
    options: VectorPipelineOptions,
) -> wgpu::RenderPipeline {
    let VectorPipelineOptions {
        solid,
        over,
        format,
        area,
        exact_mode,
    } = options;
    let constants = exact_mode.map(|mode| [("COMPOSITOR_MODE", mode)]);
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(if solid {
            "Vector solid batch"
        } else {
            "Vector compositor"
        }),
        layout: Some(layout),
        vertex: wgpu::VertexState {
            module,
            entry_point: Some(if area {
                "areaQuad"
            } else if solid {
                "solidQuad"
            } else {
                "quad"
            }),
            compilation_options: Default::default(),
            buffers: &[],
        },
        fragment: Some(wgpu::FragmentState {
            module,
            entry_point: Some(if area {
                "areaFragment"
            } else if solid {
                "solidFragment"
            } else {
                "fragment"
            }),
            compilation_options: wgpu::PipelineCompilationOptions {
                constants: constants.as_ref().map_or(&[], |c| c.as_slice()),
                ..Default::default()
            },
            targets: &[Some(wgpu::ColorTargetState {
                format,
                blend: over.then_some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        primitive: Default::default(),
        depth_stencil: None,
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    })
}

/// Four coherent sample planes as one MRT render target set. The batch variant
/// uses the same premultiplied source-over blend as the byte solid batch, so a
/// zero source keeps the destination exactly (the MRT equivalent of discard)
/// and a colour source blends identically to the single-target pass it
/// replaces. The seed variant overwrites all planes with the identical
/// background content the four single-target clears used to write.
fn create_planes_pipeline(
    device: &wgpu::Device,
    module: &wgpu::ShaderModule,
    layout: &wgpu::PipelineLayout,
    batch: bool,
) -> wgpu::RenderPipeline {
    let target = wgpu::ColorTargetState {
        format: wgpu::TextureFormat::Rgba8Unorm,
        blend: batch.then_some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
        write_mask: wgpu::ColorWrites::ALL,
    };
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(if batch {
            "Vector solid sample planes"
        } else {
            "Vector sample plane seeds"
        }),
        layout: Some(layout),
        vertex: wgpu::VertexState {
            module,
            entry_point: Some(if batch { "solidQuad" } else { "quad" }),
            compilation_options: Default::default(),
            buffers: &[],
        },
        fragment: Some(wgpu::FragmentState {
            module,
            entry_point: Some(if batch {
                "solidPlanesFragment"
            } else {
                "fragmentPlanes"
            }),
            compilation_options: Default::default(),
            targets: &[
                Some(target.clone()),
                Some(target.clone()),
                Some(target.clone()),
                Some(target),
            ],
        }),
        primitive: Default::default(),
        depth_stencil: None,
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    })
}

/// One device-resident decoded image: GPU handles, extent, float flag and the
/// last compose generation that sampled it (LRU pinning).
struct ResidentImage {
    texture: wgpu::Texture,
    view: wgpu::TextureView,
    width: u32,
    height: u32,
    floating: bool,
    last_used: u64,
}

/// Image texels are a function of both the working color settings and the
/// storage domain. A URI alone cannot identify those derived pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
struct ImageDomain {
    color: Option<futureox_design_kernel::color::ColorSettings>,
    floating: bool,
}

/// Cap for device-resident decoded images; they share the frame surface
/// budget conceptually and evict least-recently-used beyond it.
const PERSISTENT_IMAGE_BYTES: u64 = 96 * 1024 * 1024;

/// Rank enumerated adapters by capability for this renderer. The CPU fallback
/// device is never acceptable because these programs exceed its practical
/// compile budget.
fn adapter_rank(device_type: wgpu::DeviceType) -> Option<u8> {
    match device_type {
        wgpu::DeviceType::DiscreteGpu => Some(0),
        wgpu::DeviceType::IntegratedGpu => Some(1),
        wgpu::DeviceType::VirtualGpu => Some(2),
        wgpu::DeviceType::Other => Some(3),
        wgpu::DeviceType::Cpu => None,
    }
}

fn best_adapter(adapters: Vec<wgpu::Adapter>) -> Option<wgpu::Adapter> {
    adapters
        .into_iter()
        .filter_map(|adapter| {
            adapter_rank(adapter.get_info().device_type).map(|rank| (rank, adapter))
        })
        .min_by_key(|(rank, _)| *rank)
        .map(|(_, adapter)| adapter)
}

impl NativeGpu {
    pub async fn new(backends: wgpu::Backends) -> Result<Self, String> {
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        let adapter = {
            #[cfg(windows)]
            {
                // Both DX12 and Vulkan expose the same hardware on Windows, and
                // Vulkan enumerates first. Its vendor compiler needs minutes for
                // these large vector programs, so an auto instance prefers the
                // DX12 adapter; explicit single-backend requests are unaffected.
                let preferred = if backends.contains(wgpu::Backends::DX12) {
                    best_adapter(instance.enumerate_adapters(wgpu::Backends::DX12).await)
                } else {
                    None
                };
                match preferred {
                    Some(adapter) => adapter,
                    None => instance
                        .request_adapter(&wgpu::RequestAdapterOptions {
                            power_preference: wgpu::PowerPreference::HighPerformance,
                            force_fallback_adapter: false,
                            compatible_surface: None,
                            ..Default::default()
                        })
                        .await
                        .map_err(|e| format!("No native GPU adapter: {e}"))?,
                }
            }
            #[cfg(not(windows))]
            {
                instance
                    .request_adapter(&wgpu::RequestAdapterOptions {
                        power_preference: wgpu::PowerPreference::HighPerformance,
                        force_fallback_adapter: false,
                        compatible_surface: None,
                        ..Default::default()
                    })
                    .await
                    .map_err(|e| format!("No native GPU adapter: {e}"))?
            }
        };
        let info = adapter.get_info();
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("Core self-developed vector engine"),
                ..Default::default()
            })
            .await
            .map_err(|e| format!("Native GPU device: {e}"))?;
        let errors = Arc::new(Mutex::new(Vec::new()));
        let sink = errors.clone();
        device.on_uncaptured_error(Arc::new(move |e| {
            if let Ok(mut errors) = sink.lock()
                && errors.len() < 32
            {
                errors.push(e.to_string());
            }
        }));
        let sink = errors.clone();
        device.set_device_lost_callback(move |reason, message| {
            if let Ok(mut errors) = sink.lock()
                && errors.len() < 32
            {
                errors.push(format!("GPU device lost ({reason:?}): {message}"));
            }
        });
        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Shared self-developed vector WGSL"),
            source: wgpu::ShaderSource::Wgsl(VECTOR_SHADER.into()),
        });
        let byte_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Byte-surface vector program"),
            source: wgpu::ShaderSource::Wgsl(BYTE_VECTOR_SHADER.into()),
        });
        let solid_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Instanced solid-batch vector program"),
            source: wgpu::ShaderSource::Wgsl(SOLID_BATCH_SHADER.into()),
        });
        let float_filter_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Exact rational filter program"),
            source: wgpu::ShaderSource::Wgsl(exact_filter_shader().into()),
        });
        let area_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Analytic interval coverage"),
            source: wgpu::ShaderSource::Wgsl(futureox_design_kernel::gpu::area_shader().into()),
        });
        let buffer_entry = |binding, ty, size, visibility| wgpu::BindGroupLayoutEntry {
            binding,
            visibility,
            ty: wgpu::BindingType::Buffer {
                ty,
                has_dynamic_offset: false,
                min_binding_size: NonZeroU64::new(size),
            },
            count: None,
        };
        let mut entries = vec![
            wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: true,
                    min_binding_size: NonZeroU64::new(1024),
                },
                count: None,
            },
            buffer_entry(
                4,
                wgpu::BufferBindingType::Storage { read_only: true },
                16,
                wgpu::ShaderStages::FRAGMENT,
            ),
        ];
        for binding in [1, 2, 3, 5] {
            entries.push(wgpu::BindGroupLayoutEntry {
                binding,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            });
        }
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Vector inputs"),
            entries: &entries,
        });
        let solid_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Ordered solid instances"),
            entries: &[buffer_entry(
                0,
                wgpu::BufferBindingType::Storage { read_only: true },
                80,
                wgpu::ShaderStages::VERTEX_FRAGMENT,
            )],
        });
        let pipeline = |solid: bool, over: bool, format: wgpu::TextureFormat, area: bool, exact_mode: Option<f64>| {
            let module = if area {
                &area_module
            } else if solid {
                &solid_module
            } else if format == wgpu::TextureFormat::Rgba32Float || exact_mode.is_some() {
                &module
            } else {
                &byte_module
            };
            let layouts = if solid {
                vec![Some(&layout), Some(&solid_layout)]
            } else {
                vec![Some(&layout)]
            };
            let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: None,
                bind_group_layouts: &layouts,
                ..Default::default()
            });
            create_vector_pipeline(
                &device,
                module,
                &pipeline_layout,
                VectorPipelineOptions {
                    solid,
                    over,
                    format,
                    area,
                    exact_mode,
                },
            )
        };
        let paint = pipeline(false, false, wgpu::TextureFormat::Rgba8Unorm, false, None);
        let over = pipeline(false, true, wgpu::TextureFormat::Rgba8Unorm, false, None);
        let solid = pipeline(true, false, wgpu::TextureFormat::Rgba8Unorm, false, None);
        let solid_over = pipeline(true, true, wgpu::TextureFormat::Rgba8Unorm, false, None);
        let planes_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Vector solid sample planes"),
            bind_group_layouts: &[Some(&layout), Some(&solid_layout)],
            ..Default::default()
        });
        let solid_planes = create_planes_pipeline(&device, &solid_module, &planes_layout, true);
        let paint_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Vector sample plane seeds"),
            bind_group_layouts: &[Some(&layout)],
            ..Default::default()
        });
        let planes_paint = create_planes_pipeline(&device, &byte_module, &paint_layout, false);
        let float_filter_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Exact rational filter"),
            bind_group_layouts: &[Some(&layout)],
            ..Default::default()
        });
        let float_paint = if info.backend == wgpu::Backend::Metal {
            // Metal emits a fragment variant synchronously. Keep the module
            // and bindings ready, then compile only the passes this frame
            // actually uses instead of the generic all-mode float fragment.
            let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: None,
                bind_group_layouts: &[Some(&layout)],
                ..Default::default()
            });
            FloatPaintPipelines::Metal {
                module: module.clone(),
                layout: pipeline_layout,
                by_mode: Box::new(std::array::from_fn(|_| OnceCell::new())),
            }
        } else {
            FloatPaintPipelines::Generic(pipeline(
                false,
                false,
                wgpu::TextureFormat::Rgba32Float,
                false,
                None,
            ))
        };
        let area = pipeline(false, false, wgpu::TextureFormat::Rgba32Float, true, None);
        // Motion alone needs the full single-round sampler on byte targets.
        let byte_motion = pipeline(false, false, wgpu::TextureFormat::Rgba8Unorm, false, Some(61.));
        let byte_zoom = pipeline(false, false, wgpu::TextureFormat::Rgba8Unorm, false, Some(62.));
        let byte_area = pipeline(false, false, wgpu::TextureFormat::Rgba8Unorm, true, None);
        let slide_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Integer sliding box blur"),
            source: wgpu::ShaderSource::Wgsl(include_str!("../../design-kernel/shaders/slide-blur.wgsl").into()),
        });
        let slide_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Sliding box"),
            entries: &[
                buffer_entry(0, wgpu::BufferBindingType::Uniform, 1024, wgpu::ShaderStages::COMPUTE),
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: false },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::StorageTexture {
                        access: wgpu::StorageTextureAccess::WriteOnly,
                        format: wgpu::TextureFormat::Rgba8Unorm,
                        view_dimension: wgpu::TextureViewDimension::D2,
                    },
                    count: None,
                },
            ],
        });
        let slide_box = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("Sliding box"),
            layout: Some(&device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Sliding box"),
                bind_group_layouts: &[Some(&slide_layout)],
                immediate_size: 0,
            })),
            module: &slide_module,
            entry_point: Some("slideBox"),
            compilation_options: Default::default(),
            cache: None,
        });
        if let Some(error) = scope.pop().await {
            return Err(format!("Native vector pipeline: {error}"));
        }
        Ok(Self {
            device,
            queue,
            layout,
            solid_layout,
            paint,
            over,
            float_paint,
            float_filter_module,
            float_filter_layout,
            float_filter: OnceCell::new(),
            byte_motion,
            byte_zoom,
            area,
            byte_area,
            solid,
            solid_over,
            solid_planes,
            planes_paint,
            slide_layout,
            slide_box,
            errors,
            description: AdapterDescription {
                name: info.name,
                backend: format!("{:?}", info.backend),
                device_type: format!("{:?}", info.device_type),
            },
            images: std::cell::RefCell::new(futureox_design_kernel::paint::Images::default()),
            image_mips: false,
            image_atlas: false,
            image_textures: std::cell::RefCell::new(HashMap::new()),
            image_texture_bytes: std::cell::Cell::new(0),
            image_generation: std::cell::Cell::new(0),
            image_domain: None,
            ledger: GpuMemoryLedger::default(),
            last_passes: std::cell::Cell::new(0),
            instanced_area_batch: std::cell::Cell::new(true),
            pooled_frame_buffers: std::cell::RefCell::new(None),
            resident_curves: std::cell::RefCell::new(None),
            uniform_mirror: std::cell::RefCell::new(Vec::new()),
            instance_mirror: std::cell::RefCell::new(Vec::new()),
            curve_upload_bytes: std::cell::Cell::new(0),
            uniform_upload_bytes: std::cell::Cell::new(0),
            instance_upload_bytes: std::cell::Cell::new(0),
        })
    }
    fn float_filter_pipeline(&self) -> Result<&wgpu::RenderPipeline, String> {
        if let Some(pipeline) = self.float_filter.get() {
            return Ok(pipeline);
        }
        let pipeline = create_vector_pipeline(
            &self.device,
            &self.float_filter_module,
            &self.float_filter_layout,
            FLOAT_PAINT_OPTIONS,
        );
        self.check_errors()?;
        Ok(self.float_filter.get_or_init(|| pipeline))
    }
    fn float_paint_pipeline(&self, raw_mode: f32) -> Result<&wgpu::RenderPipeline, String> {
        match &self.float_paint {
            FloatPaintPipelines::Generic(pipeline) => Ok(pipeline),
            FloatPaintPipelines::Metal {
                module,
                layout,
                by_mode,
            } => {
                let mode = float_paint_mode(raw_mode)?;
                let slot = &by_mode[mode];
                if let Some(pipeline) = slot.get() {
                    return Ok(pipeline);
                }
                let pipeline = create_vector_pipeline(
                    &self.device,
                    module,
                    layout,
                    VectorPipelineOptions {
                        exact_mode: Some(mode as f64),
                        ..FLOAT_PAINT_OPTIONS
                    },
                );
                // Native wgpu reports pipeline creation errors through the
                // existing uncaptured-error callback. Only cache success.
                self.check_errors()?;
                Ok(slot.get_or_init(|| pipeline))
            }
        }
    }

    /// Install a shared ledger (typically `Engine::gpu_memory_ledger()`).
    /// Transfer any existing resident image allocation to the new owner.
    /// The mutable borrow prevents a live Frame from straddling this swap.
    pub fn set_memory_ledger(&mut self, ledger: GpuMemoryLedger) {
        let bytes = self.image_texture_bytes.get();
        if bytes > 0 {
            self.ledger.free(GpuMemoryCategory::Texture, bytes);
            ledger.alloc(GpuMemoryCategory::Texture, bytes);
        }
        self.ledger = ledger;
    }
    /// Drop derived image residency when replacing a document. CPU decoded
    /// images and GPU images share this lifetime boundary; evicting only GPU
    /// textures otherwise leaves obsolete CPU images consuming decode budget.
    pub fn clear_image_cache(&mut self) {
        let bytes = self.image_texture_bytes.replace(0);
        self.image_textures.get_mut().clear();
        self.images.get_mut().clear();
        self.image_generation.set(0);
        self.image_domain = None;
        if bytes > 0 {
            self.ledger.free(GpuMemoryCategory::Texture, bytes);
        }
    }
    /// The device's GPU memory ledger (four buckets, peaks, `needs_free`).
    pub fn memory_ledger(&self) -> &GpuMemoryLedger {
        &self.ledger
    }
    /// Allocate one staging buffer for a group of rectangle readbacks. The
    /// bytes are charged to the blob bucket for the batch's whole lifetime and
    /// capped by [`MAX_READBACK_BATCH_BYTES`]; a caller with more dirty tiles
    /// starts another batch rather than exceeding the budget.
    pub(crate) fn begin_readback(
        &self,
        rects: &[Rect],
        bytes_per_pixel: u32,
    ) -> Result<ReadbackBatch, String> {
        let (bytes, slots) = readback_plan(rects, bytes_per_pixel)?;
        if bytes > MAX_READBACK_BATCH_BYTES {
            return Err("GPU readback staging exceeds its batch budget".into());
        }
        // Constructor-side ledger hook: padded readback buffer — a GPU buffer
        // whose mapped range becomes a CPU copy (Figma category 4). The guard
        // frees it on every exit path, including a failed composition.
        self.ledger.alloc(GpuMemoryCategory::Blob, bytes);
        let blob = LedgerBlob(self.ledger.clone(), bytes);
        let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Batched RGBA readback"),
            size: bytes,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        Ok(ReadbackBatch {
            buffer,
            slots,
            _blob: blob,
        })
    }
    /// One completion wait and one mapping for every copy recorded in `batch`.
    /// The returned mapping splits rectangles lazily, so the caller can present
    /// each tile and release its bytes before reading the next one.
    pub(crate) fn map_readback<'a>(
        &self,
        batch: &'a ReadbackBatch,
    ) -> Result<ReadbackMapping<'a>, String> {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        batch.buffer.map_async(wgpu::MapMode::Read, .., move |r| {
            let _ = tx.send(r);
        });
        self.device
            .poll(wgpu::PollType::Wait {
                submission_index: None,
                timeout: Some(Duration::from_secs(10)),
            })
            .map_err(|e| format!("GPU completion: {e}"))?;
        rx.recv_timeout(Duration::from_secs(1))
            .map_err(|e| format!("GPU mapping callback: {e}"))?
            .map_err(|e| format!("GPU readback: {e}"))?;
        let view = batch
            .buffer
            .get_mapped_range(..)
            .map_err(|e| format!("GPU mapped range: {e}"))?;
        Ok(ReadbackMapping {
            buffer: &batch.buffer,
            view,
            slots: &batch.slots,
        })
    }
    /// Toggle mip-level selection for image fills. Both the CPU reference and
    /// this compositor derive the level from the same pure geometry, so parity
    /// holds with the switch in either state.
    pub fn set_image_mips(&mut self, mips: bool) {
        self.image_mips = mips;
        self.images.get_mut().set_mip_enabled(mips);
    }
    pub fn image_mips(&self) -> bool {
        self.image_mips
    }
    /// Toggle atlas packing of small float-composited image levels. Packing
    /// is byte-exact by construction (zero-padded slots, placed grids).
    pub fn set_image_atlas(&mut self, atlas: bool) {
        self.image_atlas = atlas;
    }
    pub fn image_atlas(&self) -> bool {
        self.image_atlas
    }
    pub fn description(&self) -> &AdapterDescription {
        &self.description
    }
    /// Render-pass count encoded by the last [`Self::render`] call. Includes
    /// plane initialisation, layer clears, draws and the final presentation
    /// copy; the tile-cache sub-frame path reports through [`FrameStats`].
    pub fn last_render_passes(&self) -> usize {
        self.last_passes.get()
    }
    /// Enables or disables sampled-interval-program instances. Disabled keeps
    /// the historical whole-pixel rectangle batch only; exactness gates render
    /// one scene both ways and require identical bytes with fewer draws when
    /// enabled.
    pub fn set_instanced_area_batch(&mut self, enabled: bool) {
        self.instanced_area_batch.set(enabled);
    }
    /// Surface for the tile cache to observe asynchronous device errors after
    /// sub-frame compositions without re-entering the device borrow.
    pub(crate) fn check_public_errors(&self) -> Result<(), String> {
        self.check_errors()
    }
    fn check_errors(&self) -> Result<(), String> {
        let mut errors = self.errors.lock().map_err(|_| "GPU error state poisoned")?;
        if errors.is_empty() {
            Ok(())
        } else {
            Err(std::mem::take(&mut *errors).join("\n"))
        }
    }
    /// Keep one storage buffer for analytic segments. Identical pan/drag words
    /// skip the upload; a moved subtree writes only the differing span.
    fn sync_curves(&self, values: &[f32]) -> (wgpu::Buffer, usize, usize) {
        let empty = [0.; 4];
        let words = if values.is_empty() { &empty[..] } else { values };
        let logical = words.len() * 4;
        let mut resident = self.resident_curves.borrow_mut();
        let replace = resident.as_ref().is_none_or(|entry| entry.capacity < logical);
        if replace {
            let capacity = logical.max(16);
            let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("Monotone analytic segments"),
                size: capacity as u64,
                usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            let bytes = floats(words);
            self.queue.write_buffer(&buffer, 0, &bytes);
            *resident = Some(ResidentWords {
                buffer: buffer.clone(),
                capacity,
                words: words.iter().map(|word| word.to_bits()).collect(),
            });
            return (buffer, capacity, logical);
        }
        let entry = resident.as_mut().unwrap();
        if full_buffer_upload() {
            let bytes = floats(words);
            self.queue.write_buffer(&entry.buffer, 0, &bytes);
            entry.words.clear();
            entry.words.extend(words.iter().map(|word| word.to_bits()));
            return (entry.buffer.clone(), entry.capacity, logical);
        }
        let mut first = 0;
        let shared = entry.words.len().min(words.len());
        while first < shared && entry.words[first] == words[first].to_bits() {
            first += 1;
        }
        let unchanged_prefix = first == shared && words.len() <= entry.words.len();
        if unchanged_prefix {
            return (entry.buffer.clone(), entry.capacity, 0);
        }
        let end = if words.len() > entry.words.len() {
            words.len()
        } else {
            let mut end = words.len();
            while end > first && entry.words[end - 1] == words[end - 1].to_bits() {
                end -= 1;
            }
            end
        };
        let bytes = floats(&words[first..end]);
        self.queue
            .write_buffer(&entry.buffer, (first * 4) as u64, &bytes);
        if entry.words.len() < end {
            entry.words.resize(end, 0);
        }
        for (slot, word) in entry.words[first..end].iter_mut().zip(&words[first..end]) {
            *slot = word.to_bits();
        }
        (entry.buffer.clone(), entry.capacity, (end - first) * 4)
    }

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
            scene.presentation.as_ref().is_some_and(|preview|
                scene.color_management.is_none() && (scene.float_compositing || preview.scale < 1.)),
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
        self.compose_with_command_limit(scene, MAX_COMMANDS)
    }

    pub(crate) fn compose_with_command_limit<'a>(
        &'a mut self,
        scene: &GpuScene,
        command_limit: usize,
    ) -> Result<(Frame<'a>, Surface, u32, u32), String> {
        self.check_errors()?;
        if scene.version != 7 && scene.version != 8 {
            return Err("Unsupported GPU command version".into());
        }
        if scene.nodes.len() > MAX_SCENE_NODES || scene.curves.len() > MAX_SCENE_CURVE_WORDS {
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
        frame.command_limit = command_limit.min(MAX_COMMANDS);
        let (output, width, height) =
            crate::compositor::render(&mut frame, scene, &mut decoder, mips, atlas)?;
        frame.flush_pending_draws();
        Ok((frame, output, width, height))
    }
}

impl Drop for NativeGpu {
    fn drop(&mut self) {
        // Destructor-side ledger hook for device-resident images: they are
        // freed only here or by the Frame::new eviction path, so device drop
        // must clear their texture bytes or the ledger leaks live state.
        let bytes: u64 = self
            .image_textures
            .borrow()
            .values()
            .map(|e| e.width as u64 * e.height as u64 * if e.floating { 16 } else { 4 })
            .sum();
        if bytes > 0 {
            self.ledger.free(GpuMemoryCategory::Texture, bytes);
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Surface {
    pub id: usize,
    pub rect: Rect,
}
/// Per-frame counters, exposed so the tile cache can aggregate them across
/// its per-tile compositions.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct FrameStats {
    pub commands: usize,
    pub draw_calls: usize,
    pub submissions: usize,
    pub passes: usize,
    pub peak_texture_bytes: u64,
}
struct Texture {
    texture: wgpu::Texture,
    view: wgpu::TextureView,
    width: u32,
    height: u32,
    busy: bool,
    floating: bool,
}
struct PendingDraw<'a> {
    pipeline: &'a wgpu::RenderPipeline,
    bind_key: [usize; 4],
    uniform_offset: u32,
    scissor: Option<[u32; 4]>,
    instances: Option<u32>,
    over: bool,
}

pub(crate) struct Frame<'a> {
    gpu: &'a NativeGpu,
    color: Option<futureox_design_kernel::color::ColorSettings>,
    floating: bool,
    software_raster: bool,
    encoder: Option<wgpu::CommandEncoder>,
    textures: Vec<Texture>,
    uniform: Option<wgpu::Buffer>,
    uniforms: Vec<u8>,
    curves: wgpu::Buffer,
    instances: Option<wgpu::Buffer>,
    instance_data: Vec<f32>,
    instance_uploaded: usize,
    bind_groups: HashMap<[usize; 4], wgpu::BindGroup>,
    solid_bind: OnceCell<wgpu::BindGroup>,
    pending_target: Option<usize>,
    pending_draws: Vec<PendingDraw<'a>>,
    commands: usize,
    command_limit: usize,
    draw_calls: usize,
    submissions: usize,
    passes: usize,
    bytes: u64,
    blank: Surface,
    replay_parameters: Option<usize>,
    persistent_ids: HashMap<String, usize>,
    ledger: GpuMemoryLedger,
    /// Texture bytes this frame allocated through `acquire_impl` (blank
    /// sentinel included). Persistent images are excluded: their bytes are
    /// counted at upload and freed at eviction/device drop.
    ledger_frame_textures: u64,
    /// Storage-array bytes created with this frame (analytic segments).
    ledger_curves_bytes: u64,
}
/// Destructor-side ledger hook for the padded readback buffer: a GPU buffer
/// whose mapped range becomes a CPU copy (Figma category 4 blob). Drop-based
/// so early error returns cannot leak live bytes; owns a ledger clone so it
/// never borrows the frame.
struct LedgerBlob(GpuMemoryLedger, u64);
impl Drop for LedgerBlob {
    fn drop(&mut self) {
        self.0.free(GpuMemoryCategory::Blob, self.1);
    }
}

/// Padded row stride of a texture readback: wgpu requires every row of a
/// texture-to-buffer copy to begin on a [`wgpu::COPY_BYTES_PER_ROW_ALIGNMENT`]
/// boundary. A 512-pixel RGBA tile is already aligned, a 100-pixel one is not.
pub(crate) fn readback_stride(width: u32, bytes_per_pixel: u32) -> u32 {
    (width * bytes_per_pixel).div_ceil(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT)
        * wgpu::COPY_BYTES_PER_ROW_ALIGNMENT
}

/// Placement of one rectangle inside a batched readback staging buffer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ReadbackSlot {
    pub offset: u64,
    pub stride: u32,
    pub width: u32,
    pub height: u32,
    pub bytes_per_pixel: u32,
}

impl ReadbackSlot {
    pub(crate) fn bytes(&self) -> u64 {
        u64::from(self.stride) * u64::from(self.height)
    }
}

/// Pack `rects` one after another, each row padded to the copy alignment.
/// Offsets are therefore multiples of 256, which satisfies the buffer copy
/// alignment. Every rectangle needs a non-empty size; an empty plan is an
/// error because a zero-length staging buffer cannot be mapped.
pub(crate) fn readback_plan(
    rects: &[Rect],
    bytes_per_pixel: u32,
) -> Result<(u64, Vec<ReadbackSlot>), String> {
    if rects.is_empty() {
        return Err("GPU readback batch without rectangles".into());
    }
    let mut total = 0u64;
    let mut slots = Vec::with_capacity(rects.len());
    for rect in rects {
        if rect.empty() {
            return Err("GPU readback batch with an empty rectangle".into());
        }
        let stride = readback_stride(rect.w, bytes_per_pixel);
        slots.push(ReadbackSlot {
            offset: total,
            stride,
            width: rect.w,
            height: rect.h,
            bytes_per_pixel,
        });
        total = u64::from(stride)
            .checked_mul(u64::from(rect.h))
            .and_then(|bytes| total.checked_add(bytes))
            .ok_or_else(|| "GPU readback batch overflow".to_owned())?;
    }
    Ok((total, slots))
}

/// Pack the padded rows of one mapped staging range into tightly packed bytes.
/// A row that already meets the copy alignment (a 512-pixel RGBA tile) leaves
/// its rows contiguous, so one copy replaces one copy per row; a padded row
/// keeps the row loop.
pub(crate) fn unpad_readback_rows(
    mapped: &[u8],
    row_bytes: usize,
    stride: usize,
) -> Result<Vec<u8>, String> {
    if stride == 0 || row_bytes > stride || !mapped.len().is_multiple_of(stride) {
        return Err("GPU readback rows do not match their padded stride".into());
    }
    let mut out = Vec::with_capacity(row_bytes * (mapped.len() / stride));
    if row_bytes == stride {
        out.extend_from_slice(mapped);
        return Ok(out);
    }
    for line in mapped.chunks_exact(stride) {
        out.extend_from_slice(&line[..row_bytes]);
    }
    Ok(out)
}

/// Split one mapped staging range into per-rectangle tightly packed bytes.
/// Rows are unpadded exactly as [`Frame::read_surface_rect`] unpads them.
pub(crate) fn split_mapped_rects(
    mapped: &[u8],
    slots: &[ReadbackSlot],
) -> Result<Vec<Vec<u8>>, String> {
    let mut out = Vec::with_capacity(slots.len());
    for slot in slots {
        let row = slot.width as usize * slot.bytes_per_pixel as usize;
        let stride = slot.stride as usize;
        let start = usize::try_from(slot.offset)
            .map_err(|_| "GPU readback offset outside the host address space".to_owned())?;
        let len = usize::try_from(slot.bytes())
            .map_err(|_| "GPU readback length outside the host address space".to_owned())?;
        let end = start
            .checked_add(len)
            .ok_or_else(|| "GPU readback range overflow".to_owned())?;
        let span = mapped
            .get(start..end)
            .ok_or_else(|| "GPU readback range outside the mapping".to_owned())?;
        out.push(unpad_readback_rows(span, row, stride)?);
    }
    Ok(out)
}

/// One staging buffer shared by a group of dirty-tile readbacks. The copy
/// commands live in the encoders of the frames that drew each tile, so a batch
/// outlives those frames but never the device. Dropping it returns the blob
/// bytes to the ledger even when composition fails midway.
pub(crate) struct ReadbackBatch {
    buffer: wgpu::Buffer,
    slots: Vec<ReadbackSlot>,
    _blob: LedgerBlob,
}

/// A mapped batch. One rectangle is copied out per [`Self::slot`] call, so the
/// caller presents each tile while the staging range stays mapped and holds
/// no more than one tile of readback bytes at a time. Dropping the mapping
/// unmaps the buffer.
pub(crate) struct ReadbackMapping<'a> {
    buffer: &'a wgpu::Buffer,
    view: wgpu::BufferView,
    slots: &'a [ReadbackSlot],
}

impl ReadbackMapping<'_> {
    pub(crate) fn len(&self) -> usize {
        self.slots.len()
    }

    /// Tightly packed bytes of one rectangle, unpadded like the per-tile path.
    pub(crate) fn slot(&self, index: usize) -> Result<Vec<u8>, String> {
        let slot = self
            .slots
            .get(index)
            .ok_or_else(|| "GPU readback slot outside its batch".to_owned())?;
        let mut bytes = split_mapped_rects(&self.view, std::slice::from_ref(slot))?;
        bytes
            .pop()
            .ok_or_else(|| "GPU readback slot returned no bytes".to_owned())
    }
}

impl Drop for ReadbackMapping<'_> {
    fn drop(&mut self) {
        self.buffer.unmap();
    }
}
pub(crate) fn extend_floats(out: &mut Vec<u8>, data: &[f32]) {
    out.reserve(data.len() * 4);
    for &v in data {
        out.extend_from_slice(&v.to_le_bytes());
    }
}
pub(crate) fn floats(data: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() * 4);
    extend_floats(&mut out, data);
    out
}

/// Bytes that must be copied so the device image of `gpu` matches `next` on
/// `0..next.len()`. A matching prefix or suffix stays where it is. Lengths are
/// multiples of 4; the returned range is too. `None` means every index the
/// next submission reads is already on the device.
pub(crate) fn resident_upload_span(gpu: &[u8], next: &[u8]) -> Option<(usize, usize)> {
    let shared = gpu.len().min(next.len());
    let mut first = 0;
    while first < shared && gpu[first] == next[first] {
        first += 1;
    }
    if first == shared && next.len() <= gpu.len() {
        return None;
    }
    let end = if next.len() > gpu.len() {
        next.len()
    } else {
        let mut end = next.len();
        while end > first && gpu[end - 1] == next[end - 1] {
            end -= 1;
        }
        end
    };
    let first = first & !3;
    let mut end = if end % 4 == 0 { end } else { (end + 3) & !3 };
    if end > next.len() {
        end = next.len();
    }
    (first < end).then_some((first, end))
}

fn full_buffer_upload() -> bool {
    std::env::var_os("DESIGN_GPU_FULL_UPLOAD").is_some()
}

fn remember_upload(mirror: &mut Vec<u8>, next: &[u8], span: (usize, usize)) {
    if mirror.len() < span.1 {
        mirror.resize(span.1, 0);
    }
    mirror[span.0..span.1].copy_from_slice(&next[span.0..span.1]);
}

/// Queue-ordered write of the changed span. The mirror keeps the device tail
/// when `next` is a shorter matching prefix, because those bytes are still there.
fn upload_bytes(
    queue: &wgpu::Queue,
    buffer: &wgpu::Buffer,
    mirror: &mut Vec<u8>,
    next: &[u8],
) -> usize {
    if next.is_empty() {
        return 0;
    }
    if full_buffer_upload() {
        queue.write_buffer(buffer, 0, next);
        mirror.clear();
        mirror.extend_from_slice(next);
        return next.len();
    }
    let Some(span) = resident_upload_span(mirror, next) else {
        return 0;
    };
    queue.write_buffer(buffer, span.0 as u64, &next[span.0..span.1]);
    remember_upload(mirror, next, span);
    span.1 - span.0
}

fn upload_f32(
    queue: &wgpu::Queue,
    buffer: &wgpu::Buffer,
    mirror: &mut Vec<u32>,
    next: &[f32],
) -> usize {
    if next.is_empty() {
        return 0;
    }
    if full_buffer_upload() {
        let bytes = floats(next);
        queue.write_buffer(buffer, 0, &bytes);
        mirror.clear();
        mirror.extend(next.iter().map(|word| word.to_bits()));
        return bytes.len();
    }
    let shared = mirror.len().min(next.len());
    let mut first = 0;
    while first < shared && mirror[first] == next[first].to_bits() {
        first += 1;
    }
    if first == shared && next.len() <= mirror.len() {
        return 0;
    }
    let end = if next.len() > mirror.len() {
        next.len()
    } else {
        let mut end = next.len();
        while end > first && mirror[end - 1] == next[end - 1].to_bits() {
            end -= 1;
        }
        end
    };
    let bytes = floats(&next[first..end]);
    queue.write_buffer(buffer, (first * 4) as u64, &bytes);
    if mirror.len() < end {
        mirror.resize(end, 0);
    }
    for (slot, word) in mirror[first..end].iter_mut().zip(&next[first..end]) {
        *slot = word.to_bits();
    }
    (end - first) * 4
}
/// Attachment for one coherent sample plane: preserve the destination content
/// around the batch exactly like the four single-target passes did.
fn planes_attachment(view: &wgpu::TextureView) -> wgpu::RenderPassColorAttachment<'_> {
    wgpu::RenderPassColorAttachment {
        view,
        depth_slice: None,
        resolve_target: None,
        ops: wgpu::Operations {
            load: wgpu::LoadOp::Load,
            store: wgpu::StoreOp::Store,
        },
    }
}
pub(crate) fn parameters(output: Rect, inputs: &[Surface]) -> [f32; 256] {
    let mut u = [0.; 256];
    for i in 0..4 {
        let r = if i == 0 {
            output
        } else {
            inputs.get(i - 1).map_or(output, |s| s.rect)
        };
        u[i * 4..i * 4 + 4].copy_from_slice(&[r.x as f32, r.y as f32, r.w as f32, r.h as f32]);
    }
    u
}
impl<'a> Frame<'a> {
    fn new(
        gpu: &'a NativeGpu,
        curves: &[f32],
        color: Option<futureox_design_kernel::color::ColorSettings>,
        floating: bool,
        software_raster: bool,
    ) -> Self {
        let (curves, curve_capacity, curve_upload) = gpu.sync_curves(curves);
        gpu.curve_upload_bytes
            .set(gpu.curve_upload_bytes.get() + curve_upload);
        let (uniform, instances, mut uniforms) = match gpu.pooled_frame_buffers.borrow_mut().take()
        {
            Some((u, inst, mut cpu_u)) => {
                cpu_u.clear();
                (u, inst, cpu_u)
            }
            None => {
                let uniform = gpu.device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("Bounded uniform arena"),
                    size: UNIFORM_BYTES,
                    usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                    mapped_at_creation: false,
                });
                let instances = gpu.device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("Bounded ordered instances"),
                    size: (MAX_INSTANCES * 4) as u64,
                    usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                    mapped_at_creation: false,
                });
                (uniform, instances, Vec::with_capacity(UNIFORM_BYTES as usize))
            }
        };
        uniforms.clear();
        // Constructor-side ledger hooks (Figma: every backend resource
        // constructor +bytes on exactly one counter):
        // - uniform arena -> Buffer bucket (lazy GPU buffer objects);
        // - analytic segments -> FixedArray bucket (f32 element array);
        // - ordered instances -> FixedArray bucket (f32 element array).
        let ledger = gpu.ledger.clone();
        ledger.alloc(GpuMemoryCategory::Buffer, UNIFORM_BYTES);
        ledger.alloc(GpuMemoryCategory::FixedArray, (MAX_INSTANCES * 4) as u64);
        ledger.alloc(GpuMemoryCategory::FixedArray, curve_capacity as u64);
        let ledger_curves_bytes = curve_capacity as u64;
        let mut frame = Self {
            gpu,
            color,
            floating,
            software_raster: software_raster && !floating,
            encoder: Some(gpu.device.create_command_encoder(&Default::default())),
            textures: Vec::new(),
            uniform: Some(uniform),
            uniforms,
            curves,
            instances: Some(instances),
            instance_data: Vec::new(),
            instance_uploaded: 0,
            bind_groups: HashMap::new(),
            solid_bind: OnceCell::new(),
            pending_target: None,
            pending_draws: Vec::with_capacity(COMMANDS_PER_SUBMISSION),
            commands: 0,
            command_limit: MAX_COMMANDS,
            draw_calls: 0,
            submissions: 0,
            passes: 0,
            bytes: 0,
            blank: Surface {
                id: 0,
                rect: Rect::new(0, 0, 1, 1),
            },
            replay_parameters: None,
            persistent_ids: HashMap::new(),
            ledger,
            ledger_frame_textures: 0,
            ledger_curves_bytes,
        };
        // wgpu initializes every newly allocated texture to transparent zero.
        frame.blank = frame
            .acquire(Rect::new(0, 0, 1, 1))
            .expect("one-pixel texture fits device limits");
        // Device-resident images join this frame's texture registry so bind
        // groups address them like any other input; their bytes count against
        // the frame budget through the seeded total. Eviction happens here,
        // between composes, so no in-frame handle can dangle.
        {
            let pressure = frame.ledger.needs_free();
            let mut freed_under_pressure = false;
            let mut persistent = gpu.image_textures.borrow_mut();
            let generation = gpu.image_generation.get();
            while (gpu.image_texture_bytes.get() > PERSISTENT_IMAGE_BYTES
                || gpu.ledger.needs_free())
                && persistent.values().any(|e| e.last_used < generation)
            {
                let victim = persistent
                    .iter()
                    .filter(|(_, e)| e.last_used < generation)
                    .min_by_key(|(_, e)| e.last_used)
                    .map(|(k, _)| k.clone());
                let Some(victim) = victim else { break };
                if let Some(entry) = persistent.remove(&victim) {
                    let (texture, w, h, floating) =
                        (entry.texture, entry.width, entry.height, entry.floating);
                    let bytes = w as u64 * h as u64 * if floating { 16 } else { 4 };
                    gpu.image_texture_bytes
                        .set(gpu.image_texture_bytes.get() - bytes);
                    gpu.ledger.free(GpuMemoryCategory::Texture, bytes);
                    freed_under_pressure |= pressure;
                    drop(texture);
                }
            }
            if freed_under_pressure {
                gpu.ledger.note_free_event();
            }
            for (key, entry) in persistent.iter() {
                frame
                    .persistent_ids
                    .insert(key.clone(), frame.textures.len());
                frame.textures.push(Texture {
                    texture: entry.texture.clone(),
                    view: entry.view.clone(),
                    width: entry.width,
                    height: entry.height,
                    busy: true,
                    floating: entry.floating,
                });
            }
            frame.bytes += gpu.image_texture_bytes.get();
        }
        frame
    }
    /// Borrow a device-resident image by cache key for this compose.
    pub(crate) fn persistent_surface(&mut self, key: &str) -> Option<Surface> {
        let generation = {
            let next = self.gpu.image_generation.get() + 1;
            self.gpu.image_generation.set(next);
            next
        };
        if let Some(entry) = self.gpu.image_textures.borrow_mut().get_mut(key) {
            entry.last_used = generation;
        }
        let id = *self.persistent_ids.get(key)?;
        let texture = self.textures.get(id)?;
        Some(Surface {
            id,
            rect: Rect::new(0, 0, texture.width, texture.height),
        })
    }
    /// Upload an image as a device-resident texture keyed for reuse across
    /// compositions. `floats` selects RGBA32F over premultiplied RGBA8.
    pub(crate) fn upload_persistent(
        &mut self,
        key: &str,
        rect: Rect,
        data: &[u8],
        floating: bool,
    ) -> Result<Surface, String> {
        let max = self.gpu.device.limits().max_texture_dimension_2d;
        if rect.empty() || rect.w > max || rect.h > max {
            return Err("GPU surface dimensions exceed device limits".into());
        }
        let bytes = rect.w as u64 * rect.h as u64 * if floating { 16 } else { 4 };
        let texture = self.gpu.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Resident image"),
            size: wgpu::Extent3d {
                width: rect.w,
                height: rect.h,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: if floating {
                wgpu::TextureFormat::Rgba32Float
            } else {
                wgpu::TextureFormat::Rgba8Unorm
            },
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        self.gpu.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            data,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(rect.w * if floating { 16 } else { 4 }),
                rows_per_image: None,
            },
            wgpu::Extent3d {
                width: rect.w,
                height: rect.h,
                depth_or_array_layers: 1,
            },
        );
        let view = texture.create_view(&Default::default());
        let generation = self.gpu.image_generation.get();
        self.gpu.image_textures.borrow_mut().insert(
            key.to_owned(),
            ResidentImage {
                texture: texture.clone(),
                view: view.clone(),
                width: rect.w,
                height: rect.h,
                floating,
                last_used: generation,
            },
        );
        self.gpu
            .image_texture_bytes
            .set(self.gpu.image_texture_bytes.get() + bytes);
        // Constructor-side ledger hook: device-resident images are textures
        // (format x width x height), freed by the Frame::new eviction path
        // or NativeGpu drop.
        self.ledger.alloc(GpuMemoryCategory::Texture, bytes);
        let id = self.textures.len();
        self.persistent_ids.insert(key.to_owned(), id);
        self.textures.push(Texture {
            texture,
            view,
            width: rect.w,
            height: rect.h,
            busy: true,
            floating,
        });
        self.bytes += bytes;
        Ok(Surface { id, rect })
    }
    pub fn acquire(&mut self, rect: Rect) -> Result<Surface, String> {
        self.acquire_impl(rect, true, self.floating)
    }
    pub fn snapshot(&mut self, source: Surface) -> Result<Surface, String> {
        self.commands += 1;
        if self.commands > self.command_limit { return Err("Native GPU command budget exceeded".into()); }
        self.flush_pending_draws();
        let target = self.acquire_impl(source.rect, true, self.textures[source.id].floating)?;
        let image = |id: usize| wgpu::TexelCopyTextureInfo { texture: &self.textures[id].texture, mip_level: 0,
            origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All };
        self.encoder.as_mut().unwrap().copy_texture_to_texture(image(source.id),image(target.id),
            wgpu::Extent3d{width:source.rect.w,height:source.rect.h,depth_or_array_layers:1});
        Ok(target)
    }
    fn acquire_impl(&mut self, rect: Rect, reuse: bool, floating: bool) -> Result<Surface, String> {
        let max = self.gpu.device.limits().max_texture_dimension_2d;
        if rect.empty() || rect.w > max || rect.h > max {
            return Err("GPU surface dimensions exceed device limits".into());
        }
        if let Some((id, t)) = self.textures.iter_mut().enumerate().find(|(_, t)| {
            reuse && !t.busy && t.floating == floating && t.width == rect.w && t.height == rect.h
        }) {
            t.busy = true;
            return Ok(Surface { id, rect });
        }
        let required = rect.w as u64 * rect.h as u64 * if floating { 16 } else { 4 };
        if self.bytes + required > MAX_SURFACES {
            self.ledger.note_rejection(required);
            return Err("GPU surface budget exceeds 256 MiB".into());
        }
        let texture = self.gpu.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Vector layer"),
            size: wgpu::Extent3d {
                width: rect.w,
                height: rect.h,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: if floating {
                wgpu::TextureFormat::Rgba32Float
            } else {
                wgpu::TextureFormat::Rgba8Unorm
            },
            usage: wgpu::TextureUsages::TEXTURE_BINDING
                | wgpu::TextureUsages::RENDER_ATTACHMENT
                | wgpu::TextureUsages::COPY_SRC
                | wgpu::TextureUsages::COPY_DST
                | if floating { wgpu::TextureUsages::empty() } else { wgpu::TextureUsages::STORAGE_BINDING },
            view_formats: &[],
        });
        let view = texture.create_view(&Default::default());
        let id = self.textures.len();
        self.textures.push(Texture {
            texture,
            view,
            width: rect.w,
            height: rect.h,
            busy: true,
            floating,
        });
        self.bytes += required;
        // Constructor-side ledger hook: layer/blank textures (Figma texture
        // bytes, size = format x width x height). Freed by Frame::drop.
        self.ledger.alloc(GpuMemoryCategory::Texture, required);
        self.ledger_frame_textures += required;
        Ok(Surface { id, rect })
    }
    pub fn release(&mut self, surfaces: &[Surface]) {
        if !self.pending_draws.is_empty() {
            self.flush_pending_draws();
        }
        for s in surfaces {
            if s.id != self.blank.id && Some(s.id) != self.replay_parameters {
                self.textures[s.id].busy = false;
            }
        }
    }
    pub fn empty(&mut self, rect: Rect) -> Result<Surface, String> {
        self.flush_pending_draws();
        let out = self.acquire(rect)?;
        self.passes += 1;
        self.encoder
            .as_mut()
            .unwrap()
            .begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Clear layer"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.textures[out.id].view,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
        Ok(out)
    }
    pub fn upload(&mut self, rect: Rect, bytes: &[u8]) -> Result<Surface, String> {
        if bytes.len() != rect.w as usize * rect.h as usize * 4 {
            return Err("Invalid image byte length".into());
        }
        if self.floating {
            let values: Vec<f32> = bytes.iter().map(|v| f32::from(*v) / 255.).collect();
            return self.upload_linear(rect, &values);
        }
        // Queue writes happen before the whole encoded command buffer. A
        // recycled target may still be written by an earlier encoded pass,
        // which would erase this upload before its first sampling command.
        let out = self.acquire_impl(rect, false, self.floating)?;
        self.gpu.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &self.textures[out.id].texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            bytes,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(rect.w * 4),
                rows_per_image: Some(rect.h),
            },
            wgpu::Extent3d {
                width: rect.w,
                height: rect.h,
                depth_or_array_layers: 1,
            },
        );
        Ok(out)
    }
    pub fn upload_linear(&mut self, rect: Rect, values: &[f32]) -> Result<Surface, String> {
        if !self.floating
            || values.len() != rect.pixels() * 4
            || values.iter().any(|v| !v.is_finite() || v.abs() > 65504.)
        {
            return Err("Invalid float image upload".into());
        }
        self.upload_parameters(rect, values)
    }
    /// Colour-independent float metadata also accompanies byte colour surfaces.
    pub fn upload_parameters(&mut self, rect: Rect, values: &[f32]) -> Result<Surface, String> {
        if values.len() != rect.pixels() * 4 || values.iter().any(|v| !v.is_finite()) {
            return Err("Invalid material parameter upload".into());
        }
        let bytes = floats(values);
        let out = self.acquire_impl(rect, false, true)?;
        self.gpu.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &self.textures[out.id].texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &bytes,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(rect.w * 16),
                rows_per_image: Some(rect.h),
            },
            wgpu::Extent3d {
                width: rect.w,
                height: rect.h,
                depth_or_array_layers: 1,
            },
        );
        Ok(out)
    }
    /// Rewrite an already-accounted metadata allocation only after all earlier
    /// reads have been submitted. The caller must encode every use before this
    /// call; queue ordering then protects those reads without a CPU/GPU wait.
    pub fn rewrite_parameters(&mut self, target: Surface, values: &[f32]) -> Result<(), String> {
        let rect = target.rect;
        let valid = self.textures.get(target.id).is_some_and(|texture| {
            texture.busy && texture.floating && texture.width >= rect.w && texture.height >= rect.h
        });
        if !valid || values.len() != rect.pixels() * 4 || values.iter().any(|v| !v.is_finite()) {
            return Err("Invalid reusable image coordinate field".into());
        }
        self.submit();
        self.gpu.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &self.textures[target.id].texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &floats(values),
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(rect.w * 16),
                rows_per_image: Some(rect.h),
            },
            wgpu::Extent3d {
                width: rect.w,
                height: rect.h,
                depth_or_array_layers: 1,
            },
        );
        Ok(())
    }
    /// One bounded, colour-free scratch field. The caller must finish encoding
    /// every use of the returned field before requesting the next one. Submit
    /// those reads before the next queue write; no texture is destroyed or
    /// removed from the frame's memory accounting while it remains in flight.
    pub fn upload_replay_parameters(
        &mut self,
        rect: Rect,
        values: &[f32],
    ) -> Result<Surface, String> {
        if rect.empty()
            || rect.w > 1024
            || rect.h > 1024
            || values.len() != rect.pixels() * 4
            || values.iter().any(|v| !v.is_finite())
        {
            return Err("Invalid texture replay parameter field".into());
        }
        let id = if let Some(id) = self.replay_parameters {
            self.submit();
            id
        } else {
            let storage = self.acquire_impl(Rect::new(0, 0, 1024, 1024), false, true)?;
            self.replay_parameters = Some(storage.id);
            storage.id
        };
        self.gpu.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &self.textures[id].texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &floats(values),
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(rect.w * 16),
                rows_per_image: Some(rect.h),
            },
            wgpu::Extent3d {
                width: rect.w,
                height: rect.h,
                depth_or_array_layers: 1,
            },
        );
        Ok(Surface { id, rect })
    }
    fn ensure_bind_group(&mut self, inputs: &[Surface]) -> [usize; 4] {
        let key: [usize; 4] = std::array::from_fn(|i| inputs.get(i).copied().unwrap_or(self.blank).id);
        if !self.bind_groups.contains_key(&key) {
            let uniform_buf = self.uniform.as_ref().unwrap();
            let entries = [
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: uniform_buf,
                        offset: 0,
                        size: NonZeroU64::new(1024),
                    }),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: self.curves.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&self.textures[key[0]].view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(&self.textures[key[1]].view),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::TextureView(&self.textures[key[2]].view),
                },
                wgpu::BindGroupEntry {
                    binding: 5,
                    resource: wgpu::BindingResource::TextureView(&self.textures[key[3]].view),
                },
            ];
            let bind = self
                .gpu
                .device
                .create_bind_group(&wgpu::BindGroupDescriptor {
                    label: None,
                    layout: &self.gpu.layout,
                    entries: &entries,
                });
            self.bind_groups.insert(key, bind);
        }
        key
    }
    fn ensure_solid_bind(&self) -> &wgpu::BindGroup {
        self.solid_bind.get_or_init(|| {
            self.gpu
                .device
                .create_bind_group(&wgpu::BindGroupDescriptor {
                    label: None,
                    layout: &self.gpu.solid_layout,
                    entries: &[wgpu::BindGroupEntry {
                        binding: 0,
                        resource: self.instances.as_ref().unwrap().as_entire_binding(),
                    }],
                })
        })
    }
    fn flush_pending_draws(&mut self) {
        let Some(target_id) = self.pending_target.take() else {
            return;
        };
        if self.pending_draws.is_empty() {
            return;
        }
        let target_w = self.textures[target_id].width;
        let target_h = self.textures[target_id].height;
        let full_overwrite = !self.pending_draws[0].over
            && self.pending_draws[0].scissor.is_none()
            && self.pending_draws[0].instances.is_none();
        let mut pass = self
            .encoder
            .as_mut()
            .unwrap()
            .begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Self-developed vector pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.textures[target_id].view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: if full_overwrite {
                            wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT)
                        } else {
                            wgpu::LoadOp::Load
                        },
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
        let full_scissor = [0, 0, target_w, target_h];
        let mut current_scissor = full_scissor;
        let mut current_pipeline_ptr: usize = 0;
        let mut solid_bound = false;
        let solid_bind = self.solid_bind.get();
        for draw in self.pending_draws.drain(..) {
            let want_scissor = draw.scissor.unwrap_or(full_scissor);
            if want_scissor != current_scissor {
                pass.set_scissor_rect(
                    want_scissor[0],
                    want_scissor[1],
                    want_scissor[2],
                    want_scissor[3],
                );
                current_scissor = want_scissor;
            }
            let pipe_ptr = std::ptr::from_ref(draw.pipeline) as usize;
            if pipe_ptr != current_pipeline_ptr {
                pass.set_pipeline(draw.pipeline);
                current_pipeline_ptr = pipe_ptr;
                solid_bound = false;
            }
            let bind = &self.bind_groups[&draw.bind_key];
            pass.set_bind_group(0, bind, &[draw.uniform_offset]);
            if let Some(count) = draw.instances {
                if !solid_bound {
                    pass.set_bind_group(1, solid_bind.unwrap(), &[]);
                    solid_bound = true;
                }
                pass.draw(0..6, 0..count);
            } else {
                pass.draw(0..3, 0..1);
            }
        }
    }
    fn submit(&mut self) {
        self.flush_pending_draws();
        if !self.uniforms.is_empty() {
            let uploaded = upload_bytes(
                &self.gpu.queue,
                self.uniform.as_ref().unwrap(),
                &mut self.gpu.uniform_mirror.borrow_mut(),
                &self.uniforms,
            );
            self.gpu
                .uniform_upload_bytes
                .set(self.gpu.uniform_upload_bytes.get() + uploaded);
        }
        if self.instance_data.len() > self.instance_uploaded {
            // Earlier draws in this frame already published [0, instance_uploaded).
            // Rewrite only words that differ from the device, including a tail
            // appended after the previous submission.
            let uploaded = upload_f32(
                &self.gpu.queue,
                self.instances.as_ref().unwrap(),
                &mut self.gpu.instance_mirror.borrow_mut(),
                &self.instance_data,
            );
            self.instance_uploaded = self.instance_data.len();
            self.gpu
                .instance_upload_bytes
                .set(self.gpu.instance_upload_bytes.get() + uploaded);
        }
        self.gpu
            .queue
            .submit([self.encoder.take().unwrap().finish()]);
        self.submissions += 1;
        self.encoder = Some(self.gpu.device.create_command_encoder(&Default::default()));
        self.uniforms.clear();
    }
    pub fn add_instances(&mut self, data: &[f32]) -> Result<(u32, u32), String> {
        if !data.len().is_multiple_of(20) || self.instance_data.len() + data.len() > MAX_INSTANCES {
            return Err("GPU solid instance budget exceeded".into());
        }
        let base = (self.instance_data.len() / 4) as u32;
        self.instance_data.extend_from_slice(data);
        Ok((base, (data.len() / 20) as u32))
    }
    /// Remaining records in the frame's fixed instance arena. Batch runs stop
    /// here so a large leaf list keeps the ordinary draws instead of failing
    /// the frame's unchanged instance budget.
    pub fn instance_capacity(&self) -> usize {
        MAX_INSTANCES.saturating_sub(self.instance_data.len()) / 20
    }
    /// Whether sampled interval programs may join the solid batch.
    pub fn instanced_area_batch(&self) -> bool {
        self.gpu.instanced_area_batch.get()
    }
    pub fn draw(
        &mut self,
        output: Surface,
        u: [f32; 256],
        inputs: &[Surface],
        over: bool,
        instances: Option<(u32, u32)>,
    ) -> Result<(), String> {
        self.draw_region(output, u, inputs, over, instances, None)
    }
    pub fn draw_region(
        &mut self,
        output: Surface,
        mut u: [f32; 256],
        inputs: &[Surface],
        over: bool,
        instances: Option<(u32, u32)>,
        explicit_region: Option<Rect>,
    ) -> Result<(), String> {
        u[240] = f32::from(self.floating);
        u[253] = f32::from(self.software_raster);
        u[254] = 9.;
        u[255] = 19.; // Exact sampler limb count; runtime bound avoids shader loop explosion.
        if self.floating && instances.is_some() {
            return Err("Managed solid batches must use the float paint path".into());
        }
        if self.floating && over {
            return Err("Managed RGBA32F compositing requires an explicit shader blend".into());
        }
        if inputs.iter().any(|s| s.id == output.id) {
            return Err("GPU texture feedback loop".into());
        }
        // Source-over touches only the destination footprint. Without this scissor,
        // hundreds of small siblings shade the entire multi-megapixel parent
        // four times each, exceeding native driver watchdog budgets.
        let region = if over && instances.is_none() {
            // A resampling pass supplies its transformed destination footprint;
            // the source attachment can have an unrelated origin and size.
            let mut r = explicit_region
                .unwrap_or_else(|| inputs.first().map_or(output.rect, |s| s.rect))
                .intersect(output.rect);
            if u[19] > 0.5
                && let Some(mask) = inputs.get(2)
            {
                r = r.intersect(mask.rect);
            }
            if r.empty() {
                return Ok(());
            }
            Some(r)
        } else {
            explicit_region
        };
        self.commands += 1;
        if self.commands > self.command_limit {
            return Err("GPU command work budget exceeded".into());
        }
        let pipeline = if u[16] == 31. {
            if self.floating {
                &self.gpu.area
            } else {
                &self.gpu.byte_area
            }
        } else if self.floating && u[16] == 22. {
            self.gpu.float_filter_pipeline()?
        } else if self.floating {
            self.gpu.float_paint_pipeline(u[16])?
        } else if u[16] == 61. {
            &self.gpu.byte_motion
        } else if u[16] == 62. {
            &self.gpu.byte_zoom
        } else if instances.is_some() && over {
            &self.gpu.solid_over
        } else if instances.is_some() {
            &self.gpu.solid
        } else if over {
            &self.gpu.over
        } else {
            &self.gpu.paint
        };
        if self.uniforms.len() + 1024 > UNIFORM_BYTES as usize
            || self.uniforms.len() / 1024 >= COMMANDS_PER_SUBMISSION
        {
            self.submit();
        }
        if self.pending_target != Some(output.id) {
            self.flush_pending_draws();
            self.pending_target = Some(output.id);
            self.passes += 1;
        }
        let offset = self.uniforms.len() as u32;
        extend_floats(&mut self.uniforms, &u);
        let bind_key = self.ensure_bind_group(inputs);
        if instances.is_some() {
            let _ = self.ensure_solid_bind();
        }
        let scissor = region.map(|r| {
            [
                (r.x - output.rect.x) as u32,
                (r.y - output.rect.y) as u32,
                r.w,
                r.h,
            ]
        });
        self.pending_draws.push(PendingDraw {
            pipeline,
            bind_key,
            uniform_offset: offset,
            scissor,
            instances: instances.map(|(_, count)| count),
            over,
        });
        self.draw_calls += 1;
        Ok(())
    }
    /// One render pass writing the four coherent sample planes as MRT colour
    /// attachments. The uniform bytes, instance range and bind groups match the
    /// per-plane `draw` loop this replaces; the fragment stage emits one output
    /// per plane and the premultiplied blend reproduces both source-over writes
    /// and the discarded (destination-preserving) samples byte for byte.
    pub fn draw_instances_planes(
        &mut self,
        targets: [Surface; 4],
        u: [f32; 256],
        inputs: &[Surface],
        instances: (u32, u32),
    ) -> Result<(), String> {
        if self.floating {
            return Err("Managed solid batches must use the float paint path".into());
        }
        let gpu = self.gpu;
        self.draw_planes(targets, u, inputs, Some(instances), &gpu.solid_planes)
    }
    /// Seed all four coherent sample planes with the same background content in
    /// one render pass. The four `run(12., …)` seed draws this replaces encoded
    /// identical uniform bytes and identical fragments, so four identical
    /// outputs reproduce their per-plane stores exactly.
    pub fn run_planes(
        &mut self,
        mode: f32,
        rect: Rect,
        configure: impl FnOnce(&mut [f32; 256]),
    ) -> Result<Vec<Surface>, String> {
        let targets = [
            self.acquire(rect)?,
            self.acquire(rect)?,
            self.acquire(rect)?,
            self.acquire(rect)?,
        ];
        let mut u = parameters(rect, &[]);
        u[16] = mode;
        configure(&mut u);
        let gpu = self.gpu;
        self.draw_planes(targets, u, &[], None, &gpu.planes_paint)?;
        Ok(targets.to_vec())
    }
    fn draw_planes(
        &mut self,
        targets: [Surface; 4],
        mut u: [f32; 256],
        inputs: &[Surface],
        instances: Option<(u32, u32)>,
        pipeline: &wgpu::RenderPipeline,
    ) -> Result<(), String> {
        if inputs.iter().any(|s| targets.iter().any(|t| s.id == t.id)) {
            return Err("GPU texture feedback loop".into());
        }
        if targets.iter().any(|t| t.rect != targets[0].rect) {
            return Err("MRT sample planes must share one rectangle".into());
        }
        u[240] = f32::from(self.floating);
        u[253] = f32::from(self.software_raster);
        u[254] = 9.;
        u[255] = 19.;
        self.commands += 1;
        if self.commands > self.command_limit {
            return Err("GPU command work budget exceeded".into());
        }
        if self.uniforms.len() + 1024 > UNIFORM_BYTES as usize
            || self.uniforms.len() / 1024 >= COMMANDS_PER_SUBMISSION
        {
            self.submit();
        }
        self.flush_pending_draws();
        let offset = self.uniforms.len() as u32;
        extend_floats(&mut self.uniforms, &u);
        let bind_key = self.ensure_bind_group(inputs);
        if instances.is_some() {
            let _ = self.ensure_solid_bind();
        }
        let bind = &self.bind_groups[&bind_key];
        let solid_bind = self.solid_bind.get();
        let views = [
            &self.textures[targets[0].id].view,
            &self.textures[targets[1].id].view,
            &self.textures[targets[2].id].view,
            &self.textures[targets[3].id].view,
        ];
        self.passes += 1;
        let mut pass =
            self.encoder
                .as_mut()
                .unwrap()
                .begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("Vector sample planes"),
                    color_attachments: &[
                        Some(planes_attachment(views[0])),
                        Some(planes_attachment(views[1])),
                        Some(planes_attachment(views[2])),
                        Some(planes_attachment(views[3])),
                    ],
                    ..Default::default()
                });
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, bind, &[offset]);
        if instances.is_some()
            && let Some(sbind) = solid_bind
        {
            pass.set_bind_group(1, sbind, &[]);
        }
        if let Some((_, count)) = instances {
            pass.draw(0..6, 0..count);
        } else {
            pass.draw(0..3, 0..1);
        }
        self.draw_calls += 1;
        Ok(())
    }
    pub fn run(
        &mut self,
        mode: f32,
        rect: Rect,
        inputs: &[Surface],
        configure: impl FnOnce(&mut [f32; 256]),
    ) -> Result<Surface, String> {
        let out = self.acquire(rect)?;
        let mut u = parameters(rect, inputs);
        u[16] = mode;
        configure(&mut u);
        self.draw(out, u, inputs, false, None)?;
        Ok(out)
    }
    pub(crate) fn byte_targets(&self) -> bool { !self.floating }
    /// Byte uniform box with a per-scanline sliding sum. Same rounding as shader mode 22
    /// when the fourth blur uniform is above 1.5. Float and tent paths stay on that fragment loop.
    pub fn slide_uniform_box(&mut self, input: Surface, output_rect: Rect, radius: f32, axis: f32, clamp_edges: bool) -> Result<Surface, String> {
        if self.floating || self.textures[input.id].floating || radius < 1. {
            return Err("Sliding box is the byte uniform path".into());
        }
        let out = self.acquire(output_rect)?;
        self.commands += 1;
        if self.commands > self.command_limit {
            self.release(&[out]);
            return Err("GPU command work budget exceeded".into());
        }
        if self.uniforms.len() + 1024 > UNIFORM_BYTES as usize {
            self.submit();
        }
        self.flush_pending_draws();
        let mut u = parameters(output_rect, &[input]);
        u[16] = 22.;
        u[36] = radius;
        u[37] = axis;
        u[38] = f32::from(clamp_edges);
        u[39] = 2.;
        let offset = self.uniforms.len() as u64;
        extend_floats(&mut self.uniforms, &u);
        let bind = self.gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Sliding box"),
            layout: &self.gpu.slide_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: self.uniform.as_ref().unwrap(),
                        offset,
                        size: NonZeroU64::new(1024),
                    }),
                },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&self.textures[input.id].view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&self.textures[out.id].view) },
            ],
        });
        let lines = if axis < 0.5 { output_rect.h } else { output_rect.w };
        let mut pass = self.encoder.as_mut().unwrap().begin_compute_pass(&wgpu::ComputePassDescriptor {
            label: Some("Sliding box"),
            timestamp_writes: None,
        });
        pass.set_pipeline(&self.gpu.slide_box);
        pass.set_bind_group(0, &bind, &[]);
        pass.dispatch_workgroups(lines.div_ceil(64), 1, 1);
        drop(pass);
        self.draw_calls += 1;
        Ok(out)
    }
    fn read_surface_bytes(
        &mut self,
        output: Surface,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, String> {
        self.read_surface_rect(
            output,
            Rect::new(output.rect.x, output.rect.y, width, height),
        )
    }
    /// Exact typed readback for the f64 material bridge. Keep the cropped
    /// reader used by the tile compositor as the single copy/mapping path.
    pub fn read_surface(&mut self, output: Surface) -> Result<Vec<f32>, String> {
        let floating = self.textures[output.id].floating;
        let bytes = self.read_surface_rect(output, output.rect)?;
        Ok(if floating {
            bytes
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes(b.try_into().expect("four-byte channel")))
                .collect()
        } else {
            bytes.into_iter().map(|b| f32::from(b) / 255.).collect()
        })
    }
    /// Read an absolute device-pixel rectangle out of a composited surface.
    /// The rectangle is clipped to the surface; reading is bounded by the
    /// texture's real allocation, never by assumptions about its origin.
    pub fn read_surface_rect(&mut self, output: Surface, region: Rect) -> Result<Vec<u8>, String> {
        self.flush_pending_draws();
        let region = region.intersect(output.rect);
        if region.empty() {
            return Ok(Vec::new());
        }
        let width = region.w;
        let height = region.h;
        let origin_x = (region.x - output.rect.x) as u32;
        let origin_y = (region.y - output.rect.y) as u32;
        let bpp = if self.textures[output.id].floating {
            16
        } else {
            4
        };
        let stride = (width * bpp).div_ceil(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT)
            * wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        let readback_bytes = stride as u64 * height as u64;
        // Constructor-side ledger hook: padded readback buffer — a GPU buffer
        // whose mapped range becomes a CPU copy (Figma category 4, data blob
        // with explicit CPU side). The guard frees on every exit path.
        self.ledger.alloc(GpuMemoryCategory::Blob, readback_bytes);
        let _blob = LedgerBlob(self.ledger.clone(), readback_bytes);
        let buffer = self.gpu.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Padded RGBA readback"),
            size: readback_bytes,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        self.encoder.as_mut().unwrap().copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &self.textures[output.id].texture,
                mip_level: 0,
                origin: wgpu::Origin3d {
                    x: origin_x,
                    y: origin_y,
                    z: 0,
                },
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &buffer,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(stride),
                    rows_per_image: Some(height),
                },
            },
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );
        self.submit();
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        buffer.map_async(wgpu::MapMode::Read, .., move |r| {
            let _ = tx.send(r);
        });
        self.gpu
            .device
            .poll(wgpu::PollType::Wait {
                submission_index: None,
                timeout: Some(Duration::from_secs(10)),
            })
            .map_err(|e| format!("GPU completion: {e}"))?;
        rx.recv_timeout(Duration::from_secs(1))
            .map_err(|e| format!("GPU mapping callback: {e}"))?
            .map_err(|e| format!("GPU readback: {e}"))?;
        let mapped = buffer
            .get_mapped_range(..)
            .map_err(|e| format!("GPU mapped range: {e}"))?;
        let rgba = unpad_readback_rows(&mapped, width as usize * bpp as usize, stride as usize);
        drop(mapped);
        buffer.unmap();
        rgba
    }
    /// Record a cropped copy of `output` into one slot of a shared readback
    /// batch, then submit this frame's encoder. The batch owner polls once for
    /// every copy it collected, so a run of dirty tiles pays one completion
    /// wait and one mapping instead of one per tile. The copied bytes are the
    /// same bytes [`Self::read_surface_rect`] would have mapped.
    pub(crate) fn copy_rect_to(
        &mut self,
        output: Surface,
        region: Rect,
        batch: &ReadbackBatch,
        slot: usize,
    ) -> Result<(), String> {
        let slot = batch
            .slots
            .get(slot)
            .ok_or_else(|| "GPU readback slot outside batch".to_owned())?;
        self.flush_pending_draws();
        let region = region.intersect(output.rect);
        if region.empty() {
            return Err("GPU readback rectangle outside its surface".into());
        }
        let bpp = if self.textures[output.id].floating {
            16
        } else {
            4
        };
        let stride = readback_stride(region.w, bpp);
        if region.w != slot.width
            || region.h != slot.height
            || bpp != slot.bytes_per_pixel
            || stride != slot.stride
        {
            return Err("GPU readback slot does not match the copied rectangle".into());
        }
        self.encoder.as_mut().unwrap().copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &self.textures[output.id].texture,
                mip_level: 0,
                origin: wgpu::Origin3d {
                    x: (region.x - output.rect.x) as u32,
                    y: (region.y - output.rect.y) as u32,
                    z: 0,
                },
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &batch.buffer,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: slot.offset,
                    bytes_per_row: Some(slot.stride),
                    rows_per_image: Some(region.h),
                },
            },
            wgpu::Extent3d {
                width: region.w,
                height: region.h,
                depth_or_array_layers: 1,
            },
        );
        self.submit();
        Ok(())
    }
    /// Counters for callers composing sub-frames (the tile cache).
    pub(crate) fn stats(&self) -> FrameStats {
        FrameStats {
            commands: self.commands,
            draw_calls: self.draw_calls,
            submissions: self.submissions,
            passes: self.passes,
            peak_texture_bytes: self.bytes,
        }
    }
    fn readback(
        mut self,
        output: Surface,
        width: u32,
        height: u32,
        straight_bytes: bool,
    ) -> Result<RenderedFrame, String> {
        let rgba = self.read_surface_bytes(output, width, height)?;
        let (rgba, linear) = present_bytes(
            rgba,
            self.floating,
            self.color,
            self.software_raster,
            straight_bytes,
        )?;
        Ok(RenderedFrame {
            linear,
            width,
            height,
            rgba,
            draw_calls: self.draw_calls,
            submissions: self.submissions,
            peak_texture_bytes: self.bytes,
            render_ms: 0.,
            encode_ms: 0.,
            readback_ms: 0.,
        })
    }
}

impl Drop for Frame<'_> {
    fn drop(&mut self) {
        if let (Some(uniform), Some(instances)) = (self.uniform.take(), self.instances.take()) {
            let mut uniforms = std::mem::take(&mut self.uniforms);
            uniforms.clear();
            *self.gpu.pooled_frame_buffers.borrow_mut() = Some((uniform, instances, uniforms));
        }
        // Destructor-side ledger hooks: every frame-scoped resource is
        // destroyed with the frame (wgpu handles drop with it), so the four
        // buckets give their bytes back here. Persistent images are not
        // frame-scoped: Frame::new's eviction path and NativeGpu::drop free
        // those. Blob readbacks free through LedgerBlob at their own scope.
        self.ledger
            .free(GpuMemoryCategory::Buffer, UNIFORM_BYTES);
        self.ledger.free(
            GpuMemoryCategory::FixedArray,
            (MAX_INSTANCES as u64) * 4 + self.ledger_curves_bytes,
        );
        self.ledger
            .free(GpuMemoryCategory::Texture, self.ledger_frame_textures);
    }
}

/// Shared GPU-readback presentation conversion. The whole-frame path and the
/// tile-cache path must run the exact same per-pixel arithmetic so partial
/// re-renders land on identical bytes.
pub(crate) fn present_bytes(
    rgba: Vec<u8>,
    floating: bool,
    color: Option<futureox_design_kernel::color::ColorSettings>,
    software_raster: bool,
    straight_bytes: bool,
) -> Result<(Vec<u8>, Option<Vec<f32>>), String> {
    if !floating {
        let mut rgba = rgba;
        for p in rgba.chunks_exact_mut(4) {
            if straight_bytes {
                // Minified pixel preview has a Q12 premultiplied-byte resolve
                // followed by the CPU preview's half-up integer conversion.
                // Ordinary Metal byte display uses a different reciprocal/tie
                // contract, e.g. [36,72,108,136] must become [68,135,203,136].
                let alpha = u32::from(p[3]);
                for c in 0..3 {
                    p[c] = if alpha == 0 { 0 } else {
                        ((u32::from(p[c]) * 510 + alpha) / (alpha * 2)).min(255) as u8
                    };
                }
                continue;
            }
            if software_raster {
                p.copy_from_slice(&futureox_design_kernel::software_raster::straight_rgba8([
                    p[0], p[1], p[2], p[3],
                ]));
                continue;
            }
            p.copy_from_slice(
                &futureox_design_kernel::figma_sampling::unpremultiply_rgba8([
                    p[0], p[1], p[2], p[3],
                ]),
            );
        }
        return Ok((rgba, None));
    }
    let values: Vec<f32> = rgba
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes(b.try_into().expect("four-byte float")))
        .collect();
    if values.iter().any(|v| !v.is_finite()) {
        return Err("Non-finite GPU float output".into());
    }
    if let Some(settings) = color {
        let bytes = values
            .chunks_exact(4)
            .flat_map(|p| {
                settings
                    .output(
                        futureox_design_kernel::blend::Pixel([p[0], p[1], p[2], p[3]]),
                        Default::default(),
                    )
                    .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8)
            })
            .collect();
        return Ok((bytes, Some(values)));
    }
    let rgba = if straight_bytes {
        values
            .iter()
            .map(|v| (v.clamp(0., 1.) * 255.).round() as u8)
            .collect()
    } else {
        values
            .chunks_exact(4)
            .flat_map(|p| {
                futureox_design_kernel::blend::Pixel([p[0], p[1], p[2], p[3]]).straight_rgba8()
            })
            .collect()
    };
    Ok((rgba, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adapter_rank_prefers_discrete_and_rejects_cpu() {
        assert_eq!(adapter_rank(wgpu::DeviceType::DiscreteGpu), Some(0));
        assert_eq!(adapter_rank(wgpu::DeviceType::IntegratedGpu), Some(1));
        assert_eq!(adapter_rank(wgpu::DeviceType::VirtualGpu), Some(2));
        assert_eq!(adapter_rank(wgpu::DeviceType::Other), Some(3));
        assert_eq!(adapter_rank(wgpu::DeviceType::Cpu), None);
    }

    #[test]
    fn composed_shader_sources_parse_and_validate() {
        use futureox_design_kernel::gpu;
        let sources: Vec<(&str, String)> = vec![
            ("vector", gpu::VECTOR_SHADER.to_owned()),
            ("byte-vector", gpu::BYTE_VECTOR_SHADER.to_owned()),
            ("solid-batch", gpu::SOLID_BATCH_SHADER.to_owned()),
            ("exact-filter", gpu::exact_filter_shader()),
            ("area", gpu::area_shader()),
        ];
        for (name, source) in &sources {
            let module = naga::front::wgsl::parse_str(source)
                .unwrap_or_else(|error| panic!("{name} WGSL parse: {error:?}"));
            naga::valid::Validator::new(
                naga::valid::ValidationFlags::all(),
                naga::valid::Capabilities::all(),
            )
            .validate(&module)
            .unwrap_or_else(|error| panic!("{name} WGSL validation: {error:?}"));
        }
    }

    #[test]
    fn float_paint_modes_are_bounded_exact_command_codes() {
        for mode in 0..=MAX_FLOAT_PAINT_MODE {
            assert_eq!(float_paint_mode(mode as f32), Ok(mode));
        }
        assert_eq!(float_paint_mode(-0.), Ok(0));
        for raw in [-1., 2.5, 99., f32::INFINITY, f32::NEG_INFINITY, f32::NAN] {
            assert!(float_paint_mode(raw).is_err());
        }
    }

    #[test]
    fn readback_plan_pads_rows_and_keeps_offsets_copy_aligned() {
        let rects = [
            Rect::new(0, 0, 512, 4),
            Rect::new(0, 0, 100, 3),
            Rect::new(0, 0, 512, 2),
        ];
        let (bytes, slots) = readback_plan(&rects, 4).unwrap();
        assert_eq!(slots[0].stride, 2048, "a 512-pixel RGBA row is aligned");
        assert_eq!(slots[1].stride, 512, "a 100-pixel RGBA row is padded");
        assert_eq!(slots[0].offset, 0);
        assert_eq!(slots[1].offset, 2048 * 4);
        assert_eq!(slots[2].offset, 2048 * 4 + 512 * 3);
        assert_eq!(bytes, 2048 * 4 + 512 * 3 + 2048 * 2);
        assert!(slots.iter().all(|slot| slot.offset % 4 == 0));
        assert!(slots.iter().all(|slot| slot.stride as u64 % 256 == 0));
        assert_eq!(
            readback_plan(&[], 4).err().as_deref(),
            Some("GPU readback batch without rectangles")
        );
        assert_eq!(
            readback_plan(&[Rect::new(0, 0, 0, 4)], 4).err().as_deref(),
            Some("GPU readback batch with an empty rectangle")
        );
    }

    #[test]
    fn split_mapped_rects_unpads_exactly_like_a_row_loop() {
        let rects = [
            Rect::new(0, 0, 512, 3),
            Rect::new(0, 0, 100, 2),
            Rect::new(0, 0, 4, 1),
        ];
        let (bytes, slots) = readback_plan(&rects, 4).unwrap();
        // Fill the staging range with a position-dependent pattern; padding
        // bytes hold values the split must drop.
        let mut mapped = vec![0u8; bytes as usize];
        for (index, byte) in mapped.iter_mut().enumerate() {
            *byte = (index % 251) as u8;
        }
        let split = split_mapped_rects(&mapped, &slots).unwrap();
        for (slot, out) in slots.iter().zip(&split) {
            let row = slot.width as usize * 4;
            let mut expected = Vec::new();
            for line in mapped[slot.offset as usize..]
                .chunks_exact(slot.stride as usize)
                .take(slot.height as usize)
            {
                expected.extend_from_slice(&line[..row]);
            }
            assert_eq!(out, &expected);
            assert_eq!(out.len(), row * slot.height as usize);
        }
        assert!(split_mapped_rects(&mapped[..bytes as usize - 1], &slots).is_err());
    }

    #[test]
    fn unpad_readback_rows_copies_an_aligned_tile_once() {
        // A 512-pixel RGBA tile needs no padding: the copy returns the very
        // same bytes, and the row loop would have produced that too.
        let aligned: Vec<u8> = (0..2048 * 3).map(|index| (index % 253) as u8).collect();
        let single = unpad_readback_rows(&aligned, 2048, 2048).unwrap();
        assert_eq!(single, aligned);

        // A 100-pixel RGBA tile keeps the per-row fallback and drops padding.
        let mut padded = vec![0xEEu8; 512 * 2];
        for row in 0..2 {
            for column in 0..400 {
                padded[row * 512 + column] = (row * 7 + column) as u8;
            }
        }
        let looped = unpad_readback_rows(&padded, 400, 512).unwrap();
        let mut expected = Vec::new();
        for line in padded.chunks_exact(512) {
            expected.extend_from_slice(&line[..400]);
        }
        assert_eq!(looped, expected);
        assert_eq!(&looped[400..], &padded[512..912]);
        assert!(unpad_readback_rows(&padded, 400, 300).is_err());
    }

    #[test]
    fn resident_uploads_skip_an_unchanged_prefix_and_suffix() {
        let gpu = [1u8, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        assert_eq!(resident_upload_span(&gpu, &gpu), None);
        assert_eq!(resident_upload_span(&gpu, &gpu[..8]), None);
        let mut moved = gpu;
        moved[4] = 40;
        moved[5] = 41;
        assert_eq!(resident_upload_span(&gpu, &moved), Some((4, 8)));
        let mut longer = gpu.to_vec();
        longer.extend_from_slice(&[13, 14, 15, 16]);
        assert_eq!(resident_upload_span(&gpu, &longer), Some((12, 16)));
        let mut head = gpu;
        head[0] = 9;
        assert_eq!(resident_upload_span(&gpu, &head), Some((0, 4)));
    }
}
