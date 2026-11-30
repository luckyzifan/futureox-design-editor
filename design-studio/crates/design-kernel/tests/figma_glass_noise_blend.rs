use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{Value, json};

fn opts(profile: &str) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": "p",
        "width": 64,
        "height": 64,
        "transparent": false,
        "rasterProfile": profile,
        "view": {"x": 0, "y": 0, "zoom": 1}
    }))
    .unwrap()
}

fn render(doc: &Value, profile: &str) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    engine.render(&opts(profile)).unwrap()
}

#[test]
fn non_rectangular_and_smoothed_glass_splay_widens_specular_lobe_without_zero_drift() {
    for shape in [
        json!({"id": "lens", "kind": "ellipse", "width": 44, "height": 44, "transform": [1, 0, 0, 1, 10, 10]}),
        json!({"id": "lens", "kind": "rectangle", "width": 44, "height": 44, "transform": [1, 0, 0, 1, 10, 10], "radii": [12, 12, 12, 12], "smoothing": 0.6}),
    ] {
        let make = |splay: Option<f64>| {
            let mut glass = json!({
                "depth": 8.0,
                "refraction": 0.45,
                "dispersion": 0.25,
                "lightAngle": 45.0,
                "lightIntensity": 0.85
            });
            if let Some(v) = splay {
                glass["splay"] = json!(v);
            }
            let mut lens = shape.clone();
            lens["fills"] = json!([]);
            lens["effects"] = json!([{"kind": "glass", "radius": 2.0, "color": "#000000", "glass": glass}]);
            json!({
                "schemaVersion": 5,
                "id": "00000000-0000-4000-8000-000000000001",
                "name": "glass-splay",
                "colorManagement": {"documentSpace": "srgb", "referenceWhiteNits": 203, "peakLuminanceNits": 1000},
                "pages": [{"id": "p", "name": "Page", "children": ["bg", "lens"], "background": "#223344"}],
                "nodes": {
                    "bg": {"id": "bg", "kind": "rectangle", "width": 32, "height": 64, "fills": [{"kind": "solid", "color": "#182838"}]},
                    "lens": lens
                }
            })
        };
        let baseline = render(&make(None), "figmaSubpixel");
        let explicit_zero = render(&make(Some(0.0)), "figmaSubpixel");
        assert_eq!(baseline, explicit_zero, "splay=0 must stay bit-identical to omitted splay");

        let splayed = render(&make(Some(0.8)), "figmaSubpixel");
        assert_ne!(baseline, splayed, "positive splay must widen specular lobe on non-GlassShape lenses");
        let luma_sum = |bytes: &[u8]| -> u64 {
            bytes
                .chunks_exact(4)
                .map(|px| u64::from(px[0]) + u64::from(px[1]) + u64::from(px[2]))
                .sum()
        };
        assert!(
            luma_sum(&splayed) > luma_sum(&baseline),
            "wider splay angular lobe must increase specular rim energy"
        );
    }
}

#[test]
fn stacked_ellipse_and_smoothed_glass_lenses_omit_rear_optics_under_foreground_lens() {
    let glass = json!({
        "kind": "glass",
        "radius": 2.0,
        "color": "#000000",
        "glass": {"depth": 7.0, "refraction": 0.75, "dispersion": 0.5, "lightAngle": 35.0, "lightIntensity": 0.85, "splay": 0.5}
    });
    let doc = json!({
        "schemaVersion": 5,
        "id": "00000000-0000-4000-8000-000000000002",
        "name": "stacked-ellipse-glass",
        "colorManagement": {"documentSpace": "srgb", "referenceWhiteNits": 203, "peakLuminanceNits": 1000},
        "pages": [{"id": "p", "name": "Page", "children": ["stripe", "rear", "front"], "background": "#334455"}],
        "nodes": {
            "stripe": {"id": "stripe", "kind": "rectangle", "width": 24, "height": 64, "transform": [1, 0, 0, 1, 20, 0], "fills": [{"kind": "solid", "color": "#ddeeff"}]},
            "rear": {"id": "rear", "kind": "ellipse", "width": 40, "height": 40, "transform": [1, 0, 0, 1, 6, 12],
                "fills": [{"kind": "solid", "color": "#ff2018", "opacity": 0.25}], "effects": [glass]},
            "front": {"id": "front", "kind": "ellipse", "width": 40, "height": 40, "transform": [1, 0, 0, 1, 6, 12],
                "fills": [], "effects": [glass]}
        }
    });
    let mut expected = doc.clone();
    expected["nodes"]["rear"]["effects"] = json!([]);
    assert_eq!(
        render(&doc, "figmaSubpixel"),
        render(&expected, "figmaSubpixel"),
        "coincident rear ellipse glass must contribute only its tint fill under front ellipse glass"
    );

    let mut shifted = doc.clone();
    shifted["nodes"]["front"]["transform"] = json!([1, 0, 0, 1, 18, 12]);
    let mut engine = Engine::new();
    engine.load_document(&shifted.to_string()).unwrap();
    let compiled = engine.compile_gpu(&opts("figmaSubpixel")).unwrap();
    assert_eq!(
        compiled.nodes["rear"].optical_prefix_next.as_deref(),
        Some("front")
    );
}

#[test]
fn drop_shadow_and_inner_shadow_honor_per_effect_blend_modes() {
    let make_drop = |blend: Option<&str>| {
        let mut fx = json!({
            "kind": "shadow",
            "radius": 0.0,
            "x": 14.0,
            "y": 0.0,
            "spread": 0.0,
            "color": "#4080c0",
            "opacity": 0.6
        });
        if let Some(m) = blend {
            fx["blend"] = json!(m);
        }
        json!({
            "schemaVersion": 5,
            "id": "00000000-0000-4000-8000-000000000003",
            "name": "effect-blend",
            "pages": [{"id": "p", "name": "Page", "children": ["card"], "background": "#e0a060"}],
            "nodes": {
                "card": {
                    "id": "card",
                    "kind": "rectangle",
                    "width": 20,
                    "height": 24,
                    "transform": [1, 0, 0, 1, 8, 20],
                    "fills": [{"kind": "solid", "color": "#ffffff"}],
                    "effects": [fx]
                }
            }
        })
    };
    for profile in ["figmaSubpixel", "analytic"] {
        let normal = render(&make_drop(None), profile);
        let multiply = render(&make_drop(Some("multiply")), profile);
        let screen = render(&make_drop(Some("screen")), profile);
        // Sample inside the shifted shadow region (x=34, y=32) outside the white card (x=8..28).
        let idx = (32 * 64 + 34) * 4;
        assert!(
            multiply[idx] < normal[idx] && multiply[idx + 1] < normal[idx + 1],
            "multiply drop shadow must darken colored backdrop vs normal in {profile}"
        );
        assert!(
            screen[idx] > normal[idx] && screen[idx + 1] > normal[idx + 1],
            "screen drop shadow must lighten colored backdrop vs normal in {profile}"
        );
    }

    let make_inner = |blend: &str| {
        json!({
            "schemaVersion": 5,
            "id": "00000000-0000-4000-8000-000000000004",
            "name": "inner-blend",
            "pages": [{"id": "p", "name": "Page", "children": ["card"], "background": "#ffffff"}],
            "nodes": {
                "card": {
                    "id": "card",
                    "kind": "rectangle",
                    "width": 32,
                    "height": 32,
                    "transform": [1, 0, 0, 1, 16, 16],
                    "fills": [{"kind": "solid", "color": "#8090a0"}],
                    "effects": [{
                        "kind": "inner-shadow",
                        "radius": 0.0,
                        "x": 8.0,
                        "y": 0.0,
                        "spread": 0.0,
                        "color": "#6080c0",
                        "opacity": 0.75,
                        "blend": blend
                    }]
                }
            }
        })
    };
    let inner_mul = render(&make_inner("multiply"), "figmaSubpixel");
    let inner_scr = render(&make_inner("screen"), "figmaSubpixel");
    let rim = (32 * 64 + 20) * 4;
    assert!(inner_mul[rim] < inner_scr[rim] && inner_mul[rim + 2] < inner_scr[rim + 2]);
}

#[test]
fn structured_noise_modes_render_and_validate_cleanly() {
    let make_noise = |noise: Value, blend: Option<&str>| {
        let mut fx = json!({
            "kind": "noise",
            "radius": 0.0,
            "x": 0.0,
            "y": 0.0,
            "spread": 0.0,
            "color": "#102030",
            "opacity": 0.55,
            "amount": 1.0,
            "noise": noise
        });
        if let Some(m) = blend {
            fx["blend"] = json!(m);
        }
        json!({
            "schemaVersion": 5,
            "id": "00000000-0000-4000-8000-000000000005",
            "name": "structured-noise",
            "pages": [{"id": "p", "name": "Page", "children": ["card"], "background": "#ffffff"}],
            "nodes": {
                "card": {
                    "id": "card",
                    "kind": "rectangle",
                    "width": 48,
                    "height": 48,
                    "transform": [1, 0, 0, 1, 8, 8],
                    "fills": [{"kind": "solid", "color": "#7090b0"}],
                    "effects": [fx]
                }
            }
        })
    };

    let zero_density = render(
        &make_noise(json!({"mode": "mono", "noiseSize": 2.0, "density": 0.0}), None),
        "figmaSubpixel",
    );
    let mut plain = make_noise(json!({"mode": "mono", "noiseSize": 2.0, "density": 0.0}), None);
    plain["nodes"]["card"]["effects"] = json!([]);
    assert_eq!(zero_density, render(&plain, "figmaSubpixel"), "density=0 noise must be identity");

    let mono = render(
        &make_noise(json!({"mode": "mono", "noiseSize": 2.0, "density": 0.7}), Some("normal")),
        "figmaSubpixel",
    );
    let duotone = render(
        &make_noise(
            json!({"mode": "duotone", "noiseSize": 2.0, "density": 0.7, "secondaryColor": "#ffe060", "secondaryOpacity": 0.8}),
            Some("overlay"),
        ),
        "figmaSubpixel",
    );
    let multitone = render(
        &make_noise(json!({"mode": "multitone", "noiseSize": 2.0, "density": 1.0}), None),
        "figmaSubpixel",
    );
    assert_ne!(mono, zero_density);
    assert_ne!(mono, duotone);
    assert_ne!(duotone, multitone);

    // Invalid combinations must be rejected by kernel validation.
    for invalid in [
        make_noise(json!({"mode": "mono", "noiseSize": 2.0, "density": 0.5, "secondaryColor": "#ffffff"}), None),
        {
            let mut bad = plain.clone();
            bad["nodes"]["card"]["effects"] = json!([{"kind": "blur", "radius": 4.0, "color": "#000000", "blend": "multiply"}]);
            bad
        },
        {
            let mut bad = plain;
            bad["nodes"]["card"]["effects"] = json!([{"kind": "shadow", "radius": 4.0, "color": "#000000", "blend": "pass-through"}]);
            bad
        },
    ] {
        let mut engine = Engine::new();
        assert!(engine.load_document(&invalid.to_string()).is_err());
    }
}
