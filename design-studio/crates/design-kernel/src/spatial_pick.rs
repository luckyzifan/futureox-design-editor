//! Persistent `SceneHotSoA` + `TwoLevelLbvh` spatial picking & zero-copy
//! linear-memory bounds index usable from both native Rust and WebAssembly
//! (`WasmSpatialIndex`).
//!
//! - Broad phase uses conservative outward-rounded `TwoLevelLbvh` (`AVX2`/
//!   `NEON`/`wasm32::simd128` 4-wide AABB culling) so nodes with unknown optical
//!   support are never dropped.
//! - Narrow phase walks surviving candidates in strict reverse painter order
//!   (topmost first) and runs exact `hit_test_device` geometry checks.
//! - Root drags update TLAS offsets without rebuilding child BLAS trees.
//!   A materialized bounds view also follows the translated cluster.

use crate::font::Fonts;
use crate::math::{Point, Transform};
use crate::scene::Document;
use futureox_design_model::scene_hot_soa::{
    ArtboardClusterBlas, NodeId, TwoLevelLbvh, f64_to_f32_ceil_exact as up,
    f64_to_f32_floor_exact as down, node_hot_flags,
};
use std::cell::OnceCell;
use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpatialPickError {
    PageNotFound,
    InvalidQuery,
    IndexBuildFailed,
    UnknownRoot,
    StaleDocument,
    HitTestFailed(String),
}

impl fmt::Display for SpatialPickError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PageNotFound => write!(f, "Page not found in document"),
            Self::InvalidQuery => write!(f, "Invalid spatial query coordinates"),
            Self::IndexBuildFailed => write!(f, "Unable to construct spatial picking index"),
            Self::StaleDocument => write!(f, "Spatial index belongs to another document"),
            Self::UnknownRoot => write!(f, "Unknown page-root artboard identifier"),
            Self::HitTestFailed(msg) => write!(f, "Geometry narrow-phase hit test failed: {msg}"),
        }
    }
}

impl std::error::Error for SpatialPickError {}

/// The same TLAS builder serves snapshot queries and the renderer. Borrow
/// the original document for narrow-phase lookups so an edit cannot
/// silently invalidate the geometry. The WASM wrapper only exposes indices.
pub struct SpatialPickIndex<'doc> {
    source: Option<&'doc Document>,
    tlas: TwoLevelLbvh,
    // Dense ID -> (cluster index, row). The SoA already owns world matrices.
    locations: Vec<(u32, u32)>,
    packed_bounds: OnceCell<Vec<f32>>,
}

fn write_bounds(bounds: &mut [f32], cluster: &ArtboardClusterBlas) {
    let [dx, dy] = cluster.translation;
    let soa = &cluster.soa;
    for (i, id) in soa.node_ids.iter().enumerate() {
        if soa.flags_kind[i] & (node_hot_flags::VISIBLE | node_hot_flags::UNKNOWN_BOUNDS)
            != node_hot_flags::VISIBLE
        {
            continue;
        }
        let base = id.0 as usize * 4;
        // Always rebase on the outward-rounded source columns. Repeated
        // subpixel translations must not accumulate rounded f32 deltas.
        bounds[base..base + 4].copy_from_slice(&[
            down(f64::from(soa.min_x[i]) + dx),
            down(f64::from(soa.min_y[i]) + dy),
            up(f64::from(soa.max_x[i]) + dx),
            up(f64::from(soa.max_y[i]) + dy),
        ]);
    }
}

impl<'doc> SpatialPickIndex<'doc> {
    pub fn build(
        doc: &'doc Document,
        page_id: &str,
        fonts: &Fonts,
    ) -> Result<Self, SpatialPickError> {
        if !doc.pages.iter().any(|p| p.id == page_id) {
            return Err(SpatialPickError::PageNotFound);
        }
        // The free-standing API accepts a raw Document, unlike Engine.
        // Validate parent uniqueness and acyclicity before walking it.
        doc.validate()
            .map_err(|_| SpatialPickError::IndexBuildFailed)?;
        let tlas = crate::build_page_two_level_lbvh_from_document(doc, page_id, fonts, None)
            .map_err(|_| SpatialPickError::IndexBuildFailed)?;
        Ok(Self::from_tlas(tlas, Some(doc)))
    }

    pub(crate) fn from_tlas(tlas: TwoLevelLbvh, source: Option<&'doc Document>) -> Self {
        let mut locations = vec![(u32::MAX, u32::MAX); tlas.interner.len()];
        for (i, cluster) in tlas.clusters().iter().enumerate() {
            for (j, id) in cluster.soa.node_ids.iter().enumerate() {
                locations[id.0 as usize] = (i as u32, j as u32);
            }
        }
        Self {
            source,
            tlas,
            locations,
            packed_bounds: OnceCell::new(),
        }
    }

    fn location(&self, slot: u32) -> Option<(&ArtboardClusterBlas, usize)> {
        let &(cluster, row) = self.locations.get(slot as usize)?;
        Some((self.tlas.clusters().get(cluster as usize)?, row as usize))
    }

    fn transform(&self, slot: u32) -> Result<Transform, SpatialPickError> {
        let (cluster, row) = self
            .location(slot)
            .ok_or(SpatialPickError::IndexBuildFailed)?;
        let mut world = cluster.soa.world_affine[row];
        world[4] += cluster.translation[0];
        world[5] += cluster.translation[1];
        Ok(Transform(world))
    }

    #[inline]
    pub fn node_count(&self) -> usize {
        self.tlas.interner.len()
    }

    #[inline]
    pub fn node_id_at(&self, slot: u32) -> Option<&str> {
        self.tlas.interner.resolve(NodeId(slot))
    }

    #[inline]
    pub fn packed_bounds(&self) -> &[f32] {
        self.packed_bounds.get_or_init(|| {
            let mut bounds = vec![f32::NAN; 4 * self.node_count()];
            for cluster in self.tlas.clusters() {
                write_bounds(&mut bounds, cluster);
            }
            bounds
        })
    }

    /// Return painter-ordered dense `u32` node slots intersecting closed world
    /// rectangle `[min_x, min_y, max_x, max_y]`.
    pub fn query_visible_slots(&self, world_rect: [f64; 4]) -> Result<Vec<u32>, SpatialPickError> {
        if world_rect.iter().any(|v| !v.is_finite())
            || world_rect[0] > world_rect[2]
            || world_rect[1] > world_rect[3]
        {
            return Err(SpatialPickError::InvalidQuery);
        }
        Ok(self
            .tlas
            .query_painter_ordered(world_rect)
            .into_iter()
            .map(|nid| nid.0)
            .collect())
    }

    /// Broad-phase SIMD point picking candidates within `radius` around `(x, y)`
    /// in ascending painter order.
    pub fn query_point_slots(
        &self,
        world_x: f64,
        world_y: f64,
        radius: f64,
    ) -> Result<Vec<u32>, SpatialPickError> {
        if !world_x.is_finite() || !world_y.is_finite() || !radius.is_finite() || radius < 0.0 {
            return Err(SpatialPickError::InvalidQuery);
        }
        self.query_visible_slots([
            world_x - radius,
            world_y - radius,
            world_x + radius,
            world_y + radius,
        ])
    }

    /// Geometric broad and narrow phases in reverse painter order. This
    /// helper is not an alpha-mask or editor selection policy. The caller
    /// must retain the same document snapshot for the duration of a drag.
    pub fn hit_test_point_topmost(
        &self,
        doc: &Document,
        world_x: f64,
        world_y: f64,
        tolerance: f64,
    ) -> Result<Option<String>, SpatialPickError> {
        if !self.source.is_some_and(|source| std::ptr::eq(source, doc)) {
            return Err(SpatialPickError::StaleDocument);
        }
        let candidates = self.query_point_slots(world_x, world_y, tolerance)?;
        let point = Point::new(world_x, world_y);
        for slot in candidates.into_iter().rev() {
            let id = self
                .node_id_at(slot)
                .ok_or(SpatialPickError::IndexBuildFailed)?;
            let node = doc.nodes.get(id).ok_or(SpatialPickError::StaleDocument)?;
            let world_tf = self.transform(slot)?;
            if crate::hit_test_device(node, point, world_tf, tolerance)
                .map_err(SpatialPickError::HitTestFailed)?
            {
                let (cluster, row) = self
                    .location(slot)
                    .ok_or(SpatialPickError::IndexBuildFailed)?;
                let mut ancestor = cluster.soa.parent[row];
                let mut clipped = false;
                while ancestor.is_some() {
                    let (cluster, row) = self
                        .location(ancestor.0)
                        .ok_or(SpatialPickError::IndexBuildFailed)?;
                    if cluster.soa.flags_kind[row] & node_hot_flags::CLIP != 0 {
                        let key = self
                            .node_id_at(ancestor.0)
                            .ok_or(SpatialPickError::IndexBuildFailed)?;
                        let parent = doc.nodes.get(key).ok_or(SpatialPickError::StaleDocument)?;
                        if !crate::hit_test_fill_device(parent, point, self.transform(ancestor.0)?)
                            .map_err(SpatialPickError::HitTestFailed)?
                        {
                            clipped = true;
                            break;
                        }
                    }
                    ancestor = cluster.soa.parent[row];
                }
                if !clipped {
                    return Ok(Some(id.to_owned()));
                }
            }
        }
        Ok(None)
    }

    /// A root translation takes constant time until a caller requests a
    /// live bounds view. Once exported, update just that cluster's columns
    /// in place so previously published WASM pointers remain valid.
    pub fn translate_root(
        &mut self,
        root_id: &str,
        dx: f64,
        dy: f64,
    ) -> Result<bool, SpatialPickError> {
        if !dx.is_finite() || !dy.is_finite() {
            return Err(SpatialPickError::InvalidQuery);
        }
        let id = self
            .tlas
            .interner
            .lookup_id(root_id)
            .ok_or(SpatialPickError::UnknownRoot)?;
        let (cluster_id, _) = self.locations[id.0 as usize];
        let cluster = self
            .tlas
            .clusters()
            .get(cluster_id as usize)
            .ok_or(SpatialPickError::UnknownRoot)?;
        if cluster.root_id != id {
            return Err(SpatialPickError::UnknownRoot);
        }
        self.tlas
            .translate_cluster(id, dx, dy)
            .map_err(|_| SpatialPickError::InvalidQuery)?;
        if let Some(bounds) = self.packed_bounds.get_mut() {
            write_bounds(bounds, &self.tlas.clusters()[cluster_id as usize]);
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn spatial_pick_index_matches_exhaustive_topmost_hit_test_and_refits_o1_on_root_drag() {
        let mut nodes = serde_json::Map::new();
        let mut page_children = Vec::new();
        for board in 0..10 {
            let board_id = format!("board-{board}");
            let mut kids = Vec::new();
            for item in 0..100 {
                let id = format!("n-{board}-{item}");
                kids.push(json!(id));
                nodes.insert(
                    id.clone(),
                    json!({
                        "id": id,
                        "kind": "rectangle",
                        "name": id,
                        "width": 30.0,
                        "height": 20.0,
                        "transform": [1, 0, 0, 1, (item % 10) as f64 * 40.0, (item / 10) as f64 * 30.0],
                        "fills": [{"kind": "solid", "color": "#3366cc"}]
                    }),
                );
            }
            page_children.push(json!(board_id));
            nodes.insert(
                board_id.clone(),
                json!({
                    "id": board_id,
                    "kind": "frame",
                    "name": board_id,
                    "width": 420.0,
                    "height": 320.0,
                    "transform": [1, 0, 0, 1, board as f64 * 1000.0, 0.0],
                    "children": kids,
                    "fills": [{"kind": "solid", "color": "#ffffff"}]
                }),
            );
        }
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 38,
            "id": "spatial-pick-test",
            "name": "Spatial Pick",
            "pages": [{"id": "p1", "name": "P1", "background": "#ffffff", "children": page_children}],
            "nodes": nodes
        }))
        .unwrap();

        let fonts = Fonts::new();
        let mut index = SpatialPickIndex::build(&doc, "p1", &fonts).unwrap();
        assert_eq!(index.node_count(), 1010);
        assert_eq!(index.packed_bounds().len(), 1010 * 4);

        // Point inside n-0-12: board-0 at (0,0), item 12 at x=(2*40)=80..110, y=(1*30)=30..50.
        let hit = index.hit_test_point_topmost(&doc, 95.0, 40.0, 1.0).unwrap();
        assert_eq!(hit.as_deref(), Some("n-0-12"));

        // Point inside board-5 empty gutter hits board-5 frame itself.
        let board_hit = index
            .hit_test_point_topmost(&doc, 5035.0, 10.0, 0.5)
            .unwrap();
        assert_eq!(board_hit.as_deref(), Some("board-5"));

        // Point outside all artboards misses cleanly.
        assert_eq!(
            index
                .hit_test_point_topmost(&doc, -50.0, -50.0, 1.0)
                .unwrap(),
            None
        );

        let other = doc.clone();
        assert_eq!(
            index.hit_test_point_topmost(&other, 95.0, 40.0, 1.0),
            Err(SpatialPickError::StaleDocument)
        );
        let packed_ptr = index.packed_bounds().as_ptr();
        let initial = index.packed_bounds().to_vec();
        for _ in 0..32 {
            assert!(index.translate_root("board-0", 0.125, -0.0625).unwrap());
        }
        assert_eq!(index.packed_bounds().as_ptr(), packed_ptr);
        assert_eq!(index.packed_bounds()[0], down(f64::from(initial[0]) + 4.0));
        assert_eq!(index.packed_bounds()[1], down(f64::from(initial[1]) - 2.0));
        assert_eq!(index.packed_bounds()[2], up(f64::from(initial[2]) + 4.0));
        assert_eq!(index.packed_bounds()[3], up(f64::from(initial[3]) - 2.0));
        assert!(index.translate_root("board-0", -4., 2.).unwrap());
        assert_eq!(index.packed_bounds(), initial);
        assert_eq!(
            index.translate_root("n-0-12", 1., 2.),
            Err(SpatialPickError::UnknownRoot)
        );
        assert_eq!(
            index.translate_root("board-0", f64::NAN, 0.),
            Err(SpatialPickError::InvalidQuery)
        );
        assert_eq!(index.packed_bounds(), initial);

        // Refit the same BLAS. A materialized bounds view also follows the board.
        assert!(index.translate_root("board-0", 20_000.0, 500.0).unwrap());
        assert_eq!(
            index.hit_test_point_topmost(&doc, 95.0, 40.0, 1.0).unwrap(),
            None
        );
        assert_eq!(
            index
                .hit_test_point_topmost(&doc, 20_095.0, 540.0, 1.0)
                .unwrap()
                .as_deref(),
            Some("n-0-12")
        );
    }
}
