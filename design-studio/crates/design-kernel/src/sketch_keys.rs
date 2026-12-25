//! Stable keys shared by the Sketch importer, edit receipts and render paths.
pub(crate) const SOURCE_TRANSFORM: &str = "sketchSourceTransform";
pub(crate) const SOURCE_GRADIENTS: &str = "sketchSourceGradients";
pub(crate) const SOURCE_BLUR: &str = "sketchSourceBlur";
pub(crate) const DOCUMENT_COLOR_SPACE: &str = "sketchDocumentColorSpace";
pub(crate) const SOURCE_STROKE_GRADIENTS: &str = "sketchSourceStrokeGradients";
pub(crate) const POINT_CORNER_RADII: &str = "sketchPointCornerRadii";
pub(crate) const MALFORMED_OVERRIDES: &str = "sketchMalformedOverrides";

pub(crate) const PROTOTYPE_VIEWPORT: &str = concat!("sketch", "PrototypeViewport");
pub(crate) const OVERLAY: &str = concat!("sketch", "Overlay");
pub(crate) const FLOW_OVERLAY: &str = concat!("sketchFlow", "Overlay");
pub(crate) const FLOW_OVERLAY_OVERRIDES: &str = concat!("sketchFlow", "OverlayOverrides");
pub(crate) const FLOW_UNTRANSLATED: &str = concat!("sketchFlow", "Untranslated");
pub(crate) const FLOW_MODELED: &str = concat!("sketchFlow", "Modeled");
pub(crate) const TEXT_KERNING: &str = concat!("sketch", "TextKerning.explicit");
pub(crate) const OPEN_PATH: &str = concat!("sketch", "OpenPath");
pub(crate) const SOURCE_ZERO_EXTENT: &str = concat!("sketch", "SourceZeroExtent");
pub(crate) const SOURCE_ROUNDED_PATH: &str = concat!("sketch", "SourceRoundedPath");
pub(crate) const SOURCE_FONTS: &str = concat!("sketch", "SourceFonts");
pub(crate) const TEXT_VERTICAL_ALIGNMENT: &str = concat!("sketch", "TextVerticalAlignment");
pub(crate) const TEXT_TRANSFORM: &str = concat!("sketch", "TextTransform");
pub(crate) const TEXT_ALLOWS_TIGHTENING: &str = concat!("sketch", "TextAllowsTightening");
pub(crate) const UNDERLINE_STYLES: &str = concat!("sketch", "UnderlineStyles");
pub(crate) const PARAGRAPH_LINE_SPACING: &str = concat!("sketch", "ParagraphLineSpacing");
pub(crate) const GHENT_INSTANCE_FILL: &str = concat!("sketch", "GhentInstanceFill");
pub(crate) const STALE_OVERRIDES: &str = concat!("sketch", "StaleOverrides");
pub(crate) const TEXT_PATH_SOURCE: &str = concat!("sketch", "TextPathSource");
