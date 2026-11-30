//! Live zoom/pan trace on the CPU analytic path.
//!
//! The host decides which camera to ask for. This trace checks that a raster
//! of the camera under the pointer is not the pre-pan picture, and that a
//! continuous zoom-in stretch of the first picture is a different image from
//! a direct sample. Linux CPU only. Not Metal, Electron, or a hardware WebGPU
//! frame, and not a 33 ms promise.
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::zoom_in_preview::{compose_zoom_in_preview, SampledPicture};
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::json;
use std::time::Instant;

fn document() -> String {
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    for index in 0..48 {
        let id = format!("n{index}");
        children.push(id.clone());
        nodes.insert(
            id.clone(),
            json!({
                "id": id,
                "kind": "rectangle",
                "transform": [1.0, 0.0, 0.0, 1.0, (index % 8) as f64 * 36.0, (index / 8) as f64 * 28.0],
                "width": 18.0,
                "height": 14.0,
                "fills": [{ "kind": "solid", "color": if index % 2 == 0 { "#1d4ed8" } else { "#b91c1c" } }],
            }),
        );
    }
    json!({
        "schemaVersion": 1,
        "id": "zoom-pan-follow",
        "name": "zoom-pan-follow",
        "pages": [{ "id": "p", "name": "p", "background": "#ffffff", "children": children }],
        "nodes": nodes,
    })
    .to_string()
}

fn frame(view: View) -> RenderOptions {
    RenderOptions {
        page_id: "p".into(),
        width: 240,
        height: 160,
        view,
        transparent: false,
        grid: false,
        pixel_preview: None,
        animation: None,
        raster_profile: RasterProfile::Analytic,
        interactive_effects: false,
        checkerboard: false,
    }
}

fn strong_delta(a: &[u8], b: &[u8]) -> usize {
    a.chunks_exact(4)
        .zip(b.chunks_exact(4))
        .filter(|(p, q)| p.iter().zip(*q).any(|(x, y)| x.abs_diff(*y) >= 40))
        .count()
}

fn render(engine: &mut Engine, view: View) -> (Vec<u8>, f64) {
    let started = Instant::now();
    let bytes = engine.render_unretained(&frame(view)).expect("render");
    (bytes, started.elapsed().as_secs_f64() * 1000.0)
}

#[test]
fn zoom_out_pan_and_zoom_in_stretch_are_visible_on_the_cpu_path() {
    let mut engine = Engine::new();
    engine.load_document(&document()).expect("document");
    let warm = View { x: 0.0, y: 0.0, zoom: 2.0 };
    let _ = render(&mut engine, warm);
    let (zoomed_out, zoom_out_ms) = render(&mut engine, View { x: 40.0, y: 20.0, zoom: 1.0 });
    let panned_camera = View { x: -180.0, y: 20.0, zoom: 1.0 };
    let (panned, pan_ms) = render(&mut engine, panned_camera);
    let mut fresh = Engine::new();
    fresh.load_document(&document()).expect("document");
    let (direct, direct_ms) = render(&mut fresh, panned_camera);
    let moved = strong_delta(&zoomed_out, &panned);
    assert!(
        moved > 200,
        "a large pan must change the picture, not replay the pre-pan frame ({moved})"
    );
    assert_eq!(panned, direct, "the panned raster is the live camera");
    let (close, close_ms) = render(&mut engine, View { x: 0.0, y: 0.0, zoom: 1.0 });
    let (far, far_ms) = render(&mut engine, View { x: -120.0, y: -80.0, zoom: 4.0 });
    let picture = |view: View| SampledPicture {
        world_x: -view.x / view.zoom,
        world_y: -view.y / view.zoom,
        world_w: 240.0 / view.zoom,
        world_h: 160.0 / view.zoom,
    };
    let stretched = compose_zoom_in_preview(
        &picture(View { x: 0.0, y: 0.0, zoom: 1.0 }),
        &close,
        240,
        160,
        &[],
        &picture(View { x: -120.0, y: -80.0, zoom: 4.0 }),
        240,
        160,
    )
    .expect("stretch");
    let blur = strong_delta(&stretched, &far);
    assert!(
        blur > 64,
        "stretching the zoom-1 picture to zoom 4 is not the direct sample ({blur})"
    );
    eprintln!(
        "zoom-pan trace cpu analytic 240x160 zoom_out_ms={zoom_out_ms:.3} pan_ms={pan_ms:.3} direct_pan_ms={direct_ms:.3} moved_pixels={moved} zoom_in_ms={close_ms:.3}/{far_ms:.3} stretch_pixels={blur}"
    );
    let repeats = std::env::var("ZOOM_PAN_LOOPS")
        .ok()
        .and_then(|value| value.parse::<u32>().ok())
        .unwrap_or(1);
    for _ in 1..repeats {
        let _ = render(&mut engine, View { x: 40.0, y: 20.0, zoom: 1.0 });
        let _ = render(&mut engine, panned_camera);
        let _ = render(&mut engine, View { x: -120.0, y: -80.0, zoom: 4.0 });
    }
}
