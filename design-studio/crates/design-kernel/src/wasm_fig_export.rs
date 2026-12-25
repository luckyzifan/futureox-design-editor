//! FIG export bindings, kept out of `wasm.rs` so the main binding module
//! stays within the repository file-line budget.
use crate::capacity;
use crate::fig;
use crate::scene;
use js_sys::{Array, Uint8Array};
use wasm_bindgen::prelude::*;

/// Native `.fig` archive export from an authored Futureox document.
#[wasm_bindgen]
pub fn export_fig_json(
    json: &str,
    page_id: Option<String>,
    preview_font: Option<Vec<u8>>,
) -> Result<Vec<u8>, JsValue> {
    encode_fig_json(json, page_id.as_deref(), preview_font.as_deref()).map(|(bytes, _, _)| bytes)
}

/// Pair the archive with the export-preset formats omitted by its encoder,
/// the names of authored settings the archive cannot carry and the bounded
/// local affected-layer list for the interactive review dialog.
#[wasm_bindgen]
pub fn export_fig_report_json(
    json: &str,
    page_id: Option<String>,
    preview_font: Option<Vec<u8>>,
) -> Result<js_sys::Array, JsValue> {
    export_fig_report_array(json, page_id.as_deref(), preview_font.as_deref())
}

/// Same report with cooperative cancellation through a JS probe.
#[wasm_bindgen]
pub fn export_fig_report_json_cancellable(
    json: &str,
    page_id: Option<String>,
    preview_font: Option<Vec<u8>>,
    probe: js_sys::Function,
) -> Result<js_sys::Array, JsValue> {
    crate::render_cancellation::with_probe(super::throttled_js_probe(probe), || {
        export_fig_report_array(json, page_id.as_deref(), preview_font.as_deref())
    })
}

fn affected_js(affected: &[impl serde::Serialize]) -> Result<JsValue, JsValue> {
    let json = serde_json::to_string(affected).map_err(|e| JsValue::from_str(&e.to_string()))?;
    js_sys::JSON::parse(&json)
}

fn export_fig_report_array(
    json: &str,
    page_id: Option<&str>,
    preview_font: Option<&[u8]>,
) -> Result<js_sys::Array, JsValue> {
    let document = parse_document(json)?;
    let limit = 32 * 1024 * 1024;
    let font = preview_font.filter(|font| json.len() <= limit && font.len() <= limit);
    let (bytes, omitted, notes, affected) =
        fig::export_fig_report_owned(document, page_id, font)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let formats: Array = omitted.iter().map(|format| JsValue::from_str(format)).collect();
    let fidelity: Array = notes.iter().map(|note| JsValue::from_str(note)).collect();
    let affected = affected_js(&affected)?;
    let bytes = Uint8Array::from(bytes.as_slice());
    let result = Array::new();
    result.push(bytes.as_ref());
    result.push(formats.as_ref());
    result.push(fidelity.as_ref());
    result.push(&affected);
    Ok(result)
}

/// Explicit compatibility `.fig` export. Returns the archive, omitted
/// preset formats, fidelity notes, discarded-feature notes and the bounded
/// local affected-layer list.
#[wasm_bindgen]
pub fn export_fig_relaxed_report_json(
    json: &str,
    page_id: Option<String>,
    preview_font: Option<Vec<u8>>,
) -> Result<js_sys::Array, JsValue> {
    export_fig_relaxed_report_array(json, page_id.as_deref(), preview_font.as_deref())
}

/// Same compatibility report with cooperative cancellation through a JS probe.
#[wasm_bindgen]
pub fn export_fig_relaxed_report_json_cancellable(
    json: &str,
    page_id: Option<String>,
    preview_font: Option<Vec<u8>>,
    probe: js_sys::Function,
) -> Result<js_sys::Array, JsValue> {
    crate::render_cancellation::with_probe(super::throttled_js_probe(probe), || {
        export_fig_relaxed_report_array(json, page_id.as_deref(), preview_font.as_deref())
    })
}

fn export_fig_relaxed_report_array(
    json: &str,
    page_id: Option<&str>,
    preview_font: Option<&[u8]>,
) -> Result<js_sys::Array, JsValue> {
    let document = parse_document(json)?;
    let limit = 32 * 1024 * 1024;
    let font = preview_font.filter(|font| json.len() <= limit && font.len() <= limit);
    let (bytes, omitted, notes, discarded, affected) =
        fig::export_fig_relaxed_report_owned(document, page_id, font)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let bytes = Uint8Array::from(bytes.as_slice());
    let formats: Array = omitted.iter().map(|format| JsValue::from_str(format)).collect();
    let fidelity: Array = notes.iter().map(|note| JsValue::from_str(note)).collect();
    let discarded_array: Array = discarded.iter().map(|note| JsValue::from_str(note)).collect();
    let affected = affected_js(&affected)?;
    let result = Array::new();
    result.push(bytes.as_ref());
    result.push(formats.as_ref());
    result.push(fidelity.as_ref());
    result.push(discarded_array.as_ref());
    result.push(&affected);
    Ok(result)
}

fn parse_document(json: &str) -> Result<scene::Document, JsValue> {
    capacity::check_export_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
    serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))
}

fn encode_fig_json(
    json: &str,
    page_id: Option<&str>,
    preview_font: Option<&[u8]>,
) -> Result<
    (
        Vec<u8>,
        std::collections::BTreeSet<String>,
        std::collections::BTreeSet<String>,
    ),
    JsValue,
> {
    let document = parse_document(json)?;
    let limit = 32 * 1024 * 1024;
    let font = preview_font.filter(|font| json.len() <= limit && font.len() <= limit);
    fig::export_fig_report_owned(document, page_id, font)
        .map(|(bytes, omitted, notes, _)| (bytes, omitted, notes))
        .map_err(|e| JsValue::from_str(&e.to_string()))
}
