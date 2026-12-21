use crate::source_bitmap_pixels::{Access, Directory};
use std::time::Instant;

const PREFIX: &str = "design-app://app/source-image/";

fn pose_path(root: &std::path::Path, width: u32, height: u32) -> std::path::PathBuf {
    root.join("bitmaps")
        .join(format!("{}-{width}x{height}.png", "ab".repeat(32)))
}

pub(crate) fn pose_file(
    name: &str,
    width: u32,
    height: u32,
) -> (std::path::PathBuf, String, Access) {
    let root = std::env::temp_dir().join(format!("futureox-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let dir = root.join("bitmaps");
    std::fs::create_dir_all(&dir).unwrap();
    let hash = "ab".repeat(32);
    let name = format!("{hash}-{width}x{height}");
    let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
    for (index, pixel) in pixels.chunks_exact_mut(4).enumerate() {
        let x = index % width as usize;
        let y = index / width as usize;
        pixel.copy_from_slice(&[(x * 13 + y * 3) as u8, (y * 5) as u8, 40, 255]);
    }
    std::fs::write(dir.join(format!("{name}.rgba")), &pixels).unwrap();
    let owner = "rotate-pose";
    let directory: Directory = serde_json::from_value(serde_json::json!({
        "owner": owner,
        "directory": dir,
    }))
    .unwrap();
    let access = Access::new(directory);
    let uri = format!("{PREFIX}{owner}/{name}.png?samples=1");
    (root, uri, access)
}

#[test]
fn minified_owned_sketch_bitmap_matches_the_inline_shrink_path() {
    use base64::Engine as _;
    let (root, uri, access) = pose_file("sketch-mip", 24, 18);
    let _ = access.resolve(&uri).unwrap();
    let bitmap = pose_path(&root, 24, 18);
    let pixels = std::fs::read(bitmap.with_extension("rgba")).unwrap();
    let png = crate::export::encode_rgba(24, 18, &pixels).unwrap();
    std::fs::write(&bitmap, &png).unwrap();
    let inline = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    );
    let render = |image: &str, native: bool, sketch: bool, scale: f64, x: f64, width: f64| {
        let mut engine = crate::Engine::new();
        if native {
            engine.set_source_bitmaps(Some(access.clone()));
        }
        let doc = serde_json::json!({
            "schemaVersion":7,"id":"d","name":"Bitmap",
            "pages":[{"id":"p","name":"p","children":["b"],"background":"#ffffff"}],
            "nodes":{"b":{"id":"b","kind":"rectangle","width":24,"height":18,
                "fills":[{"kind":"image","color":"#000000","image":image,"fit":"stretch"}]}},
            "designSystem":{"sketchContainers":{"nodeMetadata":{
                "b":{"bindings":{"sketchSourceBitmap": if sketch { "true" } else { "false" }},"styleRefs":{}}
            }}}
        });
        engine.load_document(&doc.to_string()).unwrap();
        engine
            .render_region_png(&crate::export::RegionRequest {
                page_id: "p".into(),
                scale,
                node_ids: Some(vec!["b".into()]),
                raster_profile: Some(crate::fidelity::RasterProfile::Analytic),
                color_output: None,
                bounds: crate::export::ExportBounds {
                    x,
                    y: 0.,
                    width,
                    height: 18.,
                },
            })
            .unwrap()
    };
    for scale in [1. / 3., 0.35] {
        let from_source = render(&uri, true, true, scale, 0., 24.);
        assert_eq!(from_source, render(&inline, false, true, scale, 0., 24.));
        assert_ne!(from_source, render(&uri, true, false, scale, 0., 24.));
        let full = image::load_from_memory(&from_source).unwrap().into_rgba8();
        let cropped = render(&uri, true, true, scale, 2. / scale, 4. / scale);
        assert_eq!(
            image::load_from_memory(&cropped).unwrap().into_rgba8(),
            image::imageops::crop_imm(&full, 2, 0, 4, full.height()).to_image()
        );
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn rotated_source_bitmap_reads_each_row_once() {
    let image_w = 4096u32;
    let image_h = 3072u32;
    let (root, uri, access) = pose_file("rotate-pose", image_w, image_h);
    let covered = access.resolve(&uri).unwrap().raw(None).unwrap().unwrap();
    covered.cover_rows(0, image_h, None).unwrap();
    let streaming = access.resolve(&uri).unwrap().raw(None).unwrap().unwrap();
    for y in 0..image_h as i32 {
        for x in (0..image_w as i32).step_by(64) {
            assert_eq!(streaming.at(x, y).0, covered.at(x, y).0, "{x},{y}");
        }
    }
    drop(streaming);
    drop(covered);
    assert_eq!(access.sample_accounting().live_resident, 0);
    assert_eq!(access.sample_accounting().live_in_flight, 0);
    let node_w = 960.0f64;
    let node_h = 720.0f64;
    let degrees = 37.0f64;
    let (sin, cos) = degrees.to_radians().sin_cos();
    let cx = node_w / 2.;
    let cy = node_h / 2.;
    let wx = 700.0;
    let wy = 600.0;
    let transform = [
        cos,
        sin,
        -sin,
        cos,
        -cos * cx + sin * cy + wx,
        -sin * cx - cos * cy + wy,
    ];
    let mut doc = serde_json::json!({
        "schemaVersion": 4,
        "id": "d",
        "name": "rotate",
        "pages": [{"id": "p", "name": "Page", "children": ["image"], "background": "#ffffff"}],
        "nodes": {"image": {
            "id": "image",
            "kind": "rectangle",
            "width": node_w,
            "height": node_h,
            "transform": transform,
            "fills": [{"kind": "image", "image": uri, "color": "#ffffff", "fit": "stretch", "opacity": 1}]
        }}
    });
    let mut engine = crate::Engine::new();
    engine.set_source_bitmaps(Some(access.clone()));
    engine.load_document(&doc.to_string()).unwrap();
    let options: crate::RenderOptions = serde_json::from_value(serde_json::json!({
        "pageId": "p",
        "width": 1400,
        "height": 1200,
        "transparent": false,
        "grid": false,
        "view": {"x": 0, "y": 0, "zoom": 1},
        "rasterProfile": "analytic"
    }))
    .unwrap();
    let render_started = Instant::now();
    let frame = engine.render(&options).unwrap();
    let render_ms = render_started.elapsed().as_secs_f64() * 1000.;
    let mut colored = 0u32;
    let mut checksum = 0u64;
    for pixel in frame.chunks_exact(4) {
        checksum = checksum
            .wrapping_mul(16777619)
            .wrapping_add(u64::from(pixel[0]));
        if pixel[0] != 255 || pixel[1] != 255 || pixel[2] != 255 {
            colored += 1;
        }
    }
    let accounting = access.sample_accounting();
    eprintln!(
        "rotated render_ms={render_ms:.3} colored={colored} frame_checksum={checksum} accounting={accounting:?}"
    );
    // Pixel oracle from the two-line sampler on desktop-dev, same fixture,
    // before this windowed read: 693361 colored, checksum below, 1992 ms.
    assert_eq!(colored, 693361);
    assert_eq!(checksum, 11075008231204584046);
    assert!(accounting.span_loads >= 1);
    assert!(
        accounting.row_reads < 20_000,
        "row reads {}",
        accounting.row_reads
    );
    assert_eq!(accounting.live_resident, 0);
    assert_eq!(accounting.live_in_flight, 0);
    assert!(accounting.peak_in_flight > 0);
    assert!(accounting.peak_in_flight <= 64 * 1024 * 1024);
    assert!(accounting.peak_resident <= 64 * 1024 * 1024 + 2 * image_w as usize * 4);
    let (sin, cos) = (-24.0f64).to_radians().sin_cos();
    doc["nodes"]["image"]["transform"] = serde_json::json!([
        cos,
        sin,
        -sin,
        cos,
        -cos * cx + sin * cy + wx,
        -sin * cx - cos * cy + wy,
    ]);
    let loads = access.sample_accounting().span_loads;
    engine.load_document(&doc.to_string()).unwrap();
    let again = Instant::now();
    let turned = engine.render(&options).unwrap();
    let again_ms = again.elapsed().as_secs_f64() * 1000.;
    let mut turned_sum = 0u64;
    for pixel in turned.chunks_exact(4) {
        turned_sum = turned_sum
            .wrapping_mul(16777619)
            .wrapping_add(u64::from(pixel[0]));
    }
    eprintln!("turned render_ms={again_ms:.3} frame_checksum={turned_sum}");
    assert_ne!(turned_sum, checksum);
    assert_eq!(access.sample_accounting().span_loads, loads + 1);
    assert_eq!(access.sample_accounting().live_resident, 0);
    doc["nodes"]["image"]["transform"] = serde_json::json!([1, 0, 0, 1, 40, 30]);
    doc["nodes"]["image"]["width"] = serde_json::json!(320);
    doc["nodes"]["image"]["height"] = serde_json::json!(240);
    let before = access.sample_accounting();
    engine.load_document(&doc.to_string()).unwrap();
    let aligned_options: crate::RenderOptions = serde_json::from_value(serde_json::json!({
        "pageId": "p", "width": 400, "height": 300, "transparent": false, "grid": false,
        "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": "analytic"
    }))
    .unwrap();
    engine.render(&aligned_options).unwrap();
    let aligned = access.sample_accounting();
    assert_eq!(
        aligned.span_loads, before.span_loads,
        "axis-aligned paint must not read the whole image into a window"
    );
    assert!(aligned.row_reads - before.row_reads < 8_000);
    assert_eq!(aligned.live_resident, 0);
    let _ = std::fs::remove_dir_all(root);
}
