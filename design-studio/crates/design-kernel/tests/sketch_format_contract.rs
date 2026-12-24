use futureox_design_kernel::{interop, layout::Anchor};
use serde_json::{Value, json};
use std::io::Write;
const ID: &str = "12345678-1234-4234-8234-123456789ABC";
fn archive_with_meta(layer: Value, meta: Value) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, v) in [
        ("meta.json", meta),
        (
            "document.json",
            json!({"colorSpace":1,"pages":[{"_ref":"pages/p"}]}),
        ),
        (
            "pages/p.json",
            json!({"_class":"page","do_objectID":"p","layers":[layer]}),
        ),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&v).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}
fn archive(layer: Value) -> Vec<u8> {
    archive_with_meta(layer, json!({"version":136}))
}
fn base() -> Value {
    json!({"_class":"star","do_objectID":ID,"name":"Original","numberOfPoints":5,"radius":0.25,"frame":{"width":40,"height":40},"style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":1,"green":0,"blue":0,"alpha":1}}]},"userInfo":{"com.vendor.plugin":{"target":ID,"nested":[1,2,3]}}})
}
fn layer(bytes: &[u8]) -> Value {
    let files = interop::read_zip_public(bytes).unwrap();
    let p = files.iter().find(|(n, _)| n.starts_with("pages/")).unwrap();
    serde_json::from_slice::<Value>(p.1).unwrap()["layers"][0].clone()
}
#[test]
fn native_star_geometry_identity_plugin_data_and_radius_edits_roundtrip() {
    let mut doc = interop::import_sketch_report(&archive(base()))
        .unwrap()
        .document;
    assert_eq!(doc.nodes[ID].inner_radius, 0.25);
    let n = doc.nodes.get_mut(ID).unwrap();
    n.name = "Renamed".into();
    n.inner_radius = 0.7;
    let out = interop::export_sketch(&doc).unwrap();
    let native = layer(&out);
    assert_eq!(native["do_objectID"], ID);
    assert_eq!(native["radius"], 0.7);
    assert_eq!(native["name"], "Renamed");
    assert_eq!(native["points"].as_array().unwrap().len(), 10);
    assert_eq!(
        native["userInfo"]["com.vendor.plugin"],
        base()["userInfo"]["com.vendor.plugin"]
    );
    let reopened = interop::import_sketch_report(&out).unwrap().document;
    assert_eq!(reopened.nodes[ID].inner_radius, 0.7);
}
#[test]
fn legacy_native_masks_map_supported_axes_and_retain_all_source_masks() {
    for mask in 0..64u64 {
        let mut input = base();
        input["resizingConstraint"] = json!(mask);
        let doc = interop::import_sketch_report(&archive(input))
            .unwrap()
            .document;
        if mask != 63 {
            let c = doc.nodes[ID].constraints.as_ref().unwrap();
            let expected = match mask & 7 {
                1 | 3 => Anchor::Start,
                2 => Anchor::Stretch,
                4 | 6 => Anchor::End,
                _ => Anchor::Scale,
            };
            assert_eq!(c.horizontal, expected);
        }
        assert_eq!(
            layer(&interop::export_sketch(&doc).unwrap())["resizingConstraint"],
            mask
        );
    }
}
#[test]
fn solid_fill_uses_native_color_alpha_and_preserves_blend_mode() {
    for blend in [0, 16, 17] {
        let mut input = base();
        input["style"]["fills"][0]["color"]["alpha"] = json!(0.25);
        input["style"]["fills"][0]["contextSettings"] = json!({"opacity":0.5,"blendMode":blend});
        let doc = interop::import_sketch_report(&archive(input))
            .unwrap()
            .document;
        assert_eq!(doc.nodes[ID].fills[0].opacity, 0.25);
        let native = layer(&interop::export_sketch(&doc).unwrap());
        assert_eq!(native["style"]["fills"][0]["color"]["alpha"], 0.25);
        assert_eq!(
            native["style"]["fills"][0]["contextSettings"]["opacity"],
            1.
        );
        assert_eq!(
            native["style"]["fills"][0]["contextSettings"]["blendMode"],
            blend
        );
    }
}
#[test]
fn foreign_solid_border_opacity_multiplies_color_and_context_alpha() {
    for (color_alpha, context_opacity, expected) in
        [(0.5, 0.5, 0.25), (1.0, 0.4, 0.4), (0.25, 1.0, 0.25)]
    {
        let mut input = base();
        input["style"]["fills"] = json!([]);
        input["style"]["borders"] = json!([{
            "_class": "border", "isEnabled": true, "fillType": 0, "thickness": 3,
            "color": {"red": 1., "green": 0., "blue": 0., "alpha": color_alpha},
            "contextSettings": {"opacity": context_opacity, "blendMode": 0}
        }]);
        let doc = interop::import_sketch_report(&archive(input))
            .unwrap()
            .document;
        assert!((doc.nodes[ID].strokes[0].paint.opacity - expected).abs() < 1e-9);
    }
    let mut futureox = base();
    futureox["style"]["fills"] = json!([]);
    futureox["style"]["borders"] = json!([{
        "_class": "border", "isEnabled": true, "fillType": 0, "thickness": 3,
        "color": {"red": 1., "green": 0., "blue": 0., "alpha": 1.},
        "contextSettings": {"opacity": 0.4, "blendMode": 0}
    }]);
    let doc = interop::import_sketch_report(&archive_with_meta(
        futureox,
        json!({"app": "com.futureox.design-kernel", "version": 136}),
    ))
    .unwrap()
    .document;
    assert!((doc.nodes[ID].strokes[0].paint.opacity - 0.4).abs() < 1e-9);
}

#[test]
fn legacy_text_sizing_exports_explicit_native_fields() {
    let text = json!({
        "_class": "text", "do_objectID": ID, "name": "Legacy sizing",
        "frame": {"x": 0, "y": 0, "width": 120, "height": 60},
        "textBehaviour": 1,
        "style": {"contextSettings": {"opacity": 1}},
        "attributedString": {"string": "Caption", "attributes": [{
            "location": 0, "length": 7,
            "attributes": {"MSAttributedStringFontAttribute": {"attributes": {"size": 14}}}
        }]}
    });
    let doc = interop::import_sketch_report(&archive_with_meta(text, json!({"version": 160})))
        .unwrap()
        .document;
    assert!(
        doc.nodes[ID]
            .bindings
            .get("sketchSourceTextSizingRaw")
            .is_none()
    );
    let exported = layer(&interop::export_sketch(&doc).unwrap());
    assert_eq!(exported["textBehaviour"], 1);
    assert_eq!(exported["horizontalSizing"], 0);
    assert_eq!(exported["verticalSizing"], 1);
}

#[test]
fn mixed_name_and_unrepresented_image_edit_is_rejected_by_source_codec() {
    let before = interop::import_sketch_report(&archive(base()))
        .unwrap()
        .document;
    let mut after = before.clone();
    let n = after.nodes.get_mut(ID).unwrap();
    n.name = "Unsaved".into();
    n.fills[0].kind = "image".into();
    n.fills[0].transform = Some(futureox_design_kernel::math::Transform([
        1., 0., 0., 1., 0.2, 0.,
    ]));
    n.fills[0].image=Some("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==".into());
    after.validate().unwrap();
    let error = interop::export_sketch_layer_edit(&before, &after, ID).unwrap_err();
    assert!(error.to_string().contains("imagePaint"));
    assert_eq!(before.nodes[ID].name, "Original");
}

#[test]
fn baked_export_converts_scaled_leaves_the_default_export_refuses() {
    let mut doc=interop::import_sketch_report(&archive(json!({"_class":"rectangle","do_objectID":ID,"name":"Scaled","frame":{"x":10,"y":5,"width":40,"height":40},"style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":0,"green":0,"blue":1,"alpha":1}}]}}))).unwrap().document;
    let node = doc.nodes.get_mut(ID).unwrap();
    node.transform = futureox_design_kernel::math::Transform([2., 0., 0., 1., 10., 5.]);
    assert!(
        interop::export_sketch(&doc).is_err(),
        "default export must keep refusing scaled placements"
    );
    let (bytes, baked) = interop::export_sketch_baked(&doc).unwrap();
    assert_eq!(baked, 1, "exactly the scaled leaf is baked");
    let back = interop::import_sketch(&bytes).unwrap();
    let baked_node = back
        .nodes
        .values()
        .find(|n| n.name == "Scaled")
        .expect("baked node reimported");
    // World geometry is preserved: 40x40 with scaleX 2 becomes an 80-wide
    // explicit vector at the same world origin.
    assert!(
        (baked_node.width - 80.).abs() < 1e-6,
        "width {}",
        baked_node.width
    );
    assert!(
        (baked_node.height - 40.).abs() < 1e-6,
        "height {}",
        baked_node.height
    );
    assert!(
        (baked_node.transform.0[4] - 10.).abs() < 1e-6,
        "x {}",
        baked_node.transform.0[4]
    );
    assert!(
        (baked_node.transform.0[5] - 5.).abs() < 1e-6,
        "y {}",
        baked_node.transform.0[5]
    );
}

#[test]
fn baked_export_rotated_leaf_keeps_mapped_axis_aligned_bounds() {
    use futureox_design_kernel::math::Transform;
    let mut doc=interop::import_sketch_report(&archive(json!({"_class":"star","do_objectID":ID,"name":"RotStar45","numberOfPoints":5,"radius":0.25,"points":[{"cornerRadius":8},{"cornerRadius":8},{"cornerRadius":8},{"cornerRadius":8},{"cornerRadius":8}],"frame":{"x":150,"y":50,"width":100,"height":100},"style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":1,"green":0,"blue":0,"alpha":1}}]}}))).unwrap().document;
    let node = doc.nodes.get_mut(ID).unwrap();
    // 100x100 star rotated 45 degrees clockwise around its center (200, 100).
    let c = std::f64::consts::FRAC_1_SQRT_2;
    let transform = Transform([c, c, -c, c, 200., 100. - 100. * c]);
    node.transform = transform;
    let [a, b, cc, d, tx, ty] = transform.0;
    let corners = [
        (0., 0.),
        (a * 100., b * 100.),
        (cc * 100., d * 100.),
        (a * 100. + cc * 100., b * 100. + d * 100.),
    ];
    let min_x = corners
        .iter()
        .map(|p| p.0 + tx)
        .fold(f64::INFINITY, f64::min);
    let min_y = corners
        .iter()
        .map(|p| p.1 + ty)
        .fold(f64::INFINITY, f64::min);
    let max_x = corners
        .iter()
        .map(|p| p.0 + tx)
        .fold(f64::NEG_INFINITY, f64::max);
    let max_y = corners
        .iter()
        .map(|p| p.1 + ty)
        .fold(f64::NEG_INFINITY, f64::max);
    let (bytes, baked) = interop::export_sketch_baked(&doc).unwrap();
    assert_eq!(baked, 1, "the rotated painted star is baked");
    let back = interop::import_sketch(&bytes).unwrap();
    let baked_node = back
        .nodes
        .values()
        .find(|n| n.name == "RotStar45")
        .expect("baked node reimported");
    assert!(
        (baked_node.width - (max_x - min_x)).abs() < 1e-6,
        "width {}",
        baked_node.width
    );
    assert!(
        (baked_node.height - (max_y - min_y)).abs() < 1e-6,
        "height {}",
        baked_node.height
    );
    assert!(
        (baked_node.transform.0[4] - min_x).abs() < 1e-6,
        "x {}",
        baked_node.transform.0[4]
    );
    assert!(
        (baked_node.transform.0[5] - min_y).abs() < 1e-6,
        "y {}",
        baked_node.transform.0[5]
    );
}
#[test]
fn baked_export_collapses_independent_stroke_topology() {
    use futureox_design_kernel::vector_geometry::{Curve, VectorGeometry};
    let mut doc=interop::import_sketch_report(&archive(json!({"_class":"rectangle","do_objectID":ID,"name":"Stroked","frame":{"x":0,"y":0,"width":40,"height":40},"style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":0,"green":1,"blue":0,"alpha":1}}]}}))).unwrap().document;
    let node = doc.nodes.get_mut(ID).unwrap();
    let fill = vec![
        Curve::Move([0., 0.]),
        Curve::Line([40., 0.]),
        Curve::Line([40., 40.]),
        Curve::Line([0., 40.]),
        Curve::Close,
    ];
    node.kind = "vector".into();
    node.vector_geometry = Some(std::sync::Arc::new(VectorGeometry {
        fill_rule: "nonzero".into(),
        fill: fill.clone(),
        stroke: Some(vec![
            Curve::Move([5., 5.]),
            Curve::Line([35., 5.]),
            Curve::Close,
        ]),
        corner_source: None,
    }));
    assert!(
        interop::export_sketch(&doc).is_err(),
        "default export keeps refusing independent stroke topology"
    );
    let (bytes, baked) = interop::export_sketch_baked(&doc).unwrap();
    assert_eq!(
        baked, 1,
        "the independent stroke collapses onto the fill outline"
    );
    interop::import_sketch(&bytes).unwrap();
}

#[test]
fn baked_export_propagates_container_scale_losslessly() {
    // A frame scaled 2x containing a 40x40 rect: the frame keeps its identity
    // (box doubled), the child absorbs the scale and is baked to an 80-wide
    // explicit vector, preserving the world geometry exactly.
    let mut doc=interop::import_sketch_report(&archive(json!({"_class":"frame","do_objectID":ID,"name":"Holder","frame":{"x":100,"y":50,"width":40,"height":40},
   "style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":1,"green":1,"blue":0,"alpha":1}}]},
   "layers":[{"_class":"rectangle","do_objectID":"c1","name":"Inner","frame":{"x":0,"y":0,"width":40,"height":40},
     "style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":0,"green":0,"blue":1,"alpha":1}}]}}]}))).unwrap().document;
    let frame = doc.nodes.get_mut(ID).unwrap();
    frame.transform = futureox_design_kernel::math::Transform([2., 0., 0., 2., 100., 50.]);
    assert!(
        interop::export_sketch(&doc).is_err(),
        "default export refuses the scaled container"
    );
    let (bytes, baked) = interop::export_sketch_baked(&doc).unwrap();
    assert!(baked >= 2, "container and child are adjusted: {baked}");
    let back = interop::import_sketch(&bytes).unwrap();
    let holder = back.nodes.values().find(|n| n.name == "Holder").unwrap();
    let inner = back.nodes.values().find(|n| n.name == "Inner").unwrap();
    // Frame box doubles under scaleX/Y=2; the child's world footprint is the
    // same 80x80 region at the same origin.
    assert!(
        (holder.width - 80.).abs() < 1e-6,
        "holder width {}",
        holder.width
    );
    assert!((holder.height - 80.).abs() < 1e-6);
    assert!(
        (inner.width - 80.).abs() < 1e-6,
        "inner width {}",
        inner.width
    );
    // The child stays frame-local; its world origin is holder.x + 0 = 100.
    assert!(
        inner.transform.0[4].abs() < 1e-6,
        "inner local x {}",
        inner.transform.0[4]
    );
    assert!(
        inner.transform.0[5].abs() < 1e-6,
        "inner local y {}",
        inner.transform.0[5]
    );
    assert!(
        (holder.transform.0[4] - 100.).abs() < 1e-6,
        "holder x {}",
        holder.transform.0[4]
    );
    assert!(
        (holder.transform.0[5] - 50.).abs() < 1e-6,
        "holder y {}",
        holder.transform.0[5]
    );
}

#[test]
fn baked_export_keeps_non_mask_outline_metadata_styles() {
    let doc: futureox_design_kernel::scene::Document = serde_json::from_value(json!({
   "schemaVersion": 38,
   "id": "issue-5433-mask-baked",
   "name": "issue-5433-mask-baked",
   "pages": [{"id": "p", "name": "Page", "children": ["ordinary", "mask", "skew"], "background": "#ffffff"}],
   "nodes": {
     "ordinary": {"id": "ordinary", "name": "OrdinaryOutlineMeta", "kind": "rectangle",
       "width": 40, "height": 30, "mask": false, "maskType": "outline",
       "fills": [{"id": "f", "kind": "solid", "color": "#0000ff"}],
       "strokes": [{"id": "s", "width": 4, "align": "inside",
         "paint": {"id": "sp", "kind": "solid", "color": "#ff0000"}}]},
     "mask": {"id": "mask", "name": "RealOutlineMask", "kind": "rectangle",
       "width": 20, "height": 20, "mask": true, "maskType": "outline",
       "fills": [{"kind": "solid", "color": "#00ff00"}]},
     "skew": {"id": "skew", "name": "Skew", "kind": "rectangle",
       "width": 40, "height": 40, "transform": [1.0, 0.0, 0.5, 1.0, 10.0, 10.0],
       "fills": [{"kind": "solid", "color": "#cccccc"}]}
   }
 })).unwrap();
    doc.validate().unwrap();
    let (bytes, baked) = interop::export_sketch_baked(&doc).expect("baked export");
    assert!(baked >= 1);
    let page = {
        let files = interop::read_zip_public(&bytes).unwrap();
        let page = files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap();
        serde_json::from_slice::<Value>(page.1).unwrap()
    };
    let ordinary = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["name"] == "OrdinaryOutlineMeta")
        .expect("ordinary layer");
    assert_eq!(ordinary["style"]["fills"][0]["isEnabled"], json!(true));
    assert_eq!(ordinary["style"]["borders"][0]["isEnabled"], json!(true));
    let mask = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["name"] == "RealOutlineMask")
        .expect("mask layer");
    assert_eq!(mask["hasClippingMask"], json!(true));
    assert_eq!(mask["style"]["fills"][0]["isEnabled"], json!(false));
}

#[test]
fn fig_compatible_export_keeps_a_separate_painted_stroke_on_its_own_path() {
    use futureox_design_kernel::{Engine, RenderOptions, scene::Document};
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion":16, "id":"path-test", "name":"Independent paths",
        "pages":[{"id":"p","name":"Page","children":["r"],"background":"#ffffff"}],
        "nodes":{"r":{"id":"r","name":"Stroked","kind":"vector","transform":[1,0,0,1,4,4],"width":40,"height":40,
            "fills":[{"id":"f","kind":"solid","color":"#00ff00"}],
            "strokes":[{"id":"s","width":4,"align":"center","paint":{"id":"sp","kind":"solid","color":"#ff0000"}}],
            "vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[0,0]},{"line":[40,0]},{"line":[40,40]},{"line":[0,40]},"close"],
                "stroke":[{"move":[5,20]},{"line":[35,20]}]}}}
    })).unwrap();
    let draw = |doc: &Document| {
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId":doc.pages[0].id,"width":48,"height":48,"view":{"x":0,"y":0,"zoom":1}
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        engine.render(&options).unwrap()
    };
    assert!(interop::export_sketch(&doc).is_err());
    doc.design_system
        .get_or_insert_with(Default::default)
        .sketch_containers
        .insert("figDocument".into(), json!({"source":"figma"}));
    let before = draw(&doc);
    let exported = interop::export_sketch(&doc).unwrap();
    let reopened = interop::import_sketch_report(&exported).unwrap().document;
    let after = draw(&reopened);
    for (x, y, expected) in [(24, 24, [255, 0, 0, 255]), (24, 5, [0, 255, 0, 255])] {
        let at = 4 * (y * 48 + x);
        assert_eq!(&before[at..at + 4], &expected);
        assert_eq!(&after[at..at + 4], &expected);
    }
    assert_eq!(after, before);

    // Group opacity applies after the two paths composite, as on the vector.
    doc.nodes.get_mut("r").unwrap().opacity = 0.25;
    let exported = interop::export_sketch(&doc).unwrap();
    let reopened = interop::import_sketch_report(&exported).unwrap().document;
    assert_eq!(draw(&doc), draw(&reopened));

    // An inside border is clipped to the original fill, not the independent
    // centerline's own closed area. Outside alignment requires an inverse mask.
    doc.nodes.get_mut("r").unwrap().strokes[0].align = "inside".into();
    let exported = interop::export_sketch(&doc).unwrap();
    let reopened = interop::import_sketch_report(&exported).unwrap().document;
    assert_eq!(draw(&doc), draw(&reopened));
    doc.nodes.get_mut("r").unwrap().strokes[0].align = "outside".into();
    assert!(interop::export_sketch(&doc).is_err());
    doc.nodes.get_mut("r").unwrap().strokes[0].align = "center".into();

    // A stroke-only FIG layer must choose the stroke contour even when the
    // source also carries an unpainted closed fill contour.
    doc.nodes.get_mut("r").unwrap().fills.clear();
    for alignment in ["center", "inside"] {
        doc.nodes.get_mut("r").unwrap().strokes[0].align = alignment.into();
        let exported = interop::export_sketch(&doc).unwrap();
        let reopened = interop::import_sketch_report(&exported).unwrap().document;
        assert_eq!(draw(&doc), draw(&reopened));
    }
}
