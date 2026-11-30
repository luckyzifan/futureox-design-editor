use futureox_design_gpu::{Backends, NativeGpu};
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{Value, json};

fn assert_cpu_metal_parity(gpu: &mut NativeGpu, doc: &Value, profile: &str) {
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p",
        "width": 72,
        "height": 72,
        "transparent": false,
        "rasterProfile": profile,
        "view": {"x": 0, "y": 0, "zoom": 1}
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let scene = engine.compile_gpu(&options).unwrap();
    let cpu = engine.render(&options).unwrap();
    let native = gpu.render(&scene).unwrap();
    let max_diff = cpu
        .iter()
        .zip(&native.rgba)
        .map(|(a, b)| a.abs_diff(*b))
        .max()
        .unwrap_or(0);
    let diff_pixels = cpu
        .chunks_exact(4)
        .zip(native.rgba.chunks_exact(4))
        .filter(|(a, b)| a != b)
        .count();
    assert_eq!(
        (max_diff, diff_pixels),
        (0, 0),
        "Apple Metal / CPU diverged in profile {profile} for {}",
        doc["name"]
    );
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn metal_matches_cpu_for_splayed_ellipse_glass_stacked_lenses_blended_shadows_and_noise() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();

    // 1. Splayed ellipse + corner-smoothed glass & stacked non-rectangular glass lenses
    let splayed_glass = json!({
        "schemaVersion": 5,
        "id": "00000000-0000-4000-8000-000000000011",
        "name": "metal-splayed-ellipse-stacked-glass",
        "colorManagement": {"documentSpace": "srgb", "referenceWhiteNits": 203, "peakLuminanceNits": 1000},
        "pages": [{"id": "p", "name": "p", "children": ["stripe", "rear", "front"], "background": "#253545"}],
        "nodes": {
            "stripe": {"id": "stripe", "kind": "rectangle", "width": 24, "height": 72, "transform": [1, 0, 0, 1, 24, 0],
                "fills": [{"kind": "solid", "color": "#e8f2ff"}]},
            "rear": {"id": "rear", "kind": "ellipse", "width": 44, "height": 44, "transform": [1, 0, 0, 1, 8, 14],
                "fills": [{"kind": "solid", "color": "#ff3020", "opacity": 0.25}],
                "effects": [{"kind": "glass", "radius": 2.0, "color": "#000000", "glass": {
                    "depth": 8.0, "refraction": 0.55, "dispersion": 0.35, "lightAngle": 42.0, "lightIntensity": 0.8, "splay": 0.75
                }}]},
            "front": {"id": "front", "kind": "rectangle", "width": 44, "height": 44, "transform": [1, 0, 0, 1, 20, 14],
                "radii": [14, 14, 14, 14], "smoothing": 0.6, "fills": [],
                "effects": [{"kind": "glass", "radius": 2.0, "color": "#000000", "glass": {
                    "depth": 8.0, "refraction": 0.55, "dispersion": 0.35, "lightAngle": 42.0, "lightIntensity": 0.8, "splay": 0.75
                }}]}
        }
    });
    assert_cpu_metal_parity(&mut gpu, &splayed_glass, "figmaSubpixel");

    // 2. Blended drop shadows (multiply + screen) + blended inner shadow (overlay) over colored backdrop:
    //    - Managed float RNE tier ("figmaSubpixel") must be 0-code exact even with soft blur radii.
    //    - Unmanaged Rgba8Unorm tier ("figma") is 0-code exact at sharp radius=0 and <=1 LSB under hardware UNORM8 blur.
    for (managed, radius, max_allowed) in [(true, 4.0, 0_u8), (false, 0.0, 0_u8), (false, 4.0, 1_u8)] {
        let mut doc = json!({
            "schemaVersion": 5,
            "id": "00000000-0000-4000-8000-000000000012",
            "name": format!("metal-blended-shadows-managed-{managed}-r{radius}"),
            "pages": [{"id": "p", "name": "p", "children": ["banner", "card"], "background": "#df9f65"}],
            "nodes": {
                "banner": {"id": "banner", "kind": "rectangle", "width": 72, "height": 36, "transform": [1, 0, 0, 1, 0, 18],
                    "fills": [{"kind": "solid", "color": "#5588bb"}]},
                "card": {
                    "id": "card", "kind": "rectangle", "width": 32, "height": 32, "transform": [1, 0, 0, 1, 16, 16],
                    "radii": [6, 6, 6, 6],
                    "fills": [{"kind": "solid", "color": "#d8e4f0"}],
                    "effects": [
                        {"kind": "inner-shadow", "radius": radius, "x": 2.0, "y": 2.0, "spread": 0.0, "color": "#204080", "opacity": 0.65, "blend": "overlay"},
                        {"kind": "shadow", "radius": radius, "x": 6.0, "y": 5.0, "spread": 0.0, "color": "#302050", "opacity": 0.6, "blend": "multiply"},
                        {"kind": "shadow", "radius": radius, "x": -5.0, "y": -4.0, "spread": 0.0, "color": "#ffd080", "opacity": 0.5, "blend": "screen"}
                    ]
                }
            }
        });
        if managed {
            doc["colorManagement"] =
                json!({"documentSpace": "srgb", "referenceWhiteNits": 203, "peakLuminanceNits": 1000});
        }
        let profile = if managed { "figmaSubpixel" } else { "figma" };
        if max_allowed == 0 {
            assert_cpu_metal_parity(&mut gpu, &doc, profile);
        } else {
            let options: RenderOptions = serde_json::from_value(json!({
                "pageId": "p", "width": 72, "height": 72, "transparent": false,
                "rasterProfile": profile, "view": {"x": 0, "y": 0, "zoom": 1}
            }))
            .unwrap();
            let mut engine = Engine::new();
            engine.load_document(&doc.to_string()).unwrap();
            let scene = engine.compile_gpu(&options).unwrap();
            let cpu = engine.render(&options).unwrap();
            let native = gpu.render(&scene).unwrap();
            let max_diff = cpu.iter().zip(&native.rgba).map(|(a, b)| a.abs_diff(*b)).max().unwrap_or(0);
            assert!(max_diff <= max_allowed, "unmanaged shadow diff {max_diff} > {max_allowed}");
        }
    }

    // 3. Multi-mode structured NOISE (mono, duotone, multitone) under rotation + custom blend
    for (name, noise, blend) in [
        ("mono", json!({"mode": "mono", "noiseSize": 2.5, "density": 0.65}), "multiply"),
        (
            "duotone",
            json!({"mode": "duotone", "noiseSize": 3.0, "density": 0.8, "secondaryColor": "#ffe070", "secondaryOpacity": 0.75}),
            "overlay",
        ),
        ("multitone", json!({"mode": "multitone", "noiseSize": 2.0, "density": 0.9}), "soft-light"),
    ] {
        let doc = json!({
            "schemaVersion": 5,
            "id": "00000000-0000-4000-8000-000000000013",
            "name": format!("metal-noise-{name}"),
            "colorManagement": {"documentSpace": "srgb", "referenceWhiteNits": 203, "peakLuminanceNits": 1000},
            "pages": [{"id": "p", "name": "p", "children": ["card"], "background": "#ffffff"}],
            "nodes": {
                "card": {
                    "id": "card", "kind": "rectangle", "width": 44, "height": 38,
                    "transform": [0.9396926, 0.3420201, -0.3420201, 0.9396926, 22.0, 10.0],
                    "radii": [8, 8, 8, 8],
                    "fills": [{"kind": "solid", "color": "#6a8caf"}],
                    "effects": [{
                        "kind": "noise",
                        "radius": 0.0, "x": 0.0, "y": 0.0, "spread": 0.0,
                        "color": "#182838", "opacity": 0.5, "amount": 1.0,
                        "blend": blend,
                        "noise": noise
                    }]
                }
            }
        });
        assert_cpu_metal_parity(&mut gpu, &doc, "figmaSubpixel");
    }
}
