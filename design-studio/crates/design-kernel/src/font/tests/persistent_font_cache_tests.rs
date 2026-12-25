use super::super::*;

fn bytes() -> Vec<u8> {
    std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap()
}
fn fonts() -> Fonts {
    let mut fonts = Fonts::new();
    fonts.load(&bytes()).unwrap();
    fonts
}
fn uncached(fonts: &Fonts) -> Fonts {
    let mut result = fonts.clone();
    result.faces = Arc::new(RwLock::new(FontFaceCache {
        inner: crate::read_cache::ReadCache::new(0, 0),
        builds: 0,
    }));
    result.shaped_runs = Arc::new(RwLock::new(ShapedRunCache {
        inner: crate::read_cache::ReadCache::new(0, 0),
        builds: 0,
    }));
    result.shape_plans = Arc::new(RwLock::new(ShapePlanCache {
        inner: crate::read_cache::ReadCache::new(0, 0),
        builds: 0,
    }));
    result.measures = Arc::new(RwLock::new(MeasureCache {
        inner: crate::read_cache::ReadCache::new(0, 0),
        builds: 0,
    }));
    result.outlines = Default::default();
    result.text_paths = Default::default();
    result
}
fn node(text: &str, style: serde_json::Value) -> Node {
    serde_json::from_value(serde_json::json!({
        "id":"text", "kind":"text", "text":text,
        "fontSize":19.25, "width":89.5, "height":200,
        "textStyle":style,
    }))
    .unwrap()
}
fn assert_layout_equal(cached: &Fonts, reference: &Fonts, node: &Node) {
    let a = cached
        .node_outline_layout(node, node_wrap_limit(node), OutlineOutput::Svg)
        .unwrap();
    let b = reference
        .node_outline_layout(node, node_wrap_limit(node), OutlineOutput::Svg)
        .unwrap();
    assert_eq!(
        serde_json::to_value(&a).unwrap(),
        serde_json::to_value(&b).unwrap()
    );
    assert_eq!(a.path, b.path);
    for offset in [0, node.text.encode_utf16().count()] {
        assert_eq!(
            serde_json::to_value(cached.caret_at(node, offset).unwrap()).unwrap(),
            serde_json::to_value(reference.caret_at(node, offset).unwrap()).unwrap()
        );
    }
}
fn shaped_signature(run: &ShapedRun) -> Vec<(u32, u32, i32, i32, i32, i32)> {
    run.infos
        .iter()
        .zip(&run.positions)
        .map(|(i, p)| {
            (
                i.glyph_id,
                i.cluster,
                p.x_advance,
                p.y_advance,
                p.x_offset,
                p.y_offset,
            )
        })
        .collect()
}
fn buffer(text: &str, rtl: bool, language: &str) -> futureox_design_text::UnicodeBuffer {
    let mut buffer = futureox_design_text::UnicodeBuffer::new();
    buffer.push_str(text);
    buffer.guess_segment_properties();
    buffer.set_direction(if rtl {
        futureox_design_text::Direction::RightToLeft
    } else {
        futureox_design_text::Direction::LeftToRight
    });
    buffer.set_language(Some(language.parse().unwrap()));
    buffer
}

#[test]
fn repeated_layout_reuses_faces_and_shapes_without_changing_output() {
    let fonts = fonts();
    let reference = uncached(&fonts);
    let cases = [
        node("AV ffi 中 e\u{301} 😀", serde_json::json!({})),
        node(
            "AV ffi 中字",
            serde_json::json!({"weight":725,"features":["-kern","-liga"]}),
        ),
        node(
            "中文AV文字\n下一行",
            serde_json::json!({"wrap":true,"letterSpacing":0.375,"paragraphIndent":7.25,"paragraphSpacing":3.5}),
        ),
        node(
            "中文AV文字下一行",
            serde_json::json!({"writingMode":"vertical","wrap":true}),
        ),
        node(
            "abc שלום العربية 字",
            serde_json::json!({"direction":"rtl"}),
        ),
        node(
            "中文 fallback",
            serde_json::json!({"fontId":"missing","fallbacks":["also-missing"]}),
        ),
        node(
            "aBc ß 中",
            serde_json::json!({"textCase":"upper","align":"center"}),
        ),
    ];
    for n in &cases {
        assert_layout_equal(&fonts, &reference, n);
    }
    let n = &cases[0];
    let before = fonts.shaping_cache_stats();
    for _ in 0..3 {
        fonts.node_layout(n, Some(n.width)).unwrap();
    }
    let after = fonts.shaping_cache_stats();
    assert_eq!(before["faces"]["builds"], after["faces"]["builds"]);
    assert_eq!(before["runs"]["builds"], after["runs"]["builds"]);
    assert!(after["faces"]["hits"].as_u64().unwrap() > before["faces"]["hits"].as_u64().unwrap());
    assert!(after["runs"]["hits"].as_u64().unwrap() > before["runs"]["hits"].as_u64().unwrap());
    let mut rich = node("ffi中文AV", serde_json::json!({"letterSpacing":0.25}));
    rich.text_runs = vec![TextRun {
        start: 0,
        end: 3,
        font_size: Some(31.5),
        weight: Some(850.),
        ..Default::default()
    }]
    .into();
    assert_layout_equal(&fonts, &reference, &rich);
}

#[test]
fn shaping_keys_include_axes_features_ranges_direction_script_and_language() {
    let fonts = fonts();
    let a = fonts.face("default", 400.).unwrap();
    assert!(Arc::ptr_eq(
        &a,
        &fonts.clone().face("default", 400.).unwrap()
    ));
    let b = fonts.face("default", 800.).unwrap();
    assert!(!Arc::ptr_eq(&a, &b));
    let axes = [futureox_design_text::Variation {
        tag: futureox_design_text::Tag::new(b"wdth"),
        value: 75.,
    }];
    let c = fonts.face_with("default", 400., &axes).unwrap();
    assert!(!Arc::ptr_eq(&a, &c));
    let text = "AV ffi 字";
    let features = vec![futureox_design_text::Feature::from_str("kern[0:2]=0").unwrap()];
    let first = fonts
        .shape_run(&a, text, &features, buffer(text, false, "en"))
        .unwrap();
    assert!(Arc::ptr_eq(
        &first,
        &fonts
            .shape_run(&a, text, &features, buffer(text, false, "en"))
            .unwrap()
    ));
    let cases = [
        (&a, features.clone(), false, "zh"),
        (&a, features.clone(), true, "en"),
        (&a, vec![], false, "en"),
        (&b, features.clone(), false, "en"),
        (&c, features.clone(), false, "en"),
        (
            &a,
            vec![futureox_design_text::Feature::from_str("kern[1:3]=0").unwrap()],
            false,
            "en",
        ),
    ];
    for (face, features, rtl, language) in cases {
        let cached = fonts
            .shape_run(face, text, &features, buffer(text, rtl, language))
            .unwrap();
        assert!(!Arc::ptr_eq(&first, &cached));
        let mut direct = buffer(text, rtl, language);
        face.borrow_face()
            .shape_direct(&features, &mut direct)
            .unwrap();
        assert_eq!(
            shaped_signature(&cached),
            shaped_signature(&ShapedRun {
                infos: direct.glyph_infos().to_vec(),
                positions: direct.glyph_positions().to_vec(),
            })
        );
    }
    let mut changed_script = buffer(text, false, "en");
    changed_script.set_script(Some(futureox_design_text::Script::ARABIC));
    assert!(!Arc::ptr_eq(
        &first,
        &fonts
            .shape_run(&a, text, &features, changed_script)
            .unwrap()
    ));
}

#[test]
fn shape_plans_match_direct_shaping_and_are_reused_across_distinct_strings() {
    let fonts = fonts();
    let samples = [
        "14:37:30",
        "系统名称",
        "36% YoY",
        "Thursday",
        "856,230",
        "指标名称",
        "Hello",
        "中文",
        "AV ffi",
        "...",
    ];
    let face = fonts.face("default", 400.).unwrap();
    for text in samples {
        let cached = fonts
            .shape_run(&face, text, &[], buffer(text, false, "en"))
            .unwrap();
        let mut direct = buffer(text, false, "en");
        face.borrow_face().shape_direct(&[], &mut direct).unwrap();
        assert_eq!(
            shaped_signature(&cached),
            shaped_signature(&ShapedRun {
                infos: direct.glyph_infos().to_vec(),
                positions: direct.glyph_positions().to_vec(),
            }),
            "{text}"
        );
    }
    let stats = fonts.shaping_cache_stats();
    let plans = stats["plans"]["builds"].as_u64().unwrap();
    let runs = stats["runs"]["builds"].as_u64().unwrap();
    assert!(runs >= samples.len() as u64, "runs {runs}");
    assert!(plans < runs && plans <= 4, "plans {plans} runs {runs}");
    assert_eq!(fonts.glyph_cache_stats()["builds"].as_u64().unwrap(), 0);
}

#[test]
fn measure_cache_reuses_shaped_layout_and_tracks_typography_changes() {
    let fonts = fonts();
    let reference = uncached(&fonts);
    let sample = node(
        "系统名称 36%",
        serde_json::json!({"wrap":true,"letterSpacing":0.5,"lineHeight":1.4}),
    );
    let measured = fonts.node_measure(&sample, Some(sample.width)).unwrap();
    let fresh = reference.node_measure(&sample, Some(sample.width)).unwrap();
    assert_eq!(
        serde_json::to_value(&measured).unwrap(),
        serde_json::to_value(&fresh).unwrap()
    );
    let builds = fonts.shaping_cache_stats()["measures"]["builds"]
        .as_u64()
        .unwrap();
    let run_builds = fonts.shaping_cache_stats()["runs"]["builds"]
        .as_u64()
        .unwrap();
    let again = fonts.node_measure(&sample, Some(sample.width)).unwrap();
    assert_eq!(
        serde_json::to_value(&measured).unwrap(),
        serde_json::to_value(&again).unwrap()
    );
    let after = fonts.shaping_cache_stats();
    assert_eq!(after["measures"]["builds"].as_u64().unwrap(), builds);
    assert!(after["measures"]["hits"].as_u64().unwrap() >= 1);
    assert_eq!(after["runs"]["builds"].as_u64().unwrap(), run_builds);
    assert_eq!(fonts.glyph_cache_stats()["builds"].as_u64().unwrap(), 0);

    let mut cases = Vec::new();
    let mut sized = sample.clone();
    sized.font_size = 33.;
    cases.push(sized);
    let mut tracked = sample.clone();
    tracked.text_style.as_mut().unwrap().letter_spacing = 4.;
    cases.push(tracked);
    let mut weighted = sample.clone();
    weighted.text_style.as_mut().unwrap().weight = 700.;
    cases.push(weighted);
    let mut rewritten = sample.clone();
    rewritten.text = "别的字".into();
    cases.push(rewritten);
    for case in &cases {
        let cached = fonts.node_measure(case, Some(case.width)).unwrap();
        let expected = reference.node_measure(case, Some(case.width)).unwrap();
        assert_eq!(
            serde_json::to_value(&cached).unwrap(),
            serde_json::to_value(&expected).unwrap()
        );
        assert_ne!(
            serde_json::to_value(&cached).unwrap(),
            serde_json::to_value(&measured).unwrap()
        );
    }
    let mut featured = sample.clone();
    featured.text_style.as_mut().unwrap().features = vec!["-liga".into()];
    assert_eq!(
        serde_json::to_value(fonts.node_measure(&featured, Some(featured.width)).unwrap()).unwrap(),
        serde_json::to_value(
            reference
                .node_measure(&featured, Some(featured.width))
                .unwrap()
        )
        .unwrap()
    );
    let narrow = fonts.node_measure(&sample, Some(20.)).unwrap();
    let wide = fonts.node_measure(&sample, Some(400.)).unwrap();
    assert!(narrow.lines.len() > wide.lines.len());
    assert_eq!(
        serde_json::to_value(&narrow).unwrap(),
        serde_json::to_value(reference.node_measure(&sample, Some(20.)).unwrap()).unwrap()
    );

    let mut replaced = Fonts::new();
    replaced.load(&bytes()).unwrap();
    replaced.load(&poppins_v2("Regular")).unwrap();
    let mut fresh_poppins = Fonts::new();
    fresh_poppins.load(&poppins_v2("Regular")).unwrap();
    let label = node("AV", serde_json::json!({}));
    assert_eq!(
        serde_json::to_value(replaced.node_measure(&label, Some(label.width)).unwrap()).unwrap(),
        serde_json::to_value(
            fresh_poppins
                .node_measure(&label, Some(label.width))
                .unwrap()
        )
        .unwrap()
    );
    assert_ne!(
        serde_json::to_value(replaced.node_measure(&label, Some(label.width)).unwrap()).unwrap(),
        serde_json::to_value(fonts.node_measure(&label, Some(label.width)).unwrap()).unwrap()
    );
}

// Build a small TTC wrapper with two directories sharing all font data,
// except the second face has an independently stored hhea ascent. This
// exercises selected collection-face identity without a system font.
pub(super) fn collection(mut font: Vec<u8>) -> Vec<u8> {
    let tables = usize::from(u16::from_be_bytes(font[4..6].try_into().unwrap()));
    let directory_len = 12 + tables * 16;
    let hhea = (0..tables)
        .map(|i| 12 + i * 16)
        .find(|i| &font[*i..*i + 4] == b"hhea")
        .unwrap();
    let hhea_offset = u32::from_be_bytes(font[hhea + 8..hhea + 12].try_into().unwrap()) as usize;
    let hhea_len = u32::from_be_bytes(font[hhea + 12..hhea + 16].try_into().unwrap()) as usize;
    let mut alternate_hhea = font[hhea_offset..hhea_offset + hhea_len].to_vec();
    let ascent = i16::from_be_bytes(alternate_hhea[4..6].try_into().unwrap());
    alternate_hhea[4..6].copy_from_slice(&(ascent - 31).to_be_bytes());
    for i in 0..tables {
        let offset = 12 + i * 16 + 8;
        let value = u32::from_be_bytes(font[offset..offset + 4].try_into().unwrap()) + 20;
        font[offset..offset + 4].copy_from_slice(&value.to_be_bytes());
    }
    let second_offset = (20 + font.len() + 3) & !3;
    let alternate_offset = second_offset + directory_len;
    let mut second = font[..directory_len].to_vec();
    second[hhea + 8..hhea + 12].copy_from_slice(&(alternate_offset as u32).to_be_bytes());
    let mut output = b"ttcf\0\x01\0\0\0\0\0\x02".to_vec();
    output.extend_from_slice(&20u32.to_be_bytes());
    output.extend_from_slice(&(second_offset as u32).to_be_bytes());
    output.extend(font);
    output.resize(second_offset, 0);
    output.extend(second);
    output.extend(alternate_hhea);
    output
}

#[test]
fn font_reload_resource_replacement_and_collection_index_are_isolated() {
    let mut fonts = fonts();
    let original = fonts.clone();
    let a = fonts.face("default", 400.).unwrap();
    let ttc = collection(bytes());
    let resource = |index| FontResource {
        family: "Test".into(),
        data: base64::engine::general_purpose::STANDARD
            .encode(&ttc)
            .into(),
        index,
        postscript: None,
        style: None,
    };
    let mut resources = BTreeMap::from([("named".into(), resource(0))]);
    let first = fonts.with_resources(&resources).unwrap();
    let face0 = first.face("named", 400.).unwrap();
    assert!(Arc::ptr_eq(
        &face0,
        &first
            .with_resources(&resources)
            .unwrap()
            .face("named", 400.)
            .unwrap()
    ));
    resources.insert("named".into(), resource(1));
    let second = first.with_resources(&resources).unwrap();
    let face1 = second.face("named", 400.).unwrap();
    assert!(!Arc::ptr_eq(&face0, &face1));
    assert_ne!(
        face0.borrow_face().ascender(),
        face1.borrow_face().ascender()
    );
    assert_layout_equal(
        &second,
        &uncached(&second),
        &node("中文 AV", serde_json::json!({"fontId":"named"})),
    );
    fonts.load(&ttc).unwrap();
    let replaced = fonts.face("default", 400.).unwrap();
    assert!(!Arc::ptr_eq(&a, &replaced));
    assert!(Arc::ptr_eq(&a, &original.face("default", 400.).unwrap()));
    assert_layout_equal(
        &fonts,
        &uncached(&fonts),
        &node("reload 字", serde_json::json!({})),
    );
    let removed = second.with_resources(&BTreeMap::new()).unwrap();
    assert!(removed.face("named", 400.).is_err());
    assert_layout_equal(
        &removed,
        &uncached(&removed),
        &node("中文", serde_json::json!({"fontId":"named"})),
    );
}

#[test]
fn caches_are_bounded_send_sync_and_eviction_keeps_live_owners_valid() {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<Fonts>();
    assert_send_sync::<ParsedFontFace>();
    let mut fonts = fonts();
    fonts.faces = Arc::new(RwLock::new(FontFaceCache {
        inner: crate::read_cache::ReadCache::new(128 * 1024 * 1024, 2),
        builds: 0,
    }));
    fonts.shaped_runs = Arc::new(RwLock::new(ShapedRunCache {
        inner: crate::read_cache::ReadCache::new(4096, 2),
        builds: 0,
    }));
    let weak_bytes = Arc::downgrade(&fonts.data);
    let held = fonts.face("default", 400.).unwrap();
    for weight in [500., 600., 700., 800., 900.] {
        fonts.face("default", weight).unwrap();
    }
    assert_eq!(fonts.shaping_cache_stats()["faces"]["entries"], 2);
    assert!(held.borrow_face().glyph_index('字').is_some());
    let rebuilt = fonts.face("default", 400.).unwrap();
    assert!(!Arc::ptr_eq(&held, &rebuilt));
    for text in ["one", "two", "three", "four"] {
        fonts
            .shape_run(&held, text, &[], buffer(text, false, "en"))
            .unwrap();
    }
    assert_eq!(fonts.shaping_cache_stats()["runs"]["entries"], 2);
    let large = "over budget".repeat(1000);
    let run = fonts
        .shape_run(&held, &large, &[], buffer(&large, false, "en"))
        .unwrap();
    assert!(!run.infos.is_empty());
    assert!(
        fonts.shaping_cache_stats()["runs"]["bytes"]
            .as_u64()
            .unwrap()
            <= 4096
    );
    std::thread::scope(|scope| {
        for _ in 0..4 {
            let fonts = &fonts;
            scope.spawn(move || {
                fonts.measure("thread 字", 20.).unwrap();
            });
        }
    });
    drop(rebuilt);
    drop(fonts);
    assert!(
        weak_bytes.upgrade().is_some(),
        "live face retains its backing bytes after eviction and Fonts drop"
    );
    assert!(held.borrow_face().glyph_index('字').is_some());
    drop(held);
    assert!(
        weak_bytes.upgrade().is_none(),
        "last face drop releases its backing bytes without a leak"
    );
}

fn poppins_v2(style: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-{style}.ttf",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

/// Reference 01-material-sample `.fig` stored these em advances for "Back to Home"
/// (textCase UPPER, Poppins Bold digest 45dc28c4…, 13px). They are the
/// independent reference, not this shaper's previous output.
const FIG_BACK_TO_HOME: [f64; 12] = [
    0.6740000247955322,
    0.7130000591278076,
    0.7640000581741333,
    0.7200000286102295,
    0.30000001192092896,
    0.6080000400543213,
    0.7880000472068787,
    0.30000001192092896,
    0.7630000114440918,
    0.7880000472068787,
    0.9450000524520874,
    0.5720000267028809,
];

#[test]
fn poppins_v2_bold_matches_fig_advances_and_keeps_its_own_outline() {
    let mut fonts = Fonts::new();
    fonts.load(&poppins_v2("Bold")).unwrap();
    let mut sized = node(
        "Back to Home",
        serde_json::json!({"weight":700,"fontId":"default","textCase":"upper","wrap":false}),
    );
    sized.font_size = 13.;
    sized.width = 400.;
    let layout = fonts.node_layout(&sized, Some(400.)).unwrap();
    assert_eq!(layout.glyphs.len(), FIG_BACK_TO_HOME.len());
    for (glyph, expected) in layout.glyphs.iter().zip(FIG_BACK_TO_HOME) {
        let em = glyph.advance / 13.;
        assert!(
            (em - expected).abs() <= 0.001,
            "glyph {} em {em} fig {expected}",
            glyph.cluster
        );
    }
    let bold = fonts
        .node_layout(
            &node("B", serde_json::json!({"weight":700,"fontId":"default"})),
            None,
        )
        .unwrap();
    let book = fonts
        .node_layout(
            &node("B", serde_json::json!({"weight":400,"fontId":"default"})),
            None,
        )
        .unwrap();
    assert!(
        bold.path.commands.len() > 4,
        "source outline should contain a contour"
    );
    assert_eq!(
        bold.path.commands.len(),
        book.path.commands.len(),
        "weight 700 on the Bold file must not smear a second copy of the outline"
    );
    let mut other = Fonts::new();
    other
        .load(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fonts/poppins/Poppins-Bold.ttf"
            ))
            .unwrap(),
        )
        .unwrap();
    let v4 = other.node_layout(&sized, Some(400.)).unwrap();
    let space = v4.glyphs[4].advance / 13.;
    assert!(
        (space - FIG_BACK_TO_HOME[4]).abs() > 0.05,
        "version 4 space {space} must stay distinct from the FIG advance"
    );
}

#[test]
fn poppins_v2_medium_keeps_the_fig_line_break() {
    let mut fonts = Fonts::new();
    fonts.load(&poppins_v2("Medium")).unwrap();
    let text = "To keep connected with us please login with your personal info.";
    let mut sample = node(
        text,
        serde_json::json!({"weight":500,"fontId":"default","wrap":true}),
    );
    sample.font_size = 14.;
    sample.width = 294.;
    let layout = fonts.node_layout(&sample, Some(294.)).unwrap();
    let ends: Vec<usize> = layout.lines.iter().map(|line| line.end).collect();
    assert_eq!(ends, vec![39, text.len()]);
}

/// Explicit 150% is the same line box as a 1.5× pixel height. FIG pixel
/// baselines in the 01-material-sample `.fig` fixture sit on the centered half-leading; a bare
/// multiplier leaves that space below the baseline.
#[test]
fn explicit_percent_line_box_matches_fig_half_leading_pixels() {
    let mut fonts = Fonts::new();
    fonts.load(&poppins_v2("Bold")).unwrap();
    let face = fonts.face("default", 400.).unwrap();
    let face = face.borrow_face();
    let units = f64::from(face.units_per_em());
    let size = 30.;
    let natural = f64::from(face.ascender() - face.descender() + face.line_gap()) * size / units;
    let shift = (size * 1.5 - natural) / 2.;
    let mut plain = node(
        "H",
        serde_json::json!({"lineHeight": 1.5, "fontId": "default"}),
    );
    plain.font_size = size;
    plain.width = 80.;
    plain.height = 80.;
    plain.fills = vec![
        serde_json::from_value(serde_json::json!({"kind":"solid","color":"#112233"})).unwrap(),
    ];
    let mut centered = plain.clone();
    centered.text_style.as_mut().unwrap().line_box_baseline = "figma-pixel-leading".into();
    let below = fonts.node_layout(&plain, Some(80.)).unwrap();
    let half = fonts.node_layout(&centered, Some(80.)).unwrap();
    assert!(
        (half.glyphs[0].y - below.glyphs[0].y - shift).abs() < 1e-6,
        "half-leading shift {} measured {}",
        shift,
        half.glyphs[0].y - below.glyphs[0].y
    );

    fn render(sample: &Node, zoom: u32) -> Vec<u8> {
        let mut placed = sample.clone();
        placed.id = "t".into();
        placed.transform = crate::math::Transform([1., 0., 0., 1., 8., 8.]);
        placed.width = 80.;
        placed.height = 80.;
        let doc = serde_json::json!({
            "schemaVersion": 21,
            "id": "d",
            "name": "leading",
            "rasterProfile": "figma",
            "pages": [{"id":"p","name":"p","background":"#ffffff","children":["t"]}],
            "nodes": {"t": placed}
        });
        let mut engine = crate::Engine::new();
        engine.load_font(&poppins_v2("Bold")).unwrap();
        engine.load_document(&doc.to_string()).unwrap();
        let side = 96 * zoom;
        let options = serde_json::from_value(serde_json::json!({
            "pageId": "p",
            "width": side,
            "height": side,
            "view": {"x": 0, "y": 0, "zoom": zoom},
            "transparent": false,
            "grid": false,
            "rasterProfile": "figma"
        }))
        .unwrap();
        let pixels = engine.render(&options).unwrap();
        assert_eq!(pixels.len(), (side as usize).pow(2) * 4);
        pixels
    }
    fn diff(before: &[u8], after: &[u8]) -> (usize, u8) {
        assert_eq!(before.len(), after.len());
        let mut count = 0usize;
        let mut max = 0u8;
        for (left, right) in before.chunks(4).zip(after.chunks(4)) {
            let mut changed = false;
            for (a, b) in left.iter().zip(right) {
                let delta = a.abs_diff(*b);
                if delta > max {
                    max = delta;
                }
                changed |= delta != 0;
            }
            count += usize::from(changed);
        }
        (count, max)
    }
    fn sha(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
    for zoom in [1u32, 2] {
        let before = render(&plain, zoom);
        let after = render(&centered, zoom);
        let (count, max) = diff(&before, &after);
        eprintln!(
            "percent-leading zoom={zoom} differentPixels={count} maxChannel={max} beforeSha={} afterSha={}",
            sha(&before),
            sha(&after)
        );
        let (expect_count, expect_max, expect_before, expect_after) = match zoom {
            1 => (
                126usize,
                238u8,
                "dc9dc10baf8b5a4f6ff72e09b9fb562f520a30f76a3c667b23d6d1c28937ea7d",
                "1bfaee31d1b2b7349d6462929de8c6a07fb1ec182b1c5a7fde9de0e1ac565475",
            ),
            2 => (
                445,
                238,
                "1b2948fa5a939f097fb6f0001153b7f15e35850402be3e0fc7ab2e1184bbe8c5",
                "d4c41dfc7cd200f000756e46d3ebda0aea31d06a1097a6abfd12bfb17be210d4",
            ),
            _ => unreachable!(),
        };
        assert_eq!((count, max), (expect_count, expect_max), "zoom {zoom}");
        assert_eq!(sha(&before), expect_before, "zoom {zoom} uncentered");
        assert_eq!(sha(&after), expect_after, "zoom {zoom} half-leading");
    }
}
