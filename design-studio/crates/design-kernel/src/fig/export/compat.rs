use super::super::blank_paint;
use super::easing;
use super::override_path::{instance_override_swaps, resolve_override_template_lazy};
use super::{
    Document, fig_hidden_sketch_outline, is_fig_source_repeat, is_fig_source_text_path,
    is_fig_source_vector_brush,
};
use crate::prototype::Action;
use crate::scene::{Effect, GradientSpread, Paint};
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
    if !matches!(text.wrap_style.as_str(), "" | "auto" | "balance" | "pretty") {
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
    let node_ids: HashSet<String> = doc.nodes.keys().cloned().collect();
    if let Some(system) = &mut doc.design_system {
        if !system.sketch_datasets.is_empty() {
            system.sketch_datasets.clear();
            discarded.insert("discarded-sketch-data".to_owned());
        }
        for style in system.styles.values_mut() {
            if style.sketch_corners.take().is_some() {
                discarded.insert("discarded-sketch-corners".to_owned());
            }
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
            discard_shared_style_features(style, &node_ids, &mut discarded);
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
        let mapping = discard_typed_effects(&mut node.effects, &mut discarded);
        remap_effect_bindings(&mut node.bindings, &mapping);
        node.effects
            .retain_mut(|effect| discard_effect_features(effect, &mut discarded));
        for paint in &mut node.fills {
            discard_paint_features(paint, &node_ids, &mut discarded);
        }
        for stroke in &mut node.strokes {
            discard_paint_features(&mut stroke.paint, &node_ids, &mut discarded);
            if super::stroke_center_dashes_unrepresentable(stroke) {
                stroke.center_dashes = false;
                discarded.insert("discarded-center-dashes".to_owned());
            }
        }
        if node.sketch_fade.take().is_some() {
            discarded.insert("discarded-sketch-fade".to_owned());
        }
        if node.sketch_data.take().is_some() {
            discarded.insert("discarded-sketch-data".to_owned());
        }
        if node.mask_chain == Some(crate::scene::MaskChain::Break) {
            node.mask_chain = None;
            discarded.insert("discarded-mask-chain-break".to_owned());
        }
        if node.auto_corners || node.corner_style.is_some() || node.corner_styles.is_some() {
            node.auto_corners = false;
            node.corner_style = None;
            node.corner_styles = None;
            discarded.insert("discarded-sketch-corners".to_owned());
        }
        let mut style_changed = false;
        node.style_refs.retain(|field, id| {
            let keep = style_field_encodable(&style_caps, id, field);
            style_changed |= !keep;
            keep
        });
        if style_changed {
            discarded.insert("discarded-style-reference".to_owned());
        }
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
            let mut empty_paths = Vec::new();
            for (path, fields) in instance.overrides.iter_mut() {
                let mut mapping = None;
                if let Some(effects) = fields.get_mut("effects").and_then(Value::as_array_mut) {
                    mapping = Some(discard_json_effects(effects, &mut discarded));
                }
                if let Some(mapping) = mapping {
                    remap_json_effect_bindings(fields, &mapping);
                }
                discard_override_fields(fields, &style_caps, &node_ids, &mut discarded);
                if fields.is_empty() {
                    empty_paths.push(path.clone());
                }
            }
            for path in empty_paths {
                instance.overrides.remove(&path);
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
                // Maintained interactions only encode Figma's synthesized
                // inverse on release. Custom end actions have no native wire
                // representation, so the compatibility copy omits them and
                // keeps the native release behavior.
                if interaction.end_actions.is_some()
                    && !super::synthesized_end_actions(interaction)
                {
                    interaction.end_actions = None;
                    discarded.insert("discarded-prototype-end-action".to_owned());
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

fn discard_effect_features(effect: &mut Effect, discarded: &mut BTreeSet<String>) -> bool {
    if effect.gradient_blur.take().is_some() || effect.inactive_gradient_blur.take().is_some() {
        discarded.insert("discarded-gradient-blur".to_owned());
    }
    if !effect_kind_supported(&effect.kind) {
        discarded.insert("discarded-unsupported-effect".to_owned());
        return false;
    }
    true
}

fn normalize_tile(paint: &mut Paint, discarded: &mut BTreeSet<String>) {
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
                discarded.insert("discarded-pattern-tile-settings".to_owned());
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
        discarded.insert("discarded-pattern-tile-settings".to_owned());
    }
}

fn discard_paint_features(
    paint: &mut Paint,
    node_ids: &HashSet<String>,
    discarded: &mut BTreeSet<String>,
) {
    if paint.color_interpolation.take().is_some() {
        discarded.insert("discarded-sketch-gradient-interpolation".to_owned());
    }
    if paint
        .spread_method
        .take()
        .is_some_and(|spread| spread != GradientSpread::Pad)
    {
        discarded.insert("discarded-gradient-spread".to_owned());
    }
    if paint.video.take().is_some() || paint.video_settings.take().is_some() {
        discarded.insert("discarded-video-paint".to_owned());
    }
    if let Some(mesh) = paint.mesh.take() {
        discarded.insert("discarded-mesh-gradient".to_owned());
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
                discarded.insert("discarded-dynamic-pattern".to_owned());
            } else {
                normalize_tile(paint, discarded);
            }
        }
        "image" => {
            normalize_tile(paint, discarded);
            if paint.image.is_none() {
                paint.kind = "solid".into();
                if paint.color.trim().is_empty() {
                    paint.color = "#000000".into();
                }
                paint.tile = None;
                paint.transform = None;
                paint.adjust = None;
                paint.fit = "cover".into();
                discarded.insert("discarded-missing-image".to_owned());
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
            discarded.insert("discarded-unsupported-paint".to_owned());
        }
    }
}

fn discard_paint_json(
    paint: &mut Value,
    node_ids: &HashSet<String>,
    discarded: &mut BTreeSet<String>,
) {
    let Some(object) = paint.as_object_mut() else {
        return;
    };
    if object.remove("colorInterpolation").is_some() {
        discarded.insert("discarded-sketch-gradient-interpolation".to_owned());
    }
    if object
        .get("spreadMethod")
        .and_then(Value::as_str)
        .is_some_and(|spread| spread != "pad")
    {
        object.remove("spreadMethod");
        discarded.insert("discarded-gradient-spread".to_owned());
    }
    if object.remove("video").is_some() || object.remove("videoSettings").is_some() {
        discarded.insert("discarded-video-paint".to_owned());
    }
    if let Some(mesh) = object.remove("mesh") {
        discarded.insert("discarded-mesh-gradient".to_owned());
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
            discarded.insert("discarded-dynamic-pattern".to_owned());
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
                discarded.insert("discarded-pattern-tile-settings".to_owned());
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
        discarded.insert("discarded-pattern-tile-settings".to_owned());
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
    node_ids: &HashSet<String>,
    discarded: &mut BTreeSet<String>,
) {
    match style.kind.as_str() {
        "paint" => {
            if let Ok(mut paints) = serde_json::from_value::<Vec<Paint>>(style.value.clone()) {
                for paint in &mut paints {
                    discard_paint_features(paint, node_ids, discarded);
                }
                if let Ok(value) = serde_json::to_value(&paints) {
                    style.value = value;
                }
            } else if let Some(values) = style.value.as_array_mut() {
                for value in values {
                    discard_paint_json(value, node_ids, discarded);
                }
                if serde_json::from_value::<Vec<Paint>>(style.value.clone()).is_err() {
                    style.value = serde_json::json!([]);
                    discarded.insert("discarded-shared-style".to_owned());
                }
            } else {
                style.value = serde_json::json!([]);
                discarded.insert("discarded-shared-style".to_owned());
            }
            for stroke in &mut style.strokes {
                discard_paint_features(&mut stroke.paint, node_ids, discarded);
                if super::stroke_center_dashes_unrepresentable(stroke) {
                    stroke.center_dashes = false;
                    discarded.insert("discarded-center-dashes".to_owned());
                }
            }
        }
        "effect" => {
            let mut mapping = None;
            if let Some(effects) = style.value.as_array_mut() {
                mapping = Some(discard_json_effects(effects, discarded));
                effects.retain_mut(|effect| discard_effect_json(effect, discarded));
            }
            if let Some(mapping) = mapping {
                remap_effect_bindings(&mut style.bindings, &mapping);
            }
            if serde_json::from_value::<Vec<Effect>>(style.value.clone()).is_err() {
                style.value = serde_json::json!([]);
                discarded.insert("discarded-shared-style".to_owned());
            }
        }
        _ => {}
    }
    style
        .effects
        .retain_mut(|effect| discard_effect_features(effect, discarded));
}

fn discard_effect_json(effect: &mut Value, discarded: &mut BTreeSet<String>) -> bool {
    let Some(object) = effect.as_object_mut() else {
        return true;
    };
    if object.remove("gradientBlur").is_some() || object.remove("inactiveGradientBlur").is_some() {
        discarded.insert("discarded-gradient-blur".to_owned());
    }
    if let Some(kind) = object.get("kind").and_then(Value::as_str)
        && !effect_kind_supported(kind)
    {
        discarded.insert("discarded-unsupported-effect".to_owned());
        return false;
    }
    true
}

fn discard_override_fields(
    fields: &mut BTreeMap<String, Value>,
    caps: &HashMap<String, [bool; 5]>,
    node_ids: &HashSet<String>,
    discarded: &mut BTreeSet<String>,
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
            discarded.insert("discarded-component-override-style".to_owned());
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
                discard_paint_features(paint, node_ids, discarded);
            }
            if let Ok(next) = serde_json::to_value(&paints) {
                *value = next;
            }
        } else if let Some(values) = value.as_array_mut() {
            for value in values {
                discard_paint_json(value, node_ids, discarded);
            }
        }
    }
    if let Some(values) = fields.get_mut("strokes").and_then(Value::as_array_mut) {
        for value in values {
            if let Some(paint) = value.get_mut("paint") {
                discard_paint_json(paint, node_ids, discarded);
            }
            let dashed = value
                .get("dash")
                .and_then(Value::as_str)
                .is_some_and(|dash| !dash.trim().is_empty());
            if dashed && value.get("centerDashes").and_then(Value::as_bool) == Some(true) {
                if let Some(object) = value.as_object_mut() {
                    object.remove("centerDashes");
                }
                discarded.insert("discarded-center-dashes".to_owned());
            }
        }
    }
    let mut mapping = None;
    if let Some(effects) = fields.get_mut("effects").and_then(Value::as_array_mut) {
        mapping = Some(discard_json_effects(effects, discarded));
    }
    if let Some(mapping) = mapping {
        remap_json_effect_bindings(fields, &mapping);
    }
    if let Some(effects) = fields.get_mut("effects").and_then(Value::as_array_mut) {
        effects.retain_mut(|effect| discard_effect_json(effect, discarded));
    }
}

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
