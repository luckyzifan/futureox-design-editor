use crate::interop;
use js_sys::Array;
use wasm_bindgen::JsValue;

/// Stream Sketch nodes and deduplicated `designSystem.rasterAssets` across the
/// WASM-JS boundary one entry at a time to avoid single-string peak allocations
/// on large archives (#4624).
pub(super) fn import_sketch_document_streamed(bytes: &[u8]) -> Result<JsValue, JsValue> {
    let mut report =
        interop::import_sketch_report(bytes).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let nodes = std::mem::take(&mut report.document.nodes);
    let raster_assets = report
        .document
        .design_system
        .as_mut()
        .map(|system| std::mem::take(&mut system.raster_assets))
        .unwrap_or_default();
    let parse = |json: Result<String, serde_json::Error>| {
        js_sys::JSON::parse(&json.map_err(|e| JsValue::from_str(&e.to_string()))?)
    };
    let result = parse(serde_json::to_string(&report))?;
    let document = js_sys::Reflect::get(&result, &"document".into())?;
    let entries = Array::new();
    for (id, node) in nodes {
        let value = parse(serde_json::to_string(&node))?;
        entries.push(&Array::of2(&JsValue::from_str(&id), &value));
    }
    let table = js_sys::Object::from_entries(&entries)?;
    if !js_sys::Reflect::set(&document, &"nodes".into(), &table)? {
        return Err(JsValue::from_str(
            "Sketch layer table could not be installed",
        ));
    }
    if !raster_assets.is_empty() {
        let ds_key = JsValue::from_str("designSystem");
        let existing_ds = js_sys::Reflect::get(&document, &ds_key)?;
        let ds_obj = if existing_ds.is_object() && !existing_ds.is_null() {
            existing_ds
        } else {
            let created: JsValue = js_sys::Object::new().into();
            if !js_sys::Reflect::set(&document, &ds_key, &created)? {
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
        let asset_table = js_sys::Object::from_entries(&asset_entries)?;
        if !js_sys::Reflect::set(&ds_obj, &"rasterAssets".into(), &asset_table)? {
            return Err(JsValue::from_str(
                "Sketch rasterAssets table could not be installed",
            ));
        }
    }
    Ok(result)
}
