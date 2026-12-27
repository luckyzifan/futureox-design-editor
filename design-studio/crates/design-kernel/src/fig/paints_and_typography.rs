use super::*;

/// REST calls this `blurType`; kiwi calls it `blurOpType` and numbers
/// NORMAL=0, PROGRESSIVE=1. Both arrive as the embedded schema's names.
pub(super) fn fig_progressive_flag(effect: &Value) -> Result<bool, &'static str> {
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

pub(super) fn fig_offset(effect: &Value, key: &str, size: [f64; 2]) -> Option<[f64; 2]> {
    let point = effect.get(key)?;
    let x = point.get("x")?.as_f64()?;
    let y = point.get("y")?.as_f64()?;
    (x.is_finite() && y.is_finite()).then_some([x * size[0], y * size[1]])
}

pub(super) enum FigProgressive {
    NotProgressive,
    Uniform(f64),
    Ramp(crate::scene::GradientBlurParameters),
}

/// Official background progressive blur: `radius` is the end radius,
/// `startRadius` the start radius, and offsets are normalized object space.
/// Differing radii that fit the strength field become that field with base
/// radius 1. Equal radii stay uniform. Nothing here is a framebuffer oracle.
pub(super) fn fig_background_progressive(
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

// Figma layer-blur edge spreads measured at radii 12, 24 and 40 were
// 4.915, 9.812 and 16.384 px. Match the variance of a tent of radius R
// (R² / 6) to Sketch's Gaussian. Small filters are pixel-quantized.
const GAUSSIAN_SIGMA_TAG: &str = "gaussian-blur-sigma:";

fn fig_layer_radius(sigma: f64) -> Option<f64> {
    let radius = sigma * 6_f64.sqrt();
    (sigma >= 4. && radius <= 1000.).then_some(radius)
}

pub(super) fn encode_sketch_gaussian(m: &mut serde_json::Map<String, Value>, sigma: f64) {
    if let Some(radius) = fig_layer_radius(sigma) {
        // The native radius is binary32. Keep the exact authoring value
        // alongside it, valid only until the native radius is edited.
        m.insert("radius".into(), Value::from(radius));
        m.insert(
            "futureoxEffectKind".into(),
            Value::from(format!("{GAUSSIAN_SIGMA_TAG}{sigma}")),
        );
        return;
    }
    let kind = if sigma <= 500. {
        m.insert("radius".into(), Value::from(2. * sigma.max(0.)));
        "gaussian-blur-2x"
    } else {
        "gaussian-blur"
    };
    m.insert("futureoxEffectKind".into(), Value::from(kind));
}

const BACKDROP_TAG: &str = "sketch-backdrop:";
const TEXT_SHADOW_TAG: &str = "sketch-text-shadow:";

// Edge profiles at 1x give the same variance for a FIG shadow, backdrop
// and layer blur. Match the actual Sketch filter, including the text
// knockout shoulder. Retain the editable value below the native f32.
fn fig_optical_radius(tag: &str, authored: f64) -> Option<f64> {
    let sigma = match tag {
        BACKDROP_TAG => authored,
        TEXT_SHADOW_TAG => crate::scene::Node::knockout_text_radius(authored) * 0.5,
        _ => return None,
    };
    fig_layer_radius(sigma)
}

pub(super) fn encode_sketch_optics(
    record: &mut Value,
    node: &crate::scene::Node,
    fx: &crate::scene::Effect,
) {
    if fx.gradient_blur.is_some() || !node.bindings.is_empty() {
        return;
    }
    let tag = match fx.kind.as_str() {
        "background-blur" if fx.sketch_backdrop && fx.glass.is_none() => BACKDROP_TAG,
        "shadow"
            if node.kind == "text"
                && fx.shadow_knockout
                && fx.spread == 0.
                && fx.show_shadow_behind_node != Some(true) =>
        {
            TEXT_SHADOW_TAG
        }
        _ => return,
    };
    if let Some(radius) = fig_optical_radius(tag, fx.radius) {
        record["radius"] = Value::from(radius);
        record["futureoxEffectKind"] = Value::from(format!("{tag}{}", fx.radius));
    }
}

fn restored_optical_radius(effect: &Value, tag: &str) -> Option<f64> {
    let field = str_of(effect, "futureoxEffectKind")?;
    if field.len() > 48 {
        return None;
    }
    let authored = field.strip_prefix(tag)?.parse::<f64>().ok()?;
    let expected = fig_optical_radius(tag, authored)?;
    let radius = effect.get("radius")?.as_f64()?;
    ((0.0..=1000.0).contains(&radius) && expected as f32 == radius as f32).then_some(authored)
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
    if matches!(kind, "background-blur" | "blur") {
        let layer = kind == "blur";
        let reason = |message: &str| {
            if layer {
                message.replacen("progressive-background-blur", "progressive-layer-blur", 1)
            } else {
                message.to_owned()
            }
        };
        match fig_background_progressive(effect, size) {
            Ok(FigProgressive::NotProgressive) if layer => {
                let radius = f64_of(Some(effect), "radius");
                match str_of(effect, "futureoxEffectKind") {
                    Some(tag) if tag.len() <= 48 && tag.starts_with(GAUSSIAN_SIGMA_TAG) => {
                        if let Ok(sigma) = tag[GAUSSIAN_SIGMA_TAG.len()..].parse::<f64>()
                            && let Some(expected) = fig_layer_radius(sigma)
                            && (0.0..=1000.0).contains(&radius)
                            && expected as f32 == radius as f32
                        {
                            out.insert("radius".into(), Value::from(sigma));
                            out.insert("gaussianBlur".into(), Value::Bool(true));
                        }
                    }
                    Some("gaussian-blur-2x") if (0.0..=1000.0).contains(&radius) => {
                        out.insert("radius".into(), Value::from(radius * 0.5));
                        out.insert("gaussianBlur".into(), Value::Bool(true));
                    }
                    Some("gaussian-blur") => {
                        out.insert("gaussianBlur".into(), Value::Bool(true));
                    }
                    _ => {}
                }
            }
            Ok(FigProgressive::NotProgressive) => {
                if str_of(effect, "type") == Some("BACKGROUND_BLUR")
                    && let Some(radius) = restored_optical_radius(effect, BACKDROP_TAG)
                {
                    out.insert("radius".into(), Value::from(radius));
                }
            }
            Ok(FigProgressive::Uniform(radius)) => {
                out.insert("radius".into(), Value::from(radius));
                note(
                    &mut out,
                    &reason("progressive-background-blur-equal-radii-kept-uniform"),
                );
            }
            Ok(FigProgressive::Ramp(params)) => {
                out.insert("radius".into(), Value::from(1.));
                out.insert(
                    "gradientBlur".into(),
                    serde_json::to_value(params).expect("gradient parameters serialize"),
                );
            }
            Err(message) => note(&mut out, &reason(message)),
        }
    } else if kind == "shadow"
        && str_of(effect, "type") == Some("DROP_SHADOW")
        && f64_of(Some(effect), "spread") == 0.
        && effect.get("showShadowBehindNode").and_then(Value::as_bool) == Some(false)
        && let Some(radius) = restored_optical_radius(effect, TEXT_SHADOW_TAG)
    {
        out.insert("radius".into(), Value::from(radius));
    }
    Value::Object(out)
}

/// A zero or non-finite FIG normalized axis is a hairline, not a scale.
pub(super) fn positive_axis_scale(extent: f64, source: f64) -> f64 {
    let value = extent / source;
    if value.is_finite() && value > 0. {
        value
    } else {
        1.
    }
}

pub(super) fn finite_number(value: &Value) -> Option<f64> {
    value.as_f64().filter(|number| number.is_finite())
}

/// A present tile scalar must be a finite number. Absence uses `default`.
pub(super) fn tile_scalar(paint: &Value, key: &str, default: f64) -> Result<f64, Error> {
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
pub(super) fn tile_gap(paint: &Value) -> Result<(f64, f64), Error> {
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
pub(super) fn reject_unrepresentable_tile(paint: &Value) -> Result<(), Error> {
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
pub(super) fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}
pub(super) fn bool_of(v: &Value, key: &str) -> Option<bool> {
    v.get(key).and_then(Value::as_bool)
}

/// Node types with a lossless (or explicitly partial) kernel mapping.
///
/// Everything else is *rejected* by name — never silently coerced to a group.
pub(super) const KNOWN_KINDS: &[(&str, &str)] = &[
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
    // Doc 21 gap list, whiteboard family: stickies and code blocks ride on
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
    ("CODE_LAYER", "frame"),
    ("INTERACTIVE_CODE_LAYER", "frame"),
    ("COMPONENT_SET", "frame"),
    ("MINI_MAP", "frame"),
    ("TRANSFORM", "group"),
    ("TEXT_PATH", "text"),
    // Figma v106 ecosystem & newer node types (mapped with explicit compatibility notes
    // when degraded to stand-in frames/text; truly unknown types still fail closed).
    ("WIDGET", "frame"),
    ("SECTION_OVERLAY", "frame"),
    ("SLIDE", "frame"),
    ("SLIDE_ROW", "frame"),
    ("SLIDE_GRID", "frame"),
    ("INTERACTIVE_SLIDE_ELEMENT", "frame"),
    ("ASSISTED_LAYOUT", "frame"),
    ("MODULE", "frame"),
    ("RESPONSIVE_SET", "frame"),
    ("RESPONSIVE_NODE_SET", "frame"),
    ("WEBPAGE", "frame"),
    ("REPEATER", "frame"),
    ("CODE_COMPONENT", "frame"),
    ("CODE_INSTANCE", "frame"),
    ("CODE_FILE", "frame"),
    ("CODE_LAYER", "frame"),
    ("CODE_EMBED", "frame"),
    ("NATIVE_CODE_LAYER_INSTANCE", "frame"),
    ("MANAGED_STRING", "text"),
    ("CMS_RICH_TEXT", "text"),
    ("JSX", "frame"),
    ("EMBEDDED_PROTOTYPE", "frame"),
    ("REACT_FIBER", "frame"),
    ("KEYFRAME", "frame"),
    ("KEYFRAME_TRACK", "frame"),
    ("ANIMATION_PRESET_INSTANCE", "frame"),
    ("BINARY_FILE", "frame"),
    ("SPEC_BLOCK", "frame"),
    ("TOOL_INSTANCE", "frame"),
    ("CUSTOM_EFFECT_INSTANCE", "frame"),
    ("SLOT", "frame"),
    ("LINK_UNFURL", "frame"),
];

pub(super) fn is_lossy_v106_kind(fig_type: &str) -> bool {
    matches!(
        fig_type,
        "WIDGET"
            | "SECTION_OVERLAY"
            | "SLIDE"
            | "SLIDE_ROW"
            | "SLIDE_GRID"
            | "INTERACTIVE_SLIDE_ELEMENT"
            | "ASSISTED_LAYOUT"
            | "MODULE"
            | "RESPONSIVE_SET"
            | "RESPONSIVE_NODE_SET"
            | "WEBPAGE"
            | "REPEATER"
            | "CODE_COMPONENT"
            | "CODE_INSTANCE"
            | "CODE_FILE"
            | "CODE_LAYER"
            | "CODE_EMBED"
            | "NATIVE_CODE_LAYER_INSTANCE"
            | "MANAGED_STRING"
            | "CMS_RICH_TEXT"
            | "JSX"
            | "EMBEDDED_PROTOTYPE"
            | "REACT_FIBER"
            | "KEYFRAME"
            | "KEYFRAME_TRACK"
            | "ANIMATION_PRESET_INSTANCE"
            | "BINARY_FILE"
            | "SPEC_BLOCK"
            | "TOOL_INSTANCE"
            | "CUSTOM_EFFECT_INSTANCE"
            | "LINK_UNFURL"
    )
}

/// All 30 Figma v106 `ShapeWithTextType` variants mapped onto the 6 native kernel
/// whiteboard board shapes. Returns `(board_kind, degraded)` or `None` for truly unknown names.
pub(super) fn whiteboard_shape_kind(shape: &str) -> Option<(&'static str, bool)> {
    Some(match shape {
        "SQUARE" => ("shape-whiteboard-square", false),
        "ELLIPSE" => ("shape-whiteboard-ellipse", false),
        "DIAMOND" => ("shape-whiteboard-diamond", false),
        "TRIANGLE_UP" => ("shape-whiteboard-triangle-up", false),
        "TRIANGLE_DOWN" => ("shape-whiteboard-triangle-down", false),
        "ROUNDED_RECTANGLE" => ("shape-whiteboard-rounded-rectangle", false),
        "PARALLELOGRAM_RIGHT"
        | "PARALLELOGRAM_LEFT"
        | "TRAPEZOID"
        | "PREDEFINED_PROCESS"
        | "MANUAL_INPUT"
        | "CHEVRON"
        | "PLUS"
        | "INTERNAL_STORAGE"
        | "ARROW_LEFT"
        | "ARROW_RIGHT" => ("shape-whiteboard-square", true),
        "ENG_DATABASE" | "ENG_QUEUE" | "ENG_FILE" | "ENG_FOLDER" | "SHIELD" | "DOCUMENT_SINGLE"
        | "DOCUMENT_MULTIPLE" | "MINDMAP_NODE" | "DELAY" | "DISPLAY" | "DATABASE"
        | "SPEECH_BUBBLE" => ("shape-whiteboard-rounded-rectangle", true),
        "HEXAGON" | "PENTAGON" | "OCTAGON" | "STAR" => ("shape-whiteboard-diamond", true),
        "SUMMING_JUNCTION" | "OR" | "CONNECTOR_CIRCLE" => ("shape-whiteboard-ellipse", true),
        _ => return None,
    })
}

pub(super) fn kind_of(fig_type: &str) -> Option<&'static str> {
    KNOWN_KINDS
        .iter()
        .find(|(t, _)| *t == fig_type)
        .map(|(_, k)| *k)
}

pub(super) fn effect_blend_name(mode: Option<&str>, untranslated: &mut Vec<String>) -> String {
    let Some(raw) = mode else {
        return "normal".into();
    };
    if matches!(raw, "NORMAL" | "PASS_THROUGH") {
        return "normal".into();
    }
    let mapped = super::blend::blend_name(&Value::String(raw.to_owned()));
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

pub(super) fn page_background(record: &Value, display_p3: bool) -> Result<String, Error> {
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

pub(super) fn fig_color(color: &Value, display_p3: bool, alpha: f64) -> String {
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

pub(super) fn alpha_of(color: Option<&Value>) -> f64 {
    color
        .and_then(|c| c.get("a"))
        .and_then(Value::as_f64)
        .unwrap_or(1.)
        .clamp(0., 1.)
}

pub(super) fn blank_paint(kind: &str) -> Paint {
    Paint::blank(kind)
}

#[inline]
fn contains_ascii_ci(haystack: &str, needle: &[u8]) -> bool {
    let bytes = haystack.as_bytes();
    bytes.len() >= needle.len()
        && bytes
            .windows(needle.len())
            .any(|window| window.eq_ignore_ascii_case(needle))
}

/// Whether a fig `FontName.style` or PostScript font name denotes an italic/oblique cut.
pub(crate) fn style_italic(fig_style: &str) -> bool {
    contains_ascii_ci(fig_style, b"italic") || contains_ascii_ci(fig_style, b"oblique")
}

/// Numeric CSS-like font weight for a fig `FontName.style` string
/// ("Bold", "Semi Bold", "Light Italic", "Italic", …). `None` keeps the base weight.
pub(crate) fn style_weight(fig_style: &str) -> Option<f32> {
    if fig_style.is_empty() {
        return None;
    }
    // Zero-allocation fast path for the overwhelming majority of Figma font style names.
    match fig_style {
        "Regular" | "Normal" | "Book" | "Roman" | "Italic" | "Oblique" | "Regular Italic" => {
            return Some(400.);
        }
        "Medium" | "Medium Italic" => return Some(500.),
        "SemiBold" | "Semi Bold" | "Semibold" | "DemiBold" | "Demi Bold" | "SemiBold Italic"
        | "Semi Bold Italic" => return Some(600.),
        "Bold" | "Bold Italic" => return Some(700.),
        "Light" | "Light Italic" => return Some(300.),
        "ExtraLight" | "Extra Light" | "UltraLight" | "Ultra Light" => return Some(200.),
        "Thin" | "Hairline" => return Some(100.),
        "ExtraBold" | "Extra Bold" | "UltraBold" | "Ultra Bold" => return Some(800.),
        "Black" | "Heavy" => return Some(900.),
        _ => {}
    }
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

pub(super) fn line_height_multiplier(number: &Value, font_size: f64) -> Option<f64> {
    let value = number.get("value").and_then(Value::as_f64)?;
    match str_of(number, "units") {
        Some("PIXELS") => (font_size >= 1.).then_some(value / font_size),
        Some("PERCENT") => Some(value / 100.),
        Some("RAW") => Some(value),
        _ => None,
    }
}

pub(super) fn has_fig_automatic_line_height(
    change: &Value,
    size: f64,
    trusted_generator: bool,
) -> bool {
    let height = &change["lineHeight"];
    if str_of(height, "units") != Some("PERCENT")
        || height["value"].as_f64() != Some(100.)
        || change["textData"]["styleOverrideTable"]
            .as_array()
            .is_some_and(|runs| runs.iter().any(|run| run.get("lineHeight").is_some()))
    {
        return false;
    }
    // A Futureox archive writes PERCENT 100 only for Auto; an authored 100%
    // is written as RAW 1.0. The generator marker is in meta.json, which the
    // native Kiwi schema ignores, so Figma Desktop still sees the same value.
    if trusted_generator {
        return true;
    }
    if !matches!(
        str_of(change, "textAutoResize"),
        Some("WIDTH_AND_HEIGHT" | "HEIGHT")
    ) {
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
pub(super) fn letter_spacing_px(number: &Value, font_size: f64) -> Option<f64> {
    let value = number.get("value").and_then(Value::as_f64)?;
    match str_of(number, "units") {
        Some("PIXELS") => Some(value),
        Some("PERCENT") => Some(font_size * value / 100.),
        _ => None,
    }
}

pub(super) fn align_of_stack_justify(v: &str) -> Result<Align, Error> {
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

pub(super) fn align_of_stack_align(v: &str) -> Result<Align, Error> {
    Ok(match v {
        "MIN" => Align::Start,
        "CENTER" => Align::UnsafeCenter,
        "MAX" => Align::UnsafeEnd,
        "BASELINE" => Align::Baseline,
        other => return Err(layout_unsupported("stackCounterAlignItems", other)),
    })
}

/// Self alignment inside a stack parent: old `stackCounterAlign` and modern
/// `stackChildAlignSelf` share the same `StackCounterAlign` vocabulary.
pub(super) fn stack_self_align(field: &str, v: &str) -> Result<Option<Align>, Error> {
    Ok(match v {
        "MIN" => Some(Align::Start),
        "CENTER" => Some(Align::Center),
        "MAX" => Some(Align::End),
        "STRETCH" => Some(Align::Stretch),
        "AUTO" => None,
        other => return Err(layout_unsupported(field, other)),
    })
}

pub(super) fn anchor_of_constraint(v: &str) -> Result<Anchor, Error> {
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
pub(super) const TEXT_CASES: [&str; 6] = [
    "ORIGINAL",
    "UPPER",
    "LOWER",
    "TITLE",
    "SMALL_CAPS",
    "SMALL_CAPS_FORCED",
];

pub(super) fn apply_fig_text_flow(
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
    match str_of(change, "leadingTrim") {
        None | Some("NONE") => {}
        Some("CAP_HEIGHT") => style.leading_trim = "cap-height".into(),
        Some(other) => untranslated.push(format!("leadingTrim={other}")),
    }
    match str_of(change, "textWritingMode") {
        None | Some("HORIZONTAL") => {}
        Some("VERTICAL") => style.writing_mode = "vertical".into(),
        Some(other) => untranslated.push(format!("textWritingMode={other}")),
    }
}

pub(super) fn text_case_of(v: Option<&str>) -> Option<crate::font::TextCase> {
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

pub(super) fn size_mode_of(v: &str) -> Result<SizeMode, Error> {
    Ok(match v {
        "FIXED" => SizeMode::Fixed,
        "RESIZE_TO_FIT" | "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE" => SizeMode::Hug,
        other => return Err(layout_unsupported("stackSizing", other)),
    })
}

pub(super) fn layout_unsupported(field: &str, value: &str) -> Error {
    Error::Unsupported(format!(
        "FIG layout field {field}={value} cannot be imported losslessly; \
         the source file was not modified"
    ))
}

/// Bounded non-negative distance as validated by the TS importer
/// (finite, 0..=1e5).
pub(super) fn distance(record: &Value, field: &str) -> Result<f64, Error> {
    signed_distance(record, field, 0.)
}

/// Stack spacing may be negative (authored overlap). Padding uses [`distance`].
pub(super) fn spacing(record: &Value, field: &str) -> Result<f64, Error> {
    signed_distance(record, field, -1e5)
}

pub(super) fn signed_distance(record: &Value, field: &str, minimum: f64) -> Result<f64, Error> {
    let v = record.get(field).and_then(f64_value).unwrap_or(0.);
    if !v.is_finite() || !(minimum..=1e5).contains(&v) {
        return Err(layout_unsupported(field, &v.to_string()));
    }
    Ok(v)
}

pub(super) fn enum_str<'a>(record: &'a Value, field: &str) -> Option<&'a str> {
    str_of(record, field)
}
