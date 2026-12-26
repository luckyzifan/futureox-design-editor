use super::{GraphApi, err};
use crate::ops::EditSource;
use wasm_bindgen::prelude::{JsValue, wasm_bindgen};

#[wasm_bindgen]
impl GraphApi {
    pub fn remove_page_leaf_scoped(
        &mut self,
        page_id: &str,
        index: u32,
        id: &str,
        scope_json: &str,
    ) -> Result<(), JsValue> {
        let scope = serde_json::from_str(scope_json)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        self.inner
            .remove_page_leaf_scoped(page_id, index as usize, id, scope)
            .map_err(err)
    }

    pub fn transform_base_revision(&self) -> u64 {
        self.inner.revision()
    }

    pub fn history_transforms(
        &self,
        revision: u64,
        redo: bool,
        ids: &str,
    ) -> Result<Vec<f64>, JsValue> {
        self.inner
            .history_transforms(revision, redo, ids)
            .map_err(err)
    }

    pub fn apply_transform_delta(&mut self, frame: &[u8], ai: bool) -> Result<(), JsValue> {
        let source = if ai { EditSource::Ai } else { EditSource::User };
        self.inner.apply_transform_delta(frame, source).map_err(err)
    }
}
