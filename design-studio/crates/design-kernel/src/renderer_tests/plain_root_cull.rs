use super::*;
use serde_json::json;

fn scene(offscreen: usize) -> String {
    let mut children = vec!["on".to_string(), "turn".to_string(), "soft".to_string()];
    let mut nodes = serde_json::Map::new();
    nodes.insert(
        "on".into(),
        json!({"id":"on","kind":"rectangle","width":30,"height":20,
        "transform":[1,0,0,1,8,8],"fills":[{"kind":"solid","color":"#224488"}]}),
    );
    nodes.insert(
        "turn".into(),
        json!({"id":"turn","kind":"rectangle","width":24,"height":16,
        "transform":[0.8,-0.6,0.6,0.8,40,30],"fills":[{"kind":"solid","color":"#228844"}]}),
    );
    nodes.insert(
        "soft".into(),
        json!({"id":"soft","kind":"rectangle","width":18,"height":18,
        "transform":[1,0,0,1,70,12],"effects":[{"kind":"blur","radius":2,"color":"#000000"}],
        "fills":[{"kind":"solid","color":"#884422"}]}),
    );
    for i in 0..offscreen {
        let id = format!("off{i:04}");
        children.push(id.clone());
        nodes.insert(
            id.clone(),
            json!({"id":id,"kind":"rectangle","width":12,"height":12,
            "transform":[1,0,0,1, 4000.0 + (i % 60) as f64 * 20.0, (i / 60) as f64 * 20.0],
            "fills":[{"kind":"solid","color":"#cc6644"}]}),
        );
    }
    json!({"schemaVersion":16,"id":"cull","name":"cull",
        "pages":[{"id":"p","name":"p","children":children,"background":"#ffffff"}],
        "nodes":nodes})
    .to_string()
}

fn view(engine: &mut Engine, x: f64, zoom: f64) -> RenderOptions {
    engine
        .parse_options(json!({"pageId":"p","width":160,"height":90,
        "view":{"x":x,"y":0,"zoom":zoom},"rasterProfile":"analytic"}))
        .unwrap()
}

#[test]
fn offscreen_plain_rectangles_keep_visible_pixels_and_skip_their_paths() {
    let mut crowded = Engine::new();
    crowded.load_document(&scene(1800)).unwrap();
    let mut bare = Engine::new();
    bare.load_document(&scene(0)).unwrap();
    let options = view(&mut crowded, 0., 1.);
    let bare_options = view(&mut bare, 0., 1.);
    let crowded_pixels = crowded.render(&options).unwrap();
    let bare_pixels = bare.render(&bare_options).unwrap();
    assert_eq!(crowded_pixels, bare_pixels);
    assert!(
        crowded.stats().culled > 1000,
        "culled {}",
        crowded.stats().culled
    );
    assert_eq!(crowded.stats().path_segments, bare.stats().path_segments);
    let shifted_view = view(&mut crowded, -4010., 1.);
    let shifted = crowded.render(&shifted_view).unwrap();
    assert_ne!(shifted, crowded_pixels);
    let zoomed = view(&mut crowded, 0.5, 1.15);
    let zoomed_bare = view(&mut bare, 0.5, 1.15);
    assert_eq!(
        crowded.render(&zoomed).unwrap(),
        bare.render(&zoomed_bare).unwrap()
    );
}

fn text_scene(offscreen: usize) -> String {
    let mut children = vec!["visible".to_string()];
    let mut nodes = serde_json::Map::new();
    nodes.insert(
        "visible".into(),
        json!({"id":"visible","kind":"rectangle","width":30,"height":20,
        "transform":[1,0,0,1,8,8],"fills":[{"kind":"solid","color":"#224488"}]}),
    );
    for i in 0..offscreen {
        let id = format!("text{i:04}");
        children.push(id.clone());
        nodes.insert(
            id.clone(),
            json!({"id":id,"kind":"text","text":"Figma 设计 · abc 123",
            "width":245,"height":40,"textStyle":{"fontSize":23},
            "transform":[1,0,0,1, 4000.0 + (i % 40) as f64 * 260.0, (i / 40) as f64 * 60.0],
            "fills":[{"kind":"solid","color":"#302c88"}]}),
        );
    }
    nodes.insert(
        "board".into(),
        json!({"id":"board","kind":"group","width":160,"height":90,"children":children}),
    );
    json!({"schemaVersion":21,"id":"text-cull","name":"text-cull",
        "pages":[{"id":"p","name":"p","children":["board"],"background":"#ffffff"}],
        "nodes":nodes})
    .to_string()
}

#[test]
fn cpu_tile_culls_offscreen_text_before_shaping_and_keeps_exact_pixels() {
    let font = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap();
    let mut crowded = Engine::new();
    crowded.load_font(&font).unwrap();
    crowded.load_document(&text_scene(80)).unwrap();
    let mut bare = Engine::new();
    bare.load_font(&font).unwrap();
    bare.load_document(&text_scene(0)).unwrap();
    let crowded_options = view(&mut crowded, 0., 1.);
    let bare_options = view(&mut bare, 0., 1.);
    assert_eq!(
        crowded.render(&crowded_options).unwrap(),
        bare.render(&bare_options).unwrap()
    );
    assert!(crowded.world_support.is_some());
    assert_eq!(crowded.stats().path_segments, bare.stats().path_segments);
}

#[test]
fn selection_exports_do_not_share_root_culling_with_other_regions() {
    use crate::export::{ExportBounds, RegionRequest};
    let source = scene(2);
    let engine = || {
        let mut engine = Engine::new();
        engine.load_document(&source).unwrap();
        engine
    };
    let mut shared = engine();
    for (id, x) in [
        (Some("on"), 8.),
        (Some("off0000"), 4000.),
        (Some("off0001"), 4020.),
        (None, 4000.),
        (Some("on"), 8.),
    ] {
        let request = RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x,
                y: 0.,
                width: 32.,
                height: 32.,
            },
            scale: 1.,
            node_ids: id.map(|id| vec![id.into()]),
            raster_profile: Some(crate::fidelity::RasterProfile::Analytic),
            color_output: None,
        };
        let cold = engine().render_region_png(&request).unwrap();
        assert_eq!(shared.render_region_png(&request).unwrap(), cold, "{id:?}");
    }
}
