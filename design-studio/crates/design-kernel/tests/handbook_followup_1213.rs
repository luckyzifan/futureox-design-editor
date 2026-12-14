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
            view: View {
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
    assert_eq!(
        pixel(&image, 100, 5, 5),
        [0, 255, 0, 255],
        "background below the mask stays green"
    );
    assert_eq!(
        pixel(&image, 100, 50, 50),
        [255, 0, 0, 255],
        "the masked photo renders inside coverage"
    );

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
    assert_eq!(
        pixel(&image, 100, 5, 5),
        [0, 0, 255, 255],
        "Ignore Underlying Mask ends the clip run"
    );
    assert_eq!(
        pixel(&image, 100, 90, 90),
        [255, 0, 0, 255],
        "siblings above the break stay unmasked"
    );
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
    assert_eq!(
        pixel(&image, 100, 50, 50),
        [0, 0, 255, 255],
        "the second tint is not silently ignored"
    );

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
    assert_eq!(
        pixel(&image, 120, 30, 30),
        [0, 255, 0, 255],
        "child fill receives the group tint"
    );
    let shadow = pixel(&image, 120, 70, 40);
    assert_eq!(
        &shadow[..3],
        [0, 0, 0],
        "a child shadow is not recoloured by the ancestor tint"
    );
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
    let binding = report.document.nodes["t"]
        .sketch_data
        .as_ref()
        .expect("binding survives");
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
    assert!(
        text.contains("/SMask << /S /Luminosity"),
        "luminance is not exported as alpha: {text}"
    );
}

#[test]
fn paint_bucket_splits_crossing_strokes_into_quadrants() {
    let network = futureox_design_kernel::scene::Network {
        filled_faces: None,
        curve_modes: None,
        vertices: [
            ("a", 0., 0.),
            ("b", 100., 0.),
            ("c", 100., 100.),
            ("d", 0., 100.),
        ]
        .into_iter()
        .map(|(id, x, y)| futureox_design_kernel::scene::Vertex {
            id: id.into(),
            x,
            y,
        })
        .collect(),
        edges: [
            ("ab", "a", "b"),
            ("bc", "b", "c"),
            ("cd", "c", "d"),
            ("da", "d", "a"),
            ("ac", "a", "c"),
            ("bd", "b", "d"),
        ]
        .into_iter()
        .map(|(id, from, to)| futureox_design_kernel::scene::Edge {
            id: id.into(),
            from: from.into(),
            to: to.into(),
            c1: None,
            c2: None,
        })
        .collect(),
        fill_rule: "evenodd".into(),
    };
    let filled = vector_tools::fill_region(
        network,
        futureox_design_kernel::math::Point::new(50., 15.),
        false,
    )
    .unwrap();
    assert_eq!(
        filled.vertices.len(),
        5,
        "the crossing centre becomes a vertex"
    );
    assert_eq!(
        filled.edges.len(),
        8,
        "both diagonals split at the crossing"
    );
    let faces = filled.filled_faces.clone().unwrap();
    assert_eq!(faces.len(), 1);
    assert_eq!(
        faces[0].len(),
        3,
        "the clicked quadrant is one triangular face"
    );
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

fn first_sketch_page_json(bytes: &[u8]) -> Value {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    for idx in 0..zip.len() {
        let mut entry = zip.by_index(idx).unwrap();
        let name = entry.name().unwrap();
        if name.starts_with("pages/") && name.ends_with(".json") {
            let mut text = String::new();
            std::io::Read::read_to_string(&mut entry, &mut text).unwrap();
            return serde_json::from_str(&text).unwrap();
        }
    }
    panic!("missing pages/*.json in exported .sketch archive");
}

#[test]
fn sketch_rounded_rectangles_export_modern_corners_and_converted_flag_2366() {
    let doc = json!({
        "schemaVersion": 21,
        "id": "d",
        "name": "corners-2366",
        "nodes": {
            "uniform": {
                "id": "uniform",
                "name": "Uniform12",
                "kind": "rectangle",
                "transform": [1, 0, 0, 1, 16, 22],
                "width": 208,
                "height": 190,
                "radii": [12, 12, 12, 12],
                "cornerStyles": ["angled", "angled", "angled", "angled"],
                "fills": [{"kind": "solid", "color": "#625AFF"}]
            },
            "mixed": {
                "id": "mixed",
                "name": "MixedRadii",
                "kind": "rectangle",
                "transform": [1, 0, 0, 1, 240, 22],
                "width": 120,
                "height": 80,
                "radii": [12, 4, 8, 0],
                "fills": [{"kind": "solid", "color": "#2ECC71"}]
            },
            "sharp": {
                "id": "sharp",
                "name": "SharpRect",
                "kind": "rectangle",
                "transform": [1, 0, 0, 1, 0, 240],
                "width": 100,
                "height": 60,
                "radii": [0, 0, 0, 0],
                "fills": [{"kind": "solid", "color": "#E74C3C"}]
            }
        },
        "pages": [{"id": "p", "name": "Art", "background": "#ffffff", "children": ["uniform", "mixed", "sharp"]}]
    });
    let document: futureox_design_kernel::scene::Document = serde_json::from_value(doc).unwrap();
    let archive = export_sketch(&document).unwrap();
    let page = first_sketch_page_json(&archive);
    let layers = page["layers"].as_array().unwrap();
    let by_name = |name: &str| {
        layers
            .iter()
            .find(|l| l["name"].as_str() == Some(name))
            .unwrap()
    };

    let uniform = by_name("Uniform12");
    assert_eq!(uniform["_class"], "rectangle");
    assert_eq!(uniform["isClosed"], true);
    assert_eq!(uniform["fixedRadius"], 12.0);
    assert_eq!(uniform["hasConvertedToNewRoundCorners"], true);
    assert_eq!(
        uniform["style"]["corners"],
        json!({
            "_class": "MSImmutableStyleCorners",
            "style": 2,
            "radii": [12.0],
            "smoothing": 0.0,
            "prefersConcentric": false
        })
    );
    for pt in uniform["points"].as_array().unwrap() {
        assert_eq!(pt["cornerRadius"], 12.0);
    }

    let mixed = by_name("MixedRadii");
    assert_eq!(mixed["hasConvertedToNewRoundCorners"], true);
    assert_eq!(
        mixed["style"]["corners"]["radii"],
        json!([12.0, 4.0, 8.0, 0.0])
    );

    let sharp = by_name("SharpRect");
    assert!(sharp.get("hasConvertedToNewRoundCorners").is_none());
    assert!(sharp["style"].get("corners").is_none());
}

#[test]
fn fig_preserve3d_omits_ghost_perspective_and_layout_bounds_round_trip_2610_2612() {
    let doc = json!({
        "schemaVersion": 30,
        "id": "d",
        "name": "spatial-layout-fig",
        "nodes": {
            "p3d": {
                "id": "p3d",
                "name": "Preserve3DOnlyFrame",
                "kind": "frame",
                "width": 300,
                "height": 200,
                "spatial": {"preserve3d": true},
                "children": ["child3d"]
            },
            "child3d": {
                "id": "child3d",
                "kind": "rectangle",
                "width": 100,
                "height": 80,
                "spatial": {"pose": {"rotateX": 35.0, "rotateY": 0.0, "rotateZ": 0.0, "depth": 0.0, "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true}},
                "fills": [{"kind": "solid", "color": "#3498DB"}]
            },
            "stack": {
                "id": "stack",
                "name": "StackFrame",
                "kind": "frame",
                "width": 400,
                "height": 200,
                "layout": {
                    "mode": "horizontal",
                    "gap": 12,
                    "padding": [16, 16, 16, 16],
                    "bordersAffectLayout": true
                },
                "strokes": [{"paint": {"kind": "solid", "color": "#111111"}, "width": 4, "align": "inside"}],
                "children": ["item"]
            },
            "item": {
                "id": "item",
                "name": "StackChild1",
                "kind": "rectangle",
                "width": 120,
                "height": 60,
                "sizing": {
                    "width": "fill",
                    "height": "fixed",
                    "alignSelf": "center",
                    "minWidth": 80.0,
                    "maxWidth": 240.0
                },
                "fills": [{"kind": "solid", "color": "#E67E22"}]
            }
        },
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["p3d", "stack"]}]
    });
    let document: futureox_design_kernel::scene::Document = serde_json::from_value(doc).unwrap();
    let fig_bytes = futureox_design_kernel::fig::export_fig(&document).unwrap();
    let reopened = futureox_design_kernel::interop::import_fig(&fig_bytes).unwrap();
    let by_name = |name: &str| reopened.nodes.values().find(|n| n.name == name).unwrap();

    let p3d = by_name("Preserve3DOnlyFrame");
    let p3d_spatial = p3d.spatial.as_ref().expect("preserve3d survives");
    assert!(p3d_spatial.preserve3d);
    assert!(
        p3d_spatial.perspective.is_none(),
        "must not fabricate ghost 1000px perspective on preserve3d-only frame"
    );

    let stack = by_name("StackFrame");
    assert!(
        stack
            .layout
            .as_ref()
            .is_some_and(|l| l.borders_affect_layout),
        "bordersAffectLayout survives .fig round-trip"
    );
    let item = by_name("StackChild1");
    let item_sizing = item.sizing.as_ref().expect("sizing survives");
    assert_eq!(item_sizing.min_width, 80.0);
    assert_eq!(item_sizing.min_height, 0.01);
    assert_eq!(item_sizing.max_width, 240.0);
    assert_eq!(item_sizing.max_height, 1e7);

    let mut sketch_doc = document;
    sketch_doc.pages[0].children.retain(|id| id != "p3d");
    sketch_doc.nodes.remove("p3d");
    sketch_doc.nodes.remove("child3d");
    let sketch_bytes = export_sketch(&sketch_doc).unwrap();
    let page = first_sketch_page_json(&sketch_bytes);
    let stack_json = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["name"].as_str() == Some("StackFrame"))
        .unwrap();
    let child_json = &stack_json["layers"][0];
    assert_eq!(child_json["flexItem"]["_class"], "MSImmutableFlexItem");
    assert_eq!(child_json["flexItem"]["alignSelf"], 1);
    assert_eq!(child_json["minSize"], json!({"width": 80.0}));
    assert_eq!(child_json["maxSize"], json!({"width": 240.0}));

    let sketch_reopened = import_sketch_report(&sketch_bytes).unwrap().document;
    let sketch_item = sketch_reopened
        .nodes
        .values()
        .find(|n| n.name == "StackChild1")
        .unwrap();
    let sketch_sizing = sketch_item
        .sizing
        .as_ref()
        .expect("Sketch 2026 sizing survives");
    assert_eq!(
        serde_json::to_value(sketch_sizing.align_self).unwrap(),
        json!("center")
    );
    assert_eq!(sketch_sizing.min_width, 80.0);
    assert_eq!(sketch_sizing.max_width, 240.0);
}

#[test]
fn masking_auto_layout_hidden_chain_and_cross_format_contracts_2728() {
    let mut auto_layout_doc: futureox_design_kernel::scene::Document =
        serde_json::from_value(json!({
            "schemaVersion": 4,
            "id": "d",
            "name": "auto-layout-mask",
            "nodes": {
                "f": {
                    "id": "f",
                    "kind": "frame",
                    "width": 100,
                    "height": 100,
                    "layout": {"mode": "horizontal", "gap": 10, "padding": [0, 0, 0, 0]},
                    "children": ["mask", "child"]
                },
                "mask": {
                    "id": "mask",
                    "kind": "rectangle",
                    "transform": [1, 0, 0, 1, 0, 0],
                    "width": 50,
                    "height": 50,
                    "mask": true,
                    "maskType": "alpha",
                    "fills": [{"kind": "solid", "color": "#ffffff"}]
                },
                "child": rect("child", 0., 0., 50., 50., "#ff0000")
            },
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["f"]}]
        }))
        .unwrap();
    let fonts = futureox_design_kernel::font::Fonts::new();
    futureox_design_kernel::layout::resolve(&mut auto_layout_doc, &fonts).unwrap();
    let resolved_json = serde_json::to_value(&auto_layout_doc).unwrap();
    let image = render(&resolved_json, 100, 100);
    assert_eq!(
        pixel(&image, 100, 25, 25),
        [255, 0, 0, 255],
        "non-shape mask stays out-of-flow in Auto Layout so child renders inside mask coverage"
    );

    let hidden_chain = json!({
        "schemaVersion": 30,
        "id": "d",
        "name": "hidden-chain-mask",
        "nodes": {
            "f": {"id": "f", "kind": "frame", "width": 100, "height": 100, "children": ["mask", "photo"]},
            "mask": {
                "id": "mask",
                "kind": "rectangle",
                "transform": [1, 0, 0, 1, 25, 25],
                "width": 50,
                "height": 50,
                "visible": false,
                "mask": true,
                "maskType": "alpha",
                "maskChain": "start",
                "fills": [{"kind": "solid", "color": "#ffffff"}]
            },
            "photo": rect("photo", 0., 0., 100., 100., "#ff0000")
        },
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["f"]}]
    });
    let image = render(&hidden_chain, 100, 100);
    assert_eq!(
        pixel(&image, 100, 5, 5),
        [255, 0, 0, 255],
        "hidden Figma maskChain:start mask is not resurrected"
    );

    let unpainted_shape: futureox_design_kernel::scene::Document = serde_json::from_value(json!({
        "schemaVersion": 30,
        "id": "d",
        "name": "unpainted-shape-mask",
        "nodes": {
            "f": {"id": "f", "kind": "frame", "width": 100, "height": 100, "children": ["mask", "photo"]},
            "mask": {
                "id": "mask",
                "name": "ShapeMask",
                "kind": "rectangle",
                "width": 50,
                "height": 50,
                "mask": true,
                "maskType": "shape"
            },
            "photo": rect("photo", 0., 0., 100., 100., "#ff0000")
        },
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["f"]}]
    }))
    .unwrap();
    let fig_bytes = futureox_design_kernel::fig::export_fig(&unpainted_shape).unwrap();
    let fig_reopened = futureox_design_kernel::interop::import_fig(&fig_bytes).unwrap();
    let reopened_mask = fig_reopened
        .nodes
        .values()
        .find(|n| n.name == "ShapeMask")
        .unwrap();
    assert_eq!(reopened_mask.mask_type.as_deref(), Some("outline"));

    let break_doc: futureox_design_kernel::scene::Document = serde_json::from_value(json!({
        "schemaVersion": 30,
        "id": "d",
        "name": "break-fig-fail-closed",
        "nodes": {
            "f": {"id": "f", "kind": "frame", "width": 100, "height": 100, "children": ["mask", "c1", "c2"]},
            "mask": {"id": "mask", "kind": "rectangle", "width": 50, "height": 50, "mask": true, "maskType": "outline"},
            "c1": rect("c1", 0., 0., 100., 100., "#ff0000"),
            "c2": {
                "id": "c2",
                "kind": "rectangle",
                "width": 100,
                "height": 100,
                "maskChain": "break",
                "fills": [{"kind": "solid", "color": "#0000ff"}]
            }
        },
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["f"]}]
    }))
    .unwrap();
    assert!(
        futureox_design_kernel::fig::export_fig(&break_doc).is_err(),
        ".fig export fails closed on maskChain:break instead of silently stripping it"
    );

    let lum_doc: futureox_design_kernel::scene::Document = serde_json::from_value(json!({
        "schemaVersion": 4,
        "id": "d",
        "name": "lum-sketch-fail-closed",
        "nodes": {
            "f": {"id": "f", "kind": "frame", "width": 100, "height": 100, "children": ["mask", "c1"]},
            "mask": {
                "id": "mask",
                "kind": "rectangle",
                "width": 50,
                "height": 50,
                "mask": true,
                "maskType": "luminance",
                "fills": [{"kind": "solid", "color": "#ffffff"}]
            },
            "c1": rect("c1", 0., 0., 100., 100., "#ff0000")
        },
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["f"]}]
    }))
    .unwrap();
    assert!(
        export_sketch(&lum_doc).is_err(),
        ".sketch export fails closed on luminance masks instead of corrupting into shape"
    );
}
