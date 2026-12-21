#![forbid(unsafe_code)]
//! Pure document-level data models, authored text/review/audio/extension types,
//! bounded read caches, and format-neutral raster container admission.

pub mod animation_audio;
pub mod code_highlight;
pub mod fd_extensions;
pub mod image_rows;
pub mod raster_import;
pub mod read_cache;
pub mod reviews;
pub mod scene_hot_soa;
#[cfg(not(target_arch = "wasm32"))]
pub mod source_bitmap_pixels;
pub mod text_case;
pub mod text_types;
pub mod texture_capture;
