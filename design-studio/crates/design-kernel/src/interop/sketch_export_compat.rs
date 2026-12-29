//! Structured Sketch export refusals, options and document-level fidelity
//! diagnostics. Kept out of `sketch_export.rs` so that the encoder remains
//! within the repository line budget and every refusal carries a stable code
//! the renderer can localize without exposing Rust wording or raw layer ids.
use crate::blend::Pixel;
use crate::color::{ColorOutput, ColorSettings, ColorSpace, ToneMap};
use crate::scene::{Document, Effect, GradientSpread, Paint, Stroke};
use serde::Serialize;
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
    affected: Option<&mut BTreeSet<SketchExportAffectedLayer>>,
) -> Cow<'a, Document> {
    if !options.discard_proprietary {
        return Cow::Borrowed(doc);
    }
    let mut copy = doc.clone();
    let mut discarded = BTreeSet::new();
    let mut local_affected = BTreeSet::new();
    discard_proprietary_features(&mut copy, &mut discarded, &mut local_affected);
    if let Some(notices) = notices {
        notices.extend(discarded);
    }
    if let Some(affected) = affected {
        affected.extend(local_affected);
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
    if paint.kind == "shader" || paint.shader.is_some() {
        if paint.kind == "shader" {
            paint.kind = "solid".into();
            if paint.color.trim().is_empty() {
                paint.color = "#000000".into();
            }
            paint.stops.clear();
            paint.tile = None;
            paint.source_node_id = None;
            paint.transform = None;
            paint.angle = 0.;
        }
        paint.shader = None;
        discarded.insert("discarded-shader-fill".to_owned());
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
        stroke.paint.shader = None;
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

fn sketch_page_index(doc: &Document) -> HashMap<String, (String, String)> {
    let mut out = HashMap::new();
    for page in &doc.pages {
        let mut stack: Vec<&str> = page.children.iter().map(String::as_str).collect();
        while let Some(id) = stack.pop() {
            let Some(node) = doc.nodes.get(id) else {
                continue;
            };
            out.entry(id.to_owned())
                .or_insert_with(|| (page.id.clone(), page.name.clone()));
            stack.extend(node.children.iter().map(String::as_str));
        }
    }
    out
}

fn record_sketch_discard(
    discarded: &mut BTreeSet<String>,
    affected: &mut BTreeSet<SketchExportAffectedLayer>,
    pages: &HashMap<String, (String, String)>,
    node_id: &str,
    node_name: &str,
    note: &str,
    property: &str,
) {
    discarded.insert(note.to_owned());
    let (page_id, page_name) = pages
        .get(node_id)
        .map_or(("", ""), |(page_id, page_name)| (page_id.as_str(), page_name.as_str()));
    insert_sketch_affected(affected, page_id, page_name, node_id, node_name, property, note);
}

fn absorb_sketch_discard(
    discarded: &mut BTreeSet<String>,
    affected: &mut BTreeSet<SketchExportAffectedLayer>,
    local: BTreeSet<String>,
    pages: &HashMap<String, (String, String)>,
    node_id: &str,
    node_name: &str,
    property: &str,
) {
    for note in local {
        record_sketch_discard(discarded, affected, pages, node_id, node_name, &note, property);
    }
}

fn discard_proprietary_features(
    doc: &mut Document,
    discarded: &mut BTreeSet<String>,
    affected: &mut BTreeSet<SketchExportAffectedLayer>,
) {
    let pages = sketch_page_index(doc);
    if super::sketch_export_bake::expand_populated_slot_instances(doc) > 0 {
        record_sketch_discard(
            discarded,
            affected,
            &pages,
            "",
            "",
            super::sketch_export_bake::COMPONENT_SLOT_EXPANDED_NOTE,
            "instance.slotContents",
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
        record_sketch_discard(discarded, affected, &pages, "", "", "discarded-color-profile", "colorManagement");
    }
    let settings = doc.color_management.unwrap_or_default();
    if let Some(system) = &mut doc.design_system {
        for (style_id, style) in system.styles.iter_mut() {
            let property = format!("designSystem.styles.{style_id}");
            let mut local = BTreeSet::new();
            if style.kind == "paint" {
                if let Ok(mut paints) = serde_json::from_value::<Vec<Paint>>(style.value.clone()) {
                    for paint in &mut paints {
                        soften_paint(paint, settings, target, &mut local);
                    }
                    if let Ok(value) = serde_json::to_value(&paints) {
                        style.value = value;
                    }
                } else if let Some(values) = style.value.as_array_mut() {
                    for value in values {
                        soften_json_value(value, settings, target, &mut local);
                    }
                    if serde_json::from_value::<Vec<Paint>>(style.value.clone()).is_err() {
                        style.value = json!([]);
                        record_sketch_discard(discarded, affected, &pages, "", "", "discarded-shared-style", &property);
                    }
                } else {
                    style.value = json!([]);
                    record_sketch_discard(discarded, affected, &pages, "", "", "discarded-shared-style", &property);
                }
                for stroke in &mut style.strokes {
                    soften_stroke(stroke, settings, target, &mut local);
                }
            } else if style.kind == "effect" {
                if let Ok(mut effects) = serde_json::from_value::<Vec<Effect>>(style.value.clone()) {
                    let before = effects.len();
                    effects.retain(|effect| effect.kind != "shader" && effect.shader.is_none());
                    if effects.len() != before {
                        local.insert("discarded-shader-effect".to_owned());
                    }
                    for effect in &mut effects {
                        soften_effect(effect, settings, target, &mut local);
                    }
                    if let Ok(value) = serde_json::to_value(&effects) {
                        style.value = value;
                    }
                } else if let Ok(mut effect) = serde_json::from_value::<Effect>(style.value.clone()) {
                    if effect.kind == "shader" || effect.shader.is_some() {
                        style.value = json!([]);
                        local.insert("discarded-shader-effect".to_owned());
                    } else {
                        soften_effect(&mut effect, settings, target, &mut local);
                        if let Ok(value) = serde_json::to_value(&effect) {
                            style.value = value;
                        }
                    }
                }
            }
            let before_effects = style.effects.len();
            style
                .effects
                .retain(|effect| effect.kind != "shader" && effect.shader.is_none());
            if style.effects.len() != before_effects {
                local.insert("discarded-shader-effect".to_owned());
            }
            for effect in &mut style.effects {
                soften_effect(effect, settings, target, &mut local);
            }
            absorb_sketch_discard(discarded, affected, local, &pages, "", "", &property);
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
        let node_id = node.id.clone();
        let node_name = node.name.clone();
        if node.spatial.take().is_some() {
            record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-spatial-3d", "spatial");
        }
        if node.text_path.take().is_some() {
            record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-text-path", "textPath");
        }
        let had_brush = node.vector_brush.take().is_some();
        let had_dynamic_stroke = node.dynamic_stroke.take().is_some();
        if had_brush || had_dynamic_stroke {
            let property = if had_brush { "vectorBrush" } else { "dynamicStroke" };
            record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-vector-brush", property);
        }
        if node.mask && node.mask_type.as_deref() == Some("luminance") {
            node.mask_type = Some("alpha".into());
            record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-luminance-mask", "maskType");
        }
        if node.repeat.take().is_some() {
            record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-repeated-transforms", "repeat");
        }
        if node.connector.take().is_some() {
            record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-connector", "connector");
        }
        if node.code_layer.take().is_some() {
            record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-code-layer", "codeLayer");
        }
        if node.component_set {
            if node.clip {
                node.clip = false;
                record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-component-set-clip", "clip");
            }
            if invalid_sets.contains(&node.id) {
                node.component_set = false;
                node.component_set_properties.clear();
                if node.kind == "section" {
                    node.kind = "frame".into();
                }
                record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-component-set-placement", "componentSet");
            }
        }
        let mut local = BTreeSet::new();
        for paint in &mut node.fills {
            soften_paint(paint, settings, target, &mut local);
        }
        absorb_sketch_discard(discarded, affected, local, &pages, &node_id, &node_name, "fills");
        local = BTreeSet::new();
        for stroke in &mut node.strokes {
            soften_stroke(stroke, settings, target, &mut local);
        }
        absorb_sketch_discard(discarded, affected, local, &pages, &node_id, &node_name, "strokes");
        local = BTreeSet::new();
        let before_effects = node.effects.len();
        node.effects
            .retain(|effect| effect.kind != "shader" && effect.shader.is_none());
        if node.effects.len() != before_effects {
            local.insert("discarded-shader-effect".to_owned());
        }
        for effect in &mut node.effects {
            soften_effect(effect, settings, target, &mut local);
        }
        absorb_sketch_discard(discarded, affected, local, &pages, &node_id, &node_name, "effects");
        for run in &mut node.text_runs {
            if let Some(color) = run.color.as_deref()
                && let Some(next) = soften_color_string(color, settings, target)
            {
                run.color = Some(next);
                record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-color-clipped", "textRuns");
            }
        }
        for (key, value) in node.bindings.iter_mut() {
            if (key == "color" || key.to_ascii_lowercase().ends_with("color"))
                && let Some(next) = soften_color_string(value, settings, target)
            {
                *value = next;
                record_sketch_discard(discarded, affected, &pages, &node_id, &node_name, "discarded-color-clipped", "bindings");
            }
        }
        if let Some(instance) = node.instance.as_mut() {
            for (path, fields) in instance.overrides.iter_mut() {
                let mut local = BTreeSet::new();
                for (key, value) in fields.iter_mut() {
                    if key == "fills"
                        && let Ok(mut paints) = serde_json::from_value::<Vec<Paint>>(value.clone())
                    {
                        for paint in &mut paints {
                            soften_paint(paint, settings, target, &mut local);
                        }
                        if let Ok(next) = serde_json::to_value(&paints) {
                            *value = next;
                        }
                    } else if key == "strokes"
                        && let Ok(mut strokes) =
                            serde_json::from_value::<Vec<Stroke>>(value.clone())
                    {
                        for stroke in &mut strokes {
                            soften_stroke(stroke, settings, target, &mut local);
                        }
                        if let Ok(next) = serde_json::to_value(&strokes) {
                            *value = next;
                        }
                    } else if key == "effects"
                        && let Ok(mut effects) =
                            serde_json::from_value::<Vec<Effect>>(value.clone())
                    {
                        let before = effects.len();
                        effects.retain(|effect| effect.kind != "shader" && effect.shader.is_none());
                        if effects.len() != before {
                            local.insert("discarded-shader-effect".to_owned());
                        }
                        for effect in &mut effects {
                            soften_effect(effect, settings, target, &mut local);
                        }
                        if let Ok(next) = serde_json::to_value(&effects) {
                            *value = next;
                        }
                    } else {
                        soften_json_value(value, settings, target, &mut local);
                    }
                }
                let property = format!("instance.overrides.{path}");
                absorb_sketch_discard(discarded, affected, local, &pages, &node_id, &node_name, &property);
            }
        }
    }
}

/// Fail-closed preflight for node-level features with no editable Sketch
/// representation (`discardProprietary: false`).
pub(super) fn validate_strict_nodes(doc: &Document) -> super::Result<()> {
    if let Some(node) = doc.nodes.values().find(|n| n.vector_brush.is_some()) {
        return Err(super::Error::SketchRefusal(SketchExportRefusal::VectorBrush {
            layer: node.id.clone(),
        }));
    }
    if doc
        .nodes
        .values()
        .any(|n| n.mask && n.mask_type.as_deref() == Some("luminance"))
    {
        return Err(super::Error::SketchRefusal(SketchExportRefusal::LuminanceMask));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.repeat.is_some()) {
        return Err(super::Error::SketchRefusal(
            SketchExportRefusal::RepeatedTransforms {
                layer: node.id.clone(),
            },
        ));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.connector.is_some()) {
        return Err(super::Error::SketchRefusal(SketchExportRefusal::Connector {
            layer: node.id.clone(),
        }));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.code_layer.is_some()) {
        return Err(super::Error::SketchRefusal(SketchExportRefusal::CodeLayer {
            layer: node.id.clone(),
        }));
    }
    Ok(())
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
    ShaderFill,
    ShaderEffect,
    CodeLayer {
        layer: String,
    },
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
    LayerNestingLimit {
        layer: String,
        max_depth: usize,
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
            Self::ShaderFill => "shader-fill",
            Self::ShaderEffect => "shader-effect",
            Self::CodeLayer { .. } => "code-layer",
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
            Self::LayerNestingLimit { .. } => "layer-nesting-limit",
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
            | Self::CodeLayer { layer }
            | Self::ClippingComponentSet { layer }
            | Self::ComponentSetPlacement { layer }
            | Self::AssignComponentSlots { layer }
            | Self::LayerNestingLimit { layer, .. } => Some(layer),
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
            Self::ShaderFill => "Sketch export cannot preserve a WGSL shader fill; save the native FD document or rasterize first".to_string(),
            Self::ShaderEffect => "Sketch export cannot preserve a WGSL shader effect; save the native FD document or rasterize first".to_string(),
            Self::CodeLayer { layer } => format!(
                "Sketch export cannot preserve a Code Layer on layer `{layer}`; save the native FD document to retain the code layer"
            ),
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
            Self::LayerNestingLimit { layer, max_depth } => format!(
                "Sketch export layer nesting exceeds the maximum depth of {max_depth} on layer `{layer}`"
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


const SKETCH_AFFECTED_LIMIT: usize = 256;
const SKETCH_ID_CAP: usize = 256;
const SKETCH_NAME_CAP: usize = 1024;
const SKETCH_PROPERTY_CAP: usize = 256;
const SKETCH_NOTE_CAP: usize = 160;

fn sketch_bounded(raw: &str, cap: usize) -> String {
    let mut out = String::new();
    let mut used = 0usize;
    for ch in raw.chars() {
        let width = ch.len_utf16();
        if used + width > cap {
            break;
        }
        used += width;
        out.push(if ch.is_control() { ' ' } else { ch });
    }
    out
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SketchExportAffectedLayer {
    pub page_id: String,
    pub page_name: String,
    pub node_id: String,
    pub node_name: String,
    pub property: String,
    pub note_code: String,
}

fn insert_sketch_affected(
    out: &mut BTreeSet<SketchExportAffectedLayer>,
    page_id: &str,
    page_name: &str,
    node_id: &str,
    node_name: &str,
    property: &str,
    note: &str,
) {
    if out.len() >= SKETCH_AFFECTED_LIMIT {
        return;
    }
    out.insert(SketchExportAffectedLayer {
        page_id: sketch_bounded(page_id, SKETCH_ID_CAP),
        page_name: sketch_bounded(page_name, SKETCH_NAME_CAP),
        node_id: sketch_bounded(node_id, SKETCH_ID_CAP),
        node_name: sketch_bounded(node_name, SKETCH_NAME_CAP),
        property: sketch_bounded(property, SKETCH_PROPERTY_CAP),
        note_code: sketch_bounded(
            &note
                .strip_prefix("Sketch: ")
                .unwrap_or(note)
                .chars()
                .map(|ch| {
                    if ch.is_ascii_alphanumeric() || matches!(ch, ':' | '(' | ')' | '>' | '_' | '.' | ',' | '+' | '-' | '=') {
                        ch
                    } else {
                        '-'
                    }
                })
                .collect::<String>(),
            SKETCH_NOTE_CAP,
        ),
    });
}

fn sketch_note_property(note: &str) -> &'static str {
    let note = note.strip_prefix("Sketch: ").unwrap_or(note);
    if note.starts_with("border-") || note.starts_with("stroke-") || note.contains("stroke-paint") {
        return "strokes";
    }
    if note.starts_with("effect-") || note.starts_with("multiple-color-controls") ||
        note.starts_with("glass") || note.contains("effect") {
        return "effects";
    }
    if note.starts_with("text-") || note.starts_with("synthetic-text") {
        return "textStyle";
    }
    if note.starts_with("stack-") || note.starts_with("constraint-") || note.starts_with("flex-") {
        return "layout";
    }
    if note.starts_with("flow-") || note.starts_with("prototype-") || note.starts_with("discarded-prototype") || note.starts_with("discarded-overlay") {
        return "prototype.interactions";
    }
    if note.starts_with("fill-") || note.starts_with("pattern-") || note.starts_with("video-") ||
        note.starts_with("outline-mask") || note.starts_with("discarded-gradient") ||
        note.starts_with("discarded-dynamic-pattern") || note.starts_with("discarded-pattern") ||
        note.starts_with("discarded-shader-fill") ||
        note.starts_with("discarded-mesh") || note.starts_with("discarded-video") ||
        note.starts_with("discarded-missing-image") || note.starts_with("discarded-unsupported-paint") ||
        note.starts_with("discarded-color-clipped") {
        return "fills";
    }
    if note.starts_with("network-") {
        return "network";
    }
    if note.starts_with("dynamic-stroke") {
        return "dynamicStroke";
    }
    if note.starts_with("whiteboard-") {
        return "board";
    }
    if note.starts_with("group-clip") || note == "discarded-component-set-clip" {
        return "clip";
    }
    match note {
        "document-animation-timeline-omitted" => "animations",
        "document-reviews-and-comments-omitted" => "reviews",
        "dev-status-omitted" => "devStatus",
        "document-non-swatch-variables-omitted" => "designSystem.variables",
        "document-variable-modes-projected" => "designSystem.collections",
        "discarded-spatial-3d" => "spatial",
        "discarded-text-path" => "textPath",
        "discarded-vector-brush" => "vectorBrush",
        "discarded-luminance-mask" => "maskType",
        "discarded-repeated-transforms" => "repeat",
        "discarded-connector" => "connector",
        "discarded-code-layer" => "codeLayer",
        "discarded-component-set-placement" => "componentSet",
        "discarded-component-slots" => "instance.slotContents",
        "discarded-color-profile" => "colorManagement",
        "discarded-shared-style" => "designSystem.styles",
        "override-properties-binding-unreadable" | "component-definition-in-userInfo" |
        "component-override-path-in-userInfo" | "component-overrides-in-userInfo" |
        "component-property-value-in-userInfo" => "instance",
        _ => "document",
    }
}

const CONTOUR_LAYERS: &str = "Sketch: network-contours-split-into-layers";

fn collect_sketch_layer_affected(
    doc: &Document,
    root: &Value,
    page_id: &str,
    page_name: &str,
    notices: &mut BTreeSet<String>,
    mut out: Option<&mut BTreeSet<SketchExportAffectedLayer>>,
) {
    let mut stack = vec![root];
    while let Some(layer) = stack.pop() {
        if out.as_ref().is_none_or(|items| items.len() >= SKETCH_AFFECTED_LIMIT)
            && (notices.contains(CONTOUR_LAYERS)
                || notices.len() >= super::sketch_symbols::MAX_IMPORT_WARNINGS - 1)
        {
            return;
        }
        let children = layer.get("layers").and_then(Value::as_array);
        // A native shapePath holds one contour. Compare the encoded group with
        // its authored layer so a subsequent export of those same children
        // does not prompt again. A hierarchy change is not a lossy path edit.
        if layer["_class"] == "shapeGroup"
            && children.is_some_and(|paths| paths.len() > 1)
            && let Some(id) = layer["userInfo"]["com.futureox.design-kernel"]["originalId"].as_str()
            && let Some(source) = doc.nodes.get(id)
            && source.kind == "vector"
            && source.children.is_empty()
        {
            if notices.len() < super::sketch_symbols::MAX_IMPORT_WARNINGS - 1
                && !notices.contains(CONTOUR_LAYERS)
            {
                notices.insert(CONTOUR_LAYERS.to_owned());
            }
            if let Some(out) = out.as_deref_mut() {
                insert_sketch_affected(
                    out, page_id, page_name, id, &source.name, "network", CONTOUR_LAYERS,
                );
            }
        }
        if let Some(out) = out.as_deref_mut()
            && let Some(entries) = layer
                .pointer("/userInfo/com.futureox.design-kernel/lossy")
                .and_then(Value::as_array)
        {
            let node_id = layer
                .pointer("/userInfo/originalId")
                .and_then(Value::as_str)
                .or_else(|| layer.get("do_objectID").and_then(Value::as_str))
                .unwrap_or("");
            let node_name = layer.get("name").and_then(Value::as_str).unwrap_or("");
            for note in entries.iter().filter_map(Value::as_str) {
                insert_sketch_affected(
                    out,
                    page_id,
                    page_name,
                    node_id,
                    node_name,
                    sketch_note_property(note),
                    note,
                );
            }
        }
        if let Some(children) = children {
            for child in children.iter().rev() {
                stack.push(child);
            }
        }
    }
}

pub(super) fn collect_sketch_export_affected(
    doc: &Document,
    page: &Value,
    notices: &mut BTreeSet<String>,
    mut out: Option<&mut BTreeSet<SketchExportAffectedLayer>>,
) {
    let page_id = page
        .pointer("/userInfo/originalId")
        .and_then(Value::as_str)
        .or_else(|| page.get("do_objectID").and_then(Value::as_str))
        .unwrap_or("");
    let page_name = page.get("name").and_then(Value::as_str).unwrap_or("");
    if let Some(children) = page.get("layers").and_then(Value::as_array) {
        for child in children {
            collect_sketch_layer_affected(
                doc, child, page_id, page_name, notices, out.as_deref_mut(),
            );
        }
    }
}

pub(super) fn collect_sketch_export_document_affected(
    document: &Value,
    out: &mut BTreeSet<SketchExportAffectedLayer>,
) {
    if let Some(entries) = document
        .pointer("/userInfo/com.futureox.design-kernel/lossy")
        .and_then(Value::as_array)
    {
        for note in entries.iter().filter_map(Value::as_str) {
            insert_sketch_affected(out, "", "", "", "", sketch_note_property(note), note);
        }
    }
    for pointer in ["/layerStyles/objects", "/layerTextStyles/objects"] {
        if let Some(objects) = document.pointer(pointer).and_then(Value::as_array) {
            for object in objects {
                let style_id = object
                    .pointer("/userInfo/originalId")
                    .and_then(Value::as_str)
                    .or_else(|| object.get("do_objectID").and_then(Value::as_str))
                    .unwrap_or("");
                let style_name = object.get("name").and_then(Value::as_str).unwrap_or("");
                if let Some(entries) = object
                    .pointer("/userInfo/com.futureox.design-kernel/lossy")
                    .and_then(Value::as_array)
                {
                    for note in entries.iter().filter_map(Value::as_str) {
                        let property = format!("designSystem.styles.{style_id}");
                        insert_sketch_affected(
                            out,
                            "",
                            "",
                            "",
                            style_name,
                            &property,
                            note,
                        );
                    }
                }
            }
        }
    }
}

pub fn export_sketch_report_attributed(
    doc: &Document,
    options: SketchExportOptions,
) -> super::Result<(Vec<u8>, Vec<String>, Vec<SketchExportAffectedLayer>)> {
    let mut notes = BTreeSet::new();
    let mut affected = BTreeSet::new();
    let bytes = super::sketch_export::encode_sketch(
        doc,
        None,
        Some(&mut notes),
        options,
        Some(&mut affected),
    )?;
    Ok((bytes, notes.into_iter().collect(), affected.into_iter().collect()))
}

#[cfg(test)]
#[path = "sketch_shader_export_tests.rs"]
mod sketch_shader_export_tests;
