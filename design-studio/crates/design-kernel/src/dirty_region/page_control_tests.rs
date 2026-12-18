use super::*;
use serde_json::json;
fn document() -> Document {
    serde_json::from_value(json!({"schemaVersion":20,"id":"d","name":"page-proof","pages":[{"id":"p","name":"p","children":["group"],"background":"#fff"}],"nodes":{
    "group":{"id":"group","kind":"group","width":1,"height":1,"transform":[1.25,0.125,-0.375,0.75,1000.125,-928.375],"children":["curve"],"effects":[{"kind":"shadow","radius":3.75,"x":-2.25,"color":"#000000"}]},
    "curve":{"id":"curve","kind":"vector","width":10,"height":10,"transform":[0.5,-0.2,0.125,1.3,-1000.125,928.375],"vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[-20,1]},{"cubic":[-100,30,280,-140,110,80]},{"line":[4,170]},"close"]},"strokes":[{"width":3.25,"paint":{"kind":"solid","color":"#000000"}}],"effects":[{"kind":"gaussian-blur","radius":1.125,"color":"#000000"}]}
}})).unwrap()
}
#[test]
fn page_controls_enclose_original_geometry_with_affine_effects_and_fallbacks() {
    for offset in [0., 2.] {
        let mut d = document();
        d.nodes.get_mut("curve").unwrap().path_offset = offset;
        for scale in [0.001, 0.125, 1., 1.25, 19., 64., 128.] {
            let camera = Transform([scale, 0., 0., scale, 0.25, -0.375]);
            let fonts = Fonts::new();
            let old = subtree_bounds_from(&d, "group", camera, Some(&fonts), true).unwrap();
            let new = page_paint_rects(&d, "p", &fonts, camera).unwrap()[0];
            assert!(
                new[0] <= old[0] && new[1] <= old[1] && new[2] >= old[2] && new[3] >= old[3],
                "offset={offset}, scale={scale}: {new:?} vs {old:?}"
            );
            if offset != 0. {
                assert_eq!(new, old)
            }
        }
    }
}
#[test]
fn covered_output_declines_only_useless_background_sampling() {
    let mut d = document();
    let root = d.nodes.get_mut("group").unwrap();
    root.width = 1000.;
    root.height = 1000.;
    root.transform = Transform::default();
    for scale in [0.125, 1., 19., 64.] {
        for shift in [[0., 0.], [17.25, -9.375]] {
            let camera = Transform([scale, 0., 0., scale, 0., 0.]);
            let output = crate::math::Rect::new(32, 32, 32, 32);
            assert!(!page_background_can_sample(&d, "p", camera, shift, output));
            let full = page_paint_rects(&d, "p", &Fonts::new(), camera).unwrap()[0];
            assert!(
                full[0] + shift[0] <= 32.
                    && full[1] + shift[1] <= 32.
                    && full[2] + shift[0] >= 64.
                    && full[3] + shift[1] >= 64.
            );
            assert!(page_background_can_sample(
                &d,
                "p",
                camera,
                shift,
                crate::math::Rect::new(1000000, 0, 64, 64)
            ));
        }
    }
}
#[test]
fn empty_stage_keeps_disjoint_paint_and_real_white_shapes_remain_paint() {
    let mut d:Document=serde_json::from_value(json!({"schemaVersion":20,"id":"s","name":"s","pages":[{"id":"p","name":"p","children":["stage"],"background":"#ffffff"}],"nodes":{
        "stage":{"id":"stage","kind":"frame","width":10000,"height":10000,"blend":"pass-through","children":["a","b"],"transform":[1.25,0.25,-0.125,0.75,10.125,-8.5]},
        "a":{"id":"a","kind":"rectangle","width":100,"height":100,"fills":[{"kind":"solid","color":"#ffffff"}]},
        "b":{"id":"b","kind":"rectangle","width":100,"height":100,"transform":[1,0,0,1,4000,4000],"fills":[{"kind":"solid","color":"#abcdef"}]}
    }})).unwrap();
    let fonts = Fonts::new();
    let camera = Transform([2., 0., 0., 2., 0.125, 0.375]);
    let sparse = page_paint_rects(&d, "p", &fonts, camera).unwrap();
    assert_eq!(sparse.len(), 2);
    let matrix = camera.concat(d.nodes["stage"].transform);
    let outward = |bounds: [f64; 4]| {
        [
            bounds[0].floor(),
            bounds[1].floor(),
            bounds[2].ceil(),
            bounds[3].ceil(),
        ]
    };
    assert_eq!(
        sparse[0],
        outward(subtree_bounds_from(&d, "a", matrix, Some(&fonts), true).unwrap())
    );
    assert_eq!(
        sparse[1],
        outward(subtree_bounds_from(&d, "b", matrix, Some(&fonts), true).unwrap())
    );
    assert!(page_background_can_sample(
        &d,
        "p",
        camera,
        [0., 0.],
        crate::math::Rect::new(500, 500, 64, 64)
    ));
    // A white rectangle is paint even on a white page: it may occlude a
    // preceding object. Only an empty container's selection box disappears.
    d.nodes.get_mut("stage").unwrap().fills = d.nodes["a"].fills.clone();
    assert_eq!(page_paint_rects(&d, "p", &fonts, camera).unwrap().len(), 1);
    d.nodes.get_mut("stage").unwrap().fills.clear();
    d.nodes.get_mut("stage").unwrap().clip = true;
    assert_eq!(page_paint_rects(&d, "p", &fonts, camera).unwrap().len(), 1);
}
#[test]
fn cancelled_page_proof_stops_before_curve_expansion() {
    let d = document();
    let fonts = Fonts::new();
    let stopped = crate::render_cancellation::with_probe(
        || true,
        || page_paint_rects(&d, "p", &fonts, Transform::default()),
    );
    assert!(stopped.is_none());
    assert!(page_paint_rects(&d, "p", &fonts, Transform::default()).is_some());
}
#[test]
fn indexed_leaf_pose_damage_matches_full_patch_damage_with_background_blurs() {
    let doc:Document=serde_json::from_value(json!({
        "schemaVersion":20,"id":"d","name":"blurs",
        "pages":[{"id":"p","name":"p","children":["board"],"background":"#ffffff"}],
        "nodes":{
            "board":{"id":"board","kind":"frame","width":1000,"height":1000,"clip":true,"children":["grp","blur1","blur2","far"]},
            "grp":{"id":"grp","kind":"group","width":200,"height":200,"children":["leaf"]},
            "leaf":{"id":"leaf","kind":"rectangle","width":40,"height":40,"transform":[1,0,0,1,50,50],"fills":[{"kind":"solid","color":"#ff0000"}]},
            "blur1":{"id":"blur1","kind":"rectangle","width":120,"height":120,"transform":[1,0,0,1,150,150],"fills":[{"kind":"solid","color":"#00000033"}],"effects":[{"kind":"background-blur","radius":12,"visible":true,"color":"#000000"}]},
            "blur2":{"id":"blur2","kind":"rectangle","width":120,"height":120,"transform":[1,0,0,1,240,150],"fills":[{"kind":"solid","color":"#00000033"}],"effects":[{"kind":"background-blur","radius":12,"visible":true,"color":"#000000"}]},
            "far":{"id":"far","kind":"rectangle","width":50,"height":50,"transform":[1,0,0,1,800,800],"fills":[{"kind":"solid","color":"#00000033"}],"effects":[{"kind":"background-blur","radius":10,"visible":true,"color":"#000000"}]}
        }
    })).unwrap();
    let fonts = Fonts::new();
    let index = crate::render_index::RenderIndex::new(&doc);
    // Move leaf into blur1 (which chains into blur2, while far stays untouched)
    let moved_t = Transform([1., 0., 0., 1., 170., 170.]);
    let mut after = doc.clone();
    after.nodes.get_mut("leaf").unwrap().transform = moved_t;
    let patch = crate::editing::DocumentPatch::between(&doc, &after).unwrap();
    let expected = patch_damage_with_fonts(&doc, &after, &patch, &fonts);
    let fast = resolved_leaf_pose_damage_indexed(
        &doc,
        &index,
        &BTreeMap::from([("leaf".into(), moved_t)]),
        &fonts,
    )
    .unwrap();
    assert_eq!(fast.full, expected.full);
    assert_eq!(fast.bounds, expected.bounds);
    assert_eq!(fast.rects, expected.rects);
    assert_eq!(fast.translation_only, Some(true));
    assert_eq!(fast.rects.as_ref().unwrap().len(), 4);
    // Moving the board container that contains background-blurs must fail closed (None)
    assert!(
        resolved_leaf_pose_damage_indexed(
            &doc,
            &index,
            &BTreeMap::from([("board".into(), Transform([1., 0., 0., 1., 10., 0.]))]),
            &fonts
        )
        .is_none()
    );
    // Adding noise makes RenderIndex::preserved_by reject and indexed damage return None
    let mut noisy = doc.clone();
    noisy.nodes.get_mut("far").unwrap().effects.push(
        serde_json::from_value(json!({"kind":"noise","radius":2,"visible":true,"color":"#000000"}))
            .unwrap(),
    );
    assert!(!crate::render_index::RenderIndex::preserved_by(
        &doc,
        &crate::editing::DocumentPatch::between(&doc, &noisy).unwrap()
    ));
    let noisy_idx = crate::render_index::RenderIndex::new(&noisy);
    assert!(
        resolved_leaf_pose_damage_indexed(
            &noisy,
            &noisy_idx,
            &BTreeMap::from([("leaf".into(), moved_t)]),
            &fonts
        )
        .is_none()
    );
}

#[test]
fn indexed_pose_damage_handles_500_moved_leaves_and_matches_full_patch_damage() {
    let mut nodes = serde_json::Map::new();
    let mut group_children = Vec::with_capacity(2000);
    for i in 0..2000 {
        let id = format!("leaf-{i:04}");
        let kind = if i % 3 == 0 { "ellipse" } else { "rectangle" };
        let x = (i % 40) as f64 * 32.0;
        let y = 300.0 + (i / 40) as f64 * 28.0;
        nodes.insert(
            id.clone(),
            json!({
                "id": id,
                "kind": kind,
                "width": 25.0,
                "height": 20.0,
                "transform": [1.0, 0.0, 0.0, 1.0, x, y],
                "fills": [{"kind": "solid", "color": "#3366ff"}]
            }),
        );
        group_children.push(id);
    }
    nodes.insert(
        "grp".into(),
        json!({
            "id": "grp",
            "kind": "group",
            "width": 1400.0,
            "height": 1800.0,
            "children": group_children
        }),
    );
    nodes.insert(
        "board".into(),
        json!({
            "id": "board",
            "kind": "frame",
            "width": 1600.0,
            "height": 2000.0,
            "clip": true,
            "children": ["grp"]
        }),
    );
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 3,
        "id": "d-500",
        "name": "d-500",
        "pages": [{"id": "p", "name": "p", "children": ["board"], "background": "#ffffff"}],
        "nodes": nodes
    }))
    .unwrap();
    let fonts = Fonts::new();
    let index = crate::render_index::RenderIndex::new(&doc);
    let mut after = doc.clone();
    let mut transforms = BTreeMap::new();
    for i in 0..500 {
        let id = format!("leaf-{i:04}");
        let mut t = doc.nodes[&id].transform;
        t.0[4] += 48.0;
        t.0[5] += 36.0;
        after.nodes.get_mut(&id).unwrap().transform = t;
        transforms.insert(id, t);
    }
    let patch = crate::editing::DocumentPatch::between(&doc, &after).unwrap();
    let expected = patch_damage_with_fonts(&doc, &after, &patch, &fonts);
    let fast = resolved_leaf_pose_damage_indexed(&doc, &index, &transforms, &fonts)
        .expect("500-leaf translation must stay on indexed pose damage fast path");
    assert_eq!(fast.full, expected.full);
    assert_eq!(fast.bounds, expected.bounds);
    assert_eq!(fast.rects, expected.rects);
    assert_eq!(fast.translation_only, Some(true));
}
