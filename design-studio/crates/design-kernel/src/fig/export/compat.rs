use super::super::blank_paint;
use super::easing;
use super::override_path::{resolve_instance_swaps, resolve_override_template_lazy};
use super::{
    Document, fig_hidden_sketch_outline, is_fig_source_repeat, is_fig_source_text_path,
    is_fig_source_vector_brush,
};
use crate::prototype::Action;
use crate::scene::{Effect, GradientSpread, Paint};
use super::attribution::{DiscardCollector, AffectedNote};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

fn discard_unresolved_instance_overrides(
    doc: &mut Document,
    discarded: &mut DiscardCollector,
) -> bool {
    let mut changed_any = false;
    // Removing a broken `swapComponent` or unresolved nested swap path changes
    // how deeper override paths resolve; iterate to a bounded fixed point.
    for _ in 0..8 {
        let mut bad_swaps: Vec<(String, Vec<String>)> = Vec::new();
        for (id, node) in doc.nodes.iter() {
            let Some(instance) = node.instance.as_ref() else {
                continue;
            };
            if instance.overrides.is_empty() || !doc.nodes.contains_key(&instance.component_id) {
                continue;
            }
            let invalid: Vec<String> = instance
                .overrides
                .iter()
                .filter_map(|(path, fields)| {
                    let value = fields.get("swapComponent")?;
                    let valid = value
                        .as_str()
                        .is_some_and(|target_id| doc.nodes.contains_key(target_id));
                    (!valid).then(|| path.clone())
                })
                .collect();
            if !invalid.is_empty() {
                discarded.enter_id(id);
                for path in &invalid {
                    discarded.note(
                        "discarded-unresolved-component-override",
                        &format!("instance.overrides.{path}.swapComponent"),
                    );
                }
                discarded.leave();
                bad_swaps.push((id.clone(), invalid));
            }
        }
        let mut changed_pass = !bad_swaps.is_empty();
        for (id, invalid) in bad_swaps {
            if let Some(instance) = doc
                .nodes
                .get_mut(&id)
                .and_then(|node| node.instance.as_mut())
            {
                for path in invalid {
                    let remove_entry = instance.overrides.get_mut(&path).is_some_and(|fields| {
                        fields.remove("swapComponent");
                        fields.is_empty()
                    });
                    if remove_entry {
                        instance.overrides.remove(&path);
                    }
                }
            }
        }

        let mut to_remove: Vec<(String, Vec<String>)> = Vec::new();
        {
            let sets = crate::components::component_set_index(doc);
            let mut templates = HashMap::new();
            for (id, node) in doc.nodes.iter() {
                let Some(instance) = node.instance.as_ref() else {
                    continue;
                };
                if instance.overrides.is_empty() || !doc.nodes.contains_key(&instance.component_id) {
                    continue;
                }
                let swaps = resolve_instance_swaps(
                    doc,
                    &templates,
                    &instance.component_id,
                    &instance.property_values,
                    &instance.overrides,
                    |cid| crate::components::effective_properties_indexed(doc, &sets, cid).ok(),
                );
                let unresolved: Vec<String> = instance
                    .overrides
                    .keys()
                    .filter(|path| {
                        resolve_override_template_lazy(
                            doc,
                            &mut templates,
                            &instance.component_id,
                            path,
                            &swaps,
                        )
                        .is_none()
                    })
                    .cloned()
                    .collect();
                if !unresolved.is_empty() {
                    discarded.enter_id(id);
                    discarded.note(
                        "discarded-unresolved-component-override",
                        "instance.overrides",
                    );
                    discarded.leave();
                    to_remove.push((id.clone(), unresolved));
                }
            }
        }
        if !to_remove.is_empty() {
            changed_pass = true;
            for (id, unresolved) in to_remove {
                if let Some(instance) = doc
                    .nodes
                    .get_mut(&id)
                    .and_then(|node| node.instance.as_mut())
                {
                    for path in unresolved {
                        instance.overrides.remove(&path);
                    }
                }
            }
        }
        if !changed_pass {
            break;
        }
        changed_any = true;
    }
    changed_any
}

fn discard_unencodable_slot_contents(doc: &mut Document, discarded: &mut DiscardCollector) {
    let mut to_remove: Vec<(String, Vec<String>)> = Vec::new();
    for (id, node) in doc.nodes.iter() {
        let Some(instance) = node.instance.as_ref() else {
            continue;
        };
        if instance.slot_contents.is_empty() {
            continue;
        }
        let comp = doc
            .nodes
            .get(&instance.component_id)
            .and_then(|master| master.component.as_ref());
        let bad_slots: Vec<String> = instance
            .slot_contents
            .iter()
            .filter_map(|(slot_id, roots)| {
                if roots.is_empty() {
                    return None;
                }
                let valid = comp.is_some_and(|comp| comp.slots.contains_key(slot_id))
                    && roots.iter().all(|root_id| doc.nodes.contains_key(root_id));
                (!valid).then(|| slot_id.clone())
            })
            .collect();
        if !bad_slots.is_empty() {
            discarded.enter_id(id);
            for slot_id in &bad_slots {
                discarded.note(
                    "discarded-slot-content",
                    &format!("instance.slotContents.{slot_id}"),
                );
            }
            discarded.leave();
            to_remove.push((id.clone(), bad_slots));
        }
    }
    for (id, bad_slots) in to_remove {
        if let Some(instance) = doc
            .nodes
            .get_mut(&id)
            .and_then(|node| node.instance.as_mut())
        {
            for slot_id in bad_slots {
                instance.slot_contents.remove(&slot_id);
            }
        }
    }
}

fn sanitize_action(
    doc: &Document,
    action: &mut Action,
    discarded: &mut DiscardCollector,
    property: &str,
) -> bool {
    let supported = matches!(
        action.kind.as_str(),
        "navigate"
            | "overlay"
            | "swap-overlay"
            | "change-to"
            | "scroll-to"
            | "back"
            | "close-overlay"
            | "open-link"
            | "media"
            | "set-variable"
            | "if"
    );
    if action.kind == "set-visibility" || !supported {
        if action.kind == "set-visibility" {
            discarded.note("discarded-set-visibility-action", property);
        } else {
            discarded.note("discarded-prototype-action", property);
        }
        return false;
    }
    if action.kind == "media"
        && super::prototype_encoding::fig_media_action_wire(
            action.media_action.as_deref().unwrap_or("play"),
        )
        .is_none()
    {
        discarded.note("discarded-prototype-action", property);
        return false;
    }
    if let Some(then) = action.then_actions.as_mut() {
        discard_actions(doc, then, discarded, property);
    }
    for branch in &mut action.else_if_branches {
        discard_actions(doc, &mut branch.actions, discarded, property);
    }
    if let Some(alternative) = action.else_actions.as_mut() {
        discard_actions(doc, alternative, discarded, property);
    }
    if matches!(
        action.kind.as_str(),
        "navigate" | "overlay" | "swap-overlay" | "change-to" | "scroll-to" | "back"
    ) {
        if crate::fig_prototype::fig_transition_type(
            action.transition_style.as_deref(),
            action.duration_ms,
            action.transition_should_smart_animate,
        )
        .is_none()
        {
            action.transition_style = None;
            discarded.note("discarded-prototype-easing", property);
        }
        let easing_ok = if let Some(curve) = action.easing_curve.as_deref() {
            let preset_hint = (curve == "spring")
                .then_some(action.spring_preset.as_deref())
                .flatten();
            let effective_curve =
                if curve == "spring" && preset_hint.is_none() && action.spring_params.is_some() {
                    Some("custom-spring")
                } else {
                    Some(curve)
                };
            crate::fig_prototype::fig_easing_type(effective_curve, preset_hint).is_some()
                || easing::transition_wire(Some(curve)).is_some()
        } else if action.spring_preset.is_some() || action.spring_params.is_some() {
            let preset = action.spring_preset.as_deref().or(Some("custom"));
            crate::fig_prototype::fig_easing_type(None, preset).is_some()
        } else {
            true
        };
        if !easing_ok {
            action.easing_curve = None;
            action.spring_preset = None;
            action.spring_params = None;
            discarded.note("discarded-prototype-easing", property);
        }
        if let Some(var_id) = action.transition_duration_var.as_deref() {
            let valid = doc
                .design_system
                .as_ref()
                .and_then(|ds| ds.variables.get(var_id))
                .is_some_and(|v| matches!(v.kind.as_str(), "timing" | "number"));
            if !valid {
                action.transition_duration_var = None;
                discarded.note("discarded-prototype-easing", property);
            }
        }
        if let Some(var_id) = action.transition_easing_var.as_deref() {
            let valid = doc
                .design_system
                .as_ref()
                .and_then(|ds| ds.variables.get(var_id))
                .is_some_and(|v| {
                    matches!(
                        v.kind.as_str(),
                        "easing" | "string" | "number" | "boolean" | "color" | "timing"
                    )
                });
            if !valid {
                action.transition_easing_var = None;
                discarded.note("discarded-prototype-easing", property);
            }
        }
    } else if action
        .easing_curve
        .as_deref()
        .is_some_and(|curve| easing::transition_wire(Some(curve)).is_none())
    {
        action.easing_curve = None;
        discarded.note("discarded-prototype-easing", property);
    }
    if action.kind == "scroll-to"
        && let Some(offset) = &action.scroll_offset
        && (!offset.x.is_finite()
            || !offset.y.is_finite()
            || offset.x.abs() > 1e7
            || offset.y.abs() > 1e7)
    {
        action.scroll_offset = None;
        discarded.note("discarded-prototype-action", property);
    }
    if matches!(
        action.kind.as_str(),
        "navigate" | "overlay" | "swap-overlay" | "change-to" | "scroll-to"
    ) && let Some(pos) = action.overlay_position.as_mut()
    {
        if pos.background
            && pos
                .background_color
                .as_deref()
                .is_some_and(|color| super::parse_color_rgba(doc, color).is_err())
        {
            pos.background_color = None;
            discarded.note("discarded-overlay-settings", property);
        }
        if !super::overlay::overlay_position_representable(pos) {
            if pos.origin == "manual"
                && pos.x.is_some_and(|x| x.is_finite() && x.abs() <= 1e7)
                && pos.y.is_some_and(|y| y.is_finite() && y.abs() <= 1e7)
            {
                pos.padding = 0.;
            } else if super::overlay::fig_overlay_origin(&pos.origin).is_some()
                && pos.origin != "manual"
            {
                pos.padding = 0.;
            } else {
                action.overlay_position = None;
            }
            discarded.note("discarded-overlay-settings", property);
        }
    }
    true
}

fn discard_actions(
    doc: &Document,
    actions: &mut Vec<Action>,
    discarded: &mut DiscardCollector,
    property: &str,
) {
    actions.retain_mut(|action| sanitize_action(doc, action, discarded, property));
}

fn discard_interaction_list(
    doc: &Document,
    interactions: &mut Vec<crate::prototype::Interaction>,
    discarded: &mut DiscardCollector,
    property: &str,
) {
    for interaction in interactions.iter_mut() {
        discard_actions(doc, &mut interaction.actions, discarded, property);
        if let Some(end) = interaction.end_actions.as_mut() {
            discard_actions(doc, end, discarded, property);
            if end.is_empty() {
                interaction.end_actions = None;
            }
        }
        // Maintained interactions only encode Figma's synthesized inverse on
        // release. Custom end actions have no native wire representation, so
        // the compatibility copy omits them and keeps the native release behavior.
        if interaction.end_actions.is_some() && !super::synthesized_end_actions(interaction) {
            interaction.end_actions = None;
            discarded.note("discarded-prototype-end-action", property);
        }
    }
    interactions.retain(|interaction| {
        !interaction.actions.is_empty()
            || interaction
                .end_actions
                .as_ref()
                .is_some_and(|end| !end.is_empty())
    });
}

fn prune_unencodable_actions(
    probe: &super::FigExporter<'_>,
    actions: &mut Vec<Action>,
    discarded: &mut DiscardCollector,
    property: &str,
) {
    actions.retain_mut(|action| {
        if action.kind == "if" {
            let had_inner = action.then_actions.as_ref().is_some_and(|a| !a.is_empty())
                || action.else_actions.as_ref().is_some_and(|a| !a.is_empty());
            if let Some(then) = action.then_actions.as_mut() {
                prune_unencodable_actions(probe, then, discarded, property);
            }
            if let Some(alternative) = action.else_actions.as_mut() {
                prune_unencodable_actions(probe, alternative, discarded, property);
            }
            let has_inner = action.then_actions.as_ref().is_some_and(|a| !a.is_empty())
                || action.else_actions.as_ref().is_some_and(|a| !a.is_empty());
            if had_inner && !has_inner {
                return false;
            }
            if probe.prototype_actions(std::slice::from_ref(action)).is_err() {
                discarded.note("discarded-prototype-action", property);
                return false;
            }
            return true;
        }
        if probe.encode_prototype_action(action).is_none() {
            discarded.note("discarded-prototype-action", property);
            return false;
        }
        true
    });
}

fn prune_unencodable_interactions(
    probe: &mut super::FigExporter<'_>,
    interactions: &mut Vec<crate::prototype::Interaction>,
    discarded: &mut DiscardCollector,
    property: &str,
) {
    for interaction in interactions.iter_mut() {
        prune_unencodable_actions(probe, &mut interaction.actions, discarded, property);
        if let Some(end) = interaction.end_actions.as_mut() {
            prune_unencodable_actions(probe, end, discarded, property);
            if end.is_empty() {
                interaction.end_actions = None;
            }
        }
        if interaction.end_actions.is_some() && !super::synthesized_end_actions(interaction) {
            interaction.end_actions = None;
            discarded.note("discarded-prototype-end-action", property);
        }
    }
    interactions.retain_mut(|interaction| {
        let non_empty = !interaction.actions.is_empty()
            || interaction
                .end_actions
                .as_ref()
                .is_some_and(|end| !end.is_empty());
        if !non_empty {
            return false;
        }
        if probe
            .encode_prototype_interactions(std::slice::from_ref(interaction))
            .is_ok()
        {
            return true;
        }
        if interaction.condition.take().is_some() {
            discarded.note("discarded-prototype-action", property);
            if probe
                .encode_prototype_interactions(std::slice::from_ref(interaction))
                .is_ok()
            {
                return true;
            }
        }
        discarded.note("discarded-prototype-action", property);
        false
    });
}

fn discarded_effect_note(kind: &str) -> Option<&'static str> {
    match kind {
        "motion-blur" => Some("discarded-motion-blur-effect"),
        "zoom-blur" => Some("discarded-zoom-blur-effect"),
        "color-controls" => Some("discarded-color-controls-effect"),
        _ => None,
    }
}

fn discard_typed_effects(
    effects: &mut Vec<crate::scene::Effect>,
    discarded: &mut DiscardCollector,
    property: &str,
) -> Vec<Option<usize>> {
    let mut mapping = Vec::with_capacity(effects.len());
    let mut next = 0usize;
    effects.retain(|effect| {
        if let Some(note) = discarded_effect_note(&effect.kind) {
            discarded.note(note, property);
            mapping.push(None);
            false
        } else {
            mapping.push(Some(next));
            next += 1;
            true
        }
    });
    mapping
}

fn discard_json_effects(
    effects: &mut Vec<Value>,
    discarded: &mut DiscardCollector,
    property: &str,
) -> Vec<Option<usize>> {
    let mut mapping = Vec::with_capacity(effects.len());
    let mut next = 0usize;
    effects.retain(|effect| {
        if let Some(note) = effect
            .get("kind")
            .and_then(Value::as_str)
            .and_then(discarded_effect_note)
        {
            discarded.note(note, property);
            mapping.push(None);
            false
        } else {
            mapping.push(Some(next));
            next += 1;
            true
        }
    });
    mapping
}

fn remap_effect_binding_key(key: &str, old_to_new: &[Option<usize>]) -> Option<String> {
    let Some(rest) = key.strip_prefix("effects.") else {
        return Some(key.to_owned());
    };
    let (index, suffix) = match rest.split_once('.') {
        Some((index, suffix)) => (index, format!(".{suffix}")),
        None => (rest, String::new()),
    };
    if index.is_empty() || !index.bytes().all(|byte| byte.is_ascii_digit()) {
        return Some(key.to_owned());
    }
    let Ok(old) = index.parse::<usize>() else {
        return Some(key.to_owned());
    };
    let Some(entry) = old_to_new.get(old) else {
        return Some(key.to_owned());
    };
    entry.map(|new| format!("effects.{new}{suffix}"))
}

fn remap_effect_bindings(bindings: &mut BTreeMap<String, String>, old_to_new: &[Option<usize>]) {
    if old_to_new
        .iter()
        .enumerate()
        .all(|(index, next)| *next == Some(index))
    {
        return;
    }
    let previous = std::mem::take(bindings);
    for (key, value) in previous {
        if let Some(next) = remap_effect_binding_key(&key, old_to_new) {
            bindings.insert(next, value);
        }
    }
}

fn remap_json_effect_bindings(fields: &mut BTreeMap<String, Value>, old_to_new: &[Option<usize>]) {
    if old_to_new
        .iter()
        .enumerate()
        .all(|(index, next)| *next == Some(index))
    {
        return;
    }
    let empty = {
        let Some(Value::Object(bindings)) = fields.get_mut("bindings") else {
            return;
        };
        let previous = std::mem::take(bindings);
        for (key, value) in previous {
            if let Some(next) = remap_effect_binding_key(&key, old_to_new) {
                bindings.insert(next, value);
            }
        }
        bindings.is_empty()
    };
    if empty {
        fields.remove("bindings");
    }
}

/// Remove shared text-style properties that FIG has no representation for.
/// Parsing first keeps malformed style payloads fail-closed (they still error
/// in `plan_style`); only properties that would otherwise trigger
/// `unrepresentable_text_style` are dropped from a valid style.
fn discard_unrepresentable_text_style(
    style: &mut crate::design_system::SharedStyle,
    style_id: &str,
    discarded: &mut DiscardCollector,
) {
    let Ok(text) = serde_json::from_value::<crate::font::TextStyle>(style.value.clone()) else {
        return;
    };
    let Some(object) = style.value.as_object_mut() else {
        return;
    };
    let base = format!("designSystem.styles.{style_id}.value");
    if !text.fallbacks.is_empty() {
        object.remove("fallbacks");
        discarded.note("discarded-text-style-fallbacks", &format!("{base}.fallbacks"));
    }
    if matches!(
        text.line_box_baseline.as_str(),
        "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
    ) {
        object.remove("lineBoxBaseline");
        discarded.note("discarded-text-style-line-box-baseline", &format!("{base}.lineBoxBaseline"));
    }
    if !text.list.is_empty() && text.list != "none" {
        for key in [
            "list",
            "listLevel",
            "listSpacing",
            "listStart",
            "listStartOffset",
            "isFirstLineOfList",
            "checklistChecked",
            "listPrefix",
            "listSuffix",
            "listBullet",
            "listNumberStyle",
        ] {
            object.remove(key);
        }
        discarded.note("discarded-text-style-list", &format!("{base}.list"));
    }
    if !matches!(text.wrap_style.as_str(), "" | "auto" | "balance" | "pretty") {
        object.remove("wrapStyle");
        discarded.note("discarded-text-style-wrap-style", &format!("{base}.wrapStyle"));
    }
    if !matches!(text.truncation.as_str(), "" | "none" | "ending") {
        object.remove("truncation");
        object.remove("maxLines");
        discarded.note("discarded-text-style-truncation", &format!("{base}.truncation"));
    }
}

/// Explicit compatibility copy: discard only the authored features a caller
/// may continue without (#3717 painted outline masks, #3786 motion/zoom blur,
/// #3760 set-visibility prototype actions, #3823 color-controls effects, #3912 stale component overrides
/// whose target layer is missing, and shared text-style properties FIG cannot
/// express such as lists). Every other unsupported feature still fails closed
/// in `encode_canvas`, and the source is never mutated.
pub(super) fn discard_fig_compat_features(
    doc: &mut Document,
    discarded: &mut BTreeSet<String>,
) -> BTreeSet<AffectedNote> {
    let mut report = DiscardCollector::new(doc);
    let _ = discard_unresolved_instance_overrides(doc, &mut report);
    if let Some(settings) = doc.color_management.as_mut()
        && settings.compositing_space.take().is_some()
    {
        report.resource(
            "discarded-display-p3-compositing-space",
            "colorManagement.compositingSpace",
        );
    }
    let node_ids: HashSet<String> = doc.nodes.keys().cloned().collect();
    if let Some(system) = &mut doc.design_system {
        if !system.sketch_datasets.is_empty() {
            system.sketch_datasets.clear();
            report.resource("discarded-sketch-data", "designSystem.sketchDatasets");
        }
        for (style_id, style) in system.styles.iter_mut() {
            let base = format!("designSystem.styles.{style_id}");
            if style.sketch_corners.take().is_some() {
                report.note("discarded-sketch-corners", &format!("{base}.sketchCorners"));
            }
            if style.kind == "text" {
                discard_unrepresentable_text_style(style, style_id, &mut report);
            }
            if style.kind == "effect" && style.value.as_array().is_some() {
                if let Some(effects) = style.value.as_array_mut() {
                    let mapping = discard_json_effects(effects, &mut report, &format!("{base}.value"));
                    remap_effect_bindings(&mut style.bindings, &mapping);
                }
                let _ = discard_typed_effects(&mut style.effects, &mut report, &format!("{base}.effects"));
            } else {
                let mapping = discard_typed_effects(&mut style.effects, &mut report, &format!("{base}.effects"));
                remap_effect_bindings(&mut style.bindings, &mapping);
            }
            discard_shared_style_features(style, &base, &node_ids, &mut report);
        }
    }
    let style_caps = style_capabilities(doc);
    let keep_draw_brushes: HashSet<String> = doc
        .nodes
        .iter()
        .filter(|(_, n)| is_fig_source_vector_brush(doc, n))
        .map(|(id, _)| id.clone())
        .collect();
    let keep_draw_text_paths: HashSet<String> = doc
        .nodes
        .iter()
        .filter(|(_, n)| is_fig_source_text_path(doc, n))
        .map(|(id, _)| id.clone())
        .collect();
    let keep_draw_repeats: HashSet<String> = doc
        .nodes
        .iter()
        .filter(|(_, n)| is_fig_source_repeat(doc, n))
        .map(|(id, _)| id.clone())
        .collect();
    let mut removed_roots = Vec::new();
    for node in doc.nodes.values_mut() {
        report.enter_id(&node.id);
        let mapping = discard_typed_effects(&mut node.effects, &mut report, "effects");
        remap_effect_bindings(&mut node.bindings, &mapping);
        node.effects
            .retain_mut(|effect| discard_effect_features(effect, &mut report, "effects"));
        for paint in &mut node.fills {
            discard_paint_features(paint, &node_ids, &mut report, "fills");
        }
        for stroke in &mut node.strokes {
            discard_paint_features(&mut stroke.paint, &node_ids, &mut report, "strokes");
            if super::stroke_center_dashes_unrepresentable(stroke) {
                stroke.center_dashes = false;
                report.note("discarded-center-dashes", "strokes.centerDashes");
            }
        }
        if node.sketch_fade.take().is_some() {
            report.note("discarded-sketch-fade", crate::components::SKETCH_FADE_OVERRIDE_KEY);
        }
        if node.sketch_data.take().is_some() {
            report.note("discarded-sketch-data", concat!("sketch", "Data"));
        }
        if node.mask_chain == Some(crate::scene::MaskChain::Break) {
            node.mask_chain = None;
            report.note("discarded-mask-chain-break", "maskChain");
        }
        if node.auto_corners || node.corner_style.is_some() || node.corner_styles.is_some() {
            let property = if node.auto_corners {
                "autoCorners"
            } else if node.corner_style.is_some() {
                "cornerStyle"
            } else {
                "cornerStyles"
            };
            node.auto_corners = false;
            node.corner_style = None;
            node.corner_styles = None;
            report.note("discarded-sketch-corners", property);
        }
        let mut style_changed = false;
        node.style_refs.retain(|field, id| {
            let keep = style_field_encodable(&style_caps, id, field);
            style_changed |= !keep;
            keep
        });
        if style_changed {
            report.note("discarded-style-reference", "styleRefs");
        }
        if !keep_draw_brushes.contains(&node.id) && node.vector_brush.take().is_some() {
            report.note("discarded-vector-brush", "vectorBrush");
        }
        if !keep_draw_text_paths.contains(&node.id) && node.text_path.take().is_some() {
            report.note("discarded-text-path", "textPath");
        }
        if !keep_draw_repeats.contains(&node.id) && node.repeat.take().is_some() {
            report.note("discarded-repeat", "repeat");
        }
        if node.connector.take().is_some() {
            report.note("discarded-connector", "connector");
            removed_roots.push(node.id.clone());
        }
        if node.board.take().is_some() {
            report.note("discarded-whiteboard", "board");
            removed_roots.push(node.id.clone());
        }
        if let Some(instance) = node.instance.as_mut() {
            let mut empty_paths = Vec::new();
            for (path, fields) in instance.overrides.iter_mut() {
                let prefix = format!("instance.overrides.{path}");
                let mut mapping = None;
                if let Some(effects) = fields.get_mut("effects").and_then(Value::as_array_mut) {
                    mapping = Some(discard_json_effects(effects, &mut report, &format!("{prefix}.effects")));
                }
                if let Some(mapping) = mapping {
                    remap_json_effect_bindings(fields, &mapping);
                }
                discard_override_fields(fields, &style_caps, &node_ids, &mut report, &prefix);
                if fields.is_empty() {
                    empty_paths.push(path.clone());
                }
            }
            for path in empty_paths {
                instance.overrides.remove(&path);
            }
        }
    }
    report.leave();
    if !removed_roots.is_empty() {
        remove_node_subtrees(doc, &removed_roots);
        // Removing connectors/whiteboards inside a component template can leave
        // instance overrides pointing into the deleted subtree.
        let _ = discard_unresolved_instance_overrides(doc, &mut report);
    }
    discard_unencodable_slot_contents(doc, &mut report);
    for node in doc.nodes.values_mut() {
        report.enter_id(&node.id);
        if node.mask
            && node.mask_type.as_deref() == Some("shape")
            && !fig_hidden_sketch_outline(node)
            && (!node.visible
                || node
                    .fills
                    .iter()
                    .any(|paint| paint.visible && paint.opacity > 0.)
                || node.strokes.iter().any(|stroke| {
                    stroke.visible
                        && stroke.width > 0.
                        && stroke.paint.visible
                        && stroke.paint.opacity > 0.
                })
                || node.effects.iter().any(|effect| effect.visible))
        {
            let was_visible = node.visible;
            for paint in &mut node.fills {
                paint.visible = false;
            }
            for stroke in &mut node.strokes {
                stroke.visible = false;
            }
            for effect in &mut node.effects {
                effect.visible = false;
            }
            if !was_visible {
                node.visible = true;
            }
            report.note(
                "discarded-outline-mask-style",
                if was_visible { "fills" } else { "visible" },
            );
        }
    }
    report.leave();
    // A Sketch shape mask clips with its geometric silhouette, independent of
    // its authored fills/strokes. FIG only has OUTLINE/ALPHA/LUMINANCE masks:
    // the written mask is an OUTLINE mask whose coverage comes from visible
    // fill geometry. After its own style is hidden — and for shape masks that
    // were already unpainted, hidden with non-outline properties, or built from
    // boolean shape operands — an empty fill list leaves OUTLINE with no
    // coverage and clips every masked sibling away. Add a neutral geometry
    // carrier fill across the mask subtree so the reopened FIG keeps the clip
    // while never painting the discarded style.
    let mut shape_masks = Vec::new();
    for node in doc.nodes.values_mut() {
        if node.mask
            && node.mask_type.as_deref() == Some("shape")
            && !fig_hidden_sketch_outline(node)
        {
            node.mask_type = Some("outline".into());
            node.visible = true;
            shape_masks.push(node.id.clone());
        }
    }
    let mut pending = shape_masks;
    let mut visited = HashSet::new();
    while let Some(id) = pending.pop() {
        if !visited.insert(id.clone()) {
            continue;
        }
        let Some(node) = doc.nodes.get_mut(&id) else {
            continue;
        };
        if !node
            .fills
            .iter()
            .any(|paint| paint.visible && paint.opacity > 0.)
        {
            let mut fill = blank_paint("solid");
            fill.color = "#ffffff".into();
            node.fills.push(fill);
        }
        pending.extend(node.children.iter().cloned());
    }
    if let Some(mut prototype) = doc.prototype.take() {
        for (node_id, interactions) in prototype.interactions.iter_mut() {
            report.enter_id(node_id);
            discard_interaction_list(doc, interactions, &mut report, "prototype.interactions");
        }
        report.leave();
        doc.prototype = Some(prototype);
    }
    discard_override_prototype_interactions(doc, &mut report);
    discard_conflicting_overlay_positions(doc, &mut report);
    prune_unencodable_prototype_interactions(doc, &mut report);
    report.finish(discarded)
}

fn remove_node_subtrees(doc: &mut Document, roots: &[String]) -> HashSet<String> {
    let mut removed = HashSet::new();
    let mut pending: Vec<String> = roots.to_vec();
    while let Some(id) = pending.pop() {
        if !removed.insert(id.clone()) {
            continue;
        }
        if let Some(node) = doc.nodes.get(&id) {
            pending.extend(node.children.iter().cloned());
        }
    }
    doc.nodes.retain(|id, _| !removed.contains(id));
    for page in doc.pages.iter_mut() {
        page.children.retain(|id| !removed.contains(id));
    }
    for node in doc.nodes.values_mut() {
        node.children.retain(|id| !removed.contains(id));
    }
    if let Some(prototype) = doc.prototype.as_mut() {
        prototype.interactions.retain(|id, _| !removed.contains(id));
        if prototype
            .start_node
            .as_ref()
            .is_some_and(|id| removed.contains(id))
        {
            prototype.start_node = None;
        }
        if let Some(flows) = prototype.flows.as_mut() {
            flows.retain(|flow| !removed.contains(&flow.start_node));
        }
    }
    doc.reviews.retain(|review| {
        review
            .node_id
            .as_deref()
            .is_none_or(|id| !removed.contains(id))
    });
    if let Some(system) = doc.design_system.as_mut() {
        system.font_sources.retain(|id, _| !removed.contains(id));
    }
    removed
}

/// A FIG archive stores an overlay destination's placement on the target
/// frame. Two actions that place the same destination differently cannot both
/// be encoded; the compatibility copy keeps the first placement and drops the
/// conflicting per-action position instead of failing the whole export.
fn effect_kind_supported(kind: &str) -> bool {
    matches!(
        kind,
        "shadow"
            | "inner-shadow"
            | "blur"
            | "gaussian-blur"
            | "background-blur"
            | "glass"
            | "noise"
            | "texture"
    )
}

fn discard_effect_features(
    effect: &mut Effect,
    discarded: &mut DiscardCollector,
    property: &str,
) -> bool {
    if effect.gradient_blur.take().is_some() || effect.inactive_gradient_blur.take().is_some() {
        discarded.note("discarded-gradient-blur", property);
    }
    if !effect_kind_supported(&effect.kind) {
        discarded.note("discarded-unsupported-effect", property);
        return false;
    }
    true
}

fn normalize_tile(paint: &mut Paint, discarded: &mut DiscardCollector, property: &str) {
    use crate::pattern_fill::{GRID, NONE, STAGGER_HORIZONTAL, STAGGER_VERTICAL};
    let clear = {
        let Some(tile) = paint.tile.as_mut() else {
            return;
        };
        if tile.mode == NONE {
            true
        } else {
            let mut changed = false;
            if !matches!(
                tile.mode.as_str(),
                GRID | STAGGER_HORIZONTAL | STAGGER_VERTICAL
            ) {
                tile.mode = GRID.to_owned();
                changed = true;
            }
            if tile.size != [0., 0.] {
                tile.size = [0., 0.];
                changed = true;
            }
            if tile.offset != [0., 0.] {
                tile.offset = [0., 0.];
                changed = true;
            }
            if changed {
                discarded.note("discarded-pattern-tile-settings", property);
            }
            false
        }
    };
    if clear {
        paint.tile = None;
        return;
    }
    if paint.kind == "image" && paint.transform.is_some() {
        paint.transform = None;
        discarded.note("discarded-pattern-tile-settings", property);
    }
}

fn discard_paint_features(
    paint: &mut Paint,
    node_ids: &HashSet<String>,
    discarded: &mut DiscardCollector,
    property: &str,
) {
    if paint.color_interpolation.take().is_some() {
        discarded.note("discarded-sketch-gradient-interpolation", property);
    }
    if paint
        .spread_method
        .take()
        .is_some_and(|spread| spread != GradientSpread::Pad)
    {
        discarded.note("discarded-gradient-spread", property);
    }
    if paint.video.take().is_some() || paint.video_settings.take().is_some() {
        discarded.note("discarded-video-paint", property);
    }
    if let Some(mesh) = paint.mesh.take() {
        discarded.note("discarded-mesh-gradient", property);
        if paint.kind == "mesh" {
            paint.kind = "solid".into();
            if let Some(first) = mesh.points.first() {
                paint.color = first.color.clone();
                paint.opacity = (paint.opacity * first.opacity).clamp(0., 1.);
            }
            paint.stops.clear();
            paint.angle = 0.;
            paint.transform = None;
            paint.source_node_id = None;
            paint.tile = None;
        }
    }
    match paint.kind.as_str() {
        "pattern" => {
            let source_ok = paint
                .source_node_id
                .as_deref()
                .filter(|id| !id.is_empty())
                .is_some_and(|id| node_ids.contains(id));
            if !source_ok {
                paint.kind = "solid".into();
                if paint.color.trim().is_empty() {
                    paint.color = "#000000".into();
                }
                paint.stops.clear();
                paint.angle = 0.;
                paint.transform = None;
                paint.tile = None;
                paint.source_node_id = None;
                discarded.note("discarded-dynamic-pattern", property);
            } else {
                normalize_tile(paint, discarded, property);
            }
        }
        "image" => {
            normalize_tile(paint, discarded, property);
            if paint.image.is_none() {
                paint.kind = "solid".into();
                if paint.color.trim().is_empty() {
                    paint.color = "#000000".into();
                }
                paint.tile = None;
                paint.transform = None;
                paint.adjust = None;
                paint.fit = "cover".into();
                discarded.note("discarded-missing-image", property);
            }
        }
        "solid" | "linear" | "radial" | "angular" | "diamond" => {}
        _ => {
            paint.kind = "solid".into();
            if paint.color.trim().is_empty() {
                paint.color = "#000000".into();
            }
            paint.stops.clear();
            paint.angle = 0.;
            paint.transform = None;
            paint.tile = None;
            paint.source_node_id = None;
            discarded.note("discarded-unsupported-paint", property);
        }
    }
}

fn discard_paint_json(
    paint: &mut Value,
    node_ids: &HashSet<String>,
    discarded: &mut DiscardCollector,
    property: &str,
) {
    let Some(object) = paint.as_object_mut() else {
        return;
    };
    if object.remove("colorInterpolation").is_some() {
        discarded.note("discarded-sketch-gradient-interpolation", property);
    }
    if object
        .get("spreadMethod")
        .and_then(Value::as_str)
        .is_some_and(|spread| spread != "pad")
    {
        object.remove("spreadMethod");
        discarded.note("discarded-gradient-spread", property);
    }
    if object.remove("video").is_some() || object.remove("videoSettings").is_some() {
        discarded.note("discarded-video-paint", property);
    }
    if let Some(mesh) = object.remove("mesh") {
        discarded.note("discarded-mesh-gradient", property);
        if object.get("kind").and_then(Value::as_str) == Some("mesh") {
            let color = mesh
                .pointer("/points/0/color")
                .and_then(Value::as_str)
                .unwrap_or("#000000")
                .to_owned();
            object.insert("kind".into(), serde_json::json!("solid"));
            object.insert("color".into(), serde_json::json!(color));
            for key in ["stops", "angle", "transform", "sourceNodeId", "tile"] {
                object.remove(key);
            }
        }
    }
    if object.get("kind").and_then(Value::as_str) == Some("pattern") {
        let source_ok = object
            .get("sourceNodeId")
            .and_then(Value::as_str)
            .is_some_and(|id| node_ids.contains(id));
        if !source_ok {
            object.insert("kind".into(), serde_json::json!("solid"));
            if !object
                .get("color")
                .and_then(Value::as_str)
                .is_some_and(|color| !color.trim().is_empty())
            {
                object.insert("color".into(), serde_json::json!("#000000"));
            }
            for key in ["sourceNodeId", "tile", "stops", "angle", "transform"] {
                object.remove(key);
            }
            discarded.note("discarded-dynamic-pattern", property);
        }
    }
    let clear_tile = object
        .get_mut("tile")
        .and_then(Value::as_object_mut)
        .is_some_and(|tile| {
            if tile.get("mode").and_then(Value::as_str) == Some("none") {
                return true;
            }
            let mut changed = false;
            if !matches!(
                tile.get("mode").and_then(Value::as_str),
                Some("grid" | "stagger_horizontal" | "stagger_vertical")
            ) {
                tile.insert("mode".into(), serde_json::json!("grid"));
                changed = true;
            }
            let zero = serde_json::json!([0.0, 0.0]);
            if tile.get("size").is_some_and(|size| size != &zero) {
                tile.insert("size".into(), zero.clone());
                changed = true;
            }
            if tile.get("offset").is_some_and(|offset| offset != &zero) {
                tile.insert("offset".into(), zero);
                changed = true;
            }
            if changed {
                discarded.note("discarded-pattern-tile-settings", property);
            }
            false
        });
    if clear_tile {
        object.remove("tile");
        return;
    }
    if object.get("kind").and_then(Value::as_str) == Some("image")
        && object.get("tile").is_some()
        && object.get("transform").is_some()
    {
        object.remove("transform");
        discarded.note("discarded-pattern-tile-settings", property);
    }
}

fn style_capabilities(doc: &Document) -> HashMap<String, [bool; 5]> {
    let mut out = HashMap::new();
    let Some(system) = &doc.design_system else {
        return out;
    };
    for (id, style) in &system.styles {
        let nonempty = style
            .value
            .as_array()
            .is_some_and(|values| !values.is_empty());
        let caps = match style.kind.as_str() {
            "paint" => [
                // A paint style with no fills is still encodable on
                // `styleRefs.fills`: the override clears fills and links the
                // style's stroke/effect part (common Sketch outline styles).
                true,
                nonempty || !style.strokes.is_empty() || style.effects.is_empty(),
                !style.effects.is_empty(),
                false,
                false,
            ],
            "effect" => [false, false, true, false, false],
            "text" => [false, false, false, true, false],
            "grid" => [false, false, false, false, true],
            _ => [false; 5],
        };
        out.insert(id.clone(), caps);
    }
    out
}

fn style_field_encodable(caps: &HashMap<String, [bool; 5]>, id: &str, field: &str) -> bool {
    let Some(caps) = caps.get(id) else {
        return false;
    };
    match field {
        "fills" => caps[0],
        "strokes" => caps[1],
        "effects" => caps[2],
        "textStyle" => caps[3],
        "layoutGrids" => caps[4],
        _ => false,
    }
}

fn discard_shared_style_features(
    style: &mut crate::design_system::SharedStyle,
    base: &str,
    node_ids: &HashSet<String>,
    discarded: &mut DiscardCollector,
) {
    match style.kind.as_str() {
        "paint" => {
            if let Ok(mut paints) = serde_json::from_value::<Vec<Paint>>(style.value.clone()) {
                for paint in &mut paints {
                    discard_paint_features(paint, node_ids, discarded, &format!("{base}.value"));
                }
                if let Ok(value) = serde_json::to_value(&paints) {
                    style.value = value;
                }
            } else if let Some(values) = style.value.as_array_mut() {
                for value in values {
                    discard_paint_json(value, node_ids, discarded, &format!("{base}.value"));
                }
                if serde_json::from_value::<Vec<Paint>>(style.value.clone()).is_err() {
                    style.value = serde_json::json!([]);
                    discarded.note("discarded-shared-style", &format!("{base}.value"));
                }
            } else {
                style.value = serde_json::json!([]);
                discarded.note("discarded-shared-style", &format!("{base}.value"));
            }
            for stroke in &mut style.strokes {
                discard_paint_features(&mut stroke.paint, node_ids, discarded, &format!("{base}.strokes"));
                if super::stroke_center_dashes_unrepresentable(stroke) {
                    stroke.center_dashes = false;
                    discarded.note("discarded-center-dashes", &format!("{base}.strokes.centerDashes"));
                }
            }
        }
        "effect" => {
            let mut mapping = None;
            if let Some(effects) = style.value.as_array_mut() {
                mapping = Some(discard_json_effects(effects, discarded, &format!("{base}.value")));
                effects.retain_mut(|effect| discard_effect_json(effect, discarded, &format!("{base}.value")));
            }
            if let Some(mapping) = mapping {
                remap_effect_bindings(&mut style.bindings, &mapping);
            }
            if serde_json::from_value::<Vec<Effect>>(style.value.clone()).is_err() {
                style.value = serde_json::json!([]);
                discarded.note("discarded-shared-style", &format!("{base}.value"));
            }
        }
        _ => {}
    }
    style
        .effects
        .retain_mut(|effect| discard_effect_features(effect, discarded, &format!("{base}.effects")));
}

fn discard_effect_json(
    effect: &mut Value,
    discarded: &mut DiscardCollector,
    property: &str,
) -> bool {
    let Some(object) = effect.as_object_mut() else {
        return true;
    };
    if object.remove("gradientBlur").is_some() || object.remove("inactiveGradientBlur").is_some() {
        discarded.note("discarded-gradient-blur", property);
    }
    if let Some(kind) = object.get("kind").and_then(Value::as_str)
        && !effect_kind_supported(kind)
    {
        discarded.note("discarded-unsupported-effect", property);
        return false;
    }
    true
}

fn discard_override_fields(
    fields: &mut BTreeMap<String, Value>,
    caps: &HashMap<String, [bool; 5]>,
    node_ids: &HashSet<String>,
    discarded: &mut DiscardCollector,
    prefix: &str,
) {
    if let Some(Value::Object(refs)) = fields.get("styleRefs") {
        let mut changed = false;
        let keep: serde_json::Map<String, Value> = refs
            .iter()
            .filter_map(|(field, id)| {
                let keep = id
                    .as_str()
                    .is_some_and(|id| style_field_encodable(caps, id, field));
                changed |= !keep;
                keep.then(|| (field.clone(), id.clone()))
            })
            .collect();
        if changed {
            discarded.note(
                "discarded-component-override-style",
                &format!("{prefix}.styleRefs"),
            );
            if keep.is_empty() {
                fields.remove("styleRefs");
            } else {
                fields.insert("styleRefs".into(), Value::Object(keep));
            }
        }
    }
    if let Some(value) = fields.get_mut("fills") {
        if let Ok(mut paints) = serde_json::from_value::<Vec<Paint>>(value.clone()) {
            for paint in &mut paints {
                discard_paint_features(paint, node_ids, discarded, &format!("{prefix}.fills"));
            }
            if let Ok(next) = serde_json::to_value(&paints) {
                *value = next;
            }
        } else if let Some(values) = value.as_array_mut() {
            for value in values {
                discard_paint_json(value, node_ids, discarded, &format!("{prefix}.fills"));
            }
        }
    }
    if let Some(values) = fields.get_mut("strokes").and_then(Value::as_array_mut) {
        for value in values {
            if let Some(paint) = value.get_mut("paint") {
                discard_paint_json(paint, node_ids, discarded, &format!("{prefix}.strokes"));
            }
            let dashed = value
                .get("dash")
                .and_then(Value::as_str)
                .is_some_and(|dash| !dash.trim().is_empty());
            if dashed && value.get("centerDashes").and_then(Value::as_bool) == Some(true) {
                if let Some(object) = value.as_object_mut() {
                    object.remove("centerDashes");
                }
                discarded.note("discarded-center-dashes", &format!("{prefix}.strokes.centerDashes"));
            }
        }
    }
    let mut mapping = None;
    if let Some(effects) = fields.get_mut("effects").and_then(Value::as_array_mut) {
        mapping = Some(discard_json_effects(effects, discarded, &format!("{prefix}.effects")));
    }
    if let Some(mapping) = mapping {
        remap_json_effect_bindings(fields, &mapping);
    }
    if let Some(effects) = fields.get_mut("effects").and_then(Value::as_array_mut) {
        effects.retain_mut(|effect| discard_effect_json(effect, discarded, &format!("{prefix}.effects")));
    }
}

fn discard_override_prototype_interactions(doc: &mut Document, discarded: &mut DiscardCollector) {
    let mut updates: Vec<(String, String, Option<Value>)> = Vec::new();
    for (node_id, node) in doc.nodes.iter() {
        let Some(instance) = node.instance.as_ref() else {
            continue;
        };
        discarded.enter_id(node_id);
        for (path, fields) in instance.overrides.iter() {
            let Some(raw) = fields.get("prototypeInteractions") else {
                continue;
            };
            let Ok(mut interactions) =
                serde_json::from_value::<Vec<crate::prototype::Interaction>>(raw.clone())
            else {
                continue;
            };
            let had_items = !interactions.is_empty();
            let before = interactions.clone();
            let property = format!("instance.overrides.{path}.prototypeInteractions");
            discard_interaction_list(doc, &mut interactions, discarded, &property);
            if interactions != before {
                if had_items && interactions.is_empty() {
                    updates.push((node_id.clone(), path.clone(), None));
                } else if let Ok(value) = serde_json::to_value(interactions) {
                    updates.push((node_id.clone(), path.clone(), Some(value)));
                }
            }
        }
        discarded.leave();
    }
    apply_override_interaction_updates(doc, updates);
}

fn prune_unencodable_prototype_interactions(doc: &mut Document, discarded: &mut DiscardCollector) {
    let mut updated_prototype: Option<crate::prototype::Prototype> = None;
    let mut override_updates: Vec<(String, String, Option<Value>)> = Vec::new();
    {
        let mut probe = super::FigExporter::new(doc);
        if let Some(proto) = doc.prototype.as_ref() {
            let mut next = proto.clone();
            let mut changed = false;
            for (node_id, interactions) in next.interactions.iter_mut() {
                let before = interactions.clone();
                discarded.enter_id(node_id);
                prune_unencodable_interactions(
                    &mut probe,
                    interactions,
                    discarded,
                    "prototype.interactions",
                );
                if *interactions != before {
                    changed = true;
                }
            }
            discarded.leave();
            if changed {
                updated_prototype = Some(next);
            }
        }
        for (node_id, node) in doc.nodes.iter() {
            let Some(instance) = node.instance.as_ref() else {
                continue;
            };
            discarded.enter_id(node_id);
            for (path, fields) in instance.overrides.iter() {
                let Some(raw) = fields.get("prototypeInteractions") else {
                    continue;
                };
                let Ok(mut interactions) =
                    serde_json::from_value::<Vec<crate::prototype::Interaction>>(raw.clone())
                else {
                    continue;
                };
                let had_items = !interactions.is_empty();
                let before = interactions.clone();
                let property = format!("instance.overrides.{path}.prototypeInteractions");
                prune_unencodable_interactions(&mut probe, &mut interactions, discarded, &property);
                if interactions != before {
                    if had_items && interactions.is_empty() {
                        override_updates.push((node_id.clone(), path.clone(), None));
                    } else if let Ok(value) = serde_json::to_value(interactions) {
                        override_updates.push((node_id.clone(), path.clone(), Some(value)));
                    }
                }
            }
            discarded.leave();
        }
    }
    if let Some(next) = updated_prototype {
        doc.prototype = Some(next);
    }
    apply_override_interaction_updates(doc, override_updates);
}

fn apply_override_interaction_updates(
    doc: &mut Document,
    updates: Vec<(String, String, Option<Value>)>,
) {
    for (node_id, path, next) in updates {
        let Some(instance) = doc
            .nodes
            .get_mut(&node_id)
            .and_then(|node| node.instance.as_mut())
        else {
            continue;
        };
        let remove_path = if let Some(fields) = instance.overrides.get_mut(&path) {
            match next {
                Some(value) => {
                    fields.insert("prototypeInteractions".into(), value);
                }
                None => {
                    fields.remove("prototypeInteractions");
                }
            }
            fields.is_empty()
        } else {
            false
        };
        if remove_path {
            instance.overrides.remove(&path);
        }
    }
}

fn discard_conflicting_overlay_positions(doc: &mut Document, discarded: &mut DiscardCollector) {
    let Some(mut prototype) = doc.prototype.take() else {
        return;
    };
    let mut chosen: HashMap<String, serde_json::Map<String, serde_json::Value>> = HashMap::new();
    fn visit(
        actions: &mut [Action],
        doc: &Document,
        chosen: &mut HashMap<String, serde_json::Map<String, serde_json::Value>>,
        discarded: &mut DiscardCollector,
    ) {
        for action in actions.iter_mut() {
            if matches!(action.kind.as_str(), "overlay" | "swap-overlay")
                && let (Some(target), Some(position)) =
                    (action.target.clone(), action.overlay_position.as_ref())
                && super::overlay::overlay_position_representable(position)
            {
                if let Some(fields) = super::overlay::derive_overlay_frame_fields(doc, position) {
                    match chosen.get(&target) {
                        Some(existing) if existing != &fields => {
                            action.overlay_position = None;
                            discarded.note("discarded-overlay-position", "prototype.interactions");
                        }
                        Some(_) => {}
                        None => {
                            chosen.insert(target, fields);
                        }
                    }
                }
            }
            if let Some(then) = action.then_actions.as_mut() {
                visit(then, doc, chosen, discarded);
            }
            if let Some(alternative) = action.else_actions.as_mut() {
                visit(alternative, doc, chosen, discarded);
            }
        }
    }
    for (node_id, interactions) in prototype.interactions.iter_mut() {
        discarded.enter_id(node_id);
        for interaction in interactions.iter_mut() {
            visit(&mut interaction.actions, doc, &mut chosen, discarded);
            if let Some(end) = interaction.end_actions.as_mut() {
                visit(end, doc, &mut chosen, discarded);
            }
        }
    }
    discarded.leave();
    doc.prototype = Some(prototype);
}
