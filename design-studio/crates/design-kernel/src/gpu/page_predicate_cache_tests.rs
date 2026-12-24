use super::*;
use serde_json::json;

#[test]
fn backdrop_samples_follow_ancestor_opacity_and_the_selected_effect() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion":20,"id":"d","name":"sampling",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["group"]}],
        "nodes":{
            "group":{"id":"group","kind":"group","width":80,"height":60,"children":["lens"]},
            "lens":{"id":"lens","kind":"rectangle","width":16,"height":20,
                    "effects":[{"kind":"background-blur","radius":2,"color":"#000000"}]}
        }
    }))
    .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p","width":32,"height":32,"rasterProfile":"figmaSubpixel",
        "view":{"x":0.25,"y":0.125,"zoom":1.5}
    }))
    .unwrap();
    let mut engine = Engine::new();
    let verify = |engine: &mut Engine, expected: bool| {
        for x in [0, 1024] {
            let scene = engine
                .compile_gpu_region(&options, Rect::new(x, 0, 32, 32), None)
                .unwrap();
            assert_eq!(scene.backdrop_samples, expected);
            assert_eq!(
                scene.backdrop_samples,
                crate::fidelity::has_backdrop(engine.doc.as_ref().unwrap(), &options)
            );
        }
    };
    // Complete same-document installs may retain a previous camera.
    for opacity in [1., 0., 0.125] {
        doc.nodes.get_mut("group").unwrap().opacity = opacity;
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        verify(&mut engine, opacity > 0.);
    }
    // A material patch followed by an identical reinstall before any
    // redraw must not revive the pre-patch page predicates.
    let before = doc.clone();
    doc.nodes.get_mut("group").unwrap().opacity = 0.;
    engine
        .apply_document_patch(&crate::editing::DocumentPatch::between(&before, &doc).unwrap())
        .unwrap();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    verify(&mut engine, false);

    doc.nodes.get_mut("group").unwrap().opacity = 1.;
    let lens = doc.nodes.get_mut("lens").unwrap();
    let mut identity = lens.effects[0].clone();
    identity.radius = 0.;
    lens.effects.insert(0, identity);
    // `selected_backdrop` skips a visible but inert leading slot (#4484), so
    // the optically active radius-2 blur stays selected whether or not the
    // inert identity slot in front of it is visible. Backdrop sampling must
    // follow that selected effect in both states.
    for visible in [true, false] {
        doc.nodes.get_mut("lens").unwrap().effects[0].visible = visible;
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        verify(&mut engine, true);
    }
}

#[test]
fn cached_presence_tracks_page_effect_visibility_and_document_mutation() {
    let mut d:Document=serde_json::from_value(json!({"schemaVersion":20,"id":"cache","name":"cache",
        "colorManagement":crate::color::ColorSettings::default(),
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["a"]},{"id":"q","name":"q","background":"#ffffff","children":["b"]}],
        "nodes":{"a":{"id":"a","kind":"rectangle","width":128,"height":128,"fills":[{"kind":"solid","color":"#123456"}]},
            "b":{"id":"b","kind":"rectangle","width":128,"height":128,"fills":[{"kind":"solid","color":"#fedcba"}]}}
    })).unwrap();
    let mut actual = Engine::new();
    actual
        .load_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    for mode in 0..5 {
        d.nodes.get_mut("a").unwrap().effects=match mode {
            1|2=>serde_json::from_value(json!([{"kind":"zoom-blur","color":"#000000","visible":mode==1,"zoomBlur":{"amount":10,"center":[4,4]}}])).unwrap(),
            3=>serde_json::from_value(json!([{"kind":"gaussian-blur","color":"#000000","radius":3.75}])).unwrap(),
            _=>vec![],
        };
        d.nodes.get_mut("b").unwrap().effects = if mode == 4 {
            serde_json::from_value(
                json!([{"kind":"background-blur","color":"#000000","radius":2.25}]),
            )
            .unwrap()
        } else {
            vec![]
        };
        actual
            .apply_document_patch(
                &serde_json::from_value(
                    json!({"nodes":{"a":d.nodes["a"],"b":d.nodes["b"]},"fields":{}}),
                )
                .unwrap(),
            )
            .unwrap();
        for page in ["p", "q", "p"] {
            for scale in [1., 1.25] {
                let options=json!({"pageId":page,"width":64,"height":64,"view":{"x":0.25,"y":-0.375,"zoom":scale},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":16,"h":16}}).to_string();
                let a = actual.compile_gpu_request(&options).unwrap();
                let properties = actual.world_support.as_ref().unwrap().properties;
                assert_eq!(properties.has_zoom, page == "p" && mode == 1);
                assert_eq!(properties.backdrops.single_chain, page == "q" && mode == 4);
                assert_eq!(a.backdrop_samples, page == "q" && mode == 4);
                let mut fresh = Engine::new();
                fresh
                    .load_document(&serde_json::to_string(&d).unwrap())
                    .unwrap();
                let b = fresh.compile_gpu_request(&options).unwrap();
                // Canonical JSON retains numeric spelling/sign rather than
                // Value's numeric equality; program arrays remain included.
                assert_eq!(
                    serde_json::to_string(&serde_json::to_value(a).unwrap()).unwrap(),
                    serde_json::to_string(&serde_json::to_value(b).unwrap()).unwrap(),
                    "mode {mode}, page {page}, scale {scale}"
                );
            }
        }
    }
}
