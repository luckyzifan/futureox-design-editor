//! Consolidated `domains_2` integration suite. Links 12 stateless domain test
//! modules into a single executable to cut Cargo/Clippy link overhead.

#[path = "image_metadata.rs"]
mod image_metadata;

#[path = "kernel.rs"]
mod kernel;

#[path = "layout.rs"]
mod layout;

#[path = "material.rs"]
mod material;

#[path = "optics.rs"]
mod optics;

#[path = "passthrough.rs"]
mod passthrough;

#[path = "pixels.rs"]
mod pixels;

#[path = "rational_filter.rs"]
mod rational_filter;

#[path = "sampling.rs"]
mod sampling;

#[path = "sketch_library_gain_measure.rs"]
mod sketch_library_gain_measure;

#[path = "text.rs"]
mod text;

#[path = "wave_b3_regressions.rs"]
mod wave_b3_regressions;
