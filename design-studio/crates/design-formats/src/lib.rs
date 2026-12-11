//! File codecs shared by native and WebAssembly builds. Scene conversion lives
//! in the kernel. Sketch admission uses the same host-owned runtime budget.
#![forbid(unsafe_code)]

#[cfg(feature = "sketch-legacy-plist")]
use futureox_design_color::color;
use futureox_design_runtime::capacity;

#[cfg(feature = "fig")]
pub mod fig;
#[cfg(feature = "pdf-interop")]
pub mod pdf;
pub mod sketch;
