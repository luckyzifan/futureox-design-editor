use super::*;
#[test]
fn indexed_source_load_keeps_validation_without_granting_an_unmeasured_edit_receipt() {
    let document:Document=serde_json::from_value(serde_json::json!({"schemaVersion":20,"id":"source","name":"source","pages":[{"id":"p","name":"p","children":["n"],"background":"#ffffff"}],
        "nodes":{"n":{"id":"n","kind":"rectangle","width":10,"height":20,"fills":[{"kind":"solid","color":"#abcdef"}]}}})).unwrap();
    let mut native = Engine::new();
    crate::capacity::with_source_storage_scope(true, || {
        native.load_source_document(document.clone())
    })
    .unwrap();
    assert!(native.source_doc_bytes.is_none());
    assert!(native.retained_source_size.is_none());
    let mut ordinary = Engine::new();
    ordinary
        .load_document(&serde_json::to_string(&document).unwrap())
        .unwrap();
    assert!(ordinary.source_doc_bytes.is_some());
    let mut invalid = document.clone();
    invalid.nodes.get_mut("n").unwrap().width = -1.;
    assert!(
        crate::capacity::with_source_storage_scope(true, || native.load_source_document(invalid))
            .is_err()
    );
    assert_eq!(native.source_doc.as_deref(), Some(&document));
}
