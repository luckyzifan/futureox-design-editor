use super::{Fixture, INDEX_REBUILDS, call, request};
use futureox_design_kernel::facet::sample_node;
use serde_json::{Value, json};
use std::{fs, sync::atomic::AtomicBool};

const ROOT: &str = "20000000-0000-4000-8000-000000000001";
const CHILD: &str = "20000000-0000-4000-8000-000000000002";
const COLD: &str = "20000000-0000-4000-8000-000000000003";
const WORKING: &str = "20000000-0000-4000-8000-000000000099";

// The multi-GiB fixture must pass the same design-root admission as a
// normal file. Keep its giant opaque value outside the projected node.
pub(super) fn padded_head() -> Vec<u8> {
    let mut layer = sample_node(ROOT, "rectangle");
    layer.name = "before".into();
    let source = json!({"schemaVersion":1,"n":-0.0,"name":"Large",
        "id":"20000000-0000-4000-8000-000000000020",
        "pages":[{"id":"20000000-0000-4000-8000-000000000004","name":"Page","children":[ROOT],"background":"#ffffff"}],
        "nodes":{(ROOT):layer}});
    let mut prefix = serde_json::to_vec(&source).unwrap();
    assert_eq!(prefix.pop(), Some(b'}'));
    prefix.extend_from_slice(br#","payload":""#);
    prefix
}

pub(super) fn edit_padded_source(f: &Fixture, status: &Value) -> (Value, super::Span) {
    let catalog = call(f, status, "large.children", json!({"canvasOnly":true}));
    assert_eq!(catalog["total"], 1);
    let key = &catalog["items"][0]["key"];
    let name_span = super::field_span(f, key.as_str().unwrap(), "name");
    let read = call(f, status, "large.read", json!({"key":key}));
    let changed = read["json"].as_str().unwrap().replace("before", "during");
    let status = call(
        f,
        status,
        "large.apply",
        json!({
            "key":key,"json":changed,"expectedHash":read["hash"],"requestId":"five-gib-edit"
        }),
    );
    let selected = call(
        f,
        &status,
        "large.project",
        json!({"key":key,"workingDocumentId":WORKING}),
    );
    assert_eq!(selected["nodes"], 1);
    assert!(selected["json"].as_str().unwrap().contains("during"));
    INDEX_REBUILDS.set(0);
    let status = call(
        f,
        &status,
        "large.commitCanvas",
        delta(key, ROOT, json!({"name":"after!"})),
    );
    assert_eq!(INDEX_REBUILDS.get(), 0);
    (status, name_span)
}

fn open(f: &Fixture) -> (Value, String) {
    let mut root = sample_node(ROOT, "frame");
    root.children = vec![CHILD.into()];
    let mut child = json!(sample_node(CHILD, "rectangle"));
    child.as_object_mut().unwrap().remove("locked");
    // The first and third edits replace existing spans. The second
    // inserts an omitted default by reindexing only this node.
    child["transform"] = json!([1, 0, 0, 1, 20, 4]);
    child["opacity"] = json!(0.5);
    child["opaque"] = json!({"keep": -0.0});
    let mut cold = json!(sample_node(COLD, "rectangle"));
    cold["coldPayload"] = json!("x".repeat(2 * 1024 * 1024 + 1));
    let contents = json!({"schemaVersion":1,"id":"20000000-0000-4000-8000-000000000020","name":"source",
        "pages":[{"id":"20000000-0000-4000-8000-000000000004","name":"Page","children":[ROOT,COLD],"background":"#ffffff"}],
        "nodes":{(ROOT):root,(CHILD):child,(COLD):cold}});
    let path = f.root.join("workset.json");
    fs::write(&path, serde_json::to_vec(&contents).unwrap()).unwrap();
    let status = f.open(path);
    let slot = f.sessions.current.write().unwrap();
    let rows = &slot.as_ref().unwrap().parts[0].index.entries;
    let key = format!("0:{}", rows.iter().position(|row| row.id == ROOT).unwrap());
    (status, key)
}

fn delta(key: &Value, id: &str, fields: Value) -> Value {
    let patch = json!(["futureox.large-properties.v1", {
        "workingDocumentId":WORKING,"nodeId":id,"set":fields
    }]);
    json!({"key":key,"json":patch.to_string(),"requestId":"property-edit"})
}

#[test]
fn repeated_local_edits_reopen_undo_and_preserve_cold_source_without_global_reindex() {
    let f = Fixture::new();
    let (status, key) = open(&f);
    let selected = call(
        &f,
        &status,
        "large.project",
        json!({"key":key,"workingDocumentId":WORKING}),
    );
    assert_eq!(selected["nodes"], 2);
    assert!(!selected["json"].as_str().unwrap().contains("coldPayload"));
    let rows = || {
        let slot = f.sessions.current.write().unwrap();
        slot.as_ref().unwrap().parts[0].index.entries.as_ptr()
    };
    let initial_rows = rows();
    INDEX_REBUILDS.set(0);
    let first = call(
        &f,
        &status,
        "large.commitCanvas",
        delta(
            &selected["key"],
            CHILD,
            json!({"width":113.25,"name":"移动 🔧","transform":[1,0,0,1,-7,3]}),
        ),
    );
    assert_eq!(rows(), initial_rows);
    let renamed = call(
        &f,
        &first,
        "large.children",
        json!({"canvasOnly":true, "query":"移动"}),
    );
    assert_eq!(renamed["items"][0]["id"], CHILD);
    let second = call(
        &f,
        &first,
        "large.commitCanvas",
        delta(&first["key"], CHILD, json!({"locked":true})),
    );
    let rebound_rows = rows();
    let third = call(
        &f,
        &second,
        "large.commitCanvas",
        delta(&second["key"], CHILD, json!({"opacity":0.375})),
    );
    assert_eq!(rows(), rebound_rows);
    assert_eq!(INDEX_REBUILDS.get(), 0);
    assert_eq!(third["revision"], 3);
    let path = f.root.join("saved.json");
    call(&f, &third, "large.export", json!({"path":path}));
    let raw = fs::read_to_string(path).unwrap();
    assert!(raw.contains("-0.0"));
    let decoded: Value = serde_json::from_str(&raw).unwrap();
    let edited = &decoded["nodes"][CHILD];
    assert_eq!(edited["width"], 113.25);
    assert_eq!(edited["name"], "移动 🔧");
    assert_eq!(edited["transform"][4].as_f64(), Some(-7.0));
    assert_eq!(edited["locked"], true);
    assert_eq!(edited["opacity"], 0.375);
    assert_eq!(
        decoded["nodes"][COLD]["coldPayload"]
            .as_str()
            .unwrap()
            .len(),
        2 * 1024 * 1024 + 1
    );
    let undo = call(&f, &third, "large.undo", json!({"requestId":"undo"}));
    let again = call(
        &f,
        &undo,
        "large.project",
        json!({"key":key,"workingDocumentId":WORKING}),
    );
    let doc: Value = serde_json::from_str(again["json"].as_str().unwrap()).unwrap();
    assert_eq!(doc["nodes"][CHILD]["locked"], true);
    assert_ne!(doc["nodes"][CHILD]["opacity"], 0.375);
}

#[test]
fn rejects_stale_and_out_of_scope_edits_without_losing_the_active_projection() {
    let f = Fixture::new();
    let (status, key) = open(&f);
    let selected = call(
        &f,
        &status,
        "large.project",
        json!({"key":key,"workingDocumentId":WORKING}),
    );
    let key = &selected["key"];
    let valid = delta(key, CHILD, json!({"width":91}));
    let mut stale = valid.clone();
    stale["json"] = json!(valid["json"].as_str().unwrap().replace(WORKING, "wrong"));
    let mut duplicate = valid.clone();
    duplicate["json"] = json!(
        valid["json"]
            .as_str()
            .unwrap()
            .replace("\"width\":91", "\"width\":91,\"width\":92")
    );
    for invalid in [
        stale,
        duplicate,
        delta(key, COLD, json!({"visible":false})),
        delta(key, CHILD, json!({"width":-1})),
        delta(key, CHILD, json!({"id":"another-id"})),
        delta(key, CHILD, json!({"opacity":null})),
        delta(key, ROOT, json!({"children":[]})),
        delta(key, CHILD, json!({"locked":1})),
    ] {
        assert!(
            f.sessions
                .dispatch(
                    "large.commitCanvas",
                    request(&status, invalid),
                    &AtomicBool::new(false)
                )
                .is_err()
        );
    }
    assert!(
        f.sessions
            .dispatch(
                "large.commitCanvas",
                request(&status, valid.clone()),
                &AtomicBool::new(true)
            )
            .is_err()
    );
    let committed = call(&f, &status, "large.commitCanvas", valid.clone());
    assert_eq!(committed["revision"], 1);
    assert!(
        f.sessions
            .dispatch(
                "large.commitCanvas",
                request(&status, valid),
                &AtomicBool::new(false)
            )
            .is_err()
    );
}

#[test]
fn canvas_lists_direct_nodes_before_pagination_and_filters_metadata() {
    let f = Fixture::new();
    let (status, key) = open(&f);
    let page = call(
        &f,
        &status,
        "large.children",
        json!({"canvasOnly":true, "limit":1}),
    );
    assert_eq!(page["total"], 3);
    assert_eq!(page["items"][0]["key"], key);
    assert_eq!(page["hasMore"], true);
    let second = call(
        &f,
        &status,
        "large.children",
        json!({"canvasOnly":true, "offset":1, "limit":1}),
    );
    assert_eq!(second["items"][0]["id"], CHILD);
    let query = call(
        &f,
        &status,
        "large.children",
        json!({"canvasOnly":true, "query": COLD}),
    );
    assert_eq!(query["items"][0]["id"], COLD);
    let generic = call(&f, &status, "large.children", json!({}));
    assert_eq!(generic["items"][0]["key"], "0:0");
    // Unknown source fields count against the trusted source allowance,
    // but stay out of the typed working set and survive a local edit.
    let chosen = call(
        &f,
        &status,
        "large.project",
        json!({"key":query["items"][0]["key"],"workingDocumentId":WORKING}),
    );
    assert_eq!(chosen["nodes"], 1);
    assert!(!chosen["json"].as_str().unwrap().contains("coldPayload"));
}

#[test]
fn multi_node_properties_are_one_atomic_revision_with_correct_shifted_offsets() {
    let f = Fixture::new();
    let (status, key) = open(&f);
    let selected = call(
        &f,
        &status,
        "large.project",
        json!({"key":key,"workingDocumentId":WORKING}),
    );
    let batch = |edits: Value| {
        json!({"key":selected["key"],"json":json!(["futureox.large-properties.v2",{
        "workingDocumentId":WORKING,"edits":edits
    }]).to_string(),"requestId":"batch"})
    };
    for invalid in [ROOT, COLD] {
        let bad = batch(
            json!([{"nodeId":ROOT,"set":{"name":"should never publish"}},{"nodeId":invalid,"set":{"width":33}}]),
        );
        assert!(
            f.sessions
                .dispatch(
                    "large.commitCanvas",
                    request(&status, bad),
                    &AtomicBool::new(false)
                )
                .is_err()
        );
    }
    INDEX_REBUILDS.set(0);
    let first = call(
        &f,
        &status,
        "large.commitCanvas",
        batch(json!([
            {"nodeId":ROOT,"set":{"width":9123.125,"name":"Parent with a longer name"}},
            {"nodeId":CHILD,"set":{"width":19,"name":"叶","transform":[1,0,0,1,111.5,-2.125]}}
        ])),
    );
    assert_eq!(first["revision"], 1);
    assert_eq!(INDEX_REBUILDS.get(), 0);
    let second = call(
        &f,
        &first,
        "large.commitCanvas",
        delta(&first["key"], CHILD, json!({"width":777.25})),
    );
    let path = f.root.join("batch.json");
    call(&f, &second, "large.export", json!({"path":path}));
    let saved: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(saved["nodes"][ROOT]["name"], "Parent with a longer name");
    assert_eq!(saved["nodes"][ROOT]["width"], 9123.125);
    assert_eq!(saved["nodes"][CHILD]["width"], 777.25);
    assert_eq!(saved["nodes"][CHILD]["transform"][4], 111.5);
    assert_eq!(saved["nodes"][CHILD]["name"], "叶");
    let back = call(&f, &second, "large.undo", json!({"requestId":"undo"}));
    let restored = call(&f, &back, "large.undo", json!({"requestId":"undo-again"}));
    let page = call(
        &f,
        &restored,
        "large.project",
        json!({"key":key,"workingDocumentId":WORKING}),
    );
    let doc: Value = serde_json::from_str(page["json"].as_str().unwrap()).unwrap();
    assert_ne!(doc["nodes"][ROOT]["width"], 9123.125);
    assert_ne!(doc["nodes"][CHILD]["name"], "叶");
}

#[test]
fn streamed_projection_is_sequential_versioned_and_released_before_edit() {
    let f = Fixture::new();
    let path = f.root.join("projection.json");
    let mut node = sample_node(ROOT, "frame");
    let mut nodes = json!({});
    for i in 10..30 {
        let id = format!("20000000-0000-4000-8000-{i:012}");
        let mut child = sample_node(&id, "rectangle");
        child.text = "设计🔧".repeat(22_000);
        nodes[&id] = json!(child);
        node.children.push(id);
    }
    nodes[ROOT] = json!(node);
    nodes[ROOT]["untouched"] = json!("🪐".repeat(1_100_000));
    let source = json!({"schemaVersion":1,"pages":[],"nodes":nodes});
    fs::write(&path, serde_json::to_vec(&source).unwrap()).unwrap();
    let status = f.open(path);
    let key =
        call(&f, &status, "large.children", json!({"canvasOnly":true}))["items"][0]["key"].clone();
    let req = json!({"key":key,"workingDocumentId":WORKING});
    let meta = call(&f, &status, "large.project", req);
    let size = meta["bytes"].as_u64().unwrap() as usize;
    assert!(size > 4 * 1024 * 1024 && meta.get("json").is_none());
    let chunk = |offset: usize| json!({"key":key,"workingDocumentId":WORKING,"expectedHash":meta["hash"],"offset":offset});
    for field in ["key", "workingDocumentId", "expectedHash", "offset"] {
        let mut invalid = chunk(0);
        invalid[field] = if field == "offset" {
            json!(20)
        } else {
            json!("stale")
        };
        assert!(
            f.sessions
                .dispatch(
                    "large.sceneRead",
                    request(&status, invalid),
                    &AtomicBool::new(false)
                )
                .is_err()
        );
    }
    let edit = delta(&key, ROOT, json!({"name":"changed"}));
    assert!(
        f.sessions
            .dispatch(
                "large.commitCanvas",
                request(&status, edit.clone()),
                &AtomicBool::new(false)
            )
            .is_err()
    );
    let mut data = Vec::new();
    while data.len() < size {
        let read = call(&f, &status, "large.sceneRead", chunk(data.len()));
        let piece = futureox_design_runtime::native_accel::canonical_base64_decode(
            read["data"].as_str().unwrap().as_bytes(),
        )
        .unwrap();
        assert!(!piece.is_empty() && piece.len() <= 512 * 1024);
        data.extend(piece);
    }
    assert_eq!(crate::hash(&data), meta["hash"]);
    assert!(
        f.sessions
            .dispatch(
                "large.sceneRead",
                request(&status, chunk(0)),
                &AtomicBool::new(false)
            )
            .is_err()
    );
    let first = call(&f, &status, "large.commitCanvas", edit);
    let mut projected: Value = serde_json::from_slice(&data).unwrap();
    projected["nodes"][ROOT]["name"] = json!("changed");
    projected["nodes"][ROOT]["text"] = json!("🪐".repeat(100));
    let second = call(
        &f,
        &first,
        "large.commitCanvas",
        json!({"key":first["key"],"json":projected.to_string(),"requestId":"large-full"}),
    );
    let exported = f.root.join("full.json");
    call(&f, &second, "large.export", json!({"path":exported}));
    let saved: Value = serde_json::from_slice(&fs::read(exported).unwrap()).unwrap();
    assert_eq!(
        saved["nodes"][ROOT]["untouched"].as_str().unwrap().len(),
        4_400_000
    );
    assert_eq!(
        saved["nodes"][ROOT]["text"],
        projected["nodes"][ROOT]["text"]
    );
    assert_eq!(saved["nodes"][ROOT]["name"], "changed");
}
