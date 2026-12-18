//! Explicit local benchmark: how `WorkspaceStore::open` scales with database size.
//!
//! Ignored like the other size/time benchmarks; nothing here asserts a timing.
//!
//! ```text
//! cargo test --locked --profile desktop-dev -p futureox-design-desktop-backend \
//!   --test suite_desktop_backend -- --ignored --nocapture workspace_open_bench
//! WORKSPACE_OPEN_DOCS / WORKSPACE_OPEN_REVISIONS / WORKSPACE_OPEN_PAYLOAD set the shape;
//! WORKSPACE_OPEN_OPENS sets how many timed opens each shape gets. Every open
//! here runs against a warm kernel file cache; a cold launch is not modelled.
//! ```
use futureox_design_desktop_backend::workspace::WorkspaceStore;
use serde_json::{Value, json};
use sqlx::{
    Connection,
    sqlite::{SqliteConnectOptions, SqliteConnection},
};
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        static N: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "forma-open-bench-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }
    fn db(&self) -> PathBuf {
        self.0.join("workspace.sqlite3")
    }
    async fn connection(&self) -> SqliteConnection {
        SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(self.db()))
            .await
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn setting(name: &str, fallback: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(fallback)
}

fn document(index: usize, revision: usize, payload: &str) -> Value {
    let id = format!("10000000-0000-0000-0000-{:012}", index + 1);
    json!({
        "schemaVersion": 6,
        "id": id,
        "name": format!("open bench {index} r{revision}"),
        "pages": [{
            "id": format!("20000000-0000-0000-0000-{:012}", index + 1),
            "name": "Page",
            "background": "#ffffff",
            "children": []
        }],
        "nodes": {},
        // A long incompressible-ish string keeps the snapshot at the requested size.
        "extensionData": {"payload": payload}
    })
}

fn median(values: &mut [Duration]) -> u128 {
    values.sort();
    values[values.len() / 2].as_micros()
}

async fn timed_sql(connection: &mut SqliteConnection, sql: &'static str) -> Duration {
    let start = Instant::now();
    let rows = sqlx::query(sql).fetch_all(connection).await.unwrap();
    let elapsed = start.elapsed();
    assert!(rows.len() <= 1, "{sql} reported problems");
    elapsed
}

/// Shaped like the pooled connection: 256 MiB memory map + in-memory temp store.
async fn mapped_connection(fixture: &Fixture) -> SqliteConnection {
    let mut connection = fixture.connection().await;
    sqlx::query("PRAGMA mmap_size=268435456")
        .execute(&mut connection)
        .await
        .unwrap();
    sqlx::query("PRAGMA temp_store=MEMORY")
        .execute(&mut connection)
        .await
        .unwrap();
    connection
}

/// Build a database of the requested shape with the real commit path, then time
/// the two integrity scans and a full `WorkspaceStore::open` on it.
async fn shape(documents: usize, revisions: usize, payload_bytes: usize, opens: usize) {
    let fixture = Fixture::new();
    let payload: String = (0..payload_bytes)
        .map(|i| char::from(b'a' + ((i * 7 + i / 13) % 26) as u8))
        .collect();
    let store = WorkspaceStore::open(&fixture.db()).await.unwrap();
    for document_index in 0..documents {
        for revision in 0..revisions {
            store
                .commit(
                    &document(document_index, revision, &payload),
                    if revision == 0 {
                        None
                    } else {
                        Some(revision as i64)
                    },
                    &format!("open-bench-{document_index}-{revision}"),
                )
                .await
                .unwrap();
        }
    }
    store.close().await;
    let db_bytes = fs::metadata(fixture.db()).unwrap().len();

    // Per-scan cost on a default connection (what the preflight used before the
    // read-side pragmas were applied to it) and on one shaped like the pooled
    // connection (256 MiB memory map + in-memory temp store). The writes above
    // just replaced the kernel's copy of the file: read every page once first
    // so neither kind of scan pays for pulling it back in, then alternate them.
    let mut warm = fixture.connection().await;
    timed_sql(&mut warm, "PRAGMA quick_check").await;
    warm.close().await.unwrap();
    let mut plain_quick = Vec::with_capacity(2);
    let mut mapped_quick = Vec::with_capacity(2);
    let mut foreign = Vec::with_capacity(2);
    for _ in 0..2 {
        let mut plain = fixture.connection().await;
        plain_quick.push(timed_sql(&mut plain, "PRAGMA quick_check").await);
        plain.close().await.unwrap();
        let mut mapped = mapped_connection(&fixture).await;
        mapped_quick.push(timed_sql(&mut mapped, "PRAGMA quick_check").await);
        foreign.push(timed_sql(&mut mapped, "PRAGMA foreign_key_check").await);
        mapped.close().await.unwrap();
    }
    let shortest = |times: &[Duration]| times.iter().min().unwrap().as_secs_f64() * 1000.0;

    let mut open_times = Vec::with_capacity(opens);
    for _ in 0..opens {
        let start = Instant::now();
        let store = WorkspaceStore::open(&fixture.db()).await.unwrap();
        open_times.push(start.elapsed());
        store.close().await;
    }
    let mut samples = open_times.clone();
    let open_median = median(&mut samples);
    let open_min = open_times.iter().min().unwrap().as_micros();
    eprintln!(
        "WORKSPACE_OPEN_BENCH {{ documents: {documents}, revisions: {revisions}, payloadBytes: {payload_bytes}, dbBytes: {db_bytes}, quickCheckPlainMs: {:.3}, quickCheckMmapMs: {:.3}, foreignKeyCheckMs: {:.3}, openMedianMs: {:.3}, openMinMs: {:.3}, opensMs: {:?} }}",
        shortest(&plain_quick),
        shortest(&mapped_quick),
        shortest(&foreign),
        open_median as f64 / 1000.0,
        open_min as f64 / 1000.0,
        open_times
            .iter()
            .map(|value| value.as_millis())
            .collect::<Vec<_>>()
    );
}

#[tokio::test]
#[ignore = "explicit local open-time benchmark; prints timings and asserts none"]
async fn workspace_open_time_by_database_size_benchmark() {
    let documents = setting("WORKSPACE_OPEN_DOCS", 20);
    let revisions = setting("WORKSPACE_OPEN_REVISIONS", 10);
    let payload = setting("WORKSPACE_OPEN_PAYLOAD", 1_000_000);
    let opens = setting("WORKSPACE_OPEN_OPENS", 9);
    if std::env::var_os("WORKSPACE_OPEN_SMALL").is_some() {
        shape(1, 1, 1_000, opens).await;
    }
    shape(documents, revisions, payload, opens).await;
}
