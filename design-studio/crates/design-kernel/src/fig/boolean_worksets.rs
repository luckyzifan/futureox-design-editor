use super::super::{FigImporter, Node, Value};
use crate::boolean::{OperandOperation, Operation};
use crate::math::Transform;
use crate::scene::{Network, Page};
use std::collections::{BTreeMap, HashMap, HashSet};

const MAX_BOOLEAN_OPERANDS: usize = 64;
const MAX_TREE_DEPTH: usize = 64;
const MAX_SOURCE_OPERANDS: usize = 4096;

fn helper_label(op: Operation, index: usize) -> String {
    let prefix = match op {
        Operation::Union => "Union group",
        Operation::Subtract => "Subtract group",
        Operation::Intersect => "Intersect group",
        Operation::Exclude => "Exclude group",
        Operation::CompoundNonzero | Operation::CompoundEvenodd => "Compound group",
    };
    format!("{prefix} {index}")
}

fn build_depth_map(pages: &[Page], nodes: &BTreeMap<String, Node>) -> HashMap<String, usize> {
    let mut depths = HashMap::new();
    let mut stack: Vec<(String, usize)> = Vec::new();
    for page in pages {
        for cid in page.children.iter().rev() {
            stack.push((cid.clone(), 1));
        }
    }
    while let Some((id, depth)) = stack.pop() {
        if depths.contains_key(&id) || depth > MAX_TREE_DEPTH + 4 {
            continue;
        }
        depths.insert(id.clone(), depth);
        if let Some(node) = nodes.get(&id) {
            for cid in node.children.iter().rev() {
                stack.push((cid.clone(), depth + 1));
            }
        }
    }
    depths
}

fn subtree_height(nodes: &BTreeMap<String, Node>, id: &str, seen: &mut HashSet<String>) -> usize {
    if seen.contains(id) || seen.len() > MAX_TREE_DEPTH + 4 {
        return 0;
    }
    let Some(node) = nodes.get(id) else {
        return 0;
    };
    if node.children.is_empty() {
        return 0;
    }
    seen.insert(id.to_owned());
    let mut max_child = 0usize;
    for cid in &node.children {
        max_child = max_child.max(1 + subtree_height(nodes, cid, seen));
    }
    seen.remove(id);
    max_child
}

fn balanced_chunk_levels(count: usize, root_limit: usize) -> usize {
    let mut levels = 0usize;
    let mut current = count;
    while current > root_limit {
        current = current.div_ceil(MAX_BOOLEAN_OPERANDS);
        levels += 1;
    }
    levels
}

fn left_fold_levels(count: usize) -> usize {
    if count <= MAX_BOOLEAN_OPERANDS {
        0
    } else {
        (count - MAX_BOOLEAN_OPERANDS).div_ceil(MAX_BOOLEAN_OPERANDS - 1)
    }
}

fn has_conflicting_operand_overrides(
    nodes: &BTreeMap<String, Node>,
    children: &[String],
    op: Operation,
) -> bool {
    let default_op = OperandOperation::from_operation(op);
    children.iter().any(|cid| {
        nodes
            .get(cid)
            .and_then(|child| child.boolean_operand_operation)
            .is_some_and(|override_op| override_op != default_op)
    })
}

fn has_open_stroke_union_hazard(nodes: &BTreeMap<String, Node>, layer: &Node) -> bool {
    if layer.boolean_operation != Some(Operation::Union) {
        return false;
    }
    if matches!(
        layer
            .bindings
            .get("figBooleanStrokeOperands")
            .map(String::as_str),
        Some("true" | "unbaked-union")
    ) {
        return false;
    }
    if !layer
        .strokes
        .iter()
        .any(|s| s.visible && s.width > 0. && s.paint.visible && s.paint.opacity > 0.)
    {
        return false;
    }
    layer.children.iter().any(|cid| {
        nodes
            .get(cid)
            .is_some_and(|child| child.visible && child.kind == "line")
    })
}

fn create_boolean_helper(
    root: &Node,
    op: Operation,
    children: Vec<String>,
    group_index: usize,
    nodes: &mut BTreeMap<String, Node>,
    stroke_operands_mode: Option<&str>,
) -> String {
    let mut serial = group_index;
    let helper_id = loop {
        let candidate = format!("{}:bool-group:{serial}", root.id);
        if !nodes.contains_key(&candidate) {
            break candidate;
        }
        serial += 1;
    };
    let visible = children
        .iter()
        .any(|cid| nodes.get(cid).is_none_or(|child| child.visible));
    let mut helper = crate::facet::sample_node(&helper_id, "vector");
    helper.name = helper_label(op, group_index);
    helper.transform = Transform::default();
    helper.width = root.width;
    helper.height = root.height;
    helper.boolean_operation = Some(op);
    helper.network = Some(
        Network {
            vertices: Vec::new(),
            edges: Vec::new(),
            fill_rule: "evenodd".into(),
            filled_faces: None,
            curve_modes: None,
        }
        .into(),
    );
    helper.fills.clear();
    helper.strokes.clear();
    helper.effects.clear();
    helper.opacity = 1.;
    helper.blend = "normal".into();
    helper.clip = false;
    helper.mask = false;
    helper.locked = false;
    helper.visible = visible;
    helper.children = children;
    helper
        .bindings
        .insert("figBooleanWorksetRoot".into(), root.id.clone());
    if let Some(mode @ ("true" | "unbaked-union")) = stroke_operands_mode {
        helper
            .bindings
            .insert("figBooleanStrokeOperands".into(), mode.into());
    }
    nodes.insert(helper_id.clone(), helper);
    helper_id
}

fn try_degrade_with_baked_outline(
    importer: &FigImporter<'_>,
    nodes: &mut BTreeMap<String, Node>,
    id: &str,
    node: &mut Node,
    record: &Value,
    untranslated_by_id: &mut BTreeMap<String, Vec<String>>,
    reason: &str,
) -> bool {
    let Some(op) = node.boolean_operation else {
        return false;
    };
    let field = if node
        .bindings
        .get("figBooleanStrokeOperands")
        .map(String::as_str)
        == Some("true")
    {
        "strokeGeometry"
    } else {
        "fillGeometry"
    };
    let Some(items) = record.get(field).and_then(Value::as_array).filter(|items| {
        !items.is_empty()
            && items
                .iter()
                .all(|item| item.get("styleID").and_then(Value::as_u64).unwrap_or(0) == 0)
    }) else {
        return false;
    };
    let Ok((fill, rule)) = importer.baked_geometry(items) else {
        return false;
    };
    let Ok(geometry) = crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
    else {
        return false;
    };
    for cid in &node.children {
        if let Some(cnode) = nodes.get_mut(cid) {
            cnode.visible = false;
        }
    }
    let baked_id = format!("{id}:baked-boolean");
    let mut baked = crate::facet::sample_node(&baked_id, "vector");
    baked.name = "Baked boolean outline".into();
    baked.width = node.width;
    baked.height = node.height;
    baked.fills = std::mem::take(&mut node.fills);
    baked.strokes = std::mem::take(&mut node.strokes);
    baked.vector_geometry = Some(geometry.into());
    nodes.insert(baked_id.clone(), baked);
    node.children.push(baked_id);
    node.kind = "group".into();
    node.boolean_operation = None;
    node.network = None;
    untranslated_by_id
        .entry(id.to_owned())
        .or_default()
        .push(format!("booleanOperation={op:?}(>64 operands baked:{reason})"));
    true
}

fn degrade_to_group(
    id: &str,
    node: &mut Node,
    untranslated_by_id: &mut BTreeMap<String, Vec<String>>,
    reason: &str,
) {
    let Some(op) = node.boolean_operation else {
        return;
    };
    node.kind = "group".into();
    node.fills.clear();
    node.strokes.clear();
    node.boolean_operation = None;
    node.network = None;
    untranslated_by_id
        .entry(id.to_owned())
        .or_default()
        .push(format!(
            "booleanOperation={op:?}(>64 operands degraded-group:{reason})"
        ));
}

pub(super) fn bound_over64_booleans(
    importer: &FigImporter<'_>,
    pages: &[Page],
    records: &BTreeMap<String, Value>,
    nodes: &mut BTreeMap<String, Node>,
    untranslated_by_id: &mut BTreeMap<String, Vec<String>>,
) {
    let depths = build_depth_map(pages, nodes);
    let mut candidates: Vec<(String, usize)> = records
        .keys()
        .filter_map(|id| {
            let node = nodes.get(id)?;
            (node.boolean_operation.is_some() && node.children.len() > MAX_BOOLEAN_OPERANDS)
                .then(|| (id.clone(), depths.get(id).copied().unwrap_or(1)))
        })
        .collect();
    if candidates.is_empty() {
        return;
    }
    candidates.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    for (id, depth) in candidates {
        let Some(mut node) = nodes.remove(&id) else {
            continue;
        };
        let Some(op) = node.boolean_operation else {
            nodes.insert(id, node);
            continue;
        };
        let original_count = node.children.len();
        if original_count <= MAX_BOOLEAN_OPERANDS {
            nodes.insert(id, node);
            continue;
        }
        let max_child_height = node.children.iter().fold(0usize, |max_h, cid| {
            let mut seen = HashSet::new();
            seen.insert(id.clone());
            max_h.max(subtree_height(nodes, cid, &mut seen))
        });
        let available_extra_depth = MAX_TREE_DEPTH.saturating_sub(depth + 1 + max_child_height);
        let stroke_mode = node
            .bindings
            .get("figBooleanStrokeOperands")
            .cloned();

        let mut degrade_reason: Option<&str> = None;
        if original_count > MAX_SOURCE_OPERANDS {
            degrade_reason = Some("operand-cap");
        } else if has_conflicting_operand_overrides(nodes, &node.children, op) {
            degrade_reason = Some("mixed-operand-override");
        } else if has_open_stroke_union_hazard(nodes, &node) {
            degrade_reason = Some("open-stroke-union");
        } else if available_extra_depth < 1 {
            degrade_reason = Some("depth-budget");
        }

        if degrade_reason.is_none() && op == Operation::Subtract {
            let fold_depth = left_fold_levels(original_count);
            if fold_depth <= available_extra_depth {
                let mut current = std::mem::take(&mut node.children);
                let mut group_index = 1usize;
                while current.len() > MAX_BOOLEAN_OPERANDS {
                    let rest = current.split_off(MAX_BOOLEAN_OPERANDS);
                    let helper_id = create_boolean_helper(
                        &node,
                        Operation::Subtract,
                        current,
                        group_index,
                        nodes,
                        stroke_mode.as_deref(),
                    );
                    group_index += 1;
                    current = Vec::with_capacity(1 + rest.len());
                    current.push(helper_id);
                    current.extend(rest);
                }
                node.children = current;
                node.bindings.insert(
                    "figBooleanWorkset".into(),
                    serde_json::json!({
                        "operation": op,
                        "originalOperands": original_count,
                        "strategy": "left-fold"
                    })
                    .to_string(),
                );
                nodes.insert(id, node);
                continue;
            }
            let base_id = node.children[0].clone();
            let cutters = node.children[1..].to_vec();
            let cutter_depth = balanced_chunk_levels(cutters.len(), MAX_BOOLEAN_OPERANDS - 1);
            let base_visible = nodes.get(&base_id).is_none_or(|b| b.visible);
            if base_visible && cutter_depth <= available_extra_depth {
                let mut current_cutters = cutters;
                let mut group_index = 1usize;
                while current_cutters.len() > MAX_BOOLEAN_OPERANDS - 1 {
                    let mut next_level = Vec::new();
                    for chunk in current_cutters.chunks(MAX_BOOLEAN_OPERANDS) {
                        if chunk.len() == 1 {
                            next_level.push(chunk[0].clone());
                        } else {
                            let helper_id = create_boolean_helper(
                                &node,
                                Operation::Union,
                                chunk.to_vec(),
                                group_index,
                                nodes,
                                stroke_mode.as_deref(),
                            );
                            group_index += 1;
                            next_level.push(helper_id);
                        }
                    }
                    current_cutters = next_level;
                }
                let mut final_children = Vec::with_capacity(1 + current_cutters.len());
                final_children.push(base_id);
                final_children.extend(current_cutters);
                node.children = final_children;
                node.bindings.insert(
                    "figBooleanWorkset".into(),
                    serde_json::json!({
                        "operation": op,
                        "originalOperands": original_count,
                        "strategy": "subtract-union-cutters"
                    })
                    .to_string(),
                );
                nodes.insert(id, node);
                continue;
            }
            degrade_reason = Some("depth-budget");
        } else if degrade_reason.is_none() {
            let needed_levels = balanced_chunk_levels(original_count, MAX_BOOLEAN_OPERANDS);
            if needed_levels <= available_extra_depth {
                let is_unbaked_stroke_union =
                    op == Operation::Union && stroke_mode.as_deref() == Some("unbaked-union");
                let mut current = std::mem::take(&mut node.children);
                let mut group_index = 1usize;
                let mut is_leaf_level = true;
                while current.len() > MAX_BOOLEAN_OPERANDS {
                    let mut next_level = Vec::new();
                    for chunk in current.chunks(MAX_BOOLEAN_OPERANDS) {
                        if chunk.len() == 1 && !(is_leaf_level && is_unbaked_stroke_union) {
                            next_level.push(chunk[0].clone());
                        } else {
                            let helper_id = create_boolean_helper(
                                &node,
                                op,
                                chunk.to_vec(),
                                group_index,
                                nodes,
                                is_leaf_level.then_some(stroke_mode.as_deref()).flatten(),
                            );
                            group_index += 1;
                            next_level.push(helper_id);
                        }
                    }
                    current = next_level;
                    is_leaf_level = false;
                }
                node.children = current;
                node.bindings.insert(
                    "figBooleanWorkset".into(),
                    serde_json::json!({
                        "operation": op,
                        "originalOperands": original_count,
                        "strategy": "balanced"
                    })
                    .to_string(),
                );
                if op == Operation::CompoundNonzero {
                    untranslated_by_id
                        .entry(id.clone())
                        .or_default()
                        .push(format!(
                            "booleanOperation=CompoundNonzero(>{MAX_BOOLEAN_OPERANDS} operands grouped)"
                        ));
                }
                nodes.insert(id, node);
                continue;
            }
            degrade_reason = Some("depth-budget");
        }

        let reason = degrade_reason.unwrap_or("budget");
        if let Some(record) = records.get(&id)
            && try_degrade_with_baked_outline(
                importer,
                nodes,
                &id,
                &mut node,
                record,
                untranslated_by_id,
                reason,
            )
        {
            nodes.insert(id, node);
            continue;
        }
        degrade_to_group(&id, &mut node, untranslated_by_id, reason);
        nodes.insert(id, node);
    }
}
