//! Consolidated shader, ledger, and non-script-addressed GPU integration suite.
//! Hardware precision targets addressed by `check-precision.py` stay standalone.

#[path = "cross_backend_shaders.rs"]
mod cross_backend_shaders;

#[path = "gpu_ledger.rs"]
mod gpu_ledger;

#[path = "sketch_icons_891_metal.rs"]
mod sketch_icons_891_metal;

#[path = "sketch_interpolation.rs"]
mod sketch_interpolation;

#[path = "sketch_shadow_and_progressive_metal.rs"]
mod sketch_shadow_and_progressive_metal;

#[path = "slide_blur_shader.rs"]
mod slide_blur_shader;

#[path = "vector_shader_parse.rs"]
mod vector_shader_parse;

#[path = "wave2_shader_contracts.rs"]
mod wave2_shader_contracts;
