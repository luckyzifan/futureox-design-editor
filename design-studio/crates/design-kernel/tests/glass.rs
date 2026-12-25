use futureox_design_kernel::{
    Engine, RenderOptions,
    blend::Pixel,
    color::{ColorOutput, ColorSpace, ToneMap},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn fixture(color: &str, managed: bool) -> Value {
    let mut doc = json!({
        "schemaVersion": 3, "id": "glass", "name": "Glass numeric contract",
        "pages": [{"id": "p", "name": "Page", "children": ["bg", "glass"], "background": "#ffffff"}],
        "nodes": {
            "bg": {"id": "bg", "kind": "rectangle", "width": 48, "height": 48,
                "fills": [{"kind": "solid", "color": color}]},
            "glass": {"id": "glass", "kind": "rectangle", "width": 31.5, "height": 31.25,
                "transform": [1, 0, 0, 1, 8.25, 8.5], "radii": [5, 5, 5, 5],
                "effects": [{"kind": "glass", "radius": 0, "amount": 0, "opacity": 0, "color": "#000000"}]}
        }
    });
    if managed {
        doc["colorManagement"] =
            json!({"documentSpace": "srgb", "referenceWhiteNits": 203, "peakLuminanceNits": 1000});
    }
    doc
}

fn options(profile: &str, scale: u32) -> RenderOptions {
    serde_json::from_value(
        json!({"pageId": "p", "width": 48 * scale, "height": 48 * scale,
        "view": {"x": 0, "y": 0, "zoom": scale}, "transparent": true, "rasterProfile": profile}),
    )
    .unwrap()
}

fn engine(doc: &Value) -> Engine {
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    engine
}

#[test]
fn coincident_lenses_preserve_rear_paint_and_restore_optics_on_separation() {
    let mut doc = fixture("#778899", true);
    doc["schemaVersion"] = json!(5);
    let glass = json!({"kind":"glass","color":"#000000","radius":1.5,"glass":{
        "depth":4.,"refraction":0.65,"lightAngle":38.,"lightIntensity":0.7,"dispersion":0.45}});
    doc["nodes"]["glass"]["effects"] = json!([glass]);
    doc["nodes"]["glass"]["fills"] = json!([{"kind":"solid","color":"#ff2018","opacity":0.25}]);
    doc["nodes"]["front"] = doc["nodes"]["glass"].clone();
    doc["nodes"]["front"]["id"] = json!("front");
    doc["nodes"]["front"]["fills"] = json!([]);
    doc["pages"][0]["children"] = json!(["bg", "glass", "front"]);
    let opts = options("figmaSubpixel", 1);
    for front in [
        glass.clone(),
        json!({"kind":"background-blur","radius":2.,"color":"#000000"}),
    ] {
        doc["nodes"]["front"]["effects"] = json!([front]);
        let mut expected = doc.clone();
        expected["nodes"]["glass"]["effects"] = json!([]);
        let actual = engine(&doc).render_linear(&opts).unwrap();
        assert_eq!(actual, engine(&expected).render_linear(&opts).unwrap());
        expected["nodes"]["glass"]["fills"] = json!([]);
        assert_ne!(actual, engine(&expected).render_linear(&opts).unwrap());
        let compiled = engine(&doc).compile_gpu(&opts).unwrap();
        assert!(compiled.nodes["glass"].effects.is_empty());
        assert_eq!(compiled.nodes["front"].effects.len(), 1);
    }
    doc["nodes"]["front"]["transform"][4] = json!(18.25);
    assert_eq!(
        engine(&doc).compile_gpu(&opts).unwrap().nodes["glass"]
            .effects
            .len(),
        1
    );
    doc["nodes"]["front"]["transform"] = doc["nodes"]["glass"]["transform"].clone();
    doc["nodes"]["glass"]["effects"] =
        json!([{"kind":"background-blur","radius":3.,"color":"#000000"}]);
    doc["nodes"]["front"]["effects"] = json!([glass]);
    assert_eq!(
        engine(&doc).compile_gpu(&opts).unwrap().nodes["glass"]
            .effects
            .len(),
        1
    );
    doc["nodes"]["glass"]["effects"] = doc["nodes"]["front"]["effects"].clone();
    doc["designSystem"] = json!({"sketchContainers":{"nodeMetadata":{"glass":{"bindings":{"sketchSourceBlur":"{}"}}}}});
    let imported = engine(&doc).compile_gpu(&opts).unwrap();
    assert_eq!(imported.nodes["glass"].effects.len(), 1);
    assert!(imported.nodes["glass"].optical_prefix_next.is_none());
}

#[test]
fn overlapping_unpainted_glass_excludes_only_the_rear_optics_from_the_next_capture() {
    let mut doc = fixture("#556677", true);
    doc["schemaVersion"] = json!(5);
    let material = json!({"kind":"glass","radius":1.,"color":"#000000","glass":{
        "depth":7.,"refraction":0.8,"dispersion":0.65,"lightIntensity":0.9,"lightAngle":205.}});
    doc["nodes"]["glass"]["effects"] = json!([material]);
    let mut front = doc["nodes"]["glass"].clone();
    front["id"] = json!("front");
    front["transform"][4] = json!(18.25);
    doc["nodes"]["front"] = front;
    doc["pages"][0]["children"] = json!(["bg", "glass", "front"]);
    let opts = options("figmaSubpixel", 1);
    for effect in [
        material.clone(),
        json!({"kind":"background-blur","color":"#000000","radius":3.}),
    ] {
        doc["nodes"]["front"]["effects"] = json!([effect]);
        let mut rear = doc.clone();
        rear["nodes"]["front"]["visible"] = json!(false);
        let mut clean = doc.clone();
        clean["nodes"]["glass"]["effects"] = json!([]);
        let mut tinted = doc.clone();
        tinted["nodes"]["glass"]["fills"] =
            json!([{"kind":"solid","color":"#ff0000","opacity":0.4}]);
        let frame = engine(&doc).render_linear(&opts).unwrap();
        let without_front = engine(&rear).render_linear(&opts).unwrap();
        let without_rear = engine(&clean).render_linear(&opts).unwrap();
        for y in 16..31 {
            for x in 23..45 {
                let i = y * 48 + x;
                assert_eq!(frame[i], without_rear[i]);
            }
        }
        for y in 0..48 {
            for x in 0..16 {
                let i = y * 48 + x;
                assert_eq!(frame[i], without_front[i]);
            }
        }
        assert!((0..48).any(|y| (0..16).any(|x| frame[y * 48 + x] != without_rear[y * 48 + x])));
        assert_eq!(
            engine(&doc).compile_gpu(&opts).unwrap().nodes["glass"]
                .optical_prefix_next
                .as_deref(),
            Some("front")
        );
        assert_eq!(
            engine(&tinted).compile_gpu(&opts).unwrap().nodes["glass"]
                .optical_prefix_next
                .as_deref(),
            Some("front")
        );
        let painted = engine(&tinted).render_linear(&opts).unwrap();
        tinted["nodes"]["glass"]["effects"] = json!([]);
        let ordinary = engine(&tinted).render_linear(&opts).unwrap();
        for y in 16..31 {
            for x in 23..45 {
                let i = y * 48 + x;
                assert_eq!(painted[i], ordinary[i]);
            }
        }
    }
}

#[test]
fn managed_zero_distortion_glass_preserves_hdr_gamut_and_alpha() {
    // Binary-exact inputs make this an equality contract, without a new
    // tolerance that could conceal RGBA8 clipping or alpha quantization.
    for (components, alpha) in [
        ("4 -0.25 0.125", 0.),
        ("4 -0.25 0.125", 0.000244140625),
        ("4 -0.25 0.125", 0.25),
        ("4 -0.25 0.125", 0.5),
        ("4 -0.25 0.125", 1.),
        ("65504 -65504 0.125", 1.),
    ] {
        let color = format!("color(srgb-linear {components} / {alpha})");
        let doc = fixture(&color, true);
        let mut plain = doc.clone();
        plain["nodes"]["glass"]["effects"] = json!([]);
        for profile in ["figma", "figmaSubpixel"] {
            let options = options(profile, 1);
            let expected = engine(&plain).render_linear(&options).unwrap();
            let actual = engine(&doc).render_linear(&options).unwrap();
            assert_eq!(actual.len(), expected.len());
            for (index, (actual, expected)) in actual.iter().zip(&expected).enumerate() {
                assert_eq!(actual, expected, "{profile}, alpha={alpha}, pixel={index}");
            }
        }
    }
}

#[test]
fn managed_refractive_glass_retains_extended_channels() {
    let mut doc = fixture("color(srgb-linear 8 -2 0.125 / 0.5)", true);
    doc["nodes"]["glass"]["effects"][0] = json!({"kind": "glass", "radius": 2.25,
        "amount": 1.5, "opacity": 0.4, "color": "#000000"});
    for profile in ["figma", "figmaSubpixel"] {
        let pixels = engine(&doc).render_linear(&options(profile, 1)).unwrap();
        let center = pixels[24 * 48 + 24];
        assert_eq!(center, Pixel([4., -1., 0.0625, 0.5]), "{profile}");
        // Fully covered edge pixels exercise nonzero refraction and lighting.
        let edge = pixels[24 * 48 + 9];
        assert!(edge.0[0] > 1. && edge.0[1] < 0., "{profile}: {edge:?}");
        assert!(
            pixels
                .iter()
                .all(|p| p.0.iter().all(|v| v.is_finite()) && (0. ..=1.).contains(&p.0[3]))
        );
    }
}

#[test]
fn managed_glass_crops_match_tiled_frames_at_export_scales() {
    let mut doc = fixture("color(srgb-linear 4 -0.25 0.125 / 0.5)", true);
    doc["nodes"]["bg"]["transform"] = json!([1, 0, 0, 1, 2, 2]);
    doc["nodes"]["bg"]["width"] = json!(44);
    doc["nodes"]["bg"]["height"] = json!(44);
    doc["nodes"]["bg"]["fills"][0]["kind"] = json!("linear");
    doc["nodes"]["bg"]["fills"][0]["stops"] = json!([
        {"offset": 0, "color": "color(srgb-linear 4 -0.25 0.125 / 0.5)"},
        {"offset": 1, "color": "color(srgb-linear 0.25 0.125 2 / 0.25)"}
    ]);
    doc["nodes"]["glass"]["effects"][0]["radius"] = json!(2.25);
    doc["nodes"]["glass"]["transform"] = json!([1, 0, 0, 1, -4, -4]);
    doc["nodes"]["glass"]["width"] = json!(47.5);
    doc["nodes"]["glass"]["height"] = json!(47.25);
    doc["nodes"]["frame"] = json!({"id": "frame", "kind": "frame", "width": 39.5, "height": 38.75,
        "transform": [1, 0, 0, 1, 4.25, 4.5], "clip": true, "children": ["glass"]});
    doc["pages"][0]["children"] = json!(["bg", "frame"]);
    // Refraction/light are zero so this checks crop/blur/coverage placement
    // without adding a new cross-origin f32 sampling tolerance.
    for profile in ["figma", "figmaSubpixel"] {
        for scale in [1, 2, 3] {
            let crop_options = options(profile, scale);
            let mut tiled_options = crop_options.clone();
            let offset = 512 - 24 * scale;
            tiled_options.width = 1024;
            tiled_options.view.x = f64::from(offset);
            let crop = engine(&doc).render_linear(&crop_options).unwrap();
            let tiled = engine(&doc).render_linear(&tiled_options).unwrap();
            for y in 0..crop_options.height as usize {
                let actual = &tiled[y * 1024 + offset as usize
                    ..y * 1024 + offset as usize + crop_options.width as usize];
                let expected =
                    &crop[y * crop_options.width as usize..(y + 1) * crop_options.width as usize];
                assert_eq!(actual, expected, "{profile}, {scale}x, row={y}");
            }
        }
    }
}

#[test]
fn managed_zero_distortion_glass_keeps_16_bit_png_export() {
    let doc = fixture("color(srgb-linear 4 0.25 2 / 0.5)", true);
    let mut plain = doc.clone();
    plain["nodes"]["glass"]["effects"] = json!([]);
    for profile in ["figma", "figmaSubpixel"] {
        for scale in [1, 2, 3] {
            let options = options(profile, scale);
            let output = ColorOutput {
                space: ColorSpace::Pq,
                tone_map: ToneMap::None,
            };
            let png = engine(&doc).render_color_png(&options, output).unwrap();
            let expected = engine(&plain).render_color_png(&options, output).unwrap();
            assert!(png == expected, "16-bit PNG differs: {profile}, {scale}x");
            let reader = png::Decoder::new(std::io::Cursor::new(&png))
                .read_info()
                .unwrap();
            assert_eq!(reader.info().bit_depth, png::BitDepth::Sixteen);
            assert_eq!(
                (reader.info().width, reader.info().height),
                (48 * scale, 48 * scale)
            );
        }
    }
}

#[test]
fn sdr_glass_keeps_the_cross_backend_materialization_baseline() {
    let mut doc = fixture("#80a0c0", false);
    doc["nodes"]["bg"]["fills"][0]["kind"] = json!("linear");
    doc["nodes"]["bg"]["fills"][0]["angle"] = json!(27);
    doc["nodes"]["bg"]["fills"][0]["opacity"] = json!(0.37);
    doc["nodes"]["bg"]["fills"][0]["stops"] = json!([
        {"offset": 0, "color": "#e63d0a"}, {"offset": 1, "color": "#1a80e6"}
    ]);
    doc["nodes"]["glass"]["effects"][0] = json!({"kind": "glass", "radius": 2.25,
        "amount": 1.5, "opacity": 0.4, "color": "#000000"});
    let hashes: Vec<_> = ["analytic", "figma", "figmaSubpixel"]
        .into_iter()
        .map(|profile| {
            let rgba = engine(&doc).render(&options(profile, 1)).unwrap();
            // All three profiles replace the semi-transparent (0.37) backdrop
            // under the glass rather than double-blending it; center alpha must
            // stay round(0.37 * 255) = 94 across every profile.
            let center = (24 * 48 + 24) * 4;
            assert_eq!(
                rgba[center + 3],
                94,
                "{profile} glass center must preserve 0.37 backdrop alpha without double-blending"
            );
            // Baseline entries are "<profile>:<sha256>". Keep that shape so the
            // frozen payloads still have to match byte for byte.
            let digest = (Sha256::digest(&rgba))
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            format!("{profile}:{digest}")
        })
        .collect();
    // The fine profiles materialize refraction and light separately. Their
    // new hashes were verified against actual WebGPU and WebGL2 readbacks,
    // plus the independent integer stage oracle in renderer_tests/memory.rs.
    // Analytic shares ordered glass, exact single-round Gaussian box stages,
    // and cross-backend backdrop replacement (CPU painter.rs, native GPU
    // draw_scalar.rs, and browser GPU renderer.ts; commit 897d20324 / #5814)
    // so semi-transparent backdrops are replaced instead of double-blended.
    assert_eq!(
        hashes,
        [
            "analytic:b988ef6fd3ea302215e8e1f41bbd886aefcf1ae41bff61b7e6dad6756cc2fe07",
            "figma:9d9683838ef4dc197dde79d554a2eeb4a6158ac068da7d6bb9b2566bc166952f",
            "figmaSubpixel:29af3b84c3446f0556bbeef0f5f111d4ab8cf10001b25c3382e09642f802faad"
        ]
    );
}

/// #2676 software reference fixture. The issue's 200×140 board, three
/// background layers and one fill-less 104×62 rounded glass layer. Without the
/// native Sketch PNG in this environment the absolute residual cannot be
/// attributed, but the composite contract is pinned exactly: deterministic
/// bytes, contained to the glass silhouette, and an isolated layer that never
/// embeds the page backdrop.
fn glass_2676_document() -> serde_json::Value {
    json!({
        "schemaVersion": 13, "id": "glass-2676", "name": "Glass 2676",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {"id": "frame", "kind": "frame", "width": 200, "height": 140, "clip": true,
                "fills": [{"kind": "solid", "color": "#ffffff"}], "children": ["blue", "yellow", "coral", "glass"]},
            "blue": {"id": "blue", "kind": "rectangle", "width": 200, "height": 140,
                "fills": [{"kind": "solid", "color": "#1438ab"}]},
            "yellow": {"id": "yellow", "kind": "rectangle", "width": 88, "height": 140,
                "transform": [1, 0, 0, 1, 112, 0], "fills": [{"kind": "solid", "color": "#e3b840"}]},
            "coral": {"id": "coral", "kind": "rectangle", "width": 118, "height": 21,
                "transform": [1, 0, 0, 1, 40, 54], "fills": [{"kind": "solid", "color": "#f54538"}]},
            "glass": {"id": "glass", "kind": "rectangle", "width": 104, "height": 62,
                "transform": [1, 0, 0, 1, 48, 39], "radii": [12, 12, 12, 12], "fills": [],
                "effects": [{"kind": "glass", "visible": true, "radius": 8, "color": "#000000",
                    "opacity": 1, "glass": {"depth": 8, "refraction": 0.55, "dispersion": 0.21,
                    "lightAngle": 45, "lightIntensity": 0.5}}]}
        }
    })
}

#[test]
fn fill_less_glass_composite_is_deterministic_and_contained() {
    use futureox_design_kernel::export::RegionRequest;
    let doc = glass_2676_document();
    let opts: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 200, "height": 140,
        "view": {"x": 0, "y": 0, "zoom": 1}, "transparent": false, "rasterProfile": "analytic"
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let actual = engine.render(&opts).unwrap();
    let again = engine.render(&opts).unwrap();
    assert_eq!(actual, again, "software glass export is deterministic");

    let mut without = doc.clone();
    without["nodes"]["glass"]["effects"] = json!([]);
    let mut control_engine = Engine::new();
    control_engine.load_document(&without.to_string()).unwrap();
    let control = control_engine.render(&opts).unwrap();
    let mut changed_inside = 0;
    let mut changed_outside = 0;
    for y in 0..140usize {
        for x in 0..200usize {
            let at = (y * 200 + x) * 4;
            if actual[at..at + 4] == control[at..at + 4] {
                continue;
            }
            // One pixel of antialiased containment around the rounded rect.
            if (48..=152).contains(&x) && (39..=101).contains(&y) {
                changed_inside += 1;
            } else {
                changed_outside += 1;
            }
        }
    }
    assert!(
        changed_inside > 2_000,
        "glass must affect its backdrop: {changed_inside}"
    );
    assert_eq!(changed_outside, 0, "glass must stay inside its silhouette");

    // The isolated layer keeps the #2638 specular highlight, but it must not
    // include the page/frame backdrop: isolation never paints an opaque board
    // behind the glass.
    let request: RegionRequest = serde_json::from_value(json!({
        "pageId": "p", "bounds": {"x": 48, "y": 39, "width": 104, "height": 62},
        "scale": 1, "nodeIds": ["glass"], "rasterProfile": "analytic"
    }))
    .unwrap();
    let bytes = engine.render_region_png(&request).unwrap();
    let decoded = image::load_from_memory(&bytes).unwrap().to_rgba8();
    assert_eq!(decoded.dimensions(), (104, 62));
    assert!(
        decoded.pixels().all(|pixel| pixel.0[3] < 255),
        "isolated glass export must not embed the page backdrop"
    );
    let isolated = engine.render_region_png(&request).unwrap();
    assert_eq!(isolated, bytes, "isolated glass export is deterministic");
}

/// #3676: a selected 1920×1080 Figma frame with pass-through blending and
/// several glass backdrops must export at 1x instead of exhausting the fixed
/// compositing padding while the tiled export splits toward 32×32.
#[test]
fn glass_effect_1920x1080_png_export_fits_compositing_budget() {
    use futureox_design_kernel::export::{ExportBounds, RegionRequest};
    let glass = json!({"kind": "glass", "radius": 64, "color": "#ffffff", "opacity": 0.2,
        "amount": 10, "glass": {"depth": 8, "refraction": 0.5, "dispersion": 0.3,
            "lightAngle": 45, "lightIntensity": 0.5}});
    let card = |id: &str, x: i32, y: i32, width: i32, height: i32| {
        json!({"id": id, "kind": "rectangle", "width": width, "height": height,
            "transform": [1, 0, 0, 1, x, y], "radii": [32, 32, 32, 32],
            "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.12}],
            "effects": [glass.clone()]})
    };
    let doc = json!({
        "schemaVersion": 25, "id": "glass-3676", "name": "Glass effect",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {"id": "frame", "kind": "frame", "width": 1920, "height": 1080, "clip": true,
                "blend": "pass-through", "fills": [{"kind": "solid", "color": "#151a24"}],
                "children": ["bg", "blob1", "blob2", "card1", "card2", "card3"]},
            "bg": {"id": "bg", "kind": "rectangle", "width": 1920, "height": 1080,
                "fills": [{"kind": "linear", "color": "#000000", "angle": 35, "stops": [
                    {"offset": 0, "color": "#241b4d"}, {"offset": 1, "color": "#0b6a7a"}]}]},
            "blob1": {"id": "blob1", "kind": "ellipse", "width": 720, "height": 720,
                "transform": [1, 0, 0, 1, 80, 120], "fills": [{"kind": "solid", "color": "#ff4d8d"}],
                "effects": [{"kind": "blur", "radius": 140, "color": "#000000"}]},
            "blob2": {"id": "blob2", "kind": "ellipse", "width": 720, "height": 720,
                "transform": [1, 0, 0, 1, 1000, 480], "fills": [{"kind": "solid", "color": "#4d8dff"}],
                "effects": [{"kind": "blur", "radius": 140, "color": "#000000"}]},
            "card1": card("card1", 320, 220, 640, 400),
            "card2": card("card2", 760, 420, 560, 360),
            "card3": card("card3", 1140, 640, 420, 240)
        },
        // Retained FIG export preset fields disable the automatic Figma sampler
        // exactly as they do for the reported selected-frame export.
        "designSystem": {"sketchContainers": {"nodeMetadata": {
            "frame": {"bindings": {"sketchExportFormatFields": "[]"}}
        }}}
    });
    let options = |x: f64, y: f64, width: f64, height: f64| RegionRequest {
        page_id: "p".into(),
        bounds: ExportBounds {
            x,
            y,
            width,
            height,
        },
        scale: 1.,
        node_ids: Some(vec!["frame".into()]),
        raster_profile: None,
        color_output: None,
    };
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let png = engine
        .render_region_png(&options(0., 0., 1920., 1080.))
        .unwrap();
    let ledger = engine.compositing_ledger();
    assert_eq!(ledger.budget_rejections, 0, "{ledger:?}");
    assert!(
        ledger.scene_peak_bytes <= futureox_design_kernel::memory::COMPOSITING_BYTES,
        "peak {}",
        ledger.scene_peak_bytes
    );
    let full = image::load_from_memory(&png).unwrap().into_rgba8();
    assert_eq!(full.dimensions(), (1920, 1080));

    let crop = engine
        .render_region_png(&options(320., 220., 640., 400.))
        .unwrap();
    let crop = image::load_from_memory(&crop).unwrap().into_rgba8();
    assert_eq!(crop.dimensions(), (640, 400));
    for y in 0..400 {
        for x in 0..640 {
            assert_eq!(
                crop.get_pixel(x, y),
                full.get_pixel(x + 320, y + 220),
                "crop ({x}, {y})"
            );
        }
    }
}

#[test]
fn glass_effect_figma_auto_png_export_fits_compositing_budget() {
    use futureox_design_kernel::export::{ExportBounds, RegionRequest};
    let doc = json!({
        "schemaVersion": 25, "id": "glass-figma-auto", "name": "Glass auto",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {"id": "frame", "kind": "frame", "width": 640, "height": 360, "clip": true,
                "blend": "pass-through", "fills": [{"kind": "solid", "color": "#151a24"}],
                "children": ["bg", "blob", "card"]},
            "bg": {"id": "bg", "kind": "rectangle", "width": 640, "height": 360,
                "fills": [{"kind": "linear", "color": "#000000", "angle": 35, "stops": [
                    {"offset": 0, "color": "#241b4d"}, {"offset": 1, "color": "#0b6a7a"}]}]},
            "blob": {"id": "blob", "kind": "ellipse", "width": 300, "height": 300,
                "transform": [1, 0, 0, 1, 40, 30], "fills": [{"kind": "solid", "color": "#ff4d8d"}],
                "effects": [{"kind": "blur", "radius": 60, "color": "#000000"}]},
            "card": {"id": "card", "kind": "rectangle", "width": 240, "height": 140,
                "transform": [1, 0, 0, 1, 190, 110], "radii": [24, 24, 24, 24],
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.12}],
                "effects": [{"kind": "glass", "radius": 32, "color": "#ffffff", "opacity": 0.2,
                    "amount": 10, "glass": {"depth": 8, "refraction": 0.5, "dispersion": 0.3,
                        "lightAngle": 45, "lightIntensity": 0.5}}]}
        },
        "designSystem": {"sketchContainers": {"figDocument": {"source": "figma"}}}
    });
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let request = RegionRequest {
        page_id: "p".into(),
        bounds: ExportBounds {
            x: 0.,
            y: 0.,
            width: 640.,
            height: 360.,
        },
        scale: 1.,
        node_ids: Some(vec!["frame".into()]),
        raster_profile: None,
        color_output: None,
    };
    let png = engine.render_region_png(&request).unwrap();
    let image = image::load_from_memory(&png).unwrap().into_rgba8();
    assert_eq!(image.dimensions(), (640, 360));
    let ledger = engine.compositing_ledger();
    assert_eq!(ledger.budget_rejections, 0, "{ledger:?}");
    assert!(
        ledger.scene_peak_bytes <= futureox_design_kernel::memory::COMPOSITING_BYTES,
        "peak {}",
        ledger.scene_peak_bytes
    );
}

#[test]
fn sketch_glass_tone_matches_native_flat_srgb_samples() {
    let mut doc = glass_2676_document();
    doc["schemaVersion"] = json!(17);
    let glass = &mut doc["nodes"]["glass"]["effects"][0];
    glass["radius"] = json!(0.);
    glass["glass"]["refraction"] = json!(0.);
    glass["glass"]["dispersion"] = json!(0.);
    glass["glass"]["lightIntensity"] = json!(0.);
    glass["sketchBackdrop"] = json!(true);
    glass["colorControls"] = json!({
        "space": "srgb", "brightness": 0.18, "contrast": 1., "saturation": 1.22, "hue": 0.,
    });
    let opts: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 200, "height": 140,
        "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": "analytic"
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let rgba = engine.render(&opts).unwrap();
    // Same file exported by Sketch 2026.4.2 (238559), with blur, refraction,
    // dispersion and highlights disabled. The coral and yellow inputs clip
    // after brightness, so these pixels distinguish the order of the controls.
    for (x, y, expected) in [
        (90, 50, [35, 78, 219, 255]),
        (120, 71, [255, 82, 66, 255]),
        (130, 90, [255, 207, 61, 255]),
        (3, 3, [20, 56, 171, 255]),
    ] {
        let index = (y * 200 + x) * 4;
        assert_eq!(&rgba[index..index + 4], &expected, "pixel ({x}, {y})");
    }
}

#[test]
fn sketch_glass_frost_uses_the_lens_aperture_at_one_and_two_x() {
    let mut doc = glass_2676_document();
    for id in ["blue", "yellow"] {
        doc["nodes"][id]["fills"][0]["color"] = json!("#000000");
    }
    let strip = &mut doc["nodes"]["coral"];
    strip["width"] = json!(1);
    strip["height"] = json!(140);
    strip["fills"][0]["color"] = json!("#ff0000");
    let frost = &mut doc["nodes"]["glass"]["effects"][0];
    frost["radius"] = json!(16.);
    frost["sketchBackdrop"] = json!(true);
    frost["glass"]["refraction"] = json!(0.);
    frost["glass"]["dispersion"] = json!(0.);
    frost["glass"]["lightIntensity"] = json!(0.);
    let mut engine = Engine::new();

    // With Sketch 2026.4.2, a strip at x=47 is not sampled by the
    // lens, but the first strip inside the aperture at x=48 is.
    for strip_x in [47, 48] {
        doc["nodes"]["coral"]["transform"] = json!([1, 0, 0, 1, strip_x, 0]);
        engine.load_document(&doc.to_string()).unwrap();
        for zoom in [1, 2] {
            let width = 200 * zoom;
            let opts: RenderOptions = serde_json::from_value(json!({
                "pageId": "p", "width": width, "height": 140 * zoom,
                "view": {"x": 0, "y": 0, "zoom": zoom}, "rasterProfile": "analytic"
            }))
            .unwrap();
            let rgba = engine.render(&opts).unwrap();
            let index = (70 * zoom * width + 51 * zoom) * 4;
            assert_eq!(
                rgba[index] > 0,
                strip_x == 48,
                "zoom {zoom}, strip at {strip_x}"
            );
            assert_eq!(&rgba[index + 1..index + 4], &[0, 0, 255]);
        }
    }
}

#[test]
fn sketch_glass_2676_refraction_matches_native_sketch_samples() {
    // #2676: the same 200x140 board rendered by sketchtool 2026.4.1 (238420)
    // 1x (the 2026.4.2 reference reported the identical 5,004 differing
    // pixels before the native refraction and rim-highlight profile).
    let mut doc = glass_2676_document();
    doc["schemaVersion"] = json!(25);
    let glass = &mut doc["nodes"]["glass"]["effects"][0];
    glass["sketchBackdrop"] = json!(true);
    glass["colorControls"] = json!({
        "space": "srgb", "brightness": 0.18, "contrast": 1., "saturation": 1.22, "hue": 0.,
    });
    glass["glass"]["material"] = json!("custom");
    let opts: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 200, "height": 140,
        "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": "analytic"
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let rgba = engine.render(&opts).unwrap();
    let mut max = 0i32;
    let mut worst = None;
    for (x, y, expected) in [
        (100, 39, [222, 99, 127, 255]),
        (100, 40, [243, 81, 92, 255]),
        (100, 45, [119, 86, 168, 255]),
        (100, 48, [117, 86, 168, 255]),
        (100, 52, [155, 85, 146, 255]),
        (100, 60, [236, 82, 99, 255]),
        (100, 70, [220, 83, 108, 255]),
        (48, 70, [236, 96, 125, 255]),
        (49, 70, [218, 79, 108, 255]),
        (50, 70, [218, 80, 110, 255]),
        (52, 70, [217, 80, 111, 255]),
        (54, 70, [216, 80, 111, 255]),
        (58, 70, [215, 80, 112, 255]),
        (62, 70, [215, 80, 112, 255]),
        (151, 70, [255, 127, 87, 255]),
        (150, 70, [255, 114, 65, 255]),
        (148, 70, [255, 118, 64, 255]),
        (146, 70, [255, 119, 64, 255]),
        (142, 70, [255, 120, 64, 255]),
        (100, 100, [253, 98, 118, 255]),
        (100, 99, [192, 82, 128, 255]),
        (100, 94, [57, 88, 203, 255]),
        (100, 90, [58, 88, 203, 255]),
        (52, 42, [223, 95, 126, 255]),
        (148, 42, [239, 164, 79, 255]),
        (148, 97, [239, 171, 90, 255]),
        (70, 60, [232, 80, 102, 255]),
        (70, 85, [59, 79, 204, 255]),
        (110, 50, [185, 115, 122, 255]),
        (130, 70, [255, 119, 64, 255]),
        (135, 90, [255, 203, 61, 255]),
        (120, 80, [244, 162, 79, 255]),
    ] {
        let index = (y * 200 + x) * 4;
        let delta = (0..4)
            .map(|c| (i32::from(rgba[index + c]) - expected[c]).abs())
            .max()
            .unwrap();
        if delta > max {
            max = delta;
            worst = Some((
                x,
                y,
                expected,
                [
                    rgba[index],
                    rgba[index + 1],
                    rgba[index + 2],
                    rgba[index + 3],
                ],
            ));
        }
    }
    assert!(
        max <= 24,
        "native Sketch glass sample differs by {max}: {worst:?}"
    );
    // Remaining #2676 gap: the rounded-corner arc still diverges from native
    // Sketch's corner refraction direction (5,004 -> 4,940 differing pixels
    // overall; straight edges and interior are within 13 codes).
    let index = (44 * 200 + 55) * 4;
    let corner = (0..4)
        .map(|c| (i32::from(rgba[index + c]) - [216, 78, 112, 255][c]).abs())
        .max()
        .unwrap();
    assert!(corner <= 96, "corner arc residual grew to {corner}");
}

#[test]
fn sketch_clear_glass_uses_isotropic_optics_and_figma_glass_keeps_directional_light() {
    let opts: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 200, "height": 140,
        "view": {"x": 0, "y": 0, "zoom": 1}, "transparent": false, "rasterProfile": "analytic"
    }))
    .unwrap();
    let render = |doc: &Value| {
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        engine.render(&opts).unwrap()
    };
    let mut sketch = glass_2676_document();
    sketch["schemaVersion"] = json!(25);
    sketch["nodes"]["glass"]["effects"][0]["sketchBackdrop"] = json!(true);
    sketch["nodes"]["glass"]["effects"][0]["glass"]["material"] = json!("clear");
    let sketch_45 = render(&sketch);
    let mut sketch_turned = sketch.clone();
    sketch_turned["nodes"]["glass"]["effects"][0]["glass"]["lightAngle"] = json!(135.);
    assert_eq!(
        sketch_45,
        render(&sketch_turned),
        "Sketch clear glass highlights are isotropic"
    );

    let mut figma = sketch.clone();
    figma["nodes"]["glass"]["effects"][0]["glass"]
        .as_object_mut()
        .unwrap()
        .remove("material");
    let figma_45 = render(&figma);
    assert_ne!(
        sketch_45, figma_45,
        "clear material selects Sketch optics instead of Figma optics"
    );
    let mut figma_turned = figma.clone();
    figma_turned["nodes"]["glass"]["effects"][0]["glass"]["lightAngle"] = json!(135.);
    assert_ne!(
        figma_45,
        render(&figma_turned),
        "Figma glass keeps directional lighting"
    );
}

#[test]
fn glass_material_and_tint_change_analytic_and_fallback_shapes() {
    let document = |kind: &str, material: Option<&str>, tint: Option<&str>| {
        let mut doc = fixture("#80a0c0", false);
        doc["nodes"]["glass"]["kind"] = json!(kind);
        if kind != "rectangle" {
            doc["nodes"]["glass"]
                .as_object_mut()
                .unwrap()
                .remove("radii");
        }
        let mut glass = json!({
            "depth": 8., "refraction": 0.4, "dispersion": 0.2,
            "lightAngle": 45., "lightIntensity": 0.5
        });
        if let Some(material) = material {
            glass["material"] = json!(material);
        }
        if let Some(tint) = tint {
            glass["tintColor"] = json!(tint);
        }
        doc["schemaVersion"] = json!(5);
        doc["nodes"]["glass"]["effects"] = json!([{
            "kind": "glass", "radius": 2., "amount": 0., "opacity": 0.,
            "color": "#000000", "glass": glass
        }]);
        doc
    };
    let render = |doc: &Value, profile: &str| {
        engine(doc)
            .render(&options(profile, 1))
            .unwrap_or_else(|error| panic!("{error}"))
    };
    for kind in ["rectangle", "ellipse"] {
        for profile in ["analytic", "figma"] {
            let clear = render(&document(kind, Some("clear"), Some("#ff0000")), profile);
            let clear_blue = render(&document(kind, Some("clear"), Some("#0000ff")), profile);
            let clear_absent = render(&document(kind, Some("clear"), None), profile);
            assert_eq!(clear, clear_blue, "{kind} {profile}: clear ignores tint");
            assert_eq!(clear, clear_absent, "{kind} {profile}: clear ignores tint");
            let tinted = render(&document(kind, Some("tinted"), Some("#ff0000")), profile);
            let custom = render(&document(kind, Some("custom"), Some("#ff0000")), profile);
            assert_ne!(tinted, clear, "{kind} {profile}: tinted differs");
            assert_ne!(custom, clear, "{kind} {profile}: custom differs");
            assert_eq!(tinted, custom, "{kind} {profile}: same tint colour");
            let blue = render(&document(kind, Some("tinted"), Some("#0000ff")), profile);
            assert_ne!(blue, tinted, "{kind} {profile}: tint colour matters");
        }
    }
}

#[test]
fn translucent_glass_tint_preserves_backdrop_refraction_and_scene_alpha() {
    let tint = "color(srgb 0.090196 0.12549 0.2 / 0.35)";
    let glass_params: futureox_design_kernel::scene::GlassParameters =
        serde_json::from_value(json!({
            "depth": 8., "refraction": 0.6, "dispersion": 0.2,
            "lightAngle": 45., "lightIntensity": 0.3,
            "material": "tinted", "tintColor": tint
        }))
        .unwrap();
    let pixel = futureox_design_kernel::optics::glass_tint(&glass_params, None)
        .unwrap()
        .expect("authored tint");
    assert!((pixel.0[3] - 0.35).abs() < 1e-6);
    assert!((pixel.0[0] - 0.090196 * 0.35).abs() < 1e-5);
    assert!((pixel.0[1] - 0.12549 * 0.35).abs() < 1e-5);
    assert!((pixel.0[2] - 0.2 * 0.35).abs() < 1e-5);

    let document = |backdrop: &str, tint: &str| {
        json!({
            "schemaVersion": 5, "id": "glass-tint", "name": "Glass tint",
            "pages": [{"id": "p", "name": "Page", "children": ["bg", "glass"], "background": "#ffffff"}],
            "nodes": {
                "bg": {"id": "bg", "kind": "rectangle", "width": 48, "height": 48,
                    "fills": [{"kind": "solid", "color": backdrop}]},
                "glass": {"id": "glass", "kind": "rectangle", "width": 32, "height": 32,
                    "transform": [1, 0, 0, 1, 8, 8], "radii": [4, 4, 4, 4],
                    "effects": [{"kind": "glass", "radius": 0, "amount": 0, "opacity": 0,
                        "color": "#000000", "glass": {
                            "depth": 8., "refraction": 0.6, "dispersion": 0.2,
                            "lightAngle": 45., "lightIntensity": 0.3,
                            "material": "tinted", "tintColor": tint
                        }}]}
            }
        })
    };
    let render = |doc: &Value, profile: &str| {
        engine(doc)
            .render(&options(profile, 1))
            .unwrap_or_else(|error| panic!("{error}"))
    };
    let interior = (24 * 48 + 24) * 4;
    for profile in ["analytic", "figma", "figmaSubpixel", "figmaSoftware"] {
        let red = render(&document("#ff0000", tint), profile);
        let blue = render(&document("#0000ff", tint), profile);
        assert_ne!(
            &red[interior..interior + 4],
            &blue[interior..interior + 4],
            "{profile}: translucent tint keeps the refracted backdrop visible"
        );
        let opaque_red = render(&document("#ff0000", "#172033"), profile);
        let opaque_blue = render(&document("#0000ff", "#172033"), profile);
        assert_eq!(
            &opaque_red[interior..interior + 4],
            &opaque_blue[interior..interior + 4],
            "{profile}: opaque tint still replaces the backdrop"
        );
        assert_ne!(
            &red[interior..interior + 4],
            &opaque_red[interior..interior + 4],
            "{profile}: translucent tint differs from opaque"
        );
    }
    let scene = engine(&document("#ff0000", tint))
        .compile_gpu(&options("analytic", 1))
        .unwrap();
    assert_eq!(scene.colors.get(tint).map(|c| c[3]).unwrap_or(0.), 0.35);
}

#[test]
fn sketch_glass_material_keeps_radial_uniform_rim_optics_on_non_rect_and_smoothed_shapes() {
    let document = |kind: &str, smoothing: f64, material: Option<&str>| {
        let mut doc = fixture("#778899", false);
        doc["schemaVersion"] = json!(5);
        let node = doc["nodes"]["glass"].as_object_mut().unwrap();
        node.insert("kind".into(), json!(kind));
        node.insert("smoothing".into(), json!(smoothing));
        if kind == "rectangle" {
            node.insert("radii".into(), json!([4., 4., 4., 4.]));
        } else {
            node.remove("radii");
        }
        let mut glass = json!({
            "depth": 8., "refraction": 0.5, "dispersion": 0.,
            "lightAngle": 45., "lightIntensity": 0.5
        });
        if let Some(material) = material {
            glass["material"] = json!(material);
        }
        node.insert(
            "effects".into(),
            json!([{
                "kind": "glass", "radius": 0., "amount": 0., "opacity": 0.,
                "color": "#000000", "glass": glass
            }]),
        );
        doc
    };
    let render = |doc: &Value| {
        engine(doc)
            .render(&options("figma", 1))
            .unwrap_or_else(|error| panic!("{error}"))
    };
    for (kind, smoothing) in [("ellipse", 0.), ("rectangle", 0.5)] {
        let sketch = render(&document(kind, smoothing, Some("custom")));
        let figma = render(&document(kind, smoothing, None));
        assert_ne!(
            sketch, figma,
            "{kind} smoothing={smoothing} must use Sketch optics"
        );
        // A constant backdrop plus the Sketch radial lens and uniform rim is
        // left-right symmetric up to raster edge rounding; the Figma
        // directional specular is not.
        for y in 20..28 {
            for (left, right) in [(14, 33), (15, 32), (16, 31)] {
                let a = (y * 48 + left) * 4;
                let b = (y * 48 + right) * 4;
                let delta = (0..4)
                    .map(|c| (i32::from(sketch[a + c]) - i32::from(sketch[b + c])).abs())
                    .max()
                    .unwrap();
                assert!(delta <= 2, "{kind} y={y} {left}/{right} delta={delta}");
            }
        }
    }
}

fn sketch_glass_2676_native_samples() -> Vec<(i32, i32, [u8; 4])> {
    vec![
        (100, 39, [222, 99, 127, 255]),
        (100, 40, [243, 81, 92, 255]),
        (100, 45, [119, 86, 168, 255]),
        (100, 48, [117, 86, 168, 255]),
        (100, 52, [155, 85, 146, 255]),
        (100, 60, [236, 82, 99, 255]),
        (100, 70, [220, 83, 108, 255]),
        (48, 70, [236, 96, 125, 255]),
        (49, 70, [218, 79, 108, 255]),
        (50, 70, [218, 80, 110, 255]),
        (52, 70, [217, 80, 111, 255]),
        (54, 70, [216, 80, 111, 255]),
        (58, 70, [215, 80, 112, 255]),
        (62, 70, [215, 80, 112, 255]),
        (151, 70, [255, 127, 87, 255]),
        (150, 70, [255, 114, 65, 255]),
        (148, 70, [255, 118, 64, 255]),
        (146, 70, [255, 119, 64, 255]),
        (142, 70, [255, 120, 64, 255]),
        (100, 100, [253, 98, 118, 255]),
        (100, 99, [192, 82, 128, 255]),
        (100, 94, [57, 88, 203, 255]),
        (100, 90, [58, 88, 203, 255]),
        (52, 42, [223, 95, 126, 255]),
        (148, 42, [239, 164, 79, 255]),
        (148, 97, [239, 171, 90, 255]),
        (70, 60, [232, 80, 102, 255]),
        (70, 85, [59, 79, 204, 255]),
        (110, 50, [185, 115, 122, 255]),
        (130, 70, [255, 119, 64, 255]),
        (135, 90, [255, 203, 61, 255]),
        (120, 80, [244, 162, 79, 255]),
    ]
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[test]
fn sketch_glass_2676_export_backdrop_matches_native_samples_and_controls() {
    use futureox_design_kernel::export::RegionRequest;
    let mut doc = glass_2676_document();
    doc["schemaVersion"] = json!(25);
    let glass = &mut doc["nodes"]["glass"]["effects"][0];
    glass["sketchBackdrop"] = json!(true);
    glass["colorControls"] = json!({
        "space": "srgb", "brightness": 0.18, "contrast": 1., "saturation": 1.22, "hue": 0.,
    });
    glass["glass"]["material"] = json!("custom");
    let render = |document: &Value, profile: &str| {
        let opts: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 200, "height": 140,
            "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": profile
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        engine.render(&opts).unwrap()
    };
    let samples = sketch_glass_2676_native_samples();
    let expected_hashes = [
        (
            "analytic",
            "ffb92b1352ea9b0c4eb791a2c0094db961e61aacef4df52651405b7e5ef0363d",
        ),
        (
            "figma",
            "759611a46a2f11cad0d06db386e3a2a477855ff6539a41a53f9badf01c570b92",
        ),
        (
            "figmaSubpixel",
            "b132a2b79325e369cf2a3e96f792514ecf2bd757ce76eb51dabb81c7a611c801",
        ),
        (
            "figmaSoftware",
            "759611a46a2f11cad0d06db386e3a2a477855ff6539a41a53f9badf01c570b92",
        ),
    ];
    let mut rendered = std::collections::BTreeMap::new();
    for (profile, digest) in expected_hashes {
        let rgba = render(&doc, profile);
        assert_eq!(sha256_hex(&rgba), digest, "{profile} full-frame digest");
        let mut max = 0i32;
        let mut worst = None;
        for &(x, y, expected) in &samples {
            let index = ((y * 200 + x) * 4) as usize;
            let actual = [
                rgba[index],
                rgba[index + 1],
                rgba[index + 2],
                rgba[index + 3],
            ];
            let delta = (0..4)
                .map(|c| (i32::from(actual[c]) - i32::from(expected[c])).abs())
                .max()
                .unwrap();
            if delta > max {
                max = delta;
                worst = Some((x, y, expected, actual));
            }
        }
        assert!(
            max <= 24,
            "{profile} native Sketch sample differs by {max}: {worst:?}"
        );
        let index = ((44 * 200 + 55) * 4) as usize;
        let corner = (0..4)
            .map(|c| (i32::from(rgba[index + c]) - [216, 78, 112, 255][c]).abs())
            .max()
            .unwrap();
        assert!(corner <= 96, "{profile} corner arc residual {corner}");
        rendered.insert(profile, rgba);
    }
    assert_eq!(rendered["figma"], rendered["figmaSoftware"]);
    assert_ne!(rendered["figma"], rendered["analytic"]);

    // Real software PNG export decodes to the same RGBA as the figmaSoftware
    // render path, and all four export profiles stay bounded to the native
    // Sketch samples instead of falling through the Figma tent capture.
    let request: RegionRequest = serde_json::from_value(json!({
        "pageId": "p", "bounds": {"x": 0, "y": 0, "width": 200, "height": 140},
        "scale": 1, "rasterProfile": "figmaSoftware"
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let png = engine.render_region_png(&request).unwrap();
    let decoded = image::load_from_memory(&png).unwrap().to_rgba8();
    assert_eq!(decoded.dimensions(), (200, 140));
    assert!(decoded.pixels().all(|pixel| pixel.0[3] == 255));
    assert_eq!(decoded.as_raw(), &rendered["figmaSoftware"]);

    // Control group: removing the glass leaves every backdrop pixel and every
    // profile byte-identical, and glass changes only its own silhouette.
    let mut without = doc.clone();
    without["nodes"]["glass"]["effects"] = json!([]);
    for profile in ["analytic", "figma", "figmaSubpixel", "figmaSoftware"] {
        let control = render(&without, profile);
        assert_eq!(
            sha256_hex(&control),
            "be41b8a778f263ac2028de54c50cf5ff2741347347bfd3eeb4203f94a1fae6d1",
            "{profile} no-glass control"
        );
        let full = &rendered[profile];
        let mut changed_inside = 0usize;
        let mut changed_outside = 0usize;
        for y in 0..140usize {
            for x in 0..200usize {
                let at = (y * 200 + x) * 4;
                if full[at..at + 4] == control[at..at + 4] {
                    continue;
                }
                if (48..=152).contains(&x) && (39..=101).contains(&y) {
                    changed_inside += 1;
                } else {
                    changed_outside += 1;
                }
            }
        }
        assert_eq!(changed_outside, 0, "{profile} glass escaped its silhouette");
        assert!(
            changed_inside > 2_000,
            "{profile} glass affected {changed_inside}"
        );
    }
    let control_request: RegionRequest = serde_json::from_value(json!({
        "pageId": "p", "bounds": {"x": 0, "y": 0, "width": 200, "height": 140},
        "scale": 1, "nodeIds": ["frame"], "rasterProfile": "figmaSoftware"
    }))
    .unwrap();
    let mut control_engine = Engine::new();
    control_engine.load_document(&without.to_string()).unwrap();
    let control_png = control_engine.render_region_png(&control_request).unwrap();
    let control_decoded = image::load_from_memory(&control_png).unwrap().to_rgba8();
    assert_eq!(
        sha256_hex(control_decoded.as_raw()),
        "be41b8a778f263ac2028de54c50cf5ff2741347347bfd3eeb4203f94a1fae6d1"
    );

    // Isolated transparent-glass control group: no page backdrop is embedded,
    // alpha stays strictly transparent, and the bytes are stable per profile.
    for (profile, digest) in [
        (
            "analytic",
            "7f5dae0d6326dce36be455d2bcd91608a80404b5cf32a462bd216dee0e9275b4",
        ),
        (
            "figma",
            "264c9877bc12b9d25b738926b504a6555da43e5bb1de139b95371b857b80574f",
        ),
        (
            "figmaSoftware",
            "264c9877bc12b9d25b738926b504a6555da43e5bb1de139b95371b857b80574f",
        ),
    ] {
        let request: RegionRequest = serde_json::from_value(json!({
            "pageId": "p", "bounds": {"x": 48, "y": 39, "width": 104, "height": 62},
            "scale": 1, "nodeIds": ["glass"], "rasterProfile": profile
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let bytes = engine.render_region_png(&request).unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap().to_rgba8();
        assert_eq!(decoded.dimensions(), (104, 62));
        assert!(decoded.pixels().all(|pixel| pixel.0[3] < 255));
        assert_eq!(
            sha256_hex(decoded.as_raw()),
            digest,
            "{profile} isolated glass"
        );
    }

    // Capture replay stays enabled for the Figma backdrop it was calibrated
    // for, but Sketch backdrops and color controls stay on the direct path.
    let replay = |document: &Value| {
        let opts: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 200, "height": 140,
            "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": "figma"
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        engine.compile_gpu(&opts).unwrap().nodes["glass"]
            .capture_replay
            .is_some()
    };
    assert!(
        !replay(&doc),
        "Sketch backdrop with controls must not use capture replay"
    );
    let mut no_controls = doc.clone();
    no_controls["nodes"]["glass"]["effects"][0]
        .as_object_mut()
        .unwrap()
        .remove("colorControls");
    assert!(
        !replay(&no_controls),
        "Sketch backdrop must not use capture replay"
    );
    let mut no_sketch = doc.clone();
    no_sketch["nodes"]["glass"]["effects"][0]
        .as_object_mut()
        .unwrap()
        .remove("sketchBackdrop");
    assert!(
        !replay(&no_sketch),
        "Backdrop color controls must not use capture replay"
    );
    let mut figma_glass = doc.clone();
    let effect = figma_glass["nodes"]["glass"]["effects"][0]
        .as_object_mut()
        .unwrap();
    effect.remove("sketchBackdrop");
    effect.remove("colorControls");
    effect["glass"].as_object_mut().unwrap().remove("material");
    assert!(
        replay(&figma_glass),
        "plain Figma glass keeps capture replay"
    );
}

fn shadow_glass_doc(shadow: Value) -> Value {
    json!({
        "schemaVersion": 5, "id": "glass-shadow", "name": "Glass shadow",
        "pages": [{"id": "p", "name": "Page", "children": ["glass"], "background": "#ffffff"}],
        "nodes": {
            "glass": {
                "id": "glass", "kind": "rectangle", "width": 24, "height": 18,
                "transform": [1, 0, 0, 1, 12, 8],
                "fills": [{"kind": "solid", "color": "#ff0000", "visible": false}],
                "effects": [
                    {
                        "kind": "glass", "visible": true, "radius": 0, "amount": 0, "opacity": 1,
                        "color": "#000000", "sketchBackdrop": true,
                        "glass": {
                            "depth": 8, "refraction": 0.5, "dispersion": 0,
                            "lightAngle": 45, "lightIntensity": 0, "material": "clear"
                        }
                    },
                    shadow
                ]
            }
        }
    })
}

#[test]
fn clear_glass_shadow_casts_body_silhouette_with_light_disabled() {
    let shadow = json!({
        "kind": "shadow", "visible": true, "x": 0, "y": 8, "radius": 0, "spread": 0,
        "color": "#000000", "opacity": 1, "shadowKnockout": true, "sketchShadowOffset": true
    });
    let doc = shadow_glass_doc(shadow);
    for profile in ["analytic", "figmaSubpixel"] {
        let bytes = engine(&doc).render(&options(profile, 1)).unwrap();
        let px = |x: usize, y: usize| {
            let i = (y * 48 + x) * 4;
            [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
        };
        // Clear glass on a transparent backdrop leaves the lens interior
        // transparent and knocks the outer shadow out of the body; the body
        // silhouette still casts the full offset shadow strip below it.
        assert_eq!(px(24, 16)[3], 0, "{profile}: lens interior must stay transparent");
        for y in 27..33 {
            for x in 14..34 {
                assert_eq!(px(x, y), [0, 0, 0, 255], "{profile}: hollow shadow at ({x},{y})");
            }
        }
        assert_eq!(px(5, 16)[3], 0, "{profile}: shadow leaked beside the form");
    }
}

#[test]
fn clear_glass_shadow_behind_node_and_spread_use_the_body_silhouette() {
    let behind = json!({
        "kind": "shadow", "visible": true, "x": 0, "y": 8, "radius": 0, "spread": 0,
        "color": "#000000", "opacity": 1, "showShadowBehindNode": true
    });
    let doc = shadow_glass_doc(behind);
    for profile in ["analytic", "figmaSubpixel"] {
        let bytes = engine(&doc).render(&options(profile, 1)).unwrap();
        let px = |x: usize, y: usize| {
            let i = (y * 48 + x) * 4;
            [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
        };
        // `showShadowBehindNode: true` keeps the offset shadow visible
        // through the transparent lens body.
        assert_eq!(px(24, 22), [0, 0, 0, 255], "{profile}: shadow missing behind glass");
        assert_eq!(px(5, 16)[3], 0, "{profile}: shadow outside the form");
    }

    let spread = json!({
        "kind": "shadow", "visible": true, "x": 0, "y": 0, "radius": 0, "spread": 4,
        "color": "#000000", "opacity": 1, "shadowKnockout": true, "sketchShadowOffset": true
    });
    let doc = shadow_glass_doc(spread);
    for profile in ["analytic", "figmaSubpixel"] {
        let bytes = engine(&doc).render(&options(profile, 1)).unwrap();
        let alpha = |x: usize, y: usize| bytes[(y * 48 + x) * 4 + 3];
        assert_eq!(alpha(24, 16), 0, "{profile}: spread leaked inside the lens");
        assert_eq!(alpha(10, 16), 255, "{profile}: spread contour missing beside the lens");
        assert_eq!(alpha(24, 6), 255, "{profile}: spread contour missing above the lens");
        assert_eq!(alpha(5, 16), 0, "{profile}: spread escaped its contour");
    }
}
