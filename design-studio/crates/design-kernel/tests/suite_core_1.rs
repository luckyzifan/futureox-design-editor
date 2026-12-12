//! Consolidated `core_1` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "abeezee_pinned_lines.rs"]
mod abeezee_pinned_lines;

#[path = "animation_bake.rs"]
mod animation_bake;

#[path = "area_index.rs"]
mod area_index;

#[path = "authoring_shapes.rs"]
mod authoring_shapes;

#[path = "blur_edit_pose.rs"]
mod blur_edit_pose;

#[path = "bounded_sampling.rs"]
mod bounded_sampling;

#[path = "canvas_chrome.rs"]
mod canvas_chrome;

#[path = "capture_crop.rs"]
mod capture_crop;

#[path = "capture_plan.rs"]
mod capture_plan;

#[path = "certified_filter.rs"]
mod certified_filter;

#[path = "clipped_board_fractional_phase.rs"]
mod clipped_board_fractional_phase;

#[path = "clipped_board_translation.rs"]
mod clipped_board_translation;

#[path = "coherence.rs"]
mod coherence;

#[path = "composed_inverse.rs"]
mod composed_inverse;

#[path = "compositing_ledger.rs"]
mod compositing_ledger;

#[path = "compositing_memory.rs"]
mod compositing_memory;

#[path = "curve_boolean_regression.rs"]
mod curve_boolean_regression;

#[path = "dash_offset.rs"]
mod dash_offset;

#[path = "document_admission.rs"]
mod document_admission;

#[path = "editing_latency.rs"]
mod editing_latency;

#[path = "far_gradient_axes.rs"]
mod far_gradient_axes;

#[path = "fixed_viewport.rs"]
mod fixed_viewport;

#[path = "glass_capture.rs"]
mod glass_capture;

#[path = "glass_software_profile_gap.rs"]
mod glass_software_profile_gap;

#[path = "gradient_grid.rs"]
mod gradient_grid;

#[path = "gradient_stop_capacity.rs"]
mod gradient_stop_capacity;

#[path = "grid_fig_export_prototype.rs"]
mod grid_fig_export_prototype;

#[path = "high_zoom_visible_shadow.rs"]
mod high_zoom_visible_shadow;
