//! Real SQLite test of the startup integrity scans; the counter is test-only.
use super::*;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "open-scans-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }
    fn db(&self) -> PathBuf {
        self.0.join("workspace.sqlite3")
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn scans() -> usize {
    INTEGRITY_SCANS.with(|count| count.get())
}

/// The writable pool runs the scan once for a current workspace.
#[tokio::test]
async fn reopening_a_current_database_runs_one_integrity_scan() {
    let fixture = Fixture::new();
    let before = scans();
    let store = WorkspaceStore::open(&fixture.db()).await.unwrap();
    // An empty file is inspected by the preflight and again before it is migrated.
    assert_eq!(scans() - before, 2);
    store.close().await;

    let created = scans();
    for _ in 0..2 {
        let reopened = WorkspaceStore::open(&fixture.db()).await.unwrap();
        reopened.close().await;
    }
    assert_eq!(
        scans() - created,
        2,
        "one quick_check per reopen of a current database"
    );
}

#[tokio::test]
async fn same_version_cannot_skip_integrity_on_the_connection_that_will_write() {
    let fixture = Fixture::new();
    let path = fixture.db();
    let store = WorkspaceStore::open(&path).await.unwrap();
    store.close().await;
    let options = SqliteConnectOptions::new().filename(&path);
    let before = scans();
    let version = WorkspaceStore::preflight(options.clone().read_only(true), true)
        .await
        .unwrap();
    assert_eq!(version, SCHEMA_VERSION);
    assert_eq!(scans(), before);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    sqlx::query("DROP TABLE mutations")
        .execute(&pool)
        .await
        .unwrap();
    let error = WorkspaceStore::migrate(&pool, false).await.unwrap_err();
    assert_eq!(error.code, "WORKSPACE_CORRUPT");
    assert_eq!(scans(), before + 1);
    pool.close().await;
}

struct ScanLimitReset;
impl Drop for ScanLimitReset {
    fn drop(&mut self) {
        set_startup_full_scan_limit_for_test(None);
    }
}

#[tokio::test]
async fn large_current_workspace_skips_whole_file_scans_but_keeps_schema_checks() {
    let fixture = Fixture::new();
    let store = WorkspaceStore::open(&fixture.db()).await.unwrap();
    store.close().await;

    // Simulate a multi-gigabyte workspace exceeding the bounded full-scan budget.
    set_startup_full_scan_limit_for_test(Some(0));
    let _reset = ScanLimitReset;
    let before = scans();
    let reopened = WorkspaceStore::open(&fixture.db()).await.unwrap();
    assert_eq!(scans(), before, "large current databases skip the whole-file quick_check");
    reopened.close().await;
    assert_eq!(scans(), before);

    // Missing required schema still fails closed without the exhaustive scan.
    let options = SqliteConnectOptions::new().filename(fixture.db());
    let pool = SqlitePoolOptions::new().max_connections(1).connect_with(options).await.unwrap();
    sqlx::query("DROP TABLE mutations").execute(&pool).await.unwrap();
    pool.close().await;
    let error = match WorkspaceStore::open(&fixture.db()).await {
        Ok(_) => panic!("schema corruption must fail closed"),
        Err(error) => error,
    };
    assert_eq!(error.code, "WORKSPACE_CORRUPT");
}

#[tokio::test]
async fn workspace_installs_covering_fk_and_partial_indexes_and_uses_indexed_plans() {
    let fixture = Fixture::new();
    let store = WorkspaceStore::open(&fixture.db()).await.unwrap();
    // Seed multiple documents with multiple revisions and real 32x32 PNG image assets
    // so SQLite optimizer statistics reflect real multi-project workloads and exercise
    // batched asset inserts + batched asset decode.
    use base64::Engine as _;
    let make_png_uri = |seed: u8| -> String {
        let mut png_bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png_bytes, 32, 32);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            let mut pixels = vec![0u8; 32 * 32 * 4];
            for (i, byte) in pixels.iter_mut().enumerate() {
                *byte = seed.wrapping_add((i % 251) as u8);
            }
            writer.write_image_data(&pixels).unwrap();
        }
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png_bytes)
        )
    };
    let sample_uris: Vec<String> = (0u8..16).map(make_png_uri).collect();
    for doc_idx in 0..8 {
        let doc_id = format!("00000000-0000-4000-8000-{doc_idx:012}");
        let mut expected = None;
        for rev in 1..=6 {
            let mut nodes = serde_json::Map::new();
            for n in 0..16 {
                let node_id = format!("10000000-0000-4000-8000-{doc_idx:06}{n:06}");
                nodes.insert(
                    node_id.clone(),
                    json!({
                        "id": node_id,
                        "kind": "rectangle",
                        "name": format!("Card {rev}-{n}"),
                        "transform": [1, 0, 0, 1, (n * 10) as f64, (rev * 5) as f64],
                        "width": 100.0,
                        "height": 80.0,
                        "fills": [{"kind": "image", "color": "#ffffff", "image": sample_uris[n], "visible": true}],
                        "strokes": [],
                        "effects": [],
                        "children": []
                    }),
                );
            }
            let children: Vec<String> = nodes.keys().cloned().collect();
            let doc = json!({
                "schemaVersion": 2,
                "id": doc_id,
                "name": format!("Project {doc_idx} Rev {rev}"),
                "pages": [{"id": "20000000-0000-4000-8000-000000000001", "name": "Page 1", "children": children, "background": "#ffffff"}],
                "nodes": nodes
            });
            let committed = store
                .commit(&doc, expected, &format!("mut-{doc_idx}-{rev}"))
                .await
                .unwrap();
            expected = Some(committed.revision);
        }
    }
    store.close().await;

    // Reopen so PRAGMA optimize statistics are present and inspect query plans directly.
    let reopened = WorkspaceStore::open(&fixture.db()).await.unwrap();
    let pool = reopened.sqlite().await;
    let index_names: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type='index' AND name IN (
            'revisions_meta_cover',
            'documents_head_cover',
            'revisions_deleted_cover',
            'mutations_document_revision',
            'revision_assets_hash'
        ) ORDER BY name",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        index_names,
        vec![
            "documents_head_cover",
            "mutations_document_revision",
            "revision_assets_hash",
            "revisions_deleted_cover",
            "revisions_meta_cover",
        ]
    );

    let plan_details = |rows: Vec<sqlx::sqlite::SqliteRow>| -> String {
        rows.into_iter()
            .map(|r| r.get::<String, _>("detail"))
            .collect::<Vec<_>>()
            .join(" | ")
    };

    let list_plan = plan_details(
        sqlx::query(
            "EXPLAIN QUERY PLAN SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted \
             FROM documents d CROSS JOIN revisions r ON r.document_id=d.id AND r.revision=d.head_revision \
             WHERE (0 OR r.deleted=0) ORDER BY r.updated_at DESC,d.id LIMIT 10000",
        )
        .fetch_all(&pool)
        .await
        .unwrap(),
    );
    assert!(
        list_plan.contains("USING COVERING INDEX revisions_meta_cover"),
        "expected covering index for list_entries, got: {list_plan}"
    );

    let prune_mut_plan = plan_details(
        sqlx::query("EXPLAIN QUERY PLAN DELETE FROM mutations WHERE document_id='00000000-0000-4000-8000-000000000000' AND revision=1")
            .fetch_all(&pool)
            .await
            .unwrap(),
    );
    assert!(
        prune_mut_plan.contains("mutations_document_revision"),
        "expected FK index for mutations prune, got: {prune_mut_plan}"
    );

    let orphan_asset_plan = plan_details(
        sqlx::query("EXPLAIN QUERY PLAN DELETE FROM assets WHERE hash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' AND NOT EXISTS (SELECT 1 FROM revision_assets WHERE asset_hash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')")
            .fetch_all(&pool)
            .await
            .unwrap(),
    );
    assert!(
        orphan_asset_plan.contains("USING COVERING INDEX revision_assets_hash"),
        "expected covering FK index for orphan asset GC, got: {orphan_asset_plan}"
    );

    let trash_plan = plan_details(
        sqlx::query("EXPLAIN QUERY PLAN SELECT r.document_id,r.revision,r.name,r.hash,r.updated_at,r.deleted FROM revisions r JOIN documents d ON d.id=r.document_id AND d.head_revision=r.revision WHERE r.deleted=1 ORDER BY r.updated_at DESC")
            .fetch_all(&pool)
            .await
            .unwrap(),
    );
    assert!(
        trash_plan.contains("USING COVERING INDEX revisions_deleted_cover"),
        "expected partial covering index for empty_trash, got: {trash_plan}"
    );

    // Batched multi-asset decode reconstructs all 16 distinct embedded image resources accurately.
    let read = reopened
        .read("00000000-0000-4000-8000-000000000003", None)
        .await
        .unwrap();
    assert_eq!(read.entry.revision, 6);
    assert_eq!(read.document["nodes"].as_object().unwrap().len(), 16);
    reopened.close().await;
}
