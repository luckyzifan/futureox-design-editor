use super::*;
use serde_json::json;
use std::collections::HashSet;
fn fixture() -> (crate::Engine, String) {
    let mut engine = crate::Engine::new();
    engine.load_document(&json!({"schemaVersion":1,"id":"d","name":"d","pages":[{"id":"p","name":"p","background":"#ffffff","children":["r"]}],
        "nodes":{"r":{"id":"r","kind":"ellipse","width":30,"height":20,"fills":[{"kind":"solid","color":"#123456"}]}}}).to_string()).unwrap();
    let options=json!({"pageId":"p","width":64,"height":64,"view":{"x":0.125,"y":0.375,"zoom":1.3},"rasterProfile":"figmaSubpixel"}).to_string();
    (engine, options)
}
#[test]
fn flat_plan_matches_the_general_planner_with_numeric_ids_and_culled_roots() {
    let (mut engine, request) = fixture();
    let mut scene = engine.compile_gpu_request(&request).unwrap();
    let leaf = scene.nodes.remove("r").unwrap();
    let ids = ["2", "10", "01", "4294967294", "4294967295", "z"];
    scene.nodes = ids
        .into_iter()
        .map(|id| (id.into(), leaf.clone()))
        .collect();
    scene.roots = [
        "z",
        "10",
        "01",
        "4294967294",
        "2",
        "culled",
        "4294967295",
        "2",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    scene.cached_plan = Default::default();
    let compare = |scene: &GpuScene| {
        let (flat, same) = FlatScene::classify(scene, None).unwrap();
        assert!(!same);
        let fast = flat.plan();
        assert_eq!(fast, scene.scene_plan());
        assert_eq!(
            frame_wire::encode(&fast),
            frame_wire::encode(&scene.scene_plan())
        );
        fast.source_order.unwrap()
    };
    let order = compare(&scene);
    assert!(FlatScene::classify(&scene, Some(&order)).unwrap().1);
    scene.nodes.remove("01");
    scene.cached_plan = Default::default();
    assert!(!FlatScene::classify(&scene, Some(&order)).unwrap().1);
    compare(&scene);
    scene.roots.reverse();
    scene.cached_plan = Default::default();
    let bytes = Arc::from(frame_wire::encode(&scene.scene_plan()).unwrap());
    let witness = FlatPlan::new(
        scene.roots.iter().cloned().rev().collect(),
        compare(&scene),
        bytes,
    );
    assert!(matches!(
        PacketPlan::prepare(&scene, true, Some(Box::new(witness))),
        PacketPlan::Flat(_),
    ));

    let node = scene.nodes.get_mut("z").unwrap();
    node.children.push("culled".into());
    assert!(FlatScene::classify(&scene, None).is_none());
    let node = scene.nodes.get_mut("z").unwrap();
    node.children.clear();
    node.mask = true;
    assert!(FlatScene::classify(&scene, None).is_none());
    let node = scene.nodes.get_mut("z").unwrap();
    node.mask = false;
    node.clip = true;
    assert!(FlatScene::classify(&scene, None).is_none());
    let node = scene.nodes.get_mut("z").unwrap();
    node.clip = false;
    node.fills[0].paint.image = Some("image".into());
    assert!(FlatScene::classify(&scene, None).is_none());
}

#[test]
fn flat_plan_preserves_cold_warm_and_fresh_receiver_packets() {
    use crate::math::Transform;
    let (mut baseline, request) = fixture();
    let (mut candidate, _) = fixture();
    let mut options: serde_json::Value = serde_json::from_str(&request).unwrap();
    for frame in 0..6 {
        if frame == 0 || frame == 4 {
            let scope = if frame == 0 { "owner-a" } else { "owner-b" };
            baseline.bind_frame_scene_scope(scope).unwrap();
            candidate.bind_frame_scene_scope(scope).unwrap();
            baseline.frame_scene.flat_plan_enabled = false;
            candidate.frame_scene.flat_plan_enabled = true;
            assert!(candidate.frame_scene.cached.is_none());
        }
        if frame > 0 {
            for engine in [&mut baseline, &mut candidate] {
                let transform = Transform([1., 0., 0., 1., frame as f64 * 0.37, 0.]);
                assert!(
                    engine
                        .apply_interaction_transforms(&[("r".to_owned(), transform)].into(),)
                        .unwrap()
                );
            }
        }
        let request = options.to_string();
        let expected = baseline.compile_gpu_packet_request(&request).unwrap();
        let actual = candidate.compile_gpu_packet_request(&request).unwrap();
        assert_eq!(actual, expected);
        assert_eq!(
            candidate.frame_scene.flat_plan_hits,
            if frame < 4 {
                frame as u64
            } else {
                (frame - 4) as u64
            },
        );
        assert!(
            baseline
                .frame_scene
                .cached
                .as_ref()
                .unwrap()
                .flat_plan
                .is_none()
        );
        assert!(
            candidate
                .frame_scene
                .cached
                .as_ref()
                .unwrap()
                .flat_plan
                .is_some()
        );
        if frame == 0 {
            // Acknowledging the old owner must have no effect after rebinding.
            options["frameResources"] =
                json!({"scope":"owner-a","ranges":[[1,candidate.frame_scene.next]]});
        }
    }
}

#[test]
fn flat_plan_uses_only_spare_retention_and_leaves_source_replay_uncharged() {
    let (mut baseline, request) = fixture();
    let (mut candidate, _) = fixture();
    for engine in [&mut baseline, &mut candidate] {
        engine.bind_frame_scene_scope("memory-control").unwrap();
        engine.frame_scene.limit_override = Some(1024 * 1024);
    }
    baseline.frame_scene.flat_plan_enabled = false;
    candidate.frame_scene.flat_plan_enabled = true;
    let expected = baseline.compile_gpu_packet_request(&request).unwrap();
    assert_eq!(
        candidate.compile_gpu_packet_request(&request).unwrap(),
        expected
    );
    let normal_bytes = baseline.frame_scene.bytes();
    assert!(candidate.frame_scene.bytes() > normal_bytes);

    candidate.frame_scene.limit_retention(Some(normal_bytes));
    let cached = candidate.frame_scene.cached.as_ref().unwrap();
    assert!(cached.flat_plan.is_none());
    assert_eq!(candidate.frame_scene.bytes(), normal_bytes);
    assert_eq!(
        candidate.compile_gpu_packet_request(&request).unwrap(),
        expected
    );

    candidate.bind_frame_scene_scope("history-control").unwrap();
    baseline.bind_frame_scene_scope("history-control").unwrap();
    candidate.frame_scene.flat_plan_enabled = true;
    baseline.frame_scene.flat_plan_enabled = false;
    assert_eq!(
        candidate.compile_gpu_packet_request(&request).unwrap(),
        baseline.compile_gpu_packet_request(&request).unwrap(),
    );
    for engine in [&mut baseline, &mut candidate] {
        let revision = engine.frame_scene.cached.as_ref().unwrap().key.0;
        engine.frame_scene.retain_source(revision, 1, 1);
        assert!(
            engine
                .frame_scene
                .source_history
                .front()
                .unwrap()
                .flat_plan
                .is_none()
        );
    }
    assert_eq!(candidate.frame_scene.bytes(), baseline.frame_scene.bytes());
}

#[test]
fn sparse_child_lists_require_negotiation_and_survive_a_viewport_change() {
    fn tables(packet: &[u8]) -> Vec<(u32, &[u8])> {
        let mut at = packet.len() - u32::from_le_bytes(packet[20..24].try_into().unwrap()) as usize;
        let mut found = Vec::new();
        while at < packet.len() {
            let id = u32::from_le_bytes(packet[at..at + 4].try_into().unwrap());
            let size = u32::from_le_bytes(packet[at + 5..at + 9].try_into().unwrap()) as usize;
            if packet[at + 4] == CHILD_LIST_RESOURCE {
                found.push((id, &packet[at + 9..at + 9 + size]));
            }
            at += 9 + size;
        }
        found
    }
    let (mut engine, options) = fixture();
    let ids = (0..1100)
        .map(|i| format!("offscreen-{i}"))
        .collect::<Vec<_>>();
    let make = |engine: &mut crate::Engine, x: i32| {
        let mut scene = engine.compile_gpu_request(&options).unwrap();
        let root = scene.nodes.get_mut("r").unwrap();
        root.children = ids.clone();
        root.rect.x += x;
        scene
    };
    let mut store = FrameSceneContext::default();
    store.bind("child-test");
    let mut request =
        json!({"frameResources":{"childLists":true,"scope":"child-test","ranges":[]}});
    let cold = store
        .encode(make(&mut engine, 0), Some(&request), 0)
        .unwrap();
    let records = tables(&cold);
    assert_eq!(records.len(), 1);
    let (table_id, data) = records[0];
    assert_eq!(data, frame_wire::encode(&ids).unwrap());
    request["frameResources"]["ranges"] = json!([[table_id, table_id]]);
    let warm = store
        .encode(make(&mut engine, 1), Some(&request), 0)
        .unwrap();
    assert!(tables(&warm).is_empty());
    assert!(warm.len() + data.len() <= cold.len() + 64);
    let old = store.encode(make(&mut engine, 1), None, 0).unwrap();
    assert!(tables(&old).is_empty());
    assert_ne!(
        source_request_key((1, false, false), &json!({})).unwrap(),
        source_request_key((1, false, false), &request).unwrap()
    );
}
#[test]
fn canceled_clipped_packet_preserves_index_eligibility_for_the_terminal_pose() {
    use std::sync::atomic::{AtomicBool, Ordering};

    let (mut engine, options) = fixture();
    engine.bind_frame_scene_scope("clipped-pose").unwrap();
    let mut request: serde_json::Value = serde_json::from_str(&options).unwrap();
    request["rasterProfile"] = json!("analytic");
    request["captureViewport"] = json!({"x":0,"y":0,"w":64,"h":64});
    request["frameResources"] = json!({"clippedPoseTransport":true});
    engine
        .compile_gpu_packet_request(&request.to_string())
        .unwrap();
    assert!(engine.frame_scene.clipped_pose_transport());

    let canceled = Arc::new(AtomicBool::new(false));
    let probe = Arc::clone(&canceled);
    request["view"]["x"] = json!(1.125);
    let result = crate::render_cancellation::with_probe(
        move || probe.load(Ordering::Relaxed),
        || {
            engine.compile_gpu_packet_request_checked(&request.to_string(), |_| {
                canceled.store(true, Ordering::Relaxed);
                Ok(())
            })
        },
    );
    assert_eq!(result.unwrap_err(), "PREVIEW_CANCELLED");
    assert!(engine.frame_scene.clipped_pose_transport());

    request["frameResources"] = json!({});
    engine
        .compile_gpu_packet_request(&request.to_string())
        .unwrap();
    assert!(!engine.frame_scene.clipped_pose_transport());
}
#[test]
fn source_demand_recovers_after_full_overview_fills_transfer_cache() {
    let document:crate::scene::Document=serde_json::from_value(json!({"schemaVersion":20,"id":"source","name":"source",
        "pages":[{"id":"page","name":"page","background":"#ffffff","children":["stage"]}],"nodes":{
        "stage":{"id":"stage","kind":"frame","width":3000,"height":2000,"blend":"pass-through","children":["a","b"]},
        "a":{"id":"a","kind":"rectangle","width":100,"height":100,"transform":[1,0,0,1,500,500],"fills":[{"kind":"solid","color":"#ff0000"}]},
        "b":{"id":"b","kind":"rectangle","width":100,"height":100,"transform":[1,0,0,1,1500,500],"fills":[{"kind":"solid","color":"#0000ff"}]}
    }})).unwrap();
    let descriptor = crate::scene_store::Descriptor {
        generation: "source:1:0".into(),
        document_id: "source".into(),
        nodes: 3,
        bytes: 1,
        footer_hash: [0; 32],
    };
    crate::capacity::with_source_storage_scope(true, || {
        let mut engine = crate::Engine::new();
        engine.load_source_document(document).unwrap();
        engine.bind_frame_scene_scope("overview-return").unwrap();
        let mut runtime = crate::source_compile::Runtime::default();
        let overview = json!({"pageId":"page","width":512,"height":512,"view":{"x":0,"y":0,"zoom":0.1},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":512,"h":512}});
        runtime
            .compile(
                &mut engine,
                &descriptor,
                "stage",
                "page",
                &overview.to_string(),
            )
            .unwrap();
        assert_eq!(runtime.stats["mode"], "complete");
        // A genuine retained transfer models the >64 MiB overview observed
        // in topology. It must not permanently disable local compilation.
        engine
            .frame_scene
            .intern(1, vec![7; 65 * 1024 * 1024])
            .unwrap();
        assert!(engine.frame_scene.bytes() > 64 * 1024 * 1024);
        let next = engine.frame_scene.next;
        let local = json!({"pageId":"page","width":64,"height":64,"view":{"x":-480,"y":-480,"zoom":1},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":64,"h":64}});
        runtime
            .compile(
                &mut engine,
                &descriptor,
                "stage",
                "page",
                &local.to_string(),
            )
            .unwrap();
        assert_eq!(runtime.stats["mode"], "demand", "{}", runtime.stats);
        assert_eq!(runtime.stats["residentAuthoredNodes"], 2);
        assert_eq!(runtime.stats["compiledSceneNodes"], 2);
        let resolved = runtime.stats["resolvedCompileNodes"].clone();
        assert_eq!(engine.frame_scene.scope, "overview-return");
        assert!(
            engine.frame_scene.next > next,
            "eviction must not reuse wire IDs"
        );
        assert!(
            engine.frame_scene.bytes()
                + runtime.stats["contextMarginBytes"].as_u64().unwrap() as usize
                <= 64 * 1024 * 1024
        );
        runtime
            .compile(
                &mut engine,
                &descriptor,
                "stage",
                "page",
                &local.to_string(),
            )
            .unwrap();
        assert_eq!(runtime.stats["projectionRebuilds"], 1);
        assert_eq!(runtime.stats["projectionReuses"], 1);
        assert_eq!(runtime.stats["residentAuthoredNodes"], 2);
        assert_eq!(runtime.stats["compiledSceneNodes"], 2);
        assert_eq!(runtime.stats["resolvedCompileNodes"], resolved);
    });
}
#[test]
fn identical_static_request_returns_before_scene_compilation() {
    let (mut engine, options) = fixture();
    engine.bind_frame_scene_scope("static-owner").unwrap();
    let first = engine.compile_gpu_packet_request(&options).unwrap();
    let before = engine.gpu_compile_cache_stats();
    let second = engine.compile_gpu_packet_request(&options).unwrap();
    let after = engine.gpu_compile_cache_stats();
    assert_eq!(first, second);
    assert_eq!(after["frameScene"]["compilations"], json!(1));
    assert_eq!(after["frameScene"]["sameRequestHits"], json!(1));
    assert_eq!(before["hits"], after["hits"]);
    assert_eq!(before["prepareReuses"], after["prepareReuses"]);
    assert!(engine.frame_scene.bytes() <= engine.frame_scene.limit());
}
#[test]
fn static_cache_retargets_acks_and_retransmits_all_resources_for_a_new_receiver() {
    let (mut engine, options) = fixture();
    engine.bind_frame_scene_scope("ack-owner").unwrap();
    let first = engine.compile_gpu_packet_request(&options).unwrap();
    let mut request: serde_json::Value = serde_json::from_str(&options).unwrap();
    request["frameResources"] = json!({"scope":"ack-owner","ranges":[[1,u32::MAX]]});
    let second = engine
        .compile_gpu_packet_request(&request.to_string())
        .unwrap();
    assert_eq!(u32::from_le_bytes(second[20..24].try_into().unwrap()), 0);
    let payload = u32::from_le_bytes(first[20..24].try_into().unwrap()) as usize;
    assert!(payload > 0);
    let mut prefix = first[..first.len() - payload].to_vec();
    prefix[20..24].fill(0);
    assert_eq!(second, prefix);
    request["frameResources"] = json!({"scope":"fresh-receiver","ranges":"not consulted"});
    assert_eq!(
        engine
            .compile_gpu_packet_request(&request.to_string())
            .unwrap(),
        first
    );
    assert_eq!(engine.frame_scene.compilations, 1);
    assert_eq!(engine.frame_scene.reuses, 2);
    request["frameResources"] = json!({"scope":"ack-owner","ranges":[[2,1]]});
    assert!(
        engine
            .compile_gpu_packet_request(&request.to_string())
            .is_err()
    );
    assert_eq!(engine.frame_scene.reuses, 2);
}
#[test]
fn partial_ack_replays_exact_records_and_full_ack_checks_cancellation_before_return() {
    let (mut engine, options) = fixture();
    engine.bind_frame_scene_scope("partial").unwrap();
    let first = engine.compile_gpu_packet_request(&options).unwrap();
    let frame = engine.frame_scene.cached.as_ref().unwrap();
    let payload = u32::from_le_bytes(first[20..24].try_into().unwrap()) as usize;
    let start = first.len() - payload;
    let id = u32::from_le_bytes(first[start..start + 4].try_into().unwrap());
    let length = u32::from_le_bytes(first[start + 5..start + 9].try_into().unwrap()) as usize;
    let partial = frame.emit(&[(id, id)]).unwrap();
    assert_eq!(&partial[start..], &first[start + 9 + length..]);
    assert!(!partial[start..].is_empty());
    assert_eq!(
        u32::from_le_bytes(partial[20..24].try_into().unwrap()) as usize,
        partial.len() - start
    );

    let seen = std::cell::Cell::new(false);
    let cancelled = crate::render_cancellation::with_probe(
        move || seen.replace(true),
        || frame.emit(&[(1, u32::MAX)]),
    );
    assert_eq!(cancelled.unwrap_err(), "PREVIEW_CANCELLED");
}
#[test]
fn runtime_policy_camera_and_document_changes_revoke_the_static_compile_shortcut() {
    let (mut engine, options) = fixture();
    engine.bind_frame_scene_scope("invalidation").unwrap();
    engine.compile_gpu_packet_request(&options).unwrap();
    engine.compile_gpu_packet_request(&options).unwrap();
    engine.set_text_quantization(!engine.fonts.glyph_origin_quantization());
    engine.compile_gpu_packet_request(&options).unwrap();
    assert_eq!(engine.frame_scene.compilations, 2);
    engine.set_image_mips(!engine.image_mips());
    engine.compile_gpu_packet_request(&options).unwrap();
    assert_eq!(engine.frame_scene.compilations, 3);
    let mut camera: serde_json::Value = serde_json::from_str(&options).unwrap();
    camera["view"]["x"] = json!(0.25);
    engine
        .compile_gpu_packet_request(&camera.to_string())
        .unwrap();
    assert_eq!(engine.frame_scene.compilations, 4);
    // Returning to an older request cannot publish a prior frame sequence.
    engine.compile_gpu_packet_request(&options).unwrap();
    assert_eq!(engine.frame_scene.compilations, 5);
    engine.load_document(&json!({"schemaVersion":1,"id":"changed","name":"changed","pages":[{"id":"p","name":"p","background":"#123456","children":[]}],"nodes":{}}).to_string()).unwrap();
    engine.compile_gpu_packet_request(&options).unwrap();
    assert_eq!(engine.frame_scene.compilations, 6);
}
#[test]
fn an_insufficient_host_allowance_disables_retention_without_rejecting_the_scene() {
    let (mut engine, options) = fixture();
    engine.bind_frame_scene_scope("small-host").unwrap();
    engine.frame_scene.limit_override = Some(256);
    assert!(engine.compile_gpu_packet_request(&options).is_ok());
    assert!(engine.frame_scene.cached.is_none());
    assert!(engine.compile_gpu_packet_request(&options).is_ok());
    assert_eq!(engine.frame_scene.compilations, 2);
    assert!(engine.frame_scene.bytes() <= 256);
}
#[test]
fn compiled_node_identity_includes_actual_program_words_not_just_addresses_or_hashes() {
    let (mut engine, options) = fixture();
    let mut context = FrameSceneContext::default();
    context.bind("producer");
    let first = engine.compile_gpu_request(&options).unwrap();
    let mut changed = engine.compile_gpu_request(&options).unwrap();
    let path = &changed.nodes["r"].fill;
    if let Some(index) = path
        .area
        .as_ref()
        .map(|a| a.first as usize * 4)
        .or_else(|| path.analytic.as_ref().map(|a| a.first as usize * 4))
    {
        changed.curves[index] = f32::from_bits(changed.curves[index].to_bits() ^ 1);
    } else {
        let index = path.first as usize * 2;
        changed.vertices[index] = f32::from_bits(changed.vertices[index].to_bits() ^ 1);
    }
    context.encode(first, None, 0).unwrap();
    assert_eq!(context.entries.keys().filter(|k| k.kind == 2).count(), 1);
    context.encode(changed, None, 0).unwrap();
    assert_eq!(context.entries.keys().filter(|k| k.kind == 2).count(), 2);
}
#[test]
fn revisions_keep_the_producer_and_new_engines_never_reuse_its_scope() {
    let receipt = |nonce: &str| {
        json!({"sessionGeneration":"session","canvasOwner":"canvas","documentIncarnation":"document","lane":"canvas","nonce":nonce}).to_string()
    };
    let mut context = FrameSceneContext::default();
    context.bind(&receipt("1"));
    let original = context.scope.clone();
    let first = context.intern(1, b"image".to_vec()).unwrap().0;
    context.bind(&receipt("2"));
    assert_eq!(context.scope, original);
    assert_eq!(context.intern(1, b"image".to_vec()).unwrap().0, first);
    let mut replacement = FrameSceneContext::default();
    replacement.bind(&receipt("2"));
    assert_ne!(replacement.scope, original);
}
#[test]
fn semantic_identity_survives_transfer_eviction_but_not_changed_program_words() {
    let (mut engine, options) = fixture();
    let mut context = FrameSceneContext::default();
    context.bind("semantic-owner");
    context.limit_override = Some(64 * 1024);
    context
        .encode(engine.compile_gpu_request(&options).unwrap(), None, 0)
        .unwrap();
    let original = context.semantics["r"].id;
    let transport = context
        .entries
        .values()
        .map(|e| e.id)
        .collect::<HashSet<_>>();
    for i in 0..20 {
        context.intern(1, vec![i; 8192]).unwrap();
        assert!(context.bytes() <= context.limit());
    }
    assert!(context.entries.values().all(|e| !transport.contains(&e.id)));
    context
        .encode(engine.compile_gpu_request(&options).unwrap(), None, 0)
        .unwrap();
    assert_eq!(context.semantics["r"].id, original);
    let mut changed = engine.compile_gpu_request(&options).unwrap();
    let path = &changed.nodes["r"].fill;
    if let Some(area) = &path.area {
        let i = area.first as usize * 4;
        changed.curves[i] = f32::from_bits(changed.curves[i].to_bits() ^ 1);
    } else {
        let i = path.first as usize * 2;
        changed.vertices[i] = f32::from_bits(changed.vertices[i].to_bits() ^ 1);
    }
    context.encode(changed, None, 0).unwrap();
    assert_ne!(context.semantics["r"].id, original);
    assert!(context.bytes() <= context.limit());
}
#[test]
fn semantic_ids_do_not_fragment_transfer_acknowledgements() {
    let mut frame = FrameSceneContext::default();
    frame.bind("dense-test");
    let mut ids = Vec::new();
    for i in 0..32u8 {
        frame.source_identity(&format!("n{i}"), vec![i]).unwrap();
        ids.push(frame.intern(2, vec![i]).unwrap().0);
    }
    assert_eq!(ids, (1..=32).collect::<Vec<_>>());
    let first = frame.source_identity("n1", vec![1]).unwrap();
    assert_ne!(first, frame.source_identity("n1", vec![0, 1]).unwrap());
}
#[test]
fn cancelled_compilation_never_publishes_a_partial_packet_and_next_compile_recovers() {
    use std::{cell::Cell, rc::Rc};
    for stop in [0, 1, 3, 5, 8] {
        let (mut engine, options) = fixture();
        engine.bind_frame_scene_scope("cancelled-owner").unwrap();
        let calls = Rc::new(Cell::new(0));
        let counter = calls.clone();
        let result = crate::render_cancellation::with_probe(
            move || {
                let n = counter.get();
                counter.set(n + 1);
                n >= stop
            },
            || engine.compile_gpu_packet_request(&options),
        );
        if calls.get() > stop {
            assert_eq!(result.unwrap_err(), "PREVIEW_CANCELLED");
        }
        let recovered = engine.compile_gpu_packet_request(&options).unwrap();
        let (mut fresh, _) = fixture();
        fresh.bind_frame_scene_scope("fresh-owner").unwrap();
        let expected = fresh.compile_gpu_packet_request(&options).unwrap();
        // Private transport/source IDs differ, geometry remains exact.
        let geometry = |bytes: Vec<u8>| {
            let word = |at| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
            let start = (24 + word(8) + 3) & !3;
            bytes[start..start + (word(12) + word(16)) * 4].to_vec()
        };
        assert_eq!(geometry(recovered), geometry(expected));
    }
}
#[test]
fn image_semantics_survive_transport_eviction_without_embedding_uri_in_every_node_proof() {
    let (mut engine, options) = fixture();
    let mut context = FrameSceneContext::default();
    context.bind("image-semantic");
    let uri = "x".repeat(16384);
    let scene = |engine: &mut crate::Engine| {
        let mut scene = engine.compile_gpu_request(&options).unwrap();
        scene.nodes.get_mut("r").unwrap().fills[0].paint.image = Some(uri.clone().into());
        scene
    };
    context.encode(scene(&mut engine), None, 0).unwrap();
    let id = context.semantics["r"].id;
    assert!(context.semantics["r"].key.len() < uri.len());
    context.entries.clear();
    context.ages.clear();
    context.bytes = 0;
    context.encode(scene(&mut engine), None, 0).unwrap();
    assert_eq!(context.semantics["r"].id, id);
    assert_eq!(context.image_semantics.len(), 1);
    context
        .encode(engine.compile_gpu_request(&options).unwrap(), None, 0)
        .unwrap();
    assert!(context.image_semantics.is_empty());
    assert!(context.bytes() <= context.limit());
}
#[test]
fn immutable_image_owners_skip_rescans_but_transfer_eviction_revokes_the_shortcut() {
    let mut context = FrameSceneContext::default();
    context.bind("owned-image");
    context.limit_override = Some(64 * 1024);
    let uri: Arc<str> = "x".repeat(8192).into();
    let (source, retained) = context.image_identity(&uri).unwrap();
    assert!(retained);
    let (transport, data) = context.intern_image(source, &uri, retained).unwrap();
    assert_eq!(context.image_identity(&uri).unwrap().0, source);
    let (again, shared) = context.intern_image(source, &uri, true).unwrap();
    assert_eq!(transport, again);
    assert!(Arc::ptr_eq(&data, &shared));
    assert_eq!(context.image_allocation_hits, 1);
    assert_eq!(context.image_transfer_hits, 1);
    // Equal content in an unowned allocation must not gain a pointer hint.
    let mut other: Arc<str> = "x".repeat(8192).into();
    assert_eq!(context.image_identity(&other).unwrap().0, source);
    assert_eq!(context.image_allocations.len(), 1);
    Arc::get_mut(&mut other).unwrap().make_ascii_uppercase();
    assert_ne!(context.image_identity(&other).unwrap().0, source);
    for i in 0..20 {
        context.intern(2, vec![i; 8192]).unwrap();
        assert!(context.bytes() <= context.limit());
    }
    assert!(!context.image_transfer_keys.contains_key(&source));
    let (next, restored) = context.intern_image(source, &uri, true).unwrap();
    assert_ne!(next, transport);
    assert_eq!(&*restored, &*data);
    context.bind("replacement-owner");
    assert!(context.image_allocations.is_empty());
    assert!(context.image_transfer_keys.is_empty());
}
#[test]
fn equal_image_allocations_emit_one_resource_even_when_neither_can_be_retained() {
    for limit in [0, 4 * 1024 * 1024] {
        let (mut engine, options) = fixture();
        let mut scene = engine
            .compile_gpu_request_value(serde_json::from_str(&options).unwrap())
            .unwrap();
        let node = scene.nodes.get_mut("r").unwrap();
        let a: Arc<str> = Arc::from("test:image-a");
        let same: Arc<str> = Arc::from(a.as_ref());
        assert!(!Arc::ptr_eq(&a, &same));
        let paint = node.fills[0].clone();
        node.fills = [a.clone(), same.clone(), a, same, Arc::from("test:image-b")]
            .into_iter()
            .map(|uri| {
                let mut p = paint.clone();
                p.paint.image = Some(uri);
                p
            })
            .collect();
        let mut ctx = FrameSceneContext::default();
        ctx.bind("owner");
        ctx.limit_override = Some(limit);
        let bytes = ctx.encode(scene, None, 1).unwrap();
        let word = |i| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap()) as usize;
        let mut ptr = (24 + word(8) + 3) & !3;
        ptr += 4 * (word(12) + word(16));
        let mut images = Vec::new();
        while ptr < bytes.len() {
            let n = word(ptr + 5);
            if bytes[ptr + 4] == 1 {
                images.push(&bytes[ptr + 9..ptr + 9 + n])
            }
            ptr += 9 + n;
        }
        assert_eq!(
            images,
            [b"test:image-a".as_slice(), b"test:image-b".as_slice()]
        );
        assert!(ctx.bytes() <= limit);
    }
}
#[test]
fn resources_are_bounded_without_turning_a_large_resource_into_document_rejection() {
    let mut context = FrameSceneContext::default();
    context.bind("bounded");
    let limit = 4 * 1024 * 1024;
    context.limit_override = Some(limit);
    let (id, _) = context.intern(1, vec![0; limit + 1]).unwrap();
    assert!(id > 0);
    assert_eq!(context.bytes, 0);
    for i in 0..8 {
        context.intern(1, vec![i; 1024 * 1024]).unwrap();
        assert!(context.bytes() <= limit);
    }
    assert!(context.entries.len() < 40);
}
fn open_packet(packet: &[u8]) -> Vec<u8> {
    if packet.starts_with(b"FGSZ") {
        assert_eq!(u32::from_le_bytes(packet[4..8].try_into().unwrap()), 1);
        lz4_flex::decompress_size_prepended(&packet[8..]).unwrap()
    } else {
        packet.to_vec()
    }
}
fn word_at(packet: &[u8], at: usize) -> usize {
    u32::from_le_bytes(packet[at..at + 4].try_into().unwrap()) as usize
}
#[test]
fn excessive_curve_span_references_fall_back_to_the_original_inline_words() {
    let (mut engine, options) = fixture();
    let mut scene = engine
        .compile_gpu_request_value(serde_json::from_str(&options).unwrap())
        .unwrap();
    let shape = scene.nodes.get_mut("r").unwrap();
    shape.fill.first = 0;
    shape.fill.count = 0;
    shape.fill.area = None;
    shape.fill.analytic = None;
    let mut path = shape.fill.clone();
    scene.shadow_spread_paths.clear();
    scene.curves.clear();
    for index in 0..MAX_CURVE_SPANS {
        path.analytic = Some(crate::gpu::AnalyticPath {
            first: (index * 4) as u32,
            count: 1,
            bands: None,
        });
        scene
            .shadow_spread_paths
            .insert(index.to_string(), path.clone());
        scene
            .curves
            .extend((0..16).map(|word| (16 * index + word) as f32 * 0.25));
    }
    scene
        .shadow_spread_paths
        .insert("same geometry".into(), path.clone());
    assert_eq!(curve_partition(&scene).unwrap().len(), MAX_CURVE_SPANS);
    path.analytic.as_mut().unwrap().first = (MAX_CURVE_SPANS * 4) as u32;
    scene.shadow_spread_paths.insert("last".into(), path);
    scene.curves.extend([0.125; 16]);
    assert!(curve_partition(&scene).is_none());

    let mut expected = Vec::new();
    append_geometry(&mut expected, &scene.vertices);
    append_geometry(&mut expected, &scene.curves);
    let words = scene.curves.len();
    let mut context = FrameSceneContext::default();
    context.bind("oversized-curve-partition");
    let packet = context
        .encode(
            scene,
            Some(&json!({"frameResources":{"curvePrograms":true}})),
            1,
        )
        .unwrap();
    assert_eq!(word_at(&packet, 16), words);
    assert_eq!(geometry_section(&packet), expected);
}
fn geometry_section(packet: &[u8]) -> Vec<u8> {
    let packet = open_packet(packet);
    assert_eq!(&packet[..4], b"FGSC");
    let start = (24 + word_at(&packet, 8) + 3) & !3;
    let end = start + (word_at(&packet, 12) + word_at(&packet, 16)) * 4;
    assert_eq!(end + word_at(&packet, 20), packet.len());
    packet[start..end].to_vec()
}
fn curve_programs(packet: &[u8]) -> Vec<u8> {
    let packet = open_packet(packet);
    let mut at = (24 + word_at(&packet, 8) + 3) & !3;
    at += (word_at(&packet, 12) + word_at(&packet, 16)) * 4;
    let mut curves = Vec::new();
    while at < packet.len() {
        let kind = packet[at + 4];
        let len = word_at(&packet, at + 5);
        at += 9;
        if kind == 4 {
            curves.extend_from_slice(&packet[at..at + len]);
        }
        at += len;
    }
    curves
}
fn max_resource_id(packet: &[u8]) -> u32 {
    let packet = open_packet(packet);
    let mut at = (24 + word_at(&packet, 8) + 3) & !3;
    at += (word_at(&packet, 12) + word_at(&packet, 16)) * 4;
    let mut max = 0u32;
    while at < packet.len() {
        max = max.max(u32::from_le_bytes(packet[at..at + 4].try_into().unwrap()));
        at += 9 + word_at(&packet, at + 5);
    }
    max
}
fn pose_request(options: &serde_json::Value, lz4: bool, curves: bool, ack: Option<u32>) -> String {
    pose_request_with(options, lz4, curves, ack, false)
}
fn pose_request_with(
    options: &serde_json::Value,
    lz4: bool,
    curves: bool,
    ack: Option<u32>,
    curve_u16: bool,
) -> String {
    let mut request = options.clone();
    let mut resources = json!({"scope":"pose-packet","ranges":[]});
    if lz4 {
        resources["sceneLz4"] = json!(true);
    }
    if curves {
        resources["curvePrograms"] = json!(true);
    }
    if curve_u16 {
        resources["curveU16"] = json!(true);
    }
    if let Some(end) = ack {
        resources["ranges"] = json!([[1, end]]);
    }
    request["frameResources"] = resources;
    request.to_string()
}
#[test]
fn clipped_board_pose_reuses_confirmed_curves_and_lz4_keeps_exact_geometry() {
    let mut nodes = serde_json::Map::new();
    let mut boards = Vec::new();
    for board_index in 0..3 {
        let board = format!("board-{board_index}");
        boards.push(board.clone());
        let mut children = Vec::new();
        for index in 0..16 {
            let id = format!("shape-{board_index}-{index}");
            children.push(id.clone());
            nodes.insert(
                id.clone(),
                json!({"id":id,"kind":"ellipse","width":28,"height":16,
                "transform":[1,0,0,1,(index%4)*34,(index/4)*30],
                "fills":[{"kind":"solid","color":"#2244bb"}],
                "strokes":[{"width":1.25,"paint":{"kind":"solid","color":"#102030"}}]}),
            );
        }
        nodes.insert(
            board.clone(),
            json!({"id":board,"kind":"frame","width":150,"height":140,"clip":true,
            "blend":"pass-through","transform":[1,0,0,1,board_index*100,36],"children":children}),
        );
    }
    let doc = json!({"schemaVersion":20,"id":"boards","name":"boards",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":boards}],"nodes":nodes});
    let options = json!({"pageId":"p","width":180,"height":120,"view":{"x":0.25,"y":0.125,"zoom":0.8},
        "rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":180,"h":120}});
    let mut engine = crate::Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    engine.bind_frame_scene_scope("pose-packet").unwrap();
    let parsed = engine.parse_options(options.clone()).unwrap();
    let png_before = engine.render_png(&parsed).unwrap();
    let raw = engine
        .compile_gpu_packet_request(&pose_request(&options, false, false, None))
        .unwrap();
    let compressed = engine
        .compile_gpu_packet_request(&pose_request(&options, true, false, None))
        .unwrap();
    assert!(
        compressed.starts_with(b"FGSZ"),
        "inline pose should shrink, raw {}",
        raw.len()
    );
    assert!(compressed.len() < raw.len());
    assert_eq!(open_packet(&compressed), raw);
    assert_eq!(
        engine.frame_scene.compilations, 1,
        "lz4 is a transport of the cached scene"
    );
    let curves = engine
        .compile_gpu_packet_request(&pose_request(&options, true, true, None))
        .unwrap();
    let curve_packet = open_packet(&curves);
    assert_eq!(
        word_at(&curve_packet, 16),
        0,
        "confirmed blocks replace inline curves"
    );
    let inline_geometry = geometry_section(&raw);
    let curve_geometry = geometry_section(&curves);
    let vertices = word_at(&curve_packet, 12) * 4;
    assert_eq!(&curve_geometry[..vertices], &inline_geometry[..vertices]);
    assert_eq!(curve_programs(&curves), &inline_geometry[vertices..]);
    let ack = max_resource_id(&curves);
    assert!(
        engine
            .apply_interaction_transforms(
                &[(
                    "board-0".into(),
                    crate::math::Transform([1., 0., 0., 1., 0.4, 36.35])
                )]
                .into()
            )
            .unwrap()
    );
    let png_hold = engine.render_png(&parsed).unwrap();
    assert_ne!(
        png_hold, png_before,
        "fractional board drag must reach the pixels"
    );
    let mut baked = doc.clone();
    baked["nodes"]["board-0"]["transform"] = json!([1.0, 0.0, 0.0, 1.0, 0.4, 36.35]);
    let mut fresh = crate::Engine::new();
    fresh.load_document(&baked.to_string()).unwrap();
    fresh.bind_frame_scene_scope("fresh-pose").unwrap();
    assert_eq!(
        fresh
            .render_png(&fresh.parse_options(options.clone()).unwrap())
            .unwrap(),
        png_hold
    );
    let posed = engine
        .compile_gpu_packet_request(&pose_request(&options, false, false, None))
        .unwrap();
    assert_eq!(
        geometry_section(&posed),
        geometry_section(
            &fresh
                .compile_gpu_packet_request(&options.to_string())
                .unwrap()
        )
    );
    let release = engine
        .compile_gpu_packet_request(&pose_request(&options, true, false, None))
        .unwrap();
    assert!(release.starts_with(b"FGSZ"));
    assert_eq!(
        open_packet(&release),
        posed,
        "release compresses inline curves without changing them"
    );
    let dragged = engine
        .compile_gpu_packet_request(&pose_request(&options, true, true, Some(ack)))
        .unwrap();
    let packet = engine.gpu_compile_cache_stats()["frameScene"]["packet"].clone();
    assert!(
        packet["curveOmittedBytes"].as_u64().unwrap() > 0,
        "{packet}"
    );
    assert_eq!(
        packet["wireGeometryBytes"],
        packet["vertexBytes"].as_u64().unwrap()
            + packet["inlineCurveBytes"].as_u64().unwrap()
            + packet["curveSentBytes"].as_u64().unwrap(),
        "{packet}"
    );
    assert_eq!(
        packet["resourceBytes"].as_u64().unwrap(),
        packet["curveResourceBytes"].as_u64().unwrap()
            + packet["nodeResourceBytes"].as_u64().unwrap()
            + packet["imageResourceBytes"].as_u64().unwrap()
            + packet["planResourceBytes"].as_u64().unwrap(),
        "{packet}"
    );
    assert!(
        packet["wireBytes"].as_u64().unwrap() < packet["sceneBytes"].as_u64().unwrap(),
        "{packet}"
    );
    assert!(
        dragged.len() * 2 < posed.len(),
        "acked drag {} should be well under inline {}",
        dragged.len(),
        posed.len()
    );
    assert_eq!(
        fresh
            .render_png(&fresh.parse_options(options.clone()).unwrap())
            .unwrap(),
        png_hold
    );
    assert!(
        engine
            .apply_interaction_transforms(
                &[(
                    "board-0".into(),
                    crate::math::Transform([1., 0., 0., 1., 0., 36.])
                )]
                .into()
            )
            .unwrap()
    );
    assert_eq!(
        engine.render_png(&parsed).unwrap(),
        png_before,
        "undo restores the held pixels"
    );
    eprintln!(
        "pose-packet raw={} lz4={} curves={} release={} acked_drag={} omitted={} generated_geometry={}",
        raw.len(),
        compressed.len(),
        curves.len(),
        release.len(),
        dragged.len(),
        packet["curveOmittedBytes"],
        packet["geometryBytes"]
    );
}
fn expand_u16_bytes(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len().saturating_mul(2));
    for chunk in bytes.chunks_exact(2) {
        let narrow = u16::from_le_bytes([chunk[0], chunk[1]]);
        out.extend_from_slice(&(narrow as f32).to_le_bytes());
    }
    out
}
fn fgcu_words(data: &[u8]) -> Vec<u8> {
    let version = word_at(data, 4) as u32;
    let count = word_at(data, 8);
    let (payload_at, ranges) = if version == 2 {
        let (directory, ranges) = read_lane_directory(&data[12..]).expect("curve lane directory");
        (12 + directory, ranges)
    } else {
        assert_eq!(version, 1);
        (12, Vec::new())
    };
    let mut payload = data[payload_at..payload_at + count * 2].to_vec();
    restore_lane_ranges(&mut payload, &ranges).unwrap();
    expand_u16_bytes(&payload)
}
fn expand_curve_words(packet: &[u8]) -> Vec<u8> {
    let packet = open_packet(packet);
    assert_eq!(&packet[..4], b"FGSC");
    let version = word_at(&packet, 4) as u32;
    assert!(
        version == 1 || version == 2 || version == 3,
        "version {version}"
    );
    let start = (24 + word_at(&packet, 8) + 3) & !3;
    let nv = word_at(&packet, 12);
    let nc = word_at(&packet, 16);
    let mut words = Vec::with_capacity((nv + nc) * 4);
    words.extend_from_slice(&packet[start..start + nv * 4]);
    let inline_at = start + nv * 4;
    if version == 2 || version == 3 {
        assert!(packet.len() >= inline_at + nc * 2);
        let mut inline = packet[inline_at..inline_at + nc * 2].to_vec();
        if version == 3 {
            let directory_at = inline_at + ((nc * 2 + 3) & !3);
            let (_, ranges) =
                read_lane_directory(&packet[directory_at..]).expect("inline curve lanes");
            restore_lane_ranges(&mut inline, &ranges).unwrap();
        }
        words.extend(expand_u16_bytes(&inline));
    } else {
        words.extend_from_slice(&packet[inline_at..inline_at + nc * 4]);
    }
    let mut at = if version == 2 || version == 3 {
        inline_at + ((nc * 2 + 3) & !3)
    } else {
        inline_at + nc * 4
    };
    if version == 3 {
        at += read_lane_directory(&packet[at..])
            .expect("inline curve lanes")
            .0;
    }
    let mut curves = Vec::new();
    while at < packet.len() {
        let kind = packet[at + 4];
        let len = word_at(&packet, at + 5);
        at += 9;
        if kind == 4 {
            let data = &packet[at..at + len];
            if data.starts_with(b"FGCU") {
                curves.extend(fgcu_words(data));
            } else {
                curves.extend_from_slice(data);
            }
        }
        at += len;
    }
    if nc == 0 {
        words.extend_from_slice(&curves);
    }
    words
}
#[test]
fn curve_u16_keeps_every_geometry_bit_and_shrinks_the_drag_packet() {
    let mut nodes = serde_json::Map::new();
    let mut boards = Vec::new();
    for board_index in 0..2 {
        let board = format!("board-{board_index}");
        boards.push(board.clone());
        let mut children = Vec::new();
        for index in 0..12 {
            let id = format!("shape-{board_index}-{index}");
            children.push(id.clone());
            nodes.insert(
                id.clone(),
                json!({"id":id,"kind":"polygon","points":8,"width":90,"height":70,
                "transform":[1,0,0,1,(index%4) as f64 * 24. + 0.37,(index/4) as f64 * 20. + 0.19],
                "fills":[{"kind":"solid","color":"#2244bb"}],
                "strokes":[{"width":1.25,"paint":{"kind":"solid","color":"#102030"}}]}),
            );
        }
        nodes.insert(
            board.clone(),
            json!({"id":board,"kind":"frame","width":140,"height":90,"clip":true,
            "blend":"pass-through","transform":[1,0,0,1,board_index*160,8],"children":children}),
        );
    }
    let doc = json!({"schemaVersion":20,"id":"u16","name":"u16",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":boards}],"nodes":nodes});
    let options = json!({"pageId":"p","width":180,"height":120,"view":{"x":0.25,"y":0.125,"zoom":0.8},
        "rasterProfile":"figmaSubpixel"});
    let mut engine = crate::Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    engine.bind_frame_scene_scope("pose-packet").unwrap();
    let plain = engine
        .compile_gpu_packet_request(&pose_request(&options, true, false, None))
        .unwrap();
    let packed = engine
        .compile_gpu_packet_request(&pose_request_with(&options, true, true, None, true))
        .unwrap();
    assert!(
        packed.len() < plain.len(),
        "packed {} plain {}",
        packed.len(),
        plain.len()
    );
    assert_eq!(expand_curve_words(&packed), expand_curve_words(&plain));
    let ack = max_resource_id(&packed);
    assert!(
        engine
            .apply_interaction_transforms(
                &[(
                    "board-0".into(),
                    crate::math::Transform([1., 0., 0., 1., 2.4, 8.35])
                )]
                .into()
            )
            .unwrap()
    );
    let dragged = engine
        .compile_gpu_packet_request(&pose_request_with(&options, true, true, None, true))
        .unwrap();
    let acked = engine
        .compile_gpu_packet_request(&pose_request_with(&options, true, true, Some(ack), true))
        .unwrap();
    let mut fresh = crate::Engine::new();
    let mut baked = doc.clone();
    baked["nodes"]["board-0"]["transform"] = json!([1.0, 0.0, 0.0, 1.0, 2.4, 8.35]);
    fresh.load_document(&baked.to_string()).unwrap();
    fresh.bind_frame_scene_scope("pose-packet").unwrap();
    let oracle = fresh
        .compile_gpu_packet_request(&pose_request_with(&options, true, true, None, true))
        .unwrap();
    assert_eq!(expand_curve_words(&dragged), expand_curve_words(&oracle));
    assert!(
        acked.len() < dragged.len(),
        "acked {} full {}",
        acked.len(),
        dragged.len()
    );
    let stats = engine.gpu_compile_cache_stats()["frameScene"]["packet"].clone();
    assert!(
        stats["wireGeometryBytes"].as_u64().unwrap() < stats["geometryBytes"].as_u64().unwrap(),
        "{stats}"
    );
    assert!(stats["curveOmittedBytes"].as_u64().unwrap() > 0, "{stats}");
    let parsed = engine.parse_options(json!({"pageId":"p","width":96,"height":64,"view":{"x":0.25,"y":0.125,"zoom":0.8},"rasterProfile":"figmaSubpixel"})).unwrap();
    let png = engine.render_png(&parsed).unwrap();
    assert_eq!(fresh.render_png(&fresh.parse_options(json!({"pageId":"p","width":96,"height":64,"view":{"x":0.25,"y":0.125,"zoom":0.8},"rasterProfile":"figmaSubpixel"})).unwrap()).unwrap(), png);
}
#[test]
fn lane_permutation_restores_every_curve_byte() {
    let mut bytes = Vec::new();
    for word in 0..5_000u16 {
        bytes.extend((word.wrapping_mul(17) ^ 0x15a).to_le_bytes());
    }
    let original = bytes.clone();
    lane_plane(&mut bytes);
    assert_ne!(bytes, original);
    let mut restored = vec![0u8; bytes.len()];
    unlane_unplane(&bytes, &mut restored);
    assert_eq!(restored, original);
}
fn packet_records_lanes(packet: &[u8]) -> bool {
    let packet = open_packet(packet);
    if word_at(&packet, 4) == 3 {
        return true;
    }
    let version = word_at(&packet, 4);
    let start = (24 + word_at(&packet, 8) + 3) & !3;
    let inline_wire = if version == 2 || version == 3 {
        (word_at(&packet, 16) * 2 + 3) & !3
    } else {
        word_at(&packet, 16) * 4
    };
    let mut at = start + word_at(&packet, 12) * 4 + inline_wire;
    if version == 3 {
        at += read_lane_directory(&packet[at..])
            .map(|(n, _)| n)
            .unwrap_or(0);
    }
    while at + 9 <= packet.len() {
        let kind = packet[at + 4];
        let len = word_at(&packet, at + 5);
        if kind == 4 && packet[at + 9..].starts_with(b"FGCU") && word_at(&packet, at + 13) == 2 {
            return true;
        }
        at += 9 + len;
    }
    false
}
#[test]
fn rectangles_keep_interleaved_curves_and_large_polygons_record_lanes() {
    let mut rect_nodes = serde_json::Map::new();
    let mut children = Vec::new();
    for index in 0..12 {
        let id = format!("r{index}");
        children.push(id.clone());
        rect_nodes.insert(
            id.clone(),
            json!({"id":id,"kind":"rectangle","width":40,"height":24,
            "transform":[1,0,0,1,(index%4)*48,(index/4)*30],
            "fills":[{"kind":"solid","color":"#2244bb"}],
            "strokes":[{"width":1.25,"paint":{"kind":"solid","color":"#102030"}}]}),
        );
    }
    rect_nodes.insert(
        "board".into(),
        json!({"id":"board","kind":"frame","width":220,"height":120,"clip":true,
        "blend":"pass-through","transform":[1,0,0,1,8,8],"children":children}),
    );
    let rect_doc = json!({"schemaVersion":20,"id":"rects","name":"rects",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["board"]}],"nodes":rect_nodes});
    let rect_options = json!({"pageId":"p","width":180,"height":120,"view":{"x":0.25,"y":0.125,"zoom":0.8},"rasterProfile":"analytic",
        "captureViewport":{"x":0,"y":0,"w":180,"h":120}});
    let mut rects = crate::Engine::new();
    rects.load_document(&rect_doc.to_string()).unwrap();
    rects.bind_frame_scene_scope("pose-packet").unwrap();
    let rect_plain = rects
        .compile_gpu_packet_request(&pose_request(&rect_options, true, false, None))
        .unwrap();
    let rect_packed = rects
        .compile_gpu_packet_request(&pose_request_with(&rect_options, true, true, None, true))
        .unwrap();
    assert!(
        !packet_records_lanes(&rect_packed),
        "small rectangle curves stay interleaved"
    );
    assert_eq!(
        expand_curve_words(&rect_packed),
        expand_curve_words(&rect_plain)
    );

    let mut nodes = serde_json::Map::new();
    let mut boards = Vec::new();
    for board_index in 0..2 {
        let board = format!("board-{board_index}");
        boards.push(board.clone());
        let mut children = Vec::new();
        for index in 0..3 {
            let id = format!("shape-{board_index}-{index}");
            children.push(id.clone());
            nodes.insert(
                id.clone(),
                json!({"id":id,"kind":"polygon","points":9,"width":200,"height":280,
                "transform":[1,0,0,1,index as f64 * 36. + 3.37, 12.19],
                "fills":[{"kind":"solid","color":"#2244bb"}],
                "strokes":[{"width":1.25,"paint":{"kind":"solid","color":"#102030"}}]}),
            );
        }
        nodes.insert(
            board.clone(),
            json!({"id":board,"kind":"frame","width":900,"height":700,"clip":true,
            "blend":"pass-through","transform":[1,0,0,1,board_index*760,40],"children":children}),
        );
    }
    let doc = json!({"schemaVersion":20,"id":"lanes","name":"lanes",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":boards}],"nodes":nodes});
    let options = json!({"pageId":"p","width":640,"height":480,"view":{"x":0.25,"y":0.125,"zoom":0.8},"rasterProfile":"analytic",
        "captureViewport":{"x":0,"y":0,"w":640,"h":480}});
    let mut engine = crate::Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    engine.bind_frame_scene_scope("pose-packet").unwrap();
    let plain = engine
        .compile_gpu_packet_request(&pose_request(&options, true, false, None))
        .unwrap();
    let packed = engine
        .compile_gpu_packet_request(&pose_request_with(&options, true, false, None, true))
        .unwrap();
    assert!(
        packet_records_lanes(&packed),
        "large polygon curves record lanes"
    );
    assert_eq!(expand_curve_words(&packed), expand_curve_words(&plain));
    assert!(
        packed.len() < plain.len(),
        "packed {} plain {}",
        packed.len(),
        plain.len()
    );
}
#[test]
fn host_memory_policy_replaces_the_fixed_32_mib_resource_ceiling() {
    let mut context = FrameSceneContext::default();
    context.bind("host-capacity");
    assert_eq!(
        context.limit(),
        crate::capacity::memory_budget_bytes().min(usize::MAX as u64) as usize
    );
    assert!(context.limit() > 33 * 1024 * 1024 + 256);
    let (id, data) = context.intern(1, vec![7; 33 * 1024 * 1024]).unwrap();
    assert!(context.entries.values().any(|entry| entry.id == id));
    assert_eq!(context.bytes(), data.len() + 256);
    assert!(context.bytes() <= context.limit());
}
