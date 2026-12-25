//! Exact instanced solid-batch admission for coherent (`figma`) and scalar
//! (`analytic`) leaf runs.

use super::rgb;
use futureox_design_kernel::{
    gpu::{GpuNode, GpuPath, GpuScene},
    math::Rect,
};

/// Test-visible admission predicate for the instanced solid batch.
#[cfg(test)]
pub(super) fn batchable(scene: &GpuScene, n: &GpuNode) -> bool {
    let mut out = Vec::new();
    leaf_instances(scene, n, true, &mut out).unwrap_or(false)
}

/// First vec4 word of a path's sampled interval program when every coherent
/// sample is classified 0/1 by the shared `sampleCoverage` evaluator. Header 3
/// holds four correlated spans per row, header 4 the sampled rectangle record,
/// and header 5 the compact span-word program (`dense_coverage::pack`); the
/// continuous area (0/1) programs keep their fractional masks and ordinary draws.
pub(super) fn area_program_first(scene: &GpuScene, p: &GpuPath) -> Option<u32> {
    let area = p.area.as_ref()?;
    if p.rect.empty() {
        return None;
    }
    let header = *scene.curves.get(area.first as usize * 4)?;
    (header == 3. || header == 4. || header == 5.).then_some(area.first)
}

/// One ordered solid-batch record: either the whole-pixel rectangle test, a
/// sampled interval program, or the legacy winding program (`analytic`).
#[derive(Clone, Copy)]
pub(super) enum BatchShape {
    Rect {
        bounds: [f32; 4],
        even_odd: bool,
    },
    Area {
        first: u32,
    },
    Winding {
        first: u32,
        count: u32,
        bands: f32,
        even_odd: bool,
    },
}

#[derive(Clone, Copy)]
pub(super) struct BatchInstance {
    /// Program/geometry rectangle in device coordinates (shape-local origin).
    pub(super) rect: Rect,
    pub(super) shape: BatchShape,
    /// Premultiplied colour, matching what the ordinary solid pass outputs.
    pub(super) color: [f32; 4],
}

/// Records for one solid leaf in painter order. A leaf without strokes is one
/// fill record. A leaf whose single centre stroke is fully opaque adds the
/// stroke record: source-over is associative and both intermediates are exact
/// byte bytes, so painting fill then stroke on the transparent layer and
/// merging is the same sequence of byte blends as painting both on the target.
pub(super) fn leaf_instances(
    scene: &GpuScene,
    n: &GpuNode,
    sampled_areas: bool,
    out: &mut Vec<BatchInstance>,
) -> Result<bool, String> {
    if n.optical_prefix_next.is_some() {
        return Ok(false);
    }
    let start = out.len();
    let simple = n.opacity == 1.
        && n.blend == "normal"
        && !n.passthrough
        && n.children.is_empty()
        && n.effects.is_empty()
        && n.tint.is_none()
        && n.tints.is_empty()
        && n.fills.len() == 1
        && n.fills[0].visible
        && n.fills[0].kind == "solid"
        && n.fills[0].blend == "normal"
        && n.fills[0].opacity == 1.
        && !n.fills[0].figma_gradient
        && n.fills[0].stops.len() <= 32;
    if !simple {
        // A stroke-only leaf owns no fill mask; its single centre outline is a
        // sampled interval program painted straight over the destination.
        if n.opacity != 1.
            || n.blend != "normal"
            || n.passthrough
            || !n.children.is_empty()
            || !n.effects.is_empty()
            || n.tint.is_some()
            || !n.tints.is_empty()
            || !n.fills.is_empty()
            || n.strokes.len() != 1
            || n.mask_id.is_some()
        {
            return Ok(false);
        }
        let stroke = &n.strokes[0];
        if !sampled_areas
            || stroke.align != "center"
            || stroke.paint.kind != "solid"
            || stroke.paint.blend != "normal"
            || stroke.paint.constant_color().is_none()
        {
            return Ok(false);
        }
        let Some(first) = area_program_first(scene, &stroke.path) else {
            return Ok(false);
        };
        let color = futureox_design_kernel::paint::solid_rgba8(
            &stroke.paint.color,
            stroke.paint.opacity as f32,
        )?
        .0;
        // A translucent stroke layers through the mask pipeline's rounded
        // alpha multiply, which does not reproduce the premultiplied bytes at
        // partial coherent coverage (measured: blue 90 vs 85 at alpha 48).
        // Only a fully opaque stroke replaces the layer with identical bytes.
        if color[3] != 1. {
            return Ok(false);
        }
        out.push(BatchInstance {
            rect: stroke.path.rect,
            shape: BatchShape::Area { first },
            color,
        });
        return Ok(true);
    }
    let paint = &n.fills[0];
    let fill_shape = if let Some(bounds) = rect_box(scene, n) {
        BatchShape::Rect {
            bounds,
            even_odd: n.fill.rule == "evenodd",
        }
    } else if sampled_areas && let Some(first) = area_program_first(scene, &n.fill) {
        BatchShape::Area { first }
    } else if let Some(a) = &n.fill.analytic {
        BatchShape::Winding {
            first: a.first,
            count: a.count,
            bands: a.bands.map_or(-1., |b| b as f32),
            even_odd: n.fill.rule == "evenodd",
        }
    } else {
        return Ok(false);
    };
    let fill_color =
        futureox_design_kernel::paint::solid_rgba8(&paint.color, paint.opacity as f32)?.0;
    out.push(BatchInstance {
        rect: n.fill.rect,
        shape: fill_shape,
        color: fill_color,
    });
    // One opaque centre stroke on top keeps the ordinary layer sequence
    // byte-identical: the stroke's exact bytes replace the layer, so the
    // intermediate quantisation cannot change the final merge.
    if !n.strokes.is_empty() {
        if !sampled_areas || n.strokes.len() != 1 || n.mask_id.is_some() {
            out.truncate(start);
            return Ok(false);
        }
        let stroke = &n.strokes[0];
        let opaque = stroke.align == "center"
            && stroke.paint.kind == "solid"
            && stroke.paint.blend == "normal"
            && stroke.paint.constant_color().is_some();
        let stroke_color = if opaque {
            futureox_design_kernel::paint::solid_rgba8(
                &stroke.paint.color,
                stroke.paint.opacity as f32,
            )?
            .0
        } else {
            [0.; 4]
        };
        let Some(first) = opaque
            .then(|| area_program_first(scene, &stroke.path))
            .flatten()
        else {
            out.truncate(start);
            return Ok(false);
        };
        // The transparent layer is 8-bit; only a premultiplied alpha of exactly
        // one replaces it with the same bytes the batch writes.
        if stroke_color[3] != 1. {
            out.truncate(start);
            return Ok(false);
        }
        out.push(BatchInstance {
            rect: stroke.path.rect,
            shape: BatchShape::Area { first },
            color: stroke_color,
        });
    }
    Ok(true)
}

/// Shared exact whole-pixel rectangle check for rectangle `AreaProgram`s:
/// `expected_header == 4.` for coherent sampled rectangles and `1.` for
/// analytic continuous rectangles. When every binary64 remainder word
/// (`words[12..28]`) is zero, all four edges are exact device-pixel integers,
/// so both `areaCoverage` (header 1) and `sampleCoverage` (header 4) evaluate
/// to exact 0.0 / 1.0 at every pixel.
fn exact_integer_rect_box(scene: &GpuScene, n: &GpuNode, expected_header: f32) -> Option<[f32; 4]> {
    let paint = n.fills.first()?;
    if paint.kind != "solid" || paint.opacity != 1. {
        return None;
    }
    if n.fill.count == 0 {
        return None;
    }
    let area = n.fill.area.as_ref()?;
    if area.count != 7 {
        return None;
    }
    let rect = n.fill.rect;
    let base = area.first as usize * 4;
    let words = scene.curves.get(base..base + 28)?;
    if words[0] != expected_header || words[2] != rect.w as f32 || words[3] != rect.h as f32 {
        return None;
    }
    if words[12..28].iter().any(|word| *word != 0.) {
        return None;
    }
    let bounds = [
        words[4] + words[6],
        words[8] + words[10],
        words[5] + words[7],
        words[9] + words[11],
    ];
    (bounds[0] >= 0.
        && bounds[1] >= 0.
        && bounds[2] > bounds[0]
        && bounds[3] > bounds[1]
        && bounds[2] <= rect.w as f32
        && bounds[3] <= rect.h as f32
        && bounds
            .iter()
            .all(|v| v.fract() == 0. && v.abs() <= 16_777_216.))
    .then_some(bounds)
}

/// Local rectangle edges of a mask whose stored program is the four-sample
/// rectangle record (`AreaProgram::samples_at_rect`) with whole-device-pixel
/// edges.
pub(super) fn rect_box(scene: &GpuScene, n: &GpuNode) -> Option<[f32; 4]> {
    exact_integer_rect_box(scene, n, 4.)
}

/// Strict whole-pixel solid-leaf admission for `draw_scalar` (`analytic` mode):
/// admits ONLY unclipped, normal-blend, opacity-1, single-solid-fill rectangles
/// whose analytic continuous rectangle program (`header == 1.`) has exact
/// integer bounds (guaranteed 0.0 / 1.0 coverage at every pixel, zero
/// fractional edge pixels), using the exact premultiplied `f32` colour that
/// mode-16 feeds into `PREMULTIPLIED_ALPHA_BLENDING`.
pub(super) fn scalar_leaf_instance(
    scene: &GpuScene,
    n: &GpuNode,
) -> Result<Option<BatchInstance>, String> {
    if scene.float_compositing
        || scene.software_raster
        || n.opacity != 1.
        || n.blend != "normal"
        || n.passthrough
        || n.clip
        || n.mask
        || n.mask_id.is_some()
        || n.optical_prefix_next.is_some()
        || n.texture_replay.is_some()
        || !n.children.is_empty()
        || !n.effects.is_empty()
        || !n.strokes.is_empty()
        || n.tint.is_some()
        || !n.tints.is_empty()
        || n.fills.len() != 1
    {
        return Ok(None);
    }
    let paint = &n.fills[0];
    if !paint.visible
        || paint.kind != "solid"
        || paint.blend != "normal"
        || paint.opacity != 1.
        || paint.figma_gradient
        || paint.stops.len() > 32
    {
        return Ok(None);
    }
    let Some(bounds) = exact_integer_rect_box(scene, n, 1.) else {
        return Ok(None);
    };
    let c = rgb(scene, &paint.color)?;
    let alpha = scene.colors.get(&paint.color).map_or(1., |v| v[3]);
    let color = [c[0] * alpha, c[1] * alpha, c[2] * alpha, alpha];
    Ok(Some(BatchInstance {
        rect: n.fill.rect,
        shape: BatchShape::Rect {
            bounds,
            even_odd: n.fill.rule == "evenodd",
        },
        color,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use futureox_design_kernel::{Engine, RenderOptions};
    use serde_json::{Value, json};

    fn compile_analytic(nodes: Value, roots: Value) -> GpuScene {
        let document = json!({
            "schemaVersion": 1, "id": "d", "name": "scalar batch",
            "pages": [{"id": "p", "name": "p", "children": roots, "background": "#ffffff"}],
            "nodes": nodes
        });
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 200, "height": 120, "transparent": true,
            "rasterProfile": "analytic", "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        engine.compile_gpu(&options).unwrap()
    }

    #[test]
    fn scalar_leaf_instance_rejects_float_compositing_and_fractional_edges() {
        let mut scene = compile_analytic(
            json!({
                "whole": {"id":"whole","kind":"rectangle","transform":[1,0,0,1,8,8],"width":40,"height":30,
                    "fills":[{"kind":"solid","color":"#336699"}]},
                "frac": {"id":"frac","kind":"rectangle","transform":[1,0,0,1,8.25,8],"width":40,"height":30,
                    "fills":[{"kind":"solid","color":"#336699"}]}
            }),
            json!(["whole", "frac"]),
        );
        // Analytic profile compiles with float_compositing=true -> safely excluded.
        assert!(scene.float_compositing);
        assert!(scalar_leaf_instance(&scene, &scene.nodes["whole"]).unwrap().is_none());

        // When a byte scalar scene exists, whole-pixel header-1 rectangles admit
        // while fractional edges stay strictly excluded.
        scene.float_compositing = false;
        assert!(scalar_leaf_instance(&scene, &scene.nodes["whole"]).unwrap().is_some());
        assert!(scalar_leaf_instance(&scene, &scene.nodes["frac"]).unwrap().is_none());
    }
}
