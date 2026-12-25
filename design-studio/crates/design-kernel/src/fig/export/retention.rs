use super::{FigExporter, Node};
use crate::fig::face::Name;
use crate::font::{TextParagraph, TextStyle};
use crate::math::Point;
use crate::scene::{Effect, Network};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};

#[derive(Default)]
pub(super) struct ExportRetention {
    pub text_weights: BTreeMap<String, Vec<Option<f32>>>,
    pub local_auto_line_heights: BTreeMap<String, f64>,
    pub text_paragraph_fixed: BTreeMap<String, (f64, f64, Option<f64>)>,
    pub effect_flags: BTreeMap<String, String>,
    pub network_handles: BTreeMap<String, BTreeMap<usize, u8>>,
    pub network_handle_count: usize,
    pub variable_collections: Option<Value>,
    pub node_properties: BTreeMap<String, Value>,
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

fn note_effect_fidelity(notes: &mut BTreeSet<String>, effect: &Effect) {
    if effect.kind != "color-controls"
        && effect
            .color_controls
            .as_ref()
            .is_some_and(|controls| !controls.is_identity())
    {
        super::insert_fidelity_note(notes, "color-controls-not-expressible-in-fig");
    }
    if effect.kind == "glass"
        && let Some(glass) = &effect.glass
    {
        if glass.material.is_some() {
            super::insert_fidelity_note(notes, "glass-material-not-expressible-in-fig");
        }
        if glass.tint_color.is_some() {
            super::insert_fidelity_note(notes, "glass-tint-not-expressible-in-fig");
        }
    }
    if effect.kind == "texture"
        && effect
            .texture
            .as_ref()
            .is_some_and(|texture| texture.noise.is_some())
    {
        super::insert_fidelity_note(notes, "texture-noise-not-expressible-in-fig");
    }
}

fn note_json_effect_fidelity(notes: &mut BTreeSet<String>, effect: &Value) {
    if let Ok(parsed) = serde_json::from_value::<Effect>(effect.clone()) {
        note_effect_fidelity(notes, &parsed);
    }
}

impl FigExporter<'_> {
    /// Retain extended variable collections, sparse overrides, active modes,
    /// and original IDs in bounded meta.json (Figma ignores the unknown key).
    pub(super) fn retain_variable_collections(&mut self) {
        match crate::fig::retention::build_variable_collection_retention(
            self.doc,
            &self.var_col_guids,
            &self.var_guids,
        ) {
            Ok(Some(value)) => self.retention.variable_collections = Some(value),
            Ok(None) => {}
            Err(()) => self.note_fidelity("variable-collection-retention-truncated"),
        }
    }

    pub(super) fn retain_local_auto_line_height(&mut self, n: &Node, style: &TextStyle) {
        // A local Auto line box can use a retained authored ratio even though
        // the FIG Auto wire carries no ratio. Keep native and legacy metrics.
        if !self.legacy_sketch_lines && style.line_height_auto && style.line_box_baseline.is_empty()
            && (0.1..=10.0).contains(&style.line_height)
            && let Some(&(session, local)) = self.node_guids.get(&n.id)
        {
            if self.retention.local_auto_line_heights.len() < 512 {
                self.retention.local_auto_line_heights.insert(format!("{session}:{local}"), style.line_height);
                self.note_fidelity("text-local-auto-line-box-retained-for-futureox");
            } else {
                self.note_fidelity("text-line-box-retention-truncated");
            }
        }
    }

    /// Record authored effect and document properties the FIG wire cannot
    /// carry so they are never omitted without a fidelity note.
    pub(super) fn note_unrepresentable_export_features(&mut self) {
        let mut notes = BTreeSet::new();
        for node in self.doc.nodes.values() {
            for effect in &node.effects {
                note_effect_fidelity(&mut notes, effect);
            }
            if let Some(instance) = &node.instance {
                for fields in instance.overrides.values() {
                    if let Some(effects) = fields.get("effects").and_then(Value::as_array) {
                        for effect in effects {
                            note_json_effect_fidelity(&mut notes, effect);
                        }
                    }
                }
            }
        }
        if let Some(system) = &self.doc.design_system {
            for style in system.styles.values() {
                for effect in &style.effects {
                    note_effect_fidelity(&mut notes, effect);
                }
                if style.kind == "effect"
                    && let Some(effects) = style.value.as_array()
                {
                    for effect in effects {
                        note_json_effect_fidelity(&mut notes, effect);
                    }
                }
            }
            if system
                .collections
                .values()
                .any(|collection| collection.extends_collection_id.is_some())
            {
                super::insert_fidelity_note(
                    &mut notes,
                    "extended-variable-collection-not-expressible-in-fig",
                );
            }
            if system
                .collections
                .values()
                .any(|collection| !collection.overrides.is_empty())
            {
                super::insert_fidelity_note(
                    &mut notes,
                    "variable-collection-overrides-not-expressible-in-fig",
                );
            }
        }
        if !self.doc.animations.is_empty() {
            super::insert_fidelity_note(
                &mut notes,
                "document-animation-tracks-not-expressible-in-fig",
            );
        }
        self.fidelity_notes.extend(notes);
    }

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
            self.retention
                .text_weights
                .insert(node_key.to_owned(), values);
        } else {
            self.note_fidelity("text-weight-retention-truncated");
        }
    }

    pub(super) fn retain_effect_flags(&mut self, gid: (u32, u32), effects: &[Effect]) {
        for (index, effect) in effects.iter().enumerate() {
            let sketch_shadow = effect.kind == "shadow" && effect.show_shadow_behind_node.is_none();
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
    /// Retain authored node properties the FIG wire cannot carry verbatim in
    /// bounded meta.json. Unknown meta keys stay invisible to Figma while our
    /// own readers restore the exact editable model on reopen.
    pub(super) fn retain_node_properties(&mut self) {
        let mut entries = BTreeMap::new();
        for (id, node) in &self.doc.nodes {
            if entries.len() >= 4096 {
                self.note_fidelity("node-property-retention-truncated");
                break;
            }
            let Some(&gid) = self.node_guids.get(id) else { continue };
            let mut fields = Map::new();
            if node.path_offset != 0. {
                fields.insert("pathOffset".into(), serde_json::json!(node.path_offset));
                self.note_fidelity("pathOffset-retained-for-futureox");
            }
            if let Some(pose) = node.spatial.as_ref().and_then(|spatial| spatial.pose.as_ref())
                && let Some(extrusion) = &pose.extrusion
            {
                fields.insert(
                    "extrusion".into(),
                    serde_json::to_value(extrusion).unwrap_or(Value::Null),
                );
                self.note_fidelity("extrusion-retained-for-futureox");
            }
            if let Some(layout) = &node.layout
                && (layout.reverse_flow
                    || matches!(layout.stacking_order, Some(crate::layout::StackingOrder::LastOnTop)))
            {
                fields.insert("reverseFlow".into(), serde_json::json!(layout.reverse_flow));
                fields.insert(
                    "stackingOrder".into(),
                    match layout.stacking_order {
                        Some(order) => serde_json::to_value(order).unwrap_or(Value::Null),
                        None => Value::Null,
                    },
                );
                if layout.reverse_flow {
                    self.note_fidelity("reverseFlow-retained-for-futureox");
                }
                if matches!(layout.stacking_order, Some(crate::layout::StackingOrder::LastOnTop)) {
                    self.note_fidelity("stackingOrder-retained-for-futureox");
                }
            }
            if let Some(sizing) = &node.sizing {
                let width_relative = sizing.width == crate::layout::SizeMode::Relative
                    || sizing.width_ratio.is_some();
                let height_relative = sizing.height == crate::layout::SizeMode::Relative
                    || sizing.height_ratio.is_some();
                if width_relative || height_relative {
                    let mut entry = Map::new();
                    if width_relative {
                        entry.insert(
                            "width".into(),
                            serde_json::to_value(sizing.width).unwrap_or(Value::Null),
                        );
                        if let Some(ratio) = sizing.width_ratio {
                            entry.insert("widthRatio".into(), serde_json::json!(ratio));
                        }
                    }
                    if height_relative {
                        entry.insert(
                            "height".into(),
                            serde_json::to_value(sizing.height).unwrap_or(Value::Null),
                        );
                        if let Some(ratio) = sizing.height_ratio {
                            entry.insert("heightRatio".into(), serde_json::json!(ratio));
                        }
                    }
                    fields.insert("sizing".into(), Value::Object(entry));
                    self.note_fidelity("relativeSizing-retained-for-futureox");
                }
            }
            if node.text_runs.iter().any(|run| run.baseline_offset.is_some()) {
                let offsets: Vec<Value> = node
                    .text_runs
                    .iter()
                    .map(|run| run.baseline_offset.map_or(Value::Null, |value| serde_json::json!(value)))
                    .collect();
                fields.insert("baselineOffsets".into(), Value::Array(offsets));
                self.note_fidelity("baselineOffset-retained-for-futureox");
            }
            if !fields.is_empty() {
                entries.insert(format!("{}:{}", gid.0, gid.1), Value::Object(fields));
            }
        }
        self.retention.node_properties = entries;
    }

}
