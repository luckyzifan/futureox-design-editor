use futureox_design_kernel::{
    Engine,
    export::{ExportBounds, RegionRequest, max_pixels, max_side, region_plan},
};
use serde_json::{Value, json};

fn request(x: f64, y: f64, width: f64, height: f64, scale: f64, profile: &str) -> RegionRequest {
    serde_json::from_value(
        json!({"pageId":"p", "bounds":{"x":x,"y":y,"width":width,"height":height},
        "scale":scale,"rasterProfile":profile}),
    )
    .unwrap()
}
fn document(mut nodes: Value, children: Value) -> Value {
    for node in nodes.as_object_mut().unwrap().values_mut() {
        let object = node.as_object_mut().unwrap();
        object.entry("width").or_insert(json!(24));
        object.entry("height").or_insert(json!(24));
        for list in ["fills", "effects"] {
            if let Some(items) = node.get_mut(list).and_then(Value::as_array_mut) {
                for item in items {
                    let object = item.as_object_mut().unwrap();
                    object.entry("color").or_insert(json!("#000000"));
                    if list == "fills" {
                        object.entry("kind").or_insert(json!("solid"));
                    }
                }
            }
        }
    }
    json!({"schemaVersion":3,"id":"export","name":"Export fixture", "pages":[{"id":"p","name":"Page","children":children,"background":"#ffffff"}],"nodes":nodes})
}
fn engine(doc: &Value) -> Engine {
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    engine
}
fn decoded(engine: &mut Engine, request: &RegionRequest) -> image::RgbaImage {
    image::load_from_memory(&engine.render_region_png(request).unwrap())
        .unwrap()
        .into_rgba8()
}
fn solid(width: f64, height: f64, x: f64, y: f64) -> Value {
    document(
        json!({"r":{"id":"r","kind":"rectangle","width":width,"height":height,
        "transform":[1,0,0,1,x,y],"fills":[{"kind":"solid","color":"#e03080"}]}}),
        json!(["r"]),
    )
}

#[test]
fn region_plan_preserves_fractional_origins_and_rounds_only_the_extent() {
    for scale in [1., 2., 3., 0.5, 1.25] {
        let b = ExportBounds {
            x: -12.375,
            y: 8.125,
            width: 24.25,
            height: 13.125,
        };
        let p = region_plan(b, scale).unwrap();
        assert_eq!(p.width, (b.width * scale).ceil() as u32);
        assert_eq!(p.height, (b.height * scale).ceil() as u32);
        assert_eq!(p.view.x, -b.x * scale);
        assert_eq!(p.view.y, -b.y * scale);
        assert_eq!(p.view.zoom, scale);
    }
    let p = region_plan(
        ExportBounds {
            x: -1.,
            y: 0.,
            width: 24.000000000000004,
            height: 1.,
        },
        1.,
    )
    .unwrap();
    assert_eq!(p.width, 24);
    assert_eq!(
        region_plan(
            ExportBounds {
                x: 0.,
                y: 0.,
                width: 24.000001,
                height: 1.
            },
            1.
        )
        .unwrap()
        .width,
        25
    );
}

#[test]
fn a_positive_subpixel_region_always_allocates_one_pixel() {
    let plan = region_plan(
        ExportBounds {
            x: -0.125,
            y: 0.25,
            width: 1e-14,
            height: 1e-14,
        },
        0.001,
    )
    .unwrap();
    assert_eq!((plan.width, plan.height), (1, 1));
}

#[test]
fn invalid_regions_fail_before_any_frame_allocation() {
    let b = ExportBounds {
        x: 0.,
        y: 0.,
        width: 24.,
        height: 24.,
    };
    for scale in [0., -1., f64::NAN, f64::INFINITY, 128.001, 0.0001] {
        assert!(region_plan(b, scale).is_err());
    }
    // The side and pixel ceilings scale with the trusted host memory budget,
    // so the exact allowance of the budget this process pinned is accepted,
    // and one pixel past either ceiling still fails before any frame
    // allocation on every host.
    let side = f64::from(max_side());
    assert!(region_plan(ExportBounds { width: side, ..b }, 1.).is_ok());
    let rows = (max_pixels() / u64::from(max_side())) as f64;
    assert!(
        region_plan(
            ExportBounds {
                width: side,
                height: rows,
                ..b
            },
            1.
        )
        .is_ok()
    );
    for bounds in [
        ExportBounds { width: 0., ..b },
        ExportBounds { height: -1., ..b },
        ExportBounds {
            x: f64::INFINITY,
            ..b
        },
        ExportBounds { x: 1e9 + 1., ..b },
        ExportBounds {
            width: f64::MAX,
            ..b
        },
        ExportBounds {
            width: side + 1.,
            ..b
        },
        ExportBounds {
            width: side,
            height: rows + 1.,
            ..b
        },
    ] {
        assert!(region_plan(bounds, 1.).is_err());
    }
}

#[test]
fn icon_and_phone_exports_are_exact_at_1x_2x_3x_without_page_padding() {
    for (width, height) in [(24., 24.), (390., 844.)] {
        let doc = solid(width, height, -17.25, 9.375);
        for profile in ["analytic", "figma", "figmaSubpixel"] {
            let mut engine = engine(&doc);
            for scale in [1., 2., 3.] {
                let image = decoded(
                    &mut engine,
                    &request(-17.25, 9.375, width, height, scale, profile),
                );
                assert_eq!(
                    image.dimensions(),
                    ((width * scale) as u32, (height * scale) as u32)
                );
                for (x, y) in [
                    (0, 0),
                    (image.width() - 1, 0),
                    (0, image.height() - 1),
                    (image.width() - 1, image.height() - 1),
                ] {
                    assert_eq!(
                        image.get_pixel(x, y).0,
                        [224, 48, 128, 255],
                        "{width} {height} {scale}x {profile}"
                    );
                }
            }
        }
    }
}

#[test]
fn fractional_shape_edges_remain_transparent_in_outward_rounded_pixels() {
    let mut engine = engine(&solid(4.25, 3.5, -2.375, -7.25));
    for scale in [1., 2., 3.] {
        let image = decoded(
            &mut engine,
            &request(-2.375, -7.25, 4.25, 3.5, scale, "analytic"),
        );
        let alpha = image.get_pixel(image.width() - 1, 0).0[3];
        assert!((i16::from(alpha) - (0.25 * scale * 255.).round() as i16).abs() <= 1);
        assert_eq!(image.get_pixel(0, 0).0, [224, 48, 128, 255]);
        assert!(image.get_pixel(image.width() - 1, image.height() - 1).0[3] < 255);
    }
}

#[test]
fn explicit_slice_crops_at_the_requested_origin_and_preserves_transparency() {
    let doc = document(
        json!({
            "red":{"id":"red","kind":"rectangle","width":3,"height":4,"transform":[1,0,0,1,-4.5,2.25],"fills":[{"color":"#ff0000"}]},
            "blue":{"id":"blue","kind":"rectangle","width":4,"height":4,"transform":[1,0,0,1,-0.5,2.25],"fills":[{"color":"#0000ff"}]}
        }),
        json!(["red", "blue"]),
    );
    for profile in ["analytic", "figma", "figmaSubpixel"] {
        for scale in [1., 2., 3.] {
            let image = decoded(
                &mut engine(&doc),
                &request(-4.5, 2.25, 4., 4., scale, profile),
            );
            assert_eq!(image.get_pixel(0, 0).0, [255, 0, 0, 255]);
            assert_eq!(image.get_pixel(image.width() - 1, 0).0, [0, 0, 0, 0]);
        }
    }
}

#[test]
fn adjacent_slices_on_one_sampling_grid_match_a_single_tiled_export() {
    let doc = document(
        json!({
            "bg":{"id":"bg","kind":"rectangle","width":640,"height":144,"transform":[1,0,0,1,-23.25,7.375],"fills":[{"kind":"linear","angle":18,"stops":[{"offset":0,"color":"#203060"},{"offset":1,"color":"#e06020"}]}]},
            "ellipse":{"id":"ellipse","kind":"ellipse","width":132.5,"height":117.25,"transform":[1,0,0,1,280.5,20.625],"fills":[{"color":"#80a0e0","opacity":0.5}],"effects":[{"kind":"blur","radius":2.25}]},
            "glass":{"id":"glass","kind":"rectangle","width":83.5,"height":69.25,"transform":[1,0,0,1,279.5,16.25],"effects":[{"kind":"glass","radius":1.25,"amount":0,"opacity":0}]}
        }),
        json!(["bg", "ellipse", "glass"]),
    );
    for profile in ["analytic", "figma", "figmaSubpixel"] {
        for scale in [1., 2., 3.] {
            let mut e = engine(&doc);
            let whole = decoded(&mut e, &request(-23.25, 7.375, 640., 144., scale, profile));
            for half in [0., 1.] {
                let part = decoded(
                    &mut e,
                    &request(-23.25 + 320. * half, 7.375, 320., 144., scale, profile),
                );
                let offset = (320. * half * scale) as u32;
                for y in 0..part.height() {
                    for x in 0..part.width() {
                        assert_eq!(
                            part.get_pixel(x, y),
                            whole.get_pixel(offset + x, y),
                            "{profile} {scale}x half {half} ({x},{y})"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn selected_subtrees_keep_world_transform_and_exclude_other_layers() {
    let doc = document(
        json!({
            "parent":{"id":"parent","kind":"group","transform":[2,0,0,2,-10.25,7.5],"opacity":0.1,"children":["r"]},
            "r":{"id":"r","kind":"rectangle","width":12,"height":12,"transform":[1,0,0,1,3.5,-2.25],"fills":[{"color":"#ff0000"}]},
            "other":{"id":"other","kind":"rectangle","width":24,"height":24,"transform":[1,0,0,1,-3.25,3],"fills":[{"color":"#0000ff"}]}
        }),
        json!(["parent", "other"]),
    );
    let mut e = engine(&doc);
    let mut req = request(-3.25, 3., 24., 24., 2., "analytic");
    let whole = e.render_region_png(&req).unwrap();
    req.node_ids = Some(vec!["r".into()]);
    let selected = decoded(&mut e, &req);
    assert!(selected.pixels().all(|p| p.0 == [255, 0, 0, 255]));
    req.node_ids = None;
    assert_eq!(
        e.render_region_png(&req).unwrap(),
        whole,
        "selection must not mutate the next export"
    );
}

#[test]
fn failed_selection_export_restores_the_document_and_rejects_invalid_ids() {
    let doc = solid(24., 24., -5.25, 1.5);
    let mut e = engine(&doc);
    let mut req = request(-5.25, 1.5, 24., 24., 1., "analytic");
    let original = e.render_region_png(&req).unwrap();
    for ids in [vec![], vec!["missing".into()]] {
        req.node_ids = Some(ids);
        assert!(e.render_region_png(&req).is_err());
    }
    req.node_ids = Some(vec!["r".into()]);
    req.color_output = Some(Default::default());
    // The 2026-11 dependency upgrade (moxcms/png stack) made an explicit
    // default color output succeed with an sRGB-tagged PNG instead of the
    // old "requires a color-managed document" rejection. The tag proves the
    // output still goes through the color-managed path.
    let managed_png = e.render_region_png(&req).unwrap();
    assert!(managed_png.windows(4).any(|w| w == b"sRGB"));
    req.color_output = None;
    req.node_ids = None;
    assert_eq!(e.render_region_png(&req).unwrap(), original);
}

#[test]
fn selected_parent_and_descendant_render_once_in_original_paint_order() {
    let doc = document(
        json!({
            "group":{"id":"group","kind":"group","children":["a","b"]},
            "a":{"id":"a","kind":"rectangle","width":24,"height":24,"opacity":0.5,"fills":[{"color":"#ff0000"}]},
            "b":{"id":"b","kind":"rectangle","width":24,"height":24,"opacity":0.5,"fills":[{"color":"#0000ff"}]}
        }),
        json!(["group"]),
    );
    let mut e = engine(&doc);
    let mut req = request(0., 0., 24., 24., 1., "analytic");
    let expected = e.render_region_png(&req).unwrap();
    for ids in [vec!["group", "a", "b"], vec!["b", "a"], vec!["b", "a", "a"]] {
        req.node_ids = Some(ids.into_iter().map(String::from).collect());
        assert_eq!(e.render_region_png(&req).unwrap(), expected);
    }
}

#[test]
fn managed_slice_uses_the_same_16_bit_color_encoder_at_all_mobile_scales() {
    let mut doc = solid(24., 24., -5.25, 1.5);
    doc["colorManagement"] =
        json!({"documentSpace":"display-p3","referenceWhiteNits":203,"peakLuminanceNits":1000});
    doc["nodes"]["r"]["fills"][0]["color"] = json!("color(display-p3 1 0.3 0.2 / 0.5)");
    for profile in ["figma", "figmaSubpixel"] {
        for scale in [1., 2., 3.] {
            let mut req = request(-5.25, 1.5, 24., 24., scale, profile);
            req.color_output = Some(
                serde_json::from_value(json!({"space":"display-p3","toneMap":"none"})).unwrap(),
            );
            let bytes = engine(&doc).render_region_png(&req).unwrap();
            let reader = png::Decoder::new(std::io::Cursor::new(&bytes))
                .read_info()
                .unwrap();
            assert_eq!(reader.info().bit_depth, png::BitDepth::Sixteen);
            assert!(reader.info().icc_profile.is_some());
            assert_eq!(
                (reader.info().width, reader.info().height),
                ((24. * scale) as u32, (24. * scale) as u32)
            );
        }
    }
}

#[test]
fn selected_nested_frame_keeps_its_clip_and_alpha_mask_at_mobile_scales() {
    let mut doc = document(
        json!({
            "parent": {"id":"parent","kind":"group","transform":[1,0,0,1,-10.5,2.75],"children":["frame"]},
            "frame": {"id":"frame","kind":"frame","width":8,"height":8,"transform":[1,0,0,1,7.25,0.25],"clip":true,"children":["mask","content"]},
            "mask": {"id":"mask","kind":"rectangle","width":4,"height":20,"transform":[1,0,0,1,2,-6],"mask":true,"opacity":0.5,"fills":[{"color":"#ffffff"}]},
            "content": {"id":"content","kind":"rectangle","width":30,"height":30,"transform":[1,0,0,1,-10,-10],"fills":[{"color":"#ff0000"}]},
            "other": {"id":"other","kind":"rectangle","width":30,"height":30,"transform":[1,0,0,1,-10,-10],"fills":[{"color":"#00ff00"}]}
        }),
        json!(["parent", "other"]),
    );
    for profile in ["analytic", "figma", "figmaSubpixel"] {
        for scale in [1., 2., 3.] {
            let mut request = request(-3.25, 3., 8., 8., scale, profile);
            request.node_ids = Some(vec!["frame".into()]);
            let image = decoded(&mut engine(&doc), &request);
            assert_eq!(image.get_pixel(0, 0).0, [0, 0, 0, 0]);
            assert_eq!(
                image.get_pixel((4. * scale) as u32, (4. * scale) as u32).0,
                [255, 0, 0, 128]
            );
            assert_eq!(
                image.get_pixel((7. * scale) as u32, (7. * scale) as u32).0,
                [0, 0, 0, 0]
            );
        }
    }
    // Hidden or foreign-page selections are errors, never a misleading empty file.
    doc["nodes"]["frame"]["visible"] = json!(false);
    let mut request = request(-3.25, 3., 8., 8., 1., "analytic");
    request.node_ids = Some(vec!["frame".into()]);
    assert!(engine(&doc).render_region_png(&request).is_err());
}

#[test]
fn distant_disjoint_shapes_cannot_change_a_slice_coverage_resolve() {
    let doc = document(
        json!({
            "a":{"id":"a","kind":"ellipse","width":20.25,"height":20.25,"transform":[1,0,0,1,10.125,10.125],"fills":[{"color":"#ff0000"}]},
            "b":{"id":"b","kind":"ellipse","width":20.25,"height":20.25,"transform":[1,0,0,1,350.125,10.125],"fills":[{"color":"#00ff00"}]}
        }),
        json!(["a", "b"]),
    );
    for profile in ["figma", "figmaSubpixel"] {
        for scale in [1., 2., 3.] {
            let mut e = engine(&doc);
            let whole = decoded(&mut e, &request(0., 0., 640., 144., scale, profile));
            for x in [0., 320.] {
                let part = decoded(&mut e, &request(x, 0., 320., 144., scale, profile));
                for row in 0..part.height() {
                    for col in 0..part.width() {
                        assert_eq!(
                            part.get_pixel(col, row),
                            whole.get_pixel((x * scale) as u32 + col, row),
                            "{profile} {scale}x at ({col},{row})"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn small_slices_keep_chained_backdrop_inputs_outside_their_viewport() {
    for (profile, count, radius, bg_x, bg_width, height, y) in [
        ("analytic", 5, 20., 320., 320., 1000., -500.),
        ("figmaSubpixel", 3, 10., 330., 10., 144., 0.),
    ] {
        let scales: &[f64] = if profile == "analytic" {
            &[1.]
        } else {
            &[1., 2., 3.]
        };
        for &scale in scales {
            // Keep device extents constant so every scale still exercises a
            // <=512-pixel slice. Growing the output instead would miss the
            // old small-image fast path at 2x/3x and inflate debug test cost.
            let mut nodes = json!({"bg":{"id":"bg","kind":"rectangle","width":bg_width/scale,"height":height/scale,
                "transform":[1,0,0,1,bg_x/scale,y/scale],"fills":[{"color":"#ff0000"}]}});
            let mut children = vec!["bg".to_string()];
            for i in 0..count {
                let id = format!("blur{i}");
                nodes[&id] = json!({"id":id,"kind":"rectangle","width":640./scale,"height":height/scale,
                    "transform":[1,0,0,1,0,y/scale],"effects":[{"kind":"background-blur","radius":radius/scale,"color":"#000000"}]});
                children.push(id);
            }
            let doc = document(nodes, json!(children));
            let mut e = engine(&doc);
            let whole = decoded(
                &mut e,
                &request(0., 0., 640. / scale, 64. / scale, scale, profile),
            );
            for x in [0., 320.] {
                let part = decoded(
                    &mut e,
                    &request(x / scale, 0., 320. / scale, 64. / scale, scale, profile),
                );
                for row in 0..part.height() {
                    for col in 0..part.width() {
                        assert_eq!(
                            part.get_pixel(col, row),
                            whole.get_pixel(x as u32 + col, row),
                            "{profile} {scale}x at ({col},{row})"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn profile_specific_limits_reject_before_rendering() {
    let mut e = engine(&solid(24., 24., 0., 0.));
    for request in [
        request(0., 0., 8193., 1., 1., "figma"),
        request(0., 0., 3000., 3000., 1., "figma"),
        request(0., 0., 1., 1., 65., "figma"),
    ] {
        assert!(e.render_region_png(&request).is_err());
    }
    let mut doc = solid(24., 24., 0., 0.);
    doc["colorManagement"] =
        json!({"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000});
    assert!(
        engine(&doc)
            .render_region_png(&request(0., 0., 3000., 3000., 1., "figmaSubpixel"))
            .is_err()
    );
}

fn legacy_transcode_png_16_to_8(bytes: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::IDENTITY);
    let mut reader = decoder.read_info().unwrap();
    let height = reader.info().height;
    let mut info = reader.info().clone();
    info.bit_depth = png::BitDepth::Eight;
    if info.srgb.is_some() {
        info.icc_profile = None;
    }
    let cicp = info.coding_independent_code_points.take();
    let mut output = Vec::new();
    let mut encoder = png::Encoder::with_info(&mut output, info).unwrap();
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().unwrap();
    if let Some(tag) = cicp {
        writer
            .write_chunk(
                png::chunk::ChunkType(*b"cICP"),
                &[
                    tag.color_primaries,
                    tag.transfer_function,
                    tag.matrix_coefficients,
                    u8::from(tag.is_video_full_range_image),
                ],
            )
            .unwrap();
    }
    let mut rows = writer.stream_writer().unwrap();
    for _ in 0..height {
        let row = reader.next_row().unwrap().unwrap();
        let converted: Vec<u8> = row
            .data()
            .chunks_exact(2)
            .map(|pair| {
                ((u32::from(u16::from_be_bytes([pair[0], pair[1]])) * 255 + 32767) / 65535) as u8
            })
            .collect();
        rows.write_all(&converted).unwrap();
    }
    rows.finish().unwrap();
    writer.finish().unwrap();
    output
}

#[test]
fn managed_eight_bit_png_is_byte_identical_to_legacy_transcode() {
    for (space, fill) in [
        ("srgb", "color(srgb 1 0.4 0.2 / 0.75)"),
        ("display-p3", "color(display-p3 1 0.3 0.2 / 0.5)"),
    ] {
        let mut doc = solid(24., 24., -5.25, 1.5);
        doc["colorManagement"] =
            json!({"documentSpace":space,"referenceWhiteNits":203,"peakLuminanceNits":1000});
        doc["nodes"]["r"]["fills"][0]["color"] = json!(fill);
        let mut e = engine(&doc);
        let mut direct_request = json!({
            "pageId":"p","bounds":{"x":-5.25,"y":1.5,"width":24,"height":24},
            "scale":2.0,"rasterProfile":"figma","bitDepth":8
        });
        let direct = e
            .render_region_png_json(&direct_request.to_string())
            .unwrap();
        direct_request["bitDepth"] = json!(16);
        let wide = e
            .render_region_png_json(&direct_request.to_string())
            .unwrap();
        assert_eq!(
            direct,
            legacy_transcode_png_16_to_8(&wide),
            "managed 8-bit export drifted for {space}"
        );
    }
}

#[test]
fn multi_page_pdf_book_streams_each_page_content_once_with_valid_xref() {
    use futureox_design_kernel::pdf_export::{PdfBookPageSpec, encode_pdf_vector_pages};
    use futureox_design_kernel::scene::Document;
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 1, "id": "book", "name": "book",
        "pages": [{"id": "p", "name": "page", "children": ["a", "b"], "background": "#ffffff"}],
        "nodes": {
            "a": {"id": "a", "kind": "rectangle", "width": 20.0, "height": 10.0,
                  "fills": [{"kind": "solid", "color": "#ff0000"}]},
            "b": {"id": "b", "kind": "rectangle", "width": 20.0, "height": 10.0,
                  "transform": [1.0, 0.0, 0.0, 1.0, 30.0, 0.0],
                  "fills": [{"kind": "solid", "color": "#0000ff"}]}
        }
    }))
    .unwrap();
    let spec = |width: f64, background: Option<&str>| PdfBookPageSpec {
        page_id: "p".into(),
        node_ids: Vec::new(),
        origin_x: 0.0,
        origin_y: 0.0,
        width,
        height: 20.0,
        background: background.map(str::to_owned),
        raster_png_data_uri: None,
        world_to_page: None,
        title: None,
        comments: Vec::new(),
    };
    let pdf =
        encode_pdf_vector_pages(&doc, &[spec(50.0, None), spec(80.0, Some("#000000"))]).unwrap();
    assert!(pdf.starts_with(b"%PDF-1.7"));
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Kids [3 0 R 5 0 R] /Count 2"));
    assert!(text.contains("/Contents 4 0 R"));
    assert!(text.contains("/Contents 6 0 R"));
    assert!(text.contains("/MediaBox [0 0 50 20]"));
    assert!(text.contains("/MediaBox [0 0 80 20]"));
    assert_eq!(text.matches("/Type /Page ").count(), 2, "two page objects");
    let marker = b"startxref\n";
    let at = pdf
        .windows(marker.len())
        .rposition(|window| window == marker)
        .unwrap()
        + marker.len();
    let newline = pdf[at..].iter().position(|b| *b == b'\n').unwrap();
    let xref: usize = std::str::from_utf8(&pdf[at..at + newline])
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(&pdf[xref..xref + 5], b"xref\n");
    let mut lines = pdf[xref..].split(|b| *b == b'\n');
    lines.next();
    let header = std::str::from_utf8(lines.next().unwrap()).unwrap();
    let entries: usize = header.split_whitespace().nth(1).unwrap().parse().unwrap();
    lines.next();
    for (index, line) in lines.take(entries - 1).enumerate() {
        let offset: usize = std::str::from_utf8(&line[..10]).unwrap().parse().unwrap();
        let object = format!("{} 0 obj", index + 1);
        assert!(pdf[offset..].starts_with(object.as_bytes()), "{object}");
    }
}

#[test]
fn transparent_page_export_transcodes_png_webp_and_pdf_without_parsing_background_as_a_verb() {
    let doc = json!({
        "schemaVersion": 3, "id": "transparent", "name": "Transparent",
        "pages": [{"id": "p", "name": "Page", "children": ["r"], "background": "#f2f2f2"}],
        "nodes": {
            "r": {"id": "r", "kind": "rectangle", "width": 30, "height": 20,
                  "transform": [1, 0, 0, 1, 20, 15],
                  "fills": [{"kind": "solid", "color": "#ff0000"}]}
        }
    });
    let mut engine = engine(&doc);
    let opaque = json!({
        "pageId": "p",
        "bounds": {"x": 0, "y": 0, "width": 80, "height": 60},
        "scale": 1.0,
        "includePageBackground": true
    });
    let opaque_img =
        image::load_from_memory(&engine.render_region_png_json(&opaque.to_string()).unwrap())
            .unwrap()
            .into_rgba8();
    assert_eq!(opaque_img.get_pixel(0, 0).0, [242, 242, 242, 255]);
    assert_eq!(opaque_img.get_pixel(30, 20).0, [255, 0, 0, 255]);

    // Transparent export omits the valid authored page background instead of
    // replacing it with a non-color token that document validation rejects.
    let transparent = json!({
        "pageId": "p",
        "bounds": {"x": 0, "y": 0, "width": 80, "height": 60},
        "scale": 1.0
    });
    let png = engine
        .render_region_png_json(&transparent.to_string())
        .unwrap();
    let png_img = image::load_from_memory(&png).unwrap().into_rgba8();
    assert_eq!(png_img.get_pixel(0, 0).0, [0, 0, 0, 0]);
    assert_eq!(png_img.get_pixel(30, 20).0, [255, 0, 0, 255]);

    let webp = futureox_design_kernel::export_formats::transcode(&png, "webp", 1.).unwrap();
    assert_eq!(&webp[..4], b"RIFF");
    assert_eq!(&webp[8..12], b"WEBP");
    let webp_img = image::load_from_memory(&webp).unwrap().to_rgba8();
    assert_eq!(webp_img.get_pixel(0, 0).0[3], 0);
    assert_eq!(webp_img.get_pixel(30, 20).0, [255, 0, 0, 255]);

    let pdf = futureox_design_kernel::export_formats::transcode(&png, "pdf", 1.).unwrap();
    assert!(pdf.starts_with(b"%PDF-1.4"));
    let pdf_text = String::from_utf8_lossy(&pdf);
    assert!(
        pdf_text.contains("/SMask 6 0 R"),
        "raster PDF lost alpha mask"
    );
    assert!(pdf_text.contains("/MediaBox [0 0 80 60]"));
}
