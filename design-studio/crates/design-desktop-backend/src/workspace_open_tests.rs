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
