//! Backend role shared by the default and multi-call executables.

use crate::{
    Backend, catalog::Catalog, plugin_storage::PluginStorage, runtime, workspace::WorkspaceStore,
};
use std::{ffi::OsString, path::PathBuf, sync::Arc, time::Duration};

pub const USAGE: &str = "Usage: futureox-design-desktop-backend --recovery-dir <absolute app-owned directory> [--catalog-db <absolute app-owned file>] [--workspace-db <absolute app-owned file>] [--plugin-storage-db <absolute app-owned file>]";

/// Static startup failures stay separate from runtime errors so the executable
/// shell can report content-free usage guidance without enabling diagnostics.
#[derive(Debug)]
pub enum LaunchError {
    Usage(&'static str),
    Failed(Box<dyn std::error::Error>),
}

impl std::fmt::Display for LaunchError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Usage(message) => formatter.write_str(message),
            Self::Failed(error) => write!(formatter, "{error}"),
        }
    }
}

impl std::error::Error for LaunchError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Usage(_) => None,
            Self::Failed(error) => Some(error.as_ref()),
        }
    }
}

async fn run(mut args: impl Iterator<Item = OsString>) -> Result<(), LaunchError> {
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--recovery-dir")) {
        return Err(LaunchError::Usage(USAGE));
    }
    let directory = args
        .next()
        .map(PathBuf::from)
        .ok_or(LaunchError::Usage("Missing recovery directory"))?;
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
            return Err(LaunchError::Usage("Unexpected or repeated argument"));
        };
        *target = Some(
            args.next()
                .map(PathBuf::from)
                .ok_or(LaunchError::Usage("Missing database path"))?,
        );
    }
    let catalog_path = catalog_path.unwrap_or(
        directory
            .parent()
            .ok_or(LaunchError::Usage("Recovery directory has no parent"))?
            .join("catalog-v1.sqlite3"),
    );
    if workspace_path
        .as_ref()
        .is_some_and(|path| path == &catalog_path)
    {
        return Err(LaunchError::Usage(
            "Workspace and catalog must use different files",
        ));
    }
    if plugin_storage_path
        .as_ref()
        .is_some_and(|path| path == &catalog_path || Some(path) == workspace_path.as_ref())
    {
        return Err(LaunchError::Usage(
            "Plugin storage requires its own database file",
        ));
    }
    // Startup filesystem work is bounded too; no async worker blocks on fsync.
    let backend = tokio::task::spawn_blocking(move || Backend::new(&directory))
        .await
        .map_err(|error| LaunchError::Failed(Box::new(error)))?
        .map_err(|error| LaunchError::Failed(Box::new(error)))?;
    // The workspace owns the recovery reserve. Let it recover SQLite before
    // opening the separate catalog on the same volume. sqlx dispatches SQLite
    // connection setup onto its dedicated worker thread without nested block_on.
    let backend = if let Some(path) = workspace_path {
        let upgrade = std::env::var_os("CORE_WORKSPACE_UPGRADE_BLOCKS").as_deref()
            == Some(std::ffi::OsStr::new("1"));
        match WorkspaceStore::open_storage(&path, upgrade).await {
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
    } else {
        backend
    };
    let backend = Arc::new(backend);
    let result = runtime::serve(backend.clone(), tokio::io::stdin(), tokio::io::stdout()).await;
    backend.close_stores().await;
    result.map_err(|error| LaunchError::Failed(Box::new(error)))?;
    Ok(())
}
pub fn main_with_args(
    args: impl Iterator<Item = OsString>,
) -> Result<(), Box<dyn std::error::Error>> {
    // Two bounded business lanes plus stdio/parser progress; an OS stdin read
    // must not consume the final slot needed to publish a completed save.
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(4)
        .enable_all()
        .build()
        .map_err(|error| LaunchError::Failed(Box::new(error)))?;
    let result = runtime.block_on(run(args));
    // Tokio's stdin helper cannot cancel an OS read. All mutation workers have
    // already joined in serve; don't hang shutdown on that read after pipe loss.
    runtime.shutdown_timeout(Duration::from_secs(1));
    result.map_err(Into::into)
}
