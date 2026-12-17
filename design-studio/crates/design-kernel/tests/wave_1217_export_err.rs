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

fn sketch_reserve_space_document(preserve: bool, visible: bool) -> Document {
    let layout = serde_json::to_string(&json!({
        "flexItem": {
            "_class": "MSImmutableFlexItem",
            "alignSelf": 5,
            "ignoreLayout": false,
            "preserveSpaceWhenHidden": preserve
        }
    }))
    .unwrap();
    serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "sketch-reserve-space",
        "name": "Sketch reserve space",
        "pages": [{"id":"page","name":"Page","background":"#ffffff","children":["stack"]}],
        "nodes": {
            "stack": {"id":"stack","name":"Stack","kind":"frame","width":55,"height":36,
                "layout":{"mode":"horizontal","gap":7,"padding":[6,6,6,6]},
                "children":["first","second"]},
            "first": {"id":"first","name":"First","kind":"rectangle","width":20,"height":20,
                "visible":visible,"bindings":{"sketchModernLayout":layout}},
            "second": {"id":"second","name":"Second","kind":"rectangle","width":16,"height":20}
        }
    }))
    .unwrap()
}

#[test]
fn fig_export_report_warns_when_sketch_layer_reserves_space_when_hidden() {
    // #3764: the Sketch flex-item flag has no FIG representation. The report
    // must name it before export even though export still succeeds and the
    // source document stays untouched.
    for visible in [false, true] {
        let doc = sketch_reserve_space_document(true, visible);
        doc.validate().expect("fixture document must validate");
        let before = serde_json::to_string(&doc).unwrap();
        let (bytes, _, notes) = fig::export_fig_report(&doc)
            .unwrap_or_else(|error| panic!("FIG export must still encode: {error}"));
        assert!(
            notes.contains("sketch-preserve-space-when-hidden-not-expressible-in-fig"),
            "missing reserve-space fidelity note: {notes:?}"
        );
        let reopened = interop::import_fig(&bytes).expect("exported FIG must reopen");
        let first = reopened
            .nodes
            .values()
            .find(|node| node.name == "First")
            .expect("hidden layer must survive in the archive");
        assert_eq!(first.visible, visible);
        assert_eq!(serde_json::to_string(&doc).unwrap(), before);
    }

    let ordinary = sketch_reserve_space_document(false, true);
    ordinary.validate().expect("ordinary fixture must validate");
    let (_, _, notes) = fig::export_fig_report(&ordinary).expect("ordinary export");
    assert!(
        !notes.contains("sketch-preserve-space-when-hidden-not-expressible-in-fig"),
        "ordinary layers must not report the reserve-space loss: {notes:?}"
    );
}

fn pass_through_group_document() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "pass-through-blend",
        "name": "Pass-through blend",
        "pages": [{"id":"page","name":"Page","background":"#ffffff","children":["base","group"]}],
        "nodes": {
            "base": {"id":"base","name":"Base","kind":"rectangle","width":96,"height":80,
                "fills":[{"id":"f","kind":"solid","color":"#4e94de","opacity":1,"visible":true}]},
            "group": {"id":"group","name":"Passing group","kind":"group","width":96,"height":80,
                "blend":"pass-through","children":["nested"]},
            "nested": {"id":"nested","name":"Nested pass-through","kind":"group","width":96,"height":80,
                "blend":"pass-through","children":["child","difference"]},
            "child": {"id":"child","name":"Child","kind":"rectangle","width":52,"height":33,
                "transform":[1,0,0,1,18,20],"blend":"screen",
                "fills":[{"id":"f2","kind":"solid","color":"#d55222","opacity":1,"visible":true}]},
            "difference": {"id":"difference","name":"Difference","kind":"rectangle","width":10,"height":10,
                "blend":"difference"}
        }
    }))
    .unwrap()
}

#[test]
fn sketch_export_report_names_pass_through_group_and_blend_modes() {
    // #3754: a pass-through group becomes an isolating Sketch group. The
    // report must identify the group and the affected descendant blend modes.
    let doc = pass_through_group_document();
    doc.validate().expect("fixture document must validate");
    let (_, notes) = interop::export_sketch_report(&doc).expect("Sketch export report");
    let group_note = notes
        .iter()
        .find(|note| {
            note.starts_with("Sketch: group-pass-through-isolated-in-sketch:blends=")
                && note.contains("Passing group")
        })
        .unwrap_or_else(|| panic!("missing named pass-through note: {notes:?}"));
    assert!(
        group_note.ends_with(":group=Passing group"),
        "note must name the affected group: {group_note}"
    );
    assert!(
        group_note.contains("screen") && group_note.contains("difference"),
        "note must name affected blend modes: {group_note}"
    );
    assert!(
        group_note.chars().count() <= 8 + 160,
        "notice must stay bounded: {} chars",
        group_note.chars().count()
    );

    let mut plain = doc.clone();
    plain.nodes.get_mut("nested").unwrap().blend = "pass-through".into();
    for id in ["child", "difference"] {
        plain.nodes.get_mut(id).unwrap().blend = "normal".into();
    }
    let (_, plain_notes) = interop::export_sketch_report(&plain).expect("plain pass-through report");
    assert!(
        plain_notes
            .iter()
            .any(|note| note == "Sketch: group-pass-through-isolated-in-sketch"),
        "plain pass-through groups keep the generic token: {plain_notes:?}"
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
