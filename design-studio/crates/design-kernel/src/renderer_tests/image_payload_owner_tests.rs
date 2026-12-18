use super::*;
use serde_json::json;
#[test]
fn equal_image_payloads_share_storage_without_changing_document_bytes() {
    let uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a14cAAAAASUVORK5CYII=";
    let value = json!({"schemaVersion":16,"id":"images","name":"images","pages":[{"id":"p","name":"p","children":["a","b"],"background":"#ffffff"}],"nodes":{
        "a":{"id":"a","kind":"rectangle","width":10,"height":10,"fills":[{"kind":"image","color":"#ffffff","image":uri}]},
        "b":{"id":"b","kind":"rectangle","width":10,"height":10,"fills":[{"kind":"image","color":"#ffffff","image":uri}]}
    }});
    let document: Document = serde_json::from_value(value).unwrap();
    let before = serde_json::to_vec(&document).unwrap();
    assert_ne!(
        document.nodes["a"].fills[0]
            .image
            .as_ref()
            .unwrap()
            .as_ptr(),
        document.nodes["b"].fills[0]
            .image
            .as_ref()
            .unwrap()
            .as_ptr()
    );
    let mut engine = Engine::new();
    engine.install_document(document).unwrap();
    let stored = engine.doc.as_ref().unwrap();
    assert_eq!(
        stored.nodes["a"].fills[0].image.as_ref().unwrap().as_ptr(),
        stored.nodes["b"].fills[0].image.as_ref().unwrap().as_ptr()
    );
    assert_eq!(serde_json::to_vec(&**stored).unwrap(), before);
}
