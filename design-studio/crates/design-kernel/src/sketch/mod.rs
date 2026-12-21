//! Sketch source documents share one codec with the scene importer.
pub use futureox_design_formats::sketch::{
    Applied, CAPABILITIES, CommandEnvelope, CurveContour, CurvePoint, DOCUMENT_SCHEMA, Document,
    Error, Frame, HistoryStatus, KERNEL_ID, Layer, LayerKind, MAX_HISTORY_BYTES,
    MAX_HISTORY_ENTRIES, max_history_bytes, max_history_entries, NativePage, Owner, PathSink, PinConstraints, Point, Result, Session, Size,
    SketchCommand, TextOverrideTarget, TextOverrideValue,
};
pub(crate) use futureox_design_formats::sketch::{pin_axis, pin_flexible_edge, resize_legacy_axis};
pub mod geometry;

#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
pub(crate) use futureox_design_formats::sketch::{
    archive, archived_text, implicit_white_artboard_background, legacy_sqlite, path_field,
    uses_legacy_transparent_artboards,
};
#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
pub mod preview;
#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
pub(crate) mod rulers;
