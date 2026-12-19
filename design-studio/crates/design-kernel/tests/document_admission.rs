use futureox_design_kernel::validate_document_json;
use serde_json::Value;

#[test]
fn shared_authored_admission_matrix_is_stateless() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/document-admission.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let mut document = fixture["base"].clone();
        for patch in case["patches"].as_array().unwrap() {
            let path = patch["path"].as_str().unwrap();
            let (parent, key) = path.rsplit_once('/').unwrap();
            let target = document.pointer_mut(parent).unwrap();
            if let Some(object) = target.as_object_mut() {
                object.insert(key.to_owned(), patch["value"].clone());
            } else {
                target.as_array_mut().unwrap()[key.parse::<usize>().unwrap()] =
                    patch["value"].clone();
            }
        }
        let json = serde_json::to_string(&document).unwrap();
        let result = validate_document_json(&json);
        assert_eq!(
            result.is_ok(),
            case["accepted"].as_bool().unwrap(),
            "{}: {result:?}",
            case["name"]
        );
        // Repeated admission neither consumes nor rewrites the authored snapshot.
        assert_eq!(result, validate_document_json(&json));
        assert_eq!(serde_json::from_str::<Value>(&json).unwrap(), document);
    }
}

#[test]
fn malformed_and_oversized_admission_fail_without_a_renderer() {
    assert!(validate_document_json("{invalid").is_err());
    assert!(validate_document_json("null").is_err());
    let limit = futureox_design_kernel::capacity::document_byte_limit();
    assert!(futureox_design_kernel::capacity::check_document_bytes(limit).is_ok());
    assert!(futureox_design_kernel::capacity::check_document_bytes(limit + 1).unwrap_err().contains("DOCUMENT_RESOURCE_LIMIT"));
}

#[test]
fn legacy_32mib_threshold_is_not_a_document_business_limit() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/document-admission.json")).unwrap();
    let mut document = fixture["base"].clone();
    document["portableUnknownPayload"] = Value::String("x".repeat(33 * 1024 * 1024));
    let source = serde_json::to_string(&document).unwrap();
    assert!(source.len() > 32 * 1024 * 1024);
    validate_document_json(&source).unwrap();
    let encoded = futureox_design_kernel::binfmt::encode_value(&document).unwrap();
    assert_eq!(futureox_design_kernel::binfmt::decode_value(&encoded).unwrap(), document);
}

#[test]
fn compact_authored_serialization_omits_defaults_and_restores_exact_scene() {
    let mut doc: futureox_design_kernel::scene::Document =
        serde_json::from_value(serde_json::json!({
            "schemaVersion": 42,
            "id": "compact-doc",
            "name": "Compact",
            "pages": [{"id": "p", "name": "Page", "children": ["r", "c", "t", "i"], "background": "#ffffff"}],
            "nodes": {
                "r": {"id": "r", "kind": "rectangle", "width": 10.0, "height": 10.0},
                "c": {
                    "id": "c", "kind": "frame", "width": 20.0, "height": 20.0,
                    "layout": {
                        "mode": "horizontal", "gap": 12.0, "lineGap": 12.0,
                        "padding": [16.0, 16.0, 16.0, 16.0], "wrap": false, "justify": "start",
                        "align": "start", "columns": 3, "fillRows": false
                    }
                },
                "t": {
                    "id": "t", "kind": "text", "width": 30.0, "height": 16.0, "text": "Hi",
                    "textStyle": {
                        "fontId": "default", "fallbacks": [], "weight": 400.0, "lineHeight": 1.35,
                        "letterSpacing": 0.0, "wrap": false, "align": "start", "direction": "auto",
                        "paragraphSpacing": 0.0, "paragraphIndent": 0.0
                    },
                    "sizing": {
                        "width": "fixed", "height": "fixed", "minWidth": 0.01, "minHeight": 0.01,
                        "maxWidth": 10000000.0, "maxHeight": 10000000.0, "absolute": false,
                        "alignSelf": null, "columnSpan": 1, "rowSpan": 1
                    },
                    "constraints": {"horizontal": "start", "vertical": "start"}
                },
                "i": {
                    "id": "i", "kind": "frame", "width": 20.0, "height": 20.0,
                    "instance": {"componentId": "c", "overrides": {}, "propertyValues": {}}
                }
            }
        }))
        .unwrap();
    let node = doc.nodes.get_mut("r").unwrap();
    node.opacity = 0.5;
    node.visible = false;
    node.fills.push(serde_json::from_value(serde_json::json!({
        "kind": "solid", "color": "#123456"
    })).unwrap());
    node.fills.push(serde_json::from_value(serde_json::json!({
        "kind": "linear", "color": "#ffffff", "stops": [
            {"offset": 0.0, "color": "#ff0000"}, {"offset": 1.0, "color": "#0000ff"}
        ]
    })).unwrap());
    doc.nodes.get_mut("c").unwrap().component = Some(Box::new(Default::default()));
    let json = serde_json::to_string(&doc).unwrap();
    // An explicitly empty stop array must not become editor placeholder stops.
    let wire: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(wire["nodes"]["r"]["fills"][0]["stops"], serde_json::json!([]));
    assert!(!json.contains("\"opacity\":1"));
    assert!(!json.contains("\"transform\""));
    assert!(!json.contains("\"text\":\"\""));
    assert!(!json.contains("\"minWidth\""));
    assert!(!json.contains("\"lineHeight\""));
    assert!(!json.contains("\"fontId\""));
    assert!(!json.contains("\"direction\""));
    assert!(!json.contains("\"justify\""));
    assert!(!json.contains("\"columns\""));
    assert!(!json.contains("\"padding\""));
    assert!(json.contains("\"constraints\":{}"));
    assert!(!json.contains("\"overrides\""));
    assert!(!json.contains("\"propertyValues\""));
    assert!(json.contains("\"component\":{}"));
    assert!(json.contains("\"opacity\":0.5"));
    assert!(json.contains("\"visible\":false"));
    assert!(json.contains("#ff0000"));
    let reopened: futureox_design_kernel::scene::Document = serde_json::from_str(&json).unwrap();
    assert_eq!(reopened, doc);
    validate_document_json(&json).unwrap();
}
