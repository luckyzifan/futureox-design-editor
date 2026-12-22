use super::VectorEngine;
use crate::{font, math, scene, vector_tools};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn vector_translate_json(network: &str, ids: &str, x: f64, y: f64) -> Result<String, JsValue> {
    let network = serde_json::from_str(network).map_err(|e| JsValue::from_str(&format!("{e}")))?;
    let ids: Vec<String> =
        serde_json::from_str(ids).map_err(|e| JsValue::from_str(&format!("{e}")))?;
    let result = vector_tools::translate_vertices(network, &ids, math::Point::new(x, y))
        .map_err(|e| JsValue::from_str(&e))?;
    serde_json::to_string(&result).map_err(|e| JsValue::from_str(&format!("{e}")))
}

#[wasm_bindgen]
pub struct VertexDrag(vector_tools::VertexTranslation);

#[wasm_bindgen]
impl VertexDrag {
    #[wasm_bindgen(constructor)]
    pub fn new(network: &str, ids: &str) -> Result<VertexDrag, JsValue> {
        let network =
            serde_json::from_str(network).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let ids: Vec<String> =
            serde_json::from_str(ids).map_err(|e| JsValue::from_str(&e.to_string()))?;
        vector_tools::VertexTranslation::new(network, &ids)
            .map(Self)
            .map_err(|e| JsValue::from_str(&e))
    }

    pub fn sample(&mut self, x: f64, y: f64) -> Result<Vec<f64>, JsValue> {
        self.0
            .sample(math::Point::new(x, y))
            .map_err(|e| JsValue::from_str(&e))
    }
}

#[wasm_bindgen]
impl VectorEngine {
    pub fn text_layout(&self, node: &str) -> Result<String, JsValue> {
        let node: scene::Node =
            serde_json::from_str(node).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let layout = self
            .inner
            .fonts
            .node_layout(&node, font::node_wrap_limit(&node))
            .map_err(|e| JsValue::from_str(&e))?;
        layout.query_json().map_err(|e| e.to_string().into())
    }

    pub fn editing_text_layout(&self, node: &str) -> Result<String, JsValue> {
        let node: scene::Node =
            serde_json::from_str(node).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let layout = self
            .inner
            .fonts
            .editing_layout(&node)
            .map_err(|e| JsValue::from_str(&e))?;
        layout.query_json().map_err(|e| e.to_string().into())
    }
}
