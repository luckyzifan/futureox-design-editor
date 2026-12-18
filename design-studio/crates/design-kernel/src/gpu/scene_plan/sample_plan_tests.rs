use super::*;
use serde_json::{Value, json};
#[test]
fn consecutive_opaque_colors_keep_painter_order_and_reject_short_or_effectful_runs() {
    let ids = (0..24).map(|i| format!("n{i}")).collect::<Vec<_>>();
    let mut nodes = serde_json::Map::new();
    nodes.insert("root".into(), json!({"children":ids}));
    for (i, id) in ids.iter().enumerate() {
        nodes.insert(id.clone(),json!({"opacity":1,"blend":"normal","fill":{"sampleCount":4,"area":{}},
        "fills":[{"kind":"solid","color":if (8..16).contains(&i){"#0000ff"}else{"#ff0000"},"visible":true,"opacity":1,"blend":"normal"}]}));
    }
    let mut scene = json!({"roots":["root"],"nodes":nodes});
    let runs = |s: &Value| {
        serde_json::from_str::<Value>(&from_json(&s.to_string()).unwrap()).unwrap()["opaqueSolidRuns"].clone()
    };
    assert_eq!(
        runs(&scene),
        json!([
            ["root", 0, 8, "#ff0000"],
            ["root", 8, 16, "#0000ff"],
            ["root", 16, 24, "#ff0000"]
        ])
    );
    scene["nodes"]["n8"]["opacity"] = json!(0.5);
    assert_eq!(
        runs(&scene),
        json!([["root", 0, 8, "#ff0000"], ["root", 16, 24, "#ff0000"]])
    );
}
fn independent(scene: &Value) -> Value {
    serde_json::from_str::<Value>(&from_json(&scene.to_string()).unwrap()).unwrap()["sampleIndependentNodes"].clone()
}
#[test]
fn every_descendant_dependency_blocks_its_ancestors_only() {
    let scene = json!({"roots":["root"],"nodes":{
        "root":{"children":["branch","sibling","missing"]},
        "branch":{"children":["leaf"]},"leaf":{},"sibling":{},"detached":{}}});
    assert_eq!(
        independent(&scene),
        json!(["branch", "detached", "leaf", "root", "sibling"])
    );
    for patch in [
        json!({"mask":true}),
        json!({"maskId":"owner"}),
        json!({"clip":true}),
        json!({"passthrough":true}),
        json!({"effects":[{"kind":"blur","visible":true}]}),
        json!({"effects":[{"kind":"future","visible":true}]}),
    ] {
        let mut changed = scene.clone();
        changed["nodes"]["leaf"] = patch;
        assert_eq!(independent(&changed), json!(["detached", "sibling"]));
    }
    let mut invisible = scene.clone();
    invisible["nodes"]["leaf"] = json!({"maskId":"","effects":[{"kind":"future","visible":false}]});
    assert_eq!(independent(&invisible), independent(&scene));
}
#[test]
fn postorder_is_shared_and_iterative_and_cycles_cannot_prove_independence() {
    let children = (0..10000)
        .map(|i| {
            if i + 1 < 10000 {
                vec![(i + 1).to_string()]
            } else {
                vec![]
            }
        })
        .collect::<Vec<_>>();
    let ids = (0..children.len())
        .map(|i| i.to_string())
        .collect::<Vec<_>>();
    let make = |children: &Vec<Vec<String>>| {
        build(
            &[ids[0].clone()],
            ids.iter()
                .enumerate()
                .map(|(i, id)| {
                    (
                        id.as_str(),
                        NodePlan {
                            children: &children[i],
                            matrix: identity(),
                            effects: vec![],
                            replay: false,
                            images: vec![],
                            opaque_solid: None,
                            sample_independent: true,
                            bounded_paint: false,
                        },
                    )
                })
                .collect(),
        )
    };
    let plan = make(&children);
    assert_eq!(plan.sample_independent_nodes.len(), 10000);
    let order = plan.source_order.unwrap();
    assert_eq!(order.first(), Some(&ids[9999]));
    assert_eq!(order.last(), Some(&ids[0]));
    let mut cyclic = children;
    cyclic[9999].push(ids[0].clone());
    let plan = make(&cyclic);
    assert_eq!(plan.source_order.unwrap_err(), "Cyclic compiled scene");
    assert!(plan.sample_independent_nodes.is_empty());
}

#[test]
fn cached_scene_plan_reuses_exact_allocation_and_matches_fresh_build() {
    let mut engine = crate::Engine::new();
    engine
        .load_document(
            &json!({
                "schemaVersion": 38,
                "id": "00000000-0000-4000-8000-000000000001",
                "name": "plan-cache-test",
                "pages": [{ "id": "p1", "name": "Page 1", "children": ["r1"], "background": "#ffffff" }],
                "nodes": {
                    "r1": {
                        "id": "r1",
                        "kind": "rectangle",
                        "name": "Rect",
                        "width": 120,
                        "height": 80,
                        "transform": [1, 0, 0, 1, 10, 10],
                        "fills": [{ "kind": "solid", "color": "#2b74ff" }]
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
    let scene = engine
        .compile_gpu_request(
            &serde_json::json!({
                "pageId": "p1",
                "width": 200,
                "height": 200,
                "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
                "rasterProfile": "analytic"
            })
            .to_string(),
        )
        .unwrap();
    let first = scene.cached_scene_plan();
    let second = scene.cached_scene_plan();
    assert!(
        Arc::ptr_eq(&first, &second),
        "second cached_scene_plan must reuse the OnceLock Arc"
    );
    assert_eq!(
        *first,
        scene.build_scene_plan(),
        "cached ScenePlan must match uncached build bit-for-bit"
    );
    assert_eq!(scene.scene_plan(), *first);
}
