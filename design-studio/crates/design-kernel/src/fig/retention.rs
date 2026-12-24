//! Bounded Futureox `meta.json` retention for properties the FIG wire cannot
//! represent without changing the embedded schema or canvas payload.
use crate::font::TextParagraph;
use crate::math::Point;
use crate::scene::Document;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Default)]
pub(crate) struct FigRetention {
    pub line_box_baselines: BTreeMap<String, String>,
    pub text_weights: BTreeMap<String, Vec<Option<f32>>>,
    pub paragraph_fixed: BTreeMap<String, Vec<(usize, f64, f64, Option<f64>)>>,
    pub effect_flags: BTreeMap<String, String>,
    pub network_handles: BTreeMap<String, BTreeMap<usize, u8>>,
    pub font_sources: BTreeMap<String, crate::design_system::FontSource>,
    pub local_auto_line_heights: BTreeMap<String, f64>,
}

/// Sketch-only line boxes a Futureox archive retained per node guid key
/// (`sessionID:localID`). Bounded and allow-listed: an unknown value or an
/// oversized map is ignored rather than trusted.
fn retained_line_box_baselines(meta: &Value) -> BTreeMap<String, String> {
    let Some(map) = meta
        .get("futureox_text_line_box_baselines")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    map.iter()
        .filter(|(key, _)| key.len() <= 40 && key.contains(':'))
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

fn retained_weight(value: &Value) -> Option<f32> {
    value
        .as_f64()
        .filter(|value| value.is_finite() && (1. ..=1000.).contains(value))
        .map(|value| value as f32)
}

fn parse_text_weights(meta: &Value) -> BTreeMap<String, Vec<Option<f32>>> {
    let Some(map) = meta.get("futureox_text_weights").and_then(Value::as_object) else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    for (key, value) in map
        .iter()
        .filter(|(key, _)| key.len() <= 40 && key.contains(':'))
        .take(512)
    {
        let Some(items) = value
            .as_array()
            .filter(|items| !items.is_empty() && items.len() <= 65)
        else {
            continue;
        };
        let Some(layer) = retained_weight(&items[0]) else {
            continue;
        };
        let mut weights = Vec::with_capacity(items.len());
        weights.push(Some(layer));
        let mut valid = true;
        for item in &items[1..] {
            if item.is_null() {
                weights.push(None);
            } else if let Some(weight) = retained_weight(item) {
                weights.push(Some(weight));
            } else {
                valid = false;
                break;
            }
        }
        if valid {
            out.insert(key.clone(), weights);
        }
    }
    out
}

fn parse_paragraphs(meta: &Value) -> BTreeMap<String, Vec<(usize, f64, f64, Option<f64>)>> {
    let Some(map) = meta
        .get("futureox_text_paragraph_fixed")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    let mut out: BTreeMap<String, Vec<(usize, f64, f64, Option<f64>)>> = BTreeMap::new();
    let mut count = 0usize;
    for (key, value) in map
        .iter()
        .filter(|(key, _)| key.len() <= 48 && key.matches(':').count() >= 2)
    {
        if count >= 1024 {
            break;
        }
        let Some((node_key, run_key)) = key.rsplit_once(':') else {
            continue;
        };
        let Ok(run_index) = run_key.parse::<usize>() else {
            continue;
        };
        let Value::Array(items) = value else {
            continue;
        };
        if items.len() != 2 && items.len() != 3 {
            continue;
        }
        let Some(minimum) = items[0]
            .as_f64()
            .filter(|v| v.is_finite() && (0. ..=10000.).contains(v))
        else {
            continue;
        };
        let Some(maximum) = items[1]
            .as_f64()
            .filter(|v| v.is_finite() && (0. ..=10000.).contains(v))
        else {
            continue;
        };
        if maximum > 0. && minimum > maximum {
            continue;
        }
        let run_line_height = if items.len() == 3 {
            let Some(height) = items[2]
                .as_f64()
                .filter(|v| v.is_finite() && (0.1..=10.).contains(v))
            else {
                continue;
            };
            Some(height)
        } else {
            None
        };
        out.entry(node_key.to_owned()).or_default().push((
            run_index,
            minimum,
            maximum,
            run_line_height,
        ));
        count += 1;
    }
    out
}

fn parse_effect_flags(meta: &Value) -> BTreeMap<String, String> {
    let Some(map) = meta.get("futureox_effect_flags").and_then(Value::as_object) else {
        return BTreeMap::new();
    };
    map.iter()
        .filter(|(key, _)| key.len() <= 48 && key.matches(':').count() >= 2)
        .filter_map(|(key, value)| {
            let flags = value.as_str()?;
            (flags.len() <= 8
                && flags
                    .chars()
                    .all(|ch| matches!(ch, 'b' | 'k' | 'o' | 't' | 'f' | 'n')))
            .then(|| (key.clone(), flags.to_owned()))
        })
        .take(1024)
        .collect()
}

fn parse_network_handles(meta: &Value) -> BTreeMap<String, BTreeMap<usize, u8>> {
    let Some(map) = meta
        .get("futureox_network_handles")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    let mut total = 0usize;
    for (key, value) in map
        .iter()
        .filter(|(key, _)| key.len() <= 40 && key.contains(':'))
        .take(512)
    {
        let Some(edges) = value.as_object() else {
            continue;
        };
        let mut parsed = BTreeMap::new();
        for (edge_key, bits) in edges {
            if total >= 2048 {
                break;
            }
            let Ok(index) = edge_key.parse::<usize>() else {
                continue;
            };
            let Some(bits) = bits
                .as_u64()
                .filter(|bits| (1..=3).contains(bits))
                .map(|bits| bits as u8)
            else {
                continue;
            };
            parsed.insert(index, bits);
            total += 1;
        }
        if !parsed.is_empty() {
            out.insert(key.clone(), parsed);
        }
    }
    out
}

fn parse_font_sources(meta: &Value) -> BTreeMap<String, crate::design_system::FontSource> {
    let Some(map) = meta.get("futureox_font_sources").and_then(Value::as_object) else {
        return BTreeMap::new();
    };
    let valid_digest =
        |value: &str| value.len() == 40 && value.bytes().all(|byte| byte.is_ascii_hexdigit());
    let mut out = BTreeMap::new();
    for (key, value) in map
        .iter()
        .filter(|(key, _)| key.len() <= 40 && key.contains(':'))
        .take(512)
    {
        let Some(value) = value.as_object() else {
            continue;
        };
        let style = value
            .get("style")
            .and_then(Value::as_str)
            .filter(|style| !style.trim().is_empty() && style.len() <= 200);
        let digest = value
            .get("digest")
            .and_then(Value::as_str)
            .filter(|digest| valid_digest(digest))
            .map(str::to_owned);
        let mut runs = BTreeMap::new();
        if let Some(values) = value.get("runs").and_then(Value::as_object) {
            for (index, name) in values {
                if index.parse::<usize>().is_ok()
                    && let Some(name) = name
                        .as_str()
                        .filter(|name| !name.trim().is_empty() && name.len() <= 200)
                {
                    runs.insert(index.clone(), name.to_owned());
                }
            }
        }
        let mut run_digests = BTreeMap::new();
        if let Some(values) = value.get("runDigests").and_then(Value::as_object) {
            for (index, digest) in values {
                if runs.contains_key(index)
                    && let Some(digest) = digest.as_str().filter(|digest| valid_digest(digest))
                {
                    run_digests.insert(index.clone(), digest.to_owned());
                }
            }
        }
        if digest.is_none() && run_digests.is_empty() {
            continue;
        }
        if digest.is_some() && style.is_none() {
            continue;
        }
        out.insert(
            key.clone(),
            crate::design_system::FontSource {
                style: style.map(str::to_owned),
                runs,
                resolved: Default::default(),
                digest,
                run_digests,
            },
        );
    }
    out
}

fn parse_local_auto_line_heights(meta: &Value) -> BTreeMap<String, f64> {
    if meta.get("generator").and_then(Value::as_str) != Some("futureox-design") {
        return BTreeMap::new();
    }
    let Some(map) = meta.get("futureox_local_auto_line_heights").and_then(Value::as_object) else {
        return BTreeMap::new();
    };
    map.iter().take(512).filter_map(|(key, raw)| {
        let (session, local) = key.split_once(':')?;
        if key.len() > 40 || session.parse::<u32>().is_err() || local.parse::<u32>().is_err() { return None; }
        let ratio = raw.as_f64().filter(|v| (0.1..=10.0).contains(v))?;
        Some((key.clone(), ratio))
    }).collect()
}

pub(crate) fn parse_fig_retention(meta: &Value) -> FigRetention {
    FigRetention {
        line_box_baselines: retained_line_box_baselines(meta),
        text_weights: parse_text_weights(meta),
        paragraph_fixed: parse_paragraphs(meta),
        effect_flags: parse_effect_flags(meta),
        network_handles: parse_network_handles(meta),
        font_sources: parse_font_sources(meta),
        local_auto_line_heights: parse_local_auto_line_heights(meta),
    }
}

fn node_id(key: &str) -> Option<String> {
    let (session, local) = key.split_once(':')?;
    Some(format!("fig-{session}-{local}"))
}

pub(crate) fn apply_fig_retention(doc: &mut Document, retention: FigRetention) {
    for (key, baseline) in &retention.line_box_baselines {
        if let Some(node) = node_id(key).and_then(|id| doc.nodes.get_mut(&id))
            && let Some(style) = node.text_style.as_deref_mut()
        {
            style.line_box_baseline = baseline.clone();
        }
    }
    for (key, weights) in &retention.text_weights {
        if let Some(node) = node_id(key).and_then(|id| doc.nodes.get_mut(&id)) {
            if let Some(style) = node.text_style.as_deref_mut()
                && let Some(Some(weight)) = weights.first()
            {
                style.weight = *weight;
            }
            for (index, weight) in weights.iter().skip(1).enumerate() {
                if let Some(run) = node.text_runs.get_mut(index) {
                    run.weight = *weight;
                }
            }
        }
    }
    for (key, entries) in &retention.paragraph_fixed {
        if let Some(node) = node_id(key).and_then(|id| doc.nodes.get_mut(&id)) {
            let defaults = node.text_style.as_deref().cloned().unwrap_or_default();
            for (run_index, minimum, maximum, run_line_height) in entries {
                let Some(run) = node.text_runs.get_mut(*run_index) else {
                    continue;
                };
                let mut paragraph = run.paragraph.clone().unwrap_or_else(|| TextParagraph {
                    align: defaults.align.clone(),
                    spacing: defaults.paragraph_spacing,
                    indent: defaults.paragraph_indent,
                    ..Default::default()
                });
                paragraph.minimum_line_height = *minimum;
                paragraph.maximum_line_height = *maximum;
                run.paragraph = Some(paragraph);
                run.line_height = *run_line_height;
            }
        }
    }
    for (key, flags) in &retention.effect_flags {
        let Some((node_key, effect_index)) = key.rsplit_once(':') else {
            continue;
        };
        let Ok(effect_index) = effect_index.parse::<usize>() else {
            continue;
        };
        let Some(node) = node_id(node_key).and_then(|id| doc.nodes.get_mut(&id)) else {
            continue;
        };
        let Some(effect) = node.effects.get_mut(effect_index) else {
            continue;
        };
        effect.sketch_backdrop = flags.contains('b');
        effect.shadow_knockout = flags.contains('k');
        effect.sketch_shadow_offset = flags.contains('o');
        if flags.contains('t') {
            effect.show_shadow_behind_node = Some(true);
        } else if flags.contains('f') {
            effect.show_shadow_behind_node = Some(false);
        } else if flags.contains('n') {
            effect.show_shadow_behind_node = None;
        }
    }
    for (key, edges) in &retention.network_handles {
        let Some(node) = node_id(key).and_then(|id| doc.nodes.get_mut(&id)) else {
            continue;
        };
        let Some(network) = node.network.clone() else {
            continue;
        };
        let points: BTreeMap<String, Point> = network
            .vertices
            .iter()
            .map(|v| (v.id.clone(), Point::new(v.x, v.y)))
            .collect();
        let mut net = (*network).clone();
        let mut changed = false;
        for (index, bits) in edges {
            let Some(edge) = net.edges.get_mut(*index) else {
                continue;
            };
            let c1_present = bits & 1 != 0;
            let c2_present = bits & 2 != 0;
            if c1_present {
                if edge.c1.is_none()
                    && let Some(point) = points.get(&edge.from)
                {
                    edge.c1 = Some(*point);
                    changed = true;
                }
            } else if edge.c1.is_some() {
                edge.c1 = None;
                changed = true;
            }
            if c2_present {
                if edge.c2.is_none()
                    && let Some(point) = points.get(&edge.to)
                {
                    edge.c2 = Some(*point);
                    changed = true;
                }
            } else if edge.c2.is_some() {
                edge.c2 = None;
                changed = true;
            }
        }
        if changed {
            node.network = Some(std::sync::Arc::new(net));
        }
    }
    for (key, source) in &retention.font_sources {
        let Some(id) = node_id(key) else {
            continue;
        };
        if !doc.nodes.contains_key(&id) {
            continue;
        }
        let system = doc.design_system.get_or_insert_with(Default::default);
        let entry =
            system
                .font_sources
                .entry(id)
                .or_insert_with(|| crate::design_system::FontSource {
                    style: source.style.clone(),
                    runs: source.runs.clone(),
                    resolved: Default::default(),
                    digest: None,
                    run_digests: BTreeMap::new(),
                });
        if entry.style.is_none() {
            entry.style = source.style.clone();
        }
        if let Some(digest) = &source.digest {
            entry.digest = Some(digest.clone());
        }
        for (index, digest) in &source.run_digests {
            if entry.runs.contains_key(index) {
                entry.run_digests.insert(index.clone(), digest.clone());
            }
        }
    }
    for (key, ratio) in &retention.local_auto_line_heights {
        if let Some(node) = node_id(key).and_then(|id| doc.nodes.get_mut(&id))
            && node.kind == "text"
            && let Some(style) = node.text_style.as_deref_mut()
            && style.line_height_auto
            && matches!(style.line_box_baseline.as_str(), "" | "figma-font-metrics")
        {
            style.line_height = *ratio;
            style.line_box_baseline.clear();
        }
    }
    // Keep the retained text-box signatures aligned with the restored authored
    // style, mirroring TS retainFigTextBoxes after import.
    let signatures: BTreeMap<String, Value> = doc
        .nodes
        .values()
        .filter(|node| node.kind == "text")
        .map(|node| (node.id.clone(), crate::interop::text_layout_signature(node)))
        .collect();
    if let Some(layouts) = doc
        .design_system
        .as_mut()
        .and_then(|system| system.sketch_containers.get_mut("textSourceLayouts"))
        .and_then(Value::as_object_mut)
    {
        for (id, layout) in layouts.iter_mut() {
            if let Some(signature) = signatures.get(id)
                && let Some(entry) = layout.as_object_mut()
            {
                entry.insert("signature".into(), signature.clone());
            }
        }
    }
}
