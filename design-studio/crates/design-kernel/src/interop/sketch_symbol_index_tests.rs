use super::*;

#[test]
fn override_scope_index_and_swap_cycle_validator_match_uncached_reference() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "d-sym",
        "name": "sym-test",
        "pages": [{"id": "p1", "name": "P1", "background": "#ffffff", "children": ["m-outer", "m-inner", "inst-1"]}],
        "nodes": {
            "m-outer": {
                "id": "m-outer", "kind": "frame", "width": 100, "height": 50,
                "component": {"properties": {}},
                "children": ["grp-1", "nested-inst"]
            },
            "grp-1": {
                "id": "grp-1", "kind": "group", "width": 80, "height": 40,
                "children": ["leaf-txt"]
            },
            "leaf-txt": {
                "id": "leaf-txt", "kind": "text", "width": 60, "height": 20, "text": "Hi",
                "componentKey": "leaf-key",
                "bindings": {"sketchLayerFromLibraryObjectID": "LIB-WIRE-001"}
            },
            "nested-inst": {
                "id": "nested-inst", "kind": "frame", "width": 20, "height": 20,
                "componentKey": "nested-key",
                "instance": {"componentId": "m-inner", "overrides": {}}
            },
            "m-inner": {
                "id": "m-inner", "kind": "frame", "width": 20, "height": 20,
                "component": {"properties": {}},
                "children": ["inner-leaf"]
            },
            "inner-leaf": {
                "id": "inner-leaf", "kind": "rectangle", "width": 10, "height": 10,
                "componentKey": "inner-key"
            },
            "inst-1": {
                "id": "inst-1", "kind": "frame", "width": 100, "height": 50,
                "instance": {"componentId": "m-outer", "overrides": {}}
            }
        }
    })).unwrap();
    validate_no_symbol_swap_cycles(&doc).unwrap();

    let mut scope_index = OverrideScopeIndex::default();
    for path in [
        "leaf-txt",
        "LEAF-TXT",
        "lib-wire-001",
        "nested-inst/inner-leaf",
        "missing-layer",
    ] {
        let uncached = native_override_target(&doc, "m-outer", path, None, None)
            .map(|(k, n)| (k, n.id.clone()))
            .map_err(|e| e.into_part());
        let indexed = native_override_target_indexed(
            &doc,
            "m-outer",
            path,
            None,
            None,
            Some(&mut scope_index),
        )
        .map(|(k, n)| (k, n.id.clone()))
        .map_err(|e| e.into_part());
        assert_eq!(indexed, uncached, "mismatch on path {path}");
    }

    // Cyclic swap via override must still be rejected.
    let mut cyclic = doc.clone();
    cyclic
        .nodes
        .get_mut("inst-1")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .insert(
            "nested-key".into(),
            BTreeMap::from([("swapComponent".into(), json!("m-outer"))]),
        );
    assert!(validate_no_symbol_swap_cycles(&cyclic).is_err());

    // Hidden cyclic swap (visible: false) must still be skipped (matching original).
    cyclic
        .nodes
        .get_mut("inst-1")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .get_mut("nested-key")
        .unwrap()
        .insert("visible".into(), json!(false));
    validate_no_symbol_swap_cycles(&cyclic).unwrap();
}
