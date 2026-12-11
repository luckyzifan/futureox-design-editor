#![forbid(unsafe_code)]
//! Device-independent GPU packet primitives: the exact FGSC binary wire codec
//! and the shared WGSL shader catalog. Geometry stays binary64 on the CPU and
//! f32 words on the GPU; the packet carries no CPU-rendered pixels.
//!
//! This crate is a leaf: it owns no document model and no renderer state, so
//! shader/wire edits never recompile the kernel core.

pub mod frame_wire;
pub mod shaders;
