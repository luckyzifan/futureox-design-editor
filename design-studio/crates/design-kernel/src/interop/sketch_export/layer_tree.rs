//! Heap-backed iterative layer export and post-child layer finalization for
//! `.sketch` archives. Keeping the traversal iterative with an explicit depth
//! bound guarantees O(1) native/WASM call-stack usage regardless of nesting
//! depth (issue #6854).

use super::{
    ExportedImages, SplitContour, boolean_code, collect_sketch_object_lossy,
    effect_needs_legacy_model, export_prepared_layer, exported_symbol_id,
    externalize_userinfo_data_images, fidelity_helpers, has_mixed_corner_styles,
    native_text_projection_map, note_lossy, prepare_layer_head, sketch_text_behaviour,
};
use crate::interop::convert::{
    Error, Result, SketchExportRefusal, is_sketch_stack, sections, sketch_binding, sketch_id,
    sketch_metadata_and_archive::apply_sketch_layer_flags,
    sketch_styles::{
        SKETCH_FRAME_BACKGROUND_MIRROR, adaptable_apply_layer,
        export_sketch_node_userinfo_fields, native_effect_projection, save_appearance_receipts,
        sketch_first_enabled_artboard_background, stroke_model_receipt, stroke_needs_model_receipt,
    },
    swatches,
};
use crate::math::Transform;
use crate::scene::{Document, Node};
use serde_json::{Map, Value, json};
use std::collections::{BTreeSet, HashSet};

/// Matches `Document::validate`'s 64-level nesting depth cap (`scene/schema.rs`).
/// Depth 0 is a page-root layer; depth `> MAX_SKETCH_EXPORT_DEPTH` fails closed.
pub(super) const MAX_SKETCH_EXPORT_DEPTH: usize = 64;

pub(super) fn exported_node_boolean_code(n: &Node) -> Option<i64> {
    if let Some(op) = n.boolean_operation {
        return Some(boolean_code(op));
    }
    if let Some(op) = n.boolean_operand_operation {
        return Some(op.sketch_code());
    }
    n.bindings
        .get("sketchOperandBooleanOperation")
        .and_then(|raw| serde_json::from_str::<crate::boolean::Operation>(raw).ok())
        .map(boolean_code)
}

fn shape_group_children_match_source(doc: &Document, n: &Node, source: &Value) -> bool {
    let native_codes = source["nativeBooleanCodes"].as_bool() == Some(true);
    n.children.iter().enumerate().skip(1).all(|(index, child_id)| {
        let Some(child) = doc.nodes.get(child_id) else {
            return false;
        };
        let Some(child_op) = child.boolean_operand_operation else {
            return true;
        };
        let expected = match (native_codes, source["operations"][index].as_i64()) {
            (false, Some(2)) => Some(3),
            (false, Some(3)) => Some(2),
            (_, code) => code,
        };
        expected == Some(child_op.sketch_code())
    })
}

pub(super) struct PendingLayer {
    pub id: String,
    pub node: Option<Box<Node>>,
    pub layer: Map<String, Value>,
    pub class: &'static str,
    pub lossy: Vec<String>,
    pub contour_split: Option<Vec<SplitContour>>,
    pub pending_user_prototype: Option<Value>,
    pub pending_flow_overlay_overrides: Option<Value>,
    pub preserved_source_faces: Map<String, Value>,
    pub responsive_sketch_instance: bool,
    pub world: Transform,
    pub child_ids: Vec<String>,
    pub next_child: usize,
    pub exported_children: Vec<Value>,
}

pub(super) enum LayerHead {
    Done(Value),
    Pending(Box<PendingLayer>),
}

/// Export a layer subtree iteratively on the heap so native 2 MiB worker stacks
/// and 1 MiB WASM linear stacks never overflow on deeply nested documents.
pub(super) fn export_layer_iterative(
    doc: &Document,
    id: &str,
    parent: Transform,
    images: &mut ExportedImages,
    descendants: bool,
) -> Result<Value> {
    let mut stack: Vec<Box<PendingLayer>> = Vec::new();
    let mut active: HashSet<String> = HashSet::new();
    active.insert(id.to_owned());

    match prepare_layer_head(doc, id, parent, images, descendants)? {
        LayerHead::Done(value) => return Ok(value),
        LayerHead::Pending(frame) => {
            if frame.child_ids.is_empty() {
                return finalize_layer_tail(doc, frame, images);
            }
            stack.push(frame);
        }
    }

    loop {
        let next_child = {
            let top = stack.last_mut().expect("non-empty export stack");
            if top.next_child < top.child_ids.len() {
                let child_id = top.child_ids[top.next_child].clone();
                top.next_child += 1;
                Some((child_id, top.world))
            } else {
                None
            }
        };

        if let Some((child_id, child_parent)) = next_child {
            // `stack.len()` equals the child's depth (root is depth 0, its direct
            // children are depth 1, ..., depth 64 is admitted, depth 65 refuses).
            if stack.len() > MAX_SKETCH_EXPORT_DEPTH || !active.insert(child_id.clone()) {
                return Err(Error::SketchRefusal(
                    SketchExportRefusal::LayerNestingLimit {
                        layer: child_id,
                        max_depth: MAX_SKETCH_EXPORT_DEPTH,
                    },
                ));
            }
            match prepare_layer_head(doc, &child_id, child_parent, images, true)? {
                LayerHead::Done(value) => {
                    active.remove(&child_id);
                    stack
                        .last_mut()
                        .expect("parent frame")
                        .exported_children
                        .push(value);
                }
                LayerHead::Pending(frame) => {
                    if frame.child_ids.is_empty() {
                        active.remove(&child_id);
                        let value = finalize_layer_tail(doc, frame, images)?;
                        stack
                            .last_mut()
                            .expect("parent frame")
                            .exported_children
                            .push(value);
                    } else {
                        stack.push(frame);
                    }
                }
            }
        } else {
            let frame = stack.pop().expect("completed frame");
            active.remove(&frame.id);
            let value = finalize_layer_tail(doc, frame, images)?;
            if let Some(parent_frame) = stack.last_mut() {
                parent_frame.exported_children.push(value);
            } else {
                return Ok(value);
            }
        }
    }
}

#[inline(never)]
pub(super) fn finalize_layer_tail(
    doc: &Document,
    pending: Box<PendingLayer>,
    images: &mut ExportedImages,
) -> Result<Value> {
    let PendingLayer {
        id,
        node,
        mut layer,
        class,
        mut lossy,
        contour_split,
        pending_user_prototype,
        pending_flow_overlay_overrides,
        preserved_source_faces,
        responsive_sketch_instance,
        exported_children,
        ..
    } = *pending;
    if let Some(n) = node.as_deref() {
        let mut children = exported_children;
        if let Some(contours) = contour_split.as_ref() {
            let corner_radii: Vec<f64> = n
                .bindings
                .get(crate::sketch_keys::POINT_CORNER_RADII)
                .and_then(|raw| serde_json::from_str(raw).ok())
                .unwrap_or_default();
            let mut emitted = Vec::with_capacity(contours.len());
            for (index, contour) in contours.iter().enumerate() {
                let part_id = sketch_id(&format!("{id}/sketch-contour-{}", index + 1));
                let mut part = crate::facet::sample_node(&part_id, "vector");
                part.name = format!("{} contour {}", n.name, index + 1);
                part.width = n.width;
                part.height = n.height;
                part.smoothing = n.smoothing;
                part.network = Some(contour.network.clone().into());
                if !corner_radii.is_empty() {
                    let radii: Vec<f64> = contour
                        .source_vertices
                        .iter()
                        .map(|&source| corner_radii.get(source).copied().unwrap_or(0.))
                        .collect();
                    if radii.iter().any(|radius| *radius != 0.) {
                        part.bindings.insert(
                            crate::sketch_keys::POINT_CORNER_RADII.into(),
                            serde_json::to_string(&radii).unwrap_or_default(),
                        );
                    }
                }
                emitted.push(export_prepared_layer(
                    doc,
                    &part_id,
                    Some(part),
                    Transform::default(),
                    images,
                    false,
                )?);
            }
            children = emitted;
        }
        if class == "shapeGroup"
            && let Some(operation) = n.boolean_operation
        {
            if let Some(rule) = operation.compound_rule() {
                if let Some(style) = layer.get_mut("style") {
                    style["windingRule"] = json!(if rule == "nonzero" { 0 } else { 1 });
                }
            }
            let source = n
                .bindings
                .get("sketchSourceShapeGroup")
                .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
            let unchanged = source.as_ref().is_some_and(|source| {
                serde_json::from_value::<Vec<String>>(source["children"].clone())
                    .ok()
                    .as_ref()
                    == Some(&n.children)
                    && n.bindings
                        .get("sketchShapeGroupMappedOperation")
                        .and_then(|raw| serde_json::from_str::<crate::boolean::Operation>(raw).ok())
                        == Some(operation)
                    && shape_group_children_match_source(doc, n, source)
            });
            if unchanged {
                let source = source.as_ref().unwrap();
                // Old FDs already modelled 2 and 3 with reversed meanings.
                // Encode what the editable FD shows, including mixed sequences.
                let encode = |value: &Value| match (
                    source["nativeBooleanCodes"].as_bool() == Some(true),
                    value.as_i64(),
                ) {
                    (false, Some(2)) => json!(3),
                    (false, Some(3)) => json!(2),
                    _ => value.clone(),
                };
                layer.insert(
                    "booleanOperation".into(),
                    encode(&source["parentOperation"]),
                );
                for (index, child) in children.iter_mut().enumerate() {
                    child["booleanOperation"] = encode(&source["operations"][index]);
                }
            } else {
                if let Some(first) = children.first_mut() {
                    first["booleanOperation"] = json!(-1);
                }
                for (index, child) in children.iter_mut().enumerate().skip(1) {
                    let code = n
                        .children
                        .get(index)
                        .and_then(|child_id| doc.nodes.get(child_id))
                        .and_then(|child_node| child_node.boolean_operand_operation)
                        .map(crate::boolean::OperandOperation::sketch_code)
                        .unwrap_or_else(|| boolean_code(operation));
                    child["booleanOperation"] = json!(code);
                }
            }
        }
        if layer
            .get("groupLayout")
            .and_then(|layout| layout.get("stackingOrder"))
            .and_then(Value::as_u64)
            == Some(1)
        {
            children.reverse();
        }
        if class == "group" && (n.kind == "section" || n.component_set) {
            sections::export(doc, n, &mut layer, &mut children)?;
        }
        if !children.is_empty() {
            if class == "group"
                && n.kind == "group"
                && n.clip
                && !n.graphic
                && !n.component_set
                && !layer.contains_key("clippingBehavior")
            {
                // A native ordinary group cannot carry editable clip-contents.
                // Keep the layer intact and report the loss through userInfo.
                note_lossy(&mut lossy, "group-clip-not-expressible-in-sketch");
            }
            layer.insert("layers".into(), Value::Array(children));
        } else if class == "shapeGroup" {
            layer.insert("layers".into(), json!([]));
        }
        let mut outline_mask_info = None;
        if n.mask && n.mask_type.as_deref() == Some("outline") {
            let fill_vis: Vec<bool> = n.fills.iter().map(|p| p.visible).collect();
            let stroke_vis: Vec<bool> = n.strokes.iter().map(|s| s.visible).collect();
            let had_visible = fill_vis.iter().any(|v| *v) || stroke_vis.iter().any(|v| *v);
            if had_visible {
                note_lossy(&mut lossy, "outline-mask-paint-disabled-for-native-sketch");
            }
            if let Some(style_obj) = layer.get_mut("style").and_then(Value::as_object_mut) {
                for key in ["fills", "borders"] {
                    if let Some(parts) = style_obj.get_mut(key).and_then(Value::as_array_mut) {
                        for part in parts {
                            if let Some(map) = part.as_object_mut() {
                                map.insert("isEnabled".into(), json!(false));
                            }
                        }
                    }
                }
            }
            outline_mask_info = Some(json!({"fills": fill_vis, "strokes": stroke_vis}));
        }
        if n.mask {
            layer.insert("hasClippingMask".into(), json!(true));
            match n.mask_type.as_deref() {
                Some("shape" | "outline") => {
                    layer.insert("clippingMaskMode".into(), json!(0));
                }
                // An omitted maskType is the model's default alpha mask, not
                // Sketch's default outline mask. Preserve its rendered behavior
                // through an archive round-trip.
                None | Some("alpha") => {
                    layer.insert("clippingMaskMode".into(), json!(1));
                }
                Some("luminance") => {
                    return Err(Error::SketchRefusal(SketchExportRefusal::LuminanceMask));
                }
                Some(_) => {}
            }
        }
        // Kernel-native payloads that Sketch cannot express travel through
        // our userInfo namespace: the component definition (variants and
        // properties) survives symbol round-trips this way.
        let mut user_info = Map::new();
        export_sketch_node_userinfo_fields(n, &mut user_info, &mut lossy);
        user_info.insert("originalId".into(), json!(id));
        if let Some(style) = layer.get("style") {
            save_appearance_receipts(n, style, &mut user_info);
        }
        if let Some(saved) = outline_mask_info {
            user_info.insert("outlineMask".into(), saved);
        }
        if responsive_sketch_instance {
            user_info.insert("responsiveSymbolInstance".into(), json!(true));
        }
        if n.sketch_layer_style_overridden {
            user_info.insert(
                crate::components::SKETCH_LAYER_STYLE_OVERRIDDEN_OVERRIDE_KEY.into(),
                json!(true),
            );
        }
        if n.sketch_text_style_overridden {
            user_info.insert("sketchTextStyleOverridden".into(), json!(true));
        }
        // Admission scales shapePath points only when this marker is set.
        // Native Sketch ignores the namespace; the coordinates themselves are
        // already frame-normalized strings.
        if class == "shapePath" {
            user_info.insert("geometryUnits".into(), json!("normalized"));
        }
        if let Some(l) = &n.layout {
            use crate::layout::Align::{Center, End, UnsafeCenter, UnsafeEnd};
            let sketch_stack = is_sketch_stack(doc, n);
            let linked_wrap = l.wrap
                && l.align_content.is_none()
                && l.sketch_wrap_alignment.is_none()
                && matches!(l.align, UnsafeCenter | UnsafeEnd);
            // Record a stackAlignment receipt for Figma-origin stacks so
            // Figma-specific distribution/safe-clamping/AABB rules round-trip
            // cleanly through .sketch, and for wrapped Sketch stacks whose
            // lines share alignItems. Plain unwrapped Sketch stacks emit no
            // synthetic hint because Sketch 2026.4.2 native codes are exact.
            let needs_hint = !sketch_stack
                || linked_wrap
                || matches!(l.justify, Center | End)
                || matches!(l.align, Center | End);
            if needs_hint {
                let mut saved = json!({"align":l.align,"justify":l.justify});
                if !sketch_stack {
                    saved["figmaStack"] = json!(true);
                }
                if linked_wrap {
                    saved["linkedLines"] = json!(true);
                }
                user_info.insert("stackAlignment".into(), saved);
            }
        }
        let portable_zoom = n.effects.iter().any(|effect| effect.zoom_blur.is_some())
            && !crate::zoom_blur::sketch_sampling(doc, n);
        if portable_zoom || n.effects.iter().any(effect_needs_legacy_model) {
            let mut receipt =
                json!({"native":native_effect_projection(&layer["style"]),"effects":n.effects});
            if portable_zoom {
                receipt["portableZoom"] = json!(true);
            }
            user_info.insert("legacyEffectModel".into(), receipt);
        }

        if n.kind == "text" {
            if !preserved_source_faces.is_empty() {
                user_info.insert(
                    "preservedSourceFaces".into(),
                    Value::Object(preserved_source_faces),
                );
            }
            let mut model = json!({"native":native_text_projection_map(&layer),"style":n.text_style,"runs":n.text_runs,"fontSize":n.font_size});
            if sketch_binding(doc, n, crate::fig::weight::KEY).is_some() {
                model["weightSlots"] = json!(crate::fig::weight::WeightSlots::read(doc, n));
            }
            crate::interop::convert::text_features::remember_fallback_paint(&mut model, n);
            user_info.insert("textModel".into(), model);
            let behaviour = sketch_text_behaviour(n);
            let wrap = n.text_style.as_ref().is_some_and(|s| s.wrap);
            if wrap != (behaviour != 0) {
                user_info.insert(
                    "textWrap".into(),
                    json!({"textBehaviour": behaviour, "text": n.text, "wrap": wrap}),
                );
            }
        }
        if let Some(key) = &n.component_key {
            user_info.insert("componentKey".into(), json!(key));
        }
        if n.component_set {
            user_info.insert("componentSet".into(), json!(true));
        }
        if let Some(c) = &n.component {
            user_info.insert(
                "component".into(),
                serde_json::to_value(c).unwrap_or(Value::Null),
            );
        }
        if let Some(instance) = &n.instance {
            let mut exported_instance = (**instance).clone();
            let mut materialized_geometry = false;
            if n.children.iter().any(|id| {
                doc.nodes
                    .get(id)
                    .is_some_and(|child| child.instance_origin.is_none())
            }) {
                let derived = fidelity_helpers::derive_materialized_instance_overrides(
                    doc,
                    n,
                    &instance.component_id,
                    &instance.overrides,
                );
                if !derived.is_empty() {
                    for (path, fields) in derived {
                        let entry = exported_instance.overrides.entry(path).or_default();
                        for (field, value) in fields {
                            entry.entry(field).or_insert(value);
                        }
                    }
                    materialized_geometry = true;
                }
            }
            let mut instance_val = serde_json::to_value(&exported_instance).unwrap_or(Value::Null);
            if doc
                .nodes
                .get(&instance.component_id)
                .and_then(|master| sketch_binding(doc, master, "sketchInstalledWireID"))
                .is_some()
            {
                instance_val["componentId"] =
                    json!(exported_symbol_id(doc, &instance.component_id));
            }
            externalize_userinfo_data_images(&mut instance_val, images);
            if materialized_geometry {
                user_info.insert("materializedInstanceGeometry".into(), json!(true));
            }
            user_info.insert("instance".into(), instance_val);
            if let Some(raw_stale) = n.bindings.get(crate::sketch_keys::STALE_OVERRIDES)
                && let Ok(mut stale_val) = serde_json::from_str::<Value>(raw_stale)
            {
                externalize_userinfo_data_images(&mut stale_val, images);
                // An explicit replacement wins over a dormant swap in both
                // native and private payloads, including subsequent reopens.
                if let Some(entries) = stale_val.as_array_mut() {
                    entries.retain(|entry| {
                        entry["missingLocalSwap"] != true
                            || layer
                                .get("overrideValues")
                                .and_then(Value::as_array)
                                .is_some_and(|values| {
                                    values.iter().any(|v| {
                                        v["overrideName"] == entry["overrideName"]
                                            && v["value"] == entry["value"]
                                    })
                                })
                    });
                }
                user_info.insert("staleOverrides".into(), stale_val);
            }
        }
        if let Some(inst) = &n.instance
            && !inst.property_values.is_empty()
        {
            user_info.insert(
                "instanceProperties".into(),
                serde_json::to_value(&inst.property_values).unwrap_or(Value::Null),
            );
        }
        // Sketch symbol instances get their grids from the master. The
        // editor's resolved frame also carries a grid, which the Sketch
        // instance cannot own. The master preserves the original appearance.
        if let Some(grid) = &n.layout_grid
            && n.instance.is_none()
        {
            user_info.insert(
                "layoutGrid".into(),
                serde_json::to_value(grid).unwrap_or(Value::Null),
            );
        }
        if !n.layout_grids.is_empty() && n.instance.is_none() {
            user_info.insert("layoutGrids".into(), json!(&n.layout_grids));
        }
        if class != "rectangle" && has_mixed_corner_styles(n) {
            user_info.insert(
                "cornerStyles".into(),
                json!({"radii": n.radii, "styles": n.corner_styles}),
            );
        }
        if let Some(overflow) = n.prototype_overflow {
            use crate::prototype::Overflow;
            layer.insert(
                "prototypeScrolling".into(),
                json!(match overflow {
                    Overflow::None => 0,
                    Overflow::Horizontal => 1,
                    Overflow::Vertical => 2,
                    Overflow::Both => 3,
                }),
            );
            user_info.insert("prototypeOverflow".into(), json!(overflow));
        }
        if n.kind == "frame"
            && let Some(raw) = sketch_binding(doc, n, "sketchOverlay")
            && let Ok(overlay) = serde_json::from_str::<Value>(raw)
            && let Some(interaction @ 0..=2) = overlay["interaction"].as_i64()
        {
            layer.insert("presentationStyle".into(), json!(1));
            layer.insert("overlayBackgroundInteraction".into(), json!(interaction));
            let settings = if overlay["settings"]["_class"] == "MSImmutableFlowOverlaySettings" {
                overlay["settings"].clone()
            } else {
                json!({"_class":"MSImmutableFlowOverlaySettings","offset":"{0, 0}","overlayType":0,
                    "sourceAnchor":"{0.5, 0.5}","overlayAnchor":"{0.5, 0.5}"})
            };
            layer.insert("overlaySettings".into(), settings);
            if let Some(style) = layer.get_mut("style").and_then(Value::as_object_mut) {
                for (field, name) in [("fills", "fill"), ("blurs", "blur")] {
                    let part = &overlay["backdrop"][name];
                    if part["_class"] == name && part["layeringType"] == 2 {
                        if let Some(items) = style
                            .entry(field)
                            .or_insert_with(|| json!([]))
                            .as_array_mut()
                        {
                            items.push(part.clone());
                        }
                    }
                }
            }
        }
        if n.kind == "frame"
            && let Some(raw) = sketch_binding(doc, n, crate::sketch_keys::PROTOTYPE_VIEWPORT)
            && let Ok(viewport) = serde_json::from_str::<Value>(raw)
            && let (Some(w), Some(h)) = (viewport["width"].as_f64(), viewport["height"].as_f64())
            && (1. ..=100_000.).contains(&w)
            && (1. ..=100_000.).contains(&h)
        {
            layer.insert("prototypeScrollingArea".into(), json!(1));
            layer.insert("prototypeViewport".into(), json!({
                "_class":"MSImmutablePrototypeViewport","name":viewport["name"].as_str().unwrap_or("Custom"),
                "size":format!("{{{w}, {h}}}")
            }));
        }
        if let Some(raw) = sketch_binding(doc, n, crate::fig_prototype::FIG_OVERLAY_FRAME_SETTINGS)
            .filter(|raw| raw.len() <= 512)
            && let Ok(record) = serde_json::from_str(raw)
        {
            let fields = crate::fig_prototype::fig_overlay_frame_fields(&record);
            if !fields.is_empty() {
                user_info.insert(
                    crate::fig_prototype::FIG_OVERLAY_FRAME_SETTINGS.into(),
                    Value::Object(fields),
                );
            }
        }
        if let Some(events) = pending_user_prototype {
            user_info.insert("prototypeInteractions".into(), events);
        }
        if let Some(overrides) = pending_flow_overlay_overrides {
            user_info.insert(crate::sketch_keys::FLOW_OVERLAY_OVERRIDES.into(), overrides);
        }
        if let Some(binding) = &n.sketch_data {
            user_info.insert(
                "sketchData".into(),
                serde_json::to_value(binding.as_ref()).map_err(|e| Error::Io(e.to_string()))?,
            );
        }
        if !lossy.is_empty() {
            user_info.insert("lossy".into(), json!(lossy));
        }
        let mut all_user_info = n
            .bindings
            .get("sketchPluginUserInfo")
            .and_then(|raw| serde_json::from_str::<Map<String, Value>>(raw).ok())
            .unwrap_or_default();
        all_user_info.insert(
            "com.futureox.design-kernel".into(),
            Value::Object(user_info),
        );
        layer.insert("userInfo".into(), Value::Object(all_user_info));
        if class == "hotspot" {
            // Additive restore of the stashed native layer (round 2 of the
            // limited hotspot mapping): only keys the generic exporter never
            // writes — the prototype flow payload and any other native fields
            // — so geometry and identity stay model-driven.
            if let Some(raw) = n
                .bindings
                .get("sketchRawLayer")
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .and_then(|v| v.as_object().cloned())
            {
                for (key, value) in raw {
                    if key != "layers"
                        && (key != "flow" || !n.bindings.contains_key("sketchFlowModeled"))
                        && !layer.contains_key(&key)
                    {
                        layer.insert(key, value);
                    }
                }
            }
        }
        // P0-4: splice preserved adaptable colors / swatch references back
        // into their style/text/background slots and restore the
        // updatableColors recolor markers.
        adaptable_apply_layer(&mut layer, n);
        swatches::link_layer(doc, n, &mut layer);
        apply_sketch_layer_flags(&mut layer, n);
        if stroke_needs_model_receipt(&n.strokes)
            && let Some(style_val) = layer.get("style").cloned()
            && let Some(info) = layer
                .get_mut("userInfo")
                .and_then(|info| info.get_mut("com.futureox.design-kernel"))
                .and_then(Value::as_object_mut)
        {
            info.insert(
                "strokeModel".into(),
                stroke_model_receipt(&style_val, &n.strokes),
            );
        }
        // After swatches and adaptable colors, style.fills[0] is final.
        // Figma Desktop reads the artboard background fields, not this fill.
        if class == "artboard"
            && let Some(color) = sketch_first_enabled_artboard_background(layer.get("style"))
        {
            layer.insert("hasBackgroundColor".into(), json!(true));
            layer.insert("backgroundColor".into(), color);
            if let Some(info) = layer
                .get_mut("userInfo")
                .and_then(|info| info.get_mut("com.futureox.design-kernel"))
                .and_then(Value::as_object_mut)
            {
                info.insert(SKETCH_FRAME_BACKGROUND_MIRROR.into(), json!(true));
            }
        }
        if images.archive_version >= 196 && class == "artboard" {
            layer.insert("groupBehavior".into(), json!(1));
        }
    }
    Ok(Value::Object(layer))
}

pub(super) fn collect_sketch_export_lossy(root: &Value, notes: &mut BTreeSet<String>) {
    let mut stack = vec![root];
    while let Some(layer) = stack.pop() {
        collect_sketch_object_lossy(layer, notes);
        if let Some(children) = layer.get("layers").and_then(Value::as_array) {
            for child in children.iter().rev() {
                stack.push(child);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::MAX_SKETCH_EXPORT_DEPTH;
    use crate::interop::convert::{
        Error, SketchExportOptions, SketchExportRefusal, export_sketch,
        export_sketch_report_attributed, import_sketch,
    };
    use crate::scene::Document;
    use serde_json::{Map, Value, json};

    /// Build a nested document whose deepest leaf sits at `leaf_depth`
    /// (depth 0 is the page root, so `leaf_depth = 64` has 65 nodes in a chain).
    fn nested_document(leaf_depth: usize) -> Document {
        let mut nodes = Map::new();
        for level in 0..=leaf_depth {
            let id = format!("layer-{level}");
            let child = (level < leaf_depth).then(|| format!("layer-{}", level + 1));
            let node = if level == leaf_depth {
                json!({
                    "id": id,
                    "kind": "vector",
                    "name": "Deep Leaf Vector",
                    "width": 24.0,
                    "height": 24.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 2.0, 2.0],
                    "path": "M0 0 L24 0 L12 24 Z",
                    "fills": [{"kind": "solid", "color": "#2b6de8", "visible": true, "opacity": 1.0}]
                })
            } else if level % 2 == 0 {
                json!({
                    "id": id,
                    "kind": "frame",
                    "name": format!("Frame {level}"),
                    "width": 200.0,
                    "height": 200.0,
                    "clip": false,
                    "children": child.into_iter().collect::<Vec<_>>()
                })
            } else {
                json!({
                    "id": id,
                    "kind": "group",
                    "name": format!("Group {level}"),
                    "width": 200.0,
                    "height": 200.0,
                    "children": child.into_iter().collect::<Vec<_>>()
                })
            };
            nodes.insert(format!("layer-{level}"), node);
        }
        serde_json::from_value(json!({
            "schemaVersion": 40,
            "id": "deep-nested-6854",
            "name": "Deep Nested Sketch Export",
            "pages": [{
                "id": "page-1",
                "name": "Page 1",
                "background": "#ffffff",
                "children": ["layer-0"]
            }],
            "nodes": Value::Object(nodes)
        }))
        .expect("valid test document")
    }

    #[test]
    fn depth_64_nested_tree_exports_on_2mib_stack_without_overflow_6854() {
        let doc = nested_document(MAX_SKETCH_EXPORT_DEPTH);
        doc.validate().expect("depth 64 document must pass Document::validate");

        let handle = std::thread::Builder::new()
            .name("sketch-export-2mib-6854".into())
            .stack_size(2 * 1024 * 1024)
            .spawn(move || {
                let bytes = export_sketch(&doc)?;
                let (report_bytes, _notes, _affected) =
                    export_sketch_report_attributed(&doc, SketchExportOptions::default())?;
                Ok::<(Vec<u8>, Vec<u8>), Error>((bytes, report_bytes))
            })
            .expect("spawn 2 MiB thread");

        let (bytes, report_bytes) = handle
            .join()
            .expect("2 MiB thread must not panic or abort")
            .expect("depth 64 Sketch export must succeed");
        assert!(!bytes.is_empty());
        assert!(!report_bytes.is_empty());

        // Verify the exported zip contains the depth-64 leaf layer.
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).expect("valid zip");
        let mut found_leaf = false;
        for i in 0..archive.len() {
            let mut file = archive.by_index(i).expect("zip entry");
            let name = file.name().expect("zip entry name").into_owned();
            if name.starts_with("pages/") && name.ends_with(".json") {
                let mut text = String::new();
                std::io::Read::read_to_string(&mut file, &mut text).expect("read page json");
                if text.contains("Deep Leaf Vector") {
                    found_leaf = true;
                }
            }
        }
        assert!(found_leaf, "exported depth-64 Sketch archive must include Deep Leaf Vector");

        // Also verify full round-trip through import_sketch at depth 48 (96 JSON
        // levels, within serde_json's default 128-level parser limit).
        let rt_doc = nested_document(48);
        let rt_bytes = std::thread::Builder::new()
            .name("sketch-export-rt-2mib-6854".into())
            .stack_size(2 * 1024 * 1024)
            .spawn(move || export_sketch(&rt_doc))
            .expect("spawn 2 MiB thread")
            .join()
            .expect("2 MiB thread must not panic")
            .expect("depth 48 Sketch export must succeed");
        let reimported = import_sketch(&rt_bytes).expect("reimport depth-48 Sketch archive");
        assert!(
            reimported
                .nodes
                .values()
                .any(|node| node.name == "Deep Leaf Vector"),
            "deepest leaf vector at depth 48 must round-trip cleanly"
        );
    }

    #[test]
    fn depth_65_nested_tree_fails_closed_with_layer_nesting_limit_6854() {
        let doc = nested_document(MAX_SKETCH_EXPORT_DEPTH + 1);
        let handle = std::thread::Builder::new()
            .name("sketch-export-depth65-6854".into())
            .stack_size(2 * 1024 * 1024)
            .spawn(move || export_sketch(&doc))
            .expect("spawn 2 MiB thread");

        let err = handle
            .join()
            .expect("2 MiB thread must not panic or abort")
            .expect_err("depth 65 must fail closed");
        match &err {
            Error::SketchRefusal(SketchExportRefusal::LayerNestingLimit { layer, max_depth }) => {
                assert_eq!(layer, "layer-65");
                assert_eq!(*max_depth, MAX_SKETCH_EXPORT_DEPTH);
            }
            other => panic!("expected LayerNestingLimit refusal, got: {other:?}"),
        }
        let message = err.to_string();
        assert!(
            message.contains("[sketch-refusal:layer-nesting-limit]"),
            "error must include structured refusal tag: {message}"
        );
    }

    #[test]
    fn cyclic_layer_children_fail_closed_with_layer_nesting_limit_6854() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 40,
            "id": "cyclic-6854",
            "name": "Cyclic Layers",
            "pages": [{
                "id": "page-1",
                "name": "Page 1",
                "background": "#ffffff",
                "children": ["a"]
            }],
            "nodes": {
                "a": {"id": "a", "kind": "frame", "name": "A", "width": 100.0, "height": 100.0, "children": ["b"]},
                "b": {"id": "b", "kind": "frame", "name": "B", "width": 100.0, "height": 100.0, "children": ["a"]}
            }
        }))
        .expect("cyclic doc");

        let err = export_sketch(&doc).expect_err("cyclic tree must fail closed");
        assert!(
            matches!(
                err,
                Error::SketchRefusal(SketchExportRefusal::LayerNestingLimit { .. })
            ),
            "expected LayerNestingLimit on cycle, got: {err:?}"
        );
    }
}
