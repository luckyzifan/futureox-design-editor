use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn vector_offset_edit_join_json(
    node: &str,
    amount: f64,
    join: &str,
) -> Result<String, JsValue> {
    crate::capacity::check_document_bytes(node.len()).map_err(|e| JsValue::from_str(&e))?;
    let node: crate::scene::Node = serde_json::from_str(node)
        .map_err(|_| JsValue::from_str("Invalid offset source geometry"))?;
    let join =
        crate::vector_offset_edit::OffsetJoin::parse(join).map_err(|e| JsValue::from_str(&e))?;
    let result = crate::vector_offset_edit::prepare_join(&node, amount, join)
        .map_err(|e| JsValue::from_str(&e))?;
    serde_json::to_string(&result).map_err(|_| JsValue::from_str("Invalid offset result geometry"))
}
