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
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let page = format!("pages/{}", id(2));
    for (name, value) in [
        (
            "meta.json",
            json!({"version":197,"appVersion":"2026.4.1","compatibilityVersion":99}),
        ),
        (
            "document.json",
            json!({"_class":"document","do_objectID":id(1),"colorSpace":1,"pages":[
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
        .args(["--bounds=0,0,192,64", "--formats=png"])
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
fn native_fade_survives_an_unrelated_opacity_edit() {
    let report = interop::import_sketch_report(&fade_panel()).unwrap();
    assert!(!report.warnings.iter().any(|w| w.contains("Sketch Fade")));
    let mut doc = report.document;
    doc.nodes.get_mut(&id(10)).unwrap().opacity = 0.75;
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
