//! Regression tests for #6732 (Sketch rotated child standalone export honoring
//! ancestor frame clip) and #6736 (`117.sketch` Ellipse 39 exact stroke width
//! and zero extra-column alpha at 1x/2x PNG/JPEG).

use crate::{
    Engine,
    export::{ExportBounds, RegionRequest},
    export_formats::transcode,
    fidelity::RasterProfile,
    interop::import_sketch_report,
    stroke_geometry,
};
use serde_json::json;
use std::path::Path;

fn rotated_center_transform(cx: f64, cy: f64, w: f64, h: f64, degrees: f64) -> [f64; 6] {
    let rad = degrees.to_radians();
    let (sin, cos) = rad.sin_cos();
    let hx = w * 0.5;
    let hy = h * 0.5;
    let tx = cx - (cos * hx - sin * hy);
    let ty = cy - (sin * hx + cos * hy);
    [cos, sin, -sin, cos, tx, ty]
}

fn issue_6732_document(clip: bool, sketch_origin: bool) -> serde_json::Value {
    // Issue #6732 geometry: 230x70 parent frame, 89x70 green rect at local (113, 3)
    // rotated 17 degrees around its center (157.5, 38.0).
    let transform = rotated_center_transform(157.5, 38.0, 89.0, 70.0, 17.0);
    let mut doc = json!({
        "schemaVersion": 40,
        "id": "issue-6732",
        "name": "Issue 6732 Rotated Child Clip",
        "pages": [{
            "id": "page-1",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["parent"]
        }],
        "nodes": {
            "parent": {
                "id": "parent",
                "kind": "frame",
                "name": "Scroll Frame",
                "width": 230.0,
                "height": 70.0,
                "clip": clip,
                "fills": [{"kind": "solid", "color": "#ffffff", "visible": true, "opacity": 1.0}],
                "strokes": [{"paint": {"kind": "solid", "color": "#ff0000", "visible": true, "opacity": 1.0}, "width": 4.0, "visible": true}],
                "opacity": 0.5,
                "children": ["green"]
            },
            "green": {
                "id": "green",
                "kind": "rectangle",
                "name": "QA green",
                "width": 89.0,
                "height": 70.0,
                "transform": transform,
                "fills": [{"kind": "solid", "color": "#00ff00", "visible": true, "opacity": 1.0}]
            }
        }
    });
    if sketch_origin {
        doc["designSystem"] = json!({
            "sketchContainers": {
                "sketchCurrentPageId": "page-1"
            }
        });
    }
    doc
}

fn alpha_area(image: &image::RgbaImage) -> u64 {
    let sum: u64 = image.pixels().map(|p| u64::from(p[3])).sum();
    (sum + 127) / 255
}

#[test]
fn sketch_rotated_child_standalone_export_honors_parent_frame_clip_6732() {
    let doc = issue_6732_document(true, true);
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).expect("load doc");

    // 1x clipped PNG: 107x70, alpha sum / 255 ~= 5726 (not unclipped 6230),
    // and zero leaked white fill or red stroke from the parent frame.
    let png_1x = engine
        .render_region_png(&RegionRequest {
            page_id: "page-1".into(),
            bounds: ExportBounds {
                x: 104.0,
                y: 0.0,
                width: 107.0,
                height: 70.0,
            },
            scale: 1.0,
            node_ids: Some(vec!["green".into()]),
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .expect("render 1x clipped png");
    let img_1x = image::load_from_memory(&png_1x)
        .expect("decode 1x png")
        .into_rgba8();
    assert_eq!(img_1x.dimensions(), (107, 70));
    let clipped_area = alpha_area(&img_1x);
    assert!(
        (5725..=5727).contains(&clipped_area),
        "clipped alpha area should match Sketch (~5726), got {clipped_area}"
    );
    for pixel in img_1x.pixels() {
        if pixel[3] > 0 {
            assert_eq!(pixel[0], 0, "parent white/red paint must not leak");
            assert_eq!(pixel[2], 0, "parent white paint must not leak");
            assert!(pixel[1] >= 250, "child green fill must stay at full opacity");
        }
    }

    // Even over the wider unclipped bounding box, pixels outside y in [0, 70)
    // must be completely transparent (proving actual geometry clipping).
    let wide_1x = engine
        .render_region_png(&RegionRequest {
            page_id: "page-1".into(),
            bounds: ExportBounds {
                x: 104.0,
                y: -9.0,
                width: 107.0,
                height: 94.0,
            },
            scale: 1.0,
            node_ids: Some(vec!["green".into()]),
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .expect("render wide clipped png");
    let img_wide = image::load_from_memory(&wide_1x)
        .expect("decode wide png")
        .into_rgba8();
    assert_eq!(img_wide.dimensions(), (107, 94));
    for y in 0..9u32 {
        for x in 0..107u32 {
            assert_eq!(
                img_wide.get_pixel(x, y)[3],
                0,
                "top clipped region (x={x}, y={y}) must stay transparent"
            );
        }
    }
    for y in 79..94u32 {
        for x in 0..107u32 {
            assert_eq!(
                img_wide.get_pixel(x, y)[3],
                0,
                "bottom clipped region (x={x}, y={y}) must stay transparent"
            );
        }
    }
    assert_eq!(alpha_area(&img_wide), clipped_area);

    // 2x clipped PNG & JPEG: 212x140.
    let png_2x = engine
        .render_region_png(&RegionRequest {
            page_id: "page-1".into(),
            bounds: ExportBounds {
                x: 104.5,
                y: 0.0,
                width: 106.0,
                height: 70.0,
            },
            scale: 2.0,
            node_ids: Some(vec!["green".into()]),
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .expect("render 2x clipped png");
    let img_2x = image::load_from_memory(&png_2x)
        .expect("decode 2x png")
        .into_rgba8();
    assert_eq!(img_2x.dimensions(), (212, 140));

    let jpg_1x = transcode(&png_1x, "jpeg", 1.0).expect("transcode 1x jpeg");
    assert_eq!(
        image::load_from_memory(&jpg_1x)
            .expect("decode 1x jpeg")
            .into_rgba8()
            .dimensions(),
        (107, 70)
    );
    let jpg_2x = transcode(&png_2x, "jpeg", 2.0).expect("transcode 2x jpeg");
    assert_eq!(
        image::load_from_memory(&jpg_2x)
            .expect("decode 2x jpeg")
            .into_rgba8()
            .dimensions(),
        (212, 140)
    );

    // Verify parent frame properties were atomically restored after export.
    let restored_parent = engine
        .authored_document()
        .expect("doc")
        .nodes
        .get("parent")
        .expect("parent");
    assert_eq!(restored_parent.fills.len(), 1);
    assert_eq!(restored_parent.strokes.len(), 1);
    assert!((restored_parent.opacity - 0.5).abs() < 1e-12);

    // Unclipped Sketch control (clip: false): 107x94, alpha sum / 255 = 6230.
    let unclipped_doc = issue_6732_document(false, true);
    engine
        .load_document(&unclipped_doc.to_string())
        .expect("load unclipped doc");
    let unclipped_1x = engine
        .render_region_png(&RegionRequest {
            page_id: "page-1".into(),
            bounds: ExportBounds {
                x: 104.0,
                y: -9.0,
                width: 107.0,
                height: 94.0,
            },
            scale: 1.0,
            node_ids: Some(vec!["green".into()]),
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .expect("render unclipped control");
    let img_unclipped = image::load_from_memory(&unclipped_1x)
        .expect("decode unclipped")
        .into_rgba8();
    assert_eq!(img_unclipped.dimensions(), (107, 94));
    let unclipped_area = alpha_area(&img_unclipped);
    assert!(
        (6229..=6231).contains(&unclipped_area),
        "unclipped control alpha area should equal 89*70=6230, got {unclipped_area}"
    );

    // Non-Sketch control: plain document without Sketch metadata keeps unclipped
    // selection isolation unless clipAncestors is explicitly enabled.
    let plain_doc = issue_6732_document(true, false);
    engine
        .load_document(&plain_doc.to_string())
        .expect("load plain doc");
    let plain_default = engine
        .render_region_png(&RegionRequest {
            page_id: "page-1".into(),
            bounds: ExportBounds {
                x: 104.0,
                y: -9.0,
                width: 107.0,
                height: 94.0,
            },
            scale: 1.0,
            node_ids: Some(vec!["green".into()]),
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .expect("render plain default");
    let plain_area = alpha_area(
        &image::load_from_memory(&plain_default)
            .expect("decode plain")
            .into_rgba8(),
    );
    assert!(
        (6229..=6231).contains(&plain_area),
        "plain non-Sketch document must keep unclipped selection isolation, got {plain_area}"
    );
}

#[test]
fn sketch_117_ellipse_39_exports_exact_20x24_and_40x48_without_extra_column_6736() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../testing/fixtures/user-regression-20261109/117.sketch");
    let bytes = std::fs::read(&fixture).expect("read 117.sketch fixture");
    let doc = import_sketch_report(&bytes).expect("import 117.sketch").document;
    let ellipse_id = "529867C8-3A79-4962-A0E0-232869FB114D";
    let ellipse = doc.nodes.get(ellipse_id).expect("Ellipse 39 present");
    let page_id = doc.pages[0].id.clone();

    // Exact stroke_geometry must produce width 20.0 ([-2.0, 18.0]), not 20.0512.
    let node_json = serde_json::to_string(ellipse).expect("serialize ellipse");
    let contours: Vec<Vec<Vec<crate::math::Point>>> =
        serde_json::from_str(&stroke_geometry(&node_json).expect("stroke_geometry"))
            .expect("parse contours");
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
    );
    for stroke_contours in &contours {
        for poly in stroke_contours {
            for p in poly {
                min_x = min_x.min(p.x);
                max_x = max_x.max(p.x);
                min_y = min_y.min(p.y);
                max_y = max_y.max(p.y);
            }
        }
    }
    assert!(
        (min_x - (-2.0)).abs() < 1e-9 && (max_x - 18.0).abs() < 1e-9,
        "Ellipse 39 local stroke x bounds must be [-2, 18], got [{min_x}, {max_x}]"
    );
    assert!(
        (min_y - (-2.0)).abs() < 1e-9 && (max_y - 22.018805419).abs() < 1e-5,
        "Ellipse 39 local stroke y bounds must be [-2, ~22.0188], got [{min_y}, {max_y}]"
    );

    let font_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
    let font_bytes = std::fs::read(&font_path).expect("read default test font");
    let mut engine = Engine::new();
    engine.load_font(&font_bytes).expect("load default font");
    engine
        .load_document(&serde_json::to_string(&doc).expect("serialize doc"))
        .expect("load 117.sketch");

    // 1x probe over 21x25: extra column 20 (previously maxAlpha=39) and extra
    // bottom row 24 must BOTH have zero alpha, matching Sketch's 20x24 output.
    let probe_1x = engine
        .render_region_png(&RegionRequest {
            page_id: page_id.clone(),
            bounds: ExportBounds {
                x: 1031.0,
                y: 880.0,
                width: 21.0,
                height: 25.0,
            },
            scale: 1.0,
            node_ids: Some(vec![ellipse_id.into()]),
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .expect("render 1x probe");
    let img_1x = image::load_from_memory(&probe_1x)
        .expect("decode 1x probe")
        .into_rgba8();
    assert_eq!(img_1x.dimensions(), (21, 25));
    let col20_max = (0..25u32).map(|y| img_1x.get_pixel(20, y)[3]).max().unwrap();
    let row24_max = (0..21u32).map(|x| img_1x.get_pixel(x, 24)[3]).max().unwrap();
    assert_eq!(col20_max, 0, "1x column 20 must have zero alpha");
    assert_eq!(row24_max, 0, "1x row 24 must have zero alpha");
    let col19_max = (0..24u32).map(|y| img_1x.get_pixel(19, y)[3]).max().unwrap();
    assert!(col19_max > 0, "1x column 19 must still contain arc ink");

    // 2x probe over 41x49: extra column 40 (previously maxAlpha=45) and extra
    // bottom row 48 must BOTH have zero alpha, matching Sketch's 40x48 output.
    let probe_2x = engine
        .render_region_png(&RegionRequest {
            page_id: page_id.clone(),
            bounds: ExportBounds {
                x: 1031.0,
                y: 880.0,
                width: 20.5,
                height: 24.5,
            },
            scale: 2.0,
            node_ids: Some(vec![ellipse_id.into()]),
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .expect("render 2x probe");
    let img_2x = image::load_from_memory(&probe_2x)
        .expect("decode 2x probe")
        .into_rgba8();
    assert_eq!(img_2x.dimensions(), (41, 49));
    let col40_max = (0..49u32).map(|y| img_2x.get_pixel(40, y)[3]).max().unwrap();
    let row48_max = (0..41u32).map(|x| img_2x.get_pixel(x, 48)[3]).max().unwrap();
    assert_eq!(col40_max, 0, "2x column 40 must have zero alpha");
    assert_eq!(row48_max, 0, "2x row 48 must have zero alpha");
    let col39_max = (0..48u32).map(|y| img_2x.get_pixel(39, y)[3]).max().unwrap();
    assert!(col39_max > 0, "2x column 39 must still contain arc ink");

    // Verify exact 1x (20x24) and 2x (40x48) PNG and JPEG outputs.
    for (scale, expected) in [(1.0, (20, 24)), (2.0, (40, 48))] {
        let png = engine
            .render_region_png(&RegionRequest {
                page_id: page_id.clone(),
                bounds: ExportBounds {
                    x: 1031.0,
                    y: 880.0,
                    width: 20.0,
                    height: 24.0,
                },
                scale,
                node_ids: Some(vec![ellipse_id.into()]),
                raster_profile: Some(RasterProfile::Analytic),
                color_output: None,
            })
            .expect("render exact ellipse png");
        assert_eq!(
            image::load_from_memory(&png)
                .expect("decode png")
                .into_rgba8()
                .dimensions(),
            expected
        );
        let jpg = transcode(&png, "jpeg", scale).expect("transcode jpeg");
        assert_eq!(
            image::load_from_memory(&jpg)
                .expect("decode jpeg")
                .into_rgba8()
                .dimensions(),
            expected
        );
    }
}
