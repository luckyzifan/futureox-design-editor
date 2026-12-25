use futureox_design_kernel::{Engine, interop, scene::Document};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{Cursor, Write},
    path::PathBuf,
    process::Command,
};

fn id(n: u8) -> String {
    format!("10000000-0000-4000-8000-{n:012X}")
}

fn panel() -> Vec<u8> {
    let layers = (0..3)
        .map(|mode| {
            let stops = [0, 1].map(|t| {
                json!({"_class":"gradientStop","position":t,
            "color":{"_class":"color","red":1-t,"green":0,"blue":t,"alpha":1}})
            });
            let points = ["{0, 0}", "{1, 0}", "{1, 1}", "{0, 1}"].map(
                |point| json!({"_class":"curvePoint","point":point,"curveMode":1,"cornerRadius":0}),
            );
            json!({"_class":"rectangle","do_objectID":id(10+mode),"name":format!("Mode{mode}"),
            "frame":{"_class":"rect","x":8+64*mode,"y":8,"width":48,"height":48},"points":points,
            "style":{"_class":"style","fills":[{"_class":"fill","fillType":1,"isEnabled":true,
                "gradient":{"_class":"gradient","gradientType":0,"from":"{0, 0.5}","to":"{1, 0.5}",
                "stops":stops,"colorInterpolation":mode}}]}})
        })
        .collect::<Vec<_>>();
    archive(layers)
}

fn archive(layers: Vec<Value>) -> Vec<u8> {
    archive_space(layers, 1)
}

fn archive_space(layers: Vec<Value>, profile: u32) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let page = format!("pages/{}", id(2));
    for (name, value) in [
        (
            "meta.json",
            json!({"version":197,"appVersion":"2026.4.1","compatibilityVersion":99}),
        ),
        (
            "document.json",
            json!({"_class":"document","do_objectID":id(1),"colorSpace":profile,"pages":[
            {"_class":"MSJSONFileReference","_ref_class":"MSImmutablePage","_ref":page}]}),
        ),
        ("user.json", json!({})),
        (
            &format!("{page}.json"),
            json!({"_class":"page","do_objectID":id(2),"name":"Control","layers":layers}),
        ),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn render(doc: &Document, scale: u32) -> image::RgbaImage {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let bytes = engine
        .render_region_png(
            &serde_json::from_value(json!({
                "pageId":id(2),"scale":scale,"bounds":{"x":0,"y":0,"width":192,"height":64}
            }))
            .unwrap(),
        )
        .unwrap();
    image::load_from_memory(&bytes).unwrap().into_rgba8()
}

#[test]
fn ghent_interpolation_uses_three_distinct_colors_and_survives_stop_edits() {
    let mut doc = interop::import_sketch_report(&panel()).unwrap().document;
    let cpu = render(&doc, 1);
    // Sketch 2026.4.1 (238420), encoded sRGB, opaque red to blue, 1x.
    let centers = [
        [124u8, 0, 130, 255],
        [138, 82, 164, 255],
        [183, 0, 196, 255],
    ];
    for (mode, expected) in centers.iter().enumerate() {
        let actual = cpu.get_pixel(32 + mode as u32 * 64, 32).0;
        assert!(
            actual
                .iter()
                .zip(expected)
                .all(|(a, b)| a.abs_diff(*b) <= 3),
            "{mode}: {actual:?} vs {expected:?}"
        );
        doc.nodes.get_mut(&id(10 + mode as u8)).unwrap().fills[0].stops[0].color = "#f93244".into();
    }
    let bytes = interop::export_sketch(&doc).unwrap();
    let files = interop::read_zip_public(&bytes).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    for mode in 1..3 {
        let gradient = &page["layers"][mode]["style"]["fills"][0]["gradient"];
        assert_eq!(gradient["colorInterpolation"], mode);
        assert_eq!(gradient["stops"].as_array().unwrap().len(), 2);
    }
    assert_eq!(
        render(&doc, 1),
        render(&interop::import_sketch_report(&bytes).unwrap().document, 1)
    );
}

#[test]
#[ignore = "Requires SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn ghent_pixel_comparison() {
    let source = panel();
    let doc = interop::import_sketch_report(&source).unwrap().document;
    let roundtrip = interop::export_sketch(&doc).unwrap();
    for scale in [1, 2] {
        let export = |name: &str, bytes: &[u8]| native(name, bytes, scale);
        let reference = export("source", &source);
        assert_eq!(reference, export("roundtrip", &roundtrip));
        let cpu = render(&doc, scale);
        assert_eq!(reference.dimensions(), cpu.dimensions());
        let mut delta = [0; 3];
        for (mode, max) in delta.iter_mut().enumerate() {
            for x in 0..48 * scale {
                for y in 0..48 * scale {
                    let at = |img: &image::RgbaImage| {
                        img.get_pixel((8 + 64 * mode as u32) * scale + x, 8 * scale + y)
                            .0
                    };
                    let a = at(&cpu);
                    let b = at(&reference);
                    *max = (*max).max(
                        a.into_iter()
                            .zip(b)
                            .map(|(a, b)| a.abs_diff(b))
                            .max()
                            .unwrap(),
                    );
                }
            }
        }
        eprintln!("{scale}x maximum absolute differences {delta:?}");
        assert!(delta.iter().all(|d| *d <= 3));
    }
}

fn native(name: &str, bytes: &[u8], scale: u32) -> image::RgbaImage {
    native_region(name, bytes, scale, 192, 64)
}

fn native_region(name: &str, bytes: &[u8], scale: u32, width: u32, height: u32) -> image::RgbaImage {
    let tool = env::var_os("SKETCHTOOL").unwrap();
    let dir = PathBuf::from(env::var_os("FUTUREOX_TEST_RUN_DIR").unwrap());
    let output = dir.join(format!("{name}-{scale}"));
    fs::create_dir(&output).unwrap();
    let file = dir.join(format!("{name}.sketch"));
    fs::write(&file, bytes).unwrap();
    let run = Command::new(&tool)
        .args(["export", "pages"])
        .arg(&file)
        .arg(format!("--output={}", output.display()))
        .arg(format!("--bounds=0,0,{width},{height}"))
        .arg("--formats=png")
        .arg(format!("--scales={scale}"))
        .output()
        .unwrap();
    assert!(
        run.status.success(),
        "{}",
        String::from_utf8_lossy(&run.stderr)
    );
    let png = fs::read_dir(&output).unwrap().next().unwrap().unwrap();
    image::open(png.path()).unwrap().into_rgba8()
}

fn fade_panel() -> Vec<u8> {
    let files = interop::read_zip_public(&panel()).unwrap();
    let mut page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    let layers = page["layers"].as_array_mut().unwrap();
    for (i, layer) in layers.iter_mut().enumerate() {
        let mut gradient = layer["style"]["fills"][0]["gradient"].take();
        gradient["colorInterpolation"] = json!(0);
        if i == 1 {
            gradient["gradientType"] = json!(1);
            gradient["from"] = json!("{0.5, 0.5}");
            gradient["elipseLength"] = json!(1);
        }
        for (j, s) in gradient["stops"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .enumerate()
        {
            s["color"] = json!({"_class":"color","red":1,"green":1,"blue":1,"alpha":1-j});
        }
        layer["style"]["fills"] = json!([{"_class":"fill","fillType":0,"isEnabled":true,"color":
            {"_class":"color","red":1,"green":0,"blue":0,"alpha":1}}]);
        layer["style"]["contextSettings"] = json!({"_class":"graphicsContextSettings","opacity":1,"blendMode":0,
            "isProgressive":i!=2,"gradient":gradient});
    }
    archive(std::mem::take(layers))
}

#[test]
fn fade_layer_opacity_multiplies_the_progressive_ramp() {
    let report = interop::import_sketch_report(&fade_panel()).unwrap();
    assert!(!report.warnings.iter().any(|w| w.contains("Sketch Fade")));
    let mut doc = report.document;
    let before = render(&doc, 1);
    doc.nodes.get_mut(&id(10)).unwrap().opacity = 0.75;
    let after = render(&doc, 1);
    let before_alpha = before.get_pixel(32, 32)[3];
    let after_alpha = after.get_pixel(32, 32)[3];
    assert!(before_alpha > 0);
    assert!(
        after_alpha.abs_diff(((u32::from(before_alpha) * 3 + 1) / 4) as u8) <= 3,
        "uniform opacity did not scale the Fade: before={before_alpha} after={after_alpha}"
    );
    let files = interop::read_zip_public(&interop::export_sketch(&doc).unwrap()).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    for i in 0..3 {
        let context = &page["layers"][i]["style"]["contextSettings"];
        assert_eq!(context["isProgressive"], i != 2);
        assert_eq!(context["gradient"]["gradientType"], usize::from(i == 1));
        assert_eq!(context["gradient"]["stops"][1]["color"]["alpha"], 0);
    }
    assert_eq!(
        page["layers"][0]["style"]["contextSettings"]["opacity"],
        0.75
    );
}

#[test]
#[ignore = "Requires SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn ghent_native_fade_round_trip() {
    let source = fade_panel();
    let mut doc = interop::import_sketch_report(&source).unwrap().document;
    doc.nodes.get_mut(&id(10)).unwrap().name = "Edited".into();
    let roundtrip = interop::export_sketch(&doc).unwrap();
    for scale in [1, 2] {
        let reference = native("fade", &source, scale);
        assert_eq!(reference, native("fade-rt", &roundtrip, scale));
        let cpu = render(&doc, scale);
        let mut maximum = 0;
        for mode in 0..3 {
            for x in 0..48 * scale {
                for y in 0..48 * scale {
                    let at = |img: &image::RgbaImage| {
                        img.get_pixel((8 + 64 * mode) * scale + x, 8 * scale + y).0[3]
                    };
                    maximum = maximum.max(at(&cpu).abs_diff(at(&reference)));
                }
            }
        }
        eprintln!("Fade {scale}x maximum absolute alpha difference: {maximum}");
        assert!(maximum <= 5);
    }
}
#[test]
fn fade_selection_renders_after_opacity_edit_and_toggle_without_changing_authored_ids() {
    let mut doc = interop::import_sketch_report(&fade_panel())
        .unwrap()
        .document;
    let snapshot = doc.clone();
    assert_eq!(doc.nodes.len(), 3);
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let request = serde_json::from_value(json!({"pageId":id(2),"nodeIds":[id(10)],"scale":1,
        "bounds":{"x":8,"y":8,"width":48,"height":48}}))
    .unwrap();
    let png = engine.render_region_png(&request).unwrap();
    let left = image::load_from_memory(&png).unwrap().into_rgba8();
    assert!((120..130).contains(&left.get_pixel(24, 24)[3]));
    assert_eq!(doc, snapshot);
    doc.nodes
        .get_mut(&id(10))
        .unwrap()
        .sketch_fade
        .as_mut()
        .unwrap()
        .enabled = false;
    use futureox_design_kernel::editing::DocumentPatch;
    let patch = DocumentPatch::between(&snapshot, &doc).unwrap();
    engine.apply_document_patch(&patch).unwrap();
    assert_ne!(png, engine.render_region_png(&request).unwrap());
    engine
        .apply_document_patch(&DocumentPatch::between(&doc, &snapshot).unwrap())
        .unwrap();
    assert_eq!(png, engine.render_region_png(&request).unwrap());
    let reopened = interop::import_sketch_report(&interop::export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    assert_eq!(render(&reopened, 1).get_pixel(32, 32)[3], 255);
}

fn fade_shapes(symbol: bool) -> Vec<u8> {
    let files = interop::read_zip_public(&fade_panel()).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    let mut layers: Vec<_> = (0..3)
        .map(|i| {
            let mut n = page["layers"][0].clone();
            n["frame"]["height"] = json!(36);
            n["name"] = json!(format!("Subject{i}"));
            n["do_objectID"] = json!(id(10 + i));
            n["frame"]["x"] = json!(8 + i * 64);
            n
        })
        .collect();
    if symbol {
        let mut child = layers[0].clone();
        child["do_objectID"] = json!(id(14));
        child["frame"]["x"] = json!(-4);
        child["frame"]["y"] = json!(0);
        child["frame"]["width"] = json!(56);
        child["style"]
            .as_object_mut()
            .unwrap()
            .remove("contextSettings");
        layers[0]["_class"] = json!("symbolMaster");
        layers[0]["name"] = json!("Main");
        layers[0]["symbolID"] = json!(id(50));
        layers[0]["groupBehavior"] = json!(1);
        layers[0]["clippingBehavior"] = json!(2);
        layers[0]["style"]["fills"] = json!([]);
        layers[0]["layers"] = json!([child]);
        layers[0].as_object_mut().unwrap().remove("points");
        layers[1] = json!({"_class":"symbolInstance","name":"Instance","symbolID":id(50),"do_objectID":id(11),
            "frame":layers[1]["frame"], "scale":1, "overrideValues":[]});
        layers[2]["style"]["contextSettings"]["gradient"]["from"] = json!("{0, 0}");
        layers[2]["style"]["contextSettings"]["gradient"]["to"] = json!("{1, 1}");
    } else {
        layers[0]["style"]["shadows"] = json!([{"_class":"shadow","isEnabled":true,"offsetY":8,"offsetX":-6,
            "blurRadius":0,"spread":0,"color":{"_class":"color","red":0,"green":0,"blue":0,"alpha":1}}]);
        layers[1]["style"]["borders"] = json!([{"_class":"border","isEnabled":true,
            "thickness":6,"position":2,"fillType":0,"color":{"_class":"color","red":0,"green":0,"blue":1,"alpha":1}}]);
        layers[2]["style"]["blurs"] =
            json!([{"_class":"blur","isEnabled":true,"type":0,"radius":3}]);
    }
    archive(layers)
}

#[test]
fn fade_includes_an_outside_stroke_shadow_blur_and_inherited_component_children() {
    for symbol in [true, false] {
        let report = interop::import_sketch_report(&fade_shapes(symbol)).unwrap();
        assert!(!report.warnings.iter().any(|w| w.contains("Sketch Fade")));
        let doc = report.document;
        let im = render(&doc, 1);
        let pixel = |x, y| im.get_pixel(x, y).0;
        if symbol {
            assert_eq!(pixel(5, 16), [255, 0, 0, 255], "overflowing master child");
            assert_eq!(pixel(69, 16), pixel(5, 16), "overflowing instance child");
            assert_eq!(pixel(96, 24), pixel(32, 24), "inherited ramp");
            assert!(pixel(137, 24)[3].abs_diff(208) <= 2, "non-square diagonal");
        } else {
            assert_eq!(pixel(4, 18), [0, 0, 0, 255], "outer shadow");
            assert!(pixel(32, 49)[3].abs_diff(125) <= 2, "shadow under ramp");
            assert_eq!(pixel(68, 20), [0, 0, 255, 255], "outside stroke");
            assert!(pixel(96, 47)[3].abs_diff(125) <= 2, "stroke under ramp");
            assert!(pixel(135, 20)[3] > 0, "blur outside source box");
        }
        assert!(pixel(32, 24)[3].abs_diff(125) <= 2);
        let restored = interop::import_sketch_report(&interop::export_sketch(&doc).unwrap())
            .unwrap()
            .document;
        assert_eq!(render(&restored, 1), im);
    }
}

#[test]
#[ignore = "Requires SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn ghent_native_complex_fade_pixels() {
    for symbol in [false, true] {
        let source = fade_shapes(symbol);
        let doc = interop::import_sketch_report(&source).unwrap().document;
        let saved = interop::export_sketch(&doc).unwrap();
        for scale in [1, 2] {
            let reference = native(&format!("effects-{symbol}"), &source, scale);
            let rewritten = native(&format!("rewritten-{symbol}"), &saved, scale);
            assert_eq!(
                reference
                    .as_raw()
                    .iter()
                    .zip(rewritten.as_raw())
                    .position(|(a, b)| a != b),
                None
            );
            let cpu = render(&doc, scale);
            for i in 0..3 {
                let mut maximum = 0;
                for y in 0..64 * scale {
                    for x in 64 * i * scale..64 * (i + 1) * scale {
                        let a = reference.get_pixel(x, y).0;
                        let b = cpu.get_pixel(x, y).0;
                        maximum = maximum.max(a[3].abs_diff(b[3]));
                    }
                }
                eprintln!(
                    "Fade symbol={symbol} panel={i} {scale}x max alpha difference: {maximum}"
                );
                assert!(maximum <= 5, "Native fade mismatch");
            }
        }
    }
}

#[test]
fn faded_rich_text_matches_its_own_glyph_alpha_with_no_opaque_backplate() {
    let mut engine = Engine::new();
    engine
        .load_font(include_bytes!("fixtures/sketch-fonts/font-0.ttf"))
        .unwrap();
    let mut doc = interop::import_sketch_report(&fade_panel())
        .unwrap()
        .document;
    let n = doc.nodes.get_mut(&id(10)).unwrap();
    n.kind = "text".into();
    n.text = "ABC".into();
    n.font_size = 34.;
    n.text_runs = serde_json::from_value(json!([{"start":0,"end":1,"color":"#0000ff"}])).unwrap();
    let mut paint = |doc: &Document| {
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        let png = engine
            .render_region_png(
                &serde_json::from_value(json!({
                    "pageId":id(2),"nodeIds":[id(10)],"scale":1,
                    "bounds":{"x":8,"y":8,"width":48,"height":48}
                }))
                .unwrap(),
            )
            .unwrap();
        image::load_from_memory(&png).unwrap().into_rgba8()
    };
    let faded = paint(&doc);
    doc.nodes
        .get_mut(&id(10))
        .unwrap()
        .sketch_fade
        .as_mut()
        .unwrap()
        .enabled = false;
    let plain = paint(&doc);
    let mut ink = 0;
    for (x, y, p) in plain.enumerate_pixels() {
        if p[3] != 0 {
            ink += 1;
        }
        let expected = (f64::from(p[3]) * (1. - (f64::from(x) + 0.5) / 48.)).round() as u8;
        assert!(
            expected.abs_diff(faded.get_pixel(x, y)[3]) <= 1,
            "alpha mismatch at {x},{y}"
        );
    }
    assert!(ink > 40, "test must include glyph outlines");
}

fn pdf_control() -> (Vec<u8>, Document) {
    let doc = interop::import_sketch_report(&fade_panel())
        .unwrap()
        .document;
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options = serde_json::from_value(json!({
        "pageId":id(2),"width":192,"height":64,"transparent":true,"view":{"x":0,"y":0,"zoom":1}
    }))
    .unwrap();
    (engine.export_pdf_vector(&options).unwrap(), doc)
}

#[test]
fn vector_pdf_encodes_a_single_opacity_group_for_each_fade() {
    let (bytes, _) = pdf_control();
    let pdf = String::from_utf8_lossy(&bytes);
    assert_eq!(pdf.matches("/SMask << /S /Luminosity").count(), 2);
    assert!(pdf.contains("/ShadingType 2 /ColorSpace /DeviceGray"));
    assert!(pdf.contains("/ShadingType 3 /ColorSpace /DeviceGray"));
    assert!(!pdf.contains("/Subtype /Image"));
}

#[test]
fn vector_pdf_applies_uniform_opacity_to_fade() {
    let doc = interop::import_sketch_report(&fade_panel())
        .unwrap()
        .document;
    let mut faded = doc.clone();
    faded.nodes.get_mut(&id(10)).unwrap().opacity = 0.75;
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&faded).unwrap())
        .unwrap();
    let options = serde_json::from_value(json!({
        "pageId":id(2),"width":192,"height":64,"transparent":true,"view":{"x":0,"y":0,"zoom":1}
    }))
    .unwrap();
    let bytes = engine.export_pdf_vector(&options).unwrap();
    let pdf = String::from_utf8_lossy(&bytes);
    assert!(
        pdf.contains("/ca 0.75"),
        "uniform Fade opacity was dropped from vector PDF"
    );
}

#[test]
fn fade_mask_intervals_and_alpha_masks_apply_uniform_opacity() {
    let mut shape = interop::import_sketch_report(&shape_mask_fade())
        .unwrap()
        .document;
    let before = render(&shape, 1).get_pixel(32, 10)[3];
    shape.nodes.get_mut(&id(10)).unwrap().opacity = 0.5;
    let after = render(&shape, 1).get_pixel(32, 10)[3];
    assert!(before > 0);
    assert!(after.abs_diff(before / 2) <= 3, "shape mask fade opacity {before}->{after}");
    let mut alpha = interop::import_sketch_report(&alpha_mask_fade())
        .unwrap()
        .document;
    let before = render(&alpha, 1).get_pixel(32, 32)[3];
    alpha.nodes.get_mut(&id(10)).unwrap().opacity = 0.5;
    let after = render(&alpha, 1).get_pixel(32, 32)[3];
    assert!(before > 0);
    assert!(after.abs_diff(before / 2) <= 3, "alpha mask fade opacity {before}->{after}");
}

#[test]
#[cfg(target_os = "macos")]
#[ignore = "Requires macOS Quartz and scripts/run-test.mjs"]
fn quartz_reads_both_pdf_fades_and_the_disabled_control() {
    let (bytes, doc) = pdf_control();
    let dir = PathBuf::from(env::var_os("FUTUREOX_TEST_RUN_DIR").unwrap());
    let input = dir.join("vectors.pdf");
    let output = dir.join("vectors.png");
    fs::write(&input, bytes).unwrap();
    let status = Command::new("/usr/bin/sips")
        .args(["-s", "format", "png"])
        .arg(input)
        .arg("--out")
        .arg(&output)
        .status()
        .unwrap();
    assert!(status.success());
    let quartz = image::open(output).unwrap().into_rgba8();
    let expected = render(&doc, 1);
    assert_eq!(quartz.dimensions(), expected.dimensions());
    let max = quartz
        .pixels()
        .zip(expected.pixels())
        .map(|(a, b)| a[3].abs_diff(b[3]))
        .max()
        .unwrap();
    eprintln!("Quartz vector PDF vs CPU PNG max alpha {max}");
    assert!(max <= 8);
}

fn multi_stop(cs: u32) -> Vec<u8> {
    let files = interop::read_zip_public(&panel()).unwrap();
    let mut page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    for (mode, layer) in page["layers"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        layer["frame"]["width"] = json!(64);
        layer["frame"]["x"] = json!(mode * 64);
        let g = &mut layer["style"]["fills"][0]["gradient"];
        let stops = [
            (0., [1., 0., 0., 0.]),
            (0.5, [0., 1., 0., 1.]),
            (1., [0., 0., 1., 0.5]),
        ];
        g["stops"] = json!(stops.map(
            |(position, [r, g, b, a])| json!({"_class":"gradientStop","position":position,
            "color":{"_class":"color","red":r,"green":g,"blue":b,"alpha":a}})
        ));
    }
    archive_space(
        page["layers"].as_array_mut().unwrap().drain(..).collect(),
        cs,
    )
}

fn render_profile(doc: &Document, scale: u32, cs: u32) -> image::RgbaImage {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let bytes = engine
        .render_region_png(
            &serde_json::from_value(json!({
                "pageId":id(2),"scale":scale,
                "bounds":{"x":0,"y":0,"width":192,"height":64},
                "colorOutput":{"space":if cs==1 {"srgb"}else{"display-p3"},"toneMap":"clip"}
            }))
            .unwrap(),
        )
        .unwrap();
    if cs == 2 {
        assert_eq!(bytes[24], 16, "managed PNG bit depth");
        assert!(bytes.windows(4).any(|b| b == b"iCCP"));
    }
    image::load_from_memory(&bytes).unwrap().into_rgba8()
}

#[test]
fn transparent_rgb_stops_retain_straight_channels_in_srgb_and_p3() {
    for cs in [1, 2] {
        let doc = interop::import_sketch_report(&multi_stop(cs))
            .unwrap()
            .document;
        let cpu = render_profile(&doc, 1, cs);
        let mid = cpu.get_pixel(16, 24).0;
        assert!(
            mid[0].abs_diff(125) <= 2 && mid[1].abs_diff(132) <= 2 && mid[3].abs_diff(131) <= 2,
            "{mid:?}"
        );
        let bytes = futureox_design_kernel::binfmt::encode(&doc);
        let persisted = futureox_design_kernel::binfmt::decode(&bytes).unwrap();
        let back = interop::import_sketch_report(&interop::export_sketch(&persisted).unwrap())
            .unwrap()
            .document;
        assert_eq!(render_profile(&back, 1, cs), cpu);
    }
}

#[test]
fn perceptual_hdr_preserves_negative_and_highlight_values_and_rejects_sdr_exchange() {
    let mut doc = interop::import_sketch_report(&multi_stop(2))
        .unwrap()
        .document;
    for index in [11, 12] {
        let color = "color(display-p3 1.75 -0.125 0.25 / 1)";
        doc.nodes.get_mut(&id(index)).unwrap().fills[0].stops[1].color = color.into();
    }
    let encoded = futureox_design_kernel::binfmt::encode(&doc);
    let restored = futureox_design_kernel::binfmt::decode(&encoded).unwrap();
    assert_eq!(restored.nodes[&id(11)].fills, doc.nodes[&id(11)].fills);
    assert!(interop::export_sketch(&restored).is_err());
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&restored).unwrap())
        .unwrap();
    let pixels=engine.render_linear(&serde_json::from_value(json!({
        "pageId":id(2),"width":192,"height":64,"transparent":true,"view":{"x":0,"y":0,"zoom":1}
    })).unwrap()).unwrap();
    for start in [64, 128] {
        let pixel = pixels[24 * 192 + start + 32].0;
        assert!(pixel[0] > 1.5 && pixel[1] < 0., "{pixel:?}");
    }
}

#[test]
#[ignore = "Requires SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn ghent_native_srgb_p3_multistop_opacity() {
    // Compare both black and white composites. Straight storage below zero
    // alpha is unconstrained, and must not dominate this pixel comparison.
    let channel = |p: [u8; 4], c: usize, paper: f64| {
        let a = f64::from(p[3]) / 255.;
        (f64::from(p[c]) * a + paper * (1. - a)).round() as u8
    };
    for cs in [1, 2] {
        let source = multi_stop(cs);
        let doc = interop::import_sketch_report(&source).unwrap().document;
        let saved = interop::export_sketch(&doc).unwrap();
        for scale in [1, 2] {
            let reference = native(&format!("multi-{cs}"), &source, scale);
            assert_eq!(
                native(&format!("multi-roundtrip-{cs}"), &saved, scale),
                reference
            );
            let cpu = render_profile(&doc, scale, cs);
            let mut max = [0; 3];
            for (x, y, p) in reference.enumerate_pixels() {
                let actual = cpu.get_pixel(x, y).0;
                let mut d = actual[3].abs_diff(p[3]);
                for paper in [0., 255.] {
                    for c in 0..3 {
                        d = d.max(channel(actual, c, paper).abs_diff(channel(p.0, c, paper)));
                    }
                }
                let i = (x / 64 / scale) as usize;
                max[i] = max[i].max(d);
            }
            eprintln!("multi-stop space={cs} scale={scale}x max alpha and composited RGB {max:?}");
            assert!(max[0] <= 3 && max[1] <= 8 && max[2] <= 8);
        }
    }
}

fn alpha_mask_fade() -> Vec<u8> {
    let files = interop::read_zip_public(&fade_panel()).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    let mut mask = page["layers"][0].clone();
    mask["hasClippingMask"] = json!(true);
    mask["clippingMaskMode"] = json!(1);
    mask["style"]["contextSettings"]["opacity"] = json!(1.);
    let mut ink = page["layers"][2].clone();
    ink["frame"] = json!({"_class":"rect","x":12,"y":12,"width":40,"height":40});
    ink["style"]["fills"][0]["color"] =
        json!({"_class":"color","red":0,"green":0,"blue":1,"alpha":1});
    archive(vec![mask, ink])
}

#[test]
fn alpha_mask_fade_applies_only_to_its_siblings() {
    let doc = interop::import_sketch_report(&alpha_mask_fade())
        .unwrap()
        .document;
    let px = render(&doc, 1);
    assert_eq!(px.get_pixel(10, 32)[3], 0);
    assert_eq!(&px.get_pixel(32, 32).0[..3], &[0, 0, 255]);
    assert!(px.get_pixel(32, 32)[3].abs_diff(125) <= 2);
}

#[test]
#[ignore = "Requires SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn native_alpha_mask_fade() {
    let source = alpha_mask_fade();
    let doc = interop::import_sketch_report(&source).unwrap().document;
    let saved = interop::export_sketch(&doc).unwrap();
    for scale in [1, 2] {
        let original = native("alpha-fade", &source, scale);
        assert_eq!(original, native("alpha-fade-reopened", &saved, scale));
        let cpu = render(&doc, scale);
        let max = original
            .pixels()
            .zip(cpu.pixels())
            .map(|(a, b)| a[3].abs_diff(b[3]))
            .max()
            .unwrap();
        eprintln!("alpha mask Fade {scale}x maximum alpha difference: {max}");
        assert!(max <= 5);
    }
}

fn shape_mask_fade() -> Vec<u8> {
    let files = interop::read_zip_public(&alpha_mask_fade()).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    let panels = (0..3).map(|i| {
        let mut mask=page["layers"][0].clone();
        mask["clippingMaskMode"]=json!(0);
        mask["do_objectID"]=json!(id(10+4*i));
        mask["name"]=json!(format!("Shape{i}"));
        mask["isVisible"]=json!(i!=2);
        mask["style"]["contextSettings"]["opacity"]=json!(1.);
        let mut blue=page["layers"][1].clone();
        blue["do_objectID"]=json!(id(11+4*i));
        blue["name"]=json!(format!("Blue{i}"));
        blue["frame"]=json!({"_class":"rect","x":0,"y":12,"width":64,"height":24});
        blue["style"]["contextSettings"]["opacity"]=json!(if i==1{0.5}else{1.});
        let mut tail=blue.clone();
        tail["do_objectID"]=json!(id(12+4*i));
        tail["name"]=json!(format!("Break{i}"));
        tail["shouldBreakMaskChain"]=json!(true);
        tail["frame"]=json!({"_class":"rect","x":0,"y":38,"width":64,"height":2});
        tail["style"].as_object_mut().unwrap().remove("contextSettings");
        json!({"_class":"group","name":format!("Frame{i}"),"do_objectID":id(13+4*i),
            "groupBehavior":1,"clippingBehavior":1,"frame":{"_class":"rect","x":64*i,"y":0,"width":64,"height":64},
            "style":{"_class":"style","fills":[]},"layers":[mask,blue,tail]})
    }).collect();
    archive(panels)
}

fn isolated_fade_layer(engine: &mut Engine, ids: &[String]) -> image::RgbaImage {
    let args = serde_json::from_value(json!({"pageId":id(2),"scale":1,"nodeIds":ids,
        "bounds":{"x":0,"y":0,"width":64,"height":64}}))
    .unwrap();
    image::load_from_memory(&engine.render_region_png(&args).unwrap())
        .unwrap()
        .into_rgba8()
}

#[test]
fn shape_mask_fades_one_completed_interval_but_not_independent_sibling_exports() {
    let report = interop::import_sketch_report(&shape_mask_fade()).unwrap();
    assert!(!report.warnings.iter().any(|s| s.contains("Sketch Fade")));
    let doc = report.document;
    let all = render(&doc, 1);
    use futureox_design_kernel::sketch::{Document as Native, Session, preview::display_snapshot};
    let source = Session::new(Native::from_sketch(&shape_mask_fade()).unwrap(), id(1), 1).unwrap();
    let preview = display_snapshot(&source, &id(2)).unwrap().document;
    assert_eq!(render(&preview, 1), all);
    for i in 0..3 {
        assert_eq!(all.get_pixel(i * 64 + 2, 38).0, [0, 0, 255, 255]);
    }
    assert!(
        all.get_pixel(32, 10)[3].abs_diff(125) <= 2,
        "mask underpaint"
    );
    assert!(
        all.get_pixel(32, 32)[3].abs_diff(125) <= 2,
        "clipped opaque sibling"
    );
    let mixed = all.get_pixel(96, 32).0;
    assert!(
        mixed[0].abs_diff(126) <= 3 && mixed[2].abs_diff(129) <= 3 && mixed[3].abs_diff(125) <= 2,
        "{mixed:?}"
    );
    assert_eq!(all.get_pixel(160, 10)[3], 0, "hidden underpaint");
    assert_eq!(
        all.get_pixel(160, 32).0,
        [0, 0, 255, 255],
        "hidden shape still clips, but does not fade"
    );
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let vector_options = serde_json::from_value(json!({
        "pageId": id(2), "width": 192, "height": 64, "view":{"x":0,"y":0,"zoom":1}
    }))
    .unwrap();
    let bytes = engine.export_pdf_vector(&vector_options).unwrap();
    let pdf = String::from_utf8_lossy(&bytes);
    assert_eq!(pdf.matches("/SMask << /S /Alpha").count(), 3);
    assert_eq!(pdf.matches("/SMask << /S /Luminosity").count(), 2);
    assert!(!pdf.contains("/Subtype /Image"));
    let alone = isolated_fade_layer(&mut engine, &[id(10)]);
    assert_eq!(&alone.get_pixel(32, 16).0[..3], &[255, 0, 0]);
    assert!(alone.get_pixel(32, 16)[3].abs_diff(125) <= 2);
    let sibling = isolated_fade_layer(&mut engine, &[id(11)]);
    assert_eq!(sibling.get_pixel(32, 16).0, [0, 0, 255, 255]);
    assert_eq!(sibling.get_pixel(2, 16)[3], 0);
    let both = isolated_fade_layer(&mut engine, &[id(10), id(11)]);
    assert!(both.get_pixel(32, 16)[3].abs_diff(125) <= 2);
    assert_eq!(both.get_pixel(2, 16)[3], 0);
    assert_eq!(
        &both.get_pixel(32, 38).0[..3],
        &[255, 0, 0],
        "unselected chain break stays excluded"
    );
    use futureox_design_kernel::editing::DocumentPatch;
    let mut hidden = doc.clone();
    hidden.nodes.get_mut(&id(10)).unwrap().visible = false;
    engine
        .apply_document_patch(&DocumentPatch::between(&doc, &hidden).unwrap())
        .unwrap();
    assert_eq!(
        isolated_fade_layer(&mut engine, &[id(13)]).get_pixel(32, 16)[3],
        255
    );
    engine
        .apply_document_patch(&DocumentPatch::between(&hidden, &doc).unwrap())
        .unwrap();
    assert_eq!(isolated_fade_layer(&mut engine, &[id(10)]), alone);
    let mut root = doc;
    let frame = root.nodes.remove(&id(13)).unwrap();
    root.pages[0].children.splice(..1, frame.children);
    engine.load_document(&serde_json::to_string(&root).unwrap()).unwrap();
    assert_eq!(isolated_fade_layer(&mut engine, &[id(10)]), alone);
    assert_eq!(isolated_fade_layer(&mut engine, &[id(11)]), sibling);
    assert_eq!(isolated_fade_layer(&mut engine, &[id(10), id(11)]), both);
}

#[test]
#[ignore = "Requires SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn native_shape_mask_and_fade_match_page_and_layer_exports() {
    let source = shape_mask_fade();
    let doc = interop::import_sketch_report(&source).unwrap().document;
    let saved = interop::export_sketch(&doc).unwrap();
    for scale in [1, 2] {
        let original = native("shape-fade", &source, scale);
        assert_eq!(original, native("shape-fade-reopened", &saved, scale));
        let cpu = render(&doc, scale);
        assert_eq!(original.dimensions(), cpu.dimensions());
        let mut max = 0;
        for (a, b) in original.pixels().zip(cpu.pixels()) {
            max = max.max(a[3].abs_diff(b[3]));
            for k in 0..3 {
                let premul =
                    |p: &image::Rgba<u8>| ((u32::from(p[k]) * u32::from(p[3]) + 127) / 255) as u8;
                max = max.max(premul(a).abs_diff(premul(b)));
            }
        }
        eprintln!("Shape Fade {scale}x maximum premultiplied RGBA difference: {max}");
        assert!(max <= 5);
    }
    let dir = PathBuf::from(env::var_os("FUTUREOX_TEST_RUN_DIR").unwrap());
    let run = Command::new(env::var_os("SKETCHTOOL").unwrap())
        .args(["export", "layers"])
        .arg(dir.join("shape-fade.sketch"))
        .arg(format!("--items={},{}", id(10), id(11)))
        .arg(format!("--output={}", dir.display()))
        .arg("--formats=png")
        .status()
        .unwrap();
    assert!(run.success());
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    for (name, n, x, y, w, h) in [
        ("Shape0.png", 10, 8, 8, 48, 48),
        ("Blue0.png", 11, 8, 12, 48, 24),
    ] {
        let native = image::open(dir.join(name)).unwrap().into_rgba8();
        assert_eq!(native.dimensions(), (w, h));
        let actual = isolated_fade_layer(&mut engine, &[id(n)]);
        for (dx, dy, p) in native.enumerate_pixels() {
            let q = actual.get_pixel(x + dx, y + dy);
            assert!(p[3].abs_diff(q[3]) <= 2);
            assert_eq!(&p.0[..3], &q.0[..3]);
        }
    }
}

#[test]
#[cfg(target_os = "macos")]
#[ignore = "Requires Quartz, SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn quartz_vector_mask_intervals_match_sketch_png_without_embedded_images() {
    let dir = PathBuf::from(env::var_os("FUTUREOX_TEST_RUN_DIR").unwrap());
    for (name, source) in [("shape", shape_mask_fade()), ("alpha", alpha_mask_fade())] {
        let reference = native(name, &source, 1);
        let doc = interop::import_sketch_report(&source).unwrap().document;
        let bytes = futureox_design_kernel::pdf_export::encode_pdf_vector(
            &doc, &id(2), 192., 64., None,
        ).unwrap();
        let pdf = String::from_utf8_lossy(&bytes);
        assert!(!pdf.contains("/Subtype /Image"));
        assert!(pdf.contains("/SMask << /S /Alpha"));
        assert!(pdf.contains("/SMask << /S /Luminosity"));
        let input = dir.join(format!("{name}.pdf"));
        let output = dir.join(format!("quartz-{name}.png"));
        fs::write(&input, bytes).unwrap();
        let result = Command::new("/usr/bin/sips")
            .args(["-s", "format", "png"])
            .arg(input)
            .arg("--out")
            .arg(&output)
            .output()
            .unwrap();
        assert!(result.status.success());
        let actual = image::open(output).unwrap().into_rgba8();
        assert_eq!(reference.dimensions(), actual.dimensions());
        let difference = reference.pixels().zip(actual.pixels())
            .map(|(a, b)| a[3].abs_diff(b[3])).max().unwrap();
        eprintln!("Quartz vector PDF vs Sketch {name} mask max alpha {difference}");
        assert!(difference <= 5);
    }
}

#[test]
fn pdf_opacity_groups_reject_dependent_blends_and_unrepresentable_color() {
    use futureox_design_kernel::pdf_export::encode_pdf_vector;
    let mut doc = interop::import_sketch_report(&shape_mask_fade()).unwrap().document;
    doc.nodes.get_mut(&id(11)).unwrap().blend = "color-dodge".into();
    assert!(encode_pdf_vector(&doc, &id(2), 192., 64., None).unwrap_err().contains("masking"));
    doc.nodes.get_mut(&id(11)).unwrap().blend = "normal".into();
    doc.color_management = Some(Default::default());
    doc.nodes.get_mut(&id(11)).unwrap().fills[0].color = "color(display-p3 1.4 0 0)".into();
    assert!(encode_pdf_vector(&doc, &id(2), 192., 64., None).unwrap_err().contains("color-managed"));
}

#[test]
fn p3_mask_groups_keep_the_profile_and_reject_hdr_highlights() {
    use futureox_design_kernel::{export::{display_p3_icc_profile, pdf_icc_based_object}, pdf_export::encode_pdf_vector};
    let files = interop::read_zip_public(&shape_mask_fade()).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    let source = archive_space(page["layers"].as_array().unwrap().clone(), 2);
    let mut doc = interop::import_sketch_report(&source).unwrap().document;
    let bytes = encode_pdf_vector(&doc, &id(2), 192., 64., None).unwrap();
    let object = pdf_icc_based_object(&display_p3_icc_profile().unwrap()).unwrap();
    assert_eq!(bytes.windows(object.len()).filter(|window| *window == object).count(), 1);
    assert!(!String::from_utf8_lossy(&bytes).contains("/Subtype /Image"));
    for channel in ["-0.01", "1.01"] {
        doc.nodes.get_mut(&id(11)).unwrap().fills[0].color = format!("color(display-p3 0 {channel} 0)");
        assert!(encode_pdf_vector(&doc, &id(2), 192., 64., None).unwrap_err().contains("HDR"));
    }
}

#[test]
fn classic_rgb_transparent_gradients_are_vector_color_and_alpha_shadings() {
    use futureox_design_kernel::pdf_export::encode_pdf_vector;
    for profile in [1, 2] {
        let mut doc = interop::import_sketch_report(&multi_stop(profile)).unwrap().document;
        let all=encode_pdf_vector(&doc,&id(2),192.,64.,None).unwrap();
        let source=String::from_utf8_lossy(&all);
        assert_eq!(source.matches("/FunctionType 4").count(),4);
        assert!(source.contains(" cos ") && source.contains(" sin "));
        assert!(!source.contains("/Subtype /Image"));
        for n in [11, 12] { doc.nodes.get_mut(&id(n)).unwrap().visible = false; }
        let bytes = encode_pdf_vector(&doc, &id(2), 192., 64., None).unwrap();
        let pdf = String::from_utf8_lossy(&bytes);
        assert!(!pdf.contains("/Subtype /Image"));
        assert!(pdf.contains("/ShadingType 2 /ColorSpace /DeviceGray"));
        assert!(pdf.contains("/SMask << /S /Luminosity"));
        assert!(pdf.contains("/C0 [1 0 0] /C1 [0 1 0]"));
        assert!(pdf.contains("/C0 [0] /C1 [1]"));
        assert!(pdf.contains("/C0 [1] /C1 [0.5]"));
    }
}

#[test]
#[ignore = "Requires SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn sketch_fade_blends_the_complete_mask_interval_in_document_space() {
    let files = interop::read_zip_public(&shape_mask_fade()).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    let modes = [1, 2, 4, 5, 7, 9, 10, 11, 12, 13, 14, 15];
    let mut layers = Vec::new();
    for (row, mode) in modes.into_iter().enumerate() {
        // Unmasked layer, shape mask, alpha mask, blended lone sibling.
        for role in 0..4 {
            let mut panel = page["layers"][0].clone();
            let base = (10 + row * 20 + role * 5) as u8;
            panel["do_objectID"] = json!(id(base));
            panel["frame"]["x"] = json!(64*role);
            panel["frame"]["y"] = json!(64*row);
            let children = panel["layers"].as_array_mut().unwrap();
            let mut background = children[1].clone();
            background["frame"] = json!({"_class":"rect","x":0,"y":0,"width":64,"height":64});
            children.insert(0, background);
            for (i, layer) in children.iter_mut().enumerate() {
                layer["do_objectID"] = json!(id(base+1+i as u8));
            }
            for (i, [r,g,b,a]) in [[0.24,0.73,0.37,0.8],[0.78,0.34,0.61,0.73],[0.24,0.07,0.98,0.49]].into_iter().enumerate() {
                children[i]["style"]["fills"][0]["color"] = json!({"_class":"color","red":r,"green":g,"blue":b,"alpha":a});
            }
            children[1]["hasClippingMask"] = json!(role!=0);
            children[1]["clippingMaskMode"] = json!(u8::from(role==2));
            children[1+usize::from(role==3)]["style"]["contextSettings"]["blendMode"] = json!(mode);
            layers.push(panel);
        }
    }
    let archive = archive(layers);
    let expected = native_region("blend-masks", &archive, 1, 256, 768);
    let doc = interop::import_sketch_report(&archive).unwrap().document;
    let mut engine = Engine::new();
    engine.load_document(&serde_json::to_string(&doc).unwrap()).unwrap();
    let options = serde_json::from_value(json!({"pageId":id(2),"scale":1,
        "bounds":{"x":0,"y":0,"width":256,"height":768}})).unwrap();
    let actual = image::load_from_memory(&engine.render_region_png(&options).unwrap()).unwrap().into_rgba8();
    assert_eq!(actual.dimensions(),expected.dimensions());
    let mut worst = [0u8;4];
    for (x,y,p) in expected.enumerate_pixels() {
        let q = actual.get_pixel(x,y);
        let max = &mut worst[x as usize / 64];
        *max = (*max).max(p[3].abs_diff(q[3]));
        for c in 0..3 {
            let premul = |p:&image::Rgba<u8>| ((u32::from(p[c]) * u32::from(p[3]) + 127) / 255) as u8;
            *max = (*max).max(premul(p).abs_diff(premul(q)));
        }
    }
    eprintln!("12 Sketch blends vs CPU by role {worst:?}");
    assert!(worst.iter().all(|d| *d <= 4));
    let bytes = futureox_design_kernel::pdf_export::encode_pdf_vector(&doc,&id(2),256.,768.,None).unwrap();
    let pdf = String::from_utf8_lossy(&bytes);
    assert_eq!(pdf.matches("/BM /Multiply /SMask").count(),4);
    assert_eq!(pdf.matches("/BM /Difference /SMask").count(),4);
    assert!(!pdf.contains("/Subtype /Image"));
}

#[test]
#[ignore="Requires macOS Quartz, SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn quartz_perceptual_and_vibrant_pdf_matches_native_multi_stop_gradient_pixels() {
    let dir=PathBuf::from(env::var_os("FUTUREOX_TEST_RUN_DIR").unwrap());
    let reader=dir.join("pdf-read");
    let helper=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../frontend/design-desktop/test/ghent-pdf-compare.swift");
    assert!(Command::new("swiftc").arg(helper).arg("-o").arg(&reader).status().unwrap().success());
    for (cs,profile) in [(1,"srgb"),(2,"display-p3")] {
        let input=multi_stop(cs);
        let reference=native_region(&format!("pdf-{profile}"),&input,1,192,64);
        let doc=interop::import_sketch_report(&input).unwrap().document;
        let path=dir.join(format!("gradients-{cs}.pdf"));
        fs::write(&path,futureox_design_kernel::pdf_export::encode_pdf_vector(&doc,&id(2),192.,64.,None).unwrap()).unwrap();
        let result=Command::new(&reader).arg(&path).args([profile,"192","64"]).output().unwrap();
        assert!(result.status.success(),"{}",String::from_utf8_lossy(&result.stderr));
        assert_eq!(result.stdout.len(),192*64*4);
        let mut worst=[0;3];
        for (x,y,p) in reference.enumerate_pixels() {
            let at=(192*y+x) as usize*4;
            let index=x as usize / 64;
            for c in 0..4 {
                let native=if c==3 {p[c]}else{((u32::from(p[c])*u32::from(p[3])+127)/255) as u8};
                worst[index]=worst[index].max(native.abs_diff(result.stdout[at+c]));
            }
        }
        eprintln!("{profile} Classic, Perceptual, Vibrant PDF vs native premultiplied max {worst:?}");
        assert!(worst.iter().all(|d|*d<=8));
    }
}

fn rotated_mask_archive(opaque: bool) -> Vec<u8> {
    let files = interop::read_zip_public(&shape_mask_fade()).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    let mut frame = page["layers"][0].clone();
    let mask = &mut frame["layers"][0];
    mask["rotation"] = json!(21);
    for corner in mask["points"].as_array_mut().unwrap() {
        corner["cornerRadius"] = json!(6);
    }
    if opaque {
        return archive(vec![frame]);
    }
    // Match the Nested Electron panel: the single sibling contains a
    // radial alpha mask, with an independent horizontal break above it.
    let mut alpha = frame["layers"][0].clone();
    alpha["do_objectID"] = json!(id(30));
    alpha["rotation"] = json!(0);
    alpha["clippingMaskMode"] = json!(1);
    alpha["frame"] = json!({"_class":"rect","x":0,"y":0,"width":64,"height":48});
    alpha["style"]["fills"][0]["color"]["alpha"] = json!(0.75);
    for point in alpha["points"].as_array_mut().unwrap() {
        point["cornerRadius"] = json!(0);
    }
    let fade = &mut alpha["style"]["contextSettings"]["gradient"];
    fade["gradientType"] = json!(1);
    fade["elipseLength"] = json!(0.7);
    fade["from"] = json!("{0.5, 0.5}");
    let mut ink = frame["layers"][1].clone();
    ink["style"]["contextSettings"]["opacity"] = json!(0.5);
    let mut inner = frame.clone();
    inner["do_objectID"] = json!(id(31));
    inner["layers"] = json!([alpha, ink]);
    frame["layers"][1] = inner;
    archive(vec![frame])
}

#[test]
fn rotated_fade_masks_do_not_square_edge_coverage() {
    let doc = interop::import_sketch_report(&rotated_mask_archive(false))
        .unwrap()
        .document;
    let pixels = render(&doc, 1);
    // At x=11.5, y=45.5 this pixel is 0.02 pt inside the left edge.
    // The opacity gradient starts at 100%, so coverage is about one
    // half, even though both the shape and ramp have a 48-point box.
    assert!(pixels.get_pixel(11, 45)[3].abs_diff(134) <= 6);
}

fn parent_rotated_mask(opaque: bool) -> Vec<u8> {
    // Identical layer positions on the page. Move the mask rotation up
    // one level and counter-rotate the clipped sibling about the same center.
    let files = interop::read_zip_public(&rotated_mask_archive(opaque)).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    let mut frame = page["layers"][0].clone();
    let mut parent = frame.clone();
    parent["do_objectID"] = json!(id(32));
    parent["rotation"] = json!(21);
    let mut counter = parent.clone();
    counter["do_objectID"] = json!(id(33));
    counter["rotation"] = json!(-21);
    counter["layers"] = json!([frame["layers"][1]]);
    let mut mask = frame["layers"][0].clone();
    mask["rotation"] = json!(0);
    parent["layers"] = json!([mask, counter]);
    frame["layers"] = json!([parent, frame["layers"][2]]);
    archive(vec![frame])
}

#[test]
fn parent_rotated_fade_preserves_the_clipped_edge() {
    let doc = interop::import_sketch_report(&parent_rotated_mask(true)).unwrap().document;
    let pixels = render(&doc, 1);
    let edge = pixels.get_pixel(4, 27).0;
    assert_eq!(&edge[..3], &[0, 0, 255]);
    assert!(edge[3].abs_diff(110) <= 2);
    assert_eq!(doc.nodes[&id(10)].transform.0, [1., 0., 0., 1., 8., 8.]);
}

#[test]
#[cfg(target_os = "macos")]
#[ignore = "Requires SKETCHTOOL 2026.4.1, Quartz and scripts/run-test.mjs"]
fn parent_rotated_mask_matches_native_and_keeps_vector_pdf() {
    let dir = PathBuf::from(env::var_os("FUTUREOX_TEST_RUN_DIR").unwrap());
    let reader = dir.join("pdf-read");
    let helper = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-desktop/test/ghent-pdf-compare.swift");
    assert!(Command::new("swiftc").arg(helper).arg("-o").arg(&reader).status().unwrap().success());
    for opaque in [false, true] {
        let local = rotated_mask_archive(opaque);
        let inherited = parent_rotated_mask(opaque);
        let doc = interop::import_sketch_report(&inherited).unwrap().document;
        let path = dir.join("parent-rotation.pdf");
        let pdf = futureox_design_kernel::pdf_export::encode_pdf_vector(&doc, &id(2), 192., 64., None).unwrap();
        let body = String::from_utf8_lossy(&pdf);
        assert!(body.contains("/SMask") && body.contains(" c ") && !body.contains("/Subtype /Image"));
        fs::write(&path, &pdf).unwrap();
        let result = Command::new(&reader).arg(&path).args(["srgb", "192", "64"]).output().unwrap();
        assert!(result.status.success() && result.stdout.len() == 192 * 64 * 4);
        let premul = |p: &image::Rgba<u8>, c: usize| {
            if c == 3 { p[3] } else { ((u32::from(p[c]) * u32::from(p[3]) + 127) / 255) as u8 }
        };
        for scale in [1, 2, 4] {
            let expected = native(&format!("inherited-{opaque}"), &inherited, scale);
            let direct = native(&format!("direct-{opaque}"), &local, scale);
            assert!(expected == direct, "Native placement changed");
            let actual = render(&doc, scale);
            assert_eq!(actual.dimensions(), expected.dimensions());
            let mut max = 0;
            let (mut pdf_max, mut over_ten) = (0, 0);
            for (i, (p, q)) in expected.pixels().zip(actual.pixels()).enumerate() {
                let mut worst = 0;
                for c in 0..4 {
                    max = max.max(premul(p, c).abs_diff(premul(q, c)));
                    if scale == 1 {
                        worst = worst.max(premul(p, c).abs_diff(result.stdout[4*i+c]));
                    }
                }
                pdf_max = pdf_max.max(worst);
                over_ten += usize::from(worst > 10);
            }
            eprintln!("Parent rotation opaque={opaque} {scale}x PNG maximum {max}");
            if scale == 1 {
                eprintln!("PDF maximum {pdf_max}, over 10 {over_ten}");
                assert!(pdf_max <= 28 && over_ten <= 11);
            }
            assert!(max <= 4);
        }
    }
}

#[test]
#[ignore = "Requires SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn rotated_mask_edge_coverage_matches_sketch_at_multiple_scales() {
    for opaque in [false, true] {
        let raw = rotated_mask_archive(opaque);
        let doc = interop::import_sketch_report(&raw).unwrap().document;
        let inverse = doc.nodes[&id(10)].transform.inverse().unwrap();
        for scale in [1, 2, 4] {
            let sketch = native(&format!("rotated-mask-{opaque}"), &raw, scale);
            let cpu = render(&doc, scale);
            assert_eq!(cpu.dimensions(), sketch.dimensions());
            let mut maximum = [0u8; 2];
            for (x, y, p) in sketch.enumerate_pixels() {
                let local = inverse.point(futureox_design_kernel::math::Point::new(
                    (f64::from(x) + 0.5) / f64::from(scale),
                    (f64::from(y) + 0.5) / f64::from(scale),
                ));
                let curve = (local.x - 24.).abs() > 17.5 && (local.y - 24.).abs() > 17.5;
                let max = &mut maximum[usize::from(curve)];
                let q = cpu.get_pixel(x, y);
                *max = (*max).max(p[3].abs_diff(q[3]));
                for k in 0..3 {
                    let premul = |s: &image::Rgba<u8>| {
                        ((u32::from(s[k]) * u32::from(s[3]) + 127) / 255) as u8
                    };
                    *max = (*max).max(premul(p).abs_diff(premul(q)));
                }
            }
            eprintln!("Rotated mask opaque={opaque} {scale}x maximum flat/curve {maximum:?}");
            assert!(maximum[0] <= 5 && maximum[1] <= 4);
        }
    }
}

#[test]
fn an_opaque_clipped_layer_does_not_leak_underpaint_at_an_edge() {
    let doc = interop::import_sketch_report(&rotated_mask_archive(true))
        .unwrap()
        .document;
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let merged = isolated_fade_layer(&mut engine, &[id(13)]);
    assert_eq!(&merged.get_pixel(4, 27).0[..3], &[0, 0, 255]);
    let paint = isolated_fade_layer(&mut engine, &[id(10)]);
    assert_eq!(&paint.get_pixel(4, 27).0[..3], &[255, 0, 0]);
    assert_eq!(paint.get_pixel(0, 0)[3], 0);
    let ink = isolated_fade_layer(&mut engine, &[id(11)]);
    assert_eq!(ink.get_pixel(32, 20).0, [0, 0, 255, 255]);
    assert_eq!(ink.get_pixel(0, 20)[3], 0);
}

#[test]
#[ignore = "Requires SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn rotated_stencil_matches_other_radii_and_orientations() {
    let files = interop::read_zip_public(&rotated_mask_archive(true)).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    let angles = [7, 21, -30, 45, 70, 172];
    let radii = [2, 6, 8, 12, 18, 24];
    let mut layers = Vec::new();
    for (row, radius) in radii.iter().enumerate() {
        for (column, angle) in angles.iter().enumerate() {
            let mut tile = page["layers"][0].clone();
            let base = 10 + 4 * layers.len() as u8;
            tile["do_objectID"] = json!(id(base));
            tile["frame"]["x"] = json!(column * 64);
            tile["frame"]["y"] = json!(row * 64);
            for (i, child) in tile["layers"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .enumerate()
            {
                child["do_objectID"] = json!(id(base + 1 + i as u8));
            }
            let mask = &mut tile["layers"][0];
            mask["rotation"] = json!(angle);
            for point in mask["points"].as_array_mut().unwrap() {
                point["cornerRadius"] = json!(radius);
            }
            layers.push(tile);
        }
    }
    let bytes = archive(layers);
    let doc = interop::import_sketch_report(&bytes).unwrap().document;
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    for scale in [1, 2] {
        let reference = native_region("rotated-matrix", &bytes, scale, 384, 384);
        let options = serde_json::from_value(json!({"pageId":id(2),"scale":scale,
            "bounds":{"x":0,"y":0,"width":384,"height":384}}))
        .unwrap();
        let actual = image::load_from_memory(&engine.render_region_png(&options).unwrap())
            .unwrap()
            .into_rgba8();
        assert_eq!(reference.dimensions(), actual.dimensions());
        let mut worst = (0u8, 0, 0);
        for (x, y, p) in reference.enumerate_pixels() {
            let q = actual.get_pixel(x, y);
            let mut delta = p[3].abs_diff(q[3]);
            for c in 0..3 {
                let premul =
                    |v: &image::Rgba<u8>| ((u32::from(v[c]) * u32::from(v[3]) + 127) / 255) as u8;
                delta = delta.max(premul(p).abs_diff(premul(q)));
            }
            if delta > worst.0 {
                worst = (delta, x, y);
            }
        }
        eprintln!("36 Sketch masks {scale}x max RGBA and location {worst:?}");
        assert!(worst.0 <= 7);
    }
}

#[test]
#[ignore = "Requires SKETCHTOOL 2026.4.1 and scripts/run-test.mjs"]
fn display_p3_rotated_fade_preserves_precision_across_export_tiles() {
    let files = interop::read_zip_public(&rotated_mask_archive(false)).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    let mut layer = page["layers"][0].clone();
    // All three scales cross an output tile boundary through the curve.
    layer["frame"]["x"] = json!(242);
    let source = archive_space(vec![layer], 2);
    let doc = interop::import_sketch_report(&source).unwrap().document;
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let view = serde_json::from_value(json!({
        "pageId":id(2),"width":64,"height":64,"transparent":true,
        "view":{"x":-242,"y":0,"zoom":1},"rasterProfile":"figma"
    }))
    .unwrap();
    let display = engine.render_linear(&view).unwrap();
    for scale in [1, 2, 4] {
        let sketch = native_region("rotated-p3", &source, scale, 320, 64);
        let request = serde_json::from_value(json!({
            "pageId":id(2),"scale":scale,
            "colorOutput":{"space":"display-p3","toneMap":"none"},
            "bounds":{"x":0,"y":0,"width":320,"height":64}
        }))
        .unwrap();
        let bytes = engine.render_region_png(&request).unwrap();
        assert_eq!(bytes[24], 16);
        assert!(bytes.windows(4).any(|w| w == b"iCCP"));
        assert!(bytes.windows(8).any(|w| w == b"cICP\x0c\x0d\0\x01"));
        let decoded = image::load_from_memory(&bytes).unwrap();
        let rgba16 = decoded.as_rgba16().expect("16-bit Display P3 export");
        assert!(rgba16.pixels().any(|p| p[3] % 257 != 0));
        let actual = decoded.into_rgba8();
        assert_eq!(sketch.dimensions(), actual.dimensions());
        let mut max = 0;
        for (p, q) in sketch.pixels().zip(actual.pixels()) {
            max = max.max(p[3].abs_diff(q[3]));
            for k in 0..3 {
                let premul =
                    |v: &image::Rgba<u8>| ((u32::from(v[k]) * u32::from(v[3]) + 127) / 255) as u8;
                max = max.max(premul(p).abs_diff(premul(q)));
            }
        }
        eprintln!("rotated encoded P3 PNG {scale}x max RGBA {max}");
        assert!(max <= 5);
    }
    let after = engine.render_linear(&view).unwrap();
    assert!(display.iter().zip(&after).all(|(a, b)| a.0 == b.0));
}
