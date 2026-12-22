//! Bounded, allow-listed Sketch-origin retention metadata stored in `meta.json`
//! of Futureox-authored `.fig` archives. Native Figma ignores unknown `meta.json`
//! keys, keeping `canvas.fig` wire-identical while allowing Futureox reopens to
//! restore Sketch line boxes, fixed paragraph line heights, unresolved fallback
//! weights, and Sketch backdrop blur semantics.
use crate::scene::Document;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};

#[derive(Default)]
pub(super) struct RetainedFigImportMeta {
    pub line_box_baselines: BTreeMap<String, String>,
    pub fallback_weights: BTreeMap<String, f32>,
    pub sketch_backdrop_effects: BTreeMap<String, Vec<usize>>,
}

pub(super) fn parse_retained_meta(meta: &Value) -> RetainedFigImportMeta {
    RetainedFigImportMeta {
        line_box_baselines: parse_line_box_baselines(meta),
        fallback_weights: parse_fallback_weights(meta),
        sketch_backdrop_effects: parse_sketch_backdrop_effects(meta),
    }
}

fn valid_guid_key(key: &str) -> bool {
    key.len() <= 40 && key.contains(':')
}

fn parse_line_box_baselines(meta: &Value) -> BTreeMap<String, String> {
    let Some(map) = meta
        .get("futureox_text_line_box_baselines")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    map.iter()
        .filter(|(key, _)| valid_guid_key(key))
        .filter_map(|(key, value)| {
            let value = value.as_str()?;
            matches!(
                value,
                "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
            )
            .then(|| (key.clone(), value.to_owned()))
        })
        .take(512)
        .collect()
}

fn parse_fallback_weights(meta: &Value) -> BTreeMap<String, f32> {
    let Some(map) = meta
        .get("futureox_text_fallback_weights")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    map.iter()
        .filter(|(key, _)| valid_guid_key(key))
        .filter_map(|(key, value)| {
            let weight = value.as_f64()?;
            (weight.is_finite() && (1.0..=1000.0).contains(&weight))
                .then(|| (key.clone(), weight as f32))
        })
        .take(512)
        .collect()
}

fn parse_sketch_backdrop_effects(meta: &Value) -> BTreeMap<String, Vec<usize>> {
    let Some(map) = meta
        .get("futureox_sketch_backdrop_effects")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    map.iter()
        .filter(|(key, _)| valid_guid_key(key))
        .filter_map(|(key, value)| {
            let arr = value.as_array()?;
            let mut indices: Vec<usize> = arr
                .iter()
                .filter_map(|item| item.as_u64().and_then(|v| usize::try_from(v).ok()))
                .filter(|&idx| idx < 32)
                .take(32)
                .collect();
            indices.sort_unstable();
            indices.dedup();
            (!indices.is_empty()).then(|| (key.clone(), indices))
        })
        .take(512)
        .collect()
}

pub(super) fn has_finite_max_width(change: &Value) -> bool {
    change
        .get("maxSize")
        .and_then(|m| m.get("value"))
        .and_then(|v| v.get("x"))
        .and_then(Value::as_f64)
        .is_some_and(|x| x.is_finite() && x >= 0.01 && x < 1e7)
}

fn node_id_for_guid_key(key: &str) -> Option<String> {
    let (session, local) = key.split_once(':')?;
    Some(format!("fig-{session}-{local}"))
}

fn is_paragraph_start_utf16(text: &str, start_utf16: usize) -> bool {
    if start_utf16 == 0 {
        return true;
    }
    let mut offset = 0usize;
    let mut prev: Option<char> = None;
    for ch in text.chars() {
        if offset == start_utf16 {
            return matches!(prev, Some('\n' | '\r' | '\u{2028}' | '\u{2029}'));
        }
        offset += ch.len_utf16();
        prev = Some(ch);
        if offset > start_utf16 {
            return false;
        }
    }
    false
}

pub(super) fn apply_retained_meta(
    doc: &mut Document,
    tree: &Value,
    generator: Option<&str>,
    retained: &RetainedFigImportMeta,
) {
    for (key, baseline) in &retained.line_box_baselines {
        let Some(id) = node_id_for_guid_key(key) else {
            continue;
        };
        if let Some(node) = doc.nodes.get_mut(&id)
            && let Some(style) = node.text_style.as_deref_mut()
        {
            style.line_box_baseline = baseline.clone();
        }
    }
    for (key, indices) in &retained.sketch_backdrop_effects {
        let Some(id) = node_id_for_guid_key(key) else {
            continue;
        };
        if let Some(node) = doc.nodes.get_mut(&id) {
            for &idx in indices {
                if let Some(effect) = node.effects.get_mut(idx)
                    && effect.kind == "background-blur"
                    && effect.gradient_blur.is_none()
                {
                    effect.sketch_backdrop = true;
                }
            }
        }
    }
    for (key, &weight) in &retained.fallback_weights {
        let Some(id) = node_id_for_guid_key(key) else {
            continue;
        };
        if let Some(node) = doc.nodes.get_mut(&id)
            && node.kind == "text"
            && let Some(style) = node.text_style.as_deref_mut()
            && style.font_id == "default"
            && node.text_runs.iter().all(|run| {
                run.font_id
                    .as_deref()
                    .is_none_or(|f| f.is_empty() || f == "default")
                    && run
                        .weight
                        .is_none_or(|rw| (rw - style.weight).abs() < f32::EPSILON)
            })
        {
            style.weight = weight;
            for run in node.text_runs.iter_mut() {
                run.weight = None;
            }
        }
    }
    if generator != Some("futureox-design") || retained.line_box_baselines.is_empty() {
        return;
    }
    let Some(changes) = tree.get("nodeChanges").and_then(Value::as_array) else {
        return;
    };
    let mut records_by_key: HashMap<String, &Value> = HashMap::new();
    for change in changes {
        let Some(guid) = change.get("guid") else {
            continue;
        };
        let (Some(session), Some(local)) = (
            guid.get("sessionID").and_then(Value::as_u64),
            guid.get("localID").and_then(Value::as_u64),
        ) else {
            continue;
        };
        let key = format!("{session}:{local}");
        if retained.line_box_baselines.contains_key(&key) {
            records_by_key.insert(key, change);
        }
    }
    let mut restored_paragraph = false;
    for key in retained.line_box_baselines.keys() {
        let (Some(id), Some(record)) = (node_id_for_guid_key(key), records_by_key.get(key)) else {
            continue;
        };
        let Some(node) = doc.nodes.get_mut(&id) else {
            continue;
        };
        if node.kind != "text" || node.text_runs.is_empty() {
            continue;
        }
        let Some(td) = record.get("textData") else {
            continue;
        };
        let (Some(raw_ids), Some(table)) = (
            td.get("characterStyleIDs").and_then(Value::as_array),
            td.get("styleOverrideTable").and_then(Value::as_array),
        ) else {
            continue;
        };
        let ids = super::text_indices::utf16_ids(&node.text, raw_ids);
        let styles: HashMap<u64, &Value> = table
            .iter()
            .filter_map(|entry| Some((entry.get("styleID")?.as_u64()?, entry)))
            .collect();
        let (layer_align, layer_spacing, layer_indent) = node
            .text_style
            .as_deref()
            .map(|s| (s.align.clone(), s.paragraph_spacing, s.paragraph_indent))
            .unwrap_or_else(|| ("start".into(), 0., 0.));
        for run in node.text_runs.iter_mut() {
            if !is_paragraph_start_utf16(&node.text, run.start) {
                continue;
            }
            let Some(style_id) = ids.get(run.start).and_then(Value::as_u64) else {
                continue;
            };
            let Some(entry) = styles.get(&style_id) else {
                continue;
            };
            let Some(lh) = entry.get("lineHeight") else {
                continue;
            };
            if lh.get("units").and_then(Value::as_str) != Some("PIXELS") {
                continue;
            }
            let Some(pixels) = lh
                .get("value")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0. && *v <= 10000.)
            else {
                continue;
            };
            if let Some(paragraph) = run.paragraph.as_mut() {
                paragraph.minimum_line_height = pixels;
                paragraph.maximum_line_height = pixels;
            } else {
                run.paragraph = Some(crate::font::TextParagraph {
                    align: layer_align.clone(),
                    minimum_line_height: pixels,
                    maximum_line_height: pixels,
                    spacing: layer_spacing,
                    indent: layer_indent,
                    ..crate::font::TextParagraph::default()
                });
            }
            run.line_height = None;
            restored_paragraph = true;
        }
    }
    if restored_paragraph {
        doc.schema_version = doc.schema_version.max(20);
    }
}
