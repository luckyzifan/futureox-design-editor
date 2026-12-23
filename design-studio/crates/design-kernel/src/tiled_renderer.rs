//! Tiled rendering: plan visible addresses, rasterize invalid tiles, then
//! compose completed levels. Surface pools, cache ownership and telemetry stay
//! with the renderer; host code supplies scheduling and frame deadlines.

use crate::raster_surface::RasterSurfacePool;
use crate::render_instruction::{RenderInstruction, WorldRect, render_trait};
use crate::render_telemetry::RenderingTelemetry;
use crate::renderer::{RenderOptions, View};
use crate::tile_level::{LEVEL_TILE_LIMIT, TileMipLevel};
use crate::tile_stack::TILE_SIZE;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
/// One finished tile. `clip` is the device rectangle inside the tile when
/// `bytes` replace only that rectangle of a resident surface.
struct RasterisedTile {
    address: [i32; 2],
    bytes: Vec<u8>,
    clip: Option<(u32, u32, u32, u32)>,
    /// `true` when `clip` is a viewport band rather than edit damage. A band
    /// paint leaves the rest of the tile unfinished; a damage clip replaces
    /// the tile's whole residency (the damage contract covers its changes).
    band: bool,
}
type RasterisedTiles = Vec<RasterisedTile>;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RenderFeatureFlags {
    /// `rasterizeConcurrently` — tile rasterisation may run on worker
    /// threads. Off on `TiledRenderer::default`, so wasm stays on the calling
    /// thread. Native `Engine` frame entry points turn it on when the flags
    /// are still that default. A running batch still stops when the caller's
    /// probe fires; tiles that already returned stay resident.
    pub rasterize_concurrently: bool,
    /// `singleThreadedContentRendering` — force the calling thread even when
    /// concurrent rasterisation is enabled (diagnostics, byte-for-byte
    /// comparison against the parallel path).
    pub single_threaded_content_rendering: bool,
    /// Upper bound on rasterisation workers. `None` picks a platform default
    /// (capped) so CPU-intensive work never spawns unbounded threads.
    pub worker_limit: Option<usize>,
}

#[cfg(not(target_arch = "wasm32"))]
fn default_worker_limit() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .min(8)
}

#[cfg(not(target_arch = "wasm32"))]
fn tile_serial_scanlines_for(
    explicit_serial: Option<&str>,
    explicit_parallel: Option<&str>,
) -> bool {
    explicit_serial == Some("1") || explicit_parallel != Some("1")
}

#[cfg(not(target_arch = "wasm32"))]
fn tile_serial_scanlines() -> bool {
    tile_serial_scanlines_for(
        std::env::var("CORE_TILE_SERIAL_SCANLINES").ok().as_deref(),
        std::env::var("CORE_TILE_PARALLEL_SCANLINES")
            .ok()
            .as_deref(),
    )
}

/// Worker cap for native frame batches. Windows desktops commonly have 16-24
/// logical cores, so keep two cores for the host/UI and follow the machine up
/// to the same 16-thread ceiling as the scanline pool. Other platforms keep
/// their measured four-thread cap.
#[cfg(not(target_arch = "wasm32"))]
fn native_frame_worker_limit() -> usize {
    #[cfg(windows)]
    {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
            .saturating_sub(2)
            .clamp(2, 16)
    }
    #[cfg(not(windows))]
    {
        default_worker_limit().min(4)
    }
}

/// Inline only the measured two-strip pan case. Two partly visible
/// edges keep the existing parallel policy.
fn small_pan_pair(requests: &[TileRequest]) -> bool {
    const HALF_TILE: u64 = TILE_SIZE as u64 * TILE_SIZE as u64 / 2;
    let [first, second] = requests else {
        return false;
    };
    let spans_tile = |request: &TileRequest| {
        request
            .clip
            .is_some_and(|(_, _, w, h)| w == TILE_SIZE as u32 || h == TILE_SIZE as u32)
    };
    first.band
        && second.band
        && first.pixel_count + second.pixel_count < HALF_TILE
        && (spans_tile(first) || spans_tile(second))
}

/// One tile the renderer wants rasterised: level index, world-anchored
/// address, the world rectangle it covers, and a ready-to-use per-tile
/// `RenderOptions` whose camera isolates the tile
/// (`device = world * zoom + view.xy`, tile origin pinned to device (0, 0)).
#[derive(Clone)]
pub struct TileRequest {
    pub level: usize,
    pub address: [i32; 2],
    pub world: [f64; 4],
    pub options: RenderOptions,
    pub pixel_count: u64,
    /// Device rectangle inside this tile. `None` is the whole tile.
    /// Set only when a resident surface already holds every pixel outside
    /// the rectangle.
    pub clip: Option<(u32, u32, u32, u32)>,
    /// `true` when `clip` is the part of the tile the settled camera consumes.
    /// Pixels outside it stay unfinished and the tile is not complete content
    /// until a later paint fills them.
    pub band: bool,
}

/// Device clip of `damage` inside one tile, or `None` when the tile should
/// be rasterised whole. The rectangle is expanded to every device pixel the
/// world damage can touch. A non-finite rect cannot be bounded and forces a
/// full tile.
fn damage_clip(world: [f64; 4], scale: f64, damage: &[WorldRect]) -> Option<(u32, u32, u32, u32)> {
    if !scale.is_finite() || scale <= 0. {
        return None;
    }
    let (origin_x, origin_y, side) = (world[0], world[1], world[2]);
    let limit = f64::from(TILE_SIZE);
    let mut x0 = TILE_SIZE;
    let mut y0 = TILE_SIZE;
    let mut x1 = 0i32;
    let mut y1 = 0i32;
    let mut hit = false;
    for rect in damage {
        if rect.iter().any(|value| !value.is_finite()) || rect[2] < 0. || rect[3] < 0. {
            return None;
        }
        let left = rect[0].max(origin_x);
        let top = rect[1].max(origin_y);
        let right = (rect[0] + rect[2]).min(origin_x + side);
        let bottom = (rect[1] + rect[3]).min(origin_y + side);
        if !(right > left && bottom > top) {
            continue;
        }
        let dx0 = ((left - origin_x) * scale).floor();
        let dy0 = ((top - origin_y) * scale).floor();
        let dx1 = ((right - origin_x) * scale).ceil();
        let dy1 = ((bottom - origin_y) * scale).ceil();
        if ![dx0, dy0, dx1, dy1].iter().all(|value| value.is_finite()) {
            return None;
        }
        hit = true;
        x0 = x0.min(dx0.clamp(0., limit) as i32);
        y0 = y0.min(dy0.clamp(0., limit) as i32);
        x1 = x1.max(dx1.clamp(0., limit) as i32);
        y1 = y1.max(dy1.clamp(0., limit) as i32);
    }
    if !hit || x1 <= x0 || y1 <= y0 {
        return None;
    }
    if x0 == 0 && y0 == 0 && x1 == TILE_SIZE && y1 == TILE_SIZE {
        return None;
    }
    Some((x0 as u32, y0 as u32, (x1 - x0) as u32, (y1 - y0) as u32))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateStatus {
    /// The rendered instruction already equals the request: no tile was
    /// queued or rasterised.
    NoChange,
    /// Every visible tile of the owning level holds content at (at least)
    /// the instruction's revision.
    Completed,
}

/// Effective device scale of a level: the bucket scale the instruction
/// carries. `backing_scale` stays informational in the instruction (the
/// caller folds Retina factors into `zoom` before bucketing, the same way
/// `RenderOptions` expresses width/height in device pixels).
fn effective_scale(instruction: &RenderInstruction) -> f64 {
    instruction.level_scale
}

fn ensure_source_revision(
    source: &dyn TileRasterSource,
    instruction: &RenderInstruction,
) -> Result<(), String> {
    if source.content_revision() != instruction.content_revision {
        return Err(format!(
            "Raster source revision {} does not match instruction revision {}",
            source.content_revision(),
            instruction.content_revision
        ));
    }
    Ok(())
}

/// What the compositor should draw after `wait_for_content_render_semaphore`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PresentDecision {
    /// Composite the freshly rendered tiles of the current level.
    PresentComposited,
    PresentPreviousLevel,
}

/// One tile the compositor should (re)upload. `byte_offset`/`byte_len` index
/// into [`TiledFrame::bytes`].
#[derive(Clone, Copy, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TiledTile {
    pub level: usize,
    pub address: [i32; 2],
    /// World rectangle the tile covers at `level_scale`.
    pub world: [f64; 4],
    pub content_revision: u64,
    pub byte_offset: usize,
    pub byte_len: usize,
}

/// A canvas frame from the tiled renderer: the upload set plus frame-level
/// identity and telemetry, ready for a textured-quad compositor.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TiledFrame {
    pub status: UpdateStatus,
    pub level: usize,
    pub previous_level: Option<usize>,
    pub level_scale: f64,
    pub zoom: f64,
    pub telemetry: crate::render_telemetry::TelemetryReport,
    pub tiles: Vec<TiledTile>,
    #[serde(skip_serializing)]
    pub bytes: Vec<u8>,
}

/// A composited device-pixel frame. Unlike [`TiledFrame`], it carries
/// finished viewport pixels without a tile payload.
pub struct AssembledFrame {
    pub status: UpdateStatus,
    pub level: usize,
    pub previous_level: Option<usize>,
    pub level_scale: f64,
    pub telemetry: crate::render_telemetry::TelemetryReport,
    /// Visible residency the composition read (cached + freshly rasterised).
    pub visible_tiles: usize,
    /// True when the pixels come from an exact viewport instead of world tiles.
    pub exact_viewport: bool,
    /// True only when an exact viewport was recalled directly from cached
    /// viewport bytes without rasterising pixels.
    pub exact_viewport_reused: bool,
    pub rgba: Vec<u8>,
}

/// Composite the frame's visible residency into the device viewport.
///
/// A bucket-snapped zoom (`zoom == level_scale`) takes the integer blit,
/// which is byte-identical to `Engine::render` at integer camera
/// translations — the frozen parity contract. An off-bucket zoom resamples
/// the bucket content bilinearly in premultiplied space: the `drawTiles`
/// fidelity tier Sketch presents while a zoom sits between bucket scales
/// (in-bucket zooms re-identify resident tiles, so nothing re-rasterises).
/// The two tiers never mix: byte-exactness stays a per-bucket claim.
pub fn assemble_rgba(frame: &TiledFrame, options: &RenderOptions) -> Vec<u8> {
    assemble_tiles(
        frame.tiles.iter().map(|tile| {
            (
                tile.world,
                &frame.bytes[tile.byte_offset..tile.byte_offset + tile.byte_len],
            )
        }),
        frame.level_scale,
        options,
    )
}

/// Composite `(world rect, RGBA8 bytes)` tiles into the device viewport —
/// The engine also reads residency here without concatenating a tile payload.
pub fn assemble_tiles<'a>(
    tiles: impl Iterator<Item = ([f64; 4], &'a [u8])>,
    level: f64,
    options: &RenderOptions,
) -> Vec<u8> {
    let width = options.width as i64;
    let height = options.height as i64;
    let zoom = options.view.zoom;
    let snapped = (zoom - level).abs() <= f64::EPSILON * 4. * zoom.max(1.);
    if snapped {
        // Integer cameras only blit: collect the destination span of every
        // tile once, then write the frame in a single left-to-right pass.
        let mut spans: Vec<SnappedSpan<'_>> = Vec::new();
        for (world, bytes) in tiles {
            // Engine camera contract: device = world * zoom + view.xy. The
            // tile's device span under the frame zoom (not the level scale)
            // decides which destination pixels it owns.
            let dx = (world[0] * zoom + options.view.x).round() as i64;
            let dy = (world[1] * zoom + options.view.y).round() as i64;
            let side64 = TILE_SIZE as i64;
            if dx >= width || dy >= height || dx + side64 <= 0 || dy + side64 <= 0 {
                continue;
            }
            let x0 = dx.max(0);
            let y0 = dy.max(0);
            let x1 = (dx + side64).min(width);
            let y1 = (dy + side64).min(height);
            if x0 >= x1 || y0 >= y1 {
                continue;
            }
            spans.push(SnappedSpan {
                dx,
                dy,
                x0,
                x1,
                y0,
                y1,
                bytes,
            });
        }
        if spans_overlap(&spans) {
            // An address rendered twice must keep the later paint on top, so
            // overlapping input falls back to the in-order blit.
            return blit_snapped(&spans, width, height);
        }
        return fill_snapped(&spans, width, height);
    }
    let mut output = vec![0u8; (width * height * 4) as usize];
    let side = TILE_SIZE as usize;
    for (world, bytes) in tiles {
        let dx0 = world[0] * zoom + options.view.x;
        let dy0 = world[1] * zoom + options.view.y;
        let dx1 = (world[0] + world[2]) * zoom + options.view.x;
        let dy1 = (world[1] + world[3]) * zoom + options.view.y;
        // Destination pixel p covers [p, p+1); it belongs to this tile
        // while its centre (p + 0.5) lies inside the tile's device span.
        // Shared world edges round to a shared destination edge, so
        // neighbouring tiles neither gap nor overlap.
        let x0 = ((dx0 - 0.5).ceil() as i64).max(0);
        let y0 = ((dy0 - 0.5).ceil() as i64).max(0);
        let x1 = ((dx1 - 0.5).ceil() as i64).min(width);
        let y1 = ((dy1 - 0.5).ceil() as i64).min(height);
        if x0 >= x1 || y0 >= y1 {
            continue;
        }
        let origin_x = world[0] * level;
        let origin_y = world[1] * level;
        let ratio = level / zoom;
        // Tap geometry is separable: resolve every column once per tile
        // instead of once per pixel, so the inner loop stays f32.
        let columns: Vec<(usize, usize, f32)> = (x0..x1)
            .map(|px| {
                let lx = (px as f64 + 0.5 - options.view.x) * ratio - origin_x;
                let cx = (lx - 0.5).clamp(0., side as f64 - 1.);
                (
                    cx as usize,
                    (cx as usize + 1).min(side - 1),
                    (cx - cx.floor()) as f32,
                )
            })
            .collect();
        for py in y0..y1 {
            let ly = (py as f64 + 0.5 - options.view.y) * ratio - origin_y;
            let cy = (ly - 0.5).clamp(0., side as f64 - 1.);
            let iy = cy as usize;
            let jy = (iy + 1).min(side - 1);
            let fy = (cy - cy.floor()) as f32;
            let row_y = iy * side;
            let row_j = jy * side;
            let dst_row = (py as usize * width as usize + x0 as usize) * 4;
            for (column, (ix, jx, fx)) in columns.iter().enumerate() {
                let dst = dst_row + column * 4;
                let rgba = bilinear_premul_at(bytes, *ix, *jx, row_y, row_j, *fx, fy);
                output[dst..dst + 4].copy_from_slice(&rgba);
            }
        }
    }
    output
}

/// One tile's destination rectangle at a snapped camera: the integer device
/// origin of the tile plus its viewport-clipped extent.
struct SnappedSpan<'a> {
    dx: i64,
    dy: i64,
    x0: i64,
    x1: i64,
    y0: i64,
    y1: i64,
    bytes: &'a [u8],
}

/// True when two spans paint the same destination pixel, which makes the
/// composite order visible.
fn spans_overlap(spans: &[SnappedSpan<'_>]) -> bool {
    for (index, a) in spans.iter().enumerate() {
        for b in &spans[index + 1..] {
            if a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1 {
                return true;
            }
        }
    }
    false
}

/// In-order blit into a zeroed frame: the composite for inputs whose spans
/// overlap, where a later tile must paint over an earlier one.
fn blit_snapped(spans: &[SnappedSpan<'_>], width: i64, height: i64) -> Vec<u8> {
    let side = TILE_SIZE as usize;
    let mut output = vec![0u8; (width * height * 4) as usize];
    for span in spans {
        for row in span.y0..span.y1 {
            // The tile is clipped at the viewport edge, so the first
            // blitted destination column maps to source column
            // `x0 - dx` — historically this offset was missing and every
            // mid-tile pan (view not a tile multiple) shifted content.
            let src = (((row - span.dy) as usize * side) + (span.x0 - span.dx) as usize) * 4;
            let dst = (row as usize * width as usize + span.x0 as usize) * 4;
            let len = (span.x1 - span.x0) as usize * 4;
            output[dst..dst + len].copy_from_slice(&span.bytes[src..src + len]);
        }
    }
    output
}

/// One left-to-right pass per row: each destination byte is written once, in
/// order, so no separate clear of the frame is needed. Disjoint spans make
/// the result identical to the in-order blit.
fn fill_snapped(spans: &[SnappedSpan<'_>], width: i64, height: i64) -> Vec<u8> {
    let row_bytes = (width * 4) as usize;
    let side = TILE_SIZE as usize;
    if spans.is_empty() {
        return vec![0u8; row_bytes * height as usize];
    }
    let mut output: Vec<u8> = Vec::with_capacity(row_bytes * height as usize);
    // Rows covered by the same set of spans share one ordered layout, so the
    // sort runs once per band instead of once per row.
    let mut cuts: Vec<i64> = Vec::with_capacity(spans.len() * 2 + 2);
    cuts.push(0);
    cuts.push(height);
    for span in spans {
        cuts.push(span.y0);
        cuts.push(span.y1);
    }
    cuts.sort_unstable();
    cuts.dedup();
    let mut band: Vec<usize> = Vec::with_capacity(spans.len());
    for pair in cuts.windows(2) {
        let (start, end) = (pair[0], pair[1]);
        if start >= end {
            continue;
        }
        band.clear();
        band.extend(
            spans
                .iter()
                .enumerate()
                .filter(|(_, span)| span.y0 <= start && start < span.y1)
                .map(|(index, _)| index),
        );
        if band.is_empty() {
            output.resize(output.len() + row_bytes * (end - start) as usize, 0);
            continue;
        }
        band.sort_unstable_by_key(|index| spans[*index].x0);
        for row in start..end {
            let mut cursor = 0i64;
            for &index in &band {
                let span = &spans[index];
                if span.x0 > cursor {
                    output.resize(output.len() + ((span.x0 - cursor) * 4) as usize, 0);
                }
                let src = ((row - span.dy) as usize * side + (span.x0 - span.dx) as usize) * 4;
                let len = ((span.x1 - span.x0) * 4) as usize;
                output.extend_from_slice(&span.bytes[src..src + len]);
                cursor = span.x1;
            }
            if cursor < width {
                output.resize(output.len() + ((width - cursor) * 4) as usize, 0);
            }
        }
    }
    debug_assert_eq!(output.len(), row_bytes * height as usize);
    output
}

/// One bilinear tap over straight-alpha RGBA8 tile bytes, filtered in
/// premultiplied space so transparent texels contribute no colour. Taps
/// clamp at the tile edge; neighbouring tiles sample the same scene on the
/// shared world lattice, so edge duplication stays within one texel of the
/// filter footprint — the same trade Sketch's per-tile `drawTiles` placement
/// makes.
fn bilinear_premul_at(
    bytes: &[u8],
    ix: usize,
    jx: usize,
    row_y: usize,
    row_j: usize,
    fx: f32,
    fy: f32,
) -> [u8; 4] {
    let o00 = (row_y + ix) * 4;
    let o10 = (row_y + jx) * 4;
    let o01 = (row_j + ix) * 4;
    let o11 = (row_j + jx) * 4;
    let mut acc = [0f32; 4];
    for (o, w) in [
        (o00, (1. - fx) * (1. - fy)),
        (o10, fx * (1. - fy)),
        (o01, (1. - fx) * fy),
        (o11, fx * fy),
    ] {
        let a = f32::from(bytes[o + 3]);
        let weight = a * w / 255.;
        acc[0] += f32::from(bytes[o]) * weight;
        acc[1] += f32::from(bytes[o + 1]) * weight;
        acc[2] += f32::from(bytes[o + 2]) * weight;
        acc[3] += a * w;
    }
    let alpha = acc[3];
    let alpha_u8 = (alpha + 0.5).floor().min(255.) as u8;
    if alpha <= 0. || alpha_u8 == 0 {
        return [0, 0, 0, 0];
    }
    let unpremultiply = |c: f32| ((c * 255. / alpha) + 0.5).floor().min(255.) as u8;
    [
        unpremultiply(acc[0]),
        unpremultiply(acc[1]),
        unpremultiply(acc[2]),
        alpha_u8,
    ]
}

/// Rasterizes single tiles. Implemented by the engine (calling-thread path)
/// and by worker snapshots (parallel path).
pub trait TileRasterizer {
    fn rasterize_tile(&mut self, request: &TileRequest) -> Result<Vec<u8>, String>;
}

/// The tile-content source the tiled renderer drives. `spawn_worker` is the
/// seam Sketch's parallel rasterisation uses: every worker thread draws the
/// same immutable prepared scene into its own isolated context.
pub trait TileRasterSource: TileRasterizer {
    /// Content revision this source currently rasterises from. A mismatch
    /// with the instruction's revision is reported, never silently ignored.
    fn content_revision(&self) -> u64;
    /// Resolve animation, layout and asset state so spawned workers see the
    /// exact scene the calling thread would render.
    fn prepare(&mut self, options: &RenderOptions) -> Result<(), String>;
    /// Build one isolated rasterizer for a worker thread, sharing the
    /// prepared scene. `None` means this source cannot be shared; the update
    /// degrades to the calling-thread rasterizer.
    fn spawn_worker(&self) -> Option<Box<dyn TileRasterizer + Send>>;
    /// Reject a tile the source cannot rasterize before any pixel work.
    /// The default admits every request. A budget failure here leaves the
    /// batch unstarted, so earlier tiles of the same frame are not painted
    /// and then discarded.
    fn admit_tile(&mut self, _request: &TileRequest) -> Result<(), String> {
        Ok(())
    }
}

pub struct CacheManager {
    zoom_independent: HashMap<([i32; 2], u64), Arc<Vec<u8>>>,
    zoom_level_for_shared_cache: Option<f64>,
    insertion_order: std::collections::VecDeque<([i32; 2], u64)>,
    budget_bytes: usize,
    stored_bytes: usize,
}

impl Default for CacheManager {
    fn default() -> Self {
        CacheManager::new(512 * 1024 * 1024)
    }
}

impl CacheManager {
    pub fn new(budget_bytes: usize) -> Self {
        CacheManager {
            zoom_independent: HashMap::new(),
            zoom_level_for_shared_cache: None,
            insertion_order: std::collections::VecDeque::new(),
            budget_bytes,
            stored_bytes: 0,
        }
    }

    /// Promote a fully covered level into the zoom-independent store.
    pub fn promote_level(&mut self, level: &TileMipLevel, revision: u64) {
        if self.zoom_level_for_shared_cache != Some(level.scale()) {
            self.clear();
            self.zoom_level_for_shared_cache = Some(level.scale());
        }
        // Coverage was checked for the viewport. Offscreen tiles in the
        // same level may still have pixels from before the last edit.
        // A tile with unfinished pixels (a band-painted pan tile) is not
        // complete content and must not be shared as one.
        for entry in level
            .tiles()
            .filter(|entry| entry.content_revision == revision)
        {
            if !level.tile_is_complete(&entry.address) {
                continue;
            }
            let key = (entry.address, revision);
            let bytes = entry.surface.stored_bytes();
            if !self.zoom_independent.contains_key(&key) {
                self.stored_bytes += bytes;
                self.insertion_order.push_back(key);
            }
            self.zoom_independent
                .insert(key, entry.surface.share_bytes());
        }
        self.evict_to_budget();
    }

    /// Lookup a cached tile; hits are only valid at the shared zoom level
    /// and the exact content revision.
    pub fn lookup(&self, address: [i32; 2], revision: u64, scale: f64) -> Option<Arc<Vec<u8>>> {
        if self.zoom_level_for_shared_cache != Some(scale) {
            return None;
        }
        self.zoom_independent.get(&(address, revision)).cloned()
    }

    /// `invalidateCachesForInstruction:` content half — drop entries from
    /// revisions older than `revision`.
    pub fn invalidate_for_revision(&mut self, revision: u64) {
        let zoom_independent = &mut self.zoom_independent;
        let stored_bytes = &mut self.stored_bytes;
        self.insertion_order.retain(|key| {
            if key.1 < revision {
                if let Some(bytes) = zoom_independent.remove(key) {
                    *stored_bytes -= bytes.len();
                }
                false
            } else {
                true
            }
        });
    }

    pub fn clear(&mut self) {
        self.zoom_independent.clear();
        self.insertion_order.clear();
        self.stored_bytes = 0;
        self.zoom_level_for_shared_cache = None;
    }

    fn evict_to_budget(&mut self) {
        while self.stored_bytes > self.budget_bytes {
            let Some(oldest) = self.insertion_order.pop_front() else {
                break;
            };
            if let Some(bytes) = self.zoom_independent.remove(&oldest) {
                self.stored_bytes -= bytes.len();
            }
        }
    }

    pub fn zoom_level_for_shared_cache(&self) -> Option<f64> {
        self.zoom_level_for_shared_cache
    }

    pub fn entry_count(&self) -> usize {
        self.zoom_independent.len()
    }

    pub fn stored_bytes(&self) -> usize {
        self.stored_bytes
    }
}

pub fn level_index_for_scale(scale: f64) -> usize {
    if !scale.is_finite() || scale <= 0.1 {
        return 0;
    }
    // 0.25 -> 1, 0.5 -> 2, 1 -> 3, 2 -> 4, doubling onwards.
    let index = 1.0 + (scale / 0.25).log2();
    (index.round() as i64).max(0) as usize
}

/// The Sketch-parity tiled renderer. Owns mip levels, the rendered and
/// composited instructions, the surface pool, caches and telemetry; drives a
/// [`TileRasterSource`] for actual pixel work.
pub struct TiledRenderer {
    levels: Vec<Option<TileMipLevel>>,
    // An interrupted update may leave valid tiles before publishing the
    // completed instruction. This records which domain owns those tiles.
    tile_domain: Option<RenderInstruction>,
    rendered_instruction: Option<RenderInstruction>,
    composited_instruction: Option<RenderInstruction>,
    previous_level: Option<usize>,
    clear_other_levels: bool,
    force_sync_first_frame: bool,
    rasterisation_in_progress: bool,
    flags: RenderFeatureFlags,
    flags_explicit: bool,
    telemetry: RenderingTelemetry,
    surfaces: RasterSurfacePool,
    caches: CacheManager,
    last_level: Option<usize>,
    /// Addresses committed by the most recent update (cache-serviced and
    /// rasterised) — the compositor's redraw set. An equal-instruction
    /// update leaves it empty.
    last_committed: Vec<[i32; 2]>,
    /// Paint only the part of each tile the settled camera consumes on an
    /// integer pan, leaving the tile's remainder unfinished for the frames
    /// that reveal it. Set by frame entry points that assemble device pixels
    /// in this process; payload consumers keep whole-tile painting.
    viewport_band_paint: bool,
    /// Optional parent-thread probe. A parallel batch calls it when a tile
    /// becomes resident, while other workers may still be rasterising.
    /// `Send` keeps an engine snapshot movable onto a worker thread; the
    /// probe itself is not invoked from those workers.
    commit_probe: Option<Box<dyn FnMut([i32; 2]) + Send>>,
}

impl Default for TiledRenderer {
    fn default() -> Self {
        let mut renderer = TiledRenderer::new(RenderFeatureFlags::default());
        renderer.flags_explicit = false;
        renderer
    }
}

impl TiledRenderer {
    pub fn new(flags: RenderFeatureFlags) -> Self {
        TiledRenderer {
            levels: Vec::new(),
            tile_domain: None,
            rendered_instruction: None,
            composited_instruction: None,
            previous_level: None,
            clear_other_levels: false,
            force_sync_first_frame: true,
            rasterisation_in_progress: false,
            flags,
            flags_explicit: true,
            telemetry: RenderingTelemetry::new(32),
            surfaces: RasterSurfacePool::default(),
            caches: CacheManager::default(),
            last_level: None,
            last_committed: Vec::new(),
            viewport_band_paint: false,
            commit_probe: None,
        }
    }

    /// Observe each tile as it becomes resident. The parallel pool still
    /// runs the rest of the batch; this does not reduce the worker count.
    pub fn set_commit_probe(&mut self, probe: Option<Box<dyn FnMut([i32; 2]) + Send>>) {
        self.commit_probe = probe;
    }

    /// Tiles committed by the most recent update — the compositor's redraw
    /// set. Empty when the instruction compared equal and nothing rasterised.
    pub fn last_committed(&self) -> &[[i32; 2]] {
        &self.last_committed
    }

    /// Opt into band painting for integer pans (see [`Self::viewport_band_paint`]).
    pub fn set_viewport_band_paint(&mut self, enabled: bool) {
        self.viewport_band_paint = enabled;
    }

    pub fn flags(&self) -> &RenderFeatureFlags {
        &self.flags
    }

    pub fn set_flags(&mut self, flags: RenderFeatureFlags) {
        self.flags = flags;
        self.flags_explicit = true;
    }

    /// Native frames share one tile batch across cores. Wasm and an explicit
    /// single-thread or already-configured renderer stay as they were.
    pub fn enable_native_parallelism(&mut self) {
        #[cfg(not(target_arch = "wasm32"))]
        if !self.flags_explicit && !self.flags.rasterize_concurrently {
            self.flags.rasterize_concurrently = true;
            self.flags.worker_limit = Some(native_frame_worker_limit());
        }
    }

    pub fn telemetry(&self) -> &RenderingTelemetry {
        &self.telemetry
    }

    pub fn surfaces(&self) -> &RasterSurfacePool {
        &self.surfaces
    }

    pub fn caches(&self) -> &CacheManager {
        &self.caches
    }

    pub fn rendered_instruction(&self) -> Option<&RenderInstruction> {
        self.rendered_instruction.as_ref()
    }

    pub fn composited_instruction(&self) -> Option<&RenderInstruction> {
        self.composited_instruction.as_ref()
    }

    pub fn previous_level(&self) -> Option<usize> {
        self.previous_level
    }

    pub fn set_clear_other_levels(&mut self, clear: bool) {
        self.clear_other_levels = clear;
    }

    pub fn rasterisation_in_progress(&self) -> bool {
        self.rasterisation_in_progress
    }

    /// `tileLevelWithScale:` — the level owning `scale`, created on first
    /// use. Returns its index in the ladder.
    fn ensure_level(
        &mut self,
        scale: f64,
        color_space: &crate::render_instruction::ColorSpaceId,
    ) -> Result<usize, String> {
        let index = level_index_for_scale(scale);
        if self.levels.len() <= index {
            self.levels.resize_with(index + 1, || None);
        }
        if self.levels[index].is_none() {
            self.levels[index] = Some(TileMipLevel::new(scale));
        }
        let level = self
            .levels
            .get_mut(index)
            .and_then(|slot| slot.as_mut())
            .expect("level just ensured");
        level.set_current_color_space(color_space.clone());
        Ok(index)
    }

    /// Read access to one level (the compositor's upload loop).
    pub fn level(&self, index: usize) -> Option<&TileMipLevel> {
        self.levels.get(index).and_then(|slot| slot.as_ref())
    }

    /// `tileLevelWithScale:` for callers that already hold a scale.
    pub fn tile_level_with_scale(&mut self, scale: f64) -> Result<usize, String> {
        self.ensure_level(scale, &crate::render_instruction::ColorSpaceId::of(&None))
    }

    /// The one entry point: `updateWithInstruction:synchronously:hasUserFocus:`.
    ///
    /// `synchronously` forces completion in this call (in the sync kernel the
    /// raster loop always runs to completion; the flag keeps the Sketch
    /// signature and gates the present decision). `damage` carries the
    /// world-space edit rectangles from [`crate::dirty_region`]; `None` with
    /// a moved content revision means full repaint of visible tiles.
    pub fn update_with_instruction(
        &mut self,
        source: &mut dyn TileRasterSource,
        options: &RenderOptions,
        instruction: &RenderInstruction,
        damage: Option<&[WorldRect]>,
    ) -> Result<UpdateStatus, String> {
        if options.page_id != instruction.page_id {
            return Err("Frame options and instruction name different pages".into());
        }
        ensure_source_revision(source, instruction)?;
        crate::render_cancellation::checkpoint()?;
        if !self
            .tile_domain
            .as_ref()
            .is_some_and(|domain| domain.shares_tile_domain(instruction))
        {
            // Revision/damage can authorize reuse within one domain only.
            // A page or raster option change can alter every byte at a fixed
            // revision, including tiles left by a cancelled update.
            self.remove_all_tiles_and_clear_dirty_regions();
            self.tile_domain = Some(instruction.clone());
        }
        self.last_committed.clear();
        let traits = self
            .rendered_instruction
            .as_ref()
            .map(|previous| instruction.traits_differing(previous))
            .unwrap_or(u64::MAX);
        let index = self.ensure_level(instruction.level_scale, &instruction.color_space)?;
        let mut visible_addresses: Option<Vec<[i32; 2]>> = None;
        let needs_whole_tile_completion = if self.viewport_band_paint {
            false
        } else {
            match self.levels.get(index).and_then(|slot| slot.as_ref()) {
                Some(level) => match level.addresses_for_world(instruction.viewport) {
                    Ok(addresses) => {
                        let incomplete = addresses
                            .iter()
                            .any(|address| !level.tile_is_complete(address));
                        visible_addresses = Some(addresses);
                        incomplete
                    }
                    Err(_) => true,
                },
                None => false,
            }
        };
        if traits == 0 && !needs_whole_tile_completion {
            return Ok(UpdateStatus::NoChange);
        }
        let first_frame = self.rendered_instruction.is_none();
        let content_moved = traits
            & (render_trait::CONTENT
                | render_trait::OPTIONS
                | render_trait::COLOR_SPACE
                | render_trait::OVERLAY)
            != 0;
        // Unfinished damage from a cancelled update is stored as whole tiles.
        // Those tiles cannot take a smaller clip: the pixels outside this
        // call's damage were never brought up to the previous revision.
        let previously_dirty = if damage.is_some() {
            self.levels
                .get(index)
                .and_then(|slot| slot.as_ref())
                .map(TileMipLevel::dirty_tile_addresses)
                .unwrap_or_default()
        } else {
            HashSet::new()
        };
        if content_moved || first_frame {
            self.invalidate_caches_for_instruction(instruction, damage)?;
        }
        let scale = effective_scale(instruction);
        // The visible address list depends only on the level scale and the
        // instruction viewport; resolve it once per update and reuse it for
        // enqueueing, leading-pan prefetch and the coverage promotion check.
        let visible_addresses = match visible_addresses {
            Some(addresses) => addresses,
            None => self
                .levels
                .get(index)
                .and_then(|slot| slot.as_ref())
                .expect("level ensured above")
                .addresses_for_world(instruction.viewport)?,
        };
        // Split the queue: cache-serviced tiles commit without rasterising,
        // the rest become tile requests for the (parallel) rasteriser.
        let queued = {
            let band_only = self.viewport_band_paint;
            let level = self
                .levels
                .get_mut(index)
                .and_then(|slot| slot.as_mut())
                .expect("level ensured above");
            level.enqueue_renderable_tiles_at(
                instruction.viewport,
                &visible_addresses,
                instruction.content_revision,
                band_only,
            )
        };
        let mut addresses = Vec::with_capacity(queued.len());
        for address in queued {
            self.take_cached_or_queue(
                index,
                address,
                instruction.content_revision,
                scale,
                &mut addresses,
            )?;
        }
        let band = self.pan_band(index, options, instruction, damage, first_frame);
        if band.is_none() && damage.is_none() && !first_frame {
            let visible_count = visible_addresses.len();
            let visible_set: HashSet<[i32; 2]> = visible_addresses.iter().copied().collect();
            if addresses.len().saturating_mul(2) <= visible_count
                && let Some(extra) =
                    self.leading_pan_addresses(index, instruction, scale, &visible_set)
            {
                let dirty = self
                    .level(index)
                    .map(|level| level.dirty_tile_addresses())
                    .unwrap_or_default();
                for address in extra {
                    let resident = self
                        .level(index)
                        .and_then(|level| level.tile(&address))
                        .is_some_and(|entry| {
                            entry.content_revision >= instruction.content_revision
                                && !dirty.contains(&address)
                        });
                    if resident {
                        continue;
                    }
                    self.take_cached_or_queue(
                        index,
                        address,
                        instruction.content_revision,
                        scale,
                        &mut addresses,
                    )?;
                }
            }
        }
        if !addresses.is_empty() {
            source.prepare(options)?;
            // Preparing must not move the raster source under an already
            // validated instruction: that would publish pixels from another
            // revision under this instruction's identity.
            ensure_source_revision(source, instruction)?;
            let requests = self.tile_requests(
                index,
                scale,
                instruction.content_revision,
                addresses,
                options,
                damage,
                &previously_dirty,
                band,
            );
            self.rasterisation_in_progress = true;
            let outcome =
                self.rasterise_requests(source, index, instruction.content_revision, requests);
            self.rasterisation_in_progress = false;
            outcome?;
        }
        if !first_frame && traits & render_trait::ZOOM_BUCKET != 0 {
            self.previous_level = self.last_level;
            // Until the new bucket completes, a reversal can still request
            // the old instruction and reuse its already presented tiles.
            if self.clear_other_levels {
                for (other, slot) in self.levels.iter_mut().enumerate() {
                    if other != index
                        && let Some(level) = slot.as_mut()
                    {
                        level.remove_all_tiles_and_clear_dirty_region();
                    }
                }
            }
        }
        self.last_level = Some(index);
        self.rendered_instruction = Some(instruction.clone());
        // Promote a fully covered level into the zoom-independent cache.
        {
            let level = self
                .levels
                .get(index)
                .and_then(|slot| slot.as_ref())
                .expect("level ensured above");
            let total = visible_addresses.len();
            let covered = level.count_existing_tiles_for_addresses(
                &visible_addresses,
                instruction.content_revision,
            );
            if total > 0 && covered == total {
                self.caches
                    .promote_level(level, instruction.content_revision);
            }
        }
        Ok(UpdateStatus::Completed)
    }

    fn take_cached_or_queue(
        &mut self,
        level_index: usize,
        address: [i32; 2],
        revision: u64,
        scale: f64,
        missing: &mut Vec<[i32; 2]>,
    ) -> Result<(), String> {
        match self.caches.lookup(address, revision, scale) {
            Some(bytes) => {
                let level = self
                    .levels
                    .get_mut(level_index)
                    .and_then(|slot| slot.as_mut())
                    .expect("level ensured above");
                let mut surface = self.surfaces.vend(TILE_SIZE as u32, TILE_SIZE as u32);
                surface.replace_region(
                    (0, 0, TILE_SIZE as u32, TILE_SIZE as u32),
                    &bytes,
                    TILE_SIZE as usize * 4,
                )?;
                level.commit_tile(address, surface, revision);
                self.last_committed.push(address);
            }
            None => missing.push(address),
        }
        Ok(())
    }

    /// One tile-wide strip just outside the viewport, on the side the camera
    /// is moving toward. At most eight addresses, never a teleport.
    fn leading_pan_addresses(
        &self,
        level_index: usize,
        instruction: &RenderInstruction,
        scale: f64,
        visible: &HashSet<[i32; 2]>,
    ) -> Option<Vec<[i32; 2]>> {
        let previous = self.rendered_instruction.as_ref()?;
        if previous.level_scale != instruction.level_scale
            || previous.zoom != instruction.zoom
            || previous.backing_scale != instruction.backing_scale
        {
            return None;
        }
        let tile = f64::from(TILE_SIZE) / scale;
        if !tile.is_finite() || tile <= 0. {
            return None;
        }
        let prev = previous.viewport;
        let next = instruction.viewport;
        // Viewport resize is not a pan; only prefetch along a constant-size camera translation.
        if (next[2] - prev[2]).abs() > prev[2].abs().max(1.) * 1e-6
            || (next[3] - prev[3]).abs() > prev[3].abs().max(1.) * 1e-6
        {
            return None;
        }
        let dx = next[0] - prev[0];
        let dy = next[1] - prev[1];
        if !dx.is_finite() || !dy.is_finite() || (dx == 0. && dy == 0.) {
            return None;
        }
        if dx.abs() > next[2] + tile || dy.abs() > next[3] + tile {
            return None;
        }
        let mut rects = Vec::new();
        if dx > 0. {
            rects.push([next[0] + next[2], next[1], tile, next[3]]);
        } else if dx < 0. {
            rects.push([next[0] - tile, next[1], tile, next[3]]);
        }
        if dy > 0. {
            rects.push([next[0], next[1] + next[3], next[2], tile]);
        } else if dy < 0. {
            rects.push([next[0], next[1] - tile, next[2], tile]);
        }
        let level = self.level(level_index)?;
        let mut extra = Vec::new();
        for rect in rects {
            let Ok(addresses) = level.addresses_for_world(rect) else {
                continue;
            };
            for address in addresses {
                if visible.contains(&address) || extra.contains(&address) {
                    continue;
                }
                extra.push(address);
                if extra.len() == 8 {
                    return Some(extra);
                }
            }
        }
        (!extra.is_empty()).then_some(extra)
    }

    /// The level device rectangle the settled camera consumes, when this update
    /// is an integer pan that may paint bands. `None` keeps whole-tile paint.
    fn pan_band(
        &self,
        level_index: usize,
        options: &RenderOptions,
        instruction: &RenderInstruction,
        damage: Option<&[WorldRect]>,
        first_frame: bool,
    ) -> Option<(i64, i64, i64, i64)> {
        if !self.viewport_band_paint || damage.is_some() || first_frame {
            return None;
        }
        let previous = self.rendered_instruction.as_ref()?;
        if !previous.shares_tile_domain(instruction) {
            return None;
        }
        if options.view.zoom != instruction.level_scale
            || options.view.zoom != previous.level_scale
            || options.view.x.fract() != 0.
            || options.view.y.fract() != 0.
        {
            return None;
        }
        let _ = level_index;
        let x = -options.view.x;
        let y = -options.view.y;
        if !x.is_finite() || !y.is_finite() || x.abs() > 1e15 || y.abs() > 1e15 {
            return None;
        }
        Some((
            x as i64,
            y as i64,
            i64::from(options.width),
            i64::from(options.height),
        ))
    }

    #[allow(clippy::too_many_arguments)]
    fn tile_requests(
        &self,
        level_index: usize,
        scale: f64,
        revision: u64,
        addresses: Vec<[i32; 2]>,
        frame: &RenderOptions,
        damage: Option<&[WorldRect]>,
        previously_dirty: &HashSet<[i32; 2]>,
        band: Option<(i64, i64, i64, i64)>,
    ) -> Vec<TileRequest> {
        let tile_world = f64::from(TILE_SIZE) / scale;
        let side = i64::from(TILE_SIZE);
        let level = self.levels.get(level_index).and_then(|slot| slot.as_ref());
        addresses
            .into_iter()
            .filter_map(|address| {
                let world = [
                    address[0] as f64 * tile_world,
                    address[1] as f64 * tile_world,
                    tile_world,
                    tile_world,
                ];
                let mut options = frame.clone();
                options.width = TILE_SIZE as u32;
                options.height = TILE_SIZE as u32;
                options.pixel_preview = None;
                // Tile origin pinned to device (0, 0): with the engine camera
                // `device = world * zoom + view.xy`, that means view.xy = −world*scale.
                options.view = View {
                    x: -world[0] * scale,
                    y: -world[1] * scale,
                    zoom: scale,
                };
                let resident = level.is_some_and(|level| level.tile(&address).is_some());
                let consecutive = level.is_some_and(|level| {
                    level.tile(&address).is_some_and(|entry| {
                        entry.content_revision.checked_add(1) == Some(revision)
                    })
                });
                let mut band_paint = false;
                let paint: Option<Option<(u32, u32, u32, u32)>> = match (damage, band) {
                    (Some(rects), _)
                        if resident && consecutive && !previously_dirty.contains(&address) =>
                    {
                        Some(damage_clip(world, scale, rects))
                    }
                    (Some(_), _) => Some(None),
                    (None, Some(view)) => {
                        let tile = (
                            i64::from(address[0]) * side,
                            i64::from(address[1]) * side,
                            side,
                            side,
                        );
                        let wanted = if resident {
                            let level = level?;
                            if level.tile(&address)?.content_revision < revision {
                                intersect_rect(view, tile)?;
                                return Some(TileRequest {
                                    level: level_index,
                                    address,
                                    world,
                                    options,
                                    pixel_count: TILE_SIZE as u64 * TILE_SIZE as u64,
                                    clip: None,
                                    band: false,
                                });
                            }
                            let unfinished = level.unfinished_region_within(&address, view)?;
                            (
                                i64::from(unfinished.0),
                                i64::from(unfinished.1),
                                i64::from(unfinished.2),
                                i64::from(unfinished.3),
                            )
                        } else {
                            let shown = intersect_rect(view, tile)?;
                            (shown.0 - tile.0, shown.1 - tile.1, shown.2, shown.3)
                        };
                        band_paint = true;
                        Some(if covers_tile(wanted, side) {
                            None
                        } else {
                            Some((
                                wanted.0 as u32,
                                wanted.1 as u32,
                                wanted.2 as u32,
                                wanted.3 as u32,
                            ))
                        })
                    }
                    (None, None) => Some(None),
                };
                let clip = paint?;
                let pixel_count = clip
                    .map(|(_, _, w, h)| u64::from(w) * u64::from(h))
                    .unwrap_or(TILE_SIZE as u64 * TILE_SIZE as u64);
                Some(TileRequest {
                    level: level_index,
                    address,
                    world,
                    options,
                    pixel_count,
                    clip,
                    band: band_paint && clip.is_some(),
                })
            })
            .collect()
    }

    /// `_doParallelRasterisationOfScene:inRects:…` — sequential or bounded
    /// worker-pool rasterisation. A small pan pair can reuse the calling
    /// engine's geometry. Whole tiles, damage clips and offset batches retain
    /// their normal dispatch. Parallel batches commit the center tile first.
    fn rasterise_requests(
        &mut self,
        source: &mut dyn TileRasterSource,
        level_index: usize,
        revision: u64,
        requests: Vec<TileRequest>,
    ) -> Result<(), String> {
        let count = requests.len();
        if count == 0 {
            return Ok(());
        }
        for request in &requests {
            crate::render_cancellation::checkpoint()?;
            source.admit_tile(request)?;
        }
        let parallel = self.flags.rasterize_concurrently
            && !self.flags.single_threaded_content_rendering
            && count > 1
            && !small_pan_pair(&requests);
        if !parallel {
            return self.rasterise_sequential(source, level_index, revision, requests);
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            match self.rasterise_parallel(source, level_index, revision, requests)? {
                Some(tiles) => self.note_rasterised(level_index, revision, tiles),
                None => Ok(()),
            }
        }
        #[cfg(target_arch = "wasm32")]
        {
            self.rasterise_sequential(source, level_index, revision, requests)
        }
    }

    fn note_rasterised(
        &mut self,
        level_index: usize,
        revision: u64,
        tiles: RasterisedTiles,
    ) -> Result<(), String> {
        let before = self.last_committed.len();
        self.last_committed
            .extend(tiles.iter().map(|tile| tile.address));
        self.commit_rasterised(level_index, revision, tiles)?;
        if let Some(probe) = self.commit_probe.as_mut() {
            for address in &self.last_committed[before..] {
                probe(*address);
            }
        }
        Ok(())
    }

    fn rasterise_sequential(
        &mut self,
        source: &mut dyn TileRasterSource,
        level_index: usize,
        revision: u64,
        requests: Vec<TileRequest>,
    ) -> Result<(), String> {
        for request in &requests {
            // A pan that arrives during a zoom-out tile stops before the next
            // tile. Tiles already committed stay resident for the new camera.
            crate::render_cancellation::checkpoint()?;
            self.telemetry
                .begin_rasterisation_with_pixel_count(request.pixel_count);
            let bytes = source.rasterize_tile(request);
            self.telemetry.end_rasterisation();
            self.note_rasterised(
                level_index,
                revision,
                vec![RasterisedTile {
                    address: request.address,
                    bytes: bytes?,
                    clip: request.clip,
                    band: request.band,
                }],
            )?;
        }
        Ok(())
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn accept_parallel_slots(
        &mut self,
        level_index: usize,
        revision: u64,
        requests: &[TileRequest],
        telemetry_pixels: &[u64],
        handled: &mut [bool],
        ready: Vec<(usize, Result<Vec<u8>, String>)>,
    ) -> Result<bool, String> {
        let mut saw_cancel = false;
        let mut real_error: Option<String> = None;
        for (index, result) in ready {
            if handled[index] {
                continue;
            }
            handled[index] = true;
            match result {
                Ok(bytes) => {
                    self.telemetry
                        .begin_rasterisation_with_pixel_count(telemetry_pixels[index]);
                    self.telemetry.end_rasterisation();
                    self.note_rasterised(
                        level_index,
                        revision,
                        vec![RasterisedTile {
                            address: requests[index].address,
                            bytes,
                            clip: requests[index].clip,
                            band: requests[index].band,
                        }],
                    )?;
                }
                Err(error) if error == crate::error_codes::PREVIEW_CANCELLED => saw_cancel = true,
                Err(error) => {
                    if real_error.is_none() {
                        real_error = Some(error);
                    }
                }
            }
        }
        if let Some(error) = real_error {
            return Err(error);
        }
        Ok(saw_cancel)
    }

    /// Bounded worker-pool rasterisation. `Ok(None)` means every successful
    /// tile is already resident, including the fallback that drew on this
    /// thread because the source could not share workers.
    ///
    /// The tile nearest the batch center is queued first. Each finished tile
    /// is committed while the other workers keep drawing, so a ready region
    /// does not wait for the slowest tile. The worker count is unchanged.
    /// The calling thread owns the cancellation probe. Workers do not, so
    /// this loop publishes a shared flag when the probe fires and stops
    /// before the next tile. Tiles that already returned stay committed;
    /// the batch itself is not a completed instruction. Telemetry spans are
    /// booked at commit, not across the worker, so they are not wall-accurate.
    #[cfg(not(target_arch = "wasm32"))]
    fn rasterise_parallel(
        &mut self,
        source: &mut dyn TileRasterSource,
        level_index: usize,
        revision: u64,
        mut requests: Vec<TileRequest>,
    ) -> Result<Option<RasterisedTiles>, String> {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        use std::sync::{Arc, Condvar, Mutex};
        use std::time::Duration;
        /// One worker's slot in the parallel rasterisation result vector.
        type RasterSlot = Option<Result<Vec<u8>, String>>;
        bring_center_tile_forward(&mut requests);
        let worker_count = self
            .flags
            .worker_limit
            .unwrap_or_else(default_worker_limit)
            .max(1)
            .min(requests.len());
        let mut workers = Vec::with_capacity(worker_count);
        for _ in 0..worker_count {
            crate::render_cancellation::checkpoint()?;
            match source.spawn_worker() {
                Some(worker) => workers.push(worker),
                None => {
                    drop(workers);
                    self.rasterise_sequential(source, level_index, revision, requests)?;
                    return Ok(None);
                }
            }
        }
        let next = AtomicUsize::new(0);
        let slots: Mutex<Vec<RasterSlot>> = Mutex::new((0..requests.len()).map(|_| None).collect());
        let telemetry_pixels: Vec<u64> = requests.iter().map(|r| r.pixel_count).collect();
        let cancel = Arc::new(AtomicBool::new(false));
        let arrived = Arc::new((Mutex::new(0usize), Condvar::new()));
        struct Arrival<'a>(&'a (Mutex<usize>, Condvar));
        impl Drop for Arrival<'_> {
            fn drop(&mut self) {
                let (lock, cvar) = self.0;
                if let Ok(mut count) = lock.lock() {
                    *count += 1;
                    cvar.notify_one();
                }
            }
        }
        let mut handled = vec![false; requests.len()];
        let mut real_error: Option<String> = None;
        let mut stopped = false;
        // Host-only policy. When the outer tile batch already fans out, each
        // worker keeps scanline bands inline by default to avoid nested
        // oversubscription. CORE_TILE_SERIAL_SCANLINES=1 still forces serial;
        // CORE_TILE_PARALLEL_SCANLINES=1 opts back into nested scanlines for
        // benchmarking.
        let serial_bands = worker_count > 1 && tile_serial_scanlines();
        crate::worker_pool::in_place_scope(|scope| {
            for mut worker in workers {
                let next = &next;
                let slots = &slots;
                let requests = &requests;
                let cancel = Arc::clone(&cancel);
                let arrived = Arc::clone(&arrived);
                scope.spawn(move || {
                    let _arrived = Arrival(&arrived);
                    let _bands = serial_bands.then(crate::scanline_parallel::ForceSerial::new);
                    let _guard =
                        crate::render_cancellation::SharedCancelGuard::bind(Arc::clone(&cancel));
                    loop {
                        if cancel.load(Ordering::Acquire) {
                            break;
                        }
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        if index >= requests.len() {
                            break;
                        }
                        if cancel.load(Ordering::Acquire) {
                            break;
                        }
                        let outcome = worker.rasterize_tile(&requests[index]);
                        if let Ok(mut guard) = slots.lock() {
                            guard[index] = Some(outcome);
                        }
                        // Publish under the arrival lock so a caller that
                        // re-checks ready slots before waiting cannot miss a
                        // tile stored just before its wait.
                        {
                            let _guard = arrived.0.lock().expect("worker arrival lock");
                            arrived.1.notify_one();
                        }
                    }
                });
            }
            let (lock, cvar) = &*arrived;
            let cancellable = crate::render_cancellation::is_cancellable();
            loop {
                if cancellable && crate::render_cancellation::checkpoint().is_err() {
                    cancel.store(true, Ordering::Release);
                    stopped = true;
                }
                let ready = drain_ready_slots(&slots, &handled);
                match self.accept_parallel_slots(
                    level_index,
                    revision,
                    &requests,
                    &telemetry_pixels,
                    &mut handled,
                    ready,
                ) {
                    Ok(true) => stopped = true,
                    Ok(false) => {}
                    Err(error) => {
                        cancel.store(true, Ordering::Release);
                        if real_error.is_none() {
                            real_error = Some(error);
                        }
                    }
                }
                let arrived_count = *lock.lock().expect("worker arrival lock");
                if arrived_count == worker_count {
                    break;
                }
                let pending = slots
                    .lock()
                    .expect("tile slot")
                    .iter()
                    .any(|slot| slot.is_some());
                if pending {
                    continue;
                }
                let guard = lock.lock().expect("worker arrival lock");
                if *guard == worker_count {
                    drop(guard);
                    continue;
                }
                // Re-check under the arrival lock before sleeping. Workers store
                // their slot, then acquire this lock before notify_one.
                if slots
                    .lock()
                    .expect("tile slot")
                    .iter()
                    .any(|slot| slot.is_some())
                {
                    drop(guard);
                    continue;
                }
                if cancellable {
                    let (guard, _) = cvar
                        .wait_timeout(guard, Duration::from_millis(2))
                        .expect("worker arrival wait");
                    drop(guard);
                } else {
                    let guard = cvar.wait(guard).expect("worker arrival wait");
                    drop(guard);
                }
            }
        });
        if cancel.load(Ordering::Acquire) {
            stopped = true;
        }
        let ready = drain_ready_slots(&slots, &handled);
        match self.accept_parallel_slots(
            level_index,
            revision,
            &requests,
            &telemetry_pixels,
            &mut handled,
            ready,
        ) {
            Ok(true) => stopped = true,
            Ok(false) => {}
            Err(error) => {
                if real_error.is_none() {
                    real_error = Some(error);
                }
            }
        }
        if let Some(error) = real_error {
            return Err(error);
        }
        if stopped || cancel.load(Ordering::Acquire) {
            return Err(crate::error_codes::PREVIEW_CANCELLED.into());
        }
        if handled.iter().any(|done| !done) {
            return Err("Parallel rasterisation ended with an unanswered tile".into());
        }
        Ok(None)
    }

    fn commit_rasterised(
        &mut self,
        level_index: usize,
        revision: u64,
        tiles: RasterisedTiles,
    ) -> Result<(), String> {
        let level = self
            .levels
            .get_mut(level_index)
            .and_then(|slot| slot.as_mut())
            .expect("level ensured above");
        for tile in tiles {
            let expected = tile.clip.map_or(
                TILE_SIZE as usize * TILE_SIZE as usize * 4,
                |(_, _, w, h)| w as usize * h as usize * 4,
            );
            if tile.bytes.len() != expected {
                return Err(format!(
                    "Tile {:?} rasterised {} bytes, expected {}",
                    tile.address,
                    tile.bytes.len(),
                    expected
                ));
            }
            let surface = match tile.clip {
                Some((x, y, w, h)) if tile.band => {
                    let fresh = if level.tile(&tile.address).is_some() {
                        None
                    } else {
                        Some(self.surfaces.vend(TILE_SIZE as u32, TILE_SIZE as u32))
                    };
                    level.commit_painted_region(
                        tile.address,
                        fresh,
                        revision,
                        (x, y, w, h),
                        &tile.bytes,
                        w as usize * 4,
                    )?;
                    continue;
                }
                Some((x, y, w, h)) => {
                    let Some(mut surface) = level.find_writable_tile_at(tile.address) else {
                        return Err(format!(
                            "Tile {:?} clip has no resident surface",
                            tile.address
                        ));
                    };
                    surface.replace_region(
                        (x as i32, y as i32, w, h),
                        &tile.bytes,
                        w as usize * 4,
                    )?;
                    surface
                }
                None => match level.find_writable_tile_at(tile.address) {
                    Some(mut surface) => {
                        surface.replace_region(
                            (0, 0, TILE_SIZE as u32, TILE_SIZE as u32),
                            &tile.bytes,
                            TILE_SIZE as usize * 4,
                        )?;
                        surface
                    }
                    None => {
                        let mut surface = self.surfaces.vend(TILE_SIZE as u32, TILE_SIZE as u32);
                        surface.replace_region(
                            (0, 0, TILE_SIZE as u32, TILE_SIZE as u32),
                            &tile.bytes,
                            TILE_SIZE as usize * 4,
                        )?;
                        surface
                    }
                },
            };
            level.commit_tile(tile.address, surface, revision);
        }
        Ok(())
    }

    /// `invalidateCachesForInstruction:` — apply edit damage to the owning
    /// level, retire or restamp stale residency and drop cache entries the
    /// content revision left behind.
    pub fn invalidate_caches_for_instruction(
        &mut self,
        instruction: &RenderInstruction,
        damage: Option<&[WorldRect]>,
    ) -> Result<(), String> {
        self.caches
            .invalidate_for_revision(instruction.content_revision);
        let index = level_index_for_scale(instruction.level_scale);
        for (other, slot) in self.levels.iter_mut().enumerate() {
            let Some(level) = slot.as_mut() else {
                continue;
            };
            match damage {
                Some(rects) => {
                    // Bounded damage: mark the touched area dirty on the
                    // owning level; every scale's tiles outside the damage
                    // are the same unchanged content and restamp to the new
                    // revision (tiles inside damage keep their stale revision
                    // and re-rasterise when their level next renders).
                    if other == index {
                        for rect in rects {
                            level.mark_dirty_world(*rect)?;
                        }
                    }
                    level.restamp_outside_damage(rects, instruction.content_revision);
                }
                None => {
                    level.retire_tiles_below(instruction.content_revision);
                }
            }
        }
        Ok(())
    }

    pub fn wait_for_content_render_semaphore(
        &self,
        pending: &RenderInstruction,
        synchronously: bool,
        has_user_focus: bool,
    ) -> PresentDecision {
        let content_ready = self
            .rendered_instruction
            .as_ref()
            .is_some_and(|rendered| rendered.traits_differing(pending) == 0);
        if content_ready
            || synchronously
            || has_user_focus
            || (self.force_sync_first_frame && self.composited_instruction.is_none())
        {
            PresentDecision::PresentComposited
        } else {
            PresentDecision::PresentPreviousLevel
        }
    }

    /// `note composited` — the host drew a frame from the committed tiles;
    /// advances the telemetry frame count, the axis independent of
    /// rasterisation spans.
    pub fn note_composited(&mut self, instruction: &RenderInstruction) {
        self.composited_instruction = Some(instruction.clone());
        self.telemetry.count_frame();
    }

    /// `removeAllTilesAndClearDirtyRegions` — drop every level's residency.
    pub fn remove_all_tiles_and_clear_dirty_regions(&mut self) {
        for slot in &mut self.levels {
            if let Some(level) = slot.as_mut() {
                level.remove_all_tiles_and_clear_dirty_region();
            }
        }
        self.caches.clear();
        self.tile_domain = None;
        self.rendered_instruction = None;
        self.composited_instruction = None;
        self.last_level = None;
        self.previous_level = None;
        self.last_committed.clear();
    }

    /// Bytes currently held across all levels (diagnostics for hosts sizing
    /// GPU texture pools against CPU residency).
    pub fn resident_tile_count(&self) -> usize {
        self.levels
            .iter()
            .filter_map(|slot| slot.as_ref())
            .map(TileMipLevel::tile_count)
            .sum()
    }

    pub fn resident_bytes(&self) -> usize {
        self.levels
            .iter()
            .flatten()
            .map(|level| {
                level
                    .tiles()
                    .map(|entry| entry.surface.bytes().len())
                    .sum::<usize>()
            })
            .sum()
    }

    /// The budget guard shared with the dirty-region derivation.
    pub fn tile_limit() -> usize {
        LEVEL_TILE_LIMIT
    }
}

fn intersect_rect(
    a: (i64, i64, i64, i64),
    b: (i64, i64, i64, i64),
) -> Option<(i64, i64, i64, i64)> {
    let x0 = a.0.max(b.0);
    let y0 = a.1.max(b.1);
    let x1 = (a.0 + a.2).min(b.0 + b.2);
    let y1 = (a.1 + a.3).min(b.1 + b.3);
    (x1 > x0 && y1 > y0).then_some((x0, y0, x1 - x0, y1 - y0))
}

fn covers_tile(rect: (i64, i64, i64, i64), side: i64) -> bool {
    rect.0 <= 0 && rect.1 <= 0 && rect.0 + rect.2 >= side && rect.1 + rect.3 >= side
}

/// Queue the tile nearest the middle of this batch first. The other tiles
/// keep their relative order. Pixel results do not depend on this order.
#[cfg(not(target_arch = "wasm32"))]
fn bring_center_tile_forward(requests: &mut [TileRequest]) {
    if requests.len() < 2 {
        return;
    }
    let mut sx = 0.0;
    let mut sy = 0.0;
    for request in requests.iter() {
        sx += request.world[0] + request.world[2] * 0.5;
        sy += request.world[1] + request.world[3] * 0.5;
    }
    let n = requests.len() as f64;
    let (cx, cy) = (sx / n, sy / n);
    let mut best = 0usize;
    let mut best_distance = f64::INFINITY;
    for (index, request) in requests.iter().enumerate() {
        let dx = request.world[0] + request.world[2] * 0.5 - cx;
        let dy = request.world[1] + request.world[3] * 0.5 - cy;
        let distance = dx * dx + dy * dy;
        if distance < best_distance {
            best_distance = distance;
            best = index;
        }
    }
    if best != 0 {
        requests.swap(0, best);
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn drain_ready_slots(
    slots: &std::sync::Mutex<Vec<Option<Result<Vec<u8>, String>>>>,
    handled: &[bool],
) -> Vec<(usize, Result<Vec<u8>, String>)> {
    let mut guard = slots.lock().expect("tile slot");
    let mut ready = Vec::new();
    for (index, slot) in guard.iter_mut().enumerate() {
        if handled[index] {
            continue;
        }
        if let Some(result) = slot.take() {
            ready.push((index, result));
        }
    }
    ready
}

#[cfg(test)]
mod damage_clip_tests {
    use super::damage_clip;

    #[test]
    fn clip_is_the_device_intersection_or_absent_when_unbounded() {
        let tile = [0., 0., 512., 512.];
        assert_eq!(
            damage_clip(tile, 1., &[[10., 20., 30., 40.]]),
            Some((10, 20, 30, 40))
        );
        assert_eq!(damage_clip(tile, 1., &[[0., 0., 512., 512.]]), None);
        assert_eq!(damage_clip(tile, 1., &[[0., 0., f64::NAN, 4.]]), None);
        let next = [512., 0., 512., 512.];
        assert_eq!(
            damage_clip(next, 1., &[[500., 4., 40., 10.]]),
            Some((0, 4, 28, 10))
        );
        assert_eq!(
            damage_clip([0., 0., 256., 256.], 2., &[[1.25, 2.5, 3.5, 1.25]]),
            Some((2, 5, 8, 3))
        );
    }
}

#[cfg(test)]
mod assemble_tiles_tests {
    use super::{
        SnappedSpan, TILE_SIZE, assemble_tiles, blit_snapped, fill_snapped, spans_overlap,
    };
    use crate::fidelity::RasterProfile;
    use crate::renderer::{RenderOptions, View};

    fn options(width: u32, height: u32, view: View) -> RenderOptions {
        RenderOptions {
            page_id: "p".into(),
            width,
            height,
            view,
            transparent: false,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        }
    }

    /// Deterministic tile bytes: every pixel carries its own tile address and
    /// local coordinates, so a misplaced copy or a stale pixel is visible.
    fn tile_bytes(address: [i32; 2]) -> Vec<u8> {
        let side = TILE_SIZE as usize;
        let mut bytes = vec![0u8; side * side * 4];
        for row in 0..side {
            for column in 0..side {
                let at = (row * side + column) * 4;
                bytes[at] = address[0] as u8;
                bytes[at + 1] = address[1] as u8;
                bytes[at + 2] = column as u8;
                bytes[at + 3] = row as u8;
            }
        }
        bytes
    }

    fn world(address: [i32; 2], scale: f64) -> [f64; 4] {
        let side = f64::from(TILE_SIZE) / scale;
        [
            address[0] as f64 * side,
            address[1] as f64 * side,
            side,
            side,
        ]
    }

    /// The one-pass fill must equal the in-order blit byte for byte whenever
    /// the tile spans are disjoint — that is every real residency set.
    #[test]
    fn single_pass_fill_matches_the_in_order_blit() {
        let owned: Vec<([i32; 2], Vec<u8>)> = [[0, 0], [1, 0], [0, 1], [1, 1], [2, 1], [-1, 0]]
            .into_iter()
            .map(|address| (address, tile_bytes(address)))
            .collect();
        for (width, height, view_x, view_y) in [
            (960u32, 540u32, 0., 0.),
            (960, 540, -520., -12.),
            (700, 300, -48., -20.),
            (1300, 900, -24., -12.),
        ] {
            let options = options(
                width,
                height,
                View {
                    x: view_x,
                    y: view_y,
                    zoom: 1.,
                },
            );
            let tiles = owned
                .iter()
                .map(|(address, bytes)| (world(*address, 1.), bytes.as_slice()));
            let produced = assemble_tiles(tiles, 1., &options);
            let spans: Vec<SnappedSpan<'_>> = owned
                .iter()
                .filter_map(|(address, bytes)| {
                    let dx = (world(*address, 1.)[0] + view_x).round() as i64;
                    let dy = (world(*address, 1.)[1] + view_y).round() as i64;
                    let (w, h) = (i64::from(width), i64::from(height));
                    let side = i64::from(TILE_SIZE);
                    if dx >= w || dy >= h || dx + side <= 0 || dy + side <= 0 {
                        return None;
                    }
                    let (x0, y0) = (dx.max(0), dy.max(0));
                    let (x1, y1) = ((dx + side).min(w), (dy + side).min(h));
                    (x0 < x1 && y0 < y1).then_some(SnappedSpan {
                        dx,
                        dy,
                        x0,
                        x1,
                        y0,
                        y1,
                        bytes: bytes.as_slice(),
                    })
                })
                .collect();
            assert!(
                !spans_overlap(&spans),
                "{width}x{height} spans must be disjoint"
            );
            let reference = blit_snapped(&spans, i64::from(width), i64::from(height));
            assert_eq!(
                produced.len(),
                reference.len(),
                "{width}x{height} frame size"
            );
            assert!(
                produced == reference,
                "{width}x{height} must match the blit bytes"
            );
            assert!(produced == fill_snapped(&spans, i64::from(width), i64::from(height)));
        }
    }

    /// A viewport the tiles do not cover keeps its transparent gap.
    #[test]
    fn uncovered_columns_stay_zero() {
        let bytes = tile_bytes([0, 0]);
        let options = options(
            600,
            600,
            View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
        );
        let produced = assemble_tiles(
            std::iter::once(([0., 0., 512., 512.], bytes.as_slice())),
            1.,
            &options,
        );
        assert_eq!(produced.len(), 600 * 600 * 4);
        // Columns 512..600 of every row are outside the tile.
        for row in 0..600usize {
            let at = (row * 600 + 512) * 4;
            assert_eq!(&produced[at..at + 4], &[0u8, 0, 0, 0], "row {row}");
        }
        // The tile's own span is intact.
        assert_eq!(&produced[0..4], &[0u8, 0, 0, 0]);
        assert_eq!(
            &produced[(511 * 600 + 511) * 4..][..4],
            &[0, 0, 255u8, 255u8]
        );
    }

    /// Overlapping inputs keep the later tile on top, as the in-order blit
    /// always did.
    #[test]
    fn overlapping_spans_keep_the_later_paint() {
        let first = tile_bytes([1, 1]);
        let second = tile_bytes([2, 2]);
        let options = options(
            512,
            512,
            View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
        );
        let produced = assemble_tiles(
            [
                ([0., 0., 512., 512.], first.as_slice()),
                ([100., 100., 512., 512.], second.as_slice()),
            ]
            .into_iter(),
            1.,
            &options,
        );
        assert_eq!(
            &produced[0..4],
            &[1u8, 1, 0, 0],
            "the first tile still paints"
        );
        let at = (300 * 512 + 300) * 4;
        assert_eq!(
            &produced[at..at + 4],
            &[2, 2, 200u8, 200u8],
            "the second tile wins inside the overlap"
        );
    }

    #[test]
    fn cache_manager_fifo_eviction_and_revision_invalidation_keep_exact_accounting() {
        let mut manager = super::CacheManager::new(12);
        manager.zoom_level_for_shared_cache = Some(1.0);
        for i in 0..5i32 {
            let key = ([i, 0], if i < 2 { 1 } else { 2 });
            manager
                .zoom_independent
                .insert(key, std::sync::Arc::new(vec![i as u8; 4]));
            manager.insertion_order.push_back(key);
            manager.stored_bytes += 4;
        }
        manager.evict_to_budget();
        assert_eq!(manager.entry_count(), 3);
        assert_eq!(manager.stored_bytes(), 12);
        assert!(manager.lookup([0, 0], 1, 1.0).is_none());
        assert!(manager.lookup([1, 0], 1, 1.0).is_none());
        assert!(manager.lookup([2, 0], 2, 1.0).is_some());
        assert!(manager.lookup([4, 0], 2, 1.0).is_some());

        // Add one older revision entry and invalidate < 2.
        let stale_key = ([9, 0], 1);
        manager
            .zoom_independent
            .insert(stale_key, std::sync::Arc::new(vec![9u8; 4]));
        manager.insertion_order.push_back(stale_key);
        manager.stored_bytes += 4;
        manager.invalidate_for_revision(2);
        assert_eq!(manager.entry_count(), 3);
        assert_eq!(manager.stored_bytes(), 12);
        assert!(manager.lookup([9, 0], 1, 1.0).is_none());
        assert!(manager.lookup([3, 0], 2, 1.0).is_some());
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod nested_tile_tests {
    use super::{
        RenderFeatureFlags, TILE_SIZE, TileRasterSource, TileRasterizer, TileRequest,
        TiledRenderer, tile_serial_scanlines_for,
    };
    use crate::blend::Pixel;
    use crate::renderer::{RenderOptions, View};
    use crate::scanline_parallel::{ForceSerial, map_rows};
    use std::collections::BTreeMap;
    use std::sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    };

    #[test]
    fn serial_scanline_policy_defaults_on_for_tile_batches_and_keeps_opt_out() {
        assert!(tile_serial_scanlines_for(None, None));
        assert!(tile_serial_scanlines_for(Some("0"), None));
        assert!(tile_serial_scanlines_for(Some("1"), None));
        assert!(tile_serial_scanlines_for(Some("1"), Some("1")));
        assert!(!tile_serial_scanlines_for(None, Some("1")));
        assert!(!tile_serial_scanlines_for(Some("0"), Some("1")));
        assert!(tile_serial_scanlines_for(None, Some("0")));
    }

    struct TileSource {
        collector: Arc<Mutex<BTreeMap<[i32; 2], Vec<u8>>>>,
        helper_rows: Arc<AtomicUsize>,
        revision: u64,
    }

    struct TileWorker {
        collector: Arc<Mutex<BTreeMap<[i32; 2], Vec<u8>>>>,
        helper_rows: Arc<AtomicUsize>,
    }

    fn rasterize_tile_bytes(
        request: &TileRequest,
        helper_rows: &AtomicUsize,
        collector: &Mutex<BTreeMap<[i32; 2], Vec<u8>>>,
    ) -> Result<Vec<u8>, String> {
        let side = TILE_SIZE as usize;
        let caller = std::thread::current().id();
        let address = request.address;
        let mut pixels = vec![Pixel([0.; 4]); side * side];
        map_rows(&mut pixels, side, |y, row| {
            if std::thread::current().id() != caller {
                helper_rows.fetch_add(1, Ordering::Relaxed);
            }
            for (x, pixel) in row.iter_mut().enumerate() {
                let a = ((address[0].rem_euclid(7) * 31 + (x as i32 % 13)) as f32) / 255.;
                let b = ((address[1].rem_euclid(5) * 17 + (y as i32 % 11)) as f32) / 255.;
                *pixel = Pixel([a, b, 0.25, 1.]);
            }
            Ok::<(), String>(())
        })?;
        let mut bytes = Vec::with_capacity(side * side * 4);
        for pixel in pixels {
            bytes.extend_from_slice(&[
                (pixel.0[0] * 255.) as u8,
                (pixel.0[1] * 255.) as u8,
                (pixel.0[2] * 255.) as u8,
                (pixel.0[3] * 255.) as u8,
            ]);
        }
        collector.lock().unwrap().insert(address, bytes.clone());
        Ok(bytes)
    }

    impl TileRasterizer for TileWorker {
        fn rasterize_tile(&mut self, request: &TileRequest) -> Result<Vec<u8>, String> {
            rasterize_tile_bytes(request, &self.helper_rows, &self.collector)
        }
    }

    impl TileRasterizer for TileSource {
        fn rasterize_tile(&mut self, request: &TileRequest) -> Result<Vec<u8>, String> {
            rasterize_tile_bytes(request, &self.helper_rows, &self.collector)
        }
    }

    impl TileRasterSource for TileSource {
        fn content_revision(&self) -> u64 {
            self.revision
        }

        fn prepare(&mut self, _options: &RenderOptions) -> Result<(), String> {
            Ok(())
        }

        fn spawn_worker(&self) -> Option<Box<dyn TileRasterizer + Send>> {
            Some(Box::new(TileWorker {
                collector: Arc::clone(&self.collector),
                helper_rows: Arc::clone(&self.helper_rows),
            }))
        }
    }

    fn options() -> RenderOptions {
        RenderOptions {
            page_id: "p".into(),
            width: 1024,
            height: 512,
            view: View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: false,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: crate::fidelity::RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        }
    }

    #[test]
    fn parallel_tile_workers_keep_nested_scanlines_inline_and_match_serial_bytes() {
        let render = |flags: RenderFeatureFlags| {
            let collector = Arc::new(Mutex::new(BTreeMap::new()));
            let helper_rows = Arc::new(AtomicUsize::new(0));
            let mut renderer = TiledRenderer::new(flags);
            let level = renderer
                .ensure_level(1.0, &crate::render_instruction::ColorSpaceId::of(&None))
                .unwrap();
            let options = options();
            let requests: Vec<TileRequest> = [[0, 0], [1, 0]]
                .into_iter()
                .map(|address| TileRequest {
                    level,
                    address,
                    world: [
                        address[0] as f64 * f64::from(TILE_SIZE),
                        address[1] as f64 * f64::from(TILE_SIZE),
                        f64::from(TILE_SIZE),
                        f64::from(TILE_SIZE),
                    ],
                    options: options.clone(),
                    pixel_count: (TILE_SIZE as u64) * (TILE_SIZE as u64),
                    clip: None,
                    band: false,
                })
                .collect();
            let mut source = TileSource {
                collector: Arc::clone(&collector),
                helper_rows: Arc::clone(&helper_rows),
                revision: 1,
            };
            renderer
                .rasterise_requests(&mut source, level, 1, requests)
                .unwrap();
            let bytes = collector.lock().unwrap().clone();
            (bytes, helper_rows.load(Ordering::Relaxed))
        };
        let parallel = render(RenderFeatureFlags {
            rasterize_concurrently: true,
            single_threaded_content_rendering: false,
            worker_limit: Some(2),
        });
        let serial = {
            let _serial = ForceSerial::new();
            render(RenderFeatureFlags {
                rasterize_concurrently: true,
                single_threaded_content_rendering: true,
                worker_limit: Some(1),
            })
        };
        assert_eq!(parallel.0.len(), 2);
        assert_eq!(parallel.0, serial.0);
        let serial_default = tile_serial_scanlines_for(
            std::env::var("CORE_TILE_SERIAL_SCANLINES").ok().as_deref(),
            std::env::var("CORE_TILE_PARALLEL_SCANLINES")
                .ok()
                .as_deref(),
        );
        if serial_default {
            assert_eq!(
                parallel.1, 0,
                "tile workers must not fan out into the scanline pool by default"
            );
            assert_eq!(serial.1, 0);
        }
    }
}
