//! Interpretation of foreign design formats. Document conversion is enabled
//! in normal desktop, WASM and test builds. The standalone frame renderer
//! still needs source metadata to reproduce authored layout and appearance.
mod metadata;
pub(crate) use metadata::*;
#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
#[path = "interop/sketch_text_markup.rs"]
pub(crate) mod sketch_text_markup;

#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
mod convert;
#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
pub use convert::*;

/// Encode image bytes for FIG import and procedural noise fills.
pub fn image_data_uri_public(bytes: &[u8]) -> String {
    image_data_uri(bytes)
}
