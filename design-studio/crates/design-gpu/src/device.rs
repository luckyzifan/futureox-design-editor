use futureox_design_kernel::{
    gpu::{BYTE_VECTOR_SHADER, GpuScene, SOLID_BATCH_SHADER, VECTOR_SHADER, exact_filter_shader},
    math::Rect,
    memory::{GpuMemoryCategory, GpuMemoryLedger},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    cell::OnceCell,
    collections::HashMap,
    num::NonZeroU64,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

const UNIFORM_BYTES: u64 = 4 * 1024 * 1024;
const MAX_READBACK_STAGING_BYTES: u64 = 32 * 1024 * 1024;
pub(crate) const MAX_COMMANDS: usize = 262_144;
pub(crate) const MAX_SCENE_NODES: usize = 20_000;
pub(crate) const MAX_SCENE_CURVE_WORDS: usize = 2_000_000;
pub(crate) const SCENE_WORK_BUDGET_ERROR: &str = "GPU scene work budget exceeded";
const DEFAULT_MAX_SURFACES: u64 = 256 * 1024 * 1024;
const MAX_NATIVE_SURFACES_CEILING: u64 = 512 * 1024 * 1024;
const MAX_PIPELINE_JOURNAL_BYTES: usize = 64 * 1024;
const MAX_INSTANCES: usize = 20_000 * 20;
/// Live staging budget for one batched readback. A group of dirty tiles
/// allocates at most this many blob bytes; a larger run is split into
/// successive groups instead of growing host memory with the viewport.
pub(crate) const MAX_READBACK_BATCH_BYTES: u64 = 32 * 1024 * 1024;
// Bound native command-buffer work independently of uniform memory. Mobile
// and Metal watchdogs must not receive a frame's thousands of layer passes as
// one uninterrupted submission. Ordered queue submissions preserve sampling.
// DX12 uses a smaller slice to stay comfortably below Windows' 2s WDDM TDR.
const COMMANDS_PER_SUBMISSION: usize = 128;
const DX12_COMMANDS_PER_SUBMISSION: usize = 32;
// Native mode values are internal command codes. Mode 98 is the largest
// currently emitted by the compositor (Sketch layer Gaussian).
const MAX_FLOAT_PAINT_MODE: usize = 98;

#[derive(Serialize, Debug)]
pub struct AdapterDescription {
    pub name: String,
    pub backend: String,
    pub device_type: String,
    /// Host-selected DX12 compiler class, without paths. `None` off Windows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shader_compiler: Option<String>,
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
    byte_motion: OnceCell<wgpu::RenderPipeline>,
    byte_zoom: OnceCell<wgpu::RenderPipeline>,
    /// Float-module byte-format modes staged for lazy compilation (DX12 only).
    byte_exact_module: Option<(wgpu::ShaderModule, wgpu::PipelineLayout)>,
    area: OnceCell<wgpu::RenderPipeline>,
    byte_area: OnceCell<wgpu::RenderPipeline>,
    /// Analytic interval module staged for lazy compilation (DX12 only).
    area_module: Option<(wgpu::ShaderModule, wgpu::PipelineLayout)>,
    compose: ComposePipelines,
    solid: wgpu::RenderPipeline,
    solid_over: wgpu::RenderPipeline,
    /// One solid batch writing all four coherent sample planes as MRT targets.
    solid_planes: wgpu::RenderPipeline,
    /// Byte module shared by every fused coherent-plane program (one draw per
    /// non-batched operation instead of four). Lazily compiled per program.
    plane_module: wgpu::ShaderModule,
    /// Texture-only bind group layout for a plane set's second and third input
    /// (mask, snapshot or destination surfaces), one texture per sample plane.
    plane_layout: wgpu::BindGroupLayout,
    /// Pipeline layouts with one, two and three coherent-plane input groups.
    plane_layouts: [wgpu::PipelineLayout; 3],
    plane_programs: PlanePrograms,
    /// Diagnostic switch for the fused plane programs. On keeps one MRT draw
    /// per operation; off keeps the historical per-plane draws so byte-parity
    /// gates can render the same scene both ways.
    plane_fusion: std::cell::Cell<bool>,
    slide_layout: wgpu::BindGroupLayout,
    slide_box: wgpu::ComputePipeline,
    slide_box_tiled: [wgpu::ComputePipeline; 2],
    compile_journal: Option<PipelineCompileJournal>,
    errors: Arc<Mutex<Vec<String>>>,
    device_lost: Arc<AtomicBool>,
    surface_budget_bytes: u64,
    commands_per_submission: usize,
    compile_budget: Option<Duration>,
    frame_compile_elapsed: std::cell::Cell<Duration>,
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
    image_textures: std::cell::RefCell<HashMap<Arc<str>, ResidentImage>>,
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
    /// Immutable 1x1 transparent-zero sentinel textures (byte and float),
    /// allocated once per device instead of calling `create_texture` every frame.
    blank_byte: (wgpu::Texture, wgpu::TextureView),
    blank_float: (wgpu::Texture, wgpu::TextureView),
    /// Cross-frame bounded pool of reusable render-target textures (capped at
    /// `POOLED_FRAME_TEXTURE_BYTES`). Cleared on memory pressure or cache reset.
    pooled_frame_textures: std::cell::RefCell<Vec<PooledTexture>>,
    pooled_frame_texture_bytes: std::cell::Cell<u64>,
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
    /// Present only when `FUTUREOX_GPU_TIMESTAMPS` opted in and the adapter
    /// exposes timestamp queries.
    timings: Option<GpuTimings>,
    /// Opt-in `FUTUREOX_PIPELINED_READBACK`: overlap the next band's GPU copy
    /// with the current band's mapping. Off keeps the serial copy/map loop.
    pipelined_readback: bool,
}

struct ResidentWords {
    buffer: wgpu::Buffer,
    capacity: usize,
    words: Vec<u32>,
}

enum FloatPaintPipelines {
    Generic(wgpu::RenderPipeline),
    PerMode {
        module: wgpu::ShaderModule,
        layout: wgpu::PipelineLayout,
        by_mode: Box<[OnceCell<wgpu::RenderPipeline>; MAX_FLOAT_PAINT_MODE + 1]>,
    },
}

/// Byte compositor programs. `Generic` keeps the historical all-mode fragment
/// for Metal and Vulkan; DX12 compiles one `COMPOSITOR_MODE`-specialized
/// fragment per mode on first use, because the all-mode program takes tens of
/// minutes there and can never satisfy the host init budget.
enum ComposePipelines {
    Generic {
        paint: wgpu::RenderPipeline,
        over: wgpu::RenderPipeline,
        planes: wgpu::RenderPipeline,
    },
    PerMode {
        module: wgpu::ShaderModule,
        layout: wgpu::PipelineLayout,
        paint: Box<[OnceCell<wgpu::RenderPipeline>; MAX_FLOAT_PAINT_MODE + 1]>,
        over: Box<[OnceCell<wgpu::RenderPipeline>; MAX_FLOAT_PAINT_MODE + 1]>,
        planes: Box<[OnceCell<wgpu::RenderPipeline>; MAX_FLOAT_PAINT_MODE + 1]>,
    },
}

#[cfg(windows)]
fn compiler_from_env() -> (wgpu::Dx12Compiler, &'static str) {
    let raw = std::env::var("FUTUREOX_DX12_COMPILER").unwrap_or_default();
    let value = raw.trim();
    match value.to_ascii_lowercase().as_str() {
        "auto" => (wgpu::Dx12Compiler::Auto, "auto"),
        "static" | "static-dxc" => {
            if cfg!(feature = "static-dxc") {
                (wgpu::Dx12Compiler::StaticDxc, "static-dxc")
            } else {
                // wgpu panics if StaticDxc is selected without the feature.
                (wgpu::Dx12Compiler::Fxc, "fxc")
            }
        }
        "dxc" => (
            wgpu::Dx12Compiler::DynamicDxc {
                dxc_path: "dxcompiler.dll".into(),
            },
            "dynamic-dxc",
        ),
        "fxc" => (wgpu::Dx12Compiler::Fxc, "fxc"),
        other if other.starts_with("dxc:") => (
            wgpu::Dx12Compiler::DynamicDxc {
                dxc_path: raw[raw.find(':').map_or(0, |i| i + 1)..].to_owned(),
            },
            "dynamic-dxc",
        ),
        // The all-mode program is pathological for DXC as well. FXC is the
        // deterministic Windows default; hosts opt into DXC explicitly.
        _ => (wgpu::Dx12Compiler::Fxc, "fxc"),
    }
}

/// Opt-in switches follow the DX12 compiler convention: anything that is not
/// an explicit true token keeps the documented default (off), and the host
/// alone decides through its environment.
fn switch_from_str(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "on" | "yes"
    )
}

fn env_switch(name: &str) -> bool {
    std::env::var(name).is_ok_and(|raw| switch_from_str(&raw))
}

fn gpu_timestamps_from_env() -> bool {
    env_switch("FUTUREOX_GPU_TIMESTAMPS")
}

fn pipelined_readback_from_env() -> bool {
    env_switch("FUTUREOX_PIPELINED_READBACK")
}

/// Fused coherent-plane programs are opt-in. Read the trusted launch switch
/// once when constructing the GPU, and use per-plane passes by default.
fn plane_fusion_from_env() -> bool {
    env_switch("DESIGN_GPU_PLANE_FUSION")
}

/// Opt-in GPU timestamp diagnostics (`FUTUREOX_GPU_TIMESTAMPS`). Marks are
/// recorded outside render passes, so the device needs the extended query
/// feature as well; absent by default, which means no feature request, no
/// query set and no extra submission. The resolve/readback pair is three
/// fixed 8-byte query slots, so the diagnostics are memory-bounded.
struct GpuTimings {
    query_set: wgpu::QuerySet,
    resolve: wgpu::Buffer,
    readback: wgpu::Buffer,
    period_ns: f32,
}

/// Frame encode start, band-copy start and band-copy end.
const TIMESTAMP_ENCODE_START: u32 = 0;
const TIMESTAMP_COPY_START: u32 = 1;
const TIMESTAMP_COPY_END: u32 = 2;
const TIMESTAMP_MARKS: u32 = 3;

fn float_paint_mode(raw: f32) -> Result<usize, String> {
    let mode = raw as usize;
    if mode > MAX_FLOAT_PAINT_MODE || raw != mode as f32 {
        return Err("Unsupported native compositor mode".into());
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

/// Safe, bounded, content-free host journal recording which lazy shader modes
/// have compiled for this `(adapter, driver, compiler, shader_digest)` tuple.
/// Keeps `design-gpu` strictly `#![forbid(unsafe_code)]` while giving the host
/// deterministic per-compiler cache keying across runs.
struct PipelineCompileJournal {
    path: PathBuf,
    entries: std::cell::RefCell<std::collections::BTreeMap<String, u64>>,
}

impl PipelineCompileJournal {
    fn open(path: PathBuf) -> Self {
        let entries = load_pipeline_journal(&path).unwrap_or_default();
        Self {
            path,
            entries: std::cell::RefCell::new(entries),
        }
    }

    fn record(&self, label: &str, elapsed: Duration) {
        let mut entries = self.entries.borrow_mut();
        if entries.len() < 512 || entries.contains_key(label) {
            entries.insert(label.to_owned(), elapsed.as_millis() as u64);
        }
        drop(entries);
        self.persist();
    }

    fn persist(&self) {
        let Ok(data) = serde_json::to_vec(&*self.entries.borrow()) else {
            return;
        };
        if data.is_empty() || data.len() > MAX_PIPELINE_JOURNAL_BYTES {
            return;
        }
        if let Some(parent) = self.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let tmp = self
            .path
            .with_extension(format!("tmp.{}", std::process::id()));
        if std::fs::write(&tmp, &data).is_ok() && std::fs::rename(&tmp, &self.path).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

impl Drop for PipelineCompileJournal {
    fn drop(&mut self) {
        self.persist();
    }
}

fn pipeline_cache_filename(
    vendor: u32,
    device: u32,
    backend: wgpu::Backend,
    driver: &str,
    driver_info: &str,
    shader_compiler: Option<&str>,
    shader_parts: &[&str],
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(vendor.to_le_bytes());
    hasher.update(device.to_le_bytes());
    hasher.update(format!("{backend:?}").as_bytes());
    hasher.update(b"\0");
    hasher.update(driver.as_bytes());
    hasher.update(b"\0");
    hasher.update(driver_info.as_bytes());
    hasher.update(b"\0");
    if let Some(compiler) = shader_compiler {
        hasher.update(compiler.as_bytes());
    }
    for part in shader_parts {
        hasher.update(b"\0");
        hasher.update(part.as_bytes());
    }
    let digest = hasher.finalize();
    let hex = futureox_design_foundation::hex::encode_lower(&digest[..8]);
    format!("pipeline-cache-{hex}.json")
}

fn load_pipeline_journal(path: &Path) -> Option<std::collections::BTreeMap<String, u64>> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() == 0 || meta.len() > MAX_PIPELINE_JOURNAL_BYTES as u64 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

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
    mode: Option<f64>,
) -> wgpu::RenderPipeline {
    create_planes_entry(
        device,
        module,
        layout,
        if batch { "solidQuad" } else { "quad" },
        if batch {
            "solidPlanesFragment"
        } else {
            "fragmentPlanes"
        },
        batch,
        mode,
    )
}

/// One MRT program writing the four coherent sample planes with the given
/// vertex/fragment entries. `blend` selects the premultiplied source-over
/// destination blend (in-place merge) instead of a full overwrite.
fn create_planes_entry(
    device: &wgpu::Device,
    module: &wgpu::ShaderModule,
    layout: &wgpu::PipelineLayout,
    vertex: &str,
    fragment: &str,
    blend: bool,
    mode: Option<f64>,
) -> wgpu::RenderPipeline {
    let target = wgpu::ColorTargetState {
        format: wgpu::TextureFormat::Rgba8Unorm,
        blend: blend.then_some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
        write_mask: wgpu::ColorWrites::ALL,
    };
    let constants = mode.map(|mode| [("COMPOSITOR_MODE", mode)]);
    let constants: &[(&str, f64)] = constants.as_ref().map_or(&[], |c| c.as_slice());
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(if blend {
            "Vector fused sample planes"
        } else {
            "Vector sample plane seeds"
        }),
        layout: Some(layout),
        vertex: wgpu::VertexState {
            module,
            entry_point: Some(vertex),
            compilation_options: Default::default(),
            buffers: &[],
        },
        fragment: Some(wgpu::FragmentState {
            module,
            entry_point: Some(fragment),
            compilation_options: wgpu::PipelineCompilationOptions {
                constants,
                ..Default::default()
            },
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
const POOLED_FRAME_TEXTURE_BYTES: u64 = 64 * 1024 * 1024;

struct PooledTexture {
    texture: wgpu::Texture,
    view: wgpu::TextureView,
    width: u32,
    height: u32,
    floating: bool,
}

struct ResidentImage {
    key: Arc<str>,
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum GpuPreference {
    Auto,
    Discrete,
    Integrated,
}

fn parse_gpu_preference(raw: Option<&str>) -> Result<GpuPreference, String> {
    match raw {
        None | Some("auto") => Ok(GpuPreference::Auto),
        Some("discrete") => Ok(GpuPreference::Discrete),
        Some("integrated") => Ok(GpuPreference::Integrated),
        Some(_) => Err("CORE_GPU_PREFERENCE must be auto, integrated or discrete".into()),
    }
}

/// Fused coherent-plane programs: one MRT draw writes the same per-plane
/// fragment expression the four single-plane draws encoded, at the same stream
/// position, with the same uniform block. `input_groups` is how many extra
/// per-plane texture groups the shader reads (1 = second input, 2 = third).
#[derive(Clone, Copy)]
enum PlaneProgram {
    Copy,
    Merge15,
    SolidOver,
    Compose3,
    Replace,
}

struct PlanePrograms {
    copy: OnceCell<wgpu::RenderPipeline>,
    merge15: OnceCell<wgpu::RenderPipeline>,
    solid_over: OnceCell<wgpu::RenderPipeline>,
    compose3: OnceCell<wgpu::RenderPipeline>,
    replace: OnceCell<wgpu::RenderPipeline>,
}

impl PlaneProgram {
    fn entry(self) -> &'static str {
        match self {
            PlaneProgram::Copy => "fragmentPlanesCopy",
            PlaneProgram::Merge15 => "fragmentPlanesMerge15",
            PlaneProgram::SolidOver => "fragmentPlanesSolidOver",
            PlaneProgram::Compose3 => "fragmentPlanesCompose3",
            PlaneProgram::Replace => "fragmentPlanesReplace",
        }
    }
    /// Index into `NativeGpu::plane_layouts`: the copy program reads only the
    /// primary `Vector inputs` group, the others add per-plane input groups.
    fn input_groups(self) -> usize {
        match self {
            PlaneProgram::Copy => 0,
            PlaneProgram::Merge15 | PlaneProgram::SolidOver => 1,
            PlaneProgram::Compose3 | PlaneProgram::Replace => 2,
        }
    }
    /// Premultiplied source-over destination attachment (in-place merge).
    fn blend(self) -> bool {
        matches!(self, PlaneProgram::Merge15)
    }
}

fn power_preference_for(preference: GpuPreference) -> wgpu::PowerPreference {
    match preference {
        GpuPreference::Integrated => wgpu::PowerPreference::LowPower,
        GpuPreference::Auto | GpuPreference::Discrete => wgpu::PowerPreference::HighPerformance,
    }
}

/// Rank enumerated adapters by host policy and capability for this renderer.
/// The CPU fallback device is never acceptable because these programs exceed
/// its practical compile budget.
#[cfg(any(windows, test))]
fn adapter_rank_for(device_type: wgpu::DeviceType, preference: GpuPreference) -> Option<u8> {
    match (preference, device_type) {
        (GpuPreference::Integrated, wgpu::DeviceType::IntegratedGpu) => Some(0),
        (GpuPreference::Integrated, wgpu::DeviceType::DiscreteGpu) => Some(1),
        (_, wgpu::DeviceType::DiscreteGpu) => Some(0),
        (_, wgpu::DeviceType::IntegratedGpu) => Some(1),
        (_, wgpu::DeviceType::VirtualGpu) => Some(2),
        (_, wgpu::DeviceType::Other) => Some(3),
        (_, wgpu::DeviceType::Cpu) => None,
    }
}

#[cfg(test)]
fn adapter_rank(device_type: wgpu::DeviceType) -> Option<u8> {
    adapter_rank_for(device_type, GpuPreference::Auto)
}

#[cfg(windows)]
fn best_adapter_for(
    adapters: Vec<wgpu::Adapter>,
    preference: GpuPreference,
) -> Option<wgpu::Adapter> {
    adapters
        .into_iter()
        .filter_map(|adapter| {
            adapter_rank_for(adapter.get_info().device_type, preference).map(|rank| (rank, adapter))
        })
        .min_by_key(|(rank, _)| *rank)
        .map(|(_, adapter)| adapter)
}

/// Request the same adapter capabilities as the WebGPU renderer. The native
/// surface budget is a separate admission bound.
fn native_required_limits(adapter_limits: &wgpu::Limits) -> wgpu::Limits {
    let mut required = wgpu::Limits::default();
    if adapter_limits.max_texture_dimension_2d > required.max_texture_dimension_2d {
        required.max_texture_dimension_2d = adapter_limits.max_texture_dimension_2d;
    }
    if adapter_limits.max_buffer_size > required.max_buffer_size {
        required.max_buffer_size = adapter_limits.max_buffer_size;
    }
    if adapter_limits.max_storage_buffer_binding_size > required.max_storage_buffer_binding_size {
        required.max_storage_buffer_binding_size = adapter_limits.max_storage_buffer_binding_size;
    }
    if adapter_limits.max_color_attachment_bytes_per_sample
        > required.max_color_attachment_bytes_per_sample
    {
        required.max_color_attachment_bytes_per_sample =
            adapter_limits.max_color_attachment_bytes_per_sample;
    }
    required
}

/// Host-owned native surface budget derived from `CORE_GPU_WORKING_BUDGET_MIB`.
/// Defaults to 256 MiB and never widens past the 512 MiB native surface ceiling.
fn native_surface_budget_bytes(raw: Option<&str>) -> Result<u64, String> {
    match raw {
        None | Some("auto") => Ok(DEFAULT_MAX_SURFACES),
        Some(value) => {
            if value.is_empty()
                || value.starts_with('0')
                || !value.bytes().all(|b| b.is_ascii_digit())
            {
                return Err(
                    "CORE_GPU_WORKING_BUDGET_MIB must be auto or an integer from 256 to 4096"
                        .into(),
                );
            }
            let mib: u64 = value.parse().map_err(
                |_| "CORE_GPU_WORKING_BUDGET_MIB must be auto or an integer from 256 to 4096",
            )?;
            if !(256..=4096).contains(&mib) {
                return Err(
                    "CORE_GPU_WORKING_BUDGET_MIB must be auto or an integer from 256 to 4096"
                        .into(),
                );
            }
            Ok((mib * 1024 * 1024).min(MAX_NATIVE_SURFACES_CEILING))
        }
    }
}

fn parse_compile_budget(raw: Option<&str>) -> Result<Option<Duration>, String> {
    match raw {
        None | Some("") | Some("auto") | Some("0") => Ok(None),
        Some(value) => {
            if value.starts_with('0') || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(
                    "FUTUREOX_GPU_COMPILE_BUDGET_MS must be auto, 0, or an integer from 1000 to 1800000"
                        .into(),
                );
            }
            let ms: u64 = value.parse().map_err(|_| {
                "FUTUREOX_GPU_COMPILE_BUDGET_MS must be auto, 0, or an integer from 1000 to 1800000"
            })?;
            if !(1_000..=1_800_000).contains(&ms) {
                return Err(
                    "FUTUREOX_GPU_COMPILE_BUDGET_MS must be auto, 0, or an integer from 1000 to 1800000"
                        .into(),
                );
            }
            Ok(Some(Duration::from_millis(ms)))
        }
    }
}

impl NativeGpu {
    pub async fn new(backends: wgpu::Backends) -> Result<Self, String> {
        let gpu_preference =
            parse_gpu_preference(std::env::var("CORE_GPU_PREFERENCE").ok().as_deref())?;
        let surface_budget_bytes = native_surface_budget_bytes(
            std::env::var("CORE_GPU_WORKING_BUDGET_MIB").ok().as_deref(),
        )?;
        let compile_budget = parse_compile_budget(
            std::env::var("FUTUREOX_GPU_COMPILE_BUDGET_MS")
                .ok()
                .as_deref(),
        )?;
        let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
        descriptor.backends = backends;
        // wgpu only reads its compile-time DX12 backend options through
        // `from_env*()`; this host-owned switch makes the compiler choice
        // deterministic (FXC by default) instead of machine-dependent.
        #[cfg(windows)]
        let shader_compiler = {
            let (compiler, label) = compiler_from_env();
            descriptor.backend_options.dx12.shader_compiler = compiler;
            Some(label)
        };
        #[cfg(not(windows))]
        let shader_compiler: Option<&'static str> = None;
        let instance = wgpu::Instance::new(descriptor);
        let power_preference = power_preference_for(gpu_preference);
        let adapter = {
            #[cfg(windows)]
            {
                // Both DX12 and Vulkan expose the same hardware on Windows, and
                // Vulkan enumerates first. Its vendor compiler needs minutes for
                // these large vector programs, so an auto instance prefers the
                // DX12 adapter; explicit single-backend requests are unaffected.
                let preferred = if backends.contains(wgpu::Backends::DX12) {
                    best_adapter_for(
                        instance.enumerate_adapters(wgpu::Backends::DX12).await,
                        gpu_preference,
                    )
                } else {
                    None
                };
                match preferred {
                    Some(adapter) => adapter,
                    None => instance
                        .request_adapter(&wgpu::RequestAdapterOptions {
                            power_preference,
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
                        power_preference,
                        force_fallback_adapter: false,
                        compatible_surface: None,
                        ..Default::default()
                    })
                    .await
                    .map_err(|e| format!("No native GPU adapter: {e}"))?
            }
        };
        let info = adapter.get_info();
        // Timestamp diagnostics are opt-in twice over: the host must ask, and
        // the adapter must expose both the query feature and the encoder-level
        // writes this path uses. Otherwise nothing is requested and the
        // default device is described exactly as before.
        let adapter_features = adapter.features();
        let timings_requested = gpu_timestamps_from_env();
        let timestamps = timings_requested
            && adapter_features.contains(wgpu::Features::TIMESTAMP_QUERY)
            && adapter_features.contains(wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS);
        if timings_requested && !timestamps {
            eprintln!("gpu_timings unavailable=adapter");
        }
        let required_features = if timestamps {
            wgpu::Features::TIMESTAMP_QUERY | wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS
        } else {
            wgpu::Features::empty()
        };
        let required_limits = native_required_limits(&adapter.limits());
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("Core self-developed vector engine"),
                required_features,
                required_limits,
                ..Default::default()
            })
            .await
            .map_err(|e| format!("Native GPU device: {e}"))?;
        let timings = timestamps.then(|| {
            let size = u64::from(TIMESTAMP_MARKS) * u64::from(wgpu::QUERY_SIZE);
            GpuTimings {
                query_set: device.create_query_set(&wgpu::QuerySetDescriptor {
                    label: Some("GPU timing marks"),
                    ty: wgpu::QueryType::Timestamp,
                    count: TIMESTAMP_MARKS,
                }),
                resolve: device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("GPU timing resolve"),
                    size,
                    usage: wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
                    mapped_at_creation: false,
                }),
                readback: device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("GPU timing readback"),
                    size,
                    usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                    mapped_at_creation: false,
                }),
                period_ns: queue.get_timestamp_period(),
            }
        });
        let errors = Arc::new(Mutex::new(Vec::new()));
        let device_lost = Arc::new(AtomicBool::new(false));
        let sink = errors.clone();
        device.on_uncaptured_error(Arc::new(move |e| {
            if let Ok(mut errors) = sink.lock()
                && errors.len() < 32
            {
                errors.push(e.to_string());
            }
        }));
        let sink = errors.clone();
        let lost_flag = device_lost.clone();
        device.set_device_lost_callback(move |reason, message| {
            lost_flag.store(true, Ordering::SeqCst);
            if let Ok(mut errors) = sink.lock()
                && errors.len() < 32
            {
                errors.push(format!("GPU device lost ({reason:?}): {message}"));
            }
        });
        let lazy_dx12 = cfg!(windows) && info.backend == wgpu::Backend::Dx12;
        let commands_per_submission = if lazy_dx12 {
            DX12_COMMANDS_PER_SUBMISSION
        } else {
            COMMANDS_PER_SUBMISSION
        };
        let shader_sources: (Cow<'static, str>, Cow<'static, str>, Cow<'static, str>) = (
            Cow::Borrowed(VECTOR_SHADER),
            Cow::Borrowed(BYTE_VECTOR_SHADER),
            Cow::Owned(futureox_design_kernel::gpu::area_shader()),
        );
        #[cfg(windows)]
        let shader_sources: (Cow<'static, str>, Cow<'static, str>, Cow<'static, str>) = if lazy_dx12
        {
            let dx12 = crate::dx12_shader::sources()?;
            (
                Cow::Owned(dx12.vector),
                Cow::Owned(dx12.byte_vector),
                Cow::Owned(dx12.area),
            )
        } else {
            shader_sources
        };
        let (vector_source, byte_source, area_source) = shader_sources;
        // Specialize before fingerprinting the program for the device cache.
        let byte_source =
            if std::env::var("FUTUREOX_GPU_ZERO_PHASE_SAMPLING").is_ok_and(|value| value == "1") {
                Cow::Owned(byte_source.replacen(
                    "const SMP_POINT_FAST:bool=false;",
                    "const SMP_POINT_FAST:bool=true;",
                    1,
                ))
            } else {
                byte_source
            };
        let slide_source = include_str!("../../design-gpu-packet/shaders/slide-blur.wgsl");
        let filter_source = exact_filter_shader();
        let compile_journal = std::env::var_os("FUTUREOX_PIPELINE_CACHE_DIR")
            .map(PathBuf::from)
            .filter(|dir| dir.is_absolute())
            .map(|dir| {
                PipelineCompileJournal::open(dir.join(pipeline_cache_filename(
                    info.vendor,
                    info.device,
                    info.backend,
                    &info.driver,
                    &info.driver_info,
                    shader_compiler,
                    &[
                        vector_source.as_ref(),
                        byte_source.as_ref(),
                        area_source.as_ref(),
                        filter_source.as_str(),
                        SOLID_BATCH_SHADER,
                        slide_source,
                    ],
                )))
            });
        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Shared self-developed vector WGSL"),
            source: wgpu::ShaderSource::Wgsl(vector_source),
        });
        let byte_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Byte-surface vector program"),
            source: wgpu::ShaderSource::Wgsl(byte_source),
        });
        let solid_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Instanced solid-batch vector program"),
            source: wgpu::ShaderSource::Wgsl(SOLID_BATCH_SHADER.into()),
        });
        let float_filter_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Exact rational filter program"),
            source: wgpu::ShaderSource::Wgsl(filter_source.into()),
        });
        let area_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Analytic interval coverage"),
            source: wgpu::ShaderSource::Wgsl(area_source),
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
        // One texture per coherent sample plane for a plane set's second and
        // third logical input. The slots mirror `Vector inputs` so the fused
        // fragment reads planeA<i>/planeB<i> exactly where the single-plane
        // draw read sourceA..sourceD.
        let plane_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Coherent plane inputs"),
            entries: &[1, 2, 3, 5].map(|binding| wgpu::BindGroupLayoutEntry {
                binding,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            }),
        });
        let plane_layouts = [
            device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Coherent plane primary inputs"),
                bind_group_layouts: &[Some(&layout)],
                ..Default::default()
            }),
            device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Coherent plane two input sets"),
                bind_group_layouts: &[Some(&layout), Some(&plane_layout)],
                ..Default::default()
            }),
            device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Coherent plane three input sets"),
                bind_group_layouts: &[Some(&layout), Some(&plane_layout), Some(&plane_layout)],
                ..Default::default()
            }),
        ];
        let pipeline = |solid: bool,
                        over: bool,
                        format: wgpu::TextureFormat,
                        area: bool,
                        exact_mode: Option<f64>| {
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
        let solid = pipeline(true, false, wgpu::TextureFormat::Rgba8Unorm, false, None);
        let solid_over = pipeline(true, true, wgpu::TextureFormat::Rgba8Unorm, false, None);
        let planes_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Vector solid sample planes"),
            bind_group_layouts: &[Some(&layout), Some(&solid_layout)],
            ..Default::default()
        });
        let solid_planes =
            create_planes_pipeline(&device, &solid_module, &planes_layout, true, None);
        let paint_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Vector sample plane seeds"),
            bind_group_layouts: &[Some(&layout)],
            ..Default::default()
        });
        // DX12 compiles these the moment they are first drawn; the all-mode
        // byte fragment needs tens of minutes and would fail every init budget.
        let compose = if lazy_dx12 {
            let compose_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Vector compose programs"),
                bind_group_layouts: &[Some(&layout)],
                ..Default::default()
            });
            ComposePipelines::PerMode {
                module: byte_module.clone(),
                layout: compose_layout,
                paint: Box::new(std::array::from_fn(|_| OnceCell::new())),
                over: Box::new(std::array::from_fn(|_| OnceCell::new())),
                planes: Box::new(std::array::from_fn(|_| OnceCell::new())),
            }
        } else {
            ComposePipelines::Generic {
                paint: pipeline(false, false, wgpu::TextureFormat::Rgba8Unorm, false, None),
                over: pipeline(false, true, wgpu::TextureFormat::Rgba8Unorm, false, None),
                planes: create_planes_pipeline(&device, &byte_module, &paint_layout, false, None),
            }
        };
        let float_filter_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Exact rational filter"),
            bind_group_layouts: &[Some(&layout)],
            ..Default::default()
        });
        let float_paint = if matches!(info.backend, wgpu::Backend::Metal | wgpu::Backend::Dx12) {
            // Compile only the float passes this frame actually uses instead of
            // the generic all-mode float fragment.
            let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: None,
                bind_group_layouts: &[Some(&layout)],
                ..Default::default()
            });
            FloatPaintPipelines::PerMode {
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
        let area = OnceCell::new();
        let byte_area = OnceCell::new();
        let area_stage = if lazy_dx12 {
            let area_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Analytic interval programs"),
                bind_group_layouts: &[Some(&layout)],
                ..Default::default()
            });
            Some((area_module.clone(), area_layout))
        } else {
            let _ = area.set(pipeline(
                false,
                false,
                wgpu::TextureFormat::Rgba32Float,
                true,
                None,
            ));
            let _ = byte_area.set(pipeline(
                false,
                false,
                wgpu::TextureFormat::Rgba8Unorm,
                true,
                None,
            ));
            None
        };
        let byte_motion = OnceCell::new();
        let byte_zoom = OnceCell::new();
        let byte_exact_module = if lazy_dx12 {
            let exact_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Byte exact programs"),
                bind_group_layouts: &[Some(&layout)],
                ..Default::default()
            });
            Some((module.clone(), exact_layout))
        } else {
            let _ = byte_motion.set(pipeline(
                false,
                false,
                wgpu::TextureFormat::Rgba8Unorm,
                false,
                Some(61.),
            ));
            let _ = byte_zoom.set(pipeline(
                false,
                false,
                wgpu::TextureFormat::Rgba8Unorm,
                false,
                Some(62.),
            ));
            None
        };
        let slide_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Integer sliding box blur"),
            source: wgpu::ShaderSource::Wgsl(slide_source.into()),
        });
        let slide_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Sliding box"),
            entries: &[
                buffer_entry(
                    0,
                    wgpu::BufferBindingType::Uniform,
                    1024,
                    wgpu::ShaderStages::COMPUTE,
                ),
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
        let slide_pipeline_layout =
            device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Sliding box"),
                bind_group_layouts: &[Some(&slide_layout)],
                immediate_size: 0,
            });
        let slide_pipeline = |label, entry_point| {
            device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some(label),
                layout: Some(&slide_pipeline_layout),
                module: &slide_module,
                entry_point: Some(entry_point),
                compilation_options: Default::default(),
                cache: None,
            })
        };
        let slide_box = slide_pipeline("Sliding box", "slideBox");
        let slide_box_tiled = [
            slide_pipeline("Sliding box 16x16 shared", "slideBoxTiled"),
            slide_pipeline("Sliding box 16-tap sums", "slideBoxTiledBlocks"),
        ];
        let make_blank = |floating: bool| {
            let texture = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("Blank sentinel"),
                size: wgpu::Extent3d {
                    width: 1,
                    height: 1,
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
                    | if floating {
                        wgpu::TextureUsages::empty()
                    } else {
                        wgpu::TextureUsages::STORAGE_BINDING
                    },
                view_formats: &[],
            });
            let view = texture.create_view(&Default::default());
            (texture, view)
        };
        let blank_byte = make_blank(false);
        let blank_float = make_blank(true);
        if let Some(error) = scope.pop().await {
            return Err(format!("Native vector pipeline: {error}"));
        }
        Ok(Self {
            device,
            queue,
            layout,
            solid_layout,
            float_paint,
            float_filter_module,
            float_filter_layout,
            float_filter: OnceCell::new(),
            byte_motion,
            byte_zoom,
            byte_exact_module,
            area,
            byte_area,
            area_module: area_stage,
            compose,
            solid,
            solid_over,
            solid_planes,
            plane_module: byte_module.clone(),
            plane_layout,
            plane_layouts,
            plane_programs: PlanePrograms {
                copy: OnceCell::new(),
                merge15: OnceCell::new(),
                solid_over: OnceCell::new(),
                compose3: OnceCell::new(),
                replace: OnceCell::new(),
            },
            plane_fusion: std::cell::Cell::new(plane_fusion_from_env()),
            slide_layout,
            slide_box,
            slide_box_tiled,
            compile_journal,
            errors,
            device_lost,
            surface_budget_bytes,
            commands_per_submission,
            compile_budget,
            frame_compile_elapsed: std::cell::Cell::new(Duration::ZERO),
            description: AdapterDescription {
                name: info.name,
                backend: format!("{:?}", info.backend),
                device_type: format!("{:?}", info.device_type),
                shader_compiler: shader_compiler.map(str::to_owned),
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
            blank_byte,
            blank_float,
            pooled_frame_textures: std::cell::RefCell::new(Vec::new()),
            pooled_frame_texture_bytes: std::cell::Cell::new(0),
            resident_curves: std::cell::RefCell::new(None),
            uniform_mirror: std::cell::RefCell::new(Vec::new()),
            instance_mirror: std::cell::RefCell::new(Vec::new()),
            curve_upload_bytes: std::cell::Cell::new(0),
            uniform_upload_bytes: std::cell::Cell::new(0),
            instance_upload_bytes: std::cell::Cell::new(0),
            timings,
            pipelined_readback: pipelined_readback_from_env(),
        })
    }
    fn begin_lazy_compile(&self) -> Result<Instant, String> {
        if let Some(budget) = self.compile_budget
            && self.frame_compile_elapsed.get() >= budget
        {
            return Err("GPU shader compile budget exceeded".into());
        }
        eprintln!("FUTUREOX_NATIVE_PROGRESS compiling");
        Ok(Instant::now())
    }
    fn finish_lazy_compile(&self, label: &str, started: Instant) {
        let elapsed = started.elapsed();
        self.frame_compile_elapsed
            .set(self.frame_compile_elapsed.get() + elapsed);
        if let Some(journal) = &self.compile_journal {
            journal.record(label, elapsed);
        }
        eprintln!("FUTUREOX_NATIVE_PROGRESS compiled");
    }
    fn float_filter_pipeline(&self) -> Result<&wgpu::RenderPipeline, String> {
        if let Some(pipeline) = self.float_filter.get() {
            return Ok(pipeline);
        }
        let started = self.begin_lazy_compile()?;
        let pipeline = create_vector_pipeline(
            &self.device,
            &self.float_filter_module,
            &self.float_filter_layout,
            FLOAT_PAINT_OPTIONS,
        );
        self.finish_lazy_compile("float_filter", started);
        self.check_errors()?;
        Ok(self.float_filter.get_or_init(|| pipeline))
    }
    fn float_paint_pipeline(&self, raw_mode: f32) -> Result<&wgpu::RenderPipeline, String> {
        match &self.float_paint {
            FloatPaintPipelines::Generic(pipeline) => Ok(pipeline),
            FloatPaintPipelines::PerMode {
                module,
                layout,
                by_mode,
            } => {
                let mode = float_paint_mode(raw_mode)?;
                let slot = &by_mode[mode];
                if let Some(pipeline) = slot.get() {
                    return Ok(pipeline);
                }
                let started = self.begin_lazy_compile()?;
                let pipeline = create_vector_pipeline(
                    &self.device,
                    module,
                    layout,
                    VectorPipelineOptions {
                        exact_mode: Some(mode as f64),
                        ..FLOAT_PAINT_OPTIONS
                    },
                );
                self.finish_lazy_compile(&format!("float_mode_{mode}"), started);
                // Native wgpu reports pipeline creation errors through the
                // existing uncaptured-error callback. Only cache success.
                self.check_errors()?;
                Ok(slot.get_or_init(|| pipeline))
            }
        }
    }

    fn byte_paint_pipeline(
        &self,
        raw_mode: f32,
        over: bool,
    ) -> Result<&wgpu::RenderPipeline, String> {
        match &self.compose {
            ComposePipelines::Generic {
                paint,
                over: over_pipe,
                ..
            } => Ok(if over { over_pipe } else { paint }),
            ComposePipelines::PerMode {
                module,
                layout,
                paint,
                over: over_table,
                ..
            } => {
                let mode = float_paint_mode(raw_mode)?;
                let slots = if over { over_table } else { paint };
                let slot = &slots[mode];
                if let Some(pipeline) = slot.get() {
                    return Ok(pipeline);
                }
                let started = self.begin_lazy_compile()?;
                let pipeline = create_vector_pipeline(
                    &self.device,
                    module,
                    layout,
                    VectorPipelineOptions {
                        solid: false,
                        over,
                        format: wgpu::TextureFormat::Rgba8Unorm,
                        area: false,
                        exact_mode: Some(mode as f64),
                    },
                );
                self.finish_lazy_compile(
                    &format!("byte_{}_{mode}", if over { "over" } else { "paint" }),
                    started,
                );
                self.check_errors()?;
                Ok(slot.get_or_init(|| pipeline))
            }
        }
    }
    fn byte_planes_pipeline(&self, raw_mode: f32) -> Result<&wgpu::RenderPipeline, String> {
        match &self.compose {
            ComposePipelines::Generic { planes, .. } => Ok(planes),
            ComposePipelines::PerMode {
                module,
                layout,
                planes,
                ..
            } => {
                let mode = float_paint_mode(raw_mode)?;
                let slot = &planes[mode];
                if let Some(pipeline) = slot.get() {
                    return Ok(pipeline);
                }
                let started = self.begin_lazy_compile()?;
                let pipeline =
                    create_planes_pipeline(&self.device, module, layout, false, Some(mode as f64));
                self.finish_lazy_compile(&format!("byte_planes_{mode}"), started);
                self.check_errors()?;
                Ok(slot.get_or_init(|| pipeline))
            }
        }
    }
    fn byte_exact_pipeline(&self, mode: u32) -> Result<&wgpu::RenderPipeline, String> {
        let slot = if mode == 61 {
            &self.byte_motion
        } else {
            &self.byte_zoom
        };
        if let Some(pipeline) = slot.get() {
            return Ok(pipeline);
        }
        let (module, layout) = self
            .byte_exact_module
            .as_ref()
            .ok_or("Byte exact program is not staged for lazy compilation")?;
        let started = self.begin_lazy_compile()?;
        let pipeline = create_vector_pipeline(
            &self.device,
            module,
            layout,
            VectorPipelineOptions {
                solid: false,
                over: false,
                format: wgpu::TextureFormat::Rgba8Unorm,
                area: false,
                exact_mode: Some(mode as f64),
            },
        );
        self.finish_lazy_compile(&format!("byte_exact_{mode}"), started);
        self.check_errors()?;
        Ok(slot.get_or_init(|| pipeline))
    }

    fn area_pipeline(&self, floating: bool) -> Result<&wgpu::RenderPipeline, String> {
        let slot = if floating {
            &self.area
        } else {
            &self.byte_area
        };
        if let Some(pipeline) = slot.get() {
            return Ok(pipeline);
        }
        let (module, layout) = self
            .area_module
            .as_ref()
            .ok_or("Analytic interval program is not staged for lazy compilation")?;
        let started = self.begin_lazy_compile()?;
        let pipeline = create_vector_pipeline(
            &self.device,
            module,
            layout,
            VectorPipelineOptions {
                solid: false,
                over: false,
                format: if floating {
                    wgpu::TextureFormat::Rgba32Float
                } else {
                    wgpu::TextureFormat::Rgba8Unorm
                },
                area: true,
                exact_mode: None,
            },
        );
        self.finish_lazy_compile(if floating { "area_float" } else { "area_byte" }, started);
        self.check_errors()?;
        Ok(slot.get_or_init(|| pipeline))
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
        self.pooled_frame_textures.get_mut().clear();
        self.pooled_frame_texture_bytes.set(0);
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
    /// Returns true once wgpu has reported device loss (for example Windows
    /// WDDM TDR `DXGI_ERROR_DEVICE_REMOVED`), signalling callers to clear
    /// cached tile surfaces and recreate the device.
    pub fn is_device_lost(&self) -> bool {
        self.device_lost.load(Ordering::SeqCst)
    }
    pub fn surface_budget_bytes(&self) -> u64 {
        self.surface_budget_bytes
    }
    /// Enables or disables the fused coherent-plane programs (one MRT draw and
    /// pass per non-batched operation instead of four). Disabled keeps the
    /// historical per-plane draws; exactness gates render one scene both ways
    /// and require identical bytes with fewer passes when enabled.
    pub fn set_plane_fusion(&mut self, enabled: bool) {
        self.plane_fusion.set(enabled);
    }
    pub fn plane_fusion(&self) -> bool {
        self.plane_fusion.get()
    }
    /// Fused coherent-plane program for `program`, compiled on first use. DX12
    /// compiles on first draw; Metal and Vulkan also pay only if a scene uses
    /// the program, so untouched frames keep today's init cost.
    fn plane_program(&self, program: PlaneProgram) -> Result<&wgpu::RenderPipeline, String> {
        let slot = match program {
            PlaneProgram::Copy => &self.plane_programs.copy,
            PlaneProgram::Merge15 => &self.plane_programs.merge15,
            PlaneProgram::SolidOver => &self.plane_programs.solid_over,
            PlaneProgram::Compose3 => &self.plane_programs.compose3,
            PlaneProgram::Replace => &self.plane_programs.replace,
        };
        if let Some(pipeline) = slot.get() {
            return Ok(pipeline);
        }
        let pipeline = create_planes_entry(
            &self.device,
            &self.plane_module,
            &self.plane_layouts[program.input_groups()],
            "quad",
            program.entry(),
            program.blend(),
            None,
        );
        self.check_errors()?;
        Ok(slot.get_or_init(|| pipeline))
    }
    /// Surface for the tile cache to observe asynchronous device errors after
    /// sub-frame compositions without re-entering the device borrow.
    pub(crate) fn check_public_errors(&self) -> Result<(), String> {
        self.check_errors()
    }
    fn check_errors(&self) -> Result<(), String> {
        let mut errors = self.errors.lock().map_err(|_| "GPU error state poisoned")?;
        if self.is_device_lost() {
            let detail = std::mem::take(&mut *errors).join("\n");
            return Err(if detail.is_empty() {
                "GPU_DEVICE_LOST: GPU device was lost".into()
            } else {
                format!("GPU_DEVICE_LOST: {detail}")
            });
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(std::mem::take(&mut *errors).join("\n"))
        }
    }
    const CURVE_PAGE_WORDS: usize = 1024;

    /// Coalesce dirty fixed-size curve pages and trim unchanged boundary words.
    /// Every comparison checks exact IEEE-754 `u32` bit patterns (`f32::to_bits`).
    fn diff_curve_word_pages(
        resident: &[u32],
        words: &[f32],
        page_words: usize,
    ) -> Vec<(usize, usize)> {
        let step = page_words.max(1);
        let prev_len = resident.len();
        let mut spans = Vec::new();
        let mut run_start: Option<usize> = None;
        let mut run_end = 0usize;
        let flush = |r_start: usize, r_end: usize, spans: &mut Vec<(usize, usize)>| {
            if r_start >= r_end {
                return;
            }
            let mirror_slice = if r_start < prev_len {
                &resident[r_start..r_end.min(prev_len)]
            } else {
                &[]
            };
            if let Some((rel_first, rel_end)) = futureox_design_kernel::native_accel::diff_f32_words(
                mirror_slice,
                &words[r_start..r_end],
            ) {
                spans.push((r_start + rel_first, r_start + rel_end));
            }
        };
        let mut p_start = 0usize;
        while p_start < words.len() {
            let p_end = (p_start + step).min(words.len());
            let dirty = p_end > prev_len
                || futureox_design_kernel::native_accel::diff_f32_words(
                    &resident[p_start..p_end],
                    &words[p_start..p_end],
                )
                .is_some();
            if dirty {
                if run_start.is_none() {
                    run_start = Some(p_start);
                }
                run_end = p_end;
            } else if let Some(r_start) = run_start.take() {
                flush(r_start, run_end, &mut spans);
            }
            p_start = p_end;
        }
        if let Some(r_start) = run_start {
            flush(r_start, run_end, &mut spans);
        }
        spans
    }

    /// Keep one storage buffer for analytic segments. Identical pan/drag words
    /// skip the upload; dirty 4 KiB pages coalesce and trim to exact spans.
    fn sync_curves(&self, values: &[f32]) -> (wgpu::Buffer, usize, usize) {
        let empty = [0.; 4];
        let words = if values.is_empty() {
            &empty[..]
        } else {
            values
        };
        let logical = words.len() * 4;
        let mut resident = self.resident_curves.borrow_mut();
        let replace = resident
            .as_ref()
            .is_none_or(|entry| entry.capacity < logical);
        if replace {
            let capacity = logical.max(16);
            let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("Monotone analytic segments"),
                size: capacity as u64,
                usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            let bytes = upload_float_bytes(words);
            self.queue.write_buffer(&buffer, 0, bytes.as_ref());
            let mut mirror = vec![0_u32; words.len()];
            futureox_design_kernel::native_accel::copy_f32_bits_to_u32(words, &mut mirror);
            *resident = Some(ResidentWords {
                buffer: buffer.clone(),
                capacity,
                words: mirror,
            });
            return (buffer, capacity, logical);
        }
        let entry = resident.as_mut().unwrap();
        if full_buffer_upload() {
            let bytes = upload_float_bytes(words);
            self.queue.write_buffer(&entry.buffer, 0, bytes.as_ref());
            entry.words.resize(words.len(), 0);
            futureox_design_kernel::native_accel::copy_f32_bits_to_u32(words, &mut entry.words);
            return (entry.buffer.clone(), entry.capacity, logical);
        }
        let spans = Self::diff_curve_word_pages(&entry.words, words, Self::CURVE_PAGE_WORDS);
        if spans.is_empty() {
            return (entry.buffer.clone(), entry.capacity, 0);
        }
        let mut uploaded = 0usize;
        for (first, end) in spans {
            let bytes = upload_float_bytes(&words[first..end]);
            self.queue
                .write_buffer(&entry.buffer, (first * 4) as u64, bytes.as_ref());
            if entry.words.len() < end {
                entry.words.resize(end, 0);
            }
            futureox_design_kernel::native_accel::copy_f32_bits_to_u32(
                &words[first..end],
                &mut entry.words[first..end],
            );
            uploaded += (end - first) * 4;
        }
        (entry.buffer.clone(), entry.capacity, uploaded)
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
    reusable: bool,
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
    bind_groups: rustc_hash::FxHashMap<[usize; 4], wgpu::BindGroup>,
    /// Second/third per-plane input sets (mask, snapshot or destination
    /// surfaces) keyed by the four sample-plane texture ids.
    plane_binds: rustc_hash::FxHashMap<[usize; 4], wgpu::BindGroup>,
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
    persistent_ids: HashMap<Arc<str>, usize>,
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

fn unpad_readback_slot(mapped: &[u8], slot: &ReadbackSlot) -> Result<Vec<u8>, String> {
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
    unpad_readback_rows(span, row, stride)
}

/// Split one mapped staging range into per-rectangle tightly packed bytes.
/// Rows are unpadded exactly as [`Frame::read_surface_rect`] unpads them.
pub(crate) fn split_mapped_rects(
    mapped: &[u8],
    slots: &[ReadbackSlot],
) -> Result<Vec<Vec<u8>>, String> {
    let mut out = Vec::with_capacity(slots.len());
    for slot in slots {
        out.push(unpad_readback_slot(mapped, slot)?);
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
        unpad_readback_slot(&self.view, slot)
    }
}

impl Drop for ReadbackMapping<'_> {
    fn drop(&mut self) {
        self.buffer.unmap();
    }
}
pub(crate) fn extend_floats(out: &mut Vec<u8>, data: &[f32]) {
    futureox_design_kernel::native_accel::extend_f32_le_bytes(out, data);
}
pub(crate) fn floats(data: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() * 4);
    extend_floats(&mut out, data);
    out
}

/// Bytes for a synchronous float upload. Little-endian hosts borrow the exact
/// IEEE-754 bytes already held by `data`; big-endian hosts keep the explicit
/// `to_le_bytes` conversion. The queue copies upload bytes during the call, so
/// callers must not reuse `data` until that write returns.
#[inline]
fn upload_float_bytes(data: &[f32]) -> Cow<'_, [u8]> {
    upload_float_bytes_for(data, cfg!(target_endian = "little"))
}

#[inline]
fn upload_float_bytes_for(data: &[f32], little_endian: bool) -> Cow<'_, [u8]> {
    if little_endian {
        if let Some(bytes) = futureox_design_kernel::native_accel::f32_le_bytes(data) {
            return Cow::Borrowed(bytes);
        }
    }
    Cow::Owned(floats(data))
}

/// Bytes that must be copied so the device image of `gpu` matches `next` on
/// `0..next.len()`. A matching prefix or suffix stays where it is. Lengths are
/// multiples of 4; the returned range is too. `None` means every index the
/// next submission reads is already on the device.
pub(crate) fn resident_upload_span(gpu: &[u8], next: &[u8]) -> Option<(usize, usize)> {
    futureox_design_kernel::native_accel::diff_span_4b(gpu, next)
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
        let bytes = upload_float_bytes(next);
        queue.write_buffer(buffer, 0, bytes.as_ref());
        mirror.resize(next.len(), 0);
        futureox_design_kernel::native_accel::copy_f32_bits_to_u32(next, mirror);
        return bytes.len();
    }
    let Some((first, end)) = futureox_design_kernel::native_accel::diff_f32_words(mirror, next)
    else {
        return 0;
    };
    let bytes = upload_float_bytes(&next[first..end]);
    queue.write_buffer(buffer, (first * 4) as u64, bytes.as_ref());
    if mirror.len() < end {
        mirror.resize(end, 0);
    }
    futureox_design_kernel::native_accel::copy_f32_bits_to_u32(
        &next[first..end],
        &mut mirror[first..end],
    );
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
/// Attachment for one coherent sample plane a fused program overwrites
/// completely: the transparent clear the four single-target passes opened with.
fn clear_planes_attachment(view: &wgpu::TextureView) -> wgpu::RenderPassColorAttachment<'_> {
    wgpu::RenderPassColorAttachment {
        view,
        depth_slice: None,
        resolve_target: None,
        ops: wgpu::Operations {
            load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
            store: wgpu::StoreOp::Store,
        },
    }
}
fn plane_bind_entry(binding: u32, view: &wgpu::TextureView) -> wgpu::BindGroupEntry<'_> {
    wgpu::BindGroupEntry {
        binding,
        resource: wgpu::BindingResource::TextureView(view),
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
        gpu.frame_compile_elapsed.set(Duration::ZERO);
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
                (
                    uniform,
                    instances,
                    Vec::with_capacity(UNIFORM_BYTES as usize),
                )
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
        // The first encoder is the one every later `submit` drains first, so
        // this mark brackets the frame's whole encode on the GPU timeline.
        let mut first_encoder = gpu.device.create_command_encoder(&Default::default());
        if let Some(timings) = gpu.timings.as_ref() {
            first_encoder.write_timestamp(&timings.query_set, TIMESTAMP_ENCODE_START);
        }
        let mut frame = Self {
            gpu,
            color,
            floating,
            software_raster: software_raster && !floating,
            encoder: Some(first_encoder),
            textures: Vec::new(),
            uniform: Some(uniform),
            uniforms,
            curves,
            instances: Some(instances),
            instance_data: Vec::new(),
            instance_uploaded: 0,
            bind_groups: rustc_hash::FxHashMap::default(),
            plane_binds: rustc_hash::FxHashMap::default(),
            solid_bind: OnceCell::new(),
            pending_target: None,
            pending_draws: Vec::with_capacity(gpu.commands_per_submission),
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
        // Reuse the device's immutable transparent-zero 1x1 sentinel instead
        // of allocating a new GPU texture on every frame/tile compose.
        let (blank_tex, blank_view) = if floating {
            (&gpu.blank_float.0, &gpu.blank_float.1)
        } else {
            (&gpu.blank_byte.0, &gpu.blank_byte.1)
        };
        let blank_bytes: u64 = if floating { 16 } else { 4 };
        frame.textures.push(Texture {
            texture: blank_tex.clone(),
            view: blank_view.clone(),
            width: 1,
            height: 1,
            busy: true,
            floating,
            reusable: false,
        });
        frame.bytes += blank_bytes;
        frame.ledger.alloc(GpuMemoryCategory::Texture, blank_bytes);
        frame.ledger_frame_textures += blank_bytes;
        frame.blank = Surface {
            id: 0,
            rect: Rect::new(0, 0, 1, 1),
        };
        if gpu.ledger.needs_free() {
            gpu.pooled_frame_textures.borrow_mut().clear();
            gpu.pooled_frame_texture_bytes.set(0);
        }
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
            // Bind device-resident images into `frame.textures` lazily on first
            // hit in `persistent_surface` instead of copying every cached entry
            // and cloning/rehashing all image keys on every tile compose.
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
        if let Some(&id) = self.persistent_ids.get(key) {
            if let Some(entry) = self.gpu.image_textures.borrow_mut().get_mut(key) {
                entry.last_used = generation;
            }
            let texture = self.textures.get(id)?;
            return Some(Surface {
                id,
                rect: Rect::new(0, 0, texture.width, texture.height),
            });
        }
        let (shared_key, texture, view, width, height, floating) = {
            let mut persistent = self.gpu.image_textures.borrow_mut();
            let entry = persistent.get_mut(key)?;
            entry.last_used = generation;
            (
                Arc::clone(&entry.key),
                entry.texture.clone(),
                entry.view.clone(),
                entry.width,
                entry.height,
                entry.floating,
            )
        };
        let id = self.textures.len();
        self.persistent_ids.insert(shared_key, id);
        self.textures.push(Texture {
            texture,
            view,
            width,
            height,
            busy: true,
            floating,
            reusable: false,
        });
        Some(Surface {
            id,
            rect: Rect::new(0, 0, width, height),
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
        let shared_key: Arc<str> = Arc::from(key);
        self.gpu.image_textures.borrow_mut().insert(
            Arc::clone(&shared_key),
            ResidentImage {
                key: Arc::clone(&shared_key),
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
        self.persistent_ids.insert(shared_key, id);
        self.textures.push(Texture {
            texture,
            view,
            width: rect.w,
            height: rect.h,
            busy: true,
            floating,
            reusable: false,
        });
        self.bytes += bytes;
        Ok(Surface { id, rect })
    }
    pub fn acquire(&mut self, rect: Rect) -> Result<Surface, String> {
        self.acquire_impl(rect, true, self.floating)
    }
    pub fn snapshot(&mut self, source: Surface) -> Result<Surface, String> {
        self.commands += 1;
        if self.commands > self.command_limit {
            return Err("Native GPU command budget exceeded".into());
        }
        self.flush_pending_draws();
        let target = self.acquire_impl(source.rect, true, self.textures[source.id].floating)?;
        let image = |id: usize| wgpu::TexelCopyTextureInfo {
            texture: &self.textures[id].texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        };
        self.encoder.as_mut().unwrap().copy_texture_to_texture(
            image(source.id),
            image(target.id),
            wgpu::Extent3d {
                width: source.rect.w,
                height: source.rect.h,
                depth_or_array_layers: 1,
            },
        );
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
        if self.bytes + required > self.gpu.surface_budget_bytes {
            self.ledger.note_rejection(required);
            return Err(format!(
                "GPU surface budget exceeds {} MiB",
                self.gpu.surface_budget_bytes / (1024 * 1024)
            ));
        }
        let pooled = if reuse {
            let mut pool = self.gpu.pooled_frame_textures.borrow_mut();
            pool.iter()
                .position(|t| t.floating == floating && t.width == rect.w && t.height == rect.h)
                .map(|idx| {
                    let hit = pool.swap_remove(idx);
                    self.gpu
                        .pooled_frame_texture_bytes
                        .set(self.gpu.pooled_frame_texture_bytes.get().saturating_sub(required));
                    (hit.texture, hit.view)
                })
        } else {
            None
        };
        let (texture, view) = match pooled {
            Some(pair) => pair,
            None => {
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
                        | if floating {
                            wgpu::TextureUsages::empty()
                        } else {
                            wgpu::TextureUsages::STORAGE_BINDING
                        },
                    view_formats: &[],
                });
                let view = texture.create_view(&Default::default());
                (texture, view)
            }
        };
        let id = self.textures.len();
        self.textures.push(Texture {
            texture,
            view,
            width: rect.w,
            height: rect.h,
            busy: true,
            floating,
            reusable: reuse,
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
            let values = futureox_design_kernel::native_accel::unorm8_to_f32_vec(bytes);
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
        self.upload_parameters_validated(rect, values)
    }
    /// Colour-independent float metadata also accompanies byte colour surfaces.
    pub fn upload_parameters(&mut self, rect: Rect, values: &[f32]) -> Result<Surface, String> {
        if values.len() != rect.pixels() * 4 || values.iter().any(|v| !v.is_finite()) {
            return Err("Invalid material parameter upload".into());
        }
        self.upload_parameters_validated(rect, values)
    }
    fn upload_parameters_validated(
        &mut self,
        rect: Rect,
        values: &[f32],
    ) -> Result<Surface, String> {
        let bytes = upload_float_bytes(values);
        let out = self.acquire_impl(rect, false, true)?;
        self.gpu.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &self.textures[out.id].texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            bytes.as_ref(),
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
        let bytes = upload_float_bytes(values);
        self.gpu.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &self.textures[target.id].texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            bytes.as_ref(),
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
        let bytes = upload_float_bytes(values);
        self.gpu.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &self.textures[id].texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            bytes.as_ref(),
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
        let key: [usize; 4] =
            std::array::from_fn(|i| inputs.get(i).copied().unwrap_or(self.blank).id);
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
        let mut pass =
            self.encoder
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
    fn submit(&mut self) -> wgpu::SubmissionIndex {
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
        let submission = self
            .gpu
            .queue
            .submit([self.encoder.take().unwrap().finish()]);
        self.submissions += 1;
        self.encoder = Some(self.gpu.device.create_command_encoder(&Default::default()));
        self.uniforms.clear();
        submission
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
            self.gpu.area_pipeline(self.floating)?
        } else if self.floating && u[16] == 22. {
            self.gpu.float_filter_pipeline()?
        } else if self.floating {
            self.gpu.float_paint_pipeline(u[16])?
        } else if u[16] == 61. {
            self.gpu.byte_exact_pipeline(61)?
        } else if u[16] == 62. {
            self.gpu.byte_exact_pipeline(62)?
        } else if instances.is_some() && over {
            &self.gpu.solid_over
        } else if instances.is_some() {
            &self.gpu.solid
        } else {
            self.gpu.byte_paint_pipeline(u[16], over)?
        };
        if self.uniforms.len() + 1024 > UNIFORM_BYTES as usize
            || self.uniforms.len() / 1024 >= self.gpu.commands_per_submission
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
        let pipeline = gpu.byte_planes_pipeline(mode)?;
        self.draw_planes(targets, u, &[], None, pipeline)?;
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
            || self.uniforms.len() / 1024 >= self.gpu.commands_per_submission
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
    /// Whether the fused coherent-plane programs are enabled.
    pub fn plane_fusion(&self) -> bool {
        self.gpu.plane_fusion.get()
    }
    /// A four-surface plane set with one shared rectangle: the invariant every
    /// fused program replays. `None` keeps the caller's per-plane loop.
    pub fn plane_set(surfaces: &[Surface]) -> Option<[Surface; 4]> {
        let planes: [Surface; 4] = surfaces.try_into().ok()?;
        let rect = planes[0].rect;
        planes.iter().all(|s| s.rect == rect).then_some(planes)
    }
    /// Transparent placeholder for a plane input group a program will not read
    /// (for example the mask of an unmasked merge).
    pub fn blank_planes(&self) -> [Surface; 4] {
        [self.blank; 4]
    }
    fn ensure_plane_bind(&mut self, inputs: &[Surface; 4]) -> [usize; 4] {
        let key: [usize; 4] = [inputs[0].id, inputs[1].id, inputs[2].id, inputs[3].id];
        if !self.plane_binds.contains_key(&key) {
            let bind = self
                .gpu
                .device
                .create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("Coherent plane inputs"),
                    layout: &self.gpu.plane_layout,
                    entries: &[
                        plane_bind_entry(1, &self.textures[key[0]].view),
                        plane_bind_entry(2, &self.textures[key[1]].view),
                        plane_bind_entry(3, &self.textures[key[2]].view),
                        plane_bind_entry(5, &self.textures[key[3]].view),
                    ],
                });
            self.plane_binds.insert(key, bind);
        }
        key
    }
    /// Four transparent new planes cleared by one MRT pass. The four clears it
    /// replaces stored the same transparent bytes at the same stream position.
    pub fn empty_planes(&mut self, rect: Rect) -> Result<[Surface; 4], String> {
        if self.floating {
            return Err("Fused sample planes require byte surfaces".into());
        }
        let targets = [
            self.acquire(rect)?,
            self.acquire(rect)?,
            self.acquire(rect)?,
            self.acquire(rect)?,
        ];
        self.flush_pending_draws();
        self.passes += 1;
        let _pass = self
            .encoder
            .as_mut()
            .unwrap()
            .begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Clear sample planes"),
                color_attachments: &[
                    Some(clear_planes_attachment(&self.textures[targets[0].id].view)),
                    Some(clear_planes_attachment(&self.textures[targets[1].id].view)),
                    Some(clear_planes_attachment(&self.textures[targets[2].id].view)),
                    Some(clear_planes_attachment(&self.textures[targets[3].id].view)),
                ],
                ..Default::default()
            });
        Ok(targets)
    }
    /// Copy one rectangle out of each coherent plane in a single MRT pass.
    /// Mode 0 stores each plane's own sampled source, which is exactly what
    /// the four per-plane copies read and wrote; every plane shares the one
    /// uniform block those copies encoded.
    pub fn copy_planes(
        &mut self,
        sources: [Surface; 4],
        rect: Rect,
    ) -> Result<[Surface; 4], String> {
        if self.floating
            || sources
                .iter()
                .any(|s| self.textures.get(s.id).is_none_or(|t| t.floating))
        {
            return Err("Fused sample planes require byte surfaces".into());
        }
        let mut u = parameters(rect, &[sources[0]]);
        u[16] = 0.;
        let targets = [
            self.acquire(rect)?,
            self.acquire(rect)?,
            self.acquire(rect)?,
            self.acquire(rect)?,
        ];
        self.plane_pass(
            "Copy sample planes",
            targets,
            &sources,
            None,
            None,
            u,
            PlaneProgram::Copy,
            true,
            None,
        )?;
        Ok(targets)
    }
    /// Mode-35 premultiplied source-over of one constant paint onto each
    /// coherent plane in a single MRT pass. `destinations[i]` and `masks[i]`
    /// are plane i's background and coverage, exactly the pair the four
    /// single-plane `run(35., …)` draws bound.
    pub fn solid_over_planes(
        &mut self,
        destinations: [Surface; 4],
        masks: [Surface; 4],
        u: [f32; 256],
    ) -> Result<[Surface; 4], String> {
        if self.floating {
            return Err("Fused sample planes require byte surfaces".into());
        }
        let rect = destinations[0].rect;
        let targets = [
            self.acquire(rect)?,
            self.acquire(rect)?,
            self.acquire(rect)?,
            self.acquire(rect)?,
        ];
        self.plane_pass(
            "Solid paint over sample planes",
            targets,
            &destinations,
            Some(&masks),
            None,
            u,
            PlaneProgram::SolidOver,
            true,
            None,
        )?;
        Ok(targets)
    }
    /// Mode-15 in-place merge of each coherent plane's layer into its
    /// destination attachment with the premultiplied source-over blend.
    pub fn merge15_planes(
        &mut self,
        sources: [Surface; 4],
        masks: [Surface; 4],
        targets: [Surface; 4],
        u: [f32; 256],
        scissor: Option<Rect>,
    ) -> Result<(), String> {
        if self.floating {
            return Err("Fused sample planes require byte surfaces".into());
        }
        self.plane_pass(
            "Merge sample planes",
            targets,
            &sources,
            Some(&masks),
            None,
            u,
            PlaneProgram::Merge15,
            false,
            scissor,
        )
    }
    /// Mode-3 compose of each coherent plane (source over destination, through
    /// the plane's own mask) in a single MRT pass.
    pub fn compose3_planes(
        &mut self,
        sources: [Surface; 4],
        destinations: [Surface; 4],
        masks: [Surface; 4],
        u: [f32; 256],
    ) -> Result<[Surface; 4], String> {
        if self.floating {
            return Err("Fused sample planes require byte surfaces".into());
        }
        let rect = destinations[0].rect;
        let targets = [
            self.acquire(rect)?,
            self.acquire(rect)?,
            self.acquire(rect)?,
            self.acquire(rect)?,
        ];
        self.plane_pass(
            "Compose sample planes",
            targets,
            &sources,
            Some(&destinations),
            Some(&masks),
            u,
            PlaneProgram::Compose3,
            true,
            None,
        )?;
        Ok(targets)
    }
    /// Mode-28/29 region replacement: each coherent plane lerps its own source
    /// over its own snapshot inside one shared scissor, in a single MRT pass.
    pub fn replace_planes(
        &mut self,
        sources: [Surface; 4],
        snapshots: [Surface; 4],
        masks: [Surface; 4],
        targets: [Surface; 4],
        u: [f32; 256],
        scissor: Rect,
    ) -> Result<(), String> {
        if self.floating {
            return Err("Fused sample planes require byte surfaces".into());
        }
        self.plane_pass(
            "Replace sample planes",
            targets,
            &sources,
            Some(&snapshots),
            Some(&masks),
            u,
            PlaneProgram::Replace,
            false,
            Some(scissor),
        )
    }
    /// One fused coherent-plane pass. The uniform block, blend state, load op
    /// and draw order reproduce the four single-plane draws at this stream
    /// position; only the pass boundaries disappear.
    #[allow(clippy::too_many_arguments)]
    fn plane_pass(
        &mut self,
        label: &'static str,
        targets: [Surface; 4],
        primary: &[Surface; 4],
        secondary: Option<&[Surface; 4]>,
        tertiary: Option<&[Surface; 4]>,
        mut u: [f32; 256],
        program: PlaneProgram,
        clear: bool,
        scissor: Option<Rect>,
    ) -> Result<(), String> {
        if targets.iter().any(|t| t.rect != targets[0].rect) {
            return Err("MRT sample planes must share one rectangle".into());
        }
        if primary.iter().any(|s| s.rect != primary[0].rect)
            || secondary.is_some_and(|s| s.iter().any(|p| p.rect != s[0].rect))
            || tertiary.is_some_and(|s| s.iter().any(|p| p.rect != s[0].rect))
        {
            return Err("Fused plane inputs must share one rectangle".into());
        }
        let feedback =
            |set: &[Surface; 4]| set.iter().any(|s| targets.iter().any(|t| s.id == t.id));
        if feedback(primary) || secondary.is_some_and(feedback) || tertiary.is_some_and(feedback) {
            return Err("GPU texture feedback loop".into());
        }
        // The fused fragments carry the byte path's terminal rounding, which
        // only matches the single-plane pipelines on byte surfaces.
        let byte = |set: &[Surface; 4]| {
            set.iter()
                .all(|s| self.textures.get(s.id).is_some_and(|t| !t.floating))
        };
        if !byte(primary)
            || !byte(&targets)
            || secondary.is_some_and(|s| !byte(s))
            || tertiary.is_some_and(|s| !byte(s))
        {
            return Err("Fused sample planes require byte surfaces".into());
        }
        let pipeline = self.gpu.plane_program(program)?;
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
        let primary_bind = self.ensure_bind_group(primary);
        let secondary_bind = secondary.map(|s| self.ensure_plane_bind(s));
        let tertiary_bind = tertiary.map(|s| self.ensure_plane_bind(s));
        let scissor = scissor.map(|r| {
            [
                (r.x - targets[0].rect.x) as u32,
                (r.y - targets[0].rect.y) as u32,
                r.w,
                r.h,
            ]
        });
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
                    label: Some(label),
                    color_attachments: &[
                        Some(if clear {
                            clear_planes_attachment(views[0])
                        } else {
                            planes_attachment(views[0])
                        }),
                        Some(if clear {
                            clear_planes_attachment(views[1])
                        } else {
                            planes_attachment(views[1])
                        }),
                        Some(if clear {
                            clear_planes_attachment(views[2])
                        } else {
                            planes_attachment(views[2])
                        }),
                        Some(if clear {
                            clear_planes_attachment(views[3])
                        } else {
                            planes_attachment(views[3])
                        }),
                    ],
                    ..Default::default()
                });
        if let Some(scissor) = scissor {
            pass.set_scissor_rect(scissor[0], scissor[1], scissor[2], scissor[3]);
        }
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &self.bind_groups[&primary_bind], &[offset]);
        if let Some(bind) = &secondary_bind {
            pass.set_bind_group(1, &self.plane_binds[bind], &[]);
        }
        if let Some(bind) = &tertiary_bind {
            pass.set_bind_group(2, &self.plane_binds[bind], &[]);
        }
        pass.draw(0..3, 0..1);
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
    pub(crate) fn byte_targets(&self) -> bool {
        !self.floating
    }
    /// Byte uniform box with a per-scanline sliding sum. Same rounding as shader mode 22
    /// when the fourth blur uniform is above 1.5. Float and tent paths stay on that fragment loop.
    pub fn slide_uniform_box(
        &mut self,
        input: Surface,
        output_rect: Rect,
        radius: f32,
        axis: f32,
        clamp_edges: bool,
    ) -> Result<Surface, String> {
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
        let bind = self
            .gpu
            .device
            .create_bind_group(&wgpu::BindGroupDescriptor {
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
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(&self.textures[input.id].view),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: wgpu::BindingResource::TextureView(&self.textures[out.id].view),
                    },
                ],
            });
        let lines = if axis < 0.5 {
            output_rect.h
        } else {
            output_rect.w
        };
        let mut pass =
            self.encoder
                .as_mut()
                .unwrap()
                .begin_compute_pass(&wgpu::ComputePassDescriptor {
                    label: Some("Sliding box"),
                    timestamp_writes: None,
                });
        let radius_i = radius as i32;
        if (1..=56).contains(&radius_i) && output_rect.w > 0 && output_rect.h > 0 {
            let use_blocks = usize::from(radius_i >= 24);
            pass.set_pipeline(&self.gpu.slide_box_tiled[use_blocks]);
            pass.set_bind_group(0, &bind, &[]);
            pass.dispatch_workgroups(output_rect.w.div_ceil(16), output_rect.h.div_ceil(16), 1);
        } else {
            pass.set_pipeline(&self.gpu.slide_box);
            pass.set_bind_group(0, &bind, &[]);
            pass.dispatch_workgroups(lines.div_ceil(64), 1, 1);
        }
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
            futureox_design_kernel::native_accel::unorm8_to_f32_vec(&bytes)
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
        let band_rows =
            (MAX_READBACK_STAGING_BYTES / u64::from(stride)).min(u64::from(height)) as u32;
        if band_rows == 0 {
            return Err("GPU readback row exceeds the staging budget".into());
        }
        let staging_bytes = u64::from(stride) * u64::from(band_rows);
        let row_bytes = width as usize * bpp as usize;
        let mut rgba = Vec::new();
        rgba.try_reserve_exact(row_bytes * height as usize)
            .map_err(|_| "Cannot allocate GPU readback output".to_owned())?;
        if self.gpu.pipelined_readback {
            let readback_started = Instant::now();
            self.read_bands_pipelined(
                output,
                width,
                height,
                origin_x,
                origin_y,
                stride,
                band_rows,
                staging_bytes,
                row_bytes,
                &mut rgba,
            )?;
            self.report_timings(readback_started.elapsed().as_secs_f64() * 1000.);
            return Ok(rgba);
        }
        // Reuse one staging buffer after each completed map. Its ledger
        // charge covers the actual allocation, even for a final partial band.
        self.ledger.alloc(GpuMemoryCategory::Blob, staging_bytes);
        let _blob = LedgerBlob(self.ledger.clone(), staging_bytes);
        let buffer = self.gpu.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Padded RGBA readback"),
            size: staging_bytes,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let deadline = Instant::now() + Duration::from_secs(10);
        let readback_started = Instant::now();
        if let Some(timings) = self.gpu.timings.as_ref() {
            self.encoder
                .as_mut()
                .unwrap()
                .write_timestamp(&timings.query_set, TIMESTAMP_COPY_START);
        }
        for row_offset in (0..height).step_by(band_rows as usize) {
            let rows = band_rows.min(height - row_offset);
            let band_bytes = u64::from(stride) * u64::from(rows);
            self.encoder.as_mut().unwrap().copy_texture_to_buffer(
                wgpu::TexelCopyTextureInfo {
                    texture: &self.textures[output.id].texture,
                    mip_level: 0,
                    origin: wgpu::Origin3d {
                        x: origin_x,
                        y: origin_y + row_offset,
                        z: 0,
                    },
                    aspect: wgpu::TextureAspect::All,
                },
                wgpu::TexelCopyBufferInfo {
                    buffer: &buffer,
                    layout: wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(stride),
                        rows_per_image: Some(rows),
                    },
                },
                wgpu::Extent3d {
                    width,
                    height: rows,
                    depth_or_array_layers: 1,
                },
            );
            if row_offset + rows == height
                && let Some(timings) = self.gpu.timings.as_ref()
            {
                self.encoder
                    .as_mut()
                    .unwrap()
                    .write_timestamp(&timings.query_set, TIMESTAMP_COPY_END);
            }
            self.submit();
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            buffer
                .slice(0..band_bytes)
                .map_async(wgpu::MapMode::Read, move |result| {
                    let _ = tx.send(result);
                });
            self.gpu
                .device
                .poll(wgpu::PollType::Wait {
                    submission_index: None,
                    timeout: Some(deadline.saturating_duration_since(Instant::now())),
                })
                .map_err(|e| format!("GPU completion: {e}"))?;
            rx.recv_timeout(
                deadline
                    .saturating_duration_since(Instant::now())
                    .min(Duration::from_secs(1)),
            )
            .map_err(|e| format!("GPU mapping callback: {e}"))?
            .map_err(|e| format!("GPU readback: {e}"))?;
            let mapped = buffer
                .get_mapped_range(0..band_bytes)
                .map_err(|e| format!("GPU mapped range: {e}"))?;
            futureox_design_kernel::native_accel::append_strided_rows(
                &mapped,
                stride as usize,
                row_bytes,
                rows as usize,
                &mut rgba,
            )?;
            drop(mapped);
            buffer.unmap();
        }
        self.report_timings(readback_started.elapsed().as_secs_f64() * 1000.);
        Ok(rgba)
    }
    /// Pipelined band reader for `FUTUREOX_PIPELINED_READBACK`. Two staging
    /// buffers alternate so band N+1's copy is in flight on the GPU while band
    /// N is mapped and copied on the CPU. The copy descriptors, the row
    /// stripping and the append order are the serial loop's, so the bytes are
    /// identical; only the placement of the wait changes.
    #[allow(clippy::too_many_arguments)]
    fn read_bands_pipelined(
        &mut self,
        output: Surface,
        width: u32,
        height: u32,
        origin_x: u32,
        origin_y: u32,
        stride: u32,
        band_rows: u32,
        staging_bytes: u64,
        row_bytes: usize,
        rgba: &mut Vec<u8>,
    ) -> Result<(), String> {
        // Both staging allocations are charged; the guard frees them on every
        // return path, early errors included.
        self.ledger
            .alloc(GpuMemoryCategory::Blob, staging_bytes * 2);
        let _blob = LedgerBlob(self.ledger.clone(), staging_bytes * 2);
        let staging = |label: &str| {
            self.gpu.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some(label),
                size: staging_bytes,
                usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                mapped_at_creation: false,
            })
        };
        let buffers = [
            staging("Pipelined RGBA readback A"),
            staging("Pipelined RGBA readback B"),
        ];
        let deadline = Instant::now() + Duration::from_secs(10);
        if let Some(timings) = self.gpu.timings.as_ref() {
            self.encoder
                .as_mut()
                .unwrap()
                .write_timestamp(&timings.query_set, TIMESTAMP_COPY_START);
        }
        // (slot, submission, mapping callback, band bytes) awaiting a CPU copy.
        let mut inflight: Option<(
            usize,
            wgpu::SubmissionIndex,
            std::sync::mpsc::Receiver<Result<(), wgpu::BufferAsyncError>>,
            u64,
        )> = None;
        let mut slot = 0;
        let mut row_offset = 0;
        while row_offset < height {
            let rows = band_rows.min(height - row_offset);
            let band_bytes = u64::from(stride) * u64::from(rows);
            self.encoder.as_mut().unwrap().copy_texture_to_buffer(
                wgpu::TexelCopyTextureInfo {
                    texture: &self.textures[output.id].texture,
                    mip_level: 0,
                    origin: wgpu::Origin3d {
                        x: origin_x,
                        y: origin_y + row_offset,
                        z: 0,
                    },
                    aspect: wgpu::TextureAspect::All,
                },
                wgpu::TexelCopyBufferInfo {
                    buffer: &buffers[slot],
                    layout: wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(stride),
                        rows_per_image: Some(rows),
                    },
                },
                wgpu::Extent3d {
                    width,
                    height: rows,
                    depth_or_array_layers: 1,
                },
            );
            if row_offset + rows == height
                && let Some(timings) = self.gpu.timings.as_ref()
            {
                self.encoder
                    .as_mut()
                    .unwrap()
                    .write_timestamp(&timings.query_set, TIMESTAMP_COPY_END);
            }
            let submission = self.submit();
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            buffers[slot]
                .slice(0..band_bytes)
                .map_async(wgpu::MapMode::Read, move |result| {
                    let _ = tx.send(result);
                });
            if let Some((prev_slot, prev_submission, prev_rx, prev_bytes)) = inflight.take() {
                self.consume_band(
                    &buffers[prev_slot],
                    prev_submission,
                    prev_rx,
                    prev_bytes,
                    row_bytes,
                    stride,
                    deadline,
                    rgba,
                )?;
            }
            inflight = Some((slot, submission, rx, band_bytes));
            slot ^= 1;
            row_offset += rows;
        }
        if let Some((prev_slot, prev_submission, prev_rx, prev_bytes)) = inflight.take() {
            self.consume_band(
                &buffers[prev_slot],
                prev_submission,
                prev_rx,
                prev_bytes,
                row_bytes,
                stride,
                deadline,
                rgba,
            )?;
        }
        Ok(())
    }
    /// Wait for one submitted band, append its rows in band order and unmap so
    /// the staging buffer can be recorded into again.
    #[allow(clippy::too_many_arguments)]
    fn consume_band(
        &self,
        buffer: &wgpu::Buffer,
        submission: wgpu::SubmissionIndex,
        receiver: std::sync::mpsc::Receiver<Result<(), wgpu::BufferAsyncError>>,
        band_bytes: u64,
        row_bytes: usize,
        stride: u32,
        deadline: Instant,
        rgba: &mut Vec<u8>,
    ) -> Result<(), String> {
        let window = || deadline.saturating_duration_since(Instant::now());
        let waited = self
            .gpu
            .device
            .poll(wgpu::PollType::Wait {
                submission_index: Some(submission),
                timeout: Some(window()),
            })
            .map_err(|e| format!("GPU completion: {e}"));
        let consumed = waited.and_then(|_| {
            let mut received = receiver.recv_timeout(window().min(Duration::from_secs(1)));
            if received.is_err() {
                // A backend may defer this submission's mapping callbacks
                // under a targeted wait; drain the queue once and retry.
                self.gpu
                    .device
                    .poll(wgpu::PollType::Wait {
                        submission_index: None,
                        timeout: Some(window()),
                    })
                    .map_err(|e| format!("GPU completion: {e}"))?;
                received = receiver.recv_timeout(window().min(Duration::from_secs(1)));
            }
            received
                .map_err(|e| format!("GPU mapping callback: {e}"))?
                .map_err(|e| format!("GPU readback: {e}"))?;
            let mapped = buffer
                .get_mapped_range(0..band_bytes)
                .map_err(|e| format!("GPU mapped range: {e}"))?;
            let rows = (band_bytes / u64::from(stride)) as usize;
            futureox_design_kernel::native_accel::append_strided_rows(
                &mapped,
                stride as usize,
                row_bytes,
                rows,
                rgba,
            )?;
            Ok(())
        });
        // Always drop the mapping: a timed-out callback may still arrive, and
        // the next frame reuses this buffer.
        buffer.unmap();
        consumed
    }
    /// Resolve the opt-in timestamp marks and print one content-free line.
    /// Nothing here runs unless `FUTUREOX_GPU_TIMESTAMPS` created the marks,
    /// and a failure to read them never fails the readback.
    fn report_timings(&self, readback_ms: f64) {
        let Some(timings) = self.gpu.timings.as_ref() else {
            return;
        };
        let size = u64::from(TIMESTAMP_MARKS) * u64::from(wgpu::QUERY_SIZE);
        let mut encoder = self.gpu.device.create_command_encoder(&Default::default());
        encoder.resolve_query_set(&timings.query_set, 0..TIMESTAMP_MARKS, &timings.resolve, 0);
        encoder.copy_buffer_to_buffer(&timings.resolve, 0, &timings.readback, 0, size);
        self.gpu.queue.submit([encoder.finish()]);
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        timings
            .readback
            .slice(0..size)
            .map_async(wgpu::MapMode::Read, move |result| {
                let _ = tx.send(result);
            });
        let wait = Duration::from_secs(1);
        let read = self
            .gpu
            .device
            .poll(wgpu::PollType::Wait {
                submission_index: None,
                timeout: Some(wait),
            })
            .is_ok()
            && matches!(rx.recv_timeout(wait), Ok(Ok(())));
        let mut ticks = [0u64; TIMESTAMP_MARKS as usize];
        if read {
            if let Ok(mapped) = timings.readback.get_mapped_range(0..size) {
                for (slot, chunk) in ticks.iter_mut().zip(mapped.chunks_exact(8)) {
                    *slot = u64::from_le_bytes(chunk.try_into().expect("eight-byte query"));
                }
            }
            timings.readback.unmap();
        }
        let micros = |ticks: u64| ticks as f64 * f64::from(timings.period_ns) / 1000.;
        let start = ticks[TIMESTAMP_ENCODE_START as usize];
        let copy = ticks[TIMESTAMP_COPY_START as usize].max(start);
        let end = ticks[TIMESTAMP_COPY_END as usize].max(copy);
        eprintln!(
            "gpu_timings encode_us={:.1} copy_us={:.1} readback_us={:.1}",
            micros(copy - start),
            micros(end - copy),
            readback_ms * 1000.
        );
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
        if !self.gpu.device_lost.load(Ordering::Acquire) && !self.gpu.ledger.needs_free() {
            let mut pool = self.gpu.pooled_frame_textures.borrow_mut();
            let mut pool_bytes = self.gpu.pooled_frame_texture_bytes.get();
            for (id, tex) in self.textures.drain(..).enumerate() {
                if !tex.reusable
                    || id == self.blank.id
                    || Some(id) == self.replay_parameters
                {
                    continue;
                }
                let bytes = tex.width as u64 * tex.height as u64 * if tex.floating { 16 } else { 4 };
                if pool_bytes.saturating_add(bytes) <= POOLED_FRAME_TEXTURE_BYTES && pool.len() < 32
                {
                    pool_bytes += bytes;
                    pool.push(PooledTexture {
                        texture: tex.texture,
                        view: tex.view,
                        width: tex.width,
                        height: tex.height,
                        floating: tex.floating,
                    });
                }
            }
            self.gpu.pooled_frame_texture_bytes.set(pool_bytes);
        }
        // Destructor-side ledger hooks: every frame-scoped resource is
        // destroyed with the frame (wgpu handles drop with it), so the four
        // buckets give their bytes back here. Persistent images are not
        // frame-scoped: Frame::new's eviction path and NativeGpu::drop free
        // those. Blob readbacks free through LedgerBlob at their own scope.
        self.ledger.free(GpuMemoryCategory::Buffer, UNIFORM_BYTES);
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
        if !straight_bytes && !software_raster {
            futureox_design_kernel::figma_sampling::unpremultiply_rgba8_in_place(&mut rgba)?;
            return Ok((rgba, None));
        }
        if straight_bytes {
            // Minified Q12 uses the CPU preview's integer half-up boundary.
            // Ordinary Metal byte display above has a different tie contract.
            futureox_design_kernel::native_accel::preview_q12::resolve(&mut rgba)?;
        } else {
            for p in rgba.chunks_exact_mut(4) {
                p.copy_from_slice(&futureox_design_kernel::software_raster::straight_rgba8([
                    p[0], p[1], p[2], p[3],
                ]));
            }
        }
        return Ok((rgba, None));
    }
    let borrowed = futureox_design_kernel::native_accel::f32_le_slice(&rgba);
    let parsed: Option<Vec<f32>> = if borrowed.is_none() {
        Some(
            rgba.chunks_exact(4)
                .map(|b| f32::from_le_bytes(b.try_into().expect("four-byte float")))
                .collect(),
        )
    } else {
        None
    };
    let values: &[f32] = match borrowed {
        Some(values) => values,
        None => parsed.as_deref().expect("parsed fallback"),
    };
    if values.iter().any(|v| !v.is_finite()) {
        return Err("Non-finite GPU float output".into());
    }
    if let Some(settings) = color {
        let transform = settings.prepare_output(Default::default());
        let owned = values.to_vec();
        let bytes = owned
            .chunks_exact(4)
            .flat_map(|p| {
                transform
                    .apply(futureox_design_kernel::blend::Pixel([
                        p[0], p[1], p[2], p[3],
                    ]))
                    .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8)
            })
            .collect();
        return Ok((bytes, Some(owned)));
    }
    if straight_bytes {
        let rgba = values
            .iter()
            .map(|v| (v.clamp(0., 1.) * 255.).round() as u8)
            .collect();
        return Ok((rgba, None));
    }
    let (pixels, remainder) = values.as_chunks::<4>();
    debug_assert!(remainder.is_empty());
    let mut out = vec![0_u8; pixels.len() * 4];
    futureox_design_kernel::native_accel::premul_f32_to_rgba8(pixels, &mut out);
    Ok((out, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn present_bytes_borrows_float_bytes_and_rejects_nonfinite() {
        let values = [0.5_f32, 0.25, 0.0, 1.0, -0.0, 2.0, 0.5, 1.0];
        let bytes: Vec<u8> = values
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        let (out, linear) = present_bytes(bytes.clone(), true, None, false, false).unwrap();
        assert!(linear.is_none());
        let mut expected = vec![0_u8; (values.len() / 4) * 4];
        let (pixels, remainder) = values.as_chunks::<4>();
        assert!(remainder.is_empty());
        futureox_design_kernel::native_accel::premul_f32_to_rgba8(pixels, &mut expected);
        assert_eq!(out, expected);
        #[cfg(target_endian = "little")]
        {
            assert_eq!(
                futureox_design_kernel::native_accel::f32_le_slice(&bytes).unwrap(),
                values
            );
            let mut misaligned = vec![0_u8];
            misaligned.extend_from_slice(&bytes);
            assert!(futureox_design_kernel::native_accel::f32_le_slice(&misaligned[1..]).is_none());
            assert!(
                futureox_design_kernel::native_accel::f32_le_slice(&bytes[..bytes.len() - 1])
                    .is_none()
            );
            let pixel = [futureox_design_kernel::blend::Pixel([0.5, 0.25, 0.0, 1.0])];
            let view = futureox_design_kernel::native_accel::pixel_le_bytes(&pixel).unwrap();
            assert_eq!(view, &bytes[..16]);
        }
        let nan = f32::NAN.to_le_bytes();
        let mut invalid = bytes;
        invalid[..4].copy_from_slice(&nan);
        assert!(present_bytes(invalid, true, None, false, false).is_err());
    }

    #[test]
    fn readback_keeps_byte_surface_preview_and_software_rounding_separate() {
        let sample = [36, 72, 108, 136];
        let read = |software, preview| {
            present_bytes(sample.to_vec(), false, None, software, preview)
                .unwrap()
                .0
        };
        assert_eq!(read(false, false), [67, 135, 202, 136]);
        assert_eq!(read(false, true), [68, 135, 203, 136]);
        assert_eq!(read(true, true), [68, 135, 203, 136]);
        assert_eq!(
            read(true, false),
            futureox_design_kernel::software_raster::straight_rgba8(sample)
        );
    }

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
        let dx12 = crate::dx12_shader::sources().unwrap();
        let sources: Vec<(&str, String)> = vec![
            ("dx12-vector", dx12.vector),
            ("dx12-byte", dx12.byte_vector),
            ("dx12-area", dx12.area),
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
    fn diagnostic_switches_default_off_and_accept_explicit_true_tokens() {
        for raw in ["1", "true", "TRUE", " on ", "Yes", "On"] {
            assert!(switch_from_str(raw), "{raw:?} must opt in");
        }
        for raw in [
            "", " ", "0", "false", "off", "no", "2", "enable", "pipeline",
        ] {
            assert!(!switch_from_str(raw), "{raw:?} must keep the default");
        }
        // Unset names are the normal case: the switches are off.
        assert!(!env_switch("FUTUREOX_NO_SUCH_DIAGNOSTIC_SWITCH"));
    }

    #[test]
    fn upload_float_bytes_borrows_little_endian_and_keeps_explicit_fallback_bytes() {
        let values = [
            0.0_f32,
            -0.0,
            f32::from_bits(0x0000_0001), // smallest positive subnormal
            f32::from_bits(0x7fc0_0001), // NaN payload
            1.5,
        ];
        let mut expected = Vec::new();
        extend_floats(&mut expected, &values);
        let reference: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
        assert_eq!(expected, reference);
        assert_eq!(floats(&values), reference);

        let default = upload_float_bytes(&values);
        #[cfg(target_endian = "little")]
        match &default {
            Cow::Borrowed(bytes) => {
                assert_eq!(bytes.as_ptr(), values.as_ptr().cast::<u8>());
                assert_eq!(*bytes, expected.as_slice());
            }
            Cow::Owned(_) => panic!("little-endian upload must borrow"),
        }
        #[cfg(not(target_endian = "little"))]
        assert!(matches!(&default, Cow::Owned(_)));
        assert_eq!(&*default, expected.as_slice());

        // Force the explicit big-endian conversion path on a little-endian host.
        let converted = upload_float_bytes_for(&values, false);
        assert!(matches!(&converted, Cow::Owned(_)));
        assert_eq!(&*converted, expected.as_slice());
        assert_ne!(converted.as_ptr(), values.as_ptr().cast::<u8>());

        // Edge lengths use the same exact bytes, including empty and odd counts.
        for len in [0usize, 1, 2, 3, 5] {
            let data: Vec<f32> = values.iter().copied().cycle().take(len).collect();
            let bytes = upload_float_bytes(&data);
            let mut expected = Vec::new();
            extend_floats(&mut expected, &data);
            assert_eq!(&*bytes, expected.as_slice());
        }
    }

    /// Compare the two readers using a real, explicitly initialized texture.
    /// Aligned rows in the second case exceed the 32 MiB single-band limit.
    #[tokio::test]
    #[ignore = "requires a real GPU adapter"]
    async fn pipelined_readback_is_byte_identical_to_serial() {
        let mut gpu = NativeGpu::new(wgpu::Backends::PRIMARY).await.unwrap();
        for (width, height, multi_band) in [(97u32, 73u32, false), (2049, 4094, true)] {
            let rect = Rect::new(0, 0, width, height);
            let stride = width * 4;
            let source: Vec<u8> = (0..stride * height)
                .map(|index| (index % 251) as u8)
                .collect();
            let padded = stride.div_ceil(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT)
                * wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
            assert_eq!(
                u64::from(padded) * u64::from(height) > MAX_READBACK_STAGING_BYTES,
                multi_band
            );
            for pipelined in [false, true] {
                gpu.pipelined_readback = pipelined;
                let mut frame = Frame::new(&mut gpu, &[], None, false, false);
                let surface = frame.acquire(rect).unwrap();
                frame.gpu.queue.write_texture(
                    wgpu::TexelCopyTextureInfo {
                        texture: &frame.textures[surface.id].texture,
                        mip_level: 0,
                        origin: wgpu::Origin3d::ZERO,
                        aspect: wgpu::TextureAspect::All,
                    },
                    &source,
                    wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(stride),
                        rows_per_image: Some(height),
                    },
                    wgpu::Extent3d {
                        width,
                        height,
                        depth_or_array_layers: 1,
                    },
                );
                let actual = frame.read_surface_rect(surface, rect).unwrap();
                assert!(
                    actual == source,
                    "{width}x{height} byte mismatch (pipelined={pipelined})"
                );
            }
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
    fn single_slot_unpad_matches_split_and_rejects_bad_ranges() {
        let rects = [Rect::new(0, 0, 100, 2), Rect::new(0, 0, 512, 1)];
        let (bytes, slots) = readback_plan(&rects, 4).unwrap();
        let mut mapped = vec![0u8; bytes as usize];
        for (index, byte) in mapped.iter_mut().enumerate() {
            *byte = (index % 249) as u8;
        }
        let split = split_mapped_rects(&mapped, &slots).unwrap();
        for (slot, expected) in slots.iter().zip(&split) {
            assert_eq!(&unpad_readback_slot(&mapped, slot).unwrap(), expected);
        }
        let mut bad = slots[0];
        bad.offset = bytes;
        assert_eq!(
            unpad_readback_slot(&mapped, &bad).err().as_deref(),
            Some("GPU readback range outside the mapping")
        );
        bad.offset = u64::MAX;
        assert_eq!(
            unpad_readback_slot(&mapped, &bad).err().as_deref(),
            Some("GPU readback range overflow")
        );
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

    #[test]
    fn issue_2028_adapter_preference_limits_and_surface_budget_align_with_renderer() {
        assert_eq!(parse_gpu_preference(None), Ok(GpuPreference::Auto));
        assert_eq!(parse_gpu_preference(Some("auto")), Ok(GpuPreference::Auto));
        assert_eq!(
            parse_gpu_preference(Some("discrete")),
            Ok(GpuPreference::Discrete)
        );
        assert_eq!(
            parse_gpu_preference(Some("integrated")),
            Ok(GpuPreference::Integrated)
        );
        assert!(parse_gpu_preference(Some("high-performance")).is_err());

        assert_eq!(
            adapter_rank_for(wgpu::DeviceType::IntegratedGpu, GpuPreference::Integrated),
            Some(0)
        );
        assert_eq!(
            adapter_rank_for(wgpu::DeviceType::DiscreteGpu, GpuPreference::Integrated),
            Some(1)
        );
        assert_eq!(
            adapter_rank_for(wgpu::DeviceType::Cpu, GpuPreference::Integrated),
            None
        );
        assert_eq!(
            power_preference_for(GpuPreference::Integrated),
            wgpu::PowerPreference::LowPower
        );
        assert_eq!(
            power_preference_for(GpuPreference::Discrete),
            wgpu::PowerPreference::HighPerformance
        );

        let mut high = wgpu::Limits::default();
        high.max_texture_dimension_2d = 32_768;
        high.max_buffer_size = 2 * 1024 * 1024 * 1024;
        high.max_storage_buffer_binding_size = 1024 * 1024 * 1024;
        high.max_color_attachment_bytes_per_sample = 128;
        let requested = native_required_limits(&high);
        assert_eq!(
            requested.max_texture_dimension_2d,
            high.max_texture_dimension_2d
        );
        assert_eq!(requested.max_buffer_size, high.max_buffer_size);
        assert_eq!(
            requested.max_storage_buffer_binding_size,
            high.max_storage_buffer_binding_size
        );
        assert_eq!(
            requested.max_color_attachment_bytes_per_sample,
            high.max_color_attachment_bytes_per_sample
        );

        let base = wgpu::Limits::default();
        assert_eq!(
            native_required_limits(&base).max_texture_dimension_2d,
            base.max_texture_dimension_2d
        );

        assert_eq!(native_surface_budget_bytes(None), Ok(256 * 1024 * 1024));
        assert_eq!(
            native_surface_budget_bytes(Some("auto")),
            Ok(256 * 1024 * 1024)
        );
        assert_eq!(
            native_surface_budget_bytes(Some("384")),
            Ok(384 * 1024 * 1024)
        );
        assert_eq!(
            native_surface_budget_bytes(Some("512")),
            Ok(512 * 1024 * 1024)
        );
        assert_eq!(
            native_surface_budget_bytes(Some("2048")),
            Ok(512 * 1024 * 1024)
        );
        assert!(native_surface_budget_bytes(Some("128")).is_err());
        assert!(native_surface_budget_bytes(Some("0512")).is_err());
    }

    #[test]
    fn issue_2026_compile_budget_and_pipeline_cache_key_are_deterministic_and_bounded() {
        assert_eq!(parse_compile_budget(None), Ok(None));
        assert_eq!(parse_compile_budget(Some("auto")), Ok(None));
        assert_eq!(parse_compile_budget(Some("0")), Ok(None));
        assert_eq!(
            parse_compile_budget(Some("30000")),
            Ok(Some(Duration::from_millis(30_000)))
        );
        assert!(parse_compile_budget(Some("500")).is_err());
        assert!(parse_compile_budget(Some("abc")).is_err());

        let a = pipeline_cache_filename(
            0x10de,
            0x2482,
            wgpu::Backend::Dx12,
            "dx12",
            "1.0",
            Some("fxc"),
            &["shader-v1"],
        );
        let b = pipeline_cache_filename(
            0x10de,
            0x2482,
            wgpu::Backend::Dx12,
            "dx12",
            "1.0",
            Some("fxc"),
            &["shader-v1"],
        );
        let c = pipeline_cache_filename(
            0x10de,
            0x2482,
            wgpu::Backend::Dx12,
            "dx12",
            "1.0",
            Some("fxc"),
            &["shader-v2"],
        );
        let d = pipeline_cache_filename(
            0x10de,
            0x2482,
            wgpu::Backend::Dx12,
            "dx12",
            "1.0",
            Some("dxc"),
            &["shader-v1"],
        );
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_ne!(a, d);
        assert!(a.starts_with("pipeline-cache-") && a.ends_with(".json"));
    }

    #[test]
    fn issue_2030_portable_atan2_rn_matches_f64_oracle_within_binary32_tolerance() {
        // Mirror the WGSL atan2RN algorithm in f32 (IEEE round-to-nearest-even)
        // and verify accuracy across 10,000 angles and all axis/octant boundaries.
        fn atan2_rn_f32(y: f32, x: f32) -> f32 {
            let ax = x.abs();
            let ay = y.abs();
            if ax == 0.0 && ay == 0.0 {
                return 0.0;
            }
            let swap = ay > ax;
            let z = if swap { ax / ay } else { ay / ax };
            let (u, base) = if z > 0.41421357_f32 {
                ((z - 1.0_f32) / (z + 1.0_f32), std::f32::consts::FRAC_PI_4)
            } else {
                (z, 0.0_f32)
            };
            let u2 = u * u;
            let mut p = -0.06666667_f32;
            p = p * u2 + 0.07692308_f32;
            p = p * u2 - 0.09090909_f32;
            p = p * u2 + 0.11111111_f32;
            p = p * u2 - 0.14285715_f32;
            p = p * u2 + 0.2_f32;
            p = p * u2 - 0.33333334_f32;
            let poly = u + (u * u2) * p;
            let mut a = base + poly;
            if swap {
                a = std::f32::consts::FRAC_PI_2 - a;
            }
            if x < 0.0 {
                a = std::f32::consts::PI - a;
            }
            if y < 0.0 {
                a = -a;
            }
            a
        }
        let mut max_err = 0.0_f64;
        for i in 0..10_000 {
            let theta = -std::f64::consts::PI + (i as f64 / 10_000.0) * std::f64::consts::TAU;
            let x = theta.cos() as f32;
            let y = theta.sin() as f32;
            let got = f64::from(atan2_rn_f32(y, x));
            let expected = f64::from(y).atan2(f64::from(x));
            let err = (got - expected).abs();
            if err > max_err {
                max_err = err;
            }
        }
        // Must beat D3D12 hardware atan2 (~1e-5) by orders of magnitude: <= 1e-6 rad.
        assert!(
            max_err <= 1e-6,
            "portable atan2RN max error {max_err:e} exceeds 1e-6 rad"
        );
        // Exact axes & diagonals
        assert_eq!(atan2_rn_f32(0.0, 0.0), 0.0);
        assert_eq!(atan2_rn_f32(0.0, 1.0), 0.0);
        assert!((atan2_rn_f32(1.0, 1.0) - std::f32::consts::FRAC_PI_4).abs() <= 1e-7);
        assert!((atan2_rn_f32(1.0, 0.0) - std::f32::consts::FRAC_PI_2).abs() <= 1e-7);
        assert!((atan2_rn_f32(-1.0, 0.0) + std::f32::consts::FRAC_PI_2).abs() <= 1e-7);
        assert!((atan2_rn_f32(0.0, -1.0) - std::f32::consts::PI).abs() <= 1e-7);
        // Also ensure WGSL no longer calls hardware atan2(...) in gradientT or box sqrt(...) in progressive blur.
        let wgsl = futureox_design_kernel::gpu::VECTOR_SHADER;
        assert!(wgsl.contains("fn atan2RN("));
        assert!(!wgsl.contains("atan2(uv.y"));
        assert!(!wgsl.contains("sqrt(12.*variance+1.)"));
    }

    #[test]
    fn paged_curve_diff_skips_clean_pages_coalesces_adjacent_and_preserves_signed_zero() {
        let len = 8 * NativeGpu::CURVE_PAGE_WORDS;
        let base: Vec<f32> = (0..len).map(|i| (i as f32) * 0.25 + 1.0).collect();
        let mut resident: Vec<u32> = base.iter().map(|v| v.to_bits()).collect();

        // Identical buffer -> zero dirty spans.
        assert!(
            NativeGpu::diff_curve_word_pages(&resident, &base, NativeGpu::CURVE_PAGE_WORDS)
                .is_empty()
        );

        // Two distant words (page 0 and page 7) -> two 1-word spans, skipping 6 clean pages.
        let mut edited = base.clone();
        edited[12] = -0.0;
        resident[12] = 0.0_f32.to_bits();
        edited[len - 5] = 999.5;
        let spans =
            NativeGpu::diff_curve_word_pages(&resident, &edited, NativeGpu::CURVE_PAGE_WORDS);
        assert_eq!(spans, vec![(12, 13), (len - 5, len - 4)]);
        for (start, end) in spans {
            for (slot, word) in resident[start..end].iter_mut().zip(&edited[start..end]) {
                *slot = word.to_bits();
            }
        }
        let expected_bits: Vec<u32> = edited.iter().map(|v| v.to_bits()).collect();
        assert_eq!(resident, expected_bits);

        // Adjacent dirty pages (page 2 and page 3) coalesce into one trimmed span.
        edited[2 * NativeGpu::CURVE_PAGE_WORDS + 100] = 42.0;
        edited[3 * NativeGpu::CURVE_PAGE_WORDS + 20] = -42.0;
        let coalesced =
            NativeGpu::diff_curve_word_pages(&resident, &edited, NativeGpu::CURVE_PAGE_WORDS);
        assert_eq!(
            coalesced,
            vec![(
                2 * NativeGpu::CURVE_PAGE_WORDS + 100,
                3 * NativeGpu::CURVE_PAGE_WORDS + 21
            )]
        );

        // Multi-page growth beyond resident.len() (r_start >= resident.len()) emits exact tail span.
        let mut grown: Vec<f32> = resident.iter().map(|&b| f32::from_bits(b)).collect();
        let old_len = grown.len();
        grown.extend((0..2500).map(|i| i as f32 + 0.5));
        assert_eq!(
            NativeGpu::diff_curve_word_pages(&resident, &grown, NativeGpu::CURVE_PAGE_WORDS),
            vec![(old_len, grown.len())]
        );
    }
}
