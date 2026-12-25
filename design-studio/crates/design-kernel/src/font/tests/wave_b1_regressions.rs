use super::super::*;

fn load_bundled(rel: &str) -> Fonts {
    let mut fonts = Fonts::new();
    let full = format!(
        "{}/../../../frontend/design-client/public/fonts/{rel}",
        env!("CARGO_MANIFEST_DIR")
    );
    fonts.load(&std::fs::read(&full).expect(&full)).unwrap();
    fonts
}

fn make_text(text: &str, font_size: f64, width: f64, height: f64, style: TextStyle) -> Node {
    let mut node: Node = serde_json::from_value(serde_json::json!({
        "id": "t",
        "kind": "text",
        "name": "t",
        "text": text,
        "fontSize": font_size,
        "width": width,
        "height": height
    }))
    .unwrap();
    node.text_style = Some(Box::new(style));
    node
}

fn ink_x_bounds(path: &crate::path::Path) -> (f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut observe = |p: crate::math::Point| {
        min_x = min_x.min(p.x);
        max_x = max_x.max(p.x);
    };
    for cmd in &path.commands {
        match *cmd {
            crate::path::Command::Move(p) | crate::path::Command::Line(p) => observe(p),
            crate::path::Command::Quad(a, b) => {
                observe(a);
                observe(b);
            }
            crate::path::Command::Cubic(a, b, c) => {
                observe(a);
                observe(b);
                observe(c);
            }
            _ => {}
        }
    }
    (min_x, max_x)
}

#[test]
fn issue_2654_synthetic_small_caps_uses_scaled_uppercase_advances_without_overlap() {
    let fonts = load_bundled("NotoSansSC.ttf");
    let sc_l = make_text(
        "l",
        100.,
        400.,
        150.,
        TextStyle {
            text_case: TextCase::SmallCaps,
            ..TextStyle::default()
        },
    );
    let layout_l = fonts.node_measure(&sc_l, None).unwrap();
    assert_eq!(layout_l.glyphs.len(), 1);
    let glyph_l = &layout_l.glyphs[0];
    let (_min_x, max_x) = ink_x_bounds(&fonts.node_path(&sc_l).unwrap());
    assert!(
        max_x <= glyph_l.advance + 1.5,
        "synthetic small-caps 'l' ink right ({max_x:.2}) must not overflow advance ({:.2})",
        glyph_l.advance
    );
    assert!(
        glyph_l.advance > 35.0,
        "synthetic small-caps 'l' must use 0.8x uppercase 'L' advance, got {:.2}",
        glyph_l.advance
    );

    let sc_illicit = make_text(
        "illicit",
        100.,
        800.,
        150.,
        TextStyle {
            text_case: TextCase::SmallCaps,
            ..TextStyle::default()
        },
    );
    let upper_80 = make_text("ILLICIT", 80., 800., 150., TextStyle::default());
    let w_sc = fonts.node_measure(&sc_illicit, None).unwrap().width;
    let w_upper = fonts.node_measure(&upper_80, None).unwrap().width;
    assert!(
        (w_sc - w_upper).abs() < 2.5,
        "100px smallCaps 'illicit' width ({w_sc:.2}) should match 80px 'ILLICIT' ({w_upper:.2})"
    );
}

#[test]
fn issue_2654_synthetic_small_caps_decomposes_ligatures_and_eszett() {
    for font_rel in ["lora/Lora-Variable.ttf", "dejavu/DejaVuSans.ttf"] {
        let fonts = load_bundled(font_rel);
        let sc = make_text(
            "difficult",
            48.,
            600.,
            100.,
            TextStyle {
                text_case: TextCase::SmallCaps,
                ..TextStyle::default()
            },
        );
        let upper = make_text("DIFFICULT", 38.4, 600., 100., TextStyle::default());
        let sc_layout = fonts.node_measure(&sc, None).unwrap();
        let up_layout = fonts.node_measure(&upper, None).unwrap();
        assert_eq!(
            sc_layout.glyphs.len(),
            9,
            "{font_rel}: 'difficult' small caps must decompose fi/ffi ligatures into 9 glyphs"
        );
        let sc_ids: Vec<u16> = sc_layout.glyphs.iter().map(|g| g.id).collect();
        let up_ids: Vec<u16> = up_layout.glyphs.iter().map(|g| g.id).collect();
        assert_eq!(
            sc_ids, up_ids,
            "{font_rel}: glyph IDs should match DIFFICULT"
        );
        assert!(
            sc_layout
                .glyphs
                .iter()
                .all(|g| (g.width_scale - 0.8).abs() < 1e-6),
            "{font_rel}: all lowercase letters should scale to 0.8x"
        );
    }

    let dejavu = load_bundled("dejavu/DejaVuSans.ttf");
    let sz = make_text(
        "Straße",
        48.,
        600.,
        100.,
        TextStyle {
            text_case: TextCase::SmallCaps,
            ..TextStyle::default()
        },
    );
    let sz_layout = dejavu.node_measure(&sz, None).unwrap();
    assert_eq!(
        sz_layout.glyphs.len(),
        7,
        "'Straße' should expand 'ß' into two small-cap 'S' glyphs (7 glyphs total)"
    );
    assert_eq!(sz_layout.glyphs[0].cluster, 0);
    assert_eq!(sz_layout.glyphs[4].cluster, 4);
    assert_eq!(sz_layout.glyphs[5].cluster, 4);
    assert_eq!(sz_layout.glyphs[6].cluster, 5);
}

#[test]
fn issue_2655_rtl_caret_and_hit_test_follow_visual_order_without_collapse() {
    let fonts = load_bundled("dejavu/DejaVuSans.ttf");
    let rtl = make_text(
        "שלום",
        20.,
        200.,
        40.,
        TextStyle {
            direction: "rtl".into(),
            align: "start".into(),
            ..TextStyle::default()
        },
    );
    let xs: Vec<f64> = (0..=4)
        .map(|o| fonts.caret_at(&rtl, o).unwrap().x)
        .collect();
    assert!(
        (xs[0] - 200.0).abs() < 1.0,
        "logical offset 0 must sit at visual right edge (~200), got {:.2}",
        xs[0]
    );
    for i in 0..4 {
        assert!(
            xs[i] > xs[i + 1] + 1.0,
            "RTL caret x must strictly decrease leftwards: {xs:?}"
        );
    }
    assert_eq!(fonts.hit_caret(&rtl, 199.0, 10.0).unwrap(), 0);
    assert_eq!(fonts.hit_caret(&rtl, xs[4] - 5.0, 10.0).unwrap(), 4);
    for o in 0..=4 {
        let c = fonts.caret_at(&rtl, o).unwrap();
        assert_eq!(
            fonts.hit_caret(&rtl, c.x, c.y + c.height * 0.5).unwrap(),
            o,
            "RTL caret offset {o} must round-trip through hit_caret"
        );
    }

    // Mixed bidi caret offsets remain valid and round-trippable without panic.
    let mixed = make_text(
        "abc שלום",
        20.,
        200.,
        40.,
        TextStyle {
            direction: "auto".into(),
            ..TextStyle::default()
        },
    );
    for o in 0..=mixed.text.encode_utf16().count() {
        let c = fonts.caret_at(&mixed, o).unwrap();
        assert!(c.x.is_finite() && c.x >= 0.0 && c.x <= 205.0);
    }
}

#[test]
fn issue_2655_auto_direction_wrapped_rtl_keeps_rtl_across_all_lines() {
    let fonts = load_bundled("dejavu/DejaVuSans.ttf");
    let arabic = make_text(
        "مرحبا بكم في Figma العربية هنا",
        20.,
        140.,
        200.,
        TextStyle {
            wrap: true,
            direction: "auto".into(),
            align: "start".into(),
            ..TextStyle::default()
        },
    );
    let layout = fonts.node_measure(&arabic, Some(140.)).unwrap();
    assert!(
        layout.lines.len() >= 2,
        "expected wrapped lines, got {}",
        layout.lines.len()
    );
    for (idx, line) in layout.lines.iter().enumerate() {
        let line_glyphs: Vec<&Glyph> = layout
            .glyphs
            .iter()
            .filter(|g| g.cluster >= line.start && g.cluster < line.end)
            .collect();
        assert!(!line_glyphs.is_empty());
        let right_edge = line_glyphs
            .iter()
            .map(|g| g.x + g.advance)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(
            (right_edge - 140.0).abs() < 3.0,
            "wrapped auto-RTL line {idx} must stay right-aligned near 140, got right_edge={right_edge:.2}"
        );
    }
}

#[test]
fn issue_2655_rtl_ending_truncation_keeps_logical_start_with_left_ellipsis() {
    let fonts = load_bundled("dejavu/DejaVuSans.ttf");
    let rtl = make_text(
        "مرحبا بكم في عالم التصميم الجميل",
        20.,
        160.,
        40.,
        TextStyle {
            wrap: true,
            direction: "rtl".into(),
            align: "start".into(),
            truncation: "ending".into(),
            max_lines: Some(1),
            ..TextStyle::default()
        },
    );
    let layout = fonts.node_measure(&rtl, Some(160.)).unwrap();
    assert_eq!(layout.lines.len(), 1);
    assert!(
        layout.glyphs.iter().any(|g| g.cluster == 0),
        "RTL ending truncation must preserve logical start (cluster 0)"
    );
    let max_kept_cluster = layout
        .glyphs
        .iter()
        .filter(|g| g.cluster < rtl.text.encode_utf16().count())
        .map(|g| g.cluster)
        .max()
        .unwrap();
    assert!(
        max_kept_cluster < rtl.text.encode_utf16().count() - 5,
        "RTL ending truncation must drop logical tail, max_kept_cluster={max_kept_cluster}"
    );
    // The ellipsis sits visually to the LEFT of the kept RTL text.
    let ellipsis_cluster = layout.glyphs.iter().map(|g| g.cluster).max().unwrap();
    let ellipsis_max_x = layout
        .glyphs
        .iter()
        .filter(|g| g.cluster == ellipsis_cluster)
        .map(|g| g.x + g.advance)
        .fold(f64::NEG_INFINITY, f64::max);
    let kept_min_x = layout
        .glyphs
        .iter()
        .filter(|g| g.cluster < ellipsis_cluster)
        .map(|g| g.x)
        .fold(f64::INFINITY, f64::min);
    assert!(
        ellipsis_max_x <= kept_min_x + 1.0,
        "RTL ellipsis ({ellipsis_max_x:.2}) must sit on visual left of kept glyphs ({kept_min_x:.2})"
    );
}

#[test]
fn issue_2655_rtl_first_line_indent_and_list_markers_stay_inside_box() {
    let fonts = load_bundled("dejavu/DejaVuSans.ttf");
    let indented = make_text(
        "שלום",
        20.,
        200.,
        40.,
        TextStyle {
            direction: "rtl".into(),
            align: "start".into(),
            paragraph_indent: 30.,
            ..TextStyle::default()
        },
    );
    let layout = fonts.node_measure(&indented, Some(200.)).unwrap();
    let max_x = layout
        .glyphs
        .iter()
        .map(|g| g.x + g.advance)
        .fold(f64::NEG_INFINITY, f64::max);
    assert!(
        max_x <= 170.5,
        "RTL paragraphIndent=30 in 200px box must indent inward to <=170, got {max_x:.2}"
    );

    let list = make_text(
        "שלום\nעולם",
        20.,
        200.,
        100.,
        TextStyle {
            direction: "rtl".into(),
            align: "start".into(),
            list: "bullet".into(),
            ..TextStyle::default()
        },
    );
    let list_layout = fonts.node_measure(&list, Some(200.)).unwrap();
    assert_eq!(
        list_layout.list_markers.len(),
        2,
        "RTL list must render markers for both items"
    );
    let line0_max_x = list_layout
        .glyphs
        .iter()
        .filter(|g| g.cluster < list_layout.lines[0].end)
        .map(|g| g.x + g.advance)
        .fold(f64::NEG_INFINITY, f64::max);
    assert!(
        list_layout.list_markers[0].x >= line0_max_x - 1.0,
        "RTL list marker ({:.2}) must sit in right gutter past text ({line0_max_x:.2})",
        list_layout.list_markers[0].x
    );
}

#[test]
fn issue_2655_cjk_justify_and_hanging_trailing_spaces() {
    let noto = load_bundled("NotoSansSC.ttf");
    let cjk = make_text(
        "今天天气真不错我们一起去公园散步吧",
        20.,
        155.,
        200.,
        TextStyle {
            wrap: true,
            align: "justify".into(),
            ..TextStyle::default()
        },
    );
    let cjk_layout = noto.node_measure(&cjk, Some(155.)).unwrap();
    assert!(cjk_layout.lines.len() >= 2);
    let line0 = &cjk_layout.lines[0];
    let cjk_right = cjk_layout
        .glyphs
        .iter()
        .filter(|g| g.cluster >= line0.start && g.cluster < line0.end)
        .map(|g| g.x + g.advance)
        .fold(f64::NEG_INFINITY, f64::max);
    assert!(
        (cjk_right - 155.0).abs() < 2.0,
        "CJK justify line 0 must stretch to 155px, got {cjk_right:.2}"
    );

    let dejavu = load_bundled("dejavu/DejaVuSans.ttf");
    let latin_just = make_text(
        "one two three four five",
        18.,
        145.,
        200.,
        TextStyle {
            wrap: true,
            align: "justify".into(),
            ..TextStyle::default()
        },
    );
    let j_layout = dejavu.node_measure(&latin_just, Some(145.)).unwrap();
    let j0 = &j_layout.lines[0];
    let j_visible_right = j_layout
        .glyphs
        .iter()
        .filter(|g| {
            g.cluster >= j0.start
                && g.cluster < j0.end
                && latin_just.text.as_bytes().get(g.cluster) != Some(&b' ')
        })
        .map(|g| g.x + g.advance)
        .fold(f64::NEG_INFINITY, f64::max);
    assert!(
        (j_visible_right - 145.0).abs() < 1.0,
        "Latin justify visible last glyph must hit 145.0 despite trailing space, got {j_visible_right:.2}"
    );

    let center = make_text(
        "Hello World",
        20.,
        85.,
        120.,
        TextStyle {
            wrap: true,
            align: "center".into(),
            ..TextStyle::default()
        },
    );
    let c_layout = dejavu.node_measure(&center, Some(85.)).unwrap();
    assert_eq!(c_layout.lines.len(), 2);
    let c0 = &c_layout.lines[0];
    let visible_c0: Vec<&Glyph> = c_layout
        .glyphs
        .iter()
        .filter(|g| {
            g.cluster >= c0.start
                && g.cluster < c0.end
                && center.text.as_bytes().get(g.cluster) != Some(&b' ')
        })
        .collect();
    let left_margin = visible_c0.first().unwrap().x;
    let right_margin = 85.0 - (visible_c0.last().unwrap().x + visible_c0.last().unwrap().advance);
    assert!(
        (left_margin - right_margin).abs() < 1.0,
        "centered wrapped line must have symmetric margins without hanging space bias ({left_margin:.2} vs {right_margin:.2})"
    );
}

#[test]
fn issue_2655_vertical_wrap_uses_height_and_centers_upright_cjk() {
    let noto = load_bundled("NotoSansSC.ttf");
    let tall = make_text(
        "中文竖排测试文字",
        20.,
        40.,
        300.,
        TextStyle {
            wrap: true,
            writing_mode: "vertical".into(),
            ..TextStyle::default()
        },
    );
    let tall_layout = noto.node_measure(&tall, node_wrap_limit(&tall)).unwrap();
    assert_eq!(
        tall_layout.lines.len(),
        1,
        "40x300 vertical box fits 8x20px chars in 1 column, got {} columns",
        tall_layout.lines.len()
    );
    assert!(
        tall_layout.width <= 24.0 && tall_layout.height >= 150.0,
        "expected single vertical column ~20x160, got {:.1}x{:.1}",
        tall_layout.width,
        tall_layout.height
    );
    for g in &tall_layout.glyphs {
        assert!(
            g.x >= -0.5 && g.x + g.advance <= tall_layout.width + 1.0,
            "upright CJK glyph x={:.2}..{:.2} must stay within column width {:.2}",
            g.x,
            g.x + g.advance,
            tall_layout.width
        );
    }

    let short = make_text(
        "中文竖排测试文字",
        20.,
        200.,
        85.,
        TextStyle {
            wrap: true,
            writing_mode: "vertical".into(),
            ..TextStyle::default()
        },
    );
    let short_layout = noto.node_measure(&short, node_wrap_limit(&short)).unwrap();
    assert_eq!(
        short_layout.lines.len(),
        2,
        "height=85px must wrap 8x20px vertical chars into 2 columns, got {}",
        short_layout.lines.len()
    );
}

#[test]
fn issue_2657_variable_font_auto_opsz_and_no_double_slant() {
    let dmsans = load_bundled("dmsans/DMSans-Variable.ttf");
    let auto_opsz = make_text("Typography Heading", 72., 1200., 120., TextStyle::default());
    let explicit_40 = make_text(
        "Typography Heading",
        72.,
        1200.,
        120.,
        TextStyle {
            variations: vec![TextVariation {
                tag: "opsz".into(),
                value: 40.,
            }],
            ..TextStyle::default()
        },
    );
    let explicit_9 = make_text(
        "Typography Heading",
        72.,
        1200.,
        120.,
        TextStyle {
            variations: vec![TextVariation {
                tag: "opsz".into(),
                value: 9.,
            }],
            ..TextStyle::default()
        },
    );
    let w_auto = dmsans.node_measure(&auto_opsz, None).unwrap().width;
    let w_40 = dmsans.node_measure(&explicit_40, None).unwrap().width;
    let w_9 = dmsans.node_measure(&explicit_9, None).unwrap().width;
    assert!(
        (w_auto - w_40).abs() < 0.5,
        "72px DM Sans auto-opsz width ({w_auto:.2}) must match explicit opsz=40 ({w_40:.2})"
    );
    assert!(
        w_9 - w_auto > 10.0,
        "auto-opsz ({w_auto:.2}) must differ from opsz=9 minimum ({w_9:.2})"
    );

    // Inter variable slnt=-10 + run.italic=true must NOT double-slant with synthetic 0.2 shear.
    let inter = load_bundled("inter/v3.19/Inter.ttf");
    let slnt_only = make_text(
        "H",
        100.,
        200.,
        150.,
        TextStyle {
            variations: vec![TextVariation {
                tag: "slnt".into(),
                value: -10.,
            }],
            ..TextStyle::default()
        },
    );
    let mut slnt_and_italic = slnt_only.clone();
    slnt_and_italic.text_runs = vec![TextRun {
        start: 0,
        end: 1,
        italic: Some(true),
        ..TextRun::default()
    }]
    .into();
    let (a0, a1) = ink_x_bounds(&inter.node_path(&slnt_only).unwrap());
    let (b0, b1) = ink_x_bounds(&inter.node_path(&slnt_and_italic).unwrap());
    assert!(
        ((a1 - a0) - (b1 - b0)).abs() < 0.5,
        "slnt=-10 + italic ({:.2}) must not double-slant past slnt=-10 alone ({:.2})",
        b1 - b0,
        a1 - a0
    );
}

#[test]
fn issue_2657_run_features_empty_overrides_layer_tnum() {
    let inter = load_bundled("inter/v3.19/Inter.ttf");
    let mut node = make_text(
        "11111 11111",
        40.,
        600.,
        80.,
        TextStyle {
            features: vec!["tnum".into()],
            ..TextStyle::default()
        },
    );
    node.text_runs = vec![TextRun {
        start: 6,
        end: 11,
        features: Some(vec![]),
        ..TextRun::default()
    }]
    .into();
    let layout = inter.node_measure(&node, None).unwrap();
    let tabular_adv: f64 = layout
        .glyphs
        .iter()
        .filter(|g| g.cluster < 5)
        .map(|g| g.advance)
        .sum();
    let cleared_adv: f64 = layout
        .glyphs
        .iter()
        .filter(|g| g.cluster >= 6)
        .map(|g| g.advance)
        .sum();
    assert!(
        cleared_adv + 5.0 < tabular_adv,
        "run.features=[] must clear layer tnum and restore proportional '1' width ({cleared_adv:.2} vs tabular {tabular_adv:.2})"
    );
}
