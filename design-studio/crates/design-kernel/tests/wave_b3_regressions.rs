use futureox_design_kernel::{
    Engine, RenderOptions, RulerUnit,
    animation::{Pose, Sample},
    convert_ruler_unit,
    dirty_region::{TileGrid, dirty_region},
    fig::{export_fig, import_fig_native},
    ops::Op,
    parse_ruler_unit,
    scene::Document,
};
use serde_json::json;

fn png_chunks(png: &[u8]) -> Vec<([u8; 4], &[u8])> {
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    let mut out = Vec::new();
    let mut i = 8usize;
    while i + 12 <= png.len() {
        let len = u32::from_be_bytes(png[i..i + 4].try_into().unwrap()) as usize;
        let kind: [u8; 4] = png[i + 4..i + 8].try_into().unwrap();
        let data = &png[i + 8..i + 8 + len];
        out.push((kind, data));
        i += 12 + len;
    }
    out
}

#[test]
fn issue_2680_cjk_list_uppercase_text_motion_does_not_panic() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "11111111-1111-4111-8111-111111111111",
        "name": "CJK List Motion",
        "pages": [{ "id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["t1"] }],
        "nodes": {
            "t1": {
                "id": "t1",
                "kind": "text",
                "width": 260,
                "height": 120,
                "text": "第一行 item\n第二行 more",
                "fontSize": 20,
                "fills": [{ "kind": "solid", "color": "#111111" }],
                "textStyle": {
                    "list": "bullet",
                    "textCase": "upper",
                    "wrap": true
                },
                "textRuns": [
                    { "start": 0, "end": 8, "color": "#222222" },
                    { "start": 9, "end": 17, "color": "#cc2222", "textCase": "upper" }
                ],
                "transform": [1, 0, 0, 1, 16, 16]
            }
        },
        "animations": [{
            "id": "clip-1",
            "name": "Text Motion",
            "pageId": "p1",
            "durationMs": 1000,
            "delayMs": 0,
            "repeat": "once",
            "tracks": [],
            "motion": {
                "textAnimations": [{
                    "nodeId": "t1",
                    "effects": [
                        { "property": "opacity", "unit": "character", "amount": 0, "durationMs": 300, "staggerMs": 40 },
                        { "property": "y", "unit": "character", "amount": 10, "durationMs": 300, "staggerMs": 40 }
                    ]
                }]
            }
        }]
    }))
    .unwrap();
    doc.validate().unwrap();
    let json_str = serde_json::to_string(&doc).unwrap();
    let mut engine = Engine::new();
    engine
        .load_font(include_bytes!(
            "../../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
    engine.load_document(&json_str).unwrap();
    let mut opts: RenderOptions = serde_json::from_value(json!({
        "pageId": "p1", "width": 300, "height": 160,
        "view": { "x": 0, "y": 0, "zoom": 1 }, "rasterProfile": "analytic"
    }))
    .unwrap();
    opts.animation = Some(Sample {
        clip_id: "clip-1".into(),
        time_ms: 250.,
    });
    let rgba = engine.render_unretained(&opts).unwrap();
    assert_eq!(rgba.len(), 300 * 160 * 4);
}

#[test]
fn issue_2680_path_trim_accepts_keyframed_stroke_width_zero_to_four() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "22222222-2222-4222-8222-222222222222",
        "name": "Path Trim Animated Stroke",
        "pages": [{ "id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["r1"] }],
        "nodes": {
            "r1": {
                "id": "r1",
                "kind": "vector",
                "width": 100,
                "height": 60,
                "vectorGeometry": {
                    "fillRule": "nonzero",
                    "fill": [{"move": [0, 0]}, {"line": [100, 0]}, {"line": [100, 60]}, "close"]
                },
                "fills": [],
                "strokes": [{ "align": "center", "width": 0, "visible": true, "paint": { "kind": "solid", "color": "#112233", "visible": true } }],
                "transform": [1, 0, 0, 1, 20, 20]
            }
        }
    }))
    .unwrap();
    let start_pose = Pose::from(&doc.nodes["r1"]);
    let mut end_pose = start_pose.clone();
    end_pose.strokes[0].width = 4.;
    doc.animations = vec![
        serde_json::from_value(json!({
            "id": "clip-trim",
            "name": "Trim",
            "pageId": "p1",
            "durationMs": 1000,
            "delayMs": 0,
            "repeat": "once",
            "tracks": [{
                "nodeId": "r1",
                "keyframes": [
                    { "timeMs": 0, "value": start_pose },
                    { "timeMs": 1000, "value": end_pose }
                ]
            }],
            "motion": {
                "pathTrims": [{
                    "nodeId": "r1",
                    "end": [
                        { "timeMs": 0, "value": 0 },
                        { "timeMs": 1000, "value": 1 }
                    ]
                }]
            }
        }))
        .unwrap(),
    ];
    doc.validate().unwrap();
    let json_str = serde_json::to_string(&doc).unwrap();
    let mut engine = Engine::new();
    engine
        .load_font(include_bytes!(
            "../../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
    engine.load_document(&json_str).unwrap();
    for t in [0., 500., 1000.] {
        let mut opts: RenderOptions = serde_json::from_value(json!({
            "pageId": "p1", "width": 160, "height": 120,
            "view": { "x": 0, "y": 0, "zoom": 1 }, "rasterProfile": "analytic"
        }))
        .unwrap();
        opts.animation = Some(Sample {
            clip_id: "clip-trim".into(),
            time_ms: t,
        });
        let rgba = engine.render_unretained(&opts).unwrap();
        assert_eq!(rgba.len(), 160 * 120 * 4);
    }
}

#[test]
fn issue_2683_master_child_edit_and_spatial_3d_mark_damage_full() {
    let grid = TileGrid::new(1., [0., 0.], 256);
    let viewport = [0., 0., 400., 400.];

    // 1. Editing a master component child must dirty dependent instances (full damage).
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 4,
        "id": "33333333-3333-4333-8333-333333333333",
        "name": "Component Dirty",
        "pages": [{ "id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["master", "inst"] }],
        "nodes": {
            "master": {
                "id": "master", "kind": "frame", "width": 60, "height": 60,
                "fills": [{ "kind": "solid", "color": "#eeeeee" }],
                "children": ["child"],
                "component": { "variants": {}, "properties": {} },
                "transform": [1, 0, 0, 1, 10, 10]
            },
            "child": {
                "id": "child", "kind": "rectangle", "width": 40, "height": 40,
                "fills": [{ "kind": "solid", "color": "#ff0000" }],
                "transform": [1, 0, 0, 1, 10, 10]
            },
            "inst": {
                "id": "inst", "kind": "frame", "width": 60, "height": 60,
                "fills": [{ "kind": "solid", "color": "#eeeeee" }],
                "children": ["inst_child"],
                "instance": { "componentId": "master", "overrides": {}, "propertyValues": {} },
                "transform": [1, 0, 0, 1, 120, 10]
            },
            "inst_child": {
                "id": "inst_child", "kind": "rectangle", "width": 40, "height": 40,
                "fills": [{ "kind": "solid", "color": "#ff0000" }],
                "instanceOrigin": { "owner": "inst", "key": "child", "source": "child" },
                "transform": [1, 0, 0, 1, 10, 10]
            }
        }
    }))
    .unwrap();
    let mut after = doc.clone();
    after.nodes.get_mut("child").unwrap().opacity = 0.5;
    let ops = vec![Op::SetOpacity {
        id: "child".into(),
        opacity: 0.5,
    }];
    let damage = dirty_region(&doc, &after, &ops, &grid, viewport);
    assert!(
        damage.full,
        "Master child edit must invalidate dependent instances (full damage)"
    );

    // 2. Editing a 3D spatial node must trigger full spatial-3d damage.
    let spatial_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 25,
        "id": "44444444-4444-4444-8444-444444444444",
        "name": "Spatial 3D Dirty",
        "pages": [{ "id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["scene"] }],
        "nodes": {
            "scene": {
                "id": "scene", "kind": "frame", "width": 200, "height": 200,
                "fills": [],
                "children": ["card"],
                "spatial": {
                    "preserve3d": true,
                    "perspective": { "distance": 400, "visible": true }
                },
                "transform": [1, 0, 0, 1, 20, 20]
            },
            "card": {
                "id": "card", "kind": "rectangle", "width": 100, "height": 100,
                "fills": [{ "kind": "solid", "color": "#2266ee" }],
                "spatial": {
                    "pose": { "depth": 80, "rotateX": 35, "rotateY": 25, "rotateZ": 0, "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true }
                },
                "transform": [1, 0, 0, 1, 40, 40]
            }
        }
    }))
    .unwrap();
    let mut spatial_after = spatial_doc.clone();
    spatial_after.nodes.get_mut("card").unwrap().transform.0[4] = 80.;
    let spatial_ops = vec![Op::SetTransform {
        id: "card".into(),
        matrix: [1., 0., 0., 1., 80., 40.],
    }];
    let spatial_damage = dirty_region(&spatial_doc, &spatial_after, &spatial_ops, &grid, viewport);
    assert!(
        spatial_damage.full,
        "3D spatial edit must fail closed to full damage"
    );
    assert_eq!(spatial_damage.reason, Some("spatial-3d"));
}

#[test]
fn issue_2685_png_iccp_srgb_mutual_exclusion_and_8bit_depth() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 3,
        "id": "77777777-7777-4777-8777-777777777777",
        "name": "Managed Color PNG",
        "colorManagement": {
            "documentSpace": "display-p3",
            "referenceWhiteNits": 203,
            "peakLuminanceNits": 1000
        },
        "pages": [{ "id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["r1"] }],
        "nodes": {
            "r1": {
                "id": "r1", "kind": "rectangle", "width": 16, "height": 16,
                "fills": [{ "kind": "solid", "color": "color(display-p3 1 0.2 0.1)" }],
                "transform": [1, 0, 0, 1, 0, 0]
            }
        }
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();

    // 8-bit sRGB export on a managed P3 document must write bitDepth == 8, sRGB, and NO iCCP!
    let req8 = json!({
        "pageId": "p1",
        "bounds": { "x": 0, "y": 0, "width": 16, "height": 16 },
        "scale": 1,
        "bitDepth": 8,
        "colorOutput": { "space": "srgb", "toneMap": "clip" }
    })
    .to_string();
    let srgb8 = engine.render_region_png_json(&req8).unwrap();
    let srgb_chunks = png_chunks(&srgb8);
    let ihdr8 = srgb_chunks.iter().find(|(k, _)| k == b"IHDR").unwrap().1;
    assert_eq!(ihdr8[8], 8, "bitDepth: 8 must write 8-bit PNG");
    assert!(srgb_chunks.iter().any(|(k, _)| k == b"sRGB"));
    assert!(
        !srgb_chunks.iter().any(|(k, _)| k == b"iCCP"),
        "PNG §11.3.3.5 forbids iCCP alongside sRGB"
    );

    // 16-bit Display P3 export must write bitDepth == 16, iCCP + cICP, and NO sRGB!
    let req16 = json!({
        "pageId": "p1",
        "bounds": { "x": 0, "y": 0, "width": 16, "height": 16 },
        "scale": 1,
        "bitDepth": 16,
        "colorOutput": { "space": "display-p3", "toneMap": "clip" }
    })
    .to_string();
    let p3_16 = engine.render_region_png_json(&req16).unwrap();
    let p3_chunks = png_chunks(&p3_16);
    let ihdr16 = p3_chunks.iter().find(|(k, _)| k == b"IHDR").unwrap().1;
    assert_eq!(ihdr16[8], 16);
    assert!(p3_chunks.iter().any(|(k, _)| k == b"iCCP"));
    assert!(p3_chunks.iter().any(|(k, _)| k == b"cICP"));
    assert!(
        !p3_chunks.iter().any(|(k, _)| k == b"sRGB"),
        "Display P3 PNG must not emit sRGB alongside iCCP"
    );
}

#[test]
fn issue_2685_fig_export_does_not_resurrect_truncation_from_orphan_max_lines() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 37,
        "id": "55555555-5555-4555-8555-555555555555",
        "name": "No Truncation Resurrection",
        "pages": [{ "id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["t1"] }],
        "nodes": {
            "t1": {
                "id": "t1",
                "kind": "text",
                "width": 200,
                "height": 80,
                "text": "Line 1\nLine 2\nLine 3",
                "fontSize": 16,
                "fills": [{ "kind": "solid", "color": "#111111" }],
                "textStyle": {
                    "wrap": true,
                    "truncation": "none",
                    "maxLines": 2
                },
                "transform": [1, 0, 0, 1, 10, 10]
            }
        }
    }))
    .unwrap();
    let bytes = export_fig(&doc).unwrap();
    let imported = import_fig_native(&bytes).unwrap();
    let text_node = imported
        .nodes
        .values()
        .find(|n| n.kind == "text")
        .expect("imported text node");
    let truncation = text_node
        .text_style
        .as_ref()
        .map(|s| s.truncation.as_str())
        .unwrap_or("");
    assert_ne!(
        truncation, "ending",
        "Orphan maxLines must not resurrect textTruncation=ENDING on .fig round-trip"
    );
}

#[test]
fn issue_2687_fig_round_trip_preserves_annotations_and_ruler_units_wired() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 10,
        "id": "66666666-6666-4666-8666-666666666666",
        "name": "Annotations Fig IO",
        "pages": [{ "id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["r1"] }],
        "nodes": {
            "r1": {
                "id": "r1",
                "kind": "rectangle",
                "name": "Primary Button",
                "width": 120,
                "height": 40,
                "fills": [{ "kind": "solid", "color": "#0d99ff" }],
                "transform": [1, 0, 0, 1, 20, 20]
            }
        },
        "designSystem": {
            "annotationCategories": [
                { "id": "dev", "label": "Development", "color": "#0d99ff" }
            ],
            "collections": {},
            "variables": {},
            "activeModes": {},
            "styles": {},
            "libraries": {}
        },
        "reviews": [{
            "id": "ann-1",
            "pageId": "p1",
            "nodeId": "r1",
            "position": { "x": 10, "y": 10 },
            "kind": "annotation",
            "resolved": false,
            "category": { "id": "dev", "label": "Development", "color": "#0d99ff" },
            "properties": ["width", "height", "fills"],
            "messages": [{ "id": "m1", "author": "Engineer", "text": "Use primary token", "createdAt": 1 }]
        }]
    }))
    .unwrap();
    doc.validate().unwrap();
    let bytes = export_fig(&doc).unwrap();
    let imported = import_fig_native(&bytes).unwrap();
    imported.validate().unwrap();
    assert!(imported.schema_version >= 10);
    assert_eq!(imported.reviews.len(), 1);
    let ann = &imported.reviews[0];
    assert_eq!(ann.kind, "annotation");
    assert!(ann.node_id.is_some());
    assert_eq!(ann.messages[0].text, "Use primary token");
    assert_eq!(
        ann.category.as_ref().and_then(|c| match c {
            futureox_design_kernel::reviews::ReviewCategory::Object(cat) =>
                Some(cat.label.as_str()),
            futureox_design_kernel::reviews::ReviewCategory::Id(_) => None,
        }),
        Some("Development")
    );
    assert_eq!(ann.properties, vec!["width", "height", "fills"]);

    // Verify design-geometry ruler_units is wired through design-kernel.
    assert_eq!(parse_ruler_unit("pt"), Some(RulerUnit::Points));
    assert_eq!(parse_ruler_unit("mm"), Some(RulerUnit::Millimeters));
    assert!((convert_ruler_unit(72., RulerUnit::Points, RulerUnit::Pixels) - 96.).abs() < 1e-12);
    assert!(
        (convert_ruler_unit(25.4, RulerUnit::Millimeters, RulerUnit::Pixels) - 96.).abs() < 1e-9
    );
    assert!((convert_ruler_unit(1., RulerUnit::Inches, RulerUnit::Pixels) - 96.).abs() < 1e-12);
}
