use futureox_design_kernel::{
    font::Fonts,
    interop::{export_sketch, import_sketch_report, read_zip_public},
    layout,
    scene::Document,
    Engine,
};
use serde_json::{Value, json};
use std::{io::{Cursor, Write}, path::Path};

fn sketch_archive(meta: Value, layer: Value) -> Vec<u8> {
    let document = json!({"_class": "document", "pages": [{"_ref": "pages/p"}]});
    let page = json!({"_class": "page", "do_objectID": "p", "name": "Page", "layers": [layer]});
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, value) in [("meta.json", meta), ("document.json", document), ("pages/p.json", page)] {
        zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn meta() -> Value {
    json!({"app": "com.bohemiancoding.sketch3", "appVersion": "69.2", "version": 134})
}

fn shape(id: &str, name: &str, x: f64, y: f64, width: f64, height: f64) -> Value {
    json!({
        "_class": "rectangle", "do_objectID": id, "name": name,
        "frame": {"x": x, "y": y, "width": width, "height": height},
        "isVisible": true, "resizingConstraint": 63
    })
}

fn inferred(id: &str, frame: [f64; 4], axis: u64, anchor: u64, children: Vec<Value>) -> Value {
    json!({
        "_class": "group", "do_objectID": id, "name": id,
        "frame": {"x": frame[0], "y": frame[1], "width": frame[2], "height": frame[3]},
        "groupLayout": {"_class": "MSImmutableInferredGroupLayout", "axis": axis, "layoutAnchor": anchor},
        "layers": children
    })
}

fn box_at(doc: &Document, id: &str) -> [f64; 4] {
    let node = &doc.nodes[id];
    [node.transform.0[4], node.transform.0[5], node.width, node.height]
}

#[test]
fn hiding_a_direct_child_hugs_the_group_and_keeps_the_start_edge() {
    let fonts = Fonts::new();
    let archive = sketch_archive(meta(), inferred("g", [16., 20., 213., 79.], 0, 0, vec![
        shape("g1", "Group 1", 0., 0., 86., 76.),
        shape("g2", "Group 2", 128., 3., 85., 76.),
    ]));
    let mut doc = import_sketch_report(&archive).unwrap().document;
    // A pristine import keeps every authored frame.
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "g"), [16., 20., 213., 79.]);
    assert_eq!(box_at(&doc, "g1"), [0., 0., 86., 76.]);
    assert_eq!(box_at(&doc, "g2"), [128., 3., 85., 76.]);

    doc.nodes.get_mut("g2").unwrap().visible = false;
    layout::resolve(&mut doc, &fonts).unwrap();
    // The 42px gap is larger than the 0 trailing padding, so it stays.
    // Width is 86 + 42. Group 1 does not move.
    assert_eq!(box_at(&doc, "g"), [16., 20., 128., 79.]);
    assert_eq!(box_at(&doc, "g1"), [0., 0., 86., 76.]);
    // Hidden layers keep their authored frame.
    assert_eq!(box_at(&doc, "g2"), [128., 3., 85., 76.]);

    // The hidden layer can be shown again; the archived content returns.
    doc.nodes.get_mut("g2").unwrap().visible = true;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "g"), [16., 20., 213., 79.]);
    assert_eq!(box_at(&doc, "g1"), [0., 0., 86., 76.]);
    assert_eq!(box_at(&doc, "g2"), [128., 3., 85., 76.]);
}

#[test]
fn hiding_the_leading_block_reflows_a_vertical_smart_layout() {
    let fonts = Fonts::new();
    let archive = sketch_archive(meta(), inferred("g", [0., 0., 86., 76.], 1, 0, vec![
        shape("title", "Group title", 0., 0., 46., 21.),
        shape("link-a", "Link", 1., 24., 85., 26.),
        shape("link-b", "Link", 1., 50., 85., 26.),
    ]));
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "g"), [0., 0., 86., 76.]);
    assert_eq!(box_at(&doc, "title"), [0., 0., 46., 21.]);

    doc.nodes.get_mut("title").unwrap().visible = false;
    layout::resolve(&mut doc, &fonts).unwrap();
    // The title's 0 leading and 3px following space collapse to 3.
    assert_eq!(box_at(&doc, "g"), [0., 0., 86., 55.]);
    assert_eq!(box_at(&doc, "link-a"), [1., 3., 85., 26.]);
    assert_eq!(box_at(&doc, "link-b"), [1., 29., 85., 26.]);
    assert_eq!(box_at(&doc, "title"), [0., 0., 46., 21.]);
}

#[test]
fn layout_anchors_keep_the_center_or_trailing_edge_when_a_child_hides() {
    let fonts = Fonts::new();
    for (anchor, group) in [
        (0, [0., 0., 130., 40.]),
        (1, [35., 0., 130., 40.]),
        (2, [70., 0., 130., 40.]),
    ] {
        let archive = sketch_archive(meta(), inferred("g", [0., 0., 200., 40.], 0, anchor, vec![
            shape("a", "a", 10., 5., 40., 20.),
            shape("b", "b", 70., 5., 50., 20.),
            shape("c", "c", 140., 5., 40., 20.),
        ]));
        let mut doc = import_sketch_report(&archive).unwrap().document;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_eq!(box_at(&doc, "g"), [0., 0., 200., 40.], "anchor {anchor} pristine");
        assert_eq!(box_at(&doc, "a"), [10., 5., 40., 20.], "anchor {anchor} pristine a");

        doc.nodes.get_mut("b").unwrap().visible = false;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_eq!(box_at(&doc, "g"), group, "anchor {anchor} group");
        // Children stay in group-local coordinates; the anchor moves the frame.
        assert_eq!(box_at(&doc, "a"), [10., 5., 40., 20.], "anchor {anchor} a");
        assert_eq!(box_at(&doc, "c"), [70., 5., 40., 20.], "anchor {anchor} c");
        assert_eq!(box_at(&doc, "b"), [70., 5., 50., 20.], "anchor {anchor} hidden b");
    }
}

#[test]
fn widening_a_child_keeps_the_middle_or_end_anchor_edge() {
    let fonts = Fonts::new();
    for (anchor, origin) in [(1, -5.), (2, -10.)] {
        let archive = sketch_archive(meta(), inferred("g", [0., 0., 200., 40.], 0, anchor, vec![
            shape("a", "a", 10., 5., 40., 20.),
            shape("b", "b", 70., 5., 50., 20.),
            shape("c", "c", 140., 5., 40., 20.),
        ]));
        let mut doc = import_sketch_report(&archive).unwrap().document;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_eq!(box_at(&doc, "g"), [0., 0., 200., 40.], "anchor {anchor} pristine");

        doc.nodes.get_mut("b").unwrap().width = 60.;
        layout::resolve(&mut doc, &fonts).unwrap();
        // Content 40+60+40 with 20 gaps and 10/20 padding is 210. The anchor
        // keeps the middle or trailing group edge, so the frame grows left.
        assert_eq!(box_at(&doc, "g"), [origin, 0., 210., 40.], "anchor {anchor} group");
        assert_eq!(box_at(&doc, "a"), [10., 5., 40., 20.], "anchor {anchor} a");
        assert_eq!(box_at(&doc, "b"), [70., 5., 60., 20.], "anchor {anchor} b");
        assert_eq!(box_at(&doc, "c"), [150., 5., 40., 20.], "anchor {anchor} c");
    }
}

#[test]
fn widening_a_child_reflows_and_reexports_the_inferred_layout() {
    let fonts = Fonts::new();
    let archive = sketch_archive(
        meta(),
        json!({
            "_class": "group", "do_objectID": "g", "name": "g",
            "frame": {"x": 0, "y": 0, "width": 200, "height": 40},
            "groupLayout": {"_class": "MSImmutableInferredGroupLayout", "axis": 0,
                "layoutAnchor": 0, "minSize": 240, "maxSize": 260},
            "layers": [
                {"_class": "rectangle", "do_objectID": "a", "name": "a",
                 "frame": {"x": 10, "y": 5, "width": 40, "height": 20}},
                {"_class": "rectangle", "do_objectID": "b", "name": "b",
                 "frame": {"x": 70, "y": 5, "width": 50, "height": 20}},
                {"_class": "rectangle", "do_objectID": "c", "name": "c",
                 "frame": {"x": 140, "y": 5, "width": 40, "height": 20}}
            ]
        }),
    );
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "g"), [0., 0., 200., 40.]);

    doc.nodes.get_mut("b").unwrap().width = 60.;
    layout::resolve(&mut doc, &fonts).unwrap();
    // Content 40+60+40 with 20 gaps and 10/20 padding = 210, raised to min 240.
    assert_eq!(box_at(&doc, "g"), [0., 0., 240., 40.]);
    assert_eq!(box_at(&doc, "a"), [10., 5., 40., 20.]);
    assert_eq!(box_at(&doc, "b"), [70., 5., 60., 20.]);
    assert_eq!(box_at(&doc, "c"), [150., 5., 40., 20.]);

    let exported = export_sketch(&doc).unwrap();
    let files = read_zip_public(&exported).unwrap();
    let (_, page) = files.iter().find(|(name, _)| name.starts_with("pages/")).unwrap();
    let page: Value = serde_json::from_slice(page).unwrap();
    let layout = &page["layers"][0]["groupLayout"];
    assert_eq!(layout["_class"], json!("MSImmutableInferredGroupLayout"));
    assert_eq!(layout["axis"], json!(0));
    assert_eq!(layout["layoutAnchor"], json!(0));
    assert_eq!(layout["minSize"], json!(240));
    assert_eq!(layout["maxSize"], json!(260));

    let mut reopened = import_sketch_report(&exported).unwrap().document;
    layout::resolve(&mut reopened, &fonts).unwrap();
    assert_eq!(box_at(&reopened, "g"), [0., 0., 240., 40.]);
    assert_eq!(box_at(&reopened, "c"), [150., 5., 40., 20.]);
}

#[test]
fn hiding_a_content_layer_resizes_the_background_and_keeps_the_content_gap() {
    let fonts = Fonts::new();
    let archive = sketch_archive(meta(), inferred("button", [0., 0., 104., 32.], 0, 0, vec![
        shape("bg", "Background", 0., 0., 104., 32.),
        shape("icon", "Icon", 16., 8., 16., 16.),
        shape("label", "Label", 39., 6., 49., 20.),
    ]));
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "button"), [0., 0., 104., 32.]);
    assert_eq!(box_at(&doc, "icon"), [16., 8., 16., 16.]);

    doc.nodes.get_mut("icon").unwrap().visible = false;
    layout::resolve(&mut doc, &fonts).unwrap();
    // Leading 16, label 49, trailing 16. The background stretches to that box.
    assert_eq!(box_at(&doc, "button"), [0., 0., 81., 32.]);
    assert_eq!(box_at(&doc, "label"), [16., 6., 49., 20.]);
    assert_eq!(box_at(&doc, "bg"), [0., 0., 81., 32.]);
    assert_eq!(box_at(&doc, "icon"), [16., 8., 16., 16.]);
}

#[test]
fn an_overlapping_horizontal_archive_reflows_the_vertical_stack() {
    let fonts = Fonts::new();
    // WFP Group 1 is archived as horizontal, but the text blocks only stack on Y.
    let archive = sketch_archive(meta(), inferred("g", [0., 0., 86., 76.], 0, 0, vec![
        shape("link-a", "Link", 1., 24., 85., 26.),
        shape("link-b", "Link", 1., 50., 85., 26.),
        shape("title", "Group title", 0., 0., 46., 21.),
    ]));
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "g"), [0., 0., 86., 76.]);
    assert_eq!(box_at(&doc, "title"), [0., 0., 46., 21.]);

    doc.nodes.get_mut("title").unwrap().visible = false;
    layout::resolve(&mut doc, &fonts).unwrap();
    // Archived axis is horizontal overlap, so the vertical stack is used.
    // The title's 0 leading and 3px gap collapse to 3. X stays put.
    assert_eq!(box_at(&doc, "g"), [0., 0., 86., 55.]);
    assert_eq!(box_at(&doc, "link-a"), [1., 3., 85., 26.]);
    assert_eq!(box_at(&doc, "link-b"), [1., 29., 85., 26.]);
    assert_eq!(box_at(&doc, "title"), [0., 0., 46., 21.]);

    let exported = export_sketch(&doc).unwrap();
    let files = read_zip_public(&exported).unwrap();
    let (_, page) = files.iter().find(|(name, _)| name.starts_with("pages/")).unwrap();
    let page: Value = serde_json::from_slice(page).unwrap();
    assert_eq!(page["layers"][0]["groupLayout"]["axis"], json!(0));
    assert_eq!(page["layers"][0]["groupLayout"]["layoutAnchor"], json!(0));
}

#[test]
fn overlapping_negative_spacing_stays_on_the_archived_axis() {
    let fonts = Fonts::new();
    let archive = sketch_archive(meta(), inferred("row", [0., 0., 100., 40.], 0, 0, vec![
        shape("a", "a", 0., 0., 40., 40.),
        shape("b", "b", 30., 0., 40., 40.),
        shape("c", "c", 60., 0., 40., 40.),
    ]));
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    doc.nodes.get_mut("b").unwrap().visible = false;
    layout::resolve(&mut doc, &fonts).unwrap();
    // Gap is -10. The row shares a cross-axis band, so it does not become a column.
    assert_eq!(box_at(&doc, "row"), [0., 0., 70., 40.]);
    assert_eq!(box_at(&doc, "a"), [0., 0., 40., 40.]);
    assert_eq!(box_at(&doc, "c"), [30., 0., 40., 40.]);
    assert_eq!(box_at(&doc, "b"), [30., 0., 40., 40.]);
}

#[test]
fn nonuniform_authored_spacing_stays_untouched_until_content_changes() {
    let fonts = Fonts::new();
    let archive = sketch_archive(meta(), inferred("g", [0., 0., 130., 20.], 0, 0, vec![
        shape("a", "a", 0., 0., 20., 20.),
        shape("b", "b", 50., 0., 20., 20.),
        shape("c", "c", 90., 0., 20., 20.),
    ]));
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "g"), [0., 0., 130., 20.]);
    assert_eq!(box_at(&doc, "a"), [0., 0., 20., 20.]);
    assert_eq!(box_at(&doc, "b"), [50., 0., 20., 20.]);
    assert_eq!(box_at(&doc, "c"), [90., 0., 20., 20.]);

    // The first authored gap (30) becomes the inferred spacing after an edit;
    // the authored trailing gap (130 - 110 = 20) stays.
    doc.nodes.get_mut("b").unwrap().visible = false;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "g"), [0., 0., 90., 20.]);
    assert_eq!(box_at(&doc, "a"), [0., 0., 20., 20.]);
    assert_eq!(box_at(&doc, "c"), [50., 0., 20., 20.]);
}

fn find_source_layer<'a>(layer: &'a Value, id: &str) -> Option<&'a Value> {
    if layer["do_objectID"] == id {
        return Some(layer);
    }
    layer["layers"].as_array()?.iter().find_map(|child| find_source_layer(child, id))
}

#[test]
fn real_wfp_links_group_reflows_after_hiding_group_2() {
    const LINKS: &str = "776004CF-9A44-4D34-93D9-08EFFB8105DE";
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let fixture = project.join("testing/fixtures/sketch-public-20261105/ui-design-kit/[Legacy] WFP UI Kit.sketch");
    let files = read_zip_public(&std::fs::read(fixture).unwrap()).unwrap();
    let meta: Value = serde_json::from_slice(&files["meta.json"]).unwrap();
    let links = files.iter().filter(|(name, _)| name.starts_with("pages/"))
        .find_map(|(_, bytes)| {
            let page: Value = serde_json::from_slice(bytes).ok()?;
            find_source_layer(&page, LINKS).cloned()
        })
        .expect("Links layer");
    let archive = sketch_archive(meta, links);
    // The WFP panel text uses Hug sizing, so resolve needs a real face.
    let mut engine = Engine::new();
    engine.load_font(&std::fs::read(project.join("frontend/design-client/public/fonts/NotoSansSC.ttf")).unwrap()).unwrap();
    let mut doc = import_sketch_report(&archive).unwrap().document;
    let links = LINKS.to_owned();
    let group_1 = "848C133C-6E43-4F01-A2B9-2C3A78AD8607".to_owned();
    let group_2 = "79862C8E-1406-4042-88F7-B4C3C05F8D29".to_owned();
    layout::resolve(&mut doc, &engine.fonts).unwrap();
    assert_eq!(box_at(&doc, &links), [16., 20., 213., 79.]);
    assert_eq!(box_at(&doc, &group_1), [0., 0., 86., 76.]);

    doc.nodes.get_mut(&group_2).unwrap().visible = false;
    layout::resolve(&mut doc, &engine.fonts).unwrap();
    assert_eq!(box_at(&doc, &links), [16., 20., 128., 79.]);
    assert_eq!(box_at(&doc, &group_1), [0., 0., 86., 76.]);
    assert_eq!(box_at(&doc, &group_2), [128., 3., 85., 76.]);
}

#[test]
fn batch_hide_reflow_on_uneven_rows() {
    let fonts = Fonts::new();
    let mut layers = Vec::new();
    for index in 0..400 {
        let y = index as f64 * 30.;
        layers.push(inferred(
            &format!("g{index}"),
            [0., y, 120., 20.],
            0,
            0,
            vec![
                shape(&format!("a{index}"), "a", 0., 0., 20., 20.),
                shape(&format!("b{index}"), "b", 30., 0., 20., 20.),
                shape(&format!("c{index}"), "c", 90., 0., 20., 20.),
            ],
        ));
    }
    let parent = json!({
        "_class": "group", "do_objectID": "page-group", "name": "page-group",
        "frame": {"x": 0, "y": 0, "width": 120, "height": 12000},
        "layers": layers
    });
    let archive = sketch_archive(meta(), parent);
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    for index in 0..400 {
        doc.nodes.get_mut(&format!("b{index}")).unwrap().visible = false;
    }
    layout::resolve(&mut doc, &fonts).unwrap();
    // Gap 10 then 40. Hiding b keeps 40, so c lands at 60 and the row is 90 wide.
    for index in 0..400 {
        let y = index as f64 * 30.;
        assert_eq!(box_at(&doc, &format!("g{index}")), [0., y, 90., 20.], "group {index}");
        assert_eq!(box_at(&doc, &format!("a{index}")), [0., 0., 20., 20.], "a {index}");
        assert_eq!(box_at(&doc, &format!("c{index}")), [60., 0., 20., 20.], "c {index}");
    }
}

/// WFP `Components/Checkbox/03 Group/01 Group of 1` frames, drawn as rectangles
/// so the import does not need the missing symbol masters. Gaps are 8 then 16.
/// Sketch keeps the larger space beside a removed layer.
#[test]
fn uneven_checkbox_stack_keeps_the_larger_gap_when_the_middle_hides() {
    let fonts = Fonts::new();
    let archive = sketch_archive(meta(), inferred("checkbox", [0., 0., 127., 79.], 1, 0, vec![
        shape("title", "Group title", 0., 0., 123., 14.),
        shape("helper", "Group helper text", 0., 22., 73., 19.),
        shape("box", "Checkbox", 0., 57., 127., 22.),
    ]));
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "checkbox"), [0., 0., 127., 79.]);
    assert_eq!(box_at(&doc, "helper"), [0., 22., 73., 19.]);

    doc.nodes.get_mut("helper").unwrap().visible = false;
    layout::resolve(&mut doc, &fonts).unwrap();
    // Spaces beside the helper are 8 and 16. The larger 16 stays, so the
    // checkbox moves from y=57 to y=30 and the group height becomes 52.
    assert_eq!(box_at(&doc, "checkbox"), [0., 0., 127., 52.]);
    assert_eq!(box_at(&doc, "title"), [0., 0., 123., 14.]);
    assert_eq!(box_at(&doc, "box"), [0., 30., 127., 22.]);
    assert_eq!(box_at(&doc, "helper"), [0., 22., 73., 19.]);
}

/// Later gaps are not rewritten to the first gap when a child grows.
#[test]
fn widening_keeps_each_archived_gap() {
    let fonts = Fonts::new();
    let archive = sketch_archive(meta(), inferred("row", [0., 0., 120., 20.], 0, 0, vec![
        shape("a", "a", 0., 0., 20., 20.),
        shape("b", "b", 30., 0., 20., 20.),
        shape("c", "c", 90., 0., 20., 20.),
    ]));
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    doc.nodes.get_mut("b").unwrap().width = 30.;
    layout::resolve(&mut doc, &fonts).unwrap();
    // Gaps stay 10 and 40. Trailing stays 10. The group grows by 10, to 130.
    assert_eq!(box_at(&doc, "row"), [0., 0., 130., 20.]);
    assert_eq!(box_at(&doc, "a"), [0., 0., 20., 20.]);
    assert_eq!(box_at(&doc, "b"), [30., 0., 30., 20.]);
    assert_eq!(box_at(&doc, "c"), [100., 0., 20., 20.]);
}

/// WFP navigation items end with a 22.5 gap and 0.5 trailing padding, anchor 2.
#[test]
fn hiding_the_last_item_keeps_the_larger_end_space_and_the_anchor() {
    let fonts = Fonts::new();
    let archive = sketch_archive(meta(), inferred("nav", [0., 0., 399., 22.], 0, 2, vec![
        shape("n0", "Navigation item", 0., 0., 82., 22.),
        shape("n1", "Navigation item", 106., 0., 82., 22.),
        shape("n2", "Navigation item", 212., 0., 82., 22.),
        shape("n3", "Navigation item", 316.5, 0., 82., 22.),
    ]));
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "nav"), [0., 0., 399., 22.]);
    doc.nodes.get_mut("n3").unwrap().visible = false;
    layout::resolve(&mut doc, &fonts).unwrap();
    // max(22.5, 0.5) stays as the end padding. Width 316.5. The right edge stays.
    assert_eq!(box_at(&doc, "nav"), [82.5, 0., 316.5, 22.]);
    assert_eq!(box_at(&doc, "n0"), [0., 0., 82., 22.]);
    assert_eq!(box_at(&doc, "n1"), [106., 0., 82., 22.]);
    assert_eq!(box_at(&doc, "n2"), [212., 0., 82., 22.]);
    assert_eq!(box_at(&doc, "n3"), [316.5, 0., 82., 22.]);
}

#[test]
fn real_wfp_group_1_hides_its_title_along_the_vertical_stack() {
    const LINKS: &str = "776004CF-9A44-4D34-93D9-08EFFB8105DE";
    const GROUP_1: &str = "848C133C-6E43-4F01-A2B9-2C3A78AD8607";
    const TITLE: &str = "7A08F7D2-1CBA-4605-8F38-0FBFC6193EBA";
    const LOWER: &str = "5A651D93-A2CF-47F2-9969-C4095733D810";
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let fixture = project.join("testing/fixtures/sketch-public-20261105/ui-design-kit/[Legacy] WFP UI Kit.sketch");
    let files = read_zip_public(&std::fs::read(fixture).unwrap()).unwrap();
    let meta: Value = serde_json::from_slice(&files["meta.json"]).unwrap();
    let links = files.iter().filter(|(name, _)| name.starts_with("pages/"))
        .find_map(|(_, bytes)| {
            let page: Value = serde_json::from_slice(bytes).ok()?;
            find_source_layer(&page, LINKS).cloned()
        })
        .expect("Links layer");
    let archive = sketch_archive(meta, links);
    let mut engine = Engine::new();
    engine.load_font(&std::fs::read(project.join("frontend/design-client/public/fonts/NotoSansSC.ttf")).unwrap()).unwrap();
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &engine.fonts).unwrap();
    let before_group = box_at(&doc, GROUP_1);
    let before_lower = box_at(&doc, LOWER);
    assert_eq!(before_group[2], 86.);
    doc.nodes.get_mut(TITLE).unwrap().visible = false;
    layout::resolve(&mut doc, &engine.fonts).unwrap();
    let group = box_at(&doc, GROUP_1);
    let lower = box_at(&doc, LOWER);
    let title = box_at(&doc, TITLE);
    assert_eq!(group[0], before_group[0]);
    assert_eq!(group[2], before_group[2]);
    assert!(group[3] < before_group[3], "group height {group:?} did not shrink from {before_group:?}");
    assert_eq!(lower[0], before_lower[0]);
    assert!(lower[1] < before_lower[1], "lower link {lower:?} did not move up from {before_lower:?}");
    assert_eq!(title[0], 0.);
    let exported = export_sketch(&doc).unwrap();
    let files = read_zip_public(&exported).unwrap();
    let (_, page) = files.iter().find(|(name, _)| name.starts_with("pages/")).unwrap();
    let page: Value = serde_json::from_slice(page).unwrap();
    let group = find_source_layer(&page, GROUP_1).unwrap();
    assert_eq!(group["groupLayout"]["axis"], json!(0));
    assert_eq!(group["groupLayout"]["layoutAnchor"], json!(0));
}

#[test]
fn middle_and_end_anchors_respect_min_size_and_keep_archived_group_layout_when_flow_is_none() {
    let fonts = Fonts::new();
    for (anchor, expected_group, expected_a, expected_c) in [
        // Content shrinks from 200 to 130, clamped to minSize=160 (+30 slack):
        // anchor 1 (middle): group centers at x=20..180, children shift +15.
        (1, [20., 0., 160., 40.], [25., 5., 40., 20.], [85., 5., 40., 20.]),
        // anchor 2 (end): group keeps right edge at x=40..200, children shift +30
        // so c stays 20px from the pinned right edge (40 + 100 + 40 = 180).
        (2, [40., 0., 160., 40.], [40., 5., 40., 20.], [100., 5., 40., 20.]),
    ] {
        let archive = sketch_archive(
            meta(),
            json!({
                "_class": "group", "do_objectID": "g", "name": "g",
                "frame": {"x": 0, "y": 0, "width": 200, "height": 40},
                "groupLayout": {"_class": "MSImmutableInferredGroupLayout", "axis": 0,
                    "layoutAnchor": anchor, "minSize": 160, "maxSize": 260},
                "layers": [
                    shape("a", "a", 10., 5., 40., 20.),
                    shape("b", "b", 70., 5., 50., 20.),
                    shape("c", "c", 140., 5., 40., 20.),
                ]
            }),
        );
        let mut doc = import_sketch_report(&archive).unwrap().document;
        // Explicit Flow::None (e.g. normalized layout object) still reflows and re-exports.
        doc.nodes.get_mut("g").unwrap().layout = Some(Box::new(layout::Layout {
            mode: layout::Flow::None,
            ..layout::Layout::default()
        }));
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_eq!(box_at(&doc, "g"), [0., 0., 200., 40.], "anchor {anchor} pristine");

        doc.nodes.get_mut("b").unwrap().visible = false;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_eq!(box_at(&doc, "g"), expected_group, "anchor {anchor} hidden group");
        assert_eq!(box_at(&doc, "a"), expected_a, "anchor {anchor} hidden a");
        assert_eq!(box_at(&doc, "c"), expected_c, "anchor {anchor} hidden c");

        let exported = export_sketch(&doc).unwrap();
        let files = read_zip_public(&exported).unwrap();
        let (_, page) = files.iter().find(|(name, _)| name.starts_with("pages/")).unwrap();
        let page: Value = serde_json::from_slice(page).unwrap();
        let group_layout = &page["layers"][0]["groupLayout"];
        assert_eq!(group_layout["_class"], json!("MSImmutableInferredGroupLayout"));
        assert_eq!(group_layout["axis"], json!(0));
        assert_eq!(group_layout["layoutAnchor"], json!(anchor));
        assert_eq!(group_layout["minSize"], json!(160));
        assert_eq!(group_layout["maxSize"], json!(260));

        // Unhiding restores exact authored frames.
        doc.nodes.get_mut("b").unwrap().visible = true;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_eq!(box_at(&doc, "g"), [0., 0., 200., 40.], "anchor {anchor} restored group");
        assert_eq!(box_at(&doc, "a"), [10., 5., 40., 20.], "anchor {anchor} restored a");
        assert_eq!(box_at(&doc, "b"), [70., 5., 50., 20.], "anchor {anchor} restored b");
        assert_eq!(box_at(&doc, "c"), [140., 5., 40., 20.], "anchor {anchor} restored c");
    }
}
