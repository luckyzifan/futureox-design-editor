//! Regression coverage for the #2715–#2731 handbook follow-ups that need
//! kernel-level rendering or round-trip guarantees.

use futureox_design_kernel::interop::{export_sketch, import_sketch_report};
use futureox_design_kernel::{Engine, RenderOptions, View, vector_tools};
use serde_json::{Value, json};

fn pixel(image: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
    let at = ((y * width + x) * 4) as usize;
    [image[at], image[at + 1], image[at + 2], image[at + 3]]
}

fn render(doc: &Value, width: u32, height: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    engine
        .render(&RenderOptions {
            page_id: "p".into(),
            width,
            height,
            view: View { x: 0., y: 0., zoom: 1. },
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

fn rect(id: &str, x: f64, y: f64, width: f64, height: f64, color: &str) -> Value {
    json!({"id":id,"kind":"rectangle","transform":[1,0,0,1,x,y],"width":width,"height":height,
           "fills":[{"kind":"solid","color":color}]})
}

#[test]
fn non_chain_mask_keeps_lower_siblings_and_ignore_underlying_mask_unclips_the_tail() {
    let mut mask = rect("mask", 25., 25., 50., 50., "#ffffff");
    mask["mask"] = json!(true);
    mask["maskType"] = json!("alpha");
    let mut break_node = rect("badge", 0., 0., 100., 100., "#0000ff");
    break_node["maskChain"] = json!("break");
    let doc = json!({
        "schemaVersion": 4, "id": "d", "name": "mask-order",
        "nodes": {
            "f": {"id":"f","kind":"frame","width":100,"height":100,"children":["bg","mask","photo"]},
            "bg": rect("bg", 0., 0., 100., 100., "#00ff00"),
            "mask": mask,
            "photo": rect("photo", 0., 0., 100., 100., "#ff0000")
        },
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["f"]}]
    });
    let image = render(&doc, 100, 100);
    assert_eq!(pixel(&image, 100, 5, 5), [0, 255, 0, 255], "background below the mask stays green");
    assert_eq!(pixel(&image, 100, 50, 50), [255, 0, 0, 255], "the masked photo renders inside coverage");

    let doc = json!({
        "schemaVersion": 4, "id": "d", "name": "mask-break",
        "nodes": {
            "f": {"id":"f","kind":"frame","width":100,"height":100,"children":["bg","mask","badge","photo"]},
            "bg": rect("bg", 0., 0., 100., 100., "#00ff00"),
            "mask": {"id":"mask","kind":"rectangle","transform":[1,0,0,1,25,25],"width":50,"height":50,
                     "mask":true,"maskType":"alpha","fills":[{"kind":"solid","color":"#ffffff"}]},
            "badge": {"id":"badge","kind":"rectangle","transform":[1,0,0,1,0,0],"width":30,"height":30,
                      "maskChain":"break","fills":[{"kind":"solid","color":"#0000ff"}]},
            "photo": {"id":"photo","kind":"rectangle","transform":[1,0,0,1,80,80],"width":20,"height":20,
                      "fills":[{"kind":"solid","color":"#ff0000"}]}
        },
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["f"]}]
    });
    let image = render(&doc, 100, 100);
    assert_eq!(pixel(&image, 100, 5, 5), [0, 0, 255, 255], "Ignore Underlying Mask ends the clip run");
    assert_eq!(pixel(&image, 100, 90, 90), [255, 0, 0, 255], "siblings above the break stay unmasked");
}

#[test]
fn every_tint_composites_and_child_shadows_keep_their_authored_material() {
    let doc = json!({
        "schemaVersion": 4, "id": "d", "name": "tints",
        "nodes": {
            "g": {"id":"g","kind":"group","width":100,"height":100,"children":["white"],
                  "fills":[{"kind":"solid","color":"#ff0000","opacity":0.5},
                           {"kind":"solid","color":"#0000ff","opacity":1.0}]},
            "white": rect("white", 0., 0., 100., 100., "#ffffff")
        },
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["g"]}]
    });
    let image = render(&doc, 100, 100);
    assert_eq!(pixel(&image, 100, 50, 50), [0, 0, 255, 255], "the second tint is not silently ignored");

    let doc = json!({
        "schemaVersion": 4, "id": "d", "name": "tint-shadow",
        "nodes": {
            "g": {"id":"g","kind":"group","width":120,"height":100,"children":["shape"],
                  "fills":[{"kind":"solid","color":"#00ff00","opacity":1.0}]},
            "shape": {"id":"shape","kind":"rectangle","transform":[1,0,0,1,20,20],"width":40,"height":40,
                      "fills":[{"kind":"solid","color":"#ff0000"}],
                      "effects":[{"kind":"shadow","radius":0,"x":30,"y":0,"spread":0,
                                  "color":"#000000","opacity":1.0}]}
        },
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["g"]}]
    });
    let image = render(&doc, 120, 100);
    assert_eq!(pixel(&image, 120, 30, 30), [0, 255, 0, 255], "child fill receives the group tint");
    let shadow = pixel(&image, 120, 70, 40);
    assert_eq!(&shadow[..3], [0, 0, 0], "a child shadow is not recoloured by the ancestor tint");
}

#[test]
fn sketch_data_bindings_and_datasets_round_trip_through_sketch() {
    let doc = json!({
        "schemaVersion": 38, "id": "d", "name": "data",
        "designSystem": {"sketchDatasets": {"deck": {
            "id": "deck", "name": "Deck", "kind": "text", "items": ["Alpha", "Beta"]
        }}},
        "nodes": {
            "t": {"id":"t","kind":"text","transform":[1,0,0,1,0,0],"width":80,"height":20,"text":"Alpha",
                  "sketchData":{"datasetId":"deck","order":"sequential","cursor":1}}
        },
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["t"]}]
    });
    let document: futureox_design_kernel::scene::Document = serde_json::from_value(doc).unwrap();
    let archive = export_sketch(&document).unwrap();
    let report = import_sketch_report(&archive).unwrap();
    let dataset = report
        .document
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_datasets.get("deck"))
        .expect("dataset survives .sketch export");
    let dataset_json = serde_json::to_value(dataset.as_ref()).unwrap();
    assert_eq!(dataset_json["items"], json!(["Alpha", "Beta"]));
    let binding = report.document.nodes["t"].sketch_data.as_ref().expect("binding survives");
    let binding_json = serde_json::to_value(binding.as_ref()).unwrap();
    assert_eq!(binding_json["datasetId"], "deck");
    assert_eq!(binding_json["cursor"], 1);
}

#[test]
fn page_level_luminance_masks_export_a_luminosity_soft_mask() {
    let doc = json!({
        "schemaVersion": 4, "id": "d", "name": "pdf-luminance",
        "nodes": {
            "mask": {"id":"mask","kind":"rectangle","width":50,"height":50,"mask":true,
                     "maskType":"luminance","fills":[{"kind":"solid","color":"#000000"}]},
            "photo": rect("photo", 0., 0., 100., 100., "#ff0000")
        },
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["mask","photo"]}]
    });
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p","width":100,"height":100,"view":{"x":0,"y":0,"zoom":1}
    }))
    .unwrap();
    let pdf = engine.export_pdf_vector(&options).unwrap();
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/SMask << /S /Luminosity"), "luminance is not exported as alpha: {text}");
}

#[test]
fn paint_bucket_splits_crossing_strokes_into_quadrants() {
    let network = futureox_design_kernel::scene::Network {
        filled_faces: None,
        curve_modes: None,
        vertices: [
            ("a", 0., 0.), ("b", 100., 0.), ("c", 100., 100.), ("d", 0., 100.),
        ]
        .into_iter()
        .map(|(id, x, y)| futureox_design_kernel::scene::Vertex { id: id.into(), x, y })
        .collect(),
        edges: [
            ("ab", "a", "b"), ("bc", "b", "c"), ("cd", "c", "d"), ("da", "d", "a"),
            ("ac", "a", "c"), ("bd", "b", "d"),
        ]
        .into_iter()
        .map(|(id, from, to)| futureox_design_kernel::scene::Edge {
            id: id.into(), from: from.into(), to: to.into(), c1: None, c2: None,
        })
        .collect(),
        fill_rule: "evenodd".into(),
    };
    let filled = vector_tools::fill_region(network, futureox_design_kernel::math::Point::new(50., 15.), false).unwrap();
    assert_eq!(filled.vertices.len(), 5, "the crossing centre becomes a vertex");
    assert_eq!(filled.edges.len(), 8, "both diagonals split at the crossing");
    let faces = filled.filled_faces.clone().unwrap();
    assert_eq!(faces.len(), 1);
    assert_eq!(faces[0].len(), 3, "the clicked quadrant is one triangular face");
}

#[test]
fn fig_page_dividers_round_trip_and_custom_tile_sizes_fail_closed() {
    let doc = json!({
        "schemaVersion": 2, "id": "d", "name": "pages",
        "nodes": {},
        "pages": [
            {"id":"p1","name":"---","background":"#ffffff","children":[]},
            {"id":"p2","name":"Content","background":"#ffffff","children":[]}
        ]
    });
    let document: futureox_design_kernel::scene::Document = serde_json::from_value(doc).unwrap();
    let archive = futureox_design_kernel::fig::export_fig(&document).unwrap();
    let reopened = futureox_design_kernel::interop::import_fig(&archive).unwrap();
    assert_eq!(reopened.pages[0].name, "---");
    assert_eq!(reopened.pages[1].name, "Content");

    let tiled = json!({
        "schemaVersion": 14, "id": "d", "name": "tile",
        "nodes": {
            "r": {"id":"r","kind":"rectangle","width":100,"height":100,
                  "fills":[{"kind":"image","color":"#ffffff",
                            "image":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lT7j5QAAAABJRU5ErkJggg==",
                            "fit":"cover","tile":{"mode":"grid","scale":1,"rotation":0,
                              "spacing":[0,0],"alignment":["start","start"],"size":[32,32],"offset":[0,0]}}]}
        },
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["r"]}]
    });
    let document: futureox_design_kernel::scene::Document = serde_json::from_value(tiled).unwrap();
    let error = futureox_design_kernel::fig::export_fig(&document).unwrap_err();
    assert!(
        error.to_string().contains("custom tile size"),
        "custom tile size stays explicitly unsupported: {error}"
    );
}
