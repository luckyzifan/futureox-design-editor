//! Resolve native component GUIDs only after the complete template tree exists.
use super::{
    Error, FigImporter, authored_miter_limit, bool_of, f64_of, guid_string, reference_guid, str_of,
};
use crate::components::{Component, Instance, Overrides, Property, PropertyKind};
use crate::math::Transform;
use crate::scene::{Document, Node, Stroke};
use crate::stroke::Marker;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
fn property_value(kind: &PropertyKind, value: &Value) -> Option<Value> {
    match kind {
        PropertyKind::Boolean => value.get("boolValue").filter(|v| v.is_boolean()).cloned(),
        PropertyKind::Text => value
            .pointer("/textValue/characters")
            .filter(|v| v.is_string())
            .cloned(),
        PropertyKind::InstanceSwap => value
            .get("guidValue")
            .map(|v| Value::String(guid_string(v))),
    }
}

/// `value` is the authored literal. `varValue.value` is the same literal after
/// Figma resolved it; an alias there is still a variable, not a value to run.
fn resolved_assignment_value(kind: &PropertyKind, assignment: &Value) -> Option<Value> {
    if let Some(value) = assignment.get("value") {
        if let Some(literal) = property_value(kind, value) {
            return Some(literal);
        }
    }
    let resolved = assignment.pointer("/varValue/value")?;
    if let Some(literal) = property_value(kind, resolved) {
        return Some(literal);
    }
    if matches!(kind, PropertyKind::InstanceSwap) {
        resolved
            .pointer("/symbolIdValue/guid")
            .map(|guid| Value::String(guid_string(guid)))
    } else {
        None
    }
}

fn accepted_assignment(doc: &Document, kind: &PropertyKind, assignment: &Value) -> Option<Value> {
    let value = resolved_assignment_value(kind, assignment)?;
    if matches!(kind, PropertyKind::InstanceSwap) {
        let id = value.as_str()?;
        if doc
            .nodes
            .get(id)
            .is_none_or(|node| node.component.is_none())
        {
            return None;
        }
    }
    Some(value)
}

fn read_property_assignments(
    doc: &Document,
    properties: &BTreeMap<String, Property>,
    assignments: &Value,
    unsupported: &mut BTreeSet<String>,
) -> BTreeMap<String, Value> {
    let mut values = BTreeMap::new();
    let Some(list) = assignments.as_array() else {
        unsupported.insert("componentPropAssignments".into());
        return values;
    };
    for assignment in list {
        let Some(key) = assignment.get("defID").map(guid_string) else {
            unsupported.insert("componentPropAssignments".into());
            continue;
        };
        let Some(property) = properties.get(&key) else {
            unsupported.insert(format!("property assignment {key}"));
            continue;
        };
        let Some(value) = accepted_assignment(doc, &property.kind, assignment) else {
            unsupported.insert(format!("property assignment {key}"));
            continue;
        };
        values.insert(key, value);
    }
    values
}

fn override_property_map(
    doc: &Document,
    records: &BTreeMap<String, Value>,
    root_properties: &BTreeMap<String, Property>,
    path: &str,
    resolved: bool,
    target_id: &str,
    swapped_by_path: &BTreeMap<String, String>,
) -> Option<BTreeMap<String, Property>> {
    if !resolved {
        return None;
    }
    if path == "$root" {
        return Some(root_properties.clone());
    }
    if let Some(swapped) = swapped_by_path.get(path) {
        return doc
            .nodes
            .get(swapped)
            .and_then(|node| node.component.as_ref())
            .map(|component| component.properties.clone());
    }
    let record = records.get(target_id)?;
    if str_of(record, "type") != Some("INSTANCE") {
        return None;
    }
    let nested = record
        .get("symbolData")
        .and_then(|data| data.get("symbolID"))
        .map(guid_string)?;
    doc.nodes
        .get(&nested)
        .and_then(|node| node.component.as_ref())
        .map(|component| component.properties.clone())
}

fn merge_property_values(entry: &mut BTreeMap<String, Value>, incoming: Value) {
    let Some(incoming) = incoming.as_object() else {
        return;
    };
    let slot = entry
        .entry("propertyValues".into())
        .or_insert_with(|| json!({}));
    if let Some(slot) = slot.as_object_mut() {
        for (key, value) in incoming {
            slot.insert(key.clone(), value.clone());
        }
    }
}
fn descendants(doc: &Document, root: &str) -> Result<Vec<String>, Error> {
    let mut pending: Vec<&str> = doc.nodes[root].children.iter().map(String::as_str).collect();
    let mut seen: HashSet<&str> = HashSet::with_capacity(pending.len() * 2);
    let mut out = Vec::with_capacity(pending.len());
    while let Some(id) = pending.pop() {
        if !seen.insert(id) {
            return Err(Error::Malformed("cyclic component template".into()));
        }
        if let Some(n) = doc.nodes.get(id) {
            if n.instance.is_none() {
                pending.extend(n.children.iter().map(String::as_str));
            }
            out.push(id.to_owned());
        }
    }
    Ok(out)
}

fn index_prop_refs<'a>(
    descendants: &'a [String],
    records: &'a BTreeMap<String, Value>,
) -> HashMap<String, Vec<(&'a str, Option<&'a str>)>> {
    let mut by_def: HashMap<String, Vec<(&'a str, Option<&'a str>)>> = HashMap::new();
    for target in descendants {
        let Some(refs) = records
            .get(target)
            .and_then(|r| r.get("componentPropRefs"))
            .and_then(Value::as_array)
        else {
            continue;
        };
        for reference in refs {
            if bool_of(reference, "isDeleted").unwrap_or(false) {
                continue;
            }
            let Some(def_id) = reference.get("defID").map(guid_string) else {
                continue;
            };
            by_def
                .entry(def_id)
                .or_default()
                .push((target.as_str(), str_of(reference, "componentPropNodeField")));
        }
    }
    by_def
}

const IGNORED: &[&str] = &[
    "guid",
    "guidPath",
    "overrideKey",
    "parentIndex",
    "phase",
    "styleID",
    "type",
    "propsAreBubbled",
    "isSlotContent",
];
const STROKE_INPUTS: &[&str] = &[
    "strokeWeight",
    "strokeAlign",
    "strokeCap",
    "strokeJoin",
    "miterLimit",
    "dashPattern",
    "dashOffset",
    "strokeData",
    "borderStrokeWeightsIndependent",
    "borderTopWeight",
    "borderRightWeight",
    "borderBottomWeight",
    "borderLeftWeight",
];
const LAYOUT_KEYS: &[&str] = &[
    "stackMode",
    "stackSpacing",
    "stackCounterSpacing",
    "stackHorizontalPadding",
    "stackVerticalPadding",
    "stackPaddingRight",
    "stackPaddingBottom",
    "stackPadding",
    "stackWrap",
    "stackPrimaryAlignItems",
    "stackCounterAlignItems",
    "stackPrimarySizing",
    "stackCounterSizing",
    "stackPositioning",
    "stackChildPrimaryGrow",
    "stackChildAlignSelf",
    "stackCounterAlign",
    "stackJustify",
    "stackAlign",
    "stackWidth",
    "stackHeight",
    "stackCounterAlignContent",
    "stackReverseZIndex",
    "bordersTakeSpace",
    "strokesIncludedInLayout",
    "gridColumnGap",
    "gridRowGap",
    "gridColumns",
    "gridRows",
    "gridColumnsSizing",
    "gridRowsSizing",
    "gridColumnSpan",
    "gridRowSpan",
    "gridColumnAnchor",
    "gridColumnAnchorIndex",
    "gridRowAnchor",
    "gridRowAnchorIndex",
    "gridChildHorizontalAlign",
    "gridChildVerticalAlign",
    "minSize",
    "maxSize",
    "horizontalConstraint",
    "verticalConstraint",
];
const TEXT_KEYS: &[&str] = &[
    "textAlignHorizontal",
    "textAlignVertical",
    "textAutoResize",
    "lineHeight",
    "letterSpacing",
    "paragraphSpacing",
    "paragraphIndent",
    "textCase",
    "fontName",
    "textDecoration",
    "fontVariantCommonLigatures",
    "fontVariantContextualLigatures",
    "fontVariantDiscretionaryLigatures",
    "fontVariantHistoricalLigatures",
    "fontVariantOrdinal",
    "fontVariantSlashedZero",
    "fontVariantNumericFigure",
    "fontVariantNumericSpacing",
    "fontVariantNumericFraction",
    "fontVariantCaps",
    "fontVariantPosition",
    "toggledOnOTFeatures",
    "toggledOffOTFeatures",
    "fontVariations",
    "textWrapStyle",
    "textTruncation",
    "maxLines",
    "leadingTrim",
    "hangingPunctuation",
    "hangingList",
    "textWritingMode",
];
const CORNER_KEYS: &[(&str, usize)] = &[
    ("rectangleTopLeftCornerRadius", 0),
    ("rectangleTopRightCornerRadius", 1),
    ("rectangleBottomRightCornerRadius", 2),
    ("rectangleBottomLeftCornerRadius", 3),
];
const BORDER_WEIGHT_KEYS: [(&str, usize); 4] = [
    ("borderTopWeight", 0),
    ("borderRightWeight", 1),
    ("borderBottomWeight", 2),
    ("borderLeftWeight", 3),
];
const DERIVED_TEXT_KEYS: &[&str] = &[
    "baselines",
    "blockquotes",
    "decorations",
    "derivedLines",
    "fallbackFonts",
    "fontMetaData",
    "glyphs",
    "hyperlinkBoxes",
    "layoutSize",
    "layoutVersion",
    "lines",
    "logicalIndexToCharacterOffsetMap",
    "mentionBoxes",
    "minContentHeight",
    "truncatedHeight",
    "truncationStartIndex",
];

struct Variables {
    id_by_key: BTreeMap<String, String>,
    kind_by_id: BTreeMap<String, String>,
    collection_by_set: BTreeMap<String, String>,
    collection_modes: BTreeMap<String, Vec<String>>,
    mode_name: BTreeMap<String, String>,
}

fn finite_in(value: &Value, lo: f64, hi: f64) -> Option<f64> {
    value
        .as_f64()
        .filter(|v| v.is_finite() && (lo..=hi).contains(v))
}

fn binding_path(field: &str) -> Option<&'static str> {
    Some(match field {
        "WIDTH" => "width",
        "HEIGHT" => "height",
        "OPACITY" => "opacity",
        "VISIBLE" => "visible",
        "TEXT_DATA" | "CHARACTERS" => "text",
        "FONT_SIZE" => "fontSize",
        "FONT_WEIGHT" => "textStyle.weight",
        "STACK_SPACING" | "ITEM_SPACING" => "layout.gap",
        "STACK_COUNTER_SPACING" => "layout.lineGap",
        "LETTER_SPACING" => "textStyle.letterSpacing",
        "LINE_HEIGHT" => "textStyle.lineHeight",
        _ => return None,
    })
}
enum Consumption {
    Paths(Vec<String>),
    Unsupported,
}

fn layout_ready(template: Option<&Node>, fields: &BTreeMap<String, Value>) -> bool {
    fields.contains_key("layout") || template.is_some_and(|node| node.layout.is_some())
}

fn text_style_ready(template: Option<&Node>, fields: &BTreeMap<String, Value>) -> bool {
    fields.contains_key("textStyle") || template.is_some_and(|node| node.text_style.is_some())
}

fn sizing_ready(template: Option<&Node>, fields: &BTreeMap<String, Value>) -> bool {
    fields.contains_key("sizing") || template.is_some_and(|node| node.sizing.is_some())
}

fn stroke_count(template: Option<&Node>, fields: &BTreeMap<String, Value>) -> usize {
    if let Some(strokes) = fields.get("strokes").and_then(Value::as_array) {
        return strokes.len();
    }
    template.map(|node| node.strokes.len()).unwrap_or(0)
}

fn polygon_corner(template: Option<&Node>) -> bool {
    template.is_some_and(|node| matches!(node.kind.as_str(), "polygon" | "star"))
}

fn ellipse_arc_corner(template: Option<&Node>) -> bool {
    template.is_some_and(|node| node.kind == "ellipse" && node.arc.is_some())
}

fn scalar_corner(template: Option<&Node>) -> bool {
    polygon_corner(template) || ellipse_arc_corner(template)
}

fn ready_path(ready: bool, path: &str) -> Consumption {
    if ready {
        Consumption::Paths(vec![path.to_string()])
    } else {
        Consumption::Unsupported
    }
}

/// Paths a FIG `VariableField` can write. `Unsupported` is a known or unknown
/// field this node cannot run; the raw consumption entry stays in metadata.
fn consumption_paths(
    field: &str,
    template: Option<&Node>,
    fields: &BTreeMap<String, Value>,
) -> Consumption {
    if let Some(path) = binding_path(field) {
        if path.starts_with("layout.") {
            return ready_path(layout_ready(template, fields), path);
        }
        if path.starts_with("textStyle.") {
            return ready_path(text_style_ready(template, fields), path);
        }
        return Consumption::Paths(vec![path.to_string()]);
    }
    match field {
        "CORNER_RADIUS" => match template {
            Some(node) if scalar_corner(Some(node)) => {
                Consumption::Paths(vec!["cornerRadius".into()])
            }
            Some(_) => Consumption::Paths((0..4).map(|index| format!("radii.{index}")).collect()),
            None => Consumption::Unsupported,
        },
        "RECTANGLE_TOP_LEFT_CORNER_RADIUS" => rectangle_radius(template, 0),
        "RECTANGLE_TOP_RIGHT_CORNER_RADIUS" => rectangle_radius(template, 1),
        "RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS" => rectangle_radius(template, 2),
        "RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS" => rectangle_radius(template, 3),
        "STROKE_WEIGHT" => {
            let count = stroke_count(template, fields).min(16);
            if count == 0 {
                Consumption::Unsupported
            } else {
                Consumption::Paths(
                    (0..count)
                        .map(|index| format!("strokes.{index}.width"))
                        .collect(),
                )
            }
        }
        "BORDER_TOP_WEIGHT" => border_weight_path(template, fields, 0),
        "BORDER_RIGHT_WEIGHT" => border_weight_path(template, fields, 1),
        "BORDER_BOTTOM_WEIGHT" => border_weight_path(template, fields, 2),
        "BORDER_LEFT_WEIGHT" => border_weight_path(template, fields, 3),
        "STACK_PADDING_TOP" => ready_path(layout_ready(template, fields), "layout.padding.0"),
        "STACK_PADDING_RIGHT" => ready_path(layout_ready(template, fields), "layout.padding.1"),
        "STACK_PADDING_BOTTOM" => ready_path(layout_ready(template, fields), "layout.padding.2"),
        "STACK_PADDING_LEFT" => ready_path(layout_ready(template, fields), "layout.padding.3"),
        "PARAGRAPH_SPACING" => ready_path(
            text_style_ready(template, fields),
            "textStyle.paragraphSpacing",
        ),
        "PARAGRAPH_INDENT" => ready_path(
            text_style_ready(template, fields),
            "textStyle.paragraphIndent",
        ),
        "MIN_WIDTH" => ready_path(sizing_ready(template, fields), "sizing.minWidth"),
        "MAX_WIDTH" => ready_path(sizing_ready(template, fields), "sizing.maxWidth"),
        "MIN_HEIGHT" => ready_path(sizing_ready(template, fields), "sizing.minHeight"),
        "MAX_HEIGHT" => ready_path(sizing_ready(template, fields), "sizing.maxHeight"),
        _ => Consumption::Unsupported,
    }
}

fn rectangle_radius(template: Option<&Node>, index: usize) -> Consumption {
    if template.is_some() && !scalar_corner(template) {
        Consumption::Paths(vec![format!("radii.{index}")])
    } else {
        Consumption::Unsupported
    }
}

fn border_weight_path(
    template: Option<&Node>,
    fields: &BTreeMap<String, Value>,
    index: usize,
) -> Consumption {
    if template.is_some_and(crate::individual_stroke::supports_node)
        && stroke_count(template, fields) > 0
    {
        Consumption::Paths(vec![format!("strokeWeights.{index}")])
    } else {
        Consumption::Unsupported
    }
}

fn bind_consumption_entries(
    entries: &[Value],
    prefix: &str,
    fields: &BTreeMap<String, Value>,
    template: Option<&Node>,
    vars: &Variables,
    bindings: &mut BTreeMap<String, String>,
    seen: &mut BTreeSet<String>,
    unsupported: &mut BTreeSet<String>,
) {
    let mut ordered: Vec<&Value> = entries.iter().collect();
    // A uniform corner radius fills every corner; a later per-corner entry replaces one.
    ordered.sort_by_key(|entry| u8::from(str_of(entry, "variableField") != Some("CORNER_RADIUS")));
    for entry in ordered {
        let field = super::document::consumption_field_name(entry);
        if field.is_empty() || field == "MISSING" {
            if let Some(node_field) = entry.get("nodeField") {
                unsupported.insert(format!("{prefix}.nodeField.{node_field}"));
            }
            continue;
        }
        let Consumption::Paths(paths) = consumption_paths(field, template, fields) else {
            unsupported.insert(format!("{prefix}.{field}"));
            continue;
        };
        if paths.is_empty() {
            unsupported.insert(format!("{prefix}.{field}"));
            continue;
        }
        if super::document::component_property_reference(entry) {
            continue;
        }
        let allow_stringify = paths.iter().all(|path| path == "text");
        let Some(target) = entry
            .get("variableData")
            .map(|data| super::document::unwrap_consumption_data(data, allow_stringify))
            .and_then(|data| data.get("value"))
            .and_then(|value| alias_target(value, vars))
        else {
            unsupported.insert(format!("{prefix}.{field}"));
            continue;
        };
        if paths.iter().any(|path| {
            !crate::design_system::binding_accepts(
                path,
                vars.kind_by_id
                    .get(&target)
                    .map(String::as_str)
                    .unwrap_or(""),
            )
        }) {
            unsupported.insert(format!("{prefix}.{field}"));
            continue;
        }
        let replace = field.starts_with("RECTANGLE_") && field.ends_with("CORNER_RADIUS");
        for path in paths {
            if seen.contains(&path) && !replace {
                continue;
            }
            seen.insert(path.clone());
            bindings.insert(path, target.clone());
        }
    }
}

fn variables_from(records: &BTreeMap<String, Value>) -> Variables {
    let mut out = Variables {
        id_by_key: BTreeMap::new(),
        kind_by_id: BTreeMap::new(),
        collection_by_set: BTreeMap::new(),
        collection_modes: BTreeMap::new(),
        mode_name: BTreeMap::new(),
    };
    for (id, record) in records {
        match str_of(record, "type") {
            Some("VARIABLE_SET") => {
                let parsed = super::fig_collection_modes(record);
                let collection = str_of(record, "key")
                    .filter(|key| !key.is_empty())
                    .unwrap_or(id)
                    .to_string();
                out.mode_name.extend(parsed.mode_names);
                out.collection_by_set.insert(id.clone(), collection.clone());
                if let Some(key) = str_of(record, "key").filter(|key| !key.is_empty()) {
                    out.collection_by_set
                        .insert(key.to_string(), collection.clone());
                }
                out.collection_modes.insert(collection, parsed.names);
            }
            Some("VARIABLE") => {
                let kind = super::document::fig_variable_kind(
                    str_of(record, "variableResolvedType").unwrap_or(""),
                );
                out.kind_by_id.insert(id.clone(), kind.into());
                out.id_by_key.insert(id.clone(), id.clone());
                if let Some(key) = str_of(record, "key").filter(|key| !key.is_empty()) {
                    out.id_by_key.insert(key.to_string(), id.clone());
                }
            }
            _ => {}
        }
    }
    out
}

fn alias_target(value: &Value, vars: &Variables) -> Option<String> {
    let alias = value.get("alias").or_else(|| value.get("variableAlias"))?;
    if let Some(key) = alias
        .get("assetRef")
        .and_then(|reference| str_of(reference, "key"))
        .filter(|key| !key.is_empty())
    {
        if let Some(id) = vars.id_by_key.get(key) {
            return Some(id.clone());
        }
    }
    let id = reference_guid(alias);
    (id != "fig-0-0" && vars.kind_by_id.contains_key(&id)).then_some(id)
}

fn detached_style(id: &str) -> bool {
    matches!(
        id,
        "fig-0-0" | "0:0" | "fig-4294967295-4294967295" | "4294967295:4294967295"
    )
}

fn style_field(key: &str) -> Option<&'static str> {
    Some(match key {
        "styleIdForFill" => "fills",
        "styleIdForStrokeFill" => "strokes",
        "styleIdForEffect" => "effects",
        "styleIdForText" => "textStyle",
        _ => return None,
    })
}

fn style_matches(doc: &Document, id: &str, field: &str) -> bool {
    let Some(style) = doc
        .design_system
        .as_ref()
        .and_then(|system| system.styles.get(id))
    else {
        return false;
    };
    match field {
        "fills" => style.kind == "paint" && style.strokes.is_empty(),
        "strokes" => style.kind == "paint",
        "effects" => style.kind == "effect",
        "textStyle" => style.kind == "text",
        _ => false,
    }
}

fn target_id(path: &str, component_id: &str) -> String {
    if path == "$root" {
        component_id.to_string()
    } else {
        path.rsplit('/').next().unwrap_or(path).to_string()
    }
}

/// `symbolOverrides.guidPath` addresses `overrideKey`, which is not the node
/// guid. Each component maps those keys, and the node's own id, onto the
/// layer that actually exists. Ambiguous keys are omitted so a collision
/// cannot attach a layout to the wrong layer or reject the file.
struct OverrideTargets {
    by_component: HashMap<String, HashMap<String, String>>,
    own_keys: HashMap<String, String>,
}

impl OverrideTargets {
    fn build(
        doc: &Document,
        records: &BTreeMap<String, Value>,
        symbol_descendants: &HashMap<String, Vec<String>>,
    ) -> Self {
        let mut by_component = HashMap::with_capacity(symbol_descendants.len());
        let mut own_keys = HashMap::with_capacity(symbol_descendants.len());
        for (symbol, record) in records {
            if str_of(record, "type") != Some("SYMBOL") || !doc.nodes.contains_key(symbol) {
                continue;
            }
            if let Some(key) = record.get("overrideKey") {
                own_keys.insert(symbol.clone(), guid_string(key));
            }
            let children_owned;
            let children: &[String] = if let Some(cached) = symbol_descendants.get(symbol) {
                cached.as_slice()
            } else {
                let Ok(computed) = descendants(doc, symbol) else {
                    continue;
                };
                children_owned = computed;
                children_owned.as_slice()
            };
            let mut addresses: HashMap<String, String> = HashMap::with_capacity(children.len() * 2);
            let mut blocked: HashSet<String> = HashSet::new();
            let mut claim = |key: String, id: &str| {
                if key.is_empty() || key == "fig-0-0" || blocked.contains(&key) {
                    return;
                }
                match addresses.get(&key) {
                    Some(existing) if existing != id => {
                        addresses.remove(&key);
                        blocked.insert(key);
                    }
                    Some(_) => {}
                    None => {
                        addresses.insert(key, id.to_string());
                    }
                }
            };
            for child in children {
                claim(child.clone(), child);
                let Some(source) = records.get(child) else {
                    continue;
                };
                if let Some(key) = source.get("overrideKey") {
                    claim(guid_string(key), child);
                }
            }
            by_component.insert(symbol.clone(), addresses);
        }
        Self {
            by_component,
            own_keys,
        }
    }

    /// Rewrite a guid path to the node-id path instance expansion looks up,
    /// consulting `swapped_by_path` whenever a nested instance was swapped to
    /// a different main component via `overriddenSymbolID` or `instance-swap`.
    fn resolve(
        &self,
        doc: &Document,
        records: &BTreeMap<String, Value>,
        component_id: &str,
        path: &str,
        swapped_by_path: &BTreeMap<String, String>,
    ) -> Option<String> {
        if path == "$root" {
            return Some("$root".into());
        }
        let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
        if parts.is_empty() {
            return Some("$root".into());
        }
        let mut component = component_id.to_string();
        let mut ids = Vec::with_capacity(parts.len());
        for (index, part) in parts.iter().enumerate() {
            let own_key = self.own_keys.get(&component).map(String::as_str);
            // A path segment that names the component itself targets that
            // instance root, not a missing child.
            if *part == component || own_key == Some(*part) {
                if index + 1 == parts.len() {
                    return Some(if ids.is_empty() {
                        "$root".into()
                    } else {
                        ids.join("/")
                    });
                }
                continue;
            }
            let id = self.by_component.get(&component)?.get(*part)?.clone();
            ids.push(id.clone());
            if index + 1 != parts.len() {
                let prefix_path = ids.join("/");
                let next = swapped_by_path
                    .get(&prefix_path)
                    .cloned()
                    .or_else(|| {
                        records
                            .get(&id)
                            .and_then(|record| record.get("symbolData"))
                            .and_then(|data| data.get("symbolID"))
                            .map(guid_string)
                    })
                    .filter(|next| {
                        doc.nodes
                            .get(next)
                            .is_some_and(|node| node.component.is_some())
                    })?;
                component = next;
            }
        }
        Some(ids.join("/"))
    }
}

fn positive_axis(value: &Value) -> Option<f64> {
    finite_in(value, f64::MIN_POSITIVE, 1e7).filter(|v| *v > 0.)
}

fn dash_pattern(value: &Value) -> Option<String> {
    let items = value.as_array()?;
    let mut parts = Vec::new();
    for item in items {
        let number = item
            .as_f64()
            .filter(|v| v.is_finite() && *v >= 0. && *v <= 1e7)?;
        parts.push(format!("{number}"));
    }
    Some(parts.join(" "))
}

fn stroke_align(value: Option<&str>) -> Option<&'static str> {
    Some(match value.unwrap_or("CENTER") {
        "INSIDE" => "inside",
        "OUTSIDE" => "outside",
        "CENTER" => "center",
        _ => return None,
    })
}

fn stroke_join(value: Option<&str>) -> Option<&'static str> {
    Some(match value.unwrap_or("MITER") {
        "ROUND" => "round",
        "BEVEL" => "bevel",
        "MITER" => "miter",
        _ => return None,
    })
}

fn uniform_border(
    ov: &Value,
    base: f64,
    supports_individual: bool,
    unsupported: &mut BTreeSet<String>,
) -> f64 {
    if bool_of(ov, "borderStrokeWeightsIndependent") != Some(true) {
        return base;
    }
    let borders = BORDER_WEIGHT_KEYS
        .map(|(key, _)| ov.get(key).and_then(|value| finite_in(value, 0., 10000.)));
    if let Some(first) = borders[0] {
        if borders
            .iter()
            .all(|value| value.is_some_and(|item| (item - first).abs() < 1e-9))
        {
            return first;
        }
    }
    if !supports_individual {
        unsupported.insert("borderStrokeWeightsIndependent".into());
    }
    base
}

fn apply_stroke_attrs(
    stroke: &mut Stroke,
    ov: &Value,
    supports_individual: bool,
    unsupported: &mut BTreeSet<String>,
) {
    if let Some(weight) = ov.get("strokeWeight") {
        match finite_in(weight, 0., 10000.) {
            Some(weight) => {
                stroke.width = uniform_border(ov, weight, supports_individual, unsupported)
            }
            None => {
                unsupported.insert("strokeWeight".into());
            }
        }
    } else if ov.get("borderStrokeWeightsIndependent").is_some() {
        stroke.width = uniform_border(ov, stroke.width, supports_individual, unsupported);
    }
    if ov.get("strokeAlign").is_some() {
        match stroke_align(str_of(ov, "strokeAlign")) {
            Some(align) => stroke.align = align.into(),
            None => {
                unsupported.insert("strokeAlign".into());
            }
        }
    }
    if ov.get("strokeJoin").is_some() {
        match stroke_join(str_of(ov, "strokeJoin")) {
            Some(join) => stroke.join = join.into(),
            None => {
                unsupported.insert("strokeJoin".into());
            }
        }
    }
    if ov.get("strokeCap").is_some() {
        let cap = FigImporter::stroke_cap(str_of(ov, "strokeCap"));
        if let Some(name) = cap.2 {
            unsupported.insert(format!("strokeCap={name}"));
        } else {
            stroke.cap = cap.0.into();
            stroke.end_marker = cap.1;
        }
    }
    if let Some(pattern) = ov.get("dashPattern") {
        match dash_pattern(pattern) {
            Some(dash) => stroke.dash = dash,
            None => {
                unsupported.insert("dashPattern".into());
            }
        }
    }
    if let Some(value) = ov.get("miterLimit") {
        match authored_miter_limit(Some(value)) {
            Ok(limit) => stroke.miter_limit = limit,
            Err(note) => {
                unsupported.insert(note);
            }
        }
    }
}

fn strokes_from_paints(
    importer: &FigImporter<'_>,
    ov: &Value,
    supports_individual: bool,
    unsupported: &mut BTreeSet<String>,
) -> Vec<Stroke> {
    let weight = ov
        .get("strokeWeight")
        .and_then(|value| finite_in(value, 0., 10000.))
        .unwrap_or(1.);
    if ov.get("strokeWeight").is_some() && finite_in(&ov["strokeWeight"], 0., 10000.).is_none() {
        unsupported.insert("strokeWeight".into());
    }
    let weight = uniform_border(ov, weight, supports_individual, unsupported);
    let align = match stroke_align(str_of(ov, "strokeAlign")) {
        Some(align) => align,
        None => {
            unsupported.insert("strokeAlign".into());
            "center"
        }
    };
    let join = match stroke_join(str_of(ov, "strokeJoin")) {
        Some(join) => join,
        None => {
            unsupported.insert("strokeJoin".into());
            "miter"
        }
    };
    let cap = FigImporter::stroke_cap(str_of(ov, "strokeCap"));
    if let Some(name) = &cap.2 {
        unsupported.insert(format!("strokeCap={name}"));
    }
    let dash = ov
        .get("dashPattern")
        .and_then(dash_pattern)
        .unwrap_or_default();
    if ov.get("dashPattern").is_some() && dash_pattern(&ov["dashPattern"]).is_none() {
        unsupported.insert("dashPattern".into());
    }
    let dash_offset = match ov.get("dashOffset") {
        None => 0.,
        Some(value) => match value.as_f64() {
            Some(offset) if offset.is_finite() && offset.abs() <= 1e7 => offset,
            _ => {
                unsupported.insert("dashOffset".into());
                0.
            }
        },
    };
    let miter_limit = match authored_miter_limit(ov.get("miterLimit")) {
        Ok(limit) => limit,
        Err(note) => {
            unsupported.insert(note);
            4.
        }
    };
    let mut notes = Vec::new();
    let mut strokes = Vec::new();
    if let Some(entries) = ov
        .get("strokeData")
        .and_then(|sd| sd.get("strokes"))
        .and_then(Value::as_array)
        .filter(|entries| !entries.is_empty())
    {
        for entry in entries {
            if bool_of(entry, "isDeleted") == Some(true) {
                continue;
            }
            let entry_weight = entry
                .get("strokeWeight")
                .and_then(|v| finite_in(v, 0., 10000.))
                .unwrap_or(weight);
            let entry_align =
                stroke_align(str_of(entry, "strokeAlign").or_else(|| str_of(ov, "strokeAlign")))
                    .unwrap_or(align);
            let entry_join =
                stroke_join(str_of(entry, "strokeJoin").or_else(|| str_of(ov, "strokeJoin")))
                    .unwrap_or(join);
            let entry_cap = FigImporter::stroke_cap(
                str_of(entry, "strokeCap").or_else(|| str_of(ov, "strokeCap")),
            );
            let entry_dash = entry
                .get("dashPattern")
                .and_then(dash_pattern)
                .unwrap_or_else(|| dash.clone());
            let entry_offset = entry
                .get("dashOffset")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && v.abs() <= 1e7)
                .unwrap_or(dash_offset);
            let entry_miter =
                authored_miter_limit(entry.get("miterLimit").or_else(|| ov.get("miterLimit")))
                    .unwrap_or(miter_limit);
            for paint in entry
                .get("strokePaint")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                if let Some(paint) = importer.paint(paint, &mut notes) {
                    strokes.push(Stroke {
                        side_weights: None,
                        start_marker: Marker::None,
                        end_marker: entry_cap.1,
                        id: String::new(),
                        paint,
                        width: entry_weight,
                        align: entry_align.into(),
                        cap: entry_cap.0.into(),
                        join: entry_join.into(),
                        miter_limit: entry_miter,
                        dash: entry_dash.clone(),
                        dash_offset: entry_offset,
                        center_dashes: false,
                        visible: true,
                        width_profile: Vec::new(),
                    });
                }
            }
        }
    } else {
        for paint in ov
            .get("strokePaints")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if let Some(paint) = importer.paint(paint, &mut notes) {
                strokes.push(Stroke {
                    side_weights: None,
                    start_marker: Marker::None,
                    end_marker: cap.1,
                    id: String::new(),
                    paint,
                    width: weight,
                    align: align.into(),
                    cap: cap.0.into(),
                    join: join.into(),
                    miter_limit,
                    dash: dash.clone(),
                    dash_offset,
                    center_dashes: false,
                    visible: true,
                    width_profile: Vec::new(),
                });
            }
        }
    }
    for note in notes {
        unsupported.insert(format!("strokePaints:{note}"));
    }
    strokes
}

fn store_strokes(
    fields: &mut BTreeMap<String, Value>,
    strokes: Vec<Stroke>,
    unsupported: &mut BTreeSet<String>,
) {
    if strokes
        .iter()
        .any(|stroke| crate::stroke::validate(stroke).is_err())
    {
        unsupported.insert("strokes".into());
        return;
    }
    if let Ok(value) = serde_json::to_value(strokes) {
        fields.insert("strokes".into(), value);
    }
}

fn apply_border_weights(
    fields: &mut BTreeMap<String, Value>,
    ov: &Value,
    template: Option<&Node>,
    unsupported: &mut BTreeSet<String>,
) {
    let has_indep = ov.get("borderStrokeWeightsIndependent").is_some();
    let has_side = BORDER_WEIGHT_KEYS
        .iter()
        .any(|(key, _)| ov.get(*key).is_some());
    if !has_indep && !has_side {
        return;
    }
    if has_indep
        && ov
            .get("borderStrokeWeightsIndependent")
            .and_then(Value::as_bool)
            .is_none()
    {
        unsupported.insert("borderStrokeWeightsIndependent".into());
        return;
    }
    let Some(template) = template else {
        return;
    };
    if !crate::individual_stroke::supports_node(template)
        || stroke_count(Some(template), fields) == 0
    {
        if has_side && !has_indep {
            unsupported.insert("borderStrokeWeightsIndependent".into());
        }
        return;
    }
    if bool_of(ov, "borderStrokeWeightsIndependent") == Some(false) {
        if template.stroke_weights.is_some() {
            fields.insert("strokeWeights".into(), Value::Null);
        }
        return;
    }
    if bool_of(ov, "borderStrokeWeightsIndependent") != Some(true)
        && template.stroke_weights.is_none()
    {
        for (key, _) in BORDER_WEIGHT_KEYS {
            if ov.get(key).is_some() {
                unsupported.insert(key.into());
            }
        }
        return;
    }
    let explicit_base = ov
        .get("strokeWeight")
        .and_then(|value| finite_in(value, 0., 10000.));
    let fallback_w = explicit_base
        .or_else(|| {
            fields
                .get("strokes")
                .and_then(Value::as_array)
                .and_then(|s| s.first())
                .and_then(|s| s.get("width"))
                .and_then(Value::as_f64)
        })
        .or_else(|| template.strokes.first().map(|s| s.width))
        .unwrap_or(1.);
    let mut borders = if explicit_base.is_some() {
        [fallback_w; 4]
    } else if let Some(existing) = template.stroke_weights.as_deref() {
        *existing
    } else {
        [fallback_w; 4]
    };
    for (key, index) in BORDER_WEIGHT_KEYS {
        if let Some(value) = ov.get(key) {
            match finite_in(value, 0., 10000.) {
                Some(weight) => borders[index] = weight,
                None => {
                    unsupported.insert(key.into());
                }
            }
        }
    }
    if borders.iter().all(|v| (v - borders[0]).abs() < 1e-9) {
        if let Some(strokes) = fields.get_mut("strokes").and_then(Value::as_array_mut) {
            for stroke in strokes {
                if let Some(obj) = stroke.as_object_mut() {
                    obj.insert("width".into(), json!(borders[0]));
                }
            }
        }
        if template.stroke_weights.is_some() {
            fields.insert("strokeWeights".into(), Value::Null);
        }
    } else {
        fields.insert("strokeWeights".into(), json!(borders));
        if ov.get("strokePaints").is_none()
            && ov.get("strokeWeight").is_none()
            && ov.get("strokeAlign").is_none()
            && ov.get("strokeJoin").is_none()
            && ov.get("strokeCap").is_none()
            && ov.get("dashPattern").is_none()
            && ov.get("miterLimit").is_none()
        {
            fields.remove("strokes");
        }
    }
}

fn apply_corners(
    fields: &mut BTreeMap<String, Value>,
    ov: &Value,
    template: Option<&Node>,
    unsupported: &mut BTreeSet<String>,
) {
    let kind = template.map(|node| node.kind.as_str()).unwrap_or("");
    let ellipse_arc = kind == "ellipse"
        && (template.is_some_and(|node| node.arc.is_some()) || fields.contains_key("arc"));
    let scalar = matches!(kind, "polygon" | "star") || ellipse_arc;
    if let Some(radius) = ov.get("cornerRadius") {
        match finite_in(radius, 0., 1e7) {
            Some(radius) if scalar => {
                fields.insert("cornerRadius".into(), json!(radius));
            }
            Some(_) if !scalar => {}
            _ => {
                unsupported.insert("cornerRadius".into());
            }
        }
    }
    if let Some(smoothing) = ov.get("cornerSmoothing") {
        match finite_in(smoothing, 0., 1.) {
            Some(smoothing) => {
                fields.insert("smoothing".into(), json!(smoothing));
            }
            None => {
                unsupported.insert("cornerSmoothing".into());
            }
        }
    }
    if scalar {
        if CORNER_KEYS.iter().any(|(key, _)| ov.get(*key).is_some()) {
            unsupported.insert("rectangleCornerRadii".into());
        }
        return;
    }
    let mut radii = template.map(|node| node.radii).unwrap_or([0.; 4]);
    let mut touched = false;
    if let Some(radius) = ov
        .get("cornerRadius")
        .and_then(|value| finite_in(value, 0., 1e7))
    {
        radii = [radius; 4];
        touched = true;
    }
    for (key, index) in CORNER_KEYS {
        if let Some(value) = ov.get(*key) {
            match finite_in(value, 0., 1e7) {
                Some(radius) => {
                    radii[*index] = radius;
                    touched = true;
                }
                None => {
                    unsupported.insert((*key).into());
                }
            }
        }
    }
    if touched {
        fields.insert("radii".into(), json!(radii));
    }
}

fn apply_size(
    fields: &mut BTreeMap<String, Value>,
    ov: &Value,
    unsupported: &mut BTreeSet<String>,
) {
    let Some(size) = ov.get("size") else { return };
    let mut axis = |key: &str| {
        if size.get(key).is_none() {
            return;
        }
        match size.get(key).and_then(positive_axis) {
            Some(value) => {
                fields.insert(key_name(key), json!(value));
            }
            None => {
                unsupported.insert(format!("size.{key}"));
            }
        }
    };
    axis("x");
    axis("y");
}

fn key_name(axis: &str) -> String {
    if axis == "x" { "width" } else { "height" }.into()
}

fn apply_layout(
    fields: &mut BTreeMap<String, Value>,
    ov: &Value,
    template: Option<&Node>,
    record: Option<&Value>,
    records: &BTreeMap<String, Value>,
    importer: &FigImporter<'_>,
    unsupported: &mut BTreeSet<String>,
) {
    let present: Vec<&str> = LAYOUT_KEYS
        .iter()
        .copied()
        .filter(|key| ov.get(*key).is_some())
        .collect();
    if present.is_empty() && ov.get("stackReverseZIndex").is_none() {
        return;
    }
    if bool_of(ov, "stackReverseZIndex") == Some(true) {
        unsupported.insert("stackReverseZIndex".into());
    }
    let (Some(template), Some(source)) = (template, record) else {
        for key in present {
            unsupported.insert(key.into());
        }
        return;
    };
    let mut merged = source.clone();
    if let Some(object) = merged.as_object_mut() {
        for key in &present {
            if let Some(value) = ov.get(*key) {
                object.insert((*key).to_string(), value.clone());
            }
        }
        // A `$root` override is laid out by the instance's parent, which the
        // record carries explicitly; the template's own parent is unrelated.
        if let Some(parent_index) = ov.get("parentIndex") {
            object.insert("parentIndex".into(), parent_index.clone());
        }
    }
    let parent = merged
        .get("parentIndex")
        .and_then(|parent| parent.get("guid"))
        .map(guid_string)
        .and_then(|id| records.get(&id));
    let mut scratch = template.clone();
    let mut notes = Vec::new();
    if importer
        .import_layout(&mut scratch, &merged, parent, &mut notes)
        .is_err()
    {
        for key in present {
            unsupported.insert(key.into());
        }
        return;
    }
    if scratch.layout != template.layout {
        if let Ok(value) = serde_json::to_value(scratch.layout) {
            fields.insert("layout".into(), value);
        }
    }
    if scratch.sizing != template.sizing {
        if let Ok(value) = crate::layout::override_sizing_value(scratch.sizing.as_ref()) {
            fields.insert("sizing".into(), value);
        }
    }
    if scratch.constraints != template.constraints {
        if let Ok(value) = serde_json::to_value(scratch.constraints) {
            fields.insert("constraints".into(), value);
        }
    }
}

fn set_feature(features: &mut Vec<String>, tag: &str, enabled: bool) {
    let disabled = format!("-{tag}");
    features.retain(|feature| feature != tag && feature != &disabled);
    features.push(if enabled { tag.into() } else { disabled });
}

fn clear_features(features: &mut Vec<String>, tags: &[&str]) {
    features.retain(|feature| {
        !tags
            .iter()
            .any(|tag| feature == *tag || feature == &format!("-{tag}"))
    });
}

fn set_choice(features: &mut Vec<String>, tags: &[&str], selected: Option<&str>) {
    clear_features(features, tags);
    if let Some(tag) = selected {
        set_feature(features, tag, true);
    }
}

fn axis_tag(variation: &Value) -> Option<String> {
    variation
        .get("axisTag")
        .and_then(Value::as_u64)
        .map(|bits| String::from_utf8_lossy(&(bits as u32).to_be_bytes()).into_owned())
        .or_else(|| {
            variation
                .get("axisName")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .filter(|tag| tag.len() == 4 && tag.chars().all(|c| c.is_ascii_alphanumeric()))
}

fn apply_open_type(
    style: &mut crate::font::TextStyle,
    ov: &Value,
    unsupported: &mut BTreeSet<String>,
) -> bool {
    let mut changed = false;
    let flag = |features: &mut Vec<String>,
                key: &str,
                tags: &[&str],
                unsupported: &mut BTreeSet<String>| {
        let Some(value) = ov.get(key) else { return };
        match value.as_bool() {
            Some(enabled) => {
                for tag in tags {
                    set_feature(features, tag, enabled);
                }
            }
            None => {
                unsupported.insert(key.into());
            }
        }
    };
    flag(
        &mut style.features,
        "fontVariantCommonLigatures",
        &["liga", "clig"],
        unsupported,
    );
    flag(
        &mut style.features,
        "fontVariantContextualLigatures",
        &["calt"],
        unsupported,
    );
    flag(
        &mut style.features,
        "fontVariantDiscretionaryLigatures",
        &["dlig"],
        unsupported,
    );
    flag(
        &mut style.features,
        "fontVariantHistoricalLigatures",
        &["hlig"],
        unsupported,
    );
    flag(
        &mut style.features,
        "fontVariantOrdinal",
        &["ordn"],
        unsupported,
    );
    flag(
        &mut style.features,
        "fontVariantSlashedZero",
        &["zero"],
        unsupported,
    );
    if ov
        .get("fontVariantCommonLigatures")
        .and_then(Value::as_bool)
        .is_some()
        || ov
            .get("fontVariantContextualLigatures")
            .and_then(Value::as_bool)
            .is_some()
        || ov
            .get("fontVariantDiscretionaryLigatures")
            .and_then(Value::as_bool)
            .is_some()
        || ov
            .get("fontVariantHistoricalLigatures")
            .and_then(Value::as_bool)
            .is_some()
        || ov
            .get("fontVariantOrdinal")
            .and_then(Value::as_bool)
            .is_some()
        || ov
            .get("fontVariantSlashedZero")
            .and_then(Value::as_bool)
            .is_some()
    {
        changed = true;
    }
    if let Some(value) = ov.get("fontVariantNumericFigure") {
        match value.as_str() {
            Some("NORMAL") => set_choice(&mut style.features, &["lnum", "onum"], None),
            Some("LINING") => set_choice(&mut style.features, &["lnum", "onum"], Some("lnum")),
            Some("OLDSTYLE") => set_choice(&mut style.features, &["lnum", "onum"], Some("onum")),
            _ => {
                unsupported.insert("fontVariantNumericFigure".into());
            }
        }
        if value
            .as_str()
            .is_some_and(|name| matches!(name, "NORMAL" | "LINING" | "OLDSTYLE"))
        {
            changed = true;
        }
    }
    if let Some(value) = ov.get("fontVariantNumericSpacing") {
        match value.as_str() {
            Some("NORMAL") => set_choice(&mut style.features, &["pnum", "tnum"], None),
            Some("PROPORTIONAL") => {
                set_choice(&mut style.features, &["pnum", "tnum"], Some("pnum"))
            }
            Some("TABULAR") => set_choice(&mut style.features, &["pnum", "tnum"], Some("tnum")),
            _ => {
                unsupported.insert("fontVariantNumericSpacing".into());
            }
        }
        if value
            .as_str()
            .is_some_and(|name| matches!(name, "NORMAL" | "PROPORTIONAL" | "TABULAR"))
        {
            changed = true;
        }
    }
    if let Some(value) = ov.get("fontVariantNumericFraction") {
        match value.as_str() {
            Some("NORMAL") => set_choice(&mut style.features, &["frac", "afrc"], None),
            Some("DIAGONAL") => set_choice(&mut style.features, &["frac", "afrc"], Some("frac")),
            Some("STACKED") => set_choice(&mut style.features, &["frac", "afrc"], Some("afrc")),
            _ => {
                unsupported.insert("fontVariantNumericFraction".into());
            }
        }
        if value
            .as_str()
            .is_some_and(|name| matches!(name, "NORMAL" | "DIAGONAL" | "STACKED"))
        {
            changed = true;
        }
    }
    if let Some(value) = ov.get("fontVariantCaps") {
        let caps = ["smcp", "c2sc", "pcap", "c2pc", "unic", "titl"];
        match value.as_str() {
            Some("NORMAL") => clear_features(&mut style.features, &caps),
            Some("SMALL") => {
                clear_features(&mut style.features, &caps);
                set_feature(&mut style.features, "smcp", true);
            }
            Some("ALL_SMALL") => {
                clear_features(&mut style.features, &caps);
                set_feature(&mut style.features, "smcp", true);
                set_feature(&mut style.features, "c2sc", true);
            }
            Some("PETITE") => {
                clear_features(&mut style.features, &caps);
                set_feature(&mut style.features, "pcap", true);
            }
            Some("ALL_PETITE") => {
                clear_features(&mut style.features, &caps);
                set_feature(&mut style.features, "pcap", true);
                set_feature(&mut style.features, "c2pc", true);
            }
            Some("UNICASE") => {
                clear_features(&mut style.features, &caps);
                set_feature(&mut style.features, "unic", true);
            }
            Some("TITLING") => {
                clear_features(&mut style.features, &caps);
                set_feature(&mut style.features, "titl", true);
            }
            _ => {
                unsupported.insert("fontVariantCaps".into());
            }
        }
        if value.as_str().is_some_and(|name| {
            matches!(
                name,
                "NORMAL" | "SMALL" | "ALL_SMALL" | "PETITE" | "ALL_PETITE" | "UNICASE" | "TITLING"
            )
        }) {
            changed = true;
        }
    }
    if let Some(value) = ov.get("fontVariantPosition") {
        match value.as_str() {
            Some("NORMAL") => clear_features(&mut style.features, &["subs", "sups"]),
            Some("SUB") => set_choice(&mut style.features, &["subs", "sups"], Some("subs")),
            Some("SUPER") => set_choice(&mut style.features, &["subs", "sups"], Some("sups")),
            _ => {
                unsupported.insert("fontVariantPosition".into());
            }
        }
        if value
            .as_str()
            .is_some_and(|name| matches!(name, "NORMAL" | "SUB" | "SUPER"))
        {
            changed = true;
        }
    }
    for (key, enabled) in [
        ("toggledOnOTFeatures", true),
        ("toggledOffOTFeatures", false),
    ] {
        let Some(tags) = ov.get(key) else { continue };
        let Some(tags) = tags.as_array() else {
            unsupported.insert(key.into());
            continue;
        };
        let mut applied = false;
        for tag in tags {
            let Some(tag) = tag.as_str() else {
                unsupported.insert(key.into());
                continue;
            };
            let tag = tag.to_ascii_lowercase();
            if tag.len() == 4 && tag.chars().all(|c| c.is_ascii_alphanumeric()) {
                set_feature(&mut style.features, &tag, enabled);
                applied = true;
            } else {
                unsupported.insert(key.into());
            }
        }
        changed |= applied;
    }
    if let Some(variations) = ov.get("fontVariations") {
        let Some(variations) = variations.as_array() else {
            unsupported.insert("fontVariations".into());
            return changed;
        };
        for variation in variations {
            let Some(value) = variation.get("value").and_then(Value::as_f64) else {
                unsupported.insert("fontVariations".into());
                continue;
            };
            let Some(tag) = axis_tag(variation) else {
                unsupported.insert("fontVariations".into());
                continue;
            };
            if tag.eq_ignore_ascii_case("wght") {
                if (1. ..=1000.).contains(&value) {
                    style.weight = value as f32;
                    changed = true;
                } else {
                    unsupported.insert("fontVariations".into());
                }
                continue;
            }
            if value.is_finite() && value.abs() <= 10_000. {
                style.variations.retain(|axis| axis.tag != tag);
                style
                    .variations
                    .push(crate::font::TextVariation { tag, value });
                changed = true;
            } else {
                unsupported.insert("fontVariations".into());
            }
        }
    }
    changed
}

fn apply_text(
    fields: &mut BTreeMap<String, Value>,
    ov: &Value,
    template: Option<&Node>,
    importer: &FigImporter<'_>,
    unsupported: &mut BTreeSet<String>,
) {
    let touches = TEXT_KEYS.iter().any(|key| ov.get(*key).is_some())
        || ov.get("textData").is_some()
        || ov.get("textTracking").is_some();
    if !touches {
        return;
    }
    let font_size = fields
        .get("fontSize")
        .and_then(Value::as_f64)
        .or_else(|| template.map(|node| node.font_size))
        .unwrap_or(16.)
        .max(1.);
    if let Some(text_data) = ov.get("textData") {
        if let Some(characters) = text_data.get("characters").and_then(Value::as_str) {
            fields.insert("text".into(), Value::String(characters.to_string()));
        } else if text_data.get("characters").is_some() {
            unsupported.insert("textData.characters".into());
        }
        if let Some(object) = text_data.as_object() {
            for key in DERIVED_TEXT_KEYS {
                // textData.lines is the authored list, not a derived outline.
                if *key == "lines" {
                    continue;
                }
                if object.contains_key(*key) {
                    unsupported.insert(format!("textData.{key}"));
                }
            }
        }
        if text_data.get("characterStyleIDs").is_some()
            || text_data.get("styleOverrideTable").is_some()
        {
            let characters = fields
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_else(|| template.map(|node| node.text.as_str()).unwrap_or(""));
            let mut notes = Vec::new();
            let runs = super::styled_text_runs(
                text_data,
                characters,
                importer.display_p3,
                font_size,
                str_of(ov, "textDecoration"),
                &mut notes,
                &mut super::weight::WeightSlots::default(),
            );
            for note in notes {
                unsupported.insert(note);
            }
            if !runs.is_empty() {
                if let Ok(value) = serde_json::to_value(&runs) {
                    fields.insert("textRuns".into(), value);
                }
            }
        }
    }
    let mut style = template
        .and_then(|node| node.text_style.clone())
        .map(|style| *style)
        .unwrap_or_default();
    let initial = style.clone();
    let mut changed = false;
    if ov.get("textAlignHorizontal").is_some() {
        match str_of(ov, "textAlignHorizontal") {
            Some("CENTER") => {
                style.align = "center".into();
                changed = true;
            }
            Some("RIGHT") => {
                style.align = "end".into();
                changed = true;
            }
            Some("JUSTIFIED") => {
                style.align = "justify".into();
                changed = true;
            }
            Some("LEFT") | None => {
                style.align = "start".into();
                changed = true;
            }
            Some(other) => {
                unsupported.insert(format!("textAlignHorizontal={other}"));
            }
        }
    }
    if ov.get("textAlignVertical").is_some() {
        match str_of(ov, "textAlignVertical") {
            None | Some("TOP") => {
                style.vertical_align = "top".into();
                changed = true;
            }
            Some("CENTER") => {
                style.vertical_align = "center".into();
                changed = true;
            }
            Some("BOTTOM") => {
                style.vertical_align = "bottom".into();
                changed = true;
            }
            Some(other) => {
                unsupported.insert(format!("textAlignVertical={other}"));
            }
        }
    }
    if ov.get("textAutoResize").is_some() {
        match str_of(ov, "textAutoResize") {
            Some("WIDTH_AND_HEIGHT") => {
                style.wrap = false;
                changed = true;
            }
            Some("HEIGHT" | "NONE" | "TRUNCATE") => {
                style.wrap = true;
                changed = true;
            }
            Some(other) => {
                unsupported.insert(format!("textAutoResize={other}"));
            }
            None => {
                unsupported.insert("textAutoResize".into());
            }
        }
    }
    if ov.get("textWrapStyle").is_some() {
        match str_of(ov, "textWrapStyle") {
            Some("AUTO") | None => {
                style.wrap_style.clear();
                changed = true;
            }
            Some(value @ ("BALANCE" | "PRETTY")) => {
                style.wrap_style = value.to_ascii_lowercase();
                changed = true;
            }
            Some(other) => {
                unsupported.insert(format!("textWrapStyle={other}"));
            }
        }
    }
    if ov.get("textTruncation").is_some() {
        match str_of(ov, "textTruncation") {
            Some("DISABLED") | None => {
                style.truncation.clear();
                style.max_lines = None;
                changed = true;
            }
            Some("ENDING") => {
                style.truncation = "ending".into();
                changed = true;
            }
            Some(other) => {
                unsupported.insert(format!("textTruncation={other}"));
            }
        }
    }
    if let Some(lines) = ov.get("maxLines").and_then(Value::as_i64) {
        if lines == 0 {
            style.max_lines = None;
            changed = true;
        } else if style.truncation == "ending" && (1..=10_000).contains(&lines) {
            style.max_lines = Some(lines as u32);
            changed = true;
        }
    }
    if let Some(value) = ov.get("lineHeight") {
        match super::line_height_multiplier(value, font_size).filter(|v| (0.1..=10.).contains(v)) {
            Some(multiplier) => {
                style.line_height = multiplier;
                style.line_height_pixels = if super::str_of(value, "units") == Some("PIXELS") {
                    value["value"]
                        .as_f64()
                        .filter(|value| (0.1..=40960.).contains(value))
                } else {
                    None
                };
                style.line_height_auto = false;
                style.line_box_baseline = "figma-pixel-leading".into();
                changed = true;
            }
            None => {
                unsupported.insert("lineHeight".into());
            }
        }
    }
    if let Some(value) = ov.get("letterSpacing") {
        match super::letter_spacing_px(value, font_size)
            .filter(|v| v.is_finite() && v.abs() <= 1000.)
        {
            Some(pixels) => {
                style.letter_spacing = pixels;
                changed = true;
            }
            None => {
                unsupported.insert("letterSpacing".into());
            }
        }
    } else if let Some(value) = ov.get("textTracking") {
        // Legacy FIG tracking is a raw pixel float. `letterSpacing` carries units
        // and wins when both are present.
        match value
            .as_f64()
            .filter(|pixels| pixels.is_finite() && pixels.abs() <= 1000.)
        {
            Some(pixels) => {
                style.letter_spacing = pixels;
                changed = true;
            }
            None => {
                unsupported.insert("textTracking".into());
            }
        }
    }
    if let Some(value) = ov.get("paragraphSpacing").and_then(Value::as_f64) {
        if value.is_finite() && (0. ..=10000.).contains(&value) {
            style.paragraph_spacing = value;
            changed = true;
        } else {
            unsupported.insert("paragraphSpacing".into());
        }
    }
    if let Some(value) = ov.get("paragraphIndent").and_then(Value::as_f64) {
        if value.is_finite() && value.abs() <= 10000. {
            style.paragraph_indent = value;
            changed = true;
        } else {
            unsupported.insert("paragraphIndent".into());
        }
    }
    if ov.get("textCase").is_some() {
        match super::text_case_of(str_of(ov, "textCase")) {
            Some(case) => {
                style.text_case = case;
                changed = true;
            }
            None => {
                unsupported.insert(format!(
                    "textCase={}",
                    str_of(ov, "textCase").unwrap_or_default()
                ));
            }
        }
    }
    if let Some(font) = ov.get("fontName") {
        match str_of(font, "style").and_then(super::style_weight) {
            Some(weight) => {
                style.weight = weight;
                changed = true;
            }
            None if str_of(font, "style").is_some() => {
                unsupported.insert("fontName.style".into());
            }
            None => {}
        }
        if let Some(family) = str_of(font, "family").filter(|family| !family.is_empty()) {
            unsupported.insert(format!("fontName.family={family}"));
        }
    }
    if ov.get("textDecoration").is_some() {
        let decoration = str_of(ov, "textDecoration").unwrap_or("");
        if matches!(decoration, "UNDERLINE" | "STRIKETHROUGH") {
            if !fields.contains_key("textRuns") {
                let characters = fields
                    .get("text")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| template.map(|node| node.text.clone()))
                    .unwrap_or_default();
                if !characters.is_empty() {
                    let underline = decoration == "UNDERLINE";
                    let run = crate::font::TextRun {
                        variations: None,
                        features: None,
                        paragraph: None,
                        text_case: None,
                        color: None,
                        underline,
                        italic: false,
                        strikethrough: !underline,
                        link: None,
                        start: 0,
                        end: characters.encode_utf16().count(),
                        font_id: None,
                        font_size: None,
                        weight: None,
                        letter_spacing: None,
                        line_height: None,
                    };
                    if let Ok(value) = serde_json::to_value(vec![run]) {
                        fields.insert("textRuns".into(), value);
                    }
                }
            }
        } else if !decoration.is_empty() && decoration != "NONE" {
            unsupported.insert(format!("textDecoration={decoration}"));
        }
    }
    let before_features = style.clone();
    if apply_open_type(&mut style, ov, unsupported) {
        changed = true;
    }
    if changed && style != before_features && style.validate().is_err() {
        style.features = before_features.features;
        style.variations = before_features.variations;
        style.weight = before_features.weight;
        for key in &TEXT_KEYS[10..] {
            if ov.get(*key).is_some() {
                unsupported.insert((*key).into());
            }
        }
    }
    let characters = fields
        .get("text")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| template.map(|node| node.text.clone()))
        .unwrap_or_default();
    let override_characters = ov
        .get("textData")
        .and_then(|data| data.get("characters"))
        .is_some();
    let mut runs: Vec<crate::font::TextRun> = if let Some(value) = fields.get("textRuns") {
        serde_json::from_value(value.clone()).unwrap_or_default()
    } else if override_characters {
        Vec::new()
    } else {
        template
            .map(|node| node.text_runs.to_vec())
            .unwrap_or_default()
    };
    let before_runs = runs.clone();
    let before_list = (style.list.clone(), style.list_level);
    let mut list_notes = Vec::new();
    let text_data = ov.get("textData").cloned().unwrap_or(Value::Null);
    super::apply_fig_text_lists(
        &mut style,
        &mut runs,
        &characters,
        &text_data,
        ov,
        &mut list_notes,
    );
    for note in list_notes {
        unsupported.insert(note);
    }
    if runs != before_runs
        && let Ok(value) = serde_json::to_value(&runs)
    {
        fields.insert("textRuns".into(), value);
    }
    if style.list != before_list.0 || style.list_level != before_list.1 {
        changed = true;
    }
    if changed && style != initial && style.validate().is_ok() {
        if let Ok(value) = serde_json::to_value(style) {
            fields.insert("textStyle".into(), value);
        }
    } else if changed && style.validate().is_err() {
        unsupported.insert("textStyle".into());
    }
}

fn apply_export(
    fields: &mut BTreeMap<String, Value>,
    ov: &Value,
    unsupported: &mut BTreeSet<String>,
) {
    let Some(source) = ov.get("exportSettings") else {
        return;
    };
    let (settings, incomplete) = super::properties::export_settings_scale_only(source);
    if incomplete {
        unsupported.insert("exportSettings".into());
    }
    if !settings.is_empty() || source.as_array().is_some_and(Vec::is_empty) {
        fields.insert("exportSettings".into(), json!(settings));
    }
}

fn apply_effects(
    fields: &mut BTreeMap<String, Value>,
    ov: &Value,
    importer: &FigImporter<'_>,
    unsupported: &mut BTreeSet<String>,
) {
    let Some(effects) = ov.get("effects") else {
        return;
    };
    let record = json!({
        "type": "RECTANGLE",
        "guid": {"sessionID": 0, "localID": 0},
        "effects": effects,
    });
    let mut notes = Vec::new();
    match importer.node(&record, &mut notes) {
        Ok(node) => {
            if let Ok(value) = serde_json::to_value(node.effects) {
                fields.insert("effects".into(), value);
            }
        }
        Err(_) => {
            unsupported.insert("effects".into());
        }
    }
    for note in notes {
        unsupported.insert(format!("effects:{note}"));
    }
}

fn apply_consumption(
    fields: &mut BTreeMap<String, Value>,
    ov: &Value,
    vars: &Variables,
    template: Option<&Node>,
    unsupported: &mut BTreeSet<String>,
) -> Map<String, Value> {
    let mut retained = Map::new();
    let mut bindings = BTreeMap::new();
    let mut seen = BTreeSet::new();
    for (key, prefix) in [
        ("variableConsumptionMap", "variableConsumptionMap"),
        ("parameterConsumptionMap", "parameterConsumptionMap"),
    ] {
        let Some(map) = ov.get(key) else { continue };
        let Some(entries) = map
            .get("entries")
            .and_then(Value::as_array)
            .filter(|entries| !entries.is_empty())
        else {
            continue;
        };
        retained.insert(key.into(), map.clone());
        bind_consumption_entries(
            entries,
            prefix,
            fields,
            template,
            vars,
            &mut bindings,
            &mut seen,
            unsupported,
        );
    }
    if !bindings.is_empty() {
        if let Ok(value) = serde_json::to_value(bindings) {
            fields.insert("bindings".into(), value);
        }
    }
    if let Some(map) = ov.get("variableModeBySetMap") {
        let entries = map.get("entries").and_then(Value::as_array);
        if entries.is_some_and(|entries| !entries.is_empty()) {
            let mut modes = template
                .map(|node| node.variable_modes.clone())
                .unwrap_or_default();
            let mut failed = false;
            for entry in entries.into_iter().flatten() {
                let set = entry.get("variableSetID").unwrap_or(&Value::Null);
                let collection = set
                    .get("assetRef")
                    .and_then(|reference| str_of(reference, "key"))
                    .and_then(|key| vars.collection_by_set.get(key))
                    .or_else(|| vars.collection_by_set.get(&reference_guid(set)));
                let name = entry
                    .get("variableModeID")
                    .map(reference_guid)
                    .and_then(|id| vars.mode_name.get(&id));
                match (collection, name) {
                    (Some(collection), Some(name))
                        if vars
                            .collection_modes
                            .get(collection)
                            .is_some_and(|modes| modes.iter().any(|mode| mode == name)) =>
                    {
                        modes.insert(collection.clone(), name.clone());
                    }
                    _ => failed = true,
                }
            }
            if failed {
                retained.insert("variableModeBySetMap".into(), map.clone());
                unsupported.insert("variableModeBySetMap".into());
            }
            let same = template.is_some_and(|node| node.variable_modes == modes);
            if !modes.is_empty() && !same {
                if let Ok(value) = serde_json::to_value(modes) {
                    fields.insert("variableModes".into(), value);
                }
            }
        }
    }
    retained
}

fn apply_styles(
    fields: &mut BTreeMap<String, Value>,
    ov: &Value,
    doc: &Document,
    template: Option<&Node>,
    unsupported: &mut BTreeSet<String>,
) {
    let mut refs = template
        .map(|node| node.style_refs.clone())
        .unwrap_or_default();
    let mut touched = false;
    for key in [
        "styleIdForFill",
        "styleIdForStrokeFill",
        "styleIdForEffect",
        "styleIdForText",
        "styleIdForGrid",
    ] {
        let Some(value) = ov.get(key) else { continue };
        if key == "styleIdForGrid" {
            unsupported.insert(key.into());
            continue;
        }
        let Some(field) = style_field(key) else {
            continue;
        };
        let id = guid_string(value.get("guid").unwrap_or(value));
        if detached_style(&id) {
            refs.remove(field);
            touched = true;
            continue;
        }
        if style_matches(doc, &id, field) {
            refs.insert(field.into(), id);
            touched = true;
        } else {
            unsupported.insert(format!("{key} unresolved"));
        }
    }
    if touched {
        fields.insert(
            "styleRefs".into(),
            serde_json::to_value(refs).unwrap_or(json!({})),
        );
    }
}

fn trim_override_fields(fields: &mut BTreeMap<String, Value>, unsupported: &mut BTreeSet<String>) {
    const KEEP: &[&str] = &[
        "propertyValues",
        "width",
        "height",
        "radii",
        "cornerRadius",
        "strokes",
        "strokeWeights",
        "fills",
        "effects",
        "opacity",
        "visible",
        "text",
        "fontSize",
        "textStyle",
        "textRuns",
        "layout",
        "sizing",
        "constraints",
        "styleRefs",
        "bindings",
        "variableModes",
        "name",
        "transform",
        "smoothing",
        "mask",
        "maskType",
        "clip",
        "booleanOperation",
        "swapComponent",
        "exportSettings",
        "locked",
        "points",
        "innerRadius",
        "arc",
    ];
    while fields.len() > 32 {
        let drop = KEEP
            .iter()
            .rev()
            .find(|key| fields.contains_key(**key))
            .map(|key| (*key).to_string())
            .or_else(|| fields.keys().next().cloned());
        let Some(drop) = drop else {
            break;
        };
        fields.remove(&drop);
        unsupported.insert(format!("override field budget:{drop}"));
    }
}

/// Figma 126 stores component property definitions on the parent
/// `COMPONENT_SET`. The importer historically read only `SYMBOL` records, so
/// set-authored boolean/text/instance-swap/slot properties disappeared. Each
/// variant resolves the definitions against its own subtree: a target that
/// only exists in another variant must not add an override path here.
#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn import_component_set_properties(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    notes: &mut Vec<String>,
) -> Result<(), Error> {
    let mut parent_of = HashMap::<String, String>::with_capacity(doc.nodes.len());
    for node in doc.nodes.values() {
        for child in &node.children {
            parent_of.insert(child.clone(), node.id.clone());
        }
    }
    import_component_set_properties_indexed(doc, records, &parent_of, &HashMap::new(), notes)
}

fn import_component_set_properties_indexed(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    parent_of: &HashMap<String, String>,
    symbol_descendants: &HashMap<String, Vec<String>>,
    notes: &mut Vec<String>,
) -> Result<(), Error> {
    let sets: Vec<String> = records
        .iter()
        .filter(|(id, record)| {
            (str_of(record, "type") == Some("COMPONENT_SET")
                || bool_of(record, "isStateGroup") == Some(true))
                && doc.nodes.contains_key(*id)
        })
        .map(|(id, _)| id.clone())
        .collect();
    for set_id in sets {
        let defs: Vec<Value> = records[&set_id]
            .get("componentPropDefs")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if defs.is_empty() {
            continue;
        }
        let variants: Vec<String> = doc.nodes[&set_id]
            .children
            .iter()
            .filter(|child| {
                doc.nodes
                    .get(*child)
                    .is_some_and(|node| node.component.is_some())
            })
            .cloned()
            .collect();
        if variants.is_empty() {
            continue;
        }
        let mut created = BTreeSet::new();
        for variant in &variants {
            let (existing, slots_existing) = {
                let Some(component) = doc
                    .nodes
                    .get(variant)
                    .and_then(|node| node.component.as_ref())
                else {
                    continue;
                };
                (
                    component
                        .properties
                        .keys()
                        .cloned()
                        .collect::<BTreeSet<String>>(),
                    component
                        .slots
                        .keys()
                        .cloned()
                        .collect::<BTreeSet<String>>(),
                )
            };
            let descendants_owned;
            let descendants: &[String] = if let Some(cached) = symbol_descendants.get(variant) {
                cached.as_slice()
            } else {
                descendants_owned = descendants(doc, variant)?;
                descendants_owned.as_slice()
            };
            let prop_refs = index_prop_refs(descendants, records);
            let mut variant_created = BTreeSet::new();
            for def in &defs {
                if bool_of(def, "isDeleted").unwrap_or(false) {
                    continue;
                }
                let Some(key) = def.get("id").map(guid_string) else {
                    return Err(Error::Malformed("component property id missing".into()));
                };
                if str_of(def, "type") == Some("SLOT") {
                    if slots_existing.contains(&key) || variant_created.contains(&key) {
                        continue;
                    }
                    let target = prop_refs.get(&key).and_then(|entries| {
                        entries.iter().find_map(|&(target, _)| {
                            let node = doc.nodes.get(target)?;
                            (matches!(node.kind.as_str(), "frame" | "group" | "section")
                                && node.instance.is_none())
                            .then_some(target)
                        })
                    });
                    let Some(target) = target else { continue };
                    let target_key = {
                        let node = &doc.nodes[target];
                        node.component_key
                            .clone()
                            .unwrap_or_else(|| node.id.clone())
                    };
                    let name = str_of(def, "name")
                        .map(str::trim)
                        .filter(|name| !name.is_empty())
                        .unwrap_or(&key)
                        .chars()
                        .take(128)
                        .collect::<String>();
                    if let Some(component) = doc
                        .nodes
                        .get_mut(variant)
                        .and_then(|node| node.component.as_mut())
                    {
                        component
                            .slots
                            .entry(key.clone())
                            .or_insert(crate::components::Slot { name, target_key });
                        variant_created.insert(key.clone());
                        created.insert(key);
                    }
                    continue;
                }
                if existing.contains(&key) || variant_created.contains(&key) {
                    continue;
                }
                let kind = match str_of(def, "type") {
                    Some("BOOL") => PropertyKind::Boolean,
                    Some("TEXT") => PropertyKind::Text,
                    Some("INSTANCE_SWAP") => PropertyKind::InstanceSwap,
                    Some("VARIANT") => continue,
                    other => {
                        notes.push(format!(
                            "FIG 组件集属性 {} 暂不能执行，组件已保留",
                            other.unwrap_or("undefined")
                        ));
                        continue;
                    }
                };
                let field = match kind {
                    PropertyKind::Boolean => "VISIBLE",
                    PropertyKind::Text => "TEXT_DATA",
                    PropertyKind::InstanceSwap => "OVERRIDDEN_SYMBOL_ID",
                };
                let mut targets: Vec<String> = Vec::new();
                if let Some(entries) = prop_refs.get(&key) {
                    for &(target, referenced) in entries {
                        if referenced == Some(field)
                            || (field == "TEXT_DATA" && referenced == Some("CHARACTERS"))
                        {
                            if targets.last().map(String::as_str) != Some(target) {
                                targets.push(target.to_owned());
                            }
                        }
                    }
                }
                if targets.is_empty() {
                    continue;
                }
                let Some(default_value) = property_value(&kind, &def["initialValue"]) else {
                    continue;
                };
                let depth = |id: &str| {
                    let mut at = id;
                    let mut depth = 0usize;
                    while let Some(parent) = parent_of.get(at) {
                        at = parent.as_str();
                        depth += 1;
                        if depth > 64 {
                            break;
                        }
                    }
                    depth
                };
                targets.sort_by_key(|id| depth(id.as_str()));
                let target_key = {
                    let primary = &doc.nodes[&targets[0]];
                    primary
                        .component_key
                        .clone()
                        .unwrap_or_else(|| primary.id.clone())
                };
                let also_targets: Vec<String> = targets[1..]
                    .iter()
                    .take(32)
                    .map(|id| {
                        let node = &doc.nodes[id];
                        node.component_key
                            .clone()
                            .unwrap_or_else(|| node.id.clone())
                    })
                    .collect();
                let all_targets_for_variant: Vec<String> = std::iter::once(target_key.clone())
                    .chain(also_targets.iter().cloned())
                    .filter(|k| !k.is_empty() && k != "$root")
                    .collect();
                let prop_name: String = str_of(def, "name")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&key)
                    .chars()
                    .take(128)
                    .collect();
                if let Some(component) = doc
                    .nodes
                    .get_mut(variant)
                    .and_then(|node| node.component.as_mut())
                {
                    component.properties.insert(
                        key.clone(),
                        Property {
                            name: prop_name.clone(),
                            kind: kind.clone(),
                            target_key: target_key.clone(),
                            also_targets,
                            unbound: false,
                            preferred_values: Vec::new(),
                            variant_targets: BTreeMap::new(),
                            default_value: default_value.clone(),
                        },
                    );
                    variant_created.insert(key.clone());
                    created.insert(key.clone());
                }
                if let Some(set_node) = doc.nodes.get_mut(&set_id)
                    && (set_node.component_set_properties.contains_key(&key)
                        || set_node.component_set_properties.len() < 128)
                {
                    let unique_name = if set_node
                        .component_set_properties
                        .iter()
                        .any(|(k, p)| k != &key && p.name == prop_name)
                    {
                        format!("{prop_name} ({key})").chars().take(128).collect()
                    } else {
                        prop_name
                    };
                    let entry = set_node
                        .component_set_properties
                        .entry(key)
                        .or_insert_with(|| Property {
                            name: unique_name,
                            kind,
                            target_key: target_key.clone(),
                            also_targets: Vec::new(),
                            unbound: false,
                            preferred_values: Vec::new(),
                            variant_targets: BTreeMap::new(),
                            default_value,
                        });
                    if !all_targets_for_variant.is_empty() {
                        entry
                            .variant_targets
                            .insert(variant.clone(), all_targets_for_variant);
                    }
                }
            }
        }
        // Definitions with no bound target in any variant still describe the
        // component set. Store them on the component set and first variant as
        // unbound properties so inspectors never silently lose them.
        for def in &defs {
            if bool_of(def, "isDeleted").unwrap_or(false) {
                continue;
            }
            let Some(key) = def.get("id").map(guid_string) else {
                continue;
            };
            if created.contains(&key) {
                continue;
            }
            let kind = match str_of(def, "type") {
                Some("BOOL") => PropertyKind::Boolean,
                Some("TEXT") => PropertyKind::Text,
                Some("INSTANCE_SWAP") => PropertyKind::InstanceSwap,
                _ => continue,
            };
            let Some(default_value) = property_value(&kind, &def["initialValue"]) else {
                continue;
            };
            let prop_name: String = str_of(def, "name")
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Property")
                .chars()
                .take(128)
                .collect();
            if let Some(set_node) = doc.nodes.get_mut(&set_id)
                && (set_node.component_set_properties.contains_key(&key)
                    || set_node.component_set_properties.len() < 128)
            {
                let unique_name = if set_node
                    .component_set_properties
                    .iter()
                    .any(|(k, p)| k != &key && p.name == prop_name)
                {
                    format!("{prop_name} ({key})").chars().take(128).collect()
                } else {
                    prop_name.clone()
                };
                set_node
                    .component_set_properties
                    .entry(key.clone())
                    .or_insert_with(|| Property {
                        name: unique_name,
                        kind: kind.clone(),
                        target_key: String::new(),
                        also_targets: Vec::new(),
                        unbound: true,
                        preferred_values: Vec::new(),
                        variant_targets: BTreeMap::new(),
                        default_value: default_value.clone(),
                    });
            }
            if let Some(component) = doc
                .nodes
                .get_mut(&variants[0])
                .and_then(|node| node.component.as_mut())
            {
                component.properties.entry(key).or_insert(Property {
                    name: prop_name,
                    kind,
                    target_key: String::new(),
                    also_targets: Vec::new(),
                    unbound: true,
                    preferred_values: Vec::new(),
                    variant_targets: BTreeMap::new(),
                    default_value,
                });
            }
        }
    }
    Ok(())
}

pub(super) fn schema_floor(doc: &Document) -> u32 {
    let mut version = 1u32;
    for node in doc.nodes.values() {
        let Some(instance) = &node.instance else {
            continue;
        };
        if !instance.slot_contents.is_empty() {
            version = version.max(15);
        }
        for fields in instance.overrides.values() {
            if fields.contains_key("stickyScroll") {
                version = version.max(39);
            }
            if fields
                .get("cornerRadius")
                .and_then(Value::as_f64)
                .is_some_and(|value| value != 0.)
                || fields.get("arc").is_some()
                || fields.get("constrainProportions") == Some(&Value::Bool(true))
            {
                version = version.max(7);
            }
            if let Some(style) = fields.get("textStyle") {
                if style
                    .get("verticalAlign")
                    .and_then(Value::as_str)
                    .is_some_and(|value| value != "top")
                {
                    version = version.max(20);
                }
                if style
                    .get("textCase")
                    .and_then(Value::as_str)
                    .is_some_and(|value| value != "original")
                {
                    version = version.max(15);
                }
                if matches!(
                    style.get("wrapStyle").and_then(Value::as_str),
                    Some("balance" | "pretty")
                ) || style.get("truncation").and_then(Value::as_str) == Some("ending")
                {
                    version = version.max(37);
                }
            }
            if fields
                .get("textRuns")
                .and_then(Value::as_array)
                .is_some_and(|runs| {
                    runs.iter().any(|run| {
                        run.get("letterSpacing").is_some() || run.get("lineHeight").is_some()
                    })
                })
            {
                version = version.max(21);
            }
            if fields
                .get("exportSettings")
                .and_then(Value::as_array)
                .is_some_and(|settings| !settings.is_empty())
            {
                version = version.max(8);
            }
            if fields
                .get("effects")
                .and_then(Value::as_array)
                .is_some_and(|effects| {
                    effects.iter().any(|effect| {
                        effect.get("glass").is_some() || effect.get("texture").is_some()
                    })
                })
            {
                version = version.max(13);
            }
        }
    }
    if doc.requires_schema38() {
        version = version.max(38);
    }
    version
}

pub(super) fn import(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    importer: &FigImporter<'_>,
    notes: &mut Vec<String>,
) -> Result<(), Error> {
    // Build parent index once for all symbols, component sets, and instances
    // instead of rescanning the full document per symbol / property / variant.
    let mut parent_of_all = HashMap::<String, String>::with_capacity(doc.nodes.len());
    for node in doc.nodes.values() {
        for child in &node.children {
            parent_of_all.insert(child.clone(), node.id.clone());
        }
    }
    let mut symbol_descendants = HashMap::<String, Vec<String>>::new();
    // Keys are definition GUIDs throughout. Human-facing names are labels only.
    for (id, record) in records
        .iter()
        .filter(|(_, r)| str_of(r, "type") == Some("SYMBOL"))
    {
        if !doc.nodes.contains_key(id) {
            continue;
        }
        let descendants = descendants(doc, id)?;
        let prop_defs = record.get("componentPropDefs").and_then(Value::as_array);
        let prop_refs = if prop_defs.is_some_and(|defs| !defs.is_empty()) {
            Some(index_prop_refs(&descendants, records))
        } else {
            None
        };
        let mut properties = BTreeMap::new();
        let mut slots = BTreeMap::new();
        let mut slot_target_nodes = BTreeSet::<String>::new();
        for def in prop_defs.into_iter().flatten() {
            if bool_of(def, "isDeleted").unwrap_or(false) {
                continue;
            }
            if str_of(def, "type") == Some("SLOT") {
                let key = def
                    .get("id")
                    .map(guid_string)
                    .ok_or_else(|| Error::Malformed("component slot id missing".into()))?;
                let slot_target = prop_refs
                    .as_ref()
                    .and_then(|refs| refs.get(&key))
                    .and_then(|entries| {
                        entries.iter().find_map(|&(target, field)| {
                            if !matches!(field, Some("SLOT_CONTENT_ID" | "COMPONENT_PROP_SLOT") | None) {
                                return None;
                            }
                            let node = doc.nodes.get(target)?;
                            if !matches!(node.kind.as_str(), "frame" | "group" | "section")
                                || node.instance.is_some()
                                || target == id.as_str()
                            {
                                return None;
                            }
                            Some(target)
                        })
                    });
                let nested_with_existing_slot = |candidate: &str, existing: &BTreeSet<String>| {
                    let mut cur = parent_of_all.get(candidate).map(String::as_str);
                    let mut hops = 0usize;
                    while let Some(p) = cur {
                        if existing.contains(p) {
                            return true;
                        }
                        hops += 1;
                        if hops > 64 {
                            break;
                        }
                        cur = parent_of_all.get(p).map(String::as_str);
                    }
                    for other in existing {
                        let mut cur = parent_of_all.get(other.as_str()).map(String::as_str);
                        let mut hops = 0usize;
                        while let Some(p) = cur {
                            if p == candidate {
                                return true;
                            }
                            hops += 1;
                            if hops > 64 {
                                break;
                            }
                            cur = parent_of_all.get(p).map(String::as_str);
                        }
                    }
                    false
                };
                if let Some(target_id) = slot_target
                    && !nested_with_existing_slot(target_id, &slot_target_nodes)
                {
                    let target = &doc.nodes[target_id];
                    let target_key = target.component_key.as_ref().unwrap_or(&target.id).clone();
                    let raw_name = str_of(def, "name")
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&key);
                    let slot_name: String = raw_name.chars().take(128).collect();
                    if !target_key.is_empty()
                        && target_key != "$root"
                        && !slots.values().any(|existing: &crate::components::Slot| {
                            existing.target_key == target_key || existing.name == slot_name
                        })
                    {
                        slots.insert(
                            key.clone(),
                            crate::components::Slot {
                                name: slot_name,
                                target_key,
                            },
                        );
                        slot_target_nodes.insert(target_id.to_owned());
                        continue;
                    }
                }
                notes.push(format!(
                    "FIG 组件插槽 {} 暂不能执行，组件已保留",
                    str_of(def, "name").unwrap_or(&key)
                ));
                continue;
            }
            let kind = match str_of(def, "type") {
                Some("BOOL") => PropertyKind::Boolean,
                Some("TEXT") => PropertyKind::Text,
                Some("INSTANCE_SWAP") => PropertyKind::InstanceSwap,
                // Variant axes belong to the component set, not a layer binding.
                Some("VARIANT") => continue,
                other => {
                    notes.push(format!(
                        "FIG 组件属性 {} 暂不能执行，组件已保留",
                        other.unwrap_or("undefined")
                    ));
                    continue;
                }
            };
            let key = def
                .get("id")
                .map(guid_string)
                .ok_or_else(|| Error::Malformed("component property id missing".into()))?;
            let field = match kind {
                PropertyKind::Boolean => "VISIBLE",
                PropertyKind::Text => "TEXT_DATA",
                PropertyKind::InstanceSwap => "OVERRIDDEN_SYMBOL_ID",
            };
            let mut targets: Vec<String> = Vec::new();
            if let Some(entries) = prop_refs.as_ref().and_then(|refs| refs.get(&key)) {
                for &(target, referenced) in entries {
                    if referenced == Some(field)
                        // Figma 126 also spells the text ref as
                        // `CHARACTERS`; both name NodeChange.textData.
                        || (field == "TEXT_DATA" && referenced == Some("CHARACTERS"))
                    {
                        if targets.last().map(String::as_str) != Some(target) {
                            targets.push(target.to_owned());
                        }
                    }
                }
            }
            let Some(default_value) = property_value(&kind, &def["initialValue"]) else {
                notes.push(format!(
                    "FIG 组件属性 {key} 缺少文字或布尔字面默认值，组件已保留"
                ));
                continue;
            };
            if targets.is_empty() {
                properties.insert(
                    key.clone(),
                    Property {
                        name: str_of(def, "name").unwrap_or(&key).into(),
                        kind,
                        target_key: String::new(),
                        also_targets: Vec::new(),
                        unbound: true,
                        preferred_values: Vec::new(),
                        variant_targets: BTreeMap::new(),
                        default_value,
                    },
                );
                continue;
            }
            let depth = |id: &str| {
                let mut at = id;
                let mut n = 0usize;
                while let Some(parent) = parent_of_all.get(at) {
                    at = parent.as_str();
                    n += 1;
                    if n > 64 {
                        break;
                    }
                }
                n
            };
            targets.sort_by_key(|id| depth(id.as_str()));
            let primary = &doc.nodes[&targets[0]];
            let primary_key = primary
                .component_key
                .as_ref()
                .unwrap_or(&primary.id)
                .clone();
            let also_targets = targets[1..]
                .iter()
                .map(|id| {
                    let node = &doc.nodes[id];
                    node.component_key.as_ref().unwrap_or(&node.id).clone()
                })
                .collect();
            properties.insert(
                key.clone(),
                Property {
                    name: str_of(def, "name").unwrap_or(&key).into(),
                    kind,
                    target_key: primary_key,
                    also_targets,
                    unbound: false,
                    preferred_values: Vec::new(),
                    variant_targets: BTreeMap::new(),
                    default_value,
                },
            );
        }
        // Also discover Figma 2026 slot layers marked `isSlot: true` or `type == "SLOT"`
        // even when no explicit `componentPropDefs` SLOT entry accompanied them.
        for target_id in &descendants {
            if slot_target_nodes.contains(target_id) {
                continue;
            }
            let Some(rec) = records.get(target_id) else {
                continue;
            };
            let is_slot_layer =
                bool_of(rec, "isSlot") == Some(true) || str_of(rec, "type") == Some("SLOT");
            if !is_slot_layer {
                continue;
            }
            let Some(node) = doc.nodes.get(target_id) else {
                continue;
            };
            if !matches!(node.kind.as_str(), "frame" | "group" | "section")
                || node.instance.is_some()
                || target_id.as_str() == id.as_str()
            {
                continue;
            }
            // Reject nested slot declarations.
            let mut nested = false;
            let mut cur = parent_of_all.get(target_id.as_str()).map(String::as_str);
            let mut hops = 0usize;
            while let Some(p) = cur {
                if slot_target_nodes.contains(p) {
                    nested = true;
                    break;
                }
                hops += 1;
                if hops > 64 {
                    break;
                }
                cur = parent_of_all.get(p).map(String::as_str);
            }
            if nested {
                continue;
            }
            let target_key = node.component_key.as_ref().unwrap_or(&node.id).clone();
            let base_name: String = node.name.trim().chars().take(120).collect();
            let base_name = if base_name.is_empty() {
                target_key.clone()
            } else {
                base_name
            };
            let mut slot_name = base_name.clone();
            let mut n_idx = 1usize;
            while slots
                .values()
                .any(|existing: &crate::components::Slot| existing.name == slot_name)
            {
                n_idx += 1;
                slot_name = format!("{base_name} {n_idx}");
            }
            if !target_key.is_empty()
                && target_key != "$root"
                && !slots.contains_key(&target_key)
                && !slots
                    .values()
                    .any(|existing: &crate::components::Slot| existing.target_key == target_key)
            {
                slots.insert(
                    target_key.clone(),
                    crate::components::Slot {
                        name: slot_name,
                        target_key,
                    },
                );
                slot_target_nodes.insert(target_id.clone());
            }
        }
        symbol_descendants.insert(id.clone(), descendants);
        doc.nodes.get_mut(id).unwrap().component = Some(
            (Component {
                slots,
                properties,
                ..Default::default()
            })
            .into(),
        );
    }
    import_component_set_properties_indexed(doc, records, &parent_of_all, &symbol_descendants, notes)?;
    let variables = variables_from(records);
    let targets = OverrideTargets::build(doc, records, &symbol_descendants);
    let mut unsupported = BTreeSet::new();
    let inside_component_def =
        |node_id: &str, doc: &Document, parents: &HashMap<String, String>| {
            let mut cur = parents.get(node_id).map(String::as_str);
            let mut hops = 0usize;
            while let Some(p) = cur {
                if doc.nodes.get(p).is_some_and(|n| n.component.is_some()) {
                    return true;
                }
                hops += 1;
                if hops > 64 {
                    break;
                }
                cur = parents.get(p).map(String::as_str);
            }
            false
        };
    let instance_ids: Vec<String> = records
        .iter()
        .filter(|(id, r)| str_of(r, "type") == Some("INSTANCE") && doc.nodes.contains_key(*id))
        .map(|(id, _)| id.clone())
        .collect();
    for id in &instance_ids {
        let Some(record) = records.get(id) else {
            continue;
        };
        let Some(sd) = record.get("symbolData") else {
            if let Some(node) = doc.nodes.get_mut(id) {
                node.instance = None;
            }
            continue;
        };
        let component_id = sd.get("symbolID").map(guid_string).unwrap_or_default();
        let Some(component_ref) = doc
            .nodes
            .get(&component_id)
            .and_then(|n| n.component.as_ref())
            .cloned()
        else {
            // External / published library component whose main SYMBOL is not embedded in this .fig:
            // degrade to a regular frame while preserving cached children and applying $root visual overrides.
            if let Some(node) = doc.nodes.get_mut(id) {
                node.instance = None;
                if let Some(overrides_arr) = sd.get("symbolOverrides").and_then(Value::as_array) {
                    for ov in overrides_arr {
                        let gp = ov
                            .get("guidPath")
                            .and_then(|v| v.get("guids"))
                            .and_then(Value::as_array);
                        let is_root = gp.is_none_or(|g| g.is_empty())
                            || gp.is_some_and(|g| {
                                g.len() == 1 && guid_string(&g[0]) == component_id
                            });
                        if !is_root {
                            continue;
                        }
                        if let Some(name) = str_of(ov, "name") {
                            node.name = name.to_string();
                        }
                        if let Some(vis) = bool_of(ov, "visible") {
                            node.visible = vis;
                        }
                        if let Some(op) = ov.get("opacity").and_then(|v| finite_in(v, 0., 1.)) {
                            node.opacity = op;
                        }
                        if let Some(fills_arr) = ov.get("fillPaints").and_then(Value::as_array) {
                            let mut paint_notes = Vec::new();
                            let fills: Vec<_> = fills_arr
                                .iter()
                                .filter_map(|p| importer.paint(p, &mut paint_notes))
                                .collect();
                            if !fills.is_empty() || fills_arr.is_empty() {
                                node.fills = fills;
                            }
                        }
                    }
                }
            }
            notes.push(format!(
                "instance {id} references external main component {component_id} not embedded in file; preserved as regular frame"
            ));
            continue;
        };
        let properties = component_ref.properties.clone();
        let comp_slots = component_ref.slots.clone();
        let mut property_values = BTreeMap::new();
        for assignment in record
            .get("componentPropAssignments")
            .or_else(|| sd.get("componentPropAssignments"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(key) = assignment.get("defID").map(guid_string) else {
                return Err(Error::Malformed("property assignment defID missing".into()));
            };
            // SLOT assignments are resolved via `isSlotContent` children into `slot_contents`
            // rather than `property_values`, so do not emit a spurious missing-property warning.
            if comp_slots.contains_key(&key)
                || str_of(assignment, "type") == Some("SLOT")
                || assignment
                    .get("value")
                    .and_then(|v| v.get("slotValue"))
                    .is_some()
            {
                continue;
            }
            let Some(property) = properties.get(&key) else {
                // Bubbled properties may live on a nested component inside this template;
                // accept without spurious error when propsAreBubbled is present.
                if bool_of(record, "propsAreBubbled") == Some(true)
                    || bool_of(sd, "propsAreBubbled") == Some(true)
                {
                    continue;
                }
                unsupported.insert(format!("property assignment {key}"));
                continue;
            };
            let Some(value) = accepted_assignment(doc, &property.kind, assignment) else {
                unsupported.insert(format!("property assignment {key}"));
                continue;
            };
            property_values.insert(key, value);
        }
        // Pre-pass: collect nested instance swaps (from `instance-swap` properties +
        // fixed-point walk over `symbolOverrides`) so multi-segment `guidPath` overrides
        // targeting children of swapped components resolve against the swapped component!
        let mut swapped_by_path: BTreeMap<String, String> = BTreeMap::new();
        for (prop_key, prop_val) in &property_values {
            if let Some(prop) = properties.get(prop_key)
                && prop.kind == PropertyKind::InstanceSwap
                && let Some(swapped_id) = prop_val.as_str()
                && doc
                    .nodes
                    .get(swapped_id)
                    .is_some_and(|n| n.component.is_some())
            {
                for target_key in std::iter::once(&prop.target_key).chain(&prop.also_targets) {
                    if !target_key.is_empty() {
                        swapped_by_path.insert(target_key.clone(), swapped_id.to_string());
                    }
                }
            }
        }
        let raw_overrides: Vec<&Value> = sd
            .get("symbolOverrides")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .collect();
        let may_swap = raw_overrides.iter().any(|ov| {
            ov.get("overriddenSymbolID").is_some()
                || ov.get("symbolID").is_some()
                || ov.get("componentPropAssignments").is_some()
        });
        if may_swap {
        for _pass in 0..8 {
            let before_len = swapped_by_path.len();
            for ov in &raw_overrides {
                let mut orig = ov
                    .get("guidPath")
                    .and_then(|v| v.get("guids"))
                    .and_then(Value::as_array)
                    .map(|gs| gs.iter().map(guid_string).collect::<Vec<_>>().join("/"))
                    .or_else(|| ov.get("overrideKey").map(guid_string))
                    .unwrap_or_else(|| "$root".into());
                if orig.is_empty() {
                    orig = "$root".into();
                }
                let Some(resolved_path) =
                    targets.resolve(doc, records, &component_id, &orig, &swapped_by_path)
                else {
                    continue;
                };
                for swap_key in ["overriddenSymbolID", "symbolID"] {
                    if let Some(val) = ov.get(swap_key) {
                        let swapped = guid_string(val);
                        if doc
                            .nodes
                            .get(&swapped)
                            .is_some_and(|n| n.component.is_some())
                        {
                            swapped_by_path.insert(resolved_path.clone(), swapped);
                        }
                    }
                }
                if let Some(raw_assigns) = ov.get("componentPropAssignments") {
                    let tid = target_id(&resolved_path, &component_id);
                    if let Some(nested_props) = override_property_map(
                        doc,
                        records,
                        &properties,
                        &resolved_path,
                        true,
                        &tid,
                        &swapped_by_path,
                    ) {
                        for assignment in raw_assigns.as_array().into_iter().flatten() {
                            if let Some(k) = assignment.get("defID").map(guid_string)
                                && let Some(prop) = nested_props.get(&k)
                                && prop.kind == PropertyKind::InstanceSwap
                                && let Some(val) = accepted_assignment(doc, &prop.kind, assignment)
                                && let Some(swapped) = val.as_str()
                            {
                                for tk in
                                    std::iter::once(&prop.target_key).chain(&prop.also_targets)
                                {
                                    if !tk.is_empty() {
                                        let full = if resolved_path == "$root" {
                                            tk.clone()
                                        } else {
                                            format!("{resolved_path}/{tk}")
                                        };
                                        swapped_by_path.insert(full, swapped.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if swapped_by_path.len() == before_len {
                break;
            }
        }
        }

        let mut overrides: Overrides = BTreeMap::new();
        let mut retained = Vec::new();
        for ov in &raw_overrides {
            let mut path = ov
                .get("guidPath")
                .and_then(|v| v.get("guids"))
                .and_then(Value::as_array)
                .map(|gs| gs.iter().map(guid_string).collect::<Vec<_>>().join("/"))
                .or_else(|| ov.get("overrideKey").map(guid_string))
                .unwrap_or_else(|| "$root".into());
            if path.is_empty() {
                path = "$root".into();
            }
            let original_path = path;
            let resolved = targets.resolve(
                doc,
                records,
                &component_id,
                &original_path,
                &swapped_by_path,
            );
            let path = resolved.clone().unwrap_or_else(|| original_path.clone());
            let target_id = if resolved.is_some() {
                target_id(&path, &component_id)
            } else {
                String::new()
            };
            let prepared_property_values = if let Some(raw) = ov.get("componentPropAssignments") {
                match override_property_map(
                    doc,
                    records,
                    &properties,
                    &path,
                    resolved.is_some(),
                    &target_id,
                    &swapped_by_path,
                ) {
                    Some(props) => Some(read_property_assignments(
                        doc,
                        &props,
                        raw,
                        &mut unsupported,
                    )),
                    None => {
                        unsupported.insert("componentPropAssignments".into());
                        None
                    }
                }
            } else {
                None
            };
            let template = doc.nodes.get(&target_id);
            let source = records.get(&target_id);
            let mut fields = BTreeMap::new();
            let has_stroke_paints = ov.get("strokePaints").and_then(Value::as_array).is_some()
                || ov
                    .get("strokeData")
                    .and_then(|sd| sd.get("strokes"))
                    .and_then(Value::as_array)
                    .is_some_and(|entries| !entries.is_empty());
            for (key, value) in ov.as_object().into_iter().flatten() {
                if has_stroke_paints && STROKE_INPUTS.contains(&key.as_str()) {
                    continue;
                }
                if IGNORED.contains(&key.as_str())
                    || key == "cornerRadius"
                    || key == "cornerSmoothing"
                    || CORNER_KEYS.iter().any(|(name, _)| *name == key)
                    || LAYOUT_KEYS.contains(&key.as_str())
                    || TEXT_KEYS.contains(&key.as_str())
                    || STROKE_INPUTS.contains(&key.as_str())
                    || matches!(
                        key.as_str(),
                        "size"
                            | "textData"
                            | "effects"
                            | "textTracking"
                            | "exportSettings"
                            | "variableConsumptionMap"
                            | "parameterConsumptionMap"
                            | "variableModeBySetMap"
                            | "stackReverseZIndex"
                            | "derivedTextData"
                            | "pluginData"
                    )
                    || style_field(key).is_some()
                    || key == "styleIdForGrid"
                {
                    continue;
                }
                match key.as_str() {
                    "name" if value.is_string() => {
                        fields.insert(key.clone(), value.clone());
                    }
                    "visible" | "locked" | "mask" if value.is_boolean() => {
                        fields.insert(key.clone(), value.clone());
                    }
                    "opacity" => match finite_in(value, 0., 1.) {
                        Some(opacity) => {
                            fields.insert("opacity".into(), json!(opacity));
                        }
                        None => {
                            unsupported.insert("opacity".into());
                        }
                    },
                    "fontSize" => match positive_axis(value) {
                        Some(size) => {
                            fields.insert("fontSize".into(), json!(size.max(1.)));
                        }
                        None => {
                            unsupported.insert("fontSize".into());
                        }
                    },
                    "fillPaints" => {
                        if resolved.is_none() {
                            unsupported.insert("fillPaints(unresolved target)".into());
                            continue;
                        }
                        let mut paint_notes = Vec::new();
                        let mut fills = Vec::new();
                        let mut missing_image = false;
                        for paint in value.as_array().into_iter().flatten() {
                            if str_of(paint, "type") == Some("IMAGE")
                                && importer.image_bytes(paint).is_err()
                            {
                                missing_image = true;
                                paint_notes.push("missingImageResource".into());
                                continue;
                            }
                            if let Some(mapped) = importer.paint(paint, &mut paint_notes) {
                                fills.push(mapped);
                            }
                        }
                        for note in paint_notes {
                            unsupported.insert(format!("fillPaints:{note}"));
                        }
                        if !(missing_image && fills.is_empty()) {
                            fields.insert("fills".into(), serde_json::to_value(fills).unwrap());
                        }
                    }
                    "strokePaints" => {}
                    "componentPropAssignments" => {
                        if let Some(values) = &prepared_property_values {
                            if !values.is_empty() {
                                fields.insert(
                                    "propertyValues".into(),
                                    serde_json::to_value(values).unwrap_or_else(|_| json!({})),
                                );
                            }
                        }
                    }
                    "symbolID" | "overriddenSymbolID" => {
                        let id = guid_string(value);
                        if doc
                            .nodes
                            .get(&id)
                            .is_some_and(|node| node.component.is_some())
                        {
                            fields.insert("swapComponent".into(), Value::String(id));
                        } else {
                            unsupported.insert(key.clone());
                        }
                    }
                    "booleanOperation" => match value.as_str() {
                        Some("UNION") => {
                            fields.insert("booleanOperation".into(), json!("union"));
                        }
                        Some("INTERSECT") => {
                            fields.insert("booleanOperation".into(), json!("intersect"));
                        }
                        Some("SUBTRACT") => {
                            fields.insert("booleanOperation".into(), json!("subtract"));
                        }
                        Some("XOR") => {
                            fields.insert("booleanOperation".into(), json!("exclude"));
                        }
                        _ => {
                            unsupported.insert("booleanOperation".into());
                        }
                    },
                    "maskType" => match value.as_str() {
                        Some("ALPHA") => {
                            fields.insert("maskType".into(), json!("alpha"));
                        }
                        Some("OUTLINE") => {
                            fields.insert("maskType".into(), json!("outline"));
                        }
                        Some("LUMINANCE") => {
                            fields.insert("maskType".into(), json!("luminance"));
                        }
                        _ => {
                            unsupported.insert("maskType".into());
                        }
                    },
                    "maskIsOutline" => {
                        if value.as_bool() == Some(true) && ov.get("maskType").is_none() {
                            fields.insert("maskType".into(), json!("outline"));
                        }
                    }
                    "blendMode" => match value.as_str() {
                        Some(mode) => {
                            let mapped = super::blend::decode_blend_mode(mode);
                            if mapped == "pass-through" || crate::blend::valid_mode(&mapped) {
                                fields.insert("blend".into(), Value::String(mapped));
                            } else {
                                unsupported.insert(format!("blendMode={mode}"));
                            }
                        }
                        None => {
                            unsupported.insert("blendMode".into());
                        }
                    },
                    "scrollBehavior" => match value.as_str() {
                        Some(
                            "FIXED"
                            | "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"
                            | "FIXED_WHEN_SCROLLING",
                        ) => {
                            fields.insert("fixedToViewport".into(), json!(true));
                        }
                        Some("SCROLLS" | "SCROLLS_WITH_PARENT") => {
                            fields.insert("fixedToViewport".into(), json!(false));
                        }
                        Some("STICKY_SCROLLS") => {
                            fields.insert("stickyScroll".into(), json!(true));
                            fields.insert("fixedToViewport".into(), json!(false));
                        }
                        _ => {
                            unsupported.insert("scrollBehavior".into());
                        }
                    },
                    "layoutGrids" => {
                        let (grids, incomplete) = super::properties::layout_grids(value);
                        if !grids.is_empty() || value.as_array().is_some_and(Vec::is_empty) {
                            fields.insert(
                                "layoutGrids".into(),
                                serde_json::to_value(grids).unwrap_or_else(|_| json!([])),
                            );
                        }
                        if incomplete {
                            unsupported.insert("layoutGrids(partial)".into());
                        }
                    }
                    "frameMaskDisabled" => match value.as_bool() {
                        Some(disabled)
                            if template.is_some_and(|node| {
                                matches!(node.kind.as_str(), "frame" | "section")
                            }) =>
                        {
                            fields.insert("clip".into(), json!(!disabled));
                        }
                        _ => {
                            unsupported.insert("frameMaskDisabled".into());
                        }
                    },
                    "transform" => {
                        let transform = Transform([
                            f64_of(Some(value), "m00"),
                            f64_of(Some(value), "m10"),
                            f64_of(Some(value), "m01"),
                            f64_of(Some(value), "m11"),
                            f64_of(Some(value), "m02"),
                            f64_of(Some(value), "m12"),
                        ]);
                        if transform.0.iter().all(|v| v.is_finite() && v.abs() <= 1e7)
                            && transform.inverse().is_ok()
                        {
                            fields.insert(
                                "transform".into(),
                                serde_json::to_value(transform).unwrap(),
                            );
                        } else {
                            unsupported.insert("transform".into());
                        }
                    }
                    "count" => match value.as_u64() {
                        Some(count)
                            if (3..=128).contains(&count)
                                && template.is_some_and(|node| {
                                    matches!(node.kind.as_str(), "polygon" | "star")
                                }) =>
                        {
                            fields.insert("points".into(), json!(count));
                        }
                        _ => {
                            unsupported.insert("count".into());
                        }
                    },
                    "starInnerScale" => match finite_in(value, 0., 1.) {
                        Some(radius) if template.is_some_and(|node| node.kind == "star") => {
                            fields.insert("innerRadius".into(), json!(radius));
                        }
                        _ => {
                            unsupported.insert("starInnerScale".into());
                        }
                    },
                    "arcData" => {
                        let arc = super::fig_arc(
                            f64_of(Some(value), "startingAngle"),
                            f64_of(Some(value), "endingAngle"),
                            f64_of(Some(value), "innerRadius"),
                        );
                        if template.is_some_and(|node| node.kind == "ellipse")
                            && crate::authoring_shapes::validate("ellipse", Some(arc), 0., false)
                                .is_ok()
                        {
                            fields.insert("arc".into(), serde_json::to_value(arc).unwrap());
                        } else {
                            unsupported.insert("arcData".into());
                        }
                    }
                    "prototypeInteractions" if value.is_array() => { fields.insert(key.clone(), value.clone()); }
                    "prototypeInteractions" => { unsupported.insert(key.clone()); }
                    "name" | "visible" | "locked" | "mask" => {
                        unsupported.insert(key.clone());
                    }
                    "pluginData" | "derivedTextData" => {
                        unsupported.insert(key.clone());
                    }
                    "proportionsConstrained" => match value.as_bool() {
                        Some(constrained) => {
                            fields.insert("constrainProportions".into(), json!(constrained));
                        }
                        None => {
                            unsupported.insert("proportionsConstrained".into());
                        }
                    },
                    other => {
                        unsupported.insert(other.to_string());
                    }
                }
            }
            if ov.get("pluginData").is_some() {
                unsupported.insert("pluginData".into());
            }
            if ov.get("derivedTextData").is_some() {
                unsupported.insert("derivedTextData".into());
            }
            apply_size(&mut fields, ov, &mut unsupported);
            apply_corners(&mut fields, ov, template, &mut unsupported);
            apply_export(&mut fields, ov, &mut unsupported);
            apply_text(&mut fields, ov, template, importer, &mut unsupported);
            apply_effects(&mut fields, ov, importer, &mut unsupported);
            apply_layout(
                &mut fields,
                ov,
                template,
                source,
                records,
                importer,
                &mut unsupported,
            );
            apply_styles(&mut fields, ov, doc, template, &mut unsupported);
            let supports_individual = template.is_some_and(crate::individual_stroke::supports_node);
            if has_stroke_paints {
                let strokes =
                    strokes_from_paints(importer, ov, supports_individual, &mut unsupported);
                store_strokes(&mut fields, strokes, &mut unsupported);
                apply_border_weights(&mut fields, ov, template, &mut unsupported);
            } else if STROKE_INPUTS.iter().any(|key| ov.get(*key).is_some()) {
                if let Some(template_node) = template {
                    if template_node.strokes.is_empty()
                        && fields
                            .get("styleRefs")
                            .and_then(|s| s.get("strokes"))
                            .is_none()
                    {
                        for key in STROKE_INPUTS {
                            if ov.get(*key).is_some() {
                                unsupported.insert((*key).into());
                            }
                        }
                    } else {
                        if !template_node.strokes.is_empty() {
                            let mut strokes = template_node.strokes.clone();
                            for stroke in &mut strokes {
                                apply_stroke_attrs(
                                    stroke,
                                    ov,
                                    supports_individual,
                                    &mut unsupported,
                                );
                            }
                            store_strokes(&mut fields, strokes, &mut unsupported);
                        }
                        apply_border_weights(&mut fields, ov, template, &mut unsupported);
                    }
                } else {
                    for key in STROKE_INPUTS {
                        if ov.get(*key).is_some() {
                            unsupported.insert((*key).into());
                        }
                    }
                }
            }
            let mut kept =
                apply_consumption(&mut fields, ov, &variables, template, &mut unsupported);
            trim_override_fields(&mut fields, &mut unsupported);
            if ov.get("exportSettings").is_some() {
                kept.insert(
                    "exportSettings".into(),
                    ov.get("exportSettings").cloned().unwrap_or(Value::Null),
                );
            }
            if !kept.is_empty() {
                kept.insert("path".into(), Value::String(original_path.clone()));
                retained.push(Value::Object(kept));
            }
            let entry = overrides.entry(path).or_default();
            if let Some(values) = fields.remove("propertyValues") {
                merge_property_values(entry, values);
            }
            entry.extend(fields);
        }
        // Honor Figma `symbolData.uniformScaleFactor` on scaled component instances by emitting
        // scaled overrides for the root and template descendants (respecting existing overrides
        // and the 2048 override budget).
        if let Some(scale_factor) = sd
            .get("uniformScaleFactor")
            .and_then(Value::as_f64)
            .filter(|&f| f.is_finite() && f > 0. && (f - 1.).abs() > 1e-6)
        {
            apply_uniform_scale_overrides(doc, &component_id, scale_factor, &mut overrides);
        }
        // Figma 2026 filled Slots (`isSlotContent: true`): map slot content children into
        // `instance.slot_contents` hosted under a slot origin node so `components::resolve`
        // preserves them instead of wiping them back to the main component placeholder.
        let mut slot_contents: BTreeMap<String, Vec<String>> = BTreeMap::new();
        if !comp_slots.is_empty() && !inside_component_def(id, doc, &parent_of_all) {
            let mut slot_assignments: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new(); // slot_id -> [(old_parent, child_id)]
            let direct_children = doc.nodes[id].children.clone();
            let match_slot_key =
                |rec: Option<&Value>, host_rec: Option<&Value>| -> Option<String> {
                    for r in [rec, host_rec].into_iter().flatten() {
                        if let Some(refs) = r.get("componentPropRefs").and_then(Value::as_array) {
                            for rf in refs {
                                if let Some(def_id) = rf.get("defID").map(guid_string)
                                    && comp_slots.contains_key(&def_id)
                                {
                                    return Some(def_id);
                                }
                            }
                        }
                        for key_field in ["slotId", "slotID", "overrideKey"] {
                            if let Some(raw) = r.get(key_field) {
                                let cand = raw
                                    .as_str()
                                    .map(str::to_owned)
                                    .unwrap_or_else(|| guid_string(raw));
                                if comp_slots.contains_key(&cand) {
                                    return Some(cand);
                                }
                                if let Some((sid, _)) =
                                    comp_slots.iter().find(|(_, s)| s.target_key == cand)
                                {
                                    return Some(sid.clone());
                                }
                            }
                        }
                        if let Some(name) = str_of(r, "name")
                            && let Some((sid, _)) = comp_slots.iter().find(|(_, s)| s.name == name)
                        {
                            return Some(sid.clone());
                        }
                    }
                    if comp_slots.len() == 1 {
                        return comp_slots.keys().next().cloned();
                    }
                    None
                };
            for cid in &direct_children {
                let crec = records.get(cid);
                if crec.is_some_and(|r| bool_of(r, "isSlotContent") == Some(true)) {
                    if let Some(slot_id) = match_slot_key(crec, None) {
                        slot_assignments
                            .entry(slot_id)
                            .or_default()
                            .push((id.clone(), cid.clone()));
                    }
                } else if let Some(sub_children) = doc.nodes.get(cid).map(|n| n.children.clone()) {
                    for scid in sub_children {
                        let screc = records.get(&scid);
                        if screc.is_some_and(|r| bool_of(r, "isSlotContent") == Some(true))
                            && let Some(slot_id) = match_slot_key(screc, crec)
                        {
                            slot_assignments
                                .entry(slot_id)
                                .or_default()
                                .push((cid.clone(), scid));
                        }
                    }
                }
            }
            for (slot_id, pairs) in slot_assignments {
                let Some(slot_def) = comp_slots.get(&slot_id) else {
                    continue;
                };
                let mut roots = Vec::new();
                for (old_parent, content_id) in pairs {
                    if doc
                        .nodes
                        .get(&content_id)
                        .is_some_and(|n| n.instance_origin.is_none())
                    {
                        if let Some(p) = doc.nodes.get_mut(&old_parent) {
                            p.children.retain(|c| c != &content_id);
                        }
                        roots.push(content_id);
                    }
                }
                if roots.is_empty() {
                    continue;
                }
                let base_host = format!("{id}:slot:{slot_id}");
                let mut host_id = base_host.clone();
                let mut nonce = 0usize;
                while doc.nodes.contains_key(&host_id) || doc.pages.iter().any(|p| p.id == host_id)
                {
                    nonce += 1;
                    host_id = format!("{base_host}-{nonce}");
                }
                let mut host = crate::facet::sample_node(&host_id, "frame");
                host.name = slot_def.name.clone();
                host.width = doc
                    .nodes
                    .get(&slot_def.target_key)
                    .map(|t| t.width)
                    .unwrap_or(1.);
                host.height = doc
                    .nodes
                    .get(&slot_def.target_key)
                    .map(|t| t.height)
                    .unwrap_or(1.);
                host.children = roots.clone();
                host.instance_origin = Some(
                    (crate::components::Origin {
                        owner: id.clone(),
                        key: slot_def.target_key.clone(),
                        source: slot_def.target_key.clone(),
                    })
                    .into(),
                );
                doc.nodes.insert(host_id.clone(), host);
                if let Some(inst_mut) = doc.nodes.get_mut(id) {
                    inst_mut.children.push(host_id.clone());
                }
                parent_of_all.insert(host_id.clone(), id.clone());
                for r in &roots {
                    parent_of_all.insert(r.clone(), host_id.clone());
                }
                slot_contents.insert(slot_id, roots);
            }
        }
        let node = doc.nodes.get_mut(id).unwrap();
        node.instance = Some(
            (Instance {
                component_id,
                overrides,
                property_values,
                slot_contents,
            })
            .into(),
        );
        if !retained.is_empty() {
            node.bindings.insert(
                "figOverrideVariableConsumption".into(),
                serde_json::to_string(&retained).unwrap_or_else(|_| "[]".into()),
            );
        }
    }
    if !unsupported.is_empty() {
        let mut names: Vec<_> = unsupported.into_iter().collect();
        names.sort();
        let extra = names.len().saturating_sub(96);
        let shown = names.into_iter().take(96).collect::<Vec<_>>().join(", ");
        let suffix = if extra > 0 {
            format!(" and {extra} more")
        } else {
            String::new()
        };
        notes.push(format!(
            "FIG component overrides without an executable field were left unchanged: {shown}{suffix}"
        ));
    }
    Ok(())
}

fn scale_network_for_uniform(net: &crate::scene::Network, factor: f64) -> crate::scene::Network {
    let mut out = net.clone();
    for v in &mut out.vertices {
        v.x *= factor;
        v.y *= factor;
    }
    for e in &mut out.edges {
        if let Some(c1) = &mut e.c1 {
            c1.x *= factor;
            c1.y *= factor;
        }
        if let Some(c2) = &mut e.c2 {
            c2.x *= factor;
            c2.y *= factor;
        }
    }
    out
}

fn scale_curve_vec(curves: &mut [crate::vector_geometry::Curve], factor: f64) {
    use crate::vector_geometry::Curve;
    for c in curves {
        match c {
            Curve::Move(p) | Curve::Line(p) => {
                p[0] *= factor;
                p[1] *= factor;
            }
            Curve::Quad(pts) => {
                for v in pts.iter_mut() {
                    *v *= factor;
                }
            }
            Curve::Cubic(pts) => {
                for v in pts.iter_mut() {
                    *v *= factor;
                }
            }
            Curve::Close => {}
        }
    }
}

fn apply_uniform_scale_overrides(
    doc: &Document,
    component_id: &str,
    factor: f64,
    overrides: &mut Overrides,
) {
    let Ok(desc) = descendants(doc, component_id) else {
        return;
    };
    let clamp =
        |v: f64, lo: f64, hi: f64| -> f64 { if v.is_finite() { v.clamp(lo, hi) } else { lo } };
    let mut targets: Vec<(String, String, bool)> = Vec::with_capacity(desc.len() + 1);
    targets.push(("$root".into(), component_id.to_string(), true));
    for d in desc {
        let key = doc
            .nodes
            .get(&d)
            .and_then(|n| n.component_key.as_ref())
            .cloned()
            .unwrap_or_else(|| d.clone());
        targets.push((key, d, false));
    }
    for (path, tid, is_root) in targets {
        if overrides.len() >= 2048 && !overrides.contains_key(&path) {
            break;
        }
        let Some(tpl) = doc.nodes.get(&tid) else {
            continue;
        };
        let entry = overrides.entry(path).or_default();
        if !is_root {
            if !entry.contains_key("width") {
                entry.insert("width".into(), json!(clamp(tpl.width * factor, 0.01, 1e7)));
            }
            if !entry.contains_key("height") {
                entry.insert(
                    "height".into(),
                    json!(clamp(tpl.height * factor, 0.01, 1e7)),
                );
            }
            if !entry.contains_key("transform") {
                let mut t = tpl.transform;
                t.0[4] = clamp(t.0[4] * factor, -1e7, 1e7);
                t.0[5] = clamp(t.0[5] * factor, -1e7, 1e7);
                if t != tpl.transform {
                    entry.insert("transform".into(), serde_json::to_value(t).unwrap());
                }
            }
        }
        if tpl.kind == "text" {
            if !entry.contains_key("fontSize") {
                entry.insert(
                    "fontSize".into(),
                    json!(clamp(tpl.font_size * factor, 1., 4096.)),
                );
            }
            if !entry.contains_key("textStyle")
                && let Some(style) = &tpl.text_style
            {
                let mut s = (**style).clone();
                s.letter_spacing = clamp(s.letter_spacing * factor, -1000., 1000.);
                s.paragraph_spacing = clamp(s.paragraph_spacing * factor, 0., 10000.);
                s.paragraph_indent = clamp(s.paragraph_indent * factor, 0., 10000.);
                if let Some(px) = s.line_height_pixels {
                    s.line_height_pixels = Some(clamp(px * factor, 0.1, 40960.));
                }
                entry.insert("textStyle".into(), serde_json::to_value(s).unwrap());
            }
            if !entry.contains_key("textRuns") && !tpl.text_runs.is_empty() {
                let mut runs = tpl.text_runs.clone();
                for r in runs.iter_mut() {
                    if let Some(fs) = r.font_size {
                        r.font_size = Some(clamp(fs * factor, 1., 4096.));
                    }
                    if let Some(ls) = r.letter_spacing {
                        r.letter_spacing = Some(clamp(ls * factor, -1000., 1000.));
                    }
                }
                entry.insert("textRuns".into(), serde_json::to_value(runs).unwrap());
            }
        }
        if !entry.contains_key("radii") && tpl.radii.iter().any(|&r| r > 0.) {
            let scaled: [f64; 4] = tpl.radii.map(|r| clamp(r * factor, 0., 1e5));
            entry.insert("radii".into(), json!(scaled));
        }
        if !entry.contains_key("cornerRadius") && tpl.corner_radius > 0. {
            entry.insert(
                "cornerRadius".into(),
                json!(clamp(tpl.corner_radius * factor, 0., 1e5)),
            );
        }
        if !entry.contains_key("strokes") && !tpl.strokes.is_empty() {
            let mut strokes = tpl.strokes.clone();
            for s in &mut strokes {
                s.width = clamp(s.width * factor, 0., 10000.);
                s.dash_offset = clamp(s.dash_offset * factor, -1e5, 1e5);
                if !s.dash.is_empty() {
                    let parts: Vec<String> = s
                        .dash
                        .split_whitespace()
                        .filter_map(|p| p.parse::<f64>().ok())
                        .map(|v| format!("{}", clamp(v * factor, 0., 1e5)))
                        .collect();
                    if !parts.is_empty() {
                        s.dash = parts.join(" ");
                    }
                }
            }
            entry.insert("strokes".into(), serde_json::to_value(strokes).unwrap());
        }
        if !entry.contains_key("strokeWeights")
            && let Some(sw) = &tpl.stroke_weights
        {
            let scaled = sw.map(|w| clamp(w * factor, 0., 10000.));
            entry.insert("strokeWeights".into(), json!(scaled));
        }
        if !entry.contains_key("layout")
            && let Some(lay) = &tpl.layout
        {
            let mut l = (**lay).clone();
            l.gap = clamp(l.gap * factor, -1e5, 1e5);
            l.line_gap = clamp(l.line_gap * factor, -1e5, 1e5);
            l.padding = l.padding.map(|p| clamp(p * factor, 0., 1e5));
            entry.insert("layout".into(), serde_json::to_value(l).unwrap());
        }
        if !entry.contains_key("sizing")
            && let Some(sz) = &tpl.sizing
        {
            let mut s = sz.clone();
            let mut changed = false;
            if s.min_width > 0.01 {
                s.min_width = clamp(s.min_width * factor, 0.01, 1e7);
                changed = true;
            }
            if s.min_height > 0.01 {
                s.min_height = clamp(s.min_height * factor, 0.01, 1e7);
                changed = true;
            }
            if s.max_width < 1e7 {
                s.max_width = clamp(s.max_width * factor, s.min_width, 1e7);
                changed = true;
            }
            if s.max_height < 1e7 {
                s.max_height = clamp(s.max_height * factor, s.min_height, 1e7);
                changed = true;
            }
            if changed {
                entry.insert("sizing".into(), crate::layout::override_sizing_value(Some(&s)).expect("validated sizing"));
            }
        }
        if !entry.contains_key("effects") && !tpl.effects.is_empty() {
            let mut effects = tpl.effects.clone();
            for e in &mut effects {
                e.radius = clamp(e.radius * factor, 0., 1000.);
                e.x = clamp(e.x * factor, -10000., 10000.);
                e.y = clamp(e.y * factor, -10000., 10000.);
                e.spread = clamp(e.spread * factor, -1000., 1000.);
            }
            entry.insert("effects".into(), serde_json::to_value(effects).unwrap());
        }
        if !entry.contains_key("network")
            && let Some(net) = &tpl.network
        {
            let scaled = scale_network_for_uniform(net, factor);
            entry.insert("network".into(), serde_json::to_value(scaled).unwrap());
        }
        if !entry.contains_key("vectorGeometry")
            && let Some(vg) = &tpl.vector_geometry
        {
            let mut scaled = (**vg).clone();
            scale_curve_vec(&mut scaled.fill, factor);
            if let Some(ref mut stroke) = scaled.stroke {
                scale_curve_vec(stroke, factor);
            }
            if let Some(ref mut cs) = scaled.corner_source {
                let cs_mut = std::sync::Arc::make_mut(cs);
                cs_mut.network = scale_network_for_uniform(&cs_mut.network, factor);
                for r in &mut cs_mut.radii {
                    *r *= factor;
                }
            }
            entry.insert(
                "vectorGeometry".into(),
                serde_json::to_value(scaled).unwrap(),
            );
        }
    }
}

#[cfg(test)]
mod perf_parity_tests {
    use super::super::document_from_canvas;
    use serde_json::json;
    use std::collections::BTreeMap;

    #[test]
    fn component_set_and_nested_swap_overrides_keep_exact_resolution() {
        let set_prop = json!({"sessionID": 9, "localID": 1});
        let sym_prop = json!({"sessionID": 9, "localID": 2});
        let input = json!({"nodeChanges": [
            {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","name":"Parity"},
            {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","name":"Page","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
            {"guid":{"sessionID":1,"localID":10},"type":"COMPONENT_SET","name":"ButtonSet",
                "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
                "size":{"x":200.,"y":80.},
                "componentPropDefs":[{"id": set_prop, "name": "Title", "type": "TEXT", "initialValue": {"textValue": {"characters": "Go"}}}]},
            {"guid":{"sessionID":1,"localID":11},"type":"SYMBOL","name":"Kind=Primary",
                "parentIndex":{"guid":{"sessionID":1,"localID":10},"position":"a"},
                "size":{"x":100.,"y":40.},
                "componentPropDefs":[{"id": sym_prop, "name": "ShowIcon", "type": "BOOL", "initialValue": {"boolValue": true}}]},
            {"guid":{"sessionID":1,"localID":12},"type":"TEXT","name":"Label",
                "parentIndex":{"guid":{"sessionID":1,"localID":11},"position":"a"},
                "size":{"x":80.,"y":20.},"textData":{"characters":"Go"},
                "componentPropRefs":[
                    {"defID": set_prop, "componentPropNodeField": "TEXT_DATA"},
                    {"defID": sym_prop, "componentPropNodeField": "VISIBLE"}
                ]},
            {"guid":{"sessionID":1,"localID":13},"type":"FRAME","name":"Wrapper",
                "parentIndex":{"guid":{"sessionID":1,"localID":11},"position":"b"},
                "size":{"x":20.,"y":20.}},
            {"guid":{"sessionID":1,"localID":14},"type":"TEXT","name":"DeepLabel",
                "parentIndex":{"guid":{"sessionID":1,"localID":13},"position":"a"},
                "size":{"x":20.,"y":10.},"textData":{"characters":"Sub"},
                "componentPropRefs":[{"defID": set_prop, "componentPropNodeField": "TEXT_DATA"}]},
            {"guid":{"sessionID":1,"localID":20},"type":"INSTANCE","name":"ButtonInst",
                "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"b"},
                "size":{"x":100.,"y":40.},
                "symbolData":{
                    "symbolID":{"sessionID":1,"localID":11},
                    "symbolOverrides":[{
                        "guidPath":{"guids":[{"sessionID":1,"localID":12}]},
                        "textData":{"characters":"Updated"},
                        "opacity": 0.75
                    }]
                }}
        ]});
        let doc = document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
        doc.validate().unwrap();
        let comp = doc.nodes["fig-1-11"].component.as_ref().unwrap();
        let title_prop = &comp.properties["fig-9-1"];
        // Shallowest target (`fig-1-12`) must stay primary, deeper target (`fig-1-14`) in also_targets.
        assert_eq!(title_prop.target_key, "fig-1-12");
        assert_eq!(title_prop.also_targets, vec!["fig-1-14".to_string()]);
        assert_eq!(comp.properties["fig-9-2"].target_key, "fig-1-12");
        let inst = doc.nodes["fig-1-20"].instance.as_ref().unwrap();
        assert_eq!(inst.overrides["fig-1-12"]["text"], json!("Updated"));
        assert_eq!(inst.overrides["fig-1-12"]["opacity"], json!(0.75));
    }
}
