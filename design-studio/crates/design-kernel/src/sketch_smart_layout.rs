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
    /// Stable layer ID (`do_objectID` / authored node ID). Older receipts omit
    /// this and fall back to positional matching only when roster length matches.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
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
    /// Optional authored font size for Hug text edit detection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
}

fn number(value: Option<&Value>) -> Option<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
}

fn raw_model_on_id_with_metadata<'a>(
    doc: &'a Document,
    node_metadata: Option<&'a serde_json::Map<String, Value>>,
    id: &str,
) -> Option<&'a str> {
    let node = doc.nodes.get(id)?;
    node.bindings
        .get(MODEL_BINDING)
        .map(String::as_str)
        .or_else(|| {
            node_metadata?
                .get(id)?
                .get("bindings")?
                .get(MODEL_BINDING)?
                .as_str()
        })
}

/// `import_sketch_report` moves `sketch*` bindings into document metadata;
/// a plain `.fd` save keeps them on the node. Symbol instances inherit their
/// master's Smart Layout when they do not override it, and nested Smart Layout
/// groups materialized inside an instance resolve through `instance_origin`.
fn raw_model_source<'a>(
    doc: &'a Document,
    node_metadata: Option<&'a serde_json::Map<String, Value>>,
    id: &'a str,
) -> Option<(&'a str, &'a str)> {
    if let Some(raw) = raw_model_on_id_with_metadata(doc, node_metadata, id) {
        return Some((id, raw));
    }
    let node = doc.nodes.get(id)?;
    if let Some(instance) = node.instance.as_deref()
        && let Some(raw) = raw_model_on_id_with_metadata(doc, node_metadata, &instance.component_id)
    {
        return Some((instance.component_id.as_str(), raw));
    }
    if let Some(origin) = node.instance_origin.as_deref()
        && let Some(raw) = raw_model_on_id_with_metadata(doc, node_metadata, &origin.source)
    {
        return Some((origin.source.as_str(), raw));
    }
    None
}

fn raw_model<'a>(doc: &'a Document, id: &'a str) -> Option<&'a str> {
    let node_metadata = doc
        .design_system
        .as_ref()
        .and_then(|ds| ds.sketch_containers.get("nodeMetadata"))
        .and_then(Value::as_object);
    raw_model_source(doc, node_metadata, id).map(|(_, raw)| raw)
}

fn child_stable_id(child: &Node) -> &str {
    child
        .instance_origin
        .as_deref()
        .map(|origin| origin.source.as_str())
        .unwrap_or(child.id.as_str())
}

fn model(doc: &Document, id: &str) -> Option<SmartLayoutModel> {
    serde_json::from_str(raw_model(doc, id)?).ok()
}

fn parse_valid_model(raw: &str) -> Option<SmartLayoutModel> {
    let parsed: SmartLayoutModel = serde_json::from_str(raw).ok()?;
    (parsed.axis <= 1 && parsed.anchor <= 2 && parsed.gap.is_finite()).then_some(parsed)
}

struct CachedSmartLayout {
    model: SmartLayoutModel,
    plan: FlowPlan,
}

/// Pre-parsed Sketch Smart Layout models and their flow plans for one layout
/// solve. Neither bindings nor `sketch_containers` mutate during the fixed-point
/// loop, so parsing and deduplicating by source node once avoids repeating JSON
/// decoding and baseline sorting up to 68×2 times per node.
#[derive(Default)]
pub(crate) struct SmartLayoutCache {
    by_node: std::collections::HashMap<String, std::sync::Arc<CachedSmartLayout>>,
}

impl SmartLayoutCache {
    fn visit_node<'a>(
        doc: &'a Document,
        node_metadata: Option<&'a serde_json::Map<String, Value>>,
        parsed_sources: &mut std::collections::HashMap<
            &'a str,
            Option<std::sync::Arc<CachedSmartLayout>>,
        >,
        by_node: &mut std::collections::HashMap<String, std::sync::Arc<CachedSmartLayout>>,
        id: &'a str,
        node: &'a Node,
    ) {
        if node.graphic
            || node
                .layout
                .as_ref()
                .is_some_and(|layout| layout.mode != crate::layout::Flow::None)
        {
            return;
        }
        let Some((source_id, raw)) = raw_model_source(doc, node_metadata, id) else {
            return;
        };
        let entry = parsed_sources.entry(source_id).or_insert_with(|| {
            let model = parse_valid_model(raw)?;
            let plan = active_plan(&model);
            Some(std::sync::Arc::new(CachedSmartLayout { model, plan }))
        });
        if let Some(cached) = entry {
            by_node.insert(id.to_owned(), std::sync::Arc::clone(cached));
        }
    }

    pub(crate) fn build<'a>(doc: &'a Document, scope: Option<&'a [String]>) -> Self {
        let node_metadata = doc
            .design_system
            .as_ref()
            .and_then(|ds| ds.sketch_containers.get("nodeMetadata"))
            .and_then(Value::as_object);
        let mut parsed_sources = std::collections::HashMap::new();
        let mut by_node = std::collections::HashMap::new();
        if let Some(ids) = scope {
            for id in ids {
                if let Some(node) = doc.nodes.get(id) {
                    Self::visit_node(
                        doc,
                        node_metadata,
                        &mut parsed_sources,
                        &mut by_node,
                        id.as_str(),
                        node,
                    );
                }
            }
        } else {
            for (id, node) in &doc.nodes {
                Self::visit_node(
                    doc,
                    node_metadata,
                    &mut parsed_sources,
                    &mut by_node,
                    id.as_str(),
                    node,
                );
            }
        }
        Self { by_node }
    }

    #[inline]
    pub(crate) fn has_model(&self, node: &Node) -> bool {
        if self.by_node.is_empty()
            || node.graphic
            || node
                .layout
                .as_ref()
                .is_some_and(|layout| layout.mode != crate::layout::Flow::None)
            || !identity_rows(node)
        {
            return false;
        }
        self.by_node.contains_key(&node.id)
    }

    #[inline]
    pub(crate) fn active_axis(&self, id: &str) -> Option<usize> {
        self.by_node.get(id).map(|cached| cached.plan.axis)
    }

    #[inline]
    pub(crate) fn reflow(&self, doc: &mut Document, id: &str) -> bool {
        if self.by_node.is_empty() {
            return false;
        }
        let Some(cached) = self.by_node.get(id) else {
            return false;
        };
        reflow_with_plan(doc, id, &cached.model, &cached.plan)
    }

    /// True when at least one direct child of `id` differs from the Smart Layout
    /// baseline (text/visibility/size/font-style override or roster edit),
    /// independent of the container's own extent. Used to distinguish a Smart
    /// Layout reflowed symbol instance from a manually resized instance (#4567).
    pub(crate) fn children_changed(&self, doc: &Document, id: &str) -> bool {
        if self.by_node.is_empty() {
            return false;
        }
        let Some(cached) = self.by_node.get(id) else {
            return false;
        };
        let Some(node) = doc.nodes.get(id) else {
            return false;
        };
        if node.graphic
            || node
                .layout
                .as_ref()
                .is_some_and(|layout| layout.mode != crate::layout::Flow::None)
            || !identity_rows(node)
        {
            return false;
        }
        let (baseline_to_child, matched_count) =
            match_baseline_children(doc, &node.children, &cached.model);
        let axis = cached.plan.axis;
        let declared = cached.model.axis as usize;
        children_differ_from_baseline(
            doc,
            node,
            &node.children,
            &cached.model,
            &baseline_to_child,
            matched_count,
            axis,
            declared,
        )
    }

    /// True when any descendant Smart Layout group/instance inside `id` has
    /// pending child edits that must reflow bottom-up before `id` runs legacy
    /// constraints (#4947).
    pub(crate) fn descendant_changed(&self, doc: &Document, id: &str) -> bool {
        if self.by_node.is_empty() {
            return false;
        }
        let Some(root) = doc.nodes.get(id) else {
            return false;
        };
        let mut stack: Vec<&str> = root.children.iter().map(String::as_str).collect();
        let mut visited = 0usize;
        while let Some(child_id) = stack.pop() {
            visited += 1;
            if visited > 4096 {
                break;
            }
            if self.by_node.contains_key(child_id) && self.children_changed(doc, child_id) {
                return true;
            }
            if let Some(child) = doc.nodes.get(child_id) {
                stack.extend(child.children.iter().map(String::as_str));
            }
        }
        false
    }
}

/// True only when `reflow` can actually own this node. Callers use it to keep
/// legacy child resize masks from fighting the one-axis reflow; a rotated,
/// Graphic or explicitly stacked group keeps its normal solver.
pub(crate) fn has_model(doc: &Document, node: &Node) -> bool {
    if node.graphic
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

/// True when `id` is a component instance whose Smart Layout model comes from
/// its master. Its placement frame may already be laid out by Sketch (for
/// example an adjusted height), so that frame is authoritative until a direct
/// child actually changes.
fn inherits_component_model(doc: &Document, id: &str) -> bool {
    doc.nodes
        .get(id)
        .is_some_and(|node| node.instance.is_some())
}

/// Derive the reflow model from the archived layer JSON. Returns `None` for a
/// malformed layout or a group without a finite frame.
pub(crate) fn model_from_layer(layer: &Value) -> Option<String> {
    let layout = layer.get("groupLayout")?;
    let class = layout.get("_class").and_then(Value::as_str)?;
    if !matches!(
        class,
        "MSImmutableInferredGroupLayout" | "MSInferredGroupLayout"
    ) {
        return None;
    }
    let axis = match layout.get("axis")?.as_u64()? {
        0 => 0,
        1 => 1,
        _ => return None,
    };
    let anchor = match layout
        .get("layoutAnchor")
        .and_then(Value::as_u64)
        .unwrap_or(0)
    {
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
    for child in layer
        .get("layers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(child_frame) = child.get("frame") else {
            continue;
        };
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
        let font_size = (child.get("_class").and_then(Value::as_str) == Some("text"))
            .then(|| {
                number(
                    child
                        .pointer("/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes/size")
                        .or_else(|| child.pointer("/attributedString/attributes/0/attributes/MSAttributedStringFontAttribute/attributes/size"))
                        .or_else(|| child.get("fontSize")),
                )
            })
            .flatten();
        baseline.push(ArchivedChild {
            id: child
                .get("do_objectID")
                .and_then(Value::as_str)
                .map(str::to_owned),
            visible: child
                .get("isVisible")
                .and_then(Value::as_bool)
                .unwrap_or(true),
            main,
            size,
            cross,
            cross_size,
            text,
            font_size,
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
    let [a, b, c, d, ..] = node.transform.0;
    if a == 1. && b == 0. && c == 0. && d == 1. {
        return node.transform.0[4 + axis];
    }
    crate::sketch::geometry::frame_placement(node.transform, node.width, node.height)
        .map(|(frame, _, _)| frame[axis])
        .unwrap_or(node.transform.0[4 + axis])
}

fn main_size(node: &Node, axis: usize) -> f64 {
    if axis == 0 { node.width } else { node.height }
}

/// Place the unrotated Sketch frame's main-axis origin while preserving a
/// rotated layer's centre-based transform and cross-axis position.
fn place_main_position(node: &mut Node, axis: usize, at: f64) {
    let [a, b, c, d, ..] = node.transform.0;
    if a == 1. && b == 0. && c == 0. && d == 1. {
        node.transform.0[4 + axis] = at;
        return;
    }
    if let Some((mut frame, rotation, flip)) =
        crate::sketch::geometry::frame_placement(node.transform, node.width, node.height)
    {
        frame[axis] = at;
        node.transform = crate::sketch::geometry::layer_transform(frame, rotation, flip);
    } else {
        node.transform.0[4 + axis] = at;
    }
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
        || model
            .baseline
            .iter()
            .any(|child| child.cross.abs() > FLOW_EPS || child.cross_size > FLOW_EPS)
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
        if start > other_start + FLOW_EPS
            || end + FLOW_EPS < other_start + other_size
            || size <= other_size + FLOW_EPS
        {
            return false;
        }
    }
    saw_other
}

fn flow_plan(model: &SmartLayoutModel, axis: usize) -> FlowPlan {
    let declared = model.axis as usize;
    let authored = if axis == declared {
        model.group_size
    } else {
        model.cross_extent
    };
    let visible_indices: Vec<usize> = model
        .baseline
        .iter()
        .enumerate()
        .filter_map(|(index, child)| child.visible.then_some(index))
        .collect();
    // A background must be strictly longer than every other visible sibling.
    // Only the longest visible sibling can qualify. The original extent/epsilon
    // check still rejects ties, partial overlaps and the single-child case.
    let length = |index: usize| archived_span(&model.baseline[index], axis, declared).1;
    let background = visible_indices
        .iter()
        .copied()
        .max_by(|&a, &b| length(a).total_cmp(&length(b)))
        .filter(|&index| is_background(&model.baseline, index, axis, declared));

    let mut visible_flow: Vec<usize> = visible_indices
        .into_iter()
        .filter(|&index| Some(index) != background)
        .collect();
    visible_flow.sort_by(|&left, &right| {
        let (left_at, _) = archived_span(&model.baseline[left], axis, declared);
        let (right_at, _) = archived_span(&model.baseline[right], axis, declared);
        left_at.total_cmp(&right_at).then(left.cmp(&right))
    });
    let visible_gaps: Vec<f64> = visible_flow
        .windows(2)
        .map(|pair| {
            let (previous, previous_size) = archived_span(&model.baseline[pair[0]], axis, declared);
            let (next, _) = archived_span(&model.baseline[pair[1]], axis, declared);
            next - (previous + previous_size)
        })
        .collect();
    let visible_leading = visible_flow
        .first()
        .map(|&index| archived_span(&model.baseline[index], axis, declared).0)
        .unwrap_or(0.);
    let visible_trailing = visible_flow
        .last()
        .map(|&index| {
            let (at, size) = archived_span(&model.baseline[index], axis, declared);
            authored - (at + size)
        })
        .unwrap_or(0.);
    let default_visible_gap = visible_gaps
        .iter()
        .copied()
        .find(|g| *g >= -FLOW_EPS)
        .map(|g| g.max(0.))
        .unwrap_or(0.);

    // Retain initially-hidden non-background layers in `flow` so unhiding them
    // later expands siblings cleanly instead of overlapping visible layers.
    let mut flow: Vec<usize> = (0..model.baseline.len())
        .filter(|&index| Some(index) != background)
        .collect();
    flow.sort_by(|&left, &right| {
        let (left_at, _) = archived_span(&model.baseline[left], axis, declared);
        let (right_at, _) = archived_span(&model.baseline[right], axis, declared);
        left_at.total_cmp(&right_at).then(left.cmp(&right))
    });
    let gaps: Vec<f64> = flow
        .windows(2)
        .map(|pair| {
            let prev_child = &model.baseline[pair[0]];
            let next_child = &model.baseline[pair[1]];
            let (previous, previous_size) = archived_span(prev_child, axis, declared);
            let (next, _) = archived_span(next_child, axis, declared);
            let raw = next - (previous + previous_size);
            if prev_child.visible && next_child.visible {
                raw
            } else if raw >= -FLOW_EPS {
                raw.max(0.)
            } else {
                default_visible_gap
            }
        })
        .collect();
    let leading = flow
        .first()
        .map(|&index| {
            let child = &model.baseline[index];
            let (at, size) = archived_span(child, axis, declared);
            if child.visible || visible_flow.is_empty() {
                at
            } else {
                let first_raw_gap = flow
                    .get(1)
                    .map(|&next| {
                        archived_span(&model.baseline[next], axis, declared).0 - (at + size)
                    })
                    .unwrap_or(0.);
                if at >= -FLOW_EPS && first_raw_gap >= -FLOW_EPS {
                    at
                } else {
                    visible_leading
                }
            }
        })
        .unwrap_or(0.);
    let trailing = flow
        .last()
        .map(|&index| {
            let child = &model.baseline[index];
            let (at, size) = archived_span(child, axis, declared);
            let raw_trailing = authored - (at + size);
            if child.visible || visible_flow.is_empty() {
                raw_trailing
            } else {
                let last_raw_gap = flow
                    .len()
                    .checked_sub(2)
                    .map(|prev_i| {
                        let (prev_at, prev_size) =
                            archived_span(&model.baseline[flow[prev_i]], axis, declared);
                        at - (prev_at + prev_size)
                    })
                    .unwrap_or(0.);
                if raw_trailing >= -FLOW_EPS && last_raw_gap >= -FLOW_EPS {
                    raw_trailing
                } else {
                    visible_trailing
                }
            }
        })
        .unwrap_or(0.);
    let gap = visible_gaps
        .first()
        .copied()
        .or_else(|| gaps.first().copied())
        .unwrap_or(0.);
    FlowPlan {
        axis,
        gap,
        leading,
        trailing,
        authored,
        flow,
        background,
        gaps,
    }
}

fn spread_along(model: &SmartLayoutModel, plan: &FlowPlan) -> bool {
    let declared = model.axis as usize;
    let mut start = f64::MAX;
    let mut end = f64::MIN;
    let mut largest = 0.0_f64;
    for &index in &plan.flow {
        if !model.baseline[index].visible {
            continue;
        }
        let (at, size) = archived_span(&model.baseline[index], plan.axis, declared);
        start = start.min(at);
        end = end.max(at + size);
        largest = largest.max(size);
    }
    end > start && end - start > largest + FLOW_EPS
}

fn visible_gaps_for(model: &SmartLayoutModel, plan: &FlowPlan) -> Vec<f64> {
    let declared = model.axis as usize;
    let visible: Vec<usize> = plan
        .flow
        .iter()
        .copied()
        .filter(|&index| model.baseline[index].visible)
        .collect();
    visible
        .windows(2)
        .map(|pair| {
            let (prev, prev_size) = archived_span(&model.baseline[pair[0]], plan.axis, declared);
            let (next, _) = archived_span(&model.baseline[pair[1]], plan.axis, declared);
            next - (prev + prev_size)
        })
        .collect()
}

fn active_plan(model: &SmartLayoutModel) -> FlowPlan {
    let declared = model.axis as usize;
    let main = flow_plan(model, declared);
    let cross_axis = 1 - declared;
    let main_vis_gaps = visible_gaps_for(model, &main);
    let overlapped = !main_vis_gaps.is_empty() && main_vis_gaps.iter().all(|gap| *gap < -FLOW_EPS);
    if overlapped && has_cross_measurements(model) {
        let cross = flow_plan(model, cross_axis);
        let cross_vis_gaps = visible_gaps_for(model, &cross);
        let stacked = !cross_vis_gaps.is_empty()
            && cross_vis_gaps.iter().all(|gap| *gap >= -FLOW_EPS)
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

/// Place archived flow items matched by stable child ID (or positional index
/// for legacy receipts without IDs). A hidden or deleted item removes itself
/// and keeps only the larger of the spaces on either side, which is Sketch's
/// rule for excess spacing. `None` leaves that child's authored frame alone.
fn try_collapsed(
    doc: &Document,
    baseline_to_child: &[Option<String>],
    plan: &FlowPlan,
    model: &SmartLayoutModel,
) -> Option<(Vec<(String, f64)>, f64)> {
    let axis = plan.axis;
    let mut ids: Vec<Option<String>> = Vec::with_capacity(plan.flow.len());
    let mut visible = Vec::with_capacity(plan.flow.len());
    let mut sizes = Vec::with_capacity(plan.flow.len());
    for &index in &plan.flow {
        let Some(child_id) = baseline_to_child.get(index).and_then(|c| c.as_ref()) else {
            ids.push(None);
            visible.push(false);
            sizes.push(0.);
            continue;
        };
        let child = doc.nodes.get(child_id)?;
        if child.visible
            && !identity_rows(child)
            && crate::sketch::geometry::frame_placement(child.transform, child.width, child.height)
                .is_none()
        {
            return None;
        }
        ids.push(Some(child_id.clone()));
        visible.push(child.visible);
        let archived = &model.baseline[index];
        let sizing = child.sizing_value();
        let hug = if axis == 0 {
            sizing.width
        } else {
            sizing.height
        } == crate::layout::SizeMode::Hug;
        // The display shaper may measure a different extent from Sketch.
        // A sibling edit keeps an untouched native label's allocated slot.
        let stable_id = child_stable_id(child);
        let native_slot = if hug && archived.text.as_deref() == Some(child.text.as_str()) {
            doc.design_system
                .as_ref()
                .and_then(|system| system.sketch_containers.get("textSourceLayouts"))
                .and_then(|layouts| layouts.get(child_id).or_else(|| layouts.get(stable_id)))
                .filter(|source| {
                    source.get("format").is_none()
                        && source["frame"].is_object()
                        && (sizing.width == crate::layout::SizeMode::Hug
                            || source["width"].as_f64() == Some(child.width))
                        && (sizing.height == crate::layout::SizeMode::Hug
                            || source["height"].as_f64() == Some(child.height))
                        && crate::interop::text_layout_signature_matches(child, source)
                })
                .and_then(|source| source[if axis == 0 { "width" } else { "height" }].as_f64())
                .filter(|extent| {
                    *extent > 0.
                        && *extent == archived_span(archived, axis, usize::from(model.axis)).1
                })
        } else {
            None
        };
        sizes.push(native_slot.unwrap_or_else(|| main_size(child, axis)));
    }
    let (positions, target) = collapsed_positions(plan, &visible, &sizes);
    let placements = ids
        .into_iter()
        .zip(positions)
        .filter_map(|(id, at)| Some((id?, at?)))
        .collect();
    Some((placements, target))
}

fn collapsed_positions(
    plan: &FlowPlan,
    visible: &[bool],
    sizes: &[f64],
) -> (Vec<Option<f64>>, f64) {
    let count = plan.flow.len();
    let shown: Vec<usize> = (0..count)
        .filter(|&index| visible.get(index).copied().unwrap_or(false))
        .collect();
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
#[allow(dead_code)]
pub(crate) fn reflow(doc: &mut Document, id: &str) {
    let Some(node) = doc.nodes.get(id) else {
        return;
    };
    if node.graphic {
        return;
    }
    if node
        .layout
        .as_ref()
        .is_some_and(|layout| layout.mode != crate::layout::Flow::None)
    {
        return;
    }
    let Some(model) = model(doc, id) else {
        return;
    };
    if model.axis > 1 || model.anchor > 2 || !model.gap.is_finite() || !identity_rows(node) {
        return;
    }
    let plan = active_plan(&model);
    reflow_with_plan(doc, id, &model, &plan);
}

fn match_baseline_children(
    doc: &Document,
    child_ids: &[String],
    model: &SmartLayoutModel,
) -> (Vec<Option<String>>, usize) {
    let has_ids = model.baseline.iter().any(|child| child.id.is_some());
    let mut baseline_to_child: Vec<Option<String>> = vec![None; model.baseline.len()];
    let mut matched = 0usize;
    if has_ids {
        for child_id in child_ids {
            let Some(child) = doc.nodes.get(child_id) else {
                continue;
            };
            let stable = child_stable_id(child);
            if let Some(b_idx) = model.baseline.iter().enumerate().position(|(i, archived)| {
                baseline_to_child[i].is_none() && archived.id.as_deref() == Some(stable)
            }) {
                baseline_to_child[b_idx] = Some(child_id.clone());
                matched += 1;
            }
        }
    } else if child_ids.len() == model.baseline.len() {
        for (b_idx, child_id) in child_ids.iter().enumerate() {
            baseline_to_child[b_idx] = Some(child_id.clone());
            matched += 1;
        }
    }
    (baseline_to_child, matched)
}

fn child_has_text_layout_override(doc: &Document, container: &Node, child: &Node) -> bool {
    let Some(origin) = child.instance_origin.as_deref() else {
        return false;
    };
    let owner = doc
        .nodes
        .get(&origin.owner)
        .filter(|n| n.instance.is_some())
        .or_else(|| container.instance.is_some().then_some(container));
    let Some(fields) = owner
        .and_then(|n| n.instance.as_deref())
        .and_then(|inst| inst.overrides.get(&origin.key))
    else {
        return false;
    };
    [
        "fontSize",
        "textStyle",
        "textRuns",
        "styleRefs",
        "width",
        "height",
        "sizing",
    ]
    .iter()
    .any(|field| fields.contains_key(*field))
}

fn children_differ_from_baseline(
    doc: &Document,
    container: &Node,
    child_ids: &[String],
    model: &SmartLayoutModel,
    baseline_to_child: &[Option<String>],
    matched_count: usize,
    axis: usize,
    declared: usize,
) -> bool {
    let archived_at = |child: &ArchivedChild| archived_span(child, axis, declared);
    child_ids.len() != model.baseline.len()
        || matched_count != model.baseline.len()
        || model.baseline.iter().enumerate().any(|(b_idx, archived)| {
            let Some(child_id) = baseline_to_child[b_idx].as_deref() else {
                return true;
            };
            doc.nodes.get(child_id).is_none_or(|child| {
                if child.visible != archived.visible {
                    return true;
                }
                let (at, size) = archived_at(archived);
                if let Some(text) = &archived.text {
                    let sizing = child.sizing_value();
                    let auto = sizing.width == crate::layout::SizeMode::Hug
                        || sizing.height == crate::layout::SizeMode::Hug;
                    let font_size_changed = archived
                        .font_size
                        .is_some_and(|fs| (child.font_size - fs).abs() > 1e-6);
                    let style_overridden = child_has_text_layout_override(doc, container, child);
                    let size_or_pos_changed = (main_position(child, axis) - at).abs() > 1e-6
                        || (main_size(child, axis) - size).abs() > 1e-6;
                    return child.text != *text
                        || ((font_size_changed || style_overridden || !auto)
                            && size_or_pos_changed);
                }
                (main_position(child, axis) - at).abs() > 1e-6
                    || (main_size(child, axis) - size).abs() > 1e-6
            })
        })
}

fn reflow_with_plan(
    doc: &mut Document,
    id: &str,
    model: &SmartLayoutModel,
    plan: &FlowPlan,
) -> bool {
    let Some(node) = doc.nodes.get(id) else {
        return false;
    };
    if node.graphic
        || node
            .layout
            .as_ref()
            .is_some_and(|layout| layout.mode != crate::layout::Flow::None)
        || !identity_rows(node)
    {
        return false;
    }
    let axis = plan.axis;
    let declared = model.axis as usize;
    if plan.flow.is_empty() {
        return false;
    }
    let extent = main_size(node, axis);
    let origin = main_position(node, axis);
    let child_ids = node.children.clone();
    let has_ids = model.baseline.iter().any(|child| child.id.is_some());
    let (baseline_to_child, matched_count) = match_baseline_children(doc, &child_ids, model);
    let children_changed = children_differ_from_baseline(
        doc,
        node,
        &child_ids,
        model,
        &baseline_to_child,
        matched_count,
        axis,
        declared,
    );
    let extent_changed = (extent - plan.authored).abs() > 1e-6;
    let changed = children_changed || (extent_changed && !inherits_component_model(doc, id));
    if !changed {
        return false;
    }
    let background_child_id = plan
        .background
        .and_then(|index| baseline_to_child.get(index).and_then(|id| id.clone()));
    // Exact roster or ID-tracked deletion-only roster with no rotated flow
    // children: keep each archived gap and collapse hidden/deleted siblings'
    // neighboring spaces to the larger one. Added or rotated children keep the
    // single inferred gap without ever mistaking a shifted sibling for a
    // deleted background.
    let can_collapse = if has_ids {
        matched_count == child_ids.len()
    } else {
        child_ids.len() == model.baseline.len()
    };
    let collapsed = can_collapse
        .then(|| try_collapsed(doc, &baseline_to_child, plan, model))
        .flatten();
    let (placements, mut target) = if let Some(collapsed) = collapsed {
        collapsed
    } else {
        let mut items: Vec<(usize, String, f64)> = child_ids
            .iter()
            .enumerate()
            .filter_map(|(index, id)| {
                // Only the archived background layer matched by stable ID
                // stretches with the group. Deleted child 0 never reclassifies
                // another sibling as background, and newly unhidden or added
                // children participate in the flow.
                if background_child_id.as_deref() == Some(id.as_str()) {
                    return None;
                }
                let child = doc.nodes.get(id)?;
                // Rotated siblings still occupy a flow slot and must be pushed
                // along the main axis; reflow only translates their transform.
                child
                    .visible
                    .then(|| (index, id.clone(), main_size(child, axis)))
            })
            .collect();
        let mut baseline_order: std::collections::HashMap<&str, (f64, usize)> =
            std::collections::HashMap::new();
        for (b_idx, slot) in baseline_to_child.iter().enumerate() {
            if let Some(cid) = slot.as_deref() {
                baseline_order.insert(
                    cid,
                    (
                        archived_span(&model.baseline[b_idx], axis, declared).0,
                        b_idx,
                    ),
                );
            }
        }
        items.sort_by(|a, b| {
            let pos_a = baseline_order
                .get(a.1.as_str())
                .map(|&(p, _)| p)
                .unwrap_or_else(|| main_position(&doc.nodes[&a.1], axis));
            let pos_b = baseline_order
                .get(b.1.as_str())
                .map(|&(p, _)| p)
                .unwrap_or_else(|| main_position(&doc.nodes[&b.1], axis));
            let ord_a = baseline_order
                .get(a.1.as_str())
                .map_or(usize::MAX, |&(_, i)| i);
            let ord_b = baseline_order
                .get(b.1.as_str())
                .map_or(usize::MAX, |&(_, i)| i);
            pos_a
                .total_cmp(&pos_b)
                .then(ord_a.cmp(&ord_b))
                .then(a.0.cmp(&b.0))
        });
        let content = items.iter().map(|(_, _, size)| *size).sum::<f64>()
            + plan.gap * items.len().saturating_sub(1) as f64;
        let target = (plan.leading + content + plan.trailing).max(0.01);
        let mut cursor = plan.leading;
        let placements = items
            .into_iter()
            .map(|(_, id, size)| {
                let at = cursor;
                cursor += size + plan.gap;
                (id, at)
            })
            .collect();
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
            place_main_position(child, axis, at + anchor_shift);
        }
    }
    if let Some(index) = plan.background
        && let Some(child_id) = background_child_id.as_deref()
        && let Some(archived) = model.baseline.get(index)
        && let Some(child) = doc.nodes.get(child_id)
        && child.visible
        && identity_rows(child)
    {
        let (inset, archived_size) = archived_span(archived, axis, declared);
        let inset_end = authored - (inset + archived_size);
        let size = (target - inset - inset_end).max(0.01);
        let Some(child) = doc.nodes.get_mut(child_id) else {
            return true;
        };
        child.transform.0[4 + axis] = inset;
        if axis == 0 {
            crate::mutation::resize(child, size, child.height);
        } else {
            crate::mutation::resize(child, child.width, size);
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn longest_visible_candidate_matches_exhaustive_background_classification() {
        let child = |main, size, cross, cross_size| ArchivedChild {
            id: None,
            visible: true,
            main,
            size,
            cross,
            cross_size,
            text: None,
            font_size: None,
        };
        let mut model = SmartLayoutModel {
            axis: 0,
            anchor: 0,
            min_size: 0.,
            max_size: 0.,
            gap: 0.,
            leading: 0.,
            trailing: 0.,
            group_size: 100.,
            cross_extent: 80.,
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
                        .filter(|&i| {
                            model.baseline[i].visible && is_background(&model.baseline, i, axis, 0)
                        })
                        .collect();
                    let plan = flow_plan(&model, axis);
                    assert_eq!(plan.background.into_iter().collect::<Vec<_>>(), expected);
                }
            }
        }
    }

    #[test]
    fn symbol_instance_and_nested_smart_layout_group_reflow_on_overrides() {
        use serde_json::json;
        let master_model = serde_json::to_string(&SmartLayoutModel {
            axis: 0,
            anchor: 0,
            min_size: 0.,
            max_size: 0.,
            gap: 12.,
            leading: 16.,
            trailing: 16.,
            group_size: 120.,
            cross_extent: 40.,
            baseline: vec![
                ArchivedChild {
                    id: Some("bg".into()),
                    visible: true,
                    main: 0.,
                    size: 120.,
                    cross: 0.,
                    cross_size: 40.,
                    text: None,
                    font_size: None,
                },
                ArchivedChild {
                    id: Some("icon".into()),
                    visible: true,
                    main: 16.,
                    size: 16.,
                    cross: 12.,
                    cross_size: 16.,
                    text: None,
                    font_size: None,
                },
                ArchivedChild {
                    id: Some("lbl".into()),
                    visible: true,
                    main: 44.,
                    size: 60.,
                    cross: 12.,
                    cross_size: 16.,
                    text: None,
                    font_size: None,
                },
            ],
        })
        .unwrap();
        let row_model = serde_json::to_string(&SmartLayoutModel {
            axis: 0,
            anchor: 0,
            min_size: 0.,
            max_size: 0.,
            gap: 10.,
            leading: 10.,
            trailing: 10.,
            group_size: 120.,
            cross_extent: 30.,
            baseline: vec![
                ArchivedChild {
                    id: Some("r1".into()),
                    visible: true,
                    main: 10.,
                    size: 30.,
                    cross: 5.,
                    cross_size: 20.,
                    text: None,
                    font_size: None,
                },
                ArchivedChild {
                    id: Some("r2".into()),
                    visible: true,
                    main: 50.,
                    size: 60.,
                    cross: 5.,
                    cross_size: 20.,
                    text: None,
                    font_size: None,
                },
            ],
        })
        .unwrap();
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 4,
            "id": "d",
            "name": "smart-instance",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["master", "inst", "card_master", "card_inst"]}],
            "designSystem": {
                "collections": {},
                "variables": {},
                "styles": {},
                "libraries": {},
                "sketchContainers": {
                    "nodeMetadata": {
                        "master": {"bindings": {"sketchSmartLayout": master_model}},
                        "row": {"bindings": {"sketchSmartLayout": row_model}}
                    }
                }
            },
            "nodes": {
                "master": {"id": "master", "kind": "frame", "width": 120, "height": 40, "component": {"variants": {}, "properties": {}}, "children": ["bg", "icon", "lbl"]},
                "bg": {"id": "bg", "kind": "rectangle", "width": 120, "height": 40, "transform": [1,0,0,1,0,0]},
                "icon": {"id": "icon", "kind": "rectangle", "width": 16, "height": 16, "transform": [1,0,0,1,16,12]},
                "lbl": {"id": "lbl", "kind": "rectangle", "width": 60, "height": 16, "transform": [1,0,0,1,44,12]},
                "inst": {
                    "id": "inst", "kind": "frame", "width": 120, "height": 40,
                    "transform": [1,0,0,1,200,0],
                    "instance": {"componentId": "master", "overrides": {"icon": {"visible": false}}, "propertyValues": {}}
                },
                "card_master": {"id": "card_master", "kind": "frame", "width": 200, "height": 80, "component": {"variants": {}, "properties": {}}, "children": ["row"]},
                "row": {"id": "row", "kind": "group", "width": 120, "height": 30, "transform": [1,0,0,1,10,10], "children": ["r1", "r2"]},
                "r1": {"id": "r1", "kind": "rectangle", "width": 30, "height": 20, "transform": [1,0,0,1,10,5]},
                "r2": {"id": "r2", "kind": "rectangle", "width": 60, "height": 20, "transform": [1,0,0,1,50,5]},
                "card_inst": {
                    "id": "card_inst", "kind": "frame", "width": 200, "height": 80,
                    "transform": [1,0,0,1,200,100],
                    "instance": {"componentId": "card_master", "overrides": {"r1": {"visible": false}}, "propertyValues": {}}
                }
            }
        }))
        .unwrap();
        crate::components::resolve(&mut doc).unwrap();
        crate::layout::resolve(&mut doc, &crate::font::Fonts::default()).unwrap();

        // 1) Symbol Instance reflows from 120 -> 92, bg -> 92, lbl.x -> 16.
        let inst = &doc.nodes["inst"];
        assert!(
            (inst.width - 92.).abs() < 1e-6,
            "inst.width = {}",
            inst.width
        );
        let inst_bg = doc.nodes[&inst.children[0]].width;
        let inst_lbl_x = doc.nodes[&inst.children[2]].transform.0[4];
        assert!((inst_bg - 92.).abs() < 1e-6, "bg.width = {inst_bg}");
        assert!((inst_lbl_x - 16.).abs() < 1e-6, "lbl.x = {inst_lbl_x}");

        // 2) Nested Smart Layout group inside Symbol Instance reflows 120 -> 80, r2.x -> 10.
        let card_row_id = &doc.nodes["card_inst"].children[0];
        let card_row = &doc.nodes[card_row_id];
        assert!(
            (card_row.width - 80.).abs() < 1e-6,
            "nested row.width = {}",
            card_row.width
        );
        let r2_x = doc.nodes[&card_row.children[1]].transform.0[4];
        assert!((r2_x - 10.).abs() < 1e-6, "nested r2.x = {r2_x}");
    }

    #[test]
    fn unhiding_initially_hidden_layer_expands_group_without_overlap() {
        use serde_json::json;
        let smart = serde_json::to_string(&SmartLayoutModel {
            axis: 0,
            anchor: 0,
            min_size: 0.,
            max_size: 0.,
            gap: 8.,
            leading: 16.,
            trailing: 16.,
            group_size: 140.,
            cross_extent: 40.,
            baseline: vec![
                ArchivedChild {
                    id: Some("bg".into()),
                    visible: true,
                    main: 0.,
                    size: 140.,
                    cross: 0.,
                    cross_size: 40.,
                    text: None,
                    font_size: None,
                },
                ArchivedChild {
                    id: Some("badge".into()),
                    visible: false,
                    main: 16.,
                    size: 20.,
                    cross: 10.,
                    cross_size: 20.,
                    text: None,
                    font_size: None,
                },
                ArchivedChild {
                    id: Some("txt".into()),
                    visible: true,
                    main: 16.,
                    size: 108.,
                    cross: 10.,
                    cross_size: 20.,
                    text: None,
                    font_size: None,
                },
            ],
        })
        .unwrap();
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 4,
            "id": "d",
            "name": "hidden-reveal",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["grp"]}],
            "designSystem": {
                "collections": {}, "variables": {}, "styles": {}, "libraries": {},
                "sketchContainers": {"nodeMetadata": {"grp": {"bindings": {"sketchSmartLayout": smart}}}}
            },
            "nodes": {
                "grp": {"id": "grp", "kind": "group", "width": 140, "height": 40, "children": ["bg", "badge", "txt"]},
                "bg": {"id": "bg", "kind": "rectangle", "width": 140, "height": 40, "transform": [1,0,0,1,0,0]},
                "badge": {"id": "badge", "kind": "rectangle", "visible": false, "width": 20, "height": 20, "transform": [1,0,0,1,16,10]},
                "txt": {"id": "txt", "kind": "rectangle", "width": 108, "height": 20, "transform": [1,0,0,1,16,10]}
            }
        }))
        .unwrap();
        // Pristine state stays untouched.
        reflow(&mut doc, "grp");
        assert!((doc.nodes["grp"].width - 140.).abs() < 1e-6);

        // Unhiding Badge expands the group and shifts txt right so there is zero overlap.
        doc.nodes.get_mut("badge").unwrap().visible = true;
        reflow(&mut doc, "grp");
        let badge_end = doc.nodes["badge"].transform.0[4] + doc.nodes["badge"].width;
        let txt_start = doc.nodes["txt"].transform.0[4];
        assert!(
            txt_start >= badge_end - 1e-6,
            "txt ({txt_start}) must not overlap badge (ends at {badge_end})"
        );
        assert!(
            doc.nodes["grp"].width >= 160. - 1e-6,
            "group must expand: {}",
            doc.nodes["grp"].width
        );
        assert!((doc.nodes["bg"].width - doc.nodes["grp"].width).abs() < 1e-6);
    }

    #[test]
    fn deleting_index_zero_background_never_stretches_badge_into_background() {
        use serde_json::json;
        let smart = serde_json::to_string(&SmartLayoutModel {
            axis: 0,
            anchor: 0,
            min_size: 0.,
            max_size: 0.,
            gap: 8.,
            leading: 8.,
            trailing: 8.,
            group_size: 80.,
            cross_extent: 32.,
            baseline: vec![
                ArchivedChild {
                    id: Some("bg".into()),
                    visible: true,
                    main: 0.,
                    size: 80.,
                    cross: 0.,
                    cross_size: 32.,
                    text: None,
                    font_size: None,
                },
                ArchivedChild {
                    id: Some("badge".into()),
                    visible: true,
                    main: 8.,
                    size: 20.,
                    cross: 6.,
                    cross_size: 20.,
                    text: None,
                    font_size: None,
                },
                ArchivedChild {
                    id: Some("txt".into()),
                    visible: true,
                    main: 36.,
                    size: 36.,
                    cross: 6.,
                    cross_size: 20.,
                    text: None,
                    font_size: None,
                },
            ],
        })
        .unwrap();
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 4,
            "id": "d",
            "name": "delete-bg",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["grp"]}],
            "designSystem": {
                "collections": {}, "variables": {}, "styles": {}, "libraries": {},
                "sketchContainers": {"nodeMetadata": {"grp": {"bindings": {"sketchSmartLayout": smart}}}}
            },
            "nodes": {
                "grp": {"id": "grp", "kind": "group", "width": 80, "height": 32, "children": ["badge", "txt"]},
                "badge": {"id": "badge", "kind": "rectangle", "width": 20, "height": 20, "transform": [1,0,0,1,8,6]},
                "txt": {"id": "txt", "kind": "rectangle", "width": 36, "height": 20, "transform": [1,0,0,1,36,6]}
            }
        }))
        .unwrap();
        reflow(&mut doc, "grp");
        assert!(
            (doc.nodes["badge"].width - 20.).abs() < 1e-6,
            "badge was stretched: {}",
            doc.nodes["badge"].width
        );
        assert!((doc.nodes["badge"].transform.0[4] - 8.).abs() < 1e-6);
        assert!((doc.nodes["txt"].transform.0[4] - 36.).abs() < 1e-6);
    }

    #[test]
    fn r5_4567_smart_layout_symbol_instance_reflows_across_consecutive_edits() {
        use serde_json::json;
        let master_model = serde_json::to_string(&SmartLayoutModel {
            axis: 0,
            anchor: 0,
            min_size: 0.,
            max_size: 0.,
            gap: 12.,
            leading: 16.,
            trailing: 16.,
            group_size: 120.,
            cross_extent: 40.,
            baseline: vec![
                ArchivedChild {
                    id: Some("bg".into()),
                    visible: true,
                    main: 0.,
                    size: 120.,
                    cross: 0.,
                    cross_size: 40.,
                    text: None,
                    font_size: None,
                },
                ArchivedChild {
                    id: Some("icon".into()),
                    visible: true,
                    main: 16.,
                    size: 16.,
                    cross: 12.,
                    cross_size: 16.,
                    text: None,
                    font_size: None,
                },
                ArchivedChild {
                    id: Some("lbl".into()),
                    visible: true,
                    main: 44.,
                    size: 60.,
                    cross: 12.,
                    cross_size: 16.,
                    text: None,
                    font_size: None,
                },
            ],
        })
        .unwrap();
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 39,
            "id": "d-smart",
            "name": "smart-multi-edit",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["master", "inst"]}],
            "designSystem": {
                "collections": {}, "variables": {}, "styles": {}, "libraries": {},
                "sketchContainers": {"nodeMetadata": {"master": {"bindings": {"sketchSmartLayout": master_model}}}}
            },
            "nodes": {
                "master": {"id": "master", "kind": "frame", "width": 120, "height": 40, "component": {"variants": {}, "properties": {}}, "children": ["bg", "icon", "lbl"]},
                "bg": {"id": "bg", "kind": "rectangle", "width": 120, "height": 40, "transform": [1,0,0,1,0,0]},
                "icon": {"id": "icon", "kind": "rectangle", "width": 16, "height": 16, "transform": [1,0,0,1,16,12]},
                "lbl": {"id": "lbl", "kind": "rectangle", "width": 60, "height": 16, "transform": [1,0,0,1,44,12]},
                "inst": {
                    "id": "inst", "kind": "frame", "width": 120, "height": 40,
                    "transform": [1,0,0,1,200,0],
                    "instance": {"componentId": "master", "overrides": {"lbl": {"width": 100.0}}, "propertyValues": {}}
                }
            }
        }))
        .unwrap();
        let fonts = crate::font::Fonts::new();
        crate::components::resolve(&mut doc).unwrap();
        crate::layout::resolve(&mut doc, &fonts).unwrap();
        assert!(
            (doc.nodes["inst"].width - 160.).abs() < 1e-3,
            "Edit #1 expected 160, got {}",
            doc.nodes["inst"].width
        );

        // Edit #2: expand lbl further while inst.width (160) != master.width (120)
        doc.nodes
            .get_mut("inst")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .insert(
                "lbl".into(),
                serde_json::from_value(json!({"width": 150.0})).unwrap(),
            );
        crate::components::resolve(&mut doc).unwrap();
        crate::layout::resolve(&mut doc, &fonts).unwrap();
        assert!(
            (doc.nodes["inst"].width - 210.).abs() < 1e-3,
            "Edit #2 froze at {}",
            doc.nodes["inst"].width
        );
    }

    #[test]
    fn r5_4569_sketch_tint_on_single_rect_symbol_instance_renders_tinted() {
        use serde_json::json;
        let doc = json!({
            "schemaVersion": 39,
            "id": "d-tint",
            "name": "tint-single-rect",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["master", "inst"]}],
            "nodes": {
                "bg": {
                    "id": "bg", "kind": "rectangle", "name": "BG",
                    "width": 100, "height": 100, "transform": [1,0,0,1,0,0],
                    "componentKey": "bg",
                    "fills": [{"id": "f1", "kind": "solid", "color": "#cccccc", "opacity": 1.0, "visible": true, "blend": "normal"}]
                },
                "master": {
                    "id": "master", "kind": "frame", "name": "Master",
                    "width": 100, "height": 100, "transform": [1,0,0,1,0,0],
                    "fills": [], "children": ["bg"],
                    "component": {"description": "", "variants": {}, "properties": {}}
                },
                "inst": {
                    "id": "inst", "kind": "frame", "name": "Inst",
                    "width": 100, "height": 100, "transform": [1,0,0,1,150,0],
                    "fills": [],
                    "instance": {
                        "componentId": "master",
                        "propertyValues": {},
                        "overrides": {
                            "$root": {
                                "fills": [{"id": "sketch-instance-tint", "kind": "solid", "color": "#007aff", "opacity": 1.0, "visible": true, "blend": "normal"}]
                            }
                        }
                    }
                }
            }
        });
        let mut engine = crate::renderer::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let opts = engine
            .parse_options(json!({
                "pageId": "p", "width": 300, "height": 120,
                "view": {"x": 0, "y": 0, "zoom": 1},
                "transparent": false, "grid": false
            }))
            .unwrap();
        let rgba = engine.render_exact(&opts).unwrap();
        let offset = (50 * 300 + 200) * 4;
        assert_eq!(&rgba[offset..offset + 4], &[0, 122, 255, 255]);
    }

    #[test]
    fn r5_4571_sketch_text_export_preserves_visible_alpha() {
        use serde_json::json;
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 39,
            "id": "d-txt",
            "name": "text-alpha",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["t1"]}],
            "nodes": {
                "t1": {
                    "id": "t1", "kind": "text", "name": "Subtitle", "text": "Subtitle",
                    "width": 120, "height": 30, "transform": [1,0,0,1,0,0],
                    "fills": [
                        {"id": "f-hidden", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": false, "blend": "normal"},
                        {"id": "f-vis", "kind": "solid", "color": "#000000", "opacity": 0.4, "visible": true, "blend": "normal"}
                    ]
                }
            }
        }))
        .unwrap();
        let exported = crate::interop::export_sketch(&doc).unwrap();
        let reimp = crate::interop::import_sketch(&exported).unwrap();
        let txt = reimp
            .nodes
            .values()
            .find(|n| n.kind == "text")
            .expect("reimported text");
        let vis_fill = txt.fills.iter().find(|f| f.visible).expect("visible fill");
        assert!(
            (vis_fill.opacity - 0.4).abs() < 0.02,
            "expected ~0.4 opacity, got {:?}",
            vis_fill
        );
    }
    #[test]
    fn rotated_flow_siblings_participate_in_smart_layout_push() {
        use serde_json::json;
        let smart = serde_json::to_string(&SmartLayoutModel {
            axis: 0,
            anchor: 0,
            min_size: 0.,
            max_size: 0.,
            gap: 10.,
            leading: 0.,
            trailing: 10.,
            group_size: 70.,
            cross_extent: 30.,
            baseline: vec![
                ArchivedChild {
                    id: Some("a".into()),
                    visible: true,
                    main: 0.,
                    size: 30.,
                    cross: 0.,
                    cross_size: 20.,
                    text: None,
                    font_size: None,
                },
                ArchivedChild {
                    id: Some("b".into()),
                    visible: true,
                    main: 40.,
                    size: 20.,
                    cross: 5.,
                    cross_size: 20.,
                    text: None,
                    font_size: None,
                },
            ],
        })
        .unwrap();
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 4,
            "id": "d",
            "name": "rotated-smart",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["grp"]}],
            "designSystem": {
                "collections": {}, "variables": {}, "styles": {}, "libraries": {},
                "sketchContainers": {"nodeMetadata": {"grp": {"bindings": {"sketchSmartLayout": smart}}}}
            },
            "nodes": {
                "grp": {"id": "grp", "kind": "group", "width": 70., "height": 30., "children": ["a", "b"]},
                "a": {"id": "a", "kind": "rectangle", "width": 30., "height": 20., "transform": [1,0,0,1,0,0]},
                "b": {"id": "b", "kind": "rectangle", "width": 20., "height": 40., "transform": [1,0,0,1,40,5]}
            }
        }))
        .unwrap();
        doc.nodes.get_mut("b").unwrap().transform =
            crate::sketch::geometry::layer_transform([40., 5., 20., 40.], 90., [false, false]);
        // Pristine rotated siblings match their archived frame and stay put.
        reflow(&mut doc, "grp");
        let placed = crate::sketch::geometry::frame_placement(
            doc.nodes["b"].transform,
            doc.nodes["b"].width,
            doc.nodes["b"].height,
        )
        .unwrap()
        .0;
        assert!(
            (placed[0] - 40.).abs() < 1e-6,
            "pristine rotated frame {placed:?}"
        );
        // Resizing the first sibling must push the rotated sibling and grow
        // the group instead of dropping it from the flow.
        doc.nodes.get_mut("a").unwrap().width = 50.;
        reflow(&mut doc, "grp");
        assert!(
            (doc.nodes["grp"].width - 90.).abs() < 1e-6,
            "group {}",
            doc.nodes["grp"].width
        );
        let b = &doc.nodes["b"];
        let placed =
            crate::sketch::geometry::frame_placement(b.transform, b.width, b.height).unwrap();
        assert!(
            (placed.0[0] - 60.).abs() < 1e-6,
            "rotated frame x {}",
            placed.0[0]
        );
        assert!(
            (placed.0[1] - 5.).abs() < 1e-6,
            "rotated frame y {}",
            placed.0[1]
        );
        assert!((placed.1 - 90.).abs() < 1e-6, "rotation {}", placed.1);
        assert!((b.width - 20.).abs() < 1e-6);
    }
}
