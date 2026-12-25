//! #5140 — 117.sketch Sketch → FIG → import must keep the exact source render.
//!
//! The FIG wire cannot encode several authored properties directly: paragraph
//! fixed line heights, fallback font weights when a retained Sketch font name
//! differs, Sketch background-blur / shadow flags, and zero-offset edge handle
//! presence. They ride the bounded Futureox `meta.json` retention sidecar so
//! `canvas.fig` stays byte-compatible while a reopen keeps both rendering and
//! authored semantics.
use futureox_design_kernel::scene::Document;
use futureox_design_kernel::{Engine, RenderOptions, fig, interop, math::Point};
use serde_json::json;

fn render(doc: &Document, page_id: &str, options: &RenderOptions) -> Vec<u8> {
    let mut engine = Engine::new();
    let font = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
    engine.load_font(&std::fs::read(font).unwrap()).unwrap();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let mut options = options.clone();
    options.page_id = page_id.to_owned();
    engine.render(&options).unwrap()
}

#[test]
fn issue_5140_117_sketch_fig_roundtrip_preserves_pixels_and_authored_text_effect_network() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../testing/fixtures/user-regression-20261109/117.sketch");
    let bytes = std::fs::read(path).unwrap();
    if bytes.starts_with(b"version https://git-lfs.github.com") {
        eprintln!("SKIPPED: 117.sketch is an unmaterialized LFS pointer");
        return;
    }
    let source = interop::import_sketch_report(&bytes).unwrap().document;
    source.validate().unwrap();
    assert_eq!(source.nodes.len(), 752);

    let (page_id, board) = source
        .pages
        .iter()
        .find_map(|page| {
            page.children.iter().find_map(|id| {
                let node = source.nodes.get(id)?;
                (node.name == "117" && node.visible && !node.locked)
                    .then(|| (page.id.clone(), node.clone()))
            })
        })
        .expect("117 board");
    assert_eq!(board.children.len(), 132);
    let zoom = 2.0_f64.min(225.0 / board.width.max(board.height));
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": page_id,
        "width": 320,
        "height": 320,
        "view": {
            "x": 30.0 - board.transform.0[4] * zoom,
            "y": 30.0 - board.transform.0[5] * zoom,
            "zoom": zoom
        },
        "transparent": true,
        "grid": false,
        "rasterProfile": "figma"
    }))
    .unwrap();
    let baseline = render(&source, &page_id, &options);
    assert_eq!(baseline.len(), 320 * 320 * 4);
    assert!(
        baseline.iter().any(|&b| b != 0),
        "source Sketch render must be non-empty"
    );

    let fig_bytes = interop::export_fig(&source).unwrap();
    let reopened = interop::import_fig(&fig_bytes).unwrap();
    reopened.validate().unwrap();
    assert_eq!(reopened.nodes.len(), 752);
    let page_name = source
        .pages
        .iter()
        .find(|page| page.id == page_id)
        .unwrap()
        .name
        .clone();
    let reopened_page = reopened
        .pages
        .iter()
        .find(|page| page.name == page_name)
        .expect("reopened 117 page");
    assert_eq!(
        render(&reopened, &reopened_page.id, &options),
        baseline,
        "FIG reopen changed source pixels"
    );

    let fallback_weight = |doc: &Document| {
        let node = doc
            .nodes
            .values()
            .find(|node| node.kind == "text" && node.name == "14:37:30")
            .expect("clock text");
        (
            node.text_style.as_ref().unwrap().weight,
            node.text_runs.iter().map(|run| run.weight).collect::<Vec<_>>(),
            node.text_runs[0]
                .paragraph
                .as_ref()
                .map(|p| (p.minimum_line_height, p.maximum_line_height)),
        )
    };
    let source_weight = fallback_weight(&source);
    assert_eq!(source_weight.0, 400.0);
    assert_eq!(source_weight.1, vec![None]);
    assert_eq!(
        fallback_weight(&reopened),
        source_weight,
        "fallback weight and fixed paragraph line height must survive FIG reopen"
    );
    let wrapped = |doc: &Document| {
        doc.nodes
            .values()
            .find(|node| node.kind == "text" && node.name == "精品可视化素材淘宝店")
            .and_then(|node| node.text_style.as_ref())
            .is_some_and(|style| style.wrap)
    };
    assert!(wrapped(&source));
    assert!(wrapped(&reopened), "bounded auto-width wrap must survive FIG reopen");

    let backdrop = |doc: &Document| {
        doc.nodes
            .values()
            .find(|node| node.name == "矩形 5")
            .and_then(|node| node.effects.first())
            .map(|effect| (effect.kind.clone(), effect.sketch_backdrop))
    };
    assert_eq!(backdrop(&source), Some(("background-blur".into(), true)));
    assert_eq!(
        backdrop(&reopened),
        backdrop(&source),
        "Sketch background blur flag must survive FIG reopen"
    );

    let handles = |doc: &Document| {
        let node = doc.nodes.values().find(|node| node.name == "椭圆 53").unwrap();
        let network = node.network.as_ref().unwrap();
        let edge = &network.edges[4];
        let vertex = &network.vertices[4];
        (edge.c1, edge.c2, Point::new(vertex.x, vertex.y))
    };
    let source_handles = handles(&source);
    assert_eq!(source_handles.0, Some(Point::new(7., 0.)));
    assert_eq!(source_handles.1, None);
    assert_eq!(handles(&reopened), source_handles);

    let (sketch_bytes, _) = interop::export_sketch_report(&source).unwrap();
    let sketch_round = interop::import_sketch_report(&sketch_bytes)
        .unwrap()
        .document;
    assert_eq!(sketch_round.nodes.len(), 752);
    let sketch_page = sketch_round
        .pages
        .iter()
        .find(|page| page.name == page_name)
        .unwrap();
    assert_eq!(
        render(&sketch_round, &sketch_page.id, &options),
        baseline,
        "Sketch control roundtrip must stay pixel-identical"
    );

    // The canvas wire itself stays compatible; retention lives in meta.json.
    let files = interop::read_zip_public(&fig_bytes).unwrap();
    assert!(files["canvas.fig"].starts_with(b"fig-kiwi"));
    let meta: serde_json::Value = serde_json::from_slice(&files["meta.json"]).unwrap();
    assert_eq!(meta["generator"], "futureox-design");
    assert!(meta.get("futureox_text_weights").is_some());
    assert!(meta.get("futureox_text_paragraph_fixed").is_some());
    assert!(meta.get("futureox_effect_flags").is_some());
    assert!(meta.get("futureox_network_handles").is_some());
    // Round-trip through the native parser too.
    assert_eq!(
        fig::import_fig_native(&fig_bytes).unwrap().nodes.len(),
        752
    );
}

#[test]
fn issue_6172_117_sketch_cpu_source_digest_matches_verified_exact_curve_tangent_oracle() {
    use sha2::{Digest, Sha256};

    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../testing/fixtures/user-regression-20261109/117.sketch");
    let bytes = std::fs::read(path).unwrap();
    if bytes.starts_with(b"version https://git-lfs.github.com") {
        eprintln!("SKIPPED: 117.sketch is an unmaterialized LFS pointer");
        return;
    }
    let source = interop::import_sketch_report(&bytes).unwrap().document;
    let (page_id, board) = source
        .pages
        .iter()
        .find_map(|page| {
            page.children.iter().find_map(|id| {
                let node = source.nodes.get(id)?;
                (node.name == "117" && node.visible && !node.locked)
                    .then(|| (page.id.clone(), node.clone()))
            })
        })
        .expect("117 board");
    let zoom = 2.0_f64.min(225.0 / board.width.max(board.height));
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": page_id,
        "width": 320,
        "height": 320,
        "view": {
            "x": 30.0 - board.transform.0[4] * zoom,
            "y": 30.0 - board.transform.0[5] * zoom,
            "zoom": zoom
        },
        "transparent": true,
        "grid": false,
        "rasterProfile": "figma"
    }))
    .unwrap();
    let baseline = render(&source, &page_id, &options);
    let baseline_hash: String = Sha256::digest(&baseline)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    // Synchronized after exact curve-tangent strokes (#6736, ce24f0289) on
    // 117.sketch's 68 curved stroked vectors (including Ellipse 39); kept in
    // its own test so source-digest updates never block roundtrip acceptance (#6172).
    assert_eq!(
        baseline_hash,
        "0863dde76fd1705fcf9f6ca77ddfa94ceece43fdbb2d0b6fdbab6552140f440a",
        "source Sketch render must match the verified native oracle"
    );
}
