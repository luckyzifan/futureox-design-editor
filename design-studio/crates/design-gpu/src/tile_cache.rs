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
    MAX_COMMANDS, MAX_READBACK_BATCH_BYTES, MAX_SCENE_CURVE_WORDS, MAX_SCENE_NODES, NativeGpu,
    ReadbackBatch, RenderedFrame, SCENE_WORK_BUDGET_ERROR, present_bytes, readback_stride,
};
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::gpu::{GpuNode, GpuScene};
use futureox_design_kernel::math::{Point, Rect};
use futureox_design_kernel::scene::selected_backdrop;
use futureox_design_kernel::tile_stack::TILE_SIZE;
use futureox_design_kernel::{
    Engine, RenderOptions,
    renderer::{pan_repaint_rects, shift_viewport_bytes_in_place},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::time::Instant;

/// Cache upper bound: a viewport larger than this many tiles falls back to
/// the full-frame path instead of growing host memory without limit.
const MAX_CACHE_TILES: usize = 512;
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
    entries: HashMap<(i32, i32), CachedTile>,
    global_key: Option<(Key, bool)>,
    retained: Option<RetainedDesktop>,
    pan_frame: Option<PanFrame>,
    fingerprints: HashMap<String, NodeFingerprint>,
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
    let side = TILE_SIZE as u32;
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

fn copy_packed<T: Copy>(frame: &mut [T], frame_w: u32, rect: Rect, packed: &[T], _unit: u8) -> bool {
    let w = rect.w as usize;
    let h = rect.h as usize;
    if w == 0 || h == 0 || packed.len() != w * h * 4 {
        return false;
    }
    let stride = frame_w as usize * 4;
    let x = rect.x as usize;
    let y = rect.y as usize;
    if x.saturating_mul(4).saturating_add(w * 4) > stride || y.saturating_add(h) > frame.len() / stride {
        return false;
    }
    for row in 0..h {
        let dst = (y + row) * stride + x * 4;
        let src = row * w * 4;
        frame[dst..dst + w * 4].copy_from_slice(&packed[src..src + w * 4]);
    }
    true
}

fn digest(parts: &[&[u8]]) -> Key {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    hasher.finalize().into()
}

fn f64_key(v: f64) -> [u8; 8] {
    v.to_bits().to_le_bytes()
}

/// Everything that can change every pixel at once. The viewport transform is
/// compared bit-exactly so a camera nudge never borrows stale tiles.
fn global_key(scene: &GpuScene) -> Result<Key, String> {
    // Top-level painter order is not contained in any node's own command.
    let roots = serde_json::to_vec(&scene.roots).map_err(|e| e.to_string())?;
    let managed = scene
        .color_management
        .as_ref()
        .map(|settings| serde_json::to_string(settings).map_err(|e| e.to_string()))
        .transpose()?;
    let color: &[u8] = managed.as_deref().map_or(b"none", |s| s.as_bytes());
    Ok(digest(&[
        b"global-v2",
        &scene.width.to_le_bytes(),
        &scene.height.to_le_bytes(),
        &scene.extent.x.to_le_bytes(),
        &scene.extent.y.to_le_bytes(),
        &scene.extent.w.to_le_bytes(),
        &scene.extent.h.to_le_bytes(),
        &f64_key(scene.view.x),
        &f64_key(scene.view.y),
        &f64_key(scene.view.zoom),
        scene.background.as_bytes(),
        &[u8::from(scene.transparent), u8::from(scene.grid)],
        &[u8::from(scene.checkerboard)],
        &scene.checkerboard_size.to_le_bytes(),
        &roots,
        &[
            u8::from(scene.float_compositing),
            u8::from(scene.coherent_samples),
            u8::from(scene.backdrop_samples),
            u8::from(scene.integrated_blur),
            u8::from(scene.software_raster),
        ],
        color,
    ]))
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
        for value in curve_slice(scene, first, count) {
            emit(&value.to_bits().to_le_bytes());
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
    for fx in &node.effects {
        if fx.visible {
            let key = futureox_design_kernel::sketch_shadow_optics::spread_path_key(&node.id, fx);
            if let Some(path) = scene.shadow_spread_paths.get(&key) {
                if let Some(area) = &path.area {
                    push(area.first, area.count);
                }
                spread_rects.push([path.rect.x, path.rect.y, path.rect.w as i32, path.rect.h as i32]);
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

struct Sha256Writer<'a>(&'a mut Sha256);

impl std::io::Write for Sha256Writer<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.update(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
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
fn write_exact_witness(out: &mut Vec<u8>, scene: &GpuScene, node: &GpuNode) -> Result<usize, String> {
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
    serde_json::to_writer(Sha256Writer(&mut hasher), n).map_err(|e| e.to_string())?;
    hasher.update(curves);
    Ok(hasher.finalize().into())
}

/// Per-node content fingerprint: the serialized GPU command node plus the
/// exact analytic curve segments it references, streamed directly into SHA-256
/// without allocating intermediate JSON strings or curve byte buffers.
fn node_key(scene: &GpuScene, n: &GpuNode) -> Result<Key, String> {
    let mut hasher = Sha256::new();
    serde_json::to_writer(Sha256Writer(&mut hasher), n).map_err(|e| e.to_string())?;
    hash_curve_bits(&mut hasher, scene, n);
    Ok(hasher.finalize().into())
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
            || cell_count > MAX_CACHE_TILES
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

fn tile_key(
    global: &Key,
    influence: &InfluenceIndex<'_>,
    node_keys: &[Key],
    tile: Tile,
) -> Key {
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
    keys: &HashMap<(i32, i32), Key>,
    width: u32,
    rgba: &[u8],
    linear: Option<&[f32]>,
) -> HashMap<(i32, i32), CachedTile> {
    let mut entries = HashMap::with_capacity(tiles.len());
    for tile in tiles {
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
                key: *keys
                    .get(&(tile.col, tile.row))
                    .expect("key computed for every tile"),
                rgba: tile_rgba,
                linear: tile_linear,
            },
        );
    }
    entries
}

fn needs_partitioned_crops(scene: &GpuScene, profile: RasterProfile) -> bool {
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
        && scene.nodes.len() <= MAX_SCENE_NODES
        && scene.curves.len() > MAX_SCENE_CURVE_WORDS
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

fn compile_partition_crop(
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
            entries: HashMap::new(),
            global_key: None,
            retained: None,
            pan_frame: None,
            fingerprints: HashMap::new(),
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
        self.witness_scratch = scratch;
        self.remember(id, key);
        Ok(key)
    }

    fn remember(&mut self, id: &str, key: Key) {
        let Some(charge) = fingerprint_charge(id.len(), self.witness_scratch.len()) else {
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
            // Reuse existing String key & witness Vec allocation in place.
            entry.witness.clear();
            entry.witness.extend_from_slice(&self.witness_scratch);
            entry.key = key;
            entry.epoch = self.fingerprint_epoch;
            entry.charge = charge;
        } else {
            self.fingerprints.insert(
                id.to_owned(),
                NodeFingerprint {
                    witness: self.witness_scratch.clone(),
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
            DesktopPrepare::Miss { scene, admission } => {
                Ok(DesktopDraw::Miss { scene, admission })
            }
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
        if tiles.is_empty() || tiles.len() > MAX_CACHE_TILES {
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
        if tiles.is_empty() || tiles.len() > MAX_CACHE_TILES {
            return;
        }
        let Ok(options_key) = serde_json::to_string(options) else {
            return;
        };
        let keys = tiles
            .iter()
            .map(|tile| ((tile.col, tile.row), [0u8; 32]))
            .collect();
        self.entries = split_frame(
            &tiles,
            &keys,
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
        if frame.width != options.width || frame.height != options.height || frame.rgba.len() != expected {
            self.pan_frame = None;
            return;
        }
        if frame.linear.as_ref().is_some_and(|values| values.len() != expected) {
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

    fn replay_pan_frame(&mut self, options: &RenderOptions, engine: &Engine) -> Option<RenderedFrame> {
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
        self.stats.cache_bytes = saved.rgba.len() + saved.linear.as_ref().map_or(0, |v| v.len() * 4);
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
        let mut rgba = saved.rgba.clone();
        if !shift_viewport_bytes_in_place(&mut rgba, options.width, options.height, dx_i, dy_i) {
            return Ok(None);
        }
        let mut linear = saved
            .linear
            .as_deref()
            .map(|values| shift_linear_frame(values, options.width, options.height, dx_i, dy_i));
        let chunks = chunk_pan_rects(&rects);
        if chunks.is_empty() {
            return Ok(None);
        }
        let prepare = chunks.iter().skip(1).fold(chunks[0], |acc, rect| acc.union(*rect));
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
                    || node_bound.saturating_add(band_nodes) > MAX_SCENE_NODES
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
                    tile.rect.checked_intersect(rect).is_some_and(|hit| !hit.empty())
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
            (curves.saturating_add(band_curves), nodes.saturating_add(band_nodes))
        });
        self.remember_pan_frame(engine, options, &frame, carried);
        self.stats.cache_bytes = frame.rgba.len() + frame.linear.as_ref().map_or(0, |v| v.len() * 4);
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
        if tiles.is_empty() || tiles.len() > MAX_CACHE_TILES {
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
            .map(|tile| (*tile, tile_key(&global, &influence_index, &node_keys, *tile)))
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
            remaining_commands: partitioned.then_some(MAX_COMMANDS),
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
            let keys: HashMap<(i32, i32), Key> = dirty
                .iter()
                .map(|(tile, key)| ((tile.col, tile.row), *key))
                .collect();
            self.entries = split_frame(&tiles, &keys, options.width, &rgba, linear.as_deref());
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
            Some(remaining) => gpu.compose_with_command_limit(scene, remaining)?,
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
            Some(remaining) => gpu.compose_with_command_limit(scene, remaining)?,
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
    fn assemble(
        &self,
        tiles: &[Tile],
        width: u32,
        height: u32,
        fresh: &TileFrames,
        managed: bool,
    ) -> (Vec<u8>, Option<Vec<f32>>) {
        let mut rgba = vec![0u8; width as usize * height as usize * 4];
        let mut linear = managed.then(|| vec![0f32; width as usize * height as usize * 4]);
        for tile in tiles {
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
            for row in 0..tile.rect.h as usize {
                let src = row * tile.rect.w as usize * 4;
                let dst =
                    ((tile.rect.y as usize + row) * width as usize + tile.rect.x as usize) * 4;
                rgba[dst..dst + tile.rect.w as usize * 4]
                    .copy_from_slice(&bytes[src..src + tile.rect.w as usize * 4]);
                if let Some(out) = linear.as_mut() {
                    let values = values.expect("managed frames keep linear bytes per tile");
                    out[dst..dst + tile.rect.w as usize * 4]
                        .copy_from_slice(&values[src..src + tile.rect.w as usize * 4]);
                }
            }
        }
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
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::BTreeMap;

    #[test]
    fn influence_index_matches_the_full_scan_for_every_tile() {
        let more: Vec<_> = (0..96).map(|i| format!("local-{i}")).collect();
        let mut influence_map: BTreeMap<&str, Rect> = BTreeMap::new();
        for (id, rect) in [
            ("a", Rect::new(0, 0, 10, 10)),
            ("b", Rect::new(500, 0, 600, 40)),
            ("c", Rect::new(-300, -200, 900, 700)),
            ("d", Rect::new(1024, 1024, 1, 1)),
            ("e", Rect::new(0, 0, 0, 5)),
            ("f", Rect::new(2000, 0, 4, 4)),
            ("g", Rect::new(-5, 900, 3, 3)),
            ("huge-bg", Rect::new(-100, -100, 4096, 4096)),
        ] {
            influence_map.insert(id, rect);
        }
        for (i, id) in more.iter().enumerate() {
            influence_map.insert(id, Rect::new((i % 6 * 200) as i32, (i / 6 * 50) as i32, 25, 30));
        }
        let influence: Vec<(&str, Rect)> = influence_map.into_iter().collect();
        let (width, height) = (2560, 2560);
        let tiles = tiles_for(width, height);
        let index = InfluenceIndex::new(&influence, &tiles);
        assert!(!index.cells.is_empty());
        assert!(
            !index.large_nodes.is_empty(),
            "oversized canvas background should route to large_nodes instead of collapsing the 2D grid"
        );
        for tile in &tiles {
            assert_eq!(
                index.influencers(tile.rect),
                influencers(&influence, tile.rect),
                "tile ({}, {}) rect {:?}",
                tile.col,
                tile.row,
                tile.rect
            );
        }
        // A rect no bucket can hold still answers exactly like the full scan.
        let outside = Rect::new(5000, 0, 10, 10);
        assert_eq!(index.influencers(outside), influencers(&influence, outside));
        assert!(index.influencers(outside).is_empty());
        let across_columns = Rect::new(490, 0, 64, 200);
        assert_eq!(index.influencers(across_columns), influencers(&influence, across_columns));
        let across_rows = Rect::new(10, 500, 64, 64);
        assert_eq!(index.influencers(across_rows), influencers(&influence, across_rows));
    }

    #[test]
    fn tile_key_2d_index_matches_reference_full_scan_and_backdrop_union_cull() {
        let mut nodes = serde_json::Map::new();
        let mut children = Vec::new();
        // Oversized page background plus 160 distributed rectangles across 2D tile grid.
        nodes.insert(
            "000-bg".into(),
            json!({
                "id": "000-bg", "kind": "rectangle",
                "width": 2560, "height": 2048,
                "transform": [1, 0, 0, 1, 0.0, 0.0],
                "fills": [{"kind": "solid", "color": "#f8f9fa"}]
            }),
        );
        children.push("000-bg".to_string());
        for i in 0..160 {
            let id = format!("n-{i:03}");
            nodes.insert(
                id.clone(),
                json!({
                    "id": id, "kind": "rectangle",
                    "width": 48, "height": 36,
                    "transform": [1, 0, 0, 1, (i % 16) as f64 * 150.0, (i / 16) as f64 * 190.0],
                    "fills": [{"kind": "solid", "color": "#4477dd"}]
                }),
            );
            children.push(id);
        }
        // Two localized backdrop-blur overlays in distinct quadrants.
        for (id, x, y) in [("glass-tl", 40.0, 40.0), ("glass-br", 1600.0, 1400.0)] {
            nodes.insert(
                id.into(),
                json!({
                    "id": id, "kind": "rectangle",
                    "width": 220, "height": 180,
                    "transform": [1, 0, 0, 1, x, y],
                    "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.2}],
                    "effects": [{"kind": "background-blur", "radius": 12.0, "color": "#000000", "visible": true}]
                }),
            );
            children.push(id.to_string());
        }
        let mut engine = Engine::new();
        engine
            .load_document(
                &json!({
                    "schemaVersion": 2, "id": "spatial-2d", "name": "spatial-2d",
                    "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": children}],
                    "nodes": nodes
                })
                .to_string(),
            )
            .unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 2560, "height": 2048,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}, "rasterProfile": "figmaSubpixel"
        }))
        .unwrap();
        let compiled = engine.compile_gpu(&options).unwrap();
        let tiles = tiles_for(options.width, options.height);
        let global = global_key(&compiled).unwrap();
        let mut cache = TileCache::new();
        let dense_keys = cache.node_keys_dense(&compiled).unwrap();
        let dense_influence = influence_rects(&compiled);
        let index = InfluenceIndex::new(&dense_influence, &tiles);
        assert!(!index.cells.is_empty());
        assert!(!index.large_nodes.is_empty());

        // Reference BTreeMap calculation (exact pre-PR logic) for bit-exact parity check.
        let mut ref_rects: BTreeMap<&str, Rect> = compiled
            .nodes
            .iter()
            .map(|(id, node)| (id.as_str(), node.rect))
            .collect();
        for node in compiled.nodes.values() {
            if let Some(mask) = &node.mask_id
                && let Some(consumer) = ref_rects.get_mut(mask.as_str())
            {
                *consumer = consumer.union(node.rect);
            }
        }
        let ref_samplers: Vec<(&str, Rect)> = compiled
            .nodes
            .iter()
            .filter(|(_, n)| futureox_design_kernel::scene::selected_backdrop(&n.effects).is_some())
            .map(|(id, n)| (id.as_str(), capture_rect(n)))
            .collect();
        assert_eq!(ref_samplers.len(), 2, "expected both backdrop blur samplers");
        for (id, node) in &compiled.nodes {
            for (sampler_id, capture) in &ref_samplers {
                if *sampler_id != id.as_str()
                    && !node.rect.intersect(*capture).empty()
                    && let Some(rect) = ref_rects.get_mut(id.as_str())
                    && let Some(sampler) = compiled.nodes.get(*sampler_id)
                {
                    *rect = rect.union(sampler.rect);
                }
            }
        }
        assert_eq!(
            dense_influence,
            ref_rects.iter().map(|(&id, &r)| (id, r)).collect::<Vec<_>>()
        );
        let ref_keys: BTreeMap<&str, Key> = compiled
            .nodes
            .iter()
            .map(|(id, node)| (id.as_str(), node_key(&compiled, node).unwrap()))
            .collect();
        for tile in &tiles {
            let fast = tile_key(&global, &index, &dense_keys, *tile);
            let mut hasher = Sha256::new();
            hasher.update(b"tile-v1");
            hasher.update(global);
            hasher.update(tile.col.to_le_bytes());
            hasher.update(tile.row.to_le_bytes());
            hasher.update(tile.rect.w.to_le_bytes());
            hasher.update(tile.rect.h.to_le_bytes());
            for (id, rect) in &ref_rects {
                if !rect.intersect(tile.rect).empty() {
                    hasher.update(id.as_bytes());
                    hasher.update(ref_keys[id]);
                }
            }
            let expected: Key = hasher.finalize().into();
            assert_eq!(fast, expected, "tile ({}, {}) SHA-256 mismatch", tile.col, tile.row);
        }
    }

    fn scene() -> GpuScene {
        let mut engine = Engine::new();
        engine
            .load_document(&json!({
                "schemaVersion": 1, "id": "cache-test", "name": "cache-test",
                "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["a", "b"]}],
                "nodes": {
                    "a": {"id": "a", "kind": "rectangle", "width": 8, "height": 8,
                        "fills": [{"kind": "solid", "color": "#ff0000"}]},
                    "b": {"id": "b", "kind": "rectangle", "width": 8, "height": 8,
                        "fills": [{"kind": "solid", "color": "#0000ff"}]}
                }
            }).to_string())
            .unwrap();
        let options = serde_json::from_value(json!({
            "pageId": "p", "width": 16, "height": 16,
            "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": "figmaSubpixel"
        }))
        .unwrap();
        engine.compile_gpu(&options).unwrap()
    }

    #[test]
    fn readback_groups_bound_the_staging_buffer() {
        let side = TILE_SIZE as u32;
        let dirty: Vec<(Tile, Key)> = (0..40)
            .map(|index| {
                (
                    Tile {
                        col: index % 8,
                        row: index / 8,
                        rect: Rect::new(0, 0, side, side),
                    },
                    [0u8; 32],
                )
            })
            .collect();
        // One 512x512 RGBA tile is 1 MiB, so the 32 MiB batch holds 32 of them.
        let groups = readback_groups(&dirty, 4).unwrap();
        assert_eq!(groups, vec![0..32, 32..40]);
        assert_eq!(groups.iter().map(|g| g.len()).sum::<usize>(), dirty.len());
        // Every tile is served exactly once, in order: the group split never
        // reorders or drops a readback.
        assert_eq!(
            groups.iter().flat_map(|g| g.clone()).collect::<Vec<_>>(),
            (0..dirty.len()).collect::<Vec<_>>()
        );
        // Small edge tiles all fit one group, and an empty run needs none.
        let edges: Vec<(Tile, Key)> = vec![
            (
                Tile {
                    col: 0,
                    row: 0,
                    rect: Rect::new(0, 0, 3, 7),
                },
                [1u8; 32],
            ),
            (
                Tile {
                    col: 1,
                    row: 0,
                    rect: Rect::new(3, 0, 1, 1),
                },
                [2u8; 32],
            ),
        ];
        assert_eq!(readback_groups(&edges, 16).unwrap(), vec![0..2]);
        assert!(readback_groups(&[], 4).unwrap().is_empty());
    }

    #[test]
    fn cold_partition_requires_an_oversized_analytic_sdr_curve_buffer() {
        let mut scene = scene();
        scene.float_compositing = true;
        scene.integrated_blur = false;
        scene.coherent_samples = false;
        scene.backdrop_samples = false;
        scene.curves.resize(MAX_SCENE_CURVE_WORDS, 0.);
        assert!(!needs_partitioned_crops(&scene, RasterProfile::Analytic));
        scene.curves.extend([0.; 4]);
        assert!(needs_partitioned_crops(&scene, RasterProfile::Analytic));
        assert!(!needs_partitioned_crops(
            &scene,
            RasterProfile::FigmaSubpixel
        ));
        scene.float_compositing = false;
        assert!(!needs_partitioned_crops(&scene, RasterProfile::Analytic));
        scene.float_compositing = true;
        scene.color_management = Some(Default::default());
        assert!(!needs_partitioned_crops(&scene, RasterProfile::Analytic));
    }

    #[test]
    fn partition_crop_walks_touched_backdrops_back_to_front() {
        let frame = Rect::new(0, 0, 256, 64);
        let output = Rect::new(54, 10, 10, 10);
        let reads = [
            BackdropRead {
                capture: Rect::new(8, 6, 36, 28),
                reach: 20,
            },
            BackdropRead {
                capture: Rect::new(30, 6, 72, 28),
                reach: 16,
            },
            BackdropRead {
                capture: Rect::new(152, 0, 80, 64),
                reach: 30,
            },
        ];
        // The second backdrop reaches into the first. The unrelated third
        // capture leaves the crop unchanged.
        assert_eq!(
            required_partition_crop(output, frame, &reads),
            Rect::new(18, 6, 62, 28)
        );
    }

    #[test]
    fn partition_guard_allows_shadows_on_pointwise_children() {
        let mut scene = scene();
        scene.roots.retain(|id| id == "a");
        let parent = scene.nodes.get_mut("a").unwrap();
        parent.children.push("b".into());
        parent.effects.push(
            serde_json::from_value(json!({"kind": "shadow", "radius": 15, "color": "#000000"}))
                .unwrap(),
        );
        assert!(partition_backdrop_reads(&scene).is_ok());

        scene.nodes.get_mut("b").unwrap().effects.push(
            serde_json::from_value(
                json!({"kind": "gaussian-blur", "radius": 4, "color": "#000000"}),
            )
            .unwrap(),
        );
        assert_eq!(
            partition_backdrop_reads(&scene).err().as_deref(),
            Some(SCENE_WORK_BUDGET_ERROR),
        );
    }

    #[test]
    fn global_key_tracks_root_painter_order() {
        let mut scene = scene();
        let before = global_key(&scene).unwrap();
        // Change only order: no incidental curve-buffer repacking can hide
        // an omitted painter-order dependency in this regression.
        scene.roots.swap(0, 1);
        assert_ne!(before, global_key(&scene).unwrap());
    }

    #[test]
    fn global_key_tracks_checkerboard_presence_and_size() {
        let mut scene = scene();
        scene.checkerboard = false;
        let plain = global_key(&scene).unwrap();
        scene.checkerboard = true;
        let checkerboard = global_key(&scene).unwrap();
        assert_ne!(plain, checkerboard);
        scene.checkerboard_size += 1;
        assert_ne!(checkerboard, global_key(&scene).unwrap());
    }

    #[test]
    fn curve_slice_uses_vec4_addresses_and_checks_bounds() {
        let mut scene = scene();
        scene.curves = (0..20).map(|i| i as f32).collect();
        assert_eq!(curve_slice(&scene, 1, 2), &scene.curves[4..12]);
        assert!(curve_slice(&scene, 4, 2).is_empty());
        assert!(curve_slice(&scene, u32::MAX, u32::MAX).is_empty());
    }

    #[test]
    fn legacy_analytic_hash_includes_all_four_vec4s_per_segment() {
        let mut scene = scene();
        scene.curves = (0..20).map(|i| i as f32).collect();
        let node = scene.nodes.get_mut("a").unwrap();
        node.fill.area = None;
        node.fill.analytic = Some(futureox_design_kernel::gpu::AnalyticPath {
            first: 1,
            count: 1,
            bands: None,
        });
        let expected: Vec<u8> = scene.curves[4..20]
            .iter()
            .flat_map(|value| value.to_bits().to_le_bytes())
            .collect();
        assert_eq!(curves_bits(&scene, &scene.nodes["a"]), expected);
    }

    #[test]
    fn managed_all_hit_frame_preserves_cached_linear_values() {
        let mut cache = TileCache::new();
        let values = vec![2., -0.25, 0.5, 1.];
        cache.entries.insert(
            (0, 0),
            CachedTile {
                key: [0; 32],
                rgba: vec![255, 0, 128, 255],
                linear: Some(values.clone()),
            },
        );
        let (rgba, linear) = cache.assemble(&tiles_for(1, 1), 1, 1, &HashMap::new(), true);
        assert_eq!(rgba, [255, 0, 128, 255]);
        assert_eq!(linear, Some(values));
    }

    #[test]
    fn unmanaged_all_hit_frame_does_not_invent_linear_output() {
        let mut cache = TileCache::new();
        cache.entries.insert(
            (0, 0),
            CachedTile {
                key: [0; 32],
                rgba: vec![1, 2, 3, 4],
                linear: None,
            },
        );
        let (rgba, linear) = cache.assemble(&tiles_for(1, 1), 1, 1, &HashMap::new(), false);
        assert_eq!(rgba, [1, 2, 3, 4]);
        assert!(linear.is_none());
    }

    fn desktop_document() -> String {
        json!({
            "schemaVersion": 1, "id": "desktop-serve", "name": "desktop-serve",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["a"]}],
            "nodes": {
                "a": {"id": "a", "kind": "rectangle", "width": 8, "height": 8,
                    "fills": [{"kind": "solid", "color": "#ff0000"}]}
            }
        })
        .to_string()
    }

    fn desktop_options(width: u32, height: u32) -> RenderOptions {
        serde_json::from_value(json!({
            "pageId": "p", "width": width, "height": height,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}, "rasterProfile": "analytic"
        }))
        .unwrap()
    }

    fn presented(width: u32, height: u32, seed: u8) -> RenderedFrame {
        let pixels = width as usize * height as usize;
        RenderedFrame {
            width,
            height,
            rgba: (0..pixels * 4)
                .map(|i| seed.wrapping_add((i % 251) as u8))
                .collect(),
            linear: None,
            draw_calls: 40,
            submissions: 4,
            peak_texture_bytes: 128,
            render_ms: 3.0,
            encode_ms: 2.0,
            readback_ms: 0.5,
        }
    }

    fn prepare_reuses(engine: &Engine) -> u64 {
        engine.gpu_compile_cache_stats()["prepareReuses"]
            .as_u64()
            .unwrap()
    }

    #[test]
    fn desktop_serve_replays_identical_prepared_frames_without_compiling() {
        let mut engine = Engine::new();
        engine.load_document(&desktop_document()).unwrap();
        let options = desktop_options(600, 600);
        let mut cache = TileCache::new();
        let pattern = presented(600, 600, 9);
        let mut misses = 0;
        let mut reuses_after_compile = None;
        for _ in 0..4 {
            match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
                DesktopPrepare::Replay(frame) => {
                    assert_eq!(frame.draw_calls, 0);
                    assert_eq!(frame.submissions, 0);
                    assert_eq!(frame.rgba, pattern.rgba);
                    assert!(frame.linear.is_none());
                    assert_eq!(cache.stats.scene_compiles, 0);
                    assert_eq!(cache.stats.scene_reuses, 1);
                    assert_eq!(cache.stats.tiles_rendered, 0);
                    assert!(cache.stats.tiles_cached > 1);
                    assert_eq!(prepare_reuses(&engine), reuses_after_compile.unwrap());
                }
                DesktopPrepare::Miss { scene, admission } => {
                    misses += 1;
                    assert_eq!(admission, DesktopAdmission::Present);
                    assert!(scene.presentation.is_none() && scene.resolve.is_none());
                    cache.finish_desktop_draw(&engine, &options, admission, &pattern);
                    assert_eq!(cache.stats.scene_compiles, 1);
                    assert_eq!(cache.stats.scene_reuses, 0);
                    reuses_after_compile = Some(prepare_reuses(&engine));
                }
            }
        }
        assert_eq!(misses, 1);
        let mut broken = presented(600, 600, 9);
        broken.rgba.pop();
        cache.finish_desktop_draw(&engine, &options, DesktopAdmission::Present, &broken);
        match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
            DesktopPrepare::Replay(frame) => assert_eq!(frame.rgba, pattern.rgba),
            DesktopPrepare::Miss { .. } => panic!("a short buffer replaced the retained frame"),
        }
    }

    #[test]
    fn desktop_serve_keeps_linear_bytes_on_replay() {
        let mut engine = Engine::new();
        engine.load_document(&desktop_document()).unwrap();
        let options = desktop_options(16, 16);
        let mut cache = TileCache::new();
        let mut pattern = presented(16, 16, 4);
        pattern.linear = Some((0..16 * 16 * 4).map(|i| i as f32 * 0.25).collect());
        match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
            DesktopPrepare::Miss { admission, .. } => {
                cache.finish_desktop_draw(&engine, &options, admission, &pattern);
            }
            DesktopPrepare::Replay(_) => panic!("cold frame"),
        }
        match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
            DesktopPrepare::Replay(frame) => {
                assert_eq!(frame.rgba, pattern.rgba);
                assert_eq!(frame.linear, pattern.linear);
                assert_eq!(frame.draw_calls, 0);
            }
            DesktopPrepare::Miss { .. } => panic!("linear frame was not retained"),
        }
    }

    #[test]
    fn desktop_serve_does_not_cache_a_resampled_crop() {
        let mut engine = Engine::new();
        engine.load_document(&desktop_document()).unwrap();
        let direct = desktop_options(64, 48);
        let mut cache = TileCache::new();
        let direct_pixels = presented(64, 48, 3);
        match cache.prepare_desktop_draw(&mut engine, &direct).unwrap() {
            DesktopPrepare::Miss { admission, .. } => {
                assert_eq!(admission, DesktopAdmission::Present);
                cache.finish_desktop_draw(&engine, &direct, admission, &direct_pixels);
            }
            DesktopPrepare::Replay(_) => panic!("cold frame"),
        }
        let mut preview = direct.clone();
        preview.pixel_preview = Some(2);
        match cache.prepare_desktop_draw(&mut engine, &preview).unwrap() {
            DesktopPrepare::Miss { scene, admission } => {
                assert!(scene.presentation.is_some());
                assert_eq!(admission, DesktopAdmission::Reject);
                cache.finish_desktop_draw(
                    &engine,
                    &preview,
                    admission,
                    &presented(preview.width, preview.height, 8),
                );
            }
            DesktopPrepare::Replay(_) => panic!("resampled crop entered the direct cache"),
        }
        let reuses = prepare_reuses(&engine);
        match cache.prepare_desktop_draw(&mut engine, &direct).unwrap() {
            DesktopPrepare::Replay(frame) => {
                assert_eq!(frame.rgba, direct_pixels.rgba);
                assert_eq!(frame.draw_calls, 0);
                assert_eq!(prepare_reuses(&engine), reuses);
            }
            DesktopPrepare::Miss { .. } => panic!("rejected preview dropped the direct frame"),
        }

        let mut export = desktop_options(32, 32);
        export.raster_profile = serde_json::from_value(json!("figma")).unwrap();
        match cache.prepare_desktop_draw(&mut engine, &export).unwrap() {
            DesktopPrepare::Miss { scene, admission } => {
                assert!(scene.resolve.is_some());
                assert_eq!(admission, DesktopAdmission::Reject);
            }
            DesktopPrepare::Replay(_) => panic!("export resolve entered the direct cache"),
        }
    }

    #[test]
    fn desktop_pan_source_requires_a_direct_admission_with_a_budget() {
        let mut engine = Engine::new();
        engine.load_document(&desktop_document()).unwrap();
        let options = desktop_options(64, 48);
        // Layout must be resolved before a scene lineage exists.
        engine.compile_gpu(&options).unwrap();
        let mut cache = TileCache::new();
        let frame = presented(64, 48, 7);
        cache.remember_desktop_pan(
            &engine,
            &options,
            DesktopAdmission::Present,
            &frame,
            Some((1200, 12)),
        );
        let saved = cache.pan_frame.as_ref().expect("present admitted a pan source");
        assert_eq!(saved.budget, Some((1200, 12)));
        assert_eq!(saved.rgba, frame.rgba);
        // A partitioned frame rebuilds tile bytes and must never seed the pan
        // lane, and a rejected crop is not a direct viewport either. A
        // colour-managed frame records no budget and is not a pan source.
        for (admission, budget) in [
            (DesktopAdmission::Partition, Some((3_000_000, 10))),
            (DesktopAdmission::Reject, Some((0, 0))),
            (DesktopAdmission::Present, None),
        ] {
            cache.remember_desktop_pan(&engine, &options, admission, &frame, budget);
            assert!(
                cache.pan_frame.is_none(),
                "{admission:?} {budget:?} became a pan source"
            );
            cache.remember_desktop_pan(
                &engine,
                &options,
                DesktopAdmission::Present,
                &frame,
                Some((0, 0)),
            );
            assert!(cache.pan_frame.is_some());
        }
    }

    #[test]
    fn desktop_serve_misses_when_the_camera_or_document_changes() {
        let mut engine = Engine::new();
        engine.load_document(&desktop_document()).unwrap();
        let options = desktop_options(32, 24);
        let mut cache = TileCache::new();
        let first = presented(32, 24, 5);
        match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
            DesktopPrepare::Miss { admission, .. } => {
                cache.finish_desktop_draw(&engine, &options, admission, &first);
            }
            DesktopPrepare::Replay(_) => panic!("cold frame"),
        }
        let mut shifted = options.clone();
        shifted.view.x = 12.5;
        let second = presented(32, 24, 6);
        match cache.prepare_desktop_draw(&mut engine, &shifted).unwrap() {
            DesktopPrepare::Miss { admission, .. } => {
                assert_eq!(admission, DesktopAdmission::Present);
                cache.finish_desktop_draw(&engine, &shifted, admission, &second);
            }
            DesktopPrepare::Replay(_) => panic!("camera change replayed the previous viewport"),
        }
        match cache.prepare_desktop_draw(&mut engine, &shifted).unwrap() {
            DesktopPrepare::Replay(frame) => assert_eq!(frame.rgba, second.rgba),
            DesktopPrepare::Miss { .. } => panic!("shifted frame was not retained"),
        }
        match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
            DesktopPrepare::Miss { .. } => {}
            DesktopPrepare::Replay(_) => panic!("one retained frame served a different camera"),
        }

        engine.load_document(&desktop_document()).unwrap();
        cache.clear();
        assert!(matches!(
            cache.prepare_desktop_draw(&mut engine, &options).unwrap(),
            DesktopPrepare::Miss { .. }
        ));
    }

    #[test]
    fn desktop_serve_does_not_retain_a_frame_without_lineage() {
        let mut engine = Engine::new();
        engine.load_document(&desktop_document()).unwrap();
        assert!(engine.gpu_scene_lineage().is_none());
        let options = desktop_options(16, 16);
        let mut cache = TileCache::new();
        cache.finish_desktop_draw(
            &engine,
            &options,
            DesktopAdmission::Present,
            &presented(16, 16, 1),
        );
        match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
            DesktopPrepare::Replay(_) => panic!("dirty layout was retained"),
            DesktopPrepare::Miss { admission, .. } => {
                assert_eq!(admission, DesktopAdmission::Present);
            }
        }

        let doc: serde_json::Value = serde_json::from_str(&desktop_document()).unwrap();
        let node: futureox_design_kernel::scene::Node =
            serde_json::from_value(doc["nodes"]["a"].clone()).unwrap();
        let pose = futureox_design_kernel::animation::Pose::from(&node);
        let mut animated = doc;
        animated["animations"] = json!([{
            "id": "clip", "name": "clip", "pageId": "p", "durationMs": 100,
            "tracks": [{"nodeId": "a", "keyframes": [{"timeMs": 0, "value": pose}]}]
        }]);
        engine.load_document(&animated.to_string()).unwrap();
        let mut animated_cache = TileCache::new();
        let frame = presented(16, 16, 2);
        match animated_cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
            DesktopPrepare::Miss { admission, .. } => {
                assert!(engine.gpu_scene_lineage().is_none());
                animated_cache.finish_desktop_draw(&engine, &options, admission, &frame);
            }
            DesktopPrepare::Replay(_) => panic!("animated cold frame"),
        }
        match animated_cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
            DesktopPrepare::Miss { .. } => {}
            DesktopPrepare::Replay(_) => panic!("animated frame was retained"),
        }
    }

    #[test]
    fn resampled_oversized_scene_is_rejected_before_partition() {
        let mut scene = scene();
        scene.float_compositing = true;
        scene.integrated_blur = false;
        scene.coherent_samples = false;
        scene.backdrop_samples = false;
        scene.curves.resize(MAX_SCENE_CURVE_WORDS + 4, 0.);
        let options = desktop_options(16, 16);
        let cache = TileCache::new();
        assert_eq!(
            cache.admit_desktop(&options, &scene),
            DesktopAdmission::Partition
        );
        scene.presentation = Some(futureox_design_kernel::preview::Presentation {
            width: 16,
            height: 16,
            offset_x: 0.,
            offset_y: 0.,
            scale: 0.5,
            software_color_coverage: false,
        });
        assert_eq!(
            cache.admit_desktop(&options, &scene),
            DesktopAdmission::Reject
        );
    }

    fn assert_cached_keys_match_node_key(cache: &mut TileCache, scene: &GpuScene) {
        let keys = cache.node_keys(scene).unwrap();
        for (id, node) in &scene.nodes {
            assert_eq!(keys[id.as_str()], node_key(scene, node).unwrap(), "{id}");
        }
    }

    fn witness_bytes(scene: &GpuScene, id: &str) -> Vec<u8> {
        let mut out = Vec::new();
        write_exact_witness(&mut out, scene, &scene.nodes[id]).unwrap();
        out
    }

    fn assert_json_change_moves_witness(change: fn(&mut GpuNode)) {
        let mut sample = scene();
        let before_json = serde_json::to_string(&sample.nodes["a"]).unwrap();
        let before = witness_bytes(&sample, "a");
        change(sample.nodes.get_mut("a").unwrap());
        assert_ne!(
            before_json,
            serde_json::to_string(&sample.nodes["a"]).unwrap()
        );
        assert_ne!(before, witness_bytes(&sample, "a"));
    }

    #[test]
    fn json_change_moves_the_exact_witness() {
        assert_json_change_moves_witness(|node| node.opacity = -0.0);
        assert_json_change_moves_witness(|node| {
            node.opacity = f64::from_bits(1.0_f64.to_bits() + 1);
        });
        assert_json_change_moves_witness(|node| node.rect = Rect::new(1, 2, 3, 4));
        assert_json_change_moves_witness(|node| node.matrix.0[4] = -0.0);
        assert_json_change_moves_witness(|node| node.opaque_coverage = !node.opaque_coverage);
        assert_json_change_moves_witness(|node| node.backdrop_box[2] += 1.0);
        assert_json_change_moves_witness(|node| node.mask = !node.mask);
        assert_json_change_moves_witness(|node| node.blend = "multiply".into());
        assert_json_change_moves_witness(|node| node.children.push("b".into()));
        assert_json_change_moves_witness(|node| node.fills.push(node.fills[0].clone()));
        assert_json_change_moves_witness(|node| {
            node.shadow_paint_alpha = Some(f32::from_bits(0.1_f32.to_bits() + 1));
        });
    }

    #[test]
    fn curve_word_change_moves_the_witness_when_json_does_not() {
        let mut scene = scene();
        scene.curves = (0..20).map(|index| index as f32).collect();
        scene.nodes.get_mut("a").unwrap().fill.area = Some(futureox_design_kernel::gpu::AreaPath {
            first: 0,
            count: 2,
            fingerprint: None,
        });
        let json = serde_json::to_string(&scene.nodes["a"]).unwrap();
        let before = witness_bytes(&scene, "a");
        scene.curves[1] = f32::from_bits(scene.curves[1].to_bits() ^ 1);
        assert_eq!(json, serde_json::to_string(&scene.nodes["a"]).unwrap());
        assert_ne!(before, witness_bytes(&scene, "a"));
    }

    #[test]
    fn reused_exact_key_requires_the_stored_witness_bytes() {
        let scene = scene();
        let mut cache = TileCache::new();
        assert_cached_keys_match_node_key(&mut cache, &scene);
        let stored = witness_bytes(&scene, "a");
        cache.fingerprints.get_mut("a").unwrap().key = [0xAB; 32];
        let reused = cache.node_keys(&scene).unwrap()["a"];
        assert_eq!(
            reused, [0xAB; 32],
            "equal witness bytes must reuse the stored key"
        );
        assert_eq!(cache.fingerprints["a"].witness, stored);

        cache.fingerprints.get_mut("a").unwrap().witness[10] ^= 0xFF;
        cache.fingerprints.get_mut("a").unwrap().key = [0xAB; 32];
        let recomputed = cache.node_keys(&scene).unwrap()["a"];
        assert_eq!(recomputed, node_key(&scene, &scene.nodes["a"]).unwrap());
        assert_ne!(recomputed, [0xAB; 32]);
        assert_eq!(cache.fingerprints["a"].witness, stored);
    }

    #[test]
    fn incremental_fingerprints_follow_edits_and_curve_words() {
        let original = scene();
        let mut cache = TileCache::new();
        let before = cache.node_keys(&original).unwrap()["a"];
        assert_eq!(before, node_key(&original, &original.nodes["a"]).unwrap());

        let mut edited = scene();
        edited.nodes.get_mut("a").unwrap().opacity = 0.5;
        edited.nodes.get_mut("b").unwrap().rect = Rect::new(1, 2, 3, 4);
        let after = cache.node_keys(&edited).unwrap();
        assert_eq!(after["a"], node_key(&edited, &edited.nodes["a"]).unwrap());
        assert_eq!(after["b"], node_key(&edited, &edited.nodes["b"]).unwrap());
        assert_ne!(after["a"], before);

        let restored = cache.node_keys(&original).unwrap();
        assert_eq!(restored["a"], before);
        assert_eq!(
            restored["b"],
            node_key(&original, &original.nodes["b"]).unwrap()
        );

        let mut curves = scene();
        curves.curves = (0..20).map(|index| index as f32).collect();
        curves.nodes.get_mut("a").unwrap().fill.area =
            Some(futureox_design_kernel::gpu::AreaPath {
                first: 0,
                count: 2,
                fingerprint: None,
            });
        let curve_before = cache.node_keys(&curves).unwrap()["a"];
        assert_eq!(curve_before, node_key(&curves, &curves.nodes["a"]).unwrap());
        cache.fingerprints.get_mut("a").unwrap().key = [0xCD; 32];
        curves.curves[1] = 99.0;
        let curve_after = cache.node_keys(&curves).unwrap()["a"];
        assert_eq!(curve_after, node_key(&curves, &curves.nodes["a"]).unwrap());
        assert_ne!(curve_after, [0xCD; 32]);
        assert_ne!(curve_before, curve_after);
    }

    #[test]
    fn signed_zero_does_not_reuse_the_positive_zero_key() {
        let mut scene = scene();
        scene.nodes.get_mut("a").unwrap().opacity = 0.0;
        let mut cache = TileCache::new();
        let positive = cache.node_keys(&scene).unwrap()["a"];
        assert_eq!(positive, node_key(&scene, &scene.nodes["a"]).unwrap());
        cache.fingerprints.get_mut("a").unwrap().key = [7; 32];
        scene.nodes.get_mut("a").unwrap().opacity = -0.0;
        let negative = cache.node_keys(&scene).unwrap()["a"];
        assert_eq!(negative, node_key(&scene, &scene.nodes["a"]).unwrap());
        assert_ne!(negative, positive);
        assert_ne!(negative, [7; 32]);
    }

    #[test]
    fn removed_nodes_and_over_budget_witnesses_drop_their_keys() {
        let mut sample = scene();
        let mut cache = TileCache::new();
        cache.node_keys(&sample).unwrap();
        assert!(cache.fingerprints.contains_key("b"));
        sample.nodes.remove("b");
        cache.node_keys(&sample).unwrap();
        assert!(!cache.fingerprints.contains_key("b"));

        let mut sample = scene();
        cache.node_keys(&sample).unwrap();
        cache.fingerprint_bytes = MAX_FINGERPRINT_BYTES;
        cache.fingerprints.get_mut("a").unwrap().charge = 0;
        cache.fingerprints.get_mut("a").unwrap().key = [9; 32];
        sample.nodes.get_mut("a").unwrap().opacity = 0.33;
        let key = cache.node_keys(&sample).unwrap()["a"];
        assert_eq!(key, node_key(&sample, &sample.nodes["a"]).unwrap());
        assert_ne!(key, [9; 32]);
        assert!(!cache.fingerprints.contains_key("a"));
    }

    #[test]
    fn many_nodes_reuse_unchanged_witnesses_and_recompute_the_edit() {
        let count = 64;
        let mut nodes = serde_json::Map::new();
        let mut children = Vec::new();
        for index in 0..count {
            let id = index.to_string();
            nodes.insert(
                id.clone(),
                json!({
                    "id": id, "kind": "rectangle",
                    "width": 12, "height": 10,
                    "transform": [1, 0, 0, 1, (index % 16) as f64 * 20.0, (index / 16) as f64 * 16.0],
                    "fills": [{"kind": "solid", "color": "#4477dd"}],
                }),
            );
            children.push(id);
        }
        let mut engine = Engine::new();
        engine
            .load_document(
                &json!({
                    "schemaVersion": 1, "id": "wide", "name": "wide",
                    "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": children}],
                    "nodes": nodes,
                })
                .to_string(),
            )
            .unwrap();
        let options = serde_json::from_value(json!({
            "pageId": "p", "width": 512, "height": 512,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}, "rasterProfile": "figmaSubpixel"
        }))
        .unwrap();
        let mut compiled = engine.compile_gpu(&options).unwrap();
        assert!(compiled.nodes.len() >= 2, "viewport dropped the grid");
        let mut cache = TileCache::new();
        assert_cached_keys_match_node_key(&mut cache, &compiled);
        let untouched = compiled.nodes.keys().next_back().unwrap().clone();
        let edited = compiled.nodes.keys().next().unwrap().clone();
        cache.fingerprints.get_mut(&untouched).unwrap().key = [0x11; 32];
        cache.fingerprints.get_mut(&edited).unwrap().key = [0x22; 32];
        compiled.nodes.get_mut(&edited).unwrap().opacity = 0.25;
        let keys = cache.node_keys(&compiled).unwrap();
        assert_eq!(keys[untouched.as_str()], [0x11; 32]);
        assert_eq!(
            keys[edited.as_str()],
            node_key(&compiled, &compiled.nodes[&edited]).unwrap()
        );
        assert_ne!(keys[edited.as_str()], [0x22; 32]);
    }

    #[test]
    #[ignore = "local release timing; not a correctness gate"]
    fn time_exact_witness_reuse_against_full_node_key() {
        let count = 500;
        let mut nodes = serde_json::Map::new();
        let mut children = Vec::new();
        for index in 0..count {
            let id = index.to_string();
            nodes.insert(
                id.clone(),
                json!({
                    "id": id, "kind": "rectangle",
                    "width": 18, "height": 14,
                    "transform": [1, 0, 0, 1, (index % 25) as f64 * 28.0 + 8.0, (index / 25) as f64 * 22.0 + 8.0],
                    "fills": [{"kind": "solid", "color": "#4477dd", "opacity": 1}],
                }),
            );
            children.push(id);
        }
        let mut engine = Engine::new();
        engine
            .load_document(
                &json!({
                    "schemaVersion": 1, "id": "time", "name": "time",
                    "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": children}],
                    "nodes": nodes,
                })
                .to_string(),
            )
            .unwrap();
        let options = serde_json::from_value(json!({
            "pageId": "p", "width": 960, "height": 540,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}, "rasterProfile": "figmaSubpixel"
        }))
        .unwrap();
        let scene = engine.compile_gpu(&options).unwrap();
        let mut cache = TileCache::new();
        let cold_started = std::time::Instant::now();
        let cold = cache.node_keys(&scene).unwrap();
        let cold_ms = cold_started.elapsed().as_secs_f64() * 1000.0;
        for (id, node) in &scene.nodes {
            assert_eq!(cold[id.as_str()], node_key(&scene, node).unwrap());
        }
        let warm_started = std::time::Instant::now();
        let passes = 5;
        for _ in 0..passes {
            let warm = cache.node_keys(&scene).unwrap();
            assert_eq!(warm["0"], cold["0"]);
        }
        let warm_ms = warm_started.elapsed().as_secs_f64() * 1000.0 / f64::from(passes);
        let full_started = std::time::Instant::now();
        for node in scene.nodes.values() {
            node_key(&scene, node).unwrap();
        }
        let full_ms = full_started.elapsed().as_secs_f64() * 1000.0;
        let witness = cache
            .fingerprints
            .values()
            .map(|entry| entry.witness.len())
            .sum::<usize>();
        eprintln!(
            "compiled={} cold_ms={cold_ms:.3} warm_ms={warm_ms:.3} full_node_key_ms={full_ms:.3} witness_bytes={witness} entries={}",
            scene.nodes.len(),
            cache.fingerprints.len()
        );
    }

    #[test]
    fn fingerprint_charge_rejects_a_witness_past_the_byte_budget() {
        assert!(charge_fits(0, 0, 32, 32));
        assert!(!charge_fits(0, 0, 33, 32));
        assert!(charge_fits(32, 8, 8, 32));
        assert!(!charge_fits(32, 0, 8, 32));
        assert!(fingerprint_charge(usize::MAX, 1).is_none());
    }

    #[test]
    #[ignore = "local timing comparison; not a correctness gate"]
    fn time_2d_spatial_influence_and_tile_key_vs_legacy() {
        let mut nodes = serde_json::Map::new();
        let mut children = Vec::new();
        nodes.insert(
            "0000-canvas-bg".into(),
            json!({
                "id": "0000-canvas-bg", "kind": "rectangle",
                "width": 2560, "height": 3072,
                "transform": [1, 0, 0, 1, 0.0, 0.0],
                "fills": [{"kind": "solid", "color": "#ffffff"}]
            }),
        );
        children.push("0000-canvas-bg".to_string());
        for i in 0..2000usize {
            let id = format!("node-{i:04}");
            nodes.insert(
                id.clone(),
                json!({
                    "id": id, "kind": "rectangle",
                    "width": 44, "height": 32,
                    "transform": [1, 0, 0, 1, (i % 40) as f64 * 62.0 + 8.0, (i / 40) as f64 * 58.0 + 8.0],
                    "fills": [{"kind": "solid", "color": "#3366cc"}]
                }),
            );
            children.push(id);
        }
        for s in 0..8usize {
            let id = format!("glass-{s}");
            nodes.insert(
                id.clone(),
                json!({
                    "id": id, "kind": "rectangle",
                    "width": 160, "height": 120,
                    "transform": [1, 0, 0, 1, (s % 4) as f64 * 620.0 + 40.0, (s / 4) as f64 * 1400.0 + 40.0],
                    "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.2}],
                    "effects": [{"kind": "background-blur", "radius": 12.0, "color": "#000000", "visible": true}]
                }),
            );
            children.push(id);
        }
        let mut engine = Engine::new();
        engine
            .load_document(
                &json!({
                    "schemaVersion": 2, "id": "spatial-bench", "name": "spatial-bench",
                    "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": children}],
                    "nodes": nodes
                })
                .to_string(),
            )
            .unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 2560, "height": 3072,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}, "rasterProfile": "figmaSubpixel"
        }))
        .unwrap();
        let compiled = engine.compile_gpu(&options).unwrap();
        let tiles = tiles_for(options.width, options.height);
        let global = global_key(&compiled).unwrap();
        let mut cache = TileCache::new();
        let dense_keys = cache.node_keys_dense(&compiled).unwrap();
        let legacy_keys: BTreeMap<&str, Key> = compiled
            .nodes
            .keys()
            .zip(dense_keys.iter().copied())
            .map(|(id, k)| (id.as_str(), k))
            .collect();

        // Exact pre-PR legacy 1D-column + BTreeMap path for A/B timing comparison.
        let run_legacy = || -> Vec<Key> {
            let mut rects: BTreeMap<&str, Rect> = compiled
                .nodes
                .iter()
                .map(|(id, node)| (id.as_str(), node.rect))
                .collect();
            for node in compiled.nodes.values() {
                if let Some(mask) = &node.mask_id
                    && let Some(consumer) = rects.get_mut(mask.as_str())
                {
                    *consumer = consumer.union(node.rect);
                }
            }
            let samplers: Vec<(&str, Rect)> = compiled
                .nodes
                .iter()
                .filter(|(_, n)| futureox_design_kernel::scene::selected_backdrop(&n.effects).is_some())
                .map(|(id, n)| (id.as_str(), capture_rect(n)))
                .collect();
            if !samplers.is_empty() {
                for (id, node) in &compiled.nodes {
                    for (sampler_id, capture) in &samplers {
                        if *sampler_id != id.as_str()
                            && !node.rect.intersect(*capture).empty()
                            && let Some(rect) = rects.get_mut(id.as_str())
                            && let Some(sampler) = compiled.nodes.get(*sampler_id)
                        {
                            *rect = rect.union(sampler.rect);
                        }
                    }
                }
            }
            let side = i64::from(TILE_SIZE as i32);
            let first_col = tiles.iter().map(|t| i64::from(t.col)).min().unwrap();
            let last_col = tiles.iter().map(|t| i64::from(t.col)).max().unwrap();
            let mut cols = vec![Vec::new(); (last_col - first_col + 1) as usize];
            for (&id, &rect) in &rects {
                if rect.empty() { continue; }
                let l = i64::from(rect.x).div_euclid(side).max(first_col);
                let r = (i64::from(rect.x) + i64::from(rect.w) - 1).div_euclid(side).min(last_col);
                for c in l..=r {
                    cols[(c - first_col) as usize].push((id, rect));
                }
            }
            tiles
                .iter()
                .map(|tile| {
                    let mut hasher = Sha256::new();
                    hasher.update(b"tile-v1");
                    hasher.update(global);
                    hasher.update(tile.col.to_le_bytes());
                    hasher.update(tile.row.to_le_bytes());
                    hasher.update(tile.rect.w.to_le_bytes());
                    hasher.update(tile.rect.h.to_le_bytes());
                    let bucket = &cols[(i64::from(tile.col) - first_col) as usize];
                    let ids: Vec<&str> = bucket
                        .iter()
                        .filter(|(_, r)| !r.intersect(tile.rect).empty())
                        .map(|(id, _)| *id)
                        .collect();
                    for id in ids {
                        hasher.update(id.as_bytes());
                        if let Some(key) = legacy_keys.get(id) {
                            hasher.update(key);
                        }
                    }
                    hasher.finalize().into()
                })
                .collect()
        };

        let run_fast = || -> Vec<Key> {
            let influence = influence_rects(&compiled);
            let index = InfluenceIndex::new(&influence, &tiles);
            tiles
                .iter()
                .map(|tile| tile_key(&global, &index, &dense_keys, *tile))
                .collect()
        };

        assert_eq!(run_legacy(), run_fast(), "bit-exact parity required");
        let (mut base_ms, mut cand_ms) = (Vec::new(), Vec::new());
        for round in 0..15 {
            if round % 2 == 0 {
                let t0 = Instant::now();
                std::hint::black_box(run_legacy());
                base_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
                let t1 = Instant::now();
                std::hint::black_box(run_fast());
                cand_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
            } else {
                let t1 = Instant::now();
                std::hint::black_box(run_fast());
                cand_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
                let t0 = Instant::now();
                std::hint::black_box(run_legacy());
                base_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
            }
        }
        base_ms.sort_by(f64::total_cmp);
        cand_ms.sort_by(f64::total_cmp);
        let bm = base_ms[7];
        let cm = cand_ms[7];
        eprintln!(
            "spatial_2d_2000nodes_30tiles_8backdrops: legacy_1d_btreemap={bm:.3}ms new_2d_dense={cm:.3}ms speedup={:.2}x",
            bm / cm
        );
    }
}
