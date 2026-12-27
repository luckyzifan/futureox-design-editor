//! Validation for per-node `ExportSetting` presets and Sketch/FIG absolute-size
//! scale-0 metadata lookup (including presets inherited across materialized
//! component instances).

use super::{Document, Node};
use std::collections::HashSet;

fn export_format_fields_for_node<'a>(doc: &'a Document, node: &'a Node) -> Option<&'a str> {
    node.bindings
        .get("sketchExportFormatFields")
        .map(String::as_str)
        .or_else(|| {
            doc.design_system
                .as_ref()?
                .sketch_containers
                .get("nodeMetadata")?
                .get(&node.id)?
                .get("bindings")?
                .get("sketchExportFormatFields")?
                .as_str()
        })
}

fn instance_overrides_export_settings(doc: &Document, owner_id: &str, key: &str) -> bool {
    doc.nodes
        .get(owner_id)
        .and_then(|owner| owner.instance.as_deref())
        .and_then(|inst| inst.overrides.get(key))
        .is_some_and(|fields| fields.contains_key("exportSettings"))
}

/// Look up `sketchExportFormatFields` on `node` or, if absent, walk inherited
/// component/symbol templates (handling both `instance_origin.source` and
/// `instance.component_id`, including swapped nested instances) up to 8 hops,
/// stopping along any branch where the instance explicitly overrode
/// `exportSettings`.
pub(crate) fn export_format_fields_for_node_inherited<'a>(
    doc: &'a Document,
    node: &'a Node,
) -> Option<&'a str> {
    if let Some(raw) = export_format_fields_for_node(doc, node) {
        return Some(raw);
    }
    let mut visited = HashSet::new();
    visited.insert(node.id.as_str());
    let mut stack: Vec<(&'a Node, u8)> = vec![(node, 0)];
    while let Some((current, depth)) = stack.pop() {
        if depth >= 8 {
            continue;
        }
        let mut next_ids: [&'a str; 2] = ["", ""];
        let mut count = 0usize;
        if let Some(origin) = current.instance_origin.as_deref()
            && !instance_overrides_export_settings(doc, &origin.owner, &origin.key)
        {
            next_ids[count] = origin.source.as_str();
            count += 1;
        }
        if let Some(inst) = current.instance.as_deref()
            && !inst
                .overrides
                .get("$root")
                .is_some_and(|fields| fields.contains_key("exportSettings"))
        {
            next_ids[count] = inst.component_id.as_str();
            count += 1;
        }
        for next_id in &next_ids[..count] {
            if next_id.is_empty() || !visited.insert(*next_id) {
                continue;
            }
            let Some(source) = doc.nodes.get(*next_id) else {
                continue;
            };
            if let Some(found) = export_format_fields_for_node(doc, source) {
                return Some(found);
            }
            stack.push((source, depth + 1));
        }
    }
    None
}

/// Sketch and Figma absolute-size presets archive `scale: 0` and keep the size
/// mode in retained source fields (`visibleScaleType` 1 = width, 2 = height).
/// Materialized component instances and instance children inherit `export_settings`
/// from their master template without duplicating `nodeMetadata`, so look up
/// inherited master metadata when the instance did not override `exportSettings`.
pub(super) fn preserved_sketch_absolute_exports(doc: &Document, node: &Node) -> HashSet<usize> {
    let Some(raw) = export_format_fields_for_node_inherited(doc, node) else {
        return HashSet::new();
    };
    let Ok(entries) = serde_json::from_str::<Vec<serde_json::Value>>(raw) else {
        return HashSet::new();
    };
    entries
        .into_iter()
        .filter_map(|entry| {
            let index = entry.get("index")?.as_u64()?;
            let mode = entry.pointer("/fields/visibleScaleType")?.as_u64()?;
            if matches!(mode, 1 | 2) {
                usize::try_from(index).ok()
            } else {
                None
            }
        })
        .collect()
}

fn suffix_has_forbidden(value: &str) -> bool {
    if value
        .chars()
        .any(|c| c.is_control() || "\\:*?\"<>|".contains(c))
    {
        return true;
    }
    if value.contains('/') {
        if value.starts_with('/') || value.contains("//") {
            return true;
        }
        let segments: Vec<&str> = value.split('/').collect();
        for (idx, segment) in segments.iter().enumerate() {
            if *segment == "." || *segment == ".." {
                return true;
            }
            if segment.is_empty() && idx + 1 < segments.len() {
                return true;
            }
        }
    }
    false
}

fn sanitize_format_token(format: &str) -> Option<&str> {
    if !format.is_empty()
        && format.len() <= 16
        && format
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    {
        Some(format)
    } else {
        None
    }
}

/// Validate a single node's `export_settings`, returning a content-free
/// diagnostic identifying the specific unsupported preset or constraint.
pub(super) fn validate_node_export_settings(doc: &Document, n: &Node) -> Result<(), String> {
    if n.export_settings.len() > 16 {
        return Err("Invalid layer export settings (count > 16)".into());
    }
    let mut export_ids = HashSet::new();
    let mut zero_scales = Vec::new();
    for (index, s) in n.export_settings.iter().enumerate() {
        if s.id.is_empty() || s.id.len() > 128 {
            return Err("Invalid layer export settings (preset id)".into());
        }
        if !export_ids.insert(&s.id) {
            return Err("Invalid layer export settings (duplicate preset id)".into());
        }
        if !matches!(
            s.format.as_str(),
            "png"
                | "svg"
                | "jpeg"
                | "jpg"
                | "webp"
                | "avif"
                | "pdf"
                | "pdf-vector"
                | "tiff"
                | "heic"
                | "eps"
        ) {
            return Err(match sanitize_format_token(&s.format) {
                Some(token) => {
                    format!("Invalid layer export settings (unsupported format: {token})")
                }
                None => "Invalid layer export settings (unsupported format)".into(),
            });
        }
        if !s.scale.is_finite() || !(0.0..=128.).contains(&s.scale) {
            return Err("Invalid layer export settings (scale out of range 0..=128)".into());
        }
        if s.suffix.encode_utf16().count() > 80 {
            return Err(
                "Invalid layer export settings (suffix exceeds 80 UTF-16 code units)".into(),
            );
        }
        if suffix_has_forbidden(&s.suffix) {
            return Err(
                "Invalid layer export settings (suffix contains forbidden path or control character)"
                    .into(),
            );
        }
        if s.scale == 0. {
            zero_scales.push(index);
        }
    }
    // Scale 0 is not a native multiplier. It remains valid only as the
    // Sketch/FIG absolute-size sentinel carried with the source fields.
    if !zero_scales.is_empty() {
        let preserved = preserved_sketch_absolute_exports(doc, n);
        if zero_scales.iter().any(|index| !preserved.contains(index)) {
            return Err(
                "Invalid layer export settings (scale=0 without absolute width/height constraint)"
                    .into(),
            );
        }
    }
    Ok(())
}
