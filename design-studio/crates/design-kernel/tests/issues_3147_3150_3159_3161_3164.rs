use base64::Engine as _;
use futureox_design_kernel::{
    Engine, RenderOptions, View,
    color::ColorSettings,
    export_formats::{TranscodeExtraOptions, transcode_with_full_options},
    fig::{export_fig, import_fig_native},
    paint::{extract_tiff_page_data_uri, inspect_tiff_data_uri},
    raster_import::tiff_single_page,
    scene::Document,
    svg_export::export_svg,
};
use serde_json::json;

fn make_srgb_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut info = png::Info::with_size(width, height);
    info.color_type = png::ColorType::Rgba;
    info.bit_depth = png::BitDepth::Eight;
    info.srgb = Some(png::SrgbRenderingIntent::Perceptual);
    let encoder = png::Encoder::with_info(&mut bytes, info).unwrap();
    encoder
        .write_header()
        .unwrap()
        .write_image_data(rgba)
        .unwrap();
    bytes
}

fn png_chunk_types(bytes: &[u8]) -> Vec<[u8; 4]> {
    let mut chunks = Vec::new();
    let mut at = 8usize;
    while at + 12 <= bytes.len() {
        let len = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        let tag: [u8; 4] = bytes[at + 4..at + 8].try_into().unwrap();
        chunks.push(tag);
        at += 12 + len;
    }
    chunks
}

fn jpeg_markers(bytes: &[u8]) -> Vec<u8> {
    let mut markers = Vec::new();
    let mut at = 2usize;
    while at + 1 < bytes.len() {
        if bytes[at] != 0xFF {
            at += 1;
            continue;
        }
        while at < bytes.len() && bytes[at] == 0xFF {
            at += 1;
        }
        if at >= bytes.len() {
            break;
        }
        let m = bytes[at];
        at += 1;
        if m == 0x00 || (0xD0..=0xD8).contains(&m) {
            continue;
        }
        markers.push(m);
        if m == 0xD9 {
            break;
        }
        if at + 2 > bytes.len() {
            break;
        }
        let len = u16::from_be_bytes([bytes[at], bytes[at + 1]]) as usize;
        if len < 2 || at + len > bytes.len() {
            break;
        }
        at += len;
        if m == 0xDA {
            // Skip entropy-coded bytes until next non-stuffed 0xFF marker.
            while at + 1 < bytes.len() {
                if bytes[at] == 0xFF && bytes[at + 1] != 0x00 && !(0xD0..=0xD7).contains(&bytes[at + 1]) {
                    break;
                }
                at += 1;
            }
        }
    }
    markers
}

fn build_multipage_rgb_tiff(pages: &[(u32, u32, [u8; 3])]) -> Vec<u8> {
    let mut buf = Vec::new();
    let mut encoder = tiff::encoder::TiffEncoder::new(std::io::Cursor::new(&mut buf)).unwrap();
    for &(w, h, rgb) in pages {
        let pixels: Vec<u8> = std::iter::repeat_n(rgb, (w * h) as usize).flatten().collect();
        encoder
            .write_image::<tiff::encoder::colortype::RGB8>(w, h, &pixels)
            .unwrap();
    }
    buf
}

fn build_multipage_rgba32f_tiff(pages: &[(u32, u32, [f32; 4])]) -> Vec<u8> {
    let mut buf = Vec::new();
    let mut encoder = tiff::encoder::TiffEncoder::new(std::io::Cursor::new(&mut buf)).unwrap();
    for &(w, h, rgba) in pages {
        let pixels: Vec<f32> = std::iter::repeat_n(rgba, (w * h) as usize)
            .flatten()
            .collect();
        encoder
            .write_image::<tiff::encoder::colortype::RGBA32Float>(w, h, &pixels)
            .unwrap();
    }
    buf
}

#[test]
fn issue_3147_save_for_web_interlace_png_and_progressive_jpeg() {
    let w = 24u32;
    let h = 16u32;
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            rgba.extend_from_slice(&[
                (x * 10) as u8,
                (y * 15) as u8,
                (x * 5 + y * 5) as u8,
                255,
            ]);
        }
    }
    let src_png = make_srgb_png(w, h, &rgba);
    assert!(png_chunk_types(&src_png).contains(b"sRGB"));

    // 1. Save for the web PNG strips sRGB/iCCP/pHYs/cICP while keeping exact RGBA pixels.
    let web_png = transcode_with_full_options(
        &src_png,
        "png",
        1.0,
        TranscodeExtraOptions {
            save_for_web: true,
            ..Default::default()
        },
    )
    .unwrap();
    let web_chunks = png_chunk_types(&web_png);
    assert!(!web_chunks.contains(b"sRGB"));
    assert!(!web_chunks.contains(b"iCCP"));
    assert!(!web_chunks.contains(b"pHYs"));
    assert_eq!(
        image::load_from_memory_with_format(&web_png, image::ImageFormat::Png)
            .unwrap()
            .to_rgba8()
            .as_raw(),
        &rgba
    );

    // 2. Interlace PNG sets IHDR interlace=1 and decodes pixel-for-pixel identical.
    let interlaced_png = transcode_with_full_options(
        &src_png,
        "png",
        1.0,
        TranscodeExtraOptions {
            interlace_png: true,
            save_for_web: false,
            ..Default::default()
        },
    )
    .unwrap();
    let reader = png::Decoder::new(std::io::Cursor::new(&interlaced_png))
        .read_info()
        .unwrap();
    assert!(reader.info().interlaced, "expected Adam7 interlaced PNG");
    assert_eq!(
        image::load_from_memory_with_format(&interlaced_png, image::ImageFormat::Png)
            .unwrap()
            .to_rgba8()
            .as_raw(),
        &rgba
    );

    // 3. Progressive JPG emits SOF2 (0xC2), >= 5 SOS scans, ICC by default, and strips ICC with save_for_web.
    let prog_jpg = transcode_with_full_options(
        &src_png,
        "jpeg",
        1.0,
        TranscodeExtraOptions {
            quality: Some(95),
            progressive_jpeg: true,
            save_for_web: false,
            ..Default::default()
        },
    )
    .unwrap();
    let prog_markers = jpeg_markers(&prog_jpg);
    assert!(prog_markers.contains(&0xC2), "expected SOF2 progressive marker");
    assert!(!prog_markers.contains(&0xC0), "baseline SOF0 should not be present");
    assert!(
        prog_markers.iter().filter(|&&m| m == 0xDA).count() >= 5,
        "expected multiple progressive SOS scans"
    );
    assert!(prog_markers.contains(&0xE2), "default progressive JPEG keeps APP2 ICC");
    let decoded_prog = image::load_from_memory_with_format(&prog_jpg, image::ImageFormat::Jpeg)
        .unwrap()
        .to_rgb8();
    assert_eq!((decoded_prog.width(), decoded_prog.height()), (w, h));
    for (p_idx, px) in decoded_prog.pixels().enumerate() {
        let r = rgba[p_idx * 4];
        let g = rgba[p_idx * 4 + 1];
        let b = rgba[p_idx * 4 + 2];
        assert!((i32::from(px[0]) - i32::from(r)).abs() <= 12);
        assert!((i32::from(px[1]) - i32::from(g)).abs() <= 12);
        assert!((i32::from(px[2]) - i32::from(b)).abs() <= 12);
    }

    let web_prog_jpg = transcode_with_full_options(
        &src_png,
        "jpeg",
        1.0,
        TranscodeExtraOptions {
            quality: Some(85),
            progressive_jpeg: true,
            save_for_web: true,
            ..Default::default()
        },
    )
    .unwrap();
    let web_prog_markers = jpeg_markers(&web_prog_jpg);
    assert!(web_prog_markers.contains(&0xC2));
    assert!(!web_prog_markers.contains(&0xE2), "save_for_web strips APP2 ICC");
}

#[test]
fn issue_3150_multipage_tiff_inspect_and_extract_pages() {
    let tiff_bytes = build_multipage_rgb_tiff(&[
        (32, 24, [0xdd, 0x22, 0x33]),
        (19, 27, [0x22, 0x55, 0xbb]),
    ]);
    // Direct single-page admission still fails closed without silently picking page 1.
    let single_err = tiff_single_page(&tiff_bytes).unwrap_err();
    assert!(single_err.contains("Multi-page TIFF is not imported"));

    let uri = format!(
        "data:image/tiff;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&tiff_bytes)
    );
    let pages = inspect_tiff_data_uri(&uri).unwrap();
    assert_eq!(pages.len(), 2);
    assert_eq!((pages[0].index, pages[0].width, pages[0].height), (0, 32, 24));
    assert_eq!((pages[1].index, pages[1].width, pages[1].height), (1, 19, 27));

    let p0 = extract_tiff_page_data_uri(&uri, 0, None).unwrap();
    let p1 = extract_tiff_page_data_uri(&uri, 1, None).unwrap();
    assert_eq!((p0.width, p0.height), (32, 24));
    assert_eq!((p1.width, p1.height), (19, 27));
    assert!(p0.data.starts_with("data:image/png;base64,"));
    assert!(p1.data.starts_with("data:image/png;base64,"));

    let decode_px = |data_uri: &str| {
        let raw = base64::engine::general_purpose::STANDARD
            .decode(data_uri.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        image::load_from_memory_with_format(&raw, image::ImageFormat::Png)
            .unwrap()
            .to_rgba8()
            .get_pixel(0, 0)
            .0
    };
    assert_eq!(decode_px(&p0.data), [0xdd, 0x22, 0x33, 255]);
    assert_eq!(decode_px(&p1.data), [0x22, 0x55, 0xbb, 255]);
}

#[test]
fn issue_5983_wide_tiff_pages_follow_admission_dimension_limit() {
    let tiff_bytes = build_multipage_rgb_tiff(&[
        (9000, 100, [0xdd, 0x22, 0x33]),
        (100, 9000, [0x22, 0x55, 0xbb]),
    ]);
    let uri = format!(
        "data:image/tiff;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&tiff_bytes)
    );
    let pages = inspect_tiff_data_uri(&uri).unwrap();
    assert_eq!((pages[0].width, pages[0].height), (9000, 100));
    assert_eq!((pages[1].width, pages[1].height), (100, 9000));
    let horizontal = extract_tiff_page_data_uri(&uri, 0, None).unwrap();
    let vertical = extract_tiff_page_data_uri(&uri, 1, None).unwrap();
    assert_eq!((horizontal.width, horizontal.height), (9000, 100));
    assert_eq!((vertical.width, vertical.height), (100, 9000));
    assert!(horizontal.data.starts_with("data:image/png;base64,"));
    assert!(vertical.data.starts_with("data:image/png;base64,"));
    for (page, (expected_w, expected_h), expected) in [
        (horizontal, (9000, 100), [0xdd, 0x22, 0x33, 255]),
        (vertical, (100, 9000), [0x22, 0x55, 0xbb, 255]),
    ] {
        let raw = base64::engine::general_purpose::STANDARD
            .decode(page.data.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        let decoded = image::load_from_memory_with_format(&raw, image::ImageFormat::Png).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (expected_w, expected_h));
        assert_eq!(decoded.to_rgba8().get_pixel(0, 0).0, expected);
    }
}

#[test]
fn issue_5983_float32_tiff_page_preserves_hdr_precision() {
    let source = [2.0f32, 0.25, 0.5, 1.0];
    let tiff_bytes = build_multipage_rgba32f_tiff(&[(2, 1, source), (1, 1, [0.5, 0.5, 0.5, 1.0])]);
    let uri = format!(
        "data:image/tiff;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&tiff_bytes)
    );
    let settings = ColorSettings::default();
    assert!(
        extract_tiff_page_data_uri(&uri, 0, None)
            .unwrap_err()
            .contains("color-managed")
    );
    let extracted = extract_tiff_page_data_uri(&uri, 0, Some(settings)).unwrap();
    assert_eq!((extracted.width, extracted.height), (2, 1));
    assert!(extracted.data.starts_with("data:image/png;base64,"));
    let raw = base64::engine::general_purpose::STANDARD
        .decode(extracted.data.strip_prefix("data:image/png;base64,").unwrap())
        .unwrap();
    assert!(raw.windows(4).any(|window| window == b"foXf"));

    let single = futureox_design_kernel::raster_import::extract_tiff_single_page_bytes(&tiff_bytes, 0)
        .unwrap()
        .0;
    let original_uri = format!(
        "data:image/tiff;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&single)
    );
    let document = |image_uri: &str| {
        json!({
            "schemaVersion": 38,
            "id": "00000000-0000-4000-8000-000000000030",
            "name": "HDR TIFF",
            "colorManagement": settings,
            "pages": [{
                "id": "p",
                "name": "Page",
                "background": "#ffffff",
                "children": ["image"]
            }],
            "nodes": {
                "image": {
                    "id": "image",
                    "kind": "rectangle",
                    "width": 2.0,
                    "height": 1.0,
                    "fills": [{
                        "id": "f",
                        "kind": "image",
                        "image": image_uri,
                        "color": "#ffffff",
                        "fit": "stretch"
                    }]
                }
            }
        })
        .to_string()
    };
    let mut png_engine = Engine::new();
    png_engine
        .load_document(&document(&extracted.data))
        .unwrap();
    let png_surface = png_engine.image_data(&extracted.data).unwrap();
    let mut tiff_engine = Engine::new();
    tiff_engine.load_document(&document(&original_uri)).unwrap();
    let tiff_surface = tiff_engine.image_data(&original_uri).unwrap();
    assert_eq!(png_surface.pixels.len(), 2);
    assert_eq!(
        png_surface
            .pixels
            .iter()
            .map(|pixel| pixel.0.map(f32::to_bits))
            .collect::<Vec<_>>(),
        tiff_surface
            .pixels
            .iter()
            .map(|pixel| pixel.0.map(f32::to_bits))
            .collect::<Vec<_>>(),
        "extracted HDR PNG must match direct float32 TIFF decoding"
    );
    assert!(
        png_surface.pixels[0].0[0] > 1.0,
        "HDR sample must not clamp to 16-bit/1.0: {:?}",
        png_surface.pixels[0]
    );
}

#[test]
fn issue_3159_shared_styles_bind_variables_resolve_by_mode_and_roundtrip_fig() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "doc-3159",
        "name": "Style Vars",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["rect-a", "rect-b", "txt"]}],
        "designSystem": {
            "collections": {
                "theme": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}
            },
            "activeModes": {"theme": "Light"},
            "variables": {
                "var-brand": {"name": "Brand", "collection": "theme", "kind": "color", "values": {"Light": "#ff0000", "Dark": "#0000ff"}},
                "var-shadow": {"name": "ShadowColor", "collection": "theme", "kind": "color", "values": {"Light": "#112233", "Dark": "#334455"}},
                "var-size": {"name": "HeadingSize", "collection": "theme", "kind": "number", "values": {"Light": 20, "Dark": 28}}
            },
            "styles": {
                "st-brand": {
                    "name": "Brand Surface",
                    "kind": "paint",
                    "value": [{"id": "f1", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true, "angle": 0, "stops": [], "fit": "cover", "blend": "normal"}],
                    "bindings": {"fills.0.color": "var-brand"}
                },
                "st-shadow": {
                    "name": "Card Shadow",
                    "kind": "effect",
                    "value": [{"id": "e1", "kind": "shadow", "visible": true, "radius": 8, "spread": 0, "x": 0, "y": 4, "amount": 0, "color": "#112233", "opacity": 0.5}],
                    "bindings": {"effects.0.color": "var-shadow"}
                },
                "st-heading": {
                    "name": "Heading",
                    "kind": "text",
                    "value": {"fontId": "default", "weight": 700, "lineHeight": 1.2, "letterSpacing": 0, "wrap": false, "align": "start", "direction": "auto", "fontSize": 20},
                    "bindings": {"fontSize": "var-size"}
                }
            },
            "libraries": {}
        },
        "nodes": {
            "rect-a": {"id": "rect-a", "kind": "rectangle", "name": "Card A", "width": 80, "height": 40, "styleRefs": {"fills": "st-brand", "effects": "st-shadow"}, "fills": [{"id": "f0", "kind": "solid", "color": "#cccccc"}], "strokes": [], "effects": []},
            "rect-b": {"id": "rect-b", "kind": "rectangle", "name": "Card B", "width": 80, "height": 40, "styleRefs": {"strokes": "st-brand"}, "fills": [], "strokes": [{"id": "s0", "width": 2, "paint": {"id": "sp0", "kind": "solid", "color": "#cccccc"}}], "effects": []},
            "txt": {"id": "txt", "kind": "text", "name": "Title", "width": 120, "height": 32, "text": "Hello", "fontSize": 14, "styleRefs": {"textStyle": "st-heading"}, "fills": [{"id": "tf", "kind": "solid", "color": "#000000"}], "strokes": [], "effects": []}
        }
    })).unwrap();

    let mut light = doc.clone();
    light.validate().unwrap();
    futureox_design_kernel::design_system::resolve(&mut light).unwrap();
    assert_eq!(light.nodes["rect-a"].fills[0].color, "#ff0000");
    assert_eq!(light.nodes["rect-a"].effects[0].color, "#112233");
    assert_eq!(light.nodes["rect-b"].strokes[0].paint.color, "#ff0000");
    assert_eq!(light.nodes["txt"].font_size, 20.0);

    // Switch mode to Dark: all style consumers update automatically.
    doc.design_system
        .as_mut()
        .unwrap()
        .active_modes
        .insert("theme".into(), "Dark".into());
    let mut dark = doc.clone();
    futureox_design_kernel::design_system::resolve(&mut dark).unwrap();
    assert_eq!(dark.nodes["rect-a"].fills[0].color, "#0000ff");
    assert_eq!(dark.nodes["rect-a"].effects[0].color, "#334455");
    assert_eq!(dark.nodes["rect-b"].strokes[0].paint.color, "#0000ff");
    assert_eq!(dark.nodes["txt"].font_size, 28.0);

    // .fig roundtrip preserves style-level bindings.
    let fig_bytes = export_fig(&doc).unwrap();
    let reopened = import_fig_native(&fig_bytes).unwrap();
    let styles = &reopened.design_system.as_ref().unwrap().styles;
    let brand_style = styles.values().find(|s| s.name == "Brand Surface").expect("Brand Surface style");
    assert!(brand_style.bindings.contains_key("fills.0.color"));
    let shadow_style = styles.values().find(|s| s.name == "Card Shadow").expect("Card Shadow style");
    assert!(shadow_style.bindings.contains_key("effects.0.color"));
    let text_style = styles.values().find(|s| s.name == "Heading").expect("Heading style");
    assert!(text_style.bindings.contains_key("fontSize"));
}

#[test]
fn issue_3161_component_set_properties_apply_across_variants_and_roundtrip_fig() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "doc-3161",
        "name": "Set Props",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["set", "inst-b"]}],
        "nodes": {
            "set": {
                "id": "set", "kind": "section", "name": "Button Set", "width": 300, "height": 120,
                "componentSet": true,
                "children": ["var-a", "var-b"],
                "componentSetProperties": {
                    "prop-label": {
                        "name": "Label",
                        "kind": "text",
                        "targetKey": "lbl-a",
                        "variantTargets": {
                            "var-a": ["lbl-a"],
                            "var-b": ["lbl-b"]
                        },
                        "defaultValue": "Default CTA"
                    }
                }
            },
            "var-a": {
                "id": "var-a", "kind": "frame", "name": "State=Primary", "width": 120, "height": 40,
                "component": {"variants": {"State": "Primary"}, "properties": {}},
                "children": ["txt-a"]
            },
            "txt-a": {"id": "txt-a", "kind": "text", "name": "Label", "componentKey": "lbl-a", "width": 100, "height": 20, "text": "Primary"},
            "var-b": {
                "id": "var-b", "kind": "frame", "name": "State=Secondary", "width": 120, "height": 40,
                "component": {"variants": {"State": "Secondary"}, "properties": {}},
                "children": ["txt-b"]
            },
            "txt-b": {"id": "txt-b", "kind": "text", "name": "Label", "componentKey": "lbl-b", "width": 100, "height": 20, "text": "Secondary"},
            "inst-b": {
                "id": "inst-b", "kind": "frame", "name": "Button Instance", "width": 120, "height": 40,
                "instance": {
                    "componentId": "var-b",
                    "overrides": {},
                    "propertyValues": {"prop-label": "Checkout"}
                }
            }
        }
    })).unwrap();

    doc.validate().unwrap();
    let mut resolved = doc.clone();
    futureox_design_kernel::components::resolve(&mut resolved).unwrap();
    let inst_text = resolved
        .nodes
        .values()
        .find(|n| n.instance_origin.as_ref().is_some_and(|o| o.owner == "inst-b") && n.kind == "text")
        .expect("materialized text child on Variant B instance");
    assert_eq!(inst_text.text, "Checkout");

    // .fig export -> import preserves set-level componentSetProperties and instance assignment.
    let fig_bytes = export_fig(&doc).unwrap();
    let reopened = import_fig_native(&fig_bytes).unwrap();
    let reopened_set = reopened
        .nodes
        .values()
        .find(|n| n.component_set)
        .expect("reopened component set");
    assert!(
        reopened_set
            .component_set_properties
            .values()
            .any(|p| p.name == "Label"),
        "componentSetProperties should roundtrip through .fig"
    );
}

#[test]
fn issue_3164_pattern_fill_and_stroke_render_live_cpu_gpu_svg_and_roundtrip_fig() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "doc-3164",
        "name": "Pattern Fill",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["src", "target", "cyclic"]}],
        "nodes": {
            "src": {
                "id": "src", "kind": "rectangle", "name": "Swatch",
                "transform": [1, 0, 0, 1, 200, 0], "width": 20, "height": 20,
                "fills": [{"id": "sf", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true, "blend": "normal"}]
            },
            "target": {
                "id": "target", "kind": "rectangle", "name": "Patterned",
                "transform": [1, 0, 0, 1, 0, 0], "width": 60, "height": 60,
                "fills": [{
                    "id": "pf", "kind": "pattern", "color": "#ffffff", "opacity": 1.0, "visible": true, "blend": "normal",
                    "sourceNodeId": "src",
                    "tile": {"mode": "stagger_horizontal", "size": [0, 0], "offset": [0, 0], "scale": 1.0, "rotation": 0, "spacing": [4, 4], "alignment": ["center", "end"]}
                }],
                "strokes": [{
                    "id": "ps", "width": 6, "align": "inside", "visible": true,
                    "paint": {
                        "id": "psp", "kind": "pattern", "color": "#ffffff", "opacity": 1.0, "visible": true, "blend": "normal",
                        "sourceNodeId": "src",
                        "tile": {"mode": "grid", "size": [0, 0], "offset": [0, 0], "scale": 0.5, "rotation": 0, "spacing": [0, 0], "alignment": ["start", "start"]}
                    }
                }]
            },
            "cyclic": {
                "id": "cyclic", "kind": "rectangle", "name": "SelfRef",
                "transform": [1, 0, 0, 1, 100, 0], "width": 20, "height": 20,
                "fills": [{
                    "id": "cf", "kind": "pattern", "color": "#ffffff", "opacity": 1.0, "visible": true, "blend": "normal",
                    "sourceNodeId": "cyclic",
                    "tile": {"mode": "grid", "size": [0, 0], "offset": [0, 0], "scale": 1.0, "rotation": 0, "spacing": [0, 0], "alignment": ["start", "start"]}
                }]
            }
        }
    })).unwrap();

    doc.validate().unwrap();

    // 1. CPU rendering paints red pixels from source node onto target and does not crash on self-cycle.
    let render_center = |d: &Document| -> [u8; 4] {
        let mut eng = Engine::new();
        eng.load_document(&serde_json::to_string(d).unwrap()).unwrap();
        let rgba = eng
            .render(&RenderOptions {
                animation: None,
                page_id: "p".into(),
                width: 60,
                height: 60,
                view: View { x: 0., y: 0., zoom: 1. },
                transparent: true,
                grid: false,
                pixel_preview: None,
                raster_profile: Default::default(),
                interactive_effects: false,
                checkerboard: false,
            })
            .unwrap();
        let at = (30 * 60 + 30) * 4;
        [rgba[at], rgba[at + 1], rgba[at + 2], rgba[at + 3]]
    };
    let red_px = render_center(&doc);
    assert!(red_px[0] > 240 && red_px[1] < 15 && red_px[2] < 15 && red_px[3] > 240, "expected red pattern pixel, got {red_px:?}");

    // 2. Editing the source node updates the rendered pattern pixels dynamically.
    doc.nodes.get_mut("src").unwrap().fills[0].color = "#00ff00".into();
    let green_px = render_center(&doc);
    assert!(green_px[1] > 240 && green_px[0] < 15 && green_px[2] < 15 && green_px[3] > 240, "expected updated green pattern pixel, got {green_px:?}");

    // 3. GPU compile produces a valid tiled image paint for the pattern node.
    let mut gpu_eng = Engine::new();
    gpu_eng
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let compiled = gpu_eng
        .compile_gpu_request(
            &json!({"pageId": "p", "width": 60, "height": 60, "view": {"x": 0., "y": 0., "zoom": 1.}}).to_string(),
        )
        .unwrap();
    assert!(compiled.nodes.contains_key("target"));

    // 4. SVG export emits a `<pattern>` referencing the rendered source tile.
    let svg = export_svg(&doc, "p").unwrap();
    assert!(svg.contains("<pattern "), "expected SVG <pattern> element");

    // 5. .fig export -> import roundtrips native `kind == "pattern"` with sourceNodeId and tile settings.
    let fig_bytes = export_fig(&doc).unwrap();
    let reopened = import_fig_native(&fig_bytes).unwrap();
    let reopened_target = reopened
        .nodes
        .values()
        .find(|n| n.name == "Patterned")
        .expect("reopened Patterned node");
    let reopened_src = reopened
        .nodes
        .values()
        .find(|n| n.name == "Swatch")
        .expect("reopened Swatch node");
    assert_eq!(reopened_target.fills[0].kind, "pattern");
    assert_eq!(
        reopened_target.fills[0].source_node_id.as_deref(),
        Some(reopened_src.id.as_str())
    );
    let tile = reopened_target.fills[0].tile.as_ref().expect("pattern tile");
    assert_eq!(tile.mode, "stagger_horizontal");
    assert_eq!(tile.spacing, [4.0, 4.0]);
    assert_eq!(tile.alignment, ["center".to_string(), "end".to_string()]);
    assert_eq!(reopened_target.strokes[0].paint.kind, "pattern");
}
