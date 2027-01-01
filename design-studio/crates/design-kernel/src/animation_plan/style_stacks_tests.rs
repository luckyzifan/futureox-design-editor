use super::PlanTree;
use crate::{Engine, RenderOptions, scene::Document};
use serde_json::json;

fn frames() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 44, "id": "d", "name": "Styles",
        "pages": [{"id":"p","name":"P","background":"#ffffff","children":["from","to"]}],
        "nodes": {
            "from": {"id":"from","kind":"frame","width":80,"height":80,
                "transform":[1,0,0,1,200,0],"children":["a"],
                "fills":[{"kind":"solid","color":"#ff0000"}]},
            "to": {"id":"to","kind":"frame","width":80,"height":80,"children":["b"],
                "strokes":[{"paint":{"kind":"solid","color":"#000000"},"width":4}],
                "effects":[{"kind":"blur","color":"#000000","radius":8}]},
            "a": {"id":"a","name":"Card","kind":"rectangle","width":24,"height":24,
                "transform":[1,0,0,1,10,20],
                "strokes":[{"paint":{"kind":"solid","color":"#000000","opacity":0.8},"width":2}],
                "effects":[{"kind":"shadow","color":"#000000","opacity":0.6,"x":4}]},
            "b": {"id":"b","name":"Card","kind":"rectangle","width":24,"height":24,
                "transform":[1,0,0,1,30,20],"fills":[{"kind":"solid","color":"#0000ff"}]}
        }
    }))
    .unwrap()
}

#[test]
fn root_and_child_fade_only_the_changed_styles_6673() {
    let doc = frames();
    for t in [0.25, 0.5, 0.75] {
        let sampled = PlanTree::sample_document(&doc, "from", "to", t).unwrap();
        sampled.validate().unwrap();
        let root = &sampled.nodes["to"];
        let card = &sampled.nodes["b"];
        assert_eq!(root.fills[0].opacity, 1. - t);
        assert_eq!(root.strokes[0].paint.opacity, t);
        assert_eq!(root.effects[0].radius, 8. * t);
        assert_eq!(card.fills[0].opacity, t);
        assert!((card.strokes[0].paint.opacity - 0.8 * (1. - t)).abs() < 1e-9);
        assert!((card.effects[0].opacity - 0.6 * (1. - t)).abs() < 1e-9);
        assert_eq!((root.opacity, card.opacity), (1., 1.));
        assert_eq!(card.transform.0[4], 10. + 20. * t);
        assert_eq!(sampled.nodes.len(), doc.nodes.len());
    }
}

#[test]
fn exact_render_shows_both_directions_of_the_fade_6673() {
    let mut doc = frames();
    for node in doc.nodes.values_mut() {
        node.strokes.clear();
        node.effects.clear();
    }
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p", "width":80, "height":80, "transparent":false, "grid":false,
        "rasterProfile":"analytic", "view":{"x":0,"y":0,"zoom":1}
    }))
    .unwrap();
    let original = serde_json::to_string(&doc).unwrap();
    for t in [-0.25, 0., 0.5, 1., 1.25] {
        let sample = PlanTree::sample_document(&doc, "from", "to", t).unwrap();
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(&sample).unwrap())
            .unwrap();
        let pixels = engine.render_exact(&options).unwrap();
        let at = |x: usize, y: usize| &pixels[4 * (80 * y + x)..4 * (80 * y + x + 1)];
        if t <= 0. {
            assert_eq!(at(4, 4), [255, 0, 0, 255]);
            assert!(sample.nodes["b"].fills.is_empty());
        } else if t >= 1. {
            assert!(sample.nodes["to"].fills.is_empty());
            assert_eq!(at(42, 30), [0, 0, 255, 255]);
        } else {
            let [r, g, b, a] = at(4, 4) else {
                unreachable!()
            };
            assert_eq!((*r, *a), (255, 255));
            assert!((127..=128).contains(g) && g == b);
            let card = at(30, 30);
            assert!(card[2] > card[0] && card[0] > card[1] && card[1] > 0);
        }
    }
    assert_eq!(serde_json::to_string(&doc).unwrap(), original);
}

#[test]
fn compatible_prefix_tweens_and_incompatible_tails_crossfade_6673() {
    let mut doc = frames();
    doc.nodes.get_mut("from").unwrap().fills.push(
        serde_json::from_value(json!({"kind":"solid","color":"#ffffff","blend":"multiply"}))
            .unwrap(),
    );
    doc.nodes.get_mut("to").unwrap().fills = serde_json::from_value(json!([
        {"kind":"solid","color":"#0000ff"},
        {"kind":"solid","color":"#00ff00"},
        {"kind":"solid","color":"#000000","visible":false}
    ]))
    .unwrap();
    let mid = PlanTree::sample_document(&doc, "from", "to", 0.5).unwrap();
    let fills = &mid.nodes["to"].fills;
    assert_eq!(fills.len(), 4);
    assert_eq!(fills[0].color, "#800080");
    assert_eq!(fills[0].opacity, 1.);
    assert_eq!(fills[1].blend, "multiply");
    assert_eq!(fills[1].opacity, 0.5);
    assert_eq!(fills[2].opacity, 0.5);
    assert!(!fills[3].visible);
}

#[test]
fn filters_fade_from_neutral_parameters_6673() {
    let mut doc = frames();
    doc.nodes.get_mut("to").unwrap().effects = serde_json::from_value(json!([
        {"kind":"zoom-blur","color":"#000000","zoomBlur":{"amount":6,"center":[0.5,0.5]}},
        {"kind":"color-controls","color":"#000000",
            "colorControls":{"brightness":0.5,"contrast":2,"saturation":0,"hue":0.5}},
        {"kind":"glass","color":"#ffffff","radius":12,"amount":10,
            "glass":{"depth":8,"refraction":0.5,"dispersion":0.25,"lightAngle":45,"lightIntensity":0.5}}
    ])).unwrap();
    let sample = PlanTree::sample_document(&doc, "from", "to", 0.5).unwrap();
    sample.validate().unwrap();
    let effects = &sample.nodes["to"].effects;
    assert_eq!(effects[0].zoom_blur.unwrap().amount, 3.);
    let c = effects[1].color_controls.unwrap();
    assert_eq!((c.brightness, c.contrast, c.saturation), (0.25, 1.5, 0.5));
    assert!((c.hue - 0.25).abs() < 1e-9);
    let g = effects[2].glass.as_ref().unwrap();
    assert_eq!((effects[2].radius, effects[2].amount), (6., 5.));
    assert_eq!(
        (g.refraction, g.dispersion, g.light_intensity),
        (0.25, 0.125, 0.25)
    );
}

#[test]
fn over_budget_crossfade_fades_through_neutral_without_growing_the_stack_6673() {
    let mut doc = frames();
    let limit = crate::capacity::paint_stack_limit();
    let old = &mut doc.nodes.get_mut("from").unwrap().fills;
    old.resize(limit, old[0].clone());
    doc.nodes.get_mut("to").unwrap().fills = serde_json::from_value(json!([
        {"kind":"solid","color":"#0000ff","blend":"multiply"}
    ]))
    .unwrap();
    for (t, len) in [(0.25, limit), (0.75, 1)] {
        let sample = PlanTree::sample_document(&doc, "from", "to", t).unwrap();
        sample.validate().unwrap();
        let fills = &sample.nodes["to"].fills;
        assert_eq!(fills.len(), len);
        assert!(fills.iter().all(|paint| paint.opacity == 0.5));
    }
}
