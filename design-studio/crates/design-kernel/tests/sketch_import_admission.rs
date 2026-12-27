use futureox_design_kernel::interop::{self, MAX_IMPORT_WARNINGS};
use serde_json::{Value, json};
use std::io::Write;

fn render(document: &futureox_design_kernel::scene::Document, width: u32, height: u32) -> Vec<u8> {
    let mut engine = futureox_design_kernel::Engine::new();
    engine
        .load_document(&serde_json::to_string(document).unwrap())
        .unwrap();
    engine
        .render(&futureox_design_kernel::RenderOptions {
            page_id: document.pages[0].id.clone(),
            width,
            height,
            view: futureox_design_kernel::View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: futureox_design_kernel::fidelity::RasterProfile::Analytic,
            interactive_effects: false,
        checkerboard: false,
        })
        .unwrap()
}

fn archive(document: Value, pages: &[(&str, Vec<u8>)]) -> Vec<u8> {
    archive_with_meta(document, pages, json!({"appVersion":"test"}))
}

fn archive_with_meta(document: Value, pages: &[(&str, Vec<u8>)], meta: Value) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, bytes) in [
        (
            "meta.json".to_owned(),
            serde_json::to_vec(&meta).unwrap(),
        ),
        (
            "document.json".to_owned(),
            serde_json::to_vec(&document).unwrap(),
        ),
    ]
    .into_iter()
    .chain(
        pages
            .iter()
            .map(|(id, bytes)| (format!("pages/{id}.json"), bytes.clone())),
    ) {
        zip.start_file(name, options).unwrap();
        zip.write_all(&bytes).unwrap();
    }
    let mut image = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(1, 1, image::Rgba([255, 0, 0, 255]))
        .write_to(&mut image, image::ImageFormat::Png)
        .unwrap();
    zip.start_file("images/pixel.png", options).unwrap();
    zip.write_all(image.get_ref()).unwrap();
    zip.finish().unwrap().into_inner()
}

fn page(id: &str, layers: Vec<Value>) -> Vec<u8> {
    serde_json::to_vec(&json!({"_class":"page","do_objectID":id,"name":id,"layers":layers}))
        .unwrap()
}

#[test]
fn native_page_order_and_missing_parts_are_respected() {
    let bytes = archive(
        json!({"pages":[{"_ref":"pages/z"},{"_ref":"pages/a"}]}),
        &[("a", page("a", vec![])), ("z", page("z", vec![]))],
    );
    let report = interop::import_sketch_report(&bytes).unwrap();
    assert_eq!(
        report
            .document
            .pages
            .iter()
            .map(|p| p.id.as_str())
            .collect::<Vec<_>>(),
        vec!["z", "a"]
    );
    let missing = archive(json!({"pages":[{"_ref":"pages/missing"}]}), &[]);
    assert!(matches!(
        interop::import_sketch_report(&missing),
        Err(interop::Error::MissingPart(_))
    ));
    let malformed = archive(
        json!({"pages":[{"_ref":"pages/a"}]}),
        &[("a", b"broken".to_vec())],
    );
    assert!(matches!(
        interop::import_sketch_report(&malformed),
        Err(interop::Error::MalformedJson(_))
    ));
}

#[test]
fn export_settings_and_unembedded_fonts_are_admitted_with_explicit_substitution() {
    let text = json!({"_class":"text","do_objectID":"t","name":"Text",
        "frame":{"x":0,"y":0,"width":200,"height":40},
        "attributedString":{"string":"Hello","attributes":[{"location":0,"length":5,
            "attributes":{"MSAttributedStringFontAttribute":{"attributes":{"name":"UnembeddedFont","size":20}}}}]},
        "exportOptions":{"exportFormats":[{"fileFormat":"png","scale":2,"name":"@2x"}]}});
    let bytes = archive(
        json!({"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", vec![text]))],
    );
    let source = interop::import_sketch(&bytes).unwrap();
    assert_eq!(
        source.nodes["t"].text_runs[0].font_id.as_deref(),
        Some("UnembeddedFont")
    );
    let report = interop::import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();
    assert!(report.document.schema_version >= 8);
    let node = &report.document.nodes["t"];
    assert_eq!(node.text_runs[0].font_id.as_deref(), Some("default"));
    let metadata = &report
        .document
        .design_system
        .as_ref()
        .unwrap()
        .sketch_containers["nodeMetadata"];
    assert!(
        metadata["t"]["bindings"]["sketchSourceFonts"]
            .as_str()
            .unwrap()
            .contains("UnembeddedFont")
    );
    assert!(node.bindings.is_empty());
    assert!(report.warnings.iter().any(|w| w.contains("default font")));
    let encoded = interop::export_sketch(&report.document).unwrap();
    interop::import_sketch_report(&encoded)
        .unwrap()
        .document
        .validate()
        .unwrap();
}

#[test]
fn warnings_are_deduplicated_and_bounded_for_large_documents() {
    let layers = (0..100)
        .map(|i| {
            // Known fixed sizing is now modeled; exercise an unsupported
            // source extension to keep the warning aggregation contract.
            json!({"_class":"text","do_objectID":format!("h{i}"),"textBehaviour":99,
        "name":format!("Private layer {i}"),"frame":{"x":0,"y":0,"width":20,"height":20}})
        })
        .collect();
    let bytes = archive(
        json!({"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", layers))],
    );
    let report = interop::import_sketch_report(&bytes).unwrap();
    assert!(report.warnings.len() <= MAX_IMPORT_WARNINGS);
    assert_eq!(
        report
            .warnings
            .iter()
            .filter(|w| w.contains("textbehaviour-fixed-size-not-modeled"))
            .count(),
        1
    );
    assert!(report.warnings.iter().all(|w| !w.contains("Private layer")));
    assert_eq!(report.document.nodes.len(), 100);
}

#[test]
fn editable_report_only_emits_canonical_kinds_and_refuses_unmapped_source_layers() {
    let rectangle = json!({"_class":"rectangle","do_objectID":"r",
        "frame":{"x":0,"y":0,"width":20,"height":20}});
    let bitmap = json!({"_class":"bitmap","do_objectID":"b",
        "image":{"_ref":"images/pixel.png"},
        "frame":{"x":20,"y":0,"width":20,"height":20}});
    let bytes = archive(
        json!({"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", vec![rectangle, bitmap]))],
    );
    let report = interop::import_sketch_report(&bytes).unwrap();
    let canonical = [
        "slice",
        "frame",
        "section",
        "group",
        "rectangle",
        "ellipse",
        "polygon",
        "star",
        "line",
        "vector",
        "text",
    ];
    assert!(
        report
            .document
            .nodes
            .values()
            .all(|node| canonical.contains(&node.kind.as_str()))
    );
    assert_eq!(report.document.nodes["r"].kind, "rectangle");
    assert_eq!(report.document.nodes["b"].kind, "rectangle");
    let image = &report.document.nodes["b"].fills[0];
    assert_eq!(image.kind, "image");
    assert!(
        image
            .image
            .as_ref()
            .unwrap()
            .starts_with("data:image/png;base64,")
    );
    let exported = interop::export_sketch(&report.document).unwrap();
    let reopened = interop::import_sketch_report(&exported).unwrap();
    assert_eq!(reopened.document.nodes["r"].kind, "rectangle");
    assert_eq!(reopened.document.nodes.len(), 2);
    assert_eq!(reopened.document.nodes["b"].fills[0].image, image.image);
    let hotspot=archive(json!({"pages":[{"_ref":"pages/p"}]}),&[("p",page("p",vec![json!({"_class":"hotspot","do_objectID":"hotspot","frame":{"x":0,"y":0,"width":20,"height":20}})]))]);
    let admitted=interop::import_sketch_report(&hotspot).unwrap();
    assert_eq!(admitted.document.nodes["hotspot"].kind,"rectangle");
    assert!(admitted.document.nodes["hotspot"].fills.is_empty());
    for class in ["futureUnknownClass"] {
        let layer = json!({"_class":class,"do_objectID":"unsupported-layer",
            "frame":{"x":0,"y":0,"width":20,"height":20}});
        let bytes = archive(
            json!({"pages":[{"_ref":"pages/p"}]}),
            &[("p", page("p", vec![layer]))],
        );
        let error = interop::import_sketch_report(&bytes).err().unwrap();
        assert!(matches!(error, interop::Error::Unsupported(_)));
        assert!(error.to_string().contains("unsupported-layer"));
        assert!(error.to_string().contains("keep the original"));
    }
}

#[test]
fn degenerate_paths_keep_world_geometry_and_source_dimensions() {
    let path = json!({"_class":"shapePath","do_objectID":"line",
        "frame":{"x":12,"y":34,"width":100,"height":0}, "isClosed":false,
        "points":[{"point":"{0, 0}"},{"point":"{1, 0}"}]});
    let bytes = archive(
        json!({"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", vec![path]))],
    );
    let source = interop::import_sketch(&bytes).unwrap();
    let report = interop::import_sketch_report(&bytes).unwrap();
    let before = &source.nodes["line"];
    let after = &report.document.nodes["line"];
    assert_eq!(after.kind, "vector");
    assert_eq!(after.transform, before.transform);
    let mut expected = before.network.as_deref().unwrap().clone();
    for vertex in &mut expected.vertices {
        vertex.x *= before.width;
        vertex.y *= before.height;
    }
    expected.edges.pop();
    assert_eq!(after.network.as_deref(), Some(&expected));
    assert_eq!(after.width, before.width);
    assert!(after.height > 0. && after.height <= 1e-6);
    let metadata = &report
        .document
        .design_system
        .as_ref()
        .unwrap()
        .sketch_containers["nodeMetadata"];
    let original: Value = serde_json::from_str(
        metadata["line"]["bindings"]["sketchSourceZeroExtent"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(original["height"], 0.);
    assert!(
        report
            .warnings
            .iter()
            .any(|w| w.contains("minimum selection box"))
    );
}

#[test]
fn native_rotation_flips_and_open_beziers_share_one_placement_rule() {
    let path = json!({"_class":"shapePath","do_objectID":"curve",
    "frame":{"x":10,"y":20,"width":100,"height":50},
    "rotation":90,"isFlippedHorizontal":true,"isClosed":false,
    "points":[
        {"point":"{0, 0}","curveMode":3,"hasCurveFrom":true,"curveFrom":"{0.25, 0.5}"},
        {"point":"{1, 1}","curveMode":3,"hasCurveTo":true,"curveTo":"{0.75, 0.5}"}
    ]});
    let bytes = archive(
        json!({"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", vec![path]))],
    );
    let report = interop::import_sketch_report(&bytes).unwrap();
    let node = &report.document.nodes["curve"];
    let network = node.network.as_ref().unwrap();
    assert_eq!(network.vertices[1].x, 100.);
    assert_eq!(network.vertices[1].y, 50.);
    assert_eq!(network.edges.len(), 1);
    assert_eq!(
        network.edges[0].c1,
        Some(futureox_design_kernel::math::Point::new(25., 25.))
    );
    assert_eq!(
        network.edges[0].c2,
        Some(futureox_design_kernel::math::Point::new(75., 25.))
    );
    let origin = node
        .transform
        .point(futureox_design_kernel::math::Point::new(0., 0.));
    let center = node
        .transform
        .point(futureox_design_kernel::math::Point::new(50., 25.));
    assert!((origin.x - 85.).abs() < 1e-10 && (origin.y - 95.).abs() < 1e-10);
    assert!((center.x - 60.).abs() < 1e-10 && (center.y - 45.).abs() < 1e-10);
    let reimport =
        interop::import_sketch_report(&interop::export_sketch(&report.document).unwrap()).unwrap();
    let next = &reimport.document.nodes["curve"];
    assert_eq!(node.transform, next.transform);
    assert_eq!(node.network, next.network);
}

#[test]
fn transparent_gradient_stops_render_translucent_pixels_and_export_source_alpha() {
    for color_space in [0, 1] {
    let gradient = json!({"_class":"gradient","gradientType":0,"from":"{0, 0.5}","to":"{1, 0.5}",
    "elipseLength":0,"stops":[
        {"position":0,"color":{"red":0,"green":0,"blue":1,"alpha":0}},
        {"position":1,"color":{"red":0,"green":0,"blue":1,"alpha":0.5}}
    ]});
    let rectangle = json!({"_class":"rectangle","do_objectID":"fade",
        "frame":{"x":0,"y":0,"width":20,"height":10},
        "style":{"contextSettings":{"opacity":1},"fills":[{"isEnabled":true,"fillType":1,"gradient":gradient}]}});
    let bytes = archive(
        json!({"colorSpace":color_space,"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", vec![rectangle]))],
    );
    let report = interop::import_sketch_report(&bytes).unwrap();
    assert!(report.document.color_management.is_none());
    let exported_doc: Value = serde_json::from_slice(
        interop::read_zip_public(&interop::export_sketch(&report.document).unwrap()).unwrap()
            .get("document.json")
            .unwrap(),
    )
    .unwrap();
    assert_eq!(exported_doc["colorSpace"], color_space);
    let paint = &report.document.nodes["fade"].fills[0];
    assert_eq!(paint.kind, "linear");
    assert!(paint.stops[0].color.ends_with("/ 0)"));
    assert!(paint.stops[1].color.ends_with("/ 0.5)"));
    let pixels = render(&report.document, 20, 10);
    let alpha = |x: usize| pixels[(5 * 20 + x) * 4 + 3];
    assert!(alpha(1) < alpha(10) && alpha(10) < alpha(18));
    assert!((60..=75).contains(&alpha(10)));
    assert!(alpha(18) <= 128);
    let exported = interop::export_sketch(&report.document).unwrap();
    let files = interop::read_zip_public(&exported).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    assert_eq!(page["layers"][0]["style"]["fills"][0]["gradient"], gradient);
    let reopened = interop::import_sketch_report(&exported).unwrap();
    assert_eq!(render(&reopened.document, 20, 10), pixels);
    let mut edited = report.document.clone();
    edited.nodes.get_mut("fade").unwrap().fills[0].stops[1].color =
        "color(srgb 0 0 1 / 0.25)".into();
    let edited_export = interop::export_sketch(&edited).unwrap();
    let edited_reopened = interop::import_sketch_report(&edited_export).unwrap();
    assert!(
        edited_reopened.document.nodes["fade"].fills[0].stops[1]
            .color
            .ends_with("/ 0.25)")
    );
    }
}

fn native_rectangle_path(id: &str, x: f64, y: f64, width: f64, height: f64) -> Value {
    json!({"_class":"shapePath","do_objectID":id,"booleanOperation":1,"isClosed":true,
        "frame":{"x":x,"y":y,"width":width,"height":height},
        "points":[{"point":"{0,0}"},{"point":"{1,0}"},{"point":"{1,1}"},{"point":"{0,1}"}],
        "style":{"contextSettings":{"opacity":1},"fills":[{"isEnabled":true,"fillType":0,"color":{"red":0.77,"green":0.77,"blue":0.77,"alpha":1}}]}})
}

#[test]
fn three_native_subtract_rings_use_parent_paint_editable_operands_and_keep_source_operations() {
    let groups = (0..3).map(|index| json!({"_class":"shapeGroup","do_objectID":format!("ring{index}"),
        "booleanOperation":-1,"frame":{"x":index * 30,"y":0,"width":20,"height":20},
        "style":{"contextSettings":{"opacity":1},"fills":[{"isEnabled":true,"fillType":0,"color":{
            "red":if index == 0 {1} else {0},"green":if index == 1 {1} else {0},"blue":if index == 2 {1} else {0},"alpha":1}}]},
        "layers":[native_rectangle_path(&format!("outer{index}"),0.,0.,20.,20.),
            native_rectangle_path(&format!("inner{index}"),5.,5.,10.,10.)]})).collect();
    let bytes = archive(
        json!({"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", groups))],
    );
    let report = interop::import_sketch_report(&bytes).unwrap();
    for index in 0..3 {
        let group = &report.document.nodes[&format!("ring{index}")];
        assert_eq!(group.kind, "vector");
        assert_eq!(
            group.boolean_operation,
            Some(futureox_design_kernel::boolean::Operation::Subtract)
        );
        assert_eq!(
            group.children,
            vec![format!("outer{index}"), format!("inner{index}")]
        );
        assert!(
            report.document.nodes[&format!("outer{index}")]
                .boolean_operation
                .is_none()
        );
    }
    let pixels = render(&report.document, 80, 20);
    for index in 0..3 {
        let at = |x: usize, y: usize| {
            &pixels[(y * 80 + index * 30 + x) * 4..(y * 80 + index * 30 + x) * 4 + 4]
        };
        assert_eq!(at(10, 10)[3], 0, "the inner operand cuts a hole");
        assert_eq!(
            at(2, 10)[index],
            255,
            "the parent supplies its colored paint"
        );
        assert_eq!(at(2, 10)[3], 255);
    }
    let exported = interop::export_sketch(&report.document).unwrap();
    let files = interop::read_zip_public(&exported).unwrap();
    let native: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    for group in native["layers"].as_array().unwrap() {
        assert_eq!(group["_class"], "shapeGroup");
        assert_eq!(group["booleanOperation"], -1);
        assert!(
            group["layers"]
                .as_array()
                .unwrap()
                .iter()
                .all(|child| child["booleanOperation"] == 1)
        );
    }
    let reopened = interop::import_sketch_report(&exported).unwrap();
    assert_eq!(render(&reopened.document, 80, 20), pixels);
}

#[test]
fn mixed_native_boolean_operations_follow_source_order_and_restore_original_operands() {
    let mut last = native_rectangle_path("last", 2., 2., 5., 5.);
    last["booleanOperation"] = json!(0);
    let group = json!({"_class":"shapeGroup","do_objectID":"mixed","booleanOperation":-1,
        "frame":{"x":0,"y":0,"width":20,"height":20},"style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":1,"green":0,"blue":0,"alpha":1}}]},
        "layers":[native_rectangle_path("outer",0.,0.,20.,20.),native_rectangle_path("inner",5.,5.,10.,10.),last]});
    let bytes = archive(
        json!({"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", vec![group]))],
    );
    let doc=interop::import_sketch_report(&bytes).unwrap().document;
    let pixels=render(&doc,20,20);
    assert_eq!(pixels[(10*20+10)*4+3],0,"subtracted centre");
    assert_eq!(pixels[(6*20+6)*4+3],255,"last operand adds its corner back");
    let exported=interop::export_sketch(&doc).unwrap();
    let files=interop::read_zip_public(&exported).unwrap();
    let page:Value=serde_json::from_slice(&files.iter().find(|(name,_)|name.starts_with("pages/")).unwrap().1).unwrap();
    let ops=page["layers"][0]["layers"].as_array().unwrap();
    assert_eq!(ops.len(),3);
    assert_eq!(ops.iter().map(|n|n["booleanOperation"].as_i64().unwrap()).collect::<Vec<_>>(),vec![1,1,0]);
    assert_eq!(render(&interop::import_sketch_report(&exported).unwrap().document,20,20),pixels);
}

#[test]
fn native_intersection_and_difference_render_the_expected_parts_of_overlapping_shapes() {
    // Sketch uses 2 for the shared region and 3 for the parts outside it.
    for (code, expected) in [(2, [0, 255, 0]), (3, [255, 0, 255])] {
        let mut right = native_rectangle_path("right", 10., 0., 20., 20.);
        right["booleanOperation"] = json!(code);
        let group = json!({"_class":"shapeGroup","do_objectID":"boolean","booleanOperation":-1,
            "frame":{"x":0,"y":0,"width":30,"height":20},
            "style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":1,"green":0,"blue":0,"alpha":1}}]},
            "layers":[native_rectangle_path("left",0.,0.,20.,20.),right]});
        let bytes = archive(json!({"pages":[{"_ref":"pages/p"}]}), &[("p", page("p", vec![group]))]);
        let doc = interop::import_sketch_report(&bytes).unwrap().document;
        let check_plot = |doc: &futureox_design_kernel::scene::Document| {
            let pixels = render(doc, 30, 20);
            assert_eq!([5, 15, 25].map(|x| pixels[(10 * 30 + x) * 4 + 3]), expected);
        };
        check_plot(&doc);
        let exported = interop::export_sketch(&doc).unwrap();
        check_plot(&interop::import_sketch_report(&exported).unwrap().document);

        // Simulate an editable FD with the same operator saved by the old
        // importer from the opposite source code. Export must keep its pixels.
        let mut legacy = doc;
        let metadata = legacy.design_system.as_mut().unwrap()
            .sketch_containers.get_mut("nodeMetadata").unwrap();
        let raw = &mut metadata["boolean"]["bindings"]["sketchSourceShapeGroup"];
        let mut receipt: Value = serde_json::from_str(raw.as_str().unwrap()).unwrap();
        receipt.as_object_mut().unwrap().remove("nativeBooleanCodes");
        receipt["operations"][1] = json!(5 - code);
        *raw = json!(receipt.to_string());
        let restored = interop::import_sketch_report(&interop::export_sketch(&legacy).unwrap())
            .unwrap().document;
        check_plot(&restored);
    }
}

#[test]
fn native_rotation_followed_by_flip_round_trips_without_changing_legacy_fd_placement() {
    use futureox_design_kernel::math::{Point, Transform};
    let mut shape = native_rectangle_path("shape", 10., 20., 40., 20.);
    shape["rotation"] = json!(90);
    shape["isFlippedHorizontal"] = json!(true);
    let bytes = archive(json!({"pages":[{"_ref":"pages/p"}]}), &[("p", page("p", vec![shape]))]);
    let doc = interop::import_sketch_report(&bytes).unwrap().document;
    let check_top_left = |doc: &futureox_design_kernel::scene::Document, x: f64, y: f64| {
        let p = doc.nodes["shape"].transform.point(Point::new(0., 0.));
        assert!((p.x - x).abs() < 1e-9 && (p.y - y).abs() < 1e-9, "{p:?}");
    };
    let round_trip = |doc: &futureox_design_kernel::scene::Document| {
        interop::import_sketch_report(&interop::export_sketch(doc).unwrap())
            .unwrap().document
    };
    // Sketch's exported SVG maps the shape's top left to the bottom right.
    check_top_left(&doc, 40., 50.);
    check_top_left(&round_trip(&doc), 40., 50.);

    // A document saved by the old importer has the opposite placement.
    let mut legacy = doc;
    let old = Transform([0., 1., 1., 0., 20., 10.]);
    legacy.nodes.get_mut("shape").unwrap().transform = old;
    let metadata = legacy.design_system.as_mut().unwrap()
        .sketch_containers.get_mut("nodeMetadata").unwrap();
    let raw = &mut metadata["shape"]["bindings"]["sketchSourceTransform"];
    let mut receipt: Value = serde_json::from_str(raw.as_str().unwrap()).unwrap();
    receipt["matrix"] = json!(old.0);
    *raw = json!(receipt.to_string());
    check_top_left(&round_trip(&legacy), 20., 10.);
}

#[test]
fn native_solid_fill_alpha_and_layer_opacity_apply_once_and_round_trip() {
    for (color_alpha, part_opacity) in [(0.4_f64, 0.4), (1., 0.4), (0.4, 1.), (1., 0.)] {
        let rectangle = json!({"_class":"rectangle","do_objectID":"opacity",
            "frame":{"x":0,"y":0,"width":10,"height":10},
            "style":{"contextSettings":{"opacity":0.48,"blendMode":0},
                "fills":[{"isEnabled":true,"fillType":0,
                    "contextSettings":{"opacity":part_opacity,"blendMode":0},
                    "color":{"red":1,"green":0,"blue":0,"alpha":color_alpha}}]}});
        let bytes = archive(
            json!({"pages":[{"_ref":"pages/p"}]}),
            &[("p", page("p", vec![rectangle]))],
        );
        let report = interop::import_sketch_report(&bytes).unwrap();
        let node = &report.document.nodes["opacity"];
        assert_eq!(node.opacity, 0.48);
        assert_eq!(node.fills[0].opacity, color_alpha);
        let pixels = render(&report.document, 10, 10);
        let alpha = pixels[(5 * 10 + 5) * 4 + 3] as i32;
        let expected = (255. * 0.48 * color_alpha).round() as i32;
        assert!(
            (alpha - expected).abs() <= 1,
            "layer .48 × color {color_alpha}: {alpha}, expected {expected}"
        );
        let exported = interop::export_sketch(&report.document).unwrap();
        let reopened = interop::import_sketch_report(&exported).unwrap();
        assert_eq!(reopened.document.nodes["opacity"].opacity, 0.48);
        assert_eq!(render(&reopened.document, 10, 10), pixels);
    }
}

#[test]
fn sketch_shadow_casts_from_a_translucent_outline_without_darkening_its_fill() {
    let shape = json!({"_class":"rectangle","do_objectID":"shape",
        "frame":{"x":2,"y":2,"width":10,"height":10},
        "style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":1,"green":0,"blue":0,"alpha":0.5}}],
            "shadows":[{"isEnabled":true,"blurRadius":0,"offsetX":5,"offsetY":0,"spread":0,
                "color":{"red":0,"green":0,"blue":1,"alpha":0.8}}]}});
    let bytes = archive(json!({"pages":[{"_ref":"pages/p"}]}), &[("p", page("p", vec![shape]))]);
    let doc = interop::import_sketch_report(&bytes).unwrap().document;
    let exported = interop::export_sketch(&doc).unwrap();
    let reopened = interop::import_sketch_report(&exported).unwrap().document;
    for document in [&doc, &reopened] {
        let pixels = render(document, 20, 20);
        let alpha = |x: usize| pixels[(7 * 20 + x) * 4 + 3];
        // A hard offset shadow is knocked out inside the shape, but still
        // casts at its own opacity on the unpainted strip to the right.
        assert_eq!(alpha(9), 128);
        assert_eq!(alpha(15), 204);
    }
}

#[test]
fn ignored_legacy_group_blur_stays_inactive_after_compatibility_export() {
    let blur = json!({"_class":"blur","isEnabled":true,"radius":8,"type":0});
    for modern in [false, true] {
        let mut group = json!({"_class":"group","do_objectID":"group",
            "frame":{"x":10,"y":4,"width":20,"height":20},
            "style":{"blur":blur},
            "layers":[native_rectangle_path("child",0.,0.,20.,20.)]});
        if modern {
            group["style"].as_object_mut().unwrap().remove("blur");
            group["style"]["blurs"] = json!([blur]);
        }
        let bytes = archive(json!({"pages":[{"_ref":"pages/p"}]}), &[("p", page("p", vec![group]))]);
        let doc = interop::import_sketch_report(&bytes).unwrap().document;
        let halo = |doc: &futureox_design_kernel::scene::Document| render(doc, 40, 28)[(10 * 40 + 8) * 4 + 3];
        assert_eq!(halo(&doc) > 16, modern, "the empty pixels beside the group");

        let exported = interop::export_sketch(&doc).unwrap();
        let files = interop::read_zip_public(&exported).unwrap();
        let p: Value = serde_json::from_slice(&files.iter().find(|(name, _)| name.starts_with("pages/")).unwrap().1).unwrap();
        let style = &p["layers"][0]["style"];
        assert_eq!(style["blur"], blur);
        assert_eq!(style.get("blurs").is_some(), modern);
        let reopened = interop::import_sketch_report(&exported).unwrap().document;
        assert_eq!(halo(&reopened), halo(&doc));
    }
}

#[test]
fn native_text_behaviour_uses_shared_sizing_and_retains_source_text_metadata() {
    use futureox_design_kernel::layout::SizeMode;
    for (mode, width, height, wrap) in [
        (0, SizeMode::Hug, SizeMode::Hug, false),
        (1, SizeMode::Fixed, SizeMode::Hug, true),
        (2, SizeMode::Fixed, SizeMode::Fixed, true),
    ] {
        let text = json!({"_class":"text","do_objectID":"text","name":"Text sizing",
            "frame":{"x":30,"y":40,"width":200,"height":70},"textBehaviour":mode,
            "lineSpacingBehaviour":1,
            "attributedString":{"_class":"attributedString","string":"中文 AB","attributes":[{
                "_class":"stringAttribute","location":0,"length":5,"attributes":{
                    "MSAttributedStringFontAttribute":{"_class":"fontDescriptor","attributes":{"name":"Source Sans","size":20}},
                    "MSAttributedStringColorAttribute":{"_class":"color","red":1,"green":1,"blue":1,"alpha":1},
                    "textStyleVerticalAlignmentKey":1,
                    "paragraphStyle":{"_class":"paragraphStyle","alignment":2}
                }}]}});
        let bytes = archive(json!({"pages":[{"_ref":"pages/p"}]}), &[("p", page("p", vec![text]))]);
        let report = interop::import_sketch_report(&bytes).unwrap();
        let node = &report.document.nodes["text"];
        let sizing = node.sizing.as_ref().expect("TextBehaviour must admit shared text sizing");
        assert_eq!((sizing.width, sizing.height), (width, height));
        assert_eq!(node.text_style.as_ref().unwrap().wrap, wrap);
        assert_eq!((node.width, node.height), (200., 70.), "The adapter preserves the source frame before shared font measurement");
        assert!(!report.warnings.iter().any(|warning| warning.contains("textbehaviour-fixed-size-not-modeled")));
        let exported = interop::export_sketch(&report.document).unwrap();
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(exported)).unwrap();
        let mut json = String::new();
        use std::io::Read;
        let name = zip.file_names().filter_map(Result::ok).find(|name| name.starts_with("pages/") && name.ends_with(".json")).unwrap().into_owned();
        zip.by_name(&name).unwrap().read_to_string(&mut json).unwrap();
        let value: Value = serde_json::from_str(&json).unwrap();
        let layer = &value["layers"][0];
        assert_eq!(layer["textBehaviour"], mode);
        assert_eq!(layer["lineSpacingBehaviour"], 1);
        assert_eq!(layer["attributedString"]["attributes"][0]["attributes"]["textStyleVerticalAlignmentKey"], 1);

        // JS JSON.stringify turns integral doubles into JSON integers. The
        // opaque source signature must still compare to typed Rust fields.
        fn js_numbers(value: &mut Value) {
            match value {
                Value::Number(number) => {
                    if number.is_f64() && let Some(n) = number.as_f64()
                        && n.fract() == 0. && n.abs() <= 9_007_199_254_740_991.
                    { *value = json!(n as i64); }
                }
                Value::Array(values) => values.iter_mut().for_each(js_numbers),
                Value::Object(values) => values.values_mut().for_each(js_numbers),
                _ => {}
            }
        }
        let mut javascript = serde_json::to_value(&report.document).unwrap();
        js_numbers(&mut javascript);
        let mut measured: futureox_design_kernel::scene::Document = serde_json::from_value(javascript).unwrap();
        let mut fonts = futureox_design_kernel::font::Fonts::new();
        fonts.load(&std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf")).unwrap()).unwrap();
        futureox_design_kernel::layout::resolve(&mut measured, &fonts).unwrap();
        let exported = interop::export_sketch(&measured).unwrap();
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(exported)).unwrap();
        let name = zip.file_names().filter_map(Result::ok).find(|name| name.starts_with("pages/") && name.ends_with(".json")).unwrap().into_owned();
        let mut page_json = String::new();
        zip.by_name(&name).unwrap().read_to_string(&mut page_json).unwrap();
        let page: Value = serde_json::from_str(&page_json).unwrap();
        assert_eq!(page["layers"][0]["frame"], json!({"x":30,"y":40,"width":200,"height":70}));
        // A real move is an authored edit even when all text fields match.
        measured.nodes.get_mut("text").unwrap().transform.0[4] += 0.125;
        let moved = interop::export_sketch(&measured).unwrap();
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(moved)).unwrap();
        let mut page_json = String::new();
        zip.by_name(&name).unwrap().read_to_string(&mut page_json).unwrap();
        let page: Value = serde_json::from_str(&page_json).unwrap();
        assert_ne!(page["layers"][0]["frame"]["x"], 30);
    }
}

#[test]
fn import_any_reports_archive_limits_instead_of_marker_miss() {
    // Archive admission scales with the process memory budget. Sibling tests
    // pin that OnceLock first, and a swallowed configure() then leaves the
    // host budget in place: the 17MiB deflate entry passes the entry window
    // and fails the ratio guard. Own a fresh process so the 64MiB pin is real.
    const CHILD: &str = "CORE_SKETCH_ARCHIVE_LIMIT_TEST_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "import_any_reports_archive_limits_instead_of_marker_miss",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("CORE_DOCUMENT_MEMORY_BYTES", (64 * 1024 * 1024).to_string())
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }
    futureox_design_kernel::capacity::configure(64 * 1024 * 1024)
        .expect("pins the process budget");
    assert_eq!(
        futureox_design_kernel::capacity::memory_budget_bytes(),
        64 * 1024 * 1024,
        "admission must be judged against the pinned 64MiB budget"
    );
    let oversized = vec![b' '; 17 * 1024 * 1024];
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, body) in [
        ("meta.json", &br#"{"app":"com.bohemiancoding.sketch3","appVersion":"74.1"}"#[..]),
        ("document.json", &br#"{"_class":"document","pages":[]}"#[..]),
        ("pages/toolarge.json", oversized.as_slice()),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(body).unwrap();
    }
    let bytes = zip.finish().unwrap().into_inner();
    match interop::import_any(&bytes) {
        Err(interop::Error::Unsupported(message)) => {
            assert!(message.contains("archive resource limit"), "{message}");
        }
        other => panic!("expected archive resource limit, got {other:?}"),
    }
    // A non-zip payload still falls through to the generic marker message.
    match interop::import_any(b"not a design file") {
        Err(interop::Error::NotAZip(message)) => {
            assert!(message.contains("markers"), "{message}");
        }
        other => panic!("expected marker miss, got {other:?}"),
    }
}

#[test]
fn sketch_absolute_size_zero_scale_roundtrips_and_native_zero_does_not() {
    let scales_of = |doc: &futureox_design_kernel::scene::Document| {
        doc.nodes
            .values()
            .find(|n| !n.export_settings.is_empty())
            .unwrap()
            .export_settings
            .iter()
            .map(|s| s.scale)
            .collect::<Vec<_>>()
    };
    let layer = json!({
        "_class":"rectangle","do_objectID":"n","name":"n",
        "frame":{"x":0,"y":0,"width":40,"height":30},
        "exportOptions":{"_class":"exportOptions","exportFormats":[
            {"_class":"exportFormat","absoluteSize":0,"fileFormat":"png","name":"@detail","namingScheme":0,"scale":2.5,"visibleScaleType":0},
            {"_class":"exportFormat","absoluteSize":100,"fileFormat":"jpg","name":"","namingScheme":0,"scale":0,"visibleScaleType":1},
            {"_class":"exportFormat","absoluteSize":300,"fileFormat":"jpg","name":"-tall","namingScheme":0,"scale":0,"visibleScaleType":2}
        ]}
    });
    let bytes = archive(
        json!({"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", vec![layer]))],
    );
    let report = interop::import_sketch_report(&bytes).unwrap();
    report.document.validate().unwrap();
    let scales = scales_of(&report.document);
    assert_eq!(scales, vec![2.5, 0., 0.]);
    let encoded = interop::export_sketch(&report.document).unwrap();
    let again = interop::import_sketch_report(&encoded).unwrap();
    again.document.validate().unwrap();
    assert_eq!(scales_of(&again.document), scales);
    let mut native = again.document;
    native
        .design_system
        .as_mut()
        .unwrap()
        .sketch_containers
        .remove("nodeMetadata");
    let err = native.validate().unwrap_err();
    assert!(
        err.starts_with("Invalid layer export settings")
            && err.contains("scale=0 without absolute width/height constraint"),
        "{err}"
    );
    let multiplier = json!({
        "_class":"rectangle","do_objectID":"n",
        "frame":{"x":0,"y":0,"width":40,"height":30},
        "exportOptions":{"exportFormats":[
            {"_class":"exportFormat","fileFormat":"png","name":"","scale":0,"visibleScaleType":0}
        ]}
    });
    let bad = archive(
        json!({"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", vec![multiplier]))],
    );
    match interop::import_sketch_report(&bad) {
        Err(interop::Error::InvalidDocument(message)) => {
            assert!(message.contains("Invalid layer export settings"), "{message}");
        }
        Err(error) => panic!("expected zero multiplier rejection, got {error}"),
        Ok(_) => panic!("expected zero multiplier rejection, import succeeded"),
    }
}

#[test]
fn sketch_legacy_nested_artboard_keeps_its_white_backdrop_and_open_border_matches_canvas() {
    let shape = json!({"_class":"shapePath","do_objectID":"open","name":"Open border","isClosed":false,
        "frame":{"width":10,"height":10},"points":[
            {"point":"{0, 1}","curveMode":1},{"point":"{0, 0}","curveMode":1},{"point":"{1, 0}","curveMode":1}
        ],"style":{"borders":[{"isEnabled":true,"fillType":0,"position":1,"thickness":2,
            "color":{"red":0,"green":0,"blue":1,"alpha":1}}]}});
    let nested = json!({"_class":"artboard","do_objectID":"nested","frame":{"x":4,"y":4,"width":20,"height":20},
        "backgroundColor":{"red":1,"green":0,"blue":0,"alpha":1},"hasBackgroundColor":false,
        "includeBackgroundColorInExport":false,"layers":[shape]});
    let outer = json!({"_class":"artboard","do_objectID":"outer","frame":{"x":0,"y":0,"width":40,"height":40},
        "backgroundColor":{"red":1,"green":0,"blue":0,"alpha":1},"hasBackgroundColor":false,
        "includeBackgroundColorInExport":false,"layers":[nested]});
    // Version fields from the 117.sketch archive whose disabled background
    // this fixture represents. Modern nested artboards have different defaults.
    let bytes = archive_with_meta(
        json!({"pages":[{"_ref":"pages/p"}]}),
        &[("p", page("p", vec![outer]))],
        json!({"app":"com.bohemiancoding.sketch3","appVersion":"93","version":144,"compatibilityVersion":99}),
    );
    let doc = interop::import_sketch_report(&bytes).unwrap().document;
    assert_eq!(doc.nodes["open"].strokes[0].align, "center");
    let mut engine = futureox_design_kernel::Engine::new();
    engine.load_document(&serde_json::to_string(&doc).unwrap()).unwrap();
    let png = engine.render_region_png(&futureox_design_kernel::export::RegionRequest {
        page_id: doc.pages[0].id.clone(), bounds: futureox_design_kernel::export::ExportBounds {x:0.,y:0.,width:40.,height:40.},
        scale:1., node_ids:Some(vec!["outer".into()]), raster_profile:None,color_output:None,
    }).unwrap();
    let actual = image::load_from_memory(&png).unwrap().to_rgba8();
    // Background checkbox off: Sketch 2025.1.3 still exports the nested
    // artboard of 117.sketch on its white backgroundColor (#2360). The
    // top-level artboard stays transparent.
    assert_eq!(actual.get_pixel(20,20).0, [255, 255, 255, 255]);
    assert_eq!(actual.get_pixel(35,35).0[3], 0);
    let back = interop::import_sketch_report(&interop::export_sketch(&doc).unwrap()).unwrap().document;
    assert_eq!(back.nodes["open"].strokes[0].align, "center");
    assert!(back.nodes["nested"].fills.iter().any(|paint| paint.visible));
}

#[test]
fn open_sketch_outline_with_a_repeated_anchor_still_fills() {
    let shape = json!({"_class":"shapePath","do_objectID":"mark","name":"Mark","isClosed":false,
        "frame":{"x":0,"y":0,"width":20,"height":20},
        "points":[
            {"point":"{0, 0}","curveMode":1},
            {"point":"{1, 0}","curveMode":1},
            {"point":"{1, 1}","curveMode":1},
            {"point":"{0, 1}","curveMode":1},
            {"point":"{0, 0}","curveMode":1}
        ],
        "style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":0,"green":0,"blue":0,"alpha":1}}],"windingRule":1}});
    let bytes = archive(json!({"pages":[{"_ref":"pages/p"}]}), &[("p", page("p", vec![shape]))]);
    let doc = interop::import_sketch_report(&bytes).unwrap().document;
    let pixels = render(&doc, 20, 20);
    let pixel = &pixels[(10 * 20 + 10) * 4..(10 * 20 + 10) * 4 + 4];
    assert_eq!(pixel, &[0, 0, 0, 255], "the repeated anchor still encloses the fill");
    let again = interop::import_sketch_report(&interop::export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    assert_eq!(render(&again, 20, 20), pixels);
}

#[test]
fn legacy_artboard_export_flags_do_not_erase_a_nested_default_white_backdrop() {
    use futureox_design_kernel::sketch::{Document, Session, preview::display_snapshot};

    for enabled in [false, true] {
        for include in [false, true] {
            let board = |id: &str, size: i32, children: Vec<Value>| {
                json!({
                    "_class": "artboard", "do_objectID": id, "name": id,
                    "frame": {"x": 0, "y": 0, "width": size, "height": size},
                    "backgroundColor": {"red": 1, "green": 1, "blue": 1, "alpha": 1},
                    "hasBackgroundColor": enabled, "includeBackgroundColorInExport": include,
                    "layers": children
                })
            };
            let outer = board("outer", 40, vec![board("nested", 20, vec![])]);
            let bytes = archive_with_meta(
                json!({"_class":"document", "pages":[{"_ref":"pages/p"}]}),
                &[("p", page("p", vec![outer]))],
                json!({"app":"com.bohemiancoding.sketch3","appVersion":"93","version":144}),
            );
            let editable = interop::import_sketch_report(&bytes).unwrap().document;
            let native = Document::from_sketch(&bytes).unwrap();
            let session = Session::new(native, "backdrop".into(), 1).unwrap();
            let preview = display_snapshot(&session, "p").unwrap();
            for doc in [&editable, &preview.document] {
                assert_eq!(!doc.nodes["outer"].fills.is_empty(), enabled);
                assert_eq!(doc.nodes["nested"].fills.len(), 1);
                let pixels = render(doc, 40, 40);
                let inner = (10 * 40 + 10) * 4;
                let outer = (30 * 40 + 30) * 4;
                assert_eq!(&pixels[inner..inner + 4], &[255; 4]);
                assert_eq!(pixels[outer + 3], if enabled { 255 } else { 0 });
            }
            let mut engine = futureox_design_kernel::Engine::new();
            engine.load_document(&serde_json::to_string(&editable).unwrap()).unwrap();
            let png = engine.render_region_png(&futureox_design_kernel::export::RegionRequest {
                page_id: editable.pages[0].id.clone(),
                bounds: futureox_design_kernel::export::ExportBounds {
                    x: 0., y: 0., width: 40., height: 40.,
                },
                scale: 1., node_ids: Some(vec!["outer".into()]),
                raster_profile: None, color_output: None,
            }).unwrap();
            let image = image::load_from_memory(&png).unwrap().to_rgba8();
            assert_eq!(image.get_pixel(10, 10).0, [255; 4]);
            assert_eq!(image.get_pixel(30, 30).0[3], if enabled && include { 255 } else { 0 });
        }
    }
}
