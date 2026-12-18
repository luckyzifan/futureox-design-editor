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

/// The read-only preflight scans the whole file before anything is opened for
/// writing. Once the schema is current that one scan is all a reopen needs;
/// the writable connection must not repeat it on every launch.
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
