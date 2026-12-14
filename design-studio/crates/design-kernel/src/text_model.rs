//! Document-level text model: re-exports authored text value types from
//! `futureox-design-model` and binds scene-level validation and `TextMetrics`.
pub use futureox_design_model::text_types::*;

use crate::path::Path;
use crate::scene::{Document, Node};
use std::collections::{BTreeMap, BTreeSet};
use std::str::FromStr as _;
use std::sync::Arc;
use unicode_segmentation::UnicodeSegmentation;

/// Source font-axis positions shared by format adapters and render metadata.
pub(crate) const SOURCE_WEIGHT_AXES_BINDING: &str = "sourceWeightAxes";

pub fn sketch_source_names_by_node(document: &Document) -> BTreeMap<String, SketchSourceNames> {
    let mut names = BTreeMap::new();
    if let Some(system) = &document.design_system {
        if let Some(metadata) = system
            .sketch_containers
            .get("nodeMetadata")
            .and_then(serde_json::Value::as_object)
        {
            for (id, entry) in metadata {
                let raw = entry
                    .get("bindings")
                    .and_then(|bindings| bindings.get("sketchSourceFonts"))
                    .and_then(serde_json::Value::as_str);
                if let Some(source) = raw.and_then(|raw| serde_json::from_str(raw).ok()) {
                    names.insert(id.clone(), source);
                }
            }
        }
        for (id, source) in &system.font_sources {
            if names.contains_key(id) {
                continue;
            }
            let style = source
                .style
                .as_ref()
                .filter(|name| !source.resolved.contains(name.as_str()))
                .cloned();
            let runs: BTreeMap<String, String> = source
                .runs
                .iter()
                .filter(|(_, name)| !source.resolved.contains(name.as_str()))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            if style.is_none() && runs.is_empty() {
                continue;
            }
            names.insert(
                id.clone(),
                SketchSourceNames {
                    style,
                    runs,
                    fallbacks: Vec::new(),
                },
            );
        }
    }
    for node in document.nodes.values() {
        if node.kind != "text" || names.contains_key(&node.id) {
            continue;
        }
        if let Some(source) = SketchSourceNames::from_bindings(&node.bindings) {
            names.insert(node.id.clone(), source);
        }
    }
    names
}

pub fn validate_node(node: &Node) -> Result<(), String> {
    validate_node_with_color(node, None)
}

pub(crate) fn validate_node_with_color(
    node: &Node,
    color_management: Option<crate::color::ColorSettings>,
) -> Result<(), String> {
    if let Some(style) = &node.text_style {
        style.validate()?;
    }
    if node.text.encode_utf16().count() > 100000 || node.text_runs.len() > 4096 {
        return Err("Text budget exceeded".into());
    }
    if node.text_runs.is_empty() {
        return Ok(());
    }
    let mut boundaries = BTreeSet::from([0]);
    let mut at = 0;
    for cluster in node.text.graphemes(true) {
        at += cluster.encode_utf16().count();
        boundaries.insert(at);
    }
    let mut end = 0;
    for run in &node.text_runs {
        if let Some(p) = &run.paragraph {
            p.validate()?;
        }
        if run.start < end
            || run
                .variations
                .as_deref()
                .is_some_and(|axes| !valid_run_variations(axes))
            || run.features.as_deref().is_some_and(|fs| {
                fs.len() > 16
                    || fs
                        .iter()
                        .any(|f| futureox_design_text::Feature::from_str(f).is_err())
            })
            || run
                .color
                .as_ref()
                .is_some_and(|c| crate::color::pixel(color_management, c, 1.).is_err())
            || run.link.as_ref().is_some_and(|s| {
                s.len() > 4096
                    || s.bytes().any(|b| b < 0x20 || b == 0x7f)
                    || !(s.starts_with("https://")
                        || s.starts_with("http://")
                        || s.starts_with("mailto:"))
            })
            || run.start >= run.end
            || !boundaries.contains(&run.start)
            || !boundaries.contains(&run.end)
            || run.font_id.as_ref().is_some_and(|id| !valid_font_id(id))
            || run
                .font_size
                .is_some_and(|v| !v.is_finite() || !(1. ..=4096.).contains(&v))
            || run
                .weight
                .is_some_and(|v| !v.is_finite() || !(1. ..=1000.).contains(&v))
            || run
                .letter_spacing
                .is_some_and(|v| !v.is_finite() || v.abs() > 1000.)
            || run
                .line_height
                .is_some_and(|v| !v.is_finite() || !(0.1..=10.).contains(&v))
        {
            return Err("Invalid text style range or grapheme boundary".into());
        }
        end = run.end;
    }
    Ok(())
}

/// Text-measurement seam implemented by the font engine's `Fonts`.
pub trait TextMetrics {
    fn measure_text(&self, node: &Node, width: Option<f64>) -> Result<TextSize, String>;
    fn first_text_baseline(&self, node: &Node) -> Result<Option<f64>, String>;
    fn text_outline(&self, node: &Node) -> Result<Arc<Path>, String>;
    fn with_resources(&self, resources: &BTreeMap<String, FontResource>) -> Result<Self, String>
    where
        Self: Sized;
    fn from_resources(resources: &BTreeMap<String, FontResource>) -> Result<Self, String>
    where
        Self: Sized;
}
