use futureox_design_kernel::{
    Engine,
    font::Fonts,
    interop::{export_sketch, import_sketch_report},
    layout,
    scene::Document,
};
use serde_json::{Value, json};
use std::io::{Cursor, Read, Write};

fn write_sketch_zip(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut out);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, data) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }
    out.into_inner()
}

fn read_sketch_json(bytes: &[u8], member: &str) -> Value {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut file = archive.by_name(member).unwrap();
    let mut buf = String::new();
    file.read_to_string(&mut buf).unwrap();
    serde_json::from_str(&buf).unwrap()
}

fn first_page_json(bytes: &[u8]) -> Value {
    let archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let name = archive
        .file_names()
        .filter_map(Result::ok)
        .find(|n| n.starts_with("pages/") && n.ends_with(".json"))
        .unwrap()
        .into_owned();
    drop(archive);
    read_sketch_json(bytes, &name)
}

fn sketch_archive(version: u32, layers: Value, extra_doc: Value) -> Vec<u8> {
    let mut doc = json!({
        "_class": "document",
        "do_objectID": "DOC-1",
        "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/PAGE-1"}],
        "layerStyles": {"_class": "sharedStyleContainer", "objects": []},
        "layerTextStyles": {"_class": "sharedTextStyleContainer", "objects": []},
    });
    if let (Some(dst), Some(src)) = (doc.as_object_mut(), extra_doc.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    let page = json!({
        "_class": "page",
        "do_objectID": "PAGE-1",
        "name": "Page 1",
        "layers": layers
    });
    let meta =
        json!({"version": version, "appVersion": if version >= 168 { "2026.4.2" } else { "99.1" }});
    write_sketch_zip(&[
        ("meta.json", serde_json::to_vec(&meta).unwrap()),
        ("document.json", serde_json::to_vec(&doc).unwrap()),
        ("pages/PAGE-1.json", serde_json::to_vec(&page).unwrap()),
    ])
}

fn render_doc(doc: &Document, page_id: &str, w: u32, h: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    let _ = engine.load_font(include_bytes!(
        "../../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ));
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let options = engine
        .parse_options(json!({
            "pageId": page_id,
            "width": w,
            "height": h,
            "view": {"x": 0, "y": 0, "zoom": 1},
            "transparent": false
        }))
        .unwrap();
    engine.render(&options).unwrap()
}

fn px(rgba: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * w + x) * 4) as usize;
    [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

#[test]
fn issue_4622_slice_background_color_and_group_contents_only_roundtrip() {
    let bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "slice",
                "do_objectID": "SLICE-BG",
                "name": "Slice_YellowBg",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 80, "height": 80},
                "hasBackgroundColor": true,
                "backgroundColor": {"_class": "color", "red": 1.0, "green": 0.8, "blue": 0.0, "alpha": 1.0},
                "exportOptions": {"_class": "exportOptions", "layerOptions": 1, "shouldTrim": true, "exportFormats": [], "includedLayerIds": []}
            }
        ]),
        json!({}),
    );
    let report = import_sketch_report(&bytes).unwrap();
    let doc = report.document;
    let meta = doc
        .design_system
        .as_ref()
        .unwrap()
        .sketch_containers
        .get("nodeMetadata")
        .unwrap();
    let slice_bindings = &meta["SLICE-BG"]["bindings"];
    assert_eq!(slice_bindings["sliceBackgroundColor"], json!("#ffcc00"));
    assert_eq!(slice_bindings["exportGroupContentsOnly"], json!("true"));
    assert_eq!(slice_bindings["sketchExportLayerOptions"], json!("1"));

    let exported = export_sketch(&doc).unwrap();
    let page = first_page_json(&exported);
    let layer = &page["layers"][0];
    assert_eq!(layer["_class"], json!("slice"));
    assert_eq!(layer["hasBackgroundColor"], json!(true));
    assert!((layer["backgroundColor"]["red"].as_f64().unwrap() - 1.0).abs() < 1e-6);
    assert!((layer["backgroundColor"]["green"].as_f64().unwrap() - 0.8).abs() < 1e-6);
    assert!(layer["backgroundColor"]["blue"].as_f64().unwrap().abs() < 1e-6);
    assert_eq!(layer["exportOptions"]["layerOptions"], json!(1));
    assert_eq!(layer["exportOptions"]["shouldTrim"], json!(true));
}

#[test]
fn issue_4626_sketch_backdrop_blur_sigma_matches_official_sketch_2026() {
    let bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "artboard",
                "do_objectID": "AB-1",
                "name": "Blur_Bg",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 120},
                "hasBackgroundColor": true,
                "backgroundColor": {"_class": "color", "red": 1.0, "green": 1.0, "blue": 1.0, "alpha": 1.0},
                "layers": [
                    {
                        "_class": "rectangle",
                        "do_objectID": "BAR",
                        "name": "OrangeBar",
                        "frame": {"_class": "rect", "x": 0, "y": 40, "width": 120, "height": 40},
                        "style": {
                            "_class": "style",
                            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                                "color": {"_class": "color", "red": 249.0/255.0, "green": 115.0/255.0, "blue": 22.0/255.0, "alpha": 1.0}}]
                        }
                    },
                    {
                        "_class": "rectangle",
                        "do_objectID": "GLASS",
                        "name": "Backdrop",
                        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 120},
                        "style": {
                            "_class": "style",
                            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                                "color": {"_class": "color", "red": 1.0, "green": 1.0, "blue": 1.0, "alpha": 0.4}}],
                            "blurs": [{"_class": "blur", "isEnabled": true, "type": 3, "radius": 12.0, "saturation": 1.0}]
                        }
                    }
                ]
            }
        ]),
        json!({}),
    );
    let doc = import_sketch_report(&bytes).unwrap().document;
    let rgba = render_doc(&doc, &doc.pages[0].id, 120, 120);
    let center = px(&rgba, 120, 60, 60);
    // Official Sketch 2026.4.2 center sample is [251, 179, 129, 255].
    assert!(
        (center[0] as i32 - 251).abs() <= 2
            && (center[1] as i32 - 179).abs() <= 2
            && (center[2] as i32 - 129).abs() <= 2,
        "unexpected backdrop center pixel: {center:?}"
    );
}

#[test]
fn issue_4653_sketch_2026_shadows_is_inner_shadow_bidirectional_roundtrip() {
    let bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "rectangle",
                "do_objectID": "SH-1",
                "name": "Sh_InnerSpread",
                "frame": {"_class": "rect", "x": 10, "y": 10, "width": 80, "height": 80},
                "style": {
                    "_class": "style",
                    "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                        "color": {"_class": "color", "red": 0.9, "green": 0.9, "blue": 0.9, "alpha": 1.0}}],
                    "shadows": [
                        {
                            "_class": "shadow",
                            "isEnabled": true,
                            "isInnerShadow": true,
                            "blurRadius": 10.0,
                            "offsetX": 4.0,
                            "offsetY": 6.0,
                            "spread": 3.0,
                            "color": {"_class": "color", "red": 0.0, "green": 0.4, "blue": 0.8, "alpha": 0.75},
                            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1.0}
                        }
                    ],
                    "innerShadows": []
                }
            }
        ]),
        json!({}),
    );
    let doc = import_sketch_report(&bytes).unwrap().document;
    let node = &doc.nodes["SH-1"];
    assert_eq!(node.effects.len(), 1);
    assert_eq!(node.effects[0].kind, "inner-shadow");
    assert_eq!(node.effects[0].radius, 10.0);
    assert_eq!(node.effects[0].spread, 3.0);

    // Export must write isInnerShadow:true into style.shadows[] (Sketch 2026) AND style.innerShadows[] (legacy).
    let exported = export_sketch(&doc).unwrap();
    let page = first_page_json(&exported);
    let style = &page["layers"][0]["style"];
    assert_eq!(style["innerShadows"].as_array().unwrap().len(), 1);
    assert_eq!(style["innerShadows"][0]["isInnerShadow"], json!(true));
    assert!(
        style["shadows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["isInnerShadow"] == json!(true) && s["blurRadius"] == json!(10.0)),
        "Sketch 2026 style.shadows[] must carry inner shadow with isInnerShadow:true: {style}"
    );
    // Re-importing dual-written export must NOT duplicate inner shadows.
    let reopened = import_sketch_report(&exported).unwrap().document;
    assert_eq!(reopened.nodes["SH-1"].effects.len(), 1);
    assert_eq!(reopened.nodes["SH-1"].effects[0].kind, "inner-shadow");
}

#[test]
fn issue_4654_all_seven_sketch_endpoint_markers_roundtrip_exact_codes() {
    use futureox_design_kernel::stroke::Marker;
    let expected = [
        (1, Marker::Arrow, 1),
        (2, Marker::Triangle, 2),
        (3, Marker::Bar, 3),
        (4, Marker::OpenCircle, 4),
        (5, Marker::Circle, 5),
        (6, Marker::OpenSquare, 6),
        (7, Marker::Square, 7),
    ];
    for (src_code, expected_marker, expected_rt_code) in expected {
        let bytes = sketch_archive(
            196,
            json!([{
                "_class": "shapePath",
                "do_objectID": "L1",
                "name": "Line",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 80, "height": 20},
                "isClosed": false,
                "points": [{"_class": "curvePoint", "point": "{0, 0.5}"}, {"_class": "curvePoint", "point": "{1, 0.5}"}],
                "style": {
                    "_class": "style",
                    "startMarkerType": src_code,
                    "endMarkerType": 0,
                    "borders": [{"_class": "border", "isEnabled": true, "fillType": 0, "thickness": 2.0,
                        "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}],
                    "borderOptions": {"_class": "borderOptions", "startMarkerType": src_code, "endMarkerType": 0}
                }
            }]),
            json!({}),
        );
        let doc = import_sketch_report(&bytes).unwrap().document;
        assert_eq!(
            doc.nodes["L1"].strokes[0].start_marker, expected_marker,
            "code {src_code}"
        );
        let exported = export_sketch(&doc).unwrap();
        let page = first_page_json(&exported);
        let style = &page["layers"][0]["style"];
        assert_eq!(
            style["startMarkerType"],
            json!(expected_rt_code),
            "roundtrip code {src_code}"
        );
        assert_eq!(
            style["borderOptions"]["startMarkerType"],
            json!(expected_rt_code),
            "borderOptions roundtrip code {src_code}"
        );
    }
}

#[test]
fn issue_4655_shapepath_corner_radius_open_path_fill_and_outline_mask_stroke_above_siblings() {
    // 1. shapePath with per-vertex cornerRadius must curve the corners (not stay sharp 90deg).
    let bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "shapePath",
                "do_objectID": "SP-ROUND",
                "name": "RoundedShapePath",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
                "isClosed": true,
                "points": [
                    {"_class": "curvePoint", "point": "{0, 0}", "cornerRadius": 30.0},
                    {"_class": "curvePoint", "point": "{1, 0}", "cornerRadius": 0.0},
                    {"_class": "curvePoint", "point": "{1, 1}", "cornerRadius": 30.0},
                    {"_class": "curvePoint", "point": "{0, 1}", "cornerRadius": 0.0}
                ],
                "style": {
                    "_class": "style",
                    "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                        "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}]
                }
            }
        ]),
        json!({}),
    );
    let doc = import_sketch_report(&bytes).unwrap().document;
    let rgba = render_doc(&doc, &doc.pages[0].id, 100, 100);
    // Top-left corner (2, 2) must be white (cut off by r=30 fillet), top-right (97, 2) must be red (r=0)!
    let tl = px(&rgba, 100, 2, 2);
    let tr = px(&rgba, 100, 97, 2);
    assert_eq!(
        tl,
        [255, 255, 255, 255],
        "rounded corner should not paint (2,2)"
    );
    assert_eq!(tr, [255, 0, 0, 255], "sharp corner should paint (97,2)");
    // Unedited round-trip restores native 4-vertex points with cornerRadius intact.
    let re = export_sketch(&doc).unwrap();
    let page = first_page_json(&re);
    let pts = page["layers"][0]["points"].as_array().unwrap();
    assert_eq!(pts.len(), 4);
    assert_eq!(pts[0]["cornerRadius"], json!(30.0));

    // 2. Open path with visible fill paints interior fill AND open stroke.
    let open_bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "shapePath",
                "do_objectID": "OPEN-FILL",
                "name": "OpenPathFill",
                "frame": {"_class": "rect", "x": 10, "y": 10, "width": 80, "height": 80},
                "isClosed": false,
                "points": [
                    {"_class": "curvePoint", "point": "{0, 0}"},
                    {"_class": "curvePoint", "point": "{1, 0}"},
                    {"_class": "curvePoint", "point": "{0, 1}"}
                ],
                "style": {
                    "_class": "style",
                    "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                        "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}]
                }
            }
        ]),
        json!({}),
    );
    let open_doc = import_sketch_report(&open_bytes).unwrap().document;
    let open_rgba = render_doc(&open_doc, &open_doc.pages[0].id, 100, 100);
    // Interior of triangle (25, 25) must be red, outside (80, 80) must be white.
    assert_eq!(px(&open_rgba, 100, 25, 25), [255, 0, 0, 255]);
    assert_eq!(px(&open_rgba, 100, 80, 80), [255, 255, 255, 255]);

    // 3. Sketch outline mask stroke must paint ABOVE masked siblings.
    let mask_bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "group",
                "do_objectID": "GRP",
                "name": "MaskGroup",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
                "layers": [
                    {
                        "_class": "rectangle",
                        "do_objectID": "MASK",
                        "name": "Mask",
                        "hasClippingMask": true,
                        "clippingMaskMode": 0,
                        "frame": {"_class": "rect", "x": 10, "y": 10, "width": 80, "height": 80},
                        "style": {
                            "_class": "style",
                            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                                "color": {"_class": "color", "red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}}],
                            "borders": [{"_class": "border", "isEnabled": true, "fillType": 0, "position": 1, "thickness": 10.0,
                                "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}]
                        }
                    },
                    {
                        "_class": "rectangle",
                        "do_objectID": "CHILD",
                        "name": "Child",
                        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
                        "style": {
                            "_class": "style",
                            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                                "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}}]
                        }
                    }
                ]
            }
        ]),
        json!({}),
    );
    let mask_doc = import_sketch_report(&mask_bytes).unwrap().document;
    let mask_rgba = render_doc(&mask_doc, &mask_doc.pages[0].id, 100, 100);
    // Inside mask's 10px inside red border (14, 50) must be RED (stroke above blue child)!
    // Center of mask (50, 50) must be BLUE (child painted over mask's green fill)!
    assert_eq!(px(&mask_rgba, 100, 14, 50), [255, 0, 0, 255]);
    assert_eq!(px(&mask_rgba, 100, 50, 50), [0, 0, 255, 255]);
}

#[test]
fn issue_4656_stacking_order_zero_keeps_reverse_flow_aligned() {
    let bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "group",
                "groupBehavior": 1,
                "do_objectID": "OUTER",
                "name": "Stack_NestedRowCol",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 120},
                "topPadding": 8, "rightPadding": 8, "bottomPadding": 8, "leftPadding": 8,
                "groupLayout": {
                    "_class": "MSImmutableFlexGroupLayout",
                    "flexDirection": 1,
                    "justifyContent": 0,
                    "alignItems": 0,
                    "allGuttersGap": 8,
                    "stackingOrder": 0,
                    "version": 1
                },
                "layers": [
                    {
                        "_class": "group",
                        "groupBehavior": 1,
                        "do_objectID": "ROW1",
                        "name": "Row1",
                        "frame": {"_class": "rect", "x": 8, "y": 56, "width": 104, "height": 40},
                        "groupLayout": {
                            "_class": "MSImmutableFlexGroupLayout",
                            "flexDirection": 0,
                            "justifyContent": 0,
                            "alignItems": 0,
                            "allGuttersGap": 8,
                            "stackingOrder": 0,
                            "version": 1
                        },
                        "layers": [
                            {"_class": "rectangle", "do_objectID": "G", "frame": {"_class": "rect", "x": 48, "y": 0, "width": 40, "height": 40}},
                            {"_class": "rectangle", "do_objectID": "R", "frame": {"_class": "rect", "x": 0, "y": 0, "width": 40, "height": 40}}
                        ]
                    },
                    {
                        "_class": "rectangle",
                        "do_objectID": "ROW2",
                        "name": "Row2",
                        "frame": {"_class": "rect", "x": 8, "y": 8, "width": 104, "height": 40}
                    }
                ]
            }
        ]),
        json!({}),
    );
    let mut doc = import_sketch_report(&bytes).unwrap().document;
    let outer_layout = doc.nodes["OUTER"].layout.as_ref().unwrap();
    assert!(
        outer_layout.reverse_flow,
        "stackingOrder=0 must set reverse_flow=true"
    );
    assert_eq!(
        outer_layout.stacking_order,
        Some(layout::StackingOrder::FirstOnTop)
    );
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    // Row2 is last in layers[] -> FirstOnTop places Row2 at TOP (y=8), Row1 below (y=56).
    assert!((doc.nodes["ROW2"].transform.0[5] - 8.0).abs() < 1e-6);
    assert!((doc.nodes["ROW1"].transform.0[5] - 56.0).abs() < 1e-6);
    assert!((doc.nodes["R"].transform.0[4] - 0.0).abs() < 1e-6);
    assert!((doc.nodes["G"].transform.0[4] - 48.0).abs() < 1e-6);
}

#[test]
fn issue_4657_symbol_bg_excluded_modern_instance_fill_text_style_override_and_opacity_shadow() {
    let bytes = sketch_archive(
        197,
        json!([
            {
                "_class": "symbolMaster",
                "do_objectID": "SYM-M",
                "symbolID": "SYM-ID-1",
                "name": "Master",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
                "includeBackgroundColorInInstance": false,
                "style": {
                    "_class": "style",
                    "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                        "color": {"_class": "color", "red": 1.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}}]
                },
                "layers": [
                    {
                        "_class": "oval",
                        "do_objectID": "DOT",
                        "name": "Dot",
                        "frame": {"_class": "rect", "x": 30, "y": 30, "width": 40, "height": 40},
                        "style": {
                            "_class": "style",
                            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                                "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}]
                        }
                    }
                ]
            },
            {
                "_class": "symbolInstance",
                "do_objectID": "INST-BG",
                "symbolID": "SYM-ID-1",
                "name": "Sym_BgExcluded",
                "frame": {"_class": "rect", "x": 120, "y": 0, "width": 100, "height": 100},
                "style": {"_class": "style", "fills": []}
            },
            {
                "_class": "symbolInstance",
                "do_objectID": "INST-FILL",
                "symbolID": "SYM-ID-1",
                "name": "Sym_ModernContainerFill",
                "frame": {"_class": "rect", "x": 240, "y": 0, "width": 100, "height": 100},
                "style": {
                    "_class": "style",
                    "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                        "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}]
                }
            }
        ]),
        json!({}),
    );
    let doc = import_sketch_report(&bytes).unwrap().document;
    let rgba = render_doc(&doc, &doc.pages[0].id, 350, 110);
    // Master corner (10, 10) is yellow.
    assert_eq!(px(&rgba, 350, 10, 10), [255, 255, 0, 255]);
    // INST-BG corner (130, 10) must be white (master yellow background excluded!).
    assert_eq!(px(&rgba, 350, 130, 10), [255, 255, 255, 255]);
    // INST-FILL corner (250, 10) must be red (modern instance container fill), center (290, 50) must stay black (NOT tinted red!).
    assert_eq!(px(&rgba, 350, 250, 10), [255, 0, 0, 255]);
    assert_eq!(px(&rgba, 350, 290, 50), [0, 0, 0, 255]);
}

#[test]
fn issue_4658_multicolor_text_line_spacing_double_underline_and_gradient_text() {
    let bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "text",
                "do_objectID": "TXT-MULTI",
                "name": "RichMulti",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 160, "height": 40},
                "attributedString": {
                    "_class": "attributedString",
                    "string": "RedBlue",
                    "attributes": [
                        {
                            "_class": "stringAttribute", "location": 0, "length": 3,
                            "attributes": {
                                "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica", "size": 16}},
                                "MSAttributedStringColorAttribute": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0},
                                "underlineStyle": 9,
                                "paragraphStyle": {"_class": "paragraphStyle", "alignment": 0, "minimumLineHeight": 28.0, "maximumLineHeight": 28.0, "lineSpacing": 12.0, "paragraphSpacing": 12.0}
                            }
                        },
                        {
                            "_class": "stringAttribute", "location": 3, "length": 4,
                            "attributes": {
                                "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica", "size": 16}},
                                "MSAttributedStringColorAttribute": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0},
                                "paragraphStyle": {"_class": "paragraphStyle", "alignment": 0, "minimumLineHeight": 28.0, "maximumLineHeight": 28.0, "lineSpacing": 12.0, "paragraphSpacing": 12.0}
                            }
                        }
                    ]
                }
            }
        ]),
        json!({}),
    );
    let doc = import_sketch_report(&bytes).unwrap().document;
    let exported = export_sketch(&doc).unwrap();
    let page = first_page_json(&exported);
    let layer = &page["layers"][0];
    // Multi-color rich text must omit style.fills so official Sketch keeps per-run colors!
    assert_eq!(layer["style"]["fills"].as_array().unwrap().len(), 0);
    let attrs = layer["attributedString"]["attributes"].as_array().unwrap();
    assert_eq!(attrs[0]["attributes"]["underlineStyle"], json!(9));
    assert_eq!(
        attrs[0]["attributes"]["paragraphStyle"]["lineSpacing"],
        json!(12.0)
    );
    assert_eq!(
        attrs[0]["attributes"]["paragraphStyle"]["paragraphSpacing"],
        json!(12.0)
    );
}

#[test]
fn issue_4659_plus_lighter_default_progressive_blur_and_generic_blur_export_radius() {
    // 1. Progressive blur without explicit gradient uses default top-to-bottom ramp instead of failing.
    let bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "rectangle",
                "do_objectID": "PROG",
                "name": "Blur26_Progressive",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
                "style": {
                    "_class": "style",
                    "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 17, "opacity": 0.8},
                    "blurs": [{"_class": "blur", "isEnabled": true, "type": 3, "radius": 12.0, "isProgressive": true}]
                }
            }
        ]),
        json!({}),
    );
    let doc = import_sketch_report(&bytes).unwrap().document;
    let n = &doc.nodes["PROG"];
    assert_eq!(n.blend, "plus-lighter");
    assert_eq!(n.effects.len(), 1);
    assert_eq!(n.effects[0].kind, "background-blur");
    assert!(n.effects[0].gradient_blur.is_some());
    // PlusLighter exports back to code 17 (not 0=Normal).
    let exported = export_sketch(&doc).unwrap();
    let page = first_page_json(&exported);
    assert_eq!(
        page["layers"][0]["style"]["contextSettings"]["blendMode"],
        json!(17)
    );

    // 2. Generic Futureox blur (radius=8) & non-Sketch background-blur (radius=12) export at 0.5x sigma for Sketch.
    let generic: Document = serde_json::from_value(json!({
        "schemaVersion": 4, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["b1", "b2"]}],
        "nodes": {
            "b1": {"id": "b1", "kind": "rectangle", "width": 60, "height": 60,
                "fills": [{"kind": "solid", "color": "#ff0000"}],
                "effects": [{"kind": "blur", "visible": true, "radius": 8.0, "color": "#000000"}]},
            "b2": {"id": "b2", "kind": "rectangle", "width": 60, "height": 60,
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.4}],
                "effects": [{"kind": "background-blur", "visible": true, "radius": 12.0, "color": "#000000"}]}
        }
    }))
    .unwrap();
    let gen_bytes = export_sketch(&generic).unwrap();
    let gen_page = first_page_json(&gen_bytes);
    assert_eq!(gen_page["layers"][0]["style"]["blur"]["radius"], json!(4.0));
    assert_eq!(gen_page["layers"][1]["style"]["blur"]["radius"], json!(6.0));
}

#[test]
fn issue_4660_modern_sketch_frame_layout_grid_and_simple_grid_roundtrip() {
    let bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "group",
                "groupBehavior": 1,
                "do_objectID": "FRAME-GRID",
                "name": "Meta_GridsAndGuides",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 200, "height": 160},
                "grid": {"_class": "simpleGrid", "isEnabled": true, "gridSize": 10.0, "thickGridTimes": 1},
                "layout": {
                    "_class": "layoutGrid",
                    "isEnabled": true,
                    "drawVertical": true,
                    "drawHorizontal": false,
                    "numberOfColumns": 4,
                    "columnWidth": 32.0,
                    "gutterWidth": 12.0,
                    "gutterHeight": 20.0,
                    "horizontalOffset": 18.0
                },
                "layers": []
            }
        ]),
        json!({}),
    );
    let doc = import_sketch_report(&bytes).unwrap().document;
    let frame = &doc.nodes["FRAME-GRID"];
    assert!(!frame.layout_grids.is_empty() || frame.layout_grid.is_some());
    let exported = export_sketch(&doc).unwrap();
    let page = first_page_json(&exported);
    let layer = &page["layers"][0];
    assert_eq!(layer["grid"]["gridSize"], json!(10.0));
    assert_eq!(layer["layout"]["numberOfColumns"], json!(4));
    assert_eq!(layer["layout"]["gutterWidth"], json!(12.0));
}

#[test]
fn issue_4657_image_override_roundtrip_text_style_override_and_opacity_shadow() {
    // Minimal 1x1 red & blue PNG bytes.
    let make_png = |rgba: [u8; 4]| -> Vec<u8> {
        let mut out = Vec::new();
        let mut enc = png::Encoder::new(&mut out, 1, 1);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut w = enc.write_header().unwrap();
        w.write_image_data(&rgba).unwrap();
        drop(w);
        out
    };
    let red_png = make_png([255, 0, 0, 255]);
    let blue_png = make_png([0, 0, 255, 255]);
    let doc_json = json!({
        "_class": "document",
        "do_objectID": "DOC-OV",
        "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/PAGE-1"}],
        "layerStyles": {"_class": "sharedStyleContainer", "objects": []},
        "layerTextStyles": {
            "_class": "sharedTextStyleContainer",
            "objects": [{
                "_class": "sharedStyle",
                "do_objectID": "TS-RED",
                "name": "Red14",
                "value": {
                    "_class": "style",
                    "textStyle": {
                        "_class": "textStyle",
                        "encodedAttributes": {
                            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica", "size": 14}},
                            "MSAttributedStringColorAttribute": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
                        }
                    }
                }
            }]
        }
    });
    let page_json = json!({
        "_class": "page",
        "do_objectID": "PAGE-1",
        "name": "Page 1",
        "layers": [
            {
                "_class": "symbolMaster",
                "do_objectID": "SYM-M2",
                "symbolID": "SYM-ID-2",
                "name": "Master2",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
                "layers": [
                    {
                        "_class": "bitmap",
                        "do_objectID": "BMP-1",
                        "name": "Photo",
                        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 50, "height": 50},
                        "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/red.png"}
                    },
                    {
                        "_class": "text",
                        "do_objectID": "TXT-1",
                        "name": "Label",
                        "frame": {"_class": "rect", "x": 0, "y": 55, "width": 100, "height": 30},
                        "attributedString": {
                            "_class": "attributedString",
                            "string": "HELLO",
                            "attributes": [{
                                "_class": "stringAttribute", "location": 0, "length": 5,
                                "attributes": {
                                    "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica", "size": 18}},
                                    "MSAttributedStringColorAttribute": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
                                }
                            }]
                        }
                    }
                ]
            },
            {
                "_class": "symbolInstance",
                "do_objectID": "INST-OV",
                "symbolID": "SYM-ID-2",
                "name": "InstOv",
                "frame": {"_class": "rect", "x": 120, "y": 0, "width": 100, "height": 100},
                "overrideValues": [
                    {
                        "_class": "overrideValue",
                        "overrideName": "BMP-1_image",
                        "value": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/blue.png"}
                    },
                    {
                        "_class": "overrideValue",
                        "overrideName": "TXT-1_textStyle",
                        "value": "TS-RED"
                    }
                ],
                "style": {
                    "_class": "style",
                    "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 0.5},
                    "shadows": [{
                        "_class": "shadow", "isEnabled": true, "blurRadius": 0.0, "offsetX": 0.0, "offsetY": 0.0, "spread": 0.0,
                        "color": {"_class": "color", "red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}
                    }]
                }
            }
        ]
    });
    let meta_json = json!({"version": 197, "appVersion": "2026.4.2"});
    let bytes = write_sketch_zip(&[
        ("meta.json", serde_json::to_vec(&meta_json).unwrap()),
        ("document.json", serde_json::to_vec(&doc_json).unwrap()),
        ("pages/PAGE-1.json", serde_json::to_vec(&page_json).unwrap()),
        ("images/red.png", red_png),
        ("images/blue.png", blue_png),
    ]);
    let mut doc = import_sketch_report(&bytes).unwrap().document;
    // 1. Export must emit *_image (NOT *_layerStyle) for plain bitmap override!
    let exported = export_sketch(&doc).unwrap();
    let page = first_page_json(&exported);
    let inst = &page["layers"][1];
    let ovs = inst["overrideValues"].as_array().unwrap();
    assert!(
        ovs.iter().any(|o| o["overrideName"]
            .as_str()
            .is_some_and(|name| name.ends_with("_image"))),
        "missing *_image override in export: {ovs:?}"
    );
    assert!(
        !ovs.iter().any(|o| o["overrideName"]
            .as_str()
            .is_some_and(|name| name.ends_with("_layerStyle"))),
        "unexpected *_layerStyle override in export: {ovs:?}"
    );
    // 2. Resolving components + design_system applies _textStyle override (red, 14px).
    futureox_design_kernel::components::resolve(&mut doc).unwrap();
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    let inst_node = &doc.nodes["INST-OV"];
    let inst_txt = inst_node
        .children
        .iter()
        .map(|cid| &doc.nodes[cid])
        .find(|n| n.kind == "text")
        .unwrap();
    assert!(
        (inst_txt.font_size - 14.0).abs() < 1e-6,
        "expected fontSize 14 from _textStyle, got {}",
        inst_txt.font_size
    );
    assert_eq!(inst_txt.fills[0].color.to_lowercase(), "#ff0000");
    // 3. Translucent symbolInstance with drop shadow must NOT knock out shadow behind itself.
    let rgba = render_doc(&doc, &doc.pages[0].id, 240, 120);
    // At (145, 25): blue bitmap (opacity 0.5) over green drop shadow (offset 0,0) over white background.
    // Without knockout, green shadow is visible behind the 50% translucent blue bitmap -> green channel > 0!
    // With knockout, green shadow behind blue bitmap is zeroed -> pixel is ~[128, 128, 255].
    let p = px(&rgba, 240, 145, 25);
    assert!(
        p[1] > p[0] + 40,
        "expected green shadow behind 50% translucent instance (non-knockout), got {p:?}"
    );
}

#[test]
fn issue_4658_text_gradient_fill_and_outside_border_rendering() {
    let bytes = sketch_archive(
        196,
        json!([
            {
                "_class": "text",
                "do_objectID": "TXT-OUT",
                "name": "Text_BorderOutside",
                "frame": {"_class": "rect", "x": 10, "y": 10, "width": 120, "height": 60},
                "attributedString": {
                    "_class": "attributedString",
                    "string": "II",
                    "attributes": [{
                        "_class": "stringAttribute", "location": 0, "length": 2,
                        "attributes": {
                            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica-Bold", "size": 48}},
                            "MSAttributedStringColorAttribute": {"_class": "color", "red": 1.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}
                        }
                    }]
                },
                "style": {
                    "_class": "style",
                    "borders": [{
                        "_class": "border", "isEnabled": true, "fillType": 0, "position": 2, "thickness": 6.0,
                        "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
                    }]
                }
            },
            {
                "_class": "text",
                "do_objectID": "TXT-GRAD",
                "name": "Text_GradientStrokeShadow",
                "frame": {"_class": "rect", "x": 10, "y": 80, "width": 160, "height": 60},
                "attributedString": {
                    "_class": "attributedString",
                    "string": "MMM",
                    "attributes": [{
                        "_class": "stringAttribute", "location": 0, "length": 3,
                        "attributes": {
                            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica-Bold", "size": 48}},
                            "MSAttributedStringColorAttribute": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
                        }
                    }]
                },
                "style": {
                    "_class": "style",
                    "fills": [{
                        "_class": "fill", "isEnabled": true, "fillType": 1,
                        "gradient": {
                            "_class": "gradient", "gradientType": 0, "from": "{0, 0.5}", "to": "{1, 0.5}",
                            "stops": [
                                {"_class": "gradientStop", "position": 0.0, "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}},
                                {"_class": "gradientStop", "position": 1.0, "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}}
                            ]
                        }
                    }],
                    "borders": [{
                        "_class": "border", "isEnabled": true, "fillType": 0, "position": 2, "thickness": 3.0,
                        "color": {"_class": "color", "red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}
                    }]
                }
            }
        ]),
        json!({}),
    );
    let mut doc = import_sketch_report(&bytes).unwrap().document;
    let rgba = render_doc(&doc, &doc.pages[0].id, 180, 160);
    // Count yellow pixels (R>220, G>220, B<40) and red pixels (R>220, G<40, B<40) in top half (TXT-OUT).
    let count_yellow = |buf: &[u8]| -> usize {
        let mut count = 0usize;
        for y in 0..75 {
            for x in 0..150 {
                let p = px(buf, 180, x, y);
                if p[0] > 220 && p[1] > 220 && p[2] < 40 {
                    count += 1;
                }
            }
        }
        count
    };
    let yellow = count_yellow(&rgba);
    let mut red_out = 0usize;
    for y in 0..75 {
        for x in 0..150 {
            let p = px(&rgba, 180, x, y);
            if p[0] > 220 && p[1] < 40 && p[2] < 40 {
                red_out += 1;
            }
        }
    }
    // Baseline without outside stroke: outside border must NOT erode the yellow interior.
    doc.nodes.get_mut("TXT-OUT").unwrap().strokes.clear();
    let baseline_rgba = render_doc(&doc, &doc.pages[0].id, 180, 160);
    let yellow_baseline = count_yellow(&baseline_rgba);
    assert!(
        yellow >= yellow_baseline * 95 / 100 && yellow > 80,
        "outside border eroded yellow glyph interior: yellow={yellow}, baseline={yellow_baseline}, red_out={red_out}"
    );
    assert!(
        red_out > 80,
        "outside border missing red stroke: yellow={yellow}, red_out={red_out}"
    );

    // Count gradient fill pixels (non-gray R/B) & green stroke pixels in bottom half (TXT-GRAD).
    let mut grad_fill = 0usize;
    let mut green_stroke = 0usize;
    for y in 75..155 {
        for x in 0..180 {
            let p = px(&rgba, 180, x, y);
            if p[1] > 180 && p[0] < 80 && p[2] < 80 {
                green_stroke += 1;
            } else if (p[0] as i32 - p[2] as i32).abs() > 60 && p[1] < 80 {
                grad_fill += 1;
            }
        }
    }
    eprintln!("TXT-GRAD: grad_fill={grad_fill}, green_stroke={green_stroke}");
    assert!(
        grad_fill > 80,
        "text gradient fill lost (fell back to black): grad_fill={grad_fill}, green_stroke={green_stroke}"
    );
    assert!(
        green_stroke > 80,
        "text outside stroke lost: grad_fill={grad_fill}, green_stroke={green_stroke}"
    );
}

#[test]
fn issue_4660_alpha_fade_gradient_vector_pdf_non_negative_bbox_and_fail_closed() {
    use futureox_design_kernel::pdf_export::PdfBookPageSpec;
    let stops = json!([
        {"_class": "gradientStop", "position": 0.0, "color": {"_class": "color", "red": 15.0/255.0, "green": 23.0/255.0, "blue": 42.0/255.0, "alpha": 0.0}},
        {"_class": "gradientStop", "position": 0.35, "color": {"_class": "color", "red": 15.0/255.0, "green": 23.0/255.0, "blue": 42.0/255.0, "alpha": 1.0}},
        {"_class": "gradientStop", "position": 0.7, "color": {"_class": "color", "red": 239.0/255.0, "green": 68.0/255.0, "blue": 68.0/255.0, "alpha": 136.0/255.0}},
        {"_class": "gradientStop", "position": 1.0, "color": {"_class": "color", "red": 34.0/255.0, "green": 197.0/255.0, "blue": 94.0/255.0, "alpha": 0.0}}
    ]);
    let make_doc = |with_interp: bool| -> Document {
        let grad = if with_interp {
            json!({"_class": "gradient", "gradientType": 0, "colorInterpolation": 0, "from": "{0, 0.5}", "to": "{1, 0.5}", "stops": stops})
        } else {
            json!({"_class": "gradient", "gradientType": 0, "from": "{0, 0.5}", "to": "{1, 0.5}", "stops": stops})
        };
        let bytes = sketch_archive(
            197,
            json!([
                {
                    "_class": "group",
                    "groupBehavior": 1,
                    "do_objectID": "AB-FADE",
                    "name": "Fill_AlphaFadeGrad",
                    "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 120},
                    "style": {"_class": "style", "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                        "color": {"_class": "color", "red": 1.0, "green": 1.0, "blue": 1.0, "alpha": 1.0}}]},
                    "layers": [
                        {
                            "_class": "rectangle",
                            "do_objectID": "BG-HALF",
                            "frame": {"_class": "rect", "x": 0, "y": 60, "width": 120, "height": 60},
                            "style": {"_class": "style", "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                                "color": {"_class": "color", "red": 0.1, "green": 0.2, "blue": 0.6, "alpha": 1.0}}]}
                        },
                        {
                            "_class": "rectangle",
                            "do_objectID": "FADE-RECT",
                            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 120},
                            "style": {"_class": "style", "fills": [{"_class": "fill", "isEnabled": true, "fillType": 1, "gradient": grad}]}
                        }
                    ]
                }
            ]),
            json!({}),
        );
        import_sketch_report(&bytes).unwrap().document
    };

    // 1. Sketch 2026 colorInterpolation:0 encodes non-negative BBox luminosity SMask matching CPU.
    let doc = make_doc(true);
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let spec = PdfBookPageSpec {
        page_id: doc.pages[0].id.clone(),
        node_ids: vec!["AB-FADE".into()],
        origin_x: 0.0,
        origin_y: 0.0,
        width: 120.0,
        height: 120.0,
        background: Some("#ffffff".into()),
        raster_png_data_uri: None,
        world_to_page: None,
        title: None,
        comments: Vec::new(),
    };
    let pdf_bytes = engine.export_pdf_vector_pages(&[spec]).unwrap();
    let pdf_text = String::from_utf8_lossy(&pdf_bytes);
    assert!(pdf_text.contains("/SMask << /S /Luminosity"));
    #[cfg(target_os = "macos")]
    {
        let options = engine
            .parse_options(json!({
                "pageId": doc.pages[0].id,
                "width": 120,
                "height": 120,
                "view": {"x": 0, "y": 0, "zoom": 1},
                "transparent": false
            }))
            .unwrap();
        let cpu = engine.render(&options).unwrap();
        let tmp_pdf = std::env::temp_dir().join("r8_fade_verify.pdf");
        let tmp_png = std::env::temp_dir().join("r8_fade_verify.png");
        std::fs::write(&tmp_pdf, &pdf_bytes).unwrap();
        let out = std::process::Command::new("/usr/bin/sips")
            .args([
                "-s",
                "format",
                "png",
                tmp_pdf.to_str().unwrap(),
                "--out",
                tmp_png.to_str().unwrap(),
            ])
            .output()
            .unwrap();
        assert!(out.status.success());
        let decoder = png::Decoder::new(std::io::Cursor::new(std::fs::read(&tmp_png).unwrap()));
        let mut reader = decoder.read_info().unwrap();
        let mut buf = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut buf).unwrap();
        let stride = match info.color_type {
            png::ColorType::Rgb => 3usize,
            png::ColorType::Rgba => 4usize,
            other => panic!("unexpected color type {other:?}"),
        };
        let mut over16 = 0usize;
        for y in 0..120u32 {
            for x in 0..120u32 {
                let c = px(&cpu, 120, x, y);
                let i = (y as usize * info.width as usize + x as usize) * stride;
                let d = (c[0] as i32 - buf[i] as i32)
                    .abs()
                    .max((c[1] as i32 - buf[i + 1] as i32).abs())
                    .max((c[2] as i32 - buf[i + 2] as i32).abs());
                if d > 16 {
                    over16 += 1;
                }
            }
        }
        let _ = std::fs::remove_file(&tmp_pdf);
        let _ = std::fs::remove_file(&tmp_png);
        assert_eq!(
            over16, 0,
            "Quartz rasterized vector PDF diverged by >16 on {over16} pixels"
        );
    }

    // 2. Without explicit Sketch colorInterpolation, premultiplied multi-alpha ramp fails closed.
    let doc_premul = make_doc(false);
    let mut engine2 = Engine::new();
    engine2
        .load_document(&serde_json::to_string(&doc_premul).unwrap())
        .unwrap();
    let spec2 = PdfBookPageSpec {
        page_id: doc_premul.pages[0].id.clone(),
        node_ids: vec!["AB-FADE".into()],
        origin_x: 0.0,
        origin_y: 0.0,
        width: 120.0,
        height: 120.0,
        background: Some("#ffffff".into()),
        raster_png_data_uri: None,
        world_to_page: None,
        title: None,
        comments: Vec::new(),
    };
    let err = engine2.export_pdf_vector_pages(&[spec2]).unwrap_err();
    assert!(err.contains("raster PDF"), "unexpected error: {err}");
}
