//! #5640 — a Figma Section's rounded corners must survive FIG -> Sketch ->
//! reopen on the real `prototyping.fig` fixture.
//!
//! The Overlays page Section at (1600, -100) carries a 2px corner radius and a
//! 1px inside black-10% stroke. Sketch stores container corners on
//! `style.corners` for Frames, Graphics and Sections. Export/import previously
//! dropped Section radii, turning the rounded corners square and changing the
//! two reported corner pixels at the 256x256 issue viewport.

use futureox_design_kernel::{
    Engine, RenderOptions,
    interop::{export_sketch_report, import_fig, import_sketch_report, read_zip_public},
    scene::Document,
};
use serde_json::json;

const WIDTH: u32 = 256;
const HEIGHT: u32 = 256;
const ZOOM: f64 = 0.22300469483568075;
// Issue viewport framing that places the Section's two left corners on
// (158, 2) and (158, 247).
const VIEW_X: f64 = -198.05751173708921;
const VIEW_Y: f64 = 25.050469483568076;

fn render(document: &Document, page: &str) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(document).unwrap())
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": page,
        "width": WIDTH,
        "height": HEIGHT,
        "view": {"x": VIEW_X, "y": VIEW_Y, "zoom": ZOOM},
        "transparent": true,
        "grid": false,
        "rasterProfile": "figma"
    }))
    .unwrap();
    engine.render(&options).unwrap()
}

fn pixel(bytes: &[u8], x: usize, y: usize) -> [u8; 4] {
    let index = (y * WIDTH as usize + x) * 4;
    bytes[index..index + 4].try_into().unwrap()
}

#[test]
fn fig_section_corners_keep_every_pixel_across_sketch_reopen() {
    let source = import_fig(include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping.fig"
    ))
    .unwrap();
    let page = source
        .pages
        .iter()
        .find(|page| page.name == "Overlays")
        .unwrap();
    let section = source
        .nodes
        .values()
        .find(|node| node.kind == "section")
        .unwrap();
    assert_eq!(section.name, "Section");
    assert_eq!(section.transform.0[4..], [1600., -100.]);
    assert_eq!(section.radii, [2.; 4]);

    let before = render(&source, &page.id);
    assert_eq!(
        pixel(&before, 158, 2),
        [0, 0, 0, 0],
        "issue viewport top-left corner pixel"
    );
    assert_eq!(
        pixel(&before, 158, 247),
        [243, 243, 243, 48],
        "issue viewport bottom-left corner pixel"
    );

    let (sketch, _) = export_sketch_report(&source).unwrap();
    let files = read_zip_public(&sketch).unwrap();
    let exported = files
        .iter()
        .filter(|(path, _)| path.starts_with("pages/") && path.ends_with(".json"))
        .map(|(_, bytes)| serde_json::from_slice::<serde_json::Value>(bytes).unwrap())
        .find(|page| page["name"] == "Overlays")
        .expect("exported Overlays page");
    let layer = exported["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["name"] == "Section")
        .expect("exported Section layer");
    assert_eq!(layer["_class"], "group");
    assert_eq!(layer["groupBehavior"], 4);
    assert_eq!(
        layer["style"]["corners"]["_class"],
        "MSImmutableStyleCorners"
    );
    assert_eq!(layer["style"]["corners"]["radii"], json!([2.]));

    let reopened = import_sketch_report(&sketch).unwrap().document;
    let reopened_section = &reopened.nodes[&section.id];
    assert_eq!(reopened_section.kind, "section");
    assert_eq!(reopened_section.radii, [2.; 4]);
    let after = render(&reopened, &page.id);
    let differing = before
        .chunks_exact(4)
        .zip(after.chunks_exact(4))
        .filter(|(a, b)| a != b)
        .count();
    assert_eq!(
        differing, 0,
        "FIG -> Sketch -> reopen changed {differing} pixels"
    );
    assert_eq!(pixel(&after, 158, 2), [0, 0, 0, 0]);
    assert_eq!(pixel(&after, 158, 247), [243, 243, 243, 48]);
}
