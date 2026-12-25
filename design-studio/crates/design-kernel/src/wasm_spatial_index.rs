//! Persistent WASM `TwoLevelLbvh` spatial picking & zero-copy linear-memory
//! bounds index accelerated by `wasm32::simd128` 4-wide AABB culling.

use crate::{Engine, spatial_pick::SpatialPickIndex};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct WasmSpatialIndex {
    inner: SpatialPickIndex<'static>,
}

#[wasm_bindgen]
impl WasmSpatialIndex {
    #[wasm_bindgen(constructor)]
    pub fn new(document_json: &str, page_id: &str) -> Result<WasmSpatialIndex, JsValue> {
        // For a self-contained document. Use from_engine for host-loaded fonts.
        // Raw JSON cannot bypass node/graph validation and enter the walker.
        let mut engine = Engine::new();
        engine
            .load_document(document_json)
            .map_err(|e| JsValue::from_str(&e))?;
        Self::snapshot(&mut engine, page_id)
    }

    /// Snapshot the admitted document with its loaded fonts and resolved page
    /// layout. The returned geometry stays independent across edits or engine
    /// disposal. Rebuild the snapshot after document or font changes.
    pub fn from_engine(engine: &mut super::VectorEngine, page_id: &str) -> Result<Self, JsValue> {
        Self::snapshot(&mut engine.inner, page_id)
    }

    pub fn node_count(&self) -> u32 {
        self.inner.node_count() as u32
    }

    pub fn node_id_at(&self, slot: u32) -> Option<String> {
        self.inner.node_id_at(slot).map(str::to_owned)
    }

    /// Pointer to contiguous `[min_x, min_y, max_x, max_y]` `f32` bounds in WASM
    /// linear memory for zero-copy `new Float32Array(wasm.memory.buffer, ptr, len)`.
    pub fn packed_bounds_ptr(&self) -> *const f32 {
        self.inner.packed_bounds().as_ptr()
    }

    pub fn packed_bounds_len(&self) -> usize {
        self.inner.packed_bounds().len()
    }

    pub fn query_visible_slots(
        &self,
        min_x: f64,
        min_y: f64,
        max_x: f64,
        max_y: f64,
    ) -> Result<Vec<u32>, JsValue> {
        self.inner
            .query_visible_slots([min_x, min_y, max_x, max_y])
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn query_point_slots(&self, x: f64, y: f64, radius: f64) -> Result<Vec<u32>, JsValue> {
        self.inner
            .query_point_slots(x, y, radius)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn translate_root(&mut self, root_id: &str, dx: f64, dy: f64) -> Result<bool, JsValue> {
        self.inner
            .translate_root(root_id, dx, dy)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

impl WasmSpatialIndex {
    fn snapshot(engine: &mut Engine, page_id: &str) -> Result<Self, JsValue> {
        let tlas =
            crate::build_page_two_level_lbvh(engine, page_id).map_err(|e| JsValue::from_str(&e))?;
        let inner = SpatialPickIndex::from_tlas(tlas, None);
        Ok(WasmSpatialIndex { inner })
    }
}
