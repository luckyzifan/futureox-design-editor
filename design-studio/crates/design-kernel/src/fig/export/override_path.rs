use super::{BTreeMap, Document, HashMap, Node, TemplateMember, Value, build_template_lookup};
use crate::components::{Overrides, Property, PropertyKind};

pub(super) fn instance_override_swaps(overrides: &Overrides) -> BTreeMap<String, String> {
    overrides
        .iter()
        .filter_map(|(path, fields)| {
            fields
                .get("swapComponent")
                .and_then(Value::as_str)
                .map(|id| (path.clone(), id.to_string()))
        })
        .collect()
}

fn canonical_template_key(
    doc: &Document,
    templates: &HashMap<&str, HashMap<&str, TemplateMember<'_>>>,
    comp_id: &str,
    target_key: &str,
) -> String {
    let found = templates
        .get(comp_id)
        .and_then(|lookup| lookup.get(target_key).map(|(n, _)| *n))
        .or_else(|| find_template_member(doc, comp_id, target_key));
    found
        .and_then(|n| n.component_key.as_deref().or(Some(n.id.as_str())))
        .unwrap_or(target_key)
        .to_string()
}

fn apply_instance_swap_properties<'a>(
    doc: &'a Document,
    templates: &HashMap<&'a str, HashMap<&'a str, TemplateMember<'a>>>,
    comp_id: &str,
    properties: &BTreeMap<String, Property>,
    values: &BTreeMap<String, Value>,
    include_defaults: bool,
    prefix: &str,
    swaps: &mut BTreeMap<String, String>,
) -> bool {
    let mut progress = false;
    for (prop_id, prop) in properties {
        if prop.kind != PropertyKind::InstanceSwap || prop.unbound {
            continue;
        }
        let val = values
            .get(prop_id)
            .or_else(|| include_defaults.then_some(&prop.default_value))
            .and_then(Value::as_str);
        let Some(swapped_id) = val else {
            continue;
        };
        if !doc
            .nodes
            .get(swapped_id)
            .is_some_and(|n| n.component.is_some())
        {
            continue;
        }
        for target_key in std::iter::once(&prop.target_key).chain(prop.also_targets.iter()) {
            if target_key.is_empty() {
                continue;
            }
            let canonical = canonical_template_key(doc, templates, comp_id, target_key);
            let full_path = if prefix.is_empty() {
                canonical
            } else {
                format!("{prefix}/{canonical}")
            };
            if !swaps.contains_key(&full_path) {
                swaps.insert(full_path, swapped_id.to_string());
                progress = true;
            }
        }
    }
    progress
}

/// Build the complete effective component-swap map for an instance, combining
/// explicit `swapComponent` overrides, root `InstanceSwap` component property
/// assignments/defaults, and nested `overrides[*].propertyValues` assignments
/// (via a bounded fixed-point pass matching `import-fig-components.ts`).
pub(super) fn resolve_instance_swaps<'a, F>(
    doc: &'a Document,
    templates: &HashMap<&'a str, HashMap<&'a str, TemplateMember<'a>>>,
    root_comp_id: &str,
    property_values: &BTreeMap<String, Value>,
    overrides: &Overrides,
    mut props_of: F,
) -> BTreeMap<String, String>
where
    F: FnMut(&str) -> Option<BTreeMap<String, Property>>,
{
    let mut swaps = instance_override_swaps(overrides);
    let effective_root = swaps
        .get("$root")
        .cloned()
        .unwrap_or_else(|| root_comp_id.to_owned());
    if let Some(props) = props_of(&effective_root) {
        apply_instance_swap_properties(
            doc,
            templates,
            &effective_root,
            &props,
            property_values,
            true,
            "",
            &mut swaps,
        );
    }
    let has_nested_prop_values = overrides
        .values()
        .any(|fields| fields.get("propertyValues").is_some_and(Value::is_object));
    if !has_nested_prop_values {
        return swaps;
    }
    for _ in 0..8 {
        let mut progress = false;
        for (path, fields) in overrides {
            let Some(raw_vals) = fields.get("propertyValues").and_then(Value::as_object) else {
                continue;
            };
            let Some((_, target)) =
                resolve_override_template_cached(doc, templates, root_comp_id, path, &swaps)
            else {
                continue;
            };
            let Some(nested_comp) = swaps
                .get(path)
                .map(String::as_str)
                .or_else(|| target.instance.as_ref().map(|i| i.component_id.as_str()))
                .map(str::to_owned)
            else {
                continue;
            };
            let Some(props) = props_of(&nested_comp) else {
                continue;
            };
            let nested_values: BTreeMap<String, Value> = raw_vals
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            let prefix = if path == "$root" { "" } else { path.as_str() };
            if apply_instance_swap_properties(
                doc,
                templates,
                &nested_comp,
                &props,
                &nested_values,
                false,
                prefix,
                &mut swaps,
            ) {
                progress = true;
            }
        }
        if !progress {
            break;
        }
    }
    swaps
}

fn find_template_member<'a>(doc: &'a Document, comp_id: &str, key: &str) -> Option<&'a Node> {
    let root = doc.nodes.get(comp_id)?;
    let mut stack: Vec<&str> = root.children.iter().map(String::as_str).collect();
    while let Some(cid) = stack.pop() {
        let child = doc.nodes.get(cid)?;
        if child.component_key.as_deref() == Some(key) || child.id == key {
            return Some(child);
        }
        if child.instance.is_none() {
            stack.extend(child.children.iter().map(String::as_str));
        }
    }
    None
}

pub(super) fn resolve_override_template_cached<'a>(
    doc: &'a Document,
    templates: &HashMap<&'a str, HashMap<&'a str, TemplateMember<'a>>>,
    root_comp_id: &str,
    key_path: &str,
    swaps: &BTreeMap<String, String>,
) -> Option<(Vec<&'a Node>, &'a Node)> {
    if key_path == "$root" {
        let root = doc.nodes.get(root_comp_id)?;
        return Some((Vec::new(), root));
    }
    let segments: Vec<&str> = key_path.split('/').collect();
    let mut cur_comp = swaps
        .get("$root")
        .map(String::as_str)
        .unwrap_or(root_comp_id);
    doc.nodes.get(cur_comp)?;
    let mut path = Vec::with_capacity(segments.len());
    let mut target = doc.nodes.get(cur_comp)?;
    for (idx, seg) in segments.iter().enumerate() {
        target = if let Some(lookup) = templates.get(cur_comp) {
            lookup.get(seg).map(|(node, _)| *node)?
        } else {
            find_template_member(doc, cur_comp, seg)?
        };
        path.push(target);
        if idx + 1 < segments.len() {
            // A nested `swapComponent` override changes which component
            // owns the next path segment; the template instance's old
            // default component must not be searched.
            let prefix = segments[..=idx].join("/");
            cur_comp = match swaps.get(&prefix) {
                Some(swapped) => swapped.as_str(),
                None => target.instance.as_ref()?.component_id.as_str(),
            };
        }
    }
    Some((path, target))
}

pub(super) fn resolve_override_template_lazy<'a>(
    doc: &'a Document,
    templates: &mut HashMap<&'a str, HashMap<&'a str, TemplateMember<'a>>>,
    root_comp_id: &str,
    key_path: &str,
    swaps: &BTreeMap<String, String>,
) -> Option<(Vec<&'a Node>, &'a Node)> {
    if key_path == "$root" {
        let root = doc.nodes.get(root_comp_id)?;
        return Some((Vec::new(), root));
    }
    let segments: Vec<&str> = key_path.split('/').collect();
    let mut cur_comp = swaps
        .get("$root")
        .map(String::as_str)
        .unwrap_or(root_comp_id);
    doc.nodes.get(cur_comp)?;
    let mut path = Vec::with_capacity(segments.len());
    let mut target = doc.nodes.get(cur_comp)?;
    for (idx, seg) in segments.iter().enumerate() {
        let lookup = templates
            .entry(doc.nodes.get(cur_comp)?.id.as_str())
            .or_insert_with(|| build_template_lookup(doc, cur_comp));
        target = lookup.get(seg).map(|(node, _)| *node)?;
        path.push(target);
        if idx + 1 < segments.len() {
            let prefix = segments[..=idx].join("/");
            cur_comp = match swaps.get(&prefix) {
                Some(swapped) => swapped.as_str(),
                None => target.instance.as_ref()?.component_id.as_str(),
            };
        }
    }
    Some((path, target))
}
