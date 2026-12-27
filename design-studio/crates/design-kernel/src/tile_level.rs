//! Per-scale tile residency — the mip level that owns rendered content.
//!
//! Sketch's `MSTileMipLevel` is one scale bucket of `MSTile`s plus its
//! *own* dirty region:
//! `enqueueRenderableTilesForVisibleRect:` queues only visible tiles that are
//! missing or dirty, `countExistingTilesForVisibleRect:` reports coverage,
//! `subtractDirtyRect:` retires damage after an upload, `findWritableTileAt:`
//! reuses a resident tile instead of allocating, and a colour-space mismatch
//! (`isCurrentColorSpaceEqualTo:`) drops the whole level with
//! `clearBeforeUpload` set for its rebuild.
//!
//! Tile addresses reuse [`crate::tile_stack::raster_addresses`]: world
//! multiples of [`crate::tile_stack::TILE_SIZE`] at the level's fixed scale,
//! so a pan re-identifies resident tiles and only newly exposed ones render.

use crate::raster_surface::RasterSurface;
use crate::render_instruction::ColorSpaceId;
use crate::tile_stack::raster_addresses;
use std::collections::{HashMap, HashSet};

/// Upper bound on addresses one level may hold before it evicts the least
/// recently observed tile — the tile-budget honesty rule shared with the
/// dirty-region derivation.
pub const LEVEL_TILE_LIMIT: usize = 512;

/// One resident tile: its world-anchored address, the surface holding its
/// pixels, the content revision the pixels were rasterised from, and the
/// observation stamp driving eviction.
#[derive(Clone)]
pub struct TileEntry {
    pub address: [i32; 2],
    pub surface: RasterSurface,
    pub content_revision: u64,
    observed: u64,
    committed: u64,
}

/// Dirty damage in device pixels at this level's scale, stored as a small
/// rect list — the dump shows a plain `dirtyRegion` with
/// `subtractDirtyRect:`, and damage lists here are short (one per edit or
/// reveal).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DirtyRects {
    rects: Vec<(i64, i64, i64, i64)>,
}

impl DirtyRects {
    pub fn is_empty(&self) -> bool {
        self.rects.is_empty()
    }

    pub fn rects(&self) -> &[(i64, i64, i64, i64)] {
        &self.rects
    }

    pub fn clear(&mut self) {
        self.rects.clear();
    }

    /// Add a device-pixel rectangle, collapsing containment duplicates.
    pub fn add(&mut self, rect: (i64, i64, i64, i64)) {
        if rect.2 <= 0 || rect.3 <= 0 {
            return;
        }
        let rect = (
            rect.0,
            rect.1,
            rect.0.saturating_add(rect.2).saturating_sub(rect.0),
            rect.1.saturating_add(rect.3).saturating_sub(rect.1),
        );
        if rect.2 <= 0 || rect.3 <= 0 {
            return;
        }
        if self.rects.iter().any(|r| covers(*r, rect)) {
            return;
        }
        self.rects.retain(|r| !covers(rect, *r));
        self.rects.push(rect);
    }

    /// `subtractDirtyRect:` — retire the intersection with one uploaded
    /// rectangle, splitting what remains into up to four pieces.
    pub fn subtract(&mut self, hole: (i64, i64, i64, i64)) {
        if hole.2 <= 0 || hole.3 <= 0 {
            return;
        }
        let mut next = Vec::with_capacity(self.rects.len());
        for rect in self.rects.drain(..) {
            subtract_rect(rect, hole, &mut next);
        }
        self.rects = next;
    }

    /// Bounding union of the damage, for diagnostics.
    pub fn union_device_rects(&self) -> Option<(i64, i64, i64, i64)> {
        let first = *self.rects.first()?;
        let mut x0 = first.0;
        let mut y0 = first.1;
        let mut x1 = first.0.saturating_add(first.2);
        let mut y1 = first.1.saturating_add(first.3);
        for rect in &self.rects[1..] {
            x0 = x0.min(rect.0);
            y0 = y0.min(rect.1);
            x1 = x1.max(rect.0.saturating_add(rect.2));
            y1 = y1.max(rect.1.saturating_add(rect.3));
        }
        Some((x0, y0, x1.saturating_sub(x0), y1.saturating_sub(y0)))
    }
}

fn covers(outer: (i64, i64, i64, i64), inner: (i64, i64, i64, i64)) -> bool {
    outer.0 <= inner.0
        && outer.1 <= inner.1
        && outer.0.saturating_add(outer.2) >= inner.0.saturating_add(inner.2)
        && outer.1.saturating_add(outer.3) >= inner.1.saturating_add(inner.3)
}

/// Subtract `hole` from `rect`, appending the remainder pieces.
fn subtract_rect(
    rect: (i64, i64, i64, i64),
    hole: (i64, i64, i64, i64),
    out: &mut Vec<(i64, i64, i64, i64)>,
) {
    let rect_right = rect.0.saturating_add(rect.2);
    let rect_bottom = rect.1.saturating_add(rect.3);
    let hole_right = hole.0.saturating_add(hole.2);
    let hole_bottom = hole.1.saturating_add(hole.3);
    let left = hole.0.max(rect.0);
    let top = hole.1.max(rect.1);
    let right = hole_right.min(rect_right);
    let bottom = hole_bottom.min(rect_bottom);
    if left >= right || top >= bottom {
        out.push(rect);
        return;
    }
    // Top band, bottom band, then left/right bands of the middle stripe.
    if rect.1 < top {
        out.push((rect.0, rect.1, rect.2, top.saturating_sub(rect.1)));
    }
    if bottom < rect_bottom {
        out.push((rect.0, bottom, rect.2, rect_bottom.saturating_sub(bottom)));
    }
    if rect.0 < left {
        out.push((
            rect.0,
            top,
            left.saturating_sub(rect.0),
            bottom.saturating_sub(top),
        ));
    }
    if right < rect_right {
        out.push((
            right,
            top,
            rect_right.saturating_sub(right),
            bottom.saturating_sub(top),
        ));
    }
}

/// One scale bucket of resident tiles. All geometry is world→device at the
/// level's fixed `scale`; the live camera only chooses *which* level owns
/// content and how the compositor resamples it.
pub struct TileMipLevel {
    scale: f64,
    tiles: HashMap<[i32; 2], TileEntry>,
    dirty: DirtyRects,
    /// `clearBeforeUpload`: the next upload must clear before drawing, set
    /// when residency was dropped for a colour-space change.
    clear_before_upload: bool,
    color_space: Option<ColorSpaceId>,
    /// Monotonic stamps: `epoch` bumps on observation, `sequence` on commit.
    /// Eviction orders by (observed, committed) so both orders are
    /// deterministic across runs.
    epoch: u64,
    sequence: u64,
}

impl TileMipLevel {
    pub fn try_new(scale: f64) -> Result<Self, String> {
        let side = f64::from(crate::tile_stack::TILE_SIZE) / scale;
        if !scale.is_finite() || scale <= 0.0 || !side.is_finite() || side <= 0.0 {
            return Err("Invalid tile mip scale".into());
        }
        Ok(Self::new(scale))
    }

    pub fn new(scale: f64) -> Self {
        TileMipLevel {
            scale,
            tiles: HashMap::new(),
            dirty: DirtyRects::default(),
            clear_before_upload: false,
            color_space: None,
            epoch: 0,
            sequence: 0,
        }
    }

    fn has_valid_scale(&self) -> bool {
        if !self.scale.is_finite() || self.scale <= 0.0 {
            return false;
        }
        let tile = f64::from(crate::tile_stack::TILE_SIZE) / self.scale;
        tile.is_finite() && tile > 0.0
    }

    pub fn scale(&self) -> f64 {
        self.scale
    }

    pub fn tile_count(&self) -> usize {
        self.tiles.len()
    }

    pub fn dirty_region(&self) -> &DirtyRects {
        &self.dirty
    }

    pub fn clear_before_upload(&self) -> bool {
        self.clear_before_upload
    }

    pub fn tile(&self, address: &[i32; 2]) -> Option<&TileEntry> {
        self.tiles.get(address)
    }

    pub fn tiles(&self) -> impl Iterator<Item = &TileEntry> {
        self.tiles.values()
    }

    /// `isCurrentColorSpaceEqualTo:` — `false` means every tile is invalid.
    pub fn is_current_color_space_equal_to(&self, id: &ColorSpaceId) -> bool {
        self.color_space.as_ref() == Some(id)
    }

    /// Adopt a colour space, dropping residency on a change and arming
    /// `clearBeforeUpload` — the sequence the dump shows around
    /// `setCurrentColorSpace:` + `setClearBeforeUpload:`.
    pub fn set_current_color_space(&mut self, id: ColorSpaceId) {
        if self.color_space.as_ref() != Some(&id) {
            self.tiles.clear();
            self.dirty.clear();
            self.clear_before_upload = true;
            self.color_space = Some(id);
        }
    }

    /// World rectangle covered by a tile address at this level's scale.
    pub fn tile_world_rect(&self, address: [i32; 2]) -> [f64; 4] {
        if !self.has_valid_scale() {
            return [0., 0., 0., 0.];
        }
        let tile = f64::from(crate::tile_stack::TILE_SIZE) / self.scale;
        let x = address[0] as f64 * tile;
        let y = address[1] as f64 * tile;
        if !x.is_finite() || !y.is_finite() {
            return [0., 0., 0., 0.];
        }
        [x, y, tile, tile]
    }

    /// Device-pixel rectangle of a tile at this level's scale.
    fn tile_device_rect(&self, address: [i32; 2]) -> (i64, i64, i64, i64) {
        let side = i64::from(crate::tile_stack::TILE_SIZE);
        (
            i64::from(address[0]) * side,
            i64::from(address[1]) * side,
            side,
            side,
        )
    }

    /// Addresses covering a world viewport at this level's scale
    /// (`raster_addresses`, world-anchored so pans re-identify tiles).
    pub fn addresses_for_world(&self, world: [f64; 4]) -> Result<Vec<[i32; 2]>, String> {
        if !self.has_valid_scale() {
            return Err("Invalid tile mip scale".into());
        }
        raster_addresses(world, self.scale, LEVEL_TILE_LIMIT, [0., 0.])
    }

    /// The level device rectangle `world` covers, rounded outwards to whole
    /// device pixels. `None` when it cannot be bounded (the caller must then
    /// treat every tile as touched).
    fn world_device_rect(&self, world: [f64; 4]) -> Option<(i64, i64, i64, i64)> {
        if !self.has_valid_scale() {
            return None;
        }
        let values = [
            (world[0] * self.scale).floor(),
            (world[1] * self.scale).floor(),
            ((world[0] + world[2]) * self.scale).ceil(),
            ((world[1] + world[3]) * self.scale).ceil(),
        ];
        if values
            .iter()
            .any(|value| !value.is_finite() || value.abs() > 1e15)
        {
            return None;
        }
        let (x0, y0, x1, y1) = (
            values[0] as i64,
            values[1] as i64,
            values[2] as i64,
            values[3] as i64,
        );
        (x1 >= x0 && y1 >= y0).then_some((x0, y0, x1 - x0, y1 - y0))
    }

    /// Mark a world rectangle dirty at this level.
    pub fn mark_dirty_world(&mut self, world: [f64; 4]) -> Result<(), String> {
        for address in self.addresses_for_world(world)? {
            let device = self.tile_device_rect(address);
            self.dirty.add(device);
        }
        Ok(())
    }

    /// `enqueueRenderableTilesForVisibleRect:` — visible tiles that are
    /// missing, stale by revision, or carry any unfinished pixels. Whole-tile
    /// consumers require every visible tile to be complete.
    pub fn enqueue_renderable_tiles_for_visible_rect(
        &mut self,
        world: [f64; 4],
        content_revision: u64,
    ) -> Result<Vec<[i32; 2]>, String> {
        let addresses = self.addresses_for_world(world)?;
        Ok(self.enqueue_renderable_tiles_at(world, &addresses, content_revision, false))
    }

    /// Enqueue over addresses the caller already resolved for `world`.
    pub(crate) fn enqueue_renderable_tiles_at(
        &mut self,
        world: [f64; 4],
        addresses: &[[i32; 2]],
        content_revision: u64,
        band_only: bool,
    ) -> Vec<[i32; 2]> {
        self.epoch = self.epoch.wrapping_add(1);
        let visible = band_only.then(|| self.world_device_rect(world)).flatten();
        let mut renderable = Vec::new();
        for address in addresses.iter().copied() {
            let missing_or_stale = self
                .tiles
                .get(&address)
                .is_none_or(|entry| entry.content_revision < content_revision);
            let needs = missing_or_stale
                || if band_only {
                    self.dirty_touches(address, visible)
                } else {
                    self.dirty_covers(address)
                };
            if let Some(entry) = self.tiles.get_mut(&address) {
                entry.observed = self.epoch;
            }
            if needs {
                renderable.push(address);
            }
        }
        renderable
    }

    /// True when unfinished damage covers a pixel the visible rectangle shows.
    fn dirty_touches(&self, address: [i32; 2], visible: Option<(i64, i64, i64, i64)>) -> bool {
        let device = self.tile_device_rect(address);
        match visible {
            None => self.dirty_covers(address),
            Some(rect) => match intersect(rect, device) {
                Some(shown) => self
                    .dirty
                    .rects()
                    .iter()
                    .any(|rect| intersect(*rect, shown).is_some()),
                None => false,
            },
        }
    }

    /// Bounding rectangle of the tile's unfinished pixels that the given
    /// device rectangle shows, in tile-local device coordinates. `None` means
    /// the visible part of the tile is complete. A tile can carry unfinished
    /// pixels both beside and below the visible strip; unioning all of them
    /// first would widen a band paint to the whole visible span on every pan
    /// step. Intersecting each dirty rectangle with the visible rectangle
    /// keeps the painted band limited to the pixels this frame actually
    /// reveals while the offscreen remainder stays dirty.
    pub fn unfinished_region_within(
        &self,
        address: &[i32; 2],
        visible: (i64, i64, i64, i64),
    ) -> Option<(u32, u32, u32, u32)> {
        let tile = self.tile_device_rect(*address);
        let shown = intersect(visible, tile)?;
        let mut bounds: Option<(i64, i64, i64, i64)> = None;
        for rect in self.dirty.rects() {
            let Some(hit) = intersect(*rect, shown) else {
                continue;
            };
            bounds = Some(match bounds {
                Some(previous) => union(previous, hit),
                None => hit,
            });
        }
        let bounds = bounds?;
        Some((
            (bounds.0 - tile.0) as u32,
            (bounds.1 - tile.1) as u32,
            bounds.2 as u32,
            bounds.3 as u32,
        ))
    }

    /// Bounding rectangle of the tile's unfinished pixels, in tile-local
    /// device coordinates. `None` means every pixel of the tile is valid.
    pub fn unfinished_region(&self, address: &[i32; 2]) -> Option<(u32, u32, u32, u32)> {
        self.unfinished_region_within(address, self.tile_device_rect(*address))
    }

    /// True when no unfinished pixel remains in the tile: its surface can be
    /// shared, cached or uploaded as complete content at its revision.
    pub fn tile_is_complete(&self, address: &[i32; 2]) -> bool {
        let device = self.tile_device_rect(*address);
        !self
            .dirty
            .rects()
            .iter()
            .any(|rect| intersect(*rect, device).is_some())
    }

    fn dirty_covers(&self, address: [i32; 2]) -> bool {
        let device = self.tile_device_rect(address);
        self.dirty.rects().iter().any(|r| intersects(*r, device))
    }

    /// Tile addresses that already carry unfinished damage. A later edit must
    /// repaint those tiles whole: their saved pixels are not a base for a
    /// smaller clip.
    pub fn dirty_tile_addresses(&self) -> HashSet<[i32; 2]> {
        let mut addresses = HashSet::new();
        let side = i64::from(crate::tile_stack::TILE_SIZE);
        for rect in self.dirty.rects() {
            if rect.2 <= 0 || rect.3 <= 0 {
                continue;
            }
            let x0 = rect.0.div_euclid(side);
            let y0 = rect.1.div_euclid(side);
            let x1 = rect
                .0
                .saturating_add(rect.2)
                .saturating_sub(1)
                .div_euclid(side);
            let y1 = rect
                .1
                .saturating_add(rect.3)
                .saturating_sub(1)
                .div_euclid(side);
            for y in y0..=y1 {
                let Ok(ty) = i32::try_from(y) else { continue };
                for x in x0..=x1 {
                    let Ok(tx) = i32::try_from(x) else { continue };
                    addresses.insert([tx, ty]);
                }
            }
        }
        addresses
    }

    /// Count visible addresses already holding complete content at (at least)
    /// `content_revision`.
    pub(crate) fn count_existing_tiles_for_addresses(
        &self,
        addresses: &[[i32; 2]],
        content_revision: u64,
    ) -> usize {
        addresses
            .iter()
            .filter(|address| {
                self.tiles
                    .get(*address)
                    .is_some_and(|t| t.content_revision >= content_revision)
                    && self.tile_is_complete(address)
            })
            .count()
    }

    /// `countExistingTilesForVisibleRect:` — how many visible addresses
    /// already hold content at (at least) `content_revision`.
    pub fn count_existing_tiles_for_visible_rect(
        &self,
        world: [f64; 4],
        content_revision: u64,
    ) -> Result<usize, String> {
        let addresses = self.addresses_for_world(world)?;
        Ok(self.count_existing_tiles_for_addresses(&addresses, content_revision))
    }

    /// `findWritableTileAt:` — a resident tile whose pixels are about to be
    /// fully replaced, so its surface can be reused rather than re-vended.
    pub fn find_writable_tile_at(&mut self, address: [i32; 2]) -> Option<RasterSurface> {
        self.tiles.remove(&address).map(|entry| entry.surface)
    }

    /// Store a freshly rasterised tile and `subtractDirtyRect:` its extent.
    /// Ignores stale commits that would regress a resident tile to an older revision.
    pub fn commit_tile(
        &mut self,
        address: [i32; 2],
        surface: RasterSurface,
        content_revision: u64,
    ) {
        if self
            .tiles
            .get(&address)
            .is_some_and(|entry| content_revision < entry.content_revision)
        {
            return;
        }
        let device = self.tile_device_rect(address);
        self.insert_tile(address, surface, content_revision);
        self.dirty.subtract(device);
        self.clear_before_upload = false;
    }

    /// Store one rasterised *region* of a tile. Pixels inside `region`
    /// (tile-local device coordinates) are now valid at `content_revision`;
    /// every other pixel keeps its previous meaning — valid when the tile was
    /// resident, unfinished otherwise.
    pub fn commit_painted_region(
        &mut self,
        address: [i32; 2],
        fresh: Option<RasterSurface>,
        content_revision: u64,
        region: (u32, u32, u32, u32),
        bytes: &[u8],
        bytes_per_row: usize,
    ) -> Result<(), String> {
        let tile = self.tile_device_rect(address);
        let local = (
            i64::from(region.0),
            i64::from(region.1),
            i64::from(region.2),
            i64::from(region.3),
        );
        if local.2 <= 0
            || local.3 <= 0
            || local.0 < 0
            || local.1 < 0
            || local.0 + local.2 > tile.2
            || local.1 + local.3 > tile.3
        {
            return Err(format!(
                "Tile {address:?} paint region {local:?} leaves the tile"
            ));
        }
        let painted = (tile.0 + local.0, tile.1 + local.1, local.2, local.3);
        let whole_tile = local.0 == 0 && local.1 == 0 && local.2 >= tile.2 && local.3 >= tile.3;
        if self.tiles.contains_key(&address) {
            let revision = self.tiles[&address].content_revision;
            if content_revision < revision {
                return Err(format!(
                    "Tile {address:?} already has newer content {revision} and cannot regress to {content_revision}"
                ));
            }
            if !whole_tile && revision < content_revision {
                return Err(format!(
                    "Tile {address:?} had stale content {revision} and cannot take a partial paint for {content_revision}"
                ));
            }
            let entry = self.tiles.get_mut(&address).expect("checked resident");
            entry.surface.replace_region(
                (region.0 as i32, region.1 as i32, region.2, region.3),
                bytes,
                bytes_per_row,
            )?;
            entry.content_revision = content_revision;
            entry.observed = self.epoch;
            self.sequence = self.sequence.wrapping_add(1);
            entry.committed = self.sequence;
        } else {
            let mut surface = fresh
                .ok_or_else(|| format!("Tile {address:?} has no surface for its painted region"))?;
            surface.replace_region(
                (region.0 as i32, region.1 as i32, region.2, region.3),
                bytes,
                bytes_per_row,
            )?;
            if !whole_tile {
                self.dirty.add(tile);
            }
            self.insert_tile(address, surface, content_revision);
        }
        self.dirty.subtract(painted);
        self.clear_before_upload = false;
        Ok(())
    }

    fn insert_tile(&mut self, address: [i32; 2], surface: RasterSurface, content_revision: u64) {
        if self.tiles.len() >= LEVEL_TILE_LIMIT && !self.tiles.contains_key(&address) {
            // Evict the least recently observed tile to stay in budget;
            // (observed, committed) ordering keeps eviction deterministic.
            if let Some(oldest) = self
                .tiles
                .iter()
                .min_by_key(|(_, entry)| (entry.observed, entry.committed, entry.address))
                .map(|(address, _)| *address)
            {
                self.tiles.remove(&oldest);
                self.dirty.subtract(self.tile_device_rect(oldest));
            }
        }
        self.sequence += 1;
        let sequence = self.sequence;
        self.tiles.insert(
            address,
            TileEntry {
                address,
                surface,
                content_revision,
                observed: self.epoch,
                committed: sequence,
            },
        );
    }

    /// `removeAllTilesAndClearDirtyRegion`.
    pub fn remove_all_tiles_and_clear_dirty_region(&mut self) {
        self.tiles.clear();
        self.dirty.clear();
    }

    /// Retire tiles below `revision` from residency (an edit invalidates
    /// their content without enqueueing anything yet). Their unfinished
    /// bookkeeping retires with them: a missing tile is repainted whole.
    pub fn retire_tiles_below(&mut self, revision: u64) {
        let stale: Vec<[i32; 2]> = self
            .tiles
            .iter()
            .filter(|(_, entry)| entry.content_revision < revision)
            .map(|(address, _)| *address)
            .collect();
        for address in stale {
            self.tiles.remove(&address);
            self.dirty.subtract(self.tile_device_rect(address));
        }
    }

    /// Restamp tiles that provably kept their pixels: when a damage list
    /// covers an edit, every tile outside it is unchanged and adopts the new
    /// content revision without re-rasterising — the "few renders" half of
    /// the dirty-region contract. An empty damage list restamps everything.
    /// Only tiles already at the immediately preceding revision advance:
    /// a scale that was inactive during an earlier edit still holds older
    /// pixels even if that edit's damage did not overlap this tile, so it
    /// must stay stale and repaint when its level is next rendered.
    pub fn restamp_outside_damage(
        &mut self,
        damage: &[crate::render_instruction::WorldRect],
        revision: u64,
    ) {
        let Some(previous) = revision.checked_sub(1) else {
            return;
        };
        if !self.has_valid_scale() {
            return;
        }
        let tile_world_side = f64::from(crate::tile_stack::TILE_SIZE) / self.scale;
        if !tile_world_side.is_finite() || tile_world_side <= 0.0 {
            return;
        }
        // Fail closed: any non-finite, negative-extent, or overflowing damage
        // rect conservatively treats every tile as damaged.
        if damage.iter().any(|rect| {
            !rect.iter().all(|v| v.is_finite())
                || rect[2] < 0.0
                || rect[3] < 0.0
                || !(rect[0] + rect[2]).is_finite()
                || !(rect[1] + rect[3]).is_finite()
        }) {
            return;
        }
        for entry in self.tiles.values_mut() {
            if entry.content_revision != previous {
                continue;
            }
            let (x, y) = (
                entry.address[0] as f64 * tile_world_side,
                entry.address[1] as f64 * tile_world_side,
            );
            let x1 = x + tile_world_side;
            let y1 = y + tile_world_side;
            if ![x, y, x1, y1].iter().all(|v| v.is_finite()) {
                continue;
            }
            let touched = damage.iter().any(|rect| {
                rect[2] > 0.0
                    && rect[3] > 0.0
                    && rect[0] < x1
                    && x < rect[0] + rect[2]
                    && rect[1] < y1
                    && y < rect[1] + rect[3]
            });
            if !touched {
                entry.content_revision = revision;
            }
        }
    }

    /// Addresses of resident tiles — deterministic order for callers that
    /// walk residency (tests, cache seeding, compositor upload loops).
    pub fn resident_addresses(&self) -> Vec<[i32; 2]> {
        let mut addresses: Vec<[i32; 2]> = self.tiles.keys().copied().collect();
        addresses.sort_unstable();
        addresses
    }
}

fn intersects(a: (i64, i64, i64, i64), b: (i64, i64, i64, i64)) -> bool {
    a.0 < b.0.saturating_add(b.2)
        && b.0 < a.0.saturating_add(a.2)
        && a.1 < b.1.saturating_add(b.3)
        && b.1 < a.1.saturating_add(a.3)
}

fn intersect(a: (i64, i64, i64, i64), b: (i64, i64, i64, i64)) -> Option<(i64, i64, i64, i64)> {
    let x0 = a.0.max(b.0);
    let y0 = a.1.max(b.1);
    let x1 = a.0.saturating_add(a.2).min(b.0.saturating_add(b.2));
    let y1 = a.1.saturating_add(a.3).min(b.1.saturating_add(b.3));
    (x1 > x0 && y1 > y0).then_some((x0, y0, x1.saturating_sub(x0), y1.saturating_sub(y0)))
}

fn union(a: (i64, i64, i64, i64), b: (i64, i64, i64, i64)) -> (i64, i64, i64, i64) {
    let x0 = a.0.min(b.0);
    let y0 = a.1.min(b.1);
    let x1 = a.0.saturating_add(a.2).max(b.0.saturating_add(b.2));
    let y1 = a.1.saturating_add(a.3).max(b.1.saturating_add(b.3));
    (x0, y0, x1.saturating_sub(x0), y1.saturating_sub(y0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn level() -> TileMipLevel {
        TileMipLevel::new(1.)
    }

    fn surface(tag: u8) -> RasterSurface {
        let mut surface = RasterSurface::new(512, 512);
        surface
            .replace_region((0, 0, 512, 512), &vec![tag; 512 * 512 * 4], 512 * 4)
            .expect("full tile region");
        surface
    }

    #[test]
    fn unfinished_region_within_clamps_the_band_to_visible_dirty_pixels() {
        let mut level = level();
        // Tile [-1, 1] starts at device (-512, 512). Paint its top-right 8 px
        // strip over the 88 visible rows; the rest of the tile stays dirty.
        level
            .commit_painted_region(
                [-1, 1],
                Some(surface(0)),
                1,
                (504, 0, 8, 88),
                &vec![0u8; 8 * 88 * 4],
                8 * 4,
            )
            .expect("partial paint");
        // The whole-tile bounding box includes the offscreen left and bottom
        // remainders, so it spans the complete tile.
        let all = level.unfinished_region(&[-1, 1]).expect("unfinished");
        assert_eq!((all.0, all.1, all.2, all.3), (0, 0, 512, 512));
        // At view.x = 16 the visible part is tile-local x 496..512, y 0..88.
        // Only the still-dirty 8 px at its left edge needs repainting.
        let visible = (-16, 0, 1024, 600);
        let within = level
            .unfinished_region_within(&[-1, 1], visible)
            .expect("visible unfinished");
        assert_eq!((within.0, within.1, within.2, within.3), (496, 0, 8, 88));
        // A visible rectangle that no longer touches dirty pixels reports none.
        assert_eq!(
            level.unfinished_region_within(&[-1, 1], (24, 0, 1024, 600)),
            None
        );
    }

    #[test]
    fn enqueue_reports_missing_and_dirty_tiles_only() {
        let mut level = level();
        level.commit_tile([0, 0], surface(1), 5);
        level.commit_tile([1, 0], surface(2), 5);
        let queue = level
            .enqueue_renderable_tiles_for_visible_rect([0., 0., 1024., 1024.], 5)
            .expect("visible rect");
        assert_eq!(queue, vec![[0, 1], [1, 1]], "resident tiles are skipped");
        // A dirty rect over tile [0,0] re-queues exactly that tile.
        level.mark_dirty_world([0., 0., 512., 512.]).expect("dirty");
        let queue = level
            .enqueue_renderable_tiles_for_visible_rect([0., 0., 512., 512.], 5)
            .expect("visible rect");
        assert_eq!(queue, vec![[0, 0]]);
        // A content revision bump re-queues every visible stale tile.
        let queue = level
            .enqueue_renderable_tiles_for_visible_rect([0., 0., 512., 512.], 6)
            .expect("visible rect");
        assert_eq!(queue, vec![[0, 0]]);
        level.commit_tile([0, 0], surface(3), 6);
        assert_eq!(
            level
                .count_existing_tiles_for_visible_rect([0., 0., 512., 512.], 6)
                .expect("count"),
            1
        );
    }

    #[test]
    fn pan_reuses_resident_tiles() {
        let mut level = level();
        for address in [[0, 0], [1, 0], [2, 0]] {
            level.commit_tile(address, surface(7), 1);
        }
        // Panning right by one tile width: only the newly exposed column
        // queues; the two still-visible resident tiles are reused.
        let queue = level
            .enqueue_renderable_tiles_for_visible_rect([512., 0., 1024., 512.], 1)
            .expect("visible rect");
        assert!(queue.is_empty(), "fully covered pan reuses everything");
        let queue = level
            .enqueue_renderable_tiles_for_visible_rect([1024., 0., 1024., 512.], 1)
            .expect("visible rect");
        assert_eq!(queue, vec![[3, 0]], "only the exposed column renders");
    }

    #[test]
    fn subtract_dirty_rect_splits_remainders() {
        let mut dirty = DirtyRects::default();
        dirty.add((0, 0, 100, 100));
        dirty.subtract((25, 25, 50, 50));
        assert_eq!(dirty.rects().len(), 4);
        let union = dirty.union_device_rects().expect("non-empty");
        assert_eq!((union.0, union.1, union.2, union.3), (0, 0, 100, 100));
        dirty.subtract((0, 0, 100, 100));
        assert!(dirty.is_empty());
        // Containment and duplicates collapse.
        dirty.add((0, 0, 10, 10));
        dirty.add((2, 2, 4, 4));
        assert_eq!(dirty.rects().len(), 1);
    }

    #[test]
    fn color_space_change_drops_residency_and_arms_clear() {
        let mut level = level();
        let id = ColorSpaceId::of(&None);
        level.set_current_color_space(id.clone());
        level.commit_tile([0, 0], surface(1), 1);
        assert!(!level.clear_before_upload());
        let other = ColorSpaceId::of(&Some(crate::color::ColorSettings::default()));
        assert!(!level.is_current_color_space_equal_to(&other));
        level.set_current_color_space(other);
        assert_eq!(level.tile_count(), 0);
        assert!(level.clear_before_upload());
    }

    #[test]
    fn find_writable_tile_returns_resident_surface() {
        let mut level = level();
        level.commit_tile([4, 4], surface(9), 2);
        assert!(level.find_writable_tile_at([4, 4]).is_some());
        assert_eq!(level.tile_count(), 0);
        assert!(level.find_writable_tile_at([5, 5]).is_none());
    }

    #[test]
    fn residency_is_budget_bounded() {
        let mut level = level();
        for column in 0..(LEVEL_TILE_LIMIT as i32 + 16) {
            level.commit_tile([column, 0], surface(1), 1);
        }
        assert_eq!(level.tile_count(), LEVEL_TILE_LIMIT);
        // The oldest tiles were evicted; the newest column is resident.
        assert!(level.tile(&[LEVEL_TILE_LIMIT as i32 + 15, 0]).is_some());
        assert!(level.tile(&[0, 0]).is_none());
    }

    #[test]
    fn panning_over_an_old_tile_refreshes_its_eviction_priority() {
        let mut level = level();
        for column in 0..LEVEL_TILE_LIMIT as i32 {
            level.commit_tile([column, 0], RasterSurface::new(1, 1), 1);
        }
        let queue = level
            .enqueue_renderable_tiles_for_visible_rect([0., 0., 512., 512.], 1)
            .unwrap();
        assert!(queue.is_empty());
        level.commit_tile([LEVEL_TILE_LIMIT as i32, 0], RasterSurface::new(1, 1), 1);
        assert_eq!(level.tile_count(), LEVEL_TILE_LIMIT);
        assert!(level.tile(&[0, 0]).is_some());
        assert!(level.tile(&[1, 0]).is_none());
    }

    #[test]
    fn restamp_only_advances_consecutive_unmodified_tiles() {
        let mut level = level();
        level.commit_tile([0, 0], surface(1), 1);
        level.commit_tile([1, 0], surface(1), 1);
        // Revision gap: neither tile may claim it saw the skipped edit.
        level.restamp_outside_damage(&[[0., 0., 256., 512.]], 3);
        assert_eq!(level.tile(&[0, 0]).unwrap().content_revision, 1);
        assert_eq!(level.tile(&[1, 0]).unwrap().content_revision, 1);
        // Consecutive revision: only the clean tile advances.
        level.restamp_outside_damage(&[[0., 0., 256., 512.]], 2);
        assert_eq!(level.tile(&[0, 0]).unwrap().content_revision, 1);
        assert_eq!(level.tile(&[1, 0]).unwrap().content_revision, 2);
    }

    #[test]
    fn retire_tiles_below_drops_stale_content() {
        let mut level = level();
        level.commit_tile([0, 0], surface(1), 1);
        level.commit_tile([1, 0], surface(1), 3);
        level.retire_tiles_below(2);
        assert_eq!(level.resident_addresses(), vec![[1, 0]]);
    }

    #[test]
    fn invalid_scale_and_non_finite_damage_fail_closed() {
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(TileMipLevel::try_new(bad).is_err());
            let mut lvl = TileMipLevel::new(bad);
            assert_eq!(lvl.tile_world_rect([0, 0]), [0.0; 4]);
            assert!(lvl.addresses_for_world([0., 0., 512., 512.]).is_err());
            lvl.commit_tile([0, 0], surface(1), 1);
            lvl.restamp_outside_damage(&[[0., 0., 10., 10.]], 2);
            assert_eq!(
                lvl.tile(&[0, 0]).unwrap().content_revision,
                1,
                "bad scale={bad} must not advance revision"
            );
        }

        // NaN damage rect must fail closed (treat all tiles as damaged).
        let mut lvl = TileMipLevel::try_new(1.0).unwrap();
        lvl.commit_tile([0, 0], surface(1), 1);
        lvl.commit_tile([1, 0], surface(1), 1);
        lvl.restamp_outside_damage(&[[f64::NAN, 0.0, 100.0, 100.0]], 2);
        assert_eq!(lvl.tile(&[0, 0]).unwrap().content_revision, 1);
        assert_eq!(lvl.tile(&[1, 0]).unwrap().content_revision, 1);
    }

    #[test]
    fn stale_revision_cannot_overwrite_newer_tile_and_partial_tiles_are_not_counted_complete() {
        let mut lvl = level();
        lvl.commit_tile([0, 0], surface(9), 5);
        // Late revision 3 partial paint must be rejected without mutating pixels or revision.
        let err = lvl.commit_painted_region(
            [0, 0],
            None,
            3,
            (0, 0, 8, 8),
            &vec![1u8; 8 * 8 * 4],
            8 * 4,
        );
        assert!(err.is_err());
        assert_eq!(lvl.tile(&[0, 0]).unwrap().content_revision, 5);
        assert_eq!(lvl.tile(&[0, 0]).unwrap().surface.bytes()[0], 9);

        // Late revision 3 whole-tile commit must not regress revision 5 either.
        lvl.commit_tile([0, 0], surface(2), 3);
        assert_eq!(lvl.tile(&[0, 0]).unwrap().content_revision, 5);
        assert_eq!(lvl.tile(&[0, 0]).unwrap().surface.bytes()[0], 9);

        // Partially painted tile [1, 0] must not be counted by count_existing_tiles_for_visible_rect.
        lvl.commit_painted_region(
            [1, 0],
            Some(surface(0)),
            5,
            (0, 0, 8, 8),
            &vec![7u8; 8 * 8 * 4],
            8 * 4,
        )
        .unwrap();
        assert!(!lvl.tile_is_complete(&[1, 0]));
        assert_eq!(
            lvl.count_existing_tiles_for_visible_rect([0., 0., 1024., 512.], 5)
                .unwrap(),
            1
        );
    }

    #[test]
    fn dirty_rects_handle_near_i64_max_coordinates_without_overflow() {
        let mut dirty = DirtyRects::default();
        dirty.add((i64::MAX - 10, 0, 100, 100));
        dirty.add((i64::MAX - 20, 0, 50, 100));
        let bounds = dirty.union_device_rects().expect("non-empty dirty union");
        assert_eq!(bounds, (i64::MAX - 20, 0, 20, 100));
        dirty.subtract((i64::MAX - 15, 0, 100, 100));
        let remaining = dirty.union_device_rects().expect("left sliver remains");
        assert_eq!(remaining, (i64::MAX - 20, 0, 5, 100));
    }
}
