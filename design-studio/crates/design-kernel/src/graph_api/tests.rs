use super::*;
use crate::facet::sample_node;

#[test]
fn closed_subtree_removal_checks_projection_history_liveness_and_scope() {
    let mut doc: Document = serde_json::from_str(&document_json()).unwrap();
    doc.design_system = Some(serde_json::from_value(serde_json::json!({
        "sketchContainers": {
            "nodeMetadata": {"other":{"kept":true}, "leaf":{"remove":true}},
            "textSourceLayouts": {"branch":{"remove":true}}
        }
    })).unwrap());
    doc.nodes.get_mut("f1").unwrap().children = vec!["branch".into(), "other".into()];
    let mut group = sample_node("branch", "group");
    group.children = vec!["leaf".into()];
    doc.nodes.insert("branch".into(), group);
    doc.nodes.insert("leaf".into(), sample_node("leaf", "ellipse"));
    doc.nodes.insert("other".into(), sample_node("other", "rectangle"));
    let mut g = GraphApi::new(&serde_json::to_string(&doc).unwrap()).unwrap();
    let before = g.document_json();
    let handle = g.node_handle("leaf");
    let other = g.store.arc_ptr("other");
    let scope = EditScope::default();
    let list = r#"["branch","leaf"]"#;
    for invalid in [r#"["branch"]"#, r#"["other","branch"]"#, r#"["leaf","leaf"]"#, "[]", "{"] {
        assert!(g.remove_subtree_scoped("f1", 0, invalid, scope).is_err());
    }
    assert!(g.remove_subtree_scoped("f1", 1, list, scope).is_err());
    g.set_document_readonly(true);
    assert!(matches!(g.remove_subtree_scoped("f1", 0, list, scope), Err(Error::ReadOnly)));
    g.set_document_readonly(false);
    assert_eq!(g.undo_depth(), 0);
    assert_eq!(g.document_json(), before);
    g.remove_subtree_scoped("f1", 0, list, scope).unwrap();
    assert!(!g.node_exists(handle));
    assert_eq!(g.store.arc_ptr("other"), other);
    let metadata = &g.base.design_system.as_ref().unwrap().sketch_containers;
    assert_eq!(metadata["nodeMetadata"], serde_json::json!({"other":{"kept":true}}));
    assert_eq!(metadata["textSourceLayouts"], serde_json::json!({}));
    let after = g.document_json();
    assert!(g.undo().unwrap());
    assert_eq!(g.document_json(), before);
    assert!(g.redo().unwrap());
    assert_eq!(g.document_json(), after);
    g.remove_subtree_scoped("p1", 0, r#"["f1","other"]"#, scope).unwrap();
    assert!(g.base.pages[0].children.is_empty());
    assert!(g.store.get("p1").unwrap().children.is_empty());
    assert!(g.undo().unwrap());
    assert_eq!(g.document_json(), after);
}

#[test]
fn page_leaf_delete_stages_metadata_and_store_before_commit() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let original = api.document_json();
    let frame = api.store.arc_ptr("f1");
    let scope = EditScope { source: EditSource::User, ..Default::default() };
    let json = serde_json::to_string(&sample_node("remove-me", "rectangle")).unwrap();
    api.append_page_leaf_scoped("p1", 1, &json, scope).unwrap();
    let appended = api.document_json();
    let handle = api.node_handle("remove-me");
    let revision = api.revision;
    for (page, index, id) in [("p1", 0, "remove-me"), ("p1", 1, "f1"), ("p2", 1, "remove-me")] {
        assert!(api.remove_page_leaf_scoped(page, index, id, scope).is_err());
    }
    api.set_document_readonly(true);
    assert!(matches!(api.remove_page_leaf_scoped("p1", 1, "remove-me", scope), Err(Error::ReadOnly)));
    api.set_document_readonly(false);
    assert_eq!(api.revision, revision);
    assert_eq!(api.undo_depth(), 1);
    assert_eq!(api.document_json(), appended);
    assert!(api.node_exists(handle));
    api.remove_page_leaf_scoped("p1", 1, "remove-me", scope).unwrap();
    assert!(!api.node_exists(handle));
    assert_eq!(api.document_json(), original);
    assert_eq!(api.store.arc_ptr("f1"), frame);
    assert!(api.undo().unwrap());
    assert_eq!(api.document_json(), appended);
    assert!(!api.node_exists(handle));
    assert!(api.derived.get().is_none());
    let fresh = api.node_handle("remove-me");
    let sibling = api.node_handle("f1");
    assert!(api.node_exists(fresh));
    assert!(api.redo().unwrap());
    assert!(!api.node_exists(fresh));
    assert!(api.node_exists(sibling));
    assert!(api.derived.get().is_none());
    assert_eq!(api.document_json(), original);
}

// Graph projections include explicit defaults. A compact replacement must
// recover the exact input bytes, including signed zero, after a graph read.
// Check both projections so extra, missing or reordered graph fields also fail.
fn checked_compact_snapshot(api: &GraphApi) -> String {
    let graph = api.document_json();
    let decoded: Document = serde_json::from_str(&graph).unwrap();
    assert_eq!(
        graph,
        crate::scene::wire_defaults::graph_json(&decoded).unwrap()
    );
    let raw: serde_json::Value = serde_json::from_str(&graph).unwrap();
    for (id, node) in &decoded.nodes {
        let entry = &raw["nodes"][id];
        assert_eq!(entry["visible"], node.visible);
        assert_eq!(
            entry["transform"],
            serde_json::to_value(node.transform).unwrap()
        );
        assert_eq!(
            entry["children"],
            serde_json::to_value(&node.children).unwrap()
        );
        for (index, paint) in node.fills.iter().enumerate() {
            assert_eq!(entry["fills"][index]["opacity"], paint.opacity);
        }
    }
    serde_json::to_string(&decoded).unwrap()
}

pub(super) fn document_json() -> String {
    let mut doc = Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 1,
        color_management: None,
        raster_profile: None,
        id: "d1".into(),
        name: "Doc".into(),
        pages: vec![crate::scene::Page {
            guides: vec![],
            id: "p1".into(),
            name: "Page 1".into(),
            children: vec!["f1".into()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        }],
        nodes: Default::default(),
        fonts: Default::default(),
        animations: Vec::new(),
    };
    let mut page = sample_node("p1", "page");
    page.children = vec!["f1".into()];
    doc.nodes.insert("p1".into(), page);
    doc.nodes.insert("f1".into(), sample_node("f1", "frame"));
    serde_json::to_string(&doc).unwrap()
}

#[test]
fn page_leaf_append_matches_replacement_and_preserves_the_journal() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let original = api.document_json();
    let frame = api.store.arc_ptr("f1");
    let leaf = sample_node("ink", "vector");
    let mut expected: Document = serde_json::from_str(&original).unwrap();
    expected.pages[0].children.push(leaf.id.clone());
    expected
        .nodes
        .get_mut("p1")
        .unwrap()
        .children
        .push(leaf.id.clone());
    expected.nodes.insert(leaf.id.clone(), leaf.clone());
    let json = serde_json::to_string(&leaf).unwrap();
    let scope = EditScope {
        source: EditSource::Ai,
        ..Default::default()
    };
    api.append_page_leaf_scoped("p1", 1, &json, scope).unwrap();
    let committed = api.document_json();
    assert_eq!(
        checked_compact_snapshot(&api),
        serde_json::to_string(&expected).unwrap()
    );
    assert_eq!(api.store.arc_ptr("f1"), frame);
    assert_eq!(api.last_commit_scope().unwrap().source, EditSource::Ai);
    assert_eq!(api.undo_depth(), 1);
    assert!(api.append_page_leaf_scoped("p1", 2, &json, scope).is_err());
    assert_eq!(api.document_json(), committed);
    assert!(api.undo().unwrap());
    assert_eq!(api.document_json(), original);
    let revision = api.revision;
    assert!(api.append_page_leaf_scoped("p1", 0, &json, scope).is_err());
    assert!(api.append_page_leaf_scoped("p1", 1, "{", scope).is_err());
    assert!(api.append_page_leaf_scoped("f1", 1, &json, scope).is_err());
    api.set_document_readonly(true);
    assert!(matches!(
        api.append_page_leaf_scoped("p1", 1, &json, scope),
        Err(Error::ReadOnly)
    ));
    api.set_document_readonly(false);
    assert_eq!(api.revision, revision);
    assert_eq!(api.document_json(), original);
    assert!(api.redo().unwrap());
    assert_eq!(api.document_json(), committed);
}

#[test]
fn handle_lifecycle_and_reads() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let page = api.node_handle("p1");
    let frame = api.node_handle("f1");
    assert!(api.node_exists(frame));
    assert!(!api.node_exists(999));
    assert_eq!(api.node_kind(frame).unwrap(), "frame");
    assert_eq!(api.node_children(page).unwrap(), vec![frame]);
    assert_eq!(api.node_parent(frame).unwrap(), page);
    assert_eq!(api.find_containing_page(frame).unwrap(), page);
    assert_eq!(api.node_handle("ghost"), INVALID);
}

#[test]
fn pose_history_shares_metadata_and_allocates_only_requested_handles() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let original = api.document_json();
    assert!(api.nodes.is_empty());
    let frame = api.node_handle("f1");
    api.set_transform(frame, [0., 1., -1., 0., 3., 5.]).unwrap();
    assert_eq!(api.nodes.len(), 1);
    assert!(Arc::ptr_eq(&api.base, &api.undo.last().unwrap().base));
    assert!(api.undo().unwrap());
    assert_eq!(api.document_json(), original);
    assert!(api.redo().unwrap());
    assert_eq!(api.node_handle("f1"), frame);

    // The second removal has no parent. The first staged removal must
    // leave neither a history entry nor a retired handle on failure.
    let revision = api.revision();
    assert!(matches!(
        api.apply_ops_json(r#"[{"type":"removeNode","id":"f1"},{"type":"removeNode","id":"p1"}]"#),
        Err(Error::Op(OpError::UnknownParent(_)))
    ));
    assert_eq!(api.revision(), revision);
    assert_eq!(api.undo_depth(), 1);
    assert!(api.node_exists(frame));
    api.apply_ops_json(r#"[{"type":"removeNode","id":"f1"}]"#)
        .unwrap();
    assert!(!api.node_exists(frame));
    assert!(api.undo().unwrap());
    let restored = api.node_handle("f1");
    assert_ne!(restored, frame);
    assert!(api.redo().unwrap());
    assert!(!api.node_exists(restored));
}

#[test]
fn edits_go_through_ops_and_undo() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let frame = api.node_handle("f1");
    api.set_name(frame, "Hero").unwrap();
    api.set_opacity(frame, 0.5).unwrap();
    assert_eq!(api.node_name(frame).unwrap(), "Hero");
    assert_eq!(api.undo_depth(), 2);
    api.undo().unwrap();
    assert_eq!(api.node_opacity(frame).unwrap(), 1.);
    api.undo().unwrap();
    assert_eq!(api.node_name(frame).unwrap(), "");
}

#[test]
fn scale_transform_updates_extent_and_matrix() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let frame = api.node_handle("f1");
    api.set_transform(frame, [1., 0., 0., 1., 10., 20.])
        .unwrap();
    api.apply_scale_transform(frame, 2.).unwrap();
    let node = api.store.get("f1").unwrap();
    assert_eq!(
        (node.width, node.height),
        (100., 60.),
        "Scale must not multiply geometry and matrix twice"
    );
    assert_eq!(node.transform.0, [2., 0., 0., 2., 20., 40.]);
}

#[test]
fn facet_flow_round_trips() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let frame = api.node_handle("f1");
    api.apply_facet_json(
        frame,
        "stack",
        r#"{"kind":"stack","horizontal":true,"grid":false,"gap":8,"padding":[4,4,4,4]}"#,
    )
    .unwrap();
    let kinds = api.facet_kinds(frame).unwrap();
    assert!(kinds.contains(&"stack".to_string()));
    let json = api.facet_json(frame, "stack").unwrap().unwrap();
    assert!(json.contains("\"horizontal\":true"));
}

#[test]
fn rejected_facet_batch_preserves_document_revision_and_redo() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let handle = api.node_handle("f1");
    api.set_name(handle, "First").unwrap();
    api.set_name(handle, "Second").unwrap();
    api.undo().unwrap();
    let before = api.document_json();
    let revision = api.revision();
    let history = (api.undo_depth(), api.redo_depth());
    let batch = r#"[
            {"type":"setName","id":"f1","name":"Must not commit"},
            {"type":"applyFacet","id":"f1","kind":"effects","facet":{"kind":"effects","count":2}}
        ]"#;
    assert!(
        api.apply_ops_json(batch)
            .unwrap_err()
            .to_string()
            .contains("read-only")
    );
    assert_eq!(api.document_json(), before);
    assert_eq!(api.revision(), revision);
    assert_eq!((api.undo_depth(), api.redo_depth()), history);
    assert_eq!(api.node_name(handle).unwrap(), "First");
    api.redo().unwrap();
    assert_eq!(api.node_name(handle).unwrap(), "Second");
}

#[test]
fn facet_capabilities_distinguish_optional_values_and_read_only_summaries() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let handle = api.node_handle("f1");
    let capabilities: serde_json::Value =
        serde_json::from_str(&api.facet_capabilities_json(handle).unwrap()).unwrap();
    let capabilities = capabilities.as_array().unwrap();
    assert!(
        capabilities
            .iter()
            .any(|c| c["kind"] == "effects" && c["access"] == "readOnly")
    );
    assert!(
        capabilities
            .iter()
            .any(|c| c["kind"] == "stack" && c["access"] == "readWrite" && c["present"] == false)
    );
    assert_eq!(api.facet_json(handle, "text").unwrap(), None);
}

#[test]
fn binary_round_trip_through_api() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let frame = api.node_handle("f1");
    api.set_name(frame, "Persisted").unwrap();
    let bytes = api.export_binary();
    api.import_binary(&bytes).unwrap();
    let frame = api.node_handle("f1");
    assert_eq!(api.node_name(frame).unwrap(), "Persisted");
}

#[test]
fn content_update_keeps_handles_parent_and_admits_partial_payloads() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let page = api.node_handle("p1");
    let frame = api.node_handle("f1");
    let parent = api.store.arc_ptr("p1").unwrap();
    let before = api.document_json();
    let submitted = r##"{"ops":[{"type":"updateNodeContent","id":"f1","node":{
            "id":"f1","kind":"frame","width":100,"height":60,"children":[],
            "name":"Filled","opacity":0.25,"fontSize":12.5,"text":"你好",
            "network":null,"futureNodeData":{"keep":null,"n":1.25},
            "fills":[{"id":"paint","kind":"solid","color":"#123456"}]
        }}],"source":"plugin"}"##;
    api.apply_ops_json(submitted).unwrap();
    assert_eq!(
        api.node_handle("f1"),
        frame,
        "content replacement keeps the handle"
    );
    assert_eq!(api.node_parent(frame).unwrap(), page);
    assert_eq!(api.node_children(page).unwrap(), vec![frame]);
    assert_eq!(
        api.store.arc_ptr("p1").unwrap(),
        parent,
        "parent children allocation stays shared"
    );
    assert!(api.store.shares_node_ids(&api.undo.last().unwrap().store));
    assert_eq!(api.undo_depth(), 1);
    assert_eq!(api.last_commit_scope().unwrap().source, EditSource::Plugin);
    let document: serde_json::Value = serde_json::from_str(&api.document_json()).unwrap();
    let node = &document["nodes"]["f1"];
    assert_eq!(node["name"], "Filled");
    assert_eq!(node["opacity"], 0.25);
    assert_eq!(node["fontSize"], 12.5);
    assert_eq!(node["text"], "你好");
    assert_eq!(node["fills"][0]["color"], "#123456");
    assert_eq!(
        node["fills"][0]["opacity"], 1.0,
        "typed admission fills paint defaults"
    );
    assert_eq!(node["visible"], true, "typed admission fills node defaults");
    assert!(
        node.get("network").is_none_or(serde_json::Value::is_null),
        "explicit null does not invent a network"
    );
    assert!(
        node.get("futureNodeData").is_none(),
        "unknown node extensions are not a second document model"
    );
    assert_eq!(
        document["nodes"]["p1"]["children"],
        serde_json::json!(["f1"])
    );
    api.undo().unwrap();
    assert_eq!(api.document_json(), before);
    assert_eq!(api.node_handle("f1"), frame);
    api.redo().unwrap();
    assert_eq!(api.node_handle("f1"), frame);
    assert_eq!(api.node_name(frame).unwrap(), "Filled");

    let revision = api.revision();
    let depth = api.undo_depth();
    let current = api.document_json();
    let structure = r#"[{"type":"setName","id":"f1","name":"must-not-stick"},{"type":"updateNodeContent","id":"f1","node":{"id":"f1","kind":"frame","width":10,"height":10,"children":["other"],"name":"no"}}]"#;
    let error = api.apply_ops_json(structure).unwrap_err();
    assert!(error.to_string().contains("children"), "{error}");
    assert_eq!(api.document_json(), current);
    assert_eq!(api.revision(), revision);
    assert_eq!(api.undo_depth(), depth);
    assert_eq!(api.node_name(frame).unwrap(), "Filled");
    let identity = r#"[{"type":"updateNodeContent","id":"f1","node":{"id":"other","kind":"frame","width":1,"height":1,"children":[]}}]"#;
    assert!(
        api.apply_ops_json(identity)
            .unwrap_err()
            .to_string()
            .contains("id")
    );
    let missing = r#"[{"type":"updateNodeContent","id":"ghost","node":{"id":"ghost","kind":"frame","width":1,"height":1,"children":[]}}]"#;
    assert!(
        api.apply_ops_json(missing)
            .unwrap_err()
            .to_string()
            .contains("ghost")
    );
    assert_eq!(api.document_json(), current);
    assert_eq!(api.node_handle("f1"), frame);
    assert!(api.undo().unwrap());
    assert_eq!(api.document_json(), before);
}

#[test]
fn ops_frame_round_trip_with_lz4() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let ops = r#"[{"type":"setName","id":"f1","name":"Net"}]"#;
    let frame_bytes = api.ops_frame(ops, 12, true).unwrap();
    let (revision, decoded) = api.decode_ops_frame(&frame_bytes, true).unwrap();
    assert_eq!(revision, 12);
    assert!(decoded.contains("Net"));
    api.apply_ops_json(&decoded).unwrap();
    let frame = api.node_handle("f1");
    assert_eq!(api.node_name(frame).unwrap(), "Net");
}

#[test]
fn tiles_for_rect_allocates_viewport_tiles() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let handles = api.tiles_for_rect(0, 100, 100, 300, 300, 0);
    // A 512 grid covers the 100..400 span with four tiles.
    assert_eq!(handles.len(), 4);
    let first = handles[0];
    let viewport = api.tile_viewport(first).unwrap();
    assert_eq!((viewport.x, viewport.y), (0, 0));
    let last = *handles.last().unwrap();
    let viewport = api.tile_viewport(last).unwrap();
    assert_eq!((viewport.x, viewport.y), (512, 512));
}

#[test]
fn stale_handle_is_rejected() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let stale = api.node_handle("f1");
    let raw = stale;
    api.tile_release(raw); // wrong arena; no-op
    let _ = api.node_name(raw);
    assert!(matches!(
        api.node_name(4242),
        Err(Error::UnknownHandle(4242))
    ));
}

#[test]
fn transforms_keep_handles_and_same_size_structural_edits_retire_them() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let initial = api.document_json();
    let page = api.node_handle("p1");
    let frame = api.node_handle("f1");
    api.set_transform(frame, [0.0, 1.0, -1.0, 0.0, 21.0, 9.0])
        .unwrap();
    let rotated = api.document_json();
    assert!(api.undo().unwrap());
    assert_eq!(api.document_json(), initial);
    assert!(api.redo().unwrap());
    assert_eq!(api.document_json(), rotated);
    assert_eq!(api.node_handle("f1"), frame);

    api.apply_ops_json(
        &serde_json::json!([
            {"type":"removeNode","id":"f1"},
            {"type":"insertNode","parent":"p1","index":0,"node":sample_node("f2","frame")}
        ])
        .to_string(),
    )
    .unwrap();
    let replacement = api.node_handle("f2");
    assert!(!api.node_exists(frame));
    assert!(api.node_exists(replacement));
    assert!(api.undo().unwrap());
    let restored = api.node_handle("f1");
    assert_ne!(restored, frame);
    assert!(!api.node_exists(replacement));
    assert_eq!(api.document_json(), rotated);
    assert!(api.redo().unwrap());
    assert!(!api.node_exists(restored));
    assert_eq!(api.node_handle("p1"), page);
}

#[test]
fn replace_document_stacks_for_exact_undo() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let frame = api.node_handle("f1");
    api.set_name(frame, "First").unwrap();
    let v1 = api.document_json();
    let mut edited: Document = serde_json::from_str(&v1).unwrap();
    edited.nodes.get_mut("f1").unwrap().name = "Second".into();
    edited.pages[0].name = "Renamed page".into();
    let r = api
        .replace_document(&serde_json::to_string(&edited).unwrap())
        .unwrap();
    assert!(r > 1);
    let frame = api.node_handle("f1");
    assert_eq!(api.node_name(frame).unwrap(), "Second");
    // top-level fields travelled with the replacement
    assert!(api.document_json().contains("Renamed page"));
    api.undo().unwrap();
    let frame = api.node_handle("f1");
    assert_eq!(
        api.node_name(frame).unwrap(),
        "First",
        "undo only the latest document edit"
    );
    assert!(!api.document_json().contains("Renamed page"));
    api.redo().unwrap();
    let frame = api.node_handle("f1");
    assert_eq!(api.node_name(frame).unwrap(), "Second");
}

#[test]
fn document_edits_clear_the_redo_chain() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let frame = api.node_handle("f1");
    api.set_name(frame, "A").unwrap();
    assert_eq!(api.revision(), 2, "one op-level undo entry");
    api.undo().unwrap();
    assert_eq!(api.revision(), 3, "undo advances the mutation revision");
    api.replace_document(&document_json().replace("\"Doc\"", "\"Replaced\""))
        .unwrap();
    // new document edit must clear the redo chain
    assert!(!api.redo().unwrap());
}
#[test]
fn document_and_ops_share_chronology_and_bounded_history() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let h = api.node_handle("f1");
    api.set_name(h, "A").unwrap();
    let mut d: Document = serde_json::from_str(&api.document_json()).unwrap();
    d.nodes.get_mut("f1").unwrap().name = "B".into();
    api.replace_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    api.set_name(h, "C").unwrap();
    assert_eq!(api.undo_depth(), 3);
    for expected in ["B", "A", ""] {
        let r = api.revision();
        assert!(api.undo().unwrap());
        assert!(api.revision() > r);
        assert_eq!(api.node_name(h).unwrap(), expected);
    }
    for expected in ["A", "B", "C"] {
        assert!(api.redo().unwrap());
        assert_eq!(api.node_name(h).unwrap(), expected);
    }
    for i in 0..200 {
        api.set_name(h, &i.to_string()).unwrap();
    }
    assert_eq!(api.undo_depth(), 128);
}
#[test]
fn failed_op_batch_preserves_every_prior_field() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let before = api.document_json();
    let result = api.apply(vec![
        Op::SetName {
            id: "f1".into(),
            name: "temporary".into(),
        },
        Op::SetName {
            id: "missing".into(),
            name: "bad".into(),
        },
    ]);
    assert!(result.is_err());
    assert_eq!(api.document_json(), before);
    assert_eq!(api.undo_depth(), 0);
}

#[test]
fn enveloped_submission_carries_source_into_undo_grouping() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    api.apply_ops_json(r#"[{"type":"setName","id":"f1","name":"by-user"}]"#)
        .unwrap();
    api.apply_ops_json(r#"{"ops":[{"type":"setName","id":"f1","name":"by-ai"}],"source":"ai"}"#)
        .unwrap();
    api.apply_ops_json(
        r#"{"ops":[{"type":"setName","id":"f1","name":"by-plugin"}],"source":"plugin"}"#,
    )
    .unwrap();
    assert_eq!(
        api.undo_edit_sources(),
        vec![EditSource::User, EditSource::Ai, EditSource::Plugin]
    );
    assert_eq!(api.last_commit_scope().unwrap().source, EditSource::Plugin);
    api.undo().unwrap();
    let handle = api.node_handle("f1");
    assert_eq!(api.node_name(handle).unwrap(), "by-ai");
    assert_eq!(
        api.undo_edit_sources(),
        vec![EditSource::User, EditSource::Ai]
    );
    assert_eq!(api.redo_edit_sources(), vec![EditSource::Plugin]);
    api.redo().unwrap();
    assert_eq!(
        api.undo_edit_sources(),
        vec![EditSource::User, EditSource::Ai, EditSource::Plugin],
        "provenance survives undo/redo round trips"
    );
}

#[test]
fn bare_array_defaults_to_user_and_unknown_sources_fail_closed() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    api.apply_ops_json(r#"[{"type":"setName","id":"f1","name":"legacy"}]"#)
        .unwrap();
    assert_eq!(api.undo_edit_sources(), vec![EditSource::User]);
    let before = api.document_json();
    let err = api
        .apply_ops_json(r#"{"ops":[{"type":"setName","id":"f1","name":"x"}],"source":"typo"}"#)
        .unwrap_err()
        .to_string();
    assert!(err.contains("unknown variant `typo`"), "{err}");
    assert_eq!(
        api.document_json(),
        before,
        "failed envelope changes nothing"
    );
    // Envelope without a source degrades to the default user scope.
    api.apply_ops_json(r#"{"ops":[{"type":"setName","id":"f1","name":"y"}]}"#)
        .unwrap();
    assert_eq!(
        api.undo_edit_sources(),
        vec![EditSource::User, EditSource::User]
    );
}

#[test]
fn ignore_undo_redo_submission_applies_without_an_undo_entry() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let handle = api.node_handle("f1");
    api.set_name(handle, "first").unwrap();
    api.undo().unwrap();
    assert_eq!(api.redo_depth(), 1);
    let revision = api.revision();
    api.apply_ops_json(
            r#"{"ops":[{"type":"setName","id":"f1","name":"silent"}],"source":"system","ignoreUndoRedo":true}"#,
        )
        .unwrap();
    assert_eq!(api.node_name(handle).unwrap(), "silent");
    assert_eq!(
        api.undo_depth(),
        0,
        "ignored commit stays out of the undo stack"
    );
    assert_eq!(
        api.redo_depth(),
        0,
        "redo chain is stale after the document moved on"
    );
    assert!(api.revision() > revision);
    let scope = api.last_commit_scope().unwrap();
    assert!(scope.ignore_undo_redo && scope.source == EditSource::System);
}

#[test]
fn strict_mode_rejects_scopeless_edits_until_a_scope_is_declared() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let handle = api.node_handle("f1");
    api.set_edit_scope_strict(true);
    assert!(api.edit_scope_strict());
    let err = api.set_name(handle, "blocked").unwrap_err().to_string();
    assert!(err.contains(NO_EDIT_SCOPE_ACTIVE), "{err}");
    let err = api
        .apply_ops_json(r#"[{"type":"setName","id":"f1","name":"blocked"}]"#)
        .unwrap_err()
        .to_string();
    assert!(err.contains(NO_EDIT_SCOPE_ACTIVE), "{err}");
    let err = api
        .replace_document(&document_json())
        .unwrap_err()
        .to_string();
    assert!(err.contains(NO_EDIT_SCOPE_ACTIVE), "{err}");
    // An enveloped source passes without an ambient session.
    api.apply_ops_json(
        r#"{"ops":[{"type":"setName","id":"f1","name":"declared"}],"source":"user"}"#,
    )
    .unwrap();
    assert_eq!(api.node_name(handle).unwrap(), "declared");
    // The ambient session unlocks the convenience setters too.
    let token = api.open_edit_scope(EditScope::from_source(EditSource::Ai));
    api.set_name(handle, "assisted").unwrap();
    assert_eq!(
        api.undo_edit_sources(),
        vec![EditSource::User, EditSource::Ai]
    );
    api.close_edit_scope(token).unwrap();
    assert!(api.set_name(handle, "blocked-again").is_err());
    // Strict off restores the old permissive default.
    api.set_edit_scope_strict(false);
    api.set_name(handle, "default").unwrap();
    assert_eq!(api.undo_edit_sources().last(), Some(&EditSource::User));
}

#[test]
fn ambient_scopes_nest_lifo_and_tag_every_commit() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let handle = api.node_handle("f1");
    let outer = api.open_edit_scope(EditScope::from_source(EditSource::Autosave));
    assert_eq!(api.edit_scope_depth(), 1);
    let inner = api.open_edit_scope(EditScope::from_source(EditSource::Onboarding));
    assert_eq!(
        api.active_edit_scope().unwrap().source,
        EditSource::Onboarding
    );
    api.set_name(handle, "nested").unwrap();
    // Out-of-order closes are rejected instead of silently unwinding.
    assert!(api.close_edit_scope(outer).is_err());
    api.close_edit_scope(inner).unwrap();
    api.set_name(handle, "outer").unwrap();
    api.close_edit_scope(outer).unwrap();
    assert_eq!(api.active_edit_scope(), None);
    assert!(api.close_edit_scope(outer).is_err());
    assert_eq!(
        api.undo_edit_sources(),
        vec![EditSource::Onboarding, EditSource::Autosave],
        "innermost scope tags the commit, not the outer session"
    );
}

#[test]
fn scoped_replacement_records_provenance() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let edited = document_json().replace("\"Doc\"", "\"Replaced\"");
    api.replace_document_scoped(&edited, EditScope::from_source(EditSource::Plugin))
        .unwrap();
    assert_eq!(api.undo_edit_sources(), vec![EditSource::Plugin]);
    assert!(api.undo().unwrap());
    assert!(api.document_json().contains("\"Doc\""));
    assert_eq!(api.redo_edit_sources(), vec![EditSource::Plugin]);
    // Typed scoped apply and ignore-scoped replacement share the semantics.
    api.apply_ops_scoped(
        vec![Op::SetName {
            id: "f1".into(),
            name: "typed".into(),
        }],
        EditScope {
            source: EditSource::Ai,
            ignore_undo_redo: true,
            write_in_readonly: true,
        },
    )
    .unwrap();
    let scope = api.last_commit_scope().unwrap();
    // write_in_readonly is recorded as an explicit authorization and
    // enforced whenever host-owned read-only mode is active.
    assert!(scope.write_in_readonly && scope.ignore_undo_redo);
    assert_eq!(scope.source, EditSource::Ai);
    api.set_document_readonly(true);
    assert!(api.document_readonly());
    let handle = api.node_handle("f1");
    assert!(
        api.set_name(handle, "blocked").is_err(),
        "a normal edit is rejected while the host document is read-only"
    );
    api.apply_ops_scoped(
        vec![Op::SetName {
            id: "f1".into(),
            name: "authorized".into(),
        }],
        EditScope {
            source: EditSource::User,
            ignore_undo_redo: false,
            write_in_readonly: true,
        },
    )
    .unwrap();
    assert!(api.document_json().contains("authorized"));
    assert!(
        api.undo().is_err(),
        "undo is a write while the document is read-only"
    );
    api.set_document_readonly(false);
    assert!(api.undo().unwrap());
    assert_eq!(
        api.undo_depth(),
        0,
        "ignored typed batch left the (already undone) history intact"
    );
}

#[test]
fn read_only_mode_fails_closed_unless_write_in_readonly_is_authorized() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    assert!(!api.is_read_only());
    api.set_read_only(true);
    assert!(api.is_read_only());

    let before_rev = api.revision();
    let blocked = api.apply_ops_json(r#"[{"type":"setName","id":"f1","name":"blocked"}]"#);
    assert!(
        matches!(blocked, Err(Error::ReadOnly)),
        "expected Err(Error::ReadOnly), got {blocked:?}"
    );
    assert_eq!(api.revision(), before_rev);
    assert!(!api.document_json().contains("blocked"));

    let allowed = api.apply_ops_json(
            r#"{"ops":[{"type":"setName","id":"f1","name":"authorized"}],"source":"system","writeInReadonly":true}"#,
        );
    assert!(
        allowed.is_ok(),
        "writeInReadonly scope must be allowed: {allowed:?}"
    );
    assert!(api.document_json().contains("authorized"));
    assert!(api.last_commit_scope().unwrap().write_in_readonly);

    api.set_read_only(false);
    assert!(
        api.apply_ops_json(r#"[{"type":"setName","id":"f1","name":"normal"}]"#)
            .is_ok()
    );
}
#[test]
fn replacement_reuses_unchanged_nodes_and_preserves_metadata() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let original = api.document_json();
    let unchanged = api.store.arc_ptr("f1").unwrap();
    let mut next: Document = serde_json::from_str(&original).unwrap();
    next.name = "Appended document".into();
    next.pages[0].name = "Renamed page".into();
    next.pages[0].children.push("new".into());
    next.nodes
        .get_mut("p1")
        .unwrap()
        .children
        .push("new".into());
    next.nodes.insert("new".into(), sample_node("new", "frame"));
    let expected = serde_json::to_value(&next).unwrap();
    api.replace_document(&serde_json::to_string(&next).unwrap())
        .unwrap();
    assert_eq!(
        api.store.arc_ptr("f1").unwrap(),
        unchanged,
        "whole replacements must share unchanged native nodes"
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&checked_compact_snapshot(&api)).unwrap(),
        expected
    );
    assert_eq!(api.undo_depth(), 1);
    assert!(api.undo().unwrap());
    assert_eq!(api.document_json(), original);
    assert_eq!(api.store.arc_ptr("f1").unwrap(), unchanged);
    assert!(api.redo().unwrap());
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&checked_compact_snapshot(&api)).unwrap(),
        expected
    );
}

#[test]
fn replacement_full_node_equality_does_not_hide_changes() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let mutations: [fn(&mut Node); 5] = [
        |n| n.name = "Changed".into(),
        |n| n.width += 1.0,
        |n| n.height += 1.0,
        |n| n.opacity = 0.25,
        |n| {
            n.bindings.insert("fill".into(), "new-token".into());
        },
    ];
    for mutate in mutations {
        let old = api.store.arc_ptr("f1").unwrap();
        let page = api.store.arc_ptr("p1").unwrap();
        let before = api.document_json();
        let mut next: Document = serde_json::from_str(&before).unwrap();
        mutate(next.nodes.get_mut("f1").unwrap());
        let expected = serde_json::to_value(&next).unwrap();
        api.replace_document(&serde_json::to_string(&next).unwrap())
            .unwrap();
        assert_ne!(api.store.arc_ptr("f1").unwrap(), old);
        assert_eq!(api.store.arc_ptr("p1").unwrap(), page);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&checked_compact_snapshot(&api)).unwrap(),
            expected
        );
        assert!(api.undo().unwrap());
        assert_eq!(api.document_json(), before);
        assert!(api.redo().unwrap());
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&checked_compact_snapshot(&api)).unwrap(),
            expected
        );
    }
}

#[test]
fn replacement_deletion_and_readdition_preserve_exact_history() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let original = api.document_json();
    let old = api.store.arc_ptr("f1").unwrap();
    let mut removed: Document = serde_json::from_str(&original).unwrap();
    removed.nodes.remove("f1");
    removed.nodes.get_mut("p1").unwrap().children.clear();
    removed.pages[0].children.clear();
    let removed_json = serde_json::to_string(&removed).unwrap();
    api.replace_document(&removed_json).unwrap();
    assert!(api.store.get("f1").is_none());
    api.replace_document(&original).unwrap();
    let readded = api.store.arc_ptr("f1").unwrap();
    assert_ne!(
        readded, old,
        "do not search deleted historical nodes or cross ownership boundaries"
    );
    assert_eq!(api.document_json(), original);
    assert!(api.undo().unwrap());
    assert_eq!(checked_compact_snapshot(&api), removed_json);
    assert!(api.undo().unwrap());
    assert_eq!(api.store.arc_ptr("f1").unwrap(), old);
    assert_eq!(api.document_json(), original);
    assert!(api.redo().unwrap());
    assert!(api.store.get("f1").is_none());
    assert!(api.redo().unwrap());
    assert_eq!(api.store.arc_ptr("f1").unwrap(), readded);
}

#[test]
fn replacement_different_document_never_reuses_previous_owner() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let old = api.store.arc_ptr("f1").unwrap();
    let mut next: Document = serde_json::from_str(&api.document_json()).unwrap();
    next.id = "different-document".into();
    api.replace_document(&serde_json::to_string(&next).unwrap())
        .unwrap();
    assert_ne!(api.store.arc_ptr("f1").unwrap(), old);
    assert_eq!(api.base.id, "different-document");
    assert!(api.undo().unwrap());
    assert_eq!(api.base.id, "d1");
    assert_eq!(api.store.arc_ptr("f1").unwrap(), old);
    assert!(api.redo().unwrap());
    assert_eq!(api.base.id, "different-document");
}

#[test]
fn replacement_retains_all_128_history_entries_with_shared_nodes() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let original = api.store.arc_ptr("f1").unwrap();
    let mut next: Document = serde_json::from_str(&api.document_json()).unwrap();
    for revision in 1..=130 {
        next.name = format!("revision-{revision}");
        api.replace_document(&serde_json::to_string(&next).unwrap())
            .unwrap();
        assert_eq!(api.store.arc_ptr("f1").unwrap(), original);
    }
    assert_eq!(api.undo_depth(), 128);
    for _ in 0..128 {
        assert!(api.undo().unwrap());
    }
    assert_eq!(api.base.name, "revision-2");
    assert!(!api.undo().unwrap());
    for _ in 0..128 {
        assert!(api.redo().unwrap());
    }
    assert_eq!(api.base.name, "revision-130");
    assert!(!api.redo().unwrap());
    assert_eq!(api.store.arc_ptr("f1").unwrap(), original);
}

#[test]
fn replacement_preserves_signed_zero_bits_and_exact_history() {
    for (from, to) in [(0.0_f64, -0.0_f64), (-0.0, 0.0), (-0.0, -0.0)] {
        let mut source: Document = serde_json::from_str(&document_json()).unwrap();
        source.nodes.get_mut("f1").unwrap().opacity = from;
        let before = serde_json::to_string(&source).unwrap();
        let mut api = GraphApi::new(&before).unwrap();
        let old = api.store.arc_ptr("f1").unwrap();
        source.nodes.get_mut("f1").unwrap().opacity = to;
        let after = serde_json::to_string(&source).unwrap();
        api.replace_document(&after).unwrap();
        assert_eq!(api.store.get("f1").unwrap().opacity.to_bits(), to.to_bits());
        assert_eq!(checked_compact_snapshot(&api), after);
        assert_ne!(
            api.store.arc_ptr("f1").unwrap(),
            old,
            "signed-zero projections conservatively allocate fresh nodes"
        );
        assert!(api.undo().unwrap());
        assert_eq!(
            api.store.get("f1").unwrap().opacity.to_bits(),
            from.to_bits()
        );
        assert_eq!(checked_compact_snapshot(&api), before);
        assert!(api.redo().unwrap());
        assert_eq!(checked_compact_snapshot(&api), after);
    }
}
#[test]
fn replacement_preserves_nested_json_signed_zero() {
    let mut source: Document = serde_json::from_str(&document_json()).unwrap();
    source.nodes.get_mut("f1").unwrap().instance = Some(Box::new(crate::components::Instance {
        slot_contents: Default::default(),
        component_id: "source".into(),
        overrides: Default::default(),
        property_values: [(
            "nested".into(),
            serde_json::from_str(r#"{"items":[0.0]}"#).unwrap(),
        )]
        .into(),
    }));
    let before = serde_json::to_string(&source).unwrap();
    let mut api = GraphApi::new(&before).unwrap();
    source
        .nodes
        .get_mut("f1")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .property_values
        .insert(
            "nested".into(),
            serde_json::from_str(r#"{"items":[-0.0]}"#).unwrap(),
        );
    let after = serde_json::to_string(&source).unwrap();
    api.replace_document(&after).unwrap();
    let value = &api
        .store
        .get("f1")
        .unwrap()
        .instance
        .as_ref()
        .unwrap()
        .property_values["nested"]["items"][0];
    assert_eq!(value.as_f64().unwrap().to_bits(), (-0.0_f64).to_bits());
    assert_eq!(
        checked_compact_snapshot(&api),
        after,
        "Value::PartialEq is not a signed-zero oracle"
    );
    assert!(api.undo().unwrap());
    assert_eq!(checked_compact_snapshot(&api), before);
    assert!(api.redo().unwrap());
    assert_eq!(checked_compact_snapshot(&api), after);
}

#[test]
fn replacement_preserves_underflow_negative_zero_and_ignores_string_tokens() {
    let mut source: Document = serde_json::from_str(&document_json()).unwrap();
    source.nodes.get_mut("f1").unwrap().opacity = 0.0;
    source.nodes.get_mut("f1").unwrap().name = "quoted \\\" -0 -1e-999 \\ tail".into();
    let before = serde_json::to_string(&source).unwrap();
    let mut api = GraphApi::new(&before).unwrap();
    let old = api.store.arc_ptr("f1").unwrap();
    source.name = "metadata-only".into();
    let metadata = serde_json::to_string(&source).unwrap();
    api.replace_document(&metadata).unwrap();
    assert_eq!(
        api.store.arc_ptr("f1").unwrap(),
        old,
        "escaped text does not disable safe reuse"
    );
    let raw = metadata.replace("\"opacity\":0.0", "\"opacity\":-1e-999");
    assert_ne!(raw, metadata);
    let normalized: Document = serde_json::from_str(&raw).unwrap();
    assert_eq!(
        normalized.nodes["f1"].opacity.to_bits(),
        (-0.0_f64).to_bits()
    );
    api.replace_document(&raw).unwrap();
    assert_eq!(
        api.store.get("f1").unwrap().opacity.to_bits(),
        (-0.0_f64).to_bits()
    );
    assert_eq!(
        checked_compact_snapshot(&api),
        serde_json::to_string(&normalized).unwrap()
    );
    assert!(api.undo().unwrap());
    assert_eq!(checked_compact_snapshot(&api), metadata);
    assert_eq!(api.store.arc_ptr("f1").unwrap(), old);
    assert!(api.redo().unwrap());
    assert_eq!(
        api.store.get("f1").unwrap().opacity.to_bits(),
        (-0.0_f64).to_bits()
    );
}

#[test]
fn replacement_after_typed_op_does_not_reuse_uncertain_float_bits() {
    let mut source: Document = serde_json::from_str(&document_json()).unwrap();
    source.nodes.get_mut("f1").unwrap().opacity = 0.0;
    let mut api = GraphApi::new(&serde_json::to_string(&source).unwrap()).unwrap();
    let handle = api.node_handle("f1");
    api.set_opacity(handle, -0.0).unwrap();
    assert_eq!(
        api.store.get("f1").unwrap().opacity.to_bits(),
        (-0.0_f64).to_bits()
    );
    let positive = serde_json::to_string(&source).unwrap();
    api.replace_document(&positive).unwrap();
    assert_eq!(
        api.store.get("f1").unwrap().opacity.to_bits(),
        0.0_f64.to_bits()
    );
    assert_eq!(checked_compact_snapshot(&api), positive);
    assert!(api.undo().unwrap());
    assert_eq!(
        api.store.get("f1").unwrap().opacity.to_bits(),
        (-0.0_f64).to_bits()
    );
    assert!(api.redo().unwrap());
    assert_eq!(checked_compact_snapshot(&api), positive);
    let restored = api.store.arc_ptr("f1").unwrap();
    source.name = "proof restored by redo".into();
    api.replace_document(&serde_json::to_string(&source).unwrap())
        .unwrap();
    assert_eq!(api.store.arc_ptr("f1").unwrap(), restored);
}


#[test]
fn derived_parent_and_page_indexes_match_scan_precedence_and_invalidate() {
    let mut doc: Document = serde_json::from_str(&document_json()).unwrap();
    let child = sample_node("child", "rectangle");
    let mut grandchild = sample_node("grandchild", "rectangle");
    grandchild.id = "grandchild".into();
    let mut a_parent = sample_node("a-parent", "frame");
    a_parent.children = vec!["child".into()];
    let mut z_parent = sample_node("z-parent", "frame");
    z_parent.children = vec!["child".into()];
    doc.nodes.insert("child".into(), child);
    doc.nodes.insert("grandchild".into(), grandchild);
    doc.nodes.insert("a-parent".into(), a_parent);
    doc.nodes.insert("z-parent".into(), z_parent);
    // Page projection wins over a store node with the same id for kind/name/children.
    let page_node = doc.nodes.get("p1").unwrap().clone();
    doc.nodes.insert("p1".into(), page_node);
    doc.pages[0].children = vec!["child".into(), "grandchild".into()];
    let mut api = GraphApi::new(&serde_json::to_string(&doc).unwrap()).unwrap();
    let child_handle = api.node_handle("child");
    let a = api.node_handle("a-parent");
    let z = api.node_handle("z-parent");
    let page = api.node_handle("p1");
    let grandchild_handle = api.node_handle("grandchild");
    assert_eq!(api.node_parent(child_handle).unwrap(), a);
    assert_eq!(api.node_parent(grandchild_handle).unwrap(), page);
    // Both store parents contain child; the lexicographically first id wins.
    assert_ne!(api.node_parent(child_handle).unwrap(), z);
    assert_eq!(api.node_kind(page).unwrap(), "page");
    assert_eq!(api.node_children(page).unwrap(), vec![child_handle, grandchild_handle]);
    // Moving the node through a whole-document replacement invalidates the
    // derived index; undo restores the previous parent map.
    let before = api.document_json();
    let mut next: Document = serde_json::from_str(&before).unwrap();
    next.pages[0].children = vec!["grandchild".into()];
    next.nodes.get_mut("a-parent").unwrap().children.clear();
    next.nodes.get_mut("z-parent").unwrap().children = vec!["child".into()];
    next.nodes.get_mut("child").unwrap().children.clear();
    api.replace_document(&serde_json::to_string(&next).unwrap())
        .unwrap();
    assert_eq!(api.node_parent(child_handle).unwrap(), z);
    assert_eq!(api.node_parent(grandchild_handle).unwrap(), page);
    assert!(api.node_children(page).unwrap().contains(&grandchild_handle));
    assert!(api.undo().unwrap());
    assert_eq!(api.node_parent(child_handle).unwrap(), a);
}

#[test]
fn derived_graph_index_arc_survives_non_structural_edits_and_undo_redo() {
    let mut api = GraphApi::new(&document_json()).unwrap();
    let f1 = api.node_handle("f1");
    let p1 = api.node_handle("p1");
    assert_eq!(api.node_parent(f1).unwrap(), p1);
    let initial_ptr = Arc::as_ptr(api.derived.get().expect("derived built")) as usize;

    // Non-structural transform/opacity edits keep the exact same Arc<DerivedGraphIndex>.
    api.set_transform(f1, [1.0, 0.0, 0.0, 1.0, 42.0, 18.0]).unwrap();
    assert_eq!(
        Arc::as_ptr(api.derived.get().expect("derived preserved")) as usize,
        initial_ptr
    );
    api.set_opacity(f1, 0.5).unwrap();
    assert_eq!(
        Arc::as_ptr(api.derived.get().expect("derived preserved")) as usize,
        initial_ptr
    );
    assert!(api.undo().unwrap());
    assert_eq!(
        Arc::as_ptr(api.derived.get().expect("derived restored on undo")) as usize,
        initial_ptr
    );
    assert!(api.redo().unwrap());
    assert_eq!(
        Arc::as_ptr(api.derived.get().expect("derived restored on redo")) as usize,
        initial_ptr
    );

    // Structural insert invalidates the new snapshot's derived index, while undo
    // restores the original Arc<DerivedGraphIndex> in O(1) without rescanning.
    let child = sample_node("c1", "rectangle");
    api.apply(vec![Op::InsertNode {
        parent: "f1".into(),
        index: 0,
        node: Box::new(child),
    }])
    .unwrap();
    assert!(api.derived.get().is_none(), "structural op must invalidate derived index");
    let c1 = api.node_handle("c1");
    assert_eq!(api.node_parent(c1).unwrap(), f1);
    let post_insert_ptr = Arc::as_ptr(api.derived.get().expect("rebuilt")) as usize;
    assert_ne!(post_insert_ptr, initial_ptr);

    assert!(api.undo().unwrap());
    assert_eq!(
        Arc::as_ptr(api.derived.get().expect("undo restores pre-insert Arc")) as usize,
        initial_ptr
    );
    assert!(api.redo().unwrap());
    assert_eq!(
        Arc::as_ptr(api.derived.get().expect("redo restores post-insert Arc")) as usize,
        post_insert_ptr
    );
}
