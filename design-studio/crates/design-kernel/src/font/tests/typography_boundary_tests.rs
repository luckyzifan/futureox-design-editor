use super::super::caret_and_truncation::line_ranges_are_ordered;
use super::super::*;
use std::collections::BTreeSet;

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

#[test]
fn issue_6155_ltr_ending_truncation_keeps_logical_prefix_with_embedded_rtl() {
    let fonts = dejavu();
    let text = "Hello אבגדהוז";
    let utf16_len = text.encode_utf16().count();
    let style = serde_json::json!({
        "wrap": true, "truncation": "ending", "maxLines": 1,
        "direction": "ltr", "fontId": "default", "lineHeight": 1.25
    });
    let mut saw_prefix_truncation = false;
    for width in [60., 70., 80., 90., 100., 110., 120., 130.] {
        let node = node(text, 20., style.clone(), width, 40.);
        let layout = fonts.node_layout(&node, Some(width)).unwrap();
        assert_eq!(layout.lines.len(), 1, "width {width}");
        assert!(line_ranges_are_ordered(&layout.lines), "width {width}");
        for glyph in &layout.glyphs {
            let covered = layout
                .lines
                .iter()
                .filter(|line| line.start <= glyph.cluster && glyph.cluster < line.end)
                .count();
            assert_eq!(
                covered, 1,
                "width {width}: glyph cluster {} must belong to exactly one line",
                glyph.cluster
            );
        }
        let kept: BTreeSet<usize> = layout
            .glyphs
            .iter()
            .filter(|glyph| glyph.cluster < utf16_len)
            .map(|glyph| glyph.cluster)
            .collect();
        // If any Hebrew cluster survived, it must be a logical prefix of the
        // Hebrew run (starting at cluster 6), never the visual tail clusters.
        if kept.iter().any(|cluster| *cluster >= 6) {
            assert!(
                kept.contains(&6),
                "width {width}: kept Hebrew clusters {kept:?} must start at logical cluster 6"
            );
            let max_kept = *kept.iter().max().unwrap();
            assert!(
                (6..=max_kept).all(|cluster| kept.contains(&cluster)),
                "width {width}: kept Hebrew clusters {kept:?} must be a logical prefix"
            );
        }
        if layout.lines[0].end < utf16_len {
            saw_prefix_truncation = saw_prefix_truncation || kept.contains(&6);
            let ellipsis = fonts
                .face("default", 400.)
                .unwrap()
                .borrow_face()
                .glyph_index('…')
                .unwrap()
                .0;
            let last = layout.glyphs.last().unwrap();
            assert_eq!(last.id, ellipsis, "width {width}");
            assert!(
                layout.glyphs[..layout.glyphs.len() - 1]
                    .iter()
                    .all(|glyph| glyph.x <= last.x + 1e-6),
                "width {width}: ellipsis must sit visually right of kept LTR-prefix glyphs"
            );
        }
    }
    assert!(
        saw_prefix_truncation,
        "fixture should truncate inside the Hebrew prefix at one of the tested widths"
    );
}

#[test]
fn issue_6155_case_expansion_wrap_keeps_disjoint_line_ranges() {
    let fonts = fonts();
    for (text, expected_display) in [("aß", "ASS"), ("aﬃ", "AFFI")] {
        let utf16_len = text.encode_utf16().count();
        let display_len = expected_display.encode_utf16().count();
        let style = serde_json::json!({
            "wrap": true, "textCase": "upper", "fontId": "default", "lineHeight": 1.25
        });
        let mut saw_wrap = false;
        for width in [8., 12., 16., 20., 24., 28., 32., 40.] {
            let node = node(text, 20., style.clone(), width, 160.);
            let layout = fonts.node_layout(&node, Some(width)).unwrap();
            assert!(
                layout.lines.len() >= 1,
                "{text} at width {width}: expected lines"
            );
            assert!(
                line_ranges_are_ordered(&layout.lines),
                "{text} at width {width}: line ranges overlap: {:?}",
                layout
                    .lines
                    .iter()
                    .map(|line| (line.start, line.end))
                    .collect::<Vec<_>>()
            );
            for pair in layout.lines.windows(2) {
                assert!(
                    pair[0].end <= pair[1].start,
                    "{text} at width {width}: line ranges overlap {}..{} then {}..{}",
                    pair[0].start,
                    pair[0].end,
                    pair[1].start,
                    pair[1].end
                );
            }
            for line in &layout.lines {
                assert!(line.start <= line.end && line.end <= utf16_len);
            }
            for glyph in &layout.glyphs {
                assert!(
                    glyph.cluster < glyph.cluster_end && glyph.cluster_end <= utf16_len,
                    "{text} at width {width}: glyph cluster {}..{} must map into authored UTF-16 range 0..{utf16_len}",
                    glyph.cluster,
                    glyph.cluster_end
                );
                let covered = layout
                    .lines
                    .iter()
                    .filter(|line| line.start <= glyph.cluster && glyph.cluster < line.end)
                    .count();
                assert_eq!(
                    covered, 1,
                    "{text} at width {width}: glyph {}..{} must belong to exactly one line",
                    glyph.cluster, glyph.cluster_end
                );
            }
            if layout.lines.len() > 1 {
                saw_wrap = true;
                assert!(display_len > utf16_len);
            }
        }
        assert!(
            saw_wrap,
            "{text}: fixture should force a wrap in a narrow box"
        );
    }
}
