use futureox_design_desktop_backend::{Backend, catalog::Catalog, workspace::WorkspaceStore};
use futureox_design_kernel::native_accel::{
    digest32_to_hex, sha256_hw::legacy_x86_digest_for_migration,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn connection(path: &Path) -> SqliteConnection {
    SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(path))
        .await
        .unwrap()
}

fn legacy(bytes: &[u8]) -> String {
    digest32_to_hex(&legacy_x86_digest_for_migration(bytes))
}

#[tokio::test]
async fn old_x86_metadata_reopens_without_discarding_validation() {
    let root = std::env::temp_dir().join(format!("futureox-old-x86-sha-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let f = Fixture(root.canonicalize().unwrap());
    let recover = f.0.join("recover");
    let database = f.0.join("workspace.sqlite3");
    let backend = Backend::new(&recover).unwrap();
    let workspace = WorkspaceStore::open(&database).await.unwrap();
    let id = "10000000-0000-4000-8000-000000000001";
    let doc = json!({
        "schemaVersion": 6, "id": id, "name": "Synthetic legacy x86 design",
        "pages": [{"id": "10000000-0000-4000-8000-000000000002", "name": "Page", "children": [], "background": "#ffffff"}],
        "nodes": {}
    });
    let native = f.0.join("document.fd");
    backend.save(&native, &doc, None).unwrap();
    let opened = backend.open(&native).unwrap();
    let canonical = digest32_to_hex(&Sha256::digest(fs::read(&native).unwrap()).into());
    assert_eq!(opened.hash, canonical);
    assert_eq!(
        backend.stat(&native).unwrap().hash.as_deref(),
        Some(canonical.as_str())
    );
    backend.save(&native, &doc, Some(&opened.hash)).unwrap();

    backend.recovery_write("legacy", &doc, None, None).unwrap();
    let recovery_file = recover.join("legacy.recovery.json");
    let mut recovery: Value = serde_json::from_slice(&fs::read(&recovery_file).unwrap()).unwrap();
    let old_recovery_hash = legacy(&serde_json::to_vec(&doc).unwrap());
    assert_ne!(recovery["hash"], old_recovery_hash);
    recovery["hash"] = json!(old_recovery_hash);
    fs::write(&recovery_file, serde_json::to_vec(&recovery).unwrap()).unwrap();
    assert_eq!(backend.recovery_read("legacy").unwrap().document, doc);
    let updated = backend.recovery_write("legacy", &doc, None, None).unwrap();
    assert_eq!(updated.sequence, 2);
    assert_ne!(updated.hash, old_recovery_hash);
    let malformed_path = recover.join("bad.recovery.json");
    recovery["recoveryId"] = json!("bad");
    recovery["hash"] = json!("0".repeat(64));
    let malformed = serde_json::to_vec(&recovery).unwrap();
    fs::write(&malformed_path, &malformed).unwrap();
    assert_eq!(
        backend.recovery_read("bad").unwrap_err().code,
        "INVALID_RECOVERY"
    );
    assert_eq!(fs::read(&malformed_path).unwrap(), malformed);

    let initial = workspace.commit(&doc, None, "legacy_commit").await.unwrap();
    workspace.close().await;
    let mut conn = connection(&database).await;
    let preimage = serde_json::to_vec(&json!(["commit", null, initial.hash])).unwrap();
    sqlx::query("UPDATE mutations SET request_hash=? WHERE mutation_id=?")
        .bind(legacy(&preimage))
        .bind("legacy_commit")
        .execute(&mut conn)
        .await
        .unwrap();
    conn.close().await.unwrap();
    let reserve = f.0.join(".workspace.sqlite3.reopen-space-v1");
    let mut bytes = fs::read(&reserve).unwrap();
    let old_marker = format!(
        "Futureox SQLite workspace reopen reserve v1\n{}\n",
        legacy(database.as_os_str().as_encoded_bytes())
    );
    let offset = bytes.len() - old_marker.len();
    bytes[offset..].copy_from_slice(old_marker.as_bytes());
    fs::write(&reserve, bytes).unwrap();

    let reopened = WorkspaceStore::open(&database).await.unwrap();
    assert_eq!(reopened.read(id, None).await.unwrap().document, doc);
    let replay = reopened.commit(&doc, None, "legacy_commit").await.unwrap();
    assert_eq!(replay.revision, 1);
    let mut edited = doc.clone();
    edited["name"] = json!("New edit");
    assert_eq!(
        reopened
            .commit(&edited, None, "legacy_commit")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_MUTATION_CONFLICT"
    );
    assert_eq!(
        reopened
            .commit(&edited, Some(1), "new_commit")
            .await
            .unwrap()
            .revision,
        2
    );
    reopened.close().await;
    let mut wrong_reserve = fs::read(&reserve).unwrap();
    *wrong_reserve.last_mut().unwrap() ^= 1;
    fs::write(&reserve, &wrong_reserve).unwrap();
    let unverified = WorkspaceStore::open(&database).await.unwrap();
    assert_eq!(unverified.read(id, None).await.unwrap().entry.revision, 2);
    assert_eq!(
        unverified
            .commit(&edited, Some(2), "must_not_publish")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_STORAGE_FULL"
    );
    assert_eq!(fs::read(&reserve).unwrap(), wrong_reserve);
    unverified.close().await;

    let catalog_path = f.0.join("catalog.sqlite3");
    let directory = f.0.join("designs");
    fs::create_dir(&directory).unwrap();
    fs::copy(&native, directory.join("art.fd")).unwrap();
    let catalog = Catalog::open(&catalog_path).await.unwrap();
    let old_id = legacy(directory.to_str().unwrap().as_bytes());
    let project_id = format!("project-{old_id}");
    let directory_id = format!("directory-{old_id}");
    let file_id = legacy(format!("{directory_id}/art.fd").as_bytes());
    let mut conn = connection(&catalog_path).await;
    sqlx::query("INSERT INTO projects VALUES(?, 'Legacy', 0)")
        .bind(&project_id)
        .execute(&mut conn)
        .await
        .unwrap();
    sqlx::query("INSERT INTO directories VALUES(?,?,?,0)")
        .bind(&directory_id)
        .bind(&project_id)
        .bind(directory.to_str().unwrap())
        .execute(&mut conn)
        .await
        .unwrap();
    sqlx::query("INSERT INTO files VALUES(?, ?, 'art.fd', 0, 0, 0, 17)")
        .bind(&file_id)
        .bind(&directory_id)
        .execute(&mut conn)
        .await
        .unwrap();
    conn.close().await.unwrap();
    let registered = catalog
        .register(&directory, Some("Regranted"))
        .await
        .unwrap();
    assert_eq!(registered["project"]["id"], project_id);
    assert_eq!(registered["directory"]["id"], directory_id);
    let scanned = catalog
        .scan(&directory_id, &directory, &AtomicBool::new(false))
        .await
        .unwrap();
    assert_eq!(scanned["files"][0]["id"], file_id);
    assert_eq!(scanned["files"][0]["lastOpenedAt"], 17);
    catalog.close().await;
}
