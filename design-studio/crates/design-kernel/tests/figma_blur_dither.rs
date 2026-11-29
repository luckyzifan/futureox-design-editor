//! Issue 1265. A flat Figma layer blur is not a flat byte: the root PNG
//! dithers that interior on the device lattice. The fractional halo is still
//! a separate 1–2 code tent residual and is not declared solved here.
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::{Value, json};

fn paint(color: &str) -> Value {
    json!({"kind":"solid","color":color,"opacity":1,"visible":true,"blend":"normal"})
}

fn render(doc: &Value) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    engine
        .render(&RenderOptions {
            page_id: "page".into(),
            width: 128,
            height: 128,
            view: View {
                x: 0.,
                y: 0.,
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
        .unwrap()
}

fn reference(name: &str) -> image::RgbaImage {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(format!(
        "../../../frontend/design-client/public/fidelity/{name}.png"
    ));
    image::load_from_memory(&std::fs::read(path).unwrap())
        .unwrap()
        .to_rgba8()
}

fn gap(actual: &[u8], expected: &image::RgbaImage) -> (usize, u8) {
    let mut pixels = 0usize;
    let mut max = 0u8;
    for (actual_px, expected_px) in actual.chunks_exact(4).zip(expected.pixels()) {
        let delta = (0..4)
            .map(|channel| actual_px[channel].abs_diff(expected_px.0[channel]))
            .max()
            .unwrap();
        if delta > 0 {
            pixels += 1;
            max = max.max(delta);
        }
    }
    (pixels, max)
}

fn frame(children: Value, nodes: Vec<Value>) -> Value {
    let mut all = vec![json!({
        "id": "frame", "kind": "frame", "transform": [1, 0, 0, 1, 0, 0],
        "width": 128, "height": 128, "clip": true, "children": children,
        "fills": [paint("#ffffff")],
    })];
    all.extend(nodes);
    let mut map = serde_json::Map::new();
    for node in all {
        map.insert(node["id"].as_str().unwrap().to_owned(), node);
    }
    json!({
        "schemaVersion": 2, "id": "doc", "name": "fixture",
        "pages": [{"id": "page", "name": "page", "background": "#f5f5f5", "children": ["frame"]}],
        "nodes": map,
    })
}

fn effect(kind: &str) -> Value {
    json!({
        "kind": kind, "visible": true, "radius": 4, "x": 0, "y": 4,
        "spread": 0, "color": "#000000", "opacity": 0.25,
    })
}

#[test]
fn flat_group_blur_interior_matches_the_root_png() {
    let blur = frame(
        json!(["group"]),
        vec![
            json!({
                "id": "group", "kind": "group", "clip": false,
                "transform": [1, 0, 0, 1, 8.125, 8.125], "width": 60.4, "height": 60.6,
                "children": ["blue"], "effects": [effect("blur")],
            }),
            json!({
                "id": "blue", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 0, 0], "width": 60.4, "height": 60.6,
                "fills": [paint("#4477dd")],
            }),
        ],
    );
    let actual = render(&blur);
    let png = reference("group-blur");
    let (_pixels, max) = gap(&actual, &png);
    assert!(max <= 2, "fringe grew past the previous tent error: {max}");
    for y in 16..60 {
        for x in 16..60 {
            let i = (y * 128 + x) * 4;
            assert_eq!(
                actual[i..i + 4],
                png.as_raw()[i..i + 4],
                "flat blur interior {x},{y}"
            );
        }
    }
}

#[test]
fn sharp_rectangle_and_layer_blur_max_stay_put() {
    let rectangle = frame(
        json!(["shape"]),
        vec![json!({
            "id": "shape", "kind": "rectangle",
            "transform": [1, 0, 0, 1, 8.125, 8.125], "width": 20.4, "height": 12.6,
            "fills": [paint("#000000")],
        })],
    );
    let (pixels, max) = gap(&render(&rectangle), &reference("rectangle"));
    assert_eq!((pixels, max), (0, 0));

    let layer = frame(
        json!(["shape"]),
        vec![json!({
            "id": "shape", "kind": "rectangle",
            "transform": [1, 0, 0, 1, 32, 32], "width": 64, "height": 48,
            "fills": [paint("#4477dd")], "effects": [effect("blur")],
        })],
    );
    let (_pixels, max) = gap(&render(&layer), &reference("layer-blur"));
    assert!(
        max <= 1,
        "layer-blur max moved above the #282 baseline: {max}"
    );
}
