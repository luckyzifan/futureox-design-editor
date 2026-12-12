//! A document-pose proof over the derivation owner's already validated model.
//! This does not authorize pixel/geometry cache reuse. Render invalidation and
//! fresh affine rasterization still consume the ordinary changed document.
use crate::{
    editing::DocumentPatch,
    layout::{self, Flow, SizeMode},
    scene::{Document, Node},
};

fn has_active_bindings(n: &Node) -> bool {
    n.bindings
        .keys()
        .any(|k| crate::design_system::valid_property(k))
}
fn dependency_free(n: &Node) -> bool {
    n.component.is_none()
        && !n.component_set
        && n.component_key.is_none()
        && n.instance.is_none()
        && n.instance_origin.is_none()
        && n.boolean_operation.is_none()
        && !has_active_bindings(n)
        && n.style_refs.is_empty()
        && n.variable_modes.is_empty()
        && n.repeat.is_none()
        && n.text_path.is_none()
        && n.connector.is_none()
        && n.board.is_none()
        && n.spatial.is_none()
        && !n.auto_corners
        && n.path_offset == 0.
}
fn ordinary(doc: &Document, n: &Node) -> bool {
    dependency_free(n)
        && !crate::sketch_smart_layout::has_model(doc, n)
        && n.layout.as_ref().is_none_or(|l| l.mode == Flow::None)
        && n.sizing
            .as_ref()
            .is_none_or(|s| s.width == SizeMode::Fixed && s.height == SizeMode::Fixed)
}
/// Placement of a component, not a generated layer inside one. Child geometry
/// is already resident. A later rigid edit does not change the component id,
/// overrides, or child-local layout, and full resolution rebuilds those
/// children identically. Slots, nested layers, and definitions do not qualify.
fn top_level_instance(n: &Node) -> bool {
    n.instance
        .as_ref()
        .is_some_and(|spec| spec.slot_contents.is_empty())
        && n.instance_origin.is_none()
        && n.component.is_none()
        && !n.component_set
        && n.boolean_operation.is_none()
        && !has_active_bindings(n)
        && n.style_refs.is_empty()
        && n.variable_modes.is_empty()
        && n.repeat.is_none()
        && n.text_path.is_none()
        && n.connector.is_none()
        && n.board.is_none()
        && n.spatial.is_none()
        && !n.auto_corners
        && n.path_offset == 0.
}
/// The moved node may keep children, effects, masks and its own flow. Those do
/// not rewrite its transform when width and height stay put. Ancestors still
/// use `ordinary`: an auto-layout parent would reflow this node.
fn pose_subject(n: &Node) -> bool {
    dependency_free(n) || top_level_instance(n)
}
pub(super) fn transform_only(old: &Node, next: &Node) -> Result<bool, String> {
    if old.derived_path.is_some()
        || next.derived_path.is_some()
        || old.repeat_origin.is_some()
        || next.repeat_origin.is_some()
    {
        return Ok(false);
    }
    // These wire-skipped scalars can hide a signed-zero change. All other
    // authored values use their exact canonical JSON, including -0 and f64.
    if old.path_offset.to_bits() != next.path_offset.to_bits()
        || old.corner_radius.to_bits() != next.corner_radius.to_bits()
        || old.strokes.len() != next.strokes.len()
        || old.effects.len() != next.effects.len()
        || old
            .strokes
            .iter()
            .zip(&next.strokes)
            .any(|(a, b)| a.dash_offset.to_bits() != b.dash_offset.to_bits())
        || old
            .effects
            .iter()
            .zip(&next.effects)
            .any(|(a, b)| a.motion_angle.to_bits() != b.motion_angle.to_bits())
    {
        return Ok(false);
    }
    let mut candidate = old.clone();
    candidate.transform = next.transform;
    Ok(serde_json::to_vec(&candidate).map_err(|e| e.to_string())?
        == serde_json::to_vec(next).map_err(|e| e.to_string())?)
}
pub(super) fn eligible(doc: &Document, patch: &DocumentPatch) -> Result<bool, String> {
    // New schemas must explicitly extend this proof. Changing dimensions,
    // topology, or a dependency that full resolution would rewrite still
    // retains the authoritative resolver. An unrelated connector, text path,
    // repeat, board, mask, prototype or slot does not.
    if doc.schema_version > 38
        || !patch.fields.is_empty()
        || patch.nodes.is_empty()
        || patch.nodes.len() > 16
        || !doc.animations.is_empty()
    {
        return Ok(false);
    }
    if doc.schema_version >= 38 && doc.nodes.values().any(|n| n.auto_corners) {
        return Ok(false);
    }
    for (id, next) in &patch.nodes {
        let (Some(old), Some(next)) = (doc.nodes.get(id), next) else {
            return Ok(false);
        };
        let linear_same = old.transform.0[..4]
            .iter()
            .zip(next.transform.0)
            .all(|(a, b)| a.to_bits() == b.to_bits());
        let hug_text = old
            .sizing
            .as_ref()
            .is_some_and(|s| matches!(s.width, SizeMode::Hug) || matches!(s.height, SizeMode::Hug));
        let rigid_text_leaf = old.kind == "text"
            && old.children.is_empty()
            && (!hug_text || linear_same)
            && old.layout.as_ref().is_none_or(|l| l.mode == Flow::None)
            && old.sizing.as_ref().is_none_or(|s| {
                !matches!(s.width, SizeMode::Fill | SizeMode::Relative)
                    && !matches!(s.height, SizeMode::Fill | SizeMode::Relative)
            })
            && layout::would_resize_noop(next, next.width, next.height);
        if (old.kind == "text" && !rigid_text_leaf)
            || !pose_subject(next)
            || !transform_only(old, next)?
        {
            return Ok(false);
        }
    }
    let patched: std::collections::BTreeSet<&str> =
        patch.nodes.keys().map(String::as_str).collect();
    let parents = super::parents(doc);
    // Patched ids are not the transformed subtree. A wire outside the frame can
    // name a descendant and still has to follow the parent's world transform.
    if super::connector_targets_transformed_subtree(doc, &patched, &parents) {
        return Ok(false);
    }
    for node in doc.nodes.values() {
        // Highlighting rewrites text runs of a code block's children. A
        // transform of some other node does not.
        if node
            .board
            .as_ref()
            .is_some_and(|board| board.kind == "code-block")
            && node.children.iter().any(|id| patched.contains(id.as_str()))
        {
            return Ok(false);
        }
    }
    let candidate = |id: &str| {
        patch
            .nodes
            .get(id)
            .and_then(Option::as_ref)
            .unwrap_or(&doc.nodes[id])
    };
    for id in patch.nodes.keys() {
        for (index, id) in super::ancestors(id, &parents).into_iter().enumerate() {
            let node = candidate(&id);
            let parent = parents.get(&id).map(|p| candidate(p));
            let fixed = layout::pose_constraint_fixed(node, parent, parent.is_none());
            // Ancestors with flow would recompute this node's local transform.
            // The moved node's own flow only places its children from its size.
            let allowed = if index == 0 {
                pose_subject(node)
            } else {
                ordinary(doc, node)
            };
            if !allowed || !fixed {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        component_updates::{State, resolve_full},
        font::Fonts,
        math::Transform,
    };
    use serde_json::json;
    use std::collections::BTreeMap;
    fn fixture() -> Document {
        serde_json::from_value(json!({"schemaVersion":21,"id":"pose","name":"pose validation",
            "pages":[{"id":"p","name":"page","children":["board","master","instance"],"background":"#ffffff"}],
            "nodes":{
                "board":{"id":"board","kind":"frame","width":600,"height":400,"children":["mask","paint"]},
                "mask":{"id":"mask","kind":"rectangle","width":40,"height":30,"mask":true,"maskType":"alpha","transform":[1,0,0,1,20,30],
                    "constraints":{"horizontal":"scale","vertical":"center","referenceWidth":600,"referenceHeight":400}},
                "paint":{"id":"paint","kind":"rectangle","width":100,"height":100},
                "master":{"id":"master","kind":"frame","width":80,"height":80,"children":["child"],"component":{}},
                "child":{"id":"child","kind":"rectangle","width":20,"height":20},
                "instance":{"id":"instance","kind":"frame","width":80,"height":80,"instance":{"componentId":"master","overrides":{},"propertyValues":{}}}
            }})).unwrap()
    }
    fn patch(node: Node) -> DocumentPatch {
        DocumentPatch {
            nodes: BTreeMap::from([(node.id.clone(), Some(node))]),
            fields: BTreeMap::new(),
        }
    }
    #[test]
    fn mask_pose_matches_full_resolve_bit_for_bit_with_cold_components_and_history_returns() {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&fixture()).unwrap(), &fonts)
            .unwrap();
        let base = state.document.as_ref().unwrap().clone();
        for i in 0..32 {
            let angle = (i as f64 - 16.) / 19.;
            let (s, c) = angle.sin_cos();
            let mut next = base.nodes["mask"].clone();
            next.transform = Transform([c, s, -s, c, 20. + i as f64, 30. - i as f64 / 7.]);
            if i == 31 {
                next = base.nodes["mask"].clone();
            }
            let mut oracle = state.document.as_ref().unwrap().clone();
            oracle.nodes.insert("mask".into(), next.clone());
            resolve_full(&mut oracle, &fonts).unwrap();
            let reply: serde_json::Value = serde_json::from_str(
                &state
                    .patch_pose(
                        &serde_json::to_string(&patch(next)).unwrap(),
                        state.receipt,
                        &fonts,
                    )
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(reply["stats"]["pose"], true);
            assert_eq!(reply["stats"]["layoutRoots"], 0);
            assert_eq!(reply["nodes"], json!({}));
            assert_eq!(
                serde_json::to_vec(state.document.as_ref().unwrap()).unwrap(),
                serde_json::to_vec(&oracle).unwrap()
            );
            assert_eq!(
                state.ledger.as_ref().unwrap().bytes(),
                serde_json::to_vec(&oracle).unwrap().len()
            );
        }
        assert_eq!(
            serde_json::to_vec(state.document.as_ref().unwrap()).unwrap(),
            serde_json::to_vec(&base).unwrap()
        );
    }
    #[test]
    fn invalid_pose_and_stale_receipt_do_not_change_model_bytes_or_accounting() {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&fixture()).unwrap(), &fonts)
            .unwrap();
        let before = serde_json::to_vec(state.document.as_ref().unwrap()).unwrap();
        let receipt = state.receipt;
        let bytes = state.ledger.as_ref().unwrap().bytes();
        let mut n = state.document.as_ref().unwrap().nodes["mask"].clone();
        n.transform.0[4] = 1e12;
        assert!(
            state
                .patch_pose(&serde_json::to_string(&patch(n)).unwrap(), receipt, &fonts)
                .is_err()
        );
        assert_eq!(
            serde_json::to_vec(state.document.as_ref().unwrap()).unwrap(),
            before
        );
        assert_eq!(state.receipt, receipt);
        assert_eq!(state.ledger.as_ref().unwrap().bytes(), bytes);
        assert_eq!(
            state.patch_pose("{}", receipt - 1, &fonts).unwrap_err(),
            "DERIVED_STATE_STALE"
        );
    }
    #[test]
    fn component_reference_owner_requires_normal_resolution() {
        let mut doc = fixture();
        doc.nodes.get_mut("board").unwrap().component_key = Some("owner".into());
        let mut moved = doc.nodes["mask"].clone();
        moved.transform.0[4] += 5.;
        assert!(!eligible(&doc, &patch(moved)).unwrap());
    }
    #[test]
    fn topology_other_fields_signed_zero_constraints_and_global_edges_decline_the_proof() {
        let base = fixture();
        for case in 0..10 {
            let mut doc = base.clone();
            let mut n = doc.nodes["mask"].clone();
            n.transform.0[4] += 5.;
            match case {
                0 => n.opacity = 0.5,
                1 => n.path_offset = -0.,
                2 => n.corner_radius = -0.,
                3 => n.children.push("paint".into()),
                4 => n.constraints.as_mut().unwrap().reference_width = Some(300.),
                5 => {
                    doc.nodes.get_mut("board").unwrap().layout =
                        Some(serde_json::from_value(json!({"mode":"horizontal"})).unwrap())
                }
                6 => {
                    doc.nodes.get_mut("board").unwrap().sizing =
                        Some(serde_json::from_value(json!({"width":"hug"})).unwrap())
                }
                7 => {
                    doc.nodes.get_mut("board").unwrap().boolean_operation =
                        Some(crate::boolean::Operation::Union)
                }
                // An unrelated text path is not a dependency of this transform.
                8 => {
                    doc.nodes.get_mut("paint").unwrap().kind = "text".into();
                    doc.nodes.get_mut("paint").unwrap().text_path=Some(serde_json::from_value(json!({"network":{"vertices":[{"id":"a","x":0,"y":0},{"id":"b","x":40,"y":0}],"edges":[{"id":"e","from":"a","to":"b"}]},"offset":0})).unwrap());
                    assert!(eligible(&doc, &patch(n)).unwrap(), "unrelated text path");
                    continue;
                }
                _ => doc.schema_version = 39,
            }
            assert!(!eligible(&doc, &patch(n)).unwrap(), "case {case}");
        }
        let mut n = base.nodes["mask"].clone();
        n.transform.0[4] += 5.;
        let mut p = patch(n);
        p.fields.insert("name".into(), json!("changed"));
        assert!(!eligible(&base, &p).unwrap());
    }
    #[test]
    fn changed_font_inputs_and_declined_ledger_keep_authoritative_resolution() {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&fixture()).unwrap(), &fonts)
            .unwrap();
        let mut n = state.document.as_ref().unwrap().nodes["mask"].clone();
        n.transform.0[4] += 3.;
        let mut changed = fonts.clone();
        changed.set_glyph_origin_quantization(true);
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch_pose(
                    &serde_json::to_string(&patch(n)).unwrap(),
                    state.receipt,
                    &changed,
                )
                .unwrap(),
        )
        .unwrap();
        assert_ne!(reply["stats"]["pose"], true);
        assert!(state.font_stamp.is_none());
        state
            .full(&serde_json::to_string(&fixture()).unwrap(), &fonts)
            .unwrap();
        state.ledger = None;
        let mut n = state.document.as_ref().unwrap().nodes["mask"].clone();
        n.transform.0[4] += 3.;
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch_pose(
                    &serde_json::to_string(&patch(n)).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_ne!(reply["stats"]["pose"], true);
    }
    fn descendant_document(target: &str) -> Document {
        let mut nodes = json!({
            "board":{"id":"board","kind":"frame","width":200,"height":160,"children":["child"]},
            "child":{"id":"child","kind":"rectangle","width":40,"height":30,"transform":[1,0,0,1,24,18]},
            "wire":{"id":"wire","kind":"vector","width":80,"height":10,"transform":[1,0,0,1,0,220],
                "connector":{"from":{"point":{"x":0,"y":0},"nodeId":target,"anchor":{"x":0.5,"y":0.5}},
                    "to":{"point":{"x":120,"y":260}},"style":"straight"}}
        });
        if target == "leaf" {
            nodes["child"]["children"] = json!(["leaf"]);
            nodes["leaf"] = json!({"id":"leaf","kind":"rectangle","width":12,"height":10,"transform":[1,0,0,1,6,4]});
        }
        serde_json::from_value(
            json!({"schemaVersion":21,"id":"descendant-wire","name":"descendant endpoint",
            "pages":[{"id":"p","name":"page","children":["board","wire"],"background":"#ffffff"}],
            "nodes":nodes}),
        )
        .unwrap()
    }
    fn prove_resolved_pose(doc: Document, id: &str) {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&doc).unwrap(), &fonts)
            .unwrap();
        let mut next = state.document.as_ref().unwrap().nodes[id].clone();
        next.transform = Transform([
            0.,
            1.,
            -1.,
            0.,
            next.transform.0[4] + 15.,
            next.transform.0[5] + 4.,
        ]);
        let mut oracle = state.document.as_ref().unwrap().clone();
        oracle.nodes.insert(id.into(), next.clone());
        resolve_full(&mut oracle, &fonts).unwrap();
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch_pose(
                    &serde_json::to_string(&patch(next)).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply["stats"]["pose"], true, "{id}");
        assert_eq!(reply["nodes"], json!({}), "{id}");
        assert_eq!(
            serde_json::to_vec(state.document.as_ref().unwrap()).unwrap(),
            serde_json::to_vec(&oracle).unwrap(),
            "{id}"
        );
    }
    #[test]
    fn parent_pose_and_unrelated_edges_match_full_resolve_but_attached_connectors_decline() {
        let mut doc = fixture();
        doc.nodes.get_mut("mask").unwrap().effects=serde_json::from_value(json!([{"kind":"shadow","radius":8,"x":2,"y":3,"spread":0,"color":"#204060","opacity":0.85}])).unwrap();
        let paint = doc.nodes.get_mut("paint").unwrap();
        paint.mask = true;
        paint.mask_type = Some("shape".into());
        doc.nodes.get_mut("child").unwrap().repeat=serde_json::from_value(json!({"count":3,"translation":{"x":12,"y":0},"pivot":{"x":0,"y":0},"rotation":0,"scale":{"x":1,"y":1}})).unwrap();
        let wire:Node=serde_json::from_value(json!({"id":"wire","kind":"vector","width":40,"height":10,"connector":{"from":{"point":{"x":0,"y":0}},"to":{"point":{"x":40,"y":0}},"style":"straight"}})).unwrap();
        doc.pages[0].children.push(wire.id.clone());
        doc.nodes.insert(wire.id.clone(), wire);
        prove_resolved_pose(doc.clone(), "mask");
        prove_resolved_pose(doc.clone(), "board");
        let mut flowed = doc.clone();
        flowed.nodes.get_mut("board").unwrap().layout =
            Some(serde_json::from_value(json!({"mode":"horizontal"})).unwrap());
        prove_resolved_pose(flowed, "board");
        let mut attached = doc;
        attached
            .nodes
            .get_mut("wire")
            .unwrap()
            .connector
            .as_mut()
            .unwrap()
            .from
            .node_id = Some("mask".into());
        attached
            .nodes
            .get_mut("wire")
            .unwrap()
            .connector
            .as_mut()
            .unwrap()
            .from
            .anchor = Some(crate::math::Point::new(0.5, 0.5));
        let mut moved = attached.nodes["mask"].clone();
        moved.transform.0[4] += 5.;
        assert!(!eligible(&attached, &patch(moved)).unwrap());
    }
    /// The rejected #237 fast path checked connector endpoints against
    /// `patch.nodes.keys()` only. Rotating `board` while `wire.from` names
    /// `child` or `leaf` returned pose=true and nodes={} and left the wire.
    #[test]
    fn a_wire_aimed_at_a_descendant_follows_full_resolve_instead_of_the_pose_fast_path() {
        for target in ["board", "child", "leaf"] {
            let fonts = Fonts::new();
            let mut state = State::default();
            state
                .full(
                    &serde_json::to_string(&descendant_document(target)).unwrap(),
                    &fonts,
                )
                .unwrap();
            let mut next = state.document.as_ref().unwrap().nodes["board"].clone();
            next.transform = Transform([0., 1., -1., 0., 15., 4.]);
            let edit = patch(next.clone());
            assert!(edit.nodes.contains_key("board"), "{target}");
            assert_eq!(
                edit.nodes.contains_key(target),
                target == "board",
                "{target}"
            );
            assert_eq!(
                state.document.as_ref().unwrap().nodes["wire"]
                    .connector
                    .as_ref()
                    .unwrap()
                    .from
                    .node_id
                    .as_deref(),
                Some(target),
                "{target}"
            );
            assert!(
                !eligible(state.document.as_ref().unwrap(), &edit).unwrap(),
                "{target}"
            );
            let before = serde_json::to_vec(state.document.as_ref().unwrap()).unwrap();
            let wire_before = state.document.as_ref().unwrap().nodes["wire"].clone();
            assert!(
                state
                    .try_pose(
                        &serde_json::to_string(&edit).unwrap(),
                        state.receipt,
                        &fonts
                    )
                    .unwrap()
                    .is_none(),
                "{target}"
            );
            assert_eq!(
                serde_json::to_vec(state.document.as_ref().unwrap()).unwrap(),
                before,
                "{target}"
            );
            let mut oracle = state.document.as_ref().unwrap().clone();
            oracle.nodes.insert("board".into(), next);
            resolve_full(&mut oracle, &fonts).unwrap();
            assert_ne!(
                oracle.nodes["wire"].transform, wire_before.transform,
                "{target}"
            );
            assert_ne!(
                oracle.nodes["wire"].network, wire_before.network,
                "{target}"
            );
            let reply: serde_json::Value = serde_json::from_str(
                &state
                    .patch_pose(
                        &serde_json::to_string(&edit).unwrap(),
                        state.receipt,
                        &fonts,
                    )
                    .unwrap(),
            )
            .unwrap();
            assert_ne!(reply["stats"]["pose"], true, "{target}");
            assert!(reply["nodes"].get("wire").is_some(), "{target}");
            assert_eq!(
                serde_json::to_vec(state.document.as_ref().unwrap()).unwrap(),
                serde_json::to_vec(&oracle).unwrap(),
                "{target}"
            );
        }
    }
    fn symbol_document() -> Document {
        serde_json::from_value(json!({"schemaVersion":21,"id":"symbol","name":"top-level instance",
            "pages":[{"id":"p","name":"page","children":["board","master","icon"],"background":"#ffffff"}],
            "nodes":{
                "board":{"id":"board","kind":"frame","width":420,"height":280,"clip":true,"children":["instance","other"]},
                "master":{"id":"master","kind":"frame","width":80,"height":48,"children":["mark","nested"],"component":{"variants":{},"properties":{"show":{"name":"Show","kind":"boolean","targetKey":"mark","defaultValue":true}}}},
                "mark":{"id":"mark","kind":"rectangle","width":28,"height":16,"transform":[1,0,0,1,6,8],"fills":[{"kind":"solid","color":"#336699"}],
                    "effects":[{"kind":"shadow","radius":4,"x":2,"y":3,"spread":0,"color":"#204060","opacity":0.8}]},
                "icon":{"id":"icon","kind":"frame","width":12,"height":12,"children":["icon-shape"],"component":{}},
                "icon-shape":{"id":"icon-shape","kind":"ellipse","width":12,"height":12,"fills":[{"kind":"solid","color":"#d45500"}]},
                "nested":{"id":"nested","kind":"frame","width":12,"height":12,"transform":[1,0,0,1,40,8],"instance":{"componentId":"icon"}},
                "instance":{"id":"instance","kind":"frame","width":80,"height":48,"clip":true,"transform":[1,0,0,1,24,30],
                    "instance":{"componentId":"master","overrides":{"mark":{"fills":[{"kind":"solid","color":"#11aa55"}]}}}},
                "other":{"id":"other","kind":"frame","width":80,"height":48,"transform":[1,0,0,1,140,30],"instance":{"componentId":"master"}}
            }})).unwrap()
    }
    #[test]
    fn a_top_level_instance_pose_matches_full_resolve_and_keeps_the_other_instance() {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&symbol_document()).unwrap(), &fonts)
            .unwrap();
        let other = state.document.as_ref().unwrap().nodes["other"].clone();
        for (i, transform) in [
            Transform([1., 0., 0., 1., 51.25, -4.5]),
            Transform([0.6, 0.8, -0.8, 0.6, 36., 28.]),
            Transform([1.25, 0., 0., 0.75, 18., 22.]),
        ]
        .into_iter()
        .enumerate()
        {
            let mut next = state.document.as_ref().unwrap().nodes["instance"].clone();
            next.transform = transform;
            let edit = patch(next.clone());
            assert!(
                eligible(state.document.as_ref().unwrap(), &edit).unwrap(),
                "step {i}"
            );
            let mut oracle = state.document.as_ref().unwrap().clone();
            oracle.nodes.insert("instance".into(), next);
            resolve_full(&mut oracle, &fonts).unwrap();
            let reply: serde_json::Value = serde_json::from_str(
                &state
                    .patch_pose(
                        &serde_json::to_string(&edit).unwrap(),
                        state.receipt,
                        &fonts,
                    )
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(reply["stats"]["pose"], true, "step {i}");
            assert_eq!(reply["nodes"], json!({}), "step {i}");
            assert_eq!(
                serde_json::to_vec(state.document.as_ref().unwrap()).unwrap(),
                serde_json::to_vec(&oracle).unwrap(),
                "step {i}"
            );
            assert_eq!(
                state.document.as_ref().unwrap().nodes["other"],
                other,
                "step {i}"
            );
        }
    }
    #[test]
    fn nested_layers_slots_and_descendant_wires_do_not_take_the_instance_pose() {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&symbol_document()).unwrap(), &fonts)
            .unwrap();
        let doc = state.document.as_ref().unwrap();
        let generated = doc
            .nodes
            .values()
            .find(|n| {
                n.instance_origin
                    .as_ref()
                    .is_some_and(|o| o.owner == "instance" && o.source == "mark")
            })
            .unwrap();
        let mut moved = generated.clone();
        moved.transform.0[4] += 6.;
        assert!(!eligible(doc, &patch(moved)).unwrap(), "generated layer");
        let nested = doc
            .nodes
            .values()
            .find(|n| {
                n.instance_origin
                    .as_ref()
                    .is_some_and(|o| o.owner == "instance" && n.instance.is_some())
            })
            .unwrap()
            .id
            .clone();
        let mut moved = doc.nodes[&nested].clone();
        moved.transform.0[4] += 6.;
        assert!(!eligible(doc, &patch(moved)).unwrap(), "nested instance");
        let mut slotted = doc.clone();
        slotted
            .nodes
            .get_mut("instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .slot_contents
            .insert("body".into(), vec!["x".into()]);
        let mut moved = slotted.nodes["instance"].clone();
        moved.transform.0[4] += 6.;
        assert!(!eligible(&slotted, &patch(moved)).unwrap(), "slot");
        let mut wired = doc.clone();
        let child = wired
            .nodes
            .values()
            .find(|n| {
                n.instance_origin
                    .as_ref()
                    .is_some_and(|o| o.owner == "instance")
            })
            .unwrap()
            .id
            .clone();
        let wire:Node=serde_json::from_value(json!({"id":"wire","kind":"vector","width":40,"height":10,
            "connector":{"from":{"point":{"x":0,"y":0},"nodeId":child,"anchor":{"x":0.5,"y":0.5}},"to":{"point":{"x":40,"y":0}},"style":"straight"}})).unwrap();
        wired.pages[0].children.push(wire.id.clone());
        wired.nodes.insert(wire.id.clone(), wire);
        let mut moved = wired.nodes["instance"].clone();
        moved.transform.0[4] += 6.;
        assert!(!eligible(&wired, &patch(moved)).unwrap(), "descendant wire");
    }
    #[test]
    fn sketch_smart_layout_child_declines_pose_while_group_root_pose_remains_eligible() {
        let smart_model = serde_json::json!({
            "axis": 0, "anchor": 0, "minSize": 0.0, "maxSize": 0.0,
            "gap": 20.0, "leading": 10.0, "trailing": 10.0,
            "groupSize": 100.0, "crossExtent": 30.0,
            "baseline": [
                {"visible": true, "main": 10.0, "size": 30.0, "cross": 5.0, "crossSize": 20.0},
                {"visible": true, "main": 60.0, "size": 30.0, "cross": 5.0, "crossSize": 20.0}
            ]
        })
        .to_string();
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 4, "id": "smart-pose", "name": "smart pose",
            "pages": [{"id": "p", "name": "page", "children": ["smart"], "background": "#ffffff"}],
            "designSystem": {
                "sketchContainers": {
                    "nodeMetadata": {
                        "smart": {"bindings": {"sketchSmartLayout": smart_model}, "styleRefs": {}}
                    }
                }
            },
            "nodes": {
                "smart": {"id": "smart", "kind": "group", "width": 100, "height": 30, "children": ["a", "b"]},
                "a": {"id": "a", "kind": "rectangle", "width": 30, "height": 20, "transform": [1, 0, 0, 1, 10, 5]},
                "b": {"id": "b", "kind": "rectangle", "width": 30, "height": 20, "transform": [1, 0, 0, 1, 60, 5]}
            }
        })).unwrap();
        let mut moved_group = doc.nodes["smart"].clone();
        moved_group.transform.0[4] += 12.;
        assert!(
            eligible(&doc, &patch(moved_group)).unwrap(),
            "moving Smart Layout group itself is a valid pose"
        );
        let mut moved_child = doc.nodes["a"].clone();
        moved_child.transform.0[4] += 12.;
        assert!(
            !eligible(&doc, &patch(moved_child)).unwrap(),
            "moving child inside Smart Layout group must run reflow"
        );
    }
    #[test]
    fn rigid_hug_text_leaf_pose_matches_full_resolve_and_rejects_affine() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 21, "id": "hug-text-pose", "name": "hug text pose",
            "pages": [{"id": "p", "name": "page", "children": ["board"], "background": "#ffffff"}],
            "nodes": {
                "board": {"id": "board", "kind": "frame", "width": 400, "height": 300, "children": ["label"]},
                "label": {
                    "id": "label", "kind": "text", "text": "87,859", "width": 156, "height": 52,
                    "transform": [1, 0, 0, 1, 38.5, 13],
                    "sizing": {"width": "hug", "height": "hug"},
                    "textStyle": {"fontSize": 32, "align": "center"}
                }
            }
        })).unwrap();
        let font_bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        let mut fonts = Fonts::new();
        fonts.load(&font_bytes).unwrap();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&doc).unwrap(), &fonts)
            .unwrap();
        let base = state.document.as_ref().unwrap().clone();
        let mut moved = base.nodes["label"].clone();
        moved.transform.0[4] += 210.25;
        moved.transform.0[5] += 170.5;
        let mut oracle = base.clone();
        oracle.nodes.insert("label".into(), moved.clone());
        resolve_full(&mut oracle, &fonts).unwrap();
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch_pose(
                    &serde_json::to_string(&patch(moved.clone())).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply["stats"]["pose"], true);
        assert_eq!(reply["nodes"], json!({}));
        assert_eq!(
            serde_json::to_vec(state.document.as_ref().unwrap()).unwrap(),
            serde_json::to_vec(&oracle).unwrap()
        );
        let mut rotated = moved;
        rotated.transform = Transform([0.8, 0.6, -0.6, 0.8, 100., 80.]);
        assert!(!eligible(state.document.as_ref().unwrap(), &patch(rotated)).unwrap());
    }
}
