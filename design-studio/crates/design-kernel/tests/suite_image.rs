//! Consolidated `image` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "color_controls.rs"]
mod color_controls;

#[path = "image_adjust.rs"]
mod image_adjust;

#[path = "image_admission_motion.rs"]
mod image_admission_motion;

#[path = "image_cache.rs"]
mod image_cache;

#[path = "image_grid.rs"]
mod image_grid;

#[path = "image_half_scale_area.rs"]
mod image_half_scale_area;

#[path = "image_linear_axes.rs"]
mod image_linear_axes;

#[path = "image_mip_chain.rs"]
mod image_mip_chain;

#[path = "texture_capture.rs"]
mod texture_capture;

#[path = "texture_capture_plan.rs"]
mod texture_capture_plan;

#[path = "texture_clip_numeric.rs"]
mod texture_clip_numeric;

#[path = "texture_grid.rs"]
mod texture_grid;

#[path = "texture_integer_bounds.rs"]
mod texture_integer_bounds;

#[path = "texture_noise_numeric.rs"]
mod texture_noise_numeric;

#[path = "texture_renderer.rs"]
mod texture_renderer;

#[path = "texture_replay.rs"]
mod texture_replay;

#[path = "image_rows_interop.rs"]
mod image_rows_interop;
