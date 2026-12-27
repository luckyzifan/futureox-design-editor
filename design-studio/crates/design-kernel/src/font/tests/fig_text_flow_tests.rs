use super::super::*;

fn fonts() -> Fonts {
    let mut fonts = Fonts::new();
    fonts
        .load(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fonts/inter/Inter-Regular.ttf"
            ))
            .unwrap(),
        )
        .unwrap();
    fonts
}

fn sample(text: &str, style: serde_json::Value, width: f64, height: f64) -> Node {
    serde_json::from_value(serde_json::json!({
        "id": "t", "kind": "text", "text": text, "fontSize": 12.0,
        "width": width, "height": height, "textStyle": style,
        "fills": [{"kind": "solid", "color": "#111111"}]
    }))
    .unwrap()
}

#[test]
fn pretty_uses_shaped_advances_to_avoid_an_orphan_without_adding_lines() {
    let fonts = fonts();
    let text = "Alpha delta gamma theta sigma omega alpha delta gamma theta end.";
    let auto = sample(
        text,
        serde_json::json!({"wrap":true,"fontId":"default"}),
        80.,
        120.,
    );
    let mut pretty = auto.clone();
    pretty.text_style.as_mut().unwrap().wrap_style = "pretty".into();
    let mut improved = false;
    for width in (60..110).step_by(4) {
        let width = f64::from(width);
        let original = fonts.node_layout(&auto, Some(width)).unwrap();
        let adjusted = fonts.node_layout(&pretty, Some(width)).unwrap();
        assert_eq!(adjusted.lines.len(), original.lines.len());
        let last = original.lines.last().unwrap();
        let final_line = adjusted.lines.last().unwrap();
        if text[last.start..last.end].split_whitespace().count() == 1
            && text[final_line.start..final_line.end]
                .split_whitespace()
                .count()
                >= 2
        {
            assert!(final_line.width <= width + 1e-5);
            assert_eq!(final_line.end, text.len());
            improved = true;
        }
    }
    assert!(improved);
}

#[test]
fn balance_keeps_the_line_count_and_evens_the_issue_phrase() {
    let fonts = fonts();
    let text = "Alpha Delta Gamma Theta Sigma Omega";
    let auto = sample(
        text,
        serde_json::json!({
            "wrap": true, "fontId": "default", "lineHeight": 1.25,
            "lineBoxBaseline": "figma-pixel-leading"
        }),
        155.,
        30.,
    );
    let mut balance = auto.clone();
    balance.text_style.as_mut().unwrap().wrap_style = "balance".into();
    let auto_layout = fonts.node_layout(&auto, Some(155.)).unwrap();
    let balance_layout = fonts.node_layout(&balance, Some(155.)).unwrap();
    assert_eq!(
        auto_layout.lines.len(),
        2,
        "auto widths {:?}",
        auto_layout
            .lines
            .iter()
            .map(|line| line.width)
            .collect::<Vec<_>>()
    );
    assert_eq!(
        balance_layout.lines.len(),
        2,
        "balance widths {:?}",
        balance_layout
            .lines
            .iter()
            .map(|line| line.width)
            .collect::<Vec<_>>()
    );
    let spread = |layout: &TextLayout| (layout.lines[0].width - layout.lines[1].width).abs();
    let auto_widths: Vec<_> = auto_layout.lines.iter().map(|line| line.width).collect();
    let balance_widths: Vec<_> = balance_layout.lines.iter().map(|line| line.width).collect();
    assert!(
        spread(&balance_layout) < spread(&auto_layout),
        "auto {auto_widths:?} balance {balance_widths:?}"
    );
    assert!(balance_layout.lines[0].width < auto_layout.lines[0].width);
    assert_eq!(
        balance_layout.lines.last().unwrap().end,
        text.encode_utf16().count()
    );
    assert!((balance_layout.height - auto_layout.height).abs() < 1e-6);
    // Hug height follows the balanced line count: the same two lines stay
    // one box, and the breaks themselves are what changed.
    let hugged = fonts.node_measure(&balance, Some(155.)).unwrap();
    assert_eq!(hugged.lines.len(), 2);
    assert!((hugged.height - balance_layout.height).abs() < 1e-6);
}

#[test]
fn ending_truncation_draws_an_ellipsis_and_keeps_the_second_line_out() {
    let fonts = fonts();
    let text = "Parity text Esc QA";
    let node = sample(
        text,
        serde_json::json!({
            "wrap": true, "truncation": "ending", "fontId": "default", "lineHeight": 1.25,
            "lineBoxBaseline": "figma-pixel-leading"
        }),
        55.,
        15.,
    );
    let layout = fonts.node_layout(&node, Some(55.)).unwrap();
    let plain = fonts.node_measure(&node, Some(55.)).unwrap();
    assert!(
        plain.lines.len() > 1,
        "untruncated lines {}",
        plain.lines.len()
    );
    assert_eq!(layout.lines.len(), 1);
    // Fill past the greedy word break, then stop before the string ends.
    assert!(
        layout.lines[0].end > plain.lines[0].end,
        "truncated {} greedy {}",
        layout.lines[0].end,
        plain.lines[0].end
    );
    assert!(layout.lines[0].end < text.encode_utf16().count());
    assert!(layout.lines[0].width <= 55. + 2.);
    assert!(layout.lines[0].end < text.encode_utf16().count());
    let ellipsis = fonts
        .face("default", 400.)
        .unwrap()
        .borrow_face()
        .glyph_index('…')
        .unwrap();
    assert_eq!(layout.glyphs.last().unwrap().id, ellipsis.0);
    assert!(
        layout
            .glyphs
            .iter()
            .all(|glyph| (glyph.y - layout.glyphs[0].y).abs() < 1e-6)
    );
    assert_eq!(node.text, text);

    let mut open = node.clone();
    open.text_style.as_mut().unwrap().truncation.clear();
    let restored = fonts.node_layout(&open, Some(55.)).unwrap();
    assert!(restored.lines.len() > 1);
    assert_ne!(restored.glyphs.last().unwrap().id, ellipsis.0);

    let mut wide = node.clone();
    wide.width = 400.;
    wide.height = 40.;
    let wide_layout = fonts.node_layout(&wide, Some(400.)).unwrap();
    assert_eq!(wide_layout.lines.len(), 1);
    assert_eq!(wide_layout.lines[0].end, text.encode_utf16().count());
    assert_ne!(wide_layout.glyphs.last().unwrap().id, ellipsis.0);

    let short = sample(
        "Hi",
        serde_json::json!({
            "wrap": true, "truncation": "ending", "fontId": "default", "lineHeight": 1.25
        }),
        200.,
        5.,
    );
    let short_layout = fonts.node_layout(&short, Some(200.)).unwrap();
    assert_eq!(short_layout.lines.len(), 1);
    assert_ne!(short_layout.glyphs.last().unwrap().id, ellipsis.0);
}

fn platform_fallback_document(text: &str) -> String {
    serde_json::json!({
        "schemaVersion": 16, "id": "platform-fallbacks", "name": "platform fallbacks",
        "pages": [{"id":"p","name":"p","children":["t"],"background":"#ffffff"}],
        "nodes": {"t": {
            "id":"t","kind":"text","text":text,"fontSize":36,
            "width":140,"height":64,"transform":[1,0,0,1,8,4],
            "textStyle":{"fontId":"default"},
            "fills":[{"kind":"solid","color":"#111111"}]
        }},
        "fonts": {}
    })
    .to_string()
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn host_platform_fallbacks_cover_missing_glyphs_without_overriding_primary() {
    let abeezee = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
    ))
    .unwrap();
    let noto = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap();
    let dir = std::env::temp_dir().join(format!(
        "futureox-platform-fallback-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("fallback-cjk.ttf"), &noto).unwrap();
    let mut engine = crate::Engine::new();
    engine.load_font(&abeezee).unwrap();
    engine
        .load_document(&platform_fallback_document("你"))
        .unwrap();
    let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
    let before = engine.fonts.node_measure(node, None).unwrap();
    assert!(before.glyphs.iter().all(|glyph| glyph.font_id == "default"));

    let spec = serde_json::json!({
        "dirs": [dir],
        "families": ["Noto Sans SC"]
    })
    .to_string();
    assert_eq!(
        engine
            .fonts
            .install_platform_fallbacks_with_roots(&spec, Vec::new),
        1
    );

    let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
    let after = engine.fonts.node_measure(node, None).unwrap();
    assert!(
        after
            .glyphs
            .iter()
            .all(|glyph| glyph.font_id.starts_with(HOST_FONT_ID_PREFIX))
    );

    engine
        .load_document(&platform_fallback_document("A"))
        .unwrap();
    let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
    let latin = engine.fonts.node_measure(node, None).unwrap();
    assert!(latin.glyphs.iter().all(|glyph| glyph.font_id == "default"));
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(windows)]
#[test]
#[ignore = "requires the real Windows font directory"]
fn windows_system_fallback_chain_resolves_regular_faces() {
    let dirs = vec![std::path::PathBuf::from(r"C:\Windows\Fonts")];
    let families = [
        "Microsoft YaHei UI",
        "Microsoft JhengHei UI",
        "Yu Gothic UI",
        "Malgun Gothic",
        "Segoe UI Symbol",
        "Segoe UI Emoji",
        "Segoe UI",
    ];
    let spec = serde_json::json!({ "dirs": dirs, "families": families }).to_string();
    let mut fonts = Fonts::new();
    let installed = fonts.install_platform_fallbacks_json(&spec);
    for family in families {
        eprintln!(
            "{family}: {}",
            if fonts.local_face_id(family).is_some() {
                "installed"
            } else {
                "missing"
            }
        );
    }
    assert!(
        installed >= 5,
        "installed only {installed} platform fallbacks"
    );
}

#[cfg(windows)]
#[test]
fn platform_fallback_declared_order_keeps_later_families_and_skips_bold_only_faces() {
    let abeezee = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
    ))
    .unwrap();
    let bold = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/barlow/Barlow-Bold.ttf"
    ))
    .unwrap();
    let noto = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap();
    let dir = std::env::temp_dir().join(format!(
        "futureox-platform-order-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("zbold.ttf"), &bold).unwrap();
    std::fs::write(dir.join("noto.ttf"), &noto).unwrap();
    std::fs::write(dir.join("abeezee.ttf"), &abeezee).unwrap();
    let spec = serde_json::json!({
        "dirs": [dir],
        "families": ["Barlow", "Noto Sans SC", "ABeeZee"]
    })
    .to_string();
    let mut fonts = Fonts::new();
    let installed = fonts.install_platform_fallbacks_with_roots(&spec, Vec::new);
    assert_eq!(
        installed, 2,
        "a bold-only family must not consume a slot or register a fallback key"
    );
    assert!(
        fonts.local_face_id("Barlow").is_none(),
        "a bold sibling must not represent the family for regular text"
    );
    assert!(fonts.local_face_id("Noto Sans SC").is_some());
    assert!(fonts.local_face_id("ABeeZee").is_some());
    let _ = std::fs::remove_dir_all(dir);
}

fn platform_face_entry(family: &str, bytes: &[u8], platform_fallback: bool) -> serde_json::Value {
    let mut entry = serde_json::Map::new();
    entry.insert("family".into(), serde_json::json!(family));
    entry.insert(
        "data".into(),
        serde_json::json!(base64::engine::general_purpose::STANDARD.encode(bytes)),
    );
    entry.insert("index".into(), serde_json::json!(0));
    if platform_fallback {
        entry.insert("platformFallback".into(), serde_json::json!(true));
    }
    serde_json::Value::Object(entry)
}

fn render_pair(engine: &mut crate::Engine) -> (Vec<u8>, Vec<u8>) {
    let options = engine
        .parse_options(serde_json::json!({
            "pageId":"p","width":160,"height":72,
            "view":{"x":0.0,"y":0.0,"zoom":1.0},"rasterProfile":"analytic"
        }))
        .unwrap();
    (
        engine.render(&options).unwrap(),
        engine.render_png(&options).unwrap(),
    )
}
fn strong_differences(left: &[u8], right: &[u8]) -> usize {
    assert_eq!(left.len(), right.len());
    left.chunks(4)
        .zip(right.chunks(4))
        .filter(|(a, b)| {
            a.iter()
                .zip(*b)
                .any(|(left, right)| left.abs_diff(*right) > 16)
        })
        .count()
}
fn fallback_test_fonts() -> (Vec<u8>, Vec<u8>) {
    let abeezee = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
    ))
    .unwrap();
    let noto = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap();
    (abeezee, noto)
}

/// The WASM renderer receives host fallback faces through
/// `install_local_fonts`. This is the lane the default canvas uses, so the
/// payload path must reproduce the native fallback chain and keep its
/// faces when a later document payload replaces document-scoped faces.
#[test]
fn wasm_platform_payload_repairs_uncovered_glyphs_and_survives_document_payloads() {
    let (abeezee, noto) = fallback_test_fonts();
    let payload = serde_json::Value::Array(vec![platform_face_entry("Noto Sans SC", &noto, true)])
        .to_string();
    let mut wasm = crate::Engine::new();
    wasm.load_font(&abeezee).unwrap();
    wasm.load_document(&platform_fallback_document("你"))
        .unwrap();
    let (before_rgba, before_png) = render_pair(&mut wasm);
    let node = wasm.doc.as_ref().unwrap().nodes.get("t").unwrap();
    assert!(
        wasm.fonts
            .node_measure(node, None)
            .unwrap()
            .glyphs
            .iter()
            .all(|glyph| glyph.font_id == "default")
    );

    // `Engine::install_local_fonts` is the WASM binding entry point; it also
    // invalidates resolved layout so the next frame uses the host face.
    assert_eq!(wasm.install_local_fonts(&payload).unwrap(), 1);
    let node = wasm.doc.as_ref().unwrap().nodes.get("t").unwrap();
    let after = wasm.fonts.node_measure(node, None).unwrap();
    assert!(
        after
            .glyphs
            .iter()
            .all(|glyph| glyph.font_id.starts_with(HOST_FONT_ID_PREFIX)),
        "WASM payload faces did not join the fallback chain: {:?}",
        after
            .glyphs
            .iter()
            .map(|glyph| &glyph.font_id)
            .collect::<Vec<_>>()
    );
    let (host_rgba, host_png) = render_pair(&mut wasm);
    let diff = strong_differences(&before_rgba, &host_rgba);
    assert!(diff > 20, "platform fallback did not change pixels: {diff}");
    assert_ne!(before_png, host_png);

    // The transfer report is what the host installs in every lane.
    let report = wasm.fonts.host_platform_font_payload_json();
    assert_eq!((report.faces, report.dropped), (1, 0));
    assert!(report.bytes >= noto.len());
    assert!(report.json.contains("\"platformFallback\":true"));
    let mut second_lane = crate::Engine::new();
    second_lane.load_font(&abeezee).unwrap();
    second_lane
        .load_document(&platform_fallback_document("你"))
        .unwrap();
    assert_eq!(second_lane.install_local_fonts(&report.json).unwrap(), 1);
    let (lane_rgba, lane_png) = render_pair(&mut second_lane);
    assert_eq!(
        lane_rgba, host_rgba,
        "WASM payload lane differed from the host lane"
    );
    assert_eq!(lane_png, host_png);

    // A new document payload replaces document faces only.
    assert_eq!(wasm.install_local_fonts("[]").unwrap(), 1);
    let node = wasm.doc.as_ref().unwrap().nodes.get("t").unwrap();
    assert!(
        wasm.fonts
            .node_measure(node, None)
            .unwrap()
            .glyphs
            .iter()
            .all(|glyph| glyph.font_id.starts_with(HOST_FONT_ID_PREFIX))
    );
    wasm.load_document(&platform_fallback_document("A"))
        .unwrap();
    let node = wasm.doc.as_ref().unwrap().nodes.get("t").unwrap();
    assert!(
        wasm.fonts
            .node_measure(node, None)
            .unwrap()
            .glyphs
            .iter()
            .all(|glyph| glyph.font_id == "default")
    );
}

#[test]
fn platform_payload_reports_faces_the_transfer_budget_cannot_carry() {
    let (abeezee, noto) = fallback_test_fonts();
    let payload = serde_json::Value::Array(vec![
        platform_face_entry("ABeeZee", &abeezee, true),
        platform_face_entry("Noto Sans SC", &noto, true),
    ])
    .to_string();
    let mut fonts = Fonts::new();
    fonts.load(&abeezee).unwrap();
    assert_eq!(fonts.install_local_fonts_json(&payload).unwrap(), 2);
    let full = fonts.host_platform_font_payload_json();
    assert_eq!((full.faces, full.dropped), (2, 0));
    assert_eq!(full.bytes, abeezee.len() + noto.len());

    // One byte short of both faces: the tail is dropped and counted, never
    // truncated silently, and host priority order is preserved.
    let limit = abeezee.len() + noto.len() - 1;
    let tight = fonts.host_platform_font_payload_json_within(limit);
    assert_eq!((tight.faces, tight.dropped), (1, 1));
    assert!(tight.bytes <= limit);
    let entries: serde_json::Value = serde_json::from_str(&tight.json).unwrap();
    assert_eq!(entries.as_array().unwrap().len(), 1);
    assert_eq!(entries[0]["family"], "ABeeZee");
}

#[test]
fn rejected_document_faces_preserve_the_installed_face_set() {
    let (abeezee, _) = fallback_test_fonts();
    let entry = |variant: usize, fallback: bool| {
        let mut bytes = abeezee.clone();
        bytes.extend_from_slice(&variant.to_le_bytes());
        platform_face_entry(&format!("ABeeZee {variant}"), &bytes, fallback)
    };
    let mut fonts = Fonts::new();
    fonts.load(&abeezee).unwrap();
    // Platform fallbacks have their own face budget; document faces never
    // consume it and vice versa.
    let platform_limit = crate::capacity::platform_font_count_limit();
    let host_limit = crate::capacity::host_font_count_limit();
    let mut original: Vec<_> = (0..platform_limit - 1)
        .map(|variant| entry(variant, true))
        .collect();
    original.push(entry(platform_limit - 1, false));
    assert_eq!(
        fonts
            .install_local_fonts_json(&serde_json::Value::Array(original).to_string())
            .unwrap(),
        platform_limit,
    );
    // A full document payload rides on top of the retained platform set
    // without consuming its face slots.
    let document: Vec<_> = (0..host_limit)
        .map(|variant| entry(platform_limit + variant, false))
        .collect();
    assert_eq!(
        fonts
            .install_local_fonts_json(&serde_json::Value::Array(document).to_string())
            .unwrap(),
        platform_limit - 1 + host_limit,
    );
    let before = fonts.resources_stamp;
    // One document face beyond the document allowance rejects the whole
    // payload and restores the previous face set.
    let oversized: Vec<_> = (0..=host_limit)
        .map(|variant| entry(platform_limit + host_limit + variant, false))
        .collect();

    assert!(
        fonts
            .install_local_fonts_json(&serde_json::Value::Array(oversized).to_string())
            .is_err()
    );
    assert_eq!(fonts.resources_stamp, before);
    assert_eq!(
        fonts.local.faces.len(),
        platform_limit - 1 + host_limit
    );
    assert_eq!(fonts.local.platform_fallbacks.len(), platform_limit - 1);
}

fn weighted_text_document(weight: f64) -> String {
    serde_json::json!({
        "schemaVersion": 16, "id": "weight-fallbacks", "name": "weight fallbacks",
        "pages": [{"id":"p","name":"p","children":["t"],"background":"#ffffff"}],
        "nodes": {"t": {
            "id":"t","kind":"text","text":"Ж","fontSize":36,
            "width":140,"height":64,"transform":[1,0,0,1,8,4],
            "textStyle":{"fontId":"default","weight":weight},
            "fills":[{"kind":"solid","color":"#111111"}]
        }},
        "fonts": {}
    })
    .to_string()
}

/// Lato ships a static Regular (400) and Bold (700) face; ABeeZee covers
/// neither Cyrillic, so the cluster must resolve through the platform
/// family. The face nearest the requested weight supplies the glyphs.
#[test]
fn platform_family_uses_the_face_nearest_the_requested_weight() {
    let (regular, bold) = bold_fallback_fonts();
    let regular_id = host_font_id(Sha256::digest(&regular).into(), 0);
    let bold_id = host_font_id(Sha256::digest(&bold).into(), 0);
    assert_ne!(regular_id, bold_id);
    let payload = serde_json::Value::Array(vec![
        platform_face_entry("Lato", &regular, true),
        platform_face_entry("Lato", &bold, true),
    ])
    .to_string();
    let ids = |weight: f64| {
        let mut engine = crate::Engine::new();
        engine.load_font(&fallback_test_fonts().0).unwrap();
        engine
            .load_document(&weighted_text_document(weight))
            .unwrap();
        assert_eq!(engine.install_local_fonts(&payload).unwrap(), 2);
        let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
        let layout = engine.fonts.node_measure(node, None).unwrap();
        layout
            .glyphs
            .iter()
            .map(|glyph| glyph.font_id.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(400.), vec![regular_id.clone()]);
    assert_eq!(ids(700.), vec![bold_id.clone()]);
    // Halfway weights lean to the closer face; 500 sees both at 100 away
    // and keeps the first (Regular) face.
    assert_eq!(ids(500.), vec![regular_id.clone()]);
    assert_eq!(ids(600.), vec![bold_id.clone()]);
}

/// Host family order is shaping priority: the first family that covers the
/// cluster wins, whether it was installed first or last in the payload.
#[test]
fn platform_family_order_follows_the_payload() {
    let (abeezee, noto) = fallback_test_fonts();
    let (lato, _) = bold_fallback_fonts();
    let lato_id = host_font_id(Sha256::digest(&lato).into(), 0);
    let noto_id = host_font_id(Sha256::digest(&noto).into(), 0);
    let chain = |entries: Vec<serde_json::Value>| {
        let mut engine = crate::Engine::new();
        engine.load_font(&abeezee).unwrap();
        engine.load_document(&weighted_text_document(400.)).unwrap();
        assert_eq!(
            engine
                .install_local_fonts(&serde_json::Value::Array(entries).to_string())
                .unwrap(),
            2
        );
        let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
        engine
            .fonts
            .node_measure(node, None)
            .unwrap()
            .glyphs
            .iter()
            .map(|glyph| glyph.font_id.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        chain(vec![
            platform_face_entry("Lato", &lato, true),
            platform_face_entry("Noto Sans SC", &noto, true),
        ]),
        vec![lato_id],
    );
    assert_eq!(
        chain(vec![
            platform_face_entry("Noto Sans SC", &noto, true),
            platform_face_entry("Lato", &lato, true),
        ]),
        vec![noto_id],
    );
}

#[test]
fn source_choice_slots_prefer_rank_then_nearest_weight() {
    use std::path::PathBuf;
    let choice = |rank: u8, italic: bool, weight: u16, path: &str| SourceFaceChoice {
        rank,
        italic,
        weight,
        path: PathBuf::from(path),
        index: 0,
        keys: BTreeSet::new(),
    };
    // Rank always wins over weight.
    let regular_rank2 = choice(2, false, 400, "regular.ttf");
    let bold_rank3 = choice(3, false, 700, "bold.ttf");
    assert!(!source_choice_preferred(
        true,
        700,
        &bold_rank3,
        &regular_rank2
    ));
    // Same rank: upright beats italic, then the nearest target weight.
    let bold = choice(3, false, 700, "bold.ttf");
    let bold_italic = choice(3, true, 700, "bold-italic.ttf");
    let light = choice(3, false, 300, "light.ttf");
    assert!(source_choice_preferred(true, 700, &bold, &bold_italic));
    assert!(source_choice_preferred(true, 700, &bold, &light));
    assert!(!source_choice_preferred(true, 700, &light, &bold));
    // Document source faces keep the historical rank-then-path order.
    let left = choice(2, true, 700, "a.ttf");
    let right = choice(2, false, 300, "b.ttf");
    assert!(source_choice_preferred(false, 400, &left, &right));
    assert!(!source_choice_preferred(false, 400, &right, &left));
}

/// Platform faces arrive as a complete face set; the transfer payload must
/// carry both weight classes and install them under one family.
#[test]
fn platform_payload_keeps_regular_and_bold_in_one_family() {
    let (regular, bold) = bold_fallback_fonts();
    let payload = serde_json::Value::Array(vec![
        platform_face_entry("Lato", &regular, true),
        platform_face_entry("Lato", &bold, true),
    ])
    .to_string();
    let mut fonts = Fonts::new();
    fonts.load(&fallback_test_fonts().0).unwrap();
    assert_eq!(fonts.install_local_fonts_json(&payload).unwrap(), 2);
    assert_eq!(fonts.local.platform_families.len(), 1);
    let family = &fonts.local.platform_families[0];
    let weights: Vec<u16> = family.faces.iter().map(|(weight, _)| *weight).collect();
    assert_eq!(weights, vec![400, 700]);
    // A later document payload keeps both faces and the grouping.
    assert_eq!(fonts.install_local_fonts_json("[]").unwrap(), 2);
    assert_eq!(fonts.local.platform_fallbacks.len(), 2);
    assert_eq!(fonts.local.platform_families.len(), 1);
}

/// A TTC carries Regular and Bold in one file. The transfer payload must
/// carry the bytes once and share the sibling by digest, and both lanes
/// must end up sharing one resident allocation.
#[test]
fn platform_payload_carries_sibling_collection_faces_once() {
    let (lato, _) = bold_fallback_fonts();
    let ttc = super::persistent_font_cache_tests::collection(lato);
    let digest: [u8; 32] = Sha256::digest(&ttc).into();
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    let id0 = host_font_id(digest, 0);
    let id1 = host_font_id(digest, 1);
    let full = |index: u32| {
        serde_json::json!({
            "family": "Lato",
            "data": base64::engine::general_purpose::STANDARD.encode(&ttc),
            "index": index,
            "platformFallback": true,
        })
    };
    let mut fonts = Fonts::new();
    fonts.load(&fallback_test_fonts().0).unwrap();
    assert_eq!(
        fonts
            .install_local_fonts_json(&serde_json::Value::Array(vec![full(0), full(1)]).to_string())
            .unwrap(),
        2
    );
    assert!(Arc::ptr_eq(
        &fonts.local.faces[&id0].bytes,
        &fonts.local.faces[&id1].bytes
    ));

    let report = fonts.host_platform_font_payload_json();
    assert_eq!((report.faces, report.dropped), (2, 0));
    assert_eq!(
        report.bytes,
        ttc.len(),
        "sibling faces must be charged once"
    );
    let entries: serde_json::Value = serde_json::from_str(&report.json).unwrap();
    let entries = entries.as_array().unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries[0].get("data").is_some());
    assert!(entries[1].get("data").is_none());
    assert_eq!(entries[1]["shareDigest"], serde_json::json!(hex));

    let mut wasm = Fonts::new();
    wasm.load(&fallback_test_fonts().0).unwrap();
    assert_eq!(wasm.install_local_fonts_json(&report.json).unwrap(), 2);
    assert_eq!(
        wasm.local.platform_fallbacks,
        vec![id0.clone(), id1.clone()]
    );
    assert!(Arc::ptr_eq(
        &wasm.local.faces[&id0].bytes,
        &wasm.local.faces[&id1].bytes
    ));

    // A dangling shared reference fails closed and keeps the face set.
    let before = wasm.resources_stamp;
    let dangling = serde_json::json!([{
        "family": "Lato", "index": 0, "platformFallback": true,
        "shareDigest": "0".repeat(64)
    }])
    .to_string();
    assert!(wasm.install_local_fonts_json(&dangling).is_err());
    assert_eq!(wasm.resources_stamp, before);
    assert_eq!(wasm.local.faces.len(), 2);
}

#[test]
fn cluster_admission_requires_a_paintable_glyph() {
    let noto = Arc::new(fallback_test_fonts().1);
    let face = futureox_design_text::ShapingFace::parse(noto, 0, &[]).unwrap();
    assert!(Fonts::face_covers_char(&face, '你'));
    assert!(Fonts::face_covers_char(&face, ' '));
    assert!(Fonts::face_covers_char(&face, '\u{200d}'));
    assert!(Fonts::face_covers_char(&face, '\n'));
    assert!(!Fonts::face_covers_char(&face, '\u{e000}'));
}

fn bold_fallback_fonts() -> (Vec<u8>, Vec<u8>) {
    let root = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/lato"
    );
    let regular = std::fs::read(format!("{root}/Lato-Regular.ttf")).unwrap();
    let bold = std::fs::read(format!("{root}/Lato-Bold.ttf")).unwrap();
    (regular, bold)
}

/// Native and WASM fallback frames must agree once the host has resolved
/// its platform faces from trusted directories.
#[cfg(not(target_arch = "wasm32"))]
#[test]
fn wasm_platform_payload_reproduces_native_platform_fallback_frames() {
    let (abeezee, noto) = fallback_test_fonts();
    let dir = std::env::temp_dir().join(format!(
        "futureox-wasm-platform-fallback-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("fallback-cjk.ttf"), &noto).unwrap();
    let spec = serde_json::json!({
        "dirs": [dir],
        "families": ["Noto Sans SC"]
    })
    .to_string();

    let mut native = crate::Engine::new();
    native.load_font(&abeezee).unwrap();
    native
        .load_document(&platform_fallback_document("你"))
        .unwrap();
    assert_eq!(
        native
            .fonts
            .install_platform_fallbacks_with_roots(&spec, Vec::new),
        1
    );
    let report = native.fonts.host_platform_font_payload_json();
    assert_eq!((report.faces, report.dropped), (1, 0));
    let (native_rgba, native_png) = render_pair(&mut native);

    let mut wasm = crate::Engine::new();
    wasm.load_font(&abeezee).unwrap();
    wasm.load_document(&platform_fallback_document("你"))
        .unwrap();
    assert_eq!(wasm.install_local_fonts(&report.json).unwrap(), 1);
    let (wasm_rgba, wasm_png) = render_pair(&mut wasm);
    assert_eq!(
        wasm_rgba, native_rgba,
        "WASM platform payload RGBA differed from native"
    );
    assert_eq!(
        wasm_png, native_png,
        "WASM platform payload PNG differed from native"
    );
    let _ = std::fs::remove_dir_all(dir);
}
