//! #3647 — a FIG compound outline must keep its pixels across Sketch export
//! and reopen.
//!
//! The OpenFig "circles and rounded rectangle outlines" sample reaches the
//! kernel as `vectorGeometry` with two closed, opposite-wound contours under a
//! `nonzero` fill rule. Before the multi-contour Sketch export in #3927
//! (`b199c6138`), a non-sequential network was flattened into one shapePath:
//! cubic handles were dropped and the contours were joined by diagonals. The
//! FIG -> Sketch -> reopen render then changed 3,360 pixels at the issue
//! viewport while the FD and FIG controls were identical.
//!
//! The upstream OpenFig samples declare no redistribution license, so this
//! test builds the same structure synthetically: a rounded-rectangle ring and
//! a circular ring, each one vector geometry with an outer and an inner
//! contour. It runs FIG -> Sketch -> reopen and compares the software RGBA
//! renders with the issue's rule: ignore the RGB of fully transparent pixels
//! and count a pixel when any effective channel differs by more than 2.

use futureox_design_kernel::{
    Engine, RenderOptions,
    interop::{export_fig, export_sketch_report, import_fig, import_sketch_report},
    scene::Document,
    vector_geometry::Curve,
};
use serde_json::{Value, json};

const WIDTH: u32 = 256;
const HEIGHT: u32 = 192;
const ZOOM: f64 = 0.8333333333333334;
const VIEW_X: f64 = 8.;
const VIEW_Y: f64 = 12.;
const KAPPA: f64 = 0.552_284_749_830_793_6;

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
        "grid": false
    }))
    .unwrap();
    engine.render(&options).unwrap()
}

/// The issue's comparison: both fully transparent -> RGB is irrelevant; any
/// other pixel is counted when its largest effective channel delta exceeds 2.
fn differing_pixels(a: &[u8], b: &[u8]) -> (usize, usize) {
    assert_eq!(a.len(), b.len());
    assert_eq!(a.len() % 4, 0);
    let mut count = 0;
    let mut worst = 0;
    for (a, b) in a.chunks_exact(4).zip(b.chunks_exact(4)) {
        if a[3] == 0 && b[3] == 0 {
            continue;
        }
        let delta = a.iter().zip(b).map(|(x, y)| x.abs_diff(*y)).max().unwrap();
        if delta > 2 {
            count += 1;
            worst = worst.max(delta as usize);
        }
    }
    (count, worst)
}

fn cubic(c1: (f64, f64), c2: (f64, f64), to: (f64, f64)) -> Value {
    json!({"cubic": [c1.0, c1.1, c2.0, c2.1, to.0, to.1]})
}

/// A rounded rectangle with one cubic per corner, wound clockwise on screen.
fn rounded_rect_contour(w: f64, h: f64, r: f64) -> Vec<Value> {
    let k = KAPPA * r;
    vec![
        json!({"move": [r, 0.0]}),
        json!({"line": [w - r, 0.0]}),
        cubic((w - r + k, 0.0), (w, r - k), (w, r)),
        json!({"line": [w, h - r]}),
        cubic((w, h - r + k), (w - r + k, h), (w - r, h)),
        json!({"line": [r, h]}),
        cubic((r - k, h), (0.0, h - r + k), (0.0, h - r)),
        json!({"line": [0.0, r]}),
        cubic((0.0, r - k), (r - k, 0.0), (r, 0.0)),
        json!("close"),
    ]
}

/// The same outline wound counter-clockwise, so `nonzero` cuts the hole.
fn rounded_rect_hole(w: f64, h: f64, r: f64) -> Vec<Value> {
    let k = KAPPA * r;
    vec![
        json!({"move": [r, 0.0]}),
        cubic((r - k, 0.0), (0.0, r - k), (0.0, r)),
        json!({"line": [0.0, h - r]}),
        cubic((0.0, h - r + k), (r - k, h), (r, h)),
        json!({"line": [w - r, h]}),
        cubic((w - r + k, h), (w, h - r + k), (w, h - r)),
        json!({"line": [w, r]}),
        cubic((w, r - k), (w - r + k, 0.0), (w - r, 0.0)),
        json!({"line": [r, 0.0]}),
        json!("close"),
    ]
}

fn circle_contour(cx: f64, cy: f64, r: f64) -> Vec<Value> {
    let k = KAPPA * r;
    vec![
        json!({"move": [cx + r, cy]}),
        cubic((cx + r, cy + k), (cx + k, cy + r), (cx, cy + r)),
        cubic((cx - k, cy + r), (cx - r, cy + k), (cx - r, cy)),
        cubic((cx - r, cy - k), (cx - k, cy - r), (cx, cy - r)),
        cubic((cx + k, cy - r), (cx + r, cy - k), (cx + r, cy)),
        json!("close"),
    ]
}

fn circle_hole(cx: f64, cy: f64, r: f64) -> Vec<Value> {
    let k = KAPPA * r;
    vec![
        json!({"move": [cx + r, cy]}),
        cubic((cx + r, cy - k), (cx + k, cy - r), (cx, cy - r)),
        cubic((cx - k, cy - r), (cx - r, cy - k), (cx - r, cy)),
        cubic((cx - r, cy + k), (cx - k, cy + r), (cx, cy + r)),
        cubic((cx + k, cy + r), (cx + r, cy + k), (cx + r, cy)),
        json!("close"),
    ]
}

fn compound_outline_document() -> Document {
    let mut rounded = rounded_rect_contour(140., 140., 24.);
    rounded.extend(rounded_rect_hole(100., 100., 16.));
    let mut circle = circle_contour(42., 42., 42.);
    circle.extend(circle_hole(42., 42., 24.));
    serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "synthetic-3647",
        "name": "synthetic-3647",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff",
                   "children": ["rounded", "circle"]}],
        "nodes": {
            "rounded": {
                "id": "rounded", "kind": "vector", "name": "Rounded rectangle outline",
                "width": 140., "height": 140.,
                "transform": [1., 0., 0., 1., 8., 12.],
                "fills": [{"kind": "solid", "color": "#d94f4f"}],
                "vectorGeometry": {"fillRule": "nonzero", "fill": rounded}
            },
            "circle": {
                "id": "circle", "kind": "vector", "name": "Circle outline",
                "width": 84., "height": 84.,
                "transform": [1., 0., 0., 1., 164., 40.],
                "fills": [{"kind": "solid", "color": "#4f7fd9"}],
                "vectorGeometry": {"fillRule": "nonzero", "fill": circle}
            }
        }
    }))
    .expect("synthetic compound outline document")
}

fn move_count(node: &futureox_design_kernel::scene::Node) -> usize {
    node.vector_geometry
        .as_ref()
        .map(|geometry| {
            geometry
                .fill
                .iter()
                .filter(|curve| matches!(curve, Curve::Move(_)))
                .count()
        })
        .unwrap_or(0)
}

#[test]
fn fig_compound_outline_keeps_pixels_across_sketch_reopen() {
    let authored = compound_outline_document();
    let fig = export_fig(&authored).expect("synthetic FIG export");
    let source = import_fig(&fig).expect("synthetic FIG import");
    let page = source.pages[0].id.clone();

    let vectors: Vec<_> = source
        .nodes
        .values()
        .filter(|node| node.kind == "vector")
        .collect();
    assert_eq!(vectors.len(), 2, "both outlines survive FIG round-trip");
    for node in &vectors {
        assert_eq!(move_count(node), 2, "{} keeps both contours", node.name);
    }

    let before = render(&source, &page);
    let coverage = before.chunks_exact(4).filter(|pixel| pixel[3] != 0).count();
    assert!(
        coverage > 1_000,
        "the viewport must show the outlines, got {coverage} covered pixels"
    );

    let (sketch, notes) = export_sketch_report(&source).expect("Sketch export");
    let reopened = import_sketch_report(&sketch)
        .expect("Sketch reopen")
        .document;
    let after = render(&reopened, &page);
    let (count, worst) = differing_pixels(&before, &after);
    assert_eq!(
        count, 0,
        "FIG -> Sketch -> reopen changed {count} pixels (worst channel delta {worst})"
    );

    assert!(
        notes
            .iter()
            .all(|note| !note.contains("network-topology-flattened")),
        "Sketch export flattened the compound outlines: {notes:?}"
    );
    let compounds = reopened
        .nodes
        .values()
        .filter(|node| {
            node.boolean_operation
                == Some(futureox_design_kernel::boolean::Operation::CompoundNonzero)
        })
        .count();
    assert_eq!(compounds, 2, "Sketch reopen keeps two compound outlines");
}

#[test]
fn sketch_reports_new_contour_children_once_after_fig_fd_roundtrip_7595() {
    use futureox_design_kernel::{binfmt, interop::export_sketch_report_attributed};

    const NOTE: &str = "network-contours-split-into-layers";
    let fig = export_fig(&compound_outline_document()).unwrap();
    let imported = import_fig(&fig).unwrap();
    let fd = binfmt::encode_authored_json(&serde_json::to_string(&imported).unwrap()).unwrap();
    let source: Document =
        serde_json::from_str(&binfmt::decode_authored_json(&fd).unwrap()).unwrap();
    assert_eq!(source.nodes.len(), 2);
    assert!(source.nodes.values().all(|layer| layer.children.is_empty()));
    let (bytes, notes, affected) =
        export_sketch_report_attributed(&source, Default::default()).unwrap();
    let report = import_sketch_report(&bytes).unwrap();
    let reopened = report.document;
    assert_eq!(reopened.nodes.len(), source.nodes.len() + 4);
    for layer in source.nodes.values() {
        let group = reopened
            .nodes
            .values()
            .find(|n| n.name == layer.name)
            .unwrap();
        assert_eq!(group.children.len(), 2);
        for id in &group.children {
            let path = &reopened.nodes[id];
            assert_eq!(path.kind, "vector");
            assert!(path.network.is_some() && path.children.is_empty());
        }
    }
    let warning = format!("Sketch: {NOTE}");
    assert_eq!(
        notes.iter().filter(|note| **note == warning).count(),
        1,
        "{notes:?}"
    );
    assert!(!report.warnings.contains(&warning));
    let (_, _, baked_notes) =
        futureox_design_kernel::interop::export_sketch_baked_report(&source, Default::default())
            .unwrap();
    assert!(baked_notes.contains(&warning));
    let mut layers: Vec<_> = affected
        .iter()
        .filter(|item| item.note_code == NOTE)
        .map(|item| (item.node_name.as_str(), item.property.as_str()))
        .collect();
    layers.sort();
    assert_eq!(
        layers,
        [
            ("Circle outline", "network"),
            ("Rounded rectangle outline", "network")
        ]
    );

    // Re-encoding a native shape group must neither add children nor report a new split.
    let (again, notices) = export_sketch_report(&reopened).unwrap();
    assert!(!notices.contains(&warning));
    let twice = import_sketch_report(&again).unwrap().document;
    assert_eq!(twice.nodes.len(), reopened.nodes.len());
    assert_eq!(
        render(&twice, &twice.pages[0].id),
        render(&reopened, &reopened.pages[0].id)
    );
}
