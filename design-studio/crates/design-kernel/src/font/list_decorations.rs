//! Helpers for nested ordered list markers (`1.` -> `a.` -> `i.`) and coalesced
//! underline / strikethrough decoration bars (#5007).
use crate::math::Point;
use crate::path::Path;

const LIST_BULLETS: [&str; 5] = [
    "\u{2022}", // • level 0
    "\u{25E6}", // ◦ level 1
    "\u{25AA}", // ▪ level 2
    "\u{25B8}", // ▸ level 3
    "\u{2013}", // – level 4
];
const LIST_CHECKLIST: [&str; 2] = ["\u{2610}", "\u{2611}"];

fn format_ordered_core(level: usize, ordinal: usize, style: &str) -> String {
    match style {
        "decimal" => ordinal.to_string(),
        "alpha-lower" => to_alpha_lower(ordinal),
        "alpha-upper" => to_alpha_lower(ordinal).to_ascii_uppercase(),
        "roman-lower" => to_roman_lower(ordinal),
        "roman-upper" => to_roman_lower(ordinal).to_ascii_uppercase(),
        _ => match level % 3 {
            1 => to_alpha_lower(ordinal),
            2 => to_roman_lower(ordinal),
            _ => ordinal.to_string(),
        },
    }
}

/// Compute one list marker while preserving the kernel's restart rules,
/// optional ordered start number, marker style, custom bullet and affixes.
pub(super) fn list_marker(
    kind: &str,
    level: usize,
    style: &super::TextStyle,
    attributes: Option<&super::TextParagraph>,
    soft_continuation: bool,
    ordinals: &mut [usize; 5],
    list_started: &mut bool,
) -> Option<String> {
    if !matches!(kind, "bullet" | "ordered" | "checklist") {
        *ordinals = [0; 5];
        *list_started = false;
        return None;
    }
    for deeper in ordinals.iter_mut().skip(level + 1) {
        *deeper = 0;
    }
    if soft_continuation {
        return Some(String::new());
    }
    if kind == "checklist" {
        *ordinals = [0; 5];
        *list_started = false;
        let checked = attributes
            .and_then(|p| p.checklist_checked)
            .or(style.checklist_checked)
            .unwrap_or(false);
        return Some(LIST_CHECKLIST[usize::from(checked)].to_string());
    }
    if kind == "bullet" {
        *ordinals = [0; 5];
        *list_started = false;
        let core = if style.list_bullet.is_empty() {
            LIST_BULLETS[level.min(LIST_BULLETS.len() - 1)].to_string()
        } else {
            style.list_bullet.clone()
        };
        return Some(format!(
            "{}{}{}",
            style.list_prefix, core, style.list_suffix
        ));
    }
    if attributes
        .and_then(|p| p.is_first_line_of_list)
        .unwrap_or(false)
    {
        ordinals[level] = 0;
    }
    if let Some(start) = attributes.and_then(|p| p.list_start_offset) {
        ordinals[level] = start.saturating_sub(1) as usize;
    } else if ordinals[level] == 0 {
        let start = style.list_start_offset.or_else(|| {
            if *list_started {
                None
            } else {
                style.list_start
            }
        });
        ordinals[level] = start.unwrap_or(1).saturating_sub(1) as usize;
    }
    *list_started = true;
    ordinals[level] += 1;
    let core = format_ordered_core(level, ordinals[level], &style.list_number_style);
    // `.` is the default ordered separator; a custom `list_suffix` replaces it
    // instead of generating double punctuation like `1.)` or `(1.)` (#7297).
    let suffix = if style.list_suffix.is_empty() {
        "."
    } else {
        style.list_suffix.as_str()
    };
    Some(format!("{}{}{}", style.list_prefix, core, suffix))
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
