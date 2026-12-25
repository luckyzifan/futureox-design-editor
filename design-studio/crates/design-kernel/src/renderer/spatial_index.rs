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

use crate::math::{Rect, Transform};
use crate::renderer::Engine;
use futureox_design_model::scene_hot_soa::TwoLevelLbvh;

pub(crate) enum RootSelection {
    All(usize),
    Visible(Vec<usize>),
}

impl RootSelection {
    pub(crate) fn into_mask_and_iter(self, total: usize) -> (Vec<bool>, RootIndexIter, usize) {
        match self {
            Self::All(len) => (vec![true; len], RootIndexIter::All(0..len), 0),
            Self::Visible(indices) => {
                let mut mask = vec![false; total];
                for &idx in &indices {
                    if let Some(slot) = mask.get_mut(idx) {
                        *slot = true;
                    }
                }
                let culled = total.saturating_sub(indices.len());
                (
                    mask,
                    RootIndexIter::Visible(indices.into_iter()),
                    culled,
                )
            }
        }
    }
}

pub(crate) enum RootIndexIter {
    All(std::ops::Range<usize>),
    Visible(std::vec::IntoIter<usize>),
}

impl Iterator for RootIndexIter {
    type Item = usize;
    #[inline]
    fn next(&mut self) -> Option<Self::Item> {
        match self {
            Self::All(range) => range.next(),
            Self::Visible(iter) => iter.next(),
        }
    }
}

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

    /// Conservative TLAS root index filter matching `page.children` order.
    /// Safe for uniform axis-aligned cameras with `zoom >= 1.0` and bounded
    /// translation where `WorldSupport`'s zoom=1.0 fixed-pixel halos upper-bound
    /// world-space padding. Any cluster without a certified finite envelope is
    /// unconditionally retained.
    pub(crate) fn visible_root_indices(
        &self,
        roots: &[String],
        camera: Transform,
        guard: Rect,
    ) -> Option<Vec<usize>> {
        let m = camera.0;
        if roots.len() <= 8
            || m[1] != 0.0
            || m[2] != 0.0
            || m[0] != m[3]
            || !(1.0..=crate::renderer::MAX_CANVAS_SAMPLE_SCALE).contains(&m[0])
            || !m[4].is_finite()
            || !m[5].is_finite()
            || m[4].abs() > 1e6
            || m[5].abs() > 1e6
        {
            return None;
        }
        let clusters = self.tlas.clusters();
        if clusters.len() != roots.len() {
            return None;
        }
        let zoom = m[0];
        let pad = (64.0 / zoom).max(2.0);
        let qx0 = ((f64::from(guard.x) - m[4]) / zoom) - pad;
        let qy0 = ((f64::from(guard.y) - m[5]) / zoom) - pad;
        let qx1 = ((f64::from(guard.right()) - m[4]) / zoom) + pad;
        let qy1 = ((f64::from(guard.bottom()) - m[5]) / zoom) + pad;
        if !qx0.is_finite() || !qy0.is_finite() || !qx1.is_finite() || !qy1.is_finite() {
            return None;
        }
        let mut visible = Vec::with_capacity(roots.len().min(64));
        for (index, cluster) in clusters.iter().enumerate() {
            if self.tlas.interner.resolve(cluster.root_id) != Some(roots[index].as_str()) {
                return None;
            }
            match cluster.local_envelope {
                Some([lx0, ly0, lx1, ly1]) => {
                    let [tx, ty] = cluster.translation;
                    if (lx1 + tx) >= qx0
                        && (lx0 + tx) <= qx1
                        && (ly1 + ty) >= qy0
                        && (ly0 + ty) <= qy1
                    {
                        visible.push(index);
                    }
                }
                None => visible.push(index),
            }
        }
        Some(visible)
    }
}

impl Engine {
    pub(super) fn select_render_roots(
        &self,
        world_support: Option<&crate::world_support::WorldSupport>,
        page_id: &str,
        roots: &[String],
        flatten: bool,
        camera: Transform,
        guard: Rect,
    ) -> Result<(Vec<bool>, RootIndexIter, usize), String> {
        let selection = if flatten || roots.len() <= 8 {
            RootSelection::All(roots.len())
        } else if let Some(ws) = world_support
            && let Some(indices) = ws.visible_root_indices(roots, camera, guard)?
        {
            RootSelection::Visible(indices)
        } else if let Some(index) = self.spatial_index.as_ref()
            && index.revision == self.geo_revision
            && index.page_id == page_id
            && index.quantized == self.fonts.glyph_origin_quantization()
            && let Some(indices) = index.visible_root_indices(roots, camera, guard)
        {
            RootSelection::Visible(indices)
        } else {
            RootSelection::All(roots.len())
        };
        Ok(selection.into_mask_and_iter(roots.len()))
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

    #[test]
    fn render_bvh_root_culling_matches_exact_unculling_across_zooms_and_rigid_drag() {
        let mut nodes = serde_json::Map::new();
        let mut page_children = Vec::new();
        for board in 0..24 {
            let board_id = format!("art-{board}");
            let child_id = format!("box-{board}");
            nodes.insert(
                child_id.clone(),
                json!({
                    "id": child_id,
                    "kind": "rectangle",
                    "name": child_id,
                    "width": 60.0,
                    "height": 40.0,
                    "transform": [1, 0, 0, 1, 20.0, 20.0],
                    "fills": [{"kind": "solid", "color": if board % 2 == 0 { "#3366cc" } else { "#cc5533" }}],
                    "effects": if board == 0 {
                        json!([{"kind": "shadow", "radius": 8.0, "x": 4.0, "y": 6.0, "color": "#000000", "opacity": 0.5}])
                    } else { json!([]) }
                }),
            );
            page_children.push(json!(board_id));
            nodes.insert(
                board_id.clone(),
                json!({
                    "id": board_id,
                    "kind": "frame",
                    "name": board_id,
                    "width": 120.0,
                    "height": 100.0,
                    "transform": [1, 0, 0, 1, (board as f64) * 400.0, 0.0],
                    "children": [child_id],
                    "fills": [{"kind": "solid", "color": "#f4f6f8"}]
                }),
            );
        }
        let doc_json = json!({
            "schemaVersion": 38,
            "id": "bvh-render-parity",
            "name": "BVH Render Parity",
            "pages": [{"id": "p1", "name": "P1", "background": "#ffffff", "children": page_children}],
            "nodes": nodes
        })
        .to_string();

        let mut engine = Engine::new();
        engine.load_document(&doc_json).unwrap();
        let mut oracle = Engine::new();
        oracle.load_document(&doc_json).unwrap();

        for (zoom, vx) in [(0.5, 0.0), (1.0, 0.0), (2.0, -40.0)] {
            let opts = crate::renderer::RenderOptions {
                page_id: "p1".into(),
                width: 256,
                height: 256,
                view: crate::renderer::View { x: vx, y: 0.0, zoom },
                transparent: false,
                grid: false,
                checkerboard: false,
                pixel_preview: None,
                interactive_effects: false,
                raster_profile: crate::fidelity::RasterProfile::Analytic,
                animation: None,
            };
            // Oracle renders with retired root_index (linear root loop).
            oracle.render(&opts).unwrap();
            if let Some(ws) = oracle.world_support.as_ref() {
                ws.index.retire_root_index();
            }
            oracle.spatial_index = None;
            let expected = oracle.render(&opts).unwrap();
            let actual = engine.render(&opts).unwrap();
            assert_eq!(actual, expected, "BVH culled render must be byte-exact at zoom={zoom}");
            assert!(
                engine.stats.culled >= 16,
                "expected >= 16 offscreen artboards culled at zoom={zoom}, got {}",
                engine.stats.culled
            );
        }

        // Warm EngineSpatialIndex, perform a rigid root drag (which retires WorldSupport root_index),
        // and confirm EngineSpatialIndex keeps culling and remains byte-exact.
        let _ = engine.query_visible_nodes("p1", [0.0, 0.0, 200.0, 200.0]).unwrap();
        let moved = Transform([1.0, 0.0, 0.0, 1.0, 60.0, 40.0]);
        assert!(engine.apply_interaction_transforms(&[("art-0".into(), moved)].into()).unwrap());
        assert!(oracle.apply_interaction_transforms(&[("art-0".into(), moved)].into()).unwrap());
        oracle.spatial_index = None;
        let opts = crate::renderer::RenderOptions {
            page_id: "p1".into(),
            width: 256,
            height: 256,
            view: crate::renderer::View { x: 0.0, y: 0.0, zoom: 1.0 },
            transparent: false,
            grid: false,
            checkerboard: false,
            pixel_preview: None,
            interactive_effects: false,
            raster_profile: crate::fidelity::RasterProfile::Analytic,
            animation: None,
        };
        assert_eq!(
            engine.render(&opts).unwrap(),
            oracle.render(&opts).unwrap(),
            "post-rigid-drag EngineSpatialIndex render must be byte-exact"
        );
        assert!(
            engine.stats.culled >= 16,
            "EngineSpatialIndex must continue culling offscreen artboards after rigid root drag"
        );
    }
}
