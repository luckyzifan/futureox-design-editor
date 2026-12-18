//! Consolidated `futureox-design-desktop-backend` integration suite.
//! `workspace` and `autosave_failure_recovery` stay standalone for CI/acceptance
//! entry points; the remaining integration suites link once here.

#[path = "automation.rs"]
mod automation;

#[path = "autosave_crash_and_failure_recovery.rs"]
mod autosave_crash_and_failure_recovery;

#[path = "catalog.rs"]
mod catalog;

#[path = "desktop_files.rs"]
mod desktop_files;

#[path = "runtime_lifecycle.rs"]
mod runtime_lifecycle;

#[path = "workspace_assets.rs"]
mod workspace_assets;

#[path = "workspace_open_bench.rs"]
mod workspace_open_bench;
