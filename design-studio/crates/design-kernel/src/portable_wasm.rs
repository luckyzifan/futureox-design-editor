use super::*;
use wasm_bindgen::prelude::*;
#[wasm_bindgen]
pub fn ruler_unit_px_per_unit(unit: &str) -> Result<f64, JsValue> {
    parse_ruler_unit(unit)
        .map(RulerUnit::px_per_unit)
        .ok_or_else(|| JsValue::from_str("Unsupported ruler unit"))
}
#[wasm_bindgen]
pub fn convert_ruler_unit_js(value: f64, from: &str, to: &str) -> Result<f64, JsValue> {
    if !value.is_finite() {
        return Err(JsValue::from_str("Non-finite ruler value"));
    }
    let source =
        parse_ruler_unit(from).ok_or_else(|| JsValue::from_str("Unsupported ruler unit"))?;
    let target = parse_ruler_unit(to).ok_or_else(|| JsValue::from_str("Unsupported ruler unit"))?;
    Ok(convert_ruler_unit(value, source, target))
}
#[wasm_bindgen]
pub fn transcode_export_png(png: &[u8], format: &str, scale: f64) -> Result<Vec<u8>, JsValue> {
    export_formats::transcode(png, format, scale).map_err(|e| JsValue::from_str(&e))
}
#[wasm_bindgen]
pub fn transcode_export_png_with_quality(
    png: &[u8],
    format: &str,
    scale: f64,
    quality: u8,
) -> Result<Vec<u8>, JsValue> {
    export_formats::transcode_with_quality(png, format, scale, Some(quality))
        .map_err(|e| JsValue::from_str(&e))
}
#[wasm_bindgen]
pub fn transcode_export_png_with_options(
    png: &[u8],
    format: &str,
    scale: f64,
    quality: u8,
    matte_r: u8,
    matte_g: u8,
    matte_b: u8,
) -> Result<Vec<u8>, JsValue> {
    export_formats::transcode_with_options(
        png,
        format,
        scale,
        Some(quality),
        Some([matte_r, matte_g, matte_b]),
    )
    .map_err(|e| JsValue::from_str(&e))
}
#[wasm_bindgen]
pub fn transcode_export_png_full(
    png: &[u8],
    format: &str,
    scale: f64,
    options_json: &str,
) -> Result<Vec<u8>, JsValue> {
    let options: export_formats::TranscodeExtraOptions =
        serde_json::from_str(options_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    export_formats::transcode_with_full_options(png, format, scale, options)
        .map_err(|e| JsValue::from_str(&e))
}
#[wasm_bindgen]
pub fn inspect_tiff_pages_json(data: &str) -> Result<String, JsValue> {
    let pages = paint::inspect_tiff_data_uri(data).map_err(|e| JsValue::from_str(&e))?;
    serde_json::to_string(&pages).map_err(|e| JsValue::from_str(&e.to_string()))
}
#[wasm_bindgen]
pub fn extract_tiff_page_json(
    data: &str,
    page_index: u32,
    color_management_json: Option<String>,
) -> Result<String, JsValue> {
    let settings = match color_management_json {
        Some(raw) if !raw.trim().is_empty() => Some(
            serde_json::from_str::<color::ColorSettings>(&raw)
                .map_err(|e| JsValue::from_str(&e.to_string()))?,
        ),
        _ => None,
    };
    let extracted = paint::extract_tiff_page_data_uri(data, page_index as usize, settings)
        .map_err(|e| JsValue::from_str(&e))?;
    serde_json::to_string(&extracted).map_err(|e| JsValue::from_str(&e.to_string()))
}
/// Portable Forma files retain authored JSON, including extension fields.
#[wasm_bindgen]
pub fn forma_encode_json(json: &str) -> Result<Vec<u8>, JsValue> {
    binfmt::encode_authored_json(json).map_err(|e| JsValue::from_str(&e))
}
#[wasm_bindgen]
pub fn forma_decode_json(bytes: &[u8]) -> Result<String, JsValue> {
    binfmt::decode_authored_json(bytes).map_err(|e| JsValue::from_str(&e))
}
