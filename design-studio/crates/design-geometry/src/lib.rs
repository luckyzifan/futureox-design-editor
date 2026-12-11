#![forbid(unsafe_code)]

pub use futureox_design_foundation::{
    error_codes, figma_sampling, math, memory, render_cancellation,
};
pub use math::{Point, Rect, Transform};

pub mod analytic;
pub mod boolean;
#[cfg(test)]
mod boolean_properties;
pub mod bounds;
pub mod capture_plan;
pub mod figma_rotation;
pub mod figma_snap;
pub mod handles;
pub mod image_adjust;
pub mod layout_grid;
pub mod path;
pub mod pattern_fill;
pub mod raster_surface;
pub mod rotation_preview;
pub mod rounded;
pub mod ruler_units;
pub mod sampling;
pub mod shortcuts;
pub mod sketch_data;
pub mod smart_guides;
pub mod software_raster;
pub mod texture_capture_plan;
pub mod tile_stack;
pub mod zoom_in_preview;
pub mod zoom_refine_schedule;

pub use path::Path;
