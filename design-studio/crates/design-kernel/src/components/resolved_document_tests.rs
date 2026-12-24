use super::*;
use serde_json::json;

#[test]
fn component_set_index_matches_linear_owner_scan_for_every_node() {
    // Nested sections, a set rejected by `variant_members`, and a member
    // listed by two sets (first set in node order wins) are all covered.
    let doc: Document = serde_json::from_value(json!({"schemaVersion":15,"id":"d","name":"sets",
        "pages":[{"id":"p","name":"p","children":["a-set","b-bad","c-dup"],"background":"#ffffff"}],
        "nodes":{
            "a-set":{"id":"a-set","kind":"section","width":10,"height":10,"componentSet":true,"children":["v1","sec"]},
            "sec":{"id":"sec","kind":"section","width":10,"height":10,"children":["v2"]},
            "v1":{"id":"v1","kind":"frame","width":10,"height":10,"component":{}},
            "v2":{"id":"v2","kind":"frame","width":10,"height":10,"component":{}},
            "b-bad":{"id":"b-bad","kind":"frame","width":10,"height":10,"componentSet":true,"children":["v3","plain"]},
            "v3":{"id":"v3","kind":"frame","width":10,"height":10,"component":{}},
            "plain":{"id":"plain","kind":"rectangle","width":10,"height":10},
            "c-dup":{"id":"c-dup","kind":"frame","width":10,"height":10,"componentSet":true,"children":["v1","v4"]},
            "v4":{"id":"v4","kind":"frame","width":10,"height":10,"component":{}}
        }})).unwrap();
    let sets = component_set_index(&doc);
    for id in doc.nodes.keys().map(String::as_str).chain(["missing"]) {
        let indexed = sets.get(id).copied().map(|n| n.id.as_str());
        let scanned = component_set_of(&doc, id).map(|n| n.id.as_str());
        assert_eq!(indexed, scanned, "{id}");
    }
    assert_eq!(sets.get("v1").map(|n| n.id.as_str()), Some("a-set"));
    assert_eq!(sets.get("v2").map(|n| n.id.as_str()), Some("a-set"));
    assert!(!sets.contains_key("v3"));
}

fn component_document() -> Document {
    serde_json::from_value(json!({"schemaVersion":15,"id":"d","name":"source",
        "fdCompatibility":{"contractVersion":1,"requiredCapabilities":[],"extensions":{"org.futureox.test/inert":{"text":"retained metadata","value":-0.0}}},
        "pages":[{"id":"p","name":"p","children":["master","instance"],"background":"#ffffff"}],
        "nodes":{
            "master":{"id":"master","kind":"frame","width":100,"height":40,"children":["label"],"component":{}},
            "label":{"id":"label","kind":"text","text":"source text","width":100,"height":40},
            "instance":{"id":"instance","kind":"frame","width":100,"height":40,"instance":{"componentId":"master","overrides":{"label":{"text":"override text"}}}}
        }})).unwrap()
}

fn wrapped_rectangle_document() -> Document {
    serde_json::from_value(json!({"schemaVersion":15,"id":"wrapped","name":"wrapped rectangle",
        "pages":[{"id":"p","name":"p","children":["master","instance"],"background":"#ffffff"}],
        "nodes":{
            "master":{"id":"master","kind":"frame","width":120,"height":80,"children":["rect"],"fills":[],"component":{}},
            "rect":{"id":"rect","kind":"rectangle","componentKey":"rect","width":120,"height":80,"fills":[
                {"id":"source","kind":"solid","color":"#D9D9D9","opacity":1,"visible":true,"angle":90,
                 "stops":[{"offset":0,"color":"#D9D9D9"},{"offset":1,"color":"#f5b8dc"}],"fit":"cover","blend":"normal"}]},
            "instance":{"id":"instance","kind":"frame","width":120,"height":80,"transform":[1,0,0,1,200,10],
                "fills":[],"instance":{"componentId":"master","overrides":{},"propertyValues":{}}}
        }})).unwrap()
}

fn gradient_paints() -> serde_json::Value {
    json!([
        {"id":"one","kind":"solid","color":"#818CF8","opacity":1,"visible":false,"angle":90,
         "stops":[{"offset":0,"color":"#818CF8"},{"offset":1,"color":"#f5b8dc"}],"fit":"cover","blend":"normal"},
        {"id":"two","kind":"solid","color":"#FFFFFF","opacity":1,"visible":false,"angle":90,
         "stops":[{"offset":0,"color":"#FFFFFF"},{"offset":1,"color":"#f5b8dc"}],"fit":"cover","blend":"normal"},
        {"id":"three","kind":"linear","color":"#818CF8","opacity":1,"visible":true,"angle":90,
         "stops":[{"offset":0,"color":"#818CF8"},{"offset":1,"color":"#F5B8DC"}],"fit":"cover","blend":"normal"}
    ])
}

fn resolved_instance_child(doc: &Document) -> &Node {
    doc.nodes
        .values()
        .find(|node| {
            node.instance_origin
                .as_ref()
                .is_some_and(|origin| origin.owner == "instance")
        })
        .expect("instance child")
}

#[test]
fn instance_root_fill_override_replaces_a_wrapped_full_bleed_rectangle_fill() {
    let mut doc = wrapped_rectangle_document();
    doc.nodes
        .get_mut("instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .entry("$root".into())
        .or_default()
        .insert("fills".into(), gradient_paints());
    doc.validate().unwrap();
    resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    let instance = &doc.nodes["instance"];
    assert!(
        instance
            .fills
            .iter()
            .any(|paint| paint.visible && paint.kind == "linear"),
        "the enabled root gradient remains the instance paint"
    );
    assert!(
        resolved_instance_child(&doc).fills.is_empty(),
        "the wrapped source rectangle must not repaint its inherited color above the override"
    );
}

#[test]
fn wrapped_rectangle_keeps_its_fill_without_a_root_override() {
    let mut doc = wrapped_rectangle_document();
    doc.validate().unwrap();
    resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    assert!(doc.nodes["instance"].fills.is_empty());
    let child = resolved_instance_child(&doc);
    assert_eq!(child.fills.len(), 1);
    assert_eq!(child.fills[0].color, "#D9D9D9");
}

#[test]
fn root_fill_override_does_not_replace_a_partial_rectangle() {
    let mut doc = wrapped_rectangle_document();
    doc.nodes.get_mut("rect").unwrap().width = 40.;
    doc.nodes
        .get_mut("instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .entry("$root".into())
        .or_default()
        .insert("fills".into(), gradient_paints());
    doc.validate().unwrap();
    resolve(&mut doc).unwrap();
    let child = resolved_instance_child(&doc);
    assert_eq!(
        child.fills.len(),
        1,
        "a rectangle that is not full-bleed keeps its own fill"
    );
}

#[test]
fn resident_budget_matches_full_serialization_for_instance_replacements() {
    let mut source = component_document();
    for text in [
        "override text",
        "中文 \" \\ 😀",
        "a much longer replacement value",
    ] {
        source
            .nodes
            .get_mut("instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .get_mut("label")
            .unwrap()
            .insert("text".into(), serde_json::json!(text));
        let mut reference = source.clone();
        resolve(&mut reference).unwrap();
        let mut actual = source.clone();
        let bytes = crate::editing::serialized_size(&actual).unwrap();
        resolve_roots_budgeted(
            &mut actual,
            Some(&BTreeSet::from(["instance".into()])),
            Some(bytes),
        )
        .unwrap();
        assert_eq!(
            serde_json::to_vec(&actual).unwrap(),
            serde_json::to_vec(&reference).unwrap()
        );
        source = actual;
    }
}

#[test]
fn native_source_component_policy_avoids_unbounded_byte_measurement_with_exact_output() {
    let source = component_document();
    source.validate().unwrap();
    let mut ordinary = source.clone();
    COMPONENT_BYTE_MEASUREMENTS.with(|count| count.set(0));
    resolve(&mut ordinary).unwrap();
    check_budget(&ordinary).unwrap();
    assert!(
        COMPONENT_BYTE_MEASUREMENTS.with(|count| count.get()) > 0,
        "ordinary byte admission remains active"
    );
    let mut native = source.clone();
    crate::capacity::with_source_storage_scope(true, || {
        COMPONENT_BYTE_MEASUREMENTS.with(|count| count.set(0));
        resolve(&mut native).unwrap();
        check_budget(&native).unwrap();
        assert_eq!(
            COMPONENT_BYTE_MEASUREMENTS.with(|count| count.get()),
            0,
            "an already-unbounded private source policy must not serialize the document just to measure it"
        );
    });
    assert_eq!(native, ordinary);
    assert_eq!(
        serde_json::to_vec(&native).unwrap(),
        serde_json::to_vec(&ordinary).unwrap()
    );
    assert!(
        native
            .nodes
            .values()
            .any(|n| n.instance_origin.is_some() && n.text == "override text")
    );
    assert_eq!(native.fd_compatibility, source.fd_compatibility);
}

#[test]
fn native_source_component_policy_keeps_validation_and_atomic_failure() {
    let mut invalid = component_document();
    invalid
        .nodes
        .get_mut("instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .component_id = "missing".into();
    let before = invalid.clone();
    crate::capacity::with_source_storage_scope(true, || assert!(resolve(&mut invalid).is_err()));
    assert_eq!(invalid, before);
    assert!(!crate::capacity::native_source_storage());
}

#[test]
fn borrowed_result_view_serializes_exact_document_bytes_and_budget_boundaries() {
    let source: Document = serde_json::from_value(json!({
        "schemaVersion":15, "id":"d", "name":"metadata \\ \" 😀",
        "fdCompatibility":{"contractVersion":1,"requiredCapabilities":[],"extensions":{
            "test.snapshot":{"nodes":{"keep":"metadata, not the scene node map"},"value":-0.0}
        }},
        "designSystem":{},
        "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["stay","old","replace"]}],
        "nodes":{
            "stay":{"id":"stay","kind":"rectangle","width":10,"height":20,"text":"unchanged"},
            "old":{"id":"old","kind":"rectangle","width":10,"height":20},
            "replace":{"id":"replace","kind":"text","width":10,"height":20,"text":"old text"}
        }
    })).unwrap();
    let before = source.clone();
    let mut nodes: BTreeMap<_, _> = source
        .nodes
        .iter()
        .map(|(id, node)| (id.clone(), Cow::Borrowed(node)))
        .collect();
    nodes.remove("old");
    let mut changed = source.nodes["replace"].clone();
    changed.text = "new text, with \\ \" and 中文".into();
    nodes.insert(changed.id.clone(), Cow::Owned(changed));
    let mut added = source.nodes["old"].clone();
    added.id = "new\\\"😀".into();
    nodes.insert(added.id.clone(), Cow::Owned(added));
    for empty in [false, true] {
        if empty {
            nodes.clear();
        }
        let view = ResolvedDocument {
            document: &source,
            nodes: &nodes,
        };
        let mut materialized = source.clone();
        materialized.nodes = nodes
            .iter()
            .map(|(id, node)| (id.clone(), node.as_ref().clone()))
            .collect();
        let expected = serde_json::to_vec(&materialized).unwrap();
        assert_eq!(serde_json::to_vec(&view).unwrap(), expected);
        assert_eq!(encoded_len(&view, expected.len()).unwrap(), expected.len());
        assert!(encoded_len(&view, expected.len() - 1).is_err());
    }
    assert_eq!(
        source, before,
        "serializing staged replacements never modifies the read source"
    );
}

#[test]
fn dev_status_stays_on_the_authored_frame_and_round_trips() {
    let mut doc = component_document();
    doc.nodes.get_mut("label").unwrap().dev_status = Some("ready".into());
    assert!(
        doc.validate().is_err(),
        "text cannot carry a delivery status"
    );
    doc.nodes.get_mut("label").unwrap().dev_status = None;
    doc.nodes.get_mut("master").unwrap().dev_status = Some("ready".into());
    assert!(
        doc.validate().is_err(),
        "schema 15 cannot store a delivery status"
    );
    doc.schema_version = 37;
    doc.nodes.get_mut("master").unwrap().dev_status = Some("later".into());
    assert!(
        doc.validate().is_err(),
        "unknown delivery status is rejected"
    );
    doc.nodes.get_mut("master").unwrap().dev_status = Some("ready".into());
    doc.nodes.get_mut("instance").unwrap().dev_status = Some("completed".into());
    doc.validate().unwrap();
    resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.nodes["master"].dev_status.as_deref(), Some("ready"));
    assert_eq!(
        doc.nodes["instance"].dev_status.as_deref(),
        Some("completed")
    );
    assert!(
        doc.nodes
            .values()
            .filter(|node| node.instance_origin.is_some())
            .all(|node| node.dev_status.is_none())
    );
    let bytes = crate::binfmt::encode_authored_json(&serde_json::to_string(&doc).unwrap()).unwrap();
    let restored: serde_json::Value =
        serde_json::from_str(&crate::binfmt::decode_authored_json(&bytes).unwrap()).unwrap();
    assert_eq!(restored["schemaVersion"], 37);
    assert_eq!(restored["nodes"]["master"]["devStatus"], "ready");
    assert_eq!(restored["nodes"]["instance"]["devStatus"], "completed");
    assert!(restored["nodes"]["label"].get("devStatus").is_none());
}

#[test]
fn instance_preserves_placement_mask_chain_without_inheriting_master_chain() {
    use crate::scene::MaskChain;
    let mut doc = component_document();
    doc.nodes.get_mut("instance").unwrap().mask_chain = Some(MaskChain::Break);
    resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.nodes["master"].mask_chain, None);
    assert_eq!(doc.nodes["instance"].mask_chain, Some(MaskChain::Break));

    let mut master_chained = component_document();
    master_chained.nodes.get_mut("master").unwrap().mask_chain = Some(MaskChain::Break);
    master_chained.nodes.get_mut("instance").unwrap().mask_chain = None;
    let bytes = crate::editing::serialized_size(&master_chained).unwrap();
    resolve_roots_budgeted(
        &mut master_chained,
        Some(&BTreeSet::from(["instance".into()])),
        Some(bytes),
    )
    .unwrap();
    assert_eq!(
        master_chained.nodes["master"].mask_chain,
        Some(MaskChain::Break)
    );
    assert_eq!(master_chained.nodes["instance"].mask_chain, None);
}

#[test]
fn instance_supports_repeat_override_and_can_clear_master_repeat() {
    let mut doc = component_document();
    doc.schema_version = 15;
    let rep = json!({
        "count": 3,
        "translation": {"x": 40.0, "y": 0.0},
        "pivot": {"x": 0.0, "y": 0.0},
        "rotation": 0.0,
        "scale": {"x": 1.0, "y": 1.0}
    });
    doc.nodes
        .get_mut("instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .entry("$root".into())
        .or_default()
        .insert("repeat".into(), rep.clone());
    resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    assert_eq!(
        doc.nodes["instance"].repeat.as_ref().map(|r| r.count),
        Some(3)
    );
    assert!(doc.nodes["master"].repeat.is_none());

    // Master has repeat(count=3), instance clears it with `$root.repeat = null`.
    let mut master_rep_doc = component_document();
    master_rep_doc.schema_version = 15;
    master_rep_doc.nodes.get_mut("master").unwrap().repeat =
        Some(Box::new(serde_json::from_value(rep).unwrap()));
    master_rep_doc
        .nodes
        .get_mut("instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .entry("$root".into())
        .or_default()
        .insert("repeat".into(), Value::Null);
    resolve(&mut master_rep_doc).unwrap();
    master_rep_doc.validate().unwrap();
    assert_eq!(
        master_rep_doc.nodes["master"]
            .repeat
            .as_ref()
            .map(|r| r.count),
        Some(3)
    );
    assert!(master_rep_doc.nodes["instance"].repeat.is_none());
}

fn shared_set_document(instances: usize) -> Document {
    let mut nodes = serde_json::Map::new();
    nodes.insert(
        "set".into(),
        json!({
            "id": "set", "name": "Set", "kind": "section", "width": 300, "height": 120,
            "componentSet": true, "children": ["v1", "v2"],
            "componentSetProperties": {
                "caption": {
                    "name": "Caption", "kind": "text", "targetKey": "title",
                    "variantTargets": {"v1": ["title", "sub"], "v2": ["title"]},
                    "defaultValue": "Default"
                }
            }
        }),
    );
    nodes.insert(
        "v1".into(),
        json!({
            "id": "v1", "name": "State=Primary", "kind": "frame", "width": 120, "height": 40,
            "children": ["title1", "sub1"],
            "component": {"variants": {"State": "Primary"}}
        }),
    );
    nodes.insert(
        "title1".into(),
        json!({"id":"title1","name":"Title","kind":"text","componentKey":"title","width":100,"height":20,"text":"Primary title"}),
    );
    nodes.insert(
        "sub1".into(),
        json!({"id":"sub1","name":"Sub","kind":"text","componentKey":"sub","width":100,"height":20,"text":"Primary sub"}),
    );
    nodes.insert(
        "v2".into(),
        json!({
            "id": "v2", "name": "State=Secondary", "kind": "frame", "width": 120, "height": 40,
            "children": ["title2"],
            "component": {"variants": {"State": "Secondary"}}
        }),
    );
    nodes.insert(
        "title2".into(),
        json!({"id":"title2","name":"Title","kind":"text","componentKey":"title","width":100,"height":20,"text":"Secondary title"}),
    );
    let mut children: Vec<String> = vec!["set".into()];
    for i in 0..instances {
        let id = format!("instance-{i:04}");
        let mut instance = json!({
            "id": id, "name": id, "kind": "frame", "width": 120, "height": 40,
            "instance": {"componentId": "v1"}
        });
        if i % 7 != 0 {
            instance["instance"]["propertyValues"] = json!({"caption": format!("Instance {i}")});
        }
        if i % 11 == 0 {
            instance["instance"]["overrides"] = json!({"title": {"text": format!("Local {i}")}});
        }
        nodes.insert(id.clone(), instance);
        children.push(id);
    }
    serde_json::from_value(json!({
        "schemaVersion": 15, "id": "shared-set", "name": "shared set",
        "pages": [{"id": "page", "name": "page", "background": "#ffffff", "children": children}],
        "nodes": nodes
    }))
    .unwrap()
}

#[test]
fn thousand_instance_shared_component_set_matches_linear_oracle() {
    let mut doc = shared_set_document(1_000);
    doc.validate().unwrap();

    // The index must agree with the retained linear scan for every node.
    let sets = component_set_index(&doc);
    for id in doc.nodes.keys().map(String::as_str) {
        assert_eq!(
            sets.get(id).map(|set| set.id.as_str()),
            component_set_of(&doc, id).map(|set| set.id.as_str()),
            "{id}"
        );
    }
    let validated = validated_templates(&doc).unwrap();
    for id in ["v1", "v2"] {
        let legacy_template = template_nodes(&doc, id).unwrap();
        assert_eq!(validated.templates[id], legacy_template);
        assert_eq!(validated.templates[id], template_nodes(&doc, id).unwrap());
        let legacy = effective_properties(&doc, id).unwrap();
        assert_eq!(
            effective_properties_indexed(&doc, &sets, id).unwrap(),
            legacy
        );
        assert_eq!(
            effective_properties_with_template(&doc, &validated.sets, &validated.templates[id], id)
                .unwrap(),
            legacy
        );
    }

    // The legacy lookup path is the oracle: template_nodes + effective_properties
    // followed by the authoritative property and local-override merge.
    let legacy_template = template_nodes(&doc, "v1").unwrap();
    let legacy_properties = effective_properties(&doc, "v1").unwrap();
    let mut expected = Vec::new();
    for i in 0..1_000 {
        let id = format!("instance-{i:04}");
        let spec = doc.nodes[&id].instance.as_ref().unwrap();
        let mut overrides = bound_overrides(
            &doc,
            &legacy_template,
            &legacy_properties,
            &spec.property_values,
            "",
        )
        .unwrap();
        let local: Overrides = spec
            .overrides
            .iter()
            .map(|(k, v)| (qualify("", k), v.clone()))
            .collect();
        merge(&mut overrides, &local);
        for target in ["title", "sub"] {
            let canonical = legacy_template
                .get(target)
                .and_then(|id| doc.nodes.get(*id))
                .map(key)
                .unwrap_or(target);
            expected.push((
                id.clone(),
                canonical.to_owned(),
                overrides[canonical]["text"].as_str().unwrap().to_owned(),
            ));
        }
    }

    COMPONENT_TEMPLATE_CALLS.with(|count| count.set(0));
    COMPONENT_SET_OF_CALLS.with(|count| count.set(0));
    resolve(&mut doc).unwrap();
    assert_eq!(
        COMPONENT_SET_OF_CALLS.with(|count| count.get()),
        0,
        "resolve must not run the linear component-set scan"
    );
    assert_eq!(
        COMPONENT_TEMPLATE_CALLS.with(|count| count.get()),
        2,
        "one template per shared variant, independent of the instance count"
    );

    let generated: BTreeMap<(String, String), String> = doc
        .nodes
        .values()
        .filter_map(|node| {
            let origin = node.instance_origin.as_deref()?;
            Some((
                (origin.owner.clone(), origin.key.clone()),
                node.text.clone(),
            ))
        })
        .collect();
    assert_eq!(generated.len(), 2_000);
    for (owner, path, text) in expected {
        assert_eq!(generated.get(&(owner, path)), Some(&text));
    }
}

#[test]
fn instances_without_a_component_set_keep_resolving_without_template_rebuilds() {
    let mut doc = component_document();
    let base = doc.nodes["instance"].clone();
    for i in 0..999 {
        let mut node = base.clone();
        let id = format!("extra-{i:04}");
        node.id = id.clone();
        node.name = id.clone();
        node.instance
            .as_mut()
            .unwrap()
            .overrides
            .get_mut("label")
            .unwrap()
            .insert("text".into(), json!(format!("extra {i}")));
        doc.nodes.insert(id.clone(), node);
        doc.pages[0].children.push(id);
    }
    doc.validate().unwrap();
    assert!(component_set_index(&doc).is_empty());
    for id in doc.nodes.keys().map(String::as_str) {
        assert!(component_set_of(&doc, id).is_none());
    }

    COMPONENT_TEMPLATE_CALLS.with(|count| count.set(0));
    COMPONENT_SET_OF_CALLS.with(|count| count.set(0));
    resolve(&mut doc).unwrap();
    assert_eq!(
        COMPONENT_SET_OF_CALLS.with(|count| count.get()),
        0,
        "documents without a componentSet must not run the linear scan"
    );
    assert_eq!(
        COMPONENT_TEMPLATE_CALLS.with(|count| count.get()),
        1,
        "the shared master template is built once for 1000 instances"
    );
    for i in 0..999 {
        let owner = format!("extra-{i:04}");
        let text = doc
            .nodes
            .values()
            .find(|node| {
                node.instance_origin
                    .as_ref()
                    .is_some_and(|origin| origin.owner == owner && origin.key == "label")
            })
            .expect("materialized label");
        assert_eq!(text.text, format!("extra {i}"));
    }
    let first = doc
        .nodes
        .values()
        .find(|node| {
            node.instance_origin
                .as_ref()
                .is_some_and(|origin| origin.owner == "instance" && origin.key == "label")
        })
        .expect("materialized label");
    assert_eq!(first.text, "override text");
}

#[test]
fn fig_page_export_carries_cross_page_variant_set_dependencies() {
    let mut doc = shared_set_document(1);
    doc.pages[0].children.retain(|id| id == "instance-0000");
    let page_b: crate::scene::Page = serde_json::from_value(json!({
        "id": "page-b", "name": "B", "background": "#ffffff",
        "children": ["set", "unrelated"]
    }))
    .unwrap();
    doc.pages.push(page_b);
    let unrelated: Node = serde_json::from_value(json!({
        "id": "unrelated", "name": "Unrelated", "kind": "rectangle",
        "width": 10, "height": 10
    }))
    .unwrap();
    doc.nodes.insert("unrelated".into(), unrelated);
    doc.validate().unwrap();

    let bytes = crate::fig::export_fig_page(doc, "page").expect("cross-page variant set export");
    let reopened = crate::fig::import_fig_native(&bytes).expect("page export reopens");
    reopened.validate().unwrap();
    assert!(
        reopened
            .nodes
            .values()
            .any(|node| node.component_set && node.name == "Set"),
        "the owning component set is a dependency root"
    );
    assert!(
        reopened
            .nodes
            .values()
            .any(|node| node.name == "State=Secondary")
    );
    assert!(
        reopened
            .nodes
            .values()
            .any(|node| node.text == "Secondary title"),
        "the unused sibling variant travels with its set"
    );
    assert!(
        reopened
            .nodes
            .values()
            .any(|node| node.text == "Primary sub"),
        "the shared alsoTargets layer travels with the variant"
    );
    assert!(
        reopened.nodes.values().all(|node| node.name != "Unrelated"),
        "unrelated content on the dependency page stays out"
    );
    let sources = reopened
        .pages
        .iter()
        .find(|page| page.name == "Component sources")
        .expect("cross-page dependency page");
    assert_eq!(
        sources.children.len(),
        1,
        "one deduplicated dependency root"
    );
    assert!(
        sources.children.iter().any(|id| reopened
            .nodes
            .get(id)
            .is_some_and(|node| node.component_set)),
        "the dependency root is the component set, not just its variant"
    );
}

#[test]
fn instance_placement_overrides_apply_path_text_brush_and_layout_grid_fields() {
    let line = json!({
        "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 10, "y": 0}],
        "edges": [{"id": "e", "from": "a", "to": "b"}], "fillRule": "nonzero"
    });
    let scaled_line = json!({
        "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 20, "y": 0}],
        "edges": [{"id": "e", "from": "a", "to": "b"}], "fillRule": "nonzero"
    });
    let square = json!({
        "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 10, "y": 0},
                     {"id": "c", "x": 10, "y": 10}, {"id": "d", "x": 0, "y": 10}],
        "edges": [{"id": "ab", "from": "a", "to": "b"}, {"id": "bc", "from": "b", "to": "c"},
                  {"id": "cd", "from": "c", "to": "d"}, {"id": "da", "from": "d", "to": "a"}],
        "fillRule": "nonzero"
    });
    let scaled_square = json!({
        "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 20, "y": 0},
                     {"id": "c", "x": 20, "y": 20}, {"id": "d", "x": 0, "y": 20}],
        "edges": [{"id": "ab", "from": "a", "to": "b"}, {"id": "bc", "from": "b", "to": "c"},
                  {"id": "cd", "from": "c", "to": "d"}, {"id": "da", "from": "d", "to": "a"}],
        "fillRule": "nonzero"
    });
    let brush = |source: &serde_json::Value, width: f64, spacing: f64, scatter: f64| {
        json!({
            "source": source, "mode": "scatter", "width": width, "spacing": spacing, "seed": 1,
            "rotation": 0.0, "rotationVariance": 0.0, "scaleVariance": 0.0, "scatter": scatter,
            "followTangent": true
        })
    };
    let grid = |gutter: f64, margin: f64| {
        json!({
            "axis": "column", "count": 4, "gutter": gutter, "margin": margin,
            "color": "#ff0000", "visible": true, "opacity": 0.1
        })
    };
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 43, "id": "d", "name": "placement overrides",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["main", "instance"]}],
        "nodes": {
            "main": {"id": "main", "kind": "frame", "width": 120, "height": 120, "fills": [],
                "children": ["offset", "text", "brush", "grid"], "component": {},
                "layoutGrid": grid(8.0, 4.0)},
            "offset": {"id": "offset", "kind": "vector", "componentKey": "offset", "width": 20, "height": 20,
                "network": square, "pathOffset": 4.0},
            "text": {"id": "text", "kind": "text", "componentKey": "text", "width": 40, "height": 20,
                "text": "Hi", "fontSize": 12,
                "textPath": {"network": line, "offset": 5.0, "normal": 3.0, "reverse": false}},
            "brush": {"id": "brush", "kind": "vector", "componentKey": "brush", "width": 20, "height": 20,
                "network": line, "vectorBrush": brush(&square, 16.0, 24.0, 2.0)},
            "grid": {"id": "grid", "kind": "frame", "componentKey": "grid", "width": 60, "height": 60,
                "fills": [], "children": [], "layoutGrid": grid(8.0, 4.0)},
            "instance": {"id": "instance", "kind": "frame", "width": 120, "height": 120,
                "transform": [1, 0, 0, 1, 200, 0],
                "instance": {"componentId": "main", "propertyValues": {}, "overrides": {
                    "offset": {"pathOffset": 8.0},
                    "text": {"textPath": {"network": scaled_line, "offset": 10.0, "normal": 6.0, "reverse": false}},
                    "brush": {"vectorBrush": brush(&scaled_square, 32.0, 48.0, 4.0)},
                    "grid": {"layoutGrid": grid(16.0, 8.0)},
                    "$root": {"layoutGrid": grid(16.0, 8.0)}
                }}}
        }
    })).unwrap();
    doc.validate().unwrap();
    resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    let child = |key: &str| {
        doc.nodes
            .values()
            .find(|n| {
                n.instance_origin
                    .as_ref()
                    .is_some_and(|o| o.owner == "instance" && o.key == key)
            })
            .unwrap()
    };
    assert_eq!(child("offset").path_offset, 8.);
    let text_path = child("text").text_path.as_ref().expect("textPath override");
    assert_eq!(text_path.offset, 10.);
    assert_eq!(text_path.normal, 6.);
    assert_eq!(text_path.network.vertices[1].x, 20.);
    let applied_brush = child("brush")
        .vector_brush
        .as_ref()
        .expect("vectorBrush override");
    assert_eq!(applied_brush.width, 32.);
    assert_eq!(applied_brush.spacing, 48.);
    assert_eq!(applied_brush.scatter, 4.);
    assert_eq!(applied_brush.source.vertices[1].x, 20.);
    let child_grid = child("grid")
        .layout_grid
        .as_ref()
        .expect("child layoutGrid override");
    assert_eq!(
        (child_grid.gutter, child_grid.margin, child_grid.count),
        (16., 8., 4)
    );
    let root_grid = doc.nodes["instance"]
        .layout_grid
        .as_ref()
        .expect("root layoutGrid override");
    assert_eq!(
        (root_grid.gutter, root_grid.margin, root_grid.count),
        (16., 8., 4)
    );
}
