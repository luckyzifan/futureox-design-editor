use super::{encode_rgba, rewrite_png_depth};

#[test]
fn matching_depth_keeps_the_original_bytes() {
    let png = encode_rgba(1, 1, &[10, 20, 30, 255]).unwrap();
    assert_eq!(rewrite_png_depth(png.clone(), None).unwrap(), png);
    assert_eq!(rewrite_png_depth(png.clone(), Some(8)).unwrap(), png);
    let wide = rewrite_png_depth(png, Some(16)).unwrap();
    assert_ne!(wide, encode_rgba(1, 1, &[10, 20, 30, 255]).unwrap());
    assert_eq!(wide[24], 16);
    let mut reader = png::Decoder::new(std::io::Cursor::new(&wide))
        .read_info()
        .unwrap();
    let mut pixels = [0; 8];
    assert_eq!(
        reader.next_frame(&mut pixels).unwrap().bit_depth,
        png::BitDepth::Sixteen
    );
    assert_eq!(u16::from_be_bytes([pixels[0], pixels[1]]), 10 * 257);
    assert_eq!(u16::from_be_bytes([pixels[6], pixels[7]]), 255 * 257);
    let back = rewrite_png_depth(wide, Some(8)).unwrap();
    assert_eq!(back[24], 8);
    let mut narrow = png::Decoder::new(std::io::Cursor::new(&back))
        .read_info()
        .unwrap();
    let mut restored = [0; 4];
    narrow.next_frame(&mut restored).unwrap();
    assert_eq!(restored, [10, 20, 30, 255]);
}

#[test]
fn unmanaged_16bit_png_renders_true_float_precision_not_257_multiples_2660() {
    let doc = serde_json::json!({
        "schemaVersion": 19,
        "id": "grad16",
        "name": "grad16",
        "pages": [{"id": "p", "name": "Page", "background": "#000000", "children": ["r"]}],
        "nodes": {
            "r": {
                "id": "r", "kind": "rectangle", "width": 256, "height": 8,
                "fills": [{
                    "kind": "linear", "color": "#000000", "angle": 90.0,
                    "stops": [
                        {"offset": 0.0, "color": "#000000"},
                        {"offset": 1.0, "color": "#040404"}
                    ]
                }]
            }
        }
    });
    let mut engine = crate::Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let req16 = serde_json::json!({
        "pageId": "p",
        "bounds": {"x": 0, "y": 0, "width": 256, "height": 8},
        "scale": 1.0,
        "bitDepth": 16
    });
    let png16 = engine.render_region_png_json(&req16.to_string()).unwrap();
    let mut decoder = png::Decoder::new(std::io::Cursor::new(&png16));
    decoder.set_transformations(png::Transformations::IDENTITY);
    let mut reader = decoder.read_info().unwrap();
    assert_eq!(reader.info().bit_depth, png::BitDepth::Sixteen);
    let mut buf = vec![0u8; reader.output_buffer_size().unwrap()];
    let frame = reader.next_frame(&mut buf).unwrap();
    buf.truncate(frame.buffer_size());
    let non_257_red = buf
        .chunks_exact(8)
        .map(|px| u16::from_be_bytes([px[0], px[1]]))
        .filter(|&v| v > 0 && v < 65535 && v % 257 != 0)
        .count();
    assert!(
        non_257_red > 100,
        "16-bit unmanaged PNG must have genuine >8-bit gradient codes, got only {non_257_red} non-257 samples"
    );
    // 8-bit default still outputs 8-bit PNG.
    let req8 = serde_json::json!({
        "pageId": "p",
        "bounds": {"x": 0, "y": 0, "width": 256, "height": 8},
        "scale": 1.0
    });
    let png8 = engine.render_region_png_json(&req8.to_string()).unwrap();
    assert_eq!(png8[24], 8);
}

#[test]
fn high_dpi_png_export_writes_phys_chunk_matching_figma_density_2769() {
    let doc = serde_json::json!({
        "schemaVersion": 19,
        "id": "phys",
        "name": "phys",
        "pages": [{"id": "p", "name": "Page", "background": "#f2f2f2", "children": ["r"]}],
        "nodes": {
            "r": {
                "id": "r", "kind": "rectangle", "width": 139, "height": 110,
                "fills": [{"kind": "solid", "color": "#ff3344"}]
            }
        }
    });
    let mut engine = crate::Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let read_phys = |bytes: &[u8]| {
        let reader = png::Decoder::new(std::io::Cursor::new(bytes))
            .read_info()
            .unwrap();
        (
            reader.info().width,
            reader.info().height,
            reader.info().pixel_dims.map(|d| (d.xppu, d.yppu, d.unit)),
        )
    };
    let req = |engine: &mut crate::Engine, scale: f64, bit_depth: Option<u8>| {
        let mut value = serde_json::json!({
            "pageId": "p",
            "bounds": {"x": 0, "y": 0, "width": 139, "height": 110},
            "scale": scale
        });
        if let Some(depth) = bit_depth {
            value["bitDepth"] = serde_json::json!(depth);
        }
        engine.render_region_png_json(&value.to_string()).unwrap()
    };
    assert_eq!(read_phys(&req(&mut engine, 1.0, None)), (139, 110, None));
    assert_eq!(read_phys(&req(&mut engine, 0.5, None)), (70, 55, None));
    assert_eq!(
        read_phys(&req(&mut engine, 2.0, None)),
        (278, 220, Some((5669, 5669, png::Unit::Meter)))
    );
    assert_eq!(
        read_phys(&req(&mut engine, 3.0, None)),
        (417, 330, Some((8504, 8504, png::Unit::Meter)))
    );
    // 16-bit and managed color PNGs also retain pHYs at 2x.
    assert_eq!(
        read_phys(&req(&mut engine, 2.0, Some(16))).2,
        Some((5669, 5669, png::Unit::Meter))
    );
    let mut managed = doc.clone();
    managed["colorManagement"] = serde_json::json!({
        "documentSpace": "srgb",
        "referenceWhiteNits": 203,
        "peakLuminanceNits": 1000
    });
    engine.load_document(&managed.to_string()).unwrap();
    let managed_2x = req(&mut engine, 2.0, None);
    assert_eq!(
        read_phys(&managed_2x).2,
        Some((5669, 5669, png::Unit::Meter))
    );
    let managed_2x_8bit = req(&mut engine, 2.0, Some(8));
    assert_eq!(
        read_phys(&managed_2x_8bit).2,
        Some((5669, 5669, png::Unit::Meter))
    );
    // Transparent-edge trimming also preserves pHYs at 2x.
    engine.load_document(&doc.to_string()).unwrap();
    let trimmed_2x = engine
        .render_region_png_json(
            &serde_json::json!({
                "pageId": "p",
                "bounds": {"x": -10, "y": -10, "width": 159, "height": 130},
                "scale": 2.0,
                "trimTransparentPixels": true
            })
            .to_string(),
        )
        .unwrap();
    assert_eq!(
        read_phys(&trimmed_2x),
        (278, 220, Some((5669, 5669, png::Unit::Meter)))
    );
}

#[test]
fn slice_png_export_honors_visible_and_hidden_page_background_2770() {
    let make_doc = |background: &str| {
        serde_json::json!({
            "schemaVersion": 19,
            "id": "slice-bg",
            "name": "slice-bg",
            "pages": [{"id": "p", "name": "Page", "background": background, "children": ["red", "blue"]}],
            "nodes": {
                "red": {
                    "id": "red", "kind": "rectangle", "width": 50, "height": 40,
                    "transform": [1, 0, 0, 1, 20, 20],
                    "fills": [{"kind": "solid", "color": "#ff0000"}]
                },
                "blue": {
                    "id": "blue", "kind": "rectangle", "width": 50, "height": 40,
                    "transform": [1, 0, 0, 1, 60, 45],
                    "fills": [{"kind": "solid", "color": "color(srgb 0 0 1 / 0.5)"}]
                }
            }
        })
    };
    let mut engine = crate::Engine::new();
    engine
        .load_document(&make_doc("#f2f2f2").to_string())
        .unwrap();
    let render = |engine: &mut crate::Engine, include_page_background: bool| {
        let req = serde_json::json!({
            "pageId": "p",
            "bounds": {"x": 0, "y": 0, "width": 139, "height": 110},
            "scale": 1.0,
            "includePageBackground": include_page_background
        });
        image::load_from_memory(&engine.render_region_png_json(&req.to_string()).unwrap())
            .unwrap()
            .into_rgba8()
    };

    // Visible #F2F2F2 page fill + includePageBackground: corners are RGBA(242,242,242,255) and whole output opaque.
    let visible = render(&mut engine, true);
    assert_eq!(visible.dimensions(), (139, 110));
    assert_eq!(visible.get_pixel(0, 0).0, [242, 242, 242, 255]);
    assert_eq!(visible.get_pixel(138, 109).0, [242, 242, 242, 255]);
    assert_eq!(visible.get_pixel(30, 30).0, [255, 0, 0, 255]);
    assert_eq!(visible.get_pixel(90, 65).0[3], 255);
    assert!(visible.pixels().all(|px| px[3] == 255));

    // Default (includePageBackground omitted/false) stays transparent.
    let transparent_default = render(&mut engine, false);
    assert_eq!(transparent_default.get_pixel(0, 0).0, [0, 0, 0, 0]);

    // Hidden page background (alpha 0) with includePageBackground: true still exports transparent margins.
    engine
        .load_document(&make_doc("color(srgb 0.9490196 0.9490196 0.9490196 / 0)").to_string())
        .unwrap();
    let hidden = render(&mut engine, true);
    assert_eq!(hidden.dimensions(), (139, 110));
    assert_eq!(hidden.get_pixel(0, 0).0, [0, 0, 0, 0]);
    assert_eq!(hidden.get_pixel(138, 109).0, [0, 0, 0, 0]);
    assert_eq!(hidden.get_pixel(30, 30).0, [255, 0, 0, 255]);
    assert!(hidden.get_pixel(90, 65).0[3] > 0 && hidden.get_pixel(90, 65).0[3] < 255);
}
