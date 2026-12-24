//! Ghent (archive 197) identifies sections and symbol variant sets as groups.
//! The set owns ordered property/value IDs. Components use editable name pairs.
use super::{Document, Error, Map, Node, Result, Value, json, sketch_id};
use std::collections::{BTreeMap, BTreeSet};

const PROPERTIES: &str = "sketchVariantProperties";
const INACTIVE_SPECS: &str = "sketchInactiveVariantSpecs";

type Configuration = BTreeMap<String, String>;

/// Collect native records and resolved editor IDs together. A symbol's own
/// children are its template, never additional members of its parent set.
fn member_records<'a>(
    container: &Node,
    layer: &'a Value,
    nodes: &BTreeMap<String, Node>,
    members: &mut Vec<(String, &'a Value)>,
) -> bool {
    let Some(children) = layer["layers"].as_array() else {
        return container.children.is_empty();
    };
    let mut ok = container.children.len() == children.len();
    for (id, child) in container.children.iter().zip(children) {
        if child["_class"] == "symbolMaster" {
            members.push((id.clone(), child));
        } else if child["_class"] == "group"
            && child["groupBehavior"] == 4
            && let Some(section) = nodes.get(id)
        {
            ok &= member_records(section, child, nodes, members);
        } else {
            ok = false;
        }
    }
    ok
}

fn configurations(layer: &Value, members: &[(String, &Value)]) -> Option<Vec<Configuration>> {
    let properties = layer["variantProperties"].as_array()?;
    if properties.len() > 16 {
        return None;
    }
    let mut axes = BTreeMap::new();
    let mut names = BTreeSet::new();
    let mut ids = BTreeSet::new();
    for property in properties {
        let name = property["name"].as_str()?;
        let id = property["do_objectID"].as_str()?;
        if !crate::components::valid_variant_axis(name)
            || !names.insert(name)
            || id.is_empty()
            || !ids.insert(id)
        {
            return None;
        }
        let mut values = BTreeMap::new();
        let mut value_names = BTreeSet::new();
        for item in property["values"].as_array()? {
            let value = item["name"].as_str()?;
            let id = item["do_objectID"].as_str()?;
            if value.trim().is_empty()
                || value.len() > 128
                || !value_names.insert(value)
                || id.is_empty()
                || !ids.insert(id)
            {
                return None;
            }
            values.insert(id, value);
        }
        axes.insert(id, (name, values));
    }
    let mut seen = BTreeSet::new();
    let mut configurations = Vec::new();
    for (_, master) in members {
        if master["_class"] != "symbolMaster" || axes.is_empty() {
            return None;
        }
        let specs = master["variantSpecs"].as_object()?;
        if specs.len() != axes.len() {
            return None;
        }
        let mut config = Configuration::new();
        for (id, value_id) in specs {
            let (axis, values) = axes.get(id.as_str())?;
            config.insert(
                axis.to_string(),
                values.get(value_id.as_str()?)?.to_string(),
            );
        }
        if !seen.insert(config.clone()) {
            return None;
        }
        configurations.push(config);
    }
    Some(configurations)
}

pub(super) fn import_set(
    set: &mut Node,
    layer: &Value,
    nodes: &mut BTreeMap<String, Node>,
    warnings: &mut Vec<String>,
) {
    let properties = layer["variantProperties"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    set.bindings
        .insert(PROPERTIES.into(), json!(properties).to_string());
    let mut members = Vec::new();
    if member_records(set, layer, nodes, &mut members)
        && let Some(configs) = configurations(layer, &members)
    {
        set.component_set = true;
        for ((id, _), config) in members.iter().zip(configs) {
            if let Some(master) = nodes.get_mut(id) {
                master
                    .component
                    .get_or_insert_with(Default::default)
                    .variants = config;
            }
        }
        return;
    }
    // Sketch permits partially configured or duplicate variants. They cannot
    // be selected through the shared component resolver. Preserve the source
    // configurations and the editable masters without inventing combinations.
    set.component_set = false;
    let mut specs = Map::new();
    for (id, child) in &members {
        if let Some(master) = nodes.get_mut(id) {
            if let Some(component) = &mut master.component {
                component.variants.clear();
            }
            if child["_class"] == "symbolMaster" {
                specs.insert(id.clone(), child["variantSpecs"].clone());
            }
        }
    }
    set.bindings
        .insert(INACTIVE_SPECS.into(), json!(specs).to_string());
    warnings.push("Variant set cannot be switched locally. Original properties and configurations are retained.".into());
}

struct Axis {
    id: String,
    name: String,
    values: Vec<Value>,
    by_name: BTreeMap<String, String>,
}

impl Axis {
    fn new(id: String, name: String) -> Self {
        Self {
            id,
            name,
            values: Vec::new(),
            by_name: BTreeMap::new(),
        }
    }

    fn value(&mut self, name: &str, original_id: Option<&str>) -> String {
        self.by_name
            .entry(name.into())
            .or_insert_with(|| {
                let id = original_id.map(str::to_owned).unwrap_or_else(|| {
                    sketch_id(&json!(["variant-value", self.id, name]).to_string())
                });
                self.values
                    .push(json!({"_class":"variantPropertyValue","do_objectID":id,"name":name}));
                id
            })
            .clone()
    }
}

/// Reconcile the live component names with the original ordered catalog.
/// Keep unused values for retained axes. Never resurrect a deleted axis.
pub(super) fn export(
    doc: &Document,
    node: &Node,
    layer: &mut Map<String, Value>,
    children: &mut [Value],
) -> Result<()> {
    let dormant = node
        .bindings
        .get(INACTIVE_SPECS)
        .filter(|_| !node.component_set);
    let is_set = node.component_set || dormant.is_some();
    layer.insert("groupBehavior".into(), json!(if is_set { 3 } else { 4 }));
    // A section may also carry a native FlexGroupLayout/groupLayout from the
    // stack exporter; never replace it with the section's default layout.
    layer
        .entry("groupLayout".to_owned())
        .or_insert_with(|| json!({"_class":"MSImmutableSectionGroupLayout"}));
    // Preserve an existing clipping behavior (for example a retained graphic
    // or stack-derived value); otherwise project the section's clip state.
    layer
        .entry("clippingBehavior".to_owned())
        .or_insert_with(|| json!(if node.clip { 1 } else { 0 }));
    if !is_set {
        return Ok(());
    }

    let (properties, specs) = catalog(doc, node)?;
    layer.insert("variantProperties".into(), properties);
    apply_specs(children, &specs);
    Ok(())
}

fn apply_specs(children: &mut [Value], specs: &Map<String, Value>) {
    for child in children {
        if child["_class"] == "symbolMaster" {
            let id = child
                .pointer("/userInfo/com.futureox.design-kernel/originalId")
                .and_then(Value::as_str)
                .or_else(|| child["do_objectID"].as_str());
            if let Some(value) = id.and_then(|id| specs.get(id)).filter(|v| !v.is_null()) {
                child["variantSpecs"] = value.clone();
            }
        } else if child["groupBehavior"] == 4
            && let Some(nested) = child["layers"].as_array_mut()
        {
            apply_specs(nested, specs);
        }
    }
}

/// Single codec for full exports and source property transactions.
pub(super) fn catalog(doc: &Document, node: &Node) -> Result<(Value, Map<String, Value>)> {
    let invalid =
        || Error::Unsupported("Invalid Sketch variant set. Save the native document.".into());
    let original = super::sketch_binding(doc, node, PROPERTIES)
        .map(|raw| serde_json::from_str::<Vec<Value>>(raw))
        .transpose()
        .map_err(|_| invalid())?
        .unwrap_or_default();
    if !node.component_set
        && let Some(raw) = super::sketch_binding(doc, node, INACTIVE_SPECS)
    {
        let specs: Map<String, Value> = serde_json::from_str(raw).map_err(|_| invalid())?;
        return Ok((json!(original), specs));
    }
    let members = crate::components::variant_members(doc, node).map_err(Error::InvalidDocument)?;
    let configs: Vec<_> = members
        .iter()
        .map(|n| &n.component.as_ref().unwrap().variants)
        .collect();
    let mut axes = Vec::new();
    for item in &original {
        let name = item["name"].as_str().ok_or_else(invalid)?;
        if configs.first().is_some_and(|c| !c.contains_key(name)) {
            continue;
        }
        let id = item["do_objectID"].as_str().ok_or_else(invalid)?;
        let mut axis = Axis::new(id.into(), name.into());
        for value in item["values"].as_array().ok_or_else(invalid)? {
            axis.value(
                value["name"].as_str().ok_or_else(invalid)?,
                value["do_objectID"].as_str(),
            );
        }
        axes.push(axis);
    }
    if let Some(config) = configs.first() {
        for name in config.keys() {
            if !axes.iter().any(|axis| axis.name == *name) {
                let id = sketch_id(&json!(["variant-axis", node.id, name]).to_string());
                axes.push(Axis::new(id, name.clone()));
            }
        }
    }
    let mut result = Map::new();
    for (member, config) in members.iter().zip(&configs) {
        let mut specs = Map::new();
        for axis in &mut axes {
            let name = config.get(&axis.name).ok_or_else(invalid)?;
            let value = axis.value(name, None);
            specs.insert(axis.id.clone(), json!(value));
        }
        result.insert(member.id.clone(), Value::Object(specs));
    }
    let properties = axes.into_iter().map(|axis| json!({
        "_class":"variantProperty", "do_objectID":axis.id, "name":axis.name, "values":axis.values,
    })).collect();
    Ok((Value::Array(properties), result))
}

/// Native metadata lists Frames and Symbol Sources inside sections as roots.
/// Ordinary groups and nested frames have no effect on this list.
pub(super) fn index(layers: &[Value], roots: &mut Map<String, Value>) {
    for layer in layers {
        match layer["groupBehavior"].as_i64() {
            Some(3 | 4) => {
                if let Some(children) = layer["layers"].as_array() {
                    index(children, roots);
                }
            }
            _ if layer["_class"] == "artboard"
                || layer["_class"] == "symbolMaster"
                || layer["groupBehavior"] == 1 =>
            {
                if let Some(id) = layer["do_objectID"].as_str() {
                    roots.insert(id.into(), json!({"name": layer["name"]}));
                }
            }
            _ => {}
        }
    }
}

/// Compute the whole atomic write list for an existing source set. A member
/// edit can allocate a new value in its owner's catalog even when the owner
/// node has no other changes. No caller can request just half of this edit.
#[cfg(not(target_arch = "wasm32"))]
pub fn sketch_variant_source_changes(
    before: &Document,
    after: &Document,
    set_id: &str,
) -> Result<BTreeMap<String, (Value, Value)>> {
    sketch_variant_source_changes_with_links(before, after, set_id, None)
}

#[cfg(not(target_arch = "wasm32"))]
pub fn sketch_variant_source_changes_with_links(
    before: &Document,
    after: &Document,
    set_id: &str,
    source_links: Option<&super::SketchImageLinks>,
) -> Result<BTreeMap<String, (Value, Value)>> {
    let invalid =
        || Error::Unsupported("Edit a complete existing variant set in its source page.".into());
    let owner = |doc: &Document| {
        doc.nodes.get(set_id).is_some_and(|node| {
            node.kind == "section"
                && super::sketch_binding(doc, node, PROPERTIES).is_some()
                && (node.component_set
                    || super::sketch_binding(doc, node, INACTIVE_SPECS).is_some())
        })
    };
    if !owner(before) || !owner(after) {
        return Err(invalid());
    }
    let (a, b) = (&before.nodes[set_id], &after.nodes[set_id]);
    let old_members =
        crate::components::variant_members(before, a).map_err(Error::InvalidDocument)?;
    let new_members =
        crate::components::variant_members(after, b).map_err(Error::InvalidDocument)?;
    if old_members.len() != new_members.len()
        || old_members
            .iter()
            .zip(&new_members)
            .any(|(x, y)| x.id != y.id)
    {
        return Err(invalid());
    }
    let (old_properties, old_specs) = catalog(before, a)?;
    let (new_properties, new_specs) = catalog(after, b)?;
    let mut changes = BTreeMap::new();
    if a != b || old_properties != new_properties {
        let (mut old, mut new) = super::sketch_layer_edit(before, after, set_id, false, source_links)?;
        old["variantProperties"] = old_properties;
        new["variantProperties"] = new_properties;
        changes.insert(set_id.into(), (old, new));
    }
    for (old, new) in old_members.into_iter().zip(new_members) {
        let id = old.id.as_str();
        if old == new && old_specs.get(id) == new_specs.get(id) {
            continue;
        }
        let mut permitted = old.component.clone().ok_or_else(invalid)?;
        permitted.variants = new.component.as_ref().ok_or_else(invalid)?.variants.clone();
        if Some(permitted) != new.component {
            return Err(invalid());
        }
        let (mut x, mut y) = super::sketch_layer_edit(before, after, id, true, source_links)?;
        for (layer, specs) in [(&mut x, &old_specs), (&mut y, &new_specs)] {
            if let Some(spec) = specs.get(id).filter(|v| !v.is_null()) {
                layer["variantSpecs"] = spec.clone();
            }
        }
        changes.insert(id.into(), (x, y));
    }
    Ok(changes)
}
