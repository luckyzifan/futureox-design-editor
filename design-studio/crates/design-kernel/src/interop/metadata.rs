//! Interpretation of source metadata retained in authored documents.
//! Rendering and layout need these rules even when file conversion is absent.
use crate::color::ColorSpace;
use crate::math::Transform;
use crate::scene::{Document, Node, Paint};
use serde_json::{Map, Value};

pub(crate) const SKETCH_OPEN_PATH_KEY: &str = "sketchOpenPath";

pub(crate) fn sketch_binding<'a>(doc: &'a Document, node: &'a Node, key: &str) -> Option<&'a str> {
    node.bindings.get(key).map(String::as_str).or_else(|| {
        doc.design_system
            .as_ref()?
            .sketch_containers
            .get("nodeMetadata")?
            .get(&node.id)?
            .get("bindings")?
            .get(key)?
            .as_str()
    })
}

/// Sketch layout receipts that may live in `nodeMetadata` after authoring
/// edits. Generated instance layers have fresh IDs, so the source template's
/// metadata is not reachable through their own node key.
pub(crate) const SKETCH_LAYOUT_RECEIPT_KEYS: &[&str] = &[
    crate::sketch_smart_layout::MODEL_BINDING,
    "sketchLegacyConstraints",
    "sketchFixedUnpinnedAxes",
    "sketchStack",
    "sketchModernLayout",
    crate::sketch_keys::SOURCE_TRANSFORM,
];

pub(crate) fn inherit_sketch_layout_receipts(
    source: &Document,
    templates: &[&Node],
    target: &mut Node,
) {
    for key in SKETCH_LAYOUT_RECEIPT_KEYS {
        if target.bindings.contains_key(*key) {
            continue;
        }
        if let Some(value) = templates
            .iter()
            .rev()
            .find_map(|node| sketch_binding(source, node, key))
        {
            target.bindings.insert((*key).to_owned(), value.to_owned());
        }
    }
}

/// Sketch frames include their background fill unless omitted; graphics
/// default to excluding it until explicitly enabled (stored as `"false"`).
pub(crate) const SKETCH_OMIT_FRAME_FILL_IN_EXPORT: &str = "sketchOmitFrameFillInExport";

pub(crate) fn sketch_frame_fill_included(doc: &Document, node: &Node) -> bool {
    match sketch_binding(doc, node, SKETCH_OMIT_FRAME_FILL_IN_EXPORT) {
        Some("true") => false,
        Some("false") => true,
        _ => !node.graphic,
    }
}

/// Older FD files stored the Sketch spacing code in format metadata but
/// rendered all fixed boxes using the generic nearest-point fallback.
pub(crate) fn restore_legacy_sketch_line_box(node: &mut Node, metadata: Option<&Value>) {
    let Some(style) = node
        .text_style
        .as_mut()
        .filter(|style| style.line_box_baseline == "nearest-point")
    else {
        return;
    };
    let spacing = node
        .bindings
        .get("sketchLineSpacingBehaviour")
        .map(String::as_str)
        .or_else(|| {
            metadata?
                .get(&node.id)?
                .get("bindings")?
                .get("sketchLineSpacingBehaviour")?
                .as_str()
        });
    if matches!(spacing, Some("0" | "1")) {
        style.line_box_baseline = "sketch-font-leading".into();
    }
}

/// Fill id for a symbol master's artboard background. It is not a style fill:
/// Sketch draws it from `backgroundColor`, and instances include it only when
/// `includeBackgroundColorInInstance` is set.
pub(crate) const SKETCH_SOURCE_BITMAP: &str = "sketchSourceBitmap";
pub(crate) const SKETCH_CONTAINER_CORNERS: &str = "sketchContainerCorners";
pub(crate) const SKETCH_BITMAP_FILL_REPLACES_IMAGE: &str = "sketchBitmapFillReplacesImage";
pub(crate) const SKETCH_BITMAP_INTENDED_DPI: &str = "sketchBitmapIntendedDPI";
pub(crate) const SKETCH_SOURCE_HOTSPOT: &str = "sketchSourceHotspot";
pub(crate) const SKETCH_MISSING_IMAGE_ASSETS: &str = "sketch-missing-image-assets";
pub(crate) const SKETCH_SYMBOL_BACKGROUND: &str = "sketch-symbol-background";

pub(crate) const SKETCH_INSTANCE_TINT: &str = "sketch-instance-tint";
pub(crate) const SKETCH_MASTER_STYLE_FILL: &str = "sketch-master-style-fill";

/// Sketch archives Max as FLT_MAX (sometimes rounded at JSON's last
/// decimal place). The editor uses the upper end of its finite radius range.
/// Normalize only that sentinel. Normal numeric admission stays unchanged.
pub(crate) const MAX_SKETCH_RADIUS: f64 = 1e7;

// The point enum differs from MSImmutableStyleCorners: an inside
// arc is 1 on a curve point, but 4 on a frame or graphic.
pub(crate) fn cut_corner_style(code: i64, point: bool) -> Option<crate::scene::CornerStyle> {
    use crate::scene::CornerStyle::*;
    match code {
        2 => Some(Angled),
        3 => Some(InsideSquare),
        1 if point => Some(InsideArc),
        4 if !point => Some(InsideArc),
        _ => None,
    }
}

#[derive(serde::Deserialize)]
pub(crate) struct LegacyConstraintReceipt {
    pub(crate) mask: u64,
    model: LegacyConstraintAnchors,
}

#[derive(serde::Deserialize)]
#[serde(default)]
struct LegacyConstraintAnchors {
    horizontal: crate::layout::Anchor,
    vertical: crate::layout::Anchor,
}
impl Default for LegacyConstraintAnchors {
    fn default() -> Self {
        Self {
            horizontal: crate::layout::Anchor::Start,
            vertical: crate::layout::Anchor::Start,
        }
    }
}

impl LegacyConstraintReceipt {
    pub(crate) fn from_node(doc: &Document, node: &Node) -> Option<Self> {
        serde_json::from_str(sketch_binding(doc, node, "sketchLegacyConstraints")?).ok()
    }

    pub(crate) fn retained_axes(
        &self,
        constraints: &crate::layout::Constraints,
        modern_pins: [Option<crate::layout::Anchor>; 2],
    ) -> [Option<u64>; 2] {
        let [horizontal, vertical] = modern_pins;
        [
            (constraints.horizontal == horizontal.unwrap_or(self.model.horizontal))
                .then_some(self.mask & 7),
            (constraints.vertical == vertical.unwrap_or(self.model.vertical))
                .then_some((self.mask >> 3) & 7),
        ]
    }
}

pub(crate) const SKETCH_FIXED_UNPINNED_AXES: &str = "sketchFixedUnpinnedAxes";
pub(crate) const SKETCH_STACK_LAYOUT: &str = "sketchStack";

pub(crate) fn is_sketch_stack(doc: &Document, node: &Node) -> bool {
    sketch_binding(doc, node, SKETCH_STACK_LAYOUT) == Some("true")
}

pub(crate) const SKETCH_RESPONSIVE_INSTANCE: &str = "sketchResponsiveSymbolInstance";
pub(crate) const SKETCH_FUTUREOX_SYMBOL_PLACEMENT: &str = "sketchFutureoxSymbolPlacement";
pub(crate) const SKETCH_MATERIALIZED_INSTANCE_GEOMETRY: &str = "sketchMaterializedInstanceGeometry";

pub(crate) fn has_standard_sketch_resize_geometry(node: &Node) -> bool {
    node.transform.0[..4] == [1., 0., 0., 1.]
}

pub(crate) fn sketch_fixed_unpinned_axes(doc: &Document, node: &Node, source: &Node) -> [bool; 2] {
    let geometry_ok = has_standard_sketch_resize_geometry(node)
        || (node.transform.0[..4] != [1., 0., 0., 1.]
            && crate::sketch::geometry::frame_placement(node.transform, node.width, node.height)
                .is_some());
    let Some(constraints) = node.constraints.as_ref().filter(|_| geometry_ok) else {
        return [false; 2];
    };
    let Some([x, y]) = sketch_binding(doc, source, SKETCH_FIXED_UNPINNED_AXES)
        .and_then(|raw| serde_json::from_str::<[bool; 2]>(raw).ok())
    else {
        return [false; 2];
    };
    let sizing = node.sizing_value();
    [
        (x, constraints.horizontal, sizing.width),
        (y, constraints.vertical, sizing.height),
    ]
    .map(|(fixed_unpinned, anchor, size)| {
        fixed_unpinned
            && anchor == crate::layout::Anchor::Scale
            && size == crate::layout::SizeMode::Fixed
    })
}

/// Select a bounded Sketch resize rule only for an unchanged source axis.
/// A modern field takes precedence even when its value has to stay opaque.
pub(crate) fn sketch_resize_axes(
    doc: &Document,
    node: &Node,
    use_master_source: bool,
) -> [Option<u8>; 2] {
    // Identity frames use the translation directly. A rigid rotation or flip
    // still has a frame; bits 3 and 6 must pin that frame instead of falling
    // through to whole-axis scale of the baked translation.
    let standard = has_standard_sketch_resize_geometry(node);
    let rigid = !standard
        && node.transform.0[..4] != [1., 0., 0., 1.]
        && crate::sketch::geometry::frame_placement(node.transform, node.width, node.height)
            .is_some();
    let Some(constraints) = node.constraints.as_ref().filter(|_| standard || rigid) else {
        return [None; 2];
    };
    let source = if use_master_source {
        node.instance_origin
            .as_ref()
            .and_then(|origin| doc.nodes.get(&origin.source))
    } else {
        None
    }
    .unwrap_or(node);
    let [fixed_x, fixed_y] = sketch_fixed_unpinned_axes(doc, node, source);
    let [horizontal, vertical] = LegacyConstraintReceipt::from_node(doc, source)
        .map_or([None; 2], |receipt| {
            receipt.retained_axes(constraints, [None; 2])
        });
    if !fixed_x && !fixed_y && horizontal.is_none() && vertical.is_none() {
        return [None; 2];
    }
    let modern = sketch_binding(doc, source, "sketchModernLayout")
        .and_then(|raw| serde_json::from_str::<Map<String, Value>>(raw).ok());
    [
        (fixed_x, horizontal, "horizontalPins", "horizontalSizing"),
        (fixed_y, vertical, "verticalPins", "verticalSizing"),
    ]
    .map(|(fixed_unpinned, bits, pins, _sizing)| {
        if fixed_unpinned {
            // The legacy compatibility mask for a fixed proportional center.
            return Some(5);
        }
        // An explicit modern pin owns the axis. Relative sizing alone does
        // not: the legacy mask still says which single edge stays put.
        if modern
            .as_ref()
            .is_some_and(|fields| fields.keys().any(|key| key.trim_start_matches('_') == pins))
        {
            return None;
        }
        bits.filter(|bits| matches!(bits, 3 | 5 | 6))
            .map(|bits| bits as u8)
    })
}

pub(crate) fn sketch_responsive_instance(doc: &Document, node: &Node) -> bool {
    if node.kind != "frame" || node.instance.is_none() {
        return false;
    }
    let source = node
        .instance_origin
        .as_ref()
        .and_then(|origin| doc.nodes.get(&origin.source))
        .unwrap_or(node);
    sketch_binding(doc, source, SKETCH_RESPONSIVE_INSTANCE) == Some("true")
}

/// True when a non-responsive Sketch `symbolInstance` (`instanceOf`) has resized
/// dimensions relative to its `symbolMaster` and every descendant inside the
/// master uses Sketch's default unpinned proportional constraint (`63`).
pub(crate) fn sketch_unpinned_scale_instance(
    doc: &Document,
    placement: &Node,
    master: &Node,
) -> bool {
    let source = placement
        .instance_origin
        .as_ref()
        .and_then(|origin| doc.nodes.get(&origin.source))
        .unwrap_or(placement);
    if sketch_binding(doc, source, "instanceOf").is_none()
        || sketch_responsive_instance(doc, placement)
        || master.graphic
        || master
            .layout
            .as_ref()
            .is_some_and(|layout| layout.mode != crate::layout::Flow::None)
        || sketch_binding(doc, master, "sketchInferredGroupLayout").is_some()
        || sketch_binding(doc, master, crate::sketch_smart_layout::MODEL_BINDING).is_some()
        || !(master.width.is_finite()
            && master.height.is_finite()
            && master.width > 0.
            && master.height > 0.)
        || !(placement.width.is_finite()
            && placement.height.is_finite()
            && placement.width > 0.
            && placement.height > 0.)
    {
        return false;
    }
    if (placement.width - master.width).abs() <= 1e-6
        && (placement.height - master.height).abs() <= 1e-6
    {
        return false;
    }
    fn all_unpinned(doc: &Document, ids: &[String], depth: usize) -> bool {
        if depth > 64 {
            return false;
        }
        ids.iter().all(|id| {
            let Some(node) = doc.nodes.get(id) else {
                return false;
            };
            if LegacyConstraintReceipt::from_node(doc, node).is_some()
                || node.constraints.is_some()
                || sketch_binding(doc, node, "sketchModernLayout").is_some()
                || sketch_binding(doc, node, "sketchInferredGroupLayout").is_some()
                || sketch_binding(doc, node, crate::sketch_smart_layout::MODEL_BINDING).is_some()
            {
                return false;
            }
            all_unpinned(doc, &node.children, depth + 1)
        })
    }
    all_unpinned(doc, &master.children, 0)
}

// The native flex-item flag affects horizontal and vertical stacks only.
// Keep the original item (including opaque fields) in its Sketch receipt.
pub(crate) fn sketch_reserves_space(doc: &Document, node: &Node) -> bool {
    sketch_binding(doc, node, "sketchModernLayout")
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .is_some_and(|fields| {
            sketch_layout_value(&fields, "flexItem")
                .is_some_and(|item| item["preserveSpaceWhenHidden"] == true)
        })
}

pub(crate) fn sketch_layout_value<'a>(layer: &'a Value, field: &str) -> Option<&'a Value> {
    [format!("__{field}"), format!("_{field}"), field.to_owned()]
        .iter()
        .find_map(|spelling| layer.get(spelling))
}

/// Sketch stores a uniform style scale separately from the two frame
/// dimensions. It must never be inferred from either width or height.
pub(crate) fn sketch_symbol_scale(doc: &Document, placement: &Node) -> Option<f64> {
    let flags: Value =
        serde_json::from_str(sketch_binding(doc, placement, "sketchLayerFlags")?).ok()?;
    flags
        .get("scale")?
        .as_f64()
        .filter(|s| *s != 1. && *s > 0. && s.is_finite())
}

#[derive(serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TextLayoutSignature {
    pub(crate) text: String,
    pub(crate) font_size: f64,
    pub(crate) text_style: Option<crate::font::TextStyle>,
    #[serde(default)]
    pub(crate) text_runs: Vec<crate::font::TextRun>,
    pub(crate) sizing: Option<crate::layout::Sizing>,
}

pub(crate) fn text_layout_signature(node: &Node) -> Value {
    serde_json::json!({
        "text": node.text, "fontSize": node.font_size,
        "textStyle": node.text_style, "textRuns": node.text_runs, "sizing": node.sizing,
    })
}

pub(crate) fn source_text_layout_signature(source: &Value) -> Option<TextLayoutSignature> {
    source
        .get("signature")
        .and_then(|value| serde_json::from_value::<TextLayoutSignature>(value.clone()).ok())
}

pub(crate) fn text_layout_signature_matches(node: &Node, source: &Value) -> bool {
    // JS/IndexedDB/FD producers serialize integral doubles as integers. Compare
    // canonical typed fields rather than serde_json::Number's storage variant.
    let Some(signature) = source_text_layout_signature(source) else {
        return false;
    };
    let current = TextLayoutSignature {
        text: node.text.clone(),
        font_size: node.font_size,
        text_style: node.text_style.as_deref().cloned(),
        text_runs: node.text_runs.to_vec(),
        sizing: node.sizing.clone(),
    };
    signature == current
}

pub(crate) fn fig_instance_text_layout<'a>(
    layouts: &'a Value,
    origin: &crate::components::Origin,
) -> Option<&'a Value> {
    let layout = layouts
        .get(&origin.owner)?
        .get("instances")?
        .get(&origin.key)?;
    matches!(
        layout.get("format").and_then(Value::as_str),
        Some("fig") | None
    )
    .then_some(layout)
}

/// Retain a measured FIG occurrence only while its inherited inputs match.
pub(crate) fn restore_fig_instance_text_layout(
    doc: &Document,
    node: &mut Node,
    origin: &crate::components::Origin,
) {
    let Some(layout) = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("textSourceLayouts"))
        .and_then(|layouts| fig_instance_text_layout(layouts, origin))
    else {
        return;
    };
    let base = &layout["base"];
    let pose = |entry: &Value| serde_json::from_value::<Transform>(entry["transform"].clone()).ok();
    if base["width"].as_f64() != Some(node.width)
        || base["height"].as_f64() != Some(node.height)
        || pose(base) != Some(node.transform)
        || !text_layout_signature_matches(node, base)
    {
        return;
    }
    let (Some(font), Some(width), Some(height), Some(transform)) = (
        layout["fontId"].as_str(),
        layout["width"].as_f64(),
        layout["height"].as_f64(),
        pose(layout),
    ) else {
        return;
    };
    if !doc.fonts.contains_key(font)
        || !(0. < width && width <= 1e7 && 0. < height && height <= 1e7)
        || transform.0.iter().any(|n| !n.is_finite() || n.abs() > 1e7)
        || (transform.0[0] * transform.0[3] - transform.0[1] * transform.0[2]).abs() < 1e-9
    {
        return;
    }
    let mut measured = node.clone();
    let Some(style) = measured.text_style.as_mut() else {
        return;
    };
    style.font_id = font.into();
    measured.width = width;
    measured.height = height;
    measured.transform = transform;
    if text_layout_signature_matches(&measured, layout) {
        *node = measured;
    }
}

pub(crate) fn f64_at(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.)
}

/// Parse "{x, y}" string or {x,y} dict → (f64, f64).
pub(crate) fn point_xy(v: &Value) -> (f64, f64) {
    if let Some(s) = v.as_str() {
        // "{0.5, 0.25}" format
        let inner = s.trim_matches(|c| c == '{' || c == '}');
        let parts: Vec<&str> = inner.split(',').collect();
        if parts.len() == 2 {
            return (
                parts[0].trim().parse().unwrap_or(0.),
                parts[1].trim().parse().unwrap_or(0.),
            );
        }
        (0., 0.)
    } else {
        (f64_at(v, "x"), f64_at(v, "y"))
    }
}

pub(crate) fn color_hex(color: &Value) -> String {
    let color = adaptable_resolved(color);
    let r = (f64_at(color, "red").clamp(0., 1.) * 255.).round() as u8;
    let g = (f64_at(color, "green").clamp(0., 1.) * 255.).round() as u8;
    let b = (f64_at(color, "blue").clamp(0., 1.) * 255.).round() as u8;
    format!("#{r:02x}{g:02x}{b:02x}")
}

pub(crate) fn color_alpha(color: &Value) -> f64 {
    f64_at(adaptable_resolved(color), "alpha").clamp(0., 1.)
}

pub(crate) fn gradient_stop_color(color: &Value, space: ColorSpace) -> String {
    let resolved = adaptable_resolved(color);
    let channels = ["red", "green", "blue"].map(|key| f64_at(resolved, key));
    let alpha = color_alpha(color);
    if alpha == 1.
        && channels
            .into_iter()
            .all(|v| (0. ..=1.).contains(&v) && (v - (255. * v).round() / 255.).abs() <= 1e-15)
    {
        return color_hex(color);
    }
    // Preserve non-byte and extended P3 stop values. The shared admission
    // path decides whether an authored value is allowed in this profile.
    let [r, g, b] = channels;
    let profile = if space == ColorSpace::DisplayP3 {
        "display-p3"
    } else {
        "srgb"
    };
    format!("color({profile} {r} {g} {b} / {alpha})")
}

/// The default-appearance (light) value of a possibly-adaptable color.
/// Plain color dicts resolve to themselves.
pub(crate) fn adaptable_resolved(color: &Value) -> &Value {
    if color.get("red").is_some() {
        return color;
    }
    for key in ["light", "lightColor", "color"] {
        if let Some(inner) = color.get(key).filter(|v| v.is_object()) {
            return inner;
        }
    }
    color
}

pub(crate) fn blank_paint(kind: &str) -> Paint {
    Paint::blank(kind)
}

pub(crate) fn sketch_point(value: &Value) -> Option<[f64; 2]> {
    let (x, y) = match value {
        Value::String(text) => {
            let inner = text.trim().strip_prefix('{')?.strip_suffix('}')?;
            let (x, y) = inner.split_once(',')?;
            (x.trim().parse::<f64>().ok()?, y.trim().parse::<f64>().ok()?)
        }
        Value::Object(_) => (value.get("x")?.as_f64()?, value.get("y")?.as_f64()?),
        _ => return None,
    };
    (x.is_finite() && y.is_finite()).then_some([x, y])
}

pub(crate) fn gradient_paint(
    gradient: &Value,
    fill_type: u64,
    size: [f64; 2],
    space: ColorSpace,
) -> Option<Paint> {
    let native_type = gradient
        .get("gradientType")
        .and_then(Value::as_u64)
        .unwrap_or(fill_type.saturating_sub(1));
    let kind = match native_type {
        0 => "linear",
        1 => "radial",
        2 => "angular",
        _ => return None,
    };
    let mut paint = blank_paint(kind);
    paint.color_interpolation = crate::scene::GradientInterpolation::from_sketch(gradient);
    if kind == "angular" {
        // Sketch angular gradients ignore `from`/`to`: they sweep clockwise
        // from three o'clock about the layer centre with angles even on
        // screen. Build a centre-preserving transform that squares the layer's
        // unit rectangle in pixel space so a non-square frame does not split
        // the sweep into stretched quadrant tiles. Square and degenerate
        // frames stay identity.
        let (sx, sy) = if size[0] > 1e-6 && size[1] > 1e-6 {
            let longest = size[0].max(size[1]);
            (
                (longest / size[0]).clamp(1e-6, 1e6),
                (longest / size[1]).clamp(1e-6, 1e6),
            )
        } else {
            (1., 1.)
        };
        let transform = Transform([sx, 0., 0., sy, 0.5 - 0.5 * sx, 0.5 - 0.5 * sy]);
        if transform.0.iter().all(|v| v.is_finite() && v.abs() <= 1e7)
            && transform.inverse().is_ok()
        {
            paint.transform = Some(transform);
        }
    }
    if kind != "angular"
        && let (Some(from), Some(to)) = (gradient.get("from"), gradient.get("to"))
    {
        let (mut x, mut y) = point_xy(from);
        let (tx, ty) = point_xy(to);
        let (dx, dy) = (tx - x, ty - y);
        // A linear gradient samples only its longitudinal coordinate. Exact
        // axis-aligned gradients can discard an out-of-range perpendicular
        // translation without changing any sample. Keep the raw source anchors
        // in sketchSourceGradients for unchanged compatibility export.
        if kind == "linear" {
            if dx == 0. && dy != 0. && x.abs() > 1e7 {
                x = 0.;
            }
            if dy == 0. && dx != 0. && y.abs() > 1e7 {
                y = 0.;
            }
        }
        if dx * dx + dy * dy > 1e-12 {
            let transform = if kind == "radial" {
                // Sketch `from` is the center, `to` is one radius endpoint.
                // Paint's radial unit disk is centered at (.5,.5), with radius
                // .5. Build the perpendicular in layer pixels before returning
                // to normalized coordinates; otherwise non-square layers turn
                // a native circle into an ellipse. elipseLength scales that
                // perpendicular radius. Verified against native Sketch exports.
                // Degenerate zero-width/zero-height layers fall back to a unit
                // aspect ratio so the matrix stays finite and within ±1e7.
                let ratio = gradient
                    .get("elipseLength")
                    .and_then(Value::as_f64)
                    .filter(|value| value.is_finite() && *value > 0.)
                    .unwrap_or(1.);
                let (aspect_yx, aspect_xy) = if size[0] > 1e-6 && size[1] > 1e-6 {
                    (
                        (size[1] / size[0]).clamp(1e-6, 1e6),
                        (size[0] / size[1]).clamp(1e-6, 1e6),
                    )
                } else {
                    (1., 1.)
                };
                let cross_x = -dy * aspect_yx * ratio;
                let cross_y = dx * aspect_xy * ratio;
                let candidate = Transform([
                    2. * dx,
                    2. * dy,
                    2. * cross_x,
                    2. * cross_y,
                    x - dx - cross_x,
                    y - dy - cross_y,
                ]);
                if candidate.0.iter().all(|v| v.is_finite() && v.abs() <= 1e7)
                    && candidate.inverse().is_ok()
                {
                    candidate
                } else {
                    let iso_x = -dy * ratio.clamp(1e-4, 1e4);
                    let iso_y = dx * ratio.clamp(1e-4, 1e4);
                    Transform([
                        2. * dx,
                        2. * dy,
                        2. * iso_x,
                        2. * iso_y,
                        x - dx - iso_x,
                        y - dy - iso_y,
                    ])
                }
            } else {
                // Sketch `from` and `to` live in normalized [0, 1]^2, while
                // iso-color lines are orthogonal to (dx * w, dy * h) in layer
                // pixels (matching radial gradients above and sketch_fade.rs).
                // Axis-aligned gradients are already pixel-orthogonal with (-dy, dx).
                let (u, v) = if dx != 0. && dy != 0. && size[0] > 1e-6 && size[1] > 1e-6 {
                    (
                        -dy * (size[1] / size[0]).clamp(1e-6, 1e6),
                        dx * (size[0] / size[1]).clamp(1e-6, 1e6),
                    )
                } else {
                    (-dy, dx)
                };
                let candidate = Transform([dx, dy, u, v, x - u * 0.5, y - v * 0.5]);
                if candidate.0.iter().all(|c| c.is_finite() && c.abs() <= 1e7)
                    && candidate.inverse().is_ok()
                {
                    candidate
                } else {
                    Transform([dx, dy, -dy, dx, x + dy * 0.5, y - dx * 0.5])
                }
            };
            if transform.0.iter().all(|v| v.is_finite() && v.abs() <= 1e7)
                && transform.inverse().is_ok()
            {
                paint.transform = Some(transform);
            }
        }
    }
    if let Some(stops) = gradient.get("stops").and_then(Value::as_array) {
        for stop in stops {
            paint.stops.push(crate::scene::Stop {
                offset: f64_at(stop, "position").clamp(0., 1.),
                color: stop
                    .get("color")
                    .map(|color| gradient_stop_color(color, space))
                    .unwrap_or_else(|| "#000000".into()),
            });
        }
    }
    Some(paint)
}

/// Sketch normalized endpoints for an untransformed paint angle. The kernel
/// evaluates an untransformed linear angle in the normalized object box while
/// Sketch projects `from`/`to` in layer pixels, so diagonal angles must be
/// conjugating the aspect ratio before writing the native anchors.
pub(crate) fn sketch_linear_angle_endpoints(
    angle: f64,
    size: [f64; 2],
) -> Result<([f64; 2], [f64; 2]), String> {
    let (sin, cos) = angle.to_radians().sin_cos();
    let norm = (cos.abs() + sin.abs()).max(1e-12);
    // Build the conformal transform whose inverse row 0 is the normalized
    // linear angle gradient: t = ((u-.5)*cos + (v-.5)*sin)/norm + .5.
    let matrix = Transform([
        norm * cos,
        norm * sin,
        -norm * sin,
        norm * cos,
        0.5 - 0.5 * norm * (cos - sin),
        0.5 - 0.5 * norm * (sin + cos),
    ]);
    if matrix.0.iter().any(|v| !v.is_finite() || v.abs() > 1e7) {
        return Err("Non-finite linear gradient angle".into());
    }
    sketch_linear_gradient_endpoints(matrix, size)
}

/// Recover Sketch normalized linear-gradient endpoints `(from, to)` from a
/// paint transform on a layer of pixel size `[w, h]`. Iso-color lines remain
/// perpendicular to `(to - from)` in layer pixels.
pub(crate) fn sketch_linear_gradient_endpoints(
    matrix: Transform,
    size: [f64; 2],
) -> Result<([f64; 2], [f64; 2]), String> {
    let inverse = matrix.inverse()?;
    let (a, b, c) = (inverse.0[0], inverse.0[2], inverse.0[4]);
    let (dx, dy) = if size[0] > 1e-6 && size[1] > 1e-6 {
        let gx = a / size[0];
        let gy = b / size[1];
        let norm_px = gx * gx + gy * gy;
        if norm_px.is_finite() && norm_px > 0. {
            (gx / (norm_px * size[0]), gy / (norm_px * size[1]))
        } else {
            let norm = a * a + b * b;
            (a / norm, b / norm)
        }
    } else {
        let norm = a * a + b * b;
        (a / norm, b / norm)
    };
    let t = (a + b) * 0.5 + c;
    let p = [0.5 - t * dx, 0.5 - t * dy];
    Ok((p, [p[0] + dx, p[1] + dy]))
}

fn looks_like_svg(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(512)];
    let Ok(text) = std::str::from_utf8(head) else {
        return false;
    };
    let trimmed = text.trim_start_matches('\u{feff}').trim_start();
    trimmed.starts_with("<svg")
        || trimmed.starts_with("<SVG")
        || ((trimmed.starts_with("<?xml") || trimmed.starts_with("<!DOCTYPE"))
            && (trimmed.contains("<svg") || trimmed.contains("<SVG")))
}

fn looks_like_heic(bytes: &[u8]) -> bool {
    bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && matches!(
            &bytes[8..12],
            b"heic" | b"heix" | b"hevc" | b"hevx" | b"heim" | b"heis" | b"mif1" | b"msf1"
        )
}

pub(crate) fn try_sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("image/png")
    } else if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"II*\x00") || bytes.starts_with(b"MM\x00*") {
        Some("image/tiff")
    } else {
        None
    }
}

pub(crate) fn sniff_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.len() >= 12 && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"II*\x00") || bytes.starts_with(b"MM\x00*") {
        "image/tiff"
    } else if bytes.starts_with(b"%PDF-") {
        "application/pdf"
    } else if looks_like_svg(bytes) {
        "image/svg+xml"
    } else if bytes.starts_with(b"BM") && bytes.len() >= 26 {
        "image/bmp"
    } else if looks_like_heic(bytes) {
        "image/heic"
    } else {
        "application/octet-stream"
    }
}

pub(crate) fn is_embedded_raster_mime(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/tiff"
    )
}

pub(crate) fn try_image_data_uri(bytes: &[u8]) -> Option<String> {
    let mime = try_sniff_image_mime(bytes)?;
    Some(crate::data_uri::encode_base64(mime, bytes))
}

pub(crate) fn image_data_uri(bytes: &[u8]) -> String {
    let mime = sniff_image_mime(bytes);
    crate::data_uri::encode_base64(mime, bytes)
}

pub(crate) fn sketch_underline_styles(
    node: &Node,
) -> Option<std::collections::BTreeMap<usize, i64>> {
    node.bindings
        .get("sketchUnderlineStyles")
        .and_then(|raw| serde_json::from_str::<std::collections::BTreeMap<String, i64>>(raw).ok())
        .map(|map| {
            map.into_iter()
                .filter_map(|(k, v)| k.parse::<usize>().ok().map(|idx| (idx, v)))
                .collect()
        })
        .filter(|map: &std::collections::BTreeMap<usize, i64>| !map.is_empty())
}
