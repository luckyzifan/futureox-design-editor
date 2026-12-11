//! The `backend` role entry point of the native multi-call binary: offline
//! file/recovery sidecar over stdin/stdout. The executable shell (`main.rs`)
//! owns the allocator and role dispatch; this module keeps the bounded tokio
//! runtime and argument contract the Electron main process relies on.
use crate::{
    Backend, catalog::Catalog, plugin_storage::PluginStorage, runtime, workspace::WorkspaceStore,
};
use std::{ffi::OsString, path::PathBuf, sync::Arc, time::Duration};

async fn run(
    args: impl Iterator<Item = OsString>,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut args = args;
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--recovery-dir")) {
        return Err("Usage: futureox-design-desktop-backend --recovery-dir <absolute app-owned directory> [--catalog-db <absolute app-owned file>] [--workspace-db <absolute app-owned file>] [--plugin-storage-db <absolute app-owned file>]".into());
    }
    let directory = args
        .next()
        .map(PathBuf::from)
        .ok_or("Missing recovery directory")?;
    let mut catalog_path = None;
    let mut workspace_path = None;
    let mut plugin_storage_path = None;
    while let Some(flag) = args.next() {
        let target = if flag == "--catalog-db" && catalog_path.is_none() {
            &mut catalog_path
        } else if flag == "--workspace-db" && workspace_path.is_none() {
            &mut workspace_path
        } else if flag == "--plugin-storage-db" && plugin_storage_path.is_none() {
            &mut plugin_storage_path
        } else {
            return Err("Unexpected or repeated argument".into());
        };
        *target = Some(
            args.next()
                .map(PathBuf::from)
                .ok_or("Missing database path")?,
        );
    }
    let catalog_path = catalog_path.unwrap_or(
        directory
            .parent()
            .ok_or("Recovery directory has no parent")?
            .join("catalog-v1.sqlite3"),
    );
    if workspace_path
        .as_ref()
        .is_some_and(|path| path == &catalog_path)
    {
        return Err("Workspace and catalog must use different files".into());
    }
    if plugin_storage_path.as_ref().is_some_and(|path| path == &catalog_path || Some(path) == workspace_path.as_ref()) {
        return Err("Plugin storage requires its own database file".into());
    }
    // Startup filesystem work is bounded too; no async worker blocks on fsync.
    let backend = tokio::task::spawn_blocking(move || Backend::new(&directory)).await??;
    // The workspace owns the recovery reserve. Let it recover SQLite before
    // opening the separate catalog on the same volume. sqlx dispatches SQLite
    // connection setup onto its dedicated worker thread without nested block_on.
    let backend = if let Some(path) = workspace_path {
        match WorkspaceStore::open(&path).await {
            Ok(workspace) => backend.with_workspace(workspace),
            Err(error) => backend.with_workspace_unavailable(error.code),
        }
    } else {
        backend
    };
    let backend = match Catalog::open(&catalog_path).await {
        Ok(catalog) => backend.with_catalog(catalog),
        Err(error) => backend.with_catalog_unavailable(error.code),
    };
    let backend = if let Some(path) = plugin_storage_path {
        match PluginStorage::open(&path).await {
            Ok(store) => backend.with_plugin_storage(store),
            Err(error) => {
                eprintln!("Plugin storage initialization: {}", error.code);
                backend
            }
        }
    } else { backend };
    let backend = Arc::new(backend);
    let result = runtime::serve(backend.clone(), tokio::io::stdin(), tokio::io::stdout()).await;
    backend.close_stores().await;
    result?;
    Ok(())
}

/// Backend role entry. `args` is the remaining argv (no argv[0]) after the
/// multi-call role flag has been consumed.
pub fn main_with_args(
    args: impl Iterator<Item = OsString>,
) -> Result<(), Box<dyn std::error::Error>> {
    // Two bounded business lanes plus stdio/parser progress; an OS stdin read
    // must not consume the final slot needed to publish a completed save.
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(4)
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(error) => {
            eprintln!("Desktop backend runtime init failed: {error}");
            std::process::exit(1);
        }
    };
    let result = runtime.block_on(run(args));
    // Tokio's stdin helper cannot cancel an OS read. All mutation workers have
    // already joined in serve; don't hang shutdown on that read after pipe loss.
    runtime.shutdown_timeout(Duration::from_secs(1));
    result
}
