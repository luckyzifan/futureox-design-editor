use futureox_design_kernel::{
    Engine, RenderOptions, View, fidelity::RasterProfile, interop,
    sketch::preview::display_snapshot,
    sketch::{Document as SketchDocument, Session},
    stroke::Marker,
};
use serde_json::{Value, json};
use std::io::{Cursor, Write};

fn archive(layers: Value) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    for (name, value) in [
        ("meta.json", json!({"appVersion": "2026.4.2", "version": 168})),
        (
            "document.json",
            json!({"_class": "document", "do_objectID": "DOC", "colorSpace": 1,
                "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/P"}]}),
        ),
        (
            "pages/P.json",
            json!({"_class": "page", "do_objectID": "P", "name": "Page", "layers": layers}),
        ),
    ] {
        zip.start_file(name, options).unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn color(red: f64, green: f64, blue: f64, alpha: f64) -> Value {
    json!({"_class": "color", "red": red, "green": green, "blue": blue, "alpha": alpha})
}

fn rectangle(id: &str, x: f64, y: f64, w: f64, h: f64, style: Value) -> Value {
    json!({
        "_class": "rectangle", "do_objectID": id, "name": id,
        "frame": {"_class": "rect", "x": x, "y": y, "width": w, "height": h},
        "style": style
    })
}

#[test]
fn native_preview_keeps_zero_radius_glass_and_shadow_markers() {
    let clear = json!({
        "_class": "blur", "isEnabled": true, "type": 4, "radius": 0.,
        "glassMaterial": "clear", "isCustomGlass": false
    });
    let tinted = json!({
        "_class": "blur", "isEnabled": true, "type": 4, "radius": 0.,
        "glassMaterial": "tinted", "isCustomGlass": false, "isTintedGlass": true,
        "tintColor": color(0.2, 0.4, 0.8, 1.)
    });
    let shadow = json!({
        "isEnabled": true, "blurRadius": 4., "offsetX": 1., "offsetY": 2., "spread": 0.,
        "color": color(0., 0., 0., 0.5),
        "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 2, "opacity": 1.}
    });
    let inner = json!({
        "isEnabled": true, "isInnerShadow": true, "blurRadius": 3., "offsetX": 0., "offsetY": 1., "spread": 0.,
        "color": color(1., 0., 0., 0.5),
        "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 5, "opacity": 1.}
    });
    let layers = json!([
        rectangle("clear", 0., 0., 20., 20., json!({
            "_class": "style", "blurs": [clear], "fills": [], "borders": []
        })),
        rectangle("tinted", 30., 0., 20., 20., json!({
            "_class": "style", "blurs": [tinted], "fills": [], "borders": []
        })),
        rectangle("shadows", 60., 0., 20., 20., json!({
            "_class": "style", "fills": [], "borders": [],
            "shadows": [shadow, inner]
        })),
        rectangle("markers", 90., 0., 20., 20., json!({
            "_class": "style", "fills": [],
            "startMarkerType": 1, "endMarkerType": 3,
            "borders": [{
                "_class": "border", "isEnabled": true, "fillType": 0, "position": 0,
                "thickness": 2., "color": color(0., 0., 0., 1.)
            }]
        }))
    ]);
    let bytes = archive(layers);
    let session = Session::new(
        SketchDocument::from_sketch(&bytes).unwrap(),
        "preview".into(),
        1,
    )
    .unwrap();
    let snapshot = display_snapshot(&session, "P").unwrap();
    let doc = snapshot.document;

    for id in ["clear", "tinted"] {
        let effects = &doc.nodes[id].effects;
        assert_eq!(effects.len(), 1, "{id}");
        assert_eq!(effects[0].kind, "glass", "{id}");
        assert_eq!(effects[0].radius, 0., "{id}");
        assert!(effects[0].sketch_backdrop, "{id}");
    }
    assert_eq!(
        doc.nodes["clear"].effects[0].glass.as_ref().unwrap().material.as_deref(),
        Some("clear")
    );
    let tinted_glass = doc.nodes["tinted"].effects[0].glass.as_ref().unwrap();
    assert_eq!(tinted_glass.material.as_deref(), Some("tinted"));
    assert!(tinted_glass.tint_color.is_some());

    let effects = &doc.nodes["shadows"].effects;
    assert_eq!(effects.len(), 2);
    assert_eq!(effects[0].kind, "shadow");
    assert_eq!(effects[0].blend, "multiply");
    assert!(effects[0].shadow_knockout);
    assert!(effects[0].sketch_shadow_offset);
    assert_eq!(effects[1].kind, "inner-shadow");
    assert_eq!(effects[1].blend, "screen");
    assert!(!effects[1].shadow_knockout);
    assert!(!effects[1].sketch_shadow_offset);

    let stroke = &doc.nodes["markers"].strokes[0];
    assert_eq!(stroke.start_marker, Marker::Arrow);
    assert_eq!(stroke.end_marker, Marker::Bar);
}

#[test]
fn sketch_group_default_normal_passes_backdrop_to_child_glass() {
    let glass_style = json!({
        "_class": "style", "fills": [], "borders": [],
        "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1.},
        "blurs": [{
            "_class": "blur", "isEnabled": true, "type": 4, "radius": 14.,
            "glassMaterial": "clear", "isCustomGlass": false
        }]
    });
    let layers = json!([
        rectangle("left", 0., 0., 60., 80., json!({
            "_class": "style", "contextSettings": {"blendMode": 0, "opacity": 1.},
            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": color(0.9, 0.1, 0.1, 1.)}]
        })),
        rectangle("right", 60., 0., 60., 80., json!({
            "_class": "style", "contextSettings": {"blendMode": 0, "opacity": 1.},
            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": color(0.1, 0.2, 0.9, 1.)}]
        })),
        {
            "_class": "group", "do_objectID": "group", "name": "Group",
            "frame": {"_class": "rect", "x": 10., "y": 10., "width": 100., "height": 60.},
            "style": {
                "_class": "style", "fills": [], "borders": [],
                "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1.}
            },
            "layers": [json!({
                "_class": "rectangle", "do_objectID": "glass", "name": "Glass",
                "frame": {"_class": "rect", "x": 0., "y": 0., "width": 100., "height": 60.},
                "style": glass_style
            })]
        }
    ]);
    let report = interop::import_sketch_report(&archive(layers)).unwrap();
    let doc = report.document;
    let group = doc.nodes.values().find(|n| n.name == "Group").unwrap();
    assert_eq!(group.blend, "pass-through");
    let render = |doc: &futureox_design_kernel::scene::Document| {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        engine
            .render(&RenderOptions {
                page_id: doc.pages[0].id.clone(),
                width: 120,
                height: 80,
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
    };
    let passing = render(&doc);
    let mut isolated = doc.clone();
    let isolated_group = isolated
        .nodes
        .values_mut()
        .find(|n| n.name == "Group")
        .unwrap();
    isolated_group.blend = "normal".into();
    let isolated = render(&isolated);
    assert_ne!(
        passing, isolated,
        "a default Sketch group must let its child glass sample the page backdrop"
    );
}
