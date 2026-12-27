//! Sketch symbol-instance binding reconciliation during component expansion.
//! Keeps placement swatch bindings aligned with appended instance fills and
//! prevents removed master backgrounds or shortened text runs from leaving
//! dangling binding paths.
use crate::components::Overrides;
use crate::design_system::{DesignSystem, Modes, ParsedStyleCache, resolve_node_with_cache};
use crate::scene::{Document, Node};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

fn is_sketch_placement_paint_binding(key: &str) -> bool {
    key.starts_with("fills.") || key.starts_with("strokes.")
}

/// Merge `placement.bindings` into `$root` overrides before `apply_overrides`.
/// For Sketch `symbolInstance` placements, `placement.fills` (tint/container
/// fills) are appended after `apply_overrides` and `placement.strokes` are not
/// materialized on the instance root, so paint swatch bindings are deferred
/// instead of being evaluated prematurely against the master's empty arrays.
pub(super) fn merge_placement_bindings(
    source: &Document,
    template: &Node,
    placement: &Node,
    overrides: &mut Overrides,
    root_key: &str,
) -> Result<(), String> {
    if placement.bindings.is_empty() {
        return Ok(());
    }
    let sketch_instance = crate::interop::sketch_binding(source, placement, "instanceOf").is_some();
    let root_overrides_fills = overrides
        .get(root_key)
        .is_some_and(|fields| fields.contains_key("fills"));
    let mut to_merge = Vec::new();
    for (key, value) in &placement.bindings {
        if sketch_instance
            && is_sketch_placement_paint_binding(key)
            && !(root_overrides_fills && key.starts_with("fills."))
        {
            continue;
        }
        to_merge.push((key, value));
    }
    if to_merge.is_empty() {
        return Ok(());
    }
    let mut merged = match overrides
        .get(root_key)
        .and_then(|fields| fields.get("bindings"))
    {
        Some(Value::Object(map)) => map.clone(),
        Some(_) => return Err("Invalid instance override".into()),
        None => template
            .bindings
            .iter()
            .map(|(key, value)| (key.clone(), Value::String(value.clone())))
            .collect(),
    };
    for (key, value) in to_merge {
        merged.insert(key.clone(), Value::String(value.clone()));
    }
    overrides
        .entry(root_key.to_owned())
        .or_default()
        .insert("bindings".into(), Value::Object(merged));
    Ok(())
}

fn fill_binding_index(path: &str) -> Option<(usize, &str)> {
    let rest = path.strip_prefix("fills.")?;
    let (index, tail) = rest.split_once('.')?;
    let index = index.parse::<usize>().ok()?;
    Some((index, tail))
}

fn fill_slot_exists(n: &Node, index: usize, tail: &str) -> bool {
    let Some(paint) = n.fills.get(index) else {
        return false;
    };
    if let Some(rest) = tail.strip_prefix("stops.") {
        let mut parts = rest.split('.');
        let Some(stop_idx) = parts.next().and_then(|p| p.parse::<usize>().ok()) else {
            return false;
        };
        return stop_idx < paint.stops.len()
            && matches!((parts.next(), parts.next()), (Some("color"), None));
    }
    matches!(tail, "color" | "opacity")
}

/// Remove Sketch master background fills when `includeBackgroundColorInInstance`
/// is false and remap/prune any `fills.*` bindings that referenced them.
pub(super) fn strip_excluded_master_background(
    source: &Document,
    template: &Node,
    root_overrides: Option<&BTreeMap<String, Value>>,
    n: &mut Node,
) {
    if crate::interop::sketch_binding(
        source,
        template,
        "sketchIncludeBackgroundInInstance",
    ) != Some("false")
    {
        return;
    }
    if crate::interop::sketch_binding(source, template, "sketchSymbolBackground") == Some("true") {
        let mut index_map: BTreeMap<usize, usize> = BTreeMap::new();
        let mut kept = Vec::with_capacity(n.fills.len());
        for (old_idx, paint) in std::mem::take(&mut n.fills).into_iter().enumerate() {
            if paint.id != crate::interop::SKETCH_SYMBOL_BACKGROUND {
                index_map.insert(old_idx, kept.len());
                kept.push(paint);
            }
        }
        n.fills = kept;
        let old_bindings = std::mem::take(&mut n.bindings);
        for (key, value) in old_bindings {
            if let Some((old_idx, tail)) = fill_binding_index(&key) {
                if let Some(&new_idx) = index_map.get(&old_idx)
                    && fill_slot_exists(n, new_idx, tail)
                {
                    n.bindings.insert(format!("fills.{new_idx}.{tail}"), value);
                }
            } else {
                n.bindings.insert(key, value);
            }
        }
    } else if !root_overrides.is_some_and(|f| f.contains_key("fills")) {
        n.fills.clear();
        n.bindings.retain(|key, _| !key.starts_with("fills."));
    }
}

/// Append Sketch `symbolInstance` container/tint fills onto `n`, then re-attach
/// and resolve any swatch bindings from `placement.bindings` at their shifted
/// fill indices.
pub(super) fn append_sketch_instance_fills(
    n: &mut Node,
    placement: &Node,
    system: Option<&DesignSystem>,
    modes: &Modes,
    styles: &mut ParsedStyleCache,
) -> Result<(), String> {
    for paint in &mut n.fills {
        if paint.id != crate::interop::SKETCH_SYMBOL_BACKGROUND {
            paint.id = crate::interop::SKETCH_MASTER_STYLE_FILL.into();
        }
    }
    let mut appended: Vec<(usize, usize)> = Vec::new();
    for (old_idx, paint) in placement.fills.iter().enumerate() {
        if !matches!(
            paint.id.as_str(),
            crate::interop::SKETCH_SYMBOL_BACKGROUND | crate::interop::SKETCH_MASTER_STYLE_FILL
        ) {
            let new_idx = n.fills.len();
            n.fills.push(paint.clone());
            appended.push((old_idx, new_idx));
        }
    }
    if appended.is_empty() || placement.bindings.is_empty() {
        return Ok(());
    }
    let mut attached: BTreeSet<String> = BTreeSet::new();
    for (key, var_id) in &placement.bindings {
        let Some((old_idx, tail)) = fill_binding_index(key) else {
            continue;
        };
        let Some(&(_, new_idx)) = appended.iter().find(|&&(src, _)| src == old_idx) else {
            continue;
        };
        if fill_slot_exists(n, new_idx, tail) {
            let remapped = format!("fills.{new_idx}.{tail}");
            n.bindings.insert(remapped.clone(), var_id.clone());
            attached.insert(remapped);
        }
    }
    if attached.is_empty() {
        return Ok(());
    }
    resolve_node_with_cache(
        system,
        n,
        modes,
        |_| true,
        |path| !attached.contains(path),
        styles,
        true,
    )
}

/// Mask and prune template bindings invalidated by an instance override:
/// - `text` overrides (without explicit `textRuns` / `bindings`) can shorten
///   `n.text_runs`, leaving higher `textRuns.<i>.*` template bindings out of
///   range (for example Sketch `stringValue` overriding multi-run or emptying
///   text to `""`).
/// - `styleRefs` overrides (without explicit `bindings`) supersede template
///   bindings in the overridden style domain, so drop those masked bindings
///   from the materialized node to keep repeated resolution idempotent.
pub(super) fn reconcile_overridden_bindings(
    n: &mut Node,
    fields: Option<&BTreeMap<String, Value>>,
    binding_mask: &mut Option<BTreeSet<String>>,
) {
    let Some(fields) = fields else {
        return;
    };
    if fields.contains_key("bindings") {
        return;
    }
    if fields.contains_key("text") && !fields.contains_key("textRuns") {
        let run_count = n.text_runs.len();
        let stale: Vec<String> = n
            .bindings
            .keys()
            .filter(|key| {
                key.strip_prefix("textRuns.")
                    .and_then(|rest| rest.split('.').next())
                    .and_then(|idx| idx.parse::<usize>().ok())
                    .is_some_and(|idx| idx >= run_count)
            })
            .cloned()
            .collect();
        if !stale.is_empty() {
            let mask = binding_mask.get_or_insert_with(BTreeSet::new);
            for key in stale {
                n.bindings.remove(&key);
                mask.insert(key);
            }
        }
    }
    if fields.contains_key("styleRefs")
        && let Some(mask) = binding_mask.as_ref()
    {
        n.bindings.retain(|path, _| {
            let mut current = Some(path.as_str());
            while let Some(prefix) = current {
                if mask.contains(prefix) {
                    return false;
                }
                current = prefix.rfind('.').map(|at| &prefix[..at]);
            }
            true
        });
    }
}
