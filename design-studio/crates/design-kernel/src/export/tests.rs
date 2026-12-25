use super::*;
use serde_json::json;

#[test]
fn reduced_sketch_group_preserves_its_rectangle_edge_in_a_crop() {
    let mut doc = json!({
        "schemaVersion":19,"id":"d","name":"Reduced rectangle",
        "pages":[{"id":"p","name":"Page","children":["group"],"background":"#ffffff"}],
        "nodes":{
            "group":{"id":"group","kind":"group","width":321,"height":60,"children":["rect"]},
            "rect":{"id":"rect","kind":"rectangle","width":321,"height":60,
                "fills":[{"kind":"solid","color":"#d8d8d8"}]}
        },
        "designSystem":{"sketchContainers":{"nodeMetadata":{
            "group":{"bindings":{"sketchSourceGroup":"true"},"styleRefs":{}}
        }}}
    });
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let png = |engine: &mut Engine, x, width| {
        let bytes = engine
            .render_region_png(&RegionRequest {
                page_id: "p".into(),
                scale: 0.2,
                node_ids: Some(vec!["group".into()]),
                bounds: ExportBounds {
                    x,
                    y: 0.,
                    width,
                    height: 60.,
                },
                color_output: None,
                raster_profile: Some(RasterProfile::Analytic),
            })
            .unwrap();
        image::load_from_memory(&bytes).unwrap().into_rgba8()
    };
    let full = png(&mut engine, 0., 325.);
    assert_eq!(full.get_pixel(63, 5)[3], 255);
    // The last column covers one fifth of a destination pixel at 0.2×.
    assert_eq!(full.get_pixel(64, 5)[3], 20);
    assert_eq!(
        png(&mut engine, 320., 5.),
        image::imageops::crop_imm(&full, 64, 0, 1, 12).to_image()
    );

    doc["designSystem"]["sketchContainers"]["nodeMetadata"] = json!({});
    engine.load_document(&doc.to_string()).unwrap();
    assert_eq!(png(&mut engine, 0., 325.).get_pixel(64, 5)[3], 51);
}

#[test]
fn native_sketch_gaussian_cutoff_is_in_authored_points() {
    let mut source = json!({
        "schemaVersion":19,"id":"d","name":"Native small Gaussian",
        "pages":[{"id":"p","name":"Page","children":["ink"],"background":"#ffffff"}],
        "nodes":{"ink":{"id":"ink","kind":"rectangle","width":8,"height":8,
            "transform":[1,0,0,1,4.25,4.375],
            "fills":[{"kind":"solid","color":"#ffffff"}],
            "effects":[{"kind":"gaussian-blur","radius":0,"color":"#000000"}]}},
        "designSystem":{"sketchContainers":{"nodeMetadata":{
            "ink":{"bindings":{"sketchSourceBlur":"{}"},"styleRefs":{}}
        }}}
    });
    let png = |document: &serde_json::Value, scale, profile| {
        let mut e = Engine::new();
        e.load_document(&document.to_string()).unwrap();
        e.render_region_png(&RegionRequest {
            page_id: "p".into(),
            scale,
            node_ids: None,
            color_output: None,
            raster_profile: Some(profile),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 16.,
                height: 16.,
            },
        })
        .unwrap()
    };
    for (scale, profile) in [
        (1., RasterProfile::Analytic),
        (4., RasterProfile::Analytic),
        (2., RasterProfile::Figma),
    ] {
        source["nodes"]["ink"]["effects"][0]["radius"] = json!(0.);
        let sharp = png(&source, scale, profile);
        source["nodes"]["ink"]["effects"][0]["radius"] = json!(0.4999999);
        assert_eq!(png(&source, scale, profile), sharp, "scale {scale}");
        source["nodes"]["ink"]["effects"][0]["radius"] = json!(0.5);
        assert_ne!(png(&source, scale, profile), sharp, "scale {scale}");
    }
    source["nodes"]["ink"]["effects"][0]["radius"] = json!(0.4999999);
    let marked = png(&source, 2., RasterProfile::Analytic);
    source["designSystem"]["sketchContainers"]["nodeMetadata"] = json!({});
    assert_ne!(png(&source, 2., RasterProfile::Analytic), marked);
}

#[test]
fn figma_flush_vector_blur_preserves_partial_backing_at_a_png_edge() {
    let doc = json!({
        "schemaVersion":19,"id":"d","name":"Flush backdrop",
        "pages":[{"id":"p","name":"Page","children":["frame"],"background":"#ffffff"}],
        "nodes":{
            "frame":{"id":"frame","kind":"frame","width":64,"height":48,"children":["stripe","lens"],
                "fills":[{"kind":"solid","color":"#242424"}]},
            "stripe":{"id":"stripe","kind":"rectangle","width":12,"height":48,"transform":[1,0,0,1,24,0],
                "fills":[{"kind":"solid","color":"#dddddd"}]},
            "lens":{"id":"lens","kind":"vector","width":64,"height":48,
                "vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[0,8]},
                    {"cubic":[0,3,3,0,8,0]},{"line":[56,0]},{"cubic":[61,0,64,3,64,8]},
                    {"line":[64,40]},{"cubic":[64,45,61,48,56,48]},{"line":[8,48]},
                    {"cubic":[3,48,0,45,0,40]},"close"]},
                "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
                "effects":[{"kind":"background-blur","radius":4,"color":"#000000"}]}
        }
    });
    for radius in [4, 12] {
        let mut doc = doc.clone();
        doc["nodes"]["lens"]["effects"][0]["radius"] = json!(radius);
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let export = |engine: &mut Engine, x, y, width, height, scale| {
            let data = engine
                .render_region_png(&RegionRequest {
                    page_id: "p".into(),
                    scale,
                    node_ids: None,
                    color_output: None,
                    bounds: ExportBounds {
                        x,
                        y,
                        width,
                        height,
                    },
                    raster_profile: Some(RasterProfile::Figma),
                })
                .unwrap();
            image::load_from_memory(&data).unwrap().into_rgba8()
        };
        for scale in [1, 2] {
            let frame = export(&mut engine, 0., 0., 64., 48., f64::from(scale));
            assert_eq!(frame.get_pixel(32 * scale, 24 * scale)[3], 255);
            let right_alpha = frame.get_pixel(64 * scale - 1, 24 * scale)[3];
            assert!(right_alpha < if scale == 1 { 253 } else { 255 });
            assert!(frame.get_pixel(32 * scale, 48 * scale - 1)[3] < 255);
            for (x, y, w, h) in [(48, 0, 16, 48), (25, 28, 39, 20)] {
                let crop = export(
                    &mut engine,
                    f64::from(x),
                    f64::from(y),
                    f64::from(w),
                    f64::from(h),
                    f64::from(scale),
                );
                assert_eq!(
                    crop,
                    image::imageops::crop_imm(&frame, x * scale, y * scale, w * scale, h * scale)
                        .to_image()
                );
            }
        }
        // An extended frame provides opaque backing beyond both lens edges.
        doc["nodes"]["frame"]["width"] = json!(72);
        doc["nodes"]["frame"]["height"] = json!(56);
        engine.load_document(&doc.to_string()).unwrap();
        let inset = export(&mut engine, 0., 0., 64., 48., 1.);
        assert_eq!(inset.get_pixel(63, 24)[3], 255);
        assert_eq!(inset.get_pixel(32, 47)[3], 255);
    }
}

#[test]
fn figma_profile_keeps_flush_frame_edge_alpha() {
    // Clamping replaces every outside tap with the opaque edge, so byte
    // quantization stays at 255. Counting those taps as transparent drops
    // the edge far below the official 242/249. Neither is this sample.
    let mut field = crate::blend::Surface::new(crate::math::Rect::new(0, 0, 16, 1)).unwrap();
    field.pixels.fill(crate::blend::Pixel::rgba(
        36. / 255.,
        36. / 255.,
        36. / 255.,
        1.,
    ));
    let edge_alpha = |radius, clamp| {
        let blurred = crate::effects::portable_tent_blur_edge(&field, radius, clamp).unwrap();
        (blurred.pixels[15].0[3] * 255.).round() as u8
    };
    for radius in [4., 8., 12., 24.] {
        assert_eq!(edge_alpha(radius, true), 255, "clamped radius {radius}");
        assert!(edge_alpha(radius, false) < 80, "unclamped radius {radius}");
    }

    // 548×409 #242424 frame, same-size rounded vector, 10% white fill, and
    // one light bar. Official 1× alpha at (547, 62) is 242 and 249. The
    // Figma profile used to return 255 there because only PNG export read
    // the outside capture tap. The bar's horizontal row stays opaque and
    // is independent of that edge.
    let rounded = |w: f64, h: f64| {
        let (r, k) = (8., 3.);
        json!({"fillRule":"nonzero","fill":[
            {"move":[0., r]}, {"cubic":[0., r - k, k, 0., r, 0.]}, {"line":[w - r, 0.]},
            {"cubic":[w - k, 0., w, k, w, r]}, {"line":[w, h - r]},
            {"cubic":[w, h - k, w - k, h, w - r, h]}, {"line":[r, h]},
            {"cubic":[k, h, 0., h - k, 0., h - r]}, "close"
        ]})
    };
    for (blur, alpha) in [(4, 242u8), (12, 249u8)] {
        let doc = json!({
            "schemaVersion":19,"id":"d","name":"Flush edge",
            "pages":[{"id":"p","name":"Page","children":["frame"],"background":"#ffffff"}],
            "nodes":{
                "frame":{"id":"frame","kind":"frame","width":548,"height":409,"children":["stripe","lens"],
                    "fills":[{"kind":"solid","color":"#242424"}]},
                "stripe":{"id":"stripe","kind":"rectangle","width":12,"height":409,"transform":[1,0,0,1,24,0],
                    "fills":[{"kind":"solid","color":"#dddddd"}]},
                "lens":{"id":"lens","kind":"vector","width":548,"height":409,"vectorGeometry":rounded(548., 409.),
                    "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
                    "effects":[{"kind":"background-blur","radius":blur,"color":"#000000"}]}
            }
        });
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options = engine
            .parse_options(json!({"pageId":"p","width":548,"height":409,
            "view":{"x":0,"y":0,"zoom":1},"transparent":true,"rasterProfile":"figma"}))
            .unwrap();
        let rendered = engine.render(&options).unwrap();
        let png = image::load_from_memory(
            &engine
                .render_region_png(&RegionRequest {
                    page_id: "p".into(),
                    scale: 1.,
                    node_ids: None,
                    color_output: None,
                    bounds: ExportBounds {
                        x: 0.,
                        y: 0.,
                        width: 548.,
                        height: 409.,
                    },
                    raster_profile: Some(RasterProfile::Figma),
                })
                .unwrap(),
        )
        .unwrap()
        .into_rgba8();
        assert_eq!(
            png.as_raw(),
            &rendered,
            "radius {blur} profile render matches its PNG"
        );
        assert!(
            png.pixels().all(|pixel| pixel[3] >= alpha),
            "radius {blur} alpha floor {alpha}"
        );
        assert_eq!(png.get_pixel(547, 62)[3], alpha, "radius {blur}");
        assert_eq!(
            png.get_pixel(80, 62)[3],
            255,
            "radius {blur} interior of the brightness row"
        );
        assert!(
            png.get_pixel(30, 62)[0] > png.get_pixel(80, 62)[0],
            "radius {blur} light bar"
        );
    }
}

#[test]
fn rotated_sketch_backdrop_clamps_capture_and_replaces_revealed_alpha() {
    let doc = json!({
        "schemaVersion":19,"id":"d","name":"Rotated Sketch capture",
        "pages":[{"id":"p","name":"Page","children":["frame"],"background":"#ffffff"}],
        "nodes":{
            "frame":{"id":"frame","kind":"frame","width":192,"height":144,"clip":true,
                "children":["back","lens"]},
            "back":{"id":"back","kind":"rectangle","width":192,"height":144,
                "fills":[{"kind":"solid","color":"#2985db"}]},
            "lens":{"id":"lens","kind":"rectangle","width":160,"height":120,
                "transform":[0.981627183447664,-0.1908089953765448,0.1908089953765448,
                    0.981627183447664,6.021285601594197,28.36708862326374],
                "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
                "effects":[{"kind":"background-blur","radius":12,"color":"#000000","sketch_backdrop":true,
                    "gradientBlur":{"start":[80,60],"end":[80,120],"startCount":1,"endCount":1,
                        "sketch":{"shape":"radial","ellipse":0.6,"stops":[
                            {"offset":0,"strength":0},{"offset":0.35,"strength":1},
                            {"offset":0.7,"strength":0.05},{"offset":1,"strength":0.6}]}}}]}
        }
    });
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    for scale in [1, 2] {
        let mut render = |x, width, height| {
            let png = engine
                .render_region_png(&RegionRequest {
                    page_id: "p".into(),
                    bounds: ExportBounds {
                        x,
                        y: 0.,
                        width,
                        height,
                    },
                    scale: scale as f64,
                    node_ids: None,
                    raster_profile: Some(RasterProfile::Analytic),
                    color_output: None,
                })
                .unwrap();
            image::load_from_memory(&png).unwrap().into_rgba8()
        };
        let full = render(0., 192., 144.);
        assert_eq!(
            full.get_pixel(113 * scale, 12 * scale)[3],
            255,
            "no artificial alpha on the rotated side"
        );
        assert!(
            full.get_pixel(161 * scale, 0)[3] < 230,
            "the lens samples past the artboard"
        );
        assert_eq!(
            full.get_pixel(170 * scale, 0).0,
            [41, 133, 219, 255],
            "untouched backdrop outside the lens"
        );
        let crop = render(144., 48., 32.);
        assert_eq!(
            crop,
            image::imageops::crop_imm(&full, 144 * scale, 0, 48 * scale, 32 * scale).to_image()
        );
    }

    // Sketch 2026.3.1 preserves the board's own color under the optical
    // edge. A board with no fill retains the revealed alpha tested above.
    for color in ["#ffffff", "#ff0000"] {
        let mut filled = doc.clone();
        filled["nodes"]["frame"]["fills"] = json!([{"kind":"solid","color":color}]);
        let mut colored = Engine::new();
        colored.load_document(&filled.to_string()).unwrap();
        for scale in [1u32, 2] {
            let request = RegionRequest {
                page_id: "p".into(),
                bounds: ExportBounds {
                    x: 0.,
                    y: 0.,
                    width: 192.,
                    height: 144.,
                },
                scale: f64::from(scale),
                node_ids: None,
                raster_profile: Some(RasterProfile::Analytic),
                color_output: None,
            };
            let original = image::load_from_memory(&engine.render_region_png(&request).unwrap())
                .unwrap()
                .into_rgba8();
            let result = image::load_from_memory(&colored.render_region_png(&request).unwrap())
                .unwrap()
                .into_rgba8();
            let point = original.get_pixel(161 * scale, 0).0;
            let actual = result.get_pixel(161 * scale, 0).0;
            assert_eq!(actual[3], 255);
            for c in 0..3 {
                let base = if color == "#ffffff" || c == 0 { 255 } else { 0 };
                let expected = (u32::from(point[c]) * u32::from(point[3])
                    + base * (255 - u32::from(point[3]))
                    + 127)
                    / 255;
                assert!(
                    actual[c].abs_diff(expected as u8) <= 2,
                    "{color} {scale}x: {point:?} -> {actual:?}"
                );
            }
        }
    }

    let mut doc = doc;
    let effect = &mut doc["nodes"]["lens"]["effects"][0];
    effect["radius"] = json!(0);
    effect["colorControls"] = json!({
        "space":"srgb","brightness":0,"contrast":1,"saturation":0.4,"hue":0
    });
    engine.load_document(&doc.to_string()).unwrap();
    for scale in [1, 2] {
        let mut render = |x, y, width, height| {
            let png = engine
                .render_region_png(&RegionRequest {
                    page_id: "p".into(),
                    bounds: ExportBounds {
                        x,
                        y,
                        width,
                        height,
                    },
                    scale: f64::from(scale),
                    node_ids: None,
                    raster_profile: Some(RasterProfile::Analytic),
                    color_output: None,
                })
                .unwrap();
            image::load_from_memory(&png).unwrap().into_rgba8()
        };
        let full = render(0., 0., 192., 144.);
        assert!(full.get_pixel(32 * scale, 144 * scale - 1)[3] < 255);
        let crop = render(17., 120., 150., 24.);
        // At 2x the crop crosses the full export's 256-row tile boundary.
        assert_eq!(
            crop,
            image::imageops::crop_imm(&full, 17 * scale, 120 * scale, 150 * scale, 24 * scale)
                .to_image()
        );
    }
}

#[test]
fn progressive_backdrop_filters_background_before_paint_and_preserves_fd() {
    let scene = json!({
        "schemaVersion":19,"id":"d","name":"Progressive backdrop","rasterProfile":"figma",
        "pages":[{"id":"p","name":"Page","children":["left","stripe","lens","foreground"],"background":"#ffffff"}],
        "nodes":{
            "left":{"id":"left","kind":"rectangle","width":96,"height":64,"fills":[{"kind":"solid","color":"#db286c"}]},
            "stripe":{"id":"stripe","kind":"rectangle","width":44,"height":64,"transform":[1,0,0,1,52,0],
                "fills":[{"kind":"solid","color":"#236ac4"}]},
            "lens":{"id":"lens","kind":"rectangle","width":72,"height":48,"transform":[1,0,0,1,12,8],
                "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
                "effects":[{"kind":"background-blur","radius":4,"color":"#000000",
                    "gradientBlur":{"start":[24,24],"end":[40,24],"startCount":0,"endCount":4,"smooth":true}}]},
            "foreground":{"id":"foreground","kind":"rectangle","width":6,"height":8,"transform":[1,0,0,1,62,28],
                "fills":[{"kind":"solid","color":"#22bb44"}]}
        }
    });
    let request = RegionRequest {
        page_id: "p".into(),
        bounds: ExportBounds {
            x: 0.,
            y: 0.,
            width: 96.,
            height: 64.,
        },
        scale: 1.,
        node_ids: None,
        raster_profile: None,
        color_output: None,
    };
    let bytes = crate::binfmt::encode_value(&scene).unwrap();
    assert_eq!(crate::binfmt::decode_value(&bytes).unwrap(), scene);
    let render = |document: &serde_json::Value| {
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        image::load_from_memory(&engine.render_region_png(&request).unwrap())
            .unwrap()
            .into_rgba8()
    };
    let actual = render(&scene);
    let mut plain = scene.clone();
    plain["nodes"]["lens"]["effects"] = json!([]);
    let sharp = render(&plain);
    assert_eq!(actual.get_pixel(24, 32), sharp.get_pixel(24, 32));
    assert_ne!(actual.get_pixel(54, 32), sharp.get_pixel(54, 32));
    assert_eq!(actual.get_pixel(64, 32), sharp.get_pixel(64, 32));
    let mut mixed = scene.clone();
    mixed["nodes"]["foreground"]["effects"] = json!([{
        "kind":"zoom-blur","radius":0,"color":"#000000","zoomBlur":{"amount":4,"center":[0.5,0.5]}
    }]);
    let actual_mixed = render(&mixed);
    let mut engine = Engine::new();
    engine.load_document(&mixed.to_string()).unwrap();
    let options = engine
        .parse_options(json!({"pageId":"p","width":96,"height":64,
        "view":{"x":0,"y":0,"zoom":1},"transparent":true}))
        .unwrap();
    let reference = render_tiles(
        &mut engine,
        &options,
        96,
        64,
        true,
        crate::color::ColorSpace::Srgb,
    )
    .unwrap();
    assert_eq!(
        actual_mixed,
        image::load_from_memory(&reference).unwrap().into_rgba8()
    );
    let mut desaturated = scene;
    desaturated["nodes"]["lens"]["effects"][0]["colorControls"] = json!({
        "space":"srgb","brightness":0,"contrast":1,"saturation":0,"hue":0
    });
    assert_ne!(
        render(&desaturated).get_pixel(54, 32),
        actual.get_pixel(54, 32)
    );
}

#[test]
fn progressive_background_blur_matches_its_png_and_stays_inside_shape_and_clip() {
    let mut nodes = serde_json::Map::new();
    let mut stripe_ids = Vec::new();
    for index in 0..10 {
        let id = format!("stripe{index}");
        stripe_ids.push(id.clone());
        let color = if index % 2 == 0 { "#111111" } else { "#eeeeee" };
        nodes.insert(id.clone(), json!({
            "id": id, "kind": "rectangle", "width": 8, "height": 48, "transform": [1,0,0,1,index * 8,0],
            "fills": [{"kind":"solid","color":color}]
        }));
    }
    stripe_ids.push("lens".into());
    nodes.insert("frame".into(), json!({
        "id":"frame","kind":"frame","width":80,"height":48,"clip":true,"transform":[1,0,0,1,8,8],
        "children": stripe_ids
    }));
    let children = vec!["frame".to_string(), "ink".to_string()];
    nodes.insert("lens".into(), json!({
        "id":"lens","kind":"rectangle","width":64,"height":32,"transform":[1,0,0,1,0,8],
        "radii":[8,8,8,8],
        "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
        "effects":[{"kind":"background-blur","radius":1,"color":"#000000",
            "gradientBlur":{"start":[0,16],"end":[64,16],"startCount":0,"endCount":8,"smooth":true}}]
    }));
    nodes.insert(
        "ink".into(),
        json!({
            "id":"ink","kind":"rectangle","width":6,"height":8,"transform":[1,0,0,1,70,36],
            "fills":[{"kind":"solid","color":"#00aa00"}]
        }),
    );
    let scene = json!({
        "schemaVersion":19,"id":"d","name":"Progressive backdrop edges","rasterProfile":"figma",
        "pages":[{"id":"p","name":"Page","children":children,"background":"#ffffff"}],
        "nodes": nodes
    });
    let request = RegionRequest {
        page_id: "p".into(),
        bounds: ExportBounds {
            x: 0.,
            y: 0.,
            width: 96.,
            height: 64.,
        },
        scale: 1.,
        node_ids: None,
        raster_profile: None,
        color_output: None,
    };
    let mut engine = Engine::new();
    engine.load_document(&scene.to_string()).unwrap();
    let png = image::load_from_memory(&engine.render_region_png(&request).unwrap())
        .unwrap()
        .into_rgba8();
    let options = engine
        .parse_options(json!({"pageId":"p","width":96,"height":64,
        "view":{"x":0,"y":0,"zoom":1},"transparent":true}))
        .unwrap();
    let tiled = image::load_from_memory(
        &render_tiles(
            &mut engine,
            &options,
            96,
            64,
            true,
            crate::color::ColorSpace::Srgb,
        )
        .unwrap(),
    )
    .unwrap()
    .into_rgba8();
    assert_eq!(png, tiled);
    let again = image::load_from_memory(&engine.render_region_png(&request).unwrap())
        .unwrap()
        .into_rgba8();
    assert_eq!(png, again);
    let contrast =
        |x: u32| (png.get_pixel(x, 32)[0] as i16 - png.get_pixel(x + 4, 32)[0] as i16).abs();
    assert!(
        contrast(20) > contrast(60),
        "start {} end {}",
        contrast(20),
        contrast(60)
    );
    assert_eq!(png.get_pixel(72, 40)[1], 170);
    let mut sharp = scene.clone();
    sharp["nodes"]["lens"]["effects"] = json!([]);
    let mut sharp_engine = Engine::new();
    sharp_engine.load_document(&sharp.to_string()).unwrap();
    let sharp = image::load_from_memory(&sharp_engine.render_region_png(&request).unwrap())
        .unwrap()
        .into_rgba8();
    assert_eq!(
        png.get_pixel(72, 40),
        sharp.get_pixel(72, 40),
        "opaque foreground stacks above the blur"
    );
    assert_eq!(
        png.get_pixel(4, 32),
        sharp.get_pixel(4, 32),
        "clipped progressive blur does not paint outside the frame"
    );
    assert_ne!(png.get_pixel(24, 32), sharp.get_pixel(24, 32));

    let angle = 40_f64.to_radians();
    let (cos, sin) = (angle.cos(), angle.sin());
    let (w, h) = (40_f64, 24_f64);
    let (tx, ty) = (
        32. - cos * w / 2. + sin * h / 2.,
        32. - sin * w / 2. - cos * h / 2.,
    );
    let mut turned = json!({
        "schemaVersion":19,"id":"d","name":"Rotated progressive lens","rasterProfile":"figma",
        "pages":[{"id":"p","name":"Page","children":["stripe","lens"],"background":"#ffffff"}],
        "nodes":{
            "stripe":{"id":"stripe","kind":"rectangle","width":64,"height":64,"fills":[{"kind":"solid","color":"#2244aa"}]},
            "lens":{"id":"lens","kind":"rectangle","width":40,"height":24,"radii":[6,6,6,6],
                "transform":[cos, sin, -sin, cos, tx, ty],
                "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
                "effects":[{"kind":"background-blur","radius":1,"color":"#000000",
                    "gradientBlur":{"start":[0,12],"end":[40,12],"startCount":0,"endCount":6,"smooth":true}}]}
        }
    });
    let mut mask = turned.clone();
    mask["nodes"]["lens"]["effects"] = json!([]);
    mask["nodes"]["lens"]["fills"] = json!([{"kind":"solid","color":"#ffffff","opacity":1}]);
    let small = RegionRequest {
        page_id: "p".into(),
        bounds: ExportBounds {
            x: 0.,
            y: 0.,
            width: 64.,
            height: 64.,
        },
        scale: 1.,
        node_ids: None,
        raster_profile: None,
        color_output: None,
    };
    let decode = |document: &serde_json::Value| {
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        image::load_from_memory(&engine.render_region_png(&small).unwrap())
            .unwrap()
            .into_rgba8()
    };
    let blurred = decode(&turned);
    let covered = decode(&mask);
    turned["nodes"]["lens"]["effects"] = json!([]);
    turned["nodes"]["lens"]["fills"] = json!([]);
    let bare = decode(&turned);
    let mut saw_outside = false;
    let mut leaked = false;
    let mut inside = false;
    for y in 0..64u32 {
        for x in 0..64u32 {
            if covered.get_pixel(x, y) == bare.get_pixel(x, y) {
                saw_outside = true;
                leaked |= blurred.get_pixel(x, y) != bare.get_pixel(x, y);
            } else {
                inside |= blurred.get_pixel(x, y) != bare.get_pixel(x, y);
            }
        }
    }
    assert!(
        saw_outside && inside,
        "the rotated rounded lens has pixels both inside and outside its shape"
    );
    assert!(
        !leaked,
        "the rotated lens does not filter pixels outside its rounded shape"
    );
}

#[test]
fn overlapping_blur_support_exports_with_bounded_surfaces() {
    let lens = |id, y, radius| {
        json!({
            "id": id, "kind": "rectangle", "width": 192, "height": 104,
            "transform": [1,0,0,1,257,y], "radii": [16,16,16,16],
            "fills": [{"kind":"solid", "color":"#ffffff", "opacity":0.1}],
            "effects": [{"kind":"glass", "radius":radius, "color":"#172033", "opacity":0.5, "amount":14,
                "glass":{"depth":8, "refraction":0.5, "dispersion":0.3, "lightAngle":45, "lightIntensity":0.5}}]
        })
    };
    let document = json!({
        "schemaVersion":19, "id":"d", "name":"Effect overlap", "rasterProfile":"figma",
        "pages":[{"id":"p","name":"Page","children":["frame"],"background":"#ffffff"}],
        "nodes":{
            "frame":{"id":"frame","kind":"frame","width":480,"height":320,"clip":true,
                "children":["glass1","blur","glass2"],"fills":[{"kind":"solid","color":"#151f32"}]},
            "glass1":lens("glass1",34,8),
            "blur":{"id":"blur","kind":"rectangle","width":192,"height":104,"transform":[1,0,0,1,32,182],
                "radii":[16,16,16,16],"fills":[{"kind":"solid","color":"#f7faff"}],
                "effects":[{"kind":"blur","radius":8,"color":"#172033","gradientBlur":{"start":[0,0],"end":[192,0],
                    "startCount":0,"endCount":12,"smooth":true}}]},
            "glass2":lens("glass2",182,12)
        }
    });
    let mut engine = Engine::new();
    engine.load_document(&document.to_string()).unwrap();
    let request = RegionRequest {
        page_id: "p".into(),
        bounds: ExportBounds {
            x: 0.,
            y: 0.,
            width: 480.,
            height: 320.,
        },
        scale: 1.,
        node_ids: Some(vec!["frame".into()]),
        raster_profile: None,
        color_output: None,
    };
    let png = engine.render_region_png(&request).unwrap();
    assert!(engine.compositing_ledger().scene_peak_bytes <= crate::memory::COMPOSITING_BYTES);
    let options = engine
        .parse_options(json!({"pageId":"p","width":480,"height":320,
        "view":{"x":0,"y":0,"zoom":1},"transparent":true}))
        .unwrap();
    let reference = render_tiles(
        &mut engine,
        &options,
        120,
        80,
        true,
        crate::color::ColorSpace::Srgb,
    )
    .unwrap();
    let decode = |bytes: &[u8]| image::load_from_memory(bytes).unwrap().into_rgba8();
    let actual = decode(&png);
    assert_eq!(actual.dimensions(), (480, 320));
    assert_eq!(actual, decode(&reference));
}
#[test]
fn sketch_viewport_extent_excludes_offscreen_lenses_and_backdrop_halo_7190() {
    let doc = json!({
        "schemaVersion": 20, "id": "d", "name": "Sketch extent",
        "pages": [{ "id": "p", "name": "p", "background": "#101828", "children": ["bg", "offscreen_lens"] }],
        "nodes": {
            "bg": {
                "id": "bg", "kind": "rectangle", "width": 800, "height": 800,
                "transform": [1, 0, 0, 1, 0, 0],
                "fills": [{ "kind": "solid", "color": "#204080" }],
                "effects": [{ "kind": "gaussian-blur", "radius": 10.0, "color": "#000000" }]
            },
            "offscreen_lens": {
                "id": "offscreen_lens", "kind": "rectangle", "width": 700, "height": 40,
                "transform": [1, 0, 0, 1, 200, 10],
                "effects": [{ "kind": "background-blur", "radius": 20.0, "color": "#000000", "sketchBackdrop": true }]
            }
        }
    });
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    // Viewport covers world [100, 80]..[420, 400] at 200% zoom: offscreen_lens
    // ends at y=50 (30 world px above viewport) and extends far past the right
    // edge. Neither its own sketchBackdrop outset nor the sibling gaussian-blur
    // halo may falsely pull offscreen_lens into the viewport's required extent.
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 320, "height": 320,
        "view": { "x": -200.0, "y": -160.0, "zoom": 2.0 },
        "transparent": true, "grid": false, "rasterProfile": "figma"
    }))
    .unwrap();
    let vp = Rect::new(0, 0, 512, 512);
    let required = sketch_viewport_backdrop_extent(&engine, &options, vp)
        .expect("offscreen lens must not exceed 1024-pixel budget");
    // Only bg's foreground gaussian-blur (3 * 10 * 4 + 2 = 122) expands vp.
    assert_eq!(required, vp.expand(122));
}
#[test]
fn svg_keeps_arcs_and_beziers_instead_of_fixed_polygon_samples() {
    use crate::{
        math::Point,
        path::{Command, Path},
    };
    let circle = Path::ellipse(64., 48.).svg_data();
    assert_eq!(circle.matches('A').count(), 2);
    assert_eq!(circle.matches('L').count(), 0);
    let curve = Path {
        commands: vec![
            Command::Move(Point::new(0., 0.)),
            Command::Cubic(
                Point::new(0., 40.),
                Point::new(60., 40.),
                Point::new(60., 0.),
            ),
            Command::Quad(Point::new(30., -20.), Point::new(0., 0.)),
            Command::Close,
        ],
        ..Path::default()
    }
    .svg_data();
    assert!(curve.contains('C') && curve.contains('Q') && curve.ends_with("Z "));
}
#[test]
fn png_records_srgb_and_preserves_every_byte_of_a_ramp() {
    let rgba: Vec<u8> = (0..=255_u8).flat_map(|v| [v, 255 - v, v, 255]).collect();
    let bytes = encode_rgba(256, 1, &rgba).unwrap();
    assert!(bytes.windows(4).any(|s| s == b"sRGB"));
    assert!(!bytes.windows(4).any(|s| s == b"iCCP"));
    assert!(
        bytes
            .windows(8)
            .any(|s| s == [0, 0, 0, 1, b's', b'R', b'G', b'B'])
    );
    assert_eq!(
        image::load_from_memory(&bytes)
            .unwrap()
            .into_rgba8()
            .as_raw(),
        &rgba
    );
    assert!(encode_rgba(256, 2, &rgba).is_err());
    let managed = encode_color_png(
        1,
        1,
        &[crate::blend::Pixel::rgba(0.5, 0.25, 0.125, 1.)],
        crate::color::ColorSettings::default(),
        crate::color::ColorOutput::default(),
    )
    .unwrap();
    assert!(managed.windows(4).any(|s| s == b"cICP"));
    assert!(
        managed
            .windows(8)
            .any(|s| s == [0, 0, 0, 1, b's', b'R', b'G', b'B'])
    );
    let wide = encode_color_png(
        1,
        1,
        &[crate::blend::Pixel::rgba(0.5, 0.25, 0.125, 1.)],
        crate::color::ColorSettings::default(),
        crate::color::ColorOutput {
            space: crate::color::ColorSpace::DisplayP3,
            tone_map: crate::color::ToneMap::Clip,
        },
    )
    .unwrap();
    assert!(wide.windows(4).any(|s| s == b"cICP"));
    assert!(
        !wide
            .windows(8)
            .any(|s| s == [0, 0, 0, 1, b's', b'R', b'G', b'B'])
    );
    // The side and pixel ceilings scale with the trusted host memory budget,
    // so the exact boundary of the budget this process pinned is asserted
    // instead of one stale tier's constants: the allowance is accepted and
    // one pixel past either ceiling still fails closed on every host.
    let max_side = max_side();
    assert!(validate_size(max_side, 1).is_ok());
    assert!(validate_size(max_side + 1, 1).is_err());
    let pixels_side = u32::try_from(max_pixels().isqrt()).unwrap();
    assert!(validate_size(pixels_side, pixels_side).is_ok());
    assert!(validate_size(pixels_side + 1, pixels_side + 1).is_err());
}
fn rgba_at(bytes: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
    let i = (y * width + x) * 4;
    [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
}

#[test]
fn layer_fill_color_and_shadow_opacity_multiply() {
    let doc = json!({"schemaVersion":1,"id":"d","name":"opacity","pages":[{"id":"p","name":"p","children":["n"],"background":"#ffffff"}],"nodes":{
        "n":{"id":"n","kind":"rectangle","width":8,"height":8,"opacity":0.5,
            "fills":[{"kind":"solid","color":"color(srgb 1 0 0 / 0.5)","opacity":0.5}],
            "effects":[{"kind":"shadow","visible":true,"radius":0,"x":12,"y":0,"spread":0,"color":"color(srgb 0 0 0 / 0.5)","opacity":0.5,"amount":0}]}
    }});
    for profile in ["analytic", "figma"] {
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options = engine
            .parse_options(json!({
                "pageId":"p","width":24,"height":8,
                "view":{"x":0.0,"y":0.0,"zoom":1.0},
                "transparent":true,"grid":false,"checkerboard":false,
                "rasterProfile": profile
            }))
            .unwrap();
        let bytes = engine.render(&options).unwrap();
        let fill = rgba_at(&bytes, 24, 4, 4);
        let shadow = rgba_at(&bytes, 24, 16, 4);
        assert!(
            (30..=34).contains(&fill[3]) && fill[0] == 255 && fill[1] == 0 && fill[2] == 0,
            "{profile} fill {fill:?}"
        );
        assert!(
            (6..=12).contains(&shadow[3]) && shadow[0] <= 2 && shadow[1] <= 2 && shadow[2] <= 2,
            "{profile} shadow {shadow:?}"
        );
    }
}

#[test]
fn unmanaged_display_p3_export_converts_and_tags() {
    let doc = json!({"schemaVersion":1,"id":"d","name":"p3","pages":[{"id":"p","name":"p","children":["n"],"background":"#ffffff"}],"nodes":{
        "n":{"id":"n","kind":"rectangle","width":2,"height":2,"fills":[{"kind":"solid","color":"#ff0000"}]}
    }});
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let bounds = ExportBounds {
        x: 0.,
        y: 0.,
        width: 2.,
        height: 2.,
    };
    let srgb = engine
        .render_region_png(&RegionRequest {
            page_id: "p".into(),
            bounds,
            scale: 1.,
            node_ids: None,
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .unwrap();
    let p3 = engine
        .render_region_png(&RegionRequest {
            page_id: "p".into(),
            bounds,
            scale: 1.,
            node_ids: None,
            raster_profile: Some(RasterProfile::Analytic),
            color_output: Some(crate::color::ColorOutput {
                space: crate::color::ColorSpace::DisplayP3,
                tone_map: crate::color::ToneMap::Clip,
            }),
        })
        .unwrap();
    assert!(srgb.windows(4).any(|window| window == b"sRGB"));
    assert!(!srgb.windows(4).any(|window| window == b"iCCP"));
    assert!(p3.windows(4).any(|window| window == b"cICP"));
    assert!(p3.windows(4).any(|window| window == b"iCCP"));
    assert!(
        !p3.windows(8)
            .any(|window| window == [0, 0, 0, 1, b's', b'R', b'G', b'B'])
    );
    let decode = |png: &[u8]| {
        let decoder = png::Decoder::new(std::io::Cursor::new(png));
        let mut reader = decoder.read_info().unwrap();
        let mut buffer = vec![0; reader.output_buffer_size().expect("png size")];
        let frame = reader.next_frame(&mut buffer).unwrap();
        buffer.truncate(frame.buffer_size());
        buffer
    };
    let srgb_px = decode(&srgb);
    let p3_px = decode(&p3);
    assert_eq!(&srgb_px[0..4], &[255, 0, 0, 255]);
    assert_ne!(&p3_px[0..3], &[255, 0, 0]);
    assert_eq!(p3_px[3], 255);
    assert!(p3_px[0] < 255 && p3_px[1] > 0 && p3_px[2] > 0, "{p3_px:?}");
    let jpeg = crate::export_formats::transcode(&p3, "jpeg", 1.).unwrap();
    let profile = display_p3_icc_profile().unwrap();
    let tag = moxcms::ColorProfile::new_from_slice(&profile)
        .unwrap()
        .cicp
        .unwrap();
    let codes = [
        tag.color_primaries as u8,
        tag.transfer_characteristics as u8,
        tag.matrix_coefficients as u8,
        u8::from(tag.full_range),
    ];
    assert_eq!(codes, [12, 13, 0, 1]);
    assert!(p3.windows(8).any(|w| &w[..4] == b"cICP" && w[4..] == codes));
    assert!(
        jpeg.windows(profile.len())
            .any(|window| window == profile.as_slice())
    );
    let srgb_jpeg = crate::export_formats::transcode(&srgb, "jpeg", 1.).unwrap();
    let srgb_profile = srgb_icc_profile().unwrap();
    assert!(
        srgb_jpeg
            .windows(srgb_profile.len())
            .any(|window| window == srgb_profile.as_slice())
    );
    assert!(
        engine
            .render_region_png(&RegionRequest {
                page_id: "p".into(),
                bounds,
                scale: 1.,
                node_ids: None,
                raster_profile: Some(RasterProfile::Analytic),
                color_output: Some(crate::color::ColorOutput {
                    space: crate::color::ColorSpace::Rec2020,
                    tone_map: crate::color::ToneMap::Clip,
                }),
            })
            .unwrap_err()
            .contains("Display P3")
    );
    let neutral = crate::color::encoded_srgb_to_display_p3([0., 0., 0.]);
    assert!(neutral.iter().all(|v| v.abs() < 1e-9));
    let white = crate::color::encoded_srgb_to_display_p3([1., 1., 1.]);
    assert!(white.iter().all(|v| (v - 1.).abs() < 1e-9));
}

#[test]
fn tiled_filters_and_nested_clips_match_a_single_render() {
    let doc = json!({"schemaVersion":1,"id":"d","name":"tile seam","pages":[{"id":"p","name":"p","children":["bg","g"],"background":"#ffffff"}],"nodes":{
        "bg":{"id":"bg","kind":"rectangle","width":256,"height":192,"fills":[{"kind":"linear","color":"#ffffff","stops":[{"offset":0,"color":"#114477"},{"offset":1,"color":"#eecc88"}]}]},
        "g":{"id":"g","kind":"frame","width":190,"height":140,"transform":[1,0.1,-0.1,1,20.125,16.125],"radii":[16,16,16,16],"clip":true,"blend":"pass-through","children":["a","b"]},
        "a":{"id":"a","kind":"ellipse","width":130,"height":96,"transform":[1,0,0,1,8.125,12.125],"fills":[{"kind":"solid","color":"#3366cc"}],"effects":[{"kind":"blur","radius":4,"color":"#000000"}]},
        "b":{"id":"b","kind":"rectangle","width":112,"height":98,"transform":[1,0,0,1,60.125,40.125],"fills":[{"kind":"solid","color":"#ffffff","opacity":0.12}],"effects":[{"kind":"background-blur","radius":4,"color":"#000000"}]}
    }});
    for smooth in [false, true] {
        let mut doc = doc.clone();
        if smooth {
            for id in ["g", "a", "b"] {
                doc["nodes"][id]["smoothing"] = json!(1.);
                doc["nodes"][id]["radii"] = json!([20., 20., 20., 20.]);
            }
            doc["nodes"]["a"]["kind"] = json!("rectangle");
        }
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        for profile in ["analytic", "figma"] {
            let options:RenderOptions=serde_json::from_value(json!({"pageId":"p","width":256,"height":192,"view":{"x":0,"y":0,"zoom":1},"transparent":true,"rasterProfile":profile})).unwrap();
            let expected = engine.render(&options).unwrap();
            let bytes = render_tiled(&mut engine, &options, 64, 48).unwrap();
            let actual = image::load_from_memory(&bytes)
                .unwrap()
                .into_rgba8()
                .into_raw();
            let changed: Vec<_> = expected
                .chunks_exact(4)
                .zip(actual.chunks_exact(4))
                .enumerate()
                .filter(|(_, (a, b))| a != b)
                .take(12)
                .collect();
            let max = expected
                .iter()
                .zip(&actual)
                .map(|(a, b)| a.abs_diff(*b))
                .max()
                .unwrap();
            assert!(
                expected == actual,
                "tile seam changed pixels in {profile}: max {max}, first {changed:?}"
            );
        }
    }
}

#[test]
fn clipped_blurred_rectangle_tiff_matches_the_cpu_png_at_two_scales() {
    let doc = json!({
        "schemaVersion": 1,
        "id": "d",
        "name": "tiff-scene",
        "pages": [{"id": "p", "name": "p", "children": ["frame"], "background": "#ffffff"}],
        "nodes": {
            "frame": {"id": "frame", "kind": "frame", "width": 60, "height": 40, "transform": [1, 0, 0, 1, 30, 20], "clip": true, "children": ["ink", "spill"]},
            "ink": {"id": "ink", "kind": "rectangle", "width": 36, "height": 24, "transform": [1, 0, 0, 1, 8, 8],
                "fills": [{"kind": "solid", "color": "color(srgb 0.15 0.45 0.9 / 0.45)"}],
                "effects": [{"kind": "blur", "radius": 3, "color": "#000000"}]},
            "spill": {"id": "spill", "kind": "rectangle", "width": 40, "height": 30, "transform": [1, 0, 0, 1, -20, -10],
                "fills": [{"kind": "solid", "color": "#cc2200"}],
                "effects": [{"kind": "blur", "radius": 4, "color": "#000000"}]}
        }
    });
    let saved = doc.to_string();
    let mut unclipped = doc.clone();
    unclipped["nodes"]["frame"]["clip"] = json!(false);
    let mut clipped = Engine::new();
    let mut open = Engine::new();
    clipped.load_document(&saved).unwrap();
    open.load_document(&unclipped.to_string()).unwrap();
    let decode = |png: &[u8]| {
        let decoder = png::Decoder::new(std::io::Cursor::new(png));
        let mut reader = decoder.read_info().unwrap();
        let mut buffer = vec![0; reader.output_buffer_size().expect("png size")];
        let frame = reader.next_frame(&mut buffer).unwrap();
        buffer.truncate(frame.buffer_size());
        buffer
    };
    for scale in [1., 2.] {
        let request = RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 120.,
                height: 90.,
            },
            scale,
            node_ids: Some(vec!["frame".into()]),
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        };
        let png = clipped.render_region_png(&request).unwrap();
        let without_clip = open.render_region_png(&request).unwrap();
        assert!(png.windows(4).any(|window| window == b"sRGB"));
        assert!(!png.windows(4).any(|window| window == b"iCCP"));
        let png_pixels = decode(&png);
        assert_ne!(
            png_pixels,
            decode(&without_clip),
            "clip changes the CPU export"
        );
        assert!(
            png_pixels
                .chunks_exact(4)
                .any(|pixel| (1..255).contains(&pixel[3]))
        );
        let tiff = crate::export_formats::transcode(&png, "tiff", scale).unwrap();
        assert_eq!(&tiff[..4], b"MM\x00\x2A");
        assert!(!tiff.starts_with(b"\x89PNG"));
        let mut decoder = tiff::decoder::Decoder::new(std::io::Cursor::new(&tiff)).unwrap();
        let (width, height) = decoder.dimensions().unwrap();
        assert_eq!(
            (width, height),
            ((120. * scale) as u32, (90. * scale) as u32)
        );
        let samples = match decoder.read_image().unwrap() {
            tiff::decoder::DecodingResult::U8(samples) => samples,
            _ => panic!("expected 8-bit TIFF samples"),
        };
        assert_eq!(samples, png_pixels);
        let profile = srgb_icc_profile().unwrap();
        assert!(
            tiff.windows(profile.len())
                .any(|window| window == profile.as_slice())
        );
        #[cfg(feature = "heic-export")]
        {
            let heic = crate::export_formats::transcode(&png, "heic", scale).unwrap();
            assert_eq!(&heic[4..12], b"ftypheic");
            crate::heic_export::assert_heic_rgba(
                &heic,
                (120. * scale) as u32,
                (90. * scale) as u32,
                &png_pixels,
            );
        }
    }
    assert_eq!(doc.to_string(), saved);
}

#[test]
fn figma_software_region_matches_the_figma_rounded_rectangle_export() {
    use sha2::{Digest, Sha256};

    fn decode(png: &[u8]) -> image::RgbaImage {
        image::load_from_memory(png).unwrap().into_rgba8()
    }
    fn digest(bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
    fn rounded(width: f64, height: f64, radius: f64) -> serde_json::Value {
        json!({
            "schemaVersion": 7, "id": "d", "name": "Rounded rectangle",
            "pages": [{"id": "p", "name": "Page", "background": "#F5F5F5", "children": ["r", "outside"]}],
            "nodes": {
                "r": {"id": "r", "kind": "rectangle", "width": width, "height": height,
                    "transform": [1, 0, 0, 1, 100, 80], "radii": [radius, radius, radius, radius],
                    "fills": [{"kind": "solid", "color": "#D9D9D9"}]},
                "outside": {"id": "outside", "kind": "rectangle", "width": width, "height": height,
                    "transform": [1, 0, 0, 1, 100, 80],
                    "fills": [{"kind": "solid", "color": "#FFFFFF"}]}
            }
        })
    }
    fn region(
        engine: &mut Engine,
        scale: f64,
        width: f64,
        height: f64,
        profile: RasterProfile,
    ) -> image::RgbaImage {
        decode(
            &engine
                .render_region_png(&RegionRequest {
                    page_id: "p".into(),
                    scale,
                    node_ids: Some(vec!["r".into()]),
                    color_output: None,
                    raster_profile: Some(profile),
                    bounds: ExportBounds {
                        x: 100.,
                        y: 80.,
                        width,
                        height,
                    },
                })
                .unwrap(),
        )
    }

    // Issue #1331: the layer inspector's software sampling of this
    // 184×96 radius-12 #D9D9D9 rectangle differed from the ordered Figma
    // sum on 39 pixels at 1× (37 on white, max alpha 1) and 89 at 2×
    // (85 on white, max alpha 1). The old 1× digest was 5df57cd3….
    let mut engine = Engine::new();
    engine
        .load_document(&rounded(184., 96., 12.).to_string())
        .unwrap();
    for (scale, hash) in [
        (
            1.,
            "8305cbc36227c585200d899cde37a155123968b85c4540bdbda76fa31009f8d6",
        ),
        (
            2.,
            "ebee5dd6bc1468317a66182d1260ba00b7e123e21af736335dfd59b8d04a49d1",
        ),
    ] {
        let figma = region(&mut engine, scale, 184., 96., RasterProfile::Figma);
        let software = region(&mut engine, scale, 184., 96., RasterProfile::FigmaSoftware);
        assert_eq!(
            figma.dimensions(),
            ((184. * scale) as u32, (96. * scale) as u32)
        );
        assert_eq!(software.as_raw(), figma.as_raw(), "scale {scale}");
        assert_eq!(digest(software.as_raw()), hash, "scale {scale}");
        let width = figma.width() as usize;
        let mid = figma.height() as usize / 2;
        assert_eq!(
            &software.as_raw()[(width / 2 + width * mid) * 4..][..4],
            &[217, 217, 217, 255]
        );
    }
    assert_eq!(
        &region(&mut engine, 1., 184., 96., RasterProfile::FigmaSoftware).as_raw()[(184 + 6) * 4..]
            [..4],
        &[218, 218, 218, 191]
    );
    let doubled = {
        let mut engine = Engine::new();
        engine
            .load_document(&rounded(368., 192., 24.).to_string())
            .unwrap();
        region(&mut engine, 1., 368., 192., RasterProfile::Figma)
    };
    let scaled = region(&mut engine, 2., 184., 96., RasterProfile::Figma);
    assert_eq!(
        scaled.as_raw(),
        doubled.as_raw(),
        "2x export must match the doubled 1x shape"
    );
}

#[test]
fn selection_export_ignores_unselected_page_root_mask_chain_for_cjk_text() {
    let font = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .expect("bundled NotoSansSC.ttf");
    let doc = json!({
        "schemaVersion": 4,
        "id": "doc-1460",
        "name": "工程.未命名设计",
        "pages": [{
            "id": "p",
            "name": "页面 1",
            "background": "#f5f5f5",
            "children": ["green-comp", "page-mask-union", "masked-ellipse", "cjk-text"]
        }],
        "nodes": {
            "green-comp": {
                "id": "green-comp",
                "kind": "frame",
                "name": "文字",
                "transform": [1, 0, 0, 1, 10, 10],
                "width": 240,
                "height": 32,
                "fills": [{"kind": "solid", "color": "#22c55e"}],
                "children": ["comp-text"]
            },
            "comp-text": {
                "id": "comp-text",
                "kind": "text",
                "name": "文字",
                "transform": [1, 0, 0, 1, 0, 0],
                "width": 240,
                "height": 32,
                "text": "Hello 中文",
                "fontSize": 28,
                "fills": [{"kind": "solid", "color": "#818cf8"}]
            },
            "page-mask-union": {
                "id": "page-mask-union",
                "kind": "vector",
                "name": "联集",
                "booleanOperation": "union",
                "transform": [1, 0, 0, 1, 200, 150],
                "width": 120,
                "height": 90,
                "mask": true,
                "maskType": "alpha",
                "maskChain": "start",
                "fills": [{"kind": "solid", "color": "#e85d4c"}],
                "children": ["op-a", "op-b"]
            },
            "op-a": {
                "id": "op-a",
                "kind": "rectangle",
                "transform": [1, 0, 0, 1, 0, 0],
                "width": 80,
                "height": 70,
                "fills": [{"kind": "solid", "color": "#e85d4c"}]
            },
            "op-b": {
                "id": "op-b",
                "kind": "ellipse",
                "transform": [1, 0, 0, 1, 40, 20],
                "width": 80,
                "height": 70,
                "fills": [{"kind": "solid", "color": "#d9d9d9"}]
            },
            "masked-ellipse": {
                "id": "masked-ellipse",
                "kind": "ellipse",
                "transform": [1, 0, 0, 1, 220, 160],
                "width": 80,
                "height": 80,
                "fills": [{"kind": "solid", "color": "#d9d9d9"}]
            },
            "cjk-text": {
                "id": "cjk-text",
                "kind": "text",
                "name": "文字",
                "transform": [1, 0, 0, 1, 10, 10],
                "width": 240,
                "height": 32,
                "text": "Hello 中文",
                "fontSize": 28,
                "fills": [{"kind": "solid", "color": "#818cf8"}]
            }
        }
    });

    let mut engine = Engine::new();
    engine.load_font(&font).unwrap();
    engine.load_document(&doc.to_string()).unwrap();

    let page_options = engine
        .parse_options(json!({
            "pageId": "p",
            "width": 360,
            "height": 260,
            "view": {"x": 0, "y": 0, "zoom": 1},
            "transparent": true,
            "rasterProfile": "analytic"
        }))
        .unwrap();
    let before_page = engine.render(&page_options).unwrap();

    for (scale, expected_w, expected_h) in [(1., 240_u32, 32_u32), (2., 480, 64), (3., 720, 96)] {
        let bytes = engine
            .render_region_png(&RegionRequest {
                page_id: "p".into(),
                bounds: ExportBounds {
                    x: 10.,
                    y: 10.,
                    width: 240.,
                    height: 32.,
                },
                scale,
                node_ids: Some(vec!["cjk-text".into()]),
                raster_profile: Some(RasterProfile::Analytic),
                color_output: None,
            })
            .unwrap();
        let png = image::load_from_memory(&bytes).unwrap().into_rgba8();
        assert_eq!(png.dimensions(), (expected_w, expected_h));

        let split_x = (78. * scale) as u32;
        let (mut total_ink, mut latin_ink, mut cjk_ink, mut exact_fill) =
            (0usize, 0usize, 0usize, 0usize);
        for (x, _y, px) in png.enumerate_pixels() {
            if px[3] > 0 {
                total_ink += 1;
                if x < split_x {
                    latin_ink += 1;
                } else {
                    cjk_ink += 1;
                }
                if px.0 == [0x81, 0x8c, 0xf8, 0xff] {
                    exact_fill += 1;
                }
            }
        }
        assert!(
            total_ink > 0,
            "scale {scale}x exported an all-transparent PNG"
        );
        assert!(
            latin_ink > 0,
            "scale {scale}x missing Latin 'Hello' glyph pixels"
        );
        assert!(
            cjk_ink > 0,
            "scale {scale}x missing CJK '中文' glyph pixels"
        );
        assert!(
            exact_fill > 0,
            "scale {scale}x missing #818cf8 interior glyph fill"
        );
    }

    // Whole-page rendering (including the active page-root mask on `masked-ellipse`) and node state stay intact.
    assert_eq!(engine.render(&page_options).unwrap(), before_page);
}

#[test]
fn figma_texture_and_noise_region_png_preserve_correlated_samples_and_match_full_render() {
    let texture_doc = json!({
        "schemaVersion": 5,
        "id": "texture-44-50",
        "name": "texture",
        "rasterProfile": "figma",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {
                "id": "frame",
                "kind": "frame",
                "width": 128,
                "height": 128,
                "clip": true,
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 1}],
                "children": ["a"]
            },
            "a": {
                "id": "a",
                "kind": "rectangle",
                "transform": [1, 0, 0, 1, 20, 20],
                "width": 88,
                "height": 88,
                "fills": [{
                    "kind": "linear",
                    "color": "#4477dd",
                    "angle": 45,
                    "opacity": 1,
                    "stops": [
                        {"offset": 0, "color": "#4477dd"},
                        {"offset": 1, "color": "#dd7744"}
                    ]
                }],
                "effects": [{
                    "kind": "texture",
                    "radius": 2,
                    "amount": 0,
                    "opacity": 1,
                    "color": "#000000",
                    "texture": {"noiseSize": [8, 8], "clipToShape": true}
                }],
                "opacity": 1
            }
        }
    });
    let mut engine = Engine::new();
    engine.load_document(&texture_doc.to_string()).unwrap();
    for scale in [1., 2.] {
        let side = (128. * scale) as u32;
        let expected = engine
            .render(
                &engine
                    .parse_options(json!({
                        "pageId": "p",
                        "width": side,
                        "height": side,
                        "view": {"x": 0, "y": 0, "zoom": scale},
                        "transparent": true,
                        "grid": false,
                        "rasterProfile": "figma"
                    }))
                    .unwrap(),
            )
            .unwrap();
        let region = image::load_from_memory(
            &engine
                .render_region_png(&RegionRequest {
                    page_id: "p".into(),
                    bounds: ExportBounds {
                        x: 0.,
                        y: 0.,
                        width: 128.,
                        height: 128.,
                    },
                    scale,
                    node_ids: Some(vec!["frame".into()]),
                    raster_profile: None,
                    color_output: None,
                })
                .unwrap(),
        )
        .unwrap()
        .into_rgba8();
        assert_eq!(
            region.as_raw(),
            &expected,
            "texture 44:50 region PNG scale {scale}x"
        );
    }

    let mut noise_doc = texture_doc;
    noise_doc["nodes"]["a"]["effects"] = json!([{
        "kind": "noise",
        "radius": 0,
        "amount": 0,
        "opacity": 0.5,
        "color": "#000000",
        "noise": {"mode": "monotone", "density": 0.4, "noiseSize": [2, 2], "seed": 7}
    }]);
    engine.load_document(&noise_doc.to_string()).unwrap();
    let expected_noise = engine
        .render(
            &engine
                .parse_options(json!({
                    "pageId": "p",
                    "width": 128,
                    "height": 128,
                    "view": {"x": 0, "y": 0, "zoom": 1},
                    "transparent": true,
                    "grid": false,
                    "rasterProfile": "figma"
                }))
                .unwrap(),
        )
        .unwrap();
    let region_noise = image::load_from_memory(
        &engine
            .render_region_png(&RegionRequest {
                page_id: "p".into(),
                bounds: ExportBounds {
                    x: 0.,
                    y: 0.,
                    width: 128.,
                    height: 128.,
                },
                scale: 1.,
                node_ids: Some(vec!["frame".into()]),
                raster_profile: None,
                color_output: None,
            })
            .unwrap(),
    )
    .unwrap()
    .into_rgba8();
    assert_eq!(
        region_noise.as_raw(),
        &expected_noise,
        "noise region PNG 1x"
    );
}

#[test]
fn shared_raster_selection_export_is_page_scoped_and_restores_page() {
    let document = json!({
        "schemaVersion": 15,
        "id": "shared-raster-region-export",
        "name": "shared raster region export",
        "pages": [
            {"id": "cover", "name": "Cover", "children": ["cover-note"], "background": "#ffffff"},
            {"id": "typography", "name": "Typography", "children": ["type-note", "sibling"], "background": "#eeeeee"}
        ],
        "designSystem": {
            "rasterAssets": {
                "fd-raster:00000000-0000-4000-8000-000000000001": "data:image/png;base64,iVBORw0KGgo="
            }
        },
        "nodes": {
            "cover-note": {
                "id": "cover-note", "kind": "rectangle", "width": 32, "height": 32,
                "transform": [1, 0, 0, 1, 4, 4],
                "fills": [{"kind": "solid", "color": "#ff0000"}]
            },
            "type-note": {
                "id": "type-note", "kind": "rectangle", "width": 32, "height": 32,
                "transform": [1, 0, 0, 1, 8, 8],
                "fills": [{"kind": "solid", "color": "#0000ff"}]
            },
            "sibling": {
                "id": "sibling", "kind": "rectangle", "width": 16, "height": 16,
                "transform": [1, 0, 0, 1, 56, 8],
                "fills": [{"kind": "solid", "color": "#00ff00"}]
            }
        }
    })
    .to_string();
    let request = |page: &str, node_ids: Option<Vec<String>>| RegionRequest {
        page_id: page.into(),
        bounds: ExportBounds { x: 8., y: 8., width: 32., height: 32. },
        scale: 2.,
        node_ids,
        raster_profile: Some(RasterProfile::Analytic),
        color_output: None,
    };
    let mut engine = Engine::new();
    engine.load_document(&document).unwrap();
    let selected = engine
        .render_region_png(&request("typography", Some(vec!["type-note".into()])))
        .unwrap();
    let mut reference = Engine::new();
    reference.load_document(&document).unwrap();
    assert_eq!(
        selected,
        reference
            .render_region_png(&request("typography", Some(vec!["type-note".into()])))
            .unwrap()
    );
    let image = image::load_from_memory(&selected).unwrap().into_rgba8();
    assert_eq!(image.dimensions(), (64, 64));
    assert_eq!(image.get_pixel(32, 32).0, [0, 0, 255, 255]);
    // The temporary selection projection must restore the page even after a
    // scoped export, and a second export target switches pages at a fresh
    // revision instead of reusing the previous page's resolved assets.
    let full = engine
        .render_region_png(&request("typography", None))
        .unwrap();
    let mut reference = Engine::new();
    reference.load_document(&document).unwrap();
    assert_eq!(full, reference.render_region_png(&request("typography", None)).unwrap());
    let cover = engine
        .render_region_png(&request("cover", Some(vec!["cover-note".into()])))
        .unwrap();
    let mut reference = Engine::new();
    reference.load_document(&document).unwrap();
    assert_eq!(cover, reference.render_region_png(&request("cover", Some(vec!["cover-note".into()]))).unwrap());
    let cover_image = image::load_from_memory(&cover).unwrap().into_rgba8();
    assert_eq!(cover_image.get_pixel(32, 32).0, [255, 0, 0, 255]);
}
