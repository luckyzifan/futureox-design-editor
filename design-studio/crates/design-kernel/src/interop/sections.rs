//! Ghent (archive 197) identifies sections and symbol variant sets as groups.
//! The set owns ordered property/value IDs. Components use editable name pairs.
use super::{Document, Error, Map, Node, Result, Value, json, sketch_id};
use std::collections::{BTreeMap, BTreeSet};

const PROPERTIES: &str = "sketchVariantProperties";
const INACTIVE_SPECS: &str = "sketchInactiveVariantSpecs";

type Configuration = BTreeMap<String, String>;

fn configurations(layer: &Value) -> Option<Vec<Configuration>> {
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
    for master in layer["layers"].as_array()? {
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
    if let Some(configs) = configurations(layer) {
        set.component_set = true;
        for (id, config) in set.children.iter().zip(configs) {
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
    for (id, child) in set
        .children
        .iter()
        .zip(layer["layers"].as_array().into_iter().flatten())
    {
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
    layer.insert(
        "groupLayout".into(),
        json!({"_class":"MSImmutableSectionGroupLayout"}),
    );
    layer.insert("clippingBehavior".into(), json!(0));
    if !is_set {
        return Ok(());
    }

    let invalid =
        || Error::Unsupported("Invalid Sketch variant set. Save the native document.".into());
    let original = node
        .bindings
        .get(PROPERTIES)
        .map(|raw| serde_json::from_str::<Vec<Value>>(raw))
        .transpose()
        .map_err(|_| invalid())?
        .unwrap_or_default();
    if let Some(raw) = dormant {
        let specs: Map<String, Value> = serde_json::from_str(raw).map_err(|_| invalid())?;
        layer.insert("variantProperties".into(), json!(original));
        for (id, child) in node.children.iter().zip(children) {
            if child["_class"] == "symbolMaster"
                && let Some(spec) = specs.get(id).filter(|v| !v.is_null())
            {
                child["variantSpecs"] = spec.clone();
            }
        }
        return Ok(());
    }
    let configs = node
        .children
        .iter()
        .map(|id| {
            doc.nodes
                .get(id)
                .and_then(|n| n.component.as_ref())
                .map(|c| &c.variants)
                .ok_or_else(invalid)
        })
        .collect::<Result<Vec<_>>>()?;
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
    for (index, config) in configs.iter().enumerate() {
        let mut specs = Map::new();
        for axis in &mut axes {
            let name = config.get(&axis.name).ok_or_else(invalid)?;
            let value = axis.value(name, None);
            specs.insert(axis.id.clone(), json!(value));
        }
        if let Some(child) = children.get_mut(index) {
            if child["_class"] != "symbolMaster" {
                return Err(invalid());
            }
            child["variantSpecs"] = Value::Object(specs);
        }
    }
    let properties = axes.into_iter().map(|axis| json!({
        "_class":"variantProperty", "do_objectID":axis.id, "name":axis.name, "values":axis.values,
    })).collect();
    layer.insert("variantProperties".into(), Value::Array(properties));
    Ok(())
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
