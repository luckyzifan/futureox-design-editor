//! Regression & pixel-verified software-reference test suite for Sketch import
//! fidelity and compatibility issues #2821, #2822, #2823, and #2824.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use futureox_design_kernel::components;
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::interop::{
    export_sketch, import_any, import_sketch_report, import_sketch_report_with_libraries,
    is_sketch_file, read_zip_public,
};
use futureox_design_kernel::scene::Document;
use futureox_design_kernel::sketch;
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::{Value, json};
use std::io::{Cursor, Write};

fn pack_zip(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    for (name, bytes) in entries {
        zip.start_file(*name, options).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn sketch_archive(document: Value, layers: Vec<Value>, extras: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let meta = serde_json::to_vec(&json!({"version": 146, "appVersion": "99"})).unwrap();
    let doc_bytes = serde_json::to_vec(&document).unwrap();
    let page_bytes = serde_json::to_vec(&json!({
        "_class": "page",
        "do_objectID": "PAGE-1",
        "name": "Page 1",
        "layers": layers
    }))
    .unwrap();
    let mut entries: Vec<(&str, Vec<u8>)> = vec![
        ("meta.json", meta),
        ("document.json", doc_bytes),
        ("pages/PAGE-1.json", page_bytes),
    ];
    entries.extend(extras.iter().map(|(k, v)| (*k, v.clone())));
    pack_zip(&entries)
}

fn default_doc(color_space: i64) -> Value {
    json!({
        "_class": "document",
        "do_objectID": "DOC-1",
        "colorSpace": color_space,
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/PAGE-1"}]
    })
}

fn render_rgba(doc: &Document, width: u32, height: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    engine
        .render(&RenderOptions {
            page_id: doc.pages[0].id.clone(),
            width,
            height,
            view: View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap()
}

fn rgba_at(buf: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
    let idx = ((y * width + x) * 4) as usize;
    [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
}

fn painted_pixels(buf: &[u8]) -> usize {
    buf.chunks_exact(4).filter(|px| px[3] > 0).count()
}

fn solid_png(width: u32, height: u32, rgba: [u8; 4]) -> Vec<u8> {
    let img = image::RgbaImage::from_pixel(width, height, image::Rgba(rgba));
    let mut out = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn quadrant_png() -> Vec<u8> {
    let img = image::RgbaImage::from_fn(2, 2, |x, y| match (x, y) {
        (0, 0) => image::Rgba([255, 0, 0, 255]), // top-left: red
        (1, 0) => image::Rgba([0, 255, 0, 255]), // top-right: green
        (0, 1) => image::Rgba([0, 0, 255, 255]), // bottom-left: blue
        _ => image::Rgba([255, 255, 0, 255]),    // bottom-right: yellow
    });
    let mut out = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn minimal_red_pdf() -> Vec<u8> {
    // Minimal single-page valid PDF 1.4 drawing a 20x20 solid red rectangle.
    let stream = b"1 0 0 rg 0 0 20 20 re f\n";
    let mut pdf = Vec::new();
    pdf.extend_from_slice(b"%PDF-1.4\n");
    let mut offsets = vec![0usize];
    let push_obj = |pdf: &mut Vec<u8>, offsets: &mut Vec<usize>, body: &[u8]| {
        offsets.push(pdf.len());
        let id = offsets.len() - 1;
        write!(pdf, "{id} 0 obj\n").unwrap();
        pdf.extend_from_slice(body);
        pdf.extend_from_slice(b"\nendobj\n");
    };
    push_obj(&mut pdf, &mut offsets, b"<< /Type /Catalog /Pages 2 0 R >>");
    push_obj(
        &mut pdf,
        &mut offsets,
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    );
    push_obj(
        &mut pdf,
        &mut offsets,
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] /Contents 4 0 R /Resources << >> >>",
    );
    let mut obj4 = format!("<< /Length {} >>\nstream\n", stream.len()).into_bytes();
    obj4.extend_from_slice(stream);
    obj4.extend_from_slice(b"endstream");
    push_obj(&mut pdf, &mut offsets, &obj4);
    let xref_pos = pdf.len();
    writeln!(pdf, "xref\n0 {}", offsets.len()).unwrap();
    writeln!(pdf, "0000000000 65535 f ").unwrap();
    for off in &offsets[1..] {
        writeln!(pdf, "{off:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF",
        offsets.len()
    )
    .unwrap();
    pdf
}

// ---------------------------------------------------------------------------
// Issue #2821 — Pixel-verified geometry & rendering fidelity
// ---------------------------------------------------------------------------

#[test]
fn issue_2821_triangle_renders_exact_triangle_not_pentagon() {
    for with_points in [true, false] {
        let mut tri = json!({
            "_class": "triangle",
            "do_objectID": "TRI-1",
            "name": "Triangle",
            "isEquilateral": false,
            "edited": false,
            "isClosed": true,
            "frame": {"x": 0, "y": 0, "width": 100, "height": 100},
            "style": {
                "fills": [{
                    "_class": "fill",
                    "isEnabled": true,
                    "fillType": 0,
                    "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
                }]
            }
        });
        if with_points {
            tri["points"] = json!([
                {"_class": "curvePoint", "point": "{0.5, 0}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{1, 1}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{0, 1}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false}
            ]);
        }
        let bytes = sketch_archive(default_doc(1), vec![tri], &[]);
        let report = import_sketch_report(&bytes).unwrap();
        report.document.validate().unwrap();
        let node = &report.document.nodes["TRI-1"];
        assert_eq!(
            node.kind, "vector",
            "triangle must not become 5-point polygon"
        );

        let rgba = render_rgba(&report.document, 100, 100);
        // Outside left slope (10, 40) must be empty — pentagon erroneously filled this red.
        assert_eq!(rgba_at(&rgba, 100, 10, 40), [0, 0, 0, 0]);
        // Bottom-left interior (5, 95) must be solid red — pentagon left this empty.
        assert_eq!(rgba_at(&rgba, 100, 5, 95), [255, 0, 0, 255]);
        // Center (50, 50) must be solid red.
        assert_eq!(rgba_at(&rgba, 100, 50, 50), [255, 0, 0, 255]);
        let area = painted_pixels(&rgba);
        assert!(
            (4850..=5150).contains(&area),
            "100x100 triangle area should be ~5000px, got {area} (with_points={with_points})"
        );
    }
}

#[test]
fn issue_2821_edited_primitives_preserve_custom_bezier_and_is_closed() {
    // 1. Edited trapezoid rectangle (top-left moved to {0.5, 0}).
    let trapezoid = json!({
        "_class": "rectangle",
        "do_objectID": "TRAP",
        "name": "Trapezoid",
        "edited": true,
        "isClosed": true,
        "frame": {"x": 0, "y": 0, "width": 100, "height": 100},
        "points": [
            {"_class": "curvePoint", "point": "{0.5, 0}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
            {"_class": "curvePoint", "point": "{1, 0}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
            {"_class": "curvePoint", "point": "{1, 1}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
            {"_class": "curvePoint", "point": "{0, 1}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false}
        ],
        "style": {
            "fills": [{
                "_class": "fill", "isEnabled": true, "fillType": 0,
                "color": {"_class": "color", "red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}
            }]
        }
    });
    // 2. Edited open oval converted to a 2-point horizontal line.
    let open_oval = json!({
        "_class": "oval",
        "do_objectID": "OPEN-OVAL",
        "name": "OpenOval",
        "edited": true,
        "isClosed": false,
        "frame": {"x": 120, "y": 0, "width": 100, "height": 100},
        "points": [
            {"_class": "curvePoint", "point": "{0, 0.5}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
            {"_class": "curvePoint", "point": "{1, 0.5}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false}
        ],
        "style": {
            "fills": [],
            "borders": [{
                "_class": "border", "isEnabled": true, "fillType": 0, "thickness": 6, "position": 0,
                "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}
            }]
        }
    });
    let bytes = sketch_archive(default_doc(1), vec![trapezoid, open_oval], &[]);
    let report = import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();
    assert_eq!(report.document.nodes["TRAP"].kind, "vector");
    assert_eq!(report.document.nodes["OPEN-OVAL"].kind, "vector");

    let rgba = render_rgba(&report.document, 220, 100);
    // Cut corner (10, 10) of trapezoid must stay transparent; interior (75, 50) is green.
    assert_eq!(rgba_at(&rgba, 220, 10, 10), [0, 0, 0, 0]);
    assert_eq!(rgba_at(&rgba, 220, 75, 50), [0, 255, 0, 255]);
    // Open oval midline (170, 50) must be blue; top oval arc (170, 2) must be empty.
    assert_eq!(rgba_at(&rgba, 220, 170, 50), [0, 0, 255, 255]);
    assert_eq!(rgba_at(&rgba, 220, 170, 2), [0, 0, 0, 0]);
}

#[test]
fn issue_2821_legacy_single_child_open_shapegroup_renders_stroked_pixels() {
    let shape_group = json!({
        "_class": "shapeGroup",
        "do_objectID": "SG-OPEN",
        "name": "LegacyLine",
        "windingRule": 1,
        "frame": {"x": 0, "y": 0, "width": 100, "height": 20},
        "style": {
            "fills": [],
            "borders": [{
                "_class": "border",
                "isEnabled": true,
                "fillType": 0,
                "thickness": 6,
                "position": 0,
                "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
            }]
        },
        "layers": [{
            "_class": "shapePath",
            "do_objectID": "SP-1",
            "name": "Path",
            "booleanOperation": -1,
            "isClosed": false,
            "frame": {"x": 0, "y": 0, "width": 100, "height": 20},
            "points": [
                {"_class": "curvePoint", "point": "{0, 0.5}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{1, 0.5}", "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false}
            ]
        }]
    });
    let bytes = sketch_archive(default_doc(1), vec![shape_group], &[]);
    let report = import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();
    let rgba = render_rgba(&report.document, 100, 20);
    let painted = painted_pixels(&rgba);
    assert!(
        painted >= 500,
        "Sketch 43-51 open shapeGroup must render ~600 red pixels, got {painted}"
    );
    assert_eq!(rgba_at(&rgba, 100, 50, 10), [255, 0, 0, 255]);
}

#[test]
fn issue_2821_bitmap_renders_under_style_fills_and_applies_clipping_mask_crop() {
    let blue_png = solid_png(20, 20, [0, 0, 255, 255]);
    let quad_png = quadrant_png();

    let tinted_bitmap = json!({
        "_class": "bitmap",
        "do_objectID": "BMP-TINT",
        "name": "TintedBitmap",
        "frame": {"x": 0, "y": 0, "width": 50, "height": 50},
        "clippingMask": "{{0, 0}, {1, 1}}",
        "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/blue.png"},
        "style": {
            "fills": [{
                "_class": "fill", "isEnabled": true, "fillType": 0,
                "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
            }]
        }
    });
    let cropped_bitmap = json!({
        "_class": "bitmap",
        "do_objectID": "BMP-CROP",
        "name": "CroppedBitmap",
        "frame": {"x": 60, "y": 0, "width": 40, "height": 40},
        "clippingMask": "{{0.5, 0.5}, {0.5, 0.5}}",
        "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/quad.png"}
    });
    let bytes = sketch_archive(
        default_doc(1),
        vec![tinted_bitmap, cropped_bitmap],
        &[("images/blue.png", blue_png), ("images/quad.png", quad_png)],
    );
    let report = import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();
    let tint_node = &report.document.nodes["BMP-TINT"];
    assert_eq!(tint_node.fills[0].kind, "image");
    assert_eq!(tint_node.fills[1].kind, "solid");
    let crop_node = &report.document.nodes["BMP-CROP"];
    assert!(crop_node.fills[0].transform.is_some());

    let rgba = render_rgba(&report.document, 100, 50);
    // Tinted bitmap center must show red overlay fill on top of blue bitmap.
    assert_eq!(rgba_at(&rgba, 100, 25, 25), [255, 0, 0, 255]);
    // Cropped bitmap samples bottom-right yellow quadrant [0.5..1.0, 0.5..1.0].
    assert_eq!(rgba_at(&rgba, 100, 80, 20), [255, 255, 0, 255]);
}

#[test]
fn issue_2821_solid_stroke_combines_color_and_context_alpha_and_shadow_blend_opacity_p3() {
    let stroked = json!({
        "_class": "rectangle",
        "do_objectID": "STROKED",
        "name": "Stroked",
        "frame": {"x": 10, "y": 10, "width": 40, "height": 40},
        "style": {
            "fills": [],
            "borders": [{
                "_class": "border",
                "isEnabled": true,
                "fillType": 0,
                "thickness": 10,
                "position": 0,
                "color": {"_class": "color", "red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 0.5},
                "contextSettings": {"_class": "graphicsContextSettings", "opacity": 0.5, "blendMode": 0}
            }]
        }
    });
    let bytes = sketch_archive(default_doc(1), vec![stroked], &[]);
    let report = import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();
    assert!((report.document.nodes["STROKED"].strokes[0].paint.opacity - 0.25).abs() < 1e-9);
    let rgba = render_rgba(&report.document, 60, 60);
    // Top stroke edge at (30, 10): foreign Sketch borders multiply
    // color.alpha 0.5 * contextSettings.opacity 0.5 = 0.25 (~64).
    let px = rgba_at(&rgba, 60, 30, 10);
    assert!(
        (61..=67).contains(&px[3]),
        "expected solid border alpha ~64, got {px:?}"
    );

    // Display P3 shadow with Multiply blend mode and contextSettings.opacity 0.5 * color.alpha 0.5 = 0.25.
    let shadowed = json!({
        "_class": "rectangle",
        "do_objectID": "SHADOWED",
        "name": "Shadowed",
        "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
        "style": {
            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": {"red": 1.0, "green": 1.0, "blue": 1.0, "alpha": 1.0}}],
            "shadows": [{
                "_class": "shadow",
                "isEnabled": true,
                "blurRadius": 4,
                "offsetX": 2,
                "offsetY": 2,
                "spread": 0,
                "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 0.5},
                "contextSettings": {"_class": "graphicsContextSettings", "opacity": 0.5, "blendMode": 2}
            }]
        }
    });
    let p3_bytes = sketch_archive(default_doc(2), vec![shadowed], &[]);
    let p3_report = import_sketch_report(&p3_bytes).unwrap();
    p3_report.document.validate().unwrap();
    let fx = &p3_report.document.nodes["SHADOWED"].effects[0];
    assert_eq!(fx.blend, "multiply");
    assert!((fx.opacity - 0.25).abs() < 1e-9);
    assert!(
        fx.color.starts_with("color(display-p3 "),
        "P3 shadow must retain Display P3 color, got {}",
        fx.color
    );
    // Verify blend mode round-trips on export.
    let re_exported = export_sketch(&p3_report.document).unwrap();
    let re_imported = import_sketch_report(&re_exported).unwrap().document;
    assert_eq!(re_imported.nodes["SHADOWED"].effects[0].blend, "multiply");
}

// ---------------------------------------------------------------------------
// Issue #2822 — PDF/SVG assets, missing-ext/case-mismatch, symbol overrides, libraries
// ---------------------------------------------------------------------------

#[test]
fn issue_2822_pdf_svg_assets_and_missing_ext_case_mismatch_images() {
    let pdf_bytes = minimal_red_pdf();
    let svg_bytes = br#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>"#.to_vec();
    let green_png = solid_png(8, 8, [0, 255, 0, 255]);
    let blue_png = solid_png(8, 8, [0, 0, 255, 255]);

    let layers = vec![
        json!({
            "_class": "bitmap", "do_objectID": "BMP-PDF", "name": "PdfIcon",
            "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
            "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/icon.pdf"}
        }),
        json!({
            "_class": "bitmap", "do_objectID": "BMP-SVG", "name": "SvgIcon",
            "frame": {"x": 20, "y": 0, "width": 20, "height": 20},
            "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/icon.svg"}
        }),
        json!({
            "_class": "bitmap", "do_objectID": "BMP-NOEXT", "name": "NoExt",
            "frame": {"x": 40, "y": 0, "width": 20, "height": 20},
            "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/noext"}
        }),
        json!({
            "_class": "bitmap", "do_objectID": "BMP-CASE", "name": "UpperExt",
            "frame": {"x": 60, "y": 0, "width": 20, "height": 20},
            "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/upper.png"}
        }),
    ];
    let bytes = sketch_archive(
        default_doc(1),
        layers,
        &[
            ("images/icon.pdf", pdf_bytes),
            ("images/icon.svg", svg_bytes),
            ("images/noext.png", green_png),
            ("images/upper.PNG", blue_png),
        ],
    );
    let report = import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();

    // PDF bitmap is rasterized to PNG data URI and renders real red pixels.
    let pdf_uri = report.document.nodes["BMP-PDF"].fills[0]
        .image
        .as_deref()
        .unwrap();
    assert!(
        pdf_uri.starts_with("data:image/png;base64,"),
        "expected rasterized PNG for PDF asset, got {pdf_uri}"
    );
    // SVG asset degrades cleanly with an explicit warning (never emits octet-stream).
    assert!(report.document.nodes["BMP-SVG"].fills.is_empty());
    assert!(
        report
            .warnings
            .iter()
            .any(|w| w.contains("SVG") || w.contains("unsupported embedded image")),
        "expected explicit warning for SVG asset, got {:?}",
        report.warnings
    );
    // Missing extension & case-mismatched refs resolve cleanly.
    assert_eq!(report.document.nodes["BMP-NOEXT"].fills.len(), 1);
    assert_eq!(report.document.nodes["BMP-CASE"].fills.len(), 1);

    let rgba = render_rgba(&report.document, 80, 20);
    assert_eq!(rgba_at(&rgba, 80, 10, 10), [255, 0, 0, 255]);
    assert_eq!(rgba_at(&rgba, 80, 50, 10), [0, 255, 0, 255]);
    assert_eq!(rgba_at(&rgba, 80, 70, 10), [0, 0, 255, 255]);
}

#[test]
fn issue_2822_official_symbol_overrides_and_legacy_overrides_dict() {
    let tile_png = solid_png(4, 4, [255, 128, 0, 255]);
    let master = json!({
        "_class": "symbolMaster",
        "do_objectID": "M-1",
        "name": "Card",
        "symbolID": "SYM-CARD",
        "frame": {"x": 200, "y": 0, "width": 40, "height": 40},
        "layers": [
            {
                "_class": "rectangle",
                "do_objectID": "BG",
                "name": "BG",
                "frame": {"x": 0, "y": 0, "width": 40, "height": 40},
                "style": {
                    "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                        "color": {"red": 0.5, "green": 0.5, "blue": 0.5, "alpha": 1.0}}],
                    "borders": [{"_class": "border", "isEnabled": true, "fillType": 0, "thickness": 2, "position": 0,
                        "color": {"red": 0.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}]
                }
            },
            {
                "_class": "text",
                "do_objectID": "LBL",
                "name": "Label",
                "frame": {"x": 0, "y": 0, "width": 40, "height": 20},
                "attributedString": {"string": "Default", "attributes": []}
            },
            {
                "_class": "bitmap",
                "do_objectID": "PIC",
                "name": "Pic",
                "frame": {"x": 0, "y": 0, "width": 10, "height": 10},
                "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/tile.png"}
            },
            {
                "_class": "rectangle",
                "do_objectID": "INLINE-TARGET",
                "name": "InlineTarget",
                "frame": {"x": 0, "y": 0, "width": 10, "height": 10},
                "style": {"fills": []}
            }
        ]
    });
    let instance_modern = json!({
        "_class": "symbolInstance",
        "do_objectID": "INST-MOD",
        "name": "ModernInstance",
        "symbolID": "SYM-CARD",
        "frame": {"x": 0, "y": 0, "width": 40, "height": 40},
        "overrideValues": [
            {"_class": "overrideValue", "overrideName": "BG_color:fill-0",
             "value": {"_class": "color", "red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}},
            {"_class": "overrideValue", "overrideName": "BG_color:border-0",
             "value": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}},
            {"_class": "overrideValue", "overrideName": "BG_tintColor",
             "value": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}},
            {"_class": "overrideValue", "overrideName": "BG_flowDestination", "value": "back"},
            {"_class": "overrideValue", "overrideName": "BG_layerStyle", "value": ""},
            {"_class": "overrideValue", "overrideName": "LBL_textStyle", "value": ""},
            {"_class": "overrideValue", "overrideName": "PIC_image",
             "value": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/missing.png"}},
            {"_class": "overrideValue", "overrideName": "INLINE-TARGET_layerStyle",
             "value": {
                 "_class": "style",
                 "fills": [{
                     "_class": "fill", "isEnabled": true, "fillType": 4, "patternFillType": 1,
                     "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/tile.png"}
                 }]
             }}
        ]
    });
    // Sketch 43-52 legacy `overrides` dictionary (no `overrideValues`).
    let instance_legacy = json!({
        "_class": "symbolInstance",
        "do_objectID": "INST-LEG",
        "name": "LegacyInstance",
        "symbolID": "SYM-CARD",
        "frame": {"x": 60, "y": 0, "width": 40, "height": 40},
        "overrides": {
            "0": {
                "LBL": "Legacy Title"
            }
        }
    });
    let bytes = sketch_archive(
        default_doc(1),
        vec![master, instance_modern, instance_legacy],
        &[("images/tile.png", tile_png)],
    );
    let report = import_sketch_report(&bytes).unwrap();
    let mut doc = report.document;
    doc.validate().unwrap();
    components::resolve(&mut doc).unwrap();
    // color:fill-0 applied directly to resolved BG node!
    let resolved_bg = doc
        .nodes
        .values()
        .find(|n| {
            n.instance_origin
                .as_ref()
                .is_some_and(|o| o.owner == "INST-MOD")
                && n.name == "BG"
        })
        .unwrap();
    assert_eq!(resolved_bg.fills[0].color, "#00ff00");
    assert_eq!(resolved_bg.strokes[0].paint.color, "#ff0000");
    // Inline layerStyle with archive image resolved cleanly!
    let resolved_inline = doc
        .nodes
        .values()
        .find(|n| {
            n.instance_origin
                .as_ref()
                .is_some_and(|o| o.owner == "INST-MOD")
                && n.name == "InlineTarget"
        })
        .unwrap();
    assert_eq!(resolved_inline.fills.len(), 1);
    assert_eq!(resolved_inline.fills[0].kind, "image");
    // Legacy overrides dict resolved text!
    let resolved_leg_lbl = doc
        .nodes
        .values()
        .find(|n| {
            n.instance_origin
                .as_ref()
                .is_some_and(|o| o.owner == "INST-LEG")
                && n.name == "Label"
        })
        .unwrap();
    assert_eq!(resolved_leg_lbl.text, "Legacy Title");
}

#[test]
fn issue_2822_external_local_library_preserves_symbol_bitmaps() {
    let project_red = solid_png(16, 16, [255, 0, 0, 255]);
    let lib_green = solid_png(16, 16, [0, 255, 0, 255]);

    // Project has its own `images/shared.png` (RED) plus an instance referencing LIB-SYM.
    let project_bytes = sketch_archive(
        default_doc(1),
        vec![
            json!({
                "_class": "bitmap",
                "do_objectID": "PROJ-BMP",
                "name": "ProjBmp",
                "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
                "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/shared.png"}
            }),
            json!({
                "_class": "symbolInstance",
                "do_objectID": "INST-LIB",
                "name": "LibCard",
                "symbolID": "LIB-SYM-1",
                "frame": {"x": 20, "y": 0, "width": 20, "height": 20}
            }),
        ],
        &[("images/shared.png", project_red)],
    );

    // Library defines LIB-SYM-1 with a bitmap referencing `images/shared.png` (GREEN — same filename!).
    let lib_doc = json!({
        "_class": "document",
        "do_objectID": "LIB-DOC",
        "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/PAGE-1"}]
    });
    let lib_master = json!({
        "_class": "symbolMaster",
        "do_objectID": "LIB-M1",
        "name": "LibMaster",
        "symbolID": "LIB-SYM-1",
        "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
        "layers": [{
            "_class": "bitmap",
            "do_objectID": "LIB-BMP",
            "name": "LibBmp",
            "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
            "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/shared.png"}
        }]
    });
    let library_bytes = sketch_archive(
        lib_doc,
        vec![lib_master],
        &[("images/shared.png", lib_green)],
    );

    let report = import_sketch_report_with_libraries(&project_bytes, &[&library_bytes]).unwrap();
    let mut doc = report.document;
    doc.validate().unwrap();
    components::resolve(&mut doc).unwrap();

    let rgba = render_rgba(&doc, 40, 20);
    // Project bitmap stays RED; library symbol bitmap renders GREEN (neither dropped nor overwritten!).
    assert_eq!(rgba_at(&rgba, 40, 10, 10), [255, 0, 0, 255]);
    assert_eq!(rgba_at(&rgba, 40, 30, 10), [0, 255, 0, 255]);
}

// ---------------------------------------------------------------------------
// Issue #2823 — Third-party archive dialects & valid style edge cases
// ---------------------------------------------------------------------------

#[test]
fn issue_2823_third_party_archive_dialects_zip64_comments_and_nsnumber_bools() {
    let png = solid_png(4, 4, [10, 20, 30, 255]);

    // 1. Windows backslash paths, leading `./`, colon resource name, missing `meta.json`,
    //    inline page inside `document.pages`, `fontReferences: null`, NSNumber 0/1 booleans.
    let inline_doc = json!({
        "_class": "document",
        "do_objectID": "DOC-3P",
        "colorSpace": 1,
        "fontReferences": null,
        "pages": [{
            "_class": "page",
            "do_objectID": "INLINE-P1",
            "name": "InlinePage",
            "layers": [
                {
                    "_class": "artboard",
                    "do_objectID": "AB-HIDDEN",
                    "name": "HiddenBoard",
                    "isVisible": 0,
                    "hasBackgroundColor": 1,
                    "backgroundColor": {"red": 0.2, "green": 0.4, "blue": 0.6, "alpha": 1.0},
                    "frame": {"x": 0, "y": 0, "width": 50, "height": 50},
                    "layers": [
                        {
                            "_class": "rectangle",
                            "do_objectID": "MASK-1",
                            "name": "Mask",
                            "hasClippingMask": 1,
                            "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
                            "style": {
                                "fills": [{
                                    "_class": "fill", "isEnabled": 1, "fillType": 0,
                                    "color": {"red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
                                }]
                            }
                        },
                        {
                            "_class": "bitmap",
                            "do_objectID": "COLON-BMP",
                            "name": "ColonAsset",
                            "frame": {"x": 0, "y": 0, "width": 10, "height": 10},
                            "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images\\icon:2x.png"}
                        }
                    ]
                }
            ]
        }]
    });
    let mut z = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    // Include root `./` dir entry (produced by `zip -r out.sketch .`), leading `./`, backslash, colon.
    z.add_directory("./", opts).unwrap();
    z.start_file("./document.json", opts).unwrap();
    z.write_all(&serde_json::to_vec(&inline_doc).unwrap())
        .unwrap();
    z.start_file("images\\icon:2x.png", opts).unwrap();
    z.write_all(&png).unwrap();
    // ZIP32 comment containing `PK\x06\x06` / `PK\x06\x07` must NOT false-positive as ZIP64!
    z.set_raw_comment(
        b"comment PK\x06\x06 PK\x06\x07 end"
            .to_vec()
            .into_boxed_slice(),
    )
    .unwrap();
    let archive_bytes = z.finish().unwrap().into_inner();

    assert!(is_sketch_file(&archive_bytes));
    assert!(sketch::Document::from_sketch(&archive_bytes).is_ok());
    let via_any = import_any(&archive_bytes).unwrap();
    assert_eq!(via_any.pages[0].name, "InlinePage");
    let report = import_sketch_report(&archive_bytes).unwrap();
    report.document.validate().unwrap();
    assert!(!report.document.nodes["AB-HIDDEN"].visible);
    assert!(!report.document.nodes["AB-HIDDEN"].fills.is_empty());
    assert!(report.document.nodes["MASK-1"].mask);
    assert!(report.document.nodes["MASK-1"].fills[0].visible);
    assert_eq!(report.document.nodes["COLON-BMP"].fills.len(), 1);

    // 2. Installed fontReference with `"fontData": null` + valid ZIP64 archive (`.large_file(true)`).
    let font_null_doc = json!({
        "_class": "document",
        "do_objectID": "DOC-Z64",
        "colorSpace": 1,
        "fontReferences": [{
            "_class": "fontReference",
            "fontFamilyName": "Inter",
            "postscriptNames": ["Inter-Regular"],
            "fontData": null
        }],
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages\\P1"}]
    });
    let mut z64 = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let opts64 = zip::write::SimpleFileOptions::default().large_file(true);
    z64.start_file("document.json", opts64).unwrap();
    z64.write_all(&serde_json::to_vec(&font_null_doc).unwrap())
        .unwrap();
    z64.start_file("pages\\P1.json", opts64).unwrap();
    z64.write_all(
        &serde_json::to_vec(
            &json!({"_class": "page", "do_objectID": "P1", "name": "P1", "layers": []}),
        )
        .unwrap(),
    )
    .unwrap();
    let z64_bytes = z64.finish().unwrap().into_inner();
    assert!(read_zip_public(&z64_bytes).is_ok());
    let z64_report = import_sketch_report(&z64_bytes).unwrap();
    z64_report.document.validate().unwrap();
    assert_eq!(z64_report.document.pages[0].name, "P1");
}

#[test]
fn issue_2823_valid_style_edge_cases() {
    let doc = json!({
        "_class": "document",
        "do_objectID": "DOC-EDGE",
        "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/PAGE-1"}],
        "layerStyles": {
            "_class": "sharedStyleContainer",
            "objects": [{
                "_class": "sharedStyle",
                "do_objectID": "STROKE-ONLY-STYLE",
                "name": "StrokeOnly",
                "value": {
                    "_class": "style",
                    "borders": [{
                        "_class": "border", "isEnabled": true, "fillType": 0, "thickness": 2, "position": 0,
                        "color": {"red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}
                    }]
                }
            }]
        },
        "foreignLayerStyles": [{
            "_class": "MSImmutableForeignLayerStyle",
            "do_objectID": "FLS-1",
            "libraryID": "LIB-1",
            "sourceLibraryName": "Kit",
            "remoteStyleID": "REMOTE-UUID-ABC",
            "localSharedStyle": {
                "_class": "sharedStyle",
                "do_objectID": "LOCAL-UUID-XYZ",
                "name": "ForeignFill",
                "value": {
                    "_class": "style",
                    "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                        "color": {"red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}}]
                }
            }
        }]
    });
    let layers = vec![
        // Zero-height layer with radial gradient + micro-overflowed stops (-1e-7, 1 + 1e-7)
        json!({
            "_class": "shapePath",
            "do_objectID": "ZERO-H-RADIAL",
            "name": "ZeroHRadial",
            "isClosed": false,
            "frame": {"x": 0, "y": 0, "width": 100, "height": 0},
            "points": [{"point": "{0, 0}"}, {"point": "{1, 0}"}],
            "style": {
                "fills": [{
                    "_class": "fill", "isEnabled": true, "fillType": 1,
                    "gradient": {
                        "gradientType": 1, "from": "{0.5, 0.5}", "to": "{1, 0.5}", "elipseLength": 1.0,
                        "stops": [
                            {"position": -1e-7, "color": {"red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}},
                            {"position": 1.0000001, "color": {"red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}}
                        ]
                    }
                }]
            }
        }),
        // Extended sRGB (>1 / <0) on border + text in sRGB (colorSpace: 1) doc
        json!({
            "_class": "text",
            "do_objectID": "EXT-TEXT",
            "name": "ExtText",
            "frame": {"x": 0, "y": 10, "width": 80, "height": 20},
            "attributedString": {
                "string": "Hi",
                "attributes": [{
                    "location": 0, "length": 2,
                    "attributes": {
                        "MSAttributedStringFontAttribute": {"attributes": {"name": "Helvetica", "size": 14}},
                        "MSAttributedStringColorAttribute": {"red": 1.25, "green": -0.05, "blue": 0.5, "alpha": 1.0}
                    }
                }]
            },
            "style": {
                "borders": [{
                    "_class": "border", "isEnabled": true, "fillType": 0, "thickness": 1, "position": 0,
                    "color": {"red": 1.2, "green": -0.1, "blue": 0.0, "alpha": 1.0}
                }]
            }
        }),
        // Layer referencing foreign shared style via lowercase remoteStyleID
        json!({
            "_class": "rectangle",
            "do_objectID": "FOREIGN-REF",
            "name": "ForeignRef",
            "sharedStyleID": "remote-uuid-abc",
            "frame": {"x": 0, "y": 40, "width": 20, "height": 20},
            "style": {"fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                "color": {"red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}}]}
        }),
        // `_class: "customShape"` with curve points
        json!({
            "_class": "customShape",
            "do_objectID": "CUSTOM-1",
            "name": "Custom",
            "isClosed": true,
            "frame": {"x": 30, "y": 40, "width": 20, "height": 20},
            "points": [
                {"point": "{0, 0}", "hasCurveFrom": false, "hasCurveTo": false},
                {"point": "{1, 0}", "hasCurveFrom": false, "hasCurveTo": false},
                {"point": "{1, 1}", "hasCurveFrom": false, "hasCurveTo": false}
            ],
            "style": {"fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                "color": {"red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}]}
        }),
        // Symbol master + instance referencing fill-less shared layer style
        json!({
            "_class": "symbolMaster",
            "do_objectID": "M-STROKE",
            "name": "MStroke",
            "symbolID": "SYM-STROKE",
            "frame": {"x": 100, "y": 0, "width": 20, "height": 20},
            "layers": [{"_class": "rectangle", "do_objectID": "BOX", "name": "Box", "frame": {"x": 0, "y": 0, "width": 20, "height": 20}}]
        }),
        json!({
            "_class": "symbolInstance",
            "do_objectID": "I-STROKE",
            "name": "IStroke",
            "symbolID": "SYM-STROKE",
            "frame": {"x": 60, "y": 40, "width": 20, "height": 20},
            "overrideValues": [{
                "_class": "overrideValue",
                "overrideName": "BOX_layerStyle",
                "value": "STROKE-ONLY-STYLE"
            }]
        }),
    ];
    let bytes = sketch_archive(doc, layers, &[]);
    let report = import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();
    // Gradient stops clamped into [0, 1].
    let stops = &report.document.nodes["ZERO-H-RADIAL"].fills[0].stops;
    assert_eq!(stops[0].offset, 0.0);
    assert_eq!(stops[1].offset, 1.0);
    // Extended sRGB promoted color management so validate() succeeds.
    assert!(report.document.color_management.is_some());
    // Fill-less shared style admitted into design_system.styles.
    let styles = &report.document.design_system.as_ref().unwrap().styles;
    assert!(styles.contains_key("STROKE-ONLY-STYLE"));
    assert_eq!(styles["STROKE-ONLY-STYLE"].strokes.len(), 1);
    // Foreign remoteStyleID resolved cleanly with no unresolved warning.
    assert_eq!(
        report.document.nodes["FOREIGN-REF"]
            .style_refs
            .get("fills")
            .map(String::as_str),
        Some("LOCAL-UUID-XYZ")
    );
    assert!(
        !report
            .warnings
            .iter()
            .any(|w| w.contains("unresolved shared style")),
        "unexpected unresolved shared style warning: {:?}",
        report.warnings
    );
    // customShape admitted as vector with network.
    assert_eq!(report.document.nodes["CUSTOM-1"].kind, "vector");
    assert!(report.document.nodes["CUSTOM-1"].network.is_some());
}

// ---------------------------------------------------------------------------
// Issue #2824 — Legacy <43 SQLite, archived_text.rs, and modern JSON rich text
// ---------------------------------------------------------------------------

fn keyed_class(name: &str) -> plist::Value {
    let mut d = plist::Dictionary::new();
    d.insert("$classname".into(), plist::Value::String(name.into()));
    plist::Value::Dictionary(d)
}

fn keyed_archive_bytes(objects: Vec<plist::Value>, root_uid: u64) -> Vec<u8> {
    let mut top = plist::Dictionary::new();
    top.insert("root".into(), plist::Value::Uid(plist::Uid::new(root_uid)));
    let mut dict = plist::Dictionary::new();
    dict.insert(
        "$archiver".into(),
        plist::Value::String("NSKeyedArchiver".into()),
    );
    dict.insert("$version".into(), plist::Value::Integer(100_000.into()));
    dict.insert("$top".into(), plist::Value::Dictionary(top));
    dict.insert("$objects".into(), plist::Value::Array(objects));
    let mut out = Vec::new();
    plist::Value::Dictionary(dict)
        .to_writer_binary(&mut out)
        .unwrap();
    out
}

fn build_sqlite_payload_db(bplist: &[u8]) -> Vec<u8> {
    fn varint(mut v: u64) -> Vec<u8> {
        let mut groups = vec![(v & 0x7f) as u8];
        v >>= 7;
        while v > 0 {
            groups.push(((v & 0x7f) as u8) | 0x80);
            v >>= 7;
        }
        groups.reverse();
        groups
    }
    let page_size = 8192usize;
    assert!(bplist.len() < page_size - 200);
    let mut sqlite = vec![0u8; page_size * 2];
    sqlite[..16].copy_from_slice(b"SQLite format 3\0");
    sqlite[16..18].copy_from_slice(&(page_size as u16).to_be_bytes());
    sqlite[18] = 1;
    sqlite[19] = 1;
    sqlite[28..32].copy_from_slice(&2u32.to_be_bytes());
    sqlite[56..60].copy_from_slice(&1u32.to_be_bytes());

    let sql_txt = b"CREATE TABLE payload (name text, value blob)";
    let mut m_rec = Vec::new();
    let m_hdr_fields = [
        13 + 5 * 2,
        13 + 7 * 2,
        13 + 7 * 2,
        1,
        13 + (sql_txt.len() as u64) * 2,
    ];
    let mut m_hdr = Vec::new();
    for f in m_hdr_fields {
        m_hdr.extend(varint(f));
    }
    let m_hdr_len = varint((m_hdr.len() + 1) as u64);
    m_rec.extend(m_hdr_len);
    m_rec.extend(m_hdr);
    m_rec.extend_from_slice(b"tablepayloadpayload");
    m_rec.push(2u8);
    m_rec.extend_from_slice(sql_txt);
    let mut m_cell = varint(m_rec.len() as u64);
    m_cell.extend(varint(1));
    m_cell.extend(m_rec);
    let m_off = page_size - m_cell.len();
    sqlite[100] = 0x0d;
    sqlite[103..105].copy_from_slice(&1u16.to_be_bytes());
    sqlite[105..107].copy_from_slice(&(m_off as u16).to_be_bytes());
    sqlite[108..110].copy_from_slice(&(m_off as u16).to_be_bytes());
    sqlite[m_off..page_size].copy_from_slice(&m_cell);

    let mut p_hdr = Vec::new();
    p_hdr.extend(varint(13 + 4 * 2));
    p_hdr.extend(varint(12 + (bplist.len() as u64) * 2));
    let p_hdr_len = varint((p_hdr.len() + 1) as u64);
    let mut p_rec = Vec::new();
    p_rec.extend(p_hdr_len);
    p_rec.extend(p_hdr);
    p_rec.extend_from_slice(b"main");
    p_rec.extend_from_slice(bplist);
    let mut p_cell = varint(p_rec.len() as u64);
    p_cell.extend(varint(1));
    p_cell.extend(p_rec);
    let p_off = page_size - p_cell.len();
    sqlite[page_size] = 0x0d;
    sqlite[page_size + 3..page_size + 5].copy_from_slice(&1u16.to_be_bytes());
    sqlite[page_size + 5..page_size + 7].copy_from_slice(&(p_off as u16).to_be_bytes());
    sqlite[page_size + 8..page_size + 10].copy_from_slice(&(p_off as u16).to_be_bytes());
    sqlite[page_size + p_off..page_size * 2].copy_from_slice(&p_cell);
    sqlite
}

#[test]
fn issue_3679_legacy_sqlite_oversized_plist_object_table_is_rejected_with_bounded_limit() {
    let mut bplist = b"bplist00".to_vec();
    let mut trailer = [0u8; 32];
    trailer[6] = 1;
    trailer[7] = 1;
    trailer[8..16].copy_from_slice(&u64::MAX.to_be_bytes());
    trailer[24..32].copy_from_slice(&8u64.to_be_bytes());
    bplist.extend_from_slice(&trailer);
    let sqlite = build_sqlite_payload_db(&bplist);

    assert!(is_sketch_file(&sqlite));
    let message = match import_sketch_report(&sqlite) {
        Err(error) => error.to_string(),
        Ok(_) => panic!("oversized legacy object table must be rejected"),
    };
    assert!(
        message.contains("Sketch archive: Limit(\"legacy SQLite archive\")"),
        "expected bounded legacy SQLite limit, got {message}"
    );
}

#[test]
fn issue_2824_legacy_sqlite_nsdata_rich_text_sha1_bitmaps_and_int_overrides() {
    use plist::{Dictionary, Uid, Value as Plist};
    // 1. Nested bplist00 NSAttributedString stored inside NSData.
    let nested_bplist = {
        let mut root = Dictionary::new();
        root.insert("$class".into(), Plist::Uid(Uid::new(2)));
        root.insert("NSString".into(), Plist::Uid(Uid::new(3)));
        keyed_archive_bytes(
            vec![
                Plist::String("$null".into()),
                Plist::Dictionary(root),
                keyed_class("NSAttributedString"),
                Plist::String("SQLite Rich Text".into()),
            ],
            1,
        )
    };
    let png = solid_png(4, 4, [255, 0, 128, 255]);
    let sha_bytes: Vec<u8> = vec![0xab; 20];

    // Build outer Sketch <43 NSKeyedArchiver with:
    // - MSImageCollection holding sha1 -> png bytes
    // - MSBitmapLayer whose MSImageData has ONLY sha1 (no inline data)
    // - MSTextLayer whose MSAttributedString has NSData archivedAttributedString
    // - MSSymbolMaster + MSSymbolInstance with integer-keyed `overrides: {0: {"M-TXT": "Overridden"}}`
    let mut objects: Vec<Plist> = vec![Plist::String("$null".into())];
    let mut push = |v: Plist| -> Plist {
        let idx = objects.len() as u64;
        objects.push(v);
        Plist::Uid(Uid::new(idx))
    };

    let c_doc = push(keyed_class("MSImmutableDocumentData"));
    let c_arr = push(keyed_class("NSArray"));
    let c_dict = push(keyed_class("NSDictionary"));
    let c_page = push(keyed_class("MSImmutablePage"));
    let c_rect = push(keyed_class("MSImmutableRect"));
    let c_text = push(keyed_class("MSImmutableTextLayer"));
    let c_ms_attr = push(keyed_class("MSImmutableAttributedString"));
    let c_bmp = push(keyed_class("MSImmutableBitmapLayer"));
    let c_img_data = push(keyed_class("MSImmutableImageData"));
    let c_img_coll = push(keyed_class("MSImmutableImageCollection"));
    let c_master = push(keyed_class("MSImmutableSymbolMaster"));
    let c_inst = push(keyed_class("MSImmutableSymbolInstance"));

    let mut frame_dict = Dictionary::new();
    frame_dict.insert("$class".into(), c_rect.clone());
    frame_dict.insert("x".into(), Plist::Real(0.));
    frame_dict.insert("y".into(), Plist::Real(0.));
    frame_dict.insert("width".into(), Plist::Real(50.));
    frame_dict.insert("height".into(), Plist::Real(20.));
    let frame_uid = push(Plist::Dictionary(frame_dict));

    // MSImageCollection { images: NSDictionary { sha_bytes -> png } }
    let sha_uid = push(Plist::Data(sha_bytes.clone()));
    let png_uid = push(Plist::Data(png));
    let mut img_map = Dictionary::new();
    img_map.insert("$class".into(), c_dict.clone());
    img_map.insert("NS.keys".into(), Plist::Array(vec![sha_uid.clone()]));
    img_map.insert("NS.objects".into(), Plist::Array(vec![png_uid]));
    let img_map_uid = push(Plist::Dictionary(img_map));
    let mut coll = Dictionary::new();
    coll.insert("$class".into(), c_img_coll);
    coll.insert("images".into(), img_map_uid);
    let coll_uid = push(Plist::Dictionary(coll));

    // MSBitmapLayer with MSImageData referencing ONLY sha1
    let mut img_ref = Dictionary::new();
    img_ref.insert("$class".into(), c_img_data);
    img_ref.insert("sha1".into(), sha_uid);
    let img_ref_uid = push(Plist::Dictionary(img_ref));
    let mut bmp = Dictionary::new();
    bmp.insert("$class".into(), c_bmp);
    bmp.insert("objectID".into(), Plist::String("SQL-BMP".into()));
    bmp.insert("name".into(), Plist::String("ShaBitmap".into()));
    bmp.insert("frame".into(), frame_uid.clone());
    bmp.insert("image".into(), img_ref_uid);
    let bmp_uid = push(Plist::Dictionary(bmp));

    // MSTextLayer with MSAttributedString holding NSData(nested_bplist)
    let mut ms_attr = Dictionary::new();
    ms_attr.insert("$class".into(), c_ms_attr);
    ms_attr.insert(
        "archivedAttributedString".into(),
        Plist::Data(nested_bplist),
    );
    let ms_attr_uid = push(Plist::Dictionary(ms_attr));
    let mut txt = Dictionary::new();
    txt.insert("$class".into(), c_text.clone());
    txt.insert("objectID".into(), Plist::String("SQL-TXT".into()));
    txt.insert("name".into(), Plist::String("SqlText".into()));
    txt.insert("frame".into(), frame_uid.clone());
    txt.insert("attributedString".into(), ms_attr_uid);
    let txt_uid = push(Plist::Dictionary(txt));

    // Master + Instance with NSNumber(0)-keyed `overrides` dictionary
    let mut m_txt = Dictionary::new();
    m_txt.insert("$class".into(), c_text);
    m_txt.insert("objectID".into(), Plist::String("M-TXT".into()));
    m_txt.insert("name".into(), Plist::String("MasterText".into()));
    m_txt.insert("frame".into(), frame_uid.clone());
    let m_txt_uid = push(Plist::Dictionary(m_txt));
    let mut m_layers = Dictionary::new();
    m_layers.insert("$class".into(), c_arr.clone());
    m_layers.insert("NS.objects".into(), Plist::Array(vec![m_txt_uid]));
    let m_layers_uid = push(Plist::Dictionary(m_layers));
    let mut master = Dictionary::new();
    master.insert("$class".into(), c_master);
    master.insert("objectID".into(), Plist::String("SQL-M1".into()));
    master.insert("name".into(), Plist::String("Master".into()));
    master.insert("symbolID".into(), Plist::String("SYM-SQL".into()));
    master.insert("frame".into(), frame_uid.clone());
    master.insert("layers".into(), m_layers_uid);
    let master_uid = push(Plist::Dictionary(master));

    let mut inner_ov = Dictionary::new();
    inner_ov.insert("$class".into(), c_dict.clone());
    inner_ov.insert(
        "NS.keys".into(),
        Plist::Array(vec![Plist::String("M-TXT".into())]),
    );
    inner_ov.insert(
        "NS.objects".into(),
        Plist::Array(vec![Plist::String("Overridden".into())]),
    );
    let inner_ov_uid = push(Plist::Dictionary(inner_ov));
    let mut outer_ov = Dictionary::new();
    outer_ov.insert("$class".into(), c_dict);
    outer_ov.insert(
        "NS.keys".into(),
        Plist::Array(vec![Plist::Integer(0.into())]),
    );
    outer_ov.insert("NS.objects".into(), Plist::Array(vec![inner_ov_uid]));
    let outer_ov_uid = push(Plist::Dictionary(outer_ov));
    let mut inst = Dictionary::new();
    inst.insert("$class".into(), c_inst);
    inst.insert("objectID".into(), Plist::String("SQL-I1".into()));
    inst.insert("name".into(), Plist::String("Inst".into()));
    inst.insert("symbolID".into(), Plist::String("SYM-SQL".into()));
    inst.insert("frame".into(), frame_uid);
    inst.insert("overrides".into(), outer_ov_uid);
    let inst_uid = push(Plist::Dictionary(inst));

    let mut page_layers = Dictionary::new();
    page_layers.insert("$class".into(), c_arr.clone());
    page_layers.insert(
        "NS.objects".into(),
        Plist::Array(vec![bmp_uid, txt_uid, master_uid, inst_uid]),
    );
    let page_layers_uid = push(Plist::Dictionary(page_layers));
    let mut page = Dictionary::new();
    page.insert("$class".into(), c_page);
    page.insert("objectID".into(), Plist::String("SQL-P1".into()));
    page.insert("name".into(), Plist::String("LegacyPage".into()));
    page.insert("layers".into(), page_layers_uid);
    let page_uid = push(Plist::Dictionary(page));

    let mut pages_arr = Dictionary::new();
    pages_arr.insert("$class".into(), c_arr);
    pages_arr.insert("NS.objects".into(), Plist::Array(vec![page_uid]));
    let pages_arr_uid = push(Plist::Dictionary(pages_arr));

    let mut doc_dict = Dictionary::new();
    doc_dict.insert("$class".into(), c_doc);
    doc_dict.insert("objectID".into(), Plist::String("SQL-DOC".into()));
    doc_dict.insert("pages".into(), pages_arr_uid);
    doc_dict.insert("imageCollection".into(), coll_uid);
    let root_uid = objects.len() as u64;
    objects.push(Plist::Dictionary(doc_dict));

    let bplist = keyed_archive_bytes(objects, root_uid);
    let sqlite = build_sqlite_payload_db(&bplist);

    let report = import_sketch_report(&sqlite).unwrap();
    let mut doc = report.document;
    doc.validate().unwrap();
    assert_eq!(doc.nodes["SQL-TXT"].text, "SQLite Rich Text");
    assert_eq!(doc.nodes["SQL-BMP"].fills.len(), 1);
    assert_eq!(doc.nodes["SQL-BMP"].fills[0].kind, "image");
    components::resolve(&mut doc).unwrap();
    let resolved = doc
        .nodes
        .values()
        .find(|n| {
            n.instance_origin
                .as_ref()
                .is_some_and(|o| o.owner == "SQL-I1")
                && n.name == "MasterText"
        })
        .unwrap();
    assert_eq!(resolved.text, "Overridden");
}

#[test]
fn issue_2824_archived_text_ns_bytes_non_srgb_nscolor_line_height_transform_and_crlf() {
    use plist::{Dictionary, Uid, Value as Plist};
    let mut objects: Vec<Plist> = vec![Plist::String("$null".into())];
    let mut push = |v: Plist| -> Plist {
        let idx = objects.len() as u64;
        objects.push(v);
        Plist::Uid(Uid::new(idx))
    };

    let c_attr_str = push(keyed_class("NSAttributedString"));
    let c_ns_str = push(keyed_class("NSString"));
    let c_arr = push(keyed_class("NSArray"));
    let c_dict = push(keyed_class("NSDictionary"));
    let c_color = push(keyed_class("NSColor"));
    let c_cspace = push(keyed_class("NSColorSpace"));
    let c_para = push(keyed_class("NSParagraphStyle"));
    let c_data = push(keyed_class("NSData"));

    // String stored ONLY in `NS.bytes` (no `NS.string`) containing CRLF `\r\n`!
    // UTF-16 offsets: "Line1" (0..5), "\r" (5..6), "\n" (6..7), "Line2" (7..12)
    let mut ns_bytes_str = Dictionary::new();
    ns_bytes_str.insert("$class".into(), c_ns_str);
    ns_bytes_str.insert("NS.bytes".into(), Plist::Data(b"Line1\r\nLine2".to_vec()));
    let str_uid = push(Plist::Dictionary(ns_bytes_str));

    // Run 0: Display P3 NSColor (NSID = 11), NSLineHeightMultiple = 1.75, TextTransform = 1 (Upper)
    let mut p3_space = Dictionary::new();
    p3_space.insert("$class".into(), c_cspace.clone());
    p3_space.insert("NSID".into(), Plist::Integer(11.into()));
    let p3_space_uid = push(Plist::Dictionary(p3_space));
    let mut p3_color = Dictionary::new();
    p3_color.insert("$class".into(), c_color.clone());
    p3_color.insert("NSCustomColorSpace".into(), p3_space_uid);
    p3_color.insert("NSComponents".into(), Plist::Data(b"1 0 0 1".to_vec()));
    let p3_color_uid = push(Plist::Dictionary(p3_color));

    let mut para = Dictionary::new();
    para.insert("$class".into(), c_para);
    para.insert("NSLineHeightMultiple".into(), Plist::Real(1.75));
    let para_uid = push(Plist::Dictionary(para));

    let mut set0 = Dictionary::new();
    set0.insert("$class".into(), c_dict.clone());
    set0.insert(
        "NS.keys".into(),
        Plist::Array(vec![
            Plist::String("NSColor".into()),
            Plist::String("NSParagraphStyle".into()),
            Plist::String("MSAttributedStringTextTransformAttribute".into()),
        ]),
    );
    set0.insert(
        "NS.objects".into(),
        Plist::Array(vec![p3_color_uid, para_uid, Plist::Integer(1.into())]),
    );
    let set0_uid = push(Plist::Dictionary(set0));

    // Run 1: Generic Gray NSColor (NSID = 8)
    let mut gray_space = Dictionary::new();
    gray_space.insert("$class".into(), c_cspace);
    gray_space.insert("NSID".into(), Plist::Integer(8.into()));
    let gray_space_uid = push(Plist::Dictionary(gray_space));
    let mut gray_color = Dictionary::new();
    gray_color.insert("$class".into(), c_color);
    gray_color.insert("NSCustomColorSpace".into(), gray_space_uid);
    gray_color.insert("NSComponents".into(), Plist::Data(b"0.5 1".to_vec()));
    let gray_color_uid = push(Plist::Dictionary(gray_color));

    let mut set1 = Dictionary::new();
    set1.insert("$class".into(), c_dict);
    set1.insert(
        "NS.keys".into(),
        Plist::Array(vec![Plist::String("NSColor".into())]),
    );
    set1.insert("NS.objects".into(), Plist::Array(vec![gray_color_uid]));
    let set1_uid = push(Plist::Dictionary(set1));

    let mut sets = Dictionary::new();
    sets.insert("$class".into(), c_arr);
    sets.insert("NS.objects".into(), Plist::Array(vec![set0_uid, set1_uid]));
    let sets_uid = push(Plist::Dictionary(sets));

    // NSAttributeInfo splits RIGHT INSIDE `\r\n`: run0 len=6 (0..6), run1 len=6 (6..12)
    let mut info = Dictionary::new();
    info.insert("$class".into(), c_data);
    info.insert("NS.data".into(), Plist::Data(vec![6, 0, 6, 1]));
    let info_uid = push(Plist::Dictionary(info));

    let mut root = Dictionary::new();
    root.insert("$class".into(), c_attr_str);
    root.insert("NSString".into(), str_uid);
    root.insert("NSAttributes".into(), sets_uid);
    root.insert("NSAttributeInfo".into(), info_uid);
    let root_uid = objects.len() as u64;
    objects.push(Plist::Dictionary(root));

    let bplist = keyed_archive_bytes(objects, root_uid);
    let layer = json!({
        "_class": "text",
        "do_objectID": "ARCH-TXT",
        "name": "Archived",
        "frame": {"x": 0, "y": 0, "width": 200, "height": 60},
        "attributedString": {
            "archivedAttributedString": {
                "_archive": STANDARD.encode(&bplist)
            }
        }
    });
    let bytes = sketch_archive(default_doc(1), vec![layer], &[]);
    let report = import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();
    let node = &report.document.nodes["ARCH-TXT"];
    assert_eq!(node.text, "Line1\r\nLine2");
    assert_eq!(node.text_runs.len(), 2);
    assert_eq!((node.text_runs[0].start, node.text_runs[0].end), (0, 7));
    assert_eq!((node.text_runs[1].start, node.text_runs[1].end), (7, 12));
    assert!(
        node.text_runs[0]
            .color
            .as_deref()
            .is_some_and(|c| c.starts_with("color(display-p3 "))
    );
    assert!(node.text_runs[1].color.is_some());
    assert!(!node.fills.is_empty());
    assert_eq!(
        node.text_runs[0].text_case,
        Some(futureox_design_kernel::font::TextCase::Upper)
    );
    let ts = node.text_style.as_ref().unwrap();
    assert!((ts.line_height - 1.75).abs() < 1e-9);
    assert!(!ts.line_height_auto);
}

#[test]
fn issue_2824_modern_json_line_height_multiple_unsorted_runs_encoded_attrs_and_shared_text_styles()
{
    let doc = json!({
        "_class": "document",
        "do_objectID": "DOC-TXT",
        "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/PAGE-1"}],
        "layerTextStyles": {
            "_class": "sharedTextStyleContainer",
            "objects": [{
                "_class": "sharedStyle",
                "do_objectID": "TS-FULL",
                "name": "FullTextStyle",
                "value": {
                    "_class": "style",
                    "textStyle": {
                        "_class": "textStyle",
                        "verticalAlignment": 1,
                        "encodedAttributes": {
                            "MSAttributedStringFontAttribute": {"attributes": {"name": "Helvetica", "size": 18}},
                            "MSAttributedStringColorAttribute": {"red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0},
                            "underlineStyle": 1,
                            "strikethroughStyle": 1,
                            "MSAttributedStringTextTransformAttribute": 1,
                            "paragraphStyle": {
                                "alignment": 2,
                                "minimumLineHeight": 0,
                                "maximumLineHeight": 0,
                                "lineHeightMultiple": 1.6
                            }
                        }
                    }
                }
            }]
        }
    });
    let layers = vec![
        // 1. Unsorted runs (`[6..11]` before `[0..6]`) + `lineHeightMultiple: 1.8`
        json!({
            "_class": "text",
            "do_objectID": "UNSORTED",
            "name": "Unsorted",
            "frame": {"x": 0, "y": 0, "width": 200, "height": 40},
            "attributedString": {
                "string": "Hello World",
                "attributes": [
                    {
                        "location": 6, "length": 5,
                        "attributes": {
                            "MSAttributedStringFontAttribute": {"attributes": {"name": "Helvetica", "size": 14}},
                            "MSAttributedStringColorAttribute": {"red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}
                        }
                    },
                    {
                        "location": 0, "length": 6,
                        "attributes": {
                            "MSAttributedStringFontAttribute": {"attributes": {"name": "Helvetica", "size": 20}},
                            "MSAttributedStringColorAttribute": {"red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0},
                            "paragraphStyle": {"minimumLineHeight": 0, "lineHeightMultiple": 1.8}
                        }
                    }
                ]
            }
        }),
        // 2. Empty `attributes: []` falling back to `style.textStyle.encodedAttributes`
        json!({
            "_class": "text",
            "do_objectID": "ENCODED-ONLY",
            "name": "EncodedOnly",
            "frame": {"x": 0, "y": 50, "width": 200, "height": 40},
            "attributedString": {"string": "Fallback", "attributes": []},
            "style": {
                "textStyle": {
                    "_class": "textStyle",
                    "verticalAlignment": 2,
                    "encodedAttributes": {
                        "MSAttributedStringFontAttribute": {"attributes": {"name": "Helvetica", "size": 16}},
                        "MSAttributedStringColorAttribute": {"red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0},
                        "kerning": 2.5,
                        "MSAttributedStringTextTransformAttribute": 2,
                        "paragraphStyle": {
                            "alignment": 2,
                            "lineHeightMultiple": 1.9
                        }
                    }
                }
            }
        }),
    ];
    let bytes = sketch_archive(doc, layers, &[]);
    let report = import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();

    // Unsorted runs preserved BOTH runs in sorted order and picked run 0 defaults + lineHeightMultiple!
    let unsorted = &report.document.nodes["UNSORTED"];
    assert_eq!(unsorted.text_runs.len(), 2);
    assert_eq!(
        (unsorted.text_runs[0].start, unsorted.text_runs[0].end),
        (0, 6)
    );
    assert_eq!(
        (unsorted.text_runs[1].start, unsorted.text_runs[1].end),
        (6, 11)
    );
    assert_eq!(unsorted.text_runs[0].color.as_deref(), Some("#ff0000"));
    assert_eq!(unsorted.text_runs[1].color.as_deref(), Some("#0000ff"));
    let u_style = unsorted.text_style.as_ref().unwrap();
    assert!((u_style.line_height - 1.8).abs() < 1e-9);
    assert!(!u_style.line_height_auto);

    // encodedAttributes fallback preserved color, center align, lineHeightMultiple, kerning, verticalAlign, textCase!
    let encoded = &report.document.nodes["ENCODED-ONLY"];
    assert_eq!(encoded.fills.len(), 1);
    assert_eq!(encoded.fills[0].color, "#00ff00");
    let e_style = encoded.text_style.as_ref().unwrap();
    assert_eq!(e_style.align, "center");
    assert_eq!(e_style.vertical_align, "bottom");
    assert!((e_style.line_height - 1.9).abs() < 1e-9);
    assert!(!e_style.line_height_auto);
    assert!((e_style.letter_spacing - 2.5).abs() < 1e-9);
    assert_eq!(
        e_style.text_case,
        futureox_design_kernel::font::TextCase::Lower
    );

    // Shared text style preserved all 5 missing attributes!
    let shared_ts = &report.document.design_system.as_ref().unwrap().styles["TS-FULL"];
    assert_eq!(shared_ts.value["underline"], json!(true));
    assert_eq!(shared_ts.value["strikethrough"], json!(true));
    assert_eq!(shared_ts.value["textCase"], json!("upper"));
    assert_eq!(shared_ts.value["verticalAlign"], json!("center"));
    assert!((shared_ts.value["lineHeight"].as_f64().unwrap() - 1.6).abs() < 1e-9);
    assert_eq!(shared_ts.value["lineHeightAuto"], json!(false));

    // Verify shared text style round-trips through export cleanly.
    let exported = export_sketch(&report.document).unwrap();
    let reopened = import_sketch_report(&exported).unwrap().document;
    reopened.validate().unwrap();
    let rt_ts = &reopened.design_system.as_ref().unwrap().styles["TS-FULL"];
    assert_eq!(rt_ts.value["underline"], json!(true));
    assert_eq!(rt_ts.value["strikethrough"], json!(true));
    assert_eq!(rt_ts.value["textCase"], json!("upper"));
    assert_eq!(rt_ts.value["verticalAlign"], json!("center"));
}

fn open_union_document(with_stroke: bool, operation: i64) -> Document {
    open_union_fixture(with_stroke, operation, false, 1)
}

fn open_union_fixture(with_stroke: bool, operation: i64, repeated: bool, rule: i64) -> Document {
    let open_triangle = |id: &str, x: f64| {
        json!({
            "_class": "shapePath", "do_objectID": id, "name": id, "isVisible": true,
            "booleanOperation": operation,
            "frame": {"_class": "rect", "x": x, "y": 0, "width": 50, "height": 100},
            "isClosed": false,
            "points": [
                {"_class": "curvePoint", "point": "{0, 0}", "curveMode": 1},
                {"_class": "curvePoint", "point": "{1, 0}", "curveMode": 1},
                {"_class": "curvePoint", "point": "{0, 1}", "curveMode": 1}
            ],
            "style": {"fills": []}
        })
    };
    let borders = if with_stroke {
        json!([{
            "_class": "border", "isEnabled": true, "thickness": 1, "position": 0,
            "color": {"_class": "color", "red": 0, "green": 0, "blue": 0, "alpha": 1}
        }])
    } else {
        json!([])
    };
    let mut group = json!({
        "_class": "shapeGroup", "do_objectID": "union", "name": "open-union", "isVisible": true,
        "booleanOperation": -1,
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
        "layers": [open_triangle("left", 0.0), open_triangle("right", 50.0)],
        "style": { "windingRule": rule,
            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                "color": {"_class": "color", "red": 0, "green": 0.2, "blue": 1, "alpha": 1}}],
            "borders": borders
        }
    });
    if repeated {
        for child in group["layers"].as_array_mut().unwrap() {
            let points = child["points"].as_array_mut().unwrap();
            points.push(points[0].clone());
        }
    }
    let board = json!({
        "_class": "artboard", "do_objectID": "board", "name": "open-union", "isVisible": true,
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
        "layers": [group],
        "style": {"fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
            "color": {"_class": "color", "red": 36.0 / 255.0, "green": 86.0 / 255.0, "blue": 230.0 / 255.0, "alpha": 1}}]}
    });
    import_sketch_report(&sketch_archive(default_doc(1), vec![board], &[]))
        .unwrap()
        .document
}

#[test]
fn issue_2430_union_closes_open_shape_paths_for_fill() {
    for operation in [-1, 0] {
        let actual = render_rgba(&open_union_document(false, operation), 100, 100);
        for (x, y) in [(25, 10), (75, 10)] {
            assert_eq!(
                rgba_at(&actual, 100, x, y),
                [0, 51, 255, 255],
                "native open-union fill at ({x},{y})"
            );
        }
        for (x, y) in [(25, 90), (75, 90)] {
            assert_eq!(
                rgba_at(&actual, 100, x, y),
                [36, 86, 230, 255],
                "uncovered board at ({x},{y})"
            );
        }
    }
}

#[test]
fn union_open_strokes_remain_open_when_parent_has_stroke() {
    for operation in [-1, 0] {
        let mut doc = open_union_document(true, operation);
        futureox_design_kernel::curve_boolean::resolve(&mut doc).unwrap();
        let (fill, stroke) = doc.nodes["union"].paths().unwrap();
        assert!(
            !fill.commands.is_empty(),
            "open operands must contribute fill"
        );
        assert!(
            stroke
                .commands
                .chunk_by(|_, next| !matches!(next, futureox_design_kernel::path::Command::Move(_)))
                .any(|contour| !matches!(
                    contour.last(),
                    Some(futureox_design_kernel::path::Command::Close)
                ))
        );
    }
}

#[test]
fn open_union_fill_is_contributed_once_even_with_a_repeated_anchor() {
    for operation in [-1, 0] {
        for rule in [0, 1] {
            for border in [false, true] {
                for repeated in [false, true] {
                    let d = open_union_fixture(border, operation, repeated, rule);
                    let pixels = render_rgba(&d, 100, 100);
                    for x in [25, 75] {
                        assert_eq!(
                            rgba_at(&pixels, 100, x, 10),
                            [0, 51, 255, 255],
                            "op={operation} rule={rule} stroke={border} repeated={repeated}"
                        );
                        assert_eq!(rgba_at(&pixels, 100, x, 90), [36, 86, 230, 255]);
                    }
                }
            }
        }
    }
}
