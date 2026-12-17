//! Wave 1218 export-refusal regressions.
//!
//! * #3786 / #3760 / #3717 — FIG export keeps refusing by default, but an
//!   explicit compatibility copy drops only the documented features (motion /
//!   zoom blur, set-visibility prototype actions, painted outline-mask styles)
//!   and still fails closed on every other unsupported feature.
//! * #3708 — the Sketch export report surfaces the per-layer lossy notes
//!   (`Sketch: fill-diamond->radial`) without decoding a second document.
//! * #3707 / #3714 / #3719 / #3723 — the explicit vector-baking Sketch export
//!   accepts parametric arcs, rounded ovals and scaled placement that the
//!   default `export_sketch` keeps refusing.
use futureox_design_kernel::{fig, interop, scene::Document};
use serde_json::{Value, json};

fn document(nodes: Value, extra: Value) -> Document {
    let mut doc = json!({
        "schemaVersion": 18,
        "id": "wave-1218",
        "name": "Wave 1218",
        "pages": [{"id":"page","name":"Page","background":"#ffffff","children":["a"]}],
        "nodes": nodes
    });
    if let (Some(doc), Some(extra)) = (doc.as_object_mut(), extra.as_object()) {
        doc.extend(extra.clone());
    }
    let doc: Document = serde_json::from_value(doc).expect("fixture document must deserialize");
    doc.validate().expect("fixture document must validate");
    doc
}

fn rect(id: &str) -> Value {
    json!({"id": id, "name": id, "kind": "rectangle", "width": 40, "height": 40})
}

fn motion_blur_effect() -> Value {
    json!({"id": "fx", "kind": "motion-blur", "color": "#000000", "radius": 4, "visible": true})
}

fn set_visibility_document() -> Document {
    let nodes = json!({
        "a": {"id":"a","name":"A","kind":"frame","width":50,"height":50,"children":["b"]},
        "b": {"id":"b","name":"B","kind":"rectangle","width":20,"height":20}
    });
    document(
        nodes,
        json!({
            "schemaVersion": 38,
            "prototype": {
                "interactions": {
                    "a": [{"trigger":"click","actions":[
                        {"kind":"set-visibility","target":"b","value":true}
                    ]}]
                }
            }
        }),
    )
}

fn outline_mask_document() -> Document {
    let nodes = json!({
        "a": {"id":"a","name":"Mask","kind":"rectangle","width":40,"height":40,
            "mask": true, "maskType": "shape",
            "fills": [{"kind":"solid","color":"#ff0000","visible":false}],
            "effects": [{"id":"fx","kind":"shadow","color":"#000000","x":2,"y":2,"radius":4,"visible":true}]}
    });
    document(nodes, json!({}))
}

#[test]
fn fig_relaxed_export_drops_motion_blur_where_default_refuses() {
    let nodes = json!({
        "a": {"id":"a","name":"Blurred","kind":"rectangle","width":40,"height":40,
            "effects": [motion_blur_effect()]}
    });
    let doc = document(nodes, json!({}));
    let before = serde_json::to_value(&doc).unwrap();
    let error =
        fig::export_fig(&doc).expect_err("default FIG export must keep refusing motion blur");
    assert!(error.to_string().contains("motion-blur effect"), "{error}");
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    assert!(
        discarded.contains("discarded-motion-blur-effect"),
        "{discarded:?}"
    );
    assert!(!bytes.is_empty());
    assert!(
        fig::import_fig_native(&bytes).is_ok(),
        "compatibility archive must reopen"
    );
    assert_eq!(
        serde_json::to_value(&doc).unwrap(),
        before,
        "source document must not change"
    );
}

#[test]
fn fig_relaxed_export_drops_set_visibility_actions_where_default_refuses() {
    let doc = set_visibility_document();
    let error = fig::export_fig(&doc).expect_err("default FIG export must refuse set-visibility");
    assert!(
        error
            .to_string()
            .contains("set-visibility prototype action"),
        "{error}"
    );
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    assert!(
        discarded.contains("discarded-set-visibility-action"),
        "{discarded:?}"
    );
    assert!(
        fig::import_fig_native(&bytes).is_ok(),
        "compatibility archive must reopen"
    );
}

#[test]
fn fig_relaxed_export_clips_outline_mask_style_where_default_refuses() {
    let doc = outline_mask_document();
    let error =
        fig::export_fig(&doc).expect_err("default FIG export must refuse painted outline mask");
    assert!(error.to_string().contains("outline mask"), "{error}");
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    assert!(
        discarded.contains("discarded-outline-mask-style"),
        "{discarded:?}"
    );
    assert!(
        fig::import_fig_native(&bytes).is_ok(),
        "compatibility archive must reopen"
    );
}

fn render_document(doc: &Document, width: u32, height: u32) -> Vec<u8> {
    let mut engine = futureox_design_kernel::Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    engine
        .render(&futureox_design_kernel::RenderOptions {
            page_id: doc.pages[0].id.clone(),
            width,
            height,
            view: futureox_design_kernel::View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: futureox_design_kernel::fidelity::RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap()
}

fn pixel_at(rgba: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
    let at = ((y * width + x) * 4) as usize;
    rgba[at..at + 4].try_into().unwrap()
}

fn card_document(mask: Value, card: Value, extra_nodes: Value) -> Document {
    let mut fixture = json!({
        "schemaVersion": 30,
        "id": "masked-card",
        "name": "Masked card",
        "pages": [{"id":"page","name":"Page","background":"#ffffff","children":["frame"]}],
        "nodes": {
            "frame": {
                "id":"frame","name":"Frame","kind":"frame",
                "width":80,"height":80,"clip":true,
                "fills":[{"kind":"solid","color":"#ffffff"}],
                "children":["mask","card"]
            }
        }
    });
    fixture["nodes"]["mask"] = mask;
    fixture["nodes"]["card"] = card;
    if let Some(extra) = extra_nodes.as_object() {
        fixture["nodes"]
            .as_object_mut()
            .unwrap()
            .extend(extra.clone());
    }
    let doc: Document = serde_json::from_value(fixture).unwrap();
    doc.validate()
        .expect("synthetic masked-card document must validate");
    doc
}

#[test]
fn fig_relaxed_export_keeps_unpainted_shape_group_card_masks_visible() {
    // Matches the imported Sketch shapeGroup mask layout: the authored fill is
    // hidden, the mask is a compound shape whose child carries no paint, and
    // the masked card is a following sibling.
    let doc = card_document(
        json!({
            "id":"mask","name":"Mask","kind":"vector",
            "width":40,"height":40,"transform":[1.0,0.0,0.0,1.0,8.0,8.0],
            "mask":true,"maskType":"shape","booleanOperation":"compoundEvenodd",
            "fills":[{"kind":"solid","color":"#ff0000","visible":false}],
            "children":["mask-shape"]
        }),
        json!({
            "id":"card","name":"Card","kind":"rectangle",
            "width":80,"height":80,
            "fills":[{"kind":"solid","color":"#0000ff"}]
        }),
        json!({
            "mask-shape":{"id":"mask-shape","name":"Path","kind":"rectangle","width":40,"height":40}
        }),
    );

    let before = render_document(&doc, 80, 80);
    assert_eq!(pixel_at(&before, 80, 20, 20), [0, 0, 255, 255]);
    assert_eq!(pixel_at(&before, 80, 60, 60), [255, 255, 255, 255]);

    let (bytes, _) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    let reopened = fig::import_fig_native(&bytes).expect("compatibility archive must reopen");
    let mask = reopened
        .nodes
        .values()
        .find(|node| node.name == "Mask")
        .expect("mask survives");
    assert!(mask.mask && mask.visible);
    let card = reopened
        .nodes
        .values()
        .find(|node| node.name == "Card")
        .expect("masked card survives");
    assert!(card.visible);
    let after = render_document(&reopened, 80, 80);
    assert_eq!(
        pixel_at(&after, 80, 20, 20),
        [0, 0, 255, 255],
        "masked card must remain visible inside the unpainted shape mask"
    );
    assert_eq!(pixel_at(&after, 80, 60, 60), [255, 255, 255, 255]);
    assert_eq!(
        after, before,
        "masked card pixels must survive the compatibility copy"
    );
}

#[test]
fn fig_relaxed_export_hides_outline_mask_style_without_hiding_masked_content() {
    let doc = card_document(
        json!({
            "id":"mask","name":"Mask","kind":"rectangle",
            "width":40,"height":40,"transform":[1.0,0.0,0.0,1.0,8.0,8.0],
            "mask":true,"maskType":"shape",
            "fills":[{"kind":"solid","color":"#ff0000"}]
        }),
        json!({
            "id":"card","name":"Card","kind":"rectangle",
            "width":80,"height":10,"transform":[1.0,0.0,0.0,1.0,0.0,8.0],
            "fills":[{"kind":"solid","color":"#00ff00"}]
        }),
        json!({}),
    );
    let before_json = serde_json::to_value(&doc).unwrap();
    let before = render_document(&doc, 80, 80);
    assert_eq!(pixel_at(&before, 80, 10, 12), [0, 255, 0, 255]);
    assert_eq!(pixel_at(&before, 80, 50, 12), [255, 255, 255, 255]);
    assert_eq!(pixel_at(&before, 80, 10, 30), [255, 0, 0, 255]);

    let error = fig::export_fig(&doc).expect_err("painted outline mask must refuse by default");
    assert!(error.to_string().contains("outline mask"), "{error}");
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    assert!(
        discarded.contains("discarded-outline-mask-style"),
        "{discarded:?}"
    );
    assert_eq!(serde_json::to_value(&doc).unwrap(), before_json);

    let reopened = fig::import_fig_native(&bytes).expect("compatibility archive must reopen");
    let mask = reopened
        .nodes
        .values()
        .find(|node| node.name == "Mask")
        .expect("mask survives");
    assert!(mask.mask && mask.visible);
    assert!(
        reopened
            .nodes
            .values()
            .find(|node| node.name == "Card")
            .is_some_and(|node| node.visible)
    );
    let after = render_document(&reopened, 80, 80);
    assert_eq!(
        pixel_at(&after, 80, 10, 12),
        [0, 255, 0, 255],
        "masked card content must stay visible after its mask style is discarded"
    );
    assert_eq!(
        pixel_at(&after, 80, 50, 12),
        [255, 255, 255, 255],
        "masked content must stay clipped to the mask geometry"
    );
    assert_eq!(
        pixel_at(&after, 80, 10, 30),
        [255, 255, 255, 255],
        "the discarded mask underpaint must not be painted"
    );
}

#[test]
fn fig_relaxed_export_preserves_an_alpha_mask_without_masking_content_out() {
    let doc = card_document(
        json!({
            "id":"mask","name":"Mask","kind":"rectangle",
            "width":40,"height":40,"transform":[1.0,0.0,0.0,1.0,8.0,8.0],
            "mask":true,"maskType":"alpha",
            "fills":[{"kind":"solid","color":"#ffffff"}]
        }),
        json!({
            "id":"card","name":"Card","kind":"rectangle",
            "width":80,"height":80,
            "fills":[{"kind":"solid","color":"#0000ff"}]
        }),
        json!({}),
    );
    let before = render_document(&doc, 80, 80);
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    assert!(!discarded.contains("discarded-outline-mask-style"));
    let reopened = fig::import_fig_native(&bytes).expect("archive must reopen");
    assert_eq!(render_document(&reopened, 80, 80), before);
}

#[test]
fn fig_relaxed_export_still_refuses_unlisted_unsupported_features() {
    let nodes = json!({
        "a": {"id":"a","name":"Controls","kind":"rectangle","width":40,"height":40,
            "effects": [{
                "id":"fx","kind":"color-controls","color":"#000000","visible":true,
                "colorControls":{"brightness":0.0,"contrast":1.0,"saturation":1.0,"hue":0.0}
            }]}
    });
    let doc = document(nodes, json!({}));
    assert!(fig::export_fig(&doc).is_err());
    let error =
        fig::export_fig_relaxed(&doc, None).expect_err("unlisted feature must keep refusing");
    assert!(
        error.to_string().contains("color-controls effect"),
        "{error}"
    );
}

fn gradient_document(kind: &str) -> Document {
    let nodes = json!({
        "a": {"id":"a","name":"Gradient","kind":"rectangle","width":80,"height":80,
            "fills": [{
                "kind": kind, "color": "#1439d3", "angle": 45.0,
                "stops": [{"offset":0.0,"color":"#1439d3"},{"offset":1.0,"color":"#2a9d5b"}]
            }]}
    });
    document(nodes, json!({}))
}

#[test]
fn sketch_export_report_reports_diamond_only_for_diamond_gradient() {
    let diamond = gradient_document("diamond");
    let (_, notes) = interop::export_sketch_report(&diamond).expect("diamond export");
    assert!(
        notes
            .iter()
            .any(|note| note == "Sketch: fill-diamond->radial"),
        "diamond gradient must report its radial approximation: {notes:?}"
    );
    for kind in ["linear", "radial", "angular"] {
        let doc = gradient_document(kind);
        let (_, notes) = interop::export_sketch_report(&doc).expect("gradient export");
        assert!(
            !notes
                .iter()
                .any(|note| note.contains("fill-diamond->radial")),
            "{kind} gradient must not report the diamond notice: {notes:?}"
        );
    }
}

fn ellipse_document(arc: Option<Value>, corner_radius: f64) -> Document {
    let nodes = json!({
        "a": {"id":"a","name":"Ellipse","kind":"ellipse","width":40,"height":40,
            "arc": arc, "cornerRadius": corner_radius,
            "fills": [{"kind":"solid","color":"#00aa00"}]}
    });
    document(nodes, json!({}))
}

#[test]
fn sketch_baked_export_accepts_parametric_arc_where_default_refuses() {
    let doc = ellipse_document(
        Some(json!({"innerRadius":0.0,"startAngle":0.118,"sweepAngle":-4.126})),
        0.0,
    );
    let error =
        interop::export_sketch(&doc).expect_err("default export keeps refusing parametric arcs");
    assert!(error.to_string().contains("parametric arc"), "{error}");
    let (bytes, baked) = interop::export_sketch_baked(&doc).expect("explicit vector baking");
    assert!(baked >= 1);
    assert!(
        interop::import_sketch_report(&bytes).is_ok(),
        "baked archive must reopen"
    );
}

#[test]
fn sketch_baked_export_accepts_rounded_oval_where_default_refuses() {
    let doc = ellipse_document(
        Some(json!({"innerRadius":0.0,"startAngle":0.0,"sweepAngle":std::f64::consts::TAU})),
        2.48,
    );
    let error =
        interop::export_sketch(&doc).expect_err("default export keeps refusing rounded ovals");
    assert!(error.to_string().contains("rounded oval"), "{error}");
    let (bytes, baked) = interop::export_sketch_baked(&doc).expect("explicit vector baking");
    assert!(baked >= 1);
    assert!(
        interop::import_sketch_report(&bytes).is_ok(),
        "baked archive must reopen"
    );
}

#[test]
fn sketch_baked_export_accepts_scaled_placement_where_default_refuses() {
    let nodes = json!({
        "a": {"id":"a","name":"Scaled","kind":"rectangle","width":40,"height":40,
            "transform":[2.0,0.0,0.0,2.0,10.0,20.0],
            "fills": [{"kind":"solid","color":"#00aa00"}]}
    });
    let doc = document(nodes, json!({}));
    let error =
        interop::export_sketch(&doc).expect_err("default export keeps refusing scaled placement");
    assert!(error.to_string().contains("scaled or sheared"), "{error}");
    let (bytes, baked) = interop::export_sketch_baked(&doc).expect("explicit affine baking");
    assert!(baked >= 1);
    assert!(
        interop::import_sketch_report(&bytes).is_ok(),
        "baked archive must reopen"
    );
}

#[test]
fn fig_relaxed_export_reports_dropped_explicit_p3_compositing_space() {
    let nodes = json!({"a": rect("a")});
    let doc = document(
        nodes.clone(),
        json!({"colorManagement": {
            "documentSpace": "display-p3",
            "referenceWhiteNits": 203,
            "peakLuminanceNits": 1000,
            "compositingSpace": "display-p3"
        }}),
    );
    let before = serde_json::to_value(&doc).unwrap();
    let error = fig::export_fig(&doc)
        .expect_err("default FIG export must refuse explicit P3 compositing space");
    assert!(error.to_string().contains("compositing space"), "{error}");
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    assert!(
        discarded.contains("discarded-display-p3-compositing-space"),
        "{discarded:?}"
    );
    let reopened = fig::import_fig_native(&bytes).expect("compatibility archive must reopen");
    let settings = reopened
        .color_management
        .expect("document P3 profile is still kept");
    assert_eq!(
        settings.document_space,
        futureox_design_kernel::color::ColorSpace::DisplayP3
    );
    assert_eq!(settings.compositing_space, None);
    assert_eq!(serde_json::to_value(&doc).unwrap(), before);

    // Negative control: ordinary Display P3 documents without an explicit
    // compositing space keep their strict export and unchanged diagnostics.
    let plain = document(
        nodes,
        json!({"colorManagement": {
            "documentSpace": "display-p3",
            "referenceWhiteNits": 203,
            "peakLuminanceNits": 1000
        }}),
    );
    let plain_bytes = fig::export_fig(&plain).expect("plain P3 document exports strictly");
    let (_, plain_discarded) =
        fig::export_fig_relaxed(&plain, None).expect("plain P3 compatibility copy");
    assert!(!plain_discarded.contains("discarded-display-p3-compositing-space"));
    assert!(!plain_bytes.is_empty());
}
