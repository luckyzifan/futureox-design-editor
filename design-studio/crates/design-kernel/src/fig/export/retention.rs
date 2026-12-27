use super::attribution::{insert_affected, AffectedNote};
use super::{FigExporter, Node};
use crate::fig::face::Name;
use crate::font::{TextParagraph, TextStyle};
use crate::math::Point;
use crate::scene::{Effect, Network};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};

const MAX_RETAINED_ANIMATIONS_BYTES: usize = 56 * 1024;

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
    pub animations: Option<Value>,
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

fn effect_fidelity_notes(effect: &Effect) -> Vec<&'static str> {
    let mut out = Vec::new();
    if effect.kind != "color-controls"
        && effect
            .color_controls
            .as_ref()
            .is_some_and(|controls| !controls.is_identity())
    {
        out.push("color-controls-not-expressible-in-fig");
    }
    if effect.kind == "glass"
        && let Some(glass) = &effect.glass
    {
        if glass.material.is_some() {
            out.push("glass-material-not-expressible-in-fig");
        }
        if glass.tint_color.is_some() {
            out.push("glass-tint-not-expressible-in-fig");
        }
    }
    if effect.kind == "texture"
        && effect
            .texture
            .as_ref()
            .is_some_and(|texture| texture.noise.is_some())
    {
        out.push("texture-noise-not-expressible-in-fig");
    }
    out
}

fn json_effect_fidelity_notes(effect: &Value) -> Vec<&'static str> {
    serde_json::from_value::<Effect>(effect.clone())
        .map(|parsed| effect_fidelity_notes(&parsed))
        .unwrap_or_default()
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
            Err(()) => self.note_fidelity("variable-collection-retention-truncated", "designSystem.collections", None),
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
                self.note_fidelity("text-local-auto-line-box-retained-for-futureox", "textStyle", Some(&n.id));
            } else {
                self.note_fidelity("text-line-box-retention-truncated", "textStyle", Some(&n.id));
            }
        }
    }

    /// Retain authored animation clips in bounded `meta.json` under
    /// `futureox_animations`, mapping node/page references to the archive's
    /// GUID keys. Clips are kept whole so a partial clip never changes timing.
    pub(super) fn retain_document_animations(&mut self) {
        if self.doc.animations.is_empty() {
            return;
        }
        fn remap_source_nodes(value: &mut Value, guids: &HashMap<String, (u32, u32)>) -> bool {
            match value {
                Value::Array(items) => items
                    .iter_mut()
                    .all(|item| remap_source_nodes(item, guids)),
                Value::Object(map) => {
                    if let Some(source) = map.get_mut("sourceNodeId") {
                        let Some(id) = source.as_str().and_then(|id| guids.get(id)) else {
                            return false;
                        };
                        *source = json!(format!("{}:{}", id.0, id.1));
                    }
                    map.values_mut()
                        .all(|item| remap_source_nodes(item, guids))
                }
                _ => true,
            }
        }
        let key_for = |guids: &HashMap<String, (u32, u32)>, id: &str| -> Option<String> {
            guids
                .get(id)
                .map(|guid| format!("{}:{}", guid.0, guid.1))
        };
        let mut clips = Vec::new();
        let mut total = 0usize;
        let mut truncated = false;
        for clip in &self.doc.animations {
            let Ok(mut value) = serde_json::to_value(clip) else {
                truncated = true;
                continue;
            };
            let Some(object) = value.as_object_mut() else {
                truncated = true;
                continue;
            };
            let Some(page) = object
                .get("pageId")
                .and_then(Value::as_str)
                .and_then(|id| key_for(&self.node_guids, id))
            else {
                truncated = true;
                continue;
            };
            object.insert("pageId".into(), json!(page));
            let mut valid = true;
            if let Some(tracks) = object.get_mut("tracks").and_then(Value::as_array_mut) {
                for track in tracks {
                    let Some(node) = track
                        .get("nodeId")
                        .and_then(Value::as_str)
                        .and_then(|id| key_for(&self.node_guids, id))
                    else {
                        valid = false;
                        break;
                    };
                    if let Some(track) = track.as_object_mut() {
                        track.insert("nodeId".into(), json!(node));
                    }
                }
            } else {
                valid = false;
            }
            if valid
                && let Some(motion) = object.get_mut("motion").and_then(Value::as_object_mut)
            {
                for field in ["pathTrims", "textAnimations"] {
                    let Some(entries) = motion.get_mut(field).and_then(Value::as_array_mut) else {
                        continue;
                    };
                    for entry in entries {
                        let Some(node) = entry
                            .get("nodeId")
                            .and_then(Value::as_str)
                            .and_then(|id| key_for(&self.node_guids, id))
                        else {
                            valid = false;
                            break;
                        };
                        if let Some(entry) = entry.as_object_mut() {
                            entry.insert("nodeId".into(), json!(node));
                        }
                    }
                    if !valid {
                        break;
                    }
                }
            }
            if valid {
                valid = remap_source_nodes(&mut value, &self.node_guids);
            }
            if !valid {
                truncated = true;
                continue;
            }
            let Ok(size) = serde_json::to_vec(&value).map(|bytes| bytes.len()) else {
                truncated = true;
                continue;
            };
            if total + size > MAX_RETAINED_ANIMATIONS_BYTES {
                truncated = true;
                break;
            }
            total += size;
            clips.push(value);
        }
        if truncated {
            self.note_fidelity("document-animation-tracks-retention-truncated", "animations", None);
        }
        if !clips.is_empty() {
            self.retention.animations = Some(json!({
                "version": 1,
                "clips": clips,
            }));
        }
    }

    /// Record authored effect and document properties the FIG wire cannot
    /// carry so they are never omitted without a fidelity note.
    pub(super) fn note_unrepresentable_export_features(&mut self) {
        let mut notes = BTreeSet::new();
        let mut affected = BTreeSet::new();
        let mut record = |note: &str, property: &str, node: &Node| {
            super::insert_fidelity_note(&mut notes, note);
            insert_affected(&mut affected, AffectedNote::node(note, property, &node.id, &node.name, &self.page_index));
        };
        let mut ids: Vec<&String> = self.doc.nodes.keys().collect();
        ids.sort();
        for id in ids {
            let node = &self.doc.nodes[id];
            for effect in &node.effects {
                for note in effect_fidelity_notes(effect) {
                    record(note, "effects", node);
                }
            }
            if let Some(instance) = &node.instance {
                for (path, fields) in &instance.overrides {
                    if let Some(effects) = fields.get("effects").and_then(Value::as_array) {
                        for effect in effects {
                            for note in json_effect_fidelity_notes(effect) {
                                record(note, &format!("instance.overrides.{path}.effects"), node);
                            }
                        }
                    }
                }
            }
        }
        if let Some(system) = &self.doc.design_system {
            for (id, style) in &system.styles {
                for effect in &style.effects {
                    for note in effect_fidelity_notes(effect) {
                        super::insert_fidelity_note(&mut notes, note);
                        insert_affected(&mut affected, AffectedNote::document(note, &format!("designSystem.styles.{id}.effects")));
                    }
                }
                if style.kind == "effect"
                    && let Some(effects) = style.value.as_array()
                {
                    for effect in effects {
                        for note in json_effect_fidelity_notes(effect) {
                            super::insert_fidelity_note(&mut notes, note);
                            insert_affected(&mut affected, AffectedNote::document(note, &format!("designSystem.styles.{id}.value")));
                        }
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
                insert_affected(&mut affected, AffectedNote::document("extended-variable-collection-not-expressible-in-fig", "designSystem.collections"));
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
                insert_affected(&mut affected, AffectedNote::document("variable-collection-overrides-not-expressible-in-fig", "designSystem.collections"));
            }
        }
        if !self.doc.animations.is_empty() {
            super::insert_fidelity_note(
                &mut notes,
                "document-animation-tracks-not-expressible-in-fig",
            );
            for page in &self.doc.pages {
                if self.doc.animations.iter().any(|clip| clip.page_id == page.id) {
                    insert_affected(&mut affected, AffectedNote::page("document-animation-tracks-not-expressible-in-fig", "animations", &page.id, &page.name));
                }
            }
            if affected.iter().all(|entry| entry.note_code != "document-animation-tracks-not-expressible-in-fig") {
                insert_affected(&mut affected, AffectedNote::document("document-animation-tracks-not-expressible-in-fig", "animations"));
            }
        }
        for note in notes {
            super::insert_fidelity_note(&mut self.fidelity_notes, &note);
        }
        for entry in affected {
            insert_affected(&mut self.fidelity_affected, entry);
        }
    }

    pub(super) fn retain_paragraph(
        &mut self,
        node_key: Option<&str>,
        node: &Node,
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
            self.note_fidelity("text-paragraph-retention-truncated", "textRuns", Some(&node.id));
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
            self.note_fidelity("text-weight-retention-truncated", "textStyle", Some(&node.id));
        }
    }

    pub(super) fn retain_effect_flags(&mut self, gid: (u32, u32), node_id: &str, effects: &[Effect]) {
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
                self.note_fidelity("effect-flag-retention-truncated", "effects", Some(node_id));
            }
        }
    }

    /// Retain edge handle presence that FIG's vertex-relative offsets collapse.
    /// A zero offset (or omitted handle) both encode to (0, 0); only the
    /// source presence distinction changes our single-handle quadratic path.
    pub(super) fn retain_network_handles(&mut self, gid: (u32, u32), node_id: &str, net: &Network) {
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
            self.note_fidelity("network-handle-retention-truncated", "network", Some(node_id));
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
        let mut pending_notes: Vec<(&'static str, &'static str, Option<String>)> = Vec::new();
        for (id, node) in &self.doc.nodes {
            if entries.len() >= 4096 {
                pending_notes.push(("node-property-retention-truncated", "nodes", Some(id.clone())));
                break;
            }
            let Some(&gid) = self.node_guids.get(id) else { continue };
            let mut fields = Map::new();
            if node.path_offset != 0. {
                fields.insert("pathOffset".into(), serde_json::json!(node.path_offset));
                pending_notes.push(("pathOffset-retained-for-futureox", "pathOffset", Some(id.clone())));
            }
            if let Some(pose) = node.spatial.as_ref().and_then(|spatial| spatial.pose.as_ref())
                && let Some(extrusion) = &pose.extrusion
            {
                fields.insert(
                    "extrusion".into(),
                    serde_json::to_value(extrusion).unwrap_or(Value::Null),
                );
                pending_notes.push(("extrusion-retained-for-futureox", "spatial.pose.extrusion", Some(id.clone())));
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
                    pending_notes.push(("reverseFlow-retained-for-futureox", "layout.reverseFlow", Some(id.clone())));
                }
                if matches!(layout.stacking_order, Some(crate::layout::StackingOrder::LastOnTop)) {
                    pending_notes.push(("stackingOrder-retained-for-futureox", "layout.stackingOrder", Some(id.clone())));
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
                    pending_notes.push(("relativeSizing-retained-for-futureox", "sizing", Some(id.clone())));
                }
            }
            if node.text_runs.iter().any(|run| run.baseline_offset.is_some()) {
                let offsets: Vec<Value> = node
                    .text_runs
                    .iter()
                    .map(|run| run.baseline_offset.map_or(Value::Null, |value| serde_json::json!(value)))
                    .collect();
                fields.insert("baselineOffsets".into(), Value::Array(offsets));
                pending_notes.push(("baselineOffset-retained-for-futureox", "textRuns", Some(id.clone())));
            }
            let mut glass_effects = Map::new();
            for (index, effect) in node.effects.iter().enumerate().take(64) {
                if effect.kind == "glass"
                    && let Some(glass) = &effect.glass
                    && (glass.material.is_some() || glass.tint_color.is_some())
                {
                    let mut entry = Map::new();
                    if let Some(material) = &glass.material {
                        entry.insert("material".into(), serde_json::json!(material));
                    }
                    if let Some(tint) = &glass.tint_color {
                        entry.insert("tintColor".into(), serde_json::json!(tint));
                    }
                    glass_effects.insert(index.to_string(), Value::Object(entry));
                }
            }
            if !glass_effects.is_empty() {
                fields.insert("glassEffects".into(), Value::Object(glass_effects));
            }
            if !fields.is_empty() {
                entries.insert(format!("{}:{}", gid.0, gid.1), Value::Object(fields));
            }
        }
        for (note, property, node_id) in pending_notes {
            self.note_fidelity(note, property, node_id.as_deref());
        }
        self.retention.node_properties = entries;
    }

}
