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
pub use swatches::set_sketch_appearance;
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

/// `.fig`-specific ZIP reader that normalizes a single leading `./` prefix and
/// grants `canvas.fig` (case-insensitively) the full document-entry byte limit.
pub fn read_fig_zip_public(bytes: &[u8]) -> std::result::Result<BTreeMap<String, Vec<u8>>, String> {
    read_fig_zip(bytes).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// format detection
// ---------------------------------------------------------------------------

fn sketch_archive_markers(files: &BTreeMap<String, Vec<u8>>) -> bool {
    let Some(doc_bytes) = files.get("document.json") else {
        return false;
    };
    if files.contains_key("meta.json") {
        return true;
    }
    if files.contains_key("canvas.fig") {
        return false;
    }
    serde_json::from_slice::<Value>(doc_bytes).is_ok_and(|doc| {
        doc.get("_class").and_then(Value::as_str) == Some("document")
            || doc.get("pages").and_then(Value::as_array).is_some()
    })
}

/// A `.sketch` bundle is a zip whose root holds `document.json` (with optional
/// `meta.json`), or a legacy `<v43` monolithic SQLite3 `.sketch` archive (`payload.main`).
pub fn is_sketch_file(bytes: &[u8]) -> bool {
    if crate::sketch::legacy_sqlite::is_sqlite_header(bytes) {
        return crate::sketch::legacy_sqlite::has_sketch_payload(bytes);
    }
    matches!(read_zip(bytes), Ok(files) if sketch_archive_markers(&files))
}

/// A `.fig` bundle is a zip containing `canvas.fig` (Kiwi scene graph) or a
/// raw `fig-kiwi` stream.
pub fn is_fig_file(bytes: &[u8]) -> bool {
    bytes.starts_with(b"fig-kiwi") || is_fig_archive(bytes)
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
    let sniffed = read_fig_zip(bytes);
    let sketch = matches!(&sniffed, Ok(files) if sketch_archive_markers(files));
    let fig = matches!(&sniffed, Ok(files) if fig_archive_markers(files));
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

#[path = "sketch_styles.rs"]
mod sketch_styles;
use sketch_styles::*;
pub(crate) use sketch_styles::{
    FADE_WARNING, SketchProgressiveBlur, legacy_sketch_group_blur, sketch_blur_enabled,
    sketch_blurs, sketch_border_weights, sketch_center_dashes, sketch_container_corners,
    sketch_fixed_line_baseline, sketch_frame_background_already_in_style, sketch_glass,
    sketch_progressive_blur, sketch_radius, sketch_rectangle_style, sketch_smooth_corner_value,
    sketch_style_miter_limit, sketch_vertical_alignment,
};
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
        // A native-size grid tile carries its FIG-authored zoom in `scale`.
        // Collapsing the sentinel to 1 here would silently turn 50%/200%
        // tiles into 100% on Sketch export (issue #3751). No image extent is
        // needed for this branch: the cell is the source image itself.
        let scale = tile.scale;
        return (scale.is_finite() && scale > 0.).then_some(scale);
    }
    let extent = extent?;
    if extent.iter().any(|v| !v.is_finite() || *v <= 0.) {
        return None;
    }
    // Spacing is a transparent gap, not additional image scale.
    let size = if tile.spacing == [0., 0.] {
        tile.resolve(extent)
    } else {
        let mut content = tile.clone();
        content.spacing = [0., 0.];
        content.resolve(extent)
    };
    let x = size[0] / extent[0];
    let y = size[1] / extent[1];
    let uniform =
        x.is_finite() && x > 0. && (x - y).abs() <= x.abs().max(y.abs()) * 8. * f64::EPSILON;
    // Imported Sketch tiles store their native whole-pixel cell
    // (`ceil(extent * scale)`), which is not a uniform ratio of the image
    // extent. Recover a scale inside the ceil interval that re-imports to the
    // same cell. This also covers a uniform ratio whose binary representation
    // drifts past the cell boundary on multiplication (issue #3752).
    if size.iter().all(|v| *v >= 1. && v.fract() == 0.) {
        let exact_round_trips =
            (extent[0] * x).ceil() == size[0] && (extent[1] * x).ceil() == size[1];
        if !(uniform && exact_round_trips) {
            let lo = ((size[0] - 1.) / extent[0]).max((size[1] - 1.) / extent[1]);
            let hi = x.min(y);
            if lo.is_finite() && hi.is_finite() && lo < hi {
                return Some((lo + hi) * 0.5);
            }
        }
    }
    if uniform {
        return Some(x);
    }
    None
}

fn kind_for_class(class: &str) -> &'static str {
    match class {
        "artboard" | "frame" | "canvasFrame" => "frame",
        "symbolMaster" => "frame",
        "group" | "shapeGroup" | "symbolInstance" => "group",
        "rectangle" => "rect",
        "oval" => "ellipse",
        "star" => "star",
        "polygon" => "polygon",
        "triangle" | "shapePath" | "shape" | "customShape" => "path",
        "text" => "text",
        "bitmap" => "image",
        "slice" => "slice",
        "hotspot" => "rectangle", // Paintless hit region; prototype actions use the shared player.
        _ => "group",
    }
}

/// Resolve a Sketch image reference against the archive file table.
/// Supports normalized separators (`\` -> `/`, leading `./`), exact lookup,
/// case-insensitive filename matching (`images/upper.png` <-> `images/upper.PNG`),
/// and missing-extension refs (`images/noext` <-> `images/noext.png`).
pub(super) fn lookup_archive_image<'a>(
    files: &'a BTreeMap<String, Vec<u8>>,
    reference: &str,
) -> Option<(&'a String, &'a Vec<u8>)> {
    let replaced = reference.replace('\\', "/");
    let mut norm = replaced.as_str();
    while let Some(rest) = norm.strip_prefix("./") {
        norm = rest;
    }
    norm = norm.trim_start_matches('/');
    if norm.is_empty() {
        return None;
    }
    let with_images = if norm.starts_with("images/") {
        norm.to_owned()
    } else {
        format!("images/{norm}")
    };
    if let Some(hit) = files
        .get_key_value(&with_images)
        .or_else(|| files.get_key_value(norm))
    {
        return Some(hit);
    }
    let with_images_lower = with_images.to_ascii_lowercase();
    let norm_lower = norm.to_ascii_lowercase();
    // Pass 1: case-insensitive exact match.
    if let Some(hit) = files.iter().find(|(k, _)| {
        let kl = k.to_ascii_lowercase();
        kl == with_images_lower || kl == norm_lower
    }) {
        return Some(hit);
    }
    // Pass 2: missing extension in `_ref` (e.g. `images/noext` -> `images/noext.png`),
    // or extension present in `_ref` while archive stores bare hash (`images/noext`).
    let prefix_dot = format!("{with_images_lower}.");
    if let Some(hit) = files.iter().find(|(k, _)| {
        let kl = k.to_ascii_lowercase();
        kl.strip_prefix(&prefix_dot)
            .is_some_and(|ext| !ext.is_empty() && !ext.contains('/'))
    }) {
        return Some(hit);
    }
    if let Some((stem, ext)) = with_images_lower.rsplit_once('.')
        && !ext.contains('/')
        && let Some(hit) = files.iter().find(|(k, _)| k.to_ascii_lowercase() == stem)
    {
        return Some(hit);
    }
    None
}

#[cfg(feature = "pdf-interop")]
fn rasterize_sketch_pdf_asset(bytes: &[u8]) -> Option<String> {
    let mut doc = crate::pdf_import::import_pdf(bytes).ok()?;
    let page = doc.pages.first()?.clone();
    let frame_id = page.children.first()?.clone();
    let (w, h) = {
        let frame = doc.nodes.get_mut(&frame_id)?;
        // Embedded Sketch PDF assets (such as Apple iOS UI Kit icons) composite
        // on a transparent canvas rather than an opaque white paper sheet.
        frame.fills.clear();
        (frame.width, frame.height)
    };
    if !(w.is_finite() && h.is_finite() && w > 0. && h > 0.) {
        return None;
    }
    let max_dim = 2048.0_f64;
    let scale = (2.0_f64).min(max_dim / w.max(h)).max(1.0 / w.max(h));
    let px_w = (w * scale).round().clamp(1.0, max_dim) as u32;
    let px_h = (h * scale).round().clamp(1.0, max_dim) as u32;
    let zoom = (px_w as f64 / w).min(px_h as f64 / h);
    let mut engine = crate::Engine::new();
    let encoded_doc = serde_json::to_string(&doc).ok()?;
    engine.load_document(&encoded_doc).ok()?;
    let rgba = engine
        .render(&crate::RenderOptions {
            page_id: page.id,
            width: px_w,
            height: px_h,
            view: crate::View { x: 0., y: 0., zoom },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: crate::fidelity::RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .ok()?;
    let img = image::RgbaImage::from_raw(px_w, px_h, rgba)?;
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut out, image::ImageFormat::Png)
        .ok()?;
    Some(image_data_uri(out.get_ref()))
}

#[cfg(not(feature = "pdf-interop"))]
fn rasterize_sketch_pdf_asset(_bytes: &[u8]) -> Option<String> {
    None
}

/// Encode a Sketch archive image asset into a validated embedded raster data
/// URI (`png`/`jpeg`/`webp`/`gif`/`tiff`). Embedded `.pdf` assets (Apple iOS
/// Sketch Kit standard) are rasterized cleanly via the kernel PDF renderer;
/// non-raster/unsupported assets (`.svg`, `.heic`, `.bmp`, or unreadable PDFs)
/// fail explicitly instead of emitting invalid `application/octet-stream` URIs.
pub(super) fn sketch_image_data_uri(bytes: &[u8]) -> std::result::Result<String, &'static str> {
    let mime = sniff_image_mime(bytes);
    if is_embedded_raster_mime(mime) {
        return Ok(image_data_uri(bytes));
    }
    match mime {
        "application/pdf" => {
            rasterize_sketch_pdf_asset(bytes).ok_or("sketch-image-asset-pdf-unsupported")
        }
        "image/svg+xml" => Err("sketch-image-asset-svg-unsupported"),
        "image/heic" => Err("sketch-image-asset-heic-unsupported"),
        "image/bmp" => Err("sketch-image-asset-bmp-unsupported"),
        _ => Err("sketch-image-asset-unsupported-format"),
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
    symbol_master: bool,
}

fn sketch_parametric_corner_radius(points: &[Value]) -> Option<f64> {
    let mut uniform = None;
    for point in points {
        let radius = match point.get("cornerRadius") {
            Some(value) => value
                .as_f64()
                .filter(|radius| (0. ..=MAX_SKETCH_RADIUS).contains(radius))?,
            None => 0.,
        };
        if uniform.is_some_and(|expected| expected != radius) {
            return None;
        }
        uniform = Some(radius);
    }
    uniform
}

struct Importer<'a> {
    source_bitmaps: &'a SourceBitmapRefs,
    image_sources: std::cell::RefCell<
        std::collections::HashMap<&'a str, std::result::Result<std::sync::Arc<str>, &'static str>>,
    >,
    unsupported_image_assets: std::cell::RefCell<std::collections::BTreeSet<&'static str>>,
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
    fn pattern_tile_scale(&self, part: &Value) -> Option<f64> {
        let scale = part
            .get("patternTileScale")
            .and_then(Value::as_f64)
            .unwrap_or(1.);
        (scale.is_finite() && scale > 0.).then_some(scale)
    }
    fn pattern_exact_size(&self, part: &Value) -> Option<[f64; 2]> {
        let scale = self.pattern_tile_scale(part)?;
        if scale == 1. {
            return Some([0., 0.]);
        }
        let reference = part.pointer("/image/_ref")?.as_str()?;
        let extent = if let Some((_, dims)) = self.source_bitmap(reference) {
            dims.map(f64::from)
        } else {
            let (_, bytes) = lookup_archive_image(self.files, reference)?;
            bitmap_extent(bytes)?
        };
        Some(extent.map(|value| value * scale))
    }
    fn pattern_size(&self, part: &Value) -> Option<[f64; 2]> {
        // Native Sketch rasterizes a tiled image into a whole-pixel pattern
        // cell, so the cell extends to ceil(imageExtent * patternTileScale).
        // Sampling the source at a fractional period drifts against native.
        let exact = self.pattern_exact_size(part)?;
        let size = exact.map(f64::ceil);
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

    fn hydrate_inline_layer_style_images(&self, style: &mut Value) {
        for key in ["fills", "borders"] {
            let Some(parts) = style.get_mut(key).and_then(Value::as_array_mut) else {
                continue;
            };
            for part in parts {
                if let Some(uri) = self.image_ref(part)
                    && let Some(img) = part.get_mut("image").and_then(Value::as_object_mut)
                {
                    img.insert("_resolvedDataUri".into(), Value::String(uri.to_string()));
                }
            }
        }
    }

    fn collect_legacy_sketch_overrides(
        &self,
        prefix: Option<&str>,
        map: &Map<String, Value>,
        depth: usize,
        count: &mut usize,
        overrides: &mut crate::components::Overrides,
        import_lossy: &mut Vec<String>,
    ) {
        if depth > 16 || *count >= 4096 {
            return;
        }
        for (key, value) in map {
            if *count >= 4096 {
                break;
            }
            if key.is_empty() || key == "_class" || key == "overrideName" {
                continue;
            }
            if key == "symbolID"
                && value.is_string()
                && let Some(target) = prefix
            {
                let (path, leaf) = match target.rfind('/') {
                    Some(i) => (target[..i].to_owned(), &target[i + 1..]),
                    None => ("self".to_owned(), target),
                };
                *count += 1;
                overrides
                    .entry(path)
                    .or_default()
                    .insert(format!("{leaf}_symbolID"), value.clone());
                continue;
            }
            let full_path = match prefix {
                Some(p) => format!("{p}/{key}"),
                None => key.clone(),
            };
            let (clean_path, leaf) = match full_path.rfind('/') {
                Some(i) => (full_path[..i].to_owned(), &full_path[i + 1..]),
                None => ("self".to_owned(), full_path.as_str()),
            };
            match value {
                Value::String(_) => {
                    *count += 1;
                    overrides
                        .entry(clean_path)
                        .or_default()
                        .insert(format!("{leaf}_stringValue"), value.clone());
                }
                Value::Bool(_) => {
                    *count += 1;
                    overrides
                        .entry(clean_path)
                        .or_default()
                        .insert(format!("{leaf}_isVisible"), value.clone());
                }
                Value::Object(obj) => {
                    let cls = obj.get("_class").and_then(Value::as_str);
                    if obj.get("_ref").and_then(Value::as_str).is_some()
                        || cls == Some("MSJSONFileReference")
                        || obj.get("_ref_class").and_then(Value::as_str) == Some("MSImageData")
                    {
                        let field = format!("{leaf}_image");
                        let resolved = match sketch_override_value_from_native(
                            self.files,
                            self.source_bitmaps,
                            &field,
                            value,
                        ) {
                            Some(v) => v,
                            None => {
                                import_lossy.push(format!(
                                    "override-{full_path}_image-image-ref-unresolved"
                                ));
                                value.clone()
                            }
                        };
                        *count += 1;
                        overrides
                            .entry(clean_path)
                            .or_default()
                            .insert(field, resolved);
                    } else if cls == Some("style") {
                        let mut cloned = value.clone();
                        self.hydrate_inline_layer_style_images(&mut cloned);
                        *count += 1;
                        overrides
                            .entry(clean_path)
                            .or_default()
                            .insert(format!("{leaf}_layerStyle"), cloned);
                    } else if cls == Some("color") {
                        *count += 1;
                        overrides
                            .entry(clean_path)
                            .or_default()
                            .insert(format!("{leaf}_tintColor"), value.clone());
                    } else {
                        self.collect_legacy_sketch_overrides(
                            Some(&full_path),
                            obj,
                            depth + 1,
                            count,
                            overrides,
                            import_lossy,
                        );
                    }
                }
                _ => {}
            }
        }
    }

    fn image_ref(&self, layer: &Value) -> Option<std::sync::Arc<str>> {
        if let Some(uri) = layer
            .pointer("/image/_resolvedDataUri")
            .and_then(Value::as_str)
            .filter(|uri| uri.starts_with("data:image/"))
        {
            return Some(std::sync::Arc::from(uri));
        }
        let reference = layer.get("image").and_then(|i| i.get("_ref"))?.as_str()?;
        if let Some((uri, _)) = self.source_bitmap(reference) {
            return Some(uri.clone());
        }
        let (key, bytes) = lookup_archive_image(self.files, reference)?;
        // The same immutable archive asset is often painted by many layers.
        // Encode or rasterize it once; each node owns its resolved data URI.
        let cached = self
            .image_sources
            .borrow_mut()
            .entry(key.as_str())
            .or_insert_with(|| sketch_image_data_uri(bytes).map(std::sync::Arc::from))
            .clone();
        match cached {
            Ok(uri) => Some(uri),
            Err(reason) => {
                self.unsupported_image_assets.borrow_mut().insert(reason);
                None
            }
        }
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
        if part
            .pointer("/image/_resolvedDataUri")
            .and_then(Value::as_str)
            .is_some_and(|uri| uri.starts_with("data:image/"))
        {
            return true;
        }
        part.get("image")
            .and_then(|i| i.get("_ref"))
            .and_then(Value::as_str)
            .map(|r| {
                self.source_bitmap(r).is_some() || lookup_archive_image(self.files, r).is_some()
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
                        if is_border && self.futureox_archive {
                            return solid_paint(c, base_opacity, blend, self.color_space);
                        }
                        // Sketch stores solid fill and solid border opacity in
                        // color.alpha (and legacy Sketch mirrored it in
                        // contextSettings.opacity). Put it on the editable
                        // opacity control with straight RGB instead of squaring
                        // color.alpha * contextSettings.opacity.
                        let alpha = color_alpha(c);
                        let effective = if is_border && alpha == 1. && base_opacity < 1. {
                            base_opacity
                        } else {
                            alpha
                        };
                        let mut paint = solid_paint(c, effective, blend, self.color_space);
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
        // Sketch 2026 writes markers at `style.{start,end}MarkerType`; older
        // archives kept them inside borderOptions. Accept both, preferring the
        // standard style field.
        let marker_code = |key: &str| {
            style
                .get(key)
                .and_then(Value::as_i64)
                .or_else(|| options.get(key).and_then(Value::as_i64))
        };
        let start_marker = marker_code("startMarkerType")
            .map(|code| marker_of(code, lossy))
            .unwrap_or_default();
        let end_marker = marker_code("endMarkerType")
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
        let mut push_shadow = |parts: Vec<&Value>, inner: bool| {
            let ordered: Vec<&Value> = if inner {
                parts
            } else {
                parts.into_iter().rev().collect()
            };
            for part in ordered {
                let (ctx_opacity, ctx_blend) = blend_of(part);
                let color_val = part.get("color");
                let color_alpha_val = color_val.map(color_alpha).unwrap_or(1.);
                let effective_opacity = (color_alpha_val * ctx_opacity).clamp(0., 1.);
                let color = match color_val {
                    Some(c) if self.color_space == ColorSpace::DisplayP3 => {
                        sketch_css_color(c, self.color_space, 1.)
                    }
                    Some(c) => {
                        let resolved = adaptable_resolved(c);
                        let channels = ["red", "green", "blue"].map(|k| f64_at(resolved, k));
                        if channels.into_iter().all(|v| {
                            (0. ..=1.).contains(&v)
                                && (v - (255. * v).round() / 255.).abs() <= 1e-15
                        }) {
                            color_hex(c)
                        } else {
                            sketch_css_color(c, self.color_space, 1.)
                        }
                    }
                    None => "#000000".into(),
                };
                let blend = if crate::blend::valid_mode(&ctx_blend) {
                    ctx_blend
                } else {
                    "normal".into()
                };
                out.push(Effect {
                    id: String::new(),
                    kind: if inner { "inner-shadow" } else { "shadow" }.into(),
                    visible: bool_at(part, "isEnabled"),
                    radius: f64_at(part, "blurRadius"),
                    x: f64_at(part, "offsetX"),
                    y: f64_at(part, "offsetY"),
                    spread: f64_at(part, "spread"),
                    color,
                    opacity: effective_opacity,
                    blend,
                    amount: 0.,
                    glass: None,
                    texture: None,
                    noise: None,
                    gradient_blur: None,
                    inactive_gradient_blur: None,
                    show_shadow_behind_node: None,
                    shadow_knockout: !inner,
                    sketch_shadow_offset: !inner,
                    sketch_backdrop: false,
                    color_controls: None,
                    zoom_blur: None,
                    motion_angle: 0.,
                    motion_zoom_origin: None,
                });
            }
        };
        // Sketch 2026 stores inner shadows inside `style.shadows[]` marked with
        // `isInnerShadow: true` (or `_class: "innerShadow"`), while older Sketch
        // stores them in `style.innerShadows[]`. Partition modern `shadows[]`
        // and prefer inline inner shadows when dual-written (#4653).
        let mut outer_shadows = Vec::new();
        let mut inline_inner_shadows = Vec::new();
        if let Some(parts) = style.get("shadows").and_then(Value::as_array) {
            for part in parts {
                let is_inner = bool_at(part, "isInnerShadow")
                    || part.get("_class").and_then(Value::as_str) == Some("innerShadow");
                if is_inner {
                    inline_inner_shadows.push(part);
                } else {
                    outer_shadows.push(part);
                }
            }
        }
        push_shadow(outer_shadows, false);
        if !inline_inner_shadows.is_empty() {
            push_shadow(inline_inner_shadows, true);
        } else if let Some(parts) = style.get("innerShadows").and_then(Value::as_array) {
            push_shadow(parts.iter().collect(), true);
        }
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
                        sketch_shadow_offset: false,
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
                    sketch_shadow_offset: false,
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
        let path_field_for_kind = |key| {
            layer
                .as_object()
                .and_then(|fields| crate::sketch::path_field(fields, key))
        };
        let primitive_points = path_field_for_kind("points").and_then(Value::as_array);
        let primitive_has_points = primitive_points.is_some_and(|points| !points.is_empty());
        let mut param_corner_radius = None;
        let mut param_corner_radius_as_path = false;
        if matches!(class, "star" | "polygon")
            && let Some(points) = primitive_points.filter(|points| !points.is_empty())
        {
            match sketch_parametric_corner_radius(points) {
                Some(radius) => param_corner_radius = Some(radius),
                None => param_corner_radius_as_path = true,
            }
        }
        let primitive_as_path = matches!(class, "rectangle" | "oval" | "star" | "polygon")
            && primitive_has_points
            && (bool_at(layer, "edited")
                || sketch_bool(path_field_for_kind("isClosed")) == Some(false)
                || param_corner_radius_as_path);
        let kind = if is_section {
            "section"
        } else if modern_frame {
            "frame"
        } else if primitive_as_path {
            "path"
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
        if param_corner_radius_as_path {
            import_lossy.push("parametric-corner-radius-not-scalar;explicit-path".into());
        }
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
                | "customShape"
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
        node.visible = sketch_bool(layer.get("isVisible")).unwrap_or(true);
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
        let mut stroke_model_restored = false;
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
            {
                let options = style.get("borderOptions").unwrap_or(&Value::Null);
                let raw_start = style
                    .get("startMarkerType")
                    .and_then(Value::as_i64)
                    .or_else(|| options.get("startMarkerType").and_then(Value::as_i64));
                let raw_end = style
                    .get("endMarkerType")
                    .and_then(Value::as_i64)
                    .or_else(|| options.get("endMarkerType").and_then(Value::as_i64));
                if matches!(raw_start, Some(4 | 6)) || matches!(raw_end, Some(4 | 6)) {
                    let mut saved = Map::new();
                    if let Some(code @ (4 | 6)) = raw_start {
                        saved.insert("start".into(), json!(code));
                    }
                    if let Some(code @ (4 | 6)) = raw_end {
                        saved.insert("end".into(), json!(code));
                    }
                    node.bindings.insert(
                        "sketchSourceMarkerTypes".into(),
                        Value::Object(saved).to_string(),
                    );
                }
            }
            stroke_model_restored = restore_stroke_model(layer, style, &mut node.strokes);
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
                        && let Some(scale) = self.pattern_tile_scale(part).filter(|s| *s != 1.)
                    {
                        match self.pattern_exact_size(part) {
                            None => {
                                pattern_scale
                                    .insert(format!("{parts_key}-{admitted}"), json!(scale));
                            }
                            Some(exact) => {
                                let cell = exact.map(f64::ceil);
                                if cell != exact && self.pattern_size(part).is_some() {
                                    // Whole-pixel cell is modeled; keep the authored
                                    // scale for a byte-faithful unedited export.
                                    pattern_scale.insert(
                                        format!("{parts_key}-{admitted}"),
                                        json!({"scale": scale, "size": cell}),
                                    );
                                }
                            }
                        }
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
                let unmodeled = pattern_scale.values().any(Value::is_number);
                node.bindings.insert(
                    "sketchSourcePatternScale".into(),
                    json!(pattern_scale).to_string(),
                );
                if unmodeled {
                    import_lossy.push("pattern-tile-scale-not-modeled;source-retained".into());
                }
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
                // Sketch 2025/2026 stores the modern Stack's first item last in
                // its layer array when stackingOrder is omitted or FirstOnTop (0).
                // Keep reverse_flow aligned with stackingOrder so consumers that
                // inspect reverse_flow directly stay consistent with reverses_flow() (#4656).
                reverse_flow: match stacking_order {
                    Some(crate::layout::StackingOrder::FirstOnTop) => true,
                    Some(crate::layout::StackingOrder::LastOnTop) => false,
                    None => layer.get("groupBehavior").and_then(Value::as_i64).is_some(),
                },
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
            // Our own archives keep the overflow intent Sketch cannot express:
            // a native center/end clamps to the leading edge once the stack
            // content overflows its frame. Restore only the two unsafe
            // variants, and only while the archived code still agrees, so an
            // edit made in Sketch keeps winning (#3776).
            if let Some(saved) =
                layer.pointer("/userInfo/com.futureox.design-kernel/stackAlignment")
                && let Some(layout) = node.layout.as_mut()
            {
                let restore = |code: i64, value: Option<&Value>| match value.and_then(|value| {
                    serde_json::from_value::<crate::layout::Align>(value.clone()).ok()
                }) {
                    Some(crate::layout::Align::UnsafeCenter) if code == 1 => {
                        Some(crate::layout::Align::UnsafeCenter)
                    }
                    Some(crate::layout::Align::UnsafeEnd) if code == 2 => {
                        Some(crate::layout::Align::UnsafeEnd)
                    }
                    _ => None,
                };
                if let Some(next) = restore(
                    f64_at(group_layout, "justifyContent") as i64,
                    saved.get("justify"),
                ) {
                    layout.justify = next;
                }
                if let Some(next) = restore(align_code as i64, saved.get("align")) {
                    layout.align = next;
                    // A subsequent native edit to either field takes
                    // precedence over an archived shared alignment.
                    if layout.wrap
                        && saved.get("linkedLines").and_then(Value::as_bool) == Some(true)
                        && group_layout.get("alignContent").and_then(Value::as_f64)
                            == Some(align_code)
                    {
                        layout.sketch_wrap_alignment = None;
                    }
                }
            }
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
                    Some(
                        "border-dash-offset-omitted"
                        | "border-options-mixed-per-stroke"
                        | "border-miter-limit-mixed-per-stroke"
                        | "border-markers-mixed-per-stroke"
                        | "border-center-dashes-mixed-per-stroke",
                    ) => !stroke_model_restored,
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
            "rectangle" if !primitive_as_path => {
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
            "oval" | "star" | "polygon" if !primitive_as_path => {
                node.points = layer
                    .get("numberOfPoints")
                    .and_then(Value::as_u64)
                    .unwrap_or(5) as usize;
                node.inner_radius = layer
                    .get("radius")
                    .or_else(|| layer.get("innerRadius"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.5);
                if let Some(radius) = param_corner_radius {
                    node.corner_radius = radius;
                }
            }
            "shapePath" | "shape" | "customShape" | "triangle" | "rectangle" | "oval" | "star"
            | "polygon" => {
                node.smoothing = sketch_smooth_corner_value(layer, style);
                let path_field = |key| {
                    layer
                        .as_object()
                        .and_then(|fields| crate::sketch::path_field(fields, key))
                };
                if sketch_bool(path_field("isClosed")) == Some(false) {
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
                let default_triangle_points;
                let points = match path_field("points")
                    .and_then(Value::as_array)
                    .filter(|p| !p.is_empty())
                {
                    Some(points) => Some(points.as_slice()),
                    None if class == "triangle" => {
                        default_triangle_points = vec![
                            json!({"point": "{0.5, 0}"}),
                            json!({"point": "{1, 1}"}),
                            json!({"point": "{0, 1}"}),
                        ];
                        node.bindings
                            .insert("sketchNormalizedCoordinates".into(), "true".into());
                        Some(default_triangle_points.as_slice())
                    }
                    None => None,
                };
                if let Some(points) = points {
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
                    // The archived `curveMode` is the author's explicit handle
                    // constraint, and it survives handle geometry that cannot
                    // express it (a mirrored pair dragged back onto its
                    // anchor). Claim every mode the file really wrote instead
                    // of re-deriving one from the current tangents, otherwise
                    // the next export rewrites the source value.
                    let mut curve_modes: std::collections::BTreeMap<
                        String,
                        crate::scene::CurveMode,
                    > = std::collections::BTreeMap::new();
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
                        if let Some(mode) = sketch_curve_mode(pt.get("curveMode")) {
                            curve_modes.insert(format!("v{i}"), mode);
                        }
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
                    if !curve_modes.is_empty() {
                        network.curve_modes = Some(Box::new(curve_modes));
                    }
                    let is_open = sketch_bool(path_field("isClosed")) == Some(false);
                    let mut corners_modeled = false;
                    if any_corner_radius
                        && !is_open
                        && node.width > 1e-6
                        && node.height > 1e-6
                        && points.len() >= 3
                        && let Some(filleted) = fillet_sketch_shape_path(
                            &network,
                            &corner_radii,
                            [node.width, node.height],
                            node.smoothing,
                        )
                    {
                        if let Ok(raw_points) = serde_json::to_string(points)
                            && let Ok(sig) = serde_json::to_string(&filleted)
                        {
                            node.bindings.insert(
                                "sketchSourceRoundedPath".into(),
                                json!({"points": raw_points, "network": sig}).to_string(),
                            );
                        }
                        network = filleted;
                        corners_modeled = true;
                    }
                    node.network = Some((network).into());
                    if any_corner_radius {
                        node.bindings.insert(
                            "sketchPointCornerRadii".into(),
                            serde_json::to_string(&corner_radii).unwrap_or_default(),
                        );
                        if !corners_modeled {
                            import_lossy.push("shapepath-point-corner-radius-not-modeled".into());
                        }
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
                                horizontal: sketch_layout_value(layer, "horizontalSizing")
                                    .is_some(),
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
                let mut explicit_line_height_multiple = false;
                if let Some(raw_runs) = attr.get("attributes").and_then(Value::as_array) {
                    let is_sorted = raw_runs.windows(2).all(|w| {
                        w[0].get("location").and_then(Value::as_u64).unwrap_or(0)
                            <= w[1].get("location").and_then(Value::as_u64).unwrap_or(0)
                    });
                    let sorted_owned;
                    let runs: &[Value] = if is_sorted {
                        raw_runs.as_slice()
                    } else {
                        let mut cloned = raw_runs.clone();
                        cloned.sort_by_key(|run| {
                            run.get("location").and_then(Value::as_u64).unwrap_or(0)
                        });
                        sorted_owned = cloned;
                        sorted_owned.as_slice()
                    };
                    text_features::import(
                        layer,
                        runs,
                        &mut node,
                        &mut style,
                        &mut import_lossy,
                        &mut self.opentype_receipt_bytes,
                    );
                    let mut underline_styles = Map::new();
                    let mut run_line_spacings = Map::new();
                    for (run_idx, run) in runs.iter().enumerate() {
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
                            if from_archive
                                && let Some(value) = c["archiveColor"]
                                    .as_str()
                                    .or_else(|| c["archiveSrgb"].as_str())
                            {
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
                        let underline_code =
                            a.get("underlineStyle").and_then(Value::as_i64).unwrap_or(0);
                        let underline = underline_code > 0;
                        if underline_code > 1 {
                            underline_styles.insert(run_idx.to_string(), json!(underline_code));
                        }
                        if let Some(para) = a
                            .get("paragraphStyle")
                            .or_else(|| a.get("textStyleBasicParagraphStyle"))
                            && let Some(ls) = para
                                .get("lineSpacing")
                                .and_then(Value::as_f64)
                                .filter(|v| v.is_finite() && *v > 0. && *v <= 10_000.)
                        {
                            run_line_spacings.insert(run_idx.to_string(), json!(ls));
                        }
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
                                    .and_then(Value::as_f64)
                                    .filter(|px| *px > 0.)
                                    .or_else(|| {
                                        para.get("maximumLineHeight")
                                            .and_then(Value::as_f64)
                                            .filter(|px| *px > 0.)
                                    });
                                let line_mult = para
                                    .get("lineHeightMultiple")
                                    .and_then(Value::as_f64)
                                    .filter(|m| m.is_finite() && *m > 0.);
                                if let Some(px) = line_px
                                    && node.font_size >= 1.
                                {
                                    style.line_height = (px / node.font_size).clamp(0.1, 10.);
                                } else if let Some(mult) = line_mult {
                                    style.line_height = mult.clamp(0.1, 10.);
                                    style.line_height_auto = false;
                                    explicit_line_height_multiple = true;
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
                                style.paragraph_indent = para
                                    .get("firstLineHeadIndent")
                                    .and_then(Value::as_f64)
                                    .unwrap_or(0.)
                                    .clamp(0., 10_000.);
                                // allowsDefaultTighteningForTruncation has no
                                // kernel TextStyle slot; ride bindings and
                                // report instead of silently dropping.
                                if sketch_bool(para.get("allowsDefaultTighteningForTruncation"))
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
                    if !underline_styles.is_empty() {
                        node.bindings.insert(
                            "sketchUnderlineStyles".into(),
                            Value::Object(underline_styles).to_string(),
                        );
                    }
                    if !run_line_spacings.is_empty() {
                        node.bindings.insert(
                            "sketchParagraphLineSpacing".into(),
                            Value::Object(run_line_spacings).to_string(),
                        );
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
                        let mut pending_runs = std::mem::take(&mut node.text_runs);
                        pending_runs.sort_by_key(|run| run.start);
                        for mut run in pending_runs {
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
                // supplies the complete authored text style, color, and alignment.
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
                    if let Some(axes) = sketch_font_axes(
                        encoded.pointer("/MSAttributedStringFontAttribute/attributes/variation"),
                        &mut import_lossy,
                    ) {
                        style.variations = axes;
                    }
                    if let Some(c) = encoded.get("MSAttributedStringColorAttribute")
                        && node.fills.is_empty()
                    {
                        let color = if self.color_space == ColorSpace::Srgb
                            && color_alpha(c) == 1.
                            && ["red", "green", "blue"].iter().all(|channel| {
                                let v = f64_at(adaptable_resolved(c), channel);
                                (0. ..=1.).contains(&v)
                                    && (v - (255. * v).round() / 255.).abs() < 1e-10
                            }) {
                            color_hex(c)
                        } else {
                            gradient_stop_color(c, self.color_space)
                        };
                        let mut p = blank_paint("solid");
                        p.color = color;
                        node.fills.push(p);
                    }
                    if let Some(para) = encoded
                        .get("paragraphStyle")
                        .or_else(|| encoded.get("textStyleBasicParagraphStyle"))
                    {
                        style.align = alignment_from_code(
                            para.get("alignment").and_then(Value::as_i64).unwrap_or(0),
                        )
                        .into();
                        let line_px = para
                            .get("minimumLineHeight")
                            .and_then(Value::as_f64)
                            .filter(|px| *px > 0.)
                            .or_else(|| {
                                para.get("maximumLineHeight")
                                    .and_then(Value::as_f64)
                                    .filter(|px| *px > 0.)
                            });
                        let line_mult = para
                            .get("lineHeightMultiple")
                            .and_then(Value::as_f64)
                            .filter(|m| m.is_finite() && *m > 0.);
                        if let Some(px) = line_px
                            && node.font_size >= 1.
                        {
                            style.line_height = (px / node.font_size).clamp(0.1, 10.);
                            if (0.1..=40960.).contains(&px) {
                                style.line_height_pixels = Some(px);
                            }
                            style.line_height_auto = false;
                        } else if let Some(mult) = line_mult {
                            style.line_height = mult.clamp(0.1, 10.);
                            style.line_height_auto = false;
                            explicit_line_height_multiple = true;
                        }
                        style.paragraph_spacing = para
                            .get("paragraphSpacing")
                            .and_then(Value::as_f64)
                            .unwrap_or(0.)
                            .clamp(0., 10_000.);
                        style.paragraph_indent = para
                            .get("firstLineHeadIndent")
                            .and_then(Value::as_f64)
                            .unwrap_or(0.)
                            .clamp(0., 10_000.);
                        if let Some(ls) = para
                            .get("lineSpacing")
                            .and_then(Value::as_f64)
                            .filter(|v| v.is_finite() && *v > 0. && *v <= 10_000.)
                        {
                            node.bindings
                                .entry("sketchParagraphLineSpacing".into())
                                .or_insert_with(|| json!({"default": ls}).to_string());
                        }
                    }
                    if let Some(kerning) = encoded
                        .get("kerning")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite())
                    {
                        style.letter_spacing = kerning.clamp(-1000., 1000.);
                    }
                    if let Some(vertical) = sketch_vertical_alignment(layer, encoded) {
                        match vertical {
                            0 => style.vertical_align = "top".into(),
                            1 => style.vertical_align = "center".into(),
                            2 => style.vertical_align = "bottom".into(),
                            _ => {
                                node.bindings.insert(
                                    "sketchTextVerticalAlignment".into(),
                                    vertical.to_string(),
                                );
                                import_lossy
                                    .push("text-vertical-alignment-value-not-modeled".into());
                            }
                        }
                    }
                    match encoded
                        .get("MSAttributedStringTextTransformAttribute")
                        .and_then(Value::as_i64)
                    {
                        Some(1) => style.text_case = crate::font::TextCase::Upper,
                        Some(2) => style.text_case = crate::font::TextCase::Lower,
                        _ => {}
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
                // When attributedString runs are present, `style.weight` comes
                // from the first run while `style.textStyle` is preserved
                // separately via SKETCH_STYLE_FONT_RECEIPT; only empty-run
                // layers inherit style.textStyle's weight variation onto the
                // layer default slot.
                let mut weight_slots = crate::fig::weight::WeightSlots::default();
                if node.text_runs.is_empty() {
                    let base = layer.pointer("/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes/variation/2003265652");
                    if base
                        .and_then(Value::as_f64)
                        .is_some_and(|w| w as f32 == style.weight)
                    {
                        weight_slots.layer = Some(0);
                    }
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
                            text_features::restore_editable_text(
                                &mut node,
                                receipt,
                                saved_style,
                                saved_runs,
                                &user_ns["preservedSourceFaces"],
                                parsed_style_font,
                            );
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
                if !explicit_line_height_multiple
                    && let Some(style) = node.text_style.as_mut()
                    && (style.line_height - 1.35).abs() <= 1e-9
                    && style.line_height_pixels.is_none()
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
                    let mut p = blank_paint("image");
                    p.image = Some(uri.into());
                    if sketch_bitmap_uses_full_image(layer) {
                        p.fit = "stretch".into();
                    } else if let Some(crop) = sketch_bitmap_crop_transform(layer) {
                        p.transform = Some(crop);
                    }
                    // Sketch composites style.fills (tints / gradient overlays)
                    // ON TOP OF the bitmap pixels, so the bitmap sits at index 0.
                    node.fills.insert(0, p);
                    if let Some(raw_gradients) = node.bindings.get("sketchSourceGradients")
                        && let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw_gradients)
                    {
                        let mut shifted = Map::new();
                        for (k, v) in map {
                            if let Ok(idx) = k.parse::<usize>() {
                                shifted.insert((idx + 1).to_string(), v);
                            } else {
                                shifted.insert(k, v);
                            }
                        }
                        node.bindings.insert(
                            "sketchSourceGradients".into(),
                            Value::Object(shifted).to_string(),
                        );
                    }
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
                // Legacy pre-Ghent Sketch archives use symbolInstance.style.fills
                // as a subtree tint overlay. Modern Sketch 2025/2026 (Ghent)
                // paints symbolInstance.style.fills as a container background
                // behind instance children (#4657).
                if !self.ghent_symbols {
                    for paint in &mut node.fills {
                        paint.id = SKETCH_INSTANCE_TINT.into();
                    }
                } else if !node.fills.is_empty() {
                    node.bindings
                        .insert("sketchGhentInstanceFill".into(), "true".into());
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
                    if self.futureox_archive
                        && user_ns.get("instance").is_none()
                        && !node.bindings.contains_key(SKETCH_RESPONSIVE_INSTANCE)
                    {
                        node.bindings
                            .insert(SKETCH_FUTUREOX_SYMBOL_PLACEMENT.into(), "true".into());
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
                                let mut value = match sketch_override_value_from_native(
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
                                if field.ends_with("_layerStyle") && value.is_object() {
                                    self.hydrate_inline_layer_style_images(&mut value);
                                }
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
                    // Sketch 43–52 archived symbol overrides in an `overrides`
                    // nested dictionary (often wrapped under `"0"`) instead of
                    // the modern `overrideValues` array.
                    if overrides.is_empty()
                        && let Some(legacy_map) = layer
                            .get("overrides")
                            .and_then(Value::as_object)
                            .filter(|map| !map.is_empty())
                    {
                        let mut count = 0usize;
                        let root_map = if legacy_map.len() == 1
                            && let Some(inner) = legacy_map.get("0").and_then(Value::as_object)
                        {
                            inner
                        } else {
                            legacy_map
                        };
                        self.collect_legacy_sketch_overrides(
                            None,
                            root_map,
                            0,
                            &mut count,
                            &mut overrides,
                            &mut import_lossy,
                        );
                        if !overrides.is_empty() {
                            node.bindings
                                .insert("sketchLegacyOverrides".into(), "true".into());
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
                    // A Futureox export mirrors the first enabled opaque solid fill
                    // into backgroundColor for Figma. The style fill is already the editable paint.
                    let carried = node
                        .fills
                        .iter()
                        .find(|f| f.visible)
                        .is_some_and(|f| f.kind == "solid")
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
            _ => {
                if modern_frame {
                    import_layout_grid(&mut node, layer, &mut import_lossy);
                }
            }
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
        if user_ns
            .get("materializedInstanceGeometry")
            .and_then(Value::as_bool)
            == Some(true)
        {
            node.bindings
                .insert(SKETCH_MATERIALIZED_INSTANCE_GEOMETRY.into(), "true".into());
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
        if let Some(record) = user_ns.get(crate::fig_prototype::FIG_OVERLAY_FRAME_SETTINGS) {
            let fields = crate::fig_prototype::fig_overlay_frame_fields(record);
            if !fields.is_empty() {
                node.bindings.insert(
                    crate::fig_prototype::FIG_OVERLAY_FRAME_SETTINGS.into(),
                    Value::Object(fields).to_string(),
                );
            }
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
                frame_scoped: None,
            });
            node.bindings.insert(
                "sketchLegacyConstraints".into(),
                json!({
                    "mask": rc,
                    "model": {
                        "horizontal": node.constraints.as_ref().map(|c| c.horizontal),
                        "vertical": node.constraints.as_ref().map(|c| c.vertical),
                        "referenceWidth": serde_json::Value::Null,
                        "referenceHeight": serde_json::Value::Null,
                    }
                })
                .to_string(),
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
                        if let Some(ignore) = sketch_bool(value.get("ignoreLayout")) {
                            node.sizing.get_or_insert_with(Default::default).absolute = ignore;
                            understood = true;
                        }
                        if value.get("preserveSpaceWhenHidden").is_some() {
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
                                        | "version"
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
                let Some(value) = layer.get(key).filter(|value| value.is_object()) else {
                    continue;
                };
                let size = |axis: &str, floor: f64, ceiling: f64| {
                    value
                        .get(axis)
                        .and_then(Value::as_f64)
                        .filter(|n| n.is_finite() && *n >= 0. && *n <= ceiling)
                        .map(|n| n.max(floor))
                };
                let width = size("width", if is_min { 0.01 } else { 0.01 }, 1e7);
                let height = size("height", if is_min { 0.01 } else { 0.01 }, 1e7);
                if width.is_none() && height.is_none() {
                    continue;
                }
                let sizing = node.sizing.get_or_insert_with(Default::default);
                if is_min {
                    if let Some(value) = width {
                        sizing.min_width = value;
                    }
                    if let Some(value) = height {
                        sizing.min_height = value;
                    }
                } else {
                    if let Some(value) = width {
                        sizing.max_width = value;
                    }
                    if let Some(value) = height {
                        sizing.max_height = value;
                    }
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
        // Symbol constraints are authored against the master frame. Native
        // Sketch needs that reference to scale a resized instance's children;
        // otherwise reopening a FIG-origin component placement keeps master
        // child dimensions instead of the exported placement scale.
        if let Some(frame) = parent_frame.filter(|frame| frame.symbol_master)
            && let Some(constraints) = &mut node.constraints
        {
            if constraints.reference_width.is_none()
                && frame.size[0].is_finite()
                && frame.size[0] > 0.
            {
                constraints.reference_width = Some(frame.size[0]);
            }
            if constraints.reference_height.is_none()
                && frame.size[1].is_finite()
                && frame.size[1] > 0.
            {
                constraints.reference_height = Some(frame.size[1]);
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
            if layer_options == 1 {
                node.bindings
                    .insert("exportGroupContentsOnly".into(), "true".into());
            }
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
            symbol_master: class == "symbolMaster",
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
        if let Some(binding) = layer.pointer("/userInfo/com.futureox.design-kernel/sketchData") {
            // Typed admission happens after the whole archive is decoded so a
            // malformed optional extension fails the import instead of
            // silently dropping the binding.
            node.bindings
                .insert("sketchDataRaw".into(), binding.to_string());
        }
        store_sketch_layer_flags(&mut node, layer);
        if node.kind == "slice" {
            if bool_at(layer, "hasBackgroundColor")
                && let Some(bg) = layer.get("backgroundColor")
            {
                node.bindings
                    .insert("sliceBackgroundColor".into(), color_hex(bg));
                node.bindings
                    .insert("sketchSliceBackgroundColorRaw".into(), bg.to_string());
            }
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

fn color_needs_management(color: &str) -> bool {
    crate::color::unmanaged_straight(color).is_err()
        && crate::color::parse(color, ColorSpace::Srgb).is_ok()
}

fn paint_needs_management(paint: &Paint) -> bool {
    color_needs_management(&paint.color)
        || paint.stops.iter().any(|s| color_needs_management(&s.color))
}

fn json_colors_need_management(value: &Value) -> bool {
    match value {
        Value::String(s) => s.starts_with("color(") && color_needs_management(s),
        Value::Array(items) => items.iter().any(json_colors_need_management),
        Value::Object(map) => map.values().any(json_colors_need_management),
        _ => false,
    }
}

/// If an unmanaged/encoded-sRGB Sketch document carries extended sRGB (`<0` or
/// `>1`) or wide-gamut colors on strokes, text, gradient stops, shadows,
/// backgrounds, shared styles, or symbol instances/overrides, promote
/// `doc.color_management` to sRGB color management so validation and rendering
/// preserve those values instead of failing `Unmanaged color requires bounded sRGB`.
pub(super) fn promote_extended_srgb_color_management(doc: &mut Document) -> bool {
    if doc.color_management.is_some() {
        return false;
    }
    let page_needs = doc
        .pages
        .iter()
        .any(|p| color_needs_management(&p.background));
    let node_needs = doc.nodes.values().any(|n| {
        n.fills.iter().any(paint_needs_management)
            || n.strokes.iter().any(|s| paint_needs_management(&s.paint))
            || n.effects.iter().any(|e| color_needs_management(&e.color))
            || n.text_runs
                .iter()
                .any(|r| r.color.as_deref().is_some_and(color_needs_management))
            || n.instance.as_ref().is_some_and(|inst| {
                inst.overrides
                    .values()
                    .any(|fields| fields.values().any(json_colors_need_management))
            })
    });
    let system_needs = doc.design_system.as_ref().is_some_and(|s| {
        s.styles.values().any(|st| {
            json_colors_need_management(&st.value)
                || st
                    .strokes
                    .iter()
                    .any(|stroke| paint_needs_management(&stroke.paint))
                || st
                    .effects
                    .iter()
                    .any(|effect| color_needs_management(&effect.color))
        })
    });
    if page_needs || node_needs || system_needs {
        doc.color_management = Some(crate::color::ColorSettings::default());
        doc.schema_version = doc.schema_version.max(3);
        true
    } else {
        false
    }
}

#[path = "sketch_metadata_and_archive.rs"]
mod sketch_metadata_and_archive;
#[cfg(not(target_arch = "wasm32"))]
pub use sketch_metadata_and_archive::sketch_page_style;
use sketch_metadata_and_archive::*;
pub use sketch_metadata_and_archive::{import_sketch, sketch_page_color};
#[path = "sketch_symbols.rs"]
mod sketch_symbols;
#[allow(unused_imports)]
use sketch_symbols::*;
pub use sketch_symbols::{
    MAX_IMPORT_WARNINGS, SketchImportReport, import_sketch_library_report, import_sketch_report,
    import_sketch_report_with_libraries,
};
#[cfg(not(target_arch = "wasm32"))]
pub use sketch_symbols::{
    import_sketch_source_bitmap_window, import_sketch_source_parts,
    import_sketch_source_parts_with_pages, import_sketch_source_window,
};
#[path = "sketch_export.rs"]
mod sketch_export;
pub(crate) use sketch_export::text_layout_signature;
#[allow(unused_imports)]
use sketch_export::*;
#[cfg(not(target_arch = "wasm32"))]
pub use sketch_export::{
    SKETCH_COPIED_NODE_BINDINGS, SKETCH_EXPORT_PRESET_BINDINGS, SketchExportPreset,
    SketchImageLinks, bitmap_extent_u32, data_uri_bytes_public, export_sketch_layer_edit,
    export_sketch_layer_edit_with_links, export_sketch_layer_fields,
    export_sketch_layer_fields_with_links, export_sketch_source_layers, sketch_export_presets,
    validate_sketch_new_layer_for_source_save, validate_sketch_new_layer_in_source,
    validate_sketch_new_layer_in_source_with_presets,
};
pub use sketch_export::{export_fig, export_sketch, export_sketch_baked, export_sketch_report};
#[path = "sketch_image_appearance.rs"]
mod sketch_image_appearance;
pub use sketch_image_appearance::{
    SketchImageAppearanceDiagnostic, export_sketch_preserve_image_appearance,
};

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

/// Model per-vertex `cornerRadius` (and smooth corners) on closed Sketch
/// `shapePath` layers by filleting straight corners in node-local pixel space
/// and mapping the resulting cubic Bezier contour back to normalized coordinates
/// (#4655). Preserves curved edges verbatim on mixed paths.
fn fillet_sketch_shape_path(
    network: &crate::scene::Network,
    corner_radii: &[f64],
    size: [f64; 2],
    smoothing: f64,
) -> Option<crate::scene::Network> {
    let n = network.vertices.len();
    if n < 3
        || corner_radii.len() != n
        || network.edges.len() != n
        || size[0] <= 1e-6
        || size[1] <= 1e-6
        || !smoothing.is_finite()
    {
        return None;
    }
    let (w, h) = (size[0], size[1]);
    let smoothing = smoothing.clamp(0., 1.);
    for i in 0..n {
        let next = (i + 1) % n;
        let edge = &network.edges[i];
        if edge.from != network.vertices[i].id || edge.to != network.vertices[next].id {
            return None;
        }
    }
    let to_px = |x: f64, y: f64| crate::math::Point::new(x * w, y * h);
    let to_norm = |p: crate::math::Point| crate::math::Point::new(p.x / w, p.y / h);

    // Output segments: (start_norm, c1_norm, c2_norm) where each edge goes to
    // the next segment's start_norm.
    let mut segs: Vec<(
        crate::math::Point,
        Option<crate::math::Point>,
        Option<crate::math::Point>,
    )> = Vec::with_capacity(n * 3);
    let mut filleted_any = false;
    let is_straight_edge = |idx: usize| network.edges[idx].c1.is_none() && network.edges[idx].c2.is_none();

    for i in 0..n {
        let prev = (i + n - 1) % n;
        let next = (i + 1) % n;
        let r = corner_radii[i];
        let at_norm = crate::math::Point::new(network.vertices[i].x, network.vertices[i].y);
        let outgoing = &network.edges[i];
        if !r.is_finite() || r <= 1e-6 || !is_straight_edge(prev) || !is_straight_edge(i) {
            segs.push((at_norm, outgoing.c1, outgoing.c2));
            continue;
        }
        let at = to_px(network.vertices[i].x, network.vertices[i].y);
        let before = to_px(network.vertices[prev].x, network.vertices[prev].y);
        let after = to_px(network.vertices[next].x, network.vertices[next].y);
        let l1 = (before.x - at.x).hypot(before.y - at.y);
        let l2 = (after.x - at.x).hypot(after.y - at.y);
        if l1 <= 1e-9 || l2 <= 1e-9 {
            segs.push((at_norm, outgoing.c1, outgoing.c2));
            continue;
        }
        let u = crate::math::Point::new((before.x - at.x) / l1, (before.y - at.y) / l1);
        let v = crate::math::Point::new((after.x - at.x) / l2, (after.y - at.y) / l2);
        let cross = u.x * v.y - u.y * v.x;
        let half = (u.x * v.x + u.y * v.y).clamp(-1., 1.).acos() / 2.;
        let bisector = (u.x + v.x).hypot(u.y + v.y);
        if !half.is_finite() || half.sin() < 1e-12 || bisector < 1e-12 || cross.abs() < 1e-12 {
            segs.push((at_norm, outgoing.c1, outgoing.c2));
            continue;
        }
        let spread = 1. + smoothing;
        // Clamp each half-edge only when the neighbor vertex also has a fillet;
        // otherwise an unrounded neighbor lets this corner consume the full edge.
        let max_prev = if corner_radii[prev] > 1e-6 && is_straight_edge((prev + n - 1) % n) {
            l1 * 0.5
        } else {
            l1
        };
        let max_next = if corner_radii[next] > 1e-6 && is_straight_edge((next + 1) % n) {
            l2 * 0.5
        } else {
            l2
        };
        let distance = (r * spread / half.tan()).min(max_prev).min(max_next);
        if !distance.is_finite() || distance <= 1e-9 {
            segs.push((at_norm, outgoing.c1, outgoing.c2));
            continue;
        }
        let eff_r = distance * half.tan() / spread;
        let entry = crate::math::Point::new(at.x + u.x * distance, at.y + u.y * distance);
        let exit = crate::math::Point::new(at.x + v.x * distance, at.y + v.y * distance);
        let reach = eff_r * spread / half.sin();
        let center = crate::math::Point::new(
            at.x + (u.x + v.x) / bisector * reach,
            at.y + (u.y + v.y) / bisector * reach,
        );
        let sweep = -(std::f64::consts::PI - 2. * half).copysign(cross);
        if smoothing > 0. || sweep.abs() <= std::f64::consts::FRAC_PI_2 + 1e-6 {
            let k = (4. / 3.) * (sweep.abs() / 4.).tan() * eff_r * spread;
            let sign = sweep.signum();
            let unit_tan = |p: crate::math::Point| {
                let dx = p.x - center.x;
                let dy = p.y - center.y;
                let tx = -dy * sign;
                let ty = dx * sign;
                let len = tx.hypot(ty).max(1e-12);
                crate::math::Point::new(tx / len * k, ty / len * k)
            };
            let tin = unit_tan(entry);
            let tout = unit_tan(exit);
            let c1 = crate::math::Point::new(entry.x + tin.x, entry.y + tin.y);
            let c2 = crate::math::Point::new(exit.x - tout.x, exit.y - tout.y);
            segs.push((to_norm(entry), Some(to_norm(c1)), Some(to_norm(c2))));
            segs.push((to_norm(exit), None, None));
        } else {
            // Split circular fillet > 90° into two equal cubic Bezier arcs so
            // radial accuracy stays sub-pixel on acute corners.
            let start_ang = (entry.y - center.y).atan2(entry.x - center.x);
            let half_sweep = sweep * 0.5;
            let mid_ang = start_ang + half_sweep;
            let mid = crate::math::Point::new(
                center.x + eff_r * mid_ang.cos(),
                center.y + eff_r * mid_ang.sin(),
            );
            let k = (4. / 3.) * (half_sweep.abs() / 4.).tan() * eff_r;
            let sign = sweep.signum();
            let unit_tan = |p: crate::math::Point| {
                let dx = p.x - center.x;
                let dy = p.y - center.y;
                let tx = -dy * sign;
                let ty = dx * sign;
                let len = tx.hypot(ty).max(1e-12);
                crate::math::Point::new(tx / len * k, ty / len * k)
            };
            let t0 = unit_tan(entry);
            let tm = unit_tan(mid);
            let t1 = unit_tan(exit);
            let c1a = crate::math::Point::new(entry.x + t0.x, entry.y + t0.y);
            let c2a = crate::math::Point::new(mid.x - tm.x, mid.y - tm.y);
            let c1b = crate::math::Point::new(mid.x + tm.x, mid.y + tm.y);
            let c2b = crate::math::Point::new(exit.x - t1.x, exit.y - t1.y);
            segs.push((to_norm(entry), Some(to_norm(c1a)), Some(to_norm(c2a))));
            segs.push((to_norm(mid), Some(to_norm(c1b)), Some(to_norm(c2b))));
            segs.push((to_norm(exit), None, None));
        }
        filleted_any = true;
    }

    if !filleted_any {
        return None;
    }
    // Collapse degenerate zero-length straight segments (e.g. touching pill arcs).
    let mut cleaned: Vec<(
        crate::math::Point,
        Option<crate::math::Point>,
        Option<crate::math::Point>,
    )> = Vec::with_capacity(segs.len());
    let total = segs.len();
    for i in 0..total {
        let (p, c1, c2) = segs[i];
        let next_p = segs[(i + 1) % total].0;
        if c1.is_none() && c2.is_none() && (next_p.x - p.x).hypot(next_p.y - p.y) < 1e-9 {
            continue;
        }
        cleaned.push((p, c1, c2));
    }
    if cleaned.len() < 3 {
        return None;
    }
    let m = cleaned.len();
    let vertices = cleaned
        .iter()
        .enumerate()
        .map(|(i, (p, _, _))| crate::scene::Vertex {
            id: format!("v{i}"),
            x: p.x,
            y: p.y,
        })
        .collect();
    let edges = cleaned
        .iter()
        .enumerate()
        .map(|(i, (_, c1, c2))| crate::scene::Edge {
            id: format!("e{i}"),
            from: format!("v{i}"),
            to: format!("v{}", (i + 1) % m),
            c1: *c1,
            c2: *c2,
        })
        .collect();
    Some(crate::scene::Network {
        vertices,
        edges,
        filled_faces: None,
        curve_modes: None,
        fill_rule: network.fill_rule.clone(),
    })
}

#[cfg(test)]
#[path = "../../tests/unit/convert.rs"]
mod tests;

#[cfg(all(test, not(target_arch = "wasm32")))]
#[path = "source_edit_tests.rs"]
mod source_edit_tests;

#[cfg(all(test, not(target_arch = "wasm32")))]
#[path = "rectangle_closed_tests.rs"]
mod rectangle_closed_tests;

#[cfg(test)]
mod native_path_units_tests;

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
