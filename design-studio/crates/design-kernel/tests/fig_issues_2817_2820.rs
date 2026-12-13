//! End-to-end Rust regression suite for issues #2817, #2818, #2819, and #2820.
//! Covers container/archive/stack safety, image fail-closed validation, v106
//! ecosystem parity, nested swapped overrides, Figma 2026 Slots, uniformScaleFactor,
//! paint variable slot alignment, full prototypes, same-winding multi-region vectors,
//! per-vertex stroke caps, generalized/boolean corners, legacy outline masks,
//! image rotation & PATTERN fidelity, rich text, and FigJam nodes.

use futureox_design_kernel::{
    Engine, RenderOptions, fig, fig_geometry,
    scene::{Document, GradientInterpolation, Node},
    stroke::Marker,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn guid(s: u64, l: u64) -> Value {
    json!({"sessionID": s, "localID": l})
}

fn tree(mut extra: Vec<Value>) -> Value {
    let mut changes = vec![
        json!({"guid": guid(0, 0), "phase": "CREATED", "type": "DOCUMENT", "name": "Doc", "documentColorProfile": "SRGB"}),
        json!({"guid": guid(0, 1), "phase": "CREATED", "type": "CANVAS", "name": "Page 1", "parentIndex": {"guid": guid(0, 0), "position": "a"}}),
    ];
    changes.append(&mut extra);
    json!({"nodeChanges": changes})
}

fn render_pixel(doc: &Document, w: u32, h: u32, x: u32, y: u32) -> [u8; 4] {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .expect("document must load into engine");
    let opts: RenderOptions = serde_json::from_value(json!({
        "pageId": doc.pages[0].id,
        "width": w,
        "height": h,
        "view": {"x": 0, "y": 0, "zoom": 1},
        "transparent": true,
        "rasterProfile": "figma"
    }))
    .unwrap();
    let px = engine.render(&opts).expect("render must succeed");
    let idx = ((y * w + x) * 4) as usize;
    [px[idx], px[idx + 1], px[idx + 2], px[idx + 3]]
}

fn make_png(
    w: u32,
    h: u32,
    bit_depth: png::BitDepth,
    color_type: png::ColorType,
    data: &[u8],
) -> Vec<u8> {
    let mut buf = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut buf, w, h);
        enc.set_color(color_type);
        enc.set_depth(bit_depth);
        let mut writer = enc.write_header().unwrap();
        writer.write_image_data(data).unwrap();
    }
    buf
}

fn make_gif_1x1() -> Vec<u8> {
    let mut buf = Vec::new();
    let img = image::RgbaImage::from_pixel(1, 1, image::Rgba([255, 0, 0, 255]));
    img.write_to(&mut std::io::Cursor::new(&mut buf), image::ImageFormat::Gif)
        .unwrap();
    buf
}

fn make_tiff_1x1() -> Vec<u8> {
    let mut buf = Vec::new();
    let img = image::RgbaImage::from_pixel(1, 1, image::Rgba([0, 255, 0, 255]));
    img.write_to(
        &mut std::io::Cursor::new(&mut buf),
        image::ImageFormat::Tiff,
    )
    .unwrap();
    buf
}

fn encode_commands_rect(x0: f32, y0: f32, x1: f32, y1: f32) -> Vec<u8> {
    let mut b = Vec::new();
    b.push(1);
    b.extend(x0.to_le_bytes());
    b.extend(y0.to_le_bytes());
    for (x, y) in [(x1, y0), (x1, y1), (x0, y1)] {
        b.push(2);
        b.extend(x.to_le_bytes());
        b.extend(y.to_le_bytes());
    }
    b.push(0);
    b
}

// =========================================================================
// #2817: attach_children stack safety, fail-closed image validation,
//        transitive orphan skipping, archive normalization
// =========================================================================

#[test]
fn issue_2817_attach_children_60000_flat_and_60000_deep_never_overflow_stack() {
    // 1. 60,000 flat siblings under CANVAS succeed without stack overflow.
    let mut flat = Vec::with_capacity(60_000);
    for i in 0..60_000u64 {
        flat.push(json!({
            "guid": guid(1, i + 1),
            "phase": "CREATED",
            "type": "RECTANGLE",
            "name": "R",
            "parentIndex": {"guid": guid(0, 1), "position": format!("{i:06}")},
            "size": {"x": 10, "y": 10},
        }));
    }
    let doc = fig::document_from_canvas(&tree(flat), BTreeMap::new(), vec![]).unwrap();
    assert_eq!(doc.pages[0].children.len(), 60_000);

    // 2. 60,000-deep chained parentIndex returns structured Err cleanly (no SIGABRT!).
    let mut chain = Vec::with_capacity(60_000);
    for i in 0..60_000u64 {
        let parent = if i == 0 { guid(0, 1) } else { guid(1, i) };
        chain.push(json!({
            "guid": guid(1, i + 1),
            "phase": "CREATED",
            "type": "FRAME",
            "name": "F",
            "parentIndex": {"guid": parent, "position": "a"},
            "size": {"x": 10, "y": 10},
        }));
    }
    let err = fig::document_from_canvas(&tree(chain), BTreeMap::new(), vec![]).unwrap_err();
    assert!(!err.to_string().is_empty());
}

#[test]
fn issue_2817_fail_closed_image_validation_and_gif_tiff_admission() {
    // Valid GIF89a & single-page TIFF are admitted and renderable.
    for (label, bytes) in [("gif", make_gif_1x1()), ("tiff", make_tiff_1x1())] {
        let doc = fig::document_from_canvas(
            &tree(vec![json!({
                "guid": guid(1, 2), "phase": "CREATED", "type": "RECTANGLE", "name": label,
                "parentIndex": {"guid": guid(0, 1), "position": "a"},
                "size": {"x": 16, "y": 16},
                "fillPaints": [{"type": "IMAGE", "image": {"hash": [0xaa, 0xbb]}, "imageScaleMode": "FILL"}]
            })]),
            BTreeMap::from([("aabb".into(), bytes)]),
            vec![],
        )
        .unwrap_or_else(|e| panic!("{label} must be admitted: {e:?}"));
        doc.validate().unwrap();
        let px = render_pixel(&doc, 16, 16, 8, 8);
        assert_eq!(px[3], 255, "{label} must render opaque pixels");
    }

    // 16-bit PNG in unmanaged sRGB document MUST fail closed at import.
    let png16 = make_png(
        1,
        1,
        png::BitDepth::Sixteen,
        png::ColorType::Rgba,
        &[0xff; 8],
    );
    let srgb_16 = fig::document_from_canvas(
        &tree(vec![json!({
            "guid": guid(1, 2), "phase": "CREATED", "type": "RECTANGLE", "name": "16bit",
            "parentIndex": {"guid": guid(0, 1), "position": "a"},
            "size": {"x": 16, "y": 16},
            "fillPaints": [{"type": "IMAGE", "image": {"hash": [0x01, 0x02]}, "imageScaleMode": "FILL"}]
        })]),
        BTreeMap::from([("0102".into(), png16.clone())]),
        vec![],
    );
    assert!(
        srgb_16.is_err(),
        "16-bit PNG in unmanaged sRGB must reject at import"
    );

    // Fake RIFF....AVI , SVG bytes, and truncated PNG MUST fail closed (never application/octet-stream).
    for (label, bad_bytes) in [
        (
            "fake-riff",
            b"RIFF\x20\x00\x00\x00AVI LIST\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00"
                .to_vec(),
        ),
        (
            "svg",
            b"<svg xmlns='http://www.w3.org/2000/svg'></svg>".to_vec(),
        ),
        (
            "corrupt-png",
            b"\x89PNG\r\n\x1a\nBADHEADERBYTES0000000000000000000".to_vec(),
        ),
    ] {
        let res = fig::document_from_canvas(
            &tree(vec![json!({
                "guid": guid(1, 2), "phase": "CREATED", "type": "RECTANGLE", "name": label,
                "parentIndex": {"guid": guid(0, 1), "position": "a"},
                "size": {"x": 16, "y": 16},
                "fillPaints": [{"type": "IMAGE", "image": {"hash": [0xde, 0xad]}, "imageScaleMode": "FILL"}]
            })]),
            BTreeMap::from([("dead".into(), bad_bytes)]),
            vec![],
        );
        assert!(res.is_err(), "{label} must fail closed at import");
    }
}

#[test]
fn issue_2817_transitive_removed_and_internal_only_orphans_are_skipped() {
    let doc = fig::document_from_canvas(
        &tree(vec![
            json!({"guid": guid(1, 2), "phase": "CREATED", "type": "FRAME", "name": "Live", "parentIndex": {"guid": guid(0, 1), "position": "a"}, "size": {"x": 20, "y": 20}}),
            json!({"guid": guid(1, 3), "phase": "REMOVED", "type": "FRAME", "name": "Gone", "parentIndex": {"guid": guid(0, 1), "position": "b"}, "size": {"x": 20, "y": 20}}),
            json!({"guid": guid(1, 4), "phase": "CREATED", "type": "RECTANGLE", "name": "OrphanOfRemoved", "parentIndex": {"guid": guid(1, 3), "position": "a"}, "size": {"x": 10, "y": 10}}),
            json!({"guid": guid(1, 5), "phase": "CREATED", "type": "FRAME", "name": "Internal", "internalOnly": true, "parentIndex": {"guid": guid(0, 1), "position": "c"}, "size": {"x": 20, "y": 20}}),
            json!({"guid": guid(1, 6), "phase": "CREATED", "type": "RECTANGLE", "name": "OrphanOfInternal", "parentIndex": {"guid": guid(1, 5), "position": "a"}, "size": {"x": 10, "y": 10}}),
        ]),
        BTreeMap::new(),
        vec![],
    )
    .expect("orphans under REMOVED or internalOnly ancestors must not reject the document");
    doc.validate().unwrap();
    assert!(doc.nodes.contains_key("fig-1-2"));
    assert!(!doc.nodes.contains_key("fig-1-4"));
    assert!(!doc.nodes.contains_key("fig-1-6"));
}

// =========================================================================
// #2818: external component instance degradation, v106 nodes & properties,
//        BlendMode::UNSET, OKLCH, legacy stackPadding, paintFilter detail
// =========================================================================

#[test]
fn issue_2818_external_library_instance_and_v106_nodes_and_properties() {
    let png8 = make_png(
        2,
        2,
        png::BitDepth::Eight,
        png::ColorType::Rgba,
        &[
            255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255,
        ],
    );
    let doc = fig::document_from_canvas(
        &tree(vec![
            // External component library INSTANCE without embedded SYMBOL (cached child preserved)
            json!({
                "guid": guid(1, 10), "phase": "CREATED", "type": "INSTANCE", "name": "ExtInst",
                "parentIndex": {"guid": guid(0, 1), "position": "a"},
                "size": {"x": 40, "y": 40},
                "symbolData": {"symbolID": guid(99, 99), "symbolOverrides": [{"guidPath": {"guids": []}, "name": "RenamedExt"}]},
            }),
            json!({
                "guid": guid(1, 11), "phase": "CREATED", "type": "RECTANGLE", "name": "CachedChild",
                "parentIndex": {"guid": guid(1, 10), "position": "a"},
                "size": {"x": 40, "y": 40},
                "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 1, "b": 0, "a": 1}}]
            }),
            // v106 VARIABLE_OVERRIDE + WIDGET + SLOT + SLIDE + WEBPAGE
            json!({"guid": guid(1, 12), "phase": "CREATED", "type": "VARIABLE_OVERRIDE", "name": "VarOv", "parentIndex": {"guid": guid(0, 0), "position": "a"}}),
            json!({"guid": guid(1, 13), "phase": "CREATED", "type": "WIDGET", "name": "MyWidget", "parentIndex": {"guid": guid(0, 1), "position": "b"}, "size": {"x": 50, "y": 50}}),
            json!({"guid": guid(1, 14), "phase": "CREATED", "type": "SLOT", "name": "MySlot", "parentIndex": {"guid": guid(0, 1), "position": "c"}, "size": {"x": 50, "y": 50}}),
            json!({"guid": guid(1, 15), "phase": "CREATED", "type": "SLIDE", "name": "MySlide", "parentIndex": {"guid": guid(0, 1), "position": "d"}, "size": {"x": 100, "y": 100}}),
            // BlendMode::UNSET, OKLCH gradient, NOISE paint, REPEAT effect, OFFSET strokeAlign, paintFilter.{detail,vignette,brightness}, animatedImage
            json!({
                "guid": guid(1, 16), "phase": "CREATED", "type": "FRAME", "name": "V106Props",
                "parentIndex": {"guid": guid(0, 1), "position": "e"},
                "size": {"x": 80, "y": 80},
                "blendMode": "UNSET",
                "stackMode": "HORIZONTAL",
                "stackPadding": 12,
                "stackCounterAlignContent": "SPACE_BETWEEN",
                "backgroundPaints": [
                    {"type": "GRADIENT_LINEAR", "interpolationColorSpace": "OKLCH", "stops": [
                        {"position": 0.0, "color": {"r": 1, "g": 0, "b": 0, "a": 1}},
                        {"position": 1.0, "color": {"r": 0, "g": 0, "b": 1, "a": 1}}
                    ]},
                    {"type": "IMAGE", "animatedImage": {"hash": [0x11, 0x22]}, "imageScaleMode": "FILL",
                     "paintFilter": {"exposure": 0.1, "detail": 0.2, "vignette": 0.3, "brightness": -0.1}},
                    {"type": "NOISE"}
                ],
                "strokePaints": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 0, "a": 1}}],
                "strokeAlign": "OFFSET",
                "strokeWeight": 2,
                "effects": [{"type": "REPEAT"}, {"type": "SYMMETRY"}]
            }),
            json!({
                "guid": guid(1, 17), "phase": "CREATED", "type": "RECTANGLE", "name": "WeightedChild",
                "parentIndex": {"guid": guid(1, 16), "position": "a"},
                "size": {"x": 20, "y": 20},
                "stackChildPrimaryGrow": 2
            }),
        ]),
        BTreeMap::from([("1122".into(), png8)]),
        vec![],
    )
    .expect("external instance and v106 nodes/properties must import cleanly");
    doc.validate().unwrap();
    let ext = &doc.nodes["fig-1-10"];
    assert!(
        ext.instance.is_none(),
        "external instance must strip dangling instance ref"
    );
    assert_eq!(ext.name, "RenamedExt");
    assert_eq!(ext.children, vec!["fig-1-11"]);
    assert!(
        !doc.nodes.contains_key("fig-1-12"),
        "VARIABLE_OVERRIDE filtered"
    );
    let props = &doc.nodes["fig-1-16"];
    assert_eq!(props.blend, "normal");
    assert_eq!(props.layout.as_ref().unwrap().padding, [12., 12., 12., 12.]);
    assert_eq!(
        props.fills[0].color_interpolation,
        Some(GradientInterpolation::Oklch)
    );
    let adj = props.fills[1].adjust.expect("paintFilter adjust preserved");
    assert!((adj.detail - 0.2).abs() < 1e-6);
    assert!((adj.vignette - 0.3).abs() < 1e-6);
    assert!((adj.brightness + 0.1).abs() < 1e-6);
    assert!(doc.schema_version >= 38);
}

// =========================================================================
// #2819: nested swapped overrides, Figma 2026 filled Slots, uniformScaleFactor,
//        styleIdForStrokeFill, paint variable slot alignment, prototypes
// =========================================================================

#[test]
fn issue_2819_nested_swapped_override_and_filled_slot_render_exact_pixels() {
    // 1. Button -> SlotIcon (default IconA red) swapped to IconB (green) + ShapeB overridden to BLUE
    let doc_swap = fig::document_from_canvas(
        &tree(vec![
            json!({"guid": guid(1, 10), "phase": "CREATED", "type": "SYMBOL", "name": "IconA", "parentIndex": {"guid": guid(0, 1), "position": "a"}, "size": {"x": 20, "y": 20}, "transform": {"m00": 1, "m10": 0, "m01": 0, "m11": 1, "m02": 100, "m12": 0}}),
            json!({"guid": guid(1, 11), "phase": "CREATED", "type": "RECTANGLE", "name": "ShapeA", "parentIndex": {"guid": guid(1, 10), "position": "a"}, "size": {"x": 20, "y": 20}, "fillPaints": [{"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}}]}),
            json!({"guid": guid(1, 20), "phase": "CREATED", "type": "SYMBOL", "name": "IconB", "parentIndex": {"guid": guid(0, 1), "position": "b"}, "size": {"x": 20, "y": 20}, "transform": {"m00": 1, "m10": 0, "m01": 0, "m11": 1, "m02": 140, "m12": 0}}),
            json!({"guid": guid(1, 21), "phase": "CREATED", "type": "RECTANGLE", "name": "ShapeB", "overrideKey": guid(1, 21), "parentIndex": {"guid": guid(1, 20), "position": "a"}, "size": {"x": 20, "y": 20}, "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 1, "b": 0, "a": 1}}]}),
            json!({"guid": guid(1, 30), "phase": "CREATED", "type": "SYMBOL", "name": "Button", "parentIndex": {"guid": guid(0, 1), "position": "c"}, "size": {"x": 20, "y": 20}, "transform": {"m00": 1, "m10": 0, "m01": 0, "m11": 1, "m02": 180, "m12": 0}}),
            json!({"guid": guid(1, 31), "phase": "CREATED", "type": "INSTANCE", "name": "SlotIcon", "overrideKey": guid(1, 31), "parentIndex": {"guid": guid(1, 30), "position": "a"}, "size": {"x": 20, "y": 20}, "symbolData": {"symbolID": guid(1, 10)}}),
            json!({
                "guid": guid(1, 40), "phase": "CREATED", "type": "INSTANCE", "name": "OuterInst",
                "parentIndex": {"guid": guid(0, 1), "position": "d"},
                "size": {"x": 20, "y": 20},
                "symbolData": {
                    "symbolID": guid(1, 30),
                    "symbolOverrides": [
                        {"guidPath": {"guids": [guid(1, 31)]}, "overriddenSymbolID": guid(1, 20)},
                        {"guidPath": {"guids": [guid(1, 31), guid(1, 21)]}, "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 1, "a": 1}}]}
                    ]
                }
            }),
        ]),
        BTreeMap::new(),
        vec![],
    )
    .unwrap();
    doc_swap.validate().unwrap();
    assert_eq!(
        render_pixel(&doc_swap, 30, 30, 10, 10),
        [0, 0, 255, 255],
        "nested swapped component override must render BLUE, not IconB default green"
    );

    // 2. Figma 2026 filled Slot (`isSlotContent: true` blue child replaces red placeholder)
    let doc_slot = fig::document_from_canvas(
        &tree(vec![
            json!({
                "guid": guid(1, 50), "phase": "CREATED", "type": "SYMBOL", "name": "Dialog",
                "parentIndex": {"guid": guid(0, 1), "position": "a"},
                "size": {"x": 20, "y": 20},
                "transform": {"m00": 1, "m10": 0, "m01": 0, "m11": 1, "m02": 100, "m12": 0},
                "componentPropDefs": [{"id": guid(9, 1), "name": "Body", "type": "SLOT"}]
            }),
            json!({
                "guid": guid(1, 51), "phase": "CREATED", "type": "FRAME", "name": "BodySlot",
                "isSlot": true,
                "parentIndex": {"guid": guid(1, 50), "position": "a"},
                "size": {"x": 20, "y": 20},
                "componentPropRefs": [{"defID": guid(9, 1), "componentPropNodeField": "SLOT_CONTENT_ID"}]
            }),
            json!({
                "guid": guid(1, 52), "phase": "CREATED", "type": "RECTANGLE", "name": "Placeholder",
                "parentIndex": {"guid": guid(1, 51), "position": "a"},
                "size": {"x": 20, "y": 20},
                "fillPaints": [{"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}}]
            }),
            json!({
                "guid": guid(1, 60), "phase": "CREATED", "type": "INSTANCE", "name": "DialogInst",
                "parentIndex": {"guid": guid(0, 1), "position": "b"},
                "size": {"x": 20, "y": 20},
                "symbolData": {"symbolID": guid(1, 50)},
                "componentPropAssignments": [{"defID": guid(9, 1), "value": {}}]
            }),
            json!({
                "guid": guid(1, 61), "phase": "CREATED", "type": "RECTANGLE", "name": "CustomSlotChild",
                "isSlotContent": true,
                "parentIndex": {"guid": guid(1, 60), "position": "a"},
                "size": {"x": 20, "y": 20},
                "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 1, "a": 1}}]
            }),
        ]),
        BTreeMap::new(),
        vec![],
    )
    .unwrap();
    doc_slot.validate().unwrap();
    assert!(
        !doc_slot.nodes["fig-1-60"]
            .instance
            .as_ref()
            .unwrap()
            .slot_contents
            .is_empty()
    );
    assert_eq!(
        render_pixel(&doc_slot, 30, 30, 10, 10),
        [0, 0, 255, 255],
        "filled Figma 2026 Slot content must render BLUE, not red placeholder"
    );
}

#[test]
fn issue_2819_uniform_scale_stroke_style_variable_slots_and_prototypes() {
    let png8 = make_png(2, 2, png::BitDepth::Eight, png::ColorType::Rgba, &[255; 16]);
    let doc = fig::document_from_canvas(
        &tree(vec![
            // Paint style (FILL type used for stroke!)
            json!({
                "guid": guid(1, 2), "phase": "CREATED", "type": "STYLE", "name": "Brand",
                "styleType": "FILL", "parentIndex": {"guid": guid(0, 0), "position": "a"},
                "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 0.5, "b": 1, "a": 1}}]
            }),
            // Variable set + color variable
            json!({
                "guid": guid(1, 3), "phase": "CREATED", "type": "VARIABLE_SET", "name": "Tokens",
                "parentIndex": {"guid": guid(0, 0), "position": "b"},
                "modes": [{"id": guid(1, 4), "name": "Light"}]
            }),
            json!({
                "guid": guid(1, 5), "phase": "CREATED", "type": "VARIABLE", "name": "Accent",
                "variableSetID": {"guid": guid(1, 3)}, "variableResolvedType": "COLOR",
                "variableDataValues": {"entries": [{"modeID": guid(1, 4), "variableData": {"value": {"colorValue": {"r": 0, "g": 0, "b": 1, "a": 1}}}}]}
            }),
            // Pattern source with image
            json!({
                "guid": guid(1, 6), "phase": "CREATED", "type": "RECTANGLE", "name": "PatSrc",
                "parentIndex": {"guid": guid(0, 1), "position": "a"}, "size": {"x": 10, "y": 10},
                "fillPaints": [{"type": "IMAGE", "image": {"hash": [0xab, 0xcd]}, "imageScaleMode": "FILL"}]
            }),
            // Variable binding index alignment: [PATTERN(img), SOLID(colorVar)] -> fills.1.color!
            json!({
                "guid": guid(1, 7), "phase": "CREATED", "type": "RECTANGLE", "name": "VarSlotPattern",
                "parentIndex": {"guid": guid(0, 1), "position": "b"}, "size": {"x": 20, "y": 20},
                "fillPaints": [
                    {"type": "PATTERN", "sourceNodeId": guid(1, 6), "scale": 1.0},
                    {"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}, "colorVar": {"value": {"alias": {"guid": guid(1, 5)}}}}
                ]
            }),
            // Variable binding index alignment: [hidden missing IMAGE, SOLID(colorVar)] -> fills.0.color!
            json!({
                "guid": guid(1, 8), "phase": "CREATED", "type": "RECTANGLE", "name": "VarSlotHiddenImg",
                "parentIndex": {"guid": guid(0, 1), "position": "c"}, "size": {"x": 20, "y": 20},
                "fillPaints": [
                    {"type": "IMAGE", "visible": false, "image": {"hash": [0xff, 0xee]}},
                    {"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}, "colorVar": {"value": {"alias": {"guid": guid(1, 5)}}}}
                ]
            }),
            // Symbol + scaled instance (uniformScaleFactor: 2.0) + styleIdForStrokeFill override
            json!({
                "guid": guid(1, 10), "phase": "CREATED", "type": "SYMBOL", "name": "Card",
                "parentIndex": {"guid": guid(0, 1), "position": "d"}, "size": {"x": 40, "y": 40},
                "cornerRadius": 6.0,
                "strokeWeight": 2.0,
                "strokePaints": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 0, "a": 1}}]
            }),
            json!({
                "guid": guid(1, 11), "phase": "CREATED", "type": "TEXT", "name": "Lbl",
                "parentIndex": {"guid": guid(1, 10), "position": "a"}, "size": {"x": 30, "y": 14},
                "fontSize": 12.0, "textData": {"characters": "Hi"}
            }),
            json!({
                "guid": guid(1, 12), "phase": "CREATED", "type": "INSTANCE", "name": "ScaledCard",
                "parentIndex": {"guid": guid(0, 1), "position": "e"}, "size": {"x": 80, "y": 80},
                "symbolData": {
                    "symbolID": guid(1, 10),
                    "uniformScaleFactor": 2.0,
                    "symbolOverrides": [
                        {"guidPath": {"guids": []}, "styleIdForStrokeFill": {"guid": guid(1, 2)}}
                    ]
                }
            }),
            // Prototype transitions & spring easing + SET_VARIABLE color alias
            json!({
                "guid": guid(1, 20), "phase": "CREATED", "type": "FRAME", "name": "ScreenA",
                "parentIndex": {"guid": guid(0, 1), "position": "f"}, "size": {"x": 100, "y": 100},
                "prototypeInteractions": [
                    {
                        "event": {"interactionType": "ON_CLICK"},
                        "actions": [
                            {"connectionType": "INTERNAL_NODE", "navigationType": "NAVIGATE", "transitionNodeID": guid(1, 21),
                             "transitionType": "PUSH_FROM_RIGHT", "transitionDuration": 0.3, "easingType": "SPRING_PRESET_ONE"},
                            {"connectionType": "SET_VARIABLE", "targetVariable": {"id": {"guid": guid(1, 5)}},
                             "targetVariableData": {"dataType": "ALIAS", "resolvedDataType": "COLOR", "value": {"alias": {"guid": guid(1, 5)}}}}
                        ]
                    },
                    {
                        "event": {"interactionType": "ON_HOVER"},
                        "actions": [
                            {"connectionType": "INTERNAL_NODE", "navigationType": "SCROLL_TO", "transitionNodeID": guid(1, 21),
                             "transitionType": "SCROLL_ANIMATE", "transitionDuration": 0.25, "easingType": "OUT_BACK_CUBIC"}
                        ]
                    }
                ]
            }),
            json!({
                "guid": guid(1, 21), "phase": "CREATED", "type": "FRAME", "name": "ScreenB",
                "parentIndex": {"guid": guid(0, 1), "position": "g"}, "size": {"x": 100, "y": 100}
            }),
        ]),
        BTreeMap::from([("abcd".into(), png8)]),
        vec![],
    )
    .unwrap();
    doc.validate().unwrap();
    // Variable slot alignment
    assert_eq!(
        doc.nodes["fig-1-7"]
            .bindings
            .get("fills.1.color")
            .map(String::as_str),
        Some("fig-1-5")
    );
    assert!(!doc.nodes["fig-1-7"].bindings.contains_key("fills.0.color"));
    assert_eq!(
        doc.nodes["fig-1-8"]
            .bindings
            .get("fills.0.color")
            .map(String::as_str),
        Some("fig-1-5")
    );
    // uniformScaleFactor & styleIdForStrokeFill
    let inst = doc.nodes["fig-1-12"].instance.as_ref().unwrap();
    assert_eq!(
        inst.overrides["$root"]["radii"],
        json!([12.0, 12.0, 12.0, 12.0])
    );
    assert_eq!(
        inst.overrides["$root"]["styleRefs"]["strokes"],
        json!("fig-1-2")
    );
    assert_eq!(inst.overrides["fig-1-11"]["fontSize"], json!(24.0));
    // Prototype interactions imported as playable
    let interactions = &doc.prototype.as_ref().unwrap().interactions["fig-1-20"];
    assert_eq!(
        interactions.len(),
        2,
        "both PUSH_FROM_RIGHT+SPRING+SET_VARIABLE and SCROLL_ANIMATE must be playable"
    );
}

// =========================================================================
// #2820: same-winding multi-region vectors, per-vertex stroke caps,
//        generalized/boolean corner radius, legacy maskIsOutline,
//        image rotation & PATTERN, rich text, FigJam nodes
// =========================================================================

#[test]
fn issue_2820_same_winding_multi_region_vector_renders_both_colors() {
    // Two side-by-side 20x20 squares sharing center edge, BOTH NONZERO, styleID=1 (red) & styleID=2 (blue).
    // Region header word0: bit0 = windingRule (1=NONZERO), bits 1..=31 = styleID.
    let mut vn = Vec::new();
    for w in [6u32, 7, 2] {
        vn.extend(w.to_le_bytes());
    }
    for (x, y) in [
        (0f32, 0f32),
        (20., 0.),
        (40., 0.),
        (40., 20.),
        (20., 20.),
        (0., 20.),
    ] {
        vn.extend(0u32.to_le_bytes());
        vn.extend(x.to_le_bytes());
        vn.extend(y.to_le_bytes());
    }
    for (a, b) in [(0u32, 1u32), (1, 4), (4, 5), (5, 0), (1, 2), (2, 3), (3, 4)] {
        vn.extend(0u32.to_le_bytes());
        vn.extend(a.to_le_bytes());
        vn.extend(0f32.to_le_bytes());
        vn.extend(0f32.to_le_bytes());
        vn.extend(b.to_le_bytes());
        vn.extend(0f32.to_le_bytes());
        vn.extend(0f32.to_le_bytes());
    }
    // Region 0: NONZERO (1) + styleID 1 => 1 | (1 << 1) = 3
    for w in [3u32, 1, 4, 0, 1, 2, 3] {
        vn.extend(w.to_le_bytes());
    }
    // Region 1: NONZERO (1) + styleID 2 => 1 | (2 << 1) = 5
    for w in [5u32, 1, 4, 4, 5, 6, 1] {
        vn.extend(w.to_le_bytes());
    }

    let left_cmd = encode_commands_rect(0., 0., 20., 20.);
    let right_cmd = encode_commands_rect(20., 0., 40., 20.);
    let doc = fig::document_from_canvas(
        &tree(vec![json!({
            "guid": guid(1, 2), "phase": "CREATED", "type": "VECTOR", "name": "TwoTone",
            "parentIndex": {"guid": guid(0, 1), "position": "a"},
            "size": {"x": 40, "y": 20},
            "fillPaints": [{"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}}],
            "fillGeometry": [
                {"windingRule": "NONZERO", "commandsBlob": 1, "styleID": 1},
                {"windingRule": "NONZERO", "commandsBlob": 2, "styleID": 2}
            ],
            "vectorData": {
                "vectorNetworkBlob": 0,
                "normalizedSize": {"x": 40, "y": 20},
                "styleOverrideTable": [
                    {"styleID": 1, "fillPaints": [{"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}}]},
                    {"styleID": 2, "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 1, "a": 1}}]}
                ]
            }
        })]),
        BTreeMap::new(),
        vec![vn, left_cmd, right_cmd],
    )
    .unwrap();
    doc.validate().unwrap();
    assert_eq!(
        render_pixel(&doc, 40, 20, 10, 10),
        [255, 0, 0, 255],
        "left region must be RED"
    );
    assert_eq!(
        render_pixel(&doc, 40, 20, 30, 10),
        [0, 0, 255, 255],
        "right region must be BLUE"
    );
}

#[test]
fn issue_2820_per_vertex_caps_open_corners_boolean_corners_and_legacy_outline_mask() {
    // 1. Per-vertex strokeCap: v0=ARROW_LINES, v1=NONE -> start_marker=Arrow, end_marker=None
    let mut vn_line = Vec::new();
    for w in [2u32, 1, 0] {
        vn_line.extend(w.to_le_bytes());
    }
    // v0 styleID=1, v1 styleID=2
    vn_line.extend(1u32.to_le_bytes());
    vn_line.extend(0f32.to_le_bytes());
    vn_line.extend(10f32.to_le_bytes());
    vn_line.extend(2u32.to_le_bytes());
    vn_line.extend(40f32.to_le_bytes());
    vn_line.extend(10f32.to_le_bytes());
    vn_line.extend(0u32.to_le_bytes());
    vn_line.extend(0u32.to_le_bytes());
    vn_line.extend(0f32.to_le_bytes());
    vn_line.extend(0f32.to_le_bytes());
    vn_line.extend(1u32.to_le_bytes());
    vn_line.extend(0f32.to_le_bytes());
    vn_line.extend(0f32.to_le_bytes());

    let mut d1 = fig_geometry::decode_network(&vn_line, 1., 1.).unwrap();
    fig_geometry::round_network(
        &mut d1,
        0.,
        0.,
        &json!([{"styleID": 1, "strokeCap": "ARROW_LINES"}, {"styleID": 2, "strokeCap": "NONE"}]),
    )
    .unwrap();
    assert_eq!(d1.start_stroke_cap.as_deref(), Some("ARROW_LINES"));
    assert_eq!(d1.end_stroke_cap, None);

    let mut d2 = fig_geometry::decode_network(&vn_line, 1., 1.).unwrap();
    fig_geometry::round_network(
        &mut d2,
        0.,
        0.,
        &json!([{"styleID": 1, "strokeCap": "CIRCLE_FILLED"}, {"styleID": 2, "strokeCap": "ARROW_LINES"}]),
    )
    .unwrap();
    assert_eq!(d2.start_stroke_cap.as_deref(), Some("CIRCLE_FILLED"));
    assert_eq!(d2.end_stroke_cap.as_deref(), Some("ARROW_LINES"));

    // 2. Open polyline cornerRadius rounds interior vertex instead of rejecting
    let mut vn_open = Vec::new();
    for w in [3u32, 2, 0] {
        vn_open.extend(w.to_le_bytes());
    }
    for (x, y) in [(0f32, 0f32), (40., 0.), (40., 40.)] {
        vn_open.extend(0u32.to_le_bytes());
        vn_open.extend(x.to_le_bytes());
        vn_open.extend(y.to_le_bytes());
    }
    for (a, b) in [(0u32, 1u32), (1, 2)] {
        vn_open.extend(0u32.to_le_bytes());
        vn_open.extend(a.to_le_bytes());
        vn_open.extend(0f32.to_le_bytes());
        vn_open.extend(0f32.to_le_bytes());
        vn_open.extend(b.to_le_bytes());
        vn_open.extend(0f32.to_le_bytes());
        vn_open.extend(0f32.to_le_bytes());
    }
    let mut d_open = fig_geometry::decode_network(&vn_open, 1., 1.).unwrap();
    let applied = fig_geometry::round_network(&mut d_open, 12., 0., &Value::Null).unwrap();
    assert!(applied, "open polyline cornerRadius must round cleanly");

    // 3. Live BOOLEAN_OPERATION UNION with cornerRadius: 20 renders rounded corner at (2, 2) -> transparent!
    let doc_bool = fig::document_from_canvas(
        &tree(vec![
            json!({
                "guid": guid(1, 2), "phase": "CREATED", "type": "BOOLEAN_OPERATION", "name": "RoundedUnion",
                "booleanOperation": "UNION", "cornerRadius": 20.0,
                "parentIndex": {"guid": guid(0, 1), "position": "a"},
                "size": {"x": 60, "y": 60},
                "fillPaints": [{"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}}]
            }),
            json!({
                "guid": guid(1, 3), "phase": "CREATED", "type": "RECTANGLE", "name": "A",
                "parentIndex": {"guid": guid(1, 2), "position": "a"}, "size": {"x": 60, "y": 40}
            }),
            json!({
                "guid": guid(1, 4), "phase": "CREATED", "type": "RECTANGLE", "name": "B",
                "parentIndex": {"guid": guid(1, 2), "position": "b"}, "size": {"x": 40, "y": 60}
            }),
        ]),
        BTreeMap::new(),
        vec![],
    )
    .unwrap();
    doc_bool.validate().unwrap();
    assert_eq!(
        render_pixel(&doc_bool, 60, 60, 2, 2),
        [0, 0, 0, 0],
        "rounded boolean top-left corner (2,2) must be transparent"
    );
    assert_eq!(
        render_pixel(&doc_bool, 60, 60, 20, 20),
        [255, 0, 0, 255],
        "rounded boolean interior must be red"
    );

    // 4. Legacy maskIsOutline: true (no maskType, NO fillPaints!) renders visible clipped red pixels!
    let doc_mask = fig::document_from_canvas(
        &tree(vec![
            json!({"guid": guid(1, 2), "phase": "CREATED", "type": "FRAME", "name": "Group", "resizeToFit": true, "parentIndex": {"guid": guid(0, 1), "position": "a"}, "size": {"x": 40, "y": 40}}),
            json!({"guid": guid(1, 3), "phase": "CREATED", "type": "RECTANGLE", "name": "LegacyMask", "mask": true, "maskIsOutline": true, "parentIndex": {"guid": guid(1, 2), "position": "a"}, "size": {"x": 20, "y": 20}, "fillPaints": []}),
            json!({"guid": guid(1, 4), "phase": "CREATED", "type": "RECTANGLE", "name": "Content", "parentIndex": {"guid": guid(1, 2), "position": "b"}, "size": {"x": 40, "y": 40}, "fillPaints": [{"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}}]}),
        ]),
        BTreeMap::new(),
        vec![],
    )
    .unwrap();
    doc_mask.validate().unwrap();
    assert_eq!(
        doc_mask.nodes["fig-1-3"].mask_type.as_deref(),
        Some("outline")
    );
    assert_eq!(
        render_pixel(&doc_mask, 40, 40, 10, 10),
        [255, 0, 0, 255],
        "legacy unfilled maskIsOutline must reveal masked red interior"
    );
    assert_eq!(
        render_pixel(&doc_mask, 40, 40, 30, 30),
        [0, 0, 0, 0],
        "legacy maskIsOutline must clip outside mask bounds"
    );
}

#[test]
fn issue_2820_image_rotation_pattern_rich_text_and_figjam_fidelity() {
    let png8 = make_png(
        2,
        1,
        png::BitDepth::Eight,
        png::ColorType::Rgba,
        &[255, 0, 0, 255, 0, 0, 255, 255],
    );
    let doc = fig::document_from_canvas(
        &tree(vec![
            // Image FILL + rotation: 90
            json!({
                "guid": guid(1, 2), "phase": "CREATED", "type": "RECTANGLE", "name": "RotImg",
                "parentIndex": {"guid": guid(0, 1), "position": "a"}, "size": {"x": 40, "y": 40},
                "fillPaints": [{"type": "IMAGE", "image": {"hash": [0x10, 0x20]}, "imageScaleMode": "FILL", "rotation": 90.0}]
            }),
            // PATTERN referencing rotated image source with its OWN tile params
            json!({
                "guid": guid(1, 3), "phase": "CREATED", "type": "RECTANGLE", "name": "PatImg",
                "parentIndex": {"guid": guid(0, 1), "position": "b"}, "size": {"x": 40, "y": 40},
                "fillPaints": [{
                    "type": "PATTERN", "sourceNodeId": guid(1, 2),
                    "scale": 1.5, "rotation": 45.0,
                    "patternTileType": "HORIZONTAL_HEXAGONAL",
                    "patternSpacing": {"x": 4.0, "y": 8.0},
                    "horizontalAlignment": "CENTER", "verticalAlignment": "END"
                }]
            }),
            // Rich text: inline hyperlink + hidden first fill skipped + RTL directionality
            json!({
                "guid": guid(1, 4), "phase": "CREATED", "type": "TEXT", "name": "RichText",
                "parentIndex": {"guid": guid(0, 1), "position": "c"}, "size": {"x": 120, "y": 40},
                "fontSize": 16.0,
                "textData": {
                    "characters": "Click here",
                    "characterStyleIDs": [1, 1, 1, 1, 1, 0, 0, 0, 0, 0],
                    "styleOverrideTable": [{
                        "styleID": 1,
                        "hyperlink": {"url": "https://example.com"},
                        "fillPaints": [
                            {"type": "SOLID", "visible": false, "color": {"r": 1, "g": 0, "b": 0, "a": 1}},
                            {"type": "SOLID", "visible": true, "color": {"r": 0, "g": 0, "b": 1, "a": 1}}
                        ]
                    }],
                    "lines": [{"lineType": "PLAIN", "directionality": "RTL"}]
                }
            }),
            // FigJam CONNECTOR with start/end caps and label
            json!({
                "guid": guid(1, 5), "phase": "CREATED", "type": "CONNECTOR", "name": "Conn",
                "parentIndex": {"guid": guid(0, 1), "position": "d"}, "size": {"x": 80, "y": 20},
                "connectorStartCap": "CIRCLE_FILLED",
                "connectorEndCap": "ARROW_LINES",
                "textData": {"characters": "Approved"}
            }),
            // FigJam TABLE with explicit row heights, column widths, and merged cell
            json!({
                "guid": guid(1, 6), "phase": "CREATED", "type": "TABLE", "name": "Tbl",
                "parentIndex": {"guid": guid(0, 1), "position": "e"}, "size": {"x": 300, "y": 100},
                "tableRowHeights": {"entries": [{"id": "r0", "position": "a", "size": 30.0}, {"id": "r1", "position": "b", "size": 70.0}]},
                "tableColumnWidths": {"entries": [{"id": "c0", "position": "a", "size": 100.0}, {"id": "c1", "position": "b", "size": 200.0}]},
                "tableMergedCells": [{"rowIndex": 0, "columnIndex": 0, "rowSpan": 1, "columnSpan": 2}]
            }),
            json!({"guid": guid(1, 7), "phase": "CREATED", "type": "TABLE_CELL", "name": "C00", "tableRowIndex": 0, "tableColumnIndex": 0, "parentIndex": {"guid": guid(1, 6), "position": "a"}, "size": {"x": 10, "y": 10}}),
            json!({"guid": guid(1, 8), "phase": "CREATED", "type": "TABLE_CELL", "name": "C11", "tableRowIndex": 1, "tableColumnIndex": 1, "parentIndex": {"guid": guid(1, 6), "position": "b"}, "size": {"x": 10, "y": 10}}),
        ]),
        BTreeMap::from([("1020".into(), png8)]),
        vec![],
    )
    .unwrap();
    doc.validate().unwrap();
    // Image rotation preserved as transform
    assert!(doc.nodes["fig-1-2"].fills[0].transform.is_some());
    // PATTERN preserves its own tile rotation/mode/spacing/alignment
    let tile = doc.nodes["fig-1-3"].fills[0]
        .tile
        .as_ref()
        .expect("pattern tile");
    assert_eq!(tile.rotation, 45.0);
    assert_eq!(tile.mode, "stagger_horizontal");
    assert_eq!(tile.spacing, [4.0, 8.0]);
    assert_eq!(
        [tile.alignment[0].as_str(), tile.alignment[1].as_str()],
        ["center", "end"]
    );
    // Rich text inline hyperlink + visible blue fill (not hidden red) + RTL
    let rt = &doc.nodes["fig-1-4"];
    assert_eq!(rt.text_style.as_ref().unwrap().direction, "rtl");
    assert_eq!(rt.text_runs[0].link.as_deref(), Some("https://example.com"));
    assert_eq!(rt.text_runs[0].color.as_deref(), Some("#0000ff"));
    // CONNECTOR caps + label (no Chinese placeholder)
    let conn: &Node = &doc.nodes["fig-1-5"];
    assert_eq!(conn.text, "Approved");
    assert_eq!(conn.strokes[0].start_marker, Marker::Circle);
    assert_eq!(conn.strokes[0].end_marker, Marker::Arrow);
    // TABLE cell geometry honors tracks & merge span
    assert_eq!(doc.nodes["fig-1-7"].width, 300.0);
    assert_eq!(doc.nodes["fig-1-7"].height, 30.0);
    assert_eq!(doc.nodes["fig-1-8"].transform.0[4], 100.0);
    assert_eq!(doc.nodes["fig-1-8"].transform.0[5], 30.0);
    assert_eq!(doc.nodes["fig-1-8"].width, 200.0);
    assert_eq!(doc.nodes["fig-1-8"].height, 70.0);
}
