use crate::renderer::{Engine, RenderOptions};
use serde_json::{Value, json};

fn fixture() -> Value {
    json!({
        "id": "spatial-oracle", "name": "Spatial effects", "schemaVersion": 24,
        "pages": [{"id":"p","name":"Page","children":["parent"],"background":"#ffffff"}],
        "nodes": {
            "parent": {"id":"parent","kind":"frame","width":300,"height":200,"children":["shape"],
                "fills":[{"kind":"solid","color":"#ffffff"}],
                "spatial":{"perspective":{"distance":540,"visible":true}}},
            "shape": {"id":"shape","kind":"rectangle","width":100,"height":60,"transform":[1,0,0,1,60,80],
                "fills":[{"kind":"solid","color":"#d9d9d9"}],
                "spatial":{"pose":{"rotateX":30,"rotateY":25,"rotateZ":0,"depth":40,
                    "origin":[0.5,0.5],"visible":true,"backfaceVisible":true}}}
        }
    })
}

#[test]
fn fontless_perspective_text_is_deferred_instead_of_rejected() {
    let mut input = fixture();
    input["schemaVersion"] = json!(25);
    input["nodes"]["shape"] = json!({
        "id":"shape","kind":"text","text":"Tilted","fontSize":20,"width":100,"height":60,
        "transform":[1,0,0,1,60,80],
        "fills":[{"kind":"solid","color":"#222222"}],
        "spatial":{"pose":{"rotateX":30,"rotateY":0,"rotateZ":0,"depth":0,
            "origin":[0.5,0.5],"visible":true,"backfaceVisible":true}}
    });
    let document: crate::scene::Document = serde_json::from_value(input).unwrap();
    // Picking/export admission cannot outline text without resident fonts,
    // but it must keep the same deferred-text contract as document validate.
    assert!(super::projections(&document).is_err());
    let patches = super::projections_deferred_text(&document).unwrap();
    let patch = &patches["shape"];
    assert!(patch.visible);
    assert!(
        patch.vector_geometry.is_none(),
        "outline waits for resident fonts"
    );
    assert!(patch.selection_corners.is_some());
}

#[test]
fn pivot_plane_anchors_the_authored_origin_in_flat_and_shared_perspective() {
    let mut input = fixture();
    input["schemaVersion"] = json!(25);
    input["nodes"]["parent"]["transform"] = json!([1., 0., 0., 1., 30., -12.]);
    input["nodes"]["shape"]["spatial"]["pose"]["origin"] = json!([0.2, 0.3]);
    for shared in [false, true] {
        input["nodes"]["parent"]["spatial"]["preserve3d"] = json!(shared);
        let document: crate::scene::Document = serde_json::from_value(input.clone()).unwrap();
        let patches = super::projections(&document).unwrap();
        let [a, b, c] = patches["shape"].pivot_plane.expect("projected pivot plane");
        let [x, y, w] = std::array::from_fn(|i| a[i] + (b[i] - a[i]) * 0.2 + (c[i] - a[i]) * 0.3);
        let distance = 1. - 40. / 540.;
        let expected_x = 30. + 150. + (60. + 20. - 150.) / distance;
        let expected_y = -12. + 100. + (80. + 18. - 100.) / distance;
        assert!(
            (x / w - expected_x).abs() < 1e-10,
            "shared {shared}: {x} / {w}"
        );
        assert!(
            (y / w - expected_y).abs() < 1e-10,
            "shared {shared}: {y} / {w}"
        );
    }
}

#[test]
fn selection_corners_match_the_rendered_face_in_flat_and_shared_perspective() {
    use crate::{math::Point, vector_geometry::Curve};

    let mut input = fixture();
    input["schemaVersion"] = json!(25);
    input["nodes"]["parent"]["transform"] = json!([1., 0., 0., 1., 30., -12.]);
    for shared in [false, true] {
        input["nodes"]["parent"]["spatial"]["preserve3d"] = json!(shared);
        let document: crate::scene::Document = serde_json::from_value(input.clone()).unwrap();
        let patches = super::projections(&document).unwrap();
        let patch = &patches["shape"];
        let corners = patch.selection_corners.unwrap();
        assert!((corners[1].y - corners[0].y).abs() > 1., "shared {shared}");
        let transform = document.nodes["parent"].transform.concat(patch.transform);
        let outline = &patch.vector_geometry.as_ref().unwrap().fill;
        for corner in corners {
            assert!(
                outline.iter().any(|curve| match curve {
                    Curve::Move([x, y]) | Curve::Line([x, y]) => {
                        (transform.point(Point::new(*x, *y)) - corner).length() < 1e-7
                    }
                    _ => false,
                }),
                "shared {shared}: {corner:?}"
            );
        }
        assert!(patches["parent"].selection_corners.is_none());
    }
}

#[test]
fn an_empty_frame_under_perspective_keeps_its_authored_kind_and_rectangle_pixels() {
    let mut input = fixture();
    input["schemaVersion"] = json!(25);
    let request = json!({"pageId":"p", "width":300, "height":200, "transparent":true,
            "rasterProfile":"figma", "view":{"x":0,"y":0,"zoom":1}});
    let options: RenderOptions = serde_json::from_value(request.clone()).unwrap();
    for shared in [false, true] {
        input["nodes"]["parent"]["spatial"]["preserve3d"] = json!(shared);
        input["nodes"]["shape"]["kind"] = json!("rectangle");
        input["nodes"]["shape"]["clip"] = json!(false);
        let mut rectangle = Engine::new();
        rectangle.load_document(&input.to_string()).unwrap();
        input["nodes"]["shape"]["kind"] = json!("frame");
        input["nodes"]["shape"]["clip"] = json!(true);
        let mut frame = Engine::new();
        frame.load_document(&input.to_string()).unwrap();
        assert!(
            frame.render(&options).unwrap() == rectangle.render(&options).unwrap(),
            "frame and rectangle CPU pixels differ, shared {shared}"
        );
        let packet = |engine: &mut Engine| {
            engine
                .compile_gpu_request(&request.to_string())
                .unwrap()
                .into_packet()
                .unwrap()
        };
        assert!(
            packet(&mut frame) == packet(&mut rectangle),
            "frame and rectangle GPU plans differ, shared {shared}"
        );
        let bytes = crate::binfmt::encode_authored_json(&input.to_string()).unwrap();
        let decoded: Value =
            serde_json::from_str(&crate::binfmt::decode_authored_json(&bytes).unwrap()).unwrap();
        assert_eq!(decoded["nodes"]["shape"], input["nodes"]["shape"]);
    }
}

#[test]
fn spatial_admission_distinguishes_empty_payload_from_document_version() {
    let mut document = fixture();
    let mut engine = Engine::new();
    document["nodes"]["shape"]["spatial"] = json!({});
    let empty = engine.load_document(&document.to_string()).unwrap_err();
    assert!(empty.contains("Spatial effects require a transform, perspective, or shared 3D space"));
    document["nodes"]["shape"]
        .as_object_mut()
        .unwrap()
        .remove("spatial");
    document["schemaVersion"] = json!(23);
    let old_version = engine.load_document(&document.to_string()).unwrap_err();
    assert!(old_version.contains("Spatial effects require document schema 24"));
    document["schemaVersion"] = json!(24);
    engine.load_document(&document.to_string()).unwrap();
    document["nodes"]["parent"]
        .as_object_mut()
        .unwrap()
        .remove("spatial");
    let bytes = crate::binfmt::encode_authored_json(&document.to_string()).unwrap();
    let decoded: Value =
        serde_json::from_str(&crate::binfmt::decode_authored_json(&bytes).unwrap()).unwrap();
    // No spatial field remains, so the portable file declares schema 23.
    assert_eq!(decoded["schemaVersion"], 23);
    document["schemaVersion"] = json!(23);
    assert_eq!(decoded, document);
}

#[test]
fn exact_render_and_gpu_plan_match_an_independent_projected_quadrilateral() {
    let doc = fixture();
    let mut spatial = Engine::new();
    spatial.load_document(&doc.to_string()).unwrap();

    // Oracle constructed from four homogeneous corner projections for
    // the Figma fixture: rotation X30/Y25, Z depth 40, center of
    // perspective (150,100), distance 540. Coordinates are shape-local.
    let mut oracle = doc.clone();
    oracle["nodes"]["parent"]
        .as_object_mut()
        .unwrap()
        .remove("spatial");
    let shape = oracle["nodes"]["shape"].as_object_mut().unwrap();
    shape.remove("spatial");
    shape.insert("kind".into(), json!("vector"));
    shape.insert(
        "vectorGeometry".into(),
        json!({"fillRule":"evenodd","fill":[
            {"move":[-2.752771640693055,-8.860389382591933]},
            {"line":[95.38216903737631,14.516659450954108]},
            {"line":[95.70298187422136,69.94031927749359]},
            {"line":[-8.715022761203684,49.407032973625604]},
            "close"
        ]}),
    );

    let json = json!({"pageId":"p","width":300,"height":200,"view":{"x":0,"y":0,"zoom":1},"transparent":true});
    let options: RenderOptions = serde_json::from_value(json.clone()).unwrap();
    let mut reference = Engine::new();
    reference.load_document(&oracle.to_string()).unwrap();
    let exact = spatial.render(&options).unwrap();
    assert_eq!(exact, reference.render(&options).unwrap());
    assert_eq!(
        spatial
            .compile_gpu_request(&json.to_string())
            .unwrap()
            .into_packet()
            .unwrap(),
        reference
            .compile_gpu_request(&json.to_string())
            .unwrap()
            .into_packet()
            .unwrap(),
    );

    let mut changed = doc.clone();
    changed["nodes"]["shape"]["spatial"]["pose"]["visible"] = json!(false);
    spatial.load_document(&changed.to_string()).unwrap();
    assert_ne!(exact, spatial.render(&options).unwrap());
    spatial.load_document(&doc.to_string()).unwrap();
    assert_eq!(exact, spatial.render(&options).unwrap());
}

#[test]
fn perspective_rounding_preserves_source_geometry_and_rejects_the_near_plane() {
    let mut plane = fixture();
    plane["nodes"]["shape"]["spatial"]["pose"]["depth"] = json!(541);
    let mut engine = Engine::new();
    let near = engine.load_document(&plane.to_string()).unwrap_err();
    assert!(near.contains("near plane"), "{near}");
    let mut curved = fixture();
    curved["nodes"]["shape"]["radii"] = json!([12, 12, 12, 12]);
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p","width":300,"height":200,"transparent":true,
        "view":{"x":0,"y":0,"zoom":1},
    }))
    .unwrap();
    engine.load_document(&fixture().to_string()).unwrap();
    let sharp = engine.render(&options).unwrap();
    let doc: crate::scene::Document = serde_json::from_value(curved).unwrap();
    let before = serde_json::to_vec(&doc).unwrap();
    engine
        .load_document(std::str::from_utf8(&before).unwrap())
        .unwrap();
    let rounded = engine.render(&options).unwrap();
    assert_ne!(sharp, rounded);
    let pixel = |x: usize, y: usize| (y * 300 + x) * 4;
    // The unchanged center has the original paint. Within the former
    // top-left square corner white shows through the rounded silhouette.
    assert_eq!(
        &rounded[pixel(105, 109)..pixel(105, 109) + 4],
        &[217, 217, 217, 255]
    );
    assert!(rounded[pixel(59, 75)] > sharp[pixel(59, 75)]);
    assert_eq!(serde_json::to_vec(&doc).unwrap(), before);
    assert_eq!(doc.nodes["shape"].radii, [12.; 4]);
}

#[test]
fn nested_space_resolves_intersecting_faces_and_backfaces_in_the_parent_perspective() {
    let mut doc = fixture();
    doc["schemaVersion"] = json!(25);
    doc["nodes"]["parent"]["fills"] = json!([]);
    doc["nodes"]["parent"]["children"] = json!(["space"]);
    doc["nodes"]["space"] = json!({
        "id": "space", "kind": "frame", "width": 300, "height": 200,
        "children": ["shape", "front"], "spatial": {"preserve3d": true},
    });
    doc["nodes"]["shape"]["transform"] = json!([1, 0, 0, 1, 100, 70]);
    doc["nodes"]["shape"]["fills"] = json!([{"kind":"solid","color":"#e75252"}]);
    doc["nodes"]["shape"]["spatial"]["pose"] = json!({
        "rotateX":0,"rotateY":35,"rotateZ":0,"depth":0,"origin":[0.5,0.5],"visible":true,"backfaceVisible":true,
    });
    let mut front = doc["nodes"]["shape"].clone();
    front["id"] = json!("front");
    front["fills"] = json!([{"kind":"solid","color":"#427ff1"}]);
    front["spatial"]["pose"]["rotateY"] = json!(-35);
    doc["nodes"]["front"] = front;
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p","width":300,"height":200,"transparent":true,
        "view":{"x":0,"y":0,"zoom":1},
    }))
    .unwrap();
    let render = |doc: &Value| {
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        engine.render(&options).unwrap()
    };
    let pixel = |bytes: &[u8], x: usize, y: usize| {
        let i = (y * 300 + x) * 4;
        [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
    };
    let left = [231, 82, 82, 255];
    let right = [66, 127, 241, 255];
    let shared = render(&doc);
    assert_eq!(pixel(&shared, 130, 99), left);
    assert_eq!(pixel(&shared, 170, 99), right);
    assert_eq!(pixel(&shared, 149, 99)[3], 255);
    assert_eq!(pixel(&shared, 150, 99)[3], 255);

    let mut flat = doc.clone();
    flat["nodes"]["space"]
        .as_object_mut()
        .unwrap()
        .remove("spatial");
    let flat = render(&flat);
    assert_eq!(pixel(&flat, 130, 99), right);
    assert_eq!(pixel(&flat, 170, 99), right);
    // The inner flat frame removes the ancestor's perspective from its
    // child shapes, leaving the 82px foreshortened orthographic outline.
    assert_eq!(pixel(&flat, 107, 99)[3], 0);
    assert_eq!(pixel(&flat, 110, 99), right);

    doc["nodes"]["front"]["spatial"]["pose"]["rotateY"] = json!(180);
    doc["nodes"]["front"]["spatial"]["pose"]["backfaceVisible"] = json!(false);
    let backface = render(&doc);
    assert_eq!(pixel(&backface, 130, 99), left);
    assert_eq!(pixel(&backface, 170, 99), left);
}

#[test]
fn keeping_nested_depth_hides_frame_fill_only_in_the_render_view() {
    let mut doc = fixture();
    doc["schemaVersion"] = json!(25);
    doc["nodes"]["parent"]["fills"][0]["color"] = json!("#202830");
    let mut engine = Engine::new();
    let opts = serde_json::from_value(json!({
        "pageId":"p","width":300,"height":200,"transparent":true,
        "view":{"x":0,"y":0,"zoom":1},
    }))
    .unwrap();
    let flat = doc.to_string();
    doc["nodes"]["parent"]["spatial"]["preserve3d"] = json!(true);
    engine.load_document(&flat).unwrap();
    let initial = engine.render(&opts).unwrap();
    assert_eq!(&initial[..4], &[32, 40, 48, 255]);
    engine.load_document(&doc.to_string()).unwrap();
    let spatial = engine.render(&opts).unwrap();
    assert_eq!(&spatial[..4], &[0, 0, 0, 0]);
    engine.load_document(&flat).unwrap();
    assert_eq!(engine.render(&opts).unwrap(), initial);
}

fn colored_planes() -> Value {
    let mut doc = fixture();
    doc["schemaVersion"] = json!(25);
    doc["nodes"]["parent"]["spatial"]["preserve3d"] = json!(true);
    doc["nodes"]["parent"]["fills"] = json!([]);
    doc["nodes"]["parent"]["children"] = json!(["shape", "blue"]);
    let red = &mut doc["nodes"]["shape"];
    red["transform"] = json!([1, 0, 0, 1, 100, 70]);
    red["fills"] = json!([{"kind":"solid","color":"#e75252"}]);
    red["spatial"]["pose"]["rotateX"] = json!(0);
    red["spatial"]["pose"]["rotateY"] = json!(35);
    red["spatial"]["pose"]["depth"] = json!(0);
    let mut blue = red.clone();
    blue["id"] = json!("blue");
    blue["fills"][0]["color"] = json!("#427ff1");
    blue["spatial"]["pose"]["rotateY"] = json!(-35);
    doc["nodes"]["blue"] = blue;
    doc
}

fn spatial_render(doc: &Value) -> Vec<u8> {
    spatial_render_at_scale(doc, 1)
}

fn spatial_render_at_scale(doc: &Value, scale: usize) -> Vec<u8> {
    let options = serde_json::from_value(json!({
        "pageId":"p","width":300 * scale,"height":200 * scale,"transparent":true,
        "view":{"x":0,"y":0,"zoom":scale},"rasterProfile":"figma",
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    engine.render(&options).unwrap()
}

fn pixel(bytes: &[u8], x: usize, y: usize) -> [u8; 4] {
    bytes[(y * 300 + x) * 4..(y * 300 + x) * 4 + 4]
        .try_into()
        .unwrap()
}

#[test]
fn translucent_faces_preserve_both_paints_at_the_local_depth_order() {
    let mut doc = colored_planes();
    doc["nodes"]["shape"]["opacity"] = json!(0.5);
    doc["nodes"]["blue"]["opacity"] = json!(0.5);
    let image = spatial_render(&doc);
    // Native Figma 126.11.9 in a transparent frame, sampled well
    // within a covered cell on opposite sides of the intersection.
    assert_eq!(pixel(&image, 130, 100), [175, 97, 134, 192]);
    assert_eq!(pixel(&image, 170, 100), [121, 112, 187, 192]);
    doc["nodes"]["shape"]["transform"][4] = json!(100.25);
    doc["nodes"]["blue"]["transform"][4] = json!(100.25);
    let fractional = spatial_render(&doc);
    for x in 148..153 {
        assert!((i16::from(pixel(&fractional, x, 100)[3]) - 192).abs() <= 1);
    }
    doc["pages"][0]["children"] = json!(["behind", "parent"]);
    doc["nodes"]["behind"] = json!({"id":"behind","kind":"rectangle","width":300,"height":200,
            "fills":[{"kind":"solid","color":"#202830"}]});
    assert_eq!(pixel(&spatial_render(&doc), 130, 100), [140, 83, 113, 255]);
}

#[test]
fn scoped_export_of_a_translucent_face_keeps_its_full_projected_paint() {
    let mut source = colored_planes();
    source["nodes"]["shape"]["opacity"] = json!(0.5);
    source["nodes"]["blue"]["opacity"] = json!(0.5);
    let mut selected: crate::scene::Document = serde_json::from_value(source.clone()).unwrap();
    selected.validate().unwrap();
    let outlines = super::export_view(&mut selected, &["blue".into()], false, None).unwrap();
    assert!(outlines["blue"]["vectorGeometry"].is_object());
    selected.validate().unwrap();
    let raster = spatial_render(&serde_json::to_value(selected).unwrap());
    assert_eq!(pixel(&raster, 130, 100), [66, 128, 241, 128]);
    assert_eq!(pixel(&raster, 170, 100), [66, 128, 241, 128]);
}

fn stroked_plane() -> Value {
    let mut doc = colored_planes();
    doc["nodes"]["blue"]["opacity"] = json!(0);
    doc["nodes"]["shape"]["strokes"] = json!([
        {"id":"stroke","width":4,"align":"inside","join":"miter","paint":{"kind":"solid","color":"#000000"}}
    ]);
    doc
}

#[test]
fn inner_stroke_projects_with_the_authored_plane() {
    let mut doc = stroked_plane();
    let shared = spatial_render(&doc);
    assert_eq!(pixel(&shared, 108, 99), [0, 0, 0, 255]);
    assert_eq!(pixel(&shared, 150, 99), [231, 82, 82, 255]);
    doc["nodes"]["parent"]["spatial"]["preserve3d"] = json!(false);
    assert_eq!(spatial_render(&doc), shared);
    assert_eq!(doc["nodes"]["shape"]["strokes"][0]["width"], json!(4));
}

#[test]
fn projected_inset_stroke_matches_native_silhouette_samples_at_both_scales() {
    let source = stroked_plane();
    let render_selection = |refine, scale| {
        let mut doc: crate::scene::Document = serde_json::from_value(source.clone()).unwrap();
        super::export_view(&mut doc, &["parent".into()], refine, None).unwrap();
        let view = serde_json::to_value(doc).unwrap();
        assert_eq!(view["nodes"]["shape"]["spatial"].is_object(), refine);
        spatial_render_at_scale(&view, scale)
    };
    // Figma desktop 126.11.9. The four old mismatches each changed
    // one sample in the 2x render target, at a different output phase.
    for (scale, cases) in [
        (1, [(177, 128, 239, 223), (122, 131, 16, 32)]),
        (2, [(349, 141, 16, 32), (272, 261, 16, 32)]),
    ] {
        let unsnapped = render_selection(false, scale);
        let snapped = render_selection(true, scale);
        for (x, y, old, native) in cases {
            let alpha = (y * 300 * scale + x) * 4 + 3;
            assert_eq!(unsnapped[alpha], old);
            assert_eq!(snapped[alpha], native, "{scale}x sample ({x}, {y})");
        }
        let changed = unsnapped
            .iter()
            .skip(3)
            .step_by(4)
            .zip(snapped.iter().skip(3).step_by(4))
            .filter(|(before, after)| before != after)
            .count();
        assert_eq!(changed, cases.len());
        if scale == 1 {
            for (x, y, native) in [(148, 73, [21, 8, 8, 255]), (151, 125, [211, 75, 75, 255])] {
                let error = |image: &[u8]| {
                    pixel(image, x, y)
                        .into_iter()
                        .zip(native)
                        .map(|(a, b)| a.abs_diff(b))
                        .max()
                        .unwrap()
                };
                assert!(error(&unsnapped) >= 20);
                assert_eq!(pixel(&snapped, x, y), native, "edge at {x},{y}");
            }
            assert_eq!(pixel(&snapped, 108, 99), [0, 0, 0, 255]);
            assert_eq!(pixel(&snapped, 150, 99), [231, 82, 82, 255]);
        }
    }
}

#[test]
fn a_nested_projection_keeps_depth_through_both_lenses() {
    let mut doc = colored_planes();
    doc["nodes"]["blue"]["opacity"] = json!(0);
    doc["nodes"]["parent"]["children"] = json!(["frame", "blue"]);
    doc["nodes"]["frame"] = json!({
        "id":"frame","kind":"frame","width":100,"height":60,"transform":[1,0,0,1,100,70],"children":["shape"],
        "spatial":{"preserve3d":true,"perspective":{"distance":300,"visible":true},
            "pose":{"rotateX":20,"rotateY":0,"rotateZ":0,"depth":20,
                "origin":[0.5,0.5],"visible":true,"backfaceVisible":true}},
    });
    doc["nodes"]["shape"]["transform"] = json!([1, 0, 0, 1, 0, 0]);
    let bytes = spatial_render(&doc);
    let mut min = [300, 200];
    let mut max = [0, 0];
    for y in 0..200 {
        for x in 0..300 {
            if pixel(&bytes, x, y)[3] >= 128 {
                min = [min[0].min(x), min[1].min(y)];
                max = [max[0].max(x + 1), max[1].max(y + 1)];
            }
        }
    }
    assert_eq!((min, max), ([99, 55], [188, 135]));
}

#[test]
fn the_declared_spatial_schema_follows_the_fields_that_remain() {
    let mut document = fixture();
    let parsed = |value: &Value| -> crate::scene::Document {
        serde_json::from_value(value.clone()).unwrap()
    };
    assert_eq!(parsed(&document).spatial_schema_version(), 24);

    let mut bare = document.clone();
    bare["nodes"]["parent"]
        .as_object_mut()
        .unwrap()
        .remove("spatial");
    bare["nodes"]["shape"]
        .as_object_mut()
        .unwrap()
        .remove("spatial");
    let mut bare_doc = parsed(&bare);
    bare_doc.validate().unwrap();
    assert!(bare_doc.normalize_spatial_schema());
    assert_eq!(bare_doc.schema_version, 23);
    let bytes = crate::binfmt::encode_authored_json(&bare.to_string()).unwrap();
    let decoded: Value =
        serde_json::from_str(&crate::binfmt::decode_authored_json(&bytes).unwrap()).unwrap();
    assert_eq!(decoded["schemaVersion"], 23);
    let typed_bytes = crate::binfmt::encode(&bare_doc);
    let typed: crate::scene::Document = crate::binfmt::decode(&typed_bytes).unwrap();
    assert_eq!(typed.schema_version, 23);
    let mut engine = Engine::new();
    engine.load_document(&bare.to_string()).unwrap();
    assert_eq!(engine.authored_document().unwrap().schema_version, 23);

    document["schemaVersion"] = json!(25);
    document["nodes"]["parent"]["spatial"]["preserve3d"] = json!(true);
    assert_eq!(parsed(&document).spatial_schema_version(), 25);
    document["nodes"]["parent"]["spatial"]["preserve3d"] = json!(false);
    assert_eq!(parsed(&document).spatial_schema_version(), 24);
    document["schemaVersion"] = json!(33);
    assert_eq!(parsed(&document).spatial_schema_version(), 33);
    let mut later = parsed(&bare);
    later.schema_version = 33;
    assert_eq!(later.spatial_schema_version(), 33);
}

fn perspective_options() -> RenderOptions {
    serde_json::from_value(json!({
        "pageId":"p","width":300,"height":200,"transparent":true,
        "view":{"x":0,"y":0,"zoom":1},
    }))
    .unwrap()
}

fn render_doc(document: &Value) -> (Engine, Vec<u8>) {
    let mut engine = Engine::new();
    engine.load_document(&document.to_string()).unwrap();
    let bytes = engine.render(&perspective_options()).unwrap();
    (engine, bytes)
}

#[test]
fn a_same_color_perspective_gradient_stays_on_the_solid_silhouette() {
    let solid = fixture();
    let mut gradient = fixture();
    gradient["nodes"]["shape"]["fills"] = json!([{
        "kind":"linear","color":"#d9d9d9","angle":0,
        "stops":[{"offset":0,"color":"#d9d9d9"},{"offset":1,"color":"#d9d9d9"}]
    }]);
    let (_, solid_pixels) = render_doc(&solid);
    let (mut engine, gradient_pixels) = render_doc(&gradient);
    assert!(
        engine.doc.as_ref().unwrap().nodes["shape"]
            .paint_projection
            .is_some()
    );
    let mut crossed = 0usize;
    let mut max = 0u8;
    for (left, right) in solid_pixels
        .chunks_exact(4)
        .zip(gradient_pixels.chunks_exact(4))
    {
        let delta = left
            .iter()
            .zip(right)
            .map(|(a, b)| a.abs_diff(*b))
            .max()
            .unwrap();
        max = max.max(delta);
        if delta > 16 {
            crossed += 1;
        }
    }
    assert_eq!(crossed, 0, "same-color gradient left the solid silhouette");
    assert!(max <= 2, "same-color gradient drifted {max} codes");
    let request = json!({"pageId":"p","width":300,"height":200,"transparent":true,"view":{"x":0,"y":0,"zoom":1}});
    let scene = engine.compile_gpu_request(&request.to_string()).unwrap();
    let json = serde_json::to_value(&scene).unwrap();
    let fill = &json["nodes"]["shape"]["fills"][0];
    assert!(
        fill["paintProjection"]["inverse"].is_array(),
        "GPU scene must carry the homography"
    );
    assert!(fill.get("fixedGradient").is_none());
    assert!(fill.get("gradientPlane").is_none());
}

fn source_at_page(page: crate::math::Point) -> crate::math::Point {
    let (sx, cx) = 30_f64.to_radians().sin_cos();
    let (sy, cy) = 25_f64.to_radians().sin_cos();
    let a = page.x - 150.;
    let b = page.y - 100.;
    let zx = -cx * sy;
    let zy = sx;
    let z0 = 40. - zx * 50. - zy * 30.;
    let e = 50. * (1. - cy);
    let f = 30. - 50. * sx * sy - 30. * cx;
    let m00 = cy + a * zx / 540.;
    let m01 = a * zy / 540.;
    let m10 = sx * sy + b * zx / 540.;
    let m11 = cx + b * zy / 540.;
    let r0 = a + 90. - e - a * z0 / 540.;
    let r1 = b + 20. - f - b * z0 / 540.;
    let determinant = m00 * m11 - m01 * m10;
    crate::math::Point::new(
        (r0 * m11 - m01 * r1) / determinant,
        (m00 * r1 - r0 * m10) / determinant,
    )
}

#[test]
fn a_perspective_linear_gradient_samples_the_projected_source() {
    let mut document = fixture();
    document["nodes"]["shape"]["fills"] = json!([{
        "kind":"linear","color":"#ffffff","angle":0,
        "stops":[{"offset":0,"color":"#ff0000"},{"offset":1,"color":"#0000ff"}]
    }]);
    let (engine, actual) = render_doc(&document);
    let resolved = engine.doc.as_ref().unwrap();
    let node = &resolved.nodes["shape"];
    let inverse = node.transform.inverse().unwrap();
    let projection = node.copied_paint_projection().unwrap();
    let page = crate::math::Point::new(150.5, 100.5);
    let error = (projection.point(inverse.point(page)) - source_at_page(page)).length();
    assert!(error < 1e-6, "homography error {error}");
    let mut checked = 0usize;
    let mut maximum = 0u8;
    for y in (0..200).step_by(3) {
        for x in (0..300).step_by(3) {
            let source = source_at_page(crate::math::Point::new(x as f64 + 0.5, y as f64 + 0.5));
            if !(2. ..98.).contains(&source.x) || !(2. ..58.).contains(&source.y) {
                continue;
            }
            let t = (source.x / 100.).clamp(0., 1.);
            let expected = [
                ((1. - t) * 255.).round() as u8,
                0,
                (t * 255.).round() as u8,
                255,
            ];
            let offset = (y * 300 + x) * 4;
            for channel in 0..4 {
                maximum = maximum.max(actual[offset + channel].abs_diff(expected[channel]));
            }
            checked += 1;
        }
    }
    assert!(checked > 200, "only {checked} interior samples");
    assert!(maximum <= 1, "gradient oracle error {maximum}");
    let mut mixed = document.clone();
    mixed["pages"].as_array_mut().unwrap().push(json!({
        "id":"solid","name":"Solid","children":["flat"],"background":"#ffffff"
    }));
    mixed["nodes"]["flat"] = json!({
        "id":"flat","kind":"rectangle","width":40,"height":30,
        "fills":[{"kind":"solid","color":"#112233"}]
    });
    let mut mixed_engine = Engine::new();
    mixed_engine.load_document(&mixed.to_string()).unwrap();
    let solid_page = json!({"pageId":"solid","width":80,"height":60,"transparent":true,"view":{"x":0,"y":0,"zoom":1}});
    mixed_engine
        .compile_gpu_request(&solid_page.to_string())
        .unwrap();
}

#[test]
fn a_perspective_shadow_text_and_offset_keep_their_gates() {
    let mut shadow = fixture();
    shadow["nodes"]["shape"]["effects"] = json!([{
        "kind":"shadow","visible":true,"radius":4,"x":8,"y":6,
        "color":"#000000","opacity":0.5
    }]);
    let (_, with_shadow) = render_doc(&shadow);
    let (_, without) = render_doc(&fixture());
    assert_ne!(with_shadow, without);

    let mut text = fixture();
    text["nodes"]["shape"]["kind"] = json!("text");
    text["nodes"]["shape"]["text"] = json!("3D");
    text["nodes"]["shape"]["fontSize"] = json!(28);
    let mut engine = Engine::new();
    engine
        .load_font(include_bytes!(
            "../../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    engine.load_document(&text.to_string()).unwrap();
    let painted = engine.render(&perspective_options()).unwrap();
    assert!(
        painted
            .chunks_exact(4)
            .any(|pixel| pixel[..3] != [255, 255, 255])
    );

    let mut offset = fixture();
    offset["nodes"]["shape"]["pathOffset"] = json!(3.);
    let error = Engine::new()
        .load_document(&offset.to_string())
        .unwrap_err();
    assert!(
        error.contains("Tilt with perspective requires solid vector layers"),
        "{error}"
    );
}

fn tiny_spatial_document(preserve3d: bool, x: f64, y: f64, pose: Option<Value>) -> Value {
    let mut parent_spatial = json!({
        "perspective": {"distance": 500, "visible": true}
    });
    if preserve3d {
        parent_spatial["preserve3d"] = json!(true);
    }
    let mut child = json!({
        "id": "child", "kind": "rectangle",
        "width": 1e-170, "height": 1e-170,
        "transform": [1, 0, 0, 1, x, y],
        "fills": [{"kind": "solid", "color": "#2563eb", "opacity": 1, "visible": true}]
    });
    if let Some(pose) = pose {
        child["spatial"] = json!({"pose": pose});
    }
    json!({
        "schemaVersion": 42,
        "id": "tiny-spatial", "name": "Tiny spatial",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["parent"]}],
        "nodes": {
            "parent": {
                "id": "parent", "kind": "frame", "width": 300, "height": 200,
                "children": ["child"], "spatial": parent_spatial
            },
            "child": child
        }
    })
}

#[test]
fn tiny_shared_3d_face_has_finite_depth_and_valid_export() {
    for (x, y) in [(0., 0.), (100., 100.)] {
        let mut document: crate::scene::Document =
            serde_json::from_value(tiny_spatial_document(true, x, y, None)).unwrap();
        document.validate().unwrap();
        let patches = super::projections_deferred_text(&document).unwrap();
        let patch = &patches["child"];
        assert!(
            patch
                .transform
                .0
                .iter()
                .all(|v| v.is_finite() && v.abs() <= 1e7)
                && patch.transform.inverse().is_ok(),
            "{x}, {y}: {:?}",
            patch.transform.0
        );
        let outlines = super::export_view(&mut document, &[], false, None).unwrap();
        assert!(outlines.is_object());
        document.validate().unwrap();
    }
}

#[test]
fn tiny_perspective_pose_does_not_bypass_finite_plane_or_backface() {
    let pose = |rotate_y: f64, backface: bool| {
        json!({
            "rotateX": 0, "rotateY": rotate_y, "rotateZ": 0, "depth": 0,
            "origin": [0.5, 0.5], "visible": true, "backfaceVisible": backface
        })
    };
    for (x, y) in [(0., 0.), (100., 100.)] {
        for (rotate_y, backface) in [(0., true), (180., false)] {
            let mut document: crate::scene::Document = serde_json::from_value(
                tiny_spatial_document(false, x, y, Some(pose(rotate_y, backface))),
            )
            .unwrap();
            document.validate().unwrap();
            let patches = super::projections_deferred_text(&document).unwrap();
            for patch in patches.values() {
                assert!(
                    patch
                        .transform
                        .0
                        .iter()
                        .all(|v| v.is_finite() && v.abs() <= 1e7)
                        && patch.transform.inverse().is_ok(),
                    "{x}, {y}, {rotate_y}: {:?}",
                    patch.transform.0
                );
            }
            if !backface || x != 0. {
                assert!(!patches["child"].visible, "{x}, {y}, {rotate_y}");
            }
            let outlines = super::export_view(&mut document, &[], false, None).unwrap();
            assert!(outlines.is_object());
            document.validate().unwrap();
        }
    }
}
