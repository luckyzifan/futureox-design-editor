//! FIG export planning and nested decomposition for per-subpath boolean
//! operators (`Node::boolean_operand_operation`, #5836 / #7350).
//!
//! Figma's `.fig` `BOOLEAN_OPERATION` record holds a single operator for all
//! direct children:
//! - When every visible non-base child resolves to the same concrete clipping
//!   operator (`Union` / `Subtract` / `Intersect` / `Exclude`), we normalize
//!   the exported `BOOLEAN_OPERATION` to that single effective operator with
//!   zero pixel diff and no structural change.
//! - When visible non-base children use mixed operators, we left-fold
//!   consecutive operator runs into nested `BOOLEAN_OPERATION` nodes matching
//!   `curve_boolean_operands::fold_bezier_operands` and record explicit
//!   fidelity attribution so the export review informs the user before saving.
//! - When any run resolves to `OperandOperation::None`, we emit a compound
//!   hint (`futureoxCompoundNonzero` / `futureoxCompoundEvenodd`) together
//!   with an explicit fidelity note so nothing is silently dropped.
use super::{
    BooleanOp, Document, Error, FigExporter, Map, Node, Transform, Value, guid_json, matrix_json,
    position_key, unsupported,
};
use crate::boolean::OperandOperation;
use serde_json::json;
use std::collections::HashSet;

const MAX_FIG_NESTING_DEPTH: usize = 64;
const MAX_BOOLEAN_OPERANDS: usize = 64;

pub(super) const NOTE_MIXED_NESTED: &str = "mixed-boolean-operands-nested-in-fig";
pub(super) const NOTE_NONE_COMPOUND: &str = "boolean-operand-none-exported-as-compound-in-fig";
pub(super) const NOTE_HIDDEN_OVERRIDE: &str = "boolean-operand-override-not-expressible-in-fig";

pub(super) struct BooleanRun {
    pub(super) op: BooleanOp,
    pub(super) children: Vec<String>,
}

pub(super) struct BooleanExportPlan {
    pub(super) outer_op: BooleanOp,
    pub(super) nested_runs: Vec<BooleanRun>,
    pub(super) has_mixed_nesting: bool,
    pub(super) has_explicit_none_override: bool,
    pub(super) has_hidden_override_conflict: bool,
}

fn compound_for_parent(parent_op: BooleanOp, clipped_any: bool) -> BooleanOp {
    if !clipped_any && parent_op == BooleanOp::CompoundNonzero {
        BooleanOp::CompoundNonzero
    } else {
        BooleanOp::CompoundEvenodd
    }
}

fn helper_name(op: BooleanOp) -> &'static str {
    match op {
        BooleanOp::Union => "Union",
        BooleanOp::Subtract => "Subtract",
        BooleanOp::Intersect => "Intersect",
        BooleanOp::Exclude => "Exclude",
        BooleanOp::CompoundNonzero | BooleanOp::CompoundEvenodd => "Compound",
    }
}

fn write_boolean_op_fields(op: BooleanOp, m: &mut Map<String, Value>) {
    let wire = match op {
        BooleanOp::Union => "UNION",
        BooleanOp::CompoundNonzero => {
            m.insert("futureoxCompoundNonzero".into(), json!(true));
            "UNION"
        }
        BooleanOp::Subtract => "SUBTRACT",
        BooleanOp::Intersect => "INTERSECT",
        BooleanOp::Exclude => "XOR",
        BooleanOp::CompoundEvenodd => {
            m.insert("futureoxCompoundEvenodd".into(), json!(true));
            "XOR"
        }
    };
    m.insert("booleanOperation".into(), json!(wire));
}

pub(super) fn plan_boolean_export(doc: &Document, node: &Node) -> BooleanExportPlan {
    let parent_op = node.boolean_operation.unwrap_or(BooleanOp::Union);
    let fallback = OperandOperation::from_operation(parent_op);
    let all_children: Vec<(&str, &Node)> = node
        .children
        .iter()
        .filter_map(|id| {
            let child = doc.nodes.get(id)?;
            child
                .instance_origin
                .is_none()
                .then_some((id.as_str(), child))
        })
        .collect();
    let visible: Vec<(usize, &str, &Node)> = all_children
        .iter()
        .enumerate()
        .filter_map(|(idx, &(id, child))| child.visible.then_some((idx, id, child)))
        .collect();

    if visible.len() >= 2 {
        let base_all_idx = visible[0].0;
        let any_vis_override = visible
            .iter()
            .skip(1)
            .any(|(_, _, child)| child.boolean_operand_operation.is_some());
        if !any_vis_override {
            let has_hidden_override_conflict =
                all_children.iter().enumerate().skip(1).any(|(idx, (_, child))| {
                    (!child.visible || idx == base_all_idx)
                        && child
                            .boolean_operand_operation
                            .is_some_and(|op| op != fallback)
                });
            return BooleanExportPlan {
                outer_op: parent_op,
                nested_runs: Vec::new(),
                has_mixed_nesting: false,
                has_explicit_none_override: false,
                has_hidden_override_conflict,
            };
        }

        let vis_ops: Vec<OperandOperation> = visible
            .iter()
            .skip(1)
            .map(|(_, _, child)| child.boolean_operand_operation.unwrap_or(fallback))
            .collect();
        let explicit_none = visible
            .iter()
            .skip(1)
            .any(|(_, _, child)| child.boolean_operand_operation == Some(OperandOperation::None));

        let mut runs: Vec<(OperandOperation, usize)> = Vec::new();
        let mut i = 0usize;
        while i < vis_ops.len() {
            let run_op = vis_ops[i];
            while i < vis_ops.len() && vis_ops[i] == run_op {
                i += 1;
            }
            runs.push((run_op, i - 1));
        }

        if runs.len() == 1 {
            let single = runs[0].0;
            let outer_op = single
                .to_operation()
                .unwrap_or_else(|| compound_for_parent(parent_op, false));
            let has_hidden_override_conflict =
                all_children.iter().enumerate().skip(1).any(|(idx, (_, child))| {
                    (!child.visible || idx == base_all_idx)
                        && child.boolean_operand_operation.unwrap_or(fallback) != single
                });
            return BooleanExportPlan {
                outer_op,
                nested_runs: Vec::new(),
                has_mixed_nesting: false,
                has_explicit_none_override: single == OperandOperation::None && explicit_none,
                has_hidden_override_conflict,
            };
        }

        let mut clipped_any = false;
        let mut nested_runs = Vec::with_capacity(runs.len());
        let mut prev_all_idx = 0usize;
        let mut has_hidden_override_conflict = false;
        for (run_idx, &(run_op, vis_end)) in runs.iter().enumerate() {
            let op = match run_op.to_operation() {
                Some(clip_op) => {
                    clipped_any = true;
                    clip_op
                }
                None => compound_for_parent(parent_op, clipped_any),
            };
            let end_all_idx = if run_idx + 1 == runs.len() {
                all_children.len()
            } else {
                visible[1 + vis_end].0 + 1
            };
            let slice = &all_children[prev_all_idx..end_all_idx];
            for (offset, (_, child)) in slice.iter().enumerate() {
                let all_idx = prev_all_idx + offset;
                if all_idx >= 1
                    && (!child.visible || all_idx == base_all_idx)
                    && child.boolean_operand_operation.unwrap_or(fallback) != run_op
                {
                    has_hidden_override_conflict = true;
                }
            }
            let children = slice.iter().map(|(id, _)| (*id).to_owned()).collect();
            prev_all_idx = end_all_idx;
            nested_runs.push(BooleanRun { op, children });
        }

        let outer_op = nested_runs.last().map_or(parent_op, |run| run.op);
        let has_compound_run = nested_runs.iter().any(|run| run.op.compound_rule().is_some());
        return BooleanExportPlan {
            outer_op,
            nested_runs,
            has_mixed_nesting: true,
            has_explicit_none_override: explicit_none || has_compound_run,
            has_hidden_override_conflict,
        };
    }

    if all_children.len() >= 2
        && all_children
            .iter()
            .skip(1)
            .any(|(_, child)| child.boolean_operand_operation.is_some())
    {
        let all_ops: Vec<OperandOperation> = all_children
            .iter()
            .skip(1)
            .map(|(_, child)| child.boolean_operand_operation.unwrap_or(fallback))
            .collect();
        let explicit_none = all_children
            .iter()
            .skip(1)
            .any(|(_, child)| child.boolean_operand_operation == Some(OperandOperation::None));
        let first = all_ops[0];
        if all_ops.iter().all(|&op| op == first) {
            let outer_op = first
                .to_operation()
                .unwrap_or_else(|| compound_for_parent(parent_op, false));
            return BooleanExportPlan {
                outer_op,
                nested_runs: Vec::new(),
                has_mixed_nesting: false,
                has_explicit_none_override: first == OperandOperation::None && explicit_none,
                has_hidden_override_conflict: false,
            };
        }
        return BooleanExportPlan {
            outer_op: parent_op,
            nested_runs: Vec::new(),
            has_mixed_nesting: false,
            has_explicit_none_override: explicit_none,
            has_hidden_override_conflict: true,
        };
    }

    BooleanExportPlan {
        outer_op: parent_op,
        nested_runs: Vec::new(),
        has_mixed_nesting: false,
        has_explicit_none_override: false,
        has_hidden_override_conflict: false,
    }
}

fn node_depth_in_doc(doc: &Document, target_id: &str) -> usize {
    let mut visited = HashSet::new();
    let mut stack: Vec<(&str, usize)> = Vec::new();
    for page in &doc.pages {
        for cid in page.children.iter().rev() {
            stack.push((cid.as_str(), 1));
        }
    }
    while let Some((id, depth)) = stack.pop() {
        if id == target_id {
            return depth;
        }
        if depth > MAX_FIG_NESTING_DEPTH || !visited.insert(id) {
            continue;
        }
        if let Some(node) = doc.nodes.get(id) {
            for cid in node.children.iter().rev() {
                stack.push((cid.as_str(), depth + 1));
            }
        }
    }
    1
}

fn exported_subtree_height<'a>(
    doc: &'a Document,
    node_id: &'a str,
    visited: &mut HashSet<&'a str>,
) -> usize {
    if !visited.insert(node_id) {
        return 0;
    }
    let Some(node) = doc.nodes.get(node_id) else {
        visited.remove(node_id);
        return 0;
    };
    if node.instance.is_some() {
        visited.remove(node_id);
        return 0;
    }
    let mut height = 0usize;
    if node.component.is_none() && (node.boolean_operation.is_some() || node.kind == "boolean") {
        let plan = plan_boolean_export(doc, node);
        if plan.nested_runs.len() >= 2 {
            let run_count = plan.nested_runs.len();
            for (r, run) in plan.nested_runs.iter().enumerate() {
                let extra = run_count - 1 - r;
                for cid in &run.children {
                    if let Some(child_key) = doc.nodes.get(cid).map(|c| c.id.as_str()) {
                        let child_h = exported_subtree_height(doc, child_key, visited);
                        height = height.max(extra + 1 + child_h);
                    }
                }
            }
            visited.remove(node_id);
            return height;
        }
    }
    for cid in &node.children {
        let Some(child) = doc.nodes.get(cid) else {
            continue;
        };
        if child.instance_origin.is_some() {
            continue;
        }
        let child_h = exported_subtree_height(doc, child.id.as_str(), visited);
        height = height.max(1 + child_h);
    }
    visited.remove(node_id);
    height
}

fn validate_nested_plan(
    doc: &Document,
    node: &Node,
    plan: &BooleanExportPlan,
) -> Result<(), Error> {
    let run_count = plan.nested_runs.len();
    if run_count < 2 {
        return Ok(());
    }
    let base_depth = node_depth_in_doc(doc, &node.id);
    for (r, run) in plan.nested_runs.iter().enumerate() {
        let direct_children = run.children.len() + usize::from(r > 0);
        if direct_children > MAX_BOOLEAN_OPERANDS {
            return Err(unsupported(format!(
                "FIG export cannot preserve mixed boolean operands on layer `{}` exceeding {MAX_BOOLEAN_OPERANDS} operands",
                node.id
            )));
        }
        let container_depth = base_depth + (run_count - 1 - r);
        if container_depth > MAX_FIG_NESTING_DEPTH {
            return Err(unsupported(format!(
                "FIG export cannot preserve mixed boolean operands on layer `{}` exceeding {MAX_FIG_NESTING_DEPTH} nesting levels",
                node.id
            )));
        }
        for cid in &run.children {
            let mut visited = HashSet::new();
            visited.insert(node.id.as_str());
            let child_h = doc
                .nodes
                .get(cid)
                .map_or(0, |child| exported_subtree_height(doc, child.id.as_str(), &mut visited));
            if container_depth + 1 + child_h > MAX_FIG_NESTING_DEPTH {
                return Err(unsupported(format!(
                    "FIG export cannot preserve mixed boolean operands on layer `{}` exceeding {MAX_FIG_NESTING_DEPTH} nesting levels",
                    node.id
                )));
            }
        }
    }
    Ok(())
}

/// A flat imported boolean can have a more precise authored boundary than
/// rebuilding its operands. Keep the editable children and use the same
/// validity check as the renderer before writing that boundary back to FIG.
fn retained_fill(doc: &Document, node: &Node) -> Option<(Vec<u8>, &'static str)> {
    let source = crate::interop::sketch_binding(doc, node, "figBooleanOutlineKey")?;
    let geometry = node.vector_geometry.as_ref()?;
    if node.children.len() > MAX_BOOLEAN_OPERANDS
        || geometry.fill.is_empty()
        || geometry.stroke.is_some()
        || node.strokes.iter().any(|s| s.paint.visible)
    {
        return None;
    }
    let children = node
        .children
        .iter()
        .map(|id| doc.nodes.get(id))
        .collect::<Option<Vec<_>>>()?;
    if children.iter().any(|child| child.instance_origin.is_some())
        || crate::curve_boolean::fig_outline_key(node, &children).as_deref() != Some(source)
    {
        return None;
    }
    let (fill, _) = geometry.paths().ok()?;
    let rule = if geometry.fill_rule == "evenodd" { "ODD" } else { "NONZERO" };
    Some((super::encode_commands_blob(&fill), rule))
}

pub(super) fn encode_boolean_header(
    exporter: &mut FigExporter<'_>,
    n: &Node,
    m: &mut Map<String, Value>,
) -> Result<BooleanExportPlan, Error> {
    let plan = plan_boolean_export(exporter.doc, n);
    validate_nested_plan(exporter.doc, n, &plan)?;
    write_boolean_op_fields(plan.outer_op, m);
    if plan.nested_runs.is_empty()
        && !plan.has_explicit_none_override
        && Some(plan.outer_op) == n.boolean_operation
        && let Some((bytes, rule)) = retained_fill(exporter.doc, n)
    {
        // On import, a stroked boolean is represented by its already expanded
        // fill. Remember how to solve its operands if the user edits it later.
        if crate::interop::sketch_binding(exporter.doc, n, "figBooleanStrokeOperands") == Some("true") {
            m.insert("futureoxBooleanStrokeOperands".into(), json!(true));
        }
        let blob = exporter.push_blob(bytes);
        m.insert(
            "fillGeometry".into(),
            json!([{ "windingRule": rule, "commandsBlob": blob, "styleID": 0 }]),
        );
    }

    if plan.nested_runs.is_empty() && !plan.has_explicit_none_override {
        match plan.outer_op {
            BooleanOp::CompoundNonzero => {
                // FIG retains the operands but cannot carry nonzero compound
                // winding as an editable Boolean operation.
                exporter.note_fidelity(
                    "compound-nonzero-exported-as-union-in-fig",
                    if n.network.is_some() {
                        "network.fillRule"
                    } else {
                        "booleanOperation"
                    },
                    Some(&n.id),
                );
            }
            BooleanOp::CompoundEvenodd => {
                // The native XOR fallback cannot represent contour parity
                // within one operand. Preserve the local operation separately.
                exporter.note_fidelity(
                    "compound-evenodd-exported-as-xor-in-fig",
                    if n.network.is_some() {
                        "network.fillRule"
                    } else {
                        "booleanOperation"
                    },
                    Some(&n.id),
                );
            }
            _ => {}
        }
    } else {
        if plan.has_mixed_nesting {
            exporter.note_fidelity(NOTE_MIXED_NESTED, "booleanOperandOperation", Some(&n.id));
        }
        if plan.has_explicit_none_override
            || plan
                .nested_runs
                .iter()
                .any(|run| run.op.compound_rule().is_some())
        {
            exporter.note_fidelity(NOTE_NONE_COMPOUND, "booleanOperandOperation", Some(&n.id));
        }
    }
    if plan.has_hidden_override_conflict {
        exporter.note_fidelity(NOTE_HIDDEN_OVERRIDE, "booleanOperandOperation", Some(&n.id));
    }
    Ok(plan)
}

pub(super) fn encode_nested_boolean_children(
    exporter: &mut FigExporter<'_>,
    outer_gid: (u32, u32),
    outer_node: &Node,
    plan: BooleanExportPlan,
    enclosing_component: Option<&str>,
    out: &mut Vec<Value>,
) -> Result<(), Error> {
    let run_count = plan.nested_runs.len();
    debug_assert!(run_count >= 2);
    let helper_count = run_count - 1;
    let mut helper_guids = Vec::with_capacity(helper_count);
    for _ in 0..helper_count {
        helper_guids.push(exporter.alloc_guid(1));
    }

    for r in (0..helper_count).rev() {
        let parent_gid = if r + 1 == helper_count {
            outer_gid
        } else {
            helper_guids[r + 1]
        };
        let helper_gid = helper_guids[r];
        let op = plan.nested_runs[r].op;
        let mut helper = Map::new();
        helper.insert("guid".into(), guid_json(helper_gid));
        helper.insert("phase".into(), json!("CREATED"));
        helper.insert(
            "parentIndex".into(),
            json!({ "guid": guid_json(parent_gid), "position": position_key(0) }),
        );
        if enclosing_component.is_some() {
            helper.insert("overrideKey".into(), guid_json(helper_gid));
        }
        helper.insert("type".into(), json!("BOOLEAN_OPERATION"));
        helper.insert("name".into(), json!(helper_name(op)));
        helper.insert("visible".into(), json!(true));
        helper.insert("locked".into(), json!(false));
        helper.insert("opacity".into(), json!(1.0));
        helper.insert("blendMode".into(), json!("NORMAL"));
        helper.insert(
            "size".into(),
            json!({
                "x": outer_node.width.max(0.01),
                "y": outer_node.height.max(0.01),
            }),
        );
        helper.insert("transform".into(), matrix_json(Transform::default()));
        helper.insert("fillPaints".into(), json!([]));
        helper.insert("strokePaints".into(), json!([]));
        helper.insert("strokeWeight".into(), json!(0.0));
        helper.insert("strokeAlign".into(), json!("CENTER"));
        helper.insert("strokeJoin".into(), json!("BEVEL"));
        write_boolean_op_fields(op, &mut helper);
        out.push(Value::Object(helper));
    }

    for (r, run) in plan.nested_runs.into_iter().enumerate() {
        let parent_gid = if r + 1 == run_count {
            outer_gid
        } else {
            helper_guids[r]
        };
        let pos_offset = usize::from(r > 0);
        for (idx, child_id) in run.children.iter().enumerate() {
            exporter.encode_node_tree(
                child_id,
                parent_gid,
                pos_offset + idx,
                Some(outer_node),
                enclosing_component,
                out,
                None,
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{NOTE_HIDDEN_OVERRIDE, NOTE_MIXED_NESTED, NOTE_NONE_COMPOUND};
    use crate::boolean::{OperandOperation, Operation};
    use crate::facet::sample_node;
    use crate::fig::export::attribution::{
        export_fig_relaxed_report_owned, export_fig_report_owned,
    };
    use crate::fig::import_fig_native;
    use crate::math::Transform;
    use crate::scene::{Document, Node, Page, Paint};
    use serde_json::json;
    use std::collections::BTreeMap;

    fn solid(color: &str) -> Paint {
        serde_json::from_value(json!({ "id": "f1", "kind": "solid", "color": color })).unwrap()
    }

    fn shape(
        id: &str,
        kind: &str,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        operand_op: Option<OperandOperation>,
    ) -> Node {
        let mut n = sample_node(id, kind);
        n.name = id.into();
        n.transform = Transform([1., 0., 0., 1., x, y]);
        n.width = w;
        n.height = h;
        n.fills = vec![solid("#3c6eb5")];
        n.boolean_operand_operation = operand_op;
        n
    }

    fn boolean_doc(parent_op: Operation, children: Vec<Node>) -> Document {
        let mut combined = sample_node("combined", "vector");
        combined.name = "Combined Shape".into();
        combined.transform = Transform([1., 0., 0., 1., 40., 40.]);
        combined.width = 240.;
        combined.height = 160.;
        combined.boolean_operation = Some(parent_op);
        combined.fills = vec![solid("#3c6eb5")];
        combined.children = children.iter().map(|c| c.id.clone()).collect();

        let mut nodes = BTreeMap::new();
        nodes.insert(combined.id.clone(), combined);
        for child in children {
            nodes.insert(child.id.clone(), child);
        }
        Document {
            fd_compatibility: None,
            reviews: vec![],
            design_system: None,
            prototype: None,
            schema_version: 16,
            color_management: None,
            raster_profile: Default::default(),
            id: "doc-7350".into(),
            name: "Subpath Boolean".into(),
            pages: vec![Page {
                id: "page-1".into(),
                name: "Page 1".into(),
                background: "#faf9f3".into(),
                children: vec!["combined".into()],
                guides: vec![],
                variable_modes: BTreeMap::new(),
            }],
            nodes: nodes.into(),
            fonts: BTreeMap::new(),
            animations: vec![],
        }
    }

    #[test]
    fn issue_7350_uniform_override_exports_effective_op_with_no_compat_warnings() {
        let doc = boolean_doc(
            Operation::Subtract,
            vec![
                shape("rect", "rectangle", 0., 0., 180., 140., None),
                shape(
                    "ellipse",
                    "ellipse",
                    161.,
                    48.,
                    80.,
                    60.,
                    Some(OperandOperation::Union),
                ),
            ],
        );
        let (bytes, _, notes, affected) = export_fig_report_owned(doc, None, None).unwrap();
        assert!(
            notes.is_empty(),
            "uniform concrete override should have zero fidelity notes, got {notes:?}"
        );
        assert!(
            affected.is_empty(),
            "uniform concrete override should have zero affected entries, got {affected:?}"
        );
        let reopened = import_fig_native(&bytes).unwrap();
        let combined = reopened
            .nodes
            .values()
            .find(|n| n.name == "Combined Shape")
            .unwrap();
        assert_eq!(combined.boolean_operation, Some(Operation::Union));
        assert_eq!(combined.children.len(), 2);
    }

    #[test]
    fn mixed_subpath_operators_report_affected_layer_and_nest_cleanly() {
        let doc = boolean_doc(
            Operation::Subtract,
            vec![
                shape("base", "rectangle", 0., 0., 160., 140., None),
                shape(
                    "add",
                    "ellipse",
                    120.,
                    30.,
                    100.,
                    80.,
                    Some(OperandOperation::Union),
                ),
                shape(
                    "hole",
                    "rectangle",
                    60.,
                    45.,
                    80.,
                    50.,
                    Some(OperandOperation::Subtract),
                ),
            ],
        );
        let (bytes, _, notes, affected) =
            export_fig_report_owned(doc.clone(), None, None).unwrap();
        assert!(notes.contains(NOTE_MIXED_NESTED), "got {notes:?}");
        assert!(!notes.contains(NOTE_NONE_COMPOUND), "got {notes:?}");
        assert!(
            affected.iter().any(|entry| {
                entry.node_id == "combined"
                    && entry.property == "booleanOperandOperation"
                    && entry.note_code == NOTE_MIXED_NESTED
            }),
            "expected attribution on combined, got {affected:?}"
        );

        let (_, _, relaxed_notes, _, relaxed_affected) =
            export_fig_relaxed_report_owned(doc, None, None).unwrap();
        assert!(relaxed_notes.contains(NOTE_MIXED_NESTED));
        assert!(
            relaxed_affected
                .iter()
                .any(|entry| entry.node_id == "combined" && entry.note_code == NOTE_MIXED_NESTED)
        );

        let reopened = import_fig_native(&bytes).unwrap();
        let outer = reopened
            .nodes
            .values()
            .find(|n| n.name == "Combined Shape")
            .unwrap();
        assert_eq!(outer.boolean_operation, Some(Operation::Subtract));
        assert_eq!(outer.children.len(), 2);
        let inner = &reopened.nodes[&outer.children[0]];
        assert_eq!(inner.boolean_operation, Some(Operation::Union));
        assert_eq!(inner.children.len(), 2);
    }

    #[test]
    fn operand_operation_none_is_explicitly_reported_and_restored_as_compound() {
        let doc = boolean_doc(
            Operation::Subtract,
            vec![
                shape("base", "rectangle", 0., 0., 120., 120., None),
                shape(
                    "inner",
                    "ellipse",
                    30.,
                    30.,
                    60.,
                    60.,
                    Some(OperandOperation::None),
                ),
            ],
        );
        let (bytes, _, notes, affected) = export_fig_report_owned(doc, None, None).unwrap();
        assert!(notes.contains(NOTE_NONE_COMPOUND), "got {notes:?}");
        assert!(
            affected.iter().any(|entry| {
                entry.node_id == "combined"
                    && entry.property == "booleanOperandOperation"
                    && entry.note_code == NOTE_NONE_COMPOUND
            }),
            "expected attribution for None operand, got {affected:?}"
        );
        let reopened = import_fig_native(&bytes).unwrap();
        let outer = reopened
            .nodes
            .values()
            .find(|n| n.name == "Combined Shape")
            .unwrap();
        assert_eq!(outer.boolean_operation, Some(Operation::CompoundEvenodd));
    }

    #[test]
    fn hidden_child_with_conflicting_override_emits_fidelity_note() {
        let mut hidden = shape(
            "hidden",
            "rectangle",
            10.,
            10.,
            40.,
            40.,
            Some(OperandOperation::Exclude),
        );
        hidden.visible = false;
        let doc = boolean_doc(
            Operation::Subtract,
            vec![
                shape("base", "rectangle", 0., 0., 120., 120., None),
                hidden,
                shape(
                    "add",
                    "ellipse",
                    80.,
                    20.,
                    60.,
                    60.,
                    Some(OperandOperation::Union),
                ),
            ],
        );
        let (bytes, _, notes, affected) = export_fig_report_owned(doc, None, None).unwrap();
        assert!(notes.contains(NOTE_HIDDEN_OVERRIDE), "got {notes:?}");
        assert!(
            affected.iter().any(|entry| {
                entry.node_id == "combined"
                    && entry.property == "booleanOperandOperation"
                    && entry.note_code == NOTE_HIDDEN_OVERRIDE
            }),
            "expected hidden-override attribution, got {affected:?}"
        );
        let reopened = import_fig_native(&bytes).unwrap();
        let outer = reopened
            .nodes
            .values()
            .find(|n| n.name == "Combined Shape")
            .unwrap();
        assert_eq!(outer.boolean_operation, Some(Operation::Union));
        assert_eq!(outer.children.len(), 3);
    }

    #[test]
    fn mixed_boolean_exceeding_max_nesting_depth_fails_closed() {
        let mut doc = boolean_doc(
            Operation::Subtract,
            vec![
                shape("base", "rectangle", 0., 0., 120., 120., None),
                shape(
                    "add",
                    "ellipse",
                    40.,
                    20.,
                    60.,
                    60.,
                    Some(OperandOperation::Union),
                ),
                shape(
                    "cut",
                    "rectangle",
                    20.,
                    20.,
                    40.,
                    40.,
                    Some(OperandOperation::Subtract),
                ),
            ],
        );
        // Nest `combined` inside 62 frames so `combined` sits at depth 63 and
        // its children sit at depth 64; inserting a helper would push children to 65.
        let mut child_id = "combined".to_string();
        for i in (0..62).rev() {
            let fid = format!("f-{i}");
            let mut frame = sample_node(&fid, "frame");
            frame.width = 300.;
            frame.height = 300.;
            frame.children = vec![child_id];
            doc.nodes.insert(fid.clone(), frame);
            child_id = fid;
        }
        doc.pages[0].children = vec![child_id];
        doc.validate().unwrap();
        let err = export_fig_report_owned(doc, None, None).unwrap_err();
        let message = err.to_string();
        assert!(
            message.contains("exceeding 64 nesting levels"),
            "expected fail-closed depth error, got {message}"
        );
    }
}
