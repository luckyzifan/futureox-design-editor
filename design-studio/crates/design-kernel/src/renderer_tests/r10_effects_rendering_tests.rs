use super::*;
use serde_json::json;

fn render_doc(doc: serde_json::Value, width: u32, height: u32, profile: &str) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p",
        "width": width,
        "height": height,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
        "transparent": true,
        "grid": false,
        "rasterProfile": profile
    }))
    .unwrap();
    engine.render(&options).unwrap()
}

fn px(buf: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * width + x) * 4) as usize;
    [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
}

#[test]
fn r10_progressive_layer_blur_varies_smoothly_and_supports_normalized_counts() {
    let make_frame = |blur_fx: serde_json::Value| {
        json!({
            "schemaVersion": 38,
            "id": "prog",
            "name": "prog",
            "pages": [{"id": "p", "name": "p", "children": ["f"], "background": "#ffffff"}],
            "nodes": {
                "f": {
                    "id": "f", "kind": "frame", "width": 100.0, "height": 100.0, "clip": true,
                    "fills": [{"kind": "solid", "color": "#000000"}],
                    "children": ["l"],
                    "effects": [blur_fx]
                },
                "l": {
                    "id": "l", "kind": "rectangle", "width": 50.0, "height": 100.0,
                    "fills": [{"kind": "solid", "color": "#ffffff"}]
                }
            }
        })
    };
    for profile in ["figma", "analytic"] {
        let uniform4 = render_doc(
            make_frame(json!({"kind": "blur", "radius": 4.0, "color": "#000000", "visible": true})),
            100,
            100,
            profile,
        );
        let uniform24 = render_doc(
            make_frame(
                json!({"kind": "blur", "radius": 24.0, "color": "#000000", "visible": true}),
            ),
            100,
            100,
            profile,
        );
        // Figma encoding: radius=1, startCount=4, endCount=24
        let prog = render_doc(
            make_frame(json!({
                "kind": "blur", "radius": 1.0, "color": "#000000", "visible": true,
                "gradientBlur": {"start": [50.0, 0.0], "end": [50.0, 100.0], "startCount": 4.0, "endCount": 24.0, "smooth": true}
            })),
            100,
            100,
            profile,
        );
        // At y=10 (near start), x=48 (2px left of white/black step) must be close to 4px blur, NOT saturated to 24px!
        let u4_top = px(&uniform4, 100, 48, 10)[0] as i32;
        let u24_top = px(&uniform24, 100, 48, 10)[0] as i32;
        let p_top = px(&prog, 100, 48, 10)[0] as i32;
        let p_bot = px(&prog, 100, 48, 90)[0] as i32;
        assert!(
            (p_top - u4_top).abs() < 35 && p_top > u24_top + 25,
            "[{profile}] top saturated: p_top={p_top} u4={u4_top} u24={u24_top}"
        );
        assert!(
            p_top > p_bot + 20,
            "[{profile}] blur did not increase from top to bottom: p_top={p_top} p_bot={p_bot}"
        );

        // Normalized encoding: radius=24, startCount=0, endCount=1 must blur near bottom (not 0% blur).
        let norm = render_doc(
            make_frame(json!({
                "kind": "blur", "radius": 24.0, "color": "#000000", "visible": true,
                "gradientBlur": {"start": [50.0, 0.0], "end": [50.0, 100.0], "startCount": 0.0, "endCount": 1.0, "smooth": true}
            })),
            100,
            100,
            profile,
        );
        let n_top = px(&norm, 100, 48, 5)[0];
        let n_bot = px(&norm, 100, 48, 90)[0];
        assert!(
            n_top >= 230 && n_bot < 200,
            "[{profile}] normalized 0..1 progressive blur failed: n_top={n_top} n_bot={n_bot}"
        );
    }
}

#[test]
fn r10_shadow_knockout_applies_to_clipped_frames_containers_and_gradients() {
    let shadow = json!({
        "kind": "shadow", "visible": true, "x": 0.0, "y": 0.0, "radius": 0.0, "spread": 10.0,
        "color": "#ff0000", "opacity": 1.0, "showShadowBehindNode": false
    });
    let cases = [
        (
            "clipped-frame",
            json!({
                "n": {
                    "id": "n", "kind": "frame", "width": 60.0, "height": 60.0, "clip": true,
                    "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 20.0],
                    "fills": [{"kind": "solid", "color": "#0000ff", "opacity": 0.5}],
                    "effects": [shadow]
                }
            }),
        ),
        (
            "frame-with-child",
            json!({
                "n": {
                    "id": "n", "kind": "frame", "width": 60.0, "height": 60.0, "clip": true,
                    "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 20.0],
                    "fills": [{"kind": "solid", "color": "#0000ff", "opacity": 0.5}],
                    "children": ["c"],
                    "effects": [shadow]
                },
                "c": {
                    "id": "c", "kind": "rectangle", "width": 10.0, "height": 10.0,
                    "fills": [{"kind": "solid", "color": "#00ff00"}]
                }
            }),
        ),
        (
            "gradient-rect",
            json!({
                "n": {
                    "id": "n", "kind": "rectangle", "width": 60.0, "height": 60.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 20.0],
                    "fills": [{
                        "kind": "linear", "color": "#0000ff", "opacity": 0.5, "angle": 0.0,
                        "stops": [{"offset": 0.0, "color": "#0000ff"}, {"offset": 1.0, "color": "#0000ff"}]
                    }],
                    "effects": [shadow]
                }
            }),
        ),
    ];
    for (label, nodes) in cases {
        let doc = json!({
            "schemaVersion": 4, "id": label, "name": label,
            "pages": [{"id": "p", "name": "p", "children": ["n"], "background": "#ffffff"}],
            "nodes": nodes
        });
        let rgba = render_doc(doc, 100, 100, "figma");
        // Interior (50, 50) must have NO red shadow bleeding behind translucent blue fill!
        let inside = px(&rgba, 100, 50, 50);
        assert!(
            inside[0] == 0 && inside[2] >= 250 && (inside[3] as i32 - 128).abs() <= 2,
            "[{label}] red shadow leaked behind translucent fill: inside={inside:?}"
        );
        // Outer spread ring (15, 50) must have full-opacity red shadow (not halved to 128)!
        let outside = px(&rgba, 100, 15, 50);
        assert_eq!(
            outside,
            [255, 0, 0, 255],
            "[{label}] outer shadow was attenuated: outside={outside:?}"
        );
    }
}

#[test]
fn r10_zoom_blur_outset_keeps_off_center_rays_continuous_and_bounded() {
    let doc = json!({
        "schemaVersion": 38, "id": "zoom", "name": "zoom",
        "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
        "nodes": {
            "r": {
                "id": "r", "kind": "rectangle", "width": 400.0, "height": 100.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 50.0],
                "fills": [{"kind": "solid", "color": "#ff0000"}],
                "effects": [{
                    "kind": "zoom-blur", "color": "#000000", "visible": true,
                    "zoomBlur": {"center": [0.0, 0.5], "amount": 40.0}
                }]
            }
        }
    });
    let rgba = render_doc(doc, 720, 200, "analytic");
    // Previously clipped at x=420+122=542 (alpha dropped from ~147 to 0 at x=545).
    let before = px(&rgba, 720, 540, 100);
    let after = px(&rgba, 720, 560, 100);
    assert!(
        before[3] > 50 && after[3] > 50 && (before[3] as i32 - after[3] as i32).abs() < 40,
        "zoom blur ray hard-clipped: before(540)={before:?} after(560)={after:?}"
    );
    // Host safety budget: extreme zoom blur stays capped cleanly.
    let extreme: Node = serde_json::from_value(json!({
        "id": "x", "kind": "rectangle", "width": 400.0, "height": 100.0,
        "effects": [{"kind": "zoom-blur", "color": "#000000", "visible": true, "zoomBlur": {"center": [-100.0, 0.5], "amount": 1000.0}}]
    }))
    .unwrap();
    let outset = extreme.effect_outset(1.0);
    assert!(
        outset.is_finite() && outset <= 3005.0,
        "unbounded outset={outset}"
    );
}

#[test]
fn r10_duotone_noise_opacity_zero_emits_zero_secondary_noise() {
    let doc = json!({
        "schemaVersion": 4, "id": "duo", "name": "duo",
        "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
        "nodes": {
            "r": {
                "id": "r", "kind": "rectangle", "width": 64.0, "height": 64.0,
                "fills": [{"kind": "solid", "color": "#000000"}],
                "effects": [{
                    "kind": "noise", "visible": true,
                    "color": "#ff0000", "opacity": 0.0,
                    "noise": {
                        "mode": "duotone", "density": 1.0,
                        "noiseSize": [2.0, 2.0], "secondaryColor": "#00ff00"
                    }
                }]
            }
        }
    });
    let rgba = render_doc(doc, 64, 64, "figma");
    let max_g = rgba.chunks_exact(4).map(|p| p[1]).max().unwrap_or(0);
    let max_r = rgba.chunks_exact(4).map(|p| p[0]).max().unwrap_or(0);
    assert_eq!(
        (max_r, max_g),
        (0, 0),
        "duotone noise leaked with opacity=0"
    );
}

#[test]
fn r10_sketch_fade_subpixel_unrotated_edge_preserves_coverage() {
    let make = |with_fade: bool| {
        let mut node = json!({
            "id": "r", "kind": "rectangle", "width": 20.0, "height": 20.0,
            "transform": [1.0, 0.0, 0.0, 1.0, 10.5, 10.0],
            "fills": [{"kind": "solid", "color": "#ff0000"}]
        });
        if with_fade {
            node["sketchFade"] = json!({
                "enabled": true, "radial": false,
                "from": [0.0, 0.5], "to": [1.0, 0.5], "ellipse": 0.0,
                "stops": [{"position": 0.0, "alpha": 1.0}, {"position": 1.0, "alpha": 1.0}]
            });
        }
        json!({
            "schemaVersion": 38, "id": "fade", "name": "fade",
            "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
            "nodes": { "r": node }
        })
    };
    let plain = render_doc(make(false), 48, 48, "analytic");
    let faded = render_doc(make(true), 48, 48, "analytic");
    let plain_edge = px(&plain, 48, 10, 20)[3];
    let faded_edge = px(&faded, 48, 10, 20)[3];
    assert!(
        plain_edge >= 120 && (faded_edge as i32 - plain_edge as i32).abs() <= 2,
        "SketchFade halved unrotated subpixel edge coverage: plain={plain_edge} faded={faded_edge}"
    );
}
