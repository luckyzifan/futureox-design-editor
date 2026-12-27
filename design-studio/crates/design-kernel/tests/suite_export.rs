//! Consolidated `export` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "export_regions.rs"]
mod export_regions;

#[path = "gif_tiff_import.rs"]
mod gif_tiff_import;

#[path = "pdf_import.rs"]
mod pdf_import;

#[path = "wave_1217_export_err.rs"]
mod wave_1217_export_err;

#[path = "wave_1218_export_refusal.rs"]
mod wave_1218_export_refusal;

#[path = "fig_missing_override_export.rs"]
mod fig_missing_override_export;

#[path = "issue_6040_sketch_fill.rs"]
mod issue_6040_sketch_fill;

#[path = "issues_7938_8005_7671_7665_7734_interop.rs"]
mod issues_7938_8005_7671_7665_7734_interop;
