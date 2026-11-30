//! Completed zoom frames stay covered, and the previous mip level is not cleared.
//!
//! A fine crop does not cover a zoom-out viewport. Other design tools keep that
//! crop and fill the new world from a coarser picture; they do not drop the mip
//! that still has pixels. This measures the real tiled zoom path.

use futureox_design_kernel::tile_stack::exact_bucket_scale;
use futureox_design_kernel::tiled_renderer::level_index_for_scale;
use futureox_design_kernel::{Engine, RenderOptions, View};
use std::time::Instant;

fn document() -> String {
    serde_json::json!({
        "schemaVersion": 1,
        "id": "zoom-coverage",
        "name": "zoom-coverage",
        "pages": [{"id": "p", "name": "p", "children": ["board"], "background": "#ffffff"}],
        "nodes": {"board": {
            "id": "board",
            "kind": "rectangle",
            "transform": [1, 0, 0, 1, -4000.0, -4000.0],
            "width": 8000.0,
            "height": 8000.0,
            "fills": [{"kind": "solid", "color": "#3366aa"}]
        }}
    })
    .to_string()
}

fn frame(zoom: f64) -> RenderOptions {
    RenderOptions {
        page_id: "p".into(),
        width: 512,
        height: 384,
        view: View {
            x: 64.0,
            y: 32.0,
            zoom,
        },
        transparent: false,
        grid: false,
        pixel_preview: None,
        animation: None,
        raster_profile: futureox_design_kernel::fidelity::RasterProfile::Analytic,
        interactive_effects: false,
        checkerboard: false,
    }
}

fn uncovered(rgba: &[u8]) -> usize {
    rgba.chunks_exact(4).filter(|pixel| pixel[3] == 0).count()
}

#[test]
fn zoom_frames_stay_covered_and_keep_the_previous_mip() {
    let mut engine = Engine::new();
    engine.load_document(&document()).expect("document");
    let pixels = 512 * 384;
    let mut previous_bucket: Option<f64> = None;
    for zoom in [1.0, 1.4, 2.0, 0.7, 4.0, 1.0] {
        let options = frame(zoom);
        let started = Instant::now();
        let shown = engine
            .render_tiled_frame(&options, None)
            .expect("zoom frame");
        let wall_ms = started.elapsed().as_secs_f64() * 1000.0;
        let holes = uncovered(&shown.rgba);
        let bucket = exact_bucket_scale(zoom);
        let level = level_index_for_scale(bucket);
        let (resident, previous, previous_tiles) = {
            let renderer = engine.tiled_renderer().expect("tiled renderer");
            let resident = renderer
                .level(level)
                .map(|level| level.tile_count())
                .unwrap_or(0);
            let previous = renderer.previous_level();
            let previous_tiles = previous
                .and_then(|index| renderer.level(index))
                .map(|level| level.tile_count())
                .unwrap_or(0);
            (resident, previous, previous_tiles)
        };
        eprintln!(
            "zoom={zoom} bucket={bucket} holes={holes}/{pixels} visible={} previous={previous:?} previous_tiles={previous_tiles} raster_ms={:?} wall_ms={wall_ms:.3} raster_count={}",
            shown.visible_tiles,
            shown.telemetry.rasterisation_duration_ms,
            shown.telemetry.rasterisation_count,
        );
        assert_eq!(shown.rgba.len(), pixels * 4);
        assert_eq!(holes, 0, "zoom {zoom} assembled a blank texel");
        assert!(resident > 0, "zoom {zoom} published a level with no tiles");
        let revision = engine.content_revision();
        let instruction = engine
            .render_instruction_for(&options)
            .expect("instruction");
        let painted = engine
            .tiled_renderer()
            .expect("renderer")
            .level(level)
            .expect("level");
        let visible = painted
            .addresses_for_world(instruction.viewport)
            .expect("addresses");
        let covered = painted
            .count_existing_tiles_for_visible_rect(instruction.viewport, revision)
            .expect("coverage");
        assert_eq!(
            covered,
            visible.len(),
            "zoom {zoom} left part of its bucket unpainted"
        );
        assert!(
            visible.iter().any(|address| {
                painted.tile(address).is_some_and(|entry| {
                    entry
                        .surface
                        .bytes()
                        .chunks_exact(4)
                        .any(|pixel| pixel[3] != 0)
                })
            }),
            "zoom {zoom} bucket has no painted pixels"
        );
        let exact = engine.render_unretained(&options).expect("exact lattice");
        assert_eq!(
            shown.rgba, exact,
            "zoom {zoom} settled pixels left the requested lattice"
        );
        if let Some(old_bucket) = previous_bucket {
            if (old_bucket - bucket).abs() > f64::EPSILON {
                assert!(
                    previous_tiles > 0,
                    "crossing {old_bucket} -> {bucket} cleared the previous mip"
                );
            }
        }
        previous_bucket = Some(bucket);
    }

    // The 4× crop's world is one sixteenth of the 1× viewport. Keeping that
    // mip does not by itself cover a zoom-out; clearing it would also drop
    // the only pixels already drawn. The completed 1× frame above is covered
    // because the new level was painted without discarding this one.
    let renderer = engine.tiled_renderer().expect("renderer");
    let fine = renderer
        .level(level_index_for_scale(4.0))
        .expect("4× mip survives the return to 1×");
    assert!(fine.tile_count() > 0);
}

/// The 1.4 frame pays for its bucket once. Repeating that camera, stepping
/// onto the bucket scale, and returning to 1× must not rasterise those tiles
/// again. Aligned repeats stay on the residency path.
#[test]
fn off_bucket_publish_is_reused_by_the_bucket_and_the_return() {
    let mut engine = Engine::new();
    engine.load_document(&document()).expect("document");
    let home = frame(1.0);
    let cold = engine.render_tiled_frame(&home, None).expect("cold 1×");
    assert_eq!(uncovered(&cold.rgba), 0);
    let cold_rasters = cold.telemetry.rasterisation_count;
    let cold_pixels = cold.telemetry.rasterisation_pixel_count;
    let repeated = engine.render_tiled_frame(&home, None).expect("repeat 1×");
    assert_eq!(repeated.telemetry.rasterisation_count, cold_rasters);
    assert_eq!(repeated.telemetry.rasterisation_pixel_count, cold_pixels);
    assert_eq!(repeated.rgba, cold.rgba);

    let detail = frame(1.4);
    let zoomed = engine.render_tiled_frame(&detail, None).expect("1.4");
    assert_eq!(uncovered(&zoomed.rgba), 0);
    assert!(
        zoomed.telemetry.rasterisation_count > cold_rasters,
        "1.4 must paint its bucket"
    );
    let zoomed_rasters = zoomed.telemetry.rasterisation_count;
    let again = engine
        .render_tiled_frame(&detail, None)
        .expect("repeat 1.4");
    assert_eq!(
        again.telemetry.rasterisation_count, zoomed_rasters,
        "the same 1.4 camera repainted"
    );
    assert_eq!(again.rgba, zoomed.rgba);

    let snapped = frame(2.0);
    let on_bucket = engine.render_tiled_frame(&snapped, None).expect("2×");
    assert_eq!(uncovered(&on_bucket.rgba), 0);
    assert_eq!(
        on_bucket.telemetry.rasterisation_count, zoomed_rasters,
        "2× repainted tiles the 1.4 frame already published"
    );
    assert_eq!(
        on_bucket.rgba,
        engine.render_unretained(&snapped).expect("2× exact")
    );
    let returned = engine.render_tiled_frame(&home, None).expect("return 1×");
    assert_eq!(
        returned.telemetry.rasterisation_count, zoomed_rasters,
        "returning to 1× repainted"
    );
    assert_eq!(returned.rgba, cold.rgba);
    let renderer = engine.tiled_renderer().expect("renderer");
    assert!(
        renderer
            .level(level_index_for_scale(2.0))
            .is_some_and(|level| level.tile_count() > 0)
    );
    assert!(
        renderer
            .level(level_index_for_scale(1.0))
            .is_some_and(|level| level.tile_count() > 0)
    );
}
