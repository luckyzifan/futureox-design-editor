use futureox_design_kernel::{
    components::{Component, Instance, Property, PropertyKind},
    facet::sample_node,
    fig,
    font::{FontResource, Fonts, TextCase, TextRun, TextStyle},
    interop,
    layout::{self, Align, Flow, GridTrack, Layout, SizeMode, Sizing},
    math::Transform,
    prototype::{Action, Flow as ProtoFlow, Interaction, Prototype},
    scene::{Document, Edge, Effect, Network, Page, Paint, Stop, Stroke, Vertex},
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
            variable_modes: Default::default(),
        }],
        nodes: Default::default(),
        fonts: BTreeMap::<String, FontResource>::new(),
        animations: Vec::new(),
    }
}

#[test]
fn native_fig_ids_survive_mixed_imported_and_new_layers_pages_and_variables() {
    let mut doc = base_doc();
    doc.pages[0].id = "fig-0-7".into();
    doc.pages.push(Page {
        id: "new-page".into(),
        name: "New page".into(),
        children: vec![],
        guides: vec![],
        background: "#ffffff".into(),
        variable_modes: Default::default(),
    });
    for id in ["a-new-layer", "fig-0-2", "fig-1-1", "fig-9-1"] {
        let mut n = sample_node(id, "frame");
        n.name = id.into();
        doc.pages[0].children.push(id.into());
        doc.nodes.insert(id.into(), n);
    }
    doc.design_system = Some(serde_json::from_value(json!({
        "collections": {"theme": {"name": "Theme", "modes": ["Day"], "defaultMode": "Day"}},
        "variables": {"gap": {"name": "Gap", "kind": "number", "collection": "theme", "values": {"Day": 8}}}
    })).unwrap());
    let bytes = fig::export_fig(&doc).unwrap();
    let (message, _, _) = fig::read_fig(&bytes).unwrap();
    let mut seen = std::collections::HashSet::new();
    for record in message["nodeChanges"].as_array().unwrap() {
        let guid = &record["guid"];
        let pair = (
            guid["sessionID"].as_u64().unwrap(),
            guid["localID"].as_u64().unwrap(),
        );
        assert!(seen.insert(pair), "duplicate FIG record GUID {pair:?}");
    }
    let reopened = fig::import_fig_native(&bytes).unwrap();
    assert_eq!(reopened.pages[0].id, "fig-0-7");
    assert_eq!(reopened.nodes.len(), 4);
    for id in ["fig-0-2", "fig-1-1", "fig-9-1"] {
        assert_eq!(reopened.nodes[id].name, id);
    }
    assert_eq!(
        reopened
            .design_system
            .unwrap()
            .variables
            .values()
            .next()
            .unwrap()
            .name,
        "Gap"
    );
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
    assert_eq!(
        (a.transform.0[4], a.transform.0[5], a.width, a.height),
        (20.0 + 120.0 + 10.0 + 150.0 + 10.0, 20.0, 300.0, 60.0)
    );
    let b = &doc.nodes["item-b"];
    assert_eq!(
        (b.transform.0[4], b.transform.0[5], b.width, b.height),
        (20.0, 20.0, 280.0, 60.0)
    );
    let c = &doc.nodes["item-c"];
    assert_eq!(
        (c.transform.0[4], c.transform.0[5], c.width, c.height),
        (20.0, 20.0 + 60.0 + 12.0, 120.0, 90.0)
    );
    let d = &doc.nodes["item-d"];
    assert_eq!(
        (d.transform.0[4], d.transform.0[5], d.width, d.height),
        (20.0 + 120.0 + 10.0, 92.0, 460.0, 90.0)
    );
    let e = &doc.nodes["item-e"];
    assert_eq!(
        (e.transform.0[4], e.transform.0[5], e.width, e.height),
        (20.0, 92.0 + 90.0 + 12.0, 590.0, 186.0)
    );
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
            description: None,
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

#[test]
fn authored_document_exports_to_native_fig_and_roundtrips_cleanly() {
    let mut doc = base_doc();

    // 1x1 transparent PNG data URL
    let png_data_url = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    // Variables & DesignSystem
    doc.design_system = Some(
        serde_json::from_value(json!({
            "collections": {
                "col-theme": {
                    "name": "Theme",
                    "modes": ["Light", "Dark"],
                    "defaultMode": "Light"
                }
            },
            "activeModes": { "col-theme": "Light" },
            "variables": {
                "var-gap": {
                    "name": "Gap",
                    "collection": "col-theme",
                    "kind": "number",
                    "values": { "Light": 16.0, "Dark": 24.0 }
                },
                "var-brand": {
                    "name": "Brand",
                    "collection": "col-theme",
                    "kind": "color",
                    "values": { "Light": "#2563eb", "Dark": "#60a5fa" }
                }
            }
        }))
        .unwrap(),
    );

    // Main Component (`SYMBOL`) + Instance (`INSTANCE`) with text & visibility overrides
    let mut comp = sample_node("comp-btn", "frame");
    comp.name = "Button".into();
    comp.width = 160.0;
    comp.height = 48.0;
    comp.radii = [12.0, 12.0, 12.0, 12.0];
    comp.fills = vec![Paint {
        transform: None,
        id: "p1".into(),
        kind: "solid".into(),
        color: "#2563eb".into(),
        opacity: 1.0,
        visible: true,
        angle: 0.0,
        stops: Vec::new(),
        image: None,
        video: None,
        video_settings: None,
        fit: "cover".into(),
        blend: "normal".into(),
        adjust: None,
        tile: None,
        color_interpolation: None,
        spread_method: None,
        source_node_id: None,
        mesh: None,
        shader: None,
    }];
    comp.bindings
        .insert("fills.0.color".into(), "var-brand".into());
    comp.component = Some(Box::new(Component {
        slots: Default::default(),
        variants: Default::default(),
        properties: BTreeMap::from([(
            "prop-label".into(),
            Property {
                name: "Label".into(),
                kind: PropertyKind::Text,
                target_key: "btn-label".into(),
                also_targets: Vec::new(),
                unbound: false,
                preferred_values: Vec::new(),
                variant_targets: Default::default(),
                variant_values: BTreeMap::new(),
                default_value: json!("Submit"),
            },
        )])
        .into(),
        ..Default::default()
    }));
    let mut comp_label = sample_node("comp-label-node", "text");
    comp_label.name = "Label".into();
    comp_label.component_key = Some("btn-label".into());
    comp_label.width = 100.0;
    comp_label.height = 24.0;
    comp_label.text = "Submit".into();
    comp_label.font_size = 16.0;
    comp_label.text_style = Some(Box::new(TextStyle {
        font_id: "default".into(),
        weight: 600.0,
        list: "bullet".into(),
        list_level: Some(0),
        text_case: TextCase::Upper,
        ..TextStyle::default()
    }));
    comp_label.text_runs = vec![TextRun {
        start: 0,
        end: 6,
        color: Some("#ffffff".into()),
        underline: true,
        ..TextRun::default()
    }]
    .into();
    comp.children = vec!["comp-label-node".into()];

    // Hero Frame with non-uniform Grid (`120px 1fr 2fr`), image card, vector triangle, gradient rect, and button instance
    let mut hero = sample_node("hero-frame", "frame");
    hero.name = "Hero Grid".into();
    hero.transform = Transform([1.0, 0.0, 0.0, 1.0, 240.0, 0.0]);
    hero.width = 800.0;
    hero.height = 500.0;
    hero.clip = true;
    hero.stroke_weights = Some(Box::new([2.0, 0.0, 4.0, 0.0]));
    hero.strokes = vec![Stroke {
        side_weights: None,
        stroke_side: None,
        start_marker: Default::default(),
        end_marker: Default::default(),
        id: "s1".into(),
        paint: Paint {
            transform: None,
            id: "sp1".into(),
            kind: "solid".into(),
            color: "#0f172a".into(),
            opacity: 1.0,
            visible: true,
            angle: 0.0,
            stops: Vec::new(),
            image: None,
            video: None,
            video_settings: None,
            fit: "cover".into(),
            blend: "normal".into(),
            adjust: None,
            tile: None,
            color_interpolation: None,
            spread_method: None,
            source_node_id: None,
            mesh: None,
            shader: None,
        },
        width: 2.0,
        align: "inside".into(),
        cap: "round".into(),
        start_cap: None,
        end_cap: None,
        join: "round".into(),
        miter_limit: 4.0,
        dash: String::new(),
        dash_offset: 0.0,
        center_dashes: false,
        visible: true,
        width_profile: Vec::new(),
    }];
    hero.effects = vec![Effect {
        shadow_knockout: false,
        sketch_shadow_offset: false,
        sketch_backdrop: false,
        zoom_blur: None,
        motion_angle: 0.0,
        motion_zoom_origin: None,
        color_controls: None,
        id: "ef1".into(),
        kind: "shadow".into(),
        visible: true,
        radius: 24.0,
        x: 0.0,
        y: 8.0,
        spread: 0.0,
        color: "#0f172a".into(),
        opacity: 0.2,
        blend: "normal".into(),
        amount: 0.0,
        glass: None,
        texture: None,
        noise: None,
        gradient_blur: None,
        inactive_gradient_blur: None,
        show_shadow_behind_node: Some(false),
        shader: None,
    }];
    hero.layout = Some(Box::new(Layout {
        mode: Flow::Grid,
        gap: 16.0,
        line_gap: 16.0,
        padding: [24.0, 24.0, 24.0, 24.0],
        columns: 3,
        fill_rows: false,
        grid_columns: vec![
            GridTrack::Fixed { value: 120.0 },
            GridTrack::Flex { value: 1.0 },
            GridTrack::Flex { value: 2.0 },
        ],
        grid_rows: vec![
            GridTrack::Fixed { value: 100.0 },
            GridTrack::Flex { value: 1.0 },
        ],
        ..Layout::default()
    }));
    hero.bindings.insert("layout.gap".into(), "var-gap".into());

    let mut avatar = sample_node("avatar-card", "rectangle");
    avatar.name = "Avatar".into();
    avatar.width = 120.0;
    avatar.height = 100.0;
    avatar.radii = [8.0, 16.0, 8.0, 16.0];
    avatar.fills = vec![Paint {
        transform: Some(Transform([0.5, 0., 0., 0.5, 8., 2.])),
        id: "img1".into(),
        kind: "image".into(),
        color: "#000000".into(),
        opacity: 1.0,
        visible: true,
        angle: 0.0,
        stops: Vec::new(),
        image: Some(png_data_url.into()),
        video: None,
        video_settings: None,
        fit: "stretch".into(),
        blend: "normal".into(),
        adjust: None,
        tile: None,
        color_interpolation: None,
        spread_method: None,
        source_node_id: None,
        mesh: None,
        shader: None,
    }];
    avatar.sizing = Some(Sizing {
        width: SizeMode::Fill,
        height: SizeMode::Fill,
        column_start: Some(1),
        row_start: Some(1),
        ..Sizing::default()
    });

    let mut grad_card = sample_node("grad-card", "rectangle");
    grad_card.name = "Banner".into();
    grad_card.width = 200.0;
    grad_card.height = 100.0;
    grad_card.fills = vec![Paint {
        transform: None,
        id: "g1".into(),
        kind: "linear".into(),
        color: "#000000".into(),
        opacity: 1.0,
        visible: true,
        angle: 45.0,
        stops: vec![
            Stop {
                offset: 0.0,
                color: "#3b82f6".into(),
            },
            Stop {
                offset: 1.0,
                color: "#8b5cf6".into(),
            },
        ],
        image: None,
        video: None,
        video_settings: None,
        fit: "cover".into(),
        blend: "normal".into(),
        adjust: None,
        tile: None,
        color_interpolation: None,
        spread_method: None,
        source_node_id: None,
        mesh: None,
        shader: None,
    }];
    grad_card.sizing = Some(Sizing {
        width: SizeMode::Fill,
        height: SizeMode::Fill,
        column_start: Some(2),
        row_start: Some(1),
        column_span: 2,
        ..Sizing::default()
    });

    let mut vec_shape = sample_node("vec-triangle", "vector");
    vec_shape.name = "Custom Vector".into();
    vec_shape.width = 100.0;
    vec_shape.height = 80.0;
    vec_shape.network = Some(
        Network {
            vertices: vec![
                Vertex {
                    id: "v0".into(),
                    x: 0.0,
                    y: 80.0,
                },
                Vertex {
                    id: "v1".into(),
                    x: 50.0,
                    y: 0.0,
                },
                Vertex {
                    id: "v2".into(),
                    x: 100.0,
                    y: 80.0,
                },
            ],
            edges: vec![
                Edge {
                    id: "e0".into(),
                    from: "v0".into(),
                    to: "v1".into(),
                    c1: None,
                    c2: None,
                },
                Edge {
                    id: "e1".into(),
                    from: "v1".into(),
                    to: "v2".into(),
                    c1: None,
                    c2: None,
                },
                Edge {
                    id: "e2".into(),
                    from: "v2".into(),
                    to: "v0".into(),
                    c1: None,
                    c2: None,
                },
            ],
            fill_rule: "evenodd".into(),
            filled_faces: None,
            curve_modes: None,
        }
        .into(),
    );
    vec_shape.fills = vec![Paint {
        transform: None,
        id: "vf1".into(),
        kind: "solid".into(),
        color: "#10b981".into(),
        opacity: 1.0,
        visible: true,
        angle: 0.0,
        stops: Vec::new(),
        image: None,
        video: None,
        video_settings: None,
        fit: "cover".into(),
        blend: "normal".into(),
        adjust: None,
        tile: None,
        color_interpolation: None,
        spread_method: None,
        source_node_id: None,
        mesh: None,
        shader: None,
    }];

    let mut btn_inst = sample_node("btn-inst-1", "frame");
    btn_inst.name = "CTA Button".into();
    btn_inst.width = 160.0;
    btn_inst.height = 48.0;
    btn_inst.instance = Some(Box::new(Instance {
        component_id: "comp-btn".into(),
        property_values: BTreeMap::from([("prop-label".into(), json!("Launch Now"))]),
        overrides: BTreeMap::from([(
            "btn-label".into(),
            BTreeMap::from([("text".into(), json!("Launch Now"))]),
        )]),
        slot_contents: Default::default(),
    }));
    btn_inst.sizing = Some(Sizing {
        column_start: Some(3),
        row_start: Some(2),
        ..Sizing::default()
    });

    hero.children = vec![
        "avatar-card".into(),
        "grad-card".into(),
        "vec-triangle".into(),
        "btn-inst-1".into(),
    ];

    let mut detail = sample_node("detail-frame", "frame");
    detail.name = "Detail Screen".into();
    detail.transform = Transform([1.0, 0.0, 0.0, 1.0, 1100.0, 0.0]);
    detail.width = 400.0;
    detail.height = 300.0;

    doc.pages[0].children = vec![
        "comp-btn".into(),
        "hero-frame".into(),
        "detail-frame".into(),
    ];
    doc.nodes.insert("comp-btn".into(), comp);
    doc.nodes.insert("comp-label-node".into(), comp_label);
    doc.nodes.insert("hero-frame".into(), hero);
    doc.nodes.insert("avatar-card".into(), avatar);
    doc.nodes.insert("grad-card".into(), grad_card);
    doc.nodes.insert("vec-triangle".into(), vec_shape);
    doc.nodes.insert("btn-inst-1".into(), btn_inst);
    doc.nodes.insert("detail-frame".into(), detail);

    doc.prototype = Some(Prototype {
        start_node: Some("hero-frame".into()),
        flows: Some(vec![ProtoFlow {
            id: "f1".into(),
            name: "Checkout".into(),
            start_node: "hero-frame".into(),
            description: None,
        }]),
        interactions: BTreeMap::from([(
            "btn-inst-1".into(),
            vec![Interaction {
                trigger: "click".into(),
                delay_ms: 0,
                condition: None,
                key: None,
                end_actions: None,
                actions: vec![
                    Action {
                        kind: "media".into(),
                        target: Some("avatar-card".into()),
                        media_action: Some("stop".into()),
                        ..Action::default()
                    },
                    Action {
                        kind: "navigate".into(),
                        target: Some("detail-frame".into()),
                        duration_ms: 300,
                        easing_curve: Some("ease-in-out".into()),
                        transition_should_smart_animate: Some(true),
                        transition_reset_interactive_components: Some(true),
                        ..Action::default()
                    },
                ],
            }],
        )]),
    });

    let fig_bytes = interop::export_fig(&doc).expect("export_fig succeeds");
    assert!(
        fig_bytes.starts_with(b"PK\x03\x04"),
        "must be a valid ZIP archive"
    );
    let (message, _, _) = fig::read_fig(&fig_bytes).unwrap();
    let avatar = message["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == "Avatar")
        .unwrap();
    assert_eq!(
        avatar["fillPaints"][0]["imageScaleMode"], "STRETCH",
        "native v106 crop uses the paint transform"
    );

    // Roundtrip back through native .fig report importer!
    let report = interop::import_fig_report(&fig_bytes).expect("re-import exported .fig");
    assert_eq!(report.document.name, "Authored Export Suite");
    report
        .document
        .validate()
        .expect("re-imported document validates");

    let by_name = |name: &str| {
        report
            .document
            .nodes
            .values()
            .find(|n| n.name == name && n.instance_origin.is_none())
            .unwrap_or_else(|| panic!("missing node {name}"))
    };
    let re_hero = by_name("Hero Grid");
    assert_eq!(
        re_hero.stroke_weights.as_deref().copied(),
        Some([2.0, 0.0, 4.0, 0.0])
    );
    assert!((re_hero.effects[0].opacity - 0.2).abs() < 1e-6);
    let re_layout = re_hero.layout.as_ref().expect("hero grid layout");
    assert_eq!(re_layout.mode, Flow::Grid);
    assert_eq!(re_layout.columns, 3);
    assert_eq!(
        re_layout.grid_columns,
        vec![
            GridTrack::Fixed { value: 120.0 },
            GridTrack::Flex { value: 1.0 },
            GridTrack::Flex { value: 2.0 },
        ]
    );
    assert_eq!(
        re_layout.grid_rows,
        vec![
            GridTrack::Fixed { value: 100.0 },
            GridTrack::Flex { value: 1.0 }
        ]
    );

    let re_grad = by_name("Banner");
    assert_eq!(re_grad.sizing_value().column_start, Some(2));
    assert_eq!(re_grad.sizing_value().row_start, Some(1));
    assert_eq!(re_grad.sizing_value().column_span, 2);

    let re_avatar = by_name("Avatar");
    assert_eq!(re_avatar.fills[0].kind, "image");
    assert_eq!(
        re_avatar.fills[0].transform,
        Some(Transform([0.5, 0., 0., 0.5, 8., 2.]))
    );
    assert!(
        re_avatar.fills[0]
            .image
            .as_deref()
            .unwrap()
            .starts_with("data:image/png;base64,")
    );

    let re_btn = by_name("CTA Button");
    let instance = re_btn.instance.as_ref().expect("button instance");
    let label = by_name("Label");
    let label_key = label.component_key.as_deref().unwrap_or(&label.id);
    assert_eq!(instance.overrides[label_key]["text"], "Launch Now");
    assert!(!instance.overrides.contains_key("$root"));
    assert_eq!(re_btn.sizing_value().column_start, Some(3));
    assert_eq!(re_btn.sizing_value().row_start, Some(2));

    let re_proto = report
        .document
        .prototype
        .as_ref()
        .expect("prototype preserved");
    let re_events = &re_proto.interactions[&re_btn.id];
    assert_eq!(re_events[0].actions[0].kind, "media");
    assert_eq!(
        re_events[0].actions[0].media_action.as_deref(),
        Some("stop")
    );
    assert_eq!(re_events[0].actions[1].kind, "navigate");
    assert_eq!(
        re_events[0].actions[1].transition_reset_interactive_components,
        Some(true)
    );

    // Also verify byte-level rewrite_fig works on our freshly exported .fig!
    let rewritten = fig::rewrite_fig(&fig_bytes).expect("rewrite_fig on exported .fig");
    let report2 = interop::import_fig_report(&rewritten).expect("re-import after rewrite_fig");
    assert_eq!(report2.document.nodes.len(), report.document.nodes.len());
}

#[test]
fn fig_page_export_limits_canvas_scope_and_rejects_missing_dependencies() {
    let mut doc = base_doc();
    for (id, name, page) in [
        ("first", "First layer", "page-1"),
        ("second", "Second layer", "page-2"),
    ] {
        let mut node = sample_node(id, "frame");
        node.name = name.into();
        if page == "page-2" {
            doc.pages.push(Page {
                id: page.into(),
                name: "Other".into(),
                children: vec![],
                background: "#ffffff".into(),
                guides: vec![],
                variable_modes: Default::default(),
            });
        }
        doc.pages.last_mut().unwrap().children.push(id.into());
        doc.nodes.insert(id.into(), node);
    }
    let bytes = fig::export_fig_page(doc.clone(), "page-2").unwrap();
    let reopened = interop::import_fig_report(&bytes).unwrap().document;
    assert_eq!(reopened.pages.len(), 1);
    assert_eq!(reopened.pages[0].name, "Other");
    assert_eq!(reopened.nodes.len(), 1);
    assert_eq!(reopened.nodes.values().next().unwrap().name, "Second layer");
    assert!(fig::export_fig_page(doc.clone(), "missing").is_err());

    doc.prototype = Some(Prototype {
        interactions: BTreeMap::from([(
            "second".into(),
            vec![Interaction {
                trigger: "click".into(),
                delay_ms: 0,
                condition: None,
                key: None,
                end_actions: None,
                actions: vec![Action {
                    kind: "navigate".into(),
                    target: Some("first".into()),
                    ..Action::default()
                }],
            }],
        )]),
        ..Prototype::default()
    });
    doc.validate().unwrap();
    assert!(
        fig::export_fig_page(doc, "page-2")
            .unwrap_err()
            .to_string()
            .contains("outside its scope")
    );
}

#[test]
fn fig_export_reports_unrepresentable_paints_prototype_and_stroke_geometry() {
    let mut doc = base_doc();
    let mut node = sample_node("node", "frame");
    let stroke = serde_json::from_value::<Stroke>(json!({
        "id":"s1","width":1,"paint":{"id":"p1","kind":"solid","color":"#000000"}
    }))
    .unwrap();
    // Mixed per-stroke widths now round-trip cleanly via FIG StrokeData (#3149).
    node.strokes = vec![
        stroke.clone(),
        Stroke {
            id: "s2".into(),
            width: 3.,
            ..stroke.clone()
        },
    ];
    doc.pages[0].children.push(node.id.clone());
    doc.nodes.insert(node.id.clone(), node);
    let roundtripped = fig::import_fig_native(&fig::export_fig(&doc).unwrap()).unwrap();
    let imported_node = roundtripped
        .nodes
        .values()
        .find(|n| n.kind == "frame")
        .unwrap();
    assert_eq!(imported_node.strokes.len(), 2);
    assert_eq!(imported_node.strokes[0].width, 1.);
    assert_eq!(imported_node.strokes[1].width, 3.);
    // Sketch-only centerDashes stays fail-closed on FIG export.
    doc.nodes.get_mut("node").unwrap().strokes = vec![Stroke {
        id: "s-center".into(),
        dash: "6 4".into(),
        center_dashes: true,
        ..stroke
    }];
    assert!(
        fig::export_fig(&doc)
            .unwrap_err()
            .to_string()
            .contains("stroke geometry")
    );
    doc.schema_version = doc.schema_version.max(34);
    let node = doc.nodes.get_mut("node").unwrap();
    node.strokes.clear();
    node.fills = vec![serde_json::from_value(json!({
        "kind":"image","color":"#000000","image":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "video":"data:video/webm;base64,GkXfo0KChHdlYm0A"
    })).unwrap()];
    assert!(
        fig::export_fig(&doc)
            .unwrap_err()
            .to_string()
            .contains("video paint")
    );
    doc.nodes.get_mut("node").unwrap().fills.clear();
    doc.prototype = Some(Prototype {
        interactions: BTreeMap::from([(
            "node".into(),
            vec![Interaction {
                trigger: "click".into(),
                delay_ms: 0,
                condition: None,
                key: None,
                end_actions: None,
                actions: vec![Action {
                    kind: "set-visibility".into(),
                    target: Some("node".into()),
                    value: Some(json!("hide")),
                    ..Action::default()
                }],
            }],
        )]),
        ..Prototype::default()
    });
    assert!(
        fig::export_fig(&doc)
            .unwrap_err()
            .to_string()
            .contains("set-visibility")
    );
}

#[test]
fn wrapped_baseline_rows_use_first_text_line_and_fit_both_sides_of_the_baseline() {
    let mut doc = base_doc();
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    let mut row = sample_node("row", "frame");
    row.width = 110.;
    row.layout = Some(Box::new(Layout {
        mode: Flow::Horizontal,
        align: Align::Baseline,
        wrap: true,
        gap: 0.,
        line_gap: 7.,
        padding: [3., 0., 4., 0.],
        ..Layout::default()
    }));
    row.sizing = Some(Sizing {
        height: SizeMode::Hug,
        ..Sizing::default()
    });
    row.children = ["price", "unit", "badge"].map(String::from).to_vec();
    doc.pages[0].children.push(row.id.clone());
    doc.nodes.insert(row.id.clone(), row);
    for (id, size, text) in [("price", 32., "99\n99"), ("unit", 12., "up")] {
        let mut n = sample_node(id, "text");
        n.width = 55.;
        n.height = if id == "price" { 90. } else { 32. };
        n.font_size = size;
        n.text = text.into();
        n.text_style = Some(Box::new(TextStyle::default()));
        doc.nodes.insert(n.id.clone(), n);
    }
    let mut badge = sample_node("badge", "rectangle");
    badge.width = 60.;
    badge.height = 20.;
    doc.nodes.insert(badge.id.clone(), badge);
    layout::resolve(&mut doc, &fonts).unwrap();
    let baseline = |id: &str| {
        let n = &doc.nodes[id];
        n.transform.0[5] + fonts.node_layout(n, Some(n.width)).unwrap().glyphs[0].y
    };
    assert!((baseline("price") - baseline("unit")).abs() < 1e-8);
    let a = &doc.nodes["price"];
    let b = &doc.nodes["unit"];
    let bottom = (a.transform.0[5] + a.height).max(b.transform.0[5] + b.height);
    assert!((doc.nodes["badge"].transform.0[5] - bottom - 7.).abs() < 1e-8);
    assert!((doc.nodes["row"].height - bottom - 7. - 20. - 4.).abs() < 1e-8);
}

#[test]
fn fig_conditional_branches_keep_variables_nested_actions_and_destinations() {
    let mut doc = base_doc();
    for id in ["Start", "Yes", "No"] {
        let mut frame = sample_node(id, "frame");
        frame.name = id.into();
        doc.nodes.insert(id.into(), frame);
        doc.pages[0].children.push(id.into());
    }
    doc.design_system = Some(serde_json::from_value(json!({
        "collections": {"c": {"name":"Modes", "modes":["Day","Night"], "defaultMode":"Day"}},
        "variables": {"count": {"name":"Count","collection":"c","kind":"number","values":{"Day":1,"Night":2}}}
    })).unwrap());
    let expr = json!({"kind":"binary","op":"gt","left":{"kind":"variable","id":"count"},"right":{"kind":"literal","value":0}});
    let increment = json!({"kind":"binary","op":"add","left":{"kind":"variable","id":"count"},"right":{"kind":"literal","value":1}});
    doc.prototype = Some(serde_json::from_value(json!({
        "startNode":"Start","interactions":{"Start":[{"trigger":"click","actions":[{
            "kind":"if","expression":expr, "thenActions":[
                {"kind":"set-variable","targetVariable":"count","targetVariableModeId":"Night","expression":increment},
                {"kind":"navigate","target":"Yes"}],
            "elseActions":[{"kind":"if","expression":{"kind":"unary","op":"not","arg":{"kind":"literal","value":false}},
                "thenActions":[{"kind":"navigate","target":"No"}],"elseActions":[]}]
        }]}]}})).unwrap());
    let bytes = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&bytes).unwrap();
    let id = |name: &str| {
        reopened
            .nodes
            .values()
            .find(|n| n.name == name)
            .unwrap()
            .id
            .as_str()
    };
    let variable = reopened
        .design_system
        .as_ref()
        .unwrap()
        .variables
        .iter()
        .find(|(_, v)| v.name == "Count")
        .unwrap()
        .0;
    let p = reopened.prototype.as_ref().unwrap();
    let branch = &p.interactions[id("Start")][0].actions[0];
    assert_eq!(branch.kind, "if");
    let condition = serde_json::to_value(&branch.expression).unwrap();
    assert_eq!(condition["op"], "gt");
    assert_eq!(condition["left"]["id"], variable.as_str());
    let yes = branch.then_actions.as_ref().unwrap();
    assert_eq!(yes.len(), 2);
    assert_eq!(yes[0].kind, "set-variable");
    assert_eq!(yes[0].target_variable_mode_id.as_deref(), Some("Night"));
    assert_eq!(
        serde_json::to_value(&yes[0].expression).unwrap()["op"],
        "add"
    );
    assert_eq!(yes[1].target.as_deref(), Some(id("Yes")));
    let nested = &branch.else_actions.as_ref().unwrap()[0];
    assert_eq!(
        serde_json::to_value(&nested.expression).unwrap()["op"],
        "not"
    );
    assert_eq!(
        nested.then_actions.as_ref().unwrap()[0].target.as_deref(),
        Some(id("No"))
    );
    assert!(nested.else_actions.as_ref().unwrap().is_empty());
    let actions = &mut doc
        .prototype
        .as_mut()
        .unwrap()
        .interactions
        .get_mut("Start")
        .unwrap()[0]
        .actions;
    actions[0].else_actions = Some(vec![Action {
        kind: "set-visibility".into(),
        target: Some("No".into()),
        value: Some(json!("hide")),
        ..Default::default()
    }]);
    assert!(
        fig::export_fig(&doc)
            .unwrap_err()
            .to_string()
            .contains("set-visibility")
    );
}

#[test]
fn fig_set_variable_exports_modern_target_variable_reference() {
    let mut doc = base_doc();
    let mut frame = sample_node("Start", "frame");
    frame.name = "Start".into();
    doc.nodes.insert("Start".into(), frame);
    doc.pages[0].children.push("Start".into());
    doc.design_system = Some(serde_json::from_value(json!({
        "collections": {"c": {"name": "Modes", "modes": ["Default"], "defaultMode": "Default"}},
        "variables": {"gift": {"name": "Gift wrap selected", "collection": "c", "kind": "boolean", "values": {"Default": false}}}
    })).unwrap());
    doc.prototype = Some(
        serde_json::from_value(json!({
            "interactions": {"Start": [{"trigger": "click", "actions": [
                {"kind": "set-variable", "target": "gift", "value": true},
                {"kind": "if", "expression": {"kind": "variable", "id": "gift"},
                 "thenActions": [{"kind": "back"}], "elseActions": []}
            ]}]}
        }))
        .unwrap(),
    );
    let bytes = fig::export_fig(&doc).unwrap();
    let (message, _, _) = fig::read_fig(&bytes).unwrap();
    let rows = message["nodeChanges"].as_array().unwrap();
    let variable_guid = rows
        .iter()
        .find(|record| record["type"] == "VARIABLE")
        .unwrap()["guid"]
        .clone();
    let action = rows
        .iter()
        .find(|record| record["name"] == "Start")
        .unwrap()["prototypeInteractions"][0]["actions"][0]
        .clone();
    assert_eq!(action["connectionType"], "SET_VARIABLE");
    assert_eq!(action["targetVariable"]["id"]["guid"], variable_guid);
    assert_eq!(action["targetVariableID"], variable_guid);
    assert_eq!(
        action["targetVariableData"]["value"]["boolValue"],
        json!(true)
    );
}

#[test]
fn conditional_else_does_not_consume_an_extra_level_of_the_fig_action_budget() {
    let mut doc = base_doc();
    let start = sample_node("start", "frame");
    doc.pages[0].children.push(start.id.clone());
    doc.nodes.insert(start.id.clone(), start);
    let mut last = json!({"kind":"back"});
    for _ in 0..16 {
        last = json!({"kind":"if","expression":{"kind":"literal","value":false},
            "thenActions":[{"kind":"back"}],"elseActions":[last]});
    }
    doc.prototype = Some(
        serde_json::from_value(json!({"interactions":{
        "start":[{"trigger":"click","actions":[last]}]}}))
        .unwrap(),
    );
    let reopened = fig::import_fig_native(&fig::export_fig(&doc).unwrap()).unwrap();
    let scene = reopened.prototype.unwrap();
    let mut action = &scene.interactions.values().next().unwrap()[0].actions[0];
    for _ in 0..16 {
        assert_eq!(action.kind, "if");
        action = &action.else_actions.as_ref().unwrap()[0];
    }
    assert_eq!(action.kind, "back");
}

#[test]
fn layer_text_flow_survives_fig_export_without_a_line_cap() {
    let mut doc = base_doc();
    let mut text = sample_node("label", "text");
    text.text = "Caption".into();
    text.text_style = Some(
        TextStyle {
            wrap: true,
            wrap_style: "balance".into(),
            truncation: "ending".into(),
            list_spacing: Some(0.),
            variations: vec![futureox_design_kernel::font::TextVariation {
                tag: "slnt".into(),
                value: -8.,
            }],
            line_box_baseline: "sketch-font-leading".into(),
            features: vec!["kern=0".into()],
            ..Default::default()
        }
        .into(),
    );
    doc.pages[0].children.push(text.id.clone());
    doc.nodes.insert(text.id.clone(), text);
    let result = fig::import_fig_native(&fig::export_fig(&doc).unwrap()).unwrap();
    let style = result
        .nodes
        .values()
        .find(|n| n.kind == "text")
        .unwrap()
        .text_style
        .as_ref()
        .unwrap();
    assert_eq!(style.wrap_style, "balance");
    assert_eq!(style.truncation, "ending");
    assert_eq!(style.max_lines, None);
    assert_eq!(style.list_spacing, Some(0.));
    assert_eq!(style.variations[0].tag, "slnt");
    assert_eq!(style.variations[0].value, -8.);
}

#[test]
fn per_run_opentype_features_and_width_height_export_constraints_round_trip_fig() {
    let mut doc = base_doc();
    doc.schema_version = 10;
    let mut card = sample_node("card", "frame");
    card.export_settings = vec![
        futureox_design_kernel::scene::ExportSetting {
            id: "exp-w".into(),
            format: "png".into(),
            scale: 0.0,
            suffix: "_512w".into(),
            include_bounding_box: Some(true),
        },
        futureox_design_kernel::scene::ExportSetting {
            id: "exp-h".into(),
            format: "jpeg".into(),
            scale: 0.0,
            suffix: "_256h".into(),
            include_bounding_box: None,
        },
        futureox_design_kernel::scene::ExportSetting {
            id: "exp-s".into(),
            format: "svg".into(),
            scale: 2.0,
            suffix: "@2x".into(),
            include_bounding_box: None,
        },
    ]
    .into();
    doc.design_system.get_or_insert_with(Default::default).sketch_containers.insert(
        "nodeMetadata".into(),
        json!({
            "card": {
                "format": "fig",
                "bindings": {
                    "sketchExportFormatFields": serde_json::to_string(&json!([
                        { "index": 0, "fields": { "absoluteSize": 512, "visibleScaleType": 1 } },
                        { "index": 1, "fields": { "absoluteSize": 256, "visibleScaleType": 2 } }
                    ])).unwrap()
                }
            }
        }),
    );

    let mut label = sample_node("rich-ot", "text");
    label.text = "0123456789".into();
    label.text_style = Some(
        TextStyle {
            font_id: "default".into(),
            features: vec!["kern".into()],
            ..Default::default()
        }
        .into(),
    );
    label.text_runs = vec![TextRun {
        start: 2,
        end: 6,
        features: Some(vec!["ss01".into(), "-liga".into()]),
        ..TextRun::default()
    }]
    .into();
    card.children = vec![label.id.clone()];
    doc.pages[0].children.push(card.id.clone());
    doc.nodes.insert(card.id.clone(), card);
    doc.nodes.insert(label.id.clone(), label);

    let exported = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&exported).unwrap();
    reopened
        .validate()
        .expect("reopened fig document validates");

    let re_card = reopened.nodes.values().find(|n| n.kind == "frame").unwrap();
    assert_eq!(re_card.export_settings.len(), 3);
    assert_eq!(re_card.export_settings[0].format, "png");
    assert_eq!(re_card.export_settings[0].scale, 0.0);
    assert_eq!(re_card.export_settings[0].suffix, "_512w");
    assert_eq!(re_card.export_settings[0].include_bounding_box, Some(true));
    assert_eq!(re_card.export_settings[1].format, "jpeg");
    assert_eq!(re_card.export_settings[1].scale, 0.0);
    assert_eq!(re_card.export_settings[1].suffix, "_256h");
    assert_eq!(re_card.export_settings[2].scale, 2.0);

    let re_label = reopened.nodes.values().find(|n| n.kind == "text").unwrap();
    assert_eq!(re_label.text_runs.len(), 1);
    let run = &re_label.text_runs[0];
    assert_eq!((run.start, run.end), (2, 6));
    let feats = run
        .features
        .as_ref()
        .expect("per-run OpenType features preserved");
    assert!(feats.contains(&"ss01".to_string()), "{feats:?}");
    assert!(feats.contains(&"-liga".to_string()), "{feats:?}");
}

#[test]
fn child_reorder_patch_localizes_damage_to_displaced_layer_only() {
    let mut before = base_doc();
    let mut a = sample_node("a", "rectangle");
    a.transform = Transform([1.0, 0.0, 0.0, 1.0, 50.0, 50.0]);
    a.width = 40.0;
    a.height = 40.0;
    let mut b = sample_node("b", "rectangle");
    b.transform = Transform([1.0, 0.0, 0.0, 1.0, 2000.0, 2000.0]);
    b.width = 40.0;
    b.height = 40.0;
    let mut c = sample_node("c", "rectangle");
    c.transform = Transform([1.0, 0.0, 0.0, 1.0, 4000.0, 4000.0]);
    c.width = 40.0;
    c.height = 40.0;
    before.pages[0].children = vec!["a".into(), "b".into(), "c".into()];
    before.nodes.insert("a".into(), a);
    before.nodes.insert("b".into(), b);
    before.nodes.insert("c".into(), c);

    // Move "a" to front: ["b", "c", "a"] -> LIS is ["b", "c"], so ONLY "a" (50,50) is damaged!
    let mut after = before.clone();
    after.pages[0].children = vec!["b".into(), "c".into(), "a".into()];
    let patch = futureox_design_kernel::editing::DocumentPatch::between(&before, &after).unwrap();
    let damage = futureox_design_kernel::dirty_region::patch_damage(&before, &after, &patch);
    assert!(
        !damage.full,
        "page root reorder must stay localized: {:?}",
        damage.reason
    );
    let bounds = damage.bounds.expect("finite damage bounds");
    assert!(
        bounds[0] + bounds[2] < 300.0,
        "must not union stationary siblings at 2000/4000: {bounds:?}"
    );
}

#[test]
fn sketch_imported_line_box_baseline_and_fixed_paragraph_export_to_fig_without_regression() {
    use futureox_design_kernel::font::{TextParagraph, TextRun, TextStyle};
    use futureox_design_kernel::scene::ExportSetting;

    for baseline in [
        "sketch-font-leading",
        "sketch-fixed-advance",
        "nearest-point",
    ] {
        let mut doc = base_doc();
        let mut text = sample_node("sketch_txt", "text");
        text.text = "Sketch 117 导出回归验证".into();
        text.font_size = 16.0;
        let style = TextStyle {
            line_height: 1.5,
            line_height_auto: false,
            line_box_baseline: baseline.into(),
            wrap_style: "balance".into(),
            truncation: "ending".into(),
            max_lines: Some(2),
            list_spacing: Some(6.0),
            features: vec!["liga".into(), "-dlig".into()].into(),
            ..TextStyle::default()
        };
        text.text_style = Some(style.into());
        text.text_runs.push(TextRun {
            start: 0,
            end: 6,
            paragraph: Some(TextParagraph {
                minimum_line_height: 24.0,
                maximum_line_height: 24.0,
                spacing: 4.0,
                ..TextParagraph::default()
            }),
            ..TextRun::default()
        });
        text.export_settings.push(ExportSetting {
            id: "png2x".into(),
            format: "png".into(),
            scale: 2.0,
            suffix: "@2x".into(),
            include_bounding_box: None,
        });
        text.export_settings.push(ExportSetting {
            id: "webp1x".into(),
            format: "webp".into(),
            scale: 1.0,
            suffix: String::new(),
            include_bounding_box: None,
        });
        doc.pages[0].children.push("sketch_txt".into());
        doc.nodes.insert("sketch_txt".into(), text);

        let archive = futureox_design_kernel::fig::export_fig(&doc)
            .unwrap_or_else(|e| panic!("Sketch baseline `{baseline}` must export to FIG: {e}"));
        let reopened = futureox_design_kernel::fig::import_fig_native(&archive)
            .expect("exported FIG archive must reopen cleanly");
        let imported_text = reopened
            .nodes
            .values()
            .find(|n| n.kind == "text")
            .expect("reopened text node");
        assert_eq!(imported_text.text, "Sketch 117 导出回归验证");
        let reopened_style = imported_text.text_style.as_ref().expect("text style");
        assert_eq!(reopened_style.wrap_style, "balance");
        assert_eq!(reopened_style.truncation, "ending");
        assert_eq!(reopened_style.max_lines, Some(2));
    }
}
