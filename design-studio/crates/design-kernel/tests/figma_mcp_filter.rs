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
