use futureox_design_kernel::{
    Engine, RenderOptions, image_adjust::ImageAdjust, interop, math::Transform, scene::Document,
};
use serde_json::json;

const REAL_FIG: &[u8] = include_bytes!(
    "../../../../testing/fixtures/user-regression-20261109/01有料素材 (Copy) (1).fig"
);

fn render(document: &Document, width: u32, height: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(document).unwrap())
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": document.pages[0].id,
        "width": width,
        "height": height,
        "view": {"x": 0, "y": 0, "zoom": 1},
        "transparent": false
    }))
    .unwrap();
    engine.render(&options).unwrap()
}

fn different_pixels(a: &[u8], b: &[u8]) -> usize {
    assert_eq!(a.len(), b.len());
    assert_eq!(a.len() % 4, 0);
    a.chunks_exact(4)
        .zip(b.chunks_exact(4))
        .filter(|(a, b)| a != b)
        .count()
}

fn max_channel_difference(a: &[u8], b: &[u8]) -> u8 {
    assert_eq!(a.len(), b.len());
    a.iter()
        .zip(b)
        .map(|(a, b)| a.abs_diff(*b))
        .max()
        .unwrap_or(0)
}

fn synthetic_image_uri(alpha: u8) -> String {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, 4, 4);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut rgba = Vec::new();
        for y in 0..4 {
            for x in 0..4 {
                rgba.extend([32 + x * 48, 24 + y * 56, 80 + (x + y) * 16, alpha]);
            }
        }
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&rgba)
            .unwrap();
    }
    interop::image_data_uri_public(&bytes)
}

fn synthetic_document() -> Document {
    synthetic_document_with_alpha(255)
}

fn synthetic_document_with_alpha(alpha: u8) -> Document {
    let image = synthetic_image_uri(alpha);
    serde_json::from_value(json!({
        "schemaVersion": 13,
        "id": "synthetic-3646",
        "name": "synthetic-3646",
        "pages": [{"id": "p", "name": "Page", "children": ["n"], "background": "#ffffff"}],
        "nodes": {"n": {
            "id": "n", "name": "Synthetic exposure", "kind": "rectangle",
            "width": 64, "height": 52,
            "fills": [{"kind": "image", "color": "#000000", "fit": "cover", "image": image,
                "adjust": {"exposure": 0.23}}]
        }}
    }))
    .unwrap()
}

fn minimal_document(source: &Document, id: &str) -> Document {
    minimal_document_with_extent(source, id, 64, 52)
}

fn minimal_document_with_extent(source: &Document, id: &str, width: u32, height: u32) -> Document {
    let node = &source.nodes[id];
    serde_json::from_value(json!({
        "schemaVersion": source.schema_version,
        "id": "issue-3646",
        "name": "issue-3646",
        "pages": [{"id": "p", "name": "Page", "children": ["n"], "background": "#ffffff"}],
        "nodes": {"n": {
            "id": "n",
            "name": node.name,
            "kind": "rectangle",
            "width": width,
            "height": height,
            "transform": Transform::default(),
            "fills": node.fills
        }}
    }))
    .unwrap()
}

#[test]
fn real_fig_exposure_minimal_case_quantifies_default_refusal_and_baked_pixels() {
    let source = interop::import_fig(REAL_FIG).unwrap();
    let candidates = source
        .nodes
        .values()
        .filter(|node| {
            node.kind == "rectangle"
                && node.width == 64.
                && node.height == 64.
                && node.fills.iter().any(|paint| {
                    paint.visible
                        && paint.kind == "image"
                        && paint.adjust.is_some_and(|adjust| {
                            (adjust.exposure - 0.23000000417232513).abs() < 1e-12
                        })
                })
        })
        .collect::<Vec<_>>();
    assert_eq!(candidates.len(), 1, "expected one minimal issue layer");
    let target = candidates[0];
    for paint in &target.fills {
        if paint.kind == "image" {
            let extent = paint
                .image
                .as_deref()
                .and_then(interop::data_uri_bytes_public)
                .and_then(|bytes| interop::bitmap_extent_u32(&bytes));
            assert_eq!(extent, Some([4, 4]));
            assert_eq!(paint.transform, None);
        }
    }
    let document = minimal_document(&source, &target.id);
    document.validate().unwrap();
    let before = document.clone();
    let error = interop::export_sketch(&document).unwrap_err().to_string();
    assert!(
        error.contains("Sketch cannot preserve image transform/adjust"),
        "{error}"
    );
    assert_eq!(document, before);

    let mut without_exposure = document.clone();
    without_exposure.nodes.get_mut("n").unwrap().fills[0].adjust = None;
    let plain = interop::export_sketch(&without_exposure).unwrap();
    let plain = interop::import_sketch(&plain).unwrap();
    let plain = minimal_document(&plain, "n");
    let expected = render(&document, 64, 52);
    let removed = render(&plain, 64, 52);
    let removed_diff = different_pixels(&expected, &removed);
    assert_eq!(removed_diff, 3328);

    let (baked, diagnostics) = interop::export_sketch_preserve_image_appearance(&document).unwrap();
    assert_eq!(diagnostics.len(), 1);
    assert_eq!(diagnostics[0].layer_id, "n");
    assert_eq!(diagnostics[0].layer_name, "Core filter exposure");
    assert_eq!(diagnostics[0].size, [64, 52]);
    let reopened = interop::import_sketch(&baked).unwrap();
    let reopened = minimal_document(&reopened, "n");
    let actual = render(&reopened, 64, 52);
    let baked_diff = different_pixels(&expected, &actual);
    eprintln!(
        "issue #3646 64x52: removed exposure diff={removed_diff}, baked reopen diff={baked_diff}"
    );
    assert_eq!(baked_diff, 0);
    assert_eq!(document, before);
}

#[test]
fn synthetic_explicit_export_is_pixel_exact_and_other_adjust_guards_stay_closed() {
    let document = synthetic_document();
    let before = document.clone();
    let expected = render(&document, 64, 52);
    assert!(interop::export_sketch(&document).is_err());
    let (bytes, diagnostics) = interop::export_sketch_preserve_image_appearance(&document).unwrap();
    assert_eq!(diagnostics.len(), 1);
    assert_eq!(diagnostics[0].layer_name, "Synthetic exposure");
    let reopened = interop::import_sketch(&bytes).unwrap();
    let reopened = minimal_document(&reopened, "n");
    assert_eq!(different_pixels(&expected, &render(&reopened, 64, 52)), 0);
    assert_eq!(document, before);

    let mut transformed = document.clone();
    transformed.nodes.get_mut("n").unwrap().fills[0].transform =
        Some(Transform([0.5, 0., 0., 0.5, 0.25, 0.25]));
    transformed.validate().unwrap();
    let transformed_before = transformed.clone();
    let expected = render(&transformed, 64, 52);
    let (bytes, diagnostics) =
        interop::export_sketch_preserve_image_appearance(&transformed).unwrap();
    assert_eq!(diagnostics.len(), 1);
    let reopened = interop::import_sketch(&bytes).unwrap();
    let reopened = minimal_document(&reopened, "n");
    assert_eq!(different_pixels(&expected, &render(&reopened, 64, 52)), 0);
    assert_eq!(transformed, transformed_before);

    let mut carried_only = document.clone();
    carried_only.nodes.get_mut("n").unwrap().fills[0].adjust = Some(ImageAdjust {
        detail: 0.2,
        ..ImageAdjust::default()
    });
    carried_only.validate().unwrap();
    let carried_before = carried_only.clone();
    let expected = render(&carried_only, 64, 52);
    let (bytes, diagnostics) =
        interop::export_sketch_preserve_image_appearance(&carried_only).unwrap();
    assert_eq!(diagnostics.len(), 1);
    let reopened = interop::import_sketch(&bytes).unwrap();
    let reopened = minimal_document(&reopened, "n");
    assert_eq!(different_pixels(&expected, &render(&reopened, 64, 52)), 0);
    assert_eq!(carried_only, carried_before);

    let translucent = synthetic_document_with_alpha(128);
    let translucent_before = translucent.clone();
    let error = interop::export_sketch_preserve_image_appearance(&translucent)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("requires an opaque sampled image fill")
            && error.contains("preserve-appearance-limit"),
        "{error}"
    );
    assert_eq!(translucent, translucent_before);
}

#[test]
fn real_fig_explicit_export_diagnoses_every_adjusted_layer_and_keeps_editable_source() {
    let source = interop::import_fig(REAL_FIG).unwrap();
    let before = source.clone();
    assert!(interop::export_sketch(&source).is_err());
    let (bytes, diagnostics) = interop::export_sketch_preserve_image_appearance(&source).unwrap();
    let ids = diagnostics
        .iter()
        .map(|item| item.layer_id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(
        ids,
        [
            "fig-4063-340",
            "fig-4063-341",
            "fig-4063-342",
            "fig-4063-343",
            "fig-4063-344",
            "fig-4063-345",
            "fig-4063-346"
        ]
    );
    assert!(diagnostics.iter().all(|item| item.size == [64, 64]));
    assert_eq!(source, before);
    let reopened = interop::import_sketch(&bytes).unwrap();
    for id in ids {
        let paint = &reopened.nodes[id].fills[0];
        assert!(paint.adjust.is_none());
        assert_eq!(paint.fit, "stretch");
        let expected = minimal_document_with_extent(&source, id, 64, 64);
        let actual = minimal_document_with_extent(&reopened, id, 64, 64);
        let expected = render(&expected, 64, 64);
        let actual = render(&actual, 64, 64);
        assert_eq!(different_pixels(&expected, &actual), 0, "{id}");
    }

    let fig = interop::export_fig(&source).unwrap();
    let editable = interop::import_fig(&fig).unwrap();
    let exposure = editable.nodes["fig-4063-340"].fills[0].adjust.unwrap();
    assert_eq!(exposure.exposure, 0.23000000417232513);
    assert_eq!(source, before);
    eprintln!(
        "issue #3646 real FIG: {} appearance-baked layers, {} Sketch bytes",
        diagnostics.len(),
        bytes.len()
    );
}

fn reopened_for_render(source: &Document, bytes: &[u8]) -> Document {
    let mut reopened = interop::import_sketch_report(bytes).unwrap().document;
    assert_eq!(reopened.pages.len(), 1);
    reopened.pages[0].background = source.pages[0].background.clone();
    reopened.validate().unwrap();
    reopened
}

#[test]
fn preserve_appearance_bakes_crop_adjust_stroke_shadow_rotation_and_multiple_fills() {
    let image = synthetic_image_uri(255);
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 13,
        "id": "decorated-5433",
        "name": "decorated-5433",
        "pages": [{"id": "p", "name": "Page", "children": ["n"], "background": "#ffffff"}],
        "nodes": {"n": {
            "id": "n", "name": "Decorated", "kind": "rectangle",
            "width": 64, "height": 52,
            "transform": [0., 1., -1., 0., 64., 0.],
            "opacity": 0.8,
            "fills": [
                {"id": "image-fill", "kind": "image", "color": "#000000", "fit": "cover",
                 "image": image, "opacity": 0.75,
                 "transform": [0.5, 0., 0., 0.5, 0.25, 0.25],
                 "adjust": {"exposure": 0.2}},
                {"id": "solid-fill", "kind": "solid", "color": "#22aa44", "opacity": 0.5}
            ],
            "strokes": [{"id": "s", "width": 4, "align": "inside",
                "paint": {"id": "sp", "kind": "solid", "color": "#ff0000"}}],
            "effects": [{"id": "e", "kind": "shadow", "x": 3, "y": 4, "radius": 6,
                "color": "#000000", "opacity": 0.4}]
        }}
    }))
    .unwrap();
    doc.validate().unwrap();
    let before = doc.clone();
    let error = interop::export_sketch(&doc).unwrap_err().to_string();
    assert!(
        error.contains("Sketch cannot preserve image transform/adjust"),
        "{error}"
    );
    let expected = render(&doc, 96, 80);
    let (bytes, diagnostics) = interop::export_sketch_preserve_image_appearance(&doc).unwrap();
    assert_eq!(diagnostics.len(), 1);
    assert_eq!(diagnostics[0].layer_id, "n");
    assert_eq!(diagnostics[0].paint_id, "image-fill");
    assert_eq!(diagnostics[0].size, [64, 52]);
    let reopened = reopened_for_render(&doc, &bytes);
    let actual = render(&reopened, 96, 80);
    let difference = max_channel_difference(&expected, &actual);
    assert!(
        difference <= 1,
        "decorated layer appearance drifted by {difference} ({} pixels)",
        different_pixels(&expected, &actual)
    );
    assert_eq!(doc, before);
}

#[test]
fn preserve_appearance_materializes_fd_raster_assets_and_bakes_ellipse() {
    let image = synthetic_image_uri(255);
    let asset_ref = "fd-raster:00000000-0000-4000-8000-000000000001";
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 13,
        "id": "fd-raster-5433",
        "name": "fd-raster-5433",
        "pages": [{"id": "p", "name": "Page", "children": ["n"], "background": "#ffffff"}],
        "designSystem": {"rasterAssets": { (asset_ref): image }},
        "nodes": {"n": {
            "id": "n", "name": "Ellipse", "kind": "ellipse",
            "width": 64, "height": 52,
            "fills": [{"id": "f", "kind": "image", "color": "#000000", "fit": "cover",
                "image": asset_ref, "transform": [0.5, 0., 0., 0.5, 0.25, 0.25],
                "adjust": {"exposure": -0.1}}]
        }}
    }))
    .unwrap();
    doc.validate().unwrap();
    let before = doc.clone();
    assert!(interop::export_sketch(&doc).is_err());
    let expected = render(&doc, 64, 52);
    let (bytes, diagnostics) = interop::export_sketch_preserve_image_appearance(&doc).unwrap();
    assert_eq!(diagnostics.len(), 1);
    assert_eq!(diagnostics[0].size, [64, 52]);
    let reopened = reopened_for_render(&doc, &bytes);
    assert!(
        reopened.nodes["n"].fills[0]
            .image
            .as_deref()
            .is_some_and(|uri| uri.starts_with("data:image/png;base64,"))
    );
    let actual = render(&reopened, 64, 52);
    let difference = max_channel_difference(&expected, &actual);
    assert!(
        difference <= 1,
        "ellipse appearance drifted by {difference} ({} pixels)",
        different_pixels(&expected, &actual)
    );
    assert_eq!(doc, before);
}

#[test]
fn preserve_appearance_bakes_color_managed_srgb_and_display_p3_images() {
    let image = synthetic_image_uri(255);
    for color_management in [
        json!({"documentSpace": "srgb", "referenceWhiteNits": 203, "peakLuminanceNits": 1000}),
        json!({"documentSpace": "display-p3", "referenceWhiteNits": 203, "peakLuminanceNits": 1000}),
        json!({"documentSpace": "display-p3", "referenceWhiteNits": 203, "peakLuminanceNits": 1000,
               "compositingSpace": "display-p3"}),
    ] {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 13,
            "id": "managed-5433",
            "name": "managed-5433",
            "colorManagement": color_management,
            "pages": [{"id": "p", "name": "Page", "children": ["n"], "background": "#ffffff"}],
            "nodes": {"n": {
                "id": "n", "name": "Managed", "kind": "rectangle",
                "width": 64, "height": 52,
                "fills": [{"id": "f", "kind": "image", "color": "#000000", "fit": "cover",
                    "image": image, "transform": [0.5, 0., 0., 0.5, 0.25, 0.25],
                    "adjust": {"exposure": 0.2}}]
            }}
        }))
        .unwrap();
        doc.validate().unwrap();
        let before = doc.clone();
        assert!(interop::export_sketch(&doc).is_err());
        let expected = render(&doc, 64, 52);
        let (bytes, diagnostics) = interop::export_sketch_preserve_image_appearance(&doc).unwrap();
        assert_eq!(diagnostics.len(), 1, "{color_management}");
        let reopened = reopened_for_render(&doc, &bytes);
        let actual = render(&reopened, 64, 52);
        let difference = max_channel_difference(&expected, &actual);
        assert!(
            difference <= 1,
            "{color_management}: managed appearance drifted by {difference} ({} pixels)",
            different_pixels(&expected, &actual)
        );
        assert_eq!(doc, before);
    }
}

#[test]
fn preserve_appearance_refuses_unsupported_combinations_with_a_terminal_error() {
    let image = synthetic_image_uri(255);
    let mask: Document = serde_json::from_value(json!({
        "schemaVersion": 13,
        "id": "mask-5433",
        "name": "mask-5433",
        "pages": [{"id": "p", "name": "Page", "children": ["n"], "background": "#ffffff"}],
        "nodes": {"n": {
            "id": "n", "name": "Mask", "kind": "rectangle",
            "mask": true, "maskType": "alpha", "width": 64, "height": 52,
            "fills": [{"id": "f", "kind": "image", "color": "#000000", "fit": "cover",
                "image": image, "adjust": {"exposure": 0.2}}]
        }}
    }))
    .unwrap();
    mask.validate().unwrap();
    let before = mask.clone();
    let error = interop::export_sketch_preserve_image_appearance(&mask)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("Preserve Appearance cannot bake the image")
            && error.contains("preserve-appearance-limit")
            && !error.contains("Sketch cannot preserve image transform/adjust"),
        "{error}"
    );
    assert_eq!(mask, before);

    let fractional: Document = serde_json::from_value(json!({
        "schemaVersion": 13,
        "id": "fractional-5433",
        "name": "fractional-5433",
        "pages": [{"id": "p", "name": "Page", "children": ["n"], "background": "#ffffff"}],
        "nodes": {"n": {
            "id": "n", "name": "Fractional", "kind": "rectangle",
            "width": 64.5, "height": 52,
            "fills": [{"id": "f", "kind": "image", "color": "#000000", "fit": "cover",
                "image": image, "transform": [0.5, 0., 0., 0.5, 0.25, 0.25]}]
        }}
    }))
    .unwrap();
    fractional.validate().unwrap();
    let error = interop::export_sketch_preserve_image_appearance(&fractional)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("preserve-appearance-limit")
            && !error.contains("Sketch cannot preserve image transform/adjust"),
        "{error}"
    );

    let shared: Document = serde_json::from_value(json!({
        "schemaVersion": 13,
        "id": "shared-5433",
        "name": "shared-5433",
        "pages": [{"id": "p", "name": "Page", "children": ["n"], "background": "#ffffff"}],
        "designSystem": {"styles": {"s": {
            "name": "Shared image", "kind": "paint",
            "value": [{"kind": "image", "color": "#000000", "image": image,
                "adjust": {"exposure": 0.2}}]
        }}},
        "nodes": {"n": {
            "id": "n", "name": "Plain", "kind": "rectangle", "width": 64, "height": 52,
            "fills": [{"kind": "solid", "color": "#ffffff"}]
        }}
    }))
    .unwrap();
    shared.validate().unwrap();
    let before = shared.clone();
    let error = interop::export_sketch_preserve_image_appearance(&shared)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("preserve-appearance-limit")
            && !error.contains("Sketch cannot preserve image transform/adjust"),
        "{error}"
    );
    assert_eq!(shared, before);
}

#[test]
fn sketch_report_notices_dynamic_stroke_and_whiteboard_metadata() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "metadata-5433",
        "name": "metadata-5433",
        "pages": [{"id": "p", "name": "Page", "children": ["wiggle", "sticky"], "background": "#ffffff"}],
        "nodes": {
            "wiggle": {
                "id": "wiggle", "name": "DynamicStrokeBox", "kind": "rectangle",
                "width": 80, "height": 60,
                "fills": [{"kind": "solid", "color": "#eeeeee"}],
                "strokes": [{"width": 4, "align": "center",
                    "paint": {"kind": "solid", "color": "#000000"}}],
                "dynamicStroke": {"frequency": 0.6, "wiggle": 0.7, "smoothen": 0.3}
            },
            "sticky": {
                "id": "sticky", "name": "Sticky", "kind": "frame",
                "width": 80, "height": 60, "board": {"kind": "sticky"}
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let before = doc.clone();
    let (bytes, notes) = interop::export_sketch_report(&doc).unwrap();
    assert!(
        notes.contains(&"Sketch: dynamic-stroke-settings-omitted".to_string()),
        "{notes:?}"
    );
    assert!(
        notes.contains(&"Sketch: whiteboard-metadata-omitted".to_string()),
        "{notes:?}"
    );
    assert_eq!(doc, before);
    let reopened = interop::import_sketch_report(&bytes).unwrap();
    assert!(
        reopened
            .warnings
            .iter()
            .any(|note| note == "Sketch: dynamic-stroke-settings-omitted"),
        "{:?}",
        reopened.warnings
    );
    assert!(
        reopened
            .warnings
            .iter()
            .any(|note| note == "Sketch: whiteboard-metadata-omitted"),
        "{:?}",
        reopened.warnings
    );
    let (_, _, baked_notes) =
        interop::export_sketch_baked_report(&doc, interop::SketchExportOptions::default()).unwrap();
    assert!(
        baked_notes.contains(&"Sketch: dynamic-stroke-settings-omitted".to_string()),
        "{baked_notes:?}"
    );
    assert!(
        baked_notes.contains(&"Sketch: whiteboard-metadata-omitted".to_string()),
        "{baked_notes:?}"
    );
}

#[test]
fn sketch_preserve_image_appearance_report_keeps_lossy_notices_and_mesh_resolution() {
    let image = synthetic_image_uri(255);
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "preserve-notices-5842",
        "name": "preserve-notices-5842",
        "pages": [{"id": "p", "name": "Page", "children": ["photo", "wiggle", "mesh"], "background": "#ffffff"}],
        "nodes": {
            "photo": {
                "id": "photo", "name": "Photo", "kind": "rectangle",
                "width": 16, "height": 16,
                "fills": [{
                    "kind": "image", "color": "#000000", "image": image,
                    "fit": "cover", "adjust": {"exposure": 0.25}
                }]
            },
            "wiggle": {
                "id": "wiggle", "name": "Wiggle", "kind": "rectangle",
                "width": 40, "height": 20, "transform": [1, 0, 0, 1, 20, 0],
                "fills": [{"kind": "solid", "color": "#eeeeee"}],
                "strokes": [{"width": 2, "align": "center", "paint": {"kind": "solid", "color": "#111111"}}],
                "dynamicStroke": {"frequency": 0.5, "wiggle": 0.5, "smoothen": 0.2}
            },
            "mesh": {
                "id": "mesh", "name": "Mesh", "kind": "rectangle",
                "width": 64, "height": 64, "transform": [1, 0, 0, 1, 70, 0],
                "fills": [{
                    "kind": "mesh", "color": "#000000",
                    "mesh": {
                        "rows": 2, "columns": 2,
                        "points": [
                            {"x": 0.0, "y": 0.0, "color": "#ff0000", "opacity": 1.0},
                            {"x": 1.0, "y": 0.0, "color": "#00ff00", "opacity": 1.0},
                            {"x": 0.0, "y": 1.0, "color": "#0000ff", "opacity": 1.0},
                            {"x": 1.0, "y": 1.0, "color": "#ffff00", "opacity": 1.0}
                        ]
                    }
                }]
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let options = interop::SketchExportOptions {
        mesh_raster_size: 32,
        ..Default::default()
    };
    let (bytes, diagnostics, notices) =
        interop::export_sketch_preserve_image_appearance_report(&doc, options).unwrap();
    assert_eq!(diagnostics.len(), 1);
    assert_eq!(diagnostics[0].layer_id, "photo");
    assert!(
        notices.contains(&"Sketch: dynamic-stroke-settings-omitted".to_string()),
        "preserve-appearance report must keep dynamic-stroke lossy notice: {notices:?}"
    );
    assert!(
        notices.iter().any(|n| n.starts_with("Sketch: fill-mesh-rasterized:32x32")),
        "preserve-appearance report must keep mesh-gradient 32x32 notice: {notices:?}"
    );
    // Confirm the mesh fill bitmap was rasterized at the requested 32 px size.
    let reopened = interop::import_sketch_report(&bytes).unwrap();
    let mesh_node = reopened
        .document
        .nodes
        .values()
        .find(|n| n.name == "Mesh")
        .expect("reopened mesh layer");
    let mesh_uri = mesh_node
        .fills
        .iter()
        .find_map(|p| p.image.as_deref())
        .expect("mesh exported as image fill");
    let raw_b64 = mesh_uri.strip_prefix("data:image/png;base64,").unwrap();
    let raw_png = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, raw_b64).unwrap();
    let reader = png::Decoder::new(std::io::Cursor::new(raw_png)).read_info().unwrap();
    let info = reader.info();
    assert_eq!(info.width, 32, "meshRasterSize=32 must apply during Preserve Appearance");
    assert_eq!(info.height, 32);
}
