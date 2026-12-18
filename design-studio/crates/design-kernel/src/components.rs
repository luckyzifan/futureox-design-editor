//! Component definitions stay authored; instances are deterministically materialized.
//! Rendering, WASM editing and backend validation use the same rules.
use crate::{
    design_system::Modes,
    font::Fonts,
    layout,
    scene::{Document, Node},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};

pub type Overrides = BTreeMap<String, BTreeMap<String, Value>>;
#[cfg(test)]
thread_local! { static COMPONENT_BYTE_MEASUREMENTS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) }; }
#[cfg(test)]
pub(crate) fn byte_measurements() -> usize {
    COMPONENT_BYTE_MEASUREMENTS.with(std::cell::Cell::get)
}
fn encoded_len(value: &impl Serialize, limit: usize) -> Result<usize, String> {
    #[cfg(test)]
    COMPONENT_BYTE_MEASUREMENTS.with(|count| count.set(count.get() + 1));
    struct Counter {
        bytes: usize,
        limit: usize,
        exceeded: bool,
    }
    impl std::io::Write for Counter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.bytes = self
                .bytes
                .checked_add(bytes.len())
                .ok_or_else(|| std::io::Error::other("component byte budget"))?;
            if self.bytes > self.limit {
                self.exceeded = true;
                return Err(std::io::Error::other("component byte budget"));
            }
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut counter = Counter {
        bytes: 0,
        limit,
        exceeded: false,
    };
    // A non-finite number or other serializer fault must not be reported as a
    // capacity rejection. Only the byte counter's own overflow is the allowance.
    let result = {
        let mut writer = std::io::BufWriter::with_capacity(8192, &mut counter);
        serde_json::to_writer(&mut writer, value)
            .map_err(|e| e.to_string())
            .and_then(|()| std::io::Write::flush(&mut writer).map_err(|e| e.to_string()))
    };
    result.map_err(|error| {
        if counter.exceeded {
            format!("Expanded component document exceeds this session's resource allowance ({limit} byte document allowance)")
        } else {
            format!("Expanded component document cannot be serialized: {error}")
        }
    })?;
    Ok(counter.bytes)
}
pub fn check_budget(doc: &Document) -> Result<(), String> {
    if !crate::capacity::native_source_storage() && has_components(doc) {
        encoded_len(doc, crate::capacity::document_byte_limit())?;
    }
    Ok(())
}
/// Borrow unchanged nodes while expanding into a separate result map. Keep
/// Document's own serializer authoritative for every other field, including
/// optional metadata; the budget remains the exact complete JSON byte count.
struct ResolvedDocument<'a, 'node> {
    document: &'a Document,
    nodes: &'a BTreeMap<String, Cow<'node, Node>>,
}
impl Serialize for ResolvedDocument<'_, '_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.document.serialize(NodeMapSerializer {
            serializer,
            nodes: self.nodes,
        })
    }
}
struct NodeMapSerializer<'a, 'node, S> {
    serializer: S,
    nodes: &'a BTreeMap<String, Cow<'node, Node>>,
}
struct NodeMapStruct<'a, 'node, S> {
    serializer: S,
    nodes: &'a BTreeMap<String, Cow<'node, Node>>,
}
impl<S: serde::ser::SerializeStruct> serde::ser::SerializeStruct for NodeMapStruct<'_, '_, S> {
    type Ok = S::Ok;
    type Error = S::Error;
    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        key: &'static str,
        value: &T,
    ) -> Result<(), S::Error> {
        if key == "nodes" {
            self.serializer.serialize_field(key, self.nodes)
        } else {
            self.serializer.serialize_field(key, value)
        }
    }
    fn skip_field(&mut self, key: &'static str) -> Result<(), S::Error> {
        self.serializer.skip_field(key)
    }
    fn end(self) -> Result<S::Ok, S::Error> {
        self.serializer.end()
    }
}
macro_rules! delegate_scalar_serializers {
    ($($name:ident($value:ty)),* $(,)?) => {
        $(fn $name(self, value: $value) -> Result<Self::Ok, Self::Error> {
            self.serializer.$name(value)
        })*
    };
}
impl<'a, 'node, S: serde::Serializer> serde::Serializer for NodeMapSerializer<'a, 'node, S> {
    type Ok = S::Ok;
    type Error = S::Error;
    type SerializeSeq = S::SerializeSeq;
    type SerializeTuple = S::SerializeTuple;
    type SerializeTupleStruct = S::SerializeTupleStruct;
    type SerializeTupleVariant = S::SerializeTupleVariant;
    type SerializeMap = S::SerializeMap;
    type SerializeStruct = NodeMapStruct<'a, 'node, S::SerializeStruct>;
    type SerializeStructVariant = S::SerializeStructVariant;
    delegate_scalar_serializers!(
        serialize_bool(bool),
        serialize_i8(i8),
        serialize_i16(i16),
        serialize_i32(i32),
        serialize_i64(i64),
        serialize_i128(i128),
        serialize_u8(u8),
        serialize_u16(u16),
        serialize_u32(u32),
        serialize_u64(u64),
        serialize_u128(u128),
        serialize_f32(f32),
        serialize_f64(f64),
        serialize_char(char),
        serialize_str(&str),
        serialize_bytes(&[u8]),
    );
    fn serialize_none(self) -> Result<S::Ok, S::Error> {
        self.serializer.serialize_none()
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<S::Ok, S::Error> {
        self.serializer.serialize_some(value)
    }
    fn serialize_unit(self) -> Result<S::Ok, S::Error> {
        self.serializer.serialize_unit()
    }
    fn serialize_unit_struct(self, name: &'static str) -> Result<S::Ok, S::Error> {
        self.serializer.serialize_unit_struct(name)
    }
    fn serialize_unit_variant(
        self,
        name: &'static str,
        index: u32,
        variant: &'static str,
    ) -> Result<S::Ok, S::Error> {
        self.serializer.serialize_unit_variant(name, index, variant)
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        name: &'static str,
        value: &T,
    ) -> Result<S::Ok, S::Error> {
        self.serializer.serialize_newtype_struct(name, value)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        name: &'static str,
        index: u32,
        variant: &'static str,
        value: &T,
    ) -> Result<S::Ok, S::Error> {
        self.serializer
            .serialize_newtype_variant(name, index, variant, value)
    }
    fn serialize_seq(self, len: Option<usize>) -> Result<S::SerializeSeq, S::Error> {
        self.serializer.serialize_seq(len)
    }
    fn serialize_tuple(self, len: usize) -> Result<S::SerializeTuple, S::Error> {
        self.serializer.serialize_tuple(len)
    }
    fn serialize_tuple_struct(
        self,
        name: &'static str,
        len: usize,
    ) -> Result<S::SerializeTupleStruct, S::Error> {
        self.serializer.serialize_tuple_struct(name, len)
    }
    fn serialize_tuple_variant(
        self,
        name: &'static str,
        index: u32,
        variant: &'static str,
        len: usize,
    ) -> Result<S::SerializeTupleVariant, S::Error> {
        self.serializer
            .serialize_tuple_variant(name, index, variant, len)
    }
    fn serialize_map(self, len: Option<usize>) -> Result<S::SerializeMap, S::Error> {
        self.serializer.serialize_map(len)
    }
    fn serialize_struct(
        self,
        name: &'static str,
        len: usize,
    ) -> Result<Self::SerializeStruct, S::Error> {
        Ok(NodeMapStruct {
            serializer: self.serializer.serialize_struct(name, len)?,
            nodes: self.nodes,
        })
    }
    fn serialize_struct_variant(
        self,
        name: &'static str,
        index: u32,
        variant: &'static str,
        len: usize,
    ) -> Result<S::SerializeStructVariant, S::Error> {
        self.serializer
            .serialize_struct_variant(name, index, variant, len)
    }
    fn is_human_readable(&self) -> bool {
        self.serializer.is_human_readable()
    }
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum PropertyKind {
    Text,
    Boolean,
    InstanceSwap,
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DocumentationLink {
    pub uri: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Property {
    pub name: String,
    pub kind: PropertyKind,
    /// First layer this property writes. Empty when `unbound` is set.
    pub target_key: String,
    /// Additional layers that receive the same value. Figma boolean props
    /// often bind both a group and the layer inside it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub also_targets: Vec<String>,
    /// The definition is kept, but the file has no componentPropRef for it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unbound: bool,
    /// Curated component IDs prioritized in Instance Swap pickers.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preferred_values: Vec<String>,
    /// Per-variant target keys for component-set-level properties
    /// (`variantId -> [componentKey, ...]`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub variant_targets: BTreeMap<String, Vec<String>>,
    pub default_value: Value,
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Slot {
    pub name: String,
    pub target_key: String,
}
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Component {
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub slots: BTreeMap<String, Slot>,
    pub variants: BTreeMap<String, String>,
    pub properties: BTreeMap<String, Property>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        rename = "documentationLinks"
    )]
    pub documentation_links: Vec<DocumentationLink>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        rename = "exposedInstances"
    )]
    pub exposed_instances: Vec<String>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        rename = "disabledOverrides"
    )]
    pub disabled_overrides: Vec<String>,
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Instance {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub slot_contents: BTreeMap<String, Vec<String>>,
    pub component_id: String,
    #[serde(default)]
    pub overrides: Overrides,
    #[serde(default)]
    pub property_values: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Origin {
    pub owner: String,
    pub key: String,
    pub source: String,
}
pub fn is_false(v: &bool) -> bool {
    !*v
}
pub fn has_components(d: &Document) -> bool {
    d.nodes.values().any(|n| {
        n.component.is_some()
            || n.instance.is_some()
            || n.instance_origin.is_some()
            || n.component_set
    })
}
pub const FIELDS: &[&str] = &[
    "variableModes",
    "bindings",
    "styleRefs",
    "booleanOperation",
    "maskType",
    "name",
    "text",
    "fontSize",
    "textStyle",
    "textRuns",
    "visible",
    "locked",
    "opacity",
    "blend",
    "fills",
    "strokes",
    "strokeWeights",
    "effects",
    "radii",
    "cornerStyle",
    "cornerStyles",
    "autoCorners",
    "smoothing",
    "arc",
    "cornerRadius",
    "constrainProportions",
    "exportSettings",
    "layoutGrids",
    "fixedToViewport",
    "stickyScroll",
    "width",
    "height",
    "transform",
    "layout",
    "sizing",
    "constraints",
    "network",
    "vectorGeometry",
    "points",
    "innerRadius",
    "clip",
    "mask",
    "repeat",
];
fn valid_key(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 4096
        && !matches!(s, "__proto__" | "constructor" | "prototype")
        && !s.chars().any(char::is_control)
}
/// A Sketch variant set can include ordinary nested sections. Sources
/// under all of them still share one set of axes and one uniqueness check.
pub(crate) fn variant_members<'a>(doc: &'a Document, set: &Node) -> Result<Vec<&'a Node>, String> {
    let mut ids: Vec<_> = set.children.iter().rev().map(String::as_str).collect();
    let mut seen = BTreeSet::new();
    let mut members = Vec::new();
    while let Some(id) = ids.pop() {
        if !seen.insert(id) {
            return Err("Repeated variant set member".into());
        }
        let child = doc.nodes.get(id).ok_or("Missing variant set member")?;
        if child.component.is_some() {
            members.push(child);
        } else if set.kind == "section"
            && child.kind == "section"
            && !child.component_set
            && child.instance.is_none()
            && child.instance_origin.is_none()
        {
            ids.extend(child.children.iter().rev().map(String::as_str));
        } else {
            return Err(
                "Component sets may contain only main components and nested sections".into(),
            );
        }
    }
    Ok(members)
}

pub(crate) fn valid_variant_axis(name: &str) -> bool {
    valid_key(name) && !name.trim().is_empty() && name.len() <= 128
}
fn key(n: &Node) -> &str {
    n.component_key.as_deref().unwrap_or(&n.id)
}
fn qualify(prefix: &str, local: &str) -> String {
    if local == "$root" {
        if prefix.is_empty() {
            "$root".into()
        } else {
            prefix.into()
        }
    } else if prefix.is_empty() {
        local.into()
    } else {
        format!("{prefix}/{local}")
    }
}
type TemplateNodes<'a> = BTreeMap<&'a str, &'a str>;

fn template_nodes<'a>(d: &'a Document, root: &'a str) -> Result<TemplateNodes<'a>, String> {
    fn walk<'a>(
        d: &'a Document,
        id: &'a str,
        is_root: bool,
        keys: &mut TemplateNodes<'a>,
        depth: usize,
    ) -> Result<(), String> {
        if depth > 64 {
            return Err("Component template depth exceeded".into());
        }
        let n = d.nodes.get(id).ok_or("Missing component node")?;
        if !is_root && (n.component.is_some() || n.component_set) {
            return Err("Use an instance when nesting components".into());
        }
        let k = if is_root { "$root" } else { key(n) };
        if !valid_key(k) || (!is_root && k == "$root") || keys.insert(k, id).is_some() {
            return Err("Duplicate or invalid component layer key".into());
        }
        if n.instance.is_none() {
            for c in &n.children {
                walk(d, c, false, keys, depth + 1)?
            }
        }
        Ok(())
    }
    let mut keys = BTreeMap::new();
    walk(d, root, true, &mut keys, 0)?;
    // Node ids are aliases for their authored component keys, never the
    // reverse. Keep both so imported properties survive later key stamping.
    let authored: Vec<(&str, &str)> = keys.iter().map(|(k, id)| (*k, *id)).collect();
    for (_, id) in authored {
        keys.entry(id).or_insert(id);
    }
    Ok(keys)
}
fn property_value(d: &Document, p: &Property, v: &Value) -> bool {
    match p.kind {
        PropertyKind::Text => v.as_str().is_some_and(|s| s.len() <= 400000),
        PropertyKind::Boolean => v.is_boolean(),
        PropertyKind::InstanceSwap => v
            .as_str()
            .is_some_and(|id| d.nodes.get(id).is_some_and(|n| n.component.is_some())),
    }
}
/// Find the owning `componentSet` node for a variant member, if any.
pub(crate) fn component_set_of<'a>(d: &'a Document, component_id: &str) -> Option<&'a Node> {
    d.nodes.values().find(|n| {
        n.component_set
            && variant_members(d, n)
                .is_ok_and(|members| members.iter().any(|m| m.id == component_id))
    })
}

/// Member id -> owning set, identical to [`component_set_of`] for every id:
/// sets are visited in the same node order and the first owner wins. Whole-
/// document validation looks up one set per instance and component; one
/// pass replaces a full node scan per lookup.
pub(crate) type ComponentSets<'a> = BTreeMap<&'a str, &'a Node>;
pub(crate) fn component_set_index(d: &Document) -> ComponentSets<'_> {
    let mut sets = ComponentSets::new();
    for n in d.nodes.values().filter(|n| n.component_set) {
        if let Ok(members) = variant_members(d, n) {
            for member in members {
                sets.entry(member.id.as_str()).or_insert(n);
            }
        }
    }
    sets
}

/// Resolve all effective component properties for a main component/variant,
/// merging set-level definitions (`componentSetProperties`) with the variant's
/// own property table. Set-level definitions remain authoritative for shared
/// name/kind/defaultValue/preferredValues and resolve per-variant targets via
/// `variant_targets`, existing variant bindings, or matching template keys.
pub(crate) fn effective_properties(
    d: &Document,
    component_id: &str,
) -> Result<BTreeMap<String, Property>, String> {
    effective_properties_in(d, component_id, || component_set_of(d, component_id))
}

pub(crate) fn effective_properties_indexed(
    d: &Document,
    sets: &ComponentSets<'_>,
    component_id: &str,
) -> Result<BTreeMap<String, Property>, String> {
    effective_properties_in(d, component_id, || sets.get(component_id).copied())
}

fn effective_properties_in<'a>(
    d: &'a Document,
    component_id: &str,
    set_of: impl FnOnce() -> Option<&'a Node>,
) -> Result<BTreeMap<String, Property>, String> {
    let Some(comp_node) = d.nodes.get(component_id) else {
        return Ok(BTreeMap::new());
    };
    let Some(comp) = &comp_node.component else {
        return Ok(BTreeMap::new());
    };
    let mut out = comp.properties.clone();
    let Some(set) = set_of() else {
        return Ok(out);
    };
    if set.component_set_properties.is_empty() {
        return Ok(out);
    }
    let template = template_nodes(d, component_id)?;
    for (prop_id, set_prop) in &set.component_set_properties {
        let mut resolved = set_prop.clone();
        if let Some(targets) = set_prop.variant_targets.get(component_id)
            && !targets.is_empty()
        {
            resolved.target_key = targets[0].clone();
            resolved.also_targets = targets[1..].to_vec();
            resolved.unbound = false;
        } else if let Some(existing) = out.get(prop_id)
            && !existing.unbound
            && !existing.target_key.is_empty()
        {
            resolved.target_key = existing.target_key.clone();
            resolved.also_targets = existing.also_targets.clone();
            resolved.unbound = false;
        } else {
            let matching: Vec<String> = std::iter::once(&set_prop.target_key)
                .chain(&set_prop.also_targets)
                .filter(|key| {
                    !key.is_empty()
                        && key.as_str() != "$root"
                        && template
                            .get(key.as_str())
                            .and_then(|id| d.nodes.get(*id))
                            .is_some_and(|target| match set_prop.kind {
                                PropertyKind::Text => target.kind == "text",
                                PropertyKind::InstanceSwap => target.instance.is_some(),
                                PropertyKind::Boolean => true,
                            })
                })
                .cloned()
                .collect();
            if let Some((first, rest)) = matching.split_first() {
                resolved.target_key = first.clone();
                resolved.also_targets = rest.to_vec();
                resolved.unbound = false;
            } else {
                resolved.target_key = String::new();
                resolved.also_targets.clear();
                resolved.unbound = true;
            }
        }
        out.insert(prop_id.clone(), resolved);
    }
    Ok(out)
}

fn validate_instance(d: &Document, sets: &ComponentSets<'_>, i: &Instance) -> Result<(), String> {
    if d.nodes
        .get(&i.component_id)
        .is_none_or(|n| n.component.is_none())
    {
        return Err(
            "Missing main component; detach instances before removing its definition".into(),
        );
    }
    if i.overrides.len() > 2048 || i.property_values.len() > 256 {
        return Err("Instance override budget exceeded".into());
    }
    for (k, fields) in &i.overrides {
        if !valid_key(k) || fields.len() > 32 {
            return Err("Invalid instance override path".into());
        }
        for (field, value) in fields {
            if !FIELDS.contains(&field.as_str())
                && !matches!(field.as_str(), "swapComponent" | "propertyValues")
            {
                return Err("Instance structural overrides are not allowed".into());
            }
            if field == "swapComponent"
                && value
                    .as_str()
                    .is_none_or(|id| d.nodes.get(id).is_none_or(|n| n.component.is_none()))
            {
                return Err("Invalid nested component reference".into());
            }
            if field == "propertyValues" && value.as_object().is_none_or(|m| m.len() > 256) {
                return Err("Invalid nested property values".into());
            }
            if field == "strokeWeights"
                && !value.is_null()
                && value.as_array().is_none_or(|ws| {
                    ws.len() != 4
                        || ws.iter().any(|w| {
                            w.as_f64()
                                .is_none_or(|v| !v.is_finite() || !(0. ..=10000.).contains(&v))
                        })
                })
            {
                return Err("Invalid individual stroke weights override".into());
            }
            #[cfg(not(feature = "heic-decode"))]
            if matches!(field.as_str(), "fills" | "strokes")
                && let Some(paints) = value.as_array()
            {
                for value in paints {
                    let paint = if field == "strokes" {
                        &value["paint"]
                    } else {
                        value
                    };
                    crate::heic_decode::require_decoder_for_uri(paint["image"].as_str())?;
                }
            }
        }
    }
    let props = effective_properties_indexed(d, sets, &i.component_id)?;
    for (k, v) in &i.property_values {
        if !valid_key(k) || props.get(k).is_some_and(|p| !property_value(d, p, v)) {
            return Err("Invalid instance property value".into());
        }
    }
    Ok(())
}
/// Slot content remains an authored, uniquely owned part of the visible layer tree.
fn slot_owned_nodes(d: &Document) -> Result<BTreeSet<String>, String> {
    let parents: BTreeMap<_, _> = d
        .nodes
        .values()
        .flat_map(|n| {
            n.children
                .iter()
                .map(move |id| (id.as_str(), n.id.as_str()))
        })
        .collect();
    let mut owned = BTreeSet::new();
    fn walk(
        d: &Document,
        id: &str,
        owned: &mut BTreeSet<String>,
        depth: usize,
    ) -> Result<(), String> {
        if depth > 64 || !owned.insert(id.into()) {
            return Err("Cyclic, overlapping, or oversized slot content".into());
        }
        let n = d.nodes.get(id).ok_or("Missing slot content node")?;
        if n.component.is_some() || n.component_set {
            return Err("Slot content cannot own main components".into());
        }
        for child in &n.children {
            walk(d, child, owned, depth + 1)?;
        }
        Ok(())
    }
    for n in d.nodes.values().filter(|n| {
        n.instance
            .as_ref()
            .is_some_and(|i| !i.slot_contents.is_empty())
    }) {
        let spec = n.instance.as_ref().unwrap();
        if n.instance_origin.is_some() || spec.slot_contents.len() > 128 {
            return Err("Invalid slot content owner".into());
        }
        let mut ancestor = parents.get(n.id.as_str()).copied();
        let mut ancestry = BTreeSet::new();
        while let Some(id) = ancestor {
            if ancestry.len() >= 64 || !ancestry.insert(id) {
                return Err("Cyclic slot ancestry".into());
            }
            if d.nodes[id].component.is_some() {
                return Err("Authored slot assignments inside definitions are unsupported".into());
            }
            ancestor = parents.get(id).copied();
        }
        let c = d
            .nodes
            .get(&spec.component_id)
            .and_then(|n| n.component.as_ref())
            .ok_or("Missing slot component")?;
        for (slot_id, roots) in &spec.slot_contents {
            let slot = c
                .slots
                .get(slot_id)
                .ok_or("Assigned slot was removed; reset or detach before removing it")?;
            for id in roots {
                let content = d.nodes.get(id).ok_or("Missing slot content node")?;
                let host = parents
                    .get(id.as_str())
                    .and_then(|p| d.nodes.get(*p))
                    .and_then(|p| p.instance_origin.as_ref());
                if content.instance_origin.is_some()
                    || host.is_none_or(|o| o.owner != n.id || o.key != slot.target_key)
                {
                    return Err("Slot content escaped its owning instance".into());
                }
                walk(d, id, &mut owned, 0)?;
            }
        }
    }
    Ok(owned)
}
type Templates<'a> = BTreeMap<&'a str, TemplateNodes<'a>>;

pub fn validate(d: &Document) -> Result<(), String> {
    validated_templates(d).map(|_| ())
}

fn validated_templates(d: &Document) -> Result<Templates<'_>, String> {
    let mut templates = Templates::new();
    if !has_components(d) {
        return Ok(templates);
    }
    let _owned = slot_owned_nodes(d)?;
    let sets = component_set_index(d);
    let parents: BTreeMap<_, _> = d
        .nodes
        .values()
        .flat_map(|n| {
            n.children
                .iter()
                .map(move |id| (id.as_str(), n.id.as_str()))
        })
        .collect();
    for n in d.nodes.values() {
        if n.component.is_some() || n.component_set {
            if !matches!(n.kind.as_str(), "frame" | "group" | "section")
                || n.instance.is_some()
                || n.instance_origin.is_some()
                || (n.component_set && n.component.is_some())
            {
                return Err("Invalid component container".into());
            }
            let mut p = parents.get(n.id.as_str()).copied();
            while let Some(id) = p {
                let parent = &d.nodes[id];
                if parent.instance.is_some() || parent.component.is_some() {
                    return Err("Main components cannot be nested; insert an instance".into());
                }
                p = parents.get(id).copied();
            }
        }
        if let Some(c) = &n.component {
            if c.variants.len() > 16
                || c.properties.len() > 128
                || c.description.len() > 4096
                || c.description
                    .chars()
                    .any(|ch| ch.is_control() && ch != '\n' && ch != '\t')
                || c.documentation_links.len() > 16
                || c.documentation_links.iter().any(|link| {
                    let uri = link.uri.trim();
                    uri.is_empty()
                        || uri.len() > 2048
                        || uri.chars().any(char::is_control)
                        || !(uri.starts_with("https://") || uri.starts_with("http://"))
                        || link
                            .label
                            .as_deref()
                            .is_some_and(|l| l.len() > 256 || l.chars().any(char::is_control))
                })
                || c.exposed_instances.len() > 128
                || c.exposed_instances
                    .iter()
                    .any(|k| !valid_key(k) || k.len() > 256)
                || c.disabled_overrides.len() > 256
                || c.disabled_overrides
                    .iter()
                    .any(|k| !valid_key(k) || k.len() > 256)
                || c.variants
                    .iter()
                    .any(|(k, v)| !valid_variant_axis(k) || v.trim().is_empty() || v.len() > 128)
            {
                return Err("Invalid component properties".into());
            }
            let keys = template_nodes(d, &n.id)?;
            if c.slots.len() > 128 {
                return Err("Slot declaration budget exceeded".into());
            }
            let mut slot_names = BTreeSet::new();
            let mut slot_targets = BTreeSet::new();
            for (id, slot) in &c.slots {
                let target = keys
                    .get(slot.target_key.as_str())
                    .and_then(|id| d.nodes.get(id))
                    .ok_or("Missing slot target")?;
                if !valid_key(id)
                    || id.len() > 128
                    || !valid_key(&slot.name)
                    || slot.name.trim().is_empty()
                    || slot.name.len() > 128
                    || slot.target_key == "$root"
                    || !slot_names.insert(&slot.name)
                    || !slot_targets.insert(&slot.target_key)
                    || !matches!(target.kind.as_str(), "frame" | "group" | "section")
                    || target.instance.is_some()
                {
                    return Err("Invalid content slot declaration".into());
                }
            }
            for target in &slot_targets {
                let mut parent = parents.get(keys[target.as_str()]).copied();
                while let Some(id) = parent {
                    if slot_targets.contains(&key(&d.nodes[id]).to_string()) {
                        return Err("Nested slot declarations are not supported".into());
                    }
                    parent = parents.get(id).copied();
                }
            }
            let mut names = BTreeSet::new();
            let mut bindings = BTreeSet::new();
            for (id, p) in &c.properties {
                if !valid_key(id)
                    || p.name.trim().is_empty()
                    || p.name.len() > 128
                    || !names.insert(&p.name)
                    || !property_value(d, p, &p.default_value)
                    || p.also_targets.len() > 32
                    || p.preferred_values.len() > 128
                    || p.preferred_values
                        .iter()
                        .any(|v| v.is_empty() || v.len() > 256)
                {
                    return Err("Invalid component property binding".into());
                }
                if p.unbound {
                    if !p.also_targets.is_empty() || p.target_key == "$root" {
                        return Err("Invalid component property binding".into());
                    }
                    continue;
                }
                let targets = std::iter::once(&p.target_key).chain(&p.also_targets);
                for target_key in targets {
                    let target = keys
                        .get(target_key.as_str())
                        .and_then(|id| d.nodes.get(id))
                        .ok_or("Property target is missing from component")?;
                    if !bindings.insert((target_key, format!("{:?}", p.kind)))
                        || target_key == "$root"
                    {
                        return Err("Invalid component property binding".into());
                    }
                    if (p.kind == PropertyKind::Text && target.kind != "text")
                        || (p.kind == PropertyKind::InstanceSwap && target.instance.is_none())
                    {
                        return Err("Component property type does not match its layer".into());
                    }
                }
            }
            templates.insert(n.id.as_str(), keys);
        }
        if !n.component_set && !n.component_set_properties.is_empty() {
            return Err("Component set properties require a component set".into());
        }
        if n.component_set {
            let mut combinations = BTreeSet::new();
            let mut axes: Option<Vec<String>> = None;
            let members = variant_members(d, n)?;
            let member_ids: BTreeSet<&str> = members.iter().map(|m| m.id.as_str()).collect();
            for member in &members {
                let c = member.component.as_ref().expect("variant member");
                let keys: Vec<_> = c.variants.keys().cloned().collect();
                if keys.is_empty()
                    || axes.as_ref().is_some_and(|a| a != &keys)
                    || !combinations.insert(serde_json::to_string(&c.variants).unwrap())
                {
                    return Err("Variant combinations must be unique and use the same axes".into());
                }
                axes = Some(keys)
            }
            if n.component_set_properties.len() > 128 {
                return Err("Invalid component set properties".into());
            }
            let mut set_names = BTreeSet::new();
            for (id, p) in &n.component_set_properties {
                if !valid_key(id)
                    || p.name.trim().is_empty()
                    || p.name.len() > 128
                    || !set_names.insert(&p.name)
                    || !property_value(d, p, &p.default_value)
                    || p.also_targets.len() > 32
                    || p.preferred_values.len() > 128
                    || p.preferred_values
                        .iter()
                        .any(|v| v.is_empty() || v.len() > 256)
                {
                    return Err("Invalid component set property binding".into());
                }
                for (variant_id, target_keys) in &p.variant_targets {
                    if !member_ids.contains(variant_id.as_str()) || target_keys.len() > 33 {
                        return Err("Invalid component set property variant target".into());
                    }
                    let keys = template_nodes(d, variant_id)?;
                    for target_key in target_keys {
                        if target_key == "$root" {
                            return Err("Invalid component set property binding".into());
                        }
                        let target = keys
                            .get(target_key.as_str())
                            .and_then(|id| d.nodes.get(id))
                            .ok_or("Component set property target is missing from variant")?;
                        if (p.kind == PropertyKind::Text && target.kind != "text")
                            || (p.kind == PropertyKind::InstanceSwap && target.instance.is_none())
                        {
                            return Err("Component property type does not match its layer".into());
                        }
                    }
                }
            }
        }
        if let Some(i) = &n.instance {
            validate_instance(d, &sets, i)?
        }
        if let Some(o) = &n.instance_origin {
            if !valid_key(&o.key)
                || !d
                    .nodes
                    .get(&o.owner)
                    .is_some_and(|n| n.instance.is_some() && n.instance_origin.is_none())
            {
                return Err("Invalid instance layer owner".into());
            }
            let mut p = parents.get(n.id.as_str()).copied();
            let mut found = false;
            while let Some(id) = p {
                if id == o.owner {
                    found = true;
                    break;
                }
                p = parents.get(id).copied();
            }
            if !found {
                return Err("Instance layer escaped its owning instance".into());
            }
        }
    }
    // References are a second graph, separate from the acyclic layer tree.
    fn visit(
        d: &Document,
        sets: &ComponentSets<'_>,
        templates: &Templates<'_>,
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
            if let Some(i) = &d.nodes[node].instance {
                visit(d, sets, templates, &i.component_id, visiting, done)?
            }
        }
        for p in effective_properties_indexed(d, sets, id)?.values() {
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
        visit(d, &sets, &templates, &n.id, &mut BTreeSet::new(), &mut done)?
    }
    Ok(templates)
}
fn generated_id(owner: &str, path: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(b"forma.instance.v1\0");
    hash.update(owner.as_bytes());
    hash.update([0]);
    hash.update(path.as_bytes());
    let mut bytes = hash.finalize();
    bytes[6] = (bytes[6] & 15) | 0x80;
    bytes[8] = (bytes[8] & 63) | 0x80;
    let h: String = bytes[..16].iter().map(|b| format!("{b:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &h[..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    )
}
fn apply_fields(n: &mut Node, fields: Option<&BTreeMap<String, Value>>) -> Result<(), String> {
    if let Some(fields) = fields {
        let mut value = serde_json::to_value(&*n).map_err(|e| e.to_string())?;
        let object = value.as_object_mut().unwrap();
        for (k, v) in fields {
            if !FIELDS.contains(&k.as_str()) {
                continue;
            }
            // Sizing overrides may be partial (for example only `width: fill`).
            // Merge keys onto the template so height and min/max keep inheriting.
            if k == "sizing"
                && let (Some(current), Some(incoming)) = (
                    object.get_mut("sizing").and_then(Value::as_object_mut),
                    v.as_object(),
                )
            {
                for (key, value) in incoming {
                    current.insert(key.clone(), value.clone());
                }
                continue;
            }
            object.insert(k.clone(), v.clone());
        }
        let mut next =
            serde_json::from_value(value).map_err(|e| format!("Invalid instance override: {e}"))?;
        crate::mutation::reconcile(
            n,
            &mut next,
            fields.contains_key("network") || fields.contains_key("vectorGeometry"),
            fields.contains_key("textRuns"),
        );
        *n = next;
    }
    Ok(())
}
fn merge(into: &mut Overrides, from: &Overrides) {
    for (k, v) in from {
        let entry = into.entry(k.clone()).or_default();
        let mut incoming = v.clone();
        if let Some(new_text) = incoming.get("text").and_then(Value::as_str)
            && !incoming.contains_key("textRuns")
            && entry.contains_key("textRuns")
        {
            if let (Some(old_text), Some(old_runs)) = (
                entry.get("text").and_then(Value::as_str),
                entry.get("textRuns").and_then(|r| {
                    serde_json::from_value::<Vec<crate::font::TextRun>>(r.clone()).ok()
                }),
            ) {
                let mut probe = crate::facet::sample_node("probe", "text");
                probe.text = old_text.to_owned();
                probe.text_runs = old_runs.into();
                crate::mutation::replace_text(&mut probe, new_text.to_owned());
                if let Ok(reconciled) = serde_json::to_value(&probe.text_runs) {
                    entry.insert("textRuns".into(), reconciled);
                } else {
                    entry.remove("textRuns");
                }
            } else {
                entry.remove("textRuns");
            }
        } else if let Some(inner_text) = entry.get("text").and_then(Value::as_str)
            && !incoming.contains_key("text")
            && let Some(outer_runs) = incoming
                .get("textRuns")
                .and_then(|r| serde_json::from_value::<Vec<crate::font::TextRun>>(r.clone()).ok())
        {
            use unicode_segmentation::UnicodeSegmentation;
            let mut valid_bounds = vec![0usize];
            let mut off = 0usize;
            for g in inner_text.graphemes(true) {
                off += g.encode_utf16().count();
                valid_bounds.push(off);
            }
            let snap = |pos: usize| -> usize {
                let clamped = pos.min(off);
                match valid_bounds.binary_search(&clamped) {
                    Ok(idx) => valid_bounds[idx],
                    Err(idx) => valid_bounds[idx.saturating_sub(1)],
                }
            };
            let mut clamped_runs: Vec<crate::font::TextRun> = Vec::new();
            let mut prev_end = 0usize;
            for mut r in outer_runs {
                let s = snap(r.start).max(prev_end);
                let e = snap(r.end);
                if s < e {
                    r.start = s;
                    r.end = e;
                    prev_end = e;
                    clamped_runs.push(r);
                }
            }
            if let Ok(val) = serde_json::to_value(&clamped_runs) {
                incoming.insert("textRuns".into(), val);
            }
        }
        entry.extend(incoming);
    }
}
/// A main component made from one non-container layer is materialized as a
/// component frame around that layer. When the wrapped layer is a full-bleed
/// rectangle, the frame and the layer paint the same rectangle. A `$root`
/// fill override on an instance then describes that rectangle, so the wrapped
/// source rectangle must not repaint its inherited color above the override.
fn full_bleed_rectangle_content<'a>(source: &'a Document, template: &Node) -> Option<&'a Node> {
    if template.kind != "frame" || template.children.len() != 1 {
        return None;
    }
    let child = source.nodes.get(&template.children[0])?;
    (child.kind == "rectangle"
        && child.instance.is_none()
        && child.instance_origin.is_none()
        && child.component.is_none()
        && !child.component_set
        && child.transform == crate::math::Transform::default()
        && child.width == template.width
        && child.height == template.height
        && child.opacity == 1.
        && child.blend == "normal"
        && !child.mask
        && child.effects.iter().all(|effect| !effect.visible)
        && child.vector_geometry.is_none()
        && child.network.is_none()
        && child.spatial.is_none()
        && child.sketch_fade.is_none()
        && child.arc.is_none()
        && !child.fills.is_empty())
    .then_some(child)
}

/// Keep the wrapper's painted corner shape identical to the wrapped rectangle
/// when its fill is replaced. Explicit root corner overrides still win.
fn adopt_wrapped_rectangle_corners(target: &mut Node, source: &Node) {
    target.radii = source.radii;
    target.corner_style = source.corner_style.clone();
    target.corner_styles = source.corner_styles.clone();
    target.auto_corners = source.auto_corners;
    target.smoothing = source.smoothing;
    target.corner_radius = source.corner_radius;
}

fn bound_overrides(
    d: &Document,
    component_id: &str,
    _component: &Component,
    values: &BTreeMap<String, Value>,
    prefix: &str,
) -> Result<Overrides, String> {
    let template = template_nodes(d, component_id)?;
    let properties = effective_properties(d, component_id)?;
    let mut result = Overrides::new();
    for (id, p) in &properties {
        let v = values.get(id).unwrap_or(&p.default_value);
        if !property_value(d, p, v) {
            return Err("Invalid component property value".into());
        }
        let field = match p.kind {
            PropertyKind::Text => "text",
            PropertyKind::Boolean => "visible",
            PropertyKind::InstanceSwap => "swapComponent",
        };
        if p.unbound {
            continue;
        }
        for target in std::iter::once(&p.target_key).chain(&p.also_targets) {
            // A FIG property may name the layer by node id while the template
            // expansion keys it by its authored component key (or the reverse).
            // Both spellings address the same override path.
            let canonical = template
                .get(target.as_str())
                .and_then(|layer| d.nodes.get(*layer))
                .map(key)
                .unwrap_or(target);
            result
                .entry(qualify(prefix, canonical))
                .or_default()
                .insert(field.into(), v.clone());
        }
    }
    Ok(result)
}

/// Text stored only on an instance property. FIG `symbolOverrides` and Sketch
/// `overrideValues` are the records official clients draw. An explicit child
/// `text` override already fills that record and wins, matching expansion
/// (properties first, then overrides). A value equal to the main component
/// layer is already the text those clients show.
pub(crate) fn property_text_export_overrides(
    doc: &Document,
    component_id: &str,
    values: &BTreeMap<String, Value>,
    existing: &Overrides,
) -> Overrides {
    if values.is_empty() {
        return Overrides::new();
    }
    let Ok(properties) = effective_properties(doc, component_id) else {
        return Overrides::new();
    };
    property_text_export_overrides_with(&properties, values, existing, |target| {
        component_layer_text(doc, component_id, target)
    })
}

/// Same executable records as [`property_text_export_overrides`] using the
/// exporter's precomputed effective properties and template lookup. Avoiding
/// the per-instance component-set/node scans keeps large imported libraries
/// linear in their component and override count.
pub(crate) fn property_text_export_overrides_with(
    properties: &BTreeMap<String, Property>,
    values: &BTreeMap<String, Value>,
    existing: &Overrides,
    layer_text: impl Fn(&str) -> Option<String>,
) -> Overrides {
    if values.is_empty() {
        return Overrides::new();
    }
    let mut chosen: BTreeMap<String, String> = BTreeMap::new();
    for (id, property) in properties {
        if property.kind != PropertyKind::Text || property.unbound {
            continue;
        }
        let Some(text) = values.get(id).and_then(Value::as_str) else {
            continue;
        };
        for target in std::iter::once(&property.target_key).chain(property.also_targets.iter()) {
            if !target.is_empty() {
                chosen.insert(target.clone(), text.to_owned());
            }
        }
    }
    let mut extra = Overrides::new();
    for (target, text) in chosen {
        if existing
            .get(&target)
            .is_some_and(|fields| fields.contains_key("text"))
        {
            continue;
        }
        let Some(master) = layer_text(&target) else {
            continue;
        };
        if master == text {
            continue;
        }
        extra
            .entry(target)
            .or_default()
            .insert("text".into(), Value::String(text));
    }
    extra
}

fn component_layer_text(doc: &Document, component_id: &str, key: &str) -> Option<String> {
    let root = doc.nodes.get(component_id)?;
    let mut stack: Vec<&str> = root.children.iter().map(String::as_str).collect();
    let mut seen = BTreeSet::new();
    while let Some(id) = stack.pop() {
        if !seen.insert(id) || seen.len() > 20000 {
            return None;
        }
        let node = doc.nodes.get(id)?;
        let layer_key = node.component_key.as_deref().unwrap_or(id);
        if layer_key == key || id == key {
            return (node.kind == "text").then(|| node.text.clone());
        }
        if node.instance.is_none() {
            stack.extend(node.children.iter().map(String::as_str));
        }
    }
    None
}
struct LayerContext<'a> {
    depth: usize,
    modes: &'a Modes,
}
struct Builder<'a> {
    source: &'a Document,
    output: crate::scene::DocumentNodes,
    owner: String,
    stack: Vec<String>,
    budget: usize,
    // Native source storage already has no encoded-document size quota.
    // Measuring its entire retained metadata cannot affect admission. Ordinary
    // document expansion keeps the exact finite byte counter unchanged.
    remaining_bytes: Option<usize>,
    slots: BTreeMap<String, Vec<String>>,
}
impl Builder<'_> {
    fn authored(&mut self, id: &str, depth: usize, modes: &Modes) -> Result<String, String> {
        if depth > 64 {
            return Err("Slot content depth exceeded".into());
        }
        let mut n = self
            .source
            .nodes
            .get(id)
            .ok_or("Missing slot content")?
            .clone();
        if let Some(spec) = n.instance.clone() {
            let previous_owner = std::mem::replace(&mut self.owner, id.into());
            let result = self.instance(
                &n,
                &spec,
                "",
                &Overrides::new(),
                (id.into(), None),
                LayerContext { depth, modes },
                false,
            );
            self.owner = previous_owner;
            return result;
        }
        let effective = self.apply_overrides(&mut n, None, modes)?;
        n.children.clear();
        for child in &self.source.nodes[id].children {
            n.children
                .push(self.authored(child, depth + 1, &effective)?);
        }
        self.insert(n)
    }
    fn apply_overrides(
        &self,
        n: &mut Node,
        fields: Option<&BTreeMap<String, Value>>,
        inherited_modes: &Modes,
    ) -> Result<Modes, String> {
        apply_fields(n, fields)?;
        let modes = inherited_modes.with(&n.variable_modes);
        // Every materialization must resolve in its own effective ancestry,
        // even when its references did not change. Explicit fields/component
        // property values still win over bindings and shared styles.
        crate::design_system::resolve_node(
            self.source.design_system.as_ref(),
            n,
            &modes,
            |field| fields.is_some_and(|fields| fields.contains_key(field)),
        )?;
        Ok(modes)
    }
    fn insert(&mut self, n: Node) -> Result<String, String> {
        if let Some(remaining) = self.remaining_bytes {
            let bytes = encoded_len(&n, remaining)?.saturating_add(n.id.len() + 4);
            self.remaining_bytes =
                Some(remaining.checked_sub(bytes).ok_or(
                    "Expanded component document exceeds this session's resource allowance",
                )?);
        }
        if self.output.len() >= self.budget || self.output.insert(n.id.clone(), n.clone()).is_some()
        {
            return Err("Instance expansion exceeds budget or has duplicate layer keys".into());
        }
        Ok(n.id)
    }
    fn instance(
        &mut self,
        placement: &Node,
        spec: &Instance,
        prefix: &str,
        outer: &Overrides,
        target: (String, Option<Origin>),
        context: LayerContext<'_>,
        inherited_sketch_constraints: bool,
    ) -> Result<String, String> {
        let LayerContext {
            depth,
            modes: inherited_modes,
        } = context;
        if depth > 64 || self.stack.len() >= 32 || self.stack.contains(&spec.component_id) {
            return Err("Cyclic or oversized instance expansion".into());
        }
        let (root_id, origin) = target;
        let template = self
            .source
            .nodes
            .get(&spec.component_id)
            .ok_or("Missing main component")?;
        let sketch_symbol =
            crate::interop::sketch_binding(self.source, placement, "instanceOf").is_some();
        let materialized_geometry = crate::interop::sketch_binding(
            self.source,
            placement,
            crate::interop::SKETCH_MATERIALIZED_INSTANCE_GEOMETRY,
        )
        .is_some();
        let futureox_compat = crate::interop::sketch_binding(
            self.source,
            placement,
            crate::interop::SKETCH_FUTUREOX_SYMBOL_PLACEMENT,
        )
        .is_some();
        let legacy_scaled = crate::interop::sketch_symbol_scale(self.source, placement).is_some();
        let sketch_master_placement = !template.graphic
            && template
                .layout
                .as_ref()
                .is_none_or(|layout| layout.mode == layout::Flow::None);
        let placement_dims_valid = placement.width.is_finite()
            && placement.height.is_finite()
            && placement.width > 0.
            && placement.height > 0.;
        let placement_differs = (placement.width - template.width).abs() > 1e-6
            || (placement.height - template.height).abs() > 1e-6;
        let responsive_sketch = !materialized_geometry
            && crate::interop::sketch_responsive_instance(self.source, placement)
            && sketch_master_placement;
        let inherited_sketch_constraints = sketch_symbol && inherited_sketch_constraints;
        let unpinned_scaled_sketch = !materialized_geometry
            && !responsive_sketch
            && !inherited_sketch_constraints
            && crate::interop::sketch_unpinned_scale_instance(self.source, placement, template);
        let smart_master =
            crate::interop::sketch_binding(self.source, template, "sketchInferredGroupLayout")
                .is_some()
                || crate::interop::sketch_binding(
                    self.source,
                    template,
                    crate::sketch_smart_layout::MODEL_BINDING,
                )
                .is_some();
        let constrained_sketch = sketch_symbol
            && !materialized_geometry
            && !responsive_sketch
            && !unpinned_scaled_sketch
            && sketch_master_placement
            && placement_dims_valid
            && (inherited_sketch_constraints
                || (placement_differs
                    && (origin.is_some() || smart_master || (!futureox_compat && !legacy_scaled))));
        let propagate_sketch_constraints =
            sketch_symbol && (constrained_sketch || inherited_sketch_constraints);
        let component = template
            .component
            .as_ref()
            .ok_or("Instance target is not a component")?;
        let mut actual = spec.clone();
        if let Some(values) = outer
            .get(&qualify(prefix, "$root"))
            .and_then(|f| f.get("propertyValues"))
        {
            actual.property_values.extend(
                serde_json::from_value::<BTreeMap<String, Value>>(values.clone())
                    .map_err(|e| e.to_string())?,
            )
        }
        let mut overrides = bound_overrides(
            self.source,
            &spec.component_id,
            component,
            &actual.property_values,
            prefix,
        )?;
        let local: Overrides = actual
            .overrides
            .iter()
            .map(|(k, v)| (qualify(prefix, k), v.clone()))
            .collect();
        merge(&mut overrides, &local);
        merge(&mut overrides, outer);
        for (id, roots) in &actual.slot_contents {
            let slot = component.slots.get(id).ok_or("Unknown content slot")?;
            self.slots
                .insert(qualify(prefix, &slot.target_key), roots.clone());
        }
        let mut n = template.clone();
        n.variable_modes.extend(placement.variable_modes.clone());
        let root_overrides = overrides.get(&qualify(prefix, "$root"));
        let modes = self.apply_overrides(&mut n, root_overrides, inherited_modes)?;
        // The master background is a Sketch artboard color, not symbol content.
        // Format metadata keeps the include flag off the executable bindings.
        if crate::interop::sketch_binding(
            self.source,
            template,
            "sketchIncludeBackgroundInInstance",
        ) == Some("false")
        {
            n.fills
                .retain(|paint| paint.id != crate::interop::SKETCH_SYMBOL_BACKGROUND);
        }
        if crate::interop::sketch_binding(self.source, placement, "instanceOf").is_some() {
            if !root_overrides.is_some_and(|f| f.contains_key("fills")) {
                for paint in &mut n.fills {
                    if paint.id != crate::interop::SKETCH_SYMBOL_BACKGROUND {
                        paint.id = crate::interop::SKETCH_MASTER_STYLE_FILL.into();
                    }
                }
                for paint in &placement.fills {
                    if !matches!(
                        paint.id.as_str(),
                        crate::interop::SKETCH_SYMBOL_BACKGROUND
                            | crate::interop::SKETCH_MASTER_STYLE_FILL
                    ) {
                        let mut tint = paint.clone();
                        tint.id = crate::interop::SKETCH_INSTANCE_TINT.into();
                        n.fills.push(tint);
                    }
                }
            }
            if !root_overrides.is_some_and(|f| f.contains_key("effects")) {
                n.effects = placement.effects.clone();
            }
            if !root_overrides.is_some_and(|f| f.contains_key("opacity")) {
                n.opacity = placement.opacity;
            }
            if !root_overrides.is_some_and(|f| f.contains_key("blend")) {
                n.blend = placement.blend.clone();
            }
        }
        // A full-bleed rectangle wrapped by a component frame is the component's
        // entire painted content. A root fill override replaces that content;
        // leaving the inherited rectangle fill would repaint the source color
        // above the instance's enabled fill (issue #2938).
        let wrapped_rectangle = full_bleed_rectangle_content(self.source, template);
        let suppress_wrapped_fill = wrapped_rectangle.is_some()
            && root_overrides.is_some_and(|fields| fields.contains_key("fills"))
            && !wrapped_rectangle.is_some_and(|child| {
                overrides
                    .get(&qualify(prefix, key(child)))
                    .is_some_and(|fields| fields.contains_key("fills"))
            });
        if suppress_wrapped_fill {
            let explicit_corners = root_overrides.is_some_and(|fields| {
                [
                    "radii",
                    "cornerStyle",
                    "cornerStyles",
                    "autoCorners",
                    "smoothing",
                    "cornerRadius",
                ]
                .iter()
                .any(|field| fields.contains_key(*field))
            });
            if !explicit_corners && let Some(child) = wrapped_rectangle {
                adopt_wrapped_rectangle_corners(&mut n, child);
            }
        }
        // A materialized outer root doubles as the authored placement on the
        // next edit/reload. Never bake template defaults or root overrides into
        // its local mode map: clearing an override must restore inheritance.
        if origin.is_none() {
            n.variable_modes = placement.variable_modes.clone();
        }
        // Delivery status belongs to the authored placement, not the main component.
        // Generated copies inside an instance do not inherit or publish it.
        n.dev_status = if origin.is_none() {
            placement.dev_status.clone()
        } else {
            None
        };
        // Refresh targets the selected instance, independently of its master.
        n.sketch_data = if origin.is_none() {
            placement.sketch_data.clone()
        } else {
            None
        };
        // Sibling mask-chain boundaries belong to each instance's own parent list,
        // never to the main component definition's page siblings.
        n.mask_chain = placement.mask_chain;
        n.id = root_id;
        n.name = overrides
            .get(&qualify(prefix, "$root"))
            .and_then(|f| f.get("name"))
            .and_then(Value::as_str)
            .unwrap_or(if responsive_sketch {
                &placement.name
            } else {
                &template.name
            })
            .into();
        n.transform = placement.transform;
        if responsive_sketch || unpinned_scaled_sketch || constrained_sketch {
            n.width = placement.width;
            n.height = placement.height;
            if responsive_sketch {
                n.sizing = placement.sizing.clone();
                if !n.auto_corners
                    && !root_overrides.is_some_and(|f| f.contains_key("radii"))
                    && let Some(scale) = crate::interop::sketch_symbol_scale(self.source, placement)
                {
                    // Start from the master on each rebuild. Child Auto
                    // radii then follow the independently resized frame.
                    for r in &mut n.radii {
                        if *r == crate::interop::MAX_SKETCH_RADIUS {
                            continue;
                        }
                        let scaled = *r * scale;
                        if !scaled.is_finite() || scaled >= crate::interop::MAX_SKETCH_RADIUS {
                            return Err(
                                "Scaled Sketch symbol radius exceeds the editable range".into()
                            );
                        }
                        *r = scaled;
                    }
                }
            }
            n.constrain_proportions = placement.constrain_proportions;
        }
        let mut visible_placement = placement.clone();
        crate::design_system::resolve_node(
            self.source.design_system.as_ref(),
            &mut visible_placement,
            &modes,
            |field| {
                field != "visible"
                    || overrides
                        .get(&qualify(prefix, "$root"))
                        .is_some_and(|f| f.contains_key("visible"))
            },
        )?;
        n.visible = visible_placement.visible;
        // Visibility belongs to the placement, unlike the template's geometry
        // and paint. Retain its authored binding so a later mode edit/reload can
        // reevaluate it, rather than persisting the previous resolved boolean.
        n.bindings.remove("visible");
        if let Some(binding) = placement.bindings.get("visible") {
            n.bindings.insert("visible".into(), binding.clone());
        }
        n.locked = placement.locked;
        n.constraints = placement.constraints.clone();
        if !root_overrides.is_some_and(|f| f.contains_key("repeat")) && placement.repeat.is_some() {
            n.repeat = placement.repeat.clone();
        }
        n.component = None;
        n.component_set = false;
        n.component_set_properties.clear();
        n.component_key = if origin.is_none() {
            placement.component_key.clone()
        } else {
            None
        };
        n.instance = Some((actual).into());
        n.instance_origin = origin.map(Box::new);
        n.children.clear();
        self.stack.push(spec.component_id.clone());
        for id in &template.children {
            let child = self.layer(
                id,
                prefix,
                &overrides,
                depth + 1,
                &modes,
                propagate_sketch_constraints.then_some([template.width, template.height]),
            )?;
            if suppress_wrapped_fill && let Some(node) = self.output.get_mut(&child) {
                node.fills.clear();
            }
            if responsive_sketch && let Some(node) = self.output.get_mut(&child) {
                let constraints = node.constraints.get_or_insert_with(|| layout::Constraints {
                    horizontal: layout::Anchor::Scale,
                    vertical: layout::Anchor::Scale,
                    reference_width: None,
                    reference_height: None,
                    frame_scoped: None,
                });
                constraints.reference_width.get_or_insert(template.width);
                constraints.reference_height.get_or_insert(template.height);
            } else if unpinned_scaled_sketch {
                scale_unpinned_sketch_subtree(
                    &mut self.output,
                    &child,
                    placement.width / template.width,
                    placement.height / template.height,
                    0,
                );
            }
            n.children.push(child);
        }
        self.stack.pop();
        self.insert(n)
    }
    fn layer(
        &mut self,
        id: &str,
        prefix: &str,
        overrides: &Overrides,
        depth: usize,
        inherited_modes: &Modes,
        sketch_parent: Option<[f64; 2]>,
    ) -> Result<String, String> {
        if depth > 64 {
            return Err("Instance layer depth exceeded".into());
        }
        let template = &self.source.nodes[id];
        let path = qualify(prefix, key(template));
        let new_id = generated_id(&self.owner, &path);
        let origin = Origin {
            owner: self.owner.clone(),
            key: path.clone(),
            source: id.into(),
        };
        let mut n = template.clone();
        if let Some(mut spec) = template.instance.clone() {
            // A nested placement is not its effective component root. Resolve
            // references in instance() against the selected main component.
            apply_fields(&mut n, overrides.get(&path))?;
            if let Some(parent) = sketch_parent {
                prepare_sketch_constraints(&mut n, parent);
            }
            if let Some(target) = overrides
                .get(&path)
                .and_then(|o| o.get("swapComponent"))
                .and_then(Value::as_str)
            {
                spec.component_id = target.into();
            }
            return self.instance(
                &n,
                &spec,
                &path,
                overrides,
                (new_id, Some(origin)),
                LayerContext {
                    depth,
                    modes: inherited_modes,
                },
                sketch_parent.is_some(),
            );
        }
        let fields = overrides.get(&path);
        let modes = self.apply_overrides(&mut n, fields, inherited_modes)?;
        if let Some(parent) = sketch_parent {
            prepare_sketch_constraints(&mut n, parent);
        }
        if n.kind == "text"
            && !fields.is_some_and(|fields| {
                [
                    "textStyle",
                    "textRuns",
                    "fontSize",
                    "width",
                    "height",
                    "transform",
                    "sizing",
                    "styleRefs",
                ]
                .iter()
                .any(|field| fields.contains_key(*field))
            })
        {
            crate::interop::restore_fig_instance_text_layout(self.source, &mut n, &origin);
        }
        n.id = new_id;
        n.component = None;
        n.component_set = false;
        n.component_set_properties.clear();
        n.component_key = None;
        n.instance_origin = Some((origin).into());
        n.dev_status = None;
        n.sketch_data = None;
        n.children.clear();
        if let Some(roots) = self.slots.get(&path).cloned() {
            for child in roots {
                n.children.push(self.authored(&child, depth + 1, &modes)?);
            }
        } else {
            let child_sketch_parent = sketch_parent.map(|_| [template.width, template.height]);
            for child in &template.children {
                n.children.push(self.layer(
                    child,
                    prefix,
                    overrides,
                    depth + 1,
                    &modes,
                    child_sketch_parent,
                )?)
            }
        }
        if n.boolean_operation.is_some() {
            crate::mutation::resize_boolean_children(
                &mut self.output,
                &n.children,
                n.width / template.width,
                n.height / template.height,
            );
        }
        self.insert(n)
    }
}

fn prepare_sketch_constraints(node: &mut crate::scene::Node, parent: [f64; 2]) {
    let constraints = node.constraints.get_or_insert_with(|| layout::Constraints {
        horizontal: layout::Anchor::Scale,
        vertical: layout::Anchor::Scale,
        reference_width: None,
        reference_height: None,
        frame_scoped: None,
    });
    constraints.reference_width.get_or_insert(parent[0]);
    constraints.reference_height.get_or_insert(parent[1]);
}

fn subtree_has_text(nodes: &crate::scene::DocumentNodes, id: &str, depth: usize) -> bool {
    if depth > 64 {
        return false;
    }
    let Some(node) = nodes.get(id) else {
        return false;
    };
    node.kind == "text"
        || node
            .children
            .iter()
            .any(|child| subtree_has_text(nodes, child, depth + 1))
}

/// A legacy unpinned Sketch symbol instance scales non-text geometry with the
/// instance frame. Text keeps its font metrics: scale the position and layout
/// box, but never leave an anisotropic transform above its glyphs (Sketch
/// reflows text inside resized symbols instead of stretching the type).
fn scale_unpinned_sketch_subtree(
    nodes: &mut crate::scene::DocumentNodes,
    id: &str,
    sx: f64,
    sy: f64,
    depth: usize,
) {
    if depth > 64 {
        return;
    }
    let Some(node) = nodes.get(id) else {
        return;
    };
    let text = node.kind == "text";
    let has_text = text
        || node
            .children
            .iter()
            .any(|child| subtree_has_text(nodes, child, depth + 1));
    if !has_text {
        let node = nodes.get_mut(id).expect("checked node");
        node.transform = crate::math::Transform([sx, 0., 0., sy, 0., 0.]).concat(node.transform);
        node.width *= sx;
        node.height *= sy;
        return;
    }
    if text {
        let node = nodes.get_mut(id).expect("checked node");
        node.transform.0[4] *= sx;
        node.transform.0[5] *= sy;
        let sizing = node.sizing_value();
        if sizing.width != layout::SizeMode::Hug {
            node.width *= sx;
        }
        if sizing.height != layout::SizeMode::Hug {
            node.height *= sy;
        }
        return;
    }
    let children = {
        let node = nodes.get_mut(id).expect("checked node");
        node.transform.0[4] *= sx;
        node.transform.0[5] *= sy;
        node.width *= sx;
        node.height *= sy;
        node.children.clone()
    };
    for child in children {
        scale_unpinned_sketch_subtree(nodes, &child, sx, sy, depth + 1);
    }
}

pub fn resolve(doc: &mut Document) -> Result<(), String> {
    resolve_roots(doc, None)
}
pub(crate) fn resolve_roots(
    doc: &mut Document,
    selected: Option<&BTreeSet<String>>,
) -> Result<(), String> {
    resolve_roots_budgeted(doc, selected, None)
}
/// `source_bytes` is supplied only by the resident component receipt's exact
/// ledger, immediately after patch admission. It is never an imported hint.
/// Definition defaults may change the source; that case revokes the shortcut.
pub(crate) fn resolve_roots_budgeted(
    doc: &mut Document,
    selected: Option<&BTreeSet<String>>,
    source_bytes: Option<usize>,
) -> Result<(), String> {
    if !has_components(doc) {
        return Ok(());
    }
    let templates = validated_templates(doc)?;
    let mut source = Cow::Borrowed(&*doc);
    // Definition defaults modify authored targets. Nested properties stay on their
    // nested component; a containing definition exposes a swap on the nested root.
    let definitions: Vec<_> = source
        .nodes
        .values()
        .filter(|n| {
            n.component
                .as_ref()
                .is_some_and(|c| !c.properties.is_empty())
        })
        .map(|n| n.id.clone())
        .collect();
    for id in definitions {
        let keys = &templates[id.as_str()];
        let properties = source.nodes[&id]
            .component
            .as_ref()
            .unwrap()
            .properties
            .clone();
        for p in properties.values() {
            if p.unbound {
                continue;
            }
            let targets: Vec<_> = std::iter::once(&p.target_key)
                .chain(&p.also_targets)
                .cloned()
                .collect();
            for target in targets {
                let n = source
                    .to_mut()
                    .nodes
                    .get_mut(keys[target.as_str()])
                    .unwrap();
                match p.kind {
                    PropertyKind::Text => {
                        crate::mutation::replace_text(n, p.default_value.as_str().unwrap().into())
                    }
                    PropertyKind::Boolean => n.visible = p.default_value.as_bool().unwrap(),
                    PropertyKind::InstanceSwap => {
                        n.instance.as_mut().unwrap().component_id =
                            p.default_value.as_str().unwrap().into()
                    }
                }
            }
        }
    }
    drop(templates);
    if matches!(source, Cow::Owned(_)) {
        validate(&source)?;
    }
    let owned = slot_owned_nodes(&source)?;
    let roots: Vec<_> = source
        .nodes
        .values()
        .filter(|n| n.instance.is_some() && n.instance_origin.is_none() && !owned.contains(&n.id))
        .filter(|n| selected.is_none_or(|ids| ids.contains(&n.id)))
        .map(|n| n.id.clone())
        .collect();
    // A malformed foreign archive can put a symbolInstance inside another
    // symbolInstance without origin receipts. Only the outermost instance is
    // an authored placement; its expansion owns all nested layers.
    let root_set: BTreeSet<_> = roots.iter().cloned().collect();
    let mut nested_roots = BTreeSet::new();
    for id in &roots {
        let mut stack = source.nodes[id].children.clone();
        let mut seen = BTreeSet::new();
        while let Some(child) = stack.pop() {
            if !seen.insert(child.clone()) {
                continue;
            }
            if root_set.contains(&child) {
                nested_roots.insert(child.clone());
            }
            if let Some(node) = source.nodes.get(&child) {
                stack.extend(node.children.iter().cloned());
            }
        }
    }
    let roots: Vec<_> = roots
        .into_iter()
        .filter(|id| !nested_roots.contains(id))
        .collect();
    let inherited_modes = crate::design_system::node_mode_contexts(&source)?;
    let byte_limit =
        (!crate::capacity::native_source_storage()).then(crate::capacity::document_byte_limit);
    let known_bytes =
        source_bytes.filter(|_| selected.is_some() && matches!(source, Cow::Borrowed(_)));
    let mut bytes = if let Some(limit) = byte_limit {
        if let Some(bytes) = known_bytes {
            crate::capacity::check_document_bytes(bytes)?;
            bytes
        } else {
            encoded_len(source.as_ref(), limit)?
        }
    } else {
        0
    };
    // Builders always read the immutable source. The result owns only rebuilt
    // nodes, so unrelated images, paths, text and metadata are never deep-cloned.
    // Do not publish either removals or replacements until every check succeeds.
    let mut result: BTreeMap<_, _> = source
        .nodes
        .iter()
        .map(|(id, node)| (id.clone(), Cow::Borrowed(node)))
        .collect();
    for id in roots {
        if !result.contains_key(&id) {
            continue;
        }
        let mut removed = Vec::new();
        fn descendants(
            nodes: &BTreeMap<String, Cow<'_, Node>>,
            id: &str,
            out: &mut Vec<String>,
        ) -> Result<(), String> {
            let Some(node) = nodes.get(id) else {
                return Err("Instance tree references a missing layer".into());
            };
            for child in &node.children {
                descendants(nodes, child, out)?;
                out.push(child.clone());
            }
            Ok(())
        }
        descendants(&result, &id, &mut removed)?;
        for child in removed {
            if let Some(n) = result.remove(&child) {
                if let Some(limit) = byte_limit {
                    bytes = bytes.saturating_sub(encoded_len(&n, limit)? + child.len() + 4);
                }
            }
        }
        let placement = &source.nodes[&id];
        if let Some(limit) = byte_limit {
            bytes = bytes.saturating_sub(encoded_len(&result[&id], limit)? + id.len() + 4);
        }
        let mut builder = Builder {
            source: &source,
            output: Default::default(),
            owner: id.clone(),
            stack: Vec::new(),
            budget: crate::capacity::node_limit()
                .saturating_add(1)
                .saturating_sub(result.len()),
            remaining_bytes: byte_limit.map(|limit| limit.saturating_sub(bytes)),
            slots: BTreeMap::new(),
        };
        builder.instance(
            placement,
            placement.instance.as_ref().unwrap(),
            "",
            &Overrides::new(),
            (id.clone(), None),
            LayerContext {
                depth: 0,
                modes: &inherited_modes[&id].inherited,
            },
            false,
        )?;
        if let (Some(limit), Some(remaining)) = (byte_limit, builder.remaining_bytes) {
            bytes = limit - remaining;
        }
        for (key, n) in builder.output {
            if key != id && result.contains_key(&key) {
                return Err("Generated instance layer collides with an authored layer".into());
            }
            result.insert(key, Cow::Owned(n));
        }
    }
    if let Some(limit) = byte_limit {
        if let Some(before) = known_bytes {
            // Only replacement/removal entries differ. Keep JSON's escaped key
            // lengths and map commas exact; no unchanged node is serialized.
            let entry = |id: &String, node: &Node| -> Result<usize, String> {
                let key = encoded_len(id, limit)?;
                let value = encoded_len(node, limit)?;
                key.checked_add(1)
                    .and_then(|n| n.checked_add(value))
                    .ok_or_else(|| "component byte budget".into())
            };
            let mut exact = before
                .checked_sub(source.nodes.len().saturating_sub(1))
                .ok_or("component byte budget")?;
            for (id, node) in &source.nodes {
                if !result.contains_key(id) || matches!(result.get(id), Some(Cow::Owned(_))) {
                    exact = exact
                        .checked_sub(entry(id, node)?)
                        .ok_or("component byte budget")?;
                }
            }
            for (id, node) in &result {
                if let Cow::Owned(node) = node {
                    exact = exact
                        .checked_add(entry(id, node)?)
                        .ok_or("component byte budget")?;
                }
            }
            exact = exact
                .checked_add(result.len().saturating_sub(1))
                .ok_or("component byte budget")?;
            crate::capacity::check_document_bytes(exact)?;
        } else {
            encoded_len(
                &ResolvedDocument {
                    document: &source,
                    nodes: &result,
                },
                limit,
            )?;
        }
    }
    let removed: Vec<_> = source
        .nodes
        .keys()
        .filter(|id| !result.contains_key(*id))
        .cloned()
        .collect();
    let replacements: Vec<_> = result
        .into_iter()
        .filter_map(|(id, node)| match node {
            Cow::Owned(node) => Some((id, node)),
            Cow::Borrowed(_) => None,
        })
        .collect();
    // Definition defaults can own a modified source; ordinary documents keep
    // their original allocation. All remaining operations are infallible map
    // publication, after the source/result read borrows have ended.
    if let Cow::Owned(source) = source {
        *doc = source;
    }
    for id in removed {
        doc.nodes.remove(&id);
    }
    doc.nodes.extend(replacements);
    Ok(())
}
#[derive(Serialize)]
pub struct Changes {
    nodes: BTreeMap<String, Node>,
    removed: Vec<String>,
}
pub fn changes(json: &str, fonts: &Fonts) -> Result<String, String> {
    changes_with_smart_layout(json, fonts, true)
}

pub(crate) fn changes_with_smart_layout(
    json: &str,
    fonts: &Fonts,
    reflow_smart: bool,
) -> Result<String, String> {
    crate::capacity::check_document_bytes(json.len())?;
    let mut doc: Document = serde_json::from_str(json).map_err(|e| e.to_string())?;
    doc.validate()?;
    let before = doc.clone();
    crate::design_system::resolve_authored(&mut doc)?;
    resolve(&mut doc)?;
    let fonts = fonts.with_resources(&doc.fonts)?;
    layout::resolve_with_smart_layout(&mut doc, &fonts, None, reflow_smart)?;
    crate::curve_boolean::resolve_with_fonts(&mut doc, &fonts)?;
    check_budget(&doc)?;
    doc.validate()?;
    let changes = Changes {
        nodes: doc
            .nodes
            .iter()
            .filter(|(id, n)| before.nodes.get(*id) != Some(n))
            .map(|(id, n)| (id.clone(), n.clone()))
            .collect(),
        removed: before
            .nodes
            .keys()
            .filter(|id| !doc.nodes.contains_key(*id))
            .cloned()
            .collect(),
    };
    serde_json::to_string(&changes).map_err(|e| e.to_string())
}

#[cfg(test)]
mod resolved_document_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn component_set_index_matches_linear_owner_scan_for_every_node() {
        // Nested sections, a set rejected by `variant_members`, and a member
        // listed by two sets (first set in node order wins) are all covered.
        let doc: Document = serde_json::from_value(json!({"schemaVersion":15,"id":"d","name":"sets",
            "pages":[{"id":"p","name":"p","children":["a-set","b-bad","c-dup"],"background":"#ffffff"}],
            "nodes":{
                "a-set":{"id":"a-set","kind":"section","width":10,"height":10,"componentSet":true,"children":["v1","sec"]},
                "sec":{"id":"sec","kind":"section","width":10,"height":10,"children":["v2"]},
                "v1":{"id":"v1","kind":"frame","width":10,"height":10,"component":{}},
                "v2":{"id":"v2","kind":"frame","width":10,"height":10,"component":{}},
                "b-bad":{"id":"b-bad","kind":"frame","width":10,"height":10,"componentSet":true,"children":["v3","plain"]},
                "v3":{"id":"v3","kind":"frame","width":10,"height":10,"component":{}},
                "plain":{"id":"plain","kind":"rectangle","width":10,"height":10},
                "c-dup":{"id":"c-dup","kind":"frame","width":10,"height":10,"componentSet":true,"children":["v1","v4"]},
                "v4":{"id":"v4","kind":"frame","width":10,"height":10,"component":{}}
            }})).unwrap();
        let sets = component_set_index(&doc);
        for id in doc.nodes.keys().map(String::as_str).chain(["missing"]) {
            let indexed = sets.get(id).copied().map(|n| n.id.as_str());
            let scanned = component_set_of(&doc, id).map(|n| n.id.as_str());
            assert_eq!(indexed, scanned, "{id}");
        }
        assert_eq!(sets.get("v1").map(|n| n.id.as_str()), Some("a-set"));
        assert_eq!(sets.get("v2").map(|n| n.id.as_str()), Some("a-set"));
        assert!(!sets.contains_key("v3"));
    }

    fn component_document() -> Document {
        serde_json::from_value(json!({"schemaVersion":15,"id":"d","name":"source",
            "fdCompatibility":{"contractVersion":1,"requiredCapabilities":[],"extensions":{"org.futureox.test/inert":{"text":"retained metadata","value":-0.0}}},
            "pages":[{"id":"p","name":"p","children":["master","instance"],"background":"#ffffff"}],
            "nodes":{
                "master":{"id":"master","kind":"frame","width":100,"height":40,"children":["label"],"component":{}},
                "label":{"id":"label","kind":"text","text":"source text","width":100,"height":40},
                "instance":{"id":"instance","kind":"frame","width":100,"height":40,"instance":{"componentId":"master","overrides":{"label":{"text":"override text"}}}}
            }})).unwrap()
    }

    fn wrapped_rectangle_document() -> Document {
        serde_json::from_value(json!({"schemaVersion":15,"id":"wrapped","name":"wrapped rectangle",
            "pages":[{"id":"p","name":"p","children":["master","instance"],"background":"#ffffff"}],
            "nodes":{
                "master":{"id":"master","kind":"frame","width":120,"height":80,"children":["rect"],"fills":[],"component":{}},
                "rect":{"id":"rect","kind":"rectangle","componentKey":"rect","width":120,"height":80,"fills":[
                    {"id":"source","kind":"solid","color":"#D9D9D9","opacity":1,"visible":true,"angle":90,
                     "stops":[{"offset":0,"color":"#D9D9D9"},{"offset":1,"color":"#f5b8dc"}],"fit":"cover","blend":"normal"}]},
                "instance":{"id":"instance","kind":"frame","width":120,"height":80,"transform":[1,0,0,1,200,10],
                    "fills":[],"instance":{"componentId":"master","overrides":{},"propertyValues":{}}}
            }})).unwrap()
    }

    fn gradient_paints() -> serde_json::Value {
        json!([
            {"id":"one","kind":"solid","color":"#818CF8","opacity":1,"visible":false,"angle":90,
             "stops":[{"offset":0,"color":"#818CF8"},{"offset":1,"color":"#f5b8dc"}],"fit":"cover","blend":"normal"},
            {"id":"two","kind":"solid","color":"#FFFFFF","opacity":1,"visible":false,"angle":90,
             "stops":[{"offset":0,"color":"#FFFFFF"},{"offset":1,"color":"#f5b8dc"}],"fit":"cover","blend":"normal"},
            {"id":"three","kind":"linear","color":"#818CF8","opacity":1,"visible":true,"angle":90,
             "stops":[{"offset":0,"color":"#818CF8"},{"offset":1,"color":"#F5B8DC"}],"fit":"cover","blend":"normal"}
        ])
    }

    fn resolved_instance_child(doc: &Document) -> &Node {
        doc.nodes
            .values()
            .find(|node| {
                node.instance_origin
                    .as_ref()
                    .is_some_and(|origin| origin.owner == "instance")
            })
            .expect("instance child")
    }

    #[test]
    fn instance_root_fill_override_replaces_a_wrapped_full_bleed_rectangle_fill() {
        let mut doc = wrapped_rectangle_document();
        doc.nodes
            .get_mut("instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .entry("$root".into())
            .or_default()
            .insert("fills".into(), gradient_paints());
        doc.validate().unwrap();
        resolve(&mut doc).unwrap();
        doc.validate().unwrap();
        let instance = &doc.nodes["instance"];
        assert!(
            instance
                .fills
                .iter()
                .any(|paint| paint.visible && paint.kind == "linear"),
            "the enabled root gradient remains the instance paint"
        );
        assert!(
            resolved_instance_child(&doc).fills.is_empty(),
            "the wrapped source rectangle must not repaint its inherited color above the override"
        );
    }

    #[test]
    fn wrapped_rectangle_keeps_its_fill_without_a_root_override() {
        let mut doc = wrapped_rectangle_document();
        doc.validate().unwrap();
        resolve(&mut doc).unwrap();
        doc.validate().unwrap();
        assert!(doc.nodes["instance"].fills.is_empty());
        let child = resolved_instance_child(&doc);
        assert_eq!(child.fills.len(), 1);
        assert_eq!(child.fills[0].color, "#D9D9D9");
    }

    #[test]
    fn root_fill_override_does_not_replace_a_partial_rectangle() {
        let mut doc = wrapped_rectangle_document();
        doc.nodes.get_mut("rect").unwrap().width = 40.;
        doc.nodes
            .get_mut("instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .entry("$root".into())
            .or_default()
            .insert("fills".into(), gradient_paints());
        doc.validate().unwrap();
        resolve(&mut doc).unwrap();
        let child = resolved_instance_child(&doc);
        assert_eq!(
            child.fills.len(),
            1,
            "a rectangle that is not full-bleed keeps its own fill"
        );
    }

    #[test]
    fn resident_budget_matches_full_serialization_for_instance_replacements() {
        let mut source = component_document();
        for text in [
            "override text",
            "中文 \" \\ 😀",
            "a much longer replacement value",
        ] {
            source
                .nodes
                .get_mut("instance")
                .unwrap()
                .instance
                .as_mut()
                .unwrap()
                .overrides
                .get_mut("label")
                .unwrap()
                .insert("text".into(), serde_json::json!(text));
            let mut reference = source.clone();
            resolve(&mut reference).unwrap();
            let mut actual = source.clone();
            let bytes = crate::editing::serialized_size(&actual).unwrap();
            resolve_roots_budgeted(
                &mut actual,
                Some(&BTreeSet::from(["instance".into()])),
                Some(bytes),
            )
            .unwrap();
            assert_eq!(
                serde_json::to_vec(&actual).unwrap(),
                serde_json::to_vec(&reference).unwrap()
            );
            source = actual;
        }
    }

    #[test]
    fn native_source_component_policy_avoids_unbounded_byte_measurement_with_exact_output() {
        let source = component_document();
        source.validate().unwrap();
        let mut ordinary = source.clone();
        COMPONENT_BYTE_MEASUREMENTS.with(|count| count.set(0));
        resolve(&mut ordinary).unwrap();
        check_budget(&ordinary).unwrap();
        assert!(
            COMPONENT_BYTE_MEASUREMENTS.with(|count| count.get()) > 0,
            "ordinary byte admission remains active"
        );
        let mut native = source.clone();
        crate::capacity::with_source_storage_scope(true, || {
            COMPONENT_BYTE_MEASUREMENTS.with(|count| count.set(0));
            resolve(&mut native).unwrap();
            check_budget(&native).unwrap();
            assert_eq!(
                COMPONENT_BYTE_MEASUREMENTS.with(|count| count.get()),
                0,
                "an already-unbounded private source policy must not serialize the document just to measure it"
            );
        });
        assert_eq!(native, ordinary);
        assert_eq!(
            serde_json::to_vec(&native).unwrap(),
            serde_json::to_vec(&ordinary).unwrap()
        );
        assert!(
            native
                .nodes
                .values()
                .any(|n| n.instance_origin.is_some() && n.text == "override text")
        );
        assert_eq!(native.fd_compatibility, source.fd_compatibility);
    }

    #[test]
    fn native_source_component_policy_keeps_validation_and_atomic_failure() {
        let mut invalid = component_document();
        invalid
            .nodes
            .get_mut("instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .component_id = "missing".into();
        let before = invalid.clone();
        crate::capacity::with_source_storage_scope(true, || {
            assert!(resolve(&mut invalid).is_err())
        });
        assert_eq!(invalid, before);
        assert!(!crate::capacity::native_source_storage());
    }

    #[test]
    fn borrowed_result_view_serializes_exact_document_bytes_and_budget_boundaries() {
        let source: Document = serde_json::from_value(json!({
            "schemaVersion":15, "id":"d", "name":"metadata \\ \" 😀",
            "fdCompatibility":{"contractVersion":1,"requiredCapabilities":[],"extensions":{
                "test.snapshot":{"nodes":{"keep":"metadata, not the scene node map"},"value":-0.0}
            }},
            "designSystem":{},
            "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["stay","old","replace"]}],
            "nodes":{
                "stay":{"id":"stay","kind":"rectangle","width":10,"height":20,"text":"unchanged"},
                "old":{"id":"old","kind":"rectangle","width":10,"height":20},
                "replace":{"id":"replace","kind":"text","width":10,"height":20,"text":"old text"}
            }
        })).unwrap();
        let before = source.clone();
        let mut nodes: BTreeMap<_, _> = source
            .nodes
            .iter()
            .map(|(id, node)| (id.clone(), Cow::Borrowed(node)))
            .collect();
        nodes.remove("old");
        let mut changed = source.nodes["replace"].clone();
        changed.text = "new text, with \\ \" and 中文".into();
        nodes.insert(changed.id.clone(), Cow::Owned(changed));
        let mut added = source.nodes["old"].clone();
        added.id = "new\\\"😀".into();
        nodes.insert(added.id.clone(), Cow::Owned(added));
        for empty in [false, true] {
            if empty {
                nodes.clear();
            }
            let view = ResolvedDocument {
                document: &source,
                nodes: &nodes,
            };
            let mut materialized = source.clone();
            materialized.nodes = nodes
                .iter()
                .map(|(id, node)| (id.clone(), node.as_ref().clone()))
                .collect();
            let expected = serde_json::to_vec(&materialized).unwrap();
            assert_eq!(serde_json::to_vec(&view).unwrap(), expected);
            assert_eq!(encoded_len(&view, expected.len()).unwrap(), expected.len());
            assert!(encoded_len(&view, expected.len() - 1).is_err());
        }
        assert_eq!(
            source, before,
            "serializing staged replacements never modifies the read source"
        );
    }

    #[test]
    fn dev_status_stays_on_the_authored_frame_and_round_trips() {
        let mut doc = component_document();
        doc.nodes.get_mut("label").unwrap().dev_status = Some("ready".into());
        assert!(
            doc.validate().is_err(),
            "text cannot carry a delivery status"
        );
        doc.nodes.get_mut("label").unwrap().dev_status = None;
        doc.nodes.get_mut("master").unwrap().dev_status = Some("ready".into());
        assert!(
            doc.validate().is_err(),
            "schema 15 cannot store a delivery status"
        );
        doc.schema_version = 37;
        doc.nodes.get_mut("master").unwrap().dev_status = Some("later".into());
        assert!(
            doc.validate().is_err(),
            "unknown delivery status is rejected"
        );
        doc.nodes.get_mut("master").unwrap().dev_status = Some("ready".into());
        doc.nodes.get_mut("instance").unwrap().dev_status = Some("completed".into());
        doc.validate().unwrap();
        resolve(&mut doc).unwrap();
        doc.validate().unwrap();
        assert_eq!(doc.nodes["master"].dev_status.as_deref(), Some("ready"));
        assert_eq!(
            doc.nodes["instance"].dev_status.as_deref(),
            Some("completed")
        );
        assert!(
            doc.nodes
                .values()
                .filter(|node| node.instance_origin.is_some())
                .all(|node| node.dev_status.is_none())
        );
        let bytes =
            crate::binfmt::encode_authored_json(&serde_json::to_string(&doc).unwrap()).unwrap();
        let restored: serde_json::Value =
            serde_json::from_str(&crate::binfmt::decode_authored_json(&bytes).unwrap()).unwrap();
        assert_eq!(restored["schemaVersion"], 37);
        assert_eq!(restored["nodes"]["master"]["devStatus"], "ready");
        assert_eq!(restored["nodes"]["instance"]["devStatus"], "completed");
        assert!(restored["nodes"]["label"].get("devStatus").is_none());
    }

    #[test]
    fn instance_preserves_placement_mask_chain_without_inheriting_master_chain() {
        use crate::scene::MaskChain;
        let mut doc = component_document();
        doc.nodes.get_mut("instance").unwrap().mask_chain = Some(MaskChain::Break);
        resolve(&mut doc).unwrap();
        doc.validate().unwrap();
        assert_eq!(doc.nodes["master"].mask_chain, None);
        assert_eq!(doc.nodes["instance"].mask_chain, Some(MaskChain::Break));

        let mut master_chained = component_document();
        master_chained.nodes.get_mut("master").unwrap().mask_chain = Some(MaskChain::Break);
        master_chained.nodes.get_mut("instance").unwrap().mask_chain = None;
        let bytes = crate::editing::serialized_size(&master_chained).unwrap();
        resolve_roots_budgeted(
            &mut master_chained,
            Some(&BTreeSet::from(["instance".into()])),
            Some(bytes),
        )
        .unwrap();
        assert_eq!(
            master_chained.nodes["master"].mask_chain,
            Some(MaskChain::Break)
        );
        assert_eq!(master_chained.nodes["instance"].mask_chain, None);
    }

    #[test]
    fn instance_supports_repeat_override_and_can_clear_master_repeat() {
        let mut doc = component_document();
        doc.schema_version = 15;
        let rep = json!({
            "count": 3,
            "translation": {"x": 40.0, "y": 0.0},
            "pivot": {"x": 0.0, "y": 0.0},
            "rotation": 0.0,
            "scale": {"x": 1.0, "y": 1.0}
        });
        doc.nodes
            .get_mut("instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .entry("$root".into())
            .or_default()
            .insert("repeat".into(), rep.clone());
        resolve(&mut doc).unwrap();
        doc.validate().unwrap();
        assert_eq!(
            doc.nodes["instance"].repeat.as_ref().map(|r| r.count),
            Some(3)
        );
        assert!(doc.nodes["master"].repeat.is_none());

        // Master has repeat(count=3), instance clears it with `$root.repeat = null`.
        let mut master_rep_doc = component_document();
        master_rep_doc.schema_version = 15;
        master_rep_doc.nodes.get_mut("master").unwrap().repeat =
            Some(Box::new(serde_json::from_value(rep).unwrap()));
        master_rep_doc
            .nodes
            .get_mut("instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .entry("$root".into())
            .or_default()
            .insert("repeat".into(), Value::Null);
        resolve(&mut master_rep_doc).unwrap();
        master_rep_doc.validate().unwrap();
        assert_eq!(
            master_rep_doc.nodes["master"]
                .repeat
                .as_ref()
                .map(|r| r.count),
            Some(3)
        );
        assert!(master_rep_doc.nodes["instance"].repeat.is_none());
    }
}
