use super::easing::parse_cubic_bezier;
use super::{
    FigExporter, color_json, export_checkpoint, figma_scope_name, figma_sort_position,
    guid_json, parse_color_rgba,
};
use crate::fig::Error;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

fn opacity_binding_path(field: &str) -> bool {
    field == "opacity" || field.ends_with(".opacity")
}

fn easing_variable_data(raw: Option<&str>, name: &str) -> Result<Value, Error> {
    let curve = raw.unwrap_or("linear").trim();
    if let Some([x1, y1, x2, y2]) = parse_cubic_bezier(curve) {
        return Ok(json!({
            "dataType": "EASING",
            "resolvedDataType": "EASING",
            "value": { "easingValue": {
                "easingType": "CUSTOM_CUBIC",
                "easingValue": { "bezierEasing": {
                    "p1x": x1, "p1y": y1, "p2x": x2, "p2y": y2,
                } },
            } },
        }));
    }
    let kind = match curve {
        "linear" => "LINEAR",
        "ease-in" => "IN_CUBIC",
        "ease-out" => "OUT_CUBIC",
        "ease-in-out" => "INOUT_CUBIC",
        "spring" => "SPRING",
        "gentle-spring" => "GENTLE_SPRING",
        "quick-spring" => "SPRING_PRESET_ONE",
        "bouncy-spring" => "SPRING_PRESET_TWO",
        "slow-spring" => "SPRING_PRESET_THREE",
        "custom-spring" => "CUSTOM_SPRING",
        _ => {
            return Err(Error::Unsupported(format!(
                "FIG export cannot preserve easing `{curve}` on variable `{name}`"
            )));
        }
    };
    Ok(json!({
        "dataType": "EASING",
        "resolvedDataType": "EASING",
        "value": { "easingValue": { "easingType": kind } },
    }))
}

/// Number variables consumed only by opacity are stored as FIG percent
/// values. Aliases share that unit contract only while every target in the
/// chain is itself free of non-opacity bindings; a shared base variable keeps
/// its authored numeric value instead of being multiplied by 100.
impl<'a> FigExporter<'a> {
    pub(super) fn opacity_percent_variables(&self) -> BTreeSet<String> {
        let mut fields: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        {
            let mut record = |field: &str, variable: &str| {
                fields
                    .entry(variable.to_string())
                    .or_default()
                    .insert(field.to_string());
            };
            for node in self.doc.nodes.values() {
                for (field, variable) in &node.bindings {
                    record(field, variable);
                }
                if let Some(instance) = &node.instance {
                    for override_fields in instance.overrides.values() {
                        if let Some(bindings) =
                            override_fields.get("bindings").and_then(Value::as_object)
                        {
                            for (field, variable) in bindings {
                                if let Some(variable) = variable.as_str() {
                                    record(field, variable);
                                }
                            }
                        }
                    }
                }
            }
            if let Some(ds) = &self.doc.design_system {
                for style in ds.styles.values() {
                    for (field, variable) in &style.bindings {
                        record(field, variable);
                    }
                }
            }
        }
        let non_opacity: BTreeSet<String> = fields
            .iter()
            .filter(|(_, used)| used.iter().any(|field| !opacity_binding_path(field)))
            .map(|(id, _)| id.clone())
            .collect();
        let mut opacity: BTreeSet<String> = fields
            .iter()
            .filter(|(_, used)| {
                !used.is_empty() && used.iter().all(|field| opacity_binding_path(field))
            })
            .map(|(id, _)| id.clone())
            .collect();
        if let Some(ds) = &self.doc.design_system {
            loop {
                let mut added = false;
                let current: Vec<String> = opacity.iter().cloned().collect();
                for id in current {
                    let Some(variable) = ds.variables.get(&id) else {
                        continue;
                    };
                    if variable.kind != "number" {
                        continue;
                    }
                    for value in variable.values.values() {
                        let Some(alias) = value.get("alias").and_then(Value::as_str) else {
                            continue;
                        };
                        if non_opacity.contains(alias) {
                            continue;
                        }
                        if ds
                            .variables
                            .get(alias)
                            .is_some_and(|target| target.kind == "number")
                            && opacity.insert(alias.to_string())
                        {
                            added = true;
                        }
                    }
                }
                if !added {
                    break;
                }
            }
        }
        opacity
    }

    pub(super) fn build_variable_changes(
        &self,
        out: &mut Vec<Value>,
        carrier: (u32, u32),
        next_child: &mut usize,
    ) -> Result<(), Error> {
        let Some(ds) = &self.doc.design_system else {
            return Ok(());
        };
        export_checkpoint()?;
        let opacity_percent = self.opacity_percent_variables();
        let mut version_seq = 0usize;
        for (col_id, col) in &ds.collections {
            export_checkpoint()?;
            let Some(&col_gid) = self.var_col_guids.get(col_id) else {
                continue;
            };
            let pos = figma_sort_position(*next_child);
            *next_child += 1;
            let ver = format!("1:{version_seq}");
            version_seq += 1;
            // FIG has no separate default-mode field: the first mode is the
            // collection default. Reorder so a non-Light default survives.
            let mut ordered_modes: Vec<&String> = col.modes.iter().collect();
            if let Some(index) = ordered_modes
                .iter()
                .position(|mode| **mode == col.default_mode)
            {
                let default = ordered_modes.remove(index);
                ordered_modes.insert(0, default);
            }
            let modes: Vec<Value> = ordered_modes
                .iter()
                .enumerate()
                .filter_map(|(mi, mode)| {
                    let &m_gid = self
                        .var_mode_guids
                        .get(&(col_id.clone(), (*mode).clone()))?;
                    Some(json!({
                        "id": guid_json(m_gid),
                        "name": mode,
                        "sortPosition": figma_sort_position(mi),
                    }))
                })
                .collect();
            out.push(json!({
                "guid": guid_json(col_gid),
                "phase": "CREATED",
                "parentIndex": { "guid": guid_json(carrier), "position": pos },
                "type": "VARIABLE_SET",
                "name": col.name,
                "isPublishable": true,
                "version": ver,
                "userFacingVersion": ver,
                "variableSetModes": modes,
                "isCollectionExtendable": true,
            }));
        }
        for (var_id, var) in &ds.variables {
            export_checkpoint()?;
            let Some(&v_gid) = self.var_guids.get(var_id) else {
                continue;
            };
            let Some(&col_gid) = self.var_col_guids.get(&var.collection) else {
                continue;
            };
            let Some(col) = ds.collections.get(&var.collection) else {
                continue;
            };
            let resolved_type = match var.kind.as_str() {
                "color" => "COLOR",
                "boolean" => "BOOLEAN",
                "string" => "STRING",
                "timing" => "TIMING",
                "easing" => "EASING",
                _ => "FLOAT",
            };
            let mut entries = Vec::new();
            for mode in &col.modes {
                let Some(&m_gid) = self
                    .var_mode_guids
                    .get(&(var.collection.clone(), mode.clone()))
                else {
                    continue;
                };
                let val = var
                    .values
                    .get(mode)
                    .or_else(|| var.values.get(&col.default_mode));
                let Some(val) = val else {
                    continue;
                };
                let vdata = if let Some(alias_id) = val
                    .as_object()
                    .and_then(|o| o.get("alias"))
                    .and_then(Value::as_str)
                    .and_then(|target| self.var_guids.get(target))
                {
                    json!({
                        "dataType": "ALIAS",
                        "resolvedDataType": resolved_type,
                        "value": { "alias": { "guid": guid_json(*alias_id) } },
                    })
                } else {
                    match resolved_type {
                        "COLOR" => {
                            let Some(text) = val.as_str() else {
                                return Err(Error::Unsupported(format!(
                                    "FIG export cannot preserve color variable `{}`",
                                    var.name
                                )));
                            };
                            json!({
                                "dataType": "COLOR",
                                "resolvedDataType": "COLOR",
                                "value": { "colorValue": color_json(parse_color_rgba(self.doc, text)?) },
                            })
                        }
                        "BOOLEAN" => json!({
                            "dataType": "BOOLEAN",
                            "resolvedDataType": "BOOLEAN",
                            "value": { "boolValue": val.as_bool().unwrap_or(false) },
                        }),
                        "STRING" => json!({
                            "dataType": "STRING",
                            "resolvedDataType": "STRING",
                            "value": { "textValue": val.as_str().unwrap_or("") },
                        }),
                        "TIMING" => {
                            let millis = val.as_f64().filter(|value| value.is_finite()).ok_or_else(|| {
                                Error::Unsupported(format!(
                                    "FIG export cannot preserve timing variable `{}`",
                                    var.name
                                ))
                            })?;
                            json!({
                                "dataType": "TIMING",
                                "resolvedDataType": "TIMING",
                                "value": { "floatValue": millis / 1000.0 },
                            })
                        }
                        "EASING" => easing_variable_data(val.as_str(), &var.name)?,
                        _ => {
                            let value = val.as_f64().unwrap_or(0.);
                            let already_percent = var
                                .values
                                .values()
                                .any(|v| v.as_f64().is_some_and(|n| n.is_finite() && n > 1.));
                            let value = if opacity_percent.contains(var_id) && !already_percent {
                                value * 100.
                            } else {
                                value
                            };
                            json!({
                                "dataType": "FLOAT",
                                "resolvedDataType": "FLOAT",
                                "value": { "floatValue": value },
                            })
                        }
                    }
                };
                entries.push(json!({
                    "modeID": guid_json(m_gid),
                    "variableData": vdata,
                }));
            }
            let pos = figma_sort_position(*next_child);
            *next_child += 1;
            let ver = format!("1:{version_seq}");
            version_seq += 1;
            let mut node = json!({
                "guid": guid_json(v_gid),
                "phase": "CREATED",
                "parentIndex": { "guid": guid_json(carrier), "position": pos },
                "type": "VARIABLE",
                "name": var.name,
                "isPublishable": true,
                "version": ver,
                "userFacingVersion": ver,
                "sortPosition": pos,
                "variableSetID": { "guid": guid_json(col_gid) },
                "variableResolvedType": resolved_type,
                "variableDataValues": { "entries": entries },
            });
            let fields = node.as_object_mut().expect("variable node");
            if !var.description.is_empty() {
                fields.insert("description".into(), json!(var.description));
            }
            if let Some(scopes) = &var.scopes {
                let mapped: Result<Vec<&str>, Error> =
                    scopes.iter().map(|scope| figma_scope_name(scope)).collect();
                fields.insert("variableScopes".into(), json!(mapped?));
            }
            if !var.code_syntax.is_empty() {
                let mut syntax_entries = Vec::new();
                if !var.code_syntax.web.is_empty() {
                    syntax_entries.push(json!({ "platform": "WEB", "value": var.code_syntax.web }));
                }
                if !var.code_syntax.android.is_empty() {
                    syntax_entries
                        .push(json!({ "platform": "ANDROID", "value": var.code_syntax.android }));
                }
                if !var.code_syntax.ios.is_empty() {
                    syntax_entries.push(json!({ "platform": "iOS", "value": var.code_syntax.ios }));
                }
                fields.insert("codeSyntax".into(), json!({ "entries": syntax_entries }));
            }
            out.push(node);
        }
        Ok(())
    }
}
