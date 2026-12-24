use super::super::blank_paint;
use super::easing;
use super::override_path::{instance_override_swaps, resolve_override_template_lazy};
use super::{
    Document, fig_hidden_sketch_outline, is_fig_source_repeat, is_fig_source_text_path,
    is_fig_source_vector_brush,
};
use crate::prototype::Action;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

fn discard_unresolved_instance_overrides(doc: &mut Document) -> bool {
    let mut to_remove: Vec<(String, Vec<String>)> = Vec::new();
    {
        let mut templates = HashMap::new();
        for (id, node) in doc.nodes.iter() {
            let Some(instance) = node.instance.as_ref() else {
                continue;
            };
            if instance.overrides.is_empty() || !doc.nodes.contains_key(&instance.component_id) {
                continue;
            }
            let swaps = instance_override_swaps(&instance.overrides);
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
                to_remove.push((id.clone(), unresolved));
            }
        }
    }
    let discarded = !to_remove.is_empty();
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
    discarded
}

fn discard_actions(actions: &mut Vec<Action>, note: &mut bool, discarded: &mut BTreeSet<String>) {
    actions.retain_mut(|action| {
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
                *note = true;
            } else {
                discarded.insert("discarded-prototype-action".to_owned());
            }
            return false;
        }
        if let Some(then) = action.then_actions.as_mut() {
            discard_actions(then, note, discarded);
        }
        if let Some(alternative) = action.else_actions.as_mut() {
            discard_actions(alternative, note, discarded);
        }
        if action
            .easing_curve
            .as_deref()
            .is_some_and(|curve| easing::transition_wire(Some(curve)).is_none())
        {
            action.easing_curve = None;
            discarded.insert("discarded-prototype-easing".to_owned());
        }
        if matches!(action.kind.as_str(), "overlay" | "swap-overlay")
            && let Some(pos) = action.overlay_position.as_mut()
        {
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
                discarded.insert("discarded-overlay-settings".to_owned());
            }
        }
        true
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
    discarded: &mut BTreeSet<String>,
) -> Vec<Option<usize>> {
    let mut mapping = Vec::with_capacity(effects.len());
    let mut next = 0usize;
    effects.retain(|effect| {
        if let Some(note) = discarded_effect_note(&effect.kind) {
            discarded.insert(note.to_owned());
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
    discarded: &mut BTreeSet<String>,
) -> Vec<Option<usize>> {
    let mut mapping = Vec::with_capacity(effects.len());
    let mut next = 0usize;
    effects.retain(|effect| {
        if let Some(note) = effect
            .get("kind")
            .and_then(Value::as_str)
            .and_then(discarded_effect_note)
        {
            discarded.insert(note.to_owned());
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
    discarded: &mut BTreeSet<String>,
) {
    let Ok(text) = serde_json::from_value::<crate::font::TextStyle>(style.value.clone()) else {
        return;
    };
    let Some(object) = style.value.as_object_mut() else {
        return;
    };
    if !text.fallbacks.is_empty() {
        object.remove("fallbacks");
        discarded.insert("discarded-text-style-fallbacks".to_owned());
    }
    if matches!(
        text.line_box_baseline.as_str(),
        "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
    ) {
        object.remove("lineBoxBaseline");
        discarded.insert("discarded-text-style-line-box-baseline".to_owned());
    }
    if !text.list.is_empty() && text.list != "none" {
        object.remove("list");
        object.remove("listLevel");
        object.remove("listSpacing");
        discarded.insert("discarded-text-style-list".to_owned());
    }
    if !matches!(
        text.wrap_style.as_str(),
        "" | "auto" | "balance" | "pretty"
    ) {
        object.remove("wrapStyle");
        discarded.insert("discarded-text-style-wrap-style".to_owned());
    }
    if !matches!(text.truncation.as_str(), "" | "none" | "ending") {
        object.remove("truncation");
        object.remove("maxLines");
        discarded.insert("discarded-text-style-truncation".to_owned());
    }
}

/// Explicit compatibility copy: discard only the authored features a caller
/// may continue without (#3717 painted outline masks, #3786 motion/zoom blur,
/// #3760 set-visibility prototype actions, #3823 color-controls effects, #3912 stale component overrides
/// whose target layer is missing, and shared text-style properties FIG cannot
/// express such as lists). Every other unsupported feature still fails closed
/// in `encode_canvas`, and the source is never mutated.
pub(super) fn discard_fig_compat_features(doc: &mut Document) -> BTreeSet<String> {
    let mut discarded = BTreeSet::new();
    if discard_unresolved_instance_overrides(doc) {
        discarded.insert("discarded-unresolved-component-override".to_owned());
    }
    if let Some(settings) = doc.color_management.as_mut()
        && settings.compositing_space.take().is_some()
    {
        discarded.insert("discarded-display-p3-compositing-space".to_owned());
    }
    if let Some(system) = &mut doc.design_system {
        for style in system.styles.values_mut() {
            if style.kind == "text" {
                discard_unrepresentable_text_style(style, &mut discarded);
            }
            if style.kind == "effect" && style.value.as_array().is_some() {
                if let Some(effects) = style.value.as_array_mut() {
                    let mapping = discard_json_effects(effects, &mut discarded);
                    remap_effect_bindings(&mut style.bindings, &mapping);
                }
                let _ = discard_typed_effects(&mut style.effects, &mut discarded);
            } else {
                let mapping = discard_typed_effects(&mut style.effects, &mut discarded);
                remap_effect_bindings(&mut style.bindings, &mapping);
            }
        }
    }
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
        let mapping = discard_typed_effects(&mut node.effects, &mut discarded);
        remap_effect_bindings(&mut node.bindings, &mapping);
        if !keep_draw_brushes.contains(&node.id) && node.vector_brush.take().is_some() {
            discarded.insert("discarded-vector-brush".to_owned());
        }
        if !keep_draw_text_paths.contains(&node.id) && node.text_path.take().is_some() {
            discarded.insert("discarded-text-path".to_owned());
        }
        if !keep_draw_repeats.contains(&node.id) && node.repeat.take().is_some() {
            discarded.insert("discarded-repeat".to_owned());
        }
        if node.connector.take().is_some() {
            discarded.insert("discarded-connector".to_owned());
            removed_roots.push(node.id.clone());
        }
        if node.board.take().is_some() {
            discarded.insert("discarded-whiteboard".to_owned());
            removed_roots.push(node.id.clone());
        }
        if let Some(instance) = node.instance.as_mut() {
            if !instance.slot_contents.is_empty() {
                instance.slot_contents.clear();
                discarded.insert("discarded-slot-content".to_owned());
            }
            for fields in instance.overrides.values_mut() {
                let mut mapping = None;
                if let Some(effects) = fields.get_mut("effects").and_then(Value::as_array_mut) {
                    mapping = Some(discard_json_effects(effects, &mut discarded));
                }
                if let Some(mapping) = mapping {
                    remap_json_effect_bindings(fields, &mapping);
                }
            }
        }
    }
    if !removed_roots.is_empty() {
        remove_node_subtrees(doc, &removed_roots);
    }
    for node in doc.nodes.values_mut() {
        if node.mask
            && node.mask_type.as_deref() == Some("shape")
            && !fig_hidden_sketch_outline(node)
            && node.visible
            && (node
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
            for paint in &mut node.fills {
                paint.visible = false;
            }
            for stroke in &mut node.strokes {
                stroke.visible = false;
            }
            for effect in &mut node.effects {
                effect.visible = false;
            }
            discarded.insert("discarded-outline-mask-style".to_owned());
        }
    }
    // A Sketch shape mask clips with its geometric silhouette, independent of
    // its authored fills/strokes. FIG only has OUTLINE/ALPHA/LUMINANCE masks:
    // the written mask is an OUTLINE mask whose coverage comes from visible
    // fill geometry. After its own style is hidden — and for shape masks that
    // were already unpainted or built from boolean shape operands — an empty
    // fill list leaves OUTLINE with no coverage and clips every masked sibling
    // away. Add a neutral geometry carrier fill across the mask subtree so the
    // reopened FIG keeps the clip while never painting the discarded style.
    let mut shape_masks = Vec::new();
    for node in doc.nodes.values_mut() {
        if node.mask && node.mask_type.as_deref() == Some("shape") && node.visible {
            node.mask_type = Some("outline".into());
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
    if let Some(prototype) = doc.prototype.as_mut() {
        let mut found = false;
        for interactions in prototype.interactions.values_mut() {
            for interaction in interactions.iter_mut() {
                discard_actions(&mut interaction.actions, &mut found, &mut discarded);
                if let Some(end) = interaction.end_actions.as_mut() {
                    discard_actions(end, &mut found, &mut discarded);
                    if end.is_empty() {
                        interaction.end_actions = None;
                    }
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
        if found {
            discarded.insert("discarded-set-visibility-action".to_owned());
        }
    }
    discard_conflicting_overlay_positions(doc, &mut discarded);
    discarded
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
fn discard_conflicting_overlay_positions(doc: &mut Document, discarded: &mut BTreeSet<String>) {
    let Some(mut prototype) = doc.prototype.take() else {
        return;
    };
    let mut chosen: HashMap<String, serde_json::Map<String, serde_json::Value>> = HashMap::new();
    fn visit(
        actions: &mut [Action],
        doc: &Document,
        chosen: &mut HashMap<String, serde_json::Map<String, serde_json::Value>>,
        discarded: &mut BTreeSet<String>,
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
                            discarded.insert("discarded-overlay-position".to_owned());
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
    for interactions in prototype.interactions.values_mut() {
        for interaction in interactions.iter_mut() {
            visit(&mut interaction.actions, doc, &mut chosen, discarded);
            if let Some(end) = interaction.end_actions.as_mut() {
                visit(end, doc, &mut chosen, discarded);
            }
        }
    }
    doc.prototype = Some(prototype);
}
