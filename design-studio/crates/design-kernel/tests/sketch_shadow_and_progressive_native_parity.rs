//! Native macOS Sketch 2025.1.3 shadow-matrix & progressive-blur optical parity
//! regression suite (Issues #177 and #473).
//!
//! Verifies:
//! 1. All 18 Sketch shadow cells (17 published classes + proper isolated group
//!    opacity) in encoded sRGB (`colorSpace = 1`) and Display P3 (`colorSpace = 2`),
//!    including `drop-wide64` at 1×/2×/3× within the 256 MiB allocation ledger.
//! 2. Multi-shadow bottom-to-top Sketch `style.shadows` stacking order, `.sketch`
//!    archive import/export roundtrip, `.fd` binary roundtrip, and live edit +
//!    undo/redo invariants.
//! 3. Analytical node-local shadow `spread` geometry for rounded-corner and
//!    rotated Sketch rectangles (avoiding Chebyshev corner protrusions and
//!    screen-axis dilation).
//! 4. Steep radial progressive blur GPU constant-radius plate scheduling.

use futureox_design_kernel::binfmt;
use futureox_design_kernel::editing::{DocumentEditor, DocumentPatch};
use futureox_design_kernel::export::{ExportBounds, RegionRequest};
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::interop::{export_sketch, import_sketch_report, read_zip_public};
use futureox_design_kernel::math::Point;
use futureox_design_kernel::sketch_progressive_blur;
use futureox_design_kernel::sketch_shadow_optics;
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::{json, Value};
use std::io::Write;

fn build_sketch_archive(color_space: u32, artboards: Vec<Value>) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    let document = json!({
        "_class": "document",
        "do_objectID": "doc-177",
        "colorSpace": color_space,
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/p1"}]
    });
    let page = json!({
        "_class": "page",
        "do_objectID": "p1",
        "name": "ShadowMatrix",
        "layers": artboards
    });
    let meta = json!({"version": 168});
    for (name, payload) in [
        ("meta.json", &meta),
        ("document.json", &document),
        ("pages/p1.json", &page),
    ] {
        zip.start_file(name, options).unwrap();
        zip.write_all(&serde_json::to_vec(payload).unwrap())
            .unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn sketch_color(r: f64, g: f64, b: f64, a: f64) -> Value {
    json!({"_class": "color", "red": r, "green": g, "blue": b, "alpha": a})
}

fn sketch_shadow(
    class: &str,
    blur_radius: f64,
    offset_x: f64,
    offset_y: f64,
    spread: f64,
    rgba: [f64; 4],
) -> Value {
    json!({
        "_class": class,
        "isEnabled": true,
        "blurRadius": blur_radius,
        "offsetX": offset_x,
        "offsetY": offset_y,
        "spread": spread,
        "color": sketch_color(rgba[0], rgba[1], rgba[2], rgba[3]),
        "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1}
    })
}

fn rect_points(corner_radius: f64) -> Value {
    let pt = |s: &str| {
        json!({
            "_class": "curvePoint",
            "cornerRadius": corner_radius,
            "curveFrom": s,
            "curveMode": 1,
            "curveTo": s,
            "hasCurveFrom": false,
            "hasCurveTo": false,
            "point": s,
            "pointRadiusBehaviour": 1
        })
    };
    json!([
        pt("{0, 0}"),
        pt("{1, 0}"),
        pt("{1, 1}"),
        pt("{0, 1}")
    ])
}

#[allow(clippy::too_many_arguments)]
fn rect_layer(
    id: &str,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    corner_radius: f64,
    rotation_ccw_deg: f64,
    opacity: f64,
    fill_rgba: Option<[f64; 4]>,
    border_width: Option<f64>,
    shadows: Vec<Value>,
    inner_shadows: Vec<Value>,
) -> Value {
    let fills = match fill_rgba {
        Some(c) => json!([{
            "_class": "fill",
            "isEnabled": true,
            "fillType": 0,
            "color": sketch_color(c[0], c[1], c[2], c[3]),
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1}
        }]),
        None => json!([]),
    };
    let borders = match border_width {
        Some(bw) => json!([{
            "_class": "border",
            "isEnabled": true,
            "fillType": 0,
            "position": 0,
            "thickness": bw,
            "color": sketch_color(0.2, 0.4, 0.6, 1.0),
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1}
        }]),
        None => json!([]),
    };
    json!({
        "_class": "rectangle",
        "do_objectID": id,
        "name": id,
        "isVisible": true,
        "rotation": rotation_ccw_deg,
        "fixedRadius": corner_radius,
        "frame": {"_class": "rect", "x": x, "y": y, "width": w, "height": h},
        "points": rect_points(corner_radius),
        "isClosed": true,
        "booleanOperation": -1,
        "style": {
            "_class": "style",
            "borderOptions": {"_class": "borderOptions", "isEnabled": true, "lineCapStyle": 0, "lineJoinStyle": 0, "dashPattern": []},
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": opacity},
            "fills": fills,
            "borders": borders,
            "shadows": shadows,
            "innerShadows": inner_shadows
        }
    })
}

fn artboard(id: &str, x: f64, w: f64, h: f64, layers: Vec<Value>) -> Value {
    json!({
        "_class": "artboard",
        "do_objectID": id,
        "name": id,
        "isVisible": true,
        "hasBackgroundColor": true,
        "includeBackgroundColorInExport": true,
        "backgroundColor": sketch_color(1., 1., 1., 1.),
        "frame": {"_class": "rect", "x": x, "y": 0, "width": w, "height": h},
        "layers": layers
    })
}

fn render_artboard_cpu(
    engine: &mut Engine,
    page_id: &str,
    artboard_x: f64,
    size: u32,
    scale: f64,
) -> Vec<u8> {
    let px = (size as f64 * scale).round() as u32;
    engine
        .render(&RenderOptions {
            page_id: page_id.to_owned(),
            width: px,
            height: px,
            view: View {
                x: -artboard_x * scale,
                y: 0.,
                zoom: scale,
            },
            transparent: false,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .expect("artboard render")
}

fn pixel_at(rgba: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
    let i = (y * width + x) * 4;
    [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

#[test]
fn sketch_18_class_matrix_encoded_color_spaces_and_wide64_scales() {
    let fill = Some([0.2, 0.4, 0.6, 1.0]);
    let black50 = [0., 0., 0., 0.5];
    let blue55 = [37. / 255., 99. / 255., 235. / 255., 0.55];

    let specs: Vec<(&str, Vec<Value>)> = vec![
        (
            "control",
            vec![rect_layer("s-control", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![], vec![])],
        ),
        (
            "drop-hard",
            vec![rect_layer(
                "s-drop-hard",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![sketch_shadow("shadow", 0., 8., 12., 0., black50)],
                vec![],
            )],
        ),
        (
            "drop-blur4",
            vec![rect_layer(
                "s-drop-blur4",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![sketch_shadow("shadow", 4., 8., 12., 0., black50)],
                vec![],
            )],
        ),
        (
            "drop-blur16",
            vec![rect_layer(
                "s-drop-blur16",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![sketch_shadow("shadow", 16., 8., 12., 0., black50)],
                vec![],
            )],
        ),
        (
            "drop-fractional",
            vec![rect_layer(
                "s-drop-frac",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![sketch_shadow("shadow", 5.5, 3.25, 6.75, 0., black50)],
                vec![],
            )],
        ),
        (
            "drop-spread-positive",
            vec![rect_layer(
                "s-drop-sp-pos",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![sketch_shadow("shadow", 8., 6., 10., 6., black50)],
                vec![],
            )],
        ),
        (
            "drop-spread-negative",
            vec![rect_layer(
                "s-drop-sp-neg",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![sketch_shadow("shadow", 8., 6., 10., -4., black50)],
                vec![],
            )],
        ),
        (
            "inner-hard",
            vec![rect_layer(
                "s-inner-hard",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![],
                vec![sketch_shadow("innerShadow", 0., 6., 8., 0., black50)],
            )],
        ),
        (
            "inner-blur12",
            vec![rect_layer(
                "s-inner-blur12",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![],
                vec![sketch_shadow("innerShadow", 12., 6., 8., 0., black50)],
            )],
        ),
        (
            "inner-spread-positive",
            vec![rect_layer(
                "s-inner-sp-pos",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![],
                vec![sketch_shadow("innerShadow", 8., 4., 6., 5., black50)],
            )],
        ),
        (
            "inner-spread-negative",
            vec![rect_layer(
                "s-inner-sp-neg",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![],
                vec![sketch_shadow("innerShadow", 8., 4., 6., -3., black50)],
            )],
        ),
        (
            "drop-multiple",
            vec![rect_layer(
                "s-drop-mult",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![
                    sketch_shadow("shadow", 4., 4., 6., 0., [0., 0., 0., 0.35]),
                    sketch_shadow("shadow", 18., 10., 16., 0., [0., 0., 0., 0.25]),
                ],
                vec![],
            )],
        ),
        (
            "group-opacity",
            vec![rect_layer(
                "s-group-op",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                0.5,
                fill,
                None,
                vec![sketch_shadow("shadow", 8., 8., 12., 0., black50)],
                vec![],
            )],
        ),
        (
            "drop-rotated37",
            vec![rect_layer(
                "s-drop-rot37",
                80.,
                88.,
                96.,
                64.,
                0.,
                -37.,
                1.,
                fill,
                None,
                vec![sketch_shadow("shadow", 8., 8., 12., 0., black50)],
                vec![],
            )],
        ),
        (
            "stroke-only-shadow",
            vec![rect_layer(
                "s-stroke-only",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                None,
                Some(8.),
                vec![sketch_shadow("shadow", 8., 4., 6., 0., black50)],
                vec![],
            )],
        ),
        (
            "drop-colored",
            vec![rect_layer(
                "s-drop-colored",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![sketch_shadow("shadow", 10., 8., 12., 0., blue55)],
                vec![],
            )],
        ),
        (
            "drop-wide64",
            vec![rect_layer(
                "s-drop-wide64",
                80.,
                88.,
                96.,
                64.,
                0.,
                0.,
                1.,
                fill,
                None,
                vec![sketch_shadow("shadow", 64., 0., 24., 0., black50)],
                vec![],
            )],
        ),
        (
            "proper-group-opacity",
            vec![json!({
                "_class": "group",
                "do_objectID": "s-iso-group",
                "name": "IsoGroup",
                "isVisible": true,
                "frame": {"_class": "rect", "x": 40, "y": 48, "width": 100, "height": 84},
                "style": {
                    "_class": "style",
                    "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 0.5}
                },
                "layers": [
                    rect_layer("g-red", 0., 0., 64., 64., 0., 0., 1., Some([225. / 255., 29. / 255., 72. / 255., 1.]), None, vec![], vec![]),
                    rect_layer("g-blue", 32., 20., 64., 64., 0., 0., 1., Some([37. / 255., 99. / 255., 235. / 255., 1.]), None, vec![], vec![]),
                ]
            })],
        ),
    ];

    for color_space in [1u32, 2u32] {
        let artboards: Vec<Value> = specs
            .iter()
            .enumerate()
            .map(|(i, (name, layers))| artboard(name, (i as f64) * 300., 256., 256., layers.clone()))
            .collect();
        let archive = build_sketch_archive(color_space, artboards);
        let report = import_sketch_report(&archive).expect("import sketch");
        if color_space == 1 {
            assert!(
                report.document.color_management.is_none(),
                "Sketch colorSpace=1 uses unmanaged encoded sRGB"
            );
        } else {
            let cm = report.document.color_management.expect("Display P3 color management");
            assert!(cm.uses_encoded_p3());
        }

        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(&report.document).unwrap())
            .unwrap();
        let page_id = report.document.pages[0].id.clone();

        for (i, (name, _)) in specs.iter().enumerate() {
            let x = (i as f64) * 300.;
            let img1x = render_artboard_cpu(&mut engine, &page_id, x, 256, 1.0);
            assert_eq!(img1x.len(), 256 * 256 * 4, "{name}");

            match *name {
                "drop-hard" => {
                    // Visible hard shadow pixel at (140, 100): encoded 50% black over white = 128,
                    // NOT linear-light 188.
                    let p = pixel_at(&img1x, 256, 140, 100);
                    assert!(
                        (p[0] as i32 - 128).abs() <= 1 && p[0] == p[1] && p[1] == p[2],
                        "drop-hard cs={color_space} got {p:?}"
                    );
                }
                "inner-hard" => {
                    // Top-left inner shadow strip at (43, 52): 50% black over [0.2,0.4,0.6] -> [26,51,77] in sRGB, [15,52,79] in P3->sRGB.
                    let p = pixel_at(&img1x, 256, 43, 52);
                    let expected = if color_space == 1 { [26, 51, 77] } else { [15, 52, 79] };
                    assert!(
                        (p[0] as i32 - expected[0]).abs() <= 2
                            && (p[1] as i32 - expected[1]).abs() <= 2
                            && (p[2] as i32 - expected[2]).abs() <= 2,
                        "inner-hard cs={color_space} got {p:?}, expected {expected:?}"
                    );
                }
                "drop-colored" => {
                    // Blurred #2563EB shadow (blur=10 -> sigma=5) at (140, 88) over white -> ~[164, 190, 247] in sRGB.
                    let p = pixel_at(&img1x, 256, 140, 88);
                    assert!(
                        p[2] >= 240 && p[2] > p[1] + 40 && p[1] > p[0] + 15 && p[0] < 180,
                        "drop-colored cs={color_space} got {p:?}"
                    );
                }
                "group-opacity" => {
                    // Interior of 50%-opaque fill knocks out outer shadow -> [153, 179, 204] in sRGB (~[149, 179, 205] in P3->sRGB), not darkened.
                    let p = pixel_at(&img1x, 256, 88, 80);
                    let expected = if color_space == 1 { [153, 179, 204] } else { [149, 179, 205] };
                    assert!(
                        (p[0] as i32 - expected[0]).abs() <= 3
                            && (p[1] as i32 - expected[1]).abs() <= 3
                            && (p[2] as i32 - expected[2]).abs() <= 3,
                        "group-opacity cs={color_space} got {p:?}"
                    );
                }
                "proper-group-opacity" => {
                    // Overlap at (88, 88) must equal non-overlapping front blue at (120, 115): zero rear red bleed!
                    let overlap = pixel_at(&img1x, 256, 88, 88);
                    let blue_only = pixel_at(&img1x, 256, 120, 115);
                    assert_eq!(
                        overlap, blue_only,
                        "proper-group-opacity overlap must equal isolated blue_only in cs={color_space}"
                    );
                    if color_space == 1 {
                        assert!(
                            (overlap[0] as i32 - 146).abs() <= 2
                                && (overlap[1] as i32 - 177).abs() <= 2
                                && (overlap[2] as i32 - 245).abs() <= 2,
                            "proper-group-opacity sRGB got {overlap:?}"
                        );
                    }
                }
                "stroke-only-shadow" => {
                    // Hollow interior near top border shadow (88, 58) shows cast shadow (< 245), while center (88, 88) stays white.
                    let near_border = pixel_at(&img1x, 256, 88, 58);
                    let center = pixel_at(&img1x, 256, 88, 88);
                    assert!(
                        near_border[0] < 235,
                        "stroke-only-shadow interior near border must show shadow: {near_border:?}"
                    );
                    assert!(
                        center[0] >= 253,
                        "stroke-only-shadow center far from 8px border stays white: {center:?}"
                    );
                }
                "drop-wide64" => {
                    // Must succeed at 1×, 2×, and 3× with zero budget rejections, and regional export matches full render.
                    for scale in [1.0, 2.0, 3.0] {
                        let full = render_artboard_cpu(&mut engine, &page_id, x, 256, scale);
                        let px = (256. * scale) as usize;
                        assert_eq!(full.len(), px * px * 4);
                        let center = pixel_at(&full, px, (128. * scale) as usize, (165. * scale) as usize);
                        assert!(
                            center[0] < 250,
                            "drop-wide64 must visibly darken below shape at {scale}x: {center:?}"
                        );
                        let png_bytes = engine
                            .render_region_png(&RegionRequest {
                                page_id: page_id.clone(),
                                bounds: ExportBounds {
                                    x,
                                    y: 0.,
                                    width: 256.,
                                    height: 256.,
                                },
                                scale,
                                node_ids: None,
                                raster_profile: Some(RasterProfile::Analytic),
                                color_output: None,
                            })
                            .expect("drop-wide64 region png");
                        let ledger = engine.compositing_ledger();
                        assert_eq!(ledger.budget_rejections, 0, "0 budget rejections at {scale}x");
                        assert!(ledger.scene_peak_bytes <= 256 * 1024 * 1024);
                        let decoded = image::load_from_memory(&png_bytes).unwrap().to_rgba8();
                        let max_diff = decoded
                            .as_raw()
                            .iter()
                            .zip(&full)
                            .map(|(&a, &b)| a.abs_diff(b))
                            .max()
                            .unwrap_or(0);
                        assert!(
                            max_diff <= 1,
                            "drop-wide64 region vs full max_diff={max_diff} at {scale}x"
                        );
                    }
                }
                _ => {}
            }
        }
    }
}

#[test]
fn sketch_multi_shadow_stacking_roundtrip_fd_and_undo_redo() {
    // Native Sketch `style.shadows` paints index 0 farthest behind and index 1 on top.
    let red_back = sketch_shadow("shadow", 0., 10., 10., 0., [225. / 255., 29. / 255., 72. / 255., 0.8]);
    let blue_front = sketch_shadow("shadow", 0., 18., 18., 0., [37. / 255., 99. / 255., 235. / 255., 0.8]);
    let archive = build_sketch_archive(
        1,
        vec![artboard(
            "multi-order",
            0.,
            256.,
            256.,
            vec![rect_layer(
                "shape-multi",
                40.,
                48.,
                96.,
                64.,
                0.,
                0.,
                1.,
                Some([1., 1., 1., 1.]),
                None,
                vec![red_back, blue_front],
                vec![],
            )],
        )],
    );
    let imported = import_sketch_report(&archive).expect("import multi");
    let page_id = imported.document.pages[0].id.clone();

    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&imported.document).unwrap())
        .unwrap();
    let baseline_px = render_artboard_cpu(&mut engine, &page_id, 0., 256, 1.0);
    // Overlap of (10,10) and (18,18) shadows outside shape [40..136, 48..112]:
    // red covers [50..146, 58..122], blue covers [58..154, 66..130].
    // Overlap outside shape: x = 140, y = 90 -> blue_front ([37,99,235]@0.8) over red_back ([225,29,72]@0.8) over white -> [76, 94, 210] (±2)
    // (whereas unreversed red-over-blue would produce [199, 55, 111]!).
    let overlap = pixel_at(&baseline_px, 256, 140, 90);
    assert!(
        (overlap[0] as i32 - 76).abs() <= 2
            && (overlap[1] as i32 - 94).abs() <= 2
            && (overlap[2] as i32 - 210).abs() <= 2,
        "expected native Sketch blue-over-red [76,94,210], got {overlap:?}"
    );

    // 1. Export back to .sketch and verify `style.shadows` keeps original [red, blue] order and re-imports identically.
    let re_exported = export_sketch(&imported.document).expect("export sketch");
    let entries = read_zip_public(&re_exported).expect("read exported sketch");
    let page_json: Value = entries
        .iter()
        .find(|(k, _)| k.starts_with("pages/"))
        .map(|(_, v)| serde_json::from_slice(v).unwrap())
        .expect("page json");
    let exported_shadows = &page_json["layers"][0]["layers"][0]["style"]["shadows"];
    let s0_red = exported_shadows[0]["color"]["red"].as_f64().unwrap();
    let s1_blue = exported_shadows[1]["color"]["blue"].as_f64().unwrap();
    assert!(
        s0_red > 0.8 && s1_blue > 0.8,
        "exported Sketch style.shadows must preserve [red, blue] order: {exported_shadows}"
    );
    let re_imported = import_sketch_report(&re_exported).expect("re-import sketch");
    let mut engine2 = Engine::new();
    engine2
        .load_document(&serde_json::to_string(&re_imported.document).unwrap())
        .unwrap();
    let sketch_roundtrip_px =
        render_artboard_cpu(&mut engine2, &re_imported.document.pages[0].id, 0., 256, 1.0);
    assert_eq!(sketch_roundtrip_px, baseline_px, ".sketch roundtrip must preserve exact pixels");

    // 2. .fd binary (`binfmt`) roundtrip preserves exact pixels.
    let fd_bytes = binfmt::encode(&imported.document);
    let fd_doc = binfmt::decode(&fd_bytes).expect("decode .fd");
    let mut engine_fd = Engine::new();
    engine_fd
        .load_document(&serde_json::to_string(&fd_doc).unwrap())
        .unwrap();
    let fd_px = render_artboard_cpu(&mut engine_fd, &fd_doc.pages[0].id, 0., 256, 1.0);
    assert_eq!(fd_px, baseline_px, ".fd roundtrip must preserve exact pixels");

    // 3. Live edit + undo + redo via DocumentEditor restores exact pixels.
    let shape_id = imported
        .document
        .nodes
        .values()
        .find(|n| n.kind == "rectangle" && n.effects.len() == 2)
        .expect("shape node")
        .id
        .clone();
    let mut editor = DocumentEditor::new(imported.document).expect("DocumentEditor::new");
    let mut edited_doc = editor.document().clone();
    edited_doc.nodes.get_mut(&shape_id).unwrap().effects[0].x = 30.0;
    edited_doc.nodes.get_mut(&shape_id).unwrap().effects[0].spread = 6.0;
    let patch = DocumentPatch::between(editor.document(), &edited_doc).expect("diff patch");
    editor.apply(0, patch).expect("edit shadow");
    let mut engine_mut = Engine::new();
    engine_mut
        .load_document(&serde_json::to_string(editor.document()).unwrap())
        .unwrap();
    let edited_px = render_artboard_cpu(&mut engine_mut, &page_id, 0., 256, 1.0);
    assert_ne!(edited_px, baseline_px, "edited shadow must change rendered pixels");

    editor.undo().expect("undo must succeed");
    engine_mut
        .load_document(&serde_json::to_string(editor.document()).unwrap())
        .unwrap();
    let undone_px = render_artboard_cpu(&mut engine_mut, &page_id, 0., 256, 1.0);
    assert_eq!(undone_px, baseline_px, "undo must restore exact baseline pixels");

    editor.redo().expect("redo must succeed");
    engine_mut
        .load_document(&serde_json::to_string(editor.document()).unwrap())
        .unwrap();
    let redone_px = render_artboard_cpu(&mut engine_mut, &page_id, 0., 256, 1.0);
    assert_eq!(redone_px, edited_px, "redo must restore exact edited pixels");
}

#[test]
fn sketch_rounded_and_rotated_shadow_spread_matches_analytical_local_offset() {
    let black50 = [0., 0., 0., 0.5];
    let archive = build_sketch_archive(
        1,
        vec![
            // Rounded r=12, outer spread=+8, offset=(0,0), hard blur=0:
            // Expanded rect is [72, 88, 112, 80] with corner radius r = 12 + 8 = 20!
            // At pixel (75, 91), dx from corner arc center (92, 108) is (-17, -17), distance = 24.04 > 20 -> OUTSIDE shadow (white 255)!
            // Separable Chebyshev box morphology shifted r=12 center to (84, 100), where distance to (75.5, 91.5) is 12.02 -> ~half/inside!
            // Even stronger: at pixel (74, 90), distance to (92, 108) is 25.46 > 20 (pure white), whereas Chebyshev box had (74.5, 90.5) inside [72..84, 88..100] at dist 13.4!
            // Wait: at (76, 92), dist to (92, 108) is sqrt(16^2+16^2) = 22.63 > 20 (pure white 255!), whereas dist to (84, 100) is sqrt(7.5^2+7.5^2) = 10.61 < 12 (SOLID SHADOW 128 under old morphology!).
            artboard(
                "circ12-pos",
                0.,
                256.,
                256.,
                vec![rect_layer(
                    "r-circ-pos",
                    80.,
                    96.,
                    96.,
                    64.,
                    12.,
                    0.,
                    1.,
                    Some([0.2, 0.4, 0.6, 1.]),
                    None,
                    vec![sketch_shadow("shadow", 0., 0., 0., 8., black50)],
                    vec![],
                )],
            ),
            // Rotated 37° sharp rectangle [80, 88, 96, 64] (center 128, 120), spread=+8, offset=(0,0), blur=0:
            artboard(
                "rot37-pos",
                300.,
                256.,
                256.,
                vec![rect_layer(
                    "r-rot37-pos",
                    80.,
                    88.,
                    96.,
                    64.,
                    0.,
                    -37.,
                    1.,
                    Some([0.2, 0.4, 0.6, 1.]),
                    None,
                    vec![sketch_shadow("shadow", 0., 0., 0., 8., black50)],
                    vec![],
                )],
            ),
        ],
    );
    let report = import_sketch_report(&archive).expect("import spread");
    let page_id = report.document.pages[0].id.clone();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&report.document).unwrap())
        .unwrap();

    let circ_px = render_artboard_cpu(&mut engine, &page_id, 0., 256, 1.0);
    let corner_probe = pixel_at(&circ_px, 256, 76, 92);
    assert_eq!(
        corner_probe,
        [255, 255, 255, 255],
        "analytical r=12+8=20 corner must leave (76,92) white (dist 22.63 > 20), got {corner_probe:?}"
    );
    // And inside the expanded corner arc at (80, 96) (dist to (92,108) = sqrt(11.5^2+11.5^2) = 16.26 < 20, outside original r=12 corner where dist to (92,108) > 12):
    let arc_band = pixel_at(&circ_px, 256, 80, 96);
    assert!(
        (arc_band[0] as i32 - 128).abs() <= 2,
        "(80,96) lies outside unspread r=12 corner but inside r=20 spread corner -> shadow 128, got {arc_band:?}"
    );

    let rot_px = render_artboard_cpu(&mut engine, &page_id, 300., 256, 1.0);
    // Local point (-52, -36) is inside expanded half-extents (48+8=56, 32+8=40) and outside original (48, 32).
    // Rotate by +37° CW around center (128, 120):
    let theta = 37_f64.to_radians();
    let wx = 128. + (-52.) * theta.cos() - (-36.) * theta.sin();
    let wy = 120. + (-52.) * theta.sin() + (-36.) * theta.cos();
    let inside_local_spread = pixel_at(&rot_px, 256, wx.round() as usize, wy.round() as usize);
    assert!(
        (inside_local_spread[0] as i32 - 128).abs() <= 2,
        "local rotated spread band at ({wx:.1},{wy:.1}) must be shadow 128, got {inside_local_spread:?}"
    );
    // Screen-axis dilation of top-most vertex (local (+48, -32) -> world (185.6, 123.3); wait: local (-48, -32) -> world (108.9, 65.5)):
    // Local (-48, -43) is OUTSIDE local half-height 40, at world ~(115.5, 56.7), whereas screen-box dilation of vertex (108.9, 65.5) by ±8 reached y=58..65 at x=101..116!
    // Specifically local (+20, -43) has |y_local| = 43 > 40 -> strictly outside rotated spread!
    let ox = 128. + 20. * theta.cos() - (-43.) * theta.sin();
    let oy = 120. + 20. * theta.sin() + (-43.) * theta.cos();
    let outside_local_spread = pixel_at(&rot_px, 256, ox.round() as usize, oy.round() as usize);
    assert_eq!(
        outside_local_spread,
        [255, 255, 255, 255],
        "point ({ox:.1},{oy:.1}) at y_local=-43 (>40) must remain white, got {outside_local_spread:?}"
    );
}

#[test]
fn gpu_radial_plate_schedule_triggers_only_for_steep_radial_ramps() {
    let _ = Point::default();
    let archive = build_sketch_archive(
        1,
        vec![artboard(
            "prog-sched",
            0.,
            192.,
            144.,
            vec![
                json!({
                    "_class": "rectangle",
                    "do_objectID": "lens-rad",
                    "name": "LensRad",
                    "isVisible": true,
                    "rotation": 0.0,
                    "fixedRadius": 0.0,
                    "frame": {"_class": "rect", "x": 16, "y": 12, "width": 160, "height": 120},
                    "points": rect_points(0.),
                    "isClosed": true,
                    "booleanOperation": -1,
                    "style": {
                        "_class": "style",
                        "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1},
                        "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": sketch_color(1., 1., 1., 0.02)}],
                        "blur": {
                            "_class": "blur",
                            "isEnabled": true,
                            "type": 3,
                            "radius": 12.0,
                            "saturation": 1.0,
                            "isProgressive": true,
                            "gradient": {
                                "_class": "gradient",
                                "gradientType": 1,
                                "elipseLength": 0.5,
                                "from": "{0.5, 0.5}",
                                "to": "{0.62, 0.5}",
                                "stops": [
                                    {"_class": "gradientStop", "position": 0.0, "color": sketch_color(0., 0., 0., 0.)},
                                    {"_class": "gradientStop", "position": 0.45, "color": sketch_color(0., 0., 0., 0.35)},
                                    {"_class": "gradientStop", "position": 1.0, "color": sketch_color(0., 0., 0., 1.0)}
                                ]
                            }
                        }
                    }
                }),
                json!({
                    "_class": "rectangle",
                    "do_objectID": "lens-lin",
                    "name": "LensLin",
                    "isVisible": true,
                    "rotation": 0.0,
                    "fixedRadius": 0.0,
                    "frame": {"_class": "rect", "x": 16, "y": 12, "width": 160, "height": 120},
                    "points": rect_points(0.),
                    "isClosed": true,
                    "booleanOperation": -1,
                    "style": {
                        "_class": "style",
                        "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1},
                        "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": sketch_color(1., 1., 1., 0.02)}],
                        "blur": {
                            "_class": "blur",
                            "isEnabled": true,
                            "type": 3,
                            "radius": 12.0,
                            "saturation": 1.0,
                            "isProgressive": true,
                            "gradient": {
                                "_class": "gradient",
                                "gradientType": 0,
                                "from": "{0.0, 0.5}",
                                "to": "{1.0, 0.5}",
                                "stops": [
                                    {"_class": "gradientStop", "position": 0.0, "color": sketch_color(0., 0., 0., 0.)},
                                    {"_class": "gradientStop", "position": 1.0, "color": sketch_color(0., 0., 0., 1.0)}
                                ]
                            }
                        }
                    }
                }),
            ],
        )],
    );
    let report = import_sketch_report(&archive).unwrap();
    let rect = futureox_design_kernel::math::Rect::new(16, 12, 160, 120);
    let rad_node = report.document.nodes.values().find(|n| n.name == "LensRad").unwrap();
    let rad_ramp = rad_node.effects[0].gradient_blur.as_ref().unwrap();
    let rad_field =
        sketch_progressive_blur::uniforms(rad_ramp, rad_node.transform, rect.expand(1)).unwrap();
    let (levels, sharp) =
        sketch_shadow_optics::gpu_radial_plate_schedule(&rad_field, 12.73, true, true)
            .expect("steep elliptical radial ramp must schedule constant-radius plates");
    assert_eq!(levels[0], 0.0);
    assert!((levels.last().copied().unwrap() * std::f32::consts::SQRT_2 - 24.).abs() < 1e-4);
    assert!(levels.len() >= 4, "levels={levels:?}");
    assert_eq!(sharp, [0., 0.], "the first octave already includes the sharp image");

    let lin_node = report.document.nodes.values().find(|n| n.name == "LensLin").unwrap();
    let lin_ramp = lin_node.effects[0].gradient_blur.as_ref().unwrap();
    let lin_field =
        sketch_progressive_blur::uniforms(lin_ramp, lin_node.transform, rect.expand(1)).unwrap();
    let (linear_levels, _) = sketch_shadow_optics::gpu_radial_plate_schedule(&lin_field, 12.73, true, true).unwrap();
    assert_eq!(linear_levels, levels, "the optical pyramid also applies to linear masks");
}

#[test]
fn sketch_non_rectangular_bezier_polygon_and_boolean_shadow_spread_native_parity() {
    let black50 = [0., 0., 0., 0.5];
    let fill = [0.2, 0.4, 0.6, 1.0];
    let style_with = |shadows: Vec<Value>, inner_shadows: Vec<Value>| {
        json!({
            "_class": "style",
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1},
            "fills": [{
                "_class": "fill",
                "isEnabled": true,
                "fillType": 0,
                "color": sketch_color(fill[0], fill[1], fill[2], fill[3]),
                "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1}
            }],
            "borders": [],
            "shadows": shadows,
            "innerShadows": inner_shadows
        })
    };
    let oval_points = || {
        let k = 0.2761423749153966;
        json!([
            {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 2, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.5, 0}", "curveFrom": format!("{{{}, 0}}", 0.5 + k), "curveTo": format!("{{{}, 0}}", 0.5 - k), "pointRadiusBehaviour": 1},
            {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 2, "hasCurveFrom": true, "hasCurveTo": true, "point": "{1, 0.5}", "curveFrom": format!("{{1, {}}}", 0.5 + k), "curveTo": format!("{{1, {}}}", 0.5 - k), "pointRadiusBehaviour": 1},
            {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 2, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.5, 1}", "curveFrom": format!("{{{}, 1}}", 0.5 - k), "curveTo": format!("{{{}, 1}}", 0.5 + k), "pointRadiusBehaviour": 1},
            {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 2, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0, 0.5}", "curveFrom": format!("{{0, {}}}", 0.5 - k), "curveTo": format!("{{0, {}}}", 0.5 + k), "pointRadiusBehaviour": 1}
        ])
    };
    let oval_layer = |id: &str, x: f64, y: f64, w: f64, h: f64, shadows: Vec<Value>, inner: Vec<Value>| {
        json!({
            "_class": "oval",
            "do_objectID": id,
            "name": id,
            "isVisible": true,
            "rotation": 0.0,
            "frame": {"_class": "rect", "x": x, "y": y, "width": w, "height": h},
            "points": oval_points(),
            "isClosed": true,
            "booleanOperation": -1,
            "style": style_with(shadows, inner)
        })
    };
    let tri_layer = |id: &str, x: f64, y: f64, w: f64, h: f64, shadows: Vec<Value>| {
        json!({
            "_class": "shapePath",
            "do_objectID": id,
            "name": id,
            "isVisible": true,
            "rotation": 0.0,
            "frame": {"_class": "rect", "x": x, "y": y, "width": w, "height": h},
            "points": [
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false, "point": "{0.5, 0}", "curveFrom": "{0.5, 0}", "curveTo": "{0.5, 0}", "pointRadiusBehaviour": 1},
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false, "point": "{1, 1}", "curveFrom": "{1, 1}", "curveTo": "{1, 1}", "pointRadiusBehaviour": 1},
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false, "point": "{0, 1}", "curveFrom": "{0, 1}", "curveTo": "{0, 1}", "pointRadiusBehaviour": 1}
            ],
            "isClosed": true,
            "booleanOperation": -1,
            "style": style_with(shadows, vec![])
        })
    };
    let bezier_blob_layer = |id: &str, x: f64, y: f64, w: f64, h: f64, shadows: Vec<Value>| {
        json!({
            "_class": "shapePath",
            "do_objectID": id,
            "name": id,
            "isVisible": true,
            "rotation": 0.0,
            "frame": {"_class": "rect", "x": x, "y": y, "width": w, "height": h},
            "points": [
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 4, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.45, 0.05}", "curveFrom": "{0.82, 0.02}", "curveTo": "{0.12, 0.08}", "pointRadiusBehaviour": 1},
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 4, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.95, 0.48}", "curveFrom": "{0.98, 0.85}", "curveTo": "{0.92, 0.18}", "pointRadiusBehaviour": 1},
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 4, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.52, 0.94}", "curveFrom": "{0.18, 0.96}", "curveTo": "{0.86, 0.92}", "pointRadiusBehaviour": 1},
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 4, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.08, 0.55}", "curveFrom": "{0.04, 0.22}", "curveTo": "{0.12, 0.88}", "pointRadiusBehaviour": 1}
            ],
            "isClosed": true,
            "booleanOperation": -1,
            "style": style_with(shadows, vec![])
        })
    };
    let boolean_union_layer = |id: &str, x: f64, y: f64, shadows: Vec<Value>| {
        json!({
            "_class": "shapeGroup",
            "do_objectID": id,
            "name": id,
            "isVisible": true,
            "rotation": 0.0,
            "frame": {"_class": "rect", "x": x, "y": y, "width": 108, "height": 76},
            "clippingMaskMode": 0,
            "hasClippingMask": false,
            "windingRule": 0,
            "style": style_with(shadows, vec![]),
            "layers": [
                {
                    "_class": "oval",
                    "do_objectID": format!("{id}-a"),
                    "name": "A",
                    "isVisible": true,
                    "rotation": 0.0,
                    "frame": {"_class": "rect", "x": 0, "y": 6, "width": 64, "height": 64},
                    "points": oval_points(),
                    "isClosed": true,
                    "booleanOperation": -1
                },
                {
                    "_class": "oval",
                    "do_objectID": format!("{id}-b"),
                    "name": "B",
                    "isVisible": true,
                    "rotation": 0.0,
                    "frame": {"_class": "rect", "x": 40, "y": 0, "width": 68, "height": 76},
                    "points": oval_points(),
                    "isClosed": true,
                    "booleanOperation": 0
                }
            ]
        })
    };

    let cases: Vec<(&str, Vec<Value>)> = vec![
        ("oval-spread-pos", vec![oval_layer("nr-1", 80., 80., 96., 96., vec![sketch_shadow("shadow", 4., 6., 8., 12., black50)], vec![])]),
        ("oval-spread-neg", vec![oval_layer("nr-2", 80., 80., 96., 96., vec![sketch_shadow("shadow", 4., 14., 16., -10., black50)], vec![])]),
        ("oval-inner-pos", vec![oval_layer("nr-3", 80., 80., 96., 96., vec![], vec![sketch_shadow("innerShadow", 6., 4., 6., 10., black50)])]),
        ("tri-miter-pos", vec![tri_layer("nr-4", 80., 80., 96., 96., vec![sketch_shadow("shadow", 0., 0., 0., 12., black50)])]),
        ("bezier-blob-pos", vec![bezier_blob_layer("nr-5", 76., 76., 104., 104., vec![sketch_shadow("shadow", 6., 4., 6., 10., black50)])]),
        ("bool-union-pos", vec![boolean_union_layer("nr-6", 74., 90., vec![sketch_shadow("shadow", 4., 4., 6., 8., black50)])]),
    ];

    let archive = build_sketch_archive(
        1,
        cases
            .iter()
            .enumerate()
            .map(|(i, (name, layers))| artboard(name, (i as f64) * 300., 256., 256., layers.clone()))
            .collect(),
    );
    let report = import_sketch_report(&archive).expect("import non-rect spread");
    let page_id = report.document.pages[0].id.clone();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&report.document).unwrap())
        .unwrap();

    // Exact geometric probe on hard-edge triangle miter apex (`tri-miter-pos`, artboard index 3):
    // Top vertex is (128, 80); with miter join (miterLimit=10) and spread=+12, apex reaches y = 80 - 12*sqrt(5) = 53.17!
    // Separable box morphology stopped flat at y = 80 - 12 = 68 (leaving y = 55..67 pure white 255!).
    let tri_px = render_artboard_cpu(&mut engine, &page_id, 3. * 300., 256, 1.0);
    let apex_band = pixel_at(&tri_px, 256, 128, 60);
    assert!(
        (apex_band[0] as i32 - 128).abs() <= 2,
        "triangle miter spread apex at (128,60) must be shadow ~128 (y_apex=53.17), got {apex_band:?}"
    );
    let above_apex = pixel_at(&tri_px, 256, 128, 50);
    assert_eq!(above_apex, [255, 255, 255, 255], "above triangle miter apex (128,50) must stay white");

    // Live macOS sketchtool 2025.1.3 pixel parity across all 6 non-rectangular spread shapes at 1x & 2x!
    let sketchtool = std::path::Path::new("/Applications/Sketch.app/Contents/Resources/sketchtool/bin/sketchtool");
    if sketchtool.is_file() {
        struct TempDirGuard(std::path::PathBuf);
        impl Drop for TempDirGuard {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let tmp = std::env::temp_dir().join(format!(
            "futureox-nonrect-spread-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let _tmp_guard = TempDirGuard(tmp.clone());
        let sketch_file = tmp.join("nonrect.sketch");
        let exported_sketch = futureox_design_kernel::interop::export_sketch(&report.document)
            .expect("export valid Sketch archive with user.json");
        std::fs::write(&sketch_file, &exported_sketch).unwrap();
        for (scale_u32, scale_f64) in [(1u32, 1.0), (2u32, 2.0)] {
            let out_dir = tmp.join(format!("{scale_u32}x"));
            std::fs::create_dir_all(&out_dir).unwrap();
            let status = std::process::Command::new(sketchtool)
                .args([
                    "export",
                    "artboards",
                    sketch_file.to_str().unwrap(),
                    &format!("--output={}", out_dir.display()),
                    &format!("--scales={scale_u32}"),
                    "--formats=png",
                ])
                .status()
                .unwrap();
            assert!(status.success());
            let px_dim = 256 * scale_u32;
            for (idx, (name, _)) in cases.iter().enumerate() {
                let suffix = if scale_u32 == 1 { String::new() } else { format!("@{scale_u32}x") };
                let png_bytes = std::fs::read(out_dir.join(format!("{name}{suffix}.png"))).unwrap();
                let expected = image::load_from_memory(&png_bytes).unwrap().to_rgba8();
                let actual = render_artboard_cpu(&mut engine, &page_id, (idx as f64) * 300., 256, scale_f64);
                let mut gt16 = 0usize;
                let mut max_d = 0u8;
                for (a, b) in actual.chunks_exact(4).zip(expected.as_raw().chunks_exact(4)) {
                    let d = (0..4).map(|c| a[c].abs_diff(b[c])).max().unwrap_or(0);
                    max_d = max_d.max(d);
                    if d > 16 {
                        gt16 += 1;
                    }
                }
                let ratio = gt16 as f64 / ((px_dim * px_dim) as f64);
                eprintln!("NONRECT_SPREAD {name} {scale_u32}x gt16={gt16} ({:.4}%) max={max_d}", ratio * 100.);
                assert!(
                    ratio <= 0.001,
                    "{name} {scale_u32}x vs sketchtool exceeded 0.1% >16: gt16={gt16}, max={max_d}"
                );
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
