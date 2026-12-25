//! Variant-axis variable binding validation, selection and override remapping.
use super::{
    ComponentSets, Instance, Overrides, PropertyKind, Templates, effective_properties_indexed,
    effective_properties_with_template, variant_members,
};
use crate::design_system::Modes;
use crate::scene::{Document, Node};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// Component references form a second graph. Follow direct instances, nested
/// override swaps and executable instance-swap property values so cycles are
/// rejected before materialization would fail on an oversized expansion.
pub(super) fn validate_component_cycles<'d>(
    d: &'d Document,
    sets: &ComponentSets<'d>,
    templates: &Templates<'d>,
) -> Result<(), String> {
    fn override_component<'d>(
        d: &'d Document,
        templates: &Templates<'d>,
        owner_node: &str,
        instance: &'d Instance,
        path: &str,
        fields: &'d BTreeMap<String, Value>,
    ) -> Option<&'d str> {
        if let Some(swapped) = fields.get("swapComponent").and_then(Value::as_str)
            && d.nodes.get(swapped).is_some_and(|n| n.component.is_some())
        {
            return Some(swapped);
        }
        if path == "$root" {
            return Some(instance.component_id.as_str());
        }
        if let Some(target) = d.nodes.values().find_map(|n| {
            let origin = n.instance_origin.as_ref()?;
            if origin.owner.as_str() != owner_node || origin.key.as_str() != path {
                return None;
            }
            n.instance.as_ref().map(|i| i.component_id.as_str())
        }) {
            return Some(target);
        }
        let mut component_id = instance.component_id.as_str();
        let mut parts = path.split('/').peekable();
        while let Some(part) = parts.next() {
            let keys = templates.get(component_id)?;
            let node = keys.get(part).and_then(|node_id| d.nodes.get(*node_id))?;
            let nested = node.instance.as_ref()?;
            if parts.peek().is_none() {
                return Some(nested.component_id.as_str());
            }
            component_id = nested.component_id.as_str();
        }
        None
    }
    fn visit<'d>(
        d: &'d Document,
        sets: &ComponentSets<'d>,
        templates: &Templates<'d>,
        id: &str,
        visiting: &mut BTreeSet<String>,
        done: &mut BTreeSet<String>,
    ) -> Result<(), String> {
        if done.contains(id) {
            return Ok(());
        }
        if visiting.len() >= 32 || !visiting.insert(id.into()) {
            return Err("Cyclic component dependency".into());
        }
        let keys = templates.get(id).ok_or("Missing component node")?;
        for node in keys.values() {
            let Some(i) = &d.nodes[node].instance else {
                continue;
            };
            visit(d, sets, templates, &i.component_id, visiting, done)?;
            for (path, fields) in &i.overrides {
                if let Some(target) = fields.get("swapComponent").and_then(Value::as_str)
                    && d.nodes.get(target).is_some_and(|n| n.component.is_some())
                {
                    visit(d, sets, templates, target, visiting, done)?;
                }
                if let Some(values) = fields.get("propertyValues").and_then(Value::as_object)
                    && let Some(target) = override_component(d, templates, *node, i, path, fields)
                {
                    let props = effective_properties_indexed(d, sets, target)?;
                    for (property, value) in values {
                        if props
                            .get(property)
                            .is_some_and(|p| p.kind == PropertyKind::InstanceSwap)
                            && let Some(target) = value.as_str().filter(|id| {
                                d.nodes.get(*id).is_some_and(|n| n.component.is_some())
                            })
                        {
                            visit(d, sets, templates, target, visiting, done)?;
                        }
                    }
                }
            }
            if !i.property_values.is_empty() {
                let target_keys = templates
                    .get(i.component_id.as_str())
                    .ok_or("Missing component node")?;
                let props =
                    effective_properties_with_template(d, sets, target_keys, &i.component_id)?;
                for (property, value) in &i.property_values {
                    if props
                        .get(property)
                        .is_some_and(|p| p.kind == PropertyKind::InstanceSwap)
                        && let Some(target) = value
                            .as_str()
                            .filter(|id| d.nodes.get(*id).is_some_and(|n| n.component.is_some()))
                    {
                        visit(d, sets, templates, target, visiting, done)?;
                    }
                }
            }
        }
        for p in effective_properties_with_template(d, sets, keys, id)?.values() {
            if p.kind == PropertyKind::InstanceSwap {
                visit(
                    d,
                    sets,
                    templates,
                    p.default_value.as_str().unwrap(),
                    visiting,
                    done,
                )?
            }
        }
        visiting.remove(id);
        done.insert(id.into());
        Ok(())
    }
    let mut done = BTreeSet::new();
    for n in d.nodes.values().filter(|n| n.component.is_some()) {
        visit(d, sets, templates, &n.id, &mut BTreeSet::new(), &mut done)?
    }
    Ok(())
}

/// Variant axis bindings belong to component instances and must name an axis
/// on the selected main component. Override-scoped bindings can target nested
/// instances whose axes are validated when the override is resolved.
pub(super) fn validate_variant_bindings(
    d: &Document,
    bindings: &BTreeMap<String, String>,
    component_id: Option<&str>,
    require_instance_axis: bool,
) -> Result<(), String> {
    for (path, var_id) in bindings {
        let Some(axis) = crate::design_system::component_variant_path(path) else {
            continue;
        };
        if let Some(system) = d.design_system.as_ref() {
            let variable = system
                .variables
                .get(var_id)
                .ok_or("Missing bound variable")?;
            if !crate::design_system::binding_accepts(path, &variable.kind) {
                return Err("Variable/property type mismatch".into());
            }
        } else if require_instance_axis && d.design_system.is_none() {
            return Err("Bindings require a design system".into());
        }
        if require_instance_axis {
            let component_id = component_id.ok_or("Variant binding requires an instance")?;
            let axes = d
                .nodes
                .get(component_id)
                .and_then(|n| n.component.as_ref())
                .map(|c| &c.variants)
                .ok_or("Missing main component")?;
            if !axes.contains_key(axis) {
                return Err("Unknown variant axis".into());
            }
        }
    }
    Ok(())
}
const BOOLEAN_VARIANT_PAIRS: [(&str, &str); 3] = [
    ("true", "false"),
    ("on", "off"),
    ("yes", "no"),
];

fn boolean_variant_pair(axis_values: &[&str]) -> Option<(&'static str, &'static str)> {
    let unique: BTreeSet<&str> = axis_values.iter().copied().collect();
    if unique.len() != 2 {
        return None;
    }
    let normalized: Vec<String> = unique
        .into_iter()
        .map(|value| value.trim().to_ascii_lowercase())
        .collect();
    BOOLEAN_VARIANT_PAIRS
        .iter()
        .copied()
        .find(|(on, off)| normalized.iter().any(|v| v == on) && normalized.iter().any(|v| v == off))
}

/// Whether a resolved variable value names a variant axis value. String values
/// match exactly; numbers compare numerically (and canonical decimals); booleans
/// match case-insensitive standard Figma/Sketch 2-value toggle pairs
/// (`True`/`False`, `On`/`Off`, `Yes`/`No`).
fn variant_value_matches(
    axis_value: &str,
    kind: &str,
    value: &Value,
    axis_values: Option<&[&str]>,
) -> bool {
    match kind {
        "string" => value.as_str().is_some_and(|text| text == axis_value),
        "number" => value.as_f64().filter(|n| n.is_finite()).is_some_and(|n| {
            let trimmed = axis_value.trim();
            !trimmed.is_empty()
                && (trimmed
                    .parse::<f64>()
                    .ok()
                    .filter(|parsed| parsed.is_finite())
                    .is_some_and(|parsed| parsed == n)
                    || crate::design_system::number_variable_text(n) == axis_value)
        }),
        "boolean" => value.as_bool().is_some_and(|flag| {
            let trimmed = axis_value.trim();
            if let Some(choices) = axis_values {
                let Some((on, off)) = boolean_variant_pair(choices) else {
                    return false;
                };
                return trimmed.eq_ignore_ascii_case(if flag { on } else { off });
            }
            if flag {
                trimmed.eq_ignore_ascii_case("true")
                    || trimmed.eq_ignore_ascii_case("on")
                    || trimmed.eq_ignore_ascii_case("yes")
            } else {
                trimmed.eq_ignore_ascii_case("false")
                    || trimmed.eq_ignore_ascii_case("off")
                    || trimmed.eq_ignore_ascii_case("no")
            }
        }),
        _ => false,
    }
}

/// Select the variant member targeted by all compatible variant-axis bindings.
/// Unmatched values leave the authored selection unchanged; other axes break
/// ties the same way manual variant switching does.
pub(super) fn resolve_variant_target_component(
    doc: &Document,
    sets: &ComponentSets<'_>,
    component_id: &str,
    bindings: &BTreeMap<String, String>,
    modes: &Modes,
) -> Result<String, String> {
    let mut current = component_id.to_string();
    let Some(system) = doc.design_system.as_ref() else {
        return Ok(current);
    };
    for (path, variable_id) in bindings {
        let Some(axis) = crate::design_system::component_variant_path(path) else {
            continue;
        };
        let variable = system
            .variables
            .get(variable_id)
            .ok_or("Missing bound variable")?;
        if !crate::design_system::binding_accepts(path, &variable.kind) {
            return Err("Variable/property type mismatch".into());
        }
        let value = crate::design_system::resolved_value_in_modes(system, variable_id, modes)?;
        let Some(set) = sets.get(current.as_str()) else {
            continue;
        };
        let current_variants = doc
            .nodes
            .get(&current)
            .and_then(|node| node.component.as_ref())
            .map(|component| component.variants.clone())
            .unwrap_or_default();
        let members = variant_members(doc, set)?;
        let axis_values: Vec<&str> = members
            .iter()
            .filter_map(|member| {
                member
                    .component
                    .as_ref()?
                    .variants
                    .get(axis)
                    .map(String::as_str)
            })
            .collect();
        let mut best: Option<(String, usize)> = None;
        for member in members {
            let Some(component) = member.component.as_ref() else {
                continue;
            };
            let Some(axis_value) = component.variants.get(axis) else {
                continue;
            };
            if !variant_value_matches(axis_value, &variable.kind, &value, Some(&axis_values)) {
                continue;
            }
            let score = component
                .variants
                .iter()
                .filter(|(key, value)| {
                    key.as_str() != axis
                        && current_variants
                            .get(key.as_str())
                            .is_some_and(|previous| previous == *value)
                })
                .count();
            if best.as_ref().is_none_or(|(_, top)| score > *top) {
                best = Some((member.id.clone(), score));
            }
        }
        if let Some((target, _)) = best {
            current = target;
        }
    }
    Ok(current)
}

fn collect_template_paths<'a>(
    doc: &'a Document,
    root: &str,
    out: &mut Vec<(String, String, &'a Node)>,
    depth: usize,
) -> Result<(), String> {
    if depth > 32 {
        return Err("Component template depth exceeded".into());
    }
    let Some(root_node) = doc.nodes.get(root) else {
        return Err("Missing component node".into());
    };
    fn walk<'a>(
        doc: &'a Document,
        node: &'a Node,
        prefix: &str,
        out: &mut Vec<(String, String, &'a Node)>,
        depth: usize,
    ) -> Result<(), String> {
        if depth > 32 {
            return Err("Component template depth exceeded".into());
        }
        let mut occurrences: BTreeMap<String, usize> = BTreeMap::new();
        for child_id in &node.children {
            let child = doc.nodes.get(child_id).ok_or("Missing component node")?;
            let label = format!("{}:{}", child.kind, child.name);
            let index = *occurrences.get(&label).unwrap_or(&0);
            occurrences.insert(label.clone(), index + 1);
            let path = format!("{prefix}/{label}#{index}");
            let key = child
                .component_key
                .as_deref()
                .unwrap_or(child.id.as_str())
                .to_string();
            out.push((path.clone(), key, child));
            if child.instance.is_none() {
                walk(doc, child, &path, out, depth + 1)?;
            }
        }
        Ok(())
    }
    walk(doc, root_node, "", out, 0)
}

/// Map override paths between two variant definitions by matching layer
/// structure (`kind:name` occurrence path), including nested instance layers.
pub(super) fn build_variant_key_map(
    doc: &Document,
    old_root: &str,
    new_root: &str,
    old_prefix: &str,
    new_prefix: &str,
    out: &mut BTreeMap<String, String>,
    depth: usize,
) -> Result<(), String> {
    if depth > 8 {
        return Ok(());
    }
    let mut old_paths = Vec::new();
    let mut new_paths = Vec::new();
    collect_template_paths(doc, old_root, &mut old_paths, 0)?;
    collect_template_paths(doc, new_root, &mut new_paths, 0)?;
    let new_by_path: BTreeMap<&str, &(String, String, &Node)> = new_paths
        .iter()
        .map(|entry| (entry.0.as_str(), entry))
        .collect();
    let new_keys: BTreeSet<&str> = new_paths
        .iter()
        .flat_map(|(_, key, node)| [key.as_str(), node.id.as_str()])
        .collect();
    for (path, old_key, old_node) in old_paths {
        let Some((_new_path, new_key, new_node)) = new_by_path.get(path.as_str()) else {
            if new_keys.contains(old_key.as_str()) {
                out.entry(format!("{old_prefix}{old_key}"))
                    .or_insert_with(|| format!("{old_prefix}{old_key}"));
            }
            continue;
        };
        let old_full = format!("{old_prefix}{old_key}");
        let new_full = format!("{new_prefix}{new_key}");
        out.entry(old_full.clone())
            .or_insert_with(|| new_full.clone());
        if old_node.id != old_key {
            out.entry(format!("{old_prefix}{}", old_node.id))
                .or_insert_with(|| new_full.clone());
        }
        if let (Some(old_instance), Some(new_instance)) = (&old_node.instance, &new_node.instance) {
            let old_inner = old_instance.component_id.as_str();
            let new_inner = new_instance.component_id.as_str();
            if doc.nodes.contains_key(old_inner) && doc.nodes.contains_key(new_inner) {
                build_variant_key_map(
                    doc,
                    old_inner,
                    new_inner,
                    &format!("{old_full}/"),
                    &format!("{new_full}/"),
                    out,
                    depth + 1,
                )?;
            }
        }
    }
    Ok(())
}

pub(super) fn remap_override_keys(
    overrides: &Overrides,
    key_map: &BTreeMap<String, String>,
) -> Overrides {
    let mut out = Overrides::new();
    for (path, fields) in overrides {
        let mapped = if path == "$root" {
            path.clone()
        } else {
            key_map.get(path).cloned().unwrap_or_else(|| path.clone())
        };
        out.entry(mapped).or_default().extend(fields.clone());
    }
    out
}

pub(super) fn remap_outer_override_keys(
    outer: &Overrides,
    root_key: &str,
    key_map: &BTreeMap<String, String>,
) -> Overrides {
    let prefix = format!("{root_key}/");
    let mut out = Overrides::new();
    for (path, fields) in outer {
        let mapped = if let Some(suffix) = path.strip_prefix(&prefix) {
            let suffix = key_map
                .get(suffix)
                .cloned()
                .unwrap_or_else(|| suffix.to_string());
            format!("{prefix}{suffix}")
        } else {
            path.clone()
        };
        out.entry(mapped).or_default().extend(fields.clone());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::resolve;
    use serde_json::json;

    #[test]
    fn issue_6978_variant_value_matches_standard_boolean_pairs_strictly() {
        for (pair, on, off) in [
            (["True", "False"], "True", "False"),
            (["true", "false"], "true", "false"),
            (["On", "Off"], "On", "Off"),
            (["ON", "off"], "ON", "off"),
            (["Yes", "No"], "Yes", "No"),
            ([" yes ", " no "], " yes ", " no "),
        ] {
            assert!(variant_value_matches(on, "boolean", &json!(true), Some(&pair)));
            assert!(!variant_value_matches(on, "boolean", &json!(false), Some(&pair)));
            assert!(variant_value_matches(off, "boolean", &json!(false), Some(&pair)));
            assert!(!variant_value_matches(off, "boolean", &json!(true), Some(&pair)));
        }

        // Direct calls without axis choices match standard Figma/Sketch boolean tokens.
        assert!(variant_value_matches("On", "boolean", &json!(true), None));
        assert!(variant_value_matches("Off", "boolean", &json!(false), None));
        assert!(variant_value_matches("Yes", "boolean", &json!(true), None));
        assert!(variant_value_matches("No", "boolean", &json!(false), None));
        assert!(!variant_value_matches("On", "boolean", &json!(false), None));

        // Strictly reject non-2-value or non-boolean axes when axis choices are provided.
        for bad_choices in [
            vec!["On", "Off", "Auto"],
            vec!["Yes", "No", "Maybe"],
            vec!["True", "False", "Mixed"],
            vec!["On", "Idle"],
            vec!["On", "False"],
            vec!["On"],
            vec!["On", "on", "Off"],
        ] {
            assert!(
                !variant_value_matches("On", "boolean", &json!(true), Some(&bad_choices)),
                "unexpected match for {bad_choices:?}"
            );
            assert!(
                !variant_value_matches("Yes", "boolean", &json!(true), Some(&bad_choices)),
                "unexpected match for {bad_choices:?}"
            );
            assert!(
                !variant_value_matches("True", "boolean", &json!(true), Some(&bad_choices)),
                "unexpected match for {bad_choices:?}"
            );
        }
    }

    fn boolean_variant_doc(axis: &str, values: &[(&str, &str)], active_flag: bool) -> Document {
        let mut nodes = serde_json::Map::new();
        let mut set_children = Vec::new();
        for (idx, (val, color)) in values.iter().enumerate() {
            let member_id = format!("m{idx}");
            let chip_id = format!("c{idx}");
            nodes.insert(
                chip_id.clone(),
                json!({
                    "id": chip_id,
                    "kind": "rectangle",
                    "name": "Chip",
                    "componentKey": "chip",
                    "width": 40,
                    "height": 20,
                    "fills": [{"id": format!("f{idx}"), "kind": "solid", "color": color, "opacity": 1, "visible": true, "angle": 90, "stops": [], "fit": "cover", "blend": "normal"}]
                }),
            );
            nodes.insert(
                member_id.clone(),
                json!({
                    "id": member_id,
                    "kind": "frame",
                    "name": format!("{axis}={val}"),
                    "width": 60,
                    "height": 30,
                    "children": [chip_id],
                    "component": {"variants": {axis: val}, "properties": {}}
                }),
            );
            set_children.push(member_id);
        }
        nodes.insert(
            "set".into(),
            json!({
                "id": "set",
                "kind": "section",
                "name": "Switch",
                "width": 200,
                "height": 100,
                "componentSet": true,
                "children": set_children
            }),
        );
        nodes.insert(
            "inst".into(),
            json!({
                "id": "inst",
                "kind": "frame",
                "name": "Switch Instance",
                "width": 60,
                "height": 30,
                "bindings": {format!("componentVariants.{axis}"): "flag"},
                "instance": {"componentId": "m0", "overrides": {}, "propertyValues": {}}
            }),
        );
        serde_json::from_value(json!({
            "schemaVersion": 39,
            "id": "doc-6978",
            "name": "Boolean Variant Binding",
            "designSystem": {
                "collections": {"modes": {"name": "Modes", "modes": ["Default"], "defaultMode": "Default"}},
                "activeModes": {"modes": "Default"},
                "variables": {"flag": {"name": "isActive", "collection": "modes", "kind": "boolean", "values": {"Default": active_flag}}}
            },
            "pages": [{"id": "p1", "name": "Page 1", "children": ["set", "inst"], "background": "#ffffff"}],
            "nodes": nodes
        }))
        .unwrap()
    }

    #[test]
    fn issue_6978_resolve_switches_on_off_yes_no_true_false_and_skips_3_value_axes() {
        for (axis, off, on) in [
            ("Active", "Off", "On"),
            ("Selected", "No", "Yes"),
            ("Enabled", "False", "True"),
        ] {
            let mut doc = boolean_variant_doc(axis, &[(off, "#9ca3af"), (on, "#22c55e")], true);
            doc.validate().unwrap();
            resolve(&mut doc).unwrap();
            assert_eq!(
                doc.nodes["inst"].instance.as_ref().unwrap().component_id,
                "m1",
                "expected {axis}={on} for true"
            );
            let child = doc
                .nodes
                .values()
                .find(|n| n.instance_origin.as_ref().is_some_and(|o| o.owner == "inst"))
                .expect("materialized chip");
            assert_eq!(child.fills[0].color, "#22c55e");

            let mut off_doc =
                boolean_variant_doc(axis, &[(off, "#9ca3af"), (on, "#22c55e")], false);
            resolve(&mut off_doc).unwrap();
            assert_eq!(
                off_doc.nodes["inst"].instance.as_ref().unwrap().component_id,
                "m0",
                "expected {axis}={off} for false"
            );
        }

        // 3-value axis ("Off", "On", "Auto") is NOT a boolean toggle pair and must stay unchanged.
        let mut three_val = boolean_variant_doc(
            "State",
            &[("Off", "#9ca3af"), ("On", "#22c55e"), ("Auto", "#3b82f6")],
            true,
        );
        three_val.validate().unwrap();
        resolve(&mut three_val).unwrap();
        assert_eq!(
            three_val.nodes["inst"].instance.as_ref().unwrap().component_id,
            "m0"
        );
    }
}
