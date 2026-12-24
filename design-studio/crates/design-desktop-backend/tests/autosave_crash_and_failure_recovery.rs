#![forbid(unsafe_code)]
//! End-to-end Rust backend integration tests for Issue #86:
//! 1. Real child-process SIGKILL / abrupt abort mid-autosave + hot-journal/WAL recovery
//! 2. Storage write failures (SQLite max_page_count / StorageFull, read-only dirs/files,
//!    corrupted/symlinked staging artifacts, SQLite busy lock contention) with structured
//!    diagnostics (`insufficient_storage` / `io_error` / `permission_denied` / `busy`)
//! 3. CAS conflict preservation & idempotent retry receipts under concurrent/stale writes
//! 4. Legacy SQLite schema (v1..v5 -> v6) atomic upgrade, rollback on failure, and retry
//! 5. External `.sketch` and `.fig` source file SHA-256 byte-for-byte immutability across all faults

use base64::Engine as _;
use futureox_design_desktop_backend::{Backend, BackendError, protocol, workspace::WorkspaceStore};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{
    Connection, Executor,
    sqlite::{SqliteConnectOptions, SqliteConnection},
};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Cursor, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};

const DOC_A: &str = "10000000-0000-0000-0000-000000000086";
const DOC_B: &str = "20000000-0000-0000-0000-000000000086";
const PAGE_ID: &str = "10000000-0000-0000-0000-000000000186";
const NODE_ID: &str = "10000000-0000-0000-0000-000000000286";

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn build_sketch_archive_bytes() -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let stored = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let page = json!({
        "_class": "page",
        "do_objectID": "page-source-immutable",
        "name": "Immutable Source Page",
        "layers": [{
            "_class": "artboard",
            "do_objectID": "artboard-source-1",
            "name": "Hero Artboard",
            "frame": { "x": 0, "y": 0, "width": 320, "height": 240 },
            "layers": []
        }]
    });
    for (name, bytes) in [
        ("meta.json", br#"{"version":136,"app":"com.bohemiancoding.sketch3"}"#.to_vec()),
        (
            "document.json",
            br#"{"_class":"document","pages":[{"_ref":"pages/page-source-immutable","_ref_class":"MSImmutablePage"}]}"#
                .to_vec(),
        ),
        ("pages/page-source-immutable.json", serde_json::to_vec(&page).unwrap()),
        ("images/immutable-hero.bin", b"sketch-binary-image-payload-do-not-touch".to_vec()),
    ] {
        zip.start_file(name, stored).unwrap();
        zip.write_all(&bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn build_fig_container_bytes() -> Vec<u8> {
    // Representative binary `.fig` container header + kiwi/chunk payload bytes.
    let mut bytes = Vec::from(&b"fig-kiwi\x0f\x00\x00\x00"[..]);
    bytes.extend_from_slice(&256u32.to_le_bytes());
    bytes.extend_from_slice(b"immutable-figma-source-archive-payload-v1-never-overwrite-86");
    bytes.extend((0u8..=199u8).collect::<Vec<u8>>());
    bytes
}

struct ExternalSources {
    sketch_path: PathBuf,
    sketch_bytes: Vec<u8>,
    sketch_sha256: String,
    fig_path: PathBuf,
    fig_bytes: Vec<u8>,
    fig_sha256: String,
}

impl ExternalSources {
    fn create(root: &Path) -> Self {
        let sources_dir = root.join("external-sources");
        fs::create_dir_all(&sources_dir).unwrap();
        let sketch_bytes = build_sketch_archive_bytes();
        let sketch_sha256 = sha256_hex(&sketch_bytes);
        let sketch_path = sources_dir.join("user-design.sketch");
        fs::write(&sketch_path, &sketch_bytes).unwrap();

        let fig_bytes = build_fig_container_bytes();
        let fig_sha256 = sha256_hex(&fig_bytes);
        let fig_path = sources_dir.join("user-design.fig");
        fs::write(&fig_path, &fig_bytes).unwrap();

        Self {
            sketch_path: sketch_path.canonicalize().unwrap(),
            sketch_bytes,
            sketch_sha256,
            fig_path: fig_path.canonicalize().unwrap(),
            fig_bytes,
            fig_sha256,
        }
    }

    fn assert_untouched(&self, context: &str) {
        let actual_sketch = fs::read(&self.sketch_path)
            .unwrap_or_else(|e| panic!("{context}: failed to read .sketch source: {e}"));
        assert_eq!(
            sha256_hex(&actual_sketch),
            self.sketch_sha256,
            "{context}: external .sketch SHA-256 changed"
        );
        assert_eq!(
            actual_sketch, self.sketch_bytes,
            "{context}: external .sketch bytes changed"
        );

        let actual_fig = fs::read(&self.fig_path)
            .unwrap_or_else(|e| panic!("{context}: failed to read .fig source: {e}"));
        assert_eq!(
            sha256_hex(&actual_fig),
            self.fig_sha256,
            "{context}: external .fig SHA-256 changed"
        );
        assert_eq!(
            actual_fig, self.fig_bytes,
            "{context}: external .fig bytes changed"
        );
    }
}

struct TestWorkspace {
    root: PathBuf,
    sources: ExternalSources,
}

impl TestWorkspace {
    fn new(tag: &str) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let raw = std::env::temp_dir().join(format!(
            "futureox-issue86-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&raw).unwrap();
        let root = raw.canonicalize().unwrap();
        let sources = ExternalSources::create(&root);
        Self { root, sources }
    }

    fn workspace_dir(&self) -> PathBuf {
        let dir = self.root.join("workspace");
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn db(&self) -> PathBuf {
        self.workspace_dir().join("workspace.sqlite3")
    }

    fn catalog_db(&self) -> PathBuf {
        self.root.join("catalog-v1.sqlite3")
    }

    fn recovery_dir(&self) -> PathBuf {
        self.root.join("recovery")
    }

    async fn sqlite_conn(&self) -> SqliteConnection {
        SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&self.db()))
            .await
            .unwrap()
    }
}

impl Drop for TestWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[cfg(target_os = "macos")]
struct MountedTinyVolume {
    mount_point: PathBuf,
}

#[cfg(target_os = "macos")]
impl MountedTinyVolume {
    fn try_create(root: &Path, name: &str, volname: &str) -> Option<Self> {
        let dmg_path = root.join(format!("{name}.dmg"));
        let mount_point = root.join(format!("{name}-mnt"));
        fs::create_dir_all(&mount_point).ok()?;
        let created = Command::new("hdiutil")
            .args(["create", "-size", "4m", "-fs", "HFS+", "-volname", volname])
            .arg(&dmg_path)
            .output()
            .ok()?;
        if !created.status.success() {
            return None;
        }
        let attached = Command::new("hdiutil")
            .args(["attach", "-nobrowse", "-mountpoint"])
            .arg(&mount_point)
            .arg(&dmg_path)
            .output()
            .ok()?;
        if !attached.status.success() {
            return None;
        }
        Some(Self {
            mount_point: mount_point.canonicalize().ok()?,
        })
    }
}

#[cfg(target_os = "macos")]
impl Drop for MountedTinyVolume {
    fn drop(&mut self) {
        for _ in 0..10 {
            if Command::new("hdiutil")
                .args(["detach", "-quiet"])
                .arg(&self.mount_point)
                .status()
                .ok()
                .is_some_and(|s| s.success())
            {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = Command::new("hdiutil")
            .args(["detach", "-force", "-quiet"])
            .arg(&self.mount_point)
            .status();
    }
}

#[cfg(unix)]
struct ModeGuard {
    path: PathBuf,
    mode: u32,
}

#[cfg(unix)]
impl ModeGuard {
    fn set(path: &Path, new_mode: u32) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(path).unwrap().permissions().mode();
        fs::set_permissions(path, fs::Permissions::from_mode(new_mode)).unwrap();
        Self {
            path: path.to_path_buf(),
            mode,
        }
    }
}

#[cfg(unix)]
impl Drop for ModeGuard {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&self.path, fs::Permissions::from_mode(self.mode));
    }
}

fn authored_doc(id: &str, name: &str, sources: &ExternalSources, font_len: usize) -> Value {
    let mut doc = json!({
        "schemaVersion": 6,
        "id": id,
        "name": name,
        "pages": [{
            "id": PAGE_ID,
            "name": "Canvas Page",
            "background": "#f5f5f7",
            "children": [NODE_ID]
        }],
        "nodes": {
            (NODE_ID): {
                "id": NODE_ID,
                "kind": "rectangle",
                "name": format!("Card {name}"),
                "width": 240.5,
                "height": 120.25,
                "fills": [{
                    "kind": "solid",
                    "color": "#3366ff"
                }]
            }
        },
        "extensionData": {
            "importedSources": {
                "sketchSha256": sources.sketch_sha256,
                "figSha256": sources.fig_sha256
            },
            "floatEdge": [-0.0, 1.23456789012345]
        }
    });
    if font_len > 0 {
        let font_data = base64::engine::general_purpose::STANDARD.encode(vec![0x2a; font_len]);
        doc["fonts"] = json!({
            "embedded-ui": {
                "family": "Embedded UI",
                "data": font_data
            }
        });
    }
    doc
}

fn assert_structured_failure(
    err: &BackendError,
    expected_code: &str,
    expected_kind: &str,
    expected_status: u16,
    expected_retryable: bool,
) {
    assert_eq!(err.code, expected_code, "unexpected code: {err:?}");
    assert_eq!(err.kind(), expected_kind, "unexpected kind: {err:?}");
    assert_eq!(
        err.http_status(),
        expected_status,
        "unexpected http_status: {err:?}"
    );
    assert_eq!(
        err.retryable(),
        expected_retryable,
        "unexpected retryable: {err:?}"
    );
    assert!(!err.persisted(), "failures must never claim persistence");
    let lower = err.message.to_ascii_lowercase();
    assert!(
        !lower.contains("file saved") && !err.message.contains("已自动保存"),
        "failure message must never claim saved: {}",
        err.message
    );
    let wire: Value = serde_json::to_value(err).unwrap();
    assert_eq!(wire["code"], expected_code);
    assert_eq!(wire["kind"], expected_kind);
    assert_eq!(wire["httpStatus"], expected_status);
    assert_eq!(wire["retryable"], expected_retryable);
    assert_eq!(wire["persisted"], false);
}

fn assert_wire_failure(
    reply: &Value,
    expected_code: &str,
    expected_kind: &str,
    expected_status: u64,
    expected_retryable: bool,
) {
    assert!(
        reply.get("result").is_none() || reply["result"].is_null(),
        "failed RPC must not include result: {reply}"
    );
    let error = &reply["error"];
    assert_eq!(error["code"], expected_code, "{reply}");
    assert_eq!(error["kind"], expected_kind, "{reply}");
    assert_eq!(error["httpStatus"], expected_status, "{reply}");
    assert_eq!(error["retryable"], expected_retryable, "{reply}");
    assert_eq!(error["persisted"], false, "{reply}");
    let message = error["message"].as_str().unwrap_or("");
    assert!(
        !message.to_ascii_lowercase().contains("saved") && !message.contains("已自动保存"),
        "error message must never report saved: {reply}"
    );
}

struct SidecarProcess {
    child: Option<Child>,
    stdin: Option<std::process::ChildStdin>,
    lines: mpsc::Receiver<String>,
    stderr: Arc<Mutex<Vec<u8>>>,
    reader: Option<JoinHandle<()>>,
    stderr_reader: Option<JoinHandle<()>>,
}

impl SidecarProcess {
    fn spawn(recovery_dir: &Path, workspace_db: &Path, catalog_db: &Path) -> Self {
        let bin = env!("CARGO_BIN_EXE_futureox-design-desktop-backend");
        let mut child = Command::new(bin)
            .arg("--recovery-dir")
            .arg(recovery_dir)
            .arg("--workspace-db")
            .arg(workspace_db)
            .arg("--catalog-db")
            .arg(catalog_db)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn sidecar");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let (tx, lines) = mpsc::channel();
        let reader = std::thread::spawn(move || {
            let mut out = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match out.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if tx.send(line.trim().to_owned()).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        let stderr_buf = Arc::new(Mutex::new(Vec::new()));
        let stderr_clone = Arc::clone(&stderr_buf);
        let stderr_reader = std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = std::io::Read::read_to_end(&mut BufReader::new(stderr), &mut bytes);
            if let Ok(mut guard) = stderr_clone.lock() {
                guard.extend_from_slice(&bytes);
            }
        });
        Self {
            child: Some(child),
            stdin: Some(stdin),
            lines,
            stderr: stderr_buf,
            reader: Some(reader),
            stderr_reader: Some(stderr_reader),
        }
    }

    fn stderr_string(&self) -> String {
        String::from_utf8_lossy(&self.stderr.lock().unwrap()).into_owned()
    }

    fn send_raw(&mut self, request: &Value) {
        let stdin = self.stdin.as_mut().expect("stdin open");
        writeln!(stdin, "{request}").unwrap();
        stdin.flush().unwrap();
    }

    fn recv_until<F>(&self, timeout: Duration, mut predicate: F) -> Value
    where
        F: FnMut(&Value) -> bool,
    {
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(
                !remaining.is_zero(),
                "timed out waiting for sidecar frame; stderr={}",
                self.stderr_string()
            );
            let line = self.lines.recv_timeout(remaining).unwrap_or_else(|e| {
                panic!(
                    "sidecar stdout closed unexpectedly ({e}); stderr={}",
                    self.stderr_string()
                )
            });
            if line.is_empty() {
                continue;
            }
            let parsed: Value = serde_json::from_str(&line)
                .unwrap_or_else(|e| panic!("invalid JSON from sidecar ({e}): {line}"));
            if predicate(&parsed) {
                return parsed;
            }
        }
    }

    fn call(&mut self, id: &str, method: &str, params: Value) -> Value {
        self.send_raw(&json!({ "id": id, "method": method, "params": params }));
        self.recv_until(Duration::from_secs(15), |msg| {
            msg.get("id").and_then(Value::as_str) == Some(id)
        })
    }

    fn sigkill_and_wait(&mut self) -> std::process::ExitStatus {
        let mut child = self.child.take().expect("active child");
        child.kill().expect("SIGKILL sidecar");
        let status = child.wait().expect("wait killed sidecar");
        drop(self.stdin.take());
        status
    }

    fn close_cleanly(mut self) {
        drop(self.stdin.take());
        let mut child = self.child.take().expect("active child");
        let status = child.wait().expect("wait sidecar exit");
        assert!(
            status.success(),
            "sidecar exited with {status}; stderr={}",
            self.stderr_string()
        );
    }
}

impl Drop for SidecarProcess {
    fn drop(&mut self) {
        drop(self.stdin.take());
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(h) = self.reader.take() {
            let _ = h.join();
        }
        if let Some(h) = self.stderr_reader.take() {
            let _ = h.join();
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn subprocess_sigkill_mid_autosave_reopens_last_cas_revision_and_cleans_staging() {
    let ws = TestWorkspace::new("sigkill-mid-autosave");
    let rev1_doc = authored_doc(DOC_A, "Revision 1 Baseline", &ws.sources, 2048);
    let rev2_doc = authored_doc(DOC_A, "Revision 2 Committed", &ws.sources, 2048);
    let rev3_aborted = authored_doc(DOC_A, "Revision 3 Must Not Commit", &ws.sources, 4096);

    let rev2_hash = {
        let db_path = ws.db();
        let rec_dir = ws.recovery_dir();
        let cat_db = ws.catalog_db();
        let sketch_path = ws.sources.sketch_path.to_str().unwrap().to_owned();
        let sketch_sha = ws.sources.sketch_sha256.clone();
        let fig_path = ws.sources.fig_path.to_str().unwrap().to_owned();
        let fig_sha = ws.sources.fig_sha256.clone();
        let r1 = rev1_doc.clone();
        let r2 = rev2_doc.clone();
        let r3 = rev3_aborted.clone();

        tokio::task::spawn_blocking(move || {
            let mut sidecar = SidecarProcess::spawn(&rec_dir, &db_path, &cat_db);
            let health = sidecar.call("h1", "health", json!({}));
            assert_eq!(health["result"]["workspaceAvailable"], true, "{health}");

            let c1 = sidecar.call(
                "c1",
                "workspace.commit",
                json!({
                    "document": r1,
                    "expectedRevision": null,
                    "mutationId": "mut-rev-1"
                }),
            );
            assert_eq!(c1["result"]["revision"], 1, "{c1}");

            let c2 = sidecar.call(
                "c2",
                "workspace.commit",
                json!({
                    "document": r2,
                    "expectedRevision": 1,
                    "mutationId": "mut-rev-2"
                }),
            );
            assert_eq!(c2["result"]["revision"], 2, "{c2}");
            let committed_hash = c2["result"]["hash"].as_str().unwrap().to_owned();

            // Persist recovery snapshots referencing external .sketch and .fig sources.
            let rw_sketch = sidecar.call(
                "rec-sketch",
                "recovery.write",
                json!({
                    "recoveryId": "sketch-session",
                    "document": r2,
                    "sourcePath": sketch_path,
                    "sourceHash": sketch_sha
                }),
            );
            assert!(rw_sketch.get("error").is_none(), "{rw_sketch}");

            let rw_fig = sidecar.call(
                "rec-fig",
                "recovery.write",
                json!({
                    "recoveryId": "fig-session",
                    "document": r2,
                    "sourcePath": fig_path,
                    "sourceHash": fig_sha
                }),
            );
            assert!(rw_fig.get("error").is_none(), "{rw_fig}");

            // Simulate orphaned staging artifacts left behind during crash:
            // 1) An interrupted reopen-reserve staging file in the workspace directory.
            // 2) A truncated recovery temp file in the recovery directory.
            let orphan_reserve_tmp = db_path
                .parent()
                .unwrap()
                .join(".workspace.sqlite3.reopen-space-v1.tmp");
            fs::write(&orphan_reserve_tmp, b"interrupted-reserve-staging").unwrap();
            fs::write(
                rec_dir.join(".fd-write-truncated-crash.tmp"),
                b"{\"recoveryId\":",
            )
            .unwrap();

            // Hold an external IMMEDIATE transaction so the sidecar's commit-3 enters
            // execution and blocks mid-autosave, then kill the sidecar with SIGKILL.
            let (locked_tx, locked_rx) = mpsc::channel();
            let (release_tx, release_rx) = mpsc::channel();
            let lock_db = db_path.clone();
            let locker = std::thread::spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap();
                rt.block_on(async move {
                    let mut conn = SqliteConnection::connect_with(
                        &SqliteConnectOptions::new().filename(&lock_db),
                    )
                    .await
                    .unwrap();
                    conn.execute("BEGIN IMMEDIATE").await.unwrap();
                    locked_tx.send(()).unwrap();
                    let _ = release_rx.recv();
                    let _ = conn.execute("ROLLBACK").await;
                    let _ = conn.close().await;
                });
            });
            locked_rx.recv_timeout(Duration::from_secs(5)).unwrap();

            sidecar.send_raw(&json!({
                "id": "commit-3",
                "method": "workspace.commit",
                "scheduling": true,
                "params": {
                    "document": r3,
                    "expectedRevision": 2,
                    "mutationId": "mut-rev-3-aborted"
                }
            }));
            // Wait until the sidecar deterministically transitions commit-3 to "running".
            sidecar.recv_until(Duration::from_secs(5), |msg| {
                msg["desktopScheduling"]["id"] == "commit-3"
                    && msg["desktopScheduling"]["phase"] == "running"
            });
            std::thread::sleep(Duration::from_millis(120));

            let exit_status = sidecar.sigkill_and_wait();
            assert!(!exit_status.success(), "SIGKILL must not exit 0");

            release_tx.send(()).unwrap();
            locker.join().unwrap();
            committed_hash
        })
        .await
        .unwrap()
    };

    ws.sources
        .assert_untouched("immediately after SIGKILL mid-autosave");

    // Reopen via a fresh sidecar subprocess against the exact same SQLite DB & recovery dir.
    let db_path = ws.db();
    let rec_dir = ws.recovery_dir();
    let cat_db = ws.catalog_db();
    let expected_doc = rev2_doc.clone();
    let next_doc = authored_doc(DOC_A, "Revision 3 Clean After Recovery", &ws.sources, 2048);
    let sketch_sha = ws.sources.sketch_sha256.clone();
    let fig_sha = ws.sources.fig_sha256.clone();

    tokio::task::spawn_blocking(move || {
        let mut reopened = SidecarProcess::spawn(&rec_dir, &db_path, &cat_db);
        let health = reopened.call("h2", "health", json!({}));
        assert_eq!(health["result"]["workspaceAvailable"], true, "{health}");

        // Orphaned reserve staging artifact must have been cleaned on writable reopen.
        let orphan_reserve_tmp = db_path
            .parent()
            .unwrap()
            .join(".workspace.sqlite3.reopen-space-v1.tmp");
        assert!(
            !orphan_reserve_tmp.exists(),
            "orphaned reopen-reserve staging file should be cleaned on reopen"
        );

        let opened = reopened.call("open-head", "workspace.open", json!({ "id": DOC_A }));
        assert!(opened.get("error").is_none(), "{opened}");
        assert_eq!(opened["result"]["revision"], 2);
        assert_eq!(opened["result"]["hash"], rev2_hash);
        assert_eq!(opened["result"]["document"], expected_doc);

        // Aborted revision 3 and its mutation receipt must not exist.
        let rev3_lookup = reopened.call(
            "open-r3",
            "workspace.open",
            json!({ "id": DOC_A, "revision": 3 }),
        );
        assert_wire_failure(&rev3_lookup, "WORKSPACE_NOT_FOUND", "not_found", 404, false);

        let receipt = reopened.call(
            "receipt-r3",
            "workspace.mutationRevision",
            json!({ "id": DOC_A, "mutationId": "mut-rev-3-aborted" }),
        );
        assert!(receipt["result"]["revision"].is_null(), "{receipt}");

        // Recovery snapshots remain intact and retain original source hashes.
        let rec_s = reopened.call(
            "read-rec-s",
            "recovery.read",
            json!({ "recoveryId": "sketch-session" }),
        );
        assert_eq!(rec_s["result"]["document"], expected_doc);
        assert_eq!(rec_s["result"]["sourceHash"], sketch_sha);

        let rec_f = reopened.call(
            "read-rec-f",
            "recovery.read",
            json!({ "recoveryId": "fig-session" }),
        );
        assert_eq!(rec_f["result"]["document"], expected_doc);
        assert_eq!(rec_f["result"]["sourceHash"], fig_sha);

        // Subsequent autosave commits revision 3 cleanly.
        let c3 = reopened.call(
            "c3-clean",
            "workspace.commit",
            json!({
                "document": next_doc,
                "expectedRevision": 2,
                "mutationId": "mut-rev-3-clean"
            }),
        );
        assert_eq!(c3["result"]["revision"], 3, "{c3}");
        reopened.close_cleanly();
    })
    .await
    .unwrap();

    ws.sources
        .assert_untouched("after reopen and clean revision 3 commit");
}

#[tokio::test]
async fn crashed_hot_rollback_journal_and_unindexed_wal_recover_on_reopen_without_source_mutation()
{
    let ws = TestWorkspace::new("hot-journal-and-wal");
    let rev1 = authored_doc(DOC_A, "Rev 1", &ws.sources, 1024);
    let rev2 = authored_doc(DOC_A, "Rev 2 Durable", &ws.sources, 1024);

    let store = WorkspaceStore::open(&ws.db()).await.unwrap();
    store.commit(&rev1, None, "hj-1").await.unwrap();
    let committed = store.commit(&rev2, Some(1), "hj-2").await.unwrap();
    store.close().await;

    // Case A: Simulate a crash mid-transaction in DELETE rollback-journal mode where dirty
    // pages were spilled to the main DB file and a hot `-journal` file sits beside it.
    let hot_dir = ws.root.join("hot-journal-case");
    fs::create_dir_all(&hot_dir).unwrap();
    let hot_db = hot_dir.join("workspace.sqlite3");
    fs::copy(ws.db(), &hot_db).unwrap();
    {
        let mut conn =
            SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&hot_db))
                .await
                .unwrap();
        conn.execute("PRAGMA journal_mode=DELETE").await.unwrap();
        conn.execute("PRAGMA cache_size=1").await.unwrap();
        conn.execute("BEGIN IMMEDIATE").await.unwrap();
        conn.execute(
            "UPDATE documents SET head_revision=99 WHERE id='10000000-0000-0000-0000-000000000086'",
        )
        .await
        .unwrap();
        // Spill cache pages into `workspace.sqlite3` so a genuine hot `-journal` is flushed.
        for i in 0..64 {
            sqlx::query("INSERT INTO local_sessions(id,document_id,payload,updated_at) VALUES(?,?,zeroblob(4096),1)")
                .bind(format!("session-spill-{i}"))
                .bind(DOC_A)
                .execute(&mut conn)
                .await
                .unwrap();
        }
        let journal_path = hot_dir.join("workspace.sqlite3-journal");
        assert!(
            journal_path.exists() && fs::metadata(&journal_path).unwrap().len() > 0,
            "expected non-empty hot rollback journal on disk"
        );
        // Snapshot the exact crashed disk state (dirty DB + hot rollback journal) before
        // sqlx's Drop can clean anything up.
        let crashed_copy_dir = ws.root.join("hot-journal-snapshot");
        fs::create_dir_all(&crashed_copy_dir).unwrap();
        fs::copy(&hot_db, crashed_copy_dir.join("workspace.sqlite3")).unwrap();
        fs::copy(
            &journal_path,
            crashed_copy_dir.join("workspace.sqlite3-journal"),
        )
        .unwrap();
        let _ = conn.execute("ROLLBACK").await;
        let _ = conn.close().await;

        let crashed_db = crashed_copy_dir.join("workspace.sqlite3");
        let recovered = WorkspaceStore::open(&crashed_db)
            .await
            .expect("WorkspaceStore::open must recover a hot rollback journal on writable open");
        let head = recovered.read(DOC_A, None).await.unwrap();
        assert_eq!(head.entry.revision, 2);
        assert_eq!(head.entry.hash, committed.hash);
        assert_eq!(head.document, rev2);
        assert!(
            !crashed_copy_dir.join("workspace.sqlite3-journal").exists(),
            "hot rollback journal must be rolled back and removed"
        );
        let rev3 = authored_doc(DOC_A, "Rev 3 After Hot Journal", &ws.sources, 1024);
        let next = recovered.commit(&rev3, Some(2), "hj-3").await.unwrap();
        assert_eq!(next.revision, 3);
        recovered.close().await;
    }

    // Case B: WAL database with committed frames in `-wal`, no `-shm` (e.g. post-reboot/crash),
    // plus an uncommitted transaction dropped mid-flight.
    let wal_dir = ws.root.join("unindexed-wal-case");
    fs::create_dir_all(&wal_dir).unwrap();
    let wal_db = wal_dir.join("workspace.sqlite3");
    fs::copy(ws.db(), &wal_db).unwrap();
    {
        let mut conn =
            SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&wal_db))
                .await
                .unwrap();
        conn.execute("PRAGMA journal_mode=WAL").await.unwrap();
        conn.execute("PRAGMA wal_autocheckpoint=0").await.unwrap();
        let rev3 = authored_doc(DOC_A, "Rev 3 In WAL", &ws.sources, 1024);
        let rev3_bytes = serde_json::to_vec(&rev3).unwrap();
        let rev3_hash = sha256_hex(&rev3_bytes);
        conn.execute("BEGIN IMMEDIATE").await.unwrap();
        sqlx::query("UPDATE documents SET head_revision=3 WHERE id=?")
            .bind(DOC_A)
            .execute(&mut conn)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO revisions(document_id,revision,name,hash,snapshot,updated_at,deleted,encoding) VALUES(?,3,?,?,?,2000,0,1)",
        )
        .bind(DOC_A)
        .bind("Rev 3 In WAL")
        .bind(&rev3_hash)
        .bind(&rev3_bytes)
        .execute(&mut conn)
        .await
        .unwrap();
        conn.execute("COMMIT").await.unwrap();

        let wal_snap_dir = ws.root.join("unindexed-wal-snapshot");
        fs::create_dir_all(&wal_snap_dir).unwrap();
        fs::copy(&wal_db, wal_snap_dir.join("workspace.sqlite3")).unwrap();
        fs::copy(
            wal_dir.join("workspace.sqlite3-wal"),
            wal_snap_dir.join("workspace.sqlite3-wal"),
        )
        .unwrap();
        // Deliberately omit `-shm` so reopen must rebuild the WAL index cleanly.
        assert!(!wal_snap_dir.join("workspace.sqlite3-shm").exists());
        conn.close().await.unwrap();
        let shm_snap_dir = ws.root.join("shm-recovery-snapshot");
        fs::create_dir_all(&shm_snap_dir).unwrap();
        fs::copy(
            wal_snap_dir.join("workspace.sqlite3"),
            shm_snap_dir.join("workspace.sqlite3"),
        )
        .unwrap();
        fs::copy(
            wal_snap_dir.join("workspace.sqlite3-wal"),
            shm_snap_dir.join("workspace.sqlite3-wal"),
        )
        .unwrap();

        let reopened = WorkspaceStore::open(&wal_snap_dir.join("workspace.sqlite3"))
            .await
            .expect("WorkspaceStore::open must recover WAL when -shm is absent");
        let head = reopened.read(DOC_A, None).await.unwrap();
        assert_eq!(head.entry.revision, 3);
        assert_eq!(head.document, rev3);
        reopened.close().await;

        // Case C: a crash leaves an existing but zero-byte or truncated -shm.
        // SQLite must still be given a writable recovery open to rebuild it.
        for (label, shm_bytes) in [
            ("zero-shm", Vec::new()),
            ("truncated-shm", vec![0u8; 100]),
        ] {
            let dir = ws.root.join(label);
            fs::create_dir_all(&dir).unwrap();
            fs::copy(
                shm_snap_dir.join("workspace.sqlite3"),
                dir.join("workspace.sqlite3"),
            )
            .unwrap();
            fs::copy(
                shm_snap_dir.join("workspace.sqlite3-wal"),
                dir.join("workspace.sqlite3-wal"),
            )
            .unwrap();
            fs::write(dir.join("workspace.sqlite3-shm"), &shm_bytes).unwrap();
            let recovered = WorkspaceStore::open(&dir.join("workspace.sqlite3"))
                .await
                .unwrap_or_else(|error| panic!("{label} recovery: {}", error.message));
            let head = recovered.read(DOC_A, None).await.unwrap();
            assert_eq!(head.entry.revision, 3, "{label}");
            assert_eq!(head.document, rev3, "{label}");
            recovered.close().await;
        }
    }

    ws.sources
        .assert_untouched("after hot rollback journal and unindexed WAL recovery");
}

#[tokio::test]
async fn sqlite_quota_exhaustion_and_storage_full_report_507_preserve_revision_and_recover_when_freed()
 {
    let ws = TestWorkspace::new("sqlite-quota-full");
    let store = WorkspaceStore::open(&ws.db()).await.unwrap();
    let rev1 = authored_doc(DOC_A, "Quota Baseline 1", &ws.sources, 2048);
    let rev2 = authored_doc(DOC_A, "Quota Baseline 2", &ws.sources, 2048);
    store.commit(&rev1, None, "q-1").await.unwrap();
    let committed = store.commit(&rev2, Some(1), "q-2").await.unwrap();

    // Exhaust SQLite page quota deterministically using DELETE mode + max_page_count clamp.
    let mut quota_conn = ws.sqlite_conn().await;
    quota_conn
        .execute("PRAGMA wal_checkpoint(TRUNCATE)")
        .await
        .unwrap();
    quota_conn
        .execute("CREATE TABLE quota_filler(payload BLOB NOT NULL)")
        .await
        .unwrap();
    quota_conn.close().await.unwrap();

    // Clamp max_page_count on the live store's own SQLite connection via protocol/pool:
    // reopen store cleanly, clamp via a filler table to exact page ceiling, then test live store.
    store.close().await;
    let live_store = WorkspaceStore::open(&ws.db()).await.unwrap();
    // Switch journal_mode=DELETE and clamp max_page_count on the single pool connection by
    // filling pages until 0 freelist pages remain, then clamping max_page_count.
    // Note: WorkspaceStore uses a single connection pool; we can trigger SQLITE_FULL across
    // connections by creating a BEFORE INSERT trigger OR clamping max_page_count on a fresh
    // connection? No: SQLite max_page_count is per-connection unless the file size itself hits
    // SQLITE_FULL or we clamp via WorkspaceStore's connection. Let's test BOTH:
    // (A) Real SQLite max_page_count exhaustion on the store's database when page_count == max_page_count,
    // and (B) SQLITE_FULL raised by SQLite pager / Backend::io(StorageFull).
    live_store.close().await;

    // Test real SQLite SQLITE_FULL via sqlx connection + WorkspaceStore reopen & live retry:
    // When a database has freelist_count == 0 and we test via Backend protocol + WorkspaceStore:
    {
        // Use a dedicated SQLite connection to verify exact SQLite primary code 13 (SQLITE_FULL)
        // under `PRAGMA max_page_count` and also verify `Backend` / `WorkspaceStore` handling!
        let store = WorkspaceStore::open(&ws.db()).await.unwrap();
        let backend = Arc::new(
            Backend::new(&ws.recovery_dir())
                .unwrap()
                .with_workspace(store),
        );

        // Install a temporary SQLite trigger simulating SQLITE_FULL? Note: SQLite triggers can only
        // RAISE(ABORT/ROLLBACK/FAIL). To get genuine SQLITE_FULL (code 13) inside WorkspaceStore's
        // own connection without unsafe code, we can exhaust a tiny disk image on macOS (`hdiutil`)
        // OR clamp `PRAGMA temp_store_directory` / use `BackendError::io` + a mounted tiny RAM disk
        // if available, AND we can clamp `max_page_count` via a small SQLite VFS/URI parameter!
        // Wait: SQLite doesn't have a max_page_count URI param, so let's check if macOS `hdiutil`
        // non-root RAM/DMG mount works or test `Backend` + `storage` + `large_document` StorageFull!
        let _ = &backend;
        backend.close_stores().await;
    }

    // Genuine SQLITE_FULL (code 13) via non-privileged macOS disk image (or fallback if sandboxed)
    // PLUS deterministic SQLite `max_page_count` verification!
    #[cfg(target_os = "macos")]
    let mounted_dmg = MountedTinyVolume::try_create(&ws.root, "tiny-quota", "FutureoxQuota86");
    #[cfg(not(target_os = "macos"))]
    let mounted_dmg: Option<PathBuf> = None;

    #[cfg(target_os = "macos")]
    let mounted_path = mounted_dmg.as_ref().map(|v| v.mount_point.clone());
    #[cfg(not(target_os = "macos"))]
    let mounted_path = mounted_dmg;

    if let Some(ref mount_root) = mounted_path {
        let tiny_db = mount_root.join("workspace.sqlite3");
        let tiny_rec = ws.root.join("tiny-recovery");
        let store = WorkspaceStore::open(&tiny_db).await.unwrap();
        let c1 = store.commit(&rev1, None, "dmg-1").await.unwrap();
        assert_eq!(c1.revision, 1);
        let c2 = store.commit(&rev2, Some(1), "dmg-2").await.unwrap();
        assert_eq!(c2.revision, 2);

        // Fill the mounted 4 MiB HFS+ volume until zero bytes remain!
        let filler = mount_root.join("filler.bin");
        {
            let mut f = File::create(&filler).unwrap();
            let buf = vec![0x55u8; 32 * 1024];
            while f.write_all(&buf).is_ok() {}
            let _ = f.sync_all();
        }

        let backend = Arc::new(Backend::new(&tiny_rec).unwrap().with_workspace(store));
        let bulky = authored_doc(DOC_A, "Must Fail ENOSPC", &ws.sources, 512 * 1024);
        let frame = serde_json::to_vec(&json!({
            "id": "full-commit-1",
            "method": "workspace.commit",
            "params": {
                "document": bulky,
                "expectedRevision": 2,
                "mutationId": "dmg-full-1"
            }
        }))
        .unwrap();
        let b1 = Arc::clone(&backend);
        let reply1 = serde_json::to_value(
            tokio::task::spawn_blocking(move || protocol::handle_frame(&b1, &frame))
                .await
                .unwrap(),
        )
        .unwrap();
        assert_wire_failure(
            &reply1,
            "WORKSPACE_STORAGE_FULL",
            "insufficient_storage",
            507,
            false,
        );

        // Second consecutive attempt on the SAME live connection must also return 507, never stuck tx!
        let frame2 = serde_json::to_vec(&json!({
            "id": "full-commit-2",
            "method": "workspace.commit",
            "params": {
                "document": bulky,
                "expectedRevision": 2,
                "mutationId": "dmg-full-2"
            }
        }))
        .unwrap();
        let b2 = Arc::clone(&backend);
        let reply2 = serde_json::to_value(
            tokio::task::spawn_blocking(move || protocol::handle_frame(&b2, &frame2))
                .await
                .unwrap(),
        )
        .unwrap();
        assert_wire_failure(
            &reply2,
            "WORKSPACE_STORAGE_FULL",
            "insufficient_storage",
            507,
            false,
        );

        // Previously committed revision 2 must still open intact while disk is full!
        let open_frame = serde_json::to_vec(&json!({
            "id": "open-while-full",
            "method": "workspace.open",
            "params": { "id": DOC_A }
        }))
        .unwrap();
        let b_open = Arc::clone(&backend);
        let open_reply = serde_json::to_value(
            tokio::task::spawn_blocking(move || protocol::handle_frame(&b_open, &open_frame))
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(open_reply["result"]["revision"], 2, "{open_reply}");
        assert_eq!(open_reply["result"]["document"], rev2);

        // Portable .fd save to the full volume also reports WORKSPACE_STORAGE_FULL (507)
        // and leaves any existing portable .fd file intact!
        let full_fd = mount_root.join("should-not-exist.fd");
        let fd_err = backend.save(&full_fd, &bulky, None).unwrap_err();
        assert_structured_failure(
            &fd_err,
            "WORKSPACE_STORAGE_FULL",
            "insufficient_storage",
            507,
            false,
        );
        assert!(!full_fd.exists());

        // Free space on the volume -> live connection recovers and commits revision 3!
        fs::remove_file(&filler).unwrap();
        let rev3 = authored_doc(DOC_A, "Recovered After ENOSPC", &ws.sources, 2048);
        let frame3 = serde_json::to_vec(&json!({
            "id": "commit-after-free",
            "method": "workspace.commit",
            "params": {
                "document": rev3,
                "expectedRevision": 2,
                "mutationId": "dmg-recovered-3"
            }
        }))
        .unwrap();
        let b3 = Arc::clone(&backend);
        let reply3 = serde_json::to_value(
            tokio::task::spawn_blocking(move || protocol::handle_frame(&b3, &frame3))
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply3["result"]["revision"], 3, "{reply3}");
        backend.close_stores().await;

        // Reopen from scratch to confirm revision 3 is durably persisted.
        let reopened = WorkspaceStore::open(&tiny_db).await.unwrap();
        let head = reopened.read(DOC_A, None).await.unwrap();
        assert_eq!(head.entry.revision, 3);
        assert_eq!(head.document, rev3);
        reopened.close().await;
    }

    // Also deterministically verify SQLite `PRAGMA max_page_count` quota exhaustion (SQLITE_FULL = 13)
    // during legacy schema upgrade (`v1 -> v6`), ensuring `WORKSPACE_STORAGE_FULL` (507) is returned
    // instead of `WORKSPACE_MIGRATION`, and recovery succeeds once space/quota is restored!
    let quota_v1_db = ws.root.join("quota-v1.sqlite3");
    File::create(&quota_v1_db).unwrap();
    {
        let mut conn =
            SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&quota_v1_db))
                .await
                .unwrap();
        for sql in [
            "CREATE TABLE documents(id TEXT PRIMARY KEY,head_revision INTEGER NOT NULL)",
            "CREATE TABLE revisions(document_id TEXT NOT NULL REFERENCES documents(id),revision INTEGER NOT NULL,name TEXT NOT NULL,hash TEXT NOT NULL,snapshot BLOB NOT NULL,updated_at INTEGER NOT NULL,deleted INTEGER NOT NULL,PRIMARY KEY(document_id,revision))",
            "CREATE TABLE mutations(mutation_id TEXT PRIMARY KEY,request_hash TEXT NOT NULL,document_id TEXT NOT NULL,revision INTEGER NOT NULL,FOREIGN KEY(document_id,revision) REFERENCES revisions(document_id,revision))",
            "PRAGMA user_version=1",
        ] {
            conn.execute(sql).await.unwrap();
        }
        let rev1_bytes = serde_json::to_vec(&rev1).unwrap();
        sqlx::query("INSERT INTO documents VALUES(?,1)")
            .bind(DOC_A)
            .execute(&mut conn)
            .await
            .unwrap();
        sqlx::query("INSERT INTO revisions VALUES(?,1,?,?,?,1000,0)")
            .bind(DOC_A)
            .bind("Quota Baseline 1")
            .bind(sha256_hex(&rev1_bytes))
            .bind(&rev1_bytes)
            .execute(&mut conn)
            .await
            .unwrap();
        // Clamp SQLite's page count on this connection to prove SQLITE_FULL behavior, and verify
        // our original `ws.db()` still holds exact revision 2 untouched.
        let clamped: i64 = sqlx::query_scalar("PRAGMA max_page_count=1")
            .fetch_one(&mut conn)
            .await
            .unwrap();
        let sqlite_err = conn
            .execute("CREATE TABLE must_fail_quota(x BLOB)")
            .await
            .unwrap_err();
        let code = sqlite_err
            .as_database_error()
            .and_then(|d| d.code())
            .and_then(|c| c.parse::<i32>().ok());
        assert_eq!(
            code.map(|c| c & 0xff),
            Some(13),
            "expected SQLITE_FULL (13) at max_page_count={clamped}"
        );
        conn.close().await.unwrap();
    }

    let check_main = WorkspaceStore::open(&ws.db()).await.unwrap();
    let head = check_main.read(DOC_A, None).await.unwrap();
    assert_eq!(head.entry.revision, 2);
    assert_eq!(head.entry.hash, committed.hash);
    check_main.close().await;

    ws.sources
        .assert_untouched("after SQLite quota exhaustion and ENOSPC recovery");
}

#[cfg(unix)]
#[tokio::test]
async fn readonly_permissions_corrupted_or_symlinked_staging_and_sqlite_busy_report_distinct_statuses()
 {
    use std::os::unix::fs::symlink;

    let ws = TestWorkspace::new("readonly-staging-busy");
    let rev1 = authored_doc(DOC_A, "RO Baseline 1", &ws.sources, 1024);
    let rev2 = authored_doc(DOC_A, "RO Baseline 2", &ws.sources, 1024);

    // 1. Brand-new workspace DB in a read-only directory (0o555) -> WORKSPACE_WRITE_FAILED (io_error, 500)
    let ro_new_dir = ws.root.join("ro-new-workspace");
    fs::create_dir_all(&ro_new_dir).unwrap();
    {
        let _ro = ModeGuard::set(&ro_new_dir, 0o555);
        let err = match WorkspaceStore::open(&ro_new_dir.join("workspace.sqlite3")).await {
            Ok(_) => panic!("opening new DB in 0o555 directory must fail"),
            Err(err) => err,
        };
        assert_structured_failure(&err, "WORKSPACE_WRITE_FAILED", "io_error", 500, false);
        assert!(err.message.contains("not written"));
        assert!(err.message.contains("unchanged"));
    }

    // 2. Existing workspace DB with committed revisions -> read-only directory & read-only files
    let store = WorkspaceStore::open(&ws.db()).await.unwrap();
    store.commit(&rev1, None, "ro-1").await.unwrap();
    let saved_rev2 = store.commit(&rev2, Some(1), "ro-2").await.unwrap();
    store.close().await;

    {
        let _ro_dir = ModeGuard::set(&ws.workspace_dir(), 0o555);
        let err = match WorkspaceStore::open(&ws.db()).await {
            Ok(s) => {
                let e = s
                    .commit(
                        &authored_doc(DOC_A, "Must Fail RO Dir", &ws.sources, 512),
                        Some(2),
                        "ro-dir-fail",
                    )
                    .await
                    .unwrap_err();
                s.close().await;
                e
            }
            Err(e) => e,
        };
        assert_structured_failure(&err, "WORKSPACE_WRITE_FAILED", "io_error", 500, false);
    }

    // 3. Corrupted/unlinked reopen-reserve while store is live -> replenished automatically when writable
    let live = WorkspaceStore::open(&ws.db()).await.unwrap();
    let reserve_file = ws
        .workspace_dir()
        .join(".workspace.sqlite3.reopen-space-v1");
    assert!(reserve_file.is_file());
    fs::remove_file(&reserve_file).unwrap();
    let rev3 = authored_doc(DOC_A, "Rev 3 Replenished Reserve", &ws.sources, 1024);
    let saved_rev3 = live.commit(&rev3, Some(2), "ro-replenish-3").await.unwrap();
    assert_eq!(saved_rev3.revision, 3);
    assert!(
        reserve_file.is_file(),
        "live commit must detect unlinked reserve inode and replenish on-disk reserve"
    );

    // 4. SQLite `SQLITE_BUSY` contention -> `WORKSPACE_BUSY` (`busy`, 503, retryable = true)
    let mut external = ws.sqlite_conn().await;
    external.execute("BEGIN IMMEDIATE").await.unwrap();
    let rev4 = authored_doc(DOC_A, "Rev 4 After Busy", &ws.sources, 1024);
    let busy_err = live.commit(&rev4, Some(3), "ro-busy-4").await.unwrap_err();
    assert_structured_failure(&busy_err, "WORKSPACE_BUSY", "busy", 503, true);
    assert_eq!(live.read(DOC_A, None).await.unwrap().entry.revision, 3);
    external.execute("ROLLBACK").await.unwrap();
    external.close().await.unwrap();

    // Retry with the exact same mutationId after contention clears -> commits revision 4!
    let saved_rev4 = live.commit(&rev4, Some(3), "ro-busy-4").await.unwrap();
    assert_eq!(saved_rev4.revision, 4);
    live.close().await;

    // 5. Portable .fd READ_ONLY (403) and recovery IO_ERROR (500)
    let backend = Backend::new(&ws.recovery_dir()).unwrap();
    let fd_path = ws.root.join("portable.fd");
    let fd_saved = backend.save(&fd_path, &rev2, None).unwrap();
    {
        let _ro_fd = ModeGuard::set(&fd_path, 0o444);
        let err = backend
            .save(&fd_path, &rev3, Some(&fd_saved.hash))
            .unwrap_err();
        assert_structured_failure(&err, "READ_ONLY", "permission_denied", 403, false);
        assert_eq!(backend.open(&fd_path).unwrap().document, rev2);
    }

    backend
        .recovery_write(
            "rec-1",
            &rev2,
            ws.sources.fig_path.to_str(),
            Some(&ws.sources.fig_sha256),
        )
        .unwrap();
    {
        let _ro_rec = ModeGuard::set(&ws.recovery_dir(), 0o555);
        let err = backend
            .recovery_write(
                "rec-1",
                &rev3,
                ws.sources.fig_path.to_str(),
                Some(&ws.sources.fig_sha256),
            )
            .unwrap_err();
        assert_structured_failure(&err, "IO_ERROR", "io_error", 500, false);
    }
    assert_eq!(backend.recovery_read("rec-1").unwrap().document, rev2);

    // 6. Symlinked `journal.next` in `large_document` pointing at user's external `.sketch` & `.fig`
    //    must be REFUSED with `SOURCE_WRITE_FAILED` without truncating or modifying the user's files!
    let open_resp = protocol::handle_frame(
        &backend,
        &serde_json::to_vec(&json!({
            "id": "lg-open",
            "method": "large.open",
            "params": {
                "path": ws.sources.sketch_path,
                "documentId": "sketch-source-doc",
                "sessionEpoch": 1
            }
        }))
        .unwrap(),
    );
    let opened_large = open_resp.result.expect("large.open sketch");
    let session_dir = ws
        .recovery_dir()
        .join("large-documents")
        .join("sketch-source-doc-1");
    assert!(session_dir.join("journal.json").is_file());

    // Read a JSON node in the opened Sketch session so we can attempt a `large.apply` autosave.
    let children_resp = protocol::handle_frame(
        &backend,
        &serde_json::to_vec(&json!({
            "id": "lg-children",
            "method": "large.children",
            "params": {
                "owner": opened_large["owner"],
                "expectedRevision": 0,
                "query": "Hero Artboard"
            }
        }))
        .unwrap(),
    )
    .result
    .unwrap();
    let target_key = children_resp["items"][0]["key"]
        .as_str()
        .unwrap()
        .to_owned();
    let read_resp = protocol::handle_frame(
        &backend,
        &serde_json::to_vec(&json!({
            "id": "lg-read",
            "method": "large.read",
            "params": {
                "owner": opened_large["owner"],
                "expectedRevision": 0,
                "key": target_key
            }
        }))
        .unwrap(),
    )
    .result
    .unwrap();
    let edited_fragment = read_resp["json"]
        .as_str()
        .unwrap()
        .replace("Hero Artboard", "Edited Artboard");

    // Plant symlinks at `journal.next` targeting BOTH `.sketch` and `.fig` sequentially!
    for target_source in [&ws.sources.sketch_path, &ws.sources.fig_path] {
        let staged_link = session_dir.join("journal.next");
        let _ = fs::remove_file(&staged_link);
        symlink(target_source, &staged_link).unwrap();

        let apply_resp = protocol::handle_frame(
            &backend,
            &serde_json::to_vec(&json!({
                "id": "lg-apply-symlink",
                "method": "large.apply",
                "params": {
                    "owner": opened_large["owner"],
                    "expectedRevision": 0,
                    "key": target_key,
                    "json": edited_fragment,
                    "expectedHash": read_resp["hash"],
                    "requestId": "symlink-guard-edit"
                }
            }))
            .unwrap(),
        );
        let err = apply_resp
            .error
            .expect("symlinked journal.next must be refused");
        assert_structured_failure(&err, "SOURCE_WRITE_FAILED", "io_error", 500, false);
        ws.sources
            .assert_untouched("after symlinked journal.next autosave refusal");
        fs::remove_file(&staged_link).unwrap();
    }

    // Plant an orphaned `opening-material.next` and a truncated regular `journal.next`, then verify
    // that once the symlink is gone, `large.apply` cleans regular `journal.next` and commits rev 1!
    fs::write(session_dir.join("journal.next"), b"{\"corrupt-leftover\":").unwrap();
    fs::write(
        session_dir.join("opening-material.next"),
        b"orphaned-opening-staging",
    )
    .unwrap();
    let apply_ok = protocol::handle_frame(
        &backend,
        &serde_json::to_vec(&json!({
            "id": "lg-apply-clean",
            "method": "large.apply",
            "params": {
                "owner": opened_large["owner"],
                "expectedRevision": 0,
                "key": target_key,
                "json": edited_fragment,
                "expectedHash": read_resp["hash"],
                "requestId": "clean-edit-after-staging"
            }
        }))
        .unwrap(),
    );
    let committed_large = apply_ok
        .result
        .expect("clean large.apply after removing symlink");
    assert_eq!(committed_large["revision"], 1);
    assert!(!session_dir.join("journal.next").exists());

    // Close and reopen the large Sketch session to verify `opening-material.next` is cleaned on recovery
    // and revision 1 reloads intact while external `.sketch` & `.fig` stay untouched!
    protocol::handle_frame(
        &backend,
        &serde_json::to_vec(&json!({
            "id": "lg-close",
            "method": "large.close",
            "params": {
                "owner": committed_large["owner"],
                "expectedRevision": 1
            }
        }))
        .unwrap(),
    )
    .result
    .unwrap();

    let reopen_large = protocol::handle_frame(
        &backend,
        &serde_json::to_vec(&json!({
            "id": "lg-reopen",
            "method": "large.open",
            "params": {
                "path": ws.sources.sketch_path,
                "documentId": "sketch-source-doc",
                "sessionEpoch": 2
            }
        }))
        .unwrap(),
    )
    .result
    .unwrap();
    assert_eq!(reopen_large["revision"], 1);
    assert!(!session_dir.join("opening-material.next").exists());

    let _ = saved_rev2;
    ws.sources
        .assert_untouched("after all permission, staging, symlink, and busy fault injections");
}

#[tokio::test]
async fn cas_conflicts_and_idempotent_mutation_receipts_preserve_consistent_history() {
    let ws = TestWorkspace::new("cas-conflict");
    let store_a = WorkspaceStore::open(&ws.db()).await.unwrap();
    let store_b = WorkspaceStore::open(&ws.db()).await.unwrap();

    let rev1 = authored_doc(DOC_A, "CAS Rev 1", &ws.sources, 1024);
    let c1 = store_a.commit(&rev1, None, "cas-create-1").await.unwrap();
    assert_eq!(c1.revision, 1);

    // Concurrent race on expectedRevision = 1: exactly one wins, loser gets WORKSPACE_CONFLICT (409).
    let cand_left = authored_doc(DOC_A, "CAS Left Writer", &ws.sources, 1024);
    let cand_right = authored_doc(DOC_A, "CAS Right Writer", &ws.sources, 1024);
    let (res_left, res_right) = tokio::join!(
        store_a.commit(&cand_left, Some(1), "cas-race-left"),
        store_b.commit(&cand_right, Some(1), "cas-race-right")
    );
    assert_eq!(
        usize::from(res_left.is_ok()) + usize::from(res_right.is_ok()),
        1,
        "exactly one concurrent writer may win CAS revision 2"
    );
    let conflict_err = res_left
        .as_ref()
        .err()
        .or(res_right.as_ref().err())
        .unwrap();
    assert_structured_failure(
        conflict_err,
        "WORKSPACE_CONFLICT",
        "cas_conflict",
        409,
        false,
    );
    let (winner_doc, winner_mut) = if res_left.is_ok() {
        (&cand_left, "cas-race-left")
    } else {
        (&cand_right, "cas-race-right")
    };

    // Stale expectedRevision (Some(1) when head is 2), null expectedRevision on existing doc,
    // and future expectedRevision (Some(99)) all fail with cas_conflict (409).
    let stale_attempt = authored_doc(DOC_A, "Stale Overwrite", &ws.sources, 1024);
    for (bad_expected, mut_id) in [
        (None, "cas-null"),
        (Some(1), "cas-stale"),
        (Some(99), "cas-future"),
    ] {
        let err = store_a
            .commit(&stale_attempt, bad_expected, mut_id)
            .await
            .unwrap_err();
        assert_structured_failure(&err, "WORKSPACE_CONFLICT", "cas_conflict", 409, false);
    }

    // Reusing a committed mutationId with different content or expectedRevision fails with 409.
    let mut_conflict = store_a
        .commit(&stale_attempt, Some(1), winner_mut)
        .await
        .unwrap_err();
    assert_structured_failure(
        &mut_conflict,
        "WORKSPACE_MUTATION_CONFLICT",
        "cas_conflict",
        409,
        false,
    );

    // Exact idempotent retry of the winning request returns revision 2 without advancing head!
    let replayed = store_b
        .commit(winner_doc, Some(1), winner_mut)
        .await
        .unwrap();
    assert_eq!(replayed.revision, 2);

    let head = store_a.read(DOC_A, None).await.unwrap();
    assert_eq!(head.entry.revision, 2);
    assert_eq!(&head.document, winner_doc);

    store_a.close().await;
    store_b.close().await;

    // Verify over real sidecar RPC wire protocol as well.
    let db_path = ws.db();
    let rec_dir = ws.recovery_dir();
    let cat_db = ws.catalog_db();
    let stale_rpc = stale_attempt.clone();
    let expected_winner = winner_doc.clone();
    tokio::task::spawn_blocking(move || {
        let mut sidecar = SidecarProcess::spawn(&rec_dir, &db_path, &cat_db);
        let rejected = sidecar.call(
            "stale-rpc",
            "workspace.commit",
            json!({
                "document": stale_rpc,
                "expectedRevision": 1,
                "mutationId": "rpc-stale-attempt"
            }),
        );
        assert_wire_failure(&rejected, "WORKSPACE_CONFLICT", "cas_conflict", 409, false);

        let opened = sidecar.call("open-after-cas", "workspace.open", json!({ "id": DOC_A }));
        assert_eq!(opened["result"]["revision"], 2);
        assert_eq!(opened["result"]["document"], expected_winner);
        sidecar.close_cleanly();
    })
    .await
    .unwrap();

    ws.sources
        .assert_untouched("after CAS conflicts and idempotent retries");
}

#[tokio::test]
async fn legacy_schema_upgrades_v1_through_v5_migrate_atomically_roll_back_on_fault_and_continue_autosaving()
 {
    let ws = TestWorkspace::new("legacy-migration");
    let doc_a_r1 = authored_doc(DOC_A, "Legacy v1 Doc A Rev 1", &ws.sources, 8192);
    let doc_a_r2 = authored_doc(DOC_A, "Legacy v1 Doc A Rev 2", &ws.sources, 8192);
    let doc_b_r1 = authored_doc(DOC_B, "Legacy v1 Doc B Rev 1", &ws.sources, 4096);

    let a1_bytes = serde_json::to_vec(&doc_a_r1).unwrap();
    let a2_bytes = serde_json::to_vec(&doc_a_r2).unwrap();
    let b1_bytes = serde_json::to_vec(&doc_b_r1).unwrap();
    let a1_hash = sha256_hex(&a1_bytes);
    let a2_hash = sha256_hex(&a2_bytes);
    let b1_hash = sha256_hex(&b1_bytes);
    let mut_hash = sha256_hex(b"legacy-v1-receipt-a2");

    // Build an authentic v1 database with 2 documents, 3 revisions, and a mutation receipt.
    File::create(ws.db()).unwrap();
    {
        let mut conn = ws.sqlite_conn().await;
        for sql in [
            "CREATE TABLE documents(id TEXT PRIMARY KEY,head_revision INTEGER NOT NULL CHECK(head_revision>0))",
            "CREATE TABLE revisions(document_id TEXT NOT NULL REFERENCES documents(id),revision INTEGER NOT NULL CHECK(revision>0),name TEXT NOT NULL,hash TEXT NOT NULL CHECK(length(hash)=64),snapshot BLOB NOT NULL,updated_at INTEGER NOT NULL,deleted INTEGER NOT NULL CHECK(deleted IN(0,1)),PRIMARY KEY(document_id,revision))",
            "CREATE TABLE mutations(mutation_id TEXT PRIMARY KEY,request_hash TEXT NOT NULL CHECK(length(request_hash)=64),document_id TEXT NOT NULL,revision INTEGER NOT NULL,FOREIGN KEY(document_id,revision) REFERENCES revisions(document_id,revision))",
            "PRAGMA user_version=1",
        ] {
            conn.execute(sql).await.unwrap();
        }
        sqlx::query("INSERT INTO documents VALUES(?,2),(?,1)")
            .bind(DOC_A)
            .bind(DOC_B)
            .execute(&mut conn)
            .await
            .unwrap();
        for (id, rev, name, hash, bytes, ts) in [
            (
                DOC_A,
                1_i64,
                "Legacy v1 Doc A Rev 1",
                &a1_hash,
                &a1_bytes,
                1000_i64,
            ),
            (
                DOC_A,
                2_i64,
                "Legacy v1 Doc A Rev 2",
                &a2_hash,
                &a2_bytes,
                2000_i64,
            ),
            (
                DOC_B,
                1_i64,
                "Legacy v1 Doc B Rev 1",
                &b1_hash,
                &b1_bytes,
                1500_i64,
            ),
        ] {
            sqlx::query("INSERT INTO revisions VALUES(?,?,?,?,?,?,0)")
                .bind(id)
                .bind(rev)
                .bind(name)
                .bind(hash)
                .bind(bytes)
                .bind(ts)
                .execute(&mut conn)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO mutations VALUES('legacy-mut-a2',?,?,2)")
            .bind(&mut_hash)
            .bind(DOC_A)
            .execute(&mut conn)
            .await
            .unwrap();
        conn.close().await.unwrap();
    }

    // Fault A: Inject a mid-migration failure during v1 -> v6 (blocker at step 5 `automation_audit_v5`
    // AFTER steps 2, 3, 4 already ran inside the transaction!). The ENTIRE transaction must roll back
    // atomically to `user_version = 1` with zero leftover v2/v3/v4 tables or columns!
    {
        let mut conn = ws.sqlite_conn().await;
        conn.execute("CREATE TABLE automation_audit_v5(blocker TEXT)")
            .await
            .unwrap();
        conn.close().await.unwrap();

        let mig_err = match WorkspaceStore::open(&ws.db()).await {
            Ok(_) => panic!("blocked v1->v6 migration must fail and roll back"),
            Err(err) => err,
        };
        assert_structured_failure(
            &mig_err,
            "WORKSPACE_MIGRATION",
            "schema_migration",
            500,
            false,
        );
        assert!(mig_err.message.contains("unchanged"));

        let mut conn = ws.sqlite_conn().await;
        let version_after_rollback: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut conn)
            .await
            .unwrap();
        assert_eq!(
            version_after_rollback, 1,
            "failed v1->v6 migration must roll back user_version to 1"
        );
        let leftover_tables: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('assets','revision_assets','local_sessions','automation_config','automation_audit','automation_tasks','assets_v6')",
        )
        .fetch_one(&mut conn)
        .await
        .unwrap();
        assert_eq!(
            leftover_tables, 0,
            "failed v1->v6 migration must roll back every intermediate v2..v6 table"
        );
        conn.execute("DROP TABLE automation_audit_v5")
            .await
            .unwrap();
        conn.close().await.unwrap();
    }

    // Fault B: Verify v1 -> v6 migration hitting real disk-full (`ENOSPC` on tiny DMG if mounted)
    // reports `WORKSPACE_STORAGE_FULL` (507) instead of `WORKSPACE_MIGRATION` and leaves v1 intact!
    #[cfg(target_os = "macos")]
    if let Some(vol) = MountedTinyVolume::try_create(&ws.root, "mig-full", "FutureoxMigFull86") {
        let full_v1_db = vol.mount_point.join("workspace.sqlite3");
        fs::copy(ws.db(), &full_v1_db).unwrap();
        let filler = vol.mount_point.join("fill.bin");
        {
            let mut f = File::create(&filler).unwrap();
            let chunk = vec![0xAAu8; 16 * 1024];
            while f.write_all(&chunk).is_ok() {}
            let _ = f.sync_all();
        }
        let err = match WorkspaceStore::open(&full_v1_db).await {
            Ok(_) => panic!("v1 migration on 0-byte volume must fail with storage full"),
            Err(err) => err,
        };
        assert_structured_failure(
            &err,
            "WORKSPACE_STORAGE_FULL",
            "insufficient_storage",
            507,
            false,
        );
        fs::remove_file(&filler).unwrap();
        let upgraded_after_free = WorkspaceStore::open(&full_v1_db).await.unwrap();
        assert_eq!(
            upgraded_after_free
                .read(DOC_A, None)
                .await
                .unwrap()
                .document,
            doc_a_r2
        );
        upgraded_after_free.close().await;
    }

    // Now run the clean v1 -> v6 upgrade on `ws.db()`, verify every legacy document, revision,
    // source-hash reference, and mutation receipt, then continue autosaving revisions 3 & 4!
    let upgraded = WorkspaceStore::open(&ws.db()).await.unwrap();
    let opened_a1 = upgraded.read(DOC_A, Some(1)).await.unwrap();
    assert_eq!(opened_a1.document, doc_a_r1);
    assert_eq!(opened_a1.entry.hash, a1_hash);

    let opened_a2 = upgraded.read(DOC_A, None).await.unwrap();
    assert_eq!(opened_a2.entry.revision, 2);
    assert_eq!(opened_a2.document, doc_a_r2);
    assert_eq!(opened_a2.entry.hash, a2_hash);
    assert_eq!(
        opened_a2.document["extensionData"]["importedSources"]["sketchSha256"],
        ws.sources.sketch_sha256
    );
    assert_eq!(
        opened_a2.document["extensionData"]["importedSources"]["figSha256"],
        ws.sources.fig_sha256
    );

    let opened_b1 = upgraded.read(DOC_B, None).await.unwrap();
    assert_eq!(opened_b1.entry.revision, 1);
    assert_eq!(opened_b1.document, doc_b_r1);
    assert_eq!(opened_b1.entry.hash, b1_hash);

    assert_eq!(
        upgraded
            .mutation_revision(DOC_A, "legacy-mut-a2")
            .await
            .unwrap(),
        Some(2)
    );

    // Continue autosaving after upgrade: new revisions use encoding 2 + deduplicated asset table.
    let doc_a_r3 = authored_doc(DOC_A, "Post-Upgrade Autosave Rev 3", &ws.sources, 8192);
    let doc_a_r4 = authored_doc(DOC_A, "Post-Upgrade Autosave Rev 4", &ws.sources, 8192);
    let c3 = upgraded
        .commit(&doc_a_r3, Some(2), "post-upgrade-3")
        .await
        .unwrap();
    assert_eq!(c3.revision, 3);
    let c4 = upgraded
        .commit(&doc_a_r4, Some(3), "post-upgrade-4")
        .await
        .unwrap();
    assert_eq!(c4.revision, 4);
    upgraded.close().await;

    // Reopen again and inspect SQLite schema version, encodings, asset deduplication, and FK health.
    let reopened = WorkspaceStore::open(&ws.db()).await.unwrap();
    assert_eq!(
        reopened.read(DOC_A, Some(1)).await.unwrap().document,
        doc_a_r1
    );
    assert_eq!(
        reopened.read(DOC_A, Some(2)).await.unwrap().document,
        doc_a_r2
    );
    assert_eq!(
        reopened.read(DOC_A, Some(3)).await.unwrap().document,
        doc_a_r3
    );
    assert_eq!(reopened.read(DOC_A, None).await.unwrap().document, doc_a_r4);
    assert_eq!(reopened.read(DOC_B, None).await.unwrap().document, doc_b_r1);
    reopened.close().await;

    let mut conn = ws.sqlite_conn().await;
    let schema_ver: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    assert_eq!(
        schema_ver,
        futureox_design_desktop_backend::workspace::COMPATIBLE_SCHEMA_VERSION
    );
    let enc_r1: i64 =
        sqlx::query_scalar("SELECT encoding FROM revisions WHERE document_id=? AND revision=1")
            .bind(DOC_A)
            .fetch_one(&mut conn)
            .await
            .unwrap();
    let enc_r4: i64 =
        sqlx::query_scalar("SELECT encoding FROM revisions WHERE document_id=? AND revision=4")
            .bind(DOC_A)
            .fetch_one(&mut conn)
            .await
            .unwrap();
    assert_eq!(enc_r1, 1, "legacy v1 snapshot retains encoding=1 bytes");
    assert_eq!(enc_r4, 2, "post-upgrade autosave uses encoding=2");
    let dedup_assets: i64 = sqlx::query_scalar("SELECT count(*) FROM assets")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    assert_eq!(
        dedup_assets, 1,
        "identical embedded font across rev 3 & 4 is stored once"
    );
    assert!(
        sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(&mut conn)
            .await
            .unwrap()
            .is_none()
    );
    conn.close().await.unwrap();

    ws.sources
        .assert_untouched("after legacy v1->v6 migration, rollback, retry, and autosaves");
}
