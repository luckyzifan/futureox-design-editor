//! Consolidated `gpu` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "gpu_analytic_blur_regions.rs"]
mod gpu_analytic_blur_regions;

#[path = "gpu_interaction.rs"]
mod gpu_interaction;

#[path = "gpu_interaction_program_budget.rs"]
mod gpu_interaction_program_budget;

#[path = "gpu_painter_capture_reads.rs"]
mod gpu_painter_capture_reads;

#[path = "gpu_painter_support_regions.rs"]
mod gpu_painter_support_regions;

#[path = "gpu_pointwise_regions.rs"]
mod gpu_pointwise_regions;

#[path = "gpu_regional_backdrop.rs"]
mod gpu_regional_backdrop;

#[path = "gpu_suffix_regions.rs"]
mod gpu_suffix_regions;

#[path = "gpu_tile_culling.rs"]
mod gpu_tile_culling;
