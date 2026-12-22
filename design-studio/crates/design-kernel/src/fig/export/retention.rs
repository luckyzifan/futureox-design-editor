use super::{FigExporter, Node};
use crate::fig::face::Name;
use crate::font::{TextParagraph, TextStyle};
use crate::math::Point;
use crate::scene::{Effect, Network};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap};

#[derive(Default)]
pub(super) struct ExportRetention {
    pub text_weights: BTreeMap<String, Vec<Option<f32>>>,
    pub text_paragraph_fixed: BTreeMap<String, (f64, f64, Option<f64>)>,
    pub effect_flags: BTreeMap<String, String>,
    pub network_handles: BTreeMap<String, BTreeMap<usize, u8>>,
    pub network_handle_count: usize,
}

pub(super) fn predicted_entry_weight(entry: &Value) -> Option<f32> {
    let mut predicted = entry
        .get("fontName")
        .and_then(|name| name.get("style"))
        .and_then(Value::as_str)
        .and_then(super::super::style_weight);
    if let Some(value) = entry
        .get("fontVariations")
        .and_then(Value::as_array)
        .and_then(|axes| {
            axes.iter().find(|axis| {
                axis.get("axisTag").and_then(Value::as_u64)
                    == Some(u64::from(u32::from_be_bytes(*b"wght")))
                    || axis.get("axisName").and_then(Value::as_str) == Some("wght")
            })
        })
        .and_then(|axis| axis.get("value"))
        .and_then(Value::as_f64)
        .filter(|value| (1. ..=1000.).contains(value))
    {
        predicted = Some(value as f32);
    }
    predicted
}

impl FigExporter<'_> {
    pub(super) fn retain_paragraph(
        &mut self,
        node_key: Option<&str>,
        run_index: usize,
        paragraph: &TextParagraph,
        run_line_height: Option<f64>,
    ) {
        if paragraph.minimum_line_height <= 0. && paragraph.maximum_line_height <= 0. {
            return;
        }
        let Some(node_key) = node_key else {
            return;
        };
        let key = format!("{node_key}:{run_index}");
        if self.retention.text_paragraph_fixed.len() < 1024
            || self.retention.text_paragraph_fixed.contains_key(&key)
        {
            self.retention.text_paragraph_fixed.insert(
                key,
                (
                    paragraph.minimum_line_height,
                    paragraph.maximum_line_height,
                    run_line_height,
                ),
            );
        } else {
            self.note_fidelity("text-paragraph-retention-truncated");
        }
    }

    pub(super) fn retain_text_fields_meta(
        &mut self,
        node_key: Option<&str>,
        node: &Node,
        style: &TextStyle,
        base: &Name,
        m: &Map<String, Value>,
        predicted_run_weights: &[Option<f32>],
    ) {
        let Some(node_key) = node_key else {
            return;
        };
        let layer_variation = m
            .get("fontVariations")
            .and_then(Value::as_array)
            .and_then(|axes| {
                axes.iter().find(|axis| {
                    axis.get("axisTag").and_then(Value::as_u64)
                        == Some(u64::from(u32::from_be_bytes(*b"wght")))
                        || axis.get("axisName").and_then(Value::as_str) == Some("wght")
                })
            })
            .and_then(|axis| axis.get("value"))
            .and_then(Value::as_f64)
            .filter(|value| (1. ..=1000.).contains(value))
            .map(|value| value as f32);
        let predicted_layer = layer_variation
            .unwrap_or_else(|| super::super::style_weight(base.style.as_str()).unwrap_or(400.0));
        let layer_mismatch = (predicted_layer - style.weight).abs() > 0.0001;
        let run_mismatch = node.text_runs.iter().enumerate().any(|(index, run)| {
            let predicted = predicted_run_weights.get(index).copied().flatten();
            match (run.weight, predicted) {
                (None, None) => false,
                (Some(actual), Some(predicted)) => (actual - predicted).abs() > 0.0001,
                _ => true,
            }
        });
        if !(layer_mismatch || run_mismatch) {
            return;
        }
        if self.retention.text_weights.len() < 512
            || self.retention.text_weights.contains_key(node_key)
        {
            let mut values = Vec::with_capacity(node.text_runs.len() + 1);
            values.push(Some(style.weight));
            values.extend(node.text_runs.iter().map(|run| run.weight));
            self.retention.text_weights.insert(node_key.to_owned(), values);
        } else {
            self.note_fidelity("text-weight-retention-truncated");
        }
    }

    pub(super) fn retain_effect_flags(&mut self, gid: (u32, u32), effects: &[Effect]) {
        for (index, effect) in effects.iter().enumerate() {
            let sketch_shadow =
                effect.kind == "shadow" && effect.show_shadow_behind_node.is_none();
            if !(effect.sketch_backdrop
                || effect.shadow_knockout
                || effect.sketch_shadow_offset
                || sketch_shadow)
            {
                continue;
            }
            let mut flags = String::with_capacity(4);
            if effect.sketch_backdrop {
                flags.push('b');
            }
            if effect.shadow_knockout {
                flags.push('k');
            }
            if effect.sketch_shadow_offset {
                flags.push('o');
            }
            if effect.kind == "shadow" {
                flags.push(match effect.show_shadow_behind_node {
                    Some(true) => 't',
                    Some(false) => 'f',
                    None => 'n',
                });
            }
            let key = format!("{}:{}:{index}", gid.0, gid.1);
            if self.retention.effect_flags.len() < 1024
                || self.retention.effect_flags.contains_key(&key)
            {
                self.retention.effect_flags.insert(key, flags);
            } else {
                self.note_fidelity("effect-flag-retention-truncated");
            }
        }
    }

    /// Retain edge handle presence that FIG's vertex-relative offsets collapse.
    /// A zero offset (or omitted handle) both encode to (0, 0); only the
    /// source presence distinction changes our single-handle quadratic path.
    pub(super) fn retain_network_handles(&mut self, gid: (u32, u32), net: &Network) {
        const LIMIT: usize = 2048;
        let vertices: HashMap<&str, Point> = net
            .vertices
            .iter()
            .map(|v| (v.id.as_str(), Point::new(v.x, v.y)))
            .collect();
        let mut lost = BTreeMap::new();
        for (index, edge) in net.edges.iter().enumerate() {
            let (Some(&from), Some(&to)) = (
                vertices.get(edge.from.as_str()),
                vertices.get(edge.to.as_str()),
            ) else {
                continue;
            };
            let offset = |control: Option<Point>, base: Point| -> (f64, f64) {
                let delta = control.map_or(Point::new(0., 0.), |point| point - base);
                (f64::from(delta.x as f32), f64::from(delta.y as f32))
            };
            let (ax, ay) = offset(edge.c1, from);
            let (bx, by) = offset(edge.c2, to);
            let curved = ax != 0. || ay != 0. || bx != 0. || by != 0.;
            let expected = (edge.c1.is_some(), edge.c2.is_some());
            if expected.0 != curved || expected.1 != curved {
                lost.insert(index, u8::from(expected.0) | (u8::from(expected.1) << 1));
            }
        }
        if lost.is_empty() {
            return;
        }
        if self.retention.network_handle_count + lost.len() > LIMIT {
            self.note_fidelity("network-handle-retention-truncated");
            return;
        }
        self.retention.network_handle_count += lost.len();
        self.retention
            .network_handles
            .insert(format!("{}:{}", gid.0, gid.1), lost);
    }
}
