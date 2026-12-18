use super::*;
use crate::{Engine, RenderOptions};
use serde_json::json;

#[test]
fn angular_and_diamond_gradients_validate_and_interpolate_including_hidden_fills() {
    let fills_start = json!([
        {
            "id": "f1",
            "kind": "angular",
            "color": "#ff0000",
            "opacity": 1.0,
            "visible": true,
            "angle": 0.0,
            "stops": [
                { "offset": 0.0, "color": "#ff0000" },
                { "offset": 1.0, "color": "#0000ff" }
            ]
        },
        {
            "id": "f2",
            "kind": "diamond",
            "color": "#00ff00",
            "opacity": 0.5,
            "visible": false,
            "angle": 0.0,
            "stops": [
                { "offset": 0.0, "color": "#00ff00" },
                { "offset": 1.0, "color": "#ffffff" }
            ]
        }
    ]);
    let fills_end = json!([
        {
            "id": "f1",
            "kind": "angular",
            "color": "#ff0000",
            "opacity": 1.0,
            "visible": true,
            "angle": 180.0,
            "stops": [
                { "offset": 0.0, "color": "#00ff00" },
                { "offset": 1.0, "color": "#ffff00" }
            ]
        },
        {
            "id": "f2",
            "kind": "diamond",
            "color": "#00ff00",
            "opacity": 0.5,
            "visible": false,
            "angle": 90.0,
            "stops": [
                { "offset": 0.0, "color": "#00ff00" },
                { "offset": 1.0, "color": "#000000" }
            ]
        }
    ]);
    let pose_start = json!({
        "kind": "rectangle",
        "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        "width": 100.0,
        "height": 100.0,
        "opacity": 1.0,
        "radii": [0.0, 0.0, 0.0, 0.0],
        "smoothing": 0.0,
        "fills": fills_start,
        "strokes": [],
        "effects": []
    });
    let pose_end = json!({
        "kind": "rectangle",
        "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        "width": 100.0,
        "height": 100.0,
        "opacity": 1.0,
        "radii": [0.0, 0.0, 0.0, 0.0],
        "smoothing": 0.0,
        "fills": fills_end,
        "strokes": [],
        "effects": []
    });
    let doc_json = json!({
        "schemaVersion": 25,
        "id": "anim-grad-2636",
        "name": "anim-grad-2636",
        "pages": [{ "id": "p", "name": "P", "children": ["r"], "background": "#ffffff" }],
        "nodes": {
            "r": {
                "id": "r",
                "kind": "rectangle",
                "width": 100.0,
                "height": 100.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "fills": fills_start
            }
        },
        "animations": [{
            "id": "c1",
            "name": "Grad",
            "pageId": "p",
            "durationMs": 1000.0,
            "delayMs": 0.0,
            "repeat": "once",
            "tracks": [{
                "nodeId": "r",
                "keyframes": [
                    { "timeMs": 0.0, "easing": { "kind": "linear" }, "value": pose_start },
                    { "timeMs": 1000.0, "easing": { "kind": "linear" }, "value": pose_end }
                ]
            }]
        }]
    })
    .to_string();
    let doc: Document = serde_json::from_str(&doc_json).unwrap();
    doc.validate()
        .expect("angular + hidden diamond animation must validate");
    let (mid, _) = sample_validated(
        &doc,
        &Sample {
            clip_id: "c1".into(),
            time_ms: 500.0,
        },
        None,
    )
    .expect("mid-frame angular + diamond sample must succeed");
    assert_eq!(mid.nodes["r"].fills[0].kind, "angular");
    assert!((mid.nodes["r"].fills[0].angle - 90.0).abs() < 1e-6);
    assert_eq!(mid.nodes["r"].fills[1].kind, "diamond");
    assert!((mid.nodes["r"].fills[1].angle - 45.0).abs() < 1e-6);
}

#[test]
fn spring_and_overshoot_easing_clamps_glass_effects_and_unmanaged_colors() {
    let start_pose = json!({
        "kind": "rectangle",
        "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        "width": 100.0,
        "height": 100.0,
        "opacity": 1.0,
        "radii": [0.0, 0.0, 0.0, 0.0],
        "smoothing": 0.0,
        "strokes": [],
        "fills": [{ "id": "f1", "kind": "solid", "color": "#000000", "opacity": 1.0, "visible": true }],
        "effects": [
            {
                "id": "g1",
                "kind": "glass",
                "visible": true,
                "radius": 2.0,
                "color": "#ffffff",
                "opacity": 1.0,
                "glass": {
                    "depth": 0.0,
                    "refraction": 0.0,
                    "dispersion": 0.0,
                    "lightAngle": 0.0,
                    "lightIntensity": 0.0,
                    "bevelSize": 0.001,
                    "splay": 0.0
                }
            },
            {
                "id": "t1",
                "kind": "texture",
                "visible": true,
                "radius": 0.0,
                "color": "#ffffff",
                "opacity": 1.0,
                "texture": { "noiseSize": [0.1, 0.1], "clipToShape": true }
            },
            {
                "id": "z1",
                "kind": "zoom-blur",
                "visible": true,
                "radius": 0.0,
                "color": "#ffffff",
                "opacity": 1.0,
                "zoomBlur": { "amount": 0.0, "center": [0.5, 0.5] }
            },
            {
                "id": "b1",
                "kind": "blur",
                "visible": true,
                "radius": 4.0,
                "color": "#ffffff",
                "opacity": 1.0,
                "gradientBlur": { "start": [0.0, 0.0], "end": [1.0, 1.0], "startCount": 0.0, "endCount": 1.0 }
            }
        ]
    });
    let end_pose = json!({
        "kind": "rectangle",
        "transform": [1.0, 0.0, 0.0, 1.0, 40.0, 0.0],
        "width": 100.0,
        "height": 100.0,
        "opacity": 1.0,
        "radii": [0.0, 0.0, 0.0, 0.0],
        "smoothing": 0.0,
        "strokes": [],
        "fills": [{ "id": "f1", "kind": "solid", "color": "#ffffff", "opacity": 1.0, "visible": true }],
        "effects": [
            {
                "id": "g1",
                "kind": "glass",
                "visible": true,
                "radius": 6.0,
                "color": "#ffffff",
                "opacity": 1.0,
                "glass": {
                    "depth": 20.0,
                    "refraction": 1.0,
                    "dispersion": 1.0,
                    "lightAngle": 360.0,
                    "lightIntensity": 1.0,
                    "bevelSize": 16.0,
                    "splay": 1.0
                }
            },
            {
                "id": "t1",
                "kind": "texture",
                "visible": true,
                "radius": 0.0,
                "color": "#ffffff",
                "opacity": 1.0,
                "texture": { "noiseSize": [500.0, 500.0], "clipToShape": true }
            },
            {
                "id": "z1",
                "kind": "zoom-blur",
                "visible": true,
                "radius": 0.0,
                "color": "#ffffff",
                "opacity": 1.0,
                "zoomBlur": { "amount": 1000.0, "center": [0.5, 0.5] }
            },
            {
                "id": "b1",
                "kind": "blur",
                "visible": true,
                "radius": 8.0,
                "color": "#ffffff",
                "opacity": 1.0,
                "gradientBlur": { "start": [0.0, 0.0], "end": [1.0, 1.0], "startCount": 0.0, "endCount": 6.0 }
            }
        ]
    });
    let doc_json = json!({
        "schemaVersion": 25,
        "id": "anim-spring-2636",
        "name": "anim-spring-2636",
        "pages": [{ "id": "p", "name": "P", "children": ["r"], "background": "#ffffff" }],
        "nodes": {
            "r": {
                "id": "r",
                "kind": "rectangle",
                "width": 100.0,
                "height": 100.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "fills": start_pose["fills"],
                "effects": start_pose["effects"]
            }
        },
        "animations": [{
            "id": "c1",
            "name": "Spring",
            "pageId": "p",
            "durationMs": 1000.0,
            "delayMs": 0.0,
            "repeat": "once",
            "tracks": [{
                "nodeId": "r",
                "keyframes": [
                    {
                        "timeMs": 0.0,
                        "easing": { "kind": "spring", "mass": 1.0, "stiffness": 180.0, "damping": 8.0, "velocity": 0.0 },
                        "value": start_pose
                    },
                    {
                        "timeMs": 500.0,
                        "easing": { "kind": "cubic", "x1": 0.34, "y1": -0.6, "x2": 0.64, "y2": 1.8 },
                        "value": end_pose
                    },
                    {
                        "timeMs": 1000.0,
                        "easing": { "kind": "linear" },
                        "value": start_pose
                    }
                ]
            }]
        }]
    })
    .to_string();
    let mut engine = Engine::new();
    engine.load_document(&doc_json).unwrap();
    for t in [150.0, 300.0, 650.0, 850.0] {
        let opts: RenderOptions = serde_json::from_value(json!({
            "pageId": "p",
            "width": 64,
            "height": 64,
            "transparent": false,
            "grid": false,
            "rasterProfile": "analytic",
            "view": { "x": 0.0, "y": 0.0, "zoom": 0.5 },
            "animation": { "clipId": "c1", "timeMs": t }
        }))
        .unwrap();
        let rgba = engine
            .render(&opts)
            .unwrap_or_else(|e| panic!("overshoot frame at {t}ms failed: {e}"));
        assert_eq!(rgba.len(), 64 * 64 * 4);
    }
}

#[test]
fn sketch_display_p3_mid_frame_preserves_static_color_without_brightening() {
    let doc_json = json!({
        "schemaVersion": 25,
        "id": "anim-p3-2636",
        "name": "anim-p3-2636",
        "colorManagement": {
            "documentSpace": "display-p3",
            "referenceWhiteNits": 203.0,
            "peakLuminanceNits": 1000.0,
            "compositingSpace": "display-p3"
        },
        "pages": [{ "id": "p", "name": "P", "children": ["r"], "background": "#ffffff" }],
        "nodes": {
            "r": {
                "id": "r",
                "kind": "rectangle",
                "width": 40.0,
                "height": 40.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "fills": [{ "id": "f1", "kind": "solid", "color": "#808080", "opacity": 1.0, "visible": true }]
            }
        },
        "animations": [{
            "id": "c1",
            "name": "P3",
            "pageId": "p",
            "durationMs": 1000.0,
            "delayMs": 0.0,
            "repeat": "once",
            "tracks": [{
                "nodeId": "r",
                "keyframes": [
                    {
                        "timeMs": 0.0,
                        "easing": { "kind": "linear" },
                        "value": {
                            "kind": "rectangle",
                            "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                            "width": 40.0,
                            "height": 40.0,
                            "opacity": 1.0,
                            "radii": [0.0, 0.0, 0.0, 0.0],
                            "smoothing": 0.0,
                            "fills": [{ "id": "f1", "kind": "solid", "color": "#808080", "opacity": 1.0, "visible": true }],
                            "strokes": [],
                            "effects": []
                        }
                    },
                    {
                        "timeMs": 1000.0,
                        "easing": { "kind": "linear" },
                        "value": {
                            "kind": "rectangle",
                            "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                            "width": 40.0,
                            "height": 40.0,
                            "opacity": 1.0,
                            "radii": [0.0, 0.0, 0.0, 0.0],
                            "smoothing": 0.0,
                            "fills": [{ "id": "f1", "kind": "solid", "color": "#808080", "opacity": 1.0, "visible": true }],
                            "strokes": [],
                            "effects": []
                        }
                    }
                ]
            }]
        }]
    })
    .to_string();
    let mut engine = Engine::new();
    engine.load_document(&doc_json).unwrap();
    let render_at = |engine: &mut Engine, t: f64| {
        let opts: RenderOptions = serde_json::from_value(json!({
            "pageId": "p",
            "width": 40,
            "height": 40,
            "transparent": false,
            "grid": false,
            "rasterProfile": "analytic",
            "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
            "animation": { "clipId": "c1", "timeMs": t }
        }))
        .unwrap();
        let rgba = engine.render(&opts).unwrap();
        let idx = (20 * 40 + 20) * 4;
        [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]]
    };
    let px0 = render_at(&mut engine, 0.0);
    let px500 = render_at(&mut engine, 500.0);
    let px1000 = render_at(&mut engine, 1000.0);
    assert_eq!(px0, [128, 128, 128, 255]);
    assert_eq!(px500, px0, "Display P3 mid-frame must not brighten");
    assert_eq!(px1000, px0);
}

#[test]
fn in_place_180_rotation_rotates_around_layer_center_without_orbital_drift() {
    // 100x100 square centered at (50, 50): 0 deg is [1,0,0,1,0,0],
    // 180 deg around center (50, 50) is [-1,0,0,-1,100,100].
    let doc_json = json!({
        "schemaVersion": 25,
        "id": "anim-rot-2636",
        "name": "anim-rot-2636",
        "pages": [{ "id": "p", "name": "P", "children": ["r"], "background": "#ffffff" }],
        "nodes": {
            "r": {
                "id": "r",
                "kind": "rectangle",
                "width": 100.0,
                "height": 100.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "fills": [{ "id": "f1", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true }]
            }
        },
        "animations": [{
            "id": "c1",
            "name": "Spin",
            "pageId": "p",
            "durationMs": 1000.0,
            "delayMs": 0.0,
            "repeat": "once",
            "tracks": [{
                "nodeId": "r",
                "keyframes": [
                    {
                        "timeMs": 0.0,
                        "easing": { "kind": "linear" },
                        "value": {
                            "kind": "rectangle",
                            "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                            "width": 100.0,
                            "height": 100.0,
                            "opacity": 1.0,
                            "radii": [0.0, 0.0, 0.0, 0.0],
                            "smoothing": 0.0,
                            "fills": [],
                            "strokes": [],
                            "effects": []
                        }
                    },
                    {
                        "timeMs": 1000.0,
                        "easing": { "kind": "linear" },
                        "value": {
                            "kind": "rectangle",
                            "transform": [-1.0, 0.0, 0.0, -1.0, 100.0, 100.0],
                            "width": 100.0,
                            "height": 100.0,
                            "opacity": 1.0,
                            "radii": [0.0, 0.0, 0.0, 0.0],
                            "smoothing": 0.0,
                            "fills": [],
                            "strokes": [],
                            "effects": []
                        }
                    }
                ]
            }]
        }]
    })
    .to_string();
    let doc: Document = serde_json::from_str(&doc_json).unwrap();
    let (mid, _) = sample_validated(
        &doc,
        &Sample {
            clip_id: "c1".into(),
            time_ms: 500.0,
        },
        None,
    )
    .unwrap();
    let m = mid.nodes["r"].transform;
    let center = m.point(crate::math::Point::new(50.0, 50.0));
    assert!(
        (center.x - 50.0).abs() < 1e-6 && (center.y - 50.0).abs() < 1e-6,
        "layer center drifted to ({}, {}), transform={:?}",
        center.x,
        center.y,
        m.0
    );
}
