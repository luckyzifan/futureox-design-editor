//! Prototype-only Sketch export helpers split out to stay inside the file budget.
use super::super::sketch_export_compat::SketchExportRefusal;
use super::super::{Error, swatches};
use crate::scene::Document;
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

pub(super) fn normalize_export_action_duration(action: &mut crate::prototype::Action) {
    let animated = match action.transition_style.as_deref() {
        Some("none") => false,
        Some(_) => matches!(
            action.kind.as_str(),
            "navigate" | "back" | "overlay" | "swap-overlay"
        ),
        None => match action.kind.as_str() {
            "navigate" => action.transition_should_smart_animate != Some(false),
            "back" => {
                action.transition_should_smart_animate == Some(true)
                    || (action.transition_should_smart_animate != Some(false)
                        && (action.duration_ms > 0 || action.easing_curve.is_some()))
            }
            _ => false,
        },
    };
    if animated && action.duration_ms == 0 {
        action.duration_ms = 300;
    }
    if let Some(children) = action.then_actions.as_mut() {
        for child in children {
            normalize_export_action_duration(child);
        }
    }
    if let Some(children) = action.else_actions.as_mut() {
        for child in children {
            normalize_export_action_duration(child);
        }
    }
}


pub(super) fn collect_prototype_expr(e: &crate::prototype_logic::Expr, out: &mut BTreeSet<String>) {
    use crate::prototype_logic::Expr;
    match e {
        Expr::Literal { .. } => {}
        Expr::Variable { id } => {
            out.insert(id.clone());
        }
        Expr::Unary { arg, .. } => collect_prototype_expr(arg, out),
        Expr::Binary { left, right, .. } => {
            collect_prototype_expr(left, out);
            collect_prototype_expr(right, out);
        }
        Expr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            collect_prototype_expr(cond, out);
            collect_prototype_expr(then_expr, out);
            collect_prototype_expr(else_expr, out);
        }
    }
}

pub(super) fn collect_prototype_action(
    a: &crate::prototype::Action,
    variables: &mut BTreeSet<String>,
    collections: &mut BTreeSet<String>,
) {
    if let Some(expression) = &a.expression {
        collect_prototype_expr(expression, variables);
    }
    for id in [
        a.target_variable.as_deref(),
        a.transition_duration_var.as_deref(),
        a.transition_easing_var.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        variables.insert(id.to_string());
    }
    let data_id = a
        .target_variable_data
        .as_ref()
        .and_then(|data| data.get("id"))
        .and_then(Value::as_str);
    if let Some(id) = data_id {
        variables.insert(id.to_string());
    }
    // `set-variable` also resolves its variable through the plain target slot.
    let slot_target = if a.kind == "set-variable" {
        a.target.as_deref()
    } else {
        None
    };
    if let Some(id) = slot_target {
        variables.insert(id.to_string());
    }
    // A variable-mode switch names its variable set instead of a variable;
    // `prototype::validate` resolves the collection in exactly this shape.
    let mode = a
        .target_variable_mode_id
        .as_deref()
        .or_else(|| a.target_variable_data.as_ref()?.get("modeId")?.as_str());
    if a.target_variable.is_none()
        && data_id.is_none()
        && slot_target.is_none()
        && a.value.is_none()
        && a.expression.is_none()
        && mode.is_some()
    {
        for id in [
            a.target_variable_set_id.as_deref(),
            a.target_variable_set_key.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            collections.insert(id.to_string());
        }
    }
    for list in [a.then_actions.as_ref(), a.else_actions.as_ref()] {
        if let Some(items) = list {
            for item in items {
                collect_prototype_action(item, variables, collections);
            }
        }
    }
}

/// A native colour swatch round-trips as a variable through `swatches::admit`.
/// Every other variable has no native Sketch home and must ride our own
/// document-level `userInfo` namespace.
pub(super) fn natively_carried_variable(doc: &Document, id: &str) -> bool {
    let Some(system) = doc.design_system.as_ref() else {
        return false;
    };
    let native_swatch = system
        .sketch_containers
        .get(swatches::IDS)
        .and_then(Value::as_object)
        .is_some_and(|ids| ids.contains_key(id));
    native_swatch
        && system
            .variables
            .get(id)
            .is_some_and(|variable| variable.kind == "color")
}

/// The variables a prototype reference needs in the archive, with the
/// collections that define their modes. `Ok(None)` means the archive carries
/// nothing extra; an `Err` is a reference this archive cannot make
/// self-consistent, so the export refuses instead of writing a file this
/// editor cannot reopen.
pub(super) fn prototype_variables_payload(doc: &Document) -> std::result::Result<Option<Value>, Error> {
    let Some(proto) = doc.prototype.as_ref() else {
        return Ok(None);
    };
    let mut refs = BTreeSet::new();
    let mut set_refs = BTreeSet::new();
    for interactions in proto.interactions.values() {
        for interaction in interactions {
            if let Some(condition) = &interaction.condition {
                refs.insert(condition.variable.clone());
            }
            for action in &interaction.actions {
                collect_prototype_action(action, &mut refs, &mut set_refs);
            }
            if let Some(actions) = &interaction.end_actions {
                for action in actions {
                    collect_prototype_action(action, &mut refs, &mut set_refs);
                }
            }
        }
    }
    if refs.is_empty() && set_refs.is_empty() {
        return Ok(None);
    }
    let Some(system) = doc.design_system.as_ref() else {
        return Err(Error::SketchRefusal(
            SketchExportRefusal::PrototypeVariablesNoDesignSystem,
        ));
    };
    // An aliased value needs its target in the archive too. A natively carried
    // alias target is re-derived under a swatch-owned key on import, so the
    // alias could dangle; refuse rather than guess.
    let mut resolved: BTreeSet<String> = BTreeSet::new();
    let mut queue: Vec<String> = refs.iter().cloned().collect();
    while let Some(id) = queue.pop() {
        if !resolved.insert(id.clone()) {
            continue;
        }
        if resolved.len() > 4096 {
            return Err(Error::SketchRefusal(
                SketchExportRefusal::PrototypeVariablesLimit,
            ));
        }
        let Some(variable) = system.variables.get(&id) else {
            return Err(Error::SketchRefusal(
                SketchExportRefusal::PrototypeVariableMissing {
                    variable: id.clone(),
                },
            ));
        };
        for value in variable.values.values() {
            let Some(alias) = value.get("alias").and_then(Value::as_str) else {
                continue;
            };
            if natively_carried_variable(doc, alias) {
                return Err(Error::SketchRefusal(
                    SketchExportRefusal::PrototypeVariableSwatchAlias {
                        variable: id.clone(),
                        alias: alias.to_string(),
                    },
                ));
            }
            queue.push(alias.to_string());
        }
    }
    let mut collections = Map::new();
    for id in &set_refs {
        let Some(collection) = system.collections.get(id) else {
            return Err(Error::SketchRefusal(
                SketchExportRefusal::PrototypeVariableModeMissing {
                    collection: id.clone(),
                },
            ));
        };
        collections.insert(
            id.clone(),
            serde_json::to_value(collection).map_err(|e| Error::Io(e.to_string()))?,
        );
    }
    let mut variables = Map::new();
    for id in &resolved {
        if natively_carried_variable(doc, id) {
            continue;
        }
        let variable = &system.variables[id];
        if !collections.contains_key(&variable.collection) {
            let Some(collection) = system.collections.get(&variable.collection) else {
                return Err(Error::SketchRefusal(
                    SketchExportRefusal::PrototypeVariableCollectionMissing {
                        variable: id.clone(),
                        collection: variable.collection.clone(),
                    },
                ));
            };
            collections.insert(
                variable.collection.clone(),
                serde_json::to_value(collection).map_err(|e| Error::Io(e.to_string()))?,
            );
        }
        variables.insert(
            id.clone(),
            serde_json::to_value(variable).map_err(|e| Error::Io(e.to_string()))?,
        );
    }
    if collections.is_empty() && variables.is_empty() {
        return Ok(None);
    }
    Ok(Some(json!({
        "collections": Value::Object(collections),
        "variables": Value::Object(variables),
    })))
}

