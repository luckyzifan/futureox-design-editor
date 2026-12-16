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

fn synthetic_document() -> Document {
    synthetic_document_with_alpha(255)
}

fn synthetic_document_with_alpha(alpha: u8) -> Document {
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
    let image = interop::image_data_uri_public(&bytes);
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
        Some(Transform([1., 0., 0., 1., 0.2, 0.]));
    let transformed_before = transformed.clone();
    let error = interop::export_sketch_preserve_image_appearance(&transformed)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("Sketch cannot preserve image transform/adjust"),
        "{error}"
    );
    assert_eq!(transformed, transformed_before);

    let mut carried_only = document.clone();
    carried_only.nodes.get_mut("n").unwrap().fills[0].adjust = Some(ImageAdjust {
        detail: 0.2,
        ..ImageAdjust::default()
    });
    let carried_before = carried_only.clone();
    let error = interop::export_sketch_preserve_image_appearance(&carried_only)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("Sketch cannot preserve image transform/adjust"),
        "{error}"
    );
    assert_eq!(carried_only, carried_before);

    let translucent = synthetic_document_with_alpha(128);
    let translucent_before = translucent.clone();
    let error = interop::export_sketch_preserve_image_appearance(&translucent)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("requires an opaque sampled image fill"),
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
