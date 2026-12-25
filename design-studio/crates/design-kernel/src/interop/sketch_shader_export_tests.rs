use super::{
    SketchExportOptions, export_sketch_report_attributed, prepare_export_document,
};
use crate::scene::Document;
use crate::shader::SHADER_CODE_LAYER_SCHEMA;
use serde_json::{Value, json};

const DEFAULT_GRADIENT_WGSL: &str = "\
@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {\n\
    let rgb = mix(vec3<f32>(1.0, 0.2, 0.2), vec3<f32>(0.2, 0.4, 1.0), uv.x);\n\
    return vec4<f32>(rgb, 1.0);\n\
}\n";

fn shader_def(id: &str) -> Value {
    json!({
        "id": id,
        "name": "Gradient Shader",
        "language": "wgsl",
        "entryPoint": "main",
        "source": DEFAULT_GRADIENT_WGSL,
    })
}

fn parse_doc(value: Value) -> Document {
    let doc: Document = serde_json::from_value(value).expect("valid test document");
    doc.validate().expect("document passes schema validation");
    doc
}

#[test]
fn strict_sketch_export_refuses_shader_fill_effect_stroke_and_code_layer() {
    // 1. Shader fill -> [sketch-refusal:shader-fill]
    let fill_doc = parse_doc(json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "d-fill", "name": "Shader Fill",
        "pages": [{"id": "p", "name": "Page 1", "children": ["r"], "background": "#ffffff"}],
        "nodes": {
            "r": {
                "id": "r", "name": "Shader Rect", "kind": "rectangle",
                "width": 100, "height": 80,
                "fills": [{"kind": "shader", "color": "#ff3366", "shader": shader_def("fill-1")}]
            }
        }
    }));
    let fill_err = export_sketch_report_attributed(&fill_doc, SketchExportOptions::default())
        .unwrap_err()
        .to_string();
    assert!(
        fill_err.contains("[sketch-refusal:shader-fill]"),
        "expected shader-fill refusal, got: {fill_err}"
    );

    // 2. Shader effect -> [sketch-refusal:shader-effect]
    let effect_doc = parse_doc(json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "d-fx", "name": "Shader Effect",
        "pages": [{"id": "p", "name": "Page 1", "children": ["r"], "background": "#ffffff"}],
        "nodes": {
            "r": {
                "id": "r", "name": "Effect Rect", "kind": "rectangle",
                "width": 100, "height": 80,
                "fills": [{"kind": "solid", "color": "#2563eb"}],
                "effects": [{"kind": "shader", "visible": true, "opacity": 0.7, "color": "#000000", "shader": shader_def("fx-1")}]
            }
        }
    }));
    let fx_err = export_sketch_report_attributed(&effect_doc, SketchExportOptions::default())
        .unwrap_err()
        .to_string();
    assert!(
        fx_err.contains("[sketch-refusal:shader-effect]"),
        "expected shader-effect refusal, got: {fx_err}"
    );

    // 3. Code Layer -> [sketch-refusal:code-layer]
    let code_doc = parse_doc(json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "d-code", "name": "Code Layer",
        "pages": [{"id": "p", "name": "Page 1", "children": ["f"], "background": "#ffffff"}],
        "nodes": {
            "f": {
                "id": "f", "name": "Code Frame", "kind": "frame",
                "width": 160, "height": 120,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "codeLayer": {
                    "language": "javascript",
                    "source": "function render(ctx) { ctx.clear('#112233'); }"
                }
            }
        }
    }));
    let code_err = export_sketch_report_attributed(&code_doc, SketchExportOptions::default())
        .unwrap_err()
        .to_string();
    assert!(
        code_err.contains("[sketch-refusal:code-layer]") && code_err.contains("`f`"),
        "expected code-layer refusal naming layer `f`, got: {code_err}"
    );

    // 4. Shader stroke -> [sketch-refusal:unsupported-stroke-paint]
    let stroke_doc = parse_doc(json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "d-stroke", "name": "Shader Stroke",
        "pages": [{"id": "p", "name": "Page 1", "children": ["r"], "background": "#ffffff"}],
        "nodes": {
            "r": {
                "id": "r", "name": "Stroke Rect", "kind": "rectangle",
                "width": 100, "height": 80,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "strokes": [{"width": 2, "paint": {"kind": "shader", "color": "#112233", "shader": shader_def("st-1")}}]
            }
        }
    }));
    let stroke_err = export_sketch_report_attributed(&stroke_doc, SketchExportOptions::default())
        .unwrap_err()
        .to_string();
    assert!(
        stroke_err.contains("[sketch-refusal:unsupported-stroke-paint]"),
        "expected unsupported-stroke-paint refusal, got: {stroke_err}"
    );
}

#[test]
fn compat_sketch_export_records_shader_and_code_layer_discards_and_clears_stroke_shader() {
    let doc = parse_doc(json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "d-compat", "name": "Compat Shader + Code Layer",
        "pages": [{"id": "p", "name": "Page 1", "children": ["frame", "fillRect", "fxRect", "strokeRect"], "background": "#ffffff"}],
        "nodes": {
            "frame": {
                "id": "frame", "name": "Live Code", "kind": "frame",
                "width": 200, "height": 120,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "codeLayer": {
                    "language": "javascript",
                    "source": "function render(ctx) { ctx.clear('#000000'); }"
                }
            },
            "fillRect": {
                "id": "fillRect", "name": "Shader Fill Box", "kind": "rectangle",
                "width": 100, "height": 80,
                "fills": [{"kind": "shader", "color": "#ff4466", "shader": shader_def("fill-compat")}]
            },
            "fxRect": {
                "id": "fxRect", "name": "Shader FX Box", "kind": "rectangle",
                "width": 100, "height": 80,
                "fills": [{"kind": "solid", "color": "#336699"}],
                "effects": [{"kind": "shader", "visible": true, "opacity": 0.5, "color": "#000000", "shader": shader_def("fx-compat")}]
            },
            "strokeRect": {
                "id": "strokeRect", "name": "Shader Stroke Box", "kind": "rectangle",
                "width": 100, "height": 80,
                "fills": [{"kind": "solid", "color": "#eeeeee"}],
                "strokes": [{"width": 3, "paint": {"kind": "shader", "color": "#224466", "shader": shader_def("stroke-compat")}}]
            }
        }
    }));

    let options = SketchExportOptions {
        discard_proprietary: true,
        resolve_font_conflicts: true,
        ..SketchExportOptions::default()
    };

    // Verify prepared copy clears stroke.paint.shader, fill.shader, shader effect, and code_layer cleanly.
    let prepared = prepare_export_document(&doc, &options, None, None);
    assert!(prepared.nodes["frame"].code_layer.is_none());
    assert_eq!(prepared.nodes["fillRect"].fills[0].kind, "solid");
    assert!(prepared.nodes["fillRect"].fills[0].shader.is_none());
    assert!(prepared.nodes["fxRect"].effects.is_empty());
    assert_eq!(prepared.nodes["strokeRect"].strokes[0].paint.kind, "solid");
    assert!(
        prepared.nodes["strokeRect"].strokes[0].paint.shader.is_none(),
        "soften_stroke must clear stroke.paint.shader"
    );

    // Verify full Sketch archive export succeeds with all 4 explicit notices and layer attribution.
    let (bytes, notices, affected) = export_sketch_report_attributed(&doc, options).unwrap();
    assert!(!bytes.is_empty());
    for expected in [
        "discarded-code-layer",
        "discarded-shader-fill",
        "discarded-shader-effect",
        "discarded-unsupported-stroke-paint",
    ] {
        assert!(
            notices.iter().any(|n| n == expected),
            "expected notice {expected} in {notices:?}"
        );
    }
    assert!(affected.iter().any(|a| a.node_id == "frame" && a.property == "codeLayer" && a.note_code == "discarded-code-layer"));
    assert!(affected.iter().any(|a| a.node_id == "fillRect" && a.property == "fills" && a.note_code == "discarded-shader-fill"));
    assert!(affected.iter().any(|a| a.node_id == "fxRect" && a.property == "effects" && a.note_code == "discarded-shader-effect"));
    assert!(affected.iter().any(|a| a.node_id == "strokeRect" && a.property == "strokes" && a.note_code == "discarded-unsupported-stroke-paint"));
    // Stroke-only document must NOT double-emit discarded-shader-fill.
    let stroke_only = parse_doc(json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "d-st-only", "name": "Stroke Only",
        "pages": [{"id": "p", "name": "Page 1", "children": ["s"], "background": "#ffffff"}],
        "nodes": {
            "s": {
                "id": "s", "name": "Stroke", "kind": "rectangle",
                "width": 60, "height": 40,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "strokes": [{"width": 2, "paint": {"kind": "shader", "color": "#112233", "shader": shader_def("st-only")}}]
            }
        }
    }));
    let (_, st_notices, _) = export_sketch_report_attributed(
        &stroke_only,
        SketchExportOptions {
            discard_proprietary: true,
            resolve_font_conflicts: true,
            ..SketchExportOptions::default()
        },
    )
    .unwrap();
    assert!(st_notices.iter().any(|n| n == "discarded-unsupported-stroke-paint"));
    assert!(
        !st_notices.iter().any(|n| n == "discarded-shader-fill"),
        "shader stroke must not falsely emit discarded-shader-fill: {st_notices:?}"
    );
}
