use super::*;
fn source() -> Document {
    serde_json::from_value(json!({"schemaVersion":2,"id":"doc","name":"source",
      "pages":[{"id":"page","name":"Page","children":["stage"],"background":"#ffffff"}],"nodes":{
      "stage":{"id":"stage","kind":"frame","width":300,"height":300,"children":["board"]},
      "board":{"id":"board","kind":"frame","width":120,"height":120,"clip":true,"transform":[0,1,-1,0,200,100],"children":["under","group"]},
      "under":{"id":"under","kind":"text","width":100,"height":100},
      "group":{"id":"group","kind":"group","width":40,"height":40,"transform":[1,0,0,1,10,15],"children":["label","lock"]},
      "label":{"id":"label","kind":"text","width":18,"height":10},
      "lock":{"id":"lock","kind":"text","width":40,"height":40,"locked":true}
    }})).unwrap()
}
#[test]
fn source_hit_follows_paint_hierarchy_and_returns_rotated_world_geometry() {
    let mut doc = source();
    let mut q = Query {
        document_id: "doc".into(),
        stage_id: "stage".into(),
        root_id: "board".into(),
        point: Point::new(180., 115.),
        zoom: 32.,
        deep: false,
    };
    let a = pick(&doc, &doc, &q).unwrap();
    assert_eq!(a["hit"]["nodeId"], "group");
    q.deep = true;
    let original = doc.clone();
    doc.nodes.get_mut("label").unwrap().kind = "group".into();
    let b = pick(&doc, &original, &q).unwrap();
    assert_eq!(b["hit"]["nodeId"], "label");
    assert_eq!(b["hit"]["corners"][1], json!({"x":185.,"y":128.}));
    doc.nodes.get_mut("group").unwrap().visible = false;
    assert_eq!(pick(&doc, &doc, &q).unwrap()["hit"]["nodeId"], "under");
    q.point = Point::new(90., 210.);
    assert_eq!(pick(&doc, &doc, &q).unwrap()["hit"]["nodeId"], "board");
    q.point = Point::new(202., 130.);
    assert_eq!(pick(&doc, &doc, &q).unwrap(), json!({"hit":null}));
    q.root_id = "label".into();
    assert_eq!(pick(&doc, &doc, &q).unwrap(), Value::Null);
}

fn mask_document(specs: &[(&str, bool, bool, bool, Option<&str>)]) -> Document {
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::with_capacity(specs.len());
    for (id, present, mask, visible, chain) in specs {
        children.push((*id).to_string());
        if !present {
            continue;
        }
        let mut node = json!({
            "id": id,
            "kind": "rectangle",
            "width": 10.,
            "height": 10.,
            "mask": mask,
            "visible": visible,
            "fills": [{"kind": "solid", "color": "#123456"}]
        });
        if let Some(chain) = chain {
            node["maskChain"] = json!(chain);
        }
        nodes.insert((*id).to_string(), node);
    }
    nodes.insert(
        "root".into(),
        json!({"id": "root", "kind": "frame", "width": 100., "height": 100., "children": children}),
    );
    nodes.insert(
        "stage".into(),
        json!({"id": "stage", "kind": "frame", "width": 300., "height": 300., "children": ["root"]}),
    );
    serde_json::from_value(json!({
        "schemaVersion": 2,
        "id": "doc",
        "name": "masks",
        "pages": [{"id": "page", "name": "Page", "children": ["stage"], "background": "#ffffff"}],
        "nodes": nodes
    }))
    .unwrap()
}

#[test]
fn active_masks_match_earlier_sibling_reference_for_all_mask_modes() {
    let specs = [
        ("m0", true, true, true, None),
        ("plain1", true, false, true, None),
        ("invisible_mask2", true, true, false, None),
        ("m3", true, true, true, None),
        ("m4", true, true, true, None),
        ("break_visible5", true, false, true, Some("break")),
        ("break_mask_visible6", true, true, true, Some("break")),
        ("m7", true, true, true, None),
        ("break_mask_invisible8", true, true, false, Some("break")),
        ("m9", true, true, true, None),
        ("break_invisible10", true, false, false, Some("break")),
        ("missing11", false, false, true, None),
        ("plain12", true, false, true, None),
        ("m13", true, true, true, None),
        ("missing14", false, true, true, None),
        ("target15", true, false, true, None),
        ("m16", true, true, true, None),
        ("invisible_plain17", true, false, false, None),
        ("target18", true, false, true, None),
    ];
    let doc = mask_document(&specs);
    let children = doc.nodes["root"].render_children();
    let actual = sibling_active_masks(&doc, children);
    let expected: Vec<Option<&Node>> = (0..children.len())
        .map(|index| {
            children[..index]
                .iter()
                .rev()
                .find_map(|earlier| {
                    let sibling = doc.nodes.get(earlier)?;
                    if sibling.mask_chain == Some(crate::scene::MaskChain::Break) {
                        return Some(None);
                    }
                    (sibling.mask && sibling.visible).then_some(Some(sibling))
                })
                .flatten()
        })
        .collect();
    assert_eq!(actual.len(), children.len());
    for (index, (actual, expected)) in actual.iter().zip(&expected).enumerate() {
        assert_eq!(
            actual.map(|node| node.id.as_str()),
            expected.map(|node| node.id.as_str()),
            "active mask at sibling {index}"
        );
    }
    let ids: Vec<Option<&str>> = actual
        .iter()
        .map(|mask| mask.map(|node| node.id.as_str()))
        .collect();
    assert_eq!(
        ids,
        vec![
            None,
            Some("m0"),
            Some("m0"),
            Some("m0"),
            Some("m3"),
            Some("m4"),
            None,
            None,
            Some("m7"),
            None,
            Some("m9"),
            None,
            None,
            None,
            Some("m13"),
            Some("m13"),
            Some("m13"),
            Some("m16"),
            Some("m16"),
        ]
    );

    let no_mask = mask_document(&[
        ("a", true, false, true, None),
        ("b", true, false, true, None),
        ("c", true, false, true, None),
    ]);
    let no_mask_children = no_mask.nodes["root"].render_children();
    let no_mask_masks = sibling_active_masks(&no_mask, no_mask_children);
    assert_eq!(no_mask_masks, vec![None, None, None]);
    let q = Query {
        document_id: "doc".into(),
        stage_id: "stage".into(),
        root_id: "root".into(),
        point: Point::new(5., 5.),
        zoom: 1.,
        deep: false,
    };
    assert_eq!(pick(&no_mask, &no_mask, &q).unwrap()["hit"]["nodeId"], "c");
}
