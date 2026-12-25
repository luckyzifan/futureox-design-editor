use crate::{
    renderer::Engine,
    shader::SHADER_CODE_LAYER_SCHEMA,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

const DEFAULT_GRADIENT_WGSL: &str = "\
@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {\n\
    let a = vec3<f32>(1.0, 0.1, 0.2);\n\
    let b = vec3<f32>(0.1, 0.4, 1.0);\n\
    let rgb = mix(a, b, clamp(uv.x, 0.0, 1.0));\n\
    return vec4<f32>(rgb, 1.0);\n\
}\n";

const SWITCH_WGSL: &str = "\
@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {\n\
    let idx = i32(floor(uv.x * 2.0));\n\
    switch (idx) {\n\
        case 0: { return vec4<f32>(1.0, 0.2, 0.2, 1.0); }\n\
        default: { return vec4<f32>(0.2, 0.4, 1.0, 1.0); }\n\
    }\n\
}\n";

fn shader_def(id: &str, source: &str) -> Value {
    json!({
        "id": id,
        "name": "Test Shader",
        "language": "wgsl",
        "entryPoint": "main",
        "source": source,
    })
}

fn compile_request() -> String {
    json!({
        "pageId": "p",
        "width": 240,
        "height": 180,
        "transparent": true,
        "view": {"x": 0, "y": 0, "zoom": 1}
    })
    .to_string()
}

fn packet_request() -> String {
    json!({
        "pageId": "p",
        "width": 240,
        "height": 180,
        "transparent": true,
        "view": {"x": 0, "y": 0, "zoom": 1},
        "frameResources": {"scope": "shader-test", "epoch": 1, "acknowledged": [], "maxBytes": 16777216}
    })
    .to_string()
}

#[test]
fn compile_gpu_bakes_shader_fill_and_stroke_to_image_paint_with_valid_png() {
    let doc = json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "doc-shader-gpu",
        "name": "Shader GPU",
        "pages": [{"id": "p", "name": "Page 1", "children": ["bystander", "target"], "background": "#ffffff"}],
        "nodes": {
            "bystander": {
                "id": "bystander", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 10, 10], "width": 80, "height": 60,
                "fills": [{"kind": "solid", "color": "#2563eb"}]
            },
            "target": {
                "id": "target", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 110, 10], "width": 100, "height": 80,
                "fills": [{
                    "kind": "shader",
                    "color": "#000000",
                    "opacity": 0.9,
                    "shader": shader_def("grad-fill", DEFAULT_GRADIENT_WGSL)
                }],
                "strokes": [{
                    "width": 4,
                    "align": "center",
                    "paint": {
                        "kind": "shader",
                        "color": "#000000",
                        "shader": shader_def("grad-stroke", DEFAULT_GRADIENT_WGSL)
                    }
                }]
            }
        }
    });
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();

    let scene = engine.compile_gpu_request(&compile_request()).unwrap();
    let target = scene.nodes.get("target").expect("target gpu node");
    let fill = target.fills.first().expect("baked fill");
    assert_eq!(fill.paint.kind, "image");
    assert_eq!(fill.paint.fit, "stretch");
    assert!((fill.paint.opacity - 0.9).abs() < 1e-6);
    assert!(fill.paint.shader.is_none());
    let uri = fill.paint.image.as_deref().expect("baked shader PNG URI");
    let b64 = uri
        .strip_prefix("data:image/png;base64,")
        .expect("PNG data URI prefix");
    let png_bytes = STANDARD.decode(b64).expect("valid base64 PNG");
    let decoded = image::load_from_memory(&png_bytes).expect("valid PNG image").to_rgba8();
    assert_eq!(decoded.dimensions(), (100, 80));
    let left = decoded.get_pixel(0, 40).0;
    let right = decoded.get_pixel(99, 40).0;
    assert!(left[0] > 220 && left[2] < 80, "left edge should be warm red: {left:?}");
    assert!(right[2] > 220 && right[0] < 80, "right edge should be cool blue: {right:?}");
    assert_eq!(left[3], 255);
    assert_eq!(right[3], 255);

    let stroke = target.strokes.first().expect("baked shader stroke");
    assert_eq!(stroke.paint.paint.kind, "image");
    assert!(stroke.paint.paint.shader.is_none());
    assert!(
        stroke
            .paint
            .paint
            .image
            .as_deref()
            .is_some_and(|u| u.starts_with("data:image/png;base64,"))
    );

    // Bystander sibling stays intact alongside the shader node.
    let bystander = scene.nodes.get("bystander").expect("bystander gpu node");
    assert_eq!(bystander.fills[0].paint.kind, "solid");

    // Binary FGSC packet transport must also succeed cleanly.
    let packet = engine.compile_gpu_packet_request(&packet_request()).unwrap();
    assert!(packet.len() > 32);
}

#[test]
fn compile_gpu_bakes_shader_effect_and_scene_plan_accepts_shader_effect() {
    let doc = json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "doc-shader-effect",
        "name": "Shader Effect GPU",
        "pages": [{"id": "p", "name": "Page 1", "children": ["box"], "background": "#ffffff"}],
        "nodes": {
            "box": {
                "id": "box", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 20, 20], "width": 120, "height": 90,
                "fills": [{"kind": "solid", "color": "#10b981"}],
                "effects": [{
                    "kind": "shader",
                    "visible": true,
                    "opacity": 0.65,
                    "color": "#000000",
                    "shader": shader_def("fx-shader", DEFAULT_GRADIENT_WGSL)
                }]
            }
        }
    });
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();

    let scene = engine.compile_gpu_request(&compile_request()).unwrap();
    let node = scene.nodes.get("box").expect("box node");
    assert_eq!(node.effects.len(), 1);
    assert_eq!(node.effects[0].kind, "shader");
    assert_eq!(node.shader_effects.len(), 1);
    let baked = &node.shader_effects[0];
    assert_eq!(baked.index, 0);
    assert_eq!(baked.paint.paint.kind, "image");
    assert_eq!(baked.paint.paint.fit, "stretch");
    assert!((baked.paint.paint.opacity - 0.65).abs() < 1e-6);
    assert!(
        baked
            .paint
            .paint
            .image
            .as_deref()
            .is_some_and(|u| u.starts_with("data:image/png;base64,"))
    );

    let plan = scene.scene_plan();
    assert!(
        plan.unknown_effect_subtrees.is_empty(),
        "shader effect must be recognized by scene_plan: {:?}",
        plan.unknown_effect_subtrees
    );

    let packet = engine.compile_gpu_packet_request(&packet_request()).unwrap();
    assert!(packet.len() > 32);
}

#[test]
fn compile_gpu_unevaluable_wgsl_subset_never_emits_raw_shader_paint_kind() {
    let doc = json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "doc-shader-switch",
        "name": "Shader Switch Fallback",
        "pages": [{"id": "p", "name": "Page 1", "children": ["ok", "sw"], "background": "#ffffff"}],
        "nodes": {
            "ok": {
                "id": "ok", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 0, 0], "width": 50, "height": 50,
                "fills": [{"kind": "solid", "color": "#2563eb"}]
            },
            "sw": {
                "id": "sw", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 60, 0], "width": 80, "height": 60,
                "fills": [{
                    "kind": "shader",
                    "color": "#000000",
                    "shader": shader_def("switch-shader", SWITCH_WGSL)
                }]
            }
        }
    });
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();

    let scene = engine.compile_gpu_request(&compile_request()).unwrap();
    assert!(scene.nodes.contains_key("ok"));
    let sw = scene.nodes.get("sw").expect("switch node");
    for fill in &sw.fills {
        assert_ne!(
            fill.paint.kind, "shader",
            "GPU scene must never leak raw `shader` paint kind to WebGPU/WebGL2/Native GPU"
        );
    }
}
