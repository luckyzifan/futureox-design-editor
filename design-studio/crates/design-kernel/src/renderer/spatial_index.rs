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

use crate::renderer::Engine;
use futureox_design_model::scene_hot_soa::TwoLevelLbvh;

pub(crate) struct EngineSpatialIndex {
    revision: u64,
    page_id: String,
    quantized: bool,
    #[cfg(test)]
    build_generation: u64,
    tlas: TwoLevelLbvh,
}

impl EngineSpatialIndex {
    /// O(1) rigid TLAS cluster translation when `apply_interaction_transforms`
    /// translates only page-root artboards/groups by finite `(dx, dy)`.
    /// Returns `true` if all deltas were applied in-place without a rebuild.
    pub(crate) fn try_translate_roots(&mut self, deltas: &[(String, [f64; 2])]) -> bool {
        if deltas.is_empty() {
            return true;
        }
        for (id, [dx, dy]) in deltas {
            if !dx.is_finite() || !dy.is_finite() || self.tlas.interner.lookup_id(id).is_none() {
                return false;
            }
        }
        for (id, [dx, dy]) in deltas {
            let Some(root_id) = self.tlas.interner.lookup_id(id) else {
                return false;
            };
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
    fn query_resolved_page(
        &mut self,
        page_id: &str,
        world_rect: [f64; 4],
    ) -> Result<Vec<String>, String> {
        crate::render_cancellation::checkpoint()?;
        let revision = self.geo_revision;
        let quantized = self.fonts.glyph_origin_quantization();
        // Animation may change a frame without changing the authored
        // revision. Do not cache a moving document or a partial projection.
        let cacheable =
            self.static_scene_revision().is_some() && self.source_compile_context.is_none();
        if cacheable
            && let Some(index) = &self.spatial_index
            && index.revision == revision
            && index.page_id == page_id
            && index.quantized == quantized
        {
            return Ok(index.query_painter_ordered_ids(world_rect));
        }
        let doc = self
            .doc
            .as_deref()
            .ok_or("Load document before spatial query")?;
        #[cfg(test)]
        let build_generation = self
            .spatial_index
            .as_ref()
            .map_or(1, |idx| idx.build_generation + 1);
        self.spatial_index = None;
        let support = self.world_support.as_ref().filter(|cache| {
            cache.revision == revision
                && cache.page == page_id
                && cache.quantized == quantized
                && cache.index.reusable_for_spatial_queries()
        });
        let tlas = crate::build_page_two_level_lbvh_from_document(
            doc,
            page_id,
            &self.fonts,
            support.map(|cache| cache.index.as_ref()),
        )?;
        let index = EngineSpatialIndex {
            revision,
            quantized,
            page_id: page_id.to_owned(),
            #[cfg(test)]
            build_generation,
            tlas,
        };
        let ids = index.query_painter_ordered_ids(world_rect);
        // At most one warm index per engine. An oversized one-off query
        // keeps the original transient behavior rather than growing the cache.
        if cacheable && index.tlas.interner.len() <= super::PageProjectionCache::MAX_TOTAL_NODES {
            self.spatial_index = Some(index);
        }
        Ok(ids)
    }

    /// Conservative painter-ordered viewport candidates. Keep the cold
    /// page projection isolated from the full document and its revision.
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
        if self.page_projection_scope_allowed() && !self.source_has_page(page_id) {
            return Err("Unknown page id for spatial index".into());
        }
        if self.ensure_page_projection(page_id)? {
            return self
                .page_projection
                .entries
                .back_mut()
                .ok_or("Load document before building spatial index")?
                .engine
                .query_resolved_page(page_id, world_rect);
        }
        self.resolve_layout()?;
        self.query_resolved_page(page_id, world_rect)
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
    use crate::math::Transform;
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
        // Exercise the API that is actually exported as query_page_viewport_ids.
        let oracle = crate::build_page_two_level_lbvh(&mut engine, "p1").unwrap();
        for i in 0..125 {
            let left = i as f64 * 61.5 - 80.0;
            let bounds = [left, -1.0, left + 191.25, 65.125];
            let expected: Vec<_> = oracle
                .query_painter_ordered(bounds)
                .into_iter()
                .map(|id| oracle.interner.resolve(id).unwrap().to_owned())
                .collect();
            assert_eq!(
                crate::query_page_viewport_nodes(&mut engine, "p1", bounds).unwrap(),
                expected
            );
        }
        assert_eq!(
            engine.spatial_index.as_ref().unwrap().build_generation,
            gen_before
        );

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
        let offset = Transform([1., 0., 0., 1., 250., 10.]);
        assert!(
            engine
                .apply_interaction_transforms(&[("r-0-0".into(), offset)].into())
                .unwrap()
        );
        assert!(
            engine.spatial_index.is_none(),
            "a child change cannot translate a whole cluster"
        );
        assert!(
            !engine
                .query_point_candidates("p1", 5005., 305., 1.)
                .unwrap()
                .contains(&"r-0-0".to_owned())
        );
        assert!(
            engine
                .query_point_candidates("p1", 5255., 315., 1.)
                .unwrap()
                .contains(&"r-0-0".to_owned())
        );
        assert!(engine.query_visible_nodes("p1", [0., 0., -1., 0.]).is_err());
        assert!(
            engine
                .query_visible_nodes("p1", [0., 0., f64::NAN, 0.])
                .is_err()
        );
        assert!(engine.query_visible_nodes("other", [0.; 4]).is_err());
    }
}
