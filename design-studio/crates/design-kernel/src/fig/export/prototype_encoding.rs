use super::{Error, FigExporter, Map, Value, color_json, guid_json, parse_color_rgba};
use crate::prototype::{Action, Interaction};
use crate::prototype_logic::Expr;
use serde_json::json;

fn prototype_literal(value: &Value) -> Option<Value> {
    let (data_type, payload) = match value {
        Value::Bool(b) => ("BOOLEAN", json!({ "boolValue": b })),
        Value::Number(n) => ("FLOAT", json!({ "floatValue": n })),
        Value::String(s) => ("STRING", json!({ "textValue": s })),
        _ => return None,
    };
    Some(json!({ "dataType": data_type, "resolvedDataType": data_type, "value": payload }))
}

pub(super) fn position_key(idx: usize) -> String {
    format!("p{idx:06x}")
}

fn fig_key_code(key: &str) -> Option<u32> {
    Some(match key {
        "Enter" => 13,
        "Backspace" => 8,
        "Tab" => 9,
        "Escape" => 27,
        "Space" => 32,
        "ArrowLeft" => 37,
        "ArrowUp" => 38,
        "ArrowRight" => 39,
        "ArrowDown" => 40,
        key if key.chars().count() == 1 => key.chars().next()?.to_ascii_uppercase() as u32,
        key if key.starts_with("Gamepad:") => key[8..].parse().ok()?,
        _ => return None,
    })
}

/// Import synthesizes maintained Hover/Press end actions. Re-export must accept
/// those exact defaults without rejecting the whole document.
fn synthesized_end_actions(inter: &Interaction) -> bool {
    let Some(end) = inter.end_actions.as_ref().filter(|end| !end.is_empty()) else {
        return true;
    };
    if !matches!(inter.trigger.as_str(), "while-hovering" | "while-pressing") || end.len() != 1 {
        return false;
    }
    let kind = end[0].kind.as_str();
    if inter.actions.iter().any(|action| action.kind == "overlay") {
        kind == "close-overlay"
    } else if inter.actions.iter().any(|action| action.kind == "navigate") {
        kind == "back"
    } else if inter
        .actions
        .iter()
        .any(|action| action.kind == "change-to")
    {
        kind == "change-to"
    } else {
        false
    }
}

impl FigExporter<'_> {
    pub(super) fn encode_prototype_interactions(
        &mut self,
        interactions: &[Interaction],
    ) -> Result<Vec<Value>, Error> {
        let mut out = Vec::new();
        for inter in interactions {
            if !synthesized_end_actions(inter) {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve this prototype end action".into(),
                ));
            }
            if inter.trigger == "key" && inter.key.is_none() {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve a key trigger without a key".into(),
                ));
            }
            let (itype, maintained) = match inter.trigger.as_str() {
                "click" => ("ON_CLICK", false),
                "hover" => ("MOUSE_ENTER", false),
                "leave" => ("MOUSE_LEAVE", false),
                "after-delay" => ("AFTER_TIMEOUT", false),
                "while-hovering" => ("ON_HOVER", true),
                "while-pressing" => ("ON_PRESS", true),
                "mouse-down" => ("MOUSE_DOWN", false),
                "mouse-up" => ("MOUSE_UP", false),
                "drag" => ("DRAG", false),
                "key" => ("ON_KEY_DOWN", false),
                trigger => {
                    return Err(Error::Unsupported(format!(
                        "FIG export cannot preserve {trigger} trigger"
                    )));
                }
            };
            let mut event = Map::new();
            event.insert("interactionType".into(), json!(itype));
            if maintained {
                event.insert("interactionMaintained".into(), json!(true));
            }
            if inter.trigger == "key"
                && let Some(key) = inter.key.as_deref()
            {
                let code = fig_key_code(key).ok_or_else(|| {
                    Error::Unsupported("FIG export cannot preserve this key".into())
                })?;
                let gamepad = key.starts_with("Gamepad:");
                event.insert(
                    "keyTrigger".into(),
                    json!({
                        "triggerDevice": if gamepad { "GAMEPAD" } else { "KEYBOARD" },
                        "keyCodes": [code],
                    }),
                );
            }
            if inter.trigger == "after-delay" {
                event.insert(
                    "transitionTimeout".into(),
                    json!(inter.delay_ms as f64 / 1000.0),
                );
            }
            let mut actions = self.prototype_actions(&inter.actions)?;
            if actions.is_empty() {
                continue;
            }
            if let Some(guard) = &inter.condition {
                // The wire representation adds an if and three expression
                // nodes. Report an unrepresentable guard before encoding it.
                let mut nodes = 4;
                crate::prototype_logic::validate_actions(self.doc, &inter.actions, 1, &mut nodes)
                    .map_err(|message| Error::Unsupported(format!("FIG prototype guard: {message}")))?;
                let expr = Expr::Binary {
                    op: "eq".into(),
                    left: Box::new(Expr::Variable {
                        id: guard.variable.clone(),
                    }),
                    right: Box::new(Expr::Literal {
                        value: guard.equals.clone(),
                    }),
                };
                actions = vec![
                    json!({ "connectionType": "CONDITIONAL", "conditionalActions": [{
                    "condition": self.prototype_expr(&expr)?, "actions": actions
                }] }),
                ];
            }
            let igid = self.alloc_guid(2);
            out.push(json!({
                "id": guid_json(igid),
                "event": Value::Object(event),
                "actions": actions,
            }));
        }
        Ok(out)
    }

    pub(super) fn prototype_actions(&self, actions: &[Action]) -> Result<Vec<Value>, Error> {
        actions.iter().map(|action| {
            if action.kind == "if" {
                let expr = action.expression.as_ref()
                    .ok_or_else(|| Error::Malformed("Missing prototype branch condition".into()))?;
                let mut blocks = vec![json!({
                    "condition": self.prototype_expr(expr)?,
                    "actions": self.prototype_actions(action.then_actions.as_deref().unwrap_or_default())?
                })];
                if let Some(alternative) = action.else_actions.as_deref().filter(|a| !a.is_empty()) {
                    blocks.push(json!({ "actions": self.prototype_actions(alternative)? }));
                }
                Ok(json!({ "connectionType": "CONDITIONAL", "conditionalActions": blocks }))
            } else {
                self.encode_prototype_action(action)
                    .ok_or_else(|| Error::Unsupported(format!("FIG export cannot preserve {} prototype action", action.kind)))
            }
        }).collect()
    }

    pub(super) fn prototype_expr(&self, expr: &Expr) -> Result<Value, Error> {
        let invalid =
            || Error::Unsupported("FIG export cannot preserve prototype expression".into());
        let (function, resolved, arguments) = match expr {
            Expr::Literal { value } => return prototype_literal(value).ok_or_else(invalid),
            Expr::Variable { id } => {
                let guid = self.var_guids.get(id).ok_or_else(invalid)?;
                let variable = self
                    .doc
                    .design_system
                    .as_ref()
                    .and_then(|s| s.variables.get(id))
                    .ok_or_else(invalid)?;
                let resolved = match variable.kind.as_str() {
                    "number" => "FLOAT",
                    "string" => "STRING",
                    "boolean" => "BOOLEAN",
                    "color" => "COLOR",
                    _ => return Err(invalid()),
                };
                return Ok(
                    json!({ "dataType": "ALIAS", "resolvedDataType": resolved, "value": { "alias": { "guid": guid_json(*guid) } } }),
                );
            }
            Expr::Unary { op, arg } => {
                let (name, kind) = match op.as_str() {
                    "not" => ("NOT", "BOOLEAN"),
                    "negate" => ("NEGATE", "FLOAT"),
                    "stringify" => ("STRINGIFY", "STRING"),
                    _ => return Err(invalid()),
                };
                (name, kind, vec![self.prototype_expr(arg)?])
            }
            Expr::Binary { op, left, right } => {
                let (name, kind) = match op.as_str() {
                    "add" => ("ADDITION", "FLOAT"),
                    "concat" => ("ADDITION", "STRING"),
                    "subtract" => ("SUBTRACTION", "FLOAT"),
                    "multiply" => ("MULTIPLY", "FLOAT"),
                    "divide" => ("DIVIDE", "FLOAT"),
                    "eq" => ("EQUALS", "BOOLEAN"),
                    "ne" => ("NOT_EQUAL", "BOOLEAN"),
                    "lt" => ("LESS_THAN", "BOOLEAN"),
                    "lte" => ("LESS_THAN_OR_EQUAL", "BOOLEAN"),
                    "gt" => ("GREATER_THAN", "BOOLEAN"),
                    "gte" => ("GREATER_THAN_OR_EQUAL", "BOOLEAN"),
                    "and" => ("AND", "BOOLEAN"),
                    "or" => ("OR", "BOOLEAN"),
                    _ => return Err(invalid()),
                };
                (
                    name,
                    kind,
                    vec![self.prototype_expr(left)?, self.prototype_expr(right)?],
                )
            }
            Expr::Ternary {
                cond,
                then_expr,
                else_expr,
            } => {
                let then_v = self.prototype_expr(then_expr)?;
                let kind = then_v
                    .get("resolvedDataType")
                    .and_then(Value::as_str)
                    .unwrap_or("STRING");
                let kind = match kind {
                    "FLOAT" => "FLOAT",
                    "BOOLEAN" => "BOOLEAN",
                    "COLOR" => "COLOR",
                    _ => "STRING",
                };
                (
                    "TERNARY",
                    kind,
                    vec![
                        self.prototype_expr(cond)?,
                        then_v,
                        self.prototype_expr(else_expr)?,
                    ],
                )
            }
        };
        Ok(
            json!({ "dataType": "EXPRESSION", "resolvedDataType": resolved, "value": {
            "expressionValue": { "expressionFunction": function, "expressionArguments": arguments }
        } }),
        )
    }

    pub(super) fn encode_prototype_action(&self, a: &Action) -> Option<Value> {
        let mut m = Map::new();
        match a.kind.as_str() {
            "navigate" | "overlay" | "swap-overlay" | "change-to" | "scroll-to" => {
                let target_gid = *self.node_guids.get(a.target.as_deref()?)?;
                m.insert("connectionType".into(), json!("INTERNAL_NODE"));
                let nav = match a.kind.as_str() {
                    "overlay" => "OVERLAY",
                    "swap-overlay" => "SWAP",
                    "change-to" => "SWAP_STATE",
                    "scroll-to" => "SCROLL_TO",
                    _ => "NAVIGATE",
                };
                m.insert("navigationType".into(), json!(nav));
                m.insert("transitionNodeID".into(), guid_json(target_gid));
                if !self.apply_transition_fields(a, &mut m) {
                    return None;
                }
                if a.kind == "scroll-to"
                    && let Some(offset) = &a.scroll_offset
                {
                    if !offset.x.is_finite()
                        || !offset.y.is_finite()
                        || offset.x.abs() > 1e7
                        || offset.y.abs() > 1e7
                    {
                        return None;
                    }
                    m.insert(
                        "extraScrollOffset".into(),
                        json!({ "x": offset.x, "y": offset.y }),
                    );
                }
                if let Some(pos) = &a.overlay_position {
                    if !super::overlay::overlay_position_representable(pos) {
                        return None;
                    }
                    if let Some(target_id) = a.target.as_deref()
                        && self.overlay_frame_conflicts.contains_key(target_id)
                    {
                        return None;
                    }
                    if pos.origin == "manual" {
                        let (Some(x), Some(y)) = (pos.x, pos.y) else {
                            return None;
                        };
                        m.insert("overlayRelativePosition".into(), json!({ "x": x, "y": y }));
                    }
                }
            }
            "back" => {
                m.insert("connectionType".into(), json!("BACK"));
                if !self.apply_transition_fields(a, &mut m) {
                    return None;
                }
            }
            "close-overlay" => {
                m.insert("connectionType".into(), json!("CLOSE"));
            }
            "open-link" => {
                m.insert("connectionType".into(), json!("URL"));
                m.insert("connectionURL".into(), json!(a.url.as_deref()?));
                if let Some(new_tab) = a.open_in_new_tab {
                    m.insert("openUrlInNewTab".into(), json!(new_tab));
                }
            }
            "media" => {
                m.insert("connectionType".into(), json!("UPDATE_MEDIA_RUNTIME"));
                if let Some(t) = a.target.as_deref()
                    && let Some(&tgid) = self.node_guids.get(t)
                {
                    m.insert("transitionNodeID".into(), guid_json(tgid));
                }
                let cmd = match a.media_action.as_deref().unwrap_or("play") {
                    "pause" => "PAUSE",
                    "stop" => "STOP",
                    "toggle" => "TOGGLE_PLAY_PAUSE",
                    "mute" => "MUTE",
                    "unmute" => "UNMUTE",
                    "toggle-mute" => "TOGGLE_MUTE_UNMUTE",
                    "forward" => "SKIP_FORWARD",
                    "rewind" => "SKIP_BACKWARD",
                    "seek" => "SKIP_TO",
                    "play" => "PLAY",
                    _ => return None,
                };
                m.insert("mediaAction".into(), json!(cmd));
                if let Some(by) = a.media_skip_by_amount {
                    m.insert("mediaSkipByAmount".into(), json!(by));
                }
                if let Some(to) = a.media_skip_to_time {
                    m.insert("mediaSkipToTime".into(), json!(to));
                }
            }
            "set-variable" => {
                let var_id = a
                    .target_variable
                    .as_deref()
                    .or_else(|| a.target_variable_data.as_ref()?.get("id")?.as_str())
                    .or(a.target.as_deref());
                let mode = a
                    .target_variable_mode_id
                    .as_deref()
                    .or_else(|| a.target_variable_data.as_ref()?.get("modeId")?.as_str());
                if var_id.is_none()
                    && let Some(col_id) = a
                        .target_variable_set_id
                        .as_deref()
                        .or(a.target_variable_set_key.as_deref())
                    && let Some(mode) = mode
                    && let (Some(&cgid), Some(&mgid)) = (
                        self.var_col_guids.get(col_id),
                        self.var_mode_guids
                            .get(&(col_id.to_string(), mode.to_string())),
                    )
                {
                    m.insert("connectionType".into(), json!("SET_VARIABLE_MODE"));
                    m.insert(
                        "targetVariableSetID".into(),
                        json!({ "guid": guid_json(cgid) }),
                    );
                    m.insert("targetVariableModeID".into(), guid_json(mgid));
                } else if let Some(vid) = var_id
                    && let Some(&vgid) = self.var_guids.get(vid)
                {
                    m.insert("connectionType".into(), json!("SET_VARIABLE"));
                    m.insert("targetVariableID".into(), guid_json(vgid));
                    m.insert(
                        "targetVariable".into(),
                        json!({ "id": { "guid": guid_json(vgid) } }),
                    );
                    if let Some(mode) = mode {
                        let variable = self.doc.design_system.as_ref()?.variables.get(vid)?;
                        let mode_guid = self
                            .var_mode_guids
                            .get(&(variable.collection.clone(), mode.to_owned()))?;
                        m.insert("targetVariableModeID".into(), guid_json(*mode_guid));
                    }
                    let vdata = if let Some(expr) = &a.expression {
                        self.prototype_expr(expr).ok()?
                    } else {
                        let value = a.value.as_ref()?;
                        let variable = self.doc.design_system.as_ref()?.variables.get(vid)?;
                        if variable.kind == "color"
                            && let Some(color) = value.as_str()
                        {
                            json!({
                                "dataType": "COLOR",
                                "resolvedDataType": "COLOR",
                                "value": { "colorValue": color_json(parse_color_rgba(self.doc, color).ok()?) },
                            })
                        } else {
                            prototype_literal(value)?
                        }
                    };
                    m.insert("targetVariableData".into(), vdata);
                } else {
                    return None;
                }
            }
            _ => return None,
        }
        Some(Value::Object(m))
    }

    /// Writes the representable transition fields. Returns false when the
    /// authored easing has no wire representation, so the caller can report
    /// `Unsupported` instead of degrading it to linear.
    pub(super) fn apply_transition_fields(&self, a: &Action, m: &mut Map<String, Value>) -> bool {
        let Some(ttype) = crate::fig_prototype::fig_transition_type(
            a.transition_style.as_deref(),
            a.duration_ms,
            a.transition_should_smart_animate,
        ) else {
            return false;
        };
        m.insert("transitionType".into(), json!(ttype));
        m.insert(
            "transitionDuration".into(),
            json!(a.duration_ms as f64 / 1000.0),
        );
        let Some((easing, bezier)) = (if a.easing_curve.is_some() {
            crate::fig_prototype::fig_easing_type(a.easing_curve.as_deref(), None)
                .map(|easing| (easing, None))
                .or_else(|| super::easing::transition_wire(a.easing_curve.as_deref()))
        } else {
            crate::fig_prototype::fig_easing_type(None, a.spring_preset.as_deref())
                .map(|easing| (easing, None))
        }) else {
            return false;
        };
        m.insert("easingType".into(), json!(easing));
        if let Some(points) = bezier {
            m.insert("easingFunction".into(), json!(points));
        }
        if let Some(flag) = a.transition_preserve_scroll {
            m.insert("transitionPreserveScroll".into(), json!(flag));
        }
        if let Some(flag) = a.transition_reset_scroll_position {
            m.insert("transitionResetScrollPosition".into(), json!(flag));
        }
        if let Some(flag) = a.transition_reset_interactive_components {
            m.insert("transitionResetInteractiveComponents".into(), json!(flag));
        }
        if let Some(flag) = a.transition_reset_video_position {
            m.insert("transitionResetVideoPosition".into(), json!(flag));
        }
        if let Some(flag) = a.transition_should_smart_animate {
            m.insert("transitionShouldSmartAnimate".into(), json!(flag));
        }
        true
    }
}
