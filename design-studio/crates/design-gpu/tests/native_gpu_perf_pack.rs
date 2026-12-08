//! Hardware & contract verification for the Native GPU optimization pack:
//! 1. Dynamic lower-stack GPU prefix cache (exact subtree witnesses, edit-depth
//!    tracking, ledger accounting, bit-for-bit parity vs disabled + CPU reference).
//! 2. Plan-invariant 4-layer fused normal compositing (`fs_layerbatch_normal` with
//!    RN32 exact rounding, 0-ULP parity vs solo passes + fewer passes).
//! 3. 32 MiB bounded row-banded readback & cancellable polling.
//! 4. Opt-in non-blocking multi-flush GPU timestamp timer (disabled by default).

use futureox_design_gpu::{
    Backends, MAX_READBACK_STAGING_BYTES, NativeGpu, readback_band_rows,
};
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{Map, Value, json};

fn stack_document(count: usize, managed: bool, top_dx: f64, mid_override: Option<(usize, &str)>) -> String {
    let mut children = Vec::with_capacity(count);
    let mut nodes = Map::new();
    for i in 0..count {
        let id = format!("n{i}");
        children.push(Value::String(id.clone()));
        let is_top = i + 1 == count;
        let dx = if is_top { top_dx } else { 0.0 };
        let color = if let Some((idx, hex)) = mid_override
            && idx == i
        {
            hex.to_string()
        } else {
            format!(
                "#{:02x}{:02x}{:02x}",
                (30 + (i * 19) % 210) as u8,
                (60 + (i * 37) % 180) as u8,
                (90 + (i * 53) % 150) as u8
            )
        };
        let x = 4.0 + (i as f64) * 3.0 + dx;
        let y = 4.0 + ((i * 5) % 28) as f64;
        let opacity = 0.45 + ((i % 5) as f64) * 0.11;
        let fill = if i % 4 == 0 {
            json!({
                "kind": "linear",
                "color": color,
                "angle": (i as f64) * 20.0,
                "stops": [
                    {"offset": 0.0, "color": color},
                    {"offset": 1.0, "color": "#f4f6fa"}
                ]
            })
        } else {
            json!({"kind": "solid", "color": color})
        };
        nodes.insert(
            id.clone(),
            json!({
                "id": id,
                "kind": if i % 3 == 0 { "ellipse" } else { "rectangle" },
                "transform": [1, 0, 0, 1, x, y],
                "width": 36.0,
                "height": 28.0,
                "opacity": opacity,
                "fills": [fill]
            }),
        );
    }
    let mut doc = json!({
        "schemaVersion": if managed { 3 } else { 1 },
        "id": "perf-pack-stack",
        "name": "perf-pack-stack",
        "pages": [{"id": "p", "name": "p", "children": children, "background": "#18202c"}],
        "nodes": nodes
    });
    if managed {
        doc["colorManagement"] = json!({
            "documentSpace": "srgb",
            "referenceWhiteNits": 203,
            "peakLuminanceNits": 1000
        });
    }
    doc.to_string()
}

fn render_opts(width: u32, height: u32) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": "p",
        "width": width,
        "height": height,
        "transparent": false,
        "rasterProfile": "figma",
        "view": {"x": 0, "y": 0, "zoom": 1}
    }))
    .unwrap()
}

#[test]
fn readback_staging_budget_caps_large_hdr_exports_at_32_mib() {
    assert_eq!(MAX_READBACK_STAGING_BYTES, 32 * 1024 * 1024);
    // 8192x8192 RGBA32F: stride = 131072 bytes/row -> 256 rows/band = exact 32 MiB.
    let rows_8k = readback_band_rows(8192 * 16, 8192, MAX_READBACK_STAGING_BYTES);
    assert_eq!(rows_8k, 256);
    assert!(u64::from(rows_8k) * u64::from(8192u32 * 16) <= MAX_READBACK_STAGING_BYTES);
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn prefix_cache_hits_on_top_and_mid_stack_edits_with_exact_parity_and_ledger_sync() {
    let mut cached_gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut uncached_gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    uncached_gpu.set_prefix_cache_enabled(false);

    let ledger = futureox_design_kernel::memory::GpuMemoryLedger::default();
    cached_gpu.set_memory_ledger(ledger.clone());

    let opts = render_opts(128, 96);

    for managed in [false, true] {
        cached_gpu.clear_prefix_cache();
        assert_eq!(ledger.usage().texture_bytes, 0);

        let mut engine = Engine::new();
        // Frame 1 (cold): 20 roots -> captures checkpoint near top of stack.
        engine
            .load_document(&stack_document(20, managed, 0.0, None))
            .unwrap();
        let scene1 = engine.compile_gpu(&opts).unwrap();
        let f1_cached = cached_gpu.render(&scene1).unwrap();
        let f1_uncached = uncached_gpu.render(&scene1).unwrap();
        assert_eq!(f1_cached.rgba, f1_uncached.rgba, "frame 1 managed={managed}");
        assert_eq!(f1_cached.linear, f1_uncached.linear, "frame 1 linear managed={managed}");

        let s1 = cached_gpu.prefix_cache_stats();
        assert!(s1.captures >= 1, "cold deep stack must capture a prefix checkpoint");
        assert!(s1.bytes > 0);
        assert_eq!(
            ledger.usage().texture_bytes,
            s1.bytes,
            "ledger must track exact prefix cache VRAM bytes"
        );

        // Frame 2 & 3: drag top root -> must hit prefix cache & skip lower roots!
        for step in [4.0, 9.0] {
            engine
                .load_document(&stack_document(20, managed, step, None))
                .unwrap();
            let scene = engine.compile_gpu(&opts).unwrap();
            let fc = cached_gpu.render(&scene).unwrap();
            let fu = uncached_gpu.render(&scene).unwrap();
            assert_eq!(fc.rgba, fu.rgba, "drag step={step} managed={managed}");
            assert_eq!(fc.linear, fu.linear, "drag linear step={step} managed={managed}");
            assert!(
                fc.draw_calls < fu.draw_calls,
                "prefix hit must cut draw calls ({} vs {}, managed={managed})",
                fc.draw_calls,
                fu.draw_calls
            );
        }
        let s3 = cached_gpu.prefix_cache_stats();
        assert!(s3.hits >= 2, "expected >= 2 prefix hits, got {:?}", s3);
        assert!(
            s3.roots_skipped >= 24,
            "expected >= 24 skipped roots across 2 drags, got {:?}",
            s3
        );

        // Frame 4 & 5: move edit depth down to root #10 -> tracks new edit depth and hits!
        engine
            .load_document(&stack_document(20, managed, 9.0, Some((10, "#ff2200"))))
            .unwrap();
        let scene4 = engine.compile_gpu(&opts).unwrap();
        let f4c = cached_gpu.render(&scene4).unwrap();
        let f4u = uncached_gpu.render(&scene4).unwrap();
        assert_eq!(f4c.rgba, f4u.rgba, "mid-stack edit 1 managed={managed}");
        assert_eq!(f4c.linear, f4u.linear, "mid-stack edit 1 linear managed={managed}");

        let hits_before_mid_repeat = cached_gpu.prefix_cache_stats().hits;
        engine
            .load_document(&stack_document(20, managed, 9.0, Some((10, "#00ddff"))))
            .unwrap();
        let scene5 = engine.compile_gpu(&opts).unwrap();
        let f5c = cached_gpu.render(&scene5).unwrap();
        let f5u = uncached_gpu.render(&scene5).unwrap();
        assert_eq!(f5c.rgba, f5u.rgba, "mid-stack edit 2 managed={managed}");
        assert_eq!(f5c.linear, f5u.linear, "mid-stack edit 2 linear managed={managed}");
        assert!(
            cached_gpu.prefix_cache_stats().hits > hits_before_mid_repeat,
            "second mid-stack edit must hit the dynamically captured lower checkpoint (managed={managed})"
        );
    }

    cached_gpu.clear_prefix_cache();
    assert_eq!(ledger.usage().texture_bytes, 0);
    assert!(cached_gpu.health().fault().is_none());
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn four_layer_fused_batch_matches_solo_passes_at_zero_ulp_and_cuts_draws() {
    let mut batched_gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut solo_gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    batched_gpu.set_prefix_cache_enabled(false);
    solo_gpu.set_prefix_cache_enabled(false);
    batched_gpu.set_layer_batch_enabled(true);
    solo_gpu.set_layer_batch_enabled(false);

    let mut engine = Engine::new();
    engine
        .load_document(&stack_document(12, true, 0.0, None))
        .unwrap();
    let opts = render_opts(128, 96);
    let scene = engine.compile_gpu(&opts).unwrap();

    let batched = batched_gpu.render(&scene).unwrap();
    let solo = solo_gpu.render(&scene).unwrap();

    assert_eq!(
        batched.rgba, solo.rgba,
        "4-layer fused RGBA8 presentation must match solo passes bit-for-bit"
    );
    assert_eq!(
        batched.linear, solo.linear,
        "4-layer fused RGBA32F HDR linear output must match solo passes at 0 ULP"
    );
    assert!(
        batched.draw_calls < solo.draw_calls,
        "4-layer fused batching must reduce GPU draw calls ({} vs {})",
        batched.draw_calls,
        solo.draw_calls
    );
    assert!(
        batched_gpu.last_render_passes() < solo_gpu.last_render_passes(),
        "4-layer fused batching must reduce render passes ({} vs {})",
        batched_gpu.last_render_passes(),
        solo_gpu.last_render_passes()
    );
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn gpu_timestamp_timer_is_disabled_by_default_and_honest_when_enabled() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut engine = Engine::new();
    engine
        .load_document(&stack_document(6, true, 0.0, None))
        .unwrap();
    let opts = render_opts(96, 64);
    let scene = engine.compile_gpu(&opts).unwrap();

    // Negative control: disabled by default (AGENTS.md principle #4).
    let off = gpu.render(&scene).unwrap();
    assert!(
        off.gpu_timing.is_none(),
        "GPU timing must stay disabled by default"
    );

    gpu.set_gpu_timing_enabled(true);
    let on1 = gpu.render(&scene).unwrap();
    let on2 = gpu.render(&scene).unwrap();
    if gpu.gpu_timing_supported() {
        let timing = on1
            .gpu_timing
            .or(on2.gpu_timing)
            .expect("supported GPU adapter must yield a timestamp measurement when enabled");
        assert!(timing.ms >= 0.0 && timing.ms.is_finite());
        assert!(timing.spans >= 1);
        assert_eq!(timing.px, 96 * 64);
    } else {
        assert!(on1.gpu_timing.is_none());
        assert!(on2.gpu_timing.is_none());
    }

    gpu.set_gpu_timing_enabled(false);
    let off_again = gpu.render(&scene).unwrap();
    assert!(off_again.gpu_timing.is_none());
    assert!(gpu.health().fault().is_none());
}
