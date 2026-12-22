//! End-to-end native Rust regression for #5140:
//! Full-artboard `117.sketch` -> `fig::export_fig` -> `fig::import_fig_native`
//! produces 0/102,400 changed pixels at the exact 320x320 Figma raster profile
//! camera on both original and moved (13, 9) artboards (with cold `.fd` roundtrip
//! and Sketch export zero-diff control).
use futureox_design_kernel::{
    Engine, RenderOptions, View, binfmt,
    fidelity::RasterProfile,
    fig, interop,
    scene::{Document, Node},
};

fn fixture_117_bytes() -> Vec<u8> {
    std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../testing/fixtures/user-regression-20261109/117.sketch"
    ))
    .unwrap()
}

fn font_bytes() -> Vec<u8> {
    std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap()
}

fn find_artboard_117(doc: &Document) -> (String, &Node) {
    for page in &doc.pages {
        for id in &page.children {
            if let Some(node) = doc.nodes.get(id)
                && node.visible
                && !node.locked
                && node.name == "117"
            {
                return (page.name.clone(), node);
            }
        }
    }
    panic!("artboard 117 not found");
}

fn camera_for(board: &Node) -> View {
    let zoom = (225.0 / board.width.max(board.height)).min(2.0);
    View {
        zoom,
        x: 30.0 - board.transform.0[4] * zoom,
        y: 30.0 - board.transform.0[5] * zoom,
    }
}

fn render_320(doc: &Document, page_name: &str, view: View, font: &[u8]) -> Vec<u8> {
    let page = doc
        .pages
        .iter()
        .find(|p| p.name == page_name)
        .expect("page not found");
    let mut engine = Engine::new();
    engine.load_font(font).unwrap();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    engine
        .render(&RenderOptions {
            page_id: page.id.clone(),
            width: 320,
            height: 320,
            view,
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Figma,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap()
}

fn diff_rgba(a: &[u8], b: &[u8]) -> (usize, u8, u8) {
    assert_eq!(a.len(), b.len());
    let mut changed = 0usize;
    let mut max_rgb = 0u8;
    let mut max_alpha = 0u8;
    for (pa, pb) in a.chunks_exact(4).zip(b.chunks_exact(4)) {
        let dr = pa[0].abs_diff(pb[0]);
        let dg = pa[1].abs_diff(pb[1]);
        let db = pa[2].abs_diff(pb[2]);
        let da = pa[3].abs_diff(pb[3]);
        if dr > 0 || dg > 0 || db > 0 || da > 0 {
            changed += 1;
            max_rgb = max_rgb.max(dr).max(dg).max(db);
            max_alpha = max_alpha.max(da);
        }
    }
    (changed, max_rgb, max_alpha)
}

#[test]
fn issue_5140_117_sketch_full_artboard_fig_roundtrip_is_pixel_exact() {
    let font = font_bytes();
    let source = interop::import_sketch_report(&fixture_117_bytes())
        .unwrap()
        .document;
    source.validate().unwrap();
    assert_eq!(source.nodes.len(), 752);

    // 1. Original artboard
    let (page_name, board) = find_artboard_117(&source);
    let board_id = board.id.clone();
    let orig_view = camera_for(board);
    let orig_base = render_320(&source, &page_name, orig_view, &font);

    let fig_bytes = fig::export_fig(&source).unwrap();
    let fig_doc = fig::import_fig_native(&fig_bytes).unwrap();
    fig_doc.validate().unwrap();
    assert_eq!(fig_doc.nodes.len(), 752);
    let orig_fig = render_320(&fig_doc, &page_name, orig_view, &font);
    assert_eq!(
        diff_rgba(&orig_base, &orig_fig),
        (0, 0, 0),
        "original 117.sketch -> FIG -> native import must have 0 pixel diff"
    );

    let sketch_doc = interop::import_sketch_report(&interop::export_sketch(&source).unwrap())
        .unwrap()
        .document;
    sketch_doc.validate().unwrap();
    let orig_sketch = render_320(&sketch_doc, &page_name, orig_view, &font);
    assert_eq!(diff_rgba(&orig_base, &orig_sketch), (0, 0, 0));

    // 2. Moved (+13, +9) artboard after cold .fd binary roundtrip
    let mut moved = source.clone();
    let target = moved.nodes.get_mut(&board_id).unwrap();
    target.transform.0[4] += 13.0;
    target.transform.0[5] += 9.0;
    let cold_moved = binfmt::decode(&binfmt::encode(&moved)).unwrap();
    cold_moved.validate().unwrap();
    let (_, moved_board) = find_artboard_117(&cold_moved);
    let moved_view = camera_for(moved_board);

    let moved_base = render_320(&cold_moved, &page_name, moved_view, &font);
    let moved_fig_doc = fig::import_fig_native(&fig::export_fig(&cold_moved).unwrap()).unwrap();
    moved_fig_doc.validate().unwrap();
    let moved_fig = render_320(&moved_fig_doc, &page_name, moved_view, &font);
    assert_eq!(
        diff_rgba(&moved_base, &moved_fig),
        (0, 0, 0),
        "moved (13, 9) 117.sketch -> FIG -> native import must have 0 pixel diff"
    );

    let moved_sketch_doc =
        interop::import_sketch_report(&interop::export_sketch(&cold_moved).unwrap())
            .unwrap()
            .document;
    let moved_sketch = render_320(&moved_sketch_doc, &page_name, moved_view, &font);
    assert_eq!(diff_rgba(&moved_base, &moved_sketch), (0, 0, 0));
}
