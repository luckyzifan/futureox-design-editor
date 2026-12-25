//! Persistent `SceneHotSoA` + `TwoLevelLbvh` spatial picking & zero-copy
//! linear-memory bounds index usable from both native Rust and WebAssembly
//! (`WasmSpatialIndex`).
//!
//! - Broad phase uses conservative outward-rounded `TwoLevelLbvh` (`AVX2`/
//!   `NEON`/`wasm32::simd128` 4-wide AABB culling) so nodes with unknown optical
//!   support are never dropped.
//! - Narrow phase walks surviving candidates in strict reverse painter order
//!   (topmost first) and runs exact `hit_test_device` geometry checks.
//! - Rigid root-artboard drags update TLAS cluster offsets in `O(1)` via
//!   `translate_root` without rebuilding child BLAS trees.

use crate::font::Fonts;
use crate::math::{Point, Transform};
use crate::scene::Document;
use crate::world_support::WorldSupport;
use futureox_design_model::scene_hot_soa::{
    ArtboardClusterBlas, FlatLbvh, HotNodeInput, NodeId, NodeInterner, SceneHotSoA, TwoLevelLbvh,
    node_hot_flags,
};
use std::collections::{HashMap, HashSet};
use std::fmt;

const SPATIAL_SUPPORT_BUDGET: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpatialPickError {
    PageNotFound,
    InvalidQuery,
    IndexBuildFailed,
    UnknownRoot,
    HitTestFailed(String),
}

impl fmt::Display for SpatialPickError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PageNotFound => write!(f, "Page not found in document"),
            Self::InvalidQuery => write!(f, "Invalid spatial query coordinates"),
            Self::IndexBuildFailed => write!(f, "Unable to construct spatial picking index"),
            Self::UnknownRoot => write!(f, "Unknown page-root artboard identifier"),
            Self::HitTestFailed(msg) => write!(f, "Geometry narrow-phase hit test failed: {msg}"),
        }
    }
}

impl std::error::Error for SpatialPickError {}

/// Packed per-slot metadata enabling zero-copy linear-memory bounds export and
/// exact narrow-phase world-transform evaluation.
pub struct SpatialPickIndex {
    tlas: TwoLevelLbvh,
    root_ids: HashMap<String, NodeId>,
    root_slot_ranges: HashMap<NodeId, (usize, usize)>,
    world_transforms: Vec<Transform>,
    /// Flat `[min_x, min_y, max_x, max_y]` per `NodeId` slot (`len == node_count * 4`),
    /// readable directly from JS as a zero-copy `Float32Array` view over WASM memory.
    packed_bounds: Vec<f32>,
}

impl SpatialPickIndex {
    pub fn build(doc: &Document, page_id: &str, fonts: &Fonts) -> Result<Self, SpatialPickError> {
        let page = doc
            .pages
            .iter()
            .find(|p| p.id == page_id)
            .ok_or(SpatialPickError::PageNotFound)?;
        let support = WorldSupport::build(doc, &page.children, fonts, SPATIAL_SUPPORT_BUDGET)
            .map_err(|_| SpatialPickError::IndexBuildFailed)?
            .unwrap_or_else(WorldSupport::disabled);

        let mut interner = NodeInterner::with_capacity(doc.nodes.len().max(16));
        let mut clusters = Vec::with_capacity(page.children.len());
        let mut root_ids = HashMap::with_capacity(page.children.len());
        let mut root_slot_ranges = HashMap::with_capacity(page.children.len());
        let mut world_transforms = Vec::with_capacity(doc.nodes.len().max(16));
        let mut packed_bounds = Vec::with_capacity(doc.nodes.len().max(16) * 4);
        let mut painter_rank = 0u32;
        let identity = Transform::default();

        for root_name in &page.children {
            let Some(root_node) = doc.nodes.get(root_name) else {
                continue;
            };
            if !root_node.visible {
                continue;
            }
            let root_id = interner
                .intern(root_name)
                .map_err(|_| SpatialPickError::IndexBuildFailed)?;
            root_ids.insert(root_name.clone(), root_id);
            let range_start = world_transforms.len();

            let mut soa = SceneHotSoA::with_capacity(root_node.children.len() + 1);
            let mut env = [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ];
            let mut has_unknown = false;
            let mut visited = HashSet::new();
            let mut stack: Vec<(&str, NodeId, Transform)> =
                vec![(root_name.as_str(), NodeId::NONE, identity)];

            while let Some((name, parent_id, parent_world)) = stack.pop() {
                if !visited.insert(name) {
                    continue;
                }
                let Some(node) = doc.nodes.get(name) else {
                    continue;
                };
                if !node.visible {
                    continue;
                }
                let nid = interner
                    .intern(name)
                    .map_err(|_| SpatialPickError::IndexBuildFailed)?;
                let world_affine = parent_world.concat(node.transform);
                let world_bounds = match support.paint_bounds(name, identity) {
                    Some(Some(b)) if b.iter().all(|v| v.is_finite()) => {
                        env[0] = env[0].min(b[0]);
                        env[1] = env[1].min(b[1]);
                        env[2] = env[2].max(b[2]);
                        env[3] = env[3].max(b[3]);
                        Some(b)
                    }
                    Some(None) => {
                        // Still track exact transform/empty bounds so `nid.0` stays 1:1 indexed.
                        ensure_slot(&mut world_transforms, &mut packed_bounds, nid.0 as usize);
                        world_transforms[nid.0 as usize] = world_affine;
                        continue;
                    }
                    _ => {
                        has_unknown = true;
                        None
                    }
                };
                let mut flags = node_hot_flags::VISIBLE;
                if node.clip {
                    flags |= node_hot_flags::CLIP;
                }
                if node.mask {
                    flags |= node_hot_flags::MASK;
                }
                if world_bounds.is_none() {
                    flags |= node_hot_flags::UNKNOWN_BOUNDS;
                }
                let slot_idx = nid.0 as usize;
                ensure_slot(&mut world_transforms, &mut packed_bounds, slot_idx);
                world_transforms[slot_idx] = world_affine;
                if let Some(b) = world_bounds {
                    let base = slot_idx * 4;
                    packed_bounds[base] = b[0] as f32;
                    packed_bounds[base + 1] = b[1] as f32;
                    packed_bounds[base + 2] = b[2] as f32;
                    packed_bounds[base + 3] = b[3] as f32;
                }
                let rank = painter_rank;
                painter_rank = painter_rank.saturating_add(1);
                soa.push(HotNodeInput {
                    id: nid,
                    parent: parent_id,
                    first_child: NodeId::NONE,
                    next_sibling: NodeId::NONE,
                    painter_rank: rank,
                    flags_kind: flags,
                    optical_halo: 0.0,
                    world_bounds,
                    world_affine: world_affine.0,
                });
                for child_name in node.children.iter().rev() {
                    stack.push((child_name.as_str(), nid, world_affine));
                }
            }
            let range_end = world_transforms.len();
            root_slot_ranges.insert(root_id, (range_start, range_end));
            if soa.is_empty() {
                continue;
            }
            let local_envelope =
                (!has_unknown && env[0].is_finite() && env[2].is_finite()).then_some(env);
            let blas = FlatLbvh::build(&soa);
            clusters.push(ArtboardClusterBlas {
                root_id,
                translation: [0.0, 0.0],
                local_envelope,
                soa,
                blas,
            });
        }

        Ok(Self {
            tlas: TwoLevelLbvh::new(interner, clusters),
            root_ids,
            root_slot_ranges,
            world_transforms,
            packed_bounds,
        })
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
        &self.packed_bounds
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

    /// Two-stage picking: `O(log N)` SIMD LBVH broad phase followed by exact
    /// geometry narrow phase (`hit_test_device`) in reverse painter order
    /// (topmost visible layer first).
    pub fn hit_test_point_topmost(
        &self,
        doc: &Document,
        world_x: f64,
        world_y: f64,
        tolerance: f64,
    ) -> Result<Option<String>, SpatialPickError> {
        let candidates = self.query_point_slots(world_x, world_y, tolerance)?;
        let point = Point::new(world_x, world_y);
        for slot in candidates.into_iter().rev() {
            let Some(id) = self.node_id_at(slot) else {
                continue;
            };
            let Some(node) = doc.nodes.get(id) else {
                continue;
            };
            let Some(&world_tf) = self.world_transforms.get(slot as usize) else {
                continue;
            };
            if crate::hit_test_device(node, point, world_tf, tolerance)
                .map_err(SpatialPickError::HitTestFailed)?
            {
                return Ok(Some(id.to_owned()));
            }
        }
        Ok(None)
    }

    /// `O(1)` rigid TLAS translation for a dragged page-root artboard/group.
    pub fn translate_root(
        &mut self,
        root_id: &str,
        dx: f64,
        dy: f64,
    ) -> Result<bool, SpatialPickError> {
        if !dx.is_finite() || !dy.is_finite() {
            return Err(SpatialPickError::InvalidQuery);
        }
        let Some(&nid) = self.root_ids.get(root_id) else {
            return Err(SpatialPickError::UnknownRoot);
        };
        if self.tlas.translate_cluster(nid, dx, dy).is_err() {
            return Ok(false);
        }
        if let Some(&(start, end)) = self.root_slot_ranges.get(&nid) {
            let fx = dx as f32;
            let fy = dy as f32;
            for slot in start..end {
                self.world_transforms[slot].0[4] += dx;
                self.world_transforms[slot].0[5] += dy;
                let base = slot * 4;
                if self.packed_bounds[base].is_finite() {
                    self.packed_bounds[base] += fx;
                    self.packed_bounds[base + 1] += fy;
                    self.packed_bounds[base + 2] += fx;
                    self.packed_bounds[base + 3] += fy;
                }
            }
        }
        Ok(true)
    }
}

fn ensure_slot(transforms: &mut Vec<Transform>, bounds: &mut Vec<f32>, slot: usize) {
    if transforms.len() <= slot {
        transforms.resize(slot + 1, Transform::default());
        bounds.resize((slot + 1) * 4, f32::NAN);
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

        // O(1) rigid drag of board-0 by (+20000, +500): old spot misses, new spot hits n-0-12!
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
