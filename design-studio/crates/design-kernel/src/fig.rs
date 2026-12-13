//! Native Figma `.fig` import — a Rust reader for the `.fig` container,
//! following the semantics of the public `fig2sketch`/`figformat` reader
//! stack.
//!
//! Pipeline: `.fig` zip → `canvas.fig` (self-describing Kiwi binary:
//! "fig-kiwi" magic + versioned schema + zlib/zstd payload) → `NODE_CHANGES`
//! message → parent/child tree assembly → kernel [`Document`].
//!
//! The format crate owns the Kiwi schema, compression and message codecs.
mod components;
mod document;
mod export;
pub(crate) mod face;
mod properties;
mod singular;
mod spatial;
mod text_indices;
pub(crate) mod weight;
#[cfg(target_arch = "wasm32")]
pub(crate) use export::export_fig_owned;
pub use export::{export_fig, export_fig_page};
#[cfg(target_arch = "wasm32")]
pub(crate) use singular::{SingularRequest, singular_container_decision};
pub use spatial::fig_spatial_from_json;

use crate::math::Transform;
use crate::scene::{Document, Effect, Node, Page, Paint, Stroke};
use crate::stroke::Marker;
use serde_json::Value;
use std::collections::BTreeMap;

pub use futureox_design_formats::fig::{
    Error, FieldDef, TypeDef, decode_canvas, encode_canvas_message, rewrite_canvas,
};

/// Full `.fig` rewrite: decode, re-encode the canvas message against the
/// file's own schema, and rebuild the bundle with every other entry verbatim.
/// This closes a byte-level FIG round trip through this codec without a
/// document-model mapping; `import_fig_native` on the output must reproduce
/// the same document.
pub fn rewrite_fig(bytes: &[u8]) -> Result<Vec<u8>, Error> {
    if bytes.starts_with(b"fig-kiwi") {
        return rewrite_canvas(bytes, &decode_canvas(bytes)?);
    }
    let files = crate::interop::read_zip_public(bytes).map_err(|e| Error::Io(e.to_string()))?;
    let canvas = files
        .get("canvas.fig")
        .ok_or_else(|| Error::NotAFig("canvas.fig missing".into()))?;
    let rewritten = rewrite_canvas(canvas, &decode_canvas(canvas)?)?;
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, data) in &files {
        let payload = if name == "canvas.fig" {
            &rewritten
        } else {
            data
        };
        zip.start_file(name.as_str(), zip::write::SimpleFileOptions::default())
            .map_err(|e| Error::Io(e.to_string()))?;
        std::io::Write::write_all(&mut zip, payload).map_err(|e| Error::Io(e.to_string()))?;
    }
    Ok(zip
        .finish()
        .map_err(|e| Error::Io(e.to_string()))?
        .into_inner())
}

// ---------------------------------------------------------------------------
// .fig container
// ---------------------------------------------------------------------------

/// Read a `.fig` bundle: returns the decoded canvas tree and the raw image
/// blobs (zip `images/` entries + kiwi `blobs` payload), keyed by sha1 name.
#[allow(clippy::type_complexity)]
pub fn read_fig(bytes: &[u8]) -> Result<(Value, BTreeMap<String, Vec<u8>>, Vec<Vec<u8>>), Error> {
    let (tree, images, blobs, _) = parse_fig_archive(bytes)?;
    Ok((tree, images, blobs))
}

type FigArchive = (
    Value,
    BTreeMap<String, Vec<u8>>,
    Vec<Vec<u8>>,
    Option<String>,
);
fn take_archive_images(files: BTreeMap<String, Vec<u8>>) -> BTreeMap<String, Vec<u8>> {
    files
        .into_iter()
        .filter_map(|(name, data)| name.strip_prefix("images/").map(|id| (id.to_owned(), data)))
        .collect()
}

fn parse_fig_archive(bytes: &[u8]) -> Result<FigArchive, Error> {
    let (tree, images, name) = if bytes.starts_with(b"fig-kiwi") {
        (decode_canvas(bytes)?, BTreeMap::new(), None)
    } else {
        let files = crate::interop::read_zip_public(bytes).map_err(|e| Error::Io(e.to_string()))?;
        let name = files
            .get("meta.json")
            .filter(|bytes| bytes.len() <= 64 * 1024)
            .and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok())
            .and_then(|meta| {
                meta["file_name"]
                    .as_str()
                    .filter(|name| !name.trim().is_empty() && name.encode_utf16().count() <= 200)
                    .map(str::to_owned)
            });
        let canvas = files
            .get("canvas.fig")
            .ok_or(Error::NotAFig("canvas.fig missing".into()))?;
        (decode_canvas(canvas)?, take_archive_images(files), name)
    };
    // kiwi blobs: {bytes: [u8]} entries carrying vector networks etc.
    let mut kiwi_blobs = Vec::new();
    if let Some(blobs) = tree.get("blobs").and_then(Value::as_array) {
        for blob in blobs {
            if let Some(arr) = blob.get("bytes").and_then(Value::as_array) {
                kiwi_blobs.push(
                    arr.iter()
                        .filter_map(|v| v.as_u64().map(|b| b as u8))
                        .collect(),
                );
            }
        }
    }
    Ok((tree, images, kiwi_blobs, name))
}

// ---------------------------------------------------------------------------
// nodeChanges → Document
// ---------------------------------------------------------------------------
//
// Field names and enum members below come from the schema embedded in each
// canvas.fig (fig-kiwi v48/v106). Semantic reference:
// frontend/design-client/src/import-fig.ts.

use crate::layout::{
    Align, Anchor, Constraints, Flow, GridTrack, Layout, SizeMode, Sizing, StackingOrder,
};

use futureox_design_formats::fig::{f64_of, f64_value};

/// REST calls this `blurType`; kiwi calls it `blurOpType` and numbers
/// NORMAL=0, PROGRESSIVE=1. Both arrive as the embedded schema's names.
fn fig_progressive_flag(effect: &Value) -> Result<bool, &'static str> {
    let marker = |key: &str, allow_int: bool| -> Option<Result<bool, ()>> {
        let value = effect.get(key)?;
        Some(match value {
            Value::String(text) if text == "PROGRESSIVE" => Ok(true),
            Value::String(text) if text == "NORMAL" => Ok(false),
            Value::Number(number) if allow_int && number.as_i64() == Some(1) => Ok(true),
            Value::Number(number) if allow_int && number.as_i64() == Some(0) => Ok(false),
            _ => Err(()),
        })
    };
    match (marker("blurType", false), marker("blurOpType", true)) {
        (None, None) => Ok(false),
        (Some(Err(())), _) | (_, Some(Err(()))) => {
            Err("progressive-background-blur-marker-unknown")
        }
        (Some(Ok(left)), Some(Ok(right))) if left != right => {
            Err("progressive-background-blur-marker-conflict")
        }
        (Some(Ok(value)), _) | (_, Some(Ok(value))) => Ok(value),
    }
}

fn fig_offset(effect: &Value, key: &str, size: [f64; 2]) -> Option<[f64; 2]> {
    let point = effect.get(key)?;
    let x = point.get("x")?.as_f64()?;
    let y = point.get("y")?.as_f64()?;
    (x.is_finite() && y.is_finite()).then_some([x * size[0], y * size[1]])
}

enum FigProgressive {
    NotProgressive,
    Uniform(f64),
    Ramp(crate::scene::GradientBlurParameters),
}

/// Official background progressive blur: `radius` is the end radius,
/// `startRadius` the start radius, and offsets are normalized object space.
/// Differing radii that fit the strength field become that field with base
/// radius 1. Equal radii stay uniform. Nothing here is a framebuffer oracle.
fn fig_background_progressive(
    effect: &Value,
    size: Option<[f64; 2]>,
) -> Result<FigProgressive, &'static str> {
    if !fig_progressive_flag(effect)? {
        return Ok(FigProgressive::NotProgressive);
    }
    let finite = |key: &str| {
        effect
            .get(key)
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && *value >= 0.)
    };
    let end_radius = finite("radius").ok_or("progressive-background-blur-radius-outside-model")?;
    let start_radius =
        finite("startRadius").ok_or("progressive-background-blur-start-radius-missing")?;
    let (start, end) = if start_radius == end_radius {
        ([0., 0.], [1., 0.])
    } else {
        let Some(size) = size else {
            return Err("progressive-background-blur-needs-layer-bounds");
        };
        (
            fig_offset(effect, "startOffset", size)
                .ok_or("progressive-background-blur-endpoints-missing")?,
            fig_offset(effect, "endOffset", size)
                .ok_or("progressive-background-blur-endpoints-missing")?,
        )
    };
    match crate::gradient_blur::admit_two_end_progressive(start, end, start_radius, end_radius) {
        Ok(crate::gradient_blur::TwoEndAdmission::Uniform(radius)) => {
            Ok(FigProgressive::Uniform(radius))
        }
        Ok(crate::gradient_blur::TwoEndAdmission::Ramp(params)) => Ok(FigProgressive::Ramp(params)),
        Err(crate::gradient_blur::TwoEndReject::Endpoints) => {
            Err("progressive-background-blur-endpoints-missing")
        }
        Err(crate::gradient_blur::TwoEndReject::OutsideModel) => {
            Err("progressive-background-blur-radius-outside-model")
        }
    }
}

/// Editor FIG import calls this through WASM. A missing layer box cannot place
/// normalized ends, so differing radii stay on the uniform radius and name why.
pub(crate) fn progressive_background_import(
    effect: &Value,
    size: Option<[f64; 2]>,
    kind: &str,
) -> Value {
    let mut out = serde_json::Map::new();
    let note = |out: &mut serde_json::Map<String, Value>, message: &str| {
        out.insert("note".into(), Value::String(message.into()));
    };
    if kind == "background-blur" {
        match fig_background_progressive(effect, size) {
            Ok(FigProgressive::NotProgressive) => {}
            Ok(FigProgressive::Uniform(radius)) => {
                out.insert("radius".into(), Value::from(radius));
                note(
                    &mut out,
                    "progressive-background-blur-equal-radii-kept-uniform",
                );
            }
            Ok(FigProgressive::Ramp(params)) => {
                out.insert("radius".into(), Value::from(1.));
                out.insert(
                    "gradientBlur".into(),
                    serde_json::to_value(params).expect("gradient parameters serialize"),
                );
            }
            Err(message) => note(&mut out, message),
        }
    } else if kind == "blur" {
        match fig_progressive_flag(effect) {
            Ok(true) => note(&mut out, "progressive-layer-blur-outside-background-scope"),
            Err(message) => note(&mut out, message),
            Ok(false) => {}
        }
    }
    Value::Object(out)
}

/// A zero or non-finite FIG normalized axis is a hairline, not a scale.
fn positive_axis_scale(extent: f64, source: f64) -> f64 {
    let value = extent / source;
    if value.is_finite() && value > 0. {
        value
    } else {
        1.
    }
}

fn finite_number(value: &Value) -> Option<f64> {
    value.as_f64().filter(|number| number.is_finite())
}

/// A present tile scalar must be a finite number. Absence uses `default`.
fn tile_scalar(paint: &Value, key: &str, default: f64) -> Result<f64, Error> {
    match paint.get(key) {
        None => Ok(default),
        Some(value) => finite_number(value).ok_or_else(|| {
            Error::Unsupported(format!(
                "FIG image tile {key} is not a finite number; the source file was not modified"
            ))
        }),
    }
}

/// `spacing` is one gap on both axes. `patternSpacing` wins when present;
/// a missing vector component is zero, not the scalar gap.
fn tile_gap(paint: &Value) -> Result<(f64, f64), Error> {
    if let Some(spacing) = paint.get("patternSpacing") {
        let axes = spacing.as_object().ok_or_else(|| {
            Error::Unsupported(
                "FIG image tile patternSpacing is not a vector; the source file was not modified"
                    .into(),
            )
        })?;
        let axis = |key: &str| {
            match axes.get(key) {
            None => Ok(0.),
            Some(value) => finite_number(value).ok_or_else(|| {
                Error::Unsupported(format!(
                    "FIG image tile patternSpacing.{key} is not a finite number; the source file was not modified"
                ))
            }),
        }
        };
        return Ok((axis("x")?, axis("y")?));
    }
    match paint.get("spacing") {
        None => Ok((0., 0.)),
        Some(value) => {
            let gap = finite_number(value).ok_or_else(|| {
                Error::Unsupported(
                    "FIG image tile spacing is not a finite number; the source file was not modified"
                        .into(),
                )
            })?;
            Ok((gap, gap))
        }
    }
}

/// Non-default TILE scale, rotation, spacing and alignment are imported.
/// Values outside the pattern-tile contract still reject the whole file.
fn reject_unrepresentable_tile(paint: &Value) -> Result<(), Error> {
    if str_of(paint, "imageScaleMode") != Some("TILE") {
        return Ok(());
    }
    let scale = tile_scalar(paint, "scale", 1.)?;
    let rotation = tile_scalar(paint, "rotation", 0.)?;
    let (gap_x, gap_y) = tile_gap(paint)?;
    if !(scale > 0. && scale <= 1e6)
        || rotation.abs() > 1e6
        || ![gap_x, gap_y]
            .iter()
            .all(|value| *value >= 0. && *value <= 1e7)
    {
        return Err(Error::Unsupported(
            "FIG image tile spacing/scale/rotation is out of range; the source file was not modified"
                .into(),
        ));
    }
    for key in ["horizontalAlignment", "verticalAlignment"] {
        if paint.get(key).is_some()
            && !matches!(str_of(paint, key), Some("START" | "CENTER" | "END"))
        {
            let value = paint
                .get(key)
                .map(|item| item.to_string())
                .unwrap_or_default();
            return Err(Error::Unsupported(format!(
                "FIG image tile {key}={value} is not supported; the source file was not modified"
            )));
        }
    }
    if paint.get("patternTileType").is_some()
        && !matches!(
            str_of(paint, "patternTileType"),
            Some("RECTANGULAR" | "HORIZONTAL_HEXAGONAL" | "VERTICAL_HEXAGONAL")
        )
    {
        let mode = paint
            .get("patternTileType")
            .map(|item| item.to_string())
            .unwrap_or_default();
        return Err(Error::Unsupported(format!("patternTileType={mode}")));
    }
    Ok(())
}
fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}
fn bool_of(v: &Value, key: &str) -> Option<bool> {
    v.get(key).and_then(Value::as_bool)
}

/// Node types with a lossless (or explicitly partial) kernel mapping.
///
/// Everything else is *rejected* by name — never silently coerced to a group.
const KNOWN_KINDS: &[(&str, &str)] = &[
    ("FRAME", "frame"),
    ("GROUP", "group"),
    ("BOOLEAN_OPERATION", "vector"),
    ("VECTOR", "vector"),
    ("BRUSH", "vector"),
    ("LINE", "line"),
    ("ELLIPSE", "ellipse"),
    ("RECTANGLE", "rectangle"),
    ("ROUNDED_RECTANGLE", "rectangle"),
    ("REGULAR_POLYGON", "polygon"),
    ("STAR", "star"),
    ("TEXT", "text"),
    ("SLICE", "slice"),
    ("SECTION", "section"),
    // fig's component master is `SYMBOL`; it keeps its own paint/children/
    // autolayout, so it maps to a frame carrying a component binding rather
    // than a bare group.
    ("SYMBOL", "frame"),
    ("INSTANCE", "frame"),
    // 21 号 gap list, whiteboard family: stickies and code blocks ride on
    // the kernel BoardContent; connectors map onto the vector connector
    // facet; table cells are plain text nodes under a table board frame.
    ("STICKY", "frame"),
    ("CODE_BLOCK", "frame"),
    ("CONNECTOR", "vector"),
    ("TABLE_CELL", "text"),
    ("SHAPE_WITH_TEXT", "group"),
    ("TABLE", "frame"),
    // Additional supported Figma node types:
    ("EMBED", "frame"),
    ("MEDIA", "frame"),
    ("GIF", "frame"),
    ("VIDEO", "frame"),
    ("HOTSPOT", "frame"),
    ("ANNOTATION", "text"),
    ("HIGHLIGHT", "rectangle"),
    ("WASHI_TAPE", "rectangle"),
    ("LIKE", "ellipse"),
    ("MARK", "ellipse"),
    ("STAMP", "group"),
    ("SHAPE_WITH_NODES", "group"),
    ("CODE_SANDBOX", "frame"),
    ("COMPONENT_SET", "frame"),
    ("MINI_MAP", "frame"),
    ("TRANSFORM", "group"),
    ("TEXT_PATH", "text"),
];

fn kind_of(fig_type: &str) -> Option<&'static str> {
    KNOWN_KINDS
        .iter()
        .find(|(t, _)| *t == fig_type)
        .map(|(_, k)| *k)
}

fn blend_name(v: &Value) -> String {
    match v.as_str().unwrap_or("PASS_THROUGH") {
        "PASS_THROUGH" => "pass-through",
        "LINEAR_BURN" => "linear-burn",
        "PLUS_DARKER" => "plus-darker",
        "LINEAR_DODGE" => "linear-dodge",
        "PLUS_LIGHTER" => "plus-lighter",
        "MULTIPLY" => "multiply",
        "DARKEN" => "darken",
        "COLOR_BURN" => "color-burn",
        "LIGHTEN" => "lighten",
        "SCREEN" => "screen",
        "COLOR_DODGE" => "color-dodge",
        "OVERLAY" => "overlay",
        "SOFT_LIGHT" => "soft-light",
        "HARD_LIGHT" => "hard-light",
        "DIFFERENCE" => "difference",
        "EXCLUSION" => "exclusion",
        "HUE" => "hue",
        "SATURATION" => "saturation",
        "COLOR" => "color",
        "LUMINOSITY" => "luminosity",
        _ => "normal",
    }
    .into()
}

fn effect_blend_name(mode: Option<&str>, untranslated: &mut Vec<String>) -> String {
    let Some(raw) = mode else {
        return "normal".into();
    };
    if matches!(raw, "NORMAL" | "PASS_THROUGH") {
        return "normal".into();
    }
    let mapped = blend_name(&Value::String(raw.to_owned()));
    if mapped == "normal" {
        untranslated.push(format!("effectBlendMode={raw}"));
    }
    mapped
}

/// Missing or exactly the SVG/Figma default stays 4. Anything else in range
/// is executable. Out of range is reported instead of silently using 4.
pub(crate) fn authored_miter_limit(value: Option<&Value>) -> Result<f64, String> {
    let Some(value) = value else {
        return Ok(4.);
    };
    match value.as_f64() {
        Some(limit)
            if limit.is_finite() && (1. ..=crate::stroke::MITER_LIMIT_MAX).contains(&limit) =>
        {
            Ok(limit)
        }
        _ => Err(format!("miterLimit={value}")),
    }
}

fn page_background(record: &Value, display_p3: bool) -> Result<String, Error> {
    let enabled = match record.get("backgroundEnabled") {
        None => true,
        Some(Value::Bool(value)) => *value,
        Some(_) => {
            return Err(Error::Malformed(
                "FIG backgroundEnabled is not a boolean".into(),
            ));
        }
    };
    let opacity = match record.get("backgroundOpacity") {
        None => 1.,
        Some(value) => value
            .as_f64()
            .filter(|v| v.is_finite() && (0. ..=1.).contains(v))
            .ok_or_else(|| Error::Malformed("FIG backgroundOpacity is out of range".into()))?,
    };
    let color = record.get("backgroundColor");
    let color_alpha = match color.and_then(|c| c.get("a")) {
        None => 1.,
        Some(value) => value
            .as_f64()
            .filter(|v| v.is_finite() && (0. ..=1.).contains(v))
            .ok_or_else(|| Error::Malformed("FIG backgroundColor.a is out of range".into()))?,
    };
    // Figma paints backgroundColor.a * backgroundOpacity, and paints nothing
    // when the page background is switched off.
    let alpha = if enabled { color_alpha * opacity } else { 0. };
    let fallback = serde_json::json!({"r": 1.0, "g": 1.0, "b": 1.0});
    Ok(fig_color(color.unwrap_or(&fallback), display_p3, alpha))
}

fn fig_color(color: &Value, display_p3: bool, alpha: f64) -> String {
    let rgb = ["r", "g", "b"].map(|key| f64_of(Some(color), key));
    if !display_p3
        && alpha == 1.
        && rgb
            .iter()
            .all(|v| (0. ..=1.).contains(v) && (v * 255.).round() / 255. == *v)
    {
        let [r, g, b] = rgb.map(|v| (v * 255.).round() as u8);
        format!("#{r:02x}{g:02x}{b:02x}")
    } else {
        let space = if display_p3 { "display-p3" } else { "srgb" };
        format!("color({space} {} {} {} / {alpha})", rgb[0], rgb[1], rgb[2])
    }
}

fn alpha_of(color: Option<&Value>) -> f64 {
    color
        .and_then(|c| c.get("a"))
        .and_then(Value::as_f64)
        .unwrap_or(1.)
        .clamp(0., 1.)
}

fn blank_paint(kind: &str) -> Paint {
    crate::scene::Paint {
        transform: None,
        id: String::new(),
        kind: kind.into(),
        color: "#000000".into(),
        opacity: 1.,
        visible: true,
        angle: 0.,
        stops: Vec::new(),
        image: None,
        video: None,
        fit: "cover".into(),
        blend: "normal".into(),
        adjust: None,
        tile: None,
        color_interpolation: None,
        mesh: None,
    }
}

/// Whether a fig `FontName.style` or PostScript font name denotes an italic/oblique cut.
pub(crate) fn style_italic(fig_style: &str) -> bool {
    let lower = fig_style.to_ascii_lowercase();
    lower.contains("italic") || lower.contains("oblique")
}

/// Numeric CSS-like font weight for a fig `FontName.style` string
/// ("Bold", "Semi Bold", "Light Italic", "Italic", …). `None` keeps the base weight.
pub(crate) fn style_weight(fig_style: &str) -> Option<f32> {
    let raw = fig_style.to_ascii_lowercase().replace([' ', '-', '_'], "");
    if raw.is_empty() {
        return None;
    }
    let has_italic = raw.contains("italic") || raw.contains("oblique");
    let stripped = raw
        .replace("italic", "")
        .replace("oblique", "")
        .replace("condensed", "")
        .replace("narrow", "")
        .replace("expanded", "")
        .replace("extended", "");
    Some(match stripped.as_str() {
        "" if has_italic => 400.,
        "hairline" | "thin" => 100.,
        "extralight" | "ultralight" => 200.,
        "light" => 300.,
        "regular" | "normal" | "book" | "roman" => 400.,
        "medium" => 500.,
        "semibold" | "demibold" => 600.,
        "bold" => 700.,
        "extrabold" | "ultrabold" => 800.,
        "heavy" | "black" => 900.,
        "extrablack" | "ultrablack" => 950.,
        _ => return None,
    })
}

fn line_height_multiplier(number: &Value, font_size: f64) -> Option<f64> {
    let value = number.get("value").and_then(Value::as_f64)?;
    match str_of(number, "units") {
        Some("PIXELS") => (font_size >= 1.).then_some(value / font_size),
        Some("PERCENT") => Some(value / 100.),
        Some("RAW") => Some(value),
        _ => None,
    }
}

fn has_fig_automatic_line_height(change: &Value, size: f64) -> bool {
    let height = &change["lineHeight"];
    if str_of(height, "units") != Some("PERCENT")
        || height["value"].as_f64() != Some(100.)
        || !matches!(
            str_of(change, "textAutoResize"),
            Some("WIDTH_AND_HEIGHT" | "HEIGHT")
        )
        || change["textData"]["styleOverrideTable"]
            .as_array()
            .is_some_and(|runs| runs.iter().any(|run| run.get("lineHeight").is_some()))
    {
        return false;
    }
    let derived = &change["derivedTextData"];
    let Some(faces) = derived["fontMetaData"]
        .as_array()
        .filter(|faces| faces.len() == 1)
    else {
        return false;
    };
    let Some(intrinsic) = faces[0]["fontLineHeight"]
        .as_f64()
        .map(|height| height * size)
    else {
        return false;
    };
    let Some(lines) = derived["baselines"]
        .as_array()
        .filter(|lines| !lines.is_empty())
    else {
        return false;
    };
    let advance = intrinsic.round();
    advance > 0.
        && (advance - size).abs() > 0.5
        && derived["layoutSize"]["y"]
            .as_f64()
            .is_some_and(|height| (height - lines.len() as f64 * advance).abs() < 1e-3)
        && lines.iter().enumerate().all(|(index, line)| {
            line["lineHeight"].as_f64().is_some_and(|height| {
                (height - intrinsic).abs() < 1e-3 || (height - advance).abs() < 1e-3
            }) && line["lineY"]
                .as_f64()
                .is_some_and(|y| (y - index as f64 * advance).abs() < 1e-3)
        })
}

/// `Number { value, units }` → letter spacing in px, per fig2sketch
/// `kerning`: PIXELS passes through, PERCENT scales with the font size.
fn letter_spacing_px(number: &Value, font_size: f64) -> Option<f64> {
    let value = number.get("value").and_then(Value::as_f64)?;
    match str_of(number, "units") {
        Some("PIXELS") => Some(value),
        Some("PERCENT") => Some(font_size * value / 100.),
        _ => None,
    }
}

fn align_of_stack_justify(v: &str) -> Result<Align, Error> {
    Ok(match v {
        "MIN" => Align::Start,
        "CENTER" => Align::UnsafeCenter,
        "MAX" => Align::UnsafeEnd,
        "SPACE_BETWEEN" => Align::SpaceBetween,
        "SPACE_EVENLY" => Align::SpaceEvenly,
        "SPACE_AROUND" => Align::SpaceAround,
        other => return Err(layout_unsupported("stackPrimaryAlignItems", other)),
    })
}

fn align_of_stack_align(v: &str) -> Result<Align, Error> {
    Ok(match v {
        "MIN" => Align::Start,
        "CENTER" => Align::UnsafeCenter,
        "MAX" => Align::UnsafeEnd,
        "BASELINE" => Align::Baseline,
        other => return Err(layout_unsupported("stackCounterAlignItems", other)),
    })
}

fn anchor_of_constraint(v: &str) -> Result<Anchor, Error> {
    Ok(match v {
        "MIN" => Anchor::Start,
        "CENTER" => Anchor::Center,
        "MAX" => Anchor::End,
        "STRETCH" => Anchor::Stretch,
        "SCALE" => Anchor::Scale,
        other => return Err(layout_unsupported("constraint", other)),
    })
}

/// The six kiwi `TextCase` members (wire names; ordinals 0-5).
const TEXT_CASES: [&str; 6] = [
    "ORIGINAL",
    "UPPER",
    "LOWER",
    "TITLE",
    "SMALL_CAPS",
    "SMALL_CAPS_FORCED",
];

fn apply_fig_text_flow(
    style: &mut crate::font::TextStyle,
    change: &Value,
    untranslated: &mut Vec<String>,
) {
    match str_of(change, "textWrapStyle") {
        None | Some("AUTO") => {}
        Some("BALANCE") => style.wrap_style = "balance".into(),
        Some("PRETTY") => style.wrap_style = "pretty".into(),
        Some(other) => untranslated.push(format!("textWrapStyle={other}")),
    }
    match str_of(change, "textTruncation") {
        None | Some("DISABLED") => {}
        Some("ENDING") => style.truncation = "ending".into(),
        Some(other) => untranslated.push(format!("textTruncation={other}")),
    }
}

fn text_case_of(v: Option<&str>) -> Option<crate::font::TextCase> {
    Some(match v? {
        "ORIGINAL" => crate::font::TextCase::Original,
        "UPPER" => crate::font::TextCase::Upper,
        "LOWER" => crate::font::TextCase::Lower,
        "TITLE" => crate::font::TextCase::Title,
        "SMALL_CAPS" => crate::font::TextCase::SmallCaps,
        "SMALL_CAPS_FORCED" => crate::font::TextCase::SmallCapsForced,
        _ => return None,
    })
}

fn size_mode_of(v: &str) -> Result<SizeMode, Error> {
    Ok(match v {
        "FIXED" => SizeMode::Fixed,
        "RESIZE_TO_FIT" | "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE" => SizeMode::Hug,
        other => return Err(layout_unsupported("stackSizing", other)),
    })
}

fn layout_unsupported(field: &str, value: &str) -> Error {
    Error::Unsupported(format!(
        "FIG layout field {field}={value} cannot be imported losslessly; \
         the source file was not modified"
    ))
}

/// Bounded non-negative distance as validated by the TS importer
/// (finite, 0..=1e5).
fn distance(record: &Value, field: &str) -> Result<f64, Error> {
    signed_distance(record, field, 0.)
}

/// Stack spacing may be negative (authored overlap). Padding uses [`distance`].
fn spacing(record: &Value, field: &str) -> Result<f64, Error> {
    signed_distance(record, field, -1e5)
}

fn signed_distance(record: &Value, field: &str, minimum: f64) -> Result<f64, Error> {
    let v = record.get(field).and_then(f64_value).unwrap_or(0.);
    if !v.is_finite() || !(minimum..=1e5).contains(&v) {
        return Err(layout_unsupported(field, &v.to_string()));
    }
    Ok(v)
}

fn enum_str<'a>(record: &'a Value, field: &str) -> Option<&'a str> {
    str_of(record, field)
}

struct FigImporter {
    display_p3: bool,
    images: BTreeMap<String, Vec<u8>>,
    kiwi_blobs: Vec<Vec<u8>>,
}

impl FigImporter {
    fn kiwi_blob(&self, index: u64) -> Option<&[u8]> {
        usize::try_from(index)
            .ok()
            .and_then(|i| self.kiwi_blobs.get(i))
            .map(Vec::as_slice)
    }
}

/// Shared by the native importer and the browser's Kiwi reader.
pub(crate) const STROKE_CAPS: &[(&str, &str, Marker)] = &[
    ("NONE", "butt", Marker::None),
    ("BUTT", "butt", Marker::None),
    ("ROUND", "round", Marker::None),
    ("SQUARE", "square", Marker::None),
    ("ARROW_LINES", "butt", Marker::Arrow),
    ("ARROW_EQUILATERAL", "butt", Marker::Arrow),
    ("TRIANGLE_FILLED", "butt", Marker::Triangle),
    ("DIAMOND_FILLED", "butt", Marker::Diamond),
    ("CIRCLE_FILLED", "butt", Marker::Circle),
];

impl FigImporter {
    pub(super) fn image_bytes<'a>(&'a self, paint: &Value) -> Result<&'a [u8], Error> {
        let image = &paint["image"];
        let hash = image
            .get("hash")
            .and_then(Value::as_array)
            .map(|xs| {
                xs.iter()
                    .map(|v| v.as_u64().filter(|v| *v <= 255).map(|v| format!("{v:02x}")))
                    .collect::<Option<String>>()
            })
            .flatten();
        for name in [
            hash.as_deref(),
            str_of(image, "dataRef"),
            str_of(image, "bytesRef"),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(bytes) = self.images.get(name) {
                return Ok(bytes);
            }
        }
        if let Some(index) = image.get("dataBlob").and_then(Value::as_u64) {
            if let Some(bytes) = self.kiwi_blob(index) {
                return Ok(bytes);
            }
        }
        Err(Error::Malformed(
            "FIG image resource missing (hash/dataBlob)".into(),
        ))
    }

    // Inspect nested paints/overrides as well as node fields before publishing.
    fn validate_record(&self, value: &Value) -> Result<(), Error> {
        self.validate_record_value(value, false)
    }

    fn validate_record_value(&self, value: &Value, in_symbol_data: bool) -> Result<(), Error> {
        match value {
            Value::Array(xs) => {
                for x in xs {
                    self.validate_record_value(x, in_symbol_data)?;
                }
            }
            Value::Object(fields) => {
                if let Some(space) = str_of(value, "interpolationColorSpace") {
                    if space != "DEFAULT" {
                        return Err(Error::Unsupported(format!(
                            "interpolationColorSpace={space}"
                        )));
                    }
                }
                if let Some(mode) = str_of(value, "blendMode") {
                    let mapped = match mode {
                        "PLUS_DARKER" => "plus-darker".to_string(),
                        "PLUS_LIGHTER" => "plus-lighter".to_string(),
                        _ => mode.to_ascii_lowercase().replace('_', "-"),
                    };
                    if mode != "PASS_THROUGH" && !crate::blend::valid_mode(&mapped) {
                        return Err(Error::Unsupported(format!("blendMode={mode}")));
                    }
                }
                if bool_of(value, "mask").unwrap_or(false) {
                    if let Some(kind) = str_of(value, "maskType") {
                        if !matches!(kind, "ALPHA" | "LUMINANCE" | "OUTLINE") {
                            return Err(Error::Unsupported(format!("maskType={kind}")));
                        }
                    }
                }
                for key in ["fillPaints", "strokePaints", "backgroundPaints"] {
                    for paint in value
                        .get(key)
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                    {
                        let kind = str_of(paint, "type").unwrap_or("SOLID");
                        if matches!(kind, "PATTERN" | "VIDEO" | "EMOJI") {
                            continue;
                        }
                        if !matches!(
                            kind,
                            "SOLID"
                                | "IMAGE"
                                | "GRADIENT_LINEAR"
                                | "GRADIENT_RADIAL"
                                | "GRADIENT_ANGULAR"
                                | "GRADIENT_DIAMOND"
                        ) {
                            return Err(Error::Unsupported(format!("paintType={kind}")));
                        }
                        if kind == "IMAGE" {
                            if !in_symbol_data {
                                self.image_bytes(paint)?;
                            }
                            reject_unrepresentable_tile(paint)?;
                        }
                        if let Some(filter) = paint
                            .get("paintFilter")
                            .or_else(|| paint.get("filterColorAdjust"))
                        {
                            for (key, value) in filter.as_object().into_iter().flatten() {
                                if value
                                    .as_f64()
                                    .is_none_or(|v| !v.is_finite() || v.abs() > 1.)
                                {
                                    return Err(Error::Malformed(format!("paintFilter.{key}")));
                                }
                                if ![
                                    "exposure",
                                    "contrast",
                                    "vibrance",
                                    "temperature",
                                    "tint",
                                    "highlights",
                                    "shadows",
                                ]
                                .contains(&key.as_str())
                                    && value.as_f64() != Some(0.)
                                {
                                    return Err(Error::Unsupported(format!(
                                        "paintFilter.{key} is not rendered"
                                    )));
                                }
                            }
                        }
                        if let Some(mode) = str_of(paint, "imageScaleMode") {
                            if !matches!(mode, "STRETCH" | "FIT" | "FILL" | "TILE" | "CROP") {
                                return Err(Error::Unsupported(format!("imageScaleMode={mode}")));
                            }
                        }
                    }
                }
                for effect in value
                    .get("effects")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    let kind = str_of(effect, "type").unwrap_or("");
                    if !matches!(
                        kind,
                        "DROP_SHADOW"
                            | "INNER_SHADOW"
                            | "FOREGROUND_BLUR"
                            | "LAYER_BLUR"
                            | "BACKGROUND_BLUR"
                            | "GLASS"
                            | "GRAIN"
                            | "NOISE"
                    ) {
                        return Err(Error::Unsupported(format!("effectType={kind}")));
                    }
                }
                for (k, field) in fields {
                    self.validate_record_value(field, in_symbol_data || k == "symbolData")?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn paint(&self, p: &Value, untranslated: &mut Vec<String>) -> Option<Paint> {
        let visible = p.get("visible").and_then(Value::as_bool).unwrap_or(true);
        let opacity = p.get("opacity").and_then(Value::as_f64).unwrap_or(1.);
        let blend = p
            .get("blendMode")
            .map(blend_name)
            .unwrap_or_else(|| "normal".into());
        let kind = p.get("type").and_then(Value::as_str).unwrap_or("SOLID");
        let mut paint = match kind {
            "SOLID" => {
                let mut paint = blank_paint("solid");
                paint.color = p
                    .get("color")
                    .map(|c| fig_color(c, self.display_p3, 1.))
                    .unwrap_or_else(|| "#000000".into());
                paint.opacity = alpha_of(p.get("color"));
                paint
            }
            "GRADIENT_LINEAR" | "GRADIENT_RADIAL" | "GRADIENT_ANGULAR" | "GRADIENT_DIAMOND" => {
                let mut paint = blank_paint(match kind {
                    "GRADIENT_RADIAL" => "radial",
                    "GRADIENT_ANGULAR" => "angular",
                    "GRADIENT_DIAMOND" => "diamond",
                    _ => "linear",
                });
                if let Some(stops) = p.get("stops").and_then(Value::as_array) {
                    for s in stops {
                        paint.stops.push(crate::scene::Stop {
                            offset: f64_of(Some(s), "position"),
                            color: s
                                .get("color")
                                .map(|c| fig_color(c, self.display_p3, alpha_of(Some(c))))
                                .unwrap_or_else(|| "#000000".into()),
                        });
                    }
                }
                // FIG's gradient transform maps node UV into gradient space.
                // Paint stores gradient space → node UV, so invert once for all gradient kinds.
                if let Some(matrix) = p.get("transform") {
                    let transform = Transform([
                        f64_of(Some(matrix), "m00"),
                        f64_of(Some(matrix), "m10"),
                        f64_of(Some(matrix), "m01"),
                        f64_of(Some(matrix), "m11"),
                        f64_of(Some(matrix), "m02"),
                        f64_of(Some(matrix), "m12"),
                    ]);
                    paint.transform = match transform.inverse() {
                        Ok(value) => Some(value),
                        Err(_) => {
                            untranslated
                                .push(format!("singular {} gradient transform", paint.kind));
                            return None;
                        }
                    };
                }
                paint
            }
            "IMAGE" => {
                let mut paint = blank_paint("image");
                if let Ok(bytes) = self.image_bytes(p) {
                    paint.image = Some(crate::interop::image_data_uri_public(bytes).into());
                }
                // v106 has STRETCH=0, FIT=1, FILL=2, TILE=3. Older writers also named CROP.
                let scale_mode = str_of(p, "imageScaleMode");
                paint.fit = match scale_mode {
                    Some("STRETCH" | "CROP") => "stretch".into(),
                    Some("FIT") => "contain".into(),
                    Some("TILE") => {
                        // TILE renders through the pattern-fill pipeline.
                        // scale multiplies the image's native cell, rotation
                        // is degrees about the alignment pin, and
                        // spacing/patternSpacing is the transparent gap after
                        // the image. Alignment pins that image box to the fill.
                        let mut tile = crate::pattern_fill::PatternTile::native();
                        if let Some(mode) = str_of(p, "patternTileType") {
                            tile.mode = match mode {
                                "RECTANGULAR" => crate::pattern_fill::GRID.into(),
                                "HORIZONTAL_HEXAGONAL" => {
                                    crate::pattern_fill::STAGGER_HORIZONTAL.into()
                                }
                                "VERTICAL_HEXAGONAL" => {
                                    crate::pattern_fill::STAGGER_VERTICAL.into()
                                }
                                other => {
                                    untranslated.push(format!("patternTileType={other}"));
                                    crate::pattern_fill::GRID.into()
                                }
                            };
                        }
                        tile.scale = p.get("scale").and_then(Value::as_f64).unwrap_or(1.);
                        tile.rotation = f64_of(Some(p), "rotation");
                        let (gap_x, gap_y) = tile_gap(p).unwrap_or_else(|error| {
                            untranslated.push(error.to_string());
                            (0., 0.)
                        });
                        tile.spacing = [gap_x, gap_y];
                        let mut alignment_of = |key: &str| {
                            str_of(p, key)
                                .map(|v| match v {
                                    "START" => crate::pattern_fill::ALIGN_START.to_string(),
                                    "CENTER" => crate::pattern_fill::ALIGN_CENTER.to_string(),
                                    "END" => crate::pattern_fill::ALIGN_END.to_string(),
                                    other => {
                                        untranslated.push(format!("{key}={other}"));
                                        crate::pattern_fill::ALIGN_START.to_string()
                                    }
                                })
                                .unwrap_or_else(|| crate::pattern_fill::ALIGN_START.into())
                        };
                        tile.alignment = [
                            alignment_of("horizontalAlignment"),
                            alignment_of("verticalAlignment"),
                        ];
                        paint.tile = Some(tile);
                        "cover".into()
                    }
                    _ => "cover".into(),
                };
                // FIG's IMAGE transform maps normalized node [0,1]^2 -> image UV [0,1]^2;
                // kernel Paint.transform stores image UV [0,1]^2 -> normalized node [0,1]^2.
                if matches!(scale_mode, Some("CROP" | "STRETCH"))
                    && let Some(matrix) = p.get("transform")
                {
                    let transform = Transform([
                        f64_of(Some(matrix), "m00"),
                        f64_of(Some(matrix), "m10"),
                        f64_of(Some(matrix), "m01"),
                        f64_of(Some(matrix), "m11"),
                        f64_of(Some(matrix), "m02"),
                        f64_of(Some(matrix), "m12"),
                    ]);
                    match transform.inverse() {
                        Ok(inv)
                            if inv.0.iter().all(|v| v.is_finite() && v.abs() <= 1e7)
                                && inv.inverse().is_ok() =>
                        {
                            if scale_mode == Some("CROP") || inv != Transform::default() {
                                paint.transform = Some(inv);
                            }
                        }
                        _ => {
                            untranslated.push("singular image crop transform".into());
                            return None;
                        }
                    }
                }
                // Verified by plugin -> native FIG -> exported pixel centers.
                // Native negative contrast is already scaled; do not apply
                // the public plugin slider's 0.3 conversion a second time.
                if let Some(filter) = p.get("paintFilter").or_else(|| p.get("filterColorAdjust")) {
                    let value = |key: &str| filter.get(key).and_then(Value::as_f64).unwrap_or(0.);
                    let adjust = crate::image_adjust::ImageAdjust {
                        exposure: value("exposure"),
                        contrast: value("contrast"),
                        color: value("vibrance"),
                        temperature: value("temperature"),
                        tint: value("tint"),
                        highlights: value("highlights"),
                        shadows: value("shadows"),
                        highlight_shadow_threshold: 0.5,
                        detail: value("detail"),
                        vignette: value("vignette"),
                        brightness: value("brightness"),
                    };
                    if adjust.validate() && !adjust.is_identity() {
                        paint.adjust = Some(adjust);
                    }
                    if !adjust.validate() {
                        untranslated.push(format!("invalid paintFilter={filter}"));
                    }
                    if let Some(fields) = filter.as_object() {
                        for (key, v) in fields {
                            if ![
                                "exposure",
                                "contrast",
                                "vibrance",
                                "temperature",
                                "tint",
                                "highlights",
                                "shadows",
                                "detail",
                                "vignette",
                                "brightness",
                            ]
                            .contains(&key.as_str())
                                && v.as_f64() != Some(0.)
                            {
                                untranslated.push(format!("paintFilter.{key}={v}"));
                            }
                        }
                    }
                }
                paint
            }
            // EMOJI paints carry code points rendered glyph-wise, VIDEO
            // paints are animated fills — the kernel has neither entity, so
            // the paint is dropped WITH a report instead of masquerading as
            // a solid color.
            other => {
                untranslated.push(format!("paintType={other}"));
                return None;
            }
        };
        paint.opacity *= opacity;
        paint.visible = visible;
        paint.blend = blend;
        Some(paint)
    }

    /// Stroke cap → kernel cap + optional end marker. Decorative caps with no
    /// kernel equivalent are returned as the untranslated marker name instead
    /// of being dropped or misnamed.
    fn stroke_cap(cap: Option<&str>) -> (&'static str, crate::stroke::Marker, Option<String>) {
        let name = cap.unwrap_or("NONE");
        match STROKE_CAPS.iter().find(|(source, _, _)| *source == name) {
            Some(&(_, cap, marker)) => (cap, marker, None),
            None => ("butt", Marker::None, Some(name.to_owned())),
        }
    }

    fn node(&self, change: &Value, untranslated: &mut Vec<String>) -> Result<Node, Error> {
        let fig_type = str_of(change, "type").unwrap_or("GROUP");
        // Native resize-to-fit FRAME records without a stack are groups,
        // not clipping frames. Keep component sets and auto-layout frames distinct.
        let native_group = fig_type == "FRAME"
            && bool_of(change, "resizeToFit") == Some(true)
            && bool_of(change, "isStateGroup") != Some(true)
            && matches!(str_of(change, "stackMode"), None | Some("NONE"));
        let kind = if native_group {
            "group"
        } else {
            kind_of(fig_type).unwrap_or("group")
        };
        let id = guid_string(change.get("guid").unwrap_or(&Value::Null));
        let mut node = crate::facet::sample_node(&id, kind);
        node.name = str_of(change, "name").unwrap_or_default().into();
        node.visible = bool_of(change, "visible").unwrap_or(true);
        node.locked = bool_of(change, "locked").unwrap_or(false);
        node.opacity = change.get("opacity").and_then(Value::as_f64).unwrap_or(1.);
        node.blend = change
            .get("blendMode")
            .map(blend_name)
            .unwrap_or_else(|| "normal".into());
        let size = change.get("size").cloned().unwrap_or(Value::Null);
        if change.get("size").is_some() {
            node.width = f64_of(Some(&size), "x").max(0.);
            node.height = f64_of(Some(&size), "y").max(0.);
        }
        if fig_type == "LINE" && (node.width == 0. || node.height == 0.) {
            let (w, h) = (node.width, node.height);
            node.kind = "vector".into();
            node.width = w.max(0.01);
            node.height = h.max(0.01);
            node.network = Some(
                serde_json::from_value(serde_json::json!({
                    "vertices":[{"id":"0","x":0.,"y":0.},{"id":"1","x":w,"y":h}],
                    "edges":[{"id":"0","from":"0","to":"1"}],"fillRule":"nonzero"
                }))
                .expect("static line network"),
            );
        }
        if fig_type == "VECTOR"
            && (node.width == 0. || node.height == 0.)
            && node.width.max(node.height) > 0.
        {
            node.width = node.width.max(0.01);
            node.height = node.height.max(0.01);
            untranslated.push("zero-size vector kept with a minimum positive layout box".into());
        }
        if node.width >= 0. && node.height >= 0. && (node.width < 0.01 || node.height < 0.01) {
            untranslated.push(format!("size={},{}", node.width, node.height));
            node.width = node.width.max(0.01);
            node.height = node.height.max(0.01);
        }
        if let Some(m) = change.get("transform") {
            let unresolved_transform = ["m00", "m01", "m10", "m11"]
                .iter()
                .all(|key| m.get(*key) == Some(&Value::Null));
            if unresolved_transform {
                untranslated.push("transform=NaN".into());
                node.transform = Transform([
                    1.,
                    0.,
                    0.,
                    1.,
                    f64_of(Some(m), "m02"),
                    f64_of(Some(m), "m12"),
                ]);
            } else {
                node.transform = Transform([
                    f64_of(Some(m), "m00"),
                    f64_of(Some(m), "m10"),
                    f64_of(Some(m), "m01"),
                    f64_of(Some(m), "m11"),
                    f64_of(Some(m), "m02"),
                    f64_of(Some(m), "m12"),
                ]);
            }
        }
        node.mask = bool_of(change, "mask").unwrap_or(false);
        if str_of(change, "maskType") == Some("OUTLINE") {
            node.mask_type = Some("outline".into());
        } else if str_of(change, "maskType") == Some("LUMINANCE") {
            node.mask_type = Some("luminance".into());
        } else if let Some(mt) = str_of(change, "maskType").filter(|mt| *mt != "ALPHA") {
            untranslated.push(format!("maskType={mt}"));
        }
        if matches!(kind, "frame" | "section") && change.get("guides").is_some() {
            node.guides = document::page_guides(change, &id)?.into();
        }
        if kind == "frame" {
            node.clip = bool_of(change, "frameMaskDisabled").map_or_else(
                || bool_of(change, "clipsContent").unwrap_or(true),
                |disabled| !disabled,
            );
            if let Some(value) = change.get("layoutGrids") {
                let (grids, incomplete) = properties::layout_grids(value);
                node.layout_grids = grids.into();
                if incomplete {
                    untranslated.push("layoutGrids(partial)".into());
                }
            }
            if let Some(value) = change.get("scrollDirection") {
                node.prototype_overflow = properties::prototype_overflow(value);
                if node.prototype_overflow.is_none() {
                    untranslated.push(format!("scrollDirection={value}"));
                }
            }
        }
        if let Some(value) = change.get("exportSettings") {
            let (settings, retained_fields, incomplete) = properties::export_settings(value);
            node.export_settings = settings.into();
            if !retained_fields.is_empty() {
                node.bindings.insert(
                    "sketchExportFormatFields".into(),
                    serde_json::to_string(&retained_fields).expect("valid export fields json"),
                );
            }
            if incomplete {
                untranslated.push("exportSettings(partial)".into());
            }
        }
        if let Some(behavior) = str_of(change, "scrollBehavior")
            .filter(|value| !matches!(*value, "SCROLLS" | "SCROLLS_WITH_PARENT"))
        {
            node.bindings
                .insert("figScrollBehavior".into(), behavior.into());
            if matches!(
                behavior,
                "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" | "FIXED_WHEN_SCROLLING"
            ) {
                node.fixed_to_viewport = Some(true);
            } else if behavior == "STICKY_SCROLLS" {
                node.sticky_scroll = Some(true);
            } else {
                untranslated.push(format!(
                    "scrollBehavior={behavior} retained as non-executable source metadata"
                ));
            }
        }

        // corners: per-corner radii with the scalar as fallback (TS :557-563).
        // kernel `corner_radius` is polygon/star corner rounding only
        // (authoring_shapes::validate); rectangles keep rounding in `radii`.
        let mut clamp_radius = |raw: f64| -> f64 {
            if !raw.is_finite() {
                0.
            } else if raw > 1e7 {
                untranslated.push(format!("cornerRadius={raw}->1e7"));
                1e7
            } else {
                raw.max(0.)
            }
        };
        let scalar_radius = clamp_radius(f64_of(Some(change), "cornerRadius"));
        if matches!(fig_type, "STAR" | "REGULAR_POLYGON") {
            node.corner_radius = scalar_radius;
        }
        node.radii = [
            change
                .get("rectangleTopLeftCornerRadius")
                .and_then(Value::as_f64)
                .map(&mut clamp_radius)
                .unwrap_or(scalar_radius),
            change
                .get("rectangleTopRightCornerRadius")
                .and_then(Value::as_f64)
                .map(&mut clamp_radius)
                .unwrap_or(scalar_radius),
            change
                .get("rectangleBottomRightCornerRadius")
                .and_then(Value::as_f64)
                .map(&mut clamp_radius)
                .unwrap_or(scalar_radius),
            change
                .get("rectangleBottomLeftCornerRadius")
                .and_then(Value::as_f64)
                .map(&mut clamp_radius)
                .unwrap_or(scalar_radius),
        ];
        node.smoothing = change
            .get("cornerSmoothing")
            .and_then(Value::as_f64)
            .unwrap_or(0.);

        if let Some(paints) = change.get("fillPaints").and_then(Value::as_array) {
            for p in paints {
                if let Some(paint) = self.paint(p, untranslated) {
                    node.fills.push(paint);
                }
            }
        }
        if let Some(paints) = change.get("strokePaints").and_then(Value::as_array) {
            let clamp_border = |v: f64| {
                if v.is_finite() {
                    v.clamp(0., 10000.)
                } else {
                    0.
                }
            };
            let mut weight = change
                .get("strokeWeight")
                .and_then(Value::as_f64)
                .map(clamp_border)
                .unwrap_or(1.);
            if bool_of(change, "borderStrokeWeightsIndependent").unwrap_or(false) {
                let borders = [
                    change
                        .get("borderTopWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(weight),
                    change
                        .get("borderRightWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(weight),
                    change
                        .get("borderBottomWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(weight),
                    change
                        .get("borderLeftWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(weight),
                ];
                if borders.iter().all(|v| (v - borders[0]).abs() < 1e-9) {
                    weight = borders[0];
                } else if crate::individual_stroke::supports_node(&node) {
                    node.stroke_weights = Some(Box::new(borders));
                } else {
                    untranslated.push("borderStrokeWeightsIndependent(non-uniform)".into());
                }
            }
            let cap = Self::stroke_cap(str_of(change, "strokeCap"));
            if let Some(marker) = &cap.2 {
                untranslated.push(format!("strokeCap={marker}"));
            }
            let join = match str_of(change, "strokeJoin").unwrap_or("MITER") {
                "ROUND" => "round",
                "BEVEL" => "bevel",
                _ => "miter",
            };
            let miter_limit = match authored_miter_limit(change.get("miterLimit")) {
                Ok(limit) => limit,
                Err(note) => {
                    untranslated.push(note);
                    4.
                }
            };
            let dash = change
                .get("dashPattern")
                .and_then(Value::as_array)
                .map(|xs| {
                    let vals: Vec<f64> = xs
                        .iter()
                        .filter_map(|v| v.as_f64())
                        .map(|v| {
                            if v > 0. && v < 1e-6 {
                                if v >= 5e-7 { 1e-6 } else { 0. }
                            } else {
                                v
                            }
                        })
                        .collect();
                    if vals.iter().all(|&v| v == 0.) {
                        String::new()
                    } else {
                        vals.into_iter()
                            .map(|v| format!("{v}"))
                            .collect::<Vec<_>>()
                            .join(" ")
                    }
                })
                .unwrap_or_default();
            for p in paints {
                if let Some(paint) = self.paint(p, untranslated) {
                    node.strokes.push(Stroke {
                        side_weights: None,
                        start_marker: Default::default(),
                        end_marker: cap.1,
                        id: String::new(),
                        paint,
                        width: weight,
                        align: match str_of(change, "strokeAlign") {
                            Some("INSIDE") => "inside",
                            Some("OUTSIDE") => "outside",
                            _ => "center",
                        }
                        .into(),
                        cap: cap.0.into(),
                        join: join.into(),
                        miter_limit,
                        dash: dash.clone(),
                        dash_offset: 0.,
                        center_dashes: false,
                        visible: true,
                        width_profile: Vec::new(),
                    });
                }
            }
        }
        if let Some(effects) = change.get("effects").and_then(Value::as_array) {
            for e in effects {
                let etype = str_of(e, "type").unwrap_or("");
                // Native FOREGROUND_BLUR is the layer blur. Older kiwi schemas
                // and the REST/plugin name LAYER_BLUR are the same kernel blur.
                // Other effect types must be modeled or rejected by validate_record.
                let kind = match etype {
                    "DROP_SHADOW" => "shadow",
                    "INNER_SHADOW" => "inner-shadow",
                    "FOREGROUND_BLUR" | "LAYER_BLUR" => "blur",
                    "BACKGROUND_BLUR" => "background-blur",
                    "GLASS" => "glass",
                    "GRAIN" => "texture",
                    "NOISE" => "noise",
                    _ => continue,
                };
                let (ox, oy) = e
                    .get("offset")
                    .map(|o| (f64_of(Some(o), "x"), f64_of(Some(o), "y")))
                    .unwrap_or((0., 0.));
                let blend = effect_blend_name(str_of(e, "blendMode"), untranslated);
                let show_shadow_behind_node =
                    (kind == "shadow").then(|| bool_of(e, "showShadowBehindNode").unwrap_or(false));
                let mut radius = f64_of(Some(e), "radius");
                let mut gradient_blur = None;
                if kind == "background-blur" || kind == "blur" {
                    let decision =
                        progressive_background_import(e, Some([node.width, node.height]), kind);
                    if let Some(value) = decision.get("radius").and_then(Value::as_f64) {
                        radius = value;
                    }
                    if let Some(params) = decision.get("gradientBlur") {
                        gradient_blur = Some(
                            serde_json::from_value(params.clone()).expect("admitted gradient blur"),
                        );
                    }
                    if let Some(note) = decision.get("note").and_then(Value::as_str) {
                        untranslated.push(note.to_owned());
                    }
                }
                let (noise_params, opacity) = if kind == "noise" {
                    let noise_mode = match str_of(e, "noiseType").unwrap_or("MULTITONE") {
                        "MONOTONE" => "monotone",
                        "DUOTONE" => "duotone",
                        "MULTITONE" => "multitone",
                        other => {
                            untranslated.push(format!("noiseType={other}"));
                            "multitone"
                        }
                    };
                    let density = e
                        .get("density")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite())
                        .unwrap_or(1.)
                        .clamp(0., 1.);
                    let noise_size = match e.get("noiseSize") {
                        Some(Value::Number(num)) => {
                            let s = num
                                .as_f64()
                                .filter(|v| v.is_finite() && *v > 0.)
                                .unwrap_or(1.)
                                .clamp(0.001, 10_000.);
                            [s, s]
                        }
                        Some(ns) if ns.is_object() => {
                            let sx = ns
                                .get("x")
                                .and_then(Value::as_f64)
                                .filter(|v| v.is_finite() && *v > 0.)
                                .unwrap_or(1.)
                                .clamp(0.001, 10_000.);
                            let sy = ns
                                .get("y")
                                .and_then(Value::as_f64)
                                .filter(|v| v.is_finite() && *v > 0.)
                                .unwrap_or(sx)
                                .clamp(0.001, 10_000.);
                            [sx, sy]
                        }
                        _ => [1., 1.],
                    };
                    let secondary_color = (noise_mode == "duotone").then(|| {
                        e.get("secondaryColor")
                            .map(|c| fig_color(c, self.display_p3, alpha_of(Some(c))))
                            .unwrap_or_else(|| "#ffffff".into())
                    });
                    let seed = e.get("seed").and_then(|v| {
                        v.as_u64()
                            .map(|n| n as u32)
                            .or_else(|| v.as_i64().map(|n| n as u32))
                    });
                    // Kiwi NoiseEffectMultitone stores `opacity` directly, whereas
                    // Monotone/Duotone keep a dormant default `opacity: 0.15` while
                    // carrying their authored opacity in `color.a`.
                    let op = if noise_mode == "multitone" {
                        e.get("opacity")
                            .and_then(Value::as_f64)
                            .filter(|v| v.is_finite())
                            .unwrap_or_else(|| alpha_of(e.get("color")))
                            .clamp(0., 1.)
                    } else if e
                        .get("color")
                        .and_then(|c| c.get("a"))
                        .and_then(Value::as_f64)
                        .is_some()
                    {
                        alpha_of(e.get("color"))
                    } else {
                        e.get("opacity")
                            .and_then(Value::as_f64)
                            .filter(|v| v.is_finite())
                            .unwrap_or(1.)
                            .clamp(0., 1.)
                    };
                    (
                        Some(crate::scene::NoiseParameters {
                            mode: noise_mode.into(),
                            density,
                            noise_size,
                            secondary_color,
                            seed,
                        }),
                        op,
                    )
                } else {
                    (None, alpha_of(e.get("color")))
                };
                node.effects.push(Effect {
                    id: String::new(),
                    kind: kind.into(),
                    visible: bool_of(e, "visible").unwrap_or(true),
                    radius: if kind == "noise" { 0. } else { radius },
                    x: ox,
                    y: oy,
                    spread: f64_of(Some(e), "spread"),
                    color: e
                        .get("color")
                        .map(|c| fig_color(c, self.display_p3, 1.))
                        .unwrap_or_else(|| "#000000".into()),
                    opacity,
                    blend,
                    amount: if kind == "noise" {
                        noise_params.as_ref().map_or(0., |np| np.density)
                    } else {
                        0.
                    },
                    glass: if kind == "glass" {
                        Some(crate::scene::GlassParameters {
                            bevel_size: e.get("bevelSize").and_then(Value::as_f64),
                            splay: e
                                .get("reflectionDistance")
                                .and_then(Value::as_f64)
                                .filter(|value| *value != 0.),
                            depth: f64_of(Some(e), "refractionRadius"),
                            refraction: f64_of(Some(e), "refractionIntensity"),
                            dispersion: f64_of(Some(e), "chromaticAberration"),
                            light_angle: f64_of(Some(e), "specularAngle"),
                            light_intensity: f64_of(Some(e), "specularIntensity"),
                        })
                    } else {
                        None
                    },
                    texture: if kind == "texture" {
                        Some(crate::scene::TextureParameters {
                            noise_size: e
                                .get("noiseSize")
                                .map(|ns| {
                                    [
                                        f64_of(Some(ns), "x").clamp(0.001, 10_000.),
                                        f64_of(Some(ns), "y").clamp(0.001, 10_000.),
                                    ]
                                })
                                .unwrap_or([8., 8.]),
                            clip_to_shape: bool_of(e, "clipToShape").unwrap_or(false),
                            noise: None,
                        })
                    } else {
                        None
                    },
                    noise: noise_params,
                    gradient_blur,
                    inactive_gradient_blur: None,
                    show_shadow_behind_node,
                    shadow_knockout: false,
                    sketch_backdrop: false,
                    color_controls: None,
                    zoom_blur: None,
                    motion_angle: 0.,
                    motion_zoom_origin: None,
                });
            }
        }

        // Prototype reactions are assembled after node ids exist. See
        // fig_prototype::install_fig_prototype. `reactions` is not a kiwi field.

        match fig_type {
            "TEXT" | "TABLE_CELL" | "TEXT_PATH" => {
                if fig_type == "TEXT_PATH" {
                    untranslated.push("TEXT_PATH imported as editable text".into());
                }
                self.import_text(&mut node, change, untranslated);
            }
            "TRANSFORM" => {
                if let Some(modifiers) = change.get("transformModifiers").and_then(Value::as_array)
                    && !modifiers.is_empty()
                {
                    untranslated.push(format!("transformModifiers={}", modifiers.len()));
                }
            }
            "ELLIPSE" => {
                if let Some(arc) = change.get("arcData") {
                    let start = f64_of(Some(arc), "startingAngle");
                    let mut sweep = f64_of(Some(arc), "endingAngle") - start;
                    if sweep.abs() == (std::f64::consts::TAU as f32) as f64 {
                        sweep = std::f64::consts::TAU.copysign(sweep);
                    }
                    node.arc = Some(crate::scene::EllipseArc {
                        start_angle: start,
                        sweep_angle: sweep,
                        inner_radius: f64_of(Some(arc), "innerRadius"),
                    });
                }
            }
            "STAR" | "REGULAR_POLYGON" => {
                node.points = change.get("count").and_then(Value::as_u64).unwrap_or(5) as usize;
                // the native schema calls it starInnerScale
                node.inner_radius = change
                    .get("starInnerScale")
                    .and_then(Value::as_f64)
                    .unwrap_or_default();
            }
            "BOOLEAN_OPERATION" => {
                node.boolean_operation = match str_of(change, "booleanOperation") {
                    Some("INTERSECT") => Some(crate::boolean::Operation::Intersect),
                    Some("SUBTRACT") => Some(crate::boolean::Operation::Subtract),
                    Some("XOR") => Some(crate::boolean::Operation::Exclude),
                    None | Some("UNION") => Some(crate::boolean::Operation::Union),
                    Some(other) => {
                        return Err(Error::Unsupported(format!("booleanOperation={other}")));
                    }
                };
                let baked = |field: &str| {
                    change[field]
                        .as_array()
                        .is_some_and(|items| !items.is_empty())
                };
                if baked("strokeGeometry")
                    && !node.fills.iter().any(|p| p.visible && p.opacity > 0.)
                    && node
                        .strokes
                        .iter()
                        .any(|s| s.paint.visible && s.paint.opacity > 0.)
                {
                    node.fills = node.strokes.drain(..).map(|s| s.paint).collect();
                    node.bindings
                        .insert("figBooleanStrokeOperands".into(), "true".into());
                } else if node.boolean_operation == Some(crate::boolean::Operation::Union)
                    && !baked("fillGeometry")
                    && !baked("strokeGeometry")
                {
                    node.bindings
                        .insert("figBooleanStrokeOperands".into(), "unbaked-union".into());
                }
            }
            "SYMBOL" => {
                if let Some(g) = change.get("guid") {
                    node.bindings.insert("symbolID".into(), guid_string(g));
                }
                node.component = Some((crate::components::Component::default()).into());
            }
            "INSTANCE" => {
                // Resolve references and literal values after tree assembly.
                node.instance = Some(
                    (crate::components::Instance {
                        component_id: String::new(),
                        overrides: BTreeMap::new(),
                        property_values: BTreeMap::new(),
                        slot_contents: Default::default(),
                    })
                    .into(),
                );
            }
            "STICKY" => {
                // Whiteboard sticky: frame + BoardContent{sticky}; the
                // characters survive as node text.
                node.board = Some(
                    (crate::scene::BoardContent {
                        language: None,
                        kind: "sticky".into(),
                        rows: None,
                        columns: None,
                    })
                    .into(),
                );
                let td = change.get("textData").cloned().unwrap_or(Value::Null);
                if let Some(text) = str_of(&td, "characters") {
                    node.text = text.into();
                }
                if let Some(size) = change.get("fontSize").and_then(Value::as_f64) {
                    node.font_size = size.max(1.);
                }
                // Per-segment styles (21 号 gap list): the sticky textData
                // carries the same characterStyleIDs/styleOverrideTable the
                // TEXT pipeline decodes, so runs import verbatim; without a
                // style table the whole string keeps the node-level style
                // (整段回退). Rendering v1 still draws the whole string —
                // storage stays faithful for the per-run renderer.
                if !node.text.is_empty() {
                    node.text_runs = styled_text_runs(
                        &td,
                        &node.text,
                        self.display_p3,
                        node.font_size,
                        str_of(change, "textDecoration"),
                        untranslated,
                        &mut weight::WeightSlots::default(),
                    )
                    .into();
                }
            }
            "CODE_BLOCK" => {
                // Code block: language maps onto the kernel board language
                // set; unsupported languages degrade to plain with a note.
                let language = match str_of(change, "codeBlockLanguage") {
                    Some("JAVASCRIPT") => Some("javascript".to_string()),
                    Some("TYPESCRIPT") => Some("typescript".to_string()),
                    Some("JSON") => Some("json".to_string()),
                    Some("PYTHON") => Some("python".to_string()),
                    Some("RUST") => Some("rust".to_string()),
                    Some("PLAINTEXT") => Some("plain".to_string()),
                    Some(other) => {
                        untranslated.push(format!("codeBlockLanguage={other}"));
                        None
                    }
                    None => None,
                };
                node.board = Some(
                    (crate::scene::BoardContent {
                        language,
                        kind: "code-block".into(),
                        rows: None,
                        columns: None,
                    })
                    .into(),
                );
                if node.fills.is_empty() {
                    let mut bg = blank_paint("solid");
                    bg.color = "#24292f".into();
                    node.fills.push(bg);
                }
                node.clip = true;
                let td = change.get("textData").cloned().unwrap_or(Value::Null);
                if let Some(text) = str_of(&td, "characters") {
                    node.text = text.into();
                }
                if let Some(size) = change.get("fontSize").and_then(Value::as_f64) {
                    node.font_size = size.max(1.);
                }
            }
            "SHAPE_WITH_TEXT" => {
                // Six whiteboard shapes have kernel board kinds; the rest of
                // the fig shape family is rejected by name upstream.
                let kind = match str_of(change, "shapeWithTextType") {
                    Some("SQUARE") => "shape-whiteboard-square",
                    Some("ELLIPSE") => "shape-whiteboard-ellipse",
                    Some("DIAMOND") => "shape-whiteboard-diamond",
                    Some("TRIANGLE_UP") => "shape-whiteboard-triangle-up",
                    Some("TRIANGLE_DOWN") => "shape-whiteboard-triangle-down",
                    Some("ROUNDED_RECTANGLE") => "shape-whiteboard-rounded-rectangle",
                    _ => unreachable!("classification pass filters unsupported shapes"),
                };
                node.board = Some(
                    (crate::scene::BoardContent {
                        language: None,
                        kind: kind.into(),
                        rows: None,
                        columns: None,
                    })
                    .into(),
                );
                let td = change.get("textData").cloned().unwrap_or(Value::Null);
                if let Some(text) = str_of(&td, "characters") {
                    node.text = text.into();
                }
            }
            "TABLE" => {
                // Table dimensions come from the row/column size maps; the
                // kernel board enforces 1..=50 rows × 1..=30 columns with a
                // 600-cell budget, checked by the classification pass.
                let count = |field: &str| -> usize {
                    change
                        .get(field)
                        .and_then(|m| m.get("entries"))
                        .and_then(Value::as_array)
                        .map(Vec::len)
                        .unwrap_or(0)
                };
                node.board = Some(
                    (crate::scene::BoardContent {
                        language: None,
                        kind: "table".into(),
                        rows: Some(count("tableRowHeights") as u32),
                        columns: Some(count("tableColumnWidths") as u32),
                    })
                    .into(),
                );
            }
            "CONNECTOR" => {
                // Connector endpoints: fig ConnectorEndpoint{endpointNodeID,
                // position, magnet} → kernel Endpoint{node_id, point}. The
                // kernel requires an anchor for attached endpoints, so the
                // magnet edge maps onto the unit-side anchor point.
                let magnet_anchor = |magnet: &str| -> (Option<crate::math::Point>, bool) {
                    match magnet {
                        "TOP" => (Some(crate::math::Point::new(0.5, 0.)), false),
                        "BOTTOM" => (Some(crate::math::Point::new(0.5, 1.)), false),
                        "LEFT" => (Some(crate::math::Point::new(0., 0.5)), false),
                        "RIGHT" => (Some(crate::math::Point::new(1., 0.5)), false),
                        "CENTER" => (Some(crate::math::Point::new(0.5, 0.5)), false),
                        // AUTO picks the nearest edge automatically; the
                        // nearest kernel approximation is the center anchor
                        "AUTO" => (Some(crate::math::Point::new(0.5, 0.5)), true),
                        // NONE magnets only float freely; attached endpoints
                        // still need an anchor, so degrade to center
                        _ => (Some(crate::math::Point::new(0.5, 0.5)), true),
                    }
                };
                let endpoint = |v: &Value, untranslated: &mut Vec<String>| {
                    let pos = v.get("position").cloned().unwrap_or(Value::Null);
                    let magnet = str_of(v, "magnet").unwrap_or("AUTO");
                    let (anchor, approximate) = magnet_anchor(magnet);
                    if approximate {
                        untranslated.push(format!("connectorMagnet={magnet}->center"));
                    }
                    crate::connectors::Endpoint {
                        point: crate::math::Point::new(
                            f64_of(Some(&pos), "x"),
                            f64_of(Some(&pos), "y"),
                        ),
                        node_id: v.get("endpointNodeID").map(guid_string),
                        anchor,
                    }
                };
                let style = match str_of(change, "connectorLineStyle") {
                    Some("ELBOWED") => "elbow",
                    Some("CURVED") => {
                        untranslated.push("connectorLineStyle=CURVED".into());
                        "straight"
                    }
                    _ => "straight",
                };
                let (from, to) = (
                    change
                        .get("connectorStart")
                        .map(|v| endpoint(v, untranslated))
                        .unwrap_or_else(|| crate::connectors::Endpoint {
                            point: crate::math::Point::new(0., 0.),
                            node_id: None,
                            anchor: None,
                        }),
                    change
                        .get("connectorEnd")
                        .map(|v| endpoint(v, untranslated))
                        .unwrap_or_else(|| crate::connectors::Endpoint {
                            point: crate::math::Point::new(0., 0.),
                            node_id: None,
                            anchor: None,
                        }),
                );
                node.connector = Some(
                    (crate::connectors::Connector {
                        from,
                        to,
                        style: style.into(),
                    })
                    .into(),
                );
            }
            _ => {}
        }
        // vector networks: blob index → binary network → kernel geometry
        if matches!(fig_type, "VECTOR" | "BRUSH")
            && let Some(vd) = change.get("vectorData")
            && let Some(blob_id) = vd.get("vectorNetworkBlob").and_then(Value::as_u64)
        {
            let scale = vd
                .get("normalizedSize")
                .map(|size| {
                    (
                        positive_axis_scale(node.width, f64_of(Some(size), "x")),
                        positive_axis_scale(node.height, f64_of(Some(size), "y")),
                    )
                })
                .unwrap_or((1., 1.));
            let blob = self
                .kiwi_blob(blob_id)
                .ok_or_else(|| Error::Malformed("FIG vector blob is missing".into()))?;
            let mut decoded = crate::fig_geometry::decode_network(blob, scale.0, scale.1)
                .or_else(|err| {
                    if change["fillGeometry"].as_array().is_none_or(Vec::is_empty) {
                        return Err(err);
                    }
                    let stroke =
                        crate::fig_geometry::decode_network_stroke(blob, scale.0, scale.1)?;
                    untranslated.push(format!(
                        "using baked fill contours for vector network: {err}"
                    ));
                    Ok(stroke)
                })
                .map_err(Error::Malformed)?;
            if scalar_radius > 0. || vd.get("styleOverrideTable").is_some() {
                if !crate::fig_geometry::round_network(
                    &mut decoded,
                    scalar_radius,
                    node.smoothing,
                    vd.get("styleOverrideTable").unwrap_or(&Value::Null),
                )
                .map_err(Error::Malformed)?
                {
                    untranslated.push(
                        "vector corner styles require unsupported contour/smoothing semantics"
                            .into(),
                    );
                }
            }
            if decoded
                .vertex_styles
                .iter()
                .chain(&decoded.region_styles)
                .any(|id| *id != 0)
            {
                untranslated.push(
                    "vector vertex/region style overrides require source style mapping".into(),
                );
            }
            node.network = decoded.network.map(Into::into);
            node.vector_geometry = decoded.vector_geometry;
            if let Some(name) = decoded.stroke_cap.as_deref() {
                let cap = Self::stroke_cap(Some(name));
                for stroke in &mut node.strokes {
                    stroke.cap = cap.0.into();
                    stroke.end_marker = cap.1;
                }
            }
            if let Some(name) = decoded.stroke_join.as_deref() {
                let join = match name {
                    "ROUND" => "round",
                    "BEVEL" => "bevel",
                    _ => "miter",
                };
                for stroke in &mut node.strokes {
                    stroke.join = join.into();
                }
            }
        }
        if matches!(fig_type, "VECTOR" | "BRUSH")
            && let Some(entries) = change
                .get("fillGeometry")
                .and_then(Value::as_array)
                .filter(|v| !v.is_empty())
        {
            let (fill, rule) = self.baked_geometry(entries)?;
            let stroke = if change.get("strokeBrushGuid").is_some()
                || fig_type == "BRUSH" && node.strokes.is_empty()
            {
                fill.clone()
            } else if let Some(geometry) = &node.vector_geometry {
                geometry.paths().map_err(Error::Malformed)?.1
            } else if let Some(network) = &node.network {
                network.paths().map_err(Error::Malformed)?.1
            } else if node.strokes.iter().any(|s| s.visible && s.width > 0.) {
                return Err(Error::Unsupported(
                    "FIG fill outline has no corresponding stroke path".into(),
                ));
            } else {
                fill.clone()
            };
            let mut geometry =
                crate::vector_geometry::VectorGeometry::from_paths(&fill, &stroke, rule)
                    .map_err(Error::Malformed)?;
            if fig_type == "VECTOR" && change.get("strokeBrushGuid").is_none() {
                geometry.corner_source = node
                    .vector_geometry
                    .as_ref()
                    .and_then(|g| g.corner_source.clone());
            }
            node.vector_geometry = Some(geometry.into());
            node.network = None;
        }
        if fig_type == "BRUSH" {
            let btype = str_of(change, "brushType").unwrap_or("unknown");
            if !matches!(btype, "STRETCH" | "SCATTER") {
                untranslated.push(format!("brushType={btype}"));
            }
            if node.vector_geometry.is_none() && node.network.is_none() {
                untranslated.push(format!(
                    "Brush preset {:?} has no usable outline",
                    node.name
                ));
            }
        }
        Self::import_dynamic_stroke(&mut node, change, untranslated);
        Self::import_variable_width_points(&mut node, change, untranslated);
        if change.get("scene3d").is_some()
            || change.get("transform3d").is_some()
            || change.get("transformOrigin").is_some()
        {
            let decision = spatial::decide_fig_spatial(&spatial::FigSpatialInput {
                kind: &node.kind,
                graphic: node.graphic,
                width: node.width,
                height: node.height,
                scene3d: change.get("scene3d"),
                transform3d: change.get("transform3d"),
                transform_origin: change.get("transformOrigin"),
            });
            if let Some(effects) = decision.spatial {
                node.spatial = Some(Box::new(effects));
            }
            untranslated.extend(decision.notes);
        }
        Ok(node)
    }

    fn baked_geometry(
        &self,
        entries: &[Value],
    ) -> Result<(crate::path::Path, &'static str), Error> {
        let winding = |entry: &Value| match str_of(entry, "windingRule") {
            Some("ODD" | "EVENODD") => "evenodd",
            _ => "nonzero",
        };
        let rule = entries.first().map_or("nonzero", winding);
        let mut fill = crate::path::Path::default();
        for entry in entries {
            if winding(entry) != rule {
                return Err(Error::Unsupported(
                    "Mixed FIG fill winding requires separate paint geometry".into(),
                ));
            }
            let blob = entry
                .get("commandsBlob")
                .and_then(Value::as_u64)
                .and_then(|index| usize::try_from(index).ok())
                .and_then(|index| self.kiwi_blobs.get(index))
                .ok_or_else(|| Error::Malformed("FIG baked geometry blob unavailable".into()))?;
            let path = crate::fig_geometry::decode_fill_commands(blob).map_err(Error::Malformed)?;
            if fill.commands.len() + path.commands.len() > crate::vector_geometry::MAX_COMMANDS {
                return Err(Error::Malformed(
                    "FIG baked geometry exceeds its command allowance".into(),
                ));
            }
            fill.commands.extend(path.commands);
        }
        Ok((fill, rule))
    }

    fn styled_mixed_vector(
        &self,
        record: &Value,
        notes: &mut Vec<String>,
    ) -> Result<Option<(Node, Vec<Node>)>, Error> {
        let Some(entries) = record["fillGeometry"].as_array().filter(|entries| {
            entries
                .iter()
                .any(|entry| matches!(str_of(entry, "windingRule"), Some("ODD" | "EVENODD")))
                && entries
                    .iter()
                    .any(|entry| str_of(entry, "windingRule") == Some("NONZERO"))
        }) else {
            return Ok(None);
        };
        if str_of(record, "type") != Some("VECTOR") {
            return Ok(None);
        }
        if bool_of(record, "mask") == Some(true) || record.get("strokeBrushGuid").is_some() {
            return Err(Error::Unsupported(
                "Mixed FIG fill geometry requires an ordinary vector layer".into(),
            ));
        }
        let source = &record["vectorData"];
        let blob = source["vectorNetworkBlob"]
            .as_u64()
            .and_then(|id| self.kiwi_blob(id))
            .ok_or_else(|| {
                Error::Malformed("Mixed FIG fill geometry has no source network".into())
            })?;
        let mut without_geometry = record.clone();
        if let Some(fields) = without_geometry.as_object_mut() {
            fields.remove("fillGeometry");
            fields.remove("vectorData");
        }
        let mut layer = self.node(&without_geometry, notes)?;
        let normalized = source.get("normalizedSize");
        let scale = normalized
            .map(|size| {
                (
                    positive_axis_scale(layer.width, f64_of(Some(size), "x")),
                    positive_axis_scale(layer.height, f64_of(Some(size), "y")),
                )
            })
            .unwrap_or((1., 1.));
        let decoded = crate::fig_geometry::decode_network_stroke(blob, scale.0, scale.1)
            .map_err(Error::Malformed)?;
        if decoded.region_styles.len() != entries.len() {
            return Err(Error::Unsupported(
                "Mixed FIG fill geometry does not cover every source region".into(),
            ));
        }
        let mut children = Vec::with_capacity(entries.len() + 1);
        let mut commands = 0usize;
        for (index, entry) in entries.iter().enumerate() {
            let style = entry["styleID"].as_u64().unwrap_or(0);
            let (path, rule) = self.baked_geometry(std::slice::from_ref(entry))?;
            if u64::from(decoded.region_styles[index]) != style
                || decoded.region_windings[index] != rule
            {
                return Err(Error::Unsupported(
                    "Mixed FIG baked fill does not match its source region".into(),
                ));
            }
            commands += path.commands.len();
            if commands > crate::vector_geometry::MAX_COMMANDS {
                return Err(Error::Malformed(
                    "FIG baked geometry exceeds its command allowance".into(),
                ));
            }
            let paints = if style == 0 {
                layer.fills.clone()
            } else {
                let table = source["styleOverrideTable"]
                    .as_array()
                    .into_iter()
                    .flatten();
                let mut matches = table.filter(|entry| entry["styleID"].as_u64() == Some(style));
                let definition = matches
                    .next()
                    .filter(|_| matches.next().is_none())
                    .ok_or_else(|| {
                        Error::Unsupported("Mixed FIG region has no unique paint style".into())
                    })?;
                if let Some(link) = definition.get("inheritFillStyleID")
                    && !(link["sessionID"].as_u64() == Some(u64::from(u32::MAX))
                        && link["localID"].as_u64() == Some(u64::from(u32::MAX)))
                {
                    return Err(Error::Unsupported(
                        "Mixed FIG regions with inherited paint styles are not supported".into(),
                    ));
                }
                if let Some(raw_paints) = definition.get("fillPaints") {
                    let source_paints = raw_paints.as_array().ok_or_else(|| {
                        Error::Unsupported("Mixed FIG region has no literal fill paints".into())
                    })?;
                    let paints: Vec<_> = source_paints
                        .iter()
                        .filter_map(|paint| self.paint(paint, notes))
                        .collect();
                    if paints.len() != source_paints.len() {
                        return Err(Error::Unsupported(
                            "Mixed FIG region fill cannot be represented".into(),
                        ));
                    }
                    paints
                } else {
                    layer.fills.clone()
                }
            };
            let mut fill =
                crate::facet::sample_node(&format!("{}:region:{index}", layer.id), "vector");
            fill.name = format!("Fill region {}", index + 1);
            fill.width = layer.width;
            fill.height = layer.height;
            fill.fills = paints;
            fill.vector_geometry = Some(
                crate::vector_geometry::VectorGeometry::from_paths(&path, &path, rule)
                    .map_err(Error::Malformed)?
                    .into(),
            );
            children.push(fill);
        }
        if !layer.strokes.is_empty() {
            let mut stroke =
                crate::facet::sample_node(&format!("{}:region-stroke", layer.id), "vector");
            stroke.name = "Source stroke".into();
            stroke.width = layer.width;
            stroke.height = layer.height;
            stroke.strokes = std::mem::take(&mut layer.strokes);
            stroke.vector_geometry = decoded.vector_geometry;
            children.push(stroke);
        }
        layer.kind = "group".into();
        layer.fills.clear();
        Ok(Some((layer, children)))
    }

    fn import_dynamic_stroke(node: &mut Node, change: &Value, untranslated: &mut Vec<String>) {
        let settings = if let Some(dyn_val) = change.get("dynamicStrokeSettings") {
            Some(dyn_val)
        } else if let Some(complex) = change.get("complexStrokeProperties") {
            let entry = complex
                .as_array()
                .and_then(|arr| {
                    arr.iter()
                        .find(|item| matches!(str_of(item, "type"), None | Some("DYNAMIC")))
                        .or_else(|| arr.first())
                })
                .unwrap_or(complex);
            let inner = entry.get("dynamicStrokeSettings").unwrap_or(entry);
            match str_of(entry, "type") {
                None | Some("DYNAMIC") => Some(inner),
                Some(other) => {
                    untranslated.push(format!("complexStrokeProperties.type={other}"));
                    None
                }
            }
        } else {
            None
        };
        let Some(settings) = settings else {
            return;
        };
        let frequency = f64_of(Some(settings), "frequency").clamp(0., 100.);
        let wiggle = f64_of(Some(settings), "wiggle").clamp(0., 100.);
        let smoothen = f64_of(Some(settings), "smoothen").clamp(0., 1.);
        let seed = change
            .get("strokeSeed")
            .and_then(Value::as_u64)
            .map(|v| (v ^ (v >> 32)) as u32);
        let dyn_stroke = crate::vector_brush::DynamicStroke {
            frequency,
            wiggle,
            smoothen,
            seed,
        };
        if matches!(node.kind.as_str(), "text" | "slice")
            || node.boolean_operation.is_some()
            || dyn_stroke.validate().is_err()
        {
            untranslated
                .push("dynamicStrokeSettings requires a non-boolean vector or shape".into());
            return;
        }
        node.dynamic_stroke = Some(Box::new(dyn_stroke));
    }

    fn import_variable_width_points(
        node: &mut Node,
        change: &Value,
        untranslated: &mut Vec<String>,
    ) {
        let Some(entries) = change
            .get("variableWidthPoints")
            .and_then(Value::as_array)
            .filter(|v| !v.is_empty() && v.len() <= 512)
        else {
            return;
        };
        if node.strokes.is_empty() || node.kind == "text" {
            return;
        }
        let seg_count = node
            .network
            .as_ref()
            .map(|g| g.edges.len().max(1))
            .unwrap_or_else(|| if node.kind == "ellipse" { 4 } else { 1 });
        let multi_seg = seg_count > 1
            && entries
                .iter()
                .any(|e| e.get("segmentId").and_then(Value::as_i64).unwrap_or(0) > 0);
        let mut points: Vec<crate::stroke::WidthPoint> = entries
            .iter()
            .filter_map(|entry| {
                let raw_pos = entry.get("position").and_then(Value::as_f64)?;
                if !raw_pos.is_finite() {
                    return None;
                }
                let seg = entry
                    .get("segmentId")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
                    .max(0) as usize;
                let position = if multi_seg {
                    ((seg.min(seg_count - 1) as f64 + raw_pos.clamp(0., 1.)) / seg_count as f64)
                        .clamp(0., 1.)
                } else {
                    raw_pos.clamp(0., 1.)
                };
                let ascent = entry.get("ascent").and_then(Value::as_f64).unwrap_or(0.5);
                let descent = entry.get("descent").and_then(Value::as_f64).unwrap_or(0.5);
                Some(crate::stroke::WidthPoint {
                    position,
                    left: (ascent * 2.).clamp(0., 4.),
                    right: (descent * 2.).clamp(0., 4.),
                })
            })
            .collect();
        if points.is_empty() {
            return;
        }
        points.sort_by(|a, b| a.position.total_cmp(&b.position));
        points.dedup_by(|b, a| (b.position - a.position).abs() < 1e-5);
        if points.len() == 1 && points[0].position > 1e-4 && points[0].position < 1. - 1e-4 {
            points.insert(
                0,
                crate::stroke::WidthPoint {
                    position: 0.,
                    left: 1.,
                    right: 1.,
                },
            );
            points.push(crate::stroke::WidthPoint {
                position: 1.,
                left: 1.,
                right: 1.,
            });
        } else if let (Some(first), Some(last)) = (points.first().copied(), points.last().copied())
            && first.position == 0.
            && last.position == 1.
            && ((first.left - last.left).abs() > 1e-9 || (first.right - last.right).abs() > 1e-9)
        {
            if let Ok((_, path)) = node.paths()
                && path
                    .commands
                    .iter()
                    .any(|c| matches!(c, crate::path::Command::Close))
            {
                let last_mut = points.last_mut().unwrap();
                last_mut.left = first.left;
                last_mut.right = first.right;
            }
        }
        for stroke in &mut node.strokes {
            stroke.width_profile = points.clone();
        }
        if node.validate_strokes().is_err() {
            for stroke in &mut node.strokes {
                stroke.width_profile.clear();
            }
            untranslated.push("variableWidthPoints requires an unbranched stroke path".into());
        }
    }

    fn path_to_guide_network(
        path: &crate::path::Path,
        fill_rule: &str,
    ) -> Option<crate::scene::Network> {
        use crate::path::Command;
        let mut vertices = Vec::new();
        let mut edges = Vec::new();
        let add_vertex =
            |vertices: &mut Vec<crate::scene::Vertex>, p: crate::math::Point| -> usize {
                let idx = vertices.len();
                vertices.push(crate::scene::Vertex {
                    id: format!("v{idx}"),
                    x: p.x,
                    y: p.y,
                });
                idx
            };
        let mut start: Option<usize> = None;
        let mut cur: Option<usize> = None;
        for cmd in &path.commands {
            if vertices.len() > 4096 || edges.len() > 4096 {
                return None;
            }
            match *cmd {
                Command::Move(p) => {
                    let idx = add_vertex(&mut vertices, p);
                    start = Some(idx);
                    cur = Some(idx);
                }
                Command::Line(p) => {
                    let from = cur?;
                    let first = start?;
                    let fp = vertices[first].point();
                    let to = if (p - fp).length() <= 1e-9 && from != first {
                        first
                    } else {
                        add_vertex(&mut vertices, p)
                    };
                    if from != to {
                        edges.push(crate::scene::Edge {
                            id: format!("e{}", edges.len()),
                            from: format!("v{from}"),
                            to: format!("v{to}"),
                            c1: None,
                            c2: None,
                        });
                    }
                    cur = Some(to);
                }
                Command::Quad(ctrl, p) => {
                    let from = cur?;
                    let a_pt = vertices[from].point();
                    let first = start?;
                    let fp = vertices[first].point();
                    let to = if (p - fp).length() <= 1e-9 && from != first {
                        first
                    } else {
                        add_vertex(&mut vertices, p)
                    };
                    edges.push(crate::scene::Edge {
                        id: format!("e{}", edges.len()),
                        from: format!("v{from}"),
                        to: format!("v{to}"),
                        c1: Some(a_pt.lerp(ctrl, 2. / 3.)),
                        c2: Some(p.lerp(ctrl, 2. / 3.)),
                    });
                    cur = Some(to);
                }
                Command::Cubic(c1, c2, p) => {
                    let from = cur?;
                    let first = start?;
                    let fp = vertices[first].point();
                    let to = if (p - fp).length() <= 1e-9 && from != first {
                        first
                    } else {
                        add_vertex(&mut vertices, p)
                    };
                    edges.push(crate::scene::Edge {
                        id: format!("e{}", edges.len()),
                        from: format!("v{from}"),
                        to: format!("v{to}"),
                        c1: Some(c1),
                        c2: Some(c2),
                    });
                    cur = Some(to);
                }
                Command::Arc {
                    center,
                    radius,
                    start: a_start,
                    sweep,
                } => {
                    let mut from = cur?;
                    let first = start?;
                    let fp = vertices[first].point();
                    let steps = ((sweep.abs() / std::f64::consts::FRAC_PI_4).ceil().max(1.)
                        as usize)
                        .min(64);
                    let da = sweep / steps as f64;
                    let alpha = 4. / 3. * (da * 0.25).tan();
                    for step in 0..steps {
                        let a0 = a_start + step as f64 * da;
                        let a1 = a0 + da;
                        let (s0, c0) = a0.sin_cos();
                        let (s1, c1_ang) = a1.sin_cos();
                        let p0 = crate::math::Point::new(
                            center.x + radius.x * c0,
                            center.y + radius.y * s0,
                        );
                        let p3 = crate::math::Point::new(
                            center.x + radius.x * c1_ang,
                            center.y + radius.y * s1,
                        );
                        let ctrl1 = crate::math::Point::new(
                            p0.x - alpha * radius.x * s0,
                            p0.y + alpha * radius.y * c0,
                        );
                        let ctrl2 = crate::math::Point::new(
                            p3.x + alpha * radius.x * s1,
                            p3.y - alpha * radius.y * c1_ang,
                        );
                        let to = if step + 1 == steps && (p3 - fp).length() <= 1e-6 && from != first
                        {
                            first
                        } else {
                            add_vertex(&mut vertices, p3)
                        };
                        edges.push(crate::scene::Edge {
                            id: format!("e{}", edges.len()),
                            from: format!("v{from}"),
                            to: format!("v{to}"),
                            c1: Some(ctrl1),
                            c2: Some(ctrl2),
                        });
                        from = to;
                    }
                    cur = Some(from);
                }
                Command::Close => {
                    let (from, to) = (cur?, start?);
                    if from != to {
                        edges.push(crate::scene::Edge {
                            id: format!("e{}", edges.len()),
                            from: format!("v{from}"),
                            to: format!("v{to}"),
                            c1: None,
                            c2: None,
                        });
                    }
                    cur = Some(to);
                }
                _ => return None,
            }
        }
        if vertices.is_empty() || edges.is_empty() || vertices.len() > 4096 || edges.len() > 4096 {
            return None;
        }
        Some(crate::scene::Network {
            vertices,
            edges,
            fill_rule: if fill_rule == "evenodd" {
                "evenodd"
            } else {
                "nonzero"
            }
            .into(),
            filled_faces: None,
            curve_modes: None,
        })
    }

    fn brush_source_network(
        &self,
        brush_node: &Node,
        brush_record: &Value,
    ) -> Option<crate::scene::Network> {
        if brush_record
            .get("fillPaints")
            .and_then(Value::as_array)
            .is_some_and(|paints| {
                paints
                    .iter()
                    .filter(|p| bool_of(p, "visible").unwrap_or(true))
                    .count()
                    > 1
            })
        {
            return None;
        }
        if let Some(entries) = brush_record.get("fillGeometry").and_then(Value::as_array)
            && entries.len() > 1
            && entries
                .iter()
                .any(|e| e.get("styleID").and_then(Value::as_u64).unwrap_or(0) != 0)
        {
            return None;
        }
        if let Some(geom) = &brush_node.vector_geometry {
            if let Ok(net) = geom.network(4096)
                && net.edges.len() <= 4096
            {
                return Some(net);
            }
            if let Ok((fill, _)) = geom.paths()
                && let Some(net) = Self::path_to_guide_network(&fill, &geom.fill_rule)
            {
                return Some(net);
            }
        }
        if let Some(net) = &brush_node.network
            && net.vertices.len() <= 4096
            && net.edges.len() <= 4096
        {
            return Some((**net).clone());
        }
        None
    }

    fn sanitize_brush_guide(mut net: crate::scene::Network) -> Option<crate::scene::Network> {
        net.filled_faces = None;
        let by_id: std::collections::HashMap<&str, crate::math::Point> = net
            .vertices
            .iter()
            .map(|v| (v.id.as_str(), v.point()))
            .collect();
        let mut remap: std::collections::HashMap<String, String> = net
            .vertices
            .iter()
            .map(|v| (v.id.clone(), v.id.clone()))
            .collect();
        let resolve = |id: &str, map: &std::collections::HashMap<String, String>| {
            let mut cur = id;
            for _ in 0..net.vertices.len() {
                match map.get(cur) {
                    Some(next) if next != cur => cur = next.as_str(),
                    _ => break,
                }
            }
            cur.to_string()
        };
        let mut clean_edges = Vec::with_capacity(net.edges.len());
        for mut edge in net.edges {
            let a = resolve(&edge.from, &remap);
            let b = resolve(&edge.to, &remap);
            let (Some(&pa), Some(&pb)) = (by_id.get(a.as_str()), by_id.get(b.as_str())) else {
                return None;
            };
            let chord = (pb - pa).length();
            let span = chord
                .max(edge.c1.map_or(0., |c| (c - pa).length()))
                .max(edge.c2.map_or(0., |c| (c - pb).length()));
            if chord <= 1e-4 && span <= 4.0 {
                if a != b {
                    remap.insert(b, a);
                }
                continue;
            }
            edge.from = a;
            edge.to = b;
            clean_edges.push(edge);
        }
        if clean_edges.is_empty() {
            return None;
        }
        let used: std::collections::HashSet<&str> = clean_edges
            .iter()
            .flat_map(|e| [e.from.as_str(), e.to.as_str()])
            .collect();
        net.vertices.retain(|v| used.contains(v.id.as_str()));
        net.edges = clean_edges;
        Some(net)
    }

    fn guide_network_for_brush(
        &self,
        node: &Node,
        change: &Value,
    ) -> Option<crate::scene::Network> {
        let fig_type = str_of(change, "type").unwrap_or("");
        if fig_type == "VECTOR" {
            let vd = change.get("vectorData")?;
            let blob_id = vd.get("vectorNetworkBlob").and_then(Value::as_u64)?;
            if let Some(net) = &node.network
                && net.vertices.len() <= 4096
                && net.edges.len() <= 4096
            {
                return Self::sanitize_brush_guide((**net).clone());
            }
            let scale = vd
                .get("normalizedSize")
                .map(|size| {
                    (
                        positive_axis_scale(node.width, f64_of(Some(size), "x")),
                        positive_axis_scale(node.height, f64_of(Some(size), "y")),
                    )
                })
                .unwrap_or((1., 1.));
            let blob = self.kiwi_blob(blob_id)?;
            let decoded =
                crate::fig_geometry::decode_network_stroke(blob, scale.0, scale.1).ok()?;
            if let Some(net) = decoded.network
                && net.vertices.len() <= 4096
                && net.edges.len() <= 4096
            {
                return Self::sanitize_brush_guide(net);
            }
            if let Some(geom) = decoded.vector_geometry
                && let Ok((_, stroke_path)) = geom.paths()
            {
                return Self::path_to_guide_network(&stroke_path, "nonzero")
                    .and_then(Self::sanitize_brush_guide);
            }
            return None;
        }
        if let Some(net) = &node.network
            && net.vertices.len() <= 4096
            && net.edges.len() <= 4096
            && node.children.is_empty()
        {
            return Self::sanitize_brush_guide((**net).clone());
        }
        if matches!(
            node.kind.as_str(),
            "line" | "ellipse" | "rectangle" | "polygon" | "star"
        ) && node.children.is_empty()
        {
            let mut plain = node.clone();
            plain.dynamic_stroke = None;
            plain.vector_brush = None;
            let (_, stroke_path) = plain.paths().ok()?;
            return Self::path_to_guide_network(&stroke_path, "nonzero")
                .and_then(Self::sanitize_brush_guide);
        }
        None
    }

    fn try_parametric_brush_stroke(
        &self,
        node: &mut Node,
        change: &Value,
        brush_node: &Node,
        brush_record: &Value,
    ) -> Option<Vec<Node>> {
        if node.strokes.len() != 1
            || !node.children.is_empty()
            || node.mask
            || node.boolean_operation.is_some()
            || change.get("inheritFillStyleID").is_some()
        {
            return None;
        }
        let btype = str_of(brush_record, "brushType")?;
        if !matches!(btype, "STRETCH" | "SCATTER") {
            return None;
        }
        let source = self.brush_source_network(brush_node, brush_record)?;
        let guide = self.guide_network_for_brush(node, change)?;
        let stroke = &node.strokes[0];
        if !stroke.visible || stroke.width <= 0. {
            return None;
        }
        let width = stroke.width.clamp(0.001, 10000.);
        let seed = change
            .get("strokeSeed")
            .and_then(Value::as_u64)
            .map(|v| (v ^ (v >> 32)) as u32)
            .unwrap_or(1);
        let direction = match change
            .get("stretchStrokeSettings")
            .and_then(|s| str_of(s, "orientation"))
            .or_else(|| {
                brush_record
                    .get("stretchStrokeSettings")
                    .and_then(|s| str_of(s, "orientation"))
            }) {
            Some("REVERSE") => Some("backward".into()),
            Some("FORWARD") => Some("forward".into()),
            _ => None,
        };
        let brush = if btype == "STRETCH" {
            crate::vector_brush::VectorBrush {
                source,
                mode: "stretch".into(),
                direction,
                width,
                spacing: 24.,
                seed,
                rotation: 0.,
                rotation_variance: 0.,
                scale_variance: 0.,
                scatter: 0.,
                follow_tangent: true,
                source_bounds: None,
                layers: Vec::new(),
                tilt_angle: 0.,
                tilt_scale: 0.,
                tilt_samples: Vec::new(),
            }
        } else {
            let settings = change
                .get("scatterStrokeSettings")
                .or_else(|| brush_record.get("scatterStrokeSettings"));
            let raw_gap = f64_of(settings, "gap");
            let gap = if raw_gap > 0. { raw_gap } else { 0.5 };
            let spacing = (width * gap).clamp(0.001, 1e7);
            let scatter = (width * f64_of(settings, "wiggle").max(0.)).clamp(0., 10000.);
            let rotation = f64_of(settings, "rotation")
                .to_radians()
                .clamp(-std::f64::consts::TAU, std::f64::consts::TAU);
            let rotation_variance = f64_of(settings, "angularJitter")
                .abs()
                .to_radians()
                .clamp(0., std::f64::consts::TAU);
            let scale_variance = f64_of(settings, "sizeJitter").clamp(0., 0.99);
            crate::vector_brush::VectorBrush {
                source,
                mode: "scatter".into(),
                direction,
                width,
                spacing,
                seed,
                rotation,
                rotation_variance,
                scale_variance,
                scatter,
                follow_tangent: true,
                source_bounds: None,
                layers: Vec::new(),
                tilt_angle: 0.,
                tilt_scale: 0.,
                tilt_samples: Vec::new(),
            }
        };
        if brush.validate().is_err()
            || crate::vector_brush::node_paths(
                &guide,
                &brush,
                &stroke.width_profile,
                node.dynamic_stroke.as_deref(),
                stroke.width,
            )
            .is_err()
        {
            return None;
        }
        let mut hidden_stroke = node.strokes.remove(0);
        hidden_stroke.visible = false;
        let brush_paint = hidden_stroke.paint.clone();
        if node.fills.is_empty()
            && matches!(
                node.kind.as_str(),
                "vector" | "line" | "ellipse" | "rectangle" | "polygon" | "star"
            )
        {
            node.kind = "vector".into();
            node.radii = [0.; 4];
            node.smoothing = 0.;
            node.arc = None;
            node.corner_radius = 0.;
            node.fills = vec![brush_paint];
            node.strokes = vec![hidden_stroke];
            node.network = Some(guide.into());
            node.vector_geometry = None;
            node.vector_brush = Some(Box::new(brush));
            return Some(Vec::new());
        }
        let dyn_stroke = node.dynamic_stroke.take();
        let mut fill = crate::facet::sample_node(&format!("{}:brush-fill", node.id), &node.kind);
        fill.name = "Original fill".into();
        fill.width = node.width;
        fill.height = node.height;
        fill.radii = node.radii;
        fill.smoothing = node.smoothing;
        fill.arc = node.arc;
        fill.points = node.points;
        fill.inner_radius = node.inner_radius;
        fill.corner_radius = node.corner_radius;
        fill.fills = std::mem::take(&mut node.fills);
        fill.network = node.network.take();
        fill.vector_geometry = node.vector_geometry.take();

        let mut stroke_child =
            crate::facet::sample_node(&format!("{}:brush-stroke", node.id), "vector");
        stroke_child.name = brush_node.name.clone();
        if stroke_child.name.is_empty() {
            stroke_child.name = "Brush stroke".into();
        }
        stroke_child.width = node.width;
        stroke_child.height = node.height;
        stroke_child.fills = vec![brush_paint];
        stroke_child.strokes = vec![hidden_stroke];
        stroke_child.network = Some(guide.into());
        stroke_child.vector_brush = Some(Box::new(brush));
        stroke_child.dynamic_stroke = dyn_stroke;

        node.kind = "group".into();
        node.radii = [0.; 4];
        node.smoothing = 0.;
        node.arc = None;
        node.corner_radius = 0.;
        node.children.push(fill.id.clone());
        node.children.push(stroke_child.id.clone());
        Some(vec![fill, stroke_child])
    }

    fn stroke_override_paints(
        &self,
        style_id: u64,
        defaults: &[Paint],
        change: &Value,
        notes: &mut Vec<String>,
    ) -> Vec<Paint> {
        if style_id == 0 {
            return defaults.to_vec();
        }
        let Some(table) = change
            .get("vectorData")
            .and_then(|vd| vd.get("styleOverrideTable"))
            .and_then(Value::as_array)
        else {
            return defaults.to_vec();
        };
        let Some(def) = table
            .iter()
            .find(|entry| entry.get("styleID").and_then(Value::as_u64) == Some(style_id))
        else {
            return defaults.to_vec();
        };
        for field in ["strokePaints", "fillPaints"] {
            if let Some(arr) = def
                .get(field)
                .and_then(Value::as_array)
                .filter(|a| !a.is_empty())
            {
                let resolved: Vec<Paint> =
                    arr.iter().filter_map(|p| self.paint(p, notes)).collect();
                if !resolved.is_empty() {
                    return resolved;
                }
            }
        }
        defaults.to_vec()
    }

    fn bake_brush_stroke(
        &self,
        node: &mut Node,
        change: &Value,
        notes: &mut Vec<String>,
    ) -> Option<(Option<Node>, Vec<(Node, bool)>)> {
        let reference = guid_string(change.get("strokeBrushGuid")?);
        if node.strokes.is_empty() {
            return None;
        }
        let paints: Vec<_> = std::mem::take(&mut node.strokes)
            .into_iter()
            .map(|s| s.paint)
            .collect();
        let vector_leaf = node.kind == "vector"
            && node.children.is_empty()
            && change.get("inheritFillStyleID").is_none();
        let container = matches!(node.kind.as_str(), "frame" | "group" | "section");
        if !(vector_leaf || container)
            || (node.mask && node.mask_type.as_deref() == Some("outline"))
        {
            notes.push(format!(
                "Brush on {:?} ({reference}) has no usable outline; ordinary fills were kept",
                node.name
            ));
            return None;
        }
        let Some(entries) = change
            .get("strokeGeometry")
            .and_then(Value::as_array)
            .filter(|e| !e.is_empty())
        else {
            notes.push(format!(
                "Brush on {:?} ({reference}) has no usable outline; ordinary fills were kept",
                node.name
            ));
            return None;
        };
        let all_zero_style = entries
            .iter()
            .all(|e| e.get("styleID").and_then(Value::as_u64).unwrap_or(0) == 0);
        let mut pieces: Vec<(crate::vector_geometry::VectorGeometry, Vec<Paint>)> = Vec::new();
        if all_zero_style
            && let Ok((fill, rule)) = self.baked_geometry(entries)
            && !fill.commands.is_empty()
            && let Ok(geom) = crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
        {
            pieces.push((geom, paints.clone()));
        } else {
            for entry in entries {
                let style_id = entry.get("styleID").and_then(Value::as_u64).unwrap_or(0);
                if let Ok((fill, rule)) = self.baked_geometry(std::slice::from_ref(entry))
                    && !fill.commands.is_empty()
                    && let Ok(geom) =
                        crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
                {
                    let entry_paints =
                        self.stroke_override_paints(style_id, &paints, change, notes);
                    pieces.push((geom, entry_paints));
                }
            }
        }
        if pieces.is_empty() {
            notes.push(format!(
                "Brush on {:?} ({reference}) has no usable outline; ordinary fills were kept",
                node.name
            ));
            return None;
        }
        notes.push(format!(
            "Brush on {:?} ({reference}) was imported as its editable outline",
            node.name
        ));
        if pieces.len() == 1 && vector_leaf && node.fills.is_empty() && !node.clip {
            let (outline, entry_paints) = pieces.pop().unwrap();
            node.dynamic_stroke = None;
            node.fills = entry_paints;
            node.vector_geometry = Some(outline.into());
            node.network = None;
            return None;
        }
        let fill = vector_leaf.then(|| {
            let mut fill = crate::facet::sample_node(&format!("{}:brush-fill", node.id), "vector");
            fill.name = "Original fill".into();
            fill.width = node.width;
            fill.height = node.height;
            fill.fills = std::mem::take(&mut node.fills);
            fill.network = node.network.take();
            fill.vector_geometry = node.vector_geometry.take();
            node.dynamic_stroke = None;
            node.kind = "group".into();
            node.children.push(fill.id.clone());
            fill
        });
        let place_outside_clipped_container = container
            && (node.clip
                || node
                    .layout
                    .as_ref()
                    .is_some_and(|l| l.mode != crate::layout::Flow::None))
            && !(node.clip
                && str_of(change, "strokeAlign") == Some("INSIDE")
                && node
                    .layout
                    .as_ref()
                    .is_none_or(|l| l.mode == crate::layout::Flow::None));
        let mut outlines = Vec::with_capacity(pieces.len());
        for (idx, (outline, entry_paints)) in pieces.into_iter().enumerate() {
            let suffix = if idx == 0 {
                format!("{}:brush-outline", node.id)
            } else {
                format!("{}:brush-outline:{idx}", node.id)
            };
            let mut child = crate::facet::sample_node(&suffix, "vector");
            child.name = "Brush outline".into();
            child.width = node.width;
            child.height = node.height;
            child.fills = entry_paints;
            child.vector_geometry = Some(outline.into());
            if place_outside_clipped_container {
                child.transform = node.transform;
                outlines.push((child, true));
            } else {
                node.children.push(child.id.clone());
                outlines.push((child, false));
            }
        }
        Some((fill, outlines))
    }

    /// Text: node-level style plus per-segment runs recovered from
    /// `characterStyleIDs` + `styleOverrideTable` (entries are NodeChange
    /// partials keyed by their own `styleID` field).
    fn import_text(&self, node: &mut Node, change: &Value, untranslated: &mut Vec<String>) {
        let td = change.get("textData").cloned().unwrap_or(Value::Null);
        node.text = str_of(&td, "characters").unwrap_or_default().into();
        let font_size = change
            .get("fontSize")
            .and_then(Value::as_f64)
            .unwrap_or(16.);
        node.font_size = font_size.max(1.);
        let mut style = crate::font::TextStyle {
            wrap: str_of(change, "textAutoResize") != Some("WIDTH_AND_HEIGHT"),
            ..Default::default()
        };
        apply_fig_text_flow(&mut style, change, untranslated);
        style.paragraph_spacing = change
            .get("paragraphSpacing")
            .and_then(Value::as_f64)
            .unwrap_or(0.);
        style.paragraph_indent = change
            .get("paragraphIndent")
            .and_then(Value::as_f64)
            .unwrap_or(0.);
        style.list_spacing = change
            .get("listSpacing")
            .and_then(Value::as_f64)
            .filter(|value| (0. ..=10000.).contains(value));
        style.align = match str_of(change, "textAlignHorizontal") {
            Some("CENTER") => "center",
            Some("RIGHT") => "end",
            Some("JUSTIFIED") => "justify",
            _ => "start",
        }
        .into();
        if let Some(font_name) = change.get("fontName") {
            if let Some(weight) = str_of(font_name, "style").and_then(style_weight) {
                style.weight = weight;
            }
            // the kernel only resolves fonts registered as resources; keep
            // the original family visible for later matching
            let family = str_of(font_name, "family").unwrap_or_default();
            if !family.is_empty() {
                untranslated.push(format!("fontName.family={family}"));
            }
        }
        if let Some(lh) = change.get("lineHeight") {
            match line_height_multiplier(lh, node.font_size) {
                Some(m) if m.is_finite() => {
                    if !(0.1..=10.).contains(&m) {
                        untranslated.push(format!("lineHeight={lh}"));
                    }
                    style.line_height = m.clamp(0.1, 10.);
                    if str_of(lh, "units") == Some("PIXELS") {
                        style.line_height_pixels = lh["value"]
                            .as_f64()
                            .filter(|value| (0.1..=40960.).contains(value));
                    }
                    if has_fig_automatic_line_height(change, node.font_size) {
                        style.line_height_auto = true;
                        style.line_box_baseline = "figma-font-metrics".into();
                    } else {
                        // Explicit PIXELS, PERCENT, and RAW boxes use the same
                        // centered half-leading as a Figma pixel line box.
                        // Auto stays on the rounded font line box above.
                        style.line_box_baseline = "figma-pixel-leading".into();
                    }
                }
                _ => untranslated.push(format!("lineHeight={lh}")),
            }
        }
        if let Some(ls) = change.get("letterSpacing") {
            match letter_spacing_px(ls, node.font_size) {
                Some(px) => style.letter_spacing = px,
                None => untranslated.push(format!("letterSpacing={ls}")),
            }
        }
        match text_case_of(str_of(change, "textCase")) {
            Some(case) => style.text_case = case,
            None if str_of(change, "textCase").is_some() => {
                untranslated.push(format!(
                    "textCase={}",
                    str_of(change, "textCase").unwrap_or_default()
                ));
            }
            _ => {}
        }
        // TOP is the kernel default. CENTER/BOTTOM are schema 20 and already drawn.
        match str_of(change, "textAlignVertical") {
            None | Some("TOP") => {}
            Some("CENTER") => style.vertical_align = "center".into(),
            Some("BOTTOM") => style.vertical_align = "bottom".into(),
            Some(other) => untranslated.push(format!("textAlignVertical={other}")),
        }
        // 21 号/23 号 C1 font_features: native fontVariant* fields and toggled
        // OpenType features map directly onto the kernel's harfbuzz-syntax list.
        let push_feature = |features: &mut Vec<String>, tag: &str, on: bool| {
            let off = format!("-{tag}");
            features.retain(|f| f != tag && f != &off);
            features.push(if on { tag.into() } else { off });
        };
        for (field, tags) in [
            ("fontVariantCommonLigatures", &["liga", "clig"][..]),
            ("fontVariantContextualLigatures", &["calt"][..]),
            ("fontVariantDiscretionaryLigatures", &["dlig"][..]),
            ("fontVariantHistoricalLigatures", &["hlig"][..]),
            ("fontVariantOrdinal", &["ordn"][..]),
            ("fontVariantSlashedZero", &["zero"][..]),
        ] {
            if let Some(enabled) = change.get(field).and_then(Value::as_bool) {
                for &tag in tags {
                    push_feature(&mut style.features, tag, enabled);
                }
            }
        }
        match str_of(change, "fontVariantNumericFigure") {
            Some("LINING") => push_feature(&mut style.features, "lnum", true),
            Some("OLDSTYLE") => push_feature(&mut style.features, "onum", true),
            _ => {}
        }
        match str_of(change, "fontVariantNumericSpacing") {
            Some("PROPORTIONAL") => push_feature(&mut style.features, "pnum", true),
            Some("TABULAR") => push_feature(&mut style.features, "tnum", true),
            _ => {}
        }
        match str_of(change, "fontVariantNumericFraction") {
            Some("DIAGONAL") => push_feature(&mut style.features, "frac", true),
            Some("STACKED") => push_feature(&mut style.features, "afrc", true),
            _ => {}
        }
        match str_of(change, "fontVariantCaps") {
            Some("SMALL") => push_feature(&mut style.features, "smcp", true),
            Some("ALL_SMALL") => {
                push_feature(&mut style.features, "smcp", true);
                push_feature(&mut style.features, "c2sc", true);
            }
            Some("PETITE") => push_feature(&mut style.features, "pcap", true),
            Some("ALL_PETITE") => {
                push_feature(&mut style.features, "pcap", true);
                push_feature(&mut style.features, "c2pc", true);
            }
            Some("UNICASE") => push_feature(&mut style.features, "unic", true),
            Some("TITLING") => push_feature(&mut style.features, "titl", true),
            _ => {}
        }
        match str_of(change, "fontVariantPosition") {
            Some("SUB") => push_feature(&mut style.features, "subs", true),
            Some("SUPER") => push_feature(&mut style.features, "sups", true),
            _ => {}
        }
        for (field, on) in [
            ("toggledOnOTFeatures", true),
            ("toggledOffOTFeatures", false),
        ] {
            if let Some(tags) = change.get(field).and_then(Value::as_array) {
                for tag in tags {
                    if let Some(tag) = tag.as_str() {
                        let tag = tag.to_ascii_lowercase();
                        push_feature(&mut style.features, &tag, on);
                    }
                }
            }
        }
        // variable-font axes: FontVariation{axisTag(u32), value} → the
        // kernel's four-char tag + value (the reserved wght axis follows the
        // authored weight instead).
        if let Some(variations) = change.get("fontVariations").and_then(Value::as_array) {
            for variation in variations {
                let Some(value) = variation.get("value").and_then(Value::as_f64) else {
                    continue;
                };
                let tag = variation
                    .get("axisTag")
                    .and_then(Value::as_u64)
                    .map(|bits| {
                        // the axis tag is a big-endian u32 of four ASCII
                        // chars ("wght" = 0x77676874)
                        let bytes = (bits as u32).to_be_bytes();
                        String::from_utf8_lossy(&bytes).to_string()
                    })
                    .or_else(|| {
                        variation
                            .get("axisName")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    });
                if let Some(tag) = tag
                    && tag.len() == 4
                    && tag != "wght"
                {
                    style
                        .variations
                        .push(crate::font::TextVariation { tag, value });
                }
            }
        }
        let named_weight = style.weight;
        let mut weights = weight::WeightSlots::default();
        weights.names.layer = face::Name::parse(&change["fontName"]);
        if let Some(items) = change.get("fontVariations") {
            if let Some((_, Some((slot, value)))) = range_font_variations(items) {
                style.weight = value;
                weights.layer = Some(slot);
            } else if items.as_array().is_some_and(|axes| {
                axes.iter()
                    .any(|a| a["axisTag"] == 0x77676874u32 || a["axisName"] == "wght")
            }) {
                push_note(untranslated, "fontVariations.wght");
            }
        }
        let characters = node.text.clone();
        let base_decoration = str_of(change, "textDecoration");
        let mut runs = if characters.is_empty() {
            Vec::new()
        } else {
            styled_text_runs(
                &td,
                &characters,
                self.display_p3,
                node.font_size,
                base_decoration,
                untranslated,
                &mut weights,
            )
        };
        if weights.layer.is_some() {
            // An explicit replacement without wght uses the named instance
            // weight. Only a missing vector inherits the layer override.
            for run in &mut runs {
                if run.variations.is_some() && run.weight.is_none() {
                    run.weight = Some(named_weight);
                }
            }
        }
        // Node-level decoration applies across the whole string when there are
        // no per-character overrides; when overrides exist, `styled_text_runs`
        // already inherited `base_decoration` onto un-overridden segments and
        // filled `styleID == 0` character gaps.
        if !characters.is_empty() && runs.is_empty() {
            if matches!(base_decoration, Some("UNDERLINE" | "STRIKETHROUGH")) {
                let underline = base_decoration == Some("UNDERLINE");
                runs.push(crate::font::TextRun {
                    underline,
                    strikethrough: !underline,
                    start: 0,
                    end: characters.encode_utf16().count(),
                    ..crate::font::TextRun::default()
                });
            }
        }
        apply_fig_text_lists(
            &mut style,
            &mut runs,
            &characters,
            &td,
            change,
            untranslated,
        );
        node.text_runs = runs.into();
        node.text_style = Some(style.into());
        if !weights.names.empty()
            && serde_json::to_vec(&weights.names).is_ok_and(|raw| raw.len() > 64 * 1024)
        {
            weights.names.ranges.clear();
            push_note(
                untranslated,
                "font name range storage limit; keep source FIG",
            );
        }
        weights.store(node);
    }
}

/// Per-segment runs recovered from a kiwi `textData` payload
/// (`characterStyleIDs` + `styleOverrideTable`), shared by TEXT/TABLE_CELL
/// nodes and STICKY boards: whiteboard stickies carry the same per-segment
/// style fields on their textData. Runs merge adjacent characters that share
/// one style id; entries are NodeChange partials keyed by `styleID`. Keys
/// with no kernel home are reported instead of vanishing.
pub(crate) fn styled_text_runs(
    td: &Value,
    characters: &str,
    display_p3: bool,
    font_size: f64,
    base_decoration: Option<&str>,
    untranslated: &mut Vec<String>,
    weights: &mut weight::WeightSlots,
) -> Vec<crate::font::TextRun> {
    let style_ids = text_indices::utf16_ids(
        characters,
        td.get("characterStyleIDs")
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice),
    );
    let empty_table = Vec::new();
    let table = td
        .get("styleOverrideTable")
        .and_then(Value::as_array)
        .unwrap_or(&empty_table);
    let entry_of = |id: &Value| -> Option<&Value> {
        let id = id.as_u64()?;
        if id == 0 {
            return None;
        }
        table
            .iter()
            .find(|e| e.get("styleID").and_then(Value::as_u64) == Some(id))
    };
    let mut runs = Vec::new();
    let mut dropped: Vec<String> = Vec::new();
    let mut utf16 = 0usize;
    use unicode_segmentation::UnicodeSegmentation;
    let mut graphemes = characters.graphemes(true).peekable();
    while let Some(g) = graphemes.next() {
        let len: usize = g.encode_utf16().count();
        let entry = style_ids.get(utf16).and_then(entry_of);
        if entry.is_none() {
            utf16 += len;
            continue;
        }
        let start = utf16;
        let mut end = utf16 + len;
        // extend the run while subsequent graphemes share the same style id
        while let Some(next) = graphemes.peek() {
            let next_len: usize = next.encode_utf16().count();
            let next_id = style_ids.get(end);
            let cur_id = style_ids.get(start);
            if next_id.is_some() && next_id == cur_id {
                end += next_len;
                graphemes.next();
            } else {
                break;
            }
        }
        utf16 = end;
        let entry = entry.expect("checked");
        if let Some(name) = face::Name::parse(&entry["fontName"])
            && style_ids
                .get(start..end)
                .is_some_and(|ids| ids.iter().all(|v| v == &ids[0]))
        {
            weights.names.ranges.push((start, end, name));
        }
        let variations = entry.get("fontVariations").and_then(|items| {
            // A UTF-16 style change inside a grapheme cannot become a
            // whole-grapheme axis override.
            let axes = style_ids
                .get(start..end)
                .filter(|ids| ids.iter().all(|v| v == &ids[0]))
                .and_then(|_| range_font_variations(items));
            if axes.is_none() {
                dropped.push("fontVariations".into());
            }
            axes
        });
        let (axes, axis_weight) = match variations {
            Some((axes, weight)) => (Some(axes), weight),
            None => (None, None),
        };
        let run_style = entry.get("fontName").and_then(|f| str_of(f, "style"));
        let mut run = crate::font::TextRun {
            variations: axes,
            features: None,
            paragraph: None,
            text_case: text_case_of(str_of(entry, "textCase")),
            color: None,
            underline: false,
            italic: run_style.is_some_and(style_italic),
            strikethrough: false,
            link: None,
            start,
            end,
            font_id: None,
            font_size: None,
            weight: None,
            letter_spacing: None,
            line_height: None,
        };
        if let Some(size) = entry.get("fontSize").and_then(Value::as_f64) {
            run.font_size = Some(size.max(1.));
        }
        if let Some(weight) = run_style.and_then(style_weight) {
            run.weight = Some(weight);
        }
        if let Some((slot, value)) = axis_weight {
            run.weight = Some(value);
            weights.ranges.push([start, end, slot]);
        }
        if let Some(paint) = entry
            .get("fillPaints")
            .and_then(Value::as_array)
            .and_then(|ps| ps.first())
            && let Some(color) = paint.get("color")
        {
            let mut color = color.clone();
            color["a"] = Value::from(
                alpha_of(Some(&color)) * paint.get("opacity").and_then(Value::as_f64).unwrap_or(1.),
            );
            run.color = Some(fig_color(&color, display_p3, alpha_of(Some(&color))));
        }
        match str_of(entry, "textDecoration").or(base_decoration) {
            Some("UNDERLINE") => run.underline = true,
            Some("STRIKETHROUGH") => run.strikethrough = true,
            _ => {}
        }
        let metric_size = run.font_size.unwrap_or(font_size).max(1.);
        if let Some(v) = entry.get("lineHeight").filter(|v| !v.is_null()) {
            match line_height_multiplier(v, metric_size) {
                Some(multiplier) if (0.1..=10.).contains(&multiplier) => {
                    run.line_height = Some(multiplier)
                }
                _ => dropped.push(format!("lineHeight={v}")),
            }
        }
        if let Some(v) = entry.get("letterSpacing").filter(|v| !v.is_null()) {
            match letter_spacing_px(v, metric_size) {
                Some(pixels) if pixels.is_finite() && pixels.abs() <= 1000. => {
                    run.letter_spacing = Some(pixels)
                }
                _ => dropped.push(format!("letterSpacing={v}")),
            }
        }
        // keys with no kernel home must not vanish
        if let Some(v) = entry.get("textAlignHorizontal").filter(|v| !v.is_null()) {
            dropped.push(format!("textAlignHorizontal={v}"));
        }
        if let Some(case) = str_of(entry, "textCase").filter(|c| !TEXT_CASES.contains(c)) {
            dropped.push(format!("textCase={case}"));
        }
        let has_run_ot = entry.get("toggledOnOTFeatures").is_some()
            || entry.get("toggledOffOTFeatures").is_some()
            || entry.get("fontVariantCommonLigatures").is_some()
            || entry.get("fontVariantContextualLigatures").is_some()
            || entry.get("fontVariantDiscretionaryLigatures").is_some()
            || entry.get("fontVariantHistoricalLigatures").is_some()
            || entry.get("fontVariantOrdinal").is_some()
            || entry.get("fontVariantSlashedZero").is_some()
            || entry.get("fontVariantNumericFigure").is_some()
            || entry.get("fontVariantNumericSpacing").is_some()
            || entry.get("fontVariantNumericFraction").is_some()
            || entry.get("fontVariantCaps").is_some()
            || entry.get("fontVariantPosition").is_some();
        if has_run_ot {
            if style_ids
                .get(start..end)
                .is_some_and(|ids| ids.iter().all(|v| v == &ids[0]))
            {
                let mut run_features: Vec<String> = Vec::new();
                let mut explicit_clear = false;
                let mut valid_ot = true;
                let mut add_run_feat = |tag: &str, on: bool, valid: &mut bool| {
                    let off = format!("-{tag}");
                    run_features.retain(|f| f != tag && f != &off);
                    let feat = if on { tag.to_owned() } else { off };
                    if feat.parse::<futureox_design_text::Feature>().is_ok() {
                        run_features.push(feat);
                    } else {
                        *valid = false;
                    }
                };
                for (field, tags) in [
                    ("fontVariantCommonLigatures", &["liga", "clig"][..]),
                    ("fontVariantContextualLigatures", &["calt"][..]),
                    ("fontVariantDiscretionaryLigatures", &["dlig"][..]),
                    ("fontVariantHistoricalLigatures", &["hlig"][..]),
                    ("fontVariantOrdinal", &["ordn"][..]),
                    ("fontVariantSlashedZero", &["zero"][..]),
                ] {
                    if let Some(v) = entry.get(field) {
                        if let Some(enabled) = v.as_bool() {
                            for &tag in tags {
                                add_run_feat(tag, enabled, &mut valid_ot);
                            }
                        } else if !v.is_null() {
                            valid_ot = false;
                        }
                    }
                }
                match str_of(entry, "fontVariantNumericFigure") {
                    Some("NORMAL") => explicit_clear = true,
                    Some("LINING") => add_run_feat("lnum", true, &mut valid_ot),
                    Some("OLDSTYLE") => add_run_feat("onum", true, &mut valid_ot),
                    Some(_) => valid_ot = false,
                    None => {}
                }
                match str_of(entry, "fontVariantNumericSpacing") {
                    Some("NORMAL") => explicit_clear = true,
                    Some("PROPORTIONAL") => add_run_feat("pnum", true, &mut valid_ot),
                    Some("TABULAR") => add_run_feat("tnum", true, &mut valid_ot),
                    Some(_) => valid_ot = false,
                    None => {}
                }
                match str_of(entry, "fontVariantNumericFraction") {
                    Some("NORMAL") => explicit_clear = true,
                    Some("DIAGONAL") => add_run_feat("frac", true, &mut valid_ot),
                    Some("STACKED") => add_run_feat("afrc", true, &mut valid_ot),
                    Some(_) => valid_ot = false,
                    None => {}
                }
                match str_of(entry, "fontVariantCaps") {
                    Some("NORMAL") => explicit_clear = true,
                    Some("SMALL") => add_run_feat("smcp", true, &mut valid_ot),
                    Some("ALL_SMALL") => {
                        add_run_feat("smcp", true, &mut valid_ot);
                        add_run_feat("c2sc", true, &mut valid_ot);
                    }
                    Some("PETITE") => add_run_feat("pcap", true, &mut valid_ot),
                    Some("ALL_PETITE") => {
                        add_run_feat("pcap", true, &mut valid_ot);
                        add_run_feat("c2pc", true, &mut valid_ot);
                    }
                    Some("UNICASE") => add_run_feat("unic", true, &mut valid_ot),
                    Some("TITLING") => add_run_feat("titl", true, &mut valid_ot),
                    Some(_) => valid_ot = false,
                    None => {}
                }
                match str_of(entry, "fontVariantPosition") {
                    Some("NORMAL") => explicit_clear = true,
                    Some("SUB") => add_run_feat("subs", true, &mut valid_ot),
                    Some("SUPER") => add_run_feat("sups", true, &mut valid_ot),
                    Some(_) => valid_ot = false,
                    None => {}
                }
                for (field, on) in [
                    ("toggledOnOTFeatures", true),
                    ("toggledOffOTFeatures", false),
                ] {
                    if let Some(tags) = entry.get(field) {
                        if let Some(arr) = tags.as_array() {
                            for tag in arr {
                                if let Some(s) = tag.as_str() {
                                    let low = s.to_ascii_lowercase();
                                    add_run_feat(&low, on, &mut valid_ot);
                                } else {
                                    valid_ot = false;
                                }
                            }
                        } else {
                            valid_ot = false;
                        }
                    }
                }
                if valid_ot && run_features.len() <= 16 {
                    if !run_features.is_empty() || explicit_clear {
                        run.features = Some(run_features);
                    }
                } else {
                    dropped.push("openTypeFeatures".into());
                }
            } else {
                dropped.push("openTypeFeatures".into());
            }
        }
        runs.push(run);
    }
    if !runs.is_empty() && matches!(base_decoration, Some("UNDERLINE" | "STRIKETHROUGH")) {
        let underline = base_decoration == Some("UNDERLINE");
        let total_utf16 = utf16;
        let mut with_gaps = Vec::with_capacity(runs.len() * 2 + 1);
        let mut cursor = 0usize;
        for run in runs {
            if cursor < run.start {
                with_gaps.push(crate::font::TextRun {
                    underline,
                    strikethrough: !underline,
                    start: cursor,
                    end: run.start,
                    ..crate::font::TextRun::default()
                });
            }
            cursor = run.end;
            with_gaps.push(run);
        }
        if cursor < total_utf16 {
            with_gaps.push(crate::font::TextRun {
                underline,
                strikethrough: !underline,
                start: cursor,
                end: total_utf16,
                ..crate::font::TextRun::default()
            });
        }
        runs = with_gaps;
    }
    if !dropped.is_empty() {
        let mut seen: Vec<&String> = Vec::new();
        for d in &dropped {
            if !seen.contains(&d) {
                seen.push(d);
            }
        }
        untranslated.push(format!(
            "textSegments[{}]",
            seen.into_iter().cloned().collect::<Vec<_>>().join(",")
        ));
    }
    runs
}

/// A range may replace all inherited axes, including with an empty list.
/// Keep malformed records out of the replacement path.
fn range_font_variations(
    items: &Value,
) -> Option<(Vec<crate::font::TextVariation>, Option<(usize, f32)>)> {
    let items = items.as_array().filter(|v| v.len() <= 17)?;
    let mut axes: Vec<_> = items
        .iter()
        .map(|item| {
            let tag = if let Some(raw) = item.get("axisTag") {
                let bytes = u32::try_from(raw.as_u64()?).ok()?.to_be_bytes();
                std::str::from_utf8(&bytes).ok()?.to_owned()
            } else {
                item.get("axisName")?
                    .as_str()
                    .filter(|v| v.len() == 4)?
                    .to_owned()
            };
            Some(crate::font::TextVariation {
                tag,
                value: item.get("value")?.as_f64()?,
            })
        })
        .collect::<Option<_>>()?;
    let weight = if let Some(slot) = axes.iter().position(|axis| axis.tag == "wght") {
        let value = axes.remove(slot).value;
        if !(1. ..=1000.).contains(&value) {
            return None;
        }
        Some((slot, value as f32))
    } else {
        None
    };
    crate::font::valid_run_variations(&axes).then_some((axes, weight))
}

fn push_note(notes: &mut Vec<String>, message: &str) {
    if notes.iter().all(|note| note != message) {
        notes.push(message.to_owned());
    }
}

fn paragraph_byte_ranges(text: &str) -> Vec<std::ops::Range<usize>> {
    let mut paragraphs = Vec::new();
    let mut start = 0usize;
    for (byte, character) in text.char_indices() {
        if matches!(character, '\n' | '\r' | '\u{2028}' | '\u{2029}') {
            if character == '\n' && byte > 0 && text.as_bytes()[byte - 1] == b'\r' {
                start = byte + 1;
                continue;
            }
            paragraphs.push(start..byte);
            start = byte + character.len_utf8();
        }
    }
    paragraphs.push(start..text.len());
    paragraphs
}

fn utf16_prefix(text: &str, byte: usize) -> usize {
    text.get(..byte)
        .map(|prefix| prefix.encode_utf16().count())
        .unwrap_or(0)
}

fn indentation_level(value: &Value, notes: &mut Vec<String>) -> u8 {
    let Some(level) = value.get("indentationLevel").and_then(Value::as_i64) else {
        if value.get("indentationLevel").is_some() {
            push_note(notes, "indentationLevel is not an integer and was ignored");
        }
        return 0;
    };
    if (0..=4).contains(&level) {
        return level as u8;
    }
    push_note(
        notes,
        &format!(
            "indentationLevel={level} is outside 0..=4; the list uses the nearest supported level"
        ),
    );
    level.clamp(0, 4) as u8
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FigListKind {
    Plain,
    Bullet,
    Ordered,
}

fn line_list_kind(line_type: &str, notes: &mut Vec<String>) -> FigListKind {
    match line_type {
        "PLAIN" => FigListKind::Plain,
        "ORDERED_LIST" => FigListKind::Ordered,
        "UNORDERED_LIST" => FigListKind::Bullet,
        "CHECKLIST" => {
            push_note(
                notes,
                "lineType=CHECKLIST is not drawn; checked state was not imported",
            );
            FigListKind::Plain
        }
        other => {
            push_note(notes, &format!("lineType={other} is not applied"));
            FigListKind::Plain
        }
    }
}

fn listed_paragraph(
    style: &crate::font::TextStyle,
    list: &str,
    level: u8,
) -> crate::font::TextParagraph {
    crate::font::TextParagraph {
        align: style.align.clone(),
        spacing: style.paragraph_spacing,
        indent: style.paragraph_indent,
        list: list.into(),
        list_level: (level > 0).then_some(level),
        ..crate::font::TextParagraph::default()
    }
}

fn attach_paragraph(
    runs: &mut Vec<crate::font::TextRun>,
    start: usize,
    end: usize,
    paragraph: crate::font::TextParagraph,
) {
    if start >= end {
        return;
    }
    runs.sort_by_key(|run| run.start);
    if let Some(index) = runs
        .iter()
        .position(|run| run.start <= start && start < run.end)
    {
        if runs[index].start == start {
            if runs[index].paragraph.is_none() {
                runs[index].paragraph = Some(paragraph);
            }
            return;
        }
        let mut right = runs[index].clone();
        runs[index].end = start;
        right.start = start;
        right.paragraph = Some(paragraph);
        runs.insert(index + 1, right);
        return;
    }
    let next = runs
        .iter()
        .find(|run| run.start > start)
        .map(|run| run.start)
        .unwrap_or(end);
    let run_end = next.min(end);
    if run_end > start {
        runs.push(crate::font::TextRun {
            paragraph: Some(paragraph),
            start,
            end: run_end,
            ..crate::font::TextRun::default()
        });
        runs.sort_by_key(|run| run.start);
    }
}

fn paragraph_coverage(text: &str, range: std::ops::Range<usize>) -> Option<(usize, usize)> {
    let start = utf16_prefix(text, range.start);
    if range.end > range.start {
        let end = utf16_prefix(text, range.end);
        return (end > start).then_some((start, end));
    }
    let next = text.get(range.start..)?.chars().next()?;
    let end = start + next.len_utf16();
    (end > start).then_some((start, end))
}

fn apply_line_lists(
    style: &mut crate::font::TextStyle,
    runs: &mut Vec<crate::font::TextRun>,
    characters: &str,
    text_data: &Value,
    change: &Value,
    notes: &mut Vec<String>,
) {
    let lines = text_data.get("lines").and_then(Value::as_array);
    if text_data.get("lines").is_some() && lines.is_none() {
        push_note(notes, "textData.lines is not an array and was not applied");
    }
    if let Some(lines) = lines.filter(|lines| !lines.is_empty()) {
        let paragraphs = paragraph_byte_ranges(characters);
        if lines.len() != paragraphs.len() {
            push_note(
                notes,
                &format!(
                    "textData.lines ({}) does not match paragraphs ({}); list styles were not applied",
                    lines.len(),
                    paragraphs.len()
                ),
            );
            return;
        }
        let mut items = Vec::with_capacity(lines.len());
        for (index, line) in lines.iter().enumerate() {
            let kind = line_list_kind(str_of(line, "lineType").unwrap_or("PLAIN"), notes);
            if kind == FigListKind::Ordered
                && line
                    .get("listStartOffset")
                    .and_then(Value::as_i64)
                    .is_some_and(|offset| offset != 0)
            {
                let offset = line
                    .get("listStartOffset")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                push_note(
                    notes,
                    &format!("listStartOffset={offset} is not applied; ordered items start at 1"),
                );
            }
            if kind == FigListKind::Ordered
                && bool_of(line, "isFirstLineOfList") == Some(true)
                && index > 0
                && str_of(&lines[index - 1], "lineType") == Some("ORDERED_LIST")
            {
                push_note(
                    notes,
                    "isFirstLineOfList is not applied; ordered numbering continues",
                );
            }
            items.push((kind, indentation_level(line, notes)));
        }
        let executable: Vec<Option<(&str, u8)>> = items
            .iter()
            .map(|(kind, level)| match kind {
                FigListKind::Bullet => Some(("bullet", *level)),
                FigListKind::Ordered => Some(("ordered", *level)),
                FigListKind::Plain => None,
            })
            .collect();
        let listed: Vec<(&str, u8)> = executable.iter().copied().flatten().collect();
        if !listed.is_empty()
            && executable.iter().all(Option::is_some)
            && listed.iter().all(|item| *item == listed[0])
        {
            style.list = listed[0].0.into();
            style.list_level = (listed[0].1 > 0).then_some(listed[0].1);
            return;
        }
        style.list.clear();
        style.list_level = None;
        if listed.is_empty() {
            return;
        }
        for (paragraph, item) in paragraphs.iter().zip(&executable) {
            let Some((kind, level)) = item else { continue };
            let Some((start, end)) = paragraph_coverage(characters, paragraph.clone()) else {
                push_note(notes, "an empty trailing list item was not styled");
                continue;
            };
            attach_paragraph(runs, start, end, listed_paragraph(style, kind, *level));
        }
        return;
    }
    let Some(data) = change.get("textListData") else {
        return;
    };
    let level = indentation_level(data, notes);
    match str_of(data, "bulletType") {
        Some("ORDERED") => {
            style.list = "ordered".into();
            style.list_level = (level > 0).then_some(level);
        }
        Some("UNORDERED") => {
            style.list = "bullet".into();
            style.list_level = (level > 0).then_some(level);
        }
        Some("INDENT") => push_note(
            notes,
            "textListData.bulletType=INDENT is not drawn as a list marker",
        ),
        Some("NO_LIST") | None => {}
        Some(other) => push_note(
            notes,
            &format!("textListData.bulletType={other} is not applied"),
        ),
    }
    if let Some(number) = data.get("lineNumber").and_then(Value::as_i64)
        && number != 0
        && number != 1
    {
        push_note(
            notes,
            &format!("textListData.lineNumber={number} is not applied; ordered items start at 1"),
        );
    }
}

fn valid_text_link(url: &str) -> bool {
    url.len() <= 4096
        && (url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:"))
}

fn attach_link(runs: &mut Vec<crate::font::TextRun>, characters: &str, url: &str) {
    let end = characters.encode_utf16().count();
    if end == 0 {
        return;
    }
    runs.sort_by_key(|run| run.start);
    let mut cursor = 0usize;
    let mut index = 0usize;
    let mut extra = Vec::new();
    while cursor < end {
        if index < runs.len() && runs[index].start <= cursor && cursor < runs[index].end {
            if runs[index].link.is_none() {
                runs[index].link = Some(url.to_owned());
            }
            cursor = runs[index].end;
            index += 1;
            continue;
        }
        if index < runs.len() && runs[index].start < cursor {
            index += 1;
            continue;
        }
        let next = if index < runs.len() {
            runs[index].start
        } else {
            end
        };
        if next <= cursor {
            break;
        }
        extra.push(crate::font::TextRun {
            link: Some(url.to_owned()),
            start: cursor,
            end: next.min(end),
            ..crate::font::TextRun::default()
        });
        cursor = next.min(end);
    }
    runs.extend(extra);
    runs.sort_by_key(|run| run.start);
}

fn apply_hyperlink(
    runs: &mut Vec<crate::font::TextRun>,
    characters: &str,
    change: &Value,
    notes: &mut Vec<String>,
) {
    let Some(link) = change.get("hyperlink") else {
        return;
    };
    if bool_of(link, "openInNewTab") == Some(true) {
        push_note(notes, "hyperlink.openInNewTab is not applied");
    }
    if link.get("guid").is_some() || link.get("cmsTarget").is_some() {
        push_note(notes, "hyperlink target other than a URL was not applied");
    }
    let Some(url) = str_of(link, "url").filter(|url| !url.is_empty()) else {
        if link.get("url").is_some() {
            push_note(notes, "hyperlink.url is empty and was not applied");
        }
        return;
    };
    if !valid_text_link(url) {
        push_note(notes, &format!("hyperlink.url={url} was not applied"));
        return;
    }
    if characters.is_empty() {
        push_note(
            notes,
            &format!("hyperlink.url={url} was not applied to empty text"),
        );
        return;
    }
    attach_link(runs, characters, url);
}

/// FIG schema 106 list lines, layer hyperlinks, maxLines and hangingList.
/// Ordered and unordered lines use the existing list layout. Checklist,
/// maxLines and hanging markers stay explicit compatibility notes.
pub(crate) fn apply_fig_text_lists(
    style: &mut crate::font::TextStyle,
    runs: &mut Vec<crate::font::TextRun>,
    characters: &str,
    text_data: &Value,
    change: &Value,
    notes: &mut Vec<String>,
) {
    apply_line_lists(style, runs, characters, text_data, change, notes);
    apply_hyperlink(runs, characters, change, notes);
    if let Some(value) = change.get("maxLines") {
        match value.as_i64() {
            Some(lines) if (1..=10_000).contains(&lines) && style.truncation == "ending" => {
                style.max_lines = Some(lines as u32);
            }
            Some(lines) if lines > 0 => push_note(
                notes,
                &format!("maxLines={lines} is not applied; the full string stays editable"),
            ),
            Some(lines) if lines < 0 => {
                push_note(notes, &format!("maxLines={lines} is not applied"))
            }
            Some(_) => {
                style.max_lines = None;
            }
            None => push_note(notes, &format!("maxLines={value} is not applied")),
        }
    }
    match bool_of(change, "hangingList") {
        Some(true) => push_note(
            notes,
            "hangingList is not applied; list markers indent the text",
        ),
        Some(false) | None if change.get("hangingList").is_none() => {}
        Some(false) => {}
        None => push_note(notes, "hangingList is not a boolean and was not applied"),
    }
}

struct ParsedFigGridTracks {
    columns: usize,
    fill_rows: bool,
    has_flex_row: bool,
    grid_columns: Vec<GridTrack>,
    grid_rows: Vec<GridTrack>,
    col_ids: Vec<(u64, u64)>,
    row_ids: Vec<(u64, u64)>,
}

fn guid_pair_of(v: Option<&Value>) -> Option<(u64, u64)> {
    let v = v?;
    Some((v.get("sessionID")?.as_u64()?, v.get("localID")?.as_u64()?))
}

fn sorted_fig_entries(entries: &[Value]) -> Vec<&Value> {
    let mut ordered: Vec<(usize, &Value)> = entries.iter().enumerate().collect();
    ordered.sort_by(|(ia, a), (ib, b)| {
        let pa = str_of(a, "position").unwrap_or("");
        let pb = str_of(b, "position").unwrap_or("");
        pa.cmp(pb).then_with(|| ia.cmp(ib))
    });
    ordered.into_iter().map(|(_, v)| v).collect()
}

fn parse_fig_grid_tracks(record: &Value) -> Result<Option<ParsedFigGridTracks>, Error> {
    let col_entries = record
        .get("gridColumns")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let row_entries = record
        .get("gridRows")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let col_sizing = record
        .get("gridColumnsSizing")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let row_sizing = record
        .get("gridRowsSizing")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let (Some(cols), Some(rows), Some(col_sz), Some(row_sz)) =
        (col_entries, row_entries, col_sizing, row_sizing)
    else {
        return Err(layout_unsupported("stackMode", "GRID"));
    };
    if !(1..=64).contains(&cols.len())
        || !(1..=64).contains(&rows.len())
        || col_sz.len() != cols.len()
        || row_sz.len() != rows.len()
    {
        return Err(layout_unsupported("stackMode", "GRID"));
    }
    let valid_bound = |bound: Option<&Value>| -> bool {
        let Some(bound) = bound else {
            return false;
        };
        match str_of(bound, "type") {
            Some("HUG") => true,
            Some("FLEX") => bound
                .get("value")
                .and_then(Value::as_f64)
                .is_some_and(|v| v.is_finite() && (0.01..=1e5).contains(&v)),
            Some("FIXED") => bound
                .get("value")
                .and_then(Value::as_f64)
                .is_some_and(|v| v.is_finite() && (0. ..=1e5).contains(&v)),
            _ => false,
        }
    };
    let valid_tracks = |entries: &[Value]| -> bool {
        entries.iter().all(|entry| {
            let min_s = entry.get("trackSize").and_then(|t| t.get("minSizing"));
            let max_s = entry.get("trackSize").and_then(|t| t.get("maxSizing"));
            valid_bound(min_s) && valid_bound(max_s)
        })
    };
    if !valid_tracks(col_sz) || !valid_tracks(row_sz) {
        return Err(layout_unsupported("stackMode", "GRID"));
    }
    let decode_axis =
        |entries: &[Value], sizing: &[Value]| -> Option<(Vec<GridTrack>, Vec<(u64, u64)>)> {
            let ordered = sorted_fig_entries(entries);
            let mut tracks = Vec::with_capacity(ordered.len());
            let mut ids = Vec::with_capacity(ordered.len());
            for (idx, entry) in ordered.into_iter().enumerate() {
                let gid = guid_pair_of(entry.get("id"));
                ids.push(gid.unwrap_or((u64::MAX, idx as u64)));
                let sz_entry = gid
                    .and_then(|target| {
                        sizing
                            .iter()
                            .find(|s| guid_pair_of(s.get("id")) == Some(target))
                    })
                    .or_else(|| sizing.get(idx))?;
                let min_s = sz_entry.get("trackSize")?.get("minSizing")?;
                let max_s = sz_entry.get("trackSize")?.get("maxSizing")?;
                let min_t = str_of(min_s, "type")?;
                let max_t = str_of(max_s, "type")?;
                let min_v = min_s.get("value").and_then(Value::as_f64).unwrap_or(0.);
                let max_v = max_s.get("value").and_then(Value::as_f64).unwrap_or(0.);
                let track = match (min_t, max_t) {
                    ("HUG", "HUG") => GridTrack::Hug,
                    ("FIXED", "FIXED") if (min_v - max_v).abs() <= 1e-4 => {
                        GridTrack::Fixed { value: max_v }
                    }
                    ("FLEX", "FLEX") if (min_v - max_v).abs() <= 1e-4 => {
                        GridTrack::Flex { value: max_v }
                    }
                    ("HUG", "FLEX") => GridTrack::Flex { value: max_v },
                    ("FIXED", "FLEX") if min_v == 0. => GridTrack::Flex { value: max_v },
                    _ => return None,
                };
                if !track.is_valid() {
                    return None;
                }
                tracks.push(track);
            }
            Some((tracks, ids))
        };
    let Some((col_tracks, col_ids)) = decode_axis(cols, col_sz) else {
        return Ok(None);
    };
    let Some((row_tracks, row_ids)) = decode_axis(rows, row_sz) else {
        return Ok(None);
    };
    let is_uniform_flex = |tracks: &[GridTrack]| -> bool {
        let Some(GridTrack::Flex { value: first }) = tracks.first().copied() else {
            return false;
        };
        tracks
            .iter()
            .all(|t| matches!(t, GridTrack::Flex { value } if (*value - first).abs() <= 1e-6))
    };
    let cols_uniform_flex = is_uniform_flex(&col_tracks);
    let rows_uniform_flex = is_uniform_flex(&row_tracks);
    let rows_uniform_hug = row_tracks.iter().all(|t| matches!(t, GridTrack::Hug));
    let has_flex_row = row_tracks
        .iter()
        .any(|t| matches!(t, GridTrack::Flex { .. }));
    Ok(Some(ParsedFigGridTracks {
        columns: col_tracks.len(),
        fill_rows: rows_uniform_flex,
        has_flex_row,
        grid_columns: if cols_uniform_flex {
            Vec::new()
        } else {
            col_tracks
        },
        grid_rows: if rows_uniform_flex || rows_uniform_hug {
            Vec::new()
        } else {
            row_tracks
        },
        col_ids,
        row_ids,
    }))
}

impl FigImporter {
    /// Autolayout stacks, sizing and constraints (TS import-fig.ts
    /// importLayout, fig2sketch converter/layout.py).
    fn import_layout(
        &self,
        node: &mut Node,
        record: &Value,
        parent: Option<&Value>,
        untranslated: &mut Vec<String>,
    ) -> Result<(), Error> {
        let mode = match enum_str(record, "stackMode") {
            None | Some("NONE") => Flow::None,
            Some("HORIZONTAL") => Flow::Horizontal,
            Some("VERTICAL") => Flow::Vertical,
            Some("GRID") => Flow::Grid,
            Some(other) => return Err(layout_unsupported("stackMode", other)),
        };
        let mut has_layout = mode != Flow::None;
        let mut grid_fixed_height = false;
        if has_layout {
            if !matches!(node.kind.as_str(), "frame" | "group" | "section") {
                return Err(layout_unsupported("stackMode", node.kind.as_str()));
            }
            // Older layout generations have different contracts; only the
            // neutral legacy values (or absence) may be ignored (TS :279-290).
            let legacy_neutral: [(&str, bool); 7] = [
                (
                    "stackCounterAlign",
                    matches!(str_of(record, "stackCounterAlign"), None | Some("MIN")),
                ),
                (
                    "stackJustify",
                    matches!(str_of(record, "stackJustify"), None | Some("MIN")),
                ),
                (
                    "stackAlign",
                    matches!(str_of(record, "stackAlign"), None | Some("MIN")),
                ),
                (
                    "stackWidth",
                    matches!(str_of(record, "stackWidth"), None | Some("FIXED")),
                ),
                (
                    "stackHeight",
                    matches!(str_of(record, "stackHeight"), None | Some("FIXED")),
                ),
                (
                    "stackCounterAlignContent",
                    matches!(
                        str_of(record, "stackCounterAlignContent"),
                        None | Some("AUTO")
                    ) || (mode != Flow::Grid
                        && enum_str(record, "stackWrap") == Some("WRAP")
                        && str_of(record, "stackCounterAlignContent") == Some("SPACE_BETWEEN")),
                ),
                (
                    "stackPadding",
                    record
                        .get("stackPadding")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.)
                        == 0.,
                ),
            ];
            for (field, neutral) in legacy_neutral {
                if !neutral {
                    return Err(layout_unsupported(
                        field,
                        &record
                            .get(field)
                            .cloned()
                            .unwrap_or(Value::Null)
                            .to_string(),
                    ));
                }
            }
            let horizontal = distance(record, "stackHorizontalPadding")?;
            let vertical = distance(record, "stackVerticalPadding")?;
            let padding = [
                vertical,
                record
                    .get("stackPaddingRight")
                    .and_then(Value::as_f64)
                    .unwrap_or(horizontal),
                record
                    .get("stackPaddingBottom")
                    .and_then(Value::as_f64)
                    .unwrap_or(vertical),
                horizontal,
            ];
            if padding
                .iter()
                .any(|v| !v.is_finite() || !(0. ..=1e5).contains(v))
            {
                return Err(layout_unsupported("stackPadding*", "out of range"));
            }
            let first_on_top = bool_of(record, "stackReverseZIndex").unwrap_or(false);
            if mode == Flow::Grid {
                let gap = spacing(record, "gridColumnGap")?;
                let line_gap = spacing(record, "gridRowGap")?;
                if let Some(parsed) = parse_fig_grid_tracks(record)? {
                    grid_fixed_height = parsed.has_flex_row
                        || (!parsed.grid_rows.is_empty()
                            && parsed
                                .grid_rows
                                .iter()
                                .all(|t| matches!(t, GridTrack::Fixed { .. })));
                    node.layout = Some(Box::new(Layout {
                        mode: Flow::Grid,
                        gap,
                        line_gap,
                        padding,
                        columns: parsed.columns,
                        fill_rows: parsed.fill_rows,
                        grid_columns: parsed.grid_columns,
                        grid_rows: parsed.grid_rows,
                        borders_affect_layout: bool_of(record, "bordersTakeSpace").unwrap_or(false),
                        stacking_order: first_on_top.then_some(StackingOrder::FirstOnTop),
                        ..Layout::default()
                    }));
                } else {
                    has_layout = false;
                    push_note(
                        untranslated,
                        "stackMode=GRID(non-uniform tracks retained with authored child geometry)",
                    );
                }
            } else {
                let wrap = match enum_str(record, "stackWrap") {
                    None | Some("NO_WRAP") => false,
                    Some("WRAP") => true,
                    Some(other) => return Err(layout_unsupported("stackWrap", other)),
                };
                let justify = match enum_str(record, "stackPrimaryAlignItems") {
                    Some(v) => align_of_stack_justify(v)?,
                    None => Align::Start,
                };
                let align = match enum_str(record, "stackCounterAlignItems") {
                    Some("BASELINE") if mode != Flow::Horizontal => {
                        untranslated.push("stackCounterAlignItems=BASELINE".into());
                        Align::Start
                    }
                    Some(v) => align_of_stack_align(v)?,
                    None => Align::Start,
                };
                let align_content = (wrap
                    && str_of(record, "stackCounterAlignContent") == Some("SPACE_BETWEEN"))
                .then_some(Align::SpaceBetween);
                let gap = spacing(record, "stackSpacing")?;
                node.layout = Some(Box::new(Layout {
                    mode,
                    gap,
                    line_gap: if record.get("stackCounterSpacing") == Some(&Value::Null) {
                        gap
                    } else {
                        spacing(record, "stackCounterSpacing")?
                    },
                    padding,
                    wrap,
                    justify,
                    align,
                    align_content,
                    borders_affect_layout: bool_of(record, "bordersTakeSpace").unwrap_or(false),
                    stacking_order: first_on_top.then_some(StackingOrder::FirstOnTop),
                    ..Layout::default()
                }));
            }
            if has_layout && first_on_top {
                // Tree assembly mirrors painter slots. The modeled stack
                // order restores the original flow when the kernel resolves it.
                node.bindings
                    .insert("figStackReverseZIndex".into(), "true".into());
            }
        }

        let mut sizing = Sizing::default();
        let mut has_sizing = has_layout;
        if node.kind == "text" {
            match str_of(record, "textAutoResize") {
                Some("WIDTH_AND_HEIGHT") => {
                    sizing.width = SizeMode::Hug;
                    sizing.height = SizeMode::Hug;
                    has_sizing = true;
                }
                Some("HEIGHT") => {
                    sizing.height = SizeMode::Hug;
                    has_sizing = true;
                }
                _ => {}
            }
        }
        if has_layout {
            if mode == Flow::Grid {
                sizing.width = SizeMode::Fixed;
                sizing.height = if grid_fixed_height {
                    SizeMode::Fixed
                } else {
                    SizeMode::Hug
                };
            } else {
                // Native frames commonly omit primary sizing; hug/fixed are the
                // fig2sketch defaults (TS :320-328)
                let primary = match enum_str(record, "stackPrimarySizing") {
                    Some(v) => size_mode_of(v)?,
                    None => SizeMode::Hug,
                };
                let counter = match enum_str(record, "stackCounterSizing") {
                    Some(v) => size_mode_of(v)?,
                    None => SizeMode::Fixed,
                };
                sizing.width = if mode == Flow::Horizontal {
                    primary
                } else {
                    counter
                };
                sizing.height = if mode == Flow::Horizontal {
                    counter
                } else {
                    primary
                };
            }
        }
        let parent_mode = parent.and_then(|p| enum_str(p, "stackMode"));
        let parent_has_layout = matches!(parent_mode, Some("HORIZONTAL") | Some("VERTICAL"));
        let parent_grid_tracks = if parent_mode == Some("GRID") {
            parent.and_then(|p| parse_fig_grid_tracks(p).ok().flatten())
        } else {
            None
        };
        let parent_is_grid = parent_grid_tracks.is_some();
        if (parent_has_layout || parent_is_grid) && record.get("stackPositioning").is_some() {
            sizing.absolute = match enum_str(record, "stackPositioning") {
                Some("AUTO") => false,
                Some("ABSOLUTE") => true,
                Some(other) => return Err(layout_unsupported("stackPositioning", other)),
                None => false,
            };
            has_sizing = true;
        }
        // FIG retains stack fields when auto-layout is off or a child is
        // absolute; dormant values must not impose active rules (TS :338-359)
        if parent_has_layout && !sizing.absolute {
            let grow = record
                .get("stackChildPrimaryGrow")
                .and_then(Value::as_f64)
                .unwrap_or(0.);
            let self_align = match enum_str(record, "stackChildAlignSelf") {
                Some("MIN") => Some(Align::Start),
                Some("CENTER") => Some(Align::Center),
                Some("MAX") => Some(Align::End),
                Some("STRETCH") => Some(Align::Stretch),
                Some("AUTO") | None => None,
                Some(other) => return Err(layout_unsupported("stackChildAlignSelf", other)),
            };
            if grow != 0. && grow != 1. {
                return Err(layout_unsupported(
                    "stackChildPrimaryGrow",
                    &grow.to_string(),
                ));
            }
            if grow != 0. || self_align.is_some() {
                if parent_mode == Some("HORIZONTAL") {
                    if grow != 0. {
                        sizing.width = SizeMode::Fill;
                    }
                    if self_align == Some(Align::Stretch) {
                        sizing.height = SizeMode::Fill;
                    }
                } else {
                    if grow != 0. {
                        sizing.height = SizeMode::Fill;
                    }
                    if self_align == Some(Align::Stretch) {
                        sizing.width = SizeMode::Fill;
                    }
                }
                sizing.align_self = self_align;
                has_sizing = true;
            }
        }
        if parent_is_grid && !sizing.absolute {
            let span = |field: &str| -> Result<usize, Error> {
                match record.get(field) {
                    None => Ok(1),
                    Some(v) => v
                        .as_u64()
                        .and_then(|n| usize::try_from(n).ok())
                        .filter(|n| (1..=64).contains(n))
                        .ok_or_else(|| layout_unsupported(field, &v.to_string())),
                }
            };
            let col_span = span("gridColumnSpan")?;
            let row_span = span("gridRowSpan")?;
            if col_span != 1 {
                sizing.column_span = col_span;
                has_sizing = true;
            }
            if row_span != 1 {
                sizing.row_span = row_span;
                has_sizing = true;
            }
            if let Some(ref pg) = parent_grid_tracks {
                let col_anchor = guid_pair_of(record.get("gridColumnAnchor"))
                    .and_then(|gid| pg.col_ids.iter().position(|&id| id == gid).map(|i| i + 1))
                    .or_else(|| {
                        record
                            .get("gridColumnAnchorIndex")
                            .and_then(Value::as_u64)
                            .and_then(|n| usize::try_from(n).ok())
                            .map(|i| i + 1)
                            .filter(|c| (1..=64).contains(c))
                    });
                if let Some(cs) = col_anchor {
                    sizing.column_start = Some(cs);
                    has_sizing = true;
                }
                let row_anchor = guid_pair_of(record.get("gridRowAnchor"))
                    .and_then(|gid| pg.row_ids.iter().position(|&id| id == gid).map(|i| i + 1))
                    .or_else(|| {
                        record
                            .get("gridRowAnchorIndex")
                            .and_then(Value::as_u64)
                            .and_then(|n| usize::try_from(n).ok())
                            .map(|i| i + 1)
                            .filter(|r| (1..=256).contains(r))
                    });
                if let Some(rs) = row_anchor {
                    sizing.row_start = Some(rs);
                    has_sizing = true;
                }
            }
            let grid_align = |field: &str| -> Result<Align, Error> {
                match enum_str(record, field) {
                    None | Some("AUTO") | Some("MIN") => Ok(Align::Start),
                    Some("CENTER") => Ok(Align::Center),
                    Some("MAX") => Ok(Align::End),
                    Some("STRETCH") => Ok(Align::Stretch),
                    Some(other) => Err(layout_unsupported(field, other)),
                }
            };
            let h_align = grid_align("gridChildHorizontalAlign")?;
            let v_align = grid_align("gridChildVerticalAlign")?;
            if h_align == Align::Stretch {
                sizing.width = SizeMode::Fill;
                has_sizing = true;
            }
            if v_align == Align::Stretch {
                sizing.height = SizeMode::Fill;
                has_sizing = true;
            }
            let non_stretch_h = (h_align != Align::Stretch).then_some(h_align);
            let non_stretch_v = (v_align != Align::Stretch).then_some(v_align);
            if let (Some(h), Some(v)) = (non_stretch_h, non_stretch_v)
                && h != v
            {
                return Err(layout_unsupported(
                    "gridChildHorizontalAlign",
                    &format!(
                        "{},{}",
                        str_of(record, "gridChildHorizontalAlign").unwrap_or("MIN"),
                        str_of(record, "gridChildVerticalAlign").unwrap_or("MIN")
                    ),
                ));
            }
            if let Some(cell_align) = non_stretch_h.or(non_stretch_v)
                && cell_align != Align::Start
            {
                sizing.align_self = Some(cell_align);
                has_sizing = true;
            }
        }
        for (field, prefix) in [("minSize", "min"), ("maxSize", "max")] {
            let Some(value) = record.get(field).and_then(|m| m.get("value")) else {
                continue; // OptionalVector without a value = no bound
            };
            let x = f64_of(Some(value), "x");
            let y = f64_of(Some(value), "y");
            let maximum = prefix == "max";
            let bound = |component: f64| -> Result<f64, Error> {
                // +Infinity is an authored "no maximum", already the model's 1e7 ceiling.
                if maximum && component.is_infinite() && component.is_sign_positive() {
                    return Ok(1e7);
                }
                // An explicit zero minimum is below the editable floor.
                if !maximum && component == 0. {
                    return Ok(0.01);
                }
                if !component.is_finite() || !(0.01..=1e7).contains(&component) {
                    return Err(layout_unsupported(field, &format!("{x},{y}")));
                }
                Ok(component)
            };
            let x_bound = bound(x)?;
            let y_bound = bound(y)?;
            let text = |component: f64| {
                if component.is_infinite() && component.is_sign_positive() {
                    "+Infinity".to_string()
                } else {
                    component.to_string()
                }
            };
            if maximum && (x.is_infinite() || y.is_infinite()) {
                untranslated.push(format!("maxSize={},{}", text(x), text(y)));
            }
            if !maximum && (x == 0. || y == 0.) {
                untranslated.push(format!("minSize={},{}", text(x), text(y)));
            }
            if prefix == "min" {
                sizing.min_width = x_bound;
                sizing.min_height = y_bound;
            } else {
                sizing.max_width = x_bound;
                sizing.max_height = y_bound;
            }
            has_sizing = true;
        }
        if sizing.min_width > sizing.max_width || sizing.min_height > sizing.max_height {
            return Err(layout_unsupported("minSize/maxSize", "inverted bounds"));
        }
        if has_sizing {
            node.sizing = Some(sizing);
        }

        if record.get("horizontalConstraint").is_some()
            || record.get("verticalConstraint").is_some()
        {
            let horizontal = match enum_str(record, "horizontalConstraint") {
                Some(v) => anchor_of_constraint(v)?,
                None => Anchor::Start,
            };
            let vertical = match enum_str(record, "verticalConstraint") {
                Some(v) => anchor_of_constraint(v)?,
                None => Anchor::Start,
            };
            let reference = parent
                .and_then(|p| p.get("size"))
                .map(|s| (f64_of(Some(s), "x"), f64_of(Some(s), "y")));
            let mut constraints = Constraints {
                horizontal,
                vertical,
                reference_width: None,
                reference_height: None,
            };
            if let Some((w, h)) = reference {
                if w.is_finite() && w > 0. {
                    constraints.reference_width = Some(w);
                }
                if h.is_finite() && h > 0. {
                    constraints.reference_height = Some(h);
                }
            }
            node.constraints = Some(constraints);
        }
        let _ = untranslated;
        Ok(())
    }
}

fn guid_string(guid: &Value) -> String {
    let session = f64_of(Some(guid), "sessionID");
    let local = f64_of(Some(guid), "localID");
    format!("fig-{session:.0}-{local:.0}")
}

pub(super) fn reference_guid(value: &Value) -> String {
    if let Some(nested) = value.get("guid") {
        guid_string(nested)
    } else {
        guid_string(value)
    }
}

pub(super) struct FigCollectionModes {
    pub names: Vec<String>,
    pub mode_names: BTreeMap<String, String>,
    pub truncated: bool,
    pub duplicate_names: bool,
}

/// Mode order is the file order. The design system stores at most 32 unique
/// names; later names stay in `mode_names` so a reference can be reported
/// instead of applied.
pub(super) fn fig_collection_modes(record: &Value) -> FigCollectionModes {
    let mut names = Vec::new();
    let mut mode_names = BTreeMap::new();
    let mut duplicate_names = false;
    if let Some(list) = record.get("variableSetModes").and_then(Value::as_array) {
        for mode in list {
            let name = str_of(mode, "name")
                .filter(|name| !name.is_empty())
                .unwrap_or("Mode")
                .to_string();
            if let Some(mode_id) = mode.get("id") {
                mode_names.insert(reference_guid(mode_id), name.clone());
            }
            if names.iter().any(|existing| existing == &name) {
                duplicate_names = true;
            } else {
                names.push(name);
            }
        }
    }
    if names.is_empty() {
        names.push("Default".into());
    }
    let truncated = names.len() > 32;
    if truncated {
        names.truncate(32);
    }
    FigCollectionModes {
        names,
        mode_names,
        truncated,
        duplicate_names,
    }
}

fn normalize_mask_runs(doc: &mut Document) -> Result<(), Error> {
    let parents: Vec<_> = doc
        .nodes
        .keys()
        .map(|id| (id.clone(), false))
        .chain(doc.pages.iter().map(|page| (page.id.clone(), true)))
        .collect();
    for (id, page) in parents {
        let children = if page {
            doc.pages
                .iter()
                .find(|page| page.id == id)
                .unwrap()
                .children
                .clone()
        } else {
            doc.nodes[&id].children.clone()
        };
        let flags: Vec<u8> = children
            .iter()
            .map(|id| {
                u8::from(
                    doc.nodes
                        .get(id)
                        .is_some_and(|node| node.mask && node.visible),
                )
            })
            .collect();
        let indices = crate::fig_geometry::mask_suffixes(&flags).map_err(Error::Malformed)?;
        let Some(first) = indices.last().map(|index| *index as usize) else {
            continue;
        };
        if !page && indices.len() == 1 && first == 0 {
            continue;
        }
        if !page
            && (doc.nodes[&id].boolean_operation.is_some()
                || doc.nodes[&id]
                    .layout
                    .as_ref()
                    .is_some_and(|layout| layout.mode != Flow::None))
        {
            let parent = doc.nodes.get_mut(&id).unwrap();
            let mut notes: Vec<String> = parent
                .bindings
                .get("figUntranslated")
                .and_then(|notes| serde_json::from_str(notes).ok())
                .unwrap_or_default();
            notes.push("mask suffix in automatic layout/boolean requires source semantics".into());
            parent.bindings.insert(
                "figUntranslated".into(),
                serde_json::to_string(&notes).unwrap(),
            );
            continue;
        }
        let (width, height) = if page {
            (1., 1.)
        } else {
            (doc.nodes[&id].width, doc.nodes[&id].height)
        };
        let length = children.len();
        let mut source = children.into_iter();
        let mut scoped: Vec<_> = source.by_ref().take(first).collect();
        let mut masks = indices
            .into_iter()
            .rev()
            .map(|index| index as usize)
            .peekable();
        while let Some(start) = masks.next() {
            let end = masks.peek().copied().unwrap_or(length);
            let run: Vec<_> = source.by_ref().take(end - start).collect();
            let base = format!("fig-mask-scope-{}", run[0]);
            let mut key = base.clone();
            let mut nonce = 0;
            while doc.nodes.contains_key(&key) || doc.pages.iter().any(|page| page.id == key) {
                nonce += 1;
                key = format!("{base}-{nonce}");
            }
            let mut group = crate::facet::sample_node(&key, "group");
            group.name = "Mask group".into();
            group.width = width;
            group.height = height;
            group.transform = Transform::default();
            group.fills.clear();
            group.strokes.clear();
            group.effects.clear();
            group.clip = false;
            group.blend = "pass-through".into();
            group.children = run;
            scoped.push(key.clone());
            doc.nodes.insert(key, group);
        }
        if page {
            doc.pages
                .iter_mut()
                .find(|page| page.id == id)
                .unwrap()
                .children = scoped;
        } else {
            doc.nodes.get_mut(&id).unwrap().children = scoped;
        }
    }
    Ok(())
}

fn import_fig_annotations(doc: &mut Document, records: &BTreeMap<String, Value>) {
    let mut categories = Vec::new();
    let mut category_by_id: BTreeMap<String, crate::reviews::AnnotationCategory> = BTreeMap::new();
    for record in records.values() {
        if str_of(record, "type") != Some("DOCUMENT") {
            continue;
        }
        if let Some(items) = record.get("annotationCategories").and_then(Value::as_array) {
            for item in items {
                let Some(id) = str_of(item, "id").filter(|s| !s.is_empty() && s.len() <= 128)
                else {
                    continue;
                };
                let Some(label) =
                    str_of(item, "label").filter(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 200)
                else {
                    continue;
                };
                let color = str_of(item, "color")
                    .filter(|s| !s.trim().is_empty() && s.len() <= 64)
                    .unwrap_or("#9747ff");
                let cat = crate::reviews::AnnotationCategory {
                    id: id.to_string(),
                    label: label.to_string(),
                    color: color.to_string(),
                };
                if !category_by_id.contains_key(&cat.id) && categories.len() < 200 {
                    category_by_id.insert(cat.id.clone(), cat.clone());
                    categories.push(cat);
                }
            }
        }
    }
    if !categories.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .annotation_categories = categories;
    }

    let mut node_to_page: BTreeMap<String, String> = BTreeMap::new();
    for page in &doc.pages {
        let mut stack: Vec<&str> = page.children.iter().map(String::as_str).collect();
        while let Some(nid) = stack.pop() {
            if node_to_page.insert(nid.to_string(), page.id.clone()).is_none()
                && let Some(node) = doc.nodes.get(nid)
            {
                for child in &node.children {
                    stack.push(child.as_str());
                }
            }
        }
    }
    let page_ids: std::collections::HashSet<&str> =
        doc.pages.iter().map(|p| p.id.as_str()).collect();

    let mut serial = 0usize;
    for (id, record) in records {
        let target: Option<(String, Option<String>)> = if let Some(pid) = node_to_page.get(id) {
            Some((pid.clone(), Some(id.clone())))
        } else if page_ids.contains(id.as_str()) {
            Some((id.clone(), None))
        } else {
            None
        };
        let Some((page_id, node_id)) = target else {
            continue;
        };
        let mut raw_entries: Vec<&Value> = Vec::new();
        if let Some(arr) = record.get("annotations").and_then(Value::as_array) {
            raw_entries.extend(arr.iter());
        }
        if let Some(single) = record.get("annotation")
            && !single.is_null()
        {
            raw_entries.push(single);
        }
        for entry in raw_entries {
            if doc.reviews.len() >= 2000 {
                return;
            }
            let text_raw = entry
                .as_str()
                .or_else(|| str_of(entry, "labelMarkdown"))
                .or_else(|| str_of(entry, "label"))
                .or_else(|| str_of(entry, "text"))
                .or_else(|| str_of(entry, "characters"));
            let Some(text) = text_raw.map(str::trim).filter(|s| !s.is_empty()) else {
                continue;
            };
            let text: String = text.chars().take(10000).collect();
            let category = str_of(entry, "categoryId")
                .and_then(|cid| category_by_id.get(cid).cloned())
                .or_else(|| {
                    let obj = entry.get("category")?;
                    let cid = str_of(obj, "id").unwrap_or("imported");
                    let label = str_of(obj, "label")?;
                    let color = str_of(obj, "color").unwrap_or("#9747ff");
                    let cat = crate::reviews::AnnotationCategory {
                        id: cid.to_string(),
                        label: label.to_string(),
                        color: color.to_string(),
                    };
                    crate::reviews::valid_category(&cat).then_some(cat)
                });
            let properties: Vec<String> = entry
                .get("properties")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            p.as_str()
                                .or_else(|| str_of(p, "type"))
                                .map(str::trim)
                                .filter(|s| !s.is_empty() && s.len() <= 128)
                                .map(ToString::to_string)
                        })
                        .take(64)
                        .collect()
                })
                .unwrap_or_default();
            let resolved = bool_of(entry, "resolved").unwrap_or(false);
            serial += 1;
            let review_id = format!("fig-ann-{serial}");
            let msg_id = format!("fig-ann-msg-{serial}");
            doc.reviews.push(crate::reviews::Review {
                id: review_id,
                page_id: page_id.clone(),
                position: crate::math::Point { x: 0., y: 0. },
                node_id: node_id.clone(),
                kind: "annotation".into(),
                resolved,
                messages: vec![crate::reviews::Message {
                    id: msg_id,
                    author: "Imported".into(),
                    text,
                    created_at: 0,
                }],
                category,
                properties,
            });
        }
    }
}

pub fn document_from_canvas(
    tree: &Value,
    images: BTreeMap<String, Vec<u8>>,
    kiwi_blobs: Vec<Vec<u8>>,
) -> Result<Document, Error> {
    let mut doc = Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 1,
        color_management: None,
        raster_profile: None,
        id: "imported-fig".into(),
        name: "Imported from Figma".into(),
        pages: Vec::new(),
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    };
    let changes = tree
        .get("nodeChanges")
        .and_then(Value::as_array)
        .ok_or(Error::Malformed("nodeChanges missing".into()))?;

    // Merge every phase by guid (TS :397-401): CREATED then UPDATED patches
    // the same record; REMOVED deletes it.
    let mut records: BTreeMap<String, Value> = BTreeMap::new();
    for change in changes {
        let Some(obj) = change.as_object() else {
            continue;
        };
        let id = guid_string(obj.get("guid").unwrap_or(&Value::Null));
        if str_of(change, "phase") == Some("REMOVED") {
            records.remove(&id);
            continue;
        }
        let entry = records
            .entry(id)
            .or_insert_with(|| Value::Object(Default::default()));
        if let Some(target) = entry.as_object_mut() {
            for (k, v) in obj {
                target.insert(k.clone(), v.clone());
            }
        }
    }

    let display_p3 = records.values().any(|r| {
        !bool_of(r, "internalOnly").unwrap_or(false)
            && str_of(r, "type") == Some("DOCUMENT")
            && ["documentColorProfile", "colorProfile"]
                .iter()
                .any(|key| str_of(r, key) == Some("DISPLAY_P3"))
    });
    if display_p3 {
        doc.color_management = Some(crate::color::ColorSettings {
            document_space: crate::color::ColorSpace::DisplayP3,
            ..Default::default()
        });
        doc.raster_profile = Some(crate::fidelity::RasterProfile::Figma);
    }
    let importer = FigImporter {
        images,
        kiwi_blobs,
        display_p3,
    };
    for record in records
        .values()
        .filter(|r| !bool_of(r, "internalOnly").unwrap_or(false))
    {
        for key in ["documentColorProfile", "colorProfile"] {
            if let Some(profile) = str_of(record, key) {
                if (display_p3 && profile != "DISPLAY_P3")
                    || (!display_p3 && !matches!(profile, "LEGACY" | "SRGB"))
                {
                    return Err(Error::Unsupported(format!("{key}={profile}")));
                }
            }
        }
        importer.validate_record(record)?;
    }

    // Classification pass: unknown node types are collected and rejected by
    // name — never silently coerced (ledger red line). Conditionally mapped
    // types (whiteboard shapes, tables) are validated against their payload
    // here so unsupported variants fail loudly with the offending value.
    let mut unknown: Vec<String> = Vec::new();
    for record in records.values() {
        if !document::include_in_scene(record, &records) {
            continue;
        }
        let Some(fig_type) = str_of(record, "type") else {
            continue;
        };
        if matches!(fig_type, "DOCUMENT" | "CANVAS") {
            continue;
        }
        let mut rejected: Option<String> = None;
        if kind_of(fig_type).is_none() {
            rejected = Some(fig_type.to_string());
        } else if fig_type == "SHAPE_WITH_TEXT"
            && !matches!(
                str_of(record, "shapeWithTextType"),
                Some("SQUARE")
                    | Some("ELLIPSE")
                    | Some("DIAMOND")
                    | Some("TRIANGLE_UP")
                    | Some("TRIANGLE_DOWN")
                    | Some("ROUNDED_RECTANGLE")
            )
        {
            rejected = Some(format!(
                "SHAPE_WITH_TEXT(shapeWithTextType={})",
                str_of(record, "shapeWithTextType").unwrap_or("?")
            ));
        } else if fig_type == "TABLE" {
            let count = |field: &str| -> usize {
                record
                    .get(field)
                    .and_then(|m| m.get("entries"))
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0)
            };
            let (rows, columns) = (count("tableRowHeights"), count("tableColumnWidths"));
            // kernel board table budget: 1..=50 rows × 1..=30 columns,
            // 600 cells max (scene.rs validate) — exceeding it cannot be
            // silently truncated, so it rejects by name.
            if rows == 0 || columns == 0 || rows > 50 || columns > 30 || rows * columns > 600 {
                rejected = Some(format!("TABLE({rows}x{columns} exceeds kernel budget)"));
            }
        }
        if let Some(name) = rejected
            && !unknown.contains(&name)
        {
            unknown.push(name);
        }
    }
    if !unknown.is_empty() {
        unknown.sort();
        return Err(Error::Unsupported(format!(
            "unsupported FIG node types (no silent fallback): {}",
            unknown.join(", ")
        )));
    }

    let mut nodes: BTreeMap<String, Node> = BTreeMap::new();
    let mut children_of: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    let mut canvases: Vec<(String, String)> = Vec::new();
    let mut untranslated_by_id: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut internal_pages = Vec::new();

    for (id, record) in &records {
        if !document::include_in_scene(record, &records) {
            continue;
        }
        let fig_type = str_of(record, "type").unwrap_or("");
        let parent = record
            .get("parentIndex")
            .and_then(|pi| pi.get("guid"))
            .and_then(|g| records.get(&guid_string(g)));
        let mut untranslated = Vec::new();
        if fig_type == "CANVAS" {
            // canvases become Page entries; unlike the legacy path they are
            // NOT inserted into doc.nodes (kernel validate() requires every
            // node to be reachable from page.children, and the renderer walks
            // pages, so page nodes were dead weight)
            let position = record
                .get("parentIndex")
                .and_then(|pi| str_of(pi, "position"))
                .unwrap_or_default()
                .to_string();
            canvases.push((position, id.clone()));
        } else {
            let mut node = if let Some((layer, regions)) =
                importer.styled_mixed_vector(record, &mut untranslated)?
            {
                let children = children_of.entry(layer.id.clone()).or_default();
                for (index, region) in regions.into_iter().enumerate() {
                    children.push((format!("{index:06}"), region.id.clone()));
                    nodes.insert(region.id.clone(), region);
                }
                layer
            } else {
                importer.node(record, &mut untranslated)?
            };
            importer.import_layout(&mut node, record, parent, &mut untranslated)?;
            nodes.insert(id.clone(), node);
            let parent_id = record
                .get("parentIndex")
                .and_then(|pi| pi.get("guid"))
                .map(guid_string)
                .unwrap_or_default();
            let position = record
                .get("parentIndex")
                .and_then(|pi| str_of(pi, "position"))
                .unwrap_or_default()
                .to_string();
            if parent_id.is_empty() {
                canvases.push((position, id.clone()));
            } else {
                children_of
                    .entry(parent_id)
                    .or_default()
                    .push((position, id.clone()));
            }
        }
        if !untranslated.is_empty() {
            untranslated_by_id.insert(id.clone(), untranslated);
        }
    }

    // sort siblings lexicographically by their fractional position string
    // (fig positions are strings; numeric comparison reorders punctuation
    // differently, TS :676-682)
    for kids in children_of.values_mut() {
        kids.sort_by(|a, b| a.0.cmp(&b.0));
    }
    canvases.sort_by(|a, b| a.0.cmp(&b.0));

    for (position, canvas_id) in &canvases {
        let record = records.get(canvas_id);
        let canvas_name = record
            .and_then(|r| str_of(r, "name"))
            .filter(|n| !n.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("Page {}", position));
        let mut kids = attach_children(&mut nodes, &children_of, canvas_id);
        if !nodes.contains_key(canvas_id) {
            // a CANVAS record: children hang directly off the page
        } else {
            // a stray non-canvas root: keep the node itself as the page's
            // single child so it stays reachable
            kids = vec![canvas_id.clone()];
        }
        if record
            .and_then(|r| bool_of(r, "internalOnly"))
            .unwrap_or(false)
        {
            internal_pages.push(canvas_id.clone());
        }
        doc.pages.push(Page {
            guides: document::page_guides(record.unwrap_or(&Value::Null), canvas_id)?,
            id: canvas_id.clone(),
            name: canvas_name,
            children: kids,
            background: match record {
                Some(record) => page_background(record, display_p3)?,
                None => "#ffffff".into(),
            },
        });
    }
    // Mirror back-to-front painter storage for first-on-top stacks.
    for node in nodes.values_mut() {
        if node.bindings.contains_key("figStackReverseZIndex") {
            node.children.reverse();
        }
    }
    // Synthesize visible, editable `kind: "text"` children inside FigJam
    // CODE_BLOCK, STICKY, and SHAPE_WITH_TEXT containers so the renderer,
    // `code_blocks::resolve`, and `BoardPanel` operate identically to natively
    // authored board objects while retaining container `text` metadata.
    let board_text_parents: Vec<String> = nodes
        .iter()
        .filter(|(_, n)| {
            n.board.as_ref().is_some_and(|b| {
                b.kind == "code-block"
                    || b.kind == "sticky"
                    || b.kind.starts_with("shape-whiteboard-")
            }) && !n
                .children
                .iter()
                .any(|cid| nodes.get(cid).is_some_and(|c| c.kind == "text"))
        })
        .map(|(id, _)| id.clone())
        .collect();
    for parent_id in board_text_parents {
        let Some(parent) = nodes.get(&parent_id).cloned() else {
            continue;
        };
        let board_kind = parent
            .board
            .as_ref()
            .map(|b| b.kind.as_str())
            .unwrap_or("");
        let board_lang = parent
            .board
            .as_ref()
            .and_then(|b| b.language.as_deref());
        let base_id = format!("{parent_id}:board-text");
        let mut child_id = base_id.clone();
        let mut nonce = 0usize;
        while nodes.contains_key(&child_id) || doc.pages.iter().any(|p| p.id == child_id) {
            nonce += 1;
            child_id = format!("{base_id}-{nonce}");
        }
        let inset_x = if parent.width > 32. { 16. } else { 0. };
        let inset_y = if parent.height > 32. { 16. } else { 0. };
        let mut text_node = crate::facet::sample_node(&child_id, "text");
        text_node.name = if board_kind == "code-block" {
            "Code".into()
        } else {
            "Text".into()
        };
        text_node.transform = Transform([1., 0., 0., 1., inset_x, inset_y]);
        text_node.width = (parent.width - inset_x * 2.).max(1.);
        text_node.height = (parent.height - inset_y * 2.).max(1.);
        text_node.text = parent.text.clone();
        text_node.font_size = parent.font_size.max(1.);
        let mut style = crate::font::TextStyle::default();
        style.wrap = true;
        if board_kind.starts_with("shape-whiteboard-") {
            style.align = "center".into();
        }
        text_node.text_style = Some(style.into());
        text_node.text_runs = if board_kind == "code-block" {
            board_lang
                .and_then(|lang| crate::code_blocks::highlight(&parent.text, lang).ok())
                .unwrap_or_default()
                .into()
        } else {
            parent.text_runs.clone()
        };
        let dark_bg = parent
            .fills
            .iter()
            .find(|p| p.visible && p.kind == "solid")
            .and_then(|p| crate::color::parse(&p.color, crate::color::ColorSpace::Srgb).ok())
            .is_some_and(|(_, rgb, _)| {
                0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] < 0.45
            });
        let mut text_fill = blank_paint("solid");
        text_fill.color = if dark_bg || (board_kind == "code-block" && parent.fills.is_empty()) {
            "#e6edf3".into()
        } else {
            "#242424".into()
        };
        text_node.fills = vec![text_fill];
        text_node.strokes.clear();
        text_node.constraints = Some(
            crate::layout::Constraints {
                horizontal: crate::layout::Anchor::Stretch,
                vertical: crate::layout::Anchor::Stretch,
                reference_width: Some(parent.width),
                reference_height: Some(parent.height),
            }
            .into(),
        );
        nodes.insert(child_id.clone(), text_node);
        if let Some(parent_mut) = nodes.get_mut(&parent_id) {
            parent_mut.children.push(child_id);
        }
    }
    let brush_targets: Vec<(String, Value)> = records
        .iter()
        .filter(|(_, record)| record.get("strokeBrushGuid").is_some())
        .map(|(id, record)| (id.clone(), record.clone()))
        .collect();
    for (id, record) in &brush_targets {
        let brush_id = record.get("strokeBrushGuid").map(guid_string);
        let brush_pair = brush_id
            .as_ref()
            .and_then(|bid| Some((nodes.get(bid)?.clone(), records.get(bid)?)));
        let mut handled_parametric = false;
        if let Some((brush_node, brush_record)) = brush_pair
            && let Some(node) = nodes.get_mut(id)
            && let Some(extra_children) =
                importer.try_parametric_brush_stroke(node, record, &brush_node, brush_record)
        {
            for child in extra_children {
                nodes.insert(child.id.clone(), child);
            }
            handled_parametric = true;
        }
        if !handled_parametric {
            let baked = nodes.get_mut(id).and_then(|node| {
                importer.bake_brush_stroke(
                    node,
                    record,
                    untranslated_by_id.entry(id.clone()).or_default(),
                )
            });
            if let Some((fill, outlines)) = baked {
                if let Some(fill) = fill {
                    nodes.insert(fill.id.clone(), fill);
                }
                for (mut outline, as_sibling) in outlines {
                    if as_sibling {
                        let mut attached = false;
                        for page in &mut doc.pages {
                            if let Some(pos) = page.children.iter().position(|cid| cid == id) {
                                page.children.insert(pos + 1, outline.id.clone());
                                attached = true;
                                break;
                            }
                        }
                        if !attached {
                            for parent in nodes.values_mut() {
                                if let Some(pos) = parent.children.iter().position(|cid| cid == id)
                                {
                                    if parent
                                        .layout
                                        .as_ref()
                                        .is_some_and(|l| l.mode != crate::layout::Flow::None)
                                    {
                                        outline.sizing = Some(
                                            crate::layout::Sizing {
                                                absolute: true,
                                                ..Default::default()
                                            }
                                            .into(),
                                        );
                                    }
                                    parent.children.insert(pos + 1, outline.id.clone());
                                    break;
                                }
                            }
                        }
                    }
                    nodes.insert(outline.id.clone(), outline);
                }
            }
        }
    }
    for (id, record) in &records {
        let Some(mut node) = nodes.remove(id) else {
            continue;
        };
        if let Some(op) = node.boolean_operation
            && node.children.is_empty()
            && (record
                .get("size")
                .is_some_and(|s| s.get("x") == Some(&Value::Null))
                || record
                    .get("transform")
                    .is_some_and(|m| m.get("m00") == Some(&Value::Null)))
        {
            untranslated_by_id
                .entry(id.clone())
                .or_default()
                .push(format!("booleanOperation={op:?}(empty)"));
            node.boolean_operation = None;
        }
        if let Some(op) = node.boolean_operation
            && node.children.len() > 64
        {
            let field = if node
                .bindings
                .get("figBooleanStrokeOperands")
                .map(String::as_str)
                == Some("true")
            {
                "strokeGeometry"
            } else {
                "fillGeometry"
            };
            if let Some(items) = record.get(field).and_then(Value::as_array).filter(|items| {
                !items.is_empty()
                    && items
                        .iter()
                        .all(|item| item.get("styleID").and_then(Value::as_u64).unwrap_or(0) == 0)
            }) && let Ok((fill, rule)) = importer.baked_geometry(items)
                && let Ok(geometry) =
                    crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
            {
                for cid in &node.children {
                    if let Some(cnode) = nodes.get_mut(cid) {
                        cnode.visible = false;
                    }
                }
                let baked_id = format!("{id}:baked-boolean");
                let mut baked = crate::facet::sample_node(&baked_id, "vector");
                baked.name = "Baked boolean outline".into();
                baked.width = node.width;
                baked.height = node.height;
                baked.fills = std::mem::take(&mut node.fills);
                baked.strokes = std::mem::take(&mut node.strokes);
                baked.vector_geometry = Some(geometry.into());
                nodes.insert(baked_id.clone(), baked);
                node.children.push(baked_id);
                node.kind = "group".into();
                node.boolean_operation = None;
                untranslated_by_id
                    .entry(id.clone())
                    .or_default()
                    .push(format!("booleanOperation={op:?}(>64 operands baked)"));
            }
        }
        if node.boolean_operation.is_some()
            && (node.strokes.is_empty() || node.strokes.iter().all(|s| !s.paint.visible))
        {
            let field = if node
                .bindings
                .get("figBooleanStrokeOperands")
                .map(String::as_str)
                == Some("true")
            {
                "strokeGeometry"
            } else {
                "fillGeometry"
            };
            if let Some(items) = record.get(field).and_then(Value::as_array).filter(|items| {
                !items.is_empty()
                    && items
                        .iter()
                        .all(|item| item.get("styleID").and_then(Value::as_u64).unwrap_or(0) == 0)
            }) && let Some(children) = node
                .children
                .iter()
                .map(|id| nodes.get(id))
                .collect::<Option<Vec<_>>>()
                && let Ok((fill, rule)) = importer.baked_geometry(items)
                && let Ok(geometry) =
                    crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
            {
                node.vector_geometry = Some(geometry.into());
                if let Some(key) = crate::curve_boolean::fig_outline_key(&node, &children) {
                    node.bindings.insert("figBooleanOutlineKey".into(), key);
                } else {
                    node.vector_geometry = None;
                }
            }
        }
        nodes.insert(id.clone(), node);
    }
    // keep dropped-but-reported semantics visible on the node itself
    for (id, notes) in untranslated_by_id {
        if let Some(node) = nodes.get_mut(&id) {
            node.bindings.insert(
                "figUntranslated".into(),
                serde_json::to_string(&notes).unwrap_or_default(),
            );
        }
    }
    // #1343 stores the objectBoundingBox mask at a normalized size with a
    // zero matrix. Rewrite only that shape, and zero-size singular groups,
    // before validation. Positive singular layers stay invalid.
    singular::admit(&mut nodes, &doc.pages, &records);
    doc.nodes = nodes.into();
    let prototype = crate::fig_prototype::install_fig_prototype(&mut doc, &records);
    let mut document_notes = prototype.notes;
    let prototype_floor = prototype.schema_floor;
    document::import_styles(&mut doc, &records, &importer, &mut document_notes)?;
    components::import(&mut doc, &records, &importer, &mut document_notes)?;
    normalize_mask_runs(&mut doc)?;
    document::apply_component_sets(&mut doc, &records, &mut document_notes)?;
    import_fig_annotations(&mut doc, &records);
    // honest serialization version: bindings/booleans/text styles need 4,
    // stroke markers 8, slices 10 (scene.rs validate gates)
    let mut version = if display_p3 { 3 } else { 1 };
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
    if doc
        .nodes
        .values()
        .any(|n| n.arc.is_some() || n.corner_radius != 0.)
    {
        version = version.max(7);
    }
    if crate::stroke::has_markers(&doc) || doc.nodes.values().any(|n| !n.export_settings.is_empty())
    {
        version = version.max(8);
    }
    if doc.nodes.values().any(|n| {
        n.export_settings
            .iter()
            .any(|s| !matches!(s.format.as_str(), "png" | "svg"))
    }) {
        version = version.max(10);
    }
    if doc
        .nodes
        .values()
        .any(|n| !n.layout_grids.is_empty() || n.prototype_overflow.is_some())
    {
        version = version.max(12);
    }
    if doc.nodes.values().any(|n| n.kind == "slice")
        || !doc.reviews.is_empty()
        || doc
            .design_system
            .as_ref()
            .is_some_and(|s| !s.annotation_categories.is_empty())
    {
        version = version.max(10);
    }
    // board content (stickies/code blocks/tables/whiteboard shapes) and
    // connectors are schema-10 facets (scene.rs validate gates)
    if doc
        .nodes
        .values()
        .any(|n| n.board.is_some() || n.connector.is_some())
    {
        version = version.max(10);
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
    }) {
        version = version.max(15);
    }
    if doc.nodes.values().any(|n| {
        n.text_runs
            .iter()
            .any(|r| r.letter_spacing.is_some() || r.line_height.is_some())
    }) {
        version = version.max(21);
    }
    if doc.requires_schema37() || doc.nodes.values().any(|n| n.fixed_to_viewport.is_some()) {
        version = version.max(37);
    }
    if doc.nodes.values().any(|n| n.sticky_scroll.is_some()) {
        version = version.max(39);
    }
    if doc.nodes.values().any(|n| {
        n.fills
            .iter()
            .chain(n.strokes.iter().map(|s| &s.paint))
            .any(|p| p.adjust.is_some())
    }) {
        version = version.max(13);
    }
    if doc.nodes.values().any(|n| {
        n.fills
            .iter()
            .chain(n.strokes.iter().map(|s| &s.paint))
            .any(|p| p.tile.is_some())
    }) {
        version = version.max(14);
    }
    if doc.nodes.values().any(|n| n.vector_geometry.is_some()) {
        version = version.max(16);
    }
    if doc
        .nodes
        .values()
        .any(|n| n.network.as_ref().is_some_and(|g| g.filled_faces.is_some()))
    {
        version = version.max(10);
    }
    if doc.nodes.values().any(|n| {
        n.effects
            .iter()
            .any(|e| e.glass.is_some() || e.texture.is_some() || e.noise.is_some())
    }) {
        version = version.max(13);
    }
    // Source receipts are inert metadata, never executable variable bindings.
    let mut metadata = serde_json::Map::new();
    for node in doc.nodes.values_mut() {
        if node
            .layout
            .as_ref()
            .is_some_and(|layout| layout.borders_affect_layout)
        {
            version = version.max(30);
        }
        if node
            .layout
            .as_ref()
            .is_some_and(|layout| layout.stacking_order.is_some())
        {
            version = version.max(31);
        }
        if !node.bindings.is_empty() {
            metadata.insert(
                node.id.clone(),
                serde_json::json!({"format":"fig","bindings":std::mem::take(&mut node.bindings)}),
            );
        }
    }
    if !metadata.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert("nodeMetadata".into(), Value::Object(metadata));
        version = version.max(4);
    }
    // Receipts above stay inert. import_variables then adds only bindings
    // whose property and variable kind the design system can execute.
    document::import_variables(&mut doc, &records, &mut document_notes);
    document::write_receipt(&mut doc, &records, tree, &internal_pages, &document_notes);
    let text_layouts: serde_json::Map<_, _> = doc
        .nodes
        .values()
        .filter_map(|node| {
            let sizing = node.sizing.as_ref()?;
            (node.kind == "text"
                && (sizing.width == SizeMode::Hug || sizing.height == SizeMode::Hug))
                .then(|| {
                    (
                        node.id.clone(),
                        serde_json::json!({
                            "format":"fig", "signature":crate::interop::text_layout_signature(node),
                            "width":node.width, "height":node.height, "transform":node.transform
                        }),
                    )
                })
        })
        .collect();
    if !text_layouts.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert("textSourceLayouts".into(), Value::Object(text_layouts));
    }
    version = version
        .max(components::schema_floor(&doc))
        .max(prototype_floor);
    document::raise_schema(&doc, &mut version);
    doc.schema_version = version;
    doc.validate()
        .map_err(|e| Error::Unsupported(format!("imported document: {e}")))?;
    Ok(doc)
}

fn attach_children(
    nodes: &mut BTreeMap<String, Node>,
    children_of: &BTreeMap<String, Vec<(String, String)>>,
    root: &str,
) -> Vec<String> {
    let mut ordered: Vec<String> = Vec::new();
    if let Some(kids) = children_of.get(root) {
        ordered = kids.iter().map(|(_, id)| id.clone()).collect();
    }
    for id in &ordered {
        attach_children(nodes, children_of, id);
    }
    if let Some(n) = nodes.get_mut(root) {
        n.children = ordered.clone();
    }
    ordered
}

/// Native `.fig` import into the kernel document model.
pub fn import_fig_native(bytes: &[u8]) -> Result<Document, Error> {
    let (tree, images, kiwi_blobs, name) = parse_fig_archive(bytes)?;
    let mut doc = document_from_canvas(&tree, images, kiwi_blobs)?;
    if doc.name == "Document"
        && let Some(name) = name
    {
        doc.name = name;
    }
    Ok(doc)
}

#[cfg(test)]
mod tests;
