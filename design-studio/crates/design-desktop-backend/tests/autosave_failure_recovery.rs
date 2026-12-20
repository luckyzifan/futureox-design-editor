//! Cloud acceptance for autosave crash, storage failure, reopen and migration.
//! These are simulated faults against the desktop backend. They do not exercise
//! a signed release installer, and they are not a confirmed data-loss report.
use futureox_design_desktop_backend::{Backend, workspace::WorkspaceStore};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{
    Connection, Executor,
    sqlite::{SqliteConnectOptions, SqliteConnection},
};
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};

struct Fixture(PathBuf);

struct RestorePermissions {
    path: PathBuf,
    permissions: fs::Permissions,
}
impl Drop for RestorePermissions {
    fn drop(&mut self) {
        let _ = fs::set_permissions(&self.path, self.permissions.clone());
    }
}
impl Fixture {
    fn new() -> Self {
        static N: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "futureox-autosave-recovery-{}-{}",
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

fn document(name: &str) -> Value {
    json!({"schemaVersion":6,"id":ID,"name":name,
        "pages":[{"id":"10000000-0000-0000-0000-000000000002","name":"Page","background":"#ffffff","children":[]}],
        "nodes":{}})
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[test]
fn autosave_recovery_full_startup_has_an_actionable_health_error() {
    let fixture = Fixture::new();
    let backend = Backend::new(&fixture.0.join("recovery"))
        .unwrap()
        .with_workspace_unavailable("WORKSPACE_STORAGE_FULL");
    let health = futureox_design_desktop_backend::protocol::handle_frame(
        &backend,
        br#"{"id":1,"method":"health","params":{}}"#,
    )
    .result
    .unwrap();
    assert_eq!(health["workspaceAvailable"], false);
    assert_eq!(health["workspaceError"]["code"], "WORKSPACE_STORAGE_FULL");
    let message = health["workspaceError"]["message"].as_str().unwrap();
    assert!(message.contains("Free space and reopen"));
    assert!(message.contains("last committed revision"));
    assert!(!message.contains(fixture.0.to_str().unwrap()));
}

#[test]
fn workspace_without_a_wal_capable_volume_reports_an_actionable_code() {
    let fixture = Fixture::new();
    let backend = Backend::new(&fixture.0.join("recovery"))
        .unwrap()
        .with_workspace_unavailable("WORKSPACE_JOURNAL_UNAVAILABLE");
    let health = futureox_design_desktop_backend::protocol::handle_frame(
        &backend,
        br#"{"id":1,"method":"health","params":{}}"#,
    )
    .result
    .unwrap();
    assert_eq!(health["workspaceAvailable"], false);
    assert_eq!(
        health["workspaceError"]["code"],
        "WORKSPACE_JOURNAL_UNAVAILABLE"
    );
    let message = health["workspaceError"]["message"].as_str().unwrap();
    assert!(message.contains("local disk"), "{message}");
    assert!(message.contains("reopen"), "{message}");
    assert!(!message.contains(fixture.0.to_str().unwrap()));
}

#[tokio::test]
async fn autosave_recovery_uncommitted_exit_reopens_last_commit() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let first = store
        .commit(&document("consistent"), None, "create-1")
        .await
        .unwrap();
    store.close().await;

    let mut connection = f.connection().await;
    connection.execute("BEGIN IMMEDIATE").await.unwrap();
    connection
        .execute(
            "UPDATE documents SET head_revision=2 WHERE id='10000000-0000-0000-0000-000000000001'",
        )
        .await
        .unwrap();
    drop(connection);

    let reopened = WorkspaceStore::open(&f.db()).await.unwrap();
    let current = reopened.read(ID, None).await.unwrap();
    assert_eq!(current.entry.revision, 1);
    assert_eq!(current.entry.hash, first.hash);
    assert_eq!(current.document, document("consistent"));
    assert_eq!(
        reopened.read(ID, Some(2)).await.unwrap_err().code,
        "WORKSPACE_NOT_FOUND"
    );
    reopened.close().await;
}

#[tokio::test]
async fn autosave_recovery_conflict_is_not_reported_saved() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store
        .commit(&document("consistent"), None, "create-1")
        .await
        .unwrap();
    let mut edited = document("edited");
    let saved = store.commit(&edited, Some(1), "edit-2").await.unwrap();
    edited["name"] = json!("rejected");
    let error = store.commit(&edited, Some(1), "stale-3").await.unwrap_err();
    assert_eq!(error.code, "WORKSPACE_CONFLICT");
    assert!(!error.message.contains("File saved"));
    assert!(!error.message.contains("saved"));
    let current = store.read(ID, None).await.unwrap();
    assert_eq!(current.entry.revision, saved.revision);
    assert_eq!(current.document["name"], "edited");
    store.close().await;
    let reopened = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(
        reopened.read(ID, None).await.unwrap().document["name"],
        "edited"
    );
    reopened.close().await;
}

#[tokio::test]
async fn autosave_recovery_failed_upgrade_keeps_prior_schema_then_retries() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let saved = store
        .commit(&document("before-upgrade"), None, "before-upgrade")
        .await
        .unwrap();
    store.close().await;
    let mut connection = f.connection().await;
    connection
        .execute("CREATE TABLE assets_v6(blocked TEXT)")
        .await
        .unwrap();
    connection.execute("PRAGMA user_version=5").await.unwrap();
    connection.close().await.unwrap();

    let error = WorkspaceStore::open(&f.db())
        .await
        .err()
        .expect("blocked migration must fail");
    assert_eq!(error.code, "WORKSPACE_MIGRATION");
    assert_ne!(error.code, "WORKSPACE_STORAGE_FULL");
    assert!(!error.message.contains("saved"));
    assert!(error.message.contains("unchanged"));
    let mut connection = f.connection().await;
    assert_eq!(
        sqlx::query_scalar::<_, i64>("PRAGMA user_version")
            .fetch_one(&mut connection)
            .await
            .unwrap(),
        5
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM documents")
            .fetch_one(&mut connection)
            .await
            .unwrap(),
        1
    );
    connection.execute("DROP TABLE assets_v6").await.unwrap();
    connection.close().await.unwrap();

    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let current = store.read(ID, None).await.unwrap();
    assert_eq!(current.document, document("before-upgrade"));
    assert_eq!(current.entry.hash, saved.hash);
    let mut connection = f.connection().await;
    assert_eq!(
        sqlx::query_scalar::<_, i64>("PRAGMA user_version")
            .fetch_one(&mut connection)
            .await
            .unwrap(),
        futureox_design_desktop_backend::workspace::COMPATIBLE_SCHEMA_VERSION
    );
    connection.close().await.unwrap();
    store.close().await;
}

#[test]
fn autosave_recovery_readonly_and_leftover_temp_keep_import_and_recovery() {
    let f = Fixture::new();
    let backend = Backend::new(&f.0.join("recovery")).unwrap();
    let import = f.0.join("original-import.fig");
    let import_bytes = b"user-import-bytes-must-stay";
    fs::write(&import, import_bytes).unwrap();
    let import_hash = sha256(import_bytes);
    let working = f.0.join("working-copy.fd");
    let original = document("imported");
    let saved = backend.save(&working, &original, None).unwrap();
    assert!(saved.warning.is_none());
    let mut edited = document("unsaved edit");
    backend
        .recovery_write("session-1", &edited, import.to_str(), Some(&import_hash))
        .unwrap();
    fs::write(f.0.join(".fd-write-crashed.tmp"), b"partial replacement").unwrap();
    let original_permissions = fs::metadata(&working).unwrap().permissions();
    let _restore_permissions = RestorePermissions {
        path: working.clone(),
        permissions: original_permissions.clone(),
    };
    let mut read_only = original_permissions;
    read_only.set_readonly(true);
    fs::set_permissions(&working, read_only).unwrap();
    edited["name"] = json!("must not replace");
    let error = backend
        .save(&working, &edited, Some(&saved.hash))
        .unwrap_err();
    assert_eq!(error.code, "READ_ONLY");
    assert!(!error.message.contains("File saved"));
    assert_eq!(fs::read(&import).unwrap(), import_bytes);
    assert_eq!(backend.open(&working).unwrap().document, original);
    assert_eq!(
        fs::read(f.0.join(".fd-write-crashed.tmp")).unwrap(),
        b"partial replacement"
    );

    let reopened = Backend::new(&f.0.join("recovery")).unwrap();
    let restored = reopened.recovery_read("session-1").unwrap();
    assert_eq!(restored.document["name"], "unsaved edit");
    assert_eq!(reopened.open(&working).unwrap().hash, saved.hash);
    assert_eq!(fs::read(&import).unwrap(), import_bytes);
}

#[test]
fn autosave_recovery_synced_temp_reopens_without_touching_import() {
    let f = Fixture::new();
    let import = f.0.join("original-import.fig");
    let import_bytes = b"user-import-bytes-must-stay";
    fs::write(&import, import_bytes).unwrap();
    let import_hash = sha256(import_bytes);
    let recovery = f.0.join("recovery");
    let backend = Backend::new(&recovery).unwrap();
    backend
        .recovery_write(
            "session-1",
            &document("consistent"),
            import.to_str(),
            Some(&import_hash),
        )
        .unwrap();
    let published = recovery.join("session-1.recovery.json");
    let older = fs::read(&published).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    backend
        .recovery_write(
            "session-1",
            &document("recovered edit"),
            import.to_str(),
            Some(&import_hash),
        )
        .unwrap();
    let newer = fs::read(&published).unwrap();
    fs::write(&published, &older).unwrap();
    fs::write(recovery.join(".fd-write-synced.tmp"), &newer).unwrap();
    fs::write(recovery.join(".fd-write-partial.tmp"), b"{").unwrap();
    drop(backend);
    let reopened = Backend::new(&recovery).unwrap();
    let restored = reopened.recovery_read("session-1").unwrap();
    eprintln!(
        "MEASURE synced_temp older_bytes={} newer_bytes={} import_bytes={} restored={}",
        older.len(),
        newer.len(),
        import_bytes.len(),
        restored.document["name"]
    );
    assert_eq!(restored.document["name"], "recovered edit");
    assert_eq!(fs::read(&import).unwrap(), import_bytes);
    assert!(!recovery.join(".fd-write-synced.tmp").exists());
    assert_eq!(
        fs::read(recovery.join(".fd-write-partial.tmp")).unwrap(),
        b"{"
    );
    assert_eq!(
        reopened
            .recovery_read("session-1")
            .unwrap()
            .entry
            .source_hash
            .as_deref(),
        Some(import_hash.as_str())
    );
}

#[tokio::test]
async fn autosave_recovery_killed_process_reopens_last_commit() {
    use std::{
        io::{BufRead, BufReader, Write},
        process::{Command, Stdio},
        sync::mpsc,
        time::Duration,
    };
    let f = Fixture::new();
    let import = f.0.join("original-import.fig");
    let import_bytes = b"user-import-bytes-must-stay".to_vec();
    fs::write(&import, &import_bytes).unwrap();
    let root = f.0.clone();
    let db = f.db();
    let edited = document("must-not-commit");
    let sidecar = std::env::var_os("FUTUREOX_TEST_PACKAGED_AUTOSAVE_SIDECAR")
        .unwrap_or_else(|| env!("CARGO_BIN_EXE_futureox-design-desktop-backend").into());
    let crash_sidecar = sidecar.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        let mut child = Command::new(crash_sidecar)
            .args([
                "--recovery-dir",
                root.join("recovery").to_str().unwrap(),
                "--workspace-db",
                db.to_str().unwrap(),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = child.stdin.take().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let mut stderr = child.stderr.take().unwrap();
        let stderr_thread = std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = std::io::Read::read_to_end(&mut stderr, &mut bytes);
            bytes
        });
        let mut line = String::new();
        let send = |input: &mut std::process::ChildStdin, value: serde_json::Value| {
            writeln!(input, "{value}").unwrap();
            input.flush().unwrap();
        };
        send(
            &mut input,
            json!({"id":"health","method":"health","params":{}}),
        );
        output.read_line(&mut line).unwrap();
        let health: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(health["result"]["workspaceAvailable"], true);
        line.clear();
        send(
            &mut input,
            json!({"id":"commit","method":"workspace.commit","params":{"document":document("consistent"),"expectedRevision":null,"mutationId":"process-create"}}),
        );
        output.read_line(&mut line).unwrap();
        let created: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(created["result"]["revision"], 1, "{created}");
        let (locked_tx, locked_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let locked_db = db.clone();
        let locker = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async move {
                let mut connection = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&locked_db))
                .await
                .unwrap();
                connection.execute("BEGIN IMMEDIATE").await.unwrap();
                locked_tx.send(()).unwrap();
                let _ = release_rx.recv();
                drop(connection);
            });
        });
        locked_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("external writer did not lock the workspace");
        send(
            &mut input,
            json!({"id":"commit-2","method":"workspace.commit","params":{"document":edited,"expectedRevision":1,"mutationId":"process-edit"}}),
        );
        std::thread::sleep(Duration::from_millis(300));
        child.kill().unwrap();
        let status = child.wait().unwrap();
        release_tx.send(()).unwrap();
        locker.join().unwrap();
        let stderr = String::from_utf8_lossy(&stderr_thread.join().unwrap()).into_owned();
        (status.success(), stderr)
    })
    .await
    .unwrap();
    assert!(
        !outcome.0,
        "killed backend should not exit cleanly: {}",
        outcome.1
    );
    let mut child = Command::new(sidecar)
        .args([
            "--recovery-dir",
            f.0.join("recovery").to_str().unwrap(),
            "--workspace-db",
            f.db().to_str().unwrap(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    writeln!(
        input,
        "{}",
        json!({"id":"open","method":"workspace.open","params":{"id":ID}})
    )
    .unwrap();
    drop(input);
    let finished = child.wait_with_output().unwrap();
    assert!(
        finished.status.success(),
        "{}",
        String::from_utf8_lossy(&finished.stderr)
    );
    let replies = String::from_utf8(finished.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .collect::<Vec<_>>();
    let opened = replies.iter().find(|reply| reply["id"] == "open").unwrap();
    eprintln!(
        "MEASURE killed_process import_bytes={} reopened={} stderr_bytes={}",
        import_bytes.len(),
        opened["result"]["document"]["name"],
        outcome.1.len()
    );
    assert!(
        opened.get("error").is_none() || opened["error"].is_null(),
        "{opened}"
    );
    assert_eq!(opened["result"]["revision"], 1);
    assert_eq!(opened["result"]["document"], document("consistent"));
    assert_eq!(fs::read(&import).unwrap(), import_bytes);
}

#[test]
fn autosave_recovery_same_millisecond_synced_temp_reopens_last_edit() {
    let f = Fixture::new();
    let import = f.0.join("original-import.fig");
    let import_bytes = b"user-import-bytes-must-stay";
    fs::write(&import, import_bytes).unwrap();
    let import_hash = sha256(import_bytes);
    let recovery = f.0.join("recovery");
    let backend = Backend::new(&recovery).unwrap();
    backend
        .recovery_write(
            "session-1",
            &document("consistent"),
            import.to_str(),
            Some(&import_hash),
        )
        .unwrap();
    let published = recovery.join("session-1.recovery.json");
    let older: Value = serde_json::from_slice(&fs::read(&published).unwrap()).unwrap();
    // The next autosave can land in the same wall-clock millisecond as the
    // previous publish (close-drain right after an idle autosave). The process
    // then exits after the temporary snapshot was synced but before the atomic
    // rename. The synced temp is provably the last write for this single-writer
    // recovery id, so restart must adopt it even though updatedAt ties.
    backend
        .recovery_write(
            "session-1",
            &document("recovered edit"),
            import.to_str(),
            Some(&import_hash),
        )
        .unwrap();
    let mut newer: Value = serde_json::from_slice(&fs::read(&published).unwrap()).unwrap();
    assert_ne!(newer["document"]["name"], older["document"]["name"]);
    newer["updatedAt"] = older["updatedAt"].clone();
    fs::write(&published, serde_json::to_vec(&older).unwrap()).unwrap();
    fs::write(
        recovery.join(".fd-write-same-ms.tmp"),
        serde_json::to_vec(&newer).unwrap(),
    )
    .unwrap();
    drop(backend);
    let reopened = Backend::new(&recovery).unwrap();
    let restored = reopened.recovery_read("session-1").unwrap();
    eprintln!(
        "MEASURE same_ms_temp older_updated_at={} newer_updated_at={} restored={} import_bytes={}",
        older["updatedAt"],
        newer["updatedAt"],
        restored.document["name"],
        import_bytes.len()
    );
    assert_eq!(restored.document["name"], "recovered edit");
    assert_eq!(restored.document, document("recovered edit"));
    assert_eq!(fs::read(&import).unwrap(), import_bytes);
    assert!(!recovery.join(".fd-write-same-ms.tmp").exists());
    assert_eq!(
        restored.entry.source_hash.as_deref(),
        Some(import_hash.as_str())
    );
}

#[test]
fn autosave_recovery_stale_temp_with_newer_clock_does_not_roll_back_published() {
    let f = Fixture::new();
    let recovery = f.0.join("recovery");
    let backend = Backend::new(&recovery).unwrap();
    backend
        .recovery_write("session-1", &document("stale content"), None, None)
        .unwrap();
    let published = recovery.join("session-1.recovery.json");
    let stale: Value = serde_json::from_slice(&fs::read(&published).unwrap()).unwrap();
    backend
        .recovery_write("session-1", &document("current"), None, None)
        .unwrap();
    let current_bytes = fs::read(&published).unwrap();
    let current: Value = serde_json::from_slice(&current_bytes).unwrap();
    // A leftover temp from an earlier write (lower monotonic sequence) must never
    // replace the newer published snapshot, even if its wall-clock updatedAt is
    // newer (backward clock adjustment or tampered metadata). The single-writer
    // counter is authoritative; updatedAt is only a legacy tie-breaker.
    let mut stale = stale;
    stale["updatedAt"] = json!(current["updatedAt"].as_u64().unwrap() + 1000);
    fs::write(
        recovery.join(".fd-write-stale.tmp"),
        serde_json::to_vec(&stale).unwrap(),
    )
    .unwrap();
    drop(backend);
    let reopened = Backend::new(&recovery).unwrap();
    let restored = reopened.recovery_read("session-1").unwrap();
    eprintln!(
        "MEASURE stale_temp stale_updated_at={} current_updated_at={} restored={}",
        stale["updatedAt"], current["updatedAt"], restored.document["name"]
    );
    assert_eq!(restored.document["name"], "current");
    assert_eq!(restored.document, document("current"));
    assert_eq!(fs::read(&published).unwrap(), current_bytes);
    // The rejected stale temp is already superseded by the newer published
    // snapshot and must be deleted so it does not leak toward RECOVERY_DIRECTORY_ENTRIES (#2767).
    assert!(!recovery.join(".fd-write-stale.tmp").exists());
}

#[test]
fn autosave_recovery_explicit_discard_does_not_revive_interrupted_writes() {
    let fixture = Fixture::new();
    let recovery = fixture.0.join("recovery");
    let original = fixture.0.join("original.fd");
    let original_bytes = serde_json::to_vec(&document("original")).unwrap();
    fs::write(&original, &original_bytes).unwrap();
    let original_hash = sha256(&original_bytes);
    let write = |backend: &Backend, id: &str, name: &str| {
        backend
            .recovery_write(id, &document(name), original.to_str(), Some(&original_hash))
            .unwrap()
    };
    let backend = Backend::new(&recovery).unwrap();
    let published = recovery.join("discarded.recovery.json");
    let older = recovery.join(".fd-write-older.tmp");
    let duplicate = recovery.join(".fd-write-duplicate.tmp");
    write(&backend, "discarded", "old edit");
    fs::hard_link(&published, &older).unwrap();
    let latest = write(&backend, "discarded", "latest edit");
    // A crash can leave the synced temporary name after publishing by link.
    fs::hard_link(&published, &duplicate).unwrap();
    let other = write(&backend, "other", "second recovery of the same document");
    let other_temp = recovery.join(".fd-write-other.tmp");
    fs::hard_link(recovery.join("other.recovery.json"), &other_temp).unwrap();
    let other_bytes = fs::read(&other_temp).unwrap();
    let partial = recovery.join(".fd-write-partial.tmp");
    let partial_bytes = b"{\"recoveryId\":\"discarded\",";
    fs::write(&partial, partial_bytes).unwrap();
    drop(backend);

    let backend = Backend::new(&recovery).unwrap();
    assert_eq!(
        backend.recovery_read("discarded").unwrap().entry.hash,
        latest.hash
    );
    assert!(backend.recovery_remove("discarded").unwrap());
    assert!(!backend.recovery_remove("discarded").unwrap());
    drop(backend);

    let backend = Backend::new(&recovery).unwrap();
    assert_eq!(
        backend.recovery_read("discarded").unwrap_err().code,
        "NOT_FOUND"
    );
    assert!(!older.exists());
    assert!(!duplicate.exists());
    assert_eq!(
        backend.recovery_read("other").unwrap().entry.hash,
        other.hash
    );
    // Superseded duplicate temp for `other` was cleaned up during startup
    // reconciliation while the published `other.recovery.json` stays intact (#2767).
    assert!(!other_temp.exists());
    assert_eq!(
        fs::read(recovery.join("other.recovery.json")).unwrap(),
        other_bytes
    );
    assert_eq!(fs::read(&partial).unwrap(), partial_bytes);
    assert_eq!(fs::read(&original).unwrap(), original_bytes);
}

#[test]
fn autosave_recovery_legacy_record_without_sequence_upgrades_and_recovers() {
    let f = Fixture::new();
    let recovery = f.0.join("recovery");
    let backend = Backend::new(&recovery).unwrap();
    backend
        .recovery_write("session-1", &document("legacy"), None, None)
        .unwrap();
    let published = recovery.join("session-1.recovery.json");
    // Simulate a snapshot written by an older app: no monotonic sequence field.
    let mut legacy: Value = serde_json::from_slice(&fs::read(&published).unwrap()).unwrap();
    legacy.as_object_mut().unwrap().remove("sequence");
    fs::write(&published, serde_json::to_vec(&legacy).unwrap()).unwrap();
    drop(backend);
    let reopened = Backend::new(&recovery).unwrap();
    assert_eq!(
        reopened.recovery_read("session-1").unwrap().document,
        document("legacy")
    );
    // A newer edit upgrades the legacy record to sequence 1 without data loss.
    reopened
        .recovery_write("session-1", &document("upgraded"), None, None)
        .unwrap();
    let upgraded: Value = serde_json::from_slice(&fs::read(&published).unwrap()).unwrap();
    assert_eq!(upgraded["sequence"], json!(1));
    assert_eq!(
        reopened.recovery_read("session-1").unwrap().document,
        document("upgraded")
    );
}

#[test]
fn autosave_recovery_legacy_synced_temp_still_adopts_by_timestamp() {
    let f = Fixture::new();
    let recovery = f.0.join("recovery");
    let backend = Backend::new(&recovery).unwrap();
    backend
        .recovery_write("session-1", &document("consistent"), None, None)
        .unwrap();
    let published = recovery.join("session-1.recovery.json");
    let mut older: Value = serde_json::from_slice(&fs::read(&published).unwrap()).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    backend
        .recovery_write("session-1", &document("recovered edit"), None, None)
        .unwrap();
    let mut newer: Value = serde_json::from_slice(&fs::read(&published).unwrap()).unwrap();
    // Both records predate the sequence field; ordering must fall back to
    // updatedAt exactly as before, so legacy crash recovery is unchanged.
    older.as_object_mut().unwrap().remove("sequence");
    newer.as_object_mut().unwrap().remove("sequence");
    fs::write(&published, serde_json::to_vec(&older).unwrap()).unwrap();
    fs::write(
        recovery.join(".fd-write-legacy.tmp"),
        serde_json::to_vec(&newer).unwrap(),
    )
    .unwrap();
    drop(backend);
    let reopened = Backend::new(&recovery).unwrap();
    let restored = reopened.recovery_read("session-1").unwrap();
    assert_eq!(restored.document["name"], "recovered edit");
    assert!(!recovery.join(".fd-write-legacy.tmp").exists());
}

#[cfg(unix)]
mod signed_package_sidecar {
    use super::{Fixture, ID, document, sha256};
    use futureox_design_desktop_backend::workspace::WorkspaceStore;
    use serde_json::{Value, json};
    use sqlx::{
        Connection, Executor,
        sqlite::{SqliteConnectOptions, SqliteConnection},
    };
    use std::{
        fs,
        io::{BufRead, BufReader, Write},
        path::{Path, PathBuf},
        process::{Child, Command, Stdio},
        sync::{Arc, Mutex},
        thread::JoinHandle,
        time::{Duration, Instant},
    };

    fn binary() -> PathBuf {
        std::env::var_os("FUTUREOX_TEST_PACKAGED_AUTOSAVE_SIDECAR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(env!("CARGO_BIN_EXE_futureox-design-desktop-backend")))
    }

    struct Sidecar {
        child: Option<Child>,
        input: Option<std::process::ChildStdin>,
        lines: std::sync::mpsc::Receiver<String>,
        stderr: Arc<Mutex<Vec<u8>>>,
        reader: Option<JoinHandle<()>>,
        stderr_thread: Option<JoinHandle<()>>,
    }

    impl Sidecar {
        fn spawn(recovery: &Path, database: Option<&Path>) -> Self {
            let mut command = Command::new(binary());
            command
                .arg("--recovery-dir")
                .arg(recovery)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            if let Some(database) = database {
                command.arg("--workspace-db").arg(database);
            }
            let mut child = command.spawn().unwrap_or_else(|error| {
                panic!(
                    "sidecar failed to start from {}: {error}",
                    binary().display()
                )
            });
            let input = child.stdin.take().unwrap();
            let stdout = child.stdout.take().unwrap();
            let stderr = child.stderr.take().unwrap();
            let (tx, lines) = std::sync::mpsc::channel();
            let reader = std::thread::spawn(move || {
                let mut output = BufReader::new(stdout);
                let mut line = String::new();
                loop {
                    line.clear();
                    match output.read_line(&mut line) {
                        Ok(0) => break,
                        Ok(_) => {
                            if tx.send(line.trim().to_owned()).is_err() {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
            });
            let stderr_bytes = Arc::new(Mutex::new(Vec::new()));
            let stderr_slot = Arc::clone(&stderr_bytes);
            let stderr_thread = std::thread::spawn(move || {
                let mut captured = Vec::new();
                let _ =
                    std::io::Read::read_to_end(&mut std::io::BufReader::new(stderr), &mut captured);
                if let Ok(mut slot) = stderr_slot.lock() {
                    slot.extend_from_slice(&captured);
                }
            });
            Self {
                child: Some(child),
                input: Some(input),
                lines,
                stderr: stderr_bytes,
                reader: Some(reader),
                stderr_thread: Some(stderr_thread),
            }
        }

        fn stderr_text(&self) -> String {
            String::from_utf8_lossy(&self.stderr.lock().expect("stderr").clone()).into_owned()
        }

        fn call(&mut self, id: &str, method: &str, params: Value) -> Value {
            let input = self.input.as_mut().expect("stdin");
            writeln!(
                input,
                "{}",
                json!({"id": id, "method": method, "params": params})
            )
            .unwrap();
            input.flush().unwrap();
            let deadline = Instant::now() + Duration::from_secs(20);
            loop {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    panic!("no reply for {method}; stderr={}", self.stderr_text());
                }
                let line = self.lines.recv_timeout(remaining).unwrap_or_else(|_| {
                    panic!(
                        "sidecar closed before {method}; stderr={}",
                        self.stderr_text()
                    )
                });
                if line.is_empty() {
                    continue;
                }
                let value: Value = serde_json::from_str(&line).unwrap_or_else(|error| {
                    panic!(
                        "sidecar reply is not JSON ({error}): {line}; stderr={}",
                        self.stderr_text()
                    )
                });
                if value["id"].as_str() == Some(id) {
                    return value;
                }
            }
        }

        fn close_ok(mut self) {
            drop(self.input.take());
            let mut child = self.child.take().unwrap();
            let status = wait_timeout(&mut child, Duration::from_secs(15));
            assert!(
                status.success(),
                "sidecar exited {status}; stderr={}",
                self.stderr_text()
            );
        }
    }

    impl Drop for Sidecar {
        fn drop(&mut self) {
            drop(self.input.take());
            if let Some(mut child) = self.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            if let Some(handle) = self.reader.take() {
                let _ = handle.join();
            }
            if let Some(handle) = self.stderr_thread.take() {
                let _ = handle.join();
            }
        }
    }

    fn wait_timeout(child: &mut Child, timeout: Duration) -> std::process::ExitStatus {
        let start = Instant::now();
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                return status;
            }
            if start.elapsed() > timeout {
                let _ = child.kill();
                return child.wait().unwrap();
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn assert_rejected(reply: &Value) {
        let message = reply["error"]["message"].as_str().unwrap_or("");
        assert!(reply["error"]["code"].is_string(), "{reply}");
        assert!(!message.contains("saved"), "{reply}");
        assert!(!message.contains("已自动保存"), "{reply}");
        assert!(
            reply.get("result").is_none() || reply["result"].is_null(),
            "{reply}"
        );
    }

    fn sql_exec(database: &Path, statement: &'static str) {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let mut connection =
                SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&database))
                    .await
                    .unwrap();
            connection.execute(statement).await.unwrap();
            connection.close().await.unwrap();
        });
    }

    fn sql_i64(database: &Path, statement: &'static str) -> i64 {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let mut connection =
                SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&database))
                    .await
                    .unwrap();
            let value = sqlx::query_scalar::<_, i64>(statement)
                .fetch_one(&mut connection)
                .await
                .unwrap();
            connection.close().await.unwrap();
            value
        })
    }

    struct TinyVolume {
        mount: PathBuf,
        mounted: bool,
    }

    impl TinyVolume {
        fn mount() -> Self {
            let mount = std::env::temp_dir().join(format!(
                "futureox-signed-volume-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&mount).unwrap();
            let mount = mount.canonicalize().unwrap();
            let uid = id_number("-u");
            let gid = id_number("-g");
            let options = format!("size=8M,mode=700,uid={uid},gid={gid}");
            let output = Command::new("sudo")
                .args(["-n", "mount", "-t", "tmpfs", "-o", &options, "tmpfs"])
                .arg(&mount)
                .output()
                .expect("sudo mount");
            assert!(
                output.status.success(),
                "private tmpfs mount failed (passwordless sudo is required): {}",
                String::from_utf8_lossy(&output.stderr)
            );
            Self {
                mount,
                mounted: true,
            }
        }

        fn fill_until_exhausted(&self) {
            let mut file = fs::OpenOptions::new()
                .create(true)
                .write(true)
                .open(self.mount.join("filler.bin"))
                .unwrap();
            let chunk = vec![0u8; 64 * 1024];
            loop {
                let available = fs2::available_space(&self.mount).unwrap();
                if available == 0 {
                    break;
                }
                let size = usize::try_from(available).unwrap().min(chunk.len());
                if file.write_all(&chunk[..size]).is_err() {
                    break;
                }
            }
            let _ = file.sync_all();
            assert_eq!(
                fs2::available_space(&self.mount).unwrap(),
                0,
                "tmpfs did not report zero available bytes"
            );
        }

        fn free_space(&self) {
            fs::remove_file(self.mount.join("filler.bin")).unwrap();
            assert!(
                fs2::available_space(&self.mount).unwrap() >= 512 * 1024,
                "freeing the filler did not restore a writable volume"
            );
        }
    }

    impl Drop for TinyVolume {
        fn drop(&mut self) {
            if !self.mounted {
                return;
            }
            for _ in 0..20 {
                let status = Command::new("sudo")
                    .args(["-n", "umount"])
                    .arg(&self.mount)
                    .status();
                if status.ok().is_some_and(|status| status.success()) {
                    let _ = fs::remove_dir_all(&self.mount);
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            let _ = Command::new("sudo")
                .args(["-n", "umount", "-l"])
                .arg(&self.mount)
                .status();
        }
    }

    fn id_number(flag: &str) -> u32 {
        let output = Command::new("id").arg(flag).output().unwrap();
        assert!(output.status.success());
        String::from_utf8(output.stdout)
            .unwrap()
            .trim()
            .parse()
            .unwrap()
    }

    struct DirectoryMode {
        path: PathBuf,
        mode: u32,
    }

    impl Drop for DirectoryMode {
        fn drop(&mut self) {
            use std::os::unix::fs::PermissionsExt;
            let mut permissions = fs::metadata(&self.path).unwrap().permissions();
            permissions.set_mode(self.mode);
            let _ = fs::set_permissions(&self.path, permissions);
        }
    }

    #[test]
    #[ignore = "mounts a private 8 MiB tmpfs; signed-package acceptance opts in"]
    fn autosave_recovery_signed_package_volume_reopens_revision_and_commits_after_space() {
        let volume = TinyVolume::mount();
        let fixture = Fixture::new();
        let import = fixture.0.join("original-import.fig");
        let import_bytes = b"user-import-bytes-must-stay".to_vec();
        fs::write(&import, &import_bytes).unwrap();
        let database = volume.mount.join("workspace.sqlite3");
        let recovery = fixture.0.join("recovery");
        {
            let mut sidecar = Sidecar::spawn(&recovery, Some(&database));
            let health = sidecar.call("health", "health", json!({}));
            assert_eq!(health["result"]["workspaceAvailable"], true, "{health}");
            let created = sidecar.call(
                "create",
                "workspace.commit",
                json!({"document": document("first"), "expectedRevision": null, "mutationId": "signed-create"}),
            );
            assert_eq!(created["result"]["revision"], 1, "{created}");
            let edited = sidecar.call(
                "edit",
                "workspace.commit",
                json!({"document": document("consistent"), "expectedRevision": 1, "mutationId": "signed-edit"}),
            );
            assert_eq!(edited["result"]["revision"], 2, "{edited}");
            sidecar.close_ok();
        }
        let reserve = volume.mount.join(".workspace.sqlite3.reopen-space-v1");
        assert!(reserve.is_file(), "a clean commit keeps a reopen reserve");
        fs::remove_file(&reserve).unwrap();
        let before = fs::read(&database).unwrap();
        volume.fill_until_exhausted();
        {
            let mut sidecar = Sidecar::spawn(&recovery, Some(&database));
            let health = sidecar.call("health", "health", json!({}));
            assert_eq!(health["result"]["workspaceAvailable"], true, "{health}");
            let opened = sidecar.call("open", "workspace.open", json!({"id": ID}));
            assert!(opened.get("error").is_none(), "{opened}");
            assert_eq!(opened["result"]["revision"], 2, "{opened}");
            assert_eq!(opened["result"]["document"]["name"], "consistent");
            let rejected = sidecar.call(
                "full",
                "workspace.commit",
                json!({"document": document("must-not-commit"), "expectedRevision": 2, "mutationId": "signed-full"}),
            );
            assert_eq!(
                rejected["error"]["code"], "WORKSPACE_STORAGE_FULL",
                "{rejected}"
            );
            assert_rejected(&rejected);
            assert!(
                rejected["error"]["message"]
                    .as_str()
                    .unwrap()
                    .contains("not written"),
                "{rejected}"
            );
            assert_eq!(fs::read(&database).unwrap(), before);
            sidecar.close_ok();
        }
        assert_eq!(fs::read(&import).unwrap(), import_bytes);
        volume.free_space();
        {
            let mut sidecar = Sidecar::spawn(&recovery, Some(&database));
            let saved = sidecar.call(
                "after",
                "workspace.commit",
                json!({"document": document("after-space"), "expectedRevision": 2, "mutationId": "signed-after"}),
            );
            assert_eq!(saved["result"]["revision"], 3, "{saved}");
            assert_eq!(saved["result"]["name"], "after-space", "{saved}");
            sidecar.close_ok();
        }
        {
            let mut sidecar = Sidecar::spawn(&recovery, Some(&database));
            let opened = sidecar.call("reopen", "workspace.open", json!({"id": ID}));
            assert_eq!(opened["result"]["revision"], 3, "{opened}");
            assert_eq!(opened["result"]["document"]["name"], "after-space");
            sidecar.close_ok();
        }
        assert_eq!(fs::read(&import).unwrap(), import_bytes);
        eprintln!(
            "MEASURE signed_volume import_bytes={} before_bytes={} reopened_revision=3",
            import_bytes.len(),
            before.len()
        );
    }

    #[test]
    #[ignore = "mounts a private 8 MiB tmpfs; signed-package acceptance opts in"]
    fn autosave_recovery_signed_package_uncheckpointed_journal_is_not_applied() {
        let volume = TinyVolume::mount();
        let fixture = Fixture::new();
        let database = volume.mount.join("workspace.sqlite3");
        let recovery = fixture.0.join("recovery");
        {
            let mut sidecar = Sidecar::spawn(&recovery, Some(&database));
            let created = sidecar.call(
                "create",
                "workspace.commit",
                json!({"document": document("consistent"), "expectedRevision": null, "mutationId": "signed-journal"}),
            );
            assert_eq!(created["result"]["revision"], 1, "{created}");
            sidecar.close_ok();
        }
        fs::remove_file(volume.mount.join(".workspace.sqlite3.reopen-space-v1")).unwrap();
        let before = fs::read(&database).unwrap();
        let wal = volume.mount.join("workspace.sqlite3-wal");
        fs::write(&wal, vec![9; 64]).unwrap();
        volume.fill_until_exhausted();
        {
            let mut sidecar = Sidecar::spawn(&recovery, Some(&database));
            let health = sidecar.call("health", "health", json!({}));
            assert_eq!(health["result"]["workspaceAvailable"], false, "{health}");
            assert_eq!(
                health["result"]["workspaceError"]["code"], "WORKSPACE_STORAGE_FULL",
                "{health}"
            );
            let message = health["result"]["workspaceError"]["message"]
                .as_str()
                .unwrap();
            assert!(message.contains("last committed revision"), "{health}");
            assert!(!message.contains("saved"), "{health}");
            assert_eq!(fs::read(&database).unwrap(), before);
            assert_eq!(fs::read(&wal).unwrap(), vec![9; 64]);
            sidecar.close_ok();
        }
        volume.free_space();
        fs::remove_file(&wal).unwrap();
        {
            let mut sidecar = Sidecar::spawn(&recovery, Some(&database));
            let health = sidecar.call("health", "health", json!({}));
            assert_eq!(health["result"]["workspaceAvailable"], true, "{health}");
            let opened = sidecar.call("open", "workspace.open", json!({"id": ID}));
            assert_eq!(opened["result"]["revision"], 1, "{opened}");
            assert_eq!(opened["result"]["document"]["name"], "consistent");
            sidecar.close_ok();
        }
        eprintln!(
            "MEASURE signed_uncheckpointed before_bytes={} wal_bytes=64 reopened_revision=1",
            before.len()
        );
    }

    fn recovery_params(source: &Path, name: &str, import_hash: &str) -> Value {
        json!({
            "recoveryId": "session-1",
            "document": document(name),
            "sourcePath": source,
            "sourceHash": import_hash,
        })
    }

    #[test]
    #[ignore = "drives the packaged sidecar; signed-package acceptance opts in"]
    fn autosave_recovery_signed_package_source_exit_adopts_synced_temp() {
        let fixture = Fixture::new();
        let import = fixture.0.join("original-import.fig");
        let import_bytes = b"user-import-bytes-must-stay".to_vec();
        fs::write(&import, &import_bytes).unwrap();
        let import_hash = sha256(&import_bytes);
        let source = import.canonicalize().unwrap();
        let recovery = fixture.0.join("recovery");
        {
            let mut sidecar = Sidecar::spawn(&recovery, None);
            let wrote = sidecar.call(
                "older",
                "recovery.write",
                recovery_params(&source, "consistent", &import_hash),
            );
            assert!(wrote.get("error").is_none(), "{wrote}");
            sidecar.close_ok();
        }
        let published = recovery.join("session-1.recovery.json");
        let older = fs::read(&published).unwrap();
        {
            let mut sidecar = Sidecar::spawn(&recovery, None);
            let wrote = sidecar.call(
                "newer",
                "recovery.write",
                recovery_params(&source, "recovered edit", &import_hash),
            );
            assert!(wrote.get("error").is_none(), "{wrote}");
            sidecar.close_ok();
        }
        let newer = fs::read(&published).unwrap();
        assert_ne!(older, newer);
        fs::write(&published, &older).unwrap();
        fs::write(recovery.join(".fd-write-crash.tmp"), &newer).unwrap();
        {
            let mut sidecar = Sidecar::spawn(&recovery, None);
            let read = sidecar.call("read", "recovery.read", json!({"recoveryId": "session-1"}));
            assert_eq!(
                read["result"]["document"]["name"], "recovered edit",
                "{read}"
            );
            assert!(!recovery.join(".fd-write-crash.tmp").exists());
            sidecar.close_ok();
        }
        let adopted = fs::read(&published).unwrap();
        let partial = recovery.join(".fd-write-partial.tmp");
        fs::write(&partial, b"{").unwrap();
        {
            let mut sidecar = Sidecar::spawn(&recovery, None);
            let read = sidecar.call(
                "read-partial",
                "recovery.read",
                json!({"recoveryId": "session-1"}),
            );
            assert_eq!(
                read["result"]["document"]["name"], "recovered edit",
                "{read}"
            );
            sidecar.close_ok();
        }
        assert_eq!(fs::read(&partial).unwrap(), b"{");
        assert_eq!(fs::read(&published).unwrap(), adopted);
        assert_eq!(fs::read(&import).unwrap(), import_bytes);
        eprintln!(
            "MEASURE signed_source_exit import_bytes={} adopted_bytes={}",
            import_bytes.len(),
            adopted.len()
        );
    }

    #[test]
    #[ignore = "drives the packaged sidecar; signed-package acceptance opts in"]
    fn autosave_recovery_signed_package_recovery_write_denied_keeps_import() {
        use std::os::unix::fs::PermissionsExt;
        let fixture = Fixture::new();
        let import = fixture.0.join("original-import.fig");
        let import_bytes = b"user-import-bytes-must-stay".to_vec();
        fs::write(&import, &import_bytes).unwrap();
        let import_hash = sha256(&import_bytes);
        let source = import.canonicalize().unwrap();
        let recovery = fixture.0.join("recovery");
        {
            let mut sidecar = Sidecar::spawn(&recovery, None);
            let wrote = sidecar.call(
                "kept",
                "recovery.write",
                recovery_params(&source, "consistent", &import_hash),
            );
            assert!(wrote.get("error").is_none(), "{wrote}");
            sidecar.close_ok();
        }
        let published = recovery.join("session-1.recovery.json");
        let before = fs::read(&published).unwrap();
        let mode = fs::metadata(&recovery).unwrap().permissions().mode();
        let _restore = DirectoryMode {
            path: recovery.clone(),
            mode,
        };
        let mut readonly = fs::metadata(&recovery).unwrap().permissions();
        readonly.set_mode(0o555);
        fs::set_permissions(&recovery, readonly).unwrap();
        {
            let mut sidecar = Sidecar::spawn(&recovery, None);
            let rejected = sidecar.call(
                "denied",
                "recovery.write",
                recovery_params(&source, "must-not-land", &import_hash),
            );
            assert_eq!(rejected["error"]["code"], "IO_ERROR", "{rejected}");
            assert_rejected(&rejected);
            assert!(
                rejected["error"]["message"]
                    .as_str()
                    .unwrap()
                    .contains("original retained"),
                "{rejected}"
            );
            sidecar.close_ok();
        }
        assert_eq!(fs::read(&published).unwrap(), before);
        assert_eq!(fs::read(&import).unwrap(), import_bytes);
        drop(_restore);
        {
            let mut sidecar = Sidecar::spawn(&recovery, None);
            let read = sidecar.call("read", "recovery.read", json!({"recoveryId": "session-1"}));
            assert_eq!(read["result"]["name"], "consistent", "{read}");
            assert_eq!(read["result"]["document"]["name"], "consistent", "{read}");
            sidecar.close_ok();
        }
        assert_eq!(fs::read(&import).unwrap(), import_bytes);
        eprintln!(
            "MEASURE signed_write_denied import_bytes={} published_bytes={}",
            import_bytes.len(),
            before.len()
        );
    }

    #[test]
    #[ignore = "drives the packaged sidecar; signed-package acceptance opts in"]
    fn autosave_recovery_signed_package_failed_upgrade_keeps_prior_schema() {
        let fixture = Fixture::new();
        let database = fixture.db();
        let recovery = fixture.0.join("recovery");
        {
            let mut sidecar = Sidecar::spawn(&recovery, Some(&database));
            let created = sidecar.call(
                "create",
                "workspace.commit",
                json!({"document": document("before-upgrade"), "expectedRevision": null, "mutationId": "signed-upgrade"}),
            );
            assert_eq!(created["result"]["revision"], 1, "{created}");
            sidecar.close_ok();
        }
        sql_exec(&database, "CREATE TABLE assets_v6(blocked TEXT)");
        sql_exec(&database, "PRAGMA user_version=5");
        {
            let mut sidecar = Sidecar::spawn(&recovery, Some(&database));
            let health = sidecar.call("health", "health", json!({}));
            assert_eq!(health["result"]["workspaceAvailable"], false, "{health}");
            assert_eq!(
                health["result"]["workspaceError"]["code"], "WORKSPACE_UNAVAILABLE",
                "{health}"
            );
            let message = health["result"]["workspaceError"]["message"]
                .as_str()
                .unwrap();
            assert!(message.contains("WORKSPACE_MIGRATION"), "{health}");
            assert!(message.contains("retained"), "{health}");
            assert!(!message.contains("saved"), "{health}");
            sidecar.close_ok();
        }
        assert_eq!(sql_i64(&database, "PRAGMA user_version"), 5);
        assert_eq!(sql_i64(&database, "SELECT count(*) FROM documents"), 1);
        sql_exec(&database, "DROP TABLE assets_v6");
        {
            let mut sidecar = Sidecar::spawn(&recovery, Some(&database));
            let health = sidecar.call("health", "health", json!({}));
            assert_eq!(health["result"]["workspaceAvailable"], true, "{health}");
            let opened = sidecar.call("open", "workspace.open", json!({"id": ID}));
            assert_eq!(
                opened["result"]["document"]["name"], "before-upgrade",
                "{opened}"
            );
            assert_eq!(opened["result"]["revision"], 1, "{opened}");
            sidecar.close_ok();
        }
        assert_eq!(
            sql_i64(&database, "PRAGMA user_version"),
            futureox_design_desktop_backend::workspace::COMPATIBLE_SCHEMA_VERSION
        );
        eprintln!("MEASURE signed_upgrade reopened_revision=1 schema_retried=1");
    }

    #[tokio::test]
    #[ignore = "mounts a private 8 MiB tmpfs; signed-package acceptance opts in"]
    async fn autosave_recovery_live_connection_retries_after_disk_full() {
        let volume = TinyVolume::mount();
        let database = volume.mount.join("workspace.sqlite3");
        let store = WorkspaceStore::open(&database).await.unwrap();
        let saved = store
            .commit(&document("consistent"), None, "live-create")
            .await
            .unwrap();
        assert_eq!(saved.revision, 1);
        volume.fill_until_exhausted();
        let mut bulky = document("must-not-commit");
        bulky["pages"][0]["name"] = serde_json::json!("n".repeat(512 * 1024));
        let first = store
            .commit(&bulky, Some(1), "live-full-1")
            .await
            .expect_err("a full volume must not report the edit as saved");
        assert_eq!(first.code, "WORKSPACE_STORAGE_FULL", "{first:?}");
        assert!(first.message.contains("not written"), "{}", first.message);
        bulky["pages"][0]["name"] = serde_json::json!("n".repeat(512 * 1024));
        let second = store
            .commit(&bulky, Some(1), "live-full-2")
            .await
            .expect_err("the same live connection must stay usable after the first full write");
        assert_eq!(second.code, "WORKSPACE_STORAGE_FULL", "{second:?}");
        assert!(
            !second.message.contains("transaction depth"),
            "{}",
            second.message
        );
        let current = store.read(ID, None).await.unwrap();
        assert_eq!(current.entry.revision, 1);
        assert_eq!(current.document["name"], "consistent");
        volume.free_space();
        let next = store
            .commit(&document("after-space"), Some(1), "live-after")
            .await
            .expect("freeing space lets the same connection commit");
        assert_eq!(next.revision, 2);
        assert_eq!(next.name, "after-space");
        store.close().await;
        eprintln!("MEASURE live_connection full_then_commit revision=2");
    }
}
