use super::super::{Budget, COMPOSITING_BYTES, Engine, Pixel, Rect, RenderOptions};
use crate::source_bitmap_pixels::Access;
use crate::source_bitmap_pixels_tests::pose_file;
use serde_json::json;

fn sample(access: Access, image: &str, effect: bool) -> (Engine, RenderOptions, Rect) {
    let mut doc = json!({
        "schemaVersion":19,"id":"d","name":"Stack",
        "pages":[{"id":"p","name":"p","background":"#4b2957","children":["frame"]}],
        "nodes":{
            "frame":{"id":"frame","kind":"frame","clip":true,"width":49,"height":53,
                "children":["group"],"fills":[{"kind":"solid","color":"#4578bc"}]},
            "group":{"id":"group","kind":"group","width":49,"height":53,"opacity":0.86,
                "children":["base","nested","top"]},
            "base":{"id":"base","kind":"rectangle","width":49,"height":53,
                "fills":[{"kind":"solid","color":"#41a340","opacity":0.3}]},
            "nested":{"id":"nested","kind":"group","width":49,"height":53,"clip":true,
                "children":["masked"]},
            "masked":{"id":"masked","kind":"group","width":49,"height":53,
                "blend":"pass-through","children":["mask","image"]},
            "mask":{"id":"mask","kind":"ellipse","mask":true,"maskType":"luminance",
                "width":48.5,"height":51.25,"transform":[1,0,0,1,0.25,0.875],
                "fills":[{"kind":"solid","color":"#6dac28","opacity":0.7}]},
            "image":{"id":"image","kind":"rectangle","width":49,"height":53,
                "fills":[{"kind":"image","image":image,"fit":"stretch","color":"#000000"}]},
            "top":{"id":"top","kind":"ellipse","width":32,"height":45,
                "transform":[1,0,0,1,8.25,4.125],"opacity":0.42,
                "fills":[{"kind":"solid","color":"#f16996"}]}
        }
    });
    if effect {
        doc["nodes"]["image"]["effects"] = json!([{"kind":"blur","radius":1.25,"color":"#000000"}]);
    }
    let mut e = Engine::new();
    e.set_source_bitmaps(Some(access.for_cpu_frame()));
    e.load_document(&doc.to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p","width":193,"height":207,"transparent":false,
        "view":{"x":-0.25,"y":-1.625,"zoom":4},"rasterProfile":"analytic"
    }))
    .unwrap();
    (e, options, Rect::new(0, 0, 193, 207))
}

fn render(
    e: &mut Engine,
    options: &RenderOptions,
    viewport: Rect,
    budget: &Budget,
) -> Result<Vec<Pixel>, String> {
    let mut frames = e.render_surfaces_with_budget(options, false, viewport, 0, budget.clone())?;
    Ok(frames.remove(0).pixels)
}

#[test]
fn streamed_mask_bands_match_every_full_frame_float_and_release_the_ledger() {
    let (root, uri, access) = pose_file("banded-source", 91, 77);
    let (mut e, options, viewport) = sample(access.clone(), &uri, false);
    let full = Budget::new(COMPOSITING_BYTES);
    let expected = render(&mut e, &options, viewport, &full).unwrap();
    let original = e.stats().clone();
    let limit = full.usage().peak_bytes * 2 / 3;
    assert_eq!(full.usage().live_bytes, 0);
    assert!(expected.windows(2).any(|p| p[0].0 != p[1].0));
    // The same file grant on a non-display operation cannot take this path.
    e.set_source_bitmaps(Some(access.clone()));
    let other = Budget::new(limit);
    assert_eq!(
        render(&mut e, &options, viewport, &other).err().as_deref(),
        Some("Compositing memory budget exceeded")
    );
    assert_eq!(other.usage().live_bytes, 0);
    e.set_source_bitmaps(Some(access.clone().for_cpu_frame()));
    let limited = Budget::new(limit);
    let actual = render(&mut e, &options, viewport, &limited).unwrap();
    assert_eq!(actual.len(), expected.len());
    for (a, b) in actual.iter().zip(&expected) {
        assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
    }
    assert_eq!(e.stats().nodes, original.nodes);
    assert_eq!(e.stats().culled, original.culled);
    assert_eq!(e.stats().shaded_pixels, original.shaded_pixels);
    assert_eq!(
        limited.usage().allocated_surface_pixels,
        full.usage().allocated_surface_pixels
    );
    assert_eq!(limited.usage().rejections, 0);
    assert!(limited.usage().peak_bytes <= limit);
    assert_eq!(limited.usage().live_bytes, 0);
    assert!(access.sample_accounting().row_reads > 0);
    assert_eq!(access.sample_accounting().live_resident, 0);
    assert_eq!(access.sample_accounting().live_in_flight, 0);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn neighbourhood_filters_stay_whole_and_failed_frames_release_their_budget() {
    let (root, uri, access) = pose_file("banded-source-blur", 91, 77);
    let (mut e, options, viewport) = sample(access.clone(), &uri, true);
    let full = Budget::new(COMPOSITING_BYTES);
    let expected = render(&mut e, &options, viewport, &full).unwrap();
    let low = Budget::new(full.usage().peak_bytes * 2 / 3);
    assert_eq!(
        render(&mut e, &options, viewport, &low).err().as_deref(),
        Some("Compositing memory budget exceeded")
    );
    assert_eq!(low.usage().live_bytes, 0);
    let actual = render(&mut e, &options, viewport, &full).unwrap();
    assert_eq!(actual, expected);
    assert_eq!(access.sample_accounting().live_resident, 0);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn cancelling_banded_paint_discards_the_partial_frame_and_allows_a_clean_retry() {
    let (root, uri, access) = pose_file("banded-source-cancel", 91, 77);
    let (mut e, options, viewport) = sample(access.clone(), &uri, false);
    let full = Budget::new(COMPOSITING_BYTES);
    let expected = render(&mut e, &options, viewport, &full).unwrap();
    let limit = full.usage().peak_bytes * 2 / 3;
    let limited = Budget::new(limit);
    let meter = limited.clone();
    // Wait until more than half the original surface work has been reached.
    let halfway = full.usage().allocated_surface_pixels / 2;
    let cancelled = crate::render_cancellation::with_probe(
        move || meter.usage().allocated_surface_pixels > halfway,
        || render(&mut e, &options, viewport, &limited),
    );
    assert_eq!(
        cancelled.err().as_deref(),
        Some(crate::error_codes::PREVIEW_CANCELLED)
    );
    assert_eq!(limited.usage().live_bytes, 0);
    assert_eq!(access.sample_accounting().live_resident, 0);
    assert_eq!(access.sample_accounting().live_in_flight, 0);
    let actual = render(&mut e, &options, viewport, &Budget::new(limit)).unwrap();
    assert_eq!(actual, expected);
    std::fs::remove_dir_all(root).unwrap();
}
