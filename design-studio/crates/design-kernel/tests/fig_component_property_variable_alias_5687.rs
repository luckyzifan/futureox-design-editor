//! Native FIG component property aliases use the actual Kiwi field
//! ComponentPropAssignment.varValue (VariableData, ordinal 3).
use futureox_design_kernel::{components, fig, scene::Document};
use serde_json::json;

#[test]
fn root_component_alias_keeps_variable_reference_and_live_content() {
    for kind in ["text", "boolean"] {
        for root_override in [false, true] {
            let (var_kind, a, b) = if kind == "text" {
                ("string", json!("Buy"), json!("购买"))
            } else {
                ("boolean", json!(true), json!(false))
            };
            let mut doc: Document = serde_json::from_value(json!({
                "schemaVersion":6,"id":"alias","name":"Alias",
                "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["master","inst"]}],
                "nodes":{
                    "master":{"id":"master","name":"Master","kind":"frame","width":120,"height":60,"children":["child"],
                        "component":{"variants":{},"properties":{"choice":{"name":"Choice","kind":kind,"targetKey":"target","defaultValue":a}}}},
                    "child":{"id":"child","name":"Target","kind":if kind=="text"{"text"}else{"rectangle"},"width":60,"height":30,
                        "componentKey":"target","text":if kind=="text"{"Buy"}else{""},"visible":true},
                    "inst":{"id":"inst","name":"Instance","kind":"frame","width":120,"height":60,
                        "instance":{"componentId":"master","propertyValues":{"choice":a},"overrides":{}}}
                },
                "designSystem":{"collections":{"c":{"name":"Modes","modes":["A","B"],"defaultMode":"A"}},
                    "activeModes":{"c":"A"},"variables":{"v":{"name":"Value","collection":"c","kind":var_kind,"values":{"A":a,"B":b}}}}
            })).unwrap();
            let inst = doc.nodes.get_mut("inst").unwrap();
            if root_override {
                inst.instance.as_mut().unwrap().overrides.insert("$root".into(),
                    serde_json::from_value(json!({"bindings":{"componentOverrides.choice":"v"}})).unwrap());
            } else {
                inst.bindings.insert("componentOverrides.choice".into(),"v".into());
            }
            doc.validate().unwrap();
            let bytes = fig::export_fig(&doc).unwrap();
            let (data, _, _) = fig::read_fig(&bytes).unwrap();
            let record = data["nodeChanges"].as_array().unwrap().iter().find(|n| n["type"]=="INSTANCE").unwrap();
            let assignment = &record["componentPropAssignments"][0];
            assert_eq!(assignment["varValue"]["dataType"], "ALIAS");
            assert!(assignment["varValue"]["value"]["alias"]["guid"].is_object());
            let mut reopened = fig::import_fig_native(&bytes).unwrap();
            let instance_id = reopened.nodes.values().find(|n| n.instance.is_some()).unwrap().id.clone();
            let variable_id = reopened.design_system.as_ref().unwrap().variables.iter().find(|(_,v)| v.name=="Value").unwrap().0.clone();
            let collection_id = reopened.design_system.as_ref().unwrap().collections.iter().find(|(_,c)| c.name=="Modes").unwrap().0.clone();
            assert!(reopened.nodes[&instance_id].bindings.iter().any(|(path,id)| path.starts_with("componentOverrides.") && id==&variable_id));
            for (mode, expected) in [("A", a.clone()),("B",b.clone())] {
                reopened.nodes.get_mut(&instance_id).unwrap().variable_modes.insert(collection_id.clone(),mode.into());
                let mut resolved=reopened.clone();
                components::resolve(&mut resolved).unwrap();
                let instance=&resolved.nodes[&instance_id];
                let target=&resolved.nodes[&instance.children[0]];
                assert_eq!(if kind=="text"{json!(target.text)}else{json!(target.visible)},expected);
            }
        }
    }
}
