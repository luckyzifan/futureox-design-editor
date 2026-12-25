//! Phase 3A Dual-Lane Rendering: strictly host-opt-in GPU-driven interactive
//! compute pipeline (hierarchical GPU transform propagation, 16x16 screen-space
//! tile binning, and analytical quadratic Bezier Slug glyph/vector shading).
//!
//! Exactness & policy contract (`AGENTS.md` Rules 2 & 3):
//! - Controlled exclusively by trusted host environment (`DESIGN_GPU_COMPUTE_INTERACTIVE=1`)
//!   with default-off negative control.
//! - Rejects `RenderPurpose::ExactExport`, `RenderPurpose::Readback`, and
//!   `RenderPurpose::Hdr` unconditionally so exact export/PNG/readback/HDR paths
//!   remain 100% untouched.
//! - Fails closed with `ComputeLaneError::TileBinOverflow` if any 16x16 tile
//!   exceeds `MAX_PRIMS_PER_TILE`, allowing the host to fall back cleanly to the
//!   exact compositor instead of silently dropping primitives.

use futureox_design_gpu_packet::shaders::{
    COMPUTE_GLYPH_SLUG_SHADER, COMPUTE_TILE_BINNING_SHADER, COMPUTE_TRANSFORM_PROPAGATE_SHADER,
};
use std::fmt;
use std::sync::mpsc;
#[cfg(all(test, feature = "hardware-tests"))]
use std::time::Duration;

pub const COMPUTE_INTERACTIVE_ENV: &str = "DESIGN_GPU_COMPUTE_INTERACTIVE";
pub const TILE_SIZE: u32 = 16;
pub const MAX_PRIMS_PER_TILE: u32 = 64;
pub const ROOT_PARENT: u32 = u32::MAX;
pub const MAX_COMPUTE_VIEWPORT_DIM: u32 = 8192;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RenderPurpose {
    InteractiveDisplay,
    ExactExport,
    Readback,
    Hdr,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ComputeLanePolicy {
    host_opt_in: bool,
}

impl ComputeLanePolicy {
    pub fn from_host_env() -> Self {
        Self::from_env_value(std::env::var(COMPUTE_INTERACTIVE_ENV).ok().as_deref())
    }

    fn from_env_value(value: Option<&str>) -> Self {
        Self {
            host_opt_in: value == Some("1"),
        }
    }

    /// Dual-lane admission: interactive display only, and only when the host
    /// explicitly opted in. Exact export, readback, and HDR always stay on the
    /// exact lane.
    pub fn allows(self, purpose: RenderPurpose) -> bool {
        self.host_opt_in && purpose == RenderPurpose::InteractiveDisplay
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ComputeLaneError {
    PolicyRejected,
    InvalidViewport,
    InvalidScene(&'static str),
    TileBinOverflow,
    ReadbackFailed(&'static str),
}

impl fmt::Display for ComputeLaneError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PolicyRejected => {
                write!(
                    f,
                    "Interactive GPU compute lane disabled or disallowed for render purpose"
                )
            }
            Self::InvalidViewport => write!(f, "Invalid interactive compute viewport dimensions"),
            Self::InvalidScene(msg) => write!(f, "Invalid compute scene: {msg}"),
            Self::TileBinOverflow => write!(f, "GPU tile bin overflow; use the exact compositor"),
            Self::ReadbackFailed(msg) => write!(f, "GPU compute readback failed: {msg}"),
        }
    }
}

impl std::error::Error for ComputeLaneError {}

#[derive(Clone, Copy, Debug)]
pub struct ComputeNode {
    pub parent: u32,
    pub depth: u32,
    /// `[a, b, c, d, tx, ty]` in standard 2D affine convention.
    pub local_transform: [f32; 6],
    /// `[min_x, min_y, max_x, max_y]` in local node coordinates.
    pub local_bounds: [f32; 4],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum ComputePrimitiveKind {
    RoundedRect = 0,
    SlugGlyph = 1,
}

#[derive(Clone, Copy, Debug)]
pub struct ComputePrimitive {
    pub node_id: u32,
    pub kind: ComputePrimitiveKind,
    pub curve_offset: u32,
    pub curve_count: u32,
    pub color: [f32; 4],
    pub corner_radius: f32,
    pub opacity: f32,
    pub visible: bool,
    /// Optional index into `ComputeSceneInput::slug_records` for Lengyel banded
    /// Slug evaluation. `None` runs the unbanded curve loop.
    pub slug_record: Option<u32>,
}

#[derive(Clone, Copy, Debug)]
pub struct ComputeSlugRecord {
    pub curve_offset: u32,
    pub curve_count: u32,
    pub h_band_offset: u32,
    pub h_band_count: u32,
    pub v_band_offset: u32,
    pub v_band_count: u32,
    pub band_index_offset: u32,
    pub h_band_scale: f32,
    pub h_band_offset_f: f32,
    pub v_band_scale: f32,
    pub v_band_offset_f: f32,
}

#[derive(Clone, Copy, Debug)]
pub struct QuadraticCurve {
    pub p0: [f32; 2],
    pub p1: [f32; 2],
    pub p2: [f32; 2],
}

#[derive(Clone, Debug, Default)]
pub struct ComputeSceneInput {
    pub nodes: Vec<ComputeNode>,
    pub primitives: Vec<ComputePrimitive>,
    pub quad_curves: Vec<QuadraticCurve>,
    pub slug_records: Vec<ComputeSlugRecord>,
    /// Pairs of `[offset, count]` indexing relative to each record's `band_index_offset`.
    pub slug_bands: Vec<[u32; 2]>,
    pub slug_band_indices: Vec<u32>,
}

impl ComputeSceneInput {
    /// Bridge an `ExtractedComputeScene` (from `design-kernel::gpu::scene_bridge`)
    /// directly into the GPU-driven interactive compute lane, failing closed on
    /// clips, effects, or unsupported primitive kinds so the host falls back to
    /// the exact compositor cleanly.
    pub fn from_extracted(
        extracted: &futureox_design_kernel::gpu::scene_bridge::ExtractedComputeScene,
    ) -> Result<Self, ComputeLaneError> {
        use futureox_design_kernel::gpu::scene_bridge::{
            GPU_NO_PARENT, GPU_NO_SLUG_RECORD, GPU_NODE_FLAG_CLIPS_CONTENT,
            GPU_NODE_FLAG_HAS_EFFECTS, GPU_NODE_FLAG_VISIBLE, GpuPrimitiveKind,
        };
        let mut nodes = Vec::with_capacity(extracted.nodes.len());
        for node in &extracted.nodes {
            if (node.flags & (GPU_NODE_FLAG_CLIPS_CONTENT | GPU_NODE_FLAG_HAS_EFFECTS)) != 0 {
                return Err(ComputeLaneError::InvalidScene(
                    "clipped or effect nodes require exact compositor",
                ));
            }
            let parent = if node.parent == GPU_NO_PARENT {
                ROOT_PARENT
            } else {
                u32::try_from(node.parent)
                    .map_err(|_| ComputeLaneError::InvalidScene("negative node parent"))?
            };
            nodes.push(ComputeNode {
                parent,
                depth: node.depth,
                local_transform: node.local_transform,
                local_bounds: node.local_bounds,
            });
        }
        let mut primitives = Vec::with_capacity(extracted.primitives.len());
        for prim in &extracted.primitives {
            let Some(node) = extracted.nodes.get(prim.node_slot as usize) else {
                return Err(ComputeLaneError::InvalidScene("primitive node out of range"));
            };
            let visible = (node.flags & GPU_NODE_FLAG_VISIBLE) != 0;
            let opacity = node.opacity.clamp(0.0, 1.0);
            if prim.kind == GpuPrimitiveKind::RoundedRect as u32 {
                // Uniform corner radius only; independent radii fall back to exact compositor.
                let r0 = prim.radii[0];
                if prim.radii.iter().any(|&r| (r - r0).abs() > 1e-4) {
                    return Err(ComputeLaneError::InvalidScene(
                        "non-uniform corner radii require exact compositor",
                    ));
                }
                primitives.push(ComputePrimitive {
                    node_id: prim.node_slot,
                    kind: ComputePrimitiveKind::RoundedRect,
                    curve_offset: 0,
                    curve_count: 0,
                    color: prim.rgba,
                    corner_radius: r0.max(0.0),
                    opacity,
                    visible,
                    slug_record: None,
                });
            } else if prim.kind == GpuPrimitiveKind::SlugText as u32 {
                if prim.slug_record == GPU_NO_SLUG_RECORD {
                    return Err(ComputeLaneError::InvalidScene("missing slug record"));
                }
                let Some(rec) = extracted.slug_records.get(prim.slug_record as usize) else {
                    return Err(ComputeLaneError::InvalidScene("slug record out of range"));
                };
                primitives.push(ComputePrimitive {
                    node_id: prim.node_slot,
                    kind: ComputePrimitiveKind::SlugGlyph,
                    curve_offset: rec.curve_offset,
                    curve_count: rec.curve_count,
                    color: prim.rgba,
                    corner_radius: 0.0,
                    opacity,
                    visible,
                    slug_record: Some(prim.slug_record),
                });
            } else {
                return Err(ComputeLaneError::InvalidScene(
                    "primitive kind requires exact compositor",
                ));
            }
        }
        let quad_curves = extracted
            .slug_curves
            .iter()
            .map(|c| QuadraticCurve {
                p0: c.p0,
                p1: c.p1,
                p2: c.p2,
            })
            .collect();
        let slug_records = extracted
            .slug_records
            .iter()
            .map(|r| ComputeSlugRecord {
                curve_offset: r.curve_offset,
                curve_count: r.curve_count,
                h_band_offset: r.h_band_offset,
                h_band_count: r.h_band_count,
                v_band_offset: r.v_band_offset,
                v_band_count: r.v_band_count,
                band_index_offset: r.band_index_offset,
                h_band_scale: r.h_band_scale,
                h_band_offset_f: r.h_band_offset_f,
                v_band_scale: r.v_band_scale,
                v_band_offset_f: r.v_band_offset_f,
            })
            .collect();
        let slug_bands = extracted
            .slug_bands
            .iter()
            .map(|b| [b.offset, b.count])
            .collect();
        Ok(Self {
            nodes,
            primitives,
            quad_curves,
            slug_records,
            slug_bands,
            slug_band_indices: extracted.slug_band_indices.clone(),
        })
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ComputeCamera {
    pub x: f32,
    pub y: f32,
    pub zoom: f32,
    pub background_rgba: [u8; 4],
}

#[cfg(all(test, feature = "hardware-tests"))]
#[derive(Clone, Debug)]
struct ComputeFrameOutput {
    pub width: u32,
    pub height: u32,
    pub tiles_x: u32,
    pub tiles_y: u32,
    pub rgba: Vec<u8>,
}

fn push_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn push_f32(out: &mut Vec<u8>, v: f32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn pack_affine(m: [f32; 6]) -> [u8; 32] {
    let mut bytes = [0; 32];
    for (dst, f) in bytes
        .chunks_exact_mut(4)
        .zip([m[0], m[2], m[4], 0.0, m[1], m[3], m[5], 0.0])
    {
        dst.copy_from_slice(&f.to_le_bytes());
    }
    bytes
}

fn non_empty_bytes(mut bytes: Vec<u8>, min_len: usize) -> Vec<u8> {
    if bytes.len() < min_len {
        bytes.resize(min_len, 0);
    }
    bytes
}

struct PersistentSceneBuffers {
    node_count: u32,
    prim_count: u32,
    levels: Vec<(u32, wgpu::BindGroup)>,
    transforms_dirty: bool,
    could_overflow: bool,
    level_nodes_buf: wgpu::Buffer,
    parent_indices_buf: wgpu::Buffer,
    local_transforms_buf: wgpu::Buffer,
    local_bounds_buf: wgpu::Buffer,
    world_transforms_buf: wgpu::Buffer,
    world_bounds_buf: wgpu::Buffer,
    primitives_buf: wgpu::Buffer,
    quad_curves_buf: wgpu::Buffer,
    slug_records_buf: wgpu::Buffer,
    slug_band_data_buf: wgpu::Buffer,
}

/// Persistent GPU-driven interactive compute lane owning compiled WGSL compute
/// pipelines and GPU-resident scene buffers.
pub struct ComputeInteractiveLane {
    device: wgpu::Device,
    queue: wgpu::Queue,
    policy: ComputeLanePolicy,
    propagate_pipeline: wgpu::ComputePipeline,
    propagate_bgl: wgpu::BindGroupLayout,
    binning_pipeline: wgpu::ComputePipeline,
    binning_bgl: wgpu::BindGroupLayout,
    shade_pipeline: wgpu::ComputePipeline,
    shade_bgl: wgpu::BindGroupLayout,
    scene: Option<PersistentSceneBuffers>,
    frame: Option<FrameBuffers>,
}

impl ComputeInteractiveLane {
    /// The trusted host provides a single device/queue pair. Disabled hosts
    /// do not compile the experimental pipelines or allocate any scene data.
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Result<Self, ComputeLaneError> {
        Self::with_policy(device, queue, ComputeLanePolicy::from_host_env())
    }

    fn with_policy(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        policy: ComputeLanePolicy,
    ) -> Result<Self, ComputeLaneError> {
        if !policy.allows(RenderPurpose::InteractiveDisplay) {
            return Err(ComputeLaneError::PolicyRejected);
        }
        let limits = device.limits();
        if limits.max_storage_buffers_per_shader_stage < 8
            || limits.max_storage_textures_per_shader_stage == 0
            || limits.max_compute_workgroup_size_x < 64
            || limits.max_compute_workgroup_size_y < TILE_SIZE
            || limits.max_compute_invocations_per_workgroup < TILE_SIZE * TILE_SIZE
            || limits.max_compute_workgroup_storage_size < 512
        {
            return Err(ComputeLaneError::InvalidScene(
                "insufficient compute limits",
            ));
        }
        let propagate_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("futureox-compute-transform-propagate"),
            source: wgpu::ShaderSource::Wgsl(COMPUTE_TRANSFORM_PROPAGATE_SHADER.into()),
        });
        let binning_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("futureox-compute-tile-binning"),
            source: wgpu::ShaderSource::Wgsl(COMPUTE_TILE_BINNING_SHADER.into()),
        });
        let shade_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("futureox-compute-glyph-slug"),
            source: wgpu::ShaderSource::Wgsl(COMPUTE_GLYPH_SLUG_SHADER.into()),
        });

        let entry = |binding: u32, ty: wgpu::BufferBindingType| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::COMPUTE,
            ty: wgpu::BindingType::Buffer {
                ty,
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        };
        let uniform = wgpu::BufferBindingType::Uniform;
        let ro = wgpu::BufferBindingType::Storage { read_only: true };
        let rw = wgpu::BufferBindingType::Storage { read_only: false };

        let propagate_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("compute-propagate-bgl"),
            entries: &[
                entry(0, uniform),
                entry(1, ro),
                entry(2, ro),
                entry(3, ro),
                entry(4, ro),
                entry(5, rw),
                entry(6, rw),
            ],
        });
        let propagate_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("compute-propagate-pl"),
            bind_group_layouts: &[Some(&propagate_bgl)],
            immediate_size: 0,
        });
        let propagate_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("compute-propagate-pipeline"),
            layout: Some(&propagate_pl),
            module: &propagate_mod,
            entry_point: Some("main"),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            cache: None,
        });

        let binning_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("compute-binning-bgl"),
            entries: &[
                entry(0, uniform),
                entry(1, ro),
                entry(2, ro),
                entry(3, rw),
                entry(4, rw),
            ],
        });
        let binning_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("compute-binning-pl"),
            bind_group_layouts: &[Some(&binning_bgl)],
            immediate_size: 0,
        });
        let binning_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("compute-binning-pipeline"),
            layout: Some(&binning_pl),
            module: &binning_mod,
            entry_point: Some("main"),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            cache: None,
        });

        let shade_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("compute-shade-bgl"),
            entries: &[
                entry(0, uniform),
                entry(1, ro),
                entry(2, ro),
                entry(3, ro),
                entry(4, ro),
                entry(5, ro),
                entry(6, ro),
                wgpu::BindGroupLayoutEntry {
                    binding: 7,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::StorageTexture {
                        access: wgpu::StorageTextureAccess::WriteOnly,
                        format: wgpu::TextureFormat::Rgba8Unorm,
                        view_dimension: wgpu::TextureViewDimension::D2,
                    },
                    count: None,
                },
                entry(8, ro),
                entry(9, ro),
            ],
        });
        let shade_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("compute-shade-pl"),
            bind_group_layouts: &[Some(&shade_bgl)],
            immediate_size: 0,
        });
        let shade_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("compute-shade-pipeline"),
            layout: Some(&shade_pl),
            module: &shade_mod,
            entry_point: Some("main"),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            cache: None,
        });

        Ok(Self {
            device: device.clone(),
            queue: queue.clone(),
            policy,
            propagate_pipeline,
            propagate_bgl,
            binning_pipeline,
            binning_bgl,
            shade_pipeline,
            shade_bgl,
            scene: None,
            frame: None,
        })
    }

    pub fn policy(&self) -> ComputeLanePolicy {
        self.policy
    }

    /// Upload scene topology, local transforms, local bounds, primitives, and
    /// Slug quadratic curves into persistent GPU storage buffers.
    pub fn upload_scene(&mut self, input: &ComputeSceneInput) -> Result<(), ComputeLaneError> {
        let device = &self.device;
        let queue = &self.queue;
        validate_scene(input, &device.limits())?;
        let node_count = u32::try_from(input.nodes.len())
            .map_err(|_| ComputeLaneError::InvalidScene("node count overflow"))?;
        let prim_count = u32::try_from(input.primitives.len())
            .map_err(|_| ComputeLaneError::InvalidScene("primitive count overflow"))?;

        let max_depth = input.nodes.iter().map(|n| n.depth).max().unwrap_or(0);
        let mut buckets: Vec<Vec<u32>> = vec![Vec::new(); max_depth as usize + 1];
        for (idx, node) in input.nodes.iter().enumerate() {
            buckets[node.depth as usize].push(idx as u32);
        }
        let mut level_nodes_bytes = Vec::with_capacity(input.nodes.len() * 4);
        let mut level_spans = Vec::with_capacity(buckets.len());
        let mut cursor = 0u32;
        for bucket in buckets {
            if bucket.is_empty() {
                continue;
            }
            let len = bucket.len() as u32;
            level_spans.push((cursor, len));
            for id in bucket {
                push_u32(&mut level_nodes_bytes, id);
            }
            cursor += len;
        }

        let mut parents_bytes = Vec::with_capacity(input.nodes.len() * 4);
        let mut local_xform_bytes = Vec::with_capacity(input.nodes.len() * 32);
        let mut local_bounds_bytes = Vec::with_capacity(input.nodes.len() * 16);
        for node in &input.nodes {
            push_u32(&mut parents_bytes, node.parent);
            local_xform_bytes.extend_from_slice(&pack_affine(node.local_transform));
            for v in node.local_bounds {
                push_f32(&mut local_bounds_bytes, v);
            }
        }

        let mut prim_bytes = Vec::with_capacity(input.primitives.len() * 48);
        let mut visible_count = 0u32;
        for prim in &input.primitives {
            if prim.visible && prim.opacity > 0. && prim.color[3] > 0. {
                visible_count += 1;
            }
            push_u32(&mut prim_bytes, prim.node_id);
            push_u32(&mut prim_bytes, prim.kind as u32);
            push_u32(&mut prim_bytes, prim.curve_offset);
            push_u32(&mut prim_bytes, prim.curve_count);
            for c in prim.color {
                push_f32(&mut prim_bytes, c);
            }
            push_f32(&mut prim_bytes, prim.corner_radius);
            push_f32(&mut prim_bytes, prim.opacity);
            push_f32(&mut prim_bytes, if prim.visible { 1.0 } else { 0.0 });
            push_f32(
                &mut prim_bytes,
                prim.slug_record.map_or(0.0, |idx| (idx + 1) as f32),
            );
        }

        let mut curve_bytes = Vec::with_capacity(input.quad_curves.len() * 32);
        for q in &input.quad_curves {
            push_f32(&mut curve_bytes, q.p0[0]);
            push_f32(&mut curve_bytes, q.p0[1]);
            push_f32(&mut curve_bytes, q.p1[0]);
            push_f32(&mut curve_bytes, q.p1[1]);
            push_f32(&mut curve_bytes, q.p2[0]);
            push_f32(&mut curve_bytes, q.p2[1]);
            push_f32(&mut curve_bytes, 0.0);
            push_f32(&mut curve_bytes, 0.0);
        }

        // Pack SlugBandHeader pairs ([offset, count]) followed immediately by
        // flat band_curve_indices into one storage buffer to stay strictly <= 8
        // storage buffers per compute stage.
        let band_headers_u32_len = (input.slug_bands.len() * 2) as u32;
        let mut slug_band_data_bytes =
            Vec::with_capacity((input.slug_bands.len() * 2 + input.slug_band_indices.len()) * 4);
        for &[off, cnt] in &input.slug_bands {
            push_u32(&mut slug_band_data_bytes, off);
            push_u32(&mut slug_band_data_bytes, cnt);
        }
        for &idx in &input.slug_band_indices {
            push_u32(&mut slug_band_data_bytes, idx);
        }

        let mut slug_record_bytes = Vec::with_capacity(input.slug_records.len() * 48);
        for rec in &input.slug_records {
            push_u32(&mut slug_record_bytes, rec.h_band_offset);
            push_u32(&mut slug_record_bytes, rec.h_band_count);
            push_u32(&mut slug_record_bytes, rec.v_band_offset);
            push_u32(&mut slug_record_bytes, rec.v_band_count);
            push_u32(
                &mut slug_record_bytes,
                band_headers_u32_len + rec.band_index_offset,
            );
            push_u32(&mut slug_record_bytes, rec.curve_offset);
            push_u32(&mut slug_record_bytes, rec.curve_count);
            push_u32(&mut slug_record_bytes, 0);
            push_f32(&mut slug_record_bytes, rec.h_band_scale);
            push_f32(&mut slug_record_bytes, rec.h_band_offset_f);
            push_f32(&mut slug_record_bytes, rec.v_band_scale);
            push_f32(&mut slug_record_bytes, rec.v_band_offset_f);
        }

        let create_storage = |label: &str, data: Vec<u8>, extra: wgpu::BufferUsages| {
            let bytes = non_empty_bytes(data, 32);
            let buf = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some(label),
                size: bytes.len() as u64,
                usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST | extra,
                mapped_at_creation: false,
            });
            queue.write_buffer(&buf, 0, &bytes);
            buf
        };

        let world_xform_size = (input.nodes.len().max(1) * 32) as u64;
        let world_bounds_size = (input.nodes.len().max(1) * 16) as u64;

        let world_transforms_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-world-transforms"),
            size: world_xform_size,
            usage: wgpu::BufferUsages::STORAGE,
            mapped_at_creation: false,
        });
        let world_bounds_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-world-bounds"),
            size: world_bounds_size,
            usage: wgpu::BufferUsages::STORAGE,
            mapped_at_creation: false,
        });

        let mut scene = PersistentSceneBuffers {
            node_count,
            prim_count,
            levels: Vec::with_capacity(level_spans.len()),
            transforms_dirty: true,
            could_overflow: visible_count > MAX_PRIMS_PER_TILE,
            level_nodes_buf: create_storage(
                "compute-level-nodes",
                level_nodes_bytes,
                wgpu::BufferUsages::empty(),
            ),
            parent_indices_buf: create_storage(
                "compute-parent-indices",
                parents_bytes,
                wgpu::BufferUsages::empty(),
            ),
            local_transforms_buf: create_storage(
                "compute-local-transforms",
                local_xform_bytes,
                wgpu::BufferUsages::empty(),
            ),
            local_bounds_buf: create_storage(
                "compute-local-bounds",
                local_bounds_bytes,
                wgpu::BufferUsages::empty(),
            ),
            world_transforms_buf,
            world_bounds_buf,
            primitives_buf: create_storage(
                "compute-primitives",
                non_empty_bytes(prim_bytes, 48),
                wgpu::BufferUsages::empty(),
            ),
            quad_curves_buf: create_storage(
                "compute-quad-curves",
                curve_bytes,
                wgpu::BufferUsages::empty(),
            ),
            slug_records_buf: create_storage(
                "compute-slug-records",
                non_empty_bytes(slug_record_bytes, 48),
                wgpu::BufferUsages::empty(),
            ),
            slug_band_data_buf: create_storage(
                "compute-slug-band-data",
                non_empty_bytes(slug_band_data_bytes, 16),
                wgpu::BufferUsages::empty(),
            ),
        };
        // Pre-allocate per-level uniform buffers before encoding passes.
        for (offset, count) in level_spans {
            let mut u = Vec::with_capacity(16);
            push_u32(&mut u, offset);
            push_u32(&mut u, count);
            push_u32(&mut u, scene.node_count);
            push_u32(&mut u, 0);
            let buf = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("compute-level-uniform"),
                size: 16,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            queue.write_buffer(&buf, 0, &u);
            let bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("compute-propagate-bg"),
                layout: &self.propagate_bgl,
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: buf.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: scene.level_nodes_buf.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: scene.parent_indices_buf.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 3,
                        resource: scene.local_transforms_buf.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 4,
                        resource: scene.local_bounds_buf.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 5,
                        resource: scene.world_transforms_buf.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 6,
                        resource: scene.world_bounds_buf.as_entire_binding(),
                    },
                ],
            });
            scene.levels.push((count, bg));
        }

        self.frame = None;
        self.scene = Some(scene);
        Ok(())
    }

    /// Validate the whole update before queuing any writes. Camera-only
    /// motion can reuse the propagated world transforms and bounds.
    pub fn update_transforms(
        &mut self,
        updates: &[(u32, [f32; 6])],
    ) -> Result<(), ComputeLaneError> {
        let scene = self
            .scene
            .as_mut()
            .ok_or(ComputeLaneError::InvalidScene("no uploaded scene"))?;
        if updates
            .iter()
            .any(|(id, m)| *id >= scene.node_count || m.iter().any(|v| !v.is_finite()))
        {
            return Err(ComputeLaneError::InvalidScene("invalid transform update"));
        }
        for &(id, m) in updates {
            self.queue.write_buffer(
                &scene.local_transforms_buf,
                u64::from(id) * 32,
                &pack_affine(m),
            );
        }
        scene.transforms_dirty |= !updates.is_empty();
        Ok(())
    }

    /// Submit one immutable camera snapshot. The lane owns one reusable
    /// output slot. Keep the lease through submission of dependent draws
    /// on this queue. Dropping an obsolete lease cancels its publication.
    pub fn submit_frame(
        &mut self,
        purpose: RenderPurpose,
        camera: ComputeCamera,
        width: u32,
        height: u32,
    ) -> Result<SubmittedFrame<'_>, ComputeLaneError> {
        if !self.policy.allows(purpose) {
            return Err(ComputeLaneError::PolicyRejected);
        }
        let device = &self.device;
        let queue = &self.queue;
        let scene = self
            .scene
            .as_mut()
            .ok_or(ComputeLaneError::InvalidScene("no uploaded scene"))?;
        if !camera.zoom.is_finite()
            || camera.zoom <= 0.
            || !camera.x.is_finite()
            || !camera.y.is_finite()
        {
            return Err(ComputeLaneError::InvalidViewport);
        }
        if self
            .frame
            .as_ref()
            .is_none_or(|frame| (frame.width, frame.height) != (width, height))
        {
            self.frame = Some(FrameBuffers::new(
                device,
                scene,
                &self.binning_bgl,
                &self.shade_bgl,
                width,
                height,
            )?);
        }
        let frame = self
            .frame
            .as_ref()
            .ok_or(ComputeLaneError::InvalidViewport)?;
        let mut bytes = [0u8; 48];
        let words = [
            camera.x.to_bits(),
            camera.y.to_bits(),
            camera.zoom.to_bits(),
            0,
            width,
            height,
            frame.tiles_x,
            frame.tiles_y,
            scene.prim_count,
            MAX_PRIMS_PER_TILE,
            u32::from_le_bytes(camera.background_rgba),
            0,
        ];
        for (chunk, word) in bytes.chunks_exact_mut(4).zip(words) {
            chunk.copy_from_slice(&word.to_le_bytes());
        }
        queue.write_buffer(&frame.uniform, 0, &bytes);

        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("compute-interactive-frame"),
        });
        // Tile entries are valid only below their current counter. Reset
        // counts and the sticky overflow word, never the entire ID array.
        encoder.clear_buffer(&frame.counts, 0, None);
        if scene.transforms_dirty {
            for (count, bg) in &scene.levels {
                let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                    label: Some("pass-transform-propagate"),
                    timestamp_writes: None,
                });
                pass.set_pipeline(&self.propagate_pipeline);
                pass.set_bind_group(0, bg, &[]);
                pass.dispatch_workgroups(count.div_ceil(64), 1, 1);
            }
        }
        if scene.prim_count > 0 {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pass-tile-binning"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.binning_pipeline);
            pass.set_bind_group(0, &frame.binning, &[]);
            pass.dispatch_workgroups(scene.prim_count.div_ceil(64), 1, 1);
        }
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pass-tile-shade-slug"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.shade_pipeline);
            pass.set_bind_group(0, &frame.shade, &[]);
            pass.dispatch_workgroups(frame.tiles_x, frame.tiles_y, 1);
        }

        // Each visible primitive contributes at most once to each tile.
        // Small scenes have a static proof and need no mapping or polling.
        if let Some(status) = frame.status.as_ref() {
            encoder.copy_buffer_to_buffer(&frame.counts, frame.counts.size() - 4, status, 0, 4);
        }
        queue.submit([encoder.finish()]);
        scene.transforms_dirty = false;
        let check = if let Some(status) = frame.status.as_ref() {
            let (tx, rx) = mpsc::sync_channel(1);
            status
                .slice(..)
                .map_async(wgpu::MapMode::Read, move |result| {
                    let _ = tx.try_send(result.is_ok());
                });
            FrameCheck::Mapping { status, rx }
        } else {
            FrameCheck::Admitted
        };
        Ok(SubmittedFrame {
            device,
            view: &frame.view,
            check,
        })
    }
}

/// One device-local RGBA8 surface. Only the first draw after resize or
/// scene replacement needs new storage and bind groups.
struct FrameBuffers {
    width: u32,
    height: u32,
    tiles_x: u32,
    tiles_y: u32,
    uniform: wgpu::Buffer,
    counts: wgpu::Buffer,
    binning: wgpu::BindGroup,
    shade: wgpu::BindGroup,
    view: wgpu::TextureView,
    status: Option<wgpu::Buffer>,
}

impl FrameBuffers {
    fn new(
        device: &wgpu::Device,
        scene: &PersistentSceneBuffers,
        bin_layout: &wgpu::BindGroupLayout,
        shade_layout: &wgpu::BindGroupLayout,
        width: u32,
        height: u32,
    ) -> Result<Self, ComputeLaneError> {
        use wgpu::BufferUsages as Usage;
        let limits = device.limits();
        let max_dim = limits
            .max_texture_dimension_2d
            .min(MAX_COMPUTE_VIEWPORT_DIM);
        if width == 0 || height == 0 || width > max_dim || height > max_dim {
            return Err(ComputeLaneError::InvalidViewport);
        }
        let tiles_x = width.div_ceil(TILE_SIZE);
        let tiles_y = height.div_ceil(TILE_SIZE);
        let tiles = u64::from(tiles_x) * u64::from(tiles_y);
        let bytes = tiles * u64::from(MAX_PRIMS_PER_TILE) * 4;
        if tiles_x.max(tiles_y) > limits.max_compute_workgroups_per_dimension
            || bytes
                > limits
                    .max_storage_buffer_binding_size
                    .min(limits.max_buffer_size)
        {
            return Err(ComputeLaneError::InvalidViewport);
        }
        let buffer = |label: &str, size: u64, usage: Usage| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some(label),
                size,
                usage,
                mapped_at_creation: false,
            })
        };
        let uniform = buffer("compute-camera", 48, Usage::UNIFORM | Usage::COPY_DST);
        let counts = buffer(
            "compute-counts-and-overflow",
            (tiles + 1) * 4,
            Usage::STORAGE | Usage::COPY_DST | Usage::COPY_SRC,
        );
        let entries = buffer("compute-tile-entries", bytes, Usage::STORAGE);
        let status = scene.could_overflow.then(|| {
            buffer(
                "compute-overflow-status",
                4,
                Usage::MAP_READ | Usage::COPY_DST,
            )
        });
        let output = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("compute-interactive-rgba"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::STORAGE_BINDING
                | wgpu::TextureUsages::TEXTURE_BINDING
                | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let view = output.create_view(&Default::default());
        fn binding(binding: u32, b: &wgpu::Buffer) -> wgpu::BindGroupEntry<'_> {
            wgpu::BindGroupEntry {
                binding,
                resource: b.as_entire_binding(),
            }
        }
        let binning = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("compute-binning-bg"),
            layout: bin_layout,
            entries: &[
                binding(0, &uniform),
                binding(1, &scene.primitives_buf),
                binding(2, &scene.world_bounds_buf),
                binding(3, &counts),
                binding(4, &entries),
            ],
        });
        let shade = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("compute-shade-bg"),
            layout: shade_layout,
            entries: &[
                binding(0, &uniform),
                binding(1, &scene.primitives_buf),
                binding(2, &scene.world_transforms_buf),
                binding(3, &scene.local_bounds_buf),
                binding(4, &scene.quad_curves_buf),
                binding(5, &counts),
                binding(6, &entries),
                wgpu::BindGroupEntry {
                    binding: 7,
                    resource: wgpu::BindingResource::TextureView(&view),
                },
                binding(8, &scene.slug_records_buf),
                binding(9, &scene.slug_band_data_buf),
            ],
        });
        Ok(Self {
            width,
            height,
            tiles_x,
            tiles_y,
            uniform,
            counts,
            binning,
            shade,
            view,
            status,
        })
    }
}

enum FrameCheck<'a> {
    Admitted,
    Mapping {
        status: &'a wgpu::Buffer,
        rx: mpsc::Receiver<bool>,
    },
    Rejected(ComputeLaneError),
}

/// Borrowed output for the host's interactive compositor. Never clone and
/// retain the surface for later submissions. It is a single reusable slot,
/// not a snapshot. Submission order protects draws already on the same queue.
#[must_use = "poll for tile admission before using an interactive frame"]
pub struct SubmittedFrame<'a> {
    device: &'a wgpu::Device,
    view: &'a wgpu::TextureView,
    check: FrameCheck<'a>,
}

impl SubmittedFrame<'_> {
    /// Nonblocking. Pending results must leave the previous picture intact.
    /// A ready view can be sampled by a subsequent submission on this queue.
    /// Admission is neither GPU completion nor physical presentation.
    pub fn try_view(&mut self) -> Result<Option<&wgpu::TextureView>, ComputeLaneError> {
        if let FrameCheck::Mapping { status, rx } = &self.check {
            self.device
                .poll(wgpu::PollType::Poll)
                .map_err(|_| ComputeLaneError::ReadbackFailed("status poll failed"))?;
            let result = match rx.try_recv() {
                Err(mpsc::TryRecvError::Empty) => return Ok(None),
                Ok(true) => {
                    let word = status
                        .slice(..)
                        .get_mapped_range()
                        .map(|bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
                        .map_err(|_| ComputeLaneError::ReadbackFailed("status word missing"));
                    status.unmap();
                    match word {
                        Ok(0) => FrameCheck::Admitted,
                        Ok(_) => FrameCheck::Rejected(ComputeLaneError::TileBinOverflow),
                        Err(error) => FrameCheck::Rejected(error),
                    }
                }
                _ => {
                    FrameCheck::Rejected(ComputeLaneError::ReadbackFailed("status mapping failed"))
                }
            };
            self.check = result;
        }
        match &self.check {
            FrameCheck::Admitted => Ok(Some(self.view)),
            FrameCheck::Rejected(error) => Err(error.clone()),
            FrameCheck::Mapping { .. } => Ok(None),
        }
    }
}

impl Drop for SubmittedFrame<'_> {
    fn drop(&mut self) {
        if let FrameCheck::Mapping { status, .. } = &self.check {
            // A newer input superseded this frame before publication.
            status.unmap();
        }
    }
}

fn validate_scene(
    input: &ComputeSceneInput,
    limits: &wgpu::Limits,
) -> Result<(), ComputeLaneError> {
    let limit = limits
        .max_storage_buffer_binding_size
        .min(limits.max_buffer_size);
    let max_items = u64::from(limits.max_compute_workgroups_per_dimension) * 64;
    if input.nodes.len() as u64 > max_items.min(limit / 32)
        || input.primitives.len() as u64 > max_items.min(limit / 48)
        || input.quad_curves.len() as u64 > limit / 32
    {
        return Err(ComputeLaneError::InvalidScene(
            "device storage or dispatch limit exceeded",
        ));
    }
    for node in &input.nodes {
        let valid_parent = if node.parent == ROOT_PARENT {
            node.depth == 0
        } else {
            input
                .nodes
                .get(node.parent as usize)
                .is_some_and(|parent| parent.depth.checked_add(1) == Some(node.depth))
        };
        if !valid_parent || node.depth > 256 {
            return Err(ComputeLaneError::InvalidScene(
                "invalid hierarchy level or parent",
            ));
        }
        if node
            .local_transform
            .iter()
            .chain(&node.local_bounds)
            .any(|v| !v.is_finite())
            || node.local_bounds[0] > node.local_bounds[2]
            || node.local_bounds[1] > node.local_bounds[3]
        {
            return Err(ComputeLaneError::InvalidScene(
                "invalid local transform or bounds",
            ));
        }
    }
    for p in &input.primitives {
        if p.node_id as usize >= input.nodes.len()
            || p.curve_offset
                .checked_add(p.curve_count)
                .is_none_or(|end| end as usize > input.quad_curves.len())
        {
            return Err(ComputeLaneError::InvalidScene("invalid primitive indices"));
        }
        if !p.corner_radius.is_finite()
            || p.corner_radius < 0.
            || p.color
                .iter()
                .chain([&p.opacity])
                .any(|v| !(0.0..=1.0).contains(v))
        {
            return Err(ComputeLaneError::InvalidScene("invalid primitive paint"));
        }
        if let Some(rec_idx) = p.slug_record {
            if rec_idx as usize >= input.slug_records.len() || rec_idx >= 16_000_000 {
                return Err(ComputeLaneError::InvalidScene("slug record index out of range"));
            }
        }
    }
    for rec in &input.slug_records {
        if rec
            .h_band_offset
            .checked_add(rec.h_band_count)
            .is_none_or(|e| e as usize > input.slug_bands.len())
            || rec
                .v_band_offset
                .checked_add(rec.v_band_count)
                .is_none_or(|e| e as usize > input.slug_bands.len())
            || rec
                .curve_offset
                .checked_add(rec.curve_count)
                .is_none_or(|e| e as usize > input.quad_curves.len())
            || ![
                rec.h_band_scale,
                rec.h_band_offset_f,
                rec.v_band_scale,
                rec.v_band_offset_f,
            ]
            .iter()
            .all(|v| v.is_finite())
        {
            return Err(ComputeLaneError::InvalidScene("invalid slug band record"));
        }
        for band_slice in [
            &input.slug_bands[rec.h_band_offset as usize
                ..(rec.h_band_offset + rec.h_band_count) as usize],
            &input.slug_bands[rec.v_band_offset as usize
                ..(rec.v_band_offset + rec.v_band_count) as usize],
        ] {
            for &[off, cnt] in band_slice {
                let Some(end) = rec
                    .band_index_offset
                    .checked_add(off)
                    .and_then(|s| s.checked_add(cnt))
                else {
                    return Err(ComputeLaneError::InvalidScene("slug band index overflow"));
                };
                if end as usize > input.slug_band_indices.len() {
                    return Err(ComputeLaneError::InvalidScene("slug band index out of range"));
                }
            }
        }
    }
    if input.quad_curves.iter().any(|q| {
        q.p0.iter()
            .chain(&q.p1)
            .chain(&q.p2)
            .any(|v| !v.is_finite())
    }) {
        return Err(ComputeLaneError::InvalidScene("invalid curve"));
    }
    Ok(())
}

// Blocking reads are confined to the opt-in hardware oracle. No presentation
// caller allocates an RGBA staging buffer or waits in PollType::Wait.
#[cfg(all(test, feature = "hardware-tests"))]
impl ComputeInteractiveLane {
    fn dispatch_frame(
        &mut self,
        purpose: RenderPurpose,
        camera: ComputeCamera,
        width: u32,
        height: u32,
    ) -> Result<ComputeFrameOutput, ComputeLaneError> {
        let device = self.device.clone();
        let queue = self.queue.clone();
        let mut submitted = self.submit_frame(purpose, camera, width, height)?;
        let wait = || {
            device
                .poll(wgpu::PollType::Wait {
                    submission_index: None,
                    timeout: Some(Duration::from_secs(10)),
                })
                .map_err(|_| ComputeLaneError::ReadbackFailed("hardware test timeout"))
        };
        wait()?;
        let view = submitted
            .try_view()?
            .ok_or(ComputeLaneError::ReadbackFailed("status still pending"))?;
        let row_bytes = width * 4;
        let stride = row_bytes.next_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT);
        let staging = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-test-rgba"),
            size: u64::from(stride) * u64::from(height),
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_texture_to_buffer(
            view.texture().as_image_copy(),
            wgpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(stride),
                    rows_per_image: Some(height),
                },
            },
            view.texture().size(),
        );
        queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::sync_channel(1);
        staging
            .slice(..)
            .map_async(wgpu::MapMode::Read, move |result| {
                let _ = tx.try_send(result.is_ok());
            });
        wait()?;
        if !matches!(rx.try_recv(), Ok(true)) {
            return Err(ComputeLaneError::ReadbackFailed("hardware mapping failed"));
        }
        let mut rgba = Vec::with_capacity((row_bytes * height) as usize);
        {
            let bytes = staging
                .slice(..)
                .get_mapped_range()
                .map_err(|_| ComputeLaneError::ReadbackFailed("mapped range unavailable"))?;
            for line in bytes.chunks_exact(stride as usize) {
                rgba.extend_from_slice(&line[..row_bytes as usize]);
            }
        }
        staging.unmap();
        Ok(ComputeFrameOutput {
            width,
            height,
            tiles_x: width.div_ceil(TILE_SIZE),
            tiles_y: height.div_ceil(TILE_SIZE),
            rgba,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_lane_policy_is_default_off_and_rejects_exact_lanes() {
        let default_policy = ComputeLanePolicy::from_env_value(None);
        assert!(!default_policy.allows(RenderPurpose::InteractiveDisplay));
        assert!(!default_policy.allows(RenderPurpose::ExactExport));
        assert!(!default_policy.allows(RenderPurpose::Readback));
        assert!(!default_policy.allows(RenderPurpose::Hdr));

        let kill_switch = ComputeLanePolicy::from_env_value(Some("0"));
        assert!(!kill_switch.allows(RenderPurpose::InteractiveDisplay));

        let opted_in = ComputeLanePolicy::from_env_value(Some("1"));
        assert!(opted_in.allows(RenderPurpose::InteractiveDisplay));
        assert!(!opted_in.allows(RenderPurpose::ExactExport));
        assert!(!opted_in.allows(RenderPurpose::Readback));
        assert!(!opted_in.allows(RenderPurpose::Hdr));
    }

    #[test]
    fn compute_lane_shaders_translate_cleanly_to_msl_hlsl_and_spirv() {
        let shaders = [
            (
                "compute-transform-propagate",
                COMPUTE_TRANSFORM_PROPAGATE_SHADER,
            ),
            ("compute-tile-binning", COMPUTE_TILE_BINNING_SHADER),
            ("compute-glyph-slug", COMPUTE_GLYPH_SLUG_SHADER),
        ];
        for (label, source) in shaders {
            let module = naga::front::wgsl::parse_str(source)
                .unwrap_or_else(|e| panic!("{label} WGSL parse failed: {e:?}"));
            let info = naga::valid::Validator::new(
                naga::valid::ValidationFlags::all(),
                naga::valid::Capabilities::all(),
            )
            .validate(&module)
            .unwrap_or_else(|e| panic!("{label} WGSL validation failed: {e:?}"));

            let msl_opts = naga::back::msl::Options {
                lang_version: (2, 1),
                fake_missing_bindings: true,
                ..Default::default()
            };
            let (msl, _) = naga::back::msl::write_string(
                &module,
                &info,
                &msl_opts,
                &naga::back::msl::PipelineOptions::default(),
            )
            .unwrap_or_else(|e| panic!("{label} -> MSL 2.1 failed: {e:?}"));
            assert!(msl.contains("metal_stdlib"), "{label} missing metal_stdlib");

            let hlsl_opts = naga::back::hlsl::Options {
                shader_model: naga::back::hlsl::ShaderModel::V5_1,
                fake_missing_bindings: true,
                ..Default::default()
            };
            let mut hlsl = String::new();
            naga::back::hlsl::Writer::new(
                &mut hlsl,
                &hlsl_opts,
                &naga::back::hlsl::PipelineOptions::default(),
            )
            .write(&module, &info, None)
            .unwrap_or_else(|e| panic!("{label} -> HLSL SM 5.1 failed: {e:?}"));
            assert!(!hlsl.is_empty(), "{label} HLSL output empty");

            let spv_opts = naga::back::spv::Options {
                lang_version: (1, 3),
                ..Default::default()
            };
            let spv = naga::back::spv::write_vec(&module, &info, &spv_opts, None)
                .unwrap_or_else(|e| panic!("{label} -> SPIR-V 1.3 failed: {e:?}"));
            assert_eq!(spv.first().copied(), Some(0x0723_0203));
        }
    }

    #[cfg(feature = "hardware-tests")]
    fn hardware_device() -> (wgpu::Device, wgpu::Queue) {
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("test runtime");
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
        let adapter = rt.block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: false,
            compatible_surface: None,
            ..Default::default()
        }));
        let adapter = adapter.expect("GPU hardware required for --features hardware-tests");
        assert_ne!(adapter.get_info().device_type, wgpu::DeviceType::Cpu);
        let (device, queue) = rt
            .block_on(adapter.request_device(&wgpu::DeviceDescriptor {
                label: Some("compute-lane-test-device"),
                ..Default::default()
            }))
            .expect("GPU compute device");
        (device, queue)
    }

    #[cfg(feature = "hardware-tests")]
    #[test]
    fn gpu_compute_lane_executes_hierarchy_propagation_tile_binning_and_slug_on_hardware() {
        let (device, queue) = hardware_device();
        assert!(matches!(
            ComputeInteractiveLane::with_policy(&device, &queue, ComputeLanePolicy::default()),
            Err(ComputeLaneError::PolicyRejected)
        ));
        let mut lane = ComputeInteractiveLane::with_policy(
            &device,
            &queue,
            ComputeLanePolicy { host_opt_in: true },
        )
        .unwrap();

        // Closed diamond/lens quadratic Bezier contour in local space [0..24, 0..24]:
        //   top (12, 2) -> right (22, 12) -> bottom (12, 22) -> left (2, 12) -> top (12, 2)
        // with quadratic control points pushed outward so center (12, 12) is strictly inside.
        let curves = vec![
            QuadraticCurve {
                p0: [12.0, 2.0],
                p1: [22.0, 2.0],
                p2: [22.0, 12.0],
            },
            QuadraticCurve {
                p0: [22.0, 12.0],
                p1: [22.0, 22.0],
                p2: [12.0, 22.0],
            },
            QuadraticCurve {
                p0: [12.0, 22.0],
                p1: [2.0, 22.0],
                p2: [2.0, 12.0],
            },
            QuadraticCurve {
                p0: [2.0, 12.0],
                p1: [2.0, 2.0],
                p2: [12.0, 2.0],
            },
        ];

        // Node 0: root group at (4, 4)
        // Node 1: child solid red rect [0..20, 0..20] at local (0, 0) -> world [4..24, 4..24]
        // Node 2: root blue Slug glyph [0..24, 0..24] at world (32, 8) -> center at (44, 20)
        let scene = ComputeSceneInput {
            nodes: vec![
                ComputeNode {
                    parent: ROOT_PARENT,
                    depth: 0,
                    local_transform: [1.0, 0.0, 0.0, 1.0, 4.0, 4.0],
                    local_bounds: [0.0, 0.0, 20.0, 20.0],
                },
                ComputeNode {
                    parent: 0,
                    depth: 1,
                    local_transform: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                    local_bounds: [0.0, 0.0, 20.0, 20.0],
                },
                ComputeNode {
                    parent: ROOT_PARENT,
                    depth: 0,
                    local_transform: [1.0, 0.0, 0.0, 1.0, 32.0, 8.0],
                    local_bounds: [0.0, 0.0, 24.0, 24.0],
                },
            ],
            primitives: vec![
                ComputePrimitive {
                    node_id: 1,
                    kind: ComputePrimitiveKind::RoundedRect,
                    curve_offset: 0,
                    curve_count: 0,
                    color: [1.0, 0.2, 0.0, 1.0],
                    corner_radius: 0.0,
                    opacity: 1.0,
                    visible: true,
                    slug_record: None,
                },
                ComputePrimitive {
                    node_id: 2,
                    kind: ComputePrimitiveKind::SlugGlyph,
                    curve_offset: 0,
                    curve_count: 4,
                    color: [0.0, 0.4, 1.0, 1.0],
                    corner_radius: 0.0,
                    opacity: 1.0,
                    visible: true,
                    slug_record: None,
                },
            ],
            quad_curves: curves,
            ..Default::default()
        };
        lane.upload_scene(&scene).unwrap();

        let camera = ComputeCamera {
            x: 0.0,
            y: 0.0,
            zoom: 1.0,
            background_rgba: [255, 255, 255, 255],
        };

        // ExactExport must ALWAYS be rejected even when host opted in!
        assert_eq!(
            lane.dispatch_frame(RenderPurpose::ExactExport, camera, 64, 48)
                .unwrap_err(),
            ComputeLaneError::PolicyRejected
        );

        let frame = lane
            .dispatch_frame(RenderPurpose::InteractiveDisplay, camera, 64, 48)
            .unwrap();
        assert_eq!(frame.tiles_x, 4);
        assert_eq!(frame.tiles_y, 3);
        let px = |x: u32, y: u32| -> [u8; 4] {
            let i = (y * frame.width + x) as usize * 4;
            [
                frame.rgba[i],
                frame.rgba[i + 1],
                frame.rgba[i + 2],
                frame.rgba[i + 3],
            ]
        };
        // Corner (0, 0) = white background
        assert_eq!(px(0, 0), [255, 255, 255, 255]);
        // Center of child rect (14, 14) = red (#ff3300)
        assert_eq!(px(14, 14), [255, 51, 0, 255]);
        // Center of quadratic Bezier Slug glyph (44, 20) = blue (#0066ff)
        assert_eq!(px(44, 20), [0, 102, 255, 255]);
        // Outside Slug curve corner (33, 9) = white background
        assert_eq!(px(33, 9), [255, 255, 255, 255]);

        // Banded Lengyel Slug must match the unbanded winding interior/exterior
        // coverage on the same quadratic Bezier contour!
        // Curves span [2..22] x [2..22]: 2 horizontal bands & 2 vertical bands
        // sorted by descending max_x / max_y (matching SlugGlyphBandTable).
        let mut banded_scene = scene.clone();
        banded_scene.slug_bands = vec![
            [0, 4],  // h_band 0 (y in [2, 12]): descending max_x -> [0, 1, 3, 2]
            [4, 4],  // h_band 1 (y in [12, 22]): descending max_x -> [1, 0, 2, 3]
            [8, 4],  // v_band 0 (x in [2, 12]): descending max_y -> [2, 1, 3, 0]
            [12, 4], // v_band 1 (x in [12, 22]): descending max_y -> [1, 2, 0, 3]
        ];
        banded_scene.slug_band_indices = vec![
            0, 1, 3, 2,
            1, 0, 2, 3,
            2, 1, 3, 0,
            1, 2, 0, 3,
        ];
        banded_scene.slug_records.push(ComputeSlugRecord {
            curve_offset: 0,
            curve_count: 4,
            h_band_offset: 0,
            h_band_count: 2,
            v_band_offset: 2,
            v_band_count: 2,
            band_index_offset: 0,
            h_band_scale: 2.0 / 20.0,
            h_band_offset_f: -2.0 * (2.0 / 20.0),
            v_band_scale: 2.0 / 20.0,
            v_band_offset_f: -2.0 * (2.0 / 20.0),
        });
        banded_scene.primitives[1].slug_record = Some(0);
        lane.upload_scene(&banded_scene).unwrap();
        let banded_frame = lane
            .dispatch_frame(RenderPurpose::InteractiveDisplay, camera, 64, 48)
            .unwrap();
        let bpx = |x: u32, y: u32| -> [u8; 4] {
            let i = (y * banded_frame.width + x) as usize * 4;
            [
                banded_frame.rgba[i],
                banded_frame.rgba[i + 1],
                banded_frame.rgba[i + 2],
                banded_frame.rgba[i + 3],
            ]
        };
        assert_eq!(bpx(0, 0), [255, 255, 255, 255]);
        assert_eq!(bpx(14, 14), [255, 51, 0, 255]);
        assert_eq!(bpx(44, 20), [0, 102, 255, 255]);
        assert_eq!(bpx(44, 16), [0, 102, 255, 255]);
        assert_eq!(bpx(33, 9), [255, 255, 255, 255]);

        // Restore unbanded scene for the remaining drag/resize/overflow checks.
        lane.upload_scene(&scene).unwrap();

        // Incremental O(1) parent drag on GPU: move parent node 0 to (20, 24) without
        // re-uploading child node 1 or curves; Pass 1 must propagate child to [20..40, 24..44]!
        lane.update_transforms(&[(0, [1.0, 0.0, 0.0, 1.0, 20.0, 24.0])])
            .unwrap();
        let moved = lane
            .dispatch_frame(RenderPurpose::InteractiveDisplay, camera, 64, 48)
            .unwrap();
        let px2 = |x: u32, y: u32| -> [u8; 4] {
            let i = (y * moved.width + x) as usize * 4;
            [
                moved.rgba[i],
                moved.rgba[i + 1],
                moved.rgba[i + 2],
                moved.rgba[i + 3],
            ]
        };
        assert_eq!(
            px2(10, 10),
            [255, 255, 255, 255],
            "old child location cleared"
        );
        assert_eq!(
            px2(30, 34),
            [255, 51, 0, 255],
            "child propagated on GPU via parent transform"
        );
        assert_eq!(
            px2(44, 20),
            [0, 102, 255, 255],
            "unchanged Slug glyph stays intact"
        );
        let purpose = RenderPurpose::InteractiveDisplay;
        let initial_texture = lane.frame.as_ref().unwrap().view.texture().clone();
        assert!(lane.frame.as_ref().unwrap().status.is_none());
        assert!(!lane.scene.as_ref().unwrap().transforms_dirty);
        assert_eq!(frame.height, 48);
        // Only a camera uniform should change. A reused count buffer must
        // behave exactly like a clean frame even after 64+ submissions.
        for _ in 0..70 {
            let mut submitted = lane.submit_frame(purpose, camera, 64, 48).unwrap();
            assert!(matches!(&submitted.check, FrameCheck::Admitted));
            assert_eq!(
                submitted.try_view().unwrap().unwrap().texture(),
                &initial_texture
            );
        }
        let after = lane.dispatch_frame(purpose, camera, 64, 48).unwrap();
        assert_eq!(after.rgba, moved.rgba);

        // Invalid suffix cannot commit the first transform to the GPU.
        assert!(
            lane.update_transforms(&[
                (0, [1., 0., 0., 1., 0., 0.]),
                (10, [1., 0., 0., 1., 1., 1.])
            ])
            .is_err()
        );
        assert!(!lane.scene.as_ref().unwrap().transforms_dirty);
        assert_eq!(
            lane.dispatch_frame(purpose, camera, 64, 48).unwrap().rgba,
            moved.rgba
        );
        for denied in [RenderPurpose::Readback, RenderPurpose::Hdr] {
            assert!(matches!(
                lane.submit_frame(denied, camera, 64, 48),
                Err(ComputeLaneError::PolicyRejected)
            ));
        }
        let moved_offscreen = ComputeCamera { x: 500., ..camera };
        let cleared = lane
            .dispatch_frame(purpose, moved_offscreen, 64, 48)
            .unwrap();
        assert_eq!(cleared.rgba, vec![255; 64 * 48 * 4]);
        assert_eq!(
            lane.frame.as_ref().unwrap().view.texture(),
            &initial_texture
        );

        // Non-multiple dimensions exercise bounds, row padding and resize.
        let shifted = ComputeCamera {
            x: -1.,
            y: 0.,
            ..camera
        };
        let resized = lane.dispatch_frame(purpose, shifted, 67, 51).unwrap();
        assert_eq!((resized.tiles_x, resized.tiles_y), (5, 4));
        assert_ne!(
            lane.frame.as_ref().unwrap().view.texture(),
            &initial_texture
        );
        for row in 0..48 {
            let start = row * 67 * 4 + 4;
            assert_eq!(
                &resized.rgba[start..start + 64 * 4],
                &moved.rgba[row * 64 * 4..(row + 1) * 64 * 4]
            );
        }

        // Overflow never yields a partial view. A cancelled lease must not
        // poison the next frame or keep a mapped status buffer bound.
        let mut dense = scene.clone();
        dense.primitives = vec![scene.primitives[0]; 65];
        lane.upload_scene(&dense).unwrap();
        drop(lane.submit_frame(purpose, camera, 64, 48).unwrap());
        assert_eq!(
            lane.dispatch_frame(purpose, camera, 64, 48).unwrap_err(),
            ComputeLaneError::TileBinOverflow
        );
        let away = ComputeCamera { x: 1000., ..camera };
        let blank = lane.dispatch_frame(purpose, away, 64, 48).unwrap();
        assert_eq!(blank.rgba, vec![255; 64 * 48 * 4]);
        dense.primitives.pop();
        lane.upload_scene(&dense).unwrap();
        let full = lane.dispatch_frame(purpose, camera, 64, 48).unwrap();
        assert_eq!(
            &full.rgba[(14 * 64 + 14) * 4..(14 * 64 + 14) * 4 + 4],
            &[255, 51, 0, 255]
        );

        lane.upload_scene(&ComputeSceneInput::default()).unwrap();
        let empty = lane.dispatch_frame(purpose, camera, 17, 17).unwrap();
        assert_eq!(empty.rgba, vec![255; 17 * 17 * 4]);
    }

    #[test]
    fn reject_cycles_invalid_numbers_and_unaddressable_work_before_gpu_allocation() {
        let root = ComputeNode {
            parent: ROOT_PARENT,
            depth: 0,
            local_transform: [1., 0., 0., 1., 0., 0.],
            local_bounds: [0., 0., 42., 42.],
        };
        let mut input = ComputeSceneInput {
            nodes: vec![root],
            ..Default::default()
        };
        let limits = wgpu::Limits::default();
        assert_eq!(validate_scene(&input, &limits), Ok(()));
        input.nodes[0].parent = 0;
        assert!(validate_scene(&input, &limits).is_err());
        input.nodes[0] = root;
        input.nodes[0].local_bounds[0] = f32::NAN;
        assert!(validate_scene(&input, &limits).is_err());
        input.nodes[0] = root;
        input.nodes[0].local_transform[1] = f32::INFINITY;
        assert!(validate_scene(&input, &limits).is_err());
        input.nodes[0] = root;
        let tiny = wgpu::Limits {
            max_storage_buffer_binding_size: 16,
            ..limits
        };
        assert!(validate_scene(&input, &tiny).is_err());
    }

    #[test]
    fn compute_scene_input_from_extracted_bridges_document_and_fails_closed_on_effects() {
        use futureox_design_kernel::gpu::scene_bridge::ExtractedComputeScene;
        let doc: futureox_design_kernel::scene::Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 20,
            "id": "compute-bridge",
            "name": "compute-bridge",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["r1"]}],
            "nodes": {
                "r1": {
                    "id": "r1",
                    "kind": "rectangle",
                    "width": 100,
                    "height": 50,
                    "radii": [8, 8, 8, 8],
                    "fills": [{"kind": "solid", "color": "#2266ee"}]
                }
            }
        }))
        .unwrap();
        let extracted = ExtractedComputeScene::from_document(&doc, "p1", None).unwrap();
        let input = ComputeSceneInput::from_extracted(&extracted).unwrap();
        assert_eq!(input.nodes.len(), 1);
        assert_eq!(input.primitives.len(), 1);
        assert_eq!(input.primitives[0].corner_radius, 8.0);
        assert_eq!(validate_scene(&input, &wgpu::Limits::default()), Ok(()));

        // Clipped or effect nodes must fail closed so exact compositor owns them!
        let clipped_doc: futureox_design_kernel::scene::Document =
            serde_json::from_value(serde_json::json!({
                "schemaVersion": 20,
                "id": "compute-clip",
                "name": "compute-clip",
                "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["f1"]}],
                "nodes": {
                    "f1": {
                        "id": "f1",
                        "kind": "frame",
                        "width": 100,
                        "height": 50,
                        "clip": true,
                        "fills": [{"kind": "solid", "color": "#2266ee"}]
                    }
                }
            }))
            .unwrap();
        let clipped_extracted =
            ExtractedComputeScene::from_document(&clipped_doc, "p1", None).unwrap();
        assert!(ComputeSceneInput::from_extracted(&clipped_extracted).is_err());
    }

    /// Diagnostic microbenchmark only. Both paths wait for the GPU at
    /// each sample so the reported time is not just a submission rate.
    #[cfg(feature = "hardware-tests")]
    #[test]
    #[ignore = "explicit GPU timing probe, run separately from window measurements"]
    fn resident_surface_cost_vs_test_readback() {
        use std::time::Instant;
        let (device, queue) = hardware_device();
        let mut lane = ComputeInteractiveLane::with_policy(
            &device,
            &queue,
            ComputeLanePolicy { host_opt_in: true },
        )
        .unwrap();
        let scene = ComputeSceneInput {
            nodes: vec![ComputeNode {
                parent: ROOT_PARENT,
                depth: 0,
                local_transform: [1., 0., 0., 1., 24., 24.],
                local_bounds: [0., 0., 1350., 1200.],
            }],
            primitives: vec![ComputePrimitive {
                node_id: 0,
                kind: ComputePrimitiveKind::RoundedRect,
                curve_offset: 0,
                curve_count: 0,
                color: [0.75, 0.25, 0.5, 1.],
                corner_radius: 20.,
                opacity: 1.,
                visible: true,
                slug_record: None,
            }],
            quad_curves: vec![],
            ..Default::default()
        };
        lane.upload_scene(&scene).unwrap();
        let (width, height) = (1598, 1564);
        let purpose = RenderPurpose::InteractiveDisplay;
        let mut times = [Vec::new(), Vec::new()];
        for step in 0..16 {
            let camera = ComputeCamera {
                x: step as f32,
                y: 0.,
                zoom: 1.,
                background_rgba: [255; 4],
            };
            for case in [step % 2, 1 - step % 2] {
                let start = Instant::now();
                if case == 0 {
                    let rgba = lane
                        .dispatch_frame(purpose, camera, width, height)
                        .unwrap()
                        .rgba;
                    assert_eq!(rgba.len(), (width * height * 4) as usize);
                    std::hint::black_box(rgba);
                } else {
                    let mut lease = lane.submit_frame(purpose, camera, width, height).unwrap();
                    assert!(lease.try_view().unwrap().is_some());
                    device
                        .poll(wgpu::PollType::Wait {
                            submission_index: None,
                            timeout: Some(Duration::from_secs(10)),
                        })
                        .unwrap();
                }
                if step >= 4 {
                    times[case].push(start.elapsed().as_secs_f64() * 1000.0);
                }
            }
        }
        let medians = times.map(|mut samples| {
            samples.sort_by(f64::total_cmp);
            (samples[5] + samples[6]) * 0.5
        });
        eprintln!(
            "interactive compute 1598x1564 12 pairs, GPU-complete median ms, test readback {:.3}, resident {:.3}",
            medians[0], medians[1]
        );
    }
}
