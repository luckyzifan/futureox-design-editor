use super::*;
use serde_json::json;

#[test]
fn sliced_preparation_is_atomic_and_cannot_supersede_a_newer_model() {
    let fonts = Fonts::new();
    let json = serde_json::to_string(&fixture()).unwrap();
    let mut state = State::default();
    let old = state.start_warmup(&json, &fonts).unwrap();
    let latest = state.start_warmup(&json, &fonts).unwrap();
    state.cancel_warmup(old);
    assert!(state.advance_warmup(old, &fonts).is_err());
    for _ in 0..2 {
        assert!(state.advance_warmup(latest, &fonts).unwrap().is_none());
        assert!(state.document.is_none());
        assert_eq!(state.receipt, 0);
    }
    let answer = state.advance_warmup(latest, &fonts).unwrap().unwrap();
    let mut full = State::default();
    assert_eq!(answer, full.full(&json, &fonts).unwrap());
    assert_eq!(state.document, full.document);
    assert_eq!(state.ledger.as_ref().unwrap().bytes(), full.ledger.as_ref().unwrap().bytes());
    let pending = state.start_warmup(&json, &fonts).unwrap();
    state.full(&json, &fonts).unwrap();
    assert!(state.advance_warmup(pending, &fonts).is_err());
    let cancelled = state.start_warmup(&json, &fonts).unwrap();
    state.cancel_warmup(cancelled);
    assert!(state.advance_warmup(cancelled, &fonts).is_err());
    assert_eq!(state.receipt, 2);
}

#[test]
fn master_index_tracks_a_swapped_instance_and_matches_the_full_plan() {
    let fonts = Fonts::new();
    let mut state = State::default();
    state.full(&serde_json::to_string(&fixture()).unwrap(), &fonts).unwrap();
    for master in ["b", "a"] {
        let previous = state.document.as_ref().unwrap();
        let mut next = previous.clone();
        next.nodes.get_mut("ia").unwrap().instance.as_mut().unwrap().component_id = master.into();
        next.nodes.get_mut(&format!("{master}-child")).unwrap().width += 1.;
        let patch = DocumentPatch::between(previous, &next).unwrap();
        let indexed = plan_patch_with(previous, &patch, state.topology.as_ref()).unwrap().unwrap();
        let full = plan_patch(previous, &patch).unwrap().unwrap();
        assert_eq!(indexed.instances, full.instances);
        assert_eq!(indexed.roots, full.roots);
        assert!(indexed.instances.contains("ia"));
        state.patch(&serde_json::to_string(&patch).unwrap(), state.receipt, &fonts).unwrap();
        resolve_full(&mut next, &fonts).unwrap();
        assert_eq!(state.document.as_ref().unwrap(), &next);
        state.topology.as_ref().unwrap().assert_matches(&next);
    }
}

#[test]
fn shared_component_reply_matches_stateless_expansion_and_wire_budget() {
    let fonts = Fonts::new();
    let mut document = fixture();
    document.name = "引用 \"escaped\" 😀".to_owned();
    document.pages[0].name = "A\nB".to_owned();
    let mut resident = State::default();
    for _ in 0..2 {
        let input = serde_json::to_string(&document).unwrap();
        let expected: serde_json::Value =
            serde_json::from_str(&components::changes(&input, &fonts).unwrap()).unwrap();
        let reply: serde_json::Value =
            serde_json::from_str(&resident.full(&input, &fonts).unwrap()).unwrap();
        assert_eq!(reply["nodes"], expected["nodes"]);
        assert_eq!(reply["removed"], expected["removed"]);
        document = resident.document.clone().unwrap();
        assert_eq!(resident.ledger.as_ref().unwrap().bytes(), serde_json::to_vec(&document).unwrap().len());
    }
}
fn fixture() -> Document {
    serde_json::from_value(json!({"schemaVersion":16,"id":"d","name":"incremental components","pages":[{"id":"p","name":"p","background":"#ffffff","children":["a","b","ia","ib"]}],"nodes":{
  "a":{"id":"a","kind":"frame","width":100,"height":40,"component":{},"children":["a-child"]},
  "b":{"id":"b","kind":"frame","width":100,"height":40,"component":{},"children":["b-child"]},
  "a-child":{"id":"a-child","kind":"rectangle","width":80,"height":30,"fills":[{"kind":"solid","color":"#aabbcc"}]},
  "b-child":{"id":"b-child","kind":"rectangle","width":80,"height":30,"fills":[{"kind":"solid","color":"#ccbbaa"}]},
  "ia":{"id":"ia","kind":"frame","width":100,"height":40,"instance":{"componentId":"a"}},
  "ib":{"id":"ib","kind":"frame","width":100,"height":40,"instance":{"componentId":"b"}}}})).unwrap()
}
#[test]
fn scoped_template_updates_match_full_and_leave_unrelated_instance_intact() {
    let fonts = Fonts::new();
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&fixture()).unwrap(), &fonts)
        .unwrap();
    let before = state.document.clone().unwrap();
    let mut candidate = before.clone();
    candidate.nodes.get_mut("a-child").unwrap().fills[0].color = "#123456".into();
    let patch = DocumentPatch::between(&before, &candidate).unwrap();
    let receipt = state.receipt;
    let result: serde_json::Value = serde_json::from_str(
        &state
            .patch(&serde_json::to_string(&patch).unwrap(), receipt, &fonts)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(result["stats"]["scoped"], true);
    assert_eq!(result["stats"]["instanceRoots"], 1);
    assert_eq!(result["stats"]["layoutRoots"], 2);
    resolve_full(&mut candidate, &fonts).unwrap();
    assert_eq!(state.document.as_ref().unwrap(), &candidate);
    assert_eq!(before.nodes["ib"], candidate.nodes["ib"]);
    assert_eq!(
        state.ledger.as_ref().unwrap().bytes(),
        serde_json::to_vec(state.document.as_ref().unwrap())
            .unwrap()
            .len()
    );
    assert_eq!(
        state.patch("{}", receipt, &fonts).unwrap_err(),
        "DERIVED_STATE_STALE"
    );
}
#[test]
fn rejected_delta_is_atomic_and_font_reset_revokes_receipt() {
    let fonts = Fonts::new();
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&fixture()).unwrap(), &fonts)
        .unwrap();
    let before = state.document.clone();
    let receipt = state.receipt;
    assert!(
        state
            .patch(r#"{"nodes":{"a-child":null},"fields":{}}"#, receipt, &fonts)
            .is_err()
    );
    assert_eq!(state.document, before);
    assert_eq!(state.receipt, receipt);
    state.clear();
    assert_eq!(
        state.patch("{}", receipt, &fonts).unwrap_err(),
        "DERIVED_STATE_STALE"
    );
}
#[test]
fn root_metadata_and_topology_fall_back_to_full_semantics() {
    let fonts = Fonts::new();
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&fixture()).unwrap(), &fonts)
        .unwrap();
    let before = state.document.clone().unwrap();
    let mut after = before.clone();
    after.name = "renamed".into();
    let patch = DocumentPatch::between(&before, &after).unwrap();
    let reply: serde_json::Value = serde_json::from_str(
        &state
            .patch(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reply["stats"]["scoped"], false);
    resolve_full(&mut after, &fonts).unwrap();
    assert_eq!(state.document.as_ref(), Some(&after));
}
#[test]
fn ordinary_island_edits_do_not_encode_cold_component_documents_again() {
    let fonts = Fonts::new();
    let mut doc = fixture();
    let node = crate::facet::sample_node("ordinary", "rectangle");
    doc.pages[0].children.push(node.id.clone());
    doc.nodes.insert(node.id.clone(), node);
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&doc).unwrap(), &fonts)
        .unwrap();
    let bytes = components::byte_measurements();
    let full = crate::editing::document_size_count_calls();
    for x in [1., -0., 23.125, 1e-9] {
        let before = state.document.as_ref().unwrap();
        let mut changed = before.nodes["ordinary"].clone();
        changed.transform.0[4] = x;
        let patch = DocumentPatch {
            nodes: BTreeMap::from([("ordinary".into(), Some(changed))]),
            fields: BTreeMap::new(),
        };
        let result: serde_json::Value = serde_json::from_str(
            &state
                .patch(
                    &serde_json::to_string(&patch).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(result["stats"]["instanceRoots"], 0);
        assert_eq!(result["stats"]["scoped"], true);
        assert_eq!(
            state.ledger.as_ref().unwrap().bytes(),
            serde_json::to_vec(state.document.as_ref().unwrap())
                .unwrap()
                .len()
        );
    }
    assert_eq!(components::byte_measurements(), bytes);
    assert_eq!(crate::editing::document_size_count_calls(), full);
    let saved = state.document.clone();
    let receipt = state.receipt;
    let size = state.ledger.as_ref().unwrap().bytes();
    let mut invalid = state.document.as_ref().unwrap().nodes["ordinary"].clone();
    invalid.opacity = 2.;
    let patch = DocumentPatch {
        nodes: BTreeMap::from([("ordinary".into(), Some(invalid))]),
        fields: BTreeMap::new(),
    };
    assert!(
        state
            .patch(&serde_json::to_string(&patch).unwrap(), receipt, &fonts)
            .is_err()
    );
    assert_eq!(state.document, saved);
    assert_eq!(state.receipt, receipt);
    assert_eq!(state.ledger.as_ref().unwrap().bytes(), size);
}
#[test]
fn ordinary_reparent_resolves_both_islands_and_rejects_partial_or_cyclic_topology_atomically() {
    let fonts = Fonts::new();
    let mut doc = fixture();
    for (id, children) in [("left", vec!["moving".to_owned()]), ("right", vec![])] {
        let mut n = crate::facet::sample_node(id, "frame");
        n.children = children;
        doc.pages[0].children.push(id.into());
        doc.nodes.insert(id.into(), n);
    }
    doc.nodes.insert(
        "moving".into(),
        crate::facet::sample_node("moving", "rectangle"),
    );
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&doc).unwrap(), &fonts)
        .unwrap();
    let before = state.document.as_ref().unwrap().clone();
    let mut candidate = before.clone();
    candidate.nodes.get_mut("left").unwrap().children.clear();
    candidate
        .nodes
        .get_mut("right")
        .unwrap()
        .children
        .push("moving".into());
    candidate.nodes.get_mut("moving").unwrap().transform.0[4] = 23.125;
    let patch = DocumentPatch::between(&before, &candidate).unwrap();
    let reply: serde_json::Value = serde_json::from_str(
        &state
            .patch(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reply["stats"]["scoped"], true);
    assert_eq!(reply["stats"]["instanceRoots"], 0);
    assert_eq!(reply["stats"]["layoutRoots"], 2);
    resolve_full(&mut candidate, &fonts).unwrap();
    assert_eq!(state.document.as_ref(), Some(&candidate));
    assert_eq!(
        state.ledger.as_ref().unwrap().bytes(),
        serde_json::to_vec(&candidate).unwrap().len()
    );
    let receipt = state.receipt;
    let size = state.ledger.as_ref().unwrap().bytes();
    for children in [vec!["moving".into()], vec!["left".into()]] {
        let mut n = state.document.as_ref().unwrap().nodes["left"].clone();
        n.children = children;
        let bad = DocumentPatch {
            nodes: BTreeMap::from([("left".into(), Some(n))]),
            fields: BTreeMap::new(),
        };
        assert!(
            state
                .patch(&serde_json::to_string(&bad).unwrap(), receipt, &fonts)
                .is_err()
        );
        assert_eq!(state.document.as_ref(), Some(&candidate));
        assert_eq!(state.receipt, receipt);
        assert_eq!(state.ledger.as_ref().unwrap().bytes(), size);
    }
}
#[test]
fn scoped_validation_still_rejects_changed_node_bodies_and_invalid_derived_descendants() {
    let fonts = Fonts::new();
    let mut doc = fixture();
    let mut parent = crate::facet::sample_node("ordinary", "frame");
    parent.width = 1.;
    parent.children = vec!["sized".into()];
    let mut child = crate::facet::sample_node("sized", "rectangle");
    child.width = 20.;
    child.transform.0[4] = 2.;
    child.constraints=Some(serde_json::from_value(json!({"horizontal":"scale","vertical":"start","referenceWidth":1,"referenceHeight":parent.height})).unwrap());
    doc.pages[0].children.push(parent.id.clone());
    doc.nodes.insert(parent.id.clone(), parent);
    doc.nodes.insert(child.id.clone(), child);
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&doc).unwrap(), &fonts)
        .unwrap();
    let before = state.document.clone().unwrap();
    let receipt = state.receipt;
    let bytes = state.ledger.as_ref().unwrap().bytes();
    for kind in 0..4 {
        let id = if kind == 3 { "ordinary" } else { "sized" };
        let mut next = before.nodes[id].clone();
        match kind {
            0 => next.opacity = 2.,
            1 => next.transform.0[4] = 1e12,
            2 => next.width = 0.,
            _ => next.width = 1e7,
        }
        let patch = DocumentPatch {
            nodes: BTreeMap::from([(id.into(), Some(next))]),
            fields: BTreeMap::new(),
        };
        assert!(plan_patch(&before, &patch).unwrap().is_some());
        assert!(
            state
                .patch(&serde_json::to_string(&patch).unwrap(), receipt, &fonts)
                .is_err(),
            "case {kind}"
        );
        assert_eq!(state.document.as_ref(), Some(&before));
        assert_eq!(state.receipt, receipt);
        assert_eq!(state.ledger.as_ref().unwrap().bytes(), bytes);
    }
}
#[test]
fn connector_on_another_page_does_not_force_a_full_plan() {
    let mut doc = fixture();
    let plain = crate::facet::sample_node("plain", "rectangle");
    doc.pages[0].children.push(plain.id.clone());
    doc.nodes.insert(plain.id.clone(), plain.clone());
    let cold = crate::facet::sample_node("cold", "rectangle");
    let mut wire = crate::facet::sample_node("wire", "vector");
    wire.connector=Some(serde_json::from_value(json!({"from":{"point":{"x":0.0,"y":0.0},"nodeId":"cold"},"to":{"point":{"x":10.0,"y":0.0},"nodeId":"cold"},"style":"straight"})).unwrap());
    doc.nodes.insert(cold.id.clone(), cold);
    doc.nodes.insert(wire.id.clone(), wire);
    doc.pages.push(crate::scene::Page {
        guides: Vec::new(),
        id: "p2".into(),
        name: "assets".into(),
        children: vec!["cold".into(), "wire".into()],
        background: "#ffffff".into(),
        variable_modes: Default::default(),
    });
    let mut changed = plain;
    changed.transform.0[4] = 12.;
    let patch = DocumentPatch {
        nodes: BTreeMap::from([("plain".into(), Some(changed))]),
        fields: BTreeMap::new(),
    };
    assert!(plan_patch(&doc, &patch).unwrap().is_some());
    let mut aimed = doc.nodes["wire"].clone();
    aimed.connector.as_mut().unwrap().to.node_id = Some("plain".into());
    doc.nodes.insert("wire".into(), aimed);
    assert!(plan_patch(&doc, &patch).unwrap().is_none());
}
#[test]
fn cleared_ancestor_modes_rebuild_resolved_instance_geometry() {
    let fonts = Fonts::new();
    let source:Document=serde_json::from_value(json!({"schemaVersion":6,"id":"d","name":"ancestor modes",
   "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["main","dark"]}],
   "designSystem":{"collections":{"theme":{"name":"Theme","modes":["light","dark"],"defaultMode":"light"}},
    "variables":{"width":{"name":"Width","collection":"theme","kind":"number","values":{"light":20,"dark":80}}}},
   "nodes":{
    "main":{"id":"main","kind":"frame","width":100,"height":100,"children":["leaf"],"component":{}},
    "leaf":{"id":"leaf","kind":"rectangle","width":10,"height":10,"bindings":{"width":"width"}},
    "dark":{"id":"dark","kind":"frame","width":100,"height":100,"children":["b"],"variableModes":{"theme":"dark"}},
    "b":{"id":"b","kind":"frame","width":100,"height":100,"instance":{"componentId":"main"}}}})).unwrap();
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&source).unwrap(), &fonts)
        .unwrap();
    let before = state.document.clone().unwrap();
    let placed = |doc: &Document| {
        doc.nodes
            .values()
            .find(|n| {
                n.instance_origin
                    .as_ref()
                    .is_some_and(|o| o.owner == "b" && o.key == "leaf")
            })
            .unwrap()
            .width
    };
    assert_eq!(placed(&before), 80.);
    let mut next = before.clone();
    next.nodes.get_mut("dark").unwrap().variable_modes.clear();
    let patch = DocumentPatch::between(&before, &next).unwrap();
    assert!(plan_patch(&before, &patch).unwrap().is_none());
    let receipt = state.receipt;
    let reply: serde_json::Value = serde_json::from_str(
        &state
            .patch(&serde_json::to_string(&patch).unwrap(), receipt, &fonts)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reply["stats"]["scoped"], false);
    assert_eq!(placed(state.document.as_ref().unwrap()), 20.);
    resolve_full(&mut next, &fonts).unwrap();
    assert_eq!(state.document.as_ref().unwrap(), &next);
}
fn generated(doc: &Document, owner: &str, key: &str) -> String {
    doc.nodes
        .values()
        .find(|n| {
            n.instance_origin
                .as_ref()
                .is_some_and(|o| o.owner == owner && o.key == key)
        })
        .unwrap()
        .id
        .clone()
}
fn nested_fixture() -> Document {
    serde_json::from_value(json!({"schemaVersion":21,"id":"nested","name":"nested",
   "pages":[{"id":"p","name":"p","background":"#ffffff","children":["badge","icon","button-set","card","card-instance","solo","solo-instance"]}],
   "nodes":{
    "mark":{"id":"mark","kind":"rectangle","width":8,"height":8,"fills":[{"kind":"solid","color":"#336699"}]},
    "badge":{"id":"badge","kind":"frame","width":16,"height":12,"children":["mark"],"component":{"variants":{},"properties":{}}},
    "badge-slot":{"id":"badge-slot","kind":"frame","width":16,"height":12,"componentKey":"badgeSlot","instance":{"componentId":"badge","overrides":{},"propertyValues":{}}},
    "swatch":{"id":"swatch","kind":"rectangle","width":10,"height":10,"transform":[1,0,0,1,12,0],"fills":[{"kind":"solid","color":"#336699"}]},
    "icon":{"id":"icon","kind":"frame","width":28,"height":16,"children":["badge-slot","swatch"],"component":{"variants":{},"properties":{}}},
    "icon-slot":{"id":"icon-slot","kind":"frame","width":28,"height":16,"componentKey":"iconSlot","instance":{"componentId":"icon","overrides":{},"propertyValues":{}}},
    "button-default":{"id":"button-default","kind":"frame","width":80,"height":24,"children":["icon-slot"],"component":{"variants":{"状态":"默认"},"properties":{}}},
    "button-hover-icon":{"id":"button-hover-icon","kind":"frame","width":28,"height":16,"componentKey":"iconSlot","instance":{"componentId":"icon","overrides":{},"propertyValues":{}}},
    "button-hover":{"id":"button-hover","kind":"frame","width":80,"height":24,"children":["button-hover-icon"],"component":{"variants":{"状态":"悬停"},"properties":{}}},
    "button-set":{"id":"button-set","kind":"section","width":200,"height":40,"componentSet":true,"children":["button-default","button-hover"]},
    "action":{"id":"action","kind":"frame","width":80,"height":24,"componentKey":"action","instance":{"componentId":"button-default","overrides":{},"propertyValues":{}}},
    "card":{"id":"card","kind":"frame","width":120,"height":48,"children":["action"],"component":{"variants":{},"properties":{}}},
    "card-instance":{"id":"card-instance","kind":"frame","width":120,"height":48,"transform":[1,0,0,1,20,16],
     "instance":{"componentId":"card","overrides":{"action/iconSlot/swatch":{"fills":[{"kind":"solid","color":"#c4552a"}]}},"propertyValues":{}}},
    "solo-mark":{"id":"solo-mark","kind":"rectangle","width":12,"height":8,"fills":[{"kind":"solid","color":"#224466"}]},
    "solo":{"id":"solo","kind":"frame","width":20,"height":14,"children":["solo-mark"],"component":{"variants":{},"properties":{}}},
    "solo-instance":{"id":"solo-instance","kind":"frame","width":20,"height":14,"transform":[1,0,0,1,180,16],"instance":{"componentId":"solo","overrides":{},"propertyValues":{}}}
   }})).unwrap()
}
#[test]
fn nested_instance_drag_skips_reexpansion_without_switching_variant() {
    let fonts = Fonts::new();
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&nested_fixture()).unwrap(), &fonts)
        .unwrap();
    let base = state.document.clone().unwrap();
    let moved = generated(&base, "card-instance", "action");
    assert!(base.nodes[&moved].instance.is_some() && base.nodes[&moved].instance_origin.is_some());
    assert_eq!(
        base.nodes[&moved].instance.as_ref().unwrap().component_id,
        "button-default"
    );
    let painted = generated(&base, "card-instance", "action/iconSlot/swatch");
    assert_eq!(
        serde_json::to_value(&base.nodes[&painted].fills).unwrap()[0]["color"],
        "#c4552a"
    );
    let mut drag = base.clone();
    drag.nodes.get_mut(&moved).unwrap().transform.0[4] += 9.5;
    let transform = serde_json::to_value(drag.nodes[&moved].transform).unwrap();
    drag.nodes
        .get_mut("card-instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .entry("action".into())
        .or_default()
        .insert("transform".into(), transform);
    let fast = nested_drag::fast_derivation_count();
    let patch = DocumentPatch::between(&base, &drag).unwrap();
    let reply: serde_json::Value = serde_json::from_str(
        &state
            .patch(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        nested_drag::fast_derivation_count(),
        fast + 1,
        "nested translation must keep the materialized tree"
    );
    assert_eq!(reply["nodes"], json!({}));
    assert_eq!(reply["removed"], json!([]));
    let mut oracle = drag.clone();
    resolve_full(&mut oracle, &fonts).unwrap();
    assert_eq!(state.document.as_ref().unwrap(), &oracle);
    assert_eq!(
        state.document.as_ref().unwrap().nodes[&moved]
            .instance
            .as_ref()
            .unwrap()
            .component_id,
        "button-default"
    );
    assert_eq!(
        serde_json::to_value(&state.document.as_ref().unwrap().nodes[&painted].fills).unwrap()[0]["color"],
        "#c4552a"
    );
    let mut swapped = state.document.clone().unwrap();
    swapped
        .nodes
        .get_mut("card-instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .entry("action".into())
        .or_default()
        .insert("swapComponent".into(), json!("button-hover"));
    let fast = nested_drag::fast_derivation_count();
    let patch = DocumentPatch::between(state.document.as_ref().unwrap(), &swapped).unwrap();
    state
        .patch(
            &serde_json::to_string(&patch).unwrap(),
            state.receipt,
            &fonts,
        )
        .unwrap();
    assert_eq!(
        nested_drag::fast_derivation_count(),
        fast,
        "variant switching stays on the full resolver"
    );
    let moved = generated(state.document.as_ref().unwrap(), "card-instance", "action");
    assert_eq!(
        state.document.as_ref().unwrap().nodes[&moved]
            .instance
            .as_ref()
            .unwrap()
            .component_id,
        "button-hover"
    );
    let mut oracle = swapped;
    resolve_full(&mut oracle, &fonts).unwrap();
    assert_eq!(state.document.as_ref().unwrap(), &oracle);
}
#[test]
fn top_level_instance_layout_and_images_do_not_use_nested_translation() {
    let fonts = Fonts::new();
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&nested_fixture()).unwrap(), &fonts)
        .unwrap();
    let base = state.document.clone().unwrap();
    let mut top = base.clone();
    top.nodes.get_mut("solo-instance").unwrap().transform.0[4] += 6.;
    assert!(
        nested_drag::translation(&base, &DocumentPatch::between(&base, &top).unwrap()).is_none()
    );
    let moved = generated(&base, "card-instance", "action");
    let mut flowed = base.clone();
    flowed.nodes.get_mut("card-instance").unwrap().layout =
        Some(serde_json::from_value(json!({"mode":"horizontal"})).unwrap());
    flowed.nodes.get_mut(&moved).unwrap().transform.0[4] += 4.;
    let transform = serde_json::to_value(flowed.nodes[&moved].transform).unwrap();
    flowed
        .nodes
        .get_mut("card-instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .entry("action".into())
        .or_default()
        .insert("transform".into(), transform);
    assert!(
        nested_drag::translation(&base, &DocumentPatch::between(&base, &flowed).unwrap()).is_none()
    );
    let mut laid = base.clone();
    laid.nodes.get_mut("card-instance").unwrap().layout =
        Some(serde_json::from_value(json!({"mode":"horizontal"})).unwrap());
    let mut laid_drag = laid.clone();
    laid_drag.nodes.get_mut(&moved).unwrap().transform.0[4] += 4.;
    let transform = serde_json::to_value(laid_drag.nodes[&moved].transform).unwrap();
    laid_drag
        .nodes
        .get_mut("card-instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .entry("action".into())
        .or_default()
        .insert("transform".into(), transform);
    assert!(
        nested_drag::translation(&laid, &DocumentPatch::between(&laid, &laid_drag).unwrap())
            .is_none()
    );
    let mut imaged = base.clone();
    imaged.nodes.get_mut(&moved).unwrap().fills.push(
        serde_json::from_value(json!({"kind":"image","color":"#ffffff","image":"mem://nested"}))
            .unwrap(),
    );
    let mut drag = imaged.clone();
    drag.nodes.get_mut(&moved).unwrap().transform.0[4] += 3.;
    let transform = serde_json::to_value(drag.nodes[&moved].transform).unwrap();
    drag.nodes
        .get_mut("card-instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .entry("action".into())
        .or_default()
        .insert("transform".into(), transform);
    assert!(
        nested_drag::translation(&imaged, &DocumentPatch::between(&imaged, &drag).unwrap())
            .is_none()
    );
}
#[test]
fn page_reparent_and_styled_transform_stay_scoped_and_roll_back_atomically() {
    let fonts = Fonts::new();
    let doc:Document=serde_json::from_value(json!({"schemaVersion":16,"id":"d","name":"page reparent",
   "pages":[{"id":"p","name":"p","background":"#ffffff","children":["comp","inst","frame"]}],
   "designSystem":{"styles":{"fill-brand":{"name":"Brand","kind":"paint","value":[{"kind":"solid","color":"#225588"}]}}},
   "nodes":{
    "comp":{"id":"comp","kind":"frame","width":40,"height":40,"component":{},"children":["c-leaf"]},
    "c-leaf":{"id":"c-leaf","kind":"rectangle","width":20,"height":20,"fills":[{"kind":"solid","color":"#112233"}]},
    "inst":{"id":"inst","kind":"frame","width":40,"height":40,"instance":{"componentId":"comp"}},
    "frame":{"id":"frame","kind":"frame","width":200,"height":200,"children":["card"]},
    "card":{"id":"card","kind":"rectangle","width":60,"height":40,"styleRefs":{"fills":"fill-brand"},"fills":[{"kind":"solid","color":"#225588"}]}
   }})).unwrap();
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&doc).unwrap(), &fonts)
        .unwrap();
    let bytes_before = components::byte_measurements();
    // 1. Reparent styled card from frame out onto page root: must stay scoped!
    let before = state.document.clone().unwrap();
    let mut to_page = before.clone();
    to_page.nodes.get_mut("frame").unwrap().children.clear();
    to_page.pages[0].children.push("card".into());
    to_page.nodes.get_mut("card").unwrap().transform.0[4] = 310.;
    let patch = DocumentPatch::between(&before, &to_page).unwrap();
    let reply: serde_json::Value = serde_json::from_str(
        &state
            .patch(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reply["stats"]["scoped"], true);
    assert_eq!(reply["stats"]["instanceRoots"], 0);
    assert_eq!(
        components::byte_measurements(),
        bytes_before,
        "page reparent must not re-encode cold component document"
    );
    let mut oracle = to_page.clone();
    resolve_full(&mut oracle, &fonts).unwrap();
    assert_eq!(state.document.as_ref(), Some(&oracle));
    assert_eq!(
        state.ledger.as_ref().unwrap().bytes(),
        serde_json::to_vec(&oracle).unwrap().len()
    );
    // 2. Reparent styled card back from page into frame: must stay scoped!
    let mut to_frame = oracle.clone();
    to_frame.pages[0].children.retain(|id| id != "card");
    to_frame
        .nodes
        .get_mut("frame")
        .unwrap()
        .children
        .push("card".into());
    to_frame.nodes.get_mut("card").unwrap().transform.0[4] = 12.5;
    let patch = DocumentPatch::between(&oracle, &to_frame).unwrap();
    let reply: serde_json::Value = serde_json::from_str(
        &state
            .patch(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reply["stats"]["scoped"], true);
    let mut oracle2 = to_frame.clone();
    resolve_full(&mut oracle2, &fonts).unwrap();
    assert_eq!(state.document.as_ref(), Some(&oracle2));
    assert_eq!(
        state.ledger.as_ref().unwrap().bytes(),
        serde_json::to_vec(&oracle2).unwrap().len()
    );
    // 3. Invalid partial page reparent (duplicate child on both page and frame) rolls back pages and nodes atomically!
    let saved = state.document.clone();
    let receipt = state.receipt;
    let size = state.ledger.as_ref().unwrap().bytes();
    let mut invalid = oracle2.clone();
    invalid.pages[0].children.push("card".into());
    let bad = DocumentPatch::between(&oracle2, &invalid).unwrap();
    assert!(
        state
            .patch(&serde_json::to_string(&bad).unwrap(), receipt, &fonts)
            .is_err()
    );
    assert_eq!(state.document, saved);
    assert_eq!(state.receipt, receipt);
    assert_eq!(state.ledger.as_ref().unwrap().bytes(), size);
    // 4. Editing a styled property on `card` (not transform/children-only) still uses full resolution!
    let mut restyled = oracle2.clone();
    restyled.nodes.get_mut("card").unwrap().fills[0].color = "#ff0000".into();
    let patch = DocumentPatch::between(&oracle2, &restyled).unwrap();
    assert!(plan_patch(&oracle2, &patch).unwrap().is_none());
    let reply: serde_json::Value = serde_json::from_str(
        &state
            .patch(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reply["stats"]["scoped"], false);
    let mut oracle3 = restyled.clone();
    resolve_full(&mut oracle3, &fonts).unwrap();
    assert_eq!(state.document.as_ref(), Some(&oracle3));
    assert_eq!(
        state.document.as_ref().unwrap().nodes["card"].fills[0].color,
        "#225588"
    );
}
#[test]
fn static_ancestor_style_ref_and_binding_stay_scoped_and_match_full() {
    let fonts = Fonts::new();
    let doc: Document = serde_json::from_value(json!({
   "schemaVersion": 26,
   "id": "d",
   "name": "static-ancestor-refs",
   "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["master", "panel"]}],
   "designSystem": {
    "styles": {
     "s-fill": {"name": "Fill", "kind": "paint", "value": [{"kind": "solid", "color": "#112233"}]}
    },
    "collections": {"c1": {"name": "Theme", "modes": ["light"], "defaultMode": "light"}},
    "variables": {"v-bg": {"name": "bg", "collection": "c1", "kind": "color", "values": {"light": "#eeeeee"}}},
    "activeModes": {"c1": "light"}
   },
   "nodes": {
    "master": {"id": "master", "kind": "frame", "width": 40, "height": 40, "component": {}, "children": ["compound"]},
    "compound": {"id": "compound", "kind": "vector", "width": 20, "height": 20, "booleanOperation": "compoundEvenodd", "styleRefs": {"fills": "s-fill"}, "children": ["leaf"]},
    "leaf": {"id": "leaf", "kind": "rectangle", "width": 16, "height": 16},
    "panel": {"id": "panel", "kind": "frame", "width": 200, "height": 200, "fills": [{"kind": "solid", "color": "#ffffff"}], "bindings": {"fills.0.color": "v-bg"}, "children": ["rect"]},
    "rect": {"id": "rect", "kind": "rectangle", "width": 50, "height": 50}
   }
  })).unwrap();
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&doc).unwrap(), &fonts)
        .unwrap();
    // Rotate child inside compound boolean with styleRefs inside component master (0 instances)
    let base = state.document.clone().unwrap();
    let mut rot_leaf = base.clone();
    rot_leaf.nodes.get_mut("leaf").unwrap().transform =
        crate::math::Transform([0.8, 0.6, -0.6, 0.8, 2., 3.]);
    let patch = DocumentPatch::between(&base, &rot_leaf).unwrap();
    let reply: serde_json::Value = serde_json::from_str(
        &state
            .patch(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reply["stats"]["scoped"], true);
    assert_eq!(reply["stats"]["instanceRoots"], 0);
    let mut oracle = rot_leaf.clone();
    resolve_full(&mut oracle, &fonts).unwrap();
    assert_eq!(state.document.as_ref().unwrap(), &oracle);
    // Rotate child inside frame with color binding
    let base2 = state.document.clone().unwrap();
    let mut rot_rect = base2.clone();
    rot_rect.nodes.get_mut("rect").unwrap().transform =
        crate::math::Transform([0.6, 0.8, -0.8, 0.6, 10., 12.]);
    let patch2 = DocumentPatch::between(&base2, &rot_rect).unwrap();
    let reply2: serde_json::Value = serde_json::from_str(
        &state
            .patch(
                &serde_json::to_string(&patch2).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reply2["stats"]["scoped"], true);
    let mut oracle2 = rot_rect.clone();
    resolve_full(&mut oracle2, &fonts).unwrap();
    assert_eq!(state.document.as_ref().unwrap(), &oracle2);
}

#[test]
fn incremental_topology_index_tracks_reparent_reorder_pose_and_rollback() {
    let fonts = Fonts::new();
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "topo",
        "name": "topology index",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["a", "b", "c", "wire"]}],
        "nodes": {
            "a": {"id": "a", "kind": "frame", "width": 200, "height": 200, "children": ["child1", "child2"]},
            "b": {"id": "b", "kind": "frame", "width": 200, "height": 200, "children": ["target"]},
            "c": {"id": "c", "kind": "frame", "width": 200, "height": 200, "children": []},
            "child1": {"id": "child1", "kind": "rectangle", "width": 30, "height": 20},
            "child2": {"id": "child2", "kind": "rectangle", "width": 30, "height": 20},
            "target": {"id": "target", "kind": "rectangle", "width": 30, "height": 20},
            "wire": {"id": "wire", "kind": "vector", "width": 10, "height": 10,
                "connector": {"from": {"point": {"x": 0, "y": 0}, "nodeId": "target", "anchor": {"x": 0.5, "y": 0.5}}, "to": {"point": {"x": 120, "y": 40}}, "style": "straight"}}
        }
    }))
    .unwrap();
    let mut state = State::default();
    state
        .full(&serde_json::to_string(&doc).unwrap(), &fonts)
        .unwrap();
    state
        .topology
        .as_ref()
        .unwrap()
        .assert_matches(state.document.as_ref().unwrap());

    // 1. Pose on child1 (unrelated to wire->target) takes pose fast path.
    let base = state.document.clone().unwrap();
    let mut moved = base.clone();
    moved.nodes.get_mut("child1").unwrap().transform.0[4] += 12.;
    let patch = DocumentPatch::between(&base, &moved).unwrap();
    let reply: serde_json::Value = serde_json::from_str(
        &state
            .patch_pose(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reply["stats"]["pose"], true);

    // 2. Pure child reorder inside `a` keeps topology exact.
    let base = state.document.clone().unwrap();
    let mut reordered = base.clone();
    reordered.nodes.get_mut("a").unwrap().children.reverse();
    let patch = DocumentPatch::between(&base, &reordered).unwrap();
    state
        .patch(
            &serde_json::to_string(&patch).unwrap(),
            state.receipt,
            &fonts,
        )
        .unwrap();

    // 3. Scoped reparent moves `child1` from `a` to `c` (two affected parents, neither wired).
    let base = state.document.clone().unwrap();
    let mut reparented = base.clone();
    reparented
        .nodes
        .get_mut("a")
        .unwrap()
        .children
        .retain(|id| id != "child1");
    reparented
        .nodes
        .get_mut("c")
        .unwrap()
        .children
        .push("child1".into());
    let patch = DocumentPatch::between(&base, &reparented).unwrap();
    let reply: serde_json::Value = serde_json::from_str(
        &state
            .patch(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reply["stats"]["scoped"], true);
    assert_eq!(
        state.topology.as_ref().unwrap().parent_of("child1"),
        Some("c")
    );

    // 4. Moving `b` moves descendant `target` (wired to `wire`) so pose must decline.
    let base = state.document.clone().unwrap();
    let mut moved_b = base.clone();
    moved_b.nodes.get_mut("b").unwrap().transform.0[4] += 5.;
    let patch = DocumentPatch::between(&base, &moved_b).unwrap();
    assert!(
        state
            .try_pose(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts
            )
            .unwrap()
            .is_none()
    );

    // 5. Invalid scoped edit (duplicate child) fails atomically and preserves topology.
    let base = state.document.clone().unwrap();
    let mut invalid = base.clone();
    invalid
        .nodes
        .get_mut("a")
        .unwrap()
        .children
        .push("child1".into());
    let patch = DocumentPatch::between(&base, &invalid).unwrap();
    assert!(
        state
            .patch(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts
            )
            .is_err()
    );
    assert_eq!(
        state.topology.as_ref().unwrap().parent_of("child1"),
        Some("c")
    );
    state
        .topology
        .as_ref()
        .unwrap()
        .assert_matches(state.document.as_ref().unwrap());
}
