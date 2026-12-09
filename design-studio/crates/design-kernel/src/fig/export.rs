//! Native Figma `.fig` export from authored Futureox [`Document`] models.
//!
//! Encodes a complete self-describing `fig-kiwi` v106 `canvas.fig` stream
//! (embedded binary Kiwi schema + raw-deflated `Message { nodeChanges, blobs }`)
//! packaged inside a ZIP32 `.fig` bundle alongside `meta.json` and `images/<sha1>`.
use super::{Error, FieldDef, TypeDef, Writer, encode_value, encode_schema};
use crate::boolean::Operation as BooleanOp;
use crate::components::PropertyKind;
use crate::layout::{Align, Anchor, Flow, GridTrack, SizeMode, StackingOrder};
use crate::math::{Point, Transform};
use crate::path::{Command, Path};
use crate::prototype::{Action, Interaction};
use crate::prototype_logic::Expr;
use crate::scene::{Document, Effect, Network, Node, Paint};
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

const FIG_KIWI_VERSION: u32 = 106;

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
fn font_variations(axes: &[crate::font::TextVariation], weight: Option<(usize, f32)>) -> Result<Value, Error> {
    let mut values = Vec::with_capacity(axes.len());
    for axis in axes {
        let bytes = axis.tag.as_bytes().try_into()
            .map_err(|_| Error::Malformed("invalid OpenType axis tag".into()))?;
        values.push(json!({"axisTag": u32::from_be_bytes(bytes),
                           "axisName": axis.tag, "value": axis.value}));
    }
    if let Some((slot, value)) = weight {
        values.insert(slot.min(values.len()), json!({
            "axisTag": u32::from_be_bytes(*b"wght"), "axisName":"wght", "value":value
        }));
    }
    Ok(Value::Array(values))
}

// In Kiwi these are numeric enum values, not strings or OpenType tag bytes.
// Array positions are the ordinals in figma-materials-native-2026-10-08.fig.
const OPEN_TYPE_FEATURES: [&str; 229] = [
    "PCAP", "C2PC", "CASE", "CPSP", "TITL", "UNIC", "ZERO", "SINF", "ORDN", "AFRC",
    "DNOM", "NUMR", "LIGA", "CLIG", "DLIG", "HLIG", "RLIG", "AALT", "CALT", "RCLT",
    "SALT", "RVRN", "VERT", "SWSH", "CSWH", "NALT", "CCMP", "STCH", "HIST", "SIZE",
    "ORNM", "ITAL", "RAND", "DTLS", "FLAC", "MGRK", "SSTY", "KERN", "FWID", "HWID",
    "HALT", "TWID", "QWID", "PWID", "JUST", "LFBD", "OPBD", "RTBD", "PALT", "PKNA",
    "LTRA", "LTRM", "RTLA", "RTLM", "ABRV", "ABVM", "ABVS", "VALT", "VHAL", "BLWF",
    "BLWM", "BLWS", "AKHN", "CJCT", "CFAR", "CPCT", "CURS", "DIST", "EXPT", "FALT",
    "FINA", "FIN2", "FIN3", "HALF", "HALN", "HKNA", "HNGL", "HOJO", "INIT", "ISOL",
    "JP78", "JP83", "JP90", "JP04", "LJMO", "LOCL", "MARK", "MEDI", "MED2", "MKMK",
    "NLCK", "NUKT", "PREF", "PRES", "VPAL", "PSTF", "PSTS", "RKRF", "RPHF", "RUBY",
    "SMPL", "TJMO", "TNAM", "TRAD", "VATU", "VJMO", "VKNA", "VKRN", "VRTR", "VRT2",
    "SS01", "SS02", "SS03", "SS04", "SS05", "SS06", "SS07", "SS08", "SS09", "SS10",
    "SS11", "SS12", "SS13", "SS14", "SS15", "SS16", "SS17", "SS18", "SS19", "SS20",
    "CV01", "CV02", "CV03", "CV04", "CV05", "CV06", "CV07", "CV08", "CV09", "CV10",
    "CV11", "CV12", "CV13", "CV14", "CV15", "CV16", "CV17", "CV18", "CV19", "CV20",
    "CV21", "CV22", "CV23", "CV24", "CV25", "CV26", "CV27", "CV28", "CV29", "CV30",
    "CV31", "CV32", "CV33", "CV34", "CV35", "CV36", "CV37", "CV38", "CV39", "CV40",
    "CV41", "CV42", "CV43", "CV44", "CV45", "CV46", "CV47", "CV48", "CV49", "CV50",
    "CV51", "CV52", "CV53", "CV54", "CV55", "CV56", "CV57", "CV58", "CV59", "CV60",
    "CV61", "CV62", "CV63", "CV64", "CV65", "CV66", "CV67", "CV68", "CV69", "CV70",
    "CV71", "CV72", "CV73", "CV74", "CV75", "CV76", "CV77", "CV78", "CV79", "CV80",
    "CV81", "CV82", "CV83", "CV84", "CV85", "CV86", "CV87", "CV88", "CV89", "CV90",
    "CV91", "CV92", "CV93", "CV94", "CV95", "CV96", "CV97", "CV98", "CV99",
];

fn encode_open_type(features: &[String], node: &mut Map<String, Value>) {
    // Use the shaper's own parser for -liga, liga=0, +kern, etc. Exclude
    // a tag with a scoped, non-boolean or conflicting value rather than
    // promoting a range to a whole-layer setting. Leave unknown tags out.
    let parsed: Vec<rustybuzz::Feature> = features.iter().filter_map(|s| s.parse().ok()).collect();
    let (mut on, mut off) = (Vec::new(), Vec::new());
    for (i, feature) in parsed.iter().enumerate() {
        if parsed[..i].iter().any(|f| f.tag == feature.tag) ||
            parsed[i..].iter().any(|f| f.tag == feature.tag &&
                (f.start != 0 || f.end != u32::MAX || f.value > 1 || f.value != feature.value)) {
            continue;
        }
        let mut tag = feature.tag.to_bytes();
        // Feature tags are case-sensitive. FIG imports use lowercase.
        if tag.iter().any(u8::is_ascii_uppercase) {
            continue;
        }
        tag.make_ascii_uppercase();
        if let Some(name) = OPEN_TYPE_FEATURES.iter().find(|name| name.as_bytes() == tag) {
            let switches = if feature.value == 1 { &mut on } else { &mut off };
            switches.push(json!(name));
        }
    }
    if !on.is_empty() {
        node.insert("toggledOnOTFeatures".into(), Value::Array(on));
    }
    if !off.is_empty() {
        node.insert("toggledOffOTFeatures".into(), Value::Array(off));
    }
}

fn guid_json(pair: (u32, u32)) -> Value {
    json!({ "sessionID": pair.0, "localID": pair.1 })
}

fn unrepresentable_text_style(style: &crate::font::TextStyle) -> Option<&'static str> {
    if !style.writing_mode.is_empty() && style.writing_mode != "horizontal" {
        return Some("vertical writing mode");
    }
    if style.direction == "rtl" {
        return Some("right-to-left text");
    }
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
    if !matches!(style.wrap_style.as_str(), "" | "auto" | "balance") {
        return Some("this text wrap");
    }
    if !matches!(style.truncation.as_str(), "" | "none" | "ending") {
        return Some("this text truncation");
    }
    None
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
            )))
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

fn parse_color_rgba(doc: &Document, raw: &str) -> Result<[f64; 4], Error> {
    use crate::color::{ColorSpace, parse};
    let settings = doc.color_management.unwrap_or_default();
    let (space, rgb, alpha) = parse(raw, settings.document_space).map_err(Error::Unsupported)?;
    let target = if settings.document_space == ColorSpace::DisplayP3 { ColorSpace::DisplayP3 } else { ColorSpace::Srgb };
    let [r, g, b] = if space == target { rgb } else {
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

fn blend_enum(mode: &str) -> &'static str {
    match mode {
        "pass-through" => "PASS_THROUGH",
        "darken" => "DARKEN",
        "multiply" => "MULTIPLY",
        "color-burn" => "COLOR_BURN",
        "linear-burn" => "LINEAR_BURN",
        "lighten" => "LIGHTEN",
        "screen" => "SCREEN",
        "color-dodge" => "COLOR_DODGE",
        "linear-dodge" | "plus-lighter" => "LINEAR_DODGE",
        "overlay" => "OVERLAY",
        "soft-light" => "SOFT_LIGHT",
        "hard-light" => "HARD_LIGHT",
        "difference" => "DIFFERENCE",
        "exclusion" => "EXCLUSION",
        "hue" => "HUE",
        "saturation" => "SATURATION",
        "color" => "COLOR",
        "luminosity" => "LUMINOSITY",
        _ => "NORMAL",
    }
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
        .ok_or_else(|| Error::Unsupported("FIG image export requires a base64 image data URL".into()))?;
    BASE64
        .decode(payload.trim())
        .map_err(|e| Error::Malformed(format!("invalid image base64: {e}")))
}

fn encode_network_blob(net: &Network) -> Result<Vec<u8>, Error> {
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
        for (face_key, _) in faces {
            if let Some(ordered) = order_edge_loop(net, &face_key, &e_index) {
                region_loops.push(ordered);
            }
        }
    }

    let nr = u32::from(!region_loops.is_empty());
    let mut out = Vec::with_capacity(12 + net.vertices.len() * 12 + net.edges.len() * 28);
    let push_u32 = |buf: &mut Vec<u8>, v: u32| buf.extend_from_slice(&v.to_le_bytes());
    let push_f32 = |buf: &mut Vec<u8>, v: f64| buf.extend_from_slice(&(v as f32).to_le_bytes());

    push_u32(&mut out, net.vertices.len() as u32);
    push_u32(&mut out, net.edges.len() as u32);
    push_u32(&mut out, nr);
    for v in &net.vertices {
        push_u32(&mut out, 0);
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
        cur = if e.from == cur { e.to.as_str() } else { e.from.as_str() };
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
            } => {
                let steps = (sweep.abs() / std::f64::consts::FRAC_PI_2).ceil().max(1.) as usize;
                for step in 0..steps {
                    let a = start + sweep * step as f64 / steps as f64;
                    let b = start + sweep * (step + 1) as f64 / steps as f64;
                    let k = 4. / 3. * ((b - a) / 4.).tan();
                    let p = |t: f64| Point::new(center.x + radius.x * t.cos(), center.y + radius.y * t.sin());
                    let tan = |t: f64| Point::new(-radius.x * t.sin(), radius.y * t.cos());
                    out.push(Command::Cubic(p(a) + tan(a) * k, p(b) - tan(b) * k, p(b)));
                }
            }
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

struct FigExporter<'a> {
    doc: &'a Document,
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
    images: BTreeMap<String, Vec<u8>>,
    blobs: Vec<Vec<u8>>,
    omitted_preset_formats: BTreeSet<String>,
}

impl<'a> FigExporter<'a> {
    fn new(doc: &'a Document) -> Self {
        let mut exp = Self {
            doc,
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
            images: BTreeMap::new(),
            blobs: Vec::new(),
            omitted_preset_formats: BTreeSet::new(),
        };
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
        let owners = doc.pages.iter().map(|page| (&page.id, 0))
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
        if wants_internal_assets && !has_existing_internal_page && exp.used_guids.insert(INTERNAL_CANVAS_GUID) {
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
                    exp.var_mode_guids.insert((col_id.clone(), mode.clone()), m_gid);
                }
            }
            for var_id in ds.variables.keys() {
                let v_gid = exp.alloc_guid(1);
                exp.var_guids.insert(var_id.clone(), v_gid);
            }
        }
        for cid in sorted_ids {
            if let Some(comp) = &doc.nodes[cid].component {
                for prop_id in comp.properties.keys() {
                    let gid = exp.alloc_guid(7);
                    exp.prop_guids.insert((cid.clone(), prop_id.clone()), gid);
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
        let hex: String = hash20.iter().map(|b| format!("{b:02x}")).collect();
        self.images.entry(hex).or_insert(bytes);
        Ok(hash20.iter().map(|&b| Value::from(b as u64)).collect())
    }

    fn encode_paint(&mut self, p: &Paint, bound_var: Option<&str>) -> Result<Value, Error> {
        let mut m = Map::new();
        m.insert("visible".into(), json!(p.visible));
        m.insert("opacity".into(), json!(p.opacity.clamp(0., 1.)));
        m.insert("blendMode".into(), json!(blend_enum(&p.blend)));
        if p.video.is_some() {
            let Some(src) = p.image.as_deref() else {
                return Err(Error::Unsupported("FIG video paint export needs an embedded poster image".into()));
            };
            let hash = self.register_image(src)?;
            m.insert("type".into(), json!("IMAGE"));
            m.insert("image".into(), json!({ "hash": hash }));
            m.insert("imageScaleMode".into(), json!("FILL"));
            return Ok(Value::Object(m));
        }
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
                let transform = if let Some(t) = p.transform {
                    if kind == "GRADIENT_LINEAR" {
                        t.inverse().unwrap_or_default()
                    } else {
                        t
                    }
                } else if kind == "GRADIENT_LINEAR" {
                    let rad = p.angle.to_radians();
                    let (sin, cos) = rad.sin_cos();
                    let uv = Transform([
                        cos,
                        sin,
                        -sin,
                        cos,
                        0.5 - 0.5 * cos + 0.5 * sin,
                        0.5 - 0.5 * sin - 0.5 * cos,
                    ]);
                    uv.inverse().unwrap_or_default()
                } else {
                    Transform::default()
                };
                m.insert("transform".into(), matrix_json(transform));
            }
            "image" => {
                let Some(src) = p.image.as_deref() else {
                    return Err(Error::Unsupported("FIG image paint needs embedded image data".into()));
                };
                let hash = self.register_image(src)?;
                m.insert("type".into(), json!("IMAGE"));
                m.insert("image".into(), json!({ "hash": hash }));
                let scale_mode = if let Some(tile) = &p.tile {
                    use crate::pattern_fill::{GRID, STAGGER_HORIZONTAL, STAGGER_VERTICAL};
                    if tile.size != [0., 0.] || tile.offset != [0., 0.] || p.transform.is_some() || p.fit != "cover" {
                        return Err(Error::Unsupported("FIG export cannot preserve a custom tile size, offset or image placement".into()));
                    }
                    let mode = match tile.mode.as_str() {
                        GRID => "RECTANGULAR",
                        STAGGER_HORIZONTAL => "HORIZONTAL_HEXAGONAL",
                        STAGGER_VERTICAL => "VERTICAL_HEXAGONAL",
                        _ => return Err(Error::Unsupported("FIG export cannot preserve disabled tile settings".into())),
                    };
                    m.insert("patternTileType".into(), json!(mode));
                    m.insert("scale".into(), json!(tile.scale));
                    m.insert("rotation".into(), json!(tile.rotation));
                    m.insert("patternSpacing".into(), json!({ "x": tile.spacing[0], "y": tile.spacing[1] }));
                    m.insert("horizontalAlignment".into(), json!(tile.alignment[0].to_ascii_uppercase()));
                    m.insert("verticalAlignment".into(), json!(tile.alignment[1].to_ascii_uppercase()));
                    "TILE"
                } else if let Some(matrix) = p.transform {
                    if !matches!(p.fit.as_str(), "stretch" | "fill") {
                        return Err(Error::Unsupported("FIG export cannot preserve this image fit and transform together".into()));
                    }
                    let inverse = matrix.inverse().map_err(|_| Error::Unsupported("singular FIG crop transform".into()))?;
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
                    m.insert(
                        "paintFilter".into(),
                        json!({
                            "exposure": adj.exposure,
                            "contrast": adj.contrast,
                            "vibrance": adj.color,
                            "temperature": adj.temperature,
                            "tint": adj.tint,
                            "highlights": adj.highlights,
                            "shadows": adj.shadows,
                        }),
                    );
                }
            }
            "mesh" => {
                // Approximate freeform mesh gradient using representative corner stops as GRADIENT_LINEAR.
                m.insert("type".into(), json!("GRADIENT_LINEAR"));
                let fallback_stops = if let Some(mesh) = &p.mesh {
                    let first_color = mesh
                        .points
                        .first()
                        .map(|v| v.color.as_str())
                        .unwrap_or(&p.color);
                    let last_color = mesh
                        .points
                        .last()
                        .map(|v| v.color.as_str())
                        .unwrap_or(first_color);
                    vec![
                        json!({ "position": 0.0, "color": color_json(parse_color_rgba(self.doc, first_color)?) }),
                        json!({ "position": 1.0, "color": color_json(parse_color_rgba(self.doc, last_color)?) }),
                    ]
                } else {
                    let c = color_json(parse_color_rgba(self.doc, &p.color)?);
                    vec![
                        json!({ "position": 0.0, "color": c.clone() }),
                        json!({ "position": 1.0, "color": c }),
                    ]
                };
                m.insert("stops".into(), Value::Array(fallback_stops));
                m.insert("transform".into(), matrix_json(Transform::default()));
            }
            _ => return Err(Error::Unsupported(format!("FIG export cannot preserve {} paint", p.kind))),
        }
        Ok(Value::Object(m))
    }

    fn encode_effect(&self, e: &Effect, node_size: Option<[f64; 2]>) -> Result<Value, Error> {
        if e.inactive_gradient_blur.is_some() {
            return Err(Error::Unsupported("FIG export cannot preserve this progressive blur".into()));
        }
        let mut m = Map::new();
        m.insert("visible".into(), json!(e.visible));
        m.insert("radius".into(), json!(e.radius.max(0.)));
        m.insert("blendMode".into(), json!(blend_enum(e.effective_blend())));
        let mut color = parse_color_rgba(self.doc, &e.color)?;
        color[3] *= e.opacity;
        m.insert("color".into(), color_json(color));
        if let Some(gb) = &e.gradient_blur {
            let Some([w, h]) = node_size.filter(|[w, h]| w.is_finite() && h.is_finite() && *w > 0. && *h > 0.) else {
                return Err(Error::Unsupported("FIG export cannot preserve this progressive blur".into()));
            };
            if e.kind != "background-blur" || gb.sketch.is_some() {
                return Err(Error::Unsupported("FIG export cannot preserve this progressive blur".into()));
            }
            let scale = e.radius.max(0.);
            let start_radius = gb.start_count * scale;
            let end_radius = gb.end_count * scale;
            let sx = gb.start[0] / w;
            let sy = gb.start[1] / h;
            let ex = gb.end[0] / w;
            let ey = gb.end[1] / h;
            if ![start_radius, end_radius, sx, sy, ex, ey].into_iter().all(f64::is_finite)
                || start_radius < 0.
                || end_radius < 0.
            {
                return Err(Error::Unsupported("FIG export cannot preserve this progressive blur".into()));
            }
            m.insert("type".into(), json!("BACKGROUND_BLUR"));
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
                }
            }
            "blur" | "gaussian-blur" => {
                m.insert("type".into(), json!("FOREGROUND_BLUR"));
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
                    if let Some(splay) = g.splay { m.insert("reflectionDistance".into(), json!(splay)); }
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
                    if let Some(seed) = n.seed { m.insert("seed".into(), json!(seed)); }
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
            _ => return Err(Error::Unsupported(format!("FIG export cannot preserve {} effect", e.kind))),
        }
        Ok(Value::Object(m))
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
        let mut version_seq = 0usize;
        for (col_id, col) in &ds.collections {
            let Some(&col_gid) = self.var_col_guids.get(col_id) else {
                continue;
            };
            let pos = figma_sort_position(*next_child);
            *next_child += 1;
            let ver = format!("1:{version_seq}");
            version_seq += 1;
            let modes: Vec<Value> = col
                .modes
                .iter()
                .enumerate()
                .filter_map(|(mi, mode)| {
                    let &m_gid = self.var_mode_guids.get(&(col_id.clone(), mode.clone()))?;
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
                let Some(&m_gid) = self.var_mode_guids.get(&(var.collection.clone(), mode.clone())) else {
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
                        _ => json!({
                            "dataType": "FLOAT",
                            "resolvedDataType": "FLOAT",
                            "value": { "floatValue": val.as_f64().unwrap_or(0.) },
                        }),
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
                    syntax_entries.push(json!({ "platform": "ANDROID", "value": var.code_syntax.android }));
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
        let styles: Vec<(String, crate::design_system::SharedStyle)> = self
            .doc
            .design_system
            .as_ref()
            .map(|system| {
                system
                    .styles
                    .iter()
                    .map(|(id, style)| (id.clone(), style.clone()))
                    .collect()
            })
            .unwrap_or_default();
        for (id, style) in styles {
            self.plan_style(&id, &style)?;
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
        let styles: Vec<(String, crate::design_system::SharedStyle)> = self
            .doc
            .design_system
            .as_ref()
            .map(|system| {
                system
                    .styles
                    .iter()
                    .map(|(id, style)| (id.clone(), style.clone()))
                    .collect()
            })
            .unwrap_or_default();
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
        for (id, style) in styles {
            let parts = self.style_parts.get(&id).cloned().unwrap_or_default();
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
                for fill in &fills {
                    paints.push(self.encode_paint(fill, None)?);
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
                let encoded = effects
                    .iter()
                    .map(|effect| self.encode_effect(effect, None))
                    .collect::<Result<Vec<_>, _>>()?;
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
            stroke.width != first.width
                || stroke.align != first.align
                || stroke.cap != first.cap
                || stroke.join != first.join
                || stroke.miter_limit != first.miter_limit
                || stroke.dash != first.dash
                || stroke.dash_offset != 0.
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
        let mut paints = Vec::new();
        for stroke in strokes {
            let mut paint = stroke.paint.clone();
            paint.visible = stroke.visible && paint.visible;
            paints.push(self.encode_paint(&paint, None)?);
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
            let dash_vals: Vec<f64> = first
                .dash
                .split(|c: char| c.is_ascii_whitespace() || c == ',')
                .filter(|part| !part.is_empty())
                .filter_map(|part| part.parse::<f64>().ok())
                .filter(|value| value.is_finite() && *value >= 0.)
                .collect();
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
        let face = self.selected_face(&style.font_id, None, None, style.weight, false);
        node.insert("fontName".into(), json!(face));
        node.insert("fontSize".into(), json!(16.0));
        node.insert("textData".into(), json!({ "characters": "" }));
        let h_align = match style.align.as_str() {
            "center" => "CENTER",
            "right" => "RIGHT",
            "justify" => "JUSTIFIED",
            _ => "LEFT",
        };
        let v_align = match style.vertical_align.as_str() {
            "middle" | "center" => "CENTER",
            "bottom" => "BOTTOM",
            _ => "TOP",
        };
        node.insert("textAlignHorizontal".into(), json!(h_align));
        node.insert("textAlignVertical".into(), json!(v_align));
        if let Some(px) = style.line_height_pixels {
            node.insert(
                "lineHeight".into(),
                json!({ "units": "PIXELS", "value": px }),
            );
        } else {
            node.insert(
                "lineHeight".into(),
                json!({ "units": "PERCENT", "value": style.line_height * 100. }),
            );
        }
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
        if style.wrap_style == "balance" {
            node.insert("textWrapStyle".into(), json!("BALANCE"));
        }
        if style.truncation == "ending" || style.max_lines.is_some() {
            node.insert("textTruncation".into(), json!("ENDING"));
        }
        if let Some(max_lines) = style.max_lines {
            node.insert("maxLines".into(), json!(max_lines as i64));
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
                        node.insert("styleIdForStrokeFill".into(), json!({ "guid": guid_json(gid) }));
                    }
                    if !n.style_refs.contains_key("effects")
                        && let Some(gid) = parts.effect
                    {
                        node.insert("inheritEffectStyleID".into(), guid_json(gid));
                        node.insert("styleIdForEffect".into(), json!({ "guid": guid_json(gid) }));
                    }
                }
                "strokes" => {
                    let Some(gid) = parts.stroke else {
                        return Err(Error::Unsupported(format!(
                            "FIG export cannot preserve stroke style `{id}`"
                        )));
                    };
                    node.insert("inheritFillStyleIDForStroke".into(), guid_json(gid));
                    node.insert("inheritStrokeStyleID".into(), guid_json(gid));
                    node.insert("styleIdForStrokeFill".into(), json!({ "guid": guid_json(gid) }));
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

    fn encode_node_tree(
        &mut self,
        node_id: &str,
        parent_guid: (u32, u32),
        pos_idx: usize,
        parent_node: Option<&Node>,
        enclosing_component: Option<&str>,
        out: &mut Vec<Value>,
    ) -> Result<(), Error> {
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

        let fig_type = if n.component.is_some() {
            "SYMBOL"
        } else if n.instance.is_some() {
            "INSTANCE"
        } else if n.boolean_operation.is_some() || n.kind == "boolean" {
            "BOOLEAN_OPERATION"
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
        m.insert("visible".into(), json!(n.visible));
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
        }
        if n.component_set {
            m.insert("isStateGroup".into(), json!(true));
        }
        if n.mask {
            m.insert("mask".into(), json!(true));
            let mt = match n.mask_type.as_deref() {
                Some("luminance") => "LUMINANCE",
                Some("outline") => "OUTLINE",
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
            m.insert("scrollBehavior".into(), json!("FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"));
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
        } else if matches!(fig_type, "STAR" | "REGULAR_POLYGON") && n.corner_radius > 0. {
            m.insert("cornerRadius".into(), json!(n.corner_radius));
            if n.smoothing > 0. {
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
                BooleanOp::Union | BooleanOp::CompoundNonzero => "UNION",
                BooleanOp::Subtract => "SUBTRACT",
                BooleanOp::Intersect => "INTERSECT",
                BooleanOp::Exclude | BooleanOp::CompoundEvenodd => "XOR",
            };
            m.insert("booleanOperation".into(), json!(op));
        }

        // Vector geometry / network blobs
        if fig_type == "VECTOR" {
            if let Some(net) = &n.network {
                let blob_id = self.push_blob(encode_network_blob(net)?);
                m.insert(
                    "vectorData".into(),
                    json!({
                        "vectorNetworkBlob": blob_id,
                        "normalizedSize": {
                            "x": n.width.max(0.01),
                            "y": n.height.max(0.01),
                        },
                    }),
                );
            } else if let Some(vg) = &n.vector_geometry {
                let (fill_path, stroke_path) = vg.paths().map_err(Error::Malformed)?;
                let net = path_to_stroke_network(&stroke_path);
                let net_blob_id = self.push_blob(encode_network_blob(&net)?);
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
                if !fill_path.commands.is_empty() {
                    let cmd_blob_id = self.push_blob(encode_commands_blob(&fill_path));
                    let rule = if vg.fill_rule == "evenodd" { "ODD" } else { "NONZERO" };
                    m.insert(
                        "fillGeometry".into(),
                        json!([{ "windingRule": rule, "commandsBlob": cmd_blob_id, "styleID": 0 }]),
                    );
                }
            }
        }

        if n.auto_corners || n.corner_style.is_some() || n.corner_styles.is_some() {
            return Err(Error::Unsupported("FIG export cannot preserve editable cut corner styles".into()));
        }
        // Fills & Strokes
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
        self.write_style_links(n, &mut m)?;

        if !n.strokes.is_empty() {
            let mut stroke_paints = Vec::new();
            for (si, st) in n.strokes.iter().enumerate() {
                let bound_key = format!("strokes.{si}.color");
                let bound = n
                    .bindings
                    .get(&bound_key)
                    .or_else(|| (si == 0).then(|| n.bindings.get("stroke")).flatten())
                    .map(String::as_str);
                let mut sp = st.paint.clone();
                sp.visible = st.visible && sp.visible;
                stroke_paints.push(self.encode_paint(&sp, bound)?);
            }
            let first = &n.strokes[0];
            let weights = crate::individual_stroke::weights_for(n, first);
            if n.strokes.iter().any(|st| crate::individual_stroke::weights_for(n, st) != weights
                || st.width != first.width || st.align != first.align
                || st.cap != first.cap || st.join != first.join || st.miter_limit != first.miter_limit
                || st.end_marker != first.end_marker || st.dash != first.dash || st.dash_offset != 0.
                || st.center_dashes || st.width_profile != first.width_profile || !st.start_marker.is_none()
                || matches!(st.end_marker, crate::stroke::Marker::Bar))
            {
                return Err(Error::Unsupported(format!("FIG export cannot preserve stroke geometry on layer {}", n.id)));
            }
            m.insert("strokePaints".into(), Value::Array(stroke_paints));
            m.insert("strokeWeight".into(), json!(first.width.max(0.)));
            m.insert("strokeAlign".into(), json!(stroke_align_enum(&first.align)));
            m.insert(
                "strokeCap".into(),
                json!(stroke_cap_enum(&first.cap, first.end_marker)),
            );
            m.insert("strokeJoin".into(), json!(stroke_join_enum(&first.join)));
            m.insert("miterLimit".into(), json!(first.miter_limit));
            if !first.dash.trim().is_empty() {
                let dash_vals: Vec<f64> = first
                    .dash
                    .split(|c: char| c.is_ascii_whitespace() || c == ',')
                    .filter(|s| !s.is_empty())
                    .filter_map(|s| s.parse::<f64>().ok())
                    .filter(|v| v.is_finite() && *v >= 0.)
                    .collect();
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
                        "numSections": g.count as i64,
                        "gutterSize": g.gutter,
                        "offset": g.margin,
                        "sectionSize": g.section_size.unwrap_or(8.),
                        "color": color_json([rgba[0], rgba[1], rgba[2], (rgba[3] * g.opacity).clamp(0., 1.)]),
                    }))
                })
                .collect::<Result<_, Error>>()?;
            m.insert("layoutGrids".into(), Value::Array(encoded_grids));
        }

        // Export Settings
        if !n.export_settings.is_empty() {
            let format_fields: Option<Vec<Value>> = crate::interop::sketch_binding(self.doc, n, "sketchExportFormatFields")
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
                        "pdf" => "PDF",
                        _ => {
                            self.omitted_preset_formats.insert(es.format.to_ascii_uppercase());
                            return None;
                        }
                    };
                    let constraint = if es.scale == 0. {
                        let fields = format_fields
                            .as_ref()
                            .and_then(|list| list.iter().find(|entry| entry["index"].as_u64() == Some(index as u64)))
                            .and_then(|entry| entry.get("fields"));
                        let abs = fields.and_then(|f| f.get("absoluteSize")).and_then(Value::as_f64);
                        let stype = fields.and_then(|f| f.get("visibleScaleType")).and_then(Value::as_u64);
                        match (stype, abs) {
                            (Some(1), Some(px)) if px > 0. => json!({ "type": "CONTENT_WIDTH", "value": px }),
                            (Some(2), Some(px)) if px > 0. => json!({ "type": "CONTENT_HEIGHT", "value": px }),
                            _ => json!({ "type": "CONTENT_SCALE", "value": es.scale }),
                        }
                    } else {
                        json!({ "type": "CONTENT_SCALE", "value": es.scale })
                    };
                    Some(json!({
                        "suffix": es.suffix,
                        "imageType": img_type,
                        "constraint": constraint,
                    }))
                })
                .collect();
            if !exps.is_empty() {
                m.insert("exportSettings".into(), Value::Array(exps));
            }
        }

        // Spatial 3D effects (scene3d / transform3d / transformOrigin)
        if let Some(sp) = &n.spatial {
            if sp.perspective.is_some() || sp.preserve3d {
                let (dist, vis) = match sp.perspective {
                    Some(p) => (p.distance, p.visible),
                    None => (1000., false),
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

        // Text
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
        if let Some(comp) = &n.component
            && (!comp.properties.is_empty() || !comp.slots.is_empty())
        {
            let mut defs = Vec::new();
            for (prop_id, prop) in &comp.properties {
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
                        ("INSTANCE_SWAP", json!({ "guidValue": guid_json(target_gid) }))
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
            m.insert("componentPropDefs".into(), Value::Array(defs));
        }
        if let Some(comp_root_id) = enclosing_component
            && let Some(comp_root) = self.doc.nodes.get(comp_root_id)
            && let Some(comp) = &comp_root.component
        {
            let target_key = n.component_key.as_deref().unwrap_or(node_id);
            let mut refs = Vec::new();
            for (prop_id, prop) in &comp.properties {
                let matches_target = !prop.unbound
                    && (prop.target_key == target_key
                        || prop.target_key == node_id
                        || prop
                            .also_targets
                            .iter()
                            .any(|t| t == target_key || t == node_id));
                if matches_target
                    && let Some(&p_gid) = self.prop_guids.get(&(comp_root_id.to_string(), prop_id.clone()))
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
                    && let Some(&s_gid) = self.slot_guids.get(&(comp_root_id.to_string(), slot_id.clone()))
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
            // Populated slot contents stay attached as instance children in the node graph.
            // Official Figma draws instance text from symbolOverrides. A
            // component text property that was never copied onto the child
            // stays on componentPropAssignments and comes back as the master
            // string. Explicit child text still wins.
            let mut export_overrides = inst.overrides.clone();
            for (path, fields) in crate::components::property_text_export_overrides(
                self.doc,
                &inst.component_id,
                &inst.property_values,
                &inst.overrides,
            ) {
                export_overrides.entry(path).or_default().extend(fields);
            }
            let overrides = self.encode_instance_overrides(&inst.component_id, &export_overrides)?;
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
                let mut assigns = Vec::new();
                for (prop_id, val) in &inst.property_values {
                    if let (Some(prop), Some(&p_gid)) = (
                        comp.properties.get(prop_id),
                        self.prop_guids.get(&(inst.component_id.clone(), prop_id.clone())),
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

        // Prototype Interactions
        if let Some(proto) = &self.doc.prototype
            && let Some(events) = proto.interactions.get(node_id)
        {
            let encoded_events = self.encode_prototype_interactions(events)?;
            if !encoded_events.is_empty() {
                m.insert("prototypeInteractions".into(), Value::Array(encoded_events));
            }
        }

        out.push(Value::Object(m));

        // Emit authored children (skipping materialized instance_origin children on INSTANCE nodes).
        if n.instance.is_none() {
            let mut kids = n.children.clone();
            if n.layout
                .as_ref()
                .is_some_and(|l| l.mode != Flow::None && l.reverses_flow())
            {
                kids.reverse();
            }
            for (ci, child_id) in kids.iter().enumerate() {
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
                let family = hint.split('-').next().filter(|f| !f.trim().is_empty()).unwrap_or(hint);
                let candidate = Name {
                    family: family.trim().to_owned(),
                    style: hint_style.into(),
                    postscript: if hint.contains(' ') { String::new() } else { hint.to_owned() },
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
        let layer_hint = font_source
            .and_then(|s| s.style.as_deref())
            .filter(|name| font_source.is_none_or(|s| !s.resolved.contains(*name)));
        let base = self.selected_face(
            &style.font_id,
            weights.names.layer.as_ref(),
            layer_hint,
            style.weight,
            false,
        );
        m.insert("fontName".into(), json!(base));
        m.insert("fontSize".into(), json!(n.font_size.max(1.)));
        let h_align = match style.align.as_str() {
            "center" => "CENTER",
            "right" => "RIGHT",
            "justify" => "JUSTIFIED",
            _ => "LEFT",
        };
        let v_align = match style.vertical_align.as_str() {
            "middle" | "center" => "CENTER",
            "bottom" => "BOTTOM",
            _ => "TOP",
        };
        m.insert("textAlignHorizontal".into(), json!(h_align));
        m.insert("textAlignVertical".into(), json!(v_align));

        let s = n.sizing_value();
        let auto_resize = match (s.width, s.height) {
            (SizeMode::Hug, SizeMode::Hug) => "WIDTH_AND_HEIGHT",
            (_, SizeMode::Hug) => "HEIGHT",
            _ => "NONE",
        };
        m.insert("textAutoResize".into(), json!(auto_resize));
        if let Some(px) = style.line_height_pixels {
            m.insert("lineHeight".into(), json!({ "units": "PIXELS", "value": px }));
        } else {
            m.insert(
                "lineHeight".into(),
                json!({ "units": "PERCENT", "value": style.line_height * 100. }),
            );
        }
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
        if let Some(max_lines) = style.max_lines {
            m.insert("maxLines".into(), json!(max_lines as i64));
        }
        // Ending truncation also applies to a fixed height without a cap.
        if style.truncation == "ending" || style.max_lines.is_some() {
            m.insert("textTruncation".into(), json!("ENDING"));
        }
        if style.wrap_style == "balance" {
            m.insert("textWrapStyle".into(), json!("BALANCE"));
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
            m.insert("fontVariations".into(), font_variations(&style.variations, weight)?);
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
                    run.weight
                        .filter(|_| run_has_wght)
                        .map(|w| (run.variations.as_deref().unwrap_or(&style.variations).len(), w))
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
                let inherits = original.is_none() && weights.names.layer.is_some()
                    && id == style.font_id && !run.italic &&
                    (weight.is_some() || run.weight.is_none() ||
                        run.weight == super::style_weight(&base.style));
                if !inherits && (original.is_some() || run.font_id.is_some() || run.weight.is_some() || run.italic) {
                    let run_weight = run.weight.unwrap_or(style.weight);
                    let fstyle = fig_style_name(run_weight, run.italic);
                    let name = if original.is_none() && id == style.font_id && weights.names.layer.is_some() {
                        super::face::Name { family: base.family.clone(), style: fstyle.into(), postscript:String::new() }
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
                    entry.insert("letterSpacing".into(), json!({ "units": "PIXELS", "value": ls }));
                }
                if let Some(lh) = run.line_height {
                    entry.insert(
                        "lineHeight".into(),
                        json!({ "units": "PERCENT", "value": lh * 100. }),
                    );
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
                    entry.insert("hyperlink".into(), json!({ "url": url, "openInNewTab": true }));
                }
                if let Some(run_feats) = run.features.as_deref().filter(|fs| !fs.is_empty()) {
                    encode_open_type(run_feats, &mut entry);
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
        if matches!(style.list.as_str(), "bullet" | "ordered") {
            let para_count = n.text.split('\n').count().max(1);
            let ltype = if style.list == "ordered" {
                "ORDERED_LIST"
            } else {
                "UNORDERED_LIST"
            };
            let indent = i64::from(style.list_level.unwrap_or(0));
            let mut lines = Vec::with_capacity(para_count);
            for pi in 0..para_count {
                lines.push(json!({
                    "lineType": ltype,
                    "indentationLevel": indent,
                    "isFirstLineOfList": pi == 0,
                    "listStartOffset": 0,
                }));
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
                        col_pos.push(json!({ "id": guid_json(tgid), "position": position_key(ci) }));
                        col_sz.push(json!({ "id": guid_json(tgid), "trackSize": track_size_json(ct) }));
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
                        row_pos.push(json!({ "id": guid_json(tgid), "position": position_key(ri) }));
                        row_sz.push(json!({ "id": guid_json(tgid), "trackSize": track_size_json(rt) }));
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
                        let h_align = if s.width == SizeMode::Fill || s.align_self == Some(Align::Stretch) {
                            "STRETCH"
                        } else {
                            grid_child_align_enum(s.align_self)
                        };
                        let v_align = if s.height == SizeMode::Fill || s.align_self == Some(Align::Stretch) {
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
        if s.min_width > 0.01 || s.min_height > 0.01 {
            m.insert(
                "minSize".into(),
                json!({ "value": { "x": s.min_width, "y": s.min_height } }),
            );
        }
        if s.max_width < 1e7 || s.max_height < 1e7 {
            m.insert(
                "maxSize".into(),
                json!({
                    "value": {
                        "x": if s.max_width >= 1e7 { 1e7 } else { s.max_width },
                        "y": if s.max_height >= 1e7 { 1e7 } else { s.max_height },
                    }
                }),
            );
        }
    }

    fn encode_variable_bindings(&self, n: &Node, m: &mut Map<String, Value>) {
        if n.bindings.is_empty() {
            return;
        }
        let mut entries = Vec::new();
        for (prop, var_id) in &n.bindings {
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
                "textStyle.lineHeight" | "textStyle.lineHeightPixels" => "LINE_HEIGHT",
                "textStyle.letterSpacing" => "LETTER_SPACING",
                "textStyle.paragraphSpacing" => "PARAGRAPH_SPACING",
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
                entry.as_object_mut().unwrap().insert("nodeField".into(), json!(42u64));
            }
            entries.push(entry);
        }
        if !entries.is_empty() {
            m.insert("variableConsumptionMap".into(), json!({ "entries": entries }));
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
            let Some(&mode_gid) = self.var_mode_guids.get(&(col_id.clone(), mode_name.clone())) else {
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

    fn resolve_override_guid_path(&self, root_comp_id: &str, key_path: &str) -> Option<Vec<Value>> {
        if key_path == "$root" {
            return Some(Vec::new());
        }
        let mut cur_comp = root_comp_id;
        let segments: Vec<&str> = key_path.split('/').collect();
        let mut out = Vec::with_capacity(segments.len());
        for (idx, seg) in segments.iter().enumerate() {
            let found = self.find_template_member(cur_comp, seg)?;
            let gid = *self.node_guids.get(&found.id)?;
            out.push(guid_json(gid));
            if idx + 1 < segments.len() {
                cur_comp = &found.instance.as_ref()?.component_id;
            }
        }
        Some(out)
    }

    fn find_template_member(&self, comp_id: &str, key: &str) -> Option<&'a Node> {
        let root = self.doc.nodes.get(comp_id)?;
        let mut stack: Vec<&str> = root.children.iter().map(String::as_str).collect();
        while let Some(cid) = stack.pop() {
            let child = self.doc.nodes.get(cid)?;
            if child.component_key.as_deref() == Some(key) || child.id == key {
                return Some(child);
            }
            if child.instance.is_none() {
                stack.extend(child.children.iter().map(String::as_str));
            }
        }
        None
    }

    fn encode_instance_overrides(
        &mut self,
        comp_id: &str,
        overrides: &crate::components::Overrides,
    ) -> Result<Vec<Value>, Error> {
        let mut out = Vec::new();
        for (path, fields) in overrides {
            let guids = self.resolve_override_guid_path(comp_id, path)
                .ok_or_else(|| Error::Unsupported(format!("FIG cannot locate component override {path}")))?;
            if let Some(key) = fields.keys().find(|k| !matches!(k.as_str(), "name" | "visible" | "opacity" | "text" | "swapComponent" | "fills")) {
                return Err(Error::Unsupported(format!("FIG cannot preserve component override {path}.{key}")));
            }
            let mut ov = Map::new();
            ov.insert("guidPath".into(), json!({ "guids": guids }));
            if let Some(name) = fields.get("name").and_then(Value::as_str) {
                ov.insert("name".into(), json!(name));
            }
            if let Some(vis) = fields.get("visible").and_then(Value::as_bool) {
                ov.insert("visible".into(), json!(vis));
            }
            if let Some(op) = fields.get("opacity").and_then(Value::as_f64) {
                ov.insert("opacity".into(), json!(op.clamp(0., 1.)));
            }
            if let Some(txt) = fields.get("text").and_then(Value::as_str) {
                ov.insert("textData".into(), json!({ "characters": txt }));
            }
            if let Some(swap) = fields
                .get("swapComponent")
                .and_then(Value::as_str)
                .and_then(|id| self.node_guids.get(id).copied())
            {
                ov.insert("overriddenSymbolID".into(), guid_json(swap));
            }
            if let Some(fills_val) = fields.get("fills") {
                let fills: Vec<Paint> = serde_json::from_value(fills_val.clone())
                    .map_err(|e| Error::Malformed(format!("invalid override fills: {e}")))?;
                let mut fps = Vec::new();
                for f in &fills {
                    fps.push(self.encode_paint(f, None)?);
                }
                ov.insert("fillPaints".into(), Value::Array(fps));
            }
            if ov.len() > 1 {
                out.push(Value::Object(ov));
            }
        }
        Ok(out)
    }

    fn encode_prototype_interactions(&mut self, interactions: &[Interaction]) -> Result<Vec<Value>, Error> {
        let mut out = Vec::new();
        for inter in interactions {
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
                trigger => return Err(Error::Unsupported(format!("FIG export cannot preserve {trigger} trigger"))),
            };
            let mut event = Map::new();
            event.insert("interactionType".into(), json!(itype));
            if let Some(key) = &inter.key {
                event.insert(
                    "keyTrigger".into(),
                    json!({
                        "keyCodes": [key.as_bytes().first().copied().unwrap_or(13) as u32],
                        "triggerDevice": if key.starts_with("Gamepad:") { "GAMEPAD" } else { "KEYBOARD" },
                    }),
                );
            }
            if maintained {
                event.insert("interactionMaintained".into(), json!(true));
            }
            if inter.trigger == "after-delay" {
                event.insert(
                    "transitionTimeout".into(),
                    json!(inter.delay_ms as f64 / 1000.0),
                );
            }
            let mut actions = self.prototype_actions(&inter.actions)?;
            if actions.is_empty() { continue; }
            if let Some(guard) = &inter.condition {
                // The wire representation adds an if and three expression
                // nodes. Report an unrepresentable guard before encoding it.
                let mut nodes = 4;
                crate::prototype_logic::validate_actions(self.doc, &inter.actions, 1, &mut nodes)
                    .map_err(|message| Error::Unsupported(format!("FIG prototype guard: {message}")))?;
                let expr = Expr::Binary {
                    op: "eq".into(),
                    left: Box::new(Expr::Variable { id: guard.variable.clone() }),
                    right: Box::new(Expr::Literal { value: guard.equals.clone() }),
                };
                actions = vec![json!({ "connectionType": "CONDITIONAL", "conditionalActions": [{
                    "condition": self.prototype_expr(&expr)?, "actions": actions
                }] })];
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
        let invalid = || Error::Unsupported("FIG export cannot preserve prototype expression".into());
        let (function, resolved, arguments) = match expr {
            Expr::Literal { value } => return prototype_literal(value).ok_or_else(invalid),
            Expr::Variable { id } => {
                let guid = self.var_guids.get(id).ok_or_else(invalid)?;
                let variable = self.doc.design_system.as_ref().and_then(|s| s.variables.get(id)).ok_or_else(invalid)?;
                let resolved = match variable.kind.as_str() {
                    "number" => "FLOAT", "string" => "STRING", "boolean" => "BOOLEAN", _ => return Err(invalid()),
                };
                return Ok(json!({ "dataType": "ALIAS", "resolvedDataType": resolved, "value": { "alias": { "guid": guid_json(*guid) } } }));
            }
            Expr::Unary { op, arg } => {
                let (name, kind) = match op.as_str() {
                    "not" => ("NOT", "BOOLEAN"), "negate" => ("NEGATE", "FLOAT"), _ => return Err(invalid()),
                };
                (name, kind, vec![self.prototype_expr(arg)?])
            }
            Expr::Binary { op, left, right } => {
                let (name, kind) = match op.as_str() {
                    "add" => ("ADDITION", "FLOAT"), "concat" => ("ADDITION", "STRING"),
                    "subtract" => ("SUBTRACTION", "FLOAT"), "multiply" => ("MULTIPLY", "FLOAT"),
                    "divide" => ("DIVIDE", "FLOAT"), "eq" => ("EQUALS", "BOOLEAN"),
                    "ne" => ("NOT_EQUAL", "BOOLEAN"), "lt" => ("LESS_THAN", "BOOLEAN"),
                    "lte" => ("LESS_THAN_OR_EQUAL", "BOOLEAN"), "gt" => ("GREATER_THAN", "BOOLEAN"),
                    "gte" => ("GREATER_THAN_OR_EQUAL", "BOOLEAN"), "and" => ("AND", "BOOLEAN"),
                    "or" => ("OR", "BOOLEAN"), _ => return Err(invalid()),
                };
                (name, kind, vec![self.prototype_expr(left)?, self.prototype_expr(right)?])
            }
        };
        Ok(json!({ "dataType": "EXPRESSION", "resolvedDataType": resolved, "value": {
            "expressionValue": { "expressionFunction": function, "expressionArguments": arguments }
        } }))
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
                self.apply_transition_fields(a, &mut m);
                if let Some(pos) = &a.overlay_position
                    && pos.origin == "manual"
                {
                    m.insert(
                        "overlayRelativePosition".into(),
                        json!({ "x": pos.x.unwrap_or(0.), "y": pos.y.unwrap_or(0.) }),
                    );
                }
            }
            "back" => {
                m.insert("connectionType".into(), json!("BACK"));
                self.apply_transition_fields(a, &mut m);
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
                let var_id = a.target_variable.as_deref()
                    .or_else(|| a.target_variable_data.as_ref()?.get("id")?.as_str()).or(a.target.as_deref());
                let mode = a.target_variable_mode_id.as_deref()
                    .or_else(|| a.target_variable_data.as_ref()?.get("modeId")?.as_str());
                if var_id.is_none()
                    && let Some(col_id) = a
                        .target_variable_set_id
                        .as_deref()
                        .or(a.target_variable_set_key.as_deref())
                    && let Some(mode) = mode
                    && let (Some(&cgid), Some(&mgid)) = (
                        self.var_col_guids.get(col_id),
                        self.var_mode_guids.get(&(col_id.to_string(), mode.to_string())),
                    )
                {
                    m.insert("connectionType".into(), json!("SET_VARIABLE_MODE"));
                    m.insert("targetVariableSetID".into(), json!({ "guid": guid_json(cgid) }));
                    m.insert("targetVariableModeID".into(), guid_json(mgid));
                } else if let Some(vid) = var_id
                    && let Some(&vgid) = self.var_guids.get(vid)
                {
                    m.insert("connectionType".into(), json!("SET_VARIABLE"));
                    m.insert("targetVariableID".into(), guid_json(vgid));
                    if let Some(mode) = mode {
                        let variable = self.doc.design_system.as_ref()?.variables.get(vid)?;
                        let mode_guid = self.var_mode_guids.get(&(variable.collection.clone(), mode.to_owned()))?;
                        m.insert("targetVariableModeID".into(), guid_json(*mode_guid));
                    }
                    let vdata = if let Some(expr) = &a.expression {
                        self.prototype_expr(expr).ok()?
                    } else {
                        prototype_literal(a.value.as_ref()?)?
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

    fn apply_transition_fields(&self, a: &Action, m: &mut Map<String, Value>) {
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
        m.insert("transitionDuration".into(), json!(a.duration_ms as f64 / 1000.0));
        let easing = match a.easing_curve.as_deref() {
            Some("ease-in") => "IN_CUBIC",
            Some("ease-out") => "OUT_CUBIC",
            Some("ease-in-out") => "INOUT_CUBIC",
            Some("spring") => "SPRING",
            _ => "LINEAR",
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

#[derive(Clone, Copy, Default)]
struct ExportSchemaFeatures {
    extended_text: bool,
    open_type: bool,
    internal_pages: bool,
    spatial_3d: bool,
    progressive_blur: bool,
    dynamic_stroke: bool,
    variable_width: bool,
    slots: bool,
}

fn build_export_schema(features: ExportSchemaFeatures) -> Vec<TypeDef> {
    let ExportSchemaFeatures {
        extended_text,
        open_type,
        internal_pages,
        spatial_3d,
        progressive_blur,
        dynamic_stroke,
        variable_width,
        slots,
    } = features;
    let mut raw: Vec<(&str, u8, Vec<(&str, &str, bool)>)> = vec![
        ("MessageType", 0, vec![("JOIN_START", "", false), ("NODE_CHANGES", "", false)]),
        ("NodePhase", 0, vec![("CREATED", "", false), ("REMOVED", "", false)]),
        (
            "NodeType",
            0,
            vec![
                ("NONE", "", false),
                ("DOCUMENT", "", false),
                ("CANVAS", "", false),
                ("GROUP", "", false),
                ("FRAME", "", false),
                ("BOOLEAN_OPERATION", "", false),
                ("VECTOR", "", false),
                ("STAR", "", false),
                ("LINE", "", false),
                ("ELLIPSE", "", false),
                ("RECTANGLE", "", false),
                ("REGULAR_POLYGON", "", false),
                ("ROUNDED_RECTANGLE", "", false),
                ("TEXT", "", false),
                ("SLICE", "", false),
                ("SYMBOL", "", false),
                ("INSTANCE", "", false),
                ("STICKY", "", false),
                ("SHAPE_WITH_TEXT", "", false),
                ("CONNECTOR", "", false),
                ("CODE_BLOCK", "", false),
                ("WIDGET", "", false),
                ("STAMP", "", false),
                ("MEDIA", "", false),
                ("HIGHLIGHT", "", false),
                ("SECTION", "", false),
                ("SECTION_OVERLAY", "", false),
                ("WASHI_TAPE", "", false),
                ("VARIABLE", "", false),
                ("TABLE", "", false),
                ("TABLE_CELL", "", false),
                ("VARIABLE_SET", "", false),
            ],
        ),
        (
            "BlendMode",
            0,
            vec![
                ("PASS_THROUGH", "", false),
                ("NORMAL", "", false),
                ("DARKEN", "", false),
                ("MULTIPLY", "", false),
                ("LINEAR_BURN", "", false),
                ("COLOR_BURN", "", false),
                ("LIGHTEN", "", false),
                ("SCREEN", "", false),
                ("LINEAR_DODGE", "", false),
                ("COLOR_DODGE", "", false),
                ("OVERLAY", "", false),
                ("SOFT_LIGHT", "", false),
                ("HARD_LIGHT", "", false),
                ("DIFFERENCE", "", false),
                ("EXCLUSION", "", false),
                ("HUE", "", false),
                ("SATURATION", "", false),
                ("COLOR", "", false),
                ("LUMINOSITY", "", false),
            ],
        ),
        (
            "PaintType",
            0,
            vec![
                ("SOLID", "", false),
                ("GRADIENT_LINEAR", "", false),
                ("GRADIENT_RADIAL", "", false),
                ("GRADIENT_ANGULAR", "", false),
                ("GRADIENT_DIAMOND", "", false),
                ("IMAGE", "", false),
                ("VIDEO", "", false),
            ],
        ),
        (
            "ImageScaleMode",
            0,
            vec![("STRETCH", "", false), ("FIT", "", false), ("FILL", "", false), ("TILE", "", false)],
        ),
        ("PatternTileType", 0, vec![("RECTANGULAR", "", false), ("HORIZONTAL_HEXAGONAL", "", false), ("VERTICAL_HEXAGONAL", "", false)]),
        ("PatternAlignment", 0, vec![("START", "", false), ("CENTER", "", false), ("END", "", false)]),
        (
            "EffectType",
            0,
            vec![
                ("INNER_SHADOW", "", false),
                ("DROP_SHADOW", "", false),
                ("FOREGROUND_BLUR", "", false),
                ("BACKGROUND_BLUR", "", false),
                ("GRAIN", "", false),
                ("NOISE", "", false),
                ("GLASS", "", false),
            ],
        ),
        (
            "NoiseType",
            0,
            vec![("MULTITONE", "", false), ("MONOTONE", "", false), ("DUOTONE", "", false)],
        ),
        ("WindingRule", 0, vec![("NONZERO", "", false), ("ODD", "", false)]),
        ("MaskType", 0, vec![("ALPHA", "", false), ("OUTLINE", "", false), ("LUMINANCE", "", false)]),
        ("StrokeAlign", 0, vec![("CENTER", "", false), ("INSIDE", "", false), ("OUTSIDE", "", false)]),
        (
            "StrokeCap",
            0,
            vec![
                ("NONE", "", false),
                ("ROUND", "", false),
                ("SQUARE", "", false),
                ("ARROW_LINES", "", false),
                ("ARROW_EQUILATERAL", "", false),
                ("DIAMOND_FILLED", "", false),
                ("TRIANGLE_FILLED", "", false),
                ("CIRCLE_FILLED", "", false),
            ],
        ),
        ("StrokeJoin", 0, vec![("MITER", "", false), ("BEVEL", "", false), ("ROUND", "", false)]),
        (
            "BooleanOperation",
            0,
            vec![("UNION", "", false), ("INTERSECT", "", false), ("SUBTRACT", "", false), ("XOR", "", false)],
        ),
        (
            "ConstraintType",
            0,
            vec![("MIN", "", false), ("CENTER", "", false), ("MAX", "", false), ("STRETCH", "", false), ("SCALE", "", false)],
        ),
        ("StackMode", 0, vec![("NONE", "", false), ("HORIZONTAL", "", false), ("VERTICAL", "", false), ("GRID", "", false)]),
        ("StackSize", 0, vec![("FIXED", "", false), ("RESIZE_TO_FIT", "", false), ("RESIZE_TO_FIT_WITH_IMPLICIT_SIZE", "", false)]),
        (
            "StackJustify",
            0,
            vec![
                ("MIN", "", false),
                ("CENTER", "", false),
                ("MAX", "", false),
                ("SPACE_EVENLY", "", false),
                ("SPACE_BETWEEN", "", false),
                ("SPACE_AROUND", "", false),
            ],
        ),
        ("StackAlign", 0, vec![("MIN", "", false), ("CENTER", "", false), ("MAX", "", false), ("BASELINE", "", false)]),
        ("StackCounterAlign", 0, vec![("MIN", "", false), ("CENTER", "", false), ("MAX", "", false), ("STRETCH", "", false), ("AUTO", "", false)]),
        ("StackCounterAlignContent", 0, vec![("AUTO", "", false), ("SPACE_BETWEEN", "", false)]),
        ("StackWrap", 0, vec![("NO_WRAP", "", false), ("WRAP", "", false)]),
        ("StackPositioning", 0, vec![("AUTO", "", false), ("ABSOLUTE", "", false)]),
        ("GridTrackSizingType", 0, vec![("FLEX", "", false), ("FIXED", "", false), ("HUG", "", false)]),
        ("GridChildAlign", 0, vec![("AUTO", "", false), ("MIN", "", false), ("CENTER", "", false), ("MAX", "", false), ("STRETCH", "", false)]),
        ("TextAlignHorizontal", 0, vec![("LEFT", "", false), ("CENTER", "", false), ("RIGHT", "", false), ("JUSTIFIED", "", false)]),
        ("TextAlignVertical", 0, vec![("TOP", "", false), ("CENTER", "", false), ("BOTTOM", "", false)]),
        ("TextAutoResize", 0, vec![("NONE", "", false), ("WIDTH_AND_HEIGHT", "", false), ("HEIGHT", "", false)]),
        (
            "TextCase",
            0,
            vec![
                ("ORIGINAL", "", false),
                ("UPPER", "", false),
                ("LOWER", "", false),
                ("TITLE", "", false),
                ("SMALL_CAPS", "", false),
                ("SMALL_CAPS_FORCED", "", false),
            ],
        ),
        ("TextDecoration", 0, vec![("NONE", "", false), ("UNDERLINE", "", false), ("STRIKETHROUGH", "", false)]),
        ("TextTruncation", 0, vec![("DISABLED", "", false), ("ENDING", "", false)]),
        ("NumberUnits", 0, vec![("RAW", "", false), ("PIXELS", "", false), ("PERCENT", "", false)]),
        ("LineType", 0, vec![("PLAIN", "", false), ("ORDERED_LIST", "", false), ("UNORDERED_LIST", "", false)]),
        ("Axis", 0, vec![("X", "", false), ("Y", "", false)]),
        ("LayoutGridType", 0, vec![("MIN", "", false), ("CENTER", "", false), ("STRETCH", "", false), ("MAX", "", false)]),
        ("LayoutGridPattern", 0, vec![("STRIPES", "", false), ("GRID", "", false)]),
        ("ImageType", 0, vec![("PNG", "", false), ("JPG", "", false), ("SVG", "", false), ("PDF", "", false)]),
        ("ExportConstraintType", 0, vec![("CONTENT_SCALE", "", false), ("CONTENT_WIDTH", "", false), ("CONTENT_HEIGHT", "", false)]),
        ("ScrollDirection", 0, vec![("NONE", "", false), ("HORIZONTAL", "", false), ("VERTICAL", "", false), ("BOTH", "", false)]),
        ("ScrollBehavior", 0, vec![("SCROLLS", "", false), ("FIXED_WHEN_CHILD_OF_SCROLLING_FRAME", "", false), ("STICKY_SCROLLS", "", false)]),
        ("ComponentPropType", 0, vec![("BOOL", "", false), ("TEXT", "", false), ("INSTANCE_SWAP", "", false), ("VARIANT", "", false)]),
        ("ComponentPropNodeField", 0, vec![("VISIBLE", "", false), ("TEXT_DATA", "", false), ("OVERRIDDEN_SYMBOL_ID", "", false)]),
        ("VariableDataType", 0, vec![("BOOLEAN", "", false), ("FLOAT", "", false), ("STRING", "", false), ("ALIAS", "", false), ("COLOR", "", false), ("EXPRESSION", "", false)]),
        ("VariableResolvedDataType", 0, vec![("BOOLEAN", "", false), ("FLOAT", "", false), ("STRING", "", false), ("COLOR", "", false)]),
        (
            "VariableField",
            0,
            vec![
                ("MISSING", "", false),
                ("CORNER_RADIUS", "", false),
                ("PARAGRAPH_SPACING", "", false),
                ("PARAGRAPH_INDENT", "", false),
                ("STROKE_WEIGHT", "", false),
                ("STACK_SPACING", "", false),
                ("STACK_PADDING_LEFT", "", false),
                ("STACK_PADDING_TOP", "", false),
                ("STACK_PADDING_RIGHT", "", false),
                ("STACK_PADDING_BOTTOM", "", false),
                ("VISIBLE", "", false),
                ("TEXT_DATA", "", false),
                ("WIDTH", "", false),
                ("HEIGHT", "", false),
                ("RECTANGLE_TOP_LEFT_CORNER_RADIUS", "", false),
                ("RECTANGLE_TOP_RIGHT_CORNER_RADIUS", "", false),
                ("RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS", "", false),
                ("RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS", "", false),
                ("BORDER_TOP_WEIGHT", "", false),
                ("BORDER_BOTTOM_WEIGHT", "", false),
                ("BORDER_LEFT_WEIGHT", "", false),
                ("BORDER_RIGHT_WEIGHT", "", false),
                ("VARIANT_PROPERTIES", "", false),
                ("STACK_COUNTER_SPACING", "", false),
                ("MIN_WIDTH", "", false),
                ("MAX_WIDTH", "", false),
                ("MIN_HEIGHT", "", false),
                ("MAX_HEIGHT", "", false),
                ("FONT_FAMILY", "", false),
                ("FONT_STYLE", "", false),
                ("FONT_VARIATIONS", "", false),
                ("OPACITY", "", false),
                ("FONT_SIZE", "", false),
                ("LETTER_SPACING", "", false),
                ("LINE_HEIGHT", "", false),
            ],
        ),
        (
            "InteractionType",
            0,
            vec![
                ("ON_CLICK", "", false),
                ("AFTER_TIMEOUT", "", false),
                ("ON_HOVER", "", false),
                ("MOUSE_DOWN", "", false),
                ("MOUSE_UP", "", false),
                ("ON_PRESS", "", false),
                ("DRAG", "", false),
                ("ON_KEY_DOWN", "", false),
                ("MOUSE_ENTER", "", false),
                ("MOUSE_LEAVE", "", false),
            ],
        ),
        (
            "ConnectionType",
            0,
            vec![
                ("NONE", "", false),
                ("INTERNAL_NODE", "", false),
                ("URL", "", false),
                ("BACK", "", false),
                ("CLOSE", "", false),
                ("SET_VARIABLE", "", false),
                ("UPDATE_MEDIA_RUNTIME", "", false),
                ("CONDITIONAL", "", false),
                ("SET_VARIABLE_MODE", "", false),
            ],
        ),
        ("NavigationType", 0, vec![("NAVIGATE", "", false), ("OVERLAY", "", false), ("SWAP", "", false), ("SWAP_STATE", "", false), ("SCROLL_TO", "", false)]),
        (
            "TransitionType",
            0,
            vec![
                ("INSTANT_TRANSITION", "", false),
                ("DISSOLVE", "", false),
                ("SLIDE_FROM_LEFT", "", false),
                ("SLIDE_FROM_RIGHT", "", false),
                ("SLIDE_FROM_TOP", "", false),
                ("SLIDE_FROM_BOTTOM", "", false),
                ("SMART_ANIMATE", "", false),
            ],
        ),
        ("EasingType", 0, vec![("IN_CUBIC", "", false), ("OUT_CUBIC", "", false), ("INOUT_CUBIC", "", false), ("LINEAR", "", false), ("SPRING", "", false)]),
        (
            "MediaAction",
            0,
            vec![
                ("PLAY", "", false),
                ("PAUSE", "", false),
                ("TOGGLE_PLAY_PAUSE", "", false),
                ("MUTE", "", false),
                ("UNMUTE", "", false),
                ("TOGGLE_MUTE_UNMUTE", "", false),
                ("SKIP_FORWARD", "", false),
                ("SKIP_BACKWARD", "", false),
                ("SKIP_TO", "", false),
                ("STOP", "", false),
            ],
        ),
        // Structs (kind = 1)
        ("GUID", 1, vec![("sessionID", "uint", false), ("localID", "uint", false)]),
        ("ParentIndex", 1, vec![("guid", "GUID", false), ("position", "string", false)]),
        ("Vector", 1, vec![("x", "float", false), ("y", "float", false)]),
        ("Color", 1, vec![("r", "float", false), ("g", "float", false), ("b", "float", false), ("a", "float", false)]),
        ("ColorStop", 1, vec![("color", "Color", false), ("position", "float", false)]),
        (
            "Matrix",
            1,
            vec![
                ("m00", "float", false),
                ("m01", "float", false),
                ("m02", "float", false),
                ("m10", "float", false),
                ("m11", "float", false),
                ("m12", "float", false),
            ],
        ),
        ("Number", 1, vec![("value", "float", false), ("units", "NumberUnits", false)]),
        ("FontName", 1, vec![("family", "string", false), ("style", "string", false), ("postscript", "string", false)]),
        ("DocumentColorProfile", 0, vec![("LEGACY", "", false), ("SRGB", "", false), ("DISPLAY_P3", "", false)]),
        ("Blob", 1, vec![("bytes", "byte", true)]),
        // Messages (kind = 2)
        ("OptionalVector", 2, vec![("value", "Vector", false)]),
        ("Image", 2, vec![("hash", "byte", true), ("name", "string", false), ("dataBlob", "uint", false)]),
        (
            "PaintFilterMessage",
            2,
            vec![
                ("exposure", "float", false),
                ("contrast", "float", false),
                ("vibrance", "float", false),
                ("temperature", "float", false),
                ("tint", "float", false),
                ("highlights", "float", false),
                ("shadows", "float", false),
            ],
        ),
        ("AssetRef", 2, vec![("key", "string", false), ("version", "string", false)]),
        ("StyleId", 2, vec![("guid", "GUID", false), ("assetRef", "AssetRef", false)]),
        ("VariableID", 2, vec![("guid", "GUID", false), ("assetRef", "AssetRef", false)]),
        ("VariableSetID", 2, vec![("guid", "GUID", false), ("assetRef", "AssetRef", false)]),
        ("ExpressionFunction", 0, vec![
            ("ADDITION", "", false), ("SUBTRACTION", "", false), ("RESOLVE_VARIANT", "", false),
            ("MULTIPLY", "", false), ("DIVIDE", "", false), ("EQUALS", "", false), ("NOT_EQUAL", "", false),
            ("LESS_THAN", "", false), ("LESS_THAN_OR_EQUAL", "", false), ("GREATER_THAN", "", false),
            ("GREATER_THAN_OR_EQUAL", "", false), ("AND", "", false), ("OR", "", false), ("NOT", "", false),
            ("STRINGIFY", "", false), ("TERNARY", "", false), ("VAR_MODE_LOOKUP", "", false), ("NEGATE", "", false),
        ]),
        ("Expression", 2, vec![("expressionFunction", "ExpressionFunction", false), ("expressionArguments", "VariableData", true)]),
        ("ConditionalActions", 2, vec![("actions", "PrototypeAction", true), ("condition", "VariableData", false)]),
        (
            "VariableAnyValue",
            2,
            vec![
                ("boolValue", "bool", false),
                ("textValue", "string", false),
                ("floatValue", "float", false),
                ("alias", "VariableID", false),
                ("colorValue", "Color", false),
                ("expressionValue", "Expression", false),
            ],
        ),
        (
            "VariableData",
            2,
            vec![
                ("value", "VariableAnyValue", false),
                ("dataType", "VariableDataType", false),
                ("resolvedDataType", "VariableResolvedDataType", false),
            ],
        ),
        ("VariableSetMode", 2, vec![("id", "GUID", false), ("name", "string", false), ("sortPosition", "string", false)]),
        ("VariableDataValuesEntry", 2, vec![("modeID", "GUID", false), ("variableData", "VariableData", false)]),
        ("VariableDataValues", 2, vec![("entries", "VariableDataValuesEntry", true)]),
        ("VariableDataMapEntry", 2, vec![("nodeField", "uint", false), ("variableData", "VariableData", false), ("variableField", "VariableField", false)]),
        ("VariableDataMap", 2, vec![("entries", "VariableDataMapEntry", true)]),
        ("VariableModeBySetMapEntry", 2, vec![("variableSetID", "VariableSetID", false), ("variableModeID", "GUID", false)]),
        ("VariableModeBySetMap", 2, vec![("entries", "VariableModeBySetMapEntry", true)]),
        (
            "Paint",
            2,
            vec![
                ("type", "PaintType", false),
                ("color", "Color", false),
                ("opacity", "float", false),
                ("visible", "bool", false),
                ("blendMode", "BlendMode", false),
                ("stops", "ColorStop", true),
                ("transform", "Matrix", false),
                ("image", "Image", false),
                ("imageScaleMode", "ImageScaleMode", false),
                ("scale", "float", false),
                ("paintFilter", "PaintFilterMessage", false),
                ("colorVar", "VariableData", false),
                ("rotation", "float", false),
                ("patternSpacing", "Vector", false),
                ("patternTileType", "PatternTileType", false),
                ("horizontalAlignment", "PatternAlignment", false),
                ("verticalAlignment", "PatternAlignment", false),
            ],
        ),
        (
            "Effect",
            2,
            vec![
                ("type", "EffectType", false),
                ("offset", "Vector", false),
                ("radius", "float", false),
                ("visible", "bool", false),
                ("blendMode", "BlendMode", false),
                ("spread", "float", false),
                ("showShadowBehindNode", "bool", false),
                ("color", "Color", false),
                ("secondaryColor", "Color", false),
                ("noiseSize", "Vector", false),
                ("clipToShape", "bool", false),
                ("density", "float", false),
                ("noiseType", "NoiseType", false),
                ("opacity", "float", false),
                ("refractionRadius", "float", false),
                ("specularAngle", "float", false),
                ("specularIntensity", "float", false),
                ("bevelSize", "float", false),
                ("chromaticAberration", "float", false),
                ("refractionIntensity", "float", false),
                ("reflectionDistance", "float", false),
                ("seed", "uint", false),
            ],
        ),
        ("ArcData", 2, vec![("startingAngle", "float", false), ("endingAngle", "float", false), ("innerRadius", "float", false)]),
        ("Path", 2, vec![("windingRule", "WindingRule", false), ("commandsBlob", "uint", false), ("styleID", "uint", false)]),
        ("VectorData", 2, vec![("vectorNetworkBlob", "uint", false), ("normalizedSize", "Vector", false), ("styleOverrideTable", "NodeChange", true)]),
        ("Hyperlink", 2, vec![("url", "string", false), ("openInNewTab", "bool", false)]),
        (
            "TextLineData",
            2,
            vec![
                ("lineType", "LineType", false),
                ("indentationLevel", "int", false),
                ("isFirstLineOfList", "bool", false),
                ("listStartOffset", "int", false),
            ],
        ),
        (
            "TextData",
            2,
            vec![
                ("characters", "string", false),
                ("characterStyleIDs", "uint", true),
                ("styleOverrideTable", "NodeChange", true),
                ("lines", "TextLineData", true),
            ],
        ),
        (
            "LayoutGrid",
            2,
            vec![
                ("type", "LayoutGridType", false),
                ("axis", "Axis", false),
                ("visible", "bool", false),
                ("numSections", "int", false),
                ("offset", "float", false),
                ("sectionSize", "float", false),
                ("gutterSize", "float", false),
                ("color", "Color", false),
                ("pattern", "LayoutGridPattern", false),
            ],
        ),
        ("ExportConstraint", 2, vec![("type", "ExportConstraintType", false), ("value", "float", false)]),
        ("ExportSettings", 2, vec![("suffix", "string", false), ("imageType", "ImageType", false), ("constraint", "ExportConstraint", false)]),
        ("Guide", 2, vec![("axis", "Axis", false), ("offset", "float", false), ("guid", "GUID", false)]),
        ("GUIDPositionMapEntry", 2, vec![("id", "GUID", false), ("position", "string", false)]),
        ("GUIDPositionMap", 2, vec![("entries", "GUIDPositionMapEntry", true)]),
        ("GridTrackSizingFunction", 2, vec![("type", "GridTrackSizingType", false), ("value", "float", false)]),
        ("GridTrackSize", 2, vec![("minSizing", "GridTrackSizingFunction", false), ("maxSizing", "GridTrackSizingFunction", false)]),
        ("GUIDGridTrackSizeMapEntry", 2, vec![("id", "GUID", false), ("trackSize", "GridTrackSize", false)]),
        ("GUIDGridTrackSizeMap", 2, vec![("entries", "GUIDGridTrackSizeMapEntry", true)]),
        ("GUIDPath", 2, vec![("guids", "GUID", true)]),
        ("SymbolData", 2, vec![("symbolID", "GUID", false), ("symbolOverrides", "NodeChange", true)]),
        ("ComponentPropValue", 2, vec![("boolValue", "bool", false), ("textValue", "TextData", false), ("guidValue", "GUID", false)]),
        ("ComponentPropDef", 2, vec![("id", "GUID", false), ("name", "string", false), ("initialValue", "ComponentPropValue", false), ("type", "ComponentPropType", false)]),
        ("ComponentPropAssignment", 2, vec![("defID", "GUID", false), ("value", "ComponentPropValue", false)]),
        ("ComponentPropRef", 2, vec![("defID", "GUID", false), ("componentPropNodeField", "ComponentPropNodeField", false)]),
        ("FlowStartingPoint", 2, vec![("nodeID", "GUID", false), ("name", "string", false)]),
        ("PrototypeEvent", 2, vec![("interactionType", "InteractionType", false), ("interactionMaintained", "bool", false), ("transitionTimeout", "float", false)]),
        (
            "PrototypeAction",
            2,
            vec![
                ("connectionType", "ConnectionType", false),
                ("navigationType", "NavigationType", false),
                ("transitionNodeID", "GUID", false),
                ("transitionType", "TransitionType", false),
                ("transitionDuration", "float", false),
                ("easingType", "EasingType", false),
                ("overlayRelativePosition", "Vector", false),
                ("transitionPreserveScroll", "bool", false),
                ("transitionResetScrollPosition", "bool", false),
                ("transitionResetInteractiveComponents", "bool", false),
                ("transitionShouldSmartAnimate", "bool", false),
                ("connectionURL", "string", false),
                ("openUrlInNewTab", "bool", false),
                ("targetVariableID", "GUID", false),
                ("targetVariableData", "VariableData", false),
                ("targetVariableSetID", "VariableSetID", false),
                ("targetVariableModeID", "GUID", false),
                ("mediaAction", "MediaAction", false),
                ("mediaSkipToTime", "float", false),
                ("mediaSkipByAmount", "float", false),
                ("conditionalActions", "ConditionalActions", true),
            ],
        ),
        ("PrototypeInteraction", 2, vec![("id", "GUID", false), ("event", "PrototypeEvent", false), ("actions", "PrototypeAction", true)]),
        (
            "NodeChange",
            2,
            vec![
                ("guid", "GUID", false),
                ("phase", "NodePhase", false),
                ("parentIndex", "ParentIndex", false),
                ("type", "NodeType", false),
                ("name", "string", false),
                ("visible", "bool", false),
                ("locked", "bool", false),
                ("opacity", "float", false),
                ("blendMode", "BlendMode", false),
                ("size", "Vector", false),
                ("transform", "Matrix", false),
                ("proportionsConstrained", "bool", false),
                ("frameMaskDisabled", "bool", false),
                ("isStateGroup", "bool", false),
                ("mask", "bool", false),
                ("maskType", "MaskType", false),
                ("backgroundColor", "Color", false),
                ("fillPaints", "Paint", true),
                ("strokePaints", "Paint", true),
                ("strokeWeight", "float", false),
                ("strokeAlign", "StrokeAlign", false),
                ("strokeCap", "StrokeCap", false),
                ("strokeJoin", "StrokeJoin", false),
                ("miterLimit", "float", false),
                ("dashPattern", "float", true),
                ("borderStrokeWeightsIndependent", "bool", false),
                ("borderTopWeight", "float", false),
                ("borderRightWeight", "float", false),
                ("borderBottomWeight", "float", false),
                ("borderLeftWeight", "float", false),
                ("cornerRadius", "float", false),
                ("cornerSmoothing", "float", false),
                ("rectangleCornerRadiiIndependent", "bool", false),
                ("rectangleTopLeftCornerRadius", "float", false),
                ("rectangleTopRightCornerRadius", "float", false),
                ("rectangleBottomRightCornerRadius", "float", false),
                ("rectangleBottomLeftCornerRadius", "float", false),
                ("count", "uint", false),
                ("starInnerScale", "float", false),
                ("arcData", "ArcData", false),
                ("booleanOperation", "BooleanOperation", false),
                ("vectorData", "VectorData", false),
                ("fillGeometry", "Path", true),
                ("effects", "Effect", true),
                ("layoutGrids", "LayoutGrid", true),
                ("exportSettings", "ExportSettings", true),
                ("guides", "Guide", true),
                ("fontName", "FontName", false),
                ("fontSize", "float", false),
                ("textAlignHorizontal", "TextAlignHorizontal", false),
                ("textAlignVertical", "TextAlignVertical", false),
                ("textAutoResize", "TextAutoResize", false),
                ("lineHeight", "Number", false),
                ("letterSpacing", "Number", false),
                ("paragraphSpacing", "float", false),
                ("paragraphIndent", "float", false),
                ("textCase", "TextCase", false),
                ("textDecoration", "TextDecoration", false),
                ("maxLines", "int", false),
                ("textTruncation", "TextTruncation", false),
                ("hyperlink", "Hyperlink", false),
                ("textData", "TextData", false),
                ("styleID", "uint", false),
                ("stackMode", "StackMode", false),
                ("stackSpacing", "float", false),
                ("stackCounterSpacing", "float", false),
                ("stackHorizontalPadding", "float", false),
                ("stackVerticalPadding", "float", false),
                ("stackPaddingRight", "float", false),
                ("stackPaddingBottom", "float", false),
                ("stackWrap", "StackWrap", false),
                ("stackPrimaryAlignItems", "StackJustify", false),
                ("stackCounterAlignItems", "StackAlign", false),
                ("stackCounterAlignContent", "StackCounterAlignContent", false),
                ("stackPrimarySizing", "StackSize", false),
                ("stackCounterSizing", "StackSize", false),
                ("stackReverseZIndex", "bool", false),
                ("stackPositioning", "StackPositioning", false),
                ("stackChildPrimaryGrow", "float", false),
                ("stackChildAlignSelf", "StackCounterAlign", false),
                ("gridColumns", "GUIDPositionMap", false),
                ("gridRows", "GUIDPositionMap", false),
                ("gridColumnsSizing", "GUIDGridTrackSizeMap", false),
                ("gridRowsSizing", "GUIDGridTrackSizeMap", false),
                ("gridColumnGap", "float", false),
                ("gridRowGap", "float", false),
                ("gridColumnSpan", "uint", false),
                ("gridRowSpan", "uint", false),
                ("gridColumnAnchor", "GUID", false),
                ("gridRowAnchor", "GUID", false),
                ("gridChildHorizontalAlign", "GridChildAlign", false),
                ("gridChildVerticalAlign", "GridChildAlign", false),
                ("horizontalConstraint", "ConstraintType", false),
                ("verticalConstraint", "ConstraintType", false),
                ("minSize", "OptionalVector", false),
                ("maxSize", "OptionalVector", false),
                ("scrollDirection", "ScrollDirection", false),
                ("scrollBehavior", "ScrollBehavior", false),
                ("key", "string", false),
                ("overrideKey", "GUID", false),
                ("guidPath", "GUIDPath", false),
                ("documentColorProfile", "DocumentColorProfile", false),
                ("overriddenSymbolID", "GUID", false),
                ("symbolData", "SymbolData", false),
                ("componentPropDefs", "ComponentPropDef", true),
                ("componentPropAssignments", "ComponentPropAssignment", true),
                ("componentPropRefs", "ComponentPropRef", true),
                ("variableSetModes", "VariableSetMode", true),
                ("variableSetID", "VariableSetID", false),
                ("variableResolvedType", "VariableResolvedDataType", false),
                ("variableDataValues", "VariableDataValues", false),
                ("variableConsumptionMap", "VariableDataMap", false),
                ("flowStartingPoints", "FlowStartingPoint", true),
                ("prototypeStartNodeID", "GUID", false),
                ("prototypeInteractions", "PrototypeInteraction", true),
                ("backgroundEnabled", "bool", false),
                ("backgroundOpacity", "float", false),
            ],
        ),
        (
            "Message",
            2,
            vec![
                ("type", "MessageType", false),
                ("sessionID", "uint", false),
                ("ackID", "uint", false),
                ("nodeChanges", "NodeChange", true),
                ("blobs", "Blob", true),
            ],
        ),
    ];

    // Keep all existing type and field numbers. The optional definitions
    // below match the schema in figma-materials-native-2026-10-08.fig.
    if extended_text {
        raw.push(("TextWrapStyle", 0, vec![
            ("AUTO", "", false), ("BALANCE", "", false), ("PRETTY", "", false),
        ]));
        raw.push(("FontVariation", 2, vec![
            ("axisTag", "uint", false), ("axisName", "string", false), ("value", "float", false),
        ]));
        let (_, _, fields) = raw.iter_mut().find(|t| t.0 == "NodeChange").expect("NodeChange schema");
        fields.extend([
            ("fontVariations", "FontVariation", true),
            ("listSpacing", "float", false),
            ("textWrapStyle", "TextWrapStyle", false),
        ]);
    }
    if open_type {
        raw.push(("OpenTypeFeature", 0, OPEN_TYPE_FEATURES.iter().map(|&name| (name, "", false)).collect()));
        let (_, _, fields) = raw.iter_mut().find(|t| t.0 == "NodeChange").expect("NodeChange schema");
        fields.extend([
            ("toggledOnOTFeatures", "OpenTypeFeature", true),
            ("toggledOffOTFeatures", "OpenTypeFeature", true),
        ]);
    }
    if internal_pages {
        let (_, _, fields) = raw.iter_mut().find(|t| t.0 == "NodeChange").expect("NodeChange schema");
        fields.push(("internalOnly", "bool", false));
    }
    raw.push(("StyleType", 0, vec![
        ("NONE", "", false), ("FILL", "", false), ("STROKE", "", false), ("TEXT", "", false),
        ("EFFECT", "", false), ("EXPORT", "", false), ("GRID", "", false), ("ANIMATION", "", false),
    ]));
    raw.push(("SharedStyleMasterData", 2, vec![
        ("styleKey", "string", false), ("sortPosition", "string", false), ("fileKey", "string", false),
    ]));
    raw.push(("VariableScope", 0, vec![
        ("ALL_SCOPES", "", false), ("TEXT_CONTENT", "", false), ("CORNER_RADIUS", "", false),
        ("WIDTH_HEIGHT", "", false), ("GAP", "", false), ("ALL_FILLS", "", false),
        ("FRAME_FILL", "", false), ("SHAPE_FILL", "", false), ("TEXT_FILL", "", false),
        ("STROKE", "", false), ("STROKE_FLOAT", "", false), ("EFFECT_FLOAT", "", false),
        ("EFFECT_COLOR", "", false), ("OPACITY", "", false), ("FONT_STYLE", "", false),
        ("FONT_FAMILY", "", false), ("FONT_SIZE", "", false), ("LINE_HEIGHT", "", false),
        ("LETTER_SPACING", "", false), ("PARAGRAPH_SPACING", "", false), ("PARAGRAPH_INDENT", "", false),
        ("FONT_VARIATIONS", "", false), ("TRANSFORM", "", false), ("COLOR_OPACITY", "", false),
    ]));
    raw.push(("CodeSyntaxPlatform", 0, vec![("WEB", "", false), ("ANDROID", "", false), ("iOS", "", false)]));
    raw.push(("CodeSyntaxMapEntry", 2, vec![("platform", "CodeSyntaxPlatform", false), ("value", "string", false)]));
    raw.push(("CodeSyntaxMap", 2, vec![("entries", "CodeSyntaxMapEntry", true)]));
    {
        let (_, _, fields) = raw.iter_mut().find(|t| t.0 == "NodeChange").expect("NodeChange schema");
        fields.extend([
            ("isFillStyle", "bool", false),
            ("inheritFillStyleID", "GUID", false),
            ("isStrokeStyle", "bool", false),
            ("inheritStrokeStyleID", "GUID", false),
            ("styleType", "StyleType", false),
            ("inheritTextStyleID", "GUID", false),
            ("inheritEffectStyleID", "GUID", false),
            ("version", "string", false),
            ("sharedStyleMasterData", "SharedStyleMasterData", false),
            ("isPublishable", "bool", false),
            ("inheritFillStyleIDForStroke", "GUID", false),
            ("variableModeBySetMap", "VariableModeBySetMap", false),
            ("description", "string", false),
            ("sortPosition", "string", false),
            ("styleIdForFill", "StyleId", false),
            ("styleIdForStrokeFill", "StyleId", false),
            ("styleIdForText", "StyleId", false),
            ("styleIdForEffect", "StyleId", false),
            ("variableScopes", "VariableScope", true),
            ("codeSyntax", "CodeSyntaxMap", false),
            ("isCollectionExtendable", "bool", false),
            ("userFacingVersion", "string", false),
        ]);
    }
    if spatial_3d {
        raw.extend([
            ("Transform3DType", 0, vec![("FIXED_ORDER", "", false), ("FREEFORM", "", false)]),
            ("TransformOrigin", 2, vec![("x", "Number", false), ("y", "Number", false)]),
            ("Scene3D", 2, vec![("perspective", "float", false), ("preserve3d", "bool", false), ("visible", "bool", false), ("perspectiveOrigin", "TransformOrigin", false)]),
            ("FixedOrderTransform3D", 2, vec![("translateZ", "float", false), ("rotateX", "float", false), ("rotateY", "float", false), ("rotateZ", "float", false)]),
            ("Transform3DValue", 2, vec![("fixedOrderTransform3d", "FixedOrderTransform3D", false)]),
            ("Transform3D", 2, vec![("type", "Transform3DType", false), ("backfaceHidden", "bool", false), ("visible", "bool", false), ("value", "Transform3DValue", false)]),
        ]);
        let (_, _, fields) = raw.iter_mut().find(|t| t.0 == "NodeChange").expect("NodeChange schema");
        fields.extend([
            ("scene3d", "Scene3D", false),
            ("transform3d", "Transform3D", false),
            ("transformOrigin", "TransformOrigin", false),
        ]);
    }
    if progressive_blur {
        raw.push(("BlurOpType", 0, vec![("NORMAL", "", false), ("PROGRESSIVE", "", false)]));
        let (_, _, fields) = raw.iter_mut().find(|t| t.0 == "Effect").expect("Effect schema");
        fields.extend([
            ("blurOpType", "BlurOpType", false),
            ("startOffset", "Vector", false),
            ("endOffset", "Vector", false),
            ("startRadius", "float", false),
        ]);
    }
    if dynamic_stroke {
        raw.push((
            "DynamicStrokeSettings",
            2,
            vec![
                ("frequency", "float", false),
                ("wiggle", "float", false),
                ("smoothen", "float", false),
            ],
        ));
        let (_, _, fields) = raw.iter_mut().find(|t| t.0 == "NodeChange").expect("NodeChange schema");
        fields.extend([
            ("dynamicStrokeSettings", "DynamicStrokeSettings", false),
            ("strokeSeed", "uint64", false),
        ]);
    }
    if variable_width {
        raw.push((
            "VariableWidthPoint",
            2,
            vec![
                ("position", "float", false),
                ("ascent", "float", false),
                ("descent", "float", false),
                ("segmentId", "int", false),
            ],
        ));
        let (_, _, fields) = raw.iter_mut().find(|t| t.0 == "NodeChange").expect("NodeChange schema");
        fields.push(("variableWidthPoints", "VariableWidthPoint", true));
    }
    if slots {
        let (_, _, ptypes) = raw.iter_mut().find(|t| t.0 == "ComponentPropType").expect("ComponentPropType schema");
        ptypes.push(("SLOT", "", false));
        let (_, _, pfields) = raw.iter_mut().find(|t| t.0 == "ComponentPropNodeField").expect("ComponentPropNodeField schema");
        pfields.push(("SLOT_CONTENT_ID", "", false));
    }
    let index: HashMap<&str, i64> = raw
        .iter()
        .enumerate()
        .map(|(i, (name, _, _))| (*name, i as i64))
        .collect();
    let resolve_type = |t: &str| -> i64 {
        match t {
            "" => 0,
            "bool" => -1,
            "byte" => -2,
            "int" => -3,
            "uint" => -4,
            "float" => -5,
            "string" => -6,
            "int64" => -7,
            "uint64" => -8,
            custom => *index
                .get(custom)
                .unwrap_or_else(|| panic!("missing export schema type {custom}")),
        }
    };

    raw.into_iter()
        .map(|(name, kind, fields)| TypeDef {
            name: name.to_string(),
            kind,
            fields: fields
                .into_iter()
                .enumerate()
                .map(|(fi, (fname, ftype, array))| FieldDef {
                    name: fname.to_string(),
                    type_id: if kind == 0 { 0 } else { resolve_type(ftype) },
                    array,
                    ordinal: match (name, fname) {
                        ("NodeChange", "backgroundEnabled") => 116,
                        ("NodeChange", "backgroundOpacity") => 117,
                        ("NodeChange", "internalOnly") => 142,
                        ("NodeChange", "isFillStyle") => 157,
                        ("NodeChange", "inheritFillStyleID") => 158,
                        ("NodeChange", "isStrokeStyle") => 161,
                        ("NodeChange", "inheritStrokeStyleID") => 162,
                        ("NodeChange", "styleType") => 163,
                        ("NodeChange", "inheritTextStyleID") => 167,
                        ("NodeChange", "inheritEffectStyleID") => 169,
                        ("NodeChange", "version") => 171,
                        ("NodeChange", "sharedStyleMasterData") => 172,
                        ("NodeChange", "isPublishable") => 174,
                        ("NodeChange", "inheritFillStyleIDForStroke") => 185,
                        ("NodeChange", "toggledOnOTFeatures") => 205,
                        ("NodeChange", "toggledOffOTFeatures") => 206,
                        ("NodeChange", "fontVariations") => 260,
                        ("NodeChange", "listSpacing") => 264,
                        ("NodeChange", "variableConsumptionMap") => 307,
                        ("NodeChange", "variableSetModes") => 312,
                        ("NodeChange", "variableSetID") => 313,
                        ("NodeChange", "variableResolvedType") => 314,
                        ("NodeChange", "variableDataValues") => 315,
                        ("NodeChange", "variableModeBySetMap") => 316,
                        ("NodeChange", "description") => 318,
                        ("NodeChange", "key") => 319,
                        ("NodeChange", "sortPosition") => 320,
                        ("NodeChange", "styleIdForFill") => 332,
                        ("NodeChange", "styleIdForStrokeFill") => 333,
                        ("NodeChange", "styleIdForText") => 334,
                        ("NodeChange", "styleIdForEffect") => 335,
                        ("NodeChange", "variableScopes") => 353,
                        ("NodeChange", "codeSyntax") => 358,
                        ("NodeChange", "isCollectionExtendable") => 385,
                        ("NodeChange", "userFacingVersion") => 399,
                        ("NodeChange", "variableWidthPoints") => 447,
                        ("NodeChange", "dynamicStrokeSettings") => 448,
                        ("NodeChange", "strokeSeed") => 482,
                        ("NodeChange", "textWrapStyle") => 594,
                        ("NodeChange", "scene3d") => 600,
                        ("NodeChange", "transform3d") => 601,
                        ("NodeChange", "transformOrigin") => 602,
                        ("ComponentPropType", "SLOT") => 7,
                        ("ComponentPropNodeField", "SLOT_CONTENT_ID") => 4,
                        ("Paint", "imageScaleMode") => 10,
                        ("Paint", "rotation") => 11,
                        ("Paint", "scale") => 12,
                        ("Paint", "paintFilter") => 14,
                        ("Paint", "colorVar") => 21,
                        ("Paint", "patternTileType") => 28,
                        ("Paint", "verticalAlignment") => 29,
                        ("Paint", "horizontalAlignment") => 30,
                        ("Paint", "patternSpacing") => 37,
                        ("Message", "blobs") => 6,
                        ("VariableResolvedDataType", "COLOR") => 4,
                        ("VariableField", "LETTER_SPACING") => 34,
                        ("VariableField", "LINE_HEIGHT") => 36,
                        _ if kind == 0 => fi as u64,
                        _ => (fi + 1) as u64,
                    },
                })
                .collect(),
        })
        .collect()
}

/// The Blob struct is a Kiwi byte array. Write its length and bytes directly.
fn encode_export_message(types: &[TypeDef], nodes: Vec<Value>, blobs: &[Vec<u8>]) -> Result<Vec<u8>, Error> {
    let message = types.iter().find(|ty| ty.name == "Message")
        .ok_or_else(|| Error::Malformed("missing Message schema".into()))?;
    let nodes = Value::Array(nodes);
    let mut writer = Writer(Vec::new());
    for field in &message.fields {
        writer.uint(field.ordinal);
        if field.name == "blobs" {
            writer.uint(blobs.len() as u64);
            for blob in blobs {
                writer.uint(blob.len() as u64);
                writer.0.extend_from_slice(blob);
            }
            continue;
        }
        let value = match field.name.as_str() {
            // A saved FIG is a node snapshot. Figma Desktop rejects the
            // live-session JOIN_START message here. Layer GUIDs stay intact.
            "type" => &Value::String("NODE_CHANGES".into()),
            "sessionID" => &Value::from(0),
            "ackID" => &Value::from(0),
            "nodeChanges" => &nodes,
            other => return Err(Error::Unsupported(format!("unexpected FIG message field {other}"))),
        };
        encode_value(&mut writer, types, field.type_id, field.array, value, true)?;
    }
    writer.uint(0);
    Ok(writer.0)
}

/// Export one page from an owned worker snapshot. Keep authored references:
/// if a dependency lives on another page, validate the scope and report it.
pub fn export_fig_page(doc: Document, page_id: &str) -> Result<Vec<u8>, Error> {
    export_fig_owned(doc, Some(page_id), None).map(|(archive, _)| archive)
}

fn scope_page(mut doc: Document, page_id: &str) -> Result<Document, Error> {
    doc.validate().map_err(Error::Unsupported)?;
    let page = doc.pages.iter().find(|page| page.id == page_id)
        .ok_or_else(|| Error::Unsupported("FIG export page missing".into()))?;
    let nodes = page_frame_set(&doc, page);
    doc.name = page.name.clone();
    doc.pages.retain(|page| page.id == page_id);
    doc.nodes.retain(|id, _| nodes.contains(id));
    doc.reviews.retain(|review| review.page_id == page_id);
    doc.animations.retain(|clip| clip.page_id == page_id);
    if let Some(system) = &mut doc.design_system {
        system.font_sources.retain(|id, _| nodes.contains(id));
        if doc.nodes.values().all(|node| node.sketch_data.is_none()) {
            system.sketch_datasets.clear();
        }
    }
    if let Some(proto) = &mut doc.prototype {
        proto.interactions.retain(|id, _| nodes.contains(id));
        if proto.start_node.as_ref().is_some_and(|id| !nodes.contains(id)) {
            proto.start_node = None;
        }
        if let Some(flows) = &mut proto.flows {
            flows.retain(|flow| nodes.contains(&flow.start_node));
        }
    }
    doc.validate().map_err(|e| Error::Unsupported(format!("FIG page references content outside its scope: {e}")))?;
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
) -> Result<(Vec<u8>, BTreeSet<String>), Error> {
    let scoped = if let Some(id) = page_id { scope_page(doc, id)? } else { doc };
    // Finish all authoritative fields and image bytes before handing the
    // disposable, scoped document to the navigation renderer.
    let mut data = encode_canvas(&scoped)?;
    let omitted_preset_formats = std::mem::take(&mut data.omitted_preset_formats);
    let thumbnail = preview_font.and_then(|font| page_thumbnail(scoped, font));
    Ok((archive_fig(data, thumbnail.as_deref())?, omitted_preset_formats))
}

struct FigFiles {
    canvas: Vec<u8>,
    images: BTreeMap<String, Vec<u8>>,
    name: String,
    omitted_preset_formats: BTreeSet<String>,
}

fn encode_canvas(doc: &Document) -> Result<FigFiles, Error> {
    doc.validate().map_err(Error::Unsupported)?;
    if doc.nodes.values().any(|n|n.sketch_fade.is_some()) {
        return Err(Error::Unsupported("FIG export cannot preserve editable Sketch Fade".into()));
    }
    if crate::gradient_color::requires_schema38(doc) {
        return Err(Error::Unsupported("FIG export cannot preserve editable Sketch gradient interpolation".into()));
    }
    if doc.design_system.as_ref().is_some_and(|system| !system.sketch_datasets.is_empty())
        || doc.nodes.values().any(|node| node.sketch_data.is_some()) {
        return Err(Error::Unsupported("FIG export cannot preserve editable Sketch Data bindings or datasets".into()));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.vector_brush.is_some()) {
        return Err(Error::Unsupported(format!(
            "FIG export cannot preserve editable vector brush on layer `{}`",
            node.id
        )));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.repeat.is_some()) {
        return Err(Error::Unsupported(format!(
            "FIG export cannot preserve repeat group on layer `{}`",
            node.id
        )));
    }

    let mut exporter = FigExporter::new(doc);
    exporter.prepare_styles()?;
    let mut node_changes: Vec<Value> = Vec::new();
    node_changes.push(json!({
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
    }));

    // Both FIG readers keep the mapped page IDs. These canvases can own
    // component masters or other dependencies, so never omit their nodes.
    let internal: HashSet<&str> = doc.design_system.as_ref()
        .and_then(|s| s.sketch_containers.get("figDocument"))
        .filter(|r| r["source"] == "figma")
        .and_then(|r| r["internalPages"].as_array())
        .into_iter().flatten().filter_map(Value::as_str).collect();
    let mut has_internal_page = false;
    let mut root_pos = 0usize;
    let mut page_trees: Vec<((u32, u32), &crate::scene::Page)> = Vec::with_capacity(doc.pages.len());
    for page in &doc.pages {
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

    let extended_text = node_changes.iter().any(|n|
        n.get("fontVariations").is_some() || n.get("listSpacing").is_some() || n.get("textWrapStyle").is_some()
            || n["textData"]["styleOverrideTable"].as_array()
                .is_some_and(|rows| rows.iter().any(|r| r.get("fontVariations").is_some())));
    let open_type = node_changes.iter().any(|n|
        n.get("toggledOnOTFeatures").is_some()
            || n.get("toggledOffOTFeatures").is_some()
            || n["textData"]["styleOverrideTable"].as_array().is_some_and(|rows| {
                rows.iter().any(|r| r.get("toggledOnOTFeatures").is_some() || r.get("toggledOffOTFeatures").is_some())
            }));
    let spatial_3d = node_changes.iter().any(|n|
        n.get("scene3d").is_some() || n.get("transform3d").is_some() || n.get("transformOrigin").is_some());
    let progressive_blur = node_changes.iter().any(|n| {
        n.get("effects")
            .and_then(Value::as_array)
            .is_some_and(|effects| effects.iter().any(|e| e.get("blurOpType").is_some()))
    });
    let dynamic_stroke = node_changes
        .iter()
        .any(|n| n.get("dynamicStrokeSettings").is_some() || n.get("strokeSeed").is_some());
    let variable_width = node_changes
        .iter()
        .any(|n| n.get("variableWidthPoints").is_some());
    let slots = node_changes.iter().any(|n| {
        n.get("componentPropDefs")
            .and_then(Value::as_array)
            .is_some_and(|defs| defs.iter().any(|d| d.get("type").and_then(Value::as_str) == Some("SLOT")))
            || n.get("componentPropRefs")
                .and_then(Value::as_array)
                .is_some_and(|refs| {
                    refs.iter()
                        .any(|r| r.get("componentPropNodeField").and_then(Value::as_str) == Some("SLOT_CONTENT_ID"))
                })
    });
    let types = build_export_schema(ExportSchemaFeatures {
        extended_text,
        open_type,
        internal_pages: has_internal_page,
        spatial_3d,
        progressive_blur,
        dynamic_stroke,
        variable_width,
        slots,
    });
    let schema_bytes = encode_schema(&types);
    let schema_deflated = miniz_oxide::deflate::compress_to_vec(&schema_bytes, 6);
    let msg_bytes = encode_export_message(&types, node_changes, &exporter.blobs)?;
    let msg_deflated = miniz_oxide::deflate::compress_to_vec(&msg_bytes, 6);

    let mut canvas_fig = Vec::with_capacity(20 + schema_deflated.len() + msg_deflated.len());
    canvas_fig.extend_from_slice(b"fig-kiwi");
    canvas_fig.extend_from_slice(&FIG_KIWI_VERSION.to_le_bytes());
    canvas_fig.extend_from_slice(&(schema_deflated.len() as u32).to_le_bytes());
    canvas_fig.extend_from_slice(&schema_deflated);
    canvas_fig.extend_from_slice(&(msg_deflated.len() as u32).to_le_bytes());
    canvas_fig.extend_from_slice(&msg_deflated);

    let file_name = if doc.name.trim().is_empty() {
        "Untitled"
    } else {
        doc.name.trim()
    };
    Ok(FigFiles {
        canvas: canvas_fig, images: exporter.images, name: file_name.to_string(),
        omitted_preset_formats: exporter.omitted_preset_formats,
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
        .ok().map(|preview| preview.png)
}

// Sketch's FIG reader expects an uncompressed canvas and an actual PNG.
// An unavailable preview must not block export or impersonate page content.
const APP_ICON: &[u8] = include_bytes!("../../../../../frontend/design-desktop/assets/branding/futureox-desgin-32.png");

fn archive_fig(files: FigFiles, thumbnail: Option<&[u8]>) -> Result<Vec<u8>, Error> {
    let meta_bytes = serde_json::to_vec(&json!({
        "file_name": files.name,
        "exported_at": "2026-12-01T00:00:00Z",
        "thumbnail_source": if thumbnail.is_some() { "first-page" } else { "application-icon" },
    }))
    .map_err(|e| Error::Io(e.to_string()))?;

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
    std::io::Write::write_all(&mut zip, thumbnail.unwrap_or(APP_ICON)).map_err(|e| Error::Io(e.to_string()))?;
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

#[cfg(test)]
mod schema_ordinals {
    use super::{ExportSchemaFeatures, build_export_schema};
    use std::collections::HashSet;

    fn ordinal(type_name: &str, field: &str) -> u64 {
        let types = build_export_schema(ExportSchemaFeatures {
            extended_text: true,
            open_type: true,
            internal_pages: true,
            spatial_3d: false,
            progressive_blur: true,
            dynamic_stroke: true,
            variable_width: true,
            slots: true,
        });
        types
            .iter()
            .find(|ty| ty.name == type_name)
            .unwrap()
            .fields
            .iter()
            .find(|item| item.name == field)
            .unwrap()
            .ordinal
    }

    #[test]
    fn local_variables_and_styles_use_figma_desktop_field_ids() {
        assert_eq!(ordinal("NodeType", "RECTANGLE"), 10);
        assert_eq!(ordinal("NodeType", "SECTION"), 25);
        assert_eq!(ordinal("NodeType", "VARIABLE"), 28);
        assert_eq!(ordinal("NodeType", "VARIABLE_SET"), 31);
        assert_eq!(ordinal("VariableResolvedDataType", "COLOR"), 4);
        assert_eq!(ordinal("VariableDataType", "ALIAS"), 3);
        assert_eq!(ordinal("VariableDataType", "COLOR"), 4);
        assert_eq!(ordinal("StyleType", "FILL"), 1);
        assert_eq!(ordinal("DocumentColorProfile", "LEGACY"), 0);
        assert_eq!(ordinal("DocumentColorProfile", "SRGB"), 1);
        assert_eq!(ordinal("DocumentColorProfile", "DISPLAY_P3"), 2);
        assert_eq!(ordinal("Paint", "imageScaleMode"), 10);
        assert_eq!(ordinal("Paint", "rotation"), 11);
        assert_eq!(ordinal("Paint", "scale"), 12);
        assert_eq!(ordinal("Paint", "paintFilter"), 14);
        assert_eq!(ordinal("Paint", "colorVar"), 21);
        assert_eq!(ordinal("Message", "blobs"), 6);
        assert_eq!(ordinal("NodeChange", "internalOnly"), 142);
        assert_eq!(ordinal("NodeChange", "isFillStyle"), 157);
        assert_eq!(ordinal("NodeChange", "inheritFillStyleID"), 158);
        assert_eq!(ordinal("NodeChange", "isStrokeStyle"), 161);
        assert_eq!(ordinal("NodeChange", "inheritStrokeStyleID"), 162);
        assert_eq!(ordinal("NodeChange", "styleType"), 163);
        assert_eq!(ordinal("NodeChange", "version"), 171);
        assert_eq!(ordinal("NodeChange", "sharedStyleMasterData"), 172);
        assert_eq!(ordinal("NodeChange", "isPublishable"), 174);
        assert_eq!(ordinal("NodeChange", "variableConsumptionMap"), 307);
        assert_eq!(ordinal("NodeChange", "variableSetModes"), 312);
        assert_eq!(ordinal("NodeChange", "variableSetID"), 313);
        assert_eq!(ordinal("NodeChange", "variableResolvedType"), 314);
        assert_eq!(ordinal("NodeChange", "variableDataValues"), 315);
        assert_eq!(ordinal("NodeChange", "variableModeBySetMap"), 316);
        assert_eq!(ordinal("NodeChange", "key"), 319);
        assert_eq!(ordinal("NodeChange", "sortPosition"), 320);
        assert_eq!(ordinal("NodeChange", "styleIdForFill"), 332);
        assert_eq!(ordinal("NodeChange", "styleIdForStrokeFill"), 333);
        assert_eq!(ordinal("NodeChange", "styleIdForText"), 334);
        assert_eq!(ordinal("NodeChange", "styleIdForEffect"), 335);
        assert_eq!(ordinal("NodeChange", "isCollectionExtendable"), 385);
        assert_eq!(ordinal("NodeChange", "userFacingVersion"), 399);
        assert_eq!(ordinal("VariableDataMapEntry", "nodeField"), 1);
        assert_eq!(ordinal("VariableDataMapEntry", "variableData"), 2);
        assert_eq!(ordinal("VariableDataMapEntry", "variableField"), 3);
        assert_eq!(ordinal("VariableField", "OPACITY"), 31);
        assert_eq!(ordinal("VariableField", "LETTER_SPACING"), 34);
        assert_eq!(ordinal("VariableField", "LINE_HEIGHT"), 36);
        assert_eq!(ordinal("VariableScope", "STROKE"), 9);
        assert_eq!(ordinal("VariableScope", "COLOR_OPACITY"), 23);

        assert_eq!(ordinal("NodeChange", "variableWidthPoints"), 447);
        assert_eq!(ordinal("NodeChange", "dynamicStrokeSettings"), 448);
        assert_eq!(ordinal("NodeChange", "strokeSeed"), 482);
        assert_eq!(ordinal("ComponentPropType", "SLOT"), 7);
        assert_eq!(ordinal("ComponentPropNodeField", "SLOT_CONTENT_ID"), 4);

        for ty in build_export_schema(ExportSchemaFeatures {
            extended_text: true,
            open_type: true,
            internal_pages: true,
            spatial_3d: true,
            progressive_blur: true,
            dynamic_stroke: true,
            variable_width: true,
            slots: true,
        }) {
            let mut seen_ordinals = HashSet::new();
            let mut seen_names = HashSet::new();
            for field in &ty.fields {
                assert!(
                    seen_names.insert(field.name.clone()),
                    "duplicate field name {}.{}",
                    ty.name,
                    field.name
                );
                assert!(
                    seen_ordinals.insert(field.ordinal),
                    "duplicate ordinal {} on {}.{}",
                    field.ordinal,
                    ty.name,
                    field.name
                );
            }
        }
    }
}
