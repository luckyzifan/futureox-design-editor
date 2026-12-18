use super::*;
use crate::{View, math::Rect};
use serde_json::json;
fn document(far: bool) -> String {
    let mut nodes = serde_json::Map::new();
    let mut children = vec!["base".to_string()];
    nodes.insert("base".into(), json!({"id":"base","kind":"rectangle","width":64,"height":64,"fills":[{"kind":"solid","color":"#4488cc"}]}));
    for i in 0..4 {
        let id = format!("blur{i}");
        children.push(id.clone());
        nodes.insert(id.clone(), json!({"id":id,"kind":"rectangle","width":128,"height":128,
            "transform":[1,0,0,1,if far {1500} else {0},0],
            "effects":[{"kind":"background-blur","visible":true,"radius":200,"color":"#000000","opacity":1,"x":0,"y":0,"spread":0,"amount":0}]}));
    }
    json!({"schemaVersion":1,"id":"d","name":"budget","pages":[{"id":"p","name":"page","children":children,"background":"#ffffff"}],"nodes":nodes}).to_string()
}
fn options() -> RenderOptions {
    RenderOptions {
        page_id: "p".into(),
        width: 64,
        height: 64,
        view: View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        transparent: false,
        grid: false,
        checkerboard: false,
        pixel_preview: None,
        animation: None,
        raster_profile: RasterProfile::Figma,
        interactive_effects: false,
    }
}
#[test]
fn doubled_export_ignores_backdrops_outside_admissible_source_support() {
    let mut engine = Engine::new();
    engine.load_document(&document(true)).unwrap();
    assert_eq!(
        backdrop_padding(&engine, &options(), Rect::new(0, 0, 64, 64)).unwrap(),
        0
    );
    let pixels = engine.render(&options()).unwrap();
    let mut plain: serde_json::Value = serde_json::from_str(&document(true)).unwrap();
    plain["pages"][0]["children"] = json!(["base"]);
    plain["nodes"]
        .as_object_mut()
        .unwrap()
        .retain(|id, _| id == "base");
    engine.load_document(&plain.to_string()).unwrap();
    assert_eq!(pixels, engine.render(&options()).unwrap());
}
#[test]
fn tile_padding_skips_distant_backdrops_within_the_existing_budget() {
    let mut engine = Engine::new();
    let mut far: serde_json::Value = serde_json::from_str(&document(true)).unwrap();
    for (id, node) in far["nodes"].as_object_mut().unwrap() {
        if id != "base" {
            node["effects"][0]["radius"] = json!(50);
        }
    }
    engine.load_document(&far.to_string()).unwrap();
    let analytic = RenderOptions {
        raster_profile: RasterProfile::Analytic,
        ..options()
    };
    let tile = Rect::new(0, 0, 64, 64);
    assert_eq!(backdrop_padding(&engine, &analytic, tile).unwrap(), 400);
    assert_eq!(tile_backdrop_padding(&engine, &analytic, tile).unwrap(), 0);
    for far in [true, false] {
        engine.load_document(&document(far)).unwrap();
        assert!(
            tile_backdrop_padding(&engine, &analytic, tile)
                .unwrap_err()
                .contains("1024")
        );
    }
}

#[test]
fn tile_padding_keeps_earlier_reads_in_a_backdrop_chain() {
    let mut roots = Vec::new();
    let mut nodes = serde_json::Map::new();
    for (i, x) in (256..600).step_by(16).enumerate() {
        let id = format!("ink{i}");
        nodes.insert(
            id.clone(),
            json!({
                "id":id,"kind":"rectangle","width":16,"height":80,"transform":[1,0,0,1,x,0],
                "fills":[{"kind":"solid","color":if i % 2 == 0 {"#f84260"} else {"#3268cc"}}]
            }),
        );
        roots.push(id);
    }
    for (i, x) in [280, 332, 384, 436, 488].into_iter().enumerate() {
        let id = format!("blur{i}");
        nodes.insert(
            id.clone(),
            json!({
                "id":id,"kind":"rectangle","width":65,"height":80,"transform":[1,0,0,1,x,0],
                "effects":[{"kind":"background-blur","visible":true,"radius":24,"color":"#000000"}]
            }),
        );
        roots.push(id);
    }
    let doc = json!({"schemaVersion":1,"id":"d","name":"chain",
        "pages":[{"id":"p","name":"page","children":roots,"background":"#ffffff"}],"nodes":nodes});
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let options = RenderOptions {
        width: 672,
        height: 80,
        raster_profile: RasterProfile::Analytic,
        ..options()
    };
    let tile = Rect::new(512, 0, 64, 80);
    assert_eq!(tile_backdrop_padding(&engine, &options, tile).unwrap(), 240);
    let full = engine.render(&options).unwrap();
    let expected: Vec<_> = full
        .chunks_exact(options.width as usize * 4)
        .flat_map(|row| &row[tile.x as usize * 4..tile.right() as usize * 4])
        .copied()
        .collect();
    let actual = engine.render_device_rect(&options, 512, 0, 64, 80).unwrap();
    assert_eq!(actual, expected);
}

#[test]
fn world_tile_update_rejects_over_budget_backdrops_before_residency() {
    let mut engine = Engine::new();
    engine.load_document(&document(false)).unwrap();
    let analytic = RenderOptions {
        raster_profile: RasterProfile::Analytic,
        ..options()
    };
    let error = match engine.update_tiled_frame(&analytic, None) {
        Err(error) => error,
        Ok(_) => panic!("over-budget backdrop tiles must be rejected"),
    };
    assert!(error.contains("1024"), "{error}");
    assert_eq!(
        engine
            .tiled_renderer()
            .map(|renderer| renderer.resident_tile_count())
            .unwrap_or(1),
        0
    );
}

#[test]
fn genuinely_local_over_budget_chain_remains_rejected() {
    let mut engine = Engine::new();
    engine.load_document(&document(false)).unwrap();
    assert!(
        backdrop_padding(&engine, &options(), Rect::new(0, 0, 64, 64))
            .unwrap_err()
            .contains("1024")
    );
}

#[test]
fn analytic_png_uses_actual_backdrop_dependencies_across_output_bands() {
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..28 {
        let group = format!("group{i}");
        let ink = format!("ink{i}");
        let first = format!("first{i}");
        let last = format!("last{i}");
        roots.push(group.clone());
        nodes.insert(
            group.clone(),
            json!({"id":group,"kind":"frame","width":56,"height":54,
            "transform":[1,0,0,1,(i%4)*64,(i/4)*61],"clip":true,"children":[ink,first,last],
            "fills":[{"kind":"solid","color":"#d1dfeb"}]}),
        );
        nodes.insert(
            ink.clone(),
            json!({"id":ink,"kind":"rectangle","width":25,"height":28,
            "transform":[1,0,0,1,4,4],"fills":[{"kind":"solid","color":"#1256aa"}],
            "effects":[{"kind":"shadow","radius":4,"x":3,"y":2,"color":"#573731"}]}),
        );
        for (name, x, y) in [(first, 8, 9), (last, 13, 19)] {
            nodes.insert(
                name.clone(),
                json!({"id":name,"kind":"ellipse","width":35,"height":33,
                "transform":[1,0,0,1,x,y],"opacity":0.8,
                "effects":[{"kind":"background-blur","radius":12,"color":"#000000"}]}),
            );
        }
    }
    nodes.insert(
        "board".into(),
        json!({"id":"board","kind":"frame","width":256,"height":428,
        "clip":true,"children":roots}),
    );
    let doc = json!({"schemaVersion":20,"id":"isolated","name":"Isolated backdrops",
        "pages":[{"id":"p","name":"page","children":["board"],"background":"#ffffff"}],"nodes":nodes});
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let options = RenderOptions {
        width: 256,
        height: 428,
        transparent: true,
        raster_profile: RasterProfile::Analytic,
        ..options()
    };
    let tile = Rect::new(0, 0, 256, 256);
    assert!(
        backdrop_padding(&engine, &options, tile)
            .unwrap_err()
            .contains("1024")
    );
    let whole = engine.render(&options).unwrap();
    let request = RegionRequest {
        page_id: options.page_id.clone(),
        bounds: ExportBounds {
            x: 0.,
            y: 0.,
            width: 256.,
            height: 428.,
        },
        scale: 1.,
        raster_profile: Some(RasterProfile::Analytic),
        node_ids: None,
        color_output: None,
    };
    let png = engine.render_region_png(&request).unwrap();
    assert_eq!(
        image::load_from_memory(&png).unwrap().into_rgba8().as_raw(),
        &whole
    );
}

#[test]
fn analytic_png_only_charges_the_painted_boolean_backdrop_at_two_x() {
    let backdrop = json!({"kind":"background-blur","radius":18.4,
        "sketchBackdrop":true,"color":"#000000"});
    let mut nodes = serde_json::Map::from_iter([
        (
            "ink".into(),
            json!({"id":"ink","kind":"rectangle","width":30,"height":64,
            "fills":[{"kind":"solid","color":"#4488cc"}]}),
        ),
        (
            "lens".into(),
            json!({"id":"lens","kind":"vector","width":64,"height":64,
            "booleanOperation":"union","effects":[backdrop.clone()],"children":[]}),
        ),
    ]);
    let operands = (0..6)
        .map(|index| {
            let id = format!("operand{index}");
            nodes.insert(
                id.clone(),
                json!({"id":id,"kind":"rectangle","width":48,"height":48,
            "transform":[1,0,0,1,index,8],"effects":[backdrop.clone()]}),
            );
            id
        })
        .collect::<Vec<_>>();
    nodes.get_mut("lens").unwrap()["children"] = json!(operands);
    let mut doc = json!({"schemaVersion":20,"id":"d","name":"Boolean lens",
        "pages":[{"id":"p","name":"page","children":["ink","lens"],"background":"#ffffff"}],
        "nodes":nodes});
    let request = RegionRequest {
        page_id: "p".into(),
        bounds: ExportBounds {
            x: 0.,
            y: 0.,
            width: 64.,
            height: 64.,
        },
        scale: 2.,
        raster_profile: Some(RasterProfile::Analytic),
        node_ids: None,
        color_output: None,
    };
    let mut engine = Engine::new();
    let render = |engine: &mut Engine, doc: &serde_json::Value| {
        engine.load_document(&doc.to_string()).unwrap();
        engine.render_region_png(&request).unwrap()
    };
    let actual = render(&mut engine, &doc);
    for id in operands {
        doc["nodes"][id]["effects"] = json!([]);
    }
    let reference = render(&mut engine, &doc);
    assert_eq!(actual, reference);
    doc["nodes"]["lens"]["effects"] = json!([]);
    assert_ne!(
        actual,
        render(&mut engine, &doc),
        "the boolean result must still sample its backdrop"
    );
}

#[test]
fn analytic_png_still_rejects_a_chain_that_reads_past_the_budget() {
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..5 {
        let id = format!("blur{i}");
        roots.push(id.clone());
        nodes.insert(
            id.clone(),
            json!({"id":id,"kind":"rectangle","width":5000,"height":5000,
            "effects":[{"kind":"background-blur","radius":250,"color":"#000000"}]}),
        );
    }
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({"schemaVersion":20,"id":"chain","name":"Chain",
        "pages":[{"id":"p","name":"page","children":roots,"background":"#ffffff"}],"nodes":nodes})
            .to_string(),
        )
        .unwrap();
    let request = RegionRequest {
        page_id: "p".into(),
        bounds: ExportBounds {
            x: 2000.,
            y: 2000.,
            width: 64.,
            height: 64.,
        },
        scale: 1.,
        raster_profile: Some(RasterProfile::Analytic),
        node_ids: None,
        color_output: None,
    };
    assert!(
        engine
            .render_region_png(&request)
            .unwrap_err()
            .contains("1024")
    );
}
