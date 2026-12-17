//! Authored variables/styles. Resolution is deterministic and never evaluates code.
use crate::scene::{Document, Node};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct DesignSystem {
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
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Collection {
    pub name: String,
    pub modes: Vec<String>,
    pub default_mode: String,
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
}
impl ModeSelection for BTreeMap<String, String> {
    fn mode(&self, collection: &str) -> Option<&str> {
        self.get(collection).map(String::as_str)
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
}
pub fn value(
    system: &DesignSystem,
    id: &str,
    modes: &BTreeMap<String, String>,
) -> Result<Value, String> {
    value_in(system, id, modes)
}
fn value_in<'a>(
    system: &'a DesignSystem,
    mut id: &'a str,
    modes: &impl ModeSelection,
) -> Result<Value, String> {
    let mut seen = BTreeSet::new();
    loop {
        if seen.len() >= 64 || !seen.insert(id) {
            return Err("Variable alias cycle or depth exceeded".into());
        }
        let v = system.variables.get(id).ok_or("Missing variable")?;
        let c = system
            .collections
            .get(&v.collection)
            .ok_or("Missing variable collection")?;
        let mode = modes.mode(&v.collection).unwrap_or(&c.default_mode);
        let x = v.values.get(mode).ok_or("Missing variable mode value")?;
        if let Some(alias) = x.get("alias").and_then(Value::as_str) {
            let target = system
                .variables
                .get(alias)
                .ok_or("Missing variable alias")?;
            if target.kind != v.kind {
                return Err("Variable alias type mismatch".into());
            }
            id = alias;
        } else {
            return Ok(x.clone());
        }
    }
}
pub(crate) fn binding_kind(path: &str) -> Option<&'static str> {
    if valid_property(path) {
        Some(expected(path))
    } else {
        None
    }
}
/// Text content accepts a string or a number. A number is formatted when the
/// binding is resolved; the variable itself stays numeric.
pub fn binding_accepts(path: &str, kind: &str) -> bool {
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
        || indexed_field(path, "textRuns.", &["color"], 64)
        || component_override_path(path)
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
            .is_ok_and(|i| i < crate::scene::MAX_GRADIENT_STOPS)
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
            .is_ok_and(|i| i < crate::scene::MAX_GRADIENT_STOPS)
}

fn component_override_path(path: &str) -> bool {
    let Some(key) = path.strip_prefix("componentOverrides.") else {
        return false;
    };
    !key.is_empty() && key.len() <= 128 && !key.contains('.') && !key.chars().any(char::is_control)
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
    if path.ends_with(".color") || path == "color" {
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
    if indexed_field(path, "effects.", &["color"], 16) {
        return Some(EFFECT_COLOR_SCOPES);
    }
    if indexed_field(path, "effects.", &["radius", "x", "y", "spread"], 16) {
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
            let placeholder = match next.parse::<usize>() {
                Ok(index) => Value::Array((0..=index).map(|_| Value::Null).collect()),
                Err(_) => Value::Object(serde_json::Map::new()),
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
            path.starts_with("fills.") || path.starts_with("strokes.") || path.starts_with("effects.")
        }
        "text" => matches!(
            path,
            "fontSize"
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

fn resolve_binding_value(
    s: &DesignSystem,
    field: &str,
    id: &str,
    modes: &impl ModeSelection,
    json: &mut Value,
) -> Result<Value, String> {
    let mut resolved = value_in(s, id, modes)?;
    if field == "text" {
        if let Some(number) = resolved.as_f64().filter(|number| number.is_finite()) {
            resolved = Value::String(number_variable_text(number));
        }
    } else if field == "textStyle.lineHeight" {
        // Decide pixel vs multiplier semantics from the incoming value
        // and variable scope, never from a previous mode's resolved
        // `lineHeightPixels`: 24 (pixels) followed by 10 (multiplier)
        // must not stay a 10px line.
        let pixel_value = s
            .variables
            .get(id)
            .and_then(|v| v.scopes.as_ref())
            .is_some_and(|scopes| scopes.iter().any(|sc| sc == "LINE_HEIGHT"))
            || resolved.as_f64().is_some_and(|v| v > 10.);
        if pixel_value {
            if let Some(pixels) = resolved
                .as_f64()
                .filter(|v| v.is_finite() && (0.1..=40960.).contains(v))
            {
                let font_size = json
                    .get("fontSize")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite() && *v >= 1.)
                    .unwrap_or(16.);
                if let Some(style_obj) = json.get_mut("textStyle").and_then(Value::as_object_mut) {
                    style_obj.insert("lineHeightPixels".into(), Value::from(pixels));
                    style_obj.insert("lineHeightAuto".into(), Value::Bool(false));
                }
                resolved = Value::from((pixels / font_size).clamp(0.1, 10.));
            }
        } else if let Some(style_obj) = json.get_mut("textStyle").and_then(Value::as_object_mut) {
            // A multiplier mode replaces the pixel override entirely.
            style_obj.remove("lineHeightPixels");
        }
    }
    Ok(resolved)
}

fn validate_style_parts(doc: &Document, style: &SharedStyle) -> Result<(), String> {
    for paint in style.strokes.iter().map(|s| &s.paint) {
        if !paint.opacity.is_finite()
            || !(0. ..=1.).contains(&paint.opacity)
            || !paint.angle.is_finite()
            || paint.angle.abs() > 1e7
            || !matches!(
                paint.kind.as_str(),
                "solid" | "linear" | "radial" | "angular" | "diamond" | "image" | "mesh" | "pattern"
            )
            || paint.transform.is_some_and(|t| {
                t.0.iter().any(|v| !v.is_finite() || v.abs() > 1e7) || t.inverse().is_err()
            })
            || !matches!(paint.fit.as_str(), "cover" | "contain" | "stretch")
            || paint.stops.len() > crate::scene::MAX_GRADIENT_STOPS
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
    value.len() == 40
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_sketch_layout_receipt_key(key: &str) -> bool {
    matches!(
        key,
        crate::sketch_smart_layout::MODEL_BINDING
            | "sketchLegacyConstraints"
            | "sketchFixedUnpinnedAxes"
            | "sketchModernLayout"
            | "sketchSourceTransform"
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
            || c.modes.len() > 32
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
        for mode in &c.modes {
            let mut modes = s.active_modes.clone();
            modes.insert(v.collection.clone(), mode.clone());
            let x = value(s, id, &modes)?;
            let valid = match v.kind.as_str() {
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
            };
            if !valid {
                return Err("Invalid typed variable value".into());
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
                    serde_json::from_value(style.value.clone()).map_err(|e| e.to_string())?;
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
                    serde_json::from_value(style.value.clone()).map_err(|e| e.to_string())?;
                s.validate()?;
                if !style.strokes.is_empty() || !style.effects.is_empty() {
                    return Err("Only paint styles carry strokes/effects".into());
                }
            }
            "effect" => {
                let _: Vec<crate::scene::Effect> =
                    serde_json::from_value(style.value.clone()).map_err(|e| e.to_string())?;
                if !style.strokes.is_empty() || !style.effects.is_empty() {
                    return Err("Only paint styles carry strokes/effects".into());
                }
            }
            "grid" => {
                let grids: Vec<crate::scene::LayoutGrid> =
                    serde_json::from_value(style.value.clone()).map_err(|e| e.to_string())?;
                if grids.len() > crate::scene::MAX_LAYOUT_GRIDS {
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
                    let modes: BTreeMap<String, String> = serde_json::from_value(modes.clone())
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
                for mode in &c.modes {
                    let mut modes = s.active_modes.clone();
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
fn style_with_defaults(style: &SharedStyle) -> Result<Value, String> {
    fn normalize<T: DeserializeOwned + Serialize>(value: &Value) -> Result<Value, String> {
        let typed: T = serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
        serde_json::to_value(typed).map_err(|e| e.to_string())
    }
    // Shared styles store authored JSON, which may omit optional fields. Fill
    // those defaults before bindings address paths such as fills.0.opacity.
    match style.kind.as_str() {
        "paint" => normalize::<Vec<crate::scene::Paint>>(&style.value),
        "text" => normalize::<crate::font::TextStyle>(&style.value),
        "effect" => normalize::<Vec<crate::scene::Effect>>(&style.value),
        "grid" => normalize::<Vec<crate::scene::LayoutGrid>>(&style.value),
        _ => Err("Unknown shared style kind".into()),
    }
}
/// Resolve effective references after component overrides have been merged.
/// Explicit top-level fields (including compound fields such as fills/layout)
/// win over bindings, which in turn win over shared styles.
pub(crate) fn resolve_node(
    system: Option<&DesignSystem>,
    n: &mut Node,
    modes: &Modes,
    overridden: impl Fn(&str) -> bool,
) -> Result<(), String> {
    if n.bindings.is_empty() && n.style_refs.is_empty() && n.variable_modes.is_empty() {
        return Ok(());
    }
    let s = system.ok_or("Bindings require a design system")?;
    // Overrides may introduce references that were absent during document
    // validation. Check them even when an explicit value masks their result.
    validate_node(s, n)?;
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
    let mut json = serde_json::to_value(&*n).map_err(|e| e.to_string())?;
    // An explicit override blocks a binding only on the same path or an
    // ancestor of it. Treating the top-level field (`fills`, `layout`) as the
    // override unit silently froze `fills.0.color` after editing
    // `fills.0.opacity` on the same instance.
    let field_overridden = |field: &str| {
        let mut current = Some(field);
        while let Some(path) = current {
            if overridden(path) {
                return true;
            }
            current = path.rfind('.').map(|at| &path[..at]);
        }
        false
    };
    let mut deferred_style_bindings: Vec<(String, String)> = Vec::new();
    for (field, id) in &n.style_refs {
        if field == "fills" && n.sketch_layer_style_overridden {
            continue;
        }
        if !overridden(field) {
            let shared = &s.styles[id];
            // Stroke styles are paint styles whose payload is `strokes`, not fills.
            if field == "strokes" {
                if !shared.strokes.is_empty() {
                    json["strokes"] =
                        serde_json::to_value(&shared.strokes).map_err(|e| e.to_string())?;
                    for (path, var_id) in &shared.bindings {
                        if path.starts_with("strokes.") {
                            deferred_style_bindings.push((path.clone(), var_id.clone()));
                        }
                    }
                } else {
                    // A paint style has a single palette that may be applied to
                    // either fills or strokes. Replace the paint of existing
                    // strokes while keeping their width/alignment (and add a
                    // minimal stroke when the layer has none yet).
                    let paints: Vec<crate::scene::Paint> =
                        serde_json::from_value(shared.value.clone()).map_err(|e| e.to_string())?;
                    let mut strokes: Vec<crate::scene::Stroke> =
                        serde_json::from_value(json.get("strokes").cloned().unwrap_or(Value::Null))
                            .unwrap_or_default();
                    for (at, paint) in paints.into_iter().enumerate() {
                        if let Some(stroke) = strokes.get_mut(at) {
                            stroke.paint = paint;
                        } else {
                            let stroke: crate::scene::Stroke = serde_json::from_value(
                                serde_json::json!({"paint": paint, "width": 1.0}),
                            )
                            .map_err(|e| e.to_string())?;
                            strokes.push(stroke);
                        }
                    }
                    json["strokes"] = serde_json::to_value(strokes).map_err(|e| e.to_string())?;
                    // Remap fill-style variable bindings (`fills.<i>.<rest>`) onto the
                    // corresponding stroke paint slots (`strokes.<i>.paint.<rest>`).
                    for (path, var_id) in &shared.bindings {
                        if let Some(rest) = path.strip_prefix("fills.")
                            && let Some((idx, tail)) = rest.split_once('.')
                        {
                            deferred_style_bindings
                                .push((format!("strokes.{idx}.paint.{tail}"), var_id.clone()));
                        }
                    }
                }
                continue;
            }
            let mut value = style_with_defaults(shared)?;
            // Shared text styles carry typography, never box sizing. Text box
            // wrapping, overflow truncation, fixed line-box baseline, and
            // un-included alignment belong to the layer receiving that style.
            if field == "textStyle"
                && let Some(local) = &n.text_style
            {
                value["wrap"] = Value::Bool(local.wrap);
                if shared.value.get("wrapStyle").is_none() {
                    value["wrapStyle"] = Value::String(local.wrap_style.clone());
                }
                if shared.value.get("truncation").is_none() {
                    value["truncation"] = Value::String(local.truncation.clone());
                }
                if shared.value.get("maxLines").is_none() {
                    value["maxLines"] = match local.max_lines {
                        Some(lines) => Value::from(lines),
                        None => Value::Null,
                    };
                }
                if shared.value.get("writingMode").is_none() {
                    value["writingMode"] = Value::String(local.writing_mode.clone());
                }
                if shared.value.get("direction").is_none() {
                    value["direction"] = Value::String(local.direction.clone());
                }
                let exclude_alignment = shared
                    .value
                    .get("includeAlignment")
                    .and_then(Value::as_bool)
                    == Some(false);
                if exclude_alignment || shared.value.get("align").is_none() {
                    value["align"] = Value::String(local.align.clone());
                }
                if exclude_alignment || shared.value.get("verticalAlign").is_none() {
                    value["verticalAlign"] = Value::String(local.vertical_align.clone());
                }
                let has_sketch_fidelity = s
                    .sketch_containers
                    .get("sharedStyleFidelity")
                    .and_then(|styles| styles.get(id))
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
                    value["lineBoxBaseline"] = Value::String(local.line_box_baseline.clone());
                }
                if (has_sketch_fidelity || sketch_local_baseline)
                    && shared.value.get("lineHeightAuto").and_then(Value::as_bool) != Some(false)
                    && shared.value.get("lineHeightPixels").is_none()
                {
                    value["lineHeightAuto"] = Value::Bool(local.line_height_auto);
                }
                if exclude_alignment
                    || shared.value.get("verticalAlign").is_none()
                    || ((has_sketch_fidelity || sketch_local_baseline)
                        && shared
                            .value
                            .get("verticalAlign")
                            .and_then(Value::as_str)
                            .is_none_or(|v| v == "top"))
                {
                    value["verticalAlign"] = Value::String(local.vertical_align.clone());
                }
            }
            json[field] = value;
            // Shared text styles keep their source font size beside the
            // typography payload. It is a node-level field, so applying the
            // style must write `fontSize` as well as `textStyle` (#2622).
            if field == "textStyle"
                && !overridden("fontSize")
                && let Some(size) = shared
                    .value
                    .get("fontSize")
                    .and_then(Value::as_f64)
                    .filter(|size| size.is_finite() && *size > 0. && *size <= 1e7)
            {
                json["fontSize"] = Value::from(size);
            }
            if field == "layoutGrids"
                && let Some(obj) = json.as_object_mut()
            {
                obj.remove("layoutGrid");
            }
            // A paint style carrying borders/shadows (full Sketch layer
            // style) resolves them together with the fills it replaces.
            if field == "fills" && shared.kind == "paint" {
                if !shared.strokes.is_empty() && !overridden("strokes") {
                    json["strokes"] =
                        serde_json::to_value(&shared.strokes).map_err(|e| e.to_string())?;
                }
                if !shared.effects.is_empty() && !overridden("effects") {
                    json["effects"] =
                        serde_json::to_value(&shared.effects).map_err(|e| e.to_string())?;
                }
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
                    "textStyle" => path == "fontSize" || path.starts_with("textStyle."),
                    "effects" => path.starts_with("effects."),
                    _ => false,
                };
                if allowed {
                    deferred_style_bindings.push((path.clone(), var_id.clone()));
                }
            }
        }
    }
    // Resolve style-level fontSize first so pixel lineHeight calculations see it.
    deferred_style_bindings.sort_by_key(|(path, _)| if path == "fontSize" { 0u8 } else { 1u8 });
    for (field, id) in deferred_style_bindings {
        if !field_overridden(&field) {
            let resolved = resolve_binding_value(s, &field, &id, modes, &mut json)?;
            set_path(&mut json, &field, resolved)?;
        }
    }
    for (field, id) in n
        .bindings
        .iter()
        .filter(|(field, _)| !field.starts_with("strokeWeights."))
    {
        if !field_overridden(field) {
            let resolved = resolve_binding_value(s, field, id, modes, &mut json)?;
            if let Some(prop) = field.strip_prefix("componentOverrides.") {
                if let Some(prop_values) = json
                    .get_mut("instance")
                    .and_then(|inst| inst.get_mut("propertyValues"))
                    .and_then(Value::as_object_mut)
                {
                    prop_values.insert(prop.to_string(), resolved);
                }
                continue;
            }
            set_path(&mut json, field, resolved)?;
        }
    }
    for (field, id) in n
        .bindings
        .iter()
        .filter(|(field, _)| field.starts_with("strokeWeights."))
    {
        if !overridden("strokeWeights") {
            let resolved = value_in(s, id, modes)?;
            if !resolved
                .as_f64()
                .is_some_and(|w| w.is_finite() && (0. ..=10000.).contains(&w))
            {
                return Err("Invalid individual stroke weight".into());
            }
            if json.get("strokeWeights").is_none_or(Value::is_null) {
                let base_w = json
                    .get("strokes")
                    .and_then(Value::as_array)
                    .and_then(|strokes| strokes.first())
                    .and_then(|stroke| stroke.get("width"))
                    .and_then(Value::as_f64)
                    .filter(|w| w.is_finite() && (0. ..=10000.).contains(w))
                    .unwrap_or(0.);
                if let Some(obj) = json.as_object_mut() {
                    obj.insert(
                        "strokeWeights".into(),
                        serde_json::json!([base_w, base_w, base_w, base_w]),
                    );
                }
            }
            if let Some(prop) = field.strip_prefix("componentOverrides.") {
                if let Some(prop_values) = json
                    .get_mut("instance")
                    .and_then(|inst| inst.get_mut("propertyValues"))
                    .and_then(Value::as_object_mut)
                {
                    prop_values.insert(prop.to_string(), resolved);
                }
                continue;
            }
            set_path(&mut json, field, resolved)?;
        }
    }
    let mut next = serde_json::from_value(json).map_err(|e| e.to_string())?;
    crate::mutation::reconcile(n, &mut next, false, false);
    *n = next;
    Ok(())
}
pub(crate) struct NodeModeContext {
    pub inherited: Modes,
    pub effective: Modes,
}
/// Effective contexts in the authored/materialized tree. Definition ancestors
/// outside a placement's ancestry never contribute modes. Each source selection
/// map is retained only once, even when a large template has many placements.
pub(crate) fn node_mode_contexts(
    doc: &Document,
) -> Result<BTreeMap<String, NodeModeContext>, String> {
    node_mode_contexts_inner(doc, None)
}

/// Mode contexts for the subtree roots a page-scoped render requested. Falls
/// back to the complete walk when a root is not a direct page child, so mode
/// inheritance from unselected ancestors stays exact.
pub(crate) fn node_mode_contexts_selected(
    doc: &Document,
    roots: &BTreeSet<String>,
) -> Result<BTreeMap<String, NodeModeContext>, String> {
    if !roots
        .iter()
        .all(|root| doc.pages.iter().any(|page| page.children.contains(root)))
    {
        return node_mode_contexts(doc);
    }
    node_mode_contexts_inner(doc, Some(roots))
}

fn node_mode_contexts_inner(
    doc: &Document,
    roots: Option<&BTreeSet<String>>,
) -> Result<BTreeMap<String, NodeModeContext>, String> {
    use std::sync::Arc;
    let selections: BTreeMap<_, _> = doc
        .nodes
        .iter()
        .filter(|(_, n)| !n.variable_modes.is_empty())
        .map(|(id, n)| (id.as_str(), Arc::new(n.variable_modes.clone())))
        .collect();
    fn walk(
        doc: &Document,
        id: &str,
        inherited: &Modes,
        selections: &BTreeMap<&str, Arc<BTreeMap<String, String>>>,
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
                serde_json::from_value(root.clone()).map_err(|_| "Invalid node variable modes")?;
            modes = modes.with_shared(Arc::new(local));
        } else {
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
            walk(doc, child, &modes, selections, result, depth + 1)?;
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
            if roots.is_some_and(|roots| !roots.contains(id)) {
                continue;
            }
            walk(doc, id, &page_modes, &selections, &mut result, 0)?;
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
    resolve_authored_in(doc, None, None)
}

/// Resolve only authored nodes in `selected`, leaving unrelated pages for the
/// render that requests them. Design-system definitions stay document-wide.
pub(crate) fn resolve_authored_selected(
    doc: &mut Document,
    selected: &BTreeSet<String>,
    roots: &BTreeSet<String>,
) -> Result<(), String> {
    resolve_authored_in(doc, Some(selected), Some(roots))
}

fn resolve_authored_in(
    doc: &mut Document,
    selected: Option<&BTreeSet<String>>,
    roots: Option<&BTreeSet<String>>,
) -> Result<(), String> {
    validate(doc)?;
    let contexts = match roots {
        Some(roots) => node_mode_contexts_selected(doc, roots)?,
        None => node_mode_contexts(doc)?,
    };
    let design_system = doc.design_system.as_ref();
    let sketch_metadata = design_system
        .and_then(|system| system.sketch_containers.get("nodeMetadata"));
    let mut boolean_resizes: Vec<(Vec<String>, f64, f64)> = Vec::new();
    let nodes = &mut doc.nodes;
    let resolve_one =
        |n: &mut Node, boolean_resizes: &mut Vec<(Vec<String>, f64, f64)>| -> Result<(), String> {
        crate::interop::restore_legacy_sketch_line_box(n, sketch_metadata);
        let old_size = (n.width, n.height);
        let modes = &contexts[&n.id].effective;
        let placement = n.instance.is_some();
        // Builder takes geometry/paint/text from the main component, not its
        // placement's cached values. Of the placement fields Builder preserves,
        // visible is the only property that can have a variable binding.
        resolve_node(design_system, n, modes, |field| {
            placement && field != "visible"
        })?;
        if n.boolean_operation.is_some() {
            boolean_resizes.push((
                n.children.clone(),
                n.width / old_size.0,
                n.height / old_size.1,
            ));
        }
        Ok(())
    };
    if let Some(selected) = selected {
        for id in selected {
            let Some(n) = nodes.get_mut(id) else {
                continue;
            };
            if n.instance_origin.is_some() {
                continue;
            }
            resolve_one(n, &mut boolean_resizes)?;
        }
    } else {
        for n in nodes
            .values_mut()
            .filter(|n| n.instance_origin.is_none())
        {
            resolve_one(n, &mut boolean_resizes)?;
        }
    }
    for (children, sx, sy) in boolean_resizes {
        crate::mutation::resize_boolean_children(nodes, &children, sx, sy);
    }
    Ok(())
}

#[cfg(test)]
mod mode_scope_tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;

    #[test]
    fn consumption_paths_address_array_slots_and_an_omitted_corner_radius() {
        assert!(valid_property("radii.0") && valid_property("radii.3"));
        assert!(!valid_property("radii.4") && !valid_property("strokes.16.width"));
        assert!(valid_property("strokes.0.width") && valid_property("strokes.15.width"));
        assert!(
            valid_property("strokes.0.paint.color") && !valid_property("strokes.16.paint.color")
        );
        assert_eq!(binding_kind("strokes.0.paint.color"), Some("color"));
        assert!(binding_accepts("text", "number") && binding_accepts("text", "string"));
        assert!(!binding_accepts("width", "timing") && !binding_accepts("width", "easing"));
        let stroke_only = vec!["STROKE_COLOR".into()];
        assert!(!scope_allows(Some(&stroke_only), "fills.0.color"));
        assert!(scope_allows(Some(&stroke_only), "strokes.0.paint.color"));
        assert!(scope_allows(None, "fills.0.color"));
        assert!(!scope_allows(Some(&Vec::new()), "fills.0.color"));
        let gap_only = vec!["GAP".into()];
        assert!(scope_allows(Some(&gap_only), "layout.gap"));
        assert!(scope_allows(Some(&gap_only), "layout.padding.0"));
        assert!(!scope_allows(Some(&gap_only), "layout.padding.4"));
        assert!(valid_property("layout.padding.2") && valid_property("cornerRadius"));
        assert!(valid_property("textStyle.paragraphSpacing") && valid_property("sizing.minWidth"));
        assert_eq!(binding_kind("strokes.0.width"), Some("number"));
        assert_eq!(binding_kind("radii.1"), Some("number"));
        let mut value = json!({
            "radii": [0., 0., 0., 0.],
            "strokes": [{"width": 1.}],
            "layout": {"padding": [1., 1., 1., 1.]}
        });
        set_path(&mut value, "radii.0", json!(5.)).unwrap();
        set_path(&mut value, "strokes.0.width", json!(4.)).unwrap();
        set_path(&mut value, "layout.padding.3", json!(2.)).unwrap();
        set_path(&mut value, "cornerRadius", json!(3.)).unwrap();
        assert_eq!(value["radii"][0], json!(5.));
        assert_eq!(value["strokes"][0]["width"], json!(4.));
        assert_eq!(value["layout"]["padding"][3], json!(2.));
        assert_eq!(value["cornerRadius"], json!(3.));
        assert!(set_path(&mut value, "radii.4", json!(1.)).is_err());
        assert!(set_path(&mut value, "layout.missing.0", json!(1.)).is_err());
        // A default frame omits `sizing`; min-width must still bind.
        let mut omitted = json!({"id": "n", "kind": "frame"});
        set_path(&mut omitted, "sizing.minWidth", json!(120.)).unwrap();
        assert_eq!(omitted["sizing"]["minWidth"], json!(120.));
    }

    #[test]
    fn line_height_multiplier_is_not_frozen_by_a_previous_pixel_mode() {
        let system: DesignSystem = serde_json::from_value(json!({
            "collections": {"c": {"name": "Theme", "modes": ["Tight", "Loose"], "defaultMode": "Tight"}},
            "variables": {"lh": {
                "name": "Line height", "collection": "c", "kind": "number",
                "values": {"Tight": 10., "Loose": 24.}
            }},
            "activeModes": {"c": "Tight"}, "styles": {}
        }))
        .unwrap();
        let mut node: crate::scene::Node = serde_json::from_value(json!({
            "id": "t", "kind": "text", "text": "Hello", "width": 200., "height": 40.,
            "fontSize": 16., "textStyle": {"fontId": "default", "lineHeight": 1.35},
            "bindings": {"textStyle.lineHeight": "lh"}
        }))
        .unwrap();
        let tight = BTreeMap::from([("c".to_string(), "Tight".to_string())]);
        resolve_node(
            Some(&system),
            &mut node,
            &Modes::default().with(&tight),
            |_| false,
        )
        .unwrap();
        assert_eq!(node.text_style.as_ref().unwrap().line_height_pixels, None);
        assert!((node.text_style.as_ref().unwrap().line_height - 10.).abs() < 1e-9);
        let loose = BTreeMap::from([("c".to_string(), "Loose".to_string())]);
        resolve_node(
            Some(&system),
            &mut node,
            &Modes::default().with(&loose),
            |_| false,
        )
        .unwrap();
        assert_eq!(
            node.text_style.as_ref().unwrap().line_height_pixels,
            Some(24.)
        );
        resolve_node(
            Some(&system),
            &mut node,
            &Modes::default().with(&tight),
            |_| false,
        )
        .unwrap();
        assert_eq!(node.text_style.as_ref().unwrap().line_height_pixels, None);
        assert!((node.text_style.as_ref().unwrap().line_height - 10.).abs() < 1e-9);
    }

    #[test]
    fn resolved_font_names_round_trip_only_when_they_name_a_real_source() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion":4,"id":"d","name":"Fonts",
            "pages":[{"id":"p","name":"Page","background":"#ffffff","children":[]}],
            "nodes":{},
            "designSystem":{"fontSources":{"text":{"style":"PingFang SC","runs":{"0":"PingFang SC Bold"},"resolved":["PingFang SC"]}}}
        }))
        .unwrap();
        validate(&doc).unwrap();
        let again = serde_json::to_value(&doc.design_system).unwrap();
        assert_eq!(
            again["fontSources"]["text"]["resolved"],
            json!(["PingFang SC"])
        );
        doc.design_system
            .as_mut()
            .unwrap()
            .font_sources
            .get_mut("text")
            .unwrap()
            .resolved
            .insert("Unknown".into());
        assert!(validate(&doc).is_err());
    }
    #[test]
    fn font_digest_round_trips_and_rejects_a_family_name() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion":4,"id":"d","name":"Fonts",
            "pages":[{"id":"p","name":"Page","background":"#ffffff","children":[]}],
            "nodes":{},
            "designSystem":{"fontSources":{"text":{
                "style":"Poppins Bold",
                "digest":"45dc28c425c3ee2237440bf9cb926753c5aa3b5c",
                "runs":{"0":"Poppins Medium"},
                "runDigests":{"0":"01be8feaed323d19eeccf16fd79ea3b74206cfdb"}
            }}}
        }))
        .unwrap();
        validate(&doc).unwrap();
        let again = serde_json::to_value(&doc.design_system).unwrap();
        assert_eq!(
            again["fontSources"]["text"]["digest"],
            "45dc28c425c3ee2237440bf9cb926753c5aa3b5c"
        );
        doc.design_system
            .as_mut()
            .unwrap()
            .font_sources
            .get_mut("text")
            .unwrap()
            .digest = Some("Poppins".into());
        assert!(validate(&doc).is_err());
    }
    #[test]
    fn long_mode_names_share_ancestor_and_template_storage() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion":6,"id":"d","name":"Shared mode scopes",
            "pages":[{"id":"p","name":"Page","background":"#ffffff","children":[]}],
            "nodes":{},"designSystem":{}
        }))
        .unwrap();
        for i in 0..64 {
            let id = format!("collection{i}{}", "c".repeat(1024));
            let mode = "m".repeat(1024);
            let system = doc.design_system.as_mut().unwrap();
            system.collections.insert(
                id.clone(),
                Collection {
                    name: "Collection".into(),
                    modes: vec![mode.clone()],
                    default_mode: mode.clone(),
                },
            );
            system.active_modes.insert(id, mode);
        }
        let mut main: Node = serde_json::from_value(json!({
            "id":"main","kind":"frame","width":1,"height":1,"component":{}
        }))
        .unwrap();
        main.variable_modes = doc.design_system.as_ref().unwrap().active_modes.clone();
        doc.nodes.insert("main".into(), main);
        doc.pages[0].children.push("main".into());
        for i in 0..512 {
            let id = format!("node{i}");
            let n: Node = serde_json::from_value(json!({
                "id":id,"kind":"frame","width":1,"height":1,
                "instance":{"componentId":"main"}
            }))
            .unwrap();
            doc.pages[0].children.push(id.clone());
            doc.nodes.insert(id, n);
        }
        doc.validate().unwrap();
        let contexts = node_mode_contexts(&doc).unwrap();
        let ancestor = contexts["main"].inherited.0.as_ref().unwrap();
        let template = &contexts["main"].effective.0.as_ref().unwrap().selections;
        for i in 0..512 {
            let context = &contexts[&format!("node{i}")];
            assert!(Arc::ptr_eq(context.inherited.0.as_ref().unwrap(), ancestor));
            assert!(Arc::ptr_eq(
                &context.effective.0.as_ref().unwrap().selections,
                template
            ));
        }
        // Removing the template's selections makes every effective scope share
        // the one document scope too, including binding-free legacy scenes.
        doc.nodes.get_mut("main").unwrap().variable_modes.clear();
        let contexts = node_mode_contexts(&doc).unwrap();
        let ancestor = contexts["main"].inherited.0.as_ref().unwrap();
        for context in contexts.values() {
            assert!(Arc::ptr_eq(context.effective.0.as_ref().unwrap(), ancestor));
        }
    }

    #[test]
    fn number_text_and_stroke_color_follow_the_active_mode() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion":4,"id":"d","name":"Live bindings",
            "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["frame","label"]}],
            "designSystem":{
                "collections":{"theme":{"name":"Theme","modes":["Mode 1","Mode 2"],"defaultMode":"Mode 1"}},
                "activeModes":{"theme":"Mode 2"},
                "variables":{
                    "gap":{"name":"Gap QA 2","collection":"theme","kind":"number","values":{"Mode 1":42.5,"Mode 2":73}},
                    "accent":{"name":"Accent QA 4","collection":"theme","kind":"color","scopes":["STROKE_COLOR"],
                        "values":{"Mode 1":"#ffffff","Mode 2":"#112233"}}
                }
            },
            "nodes":{
                "frame":{"id":"frame","kind":"frame","width":40,"height":24,"variableModes":{"theme":"Mode 2"},
                    "strokes":[{"width":1,"paint":{"kind":"solid","color":"#ffffff"}}],
                    "bindings":{"strokes.0.paint.color":"accent"}},
                "label":{"id":"label","kind":"text","width":40,"height":24,"text":"73","fontSize":16,
                    "variableModes":{"theme":"Mode 2"},"bindings":{"text":"gap"}}
            }
        }))
        .unwrap();
        resolve(&mut doc).unwrap();
        assert_eq!(doc.nodes["label"].text, "73");
        assert_eq!(doc.nodes["frame"].strokes[0].paint.color, "#112233");
        doc.nodes.get_mut("label").unwrap().variable_modes.clear();
        doc.nodes.get_mut("frame").unwrap().variable_modes.clear();
        doc.design_system
            .as_mut()
            .unwrap()
            .active_modes
            .insert("theme".into(), "Mode 1".into());
        resolve(&mut doc).unwrap();
        assert_eq!(doc.nodes["label"].text, "42.50");
        assert_eq!(doc.nodes["frame"].strokes[0].paint.color, "#ffffff");
        assert_eq!(doc.nodes["label"].bindings["text"], "gap");
        assert_eq!(
            doc.nodes["frame"].bindings["strokes.0.paint.color"],
            "accent"
        );
        let opened = crate::binfmt::decode(&crate::binfmt::encode(&doc)).unwrap();
        assert_eq!(
            opened.design_system.as_ref().unwrap().variables["accent"]
                .scopes
                .as_deref(),
            Some(["STROKE_COLOR".to_string()].as_slice())
        );
        assert_eq!(opened.nodes["label"].bindings["text"], "gap");
        opened.validate().unwrap();
    }

    #[test]
    fn number_text_uses_two_places_and_variable_details_round_trip() {
        assert_eq!(number_variable_text(42.5), "42.50");
        assert_eq!(number_variable_text(73.0), "73");
        assert_eq!(number_variable_text(42.256), "42.256");
        assert_eq!(number_variable_text(-0.0), "0");
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 6, "id": "d", "name": "Text",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t", "s"]}],
            "nodes": {
                "t": {"id": "t", "kind": "text", "name": "Label", "text": "old", "fontSize": 16.0,
                    "width": 80.0, "height": 24.0, "transform": [1, 0, 0, 1, 0, 0],
                    "fills": [{"kind": "solid", "color": "#111111"}], "bindings": {"text": "gap"}},
                "s": {"id": "s", "kind": "text", "name": "String", "text": "old", "fontSize": 16.0,
                    "width": 80.0, "height": 24.0, "transform": [1, 0, 0, 1, 0, 32],
                    "fills": [{"kind": "solid", "color": "#111111"}], "bindings": {"text": "label"}}
            },
            "designSystem": {
                "collections": {"c": {"name": "C", "modes": ["Mode 1", "Mode 2"], "defaultMode": "Mode 1"}},
                "variables": {
                    "gap": {"name": "Gap QA 2", "collection": "c", "kind": "number",
                        "description": "Stroke only QA",
                        "codeSyntax": {"WEB": "arity4", "ANDROID": "arity_4", "iOS": "arityFour"},
                        "values": {"Mode 1": 42.5, "Mode 2": 73}},
                    "label": {"name": "Label", "collection": "c", "kind": "string",
                        "values": {"Mode 1": "42.5", "Mode 2": "kept"}}
                },
                "activeModes": {"c": "Mode 1"}
            }
        }))
        .unwrap();
        validate(&doc).unwrap();
        resolve(&mut doc).unwrap();
        assert_eq!(doc.nodes["t"].text, "42.50");
        assert_eq!(doc.nodes["t"].bindings["text"], "gap");
        assert_eq!(doc.nodes["s"].text, "42.5");
        doc.design_system
            .as_mut()
            .unwrap()
            .active_modes
            .insert("c".into(), "Mode 2".into());
        resolve(&mut doc).unwrap();
        assert_eq!(doc.nodes["t"].text, "73");
        assert_eq!(doc.nodes["s"].text, "kept");
        let stored = serde_json::to_value(&doc.design_system).unwrap();
        assert_eq!(stored["variables"]["gap"]["description"], "Stroke only QA");
        assert_eq!(stored["variables"]["gap"]["codeSyntax"]["WEB"], "arity4");
        assert!(stored["variables"]["label"].get("codeSyntax").is_none());
        doc.design_system
            .as_mut()
            .unwrap()
            .variables
            .get_mut("gap")
            .unwrap()
            .description = "\u{0001}".into();
        assert!(validate(&doc).is_err());
    }

    #[test]
    fn shared_text_style_applies_its_source_font_size() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion":4,"id":"d","name":"Shared text size",
            "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["t"]}],
            "nodes":{"t":{"id":"t","kind":"text","name":"Heading","text":"Title","fontSize":16.0,
                "width":200.0,"height":60.0,"transform":[1,0,0,1,0,0],
                "fills":[{"kind":"solid","color":"#111111"}],
                "textStyle":{"fontId":"default","fallbacks":[],"weight":400,"lineHeight":1.35,
                    "letterSpacing":0,"wrap":false,"align":"start","direction":"auto",
                    "writingMode":"horizontal","verticalAlign":"top"},
                "styleRefs":{"textStyle":"heading"}}},
            "designSystem":{"styles":{"heading":{"name":"Heading 48","kind":"text","value":{
                "fontId":"default","fallbacks":[],"weight":700,"lineHeight":1.35,
                "letterSpacing":0,"wrap":false,"align":"start","direction":"auto",
                "writingMode":"horizontal","verticalAlign":"top","fontSize":48.0
            }}}}
        }))
        .unwrap();
        validate(&doc).unwrap();
        resolve(&mut doc).unwrap();
        assert_eq!(doc.nodes["t"].font_size, 48.0);
        assert_eq!(doc.nodes["t"].text_style.as_ref().unwrap().weight, 700.0);
    }

    #[test]
    fn one_paint_style_can_drive_a_fill_or_a_stroke_paint() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion":4,"id":"d","name":"Shared paint",
            "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["r"]}],
            "nodes":{"r":{"id":"r","kind":"rectangle","name":"Shape","width":80.0,"height":40.0,
                "transform":[1,0,0,1,0,0],"fills":[],
                "strokes":[{"id":"s","paint":{"kind":"solid","color":"#000000"},"width":3.0}],
                "styleRefs":{"strokes":"accent"}}},
            "designSystem":{"styles":{"accent":{"name":"Accent","kind":"paint",
                "value":[{"kind":"solid","color":"#ff0000"}]}}}
        }))
        .unwrap();
        validate(&doc).unwrap();
        resolve(&mut doc).unwrap();
        assert_eq!(doc.nodes["r"].strokes[0].paint.color, "#ff0000");
        assert_eq!(doc.nodes["r"].strokes[0].width, 3.0);
    }

    #[test]
    fn text_style_with_include_alignment_false_preserves_target_alignment() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 6, "id": "d", "name": "TextAlign",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t"]}],
            "nodes": {
                "t": {"id": "t", "kind": "text", "name":"Label", "text": "Hi", "fontSize": 16.0,
                    "width": 80.0, "height": 24.0, "transform": [1, 0, 0, 1, 0, 0],
                    "textStyle": {"align": "end", "weight": 400},
                    "fills": [{"kind": "solid", "color": "#111111"}],
                    "styleRefs": {"textStyle": "ts1"}}
            },
            "designSystem": {
                "styles": {
                    "ts1": {
                        "name": "Body",
                        "kind": "text",
                        "value": {"align": "start", "weight": 700, "includeAlignment": false, "includeColor": false}
                    }
                }
            }
        }))
        .unwrap();
        validate(&doc).unwrap();
        resolve(&mut doc).unwrap();
        let resolved = doc.nodes["t"].text_style.as_ref().unwrap();
        assert_eq!(resolved.weight, 700.0);
        assert_eq!(resolved.align, "end");
    }

    #[test]
    fn figma_text_style_without_align_preserves_target_alignment() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 6, "id": "d", "name": "FigmaTextAlign",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t"]}],
            "nodes": {
                "t": {"id": "t", "kind": "text", "name":"Label", "text": "Hi", "fontSize": 16.0,
                    "width": 80.0, "height": 24.0, "transform": [1, 0, 0, 1, 0, 0],
                    "textStyle": {"align": "center", "verticalAlign": "bottom", "weight": 400},
                    "fills": [{"kind": "solid", "color": "#111111"}],
                    "styleRefs": {"textStyle": "ts1"}}
            },
            "designSystem": {
                "styles": {
                    "ts1": {
                        "name": "H1",
                        "kind": "text",
                        "value": {"fontSize": 24.0, "weight": 700, "wrap": false}
                    }
                }
            }
        }))
        .unwrap();
        validate(&doc).unwrap();
        resolve(&mut doc).unwrap();
        let resolved = doc.nodes["t"].text_style.as_ref().unwrap();
        assert_eq!(resolved.weight, 700.0);
        assert_eq!(doc.nodes["t"].font_size, 24.0);
        assert_eq!(resolved.align, "center");
        assert_eq!(resolved.vertical_align, "bottom");
    }

    #[test]
    fn extended_variable_paths_node_fill_scopes_page_modes_and_grid_styles() {
        // Extended variable paths (#2114 item 2)
        for path in [
            "effects.0.color",
            "effects.0.radius",
            "effects.0.x",
            "effects.0.y",
            "effects.0.spread",
            "textStyle.fontId",
            "strokes.0.paint.opacity",
            "fills.0.stops.0.color",
            "strokes.0.paint.stops.1.color",
            "componentOverrides.label",
        ] {
            assert!(valid_property(path), "path should be valid: {path}");
        }
        assert_eq!(binding_kind("effects.0.color"), Some("color"));
        assert_eq!(binding_kind("effects.0.radius"), Some("number"));
        assert_eq!(binding_kind("textStyle.fontId"), Some("string"));
        assert_eq!(binding_kind("strokes.0.paint.opacity"), Some("number"));
        assert_eq!(binding_kind("fills.0.stops.0.color"), Some("color"));
        assert_eq!(binding_kind("strokes.0.paint.stops.0.color"), Some("color"));
        assert!(binding_accepts("componentOverrides.showIcon", "boolean"));
        assert!(binding_accepts("componentOverrides.label", "string"));

        // Node-kind fill scope filtering
        let frame_only = vec!["FRAME_FILL".into()];
        let shape_only = vec!["SHAPE_FILL".into()];
        let text_only = vec!["TEXT_FILL".into()];
        assert!(scope_allows_for_node(
            Some(&frame_only),
            "fills.0.color",
            Some("frame")
        ));
        assert!(!scope_allows_for_node(
            Some(&frame_only),
            "fills.0.color",
            Some("rectangle")
        ));
        assert!(!scope_allows_for_node(
            Some(&frame_only),
            "fills.0.color",
            Some("text")
        ));
        assert!(scope_allows_for_node(
            Some(&shape_only),
            "fills.0.color",
            Some("rectangle")
        ));
        assert!(!scope_allows_for_node(
            Some(&shape_only),
            "fills.0.color",
            Some("frame")
        ));
        assert!(scope_allows_for_node(
            Some(&text_only),
            "fills.0.color",
            Some("text")
        ));
        assert!(!scope_allows_for_node(
            Some(&text_only),
            "fills.0.color",
            Some("rectangle")
        ));
        assert!(scope_allows_for_node(
            Some(&vec!["EFFECT_COLOR".into()]),
            "effects.0.color",
            Some("frame")
        ));
        assert!(scope_allows_for_node(
            Some(&vec!["EFFECT_FLOAT".into()]),
            "effects.0.radius",
            Some("frame")
        ));
        assert!(scope_allows_for_node(
            Some(&vec!["FONT_FAMILY".into()]),
            "textStyle.fontId",
            Some("text")
        ));

        // Page-level variableModes precedence + grid shared style resolution + extended binding resolution
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 39, "id": "d", "name": "PageModesAndGrid",
            "pages": [
                {"id": "p1", "name": "Light Page", "background": "#ffffff", "children": ["f1"], "variableModes": {"theme": "Light"}},
                {"id": "p2", "name": "Dark Page", "background": "#111111", "children": ["f2"], "variableModes": {"theme": "Dark"}}
            ],
            "designSystem": {
                "collections": {"theme": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}},
                "activeModes": {"theme": "Light"},
                "variables": {
                    "shadowColor": {"name": "Shadow", "collection": "theme", "kind": "color", "scopes": ["EFFECT_COLOR"], "values": {"Light": "#112233", "Dark": "#445566"}},
                    "blurRadius": {"name": "Blur", "collection": "theme", "kind": "number", "scopes": ["EFFECT_FLOAT"], "values": {"Light": 4.0, "Dark": 18.0}},
                    "stopColor": {"name": "Stop", "collection": "theme", "kind": "color", "values": {"Light": "#ff0000", "Dark": "#00ff00"}}
                },
                "styles": {
                    "g1": {"name": "12-col", "kind": "grid", "value": [{"axis": "column", "count": 12, "gutter": 16, "margin": 24, "color": "#ff0000", "visible": true, "opacity": 0.1}]}
                }
            },
            "nodes": {
                "f1": {"id": "f1", "kind": "frame", "width": 100, "height": 100,
                    "fills": [{"id": "fill1", "kind": "linear", "color": "#000000", "stops": [{"offset": 0, "color": "#000000"}, {"offset": 1, "color": "#ffffff"}]}],
                    "effects": [{"id": "fx1", "kind": "shadow", "visible": true, "radius": 1, "x": 0, "y": 2, "spread": 0, "color": "#000000", "opacity": 0.5}],
                    "styleRefs": {"layoutGrids": "g1"},
                    "bindings": {"effects.0.color": "shadowColor", "effects.0.radius": "blurRadius", "fills.0.stops.0.color": "stopColor"}},
                "f2": {"id": "f2", "kind": "frame", "width": 100, "height": 100,
                    "effects": [{"id": "fx2", "kind": "shadow", "visible": true, "radius": 1, "x": 0, "y": 2, "spread": 0, "color": "#000000", "opacity": 0.5}],
                    "bindings": {"effects.0.color": "shadowColor", "effects.0.radius": "blurRadius"}}
            }
        }))
        .unwrap();
        validate(&doc).unwrap();
        resolve(&mut doc).unwrap();
        assert_eq!(doc.nodes["f1"].effects[0].color, "#112233");
        assert_eq!(doc.nodes["f1"].effects[0].radius, 4.0);
        assert_eq!(doc.nodes["f1"].fills[0].stops[0].color, "#ff0000");
        assert_eq!(doc.nodes["f1"].layout_grids.len(), 1);
        assert_eq!(doc.nodes["f1"].layout_grids[0].count, 12);
        // Page 2 overrides activeModes (Light) with Dark without changing Page 1!
        assert_eq!(doc.nodes["f2"].effects[0].color, "#445566");
        assert_eq!(doc.nodes["f2"].effects[0].radius, 18.0);
    }

    #[test]
    fn issue_413_shared_text_style_preserves_layer_wrap_and_box_layout_properties() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 39,
            "id": "issue-413",
            "name": "Issue413",
            "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["fixed_sketch", "fixed_standard", "single_line"]}],
            "designSystem": {
                "sketchContainers": {
                    "sharedStyleFidelity": {
                        "sketch_body": {"color": "#555555"}
                    }
                },
                "styles": {
                    "sketch_body": {
                        "name": "Body",
                        "kind": "text",
                        "value": {
                            "fontId": "default",
                            "weight": 700.0,
                            "lineHeight": 1.3,
                            "paragraphSpacing": 10.0,
                            "fontSize": 13.0,
                            "wrap": false
                        }
                    },
                    "standard_heading": {
                        "name": "Heading",
                        "kind": "text",
                        "value": {
                            "fontId": "default",
                            "weight": 600.0,
                            "lineHeight": 1.4,
                            "fontSize": 18.0,
                            "wrap": false
                        }
                    },
                    "wrapped_style": {
                        "name": "LegacyWrapped",
                        "kind": "text",
                        "value": {
                            "fontId": "default",
                            "weight": 500.0,
                            "fontSize": 14.0,
                            "wrap": true
                        }
                    }
                }
            },
            "nodes": {
                "fixed_sketch": {
                    "id": "fixed_sketch",
                    "kind": "text",
                    "text": "Fixed-box paragraph with Sketch shared style",
                    "width": 260.0,
                    "height": 356.0,
                    "fontSize": 12.0,
                    "sizing": {"width": "fixed", "height": "fixed"},
                    "styleRefs": {"textStyle": "sketch_body"},
                    "textStyle": {
                        "fontId": "default",
                        "wrap": true,
                        "lineBoxBaseline": "nearest-point",
                        "truncation": "ending",
                        "maxLines": 12
                    }
                },
                "fixed_standard": {
                    "id": "fixed_standard",
                    "kind": "text",
                    "text": "Fixed-width paragraph with Figma/standard shared style",
                    "width": 240.0,
                    "height": 120.0,
                    "fontSize": 12.0,
                    "sizing": {"width": "fixed", "height": "hug"},
                    "styleRefs": {"textStyle": "standard_heading"},
                    "textStyle": {
                        "fontId": "default",
                        "wrap": true,
                        "wrapStyle": "pretty",
                        "truncation": "ending",
                        "maxLines": 3
                    }
                },
                "single_line": {
                    "id": "single_line",
                    "kind": "text",
                    "text": "Single-line auto-width label",
                    "width": 120.0,
                    "height": 20.0,
                    "fontSize": 12.0,
                    "sizing": {"width": "hug", "height": "hug"},
                    "styleRefs": {"textStyle": "wrapped_style"},
                    "textStyle": {
                        "fontId": "default",
                        "wrap": false
                    }
                }
            }
        }))
        .unwrap();

        validate(&doc).unwrap();
        resolve(&mut doc).unwrap();

        let sketch = doc.nodes["fixed_sketch"].text_style.as_ref().unwrap();
        assert!(
            sketch.wrap,
            "Sketch shared style must not clobber fixed-box wrap=true"
        );
        assert_eq!(sketch.weight, 700.0);
        assert_eq!(sketch.paragraph_spacing, 10.0);
        assert_eq!(doc.nodes["fixed_sketch"].font_size, 13.0);
        assert_eq!(sketch.line_box_baseline, "nearest-point");
        assert_eq!(sketch.truncation, "ending");
        assert_eq!(sketch.max_lines, Some(12));

        let standard = doc.nodes["fixed_standard"].text_style.as_ref().unwrap();
        assert!(
            standard.wrap,
            "Standard shared text style must not clobber fixed-width wrap=true"
        );
        assert_eq!(standard.weight, 600.0);
        assert_eq!(doc.nodes["fixed_standard"].font_size, 18.0);
        assert_eq!(standard.wrap_style, "pretty");
        assert_eq!(standard.truncation, "ending");
        assert_eq!(standard.max_lines, Some(3));

        let single = doc.nodes["single_line"].text_style.as_ref().unwrap();
        assert!(
            !single.wrap,
            "Shared style with wrap=true must not force single-line layer to wrap"
        );
        assert_eq!(single.weight, 500.0);
        assert_eq!(doc.nodes["single_line"].font_size, 14.0);
    }
}
