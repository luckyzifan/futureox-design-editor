//! Dynamic lower-stack GPU prefix cache (`photocraft/crates/gpu/src/prefix.rs`
//! pattern) with exact node + curve witnesses.
//!
//! When editing, dragging, or undoing a layer high in a deep stack (e.g., layer
//! 195 of 200), standard full-stack compositing re-renders layers `0..194` on
//! every frame. `PrefixCache` retains composited GPU texture snapshots of
//! unchanged lower-stack prefixes (`COPY_SRC | COPY_DST`, zero render view
//! overhead) keyed by:
//! 1. Exact global scene parameters (`extent`, `floating`, `coherent_samples`,
//!    `background`, `transparent`, `grid`, `checkerboard`, `view`, color settings).
//! 2. Exact byte witnesses (`exact_node_witness::encode`) for every root and its
//!    entire descendant subtree plus all referenced analytic curve words.
//! 3. Plan-invariant checkpoint boundaries (`run_starts`).
//!
//! Host-bounded (`MAX_PREFIX_CACHE_BYTES = 64 MiB`) and atomically cleared on
//! any failed GPU submission so unexecuted commands can never poison later frames.

use crate::exact_node_witness;
use futureox_design_kernel::gpu::{GpuNode, GpuPath, GpuScene};
use futureox_design_kernel::math::Rect;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

/// Hard VRAM budget for cached lower-stack prefix checkpoints (64 MiB).
pub const MAX_PREFIX_CACHE_BYTES: u64 = 64 * 1024 * 1024;
/// Maximum number of retained prefix checkpoint depths simultaneously.
const MAX_CHECKPOINTS: usize = 4;
/// Minimum prefix root count worthwhile to snapshot on the GPU.
pub const MIN_PREFIX_ROOTS: usize = 3;

/// Content-free prefix cache metrics for honest verification and telemetry.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct PrefixCacheStats {
    pub hits: u64,
    pub captures: u64,
    pub roots_skipped: u64,
    pub bytes: u64,
    pub checkpoints: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct GlobalPrefixKey {
    extent_coords: [i32; 4],
    width: u32,
    height: u32,
    floating: bool,
    coherent_samples: bool,
    software_raster: bool,
    background: String,
    transparent: bool,
    grid: bool,
    checkerboard: bool,
    checkerboard_size: u32,
    view_bits: [u64; 3],
    color_key: Vec<u8>,
}

impl GlobalPrefixKey {
    fn from_scene(scene: &GpuScene) -> Result<Self, String> {
        let mut color_key = Vec::new();
        // Only encode global color settings and canvas seed colors here; per-node
        // resolved entries from `scene.colors` belong to each root's own witness
        // so recoloring a top layer never invalidates lower-stack checkpoints.
        exact_node_witness::write_serialized_value(
            &mut color_key,
            &(
                &scene.color_management,
                scene.colors.get(&scene.background),
                scene.colors.get("#eeeeee"),
            ),
        )?;
        Ok(Self {
            extent_coords: [
                scene.extent.x,
                scene.extent.y,
                scene.extent.w as i32,
                scene.extent.h as i32,
            ],
            width: scene.width,
            height: scene.height,
            floating: scene.float_compositing,
            coherent_samples: scene.coherent_samples,
            software_raster: scene.software_raster,
            background: scene.background.clone(),
            transparent: scene.transparent,
            grid: scene.grid,
            checkerboard: scene.checkerboard,
            checkerboard_size: scene.checkerboard_size,
            view_bits: [
                scene.view.x.to_bits(),
                scene.view.y.to_bits(),
                scene.view.zoom.to_bits(),
            ],
            color_key,
        })
    }
}

/// Exact content witness for one root subtree (serialized node tree + all
/// referenced curve words, hashed for O(1) fast reject + full byte equality).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RootWitness {
    digest: [u8; 32],
    bytes: Vec<u8>,
}

fn append_path_curves(scene: &GpuScene, path: &GpuPath, out: &mut Vec<u8>) {
    let start = (path.first as usize).saturating_mul(4);
    let end = start
        .saturating_add((path.count as usize).saturating_mul(4))
        .min(scene.curves.len());
    out.extend_from_slice(&((end.saturating_sub(start)) as u32).to_le_bytes());
    if start < end {
        for word in &scene.curves[start..end] {
            out.extend_from_slice(&word.to_bits().to_le_bytes());
        }
    }
    if let Some(area) = &path.area {
        let a_start = (area.first as usize).saturating_mul(4);
        let a_end = a_start
            .saturating_add((area.count as usize).saturating_mul(4))
            .min(scene.curves.len());
        out.extend_from_slice(&((a_end.saturating_sub(a_start)) as u32).to_le_bytes());
        if a_start < a_end {
            for word in &scene.curves[a_start..a_end] {
                out.extend_from_slice(&word.to_bits().to_le_bytes());
            }
        }
    } else {
        out.extend_from_slice(&0u32.to_le_bytes());
    }
}

fn encode_subtree(
    scene: &GpuScene,
    id: &str,
    visited: &mut HashSet<String>,
    out: &mut Vec<u8>,
) -> Result<bool, String> {
    if !visited.insert(id.to_owned()) {
        return Ok(false);
    }
    let Some(node) = scene.nodes.get(id) else {
        out.push(0);
        return Ok(true);
    };
    // Nodes that carry optical_prefix_next couple adjacent roots across an
    // uncaptured backdrop snapshot; refuse to split across them.
    if node.optical_prefix_next.is_some() || node.texture_replay.is_some() {
        return Ok(false);
    }
    out.push(1);
    exact_node_witness::write_serialized_value(out, node)?;
    append_node_curves(scene, node, out);
    append_node_colors(scene, node, out)?;
    for child in &node.children {
        if !encode_subtree(scene, child, visited, out)? {
            return Ok(false);
        }
    }
    Ok(true)
}

fn append_node_curves(scene: &GpuScene, node: &GpuNode, out: &mut Vec<u8>) {
    append_path_curves(scene, &node.fill, out);
    for stroke in &node.strokes {
        append_path_curves(scene, &stroke.path, out);
    }
}

fn append_paint_colors(
    scene: &GpuScene,
    paint: &futureox_design_kernel::gpu::GpuPaint,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    exact_node_witness::write_serialized_value(out, &scene.colors.get(&paint.color))?;
    for stop in &paint.stops {
        exact_node_witness::write_serialized_value(out, &scene.colors.get(&stop.color))?;
    }
    Ok(())
}

fn append_node_colors(scene: &GpuScene, node: &GpuNode, out: &mut Vec<u8>) -> Result<(), String> {
    for paint in &node.fills {
        append_paint_colors(scene, paint, out)?;
    }
    for stroke in &node.strokes {
        append_paint_colors(scene, &stroke.paint, out)?;
    }
    if let Some(tint) = &node.tint {
        append_paint_colors(scene, tint, out)?;
    }
    for fx in &node.effects {
        exact_node_witness::write_serialized_value(out, &scene.colors.get(&fx.color))?;
        if let Some(noise) = &fx.noise
            && let Some(sec) = &noise.secondary_color
        {
            exact_node_witness::write_serialized_value(out, &scene.colors.get(sec))?;
        }
    }
    Ok(())
}

/// Build exact subtree witnesses for each top-level root. Returns `None` if any
/// root uses texture replay, optical prefix chaining, or exceeds witness caps.
pub(crate) fn build_root_witnesses(scene: &GpuScene) -> Option<Vec<RootWitness>> {
    const MAX_TOTAL_WITNESS_BYTES: usize = 8 * 1024 * 1024;
    if scene.roots.len() < MIN_PREFIX_ROOTS || scene.extent.empty() {
        return None;
    }
    let mut total_bytes = 0usize;
    let mut witnesses = Vec::with_capacity(scene.roots.len());
    for root_id in &scene.roots {
        let mut bytes = Vec::with_capacity(256);
        let mut visited = HashSet::new();
        let ok = encode_subtree(scene, root_id, &mut visited, &mut bytes).ok()?;
        if !ok {
            return None;
        }
        total_bytes = total_bytes.saturating_add(bytes.len());
        if total_bytes > MAX_TOTAL_WITNESS_BYTES {
            return None;
        }
        let digest: [u8; 32] = Sha256::digest(&bytes).into();
        witnesses.push(RootWitness { digest, bytes });
    }
    Some(witnesses)
}

/// Action planned for the current render by `PrefixCache::prepare`.
pub(crate) struct PrefixPlan {
    /// Index of the cached checkpoint in `PrefixCache::checkpoints` to restore
    /// before starting root `resume_root`, if any.
    pub restore_slot: Option<usize>,
    /// First root index to render (`0` if cold miss, `> 0` on prefix hit).
    pub resume_root: usize,
    /// Root count after which to capture a fresh GPU checkpoint (`Some(k)` captures
    /// the planes right after root `k - 1` finishes, before root `k` runs).
    pub capture_at: Option<usize>,
    /// Bytes freed from invalidated checkpoints when the global scene key changed.
    pub freed_bytes: u64,
}

struct StoredCheckpoint {
    /// Exact number of roots `[0..root_end)` composited into `textures`.
    root_end: usize,
    /// Witness slice of `[0..root_end)` (exact verification on restore).
    witnesses: Vec<RootWitness>,
    /// One `COPY_SRC | COPY_DST` texture per plane (1 scalar or 4 coherent planes).
    textures: Vec<wgpu::Texture>,
    bytes: u64,
    last_used: u64,
}

/// Device-owned lower-stack GPU prefix cache.
pub struct PrefixCache {
    enabled: bool,
    global: Option<GlobalPrefixKey>,
    last_witnesses: Vec<RootWitness>,
    checkpoints: Vec<StoredCheckpoint>,
    bytes: u64,
    tick: u64,
    pub stats: PrefixCacheStats,
}

impl Default for PrefixCache {
    fn default() -> Self {
        Self::new(true)
    }
}

impl PrefixCache {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            global: None,
            last_witnesses: Vec::new(),
            checkpoints: Vec::new(),
            bytes: 0,
            tick: 0,
            stats: PrefixCacheStats::default(),
        }
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    pub fn set_enabled(&mut self, enabled: bool) {
        self.enabled = enabled;
        if !enabled {
            self.clear();
        }
    }

    /// Current GPU VRAM bytes held by cached prefix checkpoints.
    pub fn bytes(&self) -> u64 {
        self.bytes
    }

    /// Atomically drop all cached GPU prefix textures (required after any failed
    /// command buffer or device fault so unexecuted writes cannot poison state).
    /// Returns the number of VRAM bytes freed.
    pub fn clear(&mut self) -> u64 {
        let freed = self.bytes;
        self.global = None;
        self.last_witnesses.clear();
        self.checkpoints.clear();
        self.bytes = 0;
        self.stats.bytes = 0;
        self.stats.checkpoints = 0;
        freed
    }

    /// Plan prefix restore & dynamic edit-depth capture for `scene`.
    /// `valid_starts` marks plan-invariant `run_starts` indices (`len == roots.len() + 1`).
    pub(crate) fn prepare(
        &mut self,
        scene: &GpuScene,
        witnesses: &[RootWitness],
        valid_starts: &[bool],
    ) -> PrefixPlan {
        if !self.enabled || witnesses.len() < MIN_PREFIX_ROOTS {
            return PrefixPlan {
                restore_slot: None,
                resume_root: 0,
                capture_at: None,
                freed_bytes: 0,
            };
        }
        let Ok(global) = GlobalPrefixKey::from_scene(scene) else {
            return PrefixPlan {
                restore_slot: None,
                resume_root: 0,
                capture_at: None,
                freed_bytes: 0,
            };
        };
        let plane_count = if scene.coherent_samples { 4u64 } else { 1u64 };
        let bpp = if scene.float_compositing { 16u64 } else { 4u64 };
        let checkpoint_bytes =
            u64::from(scene.extent.w) * u64::from(scene.extent.h) * bpp * plane_count;
        if checkpoint_bytes == 0 || checkpoint_bytes > MAX_PREFIX_CACHE_BYTES {
            return PrefixPlan {
                restore_slot: None,
                resume_root: 0,
                capture_at: None,
                freed_bytes: 0,
            };
        }

        let mut freed_bytes = 0u64;
        if self.global.as_ref() != Some(&global) {
            freed_bytes = self.clear();
            self.global = Some(global);
        }

        self.tick = self.tick.wrapping_add(1);

        // 1. Find the deepest retained checkpoint whose exact witnesses match
        //    `witnesses[0..cp.root_end]` and lands on a plan-invariant start.
        let mut best_slot: Option<usize> = None;
        let mut best_end = 0usize;
        for (idx, cp) in self.checkpoints.iter().enumerate() {
            if cp.root_end <= witnesses.len()
                && cp.root_end > best_end
                && valid_starts.get(cp.root_end).copied().unwrap_or(false)
                && cp.witnesses.as_slice() == &witnesses[..cp.root_end]
            {
                best_end = cp.root_end;
                best_slot = Some(idx);
            }
        }

        // 2. Compare against previous frame's root witnesses to locate the
        //    exact edit depth (`common_prefix`), automatically tracking edits
        //    up/down the stack (`photocraft/prefix.rs` strategy).
        let common_prefix = self
            .last_witnesses
            .iter()
            .zip(witnesses.iter())
            .take_while(|(a, b)| a == b)
            .count();

        let snap_to_start = |target: usize| -> Option<usize> {
            let mut k = target.min(witnesses.len());
            while k >= MIN_PREFIX_ROOTS {
                if valid_starts.get(k).copied().unwrap_or(false) {
                    return Some(k);
                }
                k -= 1;
            }
            None
        };

        // Pick a capture point when editing above `best_end`:
        // - If the user edited at `common_prefix < witnesses.len()`, capture
        //   right at `common_prefix` so the very next drag frame skips `0..common_prefix`!
        // - On a cold scene (`witnesses.len() > MIN_PREFIX_ROOTS`), capture at
        //   `witnesses.len() - 1` so editing the top root hits on the very first drag!
        let desired_capture = if common_prefix < witnesses.len() && common_prefix >= MIN_PREFIX_ROOTS
        {
            snap_to_start(common_prefix)
        } else if self.checkpoints.is_empty() && witnesses.len() > MIN_PREFIX_ROOTS {
            snap_to_start(witnesses.len() - 1)
        } else {
            None
        };

        let capture_at = desired_capture.filter(|&k| k > best_end && k < witnesses.len());

        if let Some(slot) = best_slot {
            self.checkpoints[slot].last_used = self.tick;
            self.stats.hits += 1;
            self.stats.roots_skipped += best_end as u64;
        }
        self.last_witnesses = witnesses.to_vec();

        PrefixPlan {
            restore_slot: best_slot,
            resume_root: best_end,
            capture_at,
            freed_bytes,
        }
    }

    /// Borrow the stored textures for `slot` so the caller can issue
    /// `encoder.copy_texture_to_texture` into the active frame planes.
    pub(crate) fn checkpoint_textures(&self, slot: usize) -> Option<&[wgpu::Texture]> {
        self.checkpoints.get(slot).map(|cp| cp.textures.as_slice())
    }

    /// Allocate & record GPU copies of `planes` into a new checkpoint at `root_end`.
    /// Returns `(allocated_bytes, freed_bytes)` for exact `GpuMemoryLedger` updates.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn capture(
        &mut self,
        device: &wgpu::Device,
        encoder: &mut wgpu::CommandEncoder,
        planes: &[&wgpu::Texture],
        extent: Rect,
        floating: bool,
        root_end: usize,
        witnesses: &[RootWitness],
    ) -> (u64, u64) {
        if !self.enabled || planes.is_empty() || root_end == 0 || root_end > witnesses.len() {
            return (0, 0);
        }
        let bpp = if floating { 16u64 } else { 4u64 };
        let bytes = u64::from(extent.w) * u64::from(extent.h) * bpp * (planes.len() as u64);
        if bytes == 0 || bytes > MAX_PREFIX_CACHE_BYTES {
            return (0, 0);
        }

        let mut freed = 0u64;
        // Replace any existing checkpoint at the same depth.
        if let Some(pos) = self.checkpoints.iter().position(|c| c.root_end == root_end) {
            let removed = self.checkpoints.remove(pos);
            self.bytes = self.bytes.saturating_sub(removed.bytes);
            freed += removed.bytes;
        }

        // Evict LRU checkpoints until both memory budget and slot cap fit.
        while (self.bytes.saturating_add(bytes) > MAX_PREFIX_CACHE_BYTES
            || self.checkpoints.len() >= MAX_CHECKPOINTS)
            && !self.checkpoints.is_empty()
        {
            if let Some((oldest_idx, _)) = self
                .checkpoints
                .iter()
                .enumerate()
                .min_by_key(|(_, c)| c.last_used)
            {
                let evicted = self.checkpoints.remove(oldest_idx);
                self.bytes = self.bytes.saturating_sub(evicted.bytes);
                freed += evicted.bytes;
            }
        }

        let format = if floating {
            wgpu::TextureFormat::Rgba32Float
        } else {
            wgpu::TextureFormat::Rgba8Unorm
        };
        let size = wgpu::Extent3d {
            width: extent.w,
            height: extent.h,
            depth_or_array_layers: 1,
        };
        let mut stored = Vec::with_capacity(planes.len());
        for src in planes {
            let tex = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("design_gpu_prefix_checkpoint"),
                size,
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format,
                // Copy-only texture without view matches Vulkan/Metal best practice.
                usage: wgpu::TextureUsages::COPY_SRC | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            encoder.copy_texture_to_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: src,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                wgpu::TexelCopyTextureInfo {
                    texture: &tex,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                size,
            );
            stored.push(tex);
        }

        self.tick = self.tick.wrapping_add(1);
        self.bytes = self.bytes.saturating_add(bytes);
        self.stats.captures += 1;
        self.stats.bytes = self.bytes;
        self.checkpoints.push(StoredCheckpoint {
            root_end,
            witnesses: witnesses[..root_end].to_vec(),
            textures: stored,
            bytes,
            last_used: self.tick,
        });
        self.stats.checkpoints = self.checkpoints.len();
        (bytes, freed)
    }
}
