use crate::{
    Engine, RenderOptions,
    animation::{Sample, sample, validate},
    animation_plan::PlanTree,
    scene::Document,
};
use serde_json::json;

fn render_doc_rgba(doc: &Document, page_id: &str, width: u32, height: u32) -> Vec<u8> {
    let json = serde_json::to_string(doc).expect("serialize sampled document");
    let mut engine = Engine::new();
    engine
        .load_document(&json)
        .expect("load sampled document into Engine");
    let opts: RenderOptions = serde_json::from_value(json!({
        "pageId": page_id,
        "width": width,
        "height": height,
        "transparent": false,
        "grid": false,
        "rasterProfile": "analytic",
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 }
    }))
    .unwrap();
    engine
        .render_exact(&opts)
        .expect("render_exact sampled document")
}

fn pixel_at(rgba: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
    let idx = ((y * width + x) * 4) as usize;
    [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]]
}

#[test]
fn issue_6710_defect1_smart_animate_strips_layout_bindings_and_renders_without_crash() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 44,
        "id": "d-6710-1",
        "name": "d-6710-1",
        "designSystem": {
            "collections": {
                "col1": { "name": "Tokens", "modes": ["default"], "defaultMode": "default" }
            },
            "variables": {
                "v_gap": {
                    "name": "gap",
                    "collection": "col1",
                    "kind": "number",
                    "values": { "default": 12.0 }
                },
                "v_line_gap": {
                    "name": "lineGap",
                    "collection": "col1",
                    "kind": "number",
                    "values": { "default": 8.0 }
                },
                "v_pad": {
                    "name": "pad",
                    "collection": "col1",
                    "kind": "number",
                    "values": { "default": 16.0 }
                }
            }
        },
        "pages": [{
            "id": "p1",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["f1", "f2", "other_stack"]
        }],
        "nodes": {
            "f1": {
                "id": "f1",
                "kind": "frame",
                "name": "Frame A",
                "width": 100.0,
                "height": 100.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 300.0, 0.0],
                "children": ["r1"]
            },
            "r1": {
                "id": "r1",
                "kind": "rectangle",
                "name": "Card",
                "width": 40.0,
                "height": 40.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                "fills": [{ "id": "fl1", "kind": "solid", "color": "#ff0000" }]
            },
            "f2": {
                "id": "f2",
                "kind": "frame",
                "name": "Frame B",
                "width": 100.0,
                "height": 100.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "children": ["r2"]
            },
            "r2": {
                "id": "r2",
                "kind": "rectangle",
                "name": "Card",
                "width": 40.0,
                "height": 40.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 50.0, 10.0],
                "fills": [{ "id": "fl2", "kind": "solid", "color": "#0000ff" }]
            },
            "other_stack": {
                "id": "other_stack",
                "kind": "frame",
                "name": "Unrelated Stack",
                "width": 120.0,
                "height": 60.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 200.0, 0.0],
                "layout": {
                    "mode": "horizontal",
                    "gap": 12.0,
                    "lineGap": 8.0,
                    "padding": [16.0, 16.0, 16.0, 16.0],
                    "align": "start",
                    "justify": "start",
                    "wrap": false,
                    "columns": 1,
                    "fillRows": false
                },
                "bindings": {
                    "layout.gap": "v_gap",
                    "layout.lineGap": "v_line_gap",
                    "layout.padding.0": "v_pad"
                },
                "children": ["other_child"]
            },
            "other_child": {
                "id": "other_child",
                "kind": "rectangle",
                "name": "Item",
                "width": 20.0,
                "height": 20.0
            }
        }
    }))
    .unwrap();

    // Baseline document loads and renders cleanly.
    let _ = render_doc_rgba(&doc, "p1", 100, 100);

    let sampled = PlanTree::sample_document(&doc, "f1", "f2", 0.5)
        .expect("Smart Animate sampling must succeed");
    let other = &sampled.nodes["other_stack"];
    assert!(other.layout.is_none());
    assert!(
        !other.bindings.keys().any(|k| k.starts_with("layout.")),
        "layout.* bindings must be stripped when layout is cleared: {:?}",
        other.bindings
    );

    // Real render_exact must succeed without "Binding property does not exist".
    let rgba = render_doc_rgba(&sampled, "p1", 100, 100);
    assert_eq!(rgba.len(), 100 * 100 * 4);
    assert_eq!(pixel_at(&rgba, 100, 50, 30), [128, 0, 128, 255]);
}

#[test]
fn issue_6710_defect2_smart_animate_variable_fill_width_and_shared_style_render_interpolated_pixels()
{
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 44,
        "id": "d-6710-2-sa",
        "name": "d-6710-2-sa",
        "designSystem": {
            "collections": {
                "col1": { "name": "Tokens", "modes": ["default"], "defaultMode": "default" }
            },
            "variables": {
                "v_blue": {
                    "name": "blue",
                    "collection": "col1",
                    "kind": "color",
                    "values": { "default": "#0000ff" }
                },
                "v_w180": {
                    "name": "wide",
                    "collection": "col1",
                    "kind": "number",
                    "values": { "default": 180.0 }
                }
            },
            "styles": {
                "s_blue": {
                    "name": "Blue Fill",
                    "kind": "paint",
                    "value": [{ "id": "sb", "kind": "solid", "color": "#0000ff", "opacity": 1.0, "visible": true }]
                }
            }
        },
        "pages": [{
            "id": "p1",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["f1", "f2"]
        }],
        "nodes": {
            "f1": {
                "id": "f1",
                "kind": "frame",
                "name": "F1",
                "width": 200.0,
                "height": 200.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 300.0, 0.0],
                "children": ["color_a", "width_a", "style_a"]
            },
            "color_a": {
                "id": "color_a",
                "kind": "rectangle",
                "name": "ColorBox",
                "width": 40.0,
                "height": 40.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                "fills": [{ "id": "c1", "kind": "solid", "color": "#ff0000" }]
            },
            "width_a": {
                "id": "width_a",
                "kind": "rectangle",
                "name": "WidthBox",
                "width": 40.0,
                "height": 30.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 70.0],
                "fills": [{ "id": "w1", "kind": "solid", "color": "#00aa00" }]
            },
            "style_a": {
                "id": "style_a",
                "kind": "rectangle",
                "name": "StyleBox",
                "width": 40.0,
                "height": 40.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 120.0],
                "fills": [{ "id": "st1", "kind": "solid", "color": "#ff0000" }]
            },
            "f2": {
                "id": "f2",
                "kind": "frame",
                "name": "F2",
                "width": 200.0,
                "height": 200.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "children": ["color_b", "width_b", "style_b"]
            },
            "color_b": {
                "id": "color_b",
                "kind": "rectangle",
                "name": "ColorBox",
                "width": 40.0,
                "height": 40.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                "fills": [{ "id": "c2", "kind": "solid", "color": "#cccccc" }],
                "bindings": { "fills.0.color": "v_blue" }
            },
            "width_b": {
                "id": "width_b",
                "kind": "rectangle",
                "name": "WidthBox",
                "width": 180.0,
                "height": 30.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 70.0],
                "fills": [{ "id": "w2", "kind": "solid", "color": "#00aa00" }],
                "bindings": { "width": "v_w180" }
            },
            "style_b": {
                "id": "style_b",
                "kind": "rectangle",
                "name": "StyleBox",
                "width": 40.0,
                "height": 40.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 120.0],
                "fills": [{ "id": "st2", "kind": "solid", "color": "#cccccc" }],
                "styleRefs": { "fills": "s_blue" }
            }
        }
    }))
    .unwrap();

    let sampled = PlanTree::sample_document(&doc, "f1", "f2", 0.5)
        .expect("Smart Animate with variables & shared styles must sample");
    assert_eq!(sampled.nodes["color_b"].fills[0].color, "#800080");
    assert!(sampled.nodes["color_b"].bindings.is_empty());
    assert!((sampled.nodes["width_b"].width - 110.0).abs() < 1e-6);
    assert!(sampled.nodes["width_b"].bindings.is_empty());
    assert_eq!(sampled.nodes["style_b"].fills[0].color, "#800080");
    assert!(sampled.nodes["style_b"].style_refs.is_empty());

    let rgba = render_doc_rgba(&sampled, "p1", 200, 200);
    // 1. Variable fill color renders mid-purple, not overwritten to blue.
    assert_eq!(pixel_at(&rgba, 200, 30, 30), [128, 0, 128, 255]);
    // 2. Variable width renders 110px wide (x=50 green, x=150 white background).
    assert_eq!(pixel_at(&rgba, 200, 50, 85), [0, 170, 0, 255]);
    assert_eq!(pixel_at(&rgba, 200, 150, 85), [255, 255, 255, 255]);
    // 3. Shared style fill renders mid-purple, not overwritten to blue.
    assert_eq!(pixel_at(&rgba, 200, 30, 140), [128, 0, 128, 255]);
}

#[test]
fn issue_6710_defect2_timeline_animation_document_clears_bindings_and_style_refs() {
    let pose_red = json!({
        "kind": "rectangle",
        "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        "width": 60.0,
        "height": 60.0,
        "opacity": 1.0,
        "radii": [0.0, 0.0, 0.0, 0.0],
        "smoothing": 0.0,
        "fills": [{ "id": "f1", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true }],
        "strokes": [],
        "effects": []
    });
    let pose_blue = json!({
        "kind": "rectangle",
        "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        "width": 60.0,
        "height": 60.0,
        "opacity": 1.0,
        "radii": [0.0, 0.0, 0.0, 0.0],
        "smoothing": 0.0,
        "fills": [{ "id": "f1", "kind": "solid", "color": "#0000ff", "opacity": 1.0, "visible": true }],
        "strokes": [],
        "effects": []
    });
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 44,
        "id": "d-6710-2-tl",
        "name": "d-6710-2-tl",
        "designSystem": {
            "collections": {
                "col1": { "name": "Tokens", "modes": ["default"], "defaultMode": "default" }
            },
            "variables": {
                "v_red": {
                    "name": "red",
                    "collection": "col1",
                    "kind": "color",
                    "values": { "default": "#ff0000" }
                }
            },
            "styles": {
                "s_red": {
                    "name": "Red",
                    "kind": "paint",
                    "value": [{ "id": "sr", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true }]
                }
            }
        },
        "pages": [{ "id": "p1", "name": "P", "background": "#ffffff", "children": ["r_var", "r_style"] }],
        "nodes": {
            "r_var": {
                "id": "r_var",
                "kind": "rectangle",
                "width": 60.0,
                "height": 60.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "fills": [{ "id": "f1", "kind": "solid", "color": "#ff0000" }],
                "bindings": { "fills.0.color": "v_red" }
            },
            "r_style": {
                "id": "r_style",
                "kind": "rectangle",
                "width": 60.0,
                "height": 60.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 60.0, 0.0],
                "fills": [{ "id": "f1", "kind": "solid", "color": "#ff0000" }],
                "styleRefs": { "fills": "s_red" }
            }
        },
        "animations": [{
            "id": "c1",
            "name": "ColorShift",
            "pageId": "p1",
            "durationMs": 1000.0,
            "delayMs": 0.0,
            "repeat": "once",
            "tracks": [
                {
                    "nodeId": "r_var",
                    "keyframes": [
                        { "timeMs": 0.0, "easing": { "kind": "linear" }, "value": pose_red },
                        { "timeMs": 1000.0, "easing": { "kind": "linear" }, "value": pose_blue }
                    ]
                },
                {
                    "nodeId": "r_style",
                    "keyframes": [
                        {
                            "timeMs": 0.0,
                            "easing": { "kind": "linear" },
                            "value": {
                                "kind": "rectangle",
                                "transform": [1.0, 0.0, 0.0, 1.0, 60.0, 0.0],
                                "width": 60.0,
                                "height": 60.0,
                                "opacity": 1.0,
                                "radii": [0.0, 0.0, 0.0, 0.0],
                                "smoothing": 0.0,
                                "fills": [{ "id": "f1", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true }],
                                "strokes": [],
                                "effects": []
                            }
                        },
                        {
                            "timeMs": 1000.0,
                            "easing": { "kind": "linear" },
                            "value": {
                                "kind": "rectangle",
                                "transform": [1.0, 0.0, 0.0, 1.0, 60.0, 0.0],
                                "width": 60.0,
                                "height": 60.0,
                                "opacity": 1.0,
                                "radii": [0.0, 0.0, 0.0, 0.0],
                                "smoothing": 0.0,
                                "fills": [{ "id": "f1", "kind": "solid", "color": "#0000ff", "opacity": 1.0, "visible": true }],
                                "strokes": [],
                                "effects": []
                            }
                        }
                    ]
                }
            ]
        }]
    }))
    .unwrap();

    let (sampled, _) = sample(
        &doc,
        &Sample {
            clip_id: "c1".into(),
            time_ms: 500.0,
        },
    )
    .expect("timeline sample must succeed");
    assert_eq!(sampled.nodes["r_var"].fills[0].color, "#800080");
    assert!(sampled.nodes["r_var"].bindings.is_empty());
    assert_eq!(sampled.nodes["r_style"].fills[0].color, "#800080");
    assert!(sampled.nodes["r_style"].style_refs.is_empty());

    // Loading the sampled animation document into Engine and rendering must keep #800080.
    let rgba = render_doc_rgba(&sampled, "p1", 120, 60);
    assert_eq!(pixel_at(&rgba, 120, 30, 30), [128, 0, 128, 255]);
    assert_eq!(pixel_at(&rgba, 120, 90, 30), [128, 0, 128, 255]);
}

#[test]
fn issue_6710_defect3_glass_amount_overshoot_clamps_in_smart_animate_and_timeline() {
    let sa_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 44,
        "id": "d-6710-3-sa",
        "name": "d-6710-3-sa",
        "pages": [{ "id": "p1", "name": "P", "background": "#ffffff", "children": ["f1", "f2"] }],
        "nodes": {
            "f1": { "id": "f1", "kind": "frame", "width": 100.0, "height": 100.0, "children": ["g1"] },
            "g1": {
                "id": "g1",
                "kind": "rectangle",
                "name": "Lens",
                "width": 60.0,
                "height": 60.0,
                "fills": [{ "id": "fl", "kind": "solid", "color": "#ffffff", "opacity": 0.2 }],
                "effects": [{
                    "id": "e1",
                    "kind": "glass",
                    "radius": 4.0,
                    "amount": 10.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                    "glass": {
                        "depth": 8.0,
                        "refraction": 0.5,
                        "dispersion": 0.1,
                        "lightAngle": 45.0,
                        "lightIntensity": 0.5
                    }
                }]
            },
            "f2": { "id": "f2", "kind": "frame", "width": 100.0, "height": 100.0, "children": ["g2"] },
            "g2": {
                "id": "g2",
                "kind": "rectangle",
                "name": "Lens",
                "width": 60.0,
                "height": 60.0,
                "fills": [{ "id": "fl", "kind": "solid", "color": "#ffffff", "opacity": 0.2 }],
                "effects": [{
                    "id": "e1",
                    "kind": "glass",
                    "radius": 0.0,
                    "amount": 0.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                    "glass": {
                        "depth": 0.0,
                        "refraction": 0.0,
                        "dispersion": 0.0,
                        "lightAngle": 45.0,
                        "lightIntensity": 0.0
                    }
                }]
            }
        }
    }))
    .unwrap();

    for progress in [-0.25, 1.15] {
        let sampled = PlanTree::sample_document(&sa_doc, "f1", "f2", progress)
            .unwrap_or_else(|e| panic!("Smart Animate glass overshoot {progress} failed: {e}"));
        let amount = sampled.nodes["g2"].effects[0].amount;
        assert!(
            (0.0..=1000.0).contains(&amount),
            "glass amount must clamp to 0..=1000 under overshoot {progress}, got {amount}"
        );
        let _ = render_doc_rgba(&sampled, "p1", 64, 64);
    }

    // Timeline spring overshoot (mass=1, stiffness=300, damping=10) at t=250ms.
    let tl_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 44,
        "id": "d-6710-3-tl",
        "name": "d-6710-3-tl",
        "pages": [{ "id": "p1", "name": "P", "background": "#ffffff", "children": ["g1"] }],
        "nodes": {
            "g1": sa_doc.nodes["g1"]
        },
        "animations": [{
            "id": "c1",
            "name": "GlassSpring",
            "pageId": "p1",
            "durationMs": 600.0,
            "delayMs": 0.0,
            "repeat": "once",
            "tracks": [{
                "nodeId": "g1",
                "keyframes": [
                    {
                        "timeMs": 0.0,
                        "easing": { "kind": "spring", "mass": 1.0, "stiffness": 300.0, "damping": 10.0, "velocity": 0.0 },
                        "value": crate::animation::Pose::from(&sa_doc.nodes["g1"])
                    },
                    {
                        "timeMs": 600.0,
                        "easing": { "kind": "linear" },
                        "value": crate::animation::Pose::from(&sa_doc.nodes["g2"])
                    }
                ]
            }]
        }]
    }))
    .unwrap();
    validate(&tl_doc).expect("glass timeline doc validates");
    for t in [150.0, 250.0, 350.0] {
        let (sampled, _) = sample(
            &tl_doc,
            &Sample {
                clip_id: "c1".into(),
                time_ms: t,
            },
        )
        .unwrap_or_else(|e| panic!("timeline glass spring at {t}ms failed: {e}"));
        let amount = sampled.nodes["g1"].effects[0].amount;
        assert!((0.0..=1000.0).contains(&amount));
    }
}

#[test]
fn issue_6710_defect3_timeline_validate_accepts_valid_shader_effect_and_rejects_invalid() {
    let valid_shader = json!({
        "id": "sh1",
        "name": "Tint",
        "language": "wgsl",
        "entryPoint": "fs_main",
        "source": "@fragment fn fs_main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return vec4<f32>(uv.x, uv.y, 0.5, 1.0); }",
        "uniforms": []
    });
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 44,
        "id": "d-6710-shader",
        "name": "d-6710-shader",
        "pages": [{ "id": "p1", "name": "P", "background": "#ffffff", "children": ["r1"] }],
        "nodes": {
            "r1": {
                "id": "r1",
                "kind": "rectangle",
                "width": 80.0,
                "height": 80.0,
                "fills": [{ "id": "fl", "kind": "solid", "color": "#ff0000" }],
                "effects": [{
                    "id": "e_sh",
                    "kind": "shader",
                    "color": "#000000",
                    "opacity": 1.0,
                    "shader": valid_shader
                }]
            }
        },
        "animations": [{
            "id": "c1",
            "name": "ShaderMove",
            "pageId": "p1",
            "durationMs": 500.0,
            "delayMs": 0.0,
            "repeat": "once",
            "tracks": [{
                "nodeId": "r1",
                "keyframes": [
                    {
                        "timeMs": 0.0,
                        "easing": { "kind": "linear" },
                        "value": {
                            "kind": "rectangle",
                            "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                            "width": 80.0,
                            "height": 80.0,
                            "opacity": 1.0,
                            "radii": [0.0, 0.0, 0.0, 0.0],
                            "smoothing": 0.0,
                            "fills": [{ "id": "fl", "kind": "solid", "color": "#ff0000" }],
                            "strokes": [],
                            "effects": [{
                                "id": "e_sh",
                                "kind": "shader",
                                "color": "#000000",
                                "opacity": 1.0,
                                "shader": valid_shader
                            }]
                        }
                    },
                    {
                        "timeMs": 500.0,
                        "easing": { "kind": "linear" },
                        "value": {
                            "kind": "rectangle",
                            "transform": [1.0, 0.0, 0.0, 1.0, 40.0, 0.0],
                            "width": 80.0,
                            "height": 80.0,
                            "opacity": 0.5,
                            "radii": [0.0, 0.0, 0.0, 0.0],
                            "smoothing": 0.0,
                            "fills": [{ "id": "fl", "kind": "solid", "color": "#ff0000" }],
                            "strokes": [],
                            "effects": [{
                                "id": "e_sh",
                                "kind": "shader",
                                "color": "#000000",
                                "opacity": 0.5,
                                "shader": valid_shader
                            }]
                        }
                    }
                ]
            }]
        }]
    }))
    .unwrap();

    doc.validate()
        .expect("document with valid WGSL shader effect must validate");
    validate(&doc).expect("validate_animations must accept valid WGSL shader effect");
    let (mid, _) = sample(
        &doc,
        &Sample {
            clip_id: "c1".into(),
            time_ms: 250.0,
        },
    )
    .expect("sampling shader effect timeline must succeed");
    assert_eq!(mid.nodes["r1"].effects[0].kind, "shader");
    assert!((mid.nodes["r1"].effects[0].opacity - 0.75).abs() < 1e-6);

    // Negative control: pre-schema-44 must fail closed.
    let mut old_schema = doc.clone();
    old_schema.schema_version = 43;
    assert!(validate(&old_schema).is_err());

    // Negative control: banned WGSL token (`loop`) must fail closed.
    doc.animations[0].tracks[0].keyframes[0].value.effects[0]
        .shader
        .as_deref_mut()
        .unwrap()
        .source =
        "@fragment fn fs_main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { loop {} return vec4<f32>(1.0); }".into();
    assert!(validate(&doc).is_err());
}

#[test]
fn issue_6712_defect1_vertical_and_horizontal_flips_fold_in_place_without_bogus_rotation() {
    let make_flip_doc = |start_m: [f64; 6], end_m: [f64; 6]| -> Document {
        serde_json::from_value(json!({
            "schemaVersion": 44,
            "id": "d-6712-flip",
            "name": "d-6712-flip",
            "pages": [{ "id": "p1", "name": "P", "background": "#ffffff", "children": ["f1", "f2"] }],
            "nodes": {
                "f1": { "id": "f1", "kind": "frame", "width": 100.0, "height": 100.0, "transform": [1.0, 0.0, 0.0, 1.0, 300.0, 0.0], "children": ["a"] },
                "a": {
                    "id": "a",
                    "kind": "rectangle",
                    "name": "Card",
                    "width": 100.0,
                    "height": 100.0,
                    "transform": start_m,
                    "fills": [{ "id": "fl", "kind": "solid", "color": "#ff0000" }]
                },
                "f2": { "id": "f2", "kind": "frame", "width": 100.0, "height": 100.0, "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], "children": ["b"] },
                "b": {
                    "id": "b",
                    "kind": "rectangle",
                    "name": "Card",
                    "width": 100.0,
                    "height": 100.0,
                    "transform": end_m,
                    "fills": [{ "id": "fl", "kind": "solid", "color": "#ff0000" }]
                }
            }
        }))
        .unwrap()
    };

    // 1. Vertical flip scaleY: +1 -> -1 around center (50, 50).
    let vflip = make_flip_doc([1.0, 0.0, 0.0, 1.0, 0.0, 0.0], [1.0, 0.0, 0.0, -1.0, 0.0, 100.0]);
    for (t, expected_sy) in [(0.25, 0.5), (0.5, 0.0001), (0.75, -0.5)] {
        let sampled = PlanTree::sample_document(&vflip, "f1", "f2", t).unwrap();
        let m = sampled.nodes["b"].transform.0;
        assert!((m[0] - 1.0).abs() < 1e-6, "t={t} m={m:?}");
        assert!(m[1].abs() < 1e-6, "t={t} must not rotate: m={m:?}");
        assert!(m[2].abs() < 1e-6, "t={t} must not rotate: m={m:?}");
        assert!(
            (m[3] - expected_sy).abs() < 1e-4,
            "t={t} expected sy={expected_sy}, got m={m:?}"
        );
        let center = sampled.nodes["b"]
            .transform
            .point(crate::math::Point::new(50.0, 50.0));
        assert!((center.x - 50.0).abs() < 1e-5 && (center.y - 50.0).abs() < 1e-5);
    }
    // Render check at t=0.25: box fills x in [0..100], y in [25..75] with zero rotation.
    let vflip_q = PlanTree::sample_document(&vflip, "f1", "f2", 0.25).unwrap();
    let rgba = render_doc_rgba(&vflip_q, "p1", 100, 100);
    assert_eq!(pixel_at(&rgba, 100, 10, 50), [255, 0, 0, 255]);
    assert_eq!(pixel_at(&rgba, 100, 90, 50), [255, 0, 0, 255]);
    assert_eq!(pixel_at(&rgba, 100, 50, 10), [255, 255, 255, 255]);
    assert_eq!(pixel_at(&rgba, 100, 50, 90), [255, 255, 255, 255]);

    // 2. Horizontal flip scaleX: +1 -> -1 still folds cleanly along X.
    let hflip = make_flip_doc([1.0, 0.0, 0.0, 1.0, 0.0, 0.0], [-1.0, 0.0, 0.0, 1.0, 100.0, 0.0]);
    for (t, expected_sx) in [(0.25, 0.5), (0.75, -0.5)] {
        let sampled = PlanTree::sample_document(&hflip, "f1", "f2", t).unwrap();
        let m = sampled.nodes["b"].transform.0;
        assert!((m[0] - expected_sx).abs() < 1e-4, "t={t} m={m:?}");
        assert!(m[1].abs() < 1e-6 && m[2].abs() < 1e-6);
        assert!((m[3] - 1.0).abs() < 1e-6);
    }

    // 3. Reverse vertical flip scaleY: -1 -> +1 folds along Y without rotation.
    let rev_vflip =
        make_flip_doc([1.0, 0.0, 0.0, -1.0, 0.0, 100.0], [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    let mid_rev = PlanTree::sample_document(&rev_vflip, "f1", "f2", 0.25).unwrap();
    let mr = mid_rev.nodes["b"].transform.0;
    assert!((mr[0] - 1.0).abs() < 1e-6 && mr[1].abs() < 1e-6 && mr[2].abs() < 1e-6);
    assert!((mr[3] - -0.5).abs() < 1e-4, "mr={mr:?}");

    // 4. Pure 180-degree rotation (det +1 -> +1) still rotates through 90 degrees.
    let rot180 =
        make_flip_doc([1.0, 0.0, 0.0, 1.0, 0.0, 0.0], [-1.0, 0.0, 0.0, -1.0, 100.0, 100.0]);
    let mid_rot = PlanTree::sample_document(&rot180, "f1", "f2", 0.5).unwrap();
    let mrot = mid_rot.nodes["b"].transform.0;
    assert!(mrot[0].abs() < 1e-6 && (mrot[1].abs() - 1.0).abs() < 1e-6);

    // 5. Non-flipped scale-down under overshoot stays positive (does not flip upside down).
    let shrink =
        make_flip_doc([1.0, 0.0, 0.0, 1.0, 0.0, 0.0], [1.0, 0.0, 0.0, 0.1, 0.0, 45.0]);
    let over = PlanTree::sample_document(&shrink, "f1", "f2", 1.25).unwrap();
    assert!(over.nodes["b"].transform.0[3] > 0.0);
}

#[test]
fn issue_6712_defects_2_3_4_5_6_effects_strokes_star_motion_angle_and_text_interpolate() {
    let fx_a = json!({
        "id": "fx_a",
        "kind": "rectangle",
        "name": "Fx",
        "width": 60.0,
        "height": 60.0,
        "fills": [{ "id": "fl", "kind": "solid", "color": "#cccccc" }],
        "effects": [
            {
                "id": "e_glass",
                "kind": "glass",
                "radius": 4.0,
                "amount": 2.0,
                "color": "#ffffff",
                "opacity": 1.0,
                "glass": {
                    "material": "tinted",
                    "tintColor": "#ff0000",
                    "depth": 8.0,
                    "refraction": 0.5,
                    "dispersion": 0.1,
                    "lightAngle": 350.0,
                    "lightIntensity": 0.5
                }
            },
            {
                "id": "e_noise",
                "kind": "noise",
                "color": "#000000",
                "opacity": 1.0,
                "noise": {
                    "mode": "duotone",
                    "density": 0.4,
                    "noiseSize": [1.0, 1.0],
                    "secondaryColor": "#ff0000"
                }
            },
            {
                "id": "e_blur",
                "kind": "gaussian-blur",
                "radius": 10.0,
                "color": "#000000",
                "opacity": 1.0,
                "gradientBlur": {
                    "start": [0.0, 0.0],
                    "end": [1.0, 1.0],
                    "startCount": 1.0,
                    "endCount": 1.0,
                    "sketch": {
                        "shape": "linear",
                        "ellipse": 0.0,
                        "stops": [
                            { "offset": 0.0, "strength": 0.0 },
                            { "offset": 1.0, "strength": 1.0 }
                        ]
                    }
                }
            },
            {
                "id": "e_motion",
                "kind": "motion-blur",
                "radius": 8.0,
                "motionAngle": 350.0,
                "color": "#000000",
                "opacity": 1.0
            }
        ]
    });
    let fx_b = json!({
        "id": "fx_b",
        "kind": "rectangle",
        "name": "Fx",
        "width": 60.0,
        "height": 60.0,
        "fills": [{ "id": "fl", "kind": "solid", "color": "#cccccc" }],
        "effects": [
            {
                "id": "e_glass",
                "kind": "glass",
                "radius": 4.0,
                "amount": 2.0,
                "color": "#ffffff",
                "opacity": 1.0,
                "glass": {
                    "material": "tinted",
                    "tintColor": "#0000ff",
                    "depth": 8.0,
                    "refraction": 0.5,
                    "dispersion": 0.1,
                    "lightAngle": 10.0,
                    "lightIntensity": 0.5
                }
            },
            {
                "id": "e_noise",
                "kind": "noise",
                "color": "#000000",
                "opacity": 1.0,
                "noise": {
                    "mode": "duotone",
                    "density": 0.8,
                    "noiseSize": [1.0, 1.0],
                    "secondaryColor": "#00ff00"
                }
            },
            {
                "id": "e_blur",
                "kind": "gaussian-blur",
                "radius": 10.0,
                "color": "#000000",
                "opacity": 1.0,
                "gradientBlur": {
                    "start": [0.0, 0.0],
                    "end": [1.0, 1.0],
                    "startCount": 1.0,
                    "endCount": 1.0,
                    "sketch": {
                        "shape": "linear",
                        "ellipse": 2.0,
                        "stops": [
                            { "offset": 0.0, "strength": 1.0 },
                            { "offset": 1.0, "strength": 0.0 }
                        ]
                    }
                }
            },
            {
                "id": "e_motion",
                "kind": "motion-blur",
                "radius": 8.0,
                "motionAngle": 10.0,
                "color": "#000000",
                "opacity": 1.0
            }
        ]
    });
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 44,
        "id": "d-6712-all",
        "name": "d-6712-all",
        "pages": [{ "id": "p1", "name": "P", "background": "#ffffff", "children": ["f1", "f2"] }],
        "nodes": {
            "f1": {
                "id": "f1",
                "kind": "frame",
                "width": 200.0,
                "height": 200.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 400.0, 0.0],
                "children": ["fx_a", "stroke_a", "star_a", "text_a", "text_rev_a"]
            },
            "fx_a": fx_a,
            "stroke_a": {
                "id": "stroke_a",
                "kind": "rectangle",
                "name": "Bordered",
                "width": 60.0,
                "height": 60.0,
                "strokes": [{
                    "id": "s1",
                    "width": 4.0,
                    "paint": { "id": "sp", "kind": "solid", "color": "#000000" }
                }]
            },
            "star_a": {
                "id": "star_a",
                "kind": "star",
                "name": "Star",
                "width": 100.0,
                "height": 100.0,
                "points": 5,
                "innerRadius": 0.2,
                "fills": [{ "id": "sf", "kind": "solid", "color": "#ff0000" }]
            },
            "text_a": {
                "id": "text_a",
                "kind": "text",
                "name": "Label",
                "width": 120.0,
                "height": 40.0,
                "text": "Hello",
                "fontSize": 16.0
            },
            "text_rev_a": {
                "id": "text_rev_a",
                "kind": "text",
                "name": "LabelRev",
                "width": 120.0,
                "height": 40.0,
                "text": "Same",
                "fontSize": 20.0,
                "textStyle": { "weight": 700.0, "letterSpacing": 10.0 }
            },
            "f2": {
                "id": "f2",
                "kind": "frame",
                "width": 200.0,
                "height": 200.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "children": ["fx_b", "stroke_b", "star_b", "text_b", "text_rev_b"]
            },
            "fx_b": fx_b,
            "stroke_b": {
                "id": "stroke_b",
                "kind": "rectangle",
                "name": "Bordered",
                "width": 60.0,
                "height": 60.0,
                "strokes": [{
                    "id": "s1",
                    "width": 4.0,
                    "sideWeights": [0.0, 0.0, 4.0, 0.0],
                    "paint": { "id": "sp", "kind": "solid", "color": "#000000" }
                }]
            },
            "star_b": {
                "id": "star_b",
                "kind": "star",
                "name": "Star",
                "width": 100.0,
                "height": 100.0,
                "points": 5,
                "innerRadius": 0.8,
                "fills": [{ "id": "sf", "kind": "solid", "color": "#ff0000" }]
            },
            "text_b": {
                "id": "text_b",
                "kind": "text",
                "name": "Label",
                "width": 120.0,
                "height": 40.0,
                "text": "World",
                "fontSize": 32.0,
                "textStyle": { "weight": 700.0, "letterSpacing": 10.0 }
            },
            "text_rev_b": {
                "id": "text_rev_b",
                "kind": "text",
                "name": "LabelRev",
                "width": 120.0,
                "height": 40.0,
                "text": "Same",
                "fontSize": 20.0
            }
        }
    }))
    .unwrap();

    let mid = PlanTree::sample_document(&doc, "f1", "f2", 0.5).unwrap();

    // Defect 2: glass.tintColor, noise.secondaryColor, Sketch progressive blur stops.
    let fx = &mid.nodes["fx_b"].effects;
    assert_eq!(
        fx[0].glass.as_ref().unwrap().tint_color.as_deref(),
        Some("#800080")
    );
    assert_eq!(
        fx[1].noise.as_ref().unwrap().secondary_color.as_deref(),
        Some("#808000")
    );
    let sketch = fx[2]
        .gradient_blur
        .as_ref()
        .unwrap()
        .sketch
        .as_ref()
        .unwrap();
    assert!((sketch.ellipse - 1.0).abs() < 1e-6);
    assert!((sketch.stops[0].offset - 0.0).abs() < 1e-6);
    assert!((sketch.stops[0].strength - 0.5).abs() < 1e-6);
    assert!((sketch.stops[1].offset - 1.0).abs() < 1e-6);
    assert!((sketch.stops[1].strength - 0.5).abs() < 1e-6);

    // Overshoot on Sketch blur stops stays valid and monotonic.
    for t in [-0.5, 1.5] {
        PlanTree::sample_document(&doc, "f1", "f2", t)
            .unwrap_or_else(|e| panic!("overshoot {t} must remain valid: {e}"));
    }

    // Defect 5: motionAngle shortest-path wrapping (350 -> 10 passes through 0/360, not 180).
    let motion_mod = fx[3].motion_angle.rem_euclid(360.0);
    assert!(
        motion_mod < 1e-6 || (360.0 - motion_mod) < 1e-6,
        "expected motion_angle ~ 0/360 deg, got {}",
        fx[3].motion_angle
    );

    // Defect 3: stroke sideWeights uniform <-> single-side interpolation.
    let sides = mid.nodes["stroke_b"].strokes[0]
        .side_weights
        .as_deref()
        .expect("side_weights must interpolate from uniform width");
    assert_eq!(*sides, [2.0, 2.0, 4.0, 2.0]);
    // Reverse direction: single-side -> uniform.
    let mid_rev = PlanTree::sample_document(&doc, "f2", "f1", 0.5).unwrap();
    let rev_sides = mid_rev.nodes["stroke_a"].strokes[0]
        .side_weights
        .as_deref()
        .expect("side_weights must interpolate back to uniform width");
    assert_eq!(*rev_sides, [2.0, 2.0, 4.0, 2.0]);

    // Defect 4: star innerRadius interpolates.
    assert!(
        (mid.nodes["star_b"].inner_radius - 0.5).abs() < 1e-6,
        "expected star innerRadius=0.5, got {}",
        mid.nodes["star_b"].inner_radius
    );

    // Defect 6: textStyle None -> Some(...) interpolates AND different text still interpolates fontSize + textStyle.
    let tb = &mid.nodes["text_b"];
    assert!((tb.font_size - 24.0).abs() < 1e-6, "font_size={}", tb.font_size);
    let ts = tb.text_style.as_deref().expect("textStyle must be interpolated");
    assert!((ts.weight - 550.0).abs() < 1e-4, "weight={}", ts.weight);
    assert!(
        (ts.letter_spacing - 5.0).abs() < 1e-6,
        "letter_spacing={}",
        ts.letter_spacing
    );
    // Reverse Some(...) -> None also interpolates.
    let ts_rev = mid.nodes["text_rev_b"]
        .text_style
        .as_deref()
        .expect("reverse textStyle must interpolate");
    assert!((ts_rev.weight - 550.0).abs() < 1e-4);
    assert!((ts_rev.letter_spacing - 5.0).abs() < 1e-6);
}

#[test]
fn issue_6712_defect4_star_inner_radius_renders_distinct_midpoint_pixels() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 44,
        "id": "d-6712-star-px",
        "name": "d-6712-star-px",
        "pages": [{ "id": "p1", "name": "P", "background": "#ffffff", "children": ["f1", "f2"] }],
        "nodes": {
            "f1": { "id": "f1", "kind": "frame", "width": 100.0, "height": 100.0, "transform": [1.0, 0.0, 0.0, 1.0, 300.0, 0.0], "children": ["s1"] },
            "s1": {
                "id": "s1",
                "kind": "star",
                "name": "Star",
                "width": 100.0,
                "height": 100.0,
                "points": 5,
                "innerRadius": 0.2,
                "fills": [{ "id": "fl", "kind": "solid", "color": "#ff0000" }]
            },
            "f2": { "id": "f2", "kind": "frame", "width": 100.0, "height": 100.0, "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], "children": ["s2"] },
            "s2": {
                "id": "s2",
                "kind": "star",
                "name": "Star",
                "width": 100.0,
                "height": 100.0,
                "points": 5,
                "innerRadius": 0.8,
                "fills": [{ "id": "fl", "kind": "solid", "color": "#ff0000" }]
            }
        }
    }))
    .unwrap();

    // Valley directly below center of 5-pointed star (angle = +pi/2, i.e. x = 50, y = 50 + r * 50).
    // At innerRadius=0.2 valley is at y=60; at 0.5 valley is at y=75; at 0.8 valley is at y=90.
    let start = PlanTree::sample_document(&doc, "f1", "f2", 0.0).unwrap();
    let mid = PlanTree::sample_document(&doc, "f1", "f2", 0.5).unwrap();
    let end = PlanTree::sample_document(&doc, "f1", "f2", 1.0).unwrap();
    let rgba_start = render_doc_rgba(&start, "p1", 100, 100);
    let rgba_mid = render_doc_rgba(&mid, "p1", 100, 100);
    let rgba_end = render_doc_rgba(&end, "p1", 100, 100);

    // At (50, 68): empty at start (0.2), red at mid (0.5) and end (0.8).
    assert_eq!(pixel_at(&rgba_start, 100, 50, 68), [255, 255, 255, 255]);
    assert_eq!(pixel_at(&rgba_mid, 100, 50, 68), [255, 0, 0, 255]);
    assert_eq!(pixel_at(&rgba_end, 100, 50, 68), [255, 0, 0, 255]);

    // At (50, 82): empty at start (0.2) and mid (0.5), red at end (0.8).
    assert_eq!(pixel_at(&rgba_start, 100, 50, 82), [255, 255, 255, 255]);
    assert_eq!(pixel_at(&rgba_mid, 100, 50, 82), [255, 255, 255, 255]);
    assert_eq!(pixel_at(&rgba_end, 100, 50, 82), [255, 0, 0, 255]);
}
