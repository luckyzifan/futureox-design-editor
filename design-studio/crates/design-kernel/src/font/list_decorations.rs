//! Helpers for nested ordered list markers (`1.` -> `a.` -> `i.`) and coalesced
//! underline / strikethrough decoration bars (#5007).
use crate::math::Point;
use crate::path::Path;

const LIST_BULLETS: [&str; 3] = ["\u{2022}", "\u{25E6}", "\u{25AA}"];
const LIST_CHECKLIST: [&str; 2] = ["\u{2610}", "\u{2611}"];

pub(super) fn list_marker(
    kind: &str,
    level: usize,
    ordinals: &mut [usize; 5],
    attributes: Option<&super::TextParagraph>,
    style: &super::TextStyle,
) -> String {
    match kind {
        "bullet" => {
            *ordinals = [0; 5];
            LIST_BULLETS[level % LIST_BULLETS.len()].to_string()
        }
        "checklist" => {
            *ordinals = [0; 5];
            let checked = attributes
                .and_then(|p| p.checklist_checked)
                .or(style.checklist_checked)
                .unwrap_or(false);
            LIST_CHECKLIST[usize::from(checked)].to_string()
        }
        _ => {
            if attributes
                .and_then(|p| p.is_first_line_of_list)
                .unwrap_or(false)
            {
                ordinals[level] = 0;
            }
            if let Some(offset) = attributes.and_then(|p| p.list_start_offset) {
                ordinals[level] = offset.saturating_sub(1) as usize;
            } else if ordinals[level] == 0 {
                if let Some(offset) = style.list_start_offset {
                    ordinals[level] = offset.saturating_sub(1) as usize;
                }
            }
            ordinals[level] += 1;
            format_ordered_marker(level, ordinals[level])
        }
    }
}

pub(super) fn format_ordered_marker(level: usize, ordinal: usize) -> String {
    match level % 3 {
        1 => format!("{}.", to_alpha_lower(ordinal)),
        2 => format!("{}.", to_roman_lower(ordinal)),
        _ => format!("{ordinal}."),
    }
}

fn to_alpha_lower(mut n: usize) -> String {
    if n == 0 {
        return "a".into();
    }
    let mut chars = Vec::new();
    while n > 0 {
        n -= 1;
        chars.push((b'a' + (n % 26) as u8) as char);
        n /= 26;
    }
    chars.reverse();
    chars.into_iter().collect()
}

fn to_roman_lower(mut n: usize) -> String {
    if n == 0 || n > 3999 {
        return n.to_string();
    }
    const TABLE: &[(usize, &str)] = &[
        (1000, "m"),
        (900, "cm"),
        (500, "d"),
        (400, "cd"),
        (100, "c"),
        (90, "xc"),
        (50, "l"),
        (40, "xl"),
        (10, "x"),
        (9, "ix"),
        (5, "v"),
        (4, "iv"),
        (1, "i"),
    ];
    let mut out = String::new();
    for &(val, sym) in TABLE {
        while n >= val {
            out.push_str(sym);
            n -= val;
        }
    }
    out
}

#[derive(Clone, Debug)]
pub(super) struct DecoBar {
    pub x0: f64,
    pub x1: f64,
    pub y: f64,
    pub h: f64,
    pub color: Option<String>,
    pub link: Option<String>,
}

/// Coalesce adjacent decoration bars on the same baseline/height/color into
/// single continuous rectangles so outline text does not fragment underlines.
pub(super) fn push_coalesced_bar(bars: &mut Vec<DecoBar>, bar: DecoBar) {
    if bar.x1 <= bar.x0 || bar.h <= 0. {
        return;
    }
    if let Some(last) = bars.last_mut()
        && (last.y - bar.y).abs() <= 0.25
        && (last.h - bar.h).abs() <= 0.25
        && last.color == bar.color
        && last.link == bar.link
    {
        let gap = (bar.x0 - last.x1).max(last.x0 - bar.x1);
        if gap <= 1.0 {
            last.x0 = last.x0.min(bar.x0);
            last.x1 = last.x1.max(bar.x1);
            return;
        }
    }
    bars.push(bar);
}

pub(super) fn bar_to_path(bar: &DecoBar) -> Path {
    Path::polygon(
        &[
            Point::new(bar.x0, bar.y),
            Point::new(bar.x1, bar.y),
            Point::new(bar.x1, bar.y + bar.h),
            Point::new(bar.x0, bar.y + bar.h),
        ],
        true,
    )
}

/// Keep each glyph's decoration bars with the span that owns its outline. Bars
/// coalesce only within that span, so bars never migrate to a later span that
/// merely shares a color or link.
pub(super) fn assign_bars(
    glyph_bars: &mut Vec<DecoBar>,
    output: super::OutlineOutput,
    spans: &[super::TextSpan],
    span_bars: &mut Vec<Vec<DecoBar>>,
    path_bars: &mut Vec<DecoBar>,
) {
    if glyph_bars.is_empty() {
        return;
    }
    if output == super::OutlineOutput::Geometry {
        for bar in glyph_bars.drain(..) {
            push_coalesced_bar(path_bars, bar);
        }
        return;
    }
    if spans.is_empty() {
        return;
    }
    span_bars.resize_with(spans.len(), Vec::new);
    let target = &mut span_bars[spans.len() - 1];
    for bar in glyph_bars.drain(..) {
        push_coalesced_bar(target, bar);
    }
}

pub(super) fn flush_bars(
    output: super::OutlineOutput,
    path: &mut Path,
    spans: &mut [super::TextSpan],
    path_bars: &mut Vec<DecoBar>,
    span_bars: &mut [Vec<DecoBar>],
) {
    if output == super::OutlineOutput::Geometry {
        for bar in path_bars.drain(..) {
            path.commands.extend(bar_to_path(&bar).commands);
        }
        return;
    }
    for (index, span) in spans.iter_mut().enumerate() {
        let Some(bars) = span_bars.get_mut(index) else {
            continue;
        };
        for bar in bars.drain(..) {
            let bar_path = bar_to_path(&bar);
            if output != super::OutlineOutput::Spans && output != super::OutlineOutput::MotionSpans
            {
                path.commands.extend(bar_path.commands.clone());
            }
            span.outline.commands.extend(bar_path.commands);
        }
    }
}
