use crate::{interop, scene::Node, sketch_keys};
use js_sys::{Array, Object, Reflect, Uint8Array};
use wasm_bindgen::prelude::*;

/// Stream Sketch nodes and deduplicated `designSystem.rasterAssets` across the
/// WASM-JS boundary one entry at a time to avoid single-string peak allocations
/// on large archives (#4624).
pub(super) fn import_sketch_document_streamed(bytes: &[u8]) -> Result<JsValue, JsValue> {
    let report =
        interop::import_sketch_report(bytes).map_err(|e| JsValue::from_str(&e.to_string()))?;
    stream_sketch_report(report)
}

// A single paint can carry a multi-MiB data URI. Leave an empty string in
// the same slot so serde preserves the key and its order, then install the
// original string directly before exposing the private report to JavaScript.
const INLINE_IMAGE_LIMIT: usize = 64 * 1024;

fn set_string(target: &JsValue, key: &str, value: &str) -> Result<(), JsValue> {
    if !Reflect::set(target, &key.into(), &JsValue::from_str(value))? {
        return Err(JsValue::from_str("Sketch image could not be installed"));
    }
    Ok(())
}

fn stream_node(mut node: Node) -> Result<JsValue, JsValue> {
    let mut images = Vec::new();
    for (index, paint) in node.fills.iter_mut().enumerate() {
        if let Some(uri) = &mut paint.image
            && uri.len() >= INLINE_IMAGE_LIMIT
        {
            images.push(("fills", index, std::mem::take(uri)));
        }
    }
    for (index, stroke) in node.strokes.iter_mut().enumerate() {
        if let Some(uri) = &mut stroke.paint.image
            && uri.len() >= INLINE_IMAGE_LIMIT
        {
            images.push(("strokes", index, std::mem::take(uri)));
        }
    }
    let json = serde_json::to_string(&node).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let value = js_sys::JSON::parse(&json)?;
    for (field, index, image) in images {
        let list = Reflect::get(&value, &field.into())?;
        let item = Reflect::get(&list, &JsValue::from_f64(index as f64))?;
        let paint = if field == "strokes" {
            Reflect::get(&item, &"paint".into())?
        } else {
            item
        };
        set_string(&paint, "image", &image)?;
    }
    Ok(value)
}

fn stream_sketch_report(mut report: interop::SketchImportReport) -> Result<JsValue, JsValue> {
    let nodes = std::mem::take(&mut report.document.nodes);
    let mut raster_assets = Default::default();
    let mut retained = Vec::new();
    if let Some(system) = report.document.design_system.as_mut() {
        raster_assets = std::mem::take(&mut system.raster_assets);
        // Sketch keeps the original archive members separately from visible
        // paints. A page need not reference any of these library assets.
        if let Some(serde_json::Value::Object(images)) = system
            .sketch_containers
            .get_mut(sketch_keys::ASSET_IMAGE_BYTES)
        {
            for (name, value) in images {
                if let serde_json::Value::String(data) = value {
                    retained.push((name.clone(), std::mem::take(data)));
                }
            }
        }
    }
    let result = js_sys::JSON::parse(
        &serde_json::to_string(&report).map_err(|e| JsValue::from_str(&e.to_string()))?,
    )?;
    let document = Reflect::get(&result, &"document".into())?;
    if !retained.is_empty() {
        let system = Reflect::get(&document, &"designSystem".into())?;
        let containers = Reflect::get(&system, &sketch_keys::CONTAINERS.into())?;
        let images = Reflect::get(&containers, &sketch_keys::ASSET_IMAGE_BYTES.into())?;
        for (name, data) in retained {
            set_string(&images, &name, &data)?;
        }
    }
    let entries = Array::new();
    for (id, node) in nodes {
        let value = stream_node(node)?;
        entries.push(&Array::of2(&JsValue::from_str(&id), &value));
    }
    let table = Object::from_entries(&entries)?;
    if !Reflect::set(&document, &"nodes".into(), &table)? {
        return Err(JsValue::from_str(
            "Sketch layer table could not be installed",
        ));
    }
    if !raster_assets.is_empty() {
        let ds_key = JsValue::from_str("designSystem");
        let existing_ds = Reflect::get(&document, &ds_key)?;
        let ds_obj = if existing_ds.is_object() && !existing_ds.is_null() {
            existing_ds
        } else {
            let created: JsValue = Object::new().into();
            if !Reflect::set(&document, &ds_key, &created)? {
                return Err(JsValue::from_str(
                    "Sketch designSystem container could not be installed",
                ));
            }
            created
        };
        let asset_entries = Array::new();
        for (id, uri) in raster_assets {
            asset_entries.push(&Array::of2(
                &JsValue::from_str(&id),
                &JsValue::from_str(&uri),
            ));
        }
        let asset_table = Object::from_entries(&asset_entries)?;
        if !Reflect::set(&ds_obj, &"rasterAssets".into(), &asset_table)? {
            return Err(JsValue::from_str(
                "Sketch rasterAssets table could not be installed",
            ));
        }
    }
    Ok(result)
}

/// Inspect a `.sketch` archive for duplicate native `do_objectID` conflicts
/// (conflicting classes, counts, repairability, and ambiguity reasons) and
/// degenerate zero-extent NaN normalized paths without mutating the source.
#[wasm_bindgen]
pub fn inspect_sketch_import_compatibility_json(bytes: &[u8]) -> Result<String, JsValue> {
    let inspection = interop::inspect_sketch_import_compatibility(bytes)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    serde_json::to_string(&inspection).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Stream a Sketch import using explicit host-controlled options JSON
/// (e.g. `{"repairUnambiguousDuplicateIds": true}`). Unknown fields fail closed.
#[wasm_bindgen]
pub fn import_sketch_document_with_options(
    bytes: &[u8],
    options_json: &str,
) -> Result<JsValue, JsValue> {
    let options = interop::SketchImportOptions::from_json(options_json)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let report = interop::import_sketch_report_with_options(bytes, options)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    stream_sketch_report(report)
}

/// JSON variant of `import_sketch_document_with_options`.
#[wasm_bindgen]
pub fn import_sketch_with_options_json(
    bytes: &[u8],
    options_json: &str,
) -> Result<String, JsValue> {
    let options = interop::SketchImportOptions::from_json(options_json)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let report = interop::import_sketch_report_with_options(bytes, options)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    serde_json::to_string(&report).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Build an isolated repaired `.sketch` copy for provably unambiguous
/// duplicate `shapeGroup` + descendant `shapePath` IDs. Fails closed on any
/// ambiguous duplicate IDs.
#[wasm_bindgen]
pub fn repair_sketch_archive_copy(bytes: &[u8]) -> Result<JsValue, JsValue> {
    let (repaired_bytes, repair) = interop::repair_sketch_archive_copy(bytes)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let repair_json =
        serde_json::to_string(&repair).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let repair_val = js_sys::JSON::parse(&repair_json)?;
    let out = Object::new();
    let payload = Uint8Array::from(repaired_bytes.as_slice());
    if !Reflect::set(&out, &"bytes".into(), &payload)? {
        return Err(JsValue::from_str("Repaired Sketch bytes could not be set"));
    }
    if !Reflect::set(&out, &"repair".into(), &repair_val)? {
        return Err(JsValue::from_str(
            "Repaired Sketch summary could not be set",
        ));
    }
    Ok(out.into())
}
