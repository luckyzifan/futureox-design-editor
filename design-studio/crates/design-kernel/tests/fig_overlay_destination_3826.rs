use futureox_design_kernel::{fig, scene::Document};
use serde_json::Value;

const SOURCE: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping.fig"
));

fn frame_settings(doc: &Document, name: &str) -> Value {
    let node = doc.nodes.values().find(|n| n.name == name).unwrap();
    let metadata = &doc.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"];
    let raw = metadata[&node.id]["bindings"]["figOverlayFrameSettings"]
        .as_str()
        .unwrap();
    serde_json::from_str(raw).unwrap()
}

fn check_document(doc: &Document) {
    doc.validate().expect("schema-valid native document");
    assert_eq!(
        frame_settings(doc, "Overlay bottom right")["overlayPositionType"],
        "BOTTOM_RIGHT"
    );
    assert_eq!(
        frame_settings(doc, "Overlay in section")["overlayPositionType"],
        "TOP_CENTER"
    );
    let tinted = frame_settings(doc, "Overlay dismissable");
    assert_eq!(
        tinted["overlayBackgroundInteraction"],
        "CLOSE_ON_CLICK_OUTSIDE"
    );
    assert_eq!(
        tinted["overlayBackgroundAppearance"]["backgroundType"],
        "SOLID_COLOR"
    );
    assert!(
        (tinted["overlayBackgroundAppearance"]["backgroundColor"]["a"]
            .as_f64()
            .unwrap()
            - 0.4)
            .abs()
            < 1e-6
    );
    let button = doc
        .nodes
        .values()
        .find(|n| n.name == "Open manual above")
        .unwrap();
    let action = &doc.prototype.as_ref().unwrap().interactions[&button.id][0].actions[0];
    assert_eq!(
        action.overlay_position.as_ref().and_then(|p| p.x),
        Some(-80.)
    );
    assert_eq!(
        action.overlay_position.as_ref().and_then(|p| p.y),
        Some(-100.)
    );
    let swap = doc.nodes.values().find(|n| n.name == "Swap").unwrap();
    let action = &doc.prototype.as_ref().unwrap().interactions[&swap.id][0].actions[0];
    assert_eq!(action.kind, "swap-overlay");
    assert!(action.overlay_position.is_none());
}

#[test]
fn native_reads_and_reexports_real_fig_overlay_frame_settings() {
    let doc = fig::import_fig_native(SOURCE).unwrap();
    check_document(&doc);
    let bytes = fig::export_fig(&doc).unwrap();
    check_document(&fig::import_fig_native(&bytes).unwrap());
}
