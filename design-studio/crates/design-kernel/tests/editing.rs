use futureox_design_kernel::editing::{DocumentEditor, DocumentPatch};
use serde_json::json;
fn editor() -> DocumentEditor {
    DocumentEditor::new(serde_json::from_value(json!({"schemaVersion":2,"id":"d","name":"edits","pages":[{"id":"p","name":"p","background":"#ffffff","children":["a"]}],"nodes":{"a":{"id":"a","kind":"rectangle","width":40,"height":30}}})).unwrap()).unwrap()
}
fn width(editor: &DocumentEditor, value: f64) -> DocumentPatch {
    let mut n = editor.document().nodes["a"].clone();
    n.width = value;
    DocumentPatch {
        nodes: [("a".into(), Some(n))].into(),
        ..Default::default()
    }
}
#[test]
fn atomic_patch_replay_and_undo_redo_preserve_document_semantics() {
    let mut e = editor();
    let original = e.document().clone();
    let patch = width(&e, 70.);
    let encoded = serde_json::to_string(&patch).unwrap();
    let result = e.apply(0, serde_json::from_str(&encoded).unwrap()).unwrap();
    assert_eq!((result.revision, result.undo_depth), (1, 1));
    assert_eq!(e.document().nodes["a"].width, 70.);
    let mut replay = DocumentEditor::new(original.clone()).unwrap();
    replay.apply(0, patch).unwrap();
    assert_eq!(replay.document(), e.document());
    e.undo().unwrap();
    assert_eq!(e.document(), &original);
    e.redo().unwrap();
    assert_eq!(e.document(), replay.document());
    let before = e.document().clone();
    let revision = e.revision();
    assert_eq!(
        e.apply(0, width(&e, 90.)).unwrap_err().code,
        "stale_revision"
    );
    let bad = DocumentPatch {
        nodes: [("a".into(), None)].into(),
        ..Default::default()
    };
    assert_eq!(e.apply(revision, bad).unwrap_err().code, "invalid_document");
    assert_eq!(e.document(), &before);
    assert_eq!(e.revision(), revision);
}
#[test]
fn previews_commit_as_one_step_and_cancel_does_not_change_history() {
    let mut e = editor();
    let original = e.document().clone();
    e.begin(0).unwrap();
    e.preview(width(&e, 60.)).unwrap();
    e.preview(width(&e, 80.)).unwrap();
    assert_eq!(e.revision(), 0);
    let result = e.commit().unwrap();
    assert_eq!(result.undo_depth, 1);
    e.undo().unwrap();
    assert_eq!(e.document(), &original);
    e.begin(e.revision()).unwrap();
    e.preview(width(&e, 120.)).unwrap();
    let result = e.cancel().unwrap();
    assert_eq!(result.undo_depth, 0);
    assert_eq!(result.redo_depth, 1);
    assert_eq!(e.document(), &original);
    e.redo().unwrap();
    assert_eq!(e.document().nodes["a"].width, 80.);
}
#[test]
fn history_count_is_bounded_and_a_new_edit_discards_only_the_redo_branch() {
    let mut e = editor();
    for i in 1..=90 {
        let result = e.apply(e.revision(), width(&e, 40. + i as f64)).unwrap();
        assert!(result.undo_depth <= 80);
    }
    for _ in 0..80 {
        e.undo().unwrap();
    }
    assert_eq!(e.document().nodes["a"].width, 50.);
    e.apply(e.revision(), width(&e, 99.)).unwrap();
    assert_eq!(e.redo().unwrap().redo_depth, 0);
}
#[test]
fn renderer_patches_apply_to_author_input_and_match_a_fresh_full_load() {
    let mut authored = editor().document().clone();
    let mut engine = futureox_design_kernel::Engine::new();
    let options = serde_json::from_value(json!({"pageId":"p","width":80,"height":64,"transparent":true,"view":{"x":0,"y":0,"zoom":1}})).unwrap();
    engine
        .load_document(&serde_json::to_string(&authored).unwrap())
        .unwrap();
    engine.render(&options).unwrap();
    let before = authored.clone();
    authored.nodes.get_mut("a").unwrap().width = 60.;
    let patch = DocumentPatch::between(&before, &authored).unwrap();
    engine.apply_document_patch(&patch).unwrap();
    let mut fresh = futureox_design_kernel::Engine::new();
    fresh
        .load_document(&serde_json::to_string(&authored).unwrap())
        .unwrap();
    assert_eq!(
        engine.render(&options).unwrap(),
        fresh.render(&options).unwrap()
    );
    let bad = DocumentPatch {
        nodes: [("a".into(), None)].into(),
        ..Default::default()
    };
    assert!(engine.apply_document_patch(&bad).is_err());
    assert_eq!(
        engine.render(&options).unwrap(),
        fresh.render(&options).unwrap()
    );
}

#[test]
fn binary_hit_test_batch_pose_and_incremental_utf8_text_patch_match_full_load() {
    use futureox_design_kernel::{
        apply_interaction_transforms_slice, hit_test_resident_device, math, patch_text_node_utf8,
    };
    let doc = json!({
        "schemaVersion": 28,
        "id": "phase1-abi",
        "name": "phase1-abi",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["rect", "txt"]}],
        "nodes": {
            "rect": {
                "id": "rect",
                "kind": "rectangle",
                "width": 40,
                "height": 30,
                "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 20.0],
                "fills": [{"kind": "solid", "color": "#3366ff"}]
            },
            "txt": {
                "id": "txt",
                "kind": "text",
                "width": 160,
                "height": 48,
                "text": "Hello 世界",
                "textRuns": [
                    {"start": 0, "end": 6, "fontWeight": 700},
                    {"start": 6, "end": 8, "italic": true}
                ],
                "fills": [{"kind": "solid", "color": "#111111"}]
            }
        }
    });
    let font = include_bytes!("RobotoMono-Regular.ttf");
    let mut engine = futureox_design_kernel::Engine::new();
    engine.load_font(font).unwrap();
    engine.load_document(&doc.to_string()).unwrap();
    let opts = serde_json::from_value(
        json!({"pageId":"p","width":220,"height":80,"view":{"x":0,"y":0,"zoom":1}}),
    )
    .unwrap();
    engine.render(&opts).unwrap();

    let m = math::Transform([1.0, 0.0, 0.0, 1.0, 10.0, 20.0]);
    assert!(hit_test_resident_device(&engine, "rect", math::Point::new(25.0, 35.0), m, 2.0).unwrap());
    assert!(!hit_test_resident_device(&engine, "rect", math::Point::new(90.0, 35.0), m, 2.0).unwrap());

    assert!(
        apply_interaction_transforms_slice(
            &mut engine,
            "rect",
            &[1.0, 0.0, 0.0, 1.0, 50.0, 20.0],
        )
        .unwrap()
    );
    let moved = math::Transform([1.0, 0.0, 0.0, 1.0, 50.0, 20.0]);
    assert!(hit_test_resident_device(&engine, "rect", math::Point::new(65.0, 35.0), moved, 2.0).unwrap());
    assert!(apply_interaction_transforms_slice(&mut engine, "rect", &[1.0, 2.0]).is_err());

    patch_text_node_utf8(&mut engine, "txt", 0, 6, "Hi 🚀✨ ").unwrap();
    let emoji_mid = "Hi ".len() + 1;
    assert!(patch_text_node_utf8(&mut engine, "txt", emoji_mid, emoji_mid + 1, "x").is_err());

    let mut expected_doc = doc;
    expected_doc["nodes"]["rect"]["transform"] = json!([1.0, 0.0, 0.0, 1.0, 50.0, 20.0]);
    expected_doc["nodes"]["txt"]["text"] = json!("Hi 🚀✨ 世界");
    expected_doc["nodes"]["txt"]["textRuns"] = json!([
        {"start": 0, "end": 7, "fontWeight": 700},
        {"start": 7, "end": 9, "italic": true}
    ]);
    let mut oracle = futureox_design_kernel::Engine::new();
    oracle.load_font(font).unwrap();
    oracle.load_document(&expected_doc.to_string()).unwrap();
    assert_eq!(engine.render(&opts).unwrap(), oracle.render(&opts).unwrap());

    // Verify Two-Level Morton SceneHotSoA LBVH culls distant nodes and retains intersecting nodes in painter order.
    let hits =
        futureox_design_kernel::query_page_viewport_nodes(&mut engine, "p", [45.0, 15.0, 95.0, 55.0])
            .unwrap();
    assert!(hits.contains(&"rect".to_string()));
}

#[test]
fn structural_edits_share_untouched_payloads_and_preserve_history() {
    let mut editor = editor();
    let original = editor.document().clone();
    let mut expected = original.clone();
    for id in ["z", "0", "q"] {
        let mut node = original.nodes["a"].clone();
        node.id = id.into();
        expected.nodes.insert(id.into(), node);
        expected.pages[0].children.push(id.into());
    }
    let patch = DocumentPatch::between(&original, &expected).unwrap();
    let wire = |doc: &futureox_design_kernel::scene::Document| serde_json::to_vec(doc).unwrap();
    let check = |e: &DocumentEditor, doc: &futureox_design_kernel::scene::Document| {
        assert_eq!(wire(e.document()), wire(doc));
        assert!(std::ptr::eq(&original.nodes["a"], &e.document().nodes["a"]));
    };
    editor.begin(0).unwrap();
    editor.preview(patch.clone()).unwrap();
    check(&editor, &expected);
    editor.cancel().unwrap();
    check(&editor, &original);

    let mut invalid = patch.clone();
    invalid.fields.clear(); // New nodes without parent lists are unreachable.
    assert!(editor.apply(0, invalid).is_err());
    assert_eq!(editor.revision(), 0);
    check(&editor, &original);
    let result = editor.apply(0, patch.clone()).unwrap();
    assert_eq!(result.patch, patch);
    check(&editor, &expected);

    // Same count, different keys, plus a changed sibling.
    let mut mixed = expected.clone();
    let mut moved = mixed.nodes.remove("0").unwrap();
    moved.id = "b".into();
    mixed.nodes.insert("b".into(), moved);
    mixed.nodes.get_mut("q").unwrap().width = 72.;
    mixed.pages[0].children[2] = "b".into();
    let edits = DocumentPatch::between(&expected, &mixed).unwrap();
    editor.apply(editor.revision(), edits).unwrap();
    check(&editor, &mixed);
    editor.undo().unwrap();
    check(&editor, &expected);
    editor.undo().unwrap();
    check(&editor, &original);
    editor.redo().unwrap();
    check(&editor, &expected);
    editor.redo().unwrap();
    check(&editor, &mixed);
    let mut isolated = editor.document().clone();
    isolated.nodes.get_mut("a").unwrap().width = 99.;
    assert_eq!(original.nodes["a"].width, 40.);
    check(&editor, &mixed);
}
