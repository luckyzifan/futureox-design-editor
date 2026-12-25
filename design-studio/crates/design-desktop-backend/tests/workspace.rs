use futureox_design_desktop_backend::{
    Backend, protocol,
    workspace::{SCHEMA_VERSION, WorkspaceStore},
};
use serde_json::{Value, json};
use sqlx::{
    Connection, Executor,
    sqlite::{SqliteConnectOptions, SqliteConnection},
};
use std::{
    fs,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        static N: AtomicU64 = AtomicU64::new(0);
        let p = std::env::temp_dir().join(format!(
            "forma-workspace-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&p).unwrap();
        Self(p.canonicalize().unwrap())
    }
    fn db(&self) -> PathBuf {
        self.0.join("workspace.sqlite3")
    }
    async fn connection(&self) -> SqliteConnection {
        SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&self.db()))
            .await
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
const ID: &str = "10000000-0000-0000-0000-000000000001";
#[cfg(windows)]
#[tokio::test]
async fn windows_drive_workspace_reopens_the_same_sqlite_document() {
    let f = Fixture::new();
    let directory = f.0.to_str().unwrap().strip_prefix(r"\\?\").unwrap();
    let ordinary = PathBuf::from(directory).join("workspace.sqlite3");
    assert_ne!(ordinary.parent().unwrap(), f.0);
    let store = WorkspaceStore::open(&ordinary).await.unwrap();
    let saved = store
        .commit(&document(), None, "ordinary-drive")
        .await
        .unwrap();
    store.close().await;
    for path in [f.db(), ordinary] {
        let reopened = WorkspaceStore::open(&path).await.unwrap();
        assert_eq!(reopened.read(ID, None).await.unwrap().entry, saved);
        assert_eq!(reopened.read(ID, None).await.unwrap().document, document());
        reopened.close().await;
    }
}

fn document() -> Value {
    json!({"schemaVersion":6,"id":ID,"name":"本地设计 – 雪 ❄",
        "pages":[{"id":"10000000-0000-0000-0000-000000000002","name":"Page","background":"#ffffff","children":[]}],"nodes":{},
        "extensionData":{"nested":[1.23456789012345,-0.0,{"future-field":"preserve"}]}})
}
async fn request(backend: Arc<Backend>, method: &str, params: Value) -> protocol::Response {
    let frame = serde_json::to_vec(&json!({"id":"rpc","method":method,"params":params})).unwrap();
    tokio::task::spawn_blocking(move || protocol::handle_frame(&backend, &frame))
        .await
        .unwrap()
}

#[tokio::test]
async fn history_cursor_keeps_descending_pages_and_skips_the_cursor_revision() {
    let fixture = Fixture::new();
    let store = WorkspaceStore::open(&fixture.db()).await.unwrap();
    store
        .commit(&document(), None, "history-fixture")
        .await
        .unwrap();
    let mut connection = fixture.connection().await;
    sqlx::query(
        "WITH RECURSIVE sequence(revision) AS (
           SELECT 2 UNION ALL SELECT revision + 1 FROM sequence WHERE revision < 2050
         ) INSERT INTO revisions(document_id,revision,name,hash,snapshot,updated_at,deleted,encoding)
         SELECT r.document_id,sequence.revision,r.name,r.hash,r.snapshot,r.updated_at,r.deleted,r.encoding
         FROM revisions r CROSS JOIN sequence WHERE r.document_id=? AND r.revision=1",
    ).bind(ID).execute(&mut connection).await.unwrap();
    sqlx::query("UPDATE documents SET head_revision=2050 WHERE id=?")
        .bind(ID)
        .execute(&mut connection)
        .await
        .unwrap();

    let mut cursor = None;
    let mut revisions = Vec::new();
    for _ in 0..3 {
        let result = store.revisions(ID, cursor).await.unwrap();
        revisions.extend(
            result["revisions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row["revision"].as_i64().unwrap()),
        );
        cursor = result["nextBeforeRevision"].as_i64();
        assert_eq!(result["hasMore"].as_bool(), Some(cursor.is_some()));
        if cursor.is_none() {
            break;
        }
    }
    assert!(cursor.is_none());
    assert_eq!(revisions, (1..=2050).rev().collect::<Vec<_>>());
    let empty = store.revisions(ID, Some(1)).await.unwrap();
    assert_eq!(empty["revisions"], json!([]));
}

#[tokio::test]
async fn milestone_only_revision_cursor_filters_before_limit() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store.commit(&document(), None, "m1").await.unwrap();
    store
        .label_revision(ID, 1, "Release", Some("first"))
        .await
        .unwrap();
    for index in 2..=4 {
        let mut next = document();
        next["name"] = json!(format!("edit-{index}"));
        store
            .commit(&next, Some(index - 1), &format!("m{index}"))
            .await
            .unwrap();
    }
    store.label_revision(ID, 4, "Final", None).await.unwrap();
    let all = store.revisions(ID, None).await.unwrap();
    assert_eq!(
        all["revisions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["revision"].as_i64().unwrap())
            .collect::<Vec<_>>(),
        vec![4, 3, 2, 1]
    );
    let milestones = store.revisions_filtered(ID, None, true).await.unwrap();
    let rows = milestones["revisions"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["revision"], 4);
    assert_eq!(rows[0]["isMilestone"], true);
    assert_eq!(rows[1]["revision"], 1);
    assert_eq!(rows[1]["milestoneTitle"], "Release");
    assert_eq!(milestones["hasMore"], false);
    let earlier = store.revisions_filtered(ID, Some(4), true).await.unwrap();
    assert_eq!(earlier["revisions"].as_array().unwrap().len(), 1);
    assert_eq!(earlier["revisions"][0]["revision"], 1);
    store.close().await;
}

#[tokio::test]
async fn commit_restart_history_and_identical_retry_return_original_revision() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let first = store.commit(&document(), None, "create-1").await.unwrap();
    assert_eq!(first.revision, 1);
    assert_eq!(store.read(ID, None).await.unwrap().document, document());
    let mut next = document();
    next["name"] = json!("第二版");
    let second = store.commit(&next, Some(1), "change-2").await.unwrap();
    assert_eq!(second.revision, 2);
    assert_ne!(first.hash, second.hash);
    assert_eq!(
        store.commit(&document(), None, "create-1").await.unwrap(),
        first
    );
    assert_eq!(store.read(ID, None).await.unwrap().entry.revision, 2);
    store.close().await;
    let reopened = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(reopened.read(ID, None).await.unwrap().document, next);
    assert_eq!(
        reopened.read(ID, Some(1)).await.unwrap().document,
        document()
    );
    assert_eq!(
        reopened.commit(&next, Some(1), "change-2").await.unwrap(),
        second
    );
    let history = reopened.revisions(ID, None).await.unwrap();
    assert_eq!(history["revisions"].as_array().unwrap().len(), 2);
    assert_eq!(history["revisions"][0]["revision"], 2);
    assert_eq!(history["hasMore"], false);
    reopened.close().await;
}

#[tokio::test]
async fn legacy_x86_shani_reserve_marker_still_opens_and_commits_new_revisions() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let first = store.commit(&document(), None, "create-v1").await.unwrap();
    store.close().await;
    let reserve = f.0.join(".workspace.sqlite3.reopen-space-v1");
    assert!(reserve.is_file(), "a clean commit keeps a reopen reserve");
    let mut bytes = fs::read(&reserve).unwrap();
    let legacy = format!(
        "Futureox SQLite workspace reopen reserve v1\n{}\n",
        futureox_design_kernel::native_accel::legacy_sha256_hex(
            f.db().as_os_str().as_encoded_bytes()
        )
    );
    let start = bytes.len() - legacy.len();
    bytes[start..].copy_from_slice(legacy.as_bytes());
    fs::write(&reserve, &bytes).unwrap();

    // A pre-fix x86 SHA-NI reserve still opens and permits new commits.
    let upgraded = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(upgraded.read(ID, None).await.unwrap().entry, first);
    let mut next = document();
    next["name"] = json!("升级后第二版");
    let second = upgraded.commit(&next, Some(1), "upgrade-v2").await.unwrap();
    assert_eq!(second.revision, 2);
    assert_eq!(
        second.hash,
        futureox_design_kernel::native_accel::sha256_hex(&serde_json::to_vec(&next).unwrap())
    );
    assert_eq!(upgraded.read(ID, None).await.unwrap().document, next);
    upgraded.close().await;
    assert_eq!(
        fs::read(&reserve).unwrap(),
        bytes,
        "accepting a legacy marker never rewrites the reserve"
    );

    // A damaged marker is still rejected instead of silently accepted.
    let mut damaged = bytes;
    *damaged.last_mut().unwrap() ^= 1;
    fs::write(&reserve, &damaged).unwrap();
    let readonly = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(readonly.read(ID, None).await.unwrap().document, next);
    assert_eq!(
        readonly
            .commit(&next, Some(2), "damaged-reserve")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_STORAGE_FULL"
    );
    readonly.close().await;
}

#[tokio::test]
async fn copied_profile_workspace_reopens_and_commits_without_false_storage_full_6688() {
    let src = Fixture::new();
    let store = WorkspaceStore::open(&src.db()).await.unwrap();
    let first = store.commit(&document(), None, "create-v1").await.unwrap();
    store.close().await;

    let src_reserve = src.0.join(".workspace.sqlite3.reopen-space-v1");
    assert!(src_reserve.is_file(), "source workspace keeps a reopen reserve");
    let src_reserve_bytes = fs::read(&src_reserve).unwrap();

    // Simulate copying a desktop profile directory (e.g. /tmp/forma-desktop-profile-copy).
    let copy = Fixture::new();
    fs::copy(src.db(), copy.db()).unwrap();
    let copy_reserve = copy.0.join(".workspace.sqlite3.reopen-space-v1");
    fs::write(&copy_reserve, &src_reserve_bytes).unwrap();

    let copied_store = WorkspaceStore::open(&copy.db()).await.unwrap();
    assert_eq!(copied_store.read(ID, None).await.unwrap().entry, first);

    let mut merged = document();
    merged["name"] = json!("合并后");
    let second = copied_store
        .commit(&merged, Some(1), "flatten-v2")
        .await
        .expect("commit in copied profile must not falsely report WORKSPACE_STORAGE_FULL");
    assert_eq!(second.revision, 2);

    let undo = copied_store
        .commit(&document(), Some(2), "undo-v3")
        .await
        .expect("undo commit in copied profile must succeed");
    assert_eq!(undo.revision, 3);
    copied_store.close().await;

    assert_ne!(
        fs::read(&copy_reserve).unwrap(),
        src_reserve_bytes,
        "copied profile reserve should refresh to the copied database path"
    );
    assert_eq!(
        fs::read(&src_reserve).unwrap(),
        src_reserve_bytes,
        "source profile reserve must stay unchanged"
    );
}

#[tokio::test]
async fn legacy_x86_shani_mutation_receipt_replays_and_new_receipts_use_canonical_hash() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let first = store
        .commit(&document(), None, "legacy-create")
        .await
        .unwrap();
    store.close().await;
    let expected: Option<i64> = None;
    let payload = serde_json::to_vec(&json!(["commit", expected, &first.hash])).unwrap();
    let legacy = futureox_design_kernel::native_accel::legacy_sha256_hex(&payload);
    let canonical = futureox_design_kernel::native_accel::sha256_hex(&payload);
    assert_ne!(legacy, canonical);
    let mut connection = f.connection().await;
    sqlx::query("UPDATE mutations SET request_hash=? WHERE mutation_id=?")
        .bind(&legacy)
        .bind("legacy-create")
        .execute(&mut connection)
        .await
        .unwrap();
    connection.close().await.unwrap();

    let upgraded = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(
        upgraded
            .commit(&document(), None, "legacy-create")
            .await
            .unwrap(),
        first
    );
    let mut changed = document();
    changed["name"] = json!("different");
    assert_eq!(
        upgraded
            .commit(&changed, None, "legacy-create")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_MUTATION_CONFLICT"
    );
    assert_eq!(
        upgraded.revisions(ID, None).await.unwrap()["revisions"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    let mut next = document();
    next["name"] = json!("第二版");
    let second = upgraded
        .commit(&next, Some(1), "fresh-write")
        .await
        .unwrap();
    let expected: Option<i64> = Some(1);
    let fresh_payload = serde_json::to_vec(&json!(["commit", expected, &second.hash])).unwrap();
    let mut connection = f.connection().await;
    let stored: String =
        sqlx::query_scalar("SELECT request_hash FROM mutations WHERE mutation_id=?")
            .bind("fresh-write")
            .fetch_one(&mut connection)
            .await
            .unwrap();
    connection.close().await.unwrap();
    assert_eq!(
        stored,
        futureox_design_kernel::native_accel::sha256_hex(&fresh_payload)
    );
    upgraded.close().await;
}

#[tokio::test]
async fn legacy_x86_shani_purge_receipt_replays_and_rejects_changed_request() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store.commit(&document(), None, "create").await.unwrap();
    let trashed = store.trash(ID, 1, "trash", true).await.unwrap();
    let purged = store
        .purge(ID, trashed.revision, "purge-legacy")
        .await
        .unwrap();
    store.close().await;
    let payload = serde_json::to_vec(&json!(["purge", ID, trashed.revision])).unwrap();
    let legacy = futureox_design_kernel::native_accel::legacy_sha256_hex(&payload);
    let mut connection = f.connection().await;
    sqlx::query("UPDATE purge_receipts SET request_hash=? WHERE mutation_id=?")
        .bind(&legacy)
        .bind("purge-legacy")
        .execute(&mut connection)
        .await
        .unwrap();
    connection.close().await.unwrap();
    let upgraded = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(
        upgraded
            .purge(ID, trashed.revision, "purge-legacy")
            .await
            .unwrap(),
        purged
    );
    assert_eq!(
        upgraded
            .purge(ID, 1, "purge-legacy")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_MUTATION_CONFLICT"
    );
    upgraded.close().await;
}

#[tokio::test]
async fn revision_conflicts_and_mutation_reuse_do_not_change_durable_head() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store.commit(&document(), None, "same").await.unwrap();
    let mut changed = document();
    changed["name"] = json!("different");
    assert_eq!(
        store.commit(&changed, None, "same").await.unwrap_err().code,
        "WORKSPACE_MUTATION_CONFLICT"
    );
    assert_eq!(
        store
            .commit(&document(), Some(1), "same")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_MUTATION_CONFLICT"
    );
    assert_eq!(
        store.commit(&changed, None, "new").await.unwrap_err().code,
        "WORKSPACE_CONFLICT"
    );
    assert_eq!(
        store
            .commit(&changed, Some(2), "new")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_CONFLICT"
    );
    assert_eq!(store.read(ID, None).await.unwrap().document, document());
    assert_eq!(
        store.revisions(ID, None).await.unwrap()["revisions"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    store.close().await;
}

#[tokio::test]
async fn trash_undelete_and_history_restore_create_new_revisions_with_cas() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store.commit(&document(), None, "c1").await.unwrap();
    let mut next = document();
    next["name"] = json!("edit");
    store.commit(&next, Some(1), "c2").await.unwrap();
    let trashed = store.trash(ID, 2, "trash", true).await.unwrap();
    assert!(trashed.deleted);
    assert_eq!(trashed.revision, 3);
    assert_eq!(store.trash(ID, 2, "trash", true).await.unwrap(), trashed);
    assert!(
        store.list(false).await.unwrap()["documents"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        store.list(true).await.unwrap()["documents"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        store.commit(&next, Some(3), "c3").await.unwrap_err().code,
        "WORKSPACE_DELETED"
    );
    assert_eq!(
        store.restore(ID, 1, 2, "restore").await.unwrap_err().code,
        "WORKSPACE_CONFLICT"
    );
    // History restore must not resurrect a trashed document; undelete through trash first.
    assert_eq!(
        store.restore(ID, 1, 3, "restore").await.unwrap_err().code,
        "WORKSPACE_DELETED"
    );
    let undeleted = store.trash(ID, 3, "undelete", false).await.unwrap();
    assert!(!undeleted.deleted);
    assert_eq!(undeleted.revision, 4);
    let restored = store.restore(ID, 1, 4, "restore").await.unwrap();
    assert_eq!(restored.entry.revision, 5);
    assert!(!restored.entry.deleted);
    assert_eq!(restored.document, document());
    assert_eq!(
        store.restore(ID, 1, 4, "restore").await.unwrap().entry,
        restored.entry
    );
    assert_eq!(
        store.revisions(ID, Some(5)).await.unwrap()["revisions"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    store.trash(ID, 5, "trash2", true).await.unwrap();
    let undeleted = store.trash(ID, 6, "undelete2", false).await.unwrap();
    assert!(!undeleted.deleted);
    assert_eq!(undeleted.revision, 7);
    assert_eq!(
        store
            .trash("20000000-0000-0000-0000-000000000001", 1, "missing", true)
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_CONFLICT"
    );
    assert_eq!(
        store.list(true).await.unwrap()["documents"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    store.close().await;
}

#[tokio::test]
async fn failed_sql_commit_rolls_back_snapshot_head_and_idempotency_receipt() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store.commit(&document(), None, "c1").await.unwrap();
    let mut conn = f.connection().await;
    conn.execute("CREATE TRIGGER fail_receipt BEFORE INSERT ON mutations BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END").await.unwrap();
    let mut next = document();
    next["name"] = json!("must rollback");
    assert!(store.commit(&next, Some(1), "c2").await.is_err());
    assert_eq!(store.read(ID, None).await.unwrap().document, document());
    assert_eq!(
        store.revisions(ID, None).await.unwrap()["revisions"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let receipts: i64 = sqlx::query_scalar("SELECT count(*) FROM mutations WHERE mutation_id='c2'")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    assert_eq!(receipts, 0);
    // A reconnect verifies rollback on disk, rather than only the same pool.
    store.close().await;
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(store.read(ID, None).await.unwrap().document, document());
    assert_eq!(
        store.revisions(ID, None).await.unwrap()["revisions"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    conn.execute("DROP TRIGGER fail_receipt").await.unwrap();
    assert_eq!(
        store.commit(&next, Some(1), "c2").await.unwrap().revision,
        2
    );
    conn.close().await.unwrap();
    store.close().await;
}

#[tokio::test]
async fn concurrent_stores_have_only_one_successful_writer_for_a_revision() {
    let f = Fixture::new();
    let a = WorkspaceStore::open(&f.db()).await.unwrap();
    a.commit(&document(), None, "c1").await.unwrap();
    let b = WorkspaceStore::open(&f.db()).await.unwrap();
    let mut left = document();
    left["name"] = json!("left");
    let mut right = document();
    right["name"] = json!("right");
    let (l, r) = tokio::join!(
        a.commit(&left, Some(1), "left"),
        b.commit(&right, Some(1), "right")
    );
    assert_eq!(usize::from(l.is_ok()) + usize::from(r.is_ok()), 1);
    assert_eq!(
        l.err().or_else(|| r.err()).unwrap().code,
        "WORKSPACE_CONFLICT"
    );
    assert_eq!(a.read(ID, None).await.unwrap().entry.revision, 2);
    a.close().await;
    b.close().await;
}

#[tokio::test]
async fn invalid_kernel_input_and_invalid_requests_never_create_documents() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let mut invalid = document();
    invalid["pages"] = json!([]);
    assert_eq!(
        store.commit(&invalid, None, "bad").await.unwrap_err().code,
        "INVALID_DOCUMENT"
    );
    assert_eq!(
        store
            .commit(&document(), Some(0), "bad")
            .await
            .unwrap_err()
            .code,
        "INVALID_REQUEST"
    );
    assert_eq!(
        store
            .commit(&document(), None, "../bad")
            .await
            .unwrap_err()
            .code,
        "INVALID_REQUEST"
    );
    assert_eq!(
        store.read("../path", None).await.unwrap_err().code,
        "INVALID_REQUEST"
    );
    assert_eq!(
        store.read(ID, Some(0)).await.unwrap_err().code,
        "INVALID_REQUEST"
    );
    assert!(
        store.list(true).await.unwrap()["documents"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    store.close().await;
}

#[tokio::test]
async fn future_corrupt_and_unrelated_databases_are_retained_without_reset() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store.commit(&document(), None, "c1").await.unwrap();
    store.close().await;
    let mut conn = f.connection().await;
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        .await
        .unwrap();
    conn.execute("PRAGMA user_version=99").await.unwrap();
    conn.close().await.unwrap();
    let original = fs::read(f.db()).unwrap();
    let error = WorkspaceStore::open(&f.db()).await.err().unwrap();
    assert_eq!(error.code, "WORKSPACE_FUTURE_SCHEMA");
    assert_eq!(fs::read(f.db()).unwrap(), original);
    let broken = f.0.join("broken.sqlite3");
    fs::write(&broken, b"retained invalid database").unwrap();
    assert_eq!(
        WorkspaceStore::open(&broken).await.err().unwrap().code,
        "WORKSPACE_CORRUPT"
    );
    assert_eq!(fs::read(&broken).unwrap(), b"retained invalid database");
    let unrelated = f.0.join("unrelated.sqlite3");
    fs::write(&unrelated, []).unwrap();
    let mut conn =
        SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&unrelated))
            .await
            .unwrap();
    conn.execute("CREATE TABLE keep_me(value TEXT)")
        .await
        .unwrap();
    conn.close().await.unwrap();
    let original = fs::read(&unrelated).unwrap();
    assert_eq!(
        WorkspaceStore::open(&unrelated).await.err().unwrap().code,
        "WORKSPACE_CORRUPT"
    );
    assert_eq!(fs::read(unrelated).unwrap(), original);
}

#[tokio::test]
async fn snapshot_corruption_is_reported_and_never_overwritten_by_commit_or_restore() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store.commit(&document(), None, "c1").await.unwrap();
    let mut conn = f.connection().await;
    conn.execute("UPDATE revisions SET snapshot=x'7b7d' WHERE revision=1")
        .await
        .unwrap();
    assert_eq!(
        store.read(ID, None).await.unwrap_err().code,
        "WORKSPACE_CORRUPT"
    );
    assert_eq!(
        store
            .commit(&document(), Some(1), "c2")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_CORRUPT"
    );
    assert_eq!(
        store.restore(ID, 1, 1, "r").await.unwrap_err().code,
        "WORKSPACE_CORRUPT"
    );
    let bytes: Vec<u8> = sqlx::query_scalar("SELECT snapshot FROM revisions WHERE revision=1")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    assert_eq!(bytes, b"{}");
    conn.close().await.unwrap();
    store.close().await;
}

#[tokio::test]
async fn embedded_resource_strings_and_float_bits_survive_commit_restart_and_restore() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let mut doc = document();
    // This verifies storage bytes, not font decoding or image rendering. Actual
    // model resource fields and unknown compatible fields are all preserved.
    doc["fonts"] = json!({"embedded-font":{"family":"Fixture","data":"AAEC/f7/AA=="}});
    let node = "10000000-0000-0000-0000-000000000003";
    doc["pages"][0]["children"] = json!([node]);
    doc["nodes"][node] = json!({"id":node,"kind":"rectangle","width":1.23456789012345,"height":20,
        "fills":[{"kind":"image","color":"#ffffff","image":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD9sAAAAASUVORK5CYII="}]});
    let bytes = serde_json::to_vec(&doc).unwrap();
    store.commit(&doc, None, "assets").await.unwrap();
    store.close().await;
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let reopened = store.read(ID, None).await.unwrap();
    assert_eq!(serde_json::to_vec(&reopened.document).unwrap(), bytes);
    for index in [0, 1] {
        assert_eq!(
            reopened.document["extensionData"]["nested"][index]
                .as_f64()
                .unwrap()
                .to_bits(),
            doc["extensionData"]["nested"][index]
                .as_f64()
                .unwrap()
                .to_bits()
        );
    }
    let restored = store.restore(ID, 1, 1, "restore-assets").await.unwrap();
    assert_eq!(serde_json::to_vec(&restored.document).unwrap(), bytes);
    store.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn protocol_enforces_required_revision_and_reports_optional_store_health() {
    let f = Fixture::new();
    let absent = Arc::new(Backend::new(&f.0.join("recovery-old")).unwrap());
    let health = request(absent.clone(), "health", json!({}))
        .await
        .result
        .unwrap();
    assert_eq!(health["workspaceAvailable"], false);
    assert_eq!(
        request(absent, "workspace.list", json!({}))
            .await
            .error
            .unwrap()
            .code,
        "WORKSPACE_UNAVAILABLE"
    );
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let backend = Arc::new(
        Backend::new(&f.0.join("recovery"))
            .unwrap()
            .with_workspace(store),
    );
    assert_eq!(
        request(backend.clone(), "health", json!({}))
            .await
            .result
            .unwrap()["workspaceAvailable"],
        true
    );
    let missing = request(
        backend.clone(),
        "workspace.commit",
        json!({"document":document(),"mutationId":"a"}),
    )
    .await;
    assert_eq!(missing.error.unwrap().code, "INVALID_REQUEST");
    let created = request(
        backend.clone(),
        "workspace.commit",
        json!({"document":document(),"expectedRevision":null,"mutationId":"a"}),
    )
    .await;
    assert_eq!(created.result.unwrap()["revision"], 1);
    for extra in [json!({"limit":99999}), json!({"path":"secret"})] {
        let mut params = json!({"id":ID,"revision":1,"nodeIds":[ID]});
        params
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert_eq!(
            request(backend.clone(), "workspace.nodes", params)
                .await
                .error
                .unwrap()
                .code,
            "INVALID_REQUEST"
        );
    }
    assert_eq!(
        request(backend.clone(), "workspace.open", json!({"id":ID}))
            .await
            .result
            .unwrap()["document"],
        document()
    );
    assert_eq!(
        request(backend.clone(), "workspace.list", json!({}))
            .await
            .result
            .unwrap()["documents"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    backend.close_stores().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn real_stdio_process_commits_drains_and_reopens_the_same_workspace() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let f = Fixture::new();
    for pass in 0..2 {
        let root = f.0.clone();
        let output = tokio::task::spawn_blocking(move || {
            let mut child = Command::new(env!("CARGO_BIN_EXE_futureox-design-desktop-backend"))
                .args(["--recovery-dir", root.join("recovery").to_str().unwrap(), "--workspace-db", root.join("workspace.sqlite3").to_str().unwrap()])
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
            let mut input = child.stdin.take().unwrap();
            writeln!(input, "{}", json!({"id":"health","method":"health","params":{}})).unwrap();
            if pass == 0 { writeln!(input, "{}", json!({"id":"commit","method":"workspace.commit","params":{"document":document(),"expectedRevision":null,"mutationId":"process-create"}})).unwrap(); }
            writeln!(input, "{}", json!({"id":"open","method":"workspace.open","params":{"id":ID}})).unwrap();
            drop(input);
            child.wait_with_output().unwrap()
        }).await.unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let replies = String::from_utf8(output.stdout)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            replies.iter().find(|r| r["id"] == "health").unwrap()["result"]["workspaceAvailable"],
            true
        );
        assert_eq!(
            replies.iter().find(|r| r["id"] == "open").unwrap()["result"]["document"],
            document()
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn database_and_journal_symlinks_are_rejected() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let f = Fixture::new();
    let target = f.0.join("target");
    fs::write(&target, b"leave alone").unwrap();
    symlink(&target, f.db()).unwrap();
    assert!(WorkspaceStore::open(&f.db()).await.is_err());
    assert_eq!(fs::read(&target).unwrap(), b"leave alone");
    fs::remove_file(f.db()).unwrap();
    symlink(&target, f.0.join("workspace.sqlite3-wal")).unwrap();
    assert!(WorkspaceStore::open(&f.db()).await.is_err());
    assert_eq!(fs::read(&target).unwrap(), b"leave alone");
    fs::remove_file(f.0.join("workspace.sqlite3-wal")).unwrap();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(
        fs::metadata(f.db()).unwrap().permissions().mode() & 0o777,
        0o600
    );
    store.close().await;
}

#[tokio::test]
async fn local_views_publish_peer_cursors_and_change_notifications_across_stores() {
    use futureox_design_desktop_backend::workspace::LocalPresence;
    use futureox_design_kernel::protocol::Envelope;
    let f = Fixture::new();
    let a = WorkspaceStore::open(&f.db()).await.unwrap();
    let b = WorkspaceStore::open(&f.db()).await.unwrap();
    a.commit(&document(), None, "create-live").await.unwrap();
    let p = LocalPresence {
        id: "10000000-0000-0000-0000-000000000011".into(),
        name: "Window A".into(),
        document_id: ID.into(),
        page_id: "10000000-0000-0000-0000-000000000002".into(),
        view: [0., 0., 1.],
        cursor: Some([12.25, 16.125]),
        selection: vec![],
        writing: false,
    };
    let first = a
        .observe(
            Envelope::Subscribe {
                view_name: "workspace".into(),
                view_hash: String::new(),
            },
            p.clone(),
        )
        .await
        .unwrap();
    assert_eq!(first["changed"], true);
    assert_eq!(first["peers"].as_array().unwrap().len(), 0);
    let mut q = p.clone();
    q.id = "10000000-0000-0000-0000-000000000012".into();
    q.name = "Window B".into();
    q.cursor = Some([31., 42.]);
    let second = b
        .observe(
            Envelope::Subscribe {
                view_name: "workspace".into(),
                view_hash: first["viewHash"].as_str().unwrap().into(),
            },
            q.clone(),
        )
        .await
        .unwrap();
    assert_eq!(second["changed"], false);
    assert_eq!(second["peers"][0]["cursor"], json!([12.25, 16.125]));
    assert!(second["documents"].is_null());
    let mut edited = document();
    edited["name"] = json!("Changed in second window");
    b.commit(&edited, Some(1), "second-window-edit")
        .await
        .unwrap();
    let update = a
        .observe(
            Envelope::Subscribe {
                view_name: "workspace".into(),
                view_hash: first["viewHash"].as_str().unwrap().into(),
            },
            p.clone(),
        )
        .await
        .unwrap();
    assert_eq!(update["changed"], true);
    assert_eq!(update["documents"][0]["revision"], 2);
    assert_eq!(update["peers"][0]["id"], q.id);
    b.leave_session(&q.id).await.unwrap();
    let update = a
        .observe(
            Envelope::Subscribe {
                view_name: "workspace".into(),
                view_hash: update["viewHash"].as_str().unwrap().into(),
            },
            p,
        )
        .await
        .unwrap();
    assert_eq!(update["peers"].as_array().unwrap().len(), 0);
    a.close().await;
    b.close().await;
}

// A real external SQLite writer holds the lock, while a current-thread Tokio
// runtime must continue polling timers. No socket, mocked database or GPU.
#[tokio::test(flavor = "current_thread")]
async fn sqlite_busy_is_retryable_and_does_not_block_tokio_or_lose_acknowledged_data() {
    use std::time::Duration;
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let first = store
        .commit(&document(), None, "busy-create")
        .await
        .unwrap();
    let mut external = f.connection().await;
    external.execute("BEGIN IMMEDIATE").await.unwrap();
    let mut next = document();
    next["name"] = json!("after contention");
    let ticks = std::cell::Cell::new(0usize);
    let commit = store.commit(&next, Some(1), "busy-retry");
    tokio::pin!(commit);
    let error = loop {
        tokio::select! {
            result = &mut commit => break result.unwrap_err(),
            _ = tokio::time::sleep(Duration::from_millis(10)) => ticks.set(ticks.get() + 1),
        }
    };
    assert_eq!(error.code, "WORKSPACE_BUSY");
    assert!(
        ticks.get() >= 10,
        "SQLite busy wait blocked the async runtime"
    );
    external.execute("ROLLBACK").await.unwrap();
    assert_eq!(store.read(ID, None).await.unwrap().entry, first);
    let second = store.commit(&next, Some(1), "busy-retry").await.unwrap();
    external.close().await.unwrap();
    store.close().await;
    let reopened = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(
        reopened.read(ID, Some(1)).await.unwrap().document,
        document()
    );
    assert_eq!(reopened.read(ID, None).await.unwrap().document, next);
    assert_eq!(
        reopened.commit(&next, Some(1), "busy-retry").await.unwrap(),
        second
    );
    reopened.close().await;
}

#[tokio::test(flavor = "current_thread")]
async fn cancelled_lock_wait_has_no_partial_revision_and_identical_retry_is_safe() {
    use std::time::Duration;
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store
        .commit(&document(), None, "cancel-create")
        .await
        .unwrap();
    let mut external = f.connection().await;
    external.execute("BEGIN IMMEDIATE").await.unwrap();
    let mut next = document();
    next["name"] = json!("retry after cancellation");
    // timeout drops the public API future while SQLite's worker is waiting to
    // begin. It does not claim that an already committed mutation was undone.
    assert!(
        tokio::time::timeout(
            Duration::from_millis(100),
            store.commit(&next, Some(1), "cancel-retry"),
        )
        .await
        .is_err()
    );
    external.execute("ROLLBACK").await.unwrap();
    // The next acquisition also proves the cancelled begin released its lock.
    let head = tokio::time::timeout(Duration::from_secs(5), store.read(ID, None))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(head.entry.revision, 1);
    let receipt: i64 =
        sqlx::query_scalar("SELECT count(*) FROM mutations WHERE mutation_id='cancel-retry'")
            .fetch_one(&mut external)
            .await
            .unwrap();
    assert_eq!(receipt, 0);
    let committed = store.commit(&next, Some(1), "cancel-retry").await.unwrap();
    external.close().await.unwrap();
    store.close().await;
    let reopened = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(
        reopened
            .commit(&next, Some(1), "cancel-retry")
            .await
            .unwrap(),
        committed
    );
    assert_eq!(
        reopened.revisions(ID, None).await.unwrap()["revisions"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    reopened.close().await;
}

#[tokio::test]
async fn permanent_delete_and_empty_trash_remove_rows_assets_and_history() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store.commit(&document(), None, "c1").await.unwrap();
    // An active document cannot be purged before it enters the trash.
    assert_eq!(
        store.purge(ID, 1, "purge-active").await.unwrap_err().code,
        "WORKSPACE_NOT_TRASHED"
    );
    let trashed = store.trash(ID, 1, "trash", true).await.unwrap();
    assert_eq!(
        store.purge(ID, 1, "purge-stale").await.unwrap_err().code,
        "WORKSPACE_CONFLICT"
    );
    let purged = store.purge(ID, trashed.revision, "purge").await.unwrap();
    assert_eq!(purged, trashed);
    // The same mutation replays the receipt after every document row is gone.
    assert_eq!(
        store.purge(ID, trashed.revision, "purge").await.unwrap(),
        purged
    );
    // An unknown mutation for a document that no longer exists fails closed.
    assert_eq!(
        store
            .purge(ID, trashed.revision, "other")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_NOT_FOUND"
    );
    assert_eq!(
        store.read(ID, None).await.unwrap_err().code,
        "WORKSPACE_NOT_FOUND"
    );
    assert!(
        store.list(true).await.unwrap()["documents"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    let second = "10000000-0000-0000-0000-000000000003";
    let mut other = document();
    other["id"] = json!(second);
    store.commit(&other, None, "second").await.unwrap();
    store.trash(second, 1, "trash-second", true).await.unwrap();
    let emptied = store.empty_trash().await.unwrap();
    assert_eq!(emptied["documents"].as_array().unwrap().len(), 1);
    assert_eq!(emptied["documents"][0]["id"], json!(second));
    assert!(emptied["reclaimedBytes"].as_u64().is_some());
    assert!(emptied["bytesAfter"].as_u64().unwrap() <= emptied["bytesBefore"].as_u64().unwrap());
    assert!(
        store.list(true).await.unwrap()["documents"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(f.db().is_file());
    let mut connection = f.connection().await;
    let revisions: i64 = sqlx::query_scalar("SELECT count(*) FROM revisions")
        .fetch_one(&mut connection)
        .await
        .unwrap();
    let assets: i64 = sqlx::query_scalar("SELECT count(*) FROM assets")
        .fetch_one(&mut connection)
        .await
        .unwrap();
    let milestones: i64 = sqlx::query_scalar("SELECT count(*) FROM revision_milestones")
        .fetch_one(&mut connection)
        .await
        .unwrap();
    assert_eq!((revisions, assets, milestones), (0, 0, 0));
    store.close().await;
    let reopened = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(reopened.list(true).await.unwrap()["documents"], json!([]));
    reopened.close().await;
}

#[tokio::test]
#[ignore = "explicit large workspace acceptance requires a document allowance over 132 MiB"]
async fn workspace_beyond_delta_lru_reopens_after_equal_and_variable_length_writes() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let key = "30000000-0000-4000-8000-000000000002";
    let mut doc = document();
    doc["extensionData"]["extra"] = Value::String("q".repeat(132 * 1024 * 1024));
    doc["pages"][0]["children"] = json!([key]);
    doc["nodes"][key] = json!({"id":key,"kind":"rectangle","width":10,"height":11,"name":"init"});
    let first = store.commit(&doc, None, "oversize").await.unwrap();
    drop(doc);
    let mut head = first.clone();
    for (i, name) in ["test", "next", "变长", "init"].into_iter().enumerate() {
        let patch = serde_json::from_value(json!({"nodes":{(key):{"name":name}}})).unwrap();
        let started = std::time::Instant::now();
        head = store
            .commit_delta(ID, head.revision, &format!("edit-{i}"), patch)
            .await
            .unwrap();
        println!(
            "edit={i} elapsed_ms={:.2}",
            started.elapsed().as_secs_f64() * 1000.
        );
        let selected = store
            .read_nodes(ID, head.revision, vec![key.into()])
            .await
            .unwrap();
        assert_eq!(selected["nodes"][key]["name"], name);
    }
    assert_eq!(head.hash, first.hash);
    store.close().await;
    let reopened = WorkspaceStore::open(&f.db()).await.unwrap();
    let saved = reopened.read(ID, None).await.unwrap();
    assert_eq!(saved.entry, head);
    assert_eq!(
        saved.document["extensionData"]["extra"]
            .as_str()
            .unwrap()
            .len(),
        132 * 1024 * 1024
    );
    reopened.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workspace_list_cursor_pages_ties_and_filters_trash() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let ids = [
        "00000000-0000-4000-8000-000000000001",
        "00000000-0000-4000-8000-000000000002",
        "00000000-0000-4000-8000-000000000003",
        "00000000-0000-4000-8000-000000000004",
        "00000000-0000-4000-8000-000000000005",
        "00000000-0000-4000-8000-000000000006",
    ];
    for (index, id) in ids.iter().enumerate() {
        let mut doc = document();
        doc["id"] = json!(id);
        doc["name"] = json!(format!("Paged {index}"));
        store
            .commit(&doc, None, &format!("page-create-{index}"))
            .await
            .unwrap();
    }
    store.trash(ids[3], 1, "page-trash", true).await.unwrap();
    store.close().await;
    let mut connection = f.connection().await;
    for (id, updated_at) in [
        (ids[0], 300),
        (ids[1], 200),
        (ids[2], 200),
        (ids[3], 100),
        (ids[4], 200),
        (ids[5], 50),
    ] {
        sqlx::query("UPDATE revisions SET updated_at=? WHERE document_id=? AND revision=(SELECT head_revision FROM documents WHERE id=?)")
            .bind(updated_at)
            .bind(id)
            .bind(id)
            .execute(&mut connection)
            .await
            .unwrap();
    }
    connection.close().await.unwrap();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let backend = Arc::new(
        Backend::new(&f.0.join("recovery"))
            .unwrap()
            .with_workspace(store),
    );
    let document_ids = |value: &Value| -> Vec<String> {
        value["documents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["id"].as_str().unwrap().to_owned())
            .collect()
    };
    let first = request(backend.clone(), "workspace.list", json!({"limit": 2}))
        .await
        .result
        .unwrap();
    assert_eq!(document_ids(&first), vec![ids[0], ids[1]]);
    assert_eq!(first["hasMore"], true);
    assert_eq!(first["nextBeforeUpdatedAt"], 200);
    assert_eq!(first["nextBeforeId"], ids[1]);
    let second = request(
        backend.clone(),
        "workspace.list",
        json!({"limit": 2, "beforeUpdatedAt": first["nextBeforeUpdatedAt"], "beforeId": first["nextBeforeId"]}),
    )
    .await
    .result
    .unwrap();
    assert_eq!(document_ids(&second), vec![ids[2], ids[4]]);
    assert_eq!(second["hasMore"], true);
    assert_eq!(second["nextBeforeUpdatedAt"], 200);
    assert_eq!(second["nextBeforeId"], ids[4]);
    let third = request(
        backend.clone(),
        "workspace.list",
        json!({"limit": 2, "beforeUpdatedAt": second["nextBeforeUpdatedAt"], "beforeId": second["nextBeforeId"]}),
    )
    .await
    .result
    .unwrap();
    assert_eq!(document_ids(&third), vec![ids[5]]);
    assert_eq!(third["hasMore"], false);
    assert!(third["nextBeforeUpdatedAt"].is_null());
    assert!(third["nextBeforeId"].is_null());
    let trash = request(
        backend.clone(),
        "workspace.list",
        json!({"limit": 1, "deletedOnly": true}),
    )
    .await
    .result
    .unwrap();
    assert_eq!(document_ids(&trash), vec![ids[3]]);
    assert_eq!(trash["hasMore"], false);
    for params in [
        json!({"limit": 2, "beforeUpdatedAt": 200}),
        json!({"limit": 2, "beforeUpdatedAt": 200, "beforeId": "not-a-uuid"}),
        json!({"limit": 0}),
        json!({"limit": 1, "deletedOnly": "yes"}),
    ] {
        assert_eq!(
            request(backend.clone(), "workspace.list", params)
                .await
                .error
                .unwrap()
                .code,
            "INVALID_REQUEST"
        );
    }
    backend.close_stores().await;
}

#[tokio::test]
async fn trash_and_restore_metadata_revisions_share_snapshot_without_copying() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store.commit(&document(), None, "meta-c1").await.unwrap();
    let mut edited = document();
    edited["name"] = json!("metadata edited");
    store.commit(&edited, Some(1), "meta-c2").await.unwrap();
    let mut connection = f.connection().await;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut connection)
        .await
        .unwrap();
    assert_eq!(version, SCHEMA_VERSION);
    let snapshot_len: i64 = sqlx::query_scalar(
        "SELECT length(snapshot) FROM revisions WHERE document_id=? AND revision=2",
    )
    .bind(ID)
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert!(snapshot_len > 16);
    let trashed = store.trash(ID, 2, "meta-trash", true).await.unwrap();
    assert_eq!(trashed.revision, 3);
    let trashed_len: i64 = sqlx::query_scalar(
        "SELECT length(snapshot) FROM revisions WHERE document_id=? AND revision=3",
    )
    .bind(ID)
    .fetch_one(&mut connection)
    .await
    .unwrap();
    let trashed_source: i64 = sqlx::query_scalar(
        "SELECT source_revision FROM revision_snapshot_refs WHERE document_id=? AND revision=3",
    )
    .bind(ID)
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert!(trashed_len <= 16 && trashed_len < snapshot_len);
    assert_eq!(trashed_source, 2);
    assert_eq!(store.read(ID, Some(3)).await.unwrap().document, edited);
    assert!(store.read(ID, None).await.unwrap().entry.deleted);
    let undeleted = store.trash(ID, 3, "meta-undelete", false).await.unwrap();
    assert_eq!(undeleted.revision, 4);
    assert!(!undeleted.deleted);
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT length(snapshot) FROM revisions WHERE document_id=? AND revision=4",
        )
        .bind(ID)
        .fetch_one(&mut connection)
        .await
        .unwrap(),
        12
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT source_revision FROM revision_snapshot_refs WHERE document_id=? AND revision=4",
        )
        .bind(ID)
        .fetch_one(&mut connection)
        .await
        .unwrap(),
        2
    );
    let restored = store.restore(ID, 1, 4, "meta-restore").await.unwrap();
    assert_eq!(restored.entry.revision, 5);
    assert_eq!(restored.document, document());
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT source_revision FROM revision_snapshot_refs WHERE document_id=? AND revision=5",
        )
        .bind(ID)
        .fetch_one(&mut connection)
        .await
        .unwrap(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT length(snapshot) FROM revisions WHERE document_id=? AND revision=5",
        )
        .bind(ID)
        .fetch_one(&mut connection)
        .await
        .unwrap(),
        12
    );
    store
        .set_retention_policy(
            futureox_design_desktop_backend::workspace::RetentionPolicy {
                max_auto_revisions: 1,
                ..Default::default()
            },
        )
        .unwrap();
    let pruned_head = store.trash(ID, 5, "meta-prune", true).await.unwrap();
    assert_eq!(pruned_head.revision, 6);
    assert_eq!(store.read(ID, None).await.unwrap().document, document());
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM revisions WHERE document_id=? AND revision=1",
        )
        .bind(ID)
        .fetch_one(&mut connection)
        .await
        .unwrap(),
        1
    );
    store.purge(ID, 6, "meta-purge").await.unwrap();
    let remaining: i64 = sqlx::query_scalar("SELECT count(*) FROM revision_snapshot_refs")
        .fetch_one(&mut connection)
        .await
        .unwrap();
    assert_eq!(remaining, 0);
    connection.close().await.unwrap();
    store.close().await;
}
