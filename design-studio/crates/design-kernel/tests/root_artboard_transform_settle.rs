//! Root-artboard transform/resize settle benchmark and cold-Engine equivalence gate.
//! Verifies that across initial, move, rotate, rotate-back, resize, move-after-resize,
//! property-edit, undo, and redo, warm incremental `Engine` produces byte-identical
//! `GpuScenePacket`s and zero-delta RGBA pixels (`max_channel_delta == 0`) compared to
//! a freshly instantiated cold `Engine`.

use futureox_design_kernel::{
    Engine, RenderOptions,
    editing::DocumentPatch,
    math::{Point, Rect, Transform},
    scene::Document,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path, time::Instant};

fn rotate_around_center(base: Transform, width: f64, height: f64, angle: f64) -> Transform {
    let cx = base.0[0] * (width * 0.5) + base.0[2] * (height * 0.5) + base.0[4];
    let cy = base.0[1] * (width * 0.5) + base.0[3] * (height * 0.5) + base.0[5];
    let (s, c) = angle.sin_cos();
    let a = c * base.0[0] - s * base.0[1];
    let b = s * base.0[0] + c * base.0[1];
    let cc = c * base.0[2] - s * base.0[3];
    let d = s * base.0[2] + c * base.0[3];
    let tx = cx - (a * (width * 0.5) + cc * (height * 0.5));
    let ty = cy - (b * (width * 0.5) + d * (height * 0.5));
    Transform([a, b, cc, d, tx, ty])
}

fn max_channel_delta(a: &[u8], b: &[u8]) -> u8 {
    assert_eq!(a.len(), b.len(), "RGBA buffer length mismatch");
    a.iter()
        .zip(b.iter())
        .map(|(&x, &y)| x.abs_diff(y))
        .max()
        .unwrap_or(0)
}

fn synthetic_multi_card_document() -> Value {
    let mut nodes = serde_json::Map::new();
    let mut page_roots = Vec::new();

    // Cold sibling artboards on the same page to exercise multi-root WorldSupport & culling.
    for board_idx in 0..4 {
        let board_id = format!("cold-board-{board_idx}");
        page_roots.push(json!(board_id));
        let mut children = Vec::new();
        for card_idx in 0..8 {
            let card_id = format!("cold-{board_idx}-card-{card_idx}");
            let leaf_id = format!("cold-{board_idx}-leaf-{card_idx}");
            children.push(json!(card_id));
            nodes.insert(
                leaf_id.clone(),
                json!({
                    "id": leaf_id,
                    "kind": "rectangle",
                    "width": 120.0,
                    "height": 80.0,
                    "radii": [8.0, 8.0, 8.0, 8.0],
                    "transform": [1.0, 0.0, 0.0, 1.0, 12.0, 12.0],
                    "fills": [{"kind": "solid", "color": "#3b82f6"}],
                    "effects": [{"kind": "shadow", "visible": true, "radius": 6.0, "x": 0.0, "y": 3.0, "color": "#000000", "opacity": 0.2}]
                }),
            );
            nodes.insert(
                card_id.clone(),
                json!({
                    "id": card_id,
                    "kind": "group",
                    "width": 144.0,
                    "height": 104.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, (card_idx % 4) as f64 * 320.0 + 24.0, (card_idx / 4) as f64 * 420.0 + 24.0],
                    "children": [leaf_id]
                }),
            );
        }
        nodes.insert(
            board_id.clone(),
            json!({
                "id": board_id,
                "kind": "frame",
                "name": board_id,
                "width": 1440.0,
                "height": 1030.0,
                "clip": true,
                "transform": [1.0, 0.0, 0.0, 1.0, 4000.0 + board_idx as f64 * 1600.0, -271.0],
                "fills": [{"kind": "solid", "color": "#f8fafc"}],
                "children": children
            }),
        );
    }

    // Target root artboard with product cards, clipped frames, unclipped groups with overflow + outer shadow,
    // masked avatar group, and background-blur header bar.
    let target_id = "02_E-Commerce_Products";
    page_roots.push(json!(target_id));
    let mut target_children = Vec::new();

    // 24 product cards across the 1440x1030 board (6 cols x 4 rows)
    for idx in 0..24 {
        let col = idx % 6;
        let row = idx / 6;
        let cx = 260.0 + col as f64 * 190.0;
        let cy = 110.0 + row as f64 * 220.0;
        let card_id = format!("card-{idx}");
        let bg_id = format!("card-bg-{idx}");
        let badge_group_id = format!("card-badge-grp-{idx}");
        let badge_id = format!("card-badge-{idx}");
        let curve_id = format!("card-curve-{idx}");

        nodes.insert(
            bg_id.clone(),
            json!({
                "id": bg_id,
                "kind": "rectangle",
                "width": 170.0,
                "height": 196.0,
                "radii": [12.0, 12.0, 12.0, 12.0],
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "strokes": [{"width": 1.5, "align": "outside", "paint": {"kind": "solid", "color": "#e2e8f0"}}],
                "effects": [{"kind": "shadow", "visible": true, "radius": 10.0, "x": 0.0, "y": 4.0, "color": "#0f172a", "opacity": 0.12}]
            }),
        );
        // Unclipped child overflowing its group's nominal width/height to verify subtree bounds never clip unclipped groups!
        nodes.insert(
            badge_id.clone(),
            json!({
                "id": badge_id,
                "kind": "ellipse",
                "width": 28.0,
                "height": 28.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 152.0, -10.0],
                "fills": [{"kind": "solid", "color": "#ef4444"}],
                "strokes": [{"width": 2.0, "align": "outside", "paint": {"kind": "solid", "color": "#ffffff"}}]
            }),
        );
        nodes.insert(
            badge_group_id.clone(),
            json!({
                "id": badge_group_id,
                "kind": "group",
                "width": 16.0,
                "height": 16.0,
                "children": [badge_id]
            }),
        );
        nodes.insert(
            curve_id.clone(),
            json!({
                "id": curve_id,
                "kind": "vector",
                "width": 120.0,
                "height": 64.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 24.0, 48.0],
                "fills": [{"kind": "solid", "color": "#2563eb"}],
                "vectorGeometry": {
                    "fillRule": "nonzero",
                    "fill": [
                        {"move": [0.0, 32.0]},
                        {"cubic": [20.0, -12.0, 90.0, 76.0, 120.0, 24.0]},
                        {"line": [120.0, 64.0]},
                        {"line": [0.0, 64.0]},
                        "close"
                    ]
                }
            }),
        );
        let clip_card = idx % 3 == 0;
        nodes.insert(
            card_id.clone(),
            json!({
                "id": card_id,
                "kind": if clip_card { "frame" } else { "group" },
                "clip": clip_card,
                "width": 170.0,
                "height": 196.0,
                "transform": [1.0, 0.0, 0.0, 1.0, cx, cy],
                "children": [bg_id, curve_id, badge_group_id]
            }),
        );
        target_children.push(json!(card_id));
    }

    // Masked avatar container inside the artboard
    nodes.insert(
        "avatar-mask".into(),
        json!({
            "id": "avatar-mask",
            "kind": "ellipse",
            "width": 44.0,
            "height": 44.0,
            "mask": true,
            "maskType": "alpha",
            "fills": [{"kind": "solid", "color": "#000000"}]
        }),
    );
    nodes.insert(
        "avatar-fill".into(),
        json!({
            "id": "avatar-fill",
            "kind": "rectangle",
            "width": 60.0,
            "height": 60.0,
            "transform": [1.0, 0.0, 0.0, 1.0, -8.0, -8.0],
            "fills": [{"kind": "solid", "color": "#10b981"}]
        }),
    );
    nodes.insert(
        "avatar-group".into(),
        json!({
            "id": "avatar-group",
            "kind": "group",
            "width": 44.0,
            "height": 44.0,
            "transform": [1.0, 0.0, 0.0, 1.0, 1340.0, 20.0],
            "children": ["avatar-mask", "avatar-fill"]
        }),
    );
    target_children.push(json!("avatar-group"));

    // Frosted header bar with background-blur inside the artboard
    nodes.insert(
        "frosted-header".into(),
        json!({
            "id": "frosted-header",
            "kind": "rectangle",
            "width": 1160.0,
            "height": 72.0,
            "radii": [10.0, 10.0, 10.0, 10.0],
            "transform": [1.0, 0.0, 0.0, 1.0, 250.0, 16.0],
            "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.65}],
            "effects": [{"kind": "background-blur", "visible": true, "radius": 8.0, "color": "#000000", "opacity": 1.0}]
        }),
    );
    target_children.push(json!("frosted-header"));

    nodes.insert(
        target_id.into(),
        json!({
            "id": target_id,
            "name": target_id,
            "kind": "frame",
            "width": 1440.0,
            "height": 1030.0,
            "clip": true,
            "transform": [1.0, 0.0, 0.0, 1.0, 1617.0, -271.0],
            "fills": [{"kind": "solid", "color": "#f1f5f9"}],
            "children": target_children
        }),
    );

    json!({
        "schemaVersion": 21,
        "id": "synthetic-settle-doc",
        "name": "Synthetic Settle",
        "rasterProfile": "analytic",
        "pages": [{
            "id": "page-1",
            "name": "Page 1",
            "background": "#e5e7eb",
            "children": page_roots
        }],
        "nodes": nodes
    })
}

fn verify_settle_stages_against_cold_oracle(
    mut doc: Document,
    page_id: &str,
    target_id: &str,
    font_bytes: Option<&[u8]>,
    check_cold: bool,
    check_cpu_pixels: bool,
    print_timings: bool,
) {
    let zoom = 0.72_f64;
    let base_node = doc.nodes[target_id].clone();
    let view_x = -base_node.transform.0[4] * zoom + 120.25;
    let view_y = -base_node.transform.0[5] * zoom + 40.5;

    let tiles = [
        Rect::new(-1, -1, 514, 514),
        Rect::new(511, -1, 514, 514),
        Rect::new(1023, -1, 514, 514),
        Rect::new(-1, 511, 514, 514),
        Rect::new(511, 511, 514, 514),
        Rect::new(1023, 511, 514, 514),
    ];
    let union = Rect::new(-1, -1, 1538, 1026);
    let profile = doc
        .raster_profile
        .unwrap_or(futureox_design_kernel::fidelity::RasterProfile::Analytic);
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": page_id,
        "width": 514,
        "height": 514,
        "view": { "x": view_x, "y": view_y, "zoom": zoom },
        "rasterProfile": profile,
        "transparent": false,
        "grid": false
    }))
    .unwrap();

    let make_engine = |document: &Document| {
        let mut engine = Engine::new();
        if let Some(font) = font_bytes {
            engine.load_font(font).unwrap();
        }
        let encoded = serde_json::to_string(document).unwrap();
        engine.load_document(&encoded).unwrap();
        engine
    };

    let mut warm = make_engine(&doc);

    let compile_six_tiles = |engine: &mut Engine| -> (Vec<Vec<u8>>, [f64; 6]) {
        let mut packets = Vec::with_capacity(6);
        let mut ms = [0.0; 6];
        for (idx, tile) in tiles.iter().enumerate() {
            let t = Instant::now();
            let req = json!({
                "pageId": page_id,
                "width": tile.w,
                "height": tile.h,
                "view": { "x": view_x, "y": view_y, "zoom": zoom },
                "rasterProfile": profile,
                "transparent": false,
                "grid": false,
                "gpuViewport": { "x": tile.x, "y": tile.y, "w": tile.w, "h": tile.h },
                "prepareViewport": { "x": union.x, "y": union.y, "w": union.w, "h": union.h },
                "gpuPageBackground": true
            })
            .to_string();
            let packet = engine
                .compile_gpu_request(&req)
                .unwrap()
                .into_packet()
                .unwrap();
            ms[idx] = t.elapsed().as_secs_f64() * 1000.0;
            packets.push(packet);
        }
        (packets, ms)
    };

    let render_overview = |engine: &mut Engine| -> Vec<u8> {
        let mut full_opts = options.clone();
        full_opts.width = 256;
        full_opts.height = 192;
        full_opts.view.x = view_x;
        full_opts.view.y = view_y;
        full_opts.view.zoom = zoom;
        engine.render(&full_opts).unwrap()
    };

    // Stage 0: Initial warm-up
    let (warm_initial, initial_ms) = compile_six_tiles(&mut warm);
    if print_timings {
        let total: f64 = initial_ms.iter().sum();
        println!(
            "[settle] stage=initial            patch=  0.00ms tiles={:.2?} tiles_sum={:6.2}ms total={:6.2}ms",
            initial_ms, total, total
        );
    }
    if check_cold {
        let mut cold = make_engine(&doc);
        let (cold_initial, _) = compile_six_tiles(&mut cold);
        assert_eq!(warm_initial, cold_initial, "initial packets diverged");
    }

    let orig_t = base_node.transform;
    let moved_t = Transform([
        orig_t.0[0],
        orig_t.0[1],
        orig_t.0[2],
        orig_t.0[3],
        orig_t.0[4] + 44.5,
        orig_t.0[5] + 26.25,
    ]);
    let rotated_t = rotate_around_center(
        moved_t,
        base_node.width,
        base_node.height,
        15.0_f64.to_radians(),
    );
    let moved_after_resize_t = Transform([
        moved_t.0[0],
        moved_t.0[1],
        moved_t.0[2],
        moved_t.0[3],
        moved_t.0[4] - 22.25,
        moved_t.0[5] + 16.5,
    ]);
    let prop_edit_t = Transform([
        moved_after_resize_t.0[0],
        moved_after_resize_t.0[1],
        moved_after_resize_t.0[2],
        moved_after_resize_t.0[3],
        moved_after_resize_t.0[4] + 8.0,
        moved_after_resize_t.0[5],
    ]);

    let stages: Vec<(&str, Transform, f64)> = vec![
        ("move", moved_t, base_node.width),
        ("rotate", rotated_t, base_node.width),
        ("rotate-back", moved_t, base_node.width),
        ("resize", moved_t, base_node.width + 64.0),
        ("move-after-resize", moved_after_resize_t, base_node.width + 64.0),
        ("property-edit", prop_edit_t, base_node.width + 64.0),
        ("undo", moved_after_resize_t, base_node.width + 64.0),
        ("redo", prop_edit_t, base_node.width + 64.0),
    ];

    for (name, next_transform, next_width) in stages {
        let mut updated = doc.nodes[target_id].clone();
        updated.transform = next_transform;
        updated.width = next_width;
        doc.nodes.insert(target_id.to_owned(), updated.clone());
        let patch = DocumentPatch {
            nodes: BTreeMap::from([(target_id.to_owned(), Some(updated))]),
            fields: BTreeMap::new(),
        };

        let patch_start = Instant::now();
        let damage = warm.apply_document_patch_with_damage(&patch).unwrap();
        let patch_ms = patch_start.elapsed().as_secs_f64() * 1000.0;

        let (warm_packets, tile_ms) = compile_six_tiles(&mut warm);
        let tiles_sum: f64 = tile_ms.iter().sum();
        let total_ms = patch_ms + tiles_sum;
        if print_timings {
            println!(
                "[settle] stage={name:<18} patch={patch_ms:6.2}ms tiles={tile_ms:.2?} tiles_sum={tiles_sum:6.2}ms total={total_ms:6.2}ms full_damage={} reason={:?}",
                damage.full, damage.reason
            );
        }

        if check_cold {
            let mut cold = make_engine(&doc);
            let (cold_packets, _) = compile_six_tiles(&mut cold);
            for tile_idx in 0..6 {
                assert_eq!(
                    warm_packets[tile_idx], cold_packets[tile_idx],
                    "stage `{name}` tile {tile_idx} packet diverged from cold Engine"
                );
            }
            if check_cpu_pixels
                && (doc.nodes.len() <= 1024
                    || matches!(name, "move" | "rotate" | "resize" | "undo"))
            {
                let warm_rgba = render_overview(&mut warm);
                let cold_rgba = render_overview(&mut cold);
                let delta = max_channel_delta(&warm_rgba, &cold_rgba);
                assert_eq!(
                    delta, 0,
                    "stage `{name}` RGBA pixels diverged from cold Engine (maxChannelDelta={delta})"
                );
            }
        }
        let _ = Point::new(0.0, 0.0);
    }
}

#[test]
fn root_artboard_settle_stages_match_cold_engine_packets_and_pixels() {
    let value = synthetic_multi_card_document();
    let doc: Document = serde_json::from_value(value).unwrap();
    verify_settle_stages_against_cold_oracle(
        doc,
        "page-1",
        "02_E-Commerce_Products",
        None,
        true,
        true,
        false,
    );
}

#[test]
#[ignore = "local benchmark/oracle against external Figma-817 prepared JSON"]
fn figma817_root_artboard_settle_benchmark_and_cold_equivalence() {
    let fixture_path = std::env::var("FIGMA817_PREPARED_JSON").expect("set FIGMA817_PREPARED_JSON");
    let raw = std::fs::read_to_string(Path::new(&fixture_path)).unwrap();
    let value: Value = serde_json::from_str(&raw).unwrap();
    let doc: Document = serde_json::from_value(value.get("document").cloned().unwrap_or(value)).unwrap();
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let font = std::fs::read(root.join("frontend/design-client/public/fonts/NotoSansSC.ttf")).unwrap();

    let page_id = doc.pages[0].id.clone();
    let target_id = doc.pages[0]
        .children
        .iter()
        .find(|id| doc.nodes[*id].name == "02_E-Commerce_Products")
        .expect("02_E-Commerce_Products root artboard")
        .clone();
    let check_cold = std::env::var("FIGMA817_SKIP_COLD").as_deref() != Ok("1");
    let check_pixels = std::env::var("FIGMA817_CHECK_PIXELS").as_deref() == Ok("1");
    verify_settle_stages_against_cold_oracle(
        doc,
        &page_id,
        &target_id,
        Some(&font),
        check_cold,
        check_pixels,
        true,
    );
}
