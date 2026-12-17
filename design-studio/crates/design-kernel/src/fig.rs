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
pub use export::{export_fig, export_fig_page, export_fig_report};
#[cfg(target_arch = "wasm32")]
pub(crate) use export::{export_fig_owned, export_fig_relaxed_owned};

/// Explicit compatibility `.fig` export: drops only the documented
/// unrepresentable features (motion/zoom blur, color-controls effects,
/// set-visibility prototype actions, painted outline-mask styles) and reports
/// what was dropped. The default [`export_fig`] path stays strict.
pub fn export_fig_relaxed(
    doc: &Document,
    page_id: Option<&str>,
) -> Result<(Vec<u8>, std::collections::BTreeSet<String>), Error> {
    export::export_fig_relaxed_owned(doc.clone(), page_id, None)
        .map(|(bytes, _, _, discarded)| (bytes, discarded))
}
#[cfg(target_arch = "wasm32")]
pub(crate) use singular::{SingularRequest, singular_container_decision};
pub use spatial::fig_spatial_from_json;

use crate::math::Transform;
use crate::scene::{Document, Effect, EllipseArc, Node, Page, Paint, Stroke};
use crate::stroke::Marker;
use serde_json::Value;
use std::collections::BTreeMap;

/// Rebuild a FIG `arcData` arc from its f32-encoded endpoint angles.
///
/// Kiwi stores `startingAngle` and `endingAngle` as binary32. A full turn with
/// a nonzero start angle therefore subtracts two rounded endpoints and can
/// decode slightly outside `±2π` (or slightly inside, losing the exact
/// full-circle marker). Restore exactly `±TAU` only when the decoded sweep is
/// within the endpoints' binary32 rounding error; all other sweeps remain
/// untouched so document validation accepts or rejects them as authored.
fn fig_arc(start_angle: f64, ending_angle: f64, inner_radius: f64) -> EllipseArc {
    let mut sweep = ending_angle - start_angle;
    let tolerance = f32_half_ulp(start_angle) + f32_half_ulp(ending_angle);
    if tolerance.is_finite()
        && tolerance > 0.
        && (sweep.abs() - std::f64::consts::TAU).abs() <= tolerance
    {
        sweep = std::f64::consts::TAU.copysign(sweep);
    }
    EllipseArc {
        start_angle,
        sweep_angle: sweep,
        inner_radius,
    }
}

fn f32_half_ulp(value: f64) -> f64 {
    let rounded = value as f32;
    if !rounded.is_finite() {
        return f64::NAN;
    }
    let magnitude = rounded.abs();
    let next = magnitude.next_up();
    if !next.is_finite() {
        return f64::NAN;
    }
    0.5 * (f64::from(next) - f64::from(magnitude))
}

pub use futureox_design_formats::fig::{
    Error, FieldDef, TypeDef, decode_canvas, encode_canvas_message, rewrite_canvas,
};

/// Full `.fig` rewrite: decode, re-encode the canvas message against the
/// file's own schema, and rebuild the bundle with every other entry verbatim.
/// This closes a byte-level FIG round trip through this codec without a
/// document-model mapping; `import_fig_native` on the output must reproduce
/// the same document.
pub fn rewrite_fig(bytes: &[u8]) -> Result<Vec<u8>, Error> {
    if futureox_design_formats::fig::is_fig_canvas_header(bytes) {
        return rewrite_canvas(bytes, &decode_canvas(bytes)?);
    }
    let files = crate::interop::read_fig_zip_public(bytes).map_err(|e| Error::Io(e.to_string()))?;
    let canvas_key = files
        .keys()
        .find(|name| name.eq_ignore_ascii_case("canvas.fig"))
        .cloned()
        .ok_or_else(|| Error::NotAFig("canvas.fig missing".into()))?;
    let canvas = &files[&canvas_key];
    let rewritten = rewrite_canvas(canvas, &decode_canvas(canvas)?)?;
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, data) in &files {
        let payload = if name == &canvas_key {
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
    let (tree, images, blobs, _, _, _) = parse_fig_archive(bytes)?;
    Ok((tree, images, blobs))
}

type FigArchive = (
    Value,
    BTreeMap<String, Vec<u8>>,
    Vec<Vec<u8>>,
    Option<String>,
    Option<String>,
    BTreeMap<String, String>,
);

/// Sketch-only line boxes a Futureox archive retained per node guid key
/// (`sessionID:localID`). Bounded and allow-listed: an unknown value or an
/// oversized map is ignored rather than trusted.
fn retained_line_box_baselines(meta: &Value) -> BTreeMap<String, String> {
    let Some(map) = meta
        .get("futureox_text_line_box_baselines")
        .and_then(Value::as_object)
    else {
        return BTreeMap::new();
    };
    map.iter()
        .filter(|(key, _)| key.len() <= 40 && key.contains(':'))
        .filter_map(|(key, value)| {
            let value = value.as_str()?;
            matches!(
                value,
                "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
            )
            .then(|| (key.clone(), value.to_owned()))
        })
        .take(512)
        .collect()
}
fn strip_image_ext(name: &str) -> &str {
    for ext in [".png", ".jpg", ".jpeg", ".webp", ".gif", ".tif", ".tiff"] {
        if name.len() > ext.len() && name[name.len() - ext.len()..].eq_ignore_ascii_case(ext) {
            return &name[..name.len() - ext.len()];
        }
    }
    name
}

fn take_archive_images(files: BTreeMap<String, Vec<u8>>) -> BTreeMap<String, Vec<u8>> {
    let mut out = BTreeMap::new();
    for (name, data) in files {
        let rest = if name.len() > 7 && name[..7].eq_ignore_ascii_case("images/") {
            &name[7..]
        } else {
            continue;
        };
        if rest.is_empty() {
            continue;
        }
        let lower = rest.to_ascii_lowercase();
        let stem = strip_image_ext(&lower).to_string();
        if stem != lower {
            out.entry(stem).or_insert_with(|| data.clone());
        }
        if lower != rest {
            out.entry(lower).or_insert_with(|| data.clone());
        }
        out.insert(rest.to_owned(), data);
    }
    out
}

fn parse_fig_archive(bytes: &[u8]) -> Result<FigArchive, Error> {
    let (tree, images, name, generator, baselines) =
        if futureox_design_formats::fig::is_fig_canvas_header(bytes) {
            (
                decode_canvas(bytes)?,
                BTreeMap::new(),
                None,
                None,
                BTreeMap::new(),
            )
        } else {
            let files =
                crate::interop::read_fig_zip_public(bytes).map_err(|e| Error::Io(e.to_string()))?;
            let name = files
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("meta.json"))
                .map(|(_, bytes)| bytes)
                .filter(|bytes| bytes.len() <= 64 * 1024)
                .and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok())
                .and_then(|meta| {
                    meta["file_name"]
                        .as_str()
                        .filter(|name| {
                            !name.trim().is_empty() && name.encode_utf16().count() <= 200
                        })
                        .map(str::to_owned)
                });
            let meta = files
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("meta.json"))
                .map(|(_, bytes)| bytes)
                .filter(|bytes| bytes.len() <= 64 * 1024)
                .and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok());
            let generator = meta
                .as_ref()
                .and_then(|meta| meta["generator"].as_str().map(str::to_owned));
            let baselines = if generator.as_deref() == Some("futureox-design") {
                meta.as_ref()
                    .map(retained_line_box_baselines)
                    .unwrap_or_default()
            } else {
                BTreeMap::new()
            };
            let canvas = files
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("canvas.fig"))
                .map(|(_, bytes)| bytes)
                .ok_or(Error::NotAFig("canvas.fig missing".into()))?;
            (
                decode_canvas(canvas)?,
                take_archive_images(files),
                name,
                generator,
                baselines,
            )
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
    Ok((tree, images, kiwi_blobs, name, generator, baselines))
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

mod paints_and_typography;
use paints_and_typography::*;
pub(crate) use paints_and_typography::{
    authored_miter_limit, progressive_background_import, style_italic, style_weight,
};
mod rich_text_and_grids;
use rich_text_and_grids::*;
pub(crate) use rich_text_and_grids::{apply_fig_text_lists, styled_text_runs};
mod canvas_assembly;
use canvas_assembly::*;
pub use canvas_assembly::{document_from_canvas, import_fig_native};
pub(crate) use canvas_assembly::{fig_collection_modes, reference_guid};
struct FigImporter<'a> {
    display_p3: bool,
    images: BTreeMap<String, Vec<u8>>,
    kiwi_blobs: Vec<Vec<u8>>,
    records: &'a BTreeMap<String, Value>,
    /// `meta.json` author marker. A Futureox archive writes `PERCENT 100`
    /// only for Auto line height, so it needs no derived-text evidence.
    futureox_generator: bool,
}

impl FigImporter<'_> {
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
    ("LINE_ARROW", "butt", Marker::Arrow),
    ("ARROW_EQUILATERAL", "butt", Marker::Arrow),
    ("TRIANGLE_FILLED", "butt", Marker::Triangle),
    ("TRIANGLE_ARROW", "butt", Marker::Triangle),
    ("TRIANGLE_OPEN", "butt", Marker::Triangle),
    ("REVERSED_TRIANGLE", "butt", Marker::Triangle),
    ("DIAMOND_FILLED", "butt", Marker::Diamond),
    ("DIAMOND_OPEN", "butt", Marker::Diamond),
    ("DIAMOND_EMPTY", "butt", Marker::Diamond),
    ("CIRCLE_FILLED", "butt", Marker::Circle),
    ("CIRCLE_OPEN", "butt", Marker::Circle),
    ("CIRCLE_EMPTY", "butt", Marker::Circle),
    ("SQUARE_FILLED", "butt", Marker::Square),
    ("SQUARE_OPEN", "butt", Marker::Square),
    ("BAR", "butt", Marker::Bar),
    ("LINE_BAR", "butt", Marker::Bar),
];

impl FigImporter<'_> {
    pub(super) fn image_bytes<'a>(&'a self, paint: &Value) -> Result<&'a [u8], Error> {
        let image = paint
            .get("image")
            .filter(|v| !v.is_null())
            .or_else(|| paint.get("animatedImage").filter(|v| !v.is_null()))
            .unwrap_or(&Value::Null);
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
            let normalized = name.strip_prefix("images/").unwrap_or(name);
            let lower = normalized.to_ascii_lowercase();
            if let Some(bytes) = self.images.get(&lower) {
                return Ok(bytes);
            }
            let stem = strip_image_ext(&lower);
            if let Some(bytes) = self.images.get(stem) {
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
                    if !matches!(space, "DEFAULT" | "OKLCH" | "OKLAB" | "HSL" | "SRGB_LINEAR") {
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
                    if !matches!(mode, "PASS_THROUGH" | "UNSET")
                        && !crate::blend::valid_mode(&mapped)
                    {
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
                for key in [
                    "fillPaints",
                    "strokePaints",
                    "backgroundPaints",
                    "strokePaint",
                ] {
                    for paint in value
                        .get(key)
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                    {
                        let kind = str_of(paint, "type").unwrap_or("SOLID");
                        if matches!(kind, "PATTERN" | "VIDEO" | "EMOJI" | "NOISE" | "CUSTOM")
                            || document::has_shader_paint_metadata(paint)
                        {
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
                            let visible = paint
                                .get("visible")
                                .and_then(Value::as_bool)
                                .unwrap_or(true);
                            if !in_symbol_data {
                                match self.image_bytes(paint) {
                                    Ok(bytes) => {
                                        crate::scene::validate_embedded_image_bytes(
                                            bytes,
                                            self.display_p3,
                                            false,
                                        )
                                        .map_err(Error::Unsupported)?;
                                    }
                                    Err(err) if visible => return Err(err),
                                    Err(_) => {}
                                }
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
                                    "detail",
                                    "vignette",
                                    "brightness",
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
                            | "REPEAT"
                            | "SYMMETRY"
                            | "CUSTOM"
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

    fn image_rotation_transform(
        rot_deg: f64,
        node_size: Option<[f64; 2]>,
        fit: &str,
        img_bytes: Option<&[u8]>,
    ) -> Option<Transform> {
        let theta = rot_deg.to_radians();
        let (sin, cos) = theta.sin_cos();
        let inv_uv = if let Some([nw, nh]) = node_size.filter(|&[w, h]| w > 0. && h > 0.)
            && fit != "stretch"
            && let Some((iw, ih)) = img_bytes
                .and_then(|b| {
                    image::ImageReader::new(std::io::Cursor::new(b))
                        .with_guessed_format()
                        .ok()?
                        .into_dimensions()
                        .ok()
                })
                .filter(|&(w, h)| w > 0 && h > 0)
        {
            let (iw, ih) = (iw as f64, ih as f64);
            let rw = (iw * cos.abs() + ih * sin.abs()).max(1e-6);
            let rh = (iw * sin.abs() + ih * cos.abs()).max(1e-6);
            let ratio = if fit == "contain" {
                (nw / rw).min(nh / rh)
            } else {
                (nw / rw).max(nh / rh)
            };
            let m00 = (cos * nw) / (ratio * iw);
            let m01 = (sin * nh) / (ratio * iw);
            let m10 = (-sin * nw) / (ratio * ih);
            let m11 = (cos * nh) / (ratio * ih);
            let m02 = 0.5 - 0.5 * m00 - 0.5 * m01;
            let m12 = 0.5 - 0.5 * m10 - 0.5 * m11;
            Transform([m00, m10, m01, m11, m02, m12])
        } else {
            Transform([
                cos,
                -sin,
                sin,
                cos,
                0.5 - 0.5 * cos - 0.5 * sin,
                0.5 + 0.5 * sin - 0.5 * cos,
            ])
        };
        inv_uv
            .inverse()
            .ok()
            .filter(|t| t.0.iter().all(|v| v.is_finite() && v.abs() <= 1e7))
    }

    fn pattern_tile_from_paint(
        p: &Value,
        default_scale: f64,
        untranslated: &mut Vec<String>,
    ) -> crate::pattern_fill::PatternTile {
        let mut tile = crate::pattern_fill::PatternTile::native();
        if let Some(mode) = str_of(p, "patternTileType") {
            tile.mode = match mode {
                "RECTANGULAR" => crate::pattern_fill::GRID.into(),
                "HORIZONTAL_HEXAGONAL" => crate::pattern_fill::STAGGER_HORIZONTAL.into(),
                "VERTICAL_HEXAGONAL" => crate::pattern_fill::STAGGER_VERTICAL.into(),
                other => {
                    untranslated.push(format!("patternTileType={other}"));
                    crate::pattern_fill::GRID.into()
                }
            };
        }
        tile.scale = p
            .get("scale")
            .or_else(|| p.get("tileScale"))
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.)
            .unwrap_or(default_scale);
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
        tile
    }

    fn paint(&self, p: &Value, untranslated: &mut Vec<String>) -> Option<Paint> {
        self.paint_for_node(p, None, untranslated)
    }

    fn paint_for_node(
        &self,
        p: &Value,
        node_size: Option<[f64; 2]>,
        untranslated: &mut Vec<String>,
    ) -> Option<Paint> {
        let visible = p.get("visible").and_then(Value::as_bool).unwrap_or(true);
        let opacity = p.get("opacity").and_then(Value::as_f64).unwrap_or(1.);
        let blend = p
            .get("blendMode")
            .map(blend_name)
            .unwrap_or_else(|| "normal".into());
        let kind = p.get("type").and_then(Value::as_str).unwrap_or("SOLID");
        if document::has_shader_paint_metadata(p) {
            // Figma 2026 Shader Fills are not executed; drop fail-closed and emit a
            // content-free unsupported_feature diagnostic instead of silently flattening.
            untranslated.push("unsupported_feature:figma_shader_fill".into());
            return None;
        }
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
                match str_of(p, "interpolationColorSpace") {
                    Some("OKLCH") => {
                        paint.color_interpolation = Some(crate::scene::GradientInterpolation::Oklch)
                    }
                    Some("OKLAB") => {
                        paint.color_interpolation = Some(crate::scene::GradientInterpolation::Oklab)
                    }
                    Some("HSL" | "SRGB_LINEAR") => {
                        untranslated.push(format!(
                            "interpolationColorSpace={} degraded to rgb",
                            str_of(p, "interpolationColorSpace").unwrap_or_default()
                        ));
                    }
                    _ => {}
                }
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
                let mut img_bytes: Option<&[u8]> = None;
                match self.image_bytes(p) {
                    Ok(bytes) => {
                        let Some(uri) = crate::interop::try_image_data_uri(bytes) else {
                            untranslated.push("unsupported embedded image format".into());
                            return None;
                        };
                        paint.image = Some(uri.into());
                        img_bytes = Some(bytes);
                    }
                    Err(_) if !visible => {
                        untranslated.push("skipped hidden missing image paint".into());
                        return None;
                    }
                    Err(_) => {}
                }
                // v106 has STRETCH=0, FIT=1, FILL=2, TILE=3. Older writers also named CROP.
                let scale_mode = str_of(p, "imageScaleMode");
                paint.fit = match scale_mode {
                    Some("STRETCH" | "CROP") => "stretch".into(),
                    Some("FIT") => "contain".into(),
                    Some("TILE") => {
                        paint.tile = Some(Self::pattern_tile_from_paint(p, 1., untranslated));
                        "cover".into()
                    }
                    _ => "cover".into(),
                };
                // FIG's IMAGE transform maps normalized node [0,1]^2 -> image UV [0,1]^2;
                // kernel Paint.transform stores image UV [0,1]^2 -> normalized node [0,1]^2.
                if scale_mode != Some("TILE") {
                    if let Some(matrix) = p.get("transform") {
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
                    let rot = f64_of(Some(p), "rotation");
                    if paint.transform.is_none()
                        && rot.is_finite()
                        && rot.rem_euclid(360.).abs() > 1e-6
                        && (360. - rot.rem_euclid(360.)).abs() > 1e-6
                    {
                        paint.transform =
                            Self::image_rotation_transform(rot, node_size, &paint.fit, img_bytes);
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
            "PATTERN" => {
                let src_id = p
                    .get("sourceNodeId")
                    .or_else(|| p.get("sourceNodeID"))
                    .map(reference_guid)
                    .filter(|sid| !sid.is_empty() && sid != "fig-0-0");
                if let Some(sid) = src_id.as_deref()
                    && self.records.contains_key(sid)
                {
                    let mut paint = blank_paint("pattern");
                    paint.source_node_id = Some(sid.to_string());
                    paint.fit = "cover".into();
                    paint.tile = Some(Self::pattern_tile_from_paint(p, 1., untranslated));
                    paint
                } else {
                    untranslated.push("paintType=PATTERN".into());
                    return None;
                }
            }
            // EMOJI/VIDEO/NOISE/CUSTOM paints have no native paint primitive —
            // record a report instead of rejecting the whole document.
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

    fn has_positive_aspect_ratio(value: Option<&Value>) -> bool {
        let Some(vec) = value.and_then(|v| v.get("value").or(Some(v))) else {
            return false;
        };
        matches!(
            (
                vec.get("x").and_then(Value::as_f64),
                vec.get("y").and_then(Value::as_f64),
            ),
            (Some(x), Some(y)) if x.is_finite() && y.is_finite() && x > 0. && y > 0.
        )
    }

    fn parse_dash_pattern(value: Option<&Value>) -> String {
        value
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
            .unwrap_or_default()
    }

    fn parse_dash_offset(value: Option<&Value>, untranslated: &mut Vec<String>) -> f64 {
        let Some(raw) = value else {
            return 0.;
        };
        match raw.as_f64() {
            Some(offset) if offset.is_finite() && offset.abs() <= 1e7 => offset,
            _ => {
                untranslated.push(format!("dashOffset={raw}"));
                0.
            }
        }
    }

    fn parse_cut_corner_style(name: &str) -> Option<Option<crate::scene::CornerStyle>> {
        match name {
            "ROUNDED" => Some(None),
            "ANGLED" => Some(Some(crate::scene::CornerStyle::Angled)),
            "INSIDE_SQUARE" => Some(Some(crate::scene::CornerStyle::InsideSquare)),
            "INSIDE_ARC" => Some(Some(crate::scene::CornerStyle::InsideArc)),
            _ => None,
        }
    }

    fn restore_cut_corners(node: &mut Node, cut: &Value) {
        if str_of(cut, "sourceKind") != Some("RECTANGLE") {
            return;
        }
        let Some(raw_radii) = cut
            .get("radii")
            .and_then(Value::as_array)
            .filter(|r| r.len() == 4)
        else {
            return;
        };
        let mut radii = [0.; 4];
        for (slot, item) in radii.iter_mut().zip(raw_radii) {
            let Some(v) = item
                .as_f64()
                .filter(|v| v.is_finite() && (0. ..=1e7).contains(v))
            else {
                return;
            };
            *slot = v;
        }
        let smoothing = match cut.get("smoothing") {
            None => 0.,
            Some(val) => {
                let Some(s) = val
                    .as_f64()
                    .filter(|s| s.is_finite() && (0. ..=1.).contains(s))
                else {
                    return;
                };
                s
            }
        };
        let mut uniform_style = None;
        let mut per_corner_styles = None;
        if let Some(items) = cut
            .get("cornerStyles")
            .and_then(Value::as_array)
            .filter(|a| a.len() == 4)
        {
            let mut styles = [None; 4];
            for (slot, item) in styles.iter_mut().zip(items) {
                let Some(parsed) = item.as_str().and_then(Self::parse_cut_corner_style) else {
                    return;
                };
                *slot = parsed;
            }
            if styles.iter().any(Option::is_some) {
                per_corner_styles = Some(Box::new(styles));
            }
        } else if let Some(name) = str_of(cut, "uniformStyle") {
            let Some(parsed) = Self::parse_cut_corner_style(name) else {
                return;
            };
            uniform_style = parsed;
        } else {
            return;
        }
        node.kind = "rectangle".into();
        node.radii = radii;
        node.smoothing = smoothing;
        node.corner_style = uniform_style;
        node.corner_styles = per_corner_styles;
        node.network = None;
        node.vector_geometry = None;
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
        if document::is_code_layer_record(change) {
            untranslated.push("unsupported_feature:figma_code_layer".into());
        }
        let id = guid_string(change.get("guid").unwrap_or(&Value::Null));
        let mut node = crate::facet::sample_node(&id, kind);
        node.name = str_of(change, "name").unwrap_or_default().into();
        node.visible = bool_of(change, "visible").unwrap_or(true);
        node.locked = bool_of(change, "locked").unwrap_or(false);
        node.constrain_proportions = match bool_of(change, "proportionsConstrained") {
            Some(value) => value,
            None => Self::has_positive_aspect_ratio(change.get("targetAspectRatio")),
        };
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
        if is_lossy_v106_kind(fig_type) {
            node.bindings
                .insert("figSourceType".into(), fig_type.to_string());
            untranslated.push(format!(
                "FIG node type {fig_type} imported as stand-in {kind}"
            ));
        }
        node.mask = bool_of(change, "mask").unwrap_or(false);
        if str_of(change, "maskType") == Some("OUTLINE") {
            node.mask_type = Some("outline".into());
        } else if str_of(change, "maskType") == Some("LUMINANCE") {
            node.mask_type = Some("luminance".into());
        } else if let Some(mt) = str_of(change, "maskType").filter(|mt| *mt != "ALPHA") {
            untranslated.push(format!("maskType={mt}"));
        } else if str_of(change, "maskType").is_none()
            && bool_of(change, "maskIsOutline") == Some(true)
        {
            node.mask_type = Some("outline".into());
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
        // Polygon, star and partial ellipse corners use the scalar radius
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

        let node_size = Some([node.width, node.height]);
        let fill_paints_arr = change
            .get("fillPaints")
            .and_then(Value::as_array)
            .filter(|a| !a.is_empty())
            .or_else(|| change.get("backgroundPaints").and_then(Value::as_array));
        if let Some(paints) = fill_paints_arr {
            let mut slot_map: Vec<Option<usize>> = Vec::with_capacity(paints.len());
            for p in paints {
                if let Some(paint) = self.paint_for_node(p, node_size, untranslated) {
                    slot_map.push(Some(node.fills.len()));
                    node.fills.push(paint);
                } else {
                    slot_map.push(None);
                }
            }
            if slot_map.iter().any(Option::is_none)
                || paints.iter().any(|p| str_of(p, "type") == Some("PATTERN"))
            {
                node.bindings.insert(
                    "figFillSlotMap".into(),
                    serde_json::to_string(&slot_map).unwrap_or_default(),
                );
            }
        }
        let stroke_data_entries = change
            .get("strokeData")
            .and_then(|sd| sd.get("strokes"))
            .and_then(Value::as_array)
            .filter(|entries| !entries.is_empty());
        if let Some(entries) = stroke_data_entries {
            let clamp_border = |v: f64| {
                if v.is_finite() {
                    v.clamp(0., 10000.)
                } else {
                    0.
                }
            };
            let fallback_weight = change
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
                        .unwrap_or(fallback_weight),
                    change
                        .get("borderRightWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(fallback_weight),
                    change
                        .get("borderBottomWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(fallback_weight),
                    change
                        .get("borderLeftWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(fallback_weight),
                ];
                if !borders.iter().all(|v| (v - borders[0]).abs() < 1e-9) {
                    if crate::individual_stroke::supports_node(&node) {
                        node.stroke_weights = Some(Box::new(borders));
                    } else {
                        untranslated.push("borderStrokeWeightsIndependent(non-uniform)".into());
                    }
                }
            }
            let mut stroke_slot_map: Vec<Option<usize>> = Vec::new();
            let mut has_pattern = false;
            for entry in entries {
                if bool_of(entry, "isDeleted") == Some(true) {
                    continue;
                }
                let weight = entry
                    .get("strokeWeight")
                    .and_then(Value::as_f64)
                    .map(clamp_border)
                    .unwrap_or(fallback_weight);
                let cap = Self::stroke_cap(
                    str_of(entry, "strokeCap").or_else(|| str_of(change, "strokeCap")),
                );
                if let Some(marker) = &cap.2 {
                    untranslated.push(format!("strokeCap={marker}"));
                }
                let join = match str_of(entry, "strokeJoin")
                    .or_else(|| str_of(change, "strokeJoin"))
                    .unwrap_or("MITER")
                {
                    "ROUND" => "round",
                    "BEVEL" => "bevel",
                    _ => "miter",
                };
                let miter_limit = match authored_miter_limit(
                    entry.get("miterLimit").or_else(|| change.get("miterLimit")),
                ) {
                    Ok(limit) => limit,
                    Err(note) => {
                        untranslated.push(note);
                        4.
                    }
                };
                let dash = Self::parse_dash_pattern(
                    entry
                        .get("dashPattern")
                        .or_else(|| change.get("dashPattern")),
                );
                let dash_offset = Self::parse_dash_offset(
                    entry.get("dashOffset").or_else(|| change.get("dashOffset")),
                    untranslated,
                );
                let stroke_align =
                    match str_of(entry, "strokeAlign").or_else(|| str_of(change, "strokeAlign")) {
                        Some("INSIDE") => "inside",
                        Some("OUTSIDE") => "outside",
                        Some("OFFSET") => {
                            untranslated.push("strokeAlign=OFFSET->center".into());
                            "center"
                        }
                        _ => "center",
                    };
                let entry_paints = entry
                    .get("strokePaint")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                for p in entry_paints {
                    if str_of(p, "type") == Some("PATTERN") {
                        has_pattern = true;
                    }
                    if let Some(paint) = self.paint_for_node(p, node_size, untranslated) {
                        stroke_slot_map.push(Some(node.strokes.len()));
                        node.strokes.push(Stroke {
                            side_weights: None,
                            start_marker: Default::default(),
                            end_marker: cap.1,
                            id: String::new(),
                            paint,
                            width: weight,
                            align: stroke_align.into(),
                            cap: cap.0.into(),
                            join: join.into(),
                            miter_limit,
                            dash: dash.clone(),
                            dash_offset,
                            center_dashes: false,
                            visible: true,
                            width_profile: Vec::new(),
                        });
                    } else {
                        stroke_slot_map.push(None);
                    }
                }
            }
            if stroke_slot_map.iter().any(Option::is_none) || has_pattern {
                node.bindings.insert(
                    "figStrokeSlotMap".into(),
                    serde_json::to_string(&stroke_slot_map).unwrap_or_default(),
                );
            }
        } else if let Some(paints) = change.get("strokePaints").and_then(Value::as_array) {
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
            let dash = Self::parse_dash_pattern(change.get("dashPattern"));
            let dash_offset = Self::parse_dash_offset(change.get("dashOffset"), untranslated);
            let stroke_align = match str_of(change, "strokeAlign") {
                Some("INSIDE") => "inside",
                Some("OUTSIDE") => "outside",
                Some("OFFSET") => {
                    untranslated.push("strokeAlign=OFFSET->center".into());
                    "center"
                }
                _ => "center",
            };
            let mut stroke_slot_map: Vec<Option<usize>> = Vec::with_capacity(paints.len());
            for p in paints {
                if let Some(paint) = self.paint_for_node(p, node_size, untranslated) {
                    stroke_slot_map.push(Some(node.strokes.len()));
                    node.strokes.push(Stroke {
                        side_weights: None,
                        start_marker: Default::default(),
                        end_marker: cap.1,
                        id: String::new(),
                        paint,
                        width: weight,
                        align: stroke_align.into(),
                        cap: cap.0.into(),
                        join: join.into(),
                        miter_limit,
                        dash: dash.clone(),
                        dash_offset,
                        center_dashes: false,
                        visible: true,
                        width_profile: Vec::new(),
                    });
                } else {
                    stroke_slot_map.push(None);
                }
            }
            if stroke_slot_map.iter().any(Option::is_none)
                || paints.iter().any(|p| str_of(p, "type") == Some("PATTERN"))
            {
                node.bindings.insert(
                    "figStrokeSlotMap".into(),
                    serde_json::to_string(&stroke_slot_map).unwrap_or_default(),
                );
            }
        }
        if let Some(effects) = change.get("effects").and_then(Value::as_array) {
            for e in effects {
                let etype = str_of(e, "type").unwrap_or("");
                if matches!(etype, "REPEAT" | "SYMMETRY" | "CUSTOM") {
                    untranslated.push(format!("effectType={etype}"));
                    continue;
                }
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
                // FIG has one layer blur, so the archived type cannot spell out
                // the authored kernel effect. Our own namespace restores it
                // instead of downgrading the effect and changing the pixels.
                let kind = match str_of(e, "futureoxEffectKind") {
                    Some("gaussian-blur") if kind == "blur" => "gaussian-blur",
                    _ => kind,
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
                            material: None,
                            tint_color: None,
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
                    sketch_shadow_offset: false,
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
                    node.corner_radius = scalar_radius;
                    node.arc = Some(fig_arc(
                        f64_of(Some(arc), "startingAngle"),
                        f64_of(Some(arc), "endingAngle"),
                        f64_of(Some(arc), "innerRadius"),
                    ));
                }
            }
            "STAR" | "REGULAR_POLYGON" => {
                // Figma's default regular polygon has three sides; a star keeps
                // its 0.382 inner ratio when the field is omitted.
                let polygon = change.get("type").and_then(Value::as_str) == Some("REGULAR_POLYGON");
                node.points = change
                    .get("count")
                    .and_then(Value::as_u64)
                    .unwrap_or(if polygon { 3 } else { 5 }) as usize;
                // the native schema calls it starInnerScale
                node.inner_radius = change
                    .get("starInnerScale")
                    .and_then(Value::as_f64)
                    .unwrap_or(if polygon { 0. } else { 0.382 });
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
                // characters, authored typography, and rich runs survive.
                node.board = Some(
                    (crate::scene::BoardContent {
                        language: None,
                        kind: "sticky".into(),
                        rows: None,
                        columns: None,
                    })
                    .into(),
                );
                self.import_text(&mut node, change, untranslated);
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
                self.import_text(&mut node, change, untranslated);
            }
            "SHAPE_WITH_TEXT" => {
                let raw_shape = str_of(change, "shapeWithTextType").unwrap_or("SQUARE");
                let (kind, degraded) =
                    whiteboard_shape_kind(raw_shape).unwrap_or(("shape-whiteboard-square", true));
                if degraded {
                    untranslated.push(format!("shapeWithTextType={raw_shape}->{kind}"));
                }
                node.board = Some(
                    (crate::scene::BoardContent {
                        language: None,
                        kind: kind.into(),
                        rows: None,
                        columns: None,
                    })
                    .into(),
                );
                self.import_text(&mut node, change, untranslated);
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
                if let Some(merged) = change.get("tableMergedCells")
                    && !merged.is_null()
                {
                    node.bindings.insert(
                        "figTableMergedCells".into(),
                        serde_json::to_string(merged).unwrap_or_default(),
                    );
                }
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
                let label_position = change
                    .get("connectorTextMidpoint")
                    .and_then(|v| v.get("offset"))
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite() && (0. ..=1.).contains(v));
                node.connector = Some(
                    (crate::connectors::Connector {
                        from,
                        to,
                        style: style.into(),
                        label_position,
                        label_background: None,
                    })
                    .into(),
                );
                // Preserve connector label characters cleanly (never leave placeholder text).
                node.text = change
                    .get("textData")
                    .and_then(|td| str_of(td, "characters"))
                    .unwrap_or("")
                    .into();
                if let Some(cps) = change
                    .get("connectorControlPoints")
                    .and_then(Value::as_array)
                    .filter(|a| !a.is_empty())
                {
                    node.bindings.insert(
                        "figConnectorControlPoints".into(),
                        serde_json::to_string(cps).unwrap_or_default(),
                    );
                    untranslated.push(format!("connectorControlPoints={}", cps.len()));
                }
                let start_cap = str_of(change, "connectorStartCap");
                let end_cap = str_of(change, "connectorEndCap");
                if start_cap.is_some() || end_cap.is_some() {
                    if node.strokes.is_empty() {
                        let mut p = blank_paint("solid");
                        p.color = "#000000".into();
                        node.strokes.push(Stroke {
                            side_weights: None,
                            start_marker: Marker::None,
                            end_marker: Marker::None,
                            id: String::new(),
                            paint: p,
                            width: change
                                .get("strokeWeight")
                                .and_then(Value::as_f64)
                                .filter(|v| v.is_finite() && *v > 0.)
                                .unwrap_or(2.),
                            align: "center".into(),
                            cap: "butt".into(),
                            join: "miter".into(),
                            miter_limit: 4.,
                            dash: String::new(),
                            dash_offset: 0.,
                            center_dashes: false,
                            visible: true,
                            width_profile: Vec::new(),
                        });
                    }
                    if let Some(sc) = start_cap {
                        let mapped = Self::stroke_cap(Some(sc));
                        if let Some(unknown) = mapped.2 {
                            untranslated.push(format!("connectorStartCap={unknown}"));
                        }
                        for stroke in &mut node.strokes {
                            stroke.start_marker = mapped.1;
                            if mapped.0 != "butt" {
                                stroke.cap = mapped.0.into();
                            }
                        }
                    }
                    if let Some(ec) = end_cap {
                        let mapped = Self::stroke_cap(Some(ec));
                        if let Some(unknown) = mapped.2 {
                            untranslated.push(format!("connectorEndCap={unknown}"));
                        }
                        for stroke in &mut node.strokes {
                            stroke.end_marker = mapped.1;
                            if mapped.0 != "butt" {
                                stroke.cap = mapped.0.into();
                            }
                        }
                    }
                }
            }
            _ => {}
        }
        // vector networks: blob index → binary network → kernel geometry
        if matches!(fig_type, "VECTOR" | "BRUSH" | "TEXT_PATH")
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
            let mut corner_round_failed = false;
            if scalar_radius > 0. || vd.get("styleOverrideTable").is_some() {
                if !crate::fig_geometry::round_network(
                    &mut decoded,
                    scalar_radius,
                    node.smoothing,
                    vd.get("styleOverrideTable").unwrap_or(&Value::Null),
                )
                .map_err(Error::Malformed)?
                {
                    corner_round_failed = scalar_radius > 0.;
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
            if let Some(modes) = decoded.curve_modes
                && let Some(ref mut net) = decoded.network
            {
                net.curve_modes = Some(Box::new(modes));
            }
            node.network = decoded.network.map(Into::into);
            node.vector_geometry = decoded.vector_geometry;
            let has_endpoint_caps =
                decoded.start_stroke_cap.is_some() || decoded.end_stroke_cap.is_some();
            if let Some(name) = decoded.stroke_cap.as_deref() {
                let cap = Self::stroke_cap(Some(name));
                if let Some(unknown) = cap.2 {
                    untranslated.push(format!("strokeCap={unknown}"));
                }
                for stroke in &mut node.strokes {
                    stroke.cap = cap.0.into();
                    if !has_endpoint_caps {
                        stroke.end_marker = cap.1;
                    }
                }
            }
            if has_endpoint_caps {
                let start_mapped = decoded
                    .start_stroke_cap
                    .as_deref()
                    .map(|n| Self::stroke_cap(Some(n)));
                let end_mapped = decoded
                    .end_stroke_cap
                    .as_deref()
                    .map(|n| Self::stroke_cap(Some(n)));
                if let Some((_, _, Some(ref u))) = start_mapped {
                    untranslated.push(format!("startStrokeCap={u}"));
                }
                if let Some((_, _, Some(ref u))) = end_mapped {
                    untranslated.push(format!("endStrokeCap={u}"));
                }
                for stroke in &mut node.strokes {
                    stroke.start_marker = start_mapped.as_ref().map_or(Marker::None, |m| m.1);
                    stroke.end_marker = end_mapped.as_ref().map_or(Marker::None, |m| m.1);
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
            if corner_round_failed {
                node.bindings
                    .insert("figCornerRoundFallback".into(), "true".into());
            }
        }
        if matches!(fig_type, "VECTOR" | "BRUSH")
            && let Some(entries) = change
                .get("fillGeometry")
                .and_then(Value::as_array)
                .filter(|v| !v.is_empty())
        {
            let (fill, rule) = self.baked_geometry(entries)?;
            let corner_fallback = node.bindings.remove("figCornerRoundFallback").is_some();
            let stroke = if change.get("strokeBrushGuid").is_some()
                || fig_type == "BRUSH" && node.strokes.is_empty()
                || corner_fallback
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
        node.bindings.remove("figCornerRoundFallback");
        if fig_type == "VECTOR"
            && let Some(cut) = change.get("futureoxCutCorners").filter(|v| v.is_object())
        {
            Self::restore_cut_corners(&mut node, cut);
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
        let style_table = record["vectorData"]["styleOverrideTable"].as_array();
        let style_has_fill = |sid: u64| -> bool {
            sid != 0
                && style_table.is_some_and(|table| {
                    table.iter().any(|entry| {
                        entry["styleID"].as_u64() == Some(sid) && entry.get("fillPaints").is_some()
                    })
                })
        };
        let Some(entries) = record["fillGeometry"].as_array().filter(|entries| {
            let mixed_winding = entries
                .iter()
                .any(|entry| matches!(str_of(entry, "windingRule"), Some("ODD" | "EVENODD")))
                && entries
                    .iter()
                    .any(|entry| str_of(entry, "windingRule") == Some("NONZERO"));
            let styled_multi_region = entries.len() > 1
                && entries
                    .iter()
                    .any(|entry| style_has_fill(entry["styleID"].as_u64().unwrap_or(0)));
            mixed_winding || styled_multi_region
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
        let mixed_winding = entries
            .iter()
            .any(|entry| matches!(str_of(entry, "windingRule"), Some("ODD" | "EVENODD")))
            && entries
                .iter()
                .any(|entry| str_of(entry, "windingRule") == Some("NONZERO"));
        let source = &record["vectorData"];
        let blob = source["vectorNetworkBlob"]
            .as_u64()
            .and_then(|id| self.kiwi_blob(id));
        if mixed_winding && blob.is_none() {
            return Err(Error::Malformed(
                "Mixed FIG fill geometry has no source network".into(),
            ));
        }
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
        let decoded = match blob {
            Some(blob) => Some(
                crate::fig_geometry::decode_network_stroke(blob, scale.0, scale.1)
                    .map_err(Error::Malformed)?,
            ),
            None => None,
        };
        if mixed_winding
            && decoded
                .as_ref()
                .is_some_and(|d| d.region_styles.len() != entries.len())
        {
            return Err(Error::Unsupported(
                "Mixed FIG fill geometry does not cover every source region".into(),
            ));
        }
        let mut children = Vec::with_capacity(entries.len() + 1);
        let mut commands = 0usize;
        for (index, entry) in entries.iter().enumerate() {
            let style = entry["styleID"].as_u64().unwrap_or(0);
            let (path, rule) = self.baked_geometry(std::slice::from_ref(entry))?;
            if mixed_winding
                && let Some(ref d) = decoded
                && (u64::from(d.region_styles[index]) != style || d.region_windings[index] != rule)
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
                        .filter_map(|paint| {
                            self.paint_for_node(paint, Some([layer.width, layer.height]), notes)
                        })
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
        if !layer.strokes.is_empty()
            && let Some(d) = decoded
        {
            let mut stroke =
                crate::facet::sample_node(&format!("{}:region-stroke", layer.id), "vector");
            stroke.name = "Source stroke".into();
            stroke.width = layer.width;
            stroke.height = layer.height;
            stroke.strokes = std::mem::take(&mut layer.strokes);
            stroke.vector_geometry = d.vector_geometry;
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
                    if has_fig_automatic_line_height(
                        change,
                        node.font_size,
                        self.futureox_generator,
                    ) {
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
        if let Some(dec_style) =
            str_of(change, "textDecorationStyle").filter(|s| !matches!(*s, "SOLID" | "NONE"))
        {
            untranslated.push(format!("textDecorationStyle={dec_style}"));
        }
        if bool_of(change, "textDecorationSkipInk") == Some(false) {
            untranslated.push("textDecorationSkipInk=false".into());
        }
        if change
            .get("textDecorationThickness")
            .is_some_and(|v| !v.is_null())
        {
            untranslated.push("textDecorationThickness".into());
        }
        if change
            .get("textDecorationOffset")
            .is_some_and(|v| !v.is_null())
        {
            untranslated.push("textDecorationOffset".into());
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

impl FigImporter<'_> {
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
            // Legacy stackCounterAlign is the older spelling of
            // stackChildAlignSelf (self alignment inside the parent stack), so
            // validate its vocabulary here and map it in the child section.
            if let Some(value) = record.get("stackCounterAlign")
                && !value.is_null()
            {
                let Some(token) = value.as_str() else {
                    return Err(layout_unsupported("stackCounterAlign", &value.to_string()));
                };
                stack_self_align("stackCounterAlign", token)?;
            }
            // Older layout generations have different contracts; only the
            // neutral legacy values (or absence) may be ignored (TS :279-290).
            let legacy_neutral: [(&str, bool); 4] = [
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
            if let Some(cac) = str_of(record, "stackCounterAlignContent")
                && cac != "AUTO"
                && !(mode != Flow::Grid
                    && enum_str(record, "stackWrap") == Some("WRAP")
                    && cac == "SPACE_BETWEEN")
            {
                if cac == "SPACE_BETWEEN" {
                    // Dormant SPACE_BETWEEN retained by Figma when wrap is off.
                    untranslated
                        .push("dormant stackCounterAlignContent=SPACE_BETWEEN ignored".into());
                } else {
                    return Err(layout_unsupported("stackCounterAlignContent", cac));
                }
            }
            let legacy_pad = match record.get("stackPadding") {
                None | Some(Value::Null) => None,
                Some(v) => {
                    let p = v
                        .as_f64()
                        .filter(|p| p.is_finite() && (0. ..=1e5).contains(p));
                    match p {
                        Some(p) => Some(p),
                        None => return Err(layout_unsupported("stackPadding", &v.to_string())),
                    }
                }
            };
            let fallback_pad = legacy_pad.unwrap_or(0.);
            let horizontal = if record.get("stackHorizontalPadding").is_some() {
                distance(record, "stackHorizontalPadding")?
            } else {
                fallback_pad
            };
            let vertical = if record.get("stackVerticalPadding").is_some() {
                distance(record, "stackVerticalPadding")?
            } else {
                fallback_pad
            };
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
                        borders_affect_layout: bool_of(record, "bordersTakeSpace")
                            .or_else(|| bool_of(record, "strokesIncludedInLayout"))
                            .unwrap_or(false),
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
                // A wrapping FIG stack has a single cross-axis alignment and it
                // places the wrapped line group. Sketch keeps line-group and
                // per-item alignment apart, so the source value must also
                // reach `sketch_wrap_alignment`; otherwise every exported line
                // silently collapses to the top edge.
                let sketch_wrap_alignment = match (wrap, align_content, align) {
                    (true, None, Align::Center | Align::UnsafeCenter) => Some(Align::Center),
                    (true, None, Align::End | Align::UnsafeEnd) => Some(Align::End),
                    _ => None,
                };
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
                    sketch_wrap_alignment,
                    borders_affect_layout: bool_of(record, "bordersTakeSpace")
                        .or_else(|| bool_of(record, "strokesIncludedInLayout"))
                        .unwrap_or(false),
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
            let (self_field, self_value) = match record.get("stackChildAlignSelf") {
                Some(value) if !value.is_null() => ("stackChildAlignSelf", Some(value)),
                _ => (
                    "stackCounterAlign",
                    record
                        .get("stackCounterAlign")
                        .filter(|value| !value.is_null()),
                ),
            };
            let self_align = match self_value {
                Some(value) => {
                    let Some(token) = value.as_str() else {
                        return Err(layout_unsupported(self_field, &value.to_string()));
                    };
                    stack_self_align(self_field, token)?
                }
                None => None,
            };
            if !grow.is_finite() || grow < 0. || grow > 1e5 {
                return Err(layout_unsupported(
                    "stackChildPrimaryGrow",
                    &grow.to_string(),
                ));
            }
            if grow > 0. && (grow - 1.).abs() > 1e-9 {
                untranslated.push(format!("stackChildPrimaryGrow={grow}->fill"));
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
                untranslated.push(format!(
                    "gridChildAlign={},{}(degraded to horizontal)",
                    str_of(record, "gridChildHorizontalAlign").unwrap_or("MIN"),
                    str_of(record, "gridChildVerticalAlign").unwrap_or("MIN")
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
                // An explicit zero or f32(0.01) round-off minimum clamps to 0.01.
                if !maximum && component >= 0. && component < 0.01 {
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
                frame_scoped: None,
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

#[cfg(test)]
mod tests;
