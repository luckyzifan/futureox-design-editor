//! Structured Sketch export refusals, options and document-level fidelity
//! diagnostics. Kept out of `sketch_export.rs` so that the encoder remains
//! within the repository line budget and every refusal carries a stable code
//! the renderer can localize without exposing Rust wording or raw layer ids.
use crate::scene::Document;
use serde_json::{Value, json};

/// Options the host may supply for a Sketch compatibility export.
#[derive(Clone, Debug)]
pub struct SketchExportOptions {
    /// Square raster dimension for baked mesh-gradient fills. Clamped by the
    /// mesh rasterizer to 8..=2048. Defaults to 512 instead of the historical
    /// silently blurry 192 px bake (#4823).
    pub mesh_raster_size: u32,
    /// When true (compatibility export), deterministically deduplicate
    /// conflicting embedded fonts that share a Sketch PostScript name instead
    /// of refusing the whole export (#4996). Strict export leaves this false.
    pub resolve_font_conflicts: bool,
}

impl Default for SketchExportOptions {
    fn default() -> Self {
        Self {
            mesh_raster_size: 512,
            resolve_font_conflicts: false,
        }
    }
}

impl SketchExportOptions {
    pub fn from_json(raw: &str) -> std::result::Result<Self, String> {
        let value: Value =
            serde_json::from_str(raw).map_err(|_| "Invalid Sketch export options".to_string())?;
        if !value.is_object() {
            return Err("Invalid Sketch export options".into());
        }
        let mut options = Self::default();
        if let Some(size) = value.get("meshRasterSize") {
            let Some(size) = size.as_u64().filter(|size| (8..=2048).contains(size)) else {
                return Err("Invalid mesh raster resolution".into());
            };
            options.mesh_raster_size = size as u32;
        }
        if let Some(resolve) = value.get("resolveFontConflicts") {
            let Some(resolve) = resolve.as_bool() else {
                return Err("Invalid font conflict resolution option".into());
            };
            options.resolve_font_conflicts = resolve;
        }
        Ok(options)
    }
}

/// Every lossless refusal the Sketch encoder can return. `Display` keeps the
/// historical English wording (existing callers/tests search for it) and adds
/// a stable structured suffix for frontend localization.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SketchExportRefusal {
    RoundedOval,
    ParametricArc,
    ImageTransformAdjust,
    IndependentFillStroke {
        layer: String,
        properties: bool,
    },
    CompoundIndependentPath {
        role: String,
        layer: String,
    },
    IndependentlyAlignedStrokes {
        layer: String,
    },
    ScaledShearedPlacement {
        layer: String,
    },
    ImageAppearanceProperty,
    ImageTransformReceipt,
    PrototypeVariablesNoDesignSystem,
    PrototypeVariablesLimit,
    PrototypeVariableMissing {
        variable: String,
    },
    PrototypeVariableSwatchAlias {
        variable: String,
        alias: String,
    },
    PrototypeVariableModeMissing {
        collection: String,
    },
    PrototypeVariableCollectionMissing {
        variable: String,
        collection: String,
    },
    Spatial3dEffects,
    TextOnPath,
    VectorBrush {
        layer: String,
    },
    LuminanceMask,
    RepeatedTransforms {
        layer: String,
    },
    Connector {
        layer: String,
    },
    ClippingComponentSet {
        layer: String,
    },
    ComponentSetPlacement {
        layer: String,
    },
    AssignComponentSlots {
        layer: String,
    },
    UnsupportedColorProfile {
        space: String,
    },
    GradientSpreadMethod,
    DynamicPattern,
    PatternTileSpacing,
    UnsupportedStrokePaint {
        kind: String,
    },
    BorderPaint,
    HdrColor {
        value: String,
    },
    ColorOutOfGamut {
        value: String,
        space: String,
    },
    InvalidColor {
        value: String,
    },
    EditedGeometry,
    SdrProfileConversion,
    ForeignStyleLoss {
        style: String,
        losses: String,
    },
    FontConflict {
        name: String,
    },
    FontResourceLimit,
    FontResourceMalformed,
    EditedImageAppearance {
        reason: String,
    },
    PreserveAppearanceLimit {
        reason: String,
    },
    ReadableEdit {
        field: &'static str,
    },
}

impl SketchExportRefusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::RoundedOval => "rounded-oval",
            Self::ParametricArc => "parametric-arc",
            Self::ImageTransformAdjust => "image-transform-adjust",
            Self::IndependentFillStroke { .. } => "independent-fill-stroke",
            Self::CompoundIndependentPath { .. } => "compound-independent-path",
            Self::IndependentlyAlignedStrokes { .. } => "independently-aligned-strokes",
            Self::ScaledShearedPlacement { .. } => "scaled-sheared-placement",
            Self::ImageAppearanceProperty | Self::ImageTransformReceipt => "image-appearance",
            Self::PrototypeVariablesNoDesignSystem => "prototype-variables-no-system",
            Self::PrototypeVariablesLimit => "prototype-variables-limit",
            Self::PrototypeVariableMissing { .. } => "prototype-variable-missing",
            Self::PrototypeVariableSwatchAlias { .. } => "prototype-variable-swatch-alias",
            Self::PrototypeVariableModeMissing { .. } => "prototype-variable-mode-missing",
            Self::PrototypeVariableCollectionMissing { .. } => {
                "prototype-variable-collection-missing"
            }
            Self::Spatial3dEffects => "spatial-3d-effects",
            Self::TextOnPath => "text-on-path",
            Self::VectorBrush { .. } => "vector-brush",
            Self::LuminanceMask => "luminance-mask",
            Self::RepeatedTransforms { .. } => "repeated-transforms",
            Self::Connector { .. } => "connector",
            Self::ClippingComponentSet { .. } => "clipping-component-set",
            Self::ComponentSetPlacement { .. } => "component-set-placement",
            Self::AssignComponentSlots { .. } => "assigned-component-slots",
            Self::UnsupportedColorProfile { .. } => "unsupported-color-profile",
            Self::GradientSpreadMethod => "gradient-spread-method",
            Self::DynamicPattern => "dynamic-pattern",
            Self::PatternTileSpacing => "pattern-tile-spacing",
            Self::UnsupportedStrokePaint { .. } => "unsupported-stroke-paint",
            Self::BorderPaint => "border-paint",
            Self::HdrColor { .. } => "hdr-color",
            Self::ColorOutOfGamut { .. } => "color-out-of-gamut",
            Self::InvalidColor { .. } => "invalid-color",
            Self::EditedGeometry => "edited-geometry",
            Self::SdrProfileConversion => "sdr-profile-conversion",
            Self::ForeignStyleLoss { .. } => "foreign-style-loss",
            Self::FontConflict { .. } => "font-conflict",
            Self::FontResourceLimit => "font-resource-limit",
            Self::FontResourceMalformed => "font-resource-malformed",
            Self::EditedImageAppearance { .. } => "edited-image-appearance",
            Self::PreserveAppearanceLimit { .. } => "preserve-appearance-limit",
            Self::ReadableEdit { .. } => "readable-edit",
        }
    }

    pub fn layer_id(&self) -> Option<&str> {
        match self {
            Self::IndependentFillStroke { layer, .. }
            | Self::CompoundIndependentPath { layer, .. }
            | Self::IndependentlyAlignedStrokes { layer }
            | Self::ScaledShearedPlacement { layer }
            | Self::VectorBrush { layer }
            | Self::RepeatedTransforms { layer }
            | Self::Connector { layer }
            | Self::ClippingComponentSet { layer }
            | Self::ComponentSetPlacement { layer }
            | Self::AssignComponentSlots { layer } => Some(layer),
            _ => None,
        }
    }
}

impl std::fmt::Display for SketchExportRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let message = match self {
            Self::RoundedOval => {
                "Sketch rounded oval export requires an explicit vector conversion".to_string()
            }
            Self::ParametricArc => {
                "Sketch parametric arc export requires an explicit vector conversion".to_string()
            }
            Self::ImageTransformAdjust => "Sketch cannot preserve image transform/adjust; save FD or explicitly bake the image".to_string(),
            Self::IndependentFillStroke { layer, properties: false } => format!(
                "Sketch cannot preserve independent fill and stroke paths on layer `{layer}`; retain the FD document or explicitly bake the geometry"
            ),
            Self::IndependentFillStroke { layer, properties: true } => format!(
                "Sketch cannot preserve independent fill and stroke paths on layer `{layer}` with these layer properties; retain the FD document or explicitly bake the geometry"
            ),
            Self::CompoundIndependentPath { role, layer } => format!(
                "Sketch cannot preserve a compound independent {role} path on layer `{layer}`; retain the FD document or explicitly bake the geometry"
            ),
            Self::IndependentlyAlignedStrokes { layer } => format!(
                "Sketch cannot preserve independently aligned strokes on layer `{layer}`; retain the FD document or explicitly bake the geometry"
            ),
            Self::ScaledShearedPlacement { layer } => format!(
                "Sketch export cannot represent scaled or sheared affine placement on layer `{layer}` without changing editable geometry; use the native document format"
            ),
            Self::ImageAppearanceProperty => "Sketch cannot preserve image transform/adjust; save FD or explicitly bake the image".to_string(),
            Self::ImageTransformReceipt => "Sketch cannot preserve image transform/adjust; save FD or explicitly bake the image".to_string(),
            Self::PrototypeVariablesNoDesignSystem => "Sketch export cannot preserve a prototype variable reference; the document has no design system. Save the native FD or FIG document, or remove the variable reference before exporting".to_string(),
            Self::PrototypeVariablesLimit => "Sketch export cannot preserve more than 4096 prototype-referenced variables".to_string(),
            Self::PrototypeVariableMissing { variable } => format!(
                "Sketch export cannot preserve the prototype reference to variable `{variable}`; the document has no such variable. Save the native FD or FIG document, or remove the variable reference before exporting"
            ),
            Self::PrototypeVariableSwatchAlias { variable, alias } => format!(
                "Sketch export cannot preserve the prototype reference to variable `{variable}`; its value aliases the native colour swatch variable `{alias}`, which a Sketch archive re-derives under a swatch-owned key. Save the native FD or FIG document, or resolve the alias before exporting"
            ),
            Self::PrototypeVariableModeMissing { collection } => format!(
                "Sketch export cannot preserve the prototype variable-mode reference to collection `{collection}`; the document has no such collection. Save the native FD or FIG document, or remove the mode reference before exporting"
            ),
            Self::PrototypeVariableCollectionMissing { variable, collection } => format!(
                "Sketch export cannot preserve the prototype reference to variable `{variable}`; its collection `{collection}` is missing. Save the native FD or FIG document, or repair the variable before exporting"
            ),
            Self::Spatial3dEffects => "Sketch export cannot preserve editable 3D effects".to_string(),
            Self::TextOnPath => "Sketch export cannot preserve text on a path; save FD to retain editability or export PNG for visual output".to_string(),
            Self::VectorBrush { layer } => format!(
                "Sketch cannot preserve editable vector brush on layer `{layer}`; preserve the native FD document or explicitly bake the brush before exporting"
            ),
            Self::LuminanceMask => "Sketch export cannot preserve Luminance masks; save native FD/FIG to retain editability, or export PNG/SVG/PDF for visual output".to_string(),
            Self::RepeatedTransforms { layer } => format!(
                "Sketch cannot preserve non-destructive repeated transforms on layer `{layer}`; save native FD/JSON to retain editability, or export PNG/SVG/PDF for visual output"
            ),
            Self::Connector { layer } => format!(
                "Sketch export cannot preserve editable connector on layer `{layer}`; save native FD/FIG to retain the connectors and their endpoint bindings"
            ),
            Self::ClippingComponentSet { layer } => format!(
                "Sketch export cannot preserve the clipping component set on layer `{layer}`; Sketch sections cannot clip. Save native FD/FIG to retain the container"
            ),
            Self::ComponentSetPlacement { layer } => format!(
                "Sketch export cannot preserve component set on layer `{layer}`; a Sketch section must sit directly under a page or another section. Save native FD/FIG to retain the component set"
            ),
            Self::AssignComponentSlots { layer } => format!(
                "Sketch export cannot preserve assigned component slots on instance `{layer}`; save the native FD document"
            ),
            Self::UnsupportedColorProfile { space } => format!(
                "Sketch only supports sRGB or Display P3 document profiles, not {space}; preserve the native file or explicitly convert an SDR copy"
            ),
            Self::GradientSpreadMethod => "Sketch export cannot preserve gradient spreadMethod".to_string(),
            Self::DynamicPattern => "Sketch export cannot preserve a dynamic pattern fill; export FIG or flatten the pattern first".to_string(),
            Self::PatternTileSpacing => "Sketch cannot preserve pattern spacing/offset/stagger".to_string(),
            Self::UnsupportedStrokePaint { kind } => format!(
                "Sketch export cannot preserve {kind} stroke paints; use the native format instead"
            ),
            Self::BorderPaint => "Sketch export cannot preserve this border paint".to_string(),
            Self::HdrColor { value } => format!(
                "Sketch cannot preserve HDR color `{value}`; use the native format or explicitly tone-map an SDR copy"
            ),
            Self::ColorOutOfGamut { value, space } => format!(
                "Sketch color `{value}` is outside the target {space} gamut; no implicit clipping or tone mapping is applied"
            ),
            Self::InvalidColor { value } => format!("Invalid Sketch color `{value}`"),
            Self::EditedGeometry => "Sketch cannot preserve this edited geometry; keep the source draft".to_string(),
            Self::SdrProfileConversion => "Sketch requires an explicit SDR profile conversion".to_string(),
            Self::ForeignStyleLoss { style, losses } => format!(
                "Sketch foreign layer style `{style}` edit cannot preserve {losses}; keep the original .sketch file"
            ),
            Self::FontConflict { name } => format!(
                "Conflicting embedded fonts share Sketch PostScript name `{name}`"
            ),
            Self::FontResourceLimit => "Sketch export exceeds the embedded font resource limit".to_string(),
            Self::FontResourceMalformed => "Sketch export has an invalid embedded font resource".to_string(),
            Self::EditedImageAppearance { reason } => format!(
                "Sketch cannot preserve image transform/adjust; save FD or explicitly bake the image ({reason})"
            ),
            Self::PreserveAppearanceLimit { reason } => format!(
                "Preserve Appearance cannot bake the image ({reason})"
            ),
            Self::ReadableEdit { field } => format!(
                "Sketch layer edit cannot preserve {field}; keep the source draft"
            ),
        };
        write!(f, "{message} [sketch-refusal:{}]", self.code())
    }
}

/// Stable tokens the frontend preflight / review dialog understands.
pub const MESH_RASTER_NOTE_PREFIX: &str = "fill-mesh-rasterized:";
pub const VIDEO_POSTER_NOTE: &str = "video-fill-exported-as-static-poster";
pub const NOISE_NOTE: &str = "effect-noise-omitted";
pub const TEXTURE_NOTE: &str = "effect-texture-omitted";
pub const VARIABLE_WIDTH_NOTE: &str = "stroke-variable-width-flattened";
pub const ANIMATION_NOTE: &str = "document-animation-timeline-omitted";
pub const REVIEWS_NOTE: &str = "document-reviews-and-comments-omitted";
pub const DEV_STATUS_NOTE: &str = "dev-status-omitted";
pub const NON_SWATCH_VARIABLES_NOTE: &str = "document-non-swatch-variables-omitted";
pub const VARIABLE_MODES_NOTE: &str = "document-variable-modes-projected";

/// Document-level notices are written into the kernel `userInfo` namespace and
/// collected by `export_sketch_report` alongside page-layer notices.
pub fn note_document_lossy(document: &mut Value, notes: &[String]) {
    if notes.is_empty() {
        return;
    }
    let Some(root) = document.as_object_mut() else {
        return;
    };
    let user = root.entry("userInfo").or_insert_with(|| json!({}));
    if !user.is_object() {
        *user = json!({});
    }
    let kernel = {
        let user = user.as_object_mut().expect("userInfo object");
        user.entry("com.futureox.design-kernel")
            .or_insert_with(|| json!({}))
    };
    if !kernel.is_object() {
        *kernel = json!({});
    }
    let kernel = kernel.as_object_mut().expect("kernel userInfo");
    let existing = kernel
        .get("lossy")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut merged: Vec<Value> = existing;
    for note in notes {
        let value = Value::String(note.clone());
        if !merged.contains(&value) {
            merged.push(value);
        }
    }
    kernel.insert("lossy".into(), Value::Array(merged));
}

/// Append the document-level lossy notes that are not tied to one layer.
pub fn collect_document_loss_notes(doc: &Document) -> Vec<String> {
    let mut notes = Vec::new();
    let mut note = |value: &str| {
        if !notes.iter().any(|existing| existing == value) {
            notes.push(value.to_string());
        }
    };
    if !doc.animations.is_empty() {
        note(ANIMATION_NOTE);
    }
    if !doc.reviews.is_empty() {
        note(REVIEWS_NOTE);
    }
    if doc.nodes.values().any(|node| node.dev_status.is_some()) {
        note(DEV_STATUS_NOTE);
    }
    if let Some(system) = doc.design_system.as_ref() {
        let native_ids = system
            .sketch_containers
            .get(super::swatches::IDS)
            .and_then(Value::as_object);
        let native_swatch = |key: &str| {
            native_ids.is_some_and(|ids| ids.contains_key(key))
                && system
                    .variables
                    .get(key)
                    .is_some_and(|variable| variable.kind == "color")
        };
        if system.variables.keys().any(|key| !native_swatch(key)) {
            note(NON_SWATCH_VARIABLES_NOTE);
        }
        let projected_modes = system.collections.values().any(|collection| {
            let adaptive = collection.modes.iter().any(|mode| mode == "Light")
                && collection.modes.iter().any(|mode| mode == "Dark");
            collection.modes.len() > if adaptive { 2 } else { 1 }
        }) || system.variables.values().any(|variable| {
            let modes = variable.values.keys().collect::<Vec<_>>();
            modes.len() > 2
                || modes
                    .iter()
                    .any(|mode| !matches!(mode.as_str(), "Default" | "Light" | "Dark"))
        });
        if projected_modes {
            note(VARIABLE_MODES_NOTE);
        }
    }
    notes
}

/// Shared-style lossy notes live in the shared style's kernel userInfo so the
/// report collector (and re-import diagnostics) keep them.
pub fn attach_shared_style_lossy(object: &mut Value, notes: &[String]) {
    if notes.is_empty() {
        return;
    }
    let Some(map) = object.as_object_mut() else {
        return;
    };
    let user = map.entry("userInfo").or_insert_with(|| json!({}));
    if !user.is_object() {
        *user = json!({});
    }
    let kernel = user
        .as_object_mut()
        .expect("userInfo object")
        .entry("com.futureox.design-kernel")
        .or_insert_with(|| json!({}));
    if !kernel.is_object() {
        *kernel = json!({});
    }
    kernel
        .as_object_mut()
        .expect("kernel userInfo")
        .insert("lossy".into(), json!(notes));
}

#[cfg(test)]
mod tests {
    use super::SketchExportOptions;

    #[test]
    fn sketch_export_options_parses_resolve_font_conflicts() {
        let default_opts = SketchExportOptions::from_json("{}").expect("empty options");
        assert!(!default_opts.resolve_font_conflicts);
        assert_eq!(default_opts.mesh_raster_size, 512);

        let enabled = SketchExportOptions::from_json(r#"{"meshRasterSize":256,"resolveFontConflicts":true}"#)
            .expect("resolveFontConflicts true");
        assert!(enabled.resolve_font_conflicts);
        assert_eq!(enabled.mesh_raster_size, 256);

        let disabled = SketchExportOptions::from_json(r#"{"resolveFontConflicts":false}"#)
            .expect("resolveFontConflicts false");
        assert!(!disabled.resolve_font_conflicts);

        assert!(SketchExportOptions::from_json(r#"{"resolveFontConflicts":"yes"}"#).is_err());
    }
}
