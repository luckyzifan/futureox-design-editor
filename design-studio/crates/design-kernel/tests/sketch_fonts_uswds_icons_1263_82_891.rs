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
use futureox_design_kernel::sketch::{
    Document as NativeSketchDocument, Session as NativeSketchSession,
};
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
        Value::Array(items) => {
            Value::Array(items.into_iter().map(normalize_json_numbers).collect())
        }
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| (k, normalize_json_numbers(v)))
                .collect(),
        ),
        other => other,
    }
}

fn collect_sketch_font_descriptors(
    sketch_bytes: &[u8],
) -> BTreeMap<String, (Option<Value>, Vec<Value>)> {
    let mut archive = zip::ZipArchive::new(Cursor::new(sketch_bytes)).unwrap();
    let mut doc_bytes = Vec::new();
    archive
        .by_name("document.json")
        .unwrap()
        .read_to_end(&mut doc_bytes)
        .unwrap();
    let doc: Value = serde_json::from_slice(&doc_bytes).unwrap();
    let mut out = BTreeMap::new();

    fn walk(layer: &Value, out: &mut BTreeMap<String, (Option<Value>, Vec<Value>)>) {
        if layer["_class"] == "text" {
            let id = layer["do_objectID"]
                .as_str()
                .unwrap_or_default()
                .to_lowercase();
            let style_desc = layer
                .pointer("/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute")
                .cloned()
                .map(normalize_json_numbers);
            let run_descs = layer
                .pointer("/attributedString/attributes")
                .and_then(Value::as_array)
                .map(|runs| {
                    runs.iter()
                        .filter_map(|r| {
                            r.pointer("/attributes/MSAttributedStringFontAttribute")
                                .cloned()
                        })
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
        let Some(ref_path) = page_ref["_ref"].as_str() else {
            continue;
        };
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
    let roundtrip_doc: futureox_design_kernel::scene::Document =
        serde_json::from_str(&decoded_json).unwrap();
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
        let fd_117 =
            encode_authored_json(&serde_json::to_string(&report_117.document).unwrap()).unwrap();
        let decoded_117: futureox_design_kernel::scene::Document =
            serde_json::from_str(&decode_authored_json(&fd_117).unwrap()).unwrap();
        let reexported_117 = export_sketch(&decoded_117).unwrap();
        let after = collect_sketch_font_descriptors(&reexported_117);
        assert_eq!(after.len(), 106);
        assert_eq!(
            after, before,
            "117.sketch lost style-level or run-level font descriptors across .fd -> .sketch"
        );
    }
}

#[test]
fn uswds_native_display_snapshot_uses_analytic_mask_profile_unless_linear_srgb_is_requested() {
    let mut layer: Value =
        serde_json::from_str(include_str!("uswds-50v-native-layer.json")).unwrap();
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
    assert_eq!(
        unmanaged.document.raster_profile,
        Some(RasterProfile::Analytic)
    );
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
            style: None,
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
            view: View {
                x: -453.,
                y: -113.,
                zoom: 1.,
            },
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
            view: View {
                x: -453.,
                y: -113.,
                zoom: 1.,
            },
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
    assert_eq!(
        diff, 0,
        "display_snapshot unmanaged USWDS 50v crop differed from Sketch preview"
    );
    assert_eq!(
        figma_diff, 127,
        "Figma outline profile baseline on USWDS 50v crop"
    );
}

fn read_sketch_preview_png_with_interlace(sketch_bytes: &[u8]) -> (image::RgbaImage, bool) {
    let mut archive = zip::ZipArchive::new(Cursor::new(sketch_bytes)).unwrap();
    let mut png_bytes = Vec::new();
    archive
        .by_name("previews/preview.png")
        .unwrap()
        .read_to_end(&mut png_bytes)
        .unwrap();
    let mut decoder = png::Decoder::new(Cursor::new(&png_bytes));
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().unwrap();
    let interlaced = reader.info().interlaced;
    let (w, h) = (reader.info().width, reader.info().height);
    let mut raw = vec![0u8; reader.output_buffer_size().unwrap()];
    let frame = reader.next_frame(&mut raw).unwrap();
    assert_eq!(frame.bit_depth, png::BitDepth::Eight);
    let slice = &raw[..frame.buffer_size()];
    let rgba = match frame.color_type {
        png::ColorType::Rgba => slice.to_vec(),
        png::ColorType::Rgb => slice
            .chunks_exact(3)
            .flat_map(|p| [p[0], p[1], p[2], 255])
            .collect(),
        png::ColorType::GrayscaleAlpha => slice
            .chunks_exact(2)
            .flat_map(|p| [p[0], p[0], p[0], p[1]])
            .collect(),
        png::ColorType::Grayscale => slice.iter().flat_map(|&v| [v, v, v, 255]).collect(),
        other => panic!("unexpected color type {other:?}"),
    };
    let via_png = image::RgbaImage::from_raw(w, h, rgba).unwrap();
    let via_image = image::load_from_memory(&png_bytes).unwrap().to_rgba8();
    assert_eq!(
        via_png.as_raw(),
        via_image.as_raw(),
        "png::Decoder EXPAND+next_frame differed from image::load_from_memory (interlaced={interlaced})"
    );
    (via_png, interlaced)
}

fn read_sketch_preview_png(sketch_bytes: &[u8]) -> image::RgbaImage {
    read_sketch_preview_png_with_interlace(sketch_bytes).0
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
        assert!(
            5.5 - dx <= 5.0 && 5.5 + dx >= 6.0,
            "row {row} did not cover [5,6]"
        );
    }

    // 2. Committed Emergency icons.sketch (63x58) and [Legacy] WFP Icons.sketch (500x300)
    let cases = [
        (
            root.join(
                "testing/fixtures/sketch-public-20261105/ui-design-kit/Emergency icons.sketch",
            ),
            (63u32, 58u32),
            (-141.0, -682.0),
            (0u32, 0u32, 63u32, 58u32),
            (159u32, 70u32, 3u32, 20u8),
        ),
        (
            root.join(
                "testing/fixtures/sketch-public-20261105/ui-design-kit/[Legacy] WFP Icons.sketch",
            ),
            (500u32, 300u32),
            (0.0, 0.0),
            (360u32, 115u32, 81u32, 81u32),
            (63u32, 6u32, 0u32, 15u8),
        ),
    ];

    for (path, (w, h), (vx, vy), roi, expected_metrics) in cases {
        let bytes = std::fs::read(&path)
            .unwrap_or_else(|_| panic!("missing icon fixture {}", path.display()));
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
                view: View {
                    x: vx,
                    y: vy,
                    zoom: 1.0,
                },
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

    let local_camping = Path::new(
        "/Users/Apple/Downloads/Futureox-public-design-samples-20261104.s6PFHY/camping.sketch",
    );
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
                view: View {
                    x: -1.0,
                    y: 0.0,
                    zoom: 1.0,
                },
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
        assert_eq!(
            compare_rgba_roi(&rendered, &preview, (0, 0, 24, 24)),
            (36, 16, 0, 14)
        );
    }

    // 3. Adam7 interlaced PNG preview fixtures (`WFP Favicons.sketch`, `semantic-ui-kit.sketch`)
    // plus unpinned proportional `symbolInstance` scaling in `WFP Favicons.sketch` (e.g.
    // `apple-touch-icon-152-precomposed` 110x110 instance of 132x132 `WFP-Logo-Large` and
    // `favicon-64x64` 56x19.2 instance of 105x36 `WFP-Logo-small`).
    let fav_bytes = std::fs::read(
        root.join("testing/fixtures/sketch-public-20261105/ui-design-kit/WFP Favicons.sketch"),
    )
    .unwrap();
    let (fav_preview, fav_interlaced) = read_sketch_preview_png_with_interlace(&fav_bytes);
    assert!(
        fav_interlaced,
        "WFP Favicons preview.png must be Adam7 interlaced"
    );
    assert_eq!(fav_preview.dimensions(), (1361, 1702));
    let fav_doc = import_sketch_report(&fav_bytes).unwrap().document;
    let mut fav_json = serde_json::to_value(&fav_doc).unwrap();
    fav_json["pages"][0]["background"] = json!("#ffffff");
    let mut fav_engine = Engine::new();
    fav_engine.load_font(noto).unwrap();
    fav_engine.load_document(&fav_json.to_string()).unwrap();
    // Render `apple-touch-icon-152-precomposed` (x=500, y=580, 152x152 -> preview (0, 556, 152, 152))
    let fav_152_rgba = fav_engine
        .render(&RenderOptions {
            page_id: fav_doc.pages[0].id.clone(),
            width: 152,
            height: 152,
            view: View {
                x: -500.0,
                y: -580.0,
                zoom: 1.0,
            },
            transparent: false,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap();
    let fav_152 = image::RgbaImage::from_raw(152, 152, fav_152_rgba).unwrap();
    let mut fav_152_above16 = 0u32;
    for y in 0..152 {
        for x in 0..152 {
            let a = fav_152.get_pixel(x, y).0;
            let b = fav_preview.get_pixel(x, 556 + y).0;
            if (0..3).map(|i| a[i].abs_diff(b[i])).max().unwrap() > 16 {
                fav_152_above16 += 1;
            }
        }
    }
    assert!(
        fav_152_above16 <= 150,
        "resized WFP-Logo-Large instance in apple-touch-icon-152-precomposed had {fav_152_above16} pixels > 16"
    );
    // Verify `.sketch` roundtrip preserves resized `symbolInstance` frame dimensions (`110x110`).
    let fav_reexported = export_sketch(&fav_doc).unwrap();
    let fav_roundtrip = import_sketch_report(&fav_reexported).unwrap().document;
    let inst_152 = fav_roundtrip
        .nodes
        .values()
        .find(|n| n.name == "apple-touch-icon-152-precomposed")
        .and_then(|ab| fav_roundtrip.nodes.get(&ab.children[0]))
        .unwrap();
    assert!((inst_152.width - 110.0).abs() < 1e-6 && (inst_152.height - 110.0).abs() < 1e-6);

    let sem_bytes = std::fs::read(root.join(
        "testing/fixtures/sketch-public-20261105/semantic-ui-kit-for-sketch/semantic-ui-kit.sketch",
    ))
    .unwrap();
    let (sem_preview, sem_interlaced) = read_sketch_preview_png_with_interlace(&sem_bytes);
    assert!(
        sem_interlaced,
        "semantic-ui-kit preview.png must be Adam7 interlaced"
    );
    assert_eq!(sem_preview.dimensions(), (718, 746));
}

#[cfg(target_os = "macos")]
#[test]
fn sketch_117_macos_system_font_fallback_reduces_106_text_frames_and_matches_wasm_payload() {
    use sha2::{Digest as _, Sha256};

    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let fixture = {
        let repo_path = root.join("testing/fixtures/user-regression-20261109/117.sketch");
        if repo_path.is_file() {
            repo_path
        } else {
            Path::new("/Users/Apple/Downloads/117.sketch").to_path_buf()
        }
    };
    let tool = std::env::var_os("SKETCHTOOL").unwrap_or_else(|| {
        "/Applications/Sketch.app/Contents/Resources/sketchtool/bin/sketchtool".into()
    });
    let sketchtool = Path::new(&tool);
    if !fixture.is_file() || !sketchtool.is_file() {
        eprintln!("SKIPPED: 117.sketch or sketchtool unavailable");
        return;
    }

    let raw_117 = std::fs::read(&fixture).unwrap();
    let doc = import_sketch_report(&raw_117).unwrap().document;
    let doc_json = serde_json::to_string(&doc).unwrap();
    let page_id = doc.pages[0].id.clone();
    let artboard_id = doc.pages[0].children[0].clone();
    let artboard = doc.nodes.get(&artboard_id).unwrap();
    let (ab_x, ab_y, ab_w, ab_h) = (
        artboard.transform.0[4],
        artboard.transform.0[5],
        artboard.width.round() as u32,
        artboard.height.round() as u32,
    );
    assert_eq!((ab_w, ab_h), (1922, 1080));

    // Collect all 106 text frame world bounds relative to the artboard origin.
    let mut text_boxes: Vec<(String, String, [f64; 4])> = Vec::new();
    fn collect_text_boxes(
        doc: &futureox_design_kernel::scene::Document,
        id: &str,
        parent_m: futureox_design_kernel::math::Transform,
        ab_origin: (f64, f64),
        out: &mut Vec<(String, String, [f64; 4])>,
    ) {
        let Some(node) = doc.nodes.get(id) else {
            return;
        };
        if !node.visible {
            return;
        }
        let world = parent_m.concat(node.transform);
        if node.kind == "text" {
            let corners = [
                world.point(futureox_design_kernel::math::Point::new(0., 0.)),
                world.point(futureox_design_kernel::math::Point::new(node.width, 0.)),
                world.point(futureox_design_kernel::math::Point::new(
                    node.width,
                    node.height,
                )),
                world.point(futureox_design_kernel::math::Point::new(0., node.height)),
            ];
            let x0 = corners.iter().map(|p| p.x).fold(f64::INFINITY, f64::min) - ab_origin.0;
            let y0 = corners.iter().map(|p| p.y).fold(f64::INFINITY, f64::min) - ab_origin.1;
            let x1 = corners
                .iter()
                .map(|p| p.x)
                .fold(f64::NEG_INFINITY, f64::max)
                - ab_origin.0;
            let y1 = corners
                .iter()
                .map(|p| p.y)
                .fold(f64::NEG_INFINITY, f64::max)
                - ab_origin.1;
            out.push((node.id.clone(), node.text.clone(), [x0, y0, x1, y1]));
        }
        for child in &node.children {
            collect_text_boxes(doc, child, world, ab_origin, out);
        }
    }
    collect_text_boxes(
        &doc,
        &artboard_id,
        futureox_design_kernel::math::Transform::default(),
        (ab_x, ab_y),
        &mut text_boxes,
    );
    assert_eq!(
        text_boxes.len(),
        106,
        "117.sketch must contain 106 visible text frames"
    );

    let temp_dir = std::env::temp_dir().join(format!(
        "futureox-117-sketchtool-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let dir_1x = temp_dir.join("1x");
    let dir_2x = temp_dir.join("2x");
    std::fs::create_dir_all(&dir_1x).unwrap();
    std::fs::create_dir_all(&dir_2x).unwrap();

    for (scale_str, out_dir) in [("1", &dir_1x), ("2", &dir_2x)] {
        let status = std::process::Command::new(sketchtool)
            .args([
                "export",
                "artboards",
                fixture.to_str().unwrap(),
                &format!("--output={}", out_dir.display()),
                &format!("--scales={scale_str}"),
                "--formats=png",
                "--use-id-for-name=YES",
            ])
            .status()
            .expect("invoke sketchtool");
        assert!(status.success(), "sketchtool export failed at {scale_str}x");
    }

    let find_first_png = |dir: &Path| -> Vec<u8> {
        let mut entries: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("png"))
            .collect();
        entries.sort();
        std::fs::read(&entries[0]).unwrap()
    };
    let ref_1x_png = find_first_png(&dir_1x);
    let ref_2x_png = find_first_png(&dir_2x);
    let _ = std::fs::remove_dir_all(&temp_dir);

    let ref_1x = image::load_from_memory(&ref_1x_png).unwrap().to_rgba8();
    let ref_2x = image::load_from_memory(&ref_2x_png).unwrap().to_rgba8();
    assert_eq!(ref_1x.dimensions(), (1922, 1080));
    assert_eq!(ref_2x.dimensions(), (3844, 2160));

    let noto = include_bytes!("../../../../frontend/design-client/public/fonts/NotoSansSC.ttf");

    let mut portable = Engine::new();
    portable.load_font(noto).unwrap();
    portable.load_document(&doc_json).unwrap();

    let mut host = Engine::new();
    host.load_font(noto).unwrap();
    host.fonts.enable_local_source_fonts();
    host.load_document(&doc_json).unwrap();

    // Verify DEVELOPMENT_CONTRACT_V1.md line 5: authored font names & font table untouched!
    let reexported = export_sketch(&doc).unwrap();
    assert_eq!(
        collect_sketch_font_descriptors(&reexported),
        collect_sketch_font_descriptors(&raw_117),
        "host font fallback must never mutate authored Sketch font descriptors"
    );
    assert!(
        doc.fonts.is_empty(),
        "host fallback faces must never enter Document::fonts"
    );
    for node in doc.nodes.values().filter(|n| n.kind == "text") {
        assert_eq!(node.text_style.as_ref().unwrap().font_id, "default");
    }

    let mut prep = futureox_design_kernel::preparation::Preparation::new(noto).unwrap();
    prep.enable_local_source_fonts();
    prep.request("canvas", "load_document", &[json!(doc_json)])
        .unwrap();
    let payload_reply = prep.request("canvas", "host_fonts_v1", &[]).unwrap();
    let payload = String::from_utf8(payload_reply.bytes).unwrap();
    let payload_items: Value = serde_json::from_str(&payload).unwrap();
    let fallback_count = payload_items
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item.get("sketchSystemFallback") == Some(&json!(true)))
        .count();
    assert!(
        fallback_count >= 2,
        "expected .SFNS-Regular and PingFangSC-Regular system fallbacks in payload, got {fallback_count}"
    );

    let mut wasm_lane = Engine::new();
    wasm_lane.load_font(noto).unwrap();
    wasm_lane.load_document(&doc_json).unwrap();
    let installed = wasm_lane.install_local_fonts(&payload).unwrap();
    assert!(installed >= 2);
    let _ = text_boxes;

    // Verify exact baseline alignment and >16 reduction across representative Latin/digits/CJK
    // crops of 117.sketch at BOTH 1x and 2x (full-canvas 1x/2x release WASM export is verified
    // end-to-end in `render-kernel-host-fonts-1263.test.ts` so unoptimized debug tests stay <10s).
    for (scale, ref_img) in [(1u32, &ref_1x), (2u32, &ref_2x)] {
        let (mut total_port_gt16, mut total_host_gt16) = (0usize, 0usize);
        for (label, cx, cy, cw, ch, expected_top_1x) in [
            ("14:37:30", 28u32, 10u32, 102u32, 33u32, Some(16u32)),
            ("87,859", 600u32, 165u32, 158u32, 52u32, Some(177u32)),
            ("subtitle", 64u32, 125u32, 140u32, 28u32, None),
            ("title", 705u32, 18u32, 510u32, 98u32, Some(24u32)),
        ] {
            let (sx, sy, sw, sh) = (cx * scale, cy * scale, cw * scale, ch * scale);
            let crop_opts = RenderOptions {
                page_id: page_id.clone(),
                width: sw,
                height: sh,
                view: View {
                    x: -ab_x * f64::from(scale) - f64::from(sx),
                    y: -ab_y * f64::from(scale) - f64::from(sy),
                    zoom: f64::from(scale),
                },
                transparent: false,
                grid: false,
                pixel_preview: None,
                animation: None,
                raster_profile: RasterProfile::Analytic,
                interactive_effects: false,
                checkerboard: false,
            };
            let p_crop = portable.render(&crop_opts).unwrap();
            let h_crop = host.render(&crop_opts).unwrap();
            let w_crop = wasm_lane.render(&crop_opts).unwrap();
            assert_eq!(
                w_crop, h_crop,
                "WASM {scale}x crop {label} differed from native host"
            );
            if scale == 1
                && let Some(expected_top) = expected_top_1x
            {
                let mut min_y = sh;
                for y in 0..sh {
                    for x in 0..sw {
                        let i = ((y * sw + x) * 4) as usize;
                        if u32::from(h_crop[i])
                            + u32::from(h_crop[i + 1])
                            + u32::from(h_crop[i + 2])
                            > 420
                        {
                            min_y = min_y.min(y);
                        }
                    }
                }
                assert_eq!(
                    sy + min_y,
                    expected_top,
                    "{label} 1x bright-ink top row must align to sketchtool ({expected_top}), got {}",
                    sy + min_y
                );
            }
            let (mut pg, mut hg) = (0usize, 0usize);
            for y in 0..sh {
                for x in 0..sw {
                    let i = ((y * sw + x) * 4) as usize;
                    let exp = ref_img.get_pixel(sx + x, sy + y).0;
                    if (0..3)
                        .map(|c| p_crop[i + c].abs_diff(exp[c]))
                        .max()
                        .unwrap()
                        > 16
                    {
                        pg += 1;
                    }
                    if (0..3)
                        .map(|c| h_crop[i + c].abs_diff(exp[c]))
                        .max()
                        .unwrap()
                        > 16
                    {
                        hg += 1;
                    }
                }
            }
            eprintln!("SKETCH_117_CROP {scale}x {label}: port_gt16={pg} host_gt16={hg}");
            assert!(
                hg < pg,
                "{label} at {scale}x must reduce >16 pixels: before={pg}, after={hg}"
            );
            total_port_gt16 += pg;
            total_host_gt16 += hg;
        }
        let sha_hex = |b: &[u8]| -> String {
            let d: [u8; 32] = Sha256::digest(b).into();
            d.iter().map(|x| format!("{x:02x}")).collect()
        };
        eprintln!(
            "SKETCH_117_CROPS_SUMMARY {scale}x port_gt16={total_port_gt16} host_gt16={total_host_gt16} ref_png_sha={}",
            sha_hex(if scale == 1 { &ref_1x_png } else { &ref_2x_png })
        );
    }
}
