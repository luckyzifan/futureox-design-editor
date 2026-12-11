//! Consolidated `core_3` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "root_artboard_transform_settle.rs"]
mod root_artboard_transform_settle;

#[path = "sample_edges.rs"]
mod sample_edges;

#[path = "sampling_invariance.rs"]
mod sampling_invariance;

#[path = "scale_space_blur_budget.rs"]
mod scale_space_blur_budget;

#[path = "shadow_cast_bits.rs"]
mod shadow_cast_bits;

#[path = "shadow_span_core.rs"]
mod shadow_span_core;

#[path = "shared_image_payload.rs"]
mod shared_image_payload;

#[path = "shared_prepare_tiles.rs"]
mod shared_prepare_tiles;

#[path = "smooth_corner_coverage.rs"]
mod smooth_corner_coverage;

#[path = "smooth_corners.rs"]
mod smooth_corners;

#[path = "software_raster.rs"]
mod software_raster;

#[path = "software_raster_trigonometry.rs"]
mod software_raster_trigonometry;

#[path = "spatial_blur.rs"]
mod spatial_blur;

#[path = "stroke_markers.rs"]
mod stroke_markers;

#[path = "stroke_normalization.rs"]
mod stroke_normalization;

#[path = "stroke_profile.rs"]
mod stroke_profile;

#[path = "tiled_renderer.rs"]
mod tiled_renderer;

#[path = "vector_brush.rs"]
mod vector_brush;

#[path = "vector_geometry.rs"]
mod vector_geometry;

#[path = "visibility_resolve.rs"]
mod visibility_resolve;

#[path = "windows_format_media_2031_2040.rs"]
mod windows_format_media_2031_2040;

#[path = "worker_pool.rs"]
mod worker_pool;

#[path = "zoom_blur.rs"]
mod zoom_blur;

#[path = "zoom_coverage_hold.rs"]
mod zoom_coverage_hold;

#[path = "zoom_in_preview.rs"]
mod zoom_in_preview;

#[path = "zoom_pan_precision.rs"]
mod zoom_pan_precision;

#[path = "zoom_precision.rs"]
mod zoom_precision;
