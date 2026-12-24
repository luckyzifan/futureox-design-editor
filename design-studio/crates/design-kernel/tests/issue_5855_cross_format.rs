//! Regression coverage for issue #5855: populated component slots round-trip
//! through strict `.fig` export, and Sketch compatibility baking expands slot
//! instances into equivalent visual groups while strict Sketch stays closed.
use futureox_design_kernel::{
    components, fig, interop,
    interop::SketchExportOptions,
    scene::Document,
};
use serde_json::json;

fn slot_document() -> Document {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "slot-5855",
        "name": "Slot 5855",
        "pages": [{
            "id": "page",
            "name": "Page",
            "background": "#ffffff",
            "children": ["main", "inst"]
        }],
        "nodes": {
            "main": {
                "id": "main", "name": "Card", "kind": "frame",
                "width": 200, "height": 120,
                "children": ["slot-host", "footer-host"],
                "component": {
                    "slots": {
                        "body": {"name": "Body", "targetKey": "slot-host"},
                        "footer": {"name": "Footer", "targetKey": "footer-host"}
                    }
                }
            },
            "slot-host": {
                "id": "slot-host", "name": "Body Slot", "kind": "frame",
                "width": 180, "height": 60, "children": []
            },
            "footer-host": {
                "id": "footer-host", "name": "Footer Slot", "kind": "frame",
                "width": 180, "height": 40, "children": []
            },
            "inst": {
                "id": "inst", "name": "Card Instance", "kind": "frame",
                "width": 200, "height": 120,
                "children": ["inst-body-host", "inst-footer-host"],
                "instance": {
                    "componentId": "main",
                    "slotContents": {
                        "body": ["content"],
                        "footer": ["footer-content"]
                    }
                }
            },
            "inst-body-host": {
                "id": "inst-body-host", "name": "Body Slot", "kind": "frame",
                "width": 180, "height": 60, "children": ["content"],
                "instanceOrigin": {
                    "owner": "inst", "key": "slot-host", "source": "slot-host"
                }
            },
            "inst-footer-host": {
                "id": "inst-footer-host", "name": "Footer Slot", "kind": "frame",
                "width": 180, "height": 40, "children": ["footer-content"],
                "instanceOrigin": {
                    "owner": "inst", "key": "footer-host", "source": "footer-host"
                }
            },
            "content": {
                "id": "content", "name": "Body Content", "kind": "rectangle",
                "width": 60, "height": 30, "transform": [1, 0, 0, 1, 10, 5],
                "fills": [{"kind": "solid", "color": "#ff3300"}]
            },
            "footer-content": {
                "id": "footer-content", "name": "Footer Content", "kind": "rectangle",
                "width": 40, "height": 20, "transform": [1, 0, 0, 1, 12, 8],
                "fills": [{"kind": "solid", "color": "#0055ff"}]
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    doc
}

#[test]
fn issue_5855_strict_fig_round_trips_multiple_populated_slots() {
    let doc = slot_document();
    let bytes = fig::export_fig(&doc).expect("strict FIG export accepts populated slots");
    let reopened = fig::import_fig_native(&bytes).expect("slot FIG reopens");
    reopened.validate().unwrap();
    let master = reopened
        .nodes
        .values()
        .find(|node| node.name == "Card")
        .expect("component");
    let component = master.component.as_ref().expect("component data");
    let body_slot = component
        .slots
        .iter()
        .find(|(_, slot)| slot.name == "Body")
        .map(|(id, _)| id.clone())
        .expect("body slot");
    let footer_slot = component
        .slots
        .iter()
        .find(|(_, slot)| slot.name == "Footer")
        .map(|(id, _)| id.clone())
        .expect("footer slot");
    let instance = reopened
        .nodes
        .values()
        .find(|node| node.name == "Card Instance")
        .expect("instance");
    let slots = &instance.instance.as_ref().expect("instance spec").slot_contents;
    assert_eq!(slots.len(), 2);
    assert_eq!(slots[&body_slot].len(), 1);
    assert_eq!(slots[&footer_slot].len(), 1);
    assert_eq!(reopened.nodes[&slots[&body_slot][0]].name, "Body Content");
    assert_eq!(reopened.nodes[&slots[&footer_slot][0]].name, "Footer Content");
    let mut resolved = reopened.clone();
    components::resolve(&mut resolved).expect("imported slots resolve");
    resolved.validate().unwrap();
    assert!(resolved.nodes.values().any(|node| node.name == "Body Content"));
    assert!(resolved.nodes.values().any(|node| node.name == "Footer Content"));
}

#[test]
fn issue_5855_sketch_compat_expands_slots_while_strict_refuses() {
    let doc = slot_document();
    let before = doc.clone();
    let strict = interop::export_sketch(&doc).expect_err("strict Sketch stays fail-closed");
    assert!(
        strict
            .to_string()
            .contains("[sketch-refusal:assigned-component-slots]"),
        "{strict}"
    );

    let (bytes, baked, notices) =
        interop::export_sketch_baked_report(&doc, SketchExportOptions::default())
            .expect("baked Sketch export expands populated slots");
    assert!(baked >= 1, "expanded instance is counted: {baked}");
    assert!(
        notices
            .iter()
            .any(|note| note == "component-slot-instances-expanded"),
        "{notices:?}"
    );
    let reopened = interop::import_sketch_report(&bytes).expect("baked Sketch reopens");
    reopened.document.validate().unwrap();
    assert!(
        reopened
            .document
            .nodes
            .values()
            .any(|node| node.name == "Body Content")
    );
    assert!(
        reopened
            .document
            .nodes
            .values()
            .any(|node| node.name == "Footer Content")
    );
    assert_eq!(doc, before, "compatibility export must not mutate the source");

    let (discard_bytes, discard_notices) = interop::export_sketch_report_with_options(
        &doc,
        SketchExportOptions {
            discard_proprietary: true,
            ..Default::default()
        },
    )
    .expect("discard-mode Sketch export expands populated slots");
    assert!(
        discard_notices
            .iter()
            .any(|note| note == "component-slot-instances-expanded"),
        "{discard_notices:?}"
    );
    let discard_reopened =
        interop::import_sketch_report(&discard_bytes).expect("discard Sketch reopens");
    discard_reopened.document.validate().unwrap();
    assert!(
        discard_reopened
            .document
            .nodes
            .values()
            .any(|node| node.name == "Body Content")
    );
    assert_eq!(doc, before);
}
