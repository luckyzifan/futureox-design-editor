use super::super::caret_and_truncation::{
    ending_truncation_keeps_cluster, first_glyph_index_by_cluster, line_ranges_are_ordered,
};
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

fn dejavu() -> Fonts {
    let mut fonts = Fonts::new();
    fonts
        .load(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fonts/dejavu/DejaVuSans.ttf"
            ))
            .unwrap(),
        )
        .unwrap();
    fonts
}

fn node(text: &str, font_size: f64, style: serde_json::Value, width: f64, height: f64) -> Node {
    serde_json::from_value(serde_json::json!({
        "id": "t", "kind": "text", "text": text, "fontSize": font_size,
        "width": width, "height": height, "textStyle": style,
        "fills": [{"kind": "solid", "color": "#111111"}]
    }))
    .unwrap()
}

fn ending_style(max_lines: u32) -> serde_json::Value {
    serde_json::json!({
        "wrap": true, "truncation": "ending", "maxLines": max_lines,
        "fontId": "default", "lineHeight": 1.25
    })
}

/// FNV-1a over the serialized public layout (`lines` and `glyphs`). The
/// constants below were captured from the baseline commit `edafa9229` before
/// the indexed lookups were introduced.
fn layout_digest(layout: &TextLayout) -> u64 {
    let text = serde_json::to_string(&serde_json::json!({
        "lines": &layout.lines,
        "glyphs": &layout.glyphs,
    }))
    .unwrap();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn line(start: usize, end: usize) -> TextLine {
    TextLine {
        start,
        end,
        width: 0.,
        y: 0.,
        height: 0.,
        inline_start: None,
        baseline_offset: None,
    }
}

#[test]
fn ending_truncation_line_lookup_matches_linear_scan_at_half_open_boundaries() {
    let ordered = [
        line(0, 2),
        line(2, 5),
        line(5, 5),
        line(5, 9),
        line(11, 13),
        line(13, 15),
    ];
    assert!(line_ranges_are_ordered(&ordered));
    for cluster in 0..=16 {
        let old = ordered
            .iter()
            .any(|line| line.start <= cluster && cluster < line.end);
        assert_eq!(
            ending_truncation_keeps_cluster(&ordered, true, cluster),
            old,
            "indexed lookup for cluster {cluster}"
        );
        assert_eq!(
            ending_truncation_keeps_cluster(&ordered, false, cluster),
            old,
            "fallback lookup for cluster {cluster}"
        );
    }
    // `start` is inside and `end` is outside. Two abutting lines keep a glyph
    // at the shared boundary through the later line, a gap does not.
    let abutting = [line(0, 2), line(2, 5)];
    assert!(ending_truncation_keeps_cluster(&abutting, true, 0));
    assert!(ending_truncation_keeps_cluster(&abutting, true, 2));
    assert!(!ending_truncation_keeps_cluster(&abutting, true, 5));
    let gap = [line(0, 2), line(4, 6)];
    assert!(!ending_truncation_keeps_cluster(&gap, true, 2));
    assert!(!ending_truncation_keeps_cluster(&gap, true, 3));
    assert!(ending_truncation_keeps_cluster(&gap, true, 4));
    assert!(!ending_truncation_keeps_cluster(&gap, true, 6));

    // Layout currently guarantees ordered endpoints. If a future layout does
    // not, the retained linear scan must still be the old `any` predicate.
    let unordered = [line(0, 10), line(4, 6), line(8, 12), line(1, 3)];
    assert!(!line_ranges_are_ordered(&unordered));
    for cluster in 0..=12 {
        let old = unordered
            .iter()
            .any(|line| line.start <= cluster && cluster < line.end);
        assert_eq!(
            ending_truncation_keeps_cluster(&unordered, false, cluster),
            old,
            "fallback lookup for cluster {cluster}"
        );
    }
    assert!(!line_ranges_are_ordered(&[line(0, 8), line(2, 4)]));
}

fn fake_glyph(cluster: usize, byte: usize) -> Glyph {
    Glyph {
        path_transform: None,
        id: 0,
        font_id: String::new(),
        size: 12.,
        weight: 400.,
        cluster,
        cluster_end: cluster + 1,
        x: 0.,
        y: 0.,
        advance: 1.,
        rtl: false,
        byte,
        width_scale: 1.,
        height_scale: 1.,
        ink_offset: crate::math::Point::default(),
        wrap_advance: 1.,
        vars: Vec::new(),
        skip_ink: false,
        unsafe_to_break: false,
    }
}

fn legacy_tail_trim(glyphs: &[Glyph], text: &str, mut keep_glyphs: usize) -> usize {
    while keep_glyphs > 0 {
        let cluster = glyphs[keep_glyphs - 1].cluster;
        let start = glyphs[..keep_glyphs]
            .iter()
            .position(|glyph| glyph.cluster == cluster)
            .unwrap_or(0);
        let whitespace = glyphs[start..keep_glyphs].iter().all(|glyph| {
            text.get(glyph.byte..)
                .is_some_and(|rest| rest.starts_with(' ') || rest.starts_with('\t'))
        });
        if !whitespace {
            break;
        }
        keep_glyphs = start;
    }
    keep_glyphs
}

fn indexed_tail_trim(glyphs: &[Glyph], text: &str, mut keep_glyphs: usize) -> usize {
    let first_glyph_index = first_glyph_index_by_cluster(glyphs);
    while keep_glyphs > 0 {
        let cluster = glyphs[keep_glyphs - 1].cluster;
        let start = first_glyph_index.get(&cluster).copied().unwrap_or(0);
        let whitespace = glyphs[start..keep_glyphs].iter().all(|glyph| {
            text.get(glyph.byte..)
                .is_some_and(|rest| rest.starts_with(' ') || rest.starts_with('\t'))
        });
        if !whitespace {
            break;
        }
        keep_glyphs = start;
    }
    keep_glyphs
}

#[test]
fn ending_truncation_tail_trim_uses_forward_first_cluster_occurrence() {
    // Mixed-bidi visual ordering can repeat a cluster non-contiguously. This
    // sequence is intentionally not monotonic and duplicates cluster 4.
    let text = "x     ";
    let glyphs: Vec<Glyph> = [(4, 0), (4, 1), (1, 2), (4, 3), (2, 4), (2, 5)]
        .into_iter()
        .map(|(cluster, byte)| fake_glyph(cluster, byte))
        .collect();
    let first = first_glyph_index_by_cluster(&glyphs);
    assert_eq!(first.get(&4), Some(&0));
    assert_eq!(first.get(&1), Some(&2));
    assert_eq!(first.get(&2), Some(&4));
    for keep in 0..=glyphs.len() {
        assert_eq!(
            indexed_tail_trim(&glyphs, text, keep),
            legacy_tail_trim(&glyphs, text, keep),
            "prefix ending at glyph {keep}"
        );
    }
    // The last whitespace cluster 2 is removed (6 -> 4). The next lookup for
    // cluster 4 returns its forward first index 0, whose slice includes the
    // non-whitespace glyph there, so trimming stops at 4 (a contiguous-run
    // cursor would have stopped at 2).
    assert_eq!(indexed_tail_trim(&glyphs, text, glyphs.len()), 4);

    let empty: [Glyph; 0] = [];
    assert_eq!(indexed_tail_trim(&empty, "", 0), 0);
    assert_eq!(legacy_tail_trim(&empty, "", 0), 0);
}

#[test]
fn ending_truncation_multiline_output_matches_baseline_and_line_boundaries() {
    let fonts = fonts();
    let text = "Parity text Esc QA sample alpha beta gamma delta epsilon zeta eta theta";
    let style = serde_json::json!({
        "wrap": true, "truncation": "ending", "maxLines": 2,
        "fontId": "default", "lineHeight": 1.25,
        "lineBoxBaseline": "figma-pixel-leading"
    });
    let truncated_node = node(text, 12., style.clone(), 55., 100.);
    let layout = fonts.node_layout(&truncated_node, Some(55.)).unwrap();
    let measured = fonts.node_measure(&truncated_node, Some(55.)).unwrap();

    assert_eq!(layout.lines.len(), 2);
    assert_eq!(layout.glyphs.len(), 16);
    assert_eq!(layout_digest(&layout), 0x0019_4393_8a88_88d6);
    assert_eq!(layout_digest(&measured), 0x0019_4393_8a88_88d6);

    let mut plain_style = style.clone();
    plain_style["truncation"] = serde_json::json!("");
    plain_style.as_object_mut().unwrap().remove("maxLines");
    let plain = fonts
        .node_layout(&node(text, 12., plain_style, 55., 100.), Some(55.))
        .unwrap();
    assert_eq!(plain.lines.len(), 11);
    assert_eq!(layout.lines[0].start, plain.lines[0].start);
    assert_eq!(layout.lines[0].end, plain.lines[0].end);
    assert_eq!(layout.lines[0].width, plain.lines[0].width);
    assert_eq!(layout.lines[0].y, plain.lines[0].y);
    assert_eq!(layout.lines[0].height, plain.lines[0].height);
    assert_eq!(layout.lines[1].start, plain.lines[1].start);
    assert_eq!(layout.lines[1].start, layout.lines[0].end);
    assert_eq!(layout.lines[1].end, 15);
    assert!(layout.lines[1].end < text.encode_utf16().count());
    // Ending truncation fills past the greedy line width even though the
    // hanging space after the last kept cluster is dropped.
    assert!(layout.lines[1].width > plain.lines[1].width);
    assert_eq!(
        layout
            .glyphs
            .iter()
            .map(|glyph| (glyph.cluster, glyph.cluster_end))
            .collect::<Vec<_>>(),
        [
            (0, 1),
            (1, 2),
            (2, 3),
            (3, 4),
            (4, 5),
            (5, 6),
            (6, 7),
            (7, 8),
            (8, 9),
            (9, 10),
            (10, 11),
            (11, 12),
            (12, 13),
            (13, 14),
            (14, 15),
            (14, 15),
        ]
    );
    // Every kept glyph is covered by a visible half-open line range. Clusters
    // equal to the earlier line's end belong to the next line; the final kept
    // line's end itself has no glyph.
    for glyph in &layout.glyphs {
        assert!(
            layout
                .lines
                .iter()
                .any(|line| line.start <= glyph.cluster && glyph.cluster < line.end),
            "cluster {} is outside the visible lines",
            glyph.cluster
        );
    }
    assert!(
        layout
            .glyphs
            .iter()
            .any(|glyph| glyph.cluster == layout.lines[1].start)
    );
    assert!(
        layout
            .glyphs
            .iter()
            .any(|glyph| glyph.cluster == layout.lines[0].end)
    );
    assert!(
        !layout
            .glyphs
            .iter()
            .any(|glyph| glyph.cluster == layout.lines[1].end)
    );
    let ellipsis = fonts
        .face("default", 400.)
        .unwrap()
        .borrow_face()
        .glyph_index('…')
        .unwrap()
        .0;
    assert_eq!(layout.glyphs.last().unwrap().id, ellipsis);
    assert_eq!(truncated_node.text, text);
}

#[test]
fn ending_truncation_single_line_overflow_output_matches_baseline() {
    let fonts = fonts();
    let text = "A".repeat(60);
    let style = serde_json::json!({
        "wrap": false, "truncation": "ending", "maxLines": 1,
        "fontId": "default", "lineHeight": 1.25
    });
    let node = node(&text, 12., style, 80., 24.);
    let layout = fonts.node_layout(&node, Some(80.)).unwrap();
    assert_eq!(layout.lines.len(), 1);
    assert_eq!(layout.glyphs.len(), 9);
    assert_eq!(layout.lines[0].start, 0);
    assert_eq!(layout.lines[0].end, 8);
    assert!(layout.lines[0].end < text.encode_utf16().count());
    assert!(layout.lines[0].width <= 82.);
    assert!(
        layout
            .glyphs
            .iter()
            .all(|glyph| glyph.cluster < layout.lines[0].end)
    );
    assert_eq!(layout_digest(&layout), 0xdd7c_0740_1067_67ec);
    let ellipsis = fonts
        .face("default", 400.)
        .unwrap()
        .borrow_face()
        .glyph_index('…')
        .unwrap()
        .0;
    assert_eq!(layout.glyphs.last().unwrap().id, ellipsis);
    assert_eq!(node.text, text);
}

#[test]
fn ending_truncation_trims_trailing_space_and_tab_clusters() {
    let fonts = fonts();
    for text in [
        "Hello world   \nNext hidden words",
        "Hello world \t \nNext hidden words",
    ] {
        let node = node(text, 12., ending_style(1), 300., 60.);
        let layout = fonts.node_layout(&node, Some(300.)).unwrap();
        assert_eq!(layout.lines.len(), 1);
        assert_eq!((layout.lines[0].start, layout.lines[0].end), (0, 11));
        assert_eq!(layout.glyphs.len(), 12);
        assert!(
            !layout
                .glyphs
                .iter()
                .any(|glyph| glyph.cluster >= layout.lines[0].end)
        );
        assert_eq!(
            layout
                .glyphs
                .iter()
                .map(|glyph| glyph.cluster)
                .collect::<Vec<_>>(),
            [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10]
        );
        assert_eq!(layout_digest(&layout), 0xdb28_99c0_d802_86a2);
    }
}

#[test]
fn ending_truncation_rtl_and_empty_inputs_keep_baseline_output() {
    let fonts = fonts();
    let rtl_fonts = dejavu();
    let text = "مرحبا بكم في عالم التصميم الجميل";
    let rtl = node(
        text,
        20.,
        serde_json::json!({
            "wrap": true, "direction": "rtl", "align": "start",
            "truncation": "ending", "maxLines": 2, "fontId": "default"
        }),
        110.,
        200.,
    );
    let layout = rtl_fonts.node_measure(&rtl, Some(110.)).unwrap();
    assert_eq!(layout.lines.len(), 2);
    assert_eq!(layout.glyphs.len(), 20);
    assert_eq!(layout_digest(&layout), 0x320b_0c59_d6e3_669e);
    assert!(layout.glyphs.iter().any(|glyph| glyph.cluster == 0));
    for glyph in &layout.glyphs {
        assert!(
            layout
                .lines
                .iter()
                .any(|line| line.start <= glyph.cluster && glyph.cluster < line.end)
        );
    }
    let rtl_ellipsis = rtl_fonts
        .face("default", 400.)
        .unwrap()
        .borrow_face()
        .glyph_index('…')
        .unwrap()
        .0;
    assert!(layout.glyphs.iter().any(|glyph| glyph.id == rtl_ellipsis));

    for text in ["", "\n"] {
        let empty = node(text, 12., ending_style(1), 300., 60.);
        let layout = fonts.node_layout(&empty, Some(300.)).unwrap();
        assert_eq!(layout.lines.len(), 1);
        assert_eq!((layout.lines[0].start, layout.lines[0].end), (0, 0));
        assert!(layout.glyphs.is_empty());
        assert_eq!(layout_digest(&layout), 0xbc9a_74a7_a913_4c72);
    }

    // A trailing empty paragraph is not hidden content: no ellipsis is added.
    let ellipsis = fonts
        .face("default", 400.)
        .unwrap()
        .borrow_face()
        .glyph_index('…')
        .unwrap()
        .0;
    let trailing = node("Hi\n", 12., ending_style(1), 300., 60.);
    let layout = fonts.node_layout(&trailing, Some(300.)).unwrap();
    assert_eq!(layout.lines.len(), 1);
    assert_eq!((layout.lines[0].start, layout.lines[0].end), (0, 2));
    assert_eq!(layout.glyphs.len(), 2);
    assert_eq!(layout_digest(&layout), 0x9b9e_8f2b_f1fb_0f8c);
    assert!(layout.glyphs.iter().all(|glyph| glyph.id != ellipsis));
}
