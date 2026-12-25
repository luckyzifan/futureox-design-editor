//! Keep plain group flow children synchronized with the union bounds of their
//! visible descendants before Flex, Sketch Stack, or Grid containers measure
//! and place siblings (#6752).

use super::{Flow, SizeMode};
use crate::scene::{Document, Node};

fn is_refit_plain_group(doc: &Document, node: &Node) -> bool {
    node.kind == "group"
        && node.boolean_operation.is_none()
        && node.instance.is_none()
        && !node.graphic
        && node.layout.as_ref().is_none_or(|l| l.mode == Flow::None)
        && !crate::sketch_smart_layout::has_model(doc, node)
}

fn refit_group_recursive(doc: &mut Document, id: &str, depth: usize) {
    if depth >= 64 {
        return;
    }
    let Some(node) = doc.nodes.get(id) else {
        return;
    };
    if !is_refit_plain_group(doc, node) {
        return;
    }
    let children = node.children.clone();
    if children.is_empty() {
        return;
    }
    for child_id in &children {
        refit_group_recursive(doc, child_id, depth + 1);
    }

    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut has_visible = false;
    for child_id in &children {
        let Some(c) = doc.nodes.get(child_id) else {
            continue;
        };
        if !c.visible {
            continue;
        }
        let [a, b, c_m, d, tx, ty] = c.transform.0;
        let x0 = tx + (a * c.width).min(0.) + (c_m * c.height).min(0.);
        let x1 = tx + (a * c.width).max(0.) + (c_m * c.height).max(0.);
        let y0 = ty + (b * c.width).min(0.) + (d * c.height).min(0.);
        let y1 = ty + (b * c.width).max(0.) + (d * c.height).max(0.);
        if ![x0, x1, y0, y1].iter().all(|v| v.is_finite()) {
            continue;
        }
        min_x = min_x.min(x0);
        min_y = min_y.min(y0);
        max_x = max_x.max(x1);
        max_y = max_y.max(y1);
        has_visible = true;
    }
    if !has_visible {
        return;
    }

    let (old_w, old_h, s) = {
        let g = &doc.nodes[id];
        (g.width, g.height, g.sizing_value())
    };
    let refit_x = depth > 0 || s.width == SizeMode::Fixed;
    let refit_y = depth > 0 || s.height == SizeMode::Fixed;
    let shift_x = if refit_x && min_x.abs() > 1e-9 {
        min_x
    } else {
        0.
    };
    let shift_y = if refit_y && min_y.abs() > 1e-9 {
        min_y
    } else {
        0.
    };
    let new_w = if refit_x {
        (max_x - min_x).clamp(s.min_width, s.max_width)
    } else {
        old_w
    };
    let new_h = if refit_y {
        (max_y - min_y).clamp(s.min_height, s.max_height)
    } else {
        old_h
    };
    if !new_w.is_finite() || !new_h.is_finite() {
        return;
    }

    if shift_x != 0. || shift_y != 0. {
        for child_id in &children {
            if let Some(child) = doc.nodes.get_mut(child_id) {
                child.transform.0[4] -= shift_x;
                child.transform.0[5] -= shift_y;
            }
        }
        if let Some(g) = doc.nodes.get_mut(id) {
            let [a, b, c_m, d, _, _] = g.transform.0;
            g.transform.0[4] += a * shift_x + c_m * shift_y;
            g.transform.0[5] += b * shift_x + d * shift_y;
        }
    }

    let size_changed = (new_w - old_w).abs() > 1e-9 || (new_h - old_h).abs() > 1e-9;
    if size_changed {
        if let Some(g) = doc.nodes.get_mut(id) {
            g.width = new_w;
            g.height = new_h;
        }
        // Keep group-local child constraints anchored to the refitted group box
        // so the subsequent constrain pass does not re-scale the child that drove
        // the group resize.
        for child_id in &children {
            if let Some(child) = doc.nodes.get_mut(child_id)
                && let Some(c) = child.constraints.as_mut()
                && c.frame_scoped != Some(true)
            {
                c.reference_width = Some(new_w);
                c.reference_height = Some(new_h);
            }
        }
    }
}

pub(super) fn refit_flow_groups(doc: &mut Document, ids: &[String]) {
    for id in ids {
        refit_group_recursive(doc, id, 0);
    }
}

#[cfg(test)]
mod tests {
    use super::super::resolve;
    use crate::font::Fonts;
    use crate::scene::Document;
    use serde_json::json;

    #[test]
    fn issue_6752_refits_group_in_hug_auto_layout_when_child_widens() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 42,
            "id": "doc",
            "name": "Group child resize in Hug Auto Layout",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["al"]}],
            "nodes": {
                "al": {
                    "id": "al", "kind": "frame", "width": 170., "height": 60.,
                    "layout": {"mode": "horizontal", "gap": 10., "padding": [10., 10., 10., 10.]},
                    "sizing": {"width": "hug", "height": "hug"},
                    "children": ["grp", "sib"]
                },
                "grp": {
                    "id": "grp", "kind": "group", "width": 80., "height": 40.,
                    "transform": [1., 0., 0., 1., 10., 10.],
                    "children": ["a", "b"]
                },
                "a": {
                    "id": "a", "kind": "rectangle", "width": 40., "height": 40.,
                    "transform": [1., 0., 0., 1., 0., 0.]
                },
                "b": {
                    "id": "b", "kind": "rectangle", "width": 140., "height": 40.,
                    "transform": [1., 0., 0., 1., 40., 0.]
                },
                "sib": {
                    "id": "sib", "kind": "rectangle", "width": 60., "height": 40.,
                    "transform": [1., 0., 0., 1., 100., 10.]
                }
            }
        }))
        .unwrap();
        doc.validate().unwrap();
        resolve(&mut doc, &Fonts::default()).unwrap();
        doc.validate().unwrap();

        let grp = &doc.nodes["grp"];
        let sib = &doc.nodes["sib"];
        let al = &doc.nodes["al"];
        assert!((grp.width - 180.).abs() < 1e-6, "group width: {}", grp.width);
        assert!((grp.height - 40.).abs() < 1e-6);
        assert!((al.width - 270.).abs() < 1e-6, "al width: {}", al.width);
        assert!(
            (sib.transform.0[4] - 200.).abs() < 1e-6,
            "sibling x should shift past widened group (10 + 180 + 10 = 200), got {}",
            sib.transform.0[4]
        );
    }

    #[test]
    fn issue_6752_refits_group_when_child_expands_left_into_negative_local_x() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 42,
            "id": "doc",
            "name": "Group child negative local x",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["al"]}],
            "nodes": {
                "al": {
                    "id": "al", "kind": "frame", "width": 170., "height": 60.,
                    "layout": {"mode": "horizontal", "gap": 10., "padding": [10., 10., 10., 10.]},
                    "sizing": {"width": "hug", "height": "hug"},
                    "children": ["grp", "sib"]
                },
                "grp": {
                    "id": "grp", "kind": "group", "width": 80., "height": 40.,
                    "transform": [1., 0., 0., 1., 10., 10.],
                    "children": ["child"]
                },
                "child": {
                    "id": "child", "kind": "rectangle", "width": 120., "height": 40.,
                    "transform": [1., 0., 0., 1., -40., 0.]
                },
                "sib": {
                    "id": "sib", "kind": "rectangle", "width": 60., "height": 40.,
                    "transform": [1., 0., 0., 1., 100., 10.]
                }
            }
        }))
        .unwrap();
        resolve(&mut doc, &Fonts::default()).unwrap();
        let grp = &doc.nodes["grp"];
        let child = &doc.nodes["child"];
        let sib = &doc.nodes["sib"];
        let al = &doc.nodes["al"];
        assert!((grp.width - 120.).abs() < 1e-6);
        assert!((grp.transform.0[4] - 10.).abs() < 1e-6);
        assert!((child.transform.0[4] - 0.).abs() < 1e-6);
        assert!((sib.transform.0[4] - 140.).abs() < 1e-6);
        assert!((al.width - 210.).abs() < 1e-6);
    }
}
