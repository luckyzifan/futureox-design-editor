//! Zero-readback macOS Metal `IOSurface` presentation & bounded ring pool.
//!
//! Blits the live composited `wgpu::Texture` directly into a pooled Metal
//! texture backed by a process-local `IOSurfaceRef`, waits for Metal GPU
//! completion (zero `map_async` CPU readback!), and hands the 8-byte
//! `IOSurfaceRef` pointer bytes to Electron 44's `sharedTexture.importSharedTexture`.
//!
//! Lifetime contract:
//! - Every in-flight `IOSurface` stays retained inside `SharedSlotStore` keyed
//!   by a monotonic `handle_id` until JS invokes `releaseSharedTexture(sessionId, handleId)`
//!   (from Electron's `allReferencesReleased` callback or cleanup guard).
//! - Slots are never recycled while in-flight.
//! - On resize, idle slots of old dimensions are evicted immediately.
//! - On `destroySession`, `idle` slots drop immediately (`wgpu_view` ->
//!   `wgpu_texture` -> `CFRelease(IOSurfaceRef)`), while any still-`in_flight`
//!   slots release their `wgpu`/Metal texture views immediately and keep their
//!   `OwnedIoSurfaceRef` CF-retained in a detached store until
//!   `releaseSharedTexture` (`allReferencesReleased`) or process teardown
//!   releases them cleanly (preventing `CFRetain` UAF if shutdown races an
//!   in-flight handle).

#![cfg(target_os = "macos")]

use futureox_design_gpu::SurfaceRenderInfo;
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2_core_foundation::{
    CFDictionary, CFIndex, CFNumber, CFNumberType, CFRetained, CFString,
    kCFTypeDictionaryKeyCallBacks, kCFTypeDictionaryValueCallBacks,
};
use objc2_io_surface::{
    IOSurfaceRef, kIOSurfaceAllocSize, kIOSurfaceBytesPerElement, kIOSurfaceBytesPerRow,
    kIOSurfaceHeight, kIOSurfacePixelFormat, kIOSurfaceWidth,
};
use objc2_metal::{
    MTLPixelFormat, MTLStorageMode, MTLTexture, MTLTextureDescriptor, MTLTextureType,
    MTLTextureUsage,
};
use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Maximum simultaneously allocated slots in one session's `IOSurface` pool.
pub const MAX_POOL_SLOTS: usize = 4;
/// Maximum aggregate pooled bytes (supports 4x 1440x960 or 4x 2560x1440 frames).
pub const MAX_POOL_BYTES: usize = 64 * 1024 * 1024;
/// Maximum single frame surface size (matches `MAX_RGBA_BYTES` = 48 MiB).
pub const MAX_SINGLE_SURFACE_BYTES: usize = 48 * 1024 * 1024;
/// Align IOSurface rows to 256 bytes (satisfies Apple Silicon 16B, Intel 64B, and wgpu 256B).
const ROW_ALIGNMENT: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SharedPixelFormat {
    Bgra,
    Rgba,
}

impl SharedPixelFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Bgra => "bgra",
            Self::Rgba => "rgba",
        }
    }

    fn fourcc(self) -> i32 {
        match self {
            Self::Bgra => u32::from_be_bytes(*b"BGRA") as i32,
            Self::Rgba => u32::from_be_bytes(*b"RGBA") as i32,
        }
    }

    fn mtl_format(self) -> MTLPixelFormat {
        match self {
            Self::Bgra => MTLPixelFormat::BGRA8Unorm,
            Self::Rgba => MTLPixelFormat::RGBA8Unorm,
        }
    }

    fn wgpu_format(self) -> wgpu::TextureFormat {
        match self {
            Self::Bgra => wgpu::TextureFormat::Bgra8Unorm,
            Self::Rgba => wgpu::TextureFormat::Rgba8Unorm,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum BlitVariant {
    AnalyticSdr,
    Passthrough,
    Premultiply,
    Unpremultiply,
}

impl BlitVariant {
    fn entry_point(self) -> &'static str {
        match self {
            Self::AnalyticSdr => "fs_analytic_sdr",
            Self::Passthrough => "fs_passthrough",
            Self::Premultiply => "fs_premultiply",
            Self::Unpremultiply => "fs_unpremultiply",
        }
    }
}

const PRESENT_BLIT_WGSL: &str =
    include_str!("../../design-gpu-packet/shaders/native-surface-present.wgsl");

unsafe extern "C" {
    fn CFRelease(cf: *mut c_void);
    #[cfg(test)]
    fn CFRetain(cf: *const c_void) -> *const c_void;
}

/// Owns a CoreFoundation-retained `IOSurfaceRef` and calls `CFRelease` on drop.
/// Kept as the final field of `OwnedIoSurfaceSlot` so Rust's top-to-bottom field
/// drop order guarantees `wgpu_view` and `wgpu_texture` drop before `CFRelease`.
struct OwnedIoSurfaceRef(NonNull<IOSurfaceRef>);

// SAFETY: `IOSurfaceRef` is a kernel-backed CoreFoundation object whose
// retain/release (`CFRetain`/`CFRelease`) is atomic and thread-safe.
unsafe impl Send for OwnedIoSurfaceRef {}

impl Drop for OwnedIoSurfaceRef {
    fn drop(&mut self) {
        unsafe {
            CFRelease(self.0.as_ptr().cast::<c_void>());
        }
    }
}

/// Owns one `IOSurfaceRef` and its Metal-backed `wgpu::Texture`.
///
/// Rust drops struct fields in declaration order (top to bottom):
/// 1. `wgpu_view` drops first.
/// 2. `wgpu_texture` (owning the retained `MTLTexture`) drops second.
/// 3. `surface` (`OwnedIoSurfaceRef::drop`) calls `CFRelease` strictly last so
///    `IOSurfaceRef` always outlives the Metal texture wrapping it.
struct OwnedIoSurfaceSlot {
    completed_lease: u64,
    wgpu_view: wgpu::TextureView,
    wgpu_texture: wgpu::Texture,
    width: u32,
    height: u32,
    bytes: usize,
    pixel_format: SharedPixelFormat,
    surface: OwnedIoSurfaceRef,
}

impl OwnedIoSurfaceSlot {
    fn io_surface_bytes(&self) -> [u8; 8] {
        let ptr_value = self.surface.0.as_ptr() as usize as u64;
        ptr_value.to_ne_bytes()
    }

    /// Separate GPU/Metal wrappers from the kernel `IOSurfaceRef` retain so
    /// `wgpu::TextureView` and `wgpu::Texture` drop while the session GPU
    /// device is still alive, while keeping `OwnedIoSurfaceRef` CF-retained
    /// until JS/Electron invokes `releaseSharedTexture`.
    fn split_gpu_resources(self) -> (wgpu::TextureView, wgpu::Texture, OwnedIoSurfaceRef) {
        (self.wgpu_view, self.wgpu_texture, self.surface)
    }
}

#[derive(Default)]
struct SharedSlotStore {
    next_handle_id: u64,
    // A wide level may still be imported by Chromium when the focus
    // allocation starts. A late release must not repopulate the idle
    // cache with an extent that has already been evicted.
    navigation_extent: Option<(u32, u32, SharedPixelFormat)>,
    closing: bool,
    shutdown_complete: bool,
    in_flight: HashMap<u64, OwnedIoSurfaceSlot>,
    detached_in_flight: HashMap<u64, OwnedIoSurfaceRef>,
    idle: Vec<OwnedIoSurfaceSlot>,
}

impl SharedSlotStore {
    fn total_slots(&self) -> usize {
        self.in_flight.len() + self.detached_in_flight.len() + self.idle.len()
    }

    fn total_bytes(&self) -> usize {
        let inflight: usize = self.in_flight.values().map(|s| s.bytes).sum();
        let idle: usize = self.idle.iter().map(|s| s.bytes).sum();
        inflight + idle
    }
}

/// Thread-safe handle allowing synchronous `releaseSharedTexture` calls from
/// the JS main thread without blocking on the session's GPU render thread.
#[derive(Clone, Default)]
pub struct SharedSlotReleaser {
    store: Arc<Mutex<SharedSlotStore>>,
}

impl SharedSlotReleaser {
    pub fn release(&self, handle_id: u64) -> bool {
        let mut dropped_slot: Option<OwnedIoSurfaceSlot> = None;
        let mut dropped_surface: Option<OwnedIoSurfaceRef> = None;
        let released = {
            let Ok(mut store) = self.store.lock() else {
                return false;
            };
            if let Some(slot) = store.in_flight.remove(&handle_id) {
                if !store.closing
                    && store
                        .navigation_extent
                        .is_none_or(|key| key == (slot.width, slot.height, slot.pixel_format))
                    && store.idle.len() < MAX_POOL_SLOTS
                    && store.total_bytes() + slot.bytes <= MAX_POOL_BYTES.max(slot.bytes)
                {
                    store.idle.push(slot);
                } else {
                    dropped_slot = Some(slot);
                }
                true
            } else if let Some(surface) = store.detached_in_flight.remove(&handle_id) {
                dropped_surface = Some(surface);
                true
            } else {
                false
            }
        };
        drop(dropped_slot);
        drop(dropped_surface);
        released
    }

    /// Prevent new presentations from allocating or recycling surfaces while
    /// preserving any already-published `in_flight` `IOSurfaceRef` leases.
    pub fn mark_closing(&self) {
        if let Ok(mut store) = self.store.lock() {
            store.closing = true;
        }
    }

    /// Immediately release all `idle` slots and all `wgpu`/Metal texture views
    /// of `in_flight` slots, while keeping each `in_flight` `OwnedIoSurfaceRef`
    /// CF-retained in `detached_in_flight` until `release()` or process teardown.
    pub fn detach_in_flight_and_clear_idle(&self) {
        let mut dropped_idle = Vec::new();
        let mut dropped_gpu_views = Vec::new();
        if let Ok(mut store) = self.store.lock() {
            store.closing = true;
            std::mem::swap(&mut dropped_idle, &mut store.idle);
            let in_flight: Vec<(u64, OwnedIoSurfaceSlot)> = store.in_flight.drain().collect();
            for (handle_id, slot) in in_flight {
                let (view, texture, surface) = slot.split_gpu_resources();
                dropped_gpu_views.push((view, texture));
                store.detached_in_flight.insert(handle_id, surface);
            }
        }
        // Drop Metal texture wrappers and idle slots outside the mutex lock.
        // Detached `OwnedIoSurfaceRef`s remain retained in `detached_in_flight`,
        // so every `IOSurfaceRef` strictly outlives its `MTLTexture` wrapper.
        drop(dropped_gpu_views);
        drop(dropped_idle);
    }

    /// Mark worker shutdown finished (no more handles can ever be created for
    /// this session) and ensure any remaining slots are detached.
    pub fn mark_shutdown_complete(&self) {
        let mut dropped_idle = Vec::new();
        let mut dropped_gpu_views = Vec::new();
        if let Ok(mut store) = self.store.lock() {
            store.closing = true;
            store.shutdown_complete = true;
            std::mem::swap(&mut dropped_idle, &mut store.idle);
            let in_flight: Vec<(u64, OwnedIoSurfaceSlot)> = store.in_flight.drain().collect();
            for (handle_id, slot) in in_flight {
                let (view, texture, surface) = slot.split_gpu_resources();
                dropped_gpu_views.push((view, texture));
                store.detached_in_flight.insert(handle_id, surface);
            }
        }
        drop(dropped_gpu_views);
        drop(dropped_idle);
    }

    /// Returns true once the owning worker has shut down and zero leases remain.
    pub fn can_prune_retired(&self) -> bool {
        self.store
            .lock()
            .map(|store| {
                store.shutdown_complete
                    && store.in_flight.is_empty()
                    && store.detached_in_flight.is_empty()
                    && store.idle.is_empty()
            })
            .unwrap_or(true)
    }

    /// Force-release every slot and detached `IOSurfaceRef` on process/env teardown.
    pub fn clear_all(&self) {
        let mut dropped_idle = Vec::new();
        let mut dropped_in_flight = Vec::new();
        let mut dropped_detached = Vec::new();
        if let Ok(mut store) = self.store.lock() {
            store.closing = true;
            store.shutdown_complete = true;
            std::mem::swap(&mut dropped_idle, &mut store.idle);
            dropped_in_flight.extend(store.in_flight.drain().map(|(_, slot)| slot));
            dropped_detached.extend(store.detached_in_flight.drain().map(|(_, surface)| surface));
        }
        drop(dropped_in_flight);
        drop(dropped_idle);
        drop(dropped_detached);
    }

    pub fn in_flight_count(&self) -> usize {
        self.store
            .lock()
            .map(|store| store.in_flight.len() + store.detached_in_flight.len())
            .unwrap_or(0)
    }

    pub fn idle_count(&self) -> usize {
        self.store.lock().map(|store| store.idle.len()).unwrap_or(0)
    }
}

struct BlitPipelines {
    bind_group_layout: wgpu::BindGroupLayout,
    shader: wgpu::ShaderModule,
    pipelines: HashMap<(wgpu::TextureFormat, BlitVariant), wgpu::RenderPipeline>,
}

impl BlitPipelines {
    fn new(device: &wgpu::Device) -> Self {
        let bind_group_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("IOSurface present blit bind group layout"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            }],
        });
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("IOSurface present blit shader"),
            source: wgpu::ShaderSource::Wgsl(PRESENT_BLIT_WGSL.into()),
        });
        Self {
            bind_group_layout,
            shader,
            pipelines: HashMap::new(),
        }
    }

    fn get_or_create(
        &mut self,
        device: &wgpu::Device,
        target_format: wgpu::TextureFormat,
        variant: BlitVariant,
    ) -> &wgpu::RenderPipeline {
        self.pipelines
            .entry((target_format, variant))
            .or_insert_with(|| {
                let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                    label: Some("IOSurface present blit layout"),
                    bind_group_layouts: &[Some(&self.bind_group_layout)],
                    immediate_size: 0,
                });
                device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some("IOSurface present blit pipeline"),
                    layout: Some(&layout),
                    vertex: wgpu::VertexState {
                        module: &self.shader,
                        entry_point: Some("vs_fullscreen"),
                        compilation_options: Default::default(),
                        buffers: &[],
                    },
                    fragment: Some(wgpu::FragmentState {
                        module: &self.shader,
                        entry_point: Some(variant.entry_point()),
                        compilation_options: Default::default(),
                        targets: &[Some(wgpu::ColorTargetState {
                            format: target_format,
                            blend: None,
                            write_mask: wgpu::ColorWrites::ALL,
                        })],
                    }),
                    primitive: wgpu::PrimitiveState::default(),
                    depth_stencil: None,
                    multisample: wgpu::MultisampleState::default(),
                    multiview_mask: None,
                    cache: None,
                })
            })
    }
}

pub struct PresentedSharedTexture {
    pub width: u32,
    pub height: u32,
    pub pixel_format: &'static str,
    pub handle_bytes: [u8; 8],
    pub handle_id: u64,
}

pub struct SharedTexturePool {
    store: Arc<Mutex<SharedSlotStore>>,
    blit: Option<BlitPipelines>,
}

impl SharedTexturePool {
    pub fn new() -> (Self, SharedSlotReleaser) {
        let store = Arc::new(Mutex::new(SharedSlotStore::default()));
        let releaser = SharedSlotReleaser {
            store: Arc::clone(&store),
        };
        (Self { store, blit: None }, releaser)
    }

    pub fn shutdown(&mut self) {
        self.blit = None;
        let releaser = SharedSlotReleaser {
            store: Arc::clone(&self.store),
        };
        releaser.detach_in_flight_and_clear_idle();
    }

    pub fn present(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        source: &wgpu::Texture,
        info: SurfaceRenderInfo,
        pixel_format: SharedPixelFormat,
        unpremultiply_output: bool,
    ) -> Result<PresentedSharedTexture, (String, String)> {
        if info.width == 0 || info.height == 0 {
            return Err((
                "INVALID_ARGUMENT".to_owned(),
                "Shared texture dimensions must be positive".to_owned(),
            ));
        }
        if info.has_color_management || info.straight_bytes {
            return Err((
                "SHARED_TEXTURE_UNSUPPORTED_MODE".to_owned(),
                "Color-managed or preview-Q12 frames require the exact readback path".to_owned(),
            ));
        }

        let mut slot = self.acquire_slot(device, info.width, info.height, pixel_format)?;
        slot.completed_lease = 0;

        let direct_copy_compatible = !info.floating
            && !info.software_straight_resolved
            && !unpremultiply_output
            && pixel_format == SharedPixelFormat::Rgba
            && source.format() == wgpu::TextureFormat::Rgba8Unorm;

        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("IOSurface zero-readback present"),
        });

        if direct_copy_compatible {
            encoder.copy_texture_to_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: source,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                wgpu::TexelCopyTextureInfo {
                    texture: &slot.wgpu_texture,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                wgpu::Extent3d {
                    width: info.width,
                    height: info.height,
                    depth_or_array_layers: 1,
                },
            );
        } else {
            // Note: For unmanaged scenes (`!info.has_color_management`), BOTH
            // `Rgba8Unorm` and `Rgba32Float` composited outputs are already in
            // sRGB gamma space (premultiplied unless `software_straight_resolved`).
            let source_is_straight = !info.floating && info.software_straight_resolved;
            let variant = if unpremultiply_output {
                if source_is_straight {
                    BlitVariant::Passthrough
                } else {
                    BlitVariant::Unpremultiply
                }
            } else if info.floating && !info.has_color_management && !info.software_raster {
                BlitVariant::AnalyticSdr
            } else if source_is_straight {
                BlitVariant::Premultiply
            } else {
                BlitVariant::Passthrough
            };
            let blit = self.blit.get_or_insert_with(|| BlitPipelines::new(device));
            let source_view = source.create_view(&wgpu::TextureViewDescriptor::default());
            let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("IOSurface present blit bind group"),
                layout: &blit.bind_group_layout,
                entries: &[wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&source_view),
                }],
            });
            let pipeline = blit.get_or_create(device, pixel_format.wgpu_format(), variant);
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("IOSurface present blit pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &slot.wgpu_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::DontCare(unsafe { wgpu::LoadOpDontCare::enabled() }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, &bind_group, &[]);
            pass.draw(0..3, 0..1);
        }

        let submission = queue.submit([encoder.finish()]);
        // Wait for the Metal blit pass to finish on the GPU so Chromium's GPU
        // process always observes coherent completed pixels (zero readback, zero tearing).
        if let Err(err) = device.poll(wgpu::PollType::Wait {
            submission_index: Some(submission),
            timeout: Some(Duration::from_secs(5)),
        }) {
            // Return the slot to idle if wait failed before publishing (unless closing).
            let mut dropped_slot = None;
            if let Ok(mut store) = self.store.lock() {
                if !store.closing {
                    store.idle.push(slot);
                } else {
                    dropped_slot = Some(slot);
                }
            } else {
                dropped_slot = Some(slot);
            }
            drop(dropped_slot);
            return Err((
                "GPU_PRESENT_FAILED".to_owned(),
                format!("Metal IOSurface present wait failed: {err}"),
            ));
        }

        let mut store = self.store.lock().map_err(|_| {
            (
                "INTERNAL_ERROR".to_owned(),
                "Shared slot store poisoned".to_owned(),
            )
        })?;
        Self::publish(&mut store, slot)
    }

    fn publish(
        store: &mut SharedSlotStore,
        mut slot: OwnedIoSurfaceSlot,
    ) -> Result<PresentedSharedTexture, (String, String)> {
        // mark_closing can race either the GPU wait or a replay. No new
        // pointer may escape once shutdown has acquired the store.
        if store.closing {
            return Err((
                "SESSION_CLOSED".to_owned(),
                "Native render session is shutting down".to_owned(),
            ));
        }
        let id = store.next_handle_id.checked_add(1).ok_or_else(|| {
            (
                "INTERNAL_ERROR".to_owned(),
                "Surface lease exhausted".to_owned(),
            )
        })?;
        let presented = PresentedSharedTexture {
            width: slot.width,
            height: slot.height,
            pixel_format: slot.pixel_format.as_str(),
            handle_bytes: slot.io_surface_bytes(),
            handle_id: id,
        };
        store.next_handle_id = id;
        slot.completed_lease = id;
        store.in_flight.insert(id, slot);
        Ok(presented)
    }

    /// Only a released slot may be reissued. Matching by the previous lease
    /// excludes a same-sized slot holding another camera or a failed write.
    pub fn replay_released(
        &self,
        lease: u64,
    ) -> Result<Option<PresentedSharedTexture>, (String, String)> {
        let mut store = self.store.lock().map_err(|_| {
            (
                "INTERNAL_ERROR".to_owned(),
                "Shared slot store poisoned".to_owned(),
            )
        })?;
        let Some(index) = store
            .idle
            .iter()
            .position(|s| lease != 0 && s.completed_lease == lease)
        else {
            return Ok(None);
        };
        let slot = store.idle.swap_remove(index);
        Self::publish(&mut store, slot).map(Some)
    }

    fn acquire_slot(
        &self,
        device: &wgpu::Device,
        width: u32,
        height: u32,
        pixel_format: SharedPixelFormat,
    ) -> Result<OwnedIoSurfaceSlot, (String, String)> {
        let bytes_per_row = align_row_bytes(width)?;
        let alloc_bytes = bytes_per_row.checked_mul(height as usize).ok_or_else(|| {
            (
                "INVALID_ARGUMENT".to_owned(),
                "Surface size overflow".to_owned(),
            )
        })?;
        if alloc_bytes > MAX_SINGLE_SURFACE_BYTES {
            return Err((
                "SHARED_TEXTURE_TOO_LARGE".to_owned(),
                format!(
                    "Surface allocation ({alloc_bytes} bytes) exceeds {MAX_SINGLE_SURFACE_BYTES} byte ceiling"
                ),
            ));
        }

        {
            let mut store = self.store.lock().map_err(|_| {
                (
                    "INTERNAL_ERROR".to_owned(),
                    "Shared slot store poisoned".to_owned(),
                )
            })?;
            if store.closing {
                return Err((
                    "SESSION_CLOSED".to_owned(),
                    "Native render session is shutting down".to_owned(),
                ));
            }
            if std::env::var("CORE_NATIVE_NAVIGATION").as_deref() == Ok("1") {
                store.navigation_extent = Some((width, height, pixel_format));
            }
            // Reuse an idle slot of exact matching dimensions and pixel format.
            if let Some(pos) = store.idle.iter().position(|s| {
                s.width == width && s.height == height && s.pixel_format == pixel_format
            }) {
                return Ok(store.idle.swap_remove(pos));
            }
            // Evict idle slots from previous dimensions/formats immediately so
            // resizes never leave stale surfaces pinned in GPU memory.
            store.idle.retain(|s| {
                s.width == width && s.height == height && s.pixel_format == pixel_format
            });
            if store.total_slots() >= MAX_POOL_SLOTS {
                return Err((
                    "SHARED_TEXTURE_POOL_EXHAUSTED".to_owned(),
                    "All shared IOSurface slots are still in flight; release completed frames first"
                        .to_owned(),
                ));
            }
            let budget = MAX_POOL_BYTES.max(alloc_bytes);
            if store.total_bytes() + alloc_bytes > budget {
                return Err((
                    "SHARED_TEXTURE_POOL_EXHAUSTED".to_owned(),
                    "Shared IOSurface pool byte budget exhausted by in-flight frames".to_owned(),
                ));
            }
        }

        create_iosurface_slot(
            device,
            width,
            height,
            bytes_per_row,
            alloc_bytes,
            pixel_format,
        )
    }
}

fn align_row_bytes(width: u32) -> Result<usize, (String, String)> {
    let raw = (width as usize).checked_mul(4).ok_or_else(|| {
        (
            "INVALID_ARGUMENT".to_owned(),
            "Row byte overflow".to_owned(),
        )
    })?;
    let aligned = raw
        .checked_add(ROW_ALIGNMENT - 1)
        .map(|v| v & !(ROW_ALIGNMENT - 1))
        .ok_or_else(|| {
            (
                "INVALID_ARGUMENT".to_owned(),
                "Row alignment overflow".to_owned(),
            )
        })?;
    Ok(aligned)
}

fn cf_i32(value: i32) -> Result<CFRetained<CFNumber>, (String, String)> {
    unsafe {
        CFNumber::new(
            None,
            CFNumberType::SInt32Type,
            (&value as *const i32).cast::<c_void>(),
        )
    }
    .ok_or_else(|| {
        (
            "IOSURFACE_CREATE_FAILED".to_owned(),
            "CFNumberCreate failed".to_owned(),
        )
    })
}

fn create_iosurface_slot(
    device: &wgpu::Device,
    width: u32,
    height: u32,
    bytes_per_row: usize,
    alloc_bytes: usize,
    pixel_format: SharedPixelFormat,
) -> Result<OwnedIoSurfaceSlot, (String, String)> {
    let w_i32 = i32::try_from(width).map_err(|_| {
        (
            "INVALID_ARGUMENT".to_owned(),
            "Width exceeds i32".to_owned(),
        )
    })?;
    let h_i32 = i32::try_from(height).map_err(|_| {
        (
            "INVALID_ARGUMENT".to_owned(),
            "Height exceeds i32".to_owned(),
        )
    })?;
    let bpr_i32 = i32::try_from(bytes_per_row).map_err(|_| {
        (
            "INVALID_ARGUMENT".to_owned(),
            "BytesPerRow exceeds i32".to_owned(),
        )
    })?;
    let alloc_i32 = i32::try_from(alloc_bytes).map_err(|_| {
        (
            "INVALID_ARGUMENT".to_owned(),
            "AllocSize exceeds i32".to_owned(),
        )
    })?;

    let v_width = cf_i32(w_i32)?;
    let v_height = cf_i32(h_i32)?;
    let v_bpe = cf_i32(4)?;
    let v_bpr = cf_i32(bpr_i32)?;
    let v_alloc = cf_i32(alloc_i32)?;
    let v_fmt = cf_i32(pixel_format.fourcc())?;

    let mut keys: [*const c_void; 6] = unsafe {
        [
            (kIOSurfaceWidth as *const CFString).cast::<c_void>(),
            (kIOSurfaceHeight as *const CFString).cast::<c_void>(),
            (kIOSurfaceBytesPerElement as *const CFString).cast::<c_void>(),
            (kIOSurfaceBytesPerRow as *const CFString).cast::<c_void>(),
            (kIOSurfaceAllocSize as *const CFString).cast::<c_void>(),
            (kIOSurfacePixelFormat as *const CFString).cast::<c_void>(),
        ]
    };
    let mut values: [*const c_void; 6] = [
        CFRetained::as_ptr(&v_width).as_ptr().cast::<c_void>(),
        CFRetained::as_ptr(&v_height).as_ptr().cast::<c_void>(),
        CFRetained::as_ptr(&v_bpe).as_ptr().cast::<c_void>(),
        CFRetained::as_ptr(&v_bpr).as_ptr().cast::<c_void>(),
        CFRetained::as_ptr(&v_alloc).as_ptr().cast::<c_void>(),
        CFRetained::as_ptr(&v_fmt).as_ptr().cast::<c_void>(),
    ];

    let props = unsafe {
        CFDictionary::new(
            None,
            keys.as_mut_ptr(),
            values.as_mut_ptr(),
            keys.len() as CFIndex,
            &kCFTypeDictionaryKeyCallBacks,
            &kCFTypeDictionaryValueCallBacks,
        )
    }
    .ok_or_else(|| {
        (
            "IOSURFACE_CREATE_FAILED".to_owned(),
            "CFDictionaryCreate for IOSurface properties failed".to_owned(),
        )
    })?;

    let retained_surface = unsafe { IOSurfaceRef::new(&props) }.ok_or_else(|| {
        (
            "IOSURFACE_CREATE_FAILED".to_owned(),
            "IOSurfaceCreate returned null".to_owned(),
        )
    })?;

    let hal_device = unsafe { device.as_hal::<wgpu::hal::api::Metal>() }.ok_or_else(|| {
        (
            "SHARED_TEXTURE_UNSUPPORTED".to_owned(),
            "Active wgpu device is not backed by Metal".to_owned(),
        )
    })?;
    let mtl_device = hal_device.raw_device();

    let mtl_desc = unsafe {
        MTLTextureDescriptor::texture2DDescriptorWithPixelFormat_width_height_mipmapped(
            pixel_format.mtl_format(),
            width as usize,
            height as usize,
            false,
        )
    };
    mtl_desc.setUsage(MTLTextureUsage::RenderTarget | MTLTextureUsage::ShaderRead);
    let has_unified: bool = unsafe { objc2::msg_send![&**mtl_device, hasUnifiedMemory] };
    mtl_desc.setStorageMode(if has_unified {
        MTLStorageMode::Shared
    } else {
        MTLStorageMode::Managed
    });

    let surface_raw_ptr = CFRetained::as_ptr(&retained_surface).as_ptr();
    // `newTextureWithDescriptor:iosurface:plane:` belongs to the Objective-C
    // `new` family and returns a +1 owned MTLTexture pointer (or nil).
    let raw_mtl_tex: *mut ProtocolObject<dyn MTLTexture> = unsafe {
        objc2::msg_send![
            &**mtl_device,
            newTextureWithDescriptor: &*mtl_desc,
            iosurface: surface_raw_ptr,
            plane: 0usize
        ]
    };
    let mtl_tex: Retained<ProtocolObject<dyn MTLTexture>> =
        unsafe { Retained::from_raw(raw_mtl_tex) }.ok_or_else(|| {
            (
                "IOSURFACE_TEXTURE_FAILED".to_owned(),
                "MTLDevice newTextureWithDescriptor:iosurface:plane: returned nil".to_owned(),
            )
        })?;

    let hal_tex = unsafe {
        wgpu::hal::metal::Device::texture_from_raw(
            mtl_tex,
            pixel_format.wgpu_format(),
            MTLTextureType::Type2D,
            1,
            1,
            wgpu::hal::CopyExtent {
                width,
                height,
                depth: 1,
            },
            None,
        )
    };
    drop(hal_device);

    let wgpu_desc = wgpu::TextureDescriptor {
        label: Some("Metal IOSurface shared output"),
        size: wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: pixel_format.wgpu_format(),
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT
            | wgpu::TextureUsages::COPY_DST
            | wgpu::TextureUsages::TEXTURE_BINDING,
        view_formats: &[],
    };
    let wgpu_texture = unsafe {
        device.create_texture_from_hal::<wgpu::hal::api::Metal>(
            hal_tex,
            &wgpu_desc,
            wgpu::TextureUses::COLOR_TARGET | wgpu::TextureUses::COPY_DST,
        )
    };
    let wgpu_view = wgpu_texture.create_view(&wgpu::TextureViewDescriptor::default());
    let surface = OwnedIoSurfaceRef(CFRetained::into_raw(retained_surface));

    Ok(OwnedIoSurfaceSlot {
        completed_lease: 0,
        wgpu_view,
        wgpu_texture,
        width,
        height,
        bytes: alloc_bytes,
        pixel_format,
        surface,
    })
}

/// Test-only helper mirroring Electron's `sharedTexture.importSharedTexture`
/// `CFRetain` / `CFRelease` probe on a raw `IOSurfaceRef` pointer.
#[cfg(test)]
pub(crate) fn probe_cf_retain_release(handle_bytes: [u8; 8]) -> bool {
    let raw = u64::from_ne_bytes(handle_bytes) as usize as *mut c_void;
    if raw.is_null() {
        return false;
    }
    unsafe {
        let retained = CFRetain(raw);
        if retained.is_null() {
            return false;
        }
        CFRelease(retained.cast_mut());
    }
    true
}
