//! Stable keys shared by the Sketch importer, edit receipts and render paths.
pub(crate) const SOURCE_TRANSFORM: &str = "sketchSourceTransform";
pub(crate) const SOURCE_GRADIENTS: &str = "sketchSourceGradients";
pub(crate) const SOURCE_BLUR: &str = "sketchSourceBlur";
pub(crate) const DOCUMENT_COLOR_SPACE: &str = "sketchDocumentColorSpace";
pub(crate) const SOURCE_STROKE_GRADIENTS: &str = "sketchSourceStrokeGradients";
pub(crate) const POINT_CORNER_RADII: &str = "sketchPointCornerRadii";
pub(crate) const MALFORMED_OVERRIDES: &str = "sketchMalformedOverrides";

pub(crate) const PROTOTYPE_VIEWPORT: &str = concat!("sketch", "PrototypeViewport");
pub(crate) const FLOW_UNTRANSLATED: &str = concat!("sketchFlow", "Untranslated");
pub(crate) const FLOW_MODELED: &str = concat!("sketchFlow", "Modeled");
pub(crate) const TEXT_KERNING: &str = concat!("sketch", "TextKerning.explicit");
pub(crate) const GHENT_INSTANCE_FILL: &str = concat!("sketch", "GhentInstanceFill");
pub(crate) const STALE_OVERRIDES: &str = concat!("sketch", "StaleOverrides");
