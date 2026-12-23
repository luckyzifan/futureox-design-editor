use super::{HEADER, MAX_BLOCK, MIN_BLOCK, THRESHOLD};
use crate::workspace::{RetentionPolicy, SCHEMA_VERSION, WorkspaceStore};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};

const ID: &str = "10000000-0000-4000-8000-000000000001";
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("futureox-blocks-{}", crate::unique_id()));
        fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }
    async fn open(&self) -> WorkspaceStore {
        WorkspaceStore::open(&self.0.join("workspace.sqlite3"))
            .await
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn document() -> Value {
    let mut state = 371u32;
    let data: String = (0..2 * THRESHOLD)
        .map(|_| {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            char::from(b'A' + ((state >> 24) % 26) as u8)
        })
        .collect();
    json!({"schemaVersion":6,"id":ID,"name":"large","nodes":{},
        "pages":[{"id":"10000000-0000-4000-8000-000000000002","name":"p","background":"#ffffff","children":[]}],
        "extensions":{"shape":[-0.0,1.23456789012345],"unknown":data},
        "fonts":{"a/~font":{"family":"Embedded","data":"QUJD".repeat(1024)}}})
}

async fn scalar(store: &WorkspaceStore, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql)
        .fetch_one(&store.sqlite().await)
        .await
        .unwrap()
}

#[tokio::test]
async fn delta_shares_shifted_tail_survives_reopen_prune_restore_and_purge() {
    let fixture = Fixture::new();
    let original = document();
    let store = fixture.open().await;
    let saved = store
        .commit(&original, None, "blocks-initial")
        .await
        .unwrap();
    assert_eq!(
        scalar(&store, "SELECT length(snapshot) FROM revisions").await,
        HEADER as i64
    );
    assert_eq!(scalar(&store, "SELECT count(*) FROM assets").await, 1);
    let before = scalar(&store, "SELECT sum(length(payload)) FROM snapshot_blocks").await;
    assert!(before >= 2 * THRESHOLD as i64);
    let delta = || serde_json::from_value(json!({"name":"longer name 大文档","nodes":{}})).unwrap();
    let edit = store
        .commit_delta(ID, 1, "blocks-edit", delta())
        .await
        .unwrap();
    assert_eq!(
        store
            .commit_delta(ID, 1, "blocks-edit", delta())
            .await
            .unwrap()
            .revision,
        edit.revision
    );
    let after = scalar(&store, "SELECT sum(length(payload)) FROM snapshot_blocks").await;
    assert!(after > before && after - before <= 2 * MAX_BLOCK as i64);
    eprintln!(
        "storage fixture envelope={before} new_payload={}",
        after - before
    );
    assert_eq!(
        store.read(ID, Some(1)).await.unwrap().entry.hash,
        saved.hash
    );
    store.label_revision(ID, 1, "anchor", None).await.unwrap();
    store.close().await;
    let store = fixture.open().await;
    store
        .set_retention_policy(RetentionPolicy {
            max_auto_revisions: 1,
            ..Default::default()
        })
        .unwrap();
    let mut changed = original.clone();
    changed["name"] = json!("longer name 大文档");
    assert_eq!(store.read(ID, None).await.unwrap().document, changed);
    let restored = store.restore(ID, 1, 2, "blocks-restore").await.unwrap();
    assert_eq!(restored.document, original);
    assert!(store.read(ID, Some(2)).await.is_err());
    assert_eq!(
        scalar(&store, "SELECT sum(length(payload)) FROM snapshot_blocks").await,
        before
    );
    let trashed = store.trash(ID, 3, "blocks-trash", true).await.unwrap();
    store
        .purge(ID, trashed.revision, "blocks-purge")
        .await
        .unwrap();
    for sql in [
        "SELECT count(*) FROM snapshot_blocks",
        "SELECT count(*) FROM revision_blocks",
        "SELECT count(*) FROM assets",
    ] {
        assert_eq!(scalar(&store, sql).await, 0);
    }
    store.close().await;
}

#[tokio::test]
async fn rejects_corruption_and_rolls_back_partial_block_admission() {
    let fixture = Fixture::new();
    let store = fixture.open().await;
    let original = document();
    store.commit(&original, None, "initial").await.unwrap();
    let pool = store.sqlite().await;
    let before = scalar(&store, "SELECT count(*) FROM snapshot_blocks").await;
    sqlx::query("CREATE TRIGGER stop_block BEFORE INSERT ON revision_blocks WHEN NEW.revision=2 AND NEW.ordinal=1 BEGIN SELECT RAISE(ABORT,'interrupt'); END")
        .execute(&pool).await.unwrap();
    let mut next = original.clone();
    next["name"] = json!("next");
    assert!(store.commit(&next, Some(1), "edit").await.is_err());
    assert_eq!(
        scalar(&store, "SELECT count(*) FROM snapshot_blocks").await,
        before
    );
    assert_eq!(store.read(ID, None).await.unwrap().document, original);
    sqlx::query("DROP TRIGGER stop_block")
        .execute(&pool)
        .await
        .unwrap();
    store.commit(&next, Some(1), "edit").await.unwrap();
    sqlx::query("UPDATE snapshot_blocks SET payload=zeroblob(length(payload)) WHERE digest=(SELECT digest FROM revision_blocks WHERE revision=2 ORDER BY ordinal DESC LIMIT 1)")
        .execute(&pool).await.unwrap();
    assert_eq!(
        store.read(ID, None).await.unwrap_err().code,
        "WORKSPACE_CORRUPT"
    );
    assert!(
        store
            .commit_delta(
                ID,
                2,
                "fail",
                serde_json::from_value(json!({"name":"test","nodes":{}})).unwrap()
            )
            .await
            .is_err()
    );
    assert_eq!(
        scalar(&store, "SELECT head_revision FROM documents").await,
        2
    );
    store.close().await;
}

#[tokio::test]
async fn version_eight_inline_snapshot_migrates_without_rewrite() {
    let fixture = Fixture::new();
    let store = fixture.open().await;
    let mut doc = document();
    doc["extensions"] = Value::Null;
    store.commit(&doc, None, "inline").await.unwrap();
    let size = scalar(&store, "SELECT length(snapshot) FROM revisions").await;
    assert!(size > HEADER as i64 && size < MIN_BLOCK as i64);
    for statement in [
        "DROP TABLE revision_node_ranges",
        "DROP TABLE revision_blocks",
        "DROP TABLE snapshot_blocks",
        "PRAGMA user_version=8",
    ] {
        sqlx::query(statement)
            .execute(&store.sqlite().await)
            .await
            .unwrap();
    }
    store.close().await;
    let compatible = fixture.open().await;
    assert_eq!(scalar(&compatible, "PRAGMA user_version").await, 8);
    let mut large = document();
    let second = compatible
        .commit(&large, Some(1), "legacy-large")
        .await
        .unwrap();
    assert_eq!(second.revision, 2);
    assert!(
        scalar(
            &compatible,
            "SELECT length(snapshot) FROM revisions WHERE revision=2"
        )
        .await
            >= THRESHOLD as i64
    );
    assert_eq!(compatible.read(ID, None).await.unwrap().document, large);
    assert_eq!(scalar(&compatible, "PRAGMA user_version").await, 8);
    compatible.close().await;
    let upgraded = WorkspaceStore::open_storage(&fixture.0.join("workspace.sqlite3"), true)
        .await
        .unwrap();
    assert_eq!(
        scalar(&upgraded, "PRAGMA user_version").await,
        SCHEMA_VERSION
    );
    assert_eq!(
        scalar(
            &upgraded,
            "SELECT length(snapshot) FROM revisions WHERE revision=1"
        )
        .await,
        size
    );
    assert_eq!(upgraded.read(ID, Some(1)).await.unwrap().document, doc);
    assert_eq!(upgraded.read(ID, None).await.unwrap().document, large);
    large["name"] = json!("upgraded");
    upgraded
        .commit(&large, Some(2), "block-large")
        .await
        .unwrap();
    assert_eq!(
        scalar(
            &upgraded,
            "SELECT length(snapshot) FROM revisions WHERE revision=3"
        )
        .await,
        HEADER as i64
    );
    assert_eq!(upgraded.read(ID, None).await.unwrap().document, large);
    upgraded.close().await;
}

#[tokio::test]
async fn repeated_blocks_have_one_owner_record_per_ordinal_and_truncated_maps_fail_closed() {
    let fixture = Fixture::new();
    let store = fixture.open().await;
    let mut doc = document();
    doc["extensions"] = json!("z".repeat(3 * THRESHOLD));
    store.commit(&doc, None, "repeated").await.unwrap();
    let payloads = scalar(&store, "SELECT count(*) FROM snapshot_blocks").await;
    let references = scalar(&store, "SELECT count(*) FROM revision_blocks").await;
    assert!(references > payloads);
    assert_eq!(store.read(ID, None).await.unwrap().document, doc);
    sqlx::query("DELETE FROM revision_blocks WHERE revision=1 AND ordinal=1")
        .execute(&store.sqlite().await)
        .await
        .unwrap();
    assert_eq!(
        store.read(ID, None).await.unwrap_err().code,
        "WORKSPACE_CORRUPT"
    );
    assert_eq!(
        store
            .commit(&doc, Some(1), "damaged")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_CORRUPT"
    );
    assert_eq!(
        scalar(&store, "SELECT head_revision FROM documents").await,
        1
    );
    store.close().await;
}

#[tokio::test]
async fn a_damaged_shared_block_cannot_be_republished_from_a_warm_delta_base() {
    let fixture = Fixture::new();
    let store = fixture.open().await;
    let doc = document();
    store.commit(&doc, None, "cold").await.unwrap();
    let delta = |name| serde_json::from_value(json!({"name":name,"nodes":{}})).unwrap();
    store
        .commit_delta(ID, 1, "warm", delta("first"))
        .await
        .unwrap();
    sqlx::query("UPDATE snapshot_blocks SET payload=zeroblob(length(payload)) WHERE digest=(SELECT digest FROM revision_blocks WHERE revision=2 ORDER BY ordinal DESC LIMIT 1)")
        .execute(&store.sqlite().await).await.unwrap();
    let failed = store
        .commit_delta(ID, 2, "warm-corrupt", delta("second"))
        .await
        .unwrap_err();
    assert_eq!(failed.code, "WORKSPACE_CORRUPT");
    assert_eq!(
        scalar(&store, "SELECT head_revision FROM documents").await,
        2
    );
    assert!(
        store
            .mutation_revision(ID, "warm-corrupt")
            .await
            .unwrap()
            .is_none()
    );
    store.close().await;
}

#[tokio::test]
async fn node_ranges_survive_reopen_preserve_unknowns_and_only_read_selected_blocks() {
    let fixture = Fixture::new();
    let store = fixture.open().await;
    let mut doc = document();
    let mut ids = Vec::new();
    for n in 0..320 {
        let id = format!("30000000-0000-4000-8000-{n:012}");
        let mut layer = json!(futureox_design_kernel::facet::sample_node(&id, "rectangle"));
        layer["unknown"] = json!({"future": -0.0,"label": "图层".repeat(850)});
        doc["nodes"][&id] = layer;
        ids.push(id);
    }
    doc["pages"][0]["children"] = json!(ids);
    let first = ids[0].clone();
    let last = ids.last().unwrap().clone();
    store.commit(&doc, None, "many").await.unwrap();
    assert!(scalar(&store, "SELECT count(*) FROM revision_node_ranges").await > 5);
    let mut updated = doc.clone();
    updated["nodes"][&first]["name"] = json!("new name");
    store.commit(&updated, Some(1), "changed").await.unwrap();
    store.close().await;
    let store = fixture.open().await;
    let keys = vec![first.clone(), ids[1].clone(), last.clone()];
    let read = store.read_nodes(ID, 1, keys.clone()).await.unwrap();
    assert_eq!(read["nodes"].as_object().unwrap().len(), keys.len());
    for key in &keys {
        assert_eq!(read["nodes"][key], doc["nodes"][key]);
    }
    assert_eq!(
        store.read_nodes(ID, 2, keys).await.unwrap()["nodes"][&first]["name"],
        "new name"
    );
    assert!(
        store
            .read_nodes(ID, 2, vec![first.clone(), first.clone()])
            .await
            .is_err()
    );
    assert!(
        store
            .read_nodes(ID, 1, vec![first.clone(), ID.into()])
            .await
            .is_err()
    );
    assert!(store.read_nodes(ID, 1, ids[..129].to_vec()).await.is_err());
    // Damage the last node's range only. An unrelated point read does not
    // traverse it. A mixed request must reject the entire response.
    sqlx::query(
        "UPDATE snapshot_blocks SET payload=zeroblob(length(payload)) WHERE digest=(
        SELECT digest FROM revision_blocks WHERE revision=1 AND ordinal=(
            SELECT max(ordinal) FROM revision_node_ranges WHERE revision=1))",
    )
    .execute(&store.sqlite().await)
    .await
    .unwrap();
    assert_eq!(
        store.read_nodes(ID, 1, vec![first.clone()]).await.unwrap()["nodes"][&first],
        doc["nodes"][&first]
    );
    assert!(store.read_nodes(ID, 1, vec![first, last]).await.is_err());
    assert!(store.read(ID, Some(1)).await.is_err());
    store.close().await;
}

#[tokio::test]
async fn node_ranges_project_opaque_import_node_ids_and_reject_invalid_ids() {
    let fixture = Fixture::new();
    let store = fixture.open().await;
    let mut doc = document();
    let ids = ["fig-1-2", "1:3", "layer.4_a-b"];
    for (index, id) in ids.iter().enumerate() {
        let mut layer = json!(futureox_design_kernel::facet::sample_node(id, "rectangle"));
        layer["name"] = json!(format!("Layer {index}"));
        doc["nodes"][id] = layer;
    }
    doc["pages"][0]["children"] = json!(ids);
    store.commit(&doc, None, "opaque-import-ids").await.unwrap();
    assert!(scalar(&store, "SELECT count(*) FROM revision_node_ranges").await >= 1);
    let read = store
        .read_nodes(ID, 1, vec!["fig-1-2".into(), "1:3".into()])
        .await
        .unwrap();
    assert_eq!(read["nodes"]["fig-1-2"], doc["nodes"]["fig-1-2"]);
    assert_eq!(read["nodes"]["1:3"], doc["nodes"]["1:3"]);
    let oversized = "a".repeat(129);
    for bad in [
        "",
        ".",
        "..",
        "../layer",
        "layer/x",
        "layer\\x",
        "layer..x",
        "*",
        oversized.as_str(),
    ] {
        assert!(
            store
                .read_nodes(ID, 1, vec![bad.to_string()])
                .await
                .is_err(),
            "invalid node id {bad:?} must be rejected"
        );
    }
    assert!(
        store
            .read_nodes(ID, 1, vec!["fig-1-2".into(), "fig-1-2".into()])
            .await
            .is_err()
    );
    store.close().await;
}

#[tokio::test]
async fn warm_serialization_matches_canonical_digest_and_shifts_across_groups() {
    let fixture = Fixture::new();
    let store = fixture.open().await;
    let key = "30000000-0000-4000-8000-000000000002";
    for with_assets in [false, true] {
        let mut doc = document();
        if !with_assets {
            doc["fonts"] = json!({});
        }
        let id = if with_assets {
            ID
        } else {
            "10000000-0000-4000-8000-000000000003"
        };
        doc["id"] = json!(id);
        doc["pages"][0]["children"] = json!([key]);
        doc["nodes"][key] = json!({"id":key,"kind":"rectangle","name":"test","width":10,"height":11,"extra":{"unknown":-0.0}});
        let mut head = store
            .commit(&doc, None, &format!("initial-{id}"))
            .await
            .unwrap();
        for (i, name) in ["A", "BB", "CC", "small-变长", "z", "a longer string"]
            .into_iter()
            .enumerate()
        {
            let delta = serde_json::from_value(
                json!({"nodes":{(key):{"name":name,"width":20.0+i as f64}}}),
            )
            .unwrap();
            doc["nodes"][key]["name"] = json!(name);
            doc["nodes"][key]["width"] = json!(20.0 + i as f64);
            head = store
                .commit_delta(id, head.revision, &format!("edit-{id}-{i}"), delta)
                .await
                .unwrap();
            assert_eq!(head.hash, crate::document_digest(&doc).unwrap());
            assert_eq!(store.read(id, None).await.unwrap().document, doc);
            assert_eq!(
                store
                    .read_nodes(id, head.revision, vec![key.into()])
                    .await
                    .unwrap()["nodes"][key],
                doc["nodes"][key]
            );
            if i >= 2 {
                let cache = store.delta_head.lock().await;
                let encoded = cache
                    .entries
                    .iter()
                    .find(|slot| slot.id == id)
                    .unwrap()
                    .head
                    .encoding
                    .as_ref()
                    .unwrap();
                assert!(encoded.last_prefix >= 2 * THRESHOLD);
            }
        }
        let fallback =
            serde_json::from_value(json!({"nodes":{},"upsertedNodes":{(key):doc["nodes"][key]}}))
                .unwrap();
        let result = store
            .commit_delta(id, head.revision, &format!("replaced-{id}"), fallback)
            .await
            .unwrap();
        assert_eq!(result.hash, head.hash);
    }
    store.close().await;
}

async fn exercise_backing(bytes: usize, force_limit: Option<usize>) {
    let fixture = Fixture::new();
    let store = fixture.open().await;
    let mut doc = document();
    let node = "30000000-0000-4000-8000-000000000002";
    doc["extensions"]["unknown"] = json!("Z".repeat(bytes));
    doc["pages"][0]["children"] = json!([node]);
    doc["nodes"][node] = json!({"id":node,"kind":"rectangle","name":"zero","width":10,"height":11});
    let initial = store.commit(&doc, None, "init").await.unwrap();
    let mut head = initial.clone();
    for (i, name) in ["edit", "next", "期间变长", "final", "zero"]
        .into_iter()
        .enumerate()
    {
        let delta = serde_json::from_value(json!({"nodes":{(node):{"name":name}}})).unwrap();
        let started = std::time::Instant::now();
        head = store
            .commit_delta(ID, head.revision, &format!("overflow-{i}"), delta)
            .await
            .unwrap();
        let elapsed = started.elapsed();
        doc["nodes"][node]["name"] = json!(name);
        assert_eq!(head.hash, crate::document_digest(&doc).unwrap());
        assert_eq!(
            store
                .read_nodes(ID, head.revision, vec![node.into()])
                .await
                .unwrap()["nodes"][node],
            doc["nodes"][node]
        );
        let limit = force_limit.unwrap_or_else(crate::workspace::delta_head_cache_limit_bytes);
        if force_limit.is_some() {
            let slot = store.delta_head.lock().await.take(ID).unwrap();
            let (size, slot) = slot.fit(limit).await.unwrap();
            assert!(slot.opened.document.is_null());
            store
                .delta_head
                .lock()
                .await
                .insert(ID.into(), size, slot, limit);
        }
        let cache = store.delta_head.lock().await;
        let slot = &cache.entries[0];
        let image = slot.head.encoding.as_ref().unwrap();
        assert!(image.parked());
        assert!(cache.bytes <= limit);
        if i > 0 {
            assert!(image.last_prefix >= bytes);
        }
        println!(
            "blob_bytes={bytes} cache_charge={} edit={i} prefix={} elapsed_ms={:.2}",
            cache.bytes,
            image.last_prefix,
            elapsed.as_secs_f64() * 1000.
        );
    }
    assert_eq!(initial.hash, head.hash);
    store.close().await;
    let fresh = fixture.open().await;
    assert_eq!(fresh.read(ID, None).await.unwrap().document, doc);
    fresh.close().await;
}

#[tokio::test]
async fn spilled_delta_rehydrates_evicted_model_and_validates_both_asset_views() {
    exercise_backing(2 * THRESHOLD, Some(192 * 1024)).await;
}

#[tokio::test]
#[ignore = "writes several large temporary snapshots, run explicitly with local capacity"]
async fn real_over_budget_incremental_encoding() {
    exercise_backing(48 * THRESHOLD, None).await;
}

#[tokio::test]
async fn schema_nine_stays_compatible_and_host_upgrade_adds_metadata_references() {
    let fixture = Fixture::new();
    let store = fixture.open().await;
    let doc = json!({
        "schemaVersion": 6,
        "id": ID,
        "name": "schema nine compatibility",
        "pages": [{
            "id": "10000000-0000-4000-8000-000000000002",
            "name": "Page",
            "background": "#ffffff",
            "children": []
        }],
        "nodes": {}
    });
    store.commit(&doc, None, "compat-c1").await.unwrap();
    let pool = store.sqlite().await;
    sqlx::query("DROP TABLE revision_snapshot_refs")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("PRAGMA user_version=9")
        .execute(&pool)
        .await
        .unwrap();
    store.close().await;
    let compatible = fixture.open().await;
    assert_eq!(scalar(&compatible, "PRAGMA user_version").await, 9);
    let trashed = compatible.trash(ID, 1, "compat-trash", true).await.unwrap();
    assert_eq!(trashed.revision, 2);
    assert!(
        scalar(
            &compatible,
            "SELECT length(snapshot) FROM revisions WHERE revision=2"
        )
        .await
            > 16
    );
    assert_eq!(
        scalar(
            &compatible,
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='revision_snapshot_refs'"
        )
        .await,
        0
    );
    compatible.close().await;
    let upgraded = WorkspaceStore::open_storage(&fixture.0.join("workspace.sqlite3"), true)
        .await
        .unwrap();
    assert_eq!(
        scalar(&upgraded, "PRAGMA user_version").await,
        SCHEMA_VERSION
    );
    assert_eq!(
        scalar(
            &upgraded,
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='revision_snapshot_refs'"
        )
        .await,
        1
    );
    let undeleted = upgraded
        .trash(ID, 2, "upgrade-undelete", false)
        .await
        .unwrap();
    assert_eq!(undeleted.revision, 3);
    assert_eq!(
        scalar(
            &upgraded,
            "SELECT source_revision FROM revision_snapshot_refs WHERE revision=3"
        )
        .await,
        2
    );
    assert_eq!(upgraded.read(ID, None).await.unwrap().document, doc);
    upgraded.close().await;
}

fn structural_id(prefix: &str, n: u32) -> String {
    format!("{prefix}-0000-4000-8000-{n:012}")
}

fn structural_node(id: &str, name: &str, width: f64) -> Value {
    json!({
        "id": id,
        "kind": "rectangle",
        "name": name,
        "width": width,
        "height": 12,
        "extra": {"label": name, "constants": [-0.0, 1.5, true, null]}
    })
}

fn structural_document(with_assets: bool) -> Value {
    let mut doc = document();
    doc["extensions"]["unknown"] = json!("x".repeat(THRESHOLD + 128 * 1024));
    if !with_assets {
        doc["fonts"] = json!({});
    }
    doc["name"] = json!("base name");
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    for n in 0..6u32 {
        let id = structural_id("30000000", n);
        children.push(json!(id));
        nodes.insert(
            id.clone(),
            structural_node(&id, &format!("node-{n}"), 10.0 + n as f64),
        );
    }
    doc["nodes"] = Value::Object(nodes);
    doc["pages"][0]["children"] = json!(children);
    doc
}

async fn revision_fingerprint(store: &WorkspaceStore, revision: i64) -> String {
    let pool = store.sqlite().await;
    let header: String = sqlx::query_scalar(
        "SELECT CAST(encoding AS TEXT) || ':' || hash || ':' || coalesce(hex(snapshot),'')
         FROM revisions WHERE revision=?",
    )
    .bind(revision)
    .fetch_one(&pool)
    .await
    .unwrap();
    let blocks: String = sqlx::query_scalar(
        "SELECT coalesce(group_concat(digest || ':' || hex(payload),'|'),'')
         FROM (SELECT digest,payload FROM snapshot_blocks ORDER BY digest)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let revision_blocks: String = sqlx::query_scalar(
        "SELECT coalesce(group_concat(CAST(ordinal AS TEXT) || ':' || digest,'|'),'')
         FROM (SELECT ordinal,digest FROM revision_blocks WHERE revision=? ORDER BY ordinal)",
    )
    .bind(revision)
    .fetch_one(&pool)
    .await
    .unwrap();
    let ranges: String = sqlx::query_scalar(
        "SELECT coalesce(group_concat(
            first_id || ':' || CAST(ordinal AS TEXT) || ':' || CAST(in_block AS TEXT) || ':'
            || CAST(byte_count AS TEXT) || ':' || hex(asset_refs) || ':' || proof,'|'),'')
         FROM (SELECT * FROM revision_node_ranges WHERE revision=? ORDER BY first_id)",
    )
    .bind(revision)
    .fetch_one(&pool)
    .await
    .unwrap();
    format!("{header}\n{blocks}\n{revision_blocks}\n{ranges}")
}

fn node_keys(document: &Value) -> Vec<String> {
    document["nodes"]
        .as_object()
        .map(|nodes| nodes.keys().take(16).cloned().collect())
        .unwrap_or_default()
}

async fn assert_same_revision(
    warm: &WorkspaceStore,
    cold: &WorkspaceStore,
    id: &str,
    revision: i64,
    document: &Value,
) {
    assert_eq!(
        revision_fingerprint(warm, revision).await,
        revision_fingerprint(cold, revision).await
    );
    let warm_read = warm.read(id, Some(revision)).await.unwrap();
    let cold_read = cold.read(id, Some(revision)).await.unwrap();
    assert_eq!(warm_read.document, cold_read.document);
    assert_eq!(&warm_read.document, document);
    let keys = node_keys(document);
    if !keys.is_empty() {
        let warm_nodes = warm.read_nodes(id, revision, keys.clone()).await.unwrap();
        let cold_nodes = cold.read_nodes(id, revision, keys).await.unwrap();
        assert_eq!(warm_nodes["nodes"], cold_nodes["nodes"]);
        assert_eq!(warm_nodes["nodes"], document["nodes"]);
    }
}

async fn commit_pair(
    warm: &WorkspaceStore,
    cold: &WorkspaceStore,
    id: &str,
    expected: i64,
    tag: &str,
    mut payload: Value,
    document: &mut Value,
    expected_structural: Option<bool>,
) -> crate::workspace::Entry {
    let mut next = document.clone();
    let mut applied: crate::workspace::WorkspaceDelta =
        serde_json::from_value(payload.clone()).unwrap();
    applied.apply(&mut next).unwrap();
    let children: Vec<String> = next["nodes"]
        .as_object()
        .map(|nodes| nodes.keys().cloned().collect())
        .unwrap_or_default();
    next["pages"][0]["children"] = json!(children);
    if next["pages"] != document["pages"] {
        payload["pages"] = next["pages"].clone();
    } else if let Some(object) = payload.as_object_mut() {
        object.remove("pages");
    }
    *document = next;
    cold.delta_head.lock().await.clear();
    let warm_entry = warm
        .commit_delta(
            id,
            expected,
            tag,
            serde_json::from_value(payload.clone()).unwrap(),
        )
        .await
        .unwrap();
    let cold_entry = cold
        .commit_delta(id, expected, tag, serde_json::from_value(payload).unwrap())
        .await
        .unwrap();
    assert_eq!(warm_entry.id, cold_entry.id);
    assert_eq!(warm_entry.revision, cold_entry.revision);
    assert_eq!(warm_entry.hash, cold_entry.hash);
    assert_eq!(warm_entry.name, cold_entry.name);
    assert_eq!(warm_entry.hash, crate::document_digest(document).unwrap());
    if let Some(expected) = expected_structural {
        let cache = warm.delta_head.lock().await;
        match cache
            .entries
            .iter()
            .find(|slot| slot.id == id)
            .and_then(|slot| slot.head.encoding.as_ref())
        {
            Some(cache) => assert_eq!(cache.last_structural, expected, "{tag}"),
            None => assert!(!expected, "expected cached encoding for {tag}"),
        }
    }
    assert_same_revision(warm, cold, id, warm_entry.revision, document).await;
    warm_entry
}

#[tokio::test]
async fn structural_deltas_match_cold_path_bytes_layout_and_read_nodes() {
    let warm_fixture = Fixture::new();
    let cold_fixture = Fixture::new();
    let warm = warm_fixture.open().await;
    let cold = cold_fixture.open().await;
    let mut document = structural_document(false);
    let initial = warm.commit(&document, None, "struct-init").await.unwrap();
    cold.commit(&document, None, "struct-init").await.unwrap();
    let mut revision = initial.revision;

    // Seed a warm cached head with a non-structural variable-length edit.
    let seed = json!({"name": "seed name 变长", "nodes": {}});
    let entry = commit_pair(
        &warm,
        &cold,
        ID,
        revision,
        "struct-seed",
        seed,
        &mut document,
        Some(false),
    )
    .await;
    revision = entry.revision;

    let first = structural_id("10000000", 1);
    let middle = structural_id("35000000", 1);
    let last = structural_id("90000000", 1);
    let later = structural_id("95000000", 1);
    let cases = vec![
        // Insert before first row.
        json!({"nodes": {}, "upsertedNodes": {(first.clone()): structural_node(&first, "inserted first", 1.25)}}),
        // Insert between rows.
        json!({"nodes": {}, "upsertedNodes": {(middle.clone()): structural_node(&middle, "inserted middle 中文", 2.5)}}),
        // Insert after last row.
        json!({"nodes": {}, "upsertedNodes": {(last.clone()): structural_node(&last, "inserted last", 3.75)}}),
        // Insert two adjacent keys at once, one before and one after.
        json!({"nodes": {}, "upsertedNodes": {
            (structural_id("08000000", 1)): structural_node(&structural_id("08000000", 1), "start pair", 4.0),
            (later.clone()): structural_node(&later, "end pair", 5.0)
        }}),
        // Replace an existing row with a larger value.
        json!({"nodes": {}, "upsertedNodes": {(middle.clone()): structural_node(&middle, "replaced longer value with unicode 长", 6.5)}}),
        // Delete first row and replace another at the same time.
        json!({"deletedNodes": [first.clone()], "nodes": {}, "upsertedNodes": {(last.clone()): structural_node(&last, "short", 7.0)}}),
        // Delete a middle row.
        json!({"deletedNodes": [middle.clone()], "nodes": {}}),
        // Delete the last two rows with one operation (adjacent tail deletion).
        json!({"deletedNodes": [last.clone(), later.clone()], "nodes": {}}),
        // Upsert plus partial node deltas on the same id: final document value wins.
        json!({"nodes": {(structural_id("30000000", 1)): {"name": "delta appended after upsert", "width": 9.25}}, "upsertedNodes": {
            (structural_id("30000000", 1)): structural_node(&structural_id("30000000", 1), "upsert base", 8.0)
        }}),
        // Scalar and page changes mixed with a variable-length node edit.
        json!({
            "name": "mixed scalar",
            "pages": [{"id": "10000000-0000-4000-8000-000000000002", "name": "page renamed longer", "background": "#ffffff", "children": []}],
            "nodes": {(structural_id("30000000", 2)): {"name": "node batch 变长", "height": 22.5}},
            "deletedNodes": [structural_id("30000000", 0)],
            "upsertedNodes": {(structural_id("40000000", 2)): structural_node(&structural_id("40000000", 2), "insert alongside delete", 10.5)}
        }),
        // Replace via delete then upsert of the same row.
        json!({
            "nodes": {},
            "deletedNodes": [structural_id("30000000", 3)],
            "upsertedNodes": {(structural_id("30000000", 3)): structural_node(&structural_id("30000000", 3), "resurrected value 雪", 11.5)}
        }),
        // Multiple adjacent insertions in the same middle gap and after the
        // tail, combined with a middle deletion.
        json!({
            "nodes": {},
            "deletedNodes": [structural_id("30000000", 2)],
            "upsertedNodes": {
                (structural_id("31000000", 1)): structural_node(&structural_id("31000000", 1), "middle pair one", 13.0),
                (structural_id("31000000", 2)): structural_node(&structural_id("31000000", 2), "middle pair two", 14.0),
                (structural_id("99000000", 1)): structural_node(&structural_id("99000000", 1), "tail pair one", 15.0),
                (structural_id("99000000", 2)): structural_node(&structural_id("99000000", 2), "tail pair two", 16.0)
            }
        }),
        // Identical upsert leaves canonical bytes unchanged.
        json!({"nodes": {}, "upsertedNodes": {(structural_id("30000000", 4)): document["nodes"][structural_id("30000000", 4)].clone()}}),
    ];
    for (index, case) in cases.into_iter().enumerate() {
        let entry = commit_pair(
            &warm,
            &cold,
            ID,
            revision,
            &format!("struct-case-{index}"),
            case,
            &mut document,
            Some(true),
        )
        .await;
        revision = entry.revision;
    }

    // Delete every remaining node so the nodes object becomes empty, then
    // insert into the empty object through the structural cache path.
    let remaining: Vec<String> = document["nodes"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    assert!(!remaining.is_empty());
    let entry = commit_pair(
        &warm,
        &cold,
        ID,
        revision,
        "struct-delete-all",
        json!({"nodes": {}, "deletedNodes": remaining}),
        &mut document,
        Some(true),
    )
    .await;
    revision = entry.revision;
    assert!(document["nodes"].as_object().unwrap().is_empty());
    let fresh = structural_id("50000000", 7);
    let entry = commit_pair(
        &warm,
        &cold,
        ID,
        revision,
        "struct-insert-empty",
        json!({"nodes": {}, "upsertedNodes": {(fresh.clone()): structural_node(&fresh, "first in empty", 12.5)}}),
        &mut document,
        Some(true),
    )
    .await;
    revision = entry.revision;

    // Reopen the warm store and confirm exact recovered bytes and point reads.
    warm.close().await;
    let reopened = warm_fixture.open().await;
    assert_same_revision(&reopened, &cold, ID, revision, &document).await;
    reopened.close().await;
    cold.close().await;
}

#[tokio::test]
async fn structural_deltas_with_resources_or_unsupported_ids_fall_back_to_cold() {
    for with_assets in [true, false] {
        let warm_fixture = Fixture::new();
        let cold_fixture = Fixture::new();
        let warm = warm_fixture.open().await;
        let cold = cold_fixture.open().await;
        let mut document = structural_document(with_assets);
        let initial = warm.commit(&document, None, "fallback-init").await.unwrap();
        cold.commit(&document, None, "fallback-init").await.unwrap();
        let mut revision = initial.revision;
        let entry = commit_pair(
            &warm,
            &cold,
            ID,
            revision,
            "fallback-seed",
            json!({"name": "fallback seed", "nodes": {}}),
            &mut document,
            Some(false),
        )
        .await;
        revision = entry.revision;

        if with_assets {
            let inserted = structural_id("45000000", 1);
            let entry = commit_pair(
                &warm,
                &cold,
                ID,
                revision,
                "fallback-assets",
                json!({"nodes": {}, "upsertedNodes": {(inserted.clone()): structural_node(&inserted, "with assets fallback", 1.0)}}),
                &mut document,
                Some(false),
            )
            .await;
            revision = entry.revision;
        } else {
            // A node that introduces a resource path must fall back so asset
            // extraction and public/private bytes stay exact.
            let mut png_bytes = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut png_bytes, 32, 32);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                let mut writer = encoder.write_header().unwrap();
                let mut pixels = vec![0u8; 32 * 32 * 4];
                for (index, byte) in pixels.iter_mut().enumerate() {
                    *byte = (index % 251) as u8;
                }
                writer.write_image_data(&pixels).unwrap();
            }
            use base64::Engine as _;
            let image = format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(png_bytes)
            );
            let inserted = structural_id("45000000", 1);
            let mut node = structural_node(&inserted, "image node", 20.0);
            node["fills"] = json!([{"kind": "image", "color": "#000000", "image": image}]);
            let entry = commit_pair(
                &warm,
                &cold,
                ID,
                revision,
                "fallback-new-resource",
                json!({"nodes": {}, "upsertedNodes": {(inserted.clone()): node}}),
                &mut document,
                Some(false),
            )
            .await;
            revision = entry.revision;

            // A shorter valid node id cannot be stored in the fixed cached row
            // key layout and must take the cold path without changing results.
            let short = "fig-1-2";
            let entry = commit_pair(
                &warm,
                &cold,
                ID,
                revision,
                "fallback-short-id",
                json!({"nodes": {}, "upsertedNodes": {(short): structural_node(short, "short id", 2.0)}}),
                &mut document,
                Some(false),
            )
            .await;
            revision = entry.revision;
        }
        warm.close().await;
        cold.close().await;
        drop((warm_fixture, cold_fixture));
        let _ = revision;
    }
}

#[tokio::test]
async fn randomized_structural_and_variable_edits_match_cold_bytes_and_digest() {
    let warm_fixture = Fixture::new();
    let cold_fixture = Fixture::new();
    let warm = warm_fixture.open().await;
    let cold = cold_fixture.open().await;
    let mut document = structural_document(false);
    let initial = warm.commit(&document, None, "random-init").await.unwrap();
    cold.commit(&document, None, "random-init").await.unwrap();
    let mut revision = initial.revision;
    let mut state = 0x1357_9bdf_u32;
    let mut next = || {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        state
    };
    for step in 0..24usize {
        let keys: Vec<String> = document["nodes"]
            .as_object()
            .map(|nodes| nodes.keys().cloned().collect())
            .unwrap_or_default();
        let mut payload = serde_json::Map::new();
        let mode = next() % 5;
        match mode {
            0 => {
                // Batch of variable-length partial node edits.
                let mut deltas = serde_json::Map::new();
                let count = if keys.is_empty() {
                    0
                } else {
                    ((next() % 4) + 1) as usize
                };
                for _ in 0..count {
                    let key = &keys[(next() as usize) % keys.len()];
                    let repeat = ((next() % 12) + 1) as usize;
                    let name = format!(
                        "batch-{step}-{}",
                        "变".repeat(repeat % 5) + &"x".repeat(repeat)
                    );
                    let width = f64::from(next() % 1000) / 10.0;
                    deltas.insert(key.to_string(), json!({"name": name, "width": width}));
                }
                payload.insert("nodes".into(), Value::Object(deltas));
            }
            1 => {
                // Upsert a new row, sometimes combined with a deletion.
                let id = structural_id("60000000", next());
                let name = format!("insert-{step}-{}", "y".repeat((next() % 30) as usize));
                let mut upserted = serde_json::Map::new();
                upserted.insert(
                    id.clone(),
                    structural_node(&id, &name, f64::from(next() % 300) / 4.0),
                );
                payload.insert("upsertedNodes".into(), Value::Object(upserted));
                if keys.len() > 1 && next() % 2 == 0 {
                    let victim = &keys[(next() as usize) % keys.len()];
                    payload.insert("deletedNodes".into(), json!([victim]));
                }
                payload.insert("nodes".into(), Value::Object(serde_json::Map::new()));
            }
            2 if !keys.is_empty() => {
                // Replace or delete/reinsert an existing row.
                let victim = keys[(next() as usize) % keys.len()].clone();
                let name = format!("replace-{step}-{}", "z".repeat((next() % 40) as usize));
                let mut upserted = serde_json::Map::new();
                upserted.insert(victim.clone(), structural_node(&victim, &name, 42.5));
                payload.insert("upsertedNodes".into(), Value::Object(upserted));
                if next() % 2 == 0 {
                    payload.insert("deletedNodes".into(), json!([victim]));
                }
                payload.insert("nodes".into(), Value::Object(serde_json::Map::new()));
            }
            3 if keys.len() > 1 => {
                // Delete a row, occasionally with a scalar edit.
                let victim = keys[(next() as usize) % keys.len()].clone();
                payload.insert("deletedNodes".into(), json!([victim]));
                payload.insert("nodes".into(), Value::Object(serde_json::Map::new()));
                if next() % 3 == 0 {
                    payload.insert(
                        "name".into(),
                        json!(format!(
                            "random name {step} {}",
                            "变".repeat((next() % 4) as usize)
                        )),
                    );
                }
            }
            _ => {
                // Partial node edit plus scalar edit.
                let mut deltas = serde_json::Map::new();
                if !keys.is_empty() {
                    let key = &keys[(next() as usize) % keys.len()];
                    deltas.insert(
                        key.to_string(),
                        json!({"name": format!("mixed-{step}-{}", "w".repeat((next() % 20) as usize)), "opacity": 0.5, "visible": next() % 2 == 0}),
                    );
                }
                payload.insert("nodes".into(), Value::Object(deltas));
                payload.insert("name".into(), json!(format!("scalar-{step}")));
            }
        }
        let payload = Value::Object(payload);
        let entry = commit_pair(
            &warm,
            &cold,
            ID,
            revision,
            &format!("random-{step}"),
            payload,
            &mut document,
            None,
        )
        .await;
        revision = entry.revision;
    }
    warm.close().await;
    let reopened = warm_fixture.open().await;
    assert_same_revision(&reopened, &cold, ID, revision, &document).await;
    reopened.close().await;
    cold.close().await;
}
