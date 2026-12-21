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
