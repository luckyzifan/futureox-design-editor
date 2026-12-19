//! Native Figma `.fig` export from authored Futureox [`Document`] models.
//!
//! Encodes a complete self-describing `fig-kiwi` v106 `canvas.fig` stream
//! (embedded binary Kiwi schema + raw-deflated `Message { nodeChanges, blobs }`)
//! packaged inside a ZIP32 `.fig` bundle alongside `meta.json` and `images/<sha1>`.
use super::Error;
use super::blend::blend_enum;
use crate::boolean::Operation as BooleanOp;
use crate::components::PropertyKind;
use crate::layout::{Align, Anchor, Flow, GridTrack, SizeMode, StackingOrder};
use crate::math::{Point, Transform};
use crate::path::{Command, Path};
use crate::prototype::{Action, Interaction};
use crate::prototype_logic::Expr;
use crate::scene::{Document, Edge, Effect, Network, Node, Paint, Vertex};
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use futureox_design_formats::fig::{OPEN_TYPE_FEATURES, encode_snapshot};
use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

fn fig_style_name(weight: f32, italic: bool) -> &'static str {
    let w = if weight.is_finite() { weight } else { 400. };
    match (w, italic) {
        (w, false) if w < 150. => "Thin",
        (w, true) if w < 150. => "Thin Italic",
        (w, false) if w < 250. => "Extra Light",
        (w, true) if w < 250. => "Extra Light Italic",
        (w, false) if w < 350. => "Light",
        (w, true) if w < 350. => "Light Italic",
        (w, false) if w < 450. => "Regular",
        (w, true) if w < 450. => "Italic",
        (w, false) if w < 550. => "Medium",
        (w, true) if w < 550. => "Medium Italic",
        (w, false) if w < 650. => "Semi Bold",
        (w, true) if w < 650. => "Semi Bold Italic",
        (w, false) if w < 750. => "Bold",
        (w, true) if w < 750. => "Bold Italic",
        (w, false) if w < 850. => "Extra Bold",
        (w, true) if w < 850. => "Extra Bold Italic",
        (_, false) => "Black",
        (_, true) => "Black Italic",
    }
}

// Layer defaults and TextData.styleOverrideTable entries are both
// NodeChange messages, with the same FontVariation[] field.
fn font_variations(
    axes: &[crate::font::TextVariation],
    weight: Option<(usize, f32)>,
) -> Result<Value, Error> {
    let mut values = Vec::with_capacity(axes.len());
    for axis in axes {
        let bytes = axis
            .tag
            .as_bytes()
            .try_into()
            .map_err(|_| Error::Malformed("invalid OpenType axis tag".into()))?;
        values.push(json!({"axisTag": u32::from_be_bytes(bytes),
                           "axisName": axis.tag, "value": axis.value}));
    }
    if let Some((slot, value)) = weight {
        values.insert(
            slot.min(values.len()),
            json!({
                "axisTag": u32::from_be_bytes(*b"wght"), "axisName":"wght", "value":value
            }),
        );
    }
    Ok(Value::Array(values))
}

fn encode_open_type(features: &[String], node: &mut Map<String, Value>) {
    // Use the shaper's own parser for -liga, liga=0, +kern, etc. Exclude
    // a tag with a scoped, non-boolean or conflicting value rather than
    // promoting a range to a whole-layer setting. Tags absent from Kiwi's
    // OpenTypeFeature enum (tnum/pnum/lnum/onum/frac/smcp/c2sc/sups/subs)
    // ride Figma's native fontVariant* fields.
    let parsed: Vec<futureox_design_text::Feature> =
        features.iter().filter_map(|s| s.parse().ok()).collect();
    let (mut on, mut off) = (Vec::new(), Vec::new());
    let (mut smcp, mut c2sc) = (false, false);
    for (i, feature) in parsed.iter().enumerate() {
        if parsed[..i].iter().any(|f| f.tag == feature.tag)
            || parsed[i..].iter().any(|f| {
                f.tag == feature.tag
                    && (f.start != 0
                        || f.end != u32::MAX
                        || f.value > 1
                        || f.value != feature.value)
            })
        {
            continue;
        }
        let mut tag = feature.tag.to_be_bytes();
        // Feature tags are case-sensitive. FIG imports use lowercase.
        if tag.iter().any(u8::is_ascii_uppercase) {
            continue;
        }
        if feature.value == 1 {
            match &tag {
                b"lnum" => {
                    node.insert("fontVariantNumericFigure".into(), json!("LINING"));
                    continue;
                }
                b"onum" => {
                    node.insert("fontVariantNumericFigure".into(), json!("OLDSTYLE"));
                    continue;
                }
                b"pnum" => {
                    node.insert("fontVariantNumericSpacing".into(), json!("PROPORTIONAL"));
                    continue;
                }
                b"tnum" => {
                    node.insert("fontVariantNumericSpacing".into(), json!("TABULAR"));
                    continue;
                }
                b"frac" => {
                    node.insert("fontVariantNumericFraction".into(), json!("DIAGONAL"));
                    continue;
                }
                b"smcp" => {
                    smcp = true;
                    continue;
                }
                b"c2sc" => {
                    c2sc = true;
                    continue;
                }
                b"subs" => {
                    node.insert("fontVariantPosition".into(), json!("SUB"));
                    continue;
                }
                b"sups" => {
                    node.insert("fontVariantPosition".into(), json!("SUPER"));
                    continue;
                }
                _ => {}
            }
        }
        tag.make_ascii_uppercase();
        if let Some(name) = OPEN_TYPE_FEATURES
            .iter()
            .find(|name| name.as_bytes() == tag)
        {
            let switches = if feature.value == 1 {
                &mut on
            } else {
                &mut off
            };
            switches.push(json!(name));
        }
    }
    if c2sc {
        node.insert("fontVariantCaps".into(), json!("ALL_SMALL"));
    } else if smcp {
        node.insert("fontVariantCaps".into(), json!("SMALL"));
    }
    if !on.is_empty() {
        node.insert("toggledOnOTFeatures".into(), Value::Array(on));
    }
    if !off.is_empty() {
        node.insert("toggledOffOTFeatures".into(), Value::Array(off));
    }
}

const OVERRIDE_CORNER_KEYS: [(&str, usize); 4] = [
    ("rectangleTopLeftCornerRadius", 0),
    ("rectangleTopRightCornerRadius", 1),
    ("rectangleBottomRightCornerRadius", 2),
    ("rectangleBottomLeftCornerRadius", 3),
];

fn guid_json(pair: (u32, u32)) -> Value {
    json!({ "sessionID": pair.0, "localID": pair.1 })
}

fn fig_wrap_style(style: &str) -> Option<&'static str> {
    match style {
        "balance" => Some("BALANCE"),
        "pretty" => Some("PRETTY"),
        _ => None,
    }
}

fn unrepresentable_text_style(style: &crate::font::TextStyle) -> Option<&'static str> {
    if !style.fallbacks.is_empty() {
        return Some("font fallbacks");
    }
    if matches!(
        style.line_box_baseline.as_str(),
        "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
    ) {
        return Some("a Sketch text line box");
    }
    if !style.list.is_empty() && style.list != "none" {
        return Some("a text list");
    }
    if !matches!(
        style.wrap_style.as_str(),
        "" | "auto" | "balance" | "pretty"
    ) {
        return Some("this text wrap");
    }
    if !matches!(style.truncation.as_str(), "" | "none" | "ending") {
        return Some("this text truncation");
    }
    None
}

fn parse_dash_vals(dash: &str) -> Vec<f64> {
    dash.split(|c: char| c.is_ascii_whitespace() || c == ',')
        .filter(|part| !part.is_empty())
        .filter_map(|part| part.parse::<f64>().ok())
        .filter(|value| value.is_finite() && *value >= 0.)
        .collect()
}

fn write_text_typography_fields(style: &crate::font::TextStyle, target: &mut Map<String, Value>) {
    if style.leading_trim == "cap-height" {
        target.insert("leadingTrim".into(), json!("CAP_HEIGHT"));
    }
    if style.hanging_punctuation {
        target.insert("hangingPunctuation".into(), json!(true));
    }
    if style.hanging_list {
        target.insert("hangingList".into(), json!(true));
    }
    if style.writing_mode == "vertical" {
        target.insert("textWritingMode".into(), json!("VERTICAL"));
    }
}

fn write_line_direction(direction: &str, line: &mut Map<String, Value>) {
    match direction {
        "rtl" => {
            line.insert("directionality".into(), json!("RTL"));
            line.insert("directionalityIntent".into(), json!("EXPLICIT"));
            line.insert("sourceDirectionality".into(), json!("RTL"));
        }
        "ltr" => {
            line.insert("directionality".into(), json!("LTR"));
            line.insert("directionalityIntent".into(), json!("EXPLICIT"));
            line.insert("sourceDirectionality".into(), json!("LTR"));
        }
        _ => {}
    }
}

fn cut_corner_style_enum(style: Option<crate::scene::CornerStyle>) -> &'static str {
    match style {
        None => "ROUNDED",
        Some(crate::scene::CornerStyle::Angled) => "ANGLED",
        Some(crate::scene::CornerStyle::InsideSquare) => "INSIDE_SQUARE",
        Some(crate::scene::CornerStyle::InsideArc) => "INSIDE_ARC",
    }
}

fn encode_stroke_data_entries(
    strokes: &[crate::scene::Stroke],
    stroke_paints: &[Value],
    has_endpoint_styles: bool,
) -> Value {
    let mut entries = Vec::with_capacity(strokes.len());
    for (si, (st, paint_val)) in strokes.iter().zip(stroke_paints.iter()).enumerate() {
        let mut entry = Map::new();
        entry.insert("strokeId".into(), json!((si + 1) as i64));
        entry.insert("strokeWeight".into(), json!(st.width.max(0.)));
        entry.insert("strokePaint".into(), Value::Array(vec![paint_val.clone()]));
        entry.insert("strokeAlign".into(), json!(stroke_align_enum(&st.align)));
        entry.insert(
            "strokeCap".into(),
            json!(stroke_cap_enum(
                &st.cap,
                if has_endpoint_styles {
                    crate::stroke::Marker::None
                } else {
                    st.end_marker
                },
            )),
        );
        entry.insert("strokeJoin".into(), json!(stroke_join_enum(&st.join)));
        entry.insert("miterLimit".into(), json!(st.miter_limit));
        let dash_vals = parse_dash_vals(&st.dash);
        if !dash_vals.is_empty() {
            entry.insert("dashPattern".into(), json!(dash_vals));
        }
        if st.dash_offset != 0. {
            entry.insert("dashOffset".into(), json!(st.dash_offset));
        }
        entries.push(Value::Object(entry));
    }
    json!({
        "strokes": entries,
        "version": 1,
    })
}

fn figma_scope_name(scope: &str) -> Result<&'static str, Error> {
    Ok(match scope {
        "ALL_SCOPES" => "ALL_SCOPES",
        "TEXT_CONTENT" => "TEXT_CONTENT",
        "CORNER_RADIUS" => "CORNER_RADIUS",
        "WIDTH_HEIGHT" => "WIDTH_HEIGHT",
        "GAP" => "GAP",
        "ALL_FILLS" => "ALL_FILLS",
        "FRAME_FILL" => "FRAME_FILL",
        "SHAPE_FILL" => "SHAPE_FILL",
        "TEXT_FILL" => "TEXT_FILL",
        "STROKE" | "STROKE_COLOR" => "STROKE",
        "STROKE_FLOAT" => "STROKE_FLOAT",
        "EFFECT_FLOAT" => "EFFECT_FLOAT",
        "EFFECT_COLOR" => "EFFECT_COLOR",
        "OPACITY" => "OPACITY",
        "FONT_STYLE" => "FONT_STYLE",
        "FONT_FAMILY" => "FONT_FAMILY",
        "FONT_SIZE" => "FONT_SIZE",
        "LINE_HEIGHT" => "LINE_HEIGHT",
        "LETTER_SPACING" => "LETTER_SPACING",
        "PARAGRAPH_SPACING" => "PARAGRAPH_SPACING",
        "PARAGRAPH_INDENT" => "PARAGRAPH_INDENT",
        "FONT_VARIATIONS" => "FONT_VARIATIONS",
        "TRANSFORM" => "TRANSFORM",
        "COLOR_OPACITY" => "COLOR_OPACITY",
        other => {
            return Err(Error::Unsupported(format!(
                "FIG export cannot preserve variable scope {other}"
            )));
        }
    })
}

fn prototype_literal(value: &Value) -> Option<Value> {
    let (data_type, payload) = match value {
        Value::Bool(b) => ("BOOLEAN", json!({ "boolValue": b })),
        Value::Number(n) => ("FLOAT", json!({ "floatValue": n })),
        Value::String(s) => ("STRING", json!({ "textValue": s })),
        _ => return None,
    };
    Some(json!({ "dataType": data_type, "resolvedDataType": data_type, "value": payload }))
}

fn position_key(idx: usize) -> String {
    format!("p{idx:06x}")
}

fn fig_key_code(key: &str) -> Option<u32> {
    Some(match key {
        "Enter" => 13,
        "Backspace" => 8,
        "Tab" => 9,
        "Escape" => 27,
        "Space" => 32,
        "ArrowLeft" => 37,
        "ArrowUp" => 38,
        "ArrowRight" => 39,
        "ArrowDown" => 40,
        key if key.chars().count() == 1 => key.chars().next()?.to_ascii_uppercase() as u32,
        key if key.starts_with("Gamepad:") => key[8..].parse().ok()?,
        _ => return None,
    })
}

/// Import synthesizes maintained Hover/Press end actions. Re-export must accept
/// those exact defaults without rejecting the whole document.
fn synthesized_end_actions(inter: &Interaction) -> bool {
    let Some(end) = inter.end_actions.as_ref().filter(|end| !end.is_empty()) else {
        return true;
    };
    if !matches!(inter.trigger.as_str(), "while-hovering" | "while-pressing") || end.len() != 1 {
        return false;
    }
    let kind = end[0].kind.as_str();
    if inter.actions.iter().any(|action| action.kind == "overlay") {
        kind == "close-overlay"
    } else if inter.actions.iter().any(|action| action.kind == "navigate") {
        kind == "back"
    } else if inter
        .actions
        .iter()
        .any(|action| action.kind == "change-to")
    {
        kind == "change-to"
    } else {
        false
    }
}

fn parse_color_rgba(doc: &Document, raw: &str) -> Result<[f64; 4], Error> {
    use crate::color::{ColorSpace, parse};
    let settings = doc.color_management.unwrap_or_default();
    let (space, rgb, alpha) = parse(raw, settings.document_space).map_err(Error::Unsupported)?;
    let target = if settings.document_space == ColorSpace::DisplayP3 {
        ColorSpace::DisplayP3
    } else {
        ColorSpace::Srgb
    };
    let [r, g, b] = if space == target {
        rgb
    } else {
        settings.from_working(settings.to_working(rgb, space), target)
    };
    Ok([r, g, b, alpha])
}

fn color_json(rgba: [f64; 4]) -> Value {
    json!({ "r": rgba[0], "g": rgba[1], "b": rgba[2], "a": rgba[3] })
}

/// Figma's canonical hidden internal canvas holding local variables, variable
/// collections, and shared styles (`guid = (0, 2)`, `position = "~"`).
const INTERNAL_CANVAS_NAME: &str = "Internal Only Canvas";
const INTERNAL_CANVAS_GUID: (u32, u32) = (0, 2);

fn figma_sort_position(idx: usize) -> String {
    if idx < 90 {
        ((b'!' + idx as u8) as char).to_string()
    } else {
        format!("{{{:06x}", idx)
    }
}

/// Figma paints `backgroundColor.a * backgroundOpacity` and skips the page when
/// `backgroundEnabled` is false. fig2sketch before the optional lookup reads
/// `backgroundOpacity` directly and aborts with `KeyError` when only
/// `backgroundColor` is present. Store straight RGB in the color and the
/// authored alpha in `backgroundOpacity`.
fn insert_page_background(
    canvas: &mut Map<String, Value>,
    doc: &Document,
    background: &str,
) -> Result<(), Error> {
    let mut rgba = parse_color_rgba(doc, background)?;
    let opacity = rgba[3].clamp(0., 1.);
    rgba[3] = 1.;
    canvas.insert("backgroundColor".into(), color_json(rgba));
    canvas.insert("backgroundOpacity".into(), json!(opacity));
    canvas.insert("backgroundEnabled".into(), json!(true));
    Ok(())
}

fn matrix_json(t: Transform) -> Value {
    let [a, b, c, d, tx, ty] = t.0;
    json!({
        "m00": a,
        "m01": c,
        "m02": tx,
        "m10": b,
        "m11": d,
        "m12": ty,
    })
}

fn constraint_enum(anchor: Anchor) -> &'static str {
    match anchor {
        Anchor::Start => "MIN",
        Anchor::Center => "CENTER",
        Anchor::End => "MAX",
        Anchor::Stretch => "STRETCH",
        Anchor::Scale => "SCALE",
    }
}

fn stack_justify_enum(align: Align) -> &'static str {
    match align {
        Align::Start => "MIN",
        Align::Center | Align::UnsafeCenter => "CENTER",
        Align::End | Align::UnsafeEnd => "MAX",
        Align::SpaceBetween => "SPACE_BETWEEN",
        Align::SpaceAround => "SPACE_AROUND",
        Align::SpaceEvenly => "SPACE_EVENLY",
        Align::Stretch | Align::Baseline => "MIN",
    }
}

// Figma Desktop writes user-entered percentages as RAW em multiples.
// PERCENT is relative to the font's intrinsic line height; 100 is Auto.
fn fig_line_height(style: &crate::font::TextStyle) -> Value {
    if style.line_height_auto {
        json!({ "units": "PERCENT", "value": 100. })
    } else if let Some(px) = style.line_height_pixels {
        json!({ "units": "PIXELS", "value": px })
    } else {
        json!({ "units": "RAW", "value": style.line_height })
    }
}

fn write_text_alignment(style: &crate::font::TextStyle, record: &mut Map<String, Value>) {
    let horizontal = match style.align.as_str() {
        "center" => "CENTER",
        "end" | "right" => "RIGHT",
        "justify" => "JUSTIFIED",
        _ => "LEFT",
    };
    let vertical = match style.vertical_align.as_str() {
        "middle" | "center" => "CENTER",
        "bottom" => "BOTTOM",
        _ => "TOP",
    };
    record.insert("textAlignHorizontal".into(), json!(horizontal));
    record.insert("textAlignVertical".into(), json!(vertical));
}

fn fig_paragraph_align(align: &str) -> &'static str {
    match align {
        "center" => "CENTER",
        "end" => "RIGHT",
        "justify" => "JUSTIFIED",
        _ => "LEFT",
    }
}

fn stack_align_enum(align: Align) -> &'static str {
    match align {
        Align::Baseline => "BASELINE",
        Align::Center | Align::UnsafeCenter => "CENTER",
        Align::End | Align::UnsafeEnd => "MAX",
        _ => "MIN",
    }
}

fn stack_self_enum(align: Option<Align>) -> &'static str {
    match align {
        Some(Align::Start) => "MIN",
        Some(Align::Center | Align::UnsafeCenter) => "CENTER",
        Some(Align::End | Align::UnsafeEnd) => "MAX",
        Some(Align::Stretch) => "STRETCH",
        _ => "AUTO",
    }
}

fn grid_child_align_enum(align: Option<Align>) -> &'static str {
    match align {
        Some(Align::Start) => "MIN",
        Some(Align::Center | Align::UnsafeCenter) => "CENTER",
        Some(Align::End | Align::UnsafeEnd) => "MAX",
        _ => "AUTO",
    }
}

fn size_mode_enum(mode: SizeMode) -> &'static str {
    match mode {
        SizeMode::Hug => "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
        SizeMode::Fixed | SizeMode::Fill | SizeMode::Relative => "FIXED",
    }
}

fn stroke_cap_enum(cap: &str, marker: crate::stroke::Marker) -> &'static str {
    use crate::stroke::Marker;
    match marker {
        Marker::Arrow => "ARROW_LINES",
        Marker::Triangle => "ARROW_EQUILATERAL",
        Marker::Diamond => "DIAMOND_FILLED",
        Marker::Circle => "CIRCLE_FILLED",
        Marker::Square => "SQUARE",
        Marker::None | Marker::Bar => match cap {
            "round" => "ROUND",
            "square" => "SQUARE",
            _ => "NONE",
        },
    }
}

fn marker_style_enum(marker: crate::stroke::Marker, cap: &str) -> &'static str {
    use crate::stroke::Marker;
    match marker {
        Marker::Arrow => "ARROW_LINES",
        Marker::Triangle => "ARROW_EQUILATERAL",
        Marker::Diamond => "DIAMOND_FILLED",
        Marker::Circle => "CIRCLE_FILLED",
        Marker::Square => "SQUARE_FILLED",
        Marker::Bar => "BAR",
        Marker::None => match cap {
            "round" => "ROUND",
            "square" => "SQUARE",
            _ => "NONE",
        },
    }
}

/// FIG stores a start/end cap per endpoint vertex style. An open chain can
/// therefore represent a double arrow (or any distinct start marker) exactly:
/// the two endpoint vertices point at `strokeCap` entries in the vector's
/// style override table. Closed shapes and mixed stroke styles stay fail-closed.
fn endpoint_cap_styles(
    net: &Network,
    stroke: &crate::scene::Stroke,
) -> Result<Option<(Vec<u32>, Vec<Value>)>, Error> {
    use crate::stroke::Marker;
    if stroke.start_marker == Marker::None && stroke.end_marker == Marker::None {
        return Ok(None);
    }
    let Some((start, end)) = crate::fig_geometry::single_open_chain_endpoints(net) else {
        return Err(Error::Unsupported(
            "FIG export cannot preserve start/end markers on a branched or closed vector".into(),
        ));
    };
    let line_cap = matches!(stroke.cap.as_str(), "round" | "square");
    if line_cap && stroke.start_marker != Marker::None && stroke.end_marker != Marker::None {
        return Err(Error::Unsupported(
            "FIG export cannot preserve two markers with a round or square line cap".into(),
        ));
    }
    let start_cap = marker_style_enum(stroke.start_marker, &stroke.cap);
    let end_cap = marker_style_enum(stroke.end_marker, &stroke.cap);
    let mut styles = vec![0_u32; net.vertices.len()];
    let table = if start_cap == end_cap {
        styles[start] = 1;
        styles[end] = 1;
        vec![json!({ "styleID": 1, "strokeCap": start_cap })]
    } else {
        styles[start] = 1;
        styles[end] = 2;
        vec![
            json!({ "styleID": 1, "strokeCap": start_cap }),
            json!({ "styleID": 2, "strokeCap": end_cap }),
        ]
    };
    Ok(Some((styles, table)))
}

/// FIG `handleMirroring` is the only archived home for an anchor's explicit
/// handle constraint. Without it a reopened vector re-derives its modes from
/// the current tangents, so a mirrored pair dragged back onto its anchor
/// loses the author's intent on the next handle drag. Only constraints the
/// geometry cannot already express are archived; a redundant override would
/// change nothing on reopen and would push the record past older FIG schemas.
fn curve_mirroring_styles(net: &Network) -> Option<(Vec<u32>, Vec<Value>)> {
    use crate::scene::CurveMode;
    let modes = net.curve_modes.as_ref()?;
    let index: HashMap<&str, usize> = net
        .vertices
        .iter()
        .enumerate()
        .map(|(i, v)| (v.id.as_str(), i))
        .collect();
    // The reopened editor compares the anchor's two incident handles. Anything
    // other than exactly two leaves the pair unknown, so the explicit
    // constraint has to be archived.
    let mut incident: Vec<Vec<Option<Point>>> = vec![Vec::new(); net.vertices.len()];
    for edge in &net.edges {
        if let Some(&i) = index.get(edge.from.as_str()) {
            incident[i].push(edge.c1);
        }
        if let Some(&i) = index.get(edge.to.as_str()) {
            incident[i].push(edge.c2);
        }
    }
    let mut styles = vec![0_u32; net.vertices.len()];
    let mut table: Vec<Value> = Vec::new();
    for (i, vertex) in net.vertices.iter().enumerate() {
        let inferred = inferred_mirror(vertex, &incident[i]);
        let mirroring = match modes.get(&vertex.id) {
            Some(CurveMode::Mirrored) if inferred != InferredMirror::Full => "ANGLE_AND_LENGTH",
            Some(CurveMode::Asymmetric) if inferred != InferredMirror::Angle => "ANGLE",
            // A FIG `NONE` reads back as Independent only while the anchor
            // still owns a handle; a handle-less anchor would return as
            // Straight, so it stays unclaimed instead.
            Some(CurveMode::Independent)
                if inferred != InferredMirror::None && incident[i].iter().any(Option::is_some) =>
            {
                "NONE"
            }
            // Straight has no FIG handleMirroring value.
            _ => continue,
        };
        styles[i] = table.len() as u32 + 1;
        table.push(json!({ "styleID": styles[i], "handleMirroring": mirroring }));
    }
    (!table.is_empty()).then_some((styles, table))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum InferredMirror {
    None,
    Full,
    Angle,
}

/// What the next handle drag would infer for an anchor that carries no
/// archived constraint: both handles present, pointing opposite ways, and
/// equally long for a full mirror or unequally long for an angle mirror.
fn inferred_mirror(vertex: &crate::scene::Vertex, incident: &[Option<Point>]) -> InferredMirror {
    let [Some(a), Some(b)] = incident else {
        return InferredMirror::None;
    };
    let (ax, ay) = (a.x - vertex.x, a.y - vertex.y);
    let (bx, by) = (b.x - vertex.x, b.y - vertex.y);
    let (la, lb) = (ax.hypot(ay), bx.hypot(by));
    if la < 1e-6 || lb < 1e-6 {
        return InferredMirror::None;
    }
    if (ax * by - ay * bx).abs() > 1e-3 * la * lb || ax * bx + ay * by >= 0. {
        return InferredMirror::None;
    }
    let ratio = la / lb;
    if ratio > 0.98 && ratio < 1.02 {
        InferredMirror::Full
    } else {
        InferredMirror::Angle
    }
}

/// Endpoint caps and handle mirroring share one vertex style table. Merged
/// entries take fresh style IDs so neither override kind displaces the other.
fn merged_vertex_styles(
    caps: Option<(Vec<u32>, Vec<Value>)>,
    mirroring: Option<(Vec<u32>, Vec<Value>)>,
) -> Option<(Vec<u32>, Vec<Value>)> {
    match (caps, mirroring) {
        (None, None) => None,
        (Some(only), None) | (None, Some(only)) => Some(only),
        (Some((mut styles, mut table)), Some((mirror_styles, mirror_table))) => {
            let base = table.len() as u32;
            let mut remap = vec![0_u32; mirror_table.len() + 1];
            for entry in mirror_table {
                let id = entry["styleID"].as_u64().unwrap_or(0) as usize;
                if id == 0 || id >= remap.len() {
                    continue;
                }
                remap[id] = base + id as u32;
                let mut entry = entry;
                entry["styleID"] = json!(base + id as u32);
                table.push(entry);
            }
            for (slot, id) in mirror_styles.iter().enumerate() {
                if let Some(next) = remap.get(*id as usize).copied().filter(|next| *next != 0) {
                    styles[slot] = next;
                }
            }
            Some((styles, table))
        }
    }
}

/// Use only a simple preserved corner source whose rebuilt stroke is exactly
/// the current authored stroke. Keep the explicit fill commands independently:
/// imported fills and the editable network are not always the same contour.
fn fig_editable_corner_network(
    geometry: &crate::vector_geometry::VectorGeometry,
) -> Option<(&Network, Vec<u32>, Vec<Value>)> {
    let source = geometry.corner_source.as_ref()?;
    if source.scale != [1., 1.]
        || source.smoothing != 0.
        || source.smoothings.as_ref().is_some_and(|values| values.iter().any(|&v| v != 0.))
        || source.network.curve_modes.as_ref().is_some_and(|m| !m.is_empty())
        || !source.radii.iter().any(|&r| r > 0.)
        || source.validate().is_err()
    {
        return None;
    }
    let smoothings = vec![0.; source.radii.len()];
    let rebuilt = crate::fig_geometry::corner_geometry(&source.network, &source.radii, &smoothings)
        .ok()??;
    if rebuilt.stroke.as_ref().unwrap_or(&rebuilt.fill)
        != geometry.stroke.as_ref().unwrap_or(&geometry.fill)
    {
        return None;
    }
    let mut ids = Vec::with_capacity(source.radii.len());
    let mut table = Vec::new();
    let mut unique: HashMap<u64, u32> = HashMap::new();
    for &radius in &source.radii {
        if radius == 0. {
            ids.push(0);
            continue;
        }
        let id = *unique.entry(radius.to_bits()).or_insert_with(|| {
            let id = table.len() as u32 + 1;
            table.push(json!({ "styleID": id, "cornerRadius": radius }));
            id
        });
        ids.push(id);
    }
    Some((&source.network, ids, table))
}

fn stroke_join_enum(join: &str) -> &'static str {
    match join {
        "round" => "ROUND",
        "bevel" => "BEVEL",
        _ => "MITER",
    }
}

fn stroke_align_enum(align: &str) -> &'static str {
    match align {
        "inside" => "INSIDE",
        "outside" => "OUTSIDE",
        _ => "CENTER",
    }
}

fn decode_data_url_image(data_url: &str) -> Result<Vec<u8>, Error> {
    let payload = data_url
        .split_once(";base64,")
        .map(|(_, b64)| b64)
        .ok_or_else(|| {
            Error::Unsupported("FIG image export requires a base64 image data URL".into())
        })?;
    crate::data_uri::decode_base64_payload(payload)
        .map_err(|e| Error::Malformed(format!("invalid image base64: {e}")))
}

fn encode_network_blob(net: &Network, vertex_styles: Option<&[u32]>) -> Result<Vec<u8>, Error> {
    let mut v_index = HashMap::with_capacity(net.vertices.len());
    for (idx, v) in net.vertices.iter().enumerate() {
        v_index.insert(v.id.as_str(), idx as u32);
    }
    let mut e_index = HashMap::with_capacity(net.edges.len());
    for (idx, e) in net.edges.iter().enumerate() {
        e_index.insert(e.id.as_str(), idx as u32);
    }

    // Build closed region loops if any exist so fill_rule ("evenodd" vs "nonzero") roundtrips faithfully.
    let mut region_loops: Vec<Vec<u32>> = Vec::new();
    if let Ok(faces) = net.faces()
        && !faces.is_empty()
    {
        // `faces()` derives every bounded region. When the Paint Bucket
        // cleared a face, only the authored `filled_faces` set may be
        // written back; otherwise export resurrects the cleared region.
        // Normalize the authored set once instead of once per derived face.
        let selected: Option<HashSet<Vec<String>>> = net.filled_faces.as_ref().map(|authored| {
            authored
                .iter()
                .map(|face| {
                    let mut face = face.clone();
                    face.sort();
                    face.dedup();
                    face
                })
                .collect()
        });
        for (face_key, _) in faces {
            if let Some(selected) = selected.as_ref() {
                let mut key = face_key.clone();
                key.sort();
                key.dedup();
                if !selected.contains(&key) {
                    continue;
                }
            }
            if let Some(ordered) = order_edge_loop(net, &face_key, &e_index) {
                region_loops.push(ordered);
            }
        }
    }

    if net
        .filled_faces
        .as_ref()
        .is_some_and(|faces| faces.is_empty())
        && !net.edges.is_empty()
    {
        return Err(Error::Unsupported(
            "FIG export cannot preserve a vector network with every fill face cleared".into(),
        ));
    }
    let nr = u32::from(!region_loops.is_empty());
    let mut out = Vec::with_capacity(12 + net.vertices.len() * 12 + net.edges.len() * 28);
    let push_u32 = |buf: &mut Vec<u8>, v: u32| buf.extend_from_slice(&v.to_le_bytes());
    let push_f32 = |buf: &mut Vec<u8>, v: f64| buf.extend_from_slice(&(v as f32).to_le_bytes());

    push_u32(&mut out, net.vertices.len() as u32);
    push_u32(&mut out, net.edges.len() as u32);
    push_u32(&mut out, nr);
    if vertex_styles.is_some_and(|styles| styles.len() != net.vertices.len()) {
        return Err(Error::Unsupported(
            "FIG export vertex styles do not cover the network".into(),
        ));
    }
    for (index, v) in net.vertices.iter().enumerate() {
        push_u32(&mut out, vertex_styles.map_or(0, |styles| styles[index]));
        push_f32(&mut out, v.x);
        push_f32(&mut out, v.y);
    }
    for e in &net.edges {
        let a = *v_index
            .get(e.from.as_str())
            .ok_or_else(|| Error::Malformed("missing network vertex".into()))?;
        let b = *v_index
            .get(e.to.as_str())
            .ok_or_else(|| Error::Malformed("missing network vertex".into()))?;
        let va = net.vertices[a as usize].point();
        let vb = net.vertices[b as usize].point();
        let ta = e.c1.map_or(Point::new(0., 0.), |c| c - va);
        let tb = e.c2.map_or(Point::new(0., 0.), |c| c - vb);
        push_u32(&mut out, 0);
        push_u32(&mut out, a);
        push_f32(&mut out, ta.x);
        push_f32(&mut out, ta.y);
        push_u32(&mut out, b);
        push_f32(&mut out, tb.x);
        push_f32(&mut out, tb.y);
    }
    if nr > 0 {
        let winding_bit = u32::from(net.fill_rule != "evenodd");
        push_u32(&mut out, winding_bit);
        push_u32(&mut out, region_loops.len() as u32);
        for lp in &region_loops {
            push_u32(&mut out, lp.len() as u32);
            for &edge_idx in lp {
                push_u32(&mut out, edge_idx);
            }
        }
    }
    Ok(out)
}

fn order_edge_loop(
    net: &Network,
    edge_ids: &[String],
    e_index: &HashMap<&str, u32>,
) -> Option<Vec<u32>> {
    let edges: Vec<usize> = edge_ids
        .iter()
        .map(|id| e_index.get(id.as_str()).map(|&i| i as usize))
        .collect::<Option<_>>()?;
    let &first = edges.first()?;
    let mut incident = HashMap::<&str, Vec<usize>>::new();
    // Reverse insertion lets pop select the same first remaining edge as the
    // original scan. Track face positions so repeated edge IDs keep their order.
    for (position, &index) in edges.iter().enumerate().rev() {
        let edge = &net.edges[index];
        incident.entry(&edge.from).or_default().push(position);
        incident.entry(&edge.to).or_default().push(position);
    }
    let mut used = vec![false; edges.len()];
    used[0] = true;
    let mut ordered = Vec::with_capacity(edges.len());
    ordered.push(first as u32);
    let start = net.edges[first].from.as_str();
    let mut cur = net.edges[first].to.as_str();
    while ordered.len() < edges.len() {
        let adjacent = incident.get_mut(cur)?;
        let position = loop {
            let position = adjacent.pop()?;
            if !used[position] {
                break position;
            }
        };
        used[position] = true;
        let next = edges[position];
        let e = &net.edges[next];
        cur = if e.from == cur {
            e.to.as_str()
        } else {
            e.from.as_str()
        };
        ordered.push(next as u32);
    }
    (cur == start).then_some(ordered)
}

fn path_to_stroke_network(path: &Path) -> Network {
    let mut vertices: Vec<crate::scene::Vertex> = Vec::new();
    let mut edges: Vec<crate::scene::Edge> = Vec::new();
    let mut subpath_start: Option<(usize, Point)> = None;
    let mut cur: Option<(usize, Point)> = None;
    let add_v = |vertices: &mut Vec<crate::scene::Vertex>, p: Point| -> usize {
        let idx = vertices.len();
        vertices.push(crate::scene::Vertex {
            id: format!("v{idx}"),
            x: p.x,
            y: p.y,
        });
        idx
    };
    for cmd in expand_arc_commands(path) {
        match cmd {
            Command::Move(p) => {
                let v = add_v(&mut vertices, p);
                subpath_start = Some((v, p));
                cur = Some((v, p));
            }
            Command::Line(p) => {
                if let Some((from, _)) = cur {
                    let to = add_v(&mut vertices, p);
                    let eid = edges.len();
                    edges.push(crate::scene::Edge {
                        id: format!("e{eid}"),
                        from: format!("v{from}"),
                        to: format!("v{to}"),
                        c1: None,
                        c2: None,
                    });
                    cur = Some((to, p));
                }
            }
            Command::Quad(q, p) => {
                if let Some((from, p0)) = cur {
                    let c1 = p0 + (q - p0) * (2. / 3.);
                    let c2 = p + (q - p) * (2. / 3.);
                    let to = add_v(&mut vertices, p);
                    let eid = edges.len();
                    edges.push(crate::scene::Edge {
                        id: format!("e{eid}"),
                        from: format!("v{from}"),
                        to: format!("v{to}"),
                        c1: Some(c1),
                        c2: Some(c2),
                    });
                    cur = Some((to, p));
                }
            }
            Command::Cubic(c1, c2, p) => {
                if let Some((from, _)) = cur {
                    let to = add_v(&mut vertices, p);
                    let eid = edges.len();
                    edges.push(crate::scene::Edge {
                        id: format!("e{eid}"),
                        from: format!("v{from}"),
                        to: format!("v{to}"),
                        c1: Some(c1),
                        c2: Some(c2),
                    });
                    cur = Some((to, p));
                }
            }
            Command::Close => {
                if let (Some((from, p_cur)), Some((start_v, p_start))) = (cur, subpath_start) {
                    if from != start_v {
                        let eid = edges.len();
                        edges.push(crate::scene::Edge {
                            id: format!("e{eid}"),
                            from: format!("v{from}"),
                            to: format!("v{start_v}"),
                            c1: None,
                            c2: None,
                        });
                    } else if p_cur != p_start {
                        let _ = p_cur;
                    }
                    cur = Some((start_v, p_start));
                }
            }
            Command::Arc { .. } | Command::SmoothCorner(_) => {}
        }
    }
    Network {
        vertices,
        edges,
        fill_rule: "nonzero".into(),
        filled_faces: None,
        curve_modes: None,
    }
}

fn expand_arc_commands(path: &Path) -> Vec<Command> {
    let mut out = Vec::with_capacity(path.commands.len());
    for cmd in &path.commands {
        match *cmd {
            Command::Arc {
                center,
                radius,
                start,
                sweep,
            } => crate::fig_geometry::arc_to_cubics(center, radius, start, sweep, &mut out),
            ref other => out.push(other.clone()),
        }
    }
    out
}

fn encode_commands_blob(path: &Path) -> Vec<u8> {
    let mut out = Vec::new();
    let push_pt = |buf: &mut Vec<u8>, p: Point| {
        buf.extend_from_slice(&(p.x as f32).to_le_bytes());
        buf.extend_from_slice(&(p.y as f32).to_le_bytes());
    };
    let mut open = false;
    for cmd in expand_arc_commands(path) {
        match cmd {
            Command::Move(p) => {
                if open {
                    out.push(0);
                }
                out.push(1);
                push_pt(&mut out, p);
                open = true;
            }
            Command::Line(p) if open => {
                out.push(2);
                push_pt(&mut out, p);
            }
            Command::Quad(c, p) if open => {
                out.push(3);
                push_pt(&mut out, c);
                push_pt(&mut out, p);
            }
            Command::Cubic(c1, c2, p) if open => {
                out.push(4);
                push_pt(&mut out, c1);
                push_pt(&mut out, c2);
                push_pt(&mut out, p);
            }
            Command::Close if open => {
                out.push(0);
                open = false;
            }
            _ => {}
        }
    }
    if open {
        out.push(0);
    }
    out
}

#[derive(Clone, Default)]
struct StyleParts {
    fill: Option<(u32, u32)>,
    stroke: Option<(u32, u32)>,
    effect: Option<(u32, u32)>,
    text: Option<(u32, u32)>,
}

type TemplateMember<'a> = (&'a Node, usize);

/// One ordered walk per component template, matching the legacy
/// `find_template_member` stack order. Only the first hit for a key or node id
/// is kept, and the visit ordinal preserves the 20k `component_layer_text` cap.
fn build_template_lookup<'a>(
    doc: &'a Document,
    comp_id: &str,
) -> HashMap<&'a str, TemplateMember<'a>> {
    let Some(root) = doc.nodes.get(comp_id) else {
        return HashMap::new();
    };
    let mut stack: Vec<&'a str> = root.children.iter().map(String::as_str).collect();
    let mut out: HashMap<&'a str, TemplateMember<'a>> = HashMap::new();
    let mut visited = 0usize;
    while let Some(cid) = stack.pop() {
        let Some(child) = doc.nodes.get(cid) else {
            return out;
        };
        visited += 1;
        out.entry(cid).or_insert((child, visited));
        if let Some(key) = child.component_key.as_deref() {
            out.entry(key).or_insert((child, visited));
        }
        if child.instance.is_none() {
            stack.extend(child.children.iter().map(String::as_str));
        }
    }
    out
}

struct FigExporter<'a> {
    doc: &'a Document,
    annotations: Option<Box<FigAnnotationIndex<'a>>>,
    node_guids: HashMap<String, (u32, u32)>,
    internal_canvas_guid: Option<(u32, u32)>,
    var_col_guids: HashMap<String, (u32, u32)>,
    var_mode_guids: HashMap<(String, String), (u32, u32)>,
    var_guids: HashMap<String, (u32, u32)>,
    style_parts: HashMap<String, StyleParts>,
    prop_guids: HashMap<(String, String), (u32, u32)>,
    slot_guids: HashMap<(String, String), (u32, u32)>,
    grid_track_guids: HashMap<(String, bool, usize), (u32, u32)>,
    used_guids: HashSet<(u32, u32)>,
    next_local_by_session: HashMap<u32, u32>,
    font_names: HashMap<String, Option<super::face::Name>>,
    font_has_wght: HashMap<String, bool>,
    component_properties: HashMap<&'a str, Option<BTreeMap<String, crate::components::Property>>>,
    component_templates: HashMap<&'a str, HashMap<&'a str, TemplateMember<'a>>>,
    component_parents: HashMap<&'a str, &'a Node>,
    images: BTreeMap<String, Vec<u8>>,
    blobs: Vec<Vec<u8>>,
    omitted_preset_formats: BTreeSet<String>,
    /// Content-free names of authored settings this archive cannot carry.
    /// A FIG reader that ignores them would silently change the layout.
    fidelity_notes: BTreeSet<String>,
    /// Source line boxes retained per node guid key (`sessionID:localID`).
    retained_line_box_baselines: BTreeMap<String, String>,
    /// Sketch re-export keeps the historical LINE records byte-for-byte; the
    /// legacy 117 fixture is a wire-compatibility oracle for that path.
    legacy_sketch_lines: bool,
}

const FIDELITY_NOTE_CAP: usize = 256;

fn insert_fidelity_note(notes: &mut BTreeSet<String>, note: &str) {
    if notes.len() < FIDELITY_NOTE_CAP {
        notes.insert(note.to_owned());
    }
}

fn unresolved_single_face_sketch_style(style: &crate::font::TextStyle, node: &Node) -> bool {
    style.font_id == "default"
        && style.line_height_auto
        && style.line_box_baseline.is_empty()
        && style.variations.is_empty()
        && node
            .text_runs
            .iter()
            .all(|r| r.weight.is_none() && r.font_id.as_deref().is_none_or(|id| id == "default"))
}

impl<'a> FigExporter<'a> {
    /// Record one authored setting the archive cannot carry. The note names
    /// the setting only: no node, layer, path or document content.
    fn note_fidelity(&mut self, note: &str) {
        insert_fidelity_note(&mut self.fidelity_notes, note);
    }

    fn new(doc: &'a Document) -> Self {
        let mut exp = Self {
            doc,
            annotations: should_index_fig_annotations(doc.reviews.len(), doc.nodes.len())
                .then(|| Box::new(FigAnnotationIndex::new(&doc.reviews))),
            node_guids: HashMap::new(),
            internal_canvas_guid: None,
            var_col_guids: HashMap::new(),
            var_mode_guids: HashMap::new(),
            var_guids: HashMap::new(),
            style_parts: HashMap::new(),
            prop_guids: HashMap::new(),
            slot_guids: HashMap::new(),
            grid_track_guids: HashMap::new(),
            used_guids: HashSet::from([(0, 0)]),
            next_local_by_session: HashMap::new(),
            font_names: HashMap::new(),
            font_has_wght: HashMap::new(),
            component_properties: HashMap::new(),
            component_templates: HashMap::new(),
            component_parents: HashMap::new(),
            images: BTreeMap::new(),
            blobs: Vec::new(),
            omitted_preset_formats: BTreeSet::new(),
            fidelity_notes: BTreeSet::new(),
            retained_line_box_baselines: BTreeMap::new(),
            legacy_sketch_lines: doc.design_system.as_ref().is_some_and(|system| {
                system
                    .sketch_containers
                    .keys()
                    .any(|key| key.starts_with("sketch") || key == "currentPageIndex")
            }),
        };
        if doc
            .nodes
            .values()
            .any(|node| crate::interop::sketch_reserves_space(doc, node))
        {
            exp.note_fidelity("sketch-stack-preserve-space-when-hidden-not-expressible-in-fig");
        }
        let wants_internal_assets = doc
            .design_system
            .as_ref()
            .is_some_and(|system| !system.collections.is_empty() || !system.styles.is_empty());
        let imported_internal_pages: HashSet<&str> = doc
            .design_system
            .as_ref()
            .and_then(|s| s.sketch_containers.get("figDocument"))
            .filter(|r| r["source"] == "figma")
            .and_then(|r| r["internalPages"].as_array())
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let has_existing_internal_page = doc
            .pages
            .iter()
            .any(|page| imported_internal_pages.contains(page.id.as_str()));
        let mut sorted_ids: Vec<&String> = doc.nodes.keys().collect();
        sorted_ids.sort();
        // Reserve every imported layer and page before allocating IDs to new content.
        let owners = doc
            .pages
            .iter()
            .map(|page| (&page.id, 0))
            .chain(sorted_ids.iter().map(|&id| (id, 1)));
        let mut needs_guid = Vec::new();
        for (id, session) in owners {
            let parsed = id
                .strip_prefix("fig-")
                .and_then(|rest| rest.split_once('-'))
                .and_then(|(s, l)| Some((s.parse::<u32>().ok()?, l.parse::<u32>().ok()?)))
                .filter(|&pair| pair != (u32::MAX, u32::MAX));
            if let Some(pair) = parsed.filter(|pair| exp.used_guids.insert(*pair)) {
                exp.node_guids.insert(id.clone(), pair);
            } else {
                needs_guid.push((id, session));
            }
        }
        // Prefer Figma's canonical (0, 2) GUID for the hidden internal canvas
        // whenever no imported layer or page already owns it.
        if wants_internal_assets
            && !has_existing_internal_page
            && exp.used_guids.insert(INTERNAL_CANVAS_GUID)
        {
            exp.internal_canvas_guid = Some(INTERNAL_CANVAS_GUID);
        }
        for (id, session) in needs_guid {
            let guid = if session == 0
                && imported_internal_pages.contains(id.as_str())
                && exp.used_guids.insert(INTERNAL_CANVAS_GUID)
            {
                INTERNAL_CANVAS_GUID
            } else {
                exp.alloc_guid(session)
            };
            exp.node_guids.insert(id.clone(), guid);
        }
        if let Some(ds) = &doc.design_system {
            let mut next_mode_session = 1u32;
            for (col_id, col) in &ds.collections {
                let c_gid = exp.alloc_guid(1);
                exp.var_col_guids.insert(col_id.clone(), c_gid);
                for mode in &col.modes {
                    let m_gid = (next_mode_session, 0);
                    next_mode_session = next_mode_session.saturating_add(1);
                    exp.used_guids.insert(m_gid);
                    exp.var_mode_guids
                        .insert((col_id.clone(), mode.clone()), m_gid);
                }
            }
            for var_id in ds.variables.keys() {
                let v_gid = exp.alloc_guid(1);
                exp.var_guids.insert(var_id.clone(), v_gid);
            }
        }
        for cid in &sorted_ids {
            if doc.nodes[*cid].component_set {
                for prop_id in doc.nodes[*cid].component_set_properties.keys() {
                    let gid = exp.alloc_guid(7);
                    exp.prop_guids
                        .insert(((*cid).clone(), prop_id.clone()), gid);
                }
            }
        }
        let sets = crate::components::component_set_index(doc);
        for cid in &sorted_ids {
            if doc.nodes[*cid].component.is_some() {
                let effective =
                    crate::components::effective_properties_indexed(doc, &sets, cid.as_str()).ok();
                exp.component_properties.insert(cid.as_str(), effective);
                exp.component_templates
                    .insert(cid.as_str(), build_template_lookup(doc, cid.as_str()));
            }
        }
        for parent in doc.nodes.values() {
            for child in &parent.children {
                exp.component_parents
                    .entry(child.as_str())
                    .or_insert(parent);
            }
        }
        for cid in sorted_ids {
            if let Some(comp) = &doc.nodes[cid].component {
                let set_id = sets.get(cid.as_str()).map(|s| s.id.as_str());
                for prop_id in comp.properties.keys() {
                    let gid = set_id
                        .and_then(|sid| {
                            exp.prop_guids
                                .get(&(sid.to_string(), prop_id.clone()))
                                .copied()
                        })
                        .unwrap_or_else(|| exp.alloc_guid(7));
                    exp.prop_guids.insert((cid.clone(), prop_id.clone()), gid);
                }
                if let Some(sid) = set_id {
                    for prop_id in doc.nodes[sid].component_set_properties.keys() {
                        if let Some(&gid) = exp.prop_guids.get(&(sid.to_string(), prop_id.clone()))
                        {
                            exp.prop_guids
                                .entry((cid.clone(), prop_id.clone()))
                                .or_insert(gid);
                        }
                    }
                }
                for slot_id in comp.slots.keys() {
                    let gid = exp.alloc_guid(7);
                    exp.slot_guids.insert((cid.clone(), slot_id.clone()), gid);
                }
            }
            if let Some(l) = &doc.nodes[cid].layout
                && l.mode == Flow::Grid
            {
                let cols = l.columns.max(1);
                for c in 0..cols {
                    let gid = exp.alloc_guid(8);
                    exp.grid_track_guids.insert((cid.clone(), false, c), gid);
                }
                let max_row = doc.nodes[cid]
                    .children
                    .iter()
                    .filter_map(|k| doc.nodes.get(k))
                    .map(|n| {
                        let s = n.sizing_value();
                        s.row_start.unwrap_or(1).saturating_sub(1) + s.row_span
                    })
                    .max()
                    .unwrap_or(1)
                    .max(doc.nodes[cid].children.len().div_ceil(cols).max(1))
                    .max(l.grid_rows.len());
                for r in 0..max_row.min(64) {
                    let gid = exp.alloc_guid(8);
                    exp.grid_track_guids.insert((cid.clone(), true, r), gid);
                }
            }
        }
        exp
    }

    fn alloc_guid(&mut self, session: u32) -> (u32, u32) {
        let next = self.next_local_by_session.entry(session).or_insert(1);
        loop {
            let guid = (session, *next);
            *next += 1;
            if self.used_guids.insert(guid) {
                return guid;
            }
        }
    }

    fn push_blob(&mut self, bytes: Vec<u8>) -> u64 {
        let id = self.blobs.len() as u64;
        self.blobs.push(bytes);
        id
    }

    fn register_image(&mut self, data_url: &str) -> Result<Vec<Value>, Error> {
        let bytes = decode_data_url_image(data_url)?;
        let digest = Sha1::digest(&bytes);
        let hash20: [u8; 20] = digest.into();
        let hex = futureox_design_foundation::hex::encode_lower(&hash20);
        self.images.entry(hex).or_insert(bytes);
        Ok(hash20.iter().map(|&b| Value::from(b as u64)).collect())
    }

    fn encode_paint(&mut self, p: &Paint, bound_var: Option<&str>) -> Result<Value, Error> {
        if p.video.is_some() {
            return Err(Error::Unsupported(
                "FIG export cannot preserve a video paint".into(),
            ));
        }
        let mut m = Map::new();
        m.insert("visible".into(), json!(p.visible));
        m.insert("opacity".into(), json!(p.opacity.clamp(0., 1.)));
        m.insert("blendMode".into(), json!(blend_enum(&p.blend)));
        match p.kind.as_str() {
            "solid" => {
                m.insert("type".into(), json!("SOLID"));
                let mut rgba = parse_color_rgba(self.doc, &p.color)?;
                // Figma multiplies paint.opacity and color.a; store straight RGB + alpha=1, opacity=alpha*opacity.
                let combined_opacity = (rgba[3] * p.opacity).clamp(0., 1.);
                rgba[3] = 1.0;
                m.insert("color".into(), color_json(rgba));
                m.insert("opacity".into(), json!(combined_opacity));
                if let Some(var_id) = bound_var
                    && let Some(&vgid) = self.var_guids.get(var_id)
                {
                    m.insert(
                        "colorVar".into(),
                        json!({
                            "dataType": "ALIAS",
                            "resolvedDataType": "COLOR",
                            "value": { "alias": { "guid": guid_json(vgid) } }
                        }),
                    );
                }
            }
            "linear" | "radial" | "angular" | "diamond" => {
                if p.spread_method
                    .is_some_and(|spread| spread != crate::scene::GradientSpread::Pad)
                {
                    return Err(Error::Unsupported(
                        "FIG export cannot preserve gradient spreadMethod".into(),
                    ));
                }
                let kind = match p.kind.as_str() {
                    "radial" => "GRADIENT_RADIAL",
                    "angular" => "GRADIENT_ANGULAR",
                    "diamond" => "GRADIENT_DIAMOND",
                    _ => "GRADIENT_LINEAR",
                };
                m.insert("type".into(), json!(kind));
                let mut stops = Vec::with_capacity(p.stops.len());
                for s in &p.stops {
                    stops.push(json!({
                        "position": s.offset.clamp(0., 1.),
                        "color": color_json(parse_color_rgba(self.doc, &s.color)?),
                    }));
                }
                m.insert("stops".into(), Value::Array(stops));
                let angle_transform = |angle: f64| {
                    let rad = angle.to_radians();
                    let (sin, cos) = rad.sin_cos();
                    Transform([
                        cos,
                        sin,
                        -sin,
                        cos,
                        0.5 - 0.5 * cos + 0.5 * sin,
                        0.5 - 0.5 * sin - 0.5 * cos,
                    ])
                };
                let transform = if let Some(t) = p.transform {
                    let uv = if matches!(p.kind.as_str(), "angular" | "diamond") && p.angle != 0. {
                        t.concat(angle_transform(p.angle))
                    } else {
                        t
                    };
                    uv.inverse().unwrap_or_default()
                } else if matches!(p.kind.as_str(), "linear" | "angular" | "diamond")
                    && p.angle != 0.
                {
                    angle_transform(p.angle).inverse().unwrap_or_default()
                } else {
                    Transform::default()
                };
                m.insert("transform".into(), matrix_json(transform));
                if let Some(interp) = p.color_interpolation {
                    match interp {
                        crate::scene::GradientInterpolation::Oklab => {
                            m.insert("interpolationColorSpace".into(), json!("OKLAB"));
                        }
                        crate::scene::GradientInterpolation::Oklch => {
                            m.insert("interpolationColorSpace".into(), json!("OKLCH"));
                        }
                        crate::scene::GradientInterpolation::Rgb => {
                            return Err(Error::Unsupported(
                                "FIG export cannot preserve editable Sketch gradient interpolation"
                                    .into(),
                            ));
                        }
                    }
                }
            }
            "image" => {
                let Some(src) = p.image.as_deref() else {
                    return Err(Error::Unsupported(
                        "FIG image paint needs embedded image data".into(),
                    ));
                };
                let hash = self.register_image(src)?;
                m.insert("type".into(), json!("IMAGE"));
                m.insert("image".into(), json!({ "hash": hash }));
                let scale_mode = if let Some(tile) = &p.tile {
                    use crate::pattern_fill::{GRID, STAGGER_HORIZONTAL, STAGGER_VERTICAL};
                    if tile.size != [0., 0.] || tile.offset != [0., 0.] || p.transform.is_some() {
                        return Err(Error::Unsupported("FIG export cannot preserve a custom tile size, offset or image placement".into()));
                    }
                    // FIG stores tiling itself; the single-placement fit mode
                    // is not part of TILE and must not reject a Fit→Tile paint
                    // that still carries `fit: contain`.
                    let mode = match tile.mode.as_str() {
                        GRID => "RECTANGULAR",
                        STAGGER_HORIZONTAL => "HORIZONTAL_HEXAGONAL",
                        STAGGER_VERTICAL => "VERTICAL_HEXAGONAL",
                        _ => {
                            return Err(Error::Unsupported(
                                "FIG export cannot preserve disabled tile settings".into(),
                            ));
                        }
                    };
                    m.insert("patternTileType".into(), json!(mode));
                    m.insert("scale".into(), json!(tile.scale));
                    m.insert("rotation".into(), json!(tile.rotation));
                    m.insert(
                        "patternSpacing".into(),
                        json!({ "x": tile.spacing[0], "y": tile.spacing[1] }),
                    );
                    m.insert(
                        "horizontalAlignment".into(),
                        json!(tile.alignment[0].to_ascii_uppercase()),
                    );
                    m.insert(
                        "verticalAlignment".into(),
                        json!(tile.alignment[1].to_ascii_uppercase()),
                    );
                    "TILE"
                } else if let Some(matrix) = p.transform {
                    // Interactive crop writes a node-to-image transform; the
                    // fit field is irrelevant once STRETCH + transform owns
                    // placement.
                    let inverse = matrix
                        .inverse()
                        .map_err(|_| Error::Unsupported("singular FIG crop transform".into()))?;
                    m.insert("transform".into(), matrix_json(inverse));
                    // v106 stores a crop as STRETCH with a node-to-image transform.
                    "STRETCH"
                } else {
                    match p.fit.as_str() {
                        "contain" => "FIT",
                        "fill" | "stretch" => "STRETCH",
                        _ => "FILL",
                    }
                };
                m.insert("imageScaleMode".into(), json!(scale_mode));
                if let Some(adj) = &p.adjust {
                    let mut filter = json!({
                        "exposure": adj.exposure,
                        "contrast": adj.contrast,
                        "vibrance": adj.color,
                        "temperature": adj.temperature,
                        "tint": adj.tint,
                        "highlights": adj.highlights,
                        "shadows": adj.shadows,
                    });
                    // Emit the newer fields only when authored; zero is the
                    // identity and omitting it keeps existing archives byte-stable.
                    for (key, value) in [
                        ("detail", adj.detail),
                        ("vignette", adj.vignette),
                        ("brightness", adj.brightness),
                    ] {
                        if value != 0. {
                            filter[key] = json!(value);
                        }
                    }
                    m.insert("paintFilter".into(), filter);
                }
            }
            "pattern" => {
                m.insert("type".into(), json!("PATTERN"));
                let src_id = p.source_node_id.as_deref().filter(|id| !id.is_empty());
                let Some(src_id) = src_id else {
                    return Err(Error::Unsupported(
                        "FIG export cannot preserve a dynamic pattern paint without a source layer"
                            .into(),
                    ));
                };
                let Some(&src_gid) = self.node_guids.get(src_id) else {
                    return Err(Error::Unsupported(
                        "FIG export cannot preserve a dynamic pattern whose source layer is missing"
                            .into(),
                    ));
                };
                m.insert("sourceNodeId".into(), guid_json(src_gid));
                let tile = p
                    .tile
                    .clone()
                    .unwrap_or_else(crate::pattern_fill::PatternTile::native);
                // The FIG `PATTERN` wire carries a uniform scale, spacing,
                // rotation and alignment, but no per-axis cell period or
                // offset. Refuse instead of silently rewriting them to defaults.
                if tile.size != [0., 0.] || tile.offset != [0., 0.] {
                    return Err(Error::Unsupported(
                        "FIG export cannot preserve a custom pattern tile size or offset".into(),
                    ));
                }
                use crate::pattern_fill::{STAGGER_HORIZONTAL, STAGGER_VERTICAL};
                let mode = match tile.mode.as_str() {
                    STAGGER_HORIZONTAL => "HORIZONTAL_HEXAGONAL",
                    STAGGER_VERTICAL => "VERTICAL_HEXAGONAL",
                    _ => "RECTANGULAR",
                };
                m.insert("patternTileType".into(), json!(mode));
                m.insert("scale".into(), json!(tile.scale));
                m.insert("rotation".into(), json!(tile.rotation));
                m.insert(
                    "patternSpacing".into(),
                    json!({ "x": tile.spacing[0], "y": tile.spacing[1] }),
                );
                m.insert(
                    "horizontalAlignment".into(),
                    json!(tile.alignment[0].to_ascii_uppercase()),
                );
                m.insert(
                    "verticalAlignment".into(),
                    json!(tile.alignment[1].to_ascii_uppercase()),
                );
            }
            _ => {
                return Err(Error::Unsupported(format!(
                    "FIG export cannot preserve {} paint",
                    p.kind
                )));
            }
        }
        Ok(Value::Object(m))
    }

    fn encode_effect(&self, e: &Effect, node_size: Option<[f64; 2]>) -> Result<Value, Error> {
        if e.inactive_gradient_blur.is_some() {
            return Err(Error::Unsupported(
                "FIG export cannot preserve this progressive blur".into(),
            ));
        }
        let mut m = Map::new();
        m.insert("visible".into(), json!(e.visible));
        m.insert("radius".into(), json!(e.radius.max(0.)));
        m.insert("blendMode".into(), json!(blend_enum(e.effective_blend())));
        let mut color = parse_color_rgba(self.doc, &e.color)?;
        color[3] *= e.opacity;
        m.insert("color".into(), color_json(color));
        if let Some(gb) = &e.gradient_blur {
            let Some([w, h]) =
                node_size.filter(|[w, h]| w.is_finite() && h.is_finite() && *w > 0. && *h > 0.)
            else {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve this progressive blur".into(),
                ));
            };
            if !matches!(e.kind.as_str(), "blur" | "background-blur") || gb.sketch.is_some() {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve this progressive blur".into(),
                ));
            }
            let scale = e.radius.max(0.);
            let start_radius = gb.start_count * scale;
            let end_radius = gb.end_count * scale;
            let sx = gb.start[0] / w;
            let sy = gb.start[1] / h;
            let ex = gb.end[0] / w;
            let ey = gb.end[1] / h;
            if ![start_radius, end_radius, sx, sy, ex, ey]
                .into_iter()
                .all(f64::is_finite)
                || start_radius < 0.
                || end_radius < 0.
            {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve this progressive blur".into(),
                ));
            }
            m.insert(
                "type".into(),
                json!(if e.kind == "background-blur" {
                    "BACKGROUND_BLUR"
                } else {
                    "FOREGROUND_BLUR"
                }),
            );
            m.insert("blurOpType".into(), json!("PROGRESSIVE"));
            m.insert("startRadius".into(), json!(start_radius));
            m.insert("radius".into(), json!(end_radius));
            m.insert("startOffset".into(), json!({ "x": sx, "y": sy }));
            m.insert("endOffset".into(), json!({ "x": ex, "y": ey }));
            return Ok(Value::Object(m));
        }
        match e.kind.as_str() {
            "shadow" | "inner-shadow" => {
                m.insert(
                    "type".into(),
                    json!(if e.kind == "inner-shadow" {
                        "INNER_SHADOW"
                    } else {
                        "DROP_SHADOW"
                    }),
                );
                m.insert("offset".into(), json!({ "x": e.x, "y": e.y }));
                m.insert("spread".into(), json!(e.spread));
                if let Some(behind) = e.show_shadow_behind_node {
                    m.insert("showShadowBehindNode".into(), json!(behind));
                } else if e.kind == "shadow" && e.shadow_knockout {
                    m.insert("showShadowBehindNode".into(), json!(false));
                }
            }
            "blur" | "gaussian-blur" => {
                m.insert("type".into(), json!("FOREGROUND_BLUR"));
                // FIG has a single layer blur and reads it back as the kernel
                // layer blur, which is a different effect from Sketch's
                // Gaussian blur. Carry the authored kind so a reopen keeps the
                // original pixels instead of silently downgrading the effect.
                if e.kind == "gaussian-blur" {
                    m.insert("futureoxEffectKind".into(), json!("gaussian-blur"));
                }
            }
            "background-blur" => {
                m.insert("type".into(), json!("BACKGROUND_BLUR"));
            }
            "glass" => {
                m.insert("type".into(), json!("GLASS"));
                if let Some(g) = &e.glass {
                    m.insert("refractionIntensity".into(), json!(g.refraction));
                    m.insert("refractionRadius".into(), json!(g.depth));
                    m.insert("chromaticAberration".into(), json!(g.dispersion));
                    m.insert("specularAngle".into(), json!(g.light_angle));
                    m.insert("specularIntensity".into(), json!(g.light_intensity));
                    m.insert("bevelSize".into(), json!(g.bevel_size()));
                    if let Some(splay) = g.splay {
                        m.insert("reflectionDistance".into(), json!(splay));
                    }
                }
            }
            "noise" => {
                m.insert("type".into(), json!("NOISE"));
                if let Some(n) = &e.noise {
                    m.insert(
                        "noiseSize".into(),
                        json!({ "x": n.noise_size[0], "y": n.noise_size[1] }),
                    );
                    m.insert("density".into(), json!(n.density));
                    m.insert("opacity".into(), json!(e.opacity));
                    let nt = match n.mode.as_str() {
                        "duotone" => "DUOTONE",
                        "multitone" => "MULTITONE",
                        _ => "MONOTONE",
                    };
                    m.insert("noiseType".into(), json!(nt));
                    if let Some(seed) = n.seed {
                        m.insert("seed".into(), json!(seed));
                    }
                    if let Some(sec) = &n.secondary_color {
                        m.insert(
                            "secondaryColor".into(),
                            color_json(parse_color_rgba(self.doc, sec)?),
                        );
                    }
                }
            }
            "texture" => {
                m.insert("type".into(), json!("GRAIN"));
                if let Some(t) = &e.texture {
                    m.insert(
                        "noiseSize".into(),
                        json!({ "x": t.noise_size[0], "y": t.noise_size[1] }),
                    );
                    m.insert("radius".into(), json!(e.radius.max(0.)));
                    m.insert("clipToShape".into(), json!(t.clip_to_shape));
                }
            }
            _ => {
                return Err(Error::Unsupported(format!(
                    "FIG export cannot preserve {} effect",
                    e.kind
                )));
            }
        }
        Ok(Value::Object(m))
    }

    /// Number variables consumed only by opacity are stored as FIG percent
    /// values. Aliases transitively share the same unit contract.
    fn opacity_percent_variables(&self) -> BTreeSet<String> {
        let mut fields: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        {
            let mut record = |field: &str, variable: &str| {
                fields
                    .entry(variable.to_string())
                    .or_default()
                    .insert(field.to_string());
            };
            for node in self.doc.nodes.values() {
                for (field, variable) in &node.bindings {
                    record(field, variable);
                }
                if let Some(instance) = &node.instance {
                    for override_fields in instance.overrides.values() {
                        if let Some(bindings) =
                            override_fields.get("bindings").and_then(Value::as_object)
                        {
                            for (field, variable) in bindings {
                                if let Some(variable) = variable.as_str() {
                                    record(field, variable);
                                }
                            }
                        }
                    }
                }
            }
        }
        let mut opacity: BTreeSet<String> = fields
            .iter()
            .filter(|(_, used)| {
                !used.is_empty()
                    && used
                        .iter()
                        .all(|field| field == "opacity" || field.ends_with(".opacity"))
            })
            .map(|(id, _)| id.clone())
            .collect();
        if let Some(ds) = &self.doc.design_system {
            for (id, variable) in &ds.variables {
                if !opacity.contains(id) {
                    continue;
                }
                for value in variable.values.values() {
                    if let Some(alias) = value.get("alias").and_then(Value::as_str)
                        && ds
                            .variables
                            .get(alias)
                            .is_some_and(|target| target.kind == "number")
                    {
                        opacity.insert(alias.to_string());
                    }
                }
            }
        }
        opacity
    }

    fn build_variable_changes(
        &self,
        out: &mut Vec<Value>,
        carrier: (u32, u32),
        next_child: &mut usize,
    ) -> Result<(), Error> {
        let Some(ds) = &self.doc.design_system else {
            return Ok(());
        };
        export_checkpoint()?;
        let opacity_percent = self.opacity_percent_variables();
        let mut version_seq = 0usize;
        for (col_id, col) in &ds.collections {
            export_checkpoint()?;
            let Some(&col_gid) = self.var_col_guids.get(col_id) else {
                continue;
            };
            let pos = figma_sort_position(*next_child);
            *next_child += 1;
            let ver = format!("1:{version_seq}");
            version_seq += 1;
            // FIG has no separate default-mode field: the first mode is the
            // collection default. Reorder so a non-Light default survives.
            let mut ordered_modes: Vec<&String> = col.modes.iter().collect();
            if let Some(index) = ordered_modes
                .iter()
                .position(|mode| **mode == col.default_mode)
            {
                let default = ordered_modes.remove(index);
                ordered_modes.insert(0, default);
            }
            let modes: Vec<Value> = ordered_modes
                .iter()
                .enumerate()
                .filter_map(|(mi, mode)| {
                    let &m_gid = self
                        .var_mode_guids
                        .get(&(col_id.clone(), (*mode).clone()))?;
                    Some(json!({
                        "id": guid_json(m_gid),
                        "name": mode,
                        "sortPosition": figma_sort_position(mi),
                    }))
                })
                .collect();
            out.push(json!({
                "guid": guid_json(col_gid),
                "phase": "CREATED",
                "parentIndex": { "guid": guid_json(carrier), "position": pos },
                "type": "VARIABLE_SET",
                "name": col.name,
                "isPublishable": true,
                "version": ver,
                "userFacingVersion": ver,
                "variableSetModes": modes,
                "isCollectionExtendable": true,
            }));
        }
        for (var_id, var) in &ds.variables {
            export_checkpoint()?;
            let Some(&v_gid) = self.var_guids.get(var_id) else {
                continue;
            };
            let Some(&col_gid) = self.var_col_guids.get(&var.collection) else {
                continue;
            };
            let Some(col) = ds.collections.get(&var.collection) else {
                continue;
            };
            let resolved_type = match var.kind.as_str() {
                "color" => "COLOR",
                "boolean" => "BOOLEAN",
                "string" | "easing" => "STRING",
                _ => "FLOAT",
            };
            let mut entries = Vec::new();
            for mode in &col.modes {
                let Some(&m_gid) = self
                    .var_mode_guids
                    .get(&(var.collection.clone(), mode.clone()))
                else {
                    continue;
                };
                let val = var
                    .values
                    .get(mode)
                    .or_else(|| var.values.get(&col.default_mode));
                let Some(val) = val else {
                    continue;
                };
                let vdata = if let Some(alias_id) = val
                    .as_object()
                    .and_then(|o| o.get("alias"))
                    .and_then(Value::as_str)
                    .and_then(|target| self.var_guids.get(target))
                {
                    json!({
                        "dataType": "ALIAS",
                        "resolvedDataType": resolved_type,
                        "value": { "alias": { "guid": guid_json(*alias_id) } },
                    })
                } else {
                    match resolved_type {
                        "COLOR" => {
                            let Some(text) = val.as_str() else {
                                return Err(Error::Unsupported(format!(
                                    "FIG export cannot preserve color variable `{}`",
                                    var.name
                                )));
                            };
                            json!({
                                "dataType": "COLOR",
                                "resolvedDataType": "COLOR",
                                "value": { "colorValue": color_json(parse_color_rgba(self.doc, text)?) },
                            })
                        }
                        "BOOLEAN" => json!({
                            "dataType": "BOOLEAN",
                            "resolvedDataType": "BOOLEAN",
                            "value": { "boolValue": val.as_bool().unwrap_or(false) },
                        }),
                        "STRING" => json!({
                            "dataType": "STRING",
                            "resolvedDataType": "STRING",
                            "value": { "textValue": val.as_str().unwrap_or("") },
                        }),
                        _ => {
                            let value = val.as_f64().unwrap_or(0.);
                            let value = if opacity_percent.contains(var_id) {
                                value * 100.
                            } else {
                                value
                            };
                            json!({
                                "dataType": "FLOAT",
                                "resolvedDataType": "FLOAT",
                                "value": { "floatValue": value },
                            })
                        }
                    }
                };
                entries.push(json!({
                    "modeID": guid_json(m_gid),
                    "variableData": vdata,
                }));
            }
            let pos = figma_sort_position(*next_child);
            *next_child += 1;
            let ver = format!("1:{version_seq}");
            version_seq += 1;
            let mut node = json!({
                "guid": guid_json(v_gid),
                "phase": "CREATED",
                "parentIndex": { "guid": guid_json(carrier), "position": pos },
                "type": "VARIABLE",
                "name": var.name,
                "isPublishable": true,
                "version": ver,
                "userFacingVersion": ver,
                "sortPosition": pos,
                "variableSetID": { "guid": guid_json(col_gid) },
                "variableResolvedType": resolved_type,
                "variableDataValues": { "entries": entries },
            });
            let fields = node.as_object_mut().expect("variable node");
            if !var.description.is_empty() {
                fields.insert("description".into(), json!(var.description));
            }
            if let Some(scopes) = &var.scopes {
                let mapped: Result<Vec<&str>, Error> =
                    scopes.iter().map(|scope| figma_scope_name(scope)).collect();
                fields.insert("variableScopes".into(), json!(mapped?));
            }
            if !var.code_syntax.is_empty() {
                let mut syntax_entries = Vec::new();
                if !var.code_syntax.web.is_empty() {
                    syntax_entries.push(json!({ "platform": "WEB", "value": var.code_syntax.web }));
                }
                if !var.code_syntax.android.is_empty() {
                    syntax_entries
                        .push(json!({ "platform": "ANDROID", "value": var.code_syntax.android }));
                }
                if !var.code_syntax.ios.is_empty() {
                    syntax_entries.push(json!({ "platform": "iOS", "value": var.code_syntax.ios }));
                }
                fields.insert("codeSyntax".into(), json!({ "entries": syntax_entries }));
            }
            out.push(node);
        }
        Ok(())
    }

    fn prepare_styles(&mut self) -> Result<(), Error> {
        // Copy the document reference out of `self` so the style map can be
        // walked in place while the exporter stays mutably borrowed.
        let doc = self.doc;
        let Some(system) = doc.design_system.as_ref() else {
            return Ok(());
        };
        for (id, style) in &system.styles {
            export_checkpoint()?;
            self.plan_style(id, style)?;
        }
        Ok(())
    }

    fn plan_style(
        &mut self,
        id: &str,
        style: &crate::design_system::SharedStyle,
    ) -> Result<(), Error> {
        if style.sketch_corners.is_some() {
            return Err(Error::Unsupported(format!(
                "FIG export cannot preserve Sketch corner settings on shared style `{}`",
                style.name
            )));
        }
        if style.name.trim().is_empty()
            || style.name.len() > 512
            || style.name.chars().any(char::is_control)
        {
            return Err(Error::Unsupported(format!(
                "FIG export cannot preserve shared style id `{id}`"
            )));
        }
        let mut parts = StyleParts::default();
        match style.kind.as_str() {
            "paint" => {
                let fills: Vec<Paint> =
                    serde_json::from_value(style.value.clone()).map_err(|_| {
                        Error::Unsupported(format!(
                            "FIG export cannot preserve paint style `{}`",
                            style.name
                        ))
                    })?;
                if !fills.is_empty() || (style.strokes.is_empty() && style.effects.is_empty()) {
                    parts.fill = Some(self.alloc_guid(1));
                }
                if !style.strokes.is_empty() {
                    parts.stroke = Some(self.alloc_guid(1));
                }
                if !style.effects.is_empty() {
                    parts.effect = Some(self.alloc_guid(1));
                }
            }
            "effect" => {
                if style.value.as_array().is_none() && style.effects.is_empty() {
                    return Err(Error::Unsupported(format!(
                        "FIG export cannot preserve effect style `{}`",
                        style.name
                    )));
                }
                if style.value.as_array().is_some() {
                    let _: Vec<crate::scene::Effect> = serde_json::from_value(style.value.clone())
                        .map_err(|_| {
                            Error::Unsupported(format!(
                                "FIG export cannot preserve effect style `{}`",
                                style.name
                            ))
                        })?;
                }
                parts.effect = Some(self.alloc_guid(1));
            }
            "text" => {
                let text: crate::font::TextStyle = serde_json::from_value(style.value.clone())
                    .map_err(|_| {
                        Error::Unsupported(format!(
                            "FIG export cannot preserve text style `{}`",
                            style.name
                        ))
                    })?;
                if let Some(reason) = unrepresentable_text_style(&text) {
                    return Err(Error::Unsupported(format!(
                        "FIG export cannot preserve {reason} on text style `{}`",
                        style.name
                    )));
                }
                parts.text = Some(self.alloc_guid(1));
            }
            other => {
                return Err(Error::Unsupported(format!(
                    "FIG export cannot preserve shared style kind {other}"
                )));
            }
        }
        self.style_parts.insert(id.to_string(), parts);
        Ok(())
    }

    fn build_style_changes(
        &mut self,
        out: &mut Vec<Value>,
        carrier: (u32, u32),
        next_child: &mut usize,
    ) -> Result<(), Error> {
        // Copy the document reference out of `self` so the style map can be
        // walked in place while the exporter stays mutably borrowed.
        let doc = self.doc;
        let Some(system) = doc.design_system.as_ref() else {
            return Ok(());
        };
        let mut style_sort = 0usize;
        let mut rect_blob_idx: Option<usize> = None;
        let mut ensure_rect_blob = |blobs: &mut Vec<Vec<u8>>| -> usize {
            if let Some(idx) = rect_blob_idx {
                return idx;
            }
            let rect_path = Path {
                commands: vec![
                    Command::Move(Point::new(0., 0.)),
                    Command::Line(Point::new(100., 0.)),
                    Command::Line(Point::new(100., 100.)),
                    Command::Line(Point::new(0., 100.)),
                    Command::Close,
                ],
                ..Path::default()
            };
            let idx = blobs.len();
            blobs.push(encode_commands_blob(&rect_path));
            rect_blob_idx = Some(idx);
            idx
        };
        for (id, style) in &system.styles {
            export_checkpoint()?;
            let parts = self.style_parts.get(id).cloned().unwrap_or_default();
            if let Some(gid) = parts.fill {
                let fills: Vec<Paint> =
                    serde_json::from_value(style.value.clone()).map_err(|_| {
                        Error::Unsupported(format!(
                            "FIG export cannot preserve paint style `{}`",
                            style.name
                        ))
                    })?;
                let mut node = self.style_shell(
                    gid,
                    carrier,
                    next_child,
                    &mut style_sort,
                    "ROUNDED_RECTANGLE",
                    &style.name,
                    "FILL",
                );
                let mut paints = Vec::new();
                for (i, fill) in fills.iter().enumerate() {
                    let bound = style
                        .bindings
                        .get(&format!("fills.{i}.color"))
                        .map(String::as_str);
                    let mut encoded = self.encode_paint(fill, bound)?;
                    if let Some(obj) = encoded.as_object_mut() {
                        if let Some(op_var) = style.bindings.get(&format!("fills.{i}.opacity"))
                            && let Some(&vgid) = self.var_guids.get(op_var)
                        {
                            obj.insert(
                                "opacityVar".into(),
                                json!({
                                    "dataType": "ALIAS",
                                    "resolvedDataType": "FLOAT",
                                    "value": { "alias": { "guid": guid_json(vgid) } }
                                }),
                            );
                        }
                        if !fill.stops.is_empty() {
                            let has_stop_var = (0..fill.stops.len()).any(|j| {
                                style
                                    .bindings
                                    .contains_key(&format!("fills.{i}.stops.{j}.color"))
                            });
                            if has_stop_var {
                                let mut stops_var = Vec::with_capacity(fill.stops.len());
                                for (j, stop) in fill.stops.iter().enumerate() {
                                    let mut entry = json!({
                                        "position": stop.offset.clamp(0., 1.),
                                        "color": color_json(parse_color_rgba(self.doc, &stop.color)?),
                                    });
                                    if let Some(sv) =
                                        style.bindings.get(&format!("fills.{i}.stops.{j}.color"))
                                        && let Some(&vgid) = self.var_guids.get(sv)
                                    {
                                        entry.as_object_mut().unwrap().insert(
                                            "colorVar".into(),
                                            json!({
                                                "dataType": "ALIAS",
                                                "resolvedDataType": "COLOR",
                                                "value": { "alias": { "guid": guid_json(vgid) } }
                                            }),
                                        );
                                    }
                                    stops_var.push(entry);
                                }
                                obj.insert("stopsVar".into(), Value::Array(stops_var));
                            }
                        }
                    }
                    paints.push(encoded);
                }
                node.insert("fillPaints".into(), Value::Array(paints));
                let blob_idx = ensure_rect_blob(&mut self.blobs);
                node.insert(
                    "fillGeometry".into(),
                    json!([{ "windingRule": "NONZERO", "commandsBlob": blob_idx, "styleID": 0 }]),
                );
                out.push(Value::Object(node));
            }
            if let Some(gid) = parts.stroke {
                let mut node = self.style_shell(
                    gid,
                    carrier,
                    next_child,
                    &mut style_sort,
                    "ROUNDED_RECTANGLE",
                    &style.name,
                    "STROKE",
                );
                self.write_style_strokes(&style.strokes, &style.name, &mut node)?;
                if let Some(paints) = node.get_mut("strokePaints").and_then(Value::as_array_mut) {
                    for (i, encoded) in paints.iter_mut().enumerate() {
                        if let Some(obj) = encoded.as_object_mut() {
                            if let Some(cv) =
                                style.bindings.get(&format!("strokes.{i}.paint.color"))
                                && let Some(&vgid) = self.var_guids.get(cv)
                            {
                                obj.insert(
                                    "colorVar".into(),
                                    json!({
                                        "dataType": "ALIAS",
                                        "resolvedDataType": "COLOR",
                                        "value": { "alias": { "guid": guid_json(vgid) } }
                                    }),
                                );
                            }
                            if let Some(ov) =
                                style.bindings.get(&format!("strokes.{i}.paint.opacity"))
                                && let Some(&vgid) = self.var_guids.get(ov)
                            {
                                obj.insert(
                                    "opacityVar".into(),
                                    json!({
                                        "dataType": "ALIAS",
                                        "resolvedDataType": "FLOAT",
                                        "value": { "alias": { "guid": guid_json(vgid) } }
                                    }),
                                );
                            }
                        }
                    }
                }
                out.push(Value::Object(node));
            }
            if let Some(gid) = parts.effect {
                let effects: Vec<crate::scene::Effect> =
                    if style.kind == "effect" && style.value.as_array().is_some() {
                        serde_json::from_value(style.value.clone()).map_err(|_| {
                            Error::Unsupported(format!(
                                "FIG export cannot preserve effect style `{}`",
                                style.name
                            ))
                        })?
                    } else {
                        style.effects.clone()
                    };
                let mut node = self.style_shell(
                    gid,
                    carrier,
                    next_child,
                    &mut style_sort,
                    "ROUNDED_RECTANGLE",
                    &style.name,
                    "EFFECT",
                );
                let mut encoded = Vec::with_capacity(effects.len());
                for (i, effect) in effects.iter().enumerate() {
                    let mut eff_val = self.encode_effect(effect, None)?;
                    if let Some(obj) = eff_val.as_object_mut() {
                        if let Some(cv) = style.bindings.get(&format!("effects.{i}.color"))
                            && let Some(&vgid) = self.var_guids.get(cv)
                        {
                            obj.insert(
                                "colorVar".into(),
                                json!({
                                    "dataType": "ALIAS",
                                    "resolvedDataType": "COLOR",
                                    "value": { "alias": { "guid": guid_json(vgid) } }
                                }),
                            );
                        }
                        for (field, fig_key) in [
                            ("radius", "radiusVar"),
                            ("spread", "spreadVar"),
                            ("x", "xVar"),
                            ("y", "yVar"),
                        ] {
                            if let Some(v) = style.bindings.get(&format!("effects.{i}.{field}"))
                                && let Some(&vgid) = self.var_guids.get(v)
                            {
                                obj.insert(
                                    fig_key.into(),
                                    json!({
                                        "dataType": "ALIAS",
                                        "resolvedDataType": "FLOAT",
                                        "value": { "alias": { "guid": guid_json(vgid) } }
                                    }),
                                );
                            }
                        }
                    }
                    encoded.push(eff_val);
                }
                node.insert("effects".into(), Value::Array(encoded));
                let blob_idx = ensure_rect_blob(&mut self.blobs);
                node.insert(
                    "fillGeometry".into(),
                    json!([{ "windingRule": "NONZERO", "commandsBlob": blob_idx, "styleID": 0 }]),
                );
                out.push(Value::Object(node));
            }
            if let Some(gid) = parts.text {
                let text: crate::font::TextStyle = serde_json::from_value(style.value.clone())
                    .map_err(|_| {
                        Error::Unsupported(format!(
                            "FIG export cannot preserve text style `{}`",
                            style.name
                        ))
                    })?;
                let mut node = self.style_shell(
                    gid,
                    carrier,
                    next_child,
                    &mut style_sort,
                    "TEXT",
                    &style.name,
                    "TEXT",
                );
                node.insert("strokeWeight".into(), json!(0.0));
                self.write_text_style(&text, &mut node)?;
                if let Some(size) = style
                    .value
                    .get("fontSize")
                    .and_then(Value::as_f64)
                    .filter(|size| size.is_finite() && *size > 0. && *size <= 1e7)
                {
                    node.insert("fontSize".into(), json!(size));
                }
                if !style.bindings.is_empty() {
                    self.encode_binding_map(&style.bindings, &mut node);
                }
                out.push(Value::Object(node));
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn style_shell(
        &mut self,
        gid: (u32, u32),
        carrier: (u32, u32),
        next_child: &mut usize,
        style_sort: &mut usize,
        node_type: &str,
        name: &str,
        style_type: &str,
    ) -> Map<String, Value> {
        let pos = figma_sort_position(*next_child);
        *next_child += 1;
        let sort_pos = figma_sort_position(*style_sort);
        *style_sort += 1;
        let ver = format!("1:{}", *style_sort);
        let mut node = Map::new();
        node.insert("guid".into(), guid_json(gid));
        node.insert("phase".into(), json!("CREATED"));
        node.insert(
            "parentIndex".into(),
            json!({ "guid": guid_json(carrier), "position": pos }),
        );
        node.insert("type".into(), json!(node_type));
        node.insert("name".into(), json!(name));
        node.insert("visible".into(), json!(false));
        node.insert("locked".into(), json!(true));
        node.insert("opacity".into(), json!(1.0));
        node.insert("size".into(), json!({ "x": 100.0, "y": 100.0 }));
        node.insert("transform".into(), matrix_json(Transform::default()));
        node.insert("strokeWeight".into(), json!(1.0));
        node.insert("strokeAlign".into(), json!("INSIDE"));
        node.insert("strokeJoin".into(), json!("MITER"));
        node.insert("version".into(), json!(ver.clone()));
        node.insert("userFacingVersion".into(), json!(ver));
        node.insert("sortPosition".into(), json!(sort_pos));
        node.insert("isPublishable".into(), json!(true));
        node.insert("styleType".into(), json!(style_type));
        node
    }

    fn write_style_strokes(
        &mut self,
        strokes: &[crate::scene::Stroke],
        name: &str,
        node: &mut Map<String, Value>,
    ) -> Result<(), Error> {
        if strokes.is_empty() {
            return Err(Error::Unsupported(format!(
                "FIG export cannot preserve stroke style `{name}`"
            )));
        }
        let first = &strokes[0];
        if strokes.iter().any(|stroke| {
            !stroke.dash_offset.is_finite()
                || stroke.dash_offset.abs() > 1e7
                || stroke.center_dashes
                || stroke.side_weights.is_some()
                || !stroke.width_profile.is_empty()
                || !stroke.start_marker.is_none()
                || !stroke.end_marker.is_none()
        }) {
            return Err(Error::Unsupported(format!(
                "FIG export cannot preserve stroke geometry on shared style `{name}`"
            )));
        }
        let needs_stroke_data = strokes.len() > 1
            && strokes.iter().any(|stroke| {
                stroke.width != first.width
                    || stroke.align != first.align
                    || stroke.cap != first.cap
                    || stroke.join != first.join
                    || stroke.miter_limit != first.miter_limit
                    || stroke.dash != first.dash
                    || stroke.dash_offset != first.dash_offset
            });
        let mut paints = Vec::new();
        for stroke in strokes {
            let mut paint = stroke.paint.clone();
            paint.visible = stroke.visible && paint.visible;
            paints.push(self.encode_paint(&paint, None)?);
        }
        if needs_stroke_data {
            node.insert(
                "strokeData".into(),
                encode_stroke_data_entries(strokes, &paints, false),
            );
        } else if first.dash_offset != 0. {
            node.insert("dashOffset".into(), json!(first.dash_offset));
        }
        node.insert("strokePaints".into(), Value::Array(paints));
        node.insert("strokeWeight".into(), json!(first.width.max(0.)));
        node.insert("strokeAlign".into(), json!(stroke_align_enum(&first.align)));
        node.insert(
            "strokeCap".into(),
            json!(stroke_cap_enum(&first.cap, first.end_marker)),
        );
        node.insert("strokeJoin".into(), json!(stroke_join_enum(&first.join)));
        node.insert("miterLimit".into(), json!(first.miter_limit));
        if !first.dash.trim().is_empty() {
            let dash_vals = parse_dash_vals(&first.dash);
            if !dash_vals.is_empty() {
                node.insert("dashPattern".into(), json!(dash_vals));
            }
        }
        Ok(())
    }

    fn write_text_style(
        &mut self,
        style: &crate::font::TextStyle,
        node: &mut Map<String, Value>,
    ) -> Result<(), Error> {
        let face = self.selected_face(&style.font_id, None, None, style.weight, style.italic);
        node.insert("fontName".into(), json!(face));
        node.insert("fontSize".into(), json!(16.0));
        let mut td = Map::new();
        td.insert("characters".into(), json!(""));
        if matches!(style.direction.as_str(), "rtl" | "ltr") {
            let mut line = Map::new();
            line.insert("lineType".into(), json!("PLAIN"));
            line.insert("indentationLevel".into(), json!(0));
            write_line_direction(&style.direction, &mut line);
            td.insert("lines".into(), Value::Array(vec![Value::Object(line)]));
        }
        node.insert("textData".into(), Value::Object(td));
        write_text_alignment(style, node);
        write_text_typography_fields(style, node);
        node.insert("lineHeight".into(), fig_line_height(style));
        node.insert(
            "letterSpacing".into(),
            json!({ "units": "PIXELS", "value": style.letter_spacing }),
        );
        if style.paragraph_spacing > 0. {
            node.insert("paragraphSpacing".into(), json!(style.paragraph_spacing));
        }
        if style.paragraph_indent > 0. {
            node.insert("paragraphIndent".into(), json!(style.paragraph_indent));
        }
        if style.text_case != crate::font::TextCase::Original {
            let case = match style.text_case {
                crate::font::TextCase::Upper => "UPPER",
                crate::font::TextCase::Lower => "LOWER",
                crate::font::TextCase::Title => "TITLE",
                crate::font::TextCase::SmallCaps => "SMALL_CAPS",
                crate::font::TextCase::SmallCapsForced => "SMALL_CAPS_FORCED",
                crate::font::TextCase::Original => "ORIGINAL",
            };
            node.insert("textCase".into(), json!(case));
        }
        if let Some(wrap) = fig_wrap_style(&style.wrap_style) {
            node.insert("textWrapStyle".into(), json!(wrap));
        }
        if style.truncation == "ending" {
            node.insert("textTruncation".into(), json!("ENDING"));
            if let Some(max_lines) = style.max_lines {
                node.insert("maxLines".into(), json!(max_lines as i64));
            }
        }
        if let Some(spacing) = style.list_spacing {
            node.insert("listSpacing".into(), json!(spacing));
        }
        encode_open_type(&style.features, node);
        let has_weight = style
            .variations
            .iter()
            .any(|axis| axis.tag.eq_ignore_ascii_case("wght"));
        let weight = (!has_weight
            && (style.weight - 400.).abs() > 0.01
            && (style.weight - 700.).abs() > 0.01)
            .then_some((0usize, style.weight));
        if !style.variations.is_empty() || weight.is_some() {
            node.insert(
                "fontVariations".into(),
                font_variations(&style.variations, weight)?,
            );
        }
        Ok(())
    }

    fn write_style_links(&self, n: &Node, node: &mut Map<String, Value>) -> Result<(), Error> {
        if n.style_refs.is_empty() {
            return Ok(());
        }
        for (field, id) in &n.style_refs {
            let Some(parts) = self.style_parts.get(id) else {
                return Err(Error::Unsupported(format!(
                    "FIG export cannot preserve missing shared style `{id}`"
                )));
            };
            match field.as_str() {
                "fills" => {
                    if let Some(gid) = parts.fill {
                        node.insert("inheritFillStyleID".into(), guid_json(gid));
                        node.insert("styleIdForFill".into(), json!({ "guid": guid_json(gid) }));
                    } else if parts.stroke.is_none() && parts.effect.is_none() {
                        return Err(Error::Unsupported(format!(
                            "FIG export cannot preserve fill style `{id}`"
                        )));
                    }
                    if let Some(gid) = parts.stroke {
                        node.insert("inheritFillStyleIDForStroke".into(), guid_json(gid));
                        node.insert("inheritStrokeStyleID".into(), guid_json(gid));
                        node.insert(
                            "styleIdForStrokeFill".into(),
                            json!({ "guid": guid_json(gid) }),
                        );
                    }
                    if !n.style_refs.contains_key("effects")
                        && let Some(gid) = parts.effect
                    {
                        node.insert("inheritEffectStyleID".into(), guid_json(gid));
                        node.insert("styleIdForEffect".into(), json!({ "guid": guid_json(gid) }));
                    }
                }
                "strokes" => {
                    // A Figma paint style can be applied to fills or strokes.
                    // A fill-only paint style linked to `styleRefs.strokes`
                    // must reuse its paint style GUID instead of failing.
                    let Some(gid) = parts.stroke.or(parts.fill) else {
                        return Err(Error::Unsupported(format!(
                            "FIG export cannot preserve stroke style `{id}`"
                        )));
                    };
                    node.insert("inheritFillStyleIDForStroke".into(), guid_json(gid));
                    node.insert("inheritStrokeStyleID".into(), guid_json(gid));
                    node.insert(
                        "styleIdForStrokeFill".into(),
                        json!({ "guid": guid_json(gid) }),
                    );
                }
                "effects" => {
                    let Some(gid) = parts.effect else {
                        return Err(Error::Unsupported(format!(
                            "FIG export cannot preserve effect style `{id}`"
                        )));
                    };
                    node.insert("inheritEffectStyleID".into(), guid_json(gid));
                    node.insert("styleIdForEffect".into(), json!({ "guid": guid_json(gid) }));
                }
                "textStyle" => {
                    let Some(gid) = parts.text else {
                        return Err(Error::Unsupported(format!(
                            "FIG export cannot preserve text style `{id}`"
                        )));
                    };
                    node.insert("inheritTextStyleID".into(), guid_json(gid));
                    node.insert("styleIdForText".into(), json!({ "guid": guid_json(gid) }));
                }
                other => {
                    return Err(Error::Unsupported(format!(
                        "FIG export cannot preserve style reference {other}"
                    )));
                }
            }
        }
        Ok(())
    }

    fn encode_fill_fields(&mut self, n: &Node, m: &mut Map<String, Value>) -> Result<(), Error> {
        let mut fill_paints = Vec::new();
        for (fi, fill) in n.fills.iter().enumerate() {
            let bound_key = format!("fills.{fi}.color");
            let bound = n
                .bindings
                .get(&bound_key)
                .or_else(|| (fi == 0).then(|| n.bindings.get("fill")).flatten())
                .map(String::as_str);
            fill_paints.push(self.encode_paint(fill, bound)?);
        }
        m.insert("fillPaints".into(), Value::Array(fill_paints));
        self.write_style_links(n, m)
    }

    fn encode_stroke_fields(
        &mut self,
        n: &Node,
        label: &str,
        has_endpoint_styles: bool,
        m: &mut Map<String, Value>,
    ) -> Result<(), Error> {
        if !n.strokes.is_empty() {
            let mut stroke_paints = Vec::new();
            for (si, st) in n.strokes.iter().enumerate() {
                // Bindings are authored at `strokes.N.paint.color`; older
                // imports may still use `strokes.N.color`.
                let bound_key = format!("strokes.{si}.paint.color");
                let legacy_key = format!("strokes.{si}.color");
                let bound = n
                    .bindings
                    .get(&bound_key)
                    .or_else(|| n.bindings.get(&legacy_key))
                    .or_else(|| (si == 0).then(|| n.bindings.get("stroke")).flatten())
                    .map(String::as_str);
                let mut sp = st.paint.clone();
                sp.visible = st.visible && sp.visible;
                stroke_paints.push(self.encode_paint(&sp, bound)?);
            }
            let first = &n.strokes[0];
            let weights = crate::individual_stroke::weights_for(n, first);
            if n.strokes.iter().any(|st| {
                crate::individual_stroke::weights_for(n, st) != weights
                    || !st.dash_offset.is_finite()
                    || st.dash_offset.abs() > 1e7
                    || st.center_dashes
                    || st.width_profile != first.width_profile
                    // Endpoint vertex styles live on the node's vectorData table
                    // and cannot diverge per stroke.
                    || (has_endpoint_styles
                        && (st.start_marker != first.start_marker
                            || st.end_marker != first.end_marker))
                    // Without per-endpoint vertex styles FIG has one strokeCap
                    // field: a start marker or Square/Bar marker cannot
                    // round-trip (SQUARE means a line cap).
                    || (!has_endpoint_styles
                        && (!st.start_marker.is_none()
                            || matches!(
                                st.end_marker,
                                crate::stroke::Marker::Bar | crate::stroke::Marker::Square
                            )))
            }) {
                return Err(Error::Unsupported(format!(
                    "FIG export cannot preserve stroke geometry on layer {}",
                    label
                )));
            }
            let needs_stroke_data = n.strokes.len() > 1
                && n.strokes.iter().any(|st| {
                    st.width != first.width
                        || st.align != first.align
                        || st.cap != first.cap
                        || st.join != first.join
                        || st.miter_limit != first.miter_limit
                        || st.start_marker != first.start_marker
                        || st.end_marker != first.end_marker
                        || st.dash != first.dash
                        || st.dash_offset != first.dash_offset
                });
            if needs_stroke_data {
                m.insert(
                    "strokeData".into(),
                    encode_stroke_data_entries(&n.strokes, &stroke_paints, has_endpoint_styles),
                );
            } else if first.dash_offset != 0. {
                m.insert("dashOffset".into(), json!(first.dash_offset));
            }
            m.insert("strokePaints".into(), Value::Array(stroke_paints));
            m.insert("strokeWeight".into(), json!(first.width.max(0.)));
            m.insert("strokeAlign".into(), json!(stroke_align_enum(&first.align)));
            m.insert(
                "strokeCap".into(),
                json!(stroke_cap_enum(
                    &first.cap,
                    if has_endpoint_styles {
                        crate::stroke::Marker::None
                    } else {
                        first.end_marker
                    },
                )),
            );
            m.insert("strokeJoin".into(), json!(stroke_join_enum(&first.join)));
            m.insert("miterLimit".into(), json!(first.miter_limit));
            if !first.dash.trim().is_empty() {
                let dash_vals = parse_dash_vals(&first.dash);
                if !dash_vals.is_empty() {
                    m.insert("dashPattern".into(), json!(dash_vals));
                }
            }
            if let Some(weights) = weights {
                m.insert("borderStrokeWeightsIndependent".into(), json!(true));
                m.insert("borderTopWeight".into(), json!(weights[0]));
                m.insert("borderRightWeight".into(), json!(weights[1]));
                m.insert("borderBottomWeight".into(), json!(weights[2]));
                m.insert("borderLeftWeight".into(), json!(weights[3]));
            }
            if !first.width_profile.is_empty() {
                let pts: Vec<Value> = first
                    .width_profile
                    .iter()
                    .map(|pt| {
                        json!({
                            "position": pt.position,
                            "ascent": pt.left * 0.5,
                            "descent": pt.right * 0.5,
                            "segmentId": 0,
                        })
                    })
                    .collect();
                m.insert("variableWidthPoints".into(), Value::Array(pts));
            }
        }
        if let Some(ds) = &n.dynamic_stroke {
            m.insert(
                "dynamicStrokeSettings".into(),
                json!({
                    "frequency": ds.frequency,
                    "wiggle": ds.wiggle,
                    "smoothen": ds.smoothen,
                }),
            );
            if let Some(seed) = ds.seed {
                m.insert("strokeSeed".into(), json!(seed as u64));
            }
        }

        Ok(())
    }

    fn encode_node_tree(
        &mut self,
        node_id: &str,
        parent_guid: (u32, u32),
        pos_idx: usize,
        parent_node: Option<&Node>,
        enclosing_component: Option<&str>,
        out: &mut Vec<Value>,
    ) -> Result<(), Error> {
        export_checkpoint()?;
        let Some(n) = self.doc.nodes.get(node_id) else {
            return Ok(());
        };
        if n.instance_origin.is_some() {
            return Ok(());
        }
        let gid = self.node_guids[node_id];
        let mut m = Map::new();
        m.insert("guid".into(), guid_json(gid));
        m.insert("phase".into(), json!("CREATED"));
        m.insert(
            "parentIndex".into(),
            json!({ "guid": guid_json(parent_guid), "position": position_key(pos_idx) }),
        );
        if n.component_key.is_some() || enclosing_component.is_some() {
            m.insert("overrideKey".into(), guid_json(gid));
        }

        // A start marker is represented by endpoint vertex styles, which a
        // compact LINE record cannot carry. Promote marker-bearing lines (both
        // horizontal and diagonal) to an exact VECTOR path.
        let line_needs_vector = !self.legacy_sketch_lines
            && n.kind == "line"
            && ((n.network.as_ref().is_some_and(|net| {
                net.vertices.len() >= 2
                    && !net.edges.is_empty()
                    && net.vertices.iter().any(|vertex| vertex.y.abs() > 1e-6)
            }) || n.height > 0.01)
                || n.strokes
                    .iter()
                    .any(|stroke| !stroke.start_marker.is_none()));
        let cut_styles = crate::individual_stroke::node_corner_styles(n);
        let has_cut_corners = cut_styles.iter().any(Option::is_some);
        let cut_corner_vector = has_cut_corners
            && !n.auto_corners
            && n.kind == "rectangle"
            && n.component.is_none()
            && n.instance.is_none()
            && n.boolean_operation.is_none()
            && n.children.is_empty()
            && n.network.is_none()
            && n.vector_geometry.is_none()
            && n.stroke_weights.is_none()
            && n.strokes.iter().all(|s| s.side_weights.is_none());
        if n.auto_corners || (has_cut_corners && !cut_corner_vector) {
            return Err(Error::Unsupported(
                "FIG export cannot preserve editable cut corner styles".into(),
            ));
        }

        let fig_type = if n.component.is_some() {
            "SYMBOL"
        } else if n.instance.is_some() {
            "INSTANCE"
        } else if n.boolean_operation.is_some() || n.kind == "boolean" {
            "BOOLEAN_OPERATION"
        } else if line_needs_vector || cut_corner_vector {
            // An authored non-horizontal line keeps its real endpoints in the
            // network. A FIG LINE record always runs from the origin along +x
            // and would flatten vertical or diagonal arrows, so export the
            // exact path as a vector. Pure horizontal lines keep the compact
            // LINE record because it already round-trips their endpoints.
            // Cut-corner rectangles export their exact editable vector outline
            // plus Futureox cut-corner metadata so external Figma preserves
            // the silhouette and Futureox round-trips the editable rectangle.
            "VECTOR"
        } else {
            match n.kind.as_str() {
                "frame" => "FRAME",
                "group" => "GROUP",
                "section" => "SECTION",
                "slice" => "SLICE",
                "rectangle" => "RECTANGLE",
                "ellipse" => "ELLIPSE",
                "polygon" => "REGULAR_POLYGON",
                "star" => "STAR",
                "line" => "LINE",
                "text" => "TEXT",
                _ => "VECTOR",
            }
        };
        m.insert("type".into(), json!(fig_type));
        let mut exported_name = n.name.clone();
        if let Some(comp) = &n.component
            && parent_node.is_some_and(|p| p.component_set)
            && !comp.variants.is_empty()
        {
            exported_name = comp
                .variants
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join(", ");
        }
        m.insert("name".into(), json!(exported_name));
        m.insert(
            "visible".into(),
            json!(n.visible || fig_hidden_sketch_outline(n)),
        );
        m.insert("locked".into(), json!(n.locked));
        m.insert("opacity".into(), json!(n.opacity.clamp(0., 1.)));
        m.insert("blendMode".into(), json!(blend_enum(&n.blend)));
        m.insert(
            "size".into(),
            json!({
                "x": n.width.max(0.),
                "y": if fig_type == "LINE" { 0.0 } else { n.height.max(0.) },
            }),
        );
        m.insert("transform".into(), matrix_json(n.transform));
        if n.constrain_proportions {
            m.insert("proportionsConstrained".into(), json!(true));
        }
        if matches!(fig_type, "FRAME" | "SYMBOL" | "INSTANCE" | "SECTION") {
            m.insert("frameMaskDisabled".into(), json!(!n.clip));
        } else if fig_type == "GROUP"
            && n.clip
            && n.children.iter().any(|id| {
                self.doc
                    .nodes
                    .get(id)
                    .is_some_and(|child| child.instance_origin.is_none())
            })
        {
            // The emitted GROUP has no frame clipping carrier. Keep its
            // geometry and expose the loss only in the bounded export report.
            self.note_fidelity("group-clip-not-expressible-in-fig");
        }
        if n.component_set {
            m.insert("isStateGroup".into(), json!(true));
        }
        if let Some(status) = n.dev_status.as_deref() {
            // Preserve Figma's Ready for dev / Completed handoff flag across
            // our native .fig round trip.
            m.insert("devStatus".into(), json!(status.to_ascii_uppercase()));
        }
        if n.mask {
            m.insert("mask".into(), json!(true));
            let mt = match n.mask_type.as_deref() {
                Some("luminance") => "LUMINANCE",
                Some("outline" | "shape") => "OUTLINE",
                _ => "ALPHA",
            };
            m.insert("maskType".into(), json!(mt));
        }
        if let Some(overflow) = n.prototype_overflow {
            use crate::prototype::Overflow;
            let scroll = match overflow {
                Overflow::None => "NONE",
                Overflow::Horizontal => "HORIZONTAL",
                Overflow::Vertical => "VERTICAL",
                Overflow::Both => "BOTH",
            };
            m.insert("scrollDirection".into(), json!(scroll));
        }
        if n.sticky_scroll == Some(true) {
            m.insert("scrollBehavior".into(), json!("STICKY_SCROLLS"));
        } else if n.fixed_to_viewport == Some(true) {
            m.insert(
                "scrollBehavior".into(),
                json!("FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"),
            );
        }

        // Corner radii & smoothing
        if matches!(
            fig_type,
            "RECTANGLE" | "ROUNDED_RECTANGLE" | "FRAME" | "SYMBOL" | "INSTANCE" | "SECTION"
        ) {
            let r = n.radii;
            let uniform = (r[0] - r[1]).abs() <= 1e-6
                && (r[0] - r[2]).abs() <= 1e-6
                && (r[0] - r[3]).abs() <= 1e-6;
            if uniform {
                if r[0] > 0. {
                    m.insert("cornerRadius".into(), json!(r[0]));
                }
            } else {
                m.insert("rectangleCornerRadiiIndependent".into(), json!(true));
                m.insert("rectangleTopLeftCornerRadius".into(), json!(r[0]));
                m.insert("rectangleTopRightCornerRadius".into(), json!(r[1]));
                m.insert("rectangleBottomRightCornerRadius".into(), json!(r[2]));
                m.insert("rectangleBottomLeftCornerRadius".into(), json!(r[3]));
            }
            if n.smoothing > 0. {
                m.insert("cornerSmoothing".into(), json!(n.smoothing));
            }
        } else {
            let ellipse_arc = fig_type == "ELLIPSE" && n.arc.is_some();
            let radius = if ellipse_arc {
                n.ellipse_corner_radius()
            } else if matches!(fig_type, "STAR" | "REGULAR_POLYGON") {
                n.corner_radius
            } else {
                0.
            };
            if radius > 0. {
                m.insert("cornerRadius".into(), json!(radius));
                if n.smoothing > 0. {
                    m.insert("cornerSmoothing".into(), json!(n.smoothing));
                }
            } else if fig_type == "VECTOR" && n.smoothing > 0. {
                // A plain VECTOR owns no scalar corner radius, but a source
                // record can still carry an authored `cornerSmoothing`. The
                // importer reads it into `Node::smoothing`, so writing it back
                // keeps the editable parameter instead of silently resetting
                // it to 0 on the next FIG round trip.
                m.insert("cornerSmoothing".into(), json!(n.smoothing));
            }
        }

        // Shape parameters
        if fig_type == "ELLIPSE"
            && let Some(arc) = n.arc
        {
            m.insert(
                "arcData".into(),
                json!({
                    "startingAngle": arc.start_angle,
                    "endingAngle": arc.start_angle + arc.sweep_angle,
                    "innerRadius": arc.inner_radius,
                }),
            );
        }
        if matches!(fig_type, "STAR" | "REGULAR_POLYGON") {
            m.insert("count".into(), json!(n.points.max(3) as u64));
            if fig_type == "STAR" {
                m.insert("starInnerScale".into(), json!(n.inner_radius));
            }
        }
        if fig_type == "BOOLEAN_OPERATION" {
            let op = match n.boolean_operation.unwrap_or(BooleanOp::Union) {
                BooleanOp::Union => "UNION",
                BooleanOp::CompoundNonzero => {
                    // FIG retains the operands but cannot carry nonzero
                    // compound winding as an editable Boolean operation.
                    m.insert("futureoxCompoundNonzero".into(), json!(true));
                    self.note_fidelity("compound-nonzero-exported-as-union-in-fig");
                    "UNION"
                }
                BooleanOp::Subtract => "SUBTRACT",
                BooleanOp::Intersect => "INTERSECT",
                BooleanOp::Exclude => "XOR",
                BooleanOp::CompoundEvenodd => {
                    // The native XOR fallback cannot represent contour parity
                    // within one operand. Preserve the local operation separately.
                    m.insert("futureoxCompoundEvenodd".into(), json!(true));
                    self.note_fidelity("compound-evenodd-exported-as-xor-in-fig");
                    "XOR"
                }
            };
            m.insert("booleanOperation".into(), json!(op));
        }

        // Vector geometry / network blobs
        let mut endpoint_styles: Option<(Vec<u32>, Vec<Value>)> = None;
        if fig_type == "VECTOR" {
            // Legacy diagonal line nodes without a network still need their
            // real box diagonal instead of becoming a horizontal 0-height line.
            let synthetic_line = (n.kind == "line"
                && n.network.is_none()
                && (n.height > 0.01
                    || n.strokes
                        .iter()
                        .any(|stroke| !stroke.start_marker.is_none())))
            .then(|| Network {
                filled_faces: None,
                curve_modes: None,
                vertices: vec![
                    Vertex {
                        id: "v0".into(),
                        x: 0.,
                        y: 0.,
                    },
                    Vertex {
                        id: "v1".into(),
                        x: n.width.max(0.),
                        y: n.height.max(0.),
                    },
                ],
                edges: vec![Edge {
                    id: "e0".into(),
                    from: "v0".into(),
                    to: "v1".into(),
                    c1: None,
                    c2: None,
                }],
                fill_rule: "evenodd".into(),
            });
            if cut_corner_vector {
                let path = crate::individual_stroke::cut_corner_path(
                    n.width,
                    n.height,
                    n.radii,
                    cut_styles,
                    n.smoothing,
                );
                let net = path_to_stroke_network(&path);
                let net_blob_id = self.push_blob(encode_network_blob(&net, None)?);
                m.insert(
                    "vectorData".into(),
                    json!({
                        "vectorNetworkBlob": net_blob_id,
                        "normalizedSize": {
                            "x": n.width.max(0.01),
                            "y": n.height.max(0.01),
                        },
                    }),
                );
                if !path.commands.is_empty() {
                    let cmd_blob_id = self.push_blob(encode_commands_blob(&path));
                    m.insert(
                        "fillGeometry".into(),
                        json!([{ "windingRule": "NONZERO", "commandsBlob": cmd_blob_id, "styleID": 0 }]),
                    );
                }
                let mut cut = Map::new();
                cut.insert("sourceKind".into(), json!("RECTANGLE"));
                cut.insert("radii".into(), json!(n.radii));
                if n.smoothing > 0. {
                    cut.insert("smoothing".into(), json!(n.smoothing));
                }
                if let Some(per_corner) = n.corner_styles.as_deref() {
                    cut.insert(
                        "cornerStyles".into(),
                        Value::Array(
                            per_corner
                                .iter()
                                .map(|style| json!(cut_corner_style_enum(*style)))
                                .collect(),
                        ),
                    );
                } else if let Some(uniform) = n.corner_style {
                    cut.insert(
                        "uniformStyle".into(),
                        json!(cut_corner_style_enum(Some(uniform))),
                    );
                }
                m.insert("futureoxCutCorners".into(), Value::Object(cut));
            } else if let Some(net) = n.network.as_deref().or(synthetic_line.as_ref()) {
                if let Some(first) = n.strokes.first()
                    && (!first.start_marker.is_none()
                        || matches!(
                            first.end_marker,
                            crate::stroke::Marker::Bar | crate::stroke::Marker::Square
                        ))
                {
                    endpoint_styles = endpoint_cap_styles(net, first)?;
                }
                let vertex_styles = merged_vertex_styles(
                    endpoint_styles.as_ref().cloned(),
                    curve_mirroring_styles(net),
                );
                let blob_id = self.push_blob(encode_network_blob(
                    net,
                    vertex_styles.as_ref().map(|(styles, _)| styles.as_slice()),
                )?);
                let mut vector_data = json!({
                    "vectorNetworkBlob": blob_id,
                    "normalizedSize": {
                        "x": n.width.max(0.01),
                        "y": n.height.max(0.01),
                    },
                });
                if let Some((_, table)) = &vertex_styles {
                    vector_data["styleOverrideTable"] = Value::Array(table.clone());
                }
                m.insert("vectorData".into(), vector_data);
            } else if let Some(vg) = &n.vector_geometry {
                let (fill_path, stroke_path) = vg.paths().map_err(Error::Malformed)?;
                let editable = (fig_type == "VECTOR"
                    && n.strokes.iter().all(|s| s.start_marker.is_none() && s.end_marker.is_none()))
                    .then(|| fig_editable_corner_network(vg))
                    .flatten();
                let (net_blob_id, style_table) = if let Some((net, styles, table)) = editable {
                    (self.push_blob(encode_network_blob(net, Some(&styles))?), Some(table))
                } else {
                    let net = path_to_stroke_network(&stroke_path);
                    (self.push_blob(encode_network_blob(&net, None)?), None)
                };
                let mut vector_data = json!({
                    "vectorNetworkBlob": net_blob_id,
                    "normalizedSize": {
                        "x": n.width.max(0.01),
                        "y": n.height.max(0.01),
                    },
                });
                if let Some(table) = style_table {
                    vector_data["styleOverrideTable"] = Value::Array(table);
                }
                m.insert("vectorData".into(), vector_data);
                if !fill_path.commands.is_empty() {
                    let cmd_blob_id = self.push_blob(encode_commands_blob(&fill_path));
                    let rule = if vg.fill_rule == "evenodd" {
                        "ODD"
                    } else {
                        "NONZERO"
                    };
                    m.insert(
                        "fillGeometry".into(),
                        json!([{ "windingRule": rule, "commandsBlob": cmd_blob_id, "styleID": 0 }]),
                    );
                }
            }
        }

        // Effects
        if !n.effects.is_empty() {
            let effects: Vec<Value> = n
                .effects
                .iter()
                .map(|e| self.encode_effect(e, Some([n.width, n.height])))
                .collect::<Result<_, _>>()?;
            if !effects.is_empty() {
                m.insert("effects".into(), Value::Array(effects));
            }
        }

        // Layout Grids
        let mut all_grids = Vec::new();
        if let Some(lg) = &n.layout_grid {
            all_grids.push((**lg).clone());
        }
        all_grids.extend(n.layout_grids.iter().cloned());
        if !all_grids.is_empty() {
            let encoded_grids: Vec<Value> = all_grids
                .iter()
                .map(|g| {
                    let rgba = parse_color_rgba(self.doc, &g.color)?;
                    let align = match g.alignment.as_deref() {
                        Some("start") => "MIN",
                        Some("center") => "CENTER",
                        Some("end") => "MAX",
                        _ => "STRETCH",
                    };
                    Ok(json!({
                        "pattern": if g.axis == "uniform" { "GRID" } else { "STRIPES" },
                        "axis": if g.axis == "row" { "Y" } else { "X" },
                        "type": align,
                        "visible": g.visible,
                        "numSections": if g.count == 0 { 0x7fff_ffff_i64 } else { g.count as i64 },
                        "gutterSize": g.gutter,
                        "offset": g.margin,
                        "sectionSize": g.section_size.unwrap_or(8.),
                        "color": color_json([rgba[0], rgba[1], rgba[2], (rgba[3] * g.opacity).clamp(0., 1.)]),
                    }))
                })
                .collect::<Result<_, Error>>()?;
            m.insert("layoutGrids".into(), Value::Array(encoded_grids));
        }

        // Frame / Section Ruler Guides
        if !n.guides.is_empty() {
            let guides: Vec<Value> = n
                .guides
                .iter()
                .map(|g| {
                    let ggid = self.alloc_guid(2);
                    json!({
                        "axis": if g.axis == "y" { "Y" } else { "X" },
                        "offset": g.position,
                        "guid": guid_json(ggid),
                    })
                })
                .collect();
            m.insert("guides".into(), Value::Array(guides));
        }

        // Export Settings
        if !n.export_settings.is_empty() {
            let format_fields: Option<Vec<Value>> =
                crate::interop::sketch_binding(self.doc, n, "sketchExportFormatFields")
                    .and_then(|raw| serde_json::from_str(raw).ok());
            let exps: Vec<Value> = n
                .export_settings
                .iter()
                .enumerate()
                .filter_map(|(index, es)| {
                    let img_type = match es.format.to_ascii_lowercase().as_str() {
                        "png" => "PNG",
                        "jpg" | "jpeg" => "JPG",
                        "svg" => "SVG",
                        "pdf" | "pdf-vector" => "PDF",
                        _ => {
                            self.omitted_preset_formats
                                .insert(es.format.to_ascii_uppercase());
                            return None;
                        }
                    };
                    let constraint = if es.scale == 0. {
                        let fields = format_fields
                            .as_ref()
                            .and_then(|list| {
                                list.iter()
                                    .find(|entry| entry["index"].as_u64() == Some(index as u64))
                            })
                            .and_then(|entry| entry.get("fields"));
                        let abs = fields
                            .and_then(|f| f.get("absoluteSize"))
                            .and_then(Value::as_f64);
                        let stype = fields
                            .and_then(|f| f.get("visibleScaleType"))
                            .and_then(Value::as_u64);
                        match (stype, abs) {
                            (Some(1), Some(px)) if px > 0. => {
                                json!({ "type": "CONTENT_WIDTH", "value": px })
                            }
                            (Some(2), Some(px)) if px > 0. => {
                                json!({ "type": "CONTENT_HEIGHT", "value": px })
                            }
                            _ => json!({ "type": "CONTENT_SCALE", "value": es.scale }),
                        }
                    } else {
                        json!({ "type": "CONTENT_SCALE", "value": es.scale })
                    };
                    let mut setting = json!({
                        "suffix": es.suffix,
                        "imageType": img_type,
                        "constraint": constraint,
                    });
                    if es.include_bounding_box == Some(true) {
                        setting["useAbsoluteBounds"] = Value::Bool(true);
                    }
                    Some(setting)
                })
                .collect();
            if !exps.is_empty() {
                m.insert("exportSettings".into(), Value::Array(exps));
            }
        }

        // Spatial 3D effects (scene3d / transform3d / transformOrigin)
        if let Some(sp) = &n.spatial {
            if sp.perspective.is_some() || sp.preserve3d {
                // Native FIG disables perspective with the -1 sentinel. A
                // preserve3d-only frame must not fabricate a hidden 1000px
                // camera that reappears on reimport.
                let (dist, vis) = match sp.perspective {
                    Some(p) => (p.distance, p.visible),
                    None => (-1., false),
                };
                m.insert(
                    "scene3d".into(),
                    json!({
                        "perspective": dist,
                        "preserve3d": sp.preserve3d,
                        "visible": vis,
                        "perspectiveOrigin": {
                            "x": { "value": 50., "units": "PERCENT" },
                            "y": { "value": 50., "units": "PERCENT" },
                        },
                    }),
                );
            }
            if let Some(pose) = sp.pose {
                m.insert(
                    "transform3d".into(),
                    json!({
                        "type": "FIXED_ORDER",
                        "backfaceHidden": !pose.backface_visible,
                        "visible": pose.visible,
                        "value": {
                            "fixedOrderTransform3d": {
                                "translateZ": pose.depth,
                                "rotateX": pose.rotate_x.to_radians(),
                                "rotateY": pose.rotate_y.to_radians(),
                                "rotateZ": pose.rotate_z.to_radians(),
                            },
                        },
                    }),
                );
                m.insert(
                    "transformOrigin".into(),
                    json!({
                        "x": { "value": pose.origin[0] * 100., "units": "PERCENT" },
                        "y": { "value": pose.origin[1] * 100., "units": "PERCENT" },
                    }),
                );
            }
        }

        // Fills & Strokes
        self.encode_fill_fields(n, &mut m)?;
        if !n.strokes.is_empty() || n.dynamic_stroke.is_some() {
            self.encode_stroke_fields(n, &n.id, endpoint_styles.is_some(), &mut m)?;
        }
        if fig_type == "TEXT" {
            self.encode_text_fields(n, &mut m)?;
        }

        // Auto-layout & child sizing/constraints
        self.encode_layout_and_sizing(node_id, n, parent_node, &mut m);

        // Component definitions & refs
        let active_comp = if n.component.is_some() {
            Some(node_id)
        } else {
            enclosing_component
        };
        if n.component_set && !n.component_set_properties.is_empty() {
            let mut defs = Vec::new();
            for (prop_id, prop) in &n.component_set_properties {
                if let Some(&p_gid) = self.prop_guids.get(&(node_id.to_string(), prop_id.clone())) {
                    let (ptype, init) = match prop.kind {
                        PropertyKind::Boolean => (
                            "BOOL",
                            json!({ "boolValue": prop.default_value.as_bool().unwrap_or(true) }),
                        ),
                        PropertyKind::Text => (
                            "TEXT",
                            json!({ "textValue": { "characters": prop.default_value.as_str().unwrap_or("") } }),
                        ),
                        PropertyKind::InstanceSwap => {
                            let target_gid = prop
                                .default_value
                                .as_str()
                                .and_then(|tid| self.node_guids.get(tid).copied())
                                .unwrap_or((u32::MAX, u32::MAX));
                            (
                                "INSTANCE_SWAP",
                                json!({ "guidValue": guid_json(target_gid) }),
                            )
                        }
                    };
                    defs.push(json!({
                        "id": guid_json(p_gid),
                        "name": prop.name,
                        "type": ptype,
                        "initialValue": init,
                    }));
                }
            }
            if !defs.is_empty() {
                m.insert("componentPropDefs".into(), Value::Array(defs));
            }
        }
        if let Some(comp) = &n.component
            && (!comp.properties.is_empty() || !comp.slots.is_empty())
        {
            let set_owned: BTreeSet<&str> = parent_node
                .filter(|p| p.component_set)
                .map(|p| {
                    p.component_set_properties
                        .keys()
                        .map(String::as_str)
                        .collect()
                })
                .unwrap_or_default();
            let mut defs = Vec::new();
            for (prop_id, prop) in &comp.properties {
                if set_owned.contains(prop_id.as_str()) {
                    continue;
                }
                let p_gid = self.prop_guids[&(node_id.to_string(), prop_id.clone())];
                let (ptype, init) = match prop.kind {
                    PropertyKind::Boolean => (
                        "BOOL",
                        json!({ "boolValue": prop.default_value.as_bool().unwrap_or(true) }),
                    ),
                    PropertyKind::Text => (
                        "TEXT",
                        json!({ "textValue": { "characters": prop.default_value.as_str().unwrap_or("") } }),
                    ),
                    PropertyKind::InstanceSwap => {
                        let target_gid = prop
                            .default_value
                            .as_str()
                            .and_then(|tid| self.node_guids.get(tid).copied())
                            .unwrap_or((u32::MAX, u32::MAX));
                        (
                            "INSTANCE_SWAP",
                            json!({ "guidValue": guid_json(target_gid) }),
                        )
                    }
                };
                defs.push(json!({
                    "id": guid_json(p_gid),
                    "name": prop.name,
                    "type": ptype,
                    "initialValue": init,
                }));
            }
            for (slot_id, slot) in &comp.slots {
                let s_gid = self.slot_guids[&(node_id.to_string(), slot_id.clone())];
                defs.push(json!({
                    "id": guid_json(s_gid),
                    "name": slot.name,
                    "type": "SLOT",
                }));
            }
            if !defs.is_empty() {
                m.insert("componentPropDefs".into(), Value::Array(defs));
            }
        }
        if let Some(comp_root_id) = enclosing_component
            && let Some(comp_root) = self.doc.nodes.get(comp_root_id)
            && let Some(comp) = &comp_root.component
        {
            let target_key = n.component_key.as_deref().unwrap_or(node_id);
            let mut refs = Vec::new();
            let fallback;
            let effective = match self.component_properties.get(comp_root_id) {
                Some(Some(properties)) => properties,
                _ => {
                    fallback = comp.properties.clone();
                    &fallback
                }
            };
            for (prop_id, prop) in effective {
                let matches_target = !prop.unbound
                    && (prop.target_key == target_key
                        || prop.target_key == node_id
                        || prop
                            .also_targets
                            .iter()
                            .any(|t| t == target_key || t == node_id));
                if matches_target
                    && let Some(&p_gid) = self
                        .prop_guids
                        .get(&(comp_root_id.to_string(), prop_id.clone()))
                {
                    let field = match prop.kind {
                        PropertyKind::Boolean => "VISIBLE",
                        PropertyKind::Text => "TEXT_DATA",
                        PropertyKind::InstanceSwap => "OVERRIDDEN_SYMBOL_ID",
                    };
                    refs.push(json!({
                        "defID": guid_json(p_gid),
                        "componentPropNodeField": field,
                    }));
                }
            }
            for (slot_id, slot) in &comp.slots {
                if (slot.target_key == target_key || slot.target_key == node_id)
                    && let Some(&s_gid) = self
                        .slot_guids
                        .get(&(comp_root_id.to_string(), slot_id.clone()))
                {
                    refs.push(json!({
                        "defID": guid_json(s_gid),
                        "componentPropNodeField": "SLOT_CONTENT_ID",
                    }));
                }
            }
            if !refs.is_empty() {
                m.insert("componentPropRefs".into(), Value::Array(refs));
            }
        }

        // Component Instance (`symbolData` + `componentPropAssignments`)
        if let Some(inst) = &n.instance
            && let Some(&sym_gid) = self.node_guids.get(&inst.component_id)
        {
            if !inst.slot_contents.is_empty() {
                return Err(Error::Unsupported(format!(
                    "FIG export cannot preserve populated slot contents on instance `{}`",
                    n.id
                )));
            }
            // Official Figma draws instance text from symbolOverrides. A
            // component text property that was never copied onto the child
            // stays on componentPropAssignments and comes back as the master
            // string. Explicit child text still wins.
            let mut export_overrides = inst.overrides.clone();
            if let Some(master) = self.doc.nodes.get(&inst.component_id) {
                if crate::interop::sketch_unpinned_scale_instance(self.doc, n, master) {
                    m.insert("futureoxScaleSymbol".into(), json!(true));
                }
                if crate::interop::sketch_binding(
                    self.doc,
                    master,
                    "sketchIncludeBackgroundInInstance",
                ) == Some("false")
                    && master
                        .fills
                        .iter()
                        .any(|fill| fill.id == crate::interop::SKETCH_SYMBOL_BACKGROUND)
                {
                    let fields = export_overrides.entry("$root".into()).or_default();
                    if !fields.contains_key("fills") {
                        let paints: Vec<_> = master
                            .fills
                            .iter()
                            .filter(|fill| fill.id != crate::interop::SKETCH_SYMBOL_BACKGROUND)
                            .collect();
                        if n.fills
                            .iter()
                            .any(|fill| fill.id == crate::interop::SKETCH_INSTANCE_TINT)
                        {
                            self.note_fidelity("sketch-instance-tint-omitted-in-fig");
                        }
                        fields.insert("fills".into(), json!(paints));
                    }
                }
            }
            if !inst.property_values.is_empty()
                && let Some(Some(properties)) =
                    self.component_properties.get(inst.component_id.as_str())
            {
                for (path, fields) in crate::components::property_text_export_overrides_with(
                    properties,
                    &inst.property_values,
                    &inst.overrides,
                    |key| self.template_layer_text(&inst.component_id, key),
                ) {
                    export_overrides.entry(path).or_default().extend(fields);
                }
            }
            let overrides =
                self.encode_instance_overrides(&inst.component_id, &export_overrides, parent_node)?;
            m.insert(
                "symbolData".into(),
                json!({
                    "symbolID": guid_json(sym_gid),
                    "symbolOverrides": overrides,
                }),
            );
            if !inst.property_values.is_empty()
                && let Some(comp_node) = self.doc.nodes.get(&inst.component_id)
                && let Some(comp) = &comp_node.component
            {
                let fallback;
                let effective = match self.component_properties.get(inst.component_id.as_str()) {
                    Some(Some(properties)) => properties,
                    _ => {
                        fallback = comp.properties.clone();
                        &fallback
                    }
                };
                let mut assigns = Vec::new();
                for (prop_id, val) in &inst.property_values {
                    if let (Some(prop), Some(&p_gid)) = (
                        effective.get(prop_id),
                        self.prop_guids
                            .get(&(inst.component_id.clone(), prop_id.clone())),
                    ) {
                        let cval = match prop.kind {
                            PropertyKind::Boolean => {
                                json!({ "boolValue": val.as_bool().unwrap_or(false) })
                            }
                            PropertyKind::Text => {
                                json!({ "textValue": { "characters": val.as_str().unwrap_or("") } })
                            }
                            PropertyKind::InstanceSwap => {
                                let t_gid = val
                                    .as_str()
                                    .and_then(|id| self.node_guids.get(id).copied())
                                    .unwrap_or((u32::MAX, u32::MAX));
                                json!({ "guidValue": guid_json(t_gid) })
                            }
                        };
                        assigns.push(json!({ "defID": guid_json(p_gid), "value": cval }));
                    }
                }
                if !assigns.is_empty() {
                    m.insert("componentPropAssignments".into(), Value::Array(assigns));
                }
            }
        }

        // Variable Consumption Map (`bindings`) and explicit collection modes
        self.encode_variable_bindings(n, &mut m);
        self.encode_variable_modes(n, &mut m);

        if let Some(settings) = crate::interop::sketch_binding(
            self.doc,
            n,
            crate::fig_prototype::FIG_OVERLAY_FRAME_SETTINGS,
        )
        .filter(|raw| raw.len() <= 512)
            && let Ok(record) = serde_json::from_str(settings)
        {
            m.extend(crate::fig_prototype::fig_overlay_frame_fields(&record));
        }

        // Prototype Interactions
        if let Some(proto) = &self.doc.prototype
            && let Some(events) = proto.interactions.get(node_id)
        {
            let encoded_events = self.encode_prototype_interactions(events)?;
            if !encoded_events.is_empty() {
                m.insert("prototypeInteractions".into(), Value::Array(encoded_events));
            }
        }

        let annotations = self.annotations.as_deref().map_or_else(
            || encode_fig_annotations(self.doc, None, Some(node_id)),
            |index| index.node(node_id),
        );
        if !annotations.is_empty() {
            m.insert("annotations".into(), Value::Array(annotations));
        }

        out.push(Value::Object(m));

        // Emit authored children (skipping materialized instance_origin children on INSTANCE nodes).
        if n.instance.is_none() {
            // Walk the authored child ids in place; a reversed flow only changes
            // the emission order, not the child index the encoder receives.
            let reversed = n
                .layout
                .as_ref()
                .is_some_and(|l| l.mode != Flow::None && l.reverses_flow());
            let count = n.children.len();
            for ci in 0..count {
                let child_id = &n.children[if reversed { count - 1 - ci } else { ci }];
                self.encode_node_tree(child_id, gid, ci, Some(n), active_comp, out)?;
            }
        }
        Ok(())
    }

    fn font_has_wght(&mut self, id: &str) -> bool {
        if let Some(&cached) = self.font_has_wght.get(id) {
            return cached;
        }
        let has_wght = self
            .doc
            .fonts
            .get(id)
            .and_then(|resource| {
                let b64 = resource.data.rsplit(',').next()?;
                let bytes = BASE64.decode(b64).ok()?;
                let face = ttf_parser::Face::parse(&bytes, resource.index).ok()?;
                Some(
                    face.variation_axes()
                        .into_iter()
                        .any(|axis| axis.tag == ttf_parser::Tag::from_bytes(b"wght")),
                )
            })
            .unwrap_or(false);
        self.font_has_wght.insert(id.to_owned(), has_wght);
        has_wght
    }

    fn selected_face(
        &mut self,
        id: &str,
        source: Option<&super::face::Name>,
        source_hint: Option<&str>,
        weight: f32,
        italic: bool,
    ) -> super::face::Name {
        use super::face::Name;
        let fallback_style = fig_style_name(weight, italic);
        if let Some(resource) = self.doc.fonts.get(id) {
            let has_wght = self.font_has_wght(id);
            let face = self
                .font_names
                .entry(id.to_owned())
                .or_insert_with(|| Name::resource(resource));
            if let Some(face) = face {
                // A named instance and the variable font's default instance
                // can share a PostScript name. Keep the attested source
                // style only for the same family and physical face.
                if let Some(original) = source.filter(|n| {
                    n.family == face.family
                        && ((!n.postscript.is_empty() && n.postscript == face.postscript)
                            || (n.postscript.is_empty() && n.style == face.style))
                }) {
                    return original.clone();
                }
                let mut resolved = face.clone();
                if has_wght {
                    let is_italic = italic || super::style_italic(&resolved.style);
                    resolved.style = fig_style_name(weight, is_italic).into();
                }
                return resolved;
            }
        }
        if id == "default" {
            if let Some(name) = source {
                return name.clone();
            }
            if let Some(hint) = source_hint.filter(|s| {
                !s.trim().is_empty() && s.len() <= 200 && !s.chars().any(char::is_control)
            }) {
                let hint_italic = italic || super::style_italic(hint);
                let hint_weight = if (weight - 400.).abs() <= 0.5 {
                    hint.rsplit_once('-')
                        .and_then(|(_, suffix)| super::style_weight(suffix))
                        .unwrap_or(weight)
                } else {
                    weight
                };
                let hint_style = fig_style_name(hint_weight, hint_italic);
                let family = hint
                    .split('-')
                    .next()
                    .filter(|f| !f.trim().is_empty())
                    .unwrap_or(hint);
                let candidate = Name {
                    family: family.trim().to_owned(),
                    style: hint_style.into(),
                    postscript: if hint.contains(' ') {
                        String::new()
                    } else {
                        hint.to_owned()
                    },
                };
                if candidate.valid() {
                    return candidate;
                }
            }
        }
        Name::fallback(fallback_style)
    }

    fn encode_text_fields(&mut self, n: &Node, m: &mut Map<String, Value>) -> Result<(), Error> {
        let style = n.text_style.as_deref().cloned().unwrap_or_default();
        let weights = super::weight::WeightSlots::read(self.doc, n);
        let retained_source = crate::interop::sketch_binding(self.doc, n, "sketchSourceFonts")
            .and_then(|s| serde_json::from_str::<crate::design_system::FontSource>(s).ok());
        let font_source = self
            .doc
            .design_system
            .as_ref()
            .and_then(|s| s.font_sources.get(&n.id))
            .or(retained_source.as_ref());
        if retained_source.is_some() && unresolved_single_face_sketch_style(&style, n) {
            m.insert("futureoxFallbackWeight".into(), json!(style.weight));
            // The shortest decimal survives the archive without binary32
            // rounding moving a baseline across a half-pixel boundary.
            m.insert(
                "futureoxAutoLineHeight".into(),
                json!(style.line_height.to_string()),
            );
        }
        let layer_hint = font_source
            .and_then(|s| s.style.as_deref())
            .filter(|name| font_source.is_none_or(|s| !s.resolved.contains(*name)));
        let base = self.selected_face(
            &style.font_id,
            weights.names.layer.as_ref(),
            layer_hint,
            style.weight,
            style.italic,
        );
        m.insert("fontName".into(), json!(base));
        m.insert("fontSize".into(), json!(n.font_size.max(1.)));
        write_text_alignment(&style, m);
        write_text_typography_fields(&style, m);

        let s = n.sizing_value();
        let auto_resize = match (s.width, s.height) {
            (SizeMode::Hug, SizeMode::Hug) => "WIDTH_AND_HEIGHT",
            (_, SizeMode::Hug) => "HEIGHT",
            _ => "NONE",
        };
        m.insert("textAutoResize".into(), json!(auto_resize));
        // FIG has no Sketch line box. Retain the source metric next to the
        // archive so our own reader restores the first baseline instead of
        // re-deriving a Figma pixel line box from the same numbers.
        if matches!(
            style.line_box_baseline.as_str(),
            "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
        ) && let Some(&(session, local)) = self.node_guids.get(&n.id)
        {
            if self.retained_line_box_baselines.len() >= 512 {
                self.note_fidelity("text-line-box-retention-truncated");
            } else {
                self.retained_line_box_baselines.insert(
                    format!("{session}:{local}"),
                    style.line_box_baseline.clone(),
                );
            }
        }
        // FIG has no fixed-width box that refuses to soft-wrap: every
        // fixed-size text re-imports wrapping. Name the setting instead of
        // silently changing the line count.
        if !style.wrap && auto_resize != "WIDTH_AND_HEIGHT" {
            self.note_fidelity("text-fixed-width-without-wrap-not-expressible-in-fig");
        }
        m.insert("lineHeight".into(), fig_line_height(&style));
        m.insert(
            "letterSpacing".into(),
            json!({ "units": "PIXELS", "value": style.letter_spacing }),
        );
        if style.paragraph_spacing > 0. {
            m.insert("paragraphSpacing".into(), json!(style.paragraph_spacing));
        }
        if style.paragraph_indent > 0. {
            m.insert("paragraphIndent".into(), json!(style.paragraph_indent));
        }
        {
            use crate::font::TextCase;
            if style.text_case != TextCase::Original {
                let fcase = match style.text_case {
                    TextCase::Upper => "UPPER",
                    TextCase::Lower => "LOWER",
                    TextCase::Title => "TITLE",
                    TextCase::SmallCaps => "SMALL_CAPS",
                    TextCase::SmallCapsForced => "SMALL_CAPS_FORCED",
                    TextCase::Original => "ORIGINAL",
                };
                m.insert("textCase".into(), json!(fcase));
            }
        }
        // Ending truncation also applies to a fixed height without a cap.
        if style.truncation == "ending" {
            if let Some(max_lines) = style.max_lines {
                m.insert("maxLines".into(), json!(max_lines as i64));
            }
            m.insert("textTruncation".into(), json!("ENDING"));
        }
        if let Some(wrap) = fig_wrap_style(&style.wrap_style) {
            m.insert("textWrapStyle".into(), json!(wrap));
        }
        if let Some(spacing) = style.list_spacing {
            m.insert("listSpacing".into(), json!(spacing));
        }
        encode_open_type(&style.features, m);
        let base_has_wght = self.font_has_wght(&style.font_id);
        let weight = weights
            .layer
            .filter(|_| n.text_style.is_some())
            .map(|i| (i, style.weight))
            .or_else(|| {
                (n.text_style.is_some() && base_has_wght)
                    .then_some((style.variations.len(), style.weight))
            });
        if weight.is_some() || !style.variations.is_empty() {
            m.insert(
                "fontVariations".into(),
                font_variations(&style.variations, weight)?,
            );
        }

        let mut td = Map::new();
        td.insert("characters".into(), json!(n.text));
        let utf16_len = n.text.encode_utf16().count();
        if !n.text_runs.is_empty() && utf16_len > 0 {
            let mut char_ids = vec![0u64; utf16_len];
            let mut table = Vec::new();
            for (ri, run) in n.text_runs.iter().enumerate() {
                let style_id = (ri + 1) as u64;
                let start = run.start.min(utf16_len);
                let end = run.end.min(utf16_len);
                if start >= end {
                    continue;
                }
                for slot in &mut char_ids[start..end] {
                    *slot = style_id;
                }
                let mut entry = Map::new();
                entry.insert("styleID".into(), json!(style_id));
                let id = run.font_id.as_deref().unwrap_or(&style.font_id);
                let run_has_wght = self.font_has_wght(id);
                let weight = weights.position(run).zip(run.weight).or_else(|| {
                    run.weight.filter(|_| run_has_wght).map(|w| {
                        (
                            run.variations.as_deref().unwrap_or(&style.variations).len(),
                            w,
                        )
                    })
                });
                if weight.is_some() || run.variations.is_some() {
                    let axes = run.variations.as_deref().unwrap_or(&style.variations);
                    entry.insert("fontVariations".into(), font_variations(axes, weight)?);
                }
                if let Some(sz) = run.font_size {
                    entry.insert("fontSize".into(), json!(sz));
                }
                let original = weights.names.range(run);
                let run_hint = font_source
                    .and_then(|s| s.runs.get(&ri.to_string()))
                    .map(String::as_str)
                    .filter(|name| font_source.is_none_or(|s| !s.resolved.contains(*name)));
                // With an attested base, a clear or an explicit numeric axis
                // needs no new FontName. Keep an absent override inherited.
                let inherits = original.is_none()
                    && weights.names.layer.is_some()
                    && id == style.font_id
                    && !run.italic
                    && (weight.is_some()
                        || run.weight.is_none()
                        || run.weight == super::style_weight(&base.style));
                if !inherits
                    && (original.is_some()
                        || run.font_id.is_some()
                        || run.weight.is_some()
                        || run.italic)
                {
                    let run_weight = run.weight.unwrap_or(style.weight);
                    let fstyle = fig_style_name(run_weight, run.italic);
                    let name = if original.is_none()
                        && id == style.font_id
                        && weights.names.layer.is_some()
                    {
                        super::face::Name {
                            family: base.family.clone(),
                            style: fstyle.into(),
                            postscript: String::new(),
                        }
                    } else {
                        self.selected_face(id, original, run_hint, run_weight, run.italic)
                    };
                    entry.insert("fontName".into(), json!(name));
                }
                if let Some(col) = &run.color {
                    let mut rgba = parse_color_rgba(self.doc, col)?;
                    let op = rgba[3];
                    rgba[3] = 1.0;
                    entry.insert(
                        "fillPaints".into(),
                        json!([{
                            "type": "SOLID",
                            "color": color_json(rgba),
                            "opacity": op,
                            "visible": true,
                            "blendMode": "NORMAL",
                        }]),
                    );
                }
                if run.underline {
                    entry.insert("textDecoration".into(), json!("UNDERLINE"));
                } else if run.strikethrough {
                    entry.insert("textDecoration".into(), json!("STRIKETHROUGH"));
                }
                if let Some(ls) = run.letter_spacing {
                    entry.insert(
                        "letterSpacing".into(),
                        json!({ "units": "PIXELS", "value": ls }),
                    );
                }
                if let Some(lh) = run.line_height {
                    entry.insert("lineHeight".into(), json!({ "units": "RAW", "value": lh }));
                }
                if let Some(paragraph) = run.paragraph.as_ref() {
                    // FIG keeps paragraph formatting on the same per-segment
                    // override record. A fixed paragraph line height becomes an
                    // explicit pixel line box; a min/max range has no
                    // single-number form and must not be flattened silently.
                    match paragraph.fixed_line_height() {
                        Some(pixels) => {
                            if run.line_height.is_some() {
                                self.note_fidelity(
                                    "text-segment-and-paragraph-line-height-not-both-expressible-in-fig",
                                );
                            }
                            entry.insert(
                                "lineHeight".into(),
                                json!({ "units": "PIXELS", "value": pixels }),
                            );
                            self.note_fidelity(
                                "text-paragraph-line-height-reexpressed-as-segment-line-height",
                            );
                        }
                        None if paragraph.minimum_line_height > 0.
                            || paragraph.maximum_line_height > 0. =>
                        {
                            self.note_fidelity(
                                "text-paragraph-line-height-range-not-expressible-in-fig",
                            );
                        }
                        None => {}
                    }
                    if paragraph.spacing != 0. {
                        entry.insert("paragraphSpacing".into(), json!(paragraph.spacing));
                    }
                    if paragraph.indent != 0. {
                        entry.insert("paragraphIndent".into(), json!(paragraph.indent));
                    }
                    // Written only when the paragraph differs from the layer
                    // alignment: an identical value carries no information and
                    // must not change an otherwise byte-identical archive.
                    if fig_paragraph_align(&paragraph.align)
                        != fig_paragraph_align(style.align.as_str())
                    {
                        entry.insert(
                            "textAlignHorizontal".into(),
                            json!(fig_paragraph_align(&paragraph.align)),
                        );
                    }
                    if !paragraph.list.is_empty() && paragraph.list != "none" {
                        self.note_fidelity("text-paragraph-list-not-expressible-in-fig");
                    }
                }
                if let Some(tc) = &run.text_case {
                    use crate::font::TextCase;
                    let fcase = match tc {
                        TextCase::Upper => "UPPER",
                        TextCase::Lower => "LOWER",
                        TextCase::Title => "TITLE",
                        TextCase::SmallCaps => "SMALL_CAPS",
                        TextCase::SmallCapsForced => "SMALL_CAPS_FORCED",
                        TextCase::Original => "ORIGINAL",
                    };
                    entry.insert("textCase".into(), json!(fcase));
                }
                if let Some(url) = &run.link {
                    entry.insert(
                        "hyperlink".into(),
                        json!({ "url": url, "openInNewTab": true }),
                    );
                }
                if let Some(run_feats) = run.features.as_deref() {
                    if !run_feats.is_empty() {
                        encode_open_type(run_feats, &mut entry);
                    } else if !style.features.is_empty() {
                        // Explicit empty run features clear inherited layer features.
                        for key in [
                            "fontVariantNumericFigure",
                            "fontVariantNumericSpacing",
                            "fontVariantNumericFraction",
                            "fontVariantCaps",
                            "fontVariantPosition",
                        ] {
                            if m.contains_key(key) {
                                entry.insert(key.into(), json!("NORMAL"));
                            }
                        }
                        if let Some(base_on) = m.get("toggledOnOTFeatures").cloned() {
                            entry.insert("toggledOffOTFeatures".into(), base_on);
                        }
                    }
                }
                table.push(Value::Object(entry));
            }
            if !table.is_empty() {
                td.insert(
                    "characterStyleIDs".into(),
                    super::text_indices::native_ids(&n.text, &char_ids),
                );
                td.insert("styleOverrideTable".into(), Value::Array(table));
            }
        }
        let is_list = matches!(style.list.as_str(), "bullet" | "ordered");
        let explicit_dir = matches!(style.direction.as_str(), "rtl" | "ltr");
        if is_list || explicit_dir {
            let para_count = super::rich_text_and_grids::paragraph_byte_ranges(&n.text)
                .len()
                .max(1);
            let ltype = if style.list == "ordered" {
                "ORDERED_LIST"
            } else if style.list == "bullet" {
                "UNORDERED_LIST"
            } else {
                "PLAIN"
            };
            let indent = if is_list {
                i64::from(style.list_level.unwrap_or(0))
            } else {
                0
            };
            let mut lines = Vec::with_capacity(para_count);
            for pi in 0..para_count {
                let mut line = Map::new();
                line.insert("lineType".into(), json!(ltype));
                line.insert("indentationLevel".into(), json!(indent));
                if is_list {
                    line.insert("isFirstLineOfList".into(), json!(pi == 0));
                    line.insert("listStartOffset".into(), json!(0));
                }
                if explicit_dir {
                    write_line_direction(&style.direction, &mut line);
                }
                lines.push(Value::Object(line));
            }
            td.insert("lines".into(), Value::Array(lines));
        }
        m.insert("textData".into(), Value::Object(td));
        Ok(())
    }

    fn encode_layout_and_sizing(
        &mut self,
        node_id: &str,
        n: &Node,
        parent: Option<&Node>,
        m: &mut Map<String, Value>,
    ) {
        let s = n.sizing_value();
        if let Some(l) = &n.layout
            && l.mode != Flow::None
        {
            m.insert("stackVerticalPadding".into(), json!(l.padding[0]));
            m.insert("stackPaddingRight".into(), json!(l.padding[1]));
            m.insert("stackPaddingBottom".into(), json!(l.padding[2]));
            m.insert("stackHorizontalPadding".into(), json!(l.padding[3]));
            if l.stacking_order == Some(StackingOrder::FirstOnTop) || l.reverse_flow {
                m.insert("stackReverseZIndex".into(), json!(true));
            }
            if l.borders_affect_layout {
                m.insert("bordersTakeSpace".into(), json!(true));
            }
            match l.mode {
                Flow::Horizontal | Flow::Vertical => {
                    m.insert(
                        "stackMode".into(),
                        json!(if l.mode == Flow::Horizontal {
                            "HORIZONTAL"
                        } else {
                            "VERTICAL"
                        }),
                    );
                    m.insert("stackSpacing".into(), json!(l.gap));
                    m.insert("stackCounterSpacing".into(), json!(l.line_gap));
                    m.insert(
                        "stackWrap".into(),
                        json!(if l.wrap { "WRAP" } else { "NO_WRAP" }),
                    );
                    m.insert(
                        "stackPrimaryAlignItems".into(),
                        json!(stack_justify_enum(l.justify)),
                    );
                    m.insert(
                        "stackCounterAlignItems".into(),
                        json!(stack_align_enum(l.align)),
                    );
                    if l.wrap && l.align_content == Some(Align::SpaceBetween) {
                        m.insert("stackCounterAlignContent".into(), json!("SPACE_BETWEEN"));
                    }
                    // A wrapping FIG stack keeps one cross alignment, which
                    // places the line group, and `stackCounterAlignContent` is
                    // AUTO or SPACE_BETWEEN. An independent line-group
                    // alignment cannot survive; name it instead of letting the
                    // reopened stack move every line.
                    if let Some(alignment) = l.align_content.or(l.sketch_wrap_alignment) {
                        let representable = match alignment {
                            Align::Start => true,
                            Align::SpaceBetween => l.wrap,
                            _ => false,
                        };
                        if !representable {
                            self.note_fidelity("stack-line-group-alignment-not-expressible-in-fig");
                        }
                    }
                    let (primary, counter) = if l.mode == Flow::Horizontal {
                        (s.width, s.height)
                    } else {
                        (s.height, s.width)
                    };
                    m.insert("stackPrimarySizing".into(), json!(size_mode_enum(primary)));
                    m.insert("stackCounterSizing".into(), json!(size_mode_enum(counter)));
                }
                Flow::Grid => {
                    m.insert("stackMode".into(), json!("GRID"));
                    m.insert("gridColumnGap".into(), json!(l.gap));
                    m.insert("gridRowGap".into(), json!(l.line_gap));
                    let cols = l.columns.max(1);
                    let col_tracks: Vec<GridTrack> = if l.grid_columns.is_empty() {
                        vec![GridTrack::Flex { value: 1.0 }; cols]
                    } else {
                        l.grid_columns.clone()
                    };
                    let mut col_pos = Vec::with_capacity(cols);
                    let mut col_sz = Vec::with_capacity(cols);
                    for (ci, ct) in col_tracks.into_iter().enumerate() {
                        let tgid = self
                            .grid_track_guids
                            .get(&(node_id.to_string(), false, ci))
                            .copied()
                            .unwrap_or_else(|| self.alloc_guid(2));
                        col_pos
                            .push(json!({ "id": guid_json(tgid), "position": position_key(ci) }));
                        col_sz.push(
                            json!({ "id": guid_json(tgid), "trackSize": track_size_json(ct) }),
                        );
                    }
                    let row_count = if !l.grid_rows.is_empty() {
                        l.grid_rows.len()
                    } else {
                        n.children
                            .iter()
                            .filter_map(|k| self.doc.nodes.get(k))
                            .map(|ch| {
                                let cs = ch.sizing_value();
                                cs.row_start.unwrap_or(1).saturating_sub(1) + cs.row_span
                            })
                            .max()
                            .unwrap_or(1)
                            .max(n.children.len().div_ceil(cols).max(1))
                            .min(64)
                    };
                    let row_tracks: Vec<GridTrack> = if !l.grid_rows.is_empty() {
                        l.grid_rows.clone()
                    } else if l.fill_rows {
                        vec![GridTrack::Flex { value: 1.0 }; row_count]
                    } else {
                        vec![GridTrack::Hug; row_count]
                    };
                    let mut row_pos = Vec::with_capacity(row_tracks.len());
                    let mut row_sz = Vec::with_capacity(row_tracks.len());
                    for (ri, rt) in row_tracks.into_iter().enumerate() {
                        let tgid = self
                            .grid_track_guids
                            .get(&(node_id.to_string(), true, ri))
                            .copied()
                            .unwrap_or_else(|| self.alloc_guid(2));
                        row_pos
                            .push(json!({ "id": guid_json(tgid), "position": position_key(ri) }));
                        row_sz.push(
                            json!({ "id": guid_json(tgid), "trackSize": track_size_json(rt) }),
                        );
                    }
                    m.insert("gridColumns".into(), json!({ "entries": col_pos }));
                    m.insert("gridRows".into(), json!({ "entries": row_pos }));
                    m.insert("gridColumnsSizing".into(), json!({ "entries": col_sz }));
                    m.insert("gridRowsSizing".into(), json!({ "entries": row_sz }));
                }
                Flow::None => {}
            }
        }

        // Parent auto-layout child placement & sizing
        if let Some(p) = parent
            && let Some(pl) = &p.layout
            && pl.mode != Flow::None
        {
            m.insert(
                "stackPositioning".into(),
                json!(if s.absolute { "ABSOLUTE" } else { "AUTO" }),
            );
            if !s.absolute {
                match pl.mode {
                    Flow::Horizontal => {
                        if s.width == SizeMode::Fill {
                            m.insert("stackChildPrimaryGrow".into(), json!(1.0));
                        }
                        let align_self = if s.height == SizeMode::Fill {
                            Some(Align::Stretch)
                        } else {
                            s.align_self
                        };
                        if align_self.is_some() {
                            m.insert(
                                "stackChildAlignSelf".into(),
                                json!(stack_self_enum(align_self)),
                            );
                        }
                    }
                    Flow::Vertical => {
                        if s.height == SizeMode::Fill {
                            m.insert("stackChildPrimaryGrow".into(), json!(1.0));
                        }
                        let align_self = if s.width == SizeMode::Fill {
                            Some(Align::Stretch)
                        } else {
                            s.align_self
                        };
                        if align_self.is_some() {
                            m.insert(
                                "stackChildAlignSelf".into(),
                                json!(stack_self_enum(align_self)),
                            );
                        }
                    }
                    Flow::Grid => {
                        if s.column_span > 1 {
                            m.insert("gridColumnSpan".into(), json!(s.column_span as u64));
                        }
                        if s.row_span > 1 {
                            m.insert("gridRowSpan".into(), json!(s.row_span as u64));
                        }
                        if let Some(cs) = s.column_start
                            && let Some(&cgid) =
                                self.grid_track_guids.get(&(p.id.clone(), false, cs - 1))
                        {
                            m.insert("gridColumnAnchor".into(), guid_json(cgid));
                        }
                        if let Some(rs) = s.row_start
                            && let Some(&rgid) =
                                self.grid_track_guids.get(&(p.id.clone(), true, rs - 1))
                        {
                            m.insert("gridRowAnchor".into(), guid_json(rgid));
                        }
                        let h_align =
                            if s.width == SizeMode::Fill || s.align_self == Some(Align::Stretch) {
                                "STRETCH"
                            } else {
                                grid_child_align_enum(s.align_self)
                            };
                        let v_align =
                            if s.height == SizeMode::Fill || s.align_self == Some(Align::Stretch) {
                                "STRETCH"
                            } else {
                                grid_child_align_enum(s.align_self)
                            };
                        m.insert("gridChildHorizontalAlign".into(), json!(h_align));
                        m.insert("gridChildVerticalAlign".into(), json!(v_align));
                    }
                    Flow::None => {}
                }
            }
        }

        if let Some(c) = &n.constraints {
            m.insert(
                "horizontalConstraint".into(),
                json!(constraint_enum(c.horizontal)),
            );
            m.insert(
                "verticalConstraint".into(),
                json!(constraint_enum(c.vertical)),
            );
        }
        // Native `Vector` carries both float axes. Binary32 cannot round-trip
        // the editable 0.01 floor exactly, so an unconstrained minimum is
        // written as the native zero. The maximum uses the model's 1e7 ceiling
        // for an unbounded axis, which the importer normalizes back.
        let unconstrained_min = 0.01;
        let unconstrained_max = 1e7;
        if s.min_width > unconstrained_min || s.min_height > unconstrained_min {
            m.insert(
                "minSize".into(),
                json!({ "value": {
                    "x": if s.min_width > unconstrained_min { s.min_width } else { 0.0 },
                    "y": if s.min_height > unconstrained_min { s.min_height } else { 0.0 },
                } }),
            );
        }
        if s.max_width < unconstrained_max || s.max_height < unconstrained_max {
            // Native `Vector` carries both float axes. Figma encodes an
            // unbounded axis as IEEE-754 `+Infinity` (`"+Infinity"` in snapshot
            // JSON), never a finite 1e7 bound.
            let max_axis = |v: f64| {
                if v < unconstrained_max {
                    json!(v)
                } else {
                    json!("+Infinity")
                }
            };
            m.insert(
                "maxSize".into(),
                json!({ "value": {
                    "x": max_axis(s.max_width),
                    "y": max_axis(s.max_height),
                } }),
            );
        }
    }

    fn encode_variable_bindings(&self, n: &Node, m: &mut Map<String, Value>) {
        self.encode_binding_map(&n.bindings, m);
    }

    fn encode_binding_map(&self, bindings: &BTreeMap<String, String>, m: &mut Map<String, Value>) {
        if bindings.is_empty() {
            return;
        }
        let mut entries = Vec::new();
        for (prop, var_id) in bindings {
            let Some(&vgid) = self.var_guids.get(var_id) else {
                continue;
            };
            let vfield = match prop.as_str() {
                "opacity" => "OPACITY",
                "width" => "WIDTH",
                "height" => "HEIGHT",
                "visible" => "VISIBLE",
                "text" => "TEXT_DATA",
                "fontSize" => "FONT_SIZE",
                "textStyle.fontId" => "FONT_FAMILY",
                "textStyle.lineHeight" | "textStyle.lineHeightPixels" => "LINE_HEIGHT",
                "textStyle.letterSpacing" => "LETTER_SPACING",
                "textStyle.paragraphSpacing" => "PARAGRAPH_SPACING",
                "textStyle.weight" => "FONT_WEIGHT",
                "sizing.minWidth" => "MIN_WIDTH",
                "sizing.maxWidth" => "MAX_WIDTH",
                "sizing.minHeight" => "MIN_HEIGHT",
                "sizing.maxHeight" => "MAX_HEIGHT",
                "layout.gap" => "STACK_SPACING",
                "layout.lineGap" => "STACK_COUNTER_SPACING",
                "layout.padding.0" => "STACK_PADDING_TOP",
                "layout.padding.1" => "STACK_PADDING_RIGHT",
                "layout.padding.2" => "STACK_PADDING_BOTTOM",
                "layout.padding.3" => "STACK_PADDING_LEFT",
                "radii.0" => "RECTANGLE_TOP_LEFT_CORNER_RADIUS",
                "radii.1" => "RECTANGLE_TOP_RIGHT_CORNER_RADIUS",
                "radii.2" => "RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS",
                "radii.3" => "RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS",
                "strokeWeights.0" => "BORDER_TOP_WEIGHT",
                "strokeWeights.1" => "BORDER_RIGHT_WEIGHT",
                "strokeWeights.2" => "BORDER_BOTTOM_WEIGHT",
                "strokeWeights.3" => "BORDER_LEFT_WEIGHT",
                "strokes.0.width" | "strokeWidth" => "STROKE_WEIGHT",
                "cornerRadius" => "CORNER_RADIUS",
                "textStyle.paragraphIndent" => "PARAGRAPH_INDENT",
                _ => continue,
            };
            let resolved_type = self
                .doc
                .design_system
                .as_ref()
                .and_then(|ds| ds.variables.get(var_id))
                .map(|v| match v.kind.as_str() {
                    "color" => "COLOR",
                    "boolean" => "BOOLEAN",
                    "string" => "STRING",
                    _ => "FLOAT",
                })
                .unwrap_or("FLOAT");
            let mut entry = json!({
                "variableField": vfield,
                "variableData": {
                    "dataType": "ALIAS",
                    "resolvedDataType": resolved_type,
                    "value": { "alias": { "guid": guid_json(vgid) } },
                },
            });
            if vfield == "TEXT_DATA" {
                entry
                    .as_object_mut()
                    .unwrap()
                    .insert("nodeField".into(), json!(42u64));
            }
            entries.push(entry);
        }
        if !entries.is_empty() {
            m.insert(
                "variableConsumptionMap".into(),
                json!({ "entries": entries }),
            );
        }
    }

    fn encode_variable_modes(&self, n: &Node, m: &mut Map<String, Value>) {
        if n.variable_modes.is_empty() {
            return;
        }
        let mut entries = Vec::new();
        for (col_id, mode_name) in &n.variable_modes {
            let Some(&col_gid) = self.var_col_guids.get(col_id) else {
                continue;
            };
            let Some(&mode_gid) = self
                .var_mode_guids
                .get(&(col_id.clone(), mode_name.clone()))
            else {
                continue;
            };
            entries.push(json!({
                "variableSetID": { "guid": guid_json(col_gid) },
                "variableModeID": guid_json(mode_gid),
            }));
        }
        if !entries.is_empty() {
            m.insert("variableModeBySetMap".into(), json!({ "entries": entries }));
        }
    }

    fn resolve_override_guid_path(
        &self,
        root_comp_id: &str,
        key_path: &str,
        swaps: &BTreeMap<String, String>,
    ) -> Option<(Vec<Value>, &'a Node)> {
        let (path, target) = resolve_override_template(self.doc, root_comp_id, key_path, swaps)?;
        let mut out = Vec::with_capacity(path.len());
        for node in path {
            let gid = *self.node_guids.get(&node.id)?;
            out.push(guid_json(gid));
        }
        Some((out, target))
    }

    fn template_layer_text(&self, comp_id: &str, key: &str) -> Option<String> {
        let (node, order) = *self.component_templates.get(comp_id)?.get(key)?;
        if order > 20000 {
            return None;
        }
        (node.kind == "text").then(|| node.text.clone())
    }

    /// Build a complete node from the template plus the override's executable
    /// fields. The existing node encoders then serialize exactly the same
    /// Kiwi fields a normal layer would, instead of a second hand-written
    /// mapping drifting from the importer.
    fn override_scratch(
        &self,
        target: &Node,
        fields: &BTreeMap<String, Value>,
        path: &str,
    ) -> Result<Node, Error> {
        let mut value = serde_json::to_value(target).map_err(|_| {
            Error::Unsupported(format!("FIG cannot preserve component override {path}"))
        })?;
        let Some(object) = value.as_object_mut() else {
            return Err(Error::Unsupported(format!(
                "FIG cannot preserve component override {path}"
            )));
        };
        for (key, field) in fields {
            if matches!(
                key.as_str(),
                "name"
                    | "visible"
                    | "locked"
                    | "mask"
                    | "opacity"
                    | "width"
                    | "height"
                    | "radii"
                    | "cornerRadius"
                    | "smoothing"
                    | "strokes"
                    | "strokeWeights"
                    | "fills"
                    | "effects"
                    | "fontSize"
                    | "text"
                    | "textStyle"
                    | "textRuns"
                    | "layout"
                    | "sizing"
                    | "constraints"
                    | "styleRefs"
                    | "bindings"
                    | "variableModes"
                    | "transform"
                    | "clip"
                    | "booleanOperation"
                    | "maskType"
                    | "points"
                    | "innerRadius"
                    | "arc"
                    | "exportSettings"
                    | "blend"
                    | "fixedToViewport"
                    | "stickyScroll"
                    | "layoutGrids"
            ) {
                object.insert(key.clone(), field.clone());
            }
        }
        serde_json::from_value(value).map_err(|_| {
            Error::Unsupported(format!(
                "FIG cannot preserve executable component override {path}"
            ))
        })
    }

    fn encode_instance_overrides(
        &mut self,
        comp_id: &str,
        overrides: &crate::components::Overrides,
        instance_parent: Option<&Node>,
    ) -> Result<Vec<Value>, Error> {
        let swaps = instance_override_swaps(overrides);
        let mut out = Vec::new();
        for (path, fields) in overrides {
            let (guids, target) = self
                .resolve_override_guid_path(comp_id, path, &swaps)
                .ok_or_else(|| {
                    Error::Unsupported(format!("FIG cannot locate component override {path}"))
                })?;
            let scratch = self.override_scratch(target, fields, path)?;
            let unsupported = |key: &str| {
                Error::Unsupported(format!(
                    "FIG cannot preserve component override {path}.{key}"
                ))
            };
            let mut ov = Map::new();
            ov.insert("guidPath".into(), json!({ "guids": guids }));
            let has_text = ["text", "fontSize", "textStyle", "textRuns"]
                .iter()
                .any(|key| fields.contains_key(*key));
            let has_layout = ["layout", "sizing", "constraints"]
                .iter()
                .any(|key| fields.contains_key(*key));
            for (key, value) in fields {
                match key.as_str() {
                    "name" => {
                        let name = value.as_str().ok_or_else(|| unsupported(key))?;
                        ov.insert("name".into(), json!(name));
                    }
                    "visible" | "locked" | "mask" => {
                        let flag = value.as_bool().ok_or_else(|| unsupported(key))?;
                        ov.insert(key.clone(), json!(flag));
                    }
                    "constrainProportions" => {
                        let flag = value.as_bool().ok_or_else(|| unsupported(key))?;
                        ov.insert("proportionsConstrained".into(), json!(flag));
                    }
                    "opacity" => {
                        let opacity = value
                            .as_f64()
                            .filter(|opacity| opacity.is_finite() && (0. ..=1.).contains(opacity))
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("opacity".into(), json!(opacity));
                    }
                    "width" | "height" => {
                        let axis = value
                            .as_f64()
                            .filter(|axis| axis.is_finite() && *axis > 0. && *axis <= 1e7)
                            .ok_or_else(|| unsupported(key))?;
                        let mut size = ov
                            .get("size")
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        size.insert(
                            if key == "width" {
                                "x".into()
                            } else {
                                "y".into()
                            },
                            json!(axis),
                        );
                        ov.insert("size".into(), Value::Object(size));
                    }
                    "radii" => {
                        let radii: [f64; 4] =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        if radii
                            .iter()
                            .any(|radius| !radius.is_finite() || *radius < 0. || *radius > 1e7)
                        {
                            return Err(unsupported(key));
                        }
                        for (name, index) in OVERRIDE_CORNER_KEYS {
                            ov.insert((*name).into(), json!(radii[index]));
                        }
                    }
                    "cornerRadius" => {
                        let radius = value
                            .as_f64()
                            .filter(|radius| radius.is_finite() && (0. ..=1e7).contains(radius))
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("cornerRadius".into(), json!(radius));
                    }
                    "smoothing" => {
                        let smoothing = value
                            .as_f64()
                            .filter(|smoothing| {
                                smoothing.is_finite() && (0. ..=1.).contains(smoothing)
                            })
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("cornerSmoothing".into(), json!(smoothing));
                    }
                    "fills" => {
                        let mut paints = Vec::new();
                        for (index, fill) in scratch.fills.iter().enumerate() {
                            let bound = scratch
                                .bindings
                                .get(&format!("fills.{index}.color"))
                                .or_else(|| {
                                    (index == 0).then(|| scratch.bindings.get("fill")).flatten()
                                })
                                .map(String::as_str);
                            paints.push(self.encode_paint(fill, bound)?);
                        }
                        ov.insert("fillPaints".into(), Value::Array(paints));
                    }
                    "strokes" | "strokeWeights" => {
                        self.encode_stroke_fields(&scratch, path, false, &mut ov)?;
                    }
                    "effects" => {
                        let effects = scratch
                            .effects
                            .iter()
                            .map(|effect| {
                                self.encode_effect(effect, Some([scratch.width, scratch.height]))
                            })
                            .collect::<Result<Vec<_>, _>>()?;
                        ov.insert("effects".into(), Value::Array(effects));
                    }
                    "fontSize" | "text" | "textStyle" | "textRuns" if has_text => {}
                    "layout" | "sizing" | "constraints" if has_layout => {}
                    "styleRefs" => {
                        let refs: BTreeMap<String, String> =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        self.encode_override_styles(target, &refs, path, &mut ov)?;
                    }
                    "bindings" => {
                        let bindings: BTreeMap<String, String> =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        let mut bound = target.clone();
                        bound.bindings = bindings;
                        self.encode_variable_bindings(&bound, &mut ov);
                        if !ov.contains_key("variableConsumptionMap") {
                            return Err(unsupported(key));
                        }
                    }
                    "variableModes" => {
                        let modes: BTreeMap<String, String> =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        let mut bound = target.clone();
                        bound.variable_modes = modes;
                        self.encode_variable_modes(&bound, &mut ov);
                        if !ov.contains_key("variableModeBySetMap") {
                            return Err(unsupported(key));
                        }
                    }
                    "propertyValues" => {
                        let assignments =
                            self.encode_override_property_values(target, value, path)?;
                        ov.insert("componentPropAssignments".into(), Value::Array(assignments));
                    }
                    "transform" => {
                        let m = scratch.transform.0;
                        if m.iter().any(|v| !v.is_finite() || v.abs() > 1e7) {
                            return Err(unsupported(key));
                        }
                        ov.insert(
                            "transform".into(),
                            json!({
                                "m00": m[0], "m01": m[2], "m02": m[4],
                                "m10": m[1], "m11": m[3], "m12": m[5],
                            }),
                        );
                    }
                    "clip" => {
                        ov.insert("frameMaskDisabled".into(), json!(!scratch.clip));
                    }
                    "booleanOperation" => {
                        let operation = match value.as_str() {
                            Some("union") => "UNION",
                            Some("intersect") => "INTERSECT",
                            Some("subtract") => "SUBTRACT",
                            Some("exclude") => "XOR",
                            _ => return Err(unsupported(key)),
                        };
                        ov.insert("booleanOperation".into(), json!(operation));
                    }
                    "maskType" => {
                        let mask = match value.as_str() {
                            Some("alpha") => "ALPHA",
                            Some("outline") => "OUTLINE",
                            Some("luminance") => "LUMINANCE",
                            _ => return Err(unsupported(key)),
                        };
                        ov.insert("maskType".into(), json!(mask));
                    }
                    "points" => {
                        let points = value
                            .as_u64()
                            .filter(|points| (3..=128).contains(points))
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("count".into(), json!(points));
                    }
                    "innerRadius" => {
                        let radius = value
                            .as_f64()
                            .filter(|radius| radius.is_finite() && (0. ..=1.).contains(radius))
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("starInnerScale".into(), json!(radius));
                    }
                    "arc" => {
                        let arc: crate::scene::EllipseArc =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        ov.insert(
                            "arcData".into(),
                            json!({
                                "startingAngle": arc.start_angle,
                                "endingAngle": arc.start_angle + arc.sweep_angle,
                                "innerRadius": arc.inner_radius,
                            }),
                        );
                    }
                    "exportSettings" => {
                        let settings: Vec<crate::scene::ExportSetting> =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        let mut encoded = Vec::new();
                        for setting in &settings {
                            let image_type = match setting.format.to_ascii_lowercase().as_str() {
                                "png" => "PNG",
                                "jpg" | "jpeg" => "JPG",
                                "svg" => "SVG",
                                "pdf" | "pdf-vector" => "PDF",
                                _ => return Err(unsupported(key)),
                            };
                            let mut entry = json!({
                                "imageType": image_type,
                                "constraint": { "type": "CONTENT_SCALE", "value": setting.scale },
                            });
                            if !setting.suffix.is_empty() {
                                entry["suffix"] = json!(setting.suffix);
                            }
                            encoded.push(entry);
                        }
                        ov.insert("exportSettings".into(), Value::Array(encoded));
                    }
                    "blend" => {
                        let mode = match scratch.blend.as_str() {
                            "pass-through" => "PASS_THROUGH".to_string(),
                            other if crate::blend::valid_mode(other) => {
                                other.to_ascii_uppercase().replace('-', "_")
                            }
                            _ => return Err(unsupported(key)),
                        };
                        ov.insert("blendMode".into(), json!(mode));
                    }
                    "fixedToViewport" => {
                        let fixed = value.as_bool().ok_or_else(|| unsupported(key))?;
                        ov.insert(
                            "scrollBehavior".into(),
                            json!(if fixed {
                                "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"
                            } else {
                                "SCROLLS"
                            }),
                        );
                    }
                    "stickyScroll" => {
                        let sticky = value.as_bool().ok_or_else(|| unsupported(key))?;
                        ov.insert(
                            "scrollBehavior".into(),
                            json!(if sticky { "STICKY_SCROLLS" } else { "SCROLLS" }),
                        );
                    }
                    "layoutGrids" => {
                        self.encode_override_layout_grids(&scratch, &mut ov)?;
                    }
                    "swapComponent" => {
                        let id = value.as_str().ok_or_else(|| unsupported(key))?;
                        let gid = self
                            .node_guids
                            .get(id)
                            .copied()
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("overriddenSymbolID".into(), guid_json(gid));
                    }
                    other => return Err(unsupported(other)),
                }
            }
            if has_text {
                if target.kind != "text" {
                    return Err(unsupported("textStyle"));
                }
                self.encode_text_fields(&scratch, &mut ov)?;
                let scratch_style = scratch.text_style.as_deref().cloned().unwrap_or_default();
                let target_style = target.text_style.as_deref().cloned().unwrap_or_default();
                if scratch_style.wrap_style != target_style.wrap_style
                    && !ov.contains_key("textWrapStyle")
                {
                    ov.insert("textWrapStyle".into(), json!("AUTO"));
                }
                if scratch_style.text_case != target_style.text_case && !ov.contains_key("textCase")
                {
                    ov.insert("textCase".into(), json!("ORIGINAL"));
                }
                if scratch_style.truncation != target_style.truncation
                    && !ov.contains_key("textTruncation")
                {
                    ov.insert("textTruncation".into(), json!("DISABLED"));
                }
                // Omitting maxLines means "inherit the component cap". An
                // explicit clear must be distinguishable from inheritance.
                if scratch_style.max_lines.is_none()
                    && target_style.max_lines.is_some()
                    && scratch_style.truncation == target_style.truncation
                    && !ov.contains_key("maxLines")
                {
                    ov.insert("maxLines".into(), json!(0));
                }
            }
            if has_layout {
                // Root sizing/positioning depends on the instance's real parent
                // layout, not on where the main component happens to live.
                let parent = if path == "$root" {
                    instance_parent
                } else {
                    self.component_parents.get(target.id.as_str()).copied()
                };
                self.encode_layout_and_sizing(&target.id, &scratch, parent, &mut ov);
                if fields.contains_key("layout") && scratch.layout.is_none() {
                    ov.insert("stackMode".into(), json!("NONE"));
                }
                // Root overrides are laid out by the instance's real parent,
                // not by the main component's page position. Point the record
                // at that parent so fill/grow sizing resolves.
                if path == "$root"
                    && let Some(parent) = instance_parent
                    && let Some(parent_gid) = self.node_guids.get(&parent.id)
                {
                    ov.insert(
                        "parentIndex".into(),
                        json!({ "guid": guid_json(*parent_gid), "position": "!" }),
                    );
                }
            }
            if ov.len() > 1 {
                out.push(Value::Object(ov));
            }
        }
        Ok(out)
    }

    fn encode_override_styles(
        &self,
        target: &Node,
        refs: &BTreeMap<String, String>,
        path: &str,
        out: &mut Map<String, Value>,
    ) -> Result<(), Error> {
        for (field, id_key, link_key) in [
            ("fills", "styleIdForFill", "inheritFillStyleID"),
            ("strokes", "styleIdForStrokeFill", "inheritStrokeStyleID"),
            ("effects", "styleIdForEffect", "inheritEffectStyleID"),
            ("textStyle", "styleIdForText", "inheritTextStyleID"),
        ] {
            let Some(id) = refs.get(field) else {
                if target.style_refs.contains_key(field) {
                    // A removed style reference detaches the template style.
                    // `styleIdFor*` is a StyleId record; `inherit*` is a bare GUID.
                    out.insert(id_key.into(), json!({ "guid": guid_json((0, 0)) }));
                    out.insert(link_key.into(), guid_json((0, 0)));
                    if field == "strokes" {
                        out.insert("inheritFillStyleIDForStroke".into(), guid_json((0, 0)));
                    }
                }
                continue;
            };
            let Some(parts) = self.style_parts.get(id) else {
                return Err(Error::Unsupported(format!(
                    "FIG cannot preserve component override {path}.{field} style"
                )));
            };
            let gid = match field {
                "fills" => parts.fill,
                "strokes" => parts.stroke.or(parts.fill),
                "effects" => parts.effect,
                "textStyle" => parts.text,
                _ => None,
            }
            .ok_or_else(|| {
                Error::Unsupported(format!(
                    "FIG cannot preserve component override {path}.{field} style"
                ))
            })?;
            out.insert(id_key.into(), json!({ "guid": guid_json(gid) }));
            out.insert(link_key.into(), guid_json(gid));
            if field == "strokes" {
                out.insert("inheritFillStyleIDForStroke".into(), guid_json(gid));
            }
            if field == "fills" && !refs.contains_key("effects") {
                if let Some(effect) = parts.effect {
                    out.insert("inheritEffectStyleID".into(), guid_json(effect));
                    out.insert(
                        "styleIdForEffect".into(),
                        json!({ "guid": guid_json(effect) }),
                    );
                }
            }
        }
        Ok(())
    }

    fn encode_override_property_values(
        &self,
        target: &Node,
        value: &Value,
        path: &str,
    ) -> Result<Vec<Value>, Error> {
        let values = value.as_object().ok_or_else(|| {
            Error::Unsupported(format!(
                "FIG cannot preserve component override {path}.propertyValues"
            ))
        })?;
        let component_id = target
            .instance
            .as_ref()
            .map(|instance| instance.component_id.clone())
            .unwrap_or_else(|| target.id.clone());
        let Some(component) = self
            .doc
            .nodes
            .get(&component_id)
            .and_then(|node| node.component.as_ref())
        else {
            return Err(Error::Unsupported(format!(
                "FIG cannot preserve component override {path}.propertyValues"
            )));
        };
        let mut out = Vec::new();
        for (prop_id, literal) in values {
            let Some(property) = component.properties.get(prop_id) else {
                return Err(Error::Unsupported(format!(
                    "FIG cannot preserve component override {path}.propertyValues.{prop_id}"
                )));
            };
            let Some(&guid) = self
                .prop_guids
                .get(&(component_id.clone(), prop_id.clone()))
            else {
                return Err(Error::Unsupported(format!(
                    "FIG cannot preserve component override {path}.propertyValues.{prop_id}"
                )));
            };
            let assignment = match property.kind {
                crate::components::PropertyKind::Boolean => {
                    json!({ "defID": guid_json(guid), "value": { "boolValue": literal.as_bool().ok_or_else(|| Error::Unsupported(format!("FIG cannot preserve component override {path}.propertyValues.{prop_id}")))? } })
                }
                crate::components::PropertyKind::Text => {
                    json!({ "defID": guid_json(guid), "value": { "textValue": { "characters": literal.as_str().ok_or_else(|| Error::Unsupported(format!("FIG cannot preserve component override {path}.propertyValues.{prop_id}")))? } } })
                }
                crate::components::PropertyKind::InstanceSwap => {
                    let swapped = literal.as_str().ok_or_else(|| {
                        Error::Unsupported(format!(
                            "FIG cannot preserve component override {path}.propertyValues.{prop_id}"
                        ))
                    })?;
                    let swapped_guid = self.node_guids.get(swapped).copied().ok_or_else(|| {
                        Error::Unsupported(format!(
                            "FIG cannot preserve component override {path}.propertyValues.{prop_id}"
                        ))
                    })?;
                    json!({ "defID": guid_json(guid), "value": { "guidValue": guid_json(swapped_guid) } })
                }
            };
            out.push(assignment);
        }
        Ok(out)
    }

    fn encode_override_layout_grids(
        &mut self,
        scratch: &Node,
        out: &mut Map<String, Value>,
    ) -> Result<(), Error> {
        let mut all_grids = Vec::new();
        if let Some(grid) = &scratch.layout_grid {
            all_grids.push((**grid).clone());
        }
        all_grids.extend(scratch.layout_grids.iter().cloned());
        let mut encoded = Vec::new();
        for grid in &all_grids {
            let rgba = parse_color_rgba(self.doc, &grid.color)?;
            let align = match grid.alignment.as_deref() {
                Some("start") => "MIN",
                Some("center") => "CENTER",
                Some("end") => "MAX",
                _ => "STRETCH",
            };
            encoded.push(json!({
                "pattern": if grid.axis == "uniform" { "GRID" } else { "STRIPES" },
                "axis": if grid.axis == "row" { "Y" } else { "X" },
                "type": align,
                "visible": grid.visible,
                "numSections": if grid.count == 0 { 0x7fff_ffff_i64 } else { grid.count as i64 },
                "gutterSize": grid.gutter,
                "offset": grid.margin,
                "sectionSize": grid.section_size.unwrap_or(8.),
                "color": color_json([rgba[0], rgba[1], rgba[2], (rgba[3] * grid.opacity).clamp(0., 1.)]),
            }));
        }
        out.insert("layoutGrids".into(), Value::Array(encoded));
        Ok(())
    }

    fn encode_prototype_interactions(
        &mut self,
        interactions: &[Interaction],
    ) -> Result<Vec<Value>, Error> {
        let mut out = Vec::new();
        for inter in interactions {
            if !synthesized_end_actions(inter) {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve this prototype end action".into(),
                ));
            }
            if inter.trigger == "key" && inter.key.is_none() {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve a key trigger without a key".into(),
                ));
            }
            let (itype, maintained) = match inter.trigger.as_str() {
                "click" => ("ON_CLICK", false),
                "hover" => ("MOUSE_ENTER", false),
                "leave" => ("MOUSE_LEAVE", false),
                "after-delay" => ("AFTER_TIMEOUT", false),
                "while-hovering" => ("ON_HOVER", true),
                "while-pressing" => ("ON_PRESS", true),
                "mouse-down" => ("MOUSE_DOWN", false),
                "mouse-up" => ("MOUSE_UP", false),
                "drag" => ("DRAG", false),
                "key" => ("ON_KEY_DOWN", false),
                trigger => {
                    return Err(Error::Unsupported(format!(
                        "FIG export cannot preserve {trigger} trigger"
                    )));
                }
            };
            let mut event = Map::new();
            event.insert("interactionType".into(), json!(itype));
            if maintained {
                event.insert("interactionMaintained".into(), json!(true));
            }
            if inter.trigger == "key"
                && let Some(key) = inter.key.as_deref()
            {
                let code = fig_key_code(key).ok_or_else(|| {
                    Error::Unsupported("FIG export cannot preserve this key".into())
                })?;
                let gamepad = key.starts_with("Gamepad:");
                event.insert(
                    "keyTrigger".into(),
                    json!({
                        "triggerDevice": if gamepad { "GAMEPAD" } else { "KEYBOARD" },
                        "keyCodes": [code],
                    }),
                );
            }
            if inter.trigger == "after-delay" {
                event.insert(
                    "transitionTimeout".into(),
                    json!(inter.delay_ms as f64 / 1000.0),
                );
            }
            let mut actions = self.prototype_actions(&inter.actions)?;
            if actions.is_empty() {
                continue;
            }
            if let Some(guard) = &inter.condition {
                // The wire representation adds an if and three expression
                // nodes. Report an unrepresentable guard before encoding it.
                let mut nodes = 4;
                crate::prototype_logic::validate_actions(self.doc, &inter.actions, 1, &mut nodes)
                    .map_err(|message| Error::Unsupported(format!("FIG prototype guard: {message}")))?;
                let expr = Expr::Binary {
                    op: "eq".into(),
                    left: Box::new(Expr::Variable {
                        id: guard.variable.clone(),
                    }),
                    right: Box::new(Expr::Literal {
                        value: guard.equals.clone(),
                    }),
                };
                actions = vec![
                    json!({ "connectionType": "CONDITIONAL", "conditionalActions": [{
                    "condition": self.prototype_expr(&expr)?, "actions": actions
                }] }),
                ];
            }
            let igid = self.alloc_guid(2);
            out.push(json!({
                "id": guid_json(igid),
                "event": Value::Object(event),
                "actions": actions,
            }));
        }
        Ok(out)
    }

    fn prototype_actions(&self, actions: &[Action]) -> Result<Vec<Value>, Error> {
        actions.iter().map(|action| {
            if action.kind == "if" {
                let expr = action.expression.as_ref()
                    .ok_or_else(|| Error::Malformed("Missing prototype branch condition".into()))?;
                let mut blocks = vec![json!({
                    "condition": self.prototype_expr(expr)?,
                    "actions": self.prototype_actions(action.then_actions.as_deref().unwrap_or_default())?
                })];
                if let Some(alternative) = action.else_actions.as_deref().filter(|a| !a.is_empty()) {
                    blocks.push(json!({ "actions": self.prototype_actions(alternative)? }));
                }
                Ok(json!({ "connectionType": "CONDITIONAL", "conditionalActions": blocks }))
            } else {
                self.encode_prototype_action(action)
                    .ok_or_else(|| Error::Unsupported(format!("FIG export cannot preserve {} prototype action", action.kind)))
            }
        }).collect()
    }

    fn prototype_expr(&self, expr: &Expr) -> Result<Value, Error> {
        let invalid =
            || Error::Unsupported("FIG export cannot preserve prototype expression".into());
        let (function, resolved, arguments) = match expr {
            Expr::Literal { value } => return prototype_literal(value).ok_or_else(invalid),
            Expr::Variable { id } => {
                let guid = self.var_guids.get(id).ok_or_else(invalid)?;
                let variable = self
                    .doc
                    .design_system
                    .as_ref()
                    .and_then(|s| s.variables.get(id))
                    .ok_or_else(invalid)?;
                let resolved = match variable.kind.as_str() {
                    "number" => "FLOAT",
                    "string" => "STRING",
                    "boolean" => "BOOLEAN",
                    "color" => "COLOR",
                    _ => return Err(invalid()),
                };
                return Ok(
                    json!({ "dataType": "ALIAS", "resolvedDataType": resolved, "value": { "alias": { "guid": guid_json(*guid) } } }),
                );
            }
            Expr::Unary { op, arg } => {
                let (name, kind) = match op.as_str() {
                    "not" => ("NOT", "BOOLEAN"),
                    "negate" => ("NEGATE", "FLOAT"),
                    "stringify" => ("STRINGIFY", "STRING"),
                    _ => return Err(invalid()),
                };
                (name, kind, vec![self.prototype_expr(arg)?])
            }
            Expr::Binary { op, left, right } => {
                let (name, kind) = match op.as_str() {
                    "add" => ("ADDITION", "FLOAT"),
                    "concat" => ("ADDITION", "STRING"),
                    "subtract" => ("SUBTRACTION", "FLOAT"),
                    "multiply" => ("MULTIPLY", "FLOAT"),
                    "divide" => ("DIVIDE", "FLOAT"),
                    "eq" => ("EQUALS", "BOOLEAN"),
                    "ne" => ("NOT_EQUAL", "BOOLEAN"),
                    "lt" => ("LESS_THAN", "BOOLEAN"),
                    "lte" => ("LESS_THAN_OR_EQUAL", "BOOLEAN"),
                    "gt" => ("GREATER_THAN", "BOOLEAN"),
                    "gte" => ("GREATER_THAN_OR_EQUAL", "BOOLEAN"),
                    "and" => ("AND", "BOOLEAN"),
                    "or" => ("OR", "BOOLEAN"),
                    _ => return Err(invalid()),
                };
                (
                    name,
                    kind,
                    vec![self.prototype_expr(left)?, self.prototype_expr(right)?],
                )
            }
            Expr::Ternary {
                cond,
                then_expr,
                else_expr,
            } => {
                let then_v = self.prototype_expr(then_expr)?;
                let kind = then_v
                    .get("resolvedDataType")
                    .and_then(Value::as_str)
                    .unwrap_or("STRING");
                let kind = match kind {
                    "FLOAT" => "FLOAT",
                    "BOOLEAN" => "BOOLEAN",
                    "COLOR" => "COLOR",
                    _ => "STRING",
                };
                (
                    "TERNARY",
                    kind,
                    vec![
                        self.prototype_expr(cond)?,
                        then_v,
                        self.prototype_expr(else_expr)?,
                    ],
                )
            }
        };
        Ok(
            json!({ "dataType": "EXPRESSION", "resolvedDataType": resolved, "value": {
            "expressionValue": { "expressionFunction": function, "expressionArguments": arguments }
        } }),
        )
    }

    fn encode_prototype_action(&self, a: &Action) -> Option<Value> {
        let mut m = Map::new();
        match a.kind.as_str() {
            "navigate" | "overlay" | "swap-overlay" | "change-to" | "scroll-to" => {
                let target_gid = *self.node_guids.get(a.target.as_deref()?)?;
                m.insert("connectionType".into(), json!("INTERNAL_NODE"));
                let nav = match a.kind.as_str() {
                    "overlay" => "OVERLAY",
                    "swap-overlay" => "SWAP",
                    "change-to" => "SWAP_STATE",
                    "scroll-to" => "SCROLL_TO",
                    _ => "NAVIGATE",
                };
                m.insert("navigationType".into(), json!(nav));
                m.insert("transitionNodeID".into(), guid_json(target_gid));
                if !self.apply_transition_fields(a, &mut m) {
                    return None;
                }
                if let Some(pos) = &a.overlay_position {
                    // The wire schema only carries a manual relative offset.
                    // Preset origins, scrim color/opacity and click-outside
                    // close have no representable field: fail closed instead
                    // of silently exporting a centered default overlay.
                    let extras = pos.padding != 0.
                        || pos.background_color.is_some()
                        || pos.background_opacity.is_some()
                        || pos.close_on_outside_click.is_some();
                    if extras || pos.origin != "manual" {
                        return None;
                    }
                    let (Some(x), Some(y)) = (pos.x, pos.y) else {
                        return None;
                    };
                    if !x.is_finite() || !y.is_finite() {
                        return None;
                    }
                    m.insert("overlayRelativePosition".into(), json!({ "x": x, "y": y }));
                }
            }
            "back" => {
                m.insert("connectionType".into(), json!("BACK"));
                if !self.apply_transition_fields(a, &mut m) {
                    return None;
                }
            }
            "close-overlay" => {
                m.insert("connectionType".into(), json!("CLOSE"));
            }
            "open-link" => {
                m.insert("connectionType".into(), json!("URL"));
                m.insert("connectionURL".into(), json!(a.url.as_deref()?));
                if let Some(new_tab) = a.open_in_new_tab {
                    m.insert("openUrlInNewTab".into(), json!(new_tab));
                }
            }
            "media" => {
                m.insert("connectionType".into(), json!("UPDATE_MEDIA_RUNTIME"));
                if let Some(t) = a.target.as_deref()
                    && let Some(&tgid) = self.node_guids.get(t)
                {
                    m.insert("transitionNodeID".into(), guid_json(tgid));
                }
                let cmd = match a.media_action.as_deref().unwrap_or("play") {
                    "pause" => "PAUSE",
                    "stop" => "STOP",
                    "toggle" => "TOGGLE_PLAY_PAUSE",
                    "mute" => "MUTE",
                    "unmute" => "UNMUTE",
                    "toggle-mute" => "TOGGLE_MUTE_UNMUTE",
                    "forward" => "SKIP_FORWARD",
                    "rewind" => "SKIP_BACKWARD",
                    "seek" => "SKIP_TO",
                    "play" => "PLAY",
                    _ => return None,
                };
                m.insert("mediaAction".into(), json!(cmd));
                if let Some(by) = a.media_skip_by_amount {
                    m.insert("mediaSkipByAmount".into(), json!(by));
                }
                if let Some(to) = a.media_skip_to_time {
                    m.insert("mediaSkipToTime".into(), json!(to));
                }
            }
            "set-variable" => {
                let var_id = a
                    .target_variable
                    .as_deref()
                    .or_else(|| a.target_variable_data.as_ref()?.get("id")?.as_str())
                    .or(a.target.as_deref());
                let mode = a
                    .target_variable_mode_id
                    .as_deref()
                    .or_else(|| a.target_variable_data.as_ref()?.get("modeId")?.as_str());
                if var_id.is_none()
                    && let Some(col_id) = a
                        .target_variable_set_id
                        .as_deref()
                        .or(a.target_variable_set_key.as_deref())
                    && let Some(mode) = mode
                    && let (Some(&cgid), Some(&mgid)) = (
                        self.var_col_guids.get(col_id),
                        self.var_mode_guids
                            .get(&(col_id.to_string(), mode.to_string())),
                    )
                {
                    m.insert("connectionType".into(), json!("SET_VARIABLE_MODE"));
                    m.insert(
                        "targetVariableSetID".into(),
                        json!({ "guid": guid_json(cgid) }),
                    );
                    m.insert("targetVariableModeID".into(), guid_json(mgid));
                } else if let Some(vid) = var_id
                    && let Some(&vgid) = self.var_guids.get(vid)
                {
                    m.insert("connectionType".into(), json!("SET_VARIABLE"));
                    m.insert("targetVariableID".into(), guid_json(vgid));
                    if let Some(mode) = mode {
                        let variable = self.doc.design_system.as_ref()?.variables.get(vid)?;
                        let mode_guid = self
                            .var_mode_guids
                            .get(&(variable.collection.clone(), mode.to_owned()))?;
                        m.insert("targetVariableModeID".into(), guid_json(*mode_guid));
                    }
                    let vdata = if let Some(expr) = &a.expression {
                        self.prototype_expr(expr).ok()?
                    } else {
                        let value = a.value.as_ref()?;
                        let variable = self.doc.design_system.as_ref()?.variables.get(vid)?;
                        if variable.kind == "color"
                            && let Some(color) = value.as_str()
                        {
                            json!({
                                "dataType": "COLOR",
                                "resolvedDataType": "COLOR",
                                "value": { "colorValue": color_json(parse_color_rgba(self.doc, color).ok()?) },
                            })
                        } else {
                            prototype_literal(value)?
                        }
                    };
                    m.insert("targetVariableData".into(), vdata);
                } else {
                    return None;
                }
            }
            _ => return None,
        }
        Some(Value::Object(m))
    }

    /// Writes the representable transition fields. Returns false when the
    /// authored easing has no wire representation (for example a custom
    /// `cubic-bezier(...)`), so the caller can report `Unsupported` instead of
    /// degrading it to linear.
    fn apply_transition_fields(&self, a: &Action, m: &mut Map<String, Value>) -> bool {
        let ttype = match a.transition_style.as_deref() {
            Some("none") => "INSTANT_TRANSITION",
            Some("dissolve") => "DISSOLVE",
            Some("slide-left") => "SLIDE_FROM_LEFT",
            Some("slide-right") => "SLIDE_FROM_RIGHT",
            Some("slide-top") => "SLIDE_FROM_TOP",
            Some("slide-bottom") => "SLIDE_FROM_BOTTOM",
            _ if a.duration_ms == 0 && a.transition_should_smart_animate != Some(true) => {
                "INSTANT_TRANSITION"
            }
            _ => "SMART_ANIMATE",
        };
        m.insert("transitionType".into(), json!(ttype));
        m.insert(
            "transitionDuration".into(),
            json!(a.duration_ms as f64 / 1000.0),
        );
        let easing = match a.easing_curve.as_deref() {
            Some("ease-in") => "IN_CUBIC",
            Some("ease-out") => "OUT_CUBIC",
            Some("ease-in-out") => "INOUT_CUBIC",
            Some("spring") => "SPRING",
            Some("linear") | None => "LINEAR",
            Some(_) => return false,
        };
        m.insert("easingType".into(), json!(easing));
        if let Some(flag) = a.transition_preserve_scroll {
            m.insert("transitionPreserveScroll".into(), json!(flag));
        }
        if let Some(flag) = a.transition_reset_scroll_position {
            m.insert("transitionResetScrollPosition".into(), json!(flag));
        }
        if let Some(flag) = a.transition_reset_interactive_components {
            m.insert("transitionResetInteractiveComponents".into(), json!(flag));
        }
        if let Some(flag) = a.transition_should_smart_animate {
            m.insert("transitionShouldSmartAnimate".into(), json!(flag));
        }
        true
    }
}

fn track_size_json(track: GridTrack) -> Value {
    match track {
        GridTrack::Fixed { value } => json!({
            "minSizing": { "type": "FIXED", "value": value },
            "maxSizing": { "type": "FIXED", "value": value },
        }),
        GridTrack::Flex { value } => json!({
            "minSizing": { "type": "FLEX", "value": value },
            "maxSizing": { "type": "FLEX", "value": value },
        }),
        GridTrack::Hug => json!({
            "minSizing": { "type": "HUG", "value": 0.0 },
            "maxSizing": { "type": "HUG", "value": 0.0 },
        }),
    }
}

// Leave normal exports on the scan path. Use counts already maintained by the
// document: counting only exported nodes here would add work to the cold path.
fn should_index_fig_annotations(review_count: usize, node_count: usize) -> bool {
    review_count >= 1024 && node_count >= 2048
}

/// Borrowed FIG-only index. Insertion in document order retains the wire order.
#[derive(Default)]
struct FigAnnotationIndex<'a> {
    nodes: HashMap<&'a str, Vec<&'a crate::reviews::Review>>,
    pages: HashMap<&'a str, Vec<&'a crate::reviews::Review>>,
}

impl<'a> FigAnnotationIndex<'a> {
    fn new(reviews: &'a [crate::reviews::Review]) -> Self {
        let mut index = Self::default();
        for review in reviews.iter().filter(|r| r.kind == "annotation") {
            if let Some(node) = review.node_id.as_deref() {
                index.nodes.entry(node).or_default().push(review);
            } else {
                index
                    .pages
                    .entry(review.page_id.as_str())
                    .or_default()
                    .push(review);
            }
        }
        index
    }

    fn node(&self, id: &str) -> Vec<Value> {
        Self::encode(&self.nodes, id)
    }

    fn page(&self, id: &str) -> Vec<Value> {
        Self::encode(&self.pages, id)
    }

    fn encode(entries: &HashMap<&str, Vec<&crate::reviews::Review>>, id: &str) -> Vec<Value> {
        if entries.is_empty() {
            return Vec::new();
        }
        entries.get(id).map_or_else(Vec::new, |reviews| {
            reviews
                .iter()
                .copied()
                .filter_map(encode_fig_annotation)
                .collect()
        })
    }
}

fn encode_fig_annotations(
    doc: &Document,
    page_id: Option<&str>,
    node_id: Option<&str>,
) -> Vec<Value> {
    if doc.reviews.is_empty() {
        return Vec::new();
    }
    doc.reviews
        .iter()
        .filter(|review| {
            review.kind == "annotation"
                && match (page_id, node_id) {
                    (_, Some(nid)) => review.node_id.as_deref() == Some(nid),
                    (Some(pid), None) => review.node_id.is_none() && review.page_id == pid,
                    (None, None) => false,
                }
        })
        .filter_map(encode_fig_annotation)
        .collect()
}

fn encode_fig_annotation(review: &crate::reviews::Review) -> Option<Value> {
    let text = review
        .messages
        .iter()
        .map(|m| m.text.trim())
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    if text.is_empty() {
        return None;
    }
    let mut obj = Map::new();
    obj.insert("label".into(), json!(text));
    obj.insert("labelMarkdown".into(), json!(text));
    if let Some(category) = &review.category {
        obj.insert("categoryId".into(), json!(category.id()));
    }
    let props = if !review.properties.is_empty() {
        &review.properties
    } else {
        &review.pinned_properties
    };
    if !props.is_empty() {
        obj.insert(
            "properties".into(),
            Value::Array(props.iter().map(|prop| json!({ "type": prop })).collect()),
        );
    }
    if review.resolved {
        obj.insert("resolved".into(), json!(true));
    }
    Some(Value::Object(obj))
}

#[cfg(test)]
#[test]
fn fig_annotation_index_keeps_wire_order_and_distinct_node_and_page_targets() {
    use crate::reviews::Review;
    let fixture = |id: &str, kind: &str, node_id: Option<&str>, page_id: &str, text: &str| {
        serde_json::from_value::<Review>(json!({
            "id": id, "kind": kind, "position": {"x": 0, "y": 0},
            "nodeId": node_id, "pageId": page_id, "resolved": true,
            "pinnedProperties": ["width"],
            "messages": [{"id": format!("{id}-m"), "author": "Fixture", "text": text, "createdAt": 1}]
        })).unwrap()
    };
    let reviews = vec![
        fixture(
            "n1",
            "annotation",
            Some("🗎/page"),
            "previous-page",
            " First ",
        ),
        fixture(
            "skip",
            "comment",
            Some("🗎/page"),
            "🗎/page",
            "not an annotation",
        ),
        fixture("p1", "annotation", None, "🗎/page", "on page"),
        fixture("n2", "annotation", Some("🗎/page"), "🗎/page", "second"),
        fixture("blank", "annotation", None, "blank", "   "),
        fixture("p2", "annotation", None, "__proto__", "other page"),
    ];
    let result = FigAnnotationIndex::new(&reviews);
    let wire = |label: &str| {
        json!({
            "label": label, "labelMarkdown": label, "resolved": true,
            "properties": [{"type": "width"}]
        })
    };
    assert_eq!(result.node("🗎/page"), vec![wire("First"), wire("second")]);
    assert_eq!(result.page("🗎/page"), vec![wire("on page")]);
    assert_eq!(result.page("__proto__"), vec![wire("other page")]);
    assert!(result.node("__proto__").is_empty());
    assert!(result.page("blank").is_empty());
    assert!(FigAnnotationIndex::new(&[]).page("🗎/page").is_empty());
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39, "id": "d", "name": "Annotation regression",
        "pages": [], "nodes": {}
    }))
    .unwrap();
    doc.reviews = reviews.clone();
    for (page, node, indexed) in [
        (None, Some("🗎/page"), result.node("🗎/page")),
        (Some("🗎/page"), None, result.page("🗎/page")),
        (Some("__proto__"), None, result.page("__proto__")),
        (Some("blank"), None, result.page("blank")),
    ] {
        assert_eq!(encode_fig_annotations(&doc, page, node), indexed);
    }
    doc.reviews.clear();
    assert!(encode_fig_annotations(&doc, None, Some("n")).is_empty());
    assert!(!should_index_fig_annotations(0, usize::MAX));
    assert!(!should_index_fig_annotations(1023, usize::MAX));
    assert!(!should_index_fig_annotations(2000, 2047));
    assert!(should_index_fig_annotations(1024, 2048));
}

fn collect_fig_annotation_categories(doc: &Document) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut push = |cat: &crate::reviews::AnnotationCategory| {
        if seen.insert(cat.id.clone()) {
            out.push(json!({
                "id": cat.id,
                "label": cat.label,
                "color": cat.color,
            }));
        }
    };
    if let Some(system) = &doc.design_system {
        for cat in &system.annotation_categories {
            push(cat);
        }
    }
    for review in &doc.reviews {
        if review.kind == "annotation"
            && let Some(cat) = &review.category
        {
            push(&cat.to_annotation_category());
        }
    }
    out
}

/// Export one page from an owned worker snapshot. Keep authored references:
/// if a dependency lives on another page, validate the scope and report it.
pub fn export_fig_page(doc: Document, page_id: &str) -> Result<Vec<u8>, Error> {
    export_fig_owned(doc, Some(page_id), None).map(|(archive, _, _)| archive)
}

fn pattern_source_ids(node: &Node) -> Vec<String> {
    node.fills
        .iter()
        .chain(node.strokes.iter().map(|stroke| &stroke.paint))
        .filter(|paint| paint.kind == "pattern")
        .filter_map(|paint| paint.source_node_id.clone())
        .filter(|id| !id.is_empty())
        .collect()
}

struct ScopeDependencies {
    nodes: HashSet<String>,
    pattern_roots: Vec<String>,
    component_roots: Vec<String>,
}

fn include_dependency_tree(
    doc: &Document,
    root: &str,
    retained: &mut HashSet<String>,
    added: &mut HashSet<String>,
    scan: &mut Vec<String>,
) {
    let mut stack = vec![root.to_owned()];
    while let Some(id) = stack.pop() {
        if !retained.insert(id.clone()) {
            continue;
        }
        added.insert(id.clone());
        scan.push(id.clone());
        if let Some(node) = doc.nodes.get(&id) {
            stack.extend(node.children.iter().cloned());
        }
    }
}

fn include_dependency_root(
    doc: &Document,
    root: &str,
    retained: &mut HashSet<String>,
    added: &mut HashSet<String>,
    scan: &mut Vec<String>,
    roots: &mut Vec<String>,
    root_set: &mut HashSet<String>,
) {
    if retained.contains(root) || !doc.nodes.contains_key(root) {
        return;
    }
    if root_set.insert(root.to_owned()) {
        roots.push(root.to_owned());
        include_dependency_tree(doc, root, retained, added, scan);
    }
}

fn add_existing_component_ref(doc: &Document, id: &str, refs: &mut BTreeSet<String>) {
    if doc
        .nodes
        .get(id)
        .is_some_and(|node| node.component.is_some())
    {
        refs.insert(id.to_owned());
    }
}

fn collect_component_refs_from_value(doc: &Document, value: &Value, refs: &mut BTreeSet<String>) {
    let mut pending = vec![value];
    while let Some(value) = pending.pop() {
        match value {
            Value::String(id) => add_existing_component_ref(doc, id, refs),
            Value::Array(values) => pending.extend(values),
            Value::Object(map) => pending.extend(map.values()),
            _ => {}
        }
    }
}

fn collect_property_component_refs(
    doc: &Document,
    property: &crate::components::Property,
    refs: &mut BTreeSet<String>,
) {
    collect_component_refs_from_value(doc, &property.default_value, refs);
    for id in &property.preferred_values {
        add_existing_component_ref(doc, id, refs);
    }
}

fn collect_node_component_refs(doc: &Document, node: &Node, refs: &mut BTreeSet<String>) {
    if let Some(instance) = &node.instance {
        add_existing_component_ref(doc, &instance.component_id, refs);
        for fields in instance.overrides.values() {
            if let Some(id) = fields.get("swapComponent").and_then(Value::as_str) {
                add_existing_component_ref(doc, id, refs);
            }
            if let Some(values) = fields.get("propertyValues") {
                collect_component_refs_from_value(doc, values, refs);
            }
        }
        for value in instance.property_values.values() {
            collect_component_refs_from_value(doc, value, refs);
        }
    }
    if let Some(component) = &node.component {
        for property in component.properties.values() {
            collect_property_component_refs(doc, property, refs);
        }
    }
    if node.component_set {
        for property in node.component_set_properties.values() {
            collect_property_component_refs(doc, property, refs);
        }
    }
}

/// Collect every cross-page node required by the exported page: dynamic
/// pattern sources and the component definitions its instances reference
/// (including nested swap/property targets, slots, owning component sets and
/// nested dependencies inside master templates). The traversal is iterative
/// and de-duplicated; unrelated layers on dependency pages stay out.
fn scope_dependencies(
    doc: &Document,
    page_nodes: &HashSet<String>,
) -> Result<ScopeDependencies, Error> {
    let mut retained = page_nodes.clone();
    let mut added: HashSet<String> = HashSet::new();
    let mut pattern_roots: Vec<String> = Vec::new();
    let mut component_roots: Vec<String> = Vec::new();
    let mut pattern_root_set: HashSet<String> = HashSet::new();
    let mut component_root_set: HashSet<String> = HashSet::new();
    let mut scan: Vec<String> = page_nodes.iter().cloned().collect();
    scan.sort();
    let mut scanned: HashSet<String> = HashSet::new();
    let mut cursor = 0usize;
    while cursor < scan.len() {
        export_checkpoint()?;
        let id = scan[cursor].clone();
        cursor += 1;
        if !scanned.insert(id.clone()) {
            continue;
        }
        let Some(node) = doc.nodes.get(&id) else {
            continue;
        };
        for source in pattern_source_ids(node) {
            if retained.contains(&source) {
                continue;
            }
            if !doc.nodes.contains_key(&source) {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve a dynamic pattern whose source layer is missing"
                        .into(),
                ));
            }
            if pattern_root_set.insert(source.clone()) {
                pattern_roots.push(source.clone());
                include_dependency_tree(doc, &source, &mut retained, &mut added, &mut scan);
            }
        }
        let mut component_refs = BTreeSet::new();
        collect_node_component_refs(doc, node, &mut component_refs);
        for component_id in component_refs {
            if retained.contains(&component_id) {
                continue;
            }
            let Some(target) = doc.nodes.get(&component_id) else {
                continue;
            };
            if target.component.is_none() {
                // Let final validation report the missing/removed main component.
                continue;
            }
            let root = crate::components::component_set_of(doc, &component_id)
                .map(|set| set.id.as_str())
                .filter(|set_id| !retained.contains(*set_id))
                .unwrap_or(component_id.as_str());
            include_dependency_root(
                doc,
                root,
                &mut retained,
                &mut added,
                &mut scan,
                &mut component_roots,
                &mut component_root_set,
            );
        }
        if let Some(instance) = &node.instance {
            for roots in instance.slot_contents.values() {
                for root in roots {
                    include_dependency_root(
                        doc,
                        root,
                        &mut retained,
                        &mut added,
                        &mut scan,
                        &mut component_roots,
                        &mut component_root_set,
                    );
                }
            }
        }
        if let Some(origin) = &node.instance_origin {
            include_dependency_root(
                doc,
                &origin.source,
                &mut retained,
                &mut added,
                &mut scan,
                &mut component_roots,
                &mut component_root_set,
            );
        }
    }
    if !added.is_empty() {
        let mut parent: HashMap<&str, &str> = HashMap::new();
        for id in &added {
            if let Some(node) = doc.nodes.get(id) {
                for child in &node.children {
                    if added.contains(child) {
                        parent.insert(child.as_str(), id.as_str());
                    }
                }
            }
        }
        let all_roots: BTreeSet<String> = pattern_roots
            .iter()
            .chain(&component_roots)
            .cloned()
            .collect();
        let nested_root = |root: &str| {
            let mut current = root;
            while let Some(&parent_id) = parent.get(current) {
                if all_roots.contains(parent_id) {
                    return true;
                }
                current = parent_id;
            }
            false
        };
        pattern_roots.retain(|root| !nested_root(root));
        component_roots.retain(|root| !nested_root(root));
        pattern_roots.sort();
        component_roots.sort();
    }
    Ok(ScopeDependencies {
        nodes: added,
        pattern_roots,
        component_roots,
    })
}

fn scope_page(mut doc: Document, page_id: &str) -> Result<Document, Error> {
    export_checkpoint()?;
    doc.validate().map_err(Error::Unsupported)?;
    let page = doc
        .pages
        .iter()
        .find(|page| page.id == page_id)
        .ok_or_else(|| Error::Unsupported("FIG export page missing".into()))?;
    let nodes = page_frame_set(&doc, page);
    let dependencies = scope_dependencies(&doc, &nodes)?;
    let mut retained = nodes.clone();
    retained.extend(dependencies.nodes);
    doc.name = page.name.clone();
    doc.pages.retain(|page| page.id == page_id);
    let mut dependency_pages: Vec<String> = Vec::new();
    for (suffix, name, roots) in [
        (
            "pattern-sources",
            "Pattern sources",
            dependencies.pattern_roots,
        ),
        (
            "component-sources",
            "Component sources",
            dependencies.component_roots,
        ),
    ] {
        if roots.is_empty() {
            continue;
        }
        let mut dependency_page_id = format!("{page_id}:{suffix}");
        let mut attempt = 1u32;
        while doc.nodes.contains_key(&dependency_page_id)
            || doc.pages.iter().any(|page| page.id == dependency_page_id)
        {
            attempt = attempt.saturating_add(1);
            dependency_page_id = format!("{page_id}:{suffix}-{attempt}");
        }
        doc.pages.push(crate::scene::Page {
            guides: Vec::new(),
            variable_modes: BTreeMap::new(),
            id: dependency_page_id.clone(),
            name: name.into(),
            children: roots,
            background: "#ffffff".into(),
        });
        dependency_pages.push(dependency_page_id);
    }
    if !dependency_pages.is_empty() {
        let mut internal_pages: Vec<String> = doc
            .design_system
            .as_ref()
            .and_then(|system| system.sketch_containers.get("figDocument"))
            .and_then(|receipt| receipt.get("internalPages"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|id| *id == page_id)
            .map(str::to_owned)
            .collect();
        internal_pages.extend(dependency_pages);
        let system = doc.design_system.get_or_insert_with(Default::default);
        let receipt = system
            .sketch_containers
            .entry("figDocument".into())
            .or_insert_with(|| json!({"source": "figma"}));
        if !receipt.is_object() {
            *receipt = json!({"source": "figma"});
        }
        if let Some(receipt) = receipt.as_object_mut() {
            receipt.insert("source".into(), json!("figma"));
            receipt.insert("internalPages".into(), json!(internal_pages));
        }
    }
    doc.nodes.retain(|id, _| retained.contains(id));
    doc.reviews.retain(|review| review.page_id == page_id);
    doc.animations.retain(|clip| clip.page_id == page_id);
    if let Some(system) = &mut doc.design_system {
        system.font_sources.retain(|id, _| retained.contains(id));
        if doc.nodes.values().all(|node| node.sketch_data.is_none()) {
            system.sketch_datasets.clear();
        }
    }
    if let Some(proto) = &mut doc.prototype {
        proto.interactions.retain(|id, _| nodes.contains(id));
        if proto
            .start_node
            .as_ref()
            .is_some_and(|id| !nodes.contains(id))
        {
            proto.start_node = None;
        }
        if let Some(flows) = &mut proto.flows {
            flows.retain(|flow| nodes.contains(&flow.start_node));
        }
    }
    export_checkpoint()?;
    doc.validate().map_err(|e| {
        Error::Unsupported(format!(
            "FIG page references content outside its scope: {e}"
        ))
    })?;
    Ok(doc)
}

/// Encode an authored Futureox [`Document`] into a native `.fig` ZIP archive.
pub fn export_fig(doc: &Document) -> Result<Vec<u8>, Error> {
    archive_fig(encode_canvas(doc)?, None)
}

pub(crate) fn export_fig_owned(
    doc: Document,
    page_id: Option<&str>,
    preview_font: Option<&[u8]>,
) -> Result<(Vec<u8>, BTreeSet<String>, BTreeSet<String>), Error> {
    let scoped = if let Some(id) = page_id {
        scope_page(doc, id)?
    } else {
        doc
    };
    finish_fig_owned(scoped, preview_font)
}

fn finish_fig_owned(
    scoped: Document,
    preview_font: Option<&[u8]>,
) -> Result<(Vec<u8>, BTreeSet<String>, BTreeSet<String>), Error> {
    // Finish all authoritative fields and image bytes before handing the
    // disposable, scoped document to the navigation renderer.
    let mut data = encode_canvas(&scoped)?;
    export_checkpoint()?;
    let omitted_preset_formats = std::mem::take(&mut data.omitted_preset_formats);
    let fidelity_notes = std::mem::take(&mut data.fidelity_notes);
    let thumbnail = preview_font.and_then(|font| page_thumbnail(scoped, font));
    Ok((
        archive_fig(data, thumbnail.as_deref())?,
        omitted_preset_formats,
        fidelity_notes,
    ))
}

fn instance_override_swaps(overrides: &crate::components::Overrides) -> BTreeMap<String, String> {
    overrides
        .iter()
        .filter_map(|(path, fields)| {
            fields
                .get("swapComponent")
                .and_then(Value::as_str)
                .map(|id| (path.clone(), id.to_string()))
        })
        .collect()
}

fn find_template_member<'a>(doc: &'a Document, comp_id: &str, key: &str) -> Option<&'a Node> {
    let root = doc.nodes.get(comp_id)?;
    let mut stack: Vec<&str> = root.children.iter().map(String::as_str).collect();
    while let Some(cid) = stack.pop() {
        let child = doc.nodes.get(cid)?;
        if child.component_key.as_deref() == Some(key) || child.id == key {
            return Some(child);
        }
        if child.instance.is_none() {
            stack.extend(child.children.iter().map(String::as_str));
        }
    }
    None
}

fn resolve_override_template<'a>(
    doc: &'a Document,
    root_comp_id: &str,
    key_path: &str,
    swaps: &BTreeMap<String, String>,
) -> Option<(Vec<&'a Node>, &'a Node)> {
    if key_path == "$root" {
        let root = doc.nodes.get(root_comp_id)?;
        return Some((Vec::new(), root));
    }
    let segments: Vec<&str> = key_path.split('/').collect();
    let mut cur_comp = swaps
        .get("$root")
        .map(String::as_str)
        .unwrap_or(root_comp_id);
    doc.nodes.get(cur_comp)?;
    let mut path = Vec::with_capacity(segments.len());
    let mut target = doc.nodes.get(cur_comp)?;
    for (idx, seg) in segments.iter().enumerate() {
        target = find_template_member(doc, cur_comp, seg)?;
        path.push(target);
        if idx + 1 < segments.len() {
            // A nested `swapComponent` override changes which component
            // owns the next path segment; the template instance's old
            // default component must not be searched.
            let prefix = segments[..=idx].join("/");
            cur_comp = match swaps.get(&prefix) {
                Some(swapped) => swapped.as_str(),
                None => target.instance.as_ref()?.component_id.as_str(),
            };
        }
    }
    Some((path, target))
}

fn discard_unresolved_instance_overrides(doc: &mut Document) -> bool {
    let ids: Vec<String> = doc.nodes.keys().cloned().collect();
    let mut discarded = false;
    for id in ids {
        let unresolved: Vec<String> = {
            let Some(node) = doc.nodes.get(&id) else {
                continue;
            };
            let Some(instance) = node.instance.as_ref() else {
                continue;
            };
            if !doc.nodes.contains_key(&instance.component_id) {
                continue;
            }
            let swaps = instance_override_swaps(&instance.overrides);
            instance
                .overrides
                .keys()
                .filter(|path| {
                    resolve_override_template(doc, &instance.component_id, path, &swaps).is_none()
                })
                .cloned()
                .collect()
        };
        if unresolved.is_empty() {
            continue;
        }
        if let Some(instance) = doc
            .nodes
            .get_mut(&id)
            .and_then(|node| node.instance.as_mut())
        {
            for path in unresolved {
                instance.overrides.remove(&path);
            }
            discarded = true;
        }
    }
    discarded
}

fn discard_actions(actions: &mut Vec<Action>, note: &mut bool) {
    actions.retain_mut(|action| {
        if action.kind == "set-visibility" {
            *note = true;
            return false;
        }
        if let Some(then) = action.then_actions.as_mut() {
            discard_actions(then, note);
        }
        if let Some(alternative) = action.else_actions.as_mut() {
            discard_actions(alternative, note);
        }
        true
    });
}

/// Explicit compatibility copy: discard only the authored features a caller
/// may continue without (#3717 painted outline masks, #3786 motion/zoom blur,
/// #3760 set-visibility prototype actions, #3823 color-controls effects, #3912 stale component overrides
/// whose target layer is missing). Every other unsupported feature still
/// fails closed in `encode_canvas`, and the source is never mutated.
fn discard_fig_compat_features(doc: &mut Document) -> BTreeSet<String> {
    let mut discarded = BTreeSet::new();
    if discard_unresolved_instance_overrides(doc) {
        discarded.insert("discarded-unresolved-component-override".to_owned());
    }
    if let Some(settings) = doc.color_management.as_mut()
        && settings.compositing_space.take().is_some()
    {
        discarded.insert("discarded-display-p3-compositing-space".to_owned());
    }
    let mut discard_effects = |effects: &mut Vec<crate::scene::Effect>| {
        effects.retain(|effect| {
            let note = match effect.kind.as_str() {
                "motion-blur" => "discarded-motion-blur-effect",
                "zoom-blur" => "discarded-zoom-blur-effect",
                "color-controls" => "discarded-color-controls-effect",
                _ => return true,
            };
            discarded.insert(note.to_owned());
            false
        });
    };
    if let Some(system) = &mut doc.design_system {
        for style in system.styles.values_mut() {
            discard_effects(&mut style.effects);
        }
    }
    for node in doc.nodes.values_mut() {
        discard_effects(&mut node.effects);
    }
    for node in doc.nodes.values_mut() {
        if node.mask
            && node.mask_type.as_deref() == Some("shape")
            && !fig_hidden_sketch_outline(node)
            && node.visible
            && (node
                .fills
                .iter()
                .any(|paint| paint.visible && paint.opacity > 0.)
                || node.strokes.iter().any(|stroke| {
                    stroke.visible
                        && stroke.width > 0.
                        && stroke.paint.visible
                        && stroke.paint.opacity > 0.
                })
                || node.effects.iter().any(|effect| effect.visible))
        {
            for paint in &mut node.fills {
                paint.visible = false;
            }
            for stroke in &mut node.strokes {
                stroke.visible = false;
            }
            for effect in &mut node.effects {
                effect.visible = false;
            }
            discarded.insert("discarded-outline-mask-style".to_owned());
        }
    }
    // A Sketch shape mask clips with its geometric silhouette, independent of
    // its authored fills/strokes. FIG only has OUTLINE/ALPHA/LUMINANCE masks:
    // the written mask is an OUTLINE mask whose coverage comes from visible
    // fill geometry. After its own style is hidden — and for shape masks that
    // were already unpainted or built from boolean shape operands — an empty
    // fill list leaves OUTLINE with no coverage and clips every masked sibling
    // away. Add a neutral geometry carrier fill across the mask subtree so the
    // reopened FIG keeps the clip while never painting the discarded style.
    let mut shape_masks = Vec::new();
    for node in doc.nodes.values_mut() {
        if node.mask && node.mask_type.as_deref() == Some("shape") && node.visible {
            node.mask_type = Some("outline".into());
            shape_masks.push(node.id.clone());
        }
    }
    let mut pending = shape_masks;
    let mut visited = HashSet::new();
    while let Some(id) = pending.pop() {
        if !visited.insert(id.clone()) {
            continue;
        }
        let Some(node) = doc.nodes.get_mut(&id) else {
            continue;
        };
        if !node
            .fills
            .iter()
            .any(|paint| paint.visible && paint.opacity > 0.)
        {
            let mut fill = super::blank_paint("solid");
            fill.color = "#ffffff".into();
            node.fills.push(fill);
        }
        pending.extend(node.children.iter().cloned());
    }
    if let Some(prototype) = doc.prototype.as_mut() {
        let mut found = false;
        for interactions in prototype.interactions.values_mut() {
            for interaction in interactions.iter_mut() {
                discard_actions(&mut interaction.actions, &mut found);
                if let Some(end) = interaction.end_actions.as_mut() {
                    discard_actions(end, &mut found);
                    if end.is_empty() {
                        interaction.end_actions = None;
                    }
                }
            }
            interactions.retain(|interaction| {
                !interaction.actions.is_empty()
                    || interaction
                        .end_actions
                        .as_ref()
                        .is_some_and(|end| !end.is_empty())
            });
        }
        if found {
            discarded.insert("discarded-set-visibility-action".to_owned());
        }
    }
    discarded
}

/// Encode an explicit compatibility `.fig` copy. Returns the archive, preset
/// formats, fidelity notes and discarded-feature notes, in that order.
pub(crate) fn export_fig_relaxed_owned(
    doc: Document,
    page_id: Option<&str>,
    preview_font: Option<&[u8]>,
) -> Result<
    (
        Vec<u8>,
        BTreeSet<String>,
        BTreeSet<String>,
        BTreeSet<String>,
    ),
    Error,
> {
    let mut scoped = if let Some(id) = page_id {
        scope_page(doc, id)?
    } else {
        doc
    };
    let discarded = discard_fig_compat_features(&mut scoped);
    let (bytes, omitted, mut notes) = finish_fig_owned(scoped, preview_font)?;
    if discarded.contains("discarded-display-p3-compositing-space") {
        insert_fidelity_note(
            &mut notes,
            "display-p3-compositing-space-not-expressible-in-fig",
        );
    }
    Ok((bytes, omitted, notes, discarded))
}

struct FigFiles {
    canvas: Vec<u8>,
    images: BTreeMap<String, Vec<u8>>,
    name: String,
    omitted_preset_formats: BTreeSet<String>,
    fidelity_notes: BTreeSet<String>,
    retained_line_box_baselines: BTreeMap<String, String>,
}

fn fig_hidden_sketch_outline(node: &Node) -> bool {
    // A hidden Sketch shape mask still clips, without drawing its underpaint.
    // A visible FIG outline also clips without drawing the paint. Only convert
    // leaf shapes where the fill supplies exactly the same geometry.
    node.mask
        && node.mask_type.as_deref() == Some("shape")
        && !node.visible
        && node.opacity == 1.
        && node.children.is_empty()
        && node.boolean_operation.is_none()
        && node.component.is_none()
        && !node.component_set
        && node.instance.is_none()
        && matches!(
            node.kind.as_str(),
            "rectangle" | "ellipse" | "vector" | "polygon" | "star"
        )
        && node.fills.iter().any(|p| p.visible && p.opacity > 0.)
        && node
            .strokes
            .iter()
            .all(|s| !s.visible || s.width <= 0. || !s.paint.visible || s.paint.opacity <= 0.)
        && node.effects.iter().all(|e| !e.visible)
}

/// Only discard breaks proven inert throughout the validated hierarchy.
/// A page is a sibling scope too. Scanning each list once avoids walking the
/// same prefix for every flagged layer in a large imported document.
fn has_active_mask_break(doc: &Document) -> bool {
    let mut unchecked = doc
        .nodes
        .values()
        .filter(|node| node.mask_chain == Some(crate::scene::MaskChain::Break))
        .count();
    if unchecked == 0 {
        return false;
    }
    let mut scopes: Vec<_> = doc
        .pages
        .iter()
        .map(|p| (p.children.as_slice(), false))
        .collect();
    while let Some((children, mut masked)) = scopes.pop() {
        for id in children {
            let Some(node) = doc.nodes.get(id) else {
                return true;
            };
            if node.mask_chain == Some(crate::scene::MaskChain::Break) {
                if node.mask || masked {
                    return true;
                }
                unchecked -= 1;
                if unchecked == 0 {
                    return false;
                }
            }
            if !node.children.is_empty() {
                scopes.push((node.children.as_slice(), masked));
            }
            masked |= node.mask;
        }
    }
    // No page witnessed the remaining breaks.
    true
}

fn export_checkpoint() -> Result<(), Error> {
    crate::render_cancellation::checkpoint()
        .map_err(|_| Error::Unsupported("FIG export cancelled".into()))
}

fn encode_canvas(doc: &Document) -> Result<FigFiles, Error> {
    export_checkpoint()?;
    doc.validate().map_err(Error::Unsupported)?;
    let mut resolved;
    let doc = if doc.has_raster_assets() {
        resolved = doc.clone();
        resolved.materialize_rasters().map_err(Error::Unsupported)?;
        &resolved
    } else {
        doc
    };
    export_checkpoint()?;
    if doc
        .color_management
        .is_some_and(|settings| settings.compositing_space.is_some())
    {
        return Err(Error::Unsupported(
            "FIG export cannot preserve explicit Display P3 compositing space; keep the native .fd file or discard it from the compatibility copy".into(),
        ));
    }
    if doc.nodes.values().any(|n| n.sketch_fade.is_some()) {
        return Err(Error::Unsupported(
            "FIG export cannot preserve editable Sketch Fade".into(),
        ));
    }
    if has_active_mask_break(doc) {
        return Err(Error::Unsupported(
            "FIG export cannot preserve Sketch Ignore Underlying Mask; wrap masked siblings in a Mask group before exporting".into(),
        ));
    }
    if doc.nodes.values().any(|n| {
        n.mask
            && n.mask_type.as_deref() == Some("shape")
            && !fig_hidden_sketch_outline(n)
            && (!n.visible
                || n.fills.iter().any(|p| p.visible && p.opacity > 0.)
                || n.strokes
                    .iter()
                    .any(|s| s.visible && s.width > 0. && s.paint.visible && s.paint.opacity > 0.)
                || n.effects.iter().any(|e| e.visible))
    }) {
        return Err(Error::Unsupported(
            "FIG export cannot preserve a painted or hidden Sketch outline mask; hide its underpaint or switch to an outline/alpha mask before exporting".into(),
        ));
    }
    if doc
        .design_system
        .as_ref()
        .is_some_and(|system| !system.sketch_datasets.is_empty())
        || doc.nodes.values().any(|node| node.sketch_data.is_some())
    {
        return Err(Error::Unsupported(
            "FIG export cannot preserve editable Sketch Data bindings or datasets".into(),
        ));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.vector_brush.is_some()) {
        return Err(Error::Unsupported(format!(
            "FIG export cannot preserve editable vector brush on layer `{}`",
            node.id
        )));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.text_path.is_some()) {
        return Err(Error::Unsupported(format!(
            "FIG export cannot preserve path text on layer `{}`",
            node.id
        )));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.repeat.is_some()) {
        return Err(Error::Unsupported(format!(
            "FIG export cannot preserve repeat group on layer `{}`",
            node.id
        )));
    }
    if doc.nodes.values().any(|n| n.connector.is_some()) {
        return Err(Error::Unsupported(
            "FIG export cannot preserve editable connector".into(),
        ));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.board.is_some()) {
        let kind = node
            .board
            .as_ref()
            .map(|b| b.kind.as_str())
            .unwrap_or("board");
        return Err(Error::Unsupported(format!(
            "FIG export cannot preserve whiteboard {kind} content"
        )));
    }

    let mut exporter = FigExporter::new(doc);
    exporter.prepare_styles()?;
    let mut node_changes: Vec<Value> = Vec::new();
    let mut document_node = json!({
        "guid": guid_json((0, 0)),
        "phase": "CREATED",
        "type": "DOCUMENT",
        "visible": true,
        "opacity": 1.0,
        "transform": matrix_json(Transform::default()),
        "strokeWeight": 0.0,
        "strokeAlign": "CENTER",
        "strokeJoin": "BEVEL",
        "documentColorProfile": if doc.color_management.is_some_and(|c| c.document_space == crate::color::ColorSpace::DisplayP3) { "DISPLAY_P3" } else { "SRGB" },
        "name": if doc.name.trim().is_empty() { "Untitled" } else { &doc.name },
    });
    let categories = collect_fig_annotation_categories(doc);
    if !categories.is_empty()
        && let Some(obj) = document_node.as_object_mut()
    {
        obj.insert("annotationCategories".into(), Value::Array(categories));
    }
    node_changes.push(document_node);

    // Both FIG readers keep the mapped page IDs. These canvases can own
    // component masters or other dependencies, so never omit their nodes.
    let internal: HashSet<&str> = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("figDocument"))
        .filter(|r| r["source"] == "figma")
        .and_then(|r| r["internalPages"].as_array())
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let mut has_internal_page = false;
    let mut root_pos = 0usize;
    let mut page_trees: Vec<((u32, u32), &crate::scene::Page)> =
        Vec::with_capacity(doc.pages.len());
    for page in &doc.pages {
        export_checkpoint()?;
        let canvas_gid = exporter.node_guids[&page.id];
        let mut canvas = Map::new();
        canvas.insert("guid".into(), guid_json(canvas_gid));
        canvas.insert("phase".into(), json!("CREATED"));
        let is_internal = internal.contains(page.id.as_str());
        canvas.insert(
            "parentIndex".into(),
            json!({ "guid": guid_json((0, 0)), "position": figma_sort_position(root_pos) }),
        );
        root_pos += 1;
        canvas.insert("type".into(), json!("CANVAS"));
        canvas.insert("name".into(), json!(page.name));
        // A page with a Figma divider name is a page-list separator. Keep the
        // native flag alongside the name so round-trips do not turn it into a
        // canvas.
        if page.children.is_empty()
            && !page.name.is_empty()
            && page.name.chars().all(|c| {
                matches!(c, '*' | '-' | '–' | '—' | '_' | '=' | '~' | '·' | '•')
                    || c.is_whitespace()
            })
        {
            canvas.insert("isPageDivider".into(), json!(true));
        }
        canvas.insert("opacity".into(), json!(1.0));
        canvas.insert("transform".into(), matrix_json(Transform::default()));
        canvas.insert("strokeWeight".into(), json!(0.0));
        canvas.insert("strokeAlign".into(), json!("CENTER"));
        canvas.insert("strokeJoin".into(), json!("BEVEL"));
        if is_internal {
            canvas.insert("internalOnly".into(), json!(true));
            canvas.insert("visible".into(), json!(false));
            has_internal_page = true;
        } else {
            canvas.insert("visible".into(), json!(true));
            insert_page_background(&mut canvas, doc, &page.background)?;
        }
        if !page.guides.is_empty() {
            let guides: Vec<Value> = page
                .guides
                .iter()
                .map(|g| {
                    let ggid = exporter.alloc_guid(2);
                    json!({
                        "axis": if g.axis == "y" { "Y" } else { "X" },
                        "offset": g.position,
                        "guid": guid_json(ggid),
                    })
                })
                .collect();
            canvas.insert("guides".into(), Value::Array(guides));
        }
        if let Some(proto) = &doc.prototype {
            let page_descendants = page_frame_set(doc, page);
            let mut flows = Vec::new();
            if let Some(authored_flows) = &proto.flows {
                for fl in authored_flows {
                    if page_descendants.contains(&fl.start_node)
                        && let Some(&fgid) = exporter.node_guids.get(&fl.start_node)
                    {
                        flows.push(json!({ "nodeID": guid_json(fgid), "name": fl.name }));
                    }
                }
            } else if let Some(start) = &proto.start_node
                && page_descendants.contains(start)
                && let Some(&sgid) = exporter.node_guids.get(start)
            {
                flows.push(json!({ "nodeID": guid_json(sgid), "name": "Flow 1" }));
                canvas.insert("prototypeStartNodeID".into(), guid_json(sgid));
            }
            if !flows.is_empty() {
                canvas.insert("flowStartingPoints".into(), Value::Array(flows));
            }
        }
        let page_annotations = exporter.annotations.as_deref().map_or_else(
            || encode_fig_annotations(doc, Some(&page.id), None),
            |index| index.page(&page.id),
        );
        if !page_annotations.is_empty() {
            canvas.insert("annotations".into(), Value::Array(page_annotations));
        }
        node_changes.push(Value::Object(canvas));
        page_trees.push((canvas_gid, page));
    }

    // Variable collections, variables, and shared style masters live directly on
    // Figma's canonical `Internal Only Canvas` (`guid = (0, 2)`, `internalOnly = true`,
    // `position = "~"`) emitted before user page layers so every local GUID is
    // registered before any layer references it.
    let wants_internal_assets = doc
        .design_system
        .as_ref()
        .is_some_and(|system| !system.collections.is_empty() || !system.styles.is_empty());
    let carrier = if wants_internal_assets {
        if let Some(page) = doc
            .pages
            .iter()
            .rev()
            .find(|page| internal.contains(page.id.as_str()))
        {
            Some((exporter.node_guids[&page.id], page.children.len()))
        } else {
            let gid = exporter
                .internal_canvas_guid
                .unwrap_or_else(|| exporter.alloc_guid(0));
            let mut canvas = Map::new();
            canvas.insert("guid".into(), guid_json(gid));
            canvas.insert("phase".into(), json!("CREATED"));
            canvas.insert(
                "parentIndex".into(),
                json!({ "guid": guid_json((0, 0)), "position": "~" }),
            );
            canvas.insert("type".into(), json!("CANVAS"));
            canvas.insert("name".into(), json!(INTERNAL_CANVAS_NAME));
            canvas.insert("internalOnly".into(), json!(true));
            canvas.insert("visible".into(), json!(false));
            canvas.insert("opacity".into(), json!(1.0));
            canvas.insert("transform".into(), matrix_json(Transform::default()));
            canvas.insert("strokeWeight".into(), json!(0.0));
            canvas.insert("strokeAlign".into(), json!("CENTER"));
            canvas.insert("strokeJoin".into(), json!("BEVEL"));
            node_changes.push(Value::Object(canvas));
            has_internal_page = true;
            Some((gid, 0usize))
        }
    } else {
        None
    };
    if let Some((gid, mut next_child)) = carrier {
        exporter.build_variable_changes(&mut node_changes, gid, &mut next_child)?;
        exporter.build_style_changes(&mut node_changes, gid, &mut next_child)?;
    }
    for (canvas_gid, page) in page_trees {
        for (ci, child_id) in page.children.iter().enumerate() {
            exporter.encode_node_tree(child_id, canvas_gid, ci, None, None, &mut node_changes)?;
        }
    }

    export_checkpoint()?;
    let canvas_fig = encode_snapshot(node_changes, &exporter.blobs, has_internal_page)?;
    export_checkpoint()?;

    let file_name = if doc.name.trim().is_empty() {
        "Untitled"
    } else {
        doc.name.trim()
    };
    Ok(FigFiles {
        canvas: canvas_fig,
        images: exporter.images,
        name: file_name.to_string(),
        omitted_preset_formats: exporter.omitted_preset_formats,
        fidelity_notes: exporter.fidelity_notes,
        retained_line_box_baselines: exporter.retained_line_box_baselines,
    })
}

fn page_thumbnail(doc: Document, font: &[u8]) -> Option<Vec<u8>> {
    if doc.nodes.len() > 1024 {
        return None;
    }
    let page = doc.pages.first()?;
    let mut x0 = f64::INFINITY;
    let mut y0 = f64::INFINITY;
    let mut x1 = f64::NEG_INFINITY;
    let mut y1 = f64::NEG_INFINITY;
    for id in &page.children {
        let n = doc.nodes.get(id)?;
        if !n.visible {
            continue;
        }
        for x in [0., n.width] {
            for y in [0., n.height] {
                let p = n.transform.point(Point::new(x, y));
                x0 = x0.min(p.x);
                y0 = y0.min(p.y);
                x1 = x1.max(p.x);
                y1 = y1.max(p.y);
            }
        }
    }
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    let id = page.id.clone();
    let mut engine = crate::Engine::new();
    if !font.is_empty() {
        engine.load_font(font).ok()?;
    }
    crate::navigation_image::render_fit(&mut engine, doc, id, [x0, y0, x1 - x0, y1 - y0], 128)
        .ok()
        .map(|preview| preview.png)
}

// Sketch's FIG reader expects an uncompressed canvas and an actual PNG.
// An unavailable preview must not block export or impersonate page content.
const APP_ICON: &[u8] =
    include_bytes!("../../../../../frontend/design-desktop/assets/branding/futureox-desgin-32.png");

fn archive_fig(files: FigFiles, thumbnail: Option<&[u8]>) -> Result<Vec<u8>, Error> {
    let mut meta = json!({
        "file_name": files.name,
        "exported_at": "2026-12-01T00:00:00Z",
        // Native Figma ignores unknown meta.json keys. Our readers use this
        // author marker to restore Auto line height from PERCENT 100 without
        // the native derived-text cache that cannot be synthesized safely.
        "generator": "futureox-design",
        "thumbnail_source": if thumbnail.is_some() { "first-page" } else { "application-icon" },
    });
    if !files.retained_line_box_baselines.is_empty() {
        meta["futureox_text_line_box_baselines"] = json!(files.retained_line_box_baselines);
    }
    let meta_bytes = serde_json::to_vec(&meta).map_err(|e| Error::Io(e.to_string()))?;

    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    zip.start_file("meta.json", opts)
        .map_err(|e| Error::Io(e.to_string()))?;
    std::io::Write::write_all(&mut zip, &meta_bytes).map_err(|e| Error::Io(e.to_string()))?;
    let stored = opts.compression_method(zip::CompressionMethod::Stored);
    zip.start_file("canvas.fig", stored)
        .map_err(|e| Error::Io(e.to_string()))?;
    std::io::Write::write_all(&mut zip, &files.canvas).map_err(|e| Error::Io(e.to_string()))?;
    zip.start_file("thumbnail.png", stored)
        .map_err(|e| Error::Io(e.to_string()))?;
    std::io::Write::write_all(&mut zip, thumbnail.unwrap_or(APP_ICON))
        .map_err(|e| Error::Io(e.to_string()))?;
    for (hash, img_bytes) in &files.images {
        zip.start_file(format!("images/{hash}"), opts)
            .map_err(|e| Error::Io(e.to_string()))?;
        std::io::Write::write_all(&mut zip, img_bytes).map_err(|e| Error::Io(e.to_string()))?;
    }
    Ok(zip
        .finish()
        .map_err(|e| Error::Io(e.to_string()))?
        .into_inner())
}

fn page_frame_set(doc: &Document, page: &crate::scene::Page) -> HashSet<String> {
    let mut set = HashSet::new();
    let mut stack = page.children.clone();
    while let Some(id) = stack.pop() {
        if set.insert(id.clone())
            && let Some(n) = doc.nodes.get(&id)
        {
            stack.extend(n.children.clone());
        }
    }
    set
}
