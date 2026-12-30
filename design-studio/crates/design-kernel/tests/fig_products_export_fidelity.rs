//! Regression tests for Figma `.fig` board PNG export fidelity (#1363):
//! 1. Default `Figma` coherent sampling in `Engine::render_region_png` for
//!    unmanaged `.fig` documents (`figDocument.source == "figma"`), preventing
//!    uncorrelated fill + outside-stroke alpha conflation on status dots while
//!    preserving `Analytic` for Sketch-bound layers and oversized exports.
//! 2. Preservation and butt-termination of explicit zero-length straight seam
//!    edges (`v_a != v_b`, `pos(v_a) == pos(v_b)`, `c1 == None`, `c2 == None`)
//!    across curve Booleans and stroke expansion (e.g. `Notification / Shape`).
//! 3. Subpixel-accurate local stroke flattening and arc/cap tessellation under
//!    `compatible` (`Figma` / `FigmaSoftware`) profiles.

use futureox_design_kernel::{
    Engine,
    export::{ExportBounds, RegionRequest},
    fidelity::RasterProfile,
};
use serde_json::json;

fn decode_rgba(png: &[u8]) -> image::RgbaImage {
    image::load_from_memory(png)
        .expect("valid PNG")
        .into_rgba8()
}

fn pixel(img: &image::RgbaImage, x: u32, y: u32) -> [u8; 4] {
    img.get_pixel(x, y).0
}

fn status_dots() -> serde_json::Value {
    json!({
        "schemaVersion": 7,
        "id": "doc-status-dots",
        "name": "Header Dots",
        "rasterProfile": "analytic",
        "designSystem": {
            "collections": {},
            "variables": {},
            "activeModes": {},
            "styles": {},
            "libraries": {},
            "sketchContainers": {
                "figDocument": { "source": "figma" }
            }
        },
        "pages": [{
            "id": "p",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["board"]
        }],
        "nodes": {
            "board": {
                "id": "board",
                "kind": "frame",
                "name": "HeaderSlice",
                "transform": [1.0, 0.0, 0.0, 1.0, 100.0, 50.0],
                "width": 32.0,
                "height": 24.0,
                "clip": true,
                "fills": [{ "id": "bg", "kind": "solid", "color": "#ffffff", "opacity": 1.0, "visible": true }],
                "children": ["profile-dot", "message-dot"]
            },
            "profile-dot": {
                "id": "profile-dot",
                "kind": "rectangle",
                "name": "Profile Dot",
                "transform": [1.0, 0.0, 0.0, 1.0, 3.0, 4.0],
                "width": 10.0,
                "height": 10.0,
                "radii": [5.0, 5.0, 5.0, 5.0],
                "fills": [{
                    "id": "f1",
                    "kind": "solid",
                    "color": "color(srgb 0.03529411926865578 0.7137255072593689 0.4274509847164154 / 1)",
                    "opacity": 1.0,
                    "visible": true
                }],
                "strokes": [{
                    "id": "s1",
                    "width": 3.0,
                    "align": "outside",
                    "cap": "butt",
                    "join": "miter",
                    "visible": true,
                    "paint": { "id": "sp1", "kind": "solid", "color": "#ffffff", "opacity": 1.0, "visible": true }
                }]
            },
            "message-dot": {
                "id": "message-dot",
                "kind": "rectangle",
                "name": "Message Dot",
                "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 6.0],
                "width": 6.0,
                "height": 6.0,
                "radii": [3.0, 3.0, 3.0, 3.0],
                "fills": [{
                    "id": "f2",
                    "kind": "solid",
                    "color": "color(srgb 0.03529411926865578 0.7137255072593689 0.4274509847164154 / 1)",
                    "opacity": 1.0,
                    "visible": true
                }],
                "strokes": [{
                    "id": "s2",
                    "width": 3.0,
                    "align": "outside",
                    "cap": "butt",
                    "join": "miter",
                    "visible": true,
                    "paint": { "id": "sp2", "kind": "solid", "color": "#ffffff", "opacity": 1.0, "visible": true }
                }]
            }
        }
    })
}

#[test]
fn sketch_fig_reopen_keeps_analytic_png_without_reclassifying_other_fig_files() {
    use futureox_design_kernel::{fig, scene::Document};

    let mut source = status_dots();
    source["designSystem"]["sketchContainers"] = json!({"currentPageIndex": 0});
    let mut doc: Document = serde_json::from_value(source).unwrap();
    let png = |doc: &Document, raster_profile| {
        let mut engine = Engine::new();
        engine.load_document(&serde_json::to_string(doc).unwrap()).unwrap();
        engine.render_region_png(&RegionRequest {
            page_id: doc.pages[0].id.clone(),
            bounds: ExportBounds { x: 100., y: 50., width: 32., height: 24. },
            scale: 1.,
            node_ids: None,
            raster_profile,
            color_output: None,
        }).unwrap()
    };
    let archive = fig::export_fig(&doc).unwrap();
    let before = png(&doc, None);
    for reopened in [
        fig::import_fig_native(&archive).unwrap(),
        fig::import_fig_native_pooled(&archive).unwrap().0,
    ] {
        assert!(png(&reopened, None) == before);
        assert!(png(&reopened, Some(RasterProfile::Figma)) != before);
    }
    doc.raster_profile = Some(RasterProfile::Figma);
    let ordinary = fig::import_fig_native(&fig::export_fig(&doc).unwrap()).unwrap();
    assert!(png(&ordinary, None) == png(&ordinary, Some(RasterProfile::Figma)));
}

#[test]
fn fig_document_region_png_uses_coherent_figma_sampling_for_outside_stroked_status_dots() {
    let doc = status_dots();
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();

    // Default `raster_profile: None` on a `.fig` document must use coherent `Figma` sampling.
    let default_png = engine
        .render_region_png(&RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 100.,
                y: 50.,
                width: 32.,
                height: 24.,
            },
            scale: 1.,
            node_ids: Some(vec!["board".into()]),
            raster_profile: None,
            color_output: None,
        })
        .unwrap();
    let img = decode_rgba(&default_png);
    // Profile Dot at (3, 4) -> local offset (+7, +0) = (10, 4) matches Figma (1402, 20).
    assert_eq!(pixel(&img, 10, 4), [163, 227, 200, 255]);
    // Message Dot at (20, 6) -> local offset (+4, +0) = (24, 6) matches Figma (1271, 31).
    assert_eq!(pixel(&img, 24, 6), [117, 214, 172, 255]);

    // Negative control: explicit `Analytic` exhibits uncorrelated fill/outside-stroke conflation.
    let analytic_png = engine
        .render_region_png(&RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 100.,
                y: 50.,
                width: 32.,
                height: 24.,
            },
            scale: 1.,
            node_ids: Some(vec!["board".into()]),
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .unwrap();
    let analytic_img = decode_rgba(&analytic_png);
    assert_eq!(pixel(&analytic_img, 10, 4), [232, 248, 242, 255]);
    assert_eq!(pixel(&analytic_img, 24, 6), [178, 232, 209, 255]);

    // Appended Sketch layers inside a `.fig` document keep `Analytic` when `raster_profile` is None.
    let mut mixed = doc;
    mixed["designSystem"]["sketchContainers"]["nodeMetadata"] = json!({
        "profile-dot": { "bindings": { "sketchObjectId": "sketch-dot-1" } }
    });
    engine.load_document(&mixed.to_string()).unwrap();
    let sketch_png = engine
        .render_region_png(&RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 100.,
                y: 50.,
                width: 32.,
                height: 24.,
            },
            scale: 1.,
            node_ids: Some(vec!["board".into()]),
            raster_profile: None,
            color_output: None,
        })
        .unwrap();
    assert_eq!(decode_rgba(&sketch_png).as_raw(), analytic_img.as_raw());
}

#[test]
fn boolean_xor_preserves_zero_length_seam_edge_without_round_join_bleed() {
    let doc = json!({
        "schemaVersion": 16,
        "id": "doc-bell-seam",
        "name": "Notification Bell",
        "pages": [{
            "id": "p",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["board"]
        }],
        "nodes": {
            "board": {
                "id": "board",
                "kind": "frame",
                "name": "HeaderIcon",
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "width": 22.0,
                "height": 22.0,
                "clip": true,
                "fills": [{ "id": "bg", "kind": "solid", "color": "#ffffff", "opacity": 1.0, "visible": true }],
                "children": ["bell-xor"]
            },
            "bell-xor": {
                "id": "bell-xor",
                "kind": "vector",
                "name": "Shape",
                "booleanOperation": "exclude",
                "transform": [1.0, 0.0, 0.0, 1.0, 2.0, 2.0],
                "width": 18.0,
                "height": 17.996810913085938,
                "fills": [],
                "strokes": [{
                    "id": "s-bell",
                    "width": 2.0,
                    "align": "center",
                    "cap": "round",
                    "join": "round",
                    "visible": true,
                    "paint": {
                        "id": "p-bell",
                        "kind": "solid",
                        "color": "color(srgb 0.5098039507865906 0.5686274766921997 0.6627451181411743 / 1)",
                        "opacity": 1.0,
                        "visible": true
                    }
                }],
                "network": { "vertices": [], "edges": [], "fillRule": "evenodd" },
                "children": ["bell-body", "bell-clapper"]
            },
            "bell-body": {
                "id": "bell-body",
                "kind": "vector",
                "name": "Path",
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "width": 18.0,
                "height": 13.5,
                "fills": [],
                "strokes": [],
                "network": {
                    "fillRule": "evenodd",
                    "filledFaces": [["e0", "e1", "e2", "e3", "e4", "e5", "e6", "e7"]],
                    "vertices": [
                        { "id": "v0", "x": 18.0, "y": 13.5 },
                        { "id": "v1", "x": 0.0, "y": 13.5 },
                        { "id": "v2", "x": 2.700000047683716, "y": 10.800000190734863 },
                        { "id": "v3", "x": 2.700000047683716, "y": 6.299999713897705 },
                        { "id": "v4", "x": 9.0, "y": 0.0 },
                        { "id": "v5", "x": 15.300000190734863, "y": 6.299999713897705 },
                        { "id": "v6", "x": 15.300000190734863, "y": 10.800000190734863 },
                        { "id": "v7", "x": 18.0, "y": 13.5 }
                    ],
                    "edges": [
                        { "id": "e0", "from": "v0", "to": "v1", "c1": null, "c2": null },
                        { "id": "e1", "from": "v1", "to": "v2", "c1": { "x": 1.4911688566207886, "y": 13.5 }, "c2": { "x": 2.700000047683716, "y": 12.291169047355652 } },
                        { "id": "e2", "from": "v2", "to": "v3", "c1": null, "c2": null },
                        { "id": "e3", "from": "v3", "to": "v4", "c1": { "x": 2.700000099530726, "y": 2.820605754852295 }, "c2": { "x": 5.52060604095459, "y": 0.0 } },
                        { "id": "e4", "from": "v4", "to": "v5", "c1": { "x": 12.47939395904541, "y": 0.0 }, "c2": { "x": 15.300000138887853, "y": 2.820605754852295 } },
                        { "id": "e5", "from": "v5", "to": "v6", "c1": null, "c2": null },
                        { "id": "e6", "from": "v6", "to": "v7", "c1": { "x": 15.300000190734863, "y": 12.291169047355652 }, "c2": { "x": 16.50883114337921, "y": 13.5 } },
                        { "id": "e7", "from": "v7", "to": "v0", "c1": null, "c2": null }
                    ]
                }
            },
            "bell-clapper": {
                "id": "bell-clapper",
                "kind": "vector",
                "name": "Clapper",
                "transform": [1.0, 0.0, 0.0, 1.0, 7.442999839782715, 17.098405838012695],
                "width": 3.114000082015991,
                "height": 0.8999999761581421,
                "fills": [],
                "strokes": [],
                "network": {
                    "fillRule": "evenodd",
                    "filledFaces": [["e0", "e1", "e2"]],
                    "vertices": [
                        { "id": "v0", "x": 3.114000082015991, "y": 0.0015946744242683053 },
                        { "id": "v1", "x": 1.5570000410079956, "y": 0.8984053134918213 },
                        { "id": "v2", "x": 0.0, "y": 0.0015946744242683053 }
                    ],
                    "edges": [
                        { "id": "e0", "from": "v0", "to": "v1", "c1": { "x": 2.7919820845127106, "y": 0.5567185996333137 }, "c2": { "x": 2.198761761188507, "y": 0.8984053134918213 } },
                        { "id": "e1", "from": "v1", "to": "v2", "c1": { "x": 0.9152383208274841, "y": 0.8984053134918213 }, "c2": { "x": 0.32201799750328064, "y": 0.5567185996333137 } },
                        { "id": "e2", "from": "v2", "to": "v0", "c1": null, "c2": null }
                    ]
                }
            }
        }
    });

    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let png = engine
        .render_region_png(&RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 22.,
                height: 22.,
            },
            scale: 1.,
            node_ids: Some(vec!["board".into()]),
            raster_profile: Some(RasterProfile::Figma),
            color_output: None,
        })
        .unwrap();
    let img = decode_rgba(&png);
    // Left interior 180-degree cusp v1 at (2 + 0, 2 + 13.5) = (2.0, 15.5) emits its round join into x = 1.
    assert_eq!(pixel(&img, 1, 15), [130, 145, 169, 255]);
    // Right zero-length seam edge e7 (v7 -> v0) at (2 + 18, 2 + 13.5) = (20.0, 15.5) terminates cleanly at x = 20
    // (corresponds to (1316, 44..46) on 02_E-Commerce_Products).
    assert_eq!(pixel(&img, 19, 15), [130, 145, 169, 255]);
    assert_eq!(pixel(&img, 20, 14), [255, 255, 255, 255]);
    assert_eq!(pixel(&img, 20, 15), [255, 255, 255, 255]);
    assert_eq!(pixel(&img, 20, 16), [255, 255, 255, 255]);
}

#[test]
fn compatible_figma_profile_tessellates_small_round_caps_without_dodecagon_clipping() {
    let doc = json!({
        "schemaVersion": 10,
        "id": "doc-plus-cap",
        "name": "Plus Icon",
        "pages": [{
            "id": "p",
            "name": "Page 1",
            "background": "#007bff",
            "children": ["btn"]
        }],
        "nodes": {
            "btn": {
                "id": "btn",
                "kind": "frame",
                "name": "Add button",
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "width": 20.0,
                "height": 20.0,
                "clip": true,
                "fills": [{ "id": "bg", "kind": "solid", "color": "#007bff", "opacity": 1.0, "visible": true }],
                "children": ["vline"]
            },
            "vline": {
                "id": "vline",
                "kind": "vector",
                "name": "Vertical",
                "transform": [1.0, 0.0, 0.0, 1.0, 9.5, 3.0],
                "width": 1.0,
                "height": 14.0,
                "fills": [],
                "strokes": [{
                    "id": "s",
                    "width": 2.0,
                    "align": "center",
                    "cap": "round",
                    "join": "round",
                    "visible": true,
                    "paint": { "id": "sp", "kind": "solid", "color": "#ffffff", "opacity": 1.0, "visible": true }
                }],
                "network": {
                    "fillRule": "evenodd",
                    "vertices": [
                        { "id": "v0", "x": 0.5, "y": 0.0 },
                        { "id": "v1", "x": 0.5, "y": 14.0 }
                    ],
                    "edges": [
                        { "id": "e0", "from": "v0", "to": "v1", "c1": null, "c2": null }
                    ]
                }
            }
        }
    });

    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let png = engine
        .render_region_png(&RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 20.,
                height: 20.,
            },
            scale: 1.,
            node_ids: Some(vec!["btn".into()]),
            raster_profile: Some(RasterProfile::Figma),
            color_output: None,
        })
        .unwrap();
    let img = decode_rgba(&png);
    // Exact r=1 round cap centered at (10.0, 3.0) covers 14/16 Figma subsamples in (9, 2) and (10, 2),
    // yielding [223, 239, 255, 255] instead of the coarse 12-gon [191, 223, 255, 255].
    assert_eq!(pixel(&img, 9, 2), [223, 239, 255, 255]);
    assert_eq!(pixel(&img, 10, 2), [223, 239, 255, 255]);
}
