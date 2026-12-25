//! Structured Sketch export refusals, options and document-level fidelity
//! diagnostics. Kept out of `sketch_export.rs` so that the encoder remains
//! within the repository line budget and every refusal carries a stable code
//! the renderer can localize without exposing Rust wording or raw layer ids.
use crate::blend::Pixel;
use crate::color::{ColorOutput, ColorSettings, ColorSpace, ToneMap};
use crate::scene::{Document, Effect, GradientSpread, Paint, Stroke};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap};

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
    /// Explicit compatibility copy: discard Sketch-proprietary features that
    /// have no editable Sketch carrier instead of refusing the whole archive.
    /// Default false keeps the strict exporter fail-closed.
    pub discard_proprietary: bool,
}

impl Default for SketchExportOptions {
    fn default() -> Self {
        Self {
            mesh_raster_size: 512,
            resolve_font_conflicts: false,
            discard_proprietary: false,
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
        if let Some(discard) = value.get("discardProprietary") {
            let Some(flag) = discard.as_bool() else {
                return Err("Invalid Sketch discard mode".into());
            };
            options.discard_proprietary = flag;
            if flag {
                options.resolve_font_conflicts = true;
            }
        }
        Ok(options)
    }
}

/// Prepare the export copy. The strict exporter borrows the authored document;
/// the explicit compatibility mode clones it and drops proprietary features
/// before any refusal walk runs. The authored source is never mutated.
pub(super) fn prepare_export_document<'a>(
    doc: &'a Document,
    options: &SketchExportOptions,
    notices: Option<&mut BTreeSet<String>>,
) -> Cow<'a, Document> {
    if !options.discard_proprietary {
        return Cow::Borrowed(doc);
    }
    let mut copy = doc.clone();
    let mut discarded = BTreeSet::new();
    discard_proprietary_features(&mut copy, &mut discarded);
    if let Some(notices) = notices {
        notices.extend(discarded);
    }
    Cow::Owned(copy)
}

fn soften_color_string(raw: &str, settings: ColorSettings, target: ColorSpace) -> Option<String> {
    let (space, rgb, _) = crate::color::parse(raw, settings.document_space).ok()?;
    if !matches!(space, ColorSpace::Pq | ColorSpace::Hlg) {
        let converted = if space == target {
            rgb
        } else {
            settings.from_working(settings.to_working(rgb, space), target)
        };
        if converted
            .iter()
            .all(|value| value.is_finite() && *value >= -1e-10 && *value <= 1. + 1e-10)
        {
            return None;
        }
    }
    let straight = settings.parse_straight(raw).ok()?;
    let pixel = Pixel::rgba(straight[0], straight[1], straight[2], straight[3]);
    let out = settings
        .prepare_output(ColorOutput {
            space: target,
            tone_map: ToneMap::Clip,
        })
        .apply(pixel);
    let tag = if target == ColorSpace::DisplayP3 {
        "display-p3"
    } else {
        "srgb"
    };
    Some(format!(
        "color({tag} {:.10} {:.10} {:.10} / {:.10})",
        f64::from(out[0]).clamp(0., 1.),
        f64::from(out[1]).clamp(0., 1.),
        f64::from(out[2]).clamp(0., 1.),
        f64::from(out[3]).clamp(0., 1.)
    ))
}

fn soften_paint(
    paint: &mut Paint,
    settings: ColorSettings,
    target: ColorSpace,
    discarded: &mut BTreeSet<String>,
) {
    if paint
        .spread_method
        .take()
        .is_some_and(|spread| spread != GradientSpread::Pad)
    {
        discarded.insert("discarded-gradient-spread".to_owned());
    }
    if paint.kind == "pattern" {
        paint.kind = "solid".into();
        if paint.color.trim().is_empty() {
            paint.color = "#000000".into();
        }
        paint.stops.clear();
        paint.tile = None;
        paint.source_node_id = None;
        paint.transform = None;
        paint.angle = 0.;
        discarded.insert("discarded-dynamic-pattern".to_owned());
    }
    if paint.tile.is_some() {
        use crate::pattern_fill::{ALIGN_START, GRID};
        let Some(tile) = paint.tile.as_mut() else {
            unreachable!();
        };
        let changed = tile.mode != GRID
            || tile.size != [0., 0.]
            || tile.offset != [0., 0.]
            || tile.spacing != [0., 0.]
            || tile.rotation != 0.
            || tile.scale != 1.
            || tile.alignment.iter().any(|value| value != ALIGN_START);
        if changed {
            tile.mode = GRID.into();
            tile.size = [0., 0.];
            tile.offset = [0., 0.];
            tile.spacing = [0., 0.];
            tile.rotation = 0.;
            tile.scale = 1.;
            tile.alignment = [ALIGN_START.into(), ALIGN_START.into()];
            discarded.insert("discarded-pattern-tile-settings".to_owned());
        }
    }
    if paint.kind == "image"
        && paint.tile.is_some()
        && paint
            .transform
            .is_some_and(|transform| transform != crate::math::Transform::default())
    {
        paint.transform = None;
        discarded.insert("discarded-pattern-tile-settings".to_owned());
    }
    if let Some(next) = soften_color_string(&paint.color, settings, target) {
        paint.color = next;
        discarded.insert("discarded-color-clipped".to_owned());
    }
    for stop in &mut paint.stops {
        if let Some(next) = soften_color_string(&stop.color, settings, target) {
            stop.color = next;
            discarded.insert("discarded-color-clipped".to_owned());
        }
    }
    if let Some(mesh) = paint.mesh.as_mut() {
        for point in &mut mesh.points {
            if let Some(next) = soften_color_string(&point.color, settings, target) {
                point.color = next;
                discarded.insert("discarded-color-clipped".to_owned());
            }
        }
    }
}

fn soften_stroke(
    stroke: &mut Stroke,
    settings: ColorSettings,
    target: ColorSpace,
    discarded: &mut BTreeSet<String>,
) {
    if !matches!(
        stroke.paint.kind.as_str(),
        "solid" | "linear" | "radial" | "angular"
    ) {
        let fallback = stroke
            .paint
            .stops
            .first()
            .map(|stop| stop.color.clone())
            .filter(|color| !color.trim().is_empty())
            .unwrap_or_else(|| {
                if stroke.paint.color.trim().is_empty() {
                    "#000000".into()
                } else {
                    stroke.paint.color.clone()
                }
            });
        stroke.paint.kind = "solid".into();
        stroke.paint.color = fallback;
        stroke.paint.stops.clear();
        stroke.paint.tile = None;
        stroke.paint.source_node_id = None;
        stroke.paint.mesh = None;
        discarded.insert("discarded-unsupported-stroke-paint".to_owned());
    }
    soften_paint(&mut stroke.paint, settings, target, discarded);
}

fn soften_effect(
    effect: &mut Effect,
    settings: ColorSettings,
    target: ColorSpace,
    discarded: &mut BTreeSet<String>,
) {
    if let Some(next) = soften_color_string(&effect.color, settings, target) {
        effect.color = next;
        discarded.insert("discarded-color-clipped".to_owned());
    }
    if let Some(noise) = effect.noise.as_mut()
        && let Some(secondary) = noise.secondary_color.as_deref()
        && let Some(next) = soften_color_string(secondary, settings, target)
    {
        noise.secondary_color = Some(next);
        discarded.insert("discarded-color-clipped".to_owned());
    }
    if let Some(glass) = effect.glass.as_mut()
        && let Some(tint) = glass.tint_color.as_deref()
        && let Some(next) = soften_color_string(tint, settings, target)
    {
        glass.tint_color = Some(next);
        discarded.insert("discarded-color-clipped".to_owned());
    }
}

fn soften_json_value(
    value: &mut Value,
    settings: ColorSettings,
    target: ColorSpace,
    discarded: &mut BTreeSet<String>,
) {
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                if child.is_string()
                    && (key == "color" || key.to_ascii_lowercase().ends_with("color"))
                {
                    if let Some(raw) = child.as_str()
                        && let Some(next) = soften_color_string(raw, settings, target)
                    {
                        *child = Value::String(next);
                        discarded.insert("discarded-color-clipped".to_owned());
                    }
                } else {
                    soften_json_value(child, settings, target, discarded);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                soften_json_value(item, settings, target, discarded);
            }
        }
        _ => {}
    }
}

fn discard_proprietary_features(doc: &mut Document, discarded: &mut BTreeSet<String>) {
    if super::sketch_export_bake::expand_populated_slot_instances(doc) > 0 {
        discarded.insert(
            super::sketch_export_bake::COMPONENT_SLOT_EXPANDED_NOTE.to_owned(),
        );
    }
    let original = doc.color_management.unwrap_or_default();
    let target = if matches!(
        original.document_space,
        ColorSpace::Srgb | ColorSpace::DisplayP3
    ) {
        original.document_space
    } else {
        ColorSpace::Srgb
    };
    if !matches!(
        original.document_space,
        ColorSpace::Srgb | ColorSpace::DisplayP3
    ) || original.compositing_space.is_some()
    {
        doc.color_management = Some(ColorSettings {
            document_space: target,
            compositing_space: None,
            ..original
        });
        discarded.insert("discarded-color-profile".to_owned());
    }
    let settings = doc.color_management.unwrap_or_default();
    if let Some(system) = &mut doc.design_system {
        for style in system.styles.values_mut() {
            if style.kind == "paint" {
                if let Ok(mut paints) = serde_json::from_value::<Vec<Paint>>(style.value.clone()) {
                    for paint in &mut paints {
                        soften_paint(paint, settings, target, discarded);
                    }
                    if let Ok(value) = serde_json::to_value(&paints) {
                        style.value = value;
                    }
                } else if let Some(values) = style.value.as_array_mut() {
                    for value in values {
                        soften_json_value(value, settings, target, discarded);
                    }
                    if serde_json::from_value::<Vec<Paint>>(style.value.clone()).is_err() {
                        style.value = json!([]);
                        discarded.insert("discarded-shared-style".to_owned());
                    }
                } else {
                    style.value = json!([]);
                    discarded.insert("discarded-shared-style".to_owned());
                }
                for stroke in &mut style.strokes {
                    soften_stroke(stroke, settings, target, discarded);
                }
            }
            for effect in &mut style.effects {
                soften_effect(effect, settings, target, discarded);
            }
        }
    }
    let parent_of: HashMap<String, String> = doc
        .nodes
        .values()
        .flat_map(|node| {
            node.children
                .iter()
                .map(move |child| (child.clone(), node.id.clone()))
        })
        .collect();
    let invalid_sets: BTreeSet<String> = doc
        .nodes
        .values()
        .filter(|node| node.component_set)
        .filter(|node| {
            parent_of.get(&node.id).is_some_and(|parent| {
                !doc.nodes
                    .get(parent)
                    .is_some_and(|parent| parent.kind == "section" || parent.component_set)
            })
        })
        .map(|node| node.id.clone())
        .collect();
    for node in doc.nodes.values_mut() {
        if node.spatial.take().is_some() {
            discarded.insert("discarded-spatial-3d".to_owned());
        }
        if node.text_path.take().is_some() {
            discarded.insert("discarded-text-path".to_owned());
        }
        if node.vector_brush.take().is_some() || node.dynamic_stroke.take().is_some() {
            discarded.insert("discarded-vector-brush".to_owned());
        }
        if node.mask && node.mask_type.as_deref() == Some("luminance") {
            node.mask_type = Some("alpha".into());
            discarded.insert("discarded-luminance-mask".to_owned());
        }
        if node.repeat.take().is_some() {
            discarded.insert("discarded-repeated-transforms".to_owned());
        }
        if node.connector.take().is_some() {
            discarded.insert("discarded-connector".to_owned());
        }
        if node.component_set {
            if node.clip {
                node.clip = false;
                discarded.insert("discarded-component-set-clip".to_owned());
            }
            if invalid_sets.contains(&node.id) {
                node.component_set = false;
                node.component_set_properties.clear();
                if node.kind == "section" {
                    node.kind = "frame".into();
                }
                discarded.insert("discarded-component-set-placement".to_owned());
            }
        }
        for paint in &mut node.fills {
            soften_paint(paint, settings, target, discarded);
        }
        for stroke in &mut node.strokes {
            soften_stroke(stroke, settings, target, discarded);
        }
        for effect in &mut node.effects {
            soften_effect(effect, settings, target, discarded);
        }
        for run in &mut node.text_runs {
            if let Some(color) = run.color.as_deref()
                && let Some(next) = soften_color_string(color, settings, target)
            {
                run.color = Some(next);
                discarded.insert("discarded-color-clipped".to_owned());
            }
        }
        for (key, value) in node.bindings.iter_mut() {
            if (key == "color" || key.to_ascii_lowercase().ends_with("color"))
                && let Some(next) = soften_color_string(value, settings, target)
            {
                *value = next;
                discarded.insert("discarded-color-clipped".to_owned());
            }
        }
        if let Some(instance) = node.instance.as_mut() {
            for fields in instance.overrides.values_mut() {
                for value in fields.values_mut() {
                    soften_json_value(value, settings, target, discarded);
                }
            }
        }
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
                "Sketch export cannot preserve assigned component slots on instance `{layer}`; save the native FD document or use the baked Sketch compatibility export to expand slot instances into groups"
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
