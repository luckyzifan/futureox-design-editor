use super::*;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

const ID: &str = "10000000-0000-0000-0000-0000000000a1";

fn document(name: &str) -> Value {
    json!({
        "schemaVersion": 6,
        "id": ID,
        "name": name,
        "pages": [{
            "id": "10000000-0000-0000-0000-0000000000a2",
            "name": "Page",
            "background": "#ffffff",
            "children": []
        }],
        "nodes": {}
    })
}

#[cfg(windows)]
#[tokio::test]
async fn deep_host_directory_opens_a_workspace_database() {
    let test_root =
        std::env::temp_dir().join(format!("futureox-workspace-deep-{}", crate::unique_id()));
    fs::create_dir(&test_root).unwrap();
    let base = test_root.canonicalize().unwrap();
    let mut root = PathBuf::from(base.to_string_lossy().strip_prefix(r"\\?\").unwrap());
    while root.as_os_str().len() <= 260 {
        root.push("futureox-workspace-deep-segment");
    }
    let extended = crate::storage::normalize_long_path(&root);
    fs::create_dir_all(&extended).unwrap();
    let db = root.join("workspace.sqlite3");
    assert!(db.as_os_str().len() > 260);
    let store = WorkspaceStore::open(&db).await.unwrap();
    let saved = store
        .commit(&document("deep"), None, "deep-create")
        .await
        .unwrap();
    store.close().await;
    let reopened = WorkspaceStore::open(&db).await.unwrap();
    assert_eq!(
        reopened.read(ID, None).await.unwrap().entry.hash,
        saved.hash
    );
    reopened.close().await;
    fs::remove_dir_all(test_root).unwrap();
}

#[tokio::test]
async fn autosave_recovery_sqlite_storage_full_keeps_last_commit() {
    static N: AtomicU64 = AtomicU64::new(0);
    let root = std::env::temp_dir().join(format!(
        "futureox-sqlite-full-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let db = root.join("workspace.sqlite3");
    let store = WorkspaceStore::open(&db).await.unwrap();
    let saved = store
        .commit(&document("consistent"), None, "create-full")
        .await
        .unwrap();
    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
        .execute(&store.sqlite().await)
        .await
        .unwrap();
    sqlx::query("CREATE TABLE page_fill(payload BLOB NOT NULL)")
        .execute(&store.sqlite().await)
        .await
        .unwrap();
    let mode: String = sqlx::query_scalar("PRAGMA journal_mode=DELETE")
        .fetch_one(&store.sqlite().await)
        .await
        .unwrap();
    let pages_before: i64 = sqlx::query_scalar("PRAGMA page_count")
        .fetch_one(&store.sqlite().await)
        .await
        .unwrap();
    // Clamp to the current file. Further page allocation is SQLITE_FULL.
    let applied: i64 = sqlx::query_scalar("PRAGMA max_page_count=1")
        .fetch_one(&store.sqlite().await)
        .await
        .unwrap();
    let mut fills = 0u32;
    let mut fill_error = String::new();
    loop {
        match sqlx::query("INSERT INTO page_fill(payload) VALUES (zeroblob(32))")
            .execute(&store.sqlite().await)
            .await
        {
            Ok(_) => {
                fills += 1;
                if fills > 20000 {
                    break;
                }
            }
            Err(error) => {
                fill_error = error.to_string();
                break;
            }
        }
    }
    let mut bulky = document("must-not-commit");
    bulky["pages"][0]["name"] = json!("p".repeat(9000));
    let error = store
        .commit(&bulky, Some(saved.revision), "edit-full")
        .await;
    eprintln!(
        "MEASURE sqlite_storage_full journal_mode={mode} pages_before={pages_before} max_page_count={applied} fill_rows={fills} fill_error={fill_error} status={}",
        error
            .as_ref()
            .map(|entry| format!("ok revision={}", entry.revision))
            .unwrap_or_else(|error| format!("error {}: {}", error.code, error.message))
    );
    let error = error.expect_err("a full database must not report the new revision as saved");
    assert_eq!(error.code, "WORKSPACE_STORAGE_FULL");
    assert_ne!(error.code, "WORKSPACE_MIGRATION");
    assert!(!error.message.contains("saved"));
    assert!(error.message.contains("not written") || error.message.contains("unchanged"));
    let current = store.read(ID, None).await.unwrap();
    assert_eq!(current.entry.revision, saved.revision);
    assert_eq!(current.entry.hash, saved.hash);
    assert_eq!(current.document["name"], "consistent");
    store.close().await;
    let reopened = WorkspaceStore::open(&db).await.unwrap();
    let current = reopened.read(ID, None).await.unwrap();
    assert_eq!(current.entry.revision, saved.revision);
    assert_eq!(current.document, document("consistent"));
    reopened.close().await;
    let _ = fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[tokio::test]
async fn autosave_recovery_sqlite_readonly_is_not_saved() {
    static N: AtomicU64 = AtomicU64::new(0);
    let root = std::env::temp_dir().join(format!(
        "futureox-sqlite-ro-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let db = root.join("workspace.sqlite3");
    let store = WorkspaceStore::open(&db).await.unwrap();
    let saved = store
        .commit(&document("consistent"), None, "create-ro")
        .await
        .unwrap();
    store.close().await;
    let mut paths = vec![db.clone()];
    for suffix in ["-wal", "-shm", "-journal"] {
        let extra = PathBuf::from(format!("{}{suffix}", db.display()));
        if extra.exists() {
            paths.push(extra);
        }
    }
    let saved_permissions: Vec<_> = paths
        .iter()
        .map(|path| (path.clone(), fs::metadata(path).unwrap().permissions()))
        .collect();
    for path in &paths {
        let mut readonly = fs::metadata(path).unwrap().permissions();
        readonly.set_readonly(true);
        fs::set_permissions(path, readonly).unwrap();
    }
    let opened = WorkspaceStore::open(&db).await;
    let error = match opened {
        Ok(store) => {
            let error = store
                .commit(
                    &document("must-not-commit"),
                    Some(saved.revision),
                    "edit-ro",
                )
                .await
                .expect_err("a read-only database must not report the edit as saved");
            store.close().await;
            error
        }
        Err(error) => error,
    };
    eprintln!(
        "MEASURE sqlite_readonly status=error {}: {}",
        error.code, error.message
    );
    for (path, permissions) in &saved_permissions {
        fs::set_permissions(path, permissions.clone()).unwrap();
    }
    assert_eq!(error.code, "WORKSPACE_WRITE_FAILED");
    assert_ne!(error.code, "WORKSPACE_STORAGE_FULL");
    assert_ne!(error.code, "WORKSPACE_MIGRATION");
    assert_ne!(error.code, "WORKSPACE_CORRUPT");
    assert!(error.message.contains("not written"));
    assert!(error.message.contains("unchanged"));
    assert!(!error.message.contains("saved"));
    let reopened = WorkspaceStore::open(&db).await.unwrap();
    let current = reopened.read(ID, None).await.unwrap();
    assert_eq!(current.entry.revision, saved.revision);
    assert_eq!(current.entry.hash, saved.hash);
    assert_eq!(current.document, document("consistent"));
    reopened.close().await;
    let _ = fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[tokio::test]
async fn autosave_recovery_readonly_directory_is_not_corrupt() {
    use std::os::unix::fs::PermissionsExt;
    static N: AtomicU64 = AtomicU64::new(0);
    let root = std::env::temp_dir().join(format!(
        "futureox-sqlite-rodir-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let db = root.join("workspace.sqlite3");
    let original = root.join("original-import.fig");
    let original_bytes = b"user-import-bytes-must-stay";
    fs::write(&original, original_bytes).unwrap();
    let store = WorkspaceStore::open(&db).await.unwrap();
    let saved = store
        .commit(&document("consistent"), None, "create-rodir")
        .await
        .unwrap();
    store.close().await;
    let before = fs::read(&db).unwrap();
    let mode = fs::metadata(&root).unwrap().permissions().mode();
    struct RestoreMode(PathBuf, u32);
    impl Drop for RestoreMode {
        fn drop(&mut self) {
            let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(self.1));
        }
    }
    let _restore = RestoreMode(root.clone(), mode);
    fs::set_permissions(&root, fs::Permissions::from_mode(0o555)).unwrap();
    let error = match WorkspaceStore::open(&db).await {
        Ok(store) => {
            let error = store
                .commit(
                    &document("must-not-commit"),
                    Some(saved.revision),
                    "edit-rodir",
                )
                .await
                .expect_err("a read-only directory must not report the edit as saved");
            store.close().await;
            error
        }
        Err(error) => error,
    };
    eprintln!(
        "MEASURE readonly_directory status=error {}: {}",
        error.code, error.message
    );
    assert_eq!(error.code, "WORKSPACE_WRITE_FAILED");
    assert!(error.message.contains("not written"));
    assert!(error.message.contains("unchanged"));
    assert!(!error.message.contains("saved"));
    let extended = error
        .message
        .split("code: ")
        .nth(1)
        .and_then(|value| value.split(')').next())
        .and_then(|value| value.parse::<i32>().ok());
    assert_eq!(
        extended.map(|code| code & 0xff),
        Some(8),
        "{}",
        error.message
    );
    assert_eq!(fs::read(&original).unwrap(), original_bytes);
    assert_eq!(fs::read(&db).unwrap(), before);
    drop(_restore);
    let reopened = WorkspaceStore::open(&db).await.unwrap();
    let current = reopened.read(ID, None).await.unwrap();
    assert_eq!(current.entry.revision, saved.revision);
    assert_eq!(current.entry.hash, saved.hash);
    assert_eq!(current.document, document("consistent"));
    assert_eq!(fs::read(&original).unwrap(), original_bytes);
    reopened.close().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn autosave_recovery_exhausted_reserve_reopens_checkpoint_and_refuses_writes() {
    static N: AtomicU64 = AtomicU64::new(0);
    let root = std::env::temp_dir().join(format!(
        "futureox-reserve-exhausted-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let db = root.join("workspace.sqlite3");
    let store = WorkspaceStore::open(&db).await.unwrap();
    let saved = store
        .commit(&document("consistent"), None, "create-exhausted")
        .await
        .unwrap();
    store.close().await;
    let before = fs::read(&db).unwrap();
    let reserve = root.join(".workspace.sqlite3.reopen-space-v1");
    assert!(reserve.is_file(), "a healthy open keeps a reopen reserve");
    fs::remove_file(&reserve).unwrap();
    assert!(
        super::reserve::wal_checkpointed(&db),
        "acknowledged commit must be in the main database before the reserve can be spent"
    );
    let _guard = FullVolume::new(&db);
    set_sqlite_readonly(&db, true);
    let reopened = WorkspaceStore::open(&db)
        .await
        .expect("a checkpointed database reopens after the reserve is exhausted");
    let current = reopened.read(ID, None).await.unwrap();
    assert_eq!(current.entry.revision, saved.revision);
    assert_eq!(current.entry.hash, saved.hash);
    assert_eq!(current.document, document("consistent"));
    let error = reopened
        .commit(
            &document("must-not-commit"),
            Some(saved.revision),
            "edit-exhausted",
        )
        .await
        .expect_err("an exhausted reserve must not report a new revision as saved");
    eprintln!(
        "MEASURE exhausted_reserve status=error {}: {}",
        error.code, error.message
    );
    assert_eq!(error.code, "WORKSPACE_STORAGE_FULL");
    assert!(error.message.contains("not written"));
    assert!(error.message.contains("unchanged"));
    assert!(!error.message.contains("saved"));
    assert_eq!(fs::read(&db).unwrap(), before);
    reopened.close().await;
    drop(_guard);
    set_sqlite_readonly(&db, false);
    let restored = WorkspaceStore::open(&db).await.unwrap();
    let rewritten = restored
        .commit(
            &document("after-space"),
            Some(saved.revision),
            "edit-after-space",
        )
        .await
        .expect("free space and a new reserve accept the next commit");
    assert_eq!(rewritten.revision, saved.revision + 1);
    assert_eq!(
        restored.read(ID, None).await.unwrap().document["name"],
        "after-space"
    );
    restored.close().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn autosave_recovery_uncheckpointed_journal_without_reserve_is_not_applied() {
    static N: AtomicU64 = AtomicU64::new(0);
    let root = std::env::temp_dir().join(format!(
        "futureox-reserve-journal-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let db = root.join("workspace.sqlite3");
    let store = WorkspaceStore::open(&db).await.unwrap();
    let saved = store
        .commit(&document("consistent"), None, "create-journal")
        .await
        .unwrap();
    store.close().await;
    let before = fs::read(&db).unwrap();
    fs::remove_file(root.join(".workspace.sqlite3.reopen-space-v1")).unwrap();
    // A crash can leave bytes after the last backfilled frame. Those bytes
    // are not safe to ignore, and applying them needs free space.
    fs::write(root.join("workspace.sqlite3-wal"), vec![9; 64]).unwrap();
    assert!(!super::reserve::wal_checkpointed(&db));
    let _guard = FullVolume::new(&db);
    set_sqlite_readonly(&db, true);
    let error = match WorkspaceStore::open(&db).await {
        Err(error) => error,
        Ok(_) => panic!("an uncheckpointed journal must not reopen as the older snapshot"),
    };
    eprintln!(
        "MEASURE uncheckpointed_journal status=error {}: {}",
        error.code, error.message
    );
    assert_eq!(error.code, "WORKSPACE_STORAGE_FULL");
    assert!(error.message.contains("not applied"));
    assert!(error.message.contains("not modified"));
    assert!(!error.message.contains("saved"));
    assert_eq!(fs::read(&db).unwrap(), before);
    assert_eq!(
        fs::read(root.join("workspace.sqlite3-wal")).unwrap(),
        vec![9; 64]
    );
    drop(_guard);
    set_sqlite_readonly(&db, false);
    fs::remove_file(root.join("workspace.sqlite3-wal")).unwrap();
    let restored = WorkspaceStore::open(&db).await.unwrap();
    assert_eq!(
        restored.read(ID, None).await.unwrap().entry.hash,
        saved.hash
    );
    assert_eq!(
        restored.read(ID, None).await.unwrap().document,
        document("consistent")
    );
    restored.close().await;
    let _ = fs::remove_dir_all(&root);
}

struct FullVolume(PathBuf);
impl FullVolume {
    fn new(database: &Path) -> Self {
        super::reserve::force_volume_full_for_test(database, true);
        Self(database.to_path_buf())
    }
}
impl Drop for FullVolume {
    fn drop(&mut self) {
        super::reserve::force_volume_full_for_test(&self.0, false);
    }
}
fn set_sqlite_readonly(database: &Path, readonly: bool) {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let path = if suffix.is_empty() {
            database.to_path_buf()
        } else {
            PathBuf::from(format!("{}{suffix}", database.display()))
        };
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        let mut permissions = metadata.permissions();
        permissions.set_readonly(readonly);
        fs::set_permissions(&path, permissions).unwrap();
    }
}

#[tokio::test]
async fn issue_2165_bounded_revision_pruning_preserves_milestones_and_asset_integrity() {
    static N: AtomicU64 = AtomicU64::new(0);
    let root = std::env::temp_dir().join(format!(
        "futureox-ws-prune-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let db = root.join("workspace.sqlite3");
    let store = WorkspaceStore::open(&db).await.unwrap();
    store
        .set_retention_policy(RetentionPolicy {
            max_auto_revisions: 3,
            max_milestone_revisions: 2,
        })
        .unwrap();

    // r1: auto revision with unique asset A1 (will be pruned once >3 auto revisions exist).
    let r1 = store
        .commit(&doc_with_image("Auto 1", "QUFBQUFBQUFBQUFB"), None, "m1")
        .await
        .unwrap();
    assert_eq!(r1.revision, 1);

    // r2: named milestone with asset M2 (MUST survive auto pruning!).
    let r2 = store
        .create_milestone(
            &doc_with_image("Milestone 2", "TU1NTU1NTU1NTU1N"),
            Some(1),
            "m2",
            "Design v1.0",
            Some("Initial baseline"),
        )
        .await
        .unwrap();
    assert_eq!(r2.revision, 2);

    // r3, r4, r5: three newer auto revisions -> r1 must be pruned, r2 milestone retained, r3/r4/r5 retained!
    let r3 = store
        .commit(&doc_with_image("Auto 3", "QTMzMzMzMzMzMzMz"), Some(2), "m3")
        .await
        .unwrap();
    let r4 = store
        .commit(&doc_with_image("Auto 4", "QTQ0NDQ0NDQ0NDQ0"), Some(3), "m4")
        .await
        .unwrap();
    let r5 = store
        .commit(&doc_with_image("Auto 5", "QTU1NTU1NTU1NTU1"), Some(4), "m5")
        .await
        .unwrap();
    assert_eq!((r3.revision, r4.revision, r5.revision), (3, 4, 5));

    let listed = store.revisions(ID, None).await.unwrap();
    let rev_nums: Vec<i64> = listed["revisions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["revision"].as_i64().unwrap())
        .collect();
    assert_eq!(
        rev_nums,
        vec![5, 4, 3, 2],
        "r1 auto must be pruned while milestone r2 and newest 3 auto revisions remain"
    );
    let milestone_row = listed["revisions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["revision"] == 2)
        .unwrap();
    assert_eq!(milestone_row["milestoneTitle"], "Design v1.0");
    assert_eq!(milestone_row["milestoneNote"], "Initial baseline");
    assert_eq!(milestone_row["isMilestone"], true);

    // r1 must no longer exist and its unreferenced asset must be garbage collected.
    assert!(store.read(ID, Some(1)).await.is_err());
    let milestone_loaded = store.read(ID, Some(2)).await.unwrap();
    assert_eq!(milestone_loaded.entry.name, "Milestone 2");

    // Orphan asset from r1 must be deleted; 4 live assets (r2..r5) remain intact.
    let asset_count: i64 = sqlx::query_scalar("SELECT count(*) FROM assets")
        .fetch_one(&store.sqlite().await)
        .await
        .unwrap();
    assert_eq!(
        asset_count, 4,
        "pruned r1's unreferenced asset should be reclaimed atomically"
    );
    let fk_check = sqlx::query("PRAGMA foreign_key_check")
        .fetch_optional(&store.sqlite().await)
        .await
        .unwrap();
    assert!(
        fk_check.is_none(),
        "foreign_key_check must stay clean after pruning"
    );

    // Editing an existing revision's milestone label and enforcing milestone cap.
    let labeled = store
        .label_revision(ID, 4, "Review Copy", Some("QA checked"))
        .await
        .unwrap();
    assert_eq!(labeled["milestoneTitle"], "Review Copy");
    let cap_err = store
        .label_revision(ID, 5, "Third Milestone", None)
        .await
        .unwrap_err();
    assert_eq!(cap_err.code, "WORKSPACE_MILESTONE_LIMIT");

    // Branching historical milestone r2 into a brand-new independent document.
    let copy_id = "20000000-0000-4000-8000-000000000002";
    let branched = store
        .duplicate_revision(ID, 2, copy_id, "Milestone 2 (Copy)", "dup-r2")
        .await
        .unwrap();
    assert_eq!(branched.entry.id, copy_id);
    assert_eq!(branched.entry.revision, 1);
    assert_eq!(branched.entry.name, "Milestone 2 (Copy)");
    // Original document head remains untouched at r5.
    assert_eq!(store.read(ID, None).await.unwrap().entry.revision, 5);

    store.close().await;
    let _ = fs::remove_dir_all(&root);
}

fn doc_with_image(name: &str, payload: &str) -> Value {
    use base64::Engine as _;
    let page_id = "10000000-0000-4000-8000-000000000011";
    let node_id = "10000000-0000-4000-8000-000000000022";
    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, 32, 32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        let seed = payload.as_bytes();
        let pixels: Vec<u8> = (0..(32 * 32 * 4))
            .map(|i| {
                let s = u32::from(seed[i % seed.len()]);
                (((i as u32)
                    .wrapping_mul(1_103_515_245)
                    .wrapping_add(s * 12_345))
                    >> 16) as u8
            })
            .collect();
        writer.write_image_data(&pixels).unwrap();
    }
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png_bytes)
    );
    json!({
        "schemaVersion": 10,
        "id": ID,
        "name": name,
        "pages": [{ "id": page_id, "name": "Page 1", "children": [node_id], "background": "#ffffff" }],
        "nodes": {
            node_id: {
                "id": node_id,
                "kind": "rectangle",
                "name": name,
                "width": 100,
                "height": 100,
                "transform": [1, 0, 0, 1, 0, 0],
                "fills": [{ "id": "f1", "kind": "image", "color": "#000000", "image": uri, "visible": true, "opacity": 1, "blend": "normal", "stops": [], "angle": 0, "fit": "cover" }]
            }
        }
    })
}

#[tokio::test]
async fn delta_reinserts_pruned_asset_when_it_returns() {
    let root = tempfile::tempdir().unwrap();
    let store = WorkspaceStore::open(&root.path().canonicalize().unwrap().join("workspace.sqlite3"))
        .await
        .unwrap();
    store
        .set_retention_policy(RetentionPolicy {
            max_auto_revisions: 1,
            max_milestone_revisions: 1,
        })
        .unwrap();
    // A one-byte seed compresses below the extraction threshold. Use the
    // same distinct, externally stored textures as the pruning test above.
    let first = doc_with_image("image", "QTMzMzMzMzMzMzMz");
    let other = doc_with_image("image", "QTQ0NDQ0NDQ0NDQ0");
    store.commit(&first, None, "initial").await.unwrap();
    let initial_hash: String = sqlx::query_scalar("SELECT hash FROM assets")
        .fetch_one(&store.sqlite().await)
        .await
        .unwrap();
    for (revision, doc) in [(1, &other), (2, &first)] {
        let delta =
            serde_json::from_value(json!({"nodes": {}, "upsertedNodes": doc["nodes"]})).unwrap();
        store
            .commit_delta(ID, revision, &format!("delta-{revision}"), delta)
            .await
            .unwrap();
        assert_eq!(&store.read(ID, None).await.unwrap().document, doc);
        let hashes: Vec<String> = sqlx::query_scalar("SELECT hash FROM assets")
            .fetch_all(&store.sqlite().await)
            .await
            .unwrap();
        assert_eq!(hashes.len(), 1);
        assert_eq!(hashes[0] == initial_hash, revision == 2);
    }
    store.close().await;
}
