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
    let upgraded = fixture.open().await;
    assert_eq!(
        scalar(&upgraded, "PRAGMA user_version").await,
        SCHEMA_VERSION
    );
    assert_eq!(
        scalar(&upgraded, "SELECT length(snapshot) FROM revisions").await,
        size
    );
    assert_eq!(upgraded.read(ID, None).await.unwrap().document, doc);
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
