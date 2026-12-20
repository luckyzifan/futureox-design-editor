use super::*;
use serde_json::json;

fn fixture() -> (Node, crate::geometry_snapshot::Prepared) {
    let node: Node = serde_json::from_value(
        json!({"id":"shadow","kind":"rectangle","width":120,"height":68,
        "fills":[{"kind":"solid","color":"#fff"}],
        "effects":[{"kind":"shadow","radius":35,"x":10,"y":15,"spread":0,"color":"#fff"}]}),
    )
    .unwrap();
    let fill = Rect::new(-2985, -10325, 7691, 4330);
    let prepared = crate::geometry_snapshot::Prepared {
        support_culled: false,
        subtree_cullable: false,
        leaf_guard_bounds: None,
        fill_bounds: None,
        matrix: Transform([64., 0., 0., 64., 0., 0.]),
        fill: Arc::new(Vec::new()),
        fill_program_bounds: fill,
        strokes: Vec::new(),
        open_strokes: Vec::new(),
        stroke_program_bounds: Vec::new(),
        bounds: fill.expand(6080),
        halo: 6080,
        segments: 0,
    };
    (node, prepared)
}
#[test]
fn opaque_backdrop_across_a_device_pixel_edge_keeps_partial_and_exposed_samples() {
    let (mut n, mut p) = fixture();
    n.effects[0].kind = "background-blur".into();
    n.fills[0].color = "#051227".into();
    let trapezoid = |bottom| crate::path::Contour {
        closed: true,
        points: vec![
            Point::new(-120., -80.),
            Point::new(120., -80.),
            Point::new(100.25, bottom),
            Point::new(-100.25, bottom),
        ],
    };
    let tile = Rect::new(-16, 20, 32, 16);
    p.fill = Arc::new(vec![trapezoid(32.)]);
    assert_eq!(constant_fill_coverage(&n, &p, tile), None);
    assert!(irrelevant_backdrop(&n, &p, tile, false, true));
    assert!(!irrelevant_backdrop(&n, &p, tile, false, false));
    assert!(!irrelevant_backdrop(
        &n,
        &p,
        Rect::new(98, 20, 16, 16),
        false,
        true
    ));
    n.fills[0].opacity = 0.5;
    assert!(!irrelevant_backdrop(&n, &p, tile, false, true));
    n.fills[0].opacity = 1.;
    p.fill = Arc::new(vec![trapezoid(32.25)]);
    assert!(!irrelevant_backdrop(&n, &p, tile, false, true));
}
#[test]
fn high_zoom_tile_straddling_an_opaque_backdrop_keeps_the_exposed_background() {
    let document = json!({"schemaVersion":18,"id":"d","name":"backdrop edge",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["picture","band"]}],"nodes":{
        "picture":{"id":"picture","kind":"rectangle","width":800,"height":400,"blend":"normal",
            "fills":[{"kind":"linear","color":"#3688ff","stops":[{"offset":0,"color":"#ffffff"},{"offset":1,"color":"#3688ff"}]}]},
        "band":{"id":"band","kind":"rectangle","width":600,"height":128,"blend":"normal",
            "fills":[{"kind":"solid","color":"#051227"}],
            "effects":[{"kind":"background-blur","radius":18.4,"color":"#000000"}]}}});
    let mut engine = Engine::new();
    engine.load_document(&document.to_string()).unwrap();
    let region = Rect::new(6380, 8000, 514, 514);
    let options = json!({"pageId":"p","width":514,"height":514,"view":{"x":0,"y":0,"zoom":64},
        "rasterProfile":"analytic","gpuViewport":region,"gpuAnalyticRegions":true});
    let scene = engine.compile_gpu_request(&options.to_string()).unwrap();
    assert_eq!(scene.output, Some(region));
    assert!(scene.nodes["band"].effects.is_empty());
    assert!(!scene.nodes["picture"].fills.is_empty());
    assert_eq!(engine.doc.as_ref().unwrap().nodes["band"].effects.len(), 1);
}
#[test]
fn topology_3200_offscreen_shadow_does_not_reach_the_tile() {
    let (n, p) = fixture();
    let tile = Rect::new(0, -300, 514, 514);
    assert!(!p.bounds.intersect(tile).empty());
    let exact = integrated_leaf_output_bounds(&n, &p).unwrap();
    assert!(exact.intersect(tile).empty());
    // A crop which actually receives the shadow must remain demanded.
    assert!(!exact.intersect(Rect::new(0, -4000, 514, 514)).empty());
}
#[test]
fn unsupported_effects_and_geometry_keep_the_conservative_path() {
    let (n, p) = fixture();
    for kind in ["inner-shadow", "background-blur", "glass", "texture"] {
        let mut other = n.clone();
        other.effects[0].kind = kind.into();
        assert!(integrated_leaf_output_bounds(&other, &p).is_none());
    }
    let mut other = n.clone();
    other.effects.push(n.effects[0].clone());
    assert!(integrated_leaf_output_bounds(&other, &p).is_none());
    let mut other = n.clone();
    other.effects[0].spread = 1.;
    assert!(integrated_leaf_output_bounds(&other, &p).is_none());
    let mut other = n.clone();
    other.children.push("child".into());
    assert!(integrated_leaf_output_bounds(&other, &p).is_none());
    let mut other = n.clone();
    other.fills[0].kind = "linear".into();
    assert!(integrated_leaf_output_bounds(&other, &p).is_none());
    let mut far = p.clone();
    far.fill_program_bounds = Rect::new(1_048_576, 0, 10, 10);
    assert!(integrated_leaf_output_bounds(&n, &far).is_none());
}
#[test]
fn fractional_radius_and_rotated_offsets_keep_all_tent_and_bilinear_taps() {
    let (mut n, mut p) = fixture();
    p.matrix = Transform([0., 2., -3., 0., 0., 0.]);
    p.fill_program_bounds = Rect::new(-100, -100, 200, 200);
    n.effects[0].radius = 3.1;
    n.effects[0].sketch_shadow_offset = true;
    let support = integrated_leaf_output_bounds(&n, &p).unwrap();
    for x in [-100, 99] {
        for y in [-100, 99] {
            for dx in -11..=11 {
                for dy in -11..=11 {
                    assert!(support.index(x + dx - 45, y + dy + 20).is_some());
                }
            }
        }
    }
}
