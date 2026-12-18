use super::*;
use serde_json::json;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReferenceNodeResource<'a> {
    node: &'a super::super::GpuNode,
    source_identity: u32,
}

fn extract_node_resources(packet: &[u8]) -> BTreeMap<u32, Vec<u8>> {
    let word = |at: usize| u32::from_le_bytes(packet[at..at + 4].try_into().unwrap()) as usize;
    let start = (24 + word(8) + 3) & !3;
    let mut cursor = start + (word(12) + word(16)) * 4;
    let mut out = BTreeMap::new();
    while cursor < packet.len() {
        let id = u32::from_le_bytes(packet[cursor..cursor + 4].try_into().unwrap());
        let kind = packet[cursor + 4];
        let len = word(cursor + 5);
        cursor += 9;
        if kind == 2 {
            out.insert(id, packet[cursor..cursor + len].to_vec());
        }
        cursor += len;
    }
    out
}

#[test]
fn single_pass_node_encoding_matches_reference_wire_bytes_and_source_identities() {
    let img_a = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jhxsAAAAASUVORK5CYII=";
    let img_b = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let doc = json!({
        "schemaVersion": 20,
        "id": "parity",
        "name": "parity",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["node", "group-1"]}],
        "nodes": {
            "node": {
                "id": "node",
                "kind": "rectangle",
                "width": 120,
                "height": 80,
                "radius": 8.5,
                "transform": [1, 0, 0, 1, 10.25, 20.0],
                "fills": [
                    {"kind": "image", "color": "#ffffff", "image": img_a},
                    {"kind": "solid", "color": "#224466", "opacity": 0.75}
                ],
                "strokes": [{"width": 1.25, "paint": {"kind": "image", "color": "#ffffff", "image": img_b}}]
            },
            "sourceIdentity": {
                "id": "sourceIdentity",
                "kind": "ellipse",
                "width": 44,
                "height": 32,
                "transform": [1, 0, 0, 1, 4.0, -0.0],
                "fills": [{"kind": "solid", "color": "#aa3355"}],
                "strokes": [{"width": 2.0, "paint": {"kind": "solid", "color": "#112233"}}]
            },
            "group-1": {
                "id": "group-1",
                "kind": "frame",
                "width": 240,
                "height": 180,
                "clip": true,
                "blend": "pass-through",
                "transform": [1, 0, 0, 1, 0, 0],
                "children": ["sourceIdentity"]
            }
        }
    });
    let options = json!({
        "pageId": "p",
        "width": 256,
        "height": 256,
        "view": {"x": 0.125, "y": -0.375, "zoom": 1.1},
        "rasterProfile": "figmaSubpixel"
    })
    .to_string();
    let mut engine = crate::Engine::new();
    engine.load_document(&doc.to_string()).unwrap();

    let mut ctx = FrameSceneContext::default();
    ctx.bind("single-pass-check");

    // Compile reference scene to inspect exact expected standalone `frame_wire::encode` bytes per node.
    let mut ref_scene = engine.compile_gpu_request(&options).unwrap();
    let packet_initial = ctx
        .encode(engine.compile_gpu_request(&options).unwrap(), None, 1)
        .unwrap();
    let emitted_initial = extract_node_resources(&packet_initial);
    assert_eq!(emitted_initial.len(), 3);

    // Verify every emitted NodeResource matches standalone `frame_wire::encode(&ReferenceNodeResource { .. })` byte-for-byte.
    let mut transport_by_uri = HashMap::<String, u32>::new();
    for (key, entry) in &ctx.entries {
        if key.kind == 1 {
            transport_by_uri.insert(std::str::from_utf8(&key.data).unwrap().to_owned(), entry.id);
        }
    }
    for (name, node) in &mut ref_scene.nodes {
        for fill in &mut node.fills {
            if let Some(uri) = fill.paint.image.as_ref() {
                fill.paint.image = Some(transport_by_uri[uri.as_ref()].to_string().into());
            }
        }
        for stroke in &mut node.strokes {
            if let Some(uri) = stroke.paint.paint.image.as_ref() {
                stroke.paint.paint.image = Some(transport_by_uri[uri.as_ref()].to_string().into());
            }
        }
        let source_id = ctx.semantics[name].id;
        let expected = frame_wire::encode(&ReferenceNodeResource {
            node,
            source_identity: source_id,
        })
        .unwrap();
        let found = emitted_initial.values().any(|actual| actual == &expected);
        assert!(found, "NodeResource wire bytes mismatch for {name}");
    }

    // Evict all transfer entries so subsequent image transport IDs diverge from semantic IDs (`source != id`),
    // and verify `source_identity` values stay 100% unchanged while new NodeResource bytes still match standalone encode.
    let saved_semantic_ids: BTreeMap<String, u32> = ctx
        .semantics
        .iter()
        .map(|(k, v)| (k.clone(), v.id))
        .collect();
    ctx.entries.clear();
    ctx.ages.clear();
    ctx.image_transfer_keys.clear();
    ctx.image_transfer_sources.clear();
    ctx.bytes = 0;

    let packet_evicted = ctx
        .encode(engine.compile_gpu_request(&options).unwrap(), None, 2)
        .unwrap();
    let after_semantic_ids: BTreeMap<String, u32> = ctx
        .semantics
        .iter()
        .map(|(k, v)| (k.clone(), v.id))
        .collect();
    assert_eq!(
        after_semantic_ids, saved_semantic_ids,
        "semantic IDs must survive transport eviction"
    );

    let emitted_evicted = extract_node_resources(&packet_evicted);
    let mut new_transport_by_uri = HashMap::<String, u32>::new();
    for (key, entry) in &ctx.entries {
        if key.kind == 1 {
            new_transport_by_uri
                .insert(std::str::from_utf8(&key.data).unwrap().to_owned(), entry.id);
        }
    }
    let mut ref_scene_evicted = engine.compile_gpu_request(&options).unwrap();
    for (name, node) in &mut ref_scene_evicted.nodes {
        for fill in &mut node.fills {
            if let Some(uri) = fill.paint.image.as_ref() {
                fill.paint.image = Some(new_transport_by_uri[uri.as_ref()].to_string().into());
            }
        }
        for stroke in &mut node.strokes {
            if let Some(uri) = stroke.paint.paint.image.as_ref() {
                stroke.paint.paint.image =
                    Some(new_transport_by_uri[uri.as_ref()].to_string().into());
            }
        }
        let expected = frame_wire::encode(&ReferenceNodeResource {
            node,
            source_identity: ctx.semantics[name].id,
        })
        .unwrap();
        assert!(
            emitted_evicted.values().any(|actual| actual == &expected),
            "NodeResource wire bytes mismatch after eviction for {name}"
        );
    }
}

#[test]
#[ignore = "isolated native CPU benchmark; run with --ignored --nocapture"]
fn benchmark_5000_node_fgsc_packet_encode() {
    let mut nodes = serde_json::Map::new();
    let mut boards = Vec::new();
    for board_idx in 0..25 {
        let board_id = format!("board-{board_idx}");
        boards.push(board_id.clone());
        let mut children = Vec::with_capacity(200);
        for item_idx in 0..200 {
            let id = format!("n-{board_idx}-{item_idx}");
            children.push(id.clone());
            nodes.insert(
                id.clone(),
                json!({
                    "id": id,
                    "kind": if item_idx % 3 == 0 { "ellipse" } else { "rectangle" },
                    "width": 24,
                    "height": 18,
                    "radius": (item_idx % 6) as f64,
                    "transform": [1, 0, 0, 1, (item_idx % 20) * 28, (item_idx / 20) * 22],
                    "fills": [{"kind": "solid", "color": "#2b59c3"}],
                    "strokes": [{"width": 1.0, "paint": {"kind": "solid", "color": "#102030"}}]
                }),
            );
        }
        nodes.insert(
            board_id.clone(),
            json!({
                "id": board_id,
                "kind": "frame",
                "width": 580,
                "height": 240,
                "clip": true,
                "blend": "pass-through",
                "transform": [1, 0, 0, 1, (board_idx % 5) * 600, (board_idx / 5) * 260],
                "children": children
            }),
        );
    }
    let doc = json!({
        "schemaVersion": 20,
        "id": "bench-5000",
        "name": "bench-5000",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": boards}],
        "nodes": nodes
    });
    let options = json!({
        "pageId": "p",
        "width": 1280,
        "height": 800,
        "view": {"x": 0.0, "y": 0.0, "zoom": 0.4},
        "rasterProfile": "figmaSubpixel"
    })
    .to_string();
    let mut engine = crate::Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let probe_scene = engine.compile_gpu_request(&options).unwrap();
    assert_eq!(probe_scene.nodes.len(), 5025);
    drop(probe_scene);

    // Warmup
    for _ in 0..3 {
        let scene = engine.compile_gpu_request(&options).unwrap();
        let mut ctx = FrameSceneContext::default();
        ctx.bind("bench-cold");
        let _ = ctx.encode(scene, None, 1).unwrap();
    }

    let mut cold_ms = Vec::with_capacity(15);
    let mut cold_len = 0usize;
    for iter in 0..15 {
        let scene_copy = engine.compile_gpu_request(&options).unwrap();
        let mut ctx = FrameSceneContext::default();
        ctx.bind("bench-cold");
        let start = std::time::Instant::now();
        let out = ctx.encode(scene_copy, None, iter as u64 + 1).unwrap();
        cold_ms.push(start.elapsed().as_secs_f64() * 1000.0);
        cold_len = out.len();
    }
    cold_ms.sort_by(|a, b| a.total_cmp(b));

    let mut warm_ctx = FrameSceneContext::default();
    warm_ctx.bind("bench-warm");
    let first = warm_ctx
        .encode(engine.compile_gpu_request(&options).unwrap(), None, 1)
        .unwrap();
    let max_id = warm_ctx.next;
    let ack_req = json!({
        "frameResources": {
            "scope": "bench-warm",
            "ranges": [[1, max_id]]
        }
    });
    for _ in 0..3 {
        let scene = engine.compile_gpu_request(&options).unwrap();
        let _ = warm_ctx.encode(scene, Some(&ack_req), 2).unwrap();
    }
    let mut warm_ms = Vec::with_capacity(15);
    let mut warm_len = 0usize;
    for iter in 0..15 {
        let scene_copy = engine.compile_gpu_request(&options).unwrap();
        let start = std::time::Instant::now();
        let out = warm_ctx
            .encode(scene_copy, Some(&ack_req), iter as u64 + 10)
            .unwrap();
        warm_ms.push(start.elapsed().as_secs_f64() * 1000.0);
        warm_len = out.len();
    }
    warm_ms.sort_by(|a, b| a.total_cmp(b));
    // Paired A/B: legacy two-pass per-node encode + Arc<u8> intern vs optimized single-pass FrameSceneContext::encode
    let legacy_encode_scene = |mut scene: GpuScene, ctx: &mut FrameSceneContext| -> usize {
        let plan = scene.scene_plan();
        let vertices = std::mem::take(&mut scene.vertices);
        let curves = std::mem::take(&mut scene.curves);
        let mut nodes = std::mem::take(&mut scene.nodes);
        let order = plan.source_order.as_ref().unwrap();
        let mut source_ids = BTreeMap::<String, u32>::new();
        let mut w1 = frame_wire::Batch::new();
        let mut total_bytes = 0usize;
        for name in order {
            let node = nodes.get_mut(name).unwrap();
            let canonical = w1.encode_source(node).unwrap();
            let mut source_key = Vec::with_capacity(canonical.len() + 64);
            source_key.extend((canonical.len() as u32).to_le_bytes());
            source_key.extend(canonical);
            for path in path_meshes(node) {
                let (data, first, count) = if let Some(area) = &path.area {
                    (&curves, area.first as usize * 4, area.count as usize * 4)
                } else if let Some(analytic) = &path.analytic {
                    (
                        &curves,
                        analytic.first as usize * 4,
                        analytic.count as usize * 16,
                    )
                } else {
                    (&vertices, path.first as usize * 2, path.count as usize * 2)
                };
                let values = &data[first..first + count];
                source_key.extend((count as u32).to_le_bytes());
                source_key.push(0);
                append_geometry(&mut source_key, values);
            }
            let children = node
                .children
                .iter()
                .map(|id| (id, source_ids.get(id).copied()))
                .collect::<Vec<_>>();
            source_key.extend(w1.encode(&children).unwrap());
            let source_id = ctx.source_identity(name, source_key).unwrap();
            source_ids.insert(name.clone(), source_id);
            let encoded = w1
                .encode(&ReferenceNodeResource {
                    node,
                    source_identity: source_id,
                })
                .unwrap();
            let digest = ctx.resource_hasher.hash_one((2u8, encoded.as_slice()));
            let arc_data: Arc<[u8]> = encoded.into();
            let key = Key {
                kind: 2,
                digest,
                data: arc_data,
            };
            if let Some(existing) = ctx.entries.get_key_value(&key).map(|(k, _)| k.clone()) {
                let (_, reused) = ctx.reuse_transfer(&existing).unwrap().unwrap();
                total_bytes += reused.len();
            } else {
                let (_, inserted) = ctx.intern_owned(2, digest, key.data).unwrap();
                total_bytes += inserted.len();
            }
        }
        total_bytes
    };

    let mut legacy_cold_ms = Vec::with_capacity(15);
    for _ in 0..15 {
        let scene_copy = engine.compile_gpu_request(&options).unwrap();
        let mut ctx = FrameSceneContext::default();
        ctx.bind("bench-legacy-cold");
        let start = std::time::Instant::now();
        let bytes = legacy_encode_scene(scene_copy, &mut ctx);
        legacy_cold_ms.push(start.elapsed().as_secs_f64() * 1000.0);
        assert!(bytes > 0);
    }
    legacy_cold_ms.sort_by(|a, b| a.total_cmp(b));

    let mut legacy_warm_ctx = FrameSceneContext::default();
    legacy_warm_ctx.bind("bench-legacy-warm");
    let _ = legacy_encode_scene(
        engine.compile_gpu_request(&options).unwrap(),
        &mut legacy_warm_ctx,
    );
    let mut legacy_warm_ms = Vec::with_capacity(15);
    for _ in 0..15 {
        let scene_copy = engine.compile_gpu_request(&options).unwrap();
        let start = std::time::Instant::now();
        let bytes = legacy_encode_scene(scene_copy, &mut legacy_warm_ctx);
        legacy_warm_ms.push(start.elapsed().as_secs_f64() * 1000.0);
        assert!(bytes > 0);
    }
    legacy_warm_ms.sort_by(|a, b| a.total_cmp(b));

    assert!(warm_len < first.len());
    eprintln!(
        "FGSC 5025-node Rust encode A/B:\n  legacy two-pass nodes: cold median={:.2}ms p95={:.2}ms, warm median={:.2}ms p95={:.2}ms\n  optimized full packet: cold median={:.2}ms p95={:.2}ms ({} bytes), warm-ack median={:.2}ms p95={:.2}ms ({} bytes)",
        legacy_cold_ms[legacy_cold_ms.len() / 2],
        legacy_cold_ms[(legacy_cold_ms.len() * 95) / 100],
        legacy_warm_ms[legacy_warm_ms.len() / 2],
        legacy_warm_ms[(legacy_warm_ms.len() * 95) / 100],
        cold_ms[cold_ms.len() / 2],
        cold_ms[(cold_ms.len() * 95) / 100],
        cold_len,
        warm_ms[warm_ms.len() / 2],
        warm_ms[(warm_ms.len() * 95) / 100],
        warm_len,
    );
}
