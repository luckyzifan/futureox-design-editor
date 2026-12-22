//! Stable keys shared by the Sketch importer, edit receipts and render paths.
pub(crate) const SOURCE_TRANSFORM: &str = "sketchSourceTransform";
pub(crate) const SOURCE_GRADIENTS: &str = "sketchSourceGradients";
pub(crate) const SOURCE_BLUR: &str = "sketchSourceBlur";
pub(crate) const DOCUMENT_COLOR_SPACE: &str = "sketchDocumentColorSpace";
/// A Sketch container authored with the default Normal blend that composites
/// pass-through locally. The exporter writes Normal without a lossy note.
pub(crate) const NATIVE_PASS_THROUGH: &str = "sketchNativePassThrough";
pub(crate) const SOURCE_STROKE_GRADIENTS: &str = "sketchSourceStrokeGradients";
pub(crate) const POINT_CORNER_RADII: &str = "sketchPointCornerRadii";
pub(crate) const MALFORMED_OVERRIDES: &str = "sketchMalformedOverrides";
