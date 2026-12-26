use super::swatches;
use super::{Document, Error, Result, SketchExportRefusal};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

fn collect_prototype_expr(e: &crate::prototype_logic::Expr, out: &mut BTreeSet<String>) {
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
        Expr::Call { args, .. } => {
            for arg in args {
                collect_prototype_expr(arg, out);
            }
        }
    }
}

fn collect_prototype_action(
    a: &crate::prototype::Action,
    variables: &mut BTreeSet<String>,
    collections: &mut BTreeSet<String>,
) {
    if let Some(expression) = &a.expression {
        collect_prototype_expr(expression, variables);
    }
    if let Some(link_expr) = &a.link_param {
        collect_prototype_expr(link_expr, variables);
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
    for branch in &a.else_if_branches {
        collect_prototype_expr(&branch.condition, variables);
        for item in &branch.actions {
            collect_prototype_action(item, variables, collections);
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
fn natively_carried_variable(doc: &Document, id: &str) -> bool {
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
pub(super) fn prototype_variables_payload(doc: &Document) -> Result<Option<Value>> {
    let mut refs = BTreeSet::new();
    let mut set_refs = BTreeSet::new();
    let mut collect = |interaction: &crate::prototype::Interaction| {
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
    };
    if let Some(proto) = doc.prototype.as_ref() {
        for interactions in proto.interactions.values() {
            for interaction in interactions {
                collect(interaction);
            }
        }
    }
    // Normalized imported instance overrides are stored outside the root
    // prototype table. Keep raw, non-playable FIG records unchanged.
    for node in doc.nodes.values() {
        let Some(instance) = &node.instance else { continue };
        for fields in instance.overrides.values() {
            let Some(events) = fields.get("prototypeInteractions").and_then(Value::as_array)
            else { continue };
            for event in events {
                if let Ok(interaction) = serde_json::from_value::<crate::prototype::Interaction>(event.clone()) {
                    collect(&interaction);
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

/// Single native Sketch flow destination for an instance's
/// `prototypeInteractions` override. Empty interactions are the explicit
/// "None" target; richer multi-event overrides have no one-flow archive form.
pub(super) fn sketch_flow_destination_override(doc: &Document, value: &Value) -> Option<String> {
    let events = value.as_array()?;
    if events.is_empty() {
        return Some(String::new());
    }
    for event in events {
        if event.get("condition").is_some() {
            continue;
        }
        if !matches!(
            event.get("trigger").and_then(Value::as_str),
            Some("click" | "hover" | "mouse-down" | "while-hovering" | "while-pressing")
        ) {
            continue;
        }
        let actions = event.get("actions")?.as_array()?;
        if actions.len() != 1 {
            continue;
        }
        let action = &actions[0];
        match action.get("kind").and_then(Value::as_str) {
            Some("back") => return Some("back".into()),
            Some("navigate") | Some("overlay") => {
                let target = action.get("target").and_then(Value::as_str)?;
                if action.get("value").and_then(Value::as_str) == Some("sketch-auto-link-right") {
                    return Some("automatic".into());
                }
                return Some(super::exported_layer_id(doc, target));
            }
            _ => {}
        }
    }
    None
}
