//! Regression tests for Issues #1263, #82, and #891:
//! - #1263 Bug C: Sketch style-level & run-level `MSAttributedStringFontAttribute`
//!   descriptors (including 4 `YouSheBiaoTiHei` style-level descriptors and
//!   variable-font `variation` axis maps) survive `.sketch -> .fd -> .sketch`.
//! - #82: `sketch::preview::display_snapshot` uses `RasterProfile::Analytic` on
//!   unmanaged sRGB Sketch documents (matching the FreeType device mask on
//!   `USWDS colors` crops) while preserving `RasterProfile::Figma` on explicit
//!   `linearSrgbComposite` documents.
//! - #891: 1x analytic vector preview edge verification on the committed icon
//!   fixtures (`Emergency icons.sketch`, `[Legacy] WFP Icons.sketch`) and exact
//!   8-row analytic coverage attribution for `camping.sketch` `(5,7)`.
use base64::Engine as _;
use futureox_design_kernel::binfmt::{decode_authored_json, encode_authored_json};
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::font::FontResource;
use futureox_design_kernel::interop::{export_sketch, import_sketch_report};
use futureox_design_kernel::sketch::preview::display_snapshot;
use futureox_design_kernel::sketch::{Document as NativeSketchDocument, Session as NativeSketchSession};
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use std::path::Path;

fn build_sketch_zip(entries: &[(&str, Value)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    for (name, value) in entries {
        zip.start_file(*name, opts).unwrap();
        zip.write_all(&serde_json::to_vec(value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn normalize_json_numbers(value: Value) -> Value {
    match value {
        Value::Number(num) => {
            if let Some(f) = num.as_f64()
                && f.is_finite()
                && f.fract() == 0.0
                && f >= i64::MIN as f64
                && f <= i64::MAX as f64
            {
                json!(f as i64)
            } else {
                Value::Number(num)
            }
        }
        Value::Array(items) => Value::Array(items.into_iter().map(normalize_json_numbers).collect()),
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| (k, normalize_json_numbers(v)))
                .collect(),
        ),
        other => other,
    }
}

fn collect_sketch_font_descriptors(sketch_bytes: &[u8]) -> BTreeMap<String, (Option<Value>, Vec<Value>)> {
    let mut archive = zip::ZipArchive::new(Cursor::new(sketch_bytes)).unwrap();
    let mut doc_bytes = Vec::new();
    archive.by_name("document.json").unwrap().read_to_end(&mut doc_bytes).unwrap();
    let doc: Value = serde_json::from_slice(&doc_bytes).unwrap();
    let mut out = BTreeMap::new();

    fn walk(layer: &Value, out: &mut BTreeMap<String, (Option<Value>, Vec<Value>)>) {
        if layer["_class"] == "text" {
            let id = layer["do_objectID"].as_str().unwrap_or_default().to_lowercase();
            let style_desc = layer
                .pointer("/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute")
                .cloned()
                .map(normalize_json_numbers);
            let run_descs = layer
                .pointer("/attributedString/attributes")
                .and_then(Value::as_array)
                .map(|runs| {
                    runs.iter()
                        .filter_map(|r| r.pointer("/attributes/MSAttributedStringFontAttribute").cloned())
                        .map(normalize_json_numbers)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            out.insert(id, (style_desc, run_descs));
        }
        if let Some(children) = layer.get("layers").and_then(Value::as_array) {
            for child in children {
                walk(child, out);
            }
        }
    }

    for page_ref in doc["pages"].as_array().into_iter().flatten() {
        let Some(ref_path) = page_ref["_ref"].as_str() else { continue };
        let mut page_bytes = Vec::new();
        archive
            .by_name(&format!("{ref_path}.json"))
            .unwrap()
            .read_to_end(&mut page_bytes)
            .unwrap();
        let page: Value = serde_json::from_slice(&page_bytes).unwrap();
        if let Some(layers) = page.get("layers").and_then(Value::as_array) {
            for layer in layers {
                walk(layer, &mut out);
            }
        }
    }
    out
}

fn text_layer_with_style_and_run_fonts(
    id: &str,
    text: &str,
    y: f64,
    style_descriptor: Option<Value>,
    run_descriptor: Value,
) -> Value {
    let mut text_style = json!({
        "_class": "textStyle",
        "verticalAlignment": 0
    });
    if let Some(desc) = style_descriptor {
        text_style["encodedAttributes"] = json!({
            "MSAttributedStringFontAttribute": desc
        });
    }
    json!({
        "_class": "text",
        "do_objectID": id,
        "name": text,
        "isVisible": true,
        "textBehaviour": 0,
        "lineSpacingBehaviour": 2,
        "frame": { "_class": "rect", "constrainProportions": false, "x": 20.0, "y": y, "width": 320.0, "height": 48.0 },
        "style": {
            "_class": "style",
            "textStyle": text_style
        },
        "attributedString": {
            "_class": "attributedString",
            "string": text,
            "attributes": [{
                "_class": "stringAttribute",
                "location": 0,
                "length": text.encode_utf16().count(),
                "attributes": {
                    "MSAttributedStringFontAttribute": run_descriptor,
                    "MSAttributedStringColorAttribute": { "_class": "color", "red": 1.0, "green": 1.0, "blue": 1.0, "alpha": 1.0 }
                }
            }]
        }
    })
}

#[test]
fn style_level_youshebiaotihei_and_variable_font_descriptors_survive_fd_sketch_roundtrip() {
    let plain_youshe = |size: f64| {
        json!({
            "_class": "fontDescriptor",
            "attributes": { "name": "YouSheBiaoTiHei", "size": size }
        })
    };
    let variable_style = json!({
        "_class": "fontDescriptor",
        "attributes": {
            "name": "AlibabaPuHuiTi-2-65-Medium",
            "size": 24.0,
            "variation": { "2003265652": 400.0 }
        }
    });
    let plain_alibaba = json!({
        "_class": "fontDescriptor",
        "attributes": { "name": "AlibabaPuHuiTi-2-65-Medium", "size": 24.0 }
    });
    let layers = json!([{
        "_class": "artboard",
        "do_objectID": "ED0CF14B-2E8E-4BE7-97C8-0C061012FEE3",
        "name": "117-style-roundtrip",
        "frame": { "_class": "rect", "constrainProportions": false, "x": 0.0, "y": 0.0, "width": 1922.0, "height": 1080.0 },
        "layers": [
            text_layer_with_style_and_run_fonts(
                "F2742E35-086B-4CCD-A6C8-3DA152D61C7D",
                "精品可视化素材淘宝店",
                18.0,
                Some(plain_youshe(42.0)),
                plain_youshe(42.0),
            ),
            text_layer_with_style_and_run_fonts(
                "36D59BC3-1111-4222-8333-444455556666",
                "我是小标题名称 A",
                90.0,
                Some(plain_youshe(20.0)),
                plain_youshe(20.0),
            ),
            text_layer_with_style_and_run_fonts(
                "EA0BDDF2-1111-4222-8333-444455556666",
                "我是小标题名称 B",
                140.0,
                Some(plain_youshe(20.0)),
                plain_youshe(20.0),
            ),
            text_layer_with_style_and_run_fonts(
                "B07856E2-1111-4222-8333-444455556666",
                "我是小标题名称 C",
                190.0,
                Some(plain_youshe(20.0)),
                plain_youshe(20.0),
            ),
            text_layer_with_style_and_run_fonts(
                "77777777-1111-4222-8333-444455556666",
                "87,859",
                250.0,
                None,
                json!({ "_class": "fontDescriptor", "attributes": { "name": "DINPro-Medium", "size": 40.0 } }),
            ),
            text_layer_with_style_and_run_fonts(
                "88888888-1111-4222-8333-444455556666",
                "Variable Weight",
                310.0,
                Some(variable_style.clone()),
                plain_alibaba,
            )
        ]
    }]);
    let source_sketch = build_sketch_zip(&[
        ("meta.json", json!({ "version": 136 })),
        (
            "document.json",
            json!({
                "_class": "document",
                "colorSpace": 1,
                "pages": [{ "_class": "MSJSONFileReference", "_ref": "pages/main" }]
            }),
        ),
        (
            "pages/main.json",
            json!({ "_class": "page", "do_objectID": "main", "name": "Page 1", "layers": layers }),
        ),
    ]);

    let source_descriptors = collect_sketch_font_descriptors(&source_sketch);
    assert_eq!(source_descriptors.len(), 6);

    let imported = import_sketch_report(&source_sketch).unwrap();
    let imported_json = serde_json::to_string(&imported.document).unwrap();
    let fd_bytes = encode_authored_json(&imported_json).unwrap();
    let decoded_json = decode_authored_json(&fd_bytes).unwrap();
    let roundtrip_doc: futureox_design_kernel::scene::Document = serde_json::from_str(&decoded_json).unwrap();
    let exported_sketch = export_sketch(&roundtrip_doc).unwrap();

    let exported_descriptors = collect_sketch_font_descriptors(&exported_sketch);
    assert_eq!(exported_descriptors, source_descriptors);

    // Optional local check on real 117.sketch when available on the developer workstation.
    let local_117 = Path::new("/Users/Apple/Downloads/117.sketch");
    if local_117.is_file() {
        let raw_117 = std::fs::read(local_117).unwrap();
        let before = collect_sketch_font_descriptors(&raw_117);
        let style_count_before = before.values().filter(|(style, _)| style.is_some()).count();
        assert_eq!(before.len(), 106);
        assert_eq!(style_count_before, 4);

        let report_117 = import_sketch_report(&raw_117).unwrap();
        let fd_117 = encode_authored_json(&serde_json::to_string(&report_117.document).unwrap()).unwrap();
        let decoded_117: futureox_design_kernel::scene::Document =
            serde_json::from_str(&decode_authored_json(&fd_117).unwrap()).unwrap();
        let reexported_117 = export_sketch(&decoded_117).unwrap();
        let after = collect_sketch_font_descriptors(&reexported_117);
        assert_eq!(after.len(), 106);
        assert_eq!(after, before, "117.sketch lost style-level or run-level font descriptors across .fd -> .sketch");
    }
}

#[test]
fn uswds_native_display_snapshot_uses_analytic_mask_profile_unless_linear_srgb_is_requested() {
    let mut layer: Value = serde_json::from_str(include_str!("uswds-50v-native-layer.json")).unwrap();
    layer["style"]["colorControls"]["isEnabled"] = json!(false);
    let make_session = |linear: bool| {
        let mut doc = json!({
            "_class": "document",
            "colorSpace": 1,
            "pages": [{ "_ref": "pages/P" }]
        });
        if linear {
            doc["userInfo"] = json!({
                "com.futureox.design-kernel": { "linearSrgbComposite": true }
            });
        }
        let archive = build_sketch_zip(&[
            ("meta.json", json!({ "version": 136 })),
            ("document.json", doc),
            (
                "pages/P.json",
                json!({ "_class": "page", "do_objectID": "P", "name": "USWDS colors", "layers": [layer.clone()] }),
            ),
        ]);
        NativeSketchSession::new(
            NativeSketchDocument::from_sketch(&archive).unwrap(),
            "a95e5573-27fe-4764-b0e8-b50abe3593b4".into(),
            1,
        )
        .unwrap()
    };

    let unmanaged = display_snapshot(&make_session(false), "P").unwrap();
    assert_eq!(unmanaged.document.raster_profile, Some(RasterProfile::Analytic));
    assert!(unmanaged.document.color_management.is_none());

    let linear = display_snapshot(&make_session(true), "P").unwrap();
    assert_eq!(linear.document.raster_profile, Some(RasterProfile::Figma));
    assert!(linear.document.color_management.is_some());

    // Render the unmanaged display_snapshot with Public Sans Regular and verify
    // it hits the exact FreeType mask (0 diff pixels vs uswds-50v-sketch-preview.png).
    let mut doc_val = serde_json::to_value(&unmanaged.document).unwrap();
    let regular = include_bytes!("PublicSans-Regular.otf");
    doc_val["pages"][0]["background"] = json!("#ffffff");
    doc_val["fonts"] = json!({
        "PublicSans-Regular": FontResource {
            family: "Public Sans".into(),
            data: base64::engine::general_purpose::STANDARD.encode(regular).into(),
            index: 0,
            postscript: Some("PublicSans-Regular".into()),
        }
    });
    for node in doc_val["nodes"].as_object_mut().unwrap().values_mut() {
        if node["kind"] == "text" {
            node["textStyle"]["fontId"] = json!("PublicSans-Regular");
            if let Some(runs) = node["textRuns"].as_array_mut() {
                for run in runs {
                    run["fontId"] = json!("PublicSans-Regular");
                }
            }
        }
    }
    let mut engine = Engine::new();
    engine
        .load_font(include_bytes!(
            "../../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
    engine.load_document(&doc_val.to_string()).unwrap();
    let profile = unmanaged.document.raster_profile.unwrap();
    let pixels = engine
        .render(&RenderOptions {
            page_id: "P".into(),
            width: 22,
            height: 12,
            view: View { x: -453., y: -113., zoom: 1. },
            transparent: false,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: profile,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap();
    let figma_pixels = engine
        .render(&RenderOptions {
            page_id: "P".into(),
            width: 22,
            height: 12,
            view: View { x: -453., y: -113., zoom: 1. },
            transparent: false,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Figma,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap();
    let reference = image::load_from_memory(include_bytes!("uswds-50v-sketch-preview.png"))
        .unwrap()
        .to_rgba8();
    let diff = pixels
        .chunks_exact(4)
        .zip(reference.as_raw().chunks_exact(4))
        .filter(|(a, b)| a != b)
        .count();
    let figma_diff = figma_pixels
        .chunks_exact(4)
        .zip(reference.as_raw().chunks_exact(4))
        .filter(|(a, b)| a != b)
        .count();
    assert_eq!(diff, 0, "display_snapshot unmanaged USWDS 50v crop differed from Sketch preview");
    assert_eq!(figma_diff, 127, "Figma outline profile baseline on USWDS 50v crop");
}

fn read_sketch_preview_png(sketch_bytes: &[u8]) -> image::RgbaImage {
    let mut archive = zip::ZipArchive::new(Cursor::new(sketch_bytes)).unwrap();
    let mut png_bytes = Vec::new();
    archive
        .by_name("previews/preview.png")
        .unwrap()
        .read_to_end(&mut png_bytes)
        .unwrap();
    image::load_from_memory(&png_bytes).unwrap().to_rgba8()
}

fn compare_rgba_roi(
    actual: &image::RgbaImage,
    expected: &image::RgbaImage,
    roi: (u32, u32, u32, u32),
) -> (u32, u32, u32, u8) {
    let (rx, ry, rw, rh) = roi;
    let mut changed = 0u32;
    let mut above1 = 0u32;
    let mut above16 = 0u32;
    let mut max_delta = 0u8;
    for y in ry..ry + rh {
        for x in rx..rx + rw {
            let a = actual.get_pixel(x, y).0;
            let b = expected.get_pixel(x, y).0;
            let d = (0..4).map(|i| a[i].abs_diff(b[i])).max().unwrap_or(0);
            if d > 0 {
                changed += 1;
            }
            if d > 1 {
                above1 += 1;
            }
            if d > 16 {
                above16 += 1;
            }
            max_delta = max_delta.max(d);
        }
    }
    (changed, above1, above16, max_delta)
}

#[test]
fn sketch_icon_preview_1x_vector_edges_match_verified_analytic_bounds() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let noto = include_bytes!("../../../../frontend/design-client/public/fonts/NotoSansSC.ttf");

    // 1. Exact geometric verification of camping.sketch (5,7): circle r=2.5 at (5.5, 5.5)
    // leaves uncovered sliver only in y in [7.94949, 8.0], below all 8 vertical sample rows
    // y = 7 + (r + 0.5)/8 in [7.0625..7.9375], so 8-row analytic coverage is exact 1.0 -> RGB 0.
    for row in 0..8 {
        let y = 7.0 + (f64::from(row) + 0.5) / 8.0;
        let dy = y - 5.5;
        let dx = (2.5_f64 * 2.5 - dy * dy).sqrt();
        assert!(5.5 - dx <= 5.0 && 5.5 + dx >= 6.0, "row {row} did not cover [5,6]");
    }

    // 2. Committed Emergency icons.sketch (63x58) and [Legacy] WFP Icons.sketch (500x300)
    let cases = [
        (
            root.join("testing/fixtures/sketch-public-20261105/ui-design-kit/Emergency icons.sketch"),
            (63u32, 58u32),
            (-141.0, -682.0),
            (0u32, 0u32, 63u32, 58u32),
            (159u32, 70u32, 3u32, 20u8),
        ),
        (
            root.join("testing/fixtures/sketch-public-20261105/ui-design-kit/[Legacy] WFP Icons.sketch"),
            (500u32, 300u32),
            (0.0, 0.0),
            (360u32, 115u32, 81u32, 81u32),
            (63u32, 6u32, 0u32, 15u8),
        ),
    ];

    for (path, (w, h), (vx, vy), roi, expected_metrics) in cases {
        let bytes = std::fs::read(&path).unwrap_or_else(|_| panic!("missing icon fixture {}", path.display()));
        let preview = read_sketch_preview_png(&bytes);
        assert_eq!(preview.dimensions(), (w, h));
        let doc = import_sketch_report(&bytes).unwrap().document;
        let mut doc_json = serde_json::to_value(&doc).unwrap();
        doc_json["pages"][0]["background"] = json!("#ffffff");
        let mut engine = Engine::new();
        engine.load_font(noto).unwrap();
        engine.load_document(&doc_json.to_string()).unwrap();
        let rgba = engine
            .render(&RenderOptions {
                page_id: doc.pages[0].id.clone(),
                width: w,
                height: h,
                view: View { x: vx, y: vy, zoom: 1.0 },
                transparent: false,
                grid: false,
                pixel_preview: None,
                animation: None,
                raster_profile: RasterProfile::Analytic,
                interactive_effects: false,
                checkerboard: false,
            })
            .unwrap();
        let rendered = image::RgbaImage::from_raw(w, h, rgba).unwrap();
        let metrics = compare_rgba_roi(&rendered, &preview, roi);
        assert_eq!(metrics, expected_metrics, "fixture {}", path.display());
    }

    let local_camping = Path::new("/Users/Apple/Downloads/Futureox-public-design-samples-20261104.s6PFHY/camping.sketch");
    if local_camping.is_file() {
        let bytes = std::fs::read(local_camping).unwrap();
        let preview = read_sketch_preview_png(&bytes);
        assert_eq!(preview.dimensions(), (24, 24));
        let doc = import_sketch_report(&bytes).unwrap().document;
        let mut doc_json = serde_json::to_value(&doc).unwrap();
        doc_json["pages"][0]["background"] = json!("#ffffff");
        let mut engine = Engine::new();
        engine.load_font(noto).unwrap();
        engine.load_document(&doc_json.to_string()).unwrap();
        let rgba = engine
            .render(&RenderOptions {
                page_id: doc.pages[0].id.clone(),
                width: 24,
                height: 24,
                view: View { x: -1.0, y: 0.0, zoom: 1.0 },
                transparent: false,
                grid: false,
                pixel_preview: None,
                animation: None,
                raster_profile: RasterProfile::Analytic,
                interactive_effects: false,
                checkerboard: false,
            })
            .unwrap();
        let rendered = image::RgbaImage::from_raw(24, 24, rgba).unwrap();
        assert_eq!(rendered.get_pixel(5, 7).0, [0, 0, 0, 255]);
        assert_eq!(preview.get_pixel(5, 7).0, [14, 14, 14, 255]);
        assert_eq!(compare_rgba_roi(&rendered, &preview, (0, 0, 24, 24)), (36, 16, 0, 14));
    }
}
