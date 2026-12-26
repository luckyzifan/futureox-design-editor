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

fn node(text: &str, style: serde_json::Value, width: f64) -> Node {
    serde_json::from_value(serde_json::json!({
        "id":"t", "kind":"text", "text":text, "fontSize":20,
        "width":width, "height":800, "textStyle":style,
        "fills":[{"kind":"solid","color":"#112233"}]
    }))
    .unwrap()
}

fn paragraph(value: TextParagraph) -> TextRun {
    TextRun {
        paragraph: Some(value),
        ..TextRun::default()
    }
}

#[test]
fn a_bullet_item_keeps_its_glyph_table_and_lines_and_paints_a_marker() {
    let fonts = fonts();
    let plain = fonts
        .node_layout(&node("One\nTwo", serde_json::json!({}), 400.), None)
        .unwrap();
    let listed = fonts
        .node_layout(
            &node("One\nTwo", serde_json::json!({"list":"bullet"}), 400.),
            None,
        )
        .unwrap();
    assert!(plain.list_markers.is_empty());
    assert_eq!(
        listed
            .list_markers
            .iter()
            .map(|m| m.text.as_str())
            .collect::<Vec<_>>(),
        ["\u{2022}", "\u{2022}"]
    );
    // The authored text is laid out as before, only further right.
    assert_eq!(listed.glyphs.len(), plain.glyphs.len());
    assert_eq!(listed.glyphs.len(), 6);
    for (a, b) in plain.glyphs.iter().zip(&listed.glyphs) {
        assert_eq!((a.cluster, a.cluster_end), (b.cluster, b.cluster_end));
        assert!(
            (a.y - b.y).abs() < 1e-9 && (a.advance - b.advance).abs() < 1e-9,
            "plain ({}, {}, {}) listed ({}, {}, {})",
            a.cluster,
            a.y,
            a.advance,
            b.cluster,
            b.y,
            b.advance
        );
    }
    let shift = listed.glyphs[0].x - plain.glyphs[0].x;
    assert!(shift > 20. && shift < 60., "marker gutter {shift}");
    for (a, b) in plain.lines.iter().zip(&listed.lines) {
        assert_eq!((a.start, a.end), (b.start, b.end));
        assert!((a.y - b.y).abs() < 1e-9 && (a.height - b.height).abs() < 1e-9);
    }
    for marker in &listed.list_markers {
        assert!(
            marker.x >= 0. && marker.x < listed.glyphs[0].x,
            "the marker precedes its text"
        );
    }
    // Each marker sits on the baseline of its own first line.
    assert!(
        (listed.list_markers[1].y
            - listed.list_markers[0].y
            - (listed.lines[1].y - listed.lines[0].y))
            .abs()
            < 1e-9
    );
    assert!((listed.list_markers[0].y - listed.glyphs[0].y).abs() < 1e-9);
    assert!(listed.width > plain.width);
    assert!(
        listed.path.commands.len() > plain.path.commands.len(),
        "the marker outlines are painted"
    );
}

#[test]
fn a_wrapped_item_starts_every_line_after_the_marker() {
    let fonts = fonts();
    let text = "alpha beta gamma delta epsilon zeta";
    let listed = fonts
        .node_layout(
            &node(
                text,
                serde_json::json!({"list":"ordered","wrap":true}),
                150.,
            ),
            Some(150.),
        )
        .unwrap();
    assert!(listed.lines.len() >= 2, "the item wraps");
    assert_eq!(listed.list_markers.len(), 1);
    assert_eq!(listed.list_markers[0].text, "1.");
    let starts: Vec<f64> = listed
        .lines
        .iter()
        .map(|line| {
            listed
                .glyphs
                .iter()
                .find(|g| g.cluster >= line.start)
                .unwrap()
                .x
        })
        .collect();
    assert!(
        starts.windows(2).all(|w| (w[0] - w[1]).abs() < 1e-9),
        "every line starts at the item text: {starts:?}"
    );
    // The text column is narrower than the box by the marker gutter, so the
    // item wraps at least as much as the plain text in the whole box.
    assert!(starts[0] > 0.);
    let plain = fonts
        .node_layout(
            &node(text, serde_json::json!({"wrap":true}), 150.),
            Some(150.),
        )
        .unwrap();
    assert!(
        listed.lines.len() >= plain.lines.len(),
        "{} {}",
        listed.lines.len(),
        plain.lines.len()
    );
}

#[test]
fn ordered_items_are_numbered_until_a_plain_paragraph_or_a_bullet() {
    let fonts = fonts();
    let mut n = node("a\nb\nc\nd\ne", serde_json::json!({"list":"ordered"}), 400.);
    // "c" leaves the list and "d" is a bullet; both restart the numbering.
    n.text_runs = vec![
        TextRun {
            start: 4,
            end: 5,
            ..paragraph(TextParagraph {
                list: "none".into(),
                ..TextParagraph::default()
            })
        },
        TextRun {
            start: 6,
            end: 7,
            ..paragraph(TextParagraph {
                list: "bullet".into(),
                ..TextParagraph::default()
            })
        },
    ]
    .into();
    let layout = fonts.node_layout(&n, None).unwrap();
    let texts: Vec<_> = layout
        .list_markers
        .iter()
        .map(|m| m.text.as_str())
        .collect();
    assert_eq!(texts, ["1.", "2.", "\u{2022}", "1."]);
}

#[test]
fn a_nested_item_indents_further_and_numbers_its_own_level() {
    let fonts = fonts();
    let mut n = node("a\nb\nc\nd", serde_json::json!({"list":"ordered"}), 400.);
    let nested = || TextParagraph {
        list: "ordered".into(),
        list_level: Some(1),
        ..TextParagraph::default()
    };
    n.text_runs = vec![
        TextRun {
            start: 2,
            end: 3,
            ..paragraph(nested())
        },
        TextRun {
            start: 4,
            end: 5,
            ..paragraph(nested())
        },
    ]
    .into();
    let layout = fonts.node_layout(&n, None).unwrap();
    let markers: Vec<(&str, f64)> = layout
        .list_markers
        .iter()
        .map(|m| (m.text.as_str(), m.x))
        .collect();
    assert_eq!(
        markers.iter().map(|m| m.0).collect::<Vec<_>>(),
        ["1.", "a.", "b.", "2."]
    );
    assert!(
        markers[1].1 > markers[0].1 + 20.,
        "the nested marker sits further right: {markers:?}"
    );
    let x: Vec<f64> = layout
        .lines
        .iter()
        .map(|line| {
            layout
                .glyphs
                .iter()
                .find(|g| g.cluster >= line.start)
                .unwrap()
                .x
        })
        .collect();
    assert!(
        x[1] > x[0] + 20.
            && x[2] > x[0] + 20.
            && (x[3] - x[0]).abs() < 1e-9
            && (x[2] - x[1]).abs() < 1e-9,
        "nested items indent and the outer level returns: {x:?}"
    );
}

#[test]
fn a_centred_item_centres_its_text_inside_the_remaining_column() {
    let fonts = fonts();
    let left = fonts
        .node_layout(
            &node("ab", serde_json::json!({"list":"bullet","wrap":true}), 400.),
            Some(400.),
        )
        .unwrap();
    let centre = fonts
        .node_layout(
            &node(
                "ab",
                serde_json::json!({"list":"bullet","wrap":true,"align":"center"}),
                400.,
            ),
            Some(400.),
        )
        .unwrap();
    let indent = left.glyphs[0].x;
    assert!(indent > 0.);
    let first = centre.glyphs[0].x;
    let last = centre
        .glyphs
        .iter()
        .map(|g| g.x + g.advance)
        .fold(0., f64::max);
    assert!(
        ((first + last) / 2. - (indent + 400.) / 2.).abs() < 1e-9,
        "centred after the gutter"
    );
}

fn ink(path: &Path) -> Vec<Point> {
    path.commands
        .iter()
        .flat_map(|command| match command {
            crate::path::Command::Move(p) | crate::path::Command::Line(p) => vec![*p],
            crate::path::Command::Quad(a, b) => vec![*a, *b],
            crate::path::Command::Cubic(a, b, c) => vec![*a, *b, *c],
            _ => vec![],
        })
        .collect()
}

#[test]
fn a_marker_of_several_glyphs_is_painted_in_sequence() {
    let fonts = fonts();
    let text = (1..=10)
        .map(|i| i.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    let layout = fonts
        .node_layout(
            &node(&text, serde_json::json!({"list":"ordered"}), 400.),
            None,
        )
        .unwrap();
    let marker = layout.list_markers.last().unwrap();
    assert_eq!(marker.text, "10.");
    let period = fonts
        .node_layout(&node(".", serde_json::json!({}), 400.), None)
        .unwrap()
        .glyphs
        .remove(0);
    let line = layout.lines.last().unwrap();
    let text_x = layout
        .glyphs
        .iter()
        .find(|g| g.cluster >= line.start)
        .unwrap()
        .x;
    // The gap after a marker is half an em and the period ends the marker.
    let period_start = text_x - 10. - period.advance;
    let painted: Vec<f64> = ink(&layout.path)
        .into_iter()
        .filter(|p| {
            p.x >= period_start
                && p.x < text_x - 10.
                && p.y <= marker.y
                && p.y > marker.y - period.size / 2.
        })
        .map(|p| p.x)
        .collect();
    assert!(
        !painted.is_empty(),
        "the period is painted after the digits"
    );
    assert!(
        painted.iter().all(|x| *x < period_start + period.advance),
        "the period keeps its advance: {painted:?}"
    );
}

#[test]
fn an_empty_item_keeps_its_number_on_the_baseline_of_its_line() {
    let fonts = fonts();
    let listed = |text: &str| {
        fonts
            .node_layout(
                &node(text, serde_json::json!({"list":"ordered"}), 400.),
                None,
            )
            .unwrap()
    };
    let full = listed("a\nb\nc");
    assert_eq!(
        full.list_markers
            .iter()
            .map(|m| m.text.as_str())
            .collect::<Vec<_>>(),
        ["1.", "2.", "3."]
    );
    let expected: Vec<f64> = full.list_markers.iter().map(|m| m.y).collect();
    for text in ["\nb\nc", "a\n\nc", "a\nb\n"] {
        let layout = listed(text);
        assert_eq!(layout.list_markers.len(), 3, "{text:?}");
        assert_eq!(layout.lines.len(), 3, "{text:?}");
        let y: Vec<f64> = layout.list_markers.iter().map(|m| m.y).collect();
        assert!(
            y.iter().zip(&expected).all(|(a, b)| (a - b).abs() < 1e-9),
            "{text:?}: {y:?} vs {expected:?}"
        );
    }
}

#[test]
fn a_marker_takes_the_style_of_its_own_paragraph() {
    let fonts = fonts();
    let mut n = node("ab\ncd", serde_json::json!({"list":"bullet"}), 400.);
    n.text_runs = vec![TextRun {
        start: 3,
        end: 5,
        color: Some("#ff0000".into()),
        ..TextRun::default()
    }]
    .into();
    let layout = fonts.node_layout(&n, None).unwrap();
    let last = layout.spans.last().unwrap();
    assert_eq!(last.color.as_deref(), Some("#ff0000"));
    assert!(
        !last.outline.commands.is_empty(),
        "the red span carries the marker of the second item"
    );
}

#[test]
fn vertical_text_on_a_path_or_right_to_left_keeps_its_layout_without_markers() {
    let fonts = fonts();
    let vertical = fonts
        .node_layout(
            &node(
                "ab\ncd",
                serde_json::json!({"list":"bullet","writingMode":"vertical"}),
                400.,
            ),
            None,
        )
        .unwrap();
    assert!(vertical.list_markers.is_empty());
    let rtl = fonts
        .node_layout(
            &node(
                "ab\ncd",
                serde_json::json!({"list":"bullet","direction":"rtl"}),
                400.,
            ),
            Some(400.),
        )
        .unwrap();
    assert_eq!(rtl.list_markers.len(), 2);
    assert!(
        rtl.list_markers.iter().all(|m| m.x
            > rtl
                .glyphs
                .iter()
                .map(|g| g.x + g.advance)
                .fold(0., f64::max)),
        "RTL list markers sit in the right gutter after the RTL text"
    );
}

#[test]
fn small_caps_fall_back_to_synthetic_uppercase_when_the_face_has_no_smcp() {
    let fonts = fonts();
    let plain = fonts
        .node_layout(&node("small", serde_json::json!({}), 400.), None)
        .unwrap();
    let upper = fonts
        .node_layout(&node("SMALL", serde_json::json!({}), 400.), None)
        .unwrap();
    let small = fonts
        .node_layout(
            &node("small", serde_json::json!({"textCase":"smallCaps"}), 400.),
            None,
        )
        .unwrap();
    let face = fonts.face("default", 400.).unwrap();
    let face = face.borrow_face();
    assert_eq!(plain.glyphs[0].id, face.glyph_index('s').unwrap().0);
    assert_eq!(small.glyphs[0].id, face.glyph_index('S').unwrap().0);
    // Synthetic small caps scale uppercase advances (not lowercase advances).
    assert!((small.glyphs[0].advance / upper.glyphs[0].advance - 0.8).abs() < 1e-6);
    assert!((small.width / upper.width - 0.8).abs() < 1e-6);
    // The authored lowercase string and line box stay untouched.
    assert_eq!(small.lines.len(), plain.lines.len());
    assert_eq!(small.lines[0].height, plain.lines[0].height);
}

#[test]
fn ending_truncation_cuts_a_single_overlong_unbreakable_line() {
    let fonts = fonts();
    let text = "A".repeat(60);
    let mut node = node(
        &text,
        serde_json::json!({
            "wrap": false, "truncation": "ending", "maxLines": 1, "fontId": "default", "lineHeight": 1.25
        }),
        80.,
    );
    node.height = 24.;
    let mut over = node.clone();
    let over_style = over.text_style.as_mut().unwrap();
    over_style.truncation.clear();
    over_style.max_lines = None;
    let plain = fonts.node_layout(&over, Some(80.)).unwrap();
    assert_eq!(
        plain.lines.len(),
        1,
        "an unbreakable word stays on one line"
    );
    assert!(
        plain.lines[0].width > 80.,
        "fixture overflows: {}",
        plain.lines[0].width
    );
    let layout = fonts.node_layout(&node, Some(80.)).unwrap();
    assert_eq!(layout.lines.len(), 1);
    assert!(
        layout.lines[0].width <= 82.,
        "kept width {}",
        layout.lines[0].width
    );
    assert!(layout.lines[0].end < text.encode_utf16().count());
    let ellipsis = fonts
        .face("default", 400.)
        .unwrap()
        .borrow_face()
        .glyph_index('…')
        .unwrap();
    assert_eq!(layout.glyphs.last().unwrap().id, ellipsis.0);
}

#[test]
fn list_options_apply_start_number_prefix_suffix_number_style_and_custom_bullet() {
    let fonts = fonts();
    let ordered = fonts
        .node_layout(
            &node(
                "A\nB",
                serde_json::json!({
                    "list": "ordered",
                    "listStart": 3,
                    "listPrefix": "[",
                    "listSuffix": "]",
                    "listNumberStyle": "alpha-upper",
                }),
                400.,
            ),
            None,
        )
        .unwrap();
    let ordered_markers: Vec<_> = ordered
        .list_markers
        .iter()
        .map(|m| m.text.as_str())
        .collect();
    assert_eq!(ordered_markers, ["[C]", "[D]"]);

    let paren_suffix = fonts
        .node_layout(
            &node(
                "First\nSecond",
                serde_json::json!({
                    "list": "ordered",
                    "listSuffix": ")",
                    "listNumberStyle": "decimal",
                }),
                400.,
            ),
            None,
        )
        .unwrap();
    assert_eq!(
        paren_suffix
            .list_markers
            .iter()
            .map(|m| m.text.as_str())
            .collect::<Vec<_>>(),
        ["1)", "2)"]
    );

    let wrapped_parens = fonts
        .node_layout(
            &node(
                "Alpha\nBeta\nGamma",
                serde_json::json!({
                    "list": "ordered",
                    "listPrefix": "(",
                    "listSuffix": ")",
                    "listNumberStyle": "decimal",
                }),
                400.,
            ),
            None,
        )
        .unwrap();
    assert_eq!(
        wrapped_parens
            .list_markers
            .iter()
            .map(|m| m.text.as_str())
            .collect::<Vec<_>>(),
        ["(1)", "(2)", "(3)"]
    );

    let level_bullets: Vec<String> = (0..5)
        .map(|level| {
            let layout = fonts
                .node_layout(
                    &node(
                        "Item",
                        serde_json::json!({
                            "list": "bullet",
                            "listLevel": level,
                        }),
                        400.,
                    ),
                    None,
                )
                .unwrap();
            layout.list_markers[0].text.clone()
        })
        .collect();
    assert_eq!(
        level_bullets,
        ["\u{2022}", "\u{25E6}", "\u{25AA}", "\u{25B8}", "\u{2013}"]
    );

    let bullet = fonts
        .node_layout(
            &node(
                "A\nB",
                serde_json::json!({
                    "list": "bullet",
                    "listBullet": "*",
                    "listPrefix": "<",
                    "listSuffix": ">",
                }),
                400.,
            ),
            None,
        )
        .unwrap();
    let bullet_markers: Vec<_> = bullet
        .list_markers
        .iter()
        .map(|m| m.text.as_str())
        .collect();
    assert_eq!(bullet_markers, ["<*>", "<*>"]);
}

#[test]
fn ordered_start_offset_and_explicit_restart_numbers_follow_paragraph_metadata() {
    let fonts = fonts();
    let mut n = node(
        "One\nTwo\nThree\nFour",
        serde_json::json!({"list":"ordered"}),
        400.,
    );
    n.text_runs = vec![
        TextRun {
            start: 0,
            end: 3,
            ..paragraph(TextParagraph {
                list: "ordered".into(),
                list_start_offset: Some(5),
                is_first_line_of_list: Some(true),
                ..TextParagraph::default()
            })
        },
        TextRun {
            start: 8,
            end: 13,
            ..paragraph(TextParagraph {
                list: "ordered".into(),
                list_start_offset: Some(1),
                is_first_line_of_list: Some(true),
                ..TextParagraph::default()
            })
        },
    ]
    .into();
    let layout = fonts.node_layout(&n, None).unwrap();
    let markers: Vec<_> = layout
        .list_markers
        .iter()
        .map(|m| m.text.as_str())
        .collect();
    assert_eq!(markers, ["5.", "6.", "1.", "2."]);
}

#[test]
fn checklist_draws_checked_and_unchecked_markers() {
    let fonts = fonts();
    let mut n = node("Todo\nDone", serde_json::json!({"list":"checklist"}), 400.);
    n.text_runs = vec![TextRun {
        start: 5,
        end: 9,
        ..paragraph(TextParagraph {
            list: "checklist".into(),
            checklist_checked: Some(true),
            ..TextParagraph::default()
        })
    }]
    .into();
    let layout = fonts.node_layout(&n, None).unwrap();
    let markers: Vec<_> = layout
        .list_markers
        .iter()
        .map(|m| m.text.as_str())
        .collect();
    assert_eq!(markers, ["\u{2610}", "\u{2611}"]);
}
