use futureox_design_kernel::{
    interop::{export_sketch, import_sketch_report, import_sketch_source_window, read_zip_public},
    scene::Document,
    Engine, RenderOptions,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
fn fixture(kind: i32) -> (Document, Value) {
    let gradient = json!({"_class":"gradient","gradientType":kind,"from":"{0.50000310851954777, -0.043236982880252135}","to":"{0.50000310851954777, 1.0432520730060286}","elipseLength":0.7,"stops":[{"_class":"gradientStop","position":0,"color":{"_class":"color","red":0,"green":0.8,"blue":1,"alpha":0.25}},{"_class":"gradientStop","position":1,"color":{"_class":"color","red":0,"green":0.8,"blue":1,"alpha":0.25}}]});
    let layer = json!({"_class":"rectangle","do_objectID":"n","name":"gradient border","frame":{"x":8,"y":8,"width":40,"height":20},"style":{"contextSettings":{"opacity":0.5,"blendMode":0},"fills":[],"borders":[{"isEnabled":true,"fillType":1,"color":{"red":0,"green":0,"blue":0,"alpha":1},"contextSettings":{"opacity":0.6,"blendMode":0},"gradient":gradient,"thickness":4,"position":0}],"borderOptions":{"lineCapStyle":1,"lineJoinStyle":2,"dashPattern":[]}}});
    let files = BTreeMap::from([
        ("meta.json".into(), br#"{"version":136}"#.to_vec()),
        (
            "document.json".into(),
            br#"{"colorSpace":1,"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
        ),
        (
            "pages/p.json".into(),
            serde_json::to_vec(&json!({"_class":"page","do_objectID":"p","layers":[layer]}))
                .unwrap(),
        ),
    ]);
    (
        import_sketch_source_window(&files).unwrap().document,
        gradient,
    )
}
fn pixels(doc: &Document) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap_or_else(|e| {
            panic!(
                "{e}; pages={:?} nodes={:?}",
                doc.pages,
                doc.nodes.keys().collect::<Vec<_>>()
            )
        });
    let options:RenderOptions=serde_json::from_value(json!({"pageId":doc.pages[0].id,"width":64,"height":40,"view":{"x":0,"y":0,"zoom":1},"transparent":true,"rasterProfile":"analytic"})).unwrap();
    engine.render(&options).unwrap()
}
#[test]
fn native_gradient_border_ignores_black_fallback_and_applies_alpha_once() {
    let (doc, gradient) = fixture(0);
    let stroke = &doc.nodes["n"].strokes[0];
    assert_eq!(stroke.paint.kind, "linear");
    assert_eq!(stroke.paint.opacity, 0.6);
    assert_eq!(stroke.width, 4.);
    assert_eq!(stroke.cap, "round");
    assert_eq!(stroke.join, "bevel");
    assert_eq!(stroke.paint.stops.len(), 2);
    let mut oracle = doc.clone();
    let paint = &mut oracle.nodes.get_mut("n").unwrap().strokes[0].paint;
    paint.kind = "solid".into();
    paint.color = "color(srgb 0 0.8 1 / 0.25)".into();
    paint.stops.clear();
    paint.transform = None;
    let actual = pixels(&doc);
    let expected = pixels(&oracle);
    assert_eq!(actual, expected);
    assert!(actual.chunks(4).any(|p| p[2] > 2 && p[0] == 0));
    let files = read_zip_public(&export_sketch(&doc).unwrap()).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(n, _)| n.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let border = &page["layers"][0]["style"]["borders"][0];
    assert_eq!(border["fillType"], 1);
    assert_eq!(border["gradient"], gradient);
    assert_eq!(border["contextSettings"]["opacity"], 0.6);
    let reopened = import_sketch_report(&export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    assert_eq!(pixels(&reopened), actual);
}
#[test]
fn linear_radial_angular_node_and_shared_borders_preserve_stops_and_hidden_state() {
    for (code, kind) in [(0, "linear"), (1, "radial"), (2, "angular")] {
        let (doc, gradient) = fixture(code);
        assert_eq!(doc.nodes["n"].strokes[0].paint.kind, kind);
        for shared in [false, true] {
            for visible in [false, true] {
                let mut next = doc.clone();
                let mut strokes = next.nodes["n"].strokes.clone();
                strokes[0].visible = visible;
                if shared {
                    let system = next.design_system.get_or_insert_with(Default::default);
                    system.styles.insert(
                        "s".into(),
                        serde_json::from_value(
                            json!({"name":"s","kind":"paint","value":[],"strokes":strokes}),
                        )
                        .unwrap(),
                    );
                    next.nodes.get_mut("n").unwrap().strokes.clear();
                } else {
                    next.nodes.get_mut("n").unwrap().strokes = strokes;
                }
                let files = read_zip_public(&export_sketch(&next).unwrap()).unwrap();
                let native: Value = if shared {
                    serde_json::from_slice(&files["document.json"]).unwrap()
                } else {
                    serde_json::from_slice(
                        files
                            .iter()
                            .find(|(n, _)| n.starts_with("pages/"))
                            .unwrap()
                            .1,
                    )
                    .unwrap()
                };
                let border = if shared {
                    &native["layerStyles"]["objects"][0]["value"]["borders"][0]
                } else {
                    &native["layers"][0]["style"]["borders"][0]
                };
                assert_eq!(border["fillType"], 1);
                assert_eq!(border["isEnabled"], visible);
                for (a, b) in border["gradient"]["stops"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .zip(gradient["stops"].as_array().unwrap())
                {
                    assert_eq!(a["position"].as_f64(), b["position"].as_f64());
                    for key in ["red", "green", "blue", "alpha"] {
                        assert_eq!(a["color"][key].as_f64(), b["color"][key].as_f64());
                    }
                }
            }
        }
    }
}
#[test]
fn gradient_border_export_still_rejects_hdr_without_implicit_tone_mapping() {
    let (mut doc, _) = fixture(0);
    doc.nodes.get_mut("n").unwrap().strokes[0].paint.stops[0].color =
        "color(rec2100-pq 0.5 0.5 0.5)".into();
    assert!(export_sketch(&doc)
        .unwrap_err()
        .to_string()
        .contains("cannot preserve HDR"));
}

#[test]
fn p3_vector_border_retains_curves_and_independent_alpha() {
    use futureox_design_kernel::{
        color::{ColorSettings, ColorSpace},
        export::{display_p3_icc_profile, pdf_icc_based_object},
        pdf_export::encode_pdf_vector,
        scene::GradientInterpolation,
    };
    let (mut doc, _) = fixture(0);
    doc.schema_version = 38;
    doc.color_management = Some(ColorSettings {
        document_space: ColorSpace::DisplayP3,
        compositing_space: Some(ColorSpace::DisplayP3),
        ..Default::default()
    });
    let node = doc.nodes.get_mut("n").unwrap();
    node.opacity = 1.;
    node.radii = [6.; 4];
    let stroke = &mut node.strokes[0];
    stroke.join = "miter".into();
    stroke.paint.color_interpolation = Some(GradientInterpolation::Oklch);
    stroke.paint.stops[0].color = "color(display-p3 1 0 0)".into();
    stroke.paint.stops[1].color = "color(display-p3 0 0.8 1 / 0.25)".into();
    let export = |d: &Document| encode_pdf_vector(d, &d.pages[0].id, 64., 48., None);
    let icc = pdf_icc_based_object(&display_p3_icc_profile().unwrap()).unwrap();
    for align in ["inside", "center", "outside"] {
        doc.nodes.get_mut("n").unwrap().strokes[0].align = align.into();
        let bytes = export(&doc).unwrap();
        assert_eq!(bytes.windows(icc.len()).filter(|part| *part == icc).count(), 1);
        let body = String::from_utf8_lossy(&bytes);
        assert!(body.contains("/FunctionType 4") && body.contains("/SMask"));
        assert!(body.contains(" c ") && body.contains("W* n") && !body.contains("/Subtype /Image"));
    }
    let mut dashed = doc.clone();
    dashed.nodes.get_mut("n").unwrap().strokes[0].dash = "3 4".into();
    assert!(export(&dashed).unwrap_err().contains("gradient stroke"));
    let mut translucent = doc.clone();
    translucent.nodes.get_mut("n").unwrap().opacity = 0.4;
    assert!(export(&translucent).unwrap_err().contains("gradient stroke"));
    let mut stacked = doc.clone();
    let node = stacked.nodes.get_mut("n").unwrap();
    node.strokes.push(node.strokes[0].clone());
    // Multiple stacked perceptual-gradient borders export successfully; each
    // stroke keeps its own shaded form (see the pdf_export sibling-stroke test).
    let stacked_bytes = export(&stacked).unwrap();
    let stacked_body = String::from_utf8_lossy(&stacked_bytes);
    assert_eq!(stacked_body.matches(" Do\n").count(), 2);
    assert_eq!(stacked_body.matches("/SMask").count(), 2);
    doc.nodes.get_mut("n").unwrap().strokes[0].paint.stops[0].color =
        "color(display-p3 1.01 0 0)".into();
    assert!(export(&doc).unwrap_err().contains("HDR"));
}
