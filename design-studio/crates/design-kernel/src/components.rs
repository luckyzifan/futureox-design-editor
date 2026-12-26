//! Component definitions stay authored; instances are deterministically materialized.
//! Rendering, WASM editing and backend validation use the same rules.
use crate::{
    design_system::Modes,
    font::Fonts,
    layout,
    scene::{Document, Node},
};
use serde::de::{MapAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt;
use std::ops::{Deref, DerefMut};

mod variant_bindings;
use variant_bindings::{
    build_variant_key_map, remap_outer_override_keys, remap_override_keys,
    resolve_variant_target_component, validate_variant_bindings,
};

pub type Overrides = BTreeMap<String, BTreeMap<String, Value>>;
pub(crate) const SKETCH_FADE_OVERRIDE_KEY: &str = "sketchFade";
pub const SKETCH_LAYER_STYLE_OVERRIDDEN_OVERRIDE_KEY: &str = "sketchLayerStyleOverridden";
#[cfg(test)]
thread_local! { static COMPONENT_BYTE_MEASUREMENTS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) }; }
#[cfg(test)]
thread_local! {
    static COMPONENT_TEMPLATE_CALLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static COMPONENT_SET_OF_CALLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}
#[cfg(test)]
pub(crate) fn byte_measurements() -> usize {
    COMPONENT_BYTE_MEASUREMENTS.with(std::cell::Cell::get)
}
pub(crate) fn encoded_len(value: &impl Serialize, limit: usize) -> Result<usize, String> {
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
pub(crate) fn header_size(doc: &Document) -> Result<usize, String> {
    let header = ResolvedDocument { document: doc, nodes: &BTreeMap::new() };
    crate::editing::serialized_size(&header).map_err(|e| e.to_string())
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
    /// Per-variant authored starting values preserved when a property is
    /// created across variants with different existing content.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub variant_values: BTreeMap<String, Value>,
    pub default_value: Value,
}
/// Property map that preserves authored key order across JSON/kernel
/// roundtrips. Order is part of the document identity for property panels.
/// The tables live behind one indirection: the map is cold and usually
/// empty, so the hot `Node` slot only carries the 8-byte handle.
#[derive(Clone, Debug, Default)]
pub struct OrderedPropertyMap {
    inner: Option<Box<OrderedPropertyMapInner>>,
}
#[derive(Clone, Debug, Default, PartialEq)]
struct OrderedPropertyMapInner {
    map: BTreeMap<String, Property>,
    order: Vec<String>,
}
impl OrderedPropertyMap {
    fn inner(&self) -> &OrderedPropertyMapInner {
        static EMPTY_INNER: std::sync::OnceLock<Box<OrderedPropertyMapInner>> =
            std::sync::OnceLock::new();
        self.inner
            .as_deref()
            .unwrap_or_else(|| EMPTY_INNER.get_or_init(Box::default))
    }
    fn inner_mut(&mut self) -> &mut OrderedPropertyMapInner {
        self.inner
            .get_or_insert_with(|| Box::<OrderedPropertyMapInner>::default())
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    pub fn len(&self) -> usize {
        self.inner.as_ref().map_or(0, |inner| inner.map.len())
    }
    pub fn insert(&mut self, key: String, value: Property) -> Option<Property> {
        let inner = self.inner_mut();
        if !inner.map.contains_key(&key) {
            inner.order.push(key.clone());
        }
        inner.map.insert(key, value)
    }
    pub fn remove(&mut self, key: &str) -> Option<Property> {
        let inner = self.inner_mut();
        inner.order.retain(|k| k != key);
        inner.map.remove(key)
    }
    pub fn clear(&mut self) {
        self.inner = None;
    }
    pub fn entry_or_insert_with(
        &mut self,
        key: String,
        value: impl FnOnce() -> Property,
    ) -> &mut Property {
        let inner = self.inner_mut();
        if !inner.map.contains_key(&key) {
            inner.order.push(key.clone());
        }
        inner.map.entry(key).or_insert_with(value)
    }
    pub fn to_map(&self) -> BTreeMap<String, Property> {
        self.inner().map.clone()
    }
}
impl Deref for OrderedPropertyMap {
    type Target = BTreeMap<String, Property>;
    fn deref(&self) -> &Self::Target {
        &self.inner().map
    }
}
impl DerefMut for OrderedPropertyMap {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.inner_mut().map
    }
}
impl From<BTreeMap<String, Property>> for OrderedPropertyMap {
    fn from(map: BTreeMap<String, Property>) -> Self {
        let order = map.keys().cloned().collect();
        Self {
            inner: Some(Box::new(OrderedPropertyMapInner { map, order })),
        }
    }
}
impl PartialEq for OrderedPropertyMap {
    fn eq(&self, other: &Self) -> bool {
        self.inner.as_deref() == other.inner.as_deref() || (self.is_empty() && other.is_empty())
    }
}
impl PartialEq<BTreeMap<String, Property>> for OrderedPropertyMap {
    fn eq(&self, other: &BTreeMap<String, Property>) -> bool {
        self.deref() == other
    }
}
impl<'a> IntoIterator for &'a OrderedPropertyMap {
    type Item = (&'a String, &'a Property);
    type IntoIter = std::collections::btree_map::Iter<'a, String, Property>;
    fn into_iter(self) -> Self::IntoIter {
        self.deref().iter()
    }
}
impl IntoIterator for OrderedPropertyMap {
    type Item = (String, Property);
    type IntoIter = std::collections::btree_map::IntoIter<String, Property>;
    fn into_iter(self) -> Self::IntoIter {
        match self.inner {
            Some(inner) => inner.map.into_iter(),
            None => BTreeMap::new().into_iter(),
        }
    }
}
impl Serialize for OrderedPropertyMap {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.len()))?;
        if let Some(inner) = self.inner.as_deref() {
            let mut seen = BTreeSet::new();
            for key in &inner.order {
                if let Some(value) = inner.map.get(key)
                    && seen.insert(key.as_str())
                {
                    map.serialize_entry(key, value)?;
                }
            }
            for (key, value) in &inner.map {
                if !seen.contains(key.as_str()) {
                    map.serialize_entry(key, value)?;
                }
            }
        }
        map.end()
    }
}
impl<'de> Deserialize<'de> for OrderedPropertyMap {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct PropertyMapVisitor;
        impl<'de> Visitor<'de> for PropertyMapVisitor {
            type Value = OrderedPropertyMap;
            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("a component property map")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut access: A) -> Result<Self::Value, A::Error> {
                let mut out = OrderedPropertyMap::default();
                while let Some((key, value)) = access.next_entry::<String, Property>()? {
                    out.insert(key, value);
                }
                Ok(out)
            }
        }
        deserializer.deserialize_map(PropertyMapVisitor)
    }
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
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub variants: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "OrderedPropertyMap::is_empty")]
    pub properties: OrderedPropertyMap,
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
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub overrides: Overrides,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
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
/// Fields accepted in an instance override map. Most are materialized as Node
/// fields by `apply_fields`; `prototypeInteractions` is preserved for FIG
/// instance-override compatibility and played from the dedicated document
/// prototype store, never baked onto the materialized layer.
pub const FIELDS: &[&str] = &[
    "variableModes",
    "bindings",
    "styleRefs",
    SKETCH_LAYER_STYLE_OVERRIDDEN_OVERRIDE_KEY,
    "prototypeInteractions",
    "booleanOperation", "booleanOperandOperation",
    "maskType",
    "name",
    "text",
    "fontSize",
    "textStyle",
    "textPath",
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
    SKETCH_FADE_OVERRIDE_KEY,
    "arc",
    "cornerRadius",
    "constrainProportions",
    "targetAspectRatio",
    "exportSettings",
    "layoutGrid",
    "layoutGrids",
    "fixedToViewport",
    "stickyScroll",
    "width",
    "height",
    "transform",
    "layout",
    "sizing",
    "constraints",
    "pathOffset",
    "network",
    "vectorGeometry",
    "vectorBrush",
    "points",
    "innerRadius",
    "clip",
    "mask",
    "repeat",
    "spatial",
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
    valid_key(name)
        && !name.trim().is_empty()
        && name.len() <= 128
        && !name.contains(',')
        && !name.contains('=')
}

pub(crate) fn valid_variant_value(value: &str) -> bool {
    !value.trim().is_empty()
        && value.len() <= 128
        && !value.contains(',')
        && !value.contains('=')
        && !value.chars().any(char::is_control)
}
fn key(n: &Node) -> &str {
    n.component_key.as_deref().unwrap_or(&n.id)
}
fn property_kind_tag(kind: &PropertyKind) -> u8 {
    match kind {
        PropertyKind::Text => 0,
        PropertyKind::Boolean => 1,
        PropertyKind::InstanceSwap => 2,
    }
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
    #[cfg(test)]
    COMPONENT_TEMPLATE_CALLS.with(|count| count.set(count.get() + 1));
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
    #[cfg(test)]
    COMPONENT_SET_OF_CALLS.with(|count| count.set(count.get() + 1));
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
    effective_properties_in(d, component_id, || component_set_of(d, component_id), None)
}

pub(crate) fn effective_properties_indexed(
    d: &Document,
    sets: &ComponentSets<'_>,
    component_id: &str,
) -> Result<BTreeMap<String, Property>, String> {
    effective_properties_in(d, component_id, || sets.get(component_id).copied(), None)
}

fn effective_properties_with_template<'a, 't>(
    d: &'a Document,
    sets: &ComponentSets<'a>,
    template: &'t TemplateNodes<'a>,
    component_id: &str,
) -> Result<BTreeMap<String, Property>, String> {
    effective_properties_in(
        d,
        component_id,
        || sets.get(component_id).copied(),
        Some(template),
    )
}

fn effective_properties_in<'a>(
    d: &'a Document,
    component_id: &str,
    set_of: impl FnOnce() -> Option<&'a Node>,
    template: Option<&TemplateNodes<'a>>,
) -> Result<BTreeMap<String, Property>, String> {
    let Some(comp_node) = d.nodes.get(component_id) else {
        return Ok(BTreeMap::new());
    };
    let Some(comp) = &comp_node.component else {
        return Ok(BTreeMap::new());
    };
    let mut out = comp.properties.to_map();
    let Some(set) = set_of() else {
        return Ok(out);
    };
    if set.component_set_properties.is_empty() {
        return Ok(out);
    }
    let owned_template;
    let template = match template {
        Some(template) => template,
        None => {
            owned_template = template_nodes(d, component_id)?;
            &owned_template
        }
    };
    for (prop_id, set_prop) in &set.component_set_properties {
        let mut resolved = set_prop.clone();
        if let Some(value) = set_prop.variant_values.get(component_id) {
            resolved.default_value = value.clone();
        }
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

fn template_for<'a, 't>(
    d: &'a Document,
    templates: &'t mut Templates<'a>,
    component_id: &'a str,
) -> Result<&'t TemplateNodes<'a>, String> {
    if !templates.contains_key(component_id) {
        let keys = template_nodes(d, component_id)?;
        templates.insert(component_id, keys);
    }
    templates
        .get(component_id)
        .ok_or("Missing component node".into())
}

fn validate_instance<'a>(
    d: &'a Document,
    sets: &ComponentSets<'a>,
    templates: &mut Templates<'a>,
    i: &'a Instance,
) -> Result<(), String> {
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
            if field == SKETCH_LAYER_STYLE_OVERRIDDEN_OVERRIDE_KEY
                && (!value.is_boolean() || (value.as_bool() == Some(true) && d.schema_version < 26))
            {
                return Err("Local Sketch layer style overrides require schema 26".into());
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
            if field == "targetAspectRatio"
                && !value.is_null()
                && value.as_array().is_none_or(|ratio| {
                    ratio.len() != 2
                        || ratio
                            .iter()
                            .any(|v| v.as_f64().is_none_or(|v| !v.is_finite() || v <= 0.))
                })
            {
                return Err("Invalid target aspect ratio override".into());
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
    let props = if sets
        .get(i.component_id.as_str())
        .is_some_and(|set| !set.component_set_properties.is_empty())
    {
        let template = template_for(d, templates, &i.component_id)?;
        effective_properties_with_template(d, sets, template, &i.component_id)?
    } else {
        effective_properties_indexed(d, sets, &i.component_id)?
    };
    for (k, v) in &i.property_values {
        if !valid_key(k) || props.get(k).is_some_and(|p| !property_value(d, p, v)) {
            return Err("Invalid instance property value".into());
        }
    }
    Ok(())
}
fn node_parents<'a>(d: &'a Document) -> HashMap<&'a str, &'a str> {
    let mut parents = HashMap::with_capacity(d.nodes.len());
    for n in d.nodes.values() {
        for id in &n.children {
            parents.insert(id.as_str(), n.id.as_str());
        }
    }
    parents
}
/// Slot content remains an authored, uniquely owned part of the visible layer tree.
fn slot_owned_nodes<'a>(
    d: &'a Document,
    parents: &HashMap<&'a str, &'a str>,
) -> Result<BTreeSet<String>, String> {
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
struct ValidatedTemplates<'a> {
    templates: Templates<'a>,
    sets: ComponentSets<'a>,
    owned: BTreeSet<String>,
}

pub fn validate(d: &Document) -> Result<(), String> {
    validated_templates(d).map(|_| ())
}

fn validated_templates(d: &Document) -> Result<ValidatedTemplates<'_>, String> {
    validated_templates_seeded(d, Templates::new())
}

/// `seed` carries template walks that are already known to be valid for `d`,
/// typically the cache built before a definition-defaults mutation. Template
/// walks read only component flags, component keys, children and instance
/// presence, so defaults that rewrite text, visibility or instance swap
/// targets cannot invalidate them.
fn validated_templates_seeded<'a>(
    d: &'a Document,
    mut templates: Templates<'a>,
) -> Result<ValidatedTemplates<'a>, String> {
    if !has_components(d) {
        return Ok(ValidatedTemplates {
            templates,
            sets: ComponentSets::new(),
            owned: BTreeSet::new(),
        });
    }
    let parents = node_parents(d);
    let owned = slot_owned_nodes(d, &parents)?;
    let sets = component_set_index(d);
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
                    .any(|(k, v)| !valid_variant_axis(k) || !valid_variant_value(v))
            {
                return Err("Invalid component properties".into());
            }
            let keys = template_for(d, &mut templates, &n.id)?;
            if c.slots.len() > 128 {
                return Err("Slot declaration budget exceeded".into());
            }
            let mut slot_names = BTreeSet::new();
            let mut slot_targets: BTreeSet<&str> = BTreeSet::new();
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
                    || !slot_targets.insert(slot.target_key.as_str())
                    || !matches!(target.kind.as_str(), "frame" | "group" | "section")
                    || target.instance.is_some()
                {
                    return Err("Invalid content slot declaration".into());
                }
            }
            for target in &slot_targets {
                let mut parent = parents.get(keys[*target]).copied();
                while let Some(id) = parent {
                    if slot_targets.contains(key(&d.nodes[id])) {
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
                    if !bindings.insert((target_key.as_str(), property_kind_tag(&p.kind)))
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
        }
        if !n.component_set && !n.component_set_properties.is_empty() {
            return Err("Component set properties require a component set".into());
        }
        if n.component_set {
            let mut combinations: BTreeSet<&BTreeMap<String, String>> = BTreeSet::new();
            let mut axes: Option<Vec<&str>> = None;
            let members = variant_members(d, n)?;
            let member_ids: BTreeSet<&str> = members.iter().map(|m| m.id.as_str()).collect();
            for member in &members {
                let c = member.component.as_ref().expect("variant member");
                let keys: Vec<_> = c.variants.keys().map(String::as_str).collect();
                if keys.is_empty()
                    || axes
                        .as_ref()
                        .is_some_and(|a| a.as_slice() != keys.as_slice())
                    || !combinations.insert(&c.variants)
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
                    || p.variant_values.len() > 128
                    || p.variant_values.iter().any(|(variant_id, value)| {
                        !member_ids.contains(variant_id.as_str()) || !property_value(d, p, value)
                    })
                {
                    return Err("Invalid component set property binding".into());
                }
                for (variant_id, target_keys) in &p.variant_targets {
                    if !member_ids.contains(variant_id.as_str()) || target_keys.len() > 33 {
                        return Err("Invalid component set property variant target".into());
                    }
                    let keys = template_for(d, &mut templates, variant_id)?;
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
            validate_instance(d, &sets, &mut templates, i)?;
            validate_variant_bindings(d, &n.bindings, Some(i.component_id.as_str()), true)?;
            for (path, fields) in &i.overrides {
                let Some(value) = fields.get("bindings") else {
                    continue;
                };
                let bindings: BTreeMap<String, String> = serde_json::from_value(value.clone())
                    .map_err(|_| "Invalid instance override")?;
                let root = path == "$root";
                validate_variant_bindings(
                    d,
                    &bindings,
                    root.then_some(i.component_id.as_str()),
                    root,
                )?;
            }
        } else {
            validate_variant_bindings(d, &n.bindings, None, true)?;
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
    variant_bindings::validate_component_cycles(d, &sets, &templates)?;
    Ok(ValidatedTemplates {
        templates,
        sets,
        owned,
    })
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
    let h = futureox_design_foundation::hex::encode_lower(&bytes[..16]);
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
    let Some(fields) = fields else {
        return Ok(());
    };
    if fields.is_empty() {
        return Ok(());
    }
    let err = |e: serde_json::Error| format!("Invalid instance override: {e}");
    let old_width = n.width;
    let old_height = n.height;
    let network_explicit = fields.contains_key("network") || fields.contains_key("vectorGeometry");
    let runs_explicit = fields.contains_key("textRuns");
    let old_text = (!runs_explicit && fields.contains_key("text")).then(|| n.text.clone());
    for (k, v) in fields {
        match k.as_str() {
            "variableModes" => {
                n.variable_modes = BTreeMap::<String, String>::deserialize(v).map_err(err)?;
            }
            "bindings" => {
                n.bindings = BTreeMap::<String, String>::deserialize(v).map_err(err)?;
            }
            "styleRefs" => {
                let refs = BTreeMap::<String, String>::deserialize(v).map_err(err)?;
                if refs.is_empty() {
                    n.sketch_layer_style_overridden = false;
                    n.sketch_text_style_overridden = false;
                } else {
                    // An explicit instance style override supersedes the master
                    // layer's local style-override receipt. Without clearing it,
                    // resolve_node skips the newly referenced shared style.
                    if (refs.contains_key("fills") || refs.contains_key("strokes"))
                        && !fields.contains_key(SKETCH_LAYER_STYLE_OVERRIDDEN_OVERRIDE_KEY)
                    {
                        n.sketch_layer_style_overridden = false;
                    }
                    if refs.contains_key("textStyle") {
                        n.sketch_text_style_overridden = false;
                    }
                }
                n.style_refs = refs;
            }
            SKETCH_LAYER_STYLE_OVERRIDDEN_OVERRIDE_KEY => {
                n.sketch_layer_style_overridden = bool::deserialize(v).map_err(err)?;
            }
            "booleanOperation" => { n.boolean_operation = Option::<crate::boolean::Operation>::deserialize(v).map_err(err)?; }
            "booleanOperandOperation" => { n.boolean_operand_operation = Option::<crate::boolean::OperandOperation>::deserialize(v).map_err(err)?; }
            "maskType" => {
                n.mask_type = Option::<String>::deserialize(v).map_err(err)?;
            }
            "name" => n.name = String::deserialize(v).map_err(err)?,
            "text" => {
                n.text = String::deserialize(v).map_err(err)?;
            }
            "fontSize" => {
                n.font_size = f64::deserialize(v).map_err(err)?;
            }
            "textStyle" => {
                n.text_style =
                    Option::<Box<crate::font::TextStyle>>::deserialize(v).map_err(err)?;
            }
            "textPath" => {
                n.text_path =
                    Option::<Box<crate::text_path::TextPath>>::deserialize(v).map_err(err)?
            }
            "textRuns" => {
                n.text_runs = crate::scene::ColdNodeVec::<crate::font::TextRun>::deserialize(v)
                    .map_err(err)?;
            }
            "visible" => n.visible = bool::deserialize(v).map_err(err)?,
            "locked" => {
                n.locked = bool::deserialize(v).map_err(err)?;
            }
            "opacity" => {
                n.opacity = f64::deserialize(v).map_err(err)?;
            }
            "blend" => {
                n.blend = String::deserialize(v).map_err(err)?;
            }
            "fills" => {
                n.fills = Vec::<crate::scene::Paint>::deserialize(v).map_err(err)?;
            }
            "strokes" => {
                n.strokes = Vec::<crate::scene::Stroke>::deserialize(v).map_err(err)?;
            }
            "strokeWeights" => {
                n.stroke_weights = Option::<Box<[f64; 4]>>::deserialize(v).map_err(err)?;
            }
            "effects" => {
                n.effects = Vec::<crate::scene::Effect>::deserialize(v).map_err(err)?;
            }
            "radii" => {
                n.radii = <[f64; 4]>::deserialize(v).map_err(err)?;
            }
            "cornerStyle" => {
                n.corner_style =
                    Option::<crate::scene::CornerStyle>::deserialize(v).map_err(err)?;
            }
            "cornerStyles" => {
                n.corner_styles =
                    Option::<Box<[Option<crate::scene::CornerStyle>; 4]>>::deserialize(v)
                        .map_err(err)?;
            }
            "autoCorners" => {
                n.auto_corners = bool::deserialize(v).map_err(err)?;
            }
            "smoothing" => {
                n.smoothing = f64::deserialize(v).map_err(err)?;
            }
            SKETCH_FADE_OVERRIDE_KEY => {
                n.sketch_fade =
                    Option::<Box<crate::sketch_fade::Fade>>::deserialize(v).map_err(err)?;
            }
            "arc" => {
                n.arc = Option::<crate::scene::EllipseArc>::deserialize(v).map_err(err)?;
            }
            "cornerRadius" => {
                n.corner_radius = f64::deserialize(v).map_err(err)?;
            }
            "constrainProportions" => {
                n.constrain_proportions = bool::deserialize(v).map_err(err)?;
            }
            "targetAspectRatio" => {
                n.target_aspect_ratio = Option::<Box<[f64; 2]>>::deserialize(v).map_err(err)?;
            }
            "exportSettings" => {
                n.export_settings =
                    crate::scene::ColdNodeVec::<crate::scene::ExportSetting>::deserialize(v)
                        .map_err(err)?;
            }
            "layoutGrid" => {
                n.layout_grid =
                    Option::<Box<crate::scene::LayoutGrid>>::deserialize(v).map_err(err)?
            }
            "layoutGrids" => {
                n.layout_grids =
                    crate::scene::ColdNodeVec::<crate::scene::LayoutGrid>::deserialize(v)
                        .map_err(err)?;
            }
            "fixedToViewport" => {
                n.fixed_to_viewport = Option::<bool>::deserialize(v).map_err(err)?;
            }
            "stickyScroll" => {
                n.sticky_scroll = Option::<bool>::deserialize(v).map_err(err)?;
            }
            "width" => {
                n.width = f64::deserialize(v).map_err(err)?;
            }
            "height" => {
                n.height = f64::deserialize(v).map_err(err)?;
            }
            "transform" => {
                n.transform = crate::math::Transform::deserialize(v).map_err(err)?;
            }
            "layout" => {
                n.layout = Option::<Box<layout::Layout>>::deserialize(v).map_err(err)?;
            }
            "sizing" => {
                // Sizing overrides may be partial (for example only `width: fill`).
                // Merge keys onto the template so height and min/max keep inheriting.
                if let (Some(current), Some(incoming)) = (n.sizing.as_ref(), v.as_object()) {
                    let mut merged = serde_json::to_value(current).map_err(|e| e.to_string())?;
                    let object = merged.as_object_mut().unwrap();
                    for (key, value) in incoming {
                        object.insert(key.clone(), value.clone());
                    }
                    n.sizing = Option::<layout::Sizing>::deserialize(&merged).map_err(err)?;
                } else {
                    n.sizing = Option::<layout::Sizing>::deserialize(v).map_err(err)?;
                }
            }
            "constraints" => {
                n.constraints = Option::<layout::Constraints>::deserialize(v).map_err(err)?;
            }
            "pathOffset" => {
                n.path_offset = Option::<f64>::deserialize(v).map_err(err)?.unwrap_or(0.)
            }
            "network" => {
                n.network =
                    Option::<std::sync::Arc<crate::scene::Network>>::deserialize(v).map_err(err)?;
            }
            "vectorGeometry" => {
                n.vector_geometry =
                    Option::<std::sync::Arc<crate::vector_geometry::VectorGeometry>>::deserialize(
                        v,
                    )
                    .map_err(err)?;
            }
            "vectorBrush" => {
                n.vector_brush =
                    Option::<Box<crate::vector_brush::VectorBrush>>::deserialize(v).map_err(err)?
            }
            "points" => {
                n.points = usize::deserialize(v).map_err(err)?;
            }
            "innerRadius" => {
                n.inner_radius = f64::deserialize(v).map_err(err)?;
            }
            "clip" => {
                n.clip = bool::deserialize(v).map_err(err)?;
            }
            "mask" => {
                n.mask = bool::deserialize(v).map_err(err)?;
            }
            "repeat" => {
                n.repeat = Option::<Box<crate::repeat::Repeat>>::deserialize(v).map_err(err)?;
            }
            "spatial" => {
                n.spatial =
                    Option::<Box<crate::spatial::SpatialEffects>>::deserialize(v).map_err(err)?;
            }
            // Dedicated document prototype storage (or a FIG instance-override
            // shadow) owns prototype reactions; there is no Node field to bake.
            "prototypeInteractions" => {}
            _ => {}
        }
    }
    crate::mutation::reconcile_size_and_text(n, old_width, old_height, old_text, network_explicit);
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
                entry
                    .get("textRuns")
                    .and_then(|r| Vec::<crate::font::TextRun>::deserialize(r).ok()),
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
                .and_then(|r| Vec::<crate::font::TextRun>::deserialize(r).ok())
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
    template: &TemplateNodes<'_>,
    properties: &BTreeMap<String, Property>,
    values: &BTreeMap<String, Value>,
    prefix: &str,
) -> Result<Overrides, String> {
    let mut result = Overrides::new();
    for (id, p) in properties {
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
    templates: &'a Templates<'a>,
    sets: &'a ComponentSets<'a>,
    styles: &'a mut crate::design_system::ParsedStyleCache,
    output: crate::scene::DocumentNodes,
    owner: String,
    stack: Vec<String>,
    budget: usize,
    // Native source storage already has no encoded-document size quota.
    // Measuring its entire retained metadata cannot affect admission. Ordinary
    // document expansion keeps the exact finite byte counter unchanged.
    remaining_bytes: Option<usize>,
    slots: BTreeMap<String, Vec<String>>,
    /// Qualified root override paths remapped by variant switches inside
    /// nested instances, applied to the authored root placement at the end.
    override_remaps: Vec<(String, String)>,
    ref_scopes: Vec<crate::component_refs::Scope>,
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
        &mut self,
        n: &mut Node,
        fields: Option<&BTreeMap<String, Value>>,
        inherited_modes: &Modes,
    ) -> Result<Modes, String> {
        let predicted_modes = match fields.and_then(|fields| fields.get("variableModes")) {
            Some(value) => {
                BTreeMap::<String, String>::deserialize(value).map_err(|e| e.to_string())?
            }
            None => n.variable_modes.clone(),
        };
        let predicted = inherited_modes.with(&predicted_modes);
        let binding_mask = fields.map(|fields| {
            crate::design_system::override_binding_mask(
                n,
                fields,
                self.source.design_system.as_ref(),
                &predicted,
            )
        });
        apply_fields(n, fields)?;
        let modes = inherited_modes.with(&n.variable_modes);
        // Every materialization must resolve in its own effective ancestry,
        // even when its references did not change. Explicit fields/component
        // property values still win over bindings and shared styles.
        crate::design_system::resolve_node_with_cache(
            self.source.design_system.as_ref(),
            n,
            &modes,
            |field| fields.is_some_and(|fields| fields.contains_key(field)),
            |path| {
                binding_mask
                    .as_ref()
                    .is_some_and(|mask| mask.contains(path))
            },
            self.styles,
            true,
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
        if self.output.len() >= self.budget || self.output.contains_key(&n.id) {
            return Err("Instance expansion exceeds budget or has duplicate layer keys".into());
        }
        let id = n.id.clone();
        self.output.set(&id, n);
        Ok(id)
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
        let base_template = self
            .source
            .nodes
            .get(&spec.component_id)
            .ok_or("Missing main component")?;
        let root_key = qualify(prefix, "$root");
        // componentOverrides.* and componentVariants.* bindings resolve from the
        // placement, its $root override and any outer ancestor override before
        // main-component selection and layer overrides run.
        let base_owning_set = self.sets.get(spec.component_id.as_str()).copied();
        let mut early_mode_map = base_owning_set
            .map(|set| set.variable_modes.clone())
            .unwrap_or_default();
        early_mode_map.extend(base_template.variable_modes.clone());
        early_mode_map.extend(placement.variable_modes.clone());
        for fields in [
            spec.overrides.get("$root"),
            spec.overrides.get(&root_key),
            outer.get(&root_key),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(modes) = fields.get("variableModes") {
                early_mode_map =
                    BTreeMap::<String, String>::deserialize(modes).map_err(|e| e.to_string())?;
            }
        }
        let early_modes = inherited_modes.with(&early_mode_map);
        let mut root_override_bindings: Option<BTreeMap<String, String>> = None;
        for fields in [spec.overrides.get("$root"), outer.get(&root_key)]
            .into_iter()
            .flatten()
        {
            if let Some(bindings) = fields.get("bindings") {
                root_override_bindings =
                    Some(Deserialize::deserialize(bindings).map_err(|e| e.to_string())?);
            }
        }
        let mut effective_bindings = root_override_bindings.unwrap_or_else(|| {
            base_template
                .bindings
                .iter()
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect()
        });
        if !placement.bindings.is_empty() {
            effective_bindings.extend(placement.bindings.clone());
        }
        let target_component_id = resolve_variant_target_component(
            self.source,
            self.sets,
            &spec.component_id,
            &effective_bindings,
            &early_modes,
        )?;
        let mut owned_spec: Option<Instance> = None;
        let mut owned_outer: Option<Overrides> = None;
        if target_component_id != spec.component_id {
            let mut key_map = BTreeMap::new();
            build_variant_key_map(
                self.source,
                &spec.component_id,
                &target_component_id,
                "",
                "",
                &mut key_map,
                0,
            )?;
            let mut next = spec.clone();
            next.component_id = target_component_id;
            next.overrides = remap_override_keys(&next.overrides, &key_map);
            owned_outer = Some(remap_outer_override_keys(outer, &root_key, &key_map));
            let prefix = format!("{root_key}/");
            for path in outer.keys() {
                let Some(suffix) = path.strip_prefix(&prefix) else {
                    continue;
                };
                let Some(mapped) = key_map.get(suffix) else {
                    continue;
                };
                let mapped_path = format!("{prefix}{mapped}");
                if &mapped_path != path {
                    self.override_remaps.push((path.clone(), mapped_path));
                }
            }
            owned_spec = Some(next);
        }
        let spec = owned_spec.as_ref().unwrap_or(spec);
        let outer: &Overrides = owned_outer.as_ref().unwrap_or(outer);
        if self.stack.contains(&spec.component_id) {
            return Err("Cyclic or oversized instance expansion".into());
        }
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
            actual
                .property_values
                .extend(BTreeMap::<String, Value>::deserialize(values).map_err(|e| e.to_string())?)
        }
        let template_keys = self
            .templates
            .get(spec.component_id.as_str())
            .ok_or("Missing component node")?;
        let properties = effective_properties_with_template(
            self.source,
            self.sets,
            template_keys,
            &spec.component_id,
        )?;
        // componentOverrides.* bindings resolve the instance's property values
        // before bound overrides project those values onto target layers. The
        // placement, its $root override and any outer ancestor override can
        // each carry the binding map.
        let owning_set = self.sets.get(spec.component_id.as_str()).copied();
        let mut early_mode_map = owning_set
            .map(|set| set.variable_modes.clone())
            .unwrap_or_default();
        early_mode_map.extend(template.variable_modes.clone());
        early_mode_map.extend(placement.variable_modes.clone());
        for fields in [
            actual.overrides.get("$root"),
            actual.overrides.get(&root_key),
            outer.get(&root_key),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(modes) = fields.get("variableModes") {
                early_mode_map =
                    BTreeMap::<String, String>::deserialize(modes).map_err(|e| e.to_string())?;
            }
        }
        let early_modes = inherited_modes.with(&early_mode_map);
        let mut early_bindings: Vec<&BTreeMap<String, String>> = Vec::new();
        if !placement.bindings.is_empty() {
            early_bindings.push(&placement.bindings);
        }
        for fields in [
            actual.overrides.get("$root"),
            actual.overrides.get(&root_key),
            outer.get(&root_key),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(bindings) = fields.get("bindings") {
                let parsed: BTreeMap<String, String> =
                    Deserialize::deserialize(bindings).map_err(|e| e.to_string())?;
                for (path, id) in &parsed {
                    crate::design_system::apply_component_override_binding(
                        self.source.design_system.as_ref(),
                        &early_modes,
                        path,
                        id,
                        &mut actual.property_values,
                    )?;
                }
            }
        }
        for bindings in &early_bindings {
            for (path, id) in *bindings {
                crate::design_system::apply_component_override_binding(
                    self.source.design_system.as_ref(),
                    &early_modes,
                    path,
                    id,
                    &mut actual.property_values,
                )?;
            }
        }
        let mut overrides = bound_overrides(
            self.source,
            template_keys,
            &properties,
            &actual.property_values,
            prefix,
        )?;
        if prefix.is_empty() {
            merge(&mut overrides, &actual.overrides);
        } else {
            let local: Overrides = actual
                .overrides
                .iter()
                .map(|(k, v)| (qualify(prefix, k), v.clone()))
                .collect();
            merge(&mut overrides, &local);
        }
        merge(&mut overrides, outer);
        if !placement.bindings.is_empty() {
            let mut merged = match overrides
                .get(&root_key)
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
            for (key, value) in &placement.bindings {
                merged.insert(key.clone(), Value::String(value.clone()));
            }
            overrides
                .entry(root_key.clone())
                .or_default()
                .insert("bindings".into(), Value::Object(merged));
        }
        for (id, roots) in &actual.slot_contents {
            let slot = component.slots.get(id).ok_or("Unknown content slot")?;
            self.slots
                .insert(qualify(prefix, &slot.target_key), roots.clone());
        }
        let mut n = template.clone();
        if let Some(set) = owning_set {
            for (collection, mode) in &set.variable_modes {
                n.variable_modes
                    .entry(collection.clone())
                    .or_insert_with(|| mode.clone());
            }
        }
        n.variable_modes.extend(placement.variable_modes.clone());
        let root_overrides = overrides.get(&qualify(prefix, "$root"));
        let modes = self.apply_overrides(&mut n, root_overrides, inherited_modes)?;
        crate::interop::inherit_sketch_layout_receipts(self.source, &[template, placement], &mut n);
        // The master background is a Sketch artboard color, not symbol content.
        // Format metadata keeps the include flag off the executable bindings.
        if crate::interop::sketch_binding(
            self.source,
            template,
            "sketchIncludeBackgroundInInstance",
        ) == Some("false")
        {
            if crate::interop::sketch_binding(self.source, template, "sketchSymbolBackground")
                == Some("true")
            {
                n.fills
                    .retain(|paint| paint.id != crate::interop::SKETCH_SYMBOL_BACKGROUND);
            } else if !root_overrides.is_some_and(|f| f.contains_key("fills")) {
                // Sketch 2026 stores symbolMaster backgrounds directly in
                // style.fills (with hasBackgroundColor omitted/null); exclude
                // those master background fills on instances when
                // includeBackgroundColorInInstance is false (#4657).
                n.fills.clear();
            }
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
                        // Legacy Sketch symbolInstance style.fills carry the
                        // SKETCH_INSTANCE_TINT id and tint descendants; modern
                        // Ghent (Sketch 2025/2026) symbolInstance style.fills
                        // are container background fills painted behind children (#4657).
                        n.fills.push(paint.clone());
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
        let root_tint_only = !n.fills.is_empty()
            && n.fills
                .iter()
                .all(|paint| paint.id == crate::interop::SKETCH_INSTANCE_TINT);
        let suppress_wrapped_fill = wrapped_rectangle.is_some()
            && !root_tint_only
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
                    SKETCH_FADE_OVERRIDE_KEY,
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
            .unwrap_or(if responsive_sketch || sketch_symbol {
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
            if !root_overrides.is_some_and(|f| f.contains_key("targetAspectRatio")) {
                n.target_aspect_ratio = placement.target_aspect_ratio.clone();
            }
        }
        let visible = if placement.bindings.is_empty()
            && placement.style_refs.is_empty()
            && placement.variable_modes.is_empty()
        {
            placement.visible
        } else {
            let mut visible_placement = placement.clone();
            crate::design_system::resolve_node_with_cache(
                self.source.design_system.as_ref(),
                &mut visible_placement,
                &modes,
                |field| {
                    field != "visible"
                        || overrides
                            .get(&qualify(prefix, "$root"))
                            .is_some_and(|f| f.contains_key("visible"))
                },
                |field| {
                    field != "visible"
                        || overrides
                            .get(&qualify(prefix, "$root"))
                            .is_some_and(|f| f.contains_key("visible"))
                },
                self.styles,
                true,
            )?;
            visible_placement.visible
        };
        n.visible = visible;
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
        let root_origin = origin.is_none();
        n.instance_origin = origin.map(Box::new);
        n.children.clear();
        self.stack.push(spec.component_id.clone());
        self.ref_scopes.push(crate::component_refs::Scope::new(&template.id, &n.id));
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
                    ..Default::default()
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
        if depth == 0 && root_origin && !self.override_remaps.is_empty() {
            let mut remapped = Overrides::new();
            for (path, fields) in std::mem::take(&mut actual.overrides) {
                let mut key = path;
                for _ in 0..8 {
                    let Some((_, next)) = self
                        .override_remaps
                        .iter()
                        .rev()
                        .find(|(old, _)| old == &key)
                    else {
                        break;
                    };
                    key = next.clone();
                }
                remapped.entry(key).or_default().extend(fields);
            }
            actual.overrides = remapped;
            self.override_remaps.clear();
        }
        n.instance = Some((actual).into());
        self.stack.pop();
        crate::component_refs::finish_scope(&mut self.ref_scopes, &mut n, &mut self.output, &mut self.remaining_bytes)?;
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
            let generated = self.instance(&n, &spec, &path, overrides, (new_id, Some(origin)), LayerContext { depth, modes: inherited_modes }, sketch_parent.is_some())?;
            crate::component_refs::record_nested(&mut self.ref_scopes, self.source, id, &generated, &self.output);
            return Ok(generated);
        }
        let fields = overrides.get(&path);
        let modes = self.apply_overrides(&mut n, fields, inherited_modes)?;
        crate::interop::inherit_sketch_layout_receipts(self.source, &[template], &mut n);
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
        let inserted = self.insert(n)?;
        crate::component_refs::record_layer(&mut self.ref_scopes, id, &inserted);
        Ok(inserted)
    }
}

fn prepare_sketch_constraints(node: &mut crate::scene::Node, parent: [f64; 2]) {
    let constraints = node.constraints.get_or_insert_with(|| layout::Constraints {
        horizontal: layout::Anchor::Scale,
        vertical: layout::Anchor::Scale,
        ..Default::default()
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
    let mut validated = validated_templates(doc)?;
    let mut source = Cow::Borrowed(&*doc);
    // Definition defaults modify authored targets. Nested properties stay on their
    // nested component; a containing definition exposes a swap on the nested root.
    let definitions: Vec<_> = doc
        .nodes
        .values()
        .filter(|n| {
            n.component
                .as_ref()
                .is_some_and(|c| !c.properties.is_empty())
                || validated
                    .sets
                    .get(n.id.as_str())
                    .is_some_and(|set| !set.component_set_properties.is_empty())
        })
        .map(|n| n.id.as_str())
        .collect();
    for id in definitions {
        let keys = &validated.templates[id];
        // Set-level definitions are authoritative across variants; each variant
        // resolves its own target keys and must also receive the default value.
        let properties = effective_properties_with_template(doc, &validated.sets, keys, id)?;
        for p in properties.values() {
            if p.unbound {
                continue;
            }
            for target in std::iter::once(&p.target_key).chain(&p.also_targets) {
                let target_id = *keys.get(target.as_str()).unwrap();
                match p.kind {
                    PropertyKind::Text => {
                        let text = p.default_value.as_str().unwrap();
                        if source.nodes[target_id].text == text {
                            continue;
                        }
                        let n = source.to_mut().nodes.get_mut(target_id).unwrap();
                        crate::mutation::replace_text(n, text.into());
                    }
                    PropertyKind::Boolean => {
                        let visible = p.default_value.as_bool().unwrap();
                        if source.nodes[target_id].visible == visible {
                            continue;
                        }
                        source.to_mut().nodes.get_mut(target_id).unwrap().visible = visible;
                    }
                    PropertyKind::InstanceSwap => {
                        let component_id = p.default_value.as_str().unwrap();
                        if source.nodes[target_id]
                            .instance
                            .as_ref()
                            .is_some_and(|instance| instance.component_id == component_id)
                        {
                            continue;
                        }
                        source
                            .to_mut()
                            .nodes
                            .get_mut(target_id)
                            .unwrap()
                            .instance
                            .as_mut()
                            .unwrap()
                            .component_id = component_id.into();
                    }
                }
            }
        }
    }
    if matches!(source, Cow::Owned(_)) {
        // Definition defaults only rewrite text, visibility and instance swap
        // targets, none of which can change a template walk, so the pre-
        // mutation template cache seeds the revalidation instead of paying a
        // full rebuild per mutated document. Every other check still runs
        // against the mutated source: instance overrides re-validate against
        // the swapped component, slot ownership and swap cycles re-walk.
        let ValidatedTemplates { templates, .. } = validated;
        validated = validated_templates_seeded(&source, templates)?;
    }
    let ValidatedTemplates {
        templates,
        sets,
        owned,
    } = validated;
    let roots: Vec<_> = source
        .nodes
        .values()
        .filter(|n| n.instance.is_some() && n.instance_origin.is_none() && !owned.contains(&n.id))
        .filter(|n| selected.is_none_or(|ids| ids.contains(&n.id)))
        .map(|n| n.id.as_str())
        .collect();
    // A malformed foreign archive can put a symbolInstance inside another
    // symbolInstance without origin receipts. Only the outermost instance is
    // an authored placement; its expansion owns all nested layers.
    let roots: Vec<_> = {
        let root_set: BTreeSet<&str> = roots.iter().copied().collect();
        let mut nested_roots = BTreeSet::new();
        for &id in &roots {
            let mut stack: Vec<&str> = source.nodes[id]
                .children
                .iter()
                .map(String::as_str)
                .collect();
            let mut seen = BTreeSet::new();
            while let Some(child) = stack.pop() {
                if !seen.insert(child) {
                    continue;
                }
                if root_set.contains(child) {
                    nested_roots.insert(child);
                }
                if let Some(node) = source.nodes.get(child) {
                    stack.extend(node.children.iter().map(String::as_str));
                }
            }
        }
        roots
            .into_iter()
            .filter(|id| !nested_roots.contains(*id))
            .collect()
    };
    let default_modes = crate::design_system::Modes::default();
    let inherited_modes = if crate::design_system::has_mode_selections(&source) {
        Some(crate::design_system::node_mode_contexts(&source)?)
    } else {
        crate::design_system::validate_mode_ancestry(&source)?;
        None
    };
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
    if roots.is_empty() {
        drop(roots);
        if let Cow::Owned(source) = source {
            *doc = source;
        }
        return Ok(());
    }
    // Builders always read the immutable source. The result owns only rebuilt
    // nodes, so unrelated images, paths, text and metadata are never deep-cloned.
    // Do not publish either removals or replacements until every check succeeds.
    let mut result: BTreeMap<_, _> = source
        .nodes
        .iter()
        .map(|(id, node)| (id.clone(), Cow::Borrowed(node)))
        .collect();
    let mut style_cache = crate::design_system::ParsedStyleCache::default();
    for id in roots {
        if !result.contains_key(id) {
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
        descendants(&result, id, &mut removed)?;
        for child in removed {
            if let Some(n) = result.remove(&child) {
                if let Some(limit) = byte_limit {
                    bytes = bytes.saturating_sub(encoded_len(&n, limit)? + child.len() + 4);
                }
            }
        }
        let placement = &source.nodes[id];
        if let Some(limit) = byte_limit {
            bytes = bytes.saturating_sub(encoded_len(&result[id], limit)? + id.len() + 4);
        }
        let mut builder = Builder {
            source: &source,
            templates: &templates,
            sets: &sets,
            styles: &mut style_cache,
            output: Default::default(),
            owner: id.to_owned(),
            stack: Vec::new(),
            budget: crate::capacity::node_limit()
                .saturating_add(1)
                .saturating_sub(result.len()),
            remaining_bytes: byte_limit.map(|limit| limit.saturating_sub(bytes)),
            slots: BTreeMap::new(),
            override_remaps: Vec::new(),
            ref_scopes: Vec::new(),
        };
        builder.instance(
            placement,
            placement.instance.as_ref().unwrap(),
            "",
            &Overrides::new(),
            (id.to_owned(), None),
            LayerContext {
                depth: 0,
                modes: inherited_modes
                    .as_ref()
                    .map_or(&default_modes, |contexts| &contexts[id].inherited),
            },
            false,
        )?;
        if let (Some(limit), Some(remaining)) = (byte_limit, builder.remaining_bytes) {
            bytes = limit - remaining;
        }
        for (key, n) in builder.output {
            if key.as_str() != id && result.contains_key(&key) {
                return Err("Generated instance layer collides with an authored layer".into());
            }
            result.insert(key, Cow::Owned(n));
        }
    }
    drop(templates);
    drop(sets);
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
    let mut doc: Document = crate::parse_json_str_fast(json)?;
    doc.validate()?;
    doc.nodes.share();
    let before_nodes = doc.nodes.clone();
    crate::design_system::resolve_authored(&mut doc)?;
    resolve(&mut doc)?;
    let fonts = fonts.with_resources(&doc.fonts)?;
    layout::resolve_with_smart_layout(&mut doc, &fonts, None, reflow_smart)?;
    crate::curve_boolean::resolve_with_fonts(&mut doc, &fonts)?;
    check_budget(&doc)?;
    let nodes: BTreeMap<String, Node> = doc
        .nodes
        .iter()
        .filter(|(id, n)| !doc.nodes.ptr_eq_node(&before_nodes, id) && before_nodes.get(*id) != Some(*n))
        .map(|(id, n)| (id.clone(), n.clone()))
        .collect();
    let removed: Vec<String> = before_nodes
        .keys()
        .filter(|id| !doc.nodes.contains_key(*id))
        .cloned()
        .collect();
    if !nodes.is_empty() || !removed.is_empty() {
        doc.validate()?;
    }
    serde_json::to_string(&Changes { nodes, removed }).map_err(|e| e.to_string())
}

#[cfg(test)]
mod resolved_document_tests;
