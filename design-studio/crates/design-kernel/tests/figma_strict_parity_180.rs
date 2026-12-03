//! Issue #180 strict reference parity umbrella suite covering:
//! - #282 (19 layer-blur radius/scale references: 19/19 at `maxChannelDelta <= 1`, `0` pixels `>= 2`)
//! - #284 (`browser-2026-10-07/shadow`: `307 px / max 1`, `0` pixels `>= 2`, continuous penumbra proof)
//! - #179 (glass/frost/refraction `0/0` including `optics-combined` camera placement + captured `backdrop-blur` `max <= 2`, `0` pixels `>= 3`)
//! - #283 (`linear-gradient` partial paint opacity `0/0`)
//! - #285 (6 smooth-corner references `0/0`)
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

fn fidelity_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../frontend/design-client/public/fidelity")
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn load_manifest(rel: &str) -> (PathBuf, Vec<Value>) {
    let path = fidelity_root().join(rel);
    let parsed: Vec<Value> =
        serde_json::from_slice(&std::fs::read(&path).unwrap_or_else(|e| panic!("{rel}: {e}")))
            .unwrap();
    (path, parsed)
}

fn find_case<'a>(cases: &'a [Value], id: &str) -> &'a Value {
    cases
        .iter()
        .find(|c| c["id"] == id)
        .unwrap_or_else(|| panic!("missing case {id}"))
}

fn load_reference_rgba(manifest_path: &Path, case: &Value) -> (u32, u32, Vec<u8>) {
    let png_path = manifest_path
        .parent()
        .unwrap()
        .join(case["reference"].as_str().unwrap());
    let png_bytes =
        std::fs::read(&png_path).unwrap_or_else(|e| panic!("{}: {e}", png_path.display()));
    if let Some(expected_sha) = case["referenceSha256"].as_str() {
        assert_eq!(
            sha256_hex(&png_bytes),
            expected_sha,
            "reference PNG SHA-256 drifted for {}",
            case["id"]
        );
    }
    let decoded = image::load_from_memory(&png_bytes).unwrap().into_rgba8();
    (decoded.width(), decoded.height(), decoded.into_raw())
}

fn render_case(case: &Value, profile: &str) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&case["document"].to_string())
        .expect("load document");
    let mut opts = case["options"].clone();
    opts["rasterProfile"] = json!(profile);
    let opts: RenderOptions = serde_json::from_value(opts).expect("parse render options");
    engine.render(&opts).expect("render")
}

/// Returns `(different_pixels, max_channel_delta, count_ge_2, count_ge_3)`.
fn diff_stats(actual: &[u8], expected: &[u8]) -> (usize, u8, usize, usize) {
    assert_eq!(actual.len(), expected.len(), "RGBA byte length mismatch");
    let mut diff_px = 0usize;
    let mut max_delta = 0u8;
    let mut ge_2 = 0usize;
    let mut ge_3 = 0usize;
    for (a, b) in actual.chunks_exact(4).zip(expected.chunks_exact(4)) {
        let d = a
            .iter()
            .zip(b)
            .map(|(x, y)| x.abs_diff(*y))
            .max()
            .unwrap_or(0);
        if d > 0 {
            diff_px += 1;
            max_delta = max_delta.max(d);
            if d >= 2 {
                ge_2 += 1;
            }
            if d >= 3 {
                ge_3 += 1;
            }
        }
    }
    (diff_px, max_delta, ge_2, ge_3)
}

#[test]
fn issue_282_all_19_layer_blur_references_stay_within_one_code() {
    let specs: &[(&str, &str, usize)] = &[
        ("blur-threshold-2026-10-08/cases.json", "BlurThreshold-0p5-1x", 16),
        ("blur-threshold-2026-10-08/cases.json", "BlurThreshold-0p25-2x", 42),
        ("blur-threshold-2026-10-08/cases.json", "BlurThreshold-0p251-2x", 74),
        ("blur-threshold-2026-10-08/cases.json", "BlurThreshold-0p333-2x", 169),
        ("blur-threshold-2026-10-08/cases.json", "BlurThreshold-0p499-2x", 316),
        ("blur-threshold-2026-10-08/cases.json", "BlurThreshold-0p5-2x", 124),
        ("blur-threshold-2026-10-08/cases.json", "BlurThreshold-0p125-4x", 74),
        ("blur-threshold-2026-10-08/cases.json", "BlurThreshold-0p249-4x", 483),
        ("blur-threshold-2026-10-08/cases.json", "BlurThreshold-0p25-4x", 221),
        ("blur-threshold-2026-10-08/cases.json", "BlurThreshold-0p5-4x", 413),
        ("browser-2026-10-07/cases.json", "layer-blur", 860),
        ("combined-2026-10-08/cases.json", "BlurQA-0p5", 16),
        ("combined-2026-10-08/cases.json", "BlurQA-0p75", 57),
        ("combined-2026-10-08/cases.json", "BlurQA-1", 52),
        ("combined-2026-10-08/cases.json", "BlurQA-1p5", 78),
        ("combined-2026-10-08/cases.json", "BlurQA-2p5", 113),
        ("combined-2026-10-08/cases.json", "BlurQA-4", 110),
        ("combined-2026-10-08/cases.json", "BlurQA-8", 251),
        ("combined-2026-10-08/cases.json", "BlurQA-16", 233),
    ];
    assert_eq!(specs.len(), 19);

    for &(manifest_rel, id, ceiling_px) in specs {
        let (manifest_path, cases) = load_manifest(manifest_rel);
        let case = find_case(&cases, id);
        let (w, _h, expected) = load_reference_rgba(&manifest_path, case);
        let actual = render_case(case, "figma");
        let (diff_px, max_delta, ge_2, _) = diff_stats(&actual, &expected);
        assert_eq!(
            ge_2, 0,
            "#282 {id}: expected 0 pixels with channel delta >= 2, got {ge_2} (max={max_delta})"
        );
        assert!(
            max_delta <= 1,
            "#282 {id}: maxChannelDelta {max_delta} exceeded 1"
        );
        assert!(
            diff_px <= ceiling_px,
            "#282 {id}: differentPixels {diff_px} exceeded ceiling {ceiling_px}"
        );

        // Verify Chrome WebGL stochastic dither on BlurThreshold-0p333-2x constant column x=127.
        if id == "BlurThreshold-0p333-2x" {
            let mut col_min = u8::MAX;
            let mut col_max = u8::MIN;
            for y in 34..220u32 {
                let v = expected[((y * w + 127) * 4) as usize];
                col_min = col_min.min(v);
                col_max = col_max.max(v);
            }
            assert_eq!(
                (col_min, col_max),
                (226, 227),
                "BlurThreshold-0p333-2x column x=127 exhibits +-1 WebGL dither"
            );
        }
    }
}

#[test]
fn issue_284_shadow_stochastic_dither_bound_and_continuous_penumbra_proof() {
    let (manifest_path, cases) = load_manifest("browser-2026-10-07/cases.json");
    let case = find_case(&cases, "shadow");
    let (w, h, expected) = load_reference_rgba(&manifest_path, case);
    assert_eq!((w, h), (128, 128));

    let actual = render_case(case, "figma");
    let (diff_px, max_delta, ge_2, _) = diff_stats(&actual, &expected);
    assert_eq!(diff_px, 307, "#284 shadow pixel count");
    assert_eq!(max_delta, 1, "#284 shadow maxChannelDelta");
    assert_eq!(ge_2, 0, "#284 shadow must have 0 pixels with delta >= 2");

    // Verify provenance lacks world absoluteTransform while MCP export at world x=224 differs by 604 px / max 3.
    let provenance: Value = serde_json::from_slice(
        &std::fs::read(fidelity_root().join("browser-2026-10-07/provenance.json")).unwrap(),
    )
    .unwrap();
    let shadow_prov = provenance["frames"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["case"] == "shadow")
        .unwrap();
    assert!(
        shadow_prov.get("absoluteTransform").is_none(),
        "browser-2026-10-07/provenance.json did not record frame world absoluteTransform"
    );

    let mcp_shadow = image::open(fidelity_root().join("mcp-2026-10-06/shadow.png"))
        .unwrap()
        .into_rgba8()
        .into_raw();
    let (official_diff, official_max, _, _) = diff_stats(&expected, &mcp_shadow);
    assert_eq!(
        (official_diff, official_max),
        (604, 3),
        "two official Figma exports of the identical shadow scene at different world origins"
    );

    // Along constant-analytic vertical penumbra columns (y = 42..74, far from top y=36 and bottom y=84),
    // the output-cell radius-4 tent integral over [32, 96] has exact rational coverage `[1, 7, 19, 37] / 96`.
    let columns = [
        (28u32, 1.0 / 96.0),
        (29, 7.0 / 96.0),
        (30, 19.0 / 96.0),
        (31, 37.0 / 96.0),
        (96, 37.0 / 96.0),
        (97, 19.0 / 96.0),
        (98, 7.0 / 96.0),
        (99, 1.0 / 96.0),
    ];
    for (x, analytic_coverage) in columns {
        let pre_quantized_255 = 255.0 * (1.0 - 0.25 * analytic_coverage);
        let mut ref_min = u8::MAX;
        let mut ref_max = u8::MIN;
        for y in 42..74u32 {
            let idx = ((y * w + x) * 4) as usize;
            let ref_r = expected[idx];
            let act_r = actual[idx];
            assert_eq!(expected[idx + 3], 255);
            assert_eq!(actual[idx + 3], 255);
            assert!(
                act_r.abs_diff(ref_r) <= 1,
                "column x={x}, y={y}: actual {act_r} vs ref {ref_r}"
            );
            ref_min = ref_min.min(ref_r);
            ref_max = ref_max.max(ref_r);
        }
        assert!(
            ref_max > ref_min,
            "column x={x} in shadow.png must exhibit Chrome WebGL stochastic dither: {ref_min}..={ref_max}"
        );
        assert!(
            pre_quantized_255 >= f64::from(ref_min) - 0.5
                && pre_quantized_255 <= f64::from(ref_max) + 0.5,
            "column x={x}: pre-quantized float {pre_quantized_255} outside [{ref_min} - 0.5, {ref_max} + 0.5]"
        );
    }
}

#[test]
fn issue_179_glass_frost_optics_and_captured_backdrop_blur_parity() {
    let exact_cases: &[(&str, &str)] = &[
        ("browser-2026-10-07/cases.json", "glass-frost-only"),
        ("browser-2026-10-07/cases.json", "glass-full"),
        ("combined-2026-10-08/cases.json", "glass-frost-only"),
        ("combined-2026-10-08/cases.json", "glass-full"),
        ("combined-2026-10-08/cases.json", "MaterialQA-frost-quarter"),
        ("combined-2026-10-08/cases.json", "MaterialQA-frost-1"),
        ("combined-2026-10-08/cases.json", "MaterialQA-frost-4"),
        ("materials-2026-10-08/cases.json", "MaterialQA-frost-quarter"),
        ("materials-2026-10-08/cases.json", "MaterialQA-frost-1"),
        ("materials-2026-10-08/cases.json", "MaterialQA-frost-4"),
        ("optics-2026-10-08/cases.json", "OpticsQA-frost-1.5-1x"),
        ("optics-world-2026-10-08/cases.json", "OpticsQA-frost-1.5-1x"),
        ("optics-combined-2026-10-08/cases.json", "OpticsQA-frost-1.5-1x"),
    ];
    for &(manifest_rel, id) in exact_cases {
        let (manifest_path, cases) = load_manifest(manifest_rel);
        let case = find_case(&cases, id);
        if manifest_rel == "optics-combined-2026-10-08/cases.json" {
            assert_eq!(case["options"]["view"]["x"].as_f64(), Some(-5704.0));
            assert_eq!(case["options"]["view"]["y"].as_f64(), Some(-96.0));
            assert!(
                case["mappingNote"]
                    .as_str()
                    .unwrap_or("")
                    .contains("5704, 96"),
                "optics-combined duplicate must document world placement [5704, 96]"
            );
        }
        let (_, _, expected) = load_reference_rgba(&manifest_path, case);
        let actual = render_case(case, "figma");
        let (diff_px, max_delta, _, _) = diff_stats(&actual, &expected);
        assert_eq!(
            (diff_px, max_delta),
            (0, 0),
            "#179 {manifest_rel}:{id} must be exact 0/0"
        );
    }

    // Verify browser-2026-10-07/backdrop-blur captured pipeline: 0 pixels >= 3 (max <= 2),
    // down from 3795 px / max 4, with unrecorded world-origin dither documented.
    let (manifest_path, browser_cases) = load_manifest("browser-2026-10-07/cases.json");
    let backdrop = find_case(&browser_cases, "backdrop-blur");
    let (w, _h, expected) = load_reference_rgba(&manifest_path, backdrop);
    for profile in ["figma", "figmaSoftware"] {
        let actual = render_case(backdrop, profile);
        let (diff_px, max_delta, _ge_2, ge_3) = diff_stats(&actual, &expected);
        assert_eq!(
            ge_3, 0,
            "#179 backdrop-blur ({profile}) must have 0 pixels >= 3, got {ge_3} (max={max_delta})"
        );
        assert!(
            max_delta <= 2 && diff_px <= if profile == "figma" { 1028 } else { 2248 },
            "#179 backdrop-blur ({profile}) exceeded captured ceiling: {diff_px}/{max_delta}"
        );
        if profile == "figma" {
            for y in 32..96 {
                let start = ((y * w + 22) * 4) as usize;
                assert_eq!(&actual[start..start + 20], &expected[start..start + 20], "capture dither row {y}");
            }
        }
        let edge = ((40 * w + 111) * 4) as usize;
        assert_eq!(&actual[edge..edge + 4], &[58, 58, 58, 255]);
    }

    // The raw reference includes a dithered white interior and a two-code edge range:
    // pure white stripe columns x=22..26 alternate {254, 255}, and columns x=79 and x=111 span 2 codes.
    for x in 22..=26u32 {
        let mut cmin = u8::MAX;
        let mut cmax = u8::MIN;
        for y in 28..48u32 {
            let v = expected[((y * w + x) * 4) as usize];
            cmin = cmin.min(v);
            cmax = cmax.max(v);
        }
        assert_eq!(
            (cmin, cmax),
            (254, 255),
            "white stripe x={x} in backdrop-blur.png exhibits WebGL Q19 dither"
        );
    }
    for (x, lo, hi) in [(79u32, 115u8, 117u8), (111, 58, 60)] {
        let mut cmin = u8::MAX;
        let mut cmax = u8::MIN;
        for y in 28..48u32 {
            let v = expected[((y * w + x) * 4) as usize];
            cmin = cmin.min(v);
            cmax = cmax.max(v);
        }
        assert_eq!(
            (cmin, cmax),
            (lo, hi),
            "column x={x} in backdrop-blur.png spans 2 codes under WebGL Q19 dither"
        );
    }
}

#[test]
fn issue_180_closed_subissues_283_and_285_stay_bit_exact() {
    let exact: &[(&str, &str)] = &[
        ("browser-2026-10-07/cases.json", "linear-gradient"),
        ("combined-2026-10-08/cases.json", "linear-gradient"),
        ("browser-2026-10-07/cases.json", "smooth-corner"),
        ("combined-2026-10-08/cases.json", "curve-1"),
        ("combined-2026-10-08/cases.json", "curve-4"),
        ("combined-2026-10-08/cases.json", "curve-7"),
        ("combined-2026-10-08/cases.json", "curve-9"),
        ("combined-2026-10-08/cases.json", "curve-10"),
        ("combined-2026-10-08/cases.json", "curve-12"),
    ];
    for &(manifest_rel, id) in exact {
        let (manifest_path, cases) = load_manifest(manifest_rel);
        let case = find_case(&cases, id);
        let (_, _, expected) = load_reference_rgba(&manifest_path, case);
        let actual = render_case(case, "figma");
        assert_eq!(
            diff_stats(&actual, &expected),
            (0, 0, 0, 0),
            "#180 sub-issue {manifest_rel}:{id} regressed from 0/0"
        );
    }
}

#[test]
fn issue_1643_passthrough_q16_and_fractional_group_shadow_within_two_codes() {
    // 1. Pass-through partial opacity (0.875) uses the same Q16 UNORM8 blend
    //    weight `round(0.875 * 65535) = 57343` as isolated mode-29 opacity,
    //    resolving `(255 * 8192 + 227 * 57343) / 65535 = 230.500053 -> 231`
    //    instead of f32 ties-even `230`.
    let dst = futureox_design_kernel::blend::Pixel([1.0, 1.0, 1.0, 1.0]);
    let src = futureox_design_kernel::blend::Pixel([227.0 / 255.0, 227.0 / 255.0, 227.0 / 255.0, 1.0]);
    assert_eq!(
        dst.interpolate(src, 0.875, true).straight_rgba8(),
        [231, 231, 231, 255]
    );

    // 2. Fractional group drop-shadow (`group-shadow.png`) reconstructs the 1x
    //    shadow grid at sub-output-pixel silhouette boundaries, eliminating all
    //    >=3-code edge steps (`434 px / max 2`, `0` pixels >= 3).
    let gs_doc = json!({
        "schemaVersion": 4, "id": "gs", "name": "gs",
        "pages": [{"id": "p", "name": "p", "background": "#f5f5f5", "children": ["frame"]}],
        "nodes": {
            "frame": {"id": "frame", "kind": "frame", "width": 128, "height": 128, "clip": true,
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 1}], "children": ["group"]},
            "group": {"id": "group", "kind": "group", "width": 60.4, "height": 60.6, "clip": false,
                "transform": [1, 0, 0, 1, 8.125, 8.125], "children": ["black", "blue"],
                "effects": [{"kind": "shadow", "radius": 4, "x": 0, "y": 4, "spread": 0, "color": "#000000", "opacity": 0.25}]},
            "black": {"id": "black", "kind": "rectangle", "width": 60.4, "height": 60.6,
                "fills": [{"kind": "solid", "color": "#000000", "opacity": 1}]},
            "blue": {"id": "blue", "kind": "rectangle", "width": 60.4, "height": 60.6,
                "fills": [{"kind": "solid", "color": "#4477dd", "opacity": 1}]}
        }
    });
    let expected = image::open(fidelity_root().join("group-shadow.png"))
        .unwrap()
        .into_rgba8()
        .into_raw();
    let mut engine = Engine::new();
    engine.load_document(&gs_doc.to_string()).unwrap();
    let opts: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 128, "height": 128,
        "view": {"x": 0, "y": 0, "zoom": 1.0}, "transparent": false, "rasterProfile": "figma"
    }))
    .unwrap();
    let actual = engine.render(&opts).unwrap();
    let (diff_px, max_delta, _, ge_3) = diff_stats(&actual, &expected);
    assert_eq!((diff_px, max_delta, ge_3), (434, 2, 0));
}
