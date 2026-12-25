use super::super::*;

fn fonts() -> Fonts {
    let mut fonts = Fonts::new();
    fonts
        .load(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
            ))
            .unwrap(),
        )
        .unwrap();
    fonts
}

fn text_node(text: &str, style: serde_json::Value, width: f64, height: f64) -> Node {
    serde_json::from_value(serde_json::json!({
        "id": "t",
        "kind": "text",
        "text": text,
        "fontSize": 24,
        "width": width,
        "height": height,
        "textStyle": style,
        "fills": [{"kind": "solid", "color": "#112233"}]
    }))
    .unwrap()
}

#[test]
fn leading_trim_cap_height_trims_top_and_bottom_consistently_across_layout_outlines_and_caret() {
    let fonts = fonts();
    let plain_node = text_node("Hello\nWorld", serde_json::json!({"lineHeight": 1.5}), 300., 300.);
    let std_node = text_node(
        "Hello\nWorld",
        serde_json::json!({"lineHeight": 1.5, "leadingTrim": "standard"}),
        300.,
        300.,
    );
    let trimmed_node = text_node(
        "Hello\nWorld",
        serde_json::json!({"lineHeight": 1.5, "leadingTrim": "cap-height"}),
        300.,
        300.,
    );

    let plain = fonts.node_layout(&plain_node, Some(300.)).unwrap();
    let standard = fonts.node_layout(&std_node, Some(300.)).unwrap();
    let trimmed = fonts.node_layout(&trimmed_node, Some(300.)).unwrap();

    // Negative control: empty and "standard" must be bit-for-bit identical.
    assert_eq!(plain.height.to_bits(), standard.height.to_bits());
    assert_eq!(plain.lines.len(), standard.lines.len());
    for (a, b) in plain.glyphs.iter().zip(&standard.glyphs) {
        assert_eq!(a.x.to_bits(), b.x.to_bits());
        assert_eq!(a.y.to_bits(), b.y.to_bits());
    }
    assert_eq!(plain.path, standard.path);

    let parsed = fonts.face("default", 400.).unwrap();
    let cap_px = effective_cap_height_px(parsed.borrow_face(), 24.);
    let plain_first_baseline = plain.glyphs[0].y;
    let plain_last_baseline = plain.glyphs.last().unwrap().y;
    let expected_top_trim = (plain_first_baseline - cap_px).max(0.);
    let expected_bottom_trim = (plain.height - plain_last_baseline).max(0.);
    assert!(expected_top_trim > 0.5, "expected positive top trim: {expected_top_trim}");
    assert!(
        expected_bottom_trim > 1.0,
        "expected positive bottom trim: {expected_bottom_trim}"
    );

    // Height shrinks by exactly top_trim + bottom_trim.
    assert!(
        (plain.height - trimmed.height - (expected_top_trim + expected_bottom_trim)).abs() < 1e-6,
        "plain={} trimmed={} expected_delta={}",
        plain.height,
        trimmed.height,
        expected_top_trim + expected_bottom_trim
    );

    // Every glyph shifts upward by top_trim; inter-line baseline spacing stays intact.
    for (p, t) in plain.glyphs.iter().zip(&trimmed.glyphs) {
        assert!((p.y - t.y - expected_top_trim).abs() < 1e-6);
        assert_eq!(p.x.to_bits(), t.x.to_bits());
    }
    assert!((trimmed.glyphs[0].y - cap_px).abs() < 1e-6);
    assert!((trimmed.glyphs.last().unwrap().y - trimmed.height).abs() < 1e-6);

    // Vector outline bounds shift upward by top_trim.
    let plain_bounds = plain.bounds.expect("plain bounds");
    let trimmed_bounds = trimmed.bounds.expect("trimmed bounds");
    assert!((plain_bounds.y - trimmed_bounds.y - expected_top_trim).abs() < 1e-5);
    assert!((plain_bounds.height - trimmed_bounds.height).abs() < 1e-5);

    // Measurement agrees: cap_y sits at 0 and baseline_y sits at trimmed height.
    let meas = fonts.node_text_measurement(&trimmed_node).unwrap().unwrap();
    assert!(meas.cap_y.unwrap().abs() < 1e-6, "cap_y={:?}", meas.cap_y);
    assert!((meas.baseline_y - trimmed.height).abs() < 1e-6);

    // Caret and hit-testing follow the trimmed line coordinates.
    let caret0 = fonts.caret_at(&trimmed_node, 0).unwrap();
    assert!(caret0.y.abs() < 1e-6, "first line caret starts at y=0");
    let caret1 = fonts.caret_at(&trimmed_node, 6).unwrap();
    assert!((caret1.y - trimmed.lines[1].y).abs() < 1e-6);
    assert!((caret1.y + caret1.height - trimmed.height).abs() < 1e-6);
    let hit0 = fonts.hit_caret(&trimmed_node, 1., 4.).unwrap();
    let hit1 = fonts
        .hit_caret(&trimmed_node, 1., trimmed.lines[1].y + 4.)
        .unwrap();
    assert!(hit0 < 6, "hit0={hit0}");
    assert!(hit1 >= 6, "hit1={hit1}");
}

#[test]
fn leading_trim_single_line_equals_cap_height() {
    let fonts = fonts();
    let n = text_node(
        "CAP",
        serde_json::json!({"lineHeight": 2.0, "leadingTrim": "cap-height"}),
        200.,
        200.,
    );
    let layout = fonts.node_layout(&n, Some(200.)).unwrap();
    let parsed = fonts.face("default", 400.).unwrap();
    let cap_px = effective_cap_height_px(parsed.borrow_face(), 24.);
    assert!((layout.height - cap_px).abs() < 1e-6);
    assert_eq!(layout.lines.len(), 1);
    assert!(layout.lines[0].y.abs() < 1e-6);
    assert!((layout.lines[0].height - cap_px).abs() < 1e-6);
}

#[test]
fn hanging_punctuation_outdents_opening_and_closing_punctuation_respecting_alignment_and_rtl() {
    let fonts = fonts();

    // 1. LTR start alignment: opening quote outdents left by its shaped advance width.
    let plain_open = text_node("“Hello”", serde_json::json!({"align": "start"}), 300., 100.);
    let hung_open = text_node(
        "“Hello”",
        serde_json::json!({"align": "start", "hangingPunctuation": true}),
        300.,
        100.,
    );
    let p_open = fonts.node_layout(&plain_open, Some(300.)).unwrap();
    let h_open = fonts.node_layout(&hung_open, Some(300.)).unwrap();
    let quote_adv = p_open.glyphs[0].advance;
    assert!(quote_adv > 1.0);
    assert!((h_open.glyphs[0].x - (-quote_adv)).abs() < 1e-6);
    assert!(
        h_open.glyphs[1].x.abs() < 1e-6,
        "letter H aligns flush at x=0, got {}",
        h_open.glyphs[1].x
    );

    // Negative control: false matches omitted bit-for-bit.
    let explicit_false = text_node(
        "“Hello”",
        serde_json::json!({"align": "start", "hangingPunctuation": false}),
        300.,
        100.,
    );
    let f_open = fonts.node_layout(&explicit_false, Some(300.)).unwrap();
    assert_eq!(p_open.path, f_open.path);
    for (a, b) in p_open.glyphs.iter().zip(&f_open.glyphs) {
        assert_eq!(a.x.to_bits(), b.x.to_bits());
        assert_eq!(a.y.to_bits(), b.y.to_bits());
    }

    // 2. LTR end alignment: closing punctuation outdents past box right edge.
    let plain_close = text_node("Hello.", serde_json::json!({"align": "end"}), 300., 100.);
    let hung_close = text_node(
        "Hello.",
        serde_json::json!({"align": "end", "hangingPunctuation": true}),
        300.,
        100.,
    );
    let p_close = fonts.node_layout(&plain_close, Some(300.)).unwrap();
    let h_close = fonts.node_layout(&hung_close, Some(300.)).unwrap();
    let period_adv = p_close.glyphs.last().unwrap().advance;
    assert!(period_adv > 1.0);
    assert!(
        ((h_close.glyphs[0].x - p_close.glyphs[0].x) - period_adv).abs() < 1e-6,
        "end-aligned line shifts right by closing punctuation advance"
    );
    let last_letter = &h_close.glyphs[h_close.glyphs.len() - 2];
    assert!(
        ((last_letter.x + last_letter.advance) - 300.).abs() < 1e-6,
        "letter before period aligns flush at box right edge"
    );

    // 3. CJK opening bracket (U+300C) and closing period (U+3002)
    let cjk_open = fonts
        .node_layout(
            &text_node(
                "「测试」",
                serde_json::json!({"align": "start", "hangingPunctuation": true}),
                300.,
                100.,
            ),
            Some(300.),
        )
        .unwrap();
    assert!(cjk_open.glyphs[0].x < -5.0);
    assert!(cjk_open.glyphs[1].x.abs() < 1e-6);

    // 4. Center alignment does not hang either edge.
    let center_plain = fonts
        .node_layout(
            &text_node("“Hello.”", serde_json::json!({"align": "center"}), 300., 100.),
            Some(300.),
        )
        .unwrap();
    let center_hung = fonts
        .node_layout(
            &text_node(
                "“Hello.”",
                serde_json::json!({"align": "center", "hangingPunctuation": true}),
                300.,
                100.,
            ),
            Some(300.),
        )
        .unwrap();
    assert_eq!(center_plain.glyphs[0].x.to_bits(), center_hung.glyphs[0].x.to_bits());

    // 5. Justified wrapped line hangs both opening punctuation left and closing punctuation right.
    let just_text = "“Alpha beta, gamma delta epsilon zeta";
    let just_plain = fonts
        .node_layout(
            &text_node(
                just_text,
                serde_json::json!({"align": "justify", "wrap": true}),
                160.,
                300.,
            ),
            Some(160.),
        )
        .unwrap();
    let just_hung = fonts
        .node_layout(
            &text_node(
                just_text,
                serde_json::json!({"align": "justify", "wrap": true, "hangingPunctuation": true}),
                160.,
                300.,
            ),
            Some(160.),
        )
        .unwrap();
    assert!(just_hung.lines.len() >= 2);
    assert!(just_hung.glyphs[0].x < 0., "opening quote hangs left on justified line");
    assert!(
        just_hung.glyphs[1].x.abs() < 1e-6,
        "first letter aligns flush at x=0"
    );
    assert!(just_plain.glyphs[0].x.abs() < 1e-6);

    // 6. RTL BiDi direction: opening quote at logical start sits on visual right and hangs past box edge.
    let rtl_plain = fonts
        .node_layout(
            &text_node(
                "“abc”",
                serde_json::json!({"direction": "rtl", "align": "start"}),
                300.,
                100.,
            ),
            Some(300.),
        )
        .unwrap();
    let rtl_hung = fonts
        .node_layout(
            &text_node(
                "“abc”",
                serde_json::json!({"direction": "rtl", "align": "start", "hangingPunctuation": true}),
                300.,
                100.,
            ),
            Some(300.),
        )
        .unwrap();
    let rtl_plain_right = rtl_plain
        .glyphs
        .iter()
        .map(|g| g.x + g.advance)
        .fold(f64::NEG_INFINITY, f64::max);
    let rtl_hung_right = rtl_hung
        .glyphs
        .iter()
        .map(|g| g.x + g.advance)
        .fold(f64::NEG_INFINITY, f64::max);
    assert!(
        rtl_hung_right > rtl_plain_right + 1.0,
        "RTL opening punctuation must hang past right edge: plain={rtl_plain_right} hung={rtl_hung_right}"
    );
}

#[test]
fn hanging_list_outdents_markers_and_aligns_body_flush_for_ltr_and_rtl() {
    let fonts = fonts();
    let plain_list = text_node(
        "First item wrapping across two lines cleanly\nSecond item",
        serde_json::json!({"list": "bullet", "wrap": true}),
        180.,
        300.,
    );
    let false_list = text_node(
        "First item wrapping across two lines cleanly\nSecond item",
        serde_json::json!({"list": "bullet", "wrap": true, "hangingList": false}),
        180.,
        300.,
    );
    let hanging_list = text_node(
        "First item wrapping across two lines cleanly\nSecond item",
        serde_json::json!({"list": "bullet", "wrap": true, "hangingList": true}),
        180.,
        300.,
    );

    let p = fonts.node_layout(&plain_list, Some(180.)).unwrap();
    let f = fonts.node_layout(&false_list, Some(180.)).unwrap();
    let h = fonts.node_layout(&hanging_list, Some(180.)).unwrap();

    // Negative control: hangingList=false is bit-for-bit identical to omitted.
    assert_eq!(p.path, f.path);
    assert_eq!(p.list_markers, f.list_markers);

    // Non-hanging list indents body text inside [0..180] and puts marker >= 0.
    assert!(p.glyphs[0].x > 10.);
    assert!(p.list_markers.iter().all(|m| m.x >= 0.));

    // Hanging list places LTR markers at negative X and aligns EVERY body line flush at x=0.
    assert_eq!(h.list_markers.len(), 2);
    assert!(
        h.list_markers.iter().all(|m| m.x < -5.0),
        "LTR hanging list markers must have negative X: {:?}",
        h.list_markers
    );
    for line in &h.lines {
        let first_glyph = h
            .glyphs
            .iter()
            .find(|g| g.cluster >= line.start && g.cluster < line.end)
            .unwrap();
        assert!(
            first_glyph.x.abs() < 1e-6,
            "every body line aligns flush at x=0, got {}",
            first_glyph.x
        );
    }

    // Ordered hanging list also outdents markers negatively while keeping body at x=0.
    let ordered = fonts
        .node_layout(
            &text_node(
                "One\nTwo",
                serde_json::json!({"list": "ordered", "hangingList": true}),
                240.,
                200.,
            ),
            Some(240.),
        )
        .unwrap();
    assert_eq!(ordered.list_markers.len(), 2);
    assert!(ordered.list_markers.iter().all(|m| m.x < -5.0));
    assert!(ordered.glyphs[0].x.abs() < 1e-6);

    // RTL hanging list places markers past box right edge (> width) while body aligns flush right.
    let rtl_hanging = fonts
        .node_layout(
            &text_node(
                "One\nTwo",
                serde_json::json!({"list": "bullet", "direction": "rtl", "hangingList": true}),
                240.,
                200.,
            ),
            Some(240.),
        )
        .unwrap();
    assert_eq!(rtl_hanging.list_markers.len(), 2);
    assert!(
        rtl_hanging.list_markers.iter().all(|m| m.x > 240.),
        "RTL hanging list markers must sit past box right edge: {:?}",
        rtl_hanging.list_markers
    );
    let body_right = rtl_hanging
        .glyphs
        .iter()
        .map(|g| g.x + g.advance)
        .fold(f64::NEG_INFINITY, f64::max);
    assert!(
        (body_right - 240.).abs() < 1e-6,
        "RTL body text aligns flush with box right edge, got {body_right}"
    );
}
