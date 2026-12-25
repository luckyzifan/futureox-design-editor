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
    pub host_opt_in: bool,
}

impl ComputeLanePolicy {
    pub fn from_host_env() -> Self {
        Self::from_env_value(std::env::var(COMPUTE_INTERACTIVE_ENV).ok().as_deref())
    }

    pub fn from_env_value(value: Option<&str>) -> Self {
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
    TileBinOverflow { overflow_events: u32 },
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
            Self::TileBinOverflow { overflow_events } => {
                write!(
                    f,
                    "16x16 GPU tile bin overflow ({overflow_events} excess entries); fall back to exact lane"
                )
            }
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
}

#[derive(Clone, Copy, Debug)]
pub struct ComputeCamera {
    pub x: f32,
    pub y: f32,
    pub zoom: f32,
    pub background_rgba: [u8; 4],
}

#[derive(Clone, Debug)]
pub struct ComputeFrameOutput {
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
    let mut out = Vec::with_capacity(32);
    // row0 = (a, c, tx, 0.0), row1 = (b, d, ty, 0.0)
    push_f32(&mut out, m[0]);
    push_f32(&mut out, m[2]);
    push_f32(&mut out, m[4]);
    push_f32(&mut out, 0.0);
    push_f32(&mut out, m[1]);
    push_f32(&mut out, m[3]);
    push_f32(&mut out, m[5]);
    push_f32(&mut out, 0.0);
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&out);
    arr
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
    level_spans: Vec<(u32, u32)>,
    level_nodes_buf: wgpu::Buffer,
    parent_indices_buf: wgpu::Buffer,
    local_transforms_buf: wgpu::Buffer,
    local_bounds_buf: wgpu::Buffer,
    world_transforms_buf: wgpu::Buffer,
    world_bounds_buf: wgpu::Buffer,
    primitives_buf: wgpu::Buffer,
    quad_curves_buf: wgpu::Buffer,
}

/// Persistent GPU-driven interactive compute lane owning compiled WGSL compute
/// pipelines and GPU-resident scene buffers.
pub struct ComputeInteractiveLane {
    policy: ComputeLanePolicy,
    propagate_pipeline: wgpu::ComputePipeline,
    propagate_bgl: wgpu::BindGroupLayout,
    binning_pipeline: wgpu::ComputePipeline,
    binning_bgl: wgpu::BindGroupLayout,
    shade_pipeline: wgpu::ComputePipeline,
    shade_bgl: wgpu::BindGroupLayout,
    scene: Option<PersistentSceneBuffers>,
}

impl ComputeInteractiveLane {
    pub fn new(device: &wgpu::Device, policy: ComputeLanePolicy) -> Self {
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
                entry(5, rw),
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
                entry(7, rw),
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

        Self {
            policy,
            propagate_pipeline,
            propagate_bgl,
            binning_pipeline,
            binning_bgl,
            shade_pipeline,
            shade_bgl,
            scene: None,
        }
    }

    pub fn policy(&self) -> ComputeLanePolicy {
        self.policy
    }

    /// Upload scene topology, local transforms, local bounds, primitives, and
    /// Slug quadratic curves into persistent GPU storage buffers.
    pub fn upload_scene(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        input: &ComputeSceneInput,
    ) -> Result<(), ComputeLaneError> {
        let node_count = u32::try_from(input.nodes.len())
            .map_err(|_| ComputeLaneError::InvalidScene("node count overflow"))?;
        let prim_count = u32::try_from(input.primitives.len())
            .map_err(|_| ComputeLaneError::InvalidScene("primitive count overflow"))?;

        let max_depth = input.nodes.iter().map(|n| n.depth).max().unwrap_or(0);
        if max_depth > 256 {
            return Err(ComputeLaneError::InvalidScene(
                "hierarchy depth exceeds 256",
            ));
        }
        let mut buckets: Vec<Vec<u32>> = vec![Vec::new(); max_depth as usize + 1];
        for (idx, node) in input.nodes.iter().enumerate() {
            if node.parent != ROOT_PARENT && (node.parent as usize) >= input.nodes.len() {
                return Err(ComputeLaneError::InvalidScene("parent index out of range"));
            }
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
        for prim in &input.primitives {
            if (prim.node_id as usize) >= input.nodes.len() {
                return Err(ComputeLaneError::InvalidScene(
                    "primitive node_id out of range",
                ));
            }
            let end_curve = prim
                .curve_offset
                .checked_add(prim.curve_count)
                .ok_or(ComputeLaneError::InvalidScene("curve range overflow"))?;
            if (end_curve as usize) > input.quad_curves.len() {
                return Err(ComputeLaneError::InvalidScene("curve range out of bounds"));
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
            push_f32(&mut prim_bytes, 0.0);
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

        self.scene = Some(PersistentSceneBuffers {
            node_count,
            prim_count,
            level_spans,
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
                prim_bytes,
                wgpu::BufferUsages::empty(),
            ),
            quad_curves_buf: create_storage(
                "compute-quad-curves",
                curve_bytes,
                wgpu::BufferUsages::empty(),
            ),
        });
        Ok(())
    }

    /// Incremental O(K) GPU transform update for interactive drags/rotations:
    /// overwrites only the moved node transform slots without re-uploading
    /// unchanged siblings, bounds, primitives, or glyph curves.
    pub fn update_transforms(
        &self,
        queue: &wgpu::Queue,
        updates: &[(u32, [f32; 6])],
    ) -> Result<(), ComputeLaneError> {
        let scene = self
            .scene
            .as_ref()
            .ok_or(ComputeLaneError::InvalidScene("no uploaded scene"))?;
        for &(node_id, m) in updates {
            if node_id >= scene.node_count {
                return Err(ComputeLaneError::InvalidScene(
                    "update node_id out of range",
                ));
            }
            let packed = pack_affine(m);
            queue.write_buffer(
                &scene.local_transforms_buf,
                u64::from(node_id) * 32,
                &packed,
            );
        }
        Ok(())
    }

    /// Execute the 3-pass interactive compute pipeline (transform propagation ->
    /// 16x16 tile binning -> Slug/rect tile shading) and read back RGBA8 pixels.
    pub fn dispatch_frame(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        purpose: RenderPurpose,
        camera: ComputeCamera,
        width: u32,
        height: u32,
    ) -> Result<ComputeFrameOutput, ComputeLaneError> {
        if !self.policy.allows(purpose) {
            return Err(ComputeLaneError::PolicyRejected);
        }
        if width == 0
            || height == 0
            || width > MAX_COMPUTE_VIEWPORT_DIM
            || height > MAX_COMPUTE_VIEWPORT_DIM
            || !camera.zoom.is_finite()
            || camera.zoom <= 0.0
            || !camera.x.is_finite()
            || !camera.y.is_finite()
        {
            return Err(ComputeLaneError::InvalidViewport);
        }
        let scene = self
            .scene
            .as_ref()
            .ok_or(ComputeLaneError::InvalidScene("no uploaded scene"))?;

        let tiles_x = width.div_ceil(TILE_SIZE);
        let tiles_y = height.div_ceil(TILE_SIZE);
        let total_tiles = tiles_x
            .checked_mul(tiles_y)
            .ok_or(ComputeLaneError::InvalidViewport)?;
        let pixel_count = width
            .checked_mul(height)
            .ok_or(ComputeLaneError::InvalidViewport)?;

        let tile_counts_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-tile-counts"),
            size: u64::from(total_tiles.max(1)) * 4,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let tile_entries_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-tile-entries"),
            size: u64::from(total_tiles.max(1)) * u64::from(MAX_PRIMS_PER_TILE) * 4,
            usage: wgpu::BufferUsages::STORAGE,
            mapped_at_creation: false,
        });
        let tile_overflow_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-tile-overflow"),
            size: 16,
            usage: wgpu::BufferUsages::STORAGE
                | wgpu::BufferUsages::COPY_SRC
                | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let out_rgba_bytes = u64::from(pixel_count) * 4;
        let out_rgba_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-out-rgba"),
            size: out_rgba_bytes,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });

        let mut bin_cam_bytes = Vec::with_capacity(48);
        push_f32(&mut bin_cam_bytes, camera.x);
        push_f32(&mut bin_cam_bytes, camera.y);
        push_f32(&mut bin_cam_bytes, camera.zoom);
        push_f32(&mut bin_cam_bytes, 0.0);
        push_u32(&mut bin_cam_bytes, width);
        push_u32(&mut bin_cam_bytes, height);
        push_u32(&mut bin_cam_bytes, tiles_x);
        push_u32(&mut bin_cam_bytes, tiles_y);
        push_u32(&mut bin_cam_bytes, scene.prim_count);
        push_u32(&mut bin_cam_bytes, MAX_PRIMS_PER_TILE);
        push_u32(&mut bin_cam_bytes, 0);
        push_u32(&mut bin_cam_bytes, 0);
        let bin_cam_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-bin-camera"),
            size: bin_cam_bytes.len() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        queue.write_buffer(&bin_cam_buf, 0, &bin_cam_bytes);

        let bg_packed = u32::from_le_bytes(camera.background_rgba);
        let mut shade_u_bytes = Vec::with_capacity(48);
        push_f32(&mut shade_u_bytes, camera.x);
        push_f32(&mut shade_u_bytes, camera.y);
        push_f32(&mut shade_u_bytes, camera.zoom);
        push_f32(&mut shade_u_bytes, 0.0);
        push_u32(&mut shade_u_bytes, width);
        push_u32(&mut shade_u_bytes, height);
        push_u32(&mut shade_u_bytes, tiles_x);
        push_u32(&mut shade_u_bytes, tiles_y);
        push_u32(&mut shade_u_bytes, MAX_PRIMS_PER_TILE);
        push_u32(&mut shade_u_bytes, bg_packed);
        push_u32(&mut shade_u_bytes, 0);
        push_u32(&mut shade_u_bytes, 0);
        let shade_u_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-shade-uniform"),
            size: shade_u_bytes.len() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        queue.write_buffer(&shade_u_buf, 0, &shade_u_bytes);

        // Pre-allocate per-level uniform buffers before encoding passes.
        let mut level_bgs = Vec::with_capacity(scene.level_spans.len());
        for &(offset, count) in &scene.level_spans {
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
            level_bgs.push((count, bg));
        }

        let binning_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("compute-binning-bg"),
            layout: &self.binning_bgl,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: bin_cam_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: scene.primitives_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: scene.world_bounds_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: tile_counts_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: tile_entries_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 5,
                    resource: tile_overflow_buf.as_entire_binding(),
                },
            ],
        });

        let shade_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("compute-shade-bg"),
            layout: &self.shade_bgl,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: shade_u_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: scene.primitives_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: scene.world_transforms_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: scene.local_bounds_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: scene.quad_curves_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 5,
                    resource: tile_counts_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 6,
                    resource: tile_entries_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 7,
                    resource: out_rgba_buf.as_entire_binding(),
                },
            ],
        });

        let staging_overflow = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-staging-overflow"),
            size: 16,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let staging_rgba = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("compute-staging-rgba"),
            size: out_rgba_bytes,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("compute-interactive-frame"),
        });

        // Pass 1: Level-ordered GPU hierarchy transform & AABB propagation.
        for (count, bg) in &level_bgs {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pass-transform-propagate"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.propagate_pipeline);
            pass.set_bind_group(0, bg, &[]);
            pass.dispatch_workgroups(count.div_ceil(64), 1, 1);
        }

        // Pass 2: 16x16 screen-space tile binning.
        if scene.prim_count > 0 {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pass-tile-binning"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.binning_pipeline);
            pass.set_bind_group(0, &binning_bg, &[]);
            pass.dispatch_workgroups(scene.prim_count.div_ceil(64), 1, 1);
        }

        // Pass 3: 16x16 tile shading + analytical quadratic Bezier Slug glyph raster.
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pass-tile-shade-slug"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.shade_pipeline);
            pass.set_bind_group(0, &shade_bg, &[]);
            pass.dispatch_workgroups(tiles_x, tiles_y, 1);
        }

        encoder.copy_buffer_to_buffer(&tile_overflow_buf, 0, &staging_overflow, 0, 16);
        encoder.copy_buffer_to_buffer(&out_rgba_buf, 0, &staging_rgba, 0, out_rgba_bytes);
        queue.submit(Some(encoder.finish()));

        let overflow_bytes = read_mapped_buffer(device, &staging_overflow)?;
        let overflow_events = u32::from_le_bytes([
            overflow_bytes[0],
            overflow_bytes[1],
            overflow_bytes[2],
            overflow_bytes[3],
        ]);
        if overflow_events > 0 {
            return Err(ComputeLaneError::TileBinOverflow { overflow_events });
        }
        let rgba = read_mapped_buffer(device, &staging_rgba)?;
        Ok(ComputeFrameOutput {
            width,
            height,
            tiles_x,
            tiles_y,
            rgba,
        })
    }
}

fn read_mapped_buffer(
    device: &wgpu::Device,
    buffer: &wgpu::Buffer,
) -> Result<Vec<u8>, ComputeLaneError> {
    let slice = buffer.slice(..);
    let (tx, rx) = mpsc::channel();
    slice.map_async(wgpu::MapMode::Read, move |res| {
        let _ = tx.send(res);
    });
    let _ = device.poll(wgpu::PollType::Wait {
        submission_index: None,
        timeout: Some(Duration::from_secs(10)),
    });
    rx.recv()
        .map_err(|_| ComputeLaneError::ReadbackFailed("channel dropped"))?
        .map_err(|_| ComputeLaneError::ReadbackFailed("buffer map failed"))?;
    let data = slice
        .get_mapped_range()
        .map_err(|_| ComputeLaneError::ReadbackFailed("mapped range unavailable"))?
        .to_vec();
    buffer.unmap();
    Ok(data)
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

    #[test]
    fn gpu_compute_lane_executes_hierarchy_propagation_tile_binning_and_slug_on_hardware() {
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
        let Ok(adapter) = adapter else {
            return;
        };
        let Ok((device, queue)) = rt.block_on(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("compute-lane-test-device"),
            ..Default::default()
        })) else {
            return;
        };

        let mut lane =
            ComputeInteractiveLane::new(&device, ComputeLanePolicy { host_opt_in: true });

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
                },
            ],
            quad_curves: curves,
        };
        lane.upload_scene(&device, &queue, &scene).unwrap();

        let camera = ComputeCamera {
            x: 0.0,
            y: 0.0,
            zoom: 1.0,
            background_rgba: [255, 255, 255, 255],
        };

        // ExactExport must ALWAYS be rejected even when host opted in!
        assert_eq!(
            lane.dispatch_frame(&device, &queue, RenderPurpose::ExactExport, camera, 64, 48)
                .unwrap_err(),
            ComputeLaneError::PolicyRejected
        );

        let frame = lane
            .dispatch_frame(
                &device,
                &queue,
                RenderPurpose::InteractiveDisplay,
                camera,
                64,
                48,
            )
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

        // Incremental O(1) parent drag on GPU: move parent node 0 to (20, 24) without
        // re-uploading child node 1 or curves; Pass 1 must propagate child to [20..40, 24..44]!
        lane.update_transforms(&queue, &[(0, [1.0, 0.0, 0.0, 1.0, 20.0, 24.0])])
            .unwrap();
        let moved = lane
            .dispatch_frame(
                &device,
                &queue,
                RenderPurpose::InteractiveDisplay,
                camera,
                64,
                48,
            )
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
    }
}
