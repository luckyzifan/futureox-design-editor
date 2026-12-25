//! Sketch compatibility export bindings, kept out of `wasm.rs` so the main
//! binding module stays within the repository file-line budget.
use crate::capacity;
use crate::interop;
use crate::scene;
use wasm_bindgen::prelude::*;

/// Compatibility export uses the same document admission and codec on both hosts.
fn validated_document_json(json: &str) -> Result<scene::Document, JsValue> {
    capacity::check_export_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
    let document: scene::Document =
        serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    document.validate().map_err(|e| JsValue::from_str(&e))?;
    Ok(document)
}

#[wasm_bindgen]
pub fn export_sketch_json(json: &str) -> Result<Vec<u8>, JsValue> {
    let document = validated_document_json(json)?;
    interop::export_sketch(&document).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Export the archive together with the bounded per-layer lossy notices
/// (`Sketch: <note>`) the encoder recorded, matching re-import warnings.
#[wasm_bindgen]
pub fn export_sketch_report_json(json: &str) -> Result<js_sys::Array, JsValue> {
    export_sketch_report_options_json(json, "{}")
}

/// Sketch compatibility export with host-selected options (such as the mesh
/// gradient raster resolution) and the bounded lossy notice list.
#[wasm_bindgen]
pub fn export_sketch_report_options_json(
    json: &str,
    options_json: &str,
) -> Result<js_sys::Array, JsValue> {
    let options =
        interop::SketchExportOptions::from_json(options_json).map_err(|e| JsValue::from_str(&e))?;
    let document = validated_document_json(json)?;
    let (bytes, notes, affected) = interop::export_sketch_report_attributed(&document, options)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let bytes = js_sys::Uint8Array::from(bytes.as_slice());
    let warnings: js_sys::Array = notes.iter().map(|note| JsValue::from_str(note)).collect();
    let affected_json = serde_json::to_string(&affected)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let affected = js_sys::JSON::parse(&affected_json)?;
    let result = js_sys::Array::new();
    result.push(bytes.as_ref());
    result.push(warnings.as_ref());
    result.push(&affected);
    Ok(result)
}

/// Explicit vector-baking Sketch export: converts parametric arcs, rounded
/// ovals and scaled/sheared/fill-plus-stroke topology to editable vectors.
/// The default export keeps refusing; the caller chooses this path.
#[wasm_bindgen]
pub fn export_sketch_baked_json(json: &str) -> Result<js_sys::Array, JsValue> {
    let document = validated_document_json(json)?;
    let (bytes, baked, _) =
        interop::export_sketch_baked_report(&document, interop::SketchExportOptions::default())
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let bytes = js_sys::Uint8Array::from(bytes.as_slice());
    let count = JsValue::from_f64(baked as f64);
    Ok(js_sys::Array::of2(bytes.as_ref(), count.as_ref()))
}

/// Explicit vector-baking export with lossy notices so the review flow can
/// disclose remaining approximations in the baked copy.
#[wasm_bindgen]
pub fn export_sketch_baked_report_json(
    json: &str,
    options_json: &str,
) -> Result<js_sys::Array, JsValue> {
    let options =
        interop::SketchExportOptions::from_json(options_json).map_err(|e| JsValue::from_str(&e))?;
    let document = validated_document_json(json)?;
    let (bytes, baked, notes) = interop::export_sketch_baked_report(&document, options)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let bytes = js_sys::Uint8Array::from(bytes.as_slice());
    let count = JsValue::from_f64(baked as f64);
    let warnings: js_sys::Array = notes.iter().map(|note| JsValue::from_str(note)).collect();
    Ok(js_sys::Array::of3(
        bytes.as_ref(),
        count.as_ref(),
        warnings.as_ref(),
    ))
}

/// Explicit appearance-preserving export with per-layer rasterization diagnostics.
#[wasm_bindgen]
pub fn export_sketch_image_appearance_json(json: &str) -> Result<js_sys::Array, JsValue> {
    let document = validated_document_json(json)?;
    let (bytes, diagnostics) = interop::export_sketch_preserve_image_appearance(&document)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let diagnostics =
        serde_json::to_string(&diagnostics).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let bytes = js_sys::Uint8Array::from(bytes.as_slice());
    Ok(js_sys::Array::of2(
        bytes.as_ref(),
        JsValue::from_str(&diagnostics).as_ref(),
    ))
}

/// Appearance-preserving export with host-selected options (such as mesh
/// gradient raster resolution) and the bounded lossy notice list (#5842).
#[wasm_bindgen]
pub fn export_sketch_image_appearance_report_json(
    json: &str,
    options_json: &str,
) -> Result<js_sys::Array, JsValue> {
    let options =
        interop::SketchExportOptions::from_json(options_json).map_err(|e| JsValue::from_str(&e))?;
    let document = validated_document_json(json)?;
    let (bytes, diagnostics, notices) =
        interop::export_sketch_preserve_image_appearance_report(&document, options)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let diagnostics =
        serde_json::to_string(&diagnostics).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let bytes = js_sys::Uint8Array::from(bytes.as_slice());
    let warnings: js_sys::Array = notices.iter().map(|note| JsValue::from_str(note)).collect();
    Ok(js_sys::Array::of3(
        bytes.as_ref(),
        JsValue::from_str(&diagnostics).as_ref(),
        warnings.as_ref(),
    ))
}

/// Explicitly approved image appearance baking plus font deduplication.
#[wasm_bindgen]
pub fn export_sketch_image_appearance_compatible_json(
    json: &str,
    options_json: &str,
) -> Result<js_sys::Array, JsValue> {
    let options =
        interop::SketchExportOptions::from_json(options_json).map_err(|e| JsValue::from_str(&e))?;
    let document = validated_document_json(json)?;
    let (bytes, diagnostics, notices) =
        interop::export_sketch_image_appearance_compatible(&document, options)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let diagnostics =
        serde_json::to_string(&diagnostics).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let bytes = js_sys::Uint8Array::from(bytes.as_slice());
    let warnings: js_sys::Array = notices.iter().map(|note| JsValue::from_str(note)).collect();
    Ok(js_sys::Array::of3(
        bytes.as_ref(),
        JsValue::from_str(&diagnostics).as_ref(),
        warnings.as_ref(),
    ))
}
