//! Regression coverage for issues #4686, #4689, #4690, and #4691:
//! - #4686: Sketch non-square diagonal linear gradient pixel-space orthogonality (sRGB & Display P3)
//! - #4689: Sketch `automaticallyDrawOnUnderlyingPath` path text import, render & roundtrip export
//! - #4690: Sketch single-handle Bezier segment quadratic evaluation & lossless roundtrip
//! - #4691: Sketch missing / corrupt bitmap & image fill assets emit explicit warnings (never silent)

use futureox_design_kernel::{
    Engine, RenderOptions, View,
    fidelity::RasterProfile,
    interop::{export_sketch, import_sketch_report, read_zip_public},
    math::Point,
    path::Command,
    scene::{Document, Edge, Network, Vertex},
    vector_geometry::VectorGeometry,
};
use serde_json::{Value, json};
use std::io::Write;

const FONT: &[u8] =
    include_bytes!("../../../../frontend/design-client/public/fonts/NotoSansSC.ttf");

fn sketch_zip(color_space: u64, layers: Vec<Value>, extra: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, bytes) in [
        (
            "meta.json".to_owned(),
            serde_json::to_vec(&json!({"appVersion":"2026.4.2"})).unwrap(),
        ),
        (
            "document.json".to_owned(),
            serde_json::to_vec(
                &json!({"_class":"document","colorSpace":color_space,"pages":[{"_ref":"pages/p"}]}),
            )
            .unwrap(),
        ),
        (
            "pages/p.json".to_owned(),
            serde_json::to_vec(
                &json!({"_class":"page","do_objectID":"p","name":"Page 1","layers":layers}),
            )
            .unwrap(),
        ),
    ]
    .into_iter()
    .chain(extra.iter().map(|(k, v)| ((*k).to_owned(), v.clone())))
    {
        zip.start_file(name, options).unwrap();
        zip.write_all(&bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn render_doc(doc: &Document, width: u32, height: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_font(FONT).unwrap();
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
            transparent: false,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap()
}

fn px(buf: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * width + x) * 4) as usize;
    [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
}

fn page_json(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let (_, data) = files
        .iter()
        .find(|(k, _)| k.starts_with("pages/") && k.ends_with(".json"))
        .unwrap();
    serde_json::from_slice(data).unwrap()
}

#[test]
fn issue_4686_non_square_diagonal_linear_gradient_srgb_and_p3_pixel_orthogonal() {
    for color_space in [1u64, 2u64] {
        let gradient = json!({
            "_class": "gradient",
            "gradientType": 0,
            "from": "{0, 0}",
            "to": "{1, 1}",
            "elipseLength": 0,
            "stops": [
                {"_class": "gradientStop", "position": 0.0, "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}},
                {"_class": "gradientStop", "position": 0.5, "color": {"_class": "color", "red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}},
                {"_class": "gradientStop", "position": 1.0, "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}}
            ]
        });
        let rect = json!({
            "_class": "rectangle",
            "do_objectID": "wide-grad",
            "name": "WideGrad",
            "frame": {"x": 0, "y": 0, "width": 300, "height": 100},
            "style": {
                "contextSettings": {"opacity": 1, "blendMode": 0},
                "fills": [{"_class": "fill", "isEnabled": true, "fillType": 1, "gradient": gradient}]
            }
        });
        let bytes = sketch_zip(color_space, vec![rect], &[]);
        let report = import_sketch_report(&bytes).unwrap();
        let transform = report.document.nodes["wide-grad"].fills[0]
            .transform
            .expect("linear gradient transform");

        // Verify normalized endpoints and pixel-space orthogonality.
        let from_pt = transform.point(Point::new(0., 0.5));
        let to_pt = transform.point(Point::new(1., 0.5));
        assert!((from_pt.x - 0.).abs() < 1e-10 && (from_pt.y - 0.).abs() < 1e-10);
        assert!((to_pt.x - 1.).abs() < 1e-10 && (to_pt.y - 1.).abs() < 1e-10);
        let iso = transform.point(Point::new(0., 1.)) - transform.point(Point::new(0., 0.));
        let dot_px = (300. * 1.) * (iso.x * 300.) + (100. * 1.) * (iso.y * 100.);
        assert!(
            dot_px.abs() < 1e-8,
            "iso-line not orthogonal in pixels: dot={dot_px}"
        );

        // On 300x100 with from=(0,0) -> to=(300,100):
        // top-right (299,0) has t ≈ 0.90 (strongly blue, NOT t=0.5 green!),
        // bottom-left (0,99) has t ≈ 0.10 (strongly red, NOT t=0.5 green!),
        // center (150,50) has t = 0.50 (green).
        let rendered = render_doc(&report.document, 300, 100);
        let top_right = px(&rendered, 300, 299, 0);
        let bottom_left = px(&rendered, 300, 0, 99);
        let center = px(&rendered, 300, 150, 50);
        assert!(
            top_right[2] > 180 && top_right[1] < 80,
            "cs={color_space} top-right should be ~90% blue, got {top_right:?}"
        );
        assert!(
            bottom_left[0] > 180 && bottom_left[1] < 80,
            "cs={color_space} bottom-left should be ~90% red, got {bottom_left:?}"
        );
        assert!(
            center[1] > 200 && center[0] < 30 && center[2] < 30,
            "cs={color_space} center should be green, got {center:?}"
        );

        // Unedited roundtrip preserves source gradient and exact pixels.
        let exported = export_sketch(&report.document).unwrap();
        let reopened = import_sketch_report(&exported).unwrap();
        assert_eq!(render_doc(&reopened.document, 300, 100), rendered);

        // Edited gradient (bypassing source receipt) recovers exact pixel-orthogonal from/to.
        let mut edited = report.document.clone();
        edited.nodes.get_mut("wide-grad").unwrap().fills[0].stops[1].offset = 0.5001;
        let edited_export = export_sketch(&edited).unwrap();
        let page = page_json(&edited_export);
        let g = &page["layers"][0]["style"]["fills"][0]["gradient"];
        let parse_pt = |raw: &Value| -> [f64; 2] {
            let inner = raw.as_str().unwrap().trim_matches(|c| c == '{' || c == '}');
            let mut parts = inner.split(',').map(|s| s.trim().parse::<f64>().unwrap());
            [parts.next().unwrap(), parts.next().unwrap()]
        };
        let from_out = parse_pt(&g["from"]);
        let to_out = parse_pt(&g["to"]);
        assert!(
            from_out[0].abs() < 1e-12 && from_out[1].abs() < 1e-12,
            "from={from_out:?}"
        );
        assert!(
            (to_out[0] - 1.).abs() < 1e-12 && (to_out[1] - 1.).abs() < 1e-12,
            "to={to_out:?}"
        );
        let edited_reopen = import_sketch_report(&edited_export).unwrap();
        assert_eq!(
            render_doc(&edited_reopen.document, 300, 100),
            render_doc(&edited, 300, 100)
        );
    }

    // Degenerate zero-height layer must stay finite and never fail admission.
    let degen = json!({
        "_class": "shapePath",
        "do_objectID": "degen-grad",
        "frame": {"x": 0, "y": 0, "width": 100, "height": 0},
        "isClosed": false,
        "points": [{"point": "{0, 0}"}, {"point": "{1, 0}"}],
        "style": {
            "fills": [{
                "_class": "fill", "isEnabled": true, "fillType": 1,
                "gradient": {
                    "_class": "gradient", "gradientType": 0, "from": "{0, 0}", "to": "{1, 1}",
                    "stops": [
                        {"position": 0, "color": {"red": 1, "green": 0, "blue": 0, "alpha": 1}},
                        {"position": 1, "color": {"red": 0, "green": 0, "blue": 1, "alpha": 1}}
                    ]
                }
            }]
        }
    });
    let report = import_sketch_report(&sketch_zip(1, vec![degen], &[])).unwrap();
    report.document.validate().unwrap();
}

#[test]
fn issue_4689_sketch_path_text_oval_and_arc_import_render_and_roundtrip() {
    let artboard = json!({
        "_class": "artboard",
        "do_objectID": "AB-PATH-TEXT",
        "name": "Text_OnPath_Arc",
        "frame": {"x": 0, "y": 0, "width": 260, "height": 240},
        "hasBackgroundColor": true,
        "backgroundColor": {"red": 1, "green": 1, "blue": 1, "alpha": 1},
        "layers": [
            {
                "_class": "oval",
                "do_objectID": "CIRCLE-1",
                "name": "CirclePath",
                "frame": {"x": 50, "y": 60, "width": 160, "height": 160},
                "style": {
                    "fills": [],
                    "borders": [{"_class": "border", "isEnabled": true, "fillType": 0, "thickness": 1, "position": 0,
                        "color": {"red": 0.8, "green": 0.8, "blue": 0.8, "alpha": 1}}]
                }
            },
            {
                "_class": "text",
                "do_objectID": "TEXT-ON-CIRCLE",
                "name": "CurvedTitle",
                "frame": {"x": 50, "y": 40, "width": 160, "height": 24},
                "automaticallyDrawOnUnderlyingPath": true,
                "textBehaviour": 0,
                "attributedString": {
                    "_class": "attributedString",
                    "string": "CURVED ON PATH",
                    "attributes": [{
                        "_class": "stringAttribute",
                        "location": 0,
                        "length": 14,
                        "attributes": {
                            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica", "size": 18}},
                            "MSAttributedStringColorAttribute": {"_class": "color", "red": 1, "green": 0, "blue": 0, "alpha": 1}
                        }
                    }]
                }
            },
            {
                "_class": "shapePath",
                "do_objectID": "OPEN-ARC",
                "name": "OpenArc",
                "isClosed": false,
                "frame": {"x": 20, "y": 170, "width": 220, "height": 50},
                "points": [
                    {"point": "{0, 1}", "hasCurveFrom": true, "curveFrom": "{0.3, 0}", "hasCurveTo": false, "curveTo": "{0, 1}", "curveMode": 4},
                    {"point": "{1, 1}", "hasCurveFrom": false, "curveFrom": "{1, 1}", "hasCurveTo": true, "curveTo": "{0.7, 0}", "curveMode": 4}
                ]
            },
            {
                "_class": "text",
                "do_objectID": "TEXT-ON-ARC",
                "name": "ArcLabel",
                "frame": {"x": 20, "y": 170, "width": 220, "height": 24},
                "automaticallyDrawOnUnderlyingPath": true,
                "textBehaviour": 0,
                "attributedString": {
                    "_class": "attributedString",
                    "string": "ARC",
                    "attributes": [{
                        "_class": "stringAttribute",
                        "location": 0,
                        "length": 3,
                        "attributes": {
                            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica", "size": 16}},
                            "MSAttributedStringColorAttribute": {"_class": "color", "red": 0, "green": 0, "blue": 1, "alpha": 1}
                        }
                    }]
                }
            },
            {
                "_class": "text",
                "do_objectID": "TEXT-PLAIN",
                "name": "PlainText",
                "frame": {"x": 10, "y": 4, "width": 80, "height": 20},
                "automaticallyDrawOnUnderlyingPath": false,
                "textBehaviour": 0,
                "attributedString": {
                    "_class": "attributedString",
                    "string": "FLAT",
                    "attributes": [{
                        "_class": "stringAttribute",
                        "location": 0,
                        "length": 4,
                        "attributes": {
                            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica", "size": 12}},
                            "MSAttributedStringColorAttribute": {"_class": "color", "red": 0, "green": 0.5, "blue": 0, "alpha": 1}
                        }
                    }]
                }
            }
        ]
    });
    let bytes = sketch_zip(1, vec![artboard], &[]);
    let report = import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();
    assert!(report.document.schema_version >= 10);
    assert!(report.document.nodes["TEXT-ON-CIRCLE"].text_path.is_some());
    assert!(report.document.nodes["TEXT-ON-ARC"].text_path.is_some());
    assert!(report.document.nodes["TEXT-PLAIN"].text_path.is_none());

    // Render and confirm red glyphs curve vertically across the circle arc
    // (spanning > 25px vertically, unlike a flat 18px line at y=40..64).
    let rendered = render_doc(&report.document, 260, 240);
    let mut red_ys = Vec::new();
    for y in 0..240u32 {
        for x in 0..260u32 {
            let p = px(&rendered, 260, x, y);
            if p[0] > 180 && p[1] < 80 && p[2] < 80 {
                red_ys.push(y);
            }
        }
    }
    assert!(!red_ys.is_empty(), "expected visible red curved glyphs");
    let y_span = *red_ys.iter().max().unwrap() - *red_ys.iter().min().unwrap();
    assert!(
        y_span > 30,
        "curved text on 160px circle must span vertically beyond a flat line, got y_span={y_span}"
    );

    // Export back to .sketch: automaticallyDrawOnUnderlyingPath must stay true for both
    // path-text layers and false for plain text, and reopen must preserve exact pixels.
    let exported = export_sketch(&report.document).unwrap();
    let exported_page = page_json(&exported);
    let layers = exported_page["layers"][0]["layers"].as_array().unwrap();
    assert_eq!(layers[1]["automaticallyDrawOnUnderlyingPath"], json!(true));
    assert_eq!(layers[3]["automaticallyDrawOnUnderlyingPath"], json!(true));
    assert_eq!(layers[4]["automaticallyDrawOnUnderlyingPath"], json!(false));

    let reopened = import_sketch_report(&exported).unwrap();
    assert!(
        reopened.document.nodes["TEXT-ON-CIRCLE"]
            .text_path
            .is_some()
    );
    assert!(reopened.document.nodes["TEXT-ON-ARC"].text_path.is_some());
    assert_eq!(render_doc(&reopened.document, 260, 240), rendered);

    // Detaching text_path in Futureox must export automaticallyDrawOnUnderlyingPath: false.
    let mut detached = report.document.clone();
    detached.nodes.get_mut("TEXT-ON-CIRCLE").unwrap().text_path = None;
    let detached_page = page_json(&export_sketch(&detached).unwrap());
    assert_eq!(
        detached_page["layers"][0]["layers"][1]["automaticallyDrawOnUnderlyingPath"],
        json!(false)
    );
}

#[test]
fn issue_4690_single_handle_sketch_bezier_evaluates_as_quadratic_and_roundtrips_losslessly() {
    // Vec_4CurveModes: Straight -> Mirrored -> Disconnected -> Asymmetric -> Straight.
    // Edges 0 (Straight->Mirrored: c1=None, c2=Some) and 3 (Asymmetric->Straight: c1=Some, c2=None)
    // are single-handle Sketch segments that must evaluate as quadratic Bezier Q(P0, H, P1).
    let points = json!([
        {"_class":"curvePoint","point":"{0, 0}","curveFrom":"{0, 0}","curveTo":"{0, 0}","hasCurveFrom":false,"hasCurveTo":false,"curveMode":1,"cornerRadius":0},
        {"_class":"curvePoint","point":"{1, 0}","curveFrom":"{1, 0.3}","curveTo":"{0.5, 0.8}","hasCurveFrom":true,"hasCurveTo":true,"curveMode":2,"cornerRadius":0},
        {"_class":"curvePoint","point":"{1, 1}","curveFrom":"{0.7, 1}","curveTo":"{1, 0.7}","hasCurveFrom":true,"hasCurveTo":true,"curveMode":4,"cornerRadius":0},
        {"_class":"curvePoint","point":"{0, 1}","curveFrom":"{0.2, 0.3}","curveTo":"{0.3, 1}","hasCurveFrom":true,"hasCurveTo":true,"curveMode":3,"cornerRadius":0}
    ]);
    let layer = json!({
        "_class": "shapePath",
        "do_objectID": "VEC-4MODES",
        "name": "Vec_4CurveModes",
        "isClosed": true,
        "frame": {"x": 20, "y": 20, "width": 120, "height": 120},
        "points": points,
        "style": {
            "fills": [],
            "borders": [{"_class": "border", "isEnabled": true, "fillType": 0, "thickness": 6, "position": 0,
                "color": {"red": 0.06, "green": 0.09, "blue": 0.16, "alpha": 1}}]
        }
    });
    let bytes = sketch_zip(1, vec![layer], &[]);
    let report = import_sketch_report(&bytes).unwrap();
    let node = &report.document.nodes["VEC-4MODES"];
    let net = node.network.as_ref().unwrap();
    assert!(net.edges[0].c1.is_none() && net.edges[0].c2.is_some());
    assert!(net.edges[3].c1.is_some() && net.edges[3].c2.is_none());

    // Expected degree-elevated cubic controls for Edge 0: P0=(0,0), H=(60,96), P1=(120,0).
    let expected_c1 = Point::new(40., 64.);
    let expected_c2 = Point::new(80., 64.);
    let (fill, _) = node.paths().unwrap();
    let ordered = VectorGeometry::ordered_network(net, true)
        .unwrap()
        .paths()
        .unwrap()
        .0;
    for path in [&fill, &ordered] {
        match &path.commands[1] {
            Command::Cubic(c1, c2, end) => {
                assert!((*c1 - expected_c1).length() < 1e-9, "c1={c1:?}");
                assert!((*c2 - expected_c2).length() < 1e-9, "c2={c2:?}");
                assert!((*end - Point::new(120., 0.)).length() < 1e-9);
            }
            other => panic!("expected degree-elevated cubic, got {other:?}"),
        }
    }

    // Rendered pixels must match an explicit quadratic reference path byte-for-byte.
    let mut reference = report.document.clone();
    let ref_node = reference.nodes.get_mut("VEC-4MODES").unwrap();
    let mut ref_net = (**ref_node.network.as_ref().unwrap()).clone();
    // Explicitly elevate both single-handle edges to their two-handle cubic equivalents.
    ref_net.edges[0].c1 = Some(expected_c1);
    ref_net.edges[0].c2 = Some(expected_c2);
    let p3 = Point::new(0., 120.);
    let h3 = Point::new(24., 36.);
    let p0 = Point::new(0., 0.);
    ref_net.edges[3].c1 = Some(p3.lerp(h3, 2. / 3.));
    ref_net.edges[3].c2 = Some(p0.lerp(h3, 2. / 3.));
    ref_node.network = Some(ref_net.into());
    assert_eq!(
        render_doc(&report.document, 160, 160),
        render_doc(&reference, 160, 160)
    );

    // Roundtrip export back to .sketch preserves exact single-handle flags & handles.
    let exported = export_sketch(&report.document).unwrap();
    let reopened = import_sketch_report(&exported).unwrap();
    assert_eq!(reopened.document.nodes["VEC-4MODES"].network, node.network);

    // Control: Figma two-handle degenerate cubic (c1=Some(P0), c2=Some(H)) stays degenerate cubic!
    let figma_net = Network {
        filled_faces: None,
        curve_modes: None,
        vertices: vec![
            Vertex {
                id: "v0".into(),
                x: 0.,
                y: 0.,
            },
            Vertex {
                id: "v1".into(),
                x: 120.,
                y: 0.,
            },
        ],
        edges: vec![Edge {
            id: "e0".into(),
            from: "v0".into(),
            to: "v1".into(),
            c1: Some(Point::new(0., 0.)),
            c2: Some(Point::new(60., 96.)),
        }],
        fill_rule: "evenodd".into(),
    };
    let (_, figma_stroke) = figma_net.paths().unwrap();
    assert_eq!(
        figma_stroke.commands[1],
        Command::Cubic(
            Point::new(0., 0.),
            Point::new(60., 96.),
            Point::new(120., 0.)
        )
    );
}

#[test]
fn issue_4691_missing_and_corrupt_sketch_image_assets_emit_explicit_warnings() {
    // 1. Bitmap referencing missing archive asset must NOT return empty warnings.
    let bad_bitmap = json!({
        "_class": "bitmap",
        "do_objectID": "BAD-IMG",
        "name": "PrivateBadImgName",
        "frame": {"x": 0, "y": 0, "width": 64, "height": 64},
        "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/does_not_exist.png"}
    });
    let report = import_sketch_report(&sketch_zip(1, vec![bad_bitmap], &[])).unwrap();
    report.document.validate().unwrap();
    assert!(
        !report.warnings.is_empty(),
        "missing bitmap image asset must emit an explicit warning, never empty warnings"
    );
    assert!(
        report
            .warnings
            .iter()
            .any(|w| w.contains("missing embedded image asset")),
        "unexpected warnings: {:?}",
        report.warnings
    );
    // Diagnostics must remain content-free (no private layer names or file paths).
    assert!(
        report
            .warnings
            .iter()
            .all(|w| !w.contains("PrivateBadImgName") && !w.contains("does_not_exist"))
    );
    let lossy = report
        .document
        .design_system
        .as_ref()
        .unwrap()
        .sketch_containers["nodeMetadata"]["BAD-IMG"]["bindings"]["sketchImportLossy"]
        .as_str()
        .unwrap();
    assert!(lossy.contains("bitmap-image-asset-missing"), "{lossy}");

    // 2. Enabled image fill referencing missing archive asset must also emit warning.
    let bad_fill = json!({
        "_class": "rectangle",
        "do_objectID": "BAD-FILL",
        "name": "BadFill",
        "frame": {"x": 0, "y": 0, "width": 64, "height": 64},
        "style": {
            "fills": [{
                "_class": "fill",
                "isEnabled": true,
                "fillType": 4,
                "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/missing_fill.png"}
            }]
        }
    });
    let fill_report = import_sketch_report(&sketch_zip(1, vec![bad_fill], &[])).unwrap();
    assert!(
        fill_report
            .warnings
            .iter()
            .any(|w| w.contains("missing embedded image asset")),
        "missing image fill must emit warning, got {:?}",
        fill_report.warnings
    );

    // 3. Corrupt/unreadable non-image bytes must be rejected instead of emitting an invalid data URI.
    let corrupt_bitmap = json!({
        "_class": "bitmap",
        "do_objectID": "CORRUPT-IMG",
        "name": "CorruptImg",
        "frame": {"x": 0, "y": 0, "width": 64, "height": 64},
        "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/broken.png"}
    });
    let corrupt_report = import_sketch_report(&sketch_zip(
        1,
        vec![corrupt_bitmap],
        &[("images/broken.png", b"NOT_A_VALID_IMAGE_PAYLOAD".to_vec())],
    ))
    .unwrap();
    assert!(
        corrupt_report.document.nodes["CORRUPT-IMG"]
            .fills
            .is_empty()
    );
    assert!(
        corrupt_report
            .warnings
            .iter()
            .any(|w| w.contains("unsupported embedded image asset")),
        "corrupt PNG must emit explicit warning, got {:?}",
        corrupt_report.warnings
    );

    // 4. Control: valid PNG bitmap imports cleanly with zero missing/unsupported image warnings.
    let mut png = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(2, 2, image::Rgba([0, 200, 0, 255]))
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let ok_bitmap = json!({
        "_class": "bitmap",
        "do_objectID": "OK-IMG",
        "name": "OkImg",
        "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
        "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/ok.png"}
    });
    let ok_report = import_sketch_report(&sketch_zip(
        1,
        vec![ok_bitmap],
        &[("images/ok.png", png.into_inner())],
    ))
    .unwrap();
    assert_eq!(ok_report.document.nodes["OK-IMG"].fills.len(), 1);
    assert!(
        ok_report.warnings.is_empty(),
        "valid bitmap should emit no warnings, got {:?}",
        ok_report.warnings
    );
}
