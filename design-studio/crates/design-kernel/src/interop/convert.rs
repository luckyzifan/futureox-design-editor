use super::metadata::*;
use crate::color::{ColorSettings, ColorSpace};
use crate::math::Transform;
use crate::scene::{Document, Effect, ExportSetting, Node, Page, Paint, Stroke};
use crate::sketch::geometry::{boolean_operation as boolean_from_code, layer_transform};
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
#[cfg(not(target_arch = "wasm32"))]
use std::io::Read;
#[path = "archive.rs"]
mod archive;
use archive::*;
#[path = "libraries.rs"]
mod libraries;
use libraries::attach_sketch_libraries;
#[cfg(test)]
use libraries::{attach_sketch_libraries_with, read_library_definitions_limited};
#[path = "boolean_worksets.rs"]
mod boolean_worksets;
#[path = "extended_fills.rs"]
mod extended_fills;
#[path = "foreign_sets.rs"]
mod foreign_sets;
#[path = "sections.rs"]
mod sections;
#[path = "shared_corners.rs"]
mod shared_corners;
#[path = "sketch_identities.rs"]
mod sketch_identities;
use sketch_identities::{SketchIdentities, native_id, original_id};
#[path = "start_points.rs"]
mod start_points;
#[path = "swatches.rs"]
mod swatches;
#[path = "text_features.rs"]
mod text_features;
#[cfg(not(target_arch = "wasm32"))]
pub use sections::{sketch_variant_source_changes, sketch_variant_source_changes_with_links};
#[cfg(not(target_arch = "wasm32"))]
#[path = "source_size.rs"]
mod source_size;

#[derive(Debug)]
pub enum Error {
    NotAZip(String),
    MissingPart(String),
    MalformedJson(String),
    Io(String),
    UnsupportedFigPlatform,
    Unsupported(String),
    Fig2Sketch(String),
    Pdf(String),
    InvalidDocument(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::NotAZip(m) => write!(f, "not a zip container: {m}"),
            Error::MissingPart(m) => write!(f, "container missing {m}"),
            Error::MalformedJson(m) => write!(f, "malformed JSON: {m}"),
            Error::Io(m) => write!(f, "io: {m}"),
            Error::UnsupportedFigPlatform => {
                write!(
                    f,
                    ".fig import needs the fig2sketch helper (native builds only)"
                )
            }
            Error::Fig2Sketch(m) => write!(f, "fig2sketch failed: {m}"),
            Error::Pdf(m) => write!(f, "pdf import failed: {m}"),
            Error::InvalidDocument(m) => write!(f, "invalid imported document: {m}"),
            Error::Unsupported(m) => write!(f, "unsupported lossless conversion: {m}"),
        }
    }
}
impl std::error::Error for Error {}

type Result<T> = std::result::Result<T, Error>;

// ---------------------------------------------------------------------------
// zip helpers
// ---------------------------------------------------------------------------

/// Public wrapper for the fig module (container reading shares the zip codec).
pub fn read_zip_public(bytes: &[u8]) -> std::result::Result<BTreeMap<String, Vec<u8>>, String> {
    read_zip(bytes).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// format detection
// ---------------------------------------------------------------------------

/// A `.sketch` bundle is a zip whose root holds `meta.json` + `document.json`,
/// or a legacy `<v43` monolithic SQLite3 `.sketch` archive (`payload.main`).
pub fn is_sketch_file(bytes: &[u8]) -> bool {
    if crate::sketch::legacy_sqlite::is_sqlite_header(bytes) {
        return crate::sketch::legacy_sqlite::has_sketch_payload(bytes);
    }
    matches!(read_zip(bytes), Ok(files)
        if files.contains_key("meta.json") && files.contains_key("document.json"))
}

/// A `.fig` bundle is a zip containing `canvas.fig` (Kiwi scene graph) or a
/// raw `fig-kiwi` stream.
pub fn is_fig_file(bytes: &[u8]) -> bool {
    bytes.starts_with(b"fig-kiwi")
        || matches!(read_zip(bytes), Ok(files) if files.contains_key("canvas.fig"))
}

/// Detect and import either supported foreign format in one call.
pub fn import_any(bytes: &[u8]) -> Result<Document> {
    if crate::sketch::legacy_sqlite::is_sqlite_header(bytes) {
        return import_sketch(bytes);
    }
    if bytes.starts_with(b"fig-kiwi") {
        return import_fig(bytes);
    }
    // Sniff once so a zip-shaped bundle that fails archive admission keeps its
    // resource-limit diagnostic instead of falling through to the generic
    // "markers not found" message that hides the real rejection reason.
    let sniffed = read_zip(bytes);
    let sketch = matches!(&sniffed, Ok(files)
        if files.contains_key("meta.json") && files.contains_key("document.json"));
    let fig = matches!(&sniffed, Ok(files) if files.contains_key("canvas.fig"));
    if sketch {
        return import_sketch(bytes);
    }
    if fig {
        return import_fig(bytes);
    }
    if let Err(Error::Unsupported(limit)) = &sniffed {
        return Err(Error::Unsupported(limit.clone()));
    }
    #[cfg(feature = "pdf-interop")]
    if crate::pdf_import::is_pdf_file(bytes) {
        return crate::pdf_import::import_pdf(bytes).map_err(Error::Pdf);
    }
    #[cfg(not(feature = "pdf-interop"))]
    if bytes.starts_with(b"%PDF-") {
        return Err(Error::Pdf(
            "PDF import is disabled in this kernel build".into(),
        ));
    }
    Err(Error::NotAZip(
        "neither .sketch nor .fig markers found".into(),
    ))
}

fn point_to_point(v: &Value) -> crate::math::Point {
    let (x, y) = point_xy(v);
    crate::math::Point::new(x, y)
}

/// Native Sketch detach oracle (100→200): bit 4 flexes leading margin,
/// bit 2 flexes size, bit 1 flexes trailing margin. Bits 3 and 6 pin one edge
/// (start or end) while scaling size with the parent; `sketchLegacyConstraints`
/// retains the 6-bit mask for proportional extent solving and lossless export.
fn constraint_anchor(bits: u64) -> crate::layout::Anchor {
    match bits {
        1 | 3 => crate::layout::Anchor::Start,
        2 => crate::layout::Anchor::Stretch,
        4 | 6 => crate::layout::Anchor::End,
        _ => crate::layout::Anchor::Scale,
    }
}

fn sketch_pin_anchor(code: u64) -> Option<crate::layout::Anchor> {
    use crate::layout::Anchor;
    match code {
        1 => Some(Anchor::Start),
        4 => Some(Anchor::End),
        5 => Some(Anchor::Stretch),
        _ => None,
    }
}

const SKETCH_TRIM_EXPORT: &str = "sketchTrimTransparentPixels";
const SKETCH_FADE: &str = "sketchSourceFade";
pub(crate) const FADE_WARNING: &str = "Sketch Fade is preserved in .sketch files but unavailable in this canvas, inspector and image exports.";

fn sketch_fade(style: &Value) -> Option<Value> {
    let context = style.get("contextSettings")?;
    let gradient = context.get("gradient").filter(|v| v.is_object())?;
    Some(
        json!({"isProgressive": context.get("isProgressive").is_some_and(sketch_flag), "gradient": gradient}),
    )
}

fn restore_fade(context: &mut Value, fade: &Value) {
    if let Some(gradient) = fade.get("gradient").filter(|v| v.is_object()) {
        context["gradient"] = gradient.clone();
        context["isProgressive"] = json!(fade.get("isProgressive").is_some_and(sketch_flag));
    }
}
const SKETCH_RESPONSIVE_MASTER: &str = "sketchResponsiveSymbolMaster";
fn bool_at(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// Figma Desktop paints a Sketch artboard from `hasBackgroundColor` and
/// `backgroundColor`, and does not take the frame fill from `style.fills`.
/// Official Sketch does paint `style.fills`. Copying the first visible normal
/// solid into the background fields keeps both readers on the same color.
/// The marker records that the background is that copy, so a matching style
/// fill is not inserted again when this archive is opened here.
const SKETCH_FRAME_BACKGROUND_MIRROR: &str = "sketchFrameBackgroundMirrored";

fn sketch_artboard_style_background(fill: Option<&Value>) -> Option<Value> {
    let fill = fill?;
    if fill.get("image").is_some()
        || fill.get("fillType").and_then(Value::as_u64).unwrap_or(0) != 0
        || !bool_at(fill, "isEnabled")
    {
        return None;
    }
    let blend = fill
        .pointer("/contextSettings/blendMode")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if blend != 0 {
        return None;
    }
    let opacity = fill
        .pointer("/contextSettings/opacity")
        .and_then(Value::as_f64)
        .unwrap_or(1.);
    if !opacity.is_finite() || (opacity - 1.).abs() > 1e-9 {
        return None;
    }
    fill.get("color").filter(|color| color.is_object()).cloned()
}

pub(crate) fn sketch_frame_background_already_in_style(layer: &Value) -> bool {
    let pointer = format!("/userInfo/com.futureox.design-kernel/{SKETCH_FRAME_BACKGROUND_MIRROR}");
    if layer.pointer(&pointer).and_then(Value::as_bool) != Some(true) {
        return false;
    }
    let Some(background) = layer
        .get("backgroundColor")
        .filter(|color| color.is_object())
    else {
        return false;
    };
    let Some(fill) = layer.pointer("/style/fills/0") else {
        return false;
    };
    bool_at(fill, "isEnabled")
        && fill.get("image").is_none()
        && fill.get("fillType").and_then(Value::as_u64).unwrap_or(0) == 0
        && fill.get("color") == Some(background)
}
/// Sketch stores side *insets* relative to the border thickness. These
/// belong to the border, unlike Figma's one set of weights for the layer.
const SKETCH_SIDE_INSETS: [&str; 4] = ["topInset", "rightInset", "bottomInset", "leftInset"];

pub(crate) fn sketch_border_weights(
    border: &Value,
) -> std::result::Result<Option<Box<[f64; 4]>>, &'static str> {
    let Some(sides) = border.get("sides").filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let error = "invalid-sketch-border-sides";
    if !sides.is_object()
        || sides
            .get("_class")
            .is_some_and(|v| v != "MSImmutableStyleBorderSides")
    {
        return Err(error);
    }
    let width = border
        .get("thickness")
        .and_then(Value::as_f64)
        .filter(|w| (0. ..=10000.).contains(w))
        .ok_or(error)?;
    let mut weights = [0.; 4];
    for (out, field) in weights.iter_mut().zip(SKETCH_SIDE_INSETS) {
        let inset = match sides.get(field) {
            Some(value) => value.as_f64().ok_or(error)?,
            None => 0.,
        };
        *out = (width - inset).max(0.);
        if *out > 10000. {
            return Err(error);
        }
    }
    Ok(Some(Box::new(weights)))
}

fn write_sketch_sides(border: &mut Value, weights: [f64; 4], width: f64) {
    let thickness = weights.iter().copied().fold(width, f64::max);
    let mut sides = json!({"_class":"MSImmutableStyleBorderSides"});
    for (field, weight) in SKETCH_SIDE_INSETS.into_iter().zip(weights) {
        sides[field] = json!(thickness - weight);
    }
    border["thickness"] = json!(thickness);
    border["sides"] = sides;
}

/// Sketch continuous corners (`MSCornerStyle::Smooth` / `pointRadiusBehaviour == 2`).
/// Real Sketch archives `pointRadiusBehaviour = 1` on ordinary circular rectangles
/// and `2` on V1Smooth (`smoothing = 0.6`), or `style.corners.style = 1` in Marina.
/// Plural `pointsRadiusBehaviour` (`1` or `2`) is also accepted for compatibility.
pub(crate) fn sketch_smooth_corner_value(layer: &Value, style: &Value) -> f64 {
    if let Some(corners) = style.get("corners")
        && corners.get("style").and_then(Value::as_i64) == Some(1)
    {
        return corners
            .get("smoothing")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v >= 0. && *v <= 1.)
            .unwrap_or(0.6);
    }
    if layer.get("pointRadiusBehaviour").and_then(Value::as_i64) == Some(2)
        || layer
            .get("pointsRadiusBehaviour")
            .and_then(Value::as_i64)
            .is_some_and(|v| matches!(v, 1 | 2))
    {
        return 0.6;
    }
    0.
}

fn sketch_corner_code(node: &Node, point: bool) -> u8 {
    use crate::scene::CornerStyle::*;
    match node.corner_style {
        Some(Angled) => 2,
        Some(InsideSquare) => 3,
        Some(InsideArc) if point => 1,
        Some(InsideArc) => 4,
        None => u8::from(!point && node.smoothing > 0.),
    }
}

pub(crate) fn sketch_rectangle_style(
    node: &mut Node,
    layer: &Value,
    style: &Value,
    notes: &mut Vec<String>,
) {
    node.smoothing = sketch_smooth_corner_value(layer, style);
    node.auto_corners = sketch_bool(style.pointer("/corners/prefersConcentric")) == Some(true);
    if let Some(points) = layer["points"].as_array().filter(|p| p.len() == 4) {
        if points.iter().any(|p| {
            p["cornerStyle"]
                .as_i64()
                .is_some_and(|v| !(0..=4).contains(&v))
        }) {
            notes.push("unknown-rectangle-point-corner-style".into());
        }
        // Native point styles address the corner reached by the outgoing
        // segment. Radii, in contrast, address the current point.
        let styles = std::array::from_fn(|i| {
            cut_corner_style(
                points[(i + 3) % 4]["cornerStyle"].as_i64().unwrap_or(0),
                true,
            )
        });
        if styles != [styles[0]; 4] {
            node.corner_styles = Some(Box::new(styles));
            // Individual borders follow the common style (not the mixed
            // point silhouette) in a modern Sketch archive.
            node.corner_style =
                cut_corner_style(style["corners"]["style"].as_i64().unwrap_or(0), false);
        } else {
            node.corner_style = styles[0];
        }
    }
    if node.corner_style.is_some() {
        node.smoothing = 0.;
    }
    // Legacy archives can describe the same circular rectangle with four
    // equal point radii, optionally accompanied by a matching fixedRadius.
    // Keep this rendering receipt separate from the archive's style record.
    let explicit_style = style.pointer("/corners/style").and_then(Value::as_i64);
    let circular_legacy = style.get("corners").is_none()
        && match layer.get("fixedRadius") {
            Some(fixed) => fixed
                .as_f64()
                .is_some_and(|radius| radius > 0. && node.radii == [radius; 4]),
            None => layer["points"].as_array().is_some_and(|points| {
                let radius = node.radii[0];
                radius > 0.
                    && points.len() == 4
                    && node.radii == [radius; 4]
                    && points.iter().all(|point| point["cornerRadius"].as_f64() == Some(radius))
            }),
        };
    if node.radii.iter().any(|r| *r > 0.) {
        if explicit_style == Some(0) {
            node.bindings
                .insert(crate::sketch_round::RECEIPT.into(), "true".into());
        } else if circular_legacy
            && node.smoothing == 0.
            && node.corner_style.is_none()
            && node.corner_styles.is_none()
        {
            node.bindings
                .insert(crate::sketch_round::IMPLICIT_RECEIPT.into(), node.radii[0].to_string());
        }
    }
}

pub(crate) fn sketch_radius(radius: f64) -> f64 {
    if (radius / f64::from(f32::MAX) - 1.).abs() <= 1e-15 {
        MAX_SKETCH_RADIUS
    } else {
        radius
    }
}

fn export_sketch_radius(radius: f64) -> f64 {
    if radius == MAX_SKETCH_RADIUS {
        f64::from(f32::MAX)
    } else {
        radius
    }
}

fn sketch_corner_list(radii: [f64; 4]) -> Vec<f64> {
    let values = radii.map(export_sketch_radius);
    if values == [values[0]; 4] {
        vec![values[0]]
    } else {
        values.to_vec()
    }
}

/// Frame and Graphic have no curve points. Sketch repeats the compact radius
/// list clockwise starting at the top left (including two- and three-entry
/// lists). Rectangles still use their individual point radii.
fn sketch_container_radii(corners: &Value) -> Option<[f64; 4]> {
    let source = corners.get("radii")?.as_array()?;
    if source.is_empty() || source.len() > 4 {
        return None;
    }
    let mut radii = [0.; 4];
    for (i, radius) in radii.iter_mut().enumerate() {
        *radius = source[i % source.len()]
            .as_f64()
            .map(sketch_radius)
            .filter(|r| (0. ..=MAX_SKETCH_RADIUS).contains(r))?;
    }
    Some(radii)
}

/// Retain only the typed native corner options. Bindings from imported FD
/// files are untrusted too, so export uses the same projection.
fn sketch_corner_receipt(corners: &Value) -> Value {
    let mut receipt = json!({"_class":"MSImmutableStyleCorners", "radii":corners["radii"]});
    if let Some(style) = corners
        .get("style")
        .and_then(Value::as_u64)
        .filter(|v| *v <= 4)
    {
        receipt["style"] = json!(style);
    }
    if let Some(smooth) = corners
        .get("smoothing")
        .and_then(Value::as_f64)
        .filter(|v| (0. ..=1.).contains(v))
    {
        receipt["smoothing"] = json!(smooth);
    }
    if let Some(auto) = sketch_bool(corners.get("prefersConcentric")) {
        receipt["prefersConcentric"] = json!(auto);
    }
    receipt
}

pub(crate) fn sketch_container_corners(
    node: &mut Node,
    style: &Value,
    notes: &mut Vec<String>,
) -> Option<Value> {
    let corners = style.get("corners")?;
    node.auto_corners = sketch_bool(corners.get("prefersConcentric")) == Some(true);
    let Some(radii) = sketch_container_radii(corners) else {
        if corners
            .get("radii")
            .is_some_and(|v| v.as_array().is_none_or(|a| !a.is_empty()))
        {
            notes.push("invalid-container-corner-radii".into());
        }
        return None;
    };
    node.radii = radii;
    node.corner_style = cut_corner_style(corners["style"].as_i64().unwrap_or(0), false);
    node.smoothing = sketch_smooth_corner_value(&Value::Null, style);
    if corners
        .get("style")
        .and_then(Value::as_i64)
        .is_some_and(|v| !matches!(v, 0..=4))
    {
        notes.push("unknown-container-corner-shape".into());
    }
    Some(sketch_corner_receipt(corners))
}

#[cfg(any(not(target_arch = "wasm32"), test))]
fn sketch_smoothing_rejected(kind: &str, smoothing: f64) -> bool {
    smoothing != 0.
        && match kind {
            "rectangle" | "rect" => (smoothing - 0.6).abs() >= 1e-6,
            "section" | "slice" => true,
            _ => false,
        }
}

fn sketch_flag(value: &Value) -> bool {
    match value {
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_u64() == Some(1),
        _ => false,
    }
}

/// Sketch archives the miter limit on `style.miterLimit`. Real files use 10.
/// A missing field stays at the historical renderer cap of 4. Out-of-range
/// values are reported and also stay at 4. `borderOptions.miterLimit` is not
/// read: previous exports wrote a constant 10 there while the stroke stayed 4.
pub(crate) fn sketch_style_miter_limit(style: &Value, lossy: &mut Vec<String>) -> f64 {
    match crate::fig::authored_miter_limit(style.get("miterLimit")) {
        Ok(limit) => limit,
        Err(note) => {
            lossy.push(note);
            crate::stroke::default_miter_limit()
        }
    }
}

/// Sketch 2026 writes `centerDashes` as a bool. Older files omit it, which
/// keeps the historical uncentered dash. A 0/1 number is accepted as well.
pub(crate) fn sketch_center_dashes(options: &Value) -> bool {
    match options.get("centerDashes") {
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(value)) => value.as_f64() == Some(1.),
        _ => false,
    }
}

/// Archived borderOptions marker code → kernel stroke marker. The enum is
/// the Sketch 74–93 / fig2sketch archive set (fig2sketch `MarkerType`, 8
/// values): 0=None, 1=FilledArrow, 2=Line, 3=OpenCircle, 4=FilledCircle,
/// 5=OpenSquare, 6=FilledSquare, 7=OpenArrow. The 2025 public schema
/// re-numbers 0=OpenArrow and drops None — imported against the archive
/// set the real corpus uses; approximations are reported, never silent.
fn marker_of(code: i64, lossy: &mut Vec<String>) -> crate::stroke::Marker {
    use crate::stroke::Marker;
    match code {
        0 => Marker::None,
        // FilledArrow's filled head renders closest to the equilateral
        // kernel triangle marker.
        1 => Marker::Triangle,
        // Sketch "Line" is a perpendicular tick across the endpoint — the
        // kernel Bar marker.
        2 => Marker::Bar,
        3 => {
            note_lossy(lossy, "marker-open-circle->filled-circle");
            Marker::Circle
        }
        4 => Marker::Circle,
        5 => {
            note_lossy(lossy, "marker-open-square->filled-square");
            Marker::Square
        }
        6 => Marker::Square,
        7 => Marker::Arrow,
        other => {
            note_lossy(lossy, &format!("marker-type-{other}-unsupported"));
            Marker::None
        }
    }
}

/// Kernel stroke marker → archived borderOptions code (inverse of
/// `marker_of`; markers without a Sketch home are noted, never dropped
/// silently into a different shape).
fn marker_code(marker: crate::stroke::Marker, lossy: &mut Vec<String>) -> i64 {
    use crate::stroke::Marker;
    match marker {
        Marker::None => 0,
        Marker::Arrow => 7,
        Marker::Triangle => 1,
        Marker::Circle => 4,
        Marker::Square => 6,
        Marker::Bar => 2,
        Marker::Diamond => {
            note_lossy(lossy, "marker-diamond-not-expressible");
            0
        }
    }
}

fn sketch_css_color(color: &Value, space: ColorSpace, alpha: f64) -> String {
    let resolved = adaptable_resolved(color);
    format!(
        "color({} {} {} {} / {})",
        if space == ColorSpace::DisplayP3 {
            "display-p3"
        } else {
            "srgb"
        },
        f64_at(resolved, "red"),
        f64_at(resolved, "green"),
        f64_at(resolved, "blue"),
        alpha
    )
}

// ---------------------------------------------------------------------------
// P0-4: MSAdaptableColor (05-style.md §3, 24-c1-c11-completion.md C9)
//
// Sketch 2023+ colors can adapt between light/dark appearances. There is
// no independent resolvedColor symbol — recoloring is driven by
// `updatableColors` on the layer/style — so the
// kernel keeps both appearance values verbatim in bindings and feeds the
// light (default appearance) value into the single-color paint/text paths.
// The exact archived key set is not documented, so detection accepts the
// class marker plus the observed dual-value key pairs, and fidelity rides
// the raw JSON rather than a re-derived structure.
// ---------------------------------------------------------------------------

/// True when a color dict carries appearance-adaptive payloads.
fn adaptable_is_adaptable(color: &Value) -> bool {
    color
        .get("_class")
        .and_then(Value::as_str)
        .is_some_and(|c| c.contains("AdaptableColor"))
        || (color.get("light").is_some_and(Value::is_object)
            && color.get("dark").is_some_and(Value::is_object))
        || (color.get("lightColor").is_some_and(Value::is_object)
            && color.get("darkColor").is_some_and(Value::is_object))
}

/// Record one color slot's fidelity payloads: the raw MSAdaptableColor JSON
/// (`sketchAdaptableColor.<slot>`) and/or the swatch reference
/// (`sketchSwatchID.<slot>`, 05-style.md §3 swatchID 关联).
fn adaptable_collect_color(out: &mut Vec<(String, String)>, slot: &str, color: &Value) {
    if adaptable_is_adaptable(color) {
        out.push((
            format!("sketchAdaptableColor.{slot}"),
            serde_json::to_string(color).unwrap_or_default(),
        ));
    }
    if let Some(swatch_id) = color.get("swatchID").and_then(Value::as_str) {
        out.push((format!("sketchSwatchID.{slot}"), swatch_id.into()));
    }
}

/// Walk the color slots of an archived style dict (fills/borders/shadows
/// plus gradient stops). Slot grammar: `fill.N[.stop.M]` / `border.N` /
/// `shadow.N` / `innerShadow.N`; the exporter splices originals back at the
/// same slots.
fn adaptable_collect_style(style: &Value, out: &mut Vec<(String, String)>) {
    for (array, prefix) in [
        ("fills", "fill"),
        ("borders", "border"),
        ("shadows", "shadow"),
        ("innerShadows", "innerShadow"),
    ] {
        let Some(parts) = style.get(array).and_then(Value::as_array) else {
            continue;
        };
        for (i, part) in parts.iter().enumerate() {
            if let Some(color) = part.get("color") {
                adaptable_collect_color(out, &format!("{prefix}.{i}"), color);
            }
            if let Some(stops) = part
                .get("gradient")
                .and_then(|g| g.get("stops"))
                .and_then(Value::as_array)
            {
                for (j, stop) in stops.iter().enumerate() {
                    if let Some(color) = stop.get("color") {
                        adaptable_collect_color(out, &format!("{prefix}.{i}.stop.{j}"), color);
                    }
                }
            }
        }
    }
}

/// Locate the color dict addressed by a slot inside an exported style dict.
fn adaptable_slot_in_style<'a>(style: &'a mut Value, slot: &str) -> Option<&'a mut Value> {
    let mut parts = slot.split('.');
    let array = match parts.next()? {
        "fill" => "fills",
        "border" => "borders",
        "shadow" => "shadows",
        "innerShadow" => "innerShadows",
        _ => return None,
    };
    let index: usize = parts.next()?.parse().ok()?;
    let part = style.get_mut(array)?.get_mut(index)?;
    match parts.next() {
        None => part.get_mut("color"),
        Some("stop") => {
            let stop: usize = parts.next()?.parse().ok()?;
            part.get_mut("gradient")?
                .get_mut("stops")?
                .get_mut(stop)?
                .get_mut("color")
        }
        _ => None,
    }
}

/// Locate the color dict addressed by a slot inside an exported layer dict:
/// style parts delegate to the style, `run.N` addresses the attributed
/// string's color attribute, `background` the artboard background color.
fn adaptable_slot_in_layer<'a>(
    layer: &'a mut Map<String, Value>,
    slot: &str,
) -> Option<&'a mut Value> {
    match slot.split('.').next()? {
        "background" => layer.get_mut("backgroundColor"),
        "run" => {
            let index: usize = slot.split('.').nth(1)?.parse().ok()?;
            layer
                .get_mut("attributedString")?
                .get_mut("attributes")?
                .get_mut(index)?
                .get_mut("attributes")?
                .get_mut("MSAttributedStringColorAttribute")
        }
        _ => adaptable_slot_in_style(layer.get_mut("style")?, slot),
    }
}

fn adaptable_model(node: &Node, slot: &str) -> Option<Value> {
    let mut parts = slot.split('.');
    let kind = parts.next()?;
    if kind == "background" {
        return Some(json!(node.fills.first()?));
    }
    let i: usize = parts.next()?.parse().ok()?;
    Some(match kind {
        "fill" => json!(node.fills.get(i)?),
        "border" => json!(node.strokes.get(i)?),
        "shadow" => json!(
            node.effects
                .iter()
                .filter(|e| e.kind == "shadow")
                .nth_back(i)?
        ),
        "innerShadow" => json!(
            node.effects
                .iter()
                .filter(|e| e.kind == "inner-shadow")
                .nth(i)?
        ),
        // Font resolution happens after initial import. Color restoration depends
        // on the authored range and color, not the resolved local font identity.
        "run" => {
            let r = node.text_runs.get(i)?;
            json!([r.start, r.end, r.color])
        }
        _ => return None,
    })
}

fn adaptable_capture(node: &mut Node) {
    let entries: Vec<_> = node
        .bindings
        .keys()
        .filter_map(|key| {
            let slot = key.strip_prefix("sketchAdaptableColor.")?;
            Some((
                format!("sketchColorModel.{slot}"),
                adaptable_model(node, slot)?.to_string(),
            ))
        })
        .collect();
    node.bindings.extend(entries);
}

fn adaptable_unchanged(node: &Node, slot: &str) -> bool {
    node.bindings
        .get(&format!("sketchColorModel.{slot}"))
        .and_then(|v| serde_json::from_str::<Value>(v).ok())
        .zip(adaptable_model(node, slot))
        .is_some_and(|(a, b)| a == b)
}

/// Export side of P0-4: splice preserved color payloads back into the layer
/// dict and restore `updatableColors` on the layer and its style. Stale
/// slots (document edited after import) are skipped rather than blocking
/// the export.
fn adaptable_apply_layer(layer: &mut Map<String, Value>, node: &Node) {
    let bindings = &node.bindings;
    for (key, raw) in bindings {
        if let Some(slot) = key.strip_prefix("sketchAdaptableColor.") {
            match slot {
                "updatableColors" | "styleUpdatableColors" => {
                    if let Ok(value) = serde_json::from_str::<Value>(raw) {
                        if slot == "updatableColors" {
                            layer.insert("updatableColors".into(), value);
                        } else if let Some(style) = layer.get_mut("style") {
                            style["updatableColors"] = value;
                        }
                    }
                }
                _ => {
                    if adaptable_unchanged(node, slot)
                        && let Ok(value) = serde_json::from_str::<Value>(raw)
                    {
                        let fill = slot
                            .strip_prefix("fill.")
                            .and_then(|i| i.parse::<usize>().ok())
                            .and_then(|i| node.fills.get(i))
                            .filter(|paint| paint.kind == "solid");
                        if let Some(target) = adaptable_slot_in_layer(layer, slot) {
                            // A legacy FD can store opacity separately on a
                            // retained adaptable fill. Apply that factor to
                            // both appearances before restoring the payload.
                            let mut value = value;
                            if let Some(paint) = fill.filter(|p| p.opacity != 1.)
                                && let Ok((_, _, intrinsic)) =
                                    crate::color::parse(&paint.color, ColorSpace::Srgb)
                                && (intrinsic - color_alpha(&value)).abs() <= 1e-7
                            {
                                scale_adaptable_alpha(&mut value, paint.opacity);
                            }
                            *target = value;
                        }
                    }
                }
            }
        } else if let Some(slot) = key.strip_prefix("sketchSwatchID.") {
            if let Some(target) = adaptable_slot_in_layer(layer, slot)
                && let Some(object) = target.as_object_mut()
            {
                object.insert("swatchID".into(), json!(raw));
            }
        }
    }
}

fn scale_adaptable_alpha(color: &mut Value, factor: f64) {
    if let Some(alpha) = color["alpha"].as_f64() {
        color["alpha"] = json!(alpha * factor);
    }
    for key in ["light", "dark", "lightColor", "darkColor", "color"] {
        if let Some(child) = color.get_mut(key) {
            scale_adaptable_alpha(child, factor);
        }
    }
}

/// Sketch stores blend modes as enum integers (0 = Normal, …).
fn blend_code(blend: &str) -> u64 {
    match blend {
        "multiply" => 2,
        "darken" => 1,
        "color-burn" => 3,
        "lighten" => 4,
        "screen" => 5,
        "color-dodge" => 6,
        "overlay" => 7,
        "soft-light" => 8,
        "hard-light" => 9,
        "difference" => 10,
        "exclusion" => 11,
        "hue" => 12,
        "saturation" => 13,
        "color" => 14,
        "luminosity" => 15,
        "linear-burn" | "plus-darker" => 16,
        "linear-dodge" => 17,
        _ => 0,
    }
}

fn blend_from_code(code: u64) -> String {
    match code {
        1 => "darken",
        2 => "multiply",
        3 => "color-burn",
        4 => "lighten",
        5 => "screen",
        6 => "color-dodge",
        7 => "overlay",
        8 => "soft-light",
        9 => "hard-light",
        10 => "difference",
        11 => "exclusion",
        12 => "hue",
        13 => "saturation",
        14 => "color",
        15 => "luminosity",
        16 => "linear-burn",
        17 => "linear-dodge",
        _ => "normal",
    }
    .into()
}

fn blend_of(style: &Value) -> (f64, String) {
    let ctx = style.get("contextSettings").unwrap_or(&Value::Null);
    let opacity = ctx.get("opacity").and_then(Value::as_f64).unwrap_or(1.);
    let blend = match ctx.get("blendMode") {
        Some(Value::Number(n)) => blend_from_code(n.as_u64().unwrap_or(0)),
        Some(Value::String(s)) => s.to_lowercase(),
        _ => "normal".into(),
    };
    (opacity, blend)
}

fn solid_paint(color: &Value, base_opacity: f64, blend: &str, space: ColorSpace) -> Paint {
    let mut paint = blank_paint("solid");
    paint.color = gradient_stop_color(color, space);
    paint.opacity = base_opacity;
    paint.blend = blend.into();
    paint
}

/// A plain bitmap is drawn into its whole layer frame. Restrict this mapping
/// to the default crop rectangle; cropped archives keep their existing path.
fn sketch_bitmap_uses_full_image(layer: &Value) -> bool {
    match layer.get("clippingMask") {
        None | Some(Value::Null) => true,
        Some(Value::String(mask)) if mask.len() <= 80 => {
            let values = mask
                .split(|c: char| c == '{' || c == '}' || c == ',')
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::parse::<f64>)
                .collect::<std::result::Result<Vec<_>, _>>();
            values.is_ok_and(|values| values == [0., 0., 1., 1.])
        }
        _ => false,
    }
}

pub(crate) fn sketch_blurs(style: &Value) -> Vec<&Value> {
    if let Some(blurs) = style.get("blurs").and_then(Value::as_array) {
        blurs.iter().collect()
    } else {
        style.get("blur").into_iter().collect()
    }
}
pub(crate) fn sketch_blur_enabled(blur: &Value) -> bool {
    // Real Sketch archives can encode this NSNumber flag as JSON 0/1.
    // Keep this compatibility local to blur dictionaries; arbitrary numbers
    // and strings are not boolean admission for other document properties.
    matches!(blur.get("isEnabled"), Some(Value::Bool(true)))
        || blur.get("isEnabled").and_then(Value::as_u64) == Some(1)
}

/// Old Sketch files sometimes have a blur dictionary on a plain group
/// even though only its children render effects. The modern array can
/// carry real group effects; don't erase those or treat Frames as groups.
fn sketch_plain_group(layer: &Value) -> bool {
    layer["_class"] == "group"
        && !matches!(layer["groupBehavior"].as_i64(), Some(1 | 2))
        && layer["clippingBehavior"].as_i64() != Some(1)
}

pub(crate) fn legacy_sketch_group_blur(layer: &Value, style: &Value) -> bool {
    sketch_plain_group(layer)
        && style.get("blurs").and_then(Value::as_array).is_none()
        && style.get("blur").is_some_and(sketch_blur_enabled)
}

pub(crate) fn sketch_fixed_line_baseline(spacing: Option<i64>) -> &'static str {
    match spacing {
        Some(0 | 1) => "sketch-font-leading",
        Some(3) => "sketch-fixed-advance",
        _ => "nearest-point",
    }
}

pub(crate) fn sketch_vertical_alignment(layer: &Value, attributes: &Value) -> Option<i64> {
    layer
        .pointer("/style/textStyle/verticalAlignment")
        .and_then(Value::as_i64)
        .or_else(|| attributes["textStyleVerticalAlignmentKey"].as_i64())
}

fn sketch_overlay_placement(settings: &Value) -> bool {
    settings["_class"] == "MSImmutableFlowOverlaySettings"
        && matches!(settings["overlayType"].as_i64(), Some(0 | 1))
        && ["sourceAnchor", "overlayAnchor"].iter().all(|field| {
            sketch_point(&settings[*field])
                .is_some_and(|point| point.iter().all(|n| (0. ..=1.).contains(n)))
        })
        && sketch_point(&settings["offset"])
            .is_some_and(|point| point.iter().all(|n| n.abs() <= 1_000_000.))
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum SketchProgressiveBlur {
    NotProgressive,
    Ramp(f64, crate::scene::GradientBlurParameters),
}

fn sketch_progressive_enabled(blur: &Value) -> bool {
    // Modern archives and legacy Plugin API aliases both occur in saved files.
    blur.get("progressive").and_then(Value::as_bool) == Some(true)
        || blur.get("isProgressive").and_then(Value::as_bool) == Some(true)
            && matches!(blur.get("type").and_then(Value::as_i64), Some(0 | 3))
}

pub(crate) fn sketch_progressive_blur(
    blur: &Value,
    size: Option<[f64; 2]>,
) -> std::result::Result<SketchProgressiveBlur, &'static str> {
    use crate::scene::{
        BlurRampShape, BlurStop, GradientBlurParameters, MAX_BLUR_STOPS, SketchBlurRamp,
    };
    if !sketch_progressive_enabled(blur) {
        return Ok(SketchProgressiveBlur::NotProgressive);
    }
    let kind = blur.get("type").and_then(Value::as_i64).unwrap_or(0);
    if !matches!(kind, 0 | 3) {
        return Err("progressive-blur-unsupported-effect");
    }
    let gradient = blur
        .get("gradient")
        .ok_or("progressive-blur-gradient-missing")?;
    let shape = match gradient.get("gradientType").and_then(Value::as_u64) {
        Some(0) => BlurRampShape::Linear,
        Some(1) => BlurRampShape::Radial,
        _ => return Err("progressive-blur-unsupported-gradient"),
    };
    let from = gradient
        .get("from")
        .and_then(sketch_point)
        .ok_or("progressive-blur-endpoints-missing")?;
    let to = gradient
        .get("to")
        .and_then(sketch_point)
        .ok_or("progressive-blur-endpoints-missing")?;
    let stops = gradient
        .get("stops")
        .and_then(Value::as_array)
        .ok_or("progressive-blur-stops-missing")?;
    if !(2..=MAX_BLUR_STOPS).contains(&stops.len()) {
        return Err("progressive-blur-stop-count-outside-model");
    }
    let mut indexed = Vec::with_capacity(stops.len());
    for stop in stops {
        let offset = stop
            .get("position")
            .and_then(Value::as_f64)
            .filter(|offset| (0. ..=1.).contains(offset))
            .ok_or("progressive-blur-stop-offset-outside-unit-interval")?;
        let direct = stop.get("alpha").and_then(Value::as_f64);
        let color = stop.pointer("/color/alpha").and_then(Value::as_f64);
        let strength = match (direct, color) {
            (Some(left), Some(right)) if left != right => {
                return Err("progressive-blur-stop-alpha-conflict");
            }
            (Some(alpha), _) | (_, Some(alpha)) if (0. ..=1.).contains(&alpha) => alpha,
            _ => return Err("progressive-blur-stop-alpha-outside-unit-interval"),
        };
        indexed.push(BlurStop { offset, strength });
    }
    indexed.sort_by(|left, right| left.offset.total_cmp(&right.offset));
    let radius = match blur.get("radius") {
        None => 0.,
        Some(value) => value
            .as_f64()
            .filter(|r| (0. ..=1000.).contains(r))
            .ok_or("progressive-blur-radius-outside-model")?,
    };
    let size = size.ok_or("progressive-blur-needs-layer-bounds")?;
    let local = |point: [f64; 2]| [point[0] * size[0], point[1] * size[1]];
    let (start, end) = (local(from), local(to));
    if !start.iter().chain(&end).all(|value| value.abs() <= 1e7) {
        return Err("progressive-blur-endpoints-outside-model");
    }
    let ellipse = gradient
        .get("elipseLength")
        .and_then(Value::as_f64)
        .unwrap_or(0.);
    if !(0. ..=1e6).contains(&ellipse) {
        return Err("progressive-blur-ellipse-outside-model");
    }
    // Sketch evaluates the radius field even with only two stops. A constant
    // ramp still uses the progressive kernel's narrower support.
    Ok(SketchProgressiveBlur::Ramp(
        radius,
        GradientBlurParameters {
            start,
            end,
            start_count: 1.,
            end_count: 1.,
            smooth: true,
            sketch: Some(SketchBlurRamp {
                shape,
                ellipse,
                stops: indexed,
            }),
        },
    ))
}

fn sketch_progressive_note(blur: &Value, size: Option<[f64; 2]>) -> Option<&'static str> {
    sketch_progressive_blur(blur, size).err()
}

fn sketch_zoom_parameters(blur: &Value) -> Option<crate::zoom_blur::ZoomBlur> {
    let amount = match blur.get("radius") {
        None => 0.,
        Some(value) => value.as_f64()?,
    };
    let center = match blur.get("center") {
        None => [0.5, 0.5],
        Some(Value::String(value)) => {
            let inside = value.trim().strip_prefix('{')?.strip_suffix('}')?;
            let (x, y) = inside.split_once(',')?;
            [x.trim().parse().ok()?, y.trim().parse().ok()?]
        }
        Some(value) => [value.get("x")?.as_f64()?, value.get("y")?.as_f64()?],
    };
    let params = crate::zoom_blur::ZoomBlur { amount, center };
    params.validate().then_some(params)
}
fn modern_blur(mut blur: Value) -> Value {
    if let Some(object) = blur.as_object_mut() {
        object.entry("layeringType").or_insert(json!(0));
    }
    blur
}

// Native Custom Glass stores a unit depth, whereas our optical model uses
// document pixels. Anchor the portable preview at the two defaults (.5 and
// 8). The original native dictionary and the authored FD receipt are kept
// independently, including values outside this preview projection.
const SKETCH_GLASS_DEPTH_SCALE: f64 = 16.;
pub(crate) fn sketch_glass(blur: &Value, space: ColorSpace) -> Option<Effect> {
    let custom = blur.get("isCustomGlass").and_then(Value::as_bool) != Some(false);
    let number = |key: &str, default: f64, max: f64| {
        let v = match blur.get(key) {
            Some(v) => v.as_f64()?,
            None => default,
        };
        (v.is_finite() && (0. ..=max).contains(&v)).then_some(v)
    };
    let light = match blur.get("skipLightingEffects") {
        Some(v) => !v.as_bool()?,
        None => true,
    };
    let controls = if custom {
        crate::color_controls::ColorControls {
            space: Some(space),
            brightness: number("brightness", 1., 2.)? - 1.,
            saturation: number("saturation", 1., 2.)?,
            ..Default::default()
        }
    } else {
        crate::color_controls::ColorControls {
            space: Some(space),
            ..Default::default()
        }
    };
    let (depth, refraction, dispersion, light_intensity) = if custom {
        (
            number("depth", 0.5, 1.)? * SKETCH_GLASS_DEPTH_SCALE,
            number("distortion", 0.5, 1.)?,
            number("chromaticAberrationMultiplier", 0., 1.)?,
            if light { 0.5 } else { 0. },
        )
    } else {
        // Sketch 2025 default Liquid Glass (non-custom) uses balanced optical defaults.
        (
            0.5 * SKETCH_GLASS_DEPTH_SCALE,
            0.5,
            0.0,
            if light { 0.5 } else { 0. },
        )
    };
    Some(Effect {
        id: String::new(),
        kind: "glass".into(),
        visible: sketch_blur_enabled(blur),
        radius: number("radius", 0., 1000.)?,
        x: 0.,
        y: 0.,
        spread: 0.,
        color: "#000000".into(),
        opacity: 1.,
        blend: "normal".into(),
        amount: 0.,
        glass: Some(crate::scene::GlassParameters {
            depth,
            refraction,
            dispersion,
            bevel_size: None,
            splay: None,
            light_angle: 45.,
            light_intensity,
        }),
        color_controls: (!controls.is_identity()).then_some(controls),
        texture: None,
        noise: None,
        gradient_blur: None,
        inactive_gradient_blur: None,
        zoom_blur: None,
        motion_angle: 0.,
        motion_zoom_origin: None,
        show_shadow_behind_node: None,
        shadow_knockout: false,
        sketch_backdrop: true,
    })
}

fn sketch_blur_value(e: &Effect) -> Value {
    let [x, y] = e
        .zoom_blur
        .map(|zoom| zoom.center)
        .or(e.motion_zoom_origin)
        .unwrap_or([0.5, 0.5]);
    let mut value = json!({"_class":"blur","isEnabled":e.visible,
        "center": format!("{{{x}, {y}}}"),
        "motionAngle":if e.motion_angle == 0. { 0. } else { -e.motion_angle },
        "radius":e.zoom_blur.map_or(e.radius.max(0.),|z|z.amount),
        "saturation":e.color_controls.map_or(1.,|c|c.saturation),
        "type":match e.kind.as_str() {"background-blur"=>3,"motion-blur"=>1,"zoom-blur"=>2,_=>0}});
    if let Some(g) = &e.glass {
        value["type"] = json!(4);
        value["isCustomGlass"] = json!(true);
        value["brightness"] =
            json!((1. + e.color_controls.map_or(0., |c| c.brightness)).clamp(0., 2.));
        value["saturation"] = json!(e.color_controls.map_or(1., |c| c.saturation).clamp(0., 2.));
        value["depth"] = json!((g.depth / SKETCH_GLASS_DEPTH_SCALE).clamp(0., 1.));
        value["distortion"] = json!(g.refraction.clamp(0., 1.));
        value["chromaticAberrationMultiplier"] = json!(g.dispersion.clamp(0., 1.));
        value["skipLightingEffects"] = json!(g.light_intensity == 0.);
        value["isProgressive"] = json!(false);
    }
    value
}

fn modern_blurs(first: &Value, additional: Vec<Value>) -> Value {
    Value::Array(
        std::iter::once(modern_blur(first.clone()))
            .chain(additional)
            .collect(),
    )
}

// Patch only the modeled native controls that actually changed. In
// particular, editing frost must not quantize a small original unit depth or
// discard disabled effects and future optional native fields.
fn edited_glass_blurs(source: &Value, current: &[Effect]) -> Option<Vec<Value>> {
    let old: Vec<Effect> = serde_json::from_value(source.get("effects")?.clone()).ok()?;
    let current = blur_projection(current);
    if old.len() != current.len() {
        return None;
    }
    let mut parts = source.get("blurs")?.as_array()?.clone();
    let mut matched = parts
        .iter_mut()
        .filter(|b| sketch_blur_enabled(b) || b.get("type").and_then(Value::as_i64) == Some(4));
    for (before, after) in old.iter().zip(&current) {
        let raw = matched.next()?;
        if before == after {
            continue;
        }
        if before.glass.is_none() || after.glass.is_none() || raw["type"] != 4 {
            return None;
        }
        let baseline = sketch_blur_value(before);
        let update = sketch_blur_value(after);
        for (key, value) in update.as_object()? {
            if baseline.get(key) != Some(value) {
                raw[key] = value.clone();
            }
        }
    }
    if matched.next().is_some() {
        return None;
    }
    Some(parts)
}
// Old FD files may contain admitted paints in the former noise-retention
// list. Do not resurrect or duplicate those paints on compatibility export.
fn inactive_retained_noise(node: &Node, part: &Value, borders: bool) -> bool {
    if part.get("image").is_some() {
        return false;
    }
    match part.get("fillType").and_then(Value::as_u64).unwrap_or(0) {
        0 => part.get("color").is_some(),
        1..=3 => node
            .bindings
            .get(if borders {
                "sketchSourceStrokeGradients"
            } else {
                "sketchSourceGradients"
            })
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .and_then(|v| v.as_object().cloned())
            .is_some_and(|m| {
                part.get("gradient")
                    .is_some_and(|g| m.values().any(|v| v.get("gradient") == Some(g)))
            }),
        _ => false,
    }
}
fn copy_inactive_noise(source: &Value, target: Option<&mut Value>) {
    if let Some(target) = target.and_then(Value::as_object_mut) {
        for key in ["noiseIndex", "noiseIntensity", "noiseFillType"] {
            if let Some(value) = source.get(key) {
                target.insert(key.into(), value.clone());
            }
        }
    }
}
fn native_effect_projection(style: &Value) -> Value {
    json!({"blurs":sketch_blurs(style).into_iter().cloned().map(modern_blur).collect::<Vec<_>>(),"shadows":style.get("shadows"),"innerShadows":style.get("innerShadows"),"colorControls":style.get("colorControls")})
}

fn restored_effect_model(owner: &Value, style: &Value) -> Option<Vec<Effect>> {
    let receipt = owner.pointer("/userInfo/com.futureox.design-kernel/legacyEffectModel")?;
    if receipt.get("native") != Some(&native_effect_projection(style)) {
        return None;
    }
    let effects: Vec<Effect> = serde_json::from_value(receipt.get("effects")?.clone()).ok()?;
    (effects.len() <= 16 && effects.iter().all(|e| e.validate_material().is_ok()))
        .then_some(effects)
}

fn is_sketch_blur(effect: &Effect) -> bool {
    matches!(
        effect.kind.as_str(),
        "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur" | "background-blur" | "glass"
    )
}

fn blur_projection(effects: &[Effect]) -> Vec<Effect> {
    effects
        .iter()
        .filter(|effect| is_sketch_blur(effect))
        .cloned()
        .map(|mut effect| {
            effect.id.clear();
            effect
        })
        .collect()
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
fn repeated_archive_image_references_share_exact_encoded_bytes() {
    let mut image = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
        2,
        2,
        image::Rgba([16, 128, 240, 255]),
    ))
    .write_to(&mut image, image::ImageFormat::Png)
    .unwrap();
    let bytes = image.into_inner();
    let files = BTreeMap::from([("images/asset".into(), bytes.clone())]);
    let page = json!({"_class":"page","do_objectID":"p","name":"p","layers":[
        {"_class":"bitmap","do_objectID":"a","name":"a","frame":{"x":0,"y":0,"width":2,"height":2},"image":{"_ref":"asset"}},
        {"_class":"bitmap","do_objectID":"b","name":"b","frame":{"x":4,"y":0,"width":2,"height":2},"image":{"_ref":"images/asset"}}
    ]});
    let result = import_sketch_source_parts(
        &files,
        &json!({"version":136}),
        &json!({"pages":[{"_ref":"pages/p"}]}),
        &BTreeMap::from([("p".into(), page)]),
    )
    .unwrap();
    let a = result
        .document
        .nodes
        .values()
        .find(|n| n.name == "a")
        .unwrap()
        .fills[0]
        .image
        .as_ref()
        .unwrap();
    let b = result
        .document
        .nodes
        .values()
        .find(|n| n.name == "b")
        .unwrap()
        .fills[0]
        .image
        .as_ref()
        .unwrap();
    assert!(std::sync::Arc::ptr_eq(a, b));
    assert_eq!(a.as_ref(), image_data_uri(&bytes));
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
fn classic_tiff_bitmap_bytes_keep_a_tiff_data_uri() {
    let bytes = b"II*\x00\x08\x00\x00\x00".to_vec();
    assert!(image_data_uri(&bytes).starts_with("data:image/tiff;base64,"));
    assert_eq!(sniff_image_mime(b"MM\x00*"), "image/tiff");
    assert_eq!(sniff_image_mime(b"GIF89a"), "image/gif");
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
fn parsed_source_size_bound_falls_back_without_changing_escaped_entry_limit() {
    let pages = BTreeMap::from([(
        "p".into(),
        json!({"_class":"page","do_objectID":"p","name":"p","layers":[]}),
    )]);
    let mut document =
        json!({"pages":[{"_ref":"pages/p"}],"unknownSourceSizeProbe":"x".repeat(12*1024*1024)});
    assert!(source_size::upper_bound(&document, 64 * 1024 * 1024).is_some());
    assert!(
        import_sketch_source_parts(&BTreeMap::new(), &json!({"version":136}), &document, &pages)
            .is_ok()
    );
    // Eleven MiB of controls serialize beyond the unchanged64MiBentry cap.
    document["unknownSourceSizeProbe"] = json!("\0".repeat(11 * 1024 * 1024));
    assert!(
        import_sketch_source_parts(&BTreeMap::new(), &json!({"version":136}), &document, &pages)
            .is_err()
    );
    // The numeric bound can still overestimate an otherwise valid entry.
    // Keep the original exact-count fallback at the real admission boundary.
    document["unknownSourceSizeProbe"] = json!("");
    document["numberProbe"] = json!(0.5);
    let overhead = serde_json::to_vec(&document).unwrap().len();
    document["unknownSourceSizeProbe"] = json!("x".repeat(64 * 1024 * 1024 - overhead - 1));
    assert!(source_size::upper_bound(&document, 64 * 1024 * 1024).is_none());
    assert!(
        import_sketch_source_parts(&BTreeMap::new(), &json!({"version":136}), &document, &pages)
            .is_ok()
    );
}

/// Read the encoded extent without decoding/allocating the bitmap. Sampling
/// still uses the ordinary image admission and decoder in the renderer.
fn bitmap_extent(bytes: &[u8]) -> Option<[f64; 2]> {
    let (w, h) = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?
        .into_dimensions()
        .ok()?;
    (w > 0 && h > 0).then_some([f64::from(w), f64::from(h)])
}

/// Sketch has one uniform tile scale; independent axes, offsets and stagger
/// remain separate kernel features and cannot be silently flattened into it.
fn sketch_pattern_scale(paint: &Paint, extent: Option<[f64; 2]>) -> Option<f64> {
    let tile = paint.tile.as_ref().filter(|tile| tile.is_active())?;
    if tile.mode != crate::pattern_fill::GRID
        || tile.offset != [0., 0.]
        || tile
            .alignment
            .iter()
            .any(|a| a != crate::pattern_fill::ALIGN_START)
        || paint.transform.is_some_and(|t| t != Transform::default())
    {
        return None;
    }
    if tile.size == [0., 0.] {
        return Some(1.);
    }
    let extent = extent?;
    let size = tile.resolve(extent);
    let x = size[0] / extent[0];
    let y = size[1] / extent[1];
    (x.is_finite() && x > 0. && (x - y).abs() <= x.abs().max(y.abs()) * 8. * f64::EPSILON)
        .then_some(x)
}

fn kind_for_class(class: &str) -> &'static str {
    match class {
        "artboard" | "frame" | "canvasFrame" => "frame",
        "symbolMaster" => "frame",
        "group" | "shapeGroup" | "symbolInstance" => "group",
        "rectangle" => "rect",
        "oval" => "ellipse",
        "star" => "star",
        "polygon" | "triangle" => "polygon",
        "shapePath" | "shape" | "customShape" => "path",
        "text" => "text",
        "bitmap" => "image",
        "slice" => "slice",
        "hotspot" => "rectangle", // Paintless hit region; prototype actions use the shared player.
        _ => "group",
    }
}

/// Images already admitted and owned by the native Sketch source session.
#[cfg(not(target_arch = "wasm32"))]
pub fn source_bitmap_upright(exif: &[u8]) -> std::result::Result<bool, String> {
    Ok(crate::image_color::exif_orientation(exif)? == image::metadata::Orientation::NoTransforms)
}
pub type SourceBitmapRefs = BTreeMap<String, (std::sync::Arc<str>, [u32; 2])>;

#[derive(Clone, Copy)]
struct SketchParentFrame {
    size: [f64; 2],
    native: bool,
    symbol: bool,
}

struct Importer<'a> {
    source_bitmaps: &'a SourceBitmapRefs,
    image_sources: std::cell::RefCell<std::collections::HashMap<&'a str, std::sync::Arc<str>>>,
    available_fonts: std::collections::BTreeSet<String>,
    font_postscripts: BTreeMap<String, String>,
    opentype_receipt_bytes: usize,
    color_space: ColorSpace,
    files: &'a BTreeMap<String, Vec<u8>>,
    shared_paint_sources: BTreeMap<&'a str, &'a Value>,
    shared_text_fonts: BTreeMap<&'a str, &'a Value>,
    futureox_archive: bool,
    native_archive: bool,
    ghent_symbols: bool,
    legacy_transparent_artboards: bool,
    nodes: BTreeMap<String, Node>,
    ruler_data: Map<String, Value>,
    identities: SketchIdentities<'a>,
    /// do_objectID → kernel id (prototype flow destinations address the
    /// archived UUID, not our restored original id).
    uuids: BTreeMap<String, String>,
    /// (kernel id, raw flow payload) for layers carrying prototype flows.
    flows: Vec<(String, Value)>,
    /// Visibility uses its own trigger mask, independent of the navigation flow.
    visibility: Vec<(String, u8, u8)>,
    /// Node ids whose interactions came from the userInfo payload verbatim
    /// (they must not be double-mapped from a native flow dict).
    has_user_prototype: std::collections::HashSet<String>,
    /// Native isFlowHome flags in archive order across the imported pages.
    flow_homes: Vec<String>,
}

impl<'a> Importer<'a> {
    fn source_bitmap(&self, reference: &str) -> Option<&(std::sync::Arc<str>, [u32; 2])> {
        self.source_bitmaps
            .get(reference)
            .or_else(|| self.source_bitmaps.get(&format!("images/{reference}")))
    }
    fn pattern_size(&self, part: &Value) -> Option<[f64; 2]> {
        let scale = part
            .get("patternTileScale")
            .and_then(Value::as_f64)
            .unwrap_or(1.);
        if !scale.is_finite() || scale <= 0. {
            return None;
        }
        if scale == 1. {
            return Some([0., 0.]);
        }
        let reference = part.pointer("/image/_ref")?.as_str()?;
        let extent = if let Some((_, dims)) = self.source_bitmap(reference) {
            dims.map(f64::from)
        } else {
            let bytes = self
                .files
                .get(&format!("images/{reference}"))
                .or_else(|| self.files.get(reference))?;
            bitmap_extent(bytes)?
        };
        let size = extent.map(|value| value * scale);
        size.iter()
            .all(|v| v.is_finite() && *v > 0. && *v <= 1e7)
            .then_some(size)
    }
    fn rehydrate_userinfo_archive_images(&self, value: &mut Value) {
        match value {
            Value::String(s) if s.starts_with("sketch-archive://") => {
                let reference = s.trim_start_matches("sketch-archive://");
                if let Some(uri) = self.image_ref(&json!({ "image": { "_ref": reference } })) {
                    *s = uri.to_string();
                }
            }
            Value::Array(items) => {
                for item in items {
                    self.rehydrate_userinfo_archive_images(item);
                }
            }
            Value::Object(map) => {
                for val in map.values_mut() {
                    self.rehydrate_userinfo_archive_images(val);
                }
            }
            _ => {}
        }
    }

    fn image_ref(&self, layer: &Value) -> Option<std::sync::Arc<str>> {
        let reference = layer.get("image").and_then(|i| i.get("_ref"))?.as_str()?;
        if let Some((uri, _)) = self.source_bitmap(reference) {
            return Some(uri.clone());
        }
        let (key, bytes) = self
            .files
            .get_key_value(&format!("images/{reference}"))
            .or_else(|| self.files.get_key_value(reference))?;
        // The same immutable archive asset is often painted by many layers.
        // Encode it once; each node still owns the complete original data URI.
        Some(
            self.image_sources
                .borrow_mut()
                .entry(key.as_str())
                .or_insert_with(|| std::sync::Arc::from(image_data_uri(bytes)))
                .clone(),
        )
    }

    /// Whether `paint_part` would admit this part, checked without building
    /// the paint (no base64 data-URI pass) so fidelity scans stay cheap on
    /// large archives. Mirrors `paint_part`'s admission branches exactly.
    fn part_admitted(&self, part: &Value) -> bool {
        if !bool_at(part, "isEnabled") {
            return false;
        }
        let fill_type = part.get("fillType").and_then(Value::as_u64).unwrap_or(0);
        match fill_type {
            0 if part.get("image").is_some() => self.image_resolves(part),
            0 => part.get("color").is_some(),
            1..=3 => part
                .get("gradient")
                .map(|g| {
                    g.get("gradientType")
                        .and_then(Value::as_u64)
                        .unwrap_or(fill_type - 1)
                        <= 2
                })
                .unwrap_or(false),
            4 => self.image_resolves(part),
            _ => false,
        }
    }

    fn image_resolves(&self, part: &Value) -> bool {
        part.get("image")
            .and_then(|i| i.get("_ref"))
            .and_then(Value::as_str)
            .map(|r| {
                self.source_bitmap(r).is_some()
                    || self.files.contains_key(&format!("images/{r}"))
                    || self.files.contains_key(r)
            })
            .unwrap_or(false)
    }

    /// One archived fill/border part → kernel paint (shared by layer styles
    /// and the document-level shared style containers).
    fn paint_part(
        &self,
        part: &Value,
        base_opacity: f64,
        blend: &str,
        size: [f64; 2],
        is_border: bool,
    ) -> Option<Paint> {
        let (part_opacity, part_blend) = blend_of(part);
        let base_opacity = base_opacity * part_opacity;
        let blend = if part
            .get("contextSettings")
            .and_then(|v| v.get("blendMode"))
            .is_some()
        {
            part_blend.as_str()
        } else {
            blend
        };
        let fill_type = part.get("fillType").and_then(Value::as_u64).unwrap_or(0);
        // Pattern placement follows the archived `patternFillType`
        // (Tile=0/Fill=1/Stretch=2/Fit=3, official file-format enum):
        // Fill keeps aspect while covering (cover), Stretch distorts
        // (stretch), Fit letterboxes (contain), Tile repeats at the image's
        // native cell period multiplied by patternTileScale. The existing
        // authored tile size drives CPU, GPU, SVG and Inspector edits alike.
        let image_paint = |part: &Value| {
            self.image_ref(part).map(|uri| {
                let mut p = blank_paint("image");
                p.image = Some(uri.into());
                match part.get("patternFillType").and_then(Value::as_i64) {
                    Some(2) => p.fit = "stretch".into(),
                    Some(3) => p.fit = "contain".into(),
                    Some(0) => {
                        p.tile = Some(crate::pattern_fill::PatternTile {
                            mode: crate::pattern_fill::GRID.into(),
                            size: self.pattern_size(part).unwrap_or([0., 0.]),
                            offset: [0., 0.],
                            alignment: [
                                crate::pattern_fill::ALIGN_START.into(),
                                crate::pattern_fill::ALIGN_START.into(),
                            ],
                            ..crate::pattern_fill::PatternTile::native()
                        })
                    }
                    // 1 (Fill) is the kernel image-paint default (cover)
                    _ => {}
                }
                p.opacity = base_opacity;
                p.blend = blend.into();
                p
            })
        };
        let mut paint = match fill_type {
            0 => {
                // image (pattern) fills carry fillType 0 + an image ref in real files
                if part.get("image").is_some() {
                    image_paint(part)
                } else {
                    part.get("color").map(|c| {
                        if is_border {
                            return solid_paint(c, base_opacity, blend, self.color_space);
                        }
                        // Sketch stores the solid fill's opacity in its color.
                        // Put it on the editable opacity control, with straight RGB.
                        let alpha = color_alpha(c);
                        let mut paint = solid_paint(c, alpha, blend, self.color_space);
                        if alpha != 1. {
                            paint.color = sketch_css_color(c, self.color_space, 1.);
                        }
                        paint
                    })
                }
            }
            1..=3 => part.get("gradient").and_then(|g| {
                let mut p = gradient_paint(g, fill_type, size, self.color_space)?;
                p.blend = blend.into();
                p.opacity *= base_opacity;
                Some(p)
            }),
            4 => image_paint(part),
            _ => None,
        }?;
        paint.visible = bool_at(part, "isEnabled");
        Some(paint)
    }

    fn paints(&self, style: &Value, key: &str, size: [f64; 2]) -> Vec<Paint> {
        self.paint_sources(style, key, size)
            .into_iter()
            .map(|(_, paint)| paint)
            .collect()
    }

    fn paint_sources<'b>(
        &self,
        style: &'b Value,
        key: &str,
        size: [f64; 2],
    ) -> Vec<(&'b Value, Paint)> {
        let mut out = Vec::new();
        let Some(parts) = style.get(key).and_then(Value::as_array) else {
            return out;
        };
        for part in parts {
            // The node owns the layer context; never multiply it in a paint.
            if let Some(paint) = self.paint_part(part, 1., "normal", size, false) {
                out.push((part, paint));
            }
        }
        out
    }

    fn strokes(&self, style: &Value, size: [f64; 2], lossy: &mut Vec<String>) -> Vec<Stroke> {
        self.stroke_sources(style, size, lossy)
            .into_iter()
            .map(|(_, stroke)| stroke)
            .collect()
    }

    fn stroke_sources<'b>(
        &self,
        style: &'b Value,
        size: [f64; 2],
        lossy: &mut Vec<String>,
    ) -> Vec<(&'b Value, Stroke)> {
        // Dash/cap/join live on the style's borderOptions (one set shared by
        // every border, per the archived schema); the endpoint markers ride
        // the same shared options, so every border inherits them.
        let options = style.get("borderOptions").unwrap_or(&Value::Null);
        let dash = options
            .get("dashPattern")
            .and_then(Value::as_array)
            .map(|parts| {
                parts
                    .iter()
                    .filter_map(Value::as_f64)
                    .filter(|v| *v > 0.)
                    .map(|v| format!("{v}"))
                    .collect::<Vec<_>>()
                    .join(",")
            })
            .unwrap_or_default();
        let cap = match options.get("lineCapStyle").and_then(Value::as_i64) {
            Some(1) => "round",
            Some(2) => "square",
            _ => "butt",
        };
        let join = match options.get("lineJoinStyle").and_then(Value::as_i64) {
            Some(1) => "round",
            Some(2) => "bevel",
            _ => "miter",
        };
        let start_marker = options
            .get("startMarkerType")
            .and_then(Value::as_i64)
            .map(|code| marker_of(code, lossy))
            .unwrap_or_default();
        let end_marker = options
            .get("endMarkerType")
            .and_then(Value::as_i64)
            .map(|code| marker_of(code, lossy))
            .unwrap_or_default();
        let miter_limit = sketch_style_miter_limit(style, lossy);
        let mut out = Vec::new();
        let Some(parts) = style.get("borders").and_then(Value::as_array) else {
            return out;
        };
        for part in parts {
            // A border has the same paint carrier as a fill. Its `color`
            // can be an unused black fallback while fillType selects a gradient.
            let Some(mut paint) = self.paint_part(part, 1., "normal", size, true) else {
                continue;
            };
            paint.id = String::new();
            let side_weights = sketch_border_weights(part).unwrap_or_else(|note| {
                lossy.push(note.into());
                None
            });
            out.push((
                part,
                Stroke {
                    side_weights,
                    start_marker,
                    end_marker,
                    id: String::new(),
                    paint,
                    width: f64_at(part, "thickness").max(0.),
                    align: match part.get("position").and_then(Value::as_i64).unwrap_or(0) {
                        1 => "inside",
                        2 => "outside",
                        _ => "center",
                    }
                    .into(),
                    cap: cap.into(),
                    join: join.into(),
                    miter_limit,
                    dash: dash.clone(),
                    dash_offset: 0.,
                    center_dashes: sketch_center_dashes(options),
                    visible: bool_at(part, "isEnabled"),
                    width_profile: Vec::new(),
                },
            ));
        }
        out
    }

    fn effects(
        &self,
        style: &Value,
        allow_color_controls: bool,
        size: Option<[f64; 2]>,
        skip_legacy_group_blur: bool,
    ) -> Vec<Effect> {
        let mut out = Vec::new();
        let mut push_shadow = |parts: Option<&Vec<Value>>, inner: bool| {
            if let Some(parts) = parts {
                let ordered: Vec<&Value> = if inner {
                    parts.iter().collect()
                } else {
                    parts.iter().rev().collect()
                };
                for part in ordered {
                    out.push(Effect {
                        id: String::new(),
                        kind: if inner { "inner-shadow" } else { "shadow" }.into(),
                        visible: bool_at(part, "isEnabled"),
                        radius: f64_at(part, "blurRadius"),
                        x: f64_at(part, "offsetX"),
                        y: f64_at(part, "offsetY"),
                        spread: f64_at(part, "spread"),
                        color: part
                            .get("color")
                            .map(color_hex)
                            .unwrap_or_else(|| "#000000".into()),
                        // shadow alpha lives in the archived color payload
                        opacity: part.get("color").map(color_alpha).unwrap_or(1.),
                        blend: "normal".into(),
                        amount: 0.,
                        glass: None,
                        texture: None,
                        noise: None,
                        gradient_blur: None,
                        inactive_gradient_blur: None,
                        show_shadow_behind_node: None,
                        shadow_knockout: !inner,
                        sketch_backdrop: false,
                        color_controls: None,
                        zoom_blur: None,
                        motion_angle: 0.,
                        motion_zoom_origin: None,
                    });
                }
            }
        };
        push_shadow(style.get("shadows").and_then(Value::as_array), false);
        push_shadow(style.get("innerShadows").and_then(Value::as_array), true);
        for blur in sketch_blurs(style)
            .into_iter()
            .filter(|_| !skip_legacy_group_blur)
        {
            let enabled = sketch_blur_enabled(blur);
            let blur_type = blur.get("type").and_then(Value::as_i64);
            let motion_or_zoom = matches!(blur_type, Some(1 | 2));
            let is_glass = blur_type == Some(4);
            let retained = (motion_or_zoom || is_glass)
                && (blur.get("isEnabled").and_then(Value::as_bool) == Some(false)
                    || blur.get("isEnabled").and_then(Value::as_u64) == Some(0));
            if !enabled && !retained {
                continue;
            }
            if is_glass {
                if let Some(effect) = sketch_glass(blur, self.color_space) {
                    out.push(effect);
                }
                continue;
            }
            if motion_or_zoom
                || sketch_progressive_enabled(blur)
                || f64_at(blur, "radius") > 0.
                || (blur.get("type").and_then(Value::as_i64) == Some(3)
                    && blur.get("saturation").and_then(Value::as_f64).unwrap_or(1.) != 1.)
            {
                let kind = match blur.get("type").and_then(Value::as_i64).unwrap_or(0) {
                    0 => Some("gaussian-blur"),
                    1 => Some("motion-blur"),
                    2 => Some("zoom-blur"),
                    3 => Some("background-blur"),
                    _ => None,
                };
                if let Some(kind) = kind {
                    let zoom_blur = if kind == "zoom-blur" {
                        sketch_zoom_parameters(blur)
                    } else {
                        None
                    };
                    if kind == "zoom-blur" && zoom_blur.is_none() {
                        continue;
                    }
                    let mut radius = if kind == "zoom-blur" {
                        0.
                    } else {
                        f64_at(blur, "radius")
                    };
                    let mut gradient_blur = None;
                    if matches!(kind, "background-blur" | "gaussian-blur") {
                        match sketch_progressive_blur(blur, size) {
                            Ok(SketchProgressiveBlur::Ramp(value, params)) => {
                                radius = value;
                                gradient_blur = Some(params);
                            }
                            Ok(SketchProgressiveBlur::NotProgressive) | Err(_) => {}
                        }
                    }
                    out.push(Effect {
                        id: String::new(),
                        kind: kind.into(),
                        visible: enabled,
                        radius,
                        x: 0.,
                        y: 0.,
                        spread: 0.,
                        color: "#000000".into(),
                        opacity: 1.,
                        blend: "normal".into(),
                        amount: 0.,
                        glass: None,
                        texture: None,
                        noise: None,
                        sketch_backdrop: kind == "background-blur"
                            && (!sketch_progressive_enabled(blur)
                                || gradient_blur
                                    .as_ref()
                                    .is_some_and(|ramp| ramp.sketch.is_some())),
                        gradient_blur,
                        inactive_gradient_blur: None,
                        show_shadow_behind_node: None,
                        shadow_knockout: false,
                        color_controls: (kind == "background-blur")
                            .then(|| crate::color_controls::ColorControls {
                                space: Some(self.color_space),
                                saturation: blur
                                    .get("saturation")
                                    .and_then(Value::as_f64)
                                    .unwrap_or(1.),
                                ..Default::default()
                            })
                            .filter(|c| c.validate() && !c.is_identity()),
                        zoom_blur,
                        // Sketch stores this angle in a y-up coordinate system.
                        motion_angle: if matches!(kind, "motion-blur" | "zoom-blur") {
                            let angle = -f64_at(blur, "motionAngle");
                            if angle.abs() <= 1e7 { angle } else { 0. }
                        } else {
                            0.
                        },
                        motion_zoom_origin: if kind == "motion-blur" {
                            sketch_zoom_parameters(blur)
                                .map(|params| params.center)
                                .filter(|center| *center != [0.5, 0.5])
                        } else {
                            None
                        },
                    });
                }
            }
        }
        if let Some(controls) = style
            .get("colorControls")
            .filter(|c| allow_color_controls && bool_at(c, "isEnabled"))
        {
            let controls = crate::color_controls::ColorControls {
                space: Some(self.color_space),
                brightness: f64_at(controls, "brightness"),
                contrast: controls
                    .get("contrast")
                    .and_then(Value::as_f64)
                    .unwrap_or(1.),
                saturation: controls
                    .get("saturation")
                    .and_then(Value::as_f64)
                    .unwrap_or(1.),
                hue: f64_at(controls, "hue"),
            };
            if controls.validate() {
                out.push(Effect {
                    id: String::new(),
                    kind: "color-controls".into(),
                    visible: true,
                    radius: 0.,
                    x: 0.,
                    y: 0.,
                    spread: 0.,
                    color: "#000000".into(),
                    opacity: 1.,
                    blend: "normal".into(),
                    amount: 0.,
                    glass: None,
                    texture: None,
                    noise: None,
                    gradient_blur: None,
                    inactive_gradient_blur: None,
                    show_shadow_behind_node: None,
                    shadow_knockout: false,
                    sketch_backdrop: false,
                    color_controls: Some(controls),
                    zoom_blur: None,
                    motion_angle: 0.,
                    motion_zoom_origin: None,
                });
            }
        }
        out
    }

    fn layer(&mut self, layer: &Value, inside_artboard: bool, stack_item: bool) -> String {
        self.layer_in_library(layer, inside_artboard, stack_item, None, None)
    }

    fn layer_in_library(
        &mut self,
        layer: &Value,
        inside_artboard: bool,
        stack_item: bool,
        library_copy: Option<&str>,
        parent_frame: Option<SketchParentFrame>,
    ) -> String {
        let class = match layer
            .get("_class")
            .and_then(Value::as_str)
            .unwrap_or("group")
        {
            "MSImmutableHotspotLayer" => "hotspot",
            class => class,
        };
        let native = native_id(layer);
        let source_id = if library_copy.is_some() {
            // Library embeddings can legitimately reuse native IDs from page masters.
            original_id(layer).or(native)
        } else {
            self.identities.resolve(layer, native)
        }
        .map(str::to_owned)
        .unwrap_or_else(|| format!("sketch-{}/{}", class, self.nodes.len()));
        // A library embed can reuse the page master's object IDs, including
        // descendants, while binding instances through a distinct symbol ID.
        let renamed = library_copy
            .filter(|_| self.nodes.contains_key(&source_id))
            .map(|copy| {
                (0..)
                    .map(|attempt| sketch_id(&format!("{copy}/{source_id}/{attempt}")))
                    .find(|candidate| !self.nodes.contains_key(candidate))
                    .expect("unclaimed library layer ID")
            });
        let id = renamed.as_ref().unwrap_or(&source_id).clone();
        let clipping = layer.get("clippingBehavior").and_then(Value::as_i64);
        let behavior = layer.get("groupBehavior").and_then(Value::as_i64);
        // Pre-Frames artboards and Symbol sources have their own layer classes.
        // A plain group can retain clippingBehavior=1 without clipping its children.
        let modern_frame = class == "group" && matches!(behavior, Some(1 | 2));
        let is_section = class == "group" && matches!(behavior, Some(3 | 4));
        let kind = if is_section {
            "section"
        } else if modern_frame {
            "frame"
        } else {
            kind_for_class(class)
        };
        let mut node = crate::facet::sample_node(&id, kind);
        if renamed.is_some() {
            let wire = layer
                .get("do_objectID")
                .and_then(Value::as_str)
                .unwrap_or(&source_id);
            node.bindings
                .insert("sketchLayerFromLibraryObjectID".into(), wire.into());
        }
        node.graphic =
            kind == "frame" && layer.get("groupBehavior").and_then(Value::as_i64) == Some(2);
        node.sketch_template =
            kind == "frame" && class != "symbolMaster" && bool_at(layer, "isTemplate");
        if kind == "frame" {
            let wire_id = sketch_id(&id);
            node.guides =
                crate::sketch::rulers::import(&mut node, &wire_id, layer, &mut self.ruler_data)
                    .into_iter()
                    .collect();
            // Artboards and Frames clip by default. Symbol masters only clip
            // when explicitly enabled. This is separate from sibling masks.
            node.clip = match clipping {
                Some(1) => true,
                Some(2) => false,
                _ => class != "symbolMaster",
            };
            // Sketch's "Include fill in exports" is independent of the fill
            // rendered on the canvas or inside a parent frame.
            if matches!(
                layer.get("includeBackgroundColorInExport"),
                Some(Value::Bool(false))
            ) || layer
                .get("includeBackgroundColorInExport")
                .and_then(Value::as_u64)
                == Some(0)
            {
                node.bindings
                    .insert("sketchOmitFrameFillInExport".into(), "true".into());
            }
        }
        // Import-side degradation ledger (mirror of the exporter's userInfo
        // lossy list, surfaced through bindings like figUntranslated).
        let mut import_lossy: Vec<String> = Vec::new();
        if !matches!(
            class,
            "artboard"
                | "frame"
                | "canvasFrame"
                | "symbolMaster"
                | "group"
                | "shapeGroup"
                | "symbolInstance"
                | "rectangle"
                | "oval"
                | "star"
                | "polygon"
                | "triangle"
                | "shapePath"
                | "shape"
                | "text"
                | "bitmap"
                | "slice"
                | "hotspot"
        ) {
            node.bindings.insert(
                "interopLimited".into(),
                format!("sketch-unknown-layer-class:{class}"),
            );
        }
        node.name = layer
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .into();
        node.visible = layer
            .get("isVisible")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        node.locked = bool_at(layer, "isLocked");
        let frame = layer.get("frame").unwrap_or(&Value::Null);
        node.constrain_proportions = bool_at(&frame, "constrainProportions");
        node.width = f64_at(&frame, "width").max(0.);
        node.height = f64_at(&frame, "height").max(0.);
        let x = f64_at(&frame, "x");
        let y = f64_at(&frame, "y");
        node.transform = Transform([1., 0., 0., 1., x, y]);
        let rotation = f64_at(layer, "rotation");
        let flip = [
            bool_at(layer, "isFlippedHorizontal"),
            bool_at(layer, "isFlippedVertical"),
        ];
        if rotation != 0. || flip.iter().any(|v| *v) {
            node.transform = layer_transform([x, y, node.width, node.height], rotation, flip);
            node.bindings.insert(
                "sketchSourceTransform".into(),
                json!({
                    "frame": [x,y,node.width,node.height], "rotation":rotation,
                    "flip":flip, "matrix":node.transform.0,
                })
                .to_string(),
            );
        }

        let style = layer.get("style").unwrap_or(&Value::Null);
        // An overlay backdrop lives beside the frame's ordinary fill and
        // blur in the archive. It is only drawn in prototype playback.
        let mut backdrop = Map::new();
        let mut visual_style = std::borrow::Cow::Borrowed(style);
        if kind == "frame" && layer["presentationStyle"] == 1 {
            for (field, name) in [("fills", "fill"), ("blurs", "blur")] {
                if let Some(items) = style[field].as_array()
                    && let Some(i) = items.iter().position(|item| item["layeringType"] == 2)
                {
                    let part = visual_style.to_mut()[field]
                        .as_array_mut()
                        .unwrap()
                        .remove(i);
                    backdrop.insert(name.into(), part);
                }
            }
        }
        let style = visual_style.as_ref();
        if (kind == "frame"
            || class == "symbolInstance"
                && sketch_bool(style.pointer("/corners/prefersConcentric")) == Some(true))
            && let Some(receipt) = sketch_container_corners(&mut node, style, &mut import_lossy)
        {
            node.bindings
                .insert("sketchContainerCorners".into(), receipt.to_string());
        }
        if let Some(fade) = sketch_fade(style) {
            node.sketch_fade = crate::sketch_fade::Fade::read(&fade);
            node.bindings.insert(SKETCH_FADE.into(), fade.to_string());
        }
        if !style.is_null() {
            if ["fills", "borders"].iter().any(|key| {
                style
                    .get(key)
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .any(|part| {
                        matches!(
                            part.pointer("/contextSettings/blendMode")
                                .and_then(Value::as_u64),
                            Some(16 | 17)
                        )
                    })
            }) {
                import_lossy.push(
                    "plus-blend-native-roundtrip-preserved-portable-compositing-differs".into(),
                );
            }
            let size = [node.width, node.height];
            let mut fills = self.paint_sources(style, "fills", size);
            if class != "symbolInstance" {
                extended_fills::capture(&mut node, &mut fills, self.color_space);
            }
            let source_gradients: BTreeMap<String, Value> = fills
                .iter()
                .enumerate()
                .filter_map(|(index, (part, paint))| {
                    part.get("gradient")
                        .filter(|_| part.get("fillType").and_then(Value::as_u64) == Some(1))
                        .map(|gradient| {
                            (
                                index.to_string(),
                                json!({"gradient":gradient,"paint":paint}),
                            )
                        })
                })
                .collect();
            if !source_gradients.is_empty() {
                node.bindings.insert(
                    "sketchSourceGradients".into(),
                    json!(source_gradients).to_string(),
                );
            }
            if class == "shapePath"
                && let [(part, paint)] = fills.as_slice()
                && part.get("fillType").and_then(Value::as_u64) == Some(4)
                && part.get("patternFillType").and_then(Value::as_i64) == Some(1)
                && paint.kind == "image"
                && paint.fit == "cover"
            {
                node.bindings
                    .insert("sketchSourceCoverImageFill".into(), "true".into());
            }
            node.fills = fills.into_iter().map(|(_, paint)| paint).collect();
            let borders = self.stroke_sources(style, size, &mut import_lossy);
            let border_gradients: BTreeMap<String, Value> = borders
                .iter()
                .map(|(part, stroke)| (*part, &stroke.paint))
                .enumerate()
                .filter_map(|(index, (part, paint))| {
                    part.get("gradient")
                        .filter(|_| matches!(paint.kind.as_str(), "linear" | "radial" | "angular"))
                        .map(|gradient| {
                            (
                                index.to_string(),
                                json!({"gradient":gradient,"paint":paint,"size":size}),
                            )
                        })
                })
                .collect();
            if !border_gradients.is_empty() {
                node.bindings.insert(
                    "sketchSourceStrokeGradients".into(),
                    json!(border_gradients).to_string(),
                );
            }
            node.strokes = borders.into_iter().map(|(_, stroke)| stroke).collect();
            let inactive_group_blur = legacy_sketch_group_blur(layer, style);
            node.effects = self.effects(
                style,
                true,
                Some([node.width, node.height]),
                inactive_group_blur,
            );
            // Our historical blur radius remains a different authored model.
            // Restore only while the native effect fields still match exactly;
            // a subsequent native Sketch edit must supersede this receipt.
            if let Some(effects) = restored_effect_model(layer, &style) {
                if layer
                    .pointer("/userInfo/com.futureox.design-kernel/legacyEffectModel/portableZoom")
                    .and_then(Value::as_bool)
                    == Some(true)
                    && effects.iter().any(|effect| effect.zoom_blur.is_some())
                {
                    node.bindings
                        .insert("sketchPortableZoomBlur".into(), "true".into());
                }
                node.effects = effects;
            }

            let source_blurs = sketch_blurs(&style);
            if source_blurs
                .iter()
                .any(|b| sketch_blur_enabled(b) || f64_at(b, "radius") > 0. || b["type"] == 4)
            {
                node.bindings.insert(
                    "sketchSourceBlur".into(),
                    json!({
                        "blur":source_blurs.first(), "blurs":style.get("blurs"),
                        "effects":blur_projection(&node.effects),
                    })
                    .to_string(),
                );
                for blur in source_blurs
                    .iter()
                    .filter(|b| !inactive_group_blur && sketch_blur_enabled(b))
                {
                    if let Some(note) =
                        sketch_progressive_note(blur, Some([node.width, node.height]))
                    {
                        import_lossy.push(note.into());
                    }
                    match blur.get("type").and_then(Value::as_i64).unwrap_or(0) {
                        2 if sketch_zoom_parameters(blur).is_none() => {
                            import_lossy.push("zoom-blur-invalid-parameters;source-retained".into())
                        }
                        0 | 1 | 2 | 3 => {}
                        4 if sketch_glass(blur, self.color_space).is_some() => import_lossy.push(
                            "glass-portable-optics-projection;native-parameters-retained".into(),
                        ),
                        4 => import_lossy
                            .push("glass-parameters-not-modeled;source-blur-retained".into()),
                        _ => import_lossy
                            .push("unknown-blur-type-not-modeled;source-blur-retained".into()),
                    }
                    if blur
                        .get("layeringType")
                        .and_then(Value::as_i64)
                        .unwrap_or(0)
                        != 0
                    {
                        import_lossy
                            .push("blur-layering-type-not-modeled;source-blur-retained".into());
                    }
                }
                if source_blurs
                    .iter()
                    .filter(|b| bool_at(b, "isEnabled"))
                    .count()
                    > 1
                {
                    import_lossy
                        .push("multiple-native-blurs-portable-order;source-blurs-retained".into());
                }
                if node.effects.iter().any(|e| {
                    matches!(
                        e.kind.as_str(),
                        "gaussian-blur" | "motion-blur" | "zoom-blur"
                    )
                }) {
                    import_lossy
                        .push("native-blur-portable-kernel;native-pixels-not-identical".into());
                }
            }
            let (opacity, blend) = blend_of(&style);
            node.opacity = opacity;
            node.blend = blend;
            // P1-6: shared style reference survives as a style_ref
            if let Some(shared) = layer
                .get("sharedStyleID")
                .or_else(|| style.get("sharedStyleID"))
                .and_then(Value::as_str)
            {
                node.style_refs
                    .insert("sketchSharedStyleID".into(), shared.into());
                node.sketch_layer_style_overridden = self.shared_paint_sources.get(shared).is_some_and(|definition| {
                    if matches!(node.kind.as_str(), "frame" | "rectangle")
                        && shared_corners::local_override(definition, style)
                    {
                        return true;
                    }
                    if self.futureox_archive {
                        // Older Futureox exports wrote authored fallback fills even for live links.
                        return layer.pointer("/userInfo/com.futureox.design-kernel/sketchLayerStyleOverridden")
                            .and_then(Value::as_bool) == Some(true);
                    }
                    style.get("fills").filter(|fills| fills.is_array()).is_some_and(|fills| {
                        // Project both sides at this layer's dimensions, including radial fills.
                        definition.get("fills") != Some(fills) && self.paints(definition, "fills", size) != node.fills
                    })
                });
            }
        }
        // P0-4: adaptable colors / swatch references on this layer's style
        // (slot grammar documented at adaptable_collect_style), plus the
        // updatableColors recolor markers on the style and the layer.
        if !style.is_null() {
            let mut fidelity = Vec::new();
            adaptable_collect_style(&style, &mut fidelity);
            if let Some(updatable) = style.get("updatableColors") {
                fidelity.push((
                    "sketchAdaptableColor.styleUpdatableColors".into(),
                    serde_json::to_string(updatable).unwrap_or_default(),
                ));
            }
            for (key, value) in fidelity {
                node.bindings.insert(key, value);
            }
        }
        if let Some(updatable) = layer.get("updatableColors") {
            node.bindings.insert(
                "sketchAdaptableColor.updatableColors".into(),
                serde_json::to_string(updatable).unwrap_or_default(),
            );
        }
        // Modern noise presets are image/pattern fills. An unused legacy
        // noiseIndex on an otherwise admitted paint must not splice a second
        // fill on export. Only genuinely unmodeled parts need raw retention.
        // Only unresolved/invalid bitmap extents retain an unmodeled scale.
        if !style.is_null() {
            let mut noise = Map::new();
            let mut inactive_noise = Map::new();
            let mut pattern_scale = Map::new();
            for parts_key in ["fills", "borders"] {
                let mut admitted = 0usize;
                let mut dropped = 0usize;
                let Some(parts) = style.get(parts_key).and_then(Value::as_array) else {
                    continue;
                };
                for part in parts {
                    let admitted_part = self.part_admitted(part);
                    let is_noise = bool_at(part, "isEnabled")
                        && !admitted_part
                        && part.get("image").is_none()
                        && (part.get("noiseIndex").and_then(Value::as_u64).unwrap_or(0) != 0
                            || !matches!(
                                part.get("fillType").and_then(Value::as_u64).unwrap_or(0),
                                0..=3
                            ));
                    if is_noise {
                        noise.insert(format!("{parts_key}-{}", admitted + dropped), part.clone());
                        dropped += 1;
                        continue;
                    }
                    if !admitted_part {
                        continue;
                    }
                    if ["noiseIndex", "noiseIntensity", "noiseFillType"]
                        .iter()
                        .any(|key| f64_at(part, key) != 0.)
                    {
                        let fields: Map<String, Value> =
                            ["noiseIndex", "noiseIntensity", "noiseFillType"]
                                .into_iter()
                                .filter_map(|key| {
                                    part.get(key).map(|v| (key.to_owned(), v.clone()))
                                })
                                .collect();
                        inactive_noise.insert(
                            format!("{parts_key}-{}", admitted + dropped),
                            Value::Object(fields),
                        );
                    }
                    if part.get("patternFillType").and_then(Value::as_i64) == Some(0)
                        && self.pattern_size(part).is_none()
                        && let Some(scale) = part
                            .get("patternTileScale")
                            .and_then(Value::as_f64)
                            .filter(|s| *s != 1.)
                    {
                        pattern_scale.insert(format!("{parts_key}-{admitted}"), json!(scale));
                    }
                    admitted += 1;
                }
            }
            if !inactive_noise.is_empty() {
                node.bindings.insert(
                    "sketchInactiveNoiseMetadata".into(),
                    Value::Object(inactive_noise).to_string(),
                );
            }
            if !noise.is_empty() {
                node.bindings
                    .insert("sketchSourceNoiseFills".into(), json!(noise).to_string());
                import_lossy.push("noise-fill-not-modeled;source-retained".into());
            }
            if !pattern_scale.is_empty() {
                node.bindings.insert(
                    "sketchSourcePatternScale".into(),
                    json!(pattern_scale).to_string(),
                );
                import_lossy.push("pattern-tile-scale-not-modeled;source-retained".into());
            }
            if let Some(controls) = layer
                .pointer("/style/colorControls")
                .filter(|c| bool_at(c, "isEnabled"))
            {
                node.bindings.insert(
                    "sketchSourceColorControls".into(),
                    serde_json::to_string(controls).unwrap_or_default(),
                );
                if node.effects.iter().any(|e| e.kind == "color-controls") {
                    node.bindings
                        .insert("sketchColorControlsModeled".into(), "true".into());
                } else {
                    import_lossy.push("color-controls-not-modeled;source-retained".into());
                }
            }
        }
        // P1-9: boolean groups (shapeGroup) carry the operation code;
        // -1 means "no boolean" and stays None. Winding rides in bindings.
        if let Some(op) = layer
            .get("booleanOperation")
            .and_then(Value::as_i64)
            .and_then(boolean_from_code)
        {
            node.boolean_operation = Some(op);
        }
        if layer.get("windingRule").and_then(Value::as_i64) == Some(1) {
            node.bindings
                .insert("sketchWindingRule".into(), "evenodd".into());
        }

        // P1-8: FlexGroupLayout stacks (the Sketch 2025 auto-layout).
        let flex_group_layout = layer.get("groupLayout").filter(|group_layout| {
            group_layout.get("_class").and_then(Value::as_str) == Some("MSImmutableFlexGroupLayout")
        });
        if let Some(group_layout) = flex_group_layout {
            let mode = match f64_at(group_layout, "flexDirection") as i64 {
                1 => crate::layout::Flow::Vertical,
                _ => crate::layout::Flow::Horizontal,
            };
            let justify = |code: i64| match code {
                1 => crate::layout::Align::Center,
                2 => crate::layout::Align::End,
                3 => crate::layout::Align::SpaceBetween,
                4 => crate::layout::Align::SpaceAround,
                5 => crate::layout::Align::SpaceEvenly,
                _ => crate::layout::Align::Start,
            };
            let wrap = bool_at(group_layout, "wrappingEnabled");
            let align_code = f64_at(group_layout, "alignItems");
            let align = match align_code as i64 {
                1 => crate::layout::Align::Center,
                2 => crate::layout::Align::End,
                3 if align_code == 3. && !wrap => crate::layout::Align::Stretch,
                _ => crate::layout::Align::Start,
            };
            let stacking_order = match group_layout.get("stackingOrder").and_then(Value::as_u64) {
                Some(0) => Some(crate::layout::StackingOrder::FirstOnTop),
                Some(1) => Some(crate::layout::StackingOrder::LastOnTop),
                _ => None,
            };
            // Sketch stacks keep overflowing lines on the leading edge for
            // both wrapped and unwrapped center/end. Allow-overflow is a
            // Figma alignment; a saved hint must not place children outside.
            node.layout = Some(Box::new(crate::layout::Layout {
                mode,
                gap: f64_at(group_layout, "allGuttersGap"),
                line_gap: f64_at(group_layout, "crossAxisGutterGap"),
                padding: [
                    f64_at(layer, "topPadding"),
                    f64_at(layer, "rightPadding"),
                    f64_at(layer, "bottomPadding"),
                    f64_at(layer, "leftPadding"),
                ],
                wrap,
                // Sketch 2025 stores the modern Stack's first item last in
                // its layer array. Keep that array for painting and masking.
                reverse_flow: stacking_order.is_none()
                    && layer.get("groupBehavior").and_then(Value::as_i64).is_some(),
                borders_affect_layout: bool_at(group_layout, "bordersAffectLayout"),
                stacking_order,
                justify: justify(f64_at(group_layout, "justifyContent") as i64),
                // Lines and items have separate cross-axis alignments. Older
                // archives omit alignContent and retain their existing fallback.
                sketch_wrap_alignment: group_layout["alignContent"]
                    .as_i64()
                    .filter(|code| (wrap || *code != 0) && (0..=5).contains(code))
                    .map(justify),
                align,
                ..crate::layout::Layout::default()
            }));
        } else if let Some(group_layout) = layer.get("groupLayout")
            && matches!(
                group_layout.get("_class").and_then(Value::as_str),
                Some("MSImmutableInferredGroupLayout") | Some("MSInferredGroupLayout")
            )
        {
            // Inferred (smart) group layout: the archived schema is
            // axis(0=H/1=V) + layoutAnchor(0=min/1=middle/2=max) + optional
            // min/maxSize. The kernel's inferred_layout.rs derives stack
            // parameters from static geometry but has no authored storage
            // slot, so the payload rides bindings verbatim and the static
            // child frames — which Sketch itself laid out — are preserved.
            let mut payload = json!({
                "_class": "MSImmutableInferredGroupLayout",
                "axis": group_layout.get("axis").cloned().unwrap_or(json!(1)),
                "layoutAnchor": group_layout.get("layoutAnchor").cloned().unwrap_or(json!(0)),
            });
            for key in ["minSize", "maxSize"] {
                if let Some(value) = group_layout.get(key).filter(|value| !value.is_null()) {
                    payload[key] = value.clone();
                }
            }
            node.bindings.insert(
                "sketchInferredGroupLayout".into(),
                serde_json::to_string(&payload).unwrap_or_default(),
            );
            // Smart Layout keeps the authored frames until a direct child
            // changes. Record the static baseline and inferred main-axis
            // spacing so layout::resolve can reflow that bounded edit.
            if let Some(model) = crate::sketch_smart_layout::model_from_layer(layer) {
                node.bindings
                    .insert(crate::sketch_smart_layout::MODEL_BINDING.into(), model);
            } else {
                import_lossy
                    .push("inferred-group-layout-not-modeled;static-frames-preserved".into());
            }
        }

        // Export-lossy notes travel in userInfo so round-trip callers see an
        // honest warning list instead of silent degradation.
        let user_ns = layer
            .get("userInfo")
            .and_then(|u| u.get("com.futureox.design-kernel"))
            .cloned()
            .unwrap_or(Value::Null);
        if let Some(lossy) = user_ns
            .get("lossy")
            .and_then(Value::as_array)
            .filter(|a| !a.is_empty())
        {
            // Older exports logged these notes even when the native layout
            // carried the requested values. Retain warnings about absent fields.
            let retained: Vec<_> = lossy
                .iter()
                .filter(|note| match note.as_str() {
                    Some("stack-wrap-omitted") => {
                        !flex_group_layout.is_some_and(|layout| bool_at(layout, "wrappingEnabled"))
                    }
                    Some("stack-line-gap-omitted") => !flex_group_layout
                        .and_then(|layout| layout.get("crossAxisGutterGap"))
                        .is_some_and(Value::is_number),
                    _ => true,
                })
                .collect();
            if !retained.is_empty() {
                node.bindings.insert(
                    "sketchExportLossy".into(),
                    serde_json::to_string(&retained).unwrap_or_default(),
                );
            }
        }
        match class {
            "rectangle" => {
                // Shared rectangle corners use radii; cornerRadius belongs to
                // polygon/star fillets and is invalid on a rectangle.
                node.radii = [sketch_radius(f64_at(layer, "fixedRadius")); 4];
                if let Some(points) = layer
                    .get("points")
                    .and_then(Value::as_array)
                    .filter(|p| p.len() == 4)
                {
                    for (radius, point) in node.radii.iter_mut().zip(points) {
                        if point.get("cornerRadius").is_some() {
                            *radius = sketch_radius(f64_at(point, "cornerRadius"));
                        }
                    }
                }
                sketch_rectangle_style(&mut node, layer, style, &mut import_lossy);
            }
            "oval" | "star" | "polygon" | "triangle" => {
                node.points = layer
                    .get("numberOfPoints")
                    .and_then(Value::as_u64)
                    .unwrap_or(5) as usize;
                node.inner_radius = layer
                    .get("radius")
                    .or_else(|| layer.get("innerRadius"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.5);
            }
            "shapePath" | "shape" => {
                node.smoothing = sketch_smooth_corner_value(layer, style);
                let path_field = |key| {
                    layer
                        .as_object()
                        .and_then(|fields| crate::sketch::path_field(fields, key))
                };
                if path_field("isClosed").and_then(Value::as_bool) == Some(false) {
                    node.bindings.insert("sketchOpenPath".into(), "true".into());
                    let mut source_alignments = Map::new();
                    for (index, stroke) in node.strokes.iter_mut().enumerate() {
                        let position = match stroke.align.as_str() {
                            "inside" => 1,
                            "outside" => 2,
                            _ => continue,
                        };
                        source_alignments.insert(
                            index.to_string(),
                            json!({"position":position,"width":stroke.width}),
                        );
                        // Sketch ignores the archived inside/outside switch on
                        // an open contour, which has no interior to clip to.
                        stroke.align = "center".into();
                    }
                    if !source_alignments.is_empty() {
                        node.bindings.insert(
                            "sketchOpenBorderPositions".into(),
                            json!(source_alignments).to_string(),
                        );
                    }
                }
                // Native Sketch saves points relative to the layer frame,
                // including layers that still carry a Futureox ID.
                if self.native_archive
                    || layer
                        .get("userInfo")
                        .and_then(|u| u.get("com.futureox.design-kernel"))
                        .and_then(|u| u.get("originalId"))
                        .is_none()
                    || layer
                        .pointer("/userInfo/com.futureox.design-kernel/geometryUnits")
                        .and_then(Value::as_str)
                        == Some("normalized")
                {
                    node.bindings
                        .insert("sketchNormalizedCoordinates".into(), "true".into());
                }
                if let Some(points) = path_field("points").and_then(Value::as_array) {
                    let mut network = crate::scene::Network {
                        filled_faces: None,
                        curve_modes: None,
                        vertices: Vec::new(),
                        edges: Vec::new(),
                        fill_rule: if style
                            .get("windingRule")
                            .or_else(|| layer.get("windingRule"))
                            .and_then(Value::as_u64)
                            .unwrap_or(1)
                            == 0
                        {
                            "nonzero"
                        } else {
                            "evenodd"
                        }
                        .into(),
                    };
                    // Explicit handle flags own the rendered geometry, just
                    // as in sketch::CurveContour. curveMode is an editing
                    // constraint: real Sketch paths can retain an active
                    // one-sided curve on a Straight point (e.g. a split circle).
                    // Do not drop active controls or invent an inactive side.
                    let mut outgoing: Vec<Option<crate::math::Point>> =
                        Vec::with_capacity(points.len());
                    let mut incoming: Vec<Option<crate::math::Point>> =
                        Vec::with_capacity(points.len());
                    let mut corner_radii: Vec<f64> = Vec::with_capacity(points.len());
                    let mut any_corner_radius = false;
                    #[allow(clippy::needless_range_loop)]
                    for i in 0..points.len() {
                        let pt = &points[i];
                        let anchor = pt.get("point").unwrap_or(&Value::Null);
                        let (vx, vy) = point_xy(&anchor);
                        network.vertices.push(crate::scene::Vertex {
                            id: format!("v{i}"),
                            x: vx,
                            y: vy,
                        });
                        let has_from = bool_at(pt, "hasCurveFrom");
                        let has_to = bool_at(pt, "hasCurveTo");
                        let to = if has_to {
                            pt.get("curveTo").map(point_to_point)
                        } else {
                            None
                        };
                        let from = if has_from {
                            pt.get("curveFrom").map(point_to_point)
                        } else {
                            None
                        };
                        incoming.push(to);
                        outgoing.push(from);
                        let radius = f64_at(pt, "cornerRadius");
                        any_corner_radius |= radius != 0.;
                        corner_radii.push(radius);
                    }
                    for i in 0..network.vertices.len() {
                        let n = network.vertices.len();
                        let next = (i + 1) % n;
                        let (from, to) = (
                            network.vertices[i].id.clone(),
                            network.vertices[next].id.clone(),
                        );
                        // edge i→next takes c1 from point[i].curveFrom and c2
                        // from point[next].curveTo (kernel semantics: c1 sits
                        // at `from`, c2 at `to`).
                        network.edges.push(crate::scene::Edge {
                            id: format!("e{i}"),
                            from,
                            to,
                            c1: outgoing[i],
                            c2: incoming[next],
                        });
                    }
                    node.network = Some((network).into());
                    if any_corner_radius {
                        // Per-point corner radii have no kernel home; they
                        // ride bindings verbatim and the degradation is
                        // reported, not silently dropped.
                        node.bindings.insert(
                            "sketchPointCornerRadii".into(),
                            serde_json::to_string(&corner_radii).unwrap_or_default(),
                        );
                        import_lossy.push("shapepath-point-corner-radius-not-modeled".into());
                    }
                }
            }
            "text" => {
                let mut attr = layer.get("attributedString").unwrap_or(&Value::Null);
                let decoded;
                let mut from_archive = false;
                if let Some(archive) = crate::sketch::archived_text::legacy_archive(attr) {
                    match archive.and_then(crate::sketch::archived_text::decode) {
                        Ok(value) => {
                            if value["unsupportedArchiveAttributes"] == true {
                                import_lossy.push(
                                    "sketch-archived-text-attributes-partially-supported".into(),
                                );
                            }
                            decoded = value;
                            attr = &decoded;
                            from_archive = true;
                        }
                        Err(reason) => import_lossy.push(reason.into()),
                    }
                }
                node.text = attr
                    .get("string")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .into();
                let mut style = crate::font::TextStyle::default();
                // Official Sketch text sizing maps to the shared layout
                // model: Flexible measures both axes, Fixed keeps its width,
                // FixedWidthAndHeight preserves both source extents.
                // Ghent removes textBehaviour after migration. A present
                // zero on a modern sizing axis is Fixed, whereas a legacy
                // layer without either key still defaults to Flexible.
                let legacy = layer.get("textBehaviour").and_then(Value::as_i64);
                let horizontal =
                    sketch_layout_value(layer, "horizontalSizing").and_then(Value::as_u64);
                let vertical = sketch_layout_value(layer, "verticalSizing").and_then(Value::as_u64);
                let behaviour = legacy.unwrap_or_else(|| match (horizontal, vertical) {
                    (Some(0 | 2 | 3), Some(0)) => 2,
                    (Some(0 | 2 | 3), _) => 1,
                    _ => 0,
                });
                style.wrap = behaviour != 0;
                // Native sizing remains authoritative. The namespaced payload
                // preserves the independent kernel wrap switch, which Sketch
                // cannot express for fixed boxes. Ignore it after a native
                // sizing-mode or text edit; ordinary foreign files need no metadata.
                if let Some(own) = layer.pointer("/userInfo/com.futureox.design-kernel/textWrap") {
                    if own.get("textBehaviour").and_then(Value::as_i64) == Some(behaviour)
                        && own.get("text").and_then(Value::as_str) == Some(node.text.as_str())
                    {
                        if let Some(wrap) = own.get("wrap").and_then(Value::as_bool) {
                            style.wrap = wrap;
                        }
                    }
                }
                if matches!(behaviour, 0..=2) {
                    node.sizing = Some(crate::layout::Sizing {
                        width: if behaviour == 0 {
                            crate::layout::SizeMode::Hug
                        } else {
                            crate::layout::SizeMode::Fixed
                        },
                        height: if behaviour == 2 || legacy.is_none() && vertical == Some(0) {
                            crate::layout::SizeMode::Fixed
                        } else {
                            crate::layout::SizeMode::Hug
                        },
                        ..Default::default()
                    });
                    if let Some(frame) = layer.get("frame") {
                        node.bindings
                            .insert("sketchSourceTextFrameRaw".into(), frame.to_string());
                    }
                    if sketch_layout_value(layer, "horizontalSizing").is_none()
                        || sketch_layout_value(layer, "verticalSizing").is_none()
                    {
                        node.bindings.insert(
                            "sketchSourceTextSizingRaw".into(),
                            json!(SketchTextSizingReceipt {
                                horizontal: sketch_layout_value(layer, "horizontalSizing").is_some(),
                                vertical: sketch_layout_value(layer, "verticalSizing").is_some(),
                                model: node.sizing.clone().expect("Sketch text sizing"),
                            })
                            .to_string(),
                        );
                    }
                }
                if layer.get("textBehaviour").is_some() && !matches!(behaviour, 0 | 1) {
                    node.bindings
                        .insert("sketchTextBehaviour".into(), behaviour.to_string());
                    if behaviour != 2 {
                        import_lossy.push("textbehaviour-fixed-size-not-modeled".into());
                    }
                }
                // lineSpacingBehaviour (1 = v2 常基线, 3 = 自定义) rides
                // bindings only when it differs from what the line-height
                // geometry would re-derive (resolved after the runs loop).
                let raw_spacing_behaviour =
                    layer.get("lineSpacingBehaviour").and_then(Value::as_i64);
                let encoded_font_size = layer
                    .pointer("/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes/size")
                    .and_then(Value::as_f64)
                    .filter(|size| (1. ..=4096.).contains(size));
                let shared_font = node
                    .style_refs
                    .get("sketchSharedStyleID")
                    .and_then(|id| self.shared_text_fonts.get(id.as_str()))
                    .copied();
                let shared_font_size = shared_font
                    .and_then(|attributes| attributes.get("size"))
                    .and_then(Value::as_f64)
                    .filter(|size| (1. ..=4096.).contains(size));
                let shared_font_name = shared_font
                    .and_then(|attributes| attributes.get("name"))
                    .and_then(Value::as_str)
                    .filter(|name| !name.is_empty());
                let encoded_font_name = layer
                    .pointer("/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes/name")
                    .and_then(Value::as_str)
                    .filter(|name| !name.is_empty());
                node.font_size = encoded_font_size.or(shared_font_size).unwrap_or(12.);
                if let Some(runs) = attr.get("attributes").and_then(Value::as_array) {
                    text_features::import(
                        layer,
                        runs,
                        &mut node,
                        &mut style,
                        &mut import_lossy,
                        &mut self.opentype_receipt_bytes,
                    );
                    for run in runs {
                        let a = run.get("attributes").unwrap_or(&Value::Null);
                        let start =
                            run.get("location").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let len = run.get("length").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let font_size = a
                            .get("MSAttributedStringFontAttribute")
                            .and_then(|f| f.get("attributes"))
                            .and_then(|f| f.get("size"))
                            .and_then(Value::as_f64);
                        let color = a.get("MSAttributedStringColorAttribute").map(|c| {
                            if from_archive && let Some(value) = c["archiveSrgb"].as_str() {
                                return value.to_owned();
                            }
                            if self.color_space == ColorSpace::Srgb
                                && color_alpha(c) == 1.
                                && ["red", "green", "blue"].iter().all(|channel| {
                                    let v = f64_at(adaptable_resolved(c), channel);
                                    (0. ..=1.).contains(&v)
                                        && (v - (255. * v).round() / 255.).abs() < 1e-10
                                })
                            {
                                return color_hex(c);
                            }
                            gradient_stop_color(c, self.color_space)
                        });
                        let kerning = a
                            .get("kerning")
                            .and_then(Value::as_f64)
                            .or(from_archive.then_some(0.));
                        let run_spacing = kerning.filter(|value| {
                            !node.text_runs.is_empty() && *value != style.letter_spacing
                        });
                        let font_name = a
                            .get("MSAttributedStringFontAttribute")
                            .and_then(|f| f.get("attributes"))
                            .and_then(|f| f.get("name"))
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let underline =
                            a.get("underlineStyle").and_then(Value::as_i64).unwrap_or(0) > 0;
                        let strikethrough = a
                            .get("strikethroughStyle")
                            .and_then(Value::as_i64)
                            .unwrap_or(0)
                            > 0;
                        // Official TextTransform enum: 0=None, 1=Uppercase,
                        // 2=Lowercase — mapped per run into the kernel's
                        // authored text-case slot (rendered by text_case.rs).
                        let text_case = match a
                            .get("MSAttributedStringTextTransformAttribute")
                            .and_then(Value::as_i64)
                        {
                            Some(1) => Some(crate::font::TextCase::Upper),
                            Some(2) => Some(crate::font::TextCase::Lower),
                            _ => None,
                        };
                        let paragraph = a
                            .get("paragraphStyle")
                            .or_else(|| a.get("textStyleBasicParagraphStyle"))
                            .and_then(|p| {
                                let value = crate::font::TextParagraph {
                                    align: alignment_from_code(
                                        p.get("alignment").and_then(Value::as_i64).unwrap_or(0),
                                    )
                                    .into(),
                                    minimum_line_height: p
                                        .get("minimumLineHeight")
                                        .and_then(Value::as_f64)
                                        .unwrap_or(0.),
                                    maximum_line_height: p
                                        .get("maximumLineHeight")
                                        .and_then(Value::as_f64)
                                        .unwrap_or(0.),
                                    spacing: p
                                        .get("paragraphSpacing")
                                        .and_then(Value::as_f64)
                                        .unwrap_or(0.),
                                    indent: p
                                        .get("firstLineHeadIndent")
                                        .and_then(Value::as_f64)
                                        .unwrap_or(0.),
                                    ..crate::font::TextParagraph::default()
                                };
                                if value.validate().is_ok() {
                                    Some(value)
                                } else {
                                    import_lossy
                                        .push("paragraph-values-outside-supported-range".into());
                                    None
                                }
                            });
                        let run_italic = font_name.as_deref().is_some_and(crate::fig::style_italic);
                        node.text_runs.push(crate::font::TextRun {
                            paragraph,
                            variations: sketch_font_axes(
                                a.pointer("/MSAttributedStringFontAttribute/attributes/variation"),
                                &mut import_lossy,
                            ),
                            features: None,
                            text_case,
                            start,
                            end: start + len,
                            color: color.clone(),
                            underline,
                            italic: run_italic,
                            strikethrough,
                            link: None,
                            font_id: font_name,
                            font_size,
                            weight: a.pointer("/MSAttributedStringFontAttribute/attributes/variation/2003265652")
                                .and_then(Value::as_f64)
                                .filter(|w| w.is_finite())
                                .map(|weight| (weight as f32).clamp(1., 1000.)),
                            letter_spacing: run_spacing,
                            line_height: None,
                        });
                        // first run fills the defaults
                        if node.text_runs.len() == 1 {
                            if let Some(font) = node.text_runs[0].font_id.as_ref() {
                                style.font_id = font.clone();
                            }
                            if let Some(weight) = node.text_runs[0].weight {
                                style.weight = weight.clamp(1., 1000.);
                            }
                            node.font_size = font_size.unwrap_or(node.font_size);
                            // Attributed color supplies a fallback when no
                            // native style fill exists. Appending it to an
                            // existing fill leaves a duplicate paint that becomes
                            // active after range colors are cleared by editing.
                            if let Some(c) = &color
                                && node.fills.is_empty()
                            {
                                node.fills.push({
                                    let mut p = blank_paint("solid");
                                    p.color = c.to_string();
                                    p
                                });
                            }
                            // P0-2 (import side): paragraph + spacing keys
                            // from the same first run (22 号字典 §4)
                            if let Some(para) = a
                                .get("paragraphStyle")
                                .or_else(|| a.get("textStyleBasicParagraphStyle"))
                            {
                                style.align = alignment_from_code(
                                    para.get("alignment").and_then(Value::as_i64).unwrap_or(0),
                                )
                                .into();
                                let line_px = para
                                    .get("minimumLineHeight")
                                    .or_else(|| para.get("maximumLineHeight"))
                                    .and_then(Value::as_f64);
                                if let Some(px) = line_px
                                    && px > 0.
                                    && node.font_size >= 1.
                                {
                                    style.line_height = (px / node.font_size).clamp(0.1, 10.);
                                }
                                // minimum/maximumLineHeight collapse into the
                                // kernel's single line-height ratio; a real
                                // range is reported, not silently flattened
                                // (22 号字典 §4).
                                if let (Some(lo), Some(hi)) = (
                                    para.get("minimumLineHeight").and_then(Value::as_f64),
                                    para.get("maximumLineHeight").and_then(Value::as_f64),
                                ) && (hi - lo).abs() > 1e-9
                                {
                                    // Both limits live on the paragraph run and are applied by Fonts.
                                    let _ = (lo, hi);
                                }
                                style.paragraph_spacing = para
                                    .get("paragraphSpacing")
                                    .and_then(Value::as_f64)
                                    .unwrap_or(0.)
                                    .clamp(0., 10_000.);
                                // allowsDefaultTighteningForTruncation has no
                                // kernel TextStyle slot; ride bindings and
                                // report instead of silently dropping.
                                if para
                                    .get("allowsDefaultTighteningForTruncation")
                                    .and_then(Value::as_bool)
                                    == Some(true)
                                {
                                    node.bindings
                                        .insert("sketchTextAllowsTightening".into(), "1".into());
                                    import_lossy.push("paragraph-tightening-not-modeled".into());
                                }
                            }
                            if let Some(kerning) = kerning {
                                style.letter_spacing = kerning;
                            }
                            // 22 号字典 §4 remaining run keys. The kernel
                            // TextStyle has no vertical-alignment or
                            // case-transform slot, so both ride bindings
                            // (first run is authoritative, mirroring how the
                            // other defaults resolve) and export writes them
                            // back onto every run; the unmodeled semantics
                            // are reported, not silently absorbed.
                            if let Some(vertical) = sketch_vertical_alignment(layer, a) {
                                match vertical {
                                    0 => style.vertical_align = "top".into(),
                                    1 => style.vertical_align = "center".into(),
                                    2 => style.vertical_align = "bottom".into(),
                                    _ => {
                                        node.bindings.insert(
                                            "sketchTextVerticalAlignment".into(),
                                            vertical.to_string(),
                                        );
                                        import_lossy.push(
                                            "text-vertical-alignment-value-not-modeled".into(),
                                        );
                                    }
                                }
                            }
                            if let Some(transform) =
                                a.get("MSAttributedStringTextTransformAttribute")
                            {
                                let active = transform.as_i64().is_some_and(|t| t != 0)
                                    || transform.as_bool() == Some(true);
                                node.bindings
                                    .insert("sketchTextTransform".into(), transform.to_string());
                                // 0/1/2 are mapped per run into TextRun.text_case;
                                // other payload shapes (bools, future enums) can
                                // only round-trip through the binding.
                                if active && transform.as_i64().is_none_or(|t| !matches!(t, 0..=2))
                                {
                                    import_lossy.push("text-transform-value-not-modeled".into());
                                }
                            }
                        }
                    }
                    // Normalize imported Sketch attributedString runs onto valid,
                    // non-overlapping UTF-16 grapheme boundaries so real-world Sketch
                    // files with zero-length runs, trailing overflow, or mid-cluster
                    // NSString ranges admit cleanly.
                    if !node.text_runs.is_empty() {
                        use unicode_segmentation::UnicodeSegmentation;
                        let mut boundaries = vec![0usize];
                        let mut utf16 = 0usize;
                        for g in node.text.graphemes(true) {
                            utf16 += g.encode_utf16().count();
                            boundaries.push(utf16);
                        }
                        let snap_start = |pos: usize| -> usize {
                            match boundaries.binary_search(&pos) {
                                Ok(i) => boundaries[i],
                                Err(i) => boundaries[i.saturating_sub(1)],
                            }
                        };
                        let snap_end = |pos: usize| -> usize {
                            match boundaries.binary_search(&pos) {
                                Ok(i) => boundaries[i],
                                Err(i) => boundaries[i.min(boundaries.len() - 1)],
                            }
                        };
                        let mut normalized = Vec::with_capacity(node.text_runs.len());
                        let mut prev_end = 0usize;
                        for mut run in std::mem::take(&mut node.text_runs) {
                            let s = snap_start(run.start.min(utf16)).max(prev_end);
                            let e = snap_end(run.end.min(utf16));
                            if s < e {
                                run.start = s;
                                run.end = e;
                                prev_end = e;
                                normalized.push(run);
                            }
                        }
                        node.text_runs = normalized.into();
                    }
                }
                // Equivalent unconstrained paragraphs need no new schema facet.
                if node.text_runs.iter().all(|r| {
                    r.paragraph.as_ref().is_none_or(|p| {
                        p.minimum_line_height == 0.
                            && p.maximum_line_height == 0.
                            && p.align == style.align
                            && p.spacing == style.paragraph_spacing
                            && p.indent == style.paragraph_indent
                    })
                }) {
                    for run in &mut node.text_runs {
                        run.paragraph = None;
                    }
                }
                // When attributedString.attributes is absent or empty (e.g. empty
                // text layers or style-only Sketch files), the layer descriptor
                // supplies the authored font and weight.
                if node.text_runs.is_empty()
                    && let Some(encoded) = layer.pointer("/style/textStyle/encodedAttributes")
                {
                    if let Some(name) = encoded
                        .pointer("/MSAttributedStringFontAttribute/attributes/name")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        style.font_id = name.to_owned();
                    }
                    if let Some(w) = encoded
                        .pointer("/MSAttributedStringFontAttribute/attributes/variation/2003265652")
                        .and_then(Value::as_f64)
                        .filter(|w| w.is_finite())
                    {
                        style.weight = (w as f32).clamp(1., 1000.);
                    }
                }
                if !node.text.is_empty()
                    && encoded_font_name.is_none()
                    && shared_font_name.is_none()
                    && style.font_id == "default"
                    && node.text_runs.iter().all(|run| run.font_id.is_none())
                {
                    node.bindings.insert(
                        "sketchSourceFonts".into(),
                        json!({"style":"Helvetica"}).to_string(),
                    );
                }
                if let Some(spacing) = raw_spacing_behaviour {
                    // Matches the exporter's derivation: a custom line height
                    // archives as 3 (自定义), everything else as the v2-era
                    // default 2. Deviations (e.g. 1 = v2 常基线) need the
                    // binding to round-trip.
                    let custom = style.line_height > 0. && (style.line_height - 1.35).abs() > 1e-9;
                    if spacing != if custom { 3 } else { 2 } {
                        node.bindings
                            .insert("sketchLineSpacingBehaviour".into(), spacing.to_string());
                    }
                }
                if node.text_runs.iter().any(|run| {
                    run.paragraph
                        .as_ref()
                        .and_then(crate::font::TextParagraph::fixed_line_height)
                        .is_some()
                }) {
                    style.line_box_baseline =
                        sketch_fixed_line_baseline(raw_spacing_behaviour).into();
                }
                // Sketch weight coordinates are explicit; a fixed face
                // name never marks the range as a variable font.
                let mut weight_slots = crate::fig::weight::WeightSlots::default();
                let base = layer.pointer("/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes/variation/2003265652");
                if base
                    .and_then(Value::as_f64)
                    .is_some_and(|w| w as f32 == style.weight)
                {
                    weight_slots.layer = Some(0);
                }
                for run in node.text_runs.iter().filter(|r| r.weight.is_some()) {
                    weight_slots.ranges.push([run.start, run.end, 0]);
                }
                node.text_style = Some((style).into());
                weight_slots.store_with_postscripts(Some(&self.font_postscripts), &mut node);
                let parsed_style_font = node.text_style.as_ref().map(|style| style.font_id.clone());
                let matching_model = user_ns.get("textModel").and_then(|receipt| {
                    let weights = crate::fig::weight::WeightSlots::from_receipt(receipt);
                    let mut native = native_text_projection(layer);
                    // Ghent replaces textBehaviour with two sizing fields.
                    // Normalize only this equivalent representation. Faces,
                    // UTF-16 ranges, variation values and every other native
                    // projection field must still match the saved text model.
                    if weights.is_some()
                        && layer.get("textBehaviour").is_none()
                        && matches!(horizontal, Some(0 | 1))
                        && matches!(vertical, Some(0 | 1))
                    {
                        native["textBehaviour"] = json!(behaviour);
                    }
                    (receipt.get("native") == Some(&native)).then_some((receipt, weights))
                });
                if let Some((receipt, weights)) = matching_model {
                    let mut saved_style = receipt["style"].clone();
                    let mut saved_runs = receipt["runs"].clone();
                    if weights.is_some() {
                        // Sketch also writes userInfo booleans as NSNumber
                        // 0/1. Decode only the boolean fields of this model.
                        let booleans = |entry: &mut Value, keys: &[&str]| {
                            for key in keys {
                                if let Some(v) = entry.get_mut(*key)
                                    && let Some(n @ 0..=1) = v.as_u64()
                                {
                                    *v = Value::Bool(n == 1);
                                }
                            }
                        };
                        booleans(&mut saved_style, &["wrap", "lineHeightAuto"]);
                        if let Some(items) = saved_runs.as_array_mut() {
                            for item in items {
                                booleans(item, &["underline", "italic", "strikethrough"]);
                            }
                        }
                    }
                    if let (Ok(saved_style), Ok(saved_runs)) = (
                        serde_json::from_value::<Option<crate::font::TextStyle>>(saved_style),
                        serde_json::from_value::<Vec<crate::font::TextRun>>(saved_runs),
                    ) {
                        // A native editor can remove document-level identity metadata
                        // while retaining per-layer receipts. In that case the native
                        // PostScript descriptors own the font mapping, not dangling IDs.
                        let owned = |id: &str| {
                            id == "default"
                                || self.available_fonts.contains(id)
                                || node.text_style.as_ref().is_some_and(|s| s.font_id == id)
                                || node
                                    .text_runs
                                    .iter()
                                    .any(|r| r.font_id.as_deref() == Some(id))
                        };
                        if saved_style.as_ref().is_none_or(|s| owned(&s.font_id))
                            && saved_runs
                                .iter()
                                .all(|r| r.font_id.as_deref().is_none_or(owned))
                        {
                            let mut restored_runs = saved_runs;
                            let faces = &user_ns["preservedSourceFaces"];
                            for (index, run) in restored_runs.iter_mut().enumerate() {
                                if run.font_id.as_deref().unwrap_or("default") != "default" {
                                    continue;
                                }
                                let parsed = node
                                    .text_runs
                                    .binary_search_by_key(&run.start, |parsed| parsed.start)
                                    .ok()
                                    .and_then(|position| node.text_runs.get(position))
                                    .filter(|parsed| parsed.end == run.end)
                                    .and_then(|parsed| parsed.font_id.as_ref());
                                if let Some(name) = parsed.filter(|name| {
                                    faces["runs"][index.to_string()] == name.as_str()
                                        || crate::abeezee_font::absent_abeezee_diagnosis(name)
                                            .is_some()
                                }) {
                                    run.font_id = Some(name.clone());
                                }
                            }
                            node.text_style = saved_style.map(Box::new);
                            node.text_runs = restored_runs.into();
                            // The receipt can store the editable fallback while the
                            // native descriptor still names the original source face.
                            if let Some(style) = node.text_style.as_mut()
                                && style.font_id == "default"
                                && let Some(name) = parsed_style_font.filter(|name| {
                                    crate::abeezee_font::absent_abeezee_diagnosis(name).is_some()
                                })
                            {
                                style.font_id = name;
                            }
                            if let Some(style) = node.text_style.as_mut()
                                && style.font_id == "default"
                                && let Some(name) = faces["style"]
                                    .as_str()
                                    .filter(|name| !name.is_empty() && name.len() <= 128)
                            {
                                style.font_id = name.to_owned();
                            }
                            // Native descriptors include gap and fixed Bold
                            // values. Rebind only the original explicit axis
                            // positions to the restored editable ranges.
                            if let Some(weights) = weights {
                                node.bindings.remove(crate::fig::weight::KEY);
                                weights.store_with_postscripts(
                                    Some(&self.font_postscripts),
                                    &mut node,
                                );
                            }
                        }
                    }
                }
                // No authored min/max line box: Sketch uses the font's metrics.
                // Keep 1.35 stored so an explicit editor line height still wins.
                if let Some(style) = node.text_style.as_mut()
                    && (style.line_height - 1.35).abs() <= 1e-9
                    && node.text_runs.iter().all(|run| {
                        run.line_height.is_none()
                            && run.paragraph.as_ref().is_none_or(|paragraph| {
                                paragraph.minimum_line_height == 0.
                                    && paragraph.maximum_line_height == 0.
                            })
                    })
                {
                    style.line_height_auto = true;
                }
                restore_legacy_sketch_line_box(&mut node, None);
                if let Some(native) = native_style_font_descriptor(layer) {
                    let style = node.text_style.as_deref();
                    // Numeric selectors already live in the editable model
                    // or the bounded range receipt. Do not duplicate them.
                    let mut native = native.clone();
                    if let Some(attrs) = native["attributes"].as_object_mut() {
                        attrs.remove("featureSettings");
                    }
                    let source = SketchStyleFontReceipt {
                        native,
                        face: style
                            .map_or("default", |style| style.font_id.as_str())
                            .into(),
                        size: node.font_size,
                        weight: style.map_or(400., |style| style.weight),
                    };
                    node.bindings
                        .insert(SKETCH_STYLE_FONT_RECEIPT.into(), json!(source).to_string());
                }
            }
            "bitmap" => {
                node.bindings
                    .insert("sketchSourceBitmap".into(), "true".into());
                if let Some(uri) = self.image_ref(layer) {
                    node.fills.push({
                        let mut p = blank_paint("image");
                        p.image = Some(uri.into());
                        if sketch_bitmap_uses_full_image(layer) {
                            p.fit = "stretch".into();
                        }
                        p
                    });
                }
            }
            "symbolMaster" => {
                if (self.native_archive || self.futureox_archive)
                    && layer.get("groupLayout").is_none_or(|layout| {
                        layout.get("_class").and_then(Value::as_str)
                            == Some("MSImmutableFreeformGroupLayout")
                    })
                {
                    node.bindings
                        .insert(SKETCH_RESPONSIVE_MASTER.into(), "true".into());
                }
                if let Some(symbol_id) = layer.get("symbolID").and_then(Value::as_str) {
                    node.bindings.insert("symbolID".into(), symbol_id.into());
                }
                // Symbol-master backgrounds live beside style fills. Instances
                // inherit that color only when the source asks them to.
                // Pre-Athens legacy Sketch (appVersion <= 101) ignores
                // style.fills on symbolMasters and paints only backgroundColor.
                if self.legacy_transparent_artboards {
                    node.fills.clear();
                    node.bindings.remove("sketchSourceGradients");
                }
                if bool_at(layer, "hasBackgroundColor")
                    && let Some(background) = layer.get("backgroundColor")
                {
                    let mut paint = solid_paint(background, 1., "normal", self.color_space);
                    paint.id = SKETCH_SYMBOL_BACKGROUND.into();
                    node.fills.insert(0, paint);
                    node.bindings
                        .insert("sketchSymbolBackground".into(), "true".into());
                }
                if let Some(include) = layer.get("includeBackgroundColorInInstance") {
                    node.bindings.insert(
                        "sketchIncludeBackgroundInInstance".into(),
                        sketch_flag(include).to_string(),
                    );
                }
                // P1-12 (22 号字典 §5): master overrideProperties carry the
                // canOverride inventory, which the kernel component model has
                // no slot for; the raw array rides bindings so the export
                // side can restore it verbatim.
                if let Some(properties) = layer
                    .get("overrideProperties")
                    .and_then(Value::as_array)
                    .filter(|p| !p.is_empty())
                    && let Ok(raw) = serde_json::to_string(properties)
                {
                    node.bindings.insert("sketchOverrideProperties".into(), raw);
                }
                import_layout_grid(&mut node, layer, &mut import_lossy);
            }
            "symbolInstance" => {
                for paint in &mut node.fills {
                    paint.id = SKETCH_INSTANCE_TINT.into();
                }
                if let Some(symbol_id) = layer.get("symbolID").and_then(Value::as_str) {
                    node.bindings.insert("instanceOf".into(), symbol_id.into());
                    if layer.get("scale").is_none_or(|v| {
                        v.as_f64().is_some_and(|scale| {
                            scale == 1. || self.ghent_symbols && scale.is_finite() && scale > 0.
                        })
                    }) && (self.native_archive
                        || self.futureox_archive
                            && (user_ns.get("responsiveSymbolInstance").and_then(Value::as_bool) == Some(true)
                            // An added native placement may coexist with
                            // kernel-authored layers in a Ghent archive.
                            || self.ghent_symbols && user_ns.get("instance").is_none()))
                    {
                        node.bindings
                            .insert(SKETCH_RESPONSIVE_INSTANCE.into(), "true".into());
                    }
                    // override values: "ancestorID/layerID_field" → Overrides BTreeMap
                    let mut overrides = crate::components::Overrides::new();
                    match layer.get("overrideValues") {
                        None | Some(Value::Null) => {}
                        Some(Value::Array(values)) => {
                            let mut seen_override_names = std::collections::BTreeSet::new();
                            for ov in values {
                                let Some(map) = ov.as_object() else {
                                    node.bindings.insert(
                                        "sketchMalformedOverrides".into(),
                                        "overrideValue entry must be an object".into(),
                                    );
                                    continue;
                                };
                                if let Some(cls) = map.get("_class")
                                    && !cls.is_null()
                                    && cls.as_str() != Some("overrideValue")
                                {
                                    node.bindings.insert(
                                        "sketchMalformedOverrides".into(),
                                        "overrideValue entry has an invalid _class".into(),
                                    );
                                    continue;
                                }
                                let Some(ov_name) = map
                                    .get("overrideName")
                                    .and_then(Value::as_str)
                                    .filter(|name| !name.is_empty())
                                else {
                                    node.bindings.insert(
                                        "sketchMalformedOverrides".into(),
                                        "overrideValue entry is missing a non-empty overrideName"
                                            .into(),
                                    );
                                    continue;
                                };
                                if !map.contains_key("value") {
                                    node.bindings.insert(
                                        "sketchMalformedOverrides".into(),
                                        format!(
                                            "overrideValue `{}` is missing value",
                                            clip_id(ov_name)
                                        ),
                                    );
                                    continue;
                                }
                                if !seen_override_names.insert(ov_name.to_owned()) {
                                    node.bindings.insert(
                                        "sketchMalformedOverrides".into(),
                                        format!("duplicate overrideName `{}`", clip_id(ov_name)),
                                    );
                                    continue;
                                }
                                // split "path/layerID_field" → path key and field name
                                let (path, field) = match ov_name.rfind('/') {
                                    Some(i) => (&ov_name[..i], &ov_name[i + 1..]),
                                    None => ("self", ov_name),
                                };
                                // strip "_xxx" suffix from layerID to get clean path
                                let clean_path = path.to_string();
                                let raw = map.get("value").cloned().unwrap_or(Value::Null);
                                // P1-12 (22 号字典 §5): image overrides archive as
                                // MSJSONFileReference dicts; resolve the blob into
                                // a self-contained data URI so re-export cannot
                                // dangle. An unresolvable reference keeps the raw
                                // dict and is reported, never silently dropped.
                                let value = match sketch_override_value_from_native(
                                    self.files,
                                    self.source_bitmaps,
                                    field,
                                    &raw,
                                ) {
                                    Some(resolved) => resolved,
                                    None => {
                                        import_lossy.push(format!(
                                            "override-{ov_name}-image-ref-unresolved"
                                        ));
                                        raw
                                    }
                                };
                                overrides
                                    .entry(clean_path)
                                    .or_default()
                                    .insert(field.to_string(), value);
                            }
                        }
                        Some(_) => {
                            node.bindings.insert(
                                "sketchMalformedOverrides".into(),
                                "overrideValues must be an array".into(),
                            );
                        }
                    }
                    node.instance = Some(
                        (crate::components::Instance {
                            slot_contents: Default::default(),
                            component_id: symbol_id.into(),
                            overrides,
                            property_values: BTreeMap::new(),
                        })
                        .into(),
                    );
                }
            }
            "artboard" | "frame" | "canvasFrame" => {
                // Pre-Athens legacy Sketch artboards (appVersion <= 101)
                // serialize a default unused white entry in style.fills while
                // rendering only hasBackgroundColor + backgroundColor.
                if class == "artboard" && self.legacy_transparent_artboards {
                    node.fills.clear();
                    node.bindings.remove("sketchSourceGradients");
                }
                if bool_at(layer, "hasBackgroundColor")
                    && let Some(bg) = layer.get("backgroundColor")
                {
                    // A Futureox export mirrors style.fills[0] into backgroundColor
                    // for Figma. The style fill is already the editable paint.
                    let carried = !node.fills.is_empty()
                        && node.fills[0].visible
                        && node.fills[0].kind == "solid"
                        && sketch_frame_background_already_in_style(layer);
                    if !carried {
                        node.fills
                            .insert(0, solid_paint(bg, 1., "normal", self.color_space));
                    }
                } else if class == "artboard"
                    && crate::sketch::implicit_white_artboard_background(layer, inside_artboard)
                {
                    node.fills.insert(
                        0,
                        solid_paint(
                            &json!({"red":1.,"green":1.,"blue":1.,"alpha":1.}),
                            1.,
                            "normal",
                            self.color_space,
                        ),
                    );
                }
                import_layout_grid(&mut node, layer, &mut import_lossy);
            }
            "hotspot" => {
                node.fills.clear();
                node.strokes.clear();
                node.effects.clear();
                node.bindings
                    .insert("sketchSourceHotspot".into(), "true".into());
                // Hotspots are bare MSLayers whose prototype semantics live in
                // the flow payload (03-layer-tree.md: MSImmutableHotspotLayer,
                // no style) and the kernel model has no hotspot entity. Keep
                // the limited "hotspot" kind, stash the raw layer so re-export
                // is lossless, and mark the degradation explicitly — never
                // silently masquerade as a frame.
                if let Ok(raw) = serde_json::to_string(layer) {
                    node.bindings.insert("sketchRawLayer".into(), raw);
                }
            }
            _ => {}
        }

        // P0-4 remaining color slots, collected read-only so the class arms
        // above stay pure semantic mappings: text run colors (`run.N`, the
        // index inside attributedString.attributes) and the artboard
        // background (`background`).
        if class == "text"
            && let Some(runs) = layer
                .get("attributedString")
                .and_then(|a| a.get("attributes"))
                .and_then(Value::as_array)
        {
            let mut fidelity = Vec::new();
            for (i, run) in runs.iter().enumerate() {
                if let Some(color) = run
                    .get("attributes")
                    .and_then(|a| a.get("MSAttributedStringColorAttribute"))
                {
                    adaptable_collect_color(&mut fidelity, &format!("run.{i}"), color);
                }
            }
            for (key, value) in fidelity {
                node.bindings.insert(key, value);
            }
        }
        if let Some(background) = layer.get("backgroundColor") {
            let mut fidelity = Vec::new();
            adaptable_collect_color(&mut fidelity, "background", background);
            for (key, value) in fidelity {
                node.bindings.insert(key, value);
            }
        }
        // The dark value renders nowhere in the kernel; both values survive
        // in bindings, and the degradation is reported rather than silent.
        if node.bindings.keys().any(|k| {
            k.starts_with("sketchAdaptableColor.")
                && k != "sketchAdaptableColor.updatableColors"
                && k != "sketchAdaptableColor.styleUpdatableColors"
        }) {
            import_lossy.push("adaptable-color-appearance-values-in-bindings".into());
        }

        // Kernel-native payloads that Sketch cannot express (restored after
        // the class arms so freshly built instances keep their property
        // values and masters keep their component definitions).
        if let Some(component) = user_ns.get("component")
            && let Ok(c) = serde_json::from_value::<crate::components::Component>(component.clone())
        {
            node.component = Some((c).into());
        }
        if let Some(props) = user_ns.get("instanceProperties")
            && let Ok(map) = serde_json::from_value::<BTreeMap<String, Value>>(props.clone())
            && let Some(instance) = &mut node.instance
        {
            instance.property_values = map;
        }
        // Canonical component data uses editor layer keys, not Sketch's native
        // overrideName spelling. Keep both representations explicit; native
        // overrides remain the fallback for ordinary external Sketch files.
        if let Some(instance) = user_ns.get("instance") {
            let mut instance_val = instance.clone();
            self.rehydrate_userinfo_archive_images(&mut instance_val);
            if let Ok(instance) =
                serde_json::from_value::<crate::components::Instance>(instance_val)
            {
                node.instance = Some((instance).into());
            }
        }
        if let Some(stale_val) = user_ns.get("staleOverrides").filter(|v| v.is_array()) {
            let mut stale_rehydrated = stale_val.clone();
            self.rehydrate_userinfo_archive_images(&mut stale_rehydrated);
            if let Ok(encoded) = serde_json::to_string(&stale_rehydrated) {
                node.bindings.insert("sketchStaleOverrides".into(), encoded);
            }
        }
        if let Some(key) = user_ns.get("componentKey").and_then(Value::as_str) {
            node.component_key = Some(key.to_owned());
        }
        if user_ns.get("componentSet").and_then(Value::as_bool) == Some(true) {
            node.component_set = true;
        }
        // Kernel-authored layout grid payload (color/opacity have no
        // archived Sketch home and ride our userInfo namespace).
        if let Some(grid) = user_ns.get("layoutGrid")
            && let Ok(g) = serde_json::from_value::<crate::scene::LayoutGrid>(grid.clone())
        {
            node.layout_grid = Some((g).into());
        }
        if let Some(grids) = user_ns.get("layoutGrids")
            && let Ok(grids) =
                serde_json::from_value::<Vec<crate::scene::LayoutGrid>>(grids.clone())
            && !grids.is_empty()
        {
            node.layout_grid = None;
            node.layout_grids = grids.into();
        }
        if let Some(flow) = layer.get("flow") {
            let settings = flow
                .get("overlaySettings")
                .filter(|v| sketch_overlay_placement(v));
            let close = flow["shouldCloseExistingOverlays"] == true;
            let toggle = flow["interactionAction"] == 2 && flow["interactionTrigger"] == 1;
            if settings.is_some() || close || toggle {
                node.bindings.insert(
                    "sketchFlowOverlay".into(),
                    json!({"settings": settings, "closeExisting": close, "toggle": toggle})
                        .to_string(),
                );
            }
        }
        if node.kind == "frame" {
            use crate::prototype::Overflow;
            node.prototype_overflow = match layer["prototypeScrolling"].as_i64() {
                Some(1) => Some(Overflow::Horizontal),
                Some(2) => Some(Overflow::Vertical),
                Some(3) => Some(Overflow::Both),
                _ => None,
            };
            if layer["presentationStyle"].as_i64() == Some(1) {
                let overlay = json!({
                    "interaction":layer["overlayBackgroundInteraction"].as_u64().unwrap_or(0),
                    "settings":layer.get("overlaySettings"), "backdrop":backdrop
                });
                node.bindings
                    .insert("sketchOverlay".into(), overlay.to_string());
            }
            let viewport = &layer["prototypeViewport"];
            if layer["prototypeScrollingArea"].as_i64() == Some(1) {
                if let Some([width, height]) = sketch_point(&viewport["size"])
                    && (1. ..=100_000.).contains(&width)
                    && (1. ..=100_000.).contains(&height)
                {
                    node.bindings.insert("sketchPrototypeViewport".into(), json!({
                        "width":width,"height":height,"name":viewport["name"].as_str().unwrap_or("Custom")
                    }).to_string());
                } else {
                    import_lossy.push("unsupported-custom-prototype-viewport".into());
                }
            }
        }
        if let Some(overflow) = user_ns.get("prototypeOverflow")
            && let Ok(overflow) = serde_json::from_value(overflow.clone())
        {
            node.prototype_overflow = Some(overflow);
        }
        // Kernel-authored interactions beyond Sketch's one-flow-per-layer
        // classic model travel verbatim (resolved later, once all ids exist).
        if user_ns.get("prototypeInteractions").is_some() {
            self.flows.push((
                id.clone(),
                user_ns.get("prototypeInteractions").cloned().unwrap(),
            ));
            self.has_user_prototype.insert(id.clone());
        }

        // Prototype flow: any non-hotspot layer with a flow payload becomes
        // a click interaction (03-layer-tree.md: MSImmutableFlowConnection;
        // hotspots keep their raw-layer limited mapping).
        if !self.has_user_prototype.contains(&id)
            && let Some(flow) = layer.get("flow").filter(|f| !f.is_null())
        {
            self.flows.push((id.clone(), flow.clone()));
        }
        if !self.has_user_prototype.contains(&id) && bool_at(layer, "hasCustomPrototypeVisibility")
        {
            match (
                layer["prototypeVisibility"].as_u64(),
                layer["prototypeVisibilityTrigger"].as_u64(),
            ) {
                (Some(mode @ (1 | 2)), Some(trigger @ (2 | 4 | 6))) => {
                    self.visibility
                        .push((id.clone(), mode as u8, trigger as u8))
                }
                (Some(4), Some(1)) => self.visibility.push((id.clone(), 4, 1)),
                _ => import_lossy.push("unsupported-prototype-visibility".into()),
            }
        }
        if bool_at(layer, "isFlowHome") {
            self.flow_homes.push(id.clone());
        }

        if bool_at(layer, "shouldBreakMaskChain") {
            node.mask_chain = Some(crate::scene::MaskChain::Break);
        }
        if let Some(description) = layer["userDescription"].as_str() {
            node.bindings
                .insert("sketchUserDescription".into(), description.into());
        }
        if bool_at(layer, "hasClippingMask") {
            node.mask = true;
            // Sketch's outline clips to the layer path even when it has no
            // fill. The alpha mode instead reads the rendered mask pixels.
            let alpha = layer
                .get("clippingMaskMode")
                .and_then(Value::as_f64)
                .unwrap_or(0.)
                != 0.;
            if !alpha
                && self.futureox_archive
                && let Some(saved) = user_ns.get("outlineMask")
                && node.fills.iter().all(|p| !p.visible)
                && node.strokes.iter().all(|s| !s.visible)
            {
                node.mask_type = Some("outline".into());
                if let Some(vis) = saved.get("fills").and_then(Value::as_array) {
                    for (paint, flag) in node.fills.iter_mut().zip(vis) {
                        if let Some(v) = flag.as_bool() {
                            paint.visible = v;
                        }
                    }
                }
                if let Some(vis) = saved.get("strokes").and_then(Value::as_array) {
                    for (stroke, flag) in node.strokes.iter_mut().zip(vis) {
                        if let Some(v) = flag.as_bool() {
                            stroke.visible = v;
                        }
                    }
                }
            } else {
                node.mask_type = Some(if alpha { "alpha" } else { "shape" }.into());
            }
            if alpha && node.mask_chain.is_none() {
                node.mask_chain = Some(crate::scene::MaskChain::Start);
            }
        }

        // resizingConstraint 6-bit: X=low 3, Y=high 3 (22 号字典,BCConstraint and/ubfx 实证).
        // 63 = 0b111111 is the measured default on ordinary layers (1,860
        // occurrences) and must NOT become a kernel constraint rule.
        if let Some(rc) = layer
            .get("resizingConstraint")
            .and_then(Value::as_u64)
            .filter(|rc| *rc != 63 || bool_at(layer, "hasExplicitConstraints"))
        {
            let x = rc & 0x7;
            let y = (rc >> 3) & 0x7;
            node.constraints = Some(crate::layout::Constraints {
                horizontal: constraint_anchor(x),
                vertical: constraint_anchor(y),
                reference_width: None,
                reference_height: None,
            });
            node.bindings.insert(
                "sketchLegacyConstraints".into(),
                json!({"mask":rc,"model":node.constraints}).to_string(),
            );
            if [x, y].iter().any(|bits| matches!(bits, 3 | 5 | 6)) {
                import_lossy.push("legacy-mixed-flex-constraints-require-native-resize".into());
            }
        }
        // Sketch 2025 modern layout keys (horizontalPins/verticalPins uint
        // masks, horizontalSizing/verticalSizing enums, per-child flexItem),
        // archived under plain/`_`/`__` ivar spellings (08-layout.md; the
        // double-underscore pair is the documented ivar mapping). The public
        // file-format schema does not publish these enums yet — only the
        // legacy 6-bit mask is decoded (22 号字典 §2) — so non-default values
        // are preserved verbatim under their original spelling for lossless
        // round-trip instead of guessed into kernel constraints.
        {
            let mut modern = Map::new();
            for key in [
                "horizontalPins",
                "verticalPins",
                "horizontalSizing",
                "verticalSizing",
                "flexItem",
            ] {
                let found = [format!("__{key}"), format!("_{key}"), key.to_string()]
                    .iter()
                    .find_map(|spelling| {
                        layer
                            .get(spelling)
                            .filter(|v| v.as_u64().is_none_or(|n| n != 0) && !v.is_null())
                            .map(|v| (spelling.clone(), v.clone()))
                    });
                if let Some((spelling, value)) = found {
                    modern.insert(spelling, value);
                }
            }
            if !modern.is_empty() {
                node.bindings
                    .insert("sketchModernLayout".into(), json!(&modern).to_string());
                let mut modeled = Vec::<String>::new();
                for (spelling, value) in &modern {
                    let key = spelling.trim_start_matches('_');
                    if key == "flexItem" && stack_item && value.is_object() {
                        let mut understood = false;
                        if let Some(ignore) = value["ignoreLayout"].as_bool() {
                            node.sizing.get_or_insert_with(Default::default).absolute = ignore;
                            understood = true;
                        }
                        if let Some(align_code) = value.get("alignSelf").and_then(Value::as_u64) {
                            use crate::layout::Align;
                            let mapped = match align_code {
                                0 => Some(Some(Align::Start)),
                                1 => Some(Some(Align::Center)),
                                2 => Some(Some(Align::End)),
                                3 => Some(Some(Align::Stretch)),
                                4 => Some(Some(Align::Baseline)),
                                5 => Some(None),
                                _ => None,
                            };
                            if let Some(align_self) = mapped {
                                node.sizing.get_or_insert_with(Default::default).align_self =
                                    align_self;
                                understood = true;
                            } else {
                                import_lossy
                                    .push("modern-layout-untranslated-fields-retained".into());
                            }
                        }
                        if understood {
                            modeled.push(spelling.clone());
                            if value.as_object().unwrap().keys().any(|k| {
                                !matches!(
                                    k.as_str(),
                                    "_class"
                                        | "ignoreLayout"
                                        | "preserveSpaceWhenHidden"
                                        | "alignSelf"
                                )
                            }) {
                                import_lossy
                                    .push("modern-layout-untranslated-fields-retained".into());
                            }
                        }
                        continue;
                    }
                    let Some(code) = value.as_u64() else { continue };
                    let axis = key.starts_with("vertical");
                    if key.ends_with("Sizing") {
                        use crate::layout::SizeMode;
                        let ratio = if code == 3 {
                            let percentage = layer.get("percentageSize");
                            let saved_ratio =
                                |value| sketch_point(value).map(|size| size[usize::from(axis)]);
                            // Florence archives NSSize as "{width, height}".
                            // In an ordinary native frame the saved bounds
                            // provide the ratio. Our own writes can also carry
                            // its explicitly authored value across a clamp.
                            match (stack_item, parent_frame) {
                                (true, _) => percentage.map_or(Some(0.), saved_ratio),
                                (false, Some(_))
                                    if self.futureox_archive && percentage.is_some() =>
                                {
                                    percentage.and_then(saved_ratio)
                                }
                                (false, Some(parent)) => {
                                    let size = if axis { node.height } else { node.width };
                                    Some(size / parent.size[usize::from(axis)])
                                }
                                _ => None,
                            }
                            .filter(|n| (0. ..=1.).contains(n))
                        } else {
                            None
                        };
                        let mode = match code {
                            0 => Some(SizeMode::Fixed),
                            1 => Some(SizeMode::Hug),
                            2 => Some(SizeMode::Fill),
                            3 if ratio.is_some() => Some(SizeMode::Relative),
                            _ => None,
                        };
                        if let Some(mode) = mode {
                            // Hug is meaningful only for text or auto-layout containers.
                            if mode == SizeMode::Hug
                                && node.kind != "text"
                                && node
                                    .layout
                                    .as_ref()
                                    .is_none_or(|l| l.mode == crate::layout::Flow::None)
                            {
                                continue;
                            }
                            let sizing = node.sizing.get_or_insert_with(Default::default);
                            if axis {
                                sizing.height = mode;
                                sizing.height_ratio = ratio;
                            } else {
                                sizing.width = mode;
                                sizing.width_ratio = ratio;
                            }
                            modeled.push(spelling.clone());
                            if mode == SizeMode::Relative
                                && parent_frame.is_some()
                                && !self.futureox_archive
                            {
                                let pin = if axis {
                                    "verticalPins"
                                } else {
                                    "horizontalPins"
                                };
                                if sketch_layout_value(layer, pin).and_then(Value::as_u64)
                                    == Some(0)
                                    && !modern.keys().any(|key| key.trim_start_matches('_') == pin)
                                    && !node.bindings.contains_key("sketchLegacyConstraints")
                                {
                                    let constraints =
                                        node.constraints.get_or_insert_with(Default::default);
                                    if axis {
                                        constraints.vertical = crate::layout::Anchor::Scale;
                                    } else {
                                        constraints.horizontal = crate::layout::Anchor::Scale;
                                    }
                                }
                            }
                        }
                    } else if key.ends_with("Pins") {
                        if let Some(anchor) = sketch_pin_anchor(code) {
                            let c = node.constraints.get_or_insert_with(|| {
                                let default_pin = |field: &str| {
                                    let raw = sketch_layout_value(layer, field);
                                    if raw.and_then(Value::as_u64) == Some(0) {
                                        crate::layout::Anchor::Scale
                                    } else {
                                        crate::layout::Anchor::default()
                                    }
                                };
                                crate::layout::Constraints {
                                    horizontal: default_pin("horizontalPins"),
                                    vertical: default_pin("verticalPins"),
                                    ..Default::default()
                                }
                            });
                            if axis {
                                c.vertical = anchor
                            } else {
                                c.horizontal = anchor
                            }
                            modeled.push(spelling.clone());
                        }
                    }
                }
                if modeled.len() != modern.len() {
                    import_lossy.push("modern-layout-untranslated-fields-retained".into());
                }
                if !modeled.is_empty() {
                    node.bindings.insert(
                        "sketchModernLayoutModeled".into(),
                        json!(modeled).to_string(),
                    );
                }
            }
            // Sketch 2026.3 stack min/max bounds live on the layer, not inside
            // flexItem. Missing axes are unconstrained.
            for (key, is_min) in [("minSize", true), ("maxSize", false)] {
                let Some(value) = layer.get(key).filter(|value| value.is_object()) else { continue };
                let size = |axis: &str, floor: f64, ceiling: f64| {
                    value.get(axis).and_then(Value::as_f64).filter(|n| {
                        n.is_finite() && *n >= 0. && *n <= ceiling
                    }).map(|n| n.max(floor))
                };
                let width = size("width", if is_min { 0.01 } else { 0.01 }, 1e7);
                let height = size("height", if is_min { 0.01 } else { 0.01 }, 1e7);
                if width.is_none() && height.is_none() {
                    continue;
                }
                let sizing = node.sizing.get_or_insert_with(Default::default);
                if is_min {
                    if let Some(value) = width { sizing.min_width = value; }
                    if let Some(value) = height { sizing.min_height = value; }
                } else {
                    if let Some(value) = width { sizing.max_width = value; }
                    if let Some(value) = height { sizing.max_height = value; }
                }
            }
            if parent_frame.is_some_and(|frame| frame.native || frame.symbol)
                && has_standard_sketch_resize_geometry(&node)
                && layer
                    .get("resizingConstraint")
                    .is_none_or(|value| value.as_u64() == Some(63))
            {
                // Native Frame children explicitly declare unpinned axes
                // with zero-valued fields. Compatibility archives also write
                // zeros on layers with no constraints.
                let declares_zero = |field| {
                    sketch_layout_value(layer, field).and_then(Value::as_u64) == Some(0)
                        && !modern
                            .keys()
                            .any(|key| key.trim_start_matches('_') == field)
                };
                let x = declares_zero("horizontalPins") && declares_zero("horizontalSizing");
                let y = declares_zero("verticalPins") && declares_zero("verticalSizing");
                if parent_frame.is_some_and(|frame| frame.symbol) {
                    // A symbol's authored child still has no model pins.
                    // Only responsive placements read this receipt, after
                    // adding the master reference dimensions. Absent modern
                    // axes and old RC=63 layers keep proportional sizing.
                    if (x || y) && node.constraints.is_none() {
                        node.bindings
                            .insert(SKETCH_FIXED_UNPINNED_AXES.into(), json!([x, y]).to_string());
                    }
                } else if node.kind == "group" {
                    if x && y
                        && node.constraints.is_none()
                        && class == "group"
                        && layer.get("groupBehavior").and_then(Value::as_u64) == Some(0)
                        && layer.pointer("/groupLayout/_class").and_then(Value::as_str)
                            == Some("MSImmutableFreeformGroupLayout")
                    {
                        // A regular group follows the Frame proportionally.
                        // Its children then apply their own pins in that group.
                        node.constraints = Some(crate::layout::Constraints {
                            horizontal: crate::layout::Anchor::Scale,
                            vertical: crate::layout::Anchor::Scale,
                            ..Default::default()
                        });
                    }
                } else if x || y {
                    let constraints = node.constraints.get_or_insert_with(Default::default);
                    if x {
                        constraints.horizontal = crate::layout::Anchor::Scale;
                    }
                    if y {
                        constraints.vertical = crate::layout::Anchor::Scale;
                    }
                    node.bindings
                        .insert(SKETCH_FIXED_UNPINNED_AXES.into(), json!([x, y]).to_string());
                }
            }
        }
        if layer
            .pointer("/exportOptions/shouldTrim")
            .is_some_and(sketch_flag)
        {
            node.bindings
                .insert(SKETCH_TRIM_EXPORT.into(), "true".into());
        }
        if let Some(layer_options) = layer
            .pointer("/exportOptions/layerOptions")
            .and_then(Value::as_u64)
            .filter(|&v| v == 1 || v == 2)
        {
            node.bindings
                .insert("sketchExportLayerOptions".into(), layer_options.to_string());
        }
        if let Some(included) = layer
            .pointer("/exportOptions/includedLayerIds")
            .and_then(Value::as_array)
            .filter(|list| !list.is_empty())
        {
            let ids: Vec<String> = included
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect();
            if !ids.is_empty() {
                node.bindings.insert(
                    "sketchExportIncludedLayerIds".into(),
                    serde_json::to_string(&ids).unwrap(),
                );
            }
        }
        if let Some(formats) = layer
            .get("exportOptions")
            .and_then(|e| e.get("exportFormats"))
            .and_then(Value::as_array)
        {
            for (index, f) in formats.iter().enumerate() {
                let format = f
                    .get("fileFormat")
                    .and_then(Value::as_str)
                    .unwrap_or("png")
                    .to_lowercase();
                let scale = f.get("scale").and_then(Value::as_f64).unwrap_or(1.);
                // Native width and height presets use zero as a sentinel.
                // Only valid absolute sizes are executable by the export planner.
                let absolute = matches!(f["visibleScaleType"].as_u64(), Some(1 | 2))
                    && f["absoluteSize"].as_f64().is_some_and(|v| {
                        (1. ..=f64::from(crate::export::MAX_SIDE)).contains(&v) && v.fract() == 0.
                    });
                if format == "eps" || scale == 0. && !absolute {
                    import_lossy
                        .push("export-setting-preserved-without-local-render-support".into());
                }
                node.export_settings.push(ExportSetting {
                    id: format!("sketch-export-{index}"),
                    format,
                    scale,
                    include_bounding_box: None,
                    suffix: f
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .into(),
                });
                let mut fields = f.as_object().cloned().unwrap_or_default();
                for key in ["_class", "fileFormat", "scale", "name"] {
                    fields.remove(key);
                }
                if !fields.is_empty() {
                    let mut retained = node
                        .bindings
                        .get("sketchExportFormatFields")
                        .and_then(|raw| serde_json::from_str::<Vec<Value>>(raw).ok())
                        .unwrap_or_default();
                    retained.push(json!({"index":index,"fields":fields}));
                    node.bindings.insert(
                        "sketchExportFormatFields".into(),
                        serde_json::to_string(&retained).unwrap(),
                    );
                }
            }
        }

        let child_stack = node.layout.as_ref().is_some_and(|layout| {
            matches!(
                layout.mode,
                crate::layout::Flow::Horizontal | crate::layout::Flow::Vertical
            )
        });
        let child_frame = (node.kind == "frame"
            && !node.graphic
            && node
                .layout
                .as_ref()
                .is_none_or(|layout| layout.mode == crate::layout::Flow::None))
        .then_some(SketchParentFrame {
            size: [node.width, node.height],
            native: self.native_archive
                && class == "group"
                && layer.get("groupBehavior").and_then(Value::as_u64) == Some(1),
            symbol: self.ghent_symbols && class == "symbolMaster",
        });
        let mut children = Vec::new();
        if let Some(layers) = layer.get("layers").and_then(Value::as_array) {
            for child in layers {
                let child_id = self.layer_in_library(
                    child,
                    inside_artboard || class == "artboard",
                    child_stack,
                    library_copy,
                    child_frame,
                );
                if node.graphic
                    && let Some(member) = self.nodes.get_mut(&child_id)
                    && member.constraints.is_none()
                {
                    member
                        .bindings
                        .insert("sketchGraphicReferenceOnly".into(), "true".into());
                }
                children.push(child_id);
            }
        }
        let reverse_archive = node
            .layout
            .as_ref()
            .and_then(|layout| layout.stacking_order)
            == Some(crate::layout::StackingOrder::LastOnTop);
        if reverse_archive {
            // Sketch keeps its archived flow order even when the last item
            // paints on top. The kernel keeps child storage in painter order.
            children.reverse();
        }
        node.children = children;
        if style
            .pointer("/contextSettings/isProgressive")
            .is_some_and(sketch_flag)
            && !crate::sketch_fade::active(&node)
        {
            import_lossy.push(FADE_WARNING.into());
        }
        if is_section {
            node.component_set = false;
            if behavior == Some(3) {
                sections::import_set(&mut node, layer, &mut self.nodes, &mut import_lossy);
            }
        }
        if class == "group" && node.kind == "group" {
            node.bindings
                .insert("sketchSourceGroup".into(), "true".into());
        }
        if class == "shapeGroup" {
            let mut operations = layer
                .get("layers")
                .and_then(Value::as_array)
                .map(|children| {
                    children
                        .iter()
                        .map(|child| {
                            child
                                .get("booleanOperation")
                                .and_then(Value::as_i64)
                                .unwrap_or(-1)
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            if reverse_archive {
                operations.reverse();
            }
            node.bindings.insert("sketchSourceShapeGroup".into(), json!({
                "parentOperation":layer.get("booleanOperation").and_then(Value::as_i64).unwrap_or(-1),
                "nativeBooleanCodes": true,
                "windingRule":style.get("windingRule").or_else(||layer.get("windingRule")).and_then(Value::as_i64).unwrap_or(1),
                "operations":operations,
                "children":node.children,
            }).to_string());
        }
        if !import_lossy.is_empty() {
            node.bindings.insert(
                "sketchImportLossy".into(),
                serde_json::to_string(&import_lossy).unwrap_or_default(),
            );
        }
        if let Some(uuid) = layer.get("do_objectID").and_then(Value::as_str) {
            let uuid = uuid.to_ascii_uppercase();
            if renamed.is_some() {
                self.uuids.entry(uuid).or_insert_with(|| id.clone());
            } else {
                self.uuids.insert(uuid, id.clone());
            }
        }
        if let Some(info) = layer.get("userInfo").and_then(Value::as_object) {
            let plugin: Map<String, Value> = info
                .iter()
                .filter(|(key, _)| key.as_str() != "com.futureox.design-kernel")
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            if !plugin.is_empty() {
                node.bindings
                    .insert("sketchPluginUserInfo".into(), json!(plugin).to_string());
            }
        }
        store_sketch_layer_flags(&mut node, layer);
        if node.kind == "slice" {
            node.fills.clear();
            node.strokes.clear();
            node.effects.clear();
            node.children.clear();
            node.network = None;
            node.mask = false;
        }
        adaptable_capture(&mut node);
        self.nodes.insert(id.clone(), node);
        id
    }
}

const SKETCH_USER_JSON_BUDGET: usize = 1_048_576;
const SKETCH_ASSET_IMAGE_BYTES: &str = "sketchAssetImageBytes";

fn is_asset_image_file_reference(entry: &Value) -> bool {
    entry["_class"] == "MSJSONFileReference" && entry["_ref_class"] == "MSImageData"
}

fn sketch_asset_image_member(entry: &Value) -> Option<std::borrow::Cow<'_, str>> {
    use std::borrow::Cow;
    let reference = entry["_ref"].as_str()?;
    let member = if reference.starts_with("images/") {
        Cow::Borrowed(reference)
    } else {
        Cow::Owned(format!("images/{reference}"))
    };
    crate::sketch::archive::safe_path(&member).then_some(member)
}

fn retain_sketch_asset_images(
    document: &Value,
    files: &BTreeMap<String, Vec<u8>>,
    containers: &mut BTreeMap<String, Value>,
) -> Result<()> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let Some(assets) = document.pointer("/assets/images").and_then(Value::as_array) else {
        return Ok(());
    };
    let mut retained = Map::new();
    let mut remaining = crate::capacity::document_byte_limit();
    for asset in assets
        .iter()
        .filter(|entry| is_asset_image_file_reference(entry))
    {
        if let Some(member) = sketch_asset_image_member(asset)
            && !retained.contains_key(member.as_ref())
            && let Some(bytes) = files.get(member.as_ref())
        {
            let encoded_bytes = bytes.len().div_ceil(3).saturating_mul(4);
            remaining = remaining
                .checked_sub(encoded_bytes)
                .ok_or_else(|| archive_limit("document asset representation bytes"))?;
            retained.insert(member.into_owned(), Value::String(STANDARD.encode(bytes)));
        }
    }
    if !retained.is_empty() {
        containers.insert(SKETCH_ASSET_IMAGE_BYTES.into(), Value::Object(retained));
    }
    Ok(())
}

fn export_sketch_asset_images(
    document: &mut Value,
    doc: &Document,
    output: &mut ExportedImages,
) -> Result<()> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let Some(assets) = document
        .pointer_mut("/assets/images")
        .and_then(Value::as_array_mut)
    else {
        return Ok(());
    };
    if !assets.iter().any(is_asset_image_file_reference) {
        return Ok(());
    }
    let retained = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get(SKETCH_ASSET_IMAGE_BYTES));
    let mut emitted: BTreeSet<_> = output
        .entries
        .iter()
        .map(|(path, _)| path.clone())
        .collect();
    let limits = archive_limits();
    let modeled_bytes: u64 = output
        .entries
        .iter()
        .map(|(_, bytes)| bytes.len() as u64)
        .sum();
    let mut remaining = limits.total.saturating_sub(modeled_bytes);
    for asset in std::mem::take(assets) {
        if is_asset_image_file_reference(&asset) {
            let Some(member) = sketch_asset_image_member(&asset) else {
                continue;
            };
            if !emitted.contains(member.as_ref()) {
                if let Some(encoded) = retained
                    .and_then(|files| files.get(member.as_ref()))
                    .and_then(Value::as_str)
                {
                    if encoded.len() as u64
                        > limits.entry.min(remaining).div_ceil(3).saturating_mul(4)
                    {
                        return Err(archive_limit("document asset expanded bytes"));
                    }
                    let Ok(bytes) = STANDARD.decode(encoded) else {
                        continue;
                    };
                    if bytes.len() as u64 > limits.entry {
                        return Err(archive_limit("document asset entry expanded bytes"));
                    }
                    remaining = remaining
                        .checked_sub(bytes.len() as u64)
                        .ok_or_else(|| archive_limit("document asset total expanded bytes"))?;
                    emitted.insert(member.to_string());
                    output.entries.push((member.into_owned(), bytes));
                } else {
                    // Older FD documents may hold the raw JSON inventory
                    // alone. Do not publish a reference to an absent member.
                    continue;
                }
            }
        }
        assets.push(asset);
    }
    Ok(())
}

fn sketch_bool(value: Option<&Value>) -> Option<bool> {
    match value? {
        Value::Bool(flag) => Some(*flag),
        Value::Number(number) => match number.as_u64() {
            Some(0) => Some(false),
            Some(1) => Some(true),
            _ => None,
        },
        _ => None,
    }
}

fn sketch_archived_field(layer: &Value, key: &str, keep_zero: bool) -> Option<(String, Value)> {
    for prefix in ["__", "_", ""] {
        let spelling = format!("{prefix}{key}");
        let Some(value) = layer.get(&spelling).filter(|value| !value.is_null()) else {
            continue;
        };
        if !keep_zero && value.as_u64() == Some(0) {
            continue;
        }
        if value.as_f64().is_some_and(|number| !number.is_finite()) {
            continue;
        }
        return Some((spelling, value.clone()));
    }
    None
}

/// Source-only layer switches, including the dormant clipping mode on a Group.
fn sketch_layer_flags(layer: &Value) -> Map<String, Value> {
    let class = layer.get("_class").and_then(Value::as_str).unwrap_or("");
    let mut flags = Map::new();
    // Sketch retains the previous clipping mode after a Frame becomes a Group.
    // The Group still paints and picks descendants outside its stored frame.
    let behavior = layer.get("groupBehavior");
    if class == "group" && behavior.is_none_or(|value| value.as_i64() == Some(0)) {
        if let Some(value) = behavior {
            flags.insert("groupBehavior".into(), value.clone());
        }
        if let Some(code @ 0..=2) = layer["clippingBehavior"].as_i64() {
            flags.insert("clippingBehavior".into(), json!(code));
        }
    }
    if sketch_bool(layer.get("nameIsFixed")) == Some(true) {
        flags.insert("nameIsFixed".into(), json!(true));
    }
    if let Some(value) = layer
        .get("layerListExpandedType")
        .filter(|value| value.as_i64().is_some_and(|code| code != 0))
    {
        flags.insert("layerListExpandedType".into(), value.clone());
    }
    if sketch_bool(layer.get("isFixedToViewport")) == Some(true) {
        flags.insert("isFixedToViewport".into(), json!(true));
    }
    if class == "symbolMaster" && sketch_bool(layer.get("allowsOverrides")) == Some(false) {
        flags.insert("allowsOverrides".into(), json!(false));
    }
    if matches!(class, "artboard" | "symbolMaster")
        && sketch_bool(layer.get("resizesContent")) == Some(true)
    {
        flags.insert("resizesContent".into(), json!(true));
    }
    if class == "symbolInstance" {
        if let Some(scale) = layer.get("scale").filter(|value| {
            value
                .as_f64()
                .is_some_and(|scale| scale.is_finite() && scale != 1.)
        }) {
            flags.insert("scale".into(), scale.clone());
        }
        for key in ["horizontalSpacing", "verticalSpacing"] {
            if let Some(value) = layer
                .get(key)
                .filter(|value| value.as_f64().is_some_and(|number| number.is_finite()))
            {
                flags.insert(key.into(), value.clone());
            }
        }
    }
    flags
}

const SKETCH_PADDING_SIDES: [&str; 4] =
    ["topPadding", "rightPadding", "bottomPadding", "leftPadding"];

fn sketch_padding_value(value: &Value) -> bool {
    value
        .as_f64()
        .is_some_and(|n| (0.0..=100_000.0).contains(&n))
}

fn sketch_padding_selection(value: &Value) -> Option<u64> {
    value.as_u64().filter(|mode| *mode <= 2)
}

fn store_sketch_container_options(layer: &Value, node: &Node, flags: &mut Map<String, Value>) {
    if !matches!(
        layer["_class"].as_str(),
        Some("group" | "artboard" | "canvasFrame" | "frame")
    ) {
        return;
    }
    if node.kind == "frame"
        && let Some(code @ 0..=2) = layer["clippingBehavior"].as_i64()
    {
        flags.insert("clippingBehavior".into(), json!(code));
    }
    if let Some(selection) = sketch_padding_selection(&layer["paddingSelection"]) {
        flags.insert("paddingSelection".into(), json!(selection));
    }
    // Active stack padding is already authored in Layout. A freeform container
    // still owns these native values after Sketch removes the stack solver.
    if layer["groupLayout"]["_class"].as_str() != Some("MSImmutableFlexGroupLayout") {
        for key in SKETCH_PADDING_SIDES {
            if let Some(value) = layer.get(key).filter(|v| sketch_padding_value(v)) {
                flags.insert(key.into(), value.clone());
            }
        }
    }
}

fn store_sketch_layer_flags(node: &mut Node, layer: &Value) {
    let mut flags = sketch_layer_flags(layer);
    store_sketch_container_options(layer, node, &mut flags);
    if flags.get("isFixedToViewport").and_then(Value::as_bool) == Some(true) {
        node.fixed_to_viewport = Some(true);
    }
    if flags.is_empty() {
        return;
    }
    if let Ok(raw) = serde_json::to_string(&flags) {
        node.bindings.insert("sketchLayerFlags".into(), raw);
    }
}

/// The page's single solid fill is the Sketch canvas color. Its disabled
/// value remains editable, independent of the current display background.
pub fn sketch_page_color(style: &Value, space: ColorSpace) -> Option<(bool, String)> {
    let fill = style.get("fills")?.as_array()?.first()?;
    if fill.get("fillType").and_then(Value::as_u64).unwrap_or(0) != 0 || fill.get("image").is_some()
    {
        return None;
    }
    let color = fill.get("color")?.as_object()?;
    let mut byte_aligned = true;
    for key in ["red", "green", "blue"] {
        let channel = color
            .get(key)?
            .as_f64()
            .filter(|v| (0. ..=1.).contains(v))?;
        // Sketch writes byte colors with about 15 significant digits. Do
        // not quantize genuinely fractional channels to the nearest byte.
        byte_aligned &= (channel - (255. * channel).round() / 255.).abs() <= 1e-15;
    }
    let alpha = color.get("alpha").and_then(Value::as_f64).unwrap_or(1.);
    if !(0. ..=1.).contains(&alpha) {
        return None;
    }
    let value = if byte_aligned && alpha == 1. {
        color_hex(&fill["color"])
    } else {
        sketch_css_color(&fill["color"], space, alpha)
    };
    Some((sketch_bool(fill.get("isEnabled")).unwrap_or(true), value))
}

fn export_sketch_page_color(
    doc: &Document,
    authored: &Page,
    map: &mut Map<String, Value>,
) -> Result<()> {
    let stored = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("sketchPageMetadata"))
        .and_then(|pages| pages.get(&authored.id))
        .and_then(|page| page.get("canvasColor"));
    // Explicit colors from other layouts and earlier documents remain
    // authoritative. The editor's legacy unconfigured backdrops are neutral.
    let neutral = ["#ffffff", "#f5f5f5", "#eeeff3"]
        .iter()
        .any(|s| authored.background.eq_ignore_ascii_case(s));
    let active = !neutral || stored.is_some_and(|color| color["enabled"].as_bool() == Some(true));
    let value = if active {
        authored.background.as_str()
    } else if let Some(value) = stored.and_then(|color| color["color"].as_str()) {
        value
    } else {
        return Ok(());
    };
    let color = hex_to_rgba(value, 1., doc.color_management.unwrap_or_default())?;
    map.insert(
        "style".into(),
        json!({"_class":"style","fills":[{
            "_class":"fill", "fillType":0, "isEnabled":active, "color":color,
        }]}),
    );
    Ok(())
}

/// Narrow source-page adapter. Use the same color-space conversion and
/// disabled-swatch rules as complete archive export.
#[cfg(not(target_arch = "wasm32"))]
pub fn sketch_page_style(doc: &Document, page: &Page) -> Result<Option<Value>> {
    let mut fields = Map::new();
    export_sketch_page_color(doc, page, &mut fields)?;
    Ok(fields.remove("style"))
}

fn sketch_page_metadata(page: &Value) -> Map<String, Value> {
    let mut fields = sketch_layer_flags(page);
    for key in [
        "horizontalPins",
        "verticalPins",
        "horizontalSizing",
        "verticalSizing",
        "flexItem",
        "prototypeVisibility",
        "prototypeVisibilityTrigger",
    ] {
        if let Some((spelling, value)) = sketch_archived_field(page, key, false) {
            fields.insert(spelling, value);
        }
    }
    if let Some((spelling, value)) = sketch_archived_field(page, "paddingSelection", true) {
        fields.insert(spelling, value);
    }
    fields
}

fn retain_sketch_document_fields(
    document: &Value,
    current_page: Option<(usize, String)>,
    containers: &mut BTreeMap<String, Value>,
) {
    if let Some((index, id)) = current_page {
        if index != 0 {
            containers.insert("currentPageIndex".into(), json!(index));
        }
        containers.insert("sketchCurrentPageId".into(), Value::String(id));
    }
    for key in ["enableLayerInteraction", "enableSliceInteraction"] {
        if let Some(value) = document.get(key).filter(|value| value.is_boolean()) {
            containers.insert(key.into(), value.clone());
        }
    }
}

fn sketch_current_page_index(doc: &Document) -> usize {
    let Some(system) = &doc.design_system else {
        return 0;
    };
    let containers = &system.sketch_containers;
    if let Some(id) = containers
        .get("sketchCurrentPageId")
        .and_then(Value::as_str)
    {
        return doc.pages.iter().position(|page| page.id == id).unwrap_or(0);
    }
    containers
        .get("currentPageIndex")
        .and_then(Value::as_u64)
        .and_then(|index| usize::try_from(index).ok())
        .filter(|index| *index < doc.pages.len())
        .unwrap_or(0)
}

fn retain_sketch_user_json(
    files: &BTreeMap<String, Vec<u8>>,
    containers: &mut BTreeMap<String, Value>,
) {
    let Some(bytes) = files
        .get("user.json")
        .filter(|bytes| bytes.len() <= SKETCH_USER_JSON_BUDGET)
    else {
        return;
    };
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return;
    };
    if value.as_object().is_some_and(|map| !map.is_empty()) {
        containers.insert("sketchUser".into(), value);
    }
}

fn apply_sketch_container_options(
    layer: &mut Map<String, Value>,
    node: &Node,
    flags: &Map<String, Value>,
) {
    if !matches!(
        layer.get("_class").and_then(Value::as_str),
        Some("group" | "artboard" | "canvasFrame" | "frame")
    ) {
        return;
    }
    if node.kind == "frame"
        && let Some(code @ 0..=2) = flags.get("clippingBehavior").and_then(Value::as_i64)
        && (code != 2) == node.clip
    {
        // Default and explicit clipping are both effective on a frame. Preserve
        // the distinction until an authored change makes the source code stale.
        layer.insert("clippingBehavior".into(), json!(code));
    }
    let active = layer
        .get("groupLayout")
        .and_then(|v| v.get("_class"))
        .and_then(Value::as_str)
        == Some("MSImmutableFlexGroupLayout");
    if !active {
        for key in SKETCH_PADDING_SIDES {
            if let Some(value) = flags.get(key).filter(|v| sketch_padding_value(v)) {
                layer.insert(key.into(), value.clone());
                layer
                    .entry("groupLayout")
                    .or_insert_with(|| json!({"_class":"MSImmutableFreeformGroupLayout"}));
            }
        }
    }
    if let Some(selection) = flags
        .get("paddingSelection")
        .and_then(sketch_padding_selection)
    {
        let compatible = !active
            || node.layout.as_ref().is_some_and(|layout| {
                let [top, right, bottom, left] = layout.padding;
                selection == 2 || top == bottom && left == right && (selection == 1 || top == left)
            });
        if compatible {
            layer.insert("paddingSelection".into(), json!(selection));
        }
    }
}

fn apply_sketch_layer_flags(layer: &mut Map<String, Value>, node: &Node) {
    let Some(raw) = node.bindings.get("sketchLayerFlags") else {
        return;
    };
    let Ok(flags) = serde_json::from_str::<Map<String, Value>>(raw) else {
        return;
    };
    apply_sketch_container_options(layer, node, &flags);
    let class = layer
        .get("_class")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    if class == "group" && node.kind == "group" {
        if flags.get("groupBehavior").and_then(Value::as_i64) == Some(0) {
            layer.insert("groupBehavior".into(), json!(0));
        }
        if let Some(code @ 0..=2) = flags.get("clippingBehavior").and_then(Value::as_i64) {
            layer.insert("clippingBehavior".into(), json!(code));
        }
    }
    if flags.get("nameIsFixed").and_then(Value::as_bool) == Some(true) {
        layer.insert("nameIsFixed".into(), json!(true));
    }
    if let Some(value) = flags
        .get("layerListExpandedType")
        .filter(|value| value.as_i64().is_some_and(|code| code != 0))
    {
        layer.insert("layerListExpandedType".into(), value.clone());
    }
    // An authored schema-37 value wins. Older documents keep the flag that
    // import stored before the field existed.
    if node.fixed_to_viewport.is_none()
        && flags.get("isFixedToViewport").and_then(Value::as_bool) == Some(true)
    {
        layer.insert("isFixedToViewport".into(), json!(true));
    }
    if class == "symbolMaster"
        && flags.get("allowsOverrides").and_then(Value::as_bool) == Some(false)
    {
        layer.insert("allowsOverrides".into(), json!(false));
    }
    if matches!(class.as_str(), "artboard" | "symbolMaster")
        && flags.get("resizesContent").and_then(Value::as_bool) == Some(true)
    {
        layer.insert("resizesContent".into(), json!(true));
    }
    if class == "symbolInstance" {
        if let Some(scale) = flags
            .get("scale")
            .filter(|value| value.as_f64().is_some_and(|scale| scale.is_finite()))
        {
            layer.insert("scale".into(), scale.clone());
        }
        for key in ["horizontalSpacing", "verticalSpacing"] {
            if let Some(value) = flags
                .get(key)
                .filter(|value| value.as_f64().is_some_and(|number| number.is_finite()))
            {
                layer.insert(key.into(), value.clone());
            }
        }
    }
}

fn overlay_sketch_page_metadata(doc: &Document, page_id: &str, page: &mut Map<String, Value>) {
    let Some(fields) = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("sketchPageMetadata"))
        .and_then(|pages| pages.get(page_id))
        .and_then(Value::as_object)
    else {
        return;
    };
    for (key, value) in fields {
        if matches!(
            key.as_str(),
            "_class"
                | "do_objectID"
                | "layers"
                | "name"
                | "frame"
                | "style"
                | "userInfo"
                | "canvasColor"
        ) {
            continue;
        }
        page.insert(key.clone(), value.clone());
    }
}

/// Sketch artboard grids → kernel layout grid (21 号 P1-10). The archived
/// field set follows the fig2sketch `LayoutGrid`/`SimpleGrid` dataclasses
/// plus the Marina `Layout` schema names (22 号字典 §7): `layout` is the
/// column grid, `grid` the square one. Sketch stores neither the grid color
/// nor opacity in the document (app-level preferences), so imports pick the
/// reference default and both numbers round-trip through our userInfo
/// namespace instead. Fields without a kernel home are reported, not
/// silently dropped.
fn import_layout_grid(node: &mut Node, layer: &Value, lossy: &mut Vec<String>) {
    if node.layout_grid.is_some() || !node.layout_grids.is_empty() {
        return;
    }
    let notes = |lossy: &mut Vec<String>, note: &str| {
        if !lossy.iter().any(|n| n == note) {
            lossy.push(note.into());
        }
    };
    let mut imported: Vec<crate::scene::LayoutGrid> = Vec::new();
    if let Some(lg) = layer.get("layout").filter(|g| bool_at(g, "isEnabled")) {
        let count = lg
            .get("numberOfColumns")
            .and_then(Value::as_u64)
            .or_else(|| lg.get("columnsCount").and_then(Value::as_u64))
            .unwrap_or(12)
            .clamp(1, 64) as u32;
        let row = lg
            .get("drawHorizontal")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            && !lg
                .get("drawVertical")
                .and_then(Value::as_bool)
                .unwrap_or(true);
        let extent = if row { node.height } else { node.width };
        let gutter = if row {
            f64_at(lg, "gutterHeight").max(0.)
        } else {
            f64_at(lg, "gutterWidth").max(0.)
        };
        // The archived dict has a single offset field (horizontalOffset);
        // row grids ride it too — the corpus has no separate vertical name.
        let mut margin = f64_at(lg, "horizontalOffset").max(0.);
        if bool_at(lg, "guttersOutside") {
            notes(lossy, "layout-grid-gutters-outside->inside");
        }
        // Column width is derived from the extent in the kernel model; when
        // the archived fixed width disagrees, recenter the margin so the
        // derived track matches the authored one.
        if let Some(column_width) = lg
            .get("columnWidth")
            .and_then(Value::as_f64)
            .filter(|w| *w > 0.)
        {
            let span = count as f64 * column_width + (count as f64 - 1.) * gutter;
            if span <= extent && extent > 0. {
                let centered = (extent - span) / 2.;
                if (centered - margin).abs() > 1e-6 {
                    notes(lossy, "layout-grid-offset-recentered-for-columnWidth");
                }
                margin = centered;
            }
        }
        if let Some(total) = lg
            .get("totalWidth")
            .and_then(Value::as_f64)
            .filter(|t| *t > 0.)
        {
            notes(lossy, "layout-grid-totalWidth-approximated");
            let _ = total;
        }
        let draw_horizontal = lg
            .get("drawHorizontal")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let draw_vertical = lg
            .get("drawVertical")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if lg.get("drawHorizontalLines").and_then(Value::as_bool) == Some(true) {
            notes(lossy, "layout-grid-baselines-omitted");
        }
        notes(lossy, "layout-grid-color-not-in-sketch-document");
        if draw_horizontal && draw_vertical {
            let row_gutter = f64_at(lg, "gutterHeight").max(0.);
            imported.push(crate::scene::LayoutGrid {
                axis: "column".into(),
                count,
                gutter,
                margin,
                color: "#ff0000".into(),
                visible: true,
                opacity: 0.1,
                alignment: None,
                section_size: None,
            });
            imported.push(crate::scene::LayoutGrid {
                axis: "row".into(),
                count,
                gutter: row_gutter,
                margin,
                color: "#ff0000".into(),
                visible: true,
                opacity: 0.1,
                alignment: None,
                section_size: None,
            });
        } else {
            imported.push(crate::scene::LayoutGrid {
                axis: if row { "row".into() } else { "column".into() },
                count,
                gutter,
                margin,
                color: "#ff0000".into(),
                visible: true,
                opacity: 0.1,
                alignment: None,
                section_size: None,
            });
        }
    }
    if let Some(sg) = layer.get("grid").filter(|g| bool_at(g, "isEnabled")) {
        let cell = f64_at(sg, "gridSize").max(1.);
        let count = ((node.width.max(1.) / cell).floor() as u32).clamp(1, 64);
        let remainder = node.width - count as f64 * cell;
        if remainder.abs() > 1e-6 {
            notes(lossy, "simple-grid-alignment-centered");
        }
        notes(lossy, "simple-grid-thickGridTimes-omitted");
        notes(lossy, "layout-grid-color-not-in-sketch-document");
        imported.push(crate::scene::LayoutGrid {
            axis: "uniform".into(),
            count,
            gutter: 0.,
            margin: (remainder / 2.).max(0.),
            color: "#ff0000".into(),
            visible: true,
            opacity: 0.1,
            alignment: None,
            section_size: None,
        });
    }
    if imported.len() == 1 {
        node.layout_grid = Some(imported.pop().unwrap().into());
    } else if imported.len() > 1 {
        node.layout_grids = imported.into();
    }
}

/// P1-13 import: foreign symbols (MSImmutableForeignSymbol family). The
/// embedded symbolMaster copy becomes a local master node so instances
/// reference its symbolID as usual; the library origin rides node bindings
/// and the whole entry — originalMaster included — is kept verbatim for
/// re-export. Entries without an embedded copy cannot become masters; they
/// are preserved raw at the document level, never silently dropped.
fn foreign_symbol_import(
    importer: &mut Importer,
    document: &Value,
    sketch_containers: &mut BTreeMap<String, Value>,
    sets: bool,
) {
    let (container, embedded, binding, missing) = if sets {
        (
            "foreignVariantSets",
            "variantSet",
            foreign_sets::RAW,
            foreign_sets::UNRESOLVED,
        )
    } else {
        (
            "foreignSymbols",
            "symbolMaster",
            "sketchForeignSymbolRaw",
            "foreignSymbolsUnresolved",
        )
    };
    let Some(entries) = document.get(container).and_then(Value::as_array) else {
        return;
    };
    let mut unresolved = Vec::new();
    for entry in entries {
        let Some(master) = entry.get(embedded).filter(|m| {
            m.is_object() && (!sets || m["_class"] == "group" && m["groupBehavior"] == 3)
        }) else {
            unresolved.push(entry.clone());
            continue;
        };
        let library_id = entry
            .get("libraryID")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let entry_id = entry
            .get("do_objectID")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let symbol_id = master
            .get("symbolID")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let copy = format!("sketch/foreign/{library_id}/{entry_id}/{symbol_id}");
        let id = importer.layer_in_library(master, false, false, Some(&copy), None);
        let mut source = entry.clone();
        if let Some(map) = source
            .get_mut("remoteToLocalIDMap")
            .and_then(Value::as_object_mut)
        {
            let mut scoped_ids = BTreeMap::new();
            let mut visited = std::collections::BTreeSet::new();
            let mut pending = vec![id.as_str()];
            while let Some(id) = pending.pop() {
                let Some(node) = importer.nodes.get(id).filter(|_| visited.insert(id)) else {
                    continue;
                };
                if let Some(wire) = node.bindings.get("sketchLayerFromLibraryObjectID") {
                    scoped_ids.insert(wire.to_ascii_uppercase(), node.id.as_str());
                }
                pending.extend(node.children.iter().map(String::as_str));
            }
            for local in map.values_mut() {
                if let Some(wire) = local.as_str().map(str::to_ascii_uppercase)
                    && let Some(mapped) = scoped_ids
                        .get(&wire)
                        .copied()
                        .or_else(|| importer.uuids.get(&wire).map(String::as_str))
                {
                    *local = json!(mapped);
                }
            }
        }
        if let Some(node) = importer.nodes.get_mut(&id) {
            node.bindings
                .insert("sketchForeignLibraryID".into(), library_id.into());
            if let Ok(raw) = serde_json::to_string(&source) {
                node.bindings.insert(binding.into(), raw);
            }
            // The library link itself is static: updates published to the
            // source library never flow into the local copy.
            node.bindings.insert(
                "interopLimited".into(),
                "sketch-foreign-symbol:library-link-static;originalMaster-preserved-raw".into(),
            );
        }
    }
    if !unresolved.is_empty() {
        sketch_containers.insert(missing.into(), Value::Array(unresolved));
    }
}

/// Import a `.sketch` bundle into the kernel document model.
///
/// Hotspot layers are admitted through a limited mapping (see the
/// `"hotspot"` arm in [`Importer::layer`]): their prototype flow payload is
/// preserved verbatim in `bindings.sketchRawLayer` and flagged via
/// `bindings.interopLimited` instead of being dropped or disguised.
// Validate both namespaces before adopting any layers or resources. Two native
// definitions must never silently overwrite one another, including aliases in
// our optional original-ID metadata and collisions across paint/text containers.
fn validate_sketch_shared_style_ids(document: &Value) -> Result<()> {
    let aliases = document.pointer("/userInfo/com.futureox.design-kernel/sharedStyleIds");
    let mut wire_ids = std::collections::BTreeSet::new();
    let mut resolved_ids = std::collections::BTreeSet::new();
    for container in ["layerStyles", "layerTextStyles"] {
        let Some(objects) = document
            .get(container)
            .and_then(|c| c.get("objects"))
            .and_then(Value::as_array)
        else {
            continue;
        };
        for object in objects {
            let Some(wire) = object.get("do_objectID").and_then(Value::as_str) else {
                continue;
            };
            if !wire_ids.insert(wire) {
                return Err(Error::MalformedJson(
                    "duplicate shared style wire ID across definitions".into(),
                ));
            }
            let resolved = match aliases.and_then(|ids| ids.get(wire)) {
                Some(value) => value.as_str().filter(|id| !id.is_empty()).ok_or_else(|| {
                    Error::MalformedJson("invalid shared style original-ID mapping".into())
                })?,
                None => wire,
            };
            if !resolved_ids.insert(resolved) {
                return Err(Error::MalformedJson(
                    "duplicate resolved shared style ID across definitions".into(),
                ));
            }
        }
    }
    Ok(())
}

pub fn import_sketch(bytes: &[u8]) -> Result<Document> {
    let files =
        crate::sketch::archive::read(bytes).map_err(|e| Error::Unsupported(e.to_string()))?;
    import_sketch_files(&files)
}

fn import_sketch_files(files: &BTreeMap<String, Vec<u8>>) -> Result<Document> {
    import_sketch_file_roles(files, false)
}

fn import_sketch_file_roles(files: &BTreeMap<String, Vec<u8>>, library: bool) -> Result<Document> {
    let meta = json_part(files, "meta.json")?;
    let document = json_part(files, "document.json")?;
    let mut page_index: BTreeMap<String, Value> = BTreeMap::new();
    for (name, data) in files {
        if let Some(page_id) = name
            .strip_prefix("pages/")
            .and_then(|n| n.strip_suffix(".json"))
        {
            let value = serde_json::from_slice::<Value>(data)
                .map_err(|e| Error::MalformedJson(format!("{name}: {e}")))?;
            page_index.insert(page_id.into(), value);
        }
    }

    import_sketch_parts(
        files,
        &meta,
        &document,
        &page_index,
        None,
        &Default::default(),
        library,
    )
}

// Both archive and native-source imports execute the same semantic codec.
// Parsed native windows borrow their values instead of serializing and then
// parsing the complete layer tree again.
fn import_sketch_parts(
    files: &BTreeMap<String, Vec<u8>>,
    meta: &Value,
    document: &Value,
    page_index: &BTreeMap<String, Value>,
    page_references: Option<&Value>,
    source_bitmaps: &SourceBitmapRefs,
    library: bool,
) -> Result<Document> {
    validate_sketch_shared_style_ids(&document)?;

    let mut doc = Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 1,
        color_management: None,
        raster_profile: None,
        id: document
            .get("do_objectID")
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .map(|v| sketch_id(v).to_lowercase())
            .unwrap_or_else(|| "imported-sketch".into()),
        name: meta
            .get("appVersion")
            .and_then(Value::as_str)
            .map(|v| format!("Imported from Sketch {v}"))
            .unwrap_or_else(|| "Imported from Sketch".into()),
        pages: Vec::new(),
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    };

    // Restore private text identities only when this archive still owns their resources.
    let font_aliases = crate::interop_resources::import_fonts(document, files, &mut doc)?;
    // Foreign library styles carry an embedded localSharedStyle. Admit that
    // definition so a layerStyle/textStyle override can resolve by either the
    // local id or the remote id. The raw foreign container stays untouched.
    let mut style_inputs: Vec<(&str, &Value, bool, Option<&str>)> = Vec::new();
    for (container, kind) in [("layerStyles", "paint"), ("layerTextStyles", "text")] {
        if let Some(objects) = document
            .get(container)
            .and_then(|c| c.get("objects"))
            .and_then(Value::as_array)
        {
            for object in objects {
                style_inputs.push((kind, object, false, None));
            }
        }
    }
    for (container, kind) in [
        ("foreignLayerStyles", "paint"),
        ("foreignTextStyles", "text"),
    ] {
        if let Some(entries) = document.get(container).and_then(Value::as_array) {
            for entry in entries {
                if let Some(object) = entry
                    .get("localSharedStyle")
                    .filter(|value| value.is_object())
                {
                    style_inputs.push((
                        kind,
                        object,
                        true,
                        entry.get("remoteStyleID").and_then(Value::as_str),
                    ));
                }
            }
        }
    }
    let shared_paint_sources = style_inputs
        .iter()
        .filter_map(|&(kind, object, _, _)| {
            if kind != "paint" {
                return None;
            }
            let id = object.get("do_objectID")?.as_str()?;
            let style = object.get("value").or_else(|| object.get("style"))?;
            style.get("fills")?.as_array()?;
            Some((id, style))
        })
        .collect();
    let mut shared_text_fonts = BTreeMap::new();
    for &(_, object, _, remote_id) in style_inputs.iter().filter(|(kind, ..)| *kind == "text") {
        let (Some(id), Some(attributes)) = (
            object.get("do_objectID").and_then(Value::as_str),
            object
                .get("value")
                .or_else(|| object.get("style"))
                .and_then(|style| style.pointer("/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes")),
        ) else {
            continue;
        };
        shared_text_fonts.insert(id, attributes);
        if let Some(remote) = remote_id.filter(|id| !id.is_empty()) {
            shared_text_fonts.insert(remote, attributes);
        }
    }
    let mut importer = Importer {
        source_bitmaps,
        image_sources: Default::default(),
        available_fonts: doc.fonts.keys().cloned().collect(),
        font_postscripts: doc
            .fonts
            .iter()
            .filter_map(|(id, font)| {
                font.postscript
                    .as_ref()
                    .filter(|ps| !ps.is_empty())
                    .map(|ps| (id.clone(), ps.clone()))
            })
            .collect(),
        opentype_receipt_bytes: text_features::DOCUMENT_LIMIT,
        color_space: if document.get("colorSpace").and_then(Value::as_i64) == Some(2) {
            ColorSpace::DisplayP3
        } else {
            ColorSpace::Srgb
        },
        files: &files,
        shared_paint_sources,
        shared_text_fonts,
        futureox_archive: meta.get("app").and_then(Value::as_str)
            == Some("com.futureox.design-kernel"),
        native_archive: matches!(
            meta.get("app").and_then(Value::as_str),
            Some("com.bohemiancoding.sketch3" | "com.bohemiancoding.sketchtool")
        ),
        ghent_symbols: meta
            .get("version")
            .and_then(Value::as_u64)
            .is_some_and(|version| version >= 197),
        legacy_transparent_artboards: crate::sketch::uses_legacy_transparent_artboards(meta),
        nodes: BTreeMap::new(),
        ruler_data: Map::new(),
        identities: SketchIdentities::default(),
        uuids: BTreeMap::new(),
        flows: Vec::new(),
        visibility: Vec::new(),
        has_user_prototype: std::collections::HashSet::new(),
        flow_homes: Vec::new(),
    };
    // Native page order is authored data. Resolve archive identities directly;
    // originalId only renames the resulting kernel identity, never its file.
    let mut ordered = Vec::new();
    if let Some(refs) = page_references
        .or_else(|| document.get("pages"))
        .and_then(Value::as_array)
    {
        for reference in refs {
            let reference = reference
                .get("_ref")
                .and_then(Value::as_str)
                .ok_or_else(|| Error::MalformedJson("page reference requires _ref".into()))?;
            let file_id = reference
                .trim_start_matches("pages/")
                .trim_end_matches(".json");
            let page = page_index
                .get(file_id)
                .ok_or_else(|| Error::MissingPart(format!("pages/{file_id}.json")))?;
            ordered.push((file_id, page));
        }
    }
    if ordered.is_empty() {
        ordered.extend(page_index.iter().map(|(id, page)| (id.as_str(), page)));
    }

    importer.identities = SketchIdentities::new(&ordered)?;
    let ordered: Vec<_> = ordered
        .into_iter()
        .map(|(file_id, page)| {
            let kernel_id = importer
                .identities
                .resolve(page, Some(file_id))
                .unwrap_or(file_id);
            (file_id, page, kernel_id)
        })
        .collect();

    let current_page = document
        .get("currentPageIndex")
        .and_then(Value::as_u64)
        .and_then(|index| usize::try_from(index).ok())
        .and_then(|index| {
            // Native source windows project the page list. Resolve the
            // archive's index before locating that page in the projection.
            let index = if page_references.is_some() {
                let reference = document.get("pages")?.get(index)?.get("_ref")?.as_str()?;
                let file = reference
                    .trim_start_matches("pages/")
                    .trim_end_matches(".json");
                ordered
                    .iter()
                    .position(|(file_id, _, _)| *file_id == file)?
            } else {
                index
            };
            Some((index, ordered.get(index)?.2.to_owned()))
        });

    let mut page_metadata: Map<String, Value> = Map::new();
    for (file_id, page_json, kernel_id) in ordered {
        let kernel_id = kernel_id.to_owned();
        let page_name = page_json
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Page")
            .to_owned();
        let mut page_node = crate::facet::sample_node(&kernel_id, "page");
        page_node.name = page_name.clone();
        let mut children = Vec::new();
        if let Some(layers) = page_json.get("layers").and_then(Value::as_array) {
            for layer in layers {
                children.push(importer.layer(layer, false, false));
            }
        }
        page_node.children = children.clone();
        let guides = crate::sketch::rulers::import(
            &mut page_node,
            file_id,
            page_json,
            &mut importer.ruler_data,
        );
        let mut fields = sketch_page_metadata(page_json);
        let mut background = "#ffffff".to_owned();
        if let Some((enabled, color)) = sketch_page_color(&page_json["style"], importer.color_space)
        {
            if enabled {
                background.clone_from(&color);
            }
            fields.insert(
                "canvasColor".into(),
                json!({"enabled":enabled, "color":color}),
            );
        }
        if !fields.is_empty() {
            page_metadata.insert(kernel_id.clone(), Value::Object(fields));
        }
        importer.nodes.insert(kernel_id.clone(), page_node);
        doc.pages.push(Page {
            guides,
            id: kernel_id,
            name: page_name,
            children,
            background,
        });
    }
    // P0-4: color space (document.json colorSpace: 0 unmanaged, 1 sRGB, 2 P3).
    // Sketch composites in the encoded document space. Treating colorSpace 1 as
    // linear management blends a 50% dark fill on white to about
    // RGB(190,190,189) instead of Sketch's encoded RGB(150,150,148). Only an
    // archive this editor marked `linearSrgbComposite` restores linear sRGB.
    let mut sketch_encoded_srgb = false;
    match document.get("colorSpace").and_then(Value::as_i64) {
        Some(1) => {
            let linear = document
                .pointer("/userInfo/com.futureox.design-kernel/linearSrgbComposite")
                .and_then(Value::as_bool)
                == Some(true);
            if linear {
                doc.color_management = Some(crate::color::ColorSettings::default());
            } else {
                sketch_encoded_srgb = true;
            }
        }
        Some(2) => {
            let linear = document
                .pointer("/userInfo/com.futureox.design-kernel/linearDisplayP3Composite")
                .and_then(Value::as_bool)
                == Some(true);
            doc.color_management = Some(crate::color::ColorSettings {
                document_space: crate::color::ColorSpace::DisplayP3,
                compositing_space: (!linear).then_some(crate::color::ColorSpace::DisplayP3),
                ..Default::default()
            });
        }
        _ => {}
    }
    // P1-6: shared style containers → design system styles
    let mut styles = BTreeMap::new();
    let mut style_fidelity: BTreeMap<String, Value> = BTreeMap::new();
    let mut style_aliases: Map<String, Value> = Map::new();
    for (kind, object, foreign, remote_id) in style_inputs {
        let Some(style_id) = object.get("do_objectID").and_then(Value::as_str) else {
            continue;
        };
        let name = object
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let style_id = document
            .pointer("/userInfo/com.futureox.design-kernel/sharedStyleIds")
            .and_then(|ids| ids.get(style_id))
            .and_then(Value::as_str)
            .unwrap_or(style_id);
        let style_object = object
            .get("value")
            .or_else(|| object.get("style"))
            .cloned()
            .unwrap_or(Value::Null);
        // Full Sketch layer styles carry borders/shadows next to their
        // fills (22 号字典 §6); they survive as paint-style parts.
        let mut strokes = Vec::new();
        let mut effects = Vec::new();
        let mut style_lossy: Vec<String> = Vec::new();
        if kind == "paint" && !style_object.is_null() {
            strokes = importer.strokes(&style_object, [1., 1.], &mut style_lossy);
            effects = restored_effect_model(object, &style_object)
                .unwrap_or_else(|| importer.effects(&style_object, true, None, false));
            for blur in sketch_blurs(&style_object)
                .into_iter()
                .filter(|blur| sketch_blur_enabled(blur))
            {
                if let Some(note) = sketch_progressive_note(blur, None) {
                    style_lossy.push(note.into());
                }
            }
        }
        let value = match kind {
                // paint styles archive their fills; convert them to kernel paints
                "paint" => style_object
                    .get("fills")
                    .and_then(Value::as_array)
                    .map(|fills| {
                        Value::Array(
                            fills
                                .iter()
                                .filter_map(|f| importer.paint_part(f, 1., "normal", [1., 1.], false))
                                .filter_map(|p| serde_json::to_value(p).ok())
                                .collect(),
                        )
                    })
                    .unwrap_or(Value::Null),
                // text styles keep their paragraph basics
                _ => style_object.get("textStyle").unwrap_or(&style_object)
                    .get("encodedAttributes")
                    .map(|attrs| {
                        let para = attrs
                            .get("textStyleBasicParagraphStyle")
                            .or_else(|| attrs.get("paragraphStyle"))
                            .cloned()
                            .unwrap_or(Value::Null);
                        let font_size = attrs.pointer("/MSAttributedStringFontAttribute/attributes/size")
                            .and_then(Value::as_f64).filter(|size| (1. ..=4096.).contains(size));
                        let font_id_str = attrs
                            .pointer("/MSAttributedStringFontAttribute/attributes/name")
                            .and_then(Value::as_str)
                            .unwrap_or("default");
                        // Sketch weight coordinates are explicit; a fixed PostScript face
                        // name (e.g. HelveticaNeue-Bold) never implies a variable wght axis,
                        // matching text layer import and avoiding spurious wght variations.
                        let explicit_weight = attrs
                            .pointer("/MSAttributedStringFontAttribute/attributes/variation/2003265652")
                            .and_then(Value::as_f64)
                            .filter(|w| w.is_finite())
                            .map(|w| w.clamp(1., 1000.));
                        let mut style = json!({
                            "fontId": font_id_str,
                            "weight": explicit_weight.unwrap_or(400.),
                            "letterSpacing": attrs.get("kerning").and_then(Value::as_f64).unwrap_or(0.),
                            "paragraphSpacing": para.get("paragraphSpacing").and_then(Value::as_f64).unwrap_or(0.),
                            "paragraphIndent": para.get("firstLineHeadIndent").and_then(Value::as_f64).unwrap_or(0.),
                            "align": alignment_from_code(
                                para.get("alignment").and_then(Value::as_i64).unwrap_or(0)),
                            "wrap": false
                        });
                        if let Some(size) = font_size {
                            style["fontSize"] = json!(size);
                        }
                        let line_px = para.get("minimumLineHeight").or_else(|| para.get("maximumLineHeight"))
                            .and_then(Value::as_f64).filter(|n| (0.1 ..=40960.).contains(n));
                        if let Some(px) = line_px {
                            style["lineHeightPixels"] = json!(px);
                            style["lineHeight"] = json!((px / font_size.unwrap_or(16.)).clamp(0.1, 10.));
                        } else {
                            style["lineHeight"] = json!(1.35);
                            style["lineHeightAuto"] = json!(true);
                        }
                        if let Some(axes) = sketch_font_axes(
                            attrs.pointer("/MSAttributedStringFontAttribute/attributes/variation"), &mut style_lossy)
                        {
                            style["variations"] = json!(axes);
                        }
                        if let Some(ink) = attrs.get("MSAttributedStringColorAttribute") {
                            style["color"] = json!(gradient_stop_color(ink, importer.color_space));
                        }
                        style
                    })
                    .unwrap_or(Value::Null),
            };
        if value.is_null() {
            continue;
        }
        // P0-4 container side: adaptable color / swatchID slots inside
        // the shared style definition, plus its updatableColors marker,
        // keyed by style id so export can splice them back.
        let mut fidelity: Vec<(String, String)> = Vec::new();
        adaptable_collect_style(&style_object, &mut fidelity);
        if let Some(updatable) = style_object.get("updatableColors") {
            fidelity.push((
                "updatableColors".into(),
                serde_json::to_string(updatable).unwrap_or_default(),
            ));
        }
        if !style_lossy.is_empty() {
            // Shared styles have no node bindings; marker degradations
            // ride the fidelity map so export round-trips stay honest.
            fidelity.push((
                "importLossy".into(),
                serde_json::to_string(&style_lossy).unwrap_or_default(),
            ));
        }
        let mut colors = Map::new();
        let mut swatches = Map::new();
        let mut entry = Map::new();
        if let Some(description) = object["userDescription"].as_str() {
            entry.insert("userDescription".into(), json!(description));
        }
        if let Some(fade) = sketch_fade(&style_object) {
            entry.insert(SKETCH_FADE.into(), fade);
        }
        for (key, raw) in fidelity {
            if key == "updatableColors" || key == "importLossy" {
                entry.insert(key, serde_json::from_str(&raw).unwrap_or(Value::Null));
            } else if let Some(slot) = key.strip_prefix("sketchAdaptableColor.") {
                colors.insert(
                    slot.into(),
                    serde_json::from_str(&raw).unwrap_or(Value::Null),
                );
            } else if let Some(slot) = key.strip_prefix("sketchSwatchID.") {
                swatches.insert(slot.into(), Value::String(raw));
            }
        }
        if !colors.is_empty() {
            entry.insert("colors".into(), Value::Object(colors));
        }
        if !swatches.is_empty() {
            entry.insert("swatchID".into(), Value::Object(swatches));
        }
        // Every shared style keeps the admitted paint/text model, including
        // styles with no adaptable-color payload. Export uses it to notice
        // an edit without rewriting an unchanged foreign definition.
        let sketch_corners = if kind == "paint" {
            shared_corners::read(&style_object, &mut entry)
        } else {
            None
        };
        entry.insert(
            "model".into(),
            json!({"value":value,"strokes":strokes,"effects":effects}),
        );
        style_fidelity.insert(style_id.to_string(), Value::Object(entry));
        let admitted = crate::design_system::SharedStyle {
            sketch_corners,
            name,
            kind: kind.into(),
            value,
            strokes,
            effects,
        };
        if let Some(existing) = styles.get(style_id) {
            if existing != &admitted {
                return Err(Error::MalformedJson(format!(
                    "duplicate shared style ID {style_id}"
                )));
            }
        } else {
            styles.insert(style_id.to_string(), admitted);
        }
        if foreign && let Some(remote) = remote_id.filter(|id| !id.is_empty()) {
            let alias = remote.to_ascii_uppercase();
            if let Some(previous) = style_aliases.get(&alias)
                && previous != &json!(style_id)
            {
                return Err(Error::MalformedJson(format!(
                    "duplicate shared style alias {remote}"
                )));
            }
            style_aliases.insert(alias, json!(style_id));
        }
    }
    // P1-13: document-level containers without a kernel-native home
    // (design_system has no swatch concept) ride the raw container store;
    // the shared-style fidelity map joins them under a fixed key.
    let mut sketch_containers: BTreeMap<String, Value> = BTreeMap::new();
    if sketch_encoded_srgb {
        sketch_containers.insert("sketchDocumentColorSpace".into(), json!(1));
    }
    if let Some(ids) = document.pointer("/userInfo/com.futureox.design-kernel/sharedStyleIds") {
        sketch_containers.insert("sharedStyleIds".into(), ids.clone());
    }
    if !style_aliases.is_empty() {
        sketch_containers.insert("sketchStyleAliases".into(), Value::Object(style_aliases));
    }
    for key in [
        "assets",
        "sharedSwatches",
        "foreignLayerStyles",
        "foreignTextStyles",
        "foreignSwatches",
        "foreignStyles",
        "libraries",
        "perDocumentLibraries",
        "sketchCheckedLibraries",
    ] {
        if let Some(value) = document.get(key).filter(|v| !v.is_null()) {
            // Every document.json carries a default (empty) assets
            // collection; keep it only when it actually holds content so
            // ordinary round-trips do not grow a redundant container.
            let meaningful = key != "assets"
                || value.as_object().is_some_and(|map| {
                    map.values().any(|v| {
                        v.as_array().is_some_and(|a| !a.is_empty())
                            || v.as_object().is_some_and(|o| !o.is_empty())
                    })
                });
            if meaningful {
                sketch_containers.insert(key.to_string(), value.clone());
            }
        }
    }
    retain_sketch_asset_images(document, files, &mut sketch_containers)?;
    if !style_fidelity.is_empty() {
        sketch_containers.insert(
            "sharedStyleFidelity".into(),
            serde_json::to_value(&style_fidelity).unwrap_or(Value::Null),
        );
    }
    // P1-13: foreign symbols — the embedded symbolMaster copy becomes a
    // local master node (instances reference its symbolID as usual).
    foreign_symbol_import(&mut importer, &document, &mut sketch_containers, false);
    foreign_symbol_import(&mut importer, &document, &mut sketch_containers, true);
    if !importer.ruler_data.is_empty() {
        sketch_containers.insert("rulerData".into(), Value::Object(importer.ruler_data));
    }
    if !page_metadata.is_empty() {
        sketch_containers.insert("sketchPageMetadata".into(), Value::Object(page_metadata));
    }
    retain_sketch_document_fields(document, current_page, &mut sketch_containers);
    retain_sketch_user_json(files, &mut sketch_containers);
    // Embedded library definitions need an owned graph root before editable
    // admission. They remain native foreign resources when exported.
    let owned: std::collections::BTreeSet<&str> = doc
        .pages
        .iter()
        .flat_map(|p| p.children.iter().map(String::as_str))
        .chain(
            importer
                .nodes
                .values()
                .flat_map(|n| n.children.iter().map(String::as_str)),
        )
        .collect();
    let foreign_roots: Vec<String> = importer
        .nodes
        .values()
        .filter(|n| {
            n.bindings.contains_key("sketchForeignLibraryID") && !owned.contains(n.id.as_str())
        })
        .map(|n| n.id.clone())
        .collect();
    if !foreign_roots.is_empty() {
        let mut id = sketch_id(&format!("{}-foreign-symbols", doc.id));
        let mut suffix = 0usize;
        while doc.pages.iter().any(|p| p.id.eq_ignore_ascii_case(&id))
            || importer.nodes.contains_key(&id)
        {
            suffix += 1;
            id = sketch_id(&format!("{}-foreign-symbols-{suffix}", doc.id));
        }
        sketch_containers.insert(
            foreign_sets::AUXILIARY_PAGES.into(),
            json!({&id:"Library Symbols"}),
        );
        doc.pages.push(Page {
            id,
            name: "Library Symbols".into(),
            children: foreign_roots,
            background: "#ffffff".into(),
            guides: vec![],
        });
    }

    if let Some(font_metadata) = doc.design_system.take() {
        sketch_containers.extend(font_metadata.sketch_containers);
    }
    if !styles.is_empty() || !sketch_containers.is_empty() {
        doc.design_system = Some(crate::design_system::DesignSystem {
            styles,
            sketch_containers,
            ..Default::default()
        });
    }
    // Prototype flows → interactions (21 号 P2-11). Destinations address the
    // archived do_objectID; the uuid map built during layer import restores
    // the kernel id. Unmappable fields are reported on the node, not dropped.
    doc.nodes = importer.nodes.into();
    crate::interop_resources::remap_fonts(&font_aliases, &mut doc)?;
    let mut text_layouts = Map::new();
    for node in doc.nodes.values_mut() {
        if let Some(frame) = node.bindings.remove("sketchSourceTextFrameRaw") {
            text_layouts.insert(node.id.clone(), json!({
                "frame":serde_json::from_str::<Value>(&frame).map_err(|e| Error::MalformedJson(e.to_string()))?,
                "signature":text_layout_signature(node), "width":node.width,
                "height":node.height,"transform":node.transform
            }));
        }
    }
    if !text_layouts.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert("textSourceLayouts".into(), Value::Object(text_layouts));
    }
    let mut interactions: BTreeMap<String, Vec<crate::prototype::Interaction>> = BTreeMap::new();
    let overlay_frames: std::collections::BTreeSet<_> = doc
        .nodes
        .values()
        .filter(|node| node.bindings.contains_key("sketchOverlay"))
        .map(|node| node.id.clone())
        .collect();
    for (node_id, payload) in &importer.flows {
        let Some(node) = doc.nodes.get_mut(node_id) else {
            continue;
        };
        if importer.has_user_prototype.contains(node_id) {
            // userInfo payload is authoritative; the native flow dict that
            // rode alongside it is the subset we exported, so skip it.
            match serde_json::from_value::<Vec<crate::prototype::Interaction>>(payload.clone()) {
                Ok(events) => {
                    interactions.insert(node_id.clone(), events);
                }
                Err(_) => {
                    node.bindings.insert(
                        "sketchFlowUntranslated".into(),
                        "prototypeInteractions-payload-unreadable".into(),
                    );
                }
            }
            continue;
        }
        let mut notes: Vec<String> = Vec::new();
        let back = payload.get("destinationArtboardID").and_then(Value::as_str) == Some("back");
        let automatic =
            payload.get("destinationArtboardID").and_then(Value::as_str) == Some("automatic");
        let destination = payload
            .get("destinationArtboardID")
            .and_then(Value::as_str)
            .map(str::to_ascii_uppercase)
            .and_then(|uuid| importer.uuids.get(&uuid).cloned());
        if !back
            && !automatic
            && destination.is_none()
            && payload
                .get("destinationArtboardID")
                .and_then(Value::as_str)
                .is_some()
        {
            notes.push("flow-destination-unresolved".into());
        }
        if let Some(action_type) = payload.get("actionType").and_then(Value::as_i64)
            && action_type != 2
        {
            notes.push(format!("flow-actionType={action_type}"));
        }
        if payload
            .get("overlayRelativePosition")
            .is_some_and(|v| !v.is_null() && v != false)
        {
            notes.push("flow-overlayRelativePosition-unmapped".into());
        }
        let settings = &payload["overlaySettings"];
        let has_placement = sketch_overlay_placement(settings);
        // In modern Sketch a flow overrides the destination's position.
        // Preserve the old explicit overlay action for legacy destinations.
        let overlay = !settings.is_null()
            && !automatic
            && !destination
                .as_ref()
                .is_some_and(|id| overlay_frames.contains(id));
        if !settings.is_null() && !has_placement {
            notes.push("flow-overlaySettings-position-unmapped".into());
        }
        let modern_duration = payload.get("duration").and_then(Value::as_f64);
        let duration_ms = modern_duration
            .or_else(|| {
                payload
                    .get("transition")
                    .and_then(|t| t.get("duration"))
                    .and_then(Value::as_f64)
            })
            .map(|seconds| (seconds * 1000.).round().clamp(0., 10000.) as u32)
            .unwrap_or(0);
        // Older links store duration inside MSTransition. Their explicit
        // animation still takes precedence over reversing the incoming link.
        let animation = payload.get("animationType").and_then(Value::as_i64);
        let transition_style = if back && animation.is_none() && modern_duration.is_none() {
            None
        } else if !overlay {
            match animation.unwrap_or(-1) {
                -1 => Some("none".into()),
                0 => Some("slide-right".into()),
                1 => Some("slide-left".into()),
                2 => Some("slide-bottom".into()),
                3 => Some("slide-top".into()),
                4 => Some("dissolve".into()),
                5 => None,
                other => {
                    notes.push(format!("flow-animationType={other}"));
                    None
                }
            }
        } else {
            if payload
                .get("animationType")
                .and_then(Value::as_i64)
                .is_some_and(|v| v != -1)
            {
                notes.push("flow-overlay-animation-unmapped".into());
            }
            None
        };
        let duration_ms = if modern_duration.is_none()
            && duration_ms == 0
            && transition_style
                .as_deref()
                .is_some_and(|style| style != "none")
        {
            300
        } else {
            duration_ms
        };
        let trigger = match payload.get("interactionTrigger").and_then(Value::as_i64) {
            None | Some(1) => "click",
            Some(2) => "hover",
            Some(4) => "mouse-down",
            Some(code) => {
                notes.push(format!("flow-interactionTrigger={code}"));
                "click"
            }
        };
        let easing_curve = match payload.get("animationTiming").and_then(Value::as_i64) {
            None => None,
            Some(0) => Some("linear".into()),
            Some(1) => Some("ease-in".into()),
            Some(2) => Some("ease-out".into()),
            Some(3) => Some("ease-in-out".into()),
            Some(4) => Some("cubic-bezier(0.36, 0, 0.66, -0.56)".into()),
            Some(5) => Some("cubic-bezier(0.34, 1.56, 0.64, 1)".into()),
            Some(6) => Some("cubic-bezier(0.68, -0.6, 0.32, 1.6)".into()),
            Some(code) => {
                notes.push(format!("flow-animationTiming={code}"));
                None
            }
        };
        if destination.is_some() || back || automatic {
            node.bindings
                .insert("sketchFlowModeled".into(), "true".into());
            interactions
                .entry(node_id.clone())
                .or_default()
                .push(crate::prototype::Interaction {
                    trigger: trigger.into(),
                    actions: vec![crate::prototype::Action {
                        kind: if back {
                            "back"
                        } else if overlay {
                            "overlay"
                        } else {
                            "navigate"
                        }
                        .into(),
                        target: if automatic {
                            Some(node_id.clone())
                        } else {
                            destination
                        },
                        transition_style,
                        transition_preserve_scroll: payload
                            .get("maintainScrollPosition")
                            .and_then(Value::as_bool),
                        value: automatic.then(|| json!("sketch-auto-link-right")),
                        duration_ms,
                        easing_curve,
                        overlay_position: None,
                        ..Default::default()
                    }],
                    delay_ms: 0,
                    condition: None,
                    key: None,
                    end_actions: None,
                });
        }
        if !notes.is_empty()
            && let Some(node) = doc.nodes.get_mut(node_id)
        {
            node.bindings.insert(
                "sketchFlowUntranslated".into(),
                serde_json::to_string(&notes).unwrap_or_default(),
            );
        }
    }
    for (id, mode, mask) in &importer.visibility {
        if !doc.nodes.contains_key(id) {
            continue;
        }
        let value = match mode {
            1 => "show",
            2 => "hide",
            _ => "toggle",
        };
        for (bit, trigger) in [(1, "click"), (2, "while-hovering"), (4, "while-pressing")] {
            if mask & bit == 0 {
                continue;
            }
            interactions
                .entry(id.clone())
                .or_default()
                .push(crate::prototype::Interaction {
                    trigger: trigger.into(),
                    actions: vec![crate::prototype::Action {
                        kind: "set-visibility".into(),
                        target: Some(id.clone()),
                        value: Some(json!(value)),
                        ..Default::default()
                    }],
                    delay_ms: 0,
                    condition: None,
                    key: None,
                    end_actions: None,
                });
        }
    }
    let mut prototype = start_points::read(&doc, document, &importer.flow_homes);
    if !interactions.is_empty() || prototype.default_start().is_some() {
        prototype.interactions = interactions;
        doc.prototype = Some(prototype);
    }
    // honest serialization version, mirroring the fig importer gates: the
    // newly imported constraints/layouts/components/text styles need 4+,
    // stroke markers 8, slices 10
    let mut version = doc.schema_version.max(1);
    if doc.prototype.as_ref().is_some_and(|p| {
        p.interactions
            .values()
            .flatten()
            .flat_map(|e| &e.actions)
            .any(|a| a.easing_curve.is_some())
    }) {
        version = version.max(12);
    }
    if doc.nodes.values().any(|n| {
        n.effects
            .iter()
            .any(|e| e.glass.is_some() || e.texture.is_some())
    }) {
        version = version.max(5);
    }
    if doc
        .nodes
        .values()
        .any(|n| n.effects.iter().any(|e| e.noise.is_some()))
    {
        version = version.max(13);
    }
    if doc.color_management.is_some() {
        version = version.max(3);
    }
    if doc.design_system.is_some() {
        // design systems (shared styles, swatch/foreign containers) need 4+
        version = version.max(4);
    }
    if doc.nodes.values().any(|n| {
        n.requires_schema4()
            || n.layout.is_some()
            || n.sizing.is_some()
            || n.constraints.is_some()
            || n.component.is_some()
            || n.instance.is_some()
    }) {
        version = version.max(4);
    }
    if let Some(proto) = &doc.prototype {
        version = version.max(crate::fig_prototype::prototype_schema_floor(proto));
    }
    if crate::stroke::has_markers(&doc) || doc.nodes.values().any(|n| !n.export_settings.is_empty())
    {
        version = version.max(8);
    }
    if doc
        .nodes
        .values()
        .any(|n| n.arc.is_some() || n.corner_radius != 0. || n.constrain_proportions)
    {
        version = version.max(7);
    }
    if doc.nodes.values().any(|n| {
        n.kind == "slice"
            || n.export_settings
                .iter()
                .any(|s| !matches!(s.format.as_str(), "png" | "svg"))
    }) {
        version = version.max(10);
    }
    // layout grids and shared-style strokes/effects are schema-12 facets
    if doc.nodes.values().any(|n| {
        n.layout_grid.is_some() || !n.layout_grids.is_empty() || n.prototype_overflow.is_some()
    }) || doc.design_system.as_ref().is_some_and(|s| {
        s.styles
            .values()
            .any(|st| !st.strokes.is_empty() || !st.effects.is_empty())
    }) {
        version = version.max(12);
    }
    // ruler guides (scene.rs validate_guides) and pattern tiling
    // (Paint.tile) gate on schema 11 / 14 respectively
    if doc.pages.iter().any(|p| !p.guides.is_empty())
        || doc.nodes.values().any(|n| !n.guides.is_empty())
    {
        version = version.max(11);
    }
    if doc.nodes.values().any(|n| {
        n.fills.iter().any(|p| p.tile.is_some()) || n.strokes.iter().any(|s| s.paint.tile.is_some())
    }) {
        version = version.max(14);
    }
    if doc.nodes.values().any(|node| {
        node.effects
            .iter()
            .any(|effect| effect.gradient_blur.is_some())
    }) {
        version = version.max(9);
    }
    if doc.nodes.values().any(|n| {
        n.vector_brush.is_some()
            || n.dynamic_stroke.is_some()
            || n.component.as_ref().is_some_and(|c| !c.slots.is_empty())
            || n.instance
                .as_ref()
                .is_some_and(|i| !i.slot_contents.is_empty())
            || n.text_style
                .as_ref()
                .is_some_and(|s| s.text_case != crate::font::TextCase::Original)
            || n.text_runs.iter().any(|r| r.text_case.is_some())
            || n.repeat.is_some()
    }) {
        version = version.max(15);
    }
    if doc.nodes.values().any(|n| {
        n.boolean_operation
            .is_some_and(|op| op.compound_rule().is_some())
            || n.vector_geometry.is_some()
    }) {
        version = version.max(16);
    }
    if doc.requires_schema17() {
        version = version.max(17);
    }
    if doc.requires_schema18() {
        version = version.max(18);
    }
    if doc.requires_schema20() {
        version = version.max(20);
    }
    if doc.requires_schema19() {
        version = version.max(19);
    }
    if doc.requires_schema21() {
        version = version.max(21);
    }
    if doc.requires_schema22() {
        version = version.max(22);
    }
    if doc.nodes.values().any(|n| n.graphic) {
        version = version.max(23);
    }
    if doc.nodes.values().any(|n| n.sketch_layer_style_overridden) {
        version = version.max(26);
    }
    if doc
        .nodes
        .values()
        .any(|n| n.text_runs.iter().any(|run| run.italic))
    {
        version = version.max(27);
    }
    if doc.nodes.values().any(|n| {
        n.network
            .as_ref()
            .is_some_and(|net| net.curve_modes.is_some())
            || n.vector_geometry
                .as_ref()
                .and_then(|g| g.corner_source.as_ref())
                .is_some_and(|s| s.network.curve_modes.is_some())
    }) {
        version = version.max(28);
    }
    if doc.nodes.values().any(|n| {
        n.sizing
            .as_ref()
            .is_some_and(crate::layout::Sizing::has_relative_sizing)
    }) {
        version = version.max(29);
    }
    if doc.nodes.values().any(|n| {
        n.layout
            .as_ref()
            .is_some_and(|layout| layout.borders_affect_layout)
    }) {
        version = version.max(30);
    }
    if doc.nodes.values().any(|n| {
        n.layout
            .as_ref()
            .is_some_and(|layout| layout.stacking_order.is_some())
    }) {
        version = version.max(31);
    }
    if doc.nodes.values().any(|n| n.sketch_template) {
        version = version.max(32);
    }
    if doc.requires_schema33() {
        version = version.max(33);
    }
    if doc.nodes.values().any(|n| n.fixed_to_viewport.is_some()) || doc.requires_schema37() {
        version = version.max(37);
    }
    if doc.requires_schema38()
        || doc.nodes.values().any(|n| {
            n.layout
                .as_deref()
                .is_some_and(|l| l.align_content.is_some() || l.has_grid_tracks())
                || n.sizing
                    .as_ref()
                    .is_some_and(crate::layout::Sizing::has_grid_placement)
        })
        || doc.prototype.as_ref().is_some_and(|p| {
            p.interactions
                .values()
                .flatten()
                .flat_map(|e| &e.actions)
                .any(|a| a.kind == "set-visibility")
        })
    {
        version = version.max(38);
    }
    doc.schema_version = version;
    if library {
        foreign_sets::remember_library_sources(&mut doc, page_index, &importer.identities)?;
    }
    Ok(doc)
}

#[path = "sketch_symbols.rs"]
mod sketch_symbols;
pub use sketch_symbols::{
    MAX_IMPORT_WARNINGS, SketchImportReport, import_sketch_library_report, import_sketch_report,
    import_sketch_report_with_libraries,
};
#[cfg(not(target_arch = "wasm32"))]
pub use sketch_symbols::{
    import_sketch_source_bitmap_window, import_sketch_source_parts,
    import_sketch_source_parts_with_pages, import_sketch_source_window,
};
#[allow(unused_imports)]
use sketch_symbols::*;
#[path = "sketch_export.rs"]
mod sketch_export;
pub use sketch_export::{export_fig, export_sketch, export_sketch_baked};
#[cfg(not(target_arch = "wasm32"))]
pub use sketch_export::{
    SKETCH_COPIED_NODE_BINDINGS, SKETCH_EXPORT_PRESET_BINDINGS, SketchExportPreset,
    SketchImageLinks, bitmap_extent_u32, data_uri_bytes_public, export_sketch_layer_edit,
    export_sketch_layer_edit_with_links, export_sketch_layer_fields,
    export_sketch_layer_fields_with_links, export_sketch_source_layers, sketch_export_presets,
    validate_sketch_new_layer_for_source_save, validate_sketch_new_layer_in_source,
    validate_sketch_new_layer_in_source_with_presets,
};
pub(crate) use sketch_export::text_layout_signature;
#[allow(unused_imports)]
use sketch_export::*;

// ---------------------------------------------------------------------------

/// Default helper location inside a Sketch install (see 17-fig2sketch.md).
#[cfg(target_os = "macos")]
pub const DEFAULT_FIG2SKETCH: &str = "/Applications/Sketch.app/Contents/MacOS/fig2sketch";

/// A caller-visible import route and the full native failure if conversion was needed.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FigImportReport {
    pub document: Document,
    pub backend: &'static str,
    pub warnings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_error: Option<String>,
}

/// Native Kiwi first, then the optional local converter. Use the report entry
/// point when presenting fidelity or fallback details to a user.
pub fn import_fig(bytes: &[u8]) -> Result<Document> {
    Ok(import_fig_report(bytes)?.document)
}

pub fn import_fig_report(bytes: &[u8]) -> Result<FigImportReport> {
    #[cfg(target_arch = "wasm32")]
    {
        let _ = bytes;
        Err(Error::UnsupportedFigPlatform)
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if !is_fig_file(bytes) && !bytes.starts_with(b"fig-kiwi") {
            return Err(Error::NotAZip("canvas.fig marker missing".into()));
        }
        match crate::fig::import_fig_native(bytes) {
            Ok(document) => {
                let mut warnings = Vec::new();
                if let Some(metadata) = document
                    .design_system
                    .as_ref()
                    .and_then(|s| s.sketch_containers.get("nodeMetadata"))
                    .and_then(Value::as_object)
                {
                    for (id, source) in metadata {
                        if let Some(notes) = source
                            .pointer("/bindings/figUntranslated")
                            .and_then(Value::as_str)
                        {
                            warnings.push(format!("FIG {id}: {notes}"));
                        }
                        if source.pointer("/bindings/prototypeFlow").is_some() {
                            warnings.push(format!("FIG {id}: prototype interactions retained as source metadata, not executable"));
                        }
                    }
                }
                if let Some(notes) = document
                    .design_system
                    .as_ref()
                    .and_then(|s| s.sketch_containers.get("figDocument"))
                    .and_then(|v| v.get("notes"))
                    .and_then(Value::as_array)
                {
                    for note in notes.iter().filter_map(Value::as_str) {
                        warnings.push(format!("FIG document: {note}"));
                    }
                }
                Ok(FigImportReport {
                    document,
                    backend: "rust-native-fig",
                    warnings,
                    native_error: None,
                })
            }
            Err(native) => {
                let converted=import_fig_via_converter(bytes).map_err(|converter|Error::Unsupported(format!("FIG native import failed: {native}; fig2sketch fallback failed: {converter}")))?;
                let mut warnings = converted.warnings;
                warnings.insert(0,format!("FIG used fig2sketch compatibility conversion; native import failed: {native}"));
                Ok(FigImportReport {
                    document: converted.document,
                    backend: "fig2sketch",
                    warnings,
                    native_error: Some(native.to_string()),
                })
            }
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn fig2sketch_path() -> Option<std::path::PathBuf> {
    if let Ok(path) = std::env::var("FIG2SKETCH_BIN") {
        return Some(std::path::PathBuf::from(path));
    }
    #[cfg(target_os = "macos")]
    {
        Some(std::path::PathBuf::from(DEFAULT_FIG2SKETCH))
    }
    #[cfg(not(target_os = "macos"))]
    {
        // Windows/Linux hosts ship the converter next to the application binary;
        // a hardcoded Sketch.app path would silently point at a directory that
        // cannot exist on these platforms.
        let name = if cfg!(windows) {
            "fig2sketch.exe"
        } else {
            "fig2sketch"
        };
        let candidate = std::env::current_exe().ok()?.parent()?.join(name);
        candidate.is_file().then_some(candidate)
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn import_fig_via_converter(bytes: &[u8]) -> Result<SketchImportReport> {
    let helper = fig2sketch_path().ok_or_else(|| {
        Error::Fig2Sketch(
            "converter not found; set FIG2SKETCH_BIN to the fig2sketch executable".into(),
        )
    })?;
    import_fig_via_converter_at(bytes, &helper)
}

#[cfg(not(target_arch = "wasm32"))]
fn run_fig2sketch(
    helper: &std::path::Path,
    input: &std::path::Path,
    output: &std::path::Path,
) -> Result<()> {
    let mut command = std::process::Command::new(helper);
    command
        .arg(input)
        .arg(output)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command
        .spawn()
        .map_err(|error| Error::Fig2Sketch(error.to_string()))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| Error::Fig2Sketch("converter stderr is unavailable".into()))?;
    let reader = std::thread::spawn(move || {
        let mut stderr = stderr;
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 512];
        while bytes.len() < 4096 {
            match stderr.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => bytes.extend_from_slice(&chunk[..count]),
                Err(_) => break,
            }
        }
        bytes
    });
    const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);
    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err(Error::Fig2Sketch("converter timed out after 300 s".into()));
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(40)),
            Err(error) => {
                let _ = child.kill();
                let _ = reader.join();
                return Err(Error::Fig2Sketch(format!("converter wait failed: {error}")));
            }
        }
    };
    let stderr = reader.join().unwrap_or_default();
    if !status.success() {
        return Err(Error::Fig2Sketch(format!(
            "exit {:?}: {}",
            status.code(),
            String::from_utf8_lossy(&stderr)
                .chars()
                .take(400)
                .collect::<String>()
        )));
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn import_fig_via_converter_at(
    bytes: &[u8],
    helper: &std::path::Path,
) -> Result<SketchImportReport> {
    if !helper.exists() {
        return Err(Error::Fig2Sketch(format!(
            "converter not found at {} (set FIG2SKETCH_BIN)",
            helper.display()
        )));
    }
    static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let sequence = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| Error::Io(e.to_string()))?
        .as_nanos();
    let dir =
        std::env::temp_dir().join(format!("fxdk-fig-{}-{now}-{sequence}", std::process::id()));
    std::fs::create_dir(&dir).map_err(|e| Error::Io(e.to_string()))?;
    struct OwnedDirectory(std::path::PathBuf);
    impl Drop for OwnedDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = OwnedDirectory(dir.clone());
    let input = dir.join("input.fig");
    let output = dir.join("output.sketch");
    std::fs::write(&input, bytes).map_err(|e| Error::Io(e.to_string()))?;
    run_fig2sketch(helper, &input, &output)?;
    let size = std::fs::metadata(&output)
        .map_err(|e| Error::Fig2Sketch(format!("no output file: {e}")))?
        .len();
    if size > archive_limits().input as u64 {
        return Err(archive_limit("converted FIG input bytes"));
    }
    let sketch_bytes = std::fs::read(&output)
        .map_err(|e| Error::Fig2Sketch(format!("cannot read converter output: {e}")))?;
    import_sketch_report(&sketch_bytes)
}

#[cfg(test)]
#[path = "convert_tests.rs"]
mod tests;

#[cfg(all(test, not(target_arch = "wasm32")))]
#[path = "source_edit_tests.rs"]
mod source_edit_tests;

#[cfg(all(test, not(target_arch = "wasm32")))]
#[path = "rectangle_closed_tests.rs"]
mod rectangle_closed_tests;

#[cfg(test)]
mod native_path_units_tests {
    use super::*;

    fn import_path(app: &str, legacy_pixels: bool, alias: bool) -> Node {
        let width = 98.;
        let height = 52.;
        let point = |x, y| {
            let (x, y) = if legacy_pixels {
                (x * width, y * height)
            } else {
                (x, y)
            };
            format!("{{{x},{y}}}")
        };
        let mut layer = json!({
            "_class": "shapePath", "do_objectID": "wire", "isClosed": false, "isVisible": true,
            "frame": {"x": 20, "y": 40, "width": width, "height": height},
            "points": [
                {"point": point(0., 1.), "hasCurveFrom": true, "curveFrom": point(0.25, 0.75)},
                {"point": point(0.5, 0.), "hasCurveTo": true, "curveTo": point(0.375, 0.25)},
                {"point": point(1., 1.)}
            ],
        });
        if alias {
            layer["userInfo"] =
                json!({"com.futureox.design-kernel": {"originalId": "historical-id"}});
        }
        let pages = BTreeMap::from([("p".to_owned(), json!({"layers": [layer]}))]);
        let raw = import_sketch_parts(
            &BTreeMap::new(),
            &json!({"app": app, "version": 197}),
            &json!({"pages": [{"_ref": "pages/p"}]}),
            &pages,
            None,
            &Default::default(),
            false,
        )
        .unwrap();
        let doc = finish_sketch_report(raw).unwrap().document;
        doc.nodes[if alias { "historical-id" } else { "wire" }].clone()
    }

    #[test]
    fn native_path_anchors_and_handles_scale_even_when_a_historical_id_survives() {
        let native = import_path("com.bohemiancoding.sketch3", false, true);
        let control = import_path("com.bohemiancoding.sketch3", false, false);
        let tool = import_path("com.bohemiancoding.sketchtool", false, true);
        let legacy = import_path("com.futureox.design-kernel", true, true);
        let net = native.network.unwrap();
        assert_eq!(Some(&net), control.network.as_ref());
        assert_eq!(Some(&net), tool.network.as_ref());
        assert_eq!(Some(&net), legacy.network.as_ref());
        assert_eq!(
            net.vertices.iter().map(|v| [v.x, v.y]).collect::<Vec<_>>(),
            [[0., 52.], [49., 0.], [98., 52.]]
        );
        assert_eq!(net.edges.len(), 2);
        assert_eq!(net.edges[0].c1, Some(crate::math::Point::new(24.5, 39.)));
        assert_eq!(net.edges[0].c2, Some(crate::math::Point::new(36.75, 13.)));
    }
}

#[cfg(all(test, unix))]
mod converter_isolation_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    struct Directory(std::path::PathBuf);
    impl Drop for Directory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn directory() -> Directory {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let p = std::env::temp_dir().join(format!(
            "fxdk-converter-test-{}-{nonce}",
            std::process::id()
        ));
        std::fs::create_dir(&p).unwrap();
        Directory(p)
    }
    fn script(dir: &Directory, name: &str, source: &str) -> std::path::PathBuf {
        let p = dir.0.join(name);
        std::fs::write(&p, source).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o700)).unwrap();
        p
    }
    #[test]
    fn concurrent_conversions_have_private_files_and_publish_admitted_documents() {
        let dir = directory();
        let helper = script(&dir, "copy-converter", "#!/bin/sh\ncp \"$1\" \"$2\"\n");
        std::thread::scope(|scope| {
            let jobs=(0..8).map(|i|{
                let helper=&helper;
                scope.spawn(move||{
                    let name=format!("source-{i}");
                    let doc:Document=serde_json::from_value(json!({"schemaVersion":4,"id":"d","name":"source","pages":[{"id":"p","name":name,"children":["n"],"background":"#ffffff"}],"nodes":{"n":{"id":"n","kind":"rectangle","name":name,"width":10,"height":10,"fills":[{"kind":"solid","color":"#ff0000"}]}}})).unwrap();
                    let report=import_fig_via_converter_at(&export_sketch(&doc).unwrap(),helper).unwrap();
                    report.document.validate().unwrap();assert_eq!(report.document.pages[0].name,name);assert_eq!(report.document.nodes["n"].name,name);
                })
            }).collect::<Vec<_>>();
            for job in jobs {
                job.join().unwrap();
            }
        });
    }
    #[test]
    fn failed_converter_retains_exit_and_stderr_without_requiring_an_output_file() {
        let dir = directory();
        let helper = script(
            &dir,
            "failed-converter",
            "#!/bin/sh\nprintf 'intentional converter failure' >&2\nexit 7\n",
        );
        let error = import_fig_via_converter_at(b"fig-kiwi", &helper)
            .err()
            .unwrap()
            .to_string();
        assert!(
            error.contains("7") && error.contains("intentional converter failure"),
            "{error}"
        );
    }
}
