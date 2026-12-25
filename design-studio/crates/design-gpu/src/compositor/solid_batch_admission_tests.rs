use super::*;
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{Value, json};

fn compile(children: Value, nodes: Value) -> GpuScene {
    let document = json!({
        "schemaVersion": 1, "id": "d", "name": "solid batch admission",
        "pages": [{"id": "p", "name": "p", "children": children, "background": "#ffffff"}],
        "nodes": nodes
    });
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 240, "height": 160, "transparent": true,
        "rasterProfile": "figma", "view": {"x": 0, "y": 0, "zoom": 1}
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&document.to_string()).unwrap();
    engine.compile_gpu(&options).unwrap()
}
fn solid(id: &str, x: f64, y: f64, w: f64, h: f64) -> Value {
    json!({"id":id,"kind":"rectangle","transform":[1,0,0,1,x,y],"width":w,"height":h,
            "fills":[{"kind":"solid","color":"#336699"}]})
}
fn node<'a>(scene: &'a GpuScene, id: &str) -> &'a GpuNode {
    &scene.nodes[id]
}

#[test]
fn concealed_glass_is_not_an_independent_solid_even_after_effect_stripping() {
    let mut scene = compile(json!(["a"]), json!({"a":solid("a",0.,0.,40.,24.)}));
    assert!(batchable(&scene, node(&scene, "a")));
    let key = scene.nodes.keys().next().unwrap().clone();
    scene.nodes.get_mut(&key).unwrap().optical_prefix_next = Some("next".into());
    assert!(!batchable(&scene, node(&scene, "a")));
}

#[test]
fn whole_pixel_rectangle_runs_on_one_instanced_draw() {
    let scene = compile(json!(["a"]), json!({"a": solid("a", 10., 12., 40., 24.)}));
    let n = node(&scene, "a");
    // Shape-local bounds on the 2x export lattice: (0.5, 0.5) to (40.5, 24.5).
    assert_eq!(rect_box(&scene, n), Some([1., 1., 81., 49.]));
    assert!(batchable(&scene, n));
}

#[test]
fn fractional_edges_batch_through_the_exact_sampled_program() {
    let scene = compile(
        json!(["a"]),
        json!({"a": solid("a", 10.5, 12.25, 40., 24.)}),
    );
    let n = node(&scene, "a");
    // The rectangle fast test needs whole-pixel edges, but the sampled
    // interval program classifies each coherent sample exactly, so the
    // instanced batch evaluates the same program words.
    assert_eq!(rect_box(&scene, n), None);
    assert_eq!(
        area_program_first(&scene, &n.fill),
        n.fill.area.as_ref().map(|a| a.first)
    );
    assert!(batchable(&scene, n));
    let mut out = Vec::new();
    assert!(leaf_instances(&scene, n, true, &mut out).unwrap());
    assert_eq!(out.len(), 1);
    assert!(matches!(out[0].shape, BatchShape::Area { .. }));
    // The diagnostic switch restores the historical draws.
    out.clear();
    assert!(!leaf_instances(&scene, n, false, &mut out).unwrap());
}

#[test]
fn rounded_and_rotated_rectangles_batch_through_the_sampled_program() {
    let mut rounded = solid("a", 10., 12., 40., 24.);
    rounded["radii"] = json!([6, 6, 6, 6]);
    let mut rotated = solid("b", 10., 12., 40., 24.);
    let (sin, cos) = 0.5_f64.sin_cos();
    rotated["transform"] = json!([cos, sin, -sin, cos, 10., 12.]);
    let scene = compile(json!(["a", "b"]), json!({"a": rounded, "b": rotated}));
    for id in ["a", "b"] {
        let n = node(&scene, id);
        assert_eq!(rect_box(&scene, n), None, "{id}");
        assert!(batchable(&scene, n), "{id}");
        let mut out = Vec::new();
        assert!(leaf_instances(&scene, n, true, &mut out).unwrap(), "{id}");
        assert!(matches!(out[0].shape, BatchShape::Area { .. }), "{id}");
    }
}

#[test]
fn translucent_solid_fill_keeps_its_layered_draw() {
    let mut painted = solid("a", 10., 12., 40., 24.);
    painted["fills"] = json!([{"kind":"solid","color":"#336699","opacity":0.5}]);
    let scene = compile(json!(["a"]), json!({"a": painted}));
    let n = node(&scene, "a");
    assert_eq!(rect_box(&scene, n), None);
    assert!(!batchable(&scene, n));
}

#[test]
fn gradients_images_and_multiple_fills_are_not_solid_instances() {
    let mut gradient = solid("a", 10., 12., 40., 24.);
    gradient["fills"] = json!([{"kind":"linear","color":"#336699","angle":0.,
            "stops":[{"offset":0.,"color":"#336699"},{"offset":1.,"color":"#ffffff"}]}]);
    let mut two = solid("b", 10., 12., 40., 24.);
    two["fills"] = json!([
        {"kind":"solid","color":"#336699"},
        {"kind":"solid","color":"#ffffff"}
    ]);
    let scene = compile(json!(["a", "b"]), json!({"a": gradient, "b": two}));
    for id in ["a", "b"] {
        assert!(!batchable(&scene, node(&scene, id)), "{id}");
    }
}

#[test]
fn translucent_strokes_effects_opacity_and_blend_keep_their_draws() {
    let mut stroked = solid("a", 10., 12., 40., 24.);
    stroked["strokes"] =
        json!([{"paint":{"kind":"solid","color":"#000000","opacity":0.5},"width":2.}]);
    let mut shadowed = solid("b", 10., 12., 40., 24.);
    shadowed["effects"] = json!([{"kind":"shadow","radius":4.,"color":"#000000"}]);
    let mut translucent = solid("c", 10., 12., 40., 24.);
    translucent["opacity"] = json!(0.5);
    let mut blended = solid("d", 10., 12., 40., 24.);
    blended["blend"] = json!("multiply");
    let scene = compile(
        json!(["a", "b", "c", "d"]),
        json!({"a": stroked, "b": shadowed, "c": translucent, "d": blended}),
    );
    for id in ["a", "b", "c", "d"] {
        assert!(!batchable(&scene, node(&scene, id)), "{id}");
    }
}

#[test]
fn opaque_center_stroke_and_stroke_only_leaves_join_the_batch() {
    let mut painted = solid("a", 10., 12., 40., 24.);
    painted["strokes"] = json!([{"paint":{"kind":"solid","color":"#000000"},"width":2.}]);
    let stroke_only = |id: &str, opacity: f64| {
        json!({"id":id,"kind":"vector","width":40,"height":24,
            "transform":[1,0,0,1,60,12],
            "network":{
                "fillRule":"nonzero",
                "vertices":[{"id":"p","x":2,"y":2},{"id":"q","x":30,"y":4},{"id":"r","x":20,"y":20}],
                "edges":[{"id":"pq","from":"p","to":"q"},{"id":"qr","from":"q","to":"r"},{"id":"rp","from":"r","to":"p"}]
            },
            "strokes":[{"paint":{"kind":"solid","color":"#204060","opacity":opacity},"width":3.}]})
    };
    let scene = compile(
        json!(["a", "b", "c"]),
        json!({"a": painted, "b": stroke_only("b", 1.), "c": stroke_only("c", 0.5)}),
    );
    let mut out = Vec::new();
    assert!(leaf_instances(&scene, node(&scene, "a"), true, &mut out).unwrap());
    assert_eq!(out.len(), 2, "fill first, opaque stroke second");
    assert!(matches!(
        out[0].shape,
        BatchShape::Area { .. } | BatchShape::Rect { .. }
    ));
    assert!(matches!(out[1].shape, BatchShape::Area { .. }));
    assert_eq!(out[1].color[3], 1., "premultiplied stroke is opaque");
    out.clear();
    assert!(leaf_instances(&scene, node(&scene, "b"), true, &mut out).unwrap());
    assert_eq!(out.len(), 1);
    assert!(matches!(out[0].shape, BatchShape::Area { .. }));
    out.clear();
    // A translucent stroke's partial coherent coverage rounds through the
    // mask multiply on the historical path; only opaque paint is identical.
    assert!(!leaf_instances(&scene, node(&scene, "c"), true, &mut out).unwrap());
    assert!(out.is_empty());
}

#[test]
fn plain_rectangles_inside_a_clipping_frame_stay_batched() {
    let frame = json!({"id":"frame","kind":"frame","clip":true,"children":["a","b"],
            "transform":[1,0,0,1,4,4],"width":80,"height":60,
            "fills":[{"kind":"solid","color":"#ffffff"}]});
    let scene = compile(
        json!(["frame"]),
        json!({"frame": frame, "a": solid("a", 10., 12., 40., 24.),
                "b": solid("b", 60., 12., 20., 24.)}),
    );
    assert!(node(&scene, "frame").clip);
    for id in ["a", "b"] {
        assert!(batchable(&scene, node(&scene, id)), "{id}");
    }
    // The frame itself owns children and a fill, so it keeps its draws.
    assert!(!batchable(&scene, node(&scene, "frame")));
}

#[test]
fn rectangles_below_a_rotated_parent_use_the_sampled_program() {
    let (sin, cos) = 0.25_f64.sin_cos();
    let frame = json!({"id":"frame","kind":"frame","clip":true,"children":["a"],
            "transform":[cos, sin, -sin, cos, 40., 40.],"width":80,"height":60,
            "fills":[{"kind":"solid","color":"#ffffff"}]});
    let scene = compile(
        json!(["frame"]),
        json!({"frame": frame, "a": solid("a", 10., 12., 40., 24.)}),
    );
    let n = node(&scene, "a");
    assert_eq!(rect_box(&scene, n), None);
    // Transformed rectangles no longer satisfy the whole-pixel fast test
    // but still carry an exact sampled interval program.
    assert!(area_program_first(&scene, &n.fill).is_some());
}

#[test]
fn issue_2637_multitone_noise_uniforms_use_effect_opacity_without_color_alpha() {
    let mut rect = solid("a", 0., 0., 16., 16.);
    rect["effects"] = json!([{
        "kind": "noise",
        "visible": true,
        "color": "color(srgb 0 0 0 / 0)",
        "opacity": 0.75,
        "noise": {
            "mode": "multitone",
            "noiseSize": [1.0, 1.0],
            "density": 0.5,
            "seed": 7
        }
    }]);
    let scene = compile(json!(["a"]), json!({ "a": rect }));
    let mut fx = node(&scene, "a").effects[0].clone();
    let mut uniforms = [0_f32; 256];
    configure_noise_uniforms(&scene, &fx, &mut uniforms).unwrap();
    assert!(
        (uniforms[32] - 0.75).abs() < 1e-6,
        "multitone primary alpha must equal fx.opacity (0.75), got {}",
        uniforms[32]
    );
    fx.noise.as_mut().unwrap().mode = "monotone".into();
    let mut mono = [0_f32; 256];
    configure_noise_uniforms(&scene, &fx, &mut mono).unwrap();
    assert_eq!(mono[32], 0.0, "monotone still multiplies fx.color alpha");
}

#[test]
fn image_keys_separate_adjusted_textures_without_changing_plain_uris() {
    assert_eq!(
        image_key("data:image/png;base64,AA", 0, None),
        "data:image/png;base64,AA"
    );
    assert_eq!(image_key("u", 2, None), "u#2");
    assert_eq!(image_key("u", 0, Some("a")), "u#0@a");
    assert_eq!(image_key("u", 3, Some("a")), "u#3@a");
    assert_ne!(image_key("u", 0, Some("a")), image_key("u", 0, Some("b")));
    assert_eq!(image_adjust_tag(None), None);
    assert_eq!(
        image_adjust_tag(Some(
            &futureox_design_kernel::image_adjust::ImageAdjust::default()
        )),
        None
    );
    let adjust = futureox_design_kernel::image_adjust::ImageAdjust {
        exposure: 0.4,
        ..Default::default()
    };
    assert_ne!(image_adjust_tag(Some(&adjust)), None);
    for key in ["data:image/png;base64,AA", "u#2", "u#0@a", "u#3@a"] {
        let (uri, level) = image_key_parts(key);
        assert_eq!(
            image_key(uri, level, if key.contains('@') { Some("a") } else { None }),
            key
        );
    }
}

#[test]
fn adjusted_image_pixels_match_the_cpu_srgb_core_and_keep_premultiplication() {
    let adjust = futureox_design_kernel::image_adjust::ImageAdjust {
        exposure: 0.8,
        contrast: 0.3,
        color: 0.4,
        temperature: 0.2,
        ..Default::default()
    };
    let straight = [128. / 255., 77. / 255., 51. / 255.];
    let expected = adjust.apply_srgb(straight);
    let mut source = futureox_design_kernel::blend::Surface::new(Rect::new(0, 0, 2, 1)).unwrap();
    source.pixels = vec![
        Pixel([straight[0], straight[1], straight[2], 1.]),
        Pixel([straight[0] * 0.5, straight[1] * 0.5, straight[2] * 0.5, 0.5]),
    ];
    let adjusted = adjusted_image_pixels(&source, &adjust, false);
    for (got, expected) in adjusted[0].0.iter().zip(expected.iter()) {
        assert!((got - expected).abs() < 1e-6);
    }
    // Premultiplied half-alpha input round-trips through straight alpha.
    for (got, expected) in adjusted[1].0.iter().zip(expected.iter()) {
        assert!((got - expected * 0.5).abs() < 1e-6);
    }
    // Zero alpha is never unpremultiplied.
    let mut transparent =
        futureox_design_kernel::blend::Surface::new(Rect::new(0, 0, 1, 1)).unwrap();
    transparent.pixels = vec![Pixel([0., 0., 0., 0.])];
    assert_eq!(
        adjusted_image_pixels(&transparent, &adjust, true),
        transparent.pixels
    );
}

#[test]
fn geometric_shadow_gate_matches_the_cpu_knockout_conditions() {
    use crate::shadow_optics::geometric_shadow_gate;
    let ok =
        || geometric_shadow_gate(false, "shadow", true, Some(false), false, false, true, false);
    assert!(ok());
    assert!(!geometric_shadow_gate(
        true,
        "shadow",
        true,
        Some(false),
        false,
        false,
        true,
        false
    ));
    assert!(!geometric_shadow_gate(
        false,
        "inner-shadow",
        true,
        Some(false),
        false,
        false,
        true,
        false
    ));
    assert!(!geometric_shadow_gate(
        false,
        "shadow",
        false,
        Some(false),
        false,
        false,
        true,
        false
    ));
    assert!(!geometric_shadow_gate(
        false,
        "shadow",
        true,
        Some(true),
        false,
        false,
        true,
        false
    ));
    assert!(!geometric_shadow_gate(
        false, "shadow", true, None, false, false, true, false
    ));
    assert!(!geometric_shadow_gate(
        false,
        "shadow",
        true,
        Some(false),
        true,
        false,
        true,
        false
    ));
    assert!(!geometric_shadow_gate(
        false,
        "shadow",
        true,
        Some(false),
        false,
        true,
        true,
        false
    ));
    assert!(!geometric_shadow_gate(
        false,
        "shadow",
        true,
        Some(false),
        false,
        false,
        false,
        false
    ));
    // Visible Glass effects keep their body silhouette for outer shadows unless
    // show_shadow_behind_node is explicitly true.
    assert!(geometric_shadow_gate(
        false, "shadow", true, None, false, false, false, true
    ));
    assert!(geometric_shadow_gate(
        false,
        "shadow",
        true,
        Some(false),
        false,
        false,
        false,
        true
    ));
    assert!(!geometric_shadow_gate(
        false,
        "shadow",
        true,
        Some(true),
        false,
        false,
        false,
        true
    ));
}
