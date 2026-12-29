use super::*;
use crate::{
    blend::{Pixel, Surface},
    optics::{GlassShape, field},
};
use serde_json::json;

fn lens(depth: f64, refraction: f64, dispersion: f64, radius: f64) -> Node {
    serde_json::from_value(json!({"id":"lens","kind":"rectangle","width":96,"height":64,
            "radii":[16,16,16,16],"fills":[{"kind":"solid","color":"#ffffff","opacity":0.14}],
            "effects":[{"kind":"glass","radius":radius,"color":"#000000","opacity":1,"glass":{"depth":depth,
                "refraction":refraction,"dispersion":dispersion,"lightAngle":31.25,"lightIntensity":0.75}}]})).unwrap()
}

#[test]
fn analytic_glass_support_is_smaller_without_changing_general_fallbacks() {
    let node = lens(8., 0.5, 0.3, 12.);
    let region = Rect::new(0, 0, 516, 516);
    assert_eq!(halo(&node, Transform([4., 0., 0., 4., 0., 0.])), 163);
    assert_eq!(
        analytic_glass_halo(&node, Transform([4., 0., 0., 4., 0., 0.]), region),
        Some(68)
    );
    assert!(
        analytic_glass_halo(&node, Transform([2., 0., 0., 0.75, 0.125, 0.375]), region).is_some()
    );
    for matrix in [
        Transform([1., 0.2, 0., 1., 0., 0.]),
        Transform([1., 0., 0.2, 1., 0., 0.]),
        Transform([0., 1., -1., 0., 0., 0.]),
    ] {
        assert!(analytic_glass_halo(&node, matrix, region).is_none());
    }
    assert!(
        analytic_glass_halo(&node, Transform::default(), Rect::new(1_048_576, 0, 16, 16)).is_none()
    );
    let mut other = node.clone();
    other.smoothing = 0.5;
    assert!(analytic_glass_halo(&other, Transform::default(), region).is_none());
    other = node.clone();
    other.kind = "ellipse".into();
    assert!(analytic_glass_halo(&other, Transform::default(), region).is_none());
    other = node.clone();
    other.effects.push(node.effects[0].clone());
    assert!(analytic_glass_halo(&other, Transform::default(), region).is_none());
}

#[test]
fn sketch_glass_samples_follow_both_lens_axes_and_native_depth() {
    // Sketch 2026.4.2, 1x, r=12, distortion 55%, no blur or dispersion.
    // A backdrop ramp of 2 red codes per x and 3 green codes per y gives
    // the two source offsets independently. Allow one pixel for the fit.
    for (width, height, depth, x, y, dx, dy) in [
        (104., 62., 8., 26, 0, 15.5, 30.7),
        (104., 62., 8., 7, 5, 14.5, 14.),
        (104., 62., 0., 52, 1, 0., 13.),
        (104., 62., 4., 52, 3, 0., 4.3),
        (104., 62., 12., 52, 3, 0., 19.),
        (104., 62., 16., 52, 4, 0., 18.7),
        (36., 36., 8., 18, 3, 0., 5.7),
        (84., 84., 8., 42, 3, 0., 18.),
        (110., 100., 8., 55, 3, 0., 18.3),
        (124., 48., 8., 62, 3, 0., 10.3),
    ] {
        let mut node = lens(depth, 0.55, 0., 0.);
        let glass = node.effects[0].glass.as_mut().unwrap();
        glass.material = Some("custom".into());
        glass.light_intensity = 0.;
        for (size, x, y, expected) in [
            ([width, height], x, y, [dx, dy]),
            ([height, width], y, x, [dy, dx]),
        ] {
            let shape = GlassShape {
                size,
                radius: 12.,
                radii: None,
            };
            let sample = Rect::new(x, y, 1, 1);
            let ray = field(sample, shape, Transform::default(), glass, None).unwrap();
            for axis in 0..2 {
                assert!(
                    (ray[axis] - expected[axis]).abs() <= 1.,
                    "{size:?} depth={depth} ({x},{y}) {ray:?} vs {expected:?}"
                );
            }
        }
    }
}

#[test]
fn sketch_glass_support_covers_rotated_corner_rays_independent_of_depth() {
    let mut node = lens(1., 1., 1., 0.);
    node.radii = [0.; 4];
    let effect = &mut node.effects[0];
    effect.sketch_backdrop = true;
    let glass = effect.glass.as_mut().unwrap();
    glass.material = Some("custom".into());
    let shape = GlassShape::from_node(&node).unwrap();
    let glass = node.effects[0].glass.as_ref().unwrap();
    let sample = Rect::new(0, 0, 1, 1);
    assert!(analytic_glass_halo(&node, Transform::default(), sample).is_none());
    // The top-left corner maps to the first pixel centre. The two local
    // displacement components project onto one device axis.
    let c = std::f64::consts::FRAC_1_SQRT_2;
    let matrix = Transform([c, c, -c, c, 0.5, 0.5]);
    let ray = field(sample, shape, matrix, glass, None).unwrap();
    let reach = ray[1] * (1. + glass.chromatic_aberration());
    assert!(reach > 90.);
    assert!(halo(&node, matrix) >= reach.ceil() as i32);
}

#[test]
fn compiler_only_reduces_managed_integrated_glass_support() {
    let node = lens(8., 0.5, 0.3, 12.);
    for managed in [false, true] {
        for profile in ["analytic", "figmaSubpixel", "figma"] {
            let mut document = json!({"schemaVersion":5,"id":"d","name":"support",
                    "pages":[{"id":"p","name":"p","background":"#808080","children":["lens"]}],
                    "nodes":{"lens":node}});
            if managed {
                document["colorManagement"] =
                    serde_json::to_value(crate::color::ColorSettings::default()).unwrap();
            }
            let mut engine = Engine::new();
            engine.load_document(&document.to_string()).unwrap();
            let options: RenderOptions =
                serde_json::from_value(json!({"pageId":"p","width":32,"height":32,
                    "view":{"x":-16.125,"y":-0.375,"zoom":1},"rasterProfile":profile,"grid":false}))
                .unwrap();
            let scene = engine.compile_gpu(&options).unwrap();
            let scale = if profile == "figma" { 2. } else { 1. };
            let viewport = Rect::new(0, 0, (32. * scale) as u32, (32. * scale) as u32);
            let matrix = Transform([scale, 0., 0., scale, -16.125 * scale, -0.375 * scale]);
            let support = if managed && profile != "analytic" {
                analytic_glass_halo(&node, matrix, viewport).unwrap()
            } else {
                halo(&node, matrix)
            };
            assert_eq!(
                scene.extent,
                viewport.expand(support),
                "managed={managed} profile={profile}"
            );
        }
    }
}

#[test]
fn camera_residency_restores_exact_geometry_after_program_pressure() {
    let mut engine = Engine::new();
    engine.load_document(r##"{"schemaVersion":1,"id":"d","name":"d","pages":[{"id":"p","name":"p","background":"#ffffff","children":["r"]}],
            "nodes":{"r":{"id":"r","kind":"ellipse","width":45,"height":25,"fills":[{"kind":"solid","color":"#e58943"}]}}}"##).unwrap();
    let options = |x| {
        serde_json::json!({
            "pageId":"p","width":96,"height":64,"view":{"x":x,"y":0.375,"zoom":1.25},"rasterProfile":"analytic"
        }).to_string()
    };
    let a = options(0.125);
    let exact = engine
        .compile_gpu_request(&a)
        .unwrap()
        .into_packet()
        .unwrap();
    let cache = engine.camera_prepare.as_mut().unwrap();
    let prepared = cache.prepared.clone();
    assert!(cache.programs.bytes > 0);
    engine.compile_gpu_request(&options(13.125)).unwrap();
    let leave = engine.camera_residency.entries.front().unwrap();
    let available = leave.1 - leave.0.programs.bytes - leave.0.fragments.bytes;
    engine
        .camera_residency
        .reserve_frame_resources(CameraResidency::LIMIT - available);
    assert_eq!(engine.camera_residency.program_trims, 1);
    assert_eq!(engine.camera_residency.evictions, 0);
    assert_eq!(engine.camera_residency.bytes, available);
    let actual = engine
        .compile_gpu_request(&a)
        .unwrap()
        .into_packet()
        .unwrap();
    assert_eq!(engine.camera_residency.restores, 1);
    assert!(Arc::ptr_eq(
        &prepared,
        &engine.camera_prepare.as_ref().unwrap().prepared
    ));
    assert_eq!(actual, exact);
}

#[test]
fn shared_camera_prepare_matches_per_tile_compile_byte_for_byte() {
    // The union prepare guard is a superset of every per-tile guard: leaves
    // outside the tile are empty under the tile guard and cull to zero
    // under the union guard, so each tile's scene must serialize
    // identically either way. Pan/edit reuse depends on this identity.
    let mut engine = Engine::new();
    engine
            .load_document(
                &json!({"schemaVersion":5,"id":"d","name":"tiles",
                    "colorManagement":crate::color::ColorSettings::default(),
                    "pages":[{"id":"p","name":"p","background":"#808080",
                        "children":["frame","offscreen"]}],
                    "nodes":{"frame":{"id":"frame","kind":"frame","width":1200,"height":800,
                        "clip":true,"radii":[16,16,16,16],"fills":[{"kind":"solid","color":"#ffffff"}],
                        "children":["box","lens"],
                        "effects":[{"kind":"shadow","radius":8,"y":8,"color":"#000000","opacity":0.5}]},
                        "box":{"id":"box","kind":"rectangle","width":640,"height":480,
                            "transform":[1.,0.,0.,1.,300.5,200.25],"radii":[12,12,12,12],
                            "fills":[{"kind":"solid","color":"#3777e8"}],
                            "strokes":[{"paint":{"kind":"solid","color":"#101321","opacity":0.6},
                                "width":3,"align":"inside"}]},
                        "lens":lens(8., 0.5, 0.3, 12.),
                        "offscreen":{"id":"offscreen","kind":"rectangle","width":24,"height":24,
                            "transform":[1,0,0,1,8000,8000],"fills":[{"kind":"solid","color":"#333333"}]}}})
                    .to_string(),
            )
            .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({"pageId":"p",
            "width":514,"height":514,"view":{"x":-512.,"y":-512.,"zoom":1.},
            "rasterProfile":"figmaSubpixel"}))
    .unwrap();
    let union = Rect::new(-1, -1, 1543, 1543);
    // Prime the camera cache through a neighbouring tile first.
    engine
        .compile_gpu_region(&options, Rect::new(511, 511, 514, 514), Some(union))
        .unwrap();
    assert!(engine.camera_prepare.as_ref().unwrap().prepared["offscreen"].support_culled);
    for region in [
        Rect::new(-1, -1, 514, 514),
        Rect::new(511, -1, 514, 514),
        Rect::new(255, 255, 514, 514),
    ] {
        let mut reference = Engine::new();
        reference
            .load_document(&serde_json::to_string(engine.doc.as_ref().unwrap()).unwrap())
            .unwrap();
        let legacy = reference
            .compile_gpu_region(&options, region, None)
            .unwrap();
        let shared = engine
            .compile_gpu_region(&options, region, Some(union))
            .unwrap();
        assert_eq!(
            serde_json::to_string(&legacy).unwrap(),
            serde_json::to_string(&shared).unwrap(),
            "tile {region:?} must be byte-identical under the shared prepare"
        );
    }
    let region = Rect::new(255, 255, 514, 514);
    let before = engine
        .compile_gpu_region(&options, region, Some(union))
        .unwrap()
        .into_packet()
        .unwrap();
    let hits = engine.gpu_compile_cache_stats()["hits"].as_u64().unwrap();
    let repeated = engine
        .compile_gpu_region(&options, region, Some(union))
        .unwrap()
        .into_packet()
        .unwrap();
    assert_eq!(before, repeated);
    let prepared = engine.camera_prepare.as_ref().unwrap().prepared.clone();
    let within = engine
        .compile_gpu_region(&options, region, Some(region))
        .unwrap()
        .into_packet()
        .unwrap();
    assert_eq!(before, within);
    assert!(Arc::ptr_eq(
        &prepared,
        &engine.camera_prepare.as_ref().unwrap().prepared
    ));
    assert!(engine.gpu_compile_cache_stats()["hits"].as_u64().unwrap() > hits);
    assert!(
        engine.gpu_compile_cache_stats()["bytes"].as_u64().unwrap() <= ProgramCache::LIMIT as u64
    );
    let mut document = engine.doc.as_ref().unwrap().clone();
    document.nodes.get_mut("frame").unwrap().transform.0[4] += 16.;
    engine
        .load_document(&serde_json::to_string(&document).unwrap())
        .unwrap();
    let changed = engine
        .compile_gpu_region(&options, region, Some(union))
        .unwrap()
        .into_packet()
        .unwrap();
    let fresh = engine
        .compile_gpu_region(&options, region, None)
        .unwrap()
        .into_packet()
        .unwrap();
    assert_eq!(
        changed, fresh,
        "a geometry revision must discard old compiled programs"
    );
    assert!(
        changed != before,
        "visible geometry changed after the revision"
    );
}

#[test]
fn enclosed_curve_leaves_match_a_tile_local_flatten_across_a_pose() {
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    for i in 0..36 {
        let id = format!("v{i}");
        children.push(serde_json::Value::String(id.clone()));
        let x = (i % 12) as f64 * 48.;
        let y = (i / 12) as f64 * 40.;
        let mut node = json!({"id":id,"kind":"vector","width":30.,"height":22.,
                "transform":[1.,0.,0.,1.,x,y],
                "fills":[{"kind":"solid","color":"#3a6ea5"}],
                "vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[0.,0.]},{"cubic":[-4.,8.,28.,-6.,22.,18.]},{"line":[0.,18.]},"close"]}});
        if i % 5 == 0 {
            node["strokes"] =
                json!([{"paint":{"kind":"solid","color":"#111111"},"width":1.5,"align":"center"}]);
        }
        nodes.insert(id, node);
    }
    // This cubic crosses the x=512 tile boundary. It must be flattened for
    // the tile guard, not copied from the wider preparation.
    children.push(json!("edge"));
    nodes.insert("edge".into(), json!({"id":"edge","kind":"vector","width":40.,"height":24.,
            "transform":[1.,0.,0.,1.,498.5,40.],
            "fills":[{"kind":"solid","color":"#c4554a"}],
            "vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[0.,0.]},{"cubic":[-12.,16.,36.,-8.,30.,20.]},{"line":[0.,20.]},"close"]}}));
    nodes.insert(
        "board".into(),
        json!({"id":"board","kind":"frame","width":1440.,"height":400.,"clip":true,
            "fills":[{"kind":"solid","color":"#dbe8f0"}],"children":children}),
    );
    let document = json!({"schemaVersion":16,"id":"d","name":"enclosed",
            "colorManagement":crate::color::ColorSettings::default(),
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["board"]}],
            "nodes":nodes})
    .to_string();
    let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":514,"height":514,
            "view":{"x":-20.5,"y":8.25,"zoom":1.},"rasterProfile":"figmaSubpixel","transparent":true,"grid":false})).unwrap();
    let union = Rect::new(0, 0, 1026, 514);
    let regions = [Rect::new(0, 0, 514, 514), Rect::new(512, 0, 514, 514)];
    let mut shared = Engine::new();
    shared.load_document(&document).unwrap();
    shared
        .compile_gpu_region(&options, regions[0], Some(union))
        .unwrap();
    for region in regions {
        let mut reference = Engine::new();
        reference.load_document(&document).unwrap();
        let legacy = reference
            .compile_gpu_region(&options, region, None)
            .unwrap();
        let reused = shared
            .compile_gpu_region(&options, region, Some(union))
            .unwrap();
        assert_eq!(
            serde_json::to_string(&legacy).unwrap(),
            serde_json::to_string(&reused).unwrap(),
            "tile {region:?}"
        );
    }
    let shift = Transform([1., 0., 0., 1., 7.25, 3.5]);
    let mut transforms = std::collections::BTreeMap::new();
    transforms.insert("board".into(), shift);
    assert!(
        shared.apply_interaction_transforms(&transforms).unwrap(),
        "pose must stay on the retained path"
    );
    let mut reference = Engine::new();
    reference.load_document(&document).unwrap();
    reference
        .compile_gpu_region(&options, regions[0], None)
        .unwrap();
    assert!(reference.apply_interaction_transforms(&transforms).unwrap());
    for region in regions {
        let legacy = reference
            .compile_gpu_region(&options, region, None)
            .unwrap();
        let reused = shared
            .compile_gpu_region(&options, region, Some(union))
            .unwrap();
        assert_eq!(
            serde_json::to_string(&legacy).unwrap(),
            serde_json::to_string(&reused).unwrap(),
            "posed tile {region:?}"
        );
    }
}

#[test]
fn sibling_filters_and_multiple_backdrops_keep_conservative_support() {
    let node = lens(8., 0.5, 0.3, 12.);
    let base = json!({"schemaVersion":5,"id":"d","name":"support",
            "pages":[{"id":"p","name":"p","background":"#808080","children":["parent"]}],
            "nodes":{"parent":{"id":"parent","kind":"frame","width":200,"height":200,
                "children":["lens","other"],"effects":[{"kind":"shadow","radius":3,"color":"#000000","opacity":0.5}]},
                "lens":node,"other":{"id":"other","kind":"rectangle","width":20,"height":20,
                    "effects":[{"kind":"noise","radius":12,"amount":0.75,"opacity":0.18,"color":"#000000"}]}}});
    let check = |value: serde_json::Value| {
        let doc: Document = serde_json::from_value(value).unwrap();
        page_backdrops(&doc, &doc.pages[0].children).single_chain
    };
    assert!(
        check(base.clone()),
        "ancestor filter is already added by tree recursion; sibling noise is pointwise"
    );
    for kind in ["blur", "shadow", "texture", "glass", "background-blur"] {
        let mut value = base.clone();
        value["nodes"]["other"]["effects"][0]["kind"] = json!(kind);
        assert!(!check(value), "sibling {kind} needs conservative support");
    }
    let mut hidden = base;
    hidden["nodes"]["other"]["effects"][0]["kind"] = json!("blur");
    hidden["nodes"]["other"]["visible"] = json!(false);
    assert!(check(hidden));
}

#[test]
fn opaque_parent_uses_descendant_support_but_keeps_uncertain_edges_and_masks() {
    let mut glass = lens(8., 0.5, 0.3, 12.);
    glass.transform = Transform([1., 0., 0., 1., 200.125, 216.375]);
    let base = json!({"schemaVersion":5,"id":"d","name":"parent support",
            "colorManagement":crate::color::ColorSettings::default(),
            "pages":[{"id":"p","name":"p","background":"#808080","children":["frame"]}],
            "nodes":{"frame":{"id":"frame","kind":"frame","width":300,"height":300,
                "clip":true,"radii":[16,16,16,16],"fills":[{"kind":"solid","color":"#ffffff"}],
                "children":["lens"],"effects":[{"kind":"shadow","radius":8,"y":8,"color":"#000000","opacity":0.5}]},
                "lens":glass}});
    let compile = |document: serde_json::Value, offset: f64| {
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        let options:RenderOptions=serde_json::from_value(json!({"pageId":"p","width":32,"height":32,
                "view":{"x":-offset-0.125,"y":-offset-0.375,"zoom":1},"rasterProfile":"figmaSubpixel"})).unwrap();
        engine.compile_gpu(&options).unwrap()
    };
    let inside = compile(base.clone(), 220.);
    assert_eq!(inside.extent, Rect::new(0, 0, 32, 32).expand(19));
    assert!(inside.nodes["frame"].effects.is_empty());
    let boundary = compile(base.clone(), 258.);
    assert!(boundary.extent.w > inside.extent.w);
    assert!(!boundary.nodes["frame"].effects.is_empty());
    for (id, field, value) in [
        ("frame", "opacity", json!(0.75)),
        ("frame", "blend", json!("multiply")),
        ("frame", "clip", json!(false)),
        ("lens", "opacity", json!(0.5)),
        ("lens", "mask", json!(true)),
    ] {
        let mut document = base.clone();
        document["nodes"][id][field] = value;
        let scene = compile(document, 220.);
        assert!(
            scene.extent.w > inside.extent.w,
            "{id}.{field} must keep conservative support"
        );
    }
    let mut complex = base;
    let fill = complex["nodes"]["frame"]["fills"][0].clone();
    complex["nodes"]["frame"]["fills"]
        .as_array_mut()
        .unwrap()
        .push(fill);
    assert!(compile(complex, 220.).extent.w > inside.extent.w);
}

#[test]
fn support_contains_every_dispersion_ray_and_bilinear_neighbour() {
    for depth in [1., 8., 64., 1000.] {
        for refraction in [0., 0.5, 1.] {
            for dispersion in [0., 0.3, 1.] {
                for matrix in [
                    Transform([1., 0., 0., 1., -16.125, -16.375]),
                    Transform([2., 0., 0., 0.75, -32.375, -12.125]),
                    Transform([-0.5, 0., 0., 1.25, 48.625, -20.375]),
                ] {
                    let node = lens(depth, refraction, dispersion, 3.75);
                    let Some(support) = analytic_glass_halo(&node, matrix, Rect::new(0, 0, 32, 32))
                    else {
                        continue;
                    };
                    let glass = node.effects[0].glass.as_ref().unwrap();
                    let blur =
                        (node.effects[0].backdrop_radius() * matrix.max_scale()).ceil() as i32;
                    let shape = GlassShape::from_node(&node).unwrap();
                    for local in [
                        [0., 0.],
                        [16., 0.],
                        [48., 0.],
                        [96., 16.],
                        [96., 64.],
                        [48., 63.75],
                        [0., 32.],
                        [48., 32.],
                        // The refraction maximum is just inside the bevel,
                        // before transition to its much smaller outer rim.
                        [1., 32.],
                        [1.125, 32.],
                        [1.5, 32.],
                        [94.5, 32.],
                        [48., 1.],
                        [31.375, 1.125],
                        [48., 1.5],
                        [48., 62.5],
                    ] {
                        let p = matrix.point(Point::new(local[0], local[1]));
                        let region = Rect::new(p.x.floor() as i32, p.y.floor() as i32, 1, 1);
                        for sample in 0..4 {
                            let values = field(region, shape, matrix, glass, Some(sample)).unwrap();
                            let phase = crate::optics::sample_offset(Some(sample)).unwrap();
                            for tap in 0..8 {
                                let t = tap as f32 * (1_f32 / 7.) - 0.5;
                                for channel in 0..3 {
                                    let factor = 1.
                                        + (t + (0.5 - channel as f32 * 0.5))
                                            * glass.chromatic_aberration();
                                    for axis in 0..2 {
                                        let offset = phase[axis] + values[axis] * factor;
                                        for neighbour in
                                            [offset.floor() as i32, offset.floor() as i32 + 1]
                                        {
                                            assert!(
                                                neighbour.abs() + blur <= support,
                                                "depth={depth} r={refraction} d={dispersion} offset={offset} support={support}"
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn support_includes_nonzero_weight_red_ray_at_the_inner_bevel_peak() {
    let node = lens(128., 1., 1., 3.75);
    let glass = node.effects[0].glass.as_ref().unwrap();
    let output = Rect::new(31, 1, 1, 1);
    let support = analytic_glass_halo(&node, Transform::default(), output).unwrap();
    let values = field(
        output,
        GlassShape::from_node(&node).unwrap(),
        Transform::default(),
        glass,
        Some(0),
    )
    .unwrap();
    let t = 6_f32 * (1_f32 / 7.) - 0.5;
    let weight = 1. - (t * 2.).abs();
    assert!(
        weight > 0.,
        "A zero-weight endpoint cannot alone demonstrate lost pixels"
    );
    let factor = 1. + (t + 0.5) * glass.chromatic_aberration();
    let offset = crate::optics::sample_offset(Some(0)).unwrap();
    let delta = offset[1] + values[1] * factor;
    let last_tap = delta.floor() as i32 + 1;
    let required = last_tap + node.effects[0].backdrop_radius().ceil() as i32;
    assert!(
        required >= 154,
        "Keep this control beyond the rejected 150px bound"
    );
    assert!(
        support >= required,
        "support={support} actual nonzero-ray support={required} displacement={} factor={factor} delta={delta}",
        values[1]
    );
}

#[test]
fn cropped_filter_and_all_optical_read_operands_preserve_float_bits() {
    let output = Rect::new(0, 0, 9, 7);
    for (depth, refraction, dispersion, radius, matrix) in [
        (
            8.,
            0.5,
            0.3,
            1.,
            Transform([1., 0., 0., 1., -16.125, -0.375]),
        ),
        (
            8.,
            1.,
            1.,
            2.25,
            Transform([2., 0., 0., 2., -32.375, -1.125]),
        ),
        (
            24.,
            1.,
            1.,
            1.,
            Transform([1.25, 0., 0., 0.75, -20.625, -0.875]),
        ),
        (
            8.,
            0.,
            1.,
            3.75,
            Transform([-1., 0., 0., 1., 80.125, -0.125]),
        ),
    ] {
        let node = lens(depth, refraction, dispersion, radius);
        let required = analytic_glass_halo(&node, matrix, output).unwrap();
        let old = halo(&node, matrix);
        let make = |rect: Rect| {
            let mut image = Surface::new(rect).unwrap();
            for y in rect.y..rect.bottom() {
                for x in rect.x..rect.right() {
                    // Extended-range, fractional-alpha data; no byte encoding.
                    image.pixels[rect.index(x, y).unwrap()] = Pixel([
                        (x.rem_euclid(19) as f32 - 3.) / 8.,
                        y.rem_euclid(13) as f32 / 16.,
                        (x - y).rem_euclid(11) as f32 / 4.,
                        0.75,
                    ]);
                }
            }
            image
        };
        let full = make(output.expand(old + 3));
        let crop = make(output.expand(required));
        let filter_radius = node.effects[0].backdrop_radius() * matrix.max_scale();
        let full = crate::effects::linear_tent_blur(&full, filter_radius, false).unwrap();
        let crop = crate::effects::linear_tent_blur(&crop, filter_radius, false).unwrap();
        let shape = GlassShape::from_node(&node).unwrap();
        let glass = node.effects[0].glass.as_ref().unwrap();
        for sample in 0..4 {
            let af = field(full.rect, shape, matrix, glass, Some(sample)).unwrap();
            let bf = field(crop.rect, shape, matrix, glass, Some(sample)).unwrap();
            let phase = crate::optics::sample_offset(Some(sample)).unwrap();
            for y in output.y..output.bottom() {
                for x in output.x..output.right() {
                    let ai = full.rect.index(x, y).unwrap() * 4;
                    let bi = crop.rect.index(x, y).unwrap() * 4;
                    assert_eq!(
                        af[ai..ai + 4]
                            .iter()
                            .map(|v| v.to_bits())
                            .collect::<Vec<_>>(),
                        bf[bi..bi + 4]
                            .iter()
                            .map(|v| v.to_bits())
                            .collect::<Vec<_>>()
                    );
                    for tap in 0..8 {
                        for channel in 0..3 {
                            let t = tap as f32 * (1_f32 / 7.) - 0.5;
                            let factor = 1.
                                + (t + (0.5 - channel as f32 * 0.5)) * glass.chromatic_aberration();
                            let delta =
                                [phase[0] + af[ai] * factor, phase[1] + af[ai + 1] * factor];
                            let a = crate::material::sample(&full, x, y, delta, true);
                            let b = crate::material::sample(&crop, x, y, delta, true);
                            assert_eq!(
                                a.0.map(f32::to_bits),
                                b.0.map(f32::to_bits),
                                "crop altered optical operand at {x},{y}; depth={depth} refraction={refraction}"
                            );
                        }
                    }
                }
            }
        }
    }
}
