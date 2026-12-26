//! Sequential per-subpath boolean evaluation for flat Combined Shapes.
//!
//! Matches Sketch 2026.4.2's model where child 0 is the base geometry and each
//! subsequent visible child (`index >= 1`) applies its own `OperandOperation`
//! (`none | union | subtract | intersect | exclude`) to the accumulated result.
use crate::{
    boolean::{OperandOperation, Operation},
    curve_boolean::{admit_dense_paths, clip_bezier_paths, curves, network_with_rule},
    math::{Point, Transform},
    path::{Command, Path},
    scene::{Network, Node},
    vector_geometry::{MAX_COMMANDS, VectorGeometry},
};
use flo_curves::{Coord2, bezier::path::SimpleBezierPath};

/// Returns effective per-operand operations for visible children `[1..]` when
/// at least one visible child from index 1 onward overrides its operator.
/// Returns `None` when the group falls back to the container's single operator.
pub(crate) fn effective_operand_ops(
    parent_op: Operation,
    visible_children: &[&Node],
) -> Option<Vec<OperandOperation>> {
    if visible_children.len() < 2 {
        return None;
    }
    if !visible_children
        .iter()
        .skip(1)
        .any(|child| child.boolean_operand_operation.is_some())
    {
        return None;
    }
    let fallback = OperandOperation::from_operation(parent_op);
    Some(
        visible_children
            .iter()
            .skip(1)
            .map(|child| child.boolean_operand_operation.unwrap_or(fallback))
            .collect(),
    )
}

/// If all per-operand operators are identical clipping operations, return that
/// single `Operation` so the caller can use the single-graph fast path.
pub(crate) fn uniform_clipping_operation(operand_ops: &[OperandOperation]) -> Option<Operation> {
    let first = operand_ops.first().copied()?.to_operation()?;
    operand_ops
        .iter()
        .all(|op| op.to_operation() == Some(first))
        .then_some(first)
}

fn contour_edge_count(paths: &[SimpleBezierPath]) -> usize {
    paths.iter().map(|(_, segments)| segments.len()).sum()
}

pub(crate) fn fold_bezier_operands(
    paths: &[Vec<SimpleBezierPath>],
    even_odds: &[bool],
    operand_ops: &[OperandOperation],
    parent_op: Operation,
    output_limit: usize,
) -> Result<(Vec<SimpleBezierPath>, &'static str), String> {
    debug_assert_eq!(paths.len(), even_odds.len());
    debug_assert_eq!(paths.len(), operand_ops.len() + 1);

    let mut acc_paths = paths[0].clone();
    let mut acc_even_odd = even_odds[0];
    let mut acc_edges = contour_edge_count(&acc_paths);
    let mut clipped_any = false;
    let mut ended_in_none = false;

    let mut i = 0;
    while i < operand_ops.len() {
        let op = operand_ops[i];
        if op == OperandOperation::None {
            while i < operand_ops.len() && operand_ops[i] == OperandOperation::None {
                let next = &paths[i + 1];
                acc_edges = acc_edges.saturating_add(contour_edge_count(next));
                if acc_edges > output_limit {
                    return Err("Curve Boolean output budget exceeded".into());
                }
                acc_paths.extend(next.iter().cloned());
                i += 1;
            }
            acc_even_odd = clipped_any || parent_op != Operation::CompoundNonzero;
            ended_in_none = true;
            continue;
        }

        let Some(clip_op) = op.to_operation() else {
            i += 1;
            continue;
        };
        let mut run_paths: Vec<Vec<SimpleBezierPath>> = Vec::new();
        let mut run_rules: Vec<bool> = Vec::new();
        let mut any_empty_child = false;
        while i < operand_ops.len() && operand_ops[i] == op {
            if paths[i + 1].is_empty() {
                any_empty_child = true;
            } else {
                run_paths.push(paths[i + 1].clone());
                run_rules.push(even_odds[i + 1]);
            }
            i += 1;
        }

        match clip_op {
            Operation::Intersect => {
                if acc_paths.is_empty() || any_empty_child {
                    acc_paths.clear();
                    acc_edges = 0;
                    acc_even_odd = true;
                    clipped_any = true;
                    ended_in_none = false;
                    continue;
                }
            }
            Operation::Subtract => {
                if acc_paths.is_empty() || run_paths.is_empty() {
                    clipped_any = true;
                    ended_in_none = false;
                    continue;
                }
            }
            Operation::Union | Operation::Exclude => {
                if run_paths.is_empty() {
                    clipped_any = true;
                    ended_in_none = false;
                    continue;
                }
            }
            Operation::CompoundNonzero | Operation::CompoundEvenodd => {}
        }

        let mut batch_paths = Vec::with_capacity(run_paths.len() + 1);
        let mut batch_rules = Vec::with_capacity(run_rules.len() + 1);
        if !acc_paths.is_empty() {
            batch_paths.push(std::mem::take(&mut acc_paths));
            batch_rules.push(acc_even_odd);
        }
        batch_paths.extend(run_paths);
        batch_rules.extend(run_rules);

        acc_paths = clip_bezier_paths(&batch_paths, &batch_rules, clip_op, output_limit)?;
        acc_edges = contour_edge_count(&acc_paths);
        acc_even_odd = true;
        clipped_any = true;
        ended_in_none = false;
    }

    let fill_rule = if !clipped_any && ended_in_none && parent_op == Operation::CompoundNonzero {
        "nonzero"
    } else {
        "evenodd"
    };
    Ok((acc_paths, fill_rule))
}

pub(crate) fn combine_sequential(
    inputs: &[(Path, Transform, bool)],
    operand_ops: &[OperandOperation],
    parent_op: Operation,
) -> Result<Network, String> {
    if inputs.is_empty() || inputs.len() > 64 {
        return Err("Select 1–64 curve operands".into());
    }
    let paths = inputs
        .iter()
        .map(|(p, m, _)| curves(p, *m))
        .collect::<Result<Vec<_>, _>>()?;
    let edges: usize = paths.iter().flatten().map(|p| p.1.len()).sum();
    if edges > 8192 {
        return Err("Curve Boolean exceeds 8192 source segments; split the operation".into());
    }
    if edges == 0 {
        return Ok(network_with_rule(vec![], "evenodd"));
    }
    let even_odds: Vec<bool> = inputs.iter().map(|(_, _, evenodd)| *evenodd).collect();
    let (result, fill_rule) =
        fold_bezier_operands(&paths, &even_odds, operand_ops, parent_op, 10000)?;
    Ok(network_with_rule(result, fill_rule))
}

pub(crate) fn combine_dense_sequential(
    inputs: &[(Path, Transform, bool)],
    operand_ops: &[OperandOperation],
    parent_op: Operation,
) -> Result<VectorGeometry, String> {
    let paths = inputs
        .iter()
        .map(|(p, m, _)| curves(p, *m))
        .collect::<Result<Vec<_>, _>>()?;
    admit_dense_paths(&paths)?;
    const WORK_SCALE: f64 = 1024.;
    let scale = |p: Coord2| Coord2(p.0 * WORK_SCALE, p.1 * WORK_SCALE);
    let working: Vec<Vec<SimpleBezierPath>> = paths
        .iter()
        .map(|operand| {
            operand
                .iter()
                .map(|(start, segs)| {
                    (
                        scale(*start),
                        segs.iter()
                            .map(|(a, b, to)| (scale(*a), scale(*b), scale(*to)))
                            .collect(),
                    )
                })
                .collect()
        })
        .collect();
    let even_odds: Vec<bool> = inputs.iter().map(|(_, _, evenodd)| *evenodd).collect();
    let (result, fill_rule) =
        fold_bezier_operands(&working, &even_odds, operand_ops, parent_op, MAX_COMMANDS)?;
    let unscale = |p: Coord2| Point::new(p.0 / WORK_SCALE, p.1 / WORK_SCALE);
    let mut path = Path::default();
    for (start, segments) in result {
        if segments.is_empty() {
            continue;
        }
        path.commands.push(Command::Move(unscale(start)));
        for (a, b, p) in segments {
            path.commands
                .push(Command::Cubic(unscale(a), unscale(b), unscale(p)));
        }
        path.commands.push(Command::Close);
    }
    VectorGeometry::from_paths(&path, &path, fill_rule)
}

#[cfg(test)]
mod tests {
    use crate::{
        Engine, RenderOptions, View,
        boolean::{OperandOperation, Operation},
        curve_boolean,
        facet::sample_node,
        fidelity::RasterProfile,
        interop,
        math::Transform,
        scene::{Document, Node, Page, Paint},
    };
    use serde_json::{Value, json};
    use std::collections::BTreeMap;

    fn solid_red() -> Paint {
        serde_json::from_value(json!({
            "id": "fill-1",
            "kind": "solid",
            "color": "#ff0000"
        }))
        .unwrap()
    }

    fn shape_node(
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
        n.boolean_operand_operation = operand_op;
        n
    }

    fn make_combined_doc(
        parent_op: Operation,
        children: Vec<Node>,
        width: f64,
        height: f64,
    ) -> Document {
        let mut combined = sample_node("combined", "vector");
        combined.name = "Combined Shape".into();
        combined.width = width;
        combined.height = height;
        combined.boolean_operation = Some(parent_op);
        combined.fills = vec![solid_red()];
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
            raster_profile: None,
            id: "doc-5836".into(),
            name: "Issue 5836".into(),
            pages: vec![Page {
                id: "page-1".into(),
                name: "Page 1".into(),
                background: "#ffffff".into(),
                guides: vec![],
                variable_modes: BTreeMap::new(),
                children: vec!["combined".into()],
            }],
            nodes: nodes.into(),
            fonts: BTreeMap::new(),
            animations: vec![],
        }
    }

    fn render_rgba(doc: &Document, width: u32, height: u32) -> Vec<u8> {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        engine
            .render(&RenderOptions {
                page_id: doc.pages[0].id.clone(),
                width,
                height,
                view: View {
                    x: 0.,
                    y: 0.,
                    zoom: 1.,
                },
                transparent: true,
                grid: false,
                pixel_preview: None,
                animation: None,
                raster_profile: RasterProfile::Analytic,
                interactive_effects: false,
                checkerboard: false,
            })
            .unwrap()
    }

    fn alpha_at(rgba: &[u8], width: u32, x: u32, y: u32) -> u8 {
        rgba[((y * width + x) * 4 + 3) as usize]
    }

    #[test]
    fn boolean_flat_combined_shape_four_subpaths_union_subtract_intersect_renders_exact_pixels() {
        let doc = make_combined_doc(
            Operation::Union,
            vec![
                shape_node("base", "rectangle", 0., 0., 40., 40., None),
                shape_node(
                    "circle",
                    "ellipse",
                    20.,
                    0.,
                    40.,
                    40.,
                    Some(OperandOperation::Union),
                ),
                shape_node(
                    "hole",
                    "rectangle",
                    12.,
                    12.,
                    16.,
                    16.,
                    Some(OperandOperation::Subtract),
                ),
                shape_node(
                    "chamfer",
                    "rectangle",
                    0.,
                    0.,
                    50.,
                    32.,
                    Some(OperandOperation::Intersect),
                ),
            ],
            64.,
            48.,
        );
        doc.validate().unwrap();
        let mut resolved = doc.clone();
        curve_boolean::resolve(&mut resolved).unwrap();
        assert_eq!(resolved.nodes["combined"].children.len(), 4);

        let rgba = render_rgba(&doc, 64, 48);
        assert_eq!(alpha_at(&rgba, 64, 6, 6), 255, "base rect interior filled");
        assert_eq!(
            alpha_at(&rgba, 64, 44, 20),
            255,
            "union circle inside chamfer filled"
        );
        assert_eq!(
            alpha_at(&rgba, 64, 20, 20),
            0,
            "subtracted hole interior must be transparent"
        );
        assert_eq!(
            alpha_at(&rgba, 64, 55, 20),
            0,
            "union circle outside intersect chamfer must be clipped"
        );
        assert_eq!(
            alpha_at(&rgba, 64, 6, 36),
            0,
            "base rect below intersect chamfer must be clipped"
        );
    }

    #[test]
    fn boolean_operand_none_and_difference_preserve_exact_semantics() {
        // Disjoint None subpath: both shapes stay unclipped & filled.
        let disjoint = make_combined_doc(
            Operation::Union,
            vec![
                shape_node("left", "rectangle", 0., 0., 20., 20., None),
                shape_node(
                    "right",
                    "rectangle",
                    30.,
                    0.,
                    20.,
                    20.,
                    Some(OperandOperation::None),
                ),
            ],
            60.,
            24.,
        );
        disjoint.validate().unwrap();
        let rgba = render_rgba(&disjoint, 60, 24);
        assert_eq!(alpha_at(&rgba, 60, 10, 10), 255, "left base filled");
        assert_eq!(alpha_at(&rgba, 60, 25, 10), 0, "gap transparent");
        assert_eq!(alpha_at(&rgba, 60, 40, 10), 255, "right None subpath filled");

        // Concentric None subpath keeps separate contours (evenodd punches hole)
        // whereas Union merges them into a solid square.
        let concentric_none = make_combined_doc(
            Operation::Union,
            vec![
                shape_node("outer", "rectangle", 0., 0., 30., 30., None),
                shape_node(
                    "inner",
                    "rectangle",
                    8.,
                    8.,
                    14.,
                    14.,
                    Some(OperandOperation::None),
                ),
            ],
            32.,
            32.,
        );
        let rgba_none = render_rgba(&concentric_none, 32, 32);
        assert_eq!(alpha_at(&rgba_none, 32, 3, 3), 255);
        assert_eq!(
            alpha_at(&rgba_none, 32, 15, 15),
            0,
            "concentric None subpath must remain separate evenodd contour"
        );

        let concentric_union = make_combined_doc(
            Operation::Union,
            vec![
                shape_node("outer", "rectangle", 0., 0., 30., 30., None),
                shape_node(
                    "inner",
                    "rectangle",
                    8.,
                    8.,
                    14.,
                    14.,
                    Some(OperandOperation::Union),
                ),
            ],
            32.,
            32.,
        );
        let rgba_union = render_rgba(&concentric_union, 32, 32);
        assert_eq!(alpha_at(&rgba_union, 32, 15, 15), 255);

        // Difference (Exclude) operand XORs overlapping region.
        let diff_doc = make_combined_doc(
            Operation::Union,
            vec![
                shape_node("a", "rectangle", 0., 0., 20., 20., None),
                shape_node(
                    "b",
                    "rectangle",
                    10.,
                    0.,
                    20.,
                    20.,
                    Some(OperandOperation::Exclude),
                ),
            ],
            32.,
            24.,
        );
        let rgba_diff = render_rgba(&diff_doc, 32, 24);
        assert_eq!(alpha_at(&rgba_diff, 32, 5, 10), 255);
        assert_eq!(alpha_at(&rgba_diff, 32, 15, 10), 0);
        assert_eq!(alpha_at(&rgba_diff, 32, 25, 10), 255);
    }

    #[test]
    fn boolean_sketch_export_and_reimport_roundtrip_all_five_per_subpath_operators() {
        let doc = make_combined_doc(
            Operation::Union,
            vec![
                shape_node("base", "rectangle", 0., 0., 40., 40., None),
                shape_node(
                    "add",
                    "rectangle",
                    24.,
                    0.,
                    24.,
                    40.,
                    Some(OperandOperation::Union),
                ),
                shape_node(
                    "cut",
                    "rectangle",
                    10.,
                    10.,
                    12.,
                    12.,
                    Some(OperandOperation::Subtract),
                ),
                shape_node(
                    "clip",
                    "rectangle",
                    0.,
                    0.,
                    44.,
                    34.,
                    Some(OperandOperation::Intersect),
                ),
                shape_node(
                    "xor",
                    "rectangle",
                    30.,
                    10.,
                    10.,
                    10.,
                    Some(OperandOperation::Exclude),
                ),
                shape_node(
                    "extra",
                    "rectangle",
                    50.,
                    4.,
                    10.,
                    10.,
                    Some(OperandOperation::None),
                ),
            ],
            64.,
            48.,
        );
        doc.validate().unwrap();
        let expected_pixels = render_rgba(&doc, 64, 48);

        let exported = interop::export_sketch(&doc).unwrap();
        let files = interop::read_zip_public(&exported).unwrap();
        let page: Value = serde_json::from_slice(
            &files
                .iter()
                .find(|(name, _)| name.starts_with("pages/"))
                .unwrap()
                .1,
        )
        .unwrap();
        let layers = page["layers"][0]["layers"].as_array().unwrap();
        let codes: Vec<i64> = layers
            .iter()
            .map(|layer| layer["booleanOperation"].as_i64().unwrap())
            .collect();
        assert_eq!(
            codes,
            vec![-1, 0, 1, 2, 3, -1],
            "Sketch export must emit distinct per-child booleanOperation codes"
        );

        let reimported = interop::import_sketch_report(&exported).unwrap().document;
        reimported.validate().unwrap();
        let root_id = reimported.pages[0].children[0].clone();
        let root = &reimported.nodes[&root_id];
        assert_eq!(
            root.children.len(),
            6,
            "Re-imported Combined Shape must remain flat without synthetic wrappers"
        );
        let restored_ops: Vec<Option<OperandOperation>> = root
            .children
            .iter()
            .skip(1)
            .map(|cid| reimported.nodes[cid].boolean_operand_operation)
            .collect();
        assert_eq!(
            restored_ops,
            vec![
                Some(OperandOperation::Union),
                Some(OperandOperation::Subtract),
                Some(OperandOperation::Intersect),
                Some(OperandOperation::Exclude),
                Some(OperandOperation::None),
            ]
        );
        assert_eq!(
            render_rgba(&reimported, 64, 48),
            expected_pixels,
            "Round-tripped Sketch Combined Shape must render identical pixels"
        );

        // Editing an already-imported Sketch child's operand op must export the new code.
        let mut edited = reimported;
        let second_child = edited.nodes[&root_id].children[2].clone();
        edited.nodes.get_mut(&second_child).unwrap().boolean_operand_operation =
            Some(OperandOperation::Intersect);
        let reexported = interop::export_sketch(&edited).unwrap();
        let refiles = interop::read_zip_public(&reexported).unwrap();
        let repage: Value = serde_json::from_slice(
            &refiles
                .iter()
                .find(|(name, _)| name.starts_with("pages/"))
                .unwrap()
                .1,
        )
        .unwrap();
        let recodes: Vec<i64> = repage["layers"][0]["layers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|layer| layer["booleanOperation"].as_i64().unwrap())
            .collect();
        assert_eq!(recodes, vec![-1, 0, 2, 2, 3, -1]);
    }

    #[test]
    fn boolean_backwards_compat_validation_and_cache_isolation() {
        // Omitted booleanOperandOperation falls back to parent booleanOperation.
        let legacy = make_combined_doc(
            Operation::Subtract,
            vec![
                shape_node("outer", "rectangle", 0., 0., 30., 30., None),
                shape_node("inner", "rectangle", 8., 8., 14., 14., None),
            ],
            32.,
            32.,
        );
        let rgba_legacy = render_rgba(&legacy, 32, 32);
        assert_eq!(alpha_at(&rgba_legacy, 32, 3, 3), 255);
        assert_eq!(alpha_at(&rgba_legacy, 32, 15, 15), 0);

        // Changing child operand op on identical geometry must never hit stale cache.
        let mut overridden = legacy.clone();
        overridden.nodes.get_mut("inner").unwrap().boolean_operand_operation =
            Some(OperandOperation::Union);
        let rgba_overridden = render_rgba(&overridden, 32, 32);
        assert_eq!(alpha_at(&rgba_overridden, 32, 15, 15), 255);

        // Schema < 4 with booleanOperandOperation fails validation closed.
        let mut low_schema = overridden.clone();
        low_schema.schema_version = 3;
        assert!(low_schema.validate().is_err());

        // Invalid booleanOperandOperation enum string fails serde deserialization closed.
        let mut raw = serde_json::to_value(&overridden.nodes["inner"]).unwrap();
        raw["booleanOperandOperation"] = json!("bogusOp");
        assert!(serde_json::from_value::<Node>(raw).is_err());
    }
}

