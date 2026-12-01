//! Issue #1331: `.fig` component rounded-rectangle (`184×96`, `cornerRadius = 12`,
//! `#D9D9D9` 100% solid fill, no stroke/effects) 1× and 2× PNG export precision.
use futureox_design_kernel::{
    Engine,
    export::{ExportBounds, RegionRequest},
    fidelity::RasterProfile,
    fig, interop,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::Write;

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn decode_png(png: &[u8]) -> image::RgbaImage {
    image::load_from_memory(png).unwrap().into_rgba8()
}

/// Build a real `.fig` ZIP archive (`canvas.fig` encoded against the embedded
/// Kiwi schema + `meta.json`) containing a `SYMBOL` component (`width × height`)
/// at `(100, 80)` with a `ROUNDED_RECTANGLE` child (`cornerRadius = radius`,
/// `#D9D9D9` 100% solid fill, no stroke/effects) and 1× / 2× PNG export presets.
fn build_component_rounded_rect_fig(width: f64, height: f64, radius: f64) -> Vec<u8> {
    let seed = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../testing/fixtures/design/fig-interop-v106.fig"
    ))
    .unwrap();
    let files = interop::read_zip_public(&seed).unwrap();
    let canvas_template = files.get("canvas.fig").expect("seed canvas.fig");

    let gray = 217.0 / 255.0; // #D9D9D9 exact UNORM8 float
    let tree = json!({
        "nodeChanges": [
            {
                "guid": { "sessionID": 1, "localID": 1 },
                "type": "DOCUMENT",
                "name": "Issue 1331 Rounded Export",
                "documentColorProfile": "SRGB"
            },
            {
                "guid": { "sessionID": 1, "localID": 2 },
                "type": "CANVAS",
                "name": "Page 1",
                "parentIndex": { "guid": { "sessionID": 1, "localID": 1 }, "position": "a" },
                "backgroundColor": { "r": 245.0 / 255.0, "g": 245.0 / 255.0, "b": 245.0 / 255.0, "a": 1.0 }
            },
            {
                "guid": { "sessionID": 1, "localID": 3 },
                "type": "SYMBOL",
                "name": "CardComponent",
                "visible": true,
                "opacity": 1.0,
                "blendMode": "PASS_THROUGH",
                "parentIndex": { "guid": { "sessionID": 1, "localID": 2 }, "position": "a" },
                "size": { "x": width, "y": height },
                "transform": { "m00": 1.0, "m01": 0.0, "m02": 100.0, "m10": 0.0, "m11": 1.0, "m12": 80.0 },
                "frameMaskDisabled": true,
                "exportSettings": [
                    {
                        "imageType": "PNG",
                        "suffix": "",
                        "constraint": { "type": "CONTENT_SCALE", "value": 1.0 }
                    },
                    {
                        "imageType": "PNG",
                        "suffix": "@2x",
                        "constraint": { "type": "CONTENT_SCALE", "value": 2.0 }
                    }
                ]
            },
            {
                "guid": { "sessionID": 1, "localID": 4 },
                "type": "ROUNDED_RECTANGLE",
                "name": "RoundedSurface",
                "visible": true,
                "opacity": 1.0,
                "blendMode": "PASS_THROUGH",
                "parentIndex": { "guid": { "sessionID": 1, "localID": 3 }, "position": "a" },
                "size": { "x": width, "y": height },
                "transform": { "m00": 1.0, "m01": 0.0, "m02": 0.0, "m10": 0.0, "m11": 1.0, "m12": 0.0 },
                "cornerRadius": radius,
                "fillPaints": [
                    {
                        "type": "SOLID",
                        "visible": true,
                        "opacity": 1.0,
                        "blendMode": "NORMAL",
                        "color": { "r": gray, "g": gray, "b": gray, "a": 1.0 }
                    }
                ],
                "exportSettings": [
                    {
                        "imageType": "PNG",
                        "suffix": "",
                        "constraint": { "type": "CONTENT_SCALE", "value": 1.0 }
                    },
                    {
                        "imageType": "PNG",
                        "suffix": "@2x",
                        "constraint": { "type": "CONTENT_SCALE", "value": 2.0 }
                    }
                ]
            },
            {
                "guid": { "sessionID": 1, "localID": 6 },
                "type": "SYMBOL",
                "name": "DirectRoundedComponent",
                "visible": true,
                "opacity": 1.0,
                "blendMode": "PASS_THROUGH",
                "parentIndex": { "guid": { "sessionID": 1, "localID": 2 }, "position": "c" },
                "size": { "x": width, "y": height },
                "transform": { "m00": 1.0, "m01": 0.0, "m02": 100.0, "m10": 0.0, "m11": 1.0, "m12": 80.0 },
                "cornerRadius": radius,
                "fillPaints": [
                    {
                        "type": "SOLID",
                        "visible": true,
                        "opacity": 1.0,
                        "blendMode": "NORMAL",
                        "color": { "r": gray, "g": gray, "b": gray, "a": 1.0 }
                    }
                ]
            },
            {
                "guid": { "sessionID": 1, "localID": 5 },
                "type": "RECTANGLE",
                "name": "UnselectedBackdrop",
                "visible": true,
                "opacity": 1.0,
                "blendMode": "NORMAL",
                "parentIndex": { "guid": { "sessionID": 1, "localID": 2 }, "position": "b" },
                "size": { "x": width, "y": height },
                "transform": { "m00": 1.0, "m01": 0.0, "m02": 100.0, "m10": 0.0, "m11": 1.0, "m12": 80.0 },
                "fillPaints": [
                    {
                        "type": "SOLID",
                        "visible": true,
                        "opacity": 1.0,
                        "blendMode": "NORMAL",
                        "color": { "r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0 }
                    }
                ]
            }
        ]
    });

    let canvas_bytes = fig::rewrite_canvas(canvas_template, &tree).unwrap();
    let meta: Value = json!({ "file_name": "issue-1331-component.fig" });
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    zip.start_file("canvas.fig", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(&canvas_bytes).unwrap();
    zip.start_file("meta.json", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(meta.to_string().as_bytes()).unwrap();
    zip.finish().unwrap().into_inner()
}

fn export_region(
    engine: &mut Engine,
    page_id: &str,
    node_id: &str,
    scale: f64,
    width: f64,
    height: f64,
    profile: RasterProfile,
) -> image::RgbaImage {
    let png = engine
        .render_region_png(&RegionRequest {
            page_id: page_id.into(),
            bounds: ExportBounds {
                x: 100.0,
                y: 80.0,
                width,
                height,
            },
            scale,
            node_ids: Some(vec![node_id.into()]),
            raster_profile: Some(profile),
            color_output: None,
        })
        .unwrap();
    decode_png(&png)
}

#[test]
fn imported_fig_component_rounded_rect_matches_1x_and_2x_figma_export_contract() {
    let fig_bytes = build_component_rounded_rect_fig(184.0, 96.0, 12.0);
    assert!(interop::is_fig_file(&fig_bytes), "must be recognized as a .fig container");

    let report = interop::import_fig_report(&fig_bytes).unwrap();
    let doc = report.document;
    doc.validate().unwrap();
    let page_id = doc.pages[0].id.clone();

    let component = &doc.nodes["fig-1-3"];
    assert_eq!(component.kind, "frame");
    assert!(component.component.is_some(), "SYMBOL must import as a component master");
    assert_eq!((component.width, component.height), (184.0, 96.0));
    assert_eq!(component.export_settings.len(), 2);

    let rect = &doc.nodes["fig-1-4"];
    assert_eq!(rect.kind, "rectangle");
    assert_eq!((rect.width, rect.height), (184.0, 96.0));
    assert_eq!(rect.radii, [12.0, 12.0, 12.0, 12.0]);
    let pixel = futureox_design_kernel::color::pixel(None, &rect.fills[0].color, 1.0).unwrap();
    assert_eq!(
        pixel.0.map(|c| (c * 255.0).round() as u8),
        [217, 217, 217, 255],
        "FIG f32 color must quantize to #D9D9D9"
    );

    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();

    for (scale, expected_rgba_sha256) in [
        (
            1.0,
            "8305cbc36227c585200d899cde37a155123968b85c4540bdbda76fa31009f8d6",
        ),
        (
            2.0,
            "ebee5dd6bc1468317a66182d1260ba00b7e123e21af736335dfd59b8d04a49d1",
        ),
    ] {
        // Export both the component master ("fig-1-3") and the rounded-rect leaf ("fig-1-4")
        // across both Figma and FigmaSoftware profiles.
        let rect_figma =
            export_region(&mut engine, &page_id, "fig-1-4", scale, 184.0, 96.0, RasterProfile::Figma);
        let rect_software = export_region(
            &mut engine,
            &page_id,
            "fig-1-4",
            scale,
            184.0,
            96.0,
            RasterProfile::FigmaSoftware,
        );
        let comp_figma =
            export_region(&mut engine, &page_id, "fig-1-3", scale, 184.0, 96.0, RasterProfile::Figma);
        let comp_software = export_region(
            &mut engine,
            &page_id,
            "fig-1-3",
            scale,
            184.0,
            96.0,
            RasterProfile::FigmaSoftware,
        );
        let direct_comp_software = export_region(
            &mut engine,
            &page_id,
            "fig-1-6",
            scale,
            184.0,
            96.0,
            RasterProfile::FigmaSoftware,
        );

        let expected_dims = ((184.0 * scale) as u32, (96.0 * scale) as u32);
        assert_eq!(rect_figma.dimensions(), expected_dims);
        assert_eq!(rect_software.as_raw(), rect_figma.as_raw(), "rect software vs figma at {scale}x");
        assert_eq!(comp_figma.as_raw(), rect_figma.as_raw(), "component vs rect at {scale}x");
        assert_eq!(comp_software.as_raw(), rect_figma.as_raw(), "component software at {scale}x");
        assert_eq!(
            direct_comp_software.as_raw(),
            rect_figma.as_raw(),
            "direct rounded SYMBOL component software at {scale}x"
        );
        assert_eq!(
            sha256_hex(rect_software.as_raw()),
            expected_rgba_sha256,
            "RGBA SHA-256 at {scale}x"
        );

        // Interior center pixel is exact opaque #D9D9D9 ([217, 217, 217, 255]), and
        // transparent corner (0, 0) stays clear ([0, 0, 0, 0]) without picking up the
        // unselected white sibling backdrop ("fig-1-5").
        let mid_x = expected_dims.0 / 2;
        let mid_y = expected_dims.1 / 2;
        assert_eq!(rect_software.get_pixel(mid_x, mid_y).0, [217, 217, 217, 255]);
        assert_eq!(rect_software.get_pixel(0, 0).0, [0, 0, 0, 0]);
    }

    // Verified unpremultiplied partial-coverage corner pixel (6, 1) at 1×:
    // 162 / 0.7490196 -> 218 straight gray with alpha 191.
    let one_x = export_region(
        &mut engine,
        &page_id,
        "fig-1-3",
        1.0,
        184.0,
        96.0,
        RasterProfile::FigmaSoftware,
    );
    assert_eq!(one_x.get_pixel(6, 1).0, [218, 218, 218, 191]);

    // Scale consistency: 2× export of 184×96 r=12 matches 1× export of 368×192 r=24 byte-for-byte.
    let doubled_fig = build_component_rounded_rect_fig(368.0, 192.0, 24.0);
    let doubled_doc = interop::import_fig(&doubled_fig).unwrap();
    let doubled_page = doubled_doc.pages[0].id.clone();
    let mut doubled_engine = Engine::new();
    doubled_engine
        .load_document(&serde_json::to_string(&doubled_doc).unwrap())
        .unwrap();
    let doubled_1x = export_region(
        &mut doubled_engine,
        &doubled_page,
        "fig-1-3",
        1.0,
        368.0,
        192.0,
        RasterProfile::Figma,
    );
    let scaled_2x = export_region(
        &mut engine,
        &page_id,
        "fig-1-3",
        2.0,
        184.0,
        96.0,
        RasterProfile::FigmaSoftware,
    );
    assert_eq!(scaled_2x.as_raw(), doubled_1x.as_raw());

    // Non-Figma profiles keep their independent coverage contracts.
    let analytic = export_region(
        &mut engine,
        &page_id,
        "fig-1-3",
        1.0,
        184.0,
        96.0,
        RasterProfile::Analytic,
    );
    let subpixel = export_region(
        &mut engine,
        &page_id,
        "fig-1-3",
        1.0,
        184.0,
        96.0,
        RasterProfile::FigmaSubpixel,
    );
    assert_eq!(analytic.get_pixel(92, 48).0, [217, 217, 217, 255]);
    assert_eq!(subpixel.get_pixel(92, 48).0, [217, 217, 217, 255]);
    assert_ne!(analytic.as_raw(), one_x.as_raw());
}
