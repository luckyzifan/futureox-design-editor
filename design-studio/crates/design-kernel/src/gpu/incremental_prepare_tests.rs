#[test]
fn canonical_repair_omits_only_unused_leaf_programs_at_the_original_tile_lattice() {
    let mut engine = Engine::new();
    engine.load_document(&serde_json::json!({
        "schemaVersion":1,"id":"d","name":"d",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["cover","gap","outside"]}],
        "nodes":{
            "cover":{"id":"cover","kind":"ellipse","width":36,"height":28,
                "fills":[{"kind":"solid","color":"#5277cf"}]},
            "gap":{"id":"gap","kind":"ellipse","width":14,"height":12,"transform":[1,0,0,1,48,31],
                "fills":[{"kind":"solid","color":"#a34951"}]},
            "outside":{"id":"outside","kind":"group","width":36,"height":28,
                "transform":[1,0,0,1,70,54],"children":["other"]},
            "other":{"id":"other","kind":"ellipse","width":36,"height":28,
                "fills":[{"kind":"solid","color":"#487b62"}]}
        }
    }).to_string()).unwrap();
    let options = engine
        .parse_options(serde_json::json!({
            "pageId":"p","width":128,"height":96,"view":{"x":0.125,"y":0.375,"zoom":1},
            "rasterProfile":"analytic"
        }))
        .unwrap();
    let viewport = Rect::new(0, 0, 128, 96);
    let full = engine
        .compile_gpu_region_impl(
            &options,
            viewport,
            Some(viewport),
            false,
            false,
            false,
            false,
            0,
            false,
            false,
            false,
            None,
            false,
            None,
        )
        .unwrap();
    let patch = engine
        .compile_gpu_region_impl(
            &options,
            viewport,
            Some(viewport),
            false,
            false,
            false,
            false,
            0,
            false,
            false,
            false,
            Some(CanonicalTileDemand {
                bounds: Rect::new(0, 0, 42, 36),
                parts: None,
            }),
            false,
            None,
        )
        .unwrap();
    assert_eq!(patch.output, full.output);
    assert_eq!(patch.extent, full.extent);
    assert_eq!(patch.nodes["cover"].rect, full.nodes["cover"].rect);
    assert_eq!(
        serde_json::to_value(&patch.nodes["cover"]).unwrap(),
        serde_json::to_value(&full.nodes["cover"]).unwrap()
    );
    assert!(full.nodes.contains_key("outside"));
    assert!(full.nodes.contains_key("other"));
    assert!(!patch.nodes.contains_key("outside"));
    assert!(!patch.nodes.contains_key("other"));
    assert!(patch.curves.len() < full.curves.len());
    let parts = [Rect::new(0, 0, 42, 36), Rect::new(71, 50, 37, 37)];
    let bounds = parts[0].union(parts[1]);
    let compile = |engine: &mut Engine, parts| {
        engine
            .compile_gpu_region_impl(
                &options,
                viewport,
                Some(viewport),
                false,
                false,
                false,
                false,
                0,
                false,
                false,
                false,
                Some(CanonicalTileDemand { bounds, parts }),
                false,
                None,
            )
            .unwrap()
    };
    let enclosing = compile(&mut engine, None);
    let separated = compile(&mut engine, Some(parts));
    assert!(enclosing.nodes.contains_key("gap"));
    assert!(!separated.nodes.contains_key("gap"));
    assert!(separated.nodes.contains_key("other"));
    assert_eq!(separated.output, enclosing.output);
    assert_eq!(separated.extent, enclosing.extent);
    assert_eq!(separated.nodes["cover"].rect, enclosing.nodes["cover"].rect);
}

#[test]
fn capture_culls_a_stroke_only_gaussian_only_beyond_the_complete_kernel() {
    let mut engine = Engine::new();
    engine
        .load_document(
            &serde_json::json!({
                "schemaVersion":18,"id":"d","name":"d",
                "pages":[{"id":"p","name":"p","background":"#ffffff","children":["rim"]}],
                "nodes":{"rim":{"id":"rim","kind":"rectangle","width":180,"height":160,
                    "strokes":[{"paint":{"kind":"solid","color":"#000000"},"width":4}],
                    "effects":[{"kind":"gaussian-blur","radius":8,"color":"#000000"}]}}
            })
            .to_string(),
        )
        .unwrap();
    let options = engine
        .parse_options(serde_json::json!({
            "pageId":"p","width":36,"height":36,"view":{"x":0,"y":0,"zoom":4},
            "rasterProfile":"analytic"
        }))
        .unwrap();
    let compile = |engine: &mut Engine, viewport, cull| {
        engine
            .compile_gpu_region_impl(
                &options,
                viewport,
                Some(viewport),
                true,
                false,
                false,
                false,
                0,
                false,
                true,
                false,
                None,
                cull,
                None,
            )
            .unwrap()
    };
    let middle = Rect::new(316, 278, 36, 36);
    assert!(
        compile(&mut engine, middle, false)
            .nodes
            .contains_key("rim")
    );
    assert!(!compile(&mut engine, middle, true).nodes.contains_key("rim"));
    assert!(
        compile(&mut engine, Rect::new(0, 28, 36, 36), true)
            .nodes
            .contains_key("rim")
    );
}

#[test]
fn pose_leaf_matches_full_capture_node_curves_and_ancestor_rects() {
    let mut engine = Engine::new();
    engine.load_document(&serde_json::json!({
        "schemaVersion":18,"id":"d","name":"d",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["board"]}],
        "nodes":{
            "board":{"id":"board","kind":"frame","width":160,"height":120,"clip":true,"children":["bg","grp"]},
            "bg":{"id":"bg","kind":"rectangle","width":160,"height":120,"fills":[{"kind":"solid","color":"#eeeeee"}],
                "effects":[{"kind":"blur","radius":12,"color":"#000000"}]},
            "grp":{"id":"grp","kind":"group","width":100,"height":80,"children":["leaf"]},
            "leaf":{"id":"leaf","kind":"ellipse","width":32,"height":24,"transform":[1,0,0,1,20.25,14.75],
                "fills":[{"kind":"solid","color":"#3366cc"}]}
        }
    }).to_string()).unwrap();
    let options = engine
        .parse_options(serde_json::json!({
            "pageId":"p","width":160,"height":120,"view":{"x":0.125,"y":0.375,"zoom":1},
            "rasterProfile":"analytic"
        }))
        .unwrap();
    let viewport = Rect::new(0, 0, 160, 120);
    let full = engine
        .compile_gpu_region_impl(
            &options,
            viewport,
            Some(viewport),
            true,
            false,
            false,
            false,
            0,
            false,
            false,
            false,
            None,
            false,
            None,
        )
        .unwrap();
    let pose = std::collections::BTreeMap::from([(
        "leaf".to_owned(),
        crate::math::Transform([1., 0., 0., 1., 42.6, 31.4]),
    )]);
    assert!(engine.apply_interaction_transforms(&pose).unwrap());
    let leaf = engine
        .compile_gpu_region_impl(
            &options,
            viewport,
            Some(viewport),
            true,
            false,
            false,
            false,
            0,
            false,
            false,
            false,
            None,
            false,
            Some("leaf"),
        )
        .unwrap();
    let moved_full = engine
        .compile_gpu_region_impl(
            &options,
            viewport,
            Some(viewport),
            true,
            false,
            false,
            false,
            0,
            false,
            false,
            false,
            None,
            false,
            None,
        )
        .unwrap();
    assert_eq!(leaf.nodes.len(), 1);
    assert_eq!(leaf.extent, moved_full.extent);
    assert_eq!(leaf.output, moved_full.output);
    let anc = leaf.pose_leaf_ancestors.as_ref().unwrap();
    assert_eq!(anc.len(), 2);
    for (id, rect) in anc {
        assert_eq!(*rect, moved_full.nodes[id].rect);
    }
    let a = &leaf.nodes["leaf"];
    let b = &moved_full.nodes["leaf"];
    assert_eq!(a.rect, b.rect);
    assert_eq!(a.matrix, b.matrix);
    let aa = a.fill.area.as_ref().unwrap();
    let ba = b.fill.area.as_ref().unwrap();
    assert_eq!(aa.count, ba.count);
    assert_eq!(
        &leaf.curves[aa.first as usize * 4..(aa.first + aa.count) as usize * 4],
        &moved_full.curves[ba.first as usize * 4..(ba.first + ba.count) as usize * 4],
    );
    assert!(leaf.curves.len() < full.curves.len());
}

#[test]
fn sketch_mask_owner_group_retains_pose_and_matches_full_compile_and_pixels() {
    let make_doc = |tx: f64, ty: f64| {
        serde_json::json!({
        "schemaVersion":18,"id":"mask-owner","name":"mask-owner",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["board"]}],
        "nodes":{
            "board":{"id":"board","kind":"frame","width":160,"height":120,"clip":true,"children":["bg","hero","top"]},
            "bg":{"id":"bg","kind":"rectangle","width":160,"height":120,"fills":[{"kind":"solid","color":"#eeeeee"}]},
            "hero":{"id":"hero","kind":"group","width":60,"height":40,"transform":[1,0,0,1,tx,ty],"children":["shape","fill"]},
            "shape":{"id":"shape","kind":"ellipse","width":60,"height":40,"mask":true,"maskType":"shape",
                "fills":[{"kind":"solid","color":"#224488"}]},
            "fill":{"id":"fill","kind":"rectangle","width":60,"height":40,
                "fills":[{"kind":"solid","color":"#cc4422"}]},
            "top":{"id":"top","kind":"rectangle","width":20,"height":20,"transform":[1,0,0,1,120,10],
                "fills":[{"kind":"solid","color":"#11aa55"}]}
        }
    }).to_string()
    };
    let mut live = Engine::new();
    live.load_document(&make_doc(10.0, 12.0)).unwrap();
    let options = live
        .parse_options(serde_json::json!({
            "pageId":"p","width":160,"height":120,"view":{"x":0,"y":0,"zoom":1},
            "rasterProfile":"analytic"
        }))
        .unwrap();
    let viewport = Rect::new(0, 0, 160, 120);
    let _initial = live
        .compile_gpu_region_impl(
            &options,
            viewport,
            Some(viewport),
            true,
            false,
            false,
            false,
            0,
            false,
            false,
            false,
            None,
            false,
            None,
        )
        .unwrap();
    let pose = std::collections::BTreeMap::from([(
        "hero".to_owned(),
        crate::math::Transform([1., 0., 0., 1., 34.5, 27.25]),
    )]);
    assert!(live.apply_interaction_transforms(&pose).unwrap());
    let subtree = live
        .compile_gpu_region_impl(
            &options,
            viewport,
            Some(viewport),
            true,
            false,
            false,
            false,
            0,
            false,
            true,
            false,
            None,
            false,
            Some("hero"),
        )
        .unwrap();
    let moved_full = live
        .compile_gpu_region_impl(
            &options,
            viewport,
            Some(viewport),
            true,
            false,
            false,
            false,
            0,
            false,
            true,
            false,
            None,
            false,
            None,
        )
        .unwrap();
    let mut fresh = Engine::new();
    fresh.load_document(&make_doc(34.5, 27.25)).unwrap();
    let live_rgba = live.render(&options).unwrap();
    let fresh_rgba = fresh.render(&options).unwrap();
    assert_eq!(
        live_rgba, fresh_rgba,
        "retained mask-owner pose must match fresh render bit-for-bit"
    );
    assert!(subtree.nodes.len() > 1 && subtree.nodes.contains_key("hero"));
    assert!(subtree.nodes.len() < moved_full.nodes.len());
    assert_eq!(subtree.extent, moved_full.extent);
    let anc = subtree.pose_leaf_ancestors.as_ref().unwrap();
    assert_eq!(anc.len(), 1);
    assert_eq!(anc[0], ("board".to_owned(), moved_full.nodes["board"].rect));
    for (id, a) in &subtree.nodes {
        let b = &moved_full.nodes[id];
        assert_eq!(a.rect, b.rect);
        assert_eq!(a.matrix, b.matrix);
        if let (Some(aa), Some(ba)) = (&a.fill.area, &b.fill.area) {
            assert_eq!(aa.count, ba.count);
            assert_eq!(
                &subtree.curves[aa.first as usize * 4..(aa.first + aa.count) as usize * 4],
                &moved_full.curves[ba.first as usize * 4..(ba.first + ba.count) as usize * 4],
            );
        }
    }
}

#[test]
fn sketch_mask_owner_pose_rejects_outer_mask_ancestor_and_backdrop_subtree() {
    let mut nested = Engine::new();
    nested.load_document(&serde_json::json!({
        "schemaVersion":18,"id":"nested-mask","name":"nested-mask",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["outer"]}],
        "nodes":{
            "outer":{"id":"outer","kind":"group","width":160,"height":120,"children":["outer_mask","hero"]},
            "outer_mask":{"id":"outer_mask","kind":"rectangle","width":160,"height":120,"mask":true,"maskType":"shape",
                "fills":[{"kind":"solid","color":"#eeeeee"}]},
            "hero":{"id":"hero","kind":"group","width":60,"height":40,"children":["shape","fill"]},
            "shape":{"id":"shape","kind":"ellipse","width":60,"height":40,"mask":true,"maskType":"shape",
                "fills":[{"kind":"solid","color":"#224488"}]},
            "fill":{"id":"fill","kind":"rectangle","width":60,"height":40,
                "fills":[{"kind":"solid","color":"#cc4422"}]}
        }
    }).to_string()).unwrap();
    let pose = std::collections::BTreeMap::from([(
        "hero".to_owned(),
        crate::math::Transform([1., 0., 0., 1., 12., 8.]),
    )]);
    assert!(!nested.apply_interaction_transforms(&pose).unwrap());

    let mut with_backdrop = Engine::new();
    with_backdrop.load_document(&serde_json::json!({
        "schemaVersion":18,"id":"backdrop-sub","name":"backdrop-sub",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["board"]}],
        "nodes":{
            "board":{"id":"board","kind":"frame","width":160,"height":120,"clip":true,"children":["grp"]},
            "grp":{"id":"grp","kind":"group","width":60,"height":40,"children":["glass"]},
            "glass":{"id":"glass","kind":"rectangle","width":60,"height":40,
                "effects":[{"id":"fx1","kind":"background-blur","radius":8,"color":"#000000","opacity":1,"x":0,"y":0,"spread":0,"visible":true}]}
        }
    }).to_string()).unwrap();
    let options = with_backdrop
        .parse_options(serde_json::json!({
            "pageId":"p","width":160,"height":120,"view":{"x":0,"y":0,"zoom":1},
            "rasterProfile":"analytic"
        }))
        .unwrap();
    let err = match with_backdrop.compile_gpu_region_impl(
        &options,
        Rect::new(0, 0, 160, 120),
        Some(Rect::new(0, 0, 160, 120)),
        true,
        false,
        false,
        false,
        0,
        false,
        false,
        false,
        None,
        false,
        Some("grp"),
    ) {
        Err(err) => err,
        Ok(_) => panic!("expected POSE_LEAF_UNAVAILABLE"),
    };
    assert_eq!(err, "POSE_LEAF_UNAVAILABLE");
}

use super::*;
use serde_json::json;
fn document() -> serde_json::Value {
    json!({"schemaVersion":5,"id":"incremental","name":"incremental",
      "colorManagement":crate::color::ColorSettings::default(),
      "pages":[{"id":"p","name":"p","background":"#ffffff","children":["frame","fixed"]}],
      "nodes":{
        "frame":{"id":"frame","kind":"frame","width":900,"height":600,"clip":true,
          "transform":[1,0,0,1,10.25,12.5],"children":["moving","sibling"],"blend":"multiply",
          "effects":[{"kind":"background-blur","radius":8,"color":"#000000"}],"fills":[{"kind":"solid","color":"#ffffff"}]},
        "moving":{"id":"moving","kind":"rectangle","width":80,"height":60,"transform":[1,0,0,1,20,30],
          "radii":[8,8,8,8],"fills":[{"kind":"solid","color":"#0099ff"}]},
        "sibling":{"id":"sibling","kind":"rectangle","width":75,"height":90,"transform":[1,0,0,1,170,100],
          "fills":[{"kind":"solid","color":"#ff9900"}]},
        "fixed":{"id":"fixed","kind":"rectangle","width":90,"height":100,"transform":[1,0,0,1,950,120],
          "fills":[{"kind":"solid","color":"#336699"}]}}})
}
fn large_document() -> serde_json::Value {
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    for i in 0..3500 {
        let id = format!("node-{i:05}");
        children.push(id.clone());
        nodes.insert(
            id.clone(),
            json!({"id":id,"kind":"rectangle","width":5,"height":5,
            "transform":[1,0,0,1,(i%80)*8,(i/80)*8],
            "fills":[{"kind":"solid","color":"#527acc"}],
            "strokes":[{"width":0.5,"paint":{"kind":"solid","color":"#203040"}}]}),
        );
    }
    json!({"schemaVersion":1,"id":"large-prepare","name":"Large prepare",
        "pages":[{"id":"p","name":"Page","children":children,"background":"#ffffff"}],"nodes":nodes})
}
#[test]
fn page_background_support_is_unculled_and_camera_revision_fenced() {
    let mut doc = document();
    doc["nodes"]["frame"]["clip"] = json!(false);
    doc["nodes"]["moving"]["transform"] = json!([1, 0, 0, 1, -900, 30]);
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let mut options = json!({"pageId":"p","width":64,"height":64,"view":{"x":0,"y":0,"zoom":2},
        "grid":false,"transparent":false,"rasterProfile":"figmaSubpixel","gpuPageBackground":true,"gpuViewport":{"x":500000,"y":0,"w":64,"h":64}});
    let first = engine
        .compile_gpu_request(&options.to_string())
        .unwrap()
        .page_paint_rects
        .unwrap();
    // Child outside the frame and another offscreen root both participate.
    assert_eq!(first.len(), 2);
    assert!(first[0][0] < -1700.);
    assert!(first[1][2] > 2000.);
    options["view"]["x"] = json!(17);
    options["view"]["y"] = json!(-9);
    let moved = engine
        .compile_gpu_request(&options.to_string())
        .unwrap()
        .page_paint_rects
        .unwrap();
    for (a, b) in first.iter().zip(&moved) {
        assert_eq!(*b, [a[0] + 17., a[1] - 9., a[2] + 17., a[3] - 9.]);
    }
    doc["nodes"]["fixed"]["transform"] = json!([1, 0, 0, 1, 2000, 120]);
    engine.load_document(&doc.to_string()).unwrap();
    let changed = engine
        .compile_gpu_request(&options.to_string())
        .unwrap()
        .page_paint_rects
        .unwrap();
    assert!(changed[1][0] > 3900.);
    options["transparent"] = json!(true);
    assert!(
        engine
            .compile_gpu_request(&options.to_string())
            .unwrap()
            .page_paint_rects
            .is_none()
    );
    options["transparent"] = json!(false);
    options["grid"] = json!(true);
    assert!(
        engine
            .compile_gpu_request(&options.to_string())
            .unwrap()
            .page_paint_rects
            .is_none()
    );
}
#[test]
fn render_root_scope_matches_hidden_document_without_mutating_source() {
    for profile in ["analytic", "figmaSubpixel"] {
        let doc = document();
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options = json!({"pageId":"p","width":128,"height":128,"view":{"x":3.125,"y":-2.25,"zoom":0.5},
            "transparent":true,"grid":false,"rasterProfile":profile});
        let before = engine
            .compile_gpu_request(&options.to_string())
            .unwrap()
            .into_packet()
            .unwrap();
        let mut selected = options.clone();
        selected["gpuRoots"] = json!(["frame"]);
        let actual = engine
            .compile_gpu_request(&selected.to_string())
            .unwrap()
            .into_packet()
            .unwrap();
        let mut hidden = doc.clone();
        hidden["nodes"]["fixed"]["visible"] = json!(false);
        let mut reference = Engine::new();
        reference.load_document(&hidden.to_string()).unwrap();
        assert_eq!(
            actual,
            reference
                .compile_gpu_request(&options.to_string())
                .unwrap()
                .into_packet()
                .unwrap()
        );
        assert_eq!(
            before,
            engine
                .compile_gpu_request(&options.to_string())
                .unwrap()
                .into_packet()
                .unwrap()
        );
        selected["gpuRoots"] = json!(["moving"]);
        assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
        selected["gpuRoots"] = json!(["frame", "frame"]);
        assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
    }
}
#[test]
fn neutral_group_scope_is_opt_in_and_keeps_world_geometry_and_source_intact() {
    let mut doc = document();
    doc["pages"][0]["children"] = json!(["frame"]);
    doc["nodes"]["frame"]["kind"] = json!("group");
    doc["nodes"]["frame"]["blend"] = json!("normal");
    doc["nodes"]["frame"]["clip"] = json!(false);
    doc["nodes"]["frame"]["fills"] = json!([]);
    doc["nodes"]["frame"]["effects"] = json!([]);
    doc["nodes"]["frame"]["children"] = json!(["moving", "sibling", "fixed"]);
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let options = json!({"pageId":"p","width":128,"height":128,"view":{"x":3.125,"y":-2.25,"zoom":0.5},"transparent":true,"grid":false,"rasterProfile":"figmaSubpixel"});
    let before = engine.compile_gpu_request(&options.to_string()).unwrap();
    let pose = before.nodes["moving"].matrix;
    let packet = before.into_packet().unwrap();
    let mut selected = options.clone();
    selected["gpuRoots"] = json!(["moving"]);
    assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
    selected["gpuNeutralPageGroup"] = json!(true);
    let actual = engine.compile_gpu_request(&selected.to_string()).unwrap();
    assert_eq!(actual.nodes["moving"].matrix, pose);
    let mut hidden = doc.clone();
    hidden["nodes"]["fixed"]["visible"] = json!(false);
    hidden["nodes"]["sibling"]["visible"] = json!(false);
    let mut reference = Engine::new();
    reference.load_document(&hidden.to_string()).unwrap();
    assert_eq!(
        actual.into_packet().unwrap(),
        reference
            .compile_gpu_request(&options.to_string())
            .unwrap()
            .into_packet()
            .unwrap()
    );
    assert_eq!(
        packet,
        engine
            .compile_gpu_request(&options.to_string())
            .unwrap()
            .into_packet()
            .unwrap()
    );
    for field in ["clip", "opacity", "fills", "effects"] {
        let mut changed = doc.clone();
        changed["nodes"]["frame"][field] = match field {
            "clip" => json!(true),
            "opacity" => json!(0.5),
            "fills" => json!([{"kind":"solid","color":"#ffffff"}]),
            _ => json!([{"kind":"blur","radius":2,"color":"#000000"}]),
        };
        engine.load_document(&changed.to_string()).unwrap();
        assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
    }
    let mut masked = doc.clone();
    masked["nodes"]["fixed"]["mask"] = json!(true);
    engine.load_document(&masked.to_string()).unwrap();
    assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
    engine.load_document(&doc.to_string()).unwrap();
    selected["rasterProfile"] = json!("analytic");
    assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
}
#[test]
fn partial_prepare_reuses_large_map_without_changing_packets() {
    for profile in ["analytic", "figmaSubpixel"] {
        let mut doc = large_document();
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options: RenderOptions =
            serde_json::from_value(json!({"pageId":"p","width":514,"height":514,
            "view":{"x":0.125,"y":0.375,"zoom":1.25},"rasterProfile":profile}))
            .unwrap();
        let guard = Rect::new(-1, -1, 1100, 900);
        let region = Rect::new(-1, -1, 514, 514);
        engine
            .compile_gpu_region(&options, region, Some(guard))
            .unwrap();
        assert_eq!(engine.camera_prepare.as_ref().unwrap().prepared.len(), 3500);
        for i in 1..=3 {
            let transform = Transform([1., 0., 0., 1., i as f64 * 0.375, 0.125]);
            doc["nodes"]["node-00000"]["transform"] = json!(transform);
            assert!(
                engine
                    .apply_interaction_transforms(
                        &[("node-00000".into(), transform)].into_iter().collect()
                    )
                    .unwrap()
            );
            let cache = engine.camera_prepare.as_ref().unwrap();
            assert_eq!(cache.prepared.len(), 3499);
            // Do not retain an Arc here: a live external reader legitimately
            // requires copy-on-write. The production compiler owns this map.
            let allocation = Arc::as_ptr(&cache.prepared);
            let actual = engine
                .compile_gpu_region(&options, region, Some(region))
                .unwrap()
                .into_packet()
                .unwrap();
            let mut fresh = Engine::new();
            fresh.load_document(&doc.to_string()).unwrap();
            assert_eq!(
                actual,
                fresh
                    .compile_gpu_region(&options, region, Some(guard))
                    .unwrap()
                    .into_packet()
                    .unwrap()
            );
            assert_eq!(
                allocation,
                Arc::as_ptr(&engine.camera_prepare.as_ref().unwrap().prepared),
                "a one-node translation must not clone all 3499 retained records"
            );
            // The rebuilt map must retain the original outer guard, even
            // when its first consumer requests only the inner crop.
            let outer = Rect::new(511, -1, 514, 514);
            assert_eq!(
                engine
                    .compile_gpu_region(&options, outer, Some(guard))
                    .unwrap()
                    .into_packet()
                    .unwrap(),
                fresh
                    .compile_gpu_region(&options, outer, Some(guard))
                    .unwrap()
                    .into_packet()
                    .unwrap()
            );
        }
    }
}
#[test]
fn partial_prepare_preserves_a_live_shared_reader() {
    let mut doc = large_document();
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let options: RenderOptions =
        serde_json::from_value(json!({"pageId":"p","width":96,"height":96,
        "view":{"x":0.125,"y":0.375,"zoom":1.25}}))
        .unwrap();
    engine.compile_gpu(&options).unwrap();
    let transform = Transform([1., 0., 0., 1., 0.375, 0.125]);
    doc["nodes"]["node-00000"]["transform"] = json!(transform);
    assert!(
        engine
            .apply_interaction_transforms(&[("node-00000".into(), transform)].into_iter().collect())
            .unwrap()
    );
    let reader = engine.camera_prepare.as_ref().unwrap().prepared.clone();
    assert_eq!(reader.len(), 3499);
    assert!(!reader.contains_key("node-00000"));
    let actual = engine.compile_gpu(&options).unwrap().into_packet().unwrap();
    let mut fresh = Engine::new();
    fresh.load_document(&doc.to_string()).unwrap();
    assert_eq!(
        actual,
        fresh.compile_gpu(&options).unwrap().into_packet().unwrap()
    );
    assert_eq!(reader.len(), 3499);
    assert!(!reader.contains_key("node-00000"));
    assert!(!Arc::ptr_eq(
        &reader,
        &engine.camera_prepare.as_ref().unwrap().prepared
    ));
}
#[test]
fn partial_prepare_failure_retries_without_reusing_unfinished_geometry() {
    let mut doc = large_document();
    doc["nodes"]["parent"] = json!({"id":"parent","kind":"group","width":1,"height":1,
        "transform":[10000000,0,0,10000000,0,0],"children":["node-00000"]});
    doc["pages"][0]["children"][0] = json!("parent");
    doc["nodes"]["node-00000"]["transform"] = json!([1, 0, 0, 1, 99999, 0]);
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let options: RenderOptions =
        serde_json::from_value(json!({"pageId":"p","width":96,"height":96,
        "view":{"x":0,"y":0,"zoom":1}}))
        .unwrap();
    engine.compile_gpu(&options).unwrap();
    // Locally valid transforms can exceed the composed precision budget.
    // Two failed compilations must not certify a half-prepared cache.
    let invalid = Transform([1., 0., 0., 1., 100001., 0.]);
    assert!(
        engine
            .apply_interaction_transforms(&[("node-00000".into(), invalid)].into_iter().collect())
            .unwrap()
    );
    for _ in 0..2 {
        assert_eq!(
            engine.compile_gpu(&options).err().unwrap(),
            "Composed transform exceeds precision budget"
        );
        assert!(engine.camera_prepare.as_ref().unwrap().incomplete);
    }
    let valid = Transform([1., 0., 0., 1., 99998., 0.]);
    assert!(
        engine
            .apply_interaction_transforms(&[("node-00000".into(), valid)].into_iter().collect())
            .unwrap()
    );
    doc["nodes"]["node-00000"]["transform"] = json!(valid);
    let actual = engine.compile_gpu(&options).unwrap().into_packet().unwrap();
    let mut fresh = Engine::new();
    fresh.load_document(&doc.to_string()).unwrap();
    assert_eq!(
        actual,
        fresh.compile_gpu(&options).unwrap().into_packet().unwrap()
    );
    assert!(!engine.camera_prepare.as_ref().unwrap().incomplete);
}
#[test]
fn translation_keeps_unaffected_geometry_and_matches_fresh_packets() {
    for profile in ["analytic", "figmaSubpixel"] {
        let mut doc = document();
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options: RenderOptions =
            serde_json::from_value(json!({"pageId":"p","width":514,"height":514,
            "view":{"x":0.125,"y":0.375,"zoom":1.2},"rasterProfile":profile}))
            .unwrap();
        let guard = Rect::new(-1, -1, 1600, 900);
        engine
            .compile_gpu_region(&options, Rect::new(-1, -1, 514, 514), Some(guard))
            .unwrap();
        let fixed = engine.camera_prepare.as_ref().unwrap().prepared["fixed"]
            .fill
            .clone();
        let sibling = engine.camera_prepare.as_ref().unwrap().prepared["sibling"]
            .fill
            .clone();
        for i in 1..=5 {
            doc["nodes"]["moving"]["transform"] =
                json!([1, 0, 0, 1, 20. + i as f64 * 0.375, 30. - i as f64 * 0.25]);
            let patch =
                serde_json::from_value(json!({"nodes":{"moving":doc["nodes"]["moving"]}})).unwrap();
            let damage = engine.apply_document_patch_with_damage(&patch).unwrap();
            assert_eq!(damage.translation_only, Some(true));
            assert!(engine.camera_prepare.as_ref().unwrap().incomplete);
            for x in [-1, 511, 1023] {
                let region = Rect::new(x, -1, 514, 514);
                let actual = engine
                    .compile_gpu_region(
                        &options,
                        region,
                        Some(if x == -1 { region } else { guard }),
                    )
                    .unwrap()
                    .into_packet()
                    .unwrap();
                let mut fresh = Engine::new();
                fresh.load_document(&doc.to_string()).unwrap();
                let expected = fresh
                    .compile_gpu_region(&options, region, Some(guard))
                    .unwrap()
                    .into_packet()
                    .unwrap();
                assert_eq!(actual, expected, "profile={profile},step={i},tile={x}");
            }
            let cache = engine.camera_prepare.as_ref().unwrap();
            assert!(Arc::ptr_eq(&fixed, &cache.prepared["fixed"].fill));
            assert!(Arc::ptr_eq(&sibling, &cache.prepared["sibling"].fill));
            assert!(cache.retained_nodes >= 2);
        }
        // Material edits retain exact coverage, but never the old paint.
        doc["nodes"]["moving"]["fills"][0]["color"] = json!("#ff00ff");
        let patch =
            serde_json::from_value(json!({"nodes":{"moving":doc["nodes"]["moving"]}})).unwrap();
        assert_eq!(
            engine
                .apply_document_patch_with_damage(&patch)
                .unwrap()
                .translation_only,
            None
        );
        assert!(engine.camera_prepare.is_some());
        let mut fresh = Engine::new();
        fresh.load_document(&doc.to_string()).unwrap();
        let region = Rect::new(-1, -1, 514, 514);
        assert_eq!(
            engine
                .compile_gpu_region(&options, region, Some(guard))
                .unwrap()
                .into_packet()
                .unwrap(),
            fresh
                .compile_gpu_region(&options, region, Some(guard))
                .unwrap()
                .into_packet()
                .unwrap()
        );
    }
}
