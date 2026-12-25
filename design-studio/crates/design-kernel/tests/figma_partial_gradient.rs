//! Issue #283. Partial paint opacity on a measured linear gradient must match
//! the frozen Chrome PNG. The authored opacity stays the f64 image of that
//! f32 value; the compare stays exact.
use futureox_design_kernel::{Engine, RenderOptions};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn difference(actual: &[u8], expected: &[u8]) -> (usize, u8) {
    assert_eq!(actual.len(), expected.len(), "RGBA length");
    let mut pixels = 0;
    let mut max = 0_u8;
    for (actual, expected) in actual.chunks_exact(4).zip(expected.chunks_exact(4)) {
        let mut any = false;
        for (left, right) in actual.iter().zip(expected) {
            let delta = left.abs_diff(*right);
            max = max.max(delta);
            any |= delta != 0;
        }
        pixels += usize::from(any);
    }
    (pixels, max)
}

fn render_case(case: &serde_json::Value) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&case["document"].to_string())
        .expect("document");
    let mut options = case["options"].clone();
    options["rasterProfile"] = serde_json::json!("figma");
    let options: RenderOptions = serde_json::from_value(options).expect("options");
    engine.render(&options).expect("render")
}

#[test]
fn gpu_export_marks_only_single_partial_gradient_leaves_for_direct_blending() {
    let path = repo_root().join("frontend/design-client/public/fidelity/browser-2026-10-07/cases.json");
    let cases: Vec<serde_json::Value> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let case = cases.iter().find(|case| case["id"] == "linear-gradient").unwrap();
    let marked = |doc: &serde_json::Value, profile: &str| {
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let mut options = case["options"].clone();
        options["rasterProfile"] = profile.into();
        let scene = engine.compile_gpu(&serde_json::from_value(options).unwrap()).unwrap();
        serde_json::to_value(&scene.nodes["a"]).unwrap()["directPartialGradient"] == true
    };
    let document = &case["document"];
    assert!(marked(document, "figma"));
    assert!(!marked(document, "figmaSoftware"));
    assert!(!marked(document, "analytic"));
    for (key, value) in [
        ("kind", serde_json::json!("ellipse")),
        ("opacity", serde_json::json!(0.5)),
        ("effects", serde_json::json!([{"kind":"blur","radius":3,"color":"#000000"}])),
        ("fills", serde_json::json!([document["nodes"]["a"]["fills"][0], {"kind":"solid","color":"#ff0000"}])),
    ] {
        let mut doc = document.clone();
        doc["nodes"]["a"][key] = value;
        assert!(!marked(&doc, "figma"), "{key}");
    }
}

fn strict_cases(root: &Path) -> Vec<(String, serde_json::Value, PathBuf)> {
    let fidelity = root.join("frontend/design-client/public/fidelity");
    let mut directories: Vec<_> = std::fs::read_dir(&fidelity)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.join("cases.json").is_file())
        .collect();
    directories.sort();
    let mut cases = Vec::new();
    for directory in directories {
        let manifest = directory.join("cases.json");
        let parsed: Vec<serde_json::Value> =
            serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
        for case in parsed {
            if case.get("strictComparable") != Some(&serde_json::json!(true)) {
                continue;
            }
            let Some(name) = case["reference"].as_str() else {
                continue;
            };
            let reference = manifest.parent().unwrap().join(name);
            let reference = reference.canonicalize().unwrap();
            assert!(
                reference.starts_with(fidelity.canonicalize().unwrap()),
                "reference escaped fidelity directory"
            );
            let id = format!(
                "{}/{}",
                directory.file_name().unwrap().to_string_lossy(),
                case["id"].as_str().unwrap()
            );
            cases.push((id, case, reference));
        }
    }
    cases
}

#[test]
fn partial_opacity_linear_gradient_matches_frozen_chrome_png() {
    let root = repo_root();
    let cases = strict_cases(&root);
    assert!(
        cases.len() > 200,
        "strict reference set shrank: {}",
        cases.len()
    );
    let mut lines = Vec::new();
    let mut linear = Vec::new();
    for (id, case, reference) in &cases {
        let expected = image::open(reference).unwrap().into_rgba8();
        assert_eq!(
            (expected.width(), expected.height()),
            (
                case["options"]["width"].as_u64().unwrap() as u32,
                case["options"]["height"].as_u64().unwrap() as u32
            )
        );
        let actual = render_case(case);
        let (pixels, max) = difference(&actual, expected.as_raw());
        if id.ends_with("/linear-gradient") {
            let opacity = case["document"]["nodes"]["a"]["fills"][0]["opacity"]
                .as_f64()
                .unwrap();
            assert_eq!(opacity.to_bits(), 0.7300000190734863_f64.to_bits());
            assert_ne!(opacity.to_bits(), 0.73_f64.to_bits());
            let png = std::fs::read(reference).unwrap();
            assert_eq!(
                sha256(&png),
                "b2e440261bec79d3821a9ae91683da6a1cad0e309265a36cb4ec39126433e386"
            );
            linear.push((id.clone(), pixels, max));
        }
        lines.push(format!("{id} {pixels} {max}"));
    }
    lines.sort();
    let others = lines
        .iter()
        .filter(|line| !line.contains("/linear-gradient "))
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    let others_sha = sha256(others.as_bytes());
    eprintln!("strict cases {}", lines.len());
    for (id, pixels, max) in &linear {
        eprintln!("linear-gradient {id} pixels {pixels} max {max}");
    }
    eprintln!("other strict sha256 {others_sha}");
    assert!(
        linear.len() == 2
            && linear
                .iter()
                .all(|(_, pixels, max)| *pixels == 0 && *max == 0),
        "linear-gradient {linear:?}"
    );
    // The fixed PNGs are unchanged. Wider layer blurs preserve intermediate
    // coverage, exact half-code tent pairs resolve with Pass-2 folded Q19
    // dither across 1x/2x/4x, interior backdrop samples use device dither, and
    // #2478 expanded the strict corpus from 358 to 420 cases (+62 exact 0-diff
    // cases across cff24ed35 and 055fb75a2; the original 356 non-linear cases
    // remain byte-identical to fb4cd7d437d2bcbc1131f702590ca994787a28662736b5e334e1abc524a7ade3).
    assert_eq!(lines.len(), 420, "strict case count changed");
    let expanded_2478 = |line: &str| {
        line.starts_with("exact-controls-2026-10-08/")
            || line.starts_with("gradient-quantization-2026-10-08/")
            || line.starts_with("numeric-controls-2026-10-08/")
            || line.starts_with("numeric-refined-2026-10-08/")
            || line.starts_with("phase-controls-2026-10-08/")
            || line.starts_with("resolve-controls-2026-10-08/")
            || line.starts_with("texture-path-controls-2026-10-09/")
            || line.starts_with("texture-ramps-2026-10-08/")
            || ((line.starts_with("materials-2026-10-08/MaterialQA-")
                || line.starts_with("combined-2026-10-08/MaterialQA-"))
                && (line.contains("MaterialQA-depth-")
                    || line.contains("MaterialQA-dispersion-")
                    || line.contains("MaterialQA-light-")
                    || line.contains("MaterialQA-refraction-")))
    };
    let added: Vec<_> = lines.iter().filter(|line| expanded_2478(line)).collect();
    assert_eq!(added.len(), 62, "expected 62 #2478 strict additions");
    assert!(
        added.iter().all(|line| line.ends_with(" 0 0")),
        "new #2478 strict cases must remain exact 0-diff: {added:?}"
    );
    let legacy_356 = lines
        .iter()
        .filter(|line| !line.contains("/linear-gradient ") && !expanded_2478(line))
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    assert_eq!(
        sha256(legacy_356.as_bytes()),
        "fb4cd7d437d2bcbc1131f702590ca994787a28662736b5e334e1abc524a7ade3",
        "original 356 frozen figma references moved"
    );
    assert_eq!(
        others_sha, "23a07bd80800991b95455a4ba548c8dbd2f44e8b9d22570afe855e8a18e39925",
        "other frozen figma references moved"
    );
}
