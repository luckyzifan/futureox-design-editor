use futureox_design_kernel::{
    components::Instance,
    facet::sample_node,
    fig,
    font::{Fonts, TextStyle},
    layout::{self, Align, Flow, GridTrack, GridTrackBase, Layout, Sizing},
    scene::{Document, Page},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn base_doc() -> Document {
    Document {
        fd_compatibility: None,
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        schema_version: 42,
        color_management: None,
        raster_profile: None,
        id: "doc-4368-4371".into(),
        name: "Issue 4368 4371".into(),
        pages: vec![Page {
            guides: Vec::new(),
            id: "page-1".into(),
            name: "Page".into(),
            children: Vec::new(),
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        }],
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    }
}

#[test]
fn baseline_aligns_instance_internal_text_and_non_text_siblings() {
    let mut doc = base_doc();
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    let mut row = sample_node("row", "frame");
    row.width = 190.;
    row.height = 68.;
    row.layout = Some(Box::new(Layout {
        mode: Flow::Horizontal,
        align: Align::Baseline,
        gap: 10.,
        padding: [10.; 4],
        ..Layout::default()
    }));
    row.sizing = Some(Sizing {
        width: layout::SizeMode::Hug,
        height: layout::SizeMode::Hug,
        ..Sizing::default()
    });
    row.children = ["btn", "rect", "big"].map(String::from).to_vec();

    let mut btn = sample_node("btn", "frame");
    btn.width = 45.;
    btn.height = 35.;
    btn.instance = Some(Box::new(Instance {
        component_id: "comp".into(),
        overrides: BTreeMap::new(),
        property_values: BTreeMap::new(),
        slot_contents: BTreeMap::new(),
    }));
    btn.children = vec!["btn_text".into()];
    let mut btn_text = sample_node("btn_text", "text");
    btn_text.width = 30.;
    btn_text.height = 14.;
    btn_text.font_size = 12.;
    btn_text.text = "BTN".into();
    btn_text.text_style = Some(Box::new(TextStyle::default()));
    btn_text.transform.0[5] = 12.;

    let mut rect = sample_node("rect", "rectangle");
    rect.width = 45.;
    rect.height = 25.;

    let mut big = sample_node("big", "text");
    big.width = 60.;
    big.height = 44.;
    big.font_size = 36.;
    big.text = "BIG".into();
    big.text_style = Some(Box::new(TextStyle::default()));

    for node in [&row, &btn, &btn_text, &rect, &big] {
        doc.nodes.insert(node.id.clone(), node.clone());
    }
    doc.pages[0].children.push(row.id.clone());
    layout::resolve(&mut doc, &fonts).unwrap();

    let baseline = |id: &str| {
        let n = &doc.nodes[id];
        n.transform.0[5] + fonts.node_layout(n, Some(n.width)).unwrap().glyphs[0].y
    };
    let row_baseline = baseline("big");
    let btn_text_baseline = doc.nodes["btn"].transform.0[5]
        + doc.nodes["btn_text"].transform.0[5]
        + fonts
            .node_layout(&doc.nodes["btn_text"], Some(doc.nodes["btn_text"].width))
            .unwrap()
            .glyphs[0]
            .y;
    assert!((btn_text_baseline - row_baseline).abs() < 1e-6);
    assert!((doc.nodes["rect"].transform.0[5] + 25. - row_baseline).abs() < 1e-6);
    assert!((doc.nodes["row"].width - 190.).abs() < 1e-6);
    let btn_descent = 35. - (row_baseline - doc.nodes["btn"].transform.0[5]);
    let expected_height = (row_baseline - doc.nodes["row"].transform.0[5]) + btn_descent + 10.;
    assert!(
        (doc.nodes["row"].height - expected_height).abs() < 1e-6,
        "row height {} expected {expected_height}",
        doc.nodes["row"].height
    );
}

#[test]
fn baseline_skips_hidden_nested_text() {
    let mut doc = base_doc();
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    let mut row = sample_node("row", "frame");
    row.width = 120.;
    row.layout = Some(Box::new(Layout {
        mode: Flow::Horizontal,
        align: Align::Baseline,
        gap: 0.,
        padding: [0.; 4],
        ..Layout::default()
    }));
    row.sizing = Some(Sizing {
        width: layout::SizeMode::Fixed,
        height: layout::SizeMode::Hug,
        ..Sizing::default()
    });
    row.children = ["hidden_frame", "visible"].map(String::from).to_vec();

    let mut hidden_frame = sample_node("hidden_frame", "frame");
    hidden_frame.width = 30.;
    hidden_frame.height = 10.;
    hidden_frame.children = vec!["hidden_text".into()];
    let mut hidden_text = sample_node("hidden_text", "text");
    hidden_text.width = 80.;
    hidden_text.height = 80.;
    hidden_text.font_size = 72.;
    hidden_text.text = "HUGE".into();
    hidden_text.text_style = Some(Box::new(TextStyle::default()));
    hidden_text.visible = false;

    let mut visible = sample_node("visible", "text");
    visible.width = 30.;
    visible.height = 14.;
    visible.font_size = 12.;
    visible.text = "ok".into();
    visible.text_style = Some(Box::new(TextStyle::default()));

    for node in [&row, &hidden_frame, &hidden_text, &visible] {
        doc.nodes.insert(node.id.clone(), node.clone());
    }
    doc.pages[0].children.push(row.id.clone());
    layout::resolve(&mut doc, &fonts).unwrap();
    let visible_baseline = doc.nodes["visible"].transform.0[5]
        + fonts
            .node_layout(&doc.nodes["visible"], Some(30.))
            .unwrap()
            .glyphs[0]
            .y;
    // The hidden 72px text must not define the line; the frame behaves as a
    // non-text sibling whose bottom edge aligns to the visible 12px baseline.
    assert!((doc.nodes["hidden_frame"].transform.0[5] + 10. - visible_baseline).abs() < 1e-6);
    assert!(doc.nodes["row"].height < 40., "row height {}", doc.nodes["row"].height);
}

fn fig_grid_doc() -> Document {
    let mut doc = base_doc();
    let mut frame = sample_node("grid", "frame");
    frame.name = "grid".into();
    frame.width = 200.;
    frame.height = 200.;
    frame.layout = Some(Box::new(Layout {
        mode: Flow::Grid,
        columns: 2,
        gap: 0.,
        line_gap: 0.,
        padding: [0.; 4],
        fill_rows: true,
        ..Layout::default()
    }));
    let mut child = sample_node("child", "rectangle");
    child.name = "child".into();
    child.width = 50.;
    child.height = 30.;
    child.sizing = Some(Sizing {
        justify_self: Some(Align::End),
        align_self: Some(Align::Start),
        ..Sizing::default()
    });
    frame.children = vec![child.id.clone()];
    doc.nodes.insert(frame.id.clone(), frame);
    doc.nodes.insert(child.id.clone(), child);
    doc.pages[0].children.push("grid".into());
    doc
}

#[test]
fn grid_child_independent_alignment_solves_and_exports_independently() {
    let mut doc = fig_grid_doc();
    let fonts = Fonts::default();
    layout::resolve(&mut doc, &fonts).unwrap();
    let c = &doc.nodes["child"];
    assert!((c.transform.0[4] - 50.).abs() < 1e-6, "x {}", c.transform.0[4]);
    assert!((c.transform.0[5] - 0.).abs() < 1e-6, "y {}", c.transform.0[5]);

    let bytes = fig::export_fig(&doc).unwrap();
    let (message, _, _) = fig::read_fig(&bytes).unwrap();
    let child_record = message["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r.get("gridChildHorizontalAlign").is_some())
        .expect("grid child record");
    assert_eq!(child_record["gridChildHorizontalAlign"], json!("MAX"));
    assert_eq!(child_record["gridChildVerticalAlign"], json!("MIN"));

    let reopened = fig::import_fig_native(&bytes).unwrap();
    let child = reopened.nodes.values().find(|n| n.name == "child").expect("child");
    let sizing = child.sizing.as_ref().unwrap();
    assert_eq!(sizing.justify_self, Some(Align::End));
    assert_eq!(sizing.align_self, Some(Align::Start));
}

#[test]
fn fig_grid_child_alignment_imports_and_exports_axes_independently() {
    let flex = json!({"minSizing": {"type": "FLEX", "value": 1.0}, "maxSizing": {"type": "FLEX", "value": 1.0}});
    fn child_record(input: &mut Value) -> &mut Value {
        let record = input["nodeChanges"].as_array_mut().unwrap().get_mut(3).unwrap();
        record.as_object_mut().unwrap().remove("gridChildHorizontalAlign");
        record.as_object_mut().unwrap().remove("gridChildVerticalAlign");
        record
    }
    let mut absent = fig_grid_input(flex.clone());
    child_record(&mut absent);
    let doc = fig::document_from_canvas(&absent, BTreeMap::new(), Vec::new()).unwrap();
    let sizing = doc.nodes["fig-1-4"].sizing.clone().unwrap_or_default();
    assert_eq!((sizing.justify_self, sizing.align_self), (None, None));
    let bytes = fig::export_fig(&doc).unwrap();
    let (message, _, _) = fig::read_fig(&bytes).unwrap();
    let exported = message["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r.get("gridChildHorizontalAlign").is_some())
        .unwrap();
    assert_eq!(exported["gridChildHorizontalAlign"], json!("AUTO"));
    assert_eq!(exported["gridChildVerticalAlign"], json!("AUTO"));

    let mut automatic = fig_grid_input(flex.clone());
    let record = child_record(&mut automatic);
    record["gridChildHorizontalAlign"] = json!("AUTO");
    record["gridChildVerticalAlign"] = json!("AUTO");
    let doc = fig::document_from_canvas(&automatic, BTreeMap::new(), Vec::new()).unwrap();
    let sizing = doc.nodes["fig-1-4"].sizing.clone().unwrap_or_default();
    assert_eq!((sizing.justify_self, sizing.align_self), (None, None));

    let mut minimal = fig_grid_input(flex);
    let record = child_record(&mut minimal);
    record["gridChildHorizontalAlign"] = json!("MIN");
    record["gridChildVerticalAlign"] = json!("MIN");
    let doc = fig::document_from_canvas(&minimal, BTreeMap::new(), Vec::new()).unwrap();
    let sizing = doc.nodes["fig-1-4"].sizing.as_ref().unwrap();
    assert_eq!(
        (sizing.justify_self, sizing.align_self),
        (Some(Align::Start), Some(Align::Start))
    );
    let bytes = fig::export_fig(&doc).unwrap();
    let (message, _, _) = fig::read_fig(&bytes).unwrap();
    let exported = message["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r.get("gridChildHorizontalAlign").is_some())
        .unwrap();
    assert_eq!(exported["gridChildHorizontalAlign"], json!("MIN"));
    assert_eq!(exported["gridChildVerticalAlign"], json!("MIN"));

    // A vertical-only legacy self alignment never leaks into the horizontal field.
    let mut doc = fig_grid_doc();
    let child = doc.nodes.get_mut("child").unwrap().sizing.as_mut().unwrap();
    child.justify_self = None;
    child.align_self = Some(Align::Center);
    let bytes = fig::export_fig(&doc).unwrap();
    let (message, _, _) = fig::read_fig(&bytes).unwrap();
    let exported = message["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r.get("gridChildHorizontalAlign").is_some())
        .unwrap();
    assert_eq!(exported["gridChildHorizontalAlign"], json!("AUTO"));
    assert_eq!(exported["gridChildVerticalAlign"], json!("CENTER"));
}

fn fig_grid_input(track0: Value) -> Value {
    let guid = |session, local| json!({ "sessionID": session, "localID": local });
    json!({"nodeChanges":[
        {"guid": guid(1, 1), "type": "DOCUMENT", "name": "Doc"},
        {"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}},
        {"guid": guid(1, 3), "type": "FRAME", "name": "Grid",
            "parentIndex": {"guid": guid(1, 2), "position": "a"},
            "size": {"x": 400., "y": 100.}, "stackMode": "GRID",
            "gridColumnGap": 0., "gridRowGap": 0.,
            "gridColumns": {"entries": [
                {"id": guid(8, 1), "position": "!"},
                {"id": guid(8, 2), "position": "\""}
            ]},
            "gridRows": {"entries": [{"id": guid(8, 3), "position": "!"}]},
            "gridColumnsSizing": {"entries": [
                {"id": guid(8, 1), "trackSize": track0},
                {"id": guid(8, 2), "trackSize": {"minSizing": {"type": "FLEX", "value": 1.0}, "maxSizing": {"type": "FLEX", "value": 1.0}}}
            ]},
            "gridRowsSizing": {"entries": [
                {"id": guid(8, 3), "trackSize": {"minSizing": {"type": "HUG", "value": 0.0}, "maxSizing": {"type": "HUG", "value": 0.0}}}
            ]}},
        {"guid": guid(1, 4), "type": "RECTANGLE", "name": "Child",
            "parentIndex": {"guid": guid(1, 3), "position": "a"},
            "size": {"x": 50., "y": 30.},
            "gridChildHorizontalAlign": "MAX", "gridChildVerticalAlign": "MIN"}
    ]})
}

#[test]
fn fig_grid_minmax_track_roundtrips_and_resolves_lower_bound() {
    let track0 = json!({"minSizing": {"type": "FIXED", "value": 100.0}, "maxSizing": {"type": "FLEX", "value": 1.0}});
    let input = fig_grid_input(track0);
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
    doc.validate().unwrap();
    let grid = &doc.nodes["fig-1-3"];
    assert_eq!(
        grid.layout.as_ref().unwrap().grid_columns[0],
        GridTrack::MinMax {
            base: GridTrackBase::Flex(1.0),
            min: Some(100.0),
            max: None
        }
    );
    assert_eq!(
        doc.nodes["fig-1-4"].sizing.as_ref().unwrap().justify_self,
        Some(Align::End)
    );
    let (cols, _) = layout::grid_tracks(&doc, "fig-1-3").unwrap();
    assert_eq!(cols, vec![200., 200.]);
    let bytes = fig::export_fig(&doc).unwrap();
    let (message, _, _) = fig::read_fig(&bytes).unwrap();
    let track = &message["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r.get("gridColumnsSizing").is_some())
        .unwrap()["gridColumnsSizing"]["entries"][0]["trackSize"];
    assert_eq!(track["minSizing"], json!({"type": "FIXED", "value": 100.0}));
    assert_eq!(track["maxSizing"], json!({"type": "FLEX", "value": 1.0}));
    let reopened = fig::import_fig_native(&bytes).unwrap();
    let reopened_grid = reopened.nodes.values().find(|n| n.name == "Grid").expect("grid");
    assert_eq!(
        reopened_grid.layout.as_ref().unwrap().grid_columns[0],
        GridTrack::MinMax {
            base: GridTrackBase::Flex(1.0),
            min: Some(100.0),
            max: None
        }
    );
}

#[test]
fn grid_reverses_flow_in_both_solver_paths() {
    for explicit in [false, true] {
        let mut doc = base_doc();
        let mut frame = sample_node("grid", "frame");
        frame.width = 300.;
        frame.height = 100.;
        frame.layout = Some(Box::new(Layout {
            mode: Flow::Grid,
            columns: 3,
            gap: 0.,
            line_gap: 0.,
            padding: [0.; 4],
            grid_columns: if explicit {
                vec![GridTrack::Flex { value: 1.0 }; 3]
            } else {
                Vec::new()
            },
            stacking_order: Some(layout::StackingOrder::FirstOnTop),
            ..Layout::default()
        }));
        for id in ["a", "b", "c"] {
            let mut n = sample_node(id, "rectangle");
            n.width = 20.;
            n.height = 20.;
            frame.children.push(id.into());
            doc.nodes.insert(id.into(), n);
        }
        doc.nodes.insert("grid".into(), frame);
        doc.pages[0].children.push("grid".into());
        layout::resolve(&mut doc, &Fonts::default()).unwrap();
        assert!(
            (doc.nodes["a"].transform.0[4] - 200.).abs() < 1e-6,
            "explicit={explicit} a.x={}",
            doc.nodes["a"].transform.0[4]
        );
    }
}

#[test]
fn grid_gap_bindings_export_grid_fields() {
    let mut doc = base_doc();
    doc.design_system = Some(serde_json::from_value(json!({
        "collections": {"theme": {"name": "Theme", "modes": ["Day"], "defaultMode": "Day"}},
        "variables": {"gap": {"name": "Gap", "kind": "number", "collection": "theme", "values": {"Day": 8}}}
    })).unwrap());
    for (id, mode) in [("stack", Flow::Horizontal), ("grid", Flow::Grid)] {
        let mut frame = sample_node(id, "frame");
        frame.name = id.into();
        frame.width = 200.;
        frame.height = 100.;
        frame.layout = Some(Box::new(Layout {
            mode,
            columns: 2,
            gap: 8.,
            line_gap: 8.,
            padding: [0.; 4],
            ..Layout::default()
        }));
        frame.bindings.insert("layout.gap".into(), "gap".into());
        frame.bindings.insert("layout.lineGap".into(), "gap".into());
        doc.nodes.insert(id.into(), frame);
        doc.pages[0].children.push(id.into());
    }
    let bytes = fig::export_fig(&doc).unwrap();
    let (message, _, _) = fig::read_fig(&bytes).unwrap();
    let fields = |name: &str| -> Vec<String> {
        let record = message["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r.get("name") == Some(&json!(name)))
            .unwrap();
        record["variableConsumptionMap"]["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["variableField"].as_str().unwrap().to_string())
            .collect()
    };
    assert!(fields("grid").contains(&"GRID_COLUMN_GAP".into()), "{:?}", fields("grid"));
    assert!(fields("grid").contains(&"GRID_ROW_GAP".into()), "{:?}", fields("grid"));
    assert!(fields("stack").contains(&"STACK_SPACING".into()), "{:?}", fields("stack"));
    assert!(fields("stack").contains(&"STACK_COUNTER_SPACING".into()), "{:?}", fields("stack"));
}
