//! Dirty-region tile cache over the native compositor.
//!
//! Every edit currently recomposites the whole viewport. This module splits
//! the output into fixed device-pixel tiles (matching the kernel's
//! [`futureox_design_kernel::tile_stack`] addressing), fingerprints the scene
//! inputs that can influence each tile, and re-composites only tiles whose
//! fingerprint changed. Unchanged tiles are replayed from cached presented
//! bytes, so the assembled frame is byte-identical to a full re-render.
//!
//! The fingerprint has two layers:
//!
//! * a **global key** — every input that affects all pixels at once (viewport
//!   transform, background, raster flags, colour management). A zoom or a
//!   content change drops the tile entries. An integer device-pixel pan keeps
//!   the previous presented frame, shifts the overlap, and draws only the
//!   exposed band plus effect support.
//! * a **per-tile key** — every node whose *influence rectangle* covers the
//!   tile, each contributing a SHA-256 of its serialized GPU command form
//!   plus the exact analytic curve segments it references (indices alone
//!   would alias when another node shifts the shared curve buffer).
//!   Unchanged nodes reuse that SHA-256 only when a new exact witness — the
//!   full serialized event bytes plus those curve words — compares equal.
//!   A content digest is not an admission key.
//!
//! Influence rectangles start at each node's compiled working rect (which
//! already includes effect bleed and stroke margins) and are widened by two
//! rules before use:
//!
//! 1. A mask child's edits change its consumer's output across the consumer's
//!    whole rect (outside the mask, content is hidden) — the mask inherits the
//!    consumer's rect.
//! 2. Backdrop samplers (background blur, glass) read their capture region and
//!    emit across their own rect — any node overlapping a capture inherits the
//!    sampler's rect, covering both directions of the dependency.
//!
//! Dirty tiles are recomposited through the kernel's cropped compiler
//! (`compile_gpu_region`, command version 8), which preserves the camera and
//! composed matrices bit-for-bit. An analytic SDR scene whose curves overrun
//! one native scene can also seed a cold cache through those bounded crops.
//! Anything this module cannot serve — pixel-preview resampling, presentation
//! crops, oversized viewports —
//! returns an error the caller answers with the ordinary full-frame path; it
//! never silently substitutes different pixels.
//!
//! Desktop `design-render serve` compiles a scene and then draws that prepared
//! scene. [`TileCache::prepare_desktop_draw`] runs before that compile: an
//! identical static direct-viewport request replays the presented bytes and
//! does not compile or draw again. A prepared scene that does get compiled is
//! still retained after it is presented. A resampled crop is never inserted
//! into this direct-viewport cache.
//!
//! [`TileCache::draw_desktop`] is the serve entry that adds the integer-pan
//! lane in front of that compile: for a phase-locked whole-pixel camera move it
//! shifts the previously presented frame and repaints only the exposed band
//! plus effect support, exactly like the batch `--pan-step` flow. The pan
//! source is recorded only for a direct-viewport (`DesktopAdmission::Present`)
//! frame, and the shift additionally proves that the new camera would still be
//! one direct native scene before it serves any reused pixel, so the
//! partitioned lane keeps today's exact path. Callers route through
//! [`TileCache::draw_desktop`] only when the host opted in
//! (`FUTUREOX_SERVE_PAN_REUSE`); the full-frame path stays the default
//! fallback on every refusal.
use crate::device::{
    MAX_READBACK_BATCH_BYTES, MAX_SCENE_CURVE_WORDS, NativeGpu, ReadbackBatch, RenderedFrame,
    SCENE_WORK_BUDGET_ERROR, present_bytes, readback_stride,
};
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::gpu::{GpuNode, GpuScene};
use futureox_design_kernel::math::{Point, Rect};
use futureox_design_kernel::native_accel::Sha256Stream as Sha256;
use futureox_design_kernel::scene::selected_backdrop;
use futureox_design_kernel::tile_stack::TILE_SIZE;
use futureox_design_kernel::{
    Engine, RenderOptions,
    renderer::{pan_repaint_rects, shift_viewport_bytes},
};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

/// Cache upper bound derives from trusted host memory; larger viewports fall
/// back to the full-frame path instead of growing host memory without limit.
fn max_cache_tiles() -> usize {
    futureox_design_kernel::capacity::gpu_cache_tiles_limit()
}
/// Retained exact node witnesses. This does not raise the tile-pixel or
/// kernel program budgets. A witness that does not fit is not memoized, and
/// that node keeps paying the full JSON key.
const MAX_FINGERPRINT_BYTES: usize = 16 * 1024 * 1024;
/// Cached tile payloads keyed by device tile coordinate.
type TileFrames = HashMap<(i32, i32), (Vec<u8>, Option<Vec<f32>>)>;

type Key = [u8; 32];

struct NodeFingerprint {
    /// Exact bytes that justified `key`. Admission compares this whole buffer.
    witness: Vec<u8>,
    key: Key,
    epoch: u64,
    charge: usize,
}

fn fingerprint_charge(id_len: usize, witness_len: usize) -> Option<usize> {
    witness_len.checked_add(id_len)?.checked_add(256)
}

fn charge_fits(used: usize, old: usize, charge: usize, limit: usize) -> bool {
    charge <= limit && used.saturating_sub(old).saturating_add(charge) <= limit
}

struct CachedTile {
    key: Key,
    /// Presented RGBA8 bytes for the tile's on-screen rectangle.
    rgba: Vec<u8>,
    /// Presented linear samples for managed scenes.
    linear: Option<Vec<f32>>,
}

/// Counters for honest reporting: what was reused, what was repainted, and
/// what forced the slow path.
#[derive(Clone, Debug, Default, Serialize)]
pub struct TileCacheStats {
    pub tiles_total: usize,
    pub tiles_cached: usize,
    pub tiles_rendered: usize,
    /// Full-frame compositions: cold cache or global-key invalidation.
    pub full_frames: usize,
    /// SHA-256 fingerprinting + influence computation time.
    pub key_ms: f64,
    /// Scene compile time (full scene plus per-tile crops).
    pub compile_ms: f64,
    /// Whole render call, including assembly.
    pub render_ms: f64,
    pub cache_bytes: usize,
    /// Full-scene compiles the desktop serve path performed for this call.
    pub scene_compiles: usize,
    /// Desktop frames replayed from presented bytes without compiling.
    pub scene_reuses: usize,
}

/// How a compiled desktop scene may use the direct-viewport cache.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DesktopAdmission {
    /// Oversized analytic scene. Draw it through the partitioned tile cache,
    /// then retain the presented bytes.
    Partition,
    /// Direct viewport that fits one native scene. The caller draws it once
    /// and the presented bytes are retained.
    Present,
    /// Resampled crop, or a viewport this cache will not store. The caller
    /// draws it and nothing is retained.
    Reject,
}

/// Desktop serve decision. `Replay` has already skipped scene compilation.
pub enum DesktopPrepare {
    Replay(RenderedFrame),
    Miss {
        scene: Box<GpuScene>,
        admission: DesktopAdmission,
    },
}

/// The serve entry's decision. Every returned frame is byte-identical to a
/// full render at the requested camera; only the route differs.
pub enum DesktopDraw {
    /// Identical camera: presented bytes replayed without compiling.
    Replay(RenderedFrame),
    /// Phase-locked whole-pixel camera move: retained bytes shifted, only the
    /// exposed band repainted. No scene was compiled for this camera.
    PanShift(RenderedFrame),
    /// The caller must run the ordinary prepared draw (compile already done).
    Miss {
        scene: Box<GpuScene>,
        admission: DesktopAdmission,
    },
}

/// Which lane produced a serve frame. Never changes bytes; carried for
/// counters, diagnostics and the serve parity tests.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DesktopRoute {
    Replay,
    PanShift,
    Present,
    Partition,
}

impl DesktopRoute {
    /// Frames assembled from tiled/cropped composition rather than one full
    /// composition (replay, pan band, partition) update the per-tile counters.
    pub fn reuses_tiles(self) -> bool {
        !matches!(self, Self::Present)
    }
}

/// One serve frame plus the lane that produced it.
pub struct DesktopServeFrame {
    pub frame: RenderedFrame,
    pub route: DesktopRoute,
    /// `true` when the frame came from tiled composition (partition/reuse)
    /// rather than one full composition.
    pub from_tiles: bool,
}

/// Presented desktop frame retained for an identical static request.
struct RetainedDesktop {
    lineage: (u64, bool, bool),
    options: String,
    width: u32,
    height: u32,
    managed: bool,
}

/// Last presented viewport that an integer pan may shift. Tile fingerprints
/// stay on the edit path; this frame is only a camera translation source.
struct PanFrame {
    lineage: (u64, bool, bool),
    page: String,
    width: u32,
    height: u32,
    zoom_bits: u64,
    x_bits: u64,
    y_bits: u64,
    profile: RasterProfile,
    transparent: bool,
    grid: bool,
    checkerboard: bool,
    /// Upper bound on the full scene at this camera: curve words and nodes the
    /// direct compile would install. Recorded from the actual full compile for
    /// a served direct viewport and carried forward as `previous bound + band`
    /// across a shift. `None` means no bound was recorded (the batch lane keeps
    /// its historical behaviour); the serve pan lane refuses to shift without
    /// it, because a camera that needs the partitioned lane must stay on
    /// today's path.
    budget: Option<(usize, usize)>,
    rgba: Vec<u8>,
    linear: Option<Vec<f32>>,
}

pub struct TileCache {
    entries: rustc_hash::FxHashMap<(i32, i32), CachedTile>,
    global_key: Option<(Key, bool)>,
    retained: Option<RetainedDesktop>,
    pan_frame: Option<PanFrame>,
    fingerprints: HashMap<String, NodeFingerprint, foldhash::quality::RandomState>,
    fingerprint_bytes: usize,
    fingerprint_epoch: u64,
    witness_scratch: Vec<u8>,
    pub stats: TileCacheStats,
}

/// One visible device tile: grid address plus its on-screen rectangle
/// (partial at the right/bottom viewport edges).
#[derive(Clone, Copy)]
struct Tile {
    col: i32,
    row: i32,
    rect: Rect,
}

fn tiles_for(width: u32, height: u32) -> Vec<Tile> {
    tiles_for_side(width, height, TILE_SIZE as u32)
}

fn tiles_for_side(width: u32, height: u32, side: u32) -> Vec<Tile> {
    let mut tiles = Vec::new();
    let mut row = 0;
    let mut y = 0;
    while y < height {
        let mut col = 0;
        let mut x = 0;
        while x < width {
            let w = side.min(width - x);
            let h = side.min(height - y);
            tiles.push(Tile {
                col,
                row,
                rect: Rect::new(x as i32, y as i32, w, h),
            });
            x += side;
            col += 1;
        }
        y += side;
        row += 1;
    }
    tiles
}

fn chunk_pan_rects(rects: &[(u32, u32, u32, u32)]) -> Vec<Rect> {
    let side = TILE_SIZE as u32;
    let mut chunks = Vec::new();
    for &(x, y, w, h) in rects {
        if w == 0 || h == 0 {
            continue;
        }
        let mut top = y;
        while top < y + h {
            let height = side.min(y + h - top);
            let mut left = x;
            while left < x + w {
                let width = side.min(x + w - left);
                chunks.push(Rect::new(left as i32, top as i32, width, height));
                left += width;
            }
            top += height;
        }
    }
    chunks
}

fn shift_rgba_frame(previous: &[u8], width: u32, height: u32, dx: i32, dy: i32) -> Option<Vec<u8>> {
    let len = (width as usize)
        .checked_mul(4)
        .and_then(|stride| stride.checked_mul(height as usize))?;
    if previous.len() != len {
        return None;
    }
    Some(shift_viewport_bytes(previous, width, height, dx, dy))
}

fn shift_linear_frame(previous: &[f32], width: u32, height: u32, dx: i32, dy: i32) -> Vec<f32> {
    let w = width as i32;
    let h = height as i32;
    let stride = width as usize * 4;
    let mut out = vec![0f32; stride * height as usize];
    let dest_x0 = dx.max(0);
    let dest_x1 = (w + dx).min(w);
    let dest_y0 = dy.max(0);
    let dest_y1 = (h + dy).min(h);
    if dest_x1 <= dest_x0 || dest_y1 <= dest_y0 {
        return out;
    }
    let row = (dest_x1 - dest_x0) as usize * 4;
    for y in dest_y0..dest_y1 {
        let src_y = y - dy;
        let src_x = dest_x0 - dx;
        let dst = y as usize * stride + dest_x0 as usize * 4;
        let src = src_y as usize * stride + src_x as usize * 4;
        out[dst..dst + row].copy_from_slice(&previous[src..src + row]);
    }
    out
}

fn copy_rgba_rect(frame: &mut [u8], frame_w: u32, rect: Rect, packed: &[u8]) -> bool {
    copy_packed(frame, frame_w, rect, packed, 1)
}

fn copy_linear_rect(frame: &mut [f32], frame_w: u32, rect: Rect, packed: &[f32]) -> bool {
    copy_packed(frame, frame_w, rect, packed, 1)
}

fn copy_packed<T: Copy>(
    frame: &mut [T],
    frame_w: u32,
    rect: Rect,
    packed: &[T],
    _unit: u8,
) -> bool {
    let w = rect.w as usize;
    let h = rect.h as usize;
    if w == 0 || h == 0 || packed.len() != w * h * 4 {
        return false;
    }
    let stride = frame_w as usize * 4;
    let x = rect.x as usize;
    let y = rect.y as usize;
    if x.saturating_mul(4).saturating_add(w * 4) > stride
        || y.saturating_add(h) > frame.len() / stride
    {
        return false;
    }
    for row in 0..h {
        let dst = (y + row) * stride + x * 4;
        let src = row * w * 4;
        frame[dst..dst + w * 4].copy_from_slice(&packed[src..src + w * 4]);
    }
    true
}

fn f64_key(v: f64) -> [u8; 8] {
    v.to_bits().to_le_bytes()
}

/// Everything that can change every pixel at once. The viewport transform is
/// compared bit-exactly so a camera nudge never borrows stale tiles.
fn global_key(scene: &GpuScene) -> Result<Key, String> {
    // Top-level painter order is not contained in any node's own command.
    // Stream both JSON fragments into the hasher without allocating strings.
    let mut hasher = Sha256::new();
    hasher.update(b"global-v2");
    hasher.update(&scene.width.to_le_bytes());
    hasher.update(&scene.height.to_le_bytes());
    hasher.update(&scene.extent.x.to_le_bytes());
    hasher.update(&scene.extent.y.to_le_bytes());
    hasher.update(&scene.extent.w.to_le_bytes());
    hasher.update(&scene.extent.h.to_le_bytes());
    hasher.update(&f64_key(scene.view.x));
    hasher.update(&f64_key(scene.view.y));
    hasher.update(&f64_key(scene.view.zoom));
    hasher.update(scene.background.as_bytes());
    hasher.update(&[u8::from(scene.transparent), u8::from(scene.grid)]);
    hasher.update(&[u8::from(scene.checkerboard)]);
    hasher.update(&scene.checkerboard_size.to_le_bytes());
    {
        let mut writer = Sha256Writer::new(&mut hasher);
        serde_json::to_writer(&mut writer, &scene.roots).map_err(|e| e.to_string())?;
    }
    hasher.update(&[
        u8::from(scene.float_compositing),
        u8::from(scene.coherent_samples),
        u8::from(scene.backdrop_samples),
        u8::from(scene.integrated_blur),
        u8::from(scene.software_raster),
    ]);
    match &scene.color_management {
        Some(settings) => {
            let mut writer = Sha256Writer::new(&mut hasher);
            serde_json::to_writer(&mut writer, settings).map_err(|e| e.to_string())?;
        }
        None => hasher.update(b"none"),
    }
    Ok(hasher.finalize())
}

/// Capture region of a backdrop-sampling node: its own rect union the
/// `backdrop_box` neighbourhood it reads.
fn capture_rect(n: &GpuNode) -> Rect {
    let base = n.rect;
    if futureox_design_kernel::scene::selected_backdrop(&n.effects).is_none() {
        return base;
    }
    let (x, y, w, h) = (
        n.backdrop_box[0].floor() as i32,
        n.backdrop_box[1].floor() as i32,
        n.backdrop_box[2].ceil().max(0.) as i32,
        n.backdrop_box[3].ceil().max(0.) as i32,
    );
    base.union(Rect::new(x, y, w as u32, h as u32))
}

fn curve_slice(scene: &GpuScene, first: u32, count: u32) -> &[f32] {
    // GPU storage addresses count vec4 words; the backing Vec counts f32s.
    let range = (first as usize).checked_mul(4).and_then(|start| {
        (count as usize)
            .checked_mul(4)
            .and_then(|len| start.checked_add(len).map(|end| start..end))
    });
    range
        .and_then(|range| scene.curves.get(range))
        .unwrap_or(&[])
}

fn feed_curve_bits(scene: &GpuScene, node: &GpuNode, mut emit: impl FnMut(&[u8])) {
    let mut push = |first: u32, count: u32| {
        let slice = curve_slice(scene, first, count);
        if let Some(bytes) = futureox_design_kernel::native_accel::f32_le_bytes(slice) {
            emit(bytes);
        } else {
            for value in slice {
                emit(&value.to_bits().to_le_bytes());
            }
        }
    };
    if let Some(area) = &node.fill.area {
        push(area.first, area.count);
    }
    if let Some(analytic) = &node.fill.analytic {
        // Legacy analytic paths count segments, each occupying four vec4s.
        push(analytic.first, analytic.count.saturating_mul(4));
    }
    for stroke in &node.strokes {
        if let Some(area) = &stroke.path.area {
            push(area.first, area.count);
        }
        if let Some(analytic) = &stroke.path.analytic {
            push(analytic.first, analytic.count.saturating_mul(4));
        }
    }
    let mut spread_rects: Vec<[i32; 4]> = Vec::new();
    if !scene.shadow_spread_paths.is_empty() {
        for fx in &node.effects {
            if fx.visible {
                let key =
                    futureox_design_kernel::sketch_shadow_optics::spread_path_key(&node.id, fx);
                if let Some(path) = scene.shadow_spread_paths.get(&key) {
                    if let Some(area) = &path.area {
                        push(area.first, area.count);
                    }
                    spread_rects.push([
                        path.rect.x,
                        path.rect.y,
                        path.rect.w as i32,
                        path.rect.h as i32,
                    ]);
                }
            }
        }
    }
    for words in spread_rects {
        for word in words {
            emit(&word.to_le_bytes());
        }
    }
}

fn write_curve_bits(out: &mut Vec<u8>, scene: &GpuScene, node: &GpuNode) {
    feed_curve_bits(scene, node, |bytes| out.extend_from_slice(bytes));
}

#[cfg(test)]
fn curves_bits(scene: &GpuScene, node: &GpuNode) -> Vec<u8> {
    let mut bits = Vec::new();
    write_curve_bits(&mut bits, scene, node);
    bits
}

struct Sha256Writer<'a> {
    hasher: &'a mut Sha256,
    buf: [u8; 4096],
    len: usize,
}

impl<'a> Sha256Writer<'a> {
    #[inline]
    fn new(hasher: &'a mut Sha256) -> Self {
        Self {
            hasher,
            buf: [0u8; 4096],
            len: 0,
        }
    }

    #[inline]
    fn flush_inner(&mut self) {
        if self.len > 0 {
            self.hasher.update(&self.buf[..self.len]);
            self.len = 0;
        }
    }
}

impl Drop for Sha256Writer<'_> {
    fn drop(&mut self) {
        self.flush_inner();
    }
}

impl std::io::Write for Sha256Writer<'_> {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if data.len() >= self.buf.len() {
            self.flush_inner();
            self.hasher.update(data);
            return Ok(data.len());
        }
        if self.len + data.len() > self.buf.len() {
            self.flush_inner();
        }
        self.buf[self.len..self.len + data.len()].copy_from_slice(data);
        self.len += data.len();
        Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.flush_inner();
        Ok(())
    }
}

fn hash_curve_bits(hasher: &mut Sha256, scene: &GpuScene, node: &GpuNode) {
    feed_curve_bits(scene, node, |bytes| hasher.update(bytes));
}

/// Exact preimage witness for [`node_key`]: every JSON serializer event, then
/// the same curve words `node_key` hashes. Byte equality is the only proof
/// that the previously hashed JSON and curve words are unchanged.
/// Returns the byte offset where the curve words start inside `out`.
fn write_exact_witness(
    out: &mut Vec<u8>,
    scene: &GpuScene,
    node: &GpuNode,
) -> Result<usize, String> {
    out.extend_from_slice(b"exact-node-v1");
    let serde_at = out.len();
    out.extend_from_slice(&0u64.to_le_bytes());
    crate::exact_node_witness::write_serialized_value(out, node)?;
    let serde_len =
        u64::try_from(out.len() - serde_at - 8).map_err(|_| "Exact witness overflow")?;
    out[serde_at..serde_at + 8].copy_from_slice(&serde_len.to_le_bytes());
    let curve_at = out.len();
    out.extend_from_slice(&0u64.to_le_bytes());
    let curve_bytes_start = out.len();
    write_curve_bits(out, scene, node);
    let curve_len =
        u64::try_from(out.len() - curve_at - 8).map_err(|_| "Exact witness overflow")?;
    out[curve_at..curve_at + 8].copy_from_slice(&curve_len.to_le_bytes());
    Ok(curve_bytes_start)
}

fn node_key_with_curves(n: &GpuNode, curves: &[u8]) -> Result<Key, String> {
    let mut hasher = Sha256::new();
    {
        let mut writer = Sha256Writer::new(&mut hasher);
        serde_json::to_writer(&mut writer, n).map_err(|e| e.to_string())?;
    }
    hasher.update(curves);
    Ok(hasher.finalize())
}

/// Per-node content fingerprint: the serialized GPU command node plus the
/// exact analytic curve segments it references, streamed directly into SHA-256
/// without allocating intermediate JSON strings or curve byte buffers.
fn node_key(scene: &GpuScene, n: &GpuNode) -> Result<Key, String> {
    let mut hasher = Sha256::new();
    {
        let mut writer = Sha256Writer::new(&mut hasher);
        serde_json::to_writer(&mut writer, n).map_err(|e| e.to_string())?;
    }
    hash_curve_bits(&mut hasher, scene, n);
    Ok(hasher.finalize())
}

/// Nodes whose clamped tile footprint exceeds this threshold are stored once
/// in `InfluenceIndex::large_nodes` rather than duplicated across many cells,
/// preventing full-canvas backgrounds from collapsing the 2D grid back to a
/// linear scan.
const LARGE_NODE_TILE_THRESHOLD: i64 = 8;

/// Influence rectangle per node in `scene.nodes`'s deterministic lexicographical
/// id order: where edits to this node can change pixels. Starts at the compiled
/// working rect; see the module docs for the mask and backdrop widening rules.
fn influence_rects(scene: &GpuScene) -> Vec<(&str, Rect)> {
    let mut rects: Vec<(&str, Rect)> = scene
        .nodes
        .iter()
        .map(|(id, node)| (id.as_str(), node.rect))
        .collect();
    // Masks consume their group's content: editing the mask changes the
    // group output across the whole consumer rect.
    for node in scene.nodes.values() {
        if let Some(mask) = &node.mask_id
            && let Ok(idx) = rects.binary_search_by(|(id, _)| (*id).cmp(mask.as_str()))
        {
            rects[idx].1 = rects[idx].1.union(node.rect);
        }
    }
    // Backdrop samplers read their capture region and emit across their own
    // rect, so content overlapping a capture inherits the sampler's rect.
    let mut samplers: Vec<(&str, Rect, Rect)> = Vec::new();
    let mut capture_union: Option<Rect> = None;
    for (id, node) in &scene.nodes {
        if futureox_design_kernel::scene::selected_backdrop(&node.effects).is_some() {
            let capture = capture_rect(node);
            if !capture.empty() {
                capture_union = Some(match capture_union {
                    Some(existing) => existing.union(capture),
                    None => capture,
                });
                samplers.push((id.as_str(), capture, node.rect));
            }
        }
    }
    if let Some(union_rect) = capture_union {
        for (idx, (id, node)) in scene.nodes.iter().enumerate() {
            // O(1) AABB reject for nodes outside all backdrop capture regions.
            if node.rect.intersect(union_rect).empty() {
                continue;
            }
            let rect = &mut rects[idx].1;
            for &(sampler_id, capture, sampler_rect) in &samplers {
                if sampler_id != id.as_str() && !node.rect.intersect(capture).empty() {
                    *rect = rect.union(sampler_rect);
                }
            }
        }
    }
    rects
}

/// Nodes influencing a device rect, sorted for deterministic hashing.
fn influencers<'a>(influence: &[(&'a str, Rect)], rect: Rect) -> Vec<&'a str> {
    influence
        .iter()
        .filter(|(_, r)| !r.intersect(rect).empty())
        .map(|(id, _)| *id)
        .collect()
}

/// 2D tile-grid spatial influence lookup with large-span overflow list.
///
/// [`influencers`] tests every influence rectangle for every tile, so a frame
/// pays nodes x tiles rectangle tests. The 2D index files each bounded node
/// once under the `(col, row)` tile cells it can touch and places oversized
/// backgrounds/artboards into a compact sorted `large_nodes` list so they
/// never blow up the grid or trigger linear fallback. Streaming queries merge
/// the tile cell with `large_nodes` in strictly ascending ordinal (= sorted id)
/// order with zero per-tile heap allocations.
struct InfluenceIndex<'a> {
    influence: &'a [(&'a str, Rect)],
    first_column: i64,
    first_row: i64,
    col_count: usize,
    row_count: usize,
    cells: Vec<Vec<u32>>,
    large_nodes: Vec<u32>,
}

impl<'a> InfluenceIndex<'a> {
    /// Bucket every influence rectangle into the 2D `(col, row)` tile grid of
    /// `tiles`. The grid dimensions follow the tile grid, never the host-owned
    /// viewport extent, so the index stays bounded by `MAX_CACHE_TILES`.
    fn new(influence: &'a [(&'a str, Rect)], tiles: &[Tile]) -> Self {
        let fallback = || Self {
            influence,
            first_column: 0,
            first_row: 0,
            col_count: 0,
            row_count: 0,
            cells: Vec::new(),
            large_nodes: Vec::new(),
        };
        let side = i64::from(TILE_SIZE as i32);
        let Some(first_tile) = tiles.first() else {
            return fallback();
        };
        let mut first_column = i64::from(first_tile.col);
        let mut last_column = first_column;
        let mut first_row = i64::from(first_tile.row);
        let mut last_row = first_row;
        for tile in &tiles[1..] {
            let col = i64::from(tile.col);
            let row = i64::from(tile.row);
            first_column = first_column.min(col);
            last_column = last_column.max(col);
            first_row = first_row.min(row);
            last_row = last_row.max(row);
        }
        let Some(col_count) = usize::try_from(last_column - first_column + 1).ok() else {
            return fallback();
        };
        let Some(row_count) = usize::try_from(last_row - first_row + 1).ok() else {
            return fallback();
        };
        let Some(cell_count) = col_count.checked_mul(row_count) else {
            return fallback();
        };
        if cell_count <= 1
            || cell_count > max_cache_tiles()
            || influence.len() < 64
            || u32::try_from(influence.len()).is_err()
        {
            return fallback();
        }
        let mut cells = vec![Vec::new(); cell_count];
        let mut large_nodes = Vec::new();
        for (ord, &(_, rect)) in influence.iter().enumerate() {
            // An empty rectangle intersects nothing, so no bucket needs it.
            if rect.empty() {
                continue;
            }
            let left = i64::from(rect.x).div_euclid(side);
            let right = (i64::from(rect.x) + i64::from(rect.w) - 1).div_euclid(side);
            let c_from = left.max(first_column);
            let c_to = right.min(last_column);
            if c_from > c_to {
                continue;
            }
            let top = i64::from(rect.y).div_euclid(side);
            let bottom = (i64::from(rect.y) + i64::from(rect.h) - 1).div_euclid(side);
            let r_from = top.max(first_row);
            let r_to = bottom.min(last_row);
            if r_from > r_to {
                continue;
            }
            let ord_u32 = ord as u32;
            let span = (c_to - c_from + 1).saturating_mul(r_to - r_from + 1);
            if span > LARGE_NODE_TILE_THRESHOLD {
                large_nodes.push(ord_u32);
                continue;
            }
            for row in r_from..=r_to {
                let row_offset = (row - first_row) as usize * col_count;
                for col in c_from..=c_to {
                    cells[row_offset + (col - first_column) as usize].push(ord_u32);
                }
            }
        }
        Self {
            influence,
            first_column,
            first_row,
            col_count,
            row_count,
            cells,
            large_nodes,
        }
    }

    /// Visit every influencing node `(ordinal, id)` for `tile` in the exact
    /// same sorted id order [`influencers`] returns, with zero allocations.
    fn for_each_influencer(&self, tile: Rect, mut visit: impl FnMut(usize, &'a str)) {
        if tile.empty() {
            return;
        }
        if !self.cells.is_empty() {
            let side = i64::from(TILE_SIZE as i32);
            let left = i64::from(tile.x).div_euclid(side);
            let right = (i64::from(tile.x) + i64::from(tile.w) - 1).div_euclid(side);
            let top = i64::from(tile.y).div_euclid(side);
            let bottom = (i64::from(tile.y) + i64::from(tile.h) - 1).div_euclid(side);
            if left == right
                && top == bottom
                && let (Ok(col_idx), Ok(row_idx)) = (
                    usize::try_from(left - self.first_column),
                    usize::try_from(top - self.first_row),
                )
                && col_idx < self.col_count
                && row_idx < self.row_count
            {
                let cell = &self.cells[row_idx * self.col_count + col_idx];
                let large = &self.large_nodes;
                // Two-way merge of two strictly sorted, disjoint ordinal lists
                // preserves exact lexicographical node id order.
                let (mut ci, mut li) = (0usize, 0usize);
                while ci < cell.len() && li < large.len() {
                    let c_ord = cell[ci];
                    let l_ord = large[li];
                    let ord = if c_ord < l_ord {
                        ci += 1;
                        c_ord as usize
                    } else {
                        li += 1;
                        l_ord as usize
                    };
                    let (id, rect) = self.influence[ord];
                    if !rect.intersect(tile).empty() {
                        visit(ord, id);
                    }
                }
                while ci < cell.len() {
                    let ord = cell[ci] as usize;
                    ci += 1;
                    let (id, rect) = self.influence[ord];
                    if !rect.intersect(tile).empty() {
                        visit(ord, id);
                    }
                }
                while li < large.len() {
                    let ord = large[li] as usize;
                    li += 1;
                    let (id, rect) = self.influence[ord];
                    if !rect.intersect(tile).empty() {
                        visit(ord, id);
                    }
                }
                return;
            }
        }
        // Fallback for small scenes, cross-tile rects, or off-grid queries:
        // scan the dense sorted slice so no caller receives a narrower set.
        for (ord, &(id, rect)) in self.influence.iter().enumerate() {
            if !rect.intersect(tile).empty() {
                visit(ord, id);
            }
        }
    }

    /// Influencing node ids for one tile, in the same order [`influencers`]
    /// returns them. Bucketing only narrows the candidates: the exact
    /// intersection above still decides, so the id set is identical.
    #[cfg(test)]
    fn influencers(&self, tile: Rect) -> Vec<&'a str> {
        let mut out = Vec::new();
        self.for_each_influencer(tile, |_, id| out.push(id));
        out
    }
}

fn tile_key(global: &Key, influence: &InfluenceIndex<'_>, node_keys: &[Key], tile: Tile) -> Key {
    let mut hasher = Sha256::new();
    hasher.update(b"tile-v1");
    hasher.update(global);
    hasher.update(tile.col.to_le_bytes());
    hasher.update(tile.row.to_le_bytes());
    hasher.update(tile.rect.w.to_le_bytes());
    hasher.update(tile.rect.h.to_le_bytes());
    influence.for_each_influencer(tile.rect, |ord, id| {
        hasher.update(id.as_bytes());
        if let Some(key) = node_keys.get(ord) {
            hasher.update(key);
        }
    });
    hasher.finalize().into()
}

/// Split a presented full-frame buffer into per-tile cache entries.
fn split_frame(
    tiles: &[Tile],
    key_for: impl Fn(usize, &Tile) -> Key,
    width: u32,
    rgba: &[u8],
    linear: Option<&[f32]>,
) -> rustc_hash::FxHashMap<(i32, i32), CachedTile> {
    let mut entries =
        rustc_hash::FxHashMap::with_capacity_and_hasher(tiles.len(), Default::default());
    for (index, tile) in tiles.iter().enumerate() {
        let mut tile_rgba = Vec::with_capacity(tile.rect.pixels() * 4);
        let mut tile_linear = linear.map(|_| Vec::with_capacity(tile.rect.pixels() * 4));
        for row in 0..tile.rect.h as usize {
            let src = ((tile.rect.y as usize + row) * width as usize + tile.rect.x as usize) * 4;
            tile_rgba.extend_from_slice(&rgba[src..src + tile.rect.w as usize * 4]);
            if let (Some(values), Some(out)) = (linear, tile_linear.as_mut()) {
                out.extend_from_slice(&values[src..src + tile.rect.w as usize * 4]);
            }
        }
        entries.insert(
            (tile.col, tile.row),
            CachedTile {
                key: key_for(index, tile),
                rgba: tile_rgba,
                linear: tile_linear,
            },
        );
    }
    entries
}

fn needs_partitioned_crops(scene: &GpuScene, profile: RasterProfile) -> bool {
    scene.curves.len() > MAX_SCENE_CURVE_WORDS && partition_profile(scene, profile)
}

fn partition_profile(scene: &GpuScene, profile: RasterProfile) -> bool {
    profile == RasterProfile::Analytic
        && scene.color_management.is_none()
        && scene.float_compositing
        && !scene.software_raster
        && !scene.integrated_blur
        && !scene.coherent_samples
        && !scene.backdrop_samples
        && scene.version == 7
        && scene.presentation.is_none()
        && scene.resolve.is_none()
        && scene.nodes.len() <= futureox_design_kernel::capacity::gpu_scene_nodes_limit()
}

#[derive(Clone, Copy)]
struct BackdropRead {
    capture: Rect,
    reach: i32,
}

fn pointwise_shadow_source(node: &GpuNode) -> bool {
    node.children.is_empty()
        && !node.passthrough
        && !node.mask
        && node.mask_id.is_none()
        && node.blend == "normal"
        && node.effects.iter().all(|effect| !effect.visible)
        && node.strokes.is_empty()
        && node
            .fills
            .iter()
            .all(|fill| !fill.visible || fill.kind == "solid")
}

fn partition_backdrop_reads(scene: &GpuScene) -> Result<Vec<BackdropRead>, String> {
    if scene.dense_paint.is_some() {
        return Err(SCENE_WORK_BUDGET_ERROR.into());
    }
    let mut pending: Vec<_> = scene.roots.iter().rev().collect();
    let mut visited = HashSet::new();
    let mut reads = Vec::new();
    while let Some(id) = pending.pop() {
        let Some(node) = scene.nodes.get(id) else {
            continue;
        };
        if !visited.insert(id) {
            return Err(SCENE_WORK_BUDGET_ERROR.into());
        }
        pending.extend(node.children.iter().rev());
        let backdrop = selected_backdrop(&node.effects);
        if node.sketch_layer_gaussian.is_some()
            || node.gaussian_region.is_some()
            || node.wide_image_gaussian.is_some()
            || node.source_filter_field.is_some()
            || node.capture_replay.is_some()
            || node.texture_replay.is_some()
        {
            return Err(SCENE_WORK_BUDGET_ERROR.into());
        }
        for effect in node.effects.iter().filter(|effect| effect.visible) {
            if backdrop.is_some_and(|selected| std::ptr::eq(selected, effect)) {
                continue;
            }
            // Ordinary crops already guard these finite foreground filters.
            // A shadow on outlined text also uses that guard: its immediate
            // solid glyph children only contribute alpha at the same pixel.
            let guarded_source = node.children.is_empty()
                || (effect.kind == "shadow"
                    && node.mask_id.is_none()
                    && node
                        .children
                        .iter()
                        .all(|id| scene.nodes.get(id).is_some_and(pointwise_shadow_source)));
            if !matches!(effect.kind.as_str(), "gaussian-blur" | "shadow")
                || !guarded_source
                || backdrop.is_some()
                || node.passthrough
                || effect.gradient_blur.is_some()
                || effect.color_controls.is_some()
                || effect.spread != 0.
            {
                return Err(SCENE_WORK_BUDGET_ERROR.into());
            }
        }
        let Some(effect) = backdrop else {
            continue;
        };
        // The scalar compositor captures a direct Sketch backdrop before
        // the node's fills. Rotated, progressive and other optical reads
        // need their own dependency proof before using this path.
        if !effect.sketch_backdrop
            || effect.kind != "background-blur"
            || effect.gradient_blur.is_some()
            || node.rotated_backdrop_bounds.is_some()
            || !node.children.is_empty()
        {
            return Err(SCENE_WORK_BUDGET_ERROR.into());
        }
        let [x, y, w, h] = node.backdrop_box;
        if w <= 0.
            || h <= 0.
            || !node.backdrop_box.iter().all(|value| value.is_finite())
            || !(x + w).is_finite()
            || !(y + h).is_finite()
        {
            return Err(SCENE_WORK_BUDGET_ERROR.into());
        }
        let capture = Rect::from_points([Point::new(x, y), Point::new(x + w, y + h)].into_iter());
        let radii = futureox_design_kernel::effects::gaussian_box_radii(
            effect.sketch_backdrop_sigma(node.matrix.max_scale()),
        )?;
        // The box passes read successive neighbours. The two extra device
        // pixels retain the fractional capture/output sample neighbours.
        reads.push(BackdropRead {
            capture,
            reach: radii.into_iter().sum::<u32>() as i32 + 2,
        });
    }
    if reads.len()
        != scene
            .nodes
            .values()
            .filter(|n| selected_backdrop(&n.effects).is_some())
            .count()
    {
        return Err(SCENE_WORK_BUDGET_ERROR.into());
    }
    Ok(reads)
}

fn required_partition_crop(output: Rect, frame: Rect, reads: &[BackdropRead]) -> Rect {
    // A lens reads what was drawn before it. Add its true input to the
    // viewport so earlier foreground filters compute those pixels too.
    // Earlier lenses see the new demand, without charging this lens twice.
    let mut demand = output;
    for read in reads.iter().rev() {
        let affected = demand.intersect(read.capture.expand(2));
        if !affected.empty() {
            demand = demand.union(affected.expand(read.reach).intersect(read.capture));
        }
    }
    demand.intersect(frame)
}

// The kernel expands the crop by the finite foreground read halo and
// preserves global camera coordinates. Admit only local effects here. A
// backdrop, replay or a different compositing domain needs its own proof.
fn bounded_noise_surface(scene: &GpuScene) -> bool {
    if scene.extent.pixels() < 4_194_304
        || scene.dense_paint.is_some()
        || ![
            scene.extent.x,
            scene.extent.y,
            scene.extent.right(),
            scene.extent.bottom(),
        ]
        .iter()
        .all(|x| x.unsigned_abs() <= 1_048_576)
    {
        return false;
    }
    let mut noise = false;
    for n in scene.nodes.values() {
        if n.capture_replay.is_some()
            || n.texture_replay.is_some()
            || n.source_filter_field.is_some()
            || n.wide_image_gaussian.is_some()
            || n.gaussian_region.is_some()
            || n.sketch_layer_gaussian.is_some()
        {
            return false;
        }
        for effect in n.effects.iter().filter(|e| e.visible) {
            if !matches!(effect.kind.as_str(), "noise" | "texture" | "blur")
                || effect.color_controls.is_some()
                || effect.sketch_backdrop
                || effect.gradient_blur.as_ref().is_some_and(|gradient| {
                    // A local gradient blur uses the endpoint maximum in
                    // effect_outset. Reject the Sketch ramp and any extent
                    // beyond the kernel's 2048-pixel maximum read halo.
                    effect.kind != "blur"
                        || gradient.sketch.is_some()
                        || !(0.0..=1024.0).contains(&(effect.blur_radius() * n.matrix.max_scale()))
                })
            {
                return false;
            }
            noise |= effect.kind == "noise";
        }
    }
    noise
}

/// Each pair is (disjoint destination core, guarded compile extent). The
/// compiler retains one geometry preparation for the whole camera.
pub(crate) fn surface_partitions(
    scene: &GpuScene,
    options: &RenderOptions,
    surface_budget: u64,
) -> Result<Option<Vec<(Rect, Rect)>>, String> {
    let large = needs_partitioned_crops(scene, options.raster_profile);
    let procedural = !large
        && cfg!(target_os = "macos")
        && std::env::var("CORE_NATIVE_NAVIGATION").as_deref() == Ok("1")
        && partition_profile(scene, options.raster_profile)
        && bounded_noise_surface(scene);
    if !large && !procedural {
        return Ok(None);
    }
    if scene.width != options.width || scene.height != options.height {
        return Err(SCENE_WORK_BUDGET_ERROR.into());
    }
    let frame = Rect::new(0, 0, options.width, options.height);
    // Group four adjacent cores where the host can afford the larger
    // working set. The device still charges the assembly and each draw.
    let tiles = if procedural && surface_budget >= 512 * 1024 * 1024 {
        tiles_for_side(frame.w, frame.h, 2 * TILE_SIZE as u32)
    } else {
        tiles_for(frame.w, frame.h)
    };
    if tiles.is_empty() || tiles.len() > max_cache_tiles() {
        return Err(SCENE_WORK_BUDGET_ERROR.into());
    }
    let reads = if procedural {
        Vec::new()
    } else {
        partition_backdrop_reads(scene)?
    };
    let regions = tiles
        .into_iter()
        .map(|tile| (tile.rect, required_partition_crop(tile.rect, frame, &reads)))
        .collect();
    Ok(Some(regions))
}

pub(crate) fn compile_partition_crop(
    engine: &mut Engine,
    options: &RenderOptions,
    viewport: Rect,
    prepare: Option<Rect>,
) -> Result<GpuScene, String> {
    let tile_limit = TILE_SIZE as u32 + 2;
    if viewport.w <= tile_limit && viewport.h <= tile_limit {
        return engine.compile_gpu_region(options, viewport, prepare);
    }
    // The existing native capture envelope keeps the global camera and
    // version-8 output rect. Its kernel viewport bound and the compositor's
    // per-scene, surface and remaining command limits still apply.
    let mut request = serde_json::to_value(options).map_err(|error| error.to_string())?;
    request["captureViewport"] = serde_json::json!(viewport);
    if let Some(prepare) = prepare {
        request["prepareViewport"] = serde_json::json!(prepare);
    }
    engine.compile_gpu_request(&request.to_string())
}

/// Split the dirty list into staging groups that each fit the readback batch
/// budget. Group size tracks the padded slot bytes, so the staging buffer
/// never grows with the viewport; the tile order (and therefore the byte
/// layout of every tile) is untouched.
fn readback_groups(
    dirty: &[(Tile, Key)],
    bytes_per_pixel: u32,
) -> Result<Vec<std::ops::Range<usize>>, String> {
    let mut groups = Vec::new();
    let mut start = 0;
    let mut bytes = 0u64;
    for (index, (tile, _)) in dirty.iter().enumerate() {
        let slot =
            u64::from(readback_stride(tile.rect.w, bytes_per_pixel)) * u64::from(tile.rect.h);
        if slot > MAX_READBACK_BATCH_BYTES {
            return Err("GPU readback staging exceeds its batch budget".into());
        }
        if bytes + slot > MAX_READBACK_BATCH_BYTES {
            groups.push(start..index);
            start = index;
            bytes = 0;
        }
        bytes += slot;
    }
    if start < dirty.len() {
        groups.push(start..dirty.len());
    }
    Ok(groups)
}

#[derive(Default)]
struct FrameTotals {
    remaining_commands: Option<usize>,
    draw_calls: usize,
    submissions: usize,
    peak_bytes: u64,
    encode_ms: f64,
    readback_ms: f64,
}

impl TileCache {
    pub fn new() -> Self {
        TileCache {
            entries: rustc_hash::FxHashMap::default(),
            global_key: None,
            retained: None,
            pan_frame: None,
            fingerprints: HashMap::with_hasher(foldhash::quality::RandomState::default()),
            fingerprint_bytes: 0,
            fingerprint_epoch: 0,
            witness_scratch: Vec::new(),
            stats: TileCacheStats::default(),
        }
    }

    /// Dense per-node keys aligned 1:1 with `scene.nodes`'s sorted BTreeMap order.
    /// Every returned key matches [`node_key`] for the same scene; a stored key
    /// is reused only when the new exact witness compares equal byte-for-byte.
    fn node_keys_dense(&mut self, scene: &GpuScene) -> Result<Vec<Key>, String> {
        self.fingerprint_epoch = self.fingerprint_epoch.checked_add(1).unwrap_or_else(|| {
            self.fingerprints.clear();
            self.fingerprint_bytes = 0;
            1
        });
        let mut keys = Vec::with_capacity(scene.nodes.len());
        for (id, node) in &scene.nodes {
            keys.push(self.fingerprint_for(id, scene, node)?);
        }
        self.sweep_fingerprints();
        Ok(keys)
    }

    #[cfg(test)]
    fn node_keys<'s>(
        &mut self,
        scene: &'s GpuScene,
    ) -> Option<std::collections::BTreeMap<&'s str, Key>> {
        let keys = self.node_keys_dense(scene).ok()?;
        Some(
            scene
                .nodes
                .keys()
                .zip(keys)
                .map(|(id, key)| (id.as_str(), key))
                .collect(),
        )
    }

    fn fingerprint_for(
        &mut self,
        id: &str,
        scene: &GpuScene,
        node: &GpuNode,
    ) -> Result<Key, String> {
        let mut scratch = std::mem::take(&mut self.witness_scratch);
        scratch.clear();
        let Ok(curve_bytes_start) = write_exact_witness(&mut scratch, scene, node) else {
            self.witness_scratch = scratch;
            return node_key(scene, node);
        };
        if let Some(entry) = self.fingerprints.get_mut(id)
            && entry.witness == scratch
        {
            entry.epoch = self.fingerprint_epoch;
            let key = entry.key;
            self.witness_scratch = scratch;
            return Ok(key);
        }
        let key = node_key_with_curves(node, &scratch[curve_bytes_start..])?;
        self.remember(id, key, scratch);
        Ok(key)
    }

    fn remember(&mut self, id: &str, key: Key, mut scratch: Vec<u8>) {
        let Some(charge) = fingerprint_charge(id.len(), scratch.len()) else {
            self.forget(id);
            return;
        };
        let old = self
            .fingerprints
            .get(id)
            .map(|entry| entry.charge)
            .unwrap_or(0);
        if !charge_fits(self.fingerprint_bytes, old, charge, MAX_FINGERPRINT_BYTES) {
            self.forget(id);
            return;
        }
        self.fingerprint_bytes = self.fingerprint_bytes.saturating_sub(old) + charge;
        if let Some(entry) = self.fingerprints.get_mut(id) {
            // Swap the newly serialized bytes in and keep the old witness
            // buffer as the next scratch allocation.
            std::mem::swap(&mut entry.witness, &mut scratch);
            entry.key = key;
            entry.epoch = self.fingerprint_epoch;
            entry.charge = charge;
            self.witness_scratch = scratch;
        } else {
            self.fingerprints.insert(
                id.to_owned(),
                NodeFingerprint {
                    witness: scratch,
                    key,
                    epoch: self.fingerprint_epoch,
                    charge,
                },
            );
        }
    }

    fn forget(&mut self, id: &str) {
        if let Some(old) = self.fingerprints.remove(id) {
            self.fingerprint_bytes = self.fingerprint_bytes.saturating_sub(old.charge);
        }
    }

    fn sweep_fingerprints(&mut self) {
        let epoch = self.fingerprint_epoch;
        let mut dropped = 0;
        self.fingerprints.retain(|_, entry| {
            if entry.epoch == epoch {
                true
            } else {
                dropped += entry.charge;
                false
            }
        });
        self.fingerprint_bytes = self.fingerprint_bytes.saturating_sub(dropped);
    }

    /// Drop all cached tiles (for example when the GPU device is lost).
    pub fn clear(&mut self) {
        self.entries.clear();
        self.global_key = None;
        self.retained = None;
        self.pan_frame = None;
    }

    /// Decide the next desktop `serve_frame` draw.
    ///
    /// An identical static direct viewport replays retained presented bytes
    /// and does not call [`Engine::compile_gpu`]. Any other request compiles
    /// once. The compiled scene is returned to the caller; retaining it is
    /// [`Self::finish_desktop_draw`]'s job, including when the caller already
    /// holds that prepared scene.
    pub fn prepare_desktop_draw(
        &mut self,
        engine: &mut Engine,
        options: &RenderOptions,
    ) -> Result<DesktopPrepare, String> {
        if let Some(frame) = self.replay_retained(engine, options)? {
            return Ok(DesktopPrepare::Replay(frame));
        }
        self.stats = TileCacheStats::default();
        let scene = engine.compile_gpu(options)?;
        let admission = self.admit_desktop(options, &scene);
        Ok(DesktopPrepare::Miss {
            scene: Box::new(scene),
            admission,
        })
    }

    /// Forget a retained desktop frame before a draw that rebuilds tile bytes.
    ///
    /// Partitioned composition replaces `entries` as it runs. Keeping the old
    /// identity across that rebuild would replay another camera's pixels.
    pub fn invalidate_desktop_retention(&mut self) {
        self.retained = None;
    }

    /// Record one desktop compile and, when `admission` allows it, retain the
    /// bytes that were actually presented. A rejected resampled crop leaves
    /// any previous direct-viewport frame in place.
    pub fn finish_desktop_draw(
        &mut self,
        engine: &Engine,
        options: &RenderOptions,
        admission: DesktopAdmission,
        frame: &RenderedFrame,
    ) {
        self.stats.scene_compiles = 1;
        self.stats.scene_reuses = 0;
        if admission == DesktopAdmission::Reject {
            return;
        }
        self.store_presented(engine, options, frame);
    }

    /// Serve decision for one desktop frame, ordered by cost:
    ///
    /// 1. identical camera — replay the retained presented bytes;
    /// 2. phase-locked whole-pixel pan — shift the retained frame and repaint
    ///    only the exposed band (only when `pan_reuse` and a direct-viewport
    ///    pan source with a recorded admission bound exists);
    /// 3. otherwise compile once and hand the scene to the caller, exactly as
    ///    [`Self::prepare_desktop_draw`] does.
    ///
    /// `damage` is accepted for protocol fidelity but deliberately not
    /// consulted: caller-declared damage cannot prove that an unrepainted
    /// region is unchanged, and execution policy is host-owned. The exposed
    /// band of a camera move is derived from the shift itself, so correctness
    /// never depends on the request's damage list.
    pub fn render_desktop(
        &mut self,
        gpu: &mut NativeGpu,
        engine: &mut Engine,
        options: &RenderOptions,
        _damage: Option<&[[f64; 4]]>,
        pan_reuse: bool,
    ) -> Result<DesktopDraw, String> {
        if let Some(frame) = self.replay_retained(engine, options)? {
            return Ok(DesktopDraw::Replay(frame));
        }
        if pan_reuse && self.pan_frame.is_some() {
            // The shift lane reports its own tile counters; never inherit the
            // previous frame's full-frame/key/compile counters.
            self.stats = TileCacheStats::default();
            if let Some(frame) = self.shift_pan_frame(gpu, engine, options, true)? {
                // The shifted frame is a complete direct viewport. Retain it so
                // an identical camera afterwards replays without compiling.
                self.store_presented(engine, options, &frame);
                return Ok(DesktopDraw::PanShift(frame));
            }
        }
        match self.prepare_desktop_draw(engine, options)? {
            // The replay above already answered an identical camera.
            DesktopPrepare::Replay(frame) => Ok(DesktopDraw::Replay(frame)),
            DesktopPrepare::Miss { scene, admission } => Ok(DesktopDraw::Miss { scene, admission }),
        }
    }

    /// Record the pan-shift source after a serve draw. Only a direct-viewport
    /// (`Present`) admission with a recorded whole-scene budget becomes a pan
    /// source; partitioned and rejected frames clear it so the next camera
    /// change stays on the ordinary path. Colour-managed scenes pass `None`:
    /// the kernel's pan halo fails closed for them, so a retained pan copy
    /// could never be used (and would only hold a second linear buffer).
    pub fn remember_desktop_pan(
        &mut self,
        engine: &Engine,
        options: &RenderOptions,
        admission: DesktopAdmission,
        frame: &RenderedFrame,
        budget: Option<(usize, usize)>,
    ) {
        if admission != DesktopAdmission::Present || budget.is_none() {
            self.pan_frame = None;
            return;
        }
        self.remember_pan_frame(engine, options, frame, budget);
    }

    /// One desktop serve frame: reuse lanes first, then today's exact draw.
    ///
    /// A partitioned admission keeps its historical ordering — retention is
    /// dropped before the rebuild, an unsupported partition still receives the
    /// ordinary native admission result, and the presented bytes are retained
    /// afterwards. Only direct-viewport admissions record a pan source.
    pub fn draw_desktop(
        &mut self,
        gpu: &mut NativeGpu,
        engine: &mut Engine,
        options: &RenderOptions,
        damage: Option<&[[f64; 4]]>,
        pan_reuse: bool,
    ) -> Result<DesktopServeFrame, String> {
        match self.render_desktop(gpu, engine, options, damage, pan_reuse)? {
            DesktopDraw::Replay(frame) => Ok(DesktopServeFrame {
                frame,
                route: DesktopRoute::Replay,
                from_tiles: true,
            }),
            DesktopDraw::PanShift(frame) => Ok(DesktopServeFrame {
                frame,
                route: DesktopRoute::PanShift,
                from_tiles: true,
            }),
            DesktopDraw::Miss { scene, admission } => {
                // Colour-managed scenes never pan-shift (the kernel's halo
                // fails closed), so they record no pan source at all.
                let budget = scene
                    .color_management
                    .is_none()
                    .then(|| (scene.curves.len(), scene.nodes.len()));
                let (frame, from_tiles) = if admission == DesktopAdmission::Partition {
                    // Partitioned composition replaces cached tile bytes.
                    // Drop the previous identity first so a failed rebuild
                    // cannot replay another camera.
                    self.invalidate_desktop_retention();
                    match self.render_oversized_scene(gpu, engine, options, &scene) {
                        Ok(Some(frame)) => (frame, true),
                        // An unsupported partition still receives the ordinary
                        // native admission error.
                        _ => (gpu.render(&scene)?, false),
                    }
                } else {
                    (gpu.render(&scene)?, false)
                };
                // The scene above was already compiled. Retain that presented
                // frame unless admission rejected a resampled crop.
                self.finish_desktop_draw(engine, options, admission, &frame);
                if pan_reuse {
                    self.remember_desktop_pan(engine, options, admission, &frame, budget);
                }
                Ok(DesktopServeFrame {
                    frame,
                    route: if admission == DesktopAdmission::Partition {
                        DesktopRoute::Partition
                    } else {
                        DesktopRoute::Present
                    },
                    from_tiles,
                })
            }
        }
    }

    fn admit_desktop(&self, options: &RenderOptions, scene: &GpuScene) -> DesktopAdmission {
        // Pixel preview and export publish a resampled crop. Those scenes are
        // valid ordinary renders and are not direct-viewport cache entries.
        if options.pixel_preview.is_some()
            || scene.presentation.is_some()
            || scene.resolve.is_some()
            || scene.output.is_some()
            || scene.width != options.width
            || scene.height != options.height
        {
            return DesktopAdmission::Reject;
        }
        let tiles = tiles_for(options.width, options.height);
        if tiles.is_empty() || tiles.len() > max_cache_tiles() {
            return DesktopAdmission::Reject;
        }
        if needs_partitioned_crops(scene, options.raster_profile) {
            DesktopAdmission::Partition
        } else {
            DesktopAdmission::Present
        }
    }

    fn replay_retained(
        &mut self,
        engine: &Engine,
        options: &RenderOptions,
    ) -> Result<Option<RenderedFrame>, String> {
        let (managed, width, height) = {
            let Some(retained) = &self.retained else {
                return Ok(None);
            };
            let Some(lineage) = engine.gpu_scene_lineage() else {
                return Ok(None);
            };
            if retained.lineage != lineage
                || retained.width != options.width
                || retained.height != options.height
            {
                return Ok(None);
            }
            let options_key = serde_json::to_string(options).map_err(|error| error.to_string())?;
            if retained.options != options_key {
                return Ok(None);
            }
            (retained.managed, retained.width, retained.height)
        };
        let tiles = tiles_for(width, height);
        if tiles.is_empty()
            || tiles
                .iter()
                .any(|tile| !self.entries.contains_key(&(tile.col, tile.row)))
        {
            return Ok(None);
        }
        let started = Instant::now();
        let (rgba, linear) = self.assemble(&tiles, width, height, &HashMap::new(), managed);
        let render_ms = started.elapsed().as_secs_f64() * 1000.;
        self.stats = TileCacheStats {
            tiles_total: tiles.len(),
            tiles_cached: tiles.len(),
            tiles_rendered: 0,
            render_ms,
            cache_bytes: self.retained_bytes(),
            scene_reuses: 1,
            ..TileCacheStats::default()
        };
        Ok(Some(RenderedFrame {
            width,
            height,
            rgba,
            linear,
            draw_calls: 0,
            submissions: 0,
            peak_texture_bytes: 0,
            render_ms,
            encode_ms: 0.,
            readback_ms: 0.,
        }))
    }

    /// Replace the retained frame only after the new bytes are known to be a
    /// complete direct viewport. A refusal leaves the previous frame alone.
    fn store_presented(&mut self, engine: &Engine, options: &RenderOptions, frame: &RenderedFrame) {
        let Some(lineage) = engine.gpu_scene_lineage() else {
            return;
        };
        if frame.width != options.width || frame.height != options.height {
            return;
        }
        let pixels = (frame.width as usize).saturating_mul(frame.height as usize);
        if frame.rgba.len() != pixels.saturating_mul(4) {
            return;
        }
        let managed = match &frame.linear {
            Some(values) if values.len() == pixels.saturating_mul(4) => true,
            Some(_) => return,
            None => false,
        };
        let tiles = tiles_for(frame.width, frame.height);
        if tiles.is_empty() || tiles.len() > max_cache_tiles() {
            return;
        }
        let Ok(options_key) = serde_json::to_string(options) else {
            return;
        };
        self.entries = split_frame(
            &tiles,
            |_, _| [0u8; 32],
            frame.width,
            &frame.rgba,
            frame.linear.as_deref(),
        );
        self.global_key = None;
        self.retained = Some(RetainedDesktop {
            lineage,
            options: options_key,
            width: frame.width,
            height: frame.height,
            managed,
        });
        self.stats.cache_bytes = self.retained_bytes();
    }

    fn retained_bytes(&self) -> usize {
        self.entries
            .values()
            .map(|entry| {
                entry.rgba.len() + entry.linear.as_ref().map_or(0, |values| values.len() * 4)
            })
            .sum()
    }

    /// Render `options` through the tile cache. On any condition this module
    /// cannot serve exactly — pixel preview, presentation crops, oversized
    /// viewports — returns `Err` and the caller must run the ordinary
    /// full-frame [`NativeGpu::render`].
    pub fn render(
        &mut self,
        gpu: &mut NativeGpu,
        engine: &mut Engine,
        options: &RenderOptions,
    ) -> Result<RenderedFrame, String> {
        self.stats = TileCacheStats::default();
        if let Some(frame) = self.replay_pan_frame(options, engine) {
            return Ok(frame);
        }
        if let Some(frame) = self.shift_pan_frame(gpu, engine, options, false)? {
            return Ok(frame);
        }
        let frame = self.render_with_scene(gpu, engine, options, None)?;
        self.remember_pan_frame(engine, options, &frame, None);
        Ok(frame)
    }

    /// Partition only an oversized analytic SDR scene. Serve callers already
    /// compiled this scene and keep their ordinary render path when it fits.
    pub fn render_oversized_scene(
        &mut self,
        gpu: &mut NativeGpu,
        engine: &mut Engine,
        options: &RenderOptions,
        scene: &GpuScene,
    ) -> Result<Option<RenderedFrame>, String> {
        if !needs_partitioned_crops(scene, options.raster_profile) {
            self.clear();
            self.stats = TileCacheStats::default();
            return Ok(None);
        }
        self.render_with_scene(gpu, engine, options, Some(scene))
            .map(Some)
    }

    fn pan_identity(engine: &Engine, options: &RenderOptions) -> Option<(u64, bool, bool)> {
        if options.grid
            || options.checkerboard
            || options.interactive_effects
            || options.pixel_preview.is_some()
            || options.animation.is_some()
        {
            return None;
        }
        engine.gpu_scene_lineage()
    }

    fn remember_pan_frame(
        &mut self,
        engine: &Engine,
        options: &RenderOptions,
        frame: &RenderedFrame,
        budget: Option<(usize, usize)>,
    ) {
        let Some(lineage) = Self::pan_identity(engine, options) else {
            self.pan_frame = None;
            return;
        };
        let expected = options.width as usize * options.height as usize * 4;
        if frame.width != options.width
            || frame.height != options.height
            || frame.rgba.len() != expected
        {
            self.pan_frame = None;
            return;
        }
        if frame
            .linear
            .as_ref()
            .is_some_and(|values| values.len() != expected)
        {
            self.pan_frame = None;
            return;
        }
        self.pan_frame = Some(PanFrame {
            lineage,
            page: options.page_id.clone(),
            width: options.width,
            height: options.height,
            zoom_bits: options.view.zoom.to_bits(),
            x_bits: options.view.x.to_bits(),
            y_bits: options.view.y.to_bits(),
            profile: options.raster_profile,
            transparent: options.transparent,
            grid: options.grid,
            checkerboard: options.checkerboard,
            budget,
            rgba: frame.rgba.clone(),
            linear: frame.linear.clone(),
        });
    }

    fn replay_pan_frame(
        &mut self,
        options: &RenderOptions,
        engine: &Engine,
    ) -> Option<RenderedFrame> {
        let saved = self.pan_frame.as_ref()?;
        let lineage = Self::pan_identity(engine, options)?;
        if saved.lineage != lineage
            || saved.page != options.page_id
            || saved.width != options.width
            || saved.height != options.height
            || saved.zoom_bits != options.view.zoom.to_bits()
            || saved.x_bits != options.view.x.to_bits()
            || saved.y_bits != options.view.y.to_bits()
            || saved.profile != options.raster_profile
            || saved.transparent != options.transparent
            || saved.grid != options.grid
            || saved.checkerboard != options.checkerboard
        {
            return None;
        }
        let tiles = tiles_for(options.width, options.height);
        self.stats.tiles_total = tiles.len();
        self.stats.tiles_cached = tiles.len();
        self.stats.scene_reuses = 1;
        self.stats.cache_bytes =
            saved.rgba.len() + saved.linear.as_ref().map_or(0, |v| v.len() * 4);
        Some(RenderedFrame {
            width: options.width,
            height: options.height,
            rgba: saved.rgba.clone(),
            linear: saved.linear.clone(),
            draw_calls: 0,
            submissions: 0,
            peak_texture_bytes: 0,
            render_ms: 0.,
            encode_ms: 0.,
            readback_ms: 0.,
        })
    }

    /// Shift the last presented frame and draw only the exposed band. `Ok(None)`
    /// leaves the cache untouched so the caller paints a full frame.
    ///
    /// `prove_admission` is set by the serve lane: the shift then only serves
    /// pixels when the previous presented camera recorded its full-scene budget
    /// and the new camera provably stays inside one direct native scene
    /// (`previous bound + band <= the device's whole-scene limits`). Without
    /// that proof the camera could need the partitioned lane, which must keep
    /// today's exact path. The batch `--pan-step` lane passes `false` and keeps
    /// its historical behaviour.
    fn shift_pan_frame(
        &mut self,
        gpu: &mut NativeGpu,
        engine: &mut Engine,
        options: &RenderOptions,
        prove_admission: bool,
    ) -> Result<Option<RenderedFrame>, String> {
        let Some(saved) = self.pan_frame.as_ref() else {
            return Ok(None);
        };
        let Some(lineage) = Self::pan_identity(engine, options) else {
            return Ok(None);
        };
        if saved.lineage != lineage
            || saved.page != options.page_id
            || saved.width != options.width
            || saved.height != options.height
            || saved.zoom_bits != options.view.zoom.to_bits()
            || saved.profile != options.raster_profile
            || saved.transparent != options.transparent
            || saved.grid != options.grid
            || saved.checkerboard != options.checkerboard
            || saved.rgba.len() != options.width as usize * options.height as usize * 4
        {
            return Ok(None);
        }
        let budget = saved.budget;
        if prove_admission && budget.is_none() {
            return Ok(None);
        }
        let old_x = f64::from_bits(saved.x_bits);
        let old_y = f64::from_bits(saved.y_bits);
        let dx = options.view.x - old_x;
        let dy = options.view.y - old_y;
        if !dx.is_finite()
            || !dy.is_finite()
            || dx.fract() != 0.
            || dy.fract() != 0.
            || old_x - old_x.floor() != options.view.x - options.view.x.floor()
            || old_y - old_y.floor() != options.view.y - options.view.y.floor()
        {
            return Ok(None);
        }
        let dx_i = dx as i32;
        let dy_i = dy as i32;
        if dx != f64::from(dx_i)
            || dy != f64::from(dy_i)
            || (dx_i == 0 && dy_i == 0)
            || dx_i.abs() >= options.width as i32
            || dy_i.abs() >= options.height as i32
        {
            return Ok(None);
        }
        let Some(halo) = engine.pan_translation_halo(options, dx_i, dy_i)? else {
            return Ok(None);
        };
        let rects = pan_repaint_rects(options.width, options.height, dx_i, dy_i, halo);
        let mut repaint = 0u64;
        for (_, _, w, h) in &rects {
            repaint = repaint.saturating_add(u64::from(*w).saturating_mul(u64::from(*h)));
        }
        let frame_pixels = u64::from(options.width).saturating_mul(u64::from(options.height));
        if rects.is_empty() || repaint == 0 || repaint.saturating_mul(2) > frame_pixels {
            return Ok(None);
        }
        let started = Instant::now();
        let Some(mut rgba) =
            shift_rgba_frame(&saved.rgba, options.width, options.height, dx_i, dy_i)
        else {
            return Ok(None);
        };
        let mut linear = saved
            .linear
            .as_deref()
            .map(|values| shift_linear_frame(values, options.width, options.height, dx_i, dy_i));
        let chunks = chunk_pan_rects(&rects);
        if chunks.is_empty() {
            return Ok(None);
        }
        let prepare = chunks
            .iter()
            .skip(1)
            .fold(chunks[0], |acc, rect| acc.union(*rect));
        let mut totals = FrameTotals::default();
        let mut band_curves = 0usize;
        let mut band_nodes = 0usize;
        for chunk in chunks {
            let scene = match engine.compile_gpu_region(options, chunk, Some(prepare)) {
                Ok(scene) => scene,
                Err(_) => return Ok(None),
            };
            // Whole-scene admission proof: every node the new full scene would
            // paint either intersected the previous presented viewport (its
            // words are in `budget`) or only exists inside this repaint band
            // (its words are in the crop scenes). The sum is therefore an upper
            // bound; a camera that could cross into the partitioned lane (or
            // past the device's whole-scene limits) is refused and served by
            // the ordinary full path instead.
            if let Some((curve_bound, node_bound)) = budget {
                band_curves = band_curves.saturating_add(scene.curves.len());
                band_nodes = band_nodes.saturating_add(scene.nodes.len());
                if curve_bound.saturating_add(band_curves) > MAX_SCENE_CURVE_WORDS
                    || node_bound.saturating_add(band_nodes)
                        > futureox_design_kernel::capacity::gpu_scene_nodes_limit()
                {
                    return Ok(None);
                }
            }
            let raw = match self.compose_and_read(gpu, &scene, chunk, &mut totals) {
                Ok(raw) => raw,
                Err(_) => return Ok(None),
            };
            let (presented, presented_linear) = present_bytes(
                raw,
                scene.float_compositing,
                scene.color_management,
                scene.software_raster,
                false,
            )?;
            if !copy_rgba_rect(&mut rgba, options.width, chunk, &presented) {
                return Ok(None);
            }
            match (linear.as_mut(), presented_linear) {
                (None, None) => {}
                (Some(dst), Some(src)) => {
                    if !copy_linear_rect(dst, options.width, chunk, &src) {
                        return Ok(None);
                    }
                }
                _ => return Ok(None),
            }
        }
        let tiles = tiles_for(options.width, options.height);
        let dirty = tiles
            .iter()
            .filter(|tile| {
                rects.iter().any(|(x, y, w, h)| {
                    let rect = Rect::new(*x as i32, *y as i32, *w, *h);
                    tile.rect
                        .checked_intersect(rect)
                        .is_some_and(|hit| !hit.empty())
                })
            })
            .count();
        self.stats.tiles_total = tiles.len();
        self.stats.tiles_rendered = dirty;
        self.stats.tiles_cached = tiles.len().saturating_sub(dirty);
        self.stats.render_ms = started.elapsed().as_secs_f64() * 1000.;
        self.stats.compile_ms = 0.;
        let frame = RenderedFrame {
            width: options.width,
            height: options.height,
            rgba,
            linear,
            draw_calls: totals.draw_calls,
            submissions: totals.submissions,
            peak_texture_bytes: totals.peak_bytes,
            render_ms: self.stats.render_ms,
            encode_ms: totals.encode_ms,
            readback_ms: totals.readback_ms,
        };
        // A shifted frame is still a complete direct viewport; carry the
        // proven admission bound forward so the next pan step can reuse it.
        let carried = budget.map(|(curves, nodes)| {
            (
                curves.saturating_add(band_curves),
                nodes.saturating_add(band_nodes),
            )
        });
        self.remember_pan_frame(engine, options, &frame, carried);
        self.stats.cache_bytes =
            frame.rgba.len() + frame.linear.as_ref().map_or(0, |v| v.len() * 4);
        Ok(Some(frame))
    }

    fn render_with_scene(
        &mut self,
        gpu: &mut NativeGpu,
        engine: &mut Engine,
        options: &RenderOptions,
        prepared: Option<&GpuScene>,
    ) -> Result<RenderedFrame, String> {
        let started = Instant::now();
        self.stats = TileCacheStats::default();
        if options.pixel_preview.is_some() {
            return Err("Pixel preview resamples a presentation frame".into());
        }
        let tiles = tiles_for(options.width, options.height);
        if tiles.is_empty() || tiles.len() > max_cache_tiles() {
            return Err("Viewport tile count outside cache budget".into());
        }
        self.stats.tiles_total = tiles.len();

        let compile_started = Instant::now();
        let compiled;
        let scene = if let Some(scene) = prepared {
            scene
        } else {
            compiled = engine.compile_gpu(options)?;
            &compiled
        };
        if scene.presentation.is_some() || scene.resolve.is_some() {
            return Err(
                "Scene presents a resampled crop; tile cache needs a direct viewport".into(),
            );
        }
        let partitioned = needs_partitioned_crops(scene, options.raster_profile);
        self.stats.compile_ms += compile_started.elapsed().as_secs_f64() * 1000.;

        let key_started = Instant::now();
        let mut global = global_key(scene)?;
        let node_keys = self.node_keys_dense(scene)?;
        if partitioned {
            // Compound backdrop dependencies can extend beyond the usual
            // one-hop influence keys. A content change invalidates every
            // partitioned tile; an unchanged frame can replay them all.
            let mut whole = Sha256::new();
            whole.update(global);
            for key in &node_keys {
                whole.update(key);
            }
            global = whole.finalize().into();
        }
        if self.global_key != Some((global, partitioned)) {
            // Viewport, raster settings or the crop policy changed. No tile
            // retains a key across that change.
            self.entries.clear();
            self.global_key = Some((global, partitioned));
        }
        let influence = influence_rects(scene);
        let influence_index = InfluenceIndex::new(&influence, &tiles);
        let keyed: Vec<(Tile, Key)> = tiles
            .iter()
            .map(|tile| {
                (
                    *tile,
                    tile_key(&global, &influence_index, &node_keys, *tile),
                )
            })
            .collect();
        self.stats.key_ms = key_started.elapsed().as_secs_f64() * 1000.;

        let dirty: Vec<(Tile, Key)> = keyed
            .into_iter()
            .filter(|(tile, key)| {
                self.entries
                    .get(&(tile.col, tile.row))
                    .is_none_or(|entry| entry.key != *key)
            })
            .collect();
        self.stats.tiles_cached = tiles.len() - dirty.len();

        let full_frame = dirty.len() == tiles.len() && !partitioned;
        let mut totals = FrameTotals {
            // Each crop keeps ordinary native scene admission. The cold
            // partition shares the old full-frame command budget with its
            // subsequent edits.
            remaining_commands: partitioned
                .then_some(futureox_design_kernel::capacity::gpu_commands_limit()),
            ..Default::default()
        };
        let frame_rect = Rect::new(0, 0, options.width, options.height);
        let mut fresh: TileFrames = HashMap::new();

        let (rgba, linear) = if full_frame {
            // Cold or globally invalidated frame: one full composition also
            // seeds every cache slot; bytes equal the ordinary path because
            // they ARE the ordinary path.
            self.stats.full_frames += 1;
            self.stats.tiles_rendered = tiles.len();
            let raw = self.compose_and_read(gpu, scene, frame_rect, &mut totals)?;
            present_bytes(
                raw,
                scene.float_compositing,
                scene.color_management,
                scene.software_raster,
                false,
            )?
        } else {
            // Compose stale tiles through cropped command scenes, then
            // stitch them with the cached presented bytes. All copies of one
            // staging group land in a single buffer and are mapped once, so a
            // partial edit pays one completion wait for the whole group
            // instead of one per dirty tile. Bytes are unchanged: every copy
            // reads the same texture rectangle with the same padded stride.
            self.stats.tiles_rendered = dirty.len();
            let reads = if partitioned && !dirty.is_empty() {
                partition_backdrop_reads(scene)?
            } else {
                Vec::new()
            };
            let compile_region = |rect: Rect| {
                if partitioned {
                    required_partition_crop(rect, frame_rect, &reads)
                } else {
                    rect
                }
            };
            // One prepare guard shared by every dirty tile: the engine caches
            // the flattened-geometry phase per camera for this union.
            let prepare = (!dirty.is_empty()).then(|| {
                compile_region(
                    dirty
                        .iter()
                        .fold(dirty[0].0.rect, |acc, (tile, _)| acc.union(tile.rect)),
                )
            });
            let bytes_per_pixel = if scene.float_compositing { 16 } else { 4 };
            for group in readback_groups(&dirty, bytes_per_pixel)? {
                let group = &dirty[group];
                let rects: Vec<Rect> = group.iter().map(|(tile, _)| tile.rect).collect();
                let batch = gpu.begin_readback(&rects, bytes_per_pixel)?;
                let mut presentation = Vec::with_capacity(rects.len());
                for (slot, (tile, _)) in group.iter().enumerate() {
                    let compile_started = Instant::now();
                    let tile_scene = if partitioned {
                        compile_partition_crop(engine, options, compile_region(tile.rect), prepare)?
                    } else {
                        engine.compile_gpu_region(options, tile.rect, prepare)?
                    };
                    self.stats.compile_ms += compile_started.elapsed().as_secs_f64() * 1000.;
                    self.compose_and_copy(gpu, &tile_scene, tile.rect, &batch, slot, &mut totals)?;
                    presentation.push((
                        tile_scene.float_compositing,
                        tile_scene.color_management,
                        tile_scene.software_raster,
                    ));
                }
                let read_started = Instant::now();
                let read = gpu.map_readback(&batch);
                totals.readback_ms += read_started.elapsed().as_secs_f64() * 1000.;
                let mapping = read?;
                if mapping.len() != presentation.len() {
                    return Err("GPU readback batch returned a different tile count".into());
                }
                // Present one tile at a time: the staging range stays mapped,
                // but only one tile of readback bytes is alive besides it.
                for (index, ((tile, _), (floating, color, software_raster))) in
                    group.iter().zip(presentation).enumerate()
                {
                    let raw = mapping.slot(index)?;
                    let presented = present_bytes(raw, floating, color, software_raster, false)?;
                    fresh.insert((tile.col, tile.row), presented);
                }
            }
            let assembled = self.assemble(
                &tiles,
                options.width,
                options.height,
                &fresh,
                scene.color_management.is_some(),
            );
            // Persist the freshly presented bytes under their new keys so the
            // next frame can replay them.
            for (tile, key) in &dirty {
                if let Some((rgba, linear)) = fresh.remove(&(tile.col, tile.row)) {
                    self.entries.insert(
                        (tile.col, tile.row),
                        CachedTile {
                            key: *key,
                            rgba,
                            linear,
                        },
                    );
                }
            }
            assembled
        };

        if full_frame {
            self.entries = split_frame(
                &tiles,
                |index, tile| {
                    let (key_tile, key) = &dirty[index];
                    debug_assert_eq!((key_tile.col, key_tile.row), (tile.col, tile.row));
                    *key
                },
                options.width,
                &rgba,
                linear.as_deref(),
            );
        }
        self.stats.cache_bytes = self
            .entries
            .values()
            .map(|e| e.rgba.len() + e.linear.as_ref().map_or(0, |v| v.len() * 4))
            .sum();
        self.stats.render_ms = started.elapsed().as_secs_f64() * 1000.;
        Ok(RenderedFrame {
            width: options.width,
            height: options.height,
            rgba,
            linear,
            draw_calls: totals.draw_calls,
            submissions: totals.submissions,
            peak_texture_bytes: totals.peak_bytes,
            render_ms: started.elapsed().as_secs_f64() * 1000.,
            encode_ms: totals.encode_ms,
            readback_ms: totals.readback_ms,
        })
    }

    /// Compose a scene and read one absolute device rectangle out of it.
    fn compose_and_read(
        &mut self,
        gpu: &mut NativeGpu,
        scene: &GpuScene,
        region: Rect,
        totals: &mut FrameTotals,
    ) -> Result<Vec<u8>, String> {
        let render_started = Instant::now();
        let (mut frame, output, _, _) = match totals.remaining_commands {
            Some(remaining) => gpu.compose_with_command_limit(scene, remaining, 0)?,
            None => gpu.compose(scene)?,
        };
        let encode_ms = render_started.elapsed().as_secs_f64() * 1000.;
        let wait_started = Instant::now();
        let raw = frame.read_surface_rect(output, region);
        let stats = frame.stats();
        drop(frame);
        let raw = raw?;
        gpu.check_public_errors()?;
        if let Some(remaining) = &mut totals.remaining_commands {
            *remaining -= stats.commands;
        }
        totals.draw_calls += stats.draw_calls;
        totals.submissions += stats.submissions;
        totals.peak_bytes = totals.peak_bytes.max(stats.peak_texture_bytes);
        totals.encode_ms += encode_ms;
        totals.readback_ms += wait_started.elapsed().as_secs_f64() * 1000.;
        Ok(raw)
    }

    /// Compose one cropped command scene and record its readback into a shared
    /// batch slot instead of waiting for it immediately. The caller polls once
    /// for the whole group, so composition of later tiles overlaps the copies
    /// already queued for earlier ones.
    fn compose_and_copy(
        &mut self,
        gpu: &mut NativeGpu,
        scene: &GpuScene,
        region: Rect,
        batch: &ReadbackBatch,
        slot: usize,
        totals: &mut FrameTotals,
    ) -> Result<(), String> {
        let render_started = Instant::now();
        let (mut frame, output, _, _) = match totals.remaining_commands {
            Some(remaining) => gpu.compose_with_command_limit(scene, remaining, 0)?,
            None => gpu.compose(scene)?,
        };
        let copy = frame.copy_rect_to(output, region, batch, slot);
        let encode_ms = render_started.elapsed().as_secs_f64() * 1000.;
        let stats = frame.stats();
        drop(frame);
        copy?;
        gpu.check_public_errors()?;
        if let Some(remaining) = &mut totals.remaining_commands {
            *remaining -= stats.commands;
        }
        totals.draw_calls += stats.draw_calls;
        totals.submissions += stats.submissions;
        totals.peak_bytes = totals.peak_bytes.max(stats.peak_texture_bytes);
        totals.encode_ms += encode_ms;
        Ok(())
    }

    /// Stitch cached and freshly presented tiles into frame buffers.
    /// `tiles` always comes from `tiles_for`, whose row-major complete
    /// partition lets row slices append directly without zero-filling the
    /// whole frame first.
    fn assemble(
        &self,
        tiles: &[Tile],
        width: u32,
        height: u32,
        fresh: &TileFrames,
        managed: bool,
    ) -> (Vec<u8>, Option<Vec<f32>>) {
        let sources: Vec<_> = tiles
            .iter()
            .map(|tile| {
                let address = (tile.col, tile.row);
                let (bytes, values) = match fresh.get(&address) {
                    Some(presented) => (presented.0.as_slice(), presented.1.as_deref()),
                    None => {
                        let entry = self
                            .entries
                            .get(&address)
                            .expect("tile either fresh or cached");
                        (entry.rgba.as_slice(), entry.linear.as_deref())
                    }
                };
                (tile, bytes, values)
            })
            .collect();
        let bytes_len = width as usize * height as usize * 4;
        let mut rgba = Vec::with_capacity(bytes_len);
        let mut linear = managed.then(|| Vec::with_capacity(bytes_len));
        let mut next = 0;
        while next < sources.len() {
            let row = sources[next].0.row;
            let start = next;
            while next < sources.len() && sources[next].0.row == row {
                next += 1;
            }
            let group = &sources[start..next];
            for row_in_tile in 0..group[0].0.rect.h as usize {
                for &(tile, bytes, values) in group {
                    let row_bytes = tile.rect.w as usize * 4;
                    let src = row_in_tile * row_bytes;
                    rgba.extend_from_slice(&bytes[src..src + row_bytes]);
                    if let Some(out) = linear.as_mut() {
                        let values = values.expect("managed frames keep linear bytes per tile");
                        out.extend_from_slice(&values[src..src + row_bytes]);
                    }
                }
            }
        }
        debug_assert_eq!(rgba.len(), bytes_len);
        debug_assert_eq!(linear.as_ref().map(Vec::len), managed.then_some(bytes_len));
        (rgba, linear)
    }
}

impl Default for TileCache {
    fn default() -> Self {
        Self::new()
    }
}

/// Influence computation exposed for tests and diagnostics.
pub fn tile_influence(scene: &GpuScene, tile: Rect) -> Vec<String> {
    let influence = influence_rects(scene);
    influencers(&influence, tile)
        .into_iter()
        .map(str::to_owned)
        .collect()
}

#[cfg(test)]
mod tests;
