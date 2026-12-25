//! Persistent, incrementally-refitted `SceneHotSoA` + `NodeId(u32)` + `TwoLevelLbvh`
//! spatial index wired into `Engine` for hardware-SIMD viewport queries and
//! broad-phase point hit-testing.
//!
//! Conservative exactness contract (`AGENTS.md` Rule 2):
//! - Bounds are projected from `WorldSupport`'s exact double-precision conservative
//!   world boxes using outward-rounded `f64 -> f32` lanes inside `SceneHotSoA`.
//! - Any node without a finite world box (masks, 3D projections, unbounded
//!   backdrops, or missing `WorldSupport` certificates) is stored with
//!   `world_bounds: None` and never culled.
//! - Rigid root-artboard translations update only the TLAS cluster offset in O(1)
//!   via `TwoLevelLbvh::translate_cluster` without rebuilding any child BLAS.

use crate::math::Transform;
use crate::renderer::Engine;
use crate::scene::Document;
use crate::world_support::WorldSupport;
use futureox_design_model::scene_hot_soa::{
    ArtboardClusterBlas, FlatLbvh, HotNodeInput, NodeId, NodeInterner, SceneHotSoA, TwoLevelLbvh,
    node_hot_flags,
};
use std::collections::{HashMap, HashSet};

pub(crate) struct EngineSpatialIndex {
    pub(crate) revision: u64,
    pub(crate) page_id: String,
    pub(crate) build_generation: u64,
    tlas: TwoLevelLbvh,
    root_ids: HashMap<String, NodeId>,
}

impl EngineSpatialIndex {
    pub(crate) fn build(
        doc: &Document,
        page_id: &str,
        support: &WorldSupport,
        revision: u64,
        build_generation: u64,
    ) -> Option<Self> {
        let page = doc.pages.iter().find(|p| p.id == page_id)?;
        let mut interner = NodeInterner::with_capacity(doc.nodes.len().max(16));
        let mut clusters = Vec::with_capacity(page.children.len());
        let mut root_ids = HashMap::with_capacity(page.children.len());
        let mut painter_rank = 0_u32;
        let identity = Transform::default();

        for root_name in &page.children {
            let Some(root_node) = doc.nodes.get(root_name) else {
                continue;
            };
            if !root_node.visible {
                continue;
            }
            let Ok(root_id) = interner.intern(root_name) else {
                return None;
            };
            root_ids.insert(root_name.clone(), root_id);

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
                let Ok(nid) = interner.intern(name) else {
                    return None;
                };
                let world_affine = parent_world.concat(node.transform);
                // `WorldSupport::paint_bounds(..., identity)` returns:
                // - `Some(Some([x0, y0, x1, y1]))`: finite conservative world box
                // - `Some(None)`: proven empty
                // - `None`: unknown optical support -> never cull!
                let world_bounds = match support.paint_bounds(name, identity) {
                    Some(Some(b)) if b.iter().all(|v| v.is_finite()) => {
                        env[0] = env[0].min(b[0]);
                        env[1] = env[1].min(b[1]);
                        env[2] = env[2].max(b[2]);
                        env[3] = env[3].max(b[3]);
                        Some(b)
                    }
                    Some(None) => continue,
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
                if !node.effects.is_empty() {
                    flags |= node_hot_flags::HAS_EFFECTS;
                }
                if world_bounds.is_none() {
                    flags |= node_hot_flags::UNKNOWN_BOUNDS;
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
                // Push children in reverse so pre-order DFS assigns ascending painter ranks.
                for child_name in node.children.iter().rev() {
                    stack.push((child_name.as_str(), nid, world_affine));
                }
            }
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

        Some(Self {
            revision,
            page_id: page_id.to_owned(),
            build_generation,
            tlas: TwoLevelLbvh::new(interner, clusters),
            root_ids,
        })
    }

    /// O(1) rigid TLAS cluster translation when `apply_interaction_transforms`
    /// translates only page-root artboards/groups by finite `(dx, dy)`.
    /// Returns `true` if all deltas were applied in-place without a rebuild.
    pub(crate) fn try_translate_roots(&mut self, deltas: &[(String, [f64; 2])]) -> bool {
        if deltas.is_empty() {
            return true;
        }
        for (id, [dx, dy]) in deltas {
            if !dx.is_finite() || !dy.is_finite() || !self.root_ids.contains_key(id) {
                return false;
            }
        }
        for (id, [dx, dy]) in deltas {
            let root_id = self.root_ids[id];
            if self.tlas.translate_cluster(root_id, *dx, *dy).is_err() {
                return false;
            }
        }
        true
    }

    pub(crate) fn query_painter_ordered_ids(&self, world_rect: [f64; 4]) -> Vec<String> {
        let interner = &self.tlas.interner;
        self.tlas
            .query_painter_ordered(world_rect)
            .into_iter()
            .filter_map(|nid| interner.resolve(nid).map(str::to_owned))
            .collect()
    }
}

pub(crate) fn update_after_pose(
    slot: &mut Option<EngineSpatialIndex>,
    previous_revision: u64,
    next_revision: u64,
    deltas: &[(String, [f64; 2])],
    affine: bool,
) {
    let Some(index) = slot.as_mut() else {
        return;
    };
    if index.revision != previous_revision || affine {
        *slot = None;
        return;
    }
    if index.try_translate_roots(deltas) {
        index.revision = next_revision;
    } else {
        *slot = None;
    }
}

impl Engine {
    /// Ensure a persistent `SceneHotSoA` + `TwoLevelLbvh` index is warm for
    /// `page_id` at the current geometry revision.
    pub(crate) fn ensure_spatial_index(
        &mut self,
        page_id: &str,
    ) -> Result<&EngineSpatialIndex, String> {
        self.resolve_layout()?;
        let revision = self.geo_revision;
        let ready = self
            .spatial_index
            .as_ref()
            .is_some_and(|idx| idx.revision == revision && idx.page_id == page_id);
        if !ready {
            let doc = self
                .doc
                .as_ref()
                .ok_or("Load document before spatial query")?;
            let page = doc
                .pages
                .iter()
                .find(|p| p.id == page_id)
                .ok_or("Unknown page for spatial query")?;
            let support = self
                .world_support
                .as_ref()
                .filter(|c| c.revision == revision && c.page == page_id)
                .map(|c| std::sync::Arc::clone(&c.index));
            let support = match support {
                Some(s) => s,
                None => {
                    let built = WorldSupport::build(
                        doc,
                        &page.children,
                        &self.fonts,
                        crate::world_support::DEFAULT_SPATIAL_BUDGET,
                    )?
                    .unwrap_or_else(WorldSupport::disabled);
                    std::sync::Arc::new(built)
                }
            };
            let next_gen = self
                .spatial_index
                .as_ref()
                .map_or(1, |prev| prev.build_generation.saturating_add(1));
            let built = EngineSpatialIndex::build(doc, page_id, &support, revision, next_gen)
                .ok_or("Unable to build persistent spatial index")?;
            self.spatial_index = Some(built);
        }
        Ok(self.spatial_index.as_ref().unwrap())
    }

    /// Query all visible painter-ordered node IDs intersecting closed world
    /// rectangle `[min_x, min_y, max_x, max_y]` via persistent `TwoLevelLbvh`.
    pub fn query_visible_nodes(
        &mut self,
        page_id: &str,
        world_rect: [f64; 4],
    ) -> Result<Vec<String>, String> {
        if world_rect.iter().any(|v| !v.is_finite())
            || world_rect[0] > world_rect[2]
            || world_rect[1] > world_rect[3]
        {
            return Err("Invalid spatial query rectangle".into());
        }
        let index = self.ensure_spatial_index(page_id)?;
        Ok(index.query_painter_ordered_ids(world_rect))
    }

    /// Broad-phase SIMD point hit-test candidates within `radius` around
    /// `(world_x, world_y)` in painter order.
    pub fn query_point_candidates(
        &mut self,
        page_id: &str,
        world_x: f64,
        world_y: f64,
        radius: f64,
    ) -> Result<Vec<String>, String> {
        if !world_x.is_finite() || !world_y.is_finite() || !radius.is_finite() || radius < 0.0 {
            return Err("Invalid spatial point query".into());
        }
        self.query_visible_nodes(
            page_id,
            [
                world_x - radius,
                world_y - radius,
                world_x + radius,
                world_y + radius,
            ],
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn engine_spatial_index_culls_offscreen_artboards_and_refits_o1_on_rigid_root_drag() {
        let mut nodes = serde_json::Map::new();
        let mut page_children = Vec::new();
        for board in 0..8 {
            let board_id = format!("board-{board}");
            let mut kids = Vec::new();
            for item in 0..32 {
                let id = format!("r-{board}-{item}");
                kids.push(json!(id));
                nodes.insert(
                    id.clone(),
                    json!({
                        "id": id,
                        "kind": "rectangle",
                        "name": id,
                        "width": 20.0,
                        "height": 20.0,
                        "transform": [1, 0, 0, 1, (item % 8) as f64 * 30.0, (item / 8) as f64 * 30.0],
                        "fills": [{"kind": "solid", "color": "#2468ce"}]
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
                    "width": 300.0,
                    "height": 200.0,
                    "transform": [1, 0, 0, 1, board as f64 * 1000.0, 0.0],
                    "children": kids,
                    "fills": [{"kind": "solid", "color": "#ffffff"}]
                }),
            );
        }
        let doc = json!({
            "schemaVersion": 38,
            "id": "spatial-lbvh-test",
            "name": "Spatial LBVH",
            "pages": [{"id": "p1", "name": "P1", "background": "#ffffff", "children": page_children}],
            "nodes": nodes
        });
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();

        let near_board_0 = engine
            .query_visible_nodes("p1", [-10.0, -10.0, 320.0, 220.0])
            .unwrap();
        assert!(near_board_0.contains(&"board-0".to_string()));
        assert!(near_board_0.contains(&"r-0-0".to_string()));
        assert!(!near_board_0.contains(&"board-4".to_string()));
        assert!(!near_board_0.contains(&"r-4-0".to_string()));
        let gen_before = engine.spatial_index.as_ref().unwrap().build_generation;

        // Rigid root drag of board-0 by (+5000, +300) refits TLAS in O(1) without rebuilding BLAS!
        let moved = Transform([1.0, 0.0, 0.0, 1.0, 5000.0, 300.0]);
        assert!(
            engine
                .apply_interaction_transforms(&[("board-0".into(), moved)].into())
                .unwrap()
        );
        let after_old_spot = engine
            .query_visible_nodes("p1", [-10.0, -10.0, 320.0, 220.0])
            .unwrap();
        assert!(!after_old_spot.contains(&"board-0".to_string()));
        assert!(!after_old_spot.contains(&"r-0-0".to_string()));

        let after_new_spot = engine
            .query_point_candidates("p1", 5005.0, 305.0, 2.0)
            .unwrap();
        assert!(after_new_spot.contains(&"board-0".to_string()));
        assert!(after_new_spot.contains(&"r-0-0".to_string()));
        assert_eq!(
            engine.spatial_index.as_ref().unwrap().build_generation,
            gen_before,
            "rigid root translation must refit TwoLevelLbvh TLAS in-place without rebuilding"
        );
    }
}
