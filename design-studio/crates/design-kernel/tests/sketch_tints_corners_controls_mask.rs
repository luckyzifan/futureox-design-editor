//! Verification tests for Issue #1525:
//! - Sketch Group & Symbol Instance Tints (`MSImmutableStyle.firstEnabledTint`)
//! - Sketch Smooth Corners (`pointRadiusBehaviour` / `pointsRadiusBehaviour` / `style.corners`)
//! - Non-bitmap `MSStyleColorControls` (`group`, `symbolInstance`, `rectangle`, `shapePath`)
//! - Sketch Outline Mask (`maskType = "shape"` & `"outline"`) export and round-trip

use futureox_design_kernel::{
    Engine, RenderOptions, View, components,
    fidelity::RasterProfile,
    interop,
    scene::Document,
};
use serde_json::{Value, json};
use std::io::Write;

fn sketch_archive(layers: Vec<Value>) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    let document = json!({
        "_class": "document",
        "do_objectID": "DOC-1525",
        "colorSpace": 1,
        "currentPageIndex": 0,
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/page-1"}]
    });
    let page = json!({
        "_class": "page",
        "do_objectID": "page-1",
        "name": "Page 1",
        "layers": layers
    });
    for (name, value) in [
        ("meta.json", json!({"appVersion": "2025.1.3", "version": 162})),
        ("document.json", document),
        ("user.json", json!({})),
        ("pages/page-1.json", page),
    ] {
        zip.start_file(name, options).unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn render_with_profile(doc: &Document, width: u32, height: u32, profile: RasterProfile) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    engine
        .render(&RenderOptions {
            page_id: doc.pages[0].id.clone(),
            width,
            height,
            view: View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: profile,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap()
}

fn pixel_at(rgba: &[u8], stride: u32, x: u32, y: u32) -> [u8; 4] {
    let idx = ((y * stride + x) * 4) as usize;
    rgba[idx..idx + 4].try_into().unwrap()
}

fn exported_page(doc: &Document) -> Value {
    let bytes = interop::export_sketch(doc).unwrap();
    let files = interop::read_zip_public(&bytes).unwrap();
    let page = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/"))
        .unwrap();
    serde_json::from_slice(page.1).unwrap()
}

#[test]
fn sketch_group_tint_recolors_composited_descendants_and_round_trips() {
    let bytes = sketch_archive(vec![json!({
        "_class": "group",
        "do_objectID": "GRP",
        "name": "TintedGroup",
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 60, "height": 40},
        "style": {
            "_class": "style",
            "fills": [
                {
                    "_class": "fill",
                    "isEnabled": false,
                    "fillType": 0,
                    "color": {"_class": "color", "red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}
                },
                {
                    "_class": "fill",
                    "isEnabled": true,
                    "fillType": 0,
                    "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0},
                    "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1.0}
                }
            ]
        },
        "layers": [
            {
                "_class": "rectangle",
                "do_objectID": "CHILD-OPAQUE",
                "name": "OpaqueBlue",
                "frame": {"_class": "rect", "x": 4, "y": 4, "width": 16, "height": 16},
                "style": {
                    "fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}}]
                }
            },
            {
                "_class": "rectangle",
                "do_objectID": "CHILD-HALF",
                "name": "HalfGreen",
                "frame": {"_class": "rect", "x": 28, "y": 4, "width": 16, "height": 16},
                "style": {
                    "fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 0.5}}]
                }
            }
        ]
    })]);

    let doc = interop::import_sketch_report(&bytes).unwrap().document;
    for profile in [RasterProfile::Analytic, RasterProfile::Figma] {
        let rgba = render_with_profile(&doc, 60, 40, profile);
        assert_eq!(
            pixel_at(&rgba, 60, 10, 10),
            [255, 0, 0, 255],
            "opaque descendant recolored to first enabled solid tint ({profile:?})"
        );
        let half = pixel_at(&rgba, 60, 34, 10);
        assert_eq!(half[0], 255);
        assert_eq!(half[1], 0);
        assert_eq!(half[2], 0);
        assert!(
            (i32::from(half[3]) - 128).abs() <= 1,
            "composited alpha preserved ({profile:?}): {half:?}"
        );
        assert_eq!(
            pixel_at(&rgba, 60, 54, 34),
            [0, 0, 0, 0],
            "plain group tint never paints outside descendants ({profile:?})"
        );
    }

    // Partial-opacity tint and non-normal blend mode on group tint.
    let mut partial = doc.clone();
    partial.nodes.get_mut("GRP").unwrap().fills[1].opacity = 0.5;
    let partial_rgba = render_with_profile(&partial, 60, 40, RasterProfile::Analytic);
    let p = pixel_at(&partial_rgba, 60, 10, 10);
    assert!((i32::from(p[0]) - 128).abs() <= 1 && p[1] == 0 && (i32::from(p[2]) - 128).abs() <= 1 && p[3] == 255, "{p:?}");

    let mut screen = doc.clone();
    screen.nodes.get_mut("GRP").unwrap().fills[1].blend = "screen".into();
    let screen_rgba = render_with_profile(&screen, 60, 40, RasterProfile::Analytic);
    assert_eq!(
        pixel_at(&screen_rgba, 60, 10, 10),
        [255, 0, 255, 255],
        "screen red tint over blue yields magenta"
    );

    // GPU scene compiles `tint` and isolates the group.
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let gpu = engine
        .compile_gpu_request(
            &serde_json::to_string(&json!({
                "pageId": doc.pages[0].id,
                "width": 60,
                "height": 40,
                "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
                "transparent": true
            }))
            .unwrap(),
        )
        .unwrap();
    let gpu_grp = &gpu.nodes["GRP"];
    assert!(!gpu_grp.passthrough);
    assert!(gpu_grp.fills.is_empty());
    assert_eq!(gpu_grp.tint.as_ref().unwrap().color, "#ff0000");

    // Round-trip through .sketch preserves group tint and rendering.
    let reopened = interop::import_sketch_report(&interop::export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    let reopened_rgba = render_with_profile(&reopened, 60, 40, RasterProfile::Analytic);
    assert_eq!(pixel_at(&reopened_rgba, 60, 10, 10), [255, 0, 0, 255]);
    assert_eq!(pixel_at(&reopened_rgba, 60, 54, 34), [0, 0, 0, 0]);
}

#[test]
fn sketch_symbol_instance_tint_and_figma_instance_background_stay_distinct() {
    let bytes = sketch_archive(vec![
        json!({
            "_class": "symbolMaster",
            "do_objectID": "MASTER",
            "symbolID": "SYM-ICON",
            "name": "IconMaster",
            "includeBackgroundColorInInstance": false,
            "hasBackgroundColor": true,
            "backgroundColor": {"_class": "color", "red": 1.0, "green": 1.0, "blue": 0.0, "alpha": 1.0},
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 32, "height": 32},
            "layers": [{
                "_class": "rectangle",
                "do_objectID": "GLYPH",
                "name": "Glyph",
                "frame": {"_class": "rect", "x": 8, "y": 8, "width": 16, "height": 16},
                "style": {
                    "fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}}]
                }
            }]
        }),
        json!({
            "_class": "symbolInstance",
            "do_objectID": "INST",
            "name": "TintedInstance",
            "symbolID": "SYM-ICON",
            "scale": 1.0,
            "frame": {"_class": "rect", "x": 40, "y": 0, "width": 32, "height": 32},
            "style": {
                "_class": "style",
                "fills": [{
                    "_class": "fill",
                    "isEnabled": true,
                    "fillType": 0,
                    "color": {"_class": "color", "red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}
                }]
            }
        }),
    ]);

    let mut doc = interop::import_sketch_report(&bytes).unwrap().document;
    for profile in [RasterProfile::Analytic, RasterProfile::Figma] {
        let rgba = render_with_profile(&doc, 80, 32, profile);
        assert_eq!(pixel_at(&rgba, 80, 16, 16), [0, 0, 255, 255], "master glyph stays blue");
        assert_eq!(pixel_at(&rgba, 80, 2, 2), [255, 255, 0, 255], "master background stays yellow");
        assert_eq!(pixel_at(&rgba, 80, 56, 16), [0, 255, 0, 255], "instance glyph tinted green ({profile:?})");
        assert_eq!(pixel_at(&rgba, 80, 42, 2), [0, 0, 0, 0], "instance empty interior stays transparent ({profile:?})");
    }

    // Repeated components::resolve is idempotent and .sketch export after resolve preserves instance tint.
    components::resolve(&mut doc).unwrap();
    components::resolve(&mut doc).unwrap();
    let page = exported_page(&doc);
    let exported_inst = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["_class"] == "symbolInstance")
        .unwrap();
    assert_eq!(exported_inst["style"]["fills"].as_array().unwrap().len(), 1);
    let reopened = interop::import_sketch_report(&interop::export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    let reopened_rgba = render_with_profile(&reopened, 80, 32, RasterProfile::Analytic);
    assert_eq!(pixel_at(&reopened_rgba, 80, 56, 16), [0, 255, 0, 255]);
    assert_eq!(pixel_at(&reopened_rgba, 80, 42, 2), [0, 0, 0, 0]);

    // Figma component instance with background fill MUST keep painting background behind children.
    let figma_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 20,
        "id": "figma-doc",
        "name": "FigmaDoc",
        "pages": [{"id": "p", "name": "Page", "children": ["comp", "inst"], "background": "#000000"}],
        "nodes": {
            "comp": {
                "id": "comp",
                "kind": "frame",
                "name": "Button",
                "width": 32.0,
                "height": 32.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "fills": [{"id": "bg", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true, "blend": "normal"}],
                "children": ["icon"],
                "component": {"variants": {}, "properties": {}}
            },
            "icon": {
                "id": "icon",
                "kind": "rectangle",
                "name": "Icon",
                "width": 16.0,
                "height": 16.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 8.0, 8.0],
                "fills": [{"id": "fg", "kind": "solid", "color": "#0000ff", "opacity": 1.0, "visible": true, "blend": "normal"}]
            },
            "inst": {
                "id": "inst",
                "kind": "frame",
                "name": "ButtonInstance",
                "width": 32.0,
                "height": 32.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 40.0, 0.0],
                "fills": [{"id": "bg", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true, "blend": "normal"}],
                "instance": {"componentId": "comp", "overrides": {}, "propertyValues": {}}
            }
        }
    }))
    .unwrap();
    let figma_rgba = render_with_profile(&figma_doc, 80, 32, RasterProfile::Figma);
    assert_eq!(pixel_at(&figma_rgba, 80, 42, 2), [255, 0, 0, 255], "Figma instance background fill stays red");
    assert_eq!(pixel_at(&figma_rgba, 80, 56, 16), [0, 0, 255, 255], "Figma instance child is NOT tinted red");
}

#[test]
fn sketch_smooth_corners_import_render_and_round_trip_without_corrupting_v1_circular_rects() {
    let bytes = sketch_archive(vec![
        json!({
            "_class": "rectangle",
            "do_objectID": "CIRCULAR-V1",
            "name": "CircularV1",
            "fixedRadius": 24,
            "pointRadiusBehaviour": 1,
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 80, "height": 80},
            "points": [
                {"_class": "curvePoint", "point": "{0, 0}", "cornerRadius": 24, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{1, 0}", "cornerRadius": 24, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{1, 1}", "cornerRadius": 24, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{0, 1}", "cornerRadius": 24, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false}
            ],
            "style": {"fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}]}
        }),
        json!({
            "_class": "rectangle",
            "do_objectID": "SMOOTH-V1",
            "name": "SmoothV1",
            "fixedRadius": 24,
            "pointRadiusBehaviour": 2,
            "frame": {"_class": "rect", "x": 90, "y": 0, "width": 80, "height": 80},
            "points": [
                {"_class": "curvePoint", "point": "{0, 0}", "cornerRadius": 24, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{1, 0}", "cornerRadius": 24, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{1, 1}", "cornerRadius": 24, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{0, 1}", "cornerRadius": 24, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false}
            ],
            "style": {"fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}]}
        }),
        json!({
            "_class": "rectangle",
            "do_objectID": "SMOOTH-PLURAL",
            "name": "SmoothPlural",
            "fixedRadius": 16,
            "pointsRadiusBehaviour": 1,
            "frame": {"_class": "rect", "x": 180, "y": 0, "width": 60, "height": 60},
            "style": {"fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}}]}
        }),
        json!({
            "_class": "shapePath",
            "do_objectID": "SMOOTH-PATH",
            "name": "SmoothPath",
            "isClosed": true,
            "frame": {"_class": "rect", "x": 250, "y": 0, "width": 60, "height": 60},
            "points": [
                {"_class": "curvePoint", "point": "{0, 0}", "cornerRadius": 12, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{1, 0}", "cornerRadius": 12, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{1, 1}", "cornerRadius": 12, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                {"_class": "curvePoint", "point": "{0, 1}", "cornerRadius": 12, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false}
            ],
            "style": {
                "corners": {"_class": "MSImmutableStyleCorners", "radii": [12], "style": 1, "prefersConcentric": false},
                "fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}}]
            }
        }),
    ]);

    let doc = interop::import_sketch_report(&bytes).unwrap().document;
    assert_eq!(doc.nodes["CIRCULAR-V1"].smoothing, 0.0, "ordinary Sketch V1 circular rect must stay 0.0");
    assert_eq!(doc.nodes["SMOOTH-V1"].smoothing, 0.6);
    assert_eq!(doc.nodes["SMOOTH-PLURAL"].smoothing, 0.6);
    assert_eq!(doc.nodes["SMOOTH-PATH"].smoothing, 0.6);

    // Smooth continuous corners produce a measurably different corner silhouette than circular corners.
    let rgba = render_with_profile(&doc, 180, 80, RasterProfile::Analytic);
    let mut corner_diffs = 0usize;
    for y in 0..28 {
        for x in 0..28 {
            if pixel_at(&rgba, 180, x, y) != pixel_at(&rgba, 180, 90 + x, y) {
                corner_diffs += 1;
            }
        }
    }
    assert!(corner_diffs > 0, "smooth corner silhouette must differ from circular corner");

    let page = exported_page(&doc);
    let layers = page["layers"].as_array().unwrap();
    let circular_out = layers.iter().find(|l| l["name"] == "CircularV1").unwrap();
    assert!(circular_out.get("pointRadiusBehaviour").is_none());
    assert_eq!(circular_out["style"]["corners"], json!({
        "_class": "MSImmutableStyleCorners", "style": 0, "radii": [24.0],
        "smoothing": 0.0, "prefersConcentric": false
    }));
    assert_eq!(circular_out["isClosed"], true);
    assert_eq!(circular_out["fixedRadius"], 24.0);
    assert!(circular_out["points"].as_array().unwrap().iter().all(|p| p["cornerRadius"] == 24.0));
    let mut independent = doc.clone();
    independent.nodes.get_mut("CIRCULAR-V1").unwrap().radii = [1., 0., 6., 3.];
    let varied = exported_page(&independent);
    let rect = varied["layers"].as_array().unwrap().iter().find(|l| l["name"] == "CircularV1").unwrap();
    assert_eq!(rect["style"]["corners"]["radii"], json!([1., 0., 6., 3.]));
    assert_eq!(rect["fixedRadius"], 0.0);
    assert_eq!(rect["isClosed"], true);
    for i in 0..4 {
        assert_eq!(rect["points"][i]["cornerRadius"], rect["style"]["corners"]["radii"][i]);
    }

    let smooth_out = layers.iter().find(|l| l["name"] == "SmoothV1").unwrap();
    assert_eq!(smooth_out["pointRadiusBehaviour"], 2);
    assert_eq!(smooth_out["pointsRadiusBehaviour"], 1);
    assert_eq!(smooth_out["style"]["corners"]["style"], 1);

    let path_out = layers.iter().find(|l| l["name"] == "SmoothPath").unwrap();
    assert_eq!(path_out["pointRadiusBehaviour"], 2);
    assert_eq!(path_out["pointsRadiusBehaviour"], 1);
    assert_eq!(path_out["style"]["corners"]["style"], 1);

    let reopened = interop::import_sketch(&interop::export_sketch(&doc).unwrap()).unwrap();
    assert_eq!(reopened.nodes["CIRCULAR-V1"].smoothing, 0.0);
    assert_eq!(reopened.nodes["SMOOTH-V1"].smoothing, 0.6);
    assert_eq!(reopened.nodes["SMOOTH-PATH"].smoothing, 0.6);
}

#[test]
fn non_bitmap_color_controls_import_render_and_export_without_lossy_degradation() {
    let gray_controls = json!({
        "_class": "colorControls",
        "isEnabled": true,
        "brightness": 0.0,
        "contrast": 1.0,
        "hue": 0.0,
        "saturation": 0.0
    });
    let bytes = sketch_archive(vec![
        json!({
            "_class": "rectangle",
            "do_objectID": "RECT-CC",
            "name": "RectColorAdjust",
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 24, "height": 24},
            "style": {
                "fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}],
                "colorControls": gray_controls
            }
        }),
        json!({
            "_class": "group",
            "do_objectID": "GRP-CC",
            "name": "GroupColorAdjust",
            "frame": {"_class": "rect", "x": 30, "y": 0, "width": 24, "height": 24},
            "style": {"colorControls": gray_controls},
            "layers": [{
                "_class": "oval",
                "do_objectID": "OVAL-CHILD",
                "name": "GreenOval",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 24, "height": 24},
                "style": {
                    "fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}}]
                }
            }]
        }),
        json!({
            "_class": "symbolMaster",
            "do_objectID": "SYM-M",
            "symbolID": "SYM-CC",
            "name": "BlueMaster",
            "frame": {"_class": "rect", "x": 60, "y": 0, "width": 24, "height": 24},
            "layers": [{
                "_class": "rectangle",
                "do_objectID": "SYM-RECT",
                "name": "BlueRect",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 24, "height": 24},
                "style": {
                    "fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 0.0, "green": 0.2, "blue": 1.0, "alpha": 1.0}}]
                }
            }]
        }),
        json!({
            "_class": "symbolInstance",
            "do_objectID": "INST-CC",
            "name": "InstColorAdjust",
            "symbolID": "SYM-CC",
            "scale": 1.0,
            "frame": {"_class": "rect", "x": 90, "y": 0, "width": 24, "height": 24},
            "style": {"colorControls": gray_controls}
        }),
    ]);

    let report = interop::import_sketch_report(&bytes).unwrap();
    assert!(
        !report.warnings.iter().any(|w| w.contains("color-controls")),
        "unexpected color-controls warning: {:?}",
        report.warnings
    );
    let doc = report.document;
    for id in ["RECT-CC", "GRP-CC", "INST-CC"] {
        assert!(
            doc.nodes[id]
                .effects
                .iter()
                .any(|e| e.kind == "color-controls" && e.visible),
            "{id} missing color-controls effect"
        );
    }

    let rgba = render_with_profile(&doc, 120, 24, RasterProfile::Analytic);
    for (label, x) in [("rect", 12), ("group", 42), ("instance", 102)] {
        let px = pixel_at(&rgba, 120, x, 12);
        assert!(
            (i32::from(px[0]) - i32::from(px[1])).abs() <= 1
                && (i32::from(px[1]) - i32::from(px[2])).abs() <= 1
                && px[3] == 255,
            "{label} should be desaturated gray, got {px:?}"
        );
    }

    let page = exported_page(&doc);
    for name in ["RectColorAdjust", "GroupColorAdjust", "InstColorAdjust"] {
        let layer = page["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["name"] == name)
            .unwrap();
        assert_eq!(layer["style"]["colorControls"]["isEnabled"], true, "{name}");
        assert_eq!(layer["style"]["colorControls"]["saturation"], 0.0, "{name}");
        let lossy = layer["userInfo"]["com.futureox.design-kernel"]["lossy"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        assert!(
            !lossy
                .iter()
                .any(|n| n.as_str().is_some_and(|s| s.contains("color-controls"))),
            "unexpected export lossy for {name}: {lossy:?}"
        );
    }
}

#[test]
fn sketch_outline_and_shape_masks_export_and_round_trip_without_error() {
    let mut doc = interop::import_sketch_report(&sketch_archive(vec![json!({
        "_class": "group",
        "do_objectID": "MASK-GRP",
        "name": "MaskedGroup",
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 40, "height": 40},
        "layers": [
            {
                "_class": "rectangle",
                "do_objectID": "MASK-SHAPE",
                "name": "Mask",
                "hasClippingMask": true,
                "clippingMaskMode": 0,
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 20, "height": 40},
                "style": {
                    "fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}]
                }
            },
            {
                "_class": "rectangle",
                "do_objectID": "MASKED-CONTENT",
                "name": "Content",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 40, "height": 40},
                "style": {
                    "fills": [{"isEnabled": true, "fillType": 0, "color": {"red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}}]
                }
            }
        ]
    })]))
    .unwrap()
    .document;

    assert_eq!(doc.nodes["MASK-SHAPE"].mask_type.as_deref(), Some("shape"));
    let exported_shape = interop::export_sketch(&doc).unwrap();
    let reopened_shape = interop::import_sketch(&exported_shape).unwrap();
    assert_eq!(reopened_shape.nodes["MASK-SHAPE"].mask_type.as_deref(), Some("shape"));

    // Now switch maskType to "outline" (vector outline mask) with an active fill:
    // export_sketch MUST succeed (clippingMaskMode = 0, native fills disabled) and round-trip!
    doc.nodes.get_mut("MASK-SHAPE").unwrap().mask_type = Some("outline".into());
    let page = exported_page(&doc);
    let mask_layer = &page["layers"][0]["layers"][0];
    assert_eq!(mask_layer["hasClippingMask"], true);
    assert_eq!(mask_layer["clippingMaskMode"], 0);
    assert_eq!(mask_layer["style"]["fills"][0]["isEnabled"], false);

    let reopened_outline = interop::import_sketch(&interop::export_sketch(&doc).unwrap()).unwrap();
    assert_eq!(reopened_outline.nodes["MASK-SHAPE"].mask_type.as_deref(), Some("outline"));
    assert!(reopened_outline.nodes["MASK-SHAPE"].fills[0].visible);
}
