use futureox_design_kernel::render_instruction::{
    ColorSpaceId, InstructionOptions, RenderInstruction,
};
use futureox_design_kernel::render_telemetry::RenderingTelemetry;
use futureox_design_kernel::tile_stack::{TILE_SIZE, exact_bucket_scale};
use futureox_design_kernel::tiled_renderer::{
    PresentDecision, RenderFeatureFlags, TileRasterSource, TileRasterizer, TiledRenderer,
    UpdateStatus, assemble_rgba,
};
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::json;
use std::sync::Arc;

fn doc() -> String {
    json!({
        "schemaVersion": 1,
        "id": "d",
        "name": "tiled",
        "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
        "nodes": {"r": {
            "id": "r",
            "kind": "rectangle",
            "transform": [1, 0, 0, 1, 16., 16.],
            "width": 640.,
            "height": 640.,
            "fills": [{"kind": "solid", "color": "#3366aa"}]
        }}
    })
    .to_string()
}

fn frame(view: View, width: u32, height: u32) -> RenderOptions {
    RenderOptions {
        page_id: "p".into(),
        width,
        height,
        view,
        transparent: false,
        grid: false,
        pixel_preview: None,
        animation: None,
        raster_profile: futureox_design_kernel::fidelity::RasterProfile::Analytic,
        interactive_effects: false,
        checkerboard: false,
    }
}

fn instruction(engine: &Engine, viewport: [f64; 4], zoom: f64) -> RenderInstruction {
    RenderInstruction {
        page_id: "p".into(),
        viewport,
        zoom,
        level_scale: exact_bucket_scale(zoom),
        backing_scale: 1.,
        content_revision: engine.content_revision(),
        options: InstructionOptions::new(false, false, "analytic"),
        color_space: ColorSpaceId::of(&engine.color_settings()),
    }
}

/// A counting raster source: real engine rasterisation plus call accounting
/// shared with spawned workers, so parallel rasterisation counts too.
struct CountingSource {
    engine: Engine,
    rasterized: Arc<std::sync::atomic::AtomicUsize>,
    spawned: std::sync::atomic::AtomicUsize,
    direct: usize,
    prepared: usize,
}

impl CountingSource {
    fn new(engine: Engine) -> Self {
        CountingSource {
            engine,
            rasterized: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            spawned: std::sync::atomic::AtomicUsize::new(0),
            direct: 0,
            prepared: 0,
        }
    }

    fn rasterized(&self) -> usize {
        self.rasterized.load(std::sync::atomic::Ordering::Relaxed)
    }

    fn spawned(&self) -> usize {
        self.spawned.load(std::sync::atomic::Ordering::Relaxed)
    }

    fn direct(&self) -> usize {
        self.direct
    }
}

impl TileRasterizer for CountingSource {
    fn rasterize_tile(
        &mut self,
        request: &futureox_design_kernel::tiled_renderer::TileRequest,
    ) -> Result<Vec<u8>, String> {
        self.direct += 1;
        self.rasterized
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.engine.rasterize_tile(request)
    }
}

impl TileRasterSource for CountingSource {
    fn content_revision(&self) -> u64 {
        self.engine.content_revision()
    }

    fn prepare(&mut self, options: &RenderOptions) -> Result<(), String> {
        self.prepared += 1;
        self.engine.prepare(options)
    }

    fn spawn_worker(&self) -> Option<Box<dyn TileRasterizer + Send>> {
        self.spawned
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        struct CountingWorker {
            inner: Box<dyn TileRasterizer + Send>,
            rasterized: Arc<std::sync::atomic::AtomicUsize>,
        }
        impl TileRasterizer for CountingWorker {
            fn rasterize_tile(
                &mut self,
                request: &futureox_design_kernel::tiled_renderer::TileRequest,
            ) -> Result<Vec<u8>, String> {
                self.rasterized
                    .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                self.inner.rasterize_tile(request)
            }
        }
        self.engine.spawn_worker().map(|inner| {
            Box::new(CountingWorker {
                inner,
                rasterized: Arc::clone(&self.rasterized),
            }) as Box<dyn TileRasterizer + Send>
        })
    }
}

#[test]
fn equal_instruction_rasterises_nothing() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let mut source = CountingSource::new(engine);
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        1024,
    );
    let first = instruction(&source.engine, [0., 0., 1024., 1024.], 1.);
    let mut renderer = TiledRenderer::default();
    let status = renderer
        .update_with_instruction(&mut source, &options, &first, None)
        .expect("first update");
    assert_eq!(status, UpdateStatus::Completed);
    assert!(source.rasterized() > 0, "cold frame rasterises its tiles");
    let cold_tiles = source.rasterized();

    // Identical instruction: no queue, no raster, no prepare.
    let status = renderer
        .update_with_instruction(&mut source, &options, &first, None)
        .expect("repeat update");
    assert_eq!(status, UpdateStatus::NoChange);
    assert_eq!(source.rasterized(), cold_tiles);
    assert_eq!(source.prepared, 1, "prepare runs once for the cold frame");

    // Present decision agrees, and composited frames advance telemetry
    // without touching rasterisation spans.
    renderer.note_composited(&first);
    renderer.note_composited(&first);
    let report = renderer.telemetry().report_statistics();
    assert_eq!(report.frame_count, 2);
    assert_eq!(report.rasterisation_count as usize, cold_tiles);
    assert_eq!(
        renderer.wait_for_content_render_semaphore(&first, false, false),
        PresentDecision::PresentComposited
    );
}

#[test]
fn page_and_raster_options_rebuild_tiles_at_the_same_revision() {
    let mut value: serde_json::Value = serde_json::from_str(&doc()).unwrap();
    value["pages"].as_array_mut().unwrap().push(json!({
        "id": "other", "name": "Other", "children": [], "background": "#cc3322"
    }));
    let mut engine = Engine::new();
    engine.load_document(&value.to_string()).unwrap();
    let mut options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        128,
        96,
    );
    let original = engine.render_tiled_frame(&options, None).unwrap().rgba;
    options.page_id = "other".into();
    let other = engine.render_tiled_frame(&options, Some(&[])).unwrap();
    assert_ne!(original, other.rgba);
    assert_eq!(other.rgba, engine.render_unretained(&options).unwrap());
    options.transparent = true;
    let clear = engine.render_tiled_frame(&options, Some(&[])).unwrap();
    assert!(clear.rgba.iter().all(|&channel| channel == 0));
    options.page_id = "p".into();
    options.transparent = false;
    assert_eq!(
        engine.render_tiled_frame(&options, None).unwrap().rgba,
        original
    );
}

#[test]
fn explicit_sequential_render_flags_survive_native_frame_requests() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).unwrap();
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        48,
        48,
    );
    let flags = RenderFeatureFlags::default();
    engine.tiled_renderer_mut().set_flags(flags);
    engine.render_tiled_frame(&options, None).unwrap();
    assert_eq!(engine.tiled_renderer().unwrap().flags(), &flags);
}

#[test]
fn pan_rasterises_only_newly_exposed_tiles() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::default();
    let left = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        512,
        512,
    );
    let first = instruction(&source.engine, [0., 0., 512., 512.], 1.);
    renderer
        .update_with_instruction(&mut source, &left, &first, None)
        .expect("cold frame");
    assert_eq!(source.rasterized(), 1, "512px viewport covers one tile");

    // Pan right by exactly one tile: the resident tile stays, one new tile
    // rasterises.
    let right = frame(
        View {
            x: -512.,
            y: 0.,
            zoom: 1.,
        },
        512,
        512,
    );
    let panned = instruction(&source.engine, [512., 0., 512., 512.], 1.);
    let status = renderer
        .update_with_instruction(&mut source, &right, &panned, None)
        .expect("pan update");
    assert_eq!(status, UpdateStatus::Completed);
    assert_eq!(
        source.rasterized(),
        2,
        "a one-tile jump has no resident neighbour to prefetch from"
    );
    assert!(renderer.level(3).is_some());
    assert_eq!(
        renderer.level(3).expect("level one").tile_count(),
        2,
        "both tiles stay resident"
    );
}

#[test]
fn continuing_pan_prefetches_the_next_column_once() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::default();
    let cold_camera = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        512,
    );
    let step_camera = frame(
        View {
            x: 16.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        512,
    );
    let next_camera = frame(
        View {
            x: 32.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        512,
    );
    let cold_plan = instruction(&source.engine, [0., 0., 1024., 512.], 1.);
    let step_plan = instruction(&source.engine, [-16., 0., 1024., 512.], 1.);
    let next_plan = instruction(&source.engine, [-32., 0., 1024., 512.], 1.);
    renderer
        .update_with_instruction(&mut source, &cold_camera, &cold_plan, None)
        .expect("cold frame");
    let cold = source.rasterized();
    assert!(cold >= 2, "a 1024px viewport covers more than one tile");
    renderer
        .update_with_instruction(&mut source, &step_camera, &step_plan, None)
        .expect("first step");
    let warmed = source.rasterized();
    assert!(
        warmed > cold,
        "the exposed edge and the following column rasterise"
    );
    renderer
        .update_with_instruction(&mut source, &next_camera, &next_plan, None)
        .expect("second step");
    assert_eq!(
        source.rasterized(),
        warmed,
        "the prefetched column is already resident"
    );
}

#[test]
fn damage_rasterises_only_dirty_tiles() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::default();
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        512,
    );
    let first = instruction(&source.engine, [0., 0., 1024., 512.], 1.);
    renderer
        .update_with_instruction(&mut source, &options, &first, None)
        .expect("cold frame");
    assert_eq!(source.rasterized(), 2);

    // Edit: the engine installs a new document revision; damage covers only
    // the right half of the canvas.
    source
        .engine
        .load_document(
            &json!({
                "schemaVersion": 1,
                "id": "d",
                "name": "tiled",
                "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
                "nodes": {"r": {
                    "id": "r",
                    "kind": "rectangle",
                    "transform": [1, 0, 0, 1, 560., 16.],
                    "width": 320.,
                    "height": 320.,
                    "fills": [{"kind": "solid", "color": "#aa6633"}]
                }}
            })
            .to_string(),
        )
        .expect("patched document");
    let edited = instruction(&source.engine, [0., 0., 1024., 512.], 1.);
    let damage = [[520., 0., 400., 512.]];
    let status = renderer
        .update_with_instruction(&mut source, &options, &edited, Some(&damage))
        .expect("damage update");
    assert_eq!(status, UpdateStatus::Completed);
    assert_eq!(
        source.rasterized(),
        3,
        "only the dirty right-hand tile re-rasterises"
    );
}

#[test]
fn panning_after_an_offscreen_edit_does_not_promote_stale_pixels() {
    let original = json!({
        "schemaVersion": 1, "id": "d", "name": "two tiles",
        "pages": [{"id":"p", "name":"p", "children":["r"], "background":"#ffffff"}],
        "nodes": {"r":{"id":"r", "kind":"rectangle", "width":80, "height":64,
            "transform":[1,0,0,1,580,16], "fills":[{"kind":"solid","color":"#3366aa"}]}}
    });
    let mut engine = Engine::new();
    engine.load_document(&original.to_string()).unwrap();
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::default();
    let panned = frame(
        View {
            x: -512.,
            y: 0.,
            zoom: 1.,
        },
        512,
        512,
    );
    let home = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        512,
        512,
    );
    let right = [512., 0., 512., 512.];
    let left = [0., 0., 512., 512.];
    let first = instruction(&source.engine, right, 1.);
    renderer
        .update_with_instruction(&mut source, &panned, &first, None)
        .unwrap();

    let mut edited = original;
    edited["nodes"]["r"]["fills"][0]["color"] = json!("#da4014");
    source.engine.load_document(&edited.to_string()).unwrap();
    let after_edit = instruction(&source.engine, left, 1.);
    let damage = [[580., 16., 80., 64.]];
    renderer
        .update_with_instruction(&mut source, &home, &after_edit, Some(&damage))
        .unwrap();

    let after_pan = instruction(&source.engine, right, 1.);
    renderer
        .update_with_instruction(&mut source, &panned, &after_pan, None)
        .unwrap();
    let tile = renderer.level(3).unwrap().tile(&[1, 0]).unwrap();
    let expected = source.engine.render_unretained(&panned).unwrap();
    assert!(
        tile.surface.bytes() == expected,
        "returning pixels must match the new fill"
    );
    assert_eq!(source.rasterized(), 3);
}

#[test]
fn returning_to_a_completed_camera_after_cancelled_zoom_recovers_its_tiles() {
    use futureox_design_kernel::render_cancellation::with_probe;
    let mut engine = Engine::new();
    engine.load_document(&doc()).unwrap();
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::default();
    renderer.set_clear_other_levels(true);
    let home = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        512,
        512,
    );
    let detail = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 2.,
        },
        512,
        512,
    );
    let home_plan = instruction(&source.engine, [0., 0., 512., 512.], 1.);
    let detail_plan = instruction(&source.engine, [0., 0., 256., 256.], 2.);
    renderer
        .update_with_instruction(&mut source, &home, &home_plan, None)
        .unwrap();
    let checks = std::cell::Cell::new(0);
    let cancel = with_probe(
        move || {
            let count = checks.get();
            checks.set(count + 1);
            count > 0
        },
        || renderer.update_with_instruction(&mut source, &detail, &detail_plan, None),
    );
    assert_eq!(cancel.unwrap_err(), "PREVIEW_CANCELLED");
    renderer
        .update_with_instruction(&mut source, &home, &home_plan, None)
        .unwrap();
    let tile = renderer
        .level(3)
        .unwrap()
        .tile(&[0, 0])
        .expect("return viewport has pixels");
    let expected = source.engine.render_unretained(&home).unwrap();
    assert!(
        tile.surface.bytes() == expected,
        "the completed viewport remains intact"
    );
}

#[test]
fn promotion_does_not_relabel_tiles_from_another_scale() {
    use futureox_design_kernel::raster_surface::RasterSurface;
    use futureox_design_kernel::tile_level::TileMipLevel;
    use futureox_design_kernel::tiled_renderer::CacheManager;

    let mut cache = CacheManager::new(1024);
    let mut zoomed_out = TileMipLevel::new(1.);
    zoomed_out.commit_tile([0, 0], RasterSurface::new(1, 1), 7);
    let mut zoomed_in = TileMipLevel::new(2.);
    zoomed_in.commit_tile([1, 0], RasterSurface::new(1, 1), 7);
    cache.promote_level(&zoomed_out, 7);
    assert!(cache.lookup([0, 0], 7, 1.).is_some());
    cache.promote_level(&zoomed_in, 7);
    assert!(cache.lookup([0, 0], 7, 2.).is_none());
    assert!(cache.lookup([1, 0], 7, 2.).is_some());
}

#[test]
fn zoom_bucket_switch_records_previous_level() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::default();
    let zoomed_out = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        512,
        512,
    );
    let first = instruction(&source.engine, [0., 0., 512., 512.], 1.);
    renderer
        .update_with_instruction(&mut source, &zoomed_out, &first, None)
        .expect("cold frame");
    assert!(renderer.previous_level().is_none());

    // Zoom in across a bucket boundary (1 -> 2): the new level owns content,
    // the previous level stays recorded for upscaled display.
    let zoomed_in = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.4,
        },
        512,
        512,
    );
    let second = instruction(&source.engine, [0., 0., 512., 512.], 1.4);
    assert_eq!(second.level_scale, 2., "1.4 rasterises at bucket 2");
    renderer
        .update_with_instruction(&mut source, &zoomed_in, &second, None)
        .expect("zoom update");
    assert_eq!(
        renderer.previous_level(),
        Some(3),
        "level one stays previous"
    );
    assert!(renderer.level(4).is_some(), "level two exists");
    // Zoom inside the new bucket: no ZOOM_BUCKET change, no re-raster.
    let same_bucket = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.6,
        },
        512,
        512,
    );
    let third = instruction(&source.engine, [0., 0., 512., 512.], 1.6);
    let tiles_before = source.rasterized();
    let status = renderer
        .update_with_instruction(&mut source, &same_bucket, &third, None)
        .expect("in-bucket zoom");
    assert_eq!(status, UpdateStatus::NoChange);
    assert_eq!(source.rasterized(), tiles_before);
}

#[test]
fn parallel_rasterisation_matches_sequential_bytes() {
    let mut sequential_engine = Engine::new();
    sequential_engine.load_document(&doc()).expect("document");
    let mut parallel_engine = Engine::new();
    parallel_engine.load_document(&doc()).expect("document");

    let viewport = [0., 0., 2048., 1024.];
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        2048,
        1024,
    );

    let mut sequential_source = CountingSource::new(sequential_engine);
    let mut sequential = TiledRenderer::new(RenderFeatureFlags {
        rasterize_concurrently: false,
        ..RenderFeatureFlags::default()
    });
    let sequential_instruction = instruction(&sequential_source.engine, viewport, 1.);
    sequential
        .update_with_instruction(
            &mut sequential_source,
            &options,
            &sequential_instruction,
            None,
        )
        .expect("sequential update");

    let mut parallel_source = CountingSource::new(parallel_engine);
    let mut parallel = TiledRenderer::new(RenderFeatureFlags {
        rasterize_concurrently: true,
        worker_limit: Some(4),
        ..RenderFeatureFlags::default()
    });
    let parallel_instruction = instruction(&parallel_source.engine, viewport, 1.);
    parallel
        .update_with_instruction(&mut parallel_source, &options, &parallel_instruction, None)
        .expect("parallel update");

    assert_eq!(
        sequential_source.rasterized(),
        8,
        "2048x1024 covers 8 tiles"
    );
    assert_eq!(parallel_source.rasterized(), 8);
    let level = 3;
    let sequential_level = sequential.level(level).expect("sequential level");
    let parallel_level = parallel.level(level).expect("parallel level");
    for address in sequential_level.resident_addresses() {
        let a = sequential_level
            .tile(&address)
            .expect("sequential tile")
            .surface
            .bytes();
        let b = parallel_level
            .tile(&address)
            .expect("parallel tile")
            .surface
            .bytes();
        assert_eq!(
            a, b,
            "tile {address:?} bytes must be scheduling-independent"
        );
    }
}

#[test]
fn tile_bytes_equal_direct_device_rect_render() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::default();
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        512,
        512,
    );
    let first = instruction(&source.engine, [0., 0., 512., 512.], 1.);
    renderer
        .update_with_instruction(&mut source, &options, &first, None)
        .expect("cold frame");
    let tile = renderer
        .level(3)
        .and_then(|level| level.tile(&[0, 0]))
        .expect("resident tile");
    let direct = source
        .engine
        .render_device_rect(&options, 0, 0, 512, 512)
        .expect("direct render");
    assert_eq!(tile.surface.bytes(), direct.as_slice());
    assert_eq!(tile.surface.bytes().len(), 512 * 512 * 4);
}

/// The camera-contract regression test: a panned camera (non-zero view) over
/// non-origin tile addresses must assemble the same bytes as a full render.
/// The historical sign errors — instruction viewport, per-tile camera, and
/// the assembly translation — each cancel or hide at view = 0, which is why
/// every earlier equality test sat at the origin.
#[test]
fn panned_tiled_frame_assembly_equals_full_render() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let options = frame(
        View {
            x: -512.,
            y: -256.,
            zoom: 1.,
        },
        1024,
        768,
    );
    let full = engine.render_unretained(&options).expect("full render");
    let assembled = engine
        .render_tiled_frame(&options, None)
        .expect("tiled frame");
    assert_eq!(assembled.level_scale, 1.);
    assert!(
        engine
            .tiled_renderer()
            .and_then(|r| r.level(3))
            .is_some_and(|level| level.tile(&[1, 0]).is_some() || level.tile(&[2, 0]).is_some()),
        "the pan must reach non-origin addresses"
    );
    assert_eq!(
        assembled.rgba, full,
        "panned tiled assembly must equal the full render"
    );
    // A mid-tile pan (view not a tile multiple) clips every tile at the
    // viewport edge — the case whose missing source-column offset once
    // shifted the whole blit.
    let mid = frame(
        View {
            x: -576.,
            y: -288.,
            zoom: 1.,
        },
        1024,
        768,
    );
    let mid_full = engine
        .render_unretained(&mid)
        .expect("mid-tile full render");
    let mid_assembled = engine
        .render_tiled_frame(&mid, None)
        .expect("mid-tile tiled frame");
    assert_eq!(
        mid_assembled.rgba, mid_full,
        "mid-tile pan assembly must equal the full render"
    );
}

/// An off-bucket zoom (0.9, bucket 1.0) assembles from residency instead of
/// taking a full-frame path, and an in-bucket zoom change re-identifies the
/// resident tiles so nothing re-rasterises — the drawTiles tier of fidelity.
#[test]
fn off_bucket_zoom_assembles_from_residency() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 0.9,
        },
        512,
        384,
    );
    let cold = engine
        .render_tiled_preview_frame(&options, None)
        .expect("cold preview");
    assert_eq!(cold.level_scale, 1., "0.9 rasterises at bucket 1.0");
    assert_eq!(cold.rgba.len(), 512 * 384 * 4);
    let cold_rasterised = cold.telemetry.rasterisation_count as usize;
    assert!(cold_rasterised > 0, "the cold frame rasterises its tiles");
    // Zoom out inside the same bucket: the viewport shrinks onto residency.
    let zoomed = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 0.85,
        },
        512,
        384,
    );
    let warm = engine
        .render_tiled_preview_frame(&zoomed, None)
        .expect("in-bucket preview");
    assert_eq!(warm.level_scale, 1.);
    assert_eq!(
        warm.telemetry.rasterisation_count as usize, cold_rasterised,
        "an in-bucket zoom change must not re-rasterise a single tile"
    );
}

/// The resampled assembly stays close to a direct render at the same zoom:
/// constant regions reproduce exactly and only the neighbourhood of content
/// edges moves — never a wholesale pixel drift.
#[test]
fn off_bucket_assembly_stays_close_to_direct_render() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 0.9,
        },
        512,
        384,
    );
    let direct = engine.render_unretained(&options).expect("direct render");
    let assembled = engine
        .render_tiled_preview_frame(&options, None)
        .expect("assembled preview");
    assert_eq!(assembled.rgba.len(), direct.len());
    let mut differing = 0usize;
    let mut strongly_differing = 0usize;
    for (a, b) in assembled.rgba.chunks_exact(4).zip(direct.chunks_exact(4)) {
        let delta = a
            .iter()
            .zip(b.iter())
            .map(|(x, y)| x.abs_diff(*y))
            .max()
            .unwrap_or(0);
        if delta > 0 {
            differing += 1;
        }
        if delta > 60 {
            strongly_differing += 1;
        }
    }
    let total = 512 * 384;
    assert!(
        (differing as f64 / total as f64) < 0.06,
        "constant regions must reproduce exactly ({differing}/{total} differ)"
    );
    assert!(
        (strongly_differing as f64 / total as f64) < 0.01,
        "only content-edge neighbourhoods may move strongly ({strongly_differing}/{total})"
    );
    // Deep-interior probe points: solid fill and page background are exact.
    for (x, y) in [
        (200usize, 200usize),
        (60usize, 60usize),
        (400usize, 300usize),
    ] {
        let i = (y * 512 + x) * 4;
        assert_eq!(
            &assembled.rgba[i..i + 4],
            &direct[i..i + 4],
            "interior pixel ({x},{y}) must be byte-exact"
        );
    }
}

#[test]
fn settled_tiled_frame_preserves_the_requested_sampling_lattice() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    for view in [
        View {
            x: 0.,
            y: 0.,
            zoom: 0.9,
        },
        View {
            x: 0.25,
            y: -0.5,
            zoom: 1.,
        },
    ] {
        let lattice = (view.zoom, view.x, view.y);
        let options = frame(view, 512, 384);
        let direct = engine.render_unretained(&options).expect("direct render");
        let assembled = engine
            .render_tiled_frame(&options, None)
            .expect("settled frame");
        assert!(assembled.exact_viewport);
        assert_eq!(assembled.visible_tiles, 0);
        assert_eq!(assembled.rgba.len(), direct.len());
        let differing = assembled
            .rgba
            .chunks_exact(4)
            .zip(direct.chunks_exact(4))
            .filter(|(retained, exact)| retained != exact)
            .count();
        let max_channel_error = assembled
            .rgba
            .iter()
            .zip(&direct)
            .map(|(retained, exact)| retained.abs_diff(*exact))
            .max()
            .unwrap_or_default();
        assert_eq!(
            (differing, max_channel_error),
            (0, 0),
            "settled frame at {lattice:?}, differing pixels and maximum channel error"
        );
    }
}

/// Returning to the bucket scale after an off-bucket zoom lands back on the
/// byte-exact blit — the resample tier never contaminates the parity contract.
#[test]
fn bucket_zoom_after_off_bucket_is_byte_exact() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let off_bucket = frame(
        View {
            x: -64.,
            y: -32.,
            zoom: 0.9,
        },
        512,
        384,
    );
    engine
        .render_tiled_preview_frame(&off_bucket, None)
        .expect("off-bucket preview");
    let snapped = frame(
        View {
            x: -64.,
            y: -32.,
            zoom: 1.,
        },
        512,
        384,
    );
    let assembled = engine
        .render_tiled_frame(&snapped, None)
        .expect("snapped frame");
    let direct = engine.render_unretained(&snapped).expect("direct render");
    assert_eq!(assembled.rgba, direct, "snapped zoom must stay byte-exact");
}

/// Residency outside the current viewport must not ride along in the payload:
/// hosts blit every listed tile at its world position, so history tiles would
/// ghost over the canvas forever.
#[test]
fn tiled_payload_lists_only_viewport_tiles() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    // Fill residency around the origin first.
    let origin = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        1024,
    );
    engine
        .update_tiled_frame(&origin, None)
        .expect("origin frame");
    // Pan far away: the origin tiles stay resident but must not be listed.
    let panned = frame(
        View {
            x: -4096.,
            y: -4096.,
            zoom: 1.,
        },
        512,
        512,
    );
    let frame = engine
        .update_tiled_frame(&panned, None)
        .expect("panned frame");
    assert!(
        frame
            .tiles
            .iter()
            .all(|t| t.world[0] >= 3584. && t.world[1] >= 3584.),
        "payload stays inside the panned viewport"
    );
    assert!(
        engine
            .tiled_renderer()
            .expect("renderer")
            .resident_tile_count()
            > frame.tiles.len(),
        "origin residency survives for a pan back"
    );
}

#[test]
fn stale_source_revision_is_rejected() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::default();
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        512,
        512,
    );
    let mut stale = instruction(&source.engine, [0., 0., 512., 512.], 1.);
    stale.content_revision += 1;
    let error = renderer
        .update_with_instruction(&mut source, &options, &stale, None)
        .expect_err("mismatched revision");
    assert!(
        error.contains("revision"),
        "error names the mismatch: {error}"
    );
}

struct PrepareBumpsRevision {
    inner: CountingSource,
    revision: u64,
}

impl TileRasterizer for PrepareBumpsRevision {
    fn rasterize_tile(
        &mut self,
        request: &futureox_design_kernel::tiled_renderer::TileRequest,
    ) -> Result<Vec<u8>, String> {
        self.inner.rasterize_tile(request)
    }
}

impl TileRasterSource for PrepareBumpsRevision {
    fn content_revision(&self) -> u64 {
        self.revision
    }

    fn prepare(&mut self, options: &RenderOptions) -> Result<(), String> {
        self.inner.prepare(options)?;
        self.revision += 1;
        Ok(())
    }

    fn spawn_worker(&self) -> Option<Box<dyn TileRasterizer + Send>> {
        self.inner.spawn_worker()
    }
}

#[test]
fn source_revision_change_during_prepare_is_rejected_before_rasterising() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let revision = engine.content_revision();
    let mut source = PrepareBumpsRevision {
        inner: CountingSource::new(engine),
        revision,
    };
    let mut renderer = TiledRenderer::default();
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        512,
        512,
    );
    let instruction = instruction(&source.inner.engine, [0., 0., 512., 512.], 1.);
    let error = renderer
        .update_with_instruction(&mut source, &options, &instruction, None)
        .expect_err("prepare moved the source revision");
    assert!(
        error.contains("Raster source revision"),
        "error names the mismatch: {error}"
    );
    assert_eq!(
        source.inner.rasterized(),
        0,
        "a stale source revision must fail before any tile is rasterised"
    );
    assert_eq!(renderer.resident_tile_count(), 0);
}

fn shared_raster_doc() -> String {
    json!({
        "schemaVersion": 15, "id": "shared-raster-pages", "name": "shared raster pages",
        "pages": [
            {"id": "cover", "name": "Cover", "children": ["cover-root"], "background": "#ffffff"},
            {"id": "typography", "name": "Typography", "children": ["type-root"], "background": "#eeeeee"}
        ],
        "designSystem": {"rasterAssets": {"fd-raster:00000000-0000-4000-8000-000000000001": "data:image/png;base64,iVBORw0KGgo="}},
        "nodes": {
            "cover-root": {"id":"cover-root","kind":"rectangle","width":32,"height":32,
                "transform":[1,0,0,1,4,4],"fills":[{"kind":"solid","color":"#ff0000"}]},
            "type-root": {"id":"type-root","kind":"rectangle","width":32,"height":32,
                "transform":[1,0,0,1,8,8],"fills":[{"kind":"solid","color":"#0000ff"}]}
        }
    })
    .to_string()
}

#[test]
fn shared_raster_page_switch_resolves_before_deriving_instruction() {
    let document = shared_raster_doc();
    let mut engine = Engine::new();
    engine.load_document(&document).expect("document");
    let mut update_engine = Engine::new();
    update_engine.load_document(&document).expect("document");
    for page in ["cover", "typography", "cover", "typography"] {
        let mut options = frame(
            View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            64,
            64,
        );
        options.page_id = page.into();
        let mut reference = Engine::new();
        reference
            .load_document(&document)
            .expect("reference document");
        let expected = reference
            .render_unretained(&options)
            .expect("reference frame");

        let assembled = engine
            .render_tiled_frame(&options, None)
            .unwrap_or_else(|error| panic!("page {page}: {error}"));
        assert_eq!(assembled.rgba, expected, "page {page} pixels");
        let visible = engine
            .tiled_visible_tiles(&options)
            .unwrap_or_else(|error| panic!("page {page}: {error}"));
        assert!(!visible.tiles.is_empty(), "page {page} has resident tiles");
        assert!(
            visible
                .tiles
                .iter()
                .all(|tile| tile.content_revision == engine.content_revision()),
            "page {page} reports the resolved raster revision"
        );

        let updated = update_engine
            .update_tiled_frame(&options, None)
            .unwrap_or_else(|error| panic!("updated page {page}: {error}"));
        assert_eq!(
            assemble_rgba(&updated, &options),
            expected,
            "updated page {page} pixels"
        );
        assert!(
            updated
                .tiles
                .iter()
                .all(|tile| tile.content_revision == update_engine.content_revision()),
            "updated page {page} reports the resolved raster revision"
        );
    }
}

#[test]
fn first_frame_presents_composited_even_without_sync_request() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::default();
    let pending = instruction(&source.engine, [0., 0., 512., 512.], 1.);
    // Nothing rendered yet and no composited frame exists: the semaphore
    // forces composited presentation (`forceSyncFirstFrame`).
    assert_eq!(
        renderer.wait_for_content_render_semaphore(&pending, false, false),
        PresentDecision::PresentComposited
    );
    // A mid-raster camera change on a later frame may fall back to the
    // previous level when nobody waits synchronously.
    renderer.note_composited(&pending);
    let mut next = pending.clone();
    next.viewport = [0., 512., 512., 512.];
    let _ = next.viewport; // still unrendered content
    assert_eq!(
        renderer.wait_for_content_render_semaphore(&next, false, false),
        PresentDecision::PresentPreviousLevel
    );
    assert_eq!(
        renderer.wait_for_content_render_semaphore(&next, true, false),
        PresentDecision::PresentComposited,
        "synchronous waits must complete"
    );
    assert_eq!(
        renderer.wait_for_content_render_semaphore(&next, false, true),
        PresentDecision::PresentComposited,
        "user focus must not present stale content"
    );
}

#[test]
fn telemetry_separates_rasterisation_from_frames() {
    let mut telemetry = RenderingTelemetry::new(16);
    for _ in 0..3 {
        telemetry.begin_rasterisation_with_pixel_count(512 * 512);
        telemetry.end_rasterisation();
    }
    telemetry.count_frame();
    telemetry.count_frame();
    let report = telemetry.report_statistics();
    assert_eq!(report.rasterisation_count, 3);
    assert_eq!(report.frame_count, 2);
}

#[test]
fn remove_all_tiles_clears_residency_everywhere() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::default();
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        1024,
    );
    let first = instruction(&source.engine, [0., 0., 1024., 1024.], 1.);
    renderer
        .update_with_instruction(&mut source, &options, &first, None)
        .expect("cold frame");
    assert_eq!(renderer.resident_tile_count(), 4);
    renderer.remove_all_tiles_and_clear_dirty_regions();
    assert_eq!(renderer.resident_tile_count(), 0);
    assert_eq!(renderer.caches().entry_count(), 0);
    let replay = renderer
        .update_with_instruction(&mut source, &options, &first, None)
        .unwrap();
    assert_eq!(replay, UpdateStatus::Completed);
    assert_eq!(renderer.resident_tile_count(), 4);
    assert_eq!(
        TILE_SIZE, 512,
        "tile geometry matches the kernel-wide tile stack"
    );
}

/// Managed (colour-managed) documents must serve the tiled path with tiles
/// byte-identical to the full managed render: `render_device_rect` routes
/// through the linear pipeline and the document settings, exactly what
/// `Engine::render` composes. This is the contract the real-Sketch journey
/// (117-class sRGB documents) depends on.
#[test]
fn managed_document_tiles_are_byte_identical_to_full_render() {
    let mut doc_value: serde_json::Value = serde_json::from_str(&doc()).unwrap();
    doc_value["schemaVersion"] = 3.into();
    doc_value["colorManagement"] = serde_json::json!({
        "documentSpace": "srgb", "referenceWhiteNits": 203, "peakLuminanceNits": 1000
    });
    let mut engine = Engine::new();
    engine
        .load_document(&doc_value.to_string())
        .expect("managed document");
    assert!(engine.color_settings().is_some());
    let options = frame(
        View {
            x: -128.,
            y: -64.,
            zoom: 1.,
        },
        1024,
        768,
    );
    let full = engine
        .render_unretained(&options)
        .expect("full managed render");
    let assembled = engine
        .render_tiled_frame(&options, None)
        .expect("managed tiled frame");
    assert_eq!(
        assembled.rgba, full,
        "managed tiles must equal the full render"
    );
    // And one pan keeps the parity at mid-tile offsets.
    let pan = frame(
        View {
            x: -576.,
            y: -288.,
            zoom: 1.,
        },
        1024,
        768,
    );
    let pan_full = engine.render_unretained(&pan).expect("panned full render");
    let pan_assembled = engine.render_tiled_frame(&pan, None).expect("panned tiles");
    assert_eq!(pan_assembled.rgba, pan_full);
}

/// A zoom-out that is cancelled after the first tile keeps that tile. The
/// same camera then rasterises only what is still missing, and those bytes
/// match a run that was never cancelled.
#[test]
fn cancelled_batch_keeps_finished_tiles() {
    use futureox_design_kernel::render_cancellation::with_probe;
    use futureox_design_kernel::tiled_renderer::TileRequest;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct CancelAfterFirst {
        inner: CountingSource,
        cancel: Arc<AtomicBool>,
    }
    impl TileRasterizer for CancelAfterFirst {
        fn rasterize_tile(&mut self, request: &TileRequest) -> Result<Vec<u8>, String> {
            let bytes = self.inner.rasterize_tile(request)?;
            self.cancel.store(true, Ordering::Release);
            Ok(bytes)
        }
    }
    impl TileRasterSource for CancelAfterFirst {
        fn content_revision(&self) -> u64 {
            self.inner.content_revision()
        }
        fn prepare(&mut self, options: &RenderOptions) -> Result<(), String> {
            self.inner.prepare(options)
        }
        fn spawn_worker(&self) -> Option<Box<dyn TileRasterizer + Send>> {
            None
        }
    }

    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let inner = CountingSource::new(engine);
    let viewport = [0., 0., 1024., 512.];
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        512,
    );
    let first = instruction(&inner.engine, viewport, 1.);
    let cancel = Arc::new(AtomicBool::new(false));
    let probe = Arc::clone(&cancel);
    let mut source = CancelAfterFirst { inner, cancel };
    let mut renderer = TiledRenderer::default();
    let error = with_probe(
        move || probe.load(Ordering::Acquire),
        || renderer.update_with_instruction(&mut source, &options, &first, None),
    )
    .expect_err("the second tile must observe the cancellation");
    assert_eq!(error, "PREVIEW_CANCELLED");
    assert_eq!(source.inner.rasterized(), 1, "only the finished tile ran");
    assert_eq!(renderer.resident_tile_count(), 1);

    let status = renderer
        .update_with_instruction(&mut source, &options, &first, None)
        .expect("resume");
    assert_eq!(status, UpdateStatus::Completed);
    assert_eq!(
        source.inner.rasterized(),
        2,
        "the resident tile is not drawn again"
    );

    let mut reference_engine = Engine::new();
    reference_engine.load_document(&doc()).expect("reference");
    reference_engine
        .render_tiled_frame(&options, None)
        .expect("reference frame");
    let reference = reference_engine
        .tiled_renderer()
        .expect("reference residency");
    for address in [[0, 0], [1, 0]] {
        let actual = renderer
            .level(3)
            .and_then(|level| level.tile(&address))
            .expect("resumed tile")
            .surface
            .bytes();
        let expected = reference
            .level(3)
            .and_then(|level| level.tile(&address))
            .expect("reference tile")
            .surface
            .bytes();
        assert_eq!(actual, expected, "address {address:?}");
    }
}

/// Parallel workers do not share the caller's probe. The tile that trips the
/// probe stays resident. The others stop instead of finishing the batch.
#[test]
fn parallel_cancel_keeps_one_finished_tile() {
    use futureox_design_kernel::render_cancellation::{checkpoint, with_probe};
    use futureox_design_kernel::tiled_renderer::TileRequest;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::thread;
    use std::time::Duration;

    struct Pool {
        cancel: Arc<AtomicBool>,
        finished: Arc<AtomicUsize>,
        ordinal: Arc<AtomicUsize>,
        slow: Arc<AtomicBool>,
        revision: u64,
    }
    struct Worker {
        cancel: Arc<AtomicBool>,
        finished: Arc<AtomicUsize>,
        ordinal: Arc<AtomicUsize>,
        slow: Arc<AtomicBool>,
    }
    fn blank() -> Vec<u8> {
        vec![7u8; TILE_SIZE as usize * TILE_SIZE as usize * 4]
    }
    impl TileRasterizer for Worker {
        fn rasterize_tile(&mut self, _request: &TileRequest) -> Result<Vec<u8>, String> {
            let n = self.ordinal.fetch_add(1, Ordering::AcqRel);
            if self.slow.load(Ordering::Acquire) && n == 0 {
                self.finished.fetch_add(1, Ordering::Release);
                self.cancel.store(true, Ordering::Release);
                return Ok(blank());
            }
            if !self.slow.load(Ordering::Acquire) {
                self.finished.fetch_add(1, Ordering::Release);
                return Ok(blank());
            }
            for _ in 0..400 {
                checkpoint()?;
                thread::sleep(Duration::from_millis(5));
            }
            self.finished.fetch_add(1, Ordering::Release);
            Ok(blank())
        }
    }
    impl TileRasterizer for Pool {
        fn rasterize_tile(&mut self, request: &TileRequest) -> Result<Vec<u8>, String> {
            Worker {
                cancel: Arc::clone(&self.cancel),
                finished: Arc::clone(&self.finished),
                ordinal: Arc::clone(&self.ordinal),
                slow: Arc::clone(&self.slow),
            }
            .rasterize_tile(request)
        }
    }
    impl TileRasterSource for Pool {
        fn content_revision(&self) -> u64 {
            self.revision
        }
        fn prepare(&mut self, _options: &RenderOptions) -> Result<(), String> {
            Ok(())
        }
        fn spawn_worker(&self) -> Option<Box<dyn TileRasterizer + Send>> {
            Some(Box::new(Worker {
                cancel: Arc::clone(&self.cancel),
                finished: Arc::clone(&self.finished),
                ordinal: Arc::clone(&self.ordinal),
                slow: Arc::clone(&self.slow),
            }))
        }
    }

    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        2048,
        1024,
    );
    let planned = instruction(&engine, [0., 0., 2048., 1024.], 1.);
    let cancel = Arc::new(AtomicBool::new(false));
    let finished = Arc::new(AtomicUsize::new(0));
    let slow = Arc::new(AtomicBool::new(true));
    let mut source = Pool {
        cancel: Arc::clone(&cancel),
        finished: Arc::clone(&finished),
        ordinal: Arc::new(AtomicUsize::new(0)),
        slow: Arc::clone(&slow),
        revision: engine.content_revision(),
    };
    let mut renderer = TiledRenderer::new(RenderFeatureFlags {
        rasterize_concurrently: true,
        ..RenderFeatureFlags::default()
    });
    let probe = Arc::clone(&cancel);
    let error = with_probe(
        move || probe.load(Ordering::Acquire),
        || renderer.update_with_instruction(&mut source, &options, &planned, None),
    )
    .expect_err("the batch must stop when the probe fires");
    assert_eq!(error, "PREVIEW_CANCELLED");
    assert_eq!(finished.load(Ordering::Acquire), 1);
    assert_eq!(renderer.resident_tile_count(), 1);
    slow.store(false, Ordering::Release);
    let status = renderer
        .update_with_instruction(&mut source, &options, &planned, None)
        .expect("resume");
    assert_eq!(status, UpdateStatus::Completed);
    assert!(renderer.resident_tile_count() > 1);
    assert!(finished.load(Ordering::Acquire) > 1);
}

/// The center tile becomes resident while the other workers are still
/// drawing. Three workers stay in the pool. Final bytes follow the address,
/// and the batch wall stays near the slow tile rather than the sum.
#[test]
fn parallel_center_tile_is_resident_before_the_slow_edges() {
    use futureox_design_kernel::tiled_renderer::TileRequest;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    struct Pool {
        busy: Arc<AtomicUsize>,
        revision: u64,
    }
    struct Worker {
        busy: Arc<AtomicUsize>,
    }
    fn paint(address: [i32; 2]) -> Vec<u8> {
        let mut pixels = vec![0u8; TILE_SIZE as usize * TILE_SIZE as usize * 4];
        pixels[0] = address[0] as u8;
        pixels[1] = address[1] as u8;
        pixels
    }
    impl TileRasterizer for Worker {
        fn rasterize_tile(&mut self, request: &TileRequest) -> Result<Vec<u8>, String> {
            self.busy.fetch_add(1, Ordering::AcqRel);
            let wait = if request.address == [1, 0] { 40 } else { 220 };
            std::thread::sleep(Duration::from_millis(wait));
            self.busy.fetch_sub(1, Ordering::AcqRel);
            Ok(paint(request.address))
        }
    }
    impl TileRasterizer for Pool {
        fn rasterize_tile(&mut self, request: &TileRequest) -> Result<Vec<u8>, String> {
            Worker {
                busy: Arc::clone(&self.busy),
            }
            .rasterize_tile(request)
        }
    }
    impl TileRasterSource for Pool {
        fn content_revision(&self) -> u64 {
            self.revision
        }
        fn prepare(&mut self, _options: &RenderOptions) -> Result<(), String> {
            Ok(())
        }
        fn spawn_worker(&self) -> Option<Box<dyn TileRasterizer + Send>> {
            Some(Box::new(Worker {
                busy: Arc::clone(&self.busy),
            }))
        }
    }

    let mut engine = Engine::new();
    engine.load_document(&doc()).expect("document");
    let busy = Arc::new(AtomicUsize::new(0));
    let center_at = Arc::new(std::sync::Mutex::new(None));
    let others_busy = Arc::new(AtomicUsize::new(0));
    let started = Instant::now();
    let mut renderer = TiledRenderer::new(RenderFeatureFlags {
        rasterize_concurrently: true,
        single_threaded_content_rendering: false,
        worker_limit: Some(3),
    });
    let probe_busy = Arc::clone(&busy);
    let probe_at = Arc::clone(&center_at);
    let probe_others = Arc::clone(&others_busy);
    renderer.set_commit_probe(Some(Box::new(move |address| {
        if address == [1, 0] {
            *probe_at.lock().expect("center time") = Some(started.elapsed());
            // The center worker has already left. The two edge workers are
            // still inside their sleep when this region is published.
            if probe_busy.load(Ordering::Acquire) >= 2 {
                probe_others.fetch_add(1, Ordering::Release);
            }
        }
    })));
    let mut source = Pool {
        busy,
        revision: engine.content_revision(),
    };
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        1536,
        512,
    );
    let planned = instruction(&engine, [0., 0., 1536., 512.], 1.);
    let status = renderer
        .update_with_instruction(&mut source, &options, &planned, None)
        .expect("parallel batch");
    let wall = started.elapsed();
    assert_eq!(status, UpdateStatus::Completed);
    assert_eq!(renderer.resident_tile_count(), 3);
    let center_elapsed = center_at
        .lock()
        .expect("center time")
        .expect("center tile committed");
    eprintln!(
        "parallel zoom batch: center resident {:.1} ms, batch wall {:.1} ms, workers 3, edges still inside rasterise {}",
        center_elapsed.as_secs_f64() * 1_000.0,
        wall.as_secs_f64() * 1_000.0,
        others_busy.load(Ordering::Acquire) > 0
    );
    assert!(
        center_elapsed + Duration::from_millis(80) < wall,
        "center {:.1} ms, batch {:.1} ms",
        center_elapsed.as_secs_f64() * 1_000.0,
        wall.as_secs_f64() * 1_000.0
    );
    assert!(
        others_busy.load(Ordering::Acquire) > 0,
        "the other workers were still rasterising"
    );
    assert!(
        wall < Duration::from_millis(400),
        "three workers must overlap the 220 ms edges"
    );
    let level =
        futureox_design_kernel::tiled_renderer::level_index_for_scale(exact_bucket_scale(1.));
    for address in [[0, 0], [1, 0], [2, 0]] {
        let actual = renderer
            .level(level)
            .and_then(|level| level.tile(&address))
            .expect("tile")
            .surface
            .bytes();
        assert_eq!(&actual[..2], &[address[0] as u8, address[1] as u8]);
    }
}

/// Stage split for one multi-tile zoom on this machine. The numbers are the
/// run's own clock, not a frame-time promise. Parallel and sequential pixels
/// stay equal, and the worker snapshot is reported beside one tile.
#[test]
fn continuous_zoom_stage_costs_keep_parallel_pixels() {
    use futureox_design_kernel::tiled_renderer::{TileRasterSource, TileRequest};
    use std::time::Instant;

    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    for index in 0..48 {
        let id = format!("r{index}");
        children.push(id.clone());
        nodes.insert(id.clone(), json!({
            "id": id, "kind": "rectangle",
            "transform": [1.0, 0.0, 0.0, 1.0, (index % 8) as f64 * 40.0, (index / 8) as f64 * 30.0],
            "width": 28.0, "height": 18.0,
            "fills": [{"kind": "solid", "color": "#224466"}],
            "strokes": [{"align": "center", "width": 1.0, "paint": {"kind": "solid", "color": "#000000"}}],
        }));
    }
    let document = json!({
        "schemaVersion": 1, "id": "zoom-stages", "name": "zoom-stages",
        "pages": [{"id": "p", "name": "p", "children": children, "background": "#ffffff"}],
        "nodes": nodes,
    })
    .to_string();
    let options = frame(
        View {
            x: -80.,
            y: -40.,
            zoom: 4.,
        },
        1024,
        512,
    );
    let mut parallel_engine = Engine::new();
    parallel_engine.load_document(&document).expect("document");
    let handoff_started = Instant::now();
    let mut worker = TileRasterSource::spawn_worker(&parallel_engine).expect("snapshot");
    let handoff_ms = handoff_started.elapsed().as_secs_f64() * 1_000.0;
    let tile_request = TileRequest {
        level: 0,
        address: [0, 0],
        world: [20.0, 10.0, 128.0, 128.0],
        options: frame(
            View {
                x: -80.,
                y: -40.,
                zoom: 4.,
            },
            TILE_SIZE as u32,
            TILE_SIZE as u32,
        ),
        pixel_count: TILE_SIZE as u64 * TILE_SIZE as u64,
        clip: None,
        band: false,
    };
    let tile_started = Instant::now();
    let tile_bytes = worker.rasterize_tile(&tile_request).expect("one tile");
    let tile_ms = tile_started.elapsed().as_secs_f64() * 1_000.0;
    drop(worker);
    parallel_engine
        .tiled_renderer_mut()
        .set_flags(RenderFeatureFlags {
            rasterize_concurrently: true,
            single_threaded_content_rendering: false,
            worker_limit: Some(3),
        });
    let parallel_started = Instant::now();
    let parallel_frame = parallel_engine
        .render_tiled_frame(&options, None)
        .expect("parallel frame");
    let parallel_ms = parallel_started.elapsed().as_secs_f64() * 1_000.0;

    let mut sequential_engine = Engine::new();
    sequential_engine
        .load_document(&document)
        .expect("document");
    sequential_engine
        .tiled_renderer_mut()
        .set_flags(RenderFeatureFlags {
            rasterize_concurrently: false,
            single_threaded_content_rendering: true,
            worker_limit: Some(1),
        });
    let sequential_started = Instant::now();
    let sequential_frame = sequential_engine
        .render_tiled_frame(&options, None)
        .expect("sequential frame");
    let sequential_ms = sequential_started.elapsed().as_secs_f64() * 1_000.0;
    eprintln!(
        "continuous zoom stages, 48 stroked rects, 1024x512 at zoom 4, analytic CPU: snapshot {handoff_ms:.3} ms, one 512 tile {tile_ms:.3} ms ({} bytes), parallel 3 workers {parallel_ms:.3} ms, single thread {sequential_ms:.3} ms, tiles {}",
        tile_bytes.len(),
        parallel_frame.visible_tiles
    );
    assert_eq!(parallel_frame.rgba, sequential_frame.rgba);
    assert!(parallel_frame.visible_tiles >= 2);
    if sequential_ms > 30.0 {
        assert!(
            parallel_ms < sequential_ms,
            "parallel {parallel_ms:.3} ms should stay under the single-thread {sequential_ms:.3} ms"
        );
    }
}

/// The opted-in analytic display can reuse tile residency across pans and
/// edits. The unretained renderer supplies the pixel oracle.
#[cfg(not(target_arch = "wasm32"))]
#[test]
fn integer_analytic_display_assembles_from_tile_residency_and_matches_the_exact_oracle() {
    use futureox_design_kernel::editing::DocumentPatch;
    use futureox_design_kernel::fidelity::RasterProfile;
    use futureox_design_kernel::scene::Document;

    let mut retained = Engine::new();
    let mut oracle = Engine::new();
    retained.load_document(&doc()).unwrap();
    oracle.load_document(&doc()).unwrap();
    let views = [
        View {
            x: -16.,
            y: -8.,
            zoom: 1.,
        },
        View {
            x: -40.,
            y: -8.,
            zoom: 1.,
        },
        View {
            x: -40.,
            y: -32.,
            zoom: 1.,
        },
    ];
    let first = frame(views[0], 640, 480);
    let shown = retained.render_display_with_tiles(&first).unwrap();
    assert_eq!(shown, oracle.render_unretained(&first).unwrap(), "pan 0");
    assert!(
        retained.tiled_renderer().is_some(),
        "an integer analytic display assembles from tile residency"
    );
    assert_eq!(
        retained.render_display_with_tiles(&first).unwrap(),
        shown,
        "the same camera is the retained frame"
    );
    for (index, view) in views.into_iter().enumerate().skip(1) {
        let options = frame(view, 640, 480);
        assert_eq!(
            retained.render_display_with_tiles(&options).unwrap(),
            oracle.render_unretained(&options).unwrap(),
            "pan {index}"
        );
    }
    assert_eq!(
        retained.render_display_with_tiles(&first).unwrap(),
        shown,
        "panning back reproduces the recorded frame"
    );

    for zoom in [0.5, 2.0] {
        let options = frame(
            View {
                x: -8.,
                y: -4.,
                zoom,
            },
            320,
            240,
        );
        let mut shown = Engine::new();
        let mut full = Engine::new();
        shown.load_document(&doc()).unwrap();
        full.load_document(&doc()).unwrap();
        assert_eq!(
            shown.render_display_with_tiles(&options).unwrap(),
            full.render_unretained(&options).unwrap(),
            "zoom {zoom}"
        );
    }

    let mut fractional = frame(
        View {
            x: -16.5,
            y: 0.,
            zoom: 1.,
        },
        128,
        96,
    );
    let mut skipped = Engine::new();
    let mut full = Engine::new();
    skipped.load_document(&doc()).unwrap();
    full.load_document(&doc()).unwrap();
    assert_eq!(
        skipped.render_display_with_tiles(&fractional).unwrap(),
        full.render_unretained(&fractional).unwrap()
    );
    assert!(
        skipped.tiled_renderer().is_none(),
        "a fractional camera must not open residency"
    );
    fractional.view = View {
        x: -16.,
        y: 0.,
        zoom: 1.,
    };
    fractional.checkerboard = true;
    let mut skipped = Engine::new();
    let mut full = Engine::new();
    skipped.load_document(&doc()).unwrap();
    full.load_document(&doc()).unwrap();
    assert_eq!(
        skipped.render_display_with_tiles(&fractional).unwrap(),
        full.render_unretained(&fractional).unwrap()
    );
    assert!(
        skipped.tiled_renderer().is_none(),
        "a checkerboard is screen-anchored"
    );

    let mut grid = frame(
        View {
            x: -24.,
            y: -8.,
            zoom: 1.,
        },
        160,
        120,
    );
    grid.grid = true;
    grid.transparent = true;
    let mut shown = Engine::new();
    let mut full = Engine::new();
    shown.load_document(&doc()).unwrap();
    full.load_document(&doc()).unwrap();
    assert_eq!(
        shown.render_display_with_tiles(&grid).unwrap(),
        full.render_unretained(&grid).unwrap()
    );

    for profile in [RasterProfile::Figma, RasterProfile::FigmaSubpixel] {
        let mut options = frame(
            View {
                x: -24.,
                y: -8.,
                zoom: 1.,
            },
            160,
            120,
        );
        options.raster_profile = profile;
        let mut shown = Engine::new();
        let mut full = Engine::new();
        shown.load_document(&doc()).unwrap();
        full.load_document(&doc()).unwrap();
        assert_eq!(
            shown.render_display_with_tiles(&options).unwrap(),
            full.render_unretained(&options).unwrap(),
            "{}",
            profile.tag()
        );
    }

    let before: Document = serde_json::from_str(&doc()).unwrap();
    let mut after_value: serde_json::Value = serde_json::from_str(&doc()).unwrap();
    after_value["nodes"]["r"]["fills"][0]["color"] = json!("#da4014");
    let after: Document = serde_json::from_value(after_value).unwrap();
    let mut edited = Engine::new();
    edited
        .load_document(&serde_json::to_string(&before).unwrap())
        .unwrap();
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        256,
        192,
    );
    edited.render_display_with_tiles(&options).unwrap();
    edited
        .apply_document_patch(&DocumentPatch::between(&before, &after).unwrap())
        .unwrap();
    let mut fresh = Engine::new();
    fresh
        .load_document(&serde_json::to_string(&after).unwrap())
        .unwrap();
    assert_eq!(
        edited.render_display_with_tiles(&options).unwrap(),
        fresh.render_unretained(&options).unwrap()
    );
}

fn populated(board_x: f64, mark_x: f64) -> futureox_design_kernel::scene::Document {
    let mut nodes = serde_json::Map::new();
    let mut roots = vec!["board".to_string(), "mark".to_string()];
    for i in 0..48 {
        let id = format!("n{i}");
        roots.push(id.clone());
        nodes.insert(
            id.clone(),
            json!({
                "id": id, "kind": "rectangle",
                "transform": [1, 0, 0, 1, (i % 12) * 70, (i / 12) * 80],
                "width": 36, "height": 24,
                "fills": [{"kind": "solid", "color": "#7865cb"}]
            }),
        );
    }
    nodes.insert(
        "board".into(),
        json!({
            "id": "board", "kind": "frame", "clip": true,
            "transform": [1, 0, 0, 1, board_x, 420.],
            "width": 160, "height": 80,
            "fills": [{"kind": "solid", "color": "#dce7ee"}],
            "children": ["label"]
        }),
    );
    nodes.insert(
        "label".into(),
        json!({
            "id": "label", "kind": "rectangle",
            "transform": [1, 0, 0, 1, 12, 18],
            "width": 90, "height": 16,
            "fills": [{"kind": "solid", "color": "#203040"}]
        }),
    );
    nodes.insert("mark".into(), json!({
        "id": "mark", "kind": "rectangle",
        "transform": [1, 0, 0, 1, mark_x, 36.],
        "width": 48, "height": 32,
        "fills": [{"kind": "solid", "color": "#c4554a"}],
        "effects": [{"kind": "shadow", "x": 6., "y": 4., "radius": 8., "color": "#000000", "opacity": 0.45}]
    }));
    serde_json::from_value(json!({
        "schemaVersion": 1, "id": "partial", "name": "partial",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": roots}],
        "nodes": nodes
    }))
    .unwrap()
}

fn fresh_rgba(doc: &futureox_design_kernel::scene::Document, options: &RenderOptions) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    engine.render(options).unwrap()
}

/// A resident tile keeps the pixels outside a bounded edit and matches a
/// renderer that never reused those pixels. The repainted device area stays
/// inside one tile.
#[test]
fn partial_shadow_edit_matches_fresh_pixels_inside_one_tile() {
    use futureox_design_kernel::editing::DocumentPatch;
    let before = populated(480., 40.);
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&before).unwrap())
        .unwrap();
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        768,
    );
    let cold = engine.render_tiled_frame(&options, None).unwrap();
    assert_eq!(cold.rgba, fresh_rgba(&before, &options));
    let before_px = cold.telemetry.rasterisation_pixel_count;
    let mut after = before.clone();
    after.nodes.get_mut("mark").unwrap().transform.0[4] += 9.;
    let patch = DocumentPatch::between(&before, &after).unwrap();
    let damage = engine.apply_document_patch_with_damage(&patch).unwrap();
    assert!(
        !damage.full,
        "shadow move should stay bounded: {:?}",
        damage.reason
    );
    let rects = damage.rects.clone().unwrap();
    let updated = engine.render_tiled_frame(&options, Some(&rects)).unwrap();
    assert_eq!(updated.rgba, fresh_rgba(&after, &options));
    let delta = updated
        .telemetry
        .rasterisation_pixel_count
        .saturating_sub(before_px);
    assert!(
        delta > 0 && delta < (TILE_SIZE as u64) * (TILE_SIZE as u64),
        "repaint pixels {delta}"
    );
}

/// Moving a clipped frame that straddles a tile boundary must keep the same
/// pixels as a fresh render. Bounded damage repaints the intersection only.
#[test]
fn clipped_frame_translation_matches_fresh_pixels() {
    use futureox_design_kernel::editing::DocumentPatch;
    let before = populated(480., 40.);
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&before).unwrap())
        .unwrap();
    let options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        768,
    );
    let cold = engine.render_tiled_frame(&options, None).unwrap();
    assert_eq!(cold.rgba, fresh_rgba(&before, &options));
    let before_px = cold.telemetry.rasterisation_pixel_count;
    let mut after = before.clone();
    after.nodes.get_mut("board").unwrap().transform.0[4] += 18.5;
    after.nodes.get_mut("board").unwrap().transform.0[5] += 7.25;
    let patch = DocumentPatch::between(&before, &after).unwrap();
    let damage = engine.apply_document_patch_with_damage(&patch).unwrap();
    let rects = damage.rects.clone().unwrap_or_default();
    let updated = engine
        .render_tiled_frame(&options, if damage.full { None } else { Some(&rects) })
        .unwrap();
    assert_eq!(
        updated.rgba,
        fresh_rgba(&after, &options),
        "full={}",
        damage.full
    );
    if !damage.full {
        let delta = updated
            .telemetry
            .rasterisation_pixel_count
            .saturating_sub(before_px);
        assert!(
            delta > 0 && delta < 2 * (TILE_SIZE as u64) * (TILE_SIZE as u64),
            "repaint pixels {delta}"
        );
    }
}

/// The opted-in analytic pan assembles from tile residency and stays byte-exact
/// against the unretained oracle. Figma subpixel keeps its tiled batch.
#[cfg(not(target_arch = "wasm32"))]
#[test]
fn integer_pan_assembles_from_tile_residency_and_matches_the_exact_oracle() {
    let doc = json!({
        "schemaVersion": 1, "id": "d", "name": "pan",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["a", "b"]}],
        "nodes": {
            "a": {"id": "a", "kind": "rectangle", "transform": [1, 0, 0, 1, 40., 30.],
                "width": 220., "height": 140., "fills": [{"kind": "solid", "color": "#3366aa"}]},
            "b": {"id": "b", "kind": "rectangle", "transform": [1, 0, 0, 1, 420., 260.],
                "width": 180., "height": 90., "fills": [{"kind": "solid", "color": "#cc6633"}],
                "effects": [{"kind": "shadow", "x": 4., "y": 3., "radius": 6., "color": "#000000", "opacity": 0.4}]}
        }
    }).to_string();
    let frame = |x: f64| {
        serde_json::from_value::<RenderOptions>(json!({
            "pageId": "p", "width": 640, "height": 480,
            "view": { "x": x, "y": -24., "zoom": 1. },
            "transparent": false, "grid": false, "rasterProfile": "analytic"
        }))
        .unwrap()
    };
    let mut engine = Engine::new();
    engine.load_document(&doc).unwrap();
    let mut oracle = Engine::new();
    oracle.load_document(&doc).unwrap();
    let first = frame(0.);
    let shown = engine.render_display_with_tiles(&first).unwrap();
    assert_eq!(shown, oracle.render_unretained(&first).unwrap());
    assert!(
        engine.tiled_renderer().is_some(),
        "an integer analytic pan assembles from tile residency"
    );
    assert_eq!(engine.render_display_with_tiles(&first).unwrap(), shown);
    let panned = frame(-96.);
    let moved = engine.render_display_with_tiles(&panned).unwrap();
    assert_eq!(moved, oracle.render_unretained(&panned).unwrap());
    assert_ne!(moved, shown);
    assert_eq!(engine.render_display_with_tiles(&first).unwrap(), shown);
    let mut subpixel = first.clone();
    subpixel.raster_profile = futureox_design_kernel::fidelity::RasterProfile::FigmaSubpixel;
    let mut sub = Engine::new();
    sub.load_document(&doc).unwrap();
    let subpixel_shown = sub.render(&subpixel).unwrap();
    let tiled = sub.render_tiled_frame(&subpixel, None).unwrap();
    assert_eq!(subpixel_shown, tiled.rgba);
    assert!(
        sub.tiled_renderer().is_some(),
        "Figma subpixel keeps the tiled batch"
    );
}

#[test]
fn settled_integer_pan_band_paints_only_exposed_strip_and_completes_on_payload_fetch() {
    let doc = json!({
        "schemaVersion": 1, "id": "d-band", "name": "band-pan",
        "pages": [{"id": "p", "name": "p", "background": "#f8f9fa", "children": ["card", "pill"]}],
        "nodes": {
            "card": {"id": "card", "kind": "rectangle", "transform": [1, 0, 0, 1, 120., 80.],
                "width": 720., "height": 340., "fills": [{"kind": "solid", "color": "#2255aa"}]},
            "pill": {"id": "pill", "kind": "ellipse", "transform": [1, 0, 0, 1, 460., 140.],
                "width": 240., "height": 120., "fills": [{"kind": "solid", "color": "#ee7733"}],
                "effects": [{"kind": "shadow", "x": 0., "y": 6., "radius": 10., "color": "#000000", "opacity": 0.35}]}
        }
    }).to_string();
    let frame = |x: f64, y: f64| {
        serde_json::from_value::<RenderOptions>(json!({
            "pageId": "p", "width": 600, "height": 400,
            "view": { "x": x, "y": y, "zoom": 1. },
            "transparent": false, "grid": false, "rasterProfile": "analytic"
        }))
        .unwrap()
    };
    let mut engine = Engine::new();
    engine.load_document(&doc).unwrap();
    let mut oracle = Engine::new();
    oracle.load_document(&doc).unwrap();

    // Cold frame at (0, 0) paints whole tiles covering [0..600] x [0..400].
    let initial = frame(0., 0.);
    assert_eq!(
        engine.render_display_with_tiles(&initial).unwrap(),
        oracle.render_unretained(&initial).unwrap()
    );

    // Pan right by 480px (`view.x = -480`): newly exposed world [600..1080]
    // enters tile [2, 0] (`1024..1536`) by only 56px (`1024..1080`), so tile
    // [2, 0] is band-painted rather than painted whole, while display bytes
    // remain bit-identical to unretained rendering.
    let step1 = frame(-480., 0.);
    let step1_bytes = engine.render_display_with_tiles(&step1).unwrap();
    assert_eq!(step1_bytes, oracle.render_unretained(&step1).unwrap());
    let level = engine
        .tiled_renderer()
        .and_then(|r| r.level(futureox_design_kernel::tiled_renderer::level_index_for_scale(1.)))
        .expect("level 1.0x");
    assert!(
        !level.tile_is_complete(&[2, 0]),
        "partially revealed tile [2, 0] should retain unfinished remainder after band pan"
    );

    // Panning further right into [2, 0] paints the newly exposed band in place
    // and still matches unretained bytes exactly.
    let step2 = frame(-620., -40.);
    assert_eq!(
        engine.render_display_with_tiles(&step2).unwrap(),
        oracle.render_unretained(&step2).unwrap()
    );

    // A whole-tile payload request (`update_tiled_frame`) completes any
    // band-painted visible tile so texture uploads never see partial bytes.
    let payload = engine.update_tiled_frame(&step2, None).unwrap();
    assert!(
        payload.tiles.iter().any(|t| t.address == [2, 0]),
        "payload fetch must complete and publish tile [2, 0]"
    );
    let level_after = engine
        .tiled_renderer()
        .and_then(|r| r.level(futureox_design_kernel::tiled_renderer::level_index_for_scale(1.)))
        .expect("level 1.0x");
    assert!(level_after.tile_is_complete(&[2, 0]));
}

/// A pan whose viewport ends partway through a tile row must keep painting
/// only the newly exposed strip. The bottom tile's offscreen remainder makes
/// its dirty rectangles span the whole tile; intersecting them with the
/// visible rectangle first prevents the band from widening on every step.
/// This asserts deterministic rasterised pixel counts and byte parity, not
/// wall-clock timing.
#[test]
fn partially_visible_band_stays_at_the_exposed_strip_on_each_pan_step() {
    let doc = json!({
        "schemaVersion": 1, "id": "d-band-height", "name": "band-height",
        "pages": [{"id": "p", "name": "p", "background": "#f8f9fa", "children": ["card", "pill"]}],
        "nodes": {
            "card": {"id": "card", "kind": "rectangle", "transform": [1, 0, 0, 1, 120., 80.],
                "width": 720., "height": 600., "fills": [{"kind": "solid", "color": "#2255aa"}]},
            "pill": {"id": "pill", "kind": "ellipse", "transform": [1, 0, 0, 1, 460., 140.],
                "width": 240., "height": 120., "fills": [{"kind": "solid", "color": "#ee7733"}]}
        }
    })
    .to_string();
    let frame = |x: f64| {
        serde_json::from_value::<RenderOptions>(json!({
            "pageId": "p", "width": 1024, "height": 600,
            "view": { "x": x, "y": 0., "zoom": 1. },
            "transparent": false, "grid": false, "rasterProfile": "analytic"
        }))
        .unwrap()
    };
    let mut engine = Engine::new();
    engine.load_document(&doc).unwrap();
    let mut oracle = Engine::new();
    oracle.load_document(&doc).unwrap();

    let cold = frame(0.);
    let first = engine.render_tiled_frame(&cold, None).unwrap();
    assert_eq!(first.rgba, oracle.render_unretained(&cold).unwrap());
    let mut previous_pixels = first.telemetry.rasterisation_pixel_count;

    // The viewport is 600 px high: row 0 shows a full 512 px tile and row 1
    // only its top 88 px. Each 8 px pan exposes 8 x 512 + 8 x 88 = 4,800 px.
    for step in 1..=4 {
        let options = frame(8.0 * step as f64);
        let shown = engine.render_tiled_frame(&options, None).unwrap();
        assert_eq!(
            shown.rgba,
            oracle.render_unretained(&options).unwrap(),
            "step {step} must stay byte-identical to a full render"
        );
        let painted = shown.telemetry.rasterisation_pixel_count - previous_pixels;
        assert_eq!(
            painted,
            8 * 512 + 8 * 88,
            "step {step} must paint only the exposed strip, not the whole visible span"
        );
        previous_pixels = shown.telemetry.rasterisation_pixel_count;
    }

    // Retrace the covered area before revealing the opposite edge.
    for x in [24., 8., 0., -8., -16., -24.] {
        let options = frame(x);
        let shown = engine.render_tiled_frame(&options, None).unwrap();
        assert_eq!(shown.rgba, oracle.render_unretained(&options).unwrap());
        let painted = shown.telemetry.rasterisation_pixel_count - previous_pixels;
        assert_eq!(painted, if x < 0. { 8 * 600 } else { 0 }, "x={x}");
        previous_pixels = shown.telemetry.rasterisation_pixel_count;
    }
}

/// A small multi-tile band batch rasterises on the calling source instead of
/// spawning worker snapshots. The selection is deterministic: no snapshot
/// dispatch, calling-thread rasterisation, request-order commits, and bytes
/// identical to both the explicit sequential path and a worker snapshot.
#[cfg(not(target_arch = "wasm32"))]
#[test]
fn small_band_batch_rasterises_on_calling_source_without_worker_snapshots() {
    use futureox_design_kernel::tiled_renderer::{TileRequest, level_index_for_scale};

    let doc = json!({
        "schemaVersion": 1, "id": "d-band-batch", "name": "band-batch",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["cross", "low"]}],
        "nodes": {
            "cross": {"id": "cross", "kind": "rectangle", "transform": [1, 0, 0, 1, -96., 24.],
                "width": 300., "height": 200., "fills": [{"kind": "solid", "color": "#3366aa"}]},
            "low": {"id": "low", "kind": "ellipse", "transform": [1, 0, 0, 1, -40., 300.],
                "width": 180., "height": 260., "fills": [{"kind": "solid", "color": "#cc6633"}]}
        }
    })
    .to_string();

    let first_options = frame(
        View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        600,
    );
    let second_options = frame(
        View {
            x: 8.,
            y: 0.,
            zoom: 1.,
        },
        1024,
        600,
    );
    let mut engine = Engine::new();
    engine.load_document(&doc).expect("document");
    let first = instruction(&engine, [0., 0., 1024., 600.], 1.);
    let second = instruction(&engine, [-8., 0., 1024., 600.], 1.);
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::new(RenderFeatureFlags {
        rasterize_concurrently: true,
        single_threaded_content_rendering: false,
        worker_limit: Some(2),
    });
    renderer.set_viewport_band_paint(true);

    // Cold frame: four whole tiles (4 x 512^2 px) still fan out to workers.
    renderer
        .update_with_instruction(&mut source, &first_options, &first, None)
        .expect("cold parallel batch");
    assert_eq!(source.rasterized(), 4);
    assert_eq!(source.spawned(), 2);
    assert_eq!(source.direct(), 0);

    // +8 px pan: two 8 px band strips (8 x 512 + 8 x 88 = 4,800 px) stay on
    // the calling source; no worker snapshot is spawned.
    let status = renderer
        .update_with_instruction(&mut source, &second_options, &second, None)
        .expect("small band batch");
    assert_eq!(status, UpdateStatus::Completed);
    assert_eq!(
        source.spawned(),
        2,
        "small batch spawns no worker snapshots"
    );
    assert_eq!(
        source.direct(),
        2,
        "both band strips rasterise on the caller"
    );
    assert_eq!(source.rasterized(), 6);
    assert_eq!(
        renderer.last_committed(),
        &[[-1, 0], [-1, 1]][..],
        "band tiles commit in request order"
    );

    // Explicit sequential path: same bytes and same commit order.
    let mut reference_engine = Engine::new();
    reference_engine
        .load_document(&doc)
        .expect("reference document");
    let reference_first = instruction(&reference_engine, [0., 0., 1024., 600.], 1.);
    let reference_second = instruction(&reference_engine, [-8., 0., 1024., 600.], 1.);
    let mut reference_source = CountingSource::new(reference_engine);
    let mut reference = TiledRenderer::new(RenderFeatureFlags {
        rasterize_concurrently: false,
        single_threaded_content_rendering: true,
        worker_limit: Some(1),
    });
    reference.set_viewport_band_paint(true);
    reference
        .update_with_instruction(
            &mut reference_source,
            &first_options,
            &reference_first,
            None,
        )
        .expect("reference cold frame");
    reference
        .update_with_instruction(
            &mut reference_source,
            &second_options,
            &reference_second,
            None,
        )
        .expect("reference band batch");
    assert_eq!(reference_source.spawned(), 0);
    assert_eq!(reference_source.direct(), 6);
    assert_eq!(renderer.last_committed(), reference.last_committed());

    let level_index = level_index_for_scale(1.);
    let level = renderer.level(level_index).expect("level");
    let reference_level = reference.level(level_index).expect("reference level");
    for address in [[0, 0], [1, 0], [0, 1], [1, 1], [-1, 0], [-1, 1]] {
        assert_eq!(
            level.tile(&address).expect("tile").surface.bytes(),
            reference_level
                .tile(&address)
                .expect("reference tile")
                .surface
                .bytes(),
            "tile {address:?} bytes must match sequential rasterisation"
        );
    }

    // A worker snapshot drawing the same band clips equals the caller's
    // committed pixels: the small-batch bytes match the parallel path.
    fn band_region(surface: &[u8], clip: (u32, u32, u32, u32)) -> Vec<u8> {
        let side = TILE_SIZE as usize;
        let (x, y, w, h) = clip;
        let (x, y, w, h) = (x as usize, y as usize, w as usize, h as usize);
        let mut bytes = Vec::with_capacity(w * h * 4);
        for row in y..y + h {
            let start = (row * side + x) * 4;
            bytes.extend_from_slice(&surface[start..start + w * 4]);
        }
        bytes
    }
    let mut worker_engine = Engine::new();
    worker_engine.load_document(&doc).expect("worker document");
    let mut worker = TileRasterSource::spawn_worker(&worker_engine).expect("worker snapshot");
    let side = f64::from(TILE_SIZE);
    let bands: [([i32; 2], (u32, u32, u32, u32), View); 2] = [
        (
            [-1, 0],
            (504, 0, 8, 512),
            View {
                x: side,
                y: 0.,
                zoom: 1.,
            },
        ),
        (
            [-1, 1],
            (504, 0, 8, 88),
            View {
                x: side,
                y: -side,
                zoom: 1.,
            },
        ),
    ];
    for (address, clip, view) in bands {
        let world = [
            f64::from(address[0]) * side,
            f64::from(address[1]) * side,
            side,
            side,
        ];
        let request = TileRequest {
            level: level_index,
            address,
            world,
            options: frame(view, TILE_SIZE as u32, TILE_SIZE as u32),
            pixel_count: u64::from(clip.2) * u64::from(clip.3),
            clip: Some(clip),
            band: true,
        };
        let worker_bytes = worker.rasterize_tile(&request).expect("worker band");
        let surface = level.tile(&address).expect("band tile").surface.bytes();
        assert_eq!(
            worker_bytes,
            band_region(surface, clip),
            "worker snapshot must match caller pixels for {address:?}"
        );
    }
}

#[test]
fn offset_pan_keeps_two_partial_edge_tiles_parallel() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).unwrap();
    let mut source = CountingSource::new(engine);
    let mut renderer = TiledRenderer::new(RenderFeatureFlags {
        rasterize_concurrently: true,
        single_threaded_content_rendering: false,
        worker_limit: Some(2),
    });
    renderer.set_viewport_band_paint(true);

    // Neither visible edge spans a tile. Clipping to the newly exposed
    // columns must keep the parallel policy for this offset viewport.
    for x in [-81., 7., 15., 23., 31.] {
        let options = frame(
            View {
                x,
                y: -93.,
                zoom: 1.,
            },
            1024,
            768,
        );
        let next = instruction(&source.engine, [-x, 93., 1024., 768.], 1.);
        let spawned = source.spawned();
        let direct = source.direct();
        renderer
            .update_with_instruction(&mut source, &options, &next, None)
            .unwrap();
        if x > 0. {
            assert_eq!(renderer.last_committed().len(), 2);
            assert_eq!(source.spawned() - spawned, 2);
            assert_eq!(source.direct(), direct);
        }
    }
}

#[test]
fn checkerboard_phase_is_screen_anchored_under_integer_tile_pans_3531() {
    let doc = serde_json::json!({
        "schemaVersion": 1,
        "id": "d",
        "name": "checker-pan",
        "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
        "nodes": {"r": {
            "id": "r",
            "kind": "rectangle",
            "transform": [1, 0, 0, 1, 140., 20.],
            "width": 48.,
            "height": 18.,
            "fills": [{"kind": "solid", "color": "#115dce"}]
        }}
    })
    .to_string();
    for (width, height) in [(544u32, 64u32), (1024, 64)] {
        for x in [0., -16., -32.] {
            let mut full = Engine::new();
            let mut tiled = Engine::new();
            full.load_document(&doc).unwrap();
            tiled.load_document(&doc).unwrap();
            let mut options = frame(View { x, y: 0., zoom: 1. }, width, height);
            options.checkerboard = true;
            let expected = full.render_unretained(&options).unwrap();
            let actual = tiled.render_tiled_frame(&options, None).unwrap();
            // A screen-anchored checkerboard cannot be baked into world tiles:
            // the tiled entry must certify a full viewport instead of assembling
            // from residency, so its phase stays byte-identical under any pan.
            assert!(actual.exact_viewport, "checkerboard stays screen-anchored");
            assert_eq!(actual.rgba, expected, "viewport {width}x{height} x={x}");
        }
    }
}

fn shared_raster_export_doc() -> String {
    json!({
        "schemaVersion": 15,
        "id": "shared-raster-export",
        "name": "shared raster export",
        "pages": [
            {"id": "cover", "name": "Cover", "children": ["cover-note"], "background": "#ffffff"},
            {"id": "typography", "name": "Typography", "children": ["type-note"], "background": "#eeeeee"}
        ],
        "designSystem": {
            "rasterAssets": {
                "fd-raster:00000000-0000-4000-8000-000000000001": "data:image/png;base64,iVBORw0KGgo="
            }
        },
        "nodes": {
            "cover-note": {
                "id": "cover-note", "kind": "rectangle", "width": 32, "height": 32,
                "transform": [1, 0, 0, 1, 4, 4],
                "fills": [{"kind": "solid", "color": "#ff0000"}]
            },
            "type-note": {
                "id": "type-note", "kind": "rectangle", "width": 32, "height": 32,
                "transform": [1, 0, 0, 1, 8, 8],
                "fills": [{"kind": "solid", "color": "#0000ff"}]
            }
        }
    })
    .to_string()
}

#[test]
fn shared_raster_page_switch_renders_each_page_without_stale_revision() {
    let document = shared_raster_export_doc();
    let mut assembled = Engine::new();
    assembled.load_document(&document).unwrap();
    let mut updated = Engine::new();
    updated.load_document(&document).unwrap();
    for page in ["cover", "typography", "cover", "typography"] {
        let mut options = frame(View { x: 0., y: 0., zoom: 1. }, 64, 64);
        options.page_id = page.into();
        let mut reference = Engine::new();
        reference.load_document(&document).unwrap();
        let expected = reference.render_unretained(&options).unwrap();
        let direct = assembled.render_tiled_frame(&options, None).unwrap();
        assert_eq!(direct.rgba, expected, "assembled {page}");
        let visible = assembled.tiled_visible_tiles(&options).unwrap();
        assert!(!visible.tiles.is_empty(), "visible tiles {page}");
        assert!(visible.tiles.iter().all(|tile| tile.content_revision == assembled.content_revision()));
        let payload = updated.update_tiled_frame(&options, None).unwrap();
        assert_eq!(assemble_rgba(&payload, &options), expected, "updated {page}");
    }
}

struct PrepareMovesRevision {
    inner: CountingSource,
    revision: u64,
}

impl TileRasterizer for PrepareMovesRevision {
    fn rasterize_tile(
        &mut self,
        request: &futureox_design_kernel::tiled_renderer::TileRequest,
    ) -> Result<Vec<u8>, String> {
        self.inner.rasterize_tile(request)
    }
}

impl TileRasterSource for PrepareMovesRevision {
    fn content_revision(&self) -> u64 {
        self.revision
    }

    fn prepare(&mut self, options: &RenderOptions) -> Result<(), String> {
        self.inner.prepare(options)?;
        self.revision += 1;
        Ok(())
    }

    fn spawn_worker(&self) -> Option<Box<dyn TileRasterizer + Send>> {
        self.inner.spawn_worker()
    }
}

#[test]
fn prepare_changing_source_revision_fails_before_rasterizing() {
    let mut engine = Engine::new();
    engine.load_document(&doc()).unwrap();
    let revision = engine.content_revision();
    let mut source = PrepareMovesRevision { inner: CountingSource::new(engine), revision };
    let mut renderer = TiledRenderer::default();
    let options = frame(View { x: 0., y: 0., zoom: 1. }, 512, 512);
    let instruction = instruction(&source.inner.engine, [0., 0., 512., 512.], 1.);
    let error = renderer
        .update_with_instruction(&mut source, &options, &instruction, None)
        .expect_err("prepare moved source revision");
    assert!(error.contains("Raster source revision"), "{error}");
    assert_eq!(source.inner.rasterized(), 0);
    assert_eq!(renderer.resident_tile_count(), 0);
}
