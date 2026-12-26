//! Native `.fig` roundtrip helpers for layout grid styles, per-paragraph text
//! lists, and overlay destination frame fields (#5010).
use super::{Error, color_json, parse_color_rgba, write_line_direction};
use crate::prototype::OverlayPosition;
use crate::scene::{Document, LayoutGrid, Node};
use serde_json::{Map, Value, json};
use std::collections::HashMap;

pub(super) fn encode_layout_grids(
    doc: &Document,
    grids: &[LayoutGrid],
) -> Result<Vec<Value>, Error> {
    grids
        .iter()
        .map(|g| {
            let rgba = parse_color_rgba(doc, &g.color)?;
            let align = match g.alignment.as_deref() {
                Some("start") => "MIN",
                Some("center") => "CENTER",
                Some("end") => "MAX",
                _ => "STRETCH",
            };
            Ok(json!({
                "pattern": if g.axis == "uniform" { "GRID" } else { "STRIPES" },
                "axis": if g.axis == "row" { "Y" } else { "X" },
                "type": align,
                "visible": g.visible,
                "numSections": if g.count == 0 { 0x7fff_ffff_i64 } else { g.count as i64 },
                "gutterSize": g.gutter,
                "offset": g.margin,
                "sectionSize": g.section_size.unwrap_or(8.),
                "color": color_json([rgba[0], rgba[1], rgba[2], (rgba[3] * g.opacity).clamp(0., 1.)]),
            }))
        })
        .collect()
}

fn paragraph_utf16_ranges(text: &str) -> Vec<(usize, usize)> {
    let byte_ranges = super::super::rich_text_and_grids::paragraph_byte_ranges(text);
    if byte_ranges.is_empty() {
        return vec![(0, text.encode_utf16().count())];
    }
    let mut out = Vec::with_capacity(byte_ranges.len());
    let mut byte_cursor = 0usize;
    let mut utf16_cursor = 0usize;
    for r in byte_ranges {
        if r.start > byte_cursor {
            utf16_cursor += text[byte_cursor..r.start].encode_utf16().count();
            byte_cursor = r.start;
        }
        let start = utf16_cursor;
        if r.end > byte_cursor {
            utf16_cursor += text[byte_cursor..r.end].encode_utf16().count();
            byte_cursor = r.end;
        }
        out.push((start, utf16_cursor));
    }
    out
}

pub(super) fn encode_text_lines(n: &Node, style: &crate::font::TextStyle) -> Option<Vec<Value>> {
    let explicit_dir = matches!(style.direction.as_str(), "rtl" | "ltr");
    let layer_list = matches!(style.list.as_str(), "bullet" | "ordered" | "checklist");
    let has_run_list = n.text_runs.iter().any(|run| {
        run.paragraph.as_ref().is_some_and(|p| {
            !p.list.is_empty() && p.list != "none"
                || p.list_level.is_some()
                || p.list_start_offset.is_some()
                || p.is_first_line_of_list == Some(true)
                || p.checklist_checked.is_some()
        })
    });
    if !layer_list && !has_run_list && !explicit_dir {
        return None;
    }
    let para_ranges = paragraph_utf16_ranges(&n.text);
    let mut lines = Vec::with_capacity(para_ranges.len());
    let mut prev_list_kind = "";
    for (pstart, pend) in para_ranges {
        let para_override = n.text_runs.iter().find_map(|run| {
            let p = run.paragraph.as_ref()?;
            let overlaps = if pstart < pend {
                run.start < pend && run.end > pstart
            } else {
                (run.start <= pstart && run.end > pstart) || run.start == pstart
            };
            overlaps.then_some(p)
        });
        let kind = match para_override.map(|p| p.list.as_str()) {
            Some("ordered") => "ordered",
            Some("bullet") => "bullet",
            Some("checklist") => "checklist",
            Some("none") => "none",
            _ => style.list.as_str(),
        };
        let level = para_override
            .and_then(|p| p.list_level)
            .or(style.list_level)
            .unwrap_or(0);
        let ltype = match kind {
            "ordered" => "ORDERED_LIST",
            "bullet" => "UNORDERED_LIST",
            "checklist" => "CHECKLIST",
            _ => "PLAIN",
        };
        let is_list = matches!(kind, "ordered" | "bullet" | "checklist");
        let mut line = Map::new();
        line.insert("lineType".into(), json!(ltype));
        line.insert(
            "indentationLevel".into(),
            json!(if is_list { i64::from(level) } else { 0 }),
        );
        if is_list {
            let kind_changed = prev_list_kind != kind;
            let explicit_first = para_override
                .and_then(|p| p.is_first_line_of_list)
                .unwrap_or(false);
            let first = kind_changed || explicit_first;
            line.insert("isFirstLineOfList".into(), json!(first));
            let offset = if kind == "ordered" {
                para_override
                    .and_then(|p| p.list_start_offset)
                    .or_else(|| {
                        first
                            .then_some(style.list_start_offset.or(style.list_start))
                            .flatten()
                            .filter(|&v| v > 1)
                    })
                    .unwrap_or(0)
            } else {
                0
            };
            line.insert("listStartOffset".into(), json!(offset));
            if kind == "checklist" {
                let checked = para_override
                    .and_then(|p| p.checklist_checked)
                    .or(style.checklist_checked)
                    .unwrap_or(false);
                line.insert("isLineChecked".into(), json!(checked));
            }
        }
        if explicit_dir {
            write_line_direction(&style.direction, &mut line);
        }
        lines.push(Value::Object(line));
        prev_list_kind = if is_list { kind } else { "" };
    }
    Some(lines)
}

pub(super) fn fig_overlay_origin(origin: &str) -> Option<&'static str> {
    match origin {
        "center" => Some("CENTER"),
        "top-left" => Some("TOP_LEFT"),
        "top-center" => Some("TOP_CENTER"),
        "top-right" => Some("TOP_RIGHT"),
        "bottom-left" => Some("BOTTOM_LEFT"),
        "bottom-center" => Some("BOTTOM_CENTER"),
        "bottom-right" => Some("BOTTOM_RIGHT"),
        "manual" => Some("MANUAL"),
        _ => None,
    }
}

pub(super) fn overlay_position_representable(pos: &OverlayPosition) -> bool {
    let Some(_) = fig_overlay_origin(&pos.origin) else {
        return false;
    };
    if pos.origin == "manual" {
        let valid_xy = pos.x.is_some_and(|x| x.is_finite() && x.abs() <= 1e7)
            && pos.y.is_some_and(|y| y.is_finite() && y.abs() <= 1e7);
        if !valid_xy {
            return false;
        }
    } else if pos.origin != "center" && pos.padding != 0. {
        return false;
    }
    true
}

pub(super) fn derive_overlay_frame_fields(
    doc: &Document,
    pos: &OverlayPosition,
) -> Option<Map<String, Value>> {
    let origin = fig_overlay_origin(&pos.origin)?;
    let mut fields = Map::new();
    fields.insert("overlayPositionType".into(), json!(origin));
    if let Some(close) = pos.close_on_outside_click {
        fields.insert(
            "overlayBackgroundInteraction".into(),
            json!(if close {
                "CLOSE_ON_CLICK_OUTSIDE"
            } else {
                "NONE"
            }),
        );
    }
    if !pos.background {
        fields.insert(
            "overlayBackgroundAppearance".into(),
            json!({ "backgroundType": "NONE" }),
        );
    } else if pos.background_color.is_some() || pos.background_opacity.is_some() {
        let color_str = pos.background_color.as_deref().unwrap_or("#000000");
        let rgba = parse_color_rgba(doc, color_str).ok()?;
        let alpha = pos.background_opacity.unwrap_or(rgba[3]).clamp(0., 1.);
        fields.insert(
            "overlayBackgroundAppearance".into(),
            json!({
                "backgroundType": "SOLID_COLOR",
                "backgroundColor": { "r": rgba[0], "g": rgba[1], "b": rgba[2], "a": alpha }
            }),
        );
    }
    Some(fields)
}

pub(super) fn collect_overlay_frame_settings(
    doc: &Document,
) -> (HashMap<String, Map<String, Value>>, HashMap<String, bool>) {
    let mut map: HashMap<String, Map<String, Value>> = HashMap::new();
    let mut conflicts: HashMap<String, bool> = HashMap::new();
    let Some(proto) = &doc.prototype else {
        return (map, conflicts);
    };
    let mut stack: Vec<&crate::prototype::Action> = proto
        .interactions
        .values()
        .flat_map(|events| events.iter().flat_map(|e| e.actions.iter()))
        .collect();
    while let Some(action) = stack.pop() {
        if let Some(then) = &action.then_actions {
            stack.extend(then.iter());
        }
        if let Some(alt) = &action.else_actions {
            stack.extend(alt.iter());
        }
        if !matches!(action.kind.as_str(), "overlay" | "swap-overlay") {
            continue;
        }
        let (Some(target), Some(pos)) =
            (action.target.as_deref(), action.overlay_position.as_ref())
        else {
            continue;
        };
        if !overlay_position_representable(pos) {
            continue;
        }
        let Some(fields) = derive_overlay_frame_fields(doc, pos) else {
            continue;
        };
        if let Some(existing) = map.get(target) {
            if existing != &fields {
                conflicts.insert(target.to_string(), true);
            }
        } else {
            map.insert(target.to_string(), fields);
        }
    }
    (map, conflicts)
}
