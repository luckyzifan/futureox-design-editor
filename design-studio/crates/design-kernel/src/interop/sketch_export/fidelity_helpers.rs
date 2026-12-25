//! Sketch export fidelity helpers for symbol instances, materialized override
//! reconciliation, container fills, and empty ("No Symbol") instance slots.
use super::{
    ExportedImages, Result, SKETCH_INSTANCE_TINT, SKETCH_MASTER_STYLE_FILL,
    SKETCH_SYMBOL_BACKGROUND, sketch_binding,
};
use crate::scene::{Document, Node, Paint};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

const MATERIALIZED_OVERRIDE_FIELDS: &[&str] = &[
    "width",
    "height",
    "transform",
    "fontSize",
    "textStyle",
    "textRuns",
    "text",
    "radii",
    "cornerRadius",
    "strokes",
    "strokeWeights",
    "effects",
    "layout",
    "sizing",
];

fn same_run_style(a: &crate::font::TextRun, b: &crate::font::TextRun) -> bool {
    a.color == b.color
        && a.underline == b.underline
        && a.italic == b.italic
        && a.strikethrough == b.strikethrough
        && a.link == b.link
        && a.font_id == b.font_id
        && a.font_size == b.font_size
        && a.weight == b.weight
        && a.letter_spacing == b.letter_spacing
        && a.line_height == b.line_height
        && a.baseline_offset == b.baseline_offset
        && a.text_case == b.text_case
        && a.paragraph == b.paragraph
        && a.variations == b.variations
        && a.features == b.features
}

fn coalesce_text_runs(runs: &[crate::font::TextRun]) -> Vec<crate::font::TextRun> {
    let mut out: Vec<crate::font::TextRun> = Vec::with_capacity(runs.len());
    for run in runs {
        if run.end <= run.start {
            continue;
        }
        if let Some(prev) = out.last_mut()
            && prev.end == run.start
            && same_run_style(prev, run)
        {
            prev.end = run.end;
            continue;
        }
        out.push(run.clone());
    }
    out
}

/// True when `child.text_runs` differs from `template.text_runs` only because
/// replacing `template.text` with `child.text` adjusted UTF-16 run offsets
/// (without authoring any run-level style overrides).
fn text_runs_only_reconciled_from_template(template: &Node, child: &Node) -> bool {
    if child.text == template.text {
        return false;
    }
    let mut reconciled = template.clone();
    crate::mutation::replace_text(&mut reconciled, child.text.clone());
    coalesce_text_runs(&reconciled.text_runs) == coalesce_text_runs(&child.text_runs)
}

fn materialized_path(prefix: &str, template: &Node) -> String {
    let key = template.component_key.as_deref().unwrap_or(&template.id);
    if prefix.is_empty() {
        key.to_owned()
    } else {
        format!("{prefix}/{key}")
    }
}

fn derive_materialized_children(
    doc: &Document,
    children: &[String],
    template_children: &[String],
    prefix: &str,
    existing: &crate::components::Overrides,
    out: &mut crate::components::Overrides,
    depth: usize,
) {
    if depth > 64 {
        return;
    }
    let mut used = BTreeSet::new();
    for (index, child_id) in children.iter().enumerate() {
        let Some(child) = doc.nodes.get(child_id) else {
            continue;
        };
        let (path, template_id) = if let Some(origin) = &child.instance_origin {
            (
                origin.key.clone(),
                doc.nodes.get(&origin.source).map(|_| origin.source.clone()),
            )
        } else {
            let child_key = child.component_key.as_deref().unwrap_or(&child.id);
            let mut matched = None;
            for (i, template_id) in template_children.iter().enumerate() {
                if used.contains(&i) {
                    continue;
                }
                let Some(template) = doc.nodes.get(template_id) else {
                    continue;
                };
                let template_key = template.component_key.as_deref().unwrap_or(&template.id);
                if template_key == child_key || template.id == child.id || template_key == child.id
                {
                    matched = Some(i);
                    break;
                }
            }
            if matched.is_none() {
                for (i, template_id) in template_children.iter().enumerate() {
                    if used.contains(&i) {
                        continue;
                    }
                    if doc
                        .nodes
                        .get(template_id)
                        .is_some_and(|template| template.name == child.name)
                    {
                        matched = Some(i);
                        break;
                    }
                }
            }
            if matched.is_none() && index < template_children.len() && !used.contains(&index) {
                matched = Some(index);
            }
            if let Some(i) = matched {
                used.insert(i);
                let template_id = template_children[i].clone();
                let path = doc
                    .nodes
                    .get(&template_id)
                    .map(|template| materialized_path(prefix, template))
                    .unwrap_or_default();
                (path, Some(template_id))
            } else {
                (String::new(), None)
            }
        };
        let template = template_id.as_deref().and_then(|id| doc.nodes.get(id));
        if let Some(template) = template {
            if !path.is_empty() {
                let child_fields = crate::scene::wire_defaults::materialized(child)
                    .ok()
                    .and_then(|value| value.as_object().cloned())
                    .unwrap_or_default();
                let template_fields = crate::scene::wire_defaults::materialized(template)
                    .ok()
                    .and_then(|value| value.as_object().cloned())
                    .unwrap_or_default();
                let has_text_style_ref_override = existing
                    .get(&path)
                    .and_then(|fields| fields.get("styleRefs"))
                    .and_then(|refs| refs.get("textStyle"))
                    .is_some();
                for field in MATERIALIZED_OVERRIDE_FIELDS {
                    let (Some(child_value), Some(template_value)) =
                        (child_fields.get(*field), template_fields.get(*field))
                    else {
                        continue;
                    };
                    if child_value == template_value
                        || existing
                            .get(&path)
                            .is_some_and(|fields| fields.contains_key(*field))
                        || out
                            .get(&path)
                            .is_some_and(|fields| fields.contains_key(*field))
                    {
                        continue;
                    }
                    if *field == "textRuns"
                        && (text_runs_only_reconciled_from_template(template, child)
                            || (child.instance_origin.is_some() && has_text_style_ref_override))
                    {
                        continue;
                    }
                    out.entry(path.clone())
                        .or_default()
                        .insert((*field).to_owned(), child_value.clone());
                }
            }
            if !child.children.is_empty() {
                derive_materialized_children(
                    doc,
                    &child.children,
                    &template.children,
                    &path,
                    existing,
                    out,
                    depth + 1,
                );
            }
        } else if !child.children.is_empty() {
            derive_materialized_children(
                doc,
                &child.children,
                &[],
                &path,
                existing,
                out,
                depth + 1,
            );
        }
    }
}

pub(super) fn derive_materialized_instance_overrides(
    doc: &Document,
    instance_node: &Node,
    master_id: &str,
    existing: &crate::components::Overrides,
) -> crate::components::Overrides {
    let mut out = crate::components::Overrides::new();
    let Some(master) = doc.nodes.get(master_id) else {
        return out;
    };
    if (instance_node.width - master.width).abs() > 1e-6
        || (instance_node.height - master.height).abs() > 1e-6
    {
        let root = out.entry("$root".to_owned()).or_default();
        if (instance_node.width - master.width).abs() > 1e-6
            && !existing
                .get("$root")
                .is_some_and(|fields| fields.contains_key("width"))
        {
            root.insert("width".into(), json!(instance_node.width));
        }
        if (instance_node.height - master.height).abs() > 1e-6
            && !existing
                .get("$root")
                .is_some_and(|fields| fields.contains_key("height"))
        {
            root.insert("height".into(), json!(instance_node.height));
        }
    }
    derive_materialized_children(
        doc,
        &instance_node.children,
        &master.children,
        "",
        existing,
        &mut out,
        0,
    );
    out.retain(|_, fields| !fields.is_empty());
    out
}

/// True when `n.fills` on a `symbolInstance` is an un-overridden copy of its
/// master's root background fills (e.g. a resolved FIG instance), which
/// already lives on the exported `symbolMaster` and must not be re-emitted as
/// an instance fill.
fn symbol_instance_inherited_master_fills(doc: &Document, n: &Node) -> bool {
    let Some(inst) = n.instance.as_deref() else {
        return false;
    };
    if inst
        .overrides
        .get("$root")
        .is_some_and(|fields| fields.contains_key("fills"))
    {
        return false;
    }
    let Some(master) = doc.nodes.get(&inst.component_id) else {
        return false;
    };
    if sketch_binding(doc, master, concat!("sketch", "IncludeBackgroundInInstance"))
        == Some("false")
    {
        return false;
    }
    !master.fills.is_empty() && master.fills == n.fills
}

/// Decide whether a paint on a `symbolInstance` should be omitted from Sketch's
/// `symbolInstance.style.fills`.
pub(super) fn symbol_instance_omits_fill(doc: &Document, n: &Node, p: &Paint) -> bool {
    if matches!(
        p.id.as_str(),
        SKETCH_SYMBOL_BACKGROUND | SKETCH_MASTER_STYLE_FILL
    ) {
        return true;
    }
    if p.id == SKETCH_INSTANCE_TINT
        || sketch_binding(doc, n, crate::sketch_keys::GHENT_INSTANCE_FILL) == Some("true")
    {
        return false;
    }
    symbol_instance_inherited_master_fills(doc, n)
}

/// True when a `symbolInstance` exports a non-tint container background fill
/// that requires Sketch 2025/2026 (Ghent, version >= 197) semantics so re-import
/// keeps it as a container background rather than a legacy subtree tint.
pub(super) fn symbol_instance_has_ghent_container_fill(doc: &Document, n: &Node) -> bool {
    if n.instance.is_none() || n.fills.is_empty() {
        return false;
    }
    if sketch_binding(doc, n, crate::sketch_keys::GHENT_INSTANCE_FILL) == Some("true") {
        return true;
    }
    n.fills.iter().any(|p| {
        p.id != SKETCH_INSTANCE_TINT && !symbol_instance_omits_fill(doc, n, p)
    })
}

/// True for an empty Sketch "No Symbol" (`symbolID: ""`) slot admitted as an
/// empty group container.
pub(super) fn is_empty_symbol_instance_slot(doc: &Document, n: &Node) -> bool {
    n.instance.is_none()
        && n.kind == "group"
        && n.children.is_empty()
        && sketch_binding(doc, n, "instanceOf") == Some("")
}

pub(super) fn export_empty_symbol_instance_slot(
    n: &Node,
    images: &mut ExportedImages,
    layer: &mut Map<String, Value>,
) -> Result<()> {
    layer.insert("symbolID".into(), json!(""));
    layer.insert("scale".into(), json!(1.));
    layer.insert("preservesSpaceWhenHidden".into(), json!(false));
    let mut values = Vec::new();
    if let Some(raw_stale) = n.bindings.get(crate::sketch_keys::STALE_OVERRIDES)
        && let Ok(stale_entries) = serde_json::from_str::<Vec<Value>>(raw_stale)
    {
        let mut emitted = BTreeSet::new();
        for entry in stale_entries {
            let Some(ov_name) = entry.get("overrideName").and_then(Value::as_str) else {
                continue;
            };
            if !emitted.insert(ov_name.to_owned()) {
                continue;
            }
            let Some(raw_val) = entry.get("value") else {
                continue;
            };
            let exported_val = if ov_name.ends_with("_image")
                && let Some(uri) = raw_val.as_str()
                && let Some((member, _)) = images.image_reference(uri)?
            {
                json!({
                    "_class": "MSJSONFileReference",
                    "_ref_class": "MSImageData",
                    "_ref": member,
                })
            } else {
                raw_val.clone()
            };
            values.push(json!({
                "_class": "overrideValue",
                "overrideName": ov_name,
                "value": exported_val,
            }));
        }
    }
    layer.insert("overrideValues".into(), Value::Array(values));
    Ok(())
}

/// Select the visible rendered image fill for a native Sketch `_image`
/// override (topmost painted image first), falling back to the first image
/// fill when every image fill is hidden so all-hidden overrides keep their
/// historical native reference.
pub(super) fn primary_override_image_uri(fills: &[Paint]) -> Option<&str> {
    fn image_uri(p: &Paint) -> Option<&str> {
        (p.kind == "image").then(|| p.image.as_deref()).flatten()
    }
    fills
        .iter()
        .rev()
        .find_map(|p| (p.visible && p.opacity > 0.).then(|| image_uri(p)).flatten())
        .or_else(|| {
            fills
                .iter()
                .rev()
                .find_map(|p| p.visible.then(|| image_uri(p)).flatten())
        })
        .or_else(|| fills.iter().find_map(image_uri))
}

#[cfg(test)]
#[path = "../issues_6750_6623_tests.rs"]
mod issues_6750_6623_tests;
