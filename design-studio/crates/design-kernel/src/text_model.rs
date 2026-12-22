//! Document-level text model: re-exports authored text value types from
//! `futureox-design-model` and binds scene-level validation and `TextMetrics`.
pub use futureox_design_model::text_types::*;

use crate::path::Path;
use crate::scene::{Document, Node};
use std::collections::BTreeMap;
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
                let bindings = entry.get("bindings");
                let raw = bindings
                    .and_then(|b| b.get("sketchSourceFonts"))
                    .and_then(serde_json::Value::as_str);
                if let Some(source) = raw.and_then(|raw| serde_json::from_str(raw).ok()) {
                    names.insert(id.clone(), source);
                } else if let Some(raw) = bindings
                    .and_then(|b| b.get(SOURCE_WEIGHT_AXES_BINDING))
                    .and_then(serde_json::Value::as_str)
                    && let Some(node) = document.nodes.get(id)
                    && let Some(source) =
                        crate::fig::weight::WeightSlots::retained_source_names_from_raw(raw, node)
                {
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
        if let Some(source) = SketchSourceNames::from_bindings(&node.bindings)
            .or_else(|| crate::fig::weight::WeightSlots::retained_source_names(node))
        {
            names.insert(node.id.clone(), source);
        }
    }
    names
}

enum GraphemeBoundaries<'a> {
    Ascii(&'a str),
    Unicode {
        graphemes: unicode_segmentation::Graphemes<'a>,
        boundary: usize,
    },
}

impl<'a> GraphemeBoundaries<'a> {
    fn new(text: &'a str) -> Self {
        if text.is_ascii() {
            Self::Ascii(text)
        } else {
            Self::Unicode {
                graphemes: text.graphemes(true),
                boundary: 0,
            }
        }
    }

    /// Monotonic membership check for cumulative UTF-16 grapheme boundaries.
    fn contains(&mut self, target: usize) -> bool {
        match self {
            Self::Ascii(text) => {
                let bytes = text.as_bytes();
                if target > bytes.len() {
                    return false;
                }
                target == 0
                    || target == bytes.len()
                    || !(bytes[target - 1] == b'\r' && bytes[target] == b'\n')
            }
            Self::Unicode {
                graphemes,
                boundary,
            } => {
                if target < *boundary {
                    return false;
                }
                while *boundary < target {
                    let Some(cluster) = graphemes.next() else {
                        return false;
                    };
                    *boundary += cluster.encode_utf16().count();
                }
                *boundary == target
            }
        }
    }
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
    if node.text.encode_utf16().count() > crate::capacity::text_code_units_limit() || node.text_runs.len() > 4096 {
        return Err("Text budget exceeded".into());
    }
    if node.text_runs.is_empty() {
        return Ok(());
    }
    let mut boundaries = GraphemeBoundaries::new(&node.text);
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
            || !boundaries.contains(run.start)
            || !boundaries.contains(run.end)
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
                .baseline_offset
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn node_with_runs(text: &str, runs: serde_json::Value) -> Node {
        serde_json::from_value(json!({
            "id": "t",
            "kind": "text",
            "width": 100.,
            "height": 20.,
            "text": text,
            "textRuns": runs
        }))
        .unwrap()
    }

    fn run(start: usize, end: usize) -> serde_json::Value {
        json!({"start": start, "end": end})
    }

    #[test]
    fn grapheme_boundary_cursor_matches_unicode_segmentation() {
        for text in [
            "",
            "abc",
            "\r\n",
            "a\r\nb",
            "\r\n\x00\r\n",
            "e\u{301}",
            "a\u{1F469}\u{200D}\u{1F4BB}b",
            "\u{1F1FA}\u{1F1F8}",
            "e\u{301}\r\n\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}x",
            "\u{0915}\u{094D}\u{0937}",
        ] {
            let mut boundaries = std::collections::BTreeSet::from([0]);
            let mut at = 0;
            for cluster in text.graphemes(true) {
                at += cluster.encode_utf16().count();
                boundaries.insert(at);
            }
            let mut cursor = GraphemeBoundaries::new(text);
            let total = text.encode_utf16().count();
            for pos in 0..=total + 2 {
                assert_eq!(
                    cursor.contains(pos),
                    boundaries.contains(&pos),
                    "text {text:?} boundary at {pos}"
                );
            }
        }
    }

    #[test]
    fn validates_crlf_as_one_grapheme_cluster() {
        assert!(
            validate_node(&node_with_runs(
                "a\r\nb",
                json!([run(0, 1), run(1, 3), run(3, 4)])
            ))
            .is_ok()
        );
        for invalid in [json!([run(0, 2)]), json!([run(1, 2)]), json!([run(2, 4)])] {
            assert_eq!(
                validate_node(&node_with_runs("a\r\nb", invalid)).unwrap_err(),
                "Invalid text style range or grapheme boundary"
            );
        }
        assert!(validate_node(&node_with_runs("\r\n", json!([run(0, 2)]))).is_ok());
        assert!(validate_node(&node_with_runs("\r\n", json!([run(0, 1)]))).is_err());
        assert!(validate_node(&node_with_runs("\r\n", json!([run(1, 2)]))).is_err());
    }

    #[test]
    fn validates_combining_and_zwj_clusters_as_atomic_boundaries() {
        let combining = "e\u{301}x";
        assert!(validate_node(&node_with_runs(combining, json!([run(0, 1)]))).is_err());
        assert!(validate_node(&node_with_runs(combining, json!([run(1, 3)]))).is_err());
        assert!(validate_node(&node_with_runs(combining, json!([run(0, 2), run(2, 3)]))).is_ok());

        let zwj = "a\u{1F469}\u{200D}\u{1F4BB}b";
        assert!(validate_node(&node_with_runs(zwj, json!([run(0, 2)]))).is_err());
        assert!(validate_node(&node_with_runs(zwj, json!([run(1, 3)]))).is_err());
        assert!(validate_node(&node_with_runs(zwj, json!([run(1, 5)]))).is_err());
        assert!(validate_node(&node_with_runs(zwj, json!([run(2, 6)]))).is_err());
        assert!(
            validate_node(&node_with_runs(
                zwj,
                json!([run(0, 1), run(1, 6), run(6, 7)])
            ))
            .is_ok()
        );
    }

    #[test]
    fn rejects_overlong_out_of_range_and_non_monotonic_runs() {
        for invalid in [
            json!([run(0, 4)]),
            json!([run(2, 4)]),
            json!([run(3, 4)]),
            json!([run(4, 5)]),
            json!([run(1, 3), run(2, 3)]),
            json!([run(1, 2), run(0, 1)]),
            json!([run(0, 2), run(0, 2)]),
            json!([run(2, 2)]),
            json!([run(2, 1)]),
        ] {
            assert_eq!(
                validate_node(&node_with_runs("abc", invalid)).unwrap_err(),
                "Invalid text style range or grapheme boundary"
            );
        }
        assert!(validate_node(&node_with_runs("abc", json!([run(0, 3)]))).is_ok());
        assert!(validate_node(&node_with_runs("abc", json!([run(0, 1), run(1, 2)]))).is_ok());
    }

    #[test]
    fn paragraph_validation_error_precedes_range_checks_in_run_order() {
        let invalid_paragraph = json!({"align": "middle"});
        let node = node_with_runs(
            "abc",
            json!([{"start": 0, "end": 9, "paragraph": invalid_paragraph}]),
        );
        assert_eq!(validate_node(&node).unwrap_err(), "Invalid paragraph style");

        let node = node_with_runs(
            "abc",
            json!([
                {"start": 0, "end": 9},
                {"start": 0, "end": 1, "paragraph": invalid_paragraph}
            ]),
        );
        assert_eq!(
            validate_node(&node).unwrap_err(),
            "Invalid text style range or grapheme boundary"
        );

        let node = node_with_runs(
            "abc",
            json!([{"start": 0, "end": 3, "paragraph": {"align": "center"}}]),
        );
        assert!(validate_node(&node).is_ok());
    }
}
