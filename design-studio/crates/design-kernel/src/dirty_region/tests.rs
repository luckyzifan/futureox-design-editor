use super::outlined_leaf::outlined_stroke_pose_bounds;
use super::*;
use serde_json::json;

fn patch(before: &Document, after: &Document) -> crate::editing::DocumentPatch {
    crate::editing::DocumentPatch::between(before, after).unwrap()
}

#[test]
fn page_shape_uses_exact_bytes_and_bounded_damage_in_both_directions() {
    for kind in ["rectangle", "ellipse"] {
        let mut before = document(json!(["a", "b"]));
        let mut after = before.clone();
        let id = "新增\"形状".to_string();
        let mut leaf = before.nodes["b"].clone();
        leaf.id = id.clone();
        leaf.kind = kind.into();
        leaf.transform = Transform([1., 0., 0., 1., 23.25, 19.5]);
        after.nodes.insert(id.clone(), leaf);
        after.pages[0].children.push(id.clone());
        before.nodes.share();
        after.nodes.share();
        for (old, new) in [(&before, &after), (&after, &before)] {
            let delta = patch(old, new);
            let damage = patch_damage(old, new, &delta);
            assert!(!damage.full, "{damage:?}");
            let [x, y, w, h] = damage.bounds.unwrap();
            assert!(x <= 23.25 && y <= 19.5 && x + w >= 63.25 && y + h >= 59.5);
            assert!(w < 100. && h < 100.);
            let bytes = serde_json::to_vec(old).unwrap().len();
            let applied = delta.apply_local_with_size(old, bytes).unwrap().unwrap();
            let (actual, size) = applied.into_parts();
            assert_eq!(size, serde_json::to_vec(new).unwrap().len());
            assert_eq!(actual, *new);
            assert!(actual.nodes.ptr_eq_node(&old.nodes, "a"));
        }
        after.pages[0].children.reverse();
        let mixed = patch(&before, &after);
        assert!(patch_damage(&before, &after, &mixed).full);
        assert!(mixed.apply_local_with_size(&before, 0).unwrap().is_none());
        after.pages[0].children.reverse();
        after.nodes.get_mut(&id).unwrap().mask = true;
        let masked = patch(&before, &after);
        assert!(patch_damage(&before, &after, &masked).full);
        assert!(masked.apply_local_with_size(&before, 0).unwrap().is_none());
    }
}

#[test]
fn passive_sketch_blur_moves_its_coverage_and_still_invalidates_later_readers() {
    let mut before = document(json!(["a", "b"]));
    before.nodes.get_mut("a").unwrap().effects = vec![
        serde_json::from_value(json!({
            "kind": "background-blur", "radius": 30., "color": "#000000", "sketchBackdrop": true
        }))
        .unwrap(),
    ];
    let moved = |doc: &Document| {
        let mut after = doc.clone();
        after.nodes.get_mut("a").unwrap().transform = Transform([0., 1., -1., 0., 110., 24.]);
        patch_damage(doc, &after, &patch(doc, &after))
    };
    let mut plain = before.clone();
    plain.nodes.get_mut("a").unwrap().effects.clear();
    let direct = moved(&before);
    assert_eq!(direct.bounds, moved(&plain).bounds);
    assert_eq!(direct.rects, moved(&plain).rects);
    assert_eq!(direct.bounds, Some([22., 22., 90., 64.]));
    add_background_blur(&mut before, "reader", 108., 80.);
    let expanded = moved(&before).bounds.unwrap();
    assert!(expanded[0] + expanded[2] > 112.);
    let mut extra = plain.clone();
    extra.nodes.get_mut("a").unwrap().effects = before.nodes["a"].effects.clone();
    extra.nodes.get_mut("a").unwrap().effects.push(
        serde_json::from_value(json!({
            "kind": "shadow", "radius": 15., "x": 40., "color": "#000000"
        }))
        .unwrap(),
    );
    assert!(moved(&extra).bounds.unwrap()[2] > 90.);
}

#[test]
fn sketch_backdrop_endpoint_motion_dirties_output_but_keeps_downstream_reads() {
    let mut before = document(json!(["a", "b"]));
    before.nodes.get_mut("a").unwrap().effects = vec![serde_json::from_value(json!({
        "kind": "background-blur", "radius": 14., "color": "#000000", "sketchBackdrop": true,
        "gradientBlur": {"start": [0., 0.], "end": [60., 0.], "startCount": 1., "endCount": 1., "smooth": false,
            "sketch": {"shape": "linear", "ellipse": 0., "stops": [{"offset": 0., "strength": 0.3}, {"offset": 1., "strength": 1.}]}}
    })).unwrap()];
    let move_endpoint = |document: &Document| {
        let mut next = document.clone();
        next.nodes.get_mut("a").unwrap().effects[0]
            .gradient_blur
            .as_mut()
            .unwrap()
            .end = [55., 12.];
        next
    };
    let fonts = Fonts::new();
    let next = move_endpoint(&before);
    let damage = resolved_material_damage(&before, &patch(&before, &next), &fonts);
    assert_eq!(damage.bounds, Some([22., 22., 64., 44.]));
    add_background_blur(&mut before, "reader", 88., 80.);
    let next = move_endpoint(&before);
    let expanded = resolved_material_damage(&before, &patch(&before, &next), &fonts);
    let source_right = damage.bounds.unwrap()[0] + damage.bounds.unwrap()[2];
    let expanded_right =
        expanded.bounds.expect("downstream blur stays bounded")[0] + expanded.bounds.unwrap()[2];
    assert!(
        expanded_right > source_right + 4.,
        "a later blur that samples the edit is repainted, source {source_right} expanded {expanded_right}"
    );
}

#[test]
fn managed_source_metadata_is_local_but_resource_and_raster_changes_are_full() {
    let mut before = document(json!(["a", "b"]));
    before.color_management = Some(Default::default());
    before.design_system = Some(
        serde_json::from_value(json!({
            "sketchContainers": {"nodeMetadata": {"a": {"source": "preserved"}}}
        }))
        .unwrap(),
    );
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let local = patch_damage(&before, &after, &patch(&before, &after));
    assert!(
        !local.full,
        "unchanged color and source metadata do not propagate a translation"
    );
    assert!(local.bounds.unwrap()[2] < 100.);

    let mut renamed = before.clone();
    renamed.name = "renamed".into();
    let clean = patch_damage(&before, &renamed, &patch(&before, &renamed));
    assert!(!clean.full);
    assert!(clean.bounds.is_none());
    for field in [
        "fonts",
        "colorManagement",
        "designSystem",
        "pages",
        "rasterProfile",
    ] {
        let mut changed = patch(&before, &after);
        changed.fields.insert(field.into(), json!(null));
        assert!(patch_damage(&before, &after, &changed).full, "{field}");
    }
    let mut styled = after.clone();
    styled
        .nodes
        .get_mut("b")
        .unwrap()
        .style_refs
        .insert("fill".into(), "shared".into());
    // A reference on an *unedited* node cannot propagate this edit: the
    // shared style itself lives in the design system, whose diff already
    // takes the full path above.
    let referenced = patch_damage(&before, &styled, &patch(&before, &styled));
    assert!(
        !referenced.full,
        "an unedited node's style reference does not globalize a local edit"
    );
}

#[test]
fn autolayout_elsewhere_does_not_globalize_a_local_edit() {
    let mut before = document(json!(["a", "b"]));
    before.nodes.insert(
        "stack".into(),
        serde_json::from_value(json!({
            "id":"stack","kind":"frame","width":200.,"height":300.,
            "transform":[1.,0.,0.,1.,500.,20.],
            "fills":[{"kind":"solid","color":"#ffffff"}],
            "children":["s1","s2"]
        }))
        .unwrap(),
    );
    before.nodes.insert(
        "s1".into(),
        serde_json::from_value(json!({
            "id":"s1","kind":"rectangle","width":40.,"height":40.,
            "transform":[1.,0.,0.,1.,0.,0.],
            "fills":[{"kind":"solid","color":"#8844cc"}]
        }))
        .unwrap(),
    );
    before.nodes.insert(
        "s2".into(),
        serde_json::from_value(json!({
            "id":"s2","kind":"rectangle","width":40.,"height":40.,
            "transform":[1.,0.,0.,1.,0.,0.],
            "fills":[{"kind":"solid","color":"#44cc88"}]
        }))
        .unwrap(),
    );
    before.nodes.get_mut("stack").unwrap().layout = Some(Box::new(crate::layout::Layout {
        mode: crate::layout::Flow::Vertical,
        ..Default::default()
    }));
    before.pages[0].children.push("stack".into());
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(
        !damage.full,
        "an auto-layout frame outside the edited subtree cannot move its pixels"
    );
    assert!(damage.bounds.unwrap()[2] < 100.);
    assert_changed_pixels_inside(&before, &after, damage, None);
}

#[test]
fn damage_index_ignores_cold_asset_pages() {
    let mut before = document(json!(["a", "b"]));
    let mut cold = Vec::new();
    for index in 0..200 {
        let id = format!("asset{index}");
        cold.push(id.clone());
        before.nodes.insert(
            id.clone(),
            serde_json::from_value(json!({
                "id": id, "kind": "rectangle", "width": 8., "height": 8.,
                "fills": [{"kind": "solid", "color": "#cccccc"}]
            }))
            .unwrap(),
        );
    }
    before.pages.push(crate::scene::Page {
        guides: Vec::new(),
        variable_modes: Default::default(),
        id: "assets".into(),
        name: "assets".into(),
        children: cold,
        background: "#ffffff".into(),
    });
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().fills[0].color = "#112233".into();
    INDEXED_NODES.with(|count| count.set(0));
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    let indexed = INDEXED_NODES.with(|count| count.get());
    assert!(!damage.full, "{}", damage.reason.unwrap_or("local"));
    assert!(indexed < 40, "cold asset pages were indexed: {indexed}");
    assert_changed_pixels_inside(&before, &after, damage, None);
}

#[test]
fn geometry_edit_inside_autolayout_frame_stays_full() {
    let mut before = document(json!(["a", "b"]));
    before.nodes.insert(
        "stack".into(),
        serde_json::from_value(json!({
            "id":"stack","kind":"frame","width":200.,"height":300.,
            "transform":[1.,0.,0.,1.,20.,20.],
            "fills":[{"kind":"solid","color":"#ffffff"}],
            "children":["s1"]
        }))
        .unwrap(),
    );
    before.nodes.insert(
        "s1".into(),
        serde_json::from_value(json!({
            "id":"s1","kind":"rectangle","width":40.,"height":40.,
            "transform":[1.,0.,0.,1.,0.,0.],
            "fills":[{"kind":"solid","color":"#8844cc"}]
        }))
        .unwrap(),
    );
    before.nodes.get_mut("stack").unwrap().layout = Some(Box::new(crate::layout::Layout {
        mode: crate::layout::Flow::Vertical,
        ..Default::default()
    }));
    before.pages[0].children.push("stack".into());
    // Resizing a child reflows the stack's siblings and possibly the
    // frame itself: bounded subtree damage cannot express that.
    let mut after = before.clone();
    after.nodes.get_mut("s1").unwrap().height = 120.;
    assert!(patch_damage(&before, &after, &patch(&before, &after)).full);
}

#[test]
fn paint_edit_outside_layout_chains_is_bounded_even_with_layout_in_the_document() {
    let mut before = document(json!(["a", "b"]));
    before.nodes.insert(
        "stack".into(),
        serde_json::from_value(json!({
            "id":"stack","kind":"frame","width":200.,"height":300.,
            "transform":[1.,0.,0.,1.,600.,20.],
            "fills":[{"kind":"solid","color":"#ffffff"}],
            "children":["s1"]
        }))
        .unwrap(),
    );
    before.nodes.insert(
        "s1".into(),
        serde_json::from_value(json!({
            "id":"s1","kind":"rectangle","width":40.,"height":40.,
            "transform":[1.,0.,0.,1.,0.,0.],
            "fills":[{"kind":"solid","color":"#8844cc"}]
        }))
        .unwrap(),
    );
    before.nodes.get_mut("stack").unwrap().layout = Some(Box::new(crate::layout::Layout {
        mode: crate::layout::Flow::Vertical,
        ..Default::default()
    }));
    before.pages[0].children.push("stack".into());
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().fills[0].color = "#cc4488".into();
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(
        !damage.full,
        "a repaint outside every layout chain stays local even though the document contains an auto-layout frame"
    );
    let bounds = damage.bounds.unwrap();
    assert!(
        bounds[0] < 30. && bounds[0] + bounds[2] > 80.,
        "damage hugs the repainted rectangle: {bounds:?}"
    );
    assert_changed_pixels_inside(&before, &after, damage, None);
    // The same paint change on the child INSIDE the stack keeps the full
    // path: the solver positions children, so authored subtree bounds
    // cannot certify rendered pixels under a layout ancestor.
    let mut inside = before.clone();
    inside.nodes.get_mut("s1").unwrap().fills[0].color = "#cc4488".into();
    assert!(patch_damage(&before, &inside, &patch(&before, &inside)).full);
}

#[test]
fn component_definition_edits_are_full_but_instance_edits_stay_local() {
    let mut before = document(json!(["a", "b"]));
    before.nodes.get_mut("a").unwrap().component = Some(
        serde_json::from_value(json!({
            "variants": {}, "properties": {}
        }))
        .unwrap(),
    );
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    assert!(
        patch_damage(&before, &after, &patch(&before, &after)).full,
        "every instance mirrors a component definition edit"
    );
    let mut instance_doc = document(json!(["a", "b"]));
    instance_doc.nodes.insert(
        "main".into(),
        serde_json::from_value(json!({
            "id":"main","kind":"frame","width":60.,"height":40.,
            "transform":[1.,0.,0.,1.,24.,500.],
            "fills":[{"kind":"solid","color":"#4477dd"}],
            "component":{"variants":{},"properties":{}}
        }))
        .unwrap(),
    );
    instance_doc.pages[0].children.push("main".into());
    instance_doc.nodes.get_mut("b").unwrap().instance = Some(
        serde_json::from_value(json!({
            "componentId": "main", "overrides": {}, "propertyValues": {}
        }))
        .unwrap(),
    );
    // Component resolution mirrors the definition into the instance, so
    // the instance's own authored fills do not rasterize; a plain-node
    // edit in the same document must stay bounded regardless.
    let mut instance_after = instance_doc.clone();
    instance_after.nodes.get_mut("a").unwrap().fills[0].color = "#112233".into();
    let damage = patch_damage(
        &instance_doc,
        &instance_after,
        &patch(&instance_doc, &instance_after),
    );
    assert!(
        !damage.full,
        "instances elsewhere in the document do not globalize a plain edit"
    );
    assert_changed_pixels_inside(&instance_doc, &instance_after, damage, None);
}

#[test]
fn connector_attached_to_an_edited_subtree_is_full() {
    let mut before = document(json!(["a", "b"]));
    before.nodes.insert(
        "wire".into(),
        serde_json::from_value(json!({
            "id":"wire","kind":"rectangle","width":60.,"height":4.,
            "transform":[1.,0.,0.,1.,200.,200.],
            "fills":[],"strokes":[{"width":2.,"paint":{"kind":"solid","color":"#333333"},"visible":true,"aligned":"center"}],
            "connector":{"from":{"point":{"x":10.,"y":10.},"nodeId":"a"},
                          "to":{"point":{"x":90.,"y":10.},"nodeId":"b"},
                          "style":"straight"}
        }))
        .unwrap(),
    );
    before.pages[0].children.push("wire".into());
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    assert!(
        patch_damage(&before, &after, &patch(&before, &after)).full,
        "moving an attached endpoint reroutes the connector outside the subtree"
    );
    // The same document with the wire attached only to untouched nodes
    // keeps the local proof.
    let mut detached = before.clone();
    let connector = detached.nodes.get_mut("wire").unwrap();
    connector.connector = Some(
        serde_json::from_value(json!({
            "from":{"point":{"x":10.,"y":10.},"nodeId":"b"},
            "to":{"point":{"x":90.,"y":10.},"nodeId":"b"},
            "style":"straight"
        }))
        .unwrap(),
    );
    let mut detached_after = detached.clone();
    detached_after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let damage = patch_damage(
        &detached,
        &detached_after,
        &patch(&detached, &detached_after),
    );
    assert!(!damage.full);
    assert!(damage.bounds.unwrap()[2] < 100.);
}

#[test]
fn curve_geometry_outside_selection_box_is_included_in_local_damage() {
    let mut before = document(json!(["a", "b"]));
    before.schema_version = 5;
    let node = before.nodes.get_mut("a").unwrap();
    node.kind = "vector".into();
    node.width = 1.;
    node.height = 1.;
    node.network = Some(
        serde_json::from_value(json!({
            "vertices": [{"id":"v0","x":80.,"y":0.},{"id":"v1","x":120.,"y":0.},
                {"id":"v2","x":100.,"y":30.}],
            "edges": [{"id":"e0","from":"v0","to":"v1"},
                {"id":"e1","from":"v1","to":"v2"},{"id":"e2","from":"v2","to":"v0"}]
        }))
        .unwrap(),
    );
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(!damage.full);
    let b = damage.bounds.unwrap();
    assert!(
        b[0] + b[2] >= 168.,
        "actual path extent plus new transform: {b:?}"
    );
    assert_changed_pixels_inside(&before, &after, damage, None);
}

#[test]
fn actual_loaded_font_bounds_cover_unwrapped_glyphs_and_changed_pixels() {
    let bytes = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap();
    let mut fonts = Fonts::new();
    fonts.load(&bytes).unwrap();
    let mut before = document(json!(["a", "b"]));
    before.schema_version = 5;
    before.color_management = Some(Default::default());
    let node = before.nodes.get_mut("a").unwrap();
    node.kind = "text".into();
    node.text = "MMMMMM".into();
    node.font_size = 24.;
    node.width = 1.;
    node.height = 1.;
    node.text_style = Some(serde_json::from_value(json!({"wrap":false})).unwrap());
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let patch = patch(&before, &after);
    assert!(
        patch_damage(&before, &after, &patch).full,
        "missing actual font cannot certify logical text bounds"
    );
    let damage = patch_damage_with_fonts(&before, &after, &patch, &fonts);
    assert!(!damage.full);
    assert!(
        damage.bounds.unwrap()[2] > 100.,
        "glyphs overflow their 1-unit selection box"
    );
    assert_changed_pixels_inside(&before, &after, damage, Some(&bytes));
}

fn add_background_blur(doc: &mut Document, id: &str, x: f64, width: f64) {
    doc.schema_version = 5;
    doc.nodes.insert(
        id.into(),
        serde_json::from_value(json!({
            "id":id,"kind":"rectangle","width":width,"height":60.,
            "transform":[1.,0.,0.,1.,x,20.],
            "fills":[{"kind":"solid","color":"#ffffff","opacity":0.2}],
            "effects":[{"kind":"background-blur","radius":8.,"color":"#000000"}]
        }))
        .unwrap(),
    );
    doc.pages[0].children.push(id.into());
}

#[test]
fn analytic_text_pose_uses_both_shaped_outlines_and_preserves_later_reads() {
    let bytes = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap();
    let mut fonts = Fonts::new();
    fonts.load(&bytes).unwrap();
    let mut doc = document(json!(["a"]));
    let node = doc.nodes.get_mut("a").unwrap();
    node.kind = "text".into();
    node.text = "MMMMMM".into();
    node.font_size = 24.;
    // Overhang the narrow axis, leave unpainted space on the tall axis.
    node.width = 1.;
    node.height = 400.;
    node.text_style = Some(serde_json::from_value(json!({"wrap":false})).unwrap());
    let path = fonts.node_path_shared(node).unwrap();
    let initial = node.transform;
    add_background_blur(&mut doc, "later", 40., 80.);
    doc.nodes.get_mut("later").unwrap().effects[0].sketch_backdrop = true;
    let parents = crate::render_index::Parents::new(&doc);
    let rotated = Transform([0., 1., -1., 0., 40., 56.]);
    let proof = |d: &Document, f: &Fonts| analytic_display_damage(d, &parents, "a", rotated, 8., f);
    assert!(proof(&doc, &Fonts::new()).is_none());
    let damage = proof(&doc, &fonts).unwrap();
    assert_eq!(damage.reads.len(), 1);
    assert!(damage.direct[0][2] > 60. && damage.direct[0][3] < 50.);
    assert!(damage.direct[1][2] < 50. && damage.direct[1][3] > 60.);
    for (transform, [x, y, w, h]) in [initial, rotated].into_iter().zip(damage.direct) {
        let ink = crate::bounds::path_bounds(&path, transform).unwrap();
        assert!(x < ink.x && y < ink.y);
        assert!(x + w > ink.x + ink.width && y + h > ink.y + ink.height);
    }
    let reader = doc.nodes["later"].effects.clone();
    doc.nodes.get_mut("a").unwrap().effects = reader;
    assert!(proof(&doc, &fonts).is_none());
}

#[test]
fn analytic_display_uses_resolved_footprints_and_declines_unknown_readers() {
    let mut doc = document(json!(["a"]));
    doc.nodes.get_mut("a").unwrap().kind = "vector".into();
    add_background_blur(&mut doc, "near", 50., 80.);
    add_background_blur(&mut doc, "far", 110., 80.);
    add_background_blur(&mut doc, "earlier", 40., 80.);
    doc.pages[0].children.rotate_right(1);
    for id in ["earlier", "near", "far"] {
        doc.nodes.get_mut(id).unwrap().effects[0].sketch_backdrop = true;
    }
    let parents = crate::render_index::Parents::new(&doc);
    let moved = Transform([1., 0., 0., 1., 40., 56.]);
    let fonts = Fonts::new();
    let rotated = Transform([0., 1., -1., 0., 40., 56.]);
    assert!(analytic_display_damage(&doc, &parents, "a", rotated, 1., &fonts).is_none());
    let damage = analytic_display_damage(&doc, &parents, "a", moved, 1., &fonts).unwrap();
    assert_eq!(damage.direct, [[22., 22., 64., 44.], [38., 54., 64., 44.]]);
    assert_eq!(
        damage
            .reads
            .iter()
            .map(|read| read.bounds[0])
            .collect::<Vec<_>>(),
        [48., 108.]
    );
    doc.nodes.get_mut("far").unwrap().effects[0].sketch_backdrop = false;
    assert!(analytic_display_damage(&doc, &parents, "a", moved, 1., &fonts).is_none());
}

#[test]
fn last_stroke_does_not_repaint_an_earlier_blur_but_mixed_edits_do() {
    let mut before = document(json!(["a", "b"]));
    let layer = before.nodes.get_mut("a").unwrap();
    layer.width = 440.;
    layer.height = 220.;
    layer.effects = vec![
        serde_json::from_value(json!({
            "kind":"background-blur","radius":24.,"visible":true,"color":"#000000"
        }))
        .unwrap(),
    ];
    let mut after = before.clone();
    after.nodes.insert(
        "ink".into(),
        serde_json::from_value(json!({
            "id":"ink","kind":"vector","width":24.,"height":20.,
            "transform":[1.,0.,0.,1.,200.,100.],
            "network":{"vertices":[{"id":"s","x":0.,"y":0.},{"id":"e","x":24.,"y":20.}],
                "edges":[{"id":"edge","from":"s","to":"e"}]},
            "strokes":[{"paint":{"kind":"solid","color":"#000000"},"width":4.,
                "cap":"round","align":"center","join":"round"}]
        }))
        .unwrap(),
    );
    after.pages[0].children.push("ink".into());
    for (old, new) in [(&before, &after), (&after, &before)] {
        let delta = patch(old, new);
        assert!(isolated_page_stroke(old, new, &delta));
        let damage = patch_damage(old, new, &delta);
        assert!(!damage.full);
        let [x, y, w, h] = damage.bounds.unwrap();
        assert!(x <= 200. && y <= 100. && x + w >= 224. && y + h >= 120.);
        assert!(w < 100. && h < 100., "{damage:?}");
    }
    // A stroke below the reader is not the same paint-order proof.
    after.pages[0].children.rotate_right(1);
    let delta = patch(&before, &after);
    assert!(!isolated_page_stroke(&before, &after, &delta));
    let damage = patch_damage(&before, &after, &delta);
    assert!(damage.full || damage.bounds.unwrap()[2] >= 100.);
    after.pages[0].children.rotate_left(1);
    after.nodes.get_mut("b").unwrap().opacity = 0.25;
    let delta = patch(&before, &after);
    assert!(!isolated_page_stroke(&before, &after, &delta));
    let damage = patch_damage(&before, &after, &delta);
    assert!(damage.full || damage.bounds.unwrap()[2] >= 200.);
}

#[test]
fn artboard_stroke_append_and_undo_keep_the_same_local_paint_footprint() {
    let mut before = document(json!(["board"]));
    before.nodes.insert(
        "board".into(),
        serde_json::from_value(json!({
            "id":"board","kind":"frame","width":1600.,"height":900.,"clip":true,
            "fills":[{"kind":"solid","color":"#ffffff"}],"children":["a","b"],
            "transform":[1.,0.,0.,1.,40.,60.]
        }))
        .unwrap(),
    );
    let mut after = before.clone();
    after.nodes.insert(
        "ink".into(),
        serde_json::from_value(json!({
            "id":"ink","kind":"vector","width":24.,"height":20.,
            "transform":[1.,0.,0.,1.,200.,100.],
            "network":{"vertices":[{"id":"s","x":0.,"y":0.},{"id":"e","x":24.,"y":20.}],
                "edges":[{"id":"edge","from":"s","to":"e"}]},
            "strokes":[{"paint":{"kind":"solid","color":"#000000"},"width":4.,
                "cap":"round","align":"center","join":"round"}]
        }))
        .unwrap(),
    );
    after
        .nodes
        .get_mut("board")
        .unwrap()
        .children
        .push("ink".into());
    let mut prior = None;
    for (a, b) in [(&before, &after), (&after, &before)] {
        let delta = patch(a, b);
        assert_eq!(stroke_list_only_frame(a, b, &delta), Some("board"));
        let damage = patch_damage(a, b, &delta);
        assert!(!damage.full);
        let [x, y, w, h] = damage.bounds.unwrap();
        assert!(x <= 240. && y <= 160. && x + w >= 264. && y + h >= 180.);
        assert!(w < 200. && h < 200.);
        if let Some(old) = prior {
            assert_eq!(damage.bounds, old);
        }
        prior = Some(damage.bounds);
    }
    // Any simultaneous change to the board, or an existing mask chain,
    // must retain the ordinary structural invalidation.
    for variant in 0..5 {
        let mut a = before.clone();
        let mut b = after.clone();
        match variant {
            0 => b.nodes.get_mut("board").unwrap().width += 10.,
            1 => b.nodes.get_mut("board").unwrap().children.swap(0, 2),
            2 => {
                for doc in [&mut a, &mut b] {
                    doc.nodes.get_mut("a").unwrap().mask = true;
                }
            }
            3 => {
                for doc in [&mut a, &mut b] {
                    doc.nodes.get_mut("board").unwrap().clip = false;
                }
            }
            _ => {
                for doc in [&mut a, &mut b] {
                    doc.nodes.get_mut("board").unwrap().opacity = 0.5;
                }
            }
        }
        let delta = patch(&a, &b);
        assert!(stroke_list_only_frame(&a, &b, &delta).is_none());
        let damage = patch_damage(&a, &b, &delta);
        assert!(damage.full || damage.bounds.is_some_and(|r| r[2] >= 1600.));
    }
}

#[test]
fn multiboard_frame_stroke_append_is_local_and_matches_the_general_damage_path() {
    let mut before = document(json!(["board", "second"]));
    before.nodes.insert(
        "board".into(),
        serde_json::from_value(json!({
            "id":"board","kind":"frame","width":760.,"height":560.,"clip":true,
            "fills":[{"kind":"solid","color":"#ffffff"}],"children":["a","b"],
            "transform":[1.,0.,0.,1.,820.,0.]
        }))
        .unwrap(),
    );
    before.nodes.insert(
        "second".into(),
        serde_json::from_value(json!({
            "id":"second","kind":"frame","width":300.,"height":300.,"clip":true,
            "fills":[{"kind":"solid","color":"#ffffff"}],"children":[],"transform":[1.,0.,0.,1.,1700.,0.]
        }))
        .unwrap(),
    );
    let mut after = before.clone();
    after.nodes.insert(
        "ink".into(),
        serde_json::from_value(json!({
            "id":"ink","kind":"vector","width":120.,"height":60.,
            "transform":[1.,0.,0.,1.,40.,50.],
            "network":{"vertices":[{"id":"s","x":0.,"y":0.},{"id":"e","x":120.,"y":60.}],
                "edges":[{"id":"edge","from":"s","to":"e"}]},
            "strokes":[{"paint":{"kind":"solid","color":"#000000"},"width":4.,
                "cap":"round","align":"center","join":"round"}]
        }))
        .unwrap(),
    );
    after
        .nodes
        .get_mut("board")
        .unwrap()
        .children
        .push("ink".into());
    let fonts = Fonts::new();
    for (a, b) in [(&before, &after), (&after, &before)] {
        let delta = patch(a, b);
        assert_eq!(stroke_list_only_frame(a, b, &delta), Some("board"));
        let facts = DamageFacts::of_document(a).admitting_patch(&delta);
        assert!(
            facts.no_connectors
                && facts.no_glass
                && facts.no_background_blurs
                && facts.no_patterns
                && facts.no_repeats
        );
        let fast = patch_damage_impl(a, b, &delta, Some(&fonts), false, facts);
        let general = patch_damage_impl(a, b, &delta, Some(&fonts), false, DamageFacts::UNKNOWN);
        assert_eq!(fast, general);
        assert!(!fast.full);
        let [x, y, w, h] = fast.bounds.unwrap();
        // World-space stroke footprint (board at x=820, stroke at 40,50, size 120x60 + stroke margin).
        assert!(x > 840. && x < 870. && y > 30. && y < 60.);
        assert!(w > 110. && w < 160. && h > 50. && h < 100.);
    }
    // A later background-blur reader suppresses the proof-of-absence fast path.
    let mut blurred = before.clone();
    add_background_blur(&mut blurred, "lens", 860., 40.);
    blurred.nodes.get_mut("lens").unwrap().transform.0[4] = 860.;
    blurred.nodes.get_mut("lens").unwrap().transform.0[5] = 40.;
    let mut blurred_after = after.clone();
    blurred_after
        .nodes
        .insert("lens".into(), blurred.nodes.get("lens").unwrap().clone());
    let delta = patch(&blurred, &blurred_after);
    let facts = DamageFacts::of_document(&blurred).admitting_patch(&delta);
    assert!(!facts.no_background_blurs);
    let fast = patch_damage_impl(&blurred, &blurred_after, &delta, Some(&fonts), false, facts);
    let general = patch_damage_impl(
        &blurred,
        &blurred_after,
        &delta,
        Some(&fonts),
        false,
        DamageFacts::UNKNOWN,
    );
    assert_eq!(fast, general);
}

#[test]
fn curved_stroke_uses_its_expanded_outline_at_native_density() {
    let mut doc = document(json!(["a"]));
    doc.nodes.insert("a".into(), serde_json::from_value(json!({
        "id":"a","kind":"vector","width":24,"height":20,
        "network":{"vertices":[
            {"id":"start","x":0.,"y":20.},{"id":"end","x":24.,"y":0.}],
            "edges":[{"id":"segment","from":"start","to":"end","c1":{"x":2.,"y":-3.},"c2":{"x":20.,"y":26.}}]},
        "strokes":[{"paint":{"kind":"solid","color":"#000000"},"width":4.,"align":"center",
            "cap":"butt","join":"miter","miterLimit":10.}]
    })).unwrap());
    let parents = crate::render_index::Parents::new(&doc);
    let next = Transform([1., 0., 0., 1., 60., 32.]);
    let [old, moved] = outlined_stroke_pose_bounds(&doc, &parents, "a", next, 0.85)
        .unwrap()
        .bounds;
    let rotated = Transform([0., 1., -1., 0., 60., 32.]);
    let damage =
        analytic_display_damage(&doc, &parents, "a", rotated, 0.85, &Fonts::new()).unwrap();
    assert!(damage.repair_blockers.as_ref().is_some_and(Vec::is_empty));
    assert_eq!(damage.direct[0], bounds_rect(old));
    let rotated_bounds = damage.direct[1];
    let old = bounds_rect(old);
    let moved = bounds_rect(moved);
    assert!((rotated_bounds[2] - old[3]).abs() < 1e-9);
    assert!((rotated_bounds[3] - old[2]).abs() < 1e-9);
    let scaled = Transform([0., 2., -2., 0., 60., 32.]);
    let [before, after] = outlined_stroke_pose_bounds(&doc, &parents, "a", scaled, 0.85)
        .unwrap()
        .bounds;
    let [denser, _] = outlined_stroke_pose_bounds(&doc, &parents, "a", next, 1.7)
        .unwrap()
        .bounds;
    assert!(damage.stroke_parts.is_none());
    let fine = analytic_display_damage(&doc, &parents, "a", rotated, 48., &Fonts::new()).unwrap();
    let parts = fine.stroke_parts.unwrap();
    let node = &doc.nodes["a"];
    let (_, path) = node.paths().unwrap();
    let tol = 0.125 / 48.;
    let polygons = crate::stroke::expand_path(&path, &node.strokes[0], tol, tol, 0.).unwrap();
    for ((rects, [x, y, w, h]), pose) in
        parts.iter().zip(fine.direct).zip([node.transform, rotated])
    {
        assert!((2..=16).contains(&rects.len()));
        for &[a, b, width, height] in rects {
            assert!(a >= x && b >= y && a + width <= x + w && b + height <= y + h);
        }
        // Every complete ink polygon and its sampling neighbours must fit
        // in one region, including those crossing a partition boundary.
        for polygon in &polygons {
            assert!(
                rects
                    .iter()
                    .any(|&[l, t, w, h]| polygon.points.iter().all(|&p| {
                        let p = pose.point(p);
                        let pad = 3. / 48.;
                        p.x - pad >= l && p.x + pad <= l + w && p.y - pad >= t && p.y + pad <= t + h
                    }))
            );
        }
    }
    assert_eq!(bounds_rect(before), old);
    assert!((after[0] - (60. - 2. * (denser[3] - 2.) - 2.)).abs() < 1e-9);
    assert!((after[3] - (32. + 2. * (denser[2] - 2.) + 2.)).abs() < 1e-9);
    let too_large = Transform([0., 100., -100., 0., 60., 32.]);
    assert!(analytic_display_damage(&doc, &parents, "a", too_large, 1., &Fonts::new()).is_none());
    assert!(old[2] > 24. && old[2] < 40.);
    assert!((moved[0] - old[0] - 60.).abs() < 1e-9);
    assert!((moved[1] - old[1] - 32.).abs() < 1e-9);
}

#[test]
fn wide_background_blur_repaints_only_the_moved_leaf_neighborhood() {
    let mut before = document(json!(["a", "b"]));
    add_background_blur(&mut before, "lens", 20., 400.);
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 12.;
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(!damage.full);
    let bounds = damage.bounds.expect("finite damage");
    // The lens runs from x=20 to x=420 before its filter pad. Only the leaf's side is dirty.
    assert!(
        bounds[0] + bounds[2] < 220.,
        "far blur samples stay cached, got {bounds:?}"
    );
    assert_changed_pixels_inside(&before, &after, damage, None);
}

#[test]
fn distant_background_blur_does_not_make_a_local_edit_global() {
    let mut before = document(json!(["a", "b"]));
    before.color_management = Some(Default::default());
    add_background_blur(&mut before, "lens", 400., 80.);
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(!damage.full);
    assert!(
        damage.bounds.unwrap()[2] < 100.,
        "unread pixels remain outside damage"
    );
    assert_changed_pixels_inside(&before, &after, damage, None);
}

#[test]
fn isolated_board_backdrops_do_not_read_external_damage_but_pass_through_does() {
    let mut ends = [0., 0.];
    for (index, passthrough) in [false, true].into_iter().enumerate() {
        let mut before = document(json!(["a", "b"]));
        before.color_management = Some(Default::default());
        add_background_blur(&mut before, "lens", 90., 80.);
        before.pages[0].children.retain(|id| id != "lens");
        before.pages[0].children.push("board".into());
        before.nodes.insert(
            "board".into(),
            serde_json::from_value(json!({
                "id":"board","kind":"frame","width":240,"height":100,
                "blend":if passthrough {"pass-through"} else {"normal"},
                "opacity":0.8,"children":["lens"]
            }))
            .unwrap(),
        );
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(!damage.full);
        ends[index] = damage.bounds.unwrap()[0] + damage.bounds.unwrap()[2];
        assert_changed_pixels_inside(&before, &after, damage, None);
    }
    assert!(
        ends[1] > ends[0] + 8.,
        "a pass-through blur reads the edit and an isolated blur does not: {ends:?}"
    );
}

#[test]
fn internal_edits_still_propagate_to_internal_background_reads() {
    let mut before = document(json!(["a"]));
    before.color_management = Some(Default::default());
    add_background_blur(&mut before, "lens", 90., 80.);
    before.pages[0].children = vec!["board".into(), "b".into()];
    before.nodes.insert(
        "board".into(),
        serde_json::from_value(json!({
            "id":"board","kind":"frame","width":240,"height":100,"children":["a","lens"]
        }))
        .unwrap(),
    );
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(!damage.full);
    let leaf_right = after.nodes["a"].transform.0[4] + after.nodes["a"].width;
    assert!(damage.bounds.unwrap()[0] + damage.bounds.unwrap()[2] > leaf_right + 4.);
    assert_changed_pixels_inside(&before, &after, damage, None);
}

#[test]
fn child_edits_do_not_invalidate_the_ancestors_prior_backdrop_pass() {
    let mut before = document(json!(["b", "board"]));
    before.schema_version = 5;
    before.color_management = Some(Default::default());
    before.nodes.insert(
        "board".into(),
        serde_json::from_value(json!({
            "id":"board","kind":"frame","width":200,"height":90,"children":["a"],
            "effects":[{"kind":"background-blur","radius":8,"color":"#000000"}]
        }))
        .unwrap(),
    );
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(!damage.full);
    assert!(damage.bounds.unwrap()[2] < 100.);
    assert_changed_pixels_inside(&before, &after, damage, None);
    let mut external = before.clone();
    external.nodes.get_mut("b").unwrap().transform.0[4] = 50.;
    external.nodes.get_mut("b").unwrap().transform.0[5] = 20.;
    let damage = patch_damage(&before, &external, &patch(&before, &external));
    assert!(damage.bounds.unwrap()[2] > 200.);
    assert_changed_pixels_inside(&before, &external, damage, None);
}

#[test]
fn separated_old_and_new_footprints_do_not_dirty_a_blur_in_the_gap() {
    let mut before = document(json!(["a", "b"]));
    add_background_blur(&mut before, "gap", 500., 80.);
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] = 1200.;
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(!damage.full);
    let rects = damage.rects.unwrap();
    assert_eq!(rects.len(), 2);
    assert!(!rects.iter().any(|r| r[0] <= 550. && r[0] + r[2] >= 550.));
}

#[test]
fn overlapping_background_reads_propagate_through_the_entire_blur_chain() {
    let mut before = document(json!(["a", "b"]));
    before.color_management = Some(Default::default());
    add_background_blur(&mut before, "lens-a", 90., 80.);
    add_background_blur(&mut before, "lens-b", 164., 70.);
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(!damage.full);
    let changed_right = assert_changed_pixels_inside(&before, &after, damage, None);
    assert!(
        changed_right > after.nodes["a"].transform.0[4] + after.nodes["a"].width + 2.,
        "the real backdrop must change pixels beyond the source's own damage footprint"
    );
}

#[test]
fn glass_sampling_still_revokes_local_proofs() {
    let mut before = document(json!(["a", "b"]));
    add_background_blur(&mut before, "lens", 400., 80.);
    let effect = &mut before.nodes.get_mut("lens").unwrap().effects[0];
    effect.kind = "glass".into();
    effect.amount = 2.;
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    assert!(patch_damage(&before, &after, &patch(&before, &after)).full);
}

#[test]
fn animation_presence_does_not_globalize_a_local_edit() {
    let mut before = document(json!(["a", "b"]));
    before.animations =
        vec![serde_json::from_value(json!({
        "id": "clip-1", "name": "slide", "pageId": "p", "durationMs": 600.,
        "tracks": [{"nodeId": "b", "keyframes": [
            {"timeMs": 0., "value": {"kind": "transform", "transform": [1.,0.,0.,1.,0.,0.],
                "width": 40., "height": 40., "opacity": 1., "radii": [0.,0.,0.,0.],
                "smoothing": 0., "fills": [], "strokes": [], "effects": []}},
            {"timeMs": 600., "value": {"kind": "transform", "transform": [1.,0.,0.,1.,100.,0.],
                "width": 40., "height": 40., "opacity": 1., "radii": [0.,0.,0.,0.],
                "smoothing": 0., "fills": [], "strokes": [], "effects": []}}
        ]}]
    }))
    .unwrap()];
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(
        !damage.full,
        "unchanged animation clips do not globalize an unrelated edit"
    );
    assert!(damage.bounds.unwrap()[2] < 100.);
}

#[test]
fn animation_changes_are_full() {
    let mut before = document(json!(["a", "b"]));
    before.animations = vec![
        serde_json::from_value(json!({
            "id": "clip-1", "name": "slide", "pageId": "p", "durationMs": 600.,
            "tracks": [{"nodeId": "a", "keyframes": [
                {"timeMs": 0., "value": {"kind": "transform", "transform": [1.,0.,0.,1.,0.,0.],
                    "width": 60., "height": 40., "opacity": 1., "radii": [0.,0.,0.,0.],
                    "smoothing": 0., "fills": [], "strokes": [], "effects": []}}
            ]}]
        }))
        .unwrap(),
    ];
    let mut added = before.clone();
    added.animations.push(
        serde_json::from_value(json!({
            "id": "clip-2", "name": "fade", "pageId": "p", "durationMs": 300.,
            "tracks": []
        }))
        .unwrap(),
    );
    let damage = patch_damage(&before, &added, &patch(&before, &added));
    assert!(damage.full, "adding a clip repaints everywhere");
    assert_eq!(damage.reason, Some("doc-level:animations-changed"));
    let removed = patch_damage(&added, &before, &patch(&added, &before));
    assert!(removed.full, "removing a clip repaints everywhere");
    assert_eq!(removed.reason, Some("doc-level:animations-changed"));
    let mut retimed = before.clone();
    retimed.animations[0].duration_ms = 900.;
    assert!(
        patch_damage(&before, &retimed, &patch(&before, &retimed)).full,
        "editing a clip repaints everywhere"
    );
}

fn assert_changed_pixels_inside(
    before: &Document,
    after: &Document,
    damage: PatchDamage,
    font: Option<&[u8]>,
) -> f64 {
    let mut engine = crate::renderer::Engine::new();
    if let Some(font) = font {
        engine.load_font(font).unwrap();
    }
    let options = serde_json::from_value(json!({"pageId":"p","width":224,"height":96,
        "view":{"x":0.,"y":0.,"zoom":1.},"rasterProfile":"analytic"}))
    .unwrap();
    engine
        .load_document(&serde_json::to_string(before).unwrap())
        .unwrap();
    let a = engine.render(&options).unwrap();
    engine
        .load_document(&serde_json::to_string(after).unwrap())
        .unwrap();
    let b = engine.render(&options).unwrap();
    let bounds = damage.bounds.unwrap();
    let mut changed = 0;
    let mut changed_right = f64::NEG_INFINITY;
    for (i, (a, b)) in a.chunks_exact(4).zip(b.chunks_exact(4)).enumerate() {
        if a != b {
            changed += 1;
            let x = (i % 224) as f64;
            let y = (i / 224) as f64;
            changed_right = changed_right.max(x);
            assert!(
                x >= bounds[0]
                    && x < bounds[0] + bounds[2]
                    && y >= bounds[1]
                    && y < bounds[1] + bounds[3],
                "changed pixel ({x},{y}) escaped damage {bounds:?}"
            );
            if let Some(rects) = &damage.rects {
                assert!(
                    rects
                        .iter()
                        .any(|r| x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3]),
                    "changed pixel ({x},{y}) escaped the rectangle certificate"
                );
            }
        }
    }
    assert!(changed > 0, "the oracle must cover actual changed pixels");
    changed_right
}

#[test]
fn nested_damage_uses_ancestor_world_transform_and_complex_scenes_revoke_proofs() {
    let mut before = document(json!(["a"]));
    before.nodes.get_mut("a").unwrap().children = vec!["b".into()];
    before.nodes.get_mut("a").unwrap().kind = "frame".into();
    before.nodes.get_mut("a").unwrap().transform = Transform([1.5, 0.25, 0.1, 2., 800., 600.]);
    let mut after = before.clone();
    after.nodes.get_mut("b").unwrap().transform.0[4] += 20.;
    let patch = crate::editing::DocumentPatch {
        nodes: BTreeMap::from([("b".into(), Some(after.nodes["b"].clone()))]),
        fields: BTreeMap::new(),
    };
    let d = patch_damage(&before, &after, &patch);
    assert!(!d.full);
    let bounds = d.bounds.unwrap();
    for doc in [&before, &after] {
        let m = doc.nodes["a"].transform.concat(doc.nodes["b"].transform);
        for p in [
            crate::math::Point::new(0., 0.),
            crate::math::Point::new(40., 40.),
        ] {
            let p = m.point(p);
            assert!(
                bounds[0] <= p.x
                    && bounds[1] <= p.y
                    && bounds[0] + bounds[2] >= p.x
                    && bounds[1] + bounds[3] >= p.y
            );
        }
    }
    after.nodes.get_mut("b").unwrap().kind = "text".into();
    // Rich leaves (text, vector networks, visible effects) dirty only
    // their own subtree bounds plus bleed; they no longer force full.
    let rich = patch_damage(&before, &after, &patch);
    assert!(!rich.full);
    assert!(rich.bounds.is_some_and(|b| b[2] > 0. && b[3] > 0.));
    after = before.clone();
    after.nodes.get_mut("a").unwrap().mask = true;
    assert!(patch_damage(&before, &after, &patch).full);
}

fn document(children: serde_json::Value) -> Document {
    let nodes = json!({
        "a": {"id": "a", "kind": "rectangle", "width": 60., "height": 40.,
            "transform": [1., 0., 0., 1., 24., 24.],
            "fills": [{"kind": "solid", "color": "#4477dd"}]},
        "b": {"id": "b", "kind": "rectangle", "width": 40., "height": 40.,
            "transform": [1., 0., 0., 1., 400., 300.],
            "fills": [{"kind": "solid", "color": "#dd7744"}]}
    });
    serde_json::from_value(json!({
        "schemaVersion": 2, "id": "d", "name": "dirty", "nodes": nodes,
        "pages": [{"id": "p", "name": "p", "children": children, "background": "#ffffff"}],
    }))
    .unwrap()
}

fn grid() -> TileGrid {
    TileGrid::new(1., [0., 0.], 4096)
}

const VIEWPORT: [f64; 4] = [0., 0., 1920., 1080.];

#[test]
fn rename_only_is_clean() {
    let before = document(json!(["a"]));
    let after = before.clone();
    let region = dirty_region(
        &before,
        &after,
        &[Op::SetName {
            id: "a".into(),
            name: "x".into(),
        }],
        &grid(),
        VIEWPORT,
    );
    assert!(!region.full);
    assert!(region.tiles.is_empty());
}

#[test]
fn moving_a_node_dirties_old_and_new_footprints() {
    let before = document(json!(["a", "b"]));
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] = 600.;
    let region = dirty_region(
        &before,
        &after,
        &[Op::SetTransform {
            id: "a".into(),
            matrix: [1., 0., 0., 1., 600., 24.],
        }],
        &grid(),
        VIEWPORT,
    );
    assert!(!region.full);
    // Node a: 60x40 at x=24 -> tile 0; at x=600 -> tile 1 on a 512 grid.
    // The union must cover both the old and the new position.
    let xs: std::collections::BTreeSet<i32> = region.tiles.iter().map(|t| t[0]).collect();
    assert!(xs.contains(&0), "old footprint covered: {xs:?}");
    assert!(xs.contains(&1), "new footprint covered: {xs:?}");
}

#[test]
fn shadow_bleed_expands_the_dirty_bounds() {
    let before = document(json!(["a", "b"]));
    let mut after = before.clone();
    let node = after.nodes.get_mut("a").unwrap();
    node.effects =
        vec![serde_json::from_value(json!({
        "kind": "shadow", "radius": 30., "x": 12., "y": 8., "color": "#000000", "opacity": 0.5
    }))
    .unwrap()];
    let plain = dirty_region(
        &before,
        &after,
        &[Op::SetOpacity {
            id: "a".into(),
            opacity: 1.,
        }],
        &grid(),
        VIEWPORT,
    );
    // Dirty bounds must exceed the raw 60x40 box by the shadow bleed.
    let bounds = plain.world_bounds.unwrap();
    assert!(bounds[2] > 60. + 30., "bleed included: {bounds:?}");
    assert!(bounds[3] > 40. + 30., "bleed included: {bounds:?}");
}

#[test]
fn child_edit_inside_effect_group_dirties_whole_group() {
    let mut doc = document(json!(["g"]));
    let mut group: Node = serde_json::from_value(json!({
        "id": "g", "kind": "group", "width": 800., "height": 600.,
        "transform": [1., 0., 0., 1., 100., 100.], "children": ["c"],
        "effects": [{"kind": "blur", "radius": 8., "color": "#000000", "opacity": 0.5}]
    }))
    .unwrap();
    group.children = vec!["c".into()];
    doc.nodes.insert(
        "c".into(),
        serde_json::from_value(json!({
            "id": "c", "kind": "rectangle", "width": 30., "height": 30.,
            "transform": [1., 0., 0., 1., 10., 10.],
            "fills": [{"kind": "solid", "color": "#ff0000"}]
        }))
        .unwrap(),
    );
    doc.nodes.insert("g".into(), group);
    let after = doc.clone();
    let region = dirty_region(
        &doc,
        &after,
        &[Op::SetOpacity {
            id: "c".into(),
            opacity: 0.5,
        }],
        &grid(),
        VIEWPORT,
    );
    let bounds = region.world_bounds.unwrap();
    assert!(
        bounds[2] >= 800.,
        "group escalation covers the group footprint: {bounds:?}"
    );
}

// Geometry-certificate regressions, deliberately independent of raster
// execution. Pixel output and the host's retained-tile path need a separate
// renderer/integration oracle; these tests prove only dirty coverage.
fn ancestor_effect_document(effects: serde_json::Value) -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 2, "id": "d", "name": "ancestor effects",
        "pages": [{"id": "p", "name": "p", "children": ["g"],
                   "background": "#ffffff"}],
        "nodes": {
            "g": {"id": "g", "kind": "group", "width": 100., "height": 100.,
                  "transform": [1., 0., 0., 1., 0., 0.], "fills": [],
                  "clip": false, "children": ["c"], "effects": effects},
            "c": {"id": "c", "kind": "rectangle", "width": 20., "height": 20.,
                  "transform": [1., 0., 0., 1., 480., 20.], "opacity": 1.,
                  "fills": [{"kind": "solid", "color": "#ff0000"}]}
        }
    }))
    .unwrap()
}

fn ancestor_shadow_document() -> Document {
    ancestor_effect_document(json!([{
        "kind": "shadow", "x": 64., "y": 0., "radius": 0.,
        "spread": 0., "opacity": 1., "color": "#000000"
    }]))
}

fn ancestor_opacity_change(before: &Document) -> (Document, DirtyRegion) {
    let mut after = before.clone();
    after.nodes.get_mut("c").unwrap().opacity = 0.5;
    let damage = dirty_region(
        before,
        &after,
        &[Op::SetOpacity {
            id: "c".into(),
            opacity: 0.5,
        }],
        &grid(),
        [0., 0., 2048., 2048.],
    );
    (after, damage)
}

fn assert_ancestor_damage_covers(damage: &DirtyRegion, point: [f64; 2]) {
    assert!(!damage.full, "bounded effect must stay local: {damage:?}");
    let contains = |b: &[f64; 4]| {
        point[0] >= b[0] && point[0] < b[0] + b[2] && point[1] >= b[1] && point[1] < b[1] + b[3]
    };
    assert!(
        contains(&damage.world_bounds.unwrap()),
        "{point:?}: {damage:?}"
    );
    assert!(
        damage.world_rects.iter().any(contains),
        "paint-rectangle certificate missed {point:?}: {damage:?}"
    );
}

#[test]
fn ancestor_shadow_on_outside_child_covers_output_and_next_tile() {
    let before = ancestor_shadow_document();
    let (after, damage) = ancestor_opacity_change(&before);
    // Static witness: the child ends at x=500; its zero-radius parent
    // shadow ends at x=564. Baseline ended at x=502 and omitted tile 1.
    assert_ancestor_damage_covers(&damage, [563., 30.]);
    let b = damage.world_bounds.unwrap();
    assert!(b[0] + b[2] >= 564.);
    assert!(damage.tiles.contains(&[1, 0]), "{damage:?}");
    assert!(
        b[2] < 1024.,
        "do not replace a local proof with canvas-wide damage"
    );
    let patch_damage = patch_damage(&before, &after, &patch(&before, &after));
    assert!(!patch_damage.full);
    let b = patch_damage.bounds.unwrap();
    assert!(b[0] + b[2] >= 564.);
    assert!(
        patch_damage
            .rects
            .unwrap()
            .iter()
            .any(|r| r[0] <= 563. && r[0] + r[2] > 563. && r[1] <= 30. && r[1] + r[3] > 30.)
    );
}

#[test]
fn ancestor_effects_compose_in_post_order_through_nested_groups() {
    let mut before = ancestor_shadow_document();
    before.nodes.insert(
        "outer".into(),
        serde_json::from_value(json!({
            "id": "outer", "kind": "group", "width": 100., "height": 100.,
            "fills": [], "children": ["g"],
            "effects": [{"kind": "shadow", "x": 48., "radius": 0.,
                         "opacity": 1., "color": "#000000"}]
        }))
        .unwrap(),
    );
    before.pages[0].children = vec!["outer".into()];
    let (_, damage) = ancestor_opacity_change(&before);
    // The outer shadow includes the inner shadow: 500 + 64 + 48 = 612.
    assert_ancestor_damage_covers(&damage, [611., 30.]);
    let b = damage.world_bounds.unwrap();
    assert!(b[0] + b[2] >= 612.);
    assert!(b[2] < 1024.);
}

#[test]
fn ancestor_blur_support_expands_completed_child_bounds() {
    let before = ancestor_effect_document(json!([{
        "kind": "blur", "radius": 12., "color": "#000000", "opacity": 1.
    }]));
    let (_, damage) = ancestor_opacity_change(&before);
    // Assert the established 2*radius conservative support policy, not
    // a newly invented kernel extent or a claim about changed pixels.
    assert_ancestor_damage_covers(&damage, [523., 30.]);
    let b = damage.world_bounds.unwrap();
    assert!(b[0] + b[2] >= 500. + 2. * 12.);
}

#[test]
fn ancestor_effects_use_composed_world_scale_without_double_transform() {
    let mut before = ancestor_shadow_document();
    before.nodes.get_mut("g").unwrap().transform = Transform([0., 2., -3., 0., 1200., 0.]);
    let (_, damage) = ancestor_opacity_change(&before);
    // The rotated anisotropic parent maps the shadow offset to (0,128).
    // Its child plus shadow reaches y=1128; max_scale=3 is conservative.
    assert_ancestor_damage_covers(&damage, [1110., 1127.]);
    let b = damage.world_bounds.unwrap();
    assert!(b[1] + b[3] >= 1128.);
    assert!(
        b[1] + b[3] <= 1200.,
        "world coordinates applied twice: {b:?}"
    );
    assert!(damage.tiles.contains(&[2, 2]));
}

#[test]
fn ancestor_effects_keep_conservative_clip_semantics() {
    let mut before = ancestor_shadow_document();
    before.nodes.get_mut("g").unwrap().kind = "frame".into();
    before.nodes.get_mut("g").unwrap().clip = true;
    before.nodes.get_mut("c").unwrap().transform.0[4] = 90.;
    let (_, damage) = ancestor_opacity_change(&before);
    // Clip consumes child content before the parent's shadow, so the
    // shadow of visible content can still extend beyond the clip edge.
    assert_ancestor_damage_covers(&damage, [163., 30.]);
    // Bounds deliberately retain the pre-existing conservative policy
    // of not cropping to logical clip boxes, including fully outside
    // children. This is allowed overinvalidation, not a clip precision test.
    before.nodes.get_mut("c").unwrap().transform.0[4] = 480.;
    let (_, outside) = ancestor_opacity_change(&before);
    assert_ancestor_damage_covers(&outside, [563., 30.]);
    assert!(outside.world_bounds.unwrap()[2] < 1024.);
}

#[test]
fn ancestor_effect_free_groups_do_not_accumulate_stroke_or_aa_padding() {
    let mut before = ancestor_effect_document(json!([]));
    for i in 0..4 {
        let id = format!("outer-{i}");
        let child = before.pages[0].children[0].clone();
        before.nodes.insert(
            id.clone(),
            serde_json::from_value(json!({
                "id": id, "kind": "group", "width": 100., "height": 100.,
                "fills": [], "children": [child],
                "strokes": [{"width": 2., "visible": true,
                             "paint": {"kind": "solid", "color": "#000000"}}]
            }))
            .unwrap(),
        );
        before.pages[0].children = vec![id];
    }
    let (_, damage) = ancestor_opacity_change(&before);
    assert_eq!(damage.world_bounds, Some([478., 18., 24., 24.]));
    assert!(!damage.tiles.contains(&[1, 0]));
    let parents = parent_map(&before);
    let b = subtree_bounds(&before, &parents, "outer-3", None).unwrap();
    assert_eq!(b, [-10., -10., 502., 110.]);
}

#[test]
fn ancestor_effect_leaf_preserves_original_margin_arithmetic() {
    for (x, y, offset, width) in [
        (0.1, 0.3, 0.1, 0.2),
        (1e12 + 0.125, -1e12 + 0.25, 0.7, 0.3),
        (-1e12 + 0.125, 1e12 + 0.25, 0.1, 0.2),
    ] {
        let mut doc = ancestor_shadow_document();
        let node = doc.nodes.get_mut("g").unwrap();
        node.children.clear();
        node.transform = Transform([1., 0., 0., 1., x, y]);
        node.effects[0].x = offset;
        node.strokes = vec![
            serde_json::from_value(json!({
                "width": width, "visible": true,
                "paint": {"kind": "solid", "color": "#000000"}
            }))
            .unwrap(),
        ];
        // Explicit original arithmetic for this identity-scale, 100x100
        // logical group, whose own path is empty. Do not call the new
        // margin helpers to calculate the reference under test.
        let halo = offset;
        let strokes = width * 4.;
        let margin = (halo + strokes) + 2.;
        let expected = [
            x - margin,
            y - margin,
            (100. + x) + margin,
            (100. + y) + margin,
        ];
        let actual = subtree_bounds(&doc, &parent_map(&doc), "g", None).unwrap();
        assert_eq!(
            actual.map(f64::to_bits),
            expected.map(f64::to_bits),
            "leaf arithmetic changed for x={x}, y={y}, offset={offset}, width={width}"
        );
    }
}

#[test]
fn ancestor_effect_move_keeps_old_and_new_shadow_footprints() {
    let before = ancestor_shadow_document();
    let mut after = before.clone();
    after.nodes.get_mut("c").unwrap().transform.0[4] = 960.;
    let damage = dirty_region(
        &before,
        &after,
        &[Op::SetTransform {
            id: "c".into(),
            matrix: after.nodes["c"].transform.0,
        }],
        &grid(),
        [0., 0., 2048., 2048.],
    );
    assert_ancestor_damage_covers(&damage, [563., 30.]);
    assert_ancestor_damage_covers(&damage, [1043., 30.]);
    assert!(damage.tiles.contains(&[2, 0]));
}

#[test]
fn ancestor_effect_delete_keeps_prior_shadow_footprint() {
    let before = ancestor_shadow_document();
    let mut after = before.clone();
    after.nodes.remove("c");
    after.nodes.get_mut("g").unwrap().children.clear();
    let damage = dirty_region(
        &before,
        &after,
        &[Op::RemoveNode { id: "c".into() }],
        &grid(),
        VIEWPORT,
    );
    assert_ancestor_damage_covers(&damage, [563., 30.]);
    assert!(damage.tiles.contains(&[1, 0]));
}

#[test]
fn ancestor_effect_hide_keeps_prior_shadow_footprint() {
    let before = ancestor_shadow_document();
    let mut after = before.clone();
    after.nodes.get_mut("c").unwrap().visible = false;
    let damage = dirty_region(
        &before,
        &after,
        &[Op::SetVisible {
            id: "c".into(),
            visible: false,
        }],
        &grid(),
        VIEWPORT,
    );
    assert_ancestor_damage_covers(&damage, [563., 30.]);
    assert!(damage.tiles.contains(&[1, 0]));
}

#[test]
fn ancestor_effect_nonfinite_support_fails_closed() {
    for invalid in [f64::NAN, f64::INFINITY, 1e308] {
        let before = ancestor_shadow_document();
        let mut after = before.clone();
        // 1e308 has finite extrema but an overflowing expanded extent.
        after.nodes.get_mut("g").unwrap().effects[0].x = invalid;
        let damage = dirty_region(
            &before,
            &after,
            &[Op::SetOpacity {
                id: "c".into(),
                opacity: 0.5,
            }],
            &grid(),
            VIEWPORT,
        );
        assert!(damage.full, "invalid support {invalid}: {damage:?}");
        assert_eq!(
            damage.reason,
            Some("non-finite geometry in updated revision")
        );
    }
    let before = ancestor_shadow_document();
    let mut after = before.clone();
    after.nodes.get_mut("g").unwrap().transform.0[0] = 1e308;
    let damage = dirty_region(
        &before,
        &after,
        &[Op::SetOpacity {
            id: "c".into(),
            opacity: 0.5,
        }],
        &grid(),
        VIEWPORT,
    );
    assert!(
        damage.full,
        "finite matrix can overflow composed corners/scale"
    );
}

#[test]
fn insert_reports_new_footprint_and_removal_reports_old() {
    let before = document(json!(["a"]));
    let mut after = before.clone();
    after.nodes.insert(
        "new".into(),
        serde_json::from_value(json!({
            "id": "new", "kind": "rectangle", "width": 30., "height": 30.,
            "transform": [1., 0., 0., 1., 1500., 200.],
            "fills": [{"kind": "solid", "color": "#00ff00"}]
        }))
        .unwrap(),
    );
    after.pages[0].children.push("new".into());
    let inserted = dirty_region(
        &before,
        &after,
        &[Op::InsertNode {
            parent: "p".into(),
            index: 1,
            node: Box::new(
                serde_json::from_value(json!({
                    "id": "new", "kind": "rectangle", "width": 30., "height": 30.,
                    "transform": [1., 0., 0., 1., 1500., 200.],
                    "fills": [{"kind": "solid", "color": "#00ff00"}]
                }))
                .unwrap(),
            ),
        }],
        &grid(),
        VIEWPORT,
    );
    assert!(!inserted.full);
    assert!(
        inserted.tiles.iter().any(|t| t[0] >= 2),
        "{:?} {:?}",
        inserted.tiles,
        inserted.world_bounds
    );

    let removed = dirty_region(
        &after,
        &before,
        &[Op::RemoveNode { id: "new".into() }],
        &grid(),
        VIEWPORT,
    );
    assert!(!removed.full);
    assert!(removed.tiles.iter().any(|t| t[0] >= 2));
}

#[test]
fn unknown_target_degrades_to_full() {
    let before = document(json!(["a"]));
    let after = before.clone();
    let region = dirty_region(
        &before,
        &after,
        &[Op::SetVisible {
            id: "ghost".into(),
            visible: false,
        }],
        &grid(),
        VIEWPORT,
    );
    assert!(region.full);
    assert_eq!(region.reason, Some("op target missing from both revisions"));
}

#[test]
fn offscreen_changes_report_no_tiles() {
    let mut before = document(json!(["a", "b"]));
    before.nodes.get_mut("a").unwrap().transform.0[4] = 100000.;
    let after = before.clone();
    let region = dirty_region(
        &before,
        &after,
        &[Op::SetOpacity {
            id: "a".into(),
            opacity: 0.5,
        }],
        &grid(),
        VIEWPORT,
    );
    assert!(!region.full);
    assert!(
        region.tiles.is_empty(),
        "viewport clip removed the offscreen change"
    );
}

#[test]
fn deterministic_output() {
    let before = document(json!(["a", "b"]));
    let after = before.clone();
    let op = Op::SetOpacity {
        id: "b".into(),
        opacity: 0.5,
    };
    let first = dirty_region(&before, &after, &[op.clone()], &grid(), VIEWPORT);
    let second = dirty_region(&before, &after, &[op], &grid(), VIEWPORT);
    assert_eq!(first, second);
}

#[test]
fn tile_budget_degrades_to_full() {
    let before = document(json!(["a", "b"]));
    let mut after = before.clone();
    after.nodes.get_mut("a").unwrap().transform.0[4] = 90000.;
    let region = dirty_region(
        &before,
        &after,
        &[Op::SetTransform {
            id: "a".into(),
            matrix: [1., 0., 0., 1., 90000., 24.],
        }],
        &TileGrid::new(1., [0., 0.], 1),
        [0., 0., 100000., 100000.],
    );
    assert!(region.full);
    assert_eq!(region.reason, Some("visible tile budget exceeded"));
}

#[test]
fn rigid_leaf_rotation_is_local_and_a_backdrop_reader_stays_unbounded() {
    let doc = document(json!(["a", "b"]));
    let parents = crate::render_index::Parents::new(&doc);
    let fonts = Fonts::new();
    let mut turned = BTreeMap::new();
    turned.insert("a".into(), Transform([0., 1., -1., 0., 24., 24.]));
    let damage =
        resolved_leaf_pose_damage(&doc, &parents, &turned, &fonts).expect("plain leaf rotation");
    assert!(!damage.full);
    let bounds = damage.bounds.expect("union");
    assert!(
        bounds[0] <= -16.
            && bounds[1] <= 24.
            && bounds[0] + bounds[2] >= 84.
            && bounds[1] + bounds[3] >= 84.
    );
    assert!(damage.rects.is_some_and(|rects| rects.len() == 2));
    let mut backdrop = doc.clone();
    backdrop.nodes.get_mut("b").unwrap().effects.push(
        serde_json::from_value(
            json!({"kind":"background-blur","radius":4.,"color":"#000000","visible":true}),
        )
        .unwrap(),
    );
    let parents = crate::render_index::Parents::new(&backdrop);
    assert!(resolved_leaf_pose_damage(&backdrop, &parents, &turned, &fonts).is_none());
}

#[test]
fn grouped_leaf_rotation_stays_local_until_the_container_filters() {
    let doc = serde_json::from_value(json!({
        "schemaVersion": 2, "id": "d", "name": "dirty",
        "pages": [{"id": "p", "name": "p", "children": ["g", "far"], "background": "#ffffff"}],
        "nodes": {
            "g": {"id": "g", "kind": "group", "width": 80., "height": 60.,
                "transform": [1., 0., 0., 1., 24., 24.], "children": ["c"], "fills": []},
            "c": {"id": "c", "kind": "rectangle", "width": 20., "height": 16.,
                "transform": [1., 0., 0., 1., 10., 10.],
                "fills": [{"kind": "solid", "color": "#4477dd"}]},
            "far": {"id": "far", "kind": "rectangle", "width": 10., "height": 10.,
                "transform": [1., 0., 0., 1., 400., 300.],
                "fills": [{"kind": "solid", "color": "#112233"}]}
        }
    }))
    .unwrap();
    let parents = crate::render_index::Parents::new(&doc);
    let fonts = Fonts::new();
    let mut turned = BTreeMap::new();
    turned.insert("g".into(), Transform([0., -1., 1., 0., 24., 24.]));
    let damage =
        resolved_leaf_pose_damage(&doc, &parents, &turned, &fonts).expect("plain group rotation");
    assert!(!damage.full);
    let bounds = damage.bounds.expect("union");
    let covers = |x: f64, y: f64| {
        bounds[0] <= x && bounds[1] <= y && bounds[0] + bounds[2] >= x && bounds[1] + bounds[3] >= y
    };
    assert!(covers(34., 34.), "old child missed {bounds:?}");
    assert!(covers(40., 0.), "rotated child missed {bounds:?}");
    assert!(!covers(400., 300.), "far sibling entered {bounds:?}");
    assert!(damage.rects.is_some_and(|rects| rects.len() == 2));
    let mut clipped = doc.clone();
    clipped.nodes.get_mut("g").unwrap().clip = true;
    let parents = crate::render_index::Parents::new(&clipped);
    assert!(resolved_leaf_pose_damage(&clipped, &parents, &turned, &fonts).is_none());
    let mut filtered = doc.clone();
    filtered.nodes.get_mut("g").unwrap().effects.push(
        serde_json::from_value(json!({
            "kind": "blur", "radius": 4., "color": "#000000", "visible": true
        }))
        .unwrap(),
    );
    let parents = crate::render_index::Parents::new(&filtered);
    assert!(resolved_leaf_pose_damage(&filtered, &parents, &turned, &fonts).is_none());
}

#[test]
fn nested_sketch_mask_rotation_repaints_the_owner_and_keeps_a_far_sibling() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 4, "id": "d", "name": "mask-range",
        "pages": [{"id": "p", "name": "p", "children": ["board", "far"], "background": "#ffffff"}],
        "nodes": {
            "board": {"id": "board", "kind": "frame", "width": 220., "height": 180.,
                "transform": [1., 0., 0., 1., 48., 64.],
                "fills": [{"kind": "solid", "color": "#f4f1ea"}], "children": ["mask", "mover"]},
            "mask": {"id": "mask", "kind": "rectangle", "mask": true, "maskType": "shape", "maskChain": "start",
                "width": 200., "height": 150., "transform": [1., 0., 0., 1., 8., 10.],
                "fills": [{"kind": "solid", "color": "#ffffff"}]},
            "mover": {"id": "mover", "kind": "rectangle", "width": 70., "height": 36.,
                "transform": [1., 0., 0., 1., 40., 48.],
                "fills": [{"kind": "solid", "color": "#cc3344"}]},
            "far": {"id": "far", "kind": "rectangle", "width": 30., "height": 24.,
                "transform": [1., 0., 0., 1., 1400., 900.],
                "fills": [{"kind": "solid", "color": "#112233"}]}
        }
    })).unwrap();
    let mut turned = doc.clone();
    turned.nodes.get_mut("mover").unwrap().transform = Transform([0., 1., -1., 0., 40., 48.]);
    let patch = crate::editing::DocumentPatch::between(&doc, &turned).unwrap();
    let fonts = Fonts::new();
    let damage = sketch_mask_range(&doc, &turned, &patch, &fonts).expect("nested chain");
    assert!(!damage.full);
    let bounds = damage.bounds.expect("union");
    let covers = |x: f64, y: f64| {
        bounds[0] <= x && bounds[1] <= y && bounds[0] + bounds[2] >= x && bounds[1] + bounds[3] >= y
    };
    assert!(covers(100., 120.), "old mover missed {bounds:?}");
    assert!(covers(88., 182.), "rotated mover missed {bounds:?}");
    assert!(covers(52., 112.), "rotated mover missed {bounds:?}");
    assert!(!covers(1400., 900.), "far sibling entered {bounds:?}");
    let mut backdrop = doc.clone();
    backdrop.nodes.insert("reader".into(), serde_json::from_value(json!({
        "id": "reader", "kind": "rectangle", "width": 90., "height": 50.,
        "transform": [1., 0., 0., 1., 60., 80.],
        "fills": [{"kind": "solid", "color": "#88aacc", "opacity": 0.4}],
        "effects": [{"kind": "background-blur", "radius": 6., "visible": true, "color": "#000000"}]
    })).unwrap());
    backdrop.pages[0].children.push("reader".into());
    let mut backdrop_turned = backdrop.clone();
    backdrop_turned.nodes.get_mut("mover").unwrap().transform =
        Transform([0., 1., -1., 0., 40., 48.]);
    let backdrop_patch =
        crate::editing::DocumentPatch::between(&backdrop, &backdrop_turned).unwrap();
    let backdrop_damage = sketch_mask_range(&backdrop, &backdrop_turned, &backdrop_patch, &fonts)
        .expect("overlapping backdrop stays bounded");
    let backdrop_bounds = backdrop_damage.bounds.expect("backdrop union");
    let backdrop_covers = |x: f64, y: f64| {
        backdrop_bounds[0] <= x
            && backdrop_bounds[1] <= y
            && backdrop_bounds[0] + backdrop_bounds[2] >= x
            && backdrop_bounds[1] + backdrop_bounds[3] >= y
    };
    assert!(
        backdrop_covers(70., 90.),
        "overlapping background read missed {backdrop_bounds:?}"
    );
    let mut distant = backdrop.clone();
    distant.nodes.get_mut("reader").unwrap().transform.0[4] = 1400.;
    distant.nodes.get_mut("reader").unwrap().transform.0[5] = 900.;
    let mut distant_turned = distant.clone();
    distant_turned.nodes.get_mut("mover").unwrap().transform =
        Transform([0., 1., -1., 0., 40., 48.]);
    let distant_patch = crate::editing::DocumentPatch::between(&distant, &distant_turned).unwrap();
    let distant_damage = sketch_mask_range(&distant, &distant_turned, &distant_patch, &fonts)
        .expect("distant backdrop stays bounded");
    let distant_bounds = distant_damage.bounds.expect("distant union");
    assert!(
        distant_bounds[0] + distant_bounds[2] < 1400.,
        "distant background read was pulled into {distant_bounds:?}"
    );
    let mut page_mask = doc.clone();
    page_mask.pages[0].children = vec!["mask".into(), "mover".into(), "far".into()];
    page_mask.nodes.get_mut("board").unwrap().children.clear();
    let mut page_turned = page_mask.clone();
    page_turned.nodes.get_mut("mover").unwrap().transform = Transform([0., 1., -1., 0., 40., 48.]);
    let page_patch = crate::editing::DocumentPatch::between(&page_mask, &page_turned).unwrap();
    assert!(
        sketch_mask_range(&page_mask, &page_turned, &page_patch, &fonts).is_none(),
        "page-root mask stays full"
    );
    let mut engine = crate::renderer::Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options = serde_json::from_value(json!({"pageId":"p","width":512,"height":512,
        "view":{"x":0.,"y":0.,"zoom":1.},"rasterProfile":"analytic"}))
    .unwrap();
    let before = engine.render(&options).unwrap();
    let admitted = engine.apply_document_patch_with_damage(&patch).unwrap();
    assert!(!admitted.full, "{:?}", admitted.reason);
    let after = engine.render(&options).unwrap();
    let rects = admitted.rects.clone().expect("chain rects");
    let mut changed = 0;
    for (i, (a, b)) in before
        .chunks_exact(4)
        .zip(after.chunks_exact(4))
        .enumerate()
    {
        if a == b {
            continue;
        }
        changed += 1;
        let x = (i % 512) as f64;
        let y = (i / 512) as f64;
        assert!(
            rects
                .iter()
                .any(|r| x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3]),
            "changed pixel {x},{y} escaped {rects:?}"
        );
    }
    assert!(changed > 0);
    let mut fresh = crate::renderer::Engine::new();
    fresh
        .load_document(&serde_json::to_string(&turned).unwrap())
        .unwrap();
    let presented = engine.render_tiled_frame(&options, Some(&rects)).unwrap();
    assert_eq!(presented.rgba, fresh.render(&options).unwrap());
}

#[test]
fn rotated_sharp_star_shadow_spread_damage_covers_miter_tips_on_rotate_and_undo() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 20,
        "id": "rotated-star-shadow",
        "name": "rotated-star-shadow",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["star"]}],
        "nodes": {
            "star": {
                "id": "star",
                "kind": "star",
                "points": 5,
                "innerRadius": 0.25,
                "width": 120.0,
                "height": 120.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 100.0, 100.0],
                "fills": [{"kind": "solid", "color": "#ffff00"}],
                "effects": [{
                    "kind": "shadow",
                    "radius": 0.0,
                    "spread": 20.0,
                    "x": 0.0,
                    "y": 0.0,
                    "color": "#ff0000",
                    "opacity": 1.0,
                    "visible": true
                }]
            }
        }
    }))
    .unwrap();
    let c = std::f64::consts::FRAC_1_SQRT_2;
    let mut rotated = doc.clone();
    rotated.nodes.get_mut("star").unwrap().transform =
        Transform([c, c, -c, c, 160.0, 160.0 - 120.0 * c]);
    let options: crate::renderer::RenderOptions = serde_json::from_value(json!({
        "pageId": "p",
        "width": 512,
        "height": 512,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
        "rasterProfile": "analytic"
    }))
    .unwrap();
    let assert_inside = |before: &[u8], after: &[u8], rects: &[[f64; 4]]| {
        let mut changed = 0;
        for (i, (a, b)) in before
            .chunks_exact(4)
            .zip(after.chunks_exact(4))
            .enumerate()
        {
            if a == b {
                continue;
            }
            changed += 1;
            let x = (i % 512) as f64;
            let y = (i / 512) as f64;
            assert!(
                rects
                    .iter()
                    .any(|r| x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3]),
                "changed pixel ({x},{y}) escaped damage {rects:?}"
            );
        }
        assert!(changed > 0);
    };
    let mut engine = crate::renderer::Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let original = engine.render(&options).unwrap();
    let rotate = crate::editing::DocumentPatch::between(&doc, &rotated).unwrap();
    let damage = engine.apply_document_patch_with_damage(&rotate).unwrap();
    assert!(!damage.full, "{:?}", damage.reason);
    let rotated_pixels = engine.render(&options).unwrap();
    assert_inside(
        &original,
        &rotated_pixels,
        damage.rects.as_ref().expect("rotation damage rects"),
    );
    let undo = crate::editing::DocumentPatch::between(&rotated, &doc).unwrap();
    let undone_damage = engine.apply_document_patch_with_damage(&undo).unwrap();
    assert!(!undone_damage.full, "{:?}", undone_damage.reason);
    let undone = engine.render(&options).unwrap();
    assert_inside(
        &rotated_pixels,
        &undone,
        undone_damage.rects.as_ref().expect("undo damage rects"),
    );
    assert_eq!(undone, original);
}

#[test]
fn sketch_117_text_ignores_earlier_backdrops_but_never_borrows_their_pixels() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../testing/fixtures/user-regression-20261109/117.sketch");
    let doc = crate::interop::import_sketch_report(&std::fs::read(fixture).unwrap())
        .unwrap()
        .document;
    let id = doc
        .nodes
        .iter()
        .find(|(_, n)| n.text == "87,859")
        .unwrap()
        .0
        .clone();
    let font = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap();
    let mut engine = crate::renderer::Engine::new();
    engine.load_font(&font).unwrap();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    engine.resolve_layout().unwrap();
    let resolved = engine.doc.as_ref().unwrap();
    let selected = &resolved.nodes[&id];
    assert!(selected.derived_text_paint);
    let mut next = selected.transform;
    next.0[4] += 9.;
    let display = analytic_display_damage(
        resolved,
        &engine.render_index.as_ref().unwrap().parents,
        &id,
        next,
        8.,
        &engine.fonts,
    )
    .expect("native outline proof");
    assert!(display.reads.is_empty());
    assert!(display.repair_blockers.is_none());
    assert!(display.direct[0][2] < 156.);
    assert!((display.direct[1][0] - display.direct[0][0] - 9.).abs() < 1e-6);

    // The raw Sketch import has not established its constraint references.
    // A valid outline alone must never authorize a retained pose in that case.
    let doc = engine.source_doc.as_ref().unwrap();
    let mut moved = (**doc).clone();
    moved.nodes.get_mut(&id).unwrap().transform.0[4] += 9.;
    let mut display = None;
    let damage = engine
        .apply_document_patch_with_display_damage(&patch(doc, &moved), Some((8., &mut display)))
        .unwrap();
    assert!(damage.rects.unwrap().len() > 2);
    assert!(display.is_none());
}
