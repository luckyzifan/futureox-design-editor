//! Authored variables/styles. Resolution is deterministic and never evaluates code.
use crate::scene::{Document, Node};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// Structural mode limit shared by validation and FIG import.
pub const MAX_DOCUMENT_VARIABLE_MODES: usize = 40;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct DesignSystem {
    /// Shared, immutable encoded images in this document only. A reference
    /// never grants access to a path, a network location or a host bitmap.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub raster_assets: BTreeMap<String, std::sync::Arc<str>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub sketch_datasets: crate::sketch_data::Catalog,
    /// Imported font identities awaiting a real document font resource. These
    /// are provenance, never executable font references or variable bindings.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub font_sources: BTreeMap<String, FontSource>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub motion_text_styles: BTreeMap<String, crate::animation_text::SavedStyle>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub annotation_categories: Vec<crate::reviews::AnnotationCategory>,
    pub collections: BTreeMap<String, Collection>,
    pub variables: BTreeMap<String, Variable>,
    pub active_modes: BTreeMap<String, String>,
    pub styles: BTreeMap<String, SharedStyle>,
    pub libraries: BTreeMap<String, LibraryVersion>,
    /// Raw Sketch document-level payloads without a kernel-native home
    /// (sharedSwatches, foreign style/swatch lists, library metadata,
    /// per-shared-style color fidelity). Keyed by the document.json
    /// container name and re-emitted verbatim on `.sketch` export.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub sketch_containers: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct FontSource {
    pub style: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub runs: BTreeMap<String, String>,
    /// Source names the user explicitly replaced. Provenance stays in `style`
    /// and `runs`; a built-in substitute keeps font id `default`, so this set
    /// is what stops that layer from looking missing forever.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub resolved: BTreeSet<String>,
    /// SHA-1 of the font file the source measured, when the file recorded one.
    /// A family name is not this digest. Matching may use only the bytes that
    /// hash to it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub digest: Option<String>,
    /// Per-run SHA-1, keyed by the same index as `runs`.
    #[serde(
        default,
        rename = "runDigests",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub run_digests: BTreeMap<String, String>,
}
pub const MAX_COLLECTION_INHERITANCE_DEPTH: usize = 16;
/// Official Figma maximum modes per variable collection.
pub const MAX_COLLECTION_MODES: usize = 40;
fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Collection {
    pub name: String,
    pub modes: Vec<String>,
    pub default_mode: String,
    /// Figma `hiddenFromPublishing`: private local collection excluded from published libraries.
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden_from_publishing: bool,
    /// Optional parent collection ID for Figma Extended Variable Collections.
    #[serde(
        rename = "extendsCollectionId",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub extends_collection_id: Option<String>,
    /// Sparse per-inherited-variable mode overrides (`variableId -> modeName -> value`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub overrides: BTreeMap<String, BTreeMap<String, Value>>,
}
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CodeSyntax {
    #[serde(default, rename = "WEB", skip_serializing_if = "String::is_empty")]
    pub web: String,
    #[serde(default, rename = "ANDROID", skip_serializing_if = "String::is_empty")]
    pub android: String,
    #[serde(default, rename = "iOS", skip_serializing_if = "String::is_empty")]
    pub ios: String,
}
impl CodeSyntax {
    pub fn is_empty(&self) -> bool {
        self.web.is_empty() && self.android.is_empty() && self.ios.is_empty()
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Variable {
    pub name: String,
    pub collection: String,
    pub kind: String,
    pub values: BTreeMap<String, Value>,
    /// Figma `hiddenFromPublishing`: private local variable excluded from published libraries.
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden_from_publishing: bool,
    /// Figma variable scopes. Absent means every field of this kind.
    /// An empty list is hidden from pickers; existing bindings still resolve.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scopes: Option<Vec<String>>,
    /// Figma variable details. Empty means unset and is omitted from the file.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(
        default,
        rename = "codeSyntax",
        skip_serializing_if = "CodeSyntax::is_empty"
    )]
    pub code_syntax: CodeSyntax,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SharedStyle {
    /// Figma `hiddenFromPublishing`: private local style excluded from published libraries.
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden_from_publishing: bool,
    /// Native Sketch paint styles may include the receiving layer's corners.
    /// Disabled styles retain their values but leave the layer geometry alone.
    #[serde(
        default,
        rename = "sketchCorners",
        skip_serializing_if = "Option::is_none",
        deserialize_with = "SharedCorners::read"
    )]
    pub sketch_corners: Option<SharedCorners>,
    pub name: String,
    pub kind: String,
    pub value: Value,
    /// Paint styles may carry the borders/shadows of a full Sketch layer
    /// style (22 号字典 §6: layerStyles objects hold fills + borders +
    /// shadows together). Applied to `strokes` alongside `fills`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strokes: Vec<crate::scene::Stroke>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub effects: Vec<crate::scene::Effect>,
    /// Style-level variable bindings (Figma color/text/effect styles bound to
    /// design variables so switching modes updates all consumers of the style).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub bindings: BTreeMap<String, String>,
}
/// Shared-style `value` is raw authored JSON and some resolution rules use
/// field presence (`align`, `direction`, `writingMode`, ...) as an override
/// signal. Typed import strings therefore write the same full default fields
/// that the pre-compaction serializer emitted instead of leaving them out.
pub(crate) fn shared_paint_value(paint: &crate::scene::Paint) -> Result<Value, serde_json::Error> {
    let mut value = serde_json::to_value(paint)?;
    if let Some(object) = value.as_object_mut() {
        object
            .entry("opacity")
            .or_insert_with(|| serde_json::json!(1.0));
        object
            .entry("visible")
            .or_insert_with(|| serde_json::json!(true));
        object
            .entry("stops")
            .or_insert_with(|| serde_json::json!([]));
        object
            .entry("fit")
            .or_insert_with(|| serde_json::json!("cover"));
        object
            .entry("blend")
            .or_insert_with(|| serde_json::json!("normal"));
    }
    Ok(value)
}

pub(crate) fn shared_paint_values(
    paints: &[crate::scene::Paint],
) -> Result<Value, serde_json::Error> {
    let mut values = Vec::with_capacity(paints.len());
    for paint in paints {
        values.push(shared_paint_value(paint)?);
    }
    Ok(Value::Array(values))
}

pub(crate) fn shared_text_style_value(
    style: &crate::font::TextStyle,
) -> Result<Value, serde_json::Error> {
    let mut value = serde_json::to_value(style)?;
    if let Some(object) = value.as_object_mut() {
        object
            .entry("paragraphSpacing")
            .or_insert_with(|| serde_json::json!(style.paragraph_spacing));
        object
            .entry("paragraphIndent")
            .or_insert_with(|| serde_json::json!(style.paragraph_indent));
        object
            .entry("fontId")
            .or_insert_with(|| serde_json::json!(style.font_id));
        object
            .entry("fallbacks")
            .or_insert_with(|| serde_json::json!(style.fallbacks));
        object
            .entry("weight")
            .or_insert_with(|| serde_json::json!(style.weight));
        object
            .entry("lineHeight")
            .or_insert_with(|| serde_json::json!(style.line_height));
        object
            .entry("letterSpacing")
            .or_insert_with(|| serde_json::json!(style.letter_spacing));
        object
            .entry("wrap")
            .or_insert_with(|| serde_json::json!(style.wrap));
        object
            .entry("align")
            .or_insert_with(|| serde_json::json!(style.align));
        object
            .entry("direction")
            .or_insert_with(|| serde_json::json!(style.direction));
        object
            .entry("features")
            .or_insert_with(|| serde_json::json!(style.features));
        object
            .entry("variations")
            .or_insert_with(|| serde_json::json!(style.variations));
        object
            .entry("writingMode")
            .or_insert_with(|| serde_json::json!(style.writing_mode));
    }
    Ok(value)
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SharedCorners {
    pub enabled: bool,
    pub radii: [f64; 4],
    pub style: u8,
    pub smoothing: f64,
    pub prefers_concentric: bool,
}

impl SharedCorners {
    fn read<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<Self>, D::Error> {
        let value = Self::deserialize(input)?;
        if !value.valid() {
            return Err(serde::de::Error::custom("Invalid shared corner settings"));
        }
        Ok(Some(value))
    }

    pub(crate) fn valid(&self) -> bool {
        self.style <= 4
            && (0. ..=1.).contains(&self.smoothing)
            && self
                .radii
                .iter()
                .all(|r| (0. ..=crate::interop::MAX_SKETCH_RADIUS).contains(r))
    }

    pub(crate) fn apply(&self, node: &mut Node) {
        if !self.enabled || !matches!(node.kind.as_str(), "frame" | "rectangle") {
            return;
        }
        node.radii = self.radii;
        node.corner_style = crate::interop::cut_corner_style(i64::from(self.style), false);
        node.corner_styles = None;
        node.smoothing = if self.style == 1 { self.smoothing } else { 0. };
        node.auto_corners = self.prefers_concentric;
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LibraryVersion {
    #[serde(default)]
    pub page_id: Option<String>,
    pub name: String,
    pub version: u32,
    pub digest: String,
    pub component_ids: Vec<String>,
    #[serde(default)]
    pub node_map: BTreeMap<String, String>,
}

/// Persistent scopes keep inherited selections shared. In particular, long
/// collection/mode names in a small design system must not be copied once per
/// scene node (which would turn a valid small document into gigabytes of state).
#[derive(Clone, Default)]
pub(crate) struct Modes(Option<std::sync::Arc<ModeScope>>);
struct ModeScope {
    parent: Modes,
    selections: std::sync::Arc<BTreeMap<String, String>>,
}
impl Modes {
    fn with_shared(&self, selections: std::sync::Arc<BTreeMap<String, String>>) -> Self {
        if selections.is_empty() {
            return self.clone();
        }
        Self(Some(std::sync::Arc::new(ModeScope {
            parent: self.clone(),
            selections,
        })))
    }
    pub(crate) fn with(&self, selections: &BTreeMap<String, String>) -> Self {
        if selections.is_empty() {
            return self.clone();
        }
        self.with_shared(std::sync::Arc::new(selections.clone()))
    }
}
trait ModeSelection {
    fn mode(&self, collection: &str) -> Option<&str>;
    fn extending_collection_for<'a>(
        &self,
        system: &'a DesignSystem,
        base_collection: &str,
    ) -> Option<&'a str>;
}

fn unique_extending_in_map<'a>(
    system: &'a DesignSystem,
    base_collection: &str,
    selections: &BTreeMap<String, String>,
) -> Option<&'a str> {
    // Document active_modes always carries every collection (including the
    // base). An extended collection only participates there when its active
    // mode is an explicit non-default selection; a layer that selects the base
    // collection explicitly still blocks inheritance in ModeSelection for
    // Modes.
    let base_selected = selections.contains_key(base_collection);
    let mut candidates: Vec<(&'a str, Vec<&'a str>)> = Vec::new();
    for (key, selected_mode) in selections {
        if key == base_collection {
            continue;
        }
        let Some((col_key, col)) = system.collections.get_key_value(key) else {
            continue;
        };
        if col.extends_collection_id.is_none() {
            continue;
        }
        if base_selected && selected_mode == &col.default_mode {
            continue;
        }
        if let Ok(chain) = collection_inheritance_chain(system, col_key.as_str())
            && chain.contains(&base_collection)
        {
            candidates.push((col_key.as_str(), chain));
        }
    }
    if candidates.is_empty() {
        return None;
    }
    if candidates.len() == 1 {
        return Some(candidates[0].0);
    }
    candidates.sort_by(|a, b| b.1.len().cmp(&a.1.len()));
    let (deepest_id, deepest_chain) = &candidates[0];
    if candidates[1..]
        .iter()
        .all(|(other, _)| deepest_chain.contains(other))
    {
        Some(*deepest_id)
    } else {
        None
    }
}

impl ModeSelection for BTreeMap<String, String> {
    fn mode(&self, collection: &str) -> Option<&str> {
        self.get(collection).map(String::as_str)
    }
    fn extending_collection_for<'a>(
        &self,
        system: &'a DesignSystem,
        base_collection: &str,
    ) -> Option<&'a str> {
        unique_extending_in_map(system, base_collection, self)
    }
}
impl ModeSelection for Modes {
    fn mode(&self, collection: &str) -> Option<&str> {
        let mut scope = self.0.as_deref();
        while let Some(current) = scope {
            if let Some(mode) = current.selections.get(collection) {
                return Some(mode);
            }
            scope = current.parent.0.as_deref();
        }
        None
    }
    fn extending_collection_for<'a>(
        &self,
        system: &'a DesignSystem,
        base_collection: &str,
    ) -> Option<&'a str> {
        let mut scope = self.0.as_deref();
        while let Some(current) = scope {
            if let Some(child) =
                unique_extending_in_map(system, base_collection, &current.selections)
            {
                return Some(child);
            }
            if current.selections.contains_key(base_collection) {
                return None;
            }
            scope = current.parent.0.as_deref();
        }
        None
    }
}

/// Return `[collection_id, parent_id, grandparent_id, ...]` enforcing existence,
/// acyclicity, and max depth `MAX_COLLECTION_INHERITANCE_DEPTH` (16).
pub fn collection_inheritance_chain<'a>(
    system: &'a DesignSystem,
    collection_id: &'a str,
) -> Result<Vec<&'a str>, String> {
    let (first_key, _) = system
        .collections
        .get_key_value(collection_id)
        .ok_or("Missing variable collection")?;
    let mut chain = vec![first_key.as_str()];
    let mut current = first_key.as_str();
    let mut depth = 0usize;
    while let Some(parent_id) = system
        .collections
        .get(current)
        .and_then(|c| c.extends_collection_id.as_deref())
    {
        if parent_id.is_empty() {
            return Err("Extended parent collection does not exist".into());
        }
        depth += 1;
        if depth > MAX_COLLECTION_INHERITANCE_DEPTH || chain.contains(&parent_id) {
            return Err("Collection inheritance cycle or depth exceeded".into());
        }
        let (parent_key, _) = system
            .collections
            .get_key_value(parent_id)
            .ok_or("Extended parent collection does not exist")?;
        chain.push(parent_key.as_str());
        current = parent_key.as_str();
    }
    Ok(chain)
}

/// Fail-closed validation of extended variable collection inheritance links,
/// depth <= 16, acyclicity, and sparse override invariants.
pub fn validate_collection_inheritance(system: &DesignSystem) -> Result<(), String> {
    for (id, c) in &system.collections {
        if c.extends_collection_id.is_some() {
            collection_inheritance_chain(system, id)?;
        }
        if !c.overrides.is_empty() {
            if c.extends_collection_id.is_none() {
                return Err("Collection overrides require extendsCollectionId".into());
            }
            if c.overrides.len() > 4096 {
                return Err("Design system budget exceeded".into());
            }
            let chain = collection_inheritance_chain(system, id)?;
            let ancestors: BTreeSet<&str> = chain.into_iter().skip(1).collect();
            for (var_id, mode_map) in &c.overrides {
                let v = system
                    .variables
                    .get(var_id)
                    .ok_or("Missing overridden variable")?;
                if !ancestors.contains(v.collection.as_str()) {
                    return Err("Overridden variable must belong to an ancestor collection".into());
                }
                for (mode, raw_val) in mode_map {
                    if !c.modes.contains(mode) {
                        return Err("Unknown collection override mode".into());
                    }
                    if let Some(alias) = raw_val.get("alias").and_then(Value::as_str) {
                        let target = system
                            .variables
                            .get(alias)
                            .ok_or("Missing variable alias")?;
                        if target.kind != v.kind {
                            return Err("Variable alias type mismatch".into());
                        }
                    } else if raw_val.is_object() || raw_val.is_array() || raw_val.is_null() {
                        return Err("Invalid typed variable value".into());
                    }
                }
            }
        }
    }
    if alias_cycle(system) {
        return Err("Variable alias cycle or depth exceeded".into());
    }
    Ok(())
}

pub fn value(
    system: &DesignSystem,
    id: &str,
    modes: &BTreeMap<String, String>,
) -> Result<Value, String> {
    value_in_with_collection(system, None, id, modes)
}

pub fn value_in_collection(
    system: &DesignSystem,
    collection_id: &str,
    id: &str,
    modes: &BTreeMap<String, String>,
) -> Result<Value, String> {
    value_in_with_collection(system, Some(collection_id), id, modes)
}

fn value_in<'a>(
    system: &'a DesignSystem,
    id: &'a str,
    modes: &impl ModeSelection,
) -> Result<Value, String> {
    value_ref_in_with_collection(system, None, id, modes).cloned()
}

/// Resolve a variable with the kernel's inherited [`Modes`] context. Used by
/// component variant-axis bindings before instance materialization.
pub(crate) fn resolved_value_in_modes(
    system: &DesignSystem,
    id: &str,
    modes: &Modes,
) -> Result<Value, String> {
    value_in(system, id, modes)
}

fn value_in_with_collection<'a>(
    system: &'a DesignSystem,
    start_collection: Option<&'a str>,
    id: &'a str,
    modes: &impl ModeSelection,
) -> Result<Value, String> {
    value_ref_in_with_collection(system, start_collection, id, modes).cloned()
}

fn value_ref_in<'a>(
    system: &'a DesignSystem,
    id: &'a str,
    modes: &impl ModeSelection,
) -> Result<&'a Value, String> {
    value_ref_in_with_collection(system, None, id, modes)
}

fn value_ref_in_with_collection<'a>(
    system: &'a DesignSystem,
    start_collection: Option<&'a str>,
    mut id: &'a str,
    modes: &impl ModeSelection,
) -> Result<&'a Value, String> {
    let mut seen: Vec<&str> = Vec::new();
    let mut active_col_hint = start_collection;
    loop {
        if seen.len() >= 64 || seen.contains(&id) {
            return Err("Variable alias cycle or depth exceeded".into());
        }
        seen.push(id);
        let v = system.variables.get(id).ok_or("Missing variable")?;
        let v_col = v.collection.as_str();
        let (resolve_col, cached_chain) = if let Some(ctx_col) = active_col_hint {
            let chain = collection_inheritance_chain(system, ctx_col)?;
            if chain.contains(&v_col) {
                (ctx_col, Some(chain))
            } else {
                (
                    modes
                        .extending_collection_for(system, v_col)
                        .unwrap_or(v_col),
                    None,
                )
            }
        } else {
            (
                modes
                    .extending_collection_for(system, v_col)
                    .unwrap_or(v_col),
                None,
            )
        };
        let start_c = system
            .collections
            .get(resolve_col)
            .ok_or("Missing variable collection")?;
        let requested_mode = modes.mode(resolve_col).unwrap_or(&start_c.default_mode);
        let chain = match cached_chain {
            Some(chain) => chain,
            None => collection_inheritance_chain(system, resolve_col)?,
        };
        let mut found: Option<&Value> = None;
        for (step, &cid) in chain.iter().enumerate() {
            let c = system
                .collections
                .get(cid)
                .ok_or("Missing variable collection")?;
            let mode = if step == 0 {
                requested_mode
            } else if c.modes.iter().any(|m| m == requested_mode) {
                requested_mode
            } else {
                c.default_mode.as_str()
            };
            if let Some(override_val) = c.overrides.get(id).and_then(|m| m.get(mode)) {
                found = Some(override_val);
                break;
            }
            if v_col == cid {
                found = v.values.get(mode);
                break;
            }
        }
        let x = found.ok_or("Missing variable mode value")?;
        if let Some(alias) = x.get("alias").and_then(Value::as_str) {
            let target = system
                .variables
                .get(alias)
                .ok_or("Missing variable alias")?;
            if target.kind != v.kind {
                return Err("Variable alias type mismatch".into());
            }
            active_col_hint = Some(resolve_col);
            id = alias;
        } else {
            return Ok(x);
        }
    }
}

/// Effective variable entry resolved for a collection (local or inherited).
#[derive(Clone, Debug, PartialEq)]
pub struct EffectiveVariable {
    pub id: String,
    pub source_collection_id: String,
    pub inherited: bool,
    pub overridden: bool,
    pub overridden_modes: Vec<String>,
    pub effective_values: BTreeMap<String, Value>,
}

pub fn create_extended_collection(
    system: &mut DesignSystem,
    parent_id: &str,
    id: String,
    name: String,
    modes: Option<Vec<String>>,
) -> Result<(), String> {
    if id.is_empty()
        || system.collections.contains_key(&id)
        || name.trim().is_empty()
        || name.len() > 512
    {
        return Err("Invalid collection id or name".into());
    }
    let chain = collection_inheritance_chain(system, parent_id)?;
    if chain.len() > MAX_COLLECTION_INHERITANCE_DEPTH {
        return Err("Collection inheritance cycle or depth exceeded".into());
    }
    let parent = system
        .collections
        .get(parent_id)
        .ok_or("Extended parent collection does not exist")?;
    let next_modes = modes.unwrap_or_else(|| parent.modes.clone());
    if next_modes.is_empty()
        || next_modes.len() > MAX_DOCUMENT_VARIABLE_MODES
        || next_modes.iter().collect::<BTreeSet<_>>().len() != next_modes.len()
    {
        return Err("Invalid collection modes".into());
    }
    let default_mode = if next_modes.contains(&parent.default_mode) {
        parent.default_mode.clone()
    } else {
        next_modes[0].clone()
    };
    system.collections.insert(
        id.clone(),
        Collection {
            name: name.trim().to_string(),
            hidden_from_publishing: false,
            modes: next_modes,
            default_mode: default_mode.clone(),
            extends_collection_id: Some(parent_id.to_string()),
            overrides: BTreeMap::new(),
        },
    );
    system.active_modes.insert(id.clone(), default_mode);
    if let Err(err) = validate_collection_inheritance(system) {
        system.collections.remove(&id);
        system.active_modes.remove(&id);
        return Err(err);
    }
    Ok(())
}

pub fn list_effective_variables_for_collection(
    system: &DesignSystem,
    collection_id: &str,
) -> Result<Vec<EffectiveVariable>, String> {
    let chain = collection_inheritance_chain(system, collection_id)?;
    let chain_set: BTreeSet<&str> = chain.iter().copied().collect();
    let target = system
        .collections
        .get(collection_id)
        .ok_or("Missing variable collection")?;
    let mut entries = Vec::new();
    for (id, variable) in &system.variables {
        if !chain_set.contains(variable.collection.as_str()) {
            continue;
        }
        let inherited = variable.collection != collection_id;
        let overridden_modes: Vec<String> = if inherited {
            target
                .overrides
                .get(id)
                .map(|m| {
                    target
                        .modes
                        .iter()
                        .filter(|mode| m.contains_key(*mode))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let mut effective_values = BTreeMap::new();
        for mode in &target.modes {
            for (step, &cid) in chain.iter().enumerate() {
                let c = &system.collections[cid];
                let lookup_mode = if step == 0 {
                    mode.as_str()
                } else if c.modes.iter().any(|m| m == mode) {
                    mode.as_str()
                } else {
                    c.default_mode.as_str()
                };
                if let Some(ov) = c.overrides.get(id).and_then(|m| m.get(lookup_mode)) {
                    effective_values.insert(mode.clone(), ov.clone());
                    break;
                }
                if variable.collection == cid {
                    if let Some(val) = variable.values.get(lookup_mode) {
                        effective_values.insert(mode.clone(), val.clone());
                    }
                    break;
                }
            }
        }
        entries.push(EffectiveVariable {
            id: id.clone(),
            source_collection_id: variable.collection.clone(),
            inherited,
            overridden: !overridden_modes.is_empty(),
            overridden_modes,
            effective_values,
        });
    }
    Ok(entries)
}

pub fn set_collection_override(
    system: &mut DesignSystem,
    collection_id: &str,
    variable_id: &str,
    mode: &str,
    value: Value,
) -> Result<(), String> {
    let chain = collection_inheritance_chain(system, collection_id)?;
    if chain.len() < 2 {
        return Err("Collection overrides require extendsCollectionId".into());
    }
    let ancestors: BTreeSet<&str> = chain.into_iter().skip(1).collect();
    let variable = system
        .variables
        .get(variable_id)
        .ok_or("Missing overridden variable")?;
    if !ancestors.contains(variable.collection.as_str()) {
        return Err("Overridden variable must belong to an ancestor collection".into());
    }
    let previous = system
        .collections
        .get(collection_id)
        .ok_or("Missing variable collection")?
        .overrides
        .clone();
    {
        let col = system
            .collections
            .get_mut(collection_id)
            .ok_or("Missing variable collection")?;
        if !col.modes.iter().any(|m| m == mode) {
            return Err("Unknown collection override mode".into());
        }
        col.overrides
            .entry(variable_id.to_string())
            .or_default()
            .insert(mode.to_string(), value);
    }
    if let Err(err) = validate_collection_inheritance(system) {
        if let Some(col) = system.collections.get_mut(collection_id) {
            col.overrides = previous;
        }
        return Err(err);
    }
    Ok(())
}

pub fn clear_collection_override(
    system: &mut DesignSystem,
    collection_id: &str,
    variable_id: &str,
    mode: Option<&str>,
) -> Result<bool, String> {
    let col = system
        .collections
        .get_mut(collection_id)
        .ok_or("Missing variable collection")?;
    match mode {
        None => Ok(col.overrides.remove(variable_id).is_some()),
        Some(mode_name) => {
            let Some(mode_map) = col.overrides.get_mut(variable_id) else {
                return Ok(false);
            };
            let removed = mode_map.remove(mode_name).is_some();
            if mode_map.is_empty() {
                col.overrides.remove(variable_id);
            }
            Ok(removed)
        }
    }
}
pub(crate) fn binding_kind(path: &str) -> Option<&'static str> {
    if component_variant_path(path).is_some() {
        None
    } else if valid_property(path) {
        Some(expected(path))
    } else {
        None
    }
}
/// Text content accepts a string or a number. A number is formatted when the
/// binding is resolved; the variable itself stays numeric.
pub fn binding_accepts(path: &str, kind: &str) -> bool {
    if component_variant_path(path).is_some() {
        return matches!(kind, "string" | "number" | "boolean");
    }
    let Some(expected_kind) = binding_kind(path) else {
        return false;
    };
    (path == "text" && (kind == "string" || kind == "number"))
        || (path.starts_with("componentOverrides.")
            && matches!(kind, "string" | "boolean" | "number"))
        || kind == expected_kind
}
pub(crate) fn valid_variable_description(value: &str) -> bool {
    valid_variable_text(value, 4096, true)
}
pub(crate) fn valid_variable_code(value: &str) -> bool {
    valid_variable_text(value, 256, false)
}
fn valid_variable_text(value: &str, limit: usize, allow_break: bool) -> bool {
    value.len() <= limit
        && value
            .chars()
            .all(|c| !c.is_control() || (allow_break && (c == '\n' || c == '\t')))
}
/// Whole numbers stay unpadded. A value that is exact at two decimal places
/// uses those places (`42.5` → `42.50`); any finer value keeps its digits.
pub(crate) fn number_variable_text(value: f64) -> String {
    if !value.is_finite() {
        return String::new();
    }
    if value == 0.0 {
        return "0".into();
    }
    let nearest = value.round();
    if (value - nearest).abs() <= 1e-9 && nearest.abs() <= 10_000_000.0 {
        return format!("{}", nearest as i64);
    }
    let cents = (value * 100.0).round() / 100.0;
    if (cents - value).abs() <= 1e-9 {
        return format!("{:.2}", value);
    }
    let mut text = format!("{value:.10}");
    while text.ends_with('0') {
        text.pop();
    }
    if text.ends_with('.') {
        text.pop();
    }
    text
}

pub fn valid_property(path: &str) -> bool {
    matches!(
        path,
        "width"
            | "height"
            | "opacity"
            | "visible"
            | "text"
            | "fontSize"
            | "cornerRadius"
            | "layout.gap"
            | "layout.lineGap"
            | "textStyle.fontId"
            | "textStyle.weight"
            | "textStyle.lineHeight"
            | "textStyle.letterSpacing"
            | "textStyle.paragraphSpacing"
            | "textStyle.paragraphIndent"
            | "sizing.minWidth"
            | "sizing.maxWidth"
            | "sizing.minHeight"
            | "sizing.maxHeight"
    ) || indexed_field(path, "fills.", &["color", "opacity"], 16)
        || fill_stop_color_path(path)
        || indexed_field(path, "strokes.", &["width"], 16)
        || stroke_paint_path(path, &["color", "opacity"])
        || stroke_stop_color_path(path)
        || indexed_field(
            path,
            "effects.",
            &["color", "radius", "spread", "x", "y"],
            16,
        )
        || effect_glass_tint_path(path)
        || indexed_field(path, "textRuns.", &["color"], 64)
        || indexed_field(
            path,
            "layoutGrids.",
            &["count", "sectionSize", "gutterSize", "offset", "color"],
            32,
        )
        || component_override_path(path)
        || component_variant_path(path).is_some()
        || path
            .strip_prefix("strokeWeights.")
            .is_some_and(|index| index.parse::<usize>().is_ok_and(|index| index < 4))
        || path
            .strip_prefix("radii.")
            .is_some_and(|index| index.parse::<usize>().is_ok_and(|index| index < 4))
        || path
            .strip_prefix("layout.padding.")
            .is_some_and(|index| index.parse::<usize>().is_ok_and(|index| index < 4))
}

fn stroke_paint_path(path: &str, fields: &[&str]) -> bool {
    let Some(rest) = path.strip_prefix("strokes.") else {
        return false;
    };
    let mut parts = rest.split('.');
    let (Some(index), Some("paint"), Some(field), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    fields.contains(&field) && index.parse::<usize>().is_ok_and(|index| index < 16)
}

fn stroke_color_path(path: &str) -> bool {
    stroke_paint_path(path, &["color"])
}

fn stroke_opacity_path(path: &str) -> bool {
    stroke_paint_path(path, &["opacity"])
}

fn fill_stop_color_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("fills.") else {
        return false;
    };
    let mut parts = rest.split('.');
    let (Some(fill_idx), Some("stops"), Some(stop_idx), Some("color"), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return false;
    };
    fill_idx.parse::<usize>().is_ok_and(|i| i < 16)
        && stop_idx
            .parse::<usize>()
            .is_ok_and(|i| i < crate::capacity::gradient_stops_limit())
}

fn stroke_stop_color_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("strokes.") else {
        return false;
    };
    let mut parts = rest.split('.');
    let (Some(stroke_idx), Some("paint"), Some("stops"), Some(stop_idx), Some("color"), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return false;
    };
    stroke_idx.parse::<usize>().is_ok_and(|i| i < 16)
        && stop_idx
            .parse::<usize>()
            .is_ok_and(|i| i < crate::capacity::gradient_stops_limit())
}

fn effect_glass_tint_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("effects.") else {
        return false;
    };
    let mut parts = rest.split('.');
    let (Some(index), Some("glass"), Some("tintColor"), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    index.parse::<usize>().is_ok_and(|index| index < 16)
}

fn component_override_path(path: &str) -> bool {
    let Some(key) = path.strip_prefix("componentOverrides.") else {
        return false;
    };
    !key.is_empty() && key.len() <= 128 && !key.contains('.') && !key.chars().any(char::is_control)
}
/// Variant axis binding path (`componentVariants.<axis>`). The axis may contain
/// dots; everything after the prefix is the variant axis name.
pub(crate) fn component_variant_path(path: &str) -> Option<&str> {
    let axis = path.strip_prefix("componentVariants.")?;
    crate::components::valid_variant_axis(axis).then_some(axis)
}

fn indexed_field(path: &str, prefix: &str, fields: &[&str], limit: usize) -> bool {
    let Some(rest) = path.strip_prefix(prefix) else {
        return false;
    };
    let mut parts = rest.split('.');
    let (Some(index), Some(field), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    fields.contains(&field) && index.parse::<usize>().is_ok_and(|index| index < limit)
}
fn expected(path: &str) -> &'static str {
    if path.ends_with(".color") || path.ends_with(".tintColor") || path == "color" {
        "color"
    } else if path == "text"
        || path == "textStyle.fontId"
        || path.starts_with("componentOverrides.")
    {
        "string"
    } else if path == "visible" {
        "boolean"
    } else {
        "number"
    }
}

const COLOR_SCOPES: &[&str] = &[
    "ALL_FILLS",
    "FRAME_FILL",
    "SHAPE_FILL",
    "TEXT_FILL",
    "STROKE_COLOR",
    "EFFECT_COLOR",
];
const NUMBER_SCOPES: &[&str] = &[
    "TEXT_CONTENT",
    "CORNER_RADIUS",
    "WIDTH_HEIGHT",
    "GAP",
    "STROKE_FLOAT",
    "EFFECT_FLOAT",
    "OPACITY",
    "COLOR_OPACITY",
    "FONT_WEIGHT",
    "FONT_SIZE",
    "LINE_HEIGHT",
    "LETTER_SPACING",
    "PARAGRAPH_SPACING",
    "PARAGRAPH_INDENT",
];
const STRING_SCOPES: &[&str] = &["TEXT_CONTENT", "FONT_FAMILY", "FONT_STYLE"];
const FILL_COLOR_SCOPES: &[&str] = &["ALL_FILLS", "FRAME_FILL", "SHAPE_FILL", "TEXT_FILL"];
const FRAME_FILL_SCOPES: &[&str] = &["ALL_FILLS", "FRAME_FILL"];
const SHAPE_FILL_SCOPES: &[&str] = &["ALL_FILLS", "SHAPE_FILL"];
const TEXT_FILL_SCOPES: &[&str] = &["ALL_FILLS", "TEXT_FILL"];
const STROKE_COLOR_SCOPES: &[&str] = &["STROKE_COLOR"];
const EFFECT_COLOR_SCOPES: &[&str] = &["EFFECT_COLOR"];
const EFFECT_FLOAT_SCOPES: &[&str] = &["EFFECT_FLOAT"];
const FONT_FAMILY_SCOPES: &[&str] = &["FONT_FAMILY", "FONT_STYLE"];
const WIDTH_HEIGHT_SCOPES: &[&str] = &["WIDTH_HEIGHT"];
const OPACITY_SCOPES: &[&str] = &["OPACITY"];
const COLOR_OPACITY_SCOPES: &[&str] = &["COLOR_OPACITY"];
const TEXT_CONTENT_SCOPES: &[&str] = &["TEXT_CONTENT"];
const FONT_SIZE_SCOPES: &[&str] = &["FONT_SIZE"];
const GAP_SCOPES: &[&str] = &["GAP"];
const FONT_WEIGHT_SCOPES: &[&str] = &["FONT_WEIGHT"];
const LINE_HEIGHT_SCOPES: &[&str] = &["LINE_HEIGHT"];
const LETTER_SPACING_SCOPES: &[&str] = &["LETTER_SPACING"];
const PARAGRAPH_SPACING_SCOPES: &[&str] = &["PARAGRAPH_SPACING"];
const PARAGRAPH_INDENT_SCOPES: &[&str] = &["PARAGRAPH_INDENT"];
const CORNER_RADIUS_SCOPES: &[&str] = &["CORNER_RADIUS"];
const STROKE_FLOAT_SCOPES: &[&str] = &["STROKE_FLOAT"];

fn allowed_scopes(kind: &str) -> &'static [&'static str] {
    match kind {
        "color" => COLOR_SCOPES,
        "number" => NUMBER_SCOPES,
        "string" => STRING_SCOPES,
        _ => &[],
    }
}

/// Absent scopes show the variable for every field of its kind. `ALL_SCOPES`
/// does the same. An empty list is hidden from pickers.
pub fn scope_allows(scopes: Option<&[String]>, path: &str) -> bool {
    scope_allows_for_node(scopes, path, None)
}

/// Node-kind-aware variable scope check (`FRAME_FILL` / `SHAPE_FILL` / `TEXT_FILL`).
pub fn scope_allows_for_node(
    scopes: Option<&[String]>,
    path: &str,
    node_kind: Option<&str>,
) -> bool {
    let Some(scopes) = scopes else {
        return true;
    };
    if scopes.iter().any(|scope| scope == "ALL_SCOPES") {
        return true;
    }
    let Some(needed) = property_scopes_for_node(path, node_kind) else {
        return false;
    };
    scopes.iter().any(|scope| needed.contains(&scope.as_str()))
}

pub fn scopes_valid(kind: &str, scopes: Option<&[String]>) -> bool {
    let Some(scopes) = scopes else {
        return true;
    };
    let allowed = allowed_scopes(kind);
    if allowed.is_empty() || scopes.len() > allowed.len() {
        return false;
    }
    let mut seen = BTreeSet::new();
    scopes
        .iter()
        .all(|scope| seen.insert(scope.as_str()) && allowed.contains(&scope.as_str()))
}

fn fill_scopes_for_node(node_kind: Option<&str>) -> &'static [&'static str] {
    match node_kind {
        Some("frame" | "section" | "group") => FRAME_FILL_SCOPES,
        Some("text") => TEXT_FILL_SCOPES,
        Some(_) => SHAPE_FILL_SCOPES,
        None => FILL_COLOR_SCOPES,
    }
}

fn property_scopes_for_node(
    path: &str,
    node_kind: Option<&str>,
) -> Option<&'static [&'static str]> {
    if path == "width" || path == "height" || path.starts_with("sizing.") {
        return Some(WIDTH_HEIGHT_SCOPES);
    }
    if path == "opacity" {
        return Some(OPACITY_SCOPES);
    }
    if path == "text" || component_override_path(path) {
        return Some(TEXT_CONTENT_SCOPES);
    }
    if path == "textStyle.fontId" {
        return Some(FONT_FAMILY_SCOPES);
    }
    if path == "fontSize" {
        return Some(FONT_SIZE_SCOPES);
    }
    if path == "layout.gap"
        || path == "layout.lineGap"
        || path
            .strip_prefix("layout.padding.")
            .is_some_and(|index| index.parse::<usize>().is_ok_and(|index| index < 4))
    {
        return Some(GAP_SCOPES);
    }
    if path == "textStyle.weight" {
        return Some(FONT_WEIGHT_SCOPES);
    }
    if path == "textStyle.lineHeight" {
        return Some(LINE_HEIGHT_SCOPES);
    }
    if path == "textStyle.letterSpacing" {
        return Some(LETTER_SPACING_SCOPES);
    }
    if path == "textStyle.paragraphSpacing" {
        return Some(PARAGRAPH_SPACING_SCOPES);
    }
    if path == "textStyle.paragraphIndent" {
        return Some(PARAGRAPH_INDENT_SCOPES);
    }
    if path == "cornerRadius" || path.starts_with("radii.") {
        return Some(CORNER_RADIUS_SCOPES);
    }
    if fill_stop_color_path(path) {
        return Some(fill_scopes_for_node(node_kind));
    }
    if let Some(rest) = path.strip_prefix("fills.") {
        let mut parts = rest.split('.');
        return match (parts.next(), parts.next(), parts.next()) {
            (Some(_), Some("color"), None) => Some(fill_scopes_for_node(node_kind)),
            (Some(_), Some("opacity"), None) => Some(COLOR_OPACITY_SCOPES),
            _ => None,
        };
    }
    if indexed_field(path, "textRuns.", &["color"], 64) {
        return Some(fill_scopes_for_node(node_kind));
    }
    if stroke_color_path(path) || stroke_stop_color_path(path) {
        return Some(STROKE_COLOR_SCOPES);
    }
    if stroke_opacity_path(path) {
        return Some(COLOR_OPACITY_SCOPES);
    }
    if indexed_field(path, "effects.", &["color"], 16) || effect_glass_tint_path(path) {
        return Some(EFFECT_COLOR_SCOPES);
    }
    if indexed_field(path, "effects.", &["radius", "x", "y", "spread"], 16) {
        return Some(EFFECT_FLOAT_SCOPES);
    }
    if indexed_field(path, "layoutGrids.", &["color"], 32) {
        return Some(EFFECT_COLOR_SCOPES);
    }
    if indexed_field(
        path,
        "layoutGrids.",
        &["count", "sectionSize", "gutterSize", "offset"],
        32,
    ) {
        return Some(EFFECT_FLOAT_SCOPES);
    }
    if path.starts_with("strokeWeights.")
        || path
            .strip_prefix("strokes.")
            .is_some_and(|rest| rest.ends_with(".width"))
    {
        return Some(STROKE_FLOAT_SCOPES);
    }
    None
}

pub fn set_path(root: &mut Value, path: &str, value: Value) -> Result<(), String> {
    let parts: Vec<_> = path.split('.').collect();
    if parts.is_empty() || parts.iter().any(|part| part.is_empty()) {
        return Err("Binding property does not exist".into());
    }
    let mut target = root;
    for (position, part) in parts[..parts.len() - 1].iter().enumerate() {
        let missing = if let Ok(index) = part.parse::<usize>() {
            target.get_mut(index).is_none()
        } else {
            target.get_mut(*part).is_none()
        };
        if missing {
            // Default-valued fields such as `sizing` are omitted from node JSON.
            // Binding them must create the container instead of rejecting a
            // valid property, including numeric children (`layout.padding.1`).
            // Unknown containers stay rejected so a typo fails closed.
            if !matches!(
                *part,
                "sizing" | "textStyle" | "padding" | "radii" | "strokeWeights"
            ) {
                return Err("Binding property does not exist".into());
            }
            let next = parts[position + 1];
            let placeholder = match (*part, next.parse::<usize>()) {
                ("radii" | "strokeWeights", Ok(_)) => serde_json::json!([0.0, 0.0, 0.0, 0.0]),
                ("padding", Ok(_)) => serde_json::json!([16.0, 16.0, 16.0, 16.0]),
                (_, Ok(index)) => Value::Array((0..=index).map(|_| Value::Null).collect()),
                _ => Value::Object(serde_json::Map::new()),
            };
            target
                .as_object_mut()
                .ok_or("Binding property does not exist")?
                .insert(part.to_string(), placeholder);
        }
        target = if let Ok(index) = part.parse::<usize>() {
            target.get_mut(index)
        } else {
            target.get_mut(*part)
        }
        .ok_or("Binding property does not exist")?;
    }
    let key = parts[parts.len() - 1];
    // Array slots such as radii.0 and layout.padding.1 are numeric. An omitted
    // object field (cornerRadius serializes only when non-zero) is created.
    if let Ok(index) = key.parse::<usize>() {
        let field = target
            .get_mut(index)
            .ok_or("Binding property does not exist")?;
        *field = value;
        return Ok(());
    }
    let object = target
        .as_object_mut()
        .ok_or("Binding property does not exist")?;
    object.insert(key.to_string(), value);
    Ok(())
}

/// Node-side stroke/effect rules applied to a paint style's carried
/// borders/shadows (mirrors scene.rs `validate_nodes` checks so a style can
/// never inject parameters a node could not author).
fn style_binding_allowed(style_kind: &str, path: &str) -> bool {
    match style_kind {
        "paint" => {
            path.starts_with("fills.")
                || path.starts_with("strokes.")
                || path.starts_with("effects.")
        }
        "text" => matches!(
            path,
            "opacity"
                | "fontSize"
                | "textStyle.fontId"
                | "textStyle.weight"
                | "textStyle.lineHeight"
                | "textStyle.letterSpacing"
                | "textStyle.paragraphSpacing"
                | "textStyle.paragraphIndent"
        ),
        "effect" => path.starts_with("effects."),
        _ => false,
    }
}

fn validate_style_parts(doc: &Document, style: &SharedStyle) -> Result<(), String> {
    for paint in style.strokes.iter().map(|s| &s.paint) {
        if !paint.opacity.is_finite()
            || !(0. ..=1.).contains(&paint.opacity)
            || !paint.angle.is_finite()
            || paint.angle.abs() > 1e7
            || !matches!(
                paint.kind.as_str(),
                "solid"
                    | "linear"
                    | "radial"
                    | "angular"
                    | "diamond"
                    | "image"
                    | "mesh"
                    | "pattern"
            )
            || paint.transform.is_some_and(|t| {
                t.0.iter().any(|v| !v.is_finite() || v.abs() > 1e7) || t.inverse().is_err()
            })
            || !matches!(paint.fit.as_str(), "cover" | "contain" | "stretch")
            || paint.stops.len() > crate::capacity::gradient_stops_limit()
            || !crate::blend::valid_mode(&paint.blend)
        {
            return Err("Invalid shared style stroke paint".into());
        }
        crate::color::pixel(doc.color_management, &paint.color, 1.)?;
        for stop in &paint.stops {
            if !stop.offset.is_finite() || !(0. ..=1.).contains(&stop.offset) {
                return Err("Invalid shared style gradient stop".into());
            }
            crate::color::pixel(doc.color_management, &stop.color, 1.)?;
        }
    }
    if style.strokes.len() > 16 {
        return Err("Invalid shared style stroke budget".into());
    }
    for s in &style.strokes {
        crate::stroke::validate(s)?;
    }
    if style.effects.len() > 16 {
        return Err("Invalid shared style effect budget".into());
    }
    for e in &style.effects {
        e.validate_material()?;
        crate::color::pixel(doc.color_management, &e.color, 1.)?;
        if [e.radius, e.spread, e.x, e.y, e.amount, e.opacity]
            .iter()
            .any(|v| !v.is_finite())
            || e.radius < 0.
            || e.radius > 1000.
            || !(0. ..=1.).contains(&e.opacity)
            || !matches!(
                e.kind.as_str(),
                "shadow"
                    | "inner-shadow"
                    | "blur"
                    | "background-blur"
                    | "glass"
                    | "noise"
                    | "texture"
                    | "color-controls"
                    | "gaussian-blur"
                    | "motion-blur"
                    | "zoom-blur"
            )
        {
            return Err("Invalid shared style effect parameters".into());
        }
    }
    Ok(())
}
fn valid_font_digest(value: &str) -> bool {
    value.len() == 40 && futureox_design_foundation::hex::is_lower_hex(value)
}

fn is_sketch_layout_receipt_key(key: &str) -> bool {
    matches!(
        key,
        crate::sketch_smart_layout::MODEL_BINDING
            | "sketchLegacyConstraints"
            | "sketchFixedUnpinnedAxes"
            | "sketchStack"
            | "sketchModernLayout"
            | crate::sketch_keys::SOURCE_TRANSFORM
    )
}

fn sketch_layout_receipt_only(node: &crate::scene::Node) -> bool {
    !node.bindings.is_empty()
        && node
            .bindings
            .keys()
            .all(|key| is_sketch_layout_receipt_key(key))
        && node.style_refs.is_empty()
        && node.variable_modes.is_empty()
}
pub fn validate(doc: &Document) -> Result<(), String> {
    let Some(s) = &doc.design_system else {
        if doc.pages.iter().any(|p| !p.variable_modes.is_empty())
            || doc.nodes.values().any(|n| {
                (!n.bindings.is_empty() && !sketch_layout_receipt_only(n))
                    || !n.style_refs.is_empty()
                    || !n.variable_modes.is_empty()
                    || n.instance.as_ref().is_some_and(|i| {
                        i.overrides
                            .values()
                            .any(|f| f.contains_key("variableModes"))
                    })
            })
        {
            return Err("Bindings require a design system".into());
        }
        return Ok(());
    };
    crate::sketch_data::validate_catalog(doc.schema_version, &s.sketch_datasets)?;
    crate::reviews::validate_categories(&s.annotation_categories)?;
    if s.variables.len() > 4096
        || s.styles.len() > 4096
        || s.collections.len() > 128
        || s.libraries.len() > 128
    {
        return Err("Design system budget exceeded".into());
    }
    if s.font_sources.len() > 20_000
        || s.font_sources.iter().any(|(id, source)| {
            id.len() > 256
                || source.runs.len() > 4096
                || source
                    .style
                    .iter()
                    .chain(source.runs.values())
                    .any(|s| s.is_empty() || s.len() > 512)
                || source
                    .runs
                    .keys()
                    .any(|index| index.parse::<usize>().is_err())
                || source.resolved.len() > 4097
                || source.resolved.iter().any(|name| {
                    name.is_empty()
                        || name.len() > 512
                        || (source.style.as_ref() != Some(name)
                            && !source.runs.values().any(|value| value == name))
                })
                || source
                    .digest
                    .as_ref()
                    .is_some_and(|digest| !valid_font_digest(digest) || source.style.is_none())
                || source.run_digests.len() > source.runs.len()
                || source.run_digests.iter().any(|(index, digest)| {
                    !source.runs.contains_key(index) || !valid_font_digest(digest)
                })
        })
    {
        return Err("Invalid imported font identities".into());
    }
    for (id, c) in &s.collections {
        if id.is_empty()
            || c.name.len() > 512
            || c.modes.is_empty()
            || c.modes.len() > MAX_DOCUMENT_VARIABLE_MODES
            || !c.modes.contains(&c.default_mode)
            || c.modes.iter().collect::<BTreeSet<_>>().len() != c.modes.len()
        {
            return Err("Invalid collection modes".into());
        }
    }
    for (id, mode) in &s.active_modes {
        if !s
            .collections
            .get(id)
            .is_some_and(|c| c.modes.contains(mode))
        {
            return Err("Unknown active variable mode".into());
        }
    }
    validate_collection_inheritance(s)?;
    let valid_typed_value = |kind: &str, x: &Value| -> bool {
        match kind {
            "color" => x
                .as_str()
                .is_some_and(|c| crate::color::pixel(doc.color_management, c, 1.).is_ok()),
            "number" => x.as_f64().is_some_and(|v| v.is_finite() && v.abs() <= 1e7),
            "timing" => x.as_f64().is_some_and(|v| (0. ..=1e7).contains(&v)),
            "easing" => x
                .as_str()
                .is_some_and(crate::prototype::valid_variable_easing),
            "boolean" => x.is_boolean(),
            _ => x.as_str().is_some_and(|s| s.len() <= 100000),
        }
    };
    for (id, v) in &s.variables {
        let c = s
            .collections
            .get(&v.collection)
            .ok_or("Missing variable collection")?;
        if doc.schema_version < 36 && matches!(v.kind.as_str(), "timing" | "easing") {
            return Err("Motion variables require document schema 36".into());
        }
        if id.is_empty()
            || v.name.len() > 512
            || v.values.len() != c.modes.len()
            || !matches!(
                v.kind.as_str(),
                "color" | "number" | "boolean" | "string" | "timing" | "easing"
            )
            || !scopes_valid(&v.kind, v.scopes.as_deref())
            || !valid_variable_description(&v.description)
            || !valid_variable_code(&v.code_syntax.web)
            || !valid_variable_code(&v.code_syntax.android)
            || !valid_variable_code(&v.code_syntax.ios)
        {
            return Err("Invalid variable".into());
        }
        let mut modes = s.active_modes.clone();
        for mode in &c.modes {
            modes.insert(v.collection.clone(), mode.clone());
            let x = value(s, id, &modes)?;
            if !valid_typed_value(&v.kind, &x) {
                return Err("Invalid typed variable value".into());
            }
        }
    }
    // Validate every sparse override on extended collections resolves to a valid typed value.
    for (col_id, col) in &s.collections {
        let mut modes = s.active_modes.clone();
        for (var_id, mode_map) in &col.overrides {
            let v = &s.variables[var_id];
            for mode in mode_map.keys() {
                modes.insert(col_id.clone(), mode.clone());
                let x = value_in_collection(s, col_id, var_id, &modes)?;
                if !valid_typed_value(&v.kind, &x) {
                    return Err("Invalid typed variable value".into());
                }
            }
        }
    }
    // A cycle may close only when two non-default modes are active together,
    // which the per-variable sweep below never samples. Reject any alias cycle
    // in the graph before a saved document can crash the editor.
    if alias_cycle(s) {
        return Err("Variable alias cycle or depth exceeded".into());
    }
    for style in s.styles.values() {
        if style.sketch_corners.as_ref().is_some_and(|corners| {
            doc.schema_version < 38 || style.kind != "paint" || !corners.valid()
        }) {
            return Err("Invalid Sketch corners on shared style".into());
        }
        match style.kind.as_str() {
            "paint" => {
                let paints: Vec<crate::scene::Paint> =
                    Deserialize::deserialize(&style.value).map_err(|e| e.to_string())?;
                for paint in paints
                    .iter()
                    .chain(style.strokes.iter().map(|stroke| &stroke.paint))
                {
                    paint.validate_media_fill(doc.schema_version)?;
                    crate::mesh_gradient::validate_paint_mesh(paint, doc.color_management)?;
                }
                if !style.strokes.is_empty() || !style.effects.is_empty() {
                    if doc.schema_version < 12 {
                        return Err("Shared style strokes/effects require schema 12".into());
                    }
                    validate_style_parts(doc, style)?;
                }
            }
            "text" => {
                let s: crate::font::TextStyle =
                    Deserialize::deserialize(&style.value).map_err(|e| e.to_string())?;
                s.validate()?;
                if !style.strokes.is_empty() || !style.effects.is_empty() {
                    return Err("Only paint styles carry strokes/effects".into());
                }
            }
            "effect" => {
                let _: Vec<crate::scene::Effect> =
                    Deserialize::deserialize(&style.value).map_err(|e| e.to_string())?;
                if !style.strokes.is_empty() || !style.effects.is_empty() {
                    return Err("Only paint styles carry strokes/effects".into());
                }
            }
            "grid" => {
                let grids: Vec<crate::scene::LayoutGrid> =
                    Deserialize::deserialize(&style.value).map_err(|e| e.to_string())?;
                if grids.len() > crate::capacity::layout_grids_limit() {
                    return Err("Invalid shared style layout grid budget".into());
                }
                for grid in &grids {
                    grid.validate(doc.color_management.as_ref())?;
                }
                if !style.strokes.is_empty() || !style.effects.is_empty() {
                    return Err("Only paint styles carry strokes/effects".into());
                }
            }
            _ => return Err("Unknown shared style kind".into()),
        }
        if style.bindings.len() > 64 {
            return Err("Shared style binding budget exceeded".into());
        }
        for (path, var_id) in &style.bindings {
            if !style_binding_allowed(&style.kind, path) {
                return Err("Shared style binding path does not match style kind".into());
            }
            let v = s
                .variables
                .get(var_id)
                .ok_or("Missing bound variable on shared style")?;
            if !binding_accepts(path, &v.kind) {
                return Err("Variable/property type mismatch on shared style".into());
            }
        }
    }
    for page in &doc.pages {
        validate_modes(s, &page.variable_modes)?;
    }
    for n in doc.nodes.values() {
        validate_node(s, n)?;
        if let Some(instance) = &n.instance {
            for fields in instance.overrides.values() {
                if let Some(modes) = fields.get("variableModes") {
                    let modes: BTreeMap<String, String> = Deserialize::deserialize(modes)
                        .map_err(|_| "Invalid node variable modes")?;
                    validate_modes(s, &modes)?;
                }
            }
        }
    }
    Ok(())
}
fn alias_cycle(system: &DesignSystem) -> bool {
    fn visit<'a>(
        system: &'a DesignSystem,
        id: &'a str,
        colors: &mut BTreeMap<&'a str, u8>,
        depth: usize,
    ) -> bool {
        if depth > 64 {
            return true;
        }
        match colors.get(id) {
            Some(1) => return true,
            Some(2) => return false,
            _ => {}
        }
        colors.insert(id, 1);
        if let Some(variable) = system.variables.get(id) {
            for value in variable.values.values() {
                if let Some(alias) = value.get("alias").and_then(Value::as_str) {
                    if system.variables.contains_key(alias)
                        && visit(system, alias, colors, depth + 1)
                    {
                        return true;
                    }
                }
            }
            for col in system.collections.values() {
                if let Some(mode_map) = col.overrides.get(id) {
                    for value in mode_map.values() {
                        if let Some(alias) = value.get("alias").and_then(Value::as_str) {
                            if system.variables.contains_key(alias)
                                && visit(system, alias, colors, depth + 1)
                            {
                                return true;
                            }
                        }
                    }
                }
            }
        }
        colors.insert(id, 2);
        false
    }
    let mut colors = BTreeMap::new();
    system
        .variables
        .keys()
        .any(|id| visit(system, id, &mut colors, 0))
}

pub(crate) fn validate_modes(
    s: &DesignSystem,
    modes: &BTreeMap<String, String>,
) -> Result<(), String> {
    for (id, mode) in modes {
        if !s
            .collections
            .get(id)
            .is_some_and(|c| c.modes.contains(mode))
        {
            return Err("Unknown node variable mode".into());
        }
    }
    Ok(())
}
fn validate_node(s: &DesignSystem, n: &Node) -> Result<(), String> {
    validate_modes(s, &n.variable_modes)?;
    for (path, id) in &n.bindings {
        if is_sketch_layout_receipt_key(path) {
            continue;
        }
        let v = s.variables.get(id).ok_or("Missing bound variable")?;
        if !binding_accepts(path, &v.kind) {
            return Err("Variable/property type mismatch".into());
        }
        if path.starts_with("strokeWeights.") {
            if !crate::individual_stroke::supports_node(n) {
                return Err(
                    "Individual stroke weights require a rectangle, frame, or section without a vector network"
                        .into(),
                );
            }
            if let Some(c) = s.collections.get(&v.collection) {
                let mut modes = s.active_modes.clone();
                for mode in &c.modes {
                    modes.insert(v.collection.clone(), mode.clone());
                    let x = value(s, id, &modes)?;
                    if !x
                        .as_f64()
                        .is_some_and(|w| w.is_finite() && (0. ..=10000.).contains(&w))
                    {
                        return Err("Invalid individual stroke weight variable value".into());
                    }
                }
            }
        }
    }
    for (field, id) in &n.style_refs {
        let style = s.styles.get(id).ok_or("Missing shared style")?;
        if !matches!(
            (field.as_str(), style.kind.as_str()),
            ("fills", "paint")
                | ("strokes", "paint")
                | ("textStyle", "text")
                | ("effects", "effect")
                | ("layoutGrids", "grid")
        ) {
            return Err("Shared style/property mismatch".into());
        }
    }
    Ok(())
}
enum ParsedStyle {
    Paint(Vec<crate::scene::Paint>),
    Text(crate::font::TextStyle),
    Effect(Vec<crate::scene::Effect>),
    Grid(Vec<crate::scene::LayoutGrid>),
}

/// Per-resolution cache of typed shared styles so thousands of nodes sharing
/// one style deserialize its JSON payload once instead of per node.
#[derive(Default)]
pub(crate) struct ParsedStyleCache {
    entries: HashMap<String, ParsedStyle>,
}

impl ParsedStyleCache {
    fn get_or_parse(&mut self, id: &str, style: &SharedStyle) -> Result<&ParsedStyle, String> {
        if !self.entries.contains_key(id) {
            let parsed = match style.kind.as_str() {
                "paint" => ParsedStyle::Paint(
                    Deserialize::deserialize(&style.value).map_err(|e| e.to_string())?,
                ),
                "text" => ParsedStyle::Text(
                    Deserialize::deserialize(&style.value).map_err(|e| e.to_string())?,
                ),
                "effect" => ParsedStyle::Effect(
                    Deserialize::deserialize(&style.value).map_err(|e| e.to_string())?,
                ),
                "grid" => ParsedStyle::Grid(
                    Deserialize::deserialize(&style.value).map_err(|e| e.to_string())?,
                ),
                _ => return Err("Unknown shared style kind".into()),
            };
            self.entries.insert(id.to_owned(), parsed);
        }
        Ok(self.entries.get(id).expect("cached parsed style"))
    }
}

fn default_stroke_with_paint(paint: crate::scene::Paint) -> crate::scene::Stroke {
    crate::scene::Stroke {
        side_weights: None,
        start_marker: crate::stroke::Marker::None,
        end_marker: crate::stroke::Marker::None,
        id: String::new(),
        paint,
        width: 1.0,
        align: "center".into(),
        cap: "round".into(),
        join: "round".into(),
        miter_limit: crate::stroke::default_miter_limit(),
        dash: String::new(),
        dash_offset: 0.0,
        center_dashes: false,
        visible: true,
        width_profile: Vec::new(),
    }
}

/// Visit each reachable variable once. Repeated aliases in different
/// modes otherwise multiply the work at every level of the chain.
pub(crate) fn variable_uses_percent_opacity<'a>(s: &'a DesignSystem, id: &'a str) -> bool {
    let mut seen = BTreeSet::from([id]);
    let mut pending = std::collections::VecDeque::from([(id, 0)]);
    while let Some((key, depth)) = pending.pop_front() {
        let Some(var) = s.variables.get(key) else {
            continue;
        };
        for entry in var.values.values() {
            if entry
                .as_f64()
                .is_some_and(|num| num.is_finite() && num > 1.)
            {
                return true;
            }
            if depth < 15
                && let Some(alias) = entry.get("alias").and_then(|v| v.as_str())
                && seen.insert(alias)
            {
                pending.push_back((alias, depth + 1));
            }
        }
    }
    false
}

fn apply_typed_binding(
    s: &DesignSystem,
    n: &mut Node,
    field: &str,
    id: &str,
    modes: &impl ModeSelection,
) -> Result<(), String> {
    let val = value_ref_in(s, id, modes)?;
    let parse_f64 = |v: &Value| f64::deserialize(v).map_err(|e| e.to_string());
    fn parse_str(v: &Value) -> Result<&str, String> {
        v.as_str()
            .ok_or_else(|| "invalid type: expected string".to_string())
    }
    if let Some(prop) = field.strip_prefix("componentOverrides.") {
        if let Some(inst) = n.instance.as_deref_mut() {
            inst.property_values.insert(prop.to_owned(), val.clone());
        }
        return Ok(());
    }
    match field {
        "width" => {
            let value = parse_f64(val)?;
            if !value.is_finite() {
                return Err("invalid number: expected finite width".into());
            }
            n.width = value.clamp(0.01, 1e7);
            return Ok(());
        }
        "height" => {
            let value = parse_f64(val)?;
            if !value.is_finite() {
                return Err("invalid number: expected finite height".into());
            }
            n.height = value.clamp(0.01, 1e7);
            return Ok(());
        }
        "opacity" => {
            let value = parse_f64(val)?;
            if !value.is_finite() {
                return Err("invalid number: expected finite opacity".into());
            }
            // FIG percent opacity is normalized at FIG import only; generic
            // resolution carries the authored variable value unchanged, so an
            // out-of-range opacity fails document validation explicitly
            // instead of being silently rescaled from its magnitude.
            n.opacity = value;
            return Ok(());
        }
        "visible" => {
            n.visible = bool::deserialize(val).map_err(|e| e.to_string())?;
            return Ok(());
        }
        "fontSize" => {
            let value = parse_f64(val)?;
            if !value.is_finite() {
                return Err("invalid number: expected finite fontSize".into());
            }
            n.font_size = value.clamp(1., 4096.);
            return Ok(());
        }
        "cornerRadius" => {
            let value = parse_f64(val)?;
            if !value.is_finite() {
                return Err("invalid number: expected finite cornerRadius".into());
            }
            let radius = value.clamp(0., 1e7);
            if matches!(n.kind.as_str(), "rectangle" | "frame" | "section" | "slice") {
                n.radii = [radius; 4];
            } else {
                n.corner_radius = radius;
            }
            return Ok(());
        }
        "text" => {
            if let Some(number) = val.as_f64().filter(|number| number.is_finite()) {
                n.text = number_variable_text(number);
            } else {
                n.text = parse_str(val)?.to_owned();
            }
            return Ok(());
        }
        "layout.gap" => {
            let layout = n
                .layout
                .as_deref_mut()
                .ok_or("Binding property does not exist")?;
            layout.gap = parse_f64(val)?;
            return Ok(());
        }
        "layout.lineGap" => {
            let layout = n
                .layout
                .as_deref_mut()
                .ok_or("Binding property does not exist")?;
            layout.line_gap = parse_f64(val)?;
            return Ok(());
        }
        "sizing.minWidth" => {
            n.sizing.get_or_insert_with(Default::default).min_width = parse_f64(val)?;
            return Ok(());
        }
        "sizing.maxWidth" => {
            n.sizing.get_or_insert_with(Default::default).max_width = parse_f64(val)?;
            return Ok(());
        }
        "sizing.minHeight" => {
            n.sizing.get_or_insert_with(Default::default).min_height = parse_f64(val)?;
            return Ok(());
        }
        "sizing.maxHeight" => {
            n.sizing.get_or_insert_with(Default::default).max_height = parse_f64(val)?;
            return Ok(());
        }
        "textStyle.fontId" => {
            n.text_style.get_or_insert_with(Default::default).font_id = parse_str(val)?.to_owned();
            return Ok(());
        }
        "textStyle.weight" => {
            n.text_style.get_or_insert_with(Default::default).weight =
                f32::deserialize(val).map_err(|e| e.to_string())?;
            return Ok(());
        }
        "textStyle.lineHeight" => {
            let pixel_value = s
                .variables
                .get(id)
                .and_then(|v| v.scopes.as_ref())
                .is_some_and(|scopes| scopes.iter().any(|sc| sc == "LINE_HEIGHT"))
                || val.as_f64().is_some_and(|v| v > 10.);
            let line_height = if pixel_value {
                if let Some(pixels) = val
                    .as_f64()
                    .filter(|v| v.is_finite() && (0.1..=40960.).contains(v))
                {
                    let font_size = if n.font_size.is_finite() && n.font_size >= 1. {
                        n.font_size
                    } else {
                        16.
                    };
                    if let Some(ts) = n.text_style.as_deref_mut() {
                        ts.line_height_pixels = Some(pixels);
                        ts.line_height_auto = false;
                    }
                    (pixels / font_size).clamp(0.1, 10.)
                } else {
                    parse_f64(val)?
                }
            } else {
                if let Some(ts) = n.text_style.as_deref_mut() {
                    ts.line_height_pixels = None;
                }
                parse_f64(val)?
            };
            n.text_style
                .get_or_insert_with(Default::default)
                .line_height = line_height;
            return Ok(());
        }
        "textStyle.letterSpacing" => {
            n.text_style
                .get_or_insert_with(Default::default)
                .letter_spacing = parse_f64(val)?;
            return Ok(());
        }
        "textStyle.paragraphSpacing" => {
            n.text_style
                .get_or_insert_with(Default::default)
                .paragraph_spacing = parse_f64(val)?;
            return Ok(());
        }
        "textStyle.paragraphIndent" => {
            n.text_style
                .get_or_insert_with(Default::default)
                .paragraph_indent = parse_f64(val)?;
            return Ok(());
        }
        _ => {}
    }
    if let Some(rest) = field.strip_prefix("radii.")
        && let Ok(index) = rest.parse::<usize>()
        && index < 4
    {
        n.radii[index] = parse_f64(val)?;
        return Ok(());
    }
    if let Some(rest) = field.strip_prefix("layout.padding.")
        && let Ok(index) = rest.parse::<usize>()
        && index < 4
    {
        let layout = n
            .layout
            .as_deref_mut()
            .ok_or("Binding property does not exist")?;
        layout.padding[index] = parse_f64(val)?;
        return Ok(());
    }
    if let Some(rest) = field.strip_prefix("fills.") {
        let mut parts = rest.split('.');
        let index = parts
            .next()
            .and_then(|p| p.parse::<usize>().ok())
            .ok_or("Binding property does not exist")?;
        let paint = n
            .fills
            .get_mut(index)
            .ok_or("Binding property does not exist")?;
        match (parts.next(), parts.next(), parts.next(), parts.next()) {
            (Some("color"), None, None, None) => {
                paint.color = parse_str(val)?.to_owned();
                return Ok(());
            }
            (Some("opacity"), None, None, None) => {
                let value = parse_f64(val)?;
                if !value.is_finite() {
                    return Err("invalid number: expected finite opacity".into());
                }
                paint.opacity = value;
                return Ok(());
            }
            (Some("stops"), Some(stop_idx), Some("color"), None) => {
                let stop_idx = stop_idx
                    .parse::<usize>()
                    .map_err(|_| "Binding property does not exist".to_string())?;
                let stop = paint
                    .stops
                    .get_mut(stop_idx)
                    .ok_or("Binding property does not exist")?;
                stop.color = parse_str(val)?.to_owned();
                return Ok(());
            }
            _ => return Err("Binding property does not exist".into()),
        }
    }
    if let Some(rest) = field.strip_prefix("strokes.") {
        let mut parts = rest.split('.');
        let index = parts
            .next()
            .and_then(|p| p.parse::<usize>().ok())
            .ok_or("Binding property does not exist")?;
        let stroke = n
            .strokes
            .get_mut(index)
            .ok_or("Binding property does not exist")?;
        match (
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
        ) {
            (Some("width"), None, None, None, None) => {
                stroke.width = parse_f64(val)?;
                return Ok(());
            }
            (Some("paint"), Some("color"), None, None, None) => {
                stroke.paint.color = parse_str(val)?.to_owned();
                return Ok(());
            }
            (Some("paint"), Some("opacity"), None, None, None) => {
                let value = parse_f64(val)?;
                if !value.is_finite() {
                    return Err("invalid number: expected finite opacity".into());
                }
                stroke.paint.opacity = value;
                return Ok(());
            }
            (Some("paint"), Some("stops"), Some(stop_idx), Some("color"), None) => {
                let stop_idx = stop_idx
                    .parse::<usize>()
                    .map_err(|_| "Binding property does not exist".to_string())?;
                let stop = stroke
                    .paint
                    .stops
                    .get_mut(stop_idx)
                    .ok_or("Binding property does not exist")?;
                stop.color = parse_str(val)?.to_owned();
                return Ok(());
            }
            _ => return Err("Binding property does not exist".into()),
        }
    }
    if let Some(rest) = field.strip_prefix("effects.") {
        let mut parts = rest.split('.');
        let index = parts
            .next()
            .and_then(|p| p.parse::<usize>().ok())
            .ok_or("Binding property does not exist")?;
        let effect = n
            .effects
            .get_mut(index)
            .ok_or("Binding property does not exist")?;
        match (parts.next(), parts.next()) {
            (Some("color"), None) => {
                effect.color = parse_str(val)?.to_owned();
                return Ok(());
            }
            (Some("glass"), Some("tintColor")) => {
                let tint = parse_str(val)?.to_owned();
                let glass = effect
                    .glass
                    .as_mut()
                    .ok_or("Binding property does not exist")?;
                glass.tint_color = Some(tint.clone());
                effect.color = tint;
                return Ok(());
            }
            (Some("radius"), None) => {
                effect.radius = parse_f64(val)?;
                return Ok(());
            }
            (Some("spread"), None) => {
                effect.spread = parse_f64(val)?;
                return Ok(());
            }
            (Some("x"), None) => {
                effect.x = parse_f64(val)?;
                return Ok(());
            }
            (Some("y"), None) => {
                effect.y = parse_f64(val)?;
                return Ok(());
            }
            _ => return Err("Binding property does not exist".into()),
        }
    }
    if let Some(rest) = field.strip_prefix("textRuns.") {
        let mut parts = rest.split('.');
        let index = parts
            .next()
            .and_then(|p| p.parse::<usize>().ok())
            .ok_or("Binding property does not exist")?;
        if matches!((parts.next(), parts.next()), (Some("color"), None)) {
            let run = n
                .text_runs
                .get_mut(index)
                .ok_or("Binding property does not exist")?;
            run.color = Some(parse_str(val)?.to_owned());
            return Ok(());
        }
        return Err("Binding property does not exist".into());
    }
    if let Some(rest) = field.strip_prefix("layoutGrids.") {
        let mut parts = rest.split('.');
        let (Some(index), Some(name), None) = (parts.next(), parts.next(), parts.next()) else {
            return Err("Binding property does not exist".into());
        };
        let index = index
            .parse::<usize>()
            .ok()
            .filter(|&index| index < 32)
            .ok_or("Binding property does not exist")?;
        let grid = if !n.layout_grids.is_empty() {
            n.layout_grids.get_mut(index)
        } else if index == 0 {
            n.layout_grid.as_deref_mut()
        } else {
            None
        }
        .ok_or("Binding property does not exist")?;
        match name {
            "color" => grid.color = parse_str(val)?.to_owned(),
            "count" => {
                let value = parse_f64(val)?;
                if !value.is_finite() || !(0. ..=64.).contains(&value) {
                    return Err("Invalid layout grid count".into());
                }
                grid.count = value.round() as u32;
            }
            "sectionSize" => {
                let value = parse_f64(val)?;
                if !value.is_finite() || !(0.01..=1e7).contains(&value) {
                    return Err("Invalid layout grid section size".into());
                }
                grid.section_size = Some(value);
            }
            "gutterSize" => {
                let value = parse_f64(val)?;
                if !value.is_finite() || !(0. ..=1e7).contains(&value) {
                    return Err("Invalid layout grid gutter".into());
                }
                grid.gutter = value;
            }
            "offset" => {
                let value = parse_f64(val)?;
                if !value.is_finite() || !(0. ..=1e7).contains(&value) {
                    return Err("Invalid layout grid offset".into());
                }
                grid.margin = value;
            }
            _ => return Err("Binding property does not exist".into()),
        }
        return Ok(());
    }
    Err("Binding property does not exist".into())
}

/// Resolve effective references after component overrides have been merged.
/// Explicit top-level fields (including compound fields such as fills/layout)
/// win over bindings, which in turn win over shared styles.
#[cfg(test)]
pub(crate) fn resolve_node(
    system: Option<&DesignSystem>,
    n: &mut Node,
    modes: &Modes,
    overridden: impl Fn(&str) -> bool,
) -> Result<(), String> {
    let mut cache = ParsedStyleCache::default();
    resolve_node_with_cache(system, n, modes, &overridden, &overridden, &mut cache, true)
}

/// Exact leaf paths explicitly changed by a component override map, relative
/// to the node before overrides are applied. Compound overrides keep unrelated
/// variable bindings live (for example overriding fill opacity must not freeze
/// a bound fill color), while structural changes block the whole field.
pub(crate) fn override_binding_mask(
    n: &Node,
    fields: &BTreeMap<String, Value>,
    system: Option<&DesignSystem>,
    _modes: &Modes,
) -> BTreeSet<String> {
    fn diff(base: &Value, next: &Value, path: &str, out: &mut BTreeSet<String>) {
        match (base, next) {
            (Value::Object(base), Value::Object(next)) => {
                for (key, value) in next {
                    let child = format!("{path}.{key}");
                    match base.get(key) {
                        Some(base_value) => diff(base_value, value, &child, out),
                        None => {
                            out.insert(child);
                        }
                    }
                }
            }
            (Value::Array(base), Value::Array(next)) => {
                if base.len() != next.len() {
                    out.insert(path.to_owned());
                } else {
                    for (index, (base_value, value)) in base.iter().zip(next).enumerate() {
                        diff(base_value, value, &format!("{path}.{index}"), out);
                    }
                }
            }
            _ => {
                if base != next {
                    out.insert(path.to_owned());
                }
            }
        }
    }
    let mut out = BTreeSet::new();
    for (key, value) in fields {
        let base = match key.as_str() {
            "fills" => serde_json::to_value(&n.fills).ok(),
            "strokes" => serde_json::to_value(&n.strokes).ok(),
            "effects" => serde_json::to_value(&n.effects).ok(),
            "layout" => serde_json::to_value(&n.layout).ok(),
            "textStyle" => serde_json::to_value(&n.text_style).ok(),
            "sizing" => serde_json::to_value(&n.sizing).ok(),
            "radii" => serde_json::to_value(&n.radii).ok(),
            "strokeWeights" => serde_json::to_value(&n.stroke_weights).ok(),
            "textRuns" => serde_json::to_value(&n.text_runs).ok(),
            "bindings" | "styleRefs" | "variableModes" | "swapComponent" | "propertyValues" => {
                continue;
            }
            _ => {
                out.insert(key.clone());
                continue;
            }
        };
        match base {
            Some(base) => diff(&base, value, key, &mut out),
            None => {
                out.insert(key.clone());
            }
        }
    }
    if let Some(system) = system {
        let override_bindings = match fields.get("bindings") {
            Some(value) => serde_json::from_value::<BTreeMap<String, String>>(value.clone()).ok(),
            None => None,
        };
        let bindings = override_bindings.as_ref().unwrap_or(&n.bindings);
        let stale: Vec<String> = out
            .iter()
            .filter(|path| {
                let Some(var_id) = bindings.get(*path) else {
                    return false;
                };
                let Some(override_value) = override_leaf_value(fields, path) else {
                    return false;
                };
                let Some(variable) = system.variables.get(var_id) else {
                    return false;
                };
                let Some(collection) = system.collections.get(&variable.collection) else {
                    return false;
                };
                collection.modes.iter().any(|mode| {
                    let mut selection = BTreeMap::new();
                    selection.insert(variable.collection.clone(), mode.clone());
                    value_in_with_collection(
                        system,
                        Some(variable.collection.as_str()),
                        var_id,
                        &selection,
                    )
                    .is_ok_and(|resolved| &resolved == override_value)
                })
            })
            .cloned()
            .collect();
        for path in stale {
            out.remove(&path);
        }
    }
    out
}

fn override_leaf_value<'a>(fields: &'a BTreeMap<String, Value>, path: &str) -> Option<&'a Value> {
    let mut parts = path.split('.');
    let mut current = fields.get(parts.next()?)?;
    for part in parts {
        if let Ok(index) = part.parse::<usize>() {
            current = current.get(index)?;
        } else {
            current = current.get(part)?;
        }
    }
    Some(current)
}

pub(crate) fn apply_component_override_binding(
    system: Option<&DesignSystem>,
    modes: &Modes,
    path: &str,
    id: &str,
    values: &mut BTreeMap<String, Value>,
) -> Result<bool, String> {
    let Some(property) = path.strip_prefix("componentOverrides.") else {
        return Ok(false);
    };
    let s = system.ok_or("Bindings require a design system")?;
    let variable = s.variables.get(id).ok_or("Missing bound variable")?;
    if !binding_accepts(path, &variable.kind) {
        return Err("Variable/property type mismatch".into());
    }
    values.insert(property.to_owned(), value_ref_in(s, id, modes)?.clone());
    Ok(true)
}

pub(crate) fn resolve_node_with_cache(
    system: Option<&DesignSystem>,
    n: &mut Node,
    modes: &Modes,
    overridden: impl Fn(&str) -> bool,
    binding_overridden: impl Fn(&str) -> bool,
    cache: &mut ParsedStyleCache,
    validate_refs: bool,
) -> Result<(), String> {
    if n.bindings.is_empty() && n.style_refs.is_empty() && n.variable_modes.is_empty() {
        return Ok(());
    }
    if system.is_none() && sketch_layout_receipt_only(n) {
        return Ok(());
    }
    let s = system.ok_or("Bindings require a design system")?;
    // Overrides may introduce references that were absent during document
    // validation. Check them even when an explicit value masks their result.
    if validate_refs {
        validate_node(s, n)?;
    }
    if n.bindings.is_empty() && n.style_refs.is_empty() {
        return Ok(());
    }
    if !n.sketch_layer_style_overridden
        && ![
            "fills",
            "radii",
            "smoothing",
            "autoCorners",
            "cornerStyle",
            "cornerStyles",
        ]
        .iter()
        .any(|field| overridden(field))
        && let Some(corners) = n
            .style_refs
            .get("fills")
            .and_then(|id| s.styles.get(id))
            .and_then(|style| style.sketch_corners.as_ref())
    {
        corners.apply(n);
    }
    let old_width = n.width;
    let old_height = n.height;
    let old_text = n.bindings.contains_key("text").then(|| n.text.clone());
    // An explicit override blocks a binding only on the same path or an
    // ancestor of it. Treating the top-level field (`fills`, `layout`) as the
    // override unit silently froze `fills.0.color` after editing
    // `fills.0.opacity` on the same instance.
    let field_overridden = |field: &str| {
        let mut current = Some(field);
        while let Some(path) = current {
            if binding_overridden(path) {
                return true;
            }
            current = path.rfind('.').map(|at| &path[..at]);
        }
        false
    };
    let mut deferred_style_bindings: Vec<(&str, &str)> = Vec::new();
    let mut deferred_remapped_bindings: Vec<(String, &str)> = Vec::new();
    let mut style_entries: Vec<(String, String)> = Vec::new();
    if !n.style_refs.is_empty() {
        style_entries.reserve(n.style_refs.len());
        for (field, id) in &n.style_refs {
            style_entries.push((field.clone(), id.clone()));
        }
    }
    for (field, id) in &style_entries {
        if field == "fills" && n.sketch_layer_style_overridden {
            continue;
        }
        if field == "textStyle" && n.sketch_text_style_overridden {
            continue;
        }
        if !overridden(field) {
            let shared = &s.styles[id.as_str()];
            // Stroke styles are paint styles whose payload is `strokes`, not fills.
            if field == "strokes" {
                if !shared.strokes.is_empty() {
                    n.strokes = shared.strokes.clone();
                    for (path, var_id) in &shared.bindings {
                        if path.starts_with("strokes.") {
                            deferred_style_bindings.push((path.as_str(), var_id.as_str()));
                        }
                    }
                } else {
                    // A paint style has a single palette that may be applied to
                    // either fills or strokes. Replace the paint of existing
                    // strokes while keeping their width/alignment (and add a
                    // minimal stroke when the layer has none yet).
                    let ParsedStyle::Paint(paints) = cache.get_or_parse(id, shared)? else {
                        return Err("Shared style/property mismatch".into());
                    };
                    for (at, paint) in paints.iter().enumerate() {
                        if let Some(stroke) = n.strokes.get_mut(at) {
                            stroke.paint = paint.clone();
                        } else {
                            n.strokes.push(default_stroke_with_paint(paint.clone()));
                        }
                    }
                    n.strokes.truncate(paints.len());
                    // Remap fill-style variable bindings (`fills.<i>.<rest>`) onto the
                    // corresponding stroke paint slots (`strokes.<i>.paint.<rest>`).
                    for (path, var_id) in &shared.bindings {
                        if let Some(rest) = path.strip_prefix("fills.")
                            && let Some((idx, tail)) = rest.split_once('.')
                        {
                            deferred_remapped_bindings
                                .push((format!("strokes.{idx}.paint.{tail}"), var_id.as_str()));
                        }
                    }
                }
                continue;
            }
            match field.as_str() {
                "fills" => {
                    let ParsedStyle::Paint(paints) = cache.get_or_parse(id, shared)? else {
                        return Err("Shared style/property mismatch".into());
                    };
                    n.fills = paints.clone();
                    // A paint style carrying borders/shadows (full Sketch layer
                    // style) resolves them together with the fills it replaces.
                    if shared.kind == "paint" {
                        if !shared.strokes.is_empty() && !overridden("strokes") {
                            n.strokes = shared.strokes.clone();
                        }
                        if !shared.effects.is_empty() && !overridden("effects") {
                            n.effects = shared.effects.clone();
                        }
                    }
                }
                "textStyle" => {
                    let ParsedStyle::Text(parsed) = cache.get_or_parse(id, shared)? else {
                        return Err("Shared style/property mismatch".into());
                    };
                    let mut style = parsed.clone();
                    // Shared text styles carry typography, never box sizing. Text box
                    // wrapping, overflow truncation, fixed line-box baseline, and
                    // un-included alignment belong to the layer receiving that style.
                    if let Some(local) = n.text_style.as_deref() {
                        style.wrap = local.wrap;
                        if shared.value.get("wrapStyle").is_none() {
                            style.wrap_style = local.wrap_style.clone();
                        }
                        if shared.value.get("truncation").is_none() {
                            style.truncation = local.truncation.clone();
                        }
                        if shared.value.get("maxLines").is_none() {
                            style.max_lines = local.max_lines;
                        }
                        if shared.value.get("writingMode").is_none() {
                            style.writing_mode = local.writing_mode.clone();
                        }
                        if shared.value.get("direction").is_none() {
                            style.direction = local.direction.clone();
                        }
                        let exclude_alignment = shared
                            .value
                            .get("includeAlignment")
                            .and_then(Value::as_bool)
                            == Some(false);
                        if exclude_alignment || shared.value.get("align").is_none() {
                            style.align = local.align.clone();
                        }
                        let has_sketch_fidelity = s
                            .sketch_containers
                            .get("sharedStyleFidelity")
                            .and_then(|styles| styles.get(id.as_str()))
                            .is_some();
                        let sketch_local_baseline = matches!(
                            local.line_box_baseline.as_str(),
                            "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
                        );
                        let shared_has_baseline = shared
                            .value
                            .get("lineBoxBaseline")
                            .and_then(Value::as_str)
                            .is_some_and(|baseline| !baseline.is_empty());
                        if has_sketch_fidelity || sketch_local_baseline || !shared_has_baseline {
                            style.line_box_baseline = local.line_box_baseline.clone();
                        }
                        if (has_sketch_fidelity || sketch_local_baseline)
                            && shared.value.get("lineHeightAuto").and_then(Value::as_bool)
                                != Some(false)
                            && shared.value.get("lineHeightPixels").is_none()
                        {
                            style.line_height_auto = local.line_height_auto;
                        }
                        if exclude_alignment || shared.value.get("verticalAlign").is_none() {
                            style.vertical_align = local.vertical_align.clone();
                        }
                    }
                    n.text_style = Some(Box::new(style));
                    // Shared text styles keep their source font size beside the
                    // typography payload. It is a node-level field, so applying the
                    // style must write `fontSize` as well as `textStyle` (#2622).
                    let shared_font_size = shared
                        .value
                        .get("fontSize")
                        .and_then(Value::as_f64)
                        .filter(|size| size.is_finite() && *size > 0. && *size <= 1e7);
                    if !overridden("fontSize")
                        && let Some(size) = shared_font_size
                    {
                        n.font_size = size;
                    }
                    let include_color =
                        shared.value.get("includeColor").and_then(Value::as_bool) != Some(false);
                    let shared_color = include_color
                        .then(|| {
                            shared
                                .value
                                .get("color")
                                .and_then(Value::as_str)
                                .filter(|c| !c.is_empty())
                        })
                        .flatten();
                    let style_ref_overridden = overridden("styleRefs");
                    if !overridden("fills")
                        && let Some(color) = shared_color
                    {
                        let mut paint = crate::scene::Paint::blank("solid");
                        paint.color = color.to_owned();
                        n.fills = vec![paint];
                    }
                    // When an instance overrides `styleRefs.textStyle` (e.g.
                    // Sketch `_textStyle` override), sync baked template
                    // `text_runs` so the shared text style's font/size/color
                    // actually takes effect instead of being masked by the
                    // master's run attributes (#4657).
                    if style_ref_overridden && !overridden("textRuns") && n.kind == "text" {
                        let shared_underline =
                            shared.value.get("underline").and_then(Value::as_bool);
                        let shared_strike =
                            shared.value.get("strikethrough").and_then(Value::as_bool);
                        for run in &mut n.text_runs {
                            if let Some(color) = shared_color {
                                run.color = Some(color.to_owned());
                            }
                            if let Some(size) = shared_font_size {
                                run.font_size = Some(size);
                            }
                            if let Some(ts) = n.text_style.as_deref() {
                                if ts.font_id != "default" {
                                    run.font_id = Some(ts.font_id.clone());
                                }
                                run.weight = Some(ts.weight);
                                run.italic = ts.italic;
                                run.letter_spacing = None;
                            }
                            // Paragraph and line-height values in the master's
                            // runs must not mask the newly referenced style.
                            run.paragraph = None;
                            run.line_height = None;
                            if let Some(u) = shared_underline {
                                run.underline = u;
                            }
                            if let Some(st) = shared_strike {
                                run.strikethrough = st;
                            }
                        }
                    }
                }
                "effects" => {
                    let ParsedStyle::Effect(effects) = cache.get_or_parse(id, shared)? else {
                        return Err("Shared style/property mismatch".into());
                    };
                    n.effects = effects.clone();
                }
                "layoutGrids" => {
                    let ParsedStyle::Grid(grids) = cache.get_or_parse(id, shared)? else {
                        return Err("Shared style/property mismatch".into());
                    };
                    n.layout_grids = grids.iter().cloned().collect();
                    n.layout_grid = None;
                }
                _ => return Err("Shared style/property mismatch".into()),
            }
            // Queue style-level variable bindings so fontSize resolves before
            // dependent typography properties such as lineHeight, and node-level
            // bindings can still override style-level bindings afterwards.
            for (path, var_id) in &shared.bindings {
                let allowed = match field.as_str() {
                    "fills" => {
                        path.starts_with("fills.")
                            || (path.starts_with("strokes.")
                                && !shared.strokes.is_empty()
                                && !overridden("strokes"))
                            || (path.starts_with("effects.")
                                && !shared.effects.is_empty()
                                && !overridden("effects"))
                    }
                    "textStyle" => {
                        path == "opacity" || path == "fontSize" || path.starts_with("textStyle.")
                    }
                    "effects" => path.starts_with("effects."),
                    _ => false,
                };
                if allowed {
                    deferred_style_bindings.push((path.as_str(), var_id.as_str()));
                }
            }
        }
    }
    // Resolve style-level fontSize first so pixel lineHeight calculations see it.
    deferred_style_bindings.sort_by_key(|(path, _)| if *path == "fontSize" { 0u8 } else { 1u8 });
    for (field, id) in deferred_style_bindings {
        if !field_overridden(field) {
            apply_typed_binding(s, n, field, id, modes)?;
        }
    }
    for (field, id) in deferred_remapped_bindings {
        if !field_overridden(&field) {
            apply_typed_binding(s, n, &field, id, modes)?;
        }
    }
    if !n.bindings.is_empty() {
        let bindings = std::mem::take(&mut n.bindings);
        let applied = (|| -> Result<(), String> {
            for (field, id) in bindings.iter().filter(|(field, _)| {
                !is_sketch_layout_receipt_key(field)
                    && !field.starts_with("strokeWeights.")
                    && component_variant_path(field).is_none()
            }) {
                if !field_overridden(field) {
                    apply_typed_binding(s, n, field, id, modes)?;
                }
            }
            for (field, id) in bindings
                .iter()
                .filter(|(field, _)| field.starts_with("strokeWeights."))
            {
                if !field_overridden(field) {
                    let resolved = value_ref_in(s, id, modes)?;
                    let Some(weight) = resolved
                        .as_f64()
                        .filter(|w| w.is_finite() && (0. ..=10000.).contains(w))
                    else {
                        return Err("Invalid individual stroke weight".into());
                    };
                    let index = field
                        .strip_prefix("strokeWeights.")
                        .and_then(|idx| idx.parse::<usize>().ok())
                        .filter(|&idx| idx < 4)
                        .ok_or("Binding property does not exist")?;
                    if n.stroke_weights.is_none() {
                        let base_w = n
                            .strokes
                            .first()
                            .map(|stroke| stroke.width)
                            .filter(|w| w.is_finite() && (0. ..=10000.).contains(w))
                            .unwrap_or(0.);
                        n.stroke_weights = Some(Box::new([base_w, base_w, base_w, base_w]));
                    }
                    n.stroke_weights.as_deref_mut().unwrap()[index] = weight;
                }
            }
            Ok(())
        })();
        n.bindings = bindings;
        applied?;
    }
    crate::mutation::reconcile_size_and_text(n, old_width, old_height, old_text, false);
    Ok(())
}
pub(crate) struct NodeModeContext {
    pub inherited: Modes,
    pub effective: Modes,
}
/// Whether any node or page can carry a non-default variable mode selection.
/// When false, every `node_mode_contexts` entry is the default `Modes` scope.
pub(crate) fn has_mode_selections(doc: &Document) -> bool {
    doc.design_system
        .as_ref()
        .is_some_and(|system| !system.active_modes.is_empty())
        || doc.pages.iter().any(|page| !page.variable_modes.is_empty())
        || doc.nodes.values().any(|node| {
            !node.variable_modes.is_empty()
                || node
                    .instance
                    .as_ref()
                    .and_then(|instance| instance.overrides.get("$root"))
                    .is_some_and(|fields| fields.contains_key("variableModes"))
        })
}
/// Validate mode-ancestry structure without materializing default contexts.
/// Matches `node_mode_contexts` traversal order and errors when no node or
/// page selects modes.
pub(crate) fn validate_mode_ancestry(doc: &Document) -> Result<(), String> {
    fn walk<'a>(
        doc: &'a Document,
        id: &'a str,
        seen: &mut std::collections::HashSet<&'a str>,
        depth: usize,
    ) -> Result<(), String> {
        if depth > 64 || !seen.insert(id) {
            return Err("Cyclic or repeated node mode ancestry".into());
        }
        let n = doc.nodes.get(id).ok_or("Missing mode ancestor")?;
        for child in &n.children {
            walk(doc, child.as_str(), seen, depth + 1)?;
        }
        Ok(())
    }
    let mut seen = std::collections::HashSet::new();
    for page in &doc.pages {
        for id in &page.children {
            walk(doc, id.as_str(), &mut seen, 0)?;
        }
    }
    Ok(())
}
/// Effective contexts in the authored/materialized tree. Definition ancestors
/// outside a placement's ancestry never contribute modes. Each source selection
/// map is retained only once, even when a large template has many placements.
pub(crate) fn node_mode_contexts(
    doc: &Document,
) -> Result<BTreeMap<String, NodeModeContext>, String> {
    use std::sync::Arc;
    let selections: BTreeMap<_, _> = doc
        .nodes
        .iter()
        .filter(|(_, n)| !n.variable_modes.is_empty())
        .map(|(id, n)| (id.as_str(), Arc::new(n.variable_modes.clone())))
        .collect();
    let set_owners: BTreeMap<&str, &str> = if doc
        .nodes
        .values()
        .any(|n| n.component_set && !n.variable_modes.is_empty())
    {
        crate::components::component_set_index(doc)
            .into_iter()
            .map(|(member, set)| (member, set.id.as_str()))
            .collect()
    } else {
        BTreeMap::new()
    };
    fn walk(
        doc: &Document,
        id: &str,
        inherited: &Modes,
        selections: &BTreeMap<&str, Arc<BTreeMap<String, String>>>,
        set_owners: &BTreeMap<&str, &str>,
        result: &mut BTreeMap<String, NodeModeContext>,
        depth: usize,
    ) -> Result<(), String> {
        if depth > 64 || result.contains_key(id) {
            return Err("Cyclic or repeated node mode ancestry".into());
        }
        let n = doc.nodes.get(id).ok_or("Missing mode ancestor")?;
        let mut modes = inherited.clone();
        if let Some(root) = n
            .instance
            .as_ref()
            .and_then(|i| i.overrides.get("$root"))
            .and_then(|f| f.get("variableModes"))
        {
            // An explicit map replaces template + placement selections, including {}.
            let local =
                Deserialize::deserialize(root).map_err(|_| "Invalid node variable modes")?;
            modes = modes.with_shared(Arc::new(local));
        } else {
            if let Some(instance) = &n.instance
                && let Some(set_id) = set_owners.get(instance.component_id.as_str()).copied()
                && let Some(set_modes) = selections.get(set_id)
            {
                modes = modes.with_shared(set_modes.clone());
            }
            if let Some(template) = n
                .instance
                .as_ref()
                .and_then(|i| selections.get(i.component_id.as_str()))
            {
                modes = modes.with_shared(template.clone());
            }
            if let Some(local) = selections.get(id) {
                modes = modes.with_shared(local.clone());
            }
        }
        result.insert(
            id.into(),
            NodeModeContext {
                inherited: inherited.clone(),
                effective: modes.clone(),
            },
        );
        for child in &n.children {
            walk(
                doc,
                child,
                &modes,
                selections,
                set_owners,
                result,
                depth + 1,
            )?;
        }
        Ok(())
    }
    let mut result = BTreeMap::new();
    let modes = doc
        .design_system
        .as_ref()
        .map(|s| Modes::default().with(&s.active_modes))
        .unwrap_or_default();
    for page in &doc.pages {
        let page_modes = modes.with(&page.variable_modes);
        for id in &page.children {
            walk(
                doc,
                id,
                &page_modes,
                &selections,
                &set_owners,
                &mut result,
                0,
            )?;
        }
    }
    Ok(result)
}

pub fn resolve(doc: &mut Document) -> Result<(), String> {
    resolve_authored(doc)?;
    crate::components::resolve(doc)
}

/// Prepare authored component sources before rebuilding their materializations.
/// Generated layers may contain a binding masked by an explicit compound-field
/// override (e.g. fills: []); resolving those stale paths before expansion would
/// reject a valid document on its next edit or reload.
pub(crate) fn resolve_authored(doc: &mut Document) -> Result<(), String> {
    validate(doc)?;
    let sketch_metadata = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("nodeMetadata"));
    let needs_pass = sketch_metadata.is_some()
        || doc.nodes.values().any(|n| {
            !n.bindings.is_empty()
                || !n.style_refs.is_empty()
                || !n.variable_modes.is_empty()
                || n.boolean_operation.is_some()
                || n.instance
                    .as_ref()
                    .and_then(|i| i.overrides.get("$root"))
                    .is_some_and(|fields| fields.contains_key("variableModes"))
        });
    if !needs_pass {
        return Ok(());
    }
    let default_modes = Modes::default();
    let contexts = if has_mode_selections(doc) {
        Some(node_mode_contexts(doc)?)
    } else {
        None
    };
    let mut style_cache = ParsedStyleCache::default();
    let mut boolean_resizes = Vec::new();
    for n in doc
        .nodes
        .values_mut()
        .filter(|n| n.instance_origin.is_none())
    {
        crate::interop::restore_legacy_sketch_line_box(n, sketch_metadata);
        let old_size = (n.width, n.height);
        let modes = contexts
            .as_ref()
            .map_or(&default_modes, |contexts| &contexts[&n.id].effective);
        let placement = n.instance.is_some();
        // Builder takes geometry/paint/text from the main component, not its
        // placement's cached values. Of the placement fields Builder preserves,
        // visible is the only property that can have a variable binding.
        resolve_node_with_cache(
            doc.design_system.as_ref(),
            n,
            modes,
            |field| placement && field != "visible",
            |field| {
                placement
                    && field != "visible"
                    && field != "componentOverrides"
                    && !field.starts_with("componentOverrides.")
            },
            &mut style_cache,
            false,
        )?;
        if n.boolean_operation.is_some() {
            boolean_resizes.push((
                n.children.clone(),
                n.width / old_size.0,
                n.height / old_size.1,
            ));
        }
    }
    for (children, sx, sy) in boolean_resizes {
        crate::mutation::resize_boolean_children(&mut doc.nodes, &children, sx, sy);
    }
    Ok(())
}

#[cfg(test)]
mod mode_scope_tests;
