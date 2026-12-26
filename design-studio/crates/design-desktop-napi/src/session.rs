//! In-process native rendering session manager.
//!
//! Each session owns one dedicated worker thread holding `NativeGpu` (or CPU
//! `TiledFrameHost`), `TileCache`, `Engine`, and the macOS `IOSurface` ring
//! pool. Requests arrive from libuv worker threads via an ordered channel so
//! `NativeGpu` and Metal stay single-owner without ever blocking Electron's
//! main event loop.

use crate::napi_helpers::NapiError;
use crate::poll;
use futureox_design_gpu::serve_protocol;
use futureox_design_gpu::{AdapterDescription, Backends, NativeGpu, TileCache, TiledFrameHost};
use futureox_design_kernel::Engine;
use futureox_design_kernel::tiled_renderer::RenderFeatureFlags;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
use crate::iosurface_metal::{SharedPixelFormat, SharedSlotReleaser, SharedTexturePool};

#[cfg(not(target_os = "macos"))]
use crate::dxgi_stub::SharedTexturePool;

const GPU_INIT_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_FONT_BYTES: u64 = 32 * 1024 * 1024;
const MAX_CONCURRENT_SESSIONS: usize = 8;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CreateSessionOptions {
    #[serde(default)]
    pub cpu_only: bool,
    #[serde(default)]
    pub backend: Option<String>,
    #[serde(default)]
    pub font_path: Option<String>,
    #[serde(default)]
    pub pan_reuse: Option<bool>,
    #[serde(default)]
    pub image_mips: bool,
}

pub struct CreatedSessionInfo {
    pub session_id: u64,
    pub backend: String,
    pub adapter: Option<AdapterDescription>,
}

pub struct FrameOutput {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
    pub stats: serde_json::Value,
}

pub struct SharedTextureOutput {
    pub width: u32,
    pub height: u32,
    pub pixel_format: &'static str,
    pub io_surface_bytes: [u8; 8],
    pub handle_id: u64,
    pub stats: serde_json::Value,
}

pub struct PatchOutput {
    pub full: bool,
    pub translation_only: Option<bool>,
    pub bounds: Option<[f64; 4]>,
    pub rects: Option<Vec<[f64; 4]>>,
}

enum Command {
    Load {
        document_json: String,
        extra_font: Option<Vec<u8>>,
        reply: mpsc::SyncSender<Result<(), NapiError>>,
    },
    ApplyDocumentPatch {
        patch_json: String,
        reply: mpsc::SyncSender<Result<PatchOutput, NapiError>>,
    },
    ApplyInteractionTransforms {
        transforms_json: String,
        reply: mpsc::SyncSender<Result<bool, NapiError>>,
    },
    ApplyInteractionTransformsBinary {
        node_ids_newline: String,
        matrices: Vec<f64>,
        reply: mpsc::SyncSender<Result<bool, NapiError>>,
    },
    CompileGpuPacket {
        options_json: String,
        reply: mpsc::SyncSender<Result<Vec<u8>, NapiError>>,
    },
    RenderFrame {
        options_json: String,
        pan: f64,
        reply: mpsc::SyncSender<Result<FrameOutput, NapiError>>,
    },
    RenderSharedTexture {
        options_json: String,
        pan: f64,
        reply: mpsc::SyncSender<Result<SharedTextureOutput, NapiError>>,
    },
    Stats {
        reply: mpsc::SyncSender<Result<serde_json::Value, NapiError>>,
    },
    Shutdown {
        reply: mpsc::SyncSender<()>,
    },
}

struct SessionHandle {
    tx: mpsc::Sender<Command>,
    #[cfg(target_os = "macos")]
    releaser: SharedSlotReleaser,
    thread: Option<JoinHandle<()>>,
}

struct SessionRegistry {
    next_id: AtomicU64,
    sessions: Mutex<HashMap<u64, SessionHandle>>,
    #[cfg(target_os = "macos")]
    retired_releasers: Mutex<HashMap<u64, SharedSlotReleaser>>,
}

fn registry() -> &'static SessionRegistry {
    static REGISTRY: OnceLock<SessionRegistry> = OnceLock::new();
    REGISTRY.get_or_init(|| SessionRegistry {
        next_id: AtomicU64::new(1),
        sessions: Mutex::new(HashMap::new()),
        #[cfg(target_os = "macos")]
        retired_releasers: Mutex::new(HashMap::new()),
    })
}

#[cfg(target_os = "macos")]
fn prune_retired_releaser_if_empty(session_id: u64) {
    if let Ok(mut retired) = registry().retired_releasers.lock()
        && retired
            .get(&session_id)
            .is_some_and(SharedSlotReleaser::can_prune_retired)
    {
        retired.remove(&session_id);
    }
}

fn env_truthy(name: &str) -> bool {
    std::env::var(name).ok().is_some_and(|v| {
        matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "on" | "yes"
        )
    })
}

fn read_bounded_font(path: &str) -> Result<Vec<u8>, NapiError> {
    let pb = PathBuf::from(path);
    let meta = std::fs::metadata(&pb)
        .map_err(|e| NapiError::new(format!("Could not read font metadata: {e}")))?;
    if meta.len() > MAX_FONT_BYTES {
        return Err(NapiError::with_code(
            "INVALID_ARGUMENT",
            "Font exceeds 32 MiB budget",
        ));
    }
    let bytes =
        std::fs::read(&pb).map_err(|e| NapiError::new(format!("Could not read font file: {e}")))?;
    if bytes.len() as u64 > MAX_FONT_BYTES {
        return Err(NapiError::with_code(
            "INVALID_ARGUMENT",
            "Font grew beyond 32 MiB budget",
        ));
    }
    Ok(bytes)
}

fn create_validated_pipeline_cache(
    device: &wgpu::Device,
    _info: &wgpu::AdapterInfo,
    initial_data: Option<&[u8]>,
) -> Option<wgpu::PipelineCache> {
    if !device.features().contains(wgpu::Features::PIPELINE_CACHE) {
        return None;
    }
    // SAFETY: `initial_data` was read from the host-owned SHA-256 keyed
    // `PipelineBinaryDiskCache` (bounded <= 8 MiB), and `fallback: true`
    // instructs wgpu/Vulkan/DX12 to ignore incompatible/stale cache headers.
    Some(unsafe {
        device.create_pipeline_cache(&wgpu::PipelineCacheDescriptor {
            label: Some("futureox-pso-cache"),
            data: initial_data,
            fallback: true,
        })
    })
}

fn acquire_gpu(backends: Backends, fallback: bool) -> Result<Option<NativeGpu>, NapiError> {
    if backends.is_empty() {
        return Ok(None);
    }
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
        .name("futureox-napi-gpu-init".into())
        .spawn(move || {
            let result = poll::block_on(NativeGpu::new_with_pipeline_cache(
                backends,
                Some(create_validated_pipeline_cache),
            ));
            let _ = tx.send(result);
        })
        .map_err(|e| NapiError::new(format!("Could not spawn GPU init thread: {e}")))?;
    match rx.recv_timeout(GPU_INIT_TIMEOUT) {
        Ok(Ok(gpu)) => Ok(Some(gpu)),
        Ok(Err(_)) if fallback => Ok(None),
        Ok(Err(err)) => Err(NapiError::with_code("GPU_INIT_FAILED", err)),
        Err(_) if fallback => Ok(None),
        Err(_) => Err(NapiError::with_code(
            "GPU_INIT_TIMEOUT",
            "Native GPU initialization timed out",
        )),
    }
}

#[cfg(target_os = "macos")]
#[derive(PartialEq)]
struct SharedFrameKey {
    lineage: (u64, bool, bool),
    request: String,
    pan: u64,
    format: SharedPixelFormat,
    unpremultiply: bool,
}

struct WorkerState {
    #[cfg(target_os = "macos")]
    last_surface: Option<(SharedFrameKey, u64)>,
    gpu: Option<NativeGpu>,
    backend_name: String,
    cpu_tiled: bool,
    base_font: Option<Vec<u8>>,
    image_mips: bool,
    pan_reuse: bool,
    engine: Option<Engine>,
    host: Option<TiledFrameHost>,
    tile_cache: TileCache,
    frames: usize,
    total_render_ms: f64,
    tiles_rasterised: usize,
    tiles_cached: usize,
    unchanged_frames: usize,
    full_frames: usize,
    shared_pool: SharedTexturePool,
}

impl WorkerState {
    fn handle_load(
        &mut self,
        document_json: &str,
        extra_font: Option<&[u8]>,
    ) -> Result<(), NapiError> {
        let mut engine = Engine::new();
        engine.fonts.enable_local_sketch_ui();
        engine.fonts.enable_local_source_fonts();
        if let Ok(spec) = std::env::var("FUTUREOX_FONT_FALLBACKS") {
            engine.fonts.install_platform_fallbacks_json(&spec);
        }
        if let Some(font) = self.base_font.as_deref() {
            engine.load_font(font).map_err(NapiError::new)?;
        }
        if let Some(extra) = extra_font {
            engine.load_font(extra).map_err(NapiError::new)?;
        }
        if self.image_mips {
            engine.set_image_mips(true);
        }
        engine
            .load_document(document_json)
            .map_err(NapiError::new)?;
        if self.cpu_tiled {
            engine.tiled_renderer_mut().set_flags(RenderFeatureFlags {
                rasterize_concurrently: true,
                ..RenderFeatureFlags::default()
            });
        }
        if let Some(gpu) = self.gpu.as_mut() {
            gpu.clear_image_cache();
            gpu.set_memory_ledger(engine.gpu_memory_ledger());
            if self.image_mips {
                gpu.set_image_mips(true);
            }
        }
        self.tile_cache.clear();
        self.host = if self.cpu_tiled {
            Some(TiledFrameHost::new())
        } else {
            None
        };
        self.engine = Some(engine);
        Ok(())
    }

    fn handle_apply_document_patch(&mut self, patch_json: &str) -> Result<PatchOutput, NapiError> {
        let engine = self.engine.as_mut().ok_or_else(|| {
            NapiError::with_code(
                "NO_DOCUMENT",
                "Patch requested before a document was loaded",
            )
        })?;
        let patch: futureox_design_kernel::editing::DocumentPatch =
            futureox_design_kernel::scene_store::parse_json_str(patch_json).map_err(|e| {
                NapiError::with_code(
                    "INVALID_ARGUMENT",
                    format!("Invalid document patch JSON: {e}"),
                )
            })?;
        let damage = engine
            .apply_document_patch_with_damage(&patch)
            .map_err(NapiError::new)?;
        let changed = damage.full
            || damage.bounds.is_some()
            || damage.rects.as_ref().is_some_and(|r| !r.is_empty());
        if changed {
            self.tile_cache.clear();
            if let Some(host) = self.host.as_mut() {
                *host = TiledFrameHost::new();
            }
        }
        Ok(PatchOutput {
            full: damage.full,
            translation_only: damage.translation_only,
            bounds: damage.bounds,
            rects: damage.rects,
        })
    }

    fn handle_apply_interaction_transforms(
        &mut self,
        transforms_json: &str,
    ) -> Result<bool, NapiError> {
        let engine = self.engine.as_mut().ok_or_else(|| {
            NapiError::with_code(
                "NO_DOCUMENT",
                "Interaction transforms requested before a document was loaded",
            )
        })?;
        let raw: std::collections::BTreeMap<String, [f64; 6]> =
            futureox_design_kernel::scene_store::parse_json_str(transforms_json).map_err(|e| {
                NapiError::with_code(
                    "INVALID_ARGUMENT",
                    format!("Invalid interaction transforms JSON: {e}"),
                )
            })?;
        let mut map = std::collections::BTreeMap::new();
        for (id, m) in raw {
            if m.iter().any(|v| !v.is_finite()) {
                return Err(NapiError::with_code(
                    "INVALID_ARGUMENT",
                    "Non-finite interaction transform value",
                ));
            }
            map.insert(id, futureox_design_kernel::math::Transform(m));
        }
        let applied = engine
            .apply_interaction_transforms(&map)
            .map_err(NapiError::new)?;
        if applied {
            self.tile_cache.clear();
            if let Some(host) = self.host.as_mut() {
                *host = TiledFrameHost::new();
            }
        }
        Ok(applied)
    }

    fn handle_apply_interaction_transforms_binary(
        &mut self,
        node_ids_newline: &str,
        matrices: &[f64],
    ) -> Result<bool, NapiError> {
        let engine = self.engine.as_mut().ok_or_else(|| {
            NapiError::with_code(
                "NO_DOCUMENT",
                "Interaction transforms requested before a document was loaded",
            )
        })?;
        let applied = futureox_design_kernel::apply_interaction_transforms_slice(
            engine,
            node_ids_newline,
            matrices,
        )
        .map_err(NapiError::new)?;
        if applied {
            self.tile_cache.clear();
            if let Some(host) = self.host.as_mut() {
                *host = TiledFrameHost::new();
            }
        }
        Ok(applied)
    }

    fn handle_compile_gpu_packet(&mut self, options_json: &str) -> Result<Vec<u8>, NapiError> {
        let engine = self.engine.as_mut().ok_or_else(|| {
            NapiError::with_code(
                "NO_DOCUMENT",
                "GPU packet compile requested before a document was loaded",
            )
        })?;
        engine
            .compile_gpu_packet_request(options_json)
            .map_err(NapiError::new)
    }

    fn parse_frame_request(
        engine: &Engine,
        options_json: &str,
        pan: f64,
    ) -> Result<
        (
            futureox_design_kernel::RenderOptions,
            Option<Vec<[f64; 4]>>,
            serde_json::Value,
        ),
        NapiError,
    > {
        let raw_val: serde_json::Value = serde_json::from_str(options_json).map_err(|e| {
            NapiError::with_code("INVALID_ARGUMENT", format!("Invalid options JSON: {e}"))
        })?;
        let damage: Option<Vec<[f64; 4]>> = match raw_val.get("damage") {
            Some(v) if !v.is_null() => Some(
                serde_json::from_value(v.clone())
                    .map_err(|e| NapiError::with_code("INVALID_ARGUMENT", e.to_string()))?,
            ),
            _ => None,
        };
        let mut options = engine
            .parse_options(raw_val.clone())
            .map_err(NapiError::new)?;
        serve_protocol::rgba_bytes(options.width.into(), options.height.into())
            .map_err(NapiError::new)?;
        if pan != 0.0 {
            options.view.x += pan;
        }
        Ok((options, damage, raw_val))
    }

    fn handle_render_frame(
        &mut self,
        options_json: &str,
        pan: f64,
    ) -> Result<FrameOutput, NapiError> {
        let engine = self.engine.as_mut().ok_or_else(|| {
            NapiError::with_code(
                "NO_DOCUMENT",
                "Frame requested before a document was loaded",
            )
        })?;
        let (options, damage, _raw) = Self::parse_frame_request(engine, options_json, pan)?;
        let mut scene_compiles = None;
        let mut scene_reuses = None;
        let frame = if let Some(host) = self.host.as_mut() {
            host.render(engine, &options, damage.as_deref())
                .map_err(NapiError::new)?
        } else if let Some(gpu) = self.gpu.as_mut() {
            let served = self
                .tile_cache
                .draw_desktop(gpu, engine, &options, damage.as_deref(), self.pan_reuse)
                .map_err(NapiError::new)?;
            if served.from_tiles {
                let tiled = &self.tile_cache.stats;
                self.tiles_rasterised += tiled.tiles_rendered;
                self.tiles_cached += tiled.tiles_cached;
                self.unchanged_frames += usize::from(tiled.tiles_rendered == 0);
            } else {
                self.full_frames += 1;
            }
            scene_compiles = Some(self.tile_cache.stats.scene_compiles);
            scene_reuses = Some(self.tile_cache.stats.scene_reuses);
            served.frame
        } else {
            let started = Instant::now();
            let rgba = engine.render(&options).map_err(NapiError::new)?;
            futureox_design_gpu::RenderedFrame {
                width: options.width,
                height: options.height,
                rgba,
                linear: None,
                draw_calls: 0,
                submissions: 0,
                peak_texture_bytes: 0,
                render_ms: started.elapsed().as_secs_f64() * 1000.0,
                encode_ms: 0.0,
                readback_ms: 0.0,
            }
        };
        self.frames += 1;
        self.total_render_ms += frame.render_ms;
        let gpu_memory = serde_json::to_value(engine.gpu_memory_breakdown())
            .map_err(|e| NapiError::new(e.to_string()))?;
        let mut stats = json!({
            "backend": self.backend_name,
            "transport": "napi-rgba8",
            "render_ms": self.total_render_ms,
            "last_render_ms": frame.render_ms,
            "encode_ms": frame.encode_ms,
            "readback_ms": frame.readback_ms,
            "draw_calls": frame.draw_calls,
            "submissions": frame.submissions,
            "peak_texture_bytes": frame.peak_texture_bytes,
            "gpu_memory": gpu_memory,
        });
        if let Some(host) = &self.host {
            let tiled = host.stats();
            stats["frames"] = json!(tiled.frames);
            stats["unchanged_frames"] = json!(tiled.unchanged_frames);
            stats["tiles_rasterised"] = json!(tiled.tiles_rasterised);
            stats["tiles_cached"] = json!(tiled.tiles_cached);
            stats["full_frames"] = json!(tiled.full_frames);
            stats["exact_viewport_reused_frames"] = json!(tiled.exact_viewport_reused_frames);
            stats["exact_viewport_rasterised_frames"] =
                json!(tiled.exact_viewport_rasterised_frames);
        } else {
            stats["frames"] = json!(self.frames);
            stats["unchanged_frames"] = json!(self.unchanged_frames);
            stats["tiles_rasterised"] = json!(self.tiles_rasterised);
            stats["tiles_cached"] = json!(self.tiles_cached);
            stats["full_frames"] = json!(if self.gpu.is_some() {
                self.full_frames
            } else {
                self.frames
            });
            if let (Some(compiles), Some(reuses)) = (scene_compiles, scene_reuses) {
                stats["scene_compiles"] = json!(compiles);
                stats["scene_reuses"] = json!(reuses);
            }
        }
        Ok(FrameOutput {
            width: frame.width,
            height: frame.height,
            rgba: frame.rgba,
            stats,
        })
    }

    #[cfg(target_os = "macos")]
    fn handle_render_shared_texture(
        &mut self,
        options_json: &str,
        pan: f64,
    ) -> Result<SharedTextureOutput, NapiError> {
        let gpu = self.gpu.as_mut().ok_or_else(|| {
            NapiError::with_code(
                "SHARED_TEXTURE_UNSUPPORTED",
                "Shared texture presentation requires an active Metal GPU session",
            )
        })?;
        let engine = self.engine.as_mut().ok_or_else(|| {
            NapiError::with_code(
                "NO_DOCUMENT",
                "Frame requested before a document was loaded",
            )
        })?;
        let (options, damage, _raw) = Self::parse_frame_request(engine, options_json, pan)?;
        // Verified against Electron 44.7.0 macOS Metal sharedTexture import:
        // RGBA8Unorm IOSurface (`'RGBA'`, premultiplied) matches `design-gpu`'s
        // native `Rgba8Unorm` output directly, hitting zero-shader
        // `copy_texture_to_texture` DMA blit on SDR frames with 0-diff pixel
        // parity and faster cold start than BGRA swizzle blits.
        let pixel_format = match std::env::var("FUTUREOX_SHARED_TEXTURE_FORMAT")
            .ok()
            .as_deref()
        {
            Some("bgra") => SharedPixelFormat::Bgra,
            _ => SharedPixelFormat::Rgba,
        };
        let unpremultiply = env_truthy("FUTUREOX_SHARED_TEXTURE_UNPREMUL");

        let pool = &mut self.shared_pool;
        let previous = self.last_surface.take();
        let frame_key = |engine: &Engine| {
            engine
                .gpu_scene_lineage()
                .filter(|_| damage.is_none() && options_json.len() <= 4096)
                .map(|lineage| SharedFrameKey {
                    lineage,
                    request: options_json.to_owned(),
                    pan: pan.to_bits(),
                    format: pixel_format,
                    unpremultiply,
                })
        };
        let replay = match (frame_key(engine).as_ref(), previous) {
            (Some(current), Some((old, lease))) if *current == old => {
                gpu.validate_surface_replay().map_err(NapiError::new)?;
                pool.replay_released(lease)
                    .map_err(|(code, msg)| NapiError::with_code(code, msg))?
            }
            _ => None,
        };
        let reused = replay.is_some();
        let (presented, s_stats, compile_ms) = if let Some(surface) = replay {
            let stats = futureox_design_gpu::SurfaceRenderStats {
                width: surface.width,
                height: surface.height,
                draw_calls: 0,
                submissions: 0,
                passes: 0,
                peak_texture_bytes: 0,
                render_ms: 0.,
                encode_ms: 0.,
                crop_compile_ms: 0.,
                gpu_ms: None,
                present_ms: 0.,
            };
            (surface, stats, 0.)
        } else {
            let compile_started = Instant::now();
            let scene = engine.compile_gpu(&options).map_err(NapiError::new)?;
            let compile_ms = compile_started.elapsed().as_secs_f64() * 1000.;
            let mut present_error: Option<(String, String)> = None;
            let render_result = gpu.present_desktop_scene(
                engine,
                &options,
                &scene,
                |device, queue, texture, info| match pool.present(
                    device,
                    queue,
                    texture,
                    info,
                    pixel_format,
                    unpremultiply,
                ) {
                    Ok(presented) => Ok(presented),
                    Err((code, msg)) => {
                        present_error = Some((code, msg.clone()));
                        Err(msg)
                    }
                },
            );
            let rendered = match render_result {
                Ok(pair) => pair,
                Err(err) => {
                    if let Some((code, msg)) = present_error {
                        return Err(NapiError::with_code(code, msg));
                    }
                    return Err(NapiError::new(err));
                }
            };

            (rendered.0, rendered.1, compile_ms)
        };
        // Compiling a newly loaded engine resolves dirty layout. Only the
        // resulting static lineage can certify the completed surface.
        self.last_surface = frame_key(engine).map(|k| (k, presented.handle_id));
        // Only the host's idle Metal navigation producer opts in. The pool
        // has finished the copy and wait. The IOSurface lease is independent.
        let released_scratch_bytes =
            if !reused && std::env::var("CORE_NATIVE_NAVIGATION").as_deref() == Ok("1") {
                gpu.release_idle_surface_scratch()
            } else {
                0
            };
        self.frames += 1;
        self.full_frames += usize::from(!reused);
        self.unchanged_frames += usize::from(reused);
        self.total_render_ms += s_stats.render_ms;
        let gpu_memory = serde_json::to_value(engine.gpu_memory_breakdown())
            .map_err(|e| NapiError::new(e.to_string()))?;
        let stats = json!({
            "backend": self.backend_name,
            "transport": "shared-texture",
            "pixel_format": presented.pixel_format,
            "frames": self.frames,
            "full_frames": self.full_frames,
            "unchanged_frames": self.unchanged_frames,
            "tiles_rasterised": self.tiles_rasterised,
            "tiles_cached": self.tiles_cached,
            "render_ms": self.total_render_ms,
            "last_render_ms": s_stats.render_ms,
            "scene_compiles": usize::from(!reused),
            "scene_reuses": usize::from(reused),
            "released_scratch_bytes": released_scratch_bytes,
            "compile_ms": compile_ms,
            "crop_compile_ms": s_stats.crop_compile_ms,
            "gpu_ms": s_stats.gpu_ms,
            "encode_ms": s_stats.encode_ms,
            "present_ms": s_stats.present_ms,
            "readback_ms": 0.0,
            "draw_calls": s_stats.draw_calls,
            "submissions": s_stats.submissions,
            "passes": s_stats.passes,
            "peak_texture_bytes": s_stats.peak_texture_bytes,
            "gpu_memory": gpu_memory,
        });
        Ok(SharedTextureOutput {
            width: presented.width,
            height: presented.height,
            pixel_format: presented.pixel_format,
            io_surface_bytes: presented.handle_bytes,
            handle_id: presented.handle_id,
            stats,
        })
    }

    #[cfg(not(target_os = "macos"))]
    fn handle_render_shared_texture(
        &mut self,
        _options_json: &str,
        _pan: f64,
    ) -> Result<SharedTextureOutput, NapiError> {
        let _ = &self.shared_pool;
        Err(NapiError::with_code(
            crate::dxgi_stub::SHARED_TEXTURE_UNSUPPORTED_CODE,
            "Zero-readback sharedTexture presentation is currently implemented on macOS Metal only",
        ))
    }

    fn handle_stats(&self) -> Result<serde_json::Value, NapiError> {
        let engine = self.engine.as_ref().ok_or_else(|| {
            NapiError::with_code(
                "NO_DOCUMENT",
                "Stats requested before a document was loaded",
            )
        })?;
        let gpu_memory = serde_json::to_value(engine.gpu_memory_breakdown())
            .map_err(|e| NapiError::new(e.to_string()))?;
        let (surface_handle_kind, surface_probe_ready) =
            crate::dxgi_stub::platform_shared_surface_probe();
        Ok(json!({
            "backend": self.backend_name,
            "frames": self.frames,
            "full_frames": self.full_frames,
            "unchanged_frames": self.unchanged_frames,
            "tiles_rasterised": self.tiles_rasterised,
            "tiles_cached": self.tiles_cached,
            "render_ms": self.total_render_ms,
            "gpu_memory": gpu_memory,
            "direct_surface_enabled": crate::dxgi_stub::direct_surface_env_enabled(),
            "msl_tile_blend_enabled": crate::dxgi_stub::msl_tile_blend_env_enabled(),
            "compute_interactive_enabled": futureox_design_gpu::compute_lane::ComputeLanePolicy::from_host_env()
                .allows(futureox_design_gpu::compute_lane::RenderPurpose::InteractiveDisplay),
            "shared_surface_handle_kind": surface_handle_kind,
            "shared_surface_probe_ready": surface_probe_ready,
        }))
    }
}

pub fn create_session(options_json: Option<String>) -> Result<CreatedSessionInfo, NapiError> {
    let opts: CreateSessionOptions = match options_json.as_deref() {
        Some(raw) if !raw.trim().is_empty() => serde_json::from_str(raw).map_err(|e| {
            NapiError::with_code("INVALID_ARGUMENT", format!("Invalid session options: {e}"))
        })?,
        _ => CreateSessionOptions::default(),
    };
    {
        let map = registry()
            .sessions
            .lock()
            .map_err(|_| NapiError::new("Session registry poisoned"))?;
        if map.len() >= MAX_CONCURRENT_SESSIONS {
            return Err(NapiError::with_code(
                "SESSION_LIMIT",
                "Maximum concurrent native render sessions reached",
            ));
        }
    }
    let base_font = match opts.font_path.as_deref() {
        Some(path) if !path.is_empty() => Some(read_bounded_font(path)?),
        _ => None,
    };
    let backend_str = if opts.cpu_only {
        "cpu"
    } else {
        opts.backend
            .as_deref()
            .unwrap_or(if cfg!(target_os = "macos") {
                "metal"
            } else {
                "auto"
            })
    };
    let backends = match backend_str {
        "auto" => Backends::PRIMARY,
        "metal" => Backends::METAL,
        "vulkan" => Backends::VULKAN,
        "dx12" => Backends::DX12,
        "cpu" => Backends::empty(),
        _ => {
            return Err(NapiError::with_code(
                "INVALID_ARGUMENT",
                "Unknown backend; expected auto, metal, vulkan, dx12, or cpu",
            ));
        }
    };
    let auto_fallback = backend_str == "auto";
    let pan_reuse = opts.pan_reuse.unwrap_or_else(|| {
        !std::env::var("FUTUREOX_SERVE_PAN_REUSE").is_ok_and(|v| {
            matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "0" | "false" | "off" | "no"
            )
        })
    });
    let image_mips = opts.image_mips;

    let (cmd_tx, cmd_rx) = mpsc::channel::<Command>();
    let (init_tx, init_rx) =
        mpsc::sync_channel::<Result<(String, Option<AdapterDescription>), NapiError>>(1);
    #[cfg(target_os = "macos")]
    let (shared_pool, releaser) = SharedTexturePool::new();
    #[cfg(not(target_os = "macos"))]
    let shared_pool = SharedTexturePool::new();

    let thread = std::thread::Builder::new()
        .name("futureox-napi-render".into())
        .spawn(move || {
            let gpu = match acquire_gpu(backends, auto_fallback) {
                Ok(gpu) => gpu,
                Err(err) => {
                    let _ = init_tx.send(Err(err));
                    return;
                }
            };
            let adapter = gpu.as_ref().map(|g| {
                let d = g.description();
                AdapterDescription {
                    name: d.name.clone(),
                    backend: d.backend.clone(),
                    device_type: d.device_type.clone(),
                    shader_compiler: d.shader_compiler.clone(),
                }
            });
            let backend_name = adapter
                .as_ref()
                .map(|a| a.backend.clone())
                .unwrap_or_else(|| "cpu".to_owned());
            let cpu_tiled = gpu.is_none();
            if init_tx.send(Ok((backend_name.clone(), adapter))).is_err() {
                return;
            }
            let mut state = WorkerState {
                gpu,
                backend_name,
                cpu_tiled,
                base_font,
                image_mips,
                pan_reuse,
                engine: None,
                host: None,
                tile_cache: TileCache::new(),
                frames: 0,
                total_render_ms: 0.0,
                tiles_rasterised: 0,
                tiles_cached: 0,
                unchanged_frames: 0,
                full_frames: 0,
                shared_pool,
                #[cfg(target_os = "macos")]
                last_surface: None,
            };
            while let Ok(cmd) = cmd_rx.recv() {
                // A new engine may reuse the same internal revision counter.
                // Never replay across loads, edits, poses or other draw lanes.
                #[cfg(target_os = "macos")]
                if !matches!(
                    &cmd,
                    Command::RenderSharedTexture { .. } | Command::Stats { .. }
                ) {
                    state.last_surface = None;
                }
                match cmd {
                    Command::Load {
                        document_json,
                        extra_font,
                        reply,
                    } => {
                        let res = state.handle_load(&document_json, extra_font.as_deref());
                        let _ = reply.send(res);
                    }
                    Command::ApplyDocumentPatch { patch_json, reply } => {
                        let res = state.handle_apply_document_patch(&patch_json);
                        let _ = reply.send(res);
                    }
                    Command::ApplyInteractionTransforms {
                        transforms_json,
                        reply,
                    } => {
                        let res = state.handle_apply_interaction_transforms(&transforms_json);
                        let _ = reply.send(res);
                    }
                    Command::ApplyInteractionTransformsBinary {
                        node_ids_newline,
                        matrices,
                        reply,
                    } => {
                        let res = state.handle_apply_interaction_transforms_binary(
                            &node_ids_newline,
                            &matrices,
                        );
                        let _ = reply.send(res);
                    }
                    Command::CompileGpuPacket {
                        options_json,
                        reply,
                    } => {
                        let res = state.handle_compile_gpu_packet(&options_json);
                        let _ = reply.send(res);
                    }
                    Command::RenderFrame {
                        options_json,
                        pan,
                        reply,
                    } => {
                        let res = state.handle_render_frame(&options_json, pan);
                        let _ = reply.send(res);
                    }
                    Command::RenderSharedTexture {
                        options_json,
                        pan,
                        reply,
                    } => {
                        let res = state.handle_render_shared_texture(&options_json, pan);
                        let _ = reply.send(res);
                    }
                    Command::Stats { reply } => {
                        let _ = reply.send(state.handle_stats());
                    }
                    Command::Shutdown { reply } => {
                        state.shared_pool.shutdown();
                        state.tile_cache.clear();
                        state.engine = None;
                        state.host = None;
                        state.gpu = None;
                        let _ = reply.send(());
                        break;
                    }
                }
            }
            state.shared_pool.shutdown();
        })
        .map_err(|e| NapiError::new(format!("Could not spawn session thread: {e}")))?;

    let (backend, adapter) = init_rx
        .recv()
        .map_err(|_| NapiError::new("Session worker exited during initialization"))??;

    let session_id = registry().next_id.fetch_add(1, Ordering::Relaxed);
    {
        let mut map = registry()
            .sessions
            .lock()
            .map_err(|_| NapiError::new("Session registry poisoned"))?;
        map.insert(
            session_id,
            SessionHandle {
                tx: cmd_tx,
                #[cfg(target_os = "macos")]
                releaser,
                thread: Some(thread),
            },
        );
    }
    Ok(CreatedSessionInfo {
        session_id,
        backend,
        adapter,
    })
}

fn sender_for(session_id: u64) -> Result<mpsc::Sender<Command>, NapiError> {
    let map = registry()
        .sessions
        .lock()
        .map_err(|_| NapiError::new("Session registry poisoned"))?;
    map.get(&session_id)
        .map(|h| h.tx.clone())
        .ok_or_else(|| NapiError::with_code("UNKNOWN_SESSION", "Native render session not found"))
}

pub fn load_document(
    session_id: u64,
    document_json: String,
    extra_font: Option<Vec<u8>>,
) -> Result<(), NapiError> {
    let tx = sender_for(session_id)?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(Command::Load {
        document_json,
        extra_font,
        reply: reply_tx,
    })
    .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?;
    reply_rx
        .recv()
        .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?
}

pub fn apply_document_patch(session_id: u64, patch_json: String) -> Result<PatchOutput, NapiError> {
    let tx = sender_for(session_id)?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(Command::ApplyDocumentPatch {
        patch_json,
        reply: reply_tx,
    })
    .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?;
    reply_rx
        .recv()
        .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?
}

pub fn apply_interaction_transforms(
    session_id: u64,
    transforms_json: String,
) -> Result<bool, NapiError> {
    let tx = sender_for(session_id)?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(Command::ApplyInteractionTransforms {
        transforms_json,
        reply: reply_tx,
    })
    .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?;
    reply_rx
        .recv()
        .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?
}

pub fn apply_interaction_transforms_binary(
    session_id: u64,
    node_ids_newline: String,
    matrices: Vec<f64>,
) -> Result<bool, NapiError> {
    let tx = sender_for(session_id)?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(Command::ApplyInteractionTransformsBinary {
        node_ids_newline,
        matrices,
        reply: reply_tx,
    })
    .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?;
    reply_rx
        .recv()
        .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?
}

pub fn compile_gpu_packet(session_id: u64, options_json: String) -> Result<Vec<u8>, NapiError> {
    let tx = sender_for(session_id)?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(Command::CompileGpuPacket {
        options_json,
        reply: reply_tx,
    })
    .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?;
    reply_rx
        .recv()
        .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?
}

pub fn render_frame(
    session_id: u64,
    options_json: String,
    pan: f64,
) -> Result<FrameOutput, NapiError> {
    let tx = sender_for(session_id)?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(Command::RenderFrame {
        options_json,
        pan,
        reply: reply_tx,
    })
    .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?;
    reply_rx
        .recv()
        .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?
}

pub fn render_shared_texture(
    session_id: u64,
    options_json: String,
    pan: f64,
) -> Result<SharedTextureOutput, NapiError> {
    let tx = sender_for(session_id)?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(Command::RenderSharedTexture {
        options_json,
        pan,
        reply: reply_tx,
    })
    .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?;
    reply_rx
        .recv()
        .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?
}

pub fn release_shared_texture(session_id: u64, handle_id: u64) -> bool {
    #[cfg(target_os = "macos")]
    {
        let releaser = {
            let active = registry()
                .sessions
                .lock()
                .ok()
                .and_then(|map| map.get(&session_id).map(|h| h.releaser.clone()));
            if active.is_some() {
                active
            } else {
                registry()
                    .retired_releasers
                    .lock()
                    .ok()
                    .and_then(|retired| retired.get(&session_id).cloned())
            }
        };
        let Some(releaser) = releaser else {
            return false;
        };
        let released = releaser.release(handle_id);
        if releaser.can_prune_retired() {
            prune_retired_releaser_if_empty(session_id);
        }
        released
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (session_id, handle_id);
        false
    }
}

pub fn session_stats(session_id: u64) -> Result<serde_json::Value, NapiError> {
    let tx = sender_for(session_id)?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(Command::Stats { reply: reply_tx })
        .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?;
    reply_rx
        .recv()
        .map_err(|_| NapiError::with_code("SESSION_CLOSED", "Native render session closed"))?
}

pub fn destroy_session(session_id: u64) -> Result<(), NapiError> {
    let mut handle = {
        let mut map = registry()
            .sessions
            .lock()
            .map_err(|_| NapiError::new("Session registry poisoned"))?;
        let Some(handle) = map.remove(&session_id) else {
            return Ok(());
        };
        // Register the releaser in `retired_releasers` BEFORE releasing the
        // `sessions` lock so concurrent `release_shared_texture` calls never
        // observe a gap where `session_id` is absent from both maps.
        #[cfg(target_os = "macos")]
        if let Ok(mut retired) = registry().retired_releasers.lock() {
            retired.insert(session_id, handle.releaser.clone());
        }
        handle
    };
    // Mark closing without force-releasing `in_flight` IOSurfaceRefs:
    // `Command::Shutdown` clears `idle` surfaces and detaches Metal texture
    // views while keeping any still-`in_flight` `OwnedIoSurfaceRef` retained
    // until `release_shared_texture` (`allReferencesReleased`) or teardown.
    #[cfg(target_os = "macos")]
    handle.releaser.mark_closing();
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    if handle
        .tx
        .send(Command::Shutdown { reply: reply_tx })
        .is_ok()
    {
        let _ = reply_rx.recv_timeout(Duration::from_secs(5));
    }
    if let Some(thread) = handle.thread.take() {
        let _ = thread.join();
    }
    #[cfg(target_os = "macos")]
    {
        handle.releaser.mark_shutdown_complete();
        prune_retired_releaser_if_empty(session_id);
    }
    Ok(())
}

pub fn destroy_all_sessions() {
    let ids: Vec<u64> = registry()
        .sessions
        .lock()
        .map(|m| m.keys().copied().collect())
        .unwrap_or_default();
    for id in ids {
        let _ = destroy_session(id);
    }
    #[cfg(target_os = "macos")]
    {
        let retired: Vec<SharedSlotReleaser> = registry()
            .retired_releasers
            .lock()
            .map(|mut map| map.drain().map(|(_, releaser)| releaser).collect())
            .unwrap_or_default();
        for releaser in retired {
            releaser.clear_all();
        }
    }
}

pub fn render_cpu_rgba(
    doc_json: String,
    options_json: String,
) -> Result<(u32, u32, Vec<u8>), NapiError> {
    let mut engine = Engine::new();
    engine.fonts.enable_local_sketch_ui();
    engine.fonts.enable_local_source_fonts();
    if let Ok(spec) = std::env::var("FUTUREOX_FONT_FALLBACKS") {
        engine.fonts.install_platform_fallbacks_json(&spec);
    }
    engine.load_document(&doc_json).map_err(NapiError::new)?;
    let raw_opts: serde_json::Value = serde_json::from_str(&options_json).map_err(|e| {
        NapiError::with_code("INVALID_ARGUMENT", format!("Invalid options JSON: {e}"))
    })?;
    let options = engine.parse_options(raw_opts).map_err(NapiError::new)?;
    serve_protocol::rgba_bytes(options.width.into(), options.height.into())
        .map_err(NapiError::new)?;
    let rgba = engine.render(&options).map_err(NapiError::new)?;
    Ok((options.width, options.height, rgba))
}

#[cfg(target_os = "macos")]
pub fn session_shared_pool_counts(session_id: u64) -> Option<(usize, usize)> {
    let map = registry().sessions.lock().ok()?;
    let h = map.get(&session_id)?;
    Some((h.releaser.in_flight_count(), h.releaser.idle_count()))
}

#[cfg(target_os = "macos")]
pub fn retired_shared_pool_counts(session_id: u64) -> Option<(usize, usize)> {
    let map = registry().retired_releasers.lock().ok()?;
    let releaser = map.get(&session_id)?;
    Some((releaser.in_flight_count(), releaser.idle_count()))
}
