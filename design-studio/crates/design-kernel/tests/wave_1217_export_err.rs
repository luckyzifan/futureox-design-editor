//! Wave 1217 export-error lane regressions.
//!
//! * #3753 — a component style override wrote a `StyleId` record into the
//!   GUID-typed `inherit*StyleID` fields, so the strict FIG encoder failed
//!   with `FIG schema cannot encode GUID.guid` and no archive was written.
//! * #3716 — an `Ignore Underlying Mask` flag with no mask below the layer in
//!   any enclosing scope is inert and must not refuse the whole FIG export.
//! #3723 (independent fill/stroke paths) is intentionally absent: the existing
//! contract `sketch_format_contract::baked_export_collapses_independent_stroke_topology`
//! requires the default export to keep refusing that topology.
//! * #3715 — a prototype reference to a variable a Sketch archive cannot carry
//!   natively must be written into the archive with its variable, so this
//!   editor can reopen the file; a reference it cannot resolve still refuses.
use futureox_design_kernel::{fig, interop, scene::Document};
use serde_json::json;

fn style_override_document() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "override-style",
        "name": "Override style",
        "pages": [{"id":"page","name":"Page","background":"#ffffff","children":["main","used"]}],
        "designSystem": {
            "styles": {"paint": {"name":"Paint","kind":"paint","value":[{"kind":"solid","color":"#ffffff"}]}}
        },
        "nodes": {
            "main": {"id":"main","name":"Main","kind":"frame","width":100,"height":100,
                "children":["leaf"],"component":{}},
            "leaf": {"id":"leaf","name":"Leaf","kind":"rectangle","width":10,"height":10,
                "styleRefs":{"fills":"paint"}},
            "used": {"id":"used","name":"Used","kind":"frame","width":100,"height":100,
                "instance":{"componentId":"main","overrides":{"leaf":{"styleRefs":{}}}}}
        }
    }))
    .unwrap()
}

#[test]
fn fig_export_encodes_a_detached_style_override_as_a_bare_guid() {
    let doc = style_override_document();
    doc.validate().expect("fixture document must validate");
    let archive = fig::export_fig(&doc).unwrap_or_else(|error| {
        panic!("FIG export must encode a detached style override: {error}")
    });
    assert!(!archive.is_empty());
}

fn mask_chain_document(break_layer: &str) -> Document {
    let mut nodes = json!({
        "board": {"id":"board","name":"Board","kind":"frame","width":200,"height":200,
            "children":["below","above"]},
        "below": {"id":"below","name":"Below","kind":"rectangle","width":50,"height":50},
        "above": {"id":"above","name":"Above","kind":"rectangle","width":50,"height":50}
    });
    nodes[break_layer]["maskChain"] = json!("break");
    serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "mask-chain",
        "name": "Mask chain",
        "pages": [{"id":"page","name":"Page","background":"#ffffff","children":["board"]}],
        "nodes": nodes
    }))
    .unwrap()
}

#[test]
fn fig_export_accepts_an_inert_ignore_underlying_mask_flag() {
    let doc = mask_chain_document("above");
    doc.validate().expect("fixture document must validate");
    fig::export_fig(&doc).unwrap_or_else(|error| {
        panic!("an inert Ignore Underlying Mask flag must not refuse FIG export: {error}")
    });
}

#[test]
fn fig_export_accepts_an_artboard_level_mask_break_with_child_masks() {
    let mut doc = mask_chain_document("board");
    let below = doc.nodes.get_mut("below").unwrap();
    below.mask = true;
    below.mask_type = Some("alpha".into());
    assert!(below.mask_chain.is_none());
    doc.validate().expect("fixture document must validate");
    let archive = fig::export_fig(&doc).unwrap_or_else(|error| {
        panic!("an artboard-level Ignore Underlying Mask flag must not refuse FIG export: {error}")
    });
    assert!(!archive.is_empty());
}

#[test]
fn fig_export_still_refuses_a_break_that_ignores_a_real_mask() {
    let mut doc = mask_chain_document("above");
    doc.nodes.get_mut("below").unwrap().mask = true;
    doc.nodes.get_mut("below").unwrap().mask_type = Some("alpha".into());
    doc.validate().expect("fixture document must validate");
    let error = fig::export_fig(&doc)
        .err()
        .expect("a break above a real mask must still refuse");
    assert!(
        error.to_string().contains("Ignore Underlying Mask"),
        "unexpected refusal: {error}"
    );
}

fn prototype_variable_document() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "prototype-variable",
        "name": "Prototype variable",
        "pages": [{"id":"page","name":"Page","background":"#ffffff","children":["a","b"]}],
        "designSystem": {
            "collections": {"theme":{"name":"Theme","modes":["Default"],"defaultMode":"Default"}},
            "variables": {"n":{"name":"n","collection":"theme","kind":"number","values":{"Default":1}}}
        },
        "prototype": {
            "interactions": {
                "a": [{"trigger":"click","condition":{"variable":"n","equals":2},"actions":[
                    {"kind":"set-variable","targetVariable":"n","value":2},
                    {"kind":"if",
                     "expression":{"kind":"binary","op":"eq",
                        "left":{"kind":"variable","id":"n"},"right":{"kind":"literal","value":2}},
                     "thenActions":[{"kind":"overlay","target":"b"}],
                     "elseActions":[]}
                ]}]
            }
        },
        "nodes": {
            "a": {"id":"a","name":"A","kind":"frame","width":50,"height":50},
            "b": {"id":"b","name":"B","kind":"frame","width":50,"height":50}
        }
    }))
    .unwrap()
}

#[test]
fn sketch_export_writes_the_prototype_variables_it_references() {
    let doc = prototype_variable_document();
    doc.validate().expect("fixture document must validate");
    let bytes = interop::export_sketch(&doc)
        .unwrap_or_else(|error| panic!("the referenced variable must be written: {error}"));
    let report = interop::import_sketch_report(&bytes)
        .unwrap_or_else(|error| panic!("the exported archive must reopen: {error}"));
    let system = report
        .document
        .design_system
        .as_ref()
        .expect("the reopened document must carry the design system");
    let variable = system
        .variables
        .get("n")
        .expect("the prototype-referenced variable must survive the round trip");
    assert_eq!(variable.kind, "number");
    assert_eq!(variable.values["Default"], json!(1));
    assert!(system.collections.contains_key("theme"));
    let actions = &report
        .document
        .prototype
        .as_ref()
        .expect("the reopened document must keep its prototype")
        .interactions["a"][0]
        .actions;
    assert_eq!(actions.len(), 2, "action order must survive");
    assert_eq!(actions[0].kind, "set-variable");
    assert_eq!(actions[1].kind, "if");
    report
        .document
        .validate()
        .expect("the reopened document must validate");
}

#[test]
fn sketch_export_refuses_a_dangling_prototype_variable_reference() {
    let mut doc = prototype_variable_document();
    doc.design_system
        .as_mut()
        .expect("fixture design system")
        .variables
        .clear();
    let error = interop::export_sketch(&doc)
        .err()
        .expect("a reference to a missing variable must refuse");
    assert!(
        error
            .to_string()
            .contains("prototype reference to variable"),
        "unexpected refusal: {error}"
    );
}

#[test]
fn page_level_mask_break_is_not_inert() {
    let mut doc = mask_chain_document("above");
    let board = doc.nodes.remove("board").unwrap();
    doc.pages[0].children = board.children;
    doc.validate().unwrap();
    fig::export_fig(&doc).expect("no mask below the page-level break");
    let below = doc.nodes.get_mut("below").unwrap();
    below.mask = true;
    below.mask_type = Some("alpha".into());
    doc.validate().unwrap();
    let error = fig::export_fig(&doc)
        .err()
        .expect("page mask must not be ignored");
    assert!(error.to_string().contains("Ignore Underlying Mask"));
}
