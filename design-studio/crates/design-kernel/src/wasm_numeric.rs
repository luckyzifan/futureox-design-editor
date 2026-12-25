//! Zero-JSON numeric WASM entry points eliminating per-call `JSON.stringify`
//! of 6-float affine matrices and 4-int rectangles across the JS/WASM boundary.

use crate::{bounds, math, scene, sketch_layer_gaussian::SketchLayerGaussian};
use wasm_bindgen::prelude::*;

/// Exact path extrema for a single node transformed by `[a, b, c, d, tx, ty]`.
/// Returns `[x, y, width, height]` or empty `Vec` when the geometry has no box.
#[wasm_bindgen]
pub fn geometry_bounds_affine(
    node_json: &str,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    tx: f64,
    ty: f64,
) -> Result<Vec<f64>, JsValue> {
    let n: scene::Node =
        serde_json::from_str(node_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let m = math::Transform([a, b, c, d, tx, ty]);
    if m.0.iter().any(|v| !v.is_finite() || v.abs() > 1e7) {
        return Err(JsValue::from_str("Invalid bounds transform"));
    }
    let (fill, stroke) = n.paths().map_err(|e| JsValue::from_str(&e))?;
    Ok(match bounds::paths_bounds(&fill, &stroke, m) {
        Some(rect) => vec![rect.x, rect.y, rect.width, rect.height],
        None => Vec::new(),
    })
}

#[wasm_bindgen]
pub fn sketch_gaussian_regions_rect(
    plan: &str,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
) -> Result<Vec<i32>, JsValue> {
    let plan: SketchLayerGaussian = serde_json::from_str(plan)
        .ok()
        .and_then(|p: SketchLayerGaussian| p.validated())
        .ok_or_else(|| JsValue::from_str("Invalid Sketch Gaussian plan"))?;
    let target = math::Rect::new(x, y, w, h);
    if target.checked_right().is_none() || target.checked_bottom().is_none() {
        return Err(JsValue::from_str("Invalid Sketch Gaussian target"));
    }
    let projection = plan.projection_bounds();
    Ok(plan
        .capture_origin()
        .into_iter()
        .chain(plan.capture_step())
        .chain(plan.translation_taps().into_iter().flatten())
        .chain([
            projection.x,
            projection.bottom(),
            projection.w as i32,
            projection.h as i32,
        ])
        .chain(plan.rotation_source_size().map(|v| v as i32))
        .chain(
            plan.gpu_bands(target)
                .into_iter()
                .flatten()
                .flat_map(|r| [r.x, r.y, r.w as i32, r.h as i32]),
        )
        .collect())
}
