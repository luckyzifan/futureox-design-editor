//! Independent PNGs from Figma MCP on 2026-12-03. Each response was checked
//! against the original node's Plugin API export length, dimensions and MIME.
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{Value, json};

fn gap(actual: &[u8], expected: &[u8]) -> (usize, u8) {
    assert_eq!(actual.len(), expected.len());
    actual.chunks_exact(4).zip(expected.chunks_exact(4)).fold(
        (0usize, 0u8),
        |(count, max), (a, b)| {
            let error = a.iter().zip(b).map(|(&x, &y)| x.abs_diff(y)).max().unwrap();
            (count + usize::from(error > 0), max.max(error))
        },
    )
}

#[test]
fn mcp_filter_dither_improves_original_exports_without_changing_the_chrome_profile() {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../../../frontend/design-client/public/fidelity/combined-2026-10-08/cases.json"
    ))
    .unwrap();
    let fixtures: &[(&str, u32, &[u8], usize, u8)] = &[
        (
            "BlurQA-4",
            1,
            include_bytes!("fixtures/figma-mcp-filter-20261203/BlurQA-4.png"),
            382,
            2,
        ),
        (
            "BlurQA-8",
            1,
            include_bytes!("fixtures/figma-mcp-filter-20261203/BlurQA-8.png"),
            833,
            2,
        ),
        (
            "BlurQA-4",
            2,
            include_bytes!("fixtures/figma-mcp-filter-20261203/BlurQA-4-2x.png"),
            1923,
            2,
        ),
        (
            "backdrop-blur",
            2,
            include_bytes!("fixtures/figma-mcp-filter-20261203/backdrop-blur-2x.png"),
            19778,
            34,
        ),
    ];
    for &(id, scale, png, pixel_limit, channel_limit) in fixtures {
        let case = cases.iter().find(|case| case["id"] == id).unwrap();
        let reference = image::load_from_memory(png).unwrap().to_rgba8();
        assert_eq!(reference.dimensions(), (128 * scale, 128 * scale));
        let mut engine = Engine::new();
        engine.load_document(&case["document"].to_string()).unwrap();
        let mut render = |profile: &str| {
            let options: RenderOptions = serde_json::from_value(json!({
                "pageId": "p", "width": 128 * scale, "height": 128 * scale,
                "view": { "x": 0, "y": 0, "zoom": scale }, "transparent": true,
                "grid": false, "rasterProfile": profile
            }))
            .unwrap();
            engine.render(&options).unwrap()
        };
        let device = render("figma");
        assert_eq!(
            render("figmaBrowser"),
            device,
            "unchanged device output for {id}"
        );
        let expected = reference.as_raw();
        let (old_pixels, old_max) = gap(&device, expected);
        let (pixels, max) = gap(&render("figmaMcp"), expected);
        assert!(
            pixels < old_pixels && max <= old_max,
            "{id} @{scale}: ({old_pixels},{old_max}) => ({pixels},{max})"
        );
        assert!(
            pixels <= pixel_limit && max <= channel_limit,
            "{id} @{scale}: ({pixels},{max})"
        );
    }
}

#[test]
fn mcp_full_frame_backdrop_uses_the_requested_sine_arithmetic() {
    let document = json!({
        "schemaVersion": 4, "id": "mcp-full-frame-backdrop", "name": "backdrop",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {"id": "frame", "kind": "frame", "width": 128, "height": 128,
                "clip": false, "fills": [{"kind": "solid", "color": "#4477dd"}], "children": ["lens"]},
            "lens": {"id": "lens", "kind": "vector", "width": 128, "height": 128,
                "fills": [],
                "effects": [{"kind": "background-blur", "radius": 4, "color": "#000000"}],
                "network": {
                    "fillRule": "nonzero",
                    "vertices": [
                        {"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 128, "y": 0},
                        {"id": "c", "x": 128, "y": 128}, {"id": "d", "x": 0, "y": 128}
                    ],
                    "edges": [
                        {"id": "ab", "from": "a", "to": "b"}, {"id": "bc", "from": "b", "to": "c"},
                        {"id": "cd", "from": "c", "to": "d"}, {"id": "da", "from": "d", "to": "a"}
                    ]
                }}
        }
    });
    let mut engine = Engine::new();
    engine.load_document(&document.to_string()).unwrap();
    for profile in ["figma", "figmaMcp"] {
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 128, "height": 128,
            "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": profile
        }))
        .unwrap();
        let actual = engine.render(&options).unwrap();
        // These samples are exactly on the legacy codec's half-code edge.
        // Sharing the MCP quantizer would change the blue channel to 220.
        if profile == "figma" {
            for x in [3, 45] {
                let i = (128 + x) * 4;
                assert_eq!(&actual[i..i+4], &[68, 119, 221, 255]);
            }
        }
        for y in 60..68u32 {
            for x in 60..68u32 {
                let mut samples = Vec::new();
                for dy in 0..2 {
                    for dx in 0..2 {
                        let phase = [x * 2 + dx, y * 2 + dy];
                        let noise = if profile == "figmaMcp" {
                            futureox_design_kernel::figma_gradient::software_dither_offset(phase)
                                .unwrap()
                        } else {
                            futureox_design_kernel::figma_gradient::dither_offset(phase).unwrap()
                        };
                        let base = [68. / 255., 119. / 255., 221. / 255., 1.];
                        let mut rgba = base.map(|value| (value + noise).abs().min(1.));
                        rgba[3] = 1.;
                        samples.extend(rgba.map(futureox_design_kernel::figma_sampling::encode_unorm8));
                    }
                }
                let expected = futureox_design_kernel::fidelity::downsample(&samples, 1, 1);
                let index = ((y * 128 + x) * 4) as usize;
                assert_eq!(&actual[index..index + 4], &expected, "{profile} at ({x},{y})");
            }
        }
    }
}
