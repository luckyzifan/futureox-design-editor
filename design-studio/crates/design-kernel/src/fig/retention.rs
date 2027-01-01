//! Bounded Futureox `meta.json` retention for properties the FIG wire cannot
//! represent without changing the embedded schema or canvas payload.
use crate::design_system::{DesignSystem, MAX_DOCUMENT_VARIABLE_MODES};
use crate::font::TextParagraph;
use crate::math::Point;
use crate::scene::Document;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

const VARIABLE_COLLECTION_RETENTION_KEY: &str = "futureox_variable_collections";
const VARIABLE_COLLECTION_RETENTION_VERSION: u64 = 1;
const MAX_RETAINED_COLLECTIONS: usize = 128;
const MAX_RETAINED_VARIABLES: usize = 4096;
const MAX_RETAINED_OVERRIDE_VARIABLES: usize = 1024;
const MAX_RETAINED_OVERRIDE_VALUES: usize = 4096;
const MAX_RETAINED_ID_BYTES: usize = 256;
const MAX_RETAINED_MODE_BYTES: usize = 256;
const MAX_RETAINED_VALUE_BYTES: usize = 4096;
const MAX_RETAINED_SERIALIZED_BYTES: usize = 32 * 1024;

#[derive(Clone, Debug)]
enum RetainedOverrideValue {
    Literal(Value),
    Alias(String),
}

struct RetainedCollection {
    original_id: String,
    guid: (u32, u32),
    modes: Option<Vec<String>>,
    extends: Option<String>,
    overrides: BTreeMap<String, BTreeMap<String, RetainedOverrideValue>>,
}

struct RetainedVariable {
    original_id: String,
    guid: (u32, u32),
}

#[derive(Default)]
pub(crate) struct RetainedVariableCollections {
    collections: Vec<RetainedCollection>,
    variables: Vec<RetainedVariable>,
    active_modes: Vec<(String, String)>,
}

#[derive(Clone, Debug)]
struct RetainedNodeProperties {
    path_offset: Option<f64>,
    extrusion: Option<crate::spatial::Extrusion>,
    reverse_flow: Option<bool>,
    stacking_order: Option<Option<crate::layout::StackingOrder>>,
    width: Option<(crate::layout::SizeMode, Option<f64>)>,
    height: Option<(crate::layout::SizeMode, Option<f64>)>,
    baseline_offsets: Option<Vec<Option<f64>>>,
    glass_effects: BTreeMap<usize, (Option<String>, Option<String>)>,
}

#[derive(Default)]
pub(crate) struct FigRetention {
    sketch_analytic_png: bool,
    pub line_box_baselines: BTreeMap<String, String>,
    pub text_weights: BTreeMap<String, Vec<Option<f32>>>,
    pub paragraph_fixed: BTreeMap<String, Vec<(usize, f64, f64, Option<f64>)>>,
    pub effect_flags: BTreeMap<String, String>,
    pub network_handles: BTreeMap<String, BTreeMap<usize, u8>>,
    pub font_sources: BTreeMap<String, crate::design_system::FontSource>,
    pub variable_collections: RetainedVariableCollections,
    pub local_auto_line_heights: BTreeMap<String, f64>,
    node_properties: BTreeMap<String, RetainedNodeProperties>,
    pub animations: Vec<crate::animation::Clip>,
}

fn retained_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_RETAINED_ID_BYTES
        && !value.chars().any(char::is_control)
}

fn retained_mode(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_RETAINED_MODE_BYTES
        && !value.chars().any(char::is_control)
}

fn retained_guid(value: &Value) -> Option<(u32, u32)> {
    let items = value.as_array()?;
    if items.len() != 2 {
        return None;
    }
    let session = items[0].as_u64()?;
    let local = items[1].as_u64()?;
    if session > u64::from(u32::MAX) || local > u64::from(u32::MAX) {
        return None;
    }
    Some((session as u32, local as u32))
}

fn retained_override_value(value: &Value) -> Option<RetainedOverrideValue> {
    match value {
        Value::String(text) if text.len() <= MAX_RETAINED_VALUE_BYTES => {
            Some(RetainedOverrideValue::Literal(value.clone()))
        }
        Value::Bool(_) => Some(RetainedOverrideValue::Literal(value.clone())),
        Value::Number(_)
            if value
                .as_f64()
                .is_some_and(|n| n.is_finite() && n.abs() <= 1e7) =>
        {
            Some(RetainedOverrideValue::Literal(value.clone()))
        }
        Value::Object(map) if map.len() == 1 => {
            let alias = map.get("alias")?.as_str()?;
            retained_identifier(alias).then(|| RetainedOverrideValue::Alias(alias.to_owned()))
        }
        _ => None,
    }
}

fn retained_modes(value: &Value) -> Option<Vec<String>> {
    let items = value.as_array()?;
    if items.is_empty() || items.len() > MAX_DOCUMENT_VARIABLE_MODES {
        return None;
    }
    let mut modes = Vec::with_capacity(items.len());
    for item in items {
        let mode = item.as_str().filter(|mode| retained_mode(mode))?;
        if modes.iter().any(|existing| existing == mode) {
            return None;
        }
        modes.push(mode.to_owned());
    }
    Some(modes)
}

fn parse_variable_collections(meta: &Value) -> RetainedVariableCollections {
    let mut out = RetainedVariableCollections::default();
    let Some(root) = meta
        .get(VARIABLE_COLLECTION_RETENTION_KEY)
        .and_then(Value::as_object)
    else {
        return out;
    };
    if root.get("version").and_then(Value::as_u64) != Some(VARIABLE_COLLECTION_RETENTION_VERSION) {
        return out;
    }
    let mut override_variables = 0usize;
    let mut override_values = 0usize;
    if let Some(collections) = root.get("collections").and_then(Value::as_array) {
        for entry in collections.iter().take(MAX_RETAINED_COLLECTIONS) {
            let Some(object) = entry.as_object() else {
                continue;
            };
            let Some(original_id) = object
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| retained_identifier(id))
            else {
                continue;
            };
            let Some(guid) = object.get("guid").and_then(retained_guid) else {
                continue;
            };
            if out
                .collections
                .iter()
                .any(|existing| existing.original_id == original_id || existing.guid == guid)
            {
                continue;
            }
            let modes = object.get("modes").and_then(retained_modes);
            let extends = object
                .get("extends")
                .and_then(Value::as_str)
                .filter(|id| retained_identifier(id))
                .map(str::to_owned);
            let mut overrides: BTreeMap<String, BTreeMap<String, RetainedOverrideValue>> =
                BTreeMap::new();
            if let Some(map) = object.get("overrides").and_then(Value::as_object) {
                for (variable_id, mode_map) in map {
                    if override_variables >= MAX_RETAINED_OVERRIDE_VARIABLES {
                        break;
                    }
                    if !retained_identifier(variable_id) {
                        continue;
                    }
                    let Some(mode_map) = mode_map.as_object() else {
                        continue;
                    };
                    let mut parsed_modes = BTreeMap::new();
                    for (mode, value) in mode_map.iter().take(MAX_DOCUMENT_VARIABLE_MODES) {
                        if override_values >= MAX_RETAINED_OVERRIDE_VALUES {
                            break;
                        }
                        if !retained_mode(mode) {
                            continue;
                        }
                        let Some(parsed) = retained_override_value(value) else {
                            continue;
                        };
                        parsed_modes.insert(mode.clone(), parsed);
                        override_values += 1;
                    }
                    if parsed_modes.is_empty() {
                        continue;
                    }
                    overrides.insert(variable_id.clone(), parsed_modes);
                    override_variables += 1;
                }
            }
            out.collections.push(RetainedCollection {
                original_id: original_id.to_owned(),
                guid,
                modes,
                extends,
                overrides,
            });
        }
    }
    if let Some(variables) = root.get("variables").and_then(Value::as_array) {
        for entry in variables.iter().take(MAX_RETAINED_VARIABLES) {
            let Some(items) = entry.as_array().filter(|items| items.len() == 2) else {
                continue;
            };
            let Some(original_id) = items[0].as_str().filter(|id| retained_identifier(id)) else {
                continue;
            };
            let Some(guid) = retained_guid(&items[1]) else {
                continue;
            };
            if out
                .variables
                .iter()
                .any(|existing| existing.original_id == original_id || existing.guid == guid)
            {
                continue;
            }
            out.variables.push(RetainedVariable {
                original_id: original_id.to_owned(),
                guid,
            });
        }
    }
    if let Some(active_modes) = root.get("activeModes").and_then(Value::as_object) {
        for (collection_id, mode) in active_modes.iter().take(MAX_RETAINED_COLLECTIONS) {
            if !retained_identifier(collection_id) {
                continue;
            }
            let Some(mode) = mode.as_str().filter(|mode| retained_mode(mode)) else {
                continue;
            };
            if out
                .active_modes
                .iter()
                .any(|(existing, _)| existing == collection_id)
            {
                continue;
            }
            out.active_modes
                .push((collection_id.clone(), mode.to_owned()));
        }
    }
    out
}

/// Build bounded meta retention for extended variable collections, sparse
/// overrides (including alias overrides), active modes, and the original
/// collection/variable IDs behind the exported GUIDs.
pub(crate) fn build_variable_collection_retention(
    doc: &Document,
    col_guids: &std::collections::HashMap<String, (u32, u32)>,
    var_guids: &std::collections::HashMap<String, (u32, u32)>,
) -> Result<Option<Value>, ()> {
    let Some(system) = &doc.design_system else {
        return Ok(None);
    };
    let has_extended = system.collections.values().any(|collection| {
        collection.extends_collection_id.is_some() || !collection.overrides.is_empty()
    });
    let has_active_mode = system.active_modes.iter().any(|(id, mode)| {
        system
            .collections
            .get(id)
            .is_some_and(|collection| mode != &collection.default_mode)
    });
    if !(has_extended || has_active_mode) {
        return Ok(None);
    }
    if system.collections.len() > MAX_RETAINED_COLLECTIONS
        || system.variables.len() > MAX_RETAINED_VARIABLES
    {
        return Err(());
    }
    let mut override_variables = 0usize;
    let mut override_values = 0usize;
    let mut collections = Vec::with_capacity(system.collections.len());
    for (collection_id, collection) in &system.collections {
        if !retained_identifier(collection_id)
            || collection.modes.len() > MAX_DOCUMENT_VARIABLE_MODES
            || collection.modes.iter().any(|mode| !retained_mode(mode))
        {
            return Err(());
        }
        let Some(&(session, local)) = col_guids.get(collection_id) else {
            return Err(());
        };
        let mut object = Map::new();
        object.insert("id".into(), Value::String(collection_id.clone()));
        object.insert("guid".into(), json!([session, local]));
        object.insert("modes".into(), json!(collection.modes));
        if let Some(parent) = &collection.extends_collection_id {
            if !retained_identifier(parent) || !system.collections.contains_key(parent) {
                return Err(());
            }
            object.insert("extends".into(), Value::String(parent.clone()));
        }
        if !collection.overrides.is_empty() {
            let mut overrides = Map::new();
            for (variable_id, mode_map) in &collection.overrides {
                if !retained_identifier(variable_id)
                    || !system.variables.contains_key(variable_id)
                    || mode_map.is_empty()
                    || mode_map.len() > MAX_DOCUMENT_VARIABLE_MODES
                {
                    return Err(());
                }
                override_variables += 1;
                if override_variables > MAX_RETAINED_OVERRIDE_VARIABLES {
                    return Err(());
                }
                let mut parsed_modes = Map::new();
                for (mode, value) in mode_map {
                    if !retained_mode(mode)
                        || !collection.modes.iter().any(|existing| existing == mode)
                        || retained_override_value(value).is_none()
                    {
                        return Err(());
                    }
                    if let Some(alias) = value
                        .as_object()
                        .and_then(|map| map.get("alias"))
                        .and_then(Value::as_str)
                        && !system.variables.contains_key(alias)
                    {
                        return Err(());
                    }
                    override_values += 1;
                    if override_values > MAX_RETAINED_OVERRIDE_VALUES {
                        return Err(());
                    }
                    parsed_modes.insert(mode.clone(), value.clone());
                }
                overrides.insert(variable_id.clone(), Value::Object(parsed_modes));
            }
            object.insert("overrides".into(), Value::Object(overrides));
        }
        collections.push(Value::Object(object));
    }
    let mut variables = Vec::with_capacity(system.variables.len());
    for variable_id in system.variables.keys() {
        if !retained_identifier(variable_id) {
            return Err(());
        }
        let Some(&(session, local)) = var_guids.get(variable_id) else {
            return Err(());
        };
        variables.push(json!([variable_id, [session, local]]));
    }
    let mut active_modes = Map::new();
    for (collection_id, mode) in &system.active_modes {
        let Some(collection) = system.collections.get(collection_id) else {
            continue;
        };
        if mode == &collection.default_mode {
            continue;
        }
        if !retained_identifier(collection_id)
            || !retained_mode(mode)
            || !collection.modes.iter().any(|existing| existing == mode)
        {
            return Err(());
        }
        active_modes.insert(collection_id.clone(), Value::String(mode.clone()));
    }
    let value = Value::Object(Map::from_iter([
        (
            "version".to_owned(),
            json!(VARIABLE_COLLECTION_RETENTION_VERSION),
        ),
        ("collections".to_owned(), Value::Array(collections)),
        ("variables".to_owned(), Value::Array(variables)),
        ("activeModes".to_owned(), Value::Object(active_modes)),
    ]));
    if serde_json::to_vec(&value).map_or(true, |bytes| bytes.len() > MAX_RETAINED_SERIALIZED_BYTES)
    {
        return Err(());
    }
    Ok(Some(value))
}

/// Sketch-only line boxes a Futureox archive retained per node guid key
/// (`sessionID:localID`). Bounded and allow-listed: an unknown value or an
/// oversized map is ignored rather than trusted.
fn retained_line_box_baselines(meta: &Value) -> BTreeMap<String, String> {
    let Some(map) = meta
        .get("futureox_text_line_box_baselines")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    map.iter()
        .filter(|(key, _)| key.len() <= 40 && key.contains(':'))
        .filter_map(|(key, value)| {
            let value = value.as_str()?;
            (matches!(
                value,
                "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
            ) || value == "futureox-default"
                && meta.get("generator").and_then(Value::as_str) == Some("futureox-design"))
            .then(|| (key.clone(), value.to_owned()))
        })
        .take(512)
        .collect()
}

fn retained_weight(value: &Value) -> Option<f32> {
    value
        .as_f64()
        .filter(|value| value.is_finite() && (1. ..=1000.).contains(value))
        .map(|value| value as f32)
}

fn parse_text_weights(meta: &Value) -> BTreeMap<String, Vec<Option<f32>>> {
    let Some(map) = meta.get("futureox_text_weights").and_then(Value::as_object) else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    for (key, value) in map
        .iter()
        .filter(|(key, _)| key.len() <= 40 && key.contains(':'))
        .take(512)
    {
        let Some(items) = value
            .as_array()
            .filter(|items| !items.is_empty() && items.len() <= 65)
        else {
            continue;
        };
        let Some(layer) = retained_weight(&items[0]) else {
            continue;
        };
        let mut weights = Vec::with_capacity(items.len());
        weights.push(Some(layer));
        let mut valid = true;
        for item in &items[1..] {
            if item.is_null() {
                weights.push(None);
            } else if let Some(weight) = retained_weight(item) {
                weights.push(Some(weight));
            } else {
                valid = false;
                break;
            }
        }
        if valid {
            out.insert(key.clone(), weights);
        }
    }
    out
}

fn parse_paragraphs(meta: &Value) -> BTreeMap<String, Vec<(usize, f64, f64, Option<f64>)>> {
    let Some(map) = meta
        .get("futureox_text_paragraph_fixed")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    let mut out: BTreeMap<String, Vec<(usize, f64, f64, Option<f64>)>> = BTreeMap::new();
    let mut count = 0usize;
    for (key, value) in map
        .iter()
        .filter(|(key, _)| key.len() <= 48 && key.matches(':').count() >= 2)
    {
        if count >= 1024 {
            break;
        }
        let Some((node_key, run_key)) = key.rsplit_once(':') else {
            continue;
        };
        let Ok(run_index) = run_key.parse::<usize>() else {
            continue;
        };
        let Value::Array(items) = value else {
            continue;
        };
        if items.len() != 2 && items.len() != 3 {
            continue;
        }
        let Some(minimum) = items[0]
            .as_f64()
            .filter(|v| v.is_finite() && (0. ..=10000.).contains(v))
        else {
            continue;
        };
        let Some(maximum) = items[1]
            .as_f64()
            .filter(|v| v.is_finite() && (0. ..=10000.).contains(v))
        else {
            continue;
        };
        if maximum > 0. && minimum > maximum {
            continue;
        }
        let run_line_height = if items.len() == 3 {
            let Some(height) = items[2]
                .as_f64()
                .filter(|v| v.is_finite() && (0.1..=10.).contains(v))
            else {
                continue;
            };
            Some(height)
        } else {
            None
        };
        out.entry(node_key.to_owned()).or_default().push((
            run_index,
            minimum,
            maximum,
            run_line_height,
        ));
        count += 1;
    }
    out
}

fn parse_effect_flags(meta: &Value) -> BTreeMap<String, String> {
    let Some(map) = meta.get("futureox_effect_flags").and_then(Value::as_object) else {
        return BTreeMap::new();
    };
    map.iter()
        .filter(|(key, _)| key.len() <= 48 && key.matches(':').count() >= 2)
        .filter_map(|(key, value)| {
            let flags = value.as_str()?;
            (flags.len() <= 8
                && flags
                    .chars()
                    .all(|ch| matches!(ch, 'b' | 'k' | 'o' | 't' | 'f' | 'n')))
            .then(|| (key.clone(), flags.to_owned()))
        })
        .take(1024)
        .collect()
}

fn parse_network_handles(meta: &Value) -> BTreeMap<String, BTreeMap<usize, u8>> {
    let Some(map) = meta
        .get("futureox_network_handles")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    let mut total = 0usize;
    for (key, value) in map
        .iter()
        .filter(|(key, _)| key.len() <= 40 && key.contains(':'))
        .take(512)
    {
        let Some(edges) = value.as_object() else {
            continue;
        };
        let mut parsed = BTreeMap::new();
        for (edge_key, bits) in edges {
            if total >= 2048 {
                break;
            }
            let Ok(index) = edge_key.parse::<usize>() else {
                continue;
            };
            let Some(bits) = bits
                .as_u64()
                .filter(|bits| (1..=3).contains(bits))
                .map(|bits| bits as u8)
            else {
                continue;
            };
            parsed.insert(index, bits);
            total += 1;
        }
        if !parsed.is_empty() {
            out.insert(key.clone(), parsed);
        }
    }
    out
}

fn parse_font_sources(meta: &Value) -> BTreeMap<String, crate::design_system::FontSource> {
    let Some(map) = meta.get("futureox_font_sources").and_then(Value::as_object) else {
        return BTreeMap::new();
    };
    let valid_digest =
        |value: &str| value.len() == 40 && value.bytes().all(|byte| byte.is_ascii_hexdigit());
    let mut out = BTreeMap::new();
    for (key, value) in map
        .iter()
        .filter(|(key, _)| key.len() <= 40 && key.contains(':'))
        .take(512)
    {
        let Some(value) = value.as_object() else {
            continue;
        };
        let style = value
            .get("style")
            .and_then(Value::as_str)
            .filter(|style| !style.trim().is_empty() && style.len() <= 200);
        let digest = value
            .get("digest")
            .and_then(Value::as_str)
            .filter(|digest| valid_digest(digest))
            .map(str::to_owned);
        let mut runs = BTreeMap::new();
        if let Some(values) = value.get("runs").and_then(Value::as_object) {
            for (index, name) in values {
                if index.parse::<usize>().is_ok()
                    && let Some(name) = name
                        .as_str()
                        .filter(|name| !name.trim().is_empty() && name.len() <= 200)
                {
                    runs.insert(index.clone(), name.to_owned());
                }
            }
        }
        let mut run_digests = BTreeMap::new();
        if let Some(values) = value.get("runDigests").and_then(Value::as_object) {
            for (index, digest) in values {
                if runs.contains_key(index)
                    && let Some(digest) = digest.as_str().filter(|digest| valid_digest(digest))
                {
                    run_digests.insert(index.clone(), digest.to_owned());
                }
            }
        }
        if digest.is_none() && run_digests.is_empty() {
            continue;
        }
        if digest.is_some() && style.is_none() {
            continue;
        }
        out.insert(
            key.clone(),
            crate::design_system::FontSource {
                style: style.map(str::to_owned),
                runs,
                resolved: Default::default(),
                digest,
                run_digests,
            },
        );
    }
    out
}

fn imported_id_for_guid((session, local): (u32, u32)) -> String {
    format!("fig-{session}-{local}")
}

/// Resolve desired old->new IDs into a collision-free simultaneous rename map.
/// Conflicting entries fall back to their imported identity ID so a malformed
/// sidecar can never merge or overwrite an existing collection or variable.
fn resolve_rename_map(
    existing: &BTreeSet<String>,
    desired: &[(String, String)],
) -> BTreeMap<String, String> {
    let mut tentative = BTreeMap::new();
    for (old, wanted) in desired {
        if existing.contains(old) && !tentative.contains_key(old) {
            tentative.insert(old.clone(), wanted.clone());
        }
    }
    loop {
        let mut changed = false;
        let mut owners: BTreeMap<String, String> = BTreeMap::new();
        let olds: Vec<String> = tentative.keys().cloned().collect();
        for old in olds {
            let wanted = tentative[&old].clone();
            if let Some(previous) = owners.get(&wanted) {
                if previous != &old {
                    tentative.insert(old.clone(), old);
                    changed = true;
                }
            } else {
                owners.insert(wanted, old);
            }
        }
        for (old, wanted) in tentative.clone() {
            if wanted != old
                && existing.contains(&wanted)
                && !tentative
                    .get(&wanted)
                    .is_some_and(|target| target != &wanted)
            {
                tentative.insert(old.clone(), old);
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    tentative
}

fn resolve_override_value(
    color_management: Option<crate::color::ColorSettings>,
    system: &DesignSystem,
    origin_to_final: &BTreeMap<String, String>,
    kind: &str,
    retained: &RetainedOverrideValue,
) -> Option<Value> {
    match retained {
        RetainedOverrideValue::Alias(target) => {
            let final_target = origin_to_final.get(target)?;
            let target_variable = system.variables.get(final_target)?;
            (target_variable.kind == kind).then(|| json!({ "alias": final_target.clone() }))
        }
        RetainedOverrideValue::Literal(value) => match kind {
            "color" => value
                .as_str()
                .filter(|color| crate::color::pixel(color_management, color, 1.).is_ok())
                .map(|_| value.clone()),
            "number" => value
                .as_f64()
                .filter(|number| number.is_finite() && number.abs() <= 1e7)
                .map(|_| value.clone()),
            "timing" => value
                .as_f64()
                .filter(|number| number.is_finite() && (0. ..=1e7).contains(number))
                .map(|_| value.clone()),
            "easing" => value
                .as_str()
                .filter(|curve| crate::prototype::valid_variable_easing(curve))
                .map(|_| value.clone()),
            "boolean" => value.is_boolean().then(|| value.clone()),
            "string" => value
                .as_str()
                .filter(|text| text.len() <= 100000)
                .map(|_| value.clone()),
            _ => None,
        },
    }
}

fn remap_variable_reference(map: &BTreeMap<String, String>, reference: &mut String) {
    if let Some(mapped) = map.get(reference.as_str()) {
        *reference = mapped.clone();
    }
}

fn remap_expr_variables(
    expr: &mut crate::prototype_logic::Expr,
    variables: &BTreeMap<String, String>,
) {
    use crate::prototype_logic::Expr;
    match expr {
        Expr::Literal { .. } => {}
        Expr::Variable { id } => remap_variable_reference(variables, id),
        Expr::Unary { arg, .. } => remap_expr_variables(arg, variables),
        Expr::Binary { left, right, .. } => {
            remap_expr_variables(left, variables);
            remap_expr_variables(right, variables);
        }
        Expr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            remap_expr_variables(cond, variables);
            remap_expr_variables(then_expr, variables);
            remap_expr_variables(else_expr, variables);
        }
        Expr::Call { args, .. } => {
            for arg in args {
                remap_expr_variables(arg, variables);
            }
        }
    }
}

fn remap_prototype_action(
    action: &mut crate::prototype::Action,
    collections: &BTreeMap<String, String>,
    variables: &BTreeMap<String, String>,
) {
    if action.kind == "set-variable"
        && let Some(target) = action.target.as_mut()
    {
        if action.target_variable_set_id.is_some() {
            remap_variable_reference(collections, target);
        } else {
            remap_variable_reference(variables, target);
        }
    }
    if let Some(variable) = action.target_variable.as_mut() {
        remap_variable_reference(variables, variable);
    }
    if let Some(collection) = action.target_variable_set_id.as_mut() {
        remap_variable_reference(collections, collection);
    }
    if let Some(key) = action.target_variable_set_key.as_mut() {
        remap_variable_reference(collections, key);
    }
    if let Some(duration) = action.transition_duration_var.as_mut() {
        remap_variable_reference(variables, duration);
    }
    if let Some(easing) = action.transition_easing_var.as_mut() {
        remap_variable_reference(variables, easing);
    }
    if let Some(Value::Object(data)) = action.target_variable_data.as_mut()
        && let Some(Value::String(id)) = data.get_mut("id")
    {
        remap_variable_reference(variables, id);
    }
    if let Some(expr) = action.expression.as_mut() {
        remap_expr_variables(expr, variables);
    }
    if let Some(expr) = action.link_param.as_mut() {
        remap_expr_variables(expr, variables);
    }
    if let Some(actions) = action.then_actions.as_mut() {
        for action in actions {
            remap_prototype_action(action, collections, variables);
        }
    }
    for branch in &mut action.else_if_branches {
        remap_expr_variables(&mut branch.condition, variables);
        for action in &mut branch.actions {
            remap_prototype_action(action, collections, variables);
        }
    }
    if let Some(actions) = action.else_actions.as_mut() {
        for action in actions {
            remap_prototype_action(action, collections, variables);
        }
    }
}

fn remap_prototype_references(
    prototype: &mut crate::prototype::Prototype,
    collections: &BTreeMap<String, String>,
    variables: &BTreeMap<String, String>,
) {
    for interactions in prototype.interactions.values_mut() {
        for interaction in interactions {
            if let Some(condition) = interaction.condition.as_mut() {
                remap_variable_reference(variables, &mut condition.variable);
            }
            for action in &mut interaction.actions {
                remap_prototype_action(action, collections, variables);
            }
            if let Some(actions) = interaction.end_actions.as_mut() {
                for action in actions {
                    remap_prototype_action(action, collections, variables);
                }
            }
        }
    }
}

fn apply_variable_collections(doc: &mut Document, retained: &RetainedVariableCollections) {
    if retained.collections.is_empty()
        && retained.variables.is_empty()
        && retained.active_modes.is_empty()
    {
        return;
    }
    let Some(system) = doc.design_system.as_ref() else {
        return;
    };
    let existing_collections: BTreeSet<String> = system.collections.keys().cloned().collect();
    let existing_variables: BTreeSet<String> = system.variables.keys().cloned().collect();
    let mut collection_desired = Vec::new();
    let mut origin_to_final_collection = BTreeMap::new();
    for entry in &retained.collections {
        let imported = imported_id_for_guid(entry.guid);
        if !existing_collections.contains(&imported) {
            continue;
        }
        if origin_to_final_collection
            .get(&entry.original_id)
            .is_some_and(|existing| existing != &imported)
        {
            continue;
        }
        collection_desired.push((imported.clone(), entry.original_id.clone()));
        origin_to_final_collection.insert(entry.original_id.clone(), imported);
    }
    let collection_rename = resolve_rename_map(&existing_collections, &collection_desired);
    for final_id in origin_to_final_collection.values_mut() {
        if let Some(mapped) = collection_rename.get(final_id.as_str()) {
            *final_id = mapped.clone();
        }
    }

    let mut variable_desired = Vec::new();
    let mut origin_to_final_variable = BTreeMap::new();
    for entry in &retained.variables {
        let imported = imported_id_for_guid(entry.guid);
        if !existing_variables.contains(&imported) {
            continue;
        }
        if origin_to_final_variable
            .get(&entry.original_id)
            .is_some_and(|existing| existing != &imported)
        {
            continue;
        }
        variable_desired.push((imported.clone(), entry.original_id.clone()));
        origin_to_final_variable.insert(entry.original_id.clone(), imported);
    }
    let imported_renames: BTreeMap<String, String> = variable_desired.iter().cloned().collect();
    for existing in &existing_variables {
        let Some((base, suffix)) = existing.split_once("#fig-opacity") else {
            continue;
        };
        if let Some(original) = imported_renames.get(base) {
            variable_desired.push((existing.clone(), format!("{original}#fig-opacity{suffix}")));
        }
    }
    let variable_rename = resolve_rename_map(&existing_variables, &variable_desired);
    for final_id in origin_to_final_variable.values_mut() {
        if let Some(mapped) = variable_rename.get(final_id.as_str()) {
            *final_id = mapped.clone();
        }
    }

    let mut candidate = system.clone();
    let mut renamed_collections = BTreeMap::new();
    for (old_id, mut collection) in std::mem::take(&mut candidate.collections) {
        let final_id = collection_rename
            .get(old_id.as_str())
            .cloned()
            .unwrap_or_else(|| old_id.clone());
        if let Some(parent) = collection.extends_collection_id.take() {
            collection.extends_collection_id = Some(
                collection_rename
                    .get(parent.as_str())
                    .cloned()
                    .unwrap_or(parent),
            );
        }
        if !collection.overrides.is_empty() {
            let mut remapped = BTreeMap::new();
            for (variable_id, modes) in std::mem::take(&mut collection.overrides) {
                let final_variable = variable_rename
                    .get(variable_id.as_str())
                    .cloned()
                    .unwrap_or(variable_id);
                remapped.insert(final_variable, modes);
            }
            collection.overrides = remapped;
        }
        renamed_collections.insert(final_id, collection);
    }
    candidate.collections = renamed_collections;
    let mut renamed_variables = BTreeMap::new();
    for (old_id, mut variable) in std::mem::take(&mut candidate.variables) {
        let final_id = variable_rename
            .get(old_id.as_str())
            .cloned()
            .unwrap_or_else(|| old_id.clone());
        variable.collection = collection_rename
            .get(variable.collection.as_str())
            .cloned()
            .unwrap_or(variable.collection);
        for value in variable.values.values_mut() {
            if let Some(alias) = value.get("alias").and_then(Value::as_str)
                && let Some(mapped) = variable_rename.get(alias)
            {
                *value = json!({ "alias": mapped });
            }
        }
        renamed_variables.insert(final_id, variable);
    }
    candidate.variables = renamed_variables;
    let old_active_modes = std::mem::take(&mut candidate.active_modes);
    for (collection_id, mode) in old_active_modes {
        let final_id = collection_rename
            .get(collection_id.as_str())
            .cloned()
            .unwrap_or(collection_id);
        candidate.active_modes.insert(final_id, mode);
    }
    for style in candidate.styles.values_mut() {
        for variable_id in style.bindings.values_mut() {
            remap_variable_reference(&variable_rename, variable_id);
        }
    }

    // Restore original mode order only when it names exactly the imported modes.
    for entry in &retained.collections {
        let Some(final_id) = origin_to_final_collection.get(&entry.original_id) else {
            continue;
        };
        let Some(modes) = &entry.modes else {
            continue;
        };
        let Some(collection) = candidate.collections.get_mut(final_id) else {
            continue;
        };
        if modes.len() == collection.modes.len()
            && collection.default_mode.len() > 0
            && modes.contains(&collection.default_mode)
            && modes
                .iter()
                .all(|mode| collection.modes.iter().any(|existing| existing == mode))
            && collection
                .modes
                .iter()
                .all(|mode| modes.iter().any(|existing| existing == mode))
        {
            collection.modes = modes.clone();
        }
    }

    // Restore inheritance links one at a time, rejecting cycles, missing
    // parents, and chains deeper than the existing inheritance validator allows.
    for entry in &retained.collections {
        let Some(parent_original) = &entry.extends else {
            continue;
        };
        let Some(child_final) = origin_to_final_collection.get(&entry.original_id) else {
            continue;
        };
        let Some(parent_final) = origin_to_final_collection.get(parent_original) else {
            continue;
        };
        if child_final == parent_final || !candidate.collections.contains_key(parent_final) {
            continue;
        }
        let Some(collection) = candidate.collections.get_mut(child_final) else {
            continue;
        };
        let previous = collection.extends_collection_id.take();
        collection.extends_collection_id = Some(parent_final.clone());
        if crate::design_system::validate_collection_inheritance(&candidate).is_err() {
            if let Some(collection) = candidate.collections.get_mut(child_final) {
                collection.extends_collection_id = previous;
            }
        }
    }

    // Restore sparse overrides only on valid inheritance chains, validating
    // target membership, mode names, typed literals, aliases, and cycles.
    for entry in &retained.collections {
        if entry.overrides.is_empty() {
            continue;
        }
        let Some(child_final) = origin_to_final_collection.get(&entry.original_id) else {
            continue;
        };
        let Ok(chain) = crate::design_system::collection_inheritance_chain(&candidate, child_final)
        else {
            continue;
        };
        if chain.len() < 2 {
            continue;
        }
        let ancestors: BTreeSet<String> = chain
            .iter()
            .skip(1)
            .map(|collection| (*collection).to_owned())
            .collect();
        let Some(child_modes) = candidate
            .collections
            .get(child_final)
            .map(|collection| collection.modes.clone())
        else {
            continue;
        };
        for (variable_original, mode_map) in &entry.overrides {
            let Some(variable_final) = origin_to_final_variable.get(variable_original) else {
                continue;
            };
            let Some(variable) = candidate.variables.get(variable_final) else {
                continue;
            };
            if !ancestors.contains(&variable.collection) {
                continue;
            }
            let kind = variable.kind.clone();
            for (mode, retained_value) in mode_map {
                if !child_modes.iter().any(|existing| existing == mode) {
                    continue;
                }
                let Some(value) = resolve_override_value(
                    doc.color_management,
                    &candidate,
                    &origin_to_final_variable,
                    &kind,
                    retained_value,
                ) else {
                    continue;
                };
                let Some(collection) = candidate.collections.get_mut(child_final) else {
                    break;
                };
                let previous = collection
                    .overrides
                    .get(variable_final)
                    .and_then(|modes| modes.get(mode))
                    .cloned();
                collection
                    .overrides
                    .entry(variable_final.clone())
                    .or_default()
                    .insert(mode.clone(), value);
                if crate::design_system::validate_collection_inheritance(&candidate).is_err() {
                    if let Some(collection) = candidate.collections.get_mut(child_final)
                        && let Some(modes) = collection.overrides.get_mut(variable_final)
                    {
                        match previous {
                            Some(previous) => {
                                modes.insert(mode.clone(), previous);
                            }
                            None => {
                                modes.remove(mode);
                            }
                        }
                        if modes.is_empty() {
                            collection.overrides.remove(variable_final);
                        }
                    }
                }
            }
        }
    }

    for (collection_original, mode) in &retained.active_modes {
        let Some(collection_final) = origin_to_final_collection.get(collection_original) else {
            continue;
        };
        let Some(collection) = candidate.collections.get(collection_final) else {
            continue;
        };
        if collection.modes.iter().any(|existing| existing == mode) {
            candidate
                .active_modes
                .insert(collection_final.clone(), mode.clone());
        }
    }

    if crate::design_system::validate_collection_inheritance(&candidate).is_err() {
        return;
    }
    for (collection_id, mode) in &candidate.active_modes {
        if !candidate
            .collections
            .get(collection_id)
            .is_some_and(|collection| collection.modes.iter().any(|existing| existing == mode))
        {
            return;
        }
    }
    for variable in candidate.variables.values() {
        if !candidate
            .collections
            .get(&variable.collection)
            .is_some_and(|collection| collection.modes.len() == variable.values.len())
        {
            return;
        }
    }

    doc.design_system = Some(candidate);
    for node in doc.nodes.values_mut() {
        for variable_id in node.bindings.values_mut() {
            remap_variable_reference(&variable_rename, variable_id);
        }
        if !node.variable_modes.is_empty() {
            let old = std::mem::take(&mut node.variable_modes);
            for (collection_id, mode) in old {
                let final_id = collection_rename
                    .get(collection_id.as_str())
                    .cloned()
                    .unwrap_or(collection_id);
                node.variable_modes.insert(final_id, mode);
            }
        }
        let Some(instance) = node.instance.as_mut() else {
            continue;
        };
        for fields in instance.overrides.values_mut() {
            if let Some(Value::Object(bindings)) = fields.get_mut("bindings") {
                for value in bindings.values_mut() {
                    if let Some(variable_id) = value.as_str()
                        && let Some(mapped) = variable_rename.get(variable_id)
                    {
                        *value = Value::String(mapped.clone());
                    }
                }
            }
            if let Some(Value::Object(modes)) = fields.get_mut("variableModes") {
                let old = std::mem::take(modes);
                for (collection_id, mode) in old {
                    let final_id = collection_rename
                        .get(collection_id.as_str())
                        .cloned()
                        .unwrap_or(collection_id);
                    modes.insert(final_id, mode);
                }
            }
        }
    }
    for page in &mut doc.pages {
        if page.variable_modes.is_empty() {
            continue;
        }
        let old = std::mem::take(&mut page.variable_modes);
        for (collection_id, mode) in old {
            let final_id = collection_rename
                .get(collection_id.as_str())
                .cloned()
                .unwrap_or(collection_id);
            page.variable_modes.insert(final_id, mode);
        }
    }
    if let Some(prototype) = doc.prototype.as_mut() {
        remap_prototype_references(prototype, &collection_rename, &variable_rename);
    }
}

fn parse_local_auto_line_heights(meta: &Value) -> BTreeMap<String, f64> {
    if meta.get("generator").and_then(Value::as_str) != Some("futureox-design") {
        return BTreeMap::new();
    }
    let Some(map) = meta
        .get("futureox_local_auto_line_heights")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    map.iter()
        .take(512)
        .filter_map(|(key, raw)| {
            let (session, local) = key.split_once(':')?;
            if key.len() > 40 || session.parse::<u32>().is_err() || local.parse::<u32>().is_err() {
                return None;
            }
            let ratio = raw.as_f64().filter(|v| (0.1..=10.0).contains(v))?;
            Some((key.clone(), ratio))
        })
        .collect()
}

fn parse_size_mode(value: &Value) -> Option<crate::layout::SizeMode> {
    Some(match value.as_str()? {
        "fixed" => crate::layout::SizeMode::Fixed,
        "hug" => crate::layout::SizeMode::Hug,
        "fill" => crate::layout::SizeMode::Fill,
        "relative" => crate::layout::SizeMode::Relative,
        _ => return None,
    })
}

fn parse_relative_ratio(value: Option<&Value>) -> Result<Option<f64>, ()> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_f64()
            .filter(|ratio| ratio.is_finite() && (0. ..=100.).contains(ratio))
            .map(Some)
            .ok_or(()),
    }
}

fn parse_node_properties(meta: &Value) -> BTreeMap<String, RetainedNodeProperties> {
    let Some(map) = meta
        .get("futureox_node_properties")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    for (key, value) in map
        .iter()
        .filter(|(key, _)| {
            key.len() <= 40
                && key.split_once(':').is_some_and(|(session, local)| {
                    session.parse::<u32>().is_ok() && local.parse::<u32>().is_ok()
                })
        })
        .take(4096)
    {
        let Some(fields) = value.as_object() else {
            continue;
        };
        let mut parsed = RetainedNodeProperties {
            path_offset: None,
            extrusion: None,
            reverse_flow: None,
            stacking_order: None,
            width: None,
            height: None,
            baseline_offsets: None,
            glass_effects: BTreeMap::new(),
        };
        if let Some(offset) = fields
            .get("pathOffset")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && v.abs() <= 10000.)
        {
            parsed.path_offset = Some(offset);
        }
        if let Some(extrusion) = fields.get("extrusion")
            && let Ok(extrusion) =
                serde_json::from_value::<crate::spatial::Extrusion>(extrusion.clone())
            && extrusion.depth.is_finite()
            && (0. ..=2000.).contains(&extrusion.depth)
            && extrusion
                .lighting
                .is_none_or(|v| v.is_finite() && (0. ..=1.).contains(&v))
            && extrusion
                .color
                .as_deref()
                .is_none_or(|c| c.len() <= 256 && !c.chars().any(char::is_control))
        {
            parsed.extrusion = Some(extrusion);
        }
        if let Some(reverse) = fields.get("reverseFlow").and_then(Value::as_bool) {
            parsed.reverse_flow = Some(reverse);
        }
        if let Some(order) = fields.get("stackingOrder") {
            parsed.stacking_order = match order {
                Value::Null => Some(None),
                Value::String(name) => match name.as_str() {
                    "first-on-top" => Some(Some(crate::layout::StackingOrder::FirstOnTop)),
                    "last-on-top" => Some(Some(crate::layout::StackingOrder::LastOnTop)),
                    _ => None,
                },
                _ => None,
            };
        }
        if let Some(sizing) = fields.get("sizing").and_then(Value::as_object) {
            if let Some(width) = sizing.get("width").and_then(parse_size_mode) {
                let ratio = parse_relative_ratio(sizing.get("widthRatio"));
                if let Ok(ratio) = ratio
                    && (width != crate::layout::SizeMode::Relative || ratio.is_some())
                {
                    parsed.width = Some((width, ratio));
                }
            }
            if let Some(height) = sizing.get("height").and_then(parse_size_mode) {
                let ratio = parse_relative_ratio(sizing.get("heightRatio"));
                if let Ok(ratio) = ratio
                    && (height != crate::layout::SizeMode::Relative || ratio.is_some())
                {
                    parsed.height = Some((height, ratio));
                }
            }
        }
        if let Some(items) = fields
            .get("baselineOffsets")
            .and_then(Value::as_array)
            .filter(|items| !items.is_empty() && items.len() <= 4096)
        {
            let mut offsets = Vec::with_capacity(items.len());
            let mut valid = true;
            for item in items {
                if item.is_null() {
                    offsets.push(None);
                } else if let Some(offset) = item
                    .as_f64()
                    .filter(|v| v.is_finite() && v.abs() <= 4096.)
                {
                    offsets.push(Some(offset));
                } else {
                    valid = false;
                    break;
                }
            }
            if valid && offsets.iter().any(Option::is_some) {
                parsed.baseline_offsets = Some(offsets);
            }
        }
        if let Some(glass_map) = fields.get("glassEffects").and_then(Value::as_object) {
            for (idx_key, entry) in glass_map.iter().take(64) {
                let Ok(index) = idx_key.parse::<usize>() else {
                    continue;
                };
                let Some(obj) = entry.as_object() else {
                    continue;
                };
                let material = obj
                    .get("material")
                    .and_then(Value::as_str)
                    .filter(|m| matches!(*m, "clear" | "tinted" | "custom"))
                    .map(str::to_owned);
                let tint_color = obj
                    .get("tintColor")
                    .and_then(Value::as_str)
                    .filter(|c| !c.is_empty() && c.len() <= 256 && !c.chars().any(char::is_control))
                    .map(str::to_owned);
                if material.is_some() || tint_color.is_some() {
                    parsed.glass_effects.insert(index, (material, tint_color));
                }
            }
        }
        if parsed.path_offset.is_some()
            || parsed.extrusion.is_some()
            || parsed.reverse_flow.is_some()
            || parsed.stacking_order.is_some()
            || parsed.width.is_some()
            || parsed.height.is_some()
            || parsed.baseline_offsets.is_some()
            || !parsed.glass_effects.is_empty()
        {
            out.insert(key.clone(), parsed);
        }
    }
    out
}

fn parse_animation_node_key(value: &str) -> Option<String> {
    if value.len() > 48 {
        return None;
    }
    let (session, local) = value.split_once(':')?;
    let session = session.parse::<u32>().ok()?;
    let local = local.parse::<u32>().ok()?;
    Some(format!("fig-{session}-{local}"))
}

fn remap_animation_guids(value: &mut Value) -> bool {
    match value {
        Value::Array(items) => items.iter_mut().all(remap_animation_guids),
        Value::Object(_) => {
            for field in ["pageId", "nodeId", "sourceNodeId"] {
                if value.get(field).is_none() {
                    continue;
                }
                let Some(mapped) = value
                    .get(field)
                    .and_then(Value::as_str)
                    .and_then(parse_animation_node_key)
                else {
                    return false;
                };
                let Some(object) = value.as_object_mut() else {
                    return false;
                };
                object.insert(field.to_owned(), Value::String(mapped));
            }
            let Some(object) = value.as_object_mut() else {
                return true;
            };
            object.values_mut().all(remap_animation_guids)
        }
        _ => true,
    }
}

fn parse_animations(meta: &Value) -> Vec<crate::animation::Clip> {
    if meta.get("generator").and_then(Value::as_str) != Some("futureox-design") {
        return Vec::new();
    }
    let Some(root) = meta.get("futureox_animations").and_then(Value::as_object) else {
        return Vec::new();
    };
    if root.get("version").and_then(Value::as_u64) != Some(1) {
        return Vec::new();
    }
    let Some(entries) = root.get("clips").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut clips = Vec::new();
    let mut ids = BTreeSet::new();
    let mut total_keyframes = 0usize;
    for entry in entries.iter().take(64) {
        let mut value = entry.clone();
        if !value.is_object() || !remap_animation_guids(&mut value) {
            continue;
        }
        let Ok(clip) = serde_json::from_value::<crate::animation::Clip>(value) else {
            continue;
        };
        if clip.id.is_empty() || clip.id.len() > 128 || !ids.insert(clip.id.clone()) {
            continue;
        }
        let frames: usize = clip.tracks.iter().map(|track| track.keyframes.len()).sum();
        if total_keyframes + frames > 16384 {
            break;
        }
        total_keyframes += frames;
        clips.push(clip);
    }
    clips
}

pub(crate) fn parse_fig_retention(meta: &Value) -> FigRetention {
    FigRetention {
        sketch_analytic_png: meta["futureox_sketch_analytic_png"].as_bool() == Some(true),
        line_box_baselines: retained_line_box_baselines(meta),
        text_weights: parse_text_weights(meta),
        paragraph_fixed: parse_paragraphs(meta),
        effect_flags: parse_effect_flags(meta),
        network_handles: parse_network_handles(meta),
        font_sources: parse_font_sources(meta),
        variable_collections: parse_variable_collections(meta),
        local_auto_line_heights: parse_local_auto_line_heights(meta),
        node_properties: parse_node_properties(meta),
        animations: parse_animations(meta),
    }
}

fn node_id(key: &str) -> Option<String> {
    let (session, local) = key.split_once(':')?;
    Some(format!("fig-{session}-{local}"))
}

pub(crate) fn apply_fig_retention(doc: &mut Document, retention: FigRetention) {
    if retention.sketch_analytic_png
        && let Some(receipt) = doc.design_system.as_mut()
            .and_then(|system| system.sketch_containers.get_mut("figDocument"))
            .and_then(Value::as_object_mut)
    {
        receipt.insert(crate::export::SKETCH_ANALYTIC_PNG_KEY.into(), Value::Bool(true));
    }
    apply_variable_collections(doc, &retention.variable_collections);
    for (key, baseline) in &retention.line_box_baselines {
        if let Some(node) = node_id(key).and_then(|id| doc.nodes.get_mut(&id))
            && let Some(style) = node.text_style.as_deref_mut()
        {
            if baseline == "futureox-default" {
                style.line_box_baseline.clear();
            } else {
                style.line_box_baseline = baseline.clone();
            }
        }
    }
    for (key, weights) in &retention.text_weights {
        if let Some(node) = node_id(key).and_then(|id| doc.nodes.get_mut(&id)) {
            if let Some(style) = node.text_style.as_deref_mut()
                && let Some(Some(weight)) = weights.first()
            {
                style.weight = *weight;
            }
            for (index, weight) in weights.iter().skip(1).enumerate() {
                if let Some(run) = node.text_runs.get_mut(index) {
                    run.weight = *weight;
                }
            }
        }
    }
    for (key, entries) in &retention.paragraph_fixed {
        if let Some(node) = node_id(key).and_then(|id| doc.nodes.get_mut(&id)) {
            let defaults = node.text_style.as_deref().cloned().unwrap_or_default();
            for (run_index, minimum, maximum, run_line_height) in entries {
                let Some(run) = node.text_runs.get_mut(*run_index) else {
                    continue;
                };
                let mut paragraph = run.paragraph.clone().unwrap_or_else(|| TextParagraph {
                    align: defaults.align.clone(),
                    spacing: defaults.paragraph_spacing,
                    indent: defaults.paragraph_indent,
                    ..Default::default()
                });
                paragraph.minimum_line_height = *minimum;
                paragraph.maximum_line_height = *maximum;
                run.paragraph = Some(paragraph);
                run.line_height = *run_line_height;
            }
        }
    }
    for (key, flags) in &retention.effect_flags {
        let Some((node_key, effect_index)) = key.rsplit_once(':') else {
            continue;
        };
        let Ok(effect_index) = effect_index.parse::<usize>() else {
            continue;
        };
        let Some(node) = node_id(node_key).and_then(|id| doc.nodes.get_mut(&id)) else {
            continue;
        };
        let Some(effect) = node.effects.get_mut(effect_index) else {
            continue;
        };
        effect.sketch_backdrop = flags.contains('b');
        effect.shadow_knockout = flags.contains('k');
        effect.sketch_shadow_offset = flags.contains('o');
        if flags.contains('t') {
            effect.show_shadow_behind_node = Some(true);
        } else if flags.contains('f') {
            effect.show_shadow_behind_node = Some(false);
        } else if flags.contains('n') {
            effect.show_shadow_behind_node = None;
        }
    }
    for (key, edges) in &retention.network_handles {
        let Some(node) = node_id(key).and_then(|id| doc.nodes.get_mut(&id)) else {
            continue;
        };
        let Some(network) = node.network.clone() else {
            continue;
        };
        let points: BTreeMap<String, Point> = network
            .vertices
            .iter()
            .map(|v| (v.id.clone(), Point::new(v.x, v.y)))
            .collect();
        let mut net = (*network).clone();
        let mut changed = false;
        for (index, bits) in edges {
            let Some(edge) = net.edges.get_mut(*index) else {
                continue;
            };
            let c1_present = bits & 1 != 0;
            let c2_present = bits & 2 != 0;
            if c1_present {
                if edge.c1.is_none()
                    && let Some(point) = points.get(&edge.from)
                {
                    edge.c1 = Some(*point);
                    changed = true;
                }
            } else if edge.c1.is_some() {
                edge.c1 = None;
                changed = true;
            }
            if c2_present {
                if edge.c2.is_none()
                    && let Some(point) = points.get(&edge.to)
                {
                    edge.c2 = Some(*point);
                    changed = true;
                }
            } else if edge.c2.is_some() {
                edge.c2 = None;
                changed = true;
            }
        }
        if changed {
            node.network = Some(std::sync::Arc::new(net));
        }
    }
    for (key, source) in &retention.font_sources {
        let Some(id) = node_id(key) else {
            continue;
        };
        if id.len() > 256 {
            continue;
        }
        let Some(run_count) = doc.nodes.get(&id).map(|node| node.text_runs.len()) else {
            continue;
        };
        let system = doc.design_system.get_or_insert_with(Default::default);
        if !system.font_sources.contains_key(&id) && system.font_sources.len() >= 20_000 {
            continue;
        }
        let entry =
            system
                .font_sources
                .entry(id)
                .or_insert_with(|| crate::design_system::FontSource {
                    style: source
                        .style
                        .as_ref()
                        .filter(|s| !s.is_empty() && s.len() <= 512)
                        .cloned(),
                    runs: source
                        .runs
                        .iter()
                        .filter(|(k, v)| {
                            k.parse::<usize>().is_ok_and(|i| i < run_count)
                                && !v.is_empty()
                                && v.len() <= 512
                        })
                        .take(4096)
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect(),
                    resolved: Default::default(),
                    digest: None,
                    run_digests: BTreeMap::new(),
                });
        if entry.style.is_none()
            && let Some(style) = source
                .style
                .as_ref()
                .filter(|s| !s.is_empty() && s.len() <= 512)
        {
            entry.style = Some(style.clone());
        }
        if entry.style.is_some()
            && let Some(digest) = &source.digest
        {
            entry.digest = Some(digest.clone());
        }
        for (index, digest) in &source.run_digests {
            if !entry.runs.contains_key(index)
                && entry.runs.len() < 4096
                && index.parse::<usize>().is_ok_and(|i| i < run_count)
                && let Some(name) = source
                    .runs
                    .get(index)
                    .filter(|v| !v.is_empty() && v.len() <= 512)
            {
                entry.runs.insert(index.clone(), name.clone());
            }
            if entry.runs.contains_key(index) {
                entry.run_digests.insert(index.clone(), digest.clone());
            }
        }
    }
    for (key, ratio) in &retention.local_auto_line_heights {
        if let Some(node) = node_id(key).and_then(|id| doc.nodes.get_mut(&id))
            && node.kind == "text"
            && let Some(style) = node.text_style.as_deref_mut()
            && style.line_height_auto
            && matches!(style.line_box_baseline.as_str(), "" | "figma-font-metrics")
        {
            style.line_height = *ratio;
            style.line_box_baseline.clear();
        }
    }
    for (key, props) in &retention.node_properties {
        let Some(id) = node_id(key) else { continue };
        let Some(node) = doc.nodes.get_mut(&id) else {
            continue;
        };
        if let Some(offset) = props.path_offset
            && offset != 0.
            && !matches!(
                node.kind.as_str(),
                "text" | "group" | "frame" | "section" | "slice"
            )
        {
            node.path_offset = offset;
        }
        if let Some(extrusion) = &props.extrusion
            && let Some(pose) = node.spatial.as_mut().and_then(|spatial| spatial.pose.as_mut())
        {
            pose.extrusion = Some(extrusion.clone());
        }
        if let Some(layout) = node.layout.as_mut() {
            if let Some(reverse_flow) = props.reverse_flow {
                layout.reverse_flow = reverse_flow;
            }
            if let Some(stacking_order) = props.stacking_order {
                layout.stacking_order = stacking_order;
            }
        }
        if props.width.is_some() || props.height.is_some() {
            let sizing = node.sizing.get_or_insert_with(Default::default);
            if let Some((mode, ratio)) = props.width {
                sizing.width = mode;
                sizing.width_ratio = ratio;
            }
            if let Some((mode, ratio)) = props.height {
                sizing.height = mode;
                sizing.height_ratio = ratio;
            }
        }
        if let Some(offsets) = &props.baseline_offsets
            && node.kind == "text"
        {
            for (index, offset) in offsets.iter().enumerate() {
                if let Some(run) = node.text_runs.get_mut(index) {
                    run.baseline_offset = *offset;
                }
            }
        }
        if !props.glass_effects.is_empty() {
            let color_management = doc.color_management;
            if let Some(node) = doc.nodes.get_mut(&id) {
                for (&index, (material, tint_color)) in &props.glass_effects {
                    let Some(effect) = node.effects.get_mut(index) else {
                        continue;
                    };
                    if effect.kind != "glass" {
                        continue;
                    }
                    let Some(glass) = effect.glass.as_mut() else {
                        continue;
                    };
                    if let Some(material) = material {
                        glass.material = Some(material.clone());
                    }
                    if let Some(tint) = tint_color
                        && crate::color::pixel(color_management, tint, 1.).is_ok()
                    {
                        glass.tint_color = Some(tint.clone());
                    }
                }
            }
        }
    }
    // Keep the retained text-box signatures aligned with the restored authored
    // style, mirroring TS retainFigTextBoxes after import.
    let signatures: BTreeMap<String, Value> = doc
        .nodes
        .values()
        .filter(|node| node.kind == "text")
        .map(|node| (node.id.clone(), crate::interop::text_layout_signature(node)))
        .collect();
    if let Some(layouts) = doc
        .design_system
        .as_mut()
        .and_then(|system| system.sketch_containers.get_mut("textSourceLayouts"))
        .and_then(Value::as_object_mut)
    {
        for (id, layout) in layouts.iter_mut() {
            if let Some(signature) = signatures.get(id)
                && let Some(entry) = layout.as_object_mut()
            {
                entry.insert("signature".into(), signature.clone());
            }
        }
    }
}
