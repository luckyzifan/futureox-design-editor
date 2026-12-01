use futureox_design_kernel::{
    facet::sample_node,
    font::{FontResource, Fonts},
    layout::{self, Flow, GridTrack, Layout, SizeMode, Sizing},
    scene::{Document, Page},
    prototype::{Action, Flow as ProtoFlow, Interaction, Prototype},
};
use serde_json::json;
use std::collections::BTreeMap;

fn base_doc() -> Document {
    Document {
        fd_compatibility: None,
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        schema_version: 38,
        color_management: None,
        raster_profile: None,
        id: "doc-grid-fig".into(),
        name: "Authored Export Suite".into(),
        pages: vec![Page {
            guides: Vec::new(),
            id: "page-1".into(),
            name: "Main Page".into(),
            children: Vec::new(),
            background: "#f8fafc".into(),
        }],
        nodes: Default::default(),
        fonts: BTreeMap::<String, FontResource>::new(),
        animations: Vec::new(),
    }
}

#[test]
fn heterogeneous_grid_tracks_and_explicit_cell_placement_resolve_exact_geometry() {
    let mut doc = base_doc();
    let mut grid = sample_node("grid-root", "frame");
    grid.width = 620.0;
    grid.height = 400.0;
    grid.layout = Some(Box::new(Layout {
        mode: Flow::Grid,
        gap: 10.0,
        line_gap: 12.0,
        padding: [20.0, 20.0, 20.0, 20.0],
        columns: 3,
        fill_rows: false,
        // 120px 1fr 2fr -> available after padding (40) + gaps (20) = 560; fixed=120 -> rem=440 -> 1fr=440/3? Let's make width=610 -> 610-40-20=550, fixed=100 -> rem=450 -> 1fr=150, 2fr=300!
        grid_columns: vec![
            GridTrack::Fixed { value: 120.0 },
            GridTrack::Flex { value: 1.0 },
            GridTrack::Flex { value: 2.0 },
        ],
        grid_rows: vec![
            GridTrack::Fixed { value: 60.0 },
            GridTrack::Hug,
            GridTrack::Flex { value: 1.0 },
        ],
        ..Layout::default()
    }));
    // Adjust width to 640: 640 - 40 (pad) - 20 (2*10 gap) = 580; 580 - 120 = 460? Let's use 610 + 10 = 630?
    // Wait: 120 + 150 + 300 + 20 (gaps) + 40 (pad) = 630!
    grid.width = 630.0;
    grid.sizing = Some(Sizing {
        width: SizeMode::Fixed,
        height: SizeMode::Fixed,
        ..Sizing::default()
    });

    // Item A: explicitly placed at col 3, row 1 (top-right, 300 x 60)
    let mut item_a = sample_node("item-a", "rectangle");
    item_a.width = 50.0;
    item_a.height = 30.0;
    item_a.sizing = Some(Sizing {
        width: SizeMode::Fill,
        height: SizeMode::Fill,
        column_start: Some(3),
        row_start: Some(1),
        ..Sizing::default()
    });

    // Item B: auto-placed! Should take (row 1, col 1..=2) because col 1 & 2 are free (span 2 => 120 + 10 + 150 = 280)
    let mut item_b = sample_node("item-b", "rectangle");
    item_b.width = 80.0;
    item_b.height = 40.0;
    item_b.sizing = Some(Sizing {
        width: SizeMode::Fill,
        height: SizeMode::Fill,
        column_span: 2,
        ..Sizing::default()
    });

    // Item C: explicitly placed at row 2, col 1 (Hug row -> sets row 2 height to 90!)
    let mut item_c = sample_node("item-c", "rectangle");
    item_c.width = 100.0;
    item_c.height = 90.0;
    item_c.sizing = Some(Sizing {
        width: SizeMode::Fill,
        height: SizeMode::Fixed,
        column_start: Some(1),
        row_start: Some(2),
        ..Sizing::default()
    });

    // Item D: auto-placed! Row 1 is full (cols 1-2 by B, col 3 by A); Row 2 col 1 is taken by C -> lands at (row 2, col 2, span 2 => 150 + 10 + 300 = 460)!
    let mut item_d = sample_node("item-d", "rectangle");
    item_d.width = 40.0;
    item_d.height = 50.0;
    item_d.sizing = Some(Sizing {
        width: SizeMode::Fill,
        height: SizeMode::Fill,
        column_span: 2,
        ..Sizing::default()
    });

    // Item E: auto-placed -> lands at (row 3, col 1..=3)! Row 3 is Flex(1.0):
    // Container height = 400; pad = 40; 2 row gaps = 24; row1 = 60, row2 = 90 -> rem = 400 - 40 - 24 - 60 - 90 = 186!
    let mut item_e = sample_node("item-e", "rectangle");
    item_e.width = 40.0;
    item_e.height = 20.0;
    item_e.sizing = Some(Sizing {
        width: SizeMode::Fill,
        height: SizeMode::Fill,
        column_span: 3,
        ..Sizing::default()
    });

    grid.children = vec![
        "item-a".into(),
        "item-b".into(),
        "item-c".into(),
        "item-d".into(),
        "item-e".into(),
    ];
    doc.pages[0].children.push("grid-root".into());
    doc.nodes.insert("grid-root".into(), grid);
    doc.nodes.insert("item-a".into(), item_a);
    doc.nodes.insert("item-b".into(), item_b);
    doc.nodes.insert("item-c".into(), item_c);
    doc.nodes.insert("item-d".into(), item_d);
    doc.nodes.insert("item-e".into(), item_e);

    // Schema < 38 must reject heterogeneous grid tracks / explicit cell placement
    doc.schema_version = 37;
    assert!(doc.validate().is_err());
    doc.schema_version = 38;
    doc.validate().unwrap();

    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    let (cols, rows) = layout::grid_tracks(&doc, "grid-root").unwrap();
    assert_eq!(cols, vec![120.0, 150.0, 300.0]);
    assert_eq!(rows, vec![60.0, 90.0, 186.0]);

    // Verify exact child placements & sizes
    let a = &doc.nodes["item-a"];
    assert_eq!((a.transform.0[4], a.transform.0[5], a.width, a.height), (20.0 + 120.0 + 10.0 + 150.0 + 10.0, 20.0, 300.0, 60.0));
    let b = &doc.nodes["item-b"];
    assert_eq!((b.transform.0[4], b.transform.0[5], b.width, b.height), (20.0, 20.0, 280.0, 60.0));
    let c = &doc.nodes["item-c"];
    assert_eq!((c.transform.0[4], c.transform.0[5], c.width, c.height), (20.0, 20.0 + 60.0 + 12.0, 120.0, 90.0));
    let d = &doc.nodes["item-d"];
    assert_eq!((d.transform.0[4], d.transform.0[5], d.width, d.height), (20.0 + 120.0 + 10.0, 92.0, 460.0, 90.0));
    let e = &doc.nodes["item-e"];
    assert_eq!((e.transform.0[4], e.transform.0[5], e.width, e.height), (20.0, 92.0 + 90.0 + 12.0, 590.0, 186.0));
}

#[test]
fn prototype_media_and_visibility_actions_validate_and_roundtrip_binfmt() {
    let mut doc = base_doc();
    let mut frame = sample_node("frame-1", "frame");
    frame.width = 400.0;
    frame.height = 300.0;
    let mut video_box = sample_node("video-node", "rectangle");
    video_box.width = 200.0;
    video_box.height = 120.0;
    let mut badge = sample_node("badge-node", "rectangle");
    badge.width = 80.0;
    badge.height = 32.0;
    frame.children = vec!["video-node".into(), "badge-node".into()];
    doc.pages[0].children.push("frame-1".into());
    doc.nodes.insert("frame-1".into(), frame);
    doc.nodes.insert("video-node".into(), video_box);
    doc.nodes.insert("badge-node".into(), badge);

    doc.prototype = Some(Prototype {
        start_node: Some("frame-1".into()),
        flows: Some(vec![ProtoFlow {
            id: "flow-main".into(),
            name: "Main".into(),
            start_node: "frame-1".into(),
        }]),
        interactions: BTreeMap::from([(
            "frame-1".into(),
            vec![Interaction {
                trigger: "click".into(),
                delay_ms: 0,
                condition: None,
                key: None,
                end_actions: None,
                actions: vec![
                    Action {
                        kind: "media".into(),
                        target: Some("video-node".into()),
                        media_action: Some("seek".into()),
                        media_skip_to_time: Some(4.5),
                        ..Action::default()
                    },
                    Action {
                        kind: "set-visibility".into(),
                        target: Some("badge-node".into()),
                        value: Some(json!("toggle")),
                        ..Action::default()
                    },
                ],
            }],
        )]),
    });

    doc.schema_version = 37;
    assert!(doc.validate().is_err());
    doc.schema_version = 38;
    doc.validate().unwrap();

    let encoded = futureox_design_kernel::binfmt::encode(&doc);
    let reopened = futureox_design_kernel::binfmt::decode(&encoded).unwrap();
    assert_eq!(reopened.prototype, doc.prototype);
}
