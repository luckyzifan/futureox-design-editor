use super::*;
use serde_json::json;

fn node(kind: &str, name: &str, extra: serde_json::Value) -> Node {
    let mut value = json!({
        "id": format!("{kind}-{name}"),
        "kind": kind,
        "name": name,
        "width": 0.,
        "height": 0.,
    });
    if let (Some(base), Some(add)) = (value.as_object_mut(), extra.as_object()) {
        for (k, v) in add {
            base.insert(k.clone(), v.clone());
        }
    }
    serde_json::from_value(value).expect("valid node")
}

fn doc_with_page(nodes: Vec<Node>) -> Document {
    let page = crate::scene::Page {
        id: "page".into(),
        name: "Page 1".into(),
        children: nodes.iter().map(|n| n.id.clone()).collect(),
        background: "#ffffff".into(),
        guides: Vec::new(),
        variable_modes: Default::default(),
    };
    serde_json::from_value(json!({
        "schemaVersion": 20,
        "id": "doc",
        "name": "Doc",
        "pages": [page],
        "nodes": nodes
            .iter()
            .map(|n| (n.id.clone(), serde_json::to_value(n).unwrap()))
            .collect::<serde_json::Map<String, serde_json::Value>>(),
    }))
    .expect("valid document")
}

#[test]
fn g6_formats_like_c_percent_g() {
    assert_eq!(g6(123.456_789), "123.457");
    assert_eq!(g6(0.000_001_234_567_89), "1.23457e-06");
    assert_eq!(g6(1_000_000.), "1e+06");
    assert_eq!(g6(1_234_567.), "1.23457e+06");
    assert_eq!(g6(0.5), "0.5");
    assert_eq!(g6(3.), "3");
    assert_eq!(g6(12.), "12");
    assert_eq!(g6(0.000_1), "0.0001");
    assert_eq!(g6(-2.5), "-2.5");
    assert_eq!(g6(0.), "0");
    assert_eq!(g6(f64::NAN), "0");
}

#[test]
fn g6_into_matches_original_formatter_across_random_bits() {
    fn reference(value: f64) -> String {
        if !value.is_finite() || value == 0. {
            return "0".into();
        }
        let sci = format!("{value:.5e}");
        let (mantissa, exponent) = sci.split_once('e').expect("scientific form");
        let exponent: i32 = exponent.parse().expect("exponent digits");
        let trim = |s: &str| -> String {
            let mut s = s.to_string();
            if s.contains('.') {
                while s.ends_with('0') {
                    s.pop();
                }
                if s.ends_with('.') {
                    s.pop();
                }
            }
            s
        };
        if (-4..6).contains(&exponent) {
            let precision = (5 - exponent).max(0) as usize;
            trim(&format!("{value:.precision$}"))
        } else {
            let sign = if exponent < 0 { '-' } else { '+' };
            format!("{}e{sign}{:02}", trim(mantissa), exponent.abs())
        }
    }
    let mut state = 0x9e37_79b9_u32;
    for _ in 0..200_000 {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let value = f64::from_bits((state as u64) << 32 | state as u64);
        let mut actual = String::new();
        g6_into(&mut actual, value);
        assert_eq!(actual, reference(value), "{value:?}");
    }
    for value in [
        0.,
        -0.,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NAN,
        1e-308,
        1e308,
        -9.999_995,
        999_999.5,
        1_000_000.,
        0.000_099_999_95,
        -0.000_1,
    ] {
        let mut actual = String::new();
        g6_into(&mut actual, value);
        assert_eq!(actual, reference(value), "{value:?}");
    }
}

#[test]
fn escapes_xml_specials() {
    assert_eq!(escape_xml("a<b>&\"c\""), "a&lt;b&gt;&amp;&quot;c&quot;");
}

#[test]
fn escape_xml_drops_xml10_illegal_controls_without_touching_legal_whitespace() {
    assert_eq!(
        escape_xml("Soft\u{b}Break\u{c}Title\u{0}\u{7}\u{1f}"),
        "Soft Break Title"
    );
    assert_eq!(escape_xml("tab\tline\nret\r"), "tab\tline\nret\r");
    assert_eq!(escape_xml("nonchar\u{fffe}\u{ffff}"), "nonchar");
}

#[test]
fn export_normalizes_illegal_xml10_controls_in_text_nodes() {
    let text = node(
        "text",
        "Controls",
        json!({
            "width": 100., "height": 20., "fontSize": 20.,
            "text": "A\u{0}B\u{b}C\u{c}D\u{7}E",
            "fills": [{"kind": "solid", "color": "#000000"}]
        }),
    );
    let svg = export_svg(&doc_with_page(vec![text]), "page").unwrap();
    assert!(
        !svg
            .chars()
            .any(|c| matches!(c as u32, 0..=8 | 0xb | 0xc | 0xe..=0x1f | 0xfffe | 0xffff)),
        "{svg}"
    );
    assert!(svg.contains("AB C DE"), "{svg}");
}

#[test]
fn exports_a_rectangle_with_reference_id_and_order() {
    let rect = node(
        "rectangle",
        "Card",
        json!({"width": 100., "height": 50., "fills": [{"kind": "solid", "color": "#ff0000"}]}),
    );
    let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
    // id scheme <kind>%d_<dataName>.
    assert!(svg.contains("id=\"rect0_Card\""), "{svg}");
    // Attribute order: geometry before fill; transform last when present.
    let element = svg.lines().find(|l| l.contains("rect0_Card")).unwrap();
    let d_at = element.find(" d=").unwrap();
    let fill_at = element.find("fill=").unwrap();
    assert!(d_at < fill_at);
    // %g coordinates: 100 and 50, never 100.0/50.0.
    assert!(
        element.contains("d=\"M 0 0 L 100 0 L 100 50 L 0 50 Z\""),
        "{element}"
    );
    assert!(svg.starts_with(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"100\" height=\"50\" viewBox=\"0 0 100 50\">"
    ));
}

#[test]
fn opacity_evenodd_and_transform_emit_in_order() {
    let rect = node(
        "rectangle",
        "Odd",
        json!({
            "width": 10., "height": 10., "opacity": 0.5,
            "transform": [1., 0., 0., 1., 5., 7.],
            "fills": [{"kind": "solid", "color": "#00ff0080"}]
        }),
    );
    let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
    let element = svg.lines().find(|l| l.contains("rect0")).unwrap();
    let opacity_at = element.find("opacity=").unwrap();
    let rule_at = element.find("fill-rule=").unwrap();
    let d_at = element.find(" d=").unwrap();
    let fill_at = element.find("fill=").unwrap();
    let fill_opacity_at = element.find("fill-opacity=").unwrap();
    let transform_at = element.rfind("transform=").unwrap();
    assert!(
        opacity_at < rule_at
            && rule_at < d_at
            && d_at < fill_at
            && fill_at < fill_opacity_at
            && fill_opacity_at < transform_at
    );
    // 0x80/255 alpha, six significant digits.
    assert!(element.contains("fill-opacity=\"0.501961\""), "{element}");
}

#[test]
fn nonzero_network_rule_omits_the_evenodd_attribute() {
    let rect = node(
        "rectangle",
        "NonZero",
        json!({
            "width": 10., "height": 10.,
            "network": {"vertices": [], "edges": [], "fillRule": "nonzero"},
            "fills": [{"kind": "solid", "color": "#ff0000"}]
        }),
    );
    let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
    assert!(!svg.contains("fill-rule"), "{svg}");
}

#[test]
fn linear_gradient_gets_a_def_and_url_reference() {
    let rect = node(
        "rectangle",
        "Grad",
        json!({
            "width": 40., "height": 40.,
            "fills": [{
                "kind": "linear", "color":"#000000", "angle": 90.,
                "stops": [
                    {"offset": 0., "color": "#ff0000"},
                    {"offset": 1., "color": "#0000ff"}
                ]
            }]
        }),
    );
    let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
    assert!(svg.contains("<linearGradient id=\"gradient0\""), "{svg}");
    assert!(svg.contains("fill=\"url(#gradient0)\""), "{svg}");
    assert!(
        svg.contains("x1=\"0.5\" y1=\"0\" x2=\"0.5\" y2=\"1\""),
        "{svg}"
    );
}

#[test]
fn linear_gradient_spread_method_is_exported_and_pad_stays_omitted() {
    let spread = |method: Option<&str>| {
        let mut fill = json!({
            "kind": "linear", "color": "#000000", "angle": 90.,
            "stops": [
                {"offset": 0., "color": "#ff0000"},
                {"offset": 1., "color": "#0000ff"}
            ]
        });
        if let Some(method) = method {
            fill["spreadMethod"] = json!(method);
        }
        node(
            "rectangle",
            "Grad",
            json!({"width": 40., "height": 40., "fills": [fill]}),
        )
    };
    for (method, expected) in [("repeat", "repeat"), ("reflect", "reflect")] {
        let mut doc = doc_with_page(vec![spread(Some(method))]);
        doc.schema_version = crate::scene::GRADIENT_SPREAD_SCHEMA;
        let svg = export_svg(&doc, "page").unwrap();
        assert!(
            svg.contains(&format!("spreadMethod=\"{expected}\"")),
            "{svg}"
        );
    }
    let svg = export_svg(&doc_with_page(vec![spread(None)]), "page").unwrap();
    assert!(!svg.contains("spreadMethod"), "{svg}");
}

#[test]
fn stroke_attributes_and_dash_follow_fill() {
    let line = node(
        "line",
        "Wire",
        json!({
            "width": 30., "height": 0.,
            "strokes": [{
                "paint": {"kind": "solid", "color": "#123456"},
                "width": 2.5, "cap": "butt", "join": "miter", "dash": "4 2"
            }]
        }),
    );
    let svg = export_svg(&doc_with_page(vec![line]), "page").unwrap();
    let element = svg.lines().find(|l| l.contains("line0")).unwrap();
    let fill_at = element.find("fill=\"none\"").unwrap();
    let stroke_at = element.find("stroke=").unwrap();
    assert!(fill_at < stroke_at);
    assert!(element.contains("stroke=\"#123456\""));
    assert!(element.contains("stroke-width=\"2.5\""));
    assert!(element.contains("stroke-linecap=\"butt\""));
    assert!(element.contains("stroke-linejoin=\"miter\""));
    assert!(element.contains("stroke-dasharray=\"4 2\""));
}

#[test]
fn text_is_absolute_without_text_anchor() {
    let text = node(
        "text",
        "Label",
        json!({
            "text": "Hello <world>", "fontSize": 16.,
            "transform": [1., 0., 0., 1., 8., 9.],
            "fills": [{"kind": "solid", "color": "#000000"}]
        }),
    );
    let svg = export_svg(&doc_with_page(vec![text]), "page").unwrap();
    let element = svg.lines().find(|l| l.contains("text0")).unwrap();
    assert!(element.contains("font-size=\"16\""));
    assert!(element.contains("x=\"8\" y=\"25\""));
    assert!(!element.contains("text-anchor"));
    assert!(element.contains(">Hello &lt;world&gt;</text>"));
}

#[test]
fn parent_opacity_wraps_children_once() {
    let child = node(
        "rectangle",
        "Child",
        json!({
            "width": 4., "height": 4.,
            "fills": [{"kind": "solid", "color": "#0000ff", "opacity": 0.5}]
        }),
    );
    let frame = node(
        "frame",
        "Root",
        json!({"width": 10., "height": 10., "opacity": 0.5, "children": [child.id]}),
    );
    let svg = export_svg(&doc_with_page(vec![frame, child]), "page").unwrap();
    assert!(svg.contains("<g opacity=\"0.5\">"), "{svg}");
    let frame_line = svg
        .lines()
        .find(|line| line.contains("frame0_Root"))
        .unwrap();
    assert!(!frame_line.contains("opacity="), "{frame_line}");
    let child_line = svg
        .lines()
        .find(|line| line.contains("rect1_Child"))
        .unwrap();
    assert!(child_line.contains("fill-opacity=\"0.5\""), "{child_line}");
    assert!(!child_line.contains(" opacity="), "{child_line}");
}

#[test]
fn children_render_after_parent_in_depth_first_order() {
    let child = node(
        "rectangle",
        "Child",
        json!({
            "width": 4., "height": 4.,
            "transform": [1., 0., 0., 1., 2., 2.],
            "fills": [{"kind": "solid", "color": "#0000ff"}]
        }),
    );
    let frame = node(
        "frame",
        "Root",
        json!({"width": 10., "height": 10., "children": [child.id]}),
    );
    let svg = export_svg(&doc_with_page(vec![frame, child]), "page").unwrap();
    let frame_at = svg.find("frame0_Root").unwrap();
    let child_at = svg.find("rect1_Child").unwrap();
    assert!(frame_at < child_at);
}

#[test]
fn compound_brush_keeps_every_layer_color() {
    let square = json!({
        "fillRule": "evenodd",
        "vertices": [{"id": "s0", "x": -3., "y": -3.}, {"id": "s1", "x": 3., "y": -3.},
            {"id": "s2", "x": 3., "y": 3.}, {"id": "s3", "x": -3., "y": 3.}],
        "edges": [
            {"id": "se0", "from": "s0", "to": "s1"}, {"id": "se1", "from": "s1", "to": "s2"},
            {"id": "se2", "from": "s2", "to": "s3"}, {"id": "se3", "from": "s3", "to": "s0"},
        ],
    });
    let diamond = json!({
        "fillRule": "evenodd",
        "vertices": [{"id": "d0", "x": 0., "y": -4.}, {"id": "d1", "x": 4., "y": 0.},
            {"id": "d2", "x": 0., "y": 4.}, {"id": "d3", "x": -4., "y": 0.}],
        "edges": [
            {"id": "de0", "from": "d0", "to": "d1"}, {"id": "de1", "from": "d1", "to": "d2"},
            {"id": "de2", "from": "d2", "to": "d3"}, {"id": "de3", "from": "d3", "to": "d0"},
        ],
    });
    let brush = node(
        "vector",
        "Compound",
        json!({
            "width": 100., "height": 10., "fills": [],
            "network": {
                "fillRule": "evenodd",
                "vertices": [{"id": "a", "x": 0., "y": 5.}, {"id": "b", "x": 100., "y": 5.}],
                "edges": [{"id": "ab", "from": "a", "to": "b"}],
            },
            "vectorBrush": {
                "source": square.clone(), "mode": "stretch", "width": 10.,
                "spacing": 4., "seed": 1, "rotation": 0., "rotationVariance": 0.,
                "scaleVariance": 0., "scatter": 0., "followTangent": true,
                "sourceBounds": [-4., -4., 4., 4.],
                "layers": [
                    {"source": square, "color": "#00ff00", "opacity": 1.},
                    {"source": diamond, "color": "#0000ff", "opacity": 0.5},
                ],
            },
        }),
    );
    let svg = export_svg(&doc_with_page(vec![brush]), "page").unwrap();
    assert!(svg.contains("#00ff00"), "{svg}");
    assert!(svg.contains("#0000ff"), "{svg}");
}

#[test]
fn unknown_page_errors_and_invisible_nodes_are_skipped() {
    let doc = doc_with_page(vec![]);
    assert!(export_svg(&doc, "nope").is_err());
    let hidden = node(
        "rectangle",
        "Ghost",
        json!({"width": 5., "height": 5., "visible": false}),
    );
    let svg = export_svg(&doc_with_page(vec![hidden]), "page").unwrap();
    assert!(!svg.contains("rect0"));
}

#[test]
fn image_fills_degrade_to_no_fill_without_failing() {
    let rect = node(
        "rectangle",
        "Pic",
        json!({
            "width": 10., "height": 10.,
            "fills": [{"kind": "image", "color":"#ffffff", "image": "data:image/png;base64,AAAA"}]
        }),
    );
    let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
    assert!(svg.contains("fill=\"none\""), "{svg}");
}

#[test]
fn issue_2638_gradient_paint_opacity_is_not_squared_in_stop_opacity() {
    let rect = node(
        "rectangle",
        "GradHalf",
        json!({
            "width": 100.,
            "height": 100.,
            "fills": [{
                "kind": "linear",
                "color": "#ff0000",
                "opacity": 0.5,
                "angle": 0.,
                "stops": [
                    { "offset": 0., "color": "#ff0000" },
                    { "offset": 1., "color": "#0000ff80" }
                ]
            }]
        }),
    );
    let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
    let rect_line = svg
        .lines()
        .find(|line| line.contains("rect0_GradHalf"))
        .unwrap();
    assert!(rect_line.contains("fill-opacity=\"0.5\""), "{rect_line}");
    // Opaque stop 0 must NOT emit stop-opacity="0.5" (which squared opacity to 0.25!).
    let stop0 = svg
        .lines()
        .find(|line| line.contains("offset=\"0\""))
        .unwrap();
    assert!(
        !stop0.contains("stop-opacity"),
        "stop 0 should not duplicate paint.opacity: {stop0}"
    );
    // Half-alpha stop 1 (#0000ff80, alpha = 128/255 ≈ 0.501961) keeps ONLY stop alpha, not ~0.251!
    let stop1 = svg
        .lines()
        .find(|line| line.contains("offset=\"1\""))
        .unwrap();
    assert!(
        stop1.contains("stop-opacity=\"0.501961\""),
        "stop 1 should carry only stop alpha (~0.501961), got: {stop1}"
    );
}

#[test]
fn text_does_not_double_translate_container_wraps_children_and_dash_is_escaped() {
    // Pure-translated text must not emit both x/y offset and matrix translation.
    let t_trans = node(
        "text",
        "Translated",
        json!({
            "text": "Hi", "fontSize": 16.,
            "transform": [1., 0., 0., 1., 12., 20.],
            "fills": [{"kind": "solid", "color": "#000000"}]
        }),
    );
    let t_rot = node(
        "text",
        "Rotated",
        json!({
            "text": "Rot", "fontSize": 16.,
            "transform": [0., 1., -1., 0., 30., 40.],
            "fills": [{"kind": "solid", "color": "#000000"}]
        }),
    );
    let svg_text = export_svg(&doc_with_page(vec![t_trans, t_rot]), "page").unwrap();
    let line_trans = svg_text.lines().find(|l| l.contains("Translated")).unwrap();
    assert!(line_trans.contains("x=\"12\" y=\"36\""), "{line_trans}");
    assert!(!line_trans.contains("transform="), "{line_trans}");
    let line_rot = svg_text.lines().find(|l| l.contains("Rotated")).unwrap();
    assert!(line_rot.contains("x=\"0\" y=\"16\""), "{line_rot}");
    assert!(
        line_rot.contains("transform=\"matrix(0 1 -1 0 30 40)\""),
        "{line_rot}"
    );

    // Transformed + clipped container wraps children in <g transform> + <g clip-path> without duplicating parent transform.
    let child = node(
        "rectangle",
        "Inner",
        json!({
            "width": 20., "height": 20.,
            "transform": [1., 0., 0., 1., 5., 6.],
            "fills": [{"kind": "solid", "color": "#00ff00"}]
        }),
    );
    let frame = node(
        "frame",
        "Host",
        json!({
            "width": 50., "height": 50., "clip": true,
            "transform": [1., 0., 0., 1., 100., 200.],
            "fills": [{"kind": "solid", "color": "#ffffff"}],
            "children": [child.id]
        }),
    );
    let mut container_doc = doc_with_page(vec![frame.clone(), child.clone()]);
    container_doc.pages[0].children = vec![frame.id.clone()];
    let svg_cont = export_svg(&container_doc, "page").unwrap();
    assert!(
        svg_cont.contains("<g transform=\"matrix(1 0 0 1 100 200)\">"),
        "{svg_cont}"
    );
    assert!(svg_cont.contains("<clipPath id=\"clip0\">"), "{svg_cont}");
    assert!(
        svg_cont.contains("<g clip-path=\"url(#clip0)\">"),
        "{svg_cont}"
    );
    let host_path = svg_cont
        .lines()
        .find(|l| l.contains("frame0_Host"))
        .unwrap();
    assert!(
        !host_path.contains("transform="),
        "parent path must not duplicate group transform: {host_path}"
    );

    // stroke.dash must be XML-escaped and gradient paint.opacity must not apply twice.
    let dashed_grad = node(
        "rectangle",
        "Esc",
        json!({
            "width": 40., "height": 40.,
            "fills": [{
                "kind": "linear", "color": "#000000", "opacity": 0.5, "angle": 0.,
                "stops": [{"offset": 0., "color": "#ff0000"}, {"offset": 1., "color": "#0000ff"}]
            }],
            "strokes": [{
                "paint": {"kind": "solid", "color": "#000000"},
                "width": 2., "dash": "4\"<&>2"
            }]
        }),
    );
    let svg_esc = export_svg(&doc_with_page(vec![dashed_grad]), "page").unwrap();
    assert!(
        svg_esc.contains("stroke-dasharray=\"4&quot;&lt;&amp;&gt;2\""),
        "{svg_esc}"
    );
    assert!(svg_esc.contains("fill-opacity=\"0.5\""), "{svg_esc}");
    assert!(
        !svg_esc.contains("stop-opacity=\"0.5\""),
        "paint.opacity must not double-apply on stops: {svg_esc}"
    );
}

#[test]
fn svg_export_supports_leading_trim_hanging_punctuation_and_hanging_list() {
    let mut fonts = crate::font::Fonts::new();
    fonts
        .load(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
            ))
            .unwrap(),
        )
        .unwrap();

    // Negative control: default style stays bit-for-bit identical.
    let plain = node(
        "text",
        "Plain",
        json!({
            "text": "“Hello”", "fontSize": 20., "width": 200., "height": 80.,
            "transform": [1., 0., 0., 1., 10., 10.],
            "fills": [{"kind": "solid", "color": "#000000"}]
        }),
    );
    let std_trim = node(
        "text",
        "Plain",
        json!({
            "text": "“Hello”", "fontSize": 20., "width": 200., "height": 80.,
            "transform": [1., 0., 0., 1., 10., 10.],
            "textStyle": {"leadingTrim": "standard", "hangingPunctuation": false, "hangingList": false},
            "fills": [{"kind": "solid", "color": "#000000"}]
        }),
    );
    assert_eq!(
        export_svg(&doc_with_page(vec![plain.clone()]), "page").unwrap(),
        export_svg(&doc_with_page(vec![std_trim]), "page").unwrap()
    );

    // leadingTrim: cap-height + hangingPunctuation shift baseline upward and opening quote left.
    let trimmed = node(
        "text",
        "Trimmed",
        json!({
            "text": "“Hello”", "fontSize": 20., "width": 200., "height": 80.,
            "transform": [1., 0., 0., 1., 10., 10.],
            "textStyle": {"leadingTrim": "cap-height", "hangingPunctuation": true},
            "fills": [{"kind": "solid", "color": "#000000"}]
        }),
    );
    let layout = fonts.node_layout(&trimmed, Some(200.)).unwrap();
    let svg_with_fonts =
        export_svg_with_fonts(&doc_with_page(vec![trimmed.clone()]), "page", Some(&fonts)).unwrap();
    let elem = svg_with_fonts
        .lines()
        .find(|l| l.contains("Trimmed"))
        .unwrap();
    let expected_x = format!("x=\"{}\"", g6(10. + layout.glyphs[0].x));
    let expected_y = format!("y=\"{}\"", g6(10. + layout.glyphs[0].y));
    assert!(elem.contains(&expected_x), "expected {expected_x} in {elem}");
    assert!(elem.contains(&expected_y), "expected {expected_y} in {elem}");
    assert!(layout.glyphs[0].x < 0.);

    // Fallback without Fonts also trims baseline Y from 30 (= 10+20) to 24.4 (= 10+20*0.72).
    let svg_no_fonts = export_svg(&doc_with_page(vec![trimmed]), "page").unwrap();
    let elem_no_fonts = svg_no_fonts
        .lines()
        .find(|l| l.contains("Trimmed"))
        .unwrap();
    assert!(elem_no_fonts.contains("y=\"24.4\""), "{elem_no_fonts}");

    // hangingList emits marker <tspan> at negative local X and body at x=0 (offset by tx=20).
    let list_node = node(
        "text",
        "List",
        json!({
            "text": "Item", "fontSize": 20., "width": 200., "height": 80.,
            "transform": [1., 0., 0., 1., 20., 10.],
            "textStyle": {"list": "bullet", "hangingList": true},
            "fills": [{"kind": "solid", "color": "#000000"}]
        }),
    );
    let list_layout = fonts.node_layout(&list_node, Some(200.)).unwrap();
    let list_svg =
        export_svg_with_fonts(&doc_with_page(vec![list_node]), "page", Some(&fonts)).unwrap();
    let list_line = list_svg.lines().find(|l| l.contains("List")).unwrap();
    let marker_x = format!("x=\"{}\"", g6(20. + list_layout.list_markers[0].x));
    assert!(
        list_layout.list_markers[0].x < 0.,
        "marker hangs negatively: {:?}",
        list_layout.list_markers
    );
    assert!(
        list_line.contains(&marker_x) && list_line.contains("x=\"20\""),
        "expected hung marker {marker_x} and flush body x=20 in {list_line}"
    );
}

#[test]
fn stroke_dash_offset_and_all_zero_pattern_normalization() {
    let line = |name: &str, dash: &str, offset: f64| {
        node(
            "line",
            name,
            json!({
                "width": 30., "height": 0.,
                "strokes": [{
                    "paint": {"kind": "solid", "color": "#123456"},
                    "width": 2.5, "cap": "butt", "join": "miter",
                    "dash": dash, "dashOffset": offset
                }]
            }),
        )
    };
    let svg = export_svg(&doc_with_page(vec![line("Dash", "8 4", -3.)]), "page").unwrap();
    let element = svg.lines().find(|l| l.contains("line0")).unwrap();
    assert!(element.contains("stroke-dasharray=\"8 4\""), "{element}");
    assert!(element.contains("stroke-dashoffset=\"-3\""), "{element}");
    for dash in ["0", "0 0", "0, 0"] {
        let svg = export_svg(&doc_with_page(vec![line("Zero", dash, 5.)]), "page").unwrap();
        assert!(!svg.contains("stroke-dasharray"), "{dash:?}: {svg}");
        assert!(!svg.contains("stroke-dashoffset"), "{dash:?}: {svg}");
    }
}

#[test]
fn outline_with_miter_limit_honors_authored_limit_above_100() {
    let contour = crate::path::Contour {
        points: vec![
            crate::math::Point::new(-0.05, 10.),
            crate::math::Point::new(0., 0.),
            crate::math::Point::new(0.05, 10.),
        ],
        closed: false,
    };
    let min_y = |limit: f64| {
        crate::stroke::outline_with_miter_limit(&[contour.clone()], 2., "butt", "miter", limit, 0.01)
            .unwrap()
            .into_iter()
            .flat_map(|c| c.points)
            .map(|p| p.y)
            .fold(f64::INFINITY, f64::min)
    };
    let capped = min_y(100.);
    let authored = min_y(500.);
    assert!(capped > -10., "limit 100 should bevel the sharp apex: {capped}");
    assert!(authored < -50., "limit 500 keeps the long miter tip: {authored}");
}

#[test]
fn functional_display_p3_and_srgb_colors_are_preserved_in_fills_strokes_text_and_gradients() {
    let rect = node(
        "rectangle",
        "P3Rect",
        json!({
            "width": 80., "height": 40.,
            "fills": [{"kind": "solid", "color": "color(display-p3 1 0.25 0 / 0.5)"}],
            "strokes": [{"paint": {"kind": "solid", "color": "color(srgb 0.2 0.4 0.8 / 0.75)"}, "width": 2.}]
        }),
    );
    let grad = node(
        "rectangle",
        "P3Grad",
        json!({
            "width": 60., "height": 30.,
            "transform": [1., 0., 0., 1., 100., 0.],
            "fills": [{
                "kind": "linear", "color": "#000000", "angle": 0.,
                "stops": [
                    {"offset": 0., "color": "color(display-p3 0 1 0)"},
                    {"offset": 1., "color": "color(srgb 0 0 1 / 0.5)"}
                ]
            }]
        }),
    );
    let label = node(
        "text",
        "P3Text",
        json!({
            "width": 120., "height": 24., "fontSize": 18.,
            "transform": [1., 0., 0., 1., 0., 60.],
            "text": "Wide Gamut",
            "fills": [{"kind": "solid", "color": "color(display-p3 0.9 0.1 0.2)"}]
        }),
    );
    let svg = export_svg(&doc_with_page(vec![rect, grad, label]), "page").unwrap();
    let rect_line = svg.lines().find(|l| l.contains("P3Rect")).unwrap();
    assert!(
        rect_line.contains("fill=\"color(display-p3 1 0.25 0)\""),
        "{rect_line}"
    );
    assert!(rect_line.contains("fill-opacity=\"0.5\""), "{rect_line}");
    assert!(
        rect_line.contains("stroke=\"color(srgb 0.2 0.4 0.8)\""),
        "{rect_line}"
    );
    assert!(rect_line.contains("stroke-opacity=\"0.75\""), "{rect_line}");
    assert!(
        svg.contains("stop-color=\"color(display-p3 0 1 0)\""),
        "{svg}"
    );
    assert!(
        svg.contains("stop-color=\"color(srgb 0 0 1)\" stop-opacity=\"0.5\""),
        "{svg}"
    );
    let text_line = svg.lines().find(|l| l.contains("P3Text")).unwrap();
    assert!(
        text_line.contains("fill=\"color(display-p3 0.9 0.1 0.2)\""),
        "{text_line}"
    );
    assert!(!text_line.contains("fill=\"#000000\""), "{text_line}");
}

#[test]
fn group_and_text_roots_produce_non_zero_viewbox() {
    let child = node(
        "rectangle",
        "Inside",
        json!({
            "width": 50., "height": 30.,
            "transform": [1., 0., 0., 1., 10., 20.],
            "fills": [{"kind": "solid", "color": "#336699"}]
        }),
    );
    let child_id = child.id.clone();
    let group = node(
        "group",
        "RootGroup",
        json!({
            "transform": [1., 0., 0., 1., 40., 60.],
            "children": [child_id]
        }),
    );
    let page = crate::scene::Page {
        id: "page".into(),
        name: "Page 1".into(),
        children: vec![group.id.clone()],
        background: "#ffffff".into(),
        guides: Vec::new(),
        variable_modes: Default::default(),
    };
    let group_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 20,
        "id": "doc-group",
        "name": "Doc Group",
        "pages": [page],
        "nodes": {
            group.id.clone(): serde_json::to_value(&group).unwrap(),
            child.id.clone(): serde_json::to_value(&child).unwrap(),
        }
    }))
    .unwrap();
    let group_svg = export_svg(&group_doc, "page").unwrap();
    assert!(
        group_svg.starts_with(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"50\" height=\"30\" viewBox=\"50 80 50 30\">"
        ),
        "{group_svg}"
    );

    let text = node(
        "text",
        "RootText",
        json!({
            "width": 120., "height": 28., "fontSize": 20.,
            "transform": [1., 0., 0., 1., 15., 25.],
            "text": "Headline",
            "fills": [{"kind": "solid", "color": "#111111"}]
        }),
    );
    let text_svg = export_svg(&doc_with_page(vec![text]), "page").unwrap();
    assert!(
        text_svg.starts_with(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"120\" height=\"28\" viewBox=\"15 25 120 28\">"
        ),
        "{text_svg}"
    );
}

#[test]
fn issue_6625_stroke_gradients_use_user_space_on_use_for_lines_and_individual_strokes() {
    let hline = node(
        "line",
        "HGradLine",
        json!({
            "width": 100., "height": 0.,
            "strokes": [{
                "paint": {
                    "kind": "linear", "color": "#ff0000", "angle": 0.,
                    "stops": [
                        {"offset": 0., "color": "#ff0000"},
                        {"offset": 1., "color": "#0000ff"}
                    ]
                },
                "width": 8.
            }]
        }),
    );
    let hsvg = export_svg(&doc_with_page(vec![hline]), "page").unwrap();
    assert!(
        hsvg.contains("gradientUnits=\"userSpaceOnUse\" gradientTransform=\"matrix(100 0 0 1 0 0)\""),
        "{hsvg}"
    );

    let vline = node(
        "line",
        "VRadialLine",
        json!({
            "width": 0., "height": 80.,
            "strokes": [{
                "paint": {
                    "kind": "radial", "color": "#ff0000",
                    "stops": [
                        {"offset": 0., "color": "#ff0000"},
                        {"offset": 1., "color": "#0000ff"}
                    ]
                },
                "width": 6.
            }]
        }),
    );
    let vsvg = export_svg(&doc_with_page(vec![vline]), "page").unwrap();
    assert!(
        vsvg.contains("<radialGradient id=\"gradient0\" cx=\"0.5\" cy=\"0.5\" r=\"0.5\" gradientUnits=\"userSpaceOnUse\" gradientTransform=\"matrix(1 0 0 80 0 0)\""),
        "{vsvg}"
    );

    let rect = node(
        "rectangle",
        "SideStrokeRect",
        json!({
            "width": 40., "height": 40.,
            "strokes": [{
                "paint": {
                    "kind": "linear", "color": "#ff0000", "angle": 0.,
                    "stops": [
                        {"offset": 0., "color": "#ff0000"},
                        {"offset": 1., "color": "#0000ff"}
                    ]
                },
                "width": 10.,
                "align": "outside",
                "sideWeights": [10., 10., 10., 10.]
            }]
        }),
    );
    let rsvg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
    assert!(
        rsvg.contains("gradientUnits=\"userSpaceOnUse\" gradientTransform=\"matrix(40 0 0 40 0 0)\""),
        "{rsvg}"
    );
}
