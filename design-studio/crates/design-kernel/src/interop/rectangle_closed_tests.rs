//! Issue #1777. Futureox-authored rectangles must export Sketch `isClosed: true`.
//!
//! `sketch::CurveContour` treats a missing flag as open (four vertices, three
//! segments, no return to the first point). That is the vector network Figma
//! Desktop built from the unfixed export, which straightened the two corners
//! on the missing edge. Official Sketch still paints the rectangle class as
//! closed and writes `isClosed: true` on re-save. An authored open chain must
//! stay `isClosed: false`.

use super::{export_sketch, import_sketch_report, read_zip, sketch_binding, write_zip};
use crate::math::Transform;
use crate::scene::{Document, Edge, Network, Node, Vertex};
use crate::sketch::{CurveContour, Document as SketchDocument, PathSink, Point};
use serde_json::{Value, json};

const FRAME: &str = "10000000-0000-4000-8000-000000000010";
const ROUNDED: &str = "10000000-0000-4000-8000-000000000011";
const SOLID: &str = "10000000-0000-4000-8000-000000000012";
const CARD: &str = "10000000-0000-4000-8000-000000000013";
const VEIL: &str = "10000000-0000-4000-8000-000000000014";
const OPEN: &str = "10000000-0000-4000-8000-000000000015";
const CLOSED_PATH: &str = "10000000-0000-4000-8000-000000000016";

fn chain(points: &[(f64, f64)], closed: bool) -> Network {
    let vertices = points
        .iter()
        .enumerate()
        .map(|(index, (x, y))| Vertex {
            id: format!("v{index}"),
            x: *x,
            y: *y,
        })
        .collect::<Vec<_>>();
    let count = points.len();
    let edges = (0..if closed { count } else { count - 1 })
        .map(|index| Edge {
            id: format!("e{index}"),
            from: format!("v{index}"),
            to: format!("v{}", (index + 1) % count),
            c1: None,
            c2: None,
        })
        .collect();
    Network {
        filled_faces: None,
        curve_modes: None,
        vertices,
        edges,
        fill_rule: "nonzero".into(),
    }
}

fn placed(id: &str, kind: &str, at: [f64; 2], size: [f64; 2], fill: &str) -> Value {
    json!({
        "id": id,
        "kind": kind,
        "name": id,
        "transform": [1, 0, 0, 1, at[0], at[1]],
        "width": size[0],
        "height": size[1],
        "fills": [{"kind": "solid", "color": fill, "visible": true}]
    })
}

fn composite() -> Document {
    let mut rounded = placed(ROUNDED, "rectangle", [16., 16.], [106., 109.], "#2255ff");
    rounded["radii"] = json!([20., 20., 20., 20.]);
    let mut solid = placed(SOLID, "rectangle", [140., 20.], [48., 36.], "#112233");
    solid["radii"] = json!([0., 0., 0., 0.]);
    let mut card = placed(CARD, "rectangle", [210., 18.], [100., 80.], "#ffffff");
    card["radii"] = json!([8., 12., 4., 16.]);
    let mut veil = placed(VEIL, "rectangle", [330., 28.], [80., 50.], "#000000");
    veil["opacity"] = json!(0.45);
    let mut open = placed(OPEN, "vector", [420., 40.], [50., 30.], "#111111");
    open["fills"] = json!([]);
    open["network"] =
        serde_json::to_value(chain(&[(0., 0.), (50., 0.), (50., 30.), (0., 30.)], false)).unwrap();
    open["strokes"] =
        json!([{"paint": {"kind": "solid", "color": "#111111"}, "width": 2., "align": "center"}]);
    let mut closed = placed(CLOSED_PATH, "vector", [140., 90.], [24., 24.], "#cc3300");
    closed["network"] =
        serde_json::to_value(chain(&[(0., 24.), (12., 0.), (24., 24.)], true)).unwrap();
    let frame = json!({
        "id": FRAME,
        "kind": "frame",
        "name": "Render reference",
        "width": 480.,
        "height": 150.,
        "clip": true,
        "fills": [{"kind": "solid", "color": "#eef3fa", "visible": true}],
        "children": [ROUNDED, SOLID, CARD, VEIL, OPEN, CLOSED_PATH]
    });
    let mut nodes = serde_json::Map::new();
    for node in [frame, rounded, solid, card, veil, open, closed] {
        nodes.insert(node["id"].as_str().unwrap().to_owned(), node);
    }
    serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "orbit-corners",
        "name": "Orbit corners",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": [FRAME]}],
        "nodes": nodes
    }))
    .unwrap()
}

fn page_layers(bytes: &[u8]) -> Vec<Value> {
    let files = read_zip(bytes).unwrap();
    let document: Value = serde_json::from_slice(files.get("document.json").unwrap()).unwrap();
    let reference = document["pages"][0]["_ref"].as_str().unwrap();
    let name = if reference.ends_with(".json") {
        reference.to_owned()
    } else {
        format!("{reference}.json")
    };
    let page: Value = serde_json::from_slice(files.get(&name).unwrap()).unwrap();
    page["layers"].as_array().unwrap().clone()
}

fn find_layer<'a>(layers: &'a [Value], id: &str) -> Option<&'a Value> {
    for layer in layers {
        if layer["do_objectID"] == id {
            return Some(layer);
        }
        if let Some(children) = layer["layers"].as_array()
            && let Some(found) = find_layer(children, id)
        {
            return Some(found);
        }
    }
    None
}

fn layer<'a>(layers: &'a [Value], id: &str) -> &'a Value {
    find_layer(layers, id).unwrap_or_else(|| panic!("missing layer {id}"))
}

struct Trace {
    start: Point,
    last: Point,
    segments: usize,
    closed: bool,
    moved: bool,
}

impl PathSink for Trace {
    type Error = String;

    fn move_to(&mut self, point: Point) -> Result<(), String> {
        assert!(!self.moved, "a rectangle contour has one subpath");
        self.moved = true;
        self.start = point;
        self.last = point;
        Ok(())
    }

    fn line_to(&mut self, point: Point) -> Result<(), String> {
        self.segments += 1;
        self.last = point;
        Ok(())
    }

    fn cubic_to(&mut self, _: Point, _: Point, end: Point) -> Result<(), String> {
        self.segments += 1;
        self.last = end;
        Ok(())
    }

    fn close(&mut self) -> Result<(), String> {
        assert!(!self.closed);
        self.closed = true;
        Ok(())
    }
}

fn trace_as_path(bytes: &[u8], id: &str) -> Trace {
    let mut files = read_zip(bytes).unwrap();
    let document: Value = serde_json::from_slice(files.get("document.json").unwrap()).unwrap();
    let reference = document["pages"][0]["_ref"].as_str().unwrap();
    let name = if reference.ends_with(".json") {
        reference.to_owned()
    } else {
        format!("{reference}.json")
    };
    let mut page: Value = serde_json::from_slice(files.get(&name).unwrap()).unwrap();
    fn mark(layer: &mut Value, id: &str) -> bool {
        if layer["do_objectID"] == id {
            // Figma turns the rectangle point list into a vector network and
            // reads the same isClosed field. Do not invent the flag here.
            layer["_class"] = json!("shapePath");
            return true;
        }
        if let Some(children) = layer.get_mut("layers").and_then(Value::as_array_mut) {
            return children.iter_mut().any(|child| mark(child, id));
        }
        false
    }
    assert!(mark(&mut page, id), "rectangle {id} was not in the export");
    files.insert(name, serde_json::to_vec(&page).unwrap());
    let entries = files.into_iter().collect::<Vec<_>>();
    let sketch = SketchDocument::from_sketch(&write_zip(&entries).unwrap()).unwrap();
    let contour = CurveContour::from_layer(sketch.layer(id).unwrap()).unwrap();
    let mut trace = Trace {
        start: [0., 0.],
        last: [0., 0.],
        segments: 0,
        closed: false,
        moved: false,
    };
    contour.emit(&mut trace).unwrap();
    assert_eq!(contour.is_closed(), trace.closed);
    trace
}

fn radii_of(layer: &Value) -> Vec<f64> {
    layer["points"]
        .as_array()
        .unwrap()
        .iter()
        .map(|point| point["cornerRadius"].as_f64().unwrap())
        .collect()
}

fn render_rounded(node: &Node) -> Vec<u8> {
    let mut lone = node.clone();
    lone.transform = Transform::default();
    lone.children.clear();
    lone.opacity = 1.;
    let mut nodes = serde_json::Map::new();
    nodes.insert(lone.id.clone(), serde_json::to_value(&lone).unwrap());
    let doc = json!({
        "schemaVersion": 16,
        "id": "rounded-only",
        "name": "rounded",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": [lone.id]}],
        "nodes": nodes
    });
    let mut engine = crate::Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    engine
        .render(&crate::RenderOptions {
            page_id: "p".into(),
            width: 106,
            height: 109,
            pdf_media_width: None,
            pdf_media_height: None,
            view: crate::View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: crate::fidelity::RasterProfile::FigmaSoftware,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap()
}

fn pixel(pixels: &[u8], x: u32, y: u32) -> [u8; 4] {
    let index = ((y * 106 + x) * 4) as usize;
    pixels[index..index + 4].try_into().unwrap()
}

fn assert_four_rounded_corners(pixels: &[u8]) {
    for (x, y) in [(0, 0), (105, 0), (0, 108), (105, 108)] {
        let sample = pixel(pixels, x, y);
        assert_eq!(
            sample[3], 0,
            "corner ({x},{y}) must stay outside the radius, got {sample:?}"
        );
    }
    for (x, y, side) in [(0, 54, "left"), (105, 54, "right"), (53, 54, "center")] {
        let sample = pixel(pixels, x, y);
        assert_eq!(sample[3], 255, "{side} sample {sample:?} must stay filled");
        assert!(
            sample[2] > sample[0] && sample[2] > sample[1],
            "{side} sample {sample:?} must stay blue"
        );
    }
}

#[test]
fn rounded_rectangles_export_a_closed_contour_and_open_paths_stay_open() {
    let doc = composite();
    let bytes = export_sketch(&doc).unwrap();
    let layers = page_layers(&bytes);
    let frame = layer(&layers, FRAME);
    assert_eq!(frame["_class"], "artboard");
    assert!(
        frame.get("isClosed").is_none(),
        "a frame is not a path contour"
    );

    let rounded = layer(&layers, ROUNDED);
    assert_eq!(rounded["_class"], "rectangle");
    assert_eq!(rounded["isClosed"], true);
    assert_eq!(rounded["frame"]["width"], 106.);
    assert_eq!(rounded["frame"]["height"], 109.);
    assert_eq!(rounded["fixedRadius"], 20.);
    assert_eq!(radii_of(rounded), vec![20., 20., 20., 20.]);
    assert_eq!(rounded["style"]["fills"][0]["isEnabled"], true);
    let rounded_trace = trace_as_path(&bytes, ROUNDED);
    assert!(rounded_trace.closed);
    assert_eq!(
        rounded_trace.segments, 4,
        "the return edge must be the fourth segment"
    );
    assert_eq!(rounded_trace.last, rounded_trace.start);

    for id in [SOLID, CARD, VEIL] {
        let rectangle = layer(&layers, id);
        assert_eq!(rectangle["_class"], "rectangle");
        assert_eq!(rectangle["isClosed"], true);
        assert_eq!(rectangle["points"].as_array().unwrap().len(), 4);
        let trace = trace_as_path(&bytes, id);
        assert!(trace.closed);
        assert_eq!(trace.segments, 4);
        assert_eq!(trace.last, trace.start);
    }
    assert_eq!(radii_of(layer(&layers, CARD)), vec![8., 12., 4., 16.]);
    assert_eq!(radii_of(layer(&layers, SOLID)), vec![0., 0., 0., 0.]);

    let open = layer(&layers, OPEN);
    assert_eq!(open["_class"], "shapePath");
    assert_eq!(open["isClosed"], false);
    assert_eq!(open["points"].as_array().unwrap().len(), 4);
    let open_trace = trace_as_path(&bytes, OPEN);
    assert!(!open_trace.closed);
    assert_eq!(open_trace.segments, 3);
    assert_ne!(open_trace.last, open_trace.start);

    let closed = layer(&layers, CLOSED_PATH);
    assert_eq!(closed["_class"], "shapePath");
    assert_eq!(closed["isClosed"], true);
    let closed_trace = trace_as_path(&bytes, CLOSED_PATH);
    assert!(closed_trace.closed);
    assert_eq!(closed_trace.segments, 3);
    assert_eq!(closed_trace.last, closed_trace.start);

    let report = import_sketch_report(&bytes).unwrap();
    let admitted = &report.document.nodes[ROUNDED];
    assert_eq!(admitted.kind, "rectangle");
    assert_eq!(admitted.width, 106.);
    assert_eq!(admitted.height, 109.);
    assert_eq!(admitted.radii, [20., 20., 20., 20.]);
    assert!(admitted.bindings.get("sketchOpenPath").is_none());
    assert_eq!(report.document.nodes[CARD].radii, [8., 12., 4., 16.]);
    let open_node = &report.document.nodes[OPEN];
    assert_eq!(open_node.kind, "vector");
    // Sketch source flags move into document metadata after admission. The
    // editable network keeps the chain open: four vertices and three edges.
    assert_eq!(
        sketch_binding(&report.document, open_node, "sketchOpenPath"),
        Some("true")
    );
    let open_network = open_node.network.as_ref().unwrap();
    assert_eq!(open_network.vertices.len(), 4);
    assert_eq!(open_network.edges.len(), 3);
    let closed_node = &report.document.nodes[CLOSED_PATH];
    assert!(sketch_binding(&report.document, closed_node, "sketchOpenPath").is_none());
    assert_eq!(closed_node.network.as_ref().unwrap().edges.len(), 3);

    let authored = render_rounded(&doc.nodes[ROUNDED]);
    let reopened = render_rounded(admitted);
    assert_four_rounded_corners(&authored);
    assert_four_rounded_corners(&reopened);
    assert_eq!(authored, reopened);

    let again = export_sketch(&report.document).unwrap();
    let again_layers = page_layers(&again);
    assert_eq!(layer(&again_layers, ROUNDED)["isClosed"], true);
    assert_eq!(
        radii_of(layer(&again_layers, ROUNDED)),
        vec![20., 20., 20., 20.]
    );
    assert_eq!(layer(&again_layers, OPEN)["isClosed"], false);
    assert_eq!(layer(&again_layers, CLOSED_PATH)["isClosed"], true);
}

#[test]
fn legacy_fixed_radius_renders_with_the_same_coverage_as_style_corners() {
    let bytes = export_sketch(&composite()).unwrap();
    let modern = import_sketch_report(&bytes).unwrap().document;
    let mut entries: Vec<_> = read_zip(&bytes).unwrap().into_iter().collect();
    let page_file = entries
        .iter()
        .position(|(name, _)| name.starts_with("pages/") && name.ends_with(".json"))
        .unwrap();
    let mut page: Value = serde_json::from_slice(&entries[page_file].1).unwrap();
    let layers = page["layers"][0]["layers"].as_array_mut().unwrap();
    let rounded = layers
        .iter_mut()
        .find(|layer| layer["do_objectID"] == ROUNDED)
        .unwrap();
    assert_eq!(rounded["fixedRadius"], 20.);
    assert!(
        rounded["style"]
            .as_object_mut()
            .unwrap()
            .remove("corners")
            .is_some()
    );
    entries[page_file].1 = serde_json::to_vec(&page).unwrap();
    let legacy = import_sketch_report(&write_zip(&entries).unwrap())
        .unwrap()
        .document;
    let receipt = crate::sketch_round::IMPLICIT_RECEIPT;
    assert_eq!(
        sketch_binding(&legacy, &legacy.nodes[ROUNDED], receipt),
        Some("20")
    );
    assert_eq!(
        sketch_binding(&legacy, &legacy.nodes[ROUNDED], crate::sketch_round::RECEIPT),
        None
    );
    let exported = page_layers(&export_sketch(&legacy).unwrap());
    let reopened = layer(&exported, ROUNDED);
    assert_eq!(reopened["fixedRadius"], 20.);
    assert!(reopened["style"].get("corners").is_none());
    let mut edited = legacy.clone();
    edited.nodes.get_mut(ROUNDED).unwrap().radii = [21.; 4];
    let exported = page_layers(&export_sketch(&edited).unwrap());
    assert_eq!(layer(&exported, ROUNDED)["style"]["corners"]["radii"], json!([21.]));
    let render = |document: &Document| {
        let mut engine = crate::Engine::new();
        engine
            .load_document(&serde_json::to_string(document).unwrap())
            .unwrap();
        let request = serde_json::from_value(json!({
            "pageId": document.pages[0].id, "nodeIds": [FRAME], "scale": 1,
            "bounds": {"x": 0, "y": 0, "width": 480, "height": 150},
        }))
        .unwrap();
        let png = engine.render_region_png(&request).unwrap();
        image::load_from_memory(&png).unwrap().into_rgba8()
    };
    assert_eq!(render(&legacy), render(&modern));

    let rounded = page["layers"][0]["layers"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|layer| layer["do_objectID"] == ROUNDED)
        .unwrap();
    rounded["fixedRadius"] = json!(21.);
    entries[page_file].1 = serde_json::to_vec(&page).unwrap();
    let inconsistent = import_sketch_report(&write_zip(&entries).unwrap())
        .unwrap()
        .document;
    assert_eq!(
        sketch_binding(&inconsistent, &inconsistent.nodes[ROUNDED], receipt),
        None
    );
}
