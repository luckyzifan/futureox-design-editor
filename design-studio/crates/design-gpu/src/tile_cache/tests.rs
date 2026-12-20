use super::*;
use serde_json::json;
use std::collections::BTreeMap;

#[test]
fn influence_index_matches_the_full_scan_for_every_tile() {
    let more: Vec<_> = (0..96).map(|i| format!("local-{i}")).collect();
    let mut influence_map: BTreeMap<&str, Rect> = BTreeMap::new();
    for (id, rect) in [
        ("a", Rect::new(0, 0, 10, 10)),
        ("b", Rect::new(500, 0, 600, 40)),
        ("c", Rect::new(-300, -200, 900, 700)),
        ("d", Rect::new(1024, 1024, 1, 1)),
        ("e", Rect::new(0, 0, 0, 5)),
        ("f", Rect::new(2000, 0, 4, 4)),
        ("g", Rect::new(-5, 900, 3, 3)),
        ("huge-bg", Rect::new(-100, -100, 4096, 4096)),
    ] {
        influence_map.insert(id, rect);
    }
    for (i, id) in more.iter().enumerate() {
        influence_map.insert(
            id,
            Rect::new((i % 6 * 200) as i32, (i / 6 * 50) as i32, 25, 30),
        );
    }
    let influence: Vec<(&str, Rect)> = influence_map.into_iter().collect();
    let (width, height) = (2560, 2560);
    let tiles = tiles_for(width, height);
    let index = InfluenceIndex::new(&influence, &tiles);
    assert!(!index.cells.is_empty());
    assert!(
        !index.large_nodes.is_empty(),
        "oversized canvas background should route to large_nodes instead of collapsing the 2D grid"
    );
    for tile in &tiles {
        assert_eq!(
            index.influencers(tile.rect),
            influencers(&influence, tile.rect),
            "tile ({}, {}) rect {:?}",
            tile.col,
            tile.row,
            tile.rect
        );
    }
    // A rect no bucket can hold still answers exactly like the full scan.
    let outside = Rect::new(5000, 0, 10, 10);
    assert_eq!(index.influencers(outside), influencers(&influence, outside));
    assert!(index.influencers(outside).is_empty());
    let across_columns = Rect::new(490, 0, 64, 200);
    assert_eq!(
        index.influencers(across_columns),
        influencers(&influence, across_columns)
    );
    let across_rows = Rect::new(10, 500, 64, 64);
    assert_eq!(
        index.influencers(across_rows),
        influencers(&influence, across_rows)
    );
}

#[test]
fn tile_key_2d_index_matches_reference_full_scan_and_backdrop_union_cull() {
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    // Oversized page background plus 160 distributed rectangles across 2D tile grid.
    nodes.insert(
        "000-bg".into(),
        json!({
            "id": "000-bg", "kind": "rectangle",
            "width": 2560, "height": 2048,
            "transform": [1, 0, 0, 1, 0.0, 0.0],
            "fills": [{"kind": "solid", "color": "#f8f9fa"}]
        }),
    );
    children.push("000-bg".to_string());
    for i in 0..160 {
        let id = format!("n-{i:03}");
        nodes.insert(
            id.clone(),
            json!({
                "id": id, "kind": "rectangle",
                "width": 48, "height": 36,
                "transform": [1, 0, 0, 1, (i % 16) as f64 * 150.0, (i / 16) as f64 * 190.0],
                "fills": [{"kind": "solid", "color": "#4477dd"}]
            }),
        );
        children.push(id);
    }
    // Two localized backdrop-blur overlays in distinct quadrants.
    for (id, x, y) in [("glass-tl", 40.0, 40.0), ("glass-br", 1600.0, 1400.0)] {
        nodes.insert(
            id.into(),
            json!({
                "id": id, "kind": "rectangle",
                "width": 220, "height": 180,
                "transform": [1, 0, 0, 1, x, y],
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.2}],
                "effects": [{"kind": "background-blur", "radius": 12.0, "color": "#000000", "visible": true}]
            }),
        );
        children.push(id.to_string());
    }
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({
                "schemaVersion": 2, "id": "spatial-2d", "name": "spatial-2d",
                "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": children}],
                "nodes": nodes
            })
            .to_string(),
        )
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 2560, "height": 2048,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}, "rasterProfile": "figmaSubpixel"
    }))
    .unwrap();
    let compiled = engine.compile_gpu(&options).unwrap();
    let tiles = tiles_for(options.width, options.height);
    let global = global_key(&compiled).unwrap();
    let mut cache = TileCache::new();
    let dense_keys = cache.node_keys_dense(&compiled).unwrap();
    let dense_influence = influence_rects(&compiled);
    let index = InfluenceIndex::new(&dense_influence, &tiles);
    assert!(!index.cells.is_empty());
    assert!(!index.large_nodes.is_empty());

    // Reference BTreeMap calculation (exact pre-PR logic) for bit-exact parity check.
    let mut ref_rects: BTreeMap<&str, Rect> = compiled
        .nodes
        .iter()
        .map(|(id, node)| (id.as_str(), node.rect))
        .collect();
    for node in compiled.nodes.values() {
        if let Some(mask) = &node.mask_id
            && let Some(consumer) = ref_rects.get_mut(mask.as_str())
        {
            *consumer = consumer.union(node.rect);
        }
    }
    let ref_samplers: Vec<(&str, Rect)> = compiled
        .nodes
        .iter()
        .filter(|(_, n)| futureox_design_kernel::scene::selected_backdrop(&n.effects).is_some())
        .map(|(id, n)| (id.as_str(), capture_rect(n)))
        .collect();
    assert_eq!(
        ref_samplers.len(),
        2,
        "expected both backdrop blur samplers"
    );
    for (id, node) in &compiled.nodes {
        for (sampler_id, capture) in &ref_samplers {
            if *sampler_id != id.as_str()
                && !node.rect.intersect(*capture).empty()
                && let Some(rect) = ref_rects.get_mut(id.as_str())
                && let Some(sampler) = compiled.nodes.get(*sampler_id)
            {
                *rect = rect.union(sampler.rect);
            }
        }
    }
    assert_eq!(
        dense_influence,
        ref_rects
            .iter()
            .map(|(&id, &r)| (id, r))
            .collect::<Vec<_>>()
    );
    let ref_keys: BTreeMap<&str, Key> = compiled
        .nodes
        .iter()
        .map(|(id, node)| (id.as_str(), node_key(&compiled, node).unwrap()))
        .collect();
    for tile in &tiles {
        let fast = tile_key(&global, &index, &dense_keys, *tile);
        let mut hasher = Sha256::new();
        hasher.update(b"tile-v1");
        hasher.update(global);
        hasher.update(tile.col.to_le_bytes());
        hasher.update(tile.row.to_le_bytes());
        hasher.update(tile.rect.w.to_le_bytes());
        hasher.update(tile.rect.h.to_le_bytes());
        for (id, rect) in &ref_rects {
            if !rect.intersect(tile.rect).empty() {
                hasher.update(id.as_bytes());
                hasher.update(ref_keys[id]);
            }
        }
        let expected: Key = hasher.finalize().into();
        assert_eq!(
            fast, expected,
            "tile ({}, {}) SHA-256 mismatch",
            tile.col, tile.row
        );
    }
}

fn scene() -> GpuScene {
    let mut engine = Engine::new();
    engine
        .load_document(&json!({
            "schemaVersion": 1, "id": "cache-test", "name": "cache-test",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["a", "b"]}],
            "nodes": {
                "a": {"id": "a", "kind": "rectangle", "width": 8, "height": 8,
                    "fills": [{"kind": "solid", "color": "#ff0000"}]},
                "b": {"id": "b", "kind": "rectangle", "width": 8, "height": 8,
                    "fills": [{"kind": "solid", "color": "#0000ff"}]}
            }
        }).to_string())
        .unwrap();
    let options = serde_json::from_value(json!({
        "pageId": "p", "width": 16, "height": 16,
        "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": "figmaSubpixel"
    }))
    .unwrap();
    engine.compile_gpu(&options).unwrap()
}

#[test]
fn readback_groups_bound_the_staging_buffer() {
    let side = TILE_SIZE as u32;
    let dirty: Vec<(Tile, Key)> = (0..40)
        .map(|index| {
            (
                Tile {
                    col: index % 8,
                    row: index / 8,
                    rect: Rect::new(0, 0, side, side),
                },
                [0u8; 32],
            )
        })
        .collect();
    // One 512x512 RGBA tile is 1 MiB, so the 32 MiB batch holds 32 of them.
    let groups = readback_groups(&dirty, 4).unwrap();
    assert_eq!(groups, vec![0..32, 32..40]);
    assert_eq!(groups.iter().map(|g| g.len()).sum::<usize>(), dirty.len());
    // Every tile is served exactly once, in order: the group split never
    // reorders or drops a readback.
    assert_eq!(
        groups.iter().flat_map(|g| g.clone()).collect::<Vec<_>>(),
        (0..dirty.len()).collect::<Vec<_>>()
    );
    // Small edge tiles all fit one group, and an empty run needs none.
    let edges: Vec<(Tile, Key)> = vec![
        (
            Tile {
                col: 0,
                row: 0,
                rect: Rect::new(0, 0, 3, 7),
            },
            [1u8; 32],
        ),
        (
            Tile {
                col: 1,
                row: 0,
                rect: Rect::new(3, 0, 1, 1),
            },
            [2u8; 32],
        ),
    ];
    assert_eq!(readback_groups(&edges, 16).unwrap(), vec![0..2]);
    assert!(readback_groups(&[], 4).unwrap().is_empty());
}

#[test]
fn cold_partition_requires_an_oversized_analytic_sdr_curve_buffer() {
    let mut scene = scene();
    scene.float_compositing = true;
    scene.integrated_blur = false;
    scene.coherent_samples = false;
    scene.backdrop_samples = false;
    scene.curves.resize(MAX_SCENE_CURVE_WORDS, 0.);
    assert!(!needs_partitioned_crops(&scene, RasterProfile::Analytic));
    scene.curves.extend([0.; 4]);
    assert!(needs_partitioned_crops(&scene, RasterProfile::Analytic));
    assert!(!needs_partitioned_crops(
        &scene,
        RasterProfile::FigmaSubpixel
    ));
    scene.float_compositing = false;
    assert!(!needs_partitioned_crops(&scene, RasterProfile::Analytic));
    scene.float_compositing = true;
    scene.color_management = Some(Default::default());
    assert!(!needs_partitioned_crops(&scene, RasterProfile::Analytic));
}

#[test]
fn partition_crop_walks_touched_backdrops_back_to_front() {
    let frame = Rect::new(0, 0, 256, 64);
    let output = Rect::new(54, 10, 10, 10);
    let reads = [
        BackdropRead {
            capture: Rect::new(8, 6, 36, 28),
            reach: 20,
        },
        BackdropRead {
            capture: Rect::new(30, 6, 72, 28),
            reach: 16,
        },
        BackdropRead {
            capture: Rect::new(152, 0, 80, 64),
            reach: 30,
        },
    ];
    // The second backdrop reaches into the first. The unrelated third
    // capture leaves the crop unchanged.
    assert_eq!(
        required_partition_crop(output, frame, &reads),
        Rect::new(18, 6, 62, 28)
    );
}

#[test]
fn partition_guard_allows_shadows_on_pointwise_children() {
    let mut scene = scene();
    scene.roots.retain(|id| id == "a");
    let parent = scene.nodes.get_mut("a").unwrap();
    parent.children.push("b".into());
    parent.effects.push(
        serde_json::from_value(json!({"kind": "shadow", "radius": 15, "color": "#000000"}))
            .unwrap(),
    );
    assert!(partition_backdrop_reads(&scene).is_ok());

    scene.nodes.get_mut("b").unwrap().effects.push(
        serde_json::from_value(json!({"kind": "gaussian-blur", "radius": 4, "color": "#000000"}))
            .unwrap(),
    );
    assert_eq!(
        partition_backdrop_reads(&scene).err().as_deref(),
        Some(SCENE_WORK_BUDGET_ERROR),
    );
}

#[test]
fn global_key_tracks_root_painter_order() {
    let mut scene = scene();
    let before = global_key(&scene).unwrap();
    // Change only order: no incidental curve-buffer repacking can hide
    // an omitted painter-order dependency in this regression.
    scene.roots.swap(0, 1);
    assert_ne!(before, global_key(&scene).unwrap());
}

#[test]
fn global_key_tracks_checkerboard_presence_and_size() {
    let mut scene = scene();
    scene.checkerboard = false;
    let plain = global_key(&scene).unwrap();
    scene.checkerboard = true;
    let checkerboard = global_key(&scene).unwrap();
    assert_ne!(plain, checkerboard);
    scene.checkerboard_size += 1;
    assert_ne!(checkerboard, global_key(&scene).unwrap());
}

#[test]
fn curve_slice_uses_vec4_addresses_and_checks_bounds() {
    let mut scene = scene();
    scene.curves = (0..20).map(|i| i as f32).collect();
    assert_eq!(curve_slice(&scene, 1, 2), &scene.curves[4..12]);
    assert!(curve_slice(&scene, 4, 2).is_empty());
    assert!(curve_slice(&scene, u32::MAX, u32::MAX).is_empty());
}

#[test]
fn legacy_analytic_hash_includes_all_four_vec4s_per_segment() {
    let mut scene = scene();
    scene.curves = (0..20).map(|i| i as f32).collect();
    let node = scene.nodes.get_mut("a").unwrap();
    node.fill.area = None;
    node.fill.analytic = Some(futureox_design_kernel::gpu::AnalyticPath {
        first: 1,
        count: 1,
        bands: None,
    });
    let expected: Vec<u8> = scene.curves[4..20]
        .iter()
        .flat_map(|value| value.to_bits().to_le_bytes())
        .collect();
    assert_eq!(curves_bits(&scene, &scene.nodes["a"]), expected);
}

#[test]
fn managed_all_hit_frame_preserves_cached_linear_values() {
    let mut cache = TileCache::new();
    let values = vec![2., -0.25, 0.5, 1.];
    cache.entries.insert(
        (0, 0),
        CachedTile {
            key: [0; 32],
            rgba: vec![255, 0, 128, 255],
            linear: Some(values.clone()),
        },
    );
    let (rgba, linear) = cache.assemble(&tiles_for(1, 1), 1, 1, &HashMap::new(), true);
    assert_eq!(rgba, [255, 0, 128, 255]);
    assert_eq!(linear, Some(values));
}

#[test]
fn unmanaged_all_hit_frame_does_not_invent_linear_output() {
    let mut cache = TileCache::new();
    cache.entries.insert(
        (0, 0),
        CachedTile {
            key: [0; 32],
            rgba: vec![1, 2, 3, 4],
            linear: None,
        },
    );
    let (rgba, linear) = cache.assemble(&tiles_for(1, 1), 1, 1, &HashMap::new(), false);
    assert_eq!(rgba, [1, 2, 3, 4]);
    assert!(linear.is_none());
}

fn desktop_document() -> String {
    json!({
        "schemaVersion": 1, "id": "desktop-serve", "name": "desktop-serve",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["a"]}],
        "nodes": {
            "a": {"id": "a", "kind": "rectangle", "width": 8, "height": 8,
                "fills": [{"kind": "solid", "color": "#ff0000"}]}
        }
    })
    .to_string()
}

fn desktop_options(width: u32, height: u32) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": "p", "width": width, "height": height,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}, "rasterProfile": "analytic"
    }))
    .unwrap()
}

fn presented(width: u32, height: u32, seed: u8) -> RenderedFrame {
    let pixels = width as usize * height as usize;
    RenderedFrame {
        width,
        height,
        rgba: (0..pixels * 4)
            .map(|i| seed.wrapping_add((i % 251) as u8))
            .collect(),
        linear: None,
        draw_calls: 40,
        submissions: 4,
        peak_texture_bytes: 128,
        render_ms: 3.0,
        encode_ms: 2.0,
        readback_ms: 0.5,
    }
}

fn prepare_reuses(engine: &Engine) -> u64 {
    engine.gpu_compile_cache_stats()["prepareReuses"]
        .as_u64()
        .unwrap()
}

#[test]
fn desktop_serve_replays_identical_prepared_frames_without_compiling() {
    let mut engine = Engine::new();
    engine.load_document(&desktop_document()).unwrap();
    let options = desktop_options(600, 600);
    let mut cache = TileCache::new();
    let pattern = presented(600, 600, 9);
    let mut misses = 0;
    let mut reuses_after_compile = None;
    for _ in 0..4 {
        match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
            DesktopPrepare::Replay(frame) => {
                assert_eq!(frame.draw_calls, 0);
                assert_eq!(frame.submissions, 0);
                assert_eq!(frame.rgba, pattern.rgba);
                assert!(frame.linear.is_none());
                assert_eq!(cache.stats.scene_compiles, 0);
                assert_eq!(cache.stats.scene_reuses, 1);
                assert_eq!(cache.stats.tiles_rendered, 0);
                assert!(cache.stats.tiles_cached > 1);
                assert_eq!(prepare_reuses(&engine), reuses_after_compile.unwrap());
            }
            DesktopPrepare::Miss { scene, admission } => {
                misses += 1;
                assert_eq!(admission, DesktopAdmission::Present);
                assert!(scene.presentation.is_none() && scene.resolve.is_none());
                cache.finish_desktop_draw(&engine, &options, admission, &pattern);
                assert_eq!(cache.stats.scene_compiles, 1);
                assert_eq!(cache.stats.scene_reuses, 0);
                reuses_after_compile = Some(prepare_reuses(&engine));
            }
        }
    }
    assert_eq!(misses, 1);
    let mut broken = presented(600, 600, 9);
    broken.rgba.pop();
    cache.finish_desktop_draw(&engine, &options, DesktopAdmission::Present, &broken);
    match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
        DesktopPrepare::Replay(frame) => assert_eq!(frame.rgba, pattern.rgba),
        DesktopPrepare::Miss { .. } => panic!("a short buffer replaced the retained frame"),
    }
}

#[test]
fn desktop_serve_keeps_linear_bytes_on_replay() {
    let mut engine = Engine::new();
    engine.load_document(&desktop_document()).unwrap();
    let options = desktop_options(16, 16);
    let mut cache = TileCache::new();
    let mut pattern = presented(16, 16, 4);
    pattern.linear = Some((0..16 * 16 * 4).map(|i| i as f32 * 0.25).collect());
    match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
        DesktopPrepare::Miss { admission, .. } => {
            cache.finish_desktop_draw(&engine, &options, admission, &pattern);
        }
        DesktopPrepare::Replay(_) => panic!("cold frame"),
    }
    match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
        DesktopPrepare::Replay(frame) => {
            assert_eq!(frame.rgba, pattern.rgba);
            assert_eq!(frame.linear, pattern.linear);
            assert_eq!(frame.draw_calls, 0);
        }
        DesktopPrepare::Miss { .. } => panic!("linear frame was not retained"),
    }
}

#[test]
fn desktop_serve_does_not_cache_a_resampled_crop() {
    let mut engine = Engine::new();
    engine.load_document(&desktop_document()).unwrap();
    let direct = desktop_options(64, 48);
    let mut cache = TileCache::new();
    let direct_pixels = presented(64, 48, 3);
    match cache.prepare_desktop_draw(&mut engine, &direct).unwrap() {
        DesktopPrepare::Miss { admission, .. } => {
            assert_eq!(admission, DesktopAdmission::Present);
            cache.finish_desktop_draw(&engine, &direct, admission, &direct_pixels);
        }
        DesktopPrepare::Replay(_) => panic!("cold frame"),
    }
    let mut preview = direct.clone();
    preview.pixel_preview = Some(2);
    match cache.prepare_desktop_draw(&mut engine, &preview).unwrap() {
        DesktopPrepare::Miss { scene, admission } => {
            assert!(scene.presentation.is_some());
            assert_eq!(admission, DesktopAdmission::Reject);
            cache.finish_desktop_draw(
                &engine,
                &preview,
                admission,
                &presented(preview.width, preview.height, 8),
            );
        }
        DesktopPrepare::Replay(_) => panic!("resampled crop entered the direct cache"),
    }
    let reuses = prepare_reuses(&engine);
    match cache.prepare_desktop_draw(&mut engine, &direct).unwrap() {
        DesktopPrepare::Replay(frame) => {
            assert_eq!(frame.rgba, direct_pixels.rgba);
            assert_eq!(frame.draw_calls, 0);
            assert_eq!(prepare_reuses(&engine), reuses);
        }
        DesktopPrepare::Miss { .. } => panic!("rejected preview dropped the direct frame"),
    }

    let mut export = desktop_options(32, 32);
    export.raster_profile = serde_json::from_value(json!("figma")).unwrap();
    match cache.prepare_desktop_draw(&mut engine, &export).unwrap() {
        DesktopPrepare::Miss { scene, admission } => {
            assert!(scene.resolve.is_some());
            assert_eq!(admission, DesktopAdmission::Reject);
        }
        DesktopPrepare::Replay(_) => panic!("export resolve entered the direct cache"),
    }
}

#[test]
fn desktop_pan_source_requires_a_direct_admission_with_a_budget() {
    let mut engine = Engine::new();
    engine.load_document(&desktop_document()).unwrap();
    let options = desktop_options(64, 48);
    // Layout must be resolved before a scene lineage exists.
    engine.compile_gpu(&options).unwrap();
    let mut cache = TileCache::new();
    let frame = presented(64, 48, 7);
    cache.remember_desktop_pan(
        &engine,
        &options,
        DesktopAdmission::Present,
        &frame,
        Some((1200, 12)),
    );
    let saved = cache
        .pan_frame
        .as_ref()
        .expect("present admitted a pan source");
    assert_eq!(saved.budget, Some((1200, 12)));
    assert_eq!(saved.rgba, frame.rgba);
    // A partitioned frame rebuilds tile bytes and must never seed the pan
    // lane, and a rejected crop is not a direct viewport either. A
    // colour-managed frame records no budget and is not a pan source.
    for (admission, budget) in [
        (DesktopAdmission::Partition, Some((3_000_000, 10))),
        (DesktopAdmission::Reject, Some((0, 0))),
        (DesktopAdmission::Present, None),
    ] {
        cache.remember_desktop_pan(&engine, &options, admission, &frame, budget);
        assert!(
            cache.pan_frame.is_none(),
            "{admission:?} {budget:?} became a pan source"
        );
        cache.remember_desktop_pan(
            &engine,
            &options,
            DesktopAdmission::Present,
            &frame,
            Some((0, 0)),
        );
        assert!(cache.pan_frame.is_some());
    }
}

#[test]
fn desktop_serve_misses_when_the_camera_or_document_changes() {
    let mut engine = Engine::new();
    engine.load_document(&desktop_document()).unwrap();
    let options = desktop_options(32, 24);
    let mut cache = TileCache::new();
    let first = presented(32, 24, 5);
    match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
        DesktopPrepare::Miss { admission, .. } => {
            cache.finish_desktop_draw(&engine, &options, admission, &first);
        }
        DesktopPrepare::Replay(_) => panic!("cold frame"),
    }
    let mut shifted = options.clone();
    shifted.view.x = 12.5;
    let second = presented(32, 24, 6);
    match cache.prepare_desktop_draw(&mut engine, &shifted).unwrap() {
        DesktopPrepare::Miss { admission, .. } => {
            assert_eq!(admission, DesktopAdmission::Present);
            cache.finish_desktop_draw(&engine, &shifted, admission, &second);
        }
        DesktopPrepare::Replay(_) => panic!("camera change replayed the previous viewport"),
    }
    match cache.prepare_desktop_draw(&mut engine, &shifted).unwrap() {
        DesktopPrepare::Replay(frame) => assert_eq!(frame.rgba, second.rgba),
        DesktopPrepare::Miss { .. } => panic!("shifted frame was not retained"),
    }
    match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
        DesktopPrepare::Miss { .. } => {}
        DesktopPrepare::Replay(_) => panic!("one retained frame served a different camera"),
    }

    engine.load_document(&desktop_document()).unwrap();
    cache.clear();
    assert!(matches!(
        cache.prepare_desktop_draw(&mut engine, &options).unwrap(),
        DesktopPrepare::Miss { .. }
    ));
}

#[test]
fn desktop_serve_does_not_retain_a_frame_without_lineage() {
    let mut engine = Engine::new();
    engine.load_document(&desktop_document()).unwrap();
    assert!(engine.gpu_scene_lineage().is_none());
    let options = desktop_options(16, 16);
    let mut cache = TileCache::new();
    cache.finish_desktop_draw(
        &engine,
        &options,
        DesktopAdmission::Present,
        &presented(16, 16, 1),
    );
    match cache.prepare_desktop_draw(&mut engine, &options).unwrap() {
        DesktopPrepare::Replay(_) => panic!("dirty layout was retained"),
        DesktopPrepare::Miss { admission, .. } => {
            assert_eq!(admission, DesktopAdmission::Present);
        }
    }

    let doc: serde_json::Value = serde_json::from_str(&desktop_document()).unwrap();
    let node: futureox_design_kernel::scene::Node =
        serde_json::from_value(doc["nodes"]["a"].clone()).unwrap();
    let pose = futureox_design_kernel::animation::Pose::from(&node);
    let mut animated = doc;
    animated["animations"] = json!([{
        "id": "clip", "name": "clip", "pageId": "p", "durationMs": 100,
        "tracks": [{"nodeId": "a", "keyframes": [{"timeMs": 0, "value": pose}]}]
    }]);
    engine.load_document(&animated.to_string()).unwrap();
    let mut animated_cache = TileCache::new();
    let frame = presented(16, 16, 2);
    match animated_cache
        .prepare_desktop_draw(&mut engine, &options)
        .unwrap()
    {
        DesktopPrepare::Miss { admission, .. } => {
            assert!(engine.gpu_scene_lineage().is_none());
            animated_cache.finish_desktop_draw(&engine, &options, admission, &frame);
        }
        DesktopPrepare::Replay(_) => panic!("animated cold frame"),
    }
    match animated_cache
        .prepare_desktop_draw(&mut engine, &options)
        .unwrap()
    {
        DesktopPrepare::Miss { .. } => {}
        DesktopPrepare::Replay(_) => panic!("animated frame was retained"),
    }
}

#[test]
fn resampled_oversized_scene_is_rejected_before_partition() {
    let mut scene = scene();
    scene.float_compositing = true;
    scene.integrated_blur = false;
    scene.coherent_samples = false;
    scene.backdrop_samples = false;
    scene.curves.resize(MAX_SCENE_CURVE_WORDS + 4, 0.);
    let options = desktop_options(16, 16);
    let cache = TileCache::new();
    assert_eq!(
        cache.admit_desktop(&options, &scene),
        DesktopAdmission::Partition
    );
    scene.presentation = Some(futureox_design_kernel::preview::Presentation {
        width: 16,
        height: 16,
        offset_x: 0.,
        offset_y: 0.,
        scale: 0.5,
        software_color_coverage: false,
    });
    assert_eq!(
        cache.admit_desktop(&options, &scene),
        DesktopAdmission::Reject
    );
}

fn assert_cached_keys_match_node_key(cache: &mut TileCache, scene: &GpuScene) {
    let keys = cache.node_keys(scene).unwrap();
    for (id, node) in &scene.nodes {
        assert_eq!(keys[id.as_str()], node_key(scene, node).unwrap(), "{id}");
    }
}

fn witness_bytes(scene: &GpuScene, id: &str) -> Vec<u8> {
    let mut out = Vec::new();
    write_exact_witness(&mut out, scene, &scene.nodes[id]).unwrap();
    out
}

fn assert_json_change_moves_witness(change: fn(&mut GpuNode)) {
    let mut sample = scene();
    let before_json = serde_json::to_string(&sample.nodes["a"]).unwrap();
    let before = witness_bytes(&sample, "a");
    change(sample.nodes.get_mut("a").unwrap());
    assert_ne!(
        before_json,
        serde_json::to_string(&sample.nodes["a"]).unwrap()
    );
    assert_ne!(before, witness_bytes(&sample, "a"));
}

#[test]
fn json_change_moves_the_exact_witness() {
    assert_json_change_moves_witness(|node| node.opacity = -0.0);
    assert_json_change_moves_witness(|node| {
        node.opacity = f64::from_bits(1.0_f64.to_bits() + 1);
    });
    assert_json_change_moves_witness(|node| node.rect = Rect::new(1, 2, 3, 4));
    assert_json_change_moves_witness(|node| node.matrix.0[4] = -0.0);
    assert_json_change_moves_witness(|node| node.opaque_coverage = !node.opaque_coverage);
    assert_json_change_moves_witness(|node| node.backdrop_box[2] += 1.0);
    assert_json_change_moves_witness(|node| node.mask = !node.mask);
    assert_json_change_moves_witness(|node| node.blend = "multiply".into());
    assert_json_change_moves_witness(|node| node.children.push("b".into()));
    assert_json_change_moves_witness(|node| node.fills.push(node.fills[0].clone()));
    assert_json_change_moves_witness(|node| {
        node.shadow_paint_alpha = Some(f32::from_bits(0.1_f32.to_bits() + 1));
    });
}

#[test]
fn curve_word_change_moves_the_witness_when_json_does_not() {
    let mut scene = scene();
    scene.curves = (0..20).map(|index| index as f32).collect();
    scene.nodes.get_mut("a").unwrap().fill.area = Some(futureox_design_kernel::gpu::AreaPath {
        first: 0,
        count: 2,
        fingerprint: None,
    });
    let json = serde_json::to_string(&scene.nodes["a"]).unwrap();
    let before = witness_bytes(&scene, "a");
    scene.curves[1] = f32::from_bits(scene.curves[1].to_bits() ^ 1);
    assert_eq!(json, serde_json::to_string(&scene.nodes["a"]).unwrap());
    assert_ne!(before, witness_bytes(&scene, "a"));
}

#[test]
fn reused_exact_key_requires_the_stored_witness_bytes() {
    let scene = scene();
    let mut cache = TileCache::new();
    assert_cached_keys_match_node_key(&mut cache, &scene);
    let stored = witness_bytes(&scene, "a");
    cache.fingerprints.get_mut("a").unwrap().key = [0xAB; 32];
    let reused = cache.node_keys(&scene).unwrap()["a"];
    assert_eq!(
        reused, [0xAB; 32],
        "equal witness bytes must reuse the stored key"
    );
    assert_eq!(cache.fingerprints["a"].witness, stored);

    cache.fingerprints.get_mut("a").unwrap().witness[10] ^= 0xFF;
    cache.fingerprints.get_mut("a").unwrap().key = [0xAB; 32];
    let recomputed = cache.node_keys(&scene).unwrap()["a"];
    assert_eq!(recomputed, node_key(&scene, &scene.nodes["a"]).unwrap());
    assert_ne!(recomputed, [0xAB; 32]);
    assert_eq!(cache.fingerprints["a"].witness, stored);
}

#[test]
fn incremental_fingerprints_follow_edits_and_curve_words() {
    let original = scene();
    let mut cache = TileCache::new();
    let before = cache.node_keys(&original).unwrap()["a"];
    assert_eq!(before, node_key(&original, &original.nodes["a"]).unwrap());

    let mut edited = scene();
    edited.nodes.get_mut("a").unwrap().opacity = 0.5;
    edited.nodes.get_mut("b").unwrap().rect = Rect::new(1, 2, 3, 4);
    let after = cache.node_keys(&edited).unwrap();
    assert_eq!(after["a"], node_key(&edited, &edited.nodes["a"]).unwrap());
    assert_eq!(after["b"], node_key(&edited, &edited.nodes["b"]).unwrap());
    assert_ne!(after["a"], before);

    let restored = cache.node_keys(&original).unwrap();
    assert_eq!(restored["a"], before);
    assert_eq!(
        restored["b"],
        node_key(&original, &original.nodes["b"]).unwrap()
    );

    let mut curves = scene();
    curves.curves = (0..20).map(|index| index as f32).collect();
    curves.nodes.get_mut("a").unwrap().fill.area = Some(futureox_design_kernel::gpu::AreaPath {
        first: 0,
        count: 2,
        fingerprint: None,
    });
    let curve_before = cache.node_keys(&curves).unwrap()["a"];
    assert_eq!(curve_before, node_key(&curves, &curves.nodes["a"]).unwrap());
    cache.fingerprints.get_mut("a").unwrap().key = [0xCD; 32];
    curves.curves[1] = 99.0;
    let curve_after = cache.node_keys(&curves).unwrap()["a"];
    assert_eq!(curve_after, node_key(&curves, &curves.nodes["a"]).unwrap());
    assert_ne!(curve_after, [0xCD; 32]);
    assert_ne!(curve_before, curve_after);
}

#[test]
fn signed_zero_does_not_reuse_the_positive_zero_key() {
    let mut scene = scene();
    scene.nodes.get_mut("a").unwrap().opacity = 0.0;
    let mut cache = TileCache::new();
    let positive = cache.node_keys(&scene).unwrap()["a"];
    assert_eq!(positive, node_key(&scene, &scene.nodes["a"]).unwrap());
    cache.fingerprints.get_mut("a").unwrap().key = [7; 32];
    scene.nodes.get_mut("a").unwrap().opacity = -0.0;
    let negative = cache.node_keys(&scene).unwrap()["a"];
    assert_eq!(negative, node_key(&scene, &scene.nodes["a"]).unwrap());
    assert_ne!(negative, positive);
    assert_ne!(negative, [7; 32]);
}

#[test]
fn removed_nodes_and_over_budget_witnesses_drop_their_keys() {
    let mut sample = scene();
    let mut cache = TileCache::new();
    cache.node_keys(&sample).unwrap();
    assert!(cache.fingerprints.contains_key("b"));
    sample.nodes.remove("b");
    cache.node_keys(&sample).unwrap();
    assert!(!cache.fingerprints.contains_key("b"));

    let mut sample = scene();
    cache.node_keys(&sample).unwrap();
    cache.fingerprint_bytes = MAX_FINGERPRINT_BYTES;
    cache.fingerprints.get_mut("a").unwrap().charge = 0;
    cache.fingerprints.get_mut("a").unwrap().key = [9; 32];
    sample.nodes.get_mut("a").unwrap().opacity = 0.33;
    let key = cache.node_keys(&sample).unwrap()["a"];
    assert_eq!(key, node_key(&sample, &sample.nodes["a"]).unwrap());
    assert_ne!(key, [9; 32]);
    assert!(!cache.fingerprints.contains_key("a"));
}

#[test]
fn many_nodes_reuse_unchanged_witnesses_and_recompute_the_edit() {
    let count = 64;
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    for index in 0..count {
        let id = index.to_string();
        nodes.insert(
            id.clone(),
            json!({
                "id": id, "kind": "rectangle",
                "width": 12, "height": 10,
                "transform": [1, 0, 0, 1, (index % 16) as f64 * 20.0, (index / 16) as f64 * 16.0],
                "fills": [{"kind": "solid", "color": "#4477dd"}],
            }),
        );
        children.push(id);
    }
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({
                "schemaVersion": 1, "id": "wide", "name": "wide",
                "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": children}],
                "nodes": nodes,
            })
            .to_string(),
        )
        .unwrap();
    let options = serde_json::from_value(json!({
        "pageId": "p", "width": 512, "height": 512,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}, "rasterProfile": "figmaSubpixel"
    }))
    .unwrap();
    let mut compiled = engine.compile_gpu(&options).unwrap();
    assert!(compiled.nodes.len() >= 2, "viewport dropped the grid");
    let mut cache = TileCache::new();
    assert_cached_keys_match_node_key(&mut cache, &compiled);
    let untouched = compiled.nodes.keys().next_back().unwrap().clone();
    let edited = compiled.nodes.keys().next().unwrap().clone();
    cache.fingerprints.get_mut(&untouched).unwrap().key = [0x11; 32];
    cache.fingerprints.get_mut(&edited).unwrap().key = [0x22; 32];
    compiled.nodes.get_mut(&edited).unwrap().opacity = 0.25;
    let keys = cache.node_keys(&compiled).unwrap();
    assert_eq!(keys[untouched.as_str()], [0x11; 32]);
    assert_eq!(
        keys[edited.as_str()],
        node_key(&compiled, &compiled.nodes[&edited]).unwrap()
    );
    assert_ne!(keys[edited.as_str()], [0x22; 32]);
}

#[test]
#[ignore = "local release timing; not a correctness gate"]
fn time_exact_witness_reuse_against_full_node_key() {
    let count = 500;
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    for index in 0..count {
        let id = index.to_string();
        nodes.insert(
            id.clone(),
            json!({
                "id": id, "kind": "rectangle",
                "width": 18, "height": 14,
                "transform": [1, 0, 0, 1, (index % 25) as f64 * 28.0 + 8.0, (index / 25) as f64 * 22.0 + 8.0],
                "fills": [{"kind": "solid", "color": "#4477dd", "opacity": 1}],
            }),
        );
        children.push(id);
    }
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({
                "schemaVersion": 1, "id": "time", "name": "time",
                "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": children}],
                "nodes": nodes,
            })
            .to_string(),
        )
        .unwrap();
    let options = serde_json::from_value(json!({
        "pageId": "p", "width": 960, "height": 540,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}, "rasterProfile": "figmaSubpixel"
    }))
    .unwrap();
    let scene = engine.compile_gpu(&options).unwrap();
    let mut cache = TileCache::new();
    let cold_started = std::time::Instant::now();
    let cold = cache.node_keys(&scene).unwrap();
    let cold_ms = cold_started.elapsed().as_secs_f64() * 1000.0;
    for (id, node) in &scene.nodes {
        assert_eq!(cold[id.as_str()], node_key(&scene, node).unwrap());
    }
    let warm_started = std::time::Instant::now();
    let passes = 5;
    for _ in 0..passes {
        let warm = cache.node_keys(&scene).unwrap();
        assert_eq!(warm["0"], cold["0"]);
    }
    let warm_ms = warm_started.elapsed().as_secs_f64() * 1000.0 / f64::from(passes);
    let full_started = std::time::Instant::now();
    for node in scene.nodes.values() {
        node_key(&scene, node).unwrap();
    }
    let full_ms = full_started.elapsed().as_secs_f64() * 1000.0;
    let witness = cache
        .fingerprints
        .values()
        .map(|entry| entry.witness.len())
        .sum::<usize>();
    eprintln!(
        "compiled={} cold_ms={cold_ms:.3} warm_ms={warm_ms:.3} full_node_key_ms={full_ms:.3} witness_bytes={witness} entries={}",
        scene.nodes.len(),
        cache.fingerprints.len()
    );
}

#[test]
fn fingerprint_charge_rejects_a_witness_past_the_byte_budget() {
    assert!(charge_fits(0, 0, 32, 32));
    assert!(!charge_fits(0, 0, 33, 32));
    assert!(charge_fits(32, 8, 8, 32));
    assert!(!charge_fits(32, 0, 8, 32));
    assert!(fingerprint_charge(usize::MAX, 1).is_none());
}

#[test]
#[ignore = "local timing comparison; not a correctness gate"]
fn time_2d_spatial_influence_and_tile_key_vs_legacy() {
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    nodes.insert(
        "0000-canvas-bg".into(),
        json!({
            "id": "0000-canvas-bg", "kind": "rectangle",
            "width": 2560, "height": 3072,
            "transform": [1, 0, 0, 1, 0.0, 0.0],
            "fills": [{"kind": "solid", "color": "#ffffff"}]
        }),
    );
    children.push("0000-canvas-bg".to_string());
    for i in 0..2000usize {
        let id = format!("node-{i:04}");
        nodes.insert(
            id.clone(),
            json!({
                "id": id, "kind": "rectangle",
                "width": 44, "height": 32,
                "transform": [1, 0, 0, 1, (i % 40) as f64 * 62.0 + 8.0, (i / 40) as f64 * 58.0 + 8.0],
                "fills": [{"kind": "solid", "color": "#3366cc"}]
            }),
        );
        children.push(id);
    }
    for s in 0..8usize {
        let id = format!("glass-{s}");
        nodes.insert(
            id.clone(),
            json!({
                "id": id, "kind": "rectangle",
                "width": 160, "height": 120,
                "transform": [1, 0, 0, 1, (s % 4) as f64 * 620.0 + 40.0, (s / 4) as f64 * 1400.0 + 40.0],
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.2}],
                "effects": [{"kind": "background-blur", "radius": 12.0, "color": "#000000", "visible": true}]
            }),
        );
        children.push(id);
    }
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({
                "schemaVersion": 2, "id": "spatial-bench", "name": "spatial-bench",
                "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": children}],
                "nodes": nodes
            })
            .to_string(),
        )
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 2560, "height": 3072,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}, "rasterProfile": "figmaSubpixel"
    }))
    .unwrap();
    let compiled = engine.compile_gpu(&options).unwrap();
    let tiles = tiles_for(options.width, options.height);
    let global = global_key(&compiled).unwrap();
    let mut cache = TileCache::new();
    let dense_keys = cache.node_keys_dense(&compiled).unwrap();
    let legacy_keys: BTreeMap<&str, Key> = compiled
        .nodes
        .keys()
        .zip(dense_keys.iter().copied())
        .map(|(id, k)| (id.as_str(), k))
        .collect();

    // Exact pre-PR legacy 1D-column + BTreeMap path for A/B timing comparison.
    let run_legacy = || -> Vec<Key> {
        let mut rects: BTreeMap<&str, Rect> = compiled
            .nodes
            .iter()
            .map(|(id, node)| (id.as_str(), node.rect))
            .collect();
        for node in compiled.nodes.values() {
            if let Some(mask) = &node.mask_id
                && let Some(consumer) = rects.get_mut(mask.as_str())
            {
                *consumer = consumer.union(node.rect);
            }
        }
        let samplers: Vec<(&str, Rect)> = compiled
            .nodes
            .iter()
            .filter(|(_, n)| futureox_design_kernel::scene::selected_backdrop(&n.effects).is_some())
            .map(|(id, n)| (id.as_str(), capture_rect(n)))
            .collect();
        if !samplers.is_empty() {
            for (id, node) in &compiled.nodes {
                for (sampler_id, capture) in &samplers {
                    if *sampler_id != id.as_str()
                        && !node.rect.intersect(*capture).empty()
                        && let Some(rect) = rects.get_mut(id.as_str())
                        && let Some(sampler) = compiled.nodes.get(*sampler_id)
                    {
                        *rect = rect.union(sampler.rect);
                    }
                }
            }
        }
        let side = i64::from(TILE_SIZE as i32);
        let first_col = tiles.iter().map(|t| i64::from(t.col)).min().unwrap();
        let last_col = tiles.iter().map(|t| i64::from(t.col)).max().unwrap();
        let mut cols = vec![Vec::new(); (last_col - first_col + 1) as usize];
        for (&id, &rect) in &rects {
            if rect.empty() {
                continue;
            }
            let l = i64::from(rect.x).div_euclid(side).max(first_col);
            let r = (i64::from(rect.x) + i64::from(rect.w) - 1)
                .div_euclid(side)
                .min(last_col);
            for c in l..=r {
                cols[(c - first_col) as usize].push((id, rect));
            }
        }
        tiles
            .iter()
            .map(|tile| {
                let mut hasher = Sha256::new();
                hasher.update(b"tile-v1");
                hasher.update(global);
                hasher.update(tile.col.to_le_bytes());
                hasher.update(tile.row.to_le_bytes());
                hasher.update(tile.rect.w.to_le_bytes());
                hasher.update(tile.rect.h.to_le_bytes());
                let bucket = &cols[(i64::from(tile.col) - first_col) as usize];
                let ids: Vec<&str> = bucket
                    .iter()
                    .filter(|(_, r)| !r.intersect(tile.rect).empty())
                    .map(|(id, _)| *id)
                    .collect();
                for id in ids {
                    hasher.update(id.as_bytes());
                    if let Some(key) = legacy_keys.get(id) {
                        hasher.update(key);
                    }
                }
                hasher.finalize().into()
            })
            .collect()
    };

    let run_fast = || -> Vec<Key> {
        let influence = influence_rects(&compiled);
        let index = InfluenceIndex::new(&influence, &tiles);
        tiles
            .iter()
            .map(|tile| tile_key(&global, &index, &dense_keys, *tile))
            .collect()
    };

    assert_eq!(run_legacy(), run_fast(), "bit-exact parity required");
    let (mut base_ms, mut cand_ms) = (Vec::new(), Vec::new());
    for round in 0..15 {
        if round % 2 == 0 {
            let t0 = Instant::now();
            std::hint::black_box(run_legacy());
            base_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
            let t1 = Instant::now();
            std::hint::black_box(run_fast());
            cand_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
        } else {
            let t1 = Instant::now();
            std::hint::black_box(run_fast());
            cand_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
            let t0 = Instant::now();
            std::hint::black_box(run_legacy());
            base_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        }
    }
    base_ms.sort_by(f64::total_cmp);
    cand_ms.sort_by(f64::total_cmp);
    let bm = base_ms[7];
    let cm = cand_ms[7];
    eprintln!(
        "spatial_2d_2000nodes_30tiles_8backdrops: legacy_1d_btreemap={bm:.3}ms new_2d_dense={cm:.3}ms speedup={:.2}x",
        bm / cm
    );
}
