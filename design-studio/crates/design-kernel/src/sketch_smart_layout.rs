//! Sketch Smart Layout (`MSImmutableInferredGroupLayout`) reflow.
//!
//! Sketch stores only the axis, the layout anchor and optional min/max sizes;
//! the spacing and main-axis padding are inferred from the authored frames.
//! The saved frames stay untouched until a direct child is hidden, shown,
//! moved or resized. A content change keeps every archived gap. Hiding a
//! child collapses the two spaces beside it to the larger one and drops the
//! smaller one. A size change shifts later siblings and leaves the other gaps
//! in place. The anchor decides which group edge stays put: start, center or
//! end. The cross axis stays put while the archived axis has real spacing.
//! A full-bleed background is resized with the group instead of being packed
//! into that spacing. When every archived-axis gap is overlap and the other
//! axis is an actual stack, the reflow follows that stack; the exported axis
//! does not change. Rotation, symbol instances and explicit stacks keep their
//! own solver and are skipped.

use crate::scene::{Document, Node};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Kernel-only model derived at import. `sketchInferredGroupLayout` keeps the
/// native archive payload for export; this receipt drives the local reflow.
pub(crate) const MODEL_BINDING: &str = "sketchSmartLayout";

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SmartLayoutModel {
    /// 0 = horizontal, 1 = vertical.
    pub axis: u8,
    /// 0 = start/min, 1 = middle/center, 2 = end/max.
    pub anchor: u8,
    #[serde(default)]
    pub min_size: f64,
    #[serde(default)]
    pub max_size: f64,
    pub gap: f64,
    pub leading: f64,
    pub trailing: f64,
    /// Authored main-axis extent of the group.
    pub group_size: f64,
    /// Authored cross-axis extent. Older receipts leave this at 0.
    #[serde(default)]
    pub cross_extent: f64,
    /// Authored direct children in layer order.
    pub baseline: Vec<ArchivedChild>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArchivedChild {
    pub visible: bool,
    pub main: f64,
    pub size: f64,
    /// Position and size on the other axis. Older receipts leave both at 0.
    #[serde(default)]
    pub cross: f64,
    #[serde(default)]
    pub cross_size: f64,
    /// Authored text for a text layer. Font shaping may legitimately change
    /// the measured box without a user edit, so only the string is compared.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

fn number(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::as_f64).filter(|value| value.is_finite())
}

/// `import_sketch_report` moves `sketch*` bindings into document metadata;
/// a plain `.fd` save keeps them on the node. Read both locations.
fn raw_model<'a>(doc: &'a Document, id: &str) -> Option<&'a str> {
    let node = doc.nodes.get(id)?;
    node.bindings
        .get(MODEL_BINDING)
        .map(String::as_str)
        .or_else(|| {
            doc.design_system
                .as_ref()?
                .sketch_containers
                .get("nodeMetadata")?
                .get(id)?
                .get("bindings")?
                .get(MODEL_BINDING)?
                .as_str()
        })
}

fn model(doc: &Document, id: &str) -> Option<SmartLayoutModel> {
    serde_json::from_str(raw_model(doc, id)?).ok()
}

/// True only when `reflow` can actually own this node. Callers use it to keep
/// legacy child resize masks from fighting the one-axis reflow; a rotated,
/// instance, Graphic or explicitly stacked group keeps its normal solver.
pub(crate) fn has_model(doc: &Document, node: &Node) -> bool {
    if node.graphic
        || node.instance_origin.is_some()
        || node
            .layout
            .as_ref()
            .is_some_and(|layout| layout.mode != crate::layout::Flow::None)
        || !identity_rows(node)
    {
        return false;
    }
    model(doc, &node.id)
        .is_some_and(|model| model.axis <= 1 && model.anchor <= 2 && model.gap.is_finite())
}

/// Derive the reflow model from the archived layer JSON. Returns `None` for a
/// malformed layout or a group without a finite frame.
pub(crate) fn model_from_layer(layer: &Value) -> Option<String> {
    let layout = layer.get("groupLayout")?;
    let class = layout.get("_class").and_then(Value::as_str)?;
    if !matches!(class, "MSImmutableInferredGroupLayout" | "MSInferredGroupLayout") {
        return None;
    }
    let axis = match layout.get("axis")?.as_u64()? {
        0 => 0,
        1 => 1,
        _ => return None,
    };
    let anchor = match layout.get("layoutAnchor").and_then(Value::as_u64).unwrap_or(0) {
        0 => 0,
        1 => 1,
        2 => 2,
        _ => return None,
    };
    let frame = layer.get("frame")?;
    let main_key = if axis == 0 { "width" } else { "height" };
    let cross_pos = if axis == 0 { "y" } else { "x" };
    let cross_size_key = if axis == 0 { "height" } else { "width" };
    let main_extent = number(frame.get(main_key))?;
    let cross_extent = number(frame.get(cross_size_key)).unwrap_or(0.);
    let mut baseline = Vec::new();
    for child in layer.get("layers").and_then(Value::as_array).into_iter().flatten() {
        let Some(child_frame) = child.get("frame") else { continue };
        let main = number(child_frame.get(if axis == 0 { "x" } else { "y" })).unwrap_or(0.);
        let size = number(child_frame.get(main_key)).unwrap_or(0.);
        let cross = number(child_frame.get(cross_pos)).unwrap_or(0.);
        let cross_size = number(child_frame.get(cross_size_key)).unwrap_or(0.);
        let text = (child.get("_class").and_then(Value::as_str) == Some("text")).then(|| {
            child
                .pointer("/attributedString/string")
                .or_else(|| child.get("text"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        });
        baseline.push(ArchivedChild {
            visible: child.get("isVisible").and_then(Value::as_bool).unwrap_or(true),
            main,
            size,
            cross,
            cross_size,
            text,
        });
    }
    let mut visible: Vec<&ArchivedChild> = baseline.iter().filter(|child| child.visible).collect();
    visible.sort_by(|a, b| a.main.total_cmp(&b.main));
    let gap = visible
        .windows(2)
        .map(|pair| pair[1].main - (pair[0].main + pair[0].size))
        .next()
        .unwrap_or(0.);
    let leading = visible.first().map_or(0., |child| child.main);
    let trailing = visible
        .last()
        .map_or(main_extent, |child| main_extent - (child.main + child.size));
    serde_json::to_string(&SmartLayoutModel {
        axis,
        anchor,
        min_size: number(layout.get("minSize")).unwrap_or(0.),
        max_size: number(layout.get("maxSize")).unwrap_or(0.),
        gap,
        leading,
        trailing,
        group_size: main_extent,
        cross_extent,
        baseline,
    })
    .ok()
}

fn identity_rows(node: &Node) -> bool {
    let [a, b, c, d, ..] = node.transform.0;
    (a - 1.).abs() <= 1e-9 && b.abs() <= 1e-9 && c.abs() <= 1e-9 && (d - 1.).abs() <= 1e-9
}

fn main_position(node: &Node, axis: usize) -> f64 {
    node.transform.0[4 + axis]
}

fn main_size(node: &Node, axis: usize) -> f64 {
    if axis == 0 { node.width } else { node.height }
}

const FLOW_EPS: f64 = 0.5;

struct FlowPlan {
    axis: usize,
    gap: f64,
    leading: f64,
    trailing: f64,
    authored: f64,
    flow: Vec<usize>,
    background: Option<usize>,
    gaps: Vec<f64>,
}

fn archived_span(child: &ArchivedChild, axis: usize, declared: usize) -> (f64, f64) {
    if axis == declared {
        (child.main, child.size)
    } else {
        (child.cross, child.cross_size)
    }
}

fn has_cross_measurements(model: &SmartLayoutModel) -> bool {
    model.cross_extent > FLOW_EPS
        || model.baseline.iter().any(|child| child.cross.abs() > FLOW_EPS || child.cross_size > FLOW_EPS)
}

/// A full-bleed layer covers every other visible sibling and is strictly longer
/// than each of them. It stretches with the group instead of taking a slot.
fn is_background(baseline: &[ArchivedChild], index: usize, axis: usize, declared: usize) -> bool {
    let (start, size) = archived_span(&baseline[index], axis, declared);
    let end = start + size;
    let mut saw_other = false;
    for (other, child) in baseline.iter().enumerate() {
        if other == index || !child.visible {
            continue;
        }
        saw_other = true;
        let (other_start, other_size) = archived_span(child, axis, declared);
        if start > other_start + FLOW_EPS || end + FLOW_EPS < other_start + other_size || size <= other_size + FLOW_EPS {
            return false;
        }
    }
    saw_other
}

fn flow_plan(model: &SmartLayoutModel, axis: usize) -> FlowPlan {
    let declared = model.axis as usize;
    let authored = if axis == declared { model.group_size } else { model.cross_extent };
    let mut flow: Vec<usize> = model.baseline.iter().enumerate()
        .filter_map(|(index, child)| child.visible.then_some(index))
        .collect();
    // A background must be strictly longer than every other visible sibling.
    // Only the longest can qualify. The original extent/epsilon check still
    // rejects ties, partial overlaps and the single-child case.
    let length = |index: usize| archived_span(&model.baseline[index], axis, declared).1;
    let background = flow.iter().copied()
        .max_by(|&a, &b| length(a).total_cmp(&length(b)))
        .filter(|&index| is_background(&model.baseline, index, axis, declared));
    if let Some(background) = background {
        flow.retain(|&index| index != background);
    }
    flow.sort_by(|&left, &right| {
        let (left_at, _) = archived_span(&model.baseline[left], axis, declared);
        let (right_at, _) = archived_span(&model.baseline[right], axis, declared);
        left_at.total_cmp(&right_at).then(left.cmp(&right))
    });
    let gaps: Vec<f64> = flow.windows(2).map(|pair| {
        let (previous, previous_size) = archived_span(&model.baseline[pair[0]], axis, declared);
        let (next, _) = archived_span(&model.baseline[pair[1]], axis, declared);
        next - (previous + previous_size)
    }).collect();
    let leading = flow.first().map(|&index| archived_span(&model.baseline[index], axis, declared).0).unwrap_or(0.);
    let trailing = flow.last().map(|&index| {
        let (at, size) = archived_span(&model.baseline[index], axis, declared);
        authored - (at + size)
    }).unwrap_or(0.);
    let gap = gaps.first().copied().unwrap_or(0.);
    FlowPlan { axis, gap, leading, trailing, authored, flow, background, gaps }
}

fn spread_along(model: &SmartLayoutModel, plan: &FlowPlan) -> bool {
    let declared = model.axis as usize;
    let mut start = f64::MAX;
    let mut end = f64::MIN;
    let mut largest = 0.0_f64;
    for &index in &plan.flow {
        let (at, size) = archived_span(&model.baseline[index], plan.axis, declared);
        start = start.min(at);
        end = end.max(at + size);
        largest = largest.max(size);
    }
    end - start > largest + FLOW_EPS
}

fn active_plan(model: &SmartLayoutModel) -> FlowPlan {
    let declared = model.axis as usize;
    let main = flow_plan(model, declared);
    let cross_axis = 1 - declared;
    let overlapped = main.flow.len() >= 2 && main.gaps.iter().all(|gap| *gap < -FLOW_EPS);
    if overlapped && has_cross_measurements(model) {
        let cross = flow_plan(model, cross_axis);
        let stacked = cross.flow.len() >= 2
            && cross.gaps.iter().all(|gap| *gap >= -FLOW_EPS)
            && spread_along(model, &cross);
        if stacked {
            return cross;
        }
    }
    main
}

fn gap_after(plan: &FlowPlan, index: usize) -> f64 {
    if index + 1 >= plan.flow.len() {
        plan.trailing
    } else {
        plan.gaps.get(index).copied().unwrap_or(plan.gap)
    }
}

/// Place archived flow items. A hidden item removes itself and keeps only the
/// larger of the spaces on either side, which is Sketch's rule for excess
/// spacing. `None` leaves that child's authored frame alone.
fn try_collapsed(
    doc: &Document,
    child_ids: &[String],
    plan: &FlowPlan,
    model: &SmartLayoutModel,
) -> Option<(Vec<(String, f64)>, f64)> {
    let axis = plan.axis;
    let mut ids = Vec::with_capacity(plan.flow.len());
    let mut visible = Vec::with_capacity(plan.flow.len());
    let mut sizes = Vec::with_capacity(plan.flow.len());
    for &index in &plan.flow {
        let child_id = child_ids.get(index)?;
        let child = doc.nodes.get(child_id)?;
        if child.visible && !identity_rows(child) {
            return None;
        }
        ids.push(child_id.clone());
        visible.push(child.visible);
        let archived = &model.baseline[index];
        let sizing = child.sizing_value();
        let hug = if axis == 0 { sizing.width } else { sizing.height } == crate::layout::SizeMode::Hug;
        // The display shaper may measure a different extent from Sketch.
        // A sibling edit keeps an untouched native label's allocated slot.
        let native_slot = if hug && archived.text.as_deref() == Some(child.text.as_str()) {
            doc.design_system.as_ref()
                .and_then(|system| system.sketch_containers.get("textSourceLayouts"))
                .and_then(|layouts| layouts.get(child_id))
                .filter(|source| source.get("format").is_none() && source["frame"].is_object()
                    && (sizing.width == crate::layout::SizeMode::Hug || source["width"].as_f64() == Some(child.width))
                    && (sizing.height == crate::layout::SizeMode::Hug || source["height"].as_f64() == Some(child.height))
                    && crate::interop::text_layout_signature_matches(child, source))
                .and_then(|source| source[if axis == 0 { "width" } else { "height" }].as_f64())
                .filter(|extent| *extent > 0. && *extent == archived_span(archived, axis, usize::from(model.axis)).1)
        } else {
            None
        };
        sizes.push(native_slot.unwrap_or_else(|| main_size(child, axis)));
    }
    let (positions, target) = collapsed_positions(plan, &visible, &sizes);
    let placements = ids.into_iter().zip(positions).filter_map(|(id, at)| at.map(|at| (id, at))).collect();
    Some((placements, target))
}

fn collapsed_positions(plan: &FlowPlan, visible: &[bool], sizes: &[f64]) -> (Vec<Option<f64>>, f64) {
    let count = plan.flow.len();
    let shown: Vec<usize> = (0..count).filter(|&index| visible.get(index).copied().unwrap_or(false)).collect();
    if shown.is_empty() {
        let mut space = plan.leading;
        for index in 0..count {
            space = space.max(gap_after(plan, index));
        }
        return (vec![None; count], space.max(0.01));
    }
    let mut leading = plan.leading;
    for index in 0..shown[0] {
        leading = leading.max(gap_after(plan, index));
    }
    let mut positions = vec![None; count];
    let mut cursor = leading;
    for (ordinal, &index) in shown.iter().enumerate() {
        positions[index] = Some(cursor);
        let end = shown.get(ordinal + 1).copied().unwrap_or(count);
        let mut space = gap_after(plan, index);
        for hidden in index + 1..end {
            space = space.max(gap_after(plan, hidden));
        }
        cursor += sizes.get(index).copied().unwrap_or(0.) + space;
    }
    (positions, cursor.max(0.01))
}

/// Reflow a group when its direct content no longer matches the archived
/// frames. A pristine import is a fixed point and is left byte-for-byte
/// untouched, including groups whose authored spacing is not uniform.
pub(crate) fn reflow(doc: &mut Document, id: &str) {
    let Some(node) = doc.nodes.get(id) else { return };
    if node.graphic || node.instance_origin.is_some() {
        return;
    }
    if node.layout.as_ref().is_some_and(|layout| layout.mode != crate::layout::Flow::None) {
        return;
    }
    let Some(model) = model(doc, id) else {
        return;
    };
    if model.axis > 1 || model.anchor > 2 || !model.gap.is_finite() || !identity_rows(node) {
        return;
    }
    let plan = active_plan(&model);
    let axis = plan.axis;
    let declared = model.axis as usize;
    if plan.flow.is_empty() {
        return;
    }
    let extent = main_size(node, axis);
    let origin = main_position(node, axis);
    let archived_at = |child: &ArchivedChild| archived_span(child, axis, declared);
    let changed = node.children.len() != model.baseline.len()
        || node
            .children
            .iter()
            .zip(&model.baseline)
            .any(|(child, archived)| {
                doc.nodes.get(child).is_none_or(|child| {
                    if child.visible != archived.visible {
                        return true;
                    }
                    let (at, size) = archived_at(archived);
                    if let Some(text) = &archived.text {
                        // Hug text is re-measured during every solve; a box
                        // change without a string change is not an edit.
                        let sizing = child.sizing_value();
                        let auto = sizing.width == crate::layout::SizeMode::Hug
                            || sizing.height == crate::layout::SizeMode::Hug;
                        return child.text != *text
                            || (!auto
                                && ((main_position(child, axis) - at).abs() > 1e-6
                                    || (main_size(child, axis) - size).abs() > 1e-6));
                    }
                    (main_position(child, axis) - at).abs() > 1e-6
                        || (main_size(child, axis) - size).abs() > 1e-6
                })
            })
        || (extent - plan.authored).abs() > 1e-6;
    if !changed {
        return;
    }
    let child_ids = node.children.clone();
    // Same roster and no rotated flow child: keep each archived gap and
    // collapse a hidden child's two neighboring spaces to the larger one.
    // Added, deleted, or rotated children keep the single inferred gap.
    let collapsed = (child_ids.len() == model.baseline.len())
        .then(|| try_collapsed(doc, &child_ids, &plan, &model))
        .flatten();
    let (placements, mut target) = if let Some(collapsed) = collapsed {
        collapsed
    } else {
        let mut items: Vec<(usize, String, f64)> = child_ids
            .iter()
            .enumerate()
            .filter_map(|(index, id)| {
                // Archived backgrounds stretch with the group. A child added after
                // import joins the flow; it has no background classification.
                if model.baseline.get(index).is_some_and(|child| !child.visible)
                    || plan.background == Some(index) {
                    return None;
                }
                let child = doc.nodes.get(id)?;
                (child.visible && identity_rows(child))
                    .then(|| (index, id.clone(), main_size(child, axis)))
            })
            .collect();
        items.sort_by(|a, b| main_position(&doc.nodes[&a.1], axis).total_cmp(&main_position(&doc.nodes[&b.1], axis)).then(a.0.cmp(&b.0)));
        let content = items.iter().map(|(_, _, size)| *size).sum::<f64>()
            + plan.gap * items.len().saturating_sub(1) as f64;
        let target = (plan.leading + content + plan.trailing).max(0.01);
        let mut cursor = plan.leading;
        let placements = items.into_iter().map(|(_, id, size)| {
            let at = cursor;
            cursor += size + plan.gap;
            (id, at)
        }).collect();
        (placements, target)
    };
    let unclamped_target = target;
    if axis == declared {
        if model.min_size > 0. {
            target = target.max(model.min_size);
        }
        if model.max_size > 0. {
            target = target.min(model.max_size);
        }
    }
    let anchor_shift = if axis == declared {
        match model.anchor {
            1 => (target - unclamped_target) / 2.,
            2 => target - unclamped_target,
            _ => 0.,
        }
    } else {
        0.
    };
    let target_origin = if axis == declared {
        match model.anchor {
            1 => origin + (extent - target) / 2.,
            2 => origin + extent - target,
            _ => origin,
        }
    } else {
        origin
    };
    let authored = plan.authored;
    let group = doc.nodes.get_mut(id).expect("group node");
    if axis == 0 {
        crate::mutation::resize(group, target, group.height);
    } else {
        crate::mutation::resize(group, group.width, target);
    }
    group.transform.0[4 + axis] = target_origin;
    // Children are stored in the group's local space; only the group frame
    // moves by the anchor unless min/max clamping holds open extra main-axis
    // space around a middle or trailing anchor.
    for (child, at) in placements {
        if let Some(child) = doc.nodes.get_mut(&child) {
            child.transform.0[4 + axis] = at + anchor_shift;
        }
    }
    if let Some(index) = plan.background
        && let Some(child_id) = child_ids.get(index)
        && let Some(archived) = model.baseline.get(index)
        && let Some(child) = doc.nodes.get(child_id)
        && child.visible && identity_rows(child)
    {
        let (inset, archived_size) = archived_span(archived, axis, declared);
        let inset_end = authored - (inset + archived_size);
        let size = (target - inset - inset_end).max(0.01);
        let Some(child) = doc.nodes.get_mut(child_id) else { return };
        child.transform.0[4 + axis] = inset;
        if axis == 0 {
            crate::mutation::resize(child, size, child.height);
        } else {
            crate::mutation::resize(child, child.width, size);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn longest_visible_candidate_matches_exhaustive_background_classification() {
        let child = |main, size, cross, cross_size| ArchivedChild {
            visible: true, main, size, cross, cross_size, text: None,
        };
        let mut model = SmartLayoutModel {
            axis: 0, anchor: 0, min_size: 0., max_size: 0., gap: 0.,
            leading: 0., trailing: 0., group_size: 100., cross_extent: 80.,
            baseline: vec![
                child(0., 100., 1., 30.),
                child(0.25, 99., 0., 80.),
                child(20., 12., 50., 10.),
                child(130., 8., 79., 2.),
            ],
        };
        for size in [99., 99.5, 100., 100.25, 101.] {
            model.baseline[1].size = size;
            for mask in 0u8..16 {
                for (i, child) in model.baseline.iter_mut().enumerate() {
                    child.visible = mask & (1 << i) != 0;
                }
                for axis in 0..2 {
                    let expected: Vec<_> = (0..model.baseline.len())
                        .filter(|&i| model.baseline[i].visible && is_background(&model.baseline, i, axis, 0))
                        .collect();
                    let plan = flow_plan(&model, axis);
                    assert_eq!(plan.background.into_iter().collect::<Vec<_>>(), expected);
                }
            }
        }
    }
}
