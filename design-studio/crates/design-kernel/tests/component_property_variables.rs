//! Ordinary TEXT/BOOLEAN component-property variable aliases (#5673).
use futureox_design_kernel::{components, font::Fonts, scene::Document};
use serde_json::{Value, json};

fn shape(id: &str, kind: &str) -> Value {
    json!({
        "id": id, "name": id, "kind": kind, "width": 100, "height": 40,
        "transform": [1, 0, 0, 1, 0, 0],
        "fills": [{"kind": "solid", "color": "#8899cc"}]
    })
}

fn property_document() -> Document {
    let mut main = shape("main", "frame");
    main["children"] = json!(["label", "badge"]);
    main["component"] = json!({
        "properties": {
            "choiceText": {
                "name": "ChoiceText", "kind": "text",
                "targetKey": "label", "defaultValue": "Buy"
            },
            "choiceVisible": {
                "name": "ChoiceVisible", "kind": "boolean",
                "targetKey": "badge", "defaultValue": true
            }
        }
    });
    let mut label = shape("label", "text");
    label["text"] = json!("Buy");
    let mut badge = shape("badge", "frame");
    badge["visible"] = json!(true);
    let mut instance = shape("i", "frame");
    instance["instance"] = json!({"componentId": "main"});
    instance["bindings"] = json!({
        "componentOverrides.choiceText": "choiceText",
        "componentOverrides.choiceVisible": "choiceVisible"
    });
    let nodes: serde_json::Map<String, Value> = [main, label, badge, instance]
        .into_iter()
        .map(|node| (node["id"].as_str().unwrap().to_owned(), node))
        .collect();
    let document = json!({
        "schemaVersion": 6,
        "id": "component-property-aliases",
        "name": "Component property aliases",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["main", "i"]}],
        "nodes": nodes,
        "designSystem": {
            "collections": {
                "c": {"name": "Choices", "modes": ["A", "B"], "defaultMode": "A"}
            },
            "activeModes": {"c": "A"},
            "variables": {
                "choiceText": {
                    "name": "Choice label", "collection": "c", "kind": "string",
                    "values": {"A": "Buy", "B": "购买"}
                },
                "choiceVisible": {
                    "name": "Choice visible", "collection": "c", "kind": "boolean",
                    "values": {"A": true, "B": false}
                },
                "choiceNumber": {
                    "name": "Choice number", "collection": "c", "kind": "number",
                    "values": {"A": 1, "B": 2}
                }
            }
        }
    });
    serde_json::from_value(document).unwrap()
}

fn resolved_changes(document: &Document) -> Document {
    let changes: Value = serde_json::from_str(
        &components::changes(&serde_json::to_string(document).unwrap(), &Fonts::new()).unwrap(),
    )
    .unwrap();
    let mut result = document.clone();
    for id in changes["removed"].as_array().unwrap() {
        result.nodes.remove(id.as_str().unwrap());
    }
    for (id, node) in changes["nodes"].as_object().unwrap() {
        result
            .nodes
            .insert(id.clone(), serde_json::from_value(node.clone()).unwrap());
    }
    result.validate().unwrap();
    result
}

fn generated_id(document: &Document, owner: &str, source: &str) -> String {
    document
        .nodes
        .values()
        .find(|node| {
            node.instance_origin
                .as_ref()
                .is_some_and(|origin| origin.owner == owner && origin.source == source)
        })
        .unwrap()
        .id
        .clone()
}

#[test]
fn text_and_boolean_component_property_aliases_follow_modes_and_literal_overrides() {
    let mut document = property_document();
    let resolved = resolved_changes(&document);
    let label = generated_id(&resolved, "i", "label");
    let badge = generated_id(&resolved, "i", "badge");
    assert_eq!(resolved.nodes[&label].text, "Buy");
    assert!(resolved.nodes[&badge].visible);
    assert_eq!(
        resolved.nodes["i"].instance.as_ref().unwrap().property_values["choiceText"],
        json!("Buy")
    );
    assert_eq!(
        resolved.nodes["i"]
            .instance
            .as_ref()
            .unwrap()
            .property_values["choiceVisible"],
        json!(true)
    );
    assert_eq!(
        resolved.nodes["i"].bindings["componentOverrides.choiceText"],
        "choiceText"
    );
    assert_eq!(resolved_changes(&resolved), resolved);

    document
        .design_system
        .as_mut()
        .unwrap()
        .active_modes
        .insert("c".into(), "B".into());
    let resolved = resolved_changes(&document);
    let label = generated_id(&resolved, "i", "label");
    let badge = generated_id(&resolved, "i", "badge");
    assert_eq!(resolved.nodes[&label].text, "购买");
    assert!(!resolved.nodes[&badge].visible);
    assert_eq!(
        resolved.nodes["i"]
            .instance
            .as_ref()
            .unwrap()
            .property_values["choiceText"],
        json!("购买")
    );
    assert_eq!(
        resolved.nodes["i"]
            .instance
            .as_ref()
            .unwrap()
            .property_values["choiceVisible"],
        json!(false)
    );

    // Explicit instance scope overrides the document mode for the property alias.
    let mut explicit = document.clone();
    explicit.nodes.get_mut("i").unwrap().variable_modes.insert("c".into(), "A".into());
    let resolved = resolved_changes(&explicit);
    assert_eq!(
        resolved.nodes[&generated_id(&resolved, "i", "label")].text,
        "Buy"
    );
    assert!(resolved.nodes[&generated_id(&resolved, "i", "badge")].visible);

    // A literal property value without the alias binding remains literal in every mode.
    let mut literal = document.clone();
    let bindings = &mut literal.nodes.get_mut("i").unwrap().bindings;
    bindings.remove("componentOverrides.choiceText");
    bindings.remove("componentOverrides.choiceVisible");
    literal.nodes.get_mut("i").unwrap().instance.as_mut().unwrap()
        .property_values.insert("choiceText".into(), json!("Plain"));
    literal.nodes.get_mut("i").unwrap().instance.as_mut().unwrap()
        .property_values.insert("choiceVisible".into(), json!(false));
    let resolved = resolved_changes(&literal);
    assert_eq!(
        resolved.nodes[&generated_id(&resolved, "i", "label")].text,
        "Plain"
    );
    assert!(!resolved.nodes[&generated_id(&resolved, "i", "badge")].visible);

    let reopened: Document =
        serde_json::from_str(&serde_json::to_string(&resolved).unwrap()).unwrap();
    reopened.validate().unwrap();
    assert_eq!(resolved_changes(&reopened), reopened);
}

#[test]
fn component_property_aliases_fail_closed_for_missing_and_wrong_kind_variables() {
    let base = property_document();
    for (property, variable) in [
        ("choiceText", "choiceVisible"),
        ("choiceText", "choiceNumber"),
        ("choiceVisible", "choiceText"),
        ("choiceText", "missing"),
        ("choiceVisible", "missing"),
    ] {
        let mut bad = base.clone();
        bad.nodes
            .get_mut("i")
            .unwrap()
            .bindings
            .insert(format!("componentOverrides.{property}"), variable.into());
        let error = components::changes(
            &serde_json::to_string(&bad).unwrap(),
            &Fonts::new(),
        );
        assert!(error.is_err(), "{property} -> {variable} must fail closed");
    }
}
